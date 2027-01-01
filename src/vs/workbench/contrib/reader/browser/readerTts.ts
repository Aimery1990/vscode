/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, clearNode, EventType } from '../../../../base/browser/dom.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IAgentCredentialService, SPEECH_MODEL_SETTING_PLACE } from '../../agentsManager/common/agentsManager.js';
import { IQuickNotesConversionService, ITextTicketResult } from '../../quickNotes/browser/quickNotesConversionService.js';
import { withTicketAttachmentChange } from '../../workspacesExplorer/browser/ticketAttachmentIntegrity.js';
import { makeNoteTitle, quoteSelection, readerSourceLabel, readerAudioFileName, readerAudioRelativePath, READER_AUDIO_FOLDER, IReaderAudioClip, IReaderCardSettings } from '../common/reader.js';
import { IReaderReading, readerReadings } from './readerReadings.js';

/**
 * UI-178 Reader: "Read aloud". Read with the speech model the user set (DEMOW-0142).
 *
 * The user's Speech Model (Settings > AI LLM Providers > Speech Model, `getSpeechModel()`) is the only voice: the
 * reader never picks a model the user did not set, never tries a chat model or another key for speech, and never uses
 * the browser's own voice. `synthesizeSpeech` sends exactly one request with the picked model, account and voice; the
 * wav is written into the ticket's `attachments/reader-audio/` (inside `withTicketAttachmentChange`, so it is logged
 * like any other attachment), the card gets a playable clip row (codicon play / pause + the text it speaks) that
 * starts playing by itself, and a Note child ticket is made that carries the audio as a real attachment
 * (B4, DEMOW-0123 / 0129).
 *
 * When no speech model is set, or the model, its account or the voice is gone or fails, no other model and no browser
 * voice is tried: the user gets one plain sentence first, then the original error, in a notification and in the clip's
 * status line (wrapped, so it is fully visible even when the window is narrow). Saved browser-voice clips from older
 * versions still open without an error.
 */

export interface IReaderTtsOptions {
	readonly ticketFolder: URI;
	readonly credentialService: IAgentCredentialService;
	readonly fileService: IFileService;
	readonly notificationService: INotificationService;
	readonly conversionService: IQuickNotesConversionService;
	/** The Reader card the readings belong to (default: the ticket folder). */
	readonly card?: string;
	/**
	 * DEMOW-0159: the card's own settings ("Component settings..."): its speech model, voice and Make ticket type.
	 * Read at every Read aloud, so a setting changed on the card is used by the next reading; a card without
	 * settings (an older card) keeps the old behaviour (the Speech Model from Settings).
	 */
	readonly getSettings?: () => IReaderCardSettings | undefined;
	/** Called with the saved clip (file name + text) so the card can store it. `reading` is the reading the click
	 * began; the row of the clip plays it. A message (no speech model, a failure) has none. */
	readonly onClipSaved: (clip: IReaderAudioClip, reading?: IReaderReading) => void;
	/**
	 * Called after the read aloud Note child ticket was made, with the clip updated to carry the note's
	 * folder (`noteTicket`), so the card can store it and refresh its notes list right away (B4, B5).
	 */
	readonly onNoteMade?: (clip: IReaderAudioClip) => void;
	/** Where a reading writes how its start went (diagnostic lines, like the widget's `[Reader] row draw`). */
	readonly log?: (line: string) => void;
}

export class ReaderTts extends Disposable {

	private readonly options: IReaderTtsOptions;
	/** Resolves when the read aloud Note child ticket is done (tests wait on it instead of guessing). */
	private noteTicketDone: Promise<void> | undefined;
	/**
	 * DEMOW-0142 (fix 1 + fix 3): the card decides which autoplay row is the just-made one (only that one starts by
	 * itself) and whether a hint / failure message was already noticed for this text. `lastText` is the text of the
	 * last read aloud, `lastMessage` the message it carried (undefined: a reading with audio, no message).
	 * Reading the SAME text again with the SAME result refreshes the one row already on the card and notices
	 * nothing; a DIFFERENT result for the same text (no speech model first, a model error after setting one) is
	 * noticed again and replaces the row of this text.
	 */
	private lastText: string | undefined;
	private lastMessage: string | undefined;

