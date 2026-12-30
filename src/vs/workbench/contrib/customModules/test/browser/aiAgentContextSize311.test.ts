/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AI_AGENT_CONFIG_KEYS, IAiAgentConfig, pickAiAgentConfig } from '../../../aiAgent/common/aiAgentConfig.js';
import { DEFAULT_FOLD_AT_TOKENS } from '../../../aiAgent/common/contextLimits.js';
import { renderAiAgentConfigForm } from '../../browser/aiAgentComponentView.js';
import { COMPONENT_SPECS } from '../../common/componentRegistry.js';

/* CI-311: "Context size" in the settings form of an AI Agent card. */
suite('AI Agent settings form: Context size', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	interface IParts { readonly form: HTMLElement; readonly box: HTMLInputElement; readonly tick: HTMLInputElement; readonly saved: () => number | undefined; readonly count: () => number; readonly state: () => [string, boolean, string] }
	function withForm(config: IAiAgentConfig, options: Parameters<typeof renderAiAgentConfigForm>[3], check: (parts: IParts) => void): void {
		const form = mainWindow.document.createElement('div');
		mainWindow.document.body.appendChild(form);
		try {
			const changes: IAiAgentConfig[] = [];
			renderAiAgentConfigForm(form, config, (next, key) => { assert.strictEqual(key, 'agentContextTokens'); changes.push({ ...next }); }, options);
			const box = form.querySelector<HTMLInputElement>('input.ai-agent-context-input')!, tick = form.querySelector<HTMLInputElement>('input.ai-agent-context-default')!;
			const least = box.parentElement!.querySelector<HTMLElement>('.ai-agent-context-least')!;
			check({ form, box, tick, saved: () => changes.at(-1)?.agentContextTokens, count: () => changes.length, state: () => [box.value, tick.checked, least.textContent === 'At least 50,000.' ? '' : least.textContent!] });
		} finally {
			form.remove();
		}
	}
	const type = (box: HTMLInputElement, value: string) => { box.value = value; box.dispatchEvent(new Event('change')); };

	test('an old card: Default, with its number, and one sentence that says what it does; nothing is saved', () => {
		withForm({ agentGoal: 'x' }, {}, ({ form, box, count, state }) => {
			assert.deepStrictEqual([state(), box.placeholder, box.type, box.min, box.max], [['', true, ''], String(DEFAULT_FOLD_AT_TOKENS), 'number', '50000', '']);
			const field = box.closest('.ai-agent-field')!.textContent!;
			assert.ok(field.includes('Default (200,000 tokens)') && field.includes('How much the AI keeps in mind') && !/auto/i.test(field), field);
			assert.ok(!form.querySelector<HTMLElement>('.ai-agent-limit')!.contains(box));
			assert.strictEqual(count(), 0);
		});
	});

	test('a typed number counts and is read again; the tick, an empty box and 0 are Default again', () => {
		withForm({ agentGoal: 'x' }, {}, ({ box, tick, saved, state }) => {
			type(box, '300000');
			assert.deepStrictEqual([saved(), state()], [300_000, ['300000', false, '']]);
			const kept = Object.fromEntries(AI_AGENT_CONFIG_KEYS.map(k => [k, { agentContextTokens: saved() }[k as 'agentContextTokens']]).filter(([, v]) => v !== undefined));
			withForm(pickAiAgentConfig(JSON.parse(JSON.stringify(kept))), {}, again => assert.deepStrictEqual(again.state(), ['300000', false, '']));
			tick.click();
			assert.deepStrictEqual([saved(), state()], [undefined, ['', true, '']]);
			tick.click();
			assert.deepStrictEqual([saved(), state()], [DEFAULT_FOLD_AT_TOKENS, ['200000', false, '']], 'no tick: the number stands there to be changed');
			type(box, '5000000');
			assert.strictEqual(saved(), 5_000_000, 'as large as the user likes');
			type(box, '');
			assert.deepStrictEqual([saved(), state()], [undefined, ['', true, '']]);
			type(box, '0');
			assert.deepStrictEqual([saved(), state()], [0, ['', true, '']]);
		});
	});

	test('too small: raised to 50,000, and it is said; the next good number takes the words away', () => {
		withForm({}, {}, ({ box, tick, saved, state }) => {
			for (const small of ['20000', '1', '-5']) {
				type(box, small);
				assert.deepStrictEqual([saved(), state()], [50_000, ['50000', false, 'Too small. Set to 50,000.']], small);
			}
			type(box, '50000');
			assert.deepStrictEqual([saved(), state()], [50_000, ['50000', false, '']]);
			type(box, '7');
			tick.click();
			assert.deepStrictEqual(state(), ['', true, '']);
		});
	});

	test('a ticket shows the number of its template until it has its own, and may say Default itself; read only: nothing can be changed', () => {
		const fallback = { agentContextTokens: 300_000 };
		withForm({}, { fallback }, ({ box, tick, saved, state }) => {
			assert.deepStrictEqual(state(), ['300000', false, '']);
			tick.click();
			assert.deepStrictEqual([saved(), state()], [0, ['', true, '']]);
			tick.click();
			assert.deepStrictEqual([saved(), state()], [undefined, ['300000', false, '']]);
			type(box, '200000');
			assert.deepStrictEqual([saved(), state()], [200_000, ['200000', false, '']]);
		});
		withForm({ agentContextTokens: 0 }, { fallback, readOnly: true }, ({ box, tick, state }) => assert.deepStrictEqual([state(), box.disabled, tick.disabled], [['', true, ''], true, true]));
	});

	test('the description of the component has it, with the same number', () => {
		const line = COMPONENT_SPECS.ai_agent.help.designerConfig.find(row => row.name === 'Context size');
		assert.ok(line?.desc.includes(`Default: ${DEFAULT_FOLD_AT_TOKENS.toLocaleString('en-US')} tokens`) && line.desc.includes('at least 50,000'), line?.desc);
	});
});
