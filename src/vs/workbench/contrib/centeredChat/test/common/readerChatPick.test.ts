/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { buildFocusContextBlock } from '../../common/agentFocusContext.js';
import { countOf, pickedText } from '../../common/readerChatPick.js';

suite('Reader card 10: messages picked for a note', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('a question without the block that was added for the AI', () => {
		assert.strictEqual(pickedText('user', 'Why?\n\n- a\n- b'), 'Why?\n\n- a\n- b');
		const block = buildFocusContextBlock({ ticketId: 'XRDR-0001', title: 'Book', kind: 'ticket' } as never, undefined);
		assert.ok(block);
		assert.strictEqual(pickedText('user', `Why?\n\n${block}`), 'Why?');
	});

	test('an answer whole, with its Markdown, without its tool calls and its check', () => {
		const answer = '# Title\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```ts\nlet a = 1;\n```\n\n> a quote';
		assert.strictEqual(pickedText('assistant', answer), answer);
		const tool = '> **AI Invoking Tool:** `reader_material`\n> ```json\n> {}\n> ```\n> **Result:** ok';
		assert.strictEqual(pickedText('assistant', `I look.\n\n${tool}\n\n${answer}`), answer);
		assert.strictEqual(pickedText('assistant', `${answer}\n\n[eval]\n1: yes\n[/eval]`), answer);
	});

	test('how many', () => {
		assert.deepStrictEqual([countOf(1, 'message', 'messages'), countOf(2, 'message', 'messages')], ['1 message', '2 messages']);
	});
});
