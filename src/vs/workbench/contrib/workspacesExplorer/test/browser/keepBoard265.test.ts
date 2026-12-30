/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $ } from '../../../../../base/browser/dom.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { takeOverTree } from '../../browser/keepBoard.js';

suite('takeOverTree (UI-265)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const list = (...cards: [string, string][]) => $('div', undefined, ...cards.map(([id, text]) => $('div.card', { 'data-ticket-id': id }, $('span', undefined, text))));

	test('any new order, with cards that come and go: what stays is the same element', () => {
		const orders = ['abcd', 'dabc', 'bcda', 'dcba', 'xacy', '', 'ab', 'ebdca'];
		const result: string[] = [];
		for (const before of orders) {
			for (const after of orders) {
				const shown = list(...[...before].map((id): [string, string] => [id, 'old']));
				const was = new Map([...shown.children].map(e => [(e as HTMLElement).dataset.ticketId, e]));
				takeOverTree(shown, list(...[...after].map((id): [string, string] => [id, `new ${id}`])), () => { });
				const now = [...shown.children] as HTMLElement[];
				if (now.map(e => e.dataset.ticketId).join('') !== after || now.some(e => e.textContent !== `new ${e.dataset.ticketId}` || was.has(e.dataset.ticketId) && was.get(e.dataset.ticketId) !== e)) {
					result.push(`${before} -> ${after}`);
				}
			}
		}
		assert.deepStrictEqual(result, []);
	});

	test('nothing is touched when nothing differs; the class of a dragged card stays', async () => {
		const shown = list(['a', 'A'], ['b', 'B']);
		shown.children[0].classList.add('dragging');
		const observer = new MutationObserver(() => { });
		observer.observe(shown, { subtree: true, childList: true, attributes: true, characterData: true });
		takeOverTree(shown, list(['a', 'A'], ['b', 'B']), () => { });
		assert.deepStrictEqual([observer.takeRecords().length, shown.children[0].className], [0, 'card dragging']);
		observer.disconnect();
	});
});
