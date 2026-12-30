/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, clearNode, EventType } from '../../../../base/browser/dom.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IAgentCredentialService, SPEECH_MODEL_SETTING_PLACE } from '../../agentsManager/common/agentsManager.js';
import { IQuickNotesConversionService, ITextTicketResult } from '../../quickNotes/browser/quickNotesConversionService.js';
import { withTicketAttachmentChange } from '../../workspacesExplorer/browser/ticketAttachmentIntegrity.js';
import { makeNoteTitle, quoteSelection, readerSourceLabel, readerAudioFileName, readerAudioRelativePath, READER_AUDIO_FOLDER, IReaderAudioClip } from '../common/reader.js';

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
	/** Called with the saved clip (file name + text) so the card can store it. */
	readonly onClipSaved: (clip: IReaderAudioClip) => void;
	/**
	 * Called after the read aloud Note child ticket was made, with the clip updated to carry the note's
	 * folder (`noteTicket`), so the card can store it and refresh its notes list right away (B4, B5).
	 */
	readonly onNoteMade?: (clip: IReaderAudioClip) => void;
	/** DEMOW-0142 (round 2, a diagnostic line like the widget's own `[Reader] row draw` logs): where the
	 * claim / start facts of a reading are written so a later look can see which path one press took. */
	readonly log?: (line: string) => void;
}

/**
 * DEMOW-0142 (round 2, fix 2 - the delayed audio starts by itself): a browser refuses the FIRST audible
 * `play()` of a fresh audio element once the click's permission window has passed, and a real speech service
 * answers seconds later (the measured 8 s / 20 s waits). The probe of this repo (the same isolated instance,
 * real clicks, no autoplay flags) shows what the engine DOES allow: an element that was started inside the
 * window keeps its playback when its `src` is swapped later - while it plays (the swap resumes with the new
 * file) or even after its clip ended (the swap's play() is accepted). So a real Read aloud press starts a
 * silent element right away (no sound, all-zero samples), and the row of the audio that arrives takes THAT
 * element over: the reading begins from the beginning by itself, 0, 8 or 20 seconds after the press.
 * A press without a claim (an older path, a failure) keeps the retry watch of `startAutoplay` as it is.
 */
interface IReaderAudioClaim { readonly element: HTMLAudioElement; readonly url: string | undefined; readonly folder: string; readonly madeAt: number; readonly resumeAt?: number }

const readerAudioClaims: IReaderAudioClaim[] = [];
/** A claim is usable for one minute: after that it is released (the reading failed or was never drawn). */
const READER_AUDIO_CLAIM_MS = 60_000;
/** The silent clip lasts long enough for a slow speech service; its samples are all zero (no sound). */
const READER_AUDIO_CLAIM_SECONDS = 45;

