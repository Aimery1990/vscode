/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $ } from '../../../../../base/browser/dom.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { drawKeeping, takeOverTree } from '../../browser/keepBoard.js';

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

	test('a card that goes elsewhere is the only one that is moved', () => {
		const moves = (before: string, after: string) => {
			const shown = list(...[...before].map((id): [string, string] => [id, id])), observer = new MutationObserver(() => { });
			observer.observe(shown, { childList: true });
			takeOverTree(shown, list(...[...after].map((id): [string, string] => [id, id])), () => { });
			const moved = new Set(observer.takeRecords().flatMap(r => [...r.addedNodes]).map(n => (n as HTMLElement).dataset.ticketId));
			observer.disconnect();
			return [...moved].sort().join('');
		};
		assert.deepStrictEqual([moves('abcdef', 'fabcde'), moves('abcdef', 'bcdefa'), moves('abcdef', 'feabcd'), moves('abcdef', 'abcdef')], ['f', 'a', 'ef', '']);
	});

	test('drawKeeping: the shown element does what the new drawing says, and what is typed stays', () => {
		const parent = $('div'), done: string[] = [];
		const draw = (text: string) => drawKeeping(parent, next => {
			const row = $('div.card', { 'data-ticket-id': 'a' }, text), box = $('input') as HTMLInputElement;
			row.onclick = () => done.push(text);
			box.value = text;
			next.append(row, box);
		});
		draw('one');
		const [row, box] = [...parent.children] as [HTMLElement, HTMLInputElement];
		row.click();
		document.body.appendChild(parent);
		box.focus();
		box.value = 'typed';
		draw('two');
		row.click();
		const typed = box.value;
		box.blur();
		draw('three');
		parent.remove();
		assert.deepStrictEqual([row === parent.children[0], row.textContent, done, typed, box.value], [true, 'three', ['one', 'two'], 'typed', 'three']);
	});
});
