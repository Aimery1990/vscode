/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { COMPONENT_SPECS } from '../../../../customModules/common/componentRegistry.js';
import { checkRunnableCardValue, describeRunnableCardKeys } from '../../../../customModules/common/ticketCardValues.js';
import { AI_AGENT_SETTING_NAMES, aiAgentSettingsFromAi, aiAgentStoredSettingName } from '../../../common/aiAgentCardSettings.js';
import { AI_AGENT_CONFIG_KEYS, AI_AGENT_DEFAULTS, aiAgentValueAfterRun, buildAiAgentTicketValue, cardAiAgentConfig, effectiveAiAgentConfig, pickAiAgentConfig, setAiAgentSettingsOnField } from '../../../common/aiAgentConfig.js';

/* AI-07: "Concurrent tasks" of an AI Agent card (agentConcurrentTasks). */
suite('Agent engine: the setting "Concurrent tasks"', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('any whole number from 1, as large as the user likes; 2 when nothing is set; the ticket wins over the template', () => {
		const run = (template: object, ticket: object = {}) => effectiveAiAgentConfig(pickAiAgentConfig(template), pickAiAgentConfig(ticket)).agentConcurrentTasks;
		const n = (agentConcurrentTasks: unknown) => ({ agentConcurrentTasks });
		assert.deepStrictEqual([run({}), run(n(1)), run(n(6)), run(n(100)), run(n('8')), run(n(2.6)), run(n(6), n(3))], [2, 1, 6, 100, 8, 3, 3]);
		for (const bad of ['two', '', 0, -4, null, true, [4], { v: 4 }, Number.NaN, Number.POSITIVE_INFINITY]) {
			assert.ok(!Object.hasOwn(pickAiAgentConfig(n(bad)), 'agentConcurrentTasks'), String(bad));
			assert.strictEqual(run(n(6), n(bad)), 6, `${String(bad)} on the ticket: the template's`);
		}
	});

	test('it is saved like the other settings: in the value, in a structure, and a run does not change it', () => {
		assert.ok(AI_AGENT_CONFIG_KEYS.includes('agentConcurrentTasks'));
		assert.deepStrictEqual(buildAiAgentTicketValue({ agentGoal: 'x', agentConcurrentTasks: 1 }, undefined), { agentGoal: 'x', agentConcurrentTasks: 1 });
		const start = { agentGoal: 'x', agentConcurrentTasks: 6, stopReason: 'done' };
		assert.strictEqual(aiAgentValueAfterRun(start, pickAiAgentConfig(start), pickAiAgentConfig(start), undefined).agentConcurrentTasks, 6);
		const field: Record<string, unknown> = { id: 'a', type: 'ai_agent', agentConcurrentTasks: 6 };
		setAiAgentSettingsOnField(field, { agentGoal: 'x', agentConcurrentTasks: 1 });
		assert.strictEqual(field.agentConcurrentTasks, 1);
		setAiAgentSettingsOnField(field, { agentGoal: 'x' });
		assert.ok(!Object.hasOwn(field, 'agentConcurrentTasks'));
		// a Freestyle card: its structure wins, a copy in the value counts only where that has none
		assert.strictEqual(cardAiAgentConfig({ agentConcurrentTasks: 1 }, { agentConcurrentTasks: 6 }, true).agentConcurrentTasks, 1);
		assert.strictEqual(cardAiAgentConfig({}, { agentConcurrentTasks: 6 }, true).agentConcurrentTasks, 6);
		assert.strictEqual(cardAiAgentConfig({ agentConcurrentTasks: 1 }, { agentConcurrentTasks: 6 }, false).agentConcurrentTasks, 6);
	});

	test('an AI may set it by a plain name or its stored one', () => {
		for (const name of ['concurrent_tasks', 'Concurrency', 'parallel', 'tasks_at_the_same_time', 'agentConcurrentTasks']) {
			assert.deepStrictEqual([aiAgentSettingsFromAi({ [name]: 6 }), aiAgentSettingsFromAi({ [name]: ' 10 ' })], [{ settings: { agentConcurrentTasks: 6 } }, { settings: { agentConcurrentTasks: 10 } }], name);
		}
		assert.strictEqual(aiAgentStoredSettingName('Concurrent tasks'), 'agentConcurrentTasks');
		for (const bad of [0, -1, 'fast', 'No limit', '', undefined, null]) {
			const r = aiAgentSettingsFromAi({ concurrent_tasks: bad });
			assert.ok(Object.hasOwn(r, 'error') && JSON.stringify(r).includes('\'concurrent_tasks\' must be a whole number, 1 or more'), JSON.stringify(r));
		}
		assert.ok(/\bconcurrent_tasks \(/.test(AI_AGENT_SETTING_NAMES));
	});

	test('the ticket value, the component guide and the template tools know it', () => {
		const value = { agentGoal: 'x', agentConcurrentTasks: 6 };
		assert.strictEqual(checkRunnableCardValue('ai_agent', value, 'Agent'), value);
		assert.throws(() => checkRunnableCardValue('ai_agent', { agentConcurrentTasks: 'two' }, 'Agent'), /'agentConcurrentTasks'/);
		assert.ok(describeRunnableCardKeys('ai_agent').includes('agentConcurrentTasks'));
		const spec = COMPONENT_SPECS.ai_agent;
		const prop = spec.props.find(p => p.name === 'agentConcurrentTasks') as { kind?: string; default?: unknown; ticketValue?: boolean } | undefined;
		assert.deepStrictEqual([prop?.kind, prop?.default, prop?.ticketValue], ['number', AI_AGENT_DEFAULTS.agentConcurrentTasks, true]);
		assert.ok(spec.help.designerConfig.some(row => row.name === 'Concurrent tasks'));
	});
});
