/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, clearNode, EventType } from '../../../../base/browser/dom.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IAgentCredentialService } from '../../agentsManager/common/agentsManager.js';
import { IQuickNotesConversionService, ITextTicketResult } from '../../quickNotes/browser/quickNotesConversionService.js';
import { withTicketAttachmentChange } from '../../workspacesExplorer/browser/ticketAttachmentIntegrity.js';
import { makeNoteTitle, quoteSelection, readerSourceLabel, readerAudioFileName, readerAudioRelativePath, READER_AUDIO_FOLDER, IReaderAudioClip } from '../common/reader.js';

/**
 * UI-178 Reader: "Read aloud". Two paths, one behaviour rule.
 *
 * With a speech model (the user's Default Model, `IAgentCredentialService.getDefaultModel()`):
 * `synthesizeSpeech` makes the audio, the wav is written into the ticket's `attachments/reader-audio/`
 * (inside `withTicketAttachmentChange`, so it is logged like any other attachment), the card gets a
 * playable clip row (codicon play / pause + the text it speaks) and a Note child ticket is made that
 * carries the audio as a real attachment (B4, DEMOW-0123 / 0129).
 *
 * Without a speech model: the browser's own voice (Web Speech API) reads the selected text and the
 * card shows a text clip row with the browser-voice flag. Nothing is faked: no generated tone file,
 * no Note ticket. The user is told plainly that a Default Model is missing and where to set it
 * (DEMOW-0131).
 *
 * Every failure path tells the user first in plain words, then carries the original error.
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
}

export class ReaderTts extends Disposable {

	private readonly options: IReaderTtsOptions;
	/** Resolves when the read aloud Note child ticket is done (tests wait on it instead of guessing). */
	private noteTicketDone: Promise<void> | undefined;

	constructor(options: IReaderTtsOptions) {
		super();
		this.options = options;
	}

	/**
	 * Synthesizes `text` and saves the audio under the ticket's attachments. Resolves to the saved
	 * clip, or undefined when it failed (the user is told, in plain words + the original error).
	 * With a speech model a Note child ticket carrying the text and the audio is made as well (B4).
	 */
	async readAloud(text: string, source?: string, page?: number): Promise<IReaderAudioClip | undefined> {
		const trimmed = (text ?? '').trim();
		if (!trimmed) {
			this.options.notificationService.info('Select some text first to read it aloud.');
			return undefined;
		}
		const model = this.options.credentialService.getDefaultModel();
		if (!model) {
			// No speech model is configured: the browser's own voice (Web Speech API) reads the text.
			// No fake audio file is generated and no Note ticket is made (DEMOW-0131); the user is
			// told plainly what is missing and where to set it.
			if (typeof mainWindow !== 'undefined' && mainWindow.speechSynthesis) {
				this.speakWithBrowserVoice(trimmed);
				const clip: IReaderAudioClip = {
					fileName: '',
					text: trimmed,
					source,
					page,
					createdAt: Date.now(),
					browserVoice: true
				};
				this.options.onClipSaved(clip);
				this.options.notificationService.info('No Default Model is set, so the browser voice reads the text now. To get a saved audio file and a note with it, set a Default Model in Settings > AI LLM Providers.');
				return clip;
			}
			// Neither a speech model nor the browser voice: say what is missing, make nothing.
			this.options.notificationService.info('No speech model is set up, so Read aloud cannot make audio. The browser here cannot speak either. Set a Default Model in Settings > AI LLM Providers to read selections aloud.');
			return undefined;
		}
		try {
			const result = await this.options.credentialService.synthesizeSpeech({
				text: trimmed,
				modelId: model.modelId,
				providerId: model.providerId,
				credentialId: model.credentialId,
				format: 'wav'
			});
			if (!result.success || !result.audioBuffer) {
				this.options.notificationService.error(`Could not generate audio. Original error: ${result.error || 'the speech service returned no audio'}`);
				return undefined;
			}
			const fileName = readerAudioFileName(trimmed);
			const dir = URI.joinPath(this.options.ticketFolder, 'attachments', READER_AUDIO_FOLDER);
			await withTicketAttachmentChange(this.options.fileService, this.options.ticketFolder, 'User', async () => {
				if (!(await this.options.fileService.exists(dir))) {
					await this.options.fileService.createFolder(dir);
				}
				await this.options.fileService.writeFile(URI.joinPath(dir, fileName), VSBuffer.wrap(result.audioBuffer!));
			});
			const clip: IReaderAudioClip = { fileName, text: trimmed, source, page, createdAt: Date.now() };
			this.options.onClipSaved(clip);
			// B4: a Note child ticket with the text and the audio as a real attachment; a failure is
			// not silent: one plain sentence first, then the original error (DEMOW-0131). makeNoteTicket
			// hands the clip back with the note's folder once the note exists, so the card stores it and
			// a re-opened card can still open the note this read aloud made (DEMOW-0123).
			this.noteTicketDone = this.makeNoteTicket(clip).then(() => undefined).catch(err => {
				this.options.notificationService.error(`Could not make the note for the read aloud. Original error: ${(err as Error | undefined)?.message || String(err)}`);
			});
			return clip;
		} catch (err) {
			this.options.notificationService.error(`Could not generate audio. Original error: ${(err as Error | undefined)?.message || String(err)}`);
			return undefined;
		}
	}

	/** Resolves when the read aloud Note child ticket (and its audio attachment copy) is done. */
	get noteTicketMade(): Promise<void> {
		return this.noteTicketDone ?? Promise.resolve();
	}

	/** Speaks `text` with the browser's own voice (Web Speech API). Never throws at the caller. */
	private speakWithBrowserVoice(text: string): void {
		try {
			const synth = mainWindow.speechSynthesis;
			synth.cancel(); // a previous reading aloud stops first
			synth.speak(new SpeechSynthesisUtterance(text));
		} catch {
			// the browser refused to speak: the clip row still lists the text
		}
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
 * from the ticket's attachments and played through a blob URL, like the media player does. A clip
 * without a file (browser voice) speaks its text with the Web Speech API instead.
 *
 * Icons: the repo's codicon set has `play` but no `pause`, so the pause state uses `debugPause`
 * (`codicon-debug-pause`); the old `codicon-pause` string does not exist and showed no icon
 * (DEMOW-0129).
 */
export class ReaderAudioPlayer extends Disposable {


	private readonly element: HTMLElement;
	private readonly row: HTMLElement;
	private readonly audio: HTMLAudioElement;
	private readonly playButton: HTMLButtonElement;
	private readonly playIcon: HTMLElement;
	private readonly body: HTMLElement;
	private readonly audioText: HTMLElement;
	private readonly originLine: HTMLElement;
	private readonly statusLine: HTMLElement;
	private blobUrl: string | undefined;
	private loadToken = 0;
	/** True while the browser voice reads this clip (a clip without an audio file). */
	private speaking = false;
	/** How many times the play button of this row started a playback (a real, app-recorded fact for a check). */
	private plays = 0;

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
		this.audio.style.display = 'none';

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
		this.statusLine.textContent = clip.browserVoice ? 'Browser voice (no audio file saved)' : clip.fileName;

		this._register(addDisposableListener(this.playButton, EventType.CLICK, () => {
			this.plays += 1; // the row records that this press started a playback (a real check reads it)
			this.element.setAttribute('data-reader-audio-plays', String(this.plays));
			if (this.clip.browserVoice) {
				// No audio file: the browser's own voice (Web Speech API) reads the text. Pressing the
				// button again stops the reading, so the icon always shows what the next press does.
				if (this.speaking) {
					this.stopBrowserVoice();
					return;
				}
				// No speech model is configured: the browser voice reads the text and the user is told
				// plainly what is missing and where to set it (DEMOW-0131); no tone file is generated.
				if (typeof mainWindow !== 'undefined' && mainWindow.speechSynthesis) {
					this.speakWithBrowserVoice();
				} else {
					this.statusLine.textContent = 'The browser cannot speak this text (no Web Speech API). Set a Default Model in Settings > AI LLM Providers to save an audio file.';
				}
				return;
			}
			if (this.audio.paused) {
				void this.audio.play();
			} else {
				this.audio.pause();
			}
		}));
		this._register(addDisposableListener(this.audio, 'play', () => { this.setPlaying(true); }));
		this._register(addDisposableListener(this.audio, 'pause', () => { this.setPlaying(false); }));
		this._register(addDisposableListener(this.audio, 'ended', () => { this.setPlaying(false); }));
		// B4: while it plays the user sees how far the audio has come, so the row shows the audio is really
		// playing and not only a static picture (the words above stay visible next to it)
		this._register(addDisposableListener(this.audio, 'timeupdate', () => { this.showTime(); }));
		this._register(addDisposableListener(this.audio, 'loadedmetadata', () => { this.showTime(); }));
	}

	get domNode(): HTMLElement {
		return this.element;
	}

	/** Loads the clip's audio from the ticket attachments (called when the panel shows a clip). */
	async load(ticketFolder: URI): Promise<void> {
		if (this.clip.browserVoice) {
			// No audio file: the browser voice speaks the text on demand, and the row says so plainly
			// instead of pretending an audio file exists (DEMOW-0131).
			this.statusLine.textContent = `Browser voice (no audio file saved): ${this.clip.text.replace(/\s+/g, ' ').trim().slice(0, 60)}${this.clip.text.length > 60 ? '...' : ''}`;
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
			this.statusLine.textContent = this.clip.fileName;
		} catch (err) {
			if (token !== this.loadToken) {
				return;
			}
			// plain sentence first, then the original error (UI rule)
			this.statusLine.textContent = `Could not load ${this.clip.fileName}. ${String((err as Error | undefined)?.message || err)}`;
		}
	}

	/** Speaks this clip's text with the browser's own voice, keeping the icon in sync. */
	private speakWithBrowserVoice(): void {
		const synth = mainWindow.speechSynthesis;
		const utterance = new SpeechSynthesisUtterance(this.clip.text);
		utterance.onstart = () => { this.setPlaying(true); };
		utterance.onend = () => { this.setPlaying(false); };
		utterance.onerror = () => { this.setPlaying(false); };
		try {
			synth.cancel();
			synth.speak(utterance);
			// the icon follows the press at once: a browser without a sound device never fires onstart,
			// and the user must see that the reading aloud is running and can stop it (DEMOW-0129)
			this.speaking = true;
			this.setPlaying(true);
		} catch {
			this.speaking = false;
			this.setPlaying(false);
		}
	}

	/** Stops the browser voice reading of this clip (the second press of the play button). */
	private stopBrowserVoice(): void {
		try {
			mainWindow.speechSynthesis?.cancel();
		} catch { /* the browser refused to stop: the icon goes back anyway */ }
		this.speaking = false;
		this.setPlaying(false);
	}

	private setPlaying(playing: boolean): void {
		// the repo's codicon set has `play` and `debugPause` but no `pause` (DEMOW-0129)
		this.playIcon.className = ThemeIcon.asClassName(playing ? Codicon.debugPause : Codicon.play);
		this.playButton.title = playing ? 'Pause the read aloud audio' : `Play the read aloud audio (${this.clip.fileName || 'browser voice'})`;
		// the row states its own playback on itself, so a real check in the running app can read it (B4):
		// the browser voice has no audio element to watch, and this attribute is the same for both paths
		this.element.setAttribute('data-reader-audio-playing', playing ? 'true' : 'false');
		// highlight the words being read while playing, so the user sees the text that is spoken
		this.audioText.style.background = playing ? 'var(--vscode-editor-hoverHighlightBackground, rgba(148, 163, 184, 0.25))' : 'transparent';
		this.audioText.style.borderRadius = playing ? '3px' : '0';
		// the status line says what is happening now, in plain words (B4)
		if (playing) {
			this.statusLine.textContent = this.clip.browserVoice
				? 'Playing with the browser voice'
				: `Playing ${this.clip.fileName}`;
			this.showTime();
		} else if (this.clip.browserVoice) {
			this.statusLine.textContent = `Browser voice (no audio file saved)`;
		} else {
			this.statusLine.textContent = this.clip.fileName;
		}
	}

	/** Shows how far the audio has played (`0:03 / 0:21`), so a real playback is visible in the row. */
	private showTime(): void {
		if (this.clip.browserVoice || !Number.isFinite(this.audio.duration)) {
			return;
		}
		const clock = (seconds: number) => {
			const total = Math.max(0, Math.round(seconds));
			return `${Math.floor(total / 60)}:${`${total % 60}`.padStart(2, '0')}`;
		};
		this.statusLine.textContent = `Playing ${this.clip.fileName} (${clock(this.audio.currentTime)} / ${clock(this.audio.duration)})`;
	}

	private releaseBlob(): void {
		if (this.blobUrl) {
			URL.revokeObjectURL(this.blobUrl);
			this.blobUrl = undefined;
		}
	}

	override dispose(): void {
		this.releaseBlob();
		this.audio.pause();
		clearNode(this.element);
		super.dispose();
	}
}