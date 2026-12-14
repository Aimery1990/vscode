/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { CancellationError } from '../../../../../base/common/errors.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { describeFailedParts, joinTranscriptParts, needsSegmentedTranscription, planTranscriptionSegments, SEGMENT_MAX_SECONDS, transcribeSegments } from '../../common/longAudioTranscription.js';
import { ITranscribeResult } from '../../common/voiceModel.js';
import { decodeWav16 } from '../../common/wavAudio.js';

const RATE = 16000;

/** Speech-like audio: 2.4 s tone bursts with 0.8 s pauses (one long 1.5 s pause every 20 s), for `seconds`. */
function speechLike(seconds: number): Float32Array {
	const out = new Float32Array(Math.round(seconds * RATE));
	let t = 0;
	let burst = 0;
	while (t < seconds) {
		const on = 2.4;
		const off = (burst + 1) % 6 === 0 ? 1.5 : 0.8;
		const a = Math.floor(t * RATE);
		const b = Math.min(out.length, Math.floor((t + on) * RATE));
		for (let i = a; i < b; i++) {
			out[i] = 0.4 * Math.sin(2 * Math.PI * 220 * i / RATE);
		}
		t += on + off;
		burst++;
	}
	return out;
}

/** Fake provider: answers "part N (seconds)" from the WAV it gets, optionally failing some parts. */
function fakeProvider(failParts: ReadonlySet<number> = new Set()) {
	const calls: { part: number; seconds: number }[] = [];
	const transcribe = async (wav: Blob, part: number): Promise<ITranscribeResult> => {
		const decoded = decodeWav16(new Uint8Array(await wav.arrayBuffer()));
		const seconds = decoded ? decoded.samples.length / decoded.sampleRate : -1;
		calls.push({ part, seconds });
		if (failParts.has(part)) {
			return { text: '', error: 'HTTP 500' };
		}
		return { text: `part${part}`, modelUsed: 'Fake STT' };
	};
	return { calls, transcribe };
}

