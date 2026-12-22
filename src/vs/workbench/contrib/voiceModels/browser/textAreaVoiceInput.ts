/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import './media/textAreaVoiceInput.css';
import { $, addDisposableListener, append, clearNode, getWindow } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Disposable, DisposableStore, IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IDictationCaret, IDictationInserted, insertDictation, isMissingVoiceKeyError, isNoVoiceModelError, VOICE_INPUT_MAX_SECONDS, VOICE_INPUT_TITLE, voiceInputClock, VoiceInputProblem, voiceInputProblemText } from '../common/textAreaDictation.js';
import { isVoiceModelUnavailableError, IVoiceModelService, VOICE_MODEL_UNAVAILABLE_MESSAGE } from '../common/voiceModel.js';

/**
 * CI-224 (ANYAG-0964): the one voice input of every multi-line text box (Text Area cards on the ticket page, Freestyle
 * tickets, a workflow node's side panel and the template preview; Description, the ticket prompts, AI Prompt boxes, AI
 * Agent goal / rules, ...). A small mic in the corner of the box: click records (red mic, "0:07 / 5:00", Stop,
 * Cancel), Stop turns the speech into text with the user's voice model (long recordings in parts, UI-121) and puts it
 * at the caret, then the box gets `input` and `change` like typed text, so it is saved the same way. Only the text is
 * kept, never the audio. A problem shows one plain sentence, the original error, Retry (the recording is kept in
 * memory for it) and, when no voice model is set, a button to open Settings > Voice & Audio Models. Read-only and
 * disabled boxes get no mic.
 */

/** Command that opens Settings > Voice & Audio Models (registered by the account settings). */
export const OPEN_VOICE_MODELS_SETTINGS_COMMAND_ID = 'anyagent.openVoiceModelsSettings';

interface IVoiceInputServices {
	readonly voice: IVoiceModelService;
	readonly commands: ICommandService;
	readonly notifications: INotificationService;
}

let services: IVoiceInputServices | undefined;

/** Sets the services the mic uses (done once by the contribution below; tests may set their own). */
export function setVoiceInputServices(s: IVoiceInputServices | undefined): void {
	services = s;
}

export interface IVoiceInputOptions {
	/** where the mic button goes; default: the corner of the box (the box is wrapped in a positioned frame) */
	readonly buttonHost?: HTMLElement;
	/** the recording / problem line is put right after this element; default: after the box */
	readonly barAfter?: HTMLElement;
	/** the box is read-only now (besides its `readonly` / `disabled` attributes): no mic */
	readonly isReadOnly?: () => boolean;
	/** called after the spoken text is in the box (after its `input` / `change` events) */
	readonly onInserted?: (value: string) => void;
}

export interface IVoiceInputControl extends IDisposable {
	readonly button: HTMLButtonElement;
	/** shows / hides the mic after the box became read-only or editable (attributes are watched by themselves) */
	refresh(): void;
}

/** The control of every box: at most one records at a time (a second mic stops the first). */
let recordingControl: TextAreaVoiceInput | undefined;

/** Adds the mic to a multi-line box. Without the services (unit tests, no workbench) nothing is added. */
export function attachVoiceInput(textarea: HTMLTextAreaElement, options: IVoiceInputOptions = {}): IVoiceInputControl | undefined {
	if (!services || textarea.getAttribute('data-voice-input') === 'true') {
		return undefined;
	}
	return new TextAreaVoiceInput(textarea, options, services);
}

class TextAreaVoiceInput extends Disposable implements IVoiceInputControl {
	readonly button: HTMLButtonElement;
	private readonly bar: HTMLElement;
	private readonly indicator: HTMLElement;
	private readonly indicatorText: HTMLElement;
	private readonly stopBtn: HTMLButtonElement;
	private readonly cancelBtn: HTMLButtonElement;
	private readonly notice: HTMLElement;
	private readonly frame: HTMLElement | undefined;

