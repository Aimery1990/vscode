/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { webChatSummary } from '../../common/agentCentralWebChat.js';

/*
 * UI-161 (ANYAG-0791): the chat summary that chat.open / chat.poll send to AnyAgent Web is made safe like every other
 * text sent to the website (home folder as ~, key / token shapes masked, pictures as placeholders), and kept whole.
 */
suite('UI-161 AnyAgent Web chat: the summary text is made safe for the website', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const HOME = '/Users/someone';
	const KEY = 'sk-xxxxxxxxxxxxxxxxxxxxxxxx';
	const DIVIDER = 'Earlier messages are summarized for the AI';
	const messages = [{ id: 'm1' }, { id: 'm2' }, { id: 'm3' }];

	test('the home folder becomes ~ and the key is masked', () => {
		const text = `The user keeps notes in ${HOME}/notes/plan.md and pasted the key ${KEY} by mistake.`;
		const s = webChatSummary(messages, { text, coveredCount: 2, updatedAt: 7 }, DIVIDER, HOME);
		assert.ok(s);
		assert.ok(!s.text.includes(HOME), s.text);
		assert.ok(!s.text.includes(KEY), s.text);
		assert.ok(s.text.includes('~/notes/plan.md'), s.text);
		assert.ok(s.text.startsWith('The user keeps notes in ~/notes/plan.md and pasted the key '), s.text);
		assert.ok(s.text.endsWith(' by mistake.'), s.text);
		assert.strictEqual(s.covered_count, 2);
		assert.strictEqual(s.after_message_id, 'm2');
		assert.strictEqual(s.updated_at, 7);
		assert.strictEqual(s.divider_text, DIVIDER);
	});

	test('a picture in the summary becomes a placeholder', () => {
		const text = 'Screenshot: ![login page](data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB) done';
		const s = webChatSummary(messages, { text, coveredCount: 1, updatedAt: 1 }, DIVIDER, HOME);
		assert.strictEqual(s?.text, 'Screenshot: [Image: login page] done');
	});

	test('normal text is unchanged', () => {
		const text = 'The user wants short answers.\n1. Ticket U161-0001 was created.\n2. The run passed.';
		assert.strictEqual(webChatSummary(messages, { text, coveredCount: 3, updatedAt: 1 }, DIVIDER, HOME)?.text, text);
		assert.strictEqual(webChatSummary(messages, { text, coveredCount: 3, updatedAt: 1 }, DIVIDER, undefined)?.text, text);
	});

	test('a long summary is kept whole (no shortening)', () => {
		const text = `${'A long summary line about the chat. '.repeat(2000)}END-UI161-SUMMARY`;
		const s = webChatSummary(messages, { text, coveredCount: 2, updatedAt: 1 }, DIVIDER, HOME);
		assert.strictEqual(s?.text, text);
		assert.ok(s.text.endsWith('END-UI161-SUMMARY'));
	});

	test('the summary object the AI uses is not changed', () => {
		const summary = { text: `Path ${HOME}/a and key ${KEY}`, coveredCount: 2, updatedAt: 1 };
		webChatSummary(messages, summary, DIVIDER, HOME);
		assert.strictEqual(summary.text, `Path ${HOME}/a and key ${KEY}`);
	});
});
