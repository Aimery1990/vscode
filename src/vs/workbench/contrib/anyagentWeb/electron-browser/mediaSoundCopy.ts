/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * CI-332 (ANYAG-1329): the sound of a video as its own small file (.m4a), for the phone. Mediabunny 1.66.8 (MPL-2.0,
 * a dependency, see ThirdPartyNotices.txt) takes the sound out as it is, without encoding it again, so it
 * takes moments and loses nothing. Loaded on first use only.
 */

import { resolveAmdNodeModulePath } from '../../../../amdX.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { createTrustedTypesPolicy } from '../../../../base/browser/trustedTypes.js';

const SCRIPT_PATH = 'dist/bundles/mediabunny.min.cjs';

const ttPolicy = createTrustedTypesPolicy('anyagentWebSound', {
	createScriptURL: value => {
		if (!value.endsWith(`/mediabunny/${SCRIPT_PATH}`)) {
			throw new Error(`Not the sound library of AnyAgent: ${value}`);
		}
		return value;
	}
});

interface IAudioTrack { readonly codec: string | null }
interface IInput { getPrimaryAudioTrack(): Promise<IAudioTrack | null>; dispose(): void }
interface IConversion { readonly isValid: boolean; readonly discardedTracks: readonly { readonly reason: string }[]; execute(): Promise<void> }
interface IBufferTarget { readonly buffer: ArrayBuffer | null }

/** The parts of Mediabunny used here. */
interface IMediabunny {
	readonly ALL_FORMATS: readonly unknown[];
	readonly CustomSource: new (o: { getSize(): number; prefetchProfile: 'network'; read(start: number, end: number): Promise<Uint8Array> }) => unknown;
	readonly Input: new (o: { source: unknown; formats: readonly unknown[] }) => IInput;
	readonly Mp4OutputFormat: new (o: { fastStart: 'in-memory' }) => unknown;
	readonly BufferTarget: new () => IBufferTarget;
	readonly Output: new (o: { format: unknown; target: IBufferTarget }) => unknown;
	readonly Conversion: { init(o: { input: IInput; output: unknown; video: { discard: true }; showWarnings: false }): Promise<IConversion> };
}

let loading: Promise<IMediabunny> | undefined;

function loadMediabunny(): Promise<IMediabunny> {
	const win = mainWindow as Window & { Mediabunny?: IMediabunny };
	return loading ??= new Promise<IMediabunny>((resolve, reject) => {
		const script = mainWindow.document.createElement('script');
		const fail = () => {
			loading = undefined; // may be tried again
			script.remove();
			reject(new Error('The part of AnyAgent that takes the sound out of a video could not be loaded.'));
		};
		script.addEventListener('load', () => win.Mediabunny ? resolve(win.Mediabunny) : fail());
		script.addEventListener('error', fail);
		const url = resolveAmdNodeModulePath('mediabunny', SCRIPT_PATH);
		script.src = (ttPolicy?.createScriptURL(url) ?? url) as string;
		mainWindow.document.head.appendChild(script);
	});
}

/** The sound of a video file as an .m4a file. `read(start, length)` reads a part of the video. */
export async function takeSoundOut(size: number, read: (start: number, length: number) => Promise<Uint8Array>): Promise<Uint8Array> {
	const lib = await loadMediabunny();
	// 'network': a few large reads; without it every packet of a long video is a read of its own (minutes instead of moments)
	const input = new lib.Input({ source: new lib.CustomSource({ getSize: () => size, prefetchProfile: 'network', read: (start, end) => read(start, end - start) }), formats: lib.ALL_FORMATS });
	try {
		const track = await input.getPrimaryAudioTrack();
		if (!track) {
			throw new Error('This video has no sound.');
		}
		const target = new lib.BufferTarget();
		const conversion = await lib.Conversion.init({ input, output: new lib.Output({ format: new lib.Mp4OutputFormat({ fastStart: 'in-memory' }), target }), video: { discard: true }, showWarnings: false });
		if (!conversion.isValid) {
			throw new Error(`The sound of this video cannot be taken out (${track.codec ?? 'unknown sound format'}: ${conversion.discardedTracks.map(t => t.reason).join(', ')}).`);
		}
		await conversion.execute();
		if (!target.buffer?.byteLength) {
			throw new Error('The sound of this video could not be taken out (nothing was written).');
		}
		return new Uint8Array(target.buffer);
	} finally {
		input.dispose();
	}
}
