/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * CI-339 (ANYAG-1343): the microphone as sentences: a pause ends one. Whether somebody speaks is decided on this computer
 * by the Silero model (MIT) in @ricky0123/vad-web 0.0.31 (ISC) with onnxruntime-web 1.22.0 (MIT): dependencies, see
 * ThirdPartyNotices.txt. Silence and noise never become a sentence, so the speech recognition has nothing to invent words
 * for. No sound is kept here or sent anywhere. Loaded on first use only.
 */

import { resolveAmdNodeModulePath } from '../../../../amdX.js';
import { createTrustedTypesPolicy } from '../../../../base/browser/trustedTypes.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { IDisposable } from '../../../../base/common/lifecycle.js';
import { ASR_SAMPLE_RATE, encodeWav16 } from '../common/wavAudio.js';

const SCRIPT_PATH = 'dist/bundle.min.js';

const ttPolicy = createTrustedTypesPolicy('anyagentTalk', {
	createScriptURL: value => {
		if (!value.endsWith(`/@ricky0123/vad-web/${SCRIPT_PATH}`)) {
			throw new Error(`Not the speech detector of AnyAgent: ${value}`);
		}
		return value;
	}
});

/** A sentence is over after so long a pause. People stop for about 0.6 to 0.7 s in the middle of one. */
export const SENTENCE_PAUSE_MS = 900;
/** So much speech at least. A single "stop" has about 0.3 s. */
const LEAST_SPEECH_MS = 190;
/** What is kept before the first sound, so that the first word is whole. */
const BEFORE_SPEECH_MS = 320;
/** So much of the pause stays at the end of a sentence; the rest need not be sent. */
const AFTER_SPEECH_MS = 300;

/** The parts of vad-web used here. */
interface IMicVad { start(): Promise<void>; destroy(): Promise<void> }
interface IVadOptions {
	readonly model: 'v6';
	readonly baseAssetPath: string;
	readonly onnxWASMBasePath: string;
	readonly startOnLoad: false;
	readonly positiveSpeechThreshold: number;
	readonly negativeSpeechThreshold: number;
	readonly redemptionMs: number;
	readonly minSpeechMs: number;
	readonly preSpeechPadMs: number;
	readonly submitUserSpeechOnPause: false;
	ortConfig(ort: { env: { logLevel: string; wasm: { numThreads: number } } }): void;
	getStream(): Promise<MediaStream>;
	onSpeechRealStart(): void;
	onSpeechEnd(samples: Float32Array): void;
}
interface IVadLibrary { readonly MicVAD: { 'new'(options: IVadOptions): Promise<IMicVad> } }

let loading: Promise<IVadLibrary> | undefined;

function loadVad(): Promise<IVadLibrary> {
	const win = globalThis as typeof globalThis & { vad?: IVadLibrary; define?: (...args: unknown[]) => void };
	return loading ??= new Promise<IVadLibrary>((resolve, reject) => {
		const script = mainWindow.document.createElement('script');
		let lib: IVadLibrary | undefined;
		// (the loader of amdX.ts may have set `define`: then the library names itself there. Everything else goes on to that loader)
		const define = win.define;
		const ours = Object.assign((...args: unknown[]) => {
			const [needs, make] = args;
			if (Array.isArray(needs) && needs[0] === 'onnxruntime-web') {
				lib = (make as () => IVadLibrary)(); // (its own copy is inside)
			} else {
				define?.(...args);
			}
		}, { amd: true });
		if (define) {
			win.define = ours;
		}
		const isOver = () => {
			if (win.define === ours) {
				win.define = define;
			}
		};
		const fail = () => {
			isOver();
			loading = undefined; // may be tried again
			script.remove();
			reject(new Error('The part of AnyAgent that hears when you speak could not be loaded.'));
		};
		script.addEventListener('load', () => {
			lib ??= win.vad;
			if (lib) {
				isOver();
				resolve(lib);
			} else {
				fail();
			}
		});
		script.addEventListener('error', fail);
		const url = resolveAmdNodeModulePath('@ricky0123/vad-web', SCRIPT_PATH);
		script.src = (ttPolicy?.createScriptURL(url) ?? url) as string;
		mainWindow.document.head.appendChild(script);
	});
}

export interface ISentenceListener {
	/** Somebody began to speak (not only a short noise). */
	onSpeaking(): void;
	/** A sentence is over: its sound as a WAV file. */
	onSentence(sound: Blob, seconds: number): void;
	/** The microphone is gone (pulled out, taken away). */
	onLost(): void;
}

/** Opens the microphone and listens until disposed. A sentence that is not over then is dropped. */
export async function listenForSentences(listener: ISentenceListener): Promise<IDisposable> {
	const lib = await loadVad();
	let over = false;
	let stream: MediaStream | undefined;
	const folder = (name: string) => resolveAmdNodeModulePath(name, 'dist/');
	// (a static method with the name "new": it makes the model ready and asks for the microphone at start())
	const vad = await lib.MicVAD['new']({
		model: 'v6',
		baseAssetPath: folder('@ricky0123/vad-web'),
		onnxWASMBasePath: folder('onnxruntime-web'),
		startOnLoad: false,
		positiveSpeechThreshold: 0.5,
		negativeSpeechThreshold: 0.35,
		redemptionMs: SENTENCE_PAUSE_MS,
		minSpeechMs: LEAST_SPEECH_MS,
		preSpeechPadMs: BEFORE_SPEECH_MS,
		submitUserSpeechOnPause: false,
		ortConfig: ort => {
			ort.env.logLevel = 'error';
			ort.env.wasm.numThreads = 1;
		},
		getStream: async () => {
			stream = await mainWindow.navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, autoGainControl: true, noiseSuppression: true } });
			stream.getAudioTracks().forEach(t => t.addEventListener('ended', () => { if (!over) { listener.onLost(); } }));
			return stream;
		},
		onSpeechRealStart: () => { if (!over) { listener.onSpeaking(); } },
		onSpeechEnd: samples => {
			if (!over) {
				const kept = samples.subarray(0, Math.max(0, samples.length - Math.round((SENTENCE_PAUSE_MS - AFTER_SPEECH_MS) / 1000 * ASR_SAMPLE_RATE)));
				listener.onSentence(new Blob([encodeWav16(kept, ASR_SAMPLE_RATE) as Uint8Array<ArrayBuffer>], { type: 'audio/wav' }), kept.length / ASR_SAMPLE_RATE);
			}
		}
	});
	await vad.start();
	return {
		dispose: () => {
			over = true;
			// (at once: the light of the microphone goes off, whatever the library still has to do)
			stream?.getTracks().forEach(t => t.stop());
			void vad.destroy().catch(err => console.warn('[Talk] The speech detector did not end cleanly.', err));
		}
	};
}
