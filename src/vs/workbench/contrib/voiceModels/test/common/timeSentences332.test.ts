/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ITimeRange, readingSentences, timeSentences } from '../../common/subtitles.js';

suite('Sentence times of a text that is read aloud (CI-332)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const TEXT = 'Bonjour.\nLe matin, parce qu\'il fait beau, j\'ouvre la porte.\nUn titre sans point\nIl entre. Merci beaucoup, dit-il, et il repart vers la gare.';

	/** A made-up voice: 15 characters a second (each part 20 % faster or slower), 0.15 s at a comma, `pause` after a sentence. */
	function read(sentences: readonly string[], pause: number) {
		const speech: ITimeRange[] = [];
		const truth: ITimeRange[] = [];
		let t = 0.3;
		let n = 0;
		for (const s of sentences) {
			const start = t;
			for (const part of s.split(',')) {
				const seconds = Math.max(0.3, part.length / 15) * (n++ % 2 ? 1.2 : 0.8);
				speech.push({ start: t, end: t + seconds });
				t += seconds + 0.15;
			}
			truth.push({ start, end: t - 0.15 });
			t += pause - 0.15;
		}
		const db = new Float32Array(Math.ceil(t / 0.02)).fill(-70);
		for (const r of speech) {
			db.fill(-20, Math.round(r.start / 0.02), Math.round(r.end / 0.02));
		}
		return { speech, truth, levels: { start: 0, frameSeconds: 0.02, db } };
	}

	test('the sentences of a text: a line without a full stop is one, a line without words is none', () => {
		assert.deepStrictEqual(readingSentences(`${TEXT}\n---\n`), ['Bonjour.', 'Le matin, parce qu\'il fait beau, j\'ouvre la porte.', 'Un titre sans point', 'Il entre.', 'Merci beaucoup, dit-il, et il repart vers la gare.']);
		assert.deepStrictEqual(readingSentences(' \n'), []);
	});

	test('sentence ends are told from commas, also in a long text', () => {
		const sentences = new Array(30).fill(readingSentences(TEXT)).flat();
		const r = read(sentences, 0.5);
		const timed = timeSentences(sentences, r.speech, r.levels);
		assert.deepStrictEqual(timed.map(s => s.text), sentences);
		assert.deepStrictEqual(timed.filter((s, i) => Math.abs(s.start - r.truth[i].start) > 0.01 || Math.abs(s.end - r.truth[i].end) > 0.01), []);
	});

	test('without clear pauses every word is still there, in order; no sound or no text gives nothing', () => {
		const sentences = readingSentences(TEXT);
		for (const r of [read(sentences, 0.15), { ...read(sentences, 0.5), speech: [{ start: 0.3, end: 12 }] }]) {
			const timed = timeSentences(sentences, r.speech, r.levels);
			assert.strictEqual(timed.map(s => s.text).join(' ').replace('point.', 'point'), sentences.join(' '));
			assert.ok(timed.every((s, i) => s.end > s.start && (!i || s.start >= timed[i - 1].end)));
		}
		const r = read(sentences, 0.5);
		assert.deepStrictEqual([timeSentences(sentences, [], r.levels), timeSentences([], r.speech, r.levels), timeSentences(['Salut.'], r.speech, r.levels).length], [[], [], 1]);
	});
});
