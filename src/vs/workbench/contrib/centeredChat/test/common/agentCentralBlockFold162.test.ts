/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { CHAT_BLOCK_FOLD_LINES, countBlockLines, foldButtonLabel, shouldFoldBlock } from '../../common/agentCentralBlockFold.js';

/* UI-162 (ANYAG-0793): long tool / code blocks show their first 10 lines and a "Show all N lines" button. */
suite('UI-162 Agent Central: long blocks are folded to 10 lines', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join('\n');

	test('counts lines; a final line break does not add a line', () => {
		assert.strictEqual(countBlockLines(''), 0);
		assert.strictEqual(countBlockLines('one'), 1);
		assert.strictEqual(countBlockLines('one\n'), 1);
		assert.strictEqual(countBlockLines('one\ntwo'), 2);
		assert.strictEqual(countBlockLines('one\r\ntwo\r\n'), 2);
		assert.strictEqual(countBlockLines('a\n\nb'), 3);
		assert.strictEqual(countBlockLines(lines(60)), 60);
		assert.strictEqual(countBlockLines(lines(60) + '\n'), 60);
	});

	test('only blocks of more than 10 lines are folded', () => {
		assert.strictEqual(CHAT_BLOCK_FOLD_LINES, 10);
		assert.strictEqual(shouldFoldBlock(countBlockLines(lines(4))), false);
		assert.strictEqual(shouldFoldBlock(countBlockLines(lines(10))), false);
		assert.strictEqual(shouldFoldBlock(countBlockLines(lines(10) + '\n')), false);
		assert.strictEqual(shouldFoldBlock(countBlockLines(lines(11))), true);
		assert.strictEqual(shouldFoldBlock(60), true);
		assert.strictEqual(shouldFoldBlock(5, 4), true);
	});

	test('button text says how many lines there are', () => {
		assert.strictEqual(foldButtonLabel(60, false), 'Show all 60 lines');
		assert.strictEqual(foldButtonLabel(1234, false), 'Show all 1,234 lines');
		assert.strictEqual(foldButtonLabel(60, true), 'Show less');
	});
});
