/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AgentCentralAnswerText } from '../../common/agentCentralAnswerText.js';
import { expandFullTexts, IChatFullText } from '../../common/agentCentralFullText.js';

/*
 * AI-07: the text of an Agent Central answer that several conversations write at the same time.
 */
suite('AI-07 the text of an answer', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('what is written at a place stays in one piece, in the order the places were taken', () => {
		const seen: string[] = [];
		const text = new AgentCentralAnswerText(t => seen.push(t));
		const a = text.place();
		a.write('A1 ');
		const b = text.place();
		const c = text.place();
		c.write('C1 ');
		b.write('B1 ');
		a.write('A2 ');
		c.write('C2 ');
		b.write('B2 ');
		assert.deepStrictEqual(seen, ['A1 ', 'A1 C1 ', 'A1 B1 C1 ', 'A1 A2 B1 C1 ', 'A1 A2 B1 C1 C2 ', 'A1 A2 B1 B2 C1 C2 ']);
		assert.strictEqual(text.text, seen.at(-1));
	});

	test('the originals of shortened texts are kept in the order of the text, whoever wrote first', () => {
		// (Copy puts them back from the beginning to the end: two shortened texts can look the same)
		const originals: IChatFullText[] = [];
		const text = new AgentCentralAnswerText(() => { }, originals);
		const [a, b] = [text.place(), text.place()];
		const write = (at: typeof a, name: string, n: number) => {
			at.fullTexts.push({ shown: 'cut...', full: `whole ${name}${n}` });
			at.write(`${name}${n}: cut...\n`);
		};
		write(b, 'b', 1);
		write(a, 'a', 1);
		write(b, 'b', 2);
		write(a, 'a', 2);
		assert.deepStrictEqual(originals.map(o => o.full), ['whole a1', 'whole a2', 'whole b1', 'whole b2']);
		assert.strictEqual(expandFullTexts(text.text, originals), 'a1: whole a1\na2: whole a2\nb1: whole b1\nb2: whole b2\n');
	});

	test('AI-37: what a model said is taken back at its place; what was written after it stays, and more can follow at both', () => {
		const text = new AgentCentralAnswerText(() => { });
		const [a, b] = [text.place(), text.place()];
		a.write('A1 ');
		b.write('B1 ');
		a.write('again again ');
		a.takeBack('again again '.length);
		assert.strictEqual(text.text, 'A1 B1 ');
		a.write('A2 ');
		b.write('B2 ');
		a.takeBack(0);
		assert.strictEqual(text.text, 'A1 A2 B1 B2 ');
		a.takeBack(1000);
		assert.strictEqual(text.text, 'B1 B2 ');
	});
});