	constructor(options: IReaderTtsOptions) {
		super();
		this.options = options;
	}

	/**
	 * Synthesizes `text` with the user's speech model and saves the audio under the ticket's attachments. Resolves to the
	 * saved clip (the card starts THIS clip by itself, once, from the beginning), or undefined when it failed (the
	 * user is told, in plain words + the original error; no other model and no browser voice is tried). A Note child
	 * ticket carrying the text and the audio is made as well (B4).
	 */
	async readAloud(text: string, source?: string, page?: number): Promise<IReaderAudioClip | undefined> {
		const trimmed = (text ?? '').trim();
		if (!trimmed) {
			this.options.notificationService.info('Select some text first to read it aloud.');
			return undefined;
		}
		// DEMOW-0142 (fix 3): reading the same selection again with the SAME result refreshes the row that is
		// already on the card and notices nothing; a DIFFERENT result for the same text (for example no speech
		// model first, then a model error after setting one) is noticed again. The repeat check lives in the two
		// places that notice (the hint below and `reportFailure`), so it compares the FINAL message.
		// DEMOW-0142 + DEMOW-0159 (the Reader settings): the card's own Speech Model setting wins when the user picked
		// one on the card ("Component settings..."); without one the Speech Model the user set in Settings is used, as
		// before. A chat model, another key and the browser's own voice are never tried; when neither is set the user is
		// told what is missing and where to set it.
		const cardSettings = this.options.getSettings?.();
		const pickedModel = (cardSettings?.speechModel ?? '').trim();
		const cardVoice = (cardSettings?.voice ?? '').trim() || undefined;
		const settingsSpeech = this.options.credentialService.getSpeechModel();
		// DEMOW-0159 (fix 1): a voice picked on the card is used with the Settings Speech Model too when the card did
		// not pick a model of its own: the model and the account from Settings, the voice from the card. With no voice
		// on the card the Settings model speaks with its own voice (the provider's first when it has none), as before.
		const speech = pickedModel
			? {
				modelId: pickedModel,
				providerId: (cardSettings?.speechProvider ?? '').trim() || undefined,
				credentialId: (cardSettings?.speechCredentialId ?? '').trim() || undefined,
				// no voice picked on the card: the default voice of the model (synthesizeSpeech takes the provider's first)
				voice: cardVoice
			}
			: settingsSpeech && cardVoice
				? { ...settingsSpeech, voice: cardVoice }
				: settingsSpeech;
		if (!speech) {
			// No speech model is set: no request is sent and no sound is made. One plain sentence saying what is missing
			// and where to set it (Settings > AI LLM Providers > Speech Model), on the notification AND on the card, so
			// the whole message is visible even when the notification toasts cut long text (DEMOW-0142 item 5).
			// Reading the same text again notices once and keeps one row: the card replaces the row of this text.
			const message = `No speech model is set up, so Read aloud makes no audio. Set one under ${SPEECH_MODEL_SETTING_PLACE}.`;
			if (!(this.lastText === trimmed && this.lastMessage === message)) {
				this.options.notificationService.info(message);
			}
			this.lastText = trimmed;
			this.lastMessage = message;
			this.options.onClipSaved({ fileName: '', text: trimmed, source, page, createdAt: Date.now(), browserVoice: true, fallbackReason: message });
			return undefined;
		}
		// DEMOW-0147: the reading begins NOW, inside the click: its audio element starts without a sound, so the browser
		// lets this element play the voice later, however long the speech service takes (see readerReadings.ts)
		const reading = readerReadings.begin(this.options.card ?? this.options.ticketFolder.toString(), line => this.options.log?.(line));
		try {
			// exactly one request, with the model, the account and the voice the user set (synthesizeSpeech sends no
			// audio itself and returns the original error when the model or its account is gone, switched off or fails)
			const result = await this.options.credentialService.synthesizeSpeech({
				text: trimmed,
				modelId: speech.modelId,
				providerId: speech.providerId,
				credentialId: speech.credentialId,
				voice: speech.voice,
				format: 'wav'
			});
			if (result.success && result.audioBuffer) {
				this.lastText = trimmed;
				this.lastMessage = undefined; // a reading with audio: no message to compare with next time
				return await this.saveClip(trimmed, source, page, result.audioBuffer, reading);
			}
			// the model failed (or its account is switched off / gone): no other model, no browser voice. One plain
			// sentence first, then the original error - in the notification and on the card, so it stays visible.
			// DEMOW-0142 (fix 5): the sentence and the `Original error:` marker come once; `reason` carries the
			// error of the service word for word (an `Original error: HTTP 500 ...` line included), so the marker is
			// only added when the service error does not bring its own. The model in the sentence is the one the
			// request was sent with (`speech.modelId`), not a model read again now (fix: the pick can change while
			// the request runs).
			const reason = result.error || 'the speech service returned no audio';
			readerReadings.release(reading); // no voice will come
			this.reportFailure(trimmed, source, page, speech.modelId, reason);
			return undefined;
		} catch (err) {
			readerReadings.release(reading);
			const reason = (err as Error | undefined)?.message || String(err);
			this.reportFailure(trimmed, source, page, speech.modelId, reason);
			return undefined;
		}
	}

