/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { COMPONENT_SPECS } from '../../../../customModules/common/componentRegistry.js';
import { checkRunnableCardValue, describeRunnableCardKeys } from '../../../../customModules/common/ticketCardValues.js';
import { AI_AGENT_SETTING_NAMES, aiAgentSettingsFromAi, aiAgentStoredSettingName } from '../../../common/aiAgentCardSettings.js';
import { AI_AGENT_CONFIG_KEYS, AI_AGENT_DEFAULTS, AI_AGENT_PARALLEL, AI_AGENT_PARALLEL_LABELS, aiAgentValueAfterRun, aiAgentWorkers, buildAiAgentTicketValue, cardAiAgentConfig, effectiveAiAgentConfig, pickAiAgentConfig, setAiAgentSettingsOnField } from '../../../common/aiAgentConfig.js';

/* AI-07: "Tasks at the same time" of an AI Agent card (agentParallel). */
suite('Agent engine: the setting "Tasks at the same time"', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('one, balanced and fast are 1, 2 and 4 tasks; the labels say so', () => {
		assert.deepStrictEqual(AI_AGENT_PARALLEL.map(p => [p, aiAgentWorkers(p), AI_AGENT_PARALLEL_LABELS[p]]), [
			['one', 1, 'One after the other'], ['balanced', 2, 'Up to 2 (recommended)'], ['fast', 4, 'Up to 4 (faster, uses more of the model server)']
		]);
	});

	test('the ticket wins over the template; nothing set, or something else, is balanced', () => {
		const run = (template: object, ticket: object = {}) => effectiveAiAgentConfig(pickAiAgentConfig(template), pickAiAgentConfig(ticket)).agentParallel;
		assert.strictEqual(AI_AGENT_DEFAULTS.agentParallel, 'balanced');
		assert.deepStrictEqual([run({}), run({ agentParallel: 'fast' }), run({ agentParallel: 'fast' }, { agentParallel: 'one' }), run({ agentParallel: ' ONE ' })], ['balanced', 'fast', 'one', 'one']);
		for (const bad of ['two', '', 4, 0, null, true, ['fast'], { v: 'fast' }]) {
			assert.ok(!Object.hasOwn(pickAiAgentConfig({ agentParallel: bad }), 'agentParallel'), JSON.stringify(bad));
			assert.strictEqual(run({ agentParallel: 'fast' }, { agentParallel: bad }), 'fast', `${JSON.stringify(bad)} on the ticket: the template's`);
		}
	});

	test('it is saved like the other settings: in the value, in a structure, and a run does not change it', () => {
		assert.ok(AI_AGENT_CONFIG_KEYS.includes('agentParallel'));
		assert.deepStrictEqual(buildAiAgentTicketValue({ agentGoal: 'x', agentParallel: 'one' }, undefined), { agentGoal: 'x', agentParallel: 'one' });
		const start = { agentGoal: 'x', agentParallel: 'fast', stopReason: 'done' };
		assert.strictEqual(aiAgentValueAfterRun(start, pickAiAgentConfig(start), pickAiAgentConfig(start), undefined).agentParallel, 'fast');
		const field: Record<string, unknown> = { id: 'a', type: 'ai_agent', agentParallel: 'fast' };
		setAiAgentSettingsOnField(field, { agentGoal: 'x', agentParallel: 'one' });
		assert.strictEqual(field.agentParallel, 'one');
		setAiAgentSettingsOnField(field, { agentGoal: 'x' });
		assert.ok(!Object.hasOwn(field, 'agentParallel'));
		// a Freestyle card: its structure wins, a copy in the value counts only where that has none
		assert.strictEqual(cardAiAgentConfig({ agentParallel: 'one' }, { agentParallel: 'fast' }, true).agentParallel, 'one');
		assert.strictEqual(cardAiAgentConfig({}, { agentParallel: 'fast' }, true).agentParallel, 'fast');
		assert.strictEqual(cardAiAgentConfig({ agentParallel: 'one' }, { agentParallel: 'fast' }, false).agentParallel, 'fast');
	});

	test('an AI may set it by a plain name or its stored one, with one of the three words', () => {
		for (const name of ['parallel', 'tasks_at_the_same_time', 'agentParallel', 'Parallel']) {
			assert.deepStrictEqual(aiAgentSettingsFromAi({ [name]: 'Fast' }), { settings: { agentParallel: 'fast' } }, name);
		}
		assert.strictEqual(aiAgentStoredSettingName('Tasks at the same time'), 'agentParallel');
		for (const bad of ['4', 'balance', undefined, null]) {
			const r = aiAgentSettingsFromAi({ parallel: bad });
			assert.ok(Object.hasOwn(r, 'error') && JSON.stringify(r).includes('\'parallel\' must be one of one, balanced, fast'), JSON.stringify(r));
		}
		// the settings next to it are still checked against their own words
		assert.deepStrictEqual(aiAgentSettingsFromAi({ answer_format: 'JSON', scope: 'workspace' }), { settings: { agentAnswerFormat: 'json', agentScope: 'workspace' } });
		assert.ok(JSON.stringify(aiAgentSettingsFromAi({ answer_format: 'fast' })).includes('must be one of text, json'));
		assert.ok(/\bparallel \(/.test(AI_AGENT_SETTING_NAMES));
	});

	test('the ticket value, the component guide and the template tools know it, with the same words', () => {
		const value = { agentGoal: 'x', agentParallel: 'one' };
		assert.strictEqual(checkRunnableCardValue('ai_agent', value, 'Agent'), value);
		assert.throws(() => checkRunnableCardValue('ai_agent', { agentParallel: 'two' }, 'Agent'), /'agentParallel' must be one of one \| balanced \| fast \(got "two"\)/);
		assert.ok(describeRunnableCardKeys('ai_agent').includes('agentParallel (one | balanced | fast)'));
		const spec = COMPONENT_SPECS.ai_agent;
		const prop = spec.props.find(p => p.name === 'agentParallel') as { enum?: readonly string[]; default?: unknown; ticketValue?: boolean } | undefined;
		assert.deepStrictEqual([prop?.enum, prop?.default, prop?.ticketValue], [AI_AGENT_PARALLEL, AI_AGENT_DEFAULTS.agentParallel, true]);
		assert.ok(spec.help.designerConfig.some(row => row.name === 'Tasks at the same time'));
	});
});
