/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { timeout } from '../../../../../base/common/async.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AI_AGENT_CONFIG_KEYS, IAiAgentConfig, pickAiAgentConfig } from '../../../aiAgent/common/aiAgentConfig.js';
import { renderAiAgentConfigForm } from '../../browser/aiAgentComponentView.js';

/* AI-07: "Tasks at the same time" in the settings form of an AI Agent card. */
suite('AI Agent settings form: Tasks at the same time', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	function withForm(config: IAiAgentConfig, options: Parameters<typeof renderAiAgentConfigForm>[3], check: (form: HTMLElement, box: HTMLSelectElement, changes: { config: IAiAgentConfig; key: string }[]) => void): void {
		const el = mainWindow.document.createElement('div');
		mainWindow.document.body.appendChild(el);
		try {
			const changes: { config: IAiAgentConfig; key: string }[] = [];
			renderAiAgentConfigForm(el, config, (next, key) => changes.push({ config: next, key }), options);
			check(el, el.querySelector<HTMLSelectElement>('select.ai-agent-parallel-select')!, changes);
		} finally {
			el.remove();
		}
	}
	const choose = (box: HTMLSelectElement, value: string) => { box.value = value; box.dispatchEvent(new Event('change')); };

	test('it is next to the limits, with three plain choices; not set shows the recommended one and saves nothing', () => {
		withForm({ agentGoal: 'x' }, {}, (form, box, changes) => {
			assert.deepStrictEqual([...box.options].map(o => [o.value, o.textContent]), [
				['one', 'One after the other'], ['balanced', 'Up to 2 (recommended)'], ['fast', 'Up to 4 (faster, uses more of the model server)']
			]);
			assert.strictEqual(box.value, 'balanced');
			assert.strictEqual(box.getAttribute('aria-label'), 'Tasks at the same time');
			const labels = [...form.querySelectorAll('.ai-agent-field > .ai-agent-field-head > label')].map(l => l.textContent);
			assert.deepStrictEqual(labels.slice(labels.indexOf('Limits')), ['Limits', 'Tasks at the same time', 'Answer format']);
			assert.deepStrictEqual(changes, []);
		});
	});

	test('a choice is saved with the other settings of the card, and read again', () => {
		withForm({ agentGoal: 'x', agentMaxSteps: 5 }, {}, (_form, box, changes) => {
			choose(box, 'fast');
			assert.deepStrictEqual(changes.map(c => [c.key, c.config.agentParallel, c.config.agentGoal, c.config.agentMaxSteps]), [['agentParallel', 'fast', 'x', 5]]);
			// the designer and the ticket page save the keys of this list
			const saved = Object.fromEntries(AI_AGENT_CONFIG_KEYS.map(k => [k, changes[0].config[k]]).filter(([, v]) => v !== undefined));
			withForm(pickAiAgentConfig(JSON.parse(JSON.stringify(saved))), {}, (_f, again) => assert.strictEqual(again.value, 'fast'));
			choose(box, 'one');
			assert.strictEqual(changes[1].config.agentParallel, 'one');
		});
	});

	test('a ticket shows the choice of its template until it has its own; read only: it cannot be changed', () => {
		withForm({}, { fallback: { agentParallel: 'one' } }, (_form, box) => assert.strictEqual(box.value, 'one'));
		withForm({ agentParallel: 'fast' }, { fallback: { agentParallel: 'one' }, readOnly: true }, (_form, box) => {
			assert.strictEqual(box.value, 'fast');
			assert.ok(box.disabled);
		});
	});

	test('the "i" next to the title explains it', async () => {
		withForm({}, {}, form => {
			const info = form.querySelector<HTMLButtonElement>('button[data-role="ai-agent-parallel-info"]')!;
			assert.strictEqual(info.getAttribute('aria-label'), 'About tasks at the same time');
			assert.ok(!form.textContent!.includes('A larger goal is split into tasks'), 'not on the panel itself');
			info.click();
			const text = mainWindow.document.querySelector<HTMLElement>('.acc-info-popup')!.textContent!;
			for (const line of ['A larger goal is split into tasks', 'Tasks that change the same files are done one after the other', 'A small goal is one task', 'The limits above count for the whole run', 'answers several requests at once']) {
				assert.ok(text.includes(line), line);
			}
		});
		// (a popup listens for Escape only after the click that opened it)
		await timeout(0);
		mainWindow.document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
	});
});
