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

	test('UI-165: header, Details / Features tabs, preview host, how to use, features and More info', () => {
		for (const type of ['ai_agent', 'prompt', 'python', 'shell']) {
			const d = getComponentDetail(type);
			const host = mainWindow.document.createElement('div');
			const previews: HTMLElement[] = [];
			renderComponentDetail(host, d, undefined, undefined, undefined, el => { previews.push(el); });
			const text = host.textContent ?? '';
			assert.ok(!text.includes('[object'), `${type}: stringified element`);
			assert.strictEqual(host.querySelector('.anyag-cdt-title')?.textContent, d.name);
			assert.strictEqual(host.querySelector('.anyag-cdt-tagline')?.textContent, d.tagline);
			assert.strictEqual(host.querySelector('.anyag-cdt-publisher-name')?.textContent, 'AnyAgent');
			const tabs = [...host.querySelectorAll('.anyag-cdt-tab')].map(t => [t.textContent, t.getAttribute('aria-selected')]);
			assert.deepStrictEqual(tabs, [['Details', 'true'], ['Features', 'false']]);
			assert.strictEqual(previews.length, 1, `${type}: preview rendered once`);
			assert.ok(previews[0].classList.contains('anyag-cdt-preview-host'));
			assert.deepStrictEqual([...host.querySelectorAll('.anyag-cdt-step')].map(li => li.textContent), d.howToUse);
			assert.deepStrictEqual([...host.querySelectorAll('.anyag-cdt-feature')].map(li => li.textContent), d.features);
			const features = host.querySelector<HTMLElement>('.anyag-cdt-panel-features')!;
			assert.ok(features.hidden, 'Features hidden at first');
			host.querySelector<HTMLButtonElement>('.anyag-cdt-tab[data-tab="features"]')!.click();
			assert.ok(!features.hidden && host.querySelector<HTMLElement>('.anyag-cdt-panel-details')!.hidden, 'tab switch');
			assert.ok([...host.querySelectorAll('.anyag-cdt-facts dt')].some(dt => dt.textContent === 'Use in'));
			// UI-164: none of the technical texts (settings, outputs, how it runs) are on the page
			assert.ok(!host.querySelector('.anyag-cdt-input, .anyag-cdt-output, [data-section="pipeline"], [data-section="syntax"]'));
		}
	});

	test('without a preview renderer the page says so', () => {
		const host = mainWindow.document.createElement('div');
		renderComponentDetail(host, getComponentDetail('check'));
		assert.strictEqual(host.querySelector('.anyag-cdt-preview-empty')?.textContent, 'No preview available.');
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