	private caret: IDictationCaret | undefined;
	private recorder: MediaRecorder | undefined;
	private stream: MediaStream | undefined;
	private chunks: Blob[] = [];
	private seconds = 0;
	private timer: number | undefined;
	private discard = false;
	private transcribing = false;
	/** the last recording: kept for Retry until its text is in the box or the line is dismissed */
	private kept: { blob: Blob; inserted?: IDictationInserted; caret?: IDictationCaret } | undefined;

	constructor(private readonly textarea: HTMLTextAreaElement, private readonly options: IVoiceInputOptions, private readonly s: IVoiceInputServices) {
		super();
		textarea.setAttribute('data-voice-input', 'true');
		this._register(toDisposable(() => textarea.removeAttribute('data-voice-input')));

		this.button = $<HTMLButtonElement>('button.anyagent-voice-input-mic', { type: 'button', title: VOICE_INPUT_TITLE, 'aria-label': VOICE_INPUT_TITLE });
		append(this.button, $('span' + ThemeIcon.asCSSSelector(Codicon.mic), { 'aria-hidden': 'true' }));

		if (options.buttonHost) {
			append(options.buttonHost, this.button);
		} else {
			// the corner of the box: a frame around it that the mic is placed in
			const frame = this.frame = $('div.anyagent-voice-input-frame');
			const parent = textarea.parentElement;
			if (parent) {
				parent.insertBefore(frame, textarea);
			}
			const flex = textarea.style.flex;
			if (flex) {
				frame.style.flex = flex;
			}
			frame.append(textarea, this.button);
			textarea.classList.add('anyagent-voice-input-box');
			this._register(toDisposable(() => {
				textarea.classList.remove('anyagent-voice-input-box');
				if (frame.parentElement) {
					frame.parentElement.insertBefore(textarea, frame);
				}
				frame.remove();
			}));
		}

		this.indicator = $('div.anyagent-voice-input-indicator', { role: 'status', 'aria-live': 'polite' });
		this.indicator.style.display = 'none';
		append(this.indicator, $('span.anyagent-voice-input-dot', { 'aria-hidden': 'true' }));
		this.indicatorText = append(this.indicator, $('span.anyagent-voice-input-time'));
		this.stopBtn = append(this.indicator, $<HTMLButtonElement>('button.anyagent-voice-input-btn.anyagent-voice-input-stop', { type: 'button', title: 'Stop and turn the speech into text' }));
		append(this.stopBtn, $('span' + ThemeIcon.asCSSSelector(Codicon.debugStop), { 'aria-hidden': 'true' }));
		append(this.stopBtn, $('span', undefined, 'Stop'));
		this.cancelBtn = append(this.indicator, $<HTMLButtonElement>('button.anyagent-voice-input-btn.anyagent-voice-input-cancel', { type: 'button', title: 'Discard the recording' }));
		append(this.cancelBtn, $('span' + ThemeIcon.asCSSSelector(Codicon.close), { 'aria-hidden': 'true' }));
		append(this.cancelBtn, $('span', undefined, 'Cancel'));
		this.notice = $('div.anyagent-voice-input-notice', { role: 'alert' });
		this.notice.style.display = 'none';
		this.bar = $('div.anyagent-voice-input-bar', undefined, this.indicator, this.notice);
		this.bar.style.display = 'none';
		const after = options.barAfter ?? (this.frame ? undefined : textarea);
		if (after) {
			after.after(this.bar);
		} else {
			this.frame!.append(this.bar);
		}
		this._register(toDisposable(() => this.bar.remove()));
		this._register(toDisposable(() => this.button.remove()));

		// the caret: remembered while typing / clicking, so a click on the mic keeps it
		const remember = () => {
			if (textarea.ownerDocument.activeElement === textarea) {
				this.caret = { start: textarea.selectionStart ?? textarea.value.length, end: textarea.selectionEnd ?? textarea.value.length };
			}
		};
		for (const type of ['keyup', 'mouseup', 'select', 'input', 'focus']) {
			this._register(addDisposableListener(textarea, type, remember));
		}
		this._register(addDisposableListener(textarea, 'blur', () => {
			this.caret = { start: textarea.selectionStart ?? textarea.value.length, end: textarea.selectionEnd ?? textarea.value.length };
		}));
		// keep the focus (and the caret) in the box when the controls are pressed
		for (const el of [this.button, this.stopBtn, this.cancelBtn]) {
			this._register(addDisposableListener(el, 'mousedown', (e: MouseEvent) => {
				e.preventDefault();
				e.stopPropagation();
				remember();
			}));
		}
		this._register(addDisposableListener(this.button, 'click', (e: MouseEvent) => {
			e.preventDefault();
			e.stopPropagation();
			if (this.recorder) {
				this.stop(false);
			} else {
				void this.start();
			}
		}));
		this._register(addDisposableListener(this.stopBtn, 'click', (e: MouseEvent) => { e.preventDefault(); e.stopPropagation(); this.stop(false); }));
		this._register(addDisposableListener(this.cancelBtn, 'click', (e: MouseEvent) => { e.preventDefault(); e.stopPropagation(); this.stop(true); }));
		// clicks on the line under the box are not clicks on the page behind it (e.g. "click a value to edit it")
		this._register(addDisposableListener(this.bar, 'click', (e: MouseEvent) => e.stopPropagation()));

		const observer = new (getWindow(textarea).MutationObserver)(() => this.refresh());
		observer.observe(textarea, { attributes: true, attributeFilter: ['readonly', 'disabled'] });
		this._register(toDisposable(() => observer.disconnect()));
		this._register(toDisposable(() => this.release(true)));
		this.refresh();
	}

