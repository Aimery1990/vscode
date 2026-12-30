/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { timeout } from '../../../../../base/common/async.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IAiAgentConfig } from '../../../aiAgent/common/aiAgentConfig.js';
import { renderAiAgentConfigForm } from '../../browser/aiAgentComponentView.js';

/* CI-313: "Create tickets for other problems under" in the settings form of an AI Agent card. */
suite('AI Agent settings form: tickets for other problems', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	async function withForm(config: IAiAgentConfig, options: Parameters<typeof renderAiAgentConfigForm>[3], check: (box: HTMLSelectElement, saved: (string | undefined)[], form: HTMLElement) => unknown): Promise<void> {
		const form = mainWindow.document.createElement('div');
		mainWindow.document.body.appendChild(form);
		try {
			const saved: (string | undefined)[] = [];
			renderAiAgentConfigForm(form, config, (next, key) => { if (key === 'agentOtherProblems') { saved.push(next.agentOtherProblems); } }, options);
			await check(form.querySelector<HTMLSelectElement>('select.ai-agent-other-problems-select')!, saved, form);
		} finally {
			form.remove();
		}
	}
	const pick = (box: HTMLSelectElement, value: string) => { box.value = value; box.dispatchEvent(new Event('change')); };
	const words = (box: HTMLSelectElement) => [...box.options].map(o => o.textContent);
	const one: IAiAgentConfig = { agentGoal: 'x', agentEffort: 'one' };

	test('an old card: "This ticket", nothing is saved; "Do not create" is saved', () => withForm(one, {}, (box, saved) => {
		assert.deepStrictEqual([box.value, box.disabled, words(box), saved], ['this', false, ['This ticket', 'Do not create'], []]);
		pick(box, 'none');
		assert.deepStrictEqual([box.value, saved], ['none', ['none']]);
	}));

	test('another ticket: chosen in the picker; a closed picker changes nothing; the title is shown', () => {
		let choose: ((ref: string) => void) | undefined, current: string | undefined;
		const ticketChoice = { open: (_: HTMLElement, now: string, picked: (ref: string) => void) => { current = now; choose = picked; }, titleOf: async (ref: string) => ref === 'P-5' ? 'Problems' : undefined };
		return withForm(one, { ticketChoice }, async (box, saved) => {
			pick(box, 'choose');
			assert.deepStrictEqual([box.value, current, saved], ['this', '', []]);
			choose!('P-5');
			assert.deepStrictEqual([box.value, saved], ['P-5', ['P-5']]);
			await timeout(0);
			assert.deepStrictEqual(words(box), ['This ticket', 'P-5 \u00b7 Problems', 'Choose a different ticket...', 'Do not create']);
			pick(box, 'choose');
			assert.deepStrictEqual([box.value, current], ['P-5', 'P-5']);
			pick(box, 'this');
			assert.deepStrictEqual([box.value, saved, words(box).length], ['this', ['P-5', 'this'], 3]);
		});
	});

	test('it works with One AI only: else it is off and says why; the mode turns it on', () => withForm({ agentGoal: 'x' }, {}, (box, _, form) => {
		assert.ok(box.disabled && box.title.includes('One AI (Beta)'), box.title);
		pick(form.querySelector<HTMLSelectElement>('select.ai-agent-effort-select')!, 'one');
		assert.deepStrictEqual([box.disabled, box.title], [false, '']);
	}));

	test('a workflow node says whose ticket it is; the choice of the template is shown', () => withForm(one, { inWorkflowNode: true, fallback: { agentOtherProblems: 'none' } }, box => {
		assert.deepStrictEqual([box.value, box.options[0].textContent], ['none', 'The ticket of this workflow']);
	}));
});
