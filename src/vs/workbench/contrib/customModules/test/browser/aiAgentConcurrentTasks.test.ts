/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { timeout } from '../../../../../base/common/async.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AI_AGENT_CONFIG_KEYS, IAiAgentConfig, pickAiAgentConfig } from '../../../aiAgent/common/aiAgentConfig.js';
import { renderAiAgentConfigForm } from '../../browser/aiAgentComponentView.js';

/* AI-07: "Concurrent tasks" in the settings form of an AI Agent card. */
suite('AI Agent settings form: Concurrent tasks', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	function withForm(config: IAiAgentConfig, options: Parameters<typeof renderAiAgentConfigForm>[3], check: (form: HTMLElement, box: HTMLInputElement, changes: { config: IAiAgentConfig; key: string }[]) => void): void {
		const el = mainWindow.document.createElement('div');
		mainWindow.document.body.appendChild(el);
		try {
			const changes: { config: IAiAgentConfig; key: string }[] = [];
			renderAiAgentConfigForm(el, config, (next, key) => changes.push({ config: { ...next }, key }), options);
			check(el, el.querySelector<HTMLInputElement>('input.ai-agent-concurrent-input')!, changes);
		} finally {
			el.remove();
		}
	}
	const type = (box: HTMLInputElement, value: string) => { box.value = value; box.dispatchEvent(new Event('change')); };

	test('a number field next to the limits; not set shows 2 and saves nothing', () => {
		withForm({ agentGoal: 'x' }, {}, (form, box, changes) => {
			assert.deepStrictEqual([box.type, box.min, box.max, box.value, box.getAttribute('aria-label')], ['number', '1', '', '2', 'Concurrent tasks']);
			const labels = [...form.querySelectorAll('.ai-agent-field > .ai-agent-field-head > label')].map(l => l.textContent);
			assert.deepStrictEqual(labels.slice(labels.indexOf('Limits')), ['Limits', 'Context size', 'Concurrent tasks', 'Create tickets for other problems under', 'Answer format']);
			assert.deepStrictEqual(changes, []);
		});
	});

	test('the user types any number; it is saved with the other settings of the card, and read again', () => {
		withForm({ agentGoal: 'x', agentMaxSteps: 5 }, {}, (_form, box, changes) => {
			type(box, '10');
			assert.deepStrictEqual(changes.map(c => [c.key, c.config.agentConcurrentTasks, c.config.agentGoal, c.config.agentMaxSteps]), [['agentConcurrentTasks', 10, 'x', 5]]);
			// the designer and the ticket page save the keys of this list
			const saved = Object.fromEntries(AI_AGENT_CONFIG_KEYS.map(k => [k, changes[0].config[k]]).filter(([, v]) => v !== undefined));
			withForm(pickAiAgentConfig(JSON.parse(JSON.stringify(saved))), {}, (_f, again) => assert.strictEqual(again.value, '10'));
			type(box, '1');
			assert.strictEqual(changes[1].config.agentConcurrentTasks, 1);
		});
	});

	test('less than 1 becomes 1, and it is said; an empty field takes the default again', () => {
		withForm({}, {}, (form, box, changes) => {
			const said = () => [...form.querySelectorAll<HTMLElement>('.ai-agent-limit-problem')].filter(e => e.style.display !== 'none').map(e => e.textContent);
			type(box, '0');
			assert.deepStrictEqual([changes.at(-1)!.config.agentConcurrentTasks, box.value, said()], [1, '1', ['At least 1. Set to 1.']]);
			type(box, '3.4');
			assert.deepStrictEqual([changes.at(-1)!.config.agentConcurrentTasks, box.value, said()], [3, '3', []]);
			type(box, '');
			assert.deepStrictEqual([changes.at(-1)!.config.agentConcurrentTasks, box.value], [undefined, '2']);
		});
	});

	test('a ticket shows the number of its template until it has its own; read only: it cannot be changed', () => {
		withForm({}, { fallback: { agentConcurrentTasks: 1 } }, (_form, box) => assert.strictEqual(box.value, '1'));
		withForm({ agentConcurrentTasks: 6 }, { fallback: { agentConcurrentTasks: 1 }, readOnly: true }, (_form, box) => {
			assert.strictEqual(box.value, '6');
			assert.ok(box.disabled);
		});
	});

	test('the "i" next to the title explains it', async () => {
		withForm({}, {}, form => {
			const info = form.querySelector<HTMLButtonElement>('button[data-role="ai-agent-concurrent-info"]')!;
			assert.strictEqual(info.getAttribute('aria-label'), 'About concurrent tasks');
			assert.ok(!form.textContent!.includes('A larger goal is split into tasks'), 'not on the panel itself');
			info.click();
			const text = mainWindow.document.querySelector<HTMLElement>('.acc-info-popup')!.textContent!;
			for (const line of ['A larger goal is split into tasks', 'Tasks that change the same files are done one after the other', 'A small goal is one task', 'The limits above count for the whole run', '1 = one after the other', 'answers that many requests at once']) {
				assert.ok(text.includes(line), line);
			}
		});
		// (a popup listens for Escape only after the click that opened it)
		await timeout(0);
		mainWindow.document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
	});
});