	/** One notification (plain sentence + original error) and one card row that keeps the same message visible.
	 * Reading the same text again with the same message refreshes the row instead of stacking another one (no second
	 * notice); a different message is noticed again (DEMOW-0142 fix 3). `reason` is the error of the service word for
	 * word; the plain sentence (with the model the request went out with) and the marker are put in front of it once
	 * (fix 5). The repeat check compares the FINAL message, so the same text with the same result is noticed once. */
	private reportFailure(text: string, source: string | undefined, page: number | undefined, modelId: string, reason: string): void {
		const message = `Could not generate audio with the speech model '${modelId}'. ${/original error:/i.test(reason) ? reason : `Original error: ${reason}`}`;
		const repeat = this.lastText === text && this.lastMessage === message;
		if (!repeat) {
			this.options.notificationService.error(message);
		}
		this.lastText = text;
		this.lastMessage = message;
		const clip: IReaderAudioClip = { fileName: '', text, source, page, createdAt: Date.now(), browserVoice: true, fallbackReason: message };
		this.options.onClipSaved(clip);
	}

	/** Writes a synthesized wav under the ticket attachments, stores the clip and makes the Note child ticket. */
	private async saveClip(text: string, source: string | undefined, page: number | undefined, audio: Uint8Array, reading: IReaderReading): Promise<IReaderAudioClip> {
		const fileName = readerAudioFileName(text);
		const dir = URI.joinPath(this.options.ticketFolder, 'attachments', READER_AUDIO_FOLDER);
		await withTicketAttachmentChange(this.options.fileService, this.options.ticketFolder, 'User', async () => {
			if (!(await this.options.fileService.exists(dir))) {
				await this.options.fileService.createFolder(dir);
			}
			await this.options.fileService.writeFile(URI.joinPath(dir, fileName), VSBuffer.wrap(audio));
		});
		const clip: IReaderAudioClip = { fileName, text, source, page, createdAt: Date.now() };
		this.options.onClipSaved(clip, reading);
		// B4: a Note child ticket with the text and the audio as a real attachment; a failure is not silent: one
		// plain sentence first, then the original error (DEMOW-0131). makeNoteTicket hands the clip back with the
		// note's folder once the note exists, so the card stores it (DEMOW-0123).
		this.noteTicketDone = this.makeNoteTicket(clip).then(() => undefined).catch(err => {
			this.options.notificationService.error(`Could not make the note for the read aloud. Original error: ${(err as Error | undefined)?.message || String(err)}`);
		});
		return clip;
	}

	/** Resolves when the read aloud Note child ticket (and its audio attachment copy) is done. */
	get noteTicketMade(): Promise<void> {
		return this.noteTicketDone ?? Promise.resolve();
	}

