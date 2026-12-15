/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { renderComponentDetail } from '../../browser/componentDetailEditor.js';
import { ComponentDetailEditorInput } from '../../browser/componentDetailEditorInput.js';
import { componentDetailToMarkdown, getComponentDetail } from '../../common/componentDetail.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';

suite('componentDetailEditor (UI-77)', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('the page shows every section with real headings and every input name', () => {
		for (const type of ['prompt', 'python', 'shell']) {
			const d = getComponentDetail(type);
			const host = mainWindow.document.createElement('div');
			renderComponentDetail(host, d);
			const text = host.textContent ?? '';
			assert.ok(!text.includes('[object'), `${type}: stringified element`);
			const headings = [...host.querySelectorAll('h2')].map(h => h.querySelector('.anyag-cdt-h-text')?.textContent);
			for (const h of ['Overview', 'Inputs', 'Outputs (published variables)', 'How it runs', 'Designer configuration', 'Variable reference syntax']) {
				assert.ok(headings.includes(h), `${type}: heading ${h}`);
			}
			for (const input of d.inputs) {
				assert.ok(host.querySelector(`.anyag-cdt-input[data-name="${input.name}"]`), `${type}: input ${input.name}`);
			}
			for (const ex of d.syntaxExamples) {
				assert.ok(text.includes(ex), `${type}: syntax ${ex}`);
			}
			assert.strictEqual(host.querySelectorAll('.anyag-cdt-step').length, d.pipeline.steps.length);
			// UI-152: no Input / Processing / ... category chip or fact; Built-in stays
			const chips = [...host.querySelectorAll('.anyag-cdt-chip')].map(c => c.textContent);
			assert.ok(!chips.includes(d.category), `${type}: category chip ${d.category}`);
			assert.ok(chips.includes('Built-in'), `${type}: Built-in chip`);
			assert.ok(![...host.querySelectorAll('.anyag-cdt-facts dt')].some(dt => dt.textContent === 'Category'), `${type}: Category fact`);
		}
	});

	test('one tab per component: inputs of the same type match, other types do not', () => {
		const a = store.add(new ComponentDetailEditorInput('prompt'));
		const b = store.add(new ComponentDetailEditorInput('PROMPT'));
		const c = store.add(new ComponentDetailEditorInput('python'));
		const k1 = store.add(new ComponentDetailEditorInput('reusable_class', 'A', 'id-a'));
		const k2 = store.add(new ComponentDetailEditorInput('reusable_class', 'B', 'id-b'));
		assert.ok(a.matches(b));
		assert.ok(!a.matches(c));
		assert.ok(!k1.matches(k2));
		assert.strictEqual(a.getName(), 'AI Prompt');
		assert.strictEqual(k1.getName(), 'A');
	});

	test('UI-78: the copy button copies the page as Markdown and shows Copied with a check icon', async () => {
		const d = getComponentDetail('prompt');
		const host = mainWindow.document.createElement('div');
		const disposables = store.add(new DisposableStore());
		const copied: string[] = [];
		renderComponentDetail(host, d, async text => { copied.push(text); }, disposables);
		const btn = host.querySelector<HTMLButtonElement>('.anyag-cdt-header .anyag-cdt-copy');
		assert.ok(btn);
		assert.strictEqual(btn.title, 'Copy all information');
		assert.strictEqual(btn.getAttribute('aria-label'), 'Copy all information');
		assert.ok(btn.querySelector('.codicon-copy'));
		btn.click();
		await new Promise(r => setTimeout(r, 0));
		assert.deepStrictEqual(copied, [componentDetailToMarkdown(d)]);
		assert.strictEqual(btn.title, 'Copied');
		assert.ok(btn.querySelector('.codicon-check'));
		assert.ok(renderWithoutCopyHasNoButton(), 'no button without a copy callback');
	});
});

function renderWithoutCopyHasNoButton(): boolean {
	const host = mainWindow.document.createElement('div');
	renderComponentDetail(host, getComponentDetail('python'));
	return !host.querySelector('.anyag-cdt-copy');
}
