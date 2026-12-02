/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { renderComponentDetail } from '../../browser/componentDetailEditor.js';
import { ComponentDetailEditorInput } from '../../browser/componentDetailEditorInput.js';
import { getComponentDetail } from '../../common/componentDetail.js';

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
		assert.strictEqual(a.getName(), 'AI Prompt (Model / Agent)');
		assert.strictEqual(k1.getName(), 'A');
	});
});