	/**
	 * The Note child ticket of one clip: the spoken text, the source line, the audio file path and the
	 * audio attachment. Resolves to what {@link IQuickNotesConversionService.createTicketFromText} made, so
	 * the caller can store the note's folder on the clip (DEMOW-0123).
	 */
	private async makeNoteTicket(clip: IReaderAudioClip): Promise<ITextTicketResult> {
		const types = await this.options.conversionService.getTicketTypes(undefined).catch(() => []);
		const noteType = types.find(t => t.id.toLowerCase() === 'note') ?? types[0];
		const sourceLine = readerSourceLabel(clip.source, clip.page);
		const result = await this.options.conversionService.createTicketFromText({
			parent: this.options.ticketFolder,
			ticketType: noteType?.id ?? 'note',
			title: makeNoteTitle(clip.text),
			description: [
				quoteSelection(clip.text),
				'',
				sourceLine && `${sourceLine}${clip.page ? `, page ${clip.page}` : ''}`,
				`Read aloud. Audio file: ${readerAudioRelativePath(clip.fileName)}`,
				'',
				'## My notes'
			].filter(line => line !== undefined && line !== '').join('\n'),
			userRequest: 'Read a passage aloud from the Reader component (note with the spoken text and audio).',
			sourceLabel: `the Reader document${clip.source ? ` "${clip.source}"` : ''}`,
			parentLabel: this.options.ticketFolder.path.split('/').pop() ?? this.options.ticketFolder.path
		});
		// the note carries the audio as a real attachment too: copy the clip's file into the note's
		// attachments/reader-audio/ (best effort - the description path is already there)
		try {
			const srcBytes = await this.options.fileService.readFile(URI.joinPath(this.options.ticketFolder, 'attachments', READER_AUDIO_FOLDER, clip.fileName));
			const noteDir = result.folder;
			const noteAudioDir = URI.joinPath(noteDir, 'attachments', READER_AUDIO_FOLDER);
			await withTicketAttachmentChange(this.options.fileService, noteDir, 'User', async () => {
				if (!(await this.options.fileService.exists(noteAudioDir))) {
					await this.options.fileService.createFolder(noteAudioDir);
				}
				await this.options.fileService.writeFile(URI.joinPath(noteAudioDir, clip.fileName), srcBytes.value);
			});
		} catch { /* the attachment is a bonus: the note description already points at the audio */ }
		// the notes list shows the new note right away, with the clip updated to carry the note's folder
		// (the read aloud note is a real Note child ticket, B5)
		this.options.onNoteMade?.({ ...clip, noteTicket: result.folder.toString() });
		return result;
	}
}

/**
 * The audio panel of one clip: a play / pause button (codicons), the clip text next to it and an
 * `audio` element (B4: play the clip in the card and see the words it speaks). The bytes are read
 * from the ticket's attachments and played through a blob URL, like the media player does. A saved
 * clip without an audio file (the browser-voice records of older versions, or a failed read aloud)
 * shows its text and, when it carries a reason, that reason wrapped so it is fully visible.
 *
 * DEMOW-0147: the row does not own the sound. What sounds (the audio element, whether it should play) is the
 * reading ({@link IReaderReading}), which outlives the row: a card that is drawn again takes the reading of the old
 * row over (`takeAudio` / `adoptAudio`) and the sound goes on. The row writes `Playing` only while it really plays.
 *
 * Icons: the repo's codicon set has `play` but no `pause`, so the pause state uses `debugPause`
 * (`codicon-debug-pause`); the old `codicon-pause` string does not exist and showed no icon
 * (DEMOW-0129).
 */
export class ReaderAudioPlayer extends Disposable {

	private readonly element: HTMLElement;
	private audio: HTMLAudioElement;
	private readonly playButton: HTMLButtonElement;
	private readonly playIcon: HTMLElement;
	private readonly body: HTMLElement;
	private readonly audioText: HTMLElement;
	private readonly statusLine: HTMLElement;
	/** What this row shows: its audio element, and whether it should sound. */
	private reading: IReaderReading;
	/** The listeners on the audio element (another row attaches its own when it takes the element over). */
	private readonly mediaListeners = this._register(new DisposableStore());
	private loadToken = 0;
	/** How many times the play button of this row was pressed (a fact written on the row). */
	private plays = 0;
	/** True while the audio of this row really plays (it follows the audio element, not a wish). */
	private playing = false;
	/** True once the voice really moved while this row showed it. */
	private started = false;
	private startAttempts = 0;
	private startWatch: number | undefined;
	/** The last paused time written on the row (undefined: nothing written yet). */
	private recordedPausedTime: number | undefined;
	private disposed = false;
	/** True once the reading of this row was handed on: the sound is not this row's to stop any more. */
	private handedOff = false;
	/** Why the last start was refused: a plain sentence, then the original error (the UI rule). */
	private lastPlayError: string | undefined;