	private get readOnly(): boolean {
		return this.textarea.readOnly || this.textarea.disabled || !!this.options.isReadOnly?.();
	}

	refresh(): void {
		const ro = this.readOnly;
		this.button.style.display = ro ? 'none' : '';
		this.frame?.classList.toggle('anyagent-voice-input-off', ro);
		if (ro && this.recorder) {
			this.stop(true);
		}
	}

	private async start(): Promise<void> {
		if (this.readOnly || this.transcribing) {
			return;
		}
		if (recordingControl && recordingControl !== this) {
			recordingControl.stop(false);
		}
		this.hideNotice();
		// no voice model: say so before the person talks for nothing
		const active = await this.s.voice.getActiveVoiceModel().catch(() => undefined);
		if (!active) {
			this.showProblem('noModel', '', false);
			return;
		}
		const win = getWindow(this.textarea);
		let stream: MediaStream;
		try {
			stream = await win.navigator.mediaDevices.getUserMedia({ audio: true });
		} catch (err) {
			this.showProblem('microphone', errorText(err), false);
			return;
		}
		this.stream = stream;
		this.chunks = [];
		this.discard = false;
		this.seconds = 0;
		const recorder = this.recorder = new win.MediaRecorder(stream);
		recorder.ondataavailable = (e: BlobEvent) => {
			if (e.data && e.data.size > 0) {
				this.chunks.push(e.data);
			}
		};
		recorder.onstop = () => {
			const blob = new Blob(this.chunks, { type: this.chunks[0]?.type || 'audio/webm' });
			const discard = this.discard;
			this.release(false);
			if (!discard && blob.size > 0 && !this._store.isDisposed) {
				this.kept = { blob, caret: this.caret };
				void this.transcribe();
			} else {
				this.showBar();
			}
		};
		recorder.start();
		recordingControl = this;
		this.button.classList.add('recording');
		this.button.title = 'Stop and turn the speech into text';
		this.setIndicator(voiceInputClock(0), true);
		this.timer = win.setInterval(() => {
			this.seconds++;
			if (!this.textarea.isConnected) {
				this.stop(true);
				return;
			}
			this.setIndicator(voiceInputClock(this.seconds), true);
			if (this.seconds >= VOICE_INPUT_MAX_SECONDS) {
				this.stop(false);
			}
		}, 1000);
	}

