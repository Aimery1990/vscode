/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $ } from '../../../../../base/browser/dom.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IPagePatchHost, patchPage, rememberBuilt, takeOver } from '../../browser/pagePatch.js';

suite('Page patch (UI-264)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	type Cards = Record<string, string>;
	const build = (cards: Cards, status = 'Todo') => {
		const content = [$('style', undefined, 'x'), $('div.header', undefined, 'Title'), $('div.layout', undefined,
			$('div.main', undefined, ...Object.entries(cards).map(([id, text]) => $('div.section-card', { 'data-field-id': id }, text))),
			$('div.sidebar', undefined, $('div.sidebar-row', undefined, status), ' ', $('div.sidebar-row', undefined, 'Medium')))];
		rememberBuilt(content, card => cards[card.getAttribute('data-field-id') ?? '']);
		return content;
	};
	const open = (cards: Cards) => {
		const page = $('div', undefined, ...build(cards));
		const removed: string[] = [];
		const main = () => page.children[2].children[0];
		const host = (p: Partial<IPagePatchHost> = {}): IPagePatchHost => ({
			dataOf: card => cards[card.getAttribute('data-field-id') ?? ''], isBusy: () => false, isStale: () => false, showsOwnSave: () => false, onRemoved: el => removed.push(el.textContent!), ...p
		});
		return { page, removed, main, host, texts: () => [...main().children].map(c => c.textContent) };
	};

	test('only what was built differently is another element; what was added to a card later stays', () => {
		const p = open({ a: '1', b: '2', c: '3' });
		const [a, b, c] = [...p.main().children], [row, row2] = [...p.page.children[2].children[1].children], header = p.page.children[1];
		a.append('filled');
		const patch = patchPage(p.page, build({ a: '1', b: 'two', c: '3' }, 'Done'), p.host());
		assert.deepStrictEqual(p.texts(), ['1filled', 'two', '3']);
		assert.deepStrictEqual([p.main().children[0] === a, p.main().children[1] === b, p.main().children[2] === c, p.page.children[1] === header], [true, false, true, true]);
		assert.deepStrictEqual([p.page.children[2].children[1].children[0] === row, p.page.children[2].children[1].children[1] === row2], [false, true]);
		assert.deepStrictEqual([patch.added.map(e => e.textContent), p.removed, patch.putOff.length], [['two', 'Done'], ['2', 'Todo'], 0]);
	});

	test('the same page: nothing is touched', () => {
		const p = open({ a: '1', b: '2' });
		const patch = patchPage(p.page, build({ a: '1', b: '2' }), p.host());
		assert.deepStrictEqual([patch.added, p.removed], [[], []]);
	});

	test('cards added, removed and in another order; foreign elements stay', () => {
		const p = open({ a: '1', b: '2', c: '3' });
		const [a, , c] = [...p.main().children];
		p.page.children[2].after($('div.board'));
		patchPage(p.page, build({ new: 'n', c: '3', a: '1', last: 'l' }), p.host());
		assert.deepStrictEqual(p.texts(), ['n', '3', '1', 'l']);
		assert.deepStrictEqual([p.main().children[1] === c, p.main().children[2] === a, p.removed, p.page.lastElementChild!.className], [true, true, ['2'], 'board']);
	});

	test('a card in use waits, and is replaced the next time; a stale one never waits', () => {
		const p = open({ a: '1' });
		const next = { a: 'one' };
		assert.strictEqual(patchPage(p.page, build(next), p.host({ isBusy: () => true })).putOff.length, 1);
		assert.deepStrictEqual(p.texts(), ['1']);
		patchPage(p.page, build(next), p.host());
		assert.deepStrictEqual(p.texts(), ['one']);
		patchPage(p.page, build(next), p.host({ isBusy: () => true, isStale: el => el.textContent === 'one' }));
		assert.deepStrictEqual(p.removed, ['1', 'one']);
	});

	test('a card the page itself changed since it was built is not taken for the old one', () => {
		const p = open({ a: '1' });
		p.main().children[0].textContent = 'typed';
		patchPage(p.page, build({ a: '1' }), p.host({ dataOf: () => 'typed' }));
		assert.deepStrictEqual(p.texts(), ['1']);
	});

	test('a card that saved itself stays, until its data is another one than it saved', () => {
		const p = open({ a: '1' }), card = p.main().children[0], host = p.host({ dataOf: () => 'saved', showsOwnSave: () => true });
		card.textContent = 'saved, and a typed answer';
		patchPage(p.page, build({ a: 'saved' }), host);
		assert.strictEqual(p.main().children[0], card);
		patchPage(p.page, build({ a: 'from outside' }), host);
		assert.deepStrictEqual(p.texts(), ['from outside']);
	});

	test('takeOver: the old objects have the new content', () => {
		const old = { gone: 1, values: { a: '1' }, fields: [{ id: 'x', label: 'X' }, { id: 'y', label: 'Y' }], list: ['a'] };
		const { values, fields } = old, [x, y] = fields;
		const next = { values: { a: '2', b: '3' }, fields: [{ id: 'y', label: 'Y2' }, { id: 'z', label: 'Z' }, { id: 'x', label: 'X' }], list: ['b', 'c'] };
		const now = takeOver<object>(old, next);
		assert.deepStrictEqual([now, now === old, old.values === values, old.fields === fields, fields[0] === y, fields[2] === x], [next, true, true, true, true, true]);
	});
});