	/** The clip this row shows. */
	get clipValue(): IReaderAudioClip {
		return this.clip;
	}

	/** True while this row's audio plays (started, not paused, not ended). */
	get isPlaying(): boolean {
		return this.playing;
	}

	/** True while the reading must outlive this row: it waits to start, it plays, or the user paused it half way. */
	get keepsReading(): boolean {
		return readerReadings.has(this.reading) && (this.reading.wantsPlay || (this.reading.loaded && this.audio.paused && this.audio.currentTime > 0 && !this.audio.ended));
	}

	/** `card`: the card this row belongs to; without it the sound ends with the row. */
	constructor(parent: HTMLElement, private readonly clip: IReaderAudioClip, private readonly fileService: IFileService, card?: string) {
		super();
		// DEMOW-0159 (Notes cards): the voice card is a small card like the note cards: the play / pause button in a
		// row of its own on top (the Source button of the card goes next to it), the words it speaks and, when there
		// is a message, that message below. No file name or page is written next to the text any more: the Source
		// button's tooltip says where the words came from.
		this.element = append(parent, $('div.reader-audio-clip'));

		// the buttons of the card: the play / pause button; the notes view inserts the Source button in front of it
		this.actions = append(this.element, $('div.reader-audio-head'));

		this.playButton = append(this.actions, $('button.reader-audio-play', { type: 'button', title: 'Play the read aloud audio' }));
		this.playIcon = append(this.playButton, $('span'));
		this.playIcon.className = ThemeIcon.asClassName(Codicon.play);
		this.playButton.style.display = 'inline-flex';
		this.playButton.style.alignItems = 'center';
		this.playButton.style.justifyContent = 'center';
		this.playButton.style.cursor = 'pointer';
		this.playButton.setAttribute('aria-label', `Play the read aloud audio${clip.source ? ` from ${clip.source}` : ''}`);
		// theme colours, so the button is readable in dark and in light (B9)
		this.playButton.style.background = 'var(--vscode-button-secondaryBackground, rgba(128, 128, 128, 0.25))';
		this.playButton.style.color = 'var(--vscode-button-secondaryForeground, currentColor)';
		this.playButton.style.border = '1px solid var(--vscode-button-border, transparent)';
		this.playButton.style.borderRadius = '2px';
		this.playButton.style.padding = '3px 6px';
		this.playButton.style.minWidth = '26px';
		this.playButton.style.flexShrink = '0';

		// the words that are spoken: the text of the selection, wrapped; a click on the card expands the card in
		// place (the notes view), so a long passage is not cut for good
		this.body = append(this.element, $('div.reader-audio-body'));
		this.audioText = append(this.body, $('div.reader-audio-text'));
		this.audioText.textContent = clip.text;

		this.statusLine = append(this.body, $('div.reader-audio-status'));
		this.statusLine.textContent = clip.browserVoice ? this.noAudioStatus() : '';

		this.audio = append(this.element, $('audio')) as HTMLAudioElement;
		this.dressAudio();
		this.reading = { card, clip, audio: this.audio, loaded: false, wantsPlay: false, row: this };

		this._register(addDisposableListener(this.playButton, EventType.CLICK, () => { this.onPlayPressed(); }));
	}

	/** The button row of this card (the play / pause button); the notes view puts the Source button in it. */
	readonly actions: HTMLElement;

	get domNode(): HTMLElement {
		return this.element;
	}

	/** The audio element has no controls and no size of its own: the row's button is the control. */
	private dressAudio(): void {
		this.audio.preload = 'metadata';
		this.audio.style.width = '0';
		this.audio.style.height = '0';
		this.audio.style.overflow = 'hidden';
	}

