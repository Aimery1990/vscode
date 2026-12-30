/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $, append } from '../../../../../base/browser/dom.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { KEEP_SIG, longestRising, OWN_HANDLERS, reconcileChildren, REST_OPACITY, SYNC_CONTAINER, SYNC_KEY, VISUAL_SIG, DRAGGING } from '../../browser/treeRowPatch.js';

suite('UI-265 the tree changes only what has changed', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const row = (key: string, text = key, over: { keep?: string; marker?: string; opacity?: string } = {}) => {
		const el = $('div.row');
		el.setAttribute(SYNC_KEY, key);
		el.setAttribute(VISUAL_SIG, JSON.stringify([text, over]));
		el.setAttribute(KEEP_SIG, over.keep ?? 'task');
		el.setAttribute(REST_OPACITY, over.opacity ?? '');
		el.style.opacity = over.opacity ?? '';
		append(el, $('span.icon'));
		append(el, $('span.title', undefined, text));
		if (over.marker) {
			const marker = append(el, $('span.marker', undefined, over.marker));
			marker.setAttribute(OWN_HANDLERS, '1');
		}
		append(el, $('span.plus'));
		return el;
	};
	const box = (...rows: HTMLElement[]) => { const b = $('div'); b.append(...rows); return b; };
	const keys = (b: HTMLElement) => Array.from(b.children).map(c => c.getAttribute(SYNC_KEY)).join('');
	/** Puts `to` on `live`; which elements were put in, moved or taken out. */
	const change = (live: HTMLElement, to: HTMLElement) => {
		const before = new Map(Array.from(live.children).map(c => [c.getAttribute(SYNC_KEY), c]));
		const observer = new mainWindow.MutationObserver(() => { });
		observer.observe(live, { childList: true });
		reconcileChildren(live, to, () => { });
		const touched = new Set(observer.takeRecords().flatMap(r => [...Array.from(r.addedNodes), ...Array.from(r.removedNodes)]).map(n => (n as Element).getAttribute(SYNC_KEY)));
		observer.disconnect();
		return { same: Array.from(live.children).filter(c => before.get(c.getAttribute(SYNC_KEY)) === c).map(c => c.getAttribute(SYNC_KEY)).join(''), touched: [...touched].sort().join('') };
	};

	test('one new, one gone, one moved: only this row is touched', () => {
		const live = box(...'abcdef'.split('').map(k => row(k)));
		assert.deepStrictEqual([change(live, box(...'abcxdef'.split('').map(k => row(k)))), keys(live)], [{ same: 'abcdef', touched: 'x' }, 'abcxdef']);
		assert.deepStrictEqual([change(live, box(...'abcxef'.split('').map(k => row(k)))), keys(live)], [{ same: 'abcxef', touched: 'd' }, 'abcxef']);
		assert.deepStrictEqual([change(live, box(...'bcxefa'.split('').map(k => row(k)))), keys(live)], [{ same: 'bcxefa', touched: 'a' }, 'bcxefa']);
		assert.deepStrictEqual([change(live, box(...'bcxefa'.split('').map(k => row(k)))), keys(live)], [{ same: 'bcxefa', touched: '' }, 'bcxefa']);
		assert.deepStrictEqual([change(live, box(...'gafxh'.split('').map(k => row(k)))).same, keys(live)], ['afx', 'gafxh']);
	});

	test('a changed row stays the same element, with what stands in it and its handlers', () => {
		const live = box(row('a'), row('b'));
		const el = live.children[1] as HTMLElement;
		const plus = el.querySelector<HTMLElement>('.plus')!;
		let clicks = 0;
		plus.onclick = () => { clicks++; };
		const stayed: string[] = [];
		reconcileChildren(live, box(row('a'), row('b', 'new title', { marker: '2/3', opacity: '0.8' })), l => stayed.push(l.getAttribute(SYNC_KEY)!));
		assert.deepStrictEqual([live.children[1] === el, el.querySelector('.plus') === plus, el.textContent, el.style.opacity, stayed], [true, true, 'new title2/3', '0.8', ['a', 'b']]);
		plus.click();
		// (the same as one that is built new; and the marker goes again)
		assert.deepStrictEqual([clicks, el.outerHTML], [1, row('b', 'new title', { marker: '2/3', opacity: '0.8' }).outerHTML]);
		reconcileChildren(live, box(row('a'), row('b')), () => { });
		assert.deepStrictEqual([live.children[1] === el, el.querySelector('.plus') === plus, el.textContent], [true, true, 'b']);
	});

	test('an element with handlers of its own is replaced when it shows something else, and stays when it does not', () => {
		const live = box(row('a', 'a', { marker: '1/3' }));
		const marker = live.querySelector('.marker');
		reconcileChildren(live, box(row('a', 'other', { marker: '1/3' })), () => { });
		assert.strictEqual(live.querySelector('.marker'), marker);
		reconcileChildren(live, box(row('a', 'other', { marker: '2/3' })), () => { });
		assert.deepStrictEqual([live.querySelector('.marker') === marker, live.querySelectorAll('.marker').length, live.textContent], [false, 1, 'other2/3']);
	});

	test('another type of ticket: the handlers do not fit any more, the row is replaced', () => {
		const live = box(row('a'), row('b'));
		const el = live.children[0];
		reconcileChildren(live, box(row('a', 'a', { keep: 'workflow' }), row('b')), () => { });
		assert.deepStrictEqual([live.children[0] === el, keys(live)], [false, 'ab']);
	});

	test('a row that is being dragged stays pale until it is dropped', () => {
		const live = box(row('a'));
		const el = live.children[0] as HTMLElement;
		el.style.opacity = '0.5';
		el.setAttribute(DRAGGING, '1');
		reconcileChildren(live, box(row('a', 'new', { opacity: '0.8' })), () => { });
		assert.deepStrictEqual([el.isConnected || live.contains(el), el.style.opacity, el.getAttribute(REST_OPACITY)], [true, '0.5', '0.8']);
	});

	test('what is scrolled inside a moved box stays where it is', () => {
		const card = (key: string, ...rows: string[]) => {
			const c = box(...rows.map(r => row(r)));
			c.setAttribute(SYNC_KEY, key);
			c.setAttribute(SYNC_CONTAINER, '1');
			c.style.height = '20px';
			c.style.overflow = 'auto';
			return c;
		};
		const many = Array.from({ length: 30 }, (_x, i) => `r${i}`);
		const live = append(mainWindow.document.body, box(card('A', ...many), card('B', ...many), card('C', ...many)));
		try {
			const cards = Array.from(live.children) as HTMLElement[];
			cards.forEach(c => { c.scrollTop = 100; });
			reconcileChildren(live, box(card('C', ...many), card('A', ...many), card('B', ...many)), () => { });
			assert.deepStrictEqual([keys(live), cards.map(c => c.scrollTop)], ['CAB', [100, 100, 100]]);
		} finally {
			live.remove();
		}
	});

	test('the longest rising run', () => {
		assert.deepStrictEqual([[], [0], [2, 0, 1], [3, 2, 1], [1, 2, 0, 3]].map(v => [...longestRising(v)].sort()), [[], [0], [1, 2], [2], [0, 1, 3]]);
	});
});