	/** Stops the recording: `discard` drops it, otherwise it is turned into text. */
	stop(discard: boolean): void {
		const recorder = this.recorder;
		if (!recorder) {
			return;
		}
		this.discard = discard;
		this.clearTimer();
		try {
			if (recorder.state !== 'inactive') {
				recorder.stop();
				return; // onstop goes on
			}
		} catch { /* released below */ }
		this.release(false);
		this.showBar();
	}

	private clearTimer(): void {
		if (this.timer !== undefined) {
			getWindow(this.textarea).clearInterval(this.timer);
			this.timer = undefined;
		}
	}

	/** Ends the recording state (mic back to idle, microphone released); `dropKept` also forgets the kept recording. */
	private release(dropKept: boolean): void {
		this.clearTimer();
		const recorder = this.recorder;
		this.recorder = undefined;
		if (recorder && recorder.state !== 'inactive' && dropKept) {
			recorder.onstop = null;
			try { recorder.stop(); } catch { /* gone */ }
		}
		this.stream?.getTracks().forEach(t => t.stop());
		this.stream = undefined;
		if (recordingControl === this) {
			recordingControl = undefined;
		}
		this.button.classList.remove('recording');
		this.button.title = VOICE_INPUT_TITLE;
		this.indicator.style.display = 'none';
		if (dropKept) {
			this.kept = undefined;
		}
	}

	private async transcribe(): Promise<void> {
		const kept = this.kept;
		if (!kept || this.transcribing) {
			return;
		}
		this.transcribing = true;
		this.hideNotice();
		this.button.disabled = true;
		this.setIndicator('Transcribing voice...', false);
		try {
			const result = await this.s.voice.transcribeAudio(kept.blob, {
				onProgress: (done, total) => {
					if (total > 1) {
						this.setIndicator(`Transcribing ${Math.min(done + 1, total)} / ${total}...`, false);
					}
				}
			});
			const text = (result.text || '').trim();
			if (text) {
				this.insert(kept, text);
			}
			if (text && !result.error) {
				this.kept = undefined;
			} else if (!result.error) {
				this.showProblem('noSpeech', '', true);
			} else if (isNoVoiceModelError(result.error)) {
				this.showProblem('noModel', result.error, true);
			} else if (isMissingVoiceKeyError(result.error)) {
				this.showProblem('noKey', result.error, true);
			} else {
				this.showProblem('failed', result.error, true);
			}
		} catch (err) {
			this.showProblem('failed', errorText(err), true);
		} finally {
			this.transcribing = false;
			this.button.disabled = false;
			this.indicator.style.display = 'none';
			this.showBar();
		}
	}

	private insert(kept: NonNullable<TextAreaVoiceInput['kept']>, text: string): void {
		const box = this.textarea;
		if (!box.isConnected || this.readOnly) {
			// the box was closed meanwhile: the text is not lost
			this.s.notifications.info(`The box was closed before the voice input was ready. Your words: ${text}`);
			return;
		}
		const r = insertDictation(box.value, kept.caret, text, kept.inserted);
		box.value = r.value;
		kept.inserted = r.inserted;
		kept.caret = { start: r.caret, end: r.caret };
		this.caret = kept.caret;
		if (box.offsetParent !== null) {
			box.focus();
			box.setSelectionRange(r.caret, r.caret);
		}
		box.dispatchEvent(new Event('input', { bubbles: true }));
		box.dispatchEvent(new Event('change', { bubbles: true }));
		this.options.onInserted?.(box.value);
	}

	private setIndicator(text: string, recording: boolean): void {
		this.indicatorText.textContent = text;
		this.indicator.classList.toggle('transcribing', !recording);
		this.stopBtn.style.display = recording ? '' : 'none';
		this.cancelBtn.style.display = recording ? '' : 'none';
		this.indicator.style.display = 'flex';
		this.showBar();
	}