	/** One press of the play button: a press while the audio plays pauses it right where it is, the next one goes on
	 * from that spot. A start stops the reading that plays, so only one sounds at a time. */
	private onPlayPressed(): void {
		this.plays += 1;
		this.element.setAttribute('data-reader-audio-plays', String(this.plays));
		this.element.setAttribute('data-reader-audio-pressed', 'true');
		// a saved browser-voice record (or a failed read aloud) has no audio file to play: the button says so
		if (this.clip.browserVoice || !this.clip.fileName) {
			this.statusLine.textContent = this.noAudioStatus();
			return;
		}
		if (this.playing) {
			this.reading.wantsPlay = false; // a pause is a pause: nothing starts it again but the user
			this.audio.pause();
			return;
		}
		this.reading.wantsPlay = true;
		readerReadings.keep(this.reading);
		if (this.reading.loaded) { // else it starts as soon as the file is read (see load)
			readerReadings.stopOthers(this.reading);
			this.play();
		}
	}

	private play(): void {
		this.recordedPausedTime = undefined; // the time starts moving again
		try {
			Promise.resolve(this.audio.play()).catch(err => { this.notePlayError(err); });
		} catch (err) {
			this.notePlayError(err);
		}
	}

	/** A refused start is shown on the row (one plain sentence, then the original error), not dropped. */
	private notePlayError(err: unknown): void {
		if (this.disposed || this.handedOff || !this.reading.wantsPlay || this.playing) {
			return; // stopped on purpose, or it plays by now
		}
		this.lastPlayError = `The audio did not start by itself. Original error: ${(err as Error | undefined)?.message || String(err)}`;
		this.element.setAttribute('data-reader-audio-play-error', this.lastPlayError);
		this.statusLine.textContent = this.lastPlayError;
	}

	/** Starts the voice by itself, from the beginning. A refused start is tried again every 250 ms for 20 s; the tries
	 * end when the voice moves, when the user pauses it, or when another reading starts. */
	private startByItself(): void {
		if (this.startWatch !== undefined) {
			return;
		}
		const tryStart = () => {
			this.startAttempts += 1;
			this.element.setAttribute('data-reader-audio-attempts', String(this.startAttempts));
			this.play();
		};
		tryStart();
		const watch = mainWindow.setInterval(() => {
			if (this.started || this.handedOff || !this.reading.wantsPlay) {
				mainWindow.clearInterval(watch);
				this.startWatch = undefined;
			} else if (!this.audio.paused) {
				if (this.audio.currentTime > 0) {
					this.markPlaying();
				}
			} else if (this.startAttempts < 80) {
				tryStart();
			} else {
				this.reading.wantsPlay = false; // the row stays ready for a press
			}
		}, 250);
		this.startWatch = watch;
		this._register(toDisposable(() => mainWindow.clearInterval(watch)));
	}

	/** The voice really moves now. */
	private markPlaying(): void {
		this.started = true;
		this.element.setAttribute('data-reader-audio-started', 'true');
		if (this.lastPlayError !== undefined) {
			this.lastPlayError = undefined;
			this.element.removeAttribute('data-reader-audio-play-error');
		}
		this.setPlaying(true);
		readerReadings.stopOthers(this.reading);
	}

	/** A row the card drew again and that plays nothing shows its file and stays ready for a press; a pause of the
	 * user stays a pause. */
	notifyRedraw(): void {
		if (this.disposed || this.clip.browserVoice || !this.clip.fileName) {
			return; // a row without an audio file makes no sound, there is nothing to keep
		}
		this.element.setAttribute('data-reader-audio-draw', 'ready');
		if (!this.playing) {
			this.setPlaying(false);
		}
	}

