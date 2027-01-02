/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IReaderLineParts, readerLineText, readerLineTooltip } from '../../common/readerChatLine.js';

suite('The line under the input of a Reader chat', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const all: IReaderLineParts = { material: 'book, page 2.pdf, page 7', ticketId: 'LEARN-0004', tab: 'LEARN-0004 - Reading', selection: 'LEARN-0004 \u00b7 Card: Reader (Reader)', model: 'gpu-llm', thinking: 'Deep', workspace: 'LEARN', memory: 'This chat' };

	test('names what is in use, in one order', () => {
		assert.strictEqual(readerLineText({ ...all, selection: undefined }), 'page 7 \u00b7 LEARN-0004 \u00b7 gpu-llm \u00b7 Deep \u00b7 LEARN');
		assert.strictEqual(readerLineText(all), 'page 7 \u00b7 LEARN-0004 \u00b7 Card: Reader (Reader) \u00b7 gpu-llm \u00b7 Deep \u00b7 LEARN');
	});

	test('what was removed is not named', () => {
		assert.strictEqual(readerLineText({ model: 'gpu-llm', thinking: 'Quick' }), 'gpu-llm \u00b7 Quick');
		assert.strictEqual(readerLineTooltip({ model: 'gpu-llm', thinking: 'Quick' }), 'Model: gpu-llm\nThinking: Quick\nWorkspace: None');
	});

	test('a file without pages is named by its name; the tooltip has everything in full', () => {
		assert.strictEqual(readerLineText({ material: 'guide.md', thinking: 'Deep' }), 'guide.md \u00b7 Deep');
		assert.strictEqual(readerLineTooltip(all).split('\n').length, 7);
		assert.ok(readerLineTooltip(all).startsWith('Reading: book, page 2.pdf, page 7\n'));
	});
});
