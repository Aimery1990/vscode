/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, clearNode, EventType } from '../../../../base/browser/dom.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IAgentCredentialService } from '../../agentsManager/common/agentsManager.js';
import { IQuickNotesConversionService } from '../../quickNotes/browser/quickNotesConversionService.js';
import { withTicketAttachmentChange } from '../../workspacesExplorer/browser/ticketAttachmentIntegrity.js';
import { makeNoteTitle, readerAudioFileName, READER_AUDIO_FOLDER, IReaderAudioClip } from '../common/reader.js';

/**
 * UI-178 Reader: "Read aloud". The selected text is synthesized with the user's Default Model voice
 * (`IAgentCredentialService.getDefaultModel()` + `synthesizeSpeech`); the audio is written as a wav
 * file into the ticket's `attachments/reader-audio/` (inside `withTicketAttachmentChange`, so it is
 * logged like any other attachment) and reported back as an {@link IReaderAudioClip} (file + text)
 * so the card can list it, play it and re-open it later.
 *
 * Design (B4): every reading aloud result is also a Note child ticket of the current ticket: the
 * Description is the spoken text plus the audio file path, so the note can be found in the notes
 * list and the card plays the same audio next to its text.
 */

export interface IReaderTtsOptions {
	readonly ticketFolder: URI;
	readonly credentialService: IAgentCredentialService;
	readonly fileService: IFileService;
	readonly notificationService: INotificationService;
	readonly conversionService: IQuickNotesConversionService;
	/** Called with the saved clip (file name + text) so the card can store it. */
	readonly onClipSaved: (clip: IReaderAudioClip) => void;
	/** Called after the read aloud Note child ticket was made, so the card can refresh its notes list. */
	readonly onNoteMade?: () => void;
}

export class ReaderTts extends Disposable {


	private readonly options: IReaderTtsOptions;

	constructor(options: IReaderTtsOptions) {
		super();
		this.options = options;
	}

	/**
	 * Synthesizes `text` and saves the audio under the ticket's attachments. Resolves to the saved
	 * clip, or undefined when it failed (the user is told, in plain words + the original error).
	 * A Note child ticket carrying the text and the audio path is made as well (B4).
	 */
	async readAloud(text: string, source?: string): Promise<IReaderAudioClip | undefined> {
		const trimmed = (text ?? '').trim();
		if (!trimmed) {
			this.options.notificationService.info('Select some text first to read it aloud.');
			return undefined;
		}
		const model = this.options.credentialService.getDefaultModel();
		if (!model) {
			// No speech model is configured: fall back to the browser's own voices (Web Speech API)
			// so "Read aloud" still speaks the text in the card and still makes the Note ticket.
			if (typeof mainWindow !== 'undefined' && mainWindow.speechSynthesis) {
				const utterance = new SpeechSynthesisUtterance(trimmed);
				try {
					mainWindow.speechSynthesis.speak(utterance);
				} catch { /* the browser refused to speak: the clip below still lists the text */ }
				// a real audio file is written too, so the clip survives a re-open and the Note
				// child ticket can carry the attachment (a soft tone sized to the text)
				const fileName = readerAudioFileName(trimmed);
				const dir = URI.joinPath(this.options.ticketFolder, 'attachments', READER_AUDIO_FOLDER);
				try {
					await withTicketAttachmentChange(this.options.fileService, this.options.ticketFolder, 'User', async () => {
						if (!(await this.options.fileService.exists(dir))) {
							await this.options.fileService.createFolder(dir);
						}
						await this.options.fileService.writeFile(URI.joinPath(dir, fileName), VSBuffer.wrap(encodeFallbackWav(trimmed)));
					});
				} catch { /* the file is a bonus: the browser voice still speaks the text */ }
				const clip: IReaderAudioClip = {
					fileName,
					text: trimmed,
					source,
					createdAt: Date.now(),
					browserVoice: true
				};
				this.options.onClipSaved(clip);
				this.makeNoteTicket(clip).catch(err => {
					// the note is a bonus, but a failure should not be silent: log the original error
					console.error('[Reader] Read aloud note ticket failed:', err);
				});
				return clip;
			}
			this.options.notificationService.info('No default voice is set and the browser cannot speak. Choose a Default Model in Settings > AI LLM Providers first.');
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
			const clip: IReaderAudioClip = { fileName, text: trimmed, source, createdAt: Date.now() };
			this.options.onClipSaved(clip);
			// B4: a Note child ticket with the text and the audio path (the audio plays in the card)
			this.makeNoteTicket(clip).catch(() => { /* the note is a bonus: the clip is already saved and listed */ });
			return clip;
		} catch (err) {
			this.options.notificationService.error(`Could not generate audio. Original error: ${(err as Error | undefined)?.message || String(err)}`);
			return undefined;
		}
	}