function silentWavUrl(): string | undefined {
	try {
		const rate = 16000;
		const n = Math.floor(rate * READER_AUDIO_CLAIM_SECONDS);
		const buf = new ArrayBuffer(44 + n * 2);
		const dv = new DataView(buf);
		const ascii = (o: number, s: string): void => { for (let i = 0; i < s.length; i++) { dv.setUint8(o + i, s.charCodeAt(i)); } };
		ascii(0, 'RIFF'); dv.setUint32(4, 36 + n * 2, true); ascii(8, 'WAVE'); ascii(12, 'fmt ');
		dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
		dv.setUint32(24, rate, true); dv.setUint32(28, rate * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
		ascii(36, 'data'); dv.setUint32(40, n * 2, true);
		return URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
	} catch {
		return undefined; // no Blob / URL here (a unit-test shim): there is simply no claim
	}
}

/** Starts the silent element of one press (in the click's own task, so the browser accepts it). */
function claimAudioPlayback(folder: string, log?: (line: string) => void): void {
	const now = Date.now();
	for (let i = readerAudioClaims.length - 1; i >= 0; i--) {
		if (now - readerAudioClaims[i].madeAt > READER_AUDIO_CLAIM_MS) {
			releaseAudioClaim(readerAudioClaims[i]);
			readerAudioClaims.splice(i, 1);
		}
	}
	const url = silentWavUrl();
	if (!url) {
		log?.('[Reader] audio claim: no silent url');
		return;
	}
	try {
		const AudioCtor = (mainWindow as unknown as { Audio?: new (src?: string) => HTMLAudioElement }).Audio;
		if (typeof AudioCtor !== 'function') {
			URL.revokeObjectURL(url);
			log?.('[Reader] audio claim: no Audio constructor here');
			return;
		}
		const element = new AudioCtor(url);
		readerAudioClaims.push({ element, url, folder, madeAt: now });
		log?.(`[Reader] audio claim: made (${readerAudioClaims.length} open)`);
		void element.play().then(() => {
			log?.('[Reader] audio claim: silent element plays');
		}).catch(err => {
			log?.(`[Reader] audio claim: silent element refused (${String((err as Error | undefined)?.name || err)})`);
		});
	} catch (err) {
		log?.(`[Reader] audio claim: failed (${String((err as Error | undefined)?.message || err)})`);
	}
}

function releaseAudioClaim(claim: IReaderAudioClaim): void {
	try {
		claim.element.pause();
		claim.element.removeAttribute('src');
		claim.element.load();
	} catch { /* the element is gone already */ }
	if (claim.url) {
		try {
			URL.revokeObjectURL(claim.url);
		} catch { /* nothing to release */ }
	}
}

/** The next press's claimed element for this card (oldest first), undefined when the press made none. */
export function takeClaimedAudio(folder: string, log?: (line: string) => void): { readonly element: HTMLAudioElement; readonly resumeAt?: number } | undefined {
	const index = readerAudioClaims.findIndex(c => c.folder === folder && Date.now() - c.madeAt <= READER_AUDIO_CLAIM_MS);
	if (index < 0) {
		log?.(`[Reader] audio claim: none open for this card (${readerAudioClaims.length} claims in all)`);
		return undefined;
	}
	const claim = readerAudioClaims.splice(index, 1)[0];
	// the element has loaded and is playing from the blob already: dropping the URL releases the silent bytes
	// the moment the row gives it the real audio file (the element keeps playing)
	if (claim.url) {
		try {
			URL.revokeObjectURL(claim.url);
		} catch { /* nothing to release */ }
	}
	return { element: claim.element, resumeAt: claim.resumeAt };
}

/** DEMOW-0142 (round 2): a row that TOOK the claim and is thrown out with its card (a page re-draw while the
 * reading waits to start, or a re-draw while it plays) gives the element back: it still carries the press's
 * permission window, and the row of the SAME reading drawn by the next card takes it - and, when the reading
 * had already started, its `resumeAt` spot, so the re-drawn card goes on from there instead of falling silent.
 * A claim given back holds no silent URL; it expires with the press window. */
function returnClaimedAudio(a: HTMLAudioElement, folder: string, resumeAt?: number): void {
	try {
		if (readerAudioClaims.some(c => c.element === a)) {
			return; // it was never lost: no second copy
		}
		readerAudioClaims.push({ element: a, url: undefined, folder, madeAt: Date.now(), resumeAt });
	} catch { /* no claims here */ }
}

/** Drops a card's claims whose reading never came (a failure, or a hint): stops the silent elements. */
function releaseAudioClaimsOf(folder: string): void {
	for (let i = readerAudioClaims.length - 1; i >= 0; i--) {
		if (readerAudioClaims[i].folder === folder) {
			releaseAudioClaim(readerAudioClaims[i]);
			readerAudioClaims.splice(i, 1);
		}
	}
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
		// DEMOW-0142: only the speech model the user set is used. A chat model, another key and the browser's own voice
		// are never tried; when none is set the user is told what is missing and where to set it.
		const speech = this.options.credentialService.getSpeechModel();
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
		try {
			// DEMOW-0142 (round 2, fix 2): claim the playback NOW, inside the press: a speech service can take
			// seconds, and the engine then refuses the first audible play() of a fresh element (NotAllowedError).
			claimAudioPlayback(this.options.ticketFolder.toString(), line => this.options.log?.(line));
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
				return await this.saveClip(trimmed, source, page, result.audioBuffer);
			}
			// the model failed (or its account is switched off / gone): no other model, no browser voice. One plain
			// sentence first, then the original error - in the notification and on the card, so it stays visible.
			// DEMOW-0142 (fix 5): the sentence and the `Original error:` marker come once; `reason` carries the
			// error of the service word for word (an `Original error: HTTP 500 ...` line included), so the marker is
			// only added when the service error does not bring its own. The model in the sentence is the one the
			// request was sent with (`speech.modelId`), not a model read again now (fix: the pick can change while
			// the request runs).
			const reason = result.error || 'the speech service returned no audio';
			releaseAudioClaimsOf(this.options.ticketFolder.toString()); // no audio will come: stop the silent element
			this.reportFailure(trimmed, source, page, speech.modelId, reason);
			return undefined;
		} catch (err) {
			releaseAudioClaimsOf(this.options.ticketFolder.toString());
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
	private async saveClip(text: string, source: string | undefined, page: number | undefined, audio: Uint8Array): Promise<IReaderAudioClip> {
		const fileName = readerAudioFileName(text);
		const dir = URI.joinPath(this.options.ticketFolder, 'attachments', READER_AUDIO_FOLDER);
		await withTicketAttachmentChange(this.options.fileService, this.options.ticketFolder, 'User', async () => {
			if (!(await this.options.fileService.exists(dir))) {
				await this.options.fileService.createFolder(dir);
			}
			await this.options.fileService.writeFile(URI.joinPath(dir, fileName), VSBuffer.wrap(audio));
		});
		const clip: IReaderAudioClip = { fileName, text, source, page, createdAt: Date.now() };
		this.options.onClipSaved(clip);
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
 * Icons: the repo's codicon set has `play` but no `pause`, so the pause state uses `debugPause`
 * (`codicon-debug-pause`); the old `codicon-pause` string does not exist and showed no icon
 * (DEMOW-0129).
 */
export class ReaderAudioPlayer extends Disposable {


	private readonly element: HTMLElement;
	private readonly row: HTMLElement;
	/** DEMOW-0142 (round 2, fix 2): the audio element of this row - the press's claimed (silent-primed) element
	 * when there is one (see useClaimedAudio), else the element the row built itself. */
	private audio: HTMLAudioElement;
	private readonly playButton: HTMLButtonElement;
	private readonly playIcon: HTMLElement;
	private readonly body: HTMLElement;
	private readonly audioText: HTMLElement;
	private readonly originLine: HTMLElement;
	private readonly statusLine: HTMLElement;
	private blobUrl: string | undefined;
	private loadToken = 0;
	/** How many times the play button of this row started a playback (a real, app-recorded fact for a check). */
	private plays = 0;
	/** DEMOW-0148: true once the play / pause / time listeners of the audio element are attached (load or
	 * adoptAudio), so they are attached only once and the `play` event of the first start does not queue a second. */
	private playbackListeners = false;
	/** DEMOW-0148: true while this row's audio really plays (read from the audio element itself); a render of
	 * the card reads it to know which row must keep playing. It follows the audio, NOT a wish, so a pause the
	 * user makes is kept: the row records the paused state and does not resume by itself. */
	private playing = false;
	/** DEMOW-0147 (the row's text follows the audio): the clip has a real audio file (not a browser-voice / failed
	 * record). The status line writes `Playing <file>` only while the audio element is not paused and did not reach
	 * its end, so a row that is not playing never writes `Playing` (the text of the line matches the truth). */
	private hasAudio = false;
	/** DEMOW-0148: the last currentTime recorded while the audio was paused (undefined: nothing recorded yet). */
	private recordedPausedTime: number | undefined;
	/** DEMOW-0148: true once this row was disposed (the autoplay retry stops with it). */
	private disposed = false;
	/** DEMOW-0142 (round 2): true once takeAudio() handed this row's audio element to the row that replaces it:
	 * the element keeps playing with the new row, so dispose must not pause it. */
	private handedOff = false;
	/** DEMOW-0142 (round 2): the card folder of the claim (silent-primed) element this row took (undefined: the row
	 * built its own element). A row that never started gives that element back to the claim list on dispose. */
	private claimFolder: string | undefined;
	/** DEMOW-0147 (the autoplay of a real Read aloud press): true once this row really started at least once
	 *  (the audio element left `paused` on its own, after a `play` / `playing` event of it). The start is watched
	 *  with this flag instead of a `play()` promise: an isolated Electron instance can leave the element paused
	 *  after a call that resolved, and the element's own events are what say when it really plays. */
	private startedByItself = false;
	/** DEMOW-0147: how many times the autoplay of this row was tried (a fact for a check, written on the row). */
	private startAttempts = 0;
	/** DEMOW-0147: the watch that retries the autoplay start of this row (undefined: none running). */
	private autoplayWatch: number | undefined;
	/** DEMOW-0147: the element whose `play` / `playing` event means this row really started (the element of this
	 * row, or the one it took over in `adoptAudio`); the watch below checks it instead of a `play()` promise. */
	private startWatchElement: HTMLAudioElement | undefined;
	/** DEMOW-0147 (the autoplay fix): true once the user pressed THIS row's play button and the audio is paused on
	 * purpose (a pause of the user). A later user gesture (the autoplay watch / `notifyUserGesture`) must then NOT
	 * resume this row by itself: a pause is a pause. Cleared when the row starts again (a continue). */
	private userPaused = false;
	/** DEMOW-0147 (the second autoplay round): the reason of the last refused start of this row, in plain words plus
	 * the original error of the browser (the UI rule: a plain sentence first, then the original error). undefined:
	 * no refusal was seen. It is written on the row (`data-reader-audio-play-error`) and shown in the status line,
	 * so a start the program refused for a moment is visible instead of lost (a real speech service can take a few
	 * seconds before the audio is ready and the browser then refuses the first `play()` calls). */
	private lastPlayError: string | undefined;
	/** DEMOW-0142 (round 2, fix 3): the spot (seconds) a re-draw asks this row to resume a started reading at;
	 * the autoplay seeks there BEFORE its first start, so a reading that already played never comes back from
	 * the beginning. undefined: a fresh reading, it starts from the beginning. */
	private pendingStartFrom: number | undefined;

	/** DEMOW-0148: the audio elements of the OTHER rows of this card (the card passes them when it draws the rows),
	 * so a row can stop them when it starts and only one clip plays at a time. */
	private otherAudioElements: HTMLAudioElement[] = [];
	/** DEMOW-0147 (the autoplay fix): the audio of this row already started once (a press of its button, or the audio
	 * it took over in `adoptAudio`): a card that draws its rows anew knows this row has played and keeps its audio. */
	private playedOnce = false;

	/** True once this row's play button was really pressed (a fact a check reads on the row). */
	get hasBeenPressed(): boolean {
		return this.playedOnce;
	}

	/** The clip this row shows (read by the card: which clip is playing, which one carries a note). */
	get clipValue(): IReaderAudioClip {
		return this.clip;
	}

	/** True while this row's audio plays (started, not ended); a card render keeps this row playing across re-renders (DEMOW-0147). */
	get isPlaying(): boolean {
		return this.playing;
	}

	/** True when this row was built for `clip` (the same clip, also after its note ticket was stored on it). */
	isPlayingClipOf(clip: IReaderAudioClip): boolean {
		return this.clip.text === clip.text && this.clip.fileName === clip.fileName;
	}

	constructor(parent: HTMLElement, private readonly clip: IReaderAudioClip, private readonly fileService: IFileService) {
		super();
		this.element = append(parent, $('div.reader-audio-clip'));
		this.element.style.padding = '4px 0';

		// one row: the play button on the left, the words it speaks and where they came from on the right
		this.row = append(this.element, $('div.reader-audio-row'));

		this.playButton = append(this.row, $('button.reader-audio-play', { type: 'button', title: `Play the read aloud audio (${clip.fileName || 'browser voice'})` }));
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

		this.audio = append(this.row, $('audio')) as HTMLAudioElement;
		this.audio.preload = 'metadata';
		// DEMOW-0147: the audio element is hidden but still rendered (a zero-size box, not display:none), so the
		// browser keeps it playable and an autoplaying clip really starts and its time moves forward.
		this.audio.style.width = '0';
		this.audio.style.height = '0';
		this.audio.style.overflow = 'hidden';

		// the words that are spoken: the first lines of the selection, wrapped so a long passage does not
		// stretch the row, plus one line saying where the selection came from (B4: see the words)
		this.body = append(this.row, $('div.reader-audio-body'));

		this.audioText = append(this.body, $('div.reader-audio-text'));
		const shown = clip.text.replace(/\s+/g, ' ').trim();
		this.audioText.textContent = shown.length > 160 ? `${shown.slice(0, 160)}...` : shown;

		this.originLine = append(this.body, $('div.reader-audio-origin'));
		const origin = readerSourceLabel(clip.source, clip.page);
		this.originLine.textContent = origin || (clip.browserVoice ? 'Browser voice reading' : clip.fileName);

		this.statusLine = append(this.body, $('div.reader-audio-status'));
		this.statusLine.textContent = clip.browserVoice ? this.noAudioStatus() : clip.fileName;

		this._register(addDisposableListener(this.playButton, EventType.CLICK, () => { this.onPlayPressed(); }));
	}

	/** DEMOW-0147 (the autoplay fix): one real press of this row's play button. The first press starts the audio (and
	 * stops the rows of the card that play, so only one clip plays at a time); a press while the audio plays pauses it
	 * right where it is and the next one continues from that spot. The state is read from the audio element itself, so
	 * a pause stays a pause and nothing resumes the audio by itself. The audio element survives the press: a re-draw of
	 * the card while a reading is made (the card saves its value, the Note child ticket arrives) hands the SAME element
	 * to the new row ({@link adoptAudio}), so the reading goes on from the same spot without a restart. */
	private onPlayPressed(): void {
		this.plays += 1; // the row records that this press started a playback (a fact a check reads)
		this.element.setAttribute('data-reader-audio-plays', String(this.plays));
		// the row records that its play button was really pressed (a fact a check reads on the row)
		this.playedOnce = true;
		this.element.setAttribute('data-reader-audio-pressed', 'true');
		// a saved browser-voice record (or a failed read aloud) has no audio file to play: the button says so
		if (this.clip.browserVoice || !this.clip.fileName) {
			this.statusLine.textContent = this.noAudioStatus();
			return;
		}
		if (this.audio.paused || !this.playing) {
			// a start or a continue (the first press of a row, or the press after a pause): the audio plays from where it
			// stands (the beginning while nothing was played yet, the paused spot after a pause)
			this.userPaused = false;
			// DEMOW-0142 (round 2, fix 4): the row does not CLAIM this press plays - its `playing` event says when
			// the media really moved (a press of the user always carries the gesture the browser wants).
			void this.playAudio(this.otherAudioElements).catch(err => { this.notePlayError(err); });
		} else {
			this.userPaused = true; // a pause of the user: the audio stays paused right where it is
			this.audio.pause();
		}
	}

	/** DEMOW-0147 (the second autoplay round): records a refused start of this row: one plain sentence, then the
	 * original error of the browser (the UI rule). The reason is written on the row (`data-reader-audio-play-error`)
	 * and shown in the status line while the audio is not playing, so a start the program refused for a moment is
	 * visible instead of dropped. A row that plays again clears it. */
	private notePlayError(err: unknown): void {
		if (this.disposed) {
			return;
		}
		const original = (err as Error | undefined)?.message || String(err);
		this.lastPlayError = `The audio did not start by itself. Original error: ${original}`;
		this.element.setAttribute('data-reader-audio-play-error', this.lastPlayError);
		if (this.hasAudio && (this.audio.paused || !this.playing)) {
			this.statusLine.textContent = this.lastPlayError;
		}
	}

	get domNode(): HTMLElement {
		return this.element;
	}

	/** DEMOW-0147 (the autoplay fix): starts this row's audio by itself (the just-made reading), from the beginning
	 * and once. The start is watched with the element's OWN events (`play` / `playing`), not with a `play()` promise:
	 * an isolated Electron instance can leave the element paused after a call that resolved, and then the start is
	 * tried again until the element really plays. The tries last long enough for a speech service that takes a few
	 * seconds before the audio is ready (20 s: 80 tries every 250 ms), so a slow voice is not left without its start;
	 * the browser's refusal of a start (`NotAllowedError` while the page waits for a user gesture) is recorded, not
	 * dropped, and the tries go on. A pause or an end the user makes on this row stops the tries (a pause is a pause,
	 * an ended clip does not start again by itself). The element can be handed to a row drawn anew (`adoptAudio`)
	 * while the watch runs; the watch then follows that element. */
	private startAutoplay(): void {
		if (this.autoplayWatch) {
			return; // already watched: one autoplay per row
		}
		const markStarted = () => {
			if (this.startedByItself) {
				return;
			}
			this.startedByItself = true;
			this.element.setAttribute('data-reader-audio-started', 'true');
			// the start really happened: the refusal the row carried was from the wait, not the truth now
			this.lastPlayError = undefined;
			this.element.removeAttribute('data-reader-audio-play-error');
			// DEMOW-0142 (round 2, fix 4): the row states it plays from the REAL start on (the audio element was
			// caught unpaused), so the status line writes `Playing` only while the audio really plays.
			this.playing = true;
			this.setPlaying(true);
		};
		// DEMOW-0142 (round 2, the NotAllowedError fix): the start is marked by what the element DOES, not by the
		// `play()` call it refused. A refused autoplay fires `play` and then a quick `pause` (the element leaves
		// `paused` for a moment and the promise rejects): that is NOT a start. A `play` whose element stays
		// unpaused WITHOUT the media moving (no `playing`, no time past 0) is a stall, not a start either: only
		// the `playing` event (the browser says the media is really moving) marks one, plus the watch below which
		// also marks one when the time of the element passes 0.
		this._register(addDisposableListener(this.audio, 'playing', markStarted));
		this.startWatchElement = this.audio;
		let userStopped = false;
		// DEMOW-0142 (round 2, the NotAllowedError fix): a `pause` only ENDS the tries when it is a real one:
		// after the row really started, a pause of the user (userPaused) or an ended clip. The quick pause of a
		// REFUSED start ends no tries: the refusal is recorded and the row keeps waiting for its one start.
		const stopRetry = () => {
			if (this.startedByItself || this.userPaused) {
				userStopped = true;
			}
		};
		this._register(addDisposableListener(this.audio, 'pause', stopRetry));
		this._register(addDisposableListener(this.audio, 'ended', () => { userStopped = true; }));
		const tryStart = () => {
			if (this.disposed || userStopped || this.startedByItself) {
				return; // the row is gone, the user stopped it, or the element really plays: no more tries
			}
			this.startAttempts += 1;
			this.element.setAttribute('data-reader-audio-attempts', String(this.startAttempts));
			if (this.pendingStartFrom !== undefined) {
				if (this.audio.readyState < 1) {
					return; // the file is not loaded enough to seek yet: the watch tries again, never from 0
				}
				const at = this.pendingStartFrom;
				this.pendingStartFrom = undefined;
				try {
					this.audio.currentTime = at; // DEMOW-0142 (round 2, fix 3): resume a started reading at its spot
				} catch { /* the spot was refused: the reading starts where the element stands */ }
			}
			try {
				// DEMOW-0147 (the second autoplay round): a refusal is recorded on the row and the watch keeps trying
				void this.playAudio(this.otherAudioElements).catch(err => { this.notePlayError(err); });
			} catch (err) { this.notePlayError(err); }
		};
		tryStart();
		// the watch: while the watched element is still paused and nothing started, try again. The element's own
		// `playing` event (markStarted) ends the tries; a pause / end of the user on this row ends them too.
		const watch = mainWindow.setInterval(() => {
			const el = this.startWatchElement ?? this.audio;
			if (this.startedByItself || this.disposed || userStopped) {
				mainWindow.clearInterval(watch);
				return;
			}
			if (!el.paused && el.currentTime > 0) {
				markStarted(); // the element really plays: the row started by itself
				mainWindow.clearInterval(watch);
				return;
			}
			// DEMOW-0147 (the autoplay fix): the element is still paused. A row the user paused on its own is left
			// alone: a pause is a pause. Otherwise the start is kept trying until the element really plays, so a
			// refused autoplay starts for good once the user really pressed the card. The tries last 20 s (80 tries
			// every 250 ms): a real speech service can take a few seconds before the audio is ready, and the browser
			// refuses the first `play()` calls while it waits for a user gesture; a refusal is recorded and the tries
			// go on, so a slow voice still gets its one start.
			if (this.userPaused) {
				mainWindow.clearInterval(watch); // the user paused this row on its own: a pause is a pause
				return;
			}
			if (this.otherAudioElements.some(other => other !== el && !other.paused && other.currentTime > 0.1)) {
				userStopped = true;
				mainWindow.clearInterval(watch); // another clip of the card plays: only one clip plays at a time, this row yields
				return;
			}
			if (this.startAttempts < 80) {
				tryStart(); // still paused: try to start again (a refusal is recorded and does not stop the tries)
			} else {
				mainWindow.clearInterval(watch); // 20 s were not enough: the row stays ready for a press
			}
		}, 250);
		this.autoplayWatch = watch;
		this._register(toDisposable(() => mainWindow.clearInterval(watch)));
	}

	/** DEMOW-0148: the audio element of this row (the card passes it to the other rows, so a row can stop it when
	 * it starts and only one clip plays at a time). */
	audioNode(): HTMLAudioElement {
		return this.audio;
	}

	/** DEMOW-0148: the audio elements of the OTHER rows of this card (the card sets them when it draws the rows). */
	setOtherAudioElements(others: HTMLAudioElement[]): void {
		this.otherAudioElements = others;
	}

	/** DEMOW-0147 (the autoplay fix): a row the card drew again (a save of the card, the Note child ticket of a
	 * reading) keeps the clip it shows without a sound: the row is ready for a press. The card hands the audio element
	 * of the row it replaces to {@link adoptAudio} instead, so a reading that already plays goes on from the same spot.
	 * A row the user paused on its own keeps that pause (a pause is a pause). */
	notifyRedraw(): void {
		if (this.disposed || this.clip.browserVoice || !this.clip.fileName) {
			return; // a row without an audio file makes no sound, there is nothing to keep playing
		}
		this.statusLine.textContent = this.clip.fileName; // the file, not `Playing`: the row is not playing on its own here
		this.element.setAttribute('data-reader-audio-draw', 'ready');
		if (this.audio.paused && this.userPaused) {
			this.setPlaying(false); // the user paused this row: it stays paused where it is
		}
	}

	/** Loads the clip's audio from the ticket attachments (called when the panel shows a clip). A clip with an
	 * audio file starts by itself as soon as it is loaded (DEMOW-0142 item 2); `autoplay` false keeps an older
	 * record ready for a press instead, so the card never lets several rows play at the same time. */
	async load(ticketFolder: URI, autoplay = true, startFrom?: number): Promise<void> {
		if (this.clip.browserVoice || !this.clip.fileName) {
			// no audio file (a saved browser-voice record or a failed read aloud): the row shows the text and,
			// when there is a reason, that reason - wrapped, so the whole message stays visible (DEMOW-0142)
			this.statusLine.textContent = this.noAudioStatus();
			return;
		}
		const token = ++this.loadToken;
		try {
			const uri = URI.joinPath(ticketFolder, 'attachments', READER_AUDIO_FOLDER, this.clip.fileName);
			const data = await this.fileService.readFile(uri);
			if (token !== this.loadToken) {
				return; // another clip was shown while loading
			}
			this.releaseBlob();
			const bytes = data.value.buffer;
			const blob = new Blob([bytes.slice(0)], { type: 'audio/wav' });
			this.blobUrl = URL.createObjectURL(blob);
			this.audio.src = this.blobUrl;
			this.hasAudio = true; // the row has a real audio file: its status line may say `Playing` while it plays
			// DEMOW-0142 item 2 + DEMOW-0147: with autoplay the audio starts by itself as soon as it is loaded, from
			// the beginning and ONCE. The start is watched with the element's OWN events (`play` / `playing`), not with
			// a `play()` promise: an isolated Electron instance can leave the element paused after a call that resolved,
			// and then the start is tried again until the element really plays. The listeners (and the time record) are
			// attached before the start, so the row really shows the pause icon while it plays and its time moves
			// forward. Without autoplay (an older record on a re-rendered card) the row stays ready and its play button
			// starts it. A pause or an end the user makes on THIS row stops the tries (a pause is a pause, an ended clip
			// does not start again by itself).
			this.attachPlaybackListeners();
			if (autoplay) {
				// DEMOW-0142 (round 2, fix 4): the row does NOT state `Playing` while its audio still waits for a
				// real start - the status line follows the audio element (its `play` / `pause` / `playing` events
				// and the start watched by startAutoplay). A refusal (NotAllowedError) is recorded on the row, not
				// dropped, and the tries go on; when the element really starts the row says Playing from then on.
				this.pendingStartFrom = typeof startFrom === 'number' && startFrom > 0 ? startFrom : undefined;
				this.startAutoplay();
			} else {
				// the row shows the state of the audio as it is (the pause icon while it plays); a later `play` / `pause`
				// event of the element updates it again on its own
				this.setPlaying(!this.audio.paused);
			}
		} catch (err) {
			if (token !== this.loadToken) {
				return;
			}
			// plain sentence first, then the original error (UI rule)
			this.statusLine.textContent = `Could not load ${this.clip.fileName}. ${String((err as Error | undefined)?.message || err)}`;
		}
	}

	/** DEMOW-0148: the play / pause / time listeners of the audio element are attached once, when the clip is
	 * loaded or the audio is taken over (adoptAudio), so the `play` event of that start does not queue a second
	 * play. They follow the audio element itself: `play` and `ended` mark it playing, `pause` (a press of the user
	 * or a stop of another row) marks it paused and is KEPT - nothing resumes the audio by itself. While the audio
	 * plays the row records its own playback time on itself (a check reads it; a paused time does not move). */
	private attachPlaybackListeners(): void {
		if (this.playbackListeners) {
			return;
		}
		this.playbackListeners = true;
		// DEMOW-0142 (round 2, fix 4): the row states `Playing` from the media's OWN truth: `playing` (the browser
		// says the media moves) always marks it; `play` (a start was asked, even one the browser refused or a
		// stall that never began to move) marks it only for a row that already really started once - a resume of
		// a pause. A waiting row therefore shows its file, not `Playing` (the text matches the truth).
		this._register(addDisposableListener(this.audio, 'playing', () => { this.playing = true; this.setPlaying(true); }));
		this._register(addDisposableListener(this.audio, 'play', () => { if (this.startedByItself) { this.playing = true; this.setPlaying(true); } }));
		this._register(addDisposableListener(this.audio, 'pause', () => { this.playing = false; this.setPlaying(false); }));
		this._register(addDisposableListener(this.audio, 'ended', () => { this.playing = false; this.setPlaying(false); }));
		// DEMOW-0142 (round 2, a diagnostic like the other data-reader-audio-* facts on the row): the media events
		// of this row in order, so a check can SEE which path a start took (refused, stalled, moved).
		const mediaEvents: string[] = [];
		for (const type of ['play', 'waiting', 'stalled', 'canplay', 'loadedmetadata', 'error']) {
			this._register(addDisposableListener(this.audio, type, () => {
				mediaEvents.push(type);
				this.element.setAttribute('data-reader-audio-events', mediaEvents.slice(-30).join(','));
			}));
		}
		// B4: while it plays the user sees how far the audio has come, so the row shows the audio is really
		// playing and not only a static picture (the words above stay visible next to it). DEMOW-0147: the same
		// line without `Playing` while the audio is paused or reached its end (the text matches the truth).
		this._register(addDisposableListener(this.audio, 'timeupdate', () => { this.showTime(); }));
		this._register(addDisposableListener(this.audio, 'loadedmetadata', () => { this.showTime(); }));
		this._register(addDisposableListener(this.audio, 'pause', () => { this.showTime(); }));
		this._register(addDisposableListener(this.audio, 'ended', () => { this.showTime(); }));
		// DEMOW-0147: the row records its own playback time while its audio plays, also on a row that took the
		// audio over (adoptAudio). A paused time is recorded once and then stays: the time moves only with the audio.
		const keep = mainWindow.setInterval(() => {
			if (this.audio.paused) {
				if (this.recordedPausedTime === this.audio.currentTime) {
					return; // the paused time is already recorded: it stays where the user paused it
				}
				this.recordedPausedTime = this.audio.currentTime;
				this.element.setAttribute('data-reader-audio-time', String(Number(this.audio.currentTime.toFixed(2))));
				this.element.setAttribute('data-reader-audio-paused', 'true');
				return;
			}
			if (this.audio.currentTime > 0) {
				this.element.setAttribute('data-reader-audio-time', String(Number(this.audio.currentTime.toFixed(2))));
				this.element.setAttribute('data-reader-audio-paused', 'false');
			}
		}, 250);
		this._register(toDisposable(() => mainWindow.clearInterval(keep)));
	}

	/** DEMOW-0148: starts this row's audio (from the beginning while nothing was played yet, from the spot it was
	 * paused at after a pause) and stops every other row of the card, so only one clip plays at a time. The state
	 * is read from the audio element itself, so the row shows the pause icon while it plays and its time moves
	 * forward. The promise of the browser play call: a refusal (an older record, a stopped element) is caught by
	 * the caller and the row stays ready for a press. `others` are the audio elements of the other rows of the card
	 * (the card passes them, so no selector is needed); each one that is not this row's element is stopped. */
	private playAudio(others: HTMLAudioElement[] = []): Promise<void> {
		if (this.clip.browserVoice || !this.clip.fileName) {
			return Promise.resolve(); // a row without an audio file (an old browser voice record) makes no sound
		}
		for (const other of others) {
			if (other !== this.audio && !other.paused) {
				other.pause(); // only one clip plays at a time: the row that starts stops the one that plays
			}
		}
		this.recordedPausedTime = undefined; // the time starts moving again
		return this.audio.play();
	}

	/** The playback state of this clip: the codicon on the button, the state on the row, the highlight and
	 * the status line all follow it (B4). DEMOW-0147: the status line says `Playing <file>` ONLY while this row's
	 * audio really plays (the audio element is not paused and did not reach its end), so a row that is not playing
	 * never writes `Playing` (the text of the line matches the truth); a row with a real audio file that is ready
	 * for a press shows its file name. */
	private setPlaying(playing: boolean): void {
		// the repo's codicon set has `play` and `debugPause` but no `pause` (DEMOW-0129)
		this.playIcon.className = ThemeIcon.asClassName(playing ? Codicon.debugPause : Codicon.play);
		this.playButton.title = playing ? 'Pause the read aloud audio' : `Play the read aloud audio (${this.clip.fileName || 'browser voice'})`;
		// the row states its own playback on itself, so a real check in the running app can read it (B4)
		this.element.setAttribute('data-reader-audio-playing', playing ? 'true' : 'false');
		// highlight the words being read while playing, so the user sees the text that is spoken
		this.audioText.style.background = playing ? 'var(--vscode-editor-hoverHighlightBackground, rgba(148, 163, 184, 0.25))' : 'transparent';
		this.audioText.style.borderRadius = playing ? '3px' : '0';
		// the status line says what is happening now, in plain words (B4): `Playing` only while the audio really plays
		if (playing) {
			this.statusLine.textContent = this.clip.browserVoice || !this.clip.fileName
				? this.noAudioStatus()
				: `Playing ${this.clip.fileName}`;
			this.showTime();
		} else if (this.clip.browserVoice || !this.clip.fileName) {
			this.statusLine.textContent = this.noAudioStatus();
		} else {
			this.statusLine.textContent = this.clip.fileName;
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

	/** Shows how far the audio has played (`Playing old-one.wav (0:03 / 0:21)`), so a real playback is visible in
	 * the row. DEMOW-0147: while the audio is NOT playing (paused by the user, or reached its end) the same line is
	 * written WITHOUT the word `Playing` (`old-one.wav (0:03 / 0:21)`), so the text of the line matches the truth. */
	private showTime(): void {
		if (!this.hasAudio || !Number.isFinite(this.audio.duration)) {
			return;
		}
		const clock = (seconds: number) => {
			const total = Math.max(0, Math.round(seconds));
			return `${Math.floor(total / 60)}:${`${total % 60}`.padStart(2, '0')}`;
		};
		const playing = !this.audio.paused && this.audio.currentTime < this.audio.duration;
		this.statusLine.textContent = `${playing ? 'Playing ' : ''}${this.clip.fileName} (${clock(this.audio.currentTime)} / ${clock(this.audio.duration)})`;
	}

	private releaseBlob(): void {
		if (this.blobUrl) {
			URL.revokeObjectURL(this.blobUrl);
			this.blobUrl = undefined;
		}
	}

	override dispose(): void {
		this.disposed = true;
		const returnsClaim = this.claimFolder !== undefined && !this.handedOff;
		if (!returnsClaim) {
			this.releaseBlob();
		}
		if (returnsClaim) {
			// DEMOW-0142 (round 2): this row took the press's primed element and is thrown out with its card
			// before the reading got its start (a page re-draw on the way): give the element back, so the row
			// of the SAME reading drawn by the next card takes IT and still gets its one start. A row that had
			// really started gives its spot back too - the next card's row goes on from there.
			returnClaimedAudio(this.audio, this.claimFolder!, this.startedByItself ? this.audio.currentTime : undefined);
			this.claimFolder = undefined;
		}
		if (!this.handedOff) {
			this.audio.pause(); // the element leaves this row in a stopped state; a taken-over one plays on
		}
		clearNode(this.element);
		super.dispose();
	}

	/** DEMOW-0147 (the autoplay fix): the card hands a row that was drawn again the audio element of the row it
	 * replaces, so a reading that already plays goes on WITHOUT a restart (no stop, no start from the beginning) while
	 * the Note child ticket arrives and the card saves its value. The new row shows the state of the audio as it is:
	 * the pause icon while it plays, the time of it, the highlight on the words. A paused audio that this row is to
	 * start (autoplay: the just-made reading) is started from the beginning; a paused audio of a row that waits for a
	 * press is kept where it is and starts on the next press of the row's button. */
	adoptAudio(a: HTMLAudioElement, autoplay = false): void {
		if (a !== this.audio) {
			// DEMOW-0142 (round 2, fix 2): the row takes THAT element over, not a copy of its src: a re-draw of
			// a reading whose start came from the press's permission window keeps the element the engine
			// already accepted. A copied src is a FRESH audible element and the engine refuses it (probe of
			// DEMOW-0142 round 2: swap on the primed element plays, a fresh element after the window does not).
			try {
				const old = this.audio;
				const parent = old.parentNode;
				if (parent) {
					parent.insertBefore(a, old);
					old.remove();
				}
				this.audio = a; // a parentless element (a test stand-in) is taken over too
			} catch { /* unusable element: the row keeps its own one and loads from the file */ }
		}
		this.hasAudio = true; // the row keeps a real audio file (the one it took over)
		this.playedOnce = true; // the audio of this row already started once: the card keeps it playing across re-draws
		this.startWatchElement = this.audio; // the row's own watch follows THIS row's element (the one taken over)
		this.attachPlaybackListeners();
		if (autoplay || !a.paused) {
			// DEMOW-0142 (round 2, fix 1): the row never CLAIMS a start from the taken element's state (an element
			// the browser refused shows `paused: false` for a moment - that is not a playing reading). The row
			// goes on TRYING from the spot the taken element stands at, and the element's OWN `playing` event
			// says when the reading really goes on. A waiting row keeps its retry watch through a re-draw.
			this.pendingStartFrom = a.currentTime > 0 ? a.currentTime : undefined;
			this.startAutoplay();
		} else {
			// a paused audio of a row that waits for a press: the row stays truthful (no `Playing`, no start)
			this.playing = false;
			this.setPlaying(false);
			this.statusLine.textContent = this.clip.browserVoice || !this.clip.fileName ? this.noAudioStatus() : this.clip.fileName;
			this.showTime(); // a paused audio: the line shows the file and the spot it stands at, without `Playing`
		}
	}

	/** DEMOW-0142 (round 2, fix 2): the row takes over the silent element the Read aloud press started inside the
	 * playback-permission window (claimAudioPlayback). load() gives THIS element the real audio file: the swap
	 * starts the reading by itself even when the speech service answered many seconds after the press (the engine
	 * accepts a later src swap of an element it already let play, and refuses a fresh audible element whose press
	 * window has passed). Only a row that has not loaded or taken any audio yet can take a claim. */
	useClaimedAudio(a: HTMLAudioElement, folder?: string): void {
		if (this.disposed || this.playbackListeners || this.blobUrl || this.audio === a) {
			return; // the row already has its audio
		}
		try {
			a.preload = 'metadata';
			a.style.width = '0';
			a.style.height = '0';
			a.style.overflow = 'hidden';
			const old = this.audio;
			const parent = old.parentNode;
			if (parent) {
				parent.insertBefore(a, old);
				old.remove();
			}
			this.audio = a;
			this.claimFolder = folder;
			// DEMOW-0142 (round 2, a fact for the check): did the silent start of the press really go through -
			// the swap on a playing element is what the engine accepts, one it refused is worth nothing.
			this.element.setAttribute('data-reader-audio-claim', (!a.paused && a.currentTime > 0) ? `playing@${a.currentTime.toFixed(1)}` : 'paused');
		} catch {
			/* the claim is unusable: the row keeps its own element and the retry watch */
		}
	}

	/** DEMOW-0147 (the autoplay fix): the audio element of this row, handed to the row that takes over the same clip
	 * when the card draws its rows anew (a save of the card, the Note child ticket of the reading). The element keeps
	 * its own state (playing or paused, its time) and lives on with the new row: nothing is stopped or restarted by the
	 * re-draw. The row itself is torn down afterwards (its button listeners, its blob URL). */
	takeAudio(): HTMLAudioElement {
		const a = this.audio;
		this.handedOff = true; // the element lives on with another row: dispose must not pause it
		this.playbackListeners = false; // the new row attaches its own listeners to the element it adopts
		this.blobUrl = undefined; // the blob lives on with the element; this row no longer releases it
		clearNode(this.element);
		return a;
	}
}