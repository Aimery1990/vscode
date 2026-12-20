/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { fragmentToMarkdown, rangeToMarkdown, selectedTextIn } from '../../browser/selectionMarkdown.js';

suite('UI-177 selected text as Markdown', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	let host: HTMLElement;
	setup(() => {
		host = mainWindow.document.createElement('div');
		mainWindow.document.body.appendChild(host);
	});
	teardown(() => {
		mainWindow.getSelection()?.removeAllRanges();
		host.remove();
	});

	const html = (s: string) => {
		host.innerHTML = s; // test fixture only
		return host;
	};

	test('rendered Markdown back to Markdown', () => {
		const el = html('<div class="rendered-markdown"><h2>Plan</h2><p>Do <strong>this</strong> and <code>that</code>, see <a href="https://x.test">docs</a>.</p><ol><li>First</li><li>Second<ul><li>inner</li></ul></li></ol><pre><code class="language-ts">const a = 1;\n</code><button>Copy</button></pre><blockquote><p>quoted</p></blockquote><table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table></div>');
		assert.strictEqual(fragmentToMarkdown(el.firstChild!),
			'## Plan\n\nDo **this** and `that`, see [docs](https://x.test).\n\n1. First\n2. Second\n   - inner\n\n```ts\nconst a = 1;\n```\n\n> quoted\n\n| A | B |\n| --- | --- |\n| 1 | 2 |');
	});

	test('a selection in plain text stays as it is; in rendered Markdown it becomes Markdown', () => {
		const el = html('<div class="plain" style="white-space: pre-wrap">## raw **markdown**\n- item</div><div class="rendered-markdown"><p>Hello <strong>bold</strong> world</p><ul><li>one</li><li>two</li></ul></div>');
		const plain = el.querySelector('.plain')!;
		const r1 = mainWindow.document.createRange();
		r1.selectNodeContents(plain);
		assert.strictEqual(rangeToMarkdown(r1), undefined);
		const sel = mainWindow.getSelection()!;
		sel.removeAllRanges();
		sel.addRange(r1);
		assert.deepStrictEqual(selectedTextIn(el), { plain: '## raw **markdown**\n- item', markdown: '## raw **markdown**\n- item' });

		const md = el.querySelector('.rendered-markdown')!;
		const r2 = mainWindow.document.createRange();
		r2.selectNodeContents(md);
		sel.removeAllRanges();
		sel.addRange(r2);
		assert.strictEqual(selectedTextIn(el)?.markdown, 'Hello **bold** world\n\n- one\n- two');
	});

	test('no selection, or a selection outside the element: nothing', () => {
		const el = html('<p>text</p>');
		mainWindow.getSelection()?.removeAllRanges();
		assert.strictEqual(selectedTextIn(el), undefined);
		const outside = mainWindow.document.createElement('div');
		outside.textContent = 'elsewhere';
		mainWindow.document.body.appendChild(outside);
		const r = mainWindow.document.createRange();
		r.selectNodeContents(outside);
		mainWindow.getSelection()!.addRange(r);
		assert.strictEqual(selectedTextIn(el), undefined);
		outside.remove();
	});
});
