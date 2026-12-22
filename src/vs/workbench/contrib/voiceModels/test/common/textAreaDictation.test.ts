/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { insertDictation, isMissingVoiceKeyError, isNoVoiceModelError, voiceInputClock, voiceInputProblemText } from '../../common/textAreaDictation.js';

suite('CI-224 text box voice input: where the spoken text goes', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('at the caret, with spaces so words do not touch', () => {
		const r = insertDictation('Hello world', { start: 5, end: 5 }, 'big');
		assert.strictEqual(r.value, 'Hello big world');
		assert.strictEqual(r.caret, 'Hello big'.length);
		assert.deepStrictEqual(r.inserted, { start: 5, text: ' big' });
	});

	test('a selection is replaced', () => {
		assert.strictEqual(insertDictation('one two three', { start: 4, end: 7 }, 'TWO').value, 'one TWO three');
	});

	test('no caret: at the end on a new line; an empty box gets just the text', () => {
		assert.strictEqual(insertDictation('First line', undefined, ' spoken ').value, 'First line\nspoken');
		assert.strictEqual(insertDictation('', undefined, 'spoken').value, 'spoken');
		assert.strictEqual(insertDictation('ends with space ', undefined, 'x').value, 'ends with space x');
	});

	test('a caret out of range is clamped; a reversed selection is put right', () => {
		assert.strictEqual(insertDictation('abc', { start: 99, end: 99 }, 'd').value, 'abc d');
		assert.strictEqual(insertDictation('abcdef', { start: 4, end: 2 }, 'X').value, 'ab X ef');
	});

	test('a retry replaces the text of the earlier try (no duplicate)', () => {
		const first = insertDictation('Notes: end', { start: 6, end: 6 }, 'part one');
		assert.strictEqual(first.value, 'Notes: part one end');
		const again = insertDictation(first.value, { start: first.caret, end: first.caret }, 'part one and two', first.inserted);
		assert.strictEqual(again.value, 'Notes: part one and two end');
		// the earlier text was changed by hand: the retry goes to the caret instead
		const edited = insertDictation('Notes: PART end', { start: 6, end: 6 }, 'x', first.inserted);
		assert.strictEqual(edited.value, 'Notes: x PART end');
	});

	test('clock and plain problem lines', () => {
		assert.strictEqual(voiceInputClock(0), '0:00 / 5:00');
		assert.strictEqual(voiceInputClock(67), '1:07 / 5:00');
		assert.ok(isNoVoiceModelError('No voice model configured. Please configure a Voice Model in Settings.'));
		assert.ok(!isNoVoiceModelError('HTTP 500'));
		assert.ok(isMissingVoiceKeyError('Missing API Key for voice model "X". Please link ...'));
		for (const p of ['noModel', 'noKey', 'failed', 'noSpeech', 'microphone'] as const) {
			const t = voiceInputProblemText(p);
			assert.ok(t.length > 10 && !/[\u{1F300}-\u{1FAFF}]/u.test(t), p);
		}
	});
});
