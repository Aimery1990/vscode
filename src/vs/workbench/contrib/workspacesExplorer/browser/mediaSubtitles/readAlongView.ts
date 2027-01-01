/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, clearNode, getWindow } from '../../../../../base/browser/dom.js';
import { Disposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { OPEN_VOICE_MODELS_SETTINGS_COMMAND_ID } from '../../../voiceModels/browser/textAreaVoiceInput.js';
import { dictationAnswer, findUnitAt, IDictationAnswer, IDictationUnit, isAtUnitEnd, unitOnPlay } from '../../../voiceModels/common/dictation.js';
import { isReadingOver, loudness, READING_STEP_SECONDS } from '../../../voiceModels/common/readAlong.js';
import { formatClock } from '../../../voiceModels/common/subtitles.js';
import { isMissingVoiceKeyError, isNoVoiceModelError, VoiceInputProblem, voiceInputProblemText } from '../../../voiceModels/common/textAreaDictation.js';
import { isVoiceModelUnavailableError, IVoiceModelService, VOICE_MODEL_UNAVAILABLE_MESSAGE } from '../../../voiceModels/common/voiceModel.js';

/** What the subtitle panel provides to its read-along view. */
export interface IReadAlongHost {
	getActiveMedia(): HTMLMediaElement;
	/** The stored result of a sentence. */
	result(unitKey: string): IDictationAnswer | undefined;
	save(unitKey: string, result: IDictationAnswer): void;
	/** The words of `reference` and what became of them in `text`, like a dictation answer. */
	renderWords(reference: string, text: string): HTMLElement;
}

interface ISettings {
	/** Recording starts by itself after each sentence. */
	readonly record: boolean;
	/** The words of each recording are checked with the voice model. */
	readonly check: boolean;
}

interface IProblem {
	readonly kind: VoiceInputProblem;
	readonly raw: string;
}

const SETTINGS_KEY = 'anyagent.readAlong';
const BTN_STYLE = 'height: 26px; padding: 0 10px; border-radius: 5px; border: 1px solid rgba(56, 189, 248, 0.35); background: rgba(0, 122, 204, 0.16); color: #7dd3fc; display: inline-flex; align-items: center; gap: 5px; cursor: pointer; font-size: 11.5px; flex-shrink: 0;';

/**
 * Read along (CI-333): plays one sentence and stops, records the person reading it, and plays the original and the own
 * voice one after the other. With a voice model the reading becomes text and its words are compared. Recordings stay in
 * memory and are never written to the ticket; only the result of the word check is.
 */
export class ReadAlongView extends Disposable {
	private readonly root: HTMLElement;
	private readonly where: HTMLElement;
	private readonly score: HTMLElement;
	private readonly sentence: HTMLElement;
	private readonly status: HTMLElement;
	private readonly result: HTMLElement;
	private readonly recordBtn: HTMLButtonElement;
	private readonly meBtn: HTMLButtonElement;
	private readonly bothBtn: HTMLButtonElement;

	private units: readonly IDictationUnit[] = [];
	private index = 0;
	private active = false;
	private settings: ISettings;
	/** What follows when the sentence has been played: reading it, or listening to the own recording. */
	private then: 'read' | 'me' = 'read';
	private sentencePlays = false;
	/** The recording that runs; `stop(false)` throws it away. Set before the microphone is there. */
	private recording: { stop(keep: boolean): void } | undefined;
	private recordedSeconds: number | undefined;
	private readonly readings = new Map<string, { readonly blob: Blob; readonly url: string }>();
	private readonly checking = new Set<string>();
	private readonly problems = new Map<string, IProblem>();
	private own: HTMLAudioElement | undefined;

	constructor(
		container: HTMLElement,
		private readonly host: IReadAlongHost,
		@IVoiceModelService private readonly voiceModelService: IVoiceModelService,
		@IStorageService private readonly storageService: IStorageService,
		@ICommandService private readonly commandService: ICommandService
	) {
		super();
		this.settings = { record: true, check: true, ...this.storageService.getObject<Partial<ISettings>>(SETTINGS_KEY, StorageScope.PROFILE) };
		this.root = append(container, $('div.media-read-along', { style: 'display: none; flex-direction: column; gap: 6px;' }));

		const head = append(this.root, $('div', { style: 'display: flex; align-items: center; gap: 6px; font-size: 10.5px;' }));
		this.where = append(head, $('span.media-read-along-where', { style: 'font-family: var(--vscode-editor-font-family, monospace); color: #7dd3fc;' }));
		this.score = append(head, $('span', { style: 'color: rgba(255, 255, 255, 0.6); margin-left: auto;' }));
		this.sentence = append(this.root, $('div.media-read-along-sentence', { style: 'height: 66px; overflow-y: auto; box-sizing: border-box; padding: 8px 12px; border-radius: 6px; background: rgba(0, 0, 0, 0.35); font-size: 15px; line-height: 1.45; color: #f8fafc;' }));

		const buttons = append(this.root, $('div', { style: 'display: flex; align-items: center; gap: 6px; flex-wrap: wrap;' }));
		this.button(buttons, 'chevron-left', 'Previous', 'Play the previous sentence', () => this.go(this.index - 1));
		this.button(buttons, 'debug-restart', 'Repeat', 'Play this sentence again', () => this.go(this.index));
		this.recordBtn = this.button(buttons, 'mic', 'Record', 'Record yourself reading this sentence', () => this.recording ? this.recording.stop(true) : void this.record());
		this.recordBtn.style.minWidth = '82px';
		this.meBtn = this.button(buttons, 'account', 'Listen to me', 'Play your recording of this sentence', () => this.playMine());
		this.bothBtn = this.button(buttons, 'arrow-swap', 'Original, then me', 'Play the sentence, then your recording of it', () => this.go(this.index, 'me'));
		this.button(buttons, 'chevron-right', 'Next', 'Play the next sentence', () => this.go(this.index + 1));

		this.status = append(this.root, $('div.media-read-along-status', { role: 'status', 'aria-live': 'polite', style: 'height: 18px; line-height: 18px; font-size: 11.5px; color: #e2e8f0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;' }));
		this.result = append(this.root, $('div.media-read-along-result', { style: 'height: 104px; overflow-y: auto; box-sizing: border-box; padding: 6px 10px; border-radius: 6px; background: rgba(0, 0, 0, 0.3); font-size: 13px; line-height: 1.6;' }));

		const settings = append(this.root, $('div', { style: 'display: flex; gap: 14px; flex-wrap: wrap; font-size: 11.5px; color: #cbd5e1;' }));
		this.checkbox(settings, 'record', 'Record after each sentence');
		this.checkbox(settings, 'check', 'Check the words');

		this._register(addDisposableListener(this.root, 'click', e => e.stopPropagation()));
		this._register(toDisposable(() => {
			this.stopAll();
			this.forgetReadings();
			this.root.remove();
		}));
	}

	private button(parent: HTMLElement, icon: string, label: string, title: string, run: () => void): HTMLButtonElement {
		const btn = append(parent, $<HTMLButtonElement>('button.media-read-along-btn', { type: 'button', title, style: BTN_STYLE }, $(`span.codicon.codicon-${icon}`, { style: 'font-size: 13px;', 'aria-hidden': 'true' }), $('span', undefined, label)));
		this._register(addDisposableListener(btn, 'click', e => { e.stopPropagation(); run(); }));
		return btn;
	}

	private checkbox(parent: HTMLElement, key: keyof ISettings, label: string): void {
		const box = $<HTMLInputElement>('input', { type: 'checkbox', 'data-setting': key, style: 'margin: 0;' });
		box.checked = this.settings[key];
		append(parent, $('label', { style: 'display: inline-flex; align-items: center; gap: 5px; cursor: pointer;' }, box, label));
		this._register(addDisposableListener(box, 'change', () => {
			this.settings = { ...this.settings, [key]: box.checked };
			this.storageService.store(SETTINGS_KEY, this.settings, StorageScope.PROFILE, StorageTarget.USER);
			this.render();
		}));
	}

	// --- called by the panel -----------------------------------------------------------------

	setActive(active: boolean): void {
		this.root.style.display = active ? 'flex' : 'none';
		if (active === this.active) {
			return;
		}
		this.active = active;
		this.stopAll();
		if (active) {
			this.pick(findUnitAt(this.units, this.host.getActiveMedia().currentTime));
		}
	}

	setUnits(units: readonly IDictationUnit[]): void {
		this.units = units;
		this.index = Math.max(0, Math.min(this.index, units.length - 1));
		this.render();
	}

	/** Another file was loaded: recordings of the old one mean nothing now. */
	onMediaChanged(): void {
		this.stopAll();
		this.forgetReadings();
		this.render();
	}

	onPlay(media: HTMLMediaElement): void {
		this.stopAll();
		const begin = unitOnPlay(this.units, this.index, media.currentTime, true);
		if (begin) {
			this.pick(begin.index);
			if (begin.seek !== undefined) {
				media.currentTime = begin.seek;
			}
		}
		this.sentencePlays = true;
		this.render();
	}

	onTick(media: HTMLMediaElement): void {
		const unit = this.units[this.index];
		if (unit && !media.seeking && isAtUnitEnd(unit, media.currentTime)) {
			media.pause();
			this.onSentenceOver();
		}
	}

	/** The sentence was played to its end (the last one may end with the file). */
	onSentenceOver(): void {
		if (!this.sentencePlays) {
			return;
		}
		this.sentencePlays = false;
		if (this.then === 'me') {
			this.then = 'read';
			this.playMine();
		} else if (this.settings.record) {
			void this.record();
		} else {
			this.render();
		}
	}

	onSeeked(media: HTMLMediaElement): void {
		const unit = this.units[this.index];
		const t = media.currentTime;
		if (unit && (t < unit.start - 0.3 || t > unit.end + 0.05)) {
			this.recording?.stop(false);
			this.pick(findUnitAt(this.units, t));
		}
	}

	/** A result arrived from elsewhere (AnyAgent Web). */
	refresh(): void {
		this.render();
	}

	// --- playing -----------------------------------------------------------------------------

	private pick(index: number): void {
		this.index = Math.max(0, Math.min(index, this.units.length - 1));
		this.then = 'read';
		this.render();
	}

	private go(index: number, then: 'read' | 'me' = 'read'): void {
		const media = this.host.getActiveMedia();
		if (this.units.length === 0 || !media.src) {
			return;
		}
		this.stopAll();
		this.pick(index);
		this.then = then;
		media.currentTime = this.units[this.index].start;
		if (media.paused) {
			media.play().catch(() => { /* the player says why */ });
		} else {
			this.sentencePlays = true;
		}
	}

	private playMine(): void {
		const reading = this.readings.get(this.units[this.index]?.key);
		if (!reading) {
			return;
		}
		this.stopAll();
		this.host.getActiveMedia().pause();
		const own = this.own = $<HTMLAudioElement>('audio');
		own.src = reading.url;
		own.onended = () => { this.stopOwn(); this.render(); };
		own.play().catch(() => { this.stopOwn(); this.render(); });
		this.render();
	}

	private stopOwn(): void {
		const own = this.own;
		this.own = undefined;
		own?.pause();
	}

	private stopAll(): void {
		this.recording?.stop(false);
		this.stopOwn();
		this.sentencePlays = false;
	}

	private forgetReadings(): void {
		for (const { url } of this.readings.values()) {
			URL.revokeObjectURL(url);
		}
		this.readings.clear();
		this.problems.clear();
	}

	// --- recording ---------------------------------------------------------------------------

	private async record(): Promise<void> {
		const unit = this.units[this.index];
		if (!unit) {
			return;
		}
		this.stopAll();
		this.host.getActiveMedia().pause();
		const win = getWindow(this.root);
		let wanted = true;
		const waiting = this.recording = {
			stop: () => {
				wanted = false;
				this.recording = undefined;
				this.render();
			}
		};
		this.problems.delete(unit.key);
		this.render();
		let stream: MediaStream | undefined;
		let context: AudioContext | undefined;
		const release = () => {
			stream?.getTracks().forEach(t => t.stop());
			void context?.close().catch(() => { });
		};
		try {
			stream = await win.navigator.mediaDevices.getUserMedia({ audio: true });
			if (!wanted) {
				release();
				return;
			}
			context = new win.AudioContext();
			const analyser = context.createAnalyser();
			context.createMediaStreamSource(stream).connect(analyser);
			const recorder = new win.MediaRecorder(stream);
			const chunks: Blob[] = [];
			const levels: number[] = [];
			const samples = new Float32Array(analyser.fftSize);
			let keep = false;
			recorder.ondataavailable = (e: BlobEvent) => { chunks.push(e.data); };
			recorder.onstop = () => {
				release();
				if (keep) {
					this.keep(unit, new Blob(chunks, { type: recorder.mimeType || 'audio/webm' }));
				}
			};
			recorder.start();
			const timer = win.setInterval(() => {
				analyser.getFloatTimeDomainData(samples);
				levels.push(loudness(samples));
				this.recordedSeconds = levels.length * READING_STEP_SECONDS;
				if (isReadingOver(levels, unit.end - unit.start)) {
					this.recording?.stop(true);
				} else {
					this.renderStatus();
				}
			}, READING_STEP_SECONDS * 1000);
			this.recordedSeconds = 0;
			this.recording = {
				stop: k => {
					keep = k;
					win.clearInterval(timer);
					this.recording = undefined;
					this.recordedSeconds = undefined;
					if (recorder.state !== 'inactive') {
						recorder.stop();
					}
					this.render();
				}
			};
		} catch (err) {
			release();
			if (this.recording === waiting) {
				this.recording = undefined;
			}
			if (wanted) {
				this.problems.set(unit.key, { kind: 'microphone', raw: err instanceof Error ? `${err.name}: ${err.message}` : String(err) });
			}
		}
		this.render();
	}

	private keep(unit: IDictationUnit, blob: Blob): void {
		if (this._store.isDisposed || blob.size === 0) {
			return;
		}
		const before = this.readings.get(unit.key);
		if (before) {
			URL.revokeObjectURL(before.url);
		}
		this.readings.set(unit.key, { blob, url: URL.createObjectURL(blob) });
		if (this.settings.check) {
			void this.check(unit);
		}
		this.render();
	}

	private async check(unit: IDictationUnit): Promise<void> {
		const reading = this.readings.get(unit.key);
		if (!reading) {
			return;
		}
		this.checking.add(unit.key);
		this.problems.delete(unit.key);
		this.render();
		let text = '';
		let problem: IProblem | undefined;
		try {
			const answer = await this.voiceModelService.transcribeAudio(reading.blob);
			text = (answer.text || '').trim();
			if (answer.error) {
				problem = { kind: isNoVoiceModelError(answer.error) ? 'noModel' : isMissingVoiceKeyError(answer.error) ? 'noKey' : 'failed', raw: answer.error };
			} else if (!text) {
				problem = { kind: 'noSpeech', raw: '' };
			}
		} catch (err) {
			problem = { kind: 'failed', raw: err instanceof Error ? err.message : String(err) };
		}
		if (this._store.isDisposed || this.readings.get(unit.key) !== reading) {
			return; // recorded again meanwhile: that one counts
		}
		this.checking.delete(unit.key);
		if (problem) {
			this.problems.set(unit.key, problem);
		} else {
			this.host.save(unit.key, dictationAnswer(unit.reference, text, Date.now()));
		}
		this.render();
	}

	// --- drawing -----------------------------------------------------------------------------

	private renderStatus(): void {
		this.status.textContent = this.recordedSeconds !== undefined ? `Read the sentence now. Recording ${formatClock(this.recordedSeconds)}`
			: this.recording ? 'Starting the microphone...'
				: this.own ? 'Your recording'
					: this.sentencePlays ? 'Listen'
						: '';
	}

	private render(): void {
		if (!this.active) {
			return;
		}
		const unit = this.units[this.index];
		const hasReading = !!unit && this.readings.has(unit.key);
		for (const btn of [this.meBtn, this.bothBtn]) {
			btn.disabled = !hasReading;
			btn.style.opacity = hasReading ? '1' : '0.4';
		}
		const isRecording = !!this.recording;
		const again = hasReading ? 'Record again' : 'Record';
		this.recordBtn.style.color = isRecording ? '#fca5a5' : '#7dd3fc';
		this.recordBtn.firstElementChild!.className = `codicon codicon-${isRecording ? 'debug-stop' : 'mic'}`;
		this.recordBtn.lastElementChild!.textContent = isRecording ? 'Stop' : again;
		this.recordBtn.title = isRecording ? 'End the recording' : 'Record yourself reading this sentence';
		this.renderStatus();

		const done = this.units.map(u => this.host.result(u.key)).filter(r => !!r);
		this.score.textContent = done.length > 0 ? `${done.length} / ${this.units.length} read \u00B7 avg ${Math.round(100 * done.reduce((n, r) => n + r.score, 0) / done.length)}%` : `${this.units.length} sentences`;
		this.where.textContent = unit ? `${this.index + 1} / ${this.units.length} \u00B7 ${formatClock(unit.start)} - ${formatClock(unit.end)}` : '';
		this.sentence.textContent = unit?.reference ?? '';

		clearNode(this.result);
		if (!unit) {
			return;
		}
		const problem = this.problems.get(unit.key);
		const result = this.host.result(unit.key);
		if (this.checking.has(unit.key)) {
			append(this.result, $('div', { style: 'color: #cbd5e1;' }, 'Checking the words...'));
		} else if (problem) {
			this.renderProblem(unit, problem);
		} else if (result) {
			append(this.result, this.host.renderWords(unit.reference, result.text));
			this.hint('Green: right. Red: another word was heard, the right one is in brackets. Yellow: not heard. This checks the words, not the pronunciation.');
		} else {
			this.hint(this.settings.check ? 'After you read, the words that were heard are compared with the sentence. This checks the words, not the pronunciation.' : 'Record yourself, then compare by ear with Original, then me.');
		}
	}

	private hint(text: string): void {
		append(this.result, $('div', { style: 'font-size: 10.5px; color: rgba(255, 255, 255, 0.5);' }, text));
	}

	private renderProblem(unit: IDictationUnit, { kind, raw }: IProblem): void {
		const isUnavailable = isVoiceModelUnavailableError(raw);
		append(this.result, $('div.media-read-along-problem', { role: 'alert', style: 'color: #fca5a5;' }, isUnavailable ? VOICE_MODEL_UNAVAILABLE_MESSAGE : voiceInputProblemText(kind)));
		const action = (label: string, run: () => void) => {
			const btn = append(this.result, $<HTMLButtonElement>('button', { type: 'button', style: `${BTN_STYLE} margin: 4px 6px 0 0;` }, label));
			btn.onclick = run;
		};
		if (kind === 'noModel' || kind === 'noKey' || isUnavailable) {
			action('Open Voice Settings', () => void this.commandService.executeCommand(OPEN_VOICE_MODELS_SETTINGS_COMMAND_ID));
		}
		if (kind !== 'microphone' && kind !== 'noSpeech') {
			action('Retry', () => void this.check(unit));
		}
		if (raw) {
			append(this.result, $('div', { style: 'font-size: 11px; color: rgba(255, 255, 255, 0.55); white-space: pre-wrap;' }, `Original error: ${raw}`));
		}
	}
}