suite('UI-121 long voice recordings are transcribed in parts', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('only recordings over 90 s or 7 MB are split', () => {
		assert.strictEqual(needsSegmentedTranscription(20, 300_000), false);
		assert.strictEqual(needsSegmentedTranscription(90, 1_000_000), false);
		assert.strictEqual(needsSegmentedTranscription(91, 1_000_000), true);
		assert.strictEqual(needsSegmentedTranscription(300, 2_000_000), true);
		assert.strictEqual(needsSegmentedTranscription(60, 8 * 1024 * 1024), true);
	});

	test('a 4.5 minute recording is cut into parts of at most 60 s, at pauses, covering it all in order', () => {
		const pcm = speechLike(270);
		const ranges = planTranscriptionSegments(pcm, RATE);
		assert.ok(ranges.length >= 5 && ranges.length <= 7, `parts: ${ranges.length}`);
		assert.strictEqual(ranges[0].start, 0);
		assert.strictEqual(ranges[ranges.length - 1].end, 270);
		for (let i = 0; i < ranges.length; i++) {
			assert.ok(ranges[i].end - ranges[i].start <= SEGMENT_MAX_SECONDS + 1e-6, `part ${i + 1} is ${ranges[i].end - ranges[i].start} s`);
			if (i > 0) {
				assert.strictEqual(ranges[i].start, ranges[i - 1].end, 'parts follow each other without a gap');
			}
		}
		// cuts are in pauses (no tone at the cut), not inside a burst
		for (const r of ranges.slice(0, -1)) {
			const i = Math.floor(r.end * RATE);
			const around = pcm.subarray(i - 800, i + 800);
			assert.ok(around.every(v => Math.abs(v) < 1e-6), `cut at ${r.end} s is in a pause`);
		}
	});

	test('audio without pauses is cut at fixed 60 s steps', () => {
		const pcm = new Float32Array(150 * RATE).map((_, i) => 0.3 * Math.sin(2 * Math.PI * 300 * i / RATE));
		assert.deepStrictEqual(planTranscriptionSegments(pcm, RATE), [{ start: 0, end: 60 }, { start: 60, end: 120 }, { start: 120, end: 150 }]);
	});

	test('texts are joined in order: no separator for Chinese / Japanese, a space otherwise, empty parts skipped', () => {
		assert.strictEqual(joinTranscriptParts(['你好，', '今天天气很好。', '我们出去走走']), '你好，今天天气很好。我们出去走走');
		assert.strictEqual(joinTranscriptParts(['Hello there.', ' How are you? ', 'Fine']), 'Hello there. How are you? Fine');
		assert.strictEqual(joinTranscriptParts(['我在用', 'AnyAgent', '写代码']), '我在用AnyAgent写代码');
		assert.strictEqual(joinTranscriptParts(['one', '', '  ', 'two']), 'one two');
		assert.strictEqual(joinTranscriptParts([]), '');
	});

	test('every part is sent as a 16 kHz WAV of its own length, with progress, and the texts are joined in order', async () => {
		const pcm = speechLike(270);
		const ranges = planTranscriptionSegments(pcm, RATE);
		const fake = fakeProvider();
		const progress: string[] = [];
		const res = await transcribeSegments(pcm, RATE, ranges, fake.transcribe, { onProgress: (d, t) => progress.push(`${d}/${t}`) });
		assert.strictEqual(res.error, undefined);
		assert.strictEqual(res.text, ranges.map((_, i) => `part${i + 1}`).join(' '));
		assert.strictEqual(res.segmentCount, ranges.length);
		assert.deepStrictEqual(res.failedSegments, []);
		assert.strictEqual(res.modelUsed, 'Fake STT');
		assert.strictEqual(res.durationSeconds, 270);
		assert.deepStrictEqual(fake.calls.map(c => c.part), ranges.map((_, i) => i + 1));
		fake.calls.forEach((c, i) => assert.ok(Math.abs(c.seconds - (ranges[i].end - ranges[i].start)) < 0.01, `part ${i + 1}: ${c.seconds} s`));
		assert.deepStrictEqual(progress, [...ranges.map((_, i) => `${i}/${ranges.length}`), `${ranges.length}/${ranges.length}`]);
	});

	test('a failed part keeps the text of the others and the error names it (after one retry)', async () => {
		const pcm = speechLike(270);
		const ranges = [{ start: 0, end: 60 }, { start: 60, end: 120 }, { start: 120, end: 180 }, { start: 180, end: 240 }, { start: 240, end: 270 }];
		const fake = fakeProvider(new Set([3]));
		const res = await transcribeSegments(pcm, RATE, ranges, fake.transcribe);
		assert.strictEqual(res.text, 'part1 part2 part4 part5');
		assert.deepStrictEqual(res.failedSegments, [3]);
		assert.strictEqual(res.error, 'Part 3 of 5 (2:00-3:00) could not be transcribed: HTTP 500. The rest was transcribed.');
		assert.deepStrictEqual(fake.calls.map(c => c.part), [1, 2, 3, 3, 4, 5], 'the failed part is tried twice');
	});

	test('a part that fails once and then works is not reported', async () => {
		const pcm = speechLike(130);
		let first = true;
		const res = await transcribeSegments(pcm, RATE, [{ start: 0, end: 60 }, { start: 60, end: 130 }], async (_wav, part) => {
			if (part === 2 && first) {
				first = false;
				throw new Error('socket hang up');
			}
			return { text: `p${part}` };
		});
		assert.strictEqual(res.text, 'p1 p2');
		assert.strictEqual(res.error, undefined);
	});

	test('several or all failed parts are named in plain words', () => {
		const r = (s: number, e: number) => ({ start: s, end: e });
		assert.strictEqual(describeFailedParts([{ part: 2, range: r(60, 120), error: 'timeout.' }, { part: 4, range: r(180, 240), error: 'x' }], 5),
			'Parts 2, 4 of 5 (1:00-2:00, 3:00-4:00) could not be transcribed: timeout. The rest was transcribed.');
		assert.strictEqual(describeFailedParts([1, 2].map(p => ({ part: p, range: r(0, 1), error: 'HTTP 401' })), 2), 'None of the 2 parts could be transcribed: HTTP 401.');
		assert.strictEqual(describeFailedParts([], 3), '');
	});

	test('cancelling stops before the next part', async () => {
		const pcm = speechLike(180);
		const cts = new CancellationTokenSource();
		const parts: number[] = [];
		await assert.rejects(transcribeSegments(pcm, RATE, [{ start: 0, end: 60 }, { start: 60, end: 120 }, { start: 120, end: 180 }], async (_w, part) => {
			parts.push(part);
			if (part === 1) {
				cts.cancel();
			}
			return { text: 'x' };
		}, { token: cts.token }), CancellationError);
		assert.deepStrictEqual(parts, [1]);
		cts.dispose();
	});
});
