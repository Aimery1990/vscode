/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { previewViewText, renderComponentDetail } from '../../browser/componentDetailEditor.js';
import { ComponentDetailEditorInput } from '../../browser/componentDetailEditorInput.js';
import { componentDetailToMarkdown, getComponentDetail, getTemplateDetail } from '../../common/componentDetail.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';

suite('componentDetailEditor (UI-77)', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('UI-165: header, Details / Features tabs, preview host, how to use, features and More info', () => {
		for (const type of ['ai_agent', 'prompt', 'python', 'shell']) {
			const d = getComponentDetail(type);
			const host = mainWindow.document.createElement('div');
			const previews: [HTMLElement, string][] = [];
			renderComponentDetail(host, d, undefined, undefined, undefined, (el, view) => { previews.push([el, view]); });
			const text = host.textContent ?? '';
			assert.ok(!text.includes('[object'), `${type}: stringified element`);
			assert.strictEqual(host.querySelector('.anyag-cdt-title')?.textContent, d.name);
			assert.strictEqual(host.querySelector('.anyag-cdt-tagline')?.textContent, d.tagline);
			assert.strictEqual(host.querySelector('.anyag-cdt-publisher-name')?.textContent, 'AnyAgent');
			const tabs = [...host.querySelectorAll('.anyag-cdt-tab')].map(t => [t.textContent, t.getAttribute('aria-selected')]);
			assert.deepStrictEqual(tabs, [['Details', 'true'], ['Features', 'false']]);
			// UI-166: "Set up" is shown first; "Use" is rendered when picked, each view once
			assert.deepStrictEqual(previews.map(p => p[1]), ['setup'], `${type}: Set up preview rendered first`);
			assert.ok(previews[0][0].classList.contains('anyag-cdt-preview-host-setup'));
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

	test('UI-166: Set up / Use switch with one sentence each; each view rendered once and kept', () => {
		for (const d of [getComponentDetail('ai_agent'), getTemplateDetail({ id: 't1', name: 'T1', color: '', fields: [{ id: 'title', label: 'Title', type: 'text' }, { id: 'notes', label: 'Notes', type: 'textarea' }] })]) {
			const host = mainWindow.document.createElement('div');
			const previews: [HTMLElement, string][] = [];
			renderComponentDetail(host, d, undefined, undefined, undefined, (el, view) => { previews.push([el, view]); });
			const views = () => [...host.querySelectorAll('.anyag-cdt-view')].map(b => [b.textContent, b.getAttribute('aria-selected')]);
			const sentence = () => host.querySelector('.anyag-cdt-view-sentence')?.textContent;
			assert.deepStrictEqual(views(), [['Set up', 'true'], ['Use', 'false']]);
			assert.strictEqual(sentence(), previewViewText(d.kind, 'setup').sentence);
			host.querySelector<HTMLButtonElement>('.anyag-cdt-view[data-view="use"]')!.click();
			assert.deepStrictEqual(views(), [['Set up', 'false'], ['Use', 'true']]);
			assert.strictEqual(sentence(), previewViewText(d.kind, 'use').sentence);
			assert.ok(previews[0][0].hidden && !previews[1][0].hidden, 'only the selected view shows');
			host.querySelector<HTMLButtonElement>('.anyag-cdt-view[data-view="setup"]')!.click();
			assert.deepStrictEqual(previews.map(p => p[1]), ['setup', 'use'], 'each view rendered once');
			assert.ok(!previews[0][0].hidden && previews[1][0].hidden);
		}
		assert.notStrictEqual(previewViewText('component', 'setup').sentence, previewViewText('template', 'setup').sentence);
		for (const kind of ['component', 'template'] as const) {
			for (const view of ['setup', 'use'] as const) {
				assert.ok(!/\b(CI|UI|ANYAG)-\d+/.test(previewViewText(kind, view).sentence));
			}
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