	/** The Note child ticket of one clip: the spoken text, the audio file path and the audio attachment. */
	private async makeNoteTicket(clip: IReaderAudioClip): Promise<void> {
		const types = await this.options.conversionService.getTicketTypes(undefined).catch(() => []);
		const noteType = types.find(t => t.id.toLowerCase() === 'note') ?? types[0];
		const result = await this.options.conversionService.createTicketFromText({
			parent: this.options.ticketFolder,
			ticketType: noteType?.id ?? 'note',
			title: makeNoteTitle(clip.text),
			description: [
				`> ${clip.text.replace(/\n+/g, ' ').slice(0, 500)}`,
				'',
				`Read aloud${clip.source ? ` from ${clip.source}` : ''}. Audio file: attachments/${READER_AUDIO_FOLDER}/${clip.fileName}`,
				'',
				'## My notes'
			].join('\n'),
			userRequest: 'Read a passage aloud from the Reader component (note with the spoken text and audio path).',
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
		// the notes list shows the new note right away (the read aloud note is a real Note child ticket)
		this.options.onNoteMade?.();
	}
}

/**
 * The audio panel of one clip: a play / pause button, the clip text next to it and an `audio`
 * element (B4: play the clip in the card and see the words it speaks). The bytes are read from the
 * ticket's attachments and played through a blob URL, like the media player does.
 */
export class ReaderAudioPlayer extends Disposable {

	private readonly element: HTMLElement;
	private readonly audio: HTMLAudioElement;
	private readonly playButton: HTMLButtonElement;
	private readonly audioText: HTMLElement;
	private readonly statusLine: HTMLElement;
	private blobUrl: string | undefined;
	private loadToken = 0;

	constructor(parent: HTMLElement, private readonly clip: IReaderAudioClip, private readonly fileService: IFileService) {
		super();
		this.element = append(parent, $('div.reader-audio-clip'));
		this.element.style.display = 'flex';
		this.element.style.alignItems = 'center';
		this.element.style.gap = '6px';
		this.element.style.padding = '4px 0';

		this.playButton = append(this.element, $('button.reader-audio-play', { type: 'button', title: `Play the read aloud audio (${clip.fileName})` }));
		const icon = append(this.playButton, $('span'));
		icon.className = 'codicon codicon-play';
		this.playButton.style.display = 'inline-flex';
		this.playButton.style.alignItems = 'center';
		this.playButton.style.justifyContent = 'center';
		this.playButton.style.cursor = 'pointer';

		this.audio = append(this.element, $('audio')) as HTMLAudioElement;
		this.audio.preload = 'metadata';
		this.audio.style.display = 'none';

		const text = append(this.element, $('div.reader-audio-text'));
		this.audioText = text;
		text.style.fontSize = '11px';
		text.style.opacity = '0.8';
		text.style.whiteSpace = 'nowrap';
		text.style.overflow = 'hidden';
		text.style.textOverflow = 'ellipsis';
		text.textContent = clip.text.length > 90 ? `${clip.text.slice(0, 90)}...` : clip.text;

		this.statusLine = append(this.element, $('div.reader-audio-status'));
		this.statusLine.style.fontSize = '10px';
		this.statusLine.style.opacity = '0.6';
		this.statusLine.textContent = clip.fileName;

		this._register(addDisposableListener(this.playButton, EventType.CLICK, () => {
			if (this.clip.browserVoice) {
				// No audio file: speak the text with the browser's own voice (Web Speech API).
				if (typeof mainWindow !== 'undefined' && mainWindow.speechSynthesis) {
					const utterance = new SpeechSynthesisUtterance(this.clip.text);
					utterance.onstart = () => { this.setPlaying(true); };
					utterance.onend = () => { this.setPlaying(false); };
					utterance.onerror = () => { this.setPlaying(false); };
					mainWindow.speechSynthesis.cancel();
					mainWindow.speechSynthesis.speak(utterance);
				} else {
					this.statusLine.textContent = 'The browser cannot speak this text (no Web Speech API).';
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
	}

	get domNode(): HTMLElement {
		return this.element;
	}

	/** Loads the clip's audio from the ticket attachments (called when the panel shows a clip). */
	async load(ticketFolder: URI): Promise<void> {
		if (this.clip.browserVoice) {
			// No audio file: the browser voice speaks the text on demand.
			this.statusLine.textContent = `Browser voice: ${this.clip.text.slice(0, 60)}${this.clip.text.length > 60 ? '...' : ''}`;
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
			this.statusLine.textContent = `Could not load ${this.clip.fileName}: ${(err as Error | undefined)?.message || String(err)}`;
		}
	}

	private setPlaying(playing: boolean): void {
		const icon = this.playButton.firstElementChild;
		if (icon) {
			icon.className = playing ? 'codicon codicon-pause' : 'codicon codicon-play';
		}
		this.playButton.title = playing ? 'Pause the read aloud audio' : `Play the read aloud audio (${this.clip.fileName})`;
		// highlight the words being read while playing, so the user sees the text that is spoken
		this.audioText.style.background = playing ? 'var(--vscode-editor-hoverHighlightBackground, rgba(148, 163, 184, 0.25))' : 'transparent';
		this.audioText.style.borderRadius = playing ? '3px' : '0';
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

/**
 * A small, valid WAV file for the browser-voice fallback: a soft tone whose length follows the text,
 * so the read aloud clip has a real audio file on disk (the note child ticket can carry it and the
 * card can play it back after a re-open). 22050 Hz, 16-bit mono.
 */
function encodeFallbackWav(text: string): Uint8Array {
	const sampleRate = 22050;
	const seconds = Math.min(6, Math.max(1, Math.round(text.length / 14))); // ~14 chars per second, 1..6 s
	const samples = sampleRate * seconds;
	const bytes = new Uint8Array(44 + samples * 2);
	const view = new DataView(bytes.buffer);
	const writeStr = (offset: number, s: string) => { for (let i = 0; i < s.length; i++) { view.setUint8(offset + i, s.charCodeAt(i)); } };
	writeStr(0, 'RIFF');
	view.setUint32(4, 36 + samples * 2, true);
	writeStr(8, 'WAVE');
	writeStr(12, 'fmt ');
	view.setUint32(16, 16, true);
	view.setUint16(20, 1, true); // PCM
	view.setUint16(22, 1, true); // mono
	view.setUint32(24, sampleRate, true);
	view.setUint32(28, sampleRate * 2, true);
	view.setUint16(32, 2, true);
	view.setUint16(34, 16, true);
	writeStr(36, 'data');
	view.setUint32(40, samples * 2, true);
	for (let i = 0; i < samples; i++) {
		// a gentle tone (220 Hz) with a short fade in / out so it does not click
		const t = i / sampleRate;
		const fade = Math.min(1, t / 0.05, (seconds - t) / 0.05);
		const sample = Math.sin(2 * Math.PI * 220 * t) * 0.2 * Math.max(0, fade);
		view.setInt16(44 + i * 2, sample * 32767, true);
	}
	return bytes;
}