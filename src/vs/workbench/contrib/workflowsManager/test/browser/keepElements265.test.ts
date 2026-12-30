/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $, append } from '../../../../../base/browser/dom.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { drawInPlace, placeKept, takeOverLook } from '../../browser/keepElements.js';

suite('UI-265: parts of the canvas that stay', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const node = (state: string, text: string, icons: string[] = []) => $(`.node${state}`, { title: text }, $('.pill', undefined, ...(icons.includes('a') ? [$('span.capsule-run-icon')] : []), $('span', undefined, 'one')), $('.pill', undefined, ...(icons.includes('b') ? [$('span.capsule-run-icon.done')] : []), $('span', undefined, text)));

	test('another state, another text, icons that come and go: the same elements', () => {
		const shown = node('.running', 'two', ['a']), next = node('.done', 'three', ['b']);
		const wanted = next.outerHTML, kept = [...shown.children];
		shown.classList.add('hovered');
		assert.ok(takeOverLook(shown, next));
		assert.deepStrictEqual([...shown.children], kept);
		shown.classList.remove('hovered');
		assert.strictEqual(shown.outerHTML, wanted);
	});

	test('built differently: nothing is touched', () => {
		const shown = node('.running', 'two', ['a']), before = shown.outerHTML, next = node('.done', 'two');
		append(next, $('button', undefined, 'Stop'));
		assert.strictEqual(takeOverLook(shown, next), false);
		assert.strictEqual(shown.outerHTML, before);
	});

	test('placing: only what is new or out of place is moved', () => {
		const parent = $('div'), other = append(parent, $('i')), [a, b, c, d] = ['a', 'b', 'c', 'd'].map(t => $('p', undefined, t));
		parent.append(a, b, c);
		const moved: string[] = [], insert = parent.insertBefore.bind(parent);
		parent.insertBefore = <T extends Node>(n: T, at: Node | null) => { moved.push(n.textContent!); return insert(n, at); };
		placeKept(parent, [a, b, c], [a, d, c]);
		assert.deepStrictEqual([parent.firstChild === other, parent.textContent, moved], [true, 'adc', ['d']]);
		placeKept(parent, [a, d, c], [c, a, d]);
		assert.strictEqual(parent.textContent, 'cad');
	});

	test('drawn anew: the scrolled place, the cursor and what is typed are there again', () => {
		const parent = mainWindow.document.body.appendChild($('div'));
		try {
			const draw = (rows: number) => { parent.replaceChildren(); append(parent, $('input.search')); append(append(parent, $('.list', { style: 'height: 40px; overflow: auto;' })), $('div', { style: `height: ${rows * 20}px;` })); };
			draw(20);
			const input = parent.children[0] as HTMLInputElement;
			input.value = 'typed';
			input.focus();
			input.setSelectionRange(1, 3);
			parent.children[1].scrollTop = 100;
			drawInPlace(parent, () => draw(30));
			const now = parent.children[0] as HTMLInputElement;
			assert.ok(now !== input && mainWindow.document.activeElement === now);
			assert.deepStrictEqual([now.value, now.selectionStart, now.selectionEnd, parent.children[1].scrollTop], ['typed', 1, 3, 100]);
		} finally {
			parent.remove();
		}
	});
});
