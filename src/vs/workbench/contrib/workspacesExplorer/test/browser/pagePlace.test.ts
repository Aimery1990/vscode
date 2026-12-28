/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { timeout } from '../../../../../base/common/async.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { PagePlaceHolder, placeFromText, placeOf, placeToText } from '../../browser/pagePlace.js';

suite('UI-224: the place of a ticket page', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	/** A page 300 px high with cards of these heights. */
	function pageOf(heights: Record<string, number>) {
		const page = mainWindow.document.createElement('div');
		page.style.cssText = 'height: 300px; overflow-y: auto; position: absolute; top: 20px; width: 200px; overflow-anchor: none;';
		const content = page.appendChild(mainWindow.document.createElement('div'));
		const cards = new Map<string, HTMLElement>();
		for (const [name, px] of Object.entries(heights)) {
			const el = content.appendChild(mainWindow.document.createElement('div'));
			el.style.height = `${px}px`;
			cards.set(name, el);
		}
		mainWindow.document.body.appendChild(page);
		store.add(toDisposable(() => page.remove()));
		const holder = store.add(new PagePlaceHolder(page, () => cards));
		page.addEventListener('scroll', () => holder.scrolled());
		return { page, holder, now: () => placeOf(page, cards), grow: async (name: string, px: number) => { cards.get(name)!.style.height = `${px}px`; await timeout(60); } };
	}

	test('it is held while the cards are filled one after the other; what is saved meanwhile is not a place on the way', async () => {
		const { holder, now, grow } = pageOf({ a: 40, b: 40, c: 40, d: 40 });
		holder.restore({ top: 1100, card: 'c', into: 100 });
		assert.strictEqual(holder.holding, true);
		await grow('d', 900);
		await grow('c', 600);
		assert.deepStrictEqual([now().card, now().into], ['c', 100]);
		await grow('a', 700);
		await grow('b', 1300);
		assert.deepStrictEqual(now(), { top: 2100, card: 'c', into: 100 }, 'the cards above are longer than when it was left');
		await grow('a', 200);
		assert.deepStrictEqual(now(), { top: 1600, card: 'c', into: 100 });
		assert.strictEqual(holder.holding, true);
	});

	test('once the user scrolls it never pulls back', async () => {
		const { page, holder, grow } = pageOf({ a: 500, b: 500, c: 900 });
		holder.restore({ top: 1100, card: 'c', into: 100 });
		assert.strictEqual(page.scrollTop, 1100);
		holder.release();
		page.scrollTop = 300;
		await grow('c', 1500);
		assert.deepStrictEqual([page.scrollTop, holder.holding], [300, false]);
	});

	test('another part of the program goes to a card: the place is given up', async () => {
		const { page, holder, grow } = pageOf({ a: 500, b: 500, c: 900 });
		holder.restore({ top: 1100, card: 'c', into: 100 });
		await timeout(60);
		page.scrollTop = 500;
		await timeout(60);
		await grow('c', 1500);
		assert.deepStrictEqual([page.scrollTop, holder.holding], [500, false]);
	});

	test('a card that got shorter stays in sight; a card that is gone: the same height; above the first card: the height', async () => {
		const { page, holder, now } = pageOf({ a: 500, b: 200, c: 900 });
		holder.restore({ top: 900, card: 'b', into: 400 });
		assert.deepStrictEqual([now().card, now().into], ['b', 160]);
		holder.restore({ top: 900, card: 'x', into: 400 });
		assert.strictEqual(page.scrollTop, 900);
		holder.restore({ top: 0 });
		assert.strictEqual(page.scrollTop, 0);
	});

	test('the saved text; one from before is a number', () => {
		const place = { top: 1100, card: 'c', into: 100 };
		assert.deepStrictEqual([placeFromText(placeToText(place)), placeFromText('1234'), placeFromText(undefined), placeFromText('x'), placeFromText('null'), placeFromText('{"top":-1}')], [place, { top: 1234 }, undefined, undefined, undefined, undefined]);
	});
});