	/** Reads the clip's audio from the ticket attachments. With `autoplay` it starts by itself as soon as it is read;
	 * without it the row waits for a press. A row that took over a reading which has its voice already reads nothing. */
	async load(ticketFolder: URI, autoplay = true): Promise<void> {
		if (this.clip.browserVoice || !this.clip.fileName) {
			// no audio file (a saved browser-voice record or a failed read aloud): the row shows the text and,
			// when there is a reason, that reason - wrapped, so the whole message stays visible (DEMOW-0142)
			this.statusLine.textContent = this.noAudioStatus();
			return;
		}
		const reading = this.reading;
		if (reading.loaded) {
			return;
		}
		if (autoplay) {
			reading.wantsPlay = true;
		}
		const token = ++this.loadToken;
		const stale = () => token !== this.loadToken || this.disposed || this.handedOff || reading !== this.reading || reading.loaded;
		try {
			const uri = URI.joinPath(ticketFolder, 'attachments', READER_AUDIO_FOLDER, this.clip.fileName);
			const data = await this.fileService.readFile(uri);
			if (stale()) {
				return; // the row is gone, or another row read it meanwhile
			}
			const before = reading.url; // the silence of the click
			reading.url = URL.createObjectURL(new Blob([data.value.buffer.slice(0)], { type: 'audio/wav' }));
			this.audio.src = reading.url; // the SAME element: the browser let it play in the click
			reading.loaded = true;
			if (before) {
				URL.revokeObjectURL(before);
			}
			this.followAudio();
		} catch (err) {
			if (stale()) {
				return;
			}
			reading.wantsPlay = false;
			// plain sentence first, then the original error (UI rule); no file name is written on the card (item 9)
			this.statusLine.textContent = `Could not load the audio file. Original error: ${String((err as Error | undefined)?.message || err)}`;
		}
	}

	/** Shows the audio as it is now and follows it. A voice that should play and stands still is started here (from
	 * where it is: the beginning, or the spot it had reached); one that plays already is left alone. */
	private followAudio(): void {
		this.attachMediaListeners();
		const { paused, ended, currentTime } = this.audio;
		if (!paused && !ended && currentTime > 0) {
			this.markPlaying();
		} else if (this.reading.wantsPlay && !ended) {
			this.setPlaying(false);
			this.startByItself();
		} else {
			this.reading.wantsPlay = false; // the user paused it, or it came to its end between two rows
			this.setPlaying(false);
		}
	}

	private attachMediaListeners(): void {
		const a = this.audio;
		this.mediaListeners.clear();
		const on = (type: string, fn: () => void) => this.mediaListeners.add(addDisposableListener(a, type, fn));
		// `playing` (the media moves) says it plays; `play` only says that a start was asked, also a refused one
		on('playing', () => { this.markPlaying(); });
		const stopped = () => {
			if (!a.paused && !a.ended) {
				return; // an old event: it plays again by now
			}
			if (this.started) {
				this.reading.wantsPlay = false; // (the pause of a refused start is not one: the tries go on)
			}
			this.setPlaying(false);
		};
		on('pause', stopped);
		on('ended', stopped);
		on('loadedmetadata', () => { this.showTime(); });
		on('timeupdate', () => {
			if (!this.playing && !a.paused && !a.ended && a.currentTime > 0) {
				this.markPlaying();
			}
			this.showTime();
		});
		// the media events of this row in order, written on the row, so one can see which path a start took
		const mediaEvents: string[] = [];
		for (const type of ['play', 'waiting', 'stalled', 'canplay', 'loadedmetadata', 'error']) {
			on(type, () => {
				mediaEvents.push(type);
				this.element.setAttribute('data-reader-audio-events', mediaEvents.slice(-30).join(','));
			});
		}
		// the row writes its own playback time on itself; a paused time is written once and then stays
		const keep = mainWindow.setInterval(() => {
			const time = String(Number(a.currentTime.toFixed(2)));
			if (a.paused) {
				if (this.recordedPausedTime !== a.currentTime) {
					this.recordedPausedTime = a.currentTime;
					this.element.setAttribute('data-reader-audio-time', time);
					this.element.setAttribute('data-reader-audio-paused', 'true');
				}
			} else if (a.currentTime > 0) {
				this.element.setAttribute('data-reader-audio-time', time);
				this.element.setAttribute('data-reader-audio-paused', 'false');
			}
		}, 250);
		this.mediaListeners.add(toDisposable(() => mainWindow.clearInterval(keep)));
	}

