/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { cutHeadForChat, cutMiddleForChat, expandFullTexts, fullTextOf, IChatFullText, shownText } from '../../common/agentCentralFullText.js';

/*
 * CI-175: tool block texts are shown shortened, but every Copy copies the complete original.
 */
suite('CI-175 Agent Central: shortened tool texts copy in full', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const RAW = `{"operations":[${'{"op":"add_node","id":"n"},'.repeat(300)}END-MARKER`;

	test('short texts are shown as they are and not recorded', () => {
		const into: IChatFullText[] = [];
		assert.strictEqual(shownText('{"a":1}', t => cutMiddleForChat(t, 2500), into), '{"a":1}');
		assert.deepStrictEqual(into, []);
	});

	test('long texts: beginning + end (or beginning) shown with a note; the full text is recorded', () => {
		const into: IChatFullText[] = [];
		const shown = shownText(RAW, t => cutMiddleForChat(t, 2500), into);
		assert.ok(RAW.length > 5000);
		assert.ok(shown.length < 2700 && shown.startsWith(RAW.slice(0, 1250)) && shown.endsWith(RAW.slice(-1250)));
		assert.match(shown, /characters not shown here; Copy copies all of it/);
		assert.deepStrictEqual(into, [{ shown, full: RAW }]);
		assert.match(cutHeadForChat(RAW, 100), /^.{100}\n\.\.\. \(\d+ more characters not shown here; Copy copies all of it\)$/s);
	});

	test('a code block showing a shortened text copies the complete original; other blocks copy what they show', () => {
		const into: IChatFullText[] = [];
		const shown = shownText(RAW, t => cutMiddleForChat(t, 2500), into);
		assert.strictEqual(fullTextOf(`${shown}\n`, into), RAW);
		assert.strictEqual(fullTextOf('{"other":1}', into), undefined);
		assert.strictEqual(fullTextOf(shown, undefined), undefined);
	});

	test('the answer Copy puts every shortened text back in full (also inside a quoted block)', () => {
		const into: IChatFullText[] = [];
		const params = JSON.stringify({ list: Array.from({ length: 400 }, (_, i) => `item ${i}`) }, null, 2) + '\nPARAMS-END';
		const p = shownText(params, t => cutHeadForChat(t, 2500), into);
		const r = shownText(RAW, t => cutMiddleForChat(t, 2500), into);
		const quote = (s: string) => s.split('\n').join('\n> ');
		const answer = `Intro\n\n> **Parameters:**\n> \`\`\`json\n> ${quote(p)}\n> \`\`\`\n\n> **What the AI sent:**\n> \`\`\`\`text\n> ${quote(r)}\n> \`\`\`\`\n\nThe end.`;
		const copied = expandFullTexts(answer, into);
		assert.ok(copied.includes(quote(params)) && copied.includes(quote(RAW)));
		assert.ok(!copied.includes('not shown here'));
		assert.ok(copied.startsWith('Intro') && copied.endsWith('The end.'));
		assert.strictEqual(expandFullTexts(answer, undefined), answer);
	});
});
