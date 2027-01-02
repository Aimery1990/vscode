/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append } from '../../../../base/browser/dom.js';
import { disposableTimeout } from '../../../../base/common/async.js';
import { Disposable, IDisposable, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { ITranscribeResult } from '../../voiceModels/common/voiceModel.js';
import { listenForSentences } from '../../voiceModels/browser/speechSentences.js';
import { hasWords } from '../common/agentCentralTalk.js';

/*
 * CI-339 (ANYAG-1343): the Talk button of Agent Central and the line that says what happens: while it is on, every
 * sentence is written down by the speech recognition the user has set and goes out by itself.
 */

const TALK = 'Talk';
const STOP_TALKING = 'Stop';
const READY_TEXT = 'Microphone on. Speak, then pause.';
/** How long the line says what became of a sentence. */
const RESULT_SHOWN_MS = 4000;

export interface ITalkHost {
	/** Why it cannot begin now; undefined: it can. */
	cannotStart(): Promise<string | undefined>;
	transcribe(sound: Blob): Promise<ITranscribeResult>;
	/** A sentence was written down; the answer is what became of it, in a few words. */
	onSentence(text: string): string;
	/** It could not be written down: the sound is kept for another try. */
	onFailed(sound: Blob, seconds: number, reason: string): void;
	/** Sentences that wait to go out. */
	waiting(): number;
	onDidChange(isOn: boolean): void;
	/** Something the user has to know when it could not begin, or ended by itself. */
	tell(text: string): void;
}

export class AgentCentralTalk extends Disposable {
	private readonly button: HTMLButtonElement;
	private readonly label: HTMLElement;
	private readonly line: HTMLElement;
	private readonly text: HTMLElement;
	private readonly microphone = this._register(new MutableDisposable<IDisposable>());
	private readonly resultTimer = this._register(new MutableDisposable<IDisposable>());
	private _isOn = false;
	/** Counts the times it was switched on: what belongs to an earlier time shows nothing. */
	private round = 0;
	private speaking = false;
	private result: string | undefined;
	/** One after the other, so that they go out in the order they were said. */
	private writing: Promise<void> = Promise.resolve();
	private toWrite = 0;

	constructor(buttonParent: HTMLElement, before: HTMLElement | null, lineParent: HTMLElement, lineBefore: HTMLElement | null, private readonly host: ITalkHost) {
		super();
		this.button = $<HTMLButtonElement>('button.agent-central-talk-btn', { type: 'button' });
		append(this.button, $('span.codicon.codicon-mic-filled'));
		this.label = append(this.button, $('span.agent-central-talk-label'));
		buttonParent.insertBefore(this.button, before);
		this.line = $('.agent-central-talk-line', { role: 'status' });
		append(this.line, $('span.agent-central-talk-dot'));
		this.text = append(this.line, $('span.agent-central-talk-text'));
		lineParent.insertBefore(this.line, lineBefore);
		// (a click on it takes the focus from no field the user types in)
		this._register(addDisposableListener(this.button, 'mousedown', e => e.preventDefault()));
		this._register(addDisposableListener(this.button, 'click', () => this._isOn ? this.stop() : void this.start()));
		this.draw();
	}

	get isOn(): boolean {
		return this._isOn;
	}

	async start(): Promise<void> {
		if (this._isOn) {
			return;
		}
		const round = ++this.round;
		this.set(true);
		const isNow = () => this._isOn && this.round === round;
		try {
			const no = await this.host.cannotStart();
			if (no) {
				throw new Error(no);
			}
			const microphone = await listenForSentences({
				onSpeaking: () => { if (isNow()) { this.speaking = true; this.draw(); } },
				onSentence: (sound, seconds) => { if (isNow()) { this.speaking = false; this.write(sound, seconds); } },
				onLost: () => { if (isNow()) { this.stop(); this.host.tell('Talk ended: the microphone is gone.'); } }
			});
			if (!isNow()) {
				microphone.dispose();
				return;
			}
			this.microphone.value = microphone;
			this.draw();
		} catch (err) {
			if (isNow()) {
				this.stop();
				this.host.tell(`Talk could not start: ${reasonOf(err)}`);
			}
		}
	}

	/** Ends it. What was said completely still goes out; half a sentence does not. */
	stop(): void {
		if (this._isOn) {
			this.microphone.clear();
			this.speaking = false;
			this.result = undefined;
			this.resultTimer.clear();
			this.set(false);
		}
	}

	override dispose(): void {
		this.stop();
		super.dispose();
	}

	/** Says for a moment what became of a sentence. */
	say(text: string): void {
		this.result = text;
		this.resultTimer.value = disposableTimeout(() => { this.result = undefined; this.draw(); }, RESULT_SHOWN_MS);
		this.draw();
	}

	/** What waits to go out changed. */
	refresh(): void {
		this.draw();
	}

	private write(sound: Blob, seconds: number): void {
		this.toWrite++;
		this.draw();
		this.writing = this.writing.then(async () => {
			let said: string;
			try {
				const { text, error } = await this.host.transcribe(sound);
				if (error) {
					throw new Error(error);
				}
				// (a noise that sounded like speech: nothing goes out and nothing is kept)
				said = hasWords(text) ? this.host.onSentence(text.trim()) : 'No words heard. Nothing was sent.';
			} catch (err) {
				this.host.onFailed(sound, seconds, reasonOf(err));
				said = 'Not sent: it could not be written down.';
			}
			this.toWrite--;
			this.say(said);
		});
	}

	private set(isOn: boolean): void {
		this._isOn = isOn;
		this.draw();
		this.host.onDidChange(isOn);
	}

	private draw(): void {
		const { _isOn: isOn } = this;
		this.button.classList.toggle('on', isOn);
		this.button.setAttribute('aria-pressed', String(isOn));
		this.label.textContent = isOn ? STOP_TALKING : TALK;
		this.button.title = isOn ? 'Stop talking: switch the microphone off' : 'Talk with the AI: each sentence is sent when you pause, also while the AI works. Say "stop" to stop the AI.';
		this.line.classList.toggle('on', isOn);
		const waiting = this.host.waiting();
		this.text.textContent = !this.microphone.value ? 'Switching the microphone on...'
			: this.speaking ? 'Hearing you...'
				: this.toWrite ? 'Writing down what you said...'
					: this.result ?? (waiting ? `Microphone on. Waiting to go out: ${waiting}` : READY_TEXT);
	}
}

function reasonOf(err: unknown): string {
	const e = err as Partial<Error> | undefined;
	return e?.name === 'NotAllowedError' ? 'AnyAgent may not use the microphone. Allow it in the privacy settings of this computer.'
		: e?.name === 'NotFoundError' ? 'there is no microphone.' : e?.message || String(err);
}