	/** The playback state of this clip: the codicon on the button, the state on the row, the highlight and the status
	 * line all follow it (B4). The line says `Playing` only while the audio really plays; no file name is written on
	 * the card (DEMOW-0159 item 9: the Source button's tooltip says where the words came from). */
	private setPlaying(playing: boolean): void {
		this.playing = playing;
		// the repo's codicon set has `play` and `debugPause` but no `pause` (DEMOW-0129)
		this.playIcon.className = ThemeIcon.asClassName(playing ? Codicon.debugPause : Codicon.play);
		this.playButton.title = playing ? 'Pause the read aloud audio' : 'Play the read aloud audio';
		// the row states its own playback on itself, so a real check in the running app can read it (B4)
		this.element.setAttribute('data-reader-audio-playing', playing ? 'true' : 'false');
		// highlight the words being read while playing, so the user sees the text that is spoken
		this.audioText.style.background = playing ? 'var(--vscode-editor-hoverHighlightBackground, rgba(148, 163, 184, 0.25))' : 'transparent';
		this.audioText.style.borderRadius = playing ? '3px' : '0';
		if (this.clip.browserVoice || !this.clip.fileName) {
			this.statusLine.textContent = this.noAudioStatus();
		} else if (this.lastPlayError === undefined) {
			this.statusLine.textContent = playing ? 'Playing' : '';
			this.showTime();
		}
	}

	/** The status line text of a clip without an audio file: the reason when there is one, else a plain note. */
	private noAudioStatus(): string {
		if (this.clip.fallbackReason) {
			// a failed read aloud: one plain sentence first, then the original error (UI rule), wrapped in full
			return this.clip.fallbackReason;
		}
		return 'No audio file saved (older browser voice record). Read the text aloud again with a speech model set.';
	}

	/** Shows how far the audio has played (`Playing 0:03 / 0:21`), so a real playback is visible in
	 * the card; while it does not play, the same line without the word `Playing`. No file name is written (item 9). */
	private showTime(): void {
		if (!this.reading.loaded || !Number.isFinite(this.audio.duration) || this.lastPlayError !== undefined) {
			return;
		}
		const clock = (seconds: number) => {
			const total = Math.max(0, Math.round(seconds));
			return `${Math.floor(total / 60)}:${`${total % 60}`.padStart(2, '0')}`;
		};
		const playing = this.playing && !this.audio.paused && this.audio.currentTime < this.audio.duration;
		this.statusLine.textContent = `${playing ? 'Playing ' : ''}${clock(this.audio.currentTime)} / ${clock(this.audio.duration)}`;
	}

	override dispose(): void {
		if (!this.disposed) {
			this.disposed = true;
			if (!this.handedOff) {
				readerReadings.release(this.reading); // the sound ends with the row
			}
			clearNode(this.element);
		}
		super.dispose();
	}

	/** The row that replaces another one shows `reading` from now on, with its audio element `a` (undefined: the reading
	 * brought none, the element of this row is used). Nothing is stopped or started from the beginning by it. */
	adoptAudio(a: HTMLAudioElement | undefined, reading: IReaderReading = { card: undefined, clip: this.clip, audio: a, loaded: true, wantsPlay: !!a && !a.paused }): void {
		if (a && a !== this.audio) {
			const old = this.audio;
			const parent = old.parentNode;
			this.audio = a;
			this.dressAudio();
			if (parent) {
				parent.insertBefore(a, old); // in one step from where it was: the browser does not pause it
				old.remove();
			}
		}
		reading.audio = this.audio;
		this.reading = reading;
		readerReadings.attach(reading, this);
		if (reading.loaded) {
			this.followAudio();
		} else {
			this.audio.pause(); // the silence of the click did its work: only the voice plays in a row
		}
	}

	/** Hands the reading of this row on: the element keeps its state (playing or paused, its time) and waits for the row
	 * that takes it over. `boxTop`: how far the read aloud box is scrolled now. */
	takeAudio(boxTop?: number): HTMLAudioElement {
		this.handedOff = true;
		this.mediaListeners.clear();
		this.reading.boxTop = boxTop;
		readerReadings.park(this.reading);
		return this.audio;
	}
}
