/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $ } from '../../../../../base/browser/dom.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { putFolds, readFolds } from '../../browser/pageFolds.js';

suite('Folds of a ticket page (UI-264)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const pageOf = (names: string[]) => {
		const cards = new Map(names.map(name => [name, $('div.section-card', undefined, $('details.settings'), $('details.log'), $('details.log'), $('div.ai-agent-run-view', undefined, $('details.log')))]));
		return { cards, page: $('div', undefined, ...cards.values(), $('details.removed')) };
	};

	test('the page drawn anew has the same parts open, also after a card was added above', () => {
		const old = pageOf(['a', 'b']), next = pageOf(['new', 'a', 'b']);
		const parts = (card: string, of: typeof old) => [...of.cards.get(card)!.children].filter((e): e is HTMLDetailsElement => e.tagName === 'DETAILS');
		parts('b', old)[0].open = parts('b', old)[2].open = (old.page.lastElementChild as HTMLDetailsElement).open = true;
		parts('a', next)[0].open = true; // open by itself when drawn, closed by the user before
		putFolds(next.page, next.cards, readFolds(old.page, old.cards));
		assert.deepStrictEqual(['new', 'a', 'b'].map(c => parts(c, next).map(e => e.open)).concat([[(next.page.lastElementChild as HTMLDetailsElement).open]]),
			[[false, false, false], [false, false, false], [true, false, true], [true]]);
	});

	test('the records of an AI Agent card are left to the card', () => {
		const { page, cards } = pageOf(['a']);
		assert.deepStrictEqual([...readFolds(page, cards).keys()], ['a settings 0', 'a log 0', 'a log 1', ' removed 0']);
	});
});