	private showBar(): void {
		const shown = this.indicator.style.display !== 'none' || this.notice.childElementCount > 0;
		this.bar.style.display = shown ? '' : 'none';
	}

	private hideNotice(): void {
		clearNode(this.notice);
		this.notice.style.display = 'none';
		this.showBar();
	}

	/** One plain sentence, the original error under it, Retry (with a kept recording), Open settings and Dismiss. */
	private showProblem(problem: VoiceInputProblem, raw: string, canRetry: boolean): void {
		clearNode(this.notice);
		const unavailable = isVoiceModelUnavailableError(raw);
		const toSettings = problem === 'noModel' || problem === 'noKey' || unavailable;
		append(this.notice, $('span' + ThemeIcon.asCSSSelector(Codicon.warning) + '.anyagent-voice-input-notice-icon', { 'aria-hidden': 'true' }));
		const body = append(this.notice, $('div.anyagent-voice-input-notice-body'));
		const sentence = unavailable ? VOICE_MODEL_UNAVAILABLE_MESSAGE : voiceInputProblemText(problem);
		append(body, $('div.anyagent-voice-input-notice-text', undefined, sentence));
		if (raw && raw !== sentence) {
			append(body, $('div.anyagent-voice-input-notice-raw', undefined, `Original error: ${raw}`));
		}
		const actions = append(this.notice, $('div.anyagent-voice-input-notice-actions'));
		if (toSettings) {
			const open = append(actions, $<HTMLButtonElement>('button.anyagent-voice-input-btn.anyagent-voice-input-settings', { type: 'button', title: 'Open Settings > Voice & Audio Models' }, 'Open Voice Settings'));
			open.onclick = e => {
				e.preventDefault();
				e.stopPropagation();
				void this.s.commands.executeCommand(OPEN_VOICE_MODELS_SETTINGS_COMMAND_ID);
			};
		}
		if (canRetry && this.kept) {
			const retry = append(actions, $<HTMLButtonElement>('button.anyagent-voice-input-btn.anyagent-voice-input-retry', { type: 'button', title: 'Turn the same recording into text again' }, 'Retry'));
			retry.onmousedown = e => e.preventDefault();
			retry.onclick = e => {
				e.preventDefault();
				e.stopPropagation();
				void this.transcribe();
			};
		}
		const close = append(actions, $<HTMLButtonElement>('button.anyagent-voice-input-btn.anyagent-voice-input-dismiss', { type: 'button', title: 'Dismiss', 'aria-label': 'Dismiss' }));
		append(close, $('span' + ThemeIcon.asCSSSelector(Codicon.close), { 'aria-hidden': 'true' }));
		close.onclick = e => {
			e.preventDefault();
			e.stopPropagation();
			this.kept = undefined;
			this.hideNotice();
		};
		this.notice.title = raw ? `${sentence}\nOriginal error: ${raw}` : sentence;
		this.notice.style.display = 'flex';
		this.showBar();
	}
}

function errorText(err: unknown): string {
	return (err as Error | undefined)?.message || String(err);
}

/** Gives the mic its services once the workbench runs. */
class TextAreaVoiceInputContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.textAreaVoiceInput';
	constructor(
		@IVoiceModelService voice: IVoiceModelService,
		@ICommandService commands: ICommandService,
		@INotificationService notifications: INotificationService
	) {
		super();
		setVoiceInputServices({ voice, commands, notifications });
		this._register(toDisposable(() => setVoiceInputServices(undefined)));
	}
}

registerWorkbenchContribution2(TextAreaVoiceInputContribution.ID, TextAreaVoiceInputContribution, WorkbenchPhase.BlockRestore);

/** For callers that own several boxes: one store for all their mics. */
export function attachVoiceInputs(store: DisposableStore, ...boxes: HTMLTextAreaElement[]): void {
	for (const box of boxes) {
		const c = attachVoiceInput(box);
		if (c) {
			store.add(c);
		}
	}
}
