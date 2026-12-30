/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { COMPONENT_SPECS } from '../../../customModules/common/componentRegistry.js';
import { checkRunnableCardValue, describeRunnableCardKeys } from '../../../customModules/common/ticketCardValues.js';
import { AI_AGENT_SETTING_NAMES, aiAgentSettingsFromAi, aiAgentStoredSettingName } from '../../common/aiAgentCardSettings.js';
import { AI_AGENT_CONFIG_KEYS, AI_AGENT_DEFAULTS, aiAgentValueAfterRun, buildAiAgentTicketValue, effectiveAiAgentConfig, pickAiAgentConfig, setAiAgentSettingsOnField } from '../../common/aiAgentConfig.js';
import { contextSizeOf, DEFAULT_FOLD_AT_TOKENS } from '../../common/contextLimits.js';

/* AI-98: one context size for every model. */
suite('AI-98 context size', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('200k tokens for every model; less only when the server reports less; a name that says small keeps the usual limits', () => {
		const of = (model: string, reported?: number, providerId = 'custom-openai') => { const { tokens, says } = contextSizeOf({ providerId, model }, reported); return [tokens, says]; };
		const DEFAULT = [200_000 / 0.6, 'Context size: 200,000 tokens (Default).'];
		assert.deepStrictEqual([of('qwen4-max'), of('claude-haiku-5-5', undefined, 'anthropic'), of('gpu-llm'), of('gpu-llm', 1_048_576), of('gpu-llm', 400_000)], [DEFAULT, DEFAULT, DEFAULT, DEFAULT, DEFAULT]);
		assert.deepStrictEqual(of('gpu-llm', 32_768), [32_768, 'Context size: inside the 32,768 tokens that the model can read, as its server says.']);
		assert.deepStrictEqual(of('moonshot-v1-8k'), [undefined, 'Context size: small, as the name of the model says.']);
		assert.deepStrictEqual([of('mine-32k', 1_000_000), of('mine-32k', 32_768)[0]], [DEFAULT, 32_768], 'what the server reports counts more than the name');
	});

	test('what the card says counts for every model; only the server can say that the model reads less: then all but the room for the reply', () => {
		const foldsAt = (model: string, picked: number, reported?: number) => { const { tokens, says } = contextSizeOf({ providerId: 'custom-openai', model }, reported, picked); return [Math.round(tokens! * 0.6), says]; };
		assert.deepStrictEqual([foldsAt('qwen4-max', 900_000), foldsAt('moonshot-v1-8k', 60_000), foldsAt('gpu-llm', 200_000, 262_144)], [900_000, 60_000, 200_000].map(n => [n, `Context size: ${n / 1000},000 tokens (set on the card).`]));
		assert.deepStrictEqual(foldsAt('gpu-llm', 250_000, 262_144), [222_822, 'Context size: 222,822 tokens, not the 250,000 set on the card: its server says that the model can read 262,144.']);
		assert.deepStrictEqual(foldsAt('gpu-llm', 0), [200_000, 'Context size: 200,000 tokens (Default).']);
	});

	test('the setting: Default when nothing is set; the ticket wins over the template, with Default too; at least 50,000, as large as the user likes', () => {
		const run = (template: object, ticket: object = {}) => effectiveAiAgentConfig(pickAiAgentConfig(template), pickAiAgentConfig(ticket)).agentContextTokens;
		const n = (agentContextTokens: unknown) => ({ agentContextTokens });
		assert.deepStrictEqual([run({}), run(n(0)), run(n(300_000)), run(n('200000')), run(n(20)), run(n(5_000_000)), run(n(300_000), n(0)), run(n(300_000), n(100_000))], [0, 0, 300_000, 200_000, 50_000, 5_000_000, 0, 100_000]);
		for (const bad of ['Default', '', -4, null, true, [4], Number.NaN]) {
			assert.ok(!Object.hasOwn(pickAiAgentConfig(n(bad)), 'agentContextTokens'), String(bad));
			assert.strictEqual(run(n(300_000), n(bad)), 300_000, `${String(bad)} on the ticket: the template's`);
		}
	});

	test('it is saved like the other settings, and an AI may set it by a plain name', () => {
		assert.ok(AI_AGENT_CONFIG_KEYS.includes('agentContextTokens'));
		assert.deepStrictEqual(buildAiAgentTicketValue({ agentGoal: 'x', agentContextTokens: 300_000 }, undefined), { agentGoal: 'x', agentContextTokens: 300_000 });
		const start = { agentGoal: 'x', agentContextTokens: 300_000, stopReason: 'done' };
		assert.strictEqual(aiAgentValueAfterRun(start, pickAiAgentConfig(start), pickAiAgentConfig(start), undefined).agentContextTokens, 300_000);
		const field: Record<string, unknown> = { id: 'a', type: 'ai_agent', agentContextTokens: 300_000 };
		setAiAgentSettingsOnField(field, { agentGoal: 'x' });
		assert.ok(!Object.hasOwn(field, 'agentContextTokens'));
		for (const [said, stored] of [[300_000, 300_000], ['300k', 300_000], ['1M', 1_000_000], ['200,000', 200_000], ['Default', 0], ['', 0], [0, 0]] as const) {
			assert.deepStrictEqual([aiAgentSettingsFromAi({ context_size: said }), aiAgentSettingsFromAi({ agentContextTokens: said })], [{ settings: { agentContextTokens: stored } }, { settings: { agentContextTokens: stored } }], String(said));
		}
		for (const bad of [20_000, 'large', {}]) {
			assert.ok(JSON.stringify(aiAgentSettingsFromAi({ context_size: bad })).includes(`'context_size' must be \\"Default\\" or a number of tokens, at least 50000`), JSON.stringify(aiAgentSettingsFromAi({ context_size: bad })));
		}
		assert.strictEqual(aiAgentStoredSettingName('Context size'), 'agentContextTokens');
		assert.ok(AI_AGENT_SETTING_NAMES.includes(`context_size ("Default" = ${DEFAULT_FOLD_AT_TOKENS} tokens`));
	});

	test('the ticket value and the component guide know it, with the same numbers', () => {
		const value = { agentGoal: 'x', agentContextTokens: 300_000 };
		assert.strictEqual(checkRunnableCardValue('ai_agent', value, 'Agent'), value);
		assert.throws(() => checkRunnableCardValue('ai_agent', { agentContextTokens: 'large' }, 'Agent'), /'agentContextTokens'/);
		assert.ok(describeRunnableCardKeys('ai_agent').includes('agentContextTokens'));
		const prop = COMPONENT_SPECS.ai_agent.props.find(p => p.name === 'agentContextTokens') as { kind?: string; default?: unknown; ticketValue?: boolean; description?: string } | undefined;
		assert.deepStrictEqual([prop?.kind, prop?.default, prop?.ticketValue], ['number', AI_AGENT_DEFAULTS.agentContextTokens, true]);
		assert.ok(prop?.description?.includes(`Default (${DEFAULT_FOLD_AT_TOKENS},`) && prop.description.includes('at least 50000'), prop?.description);
	});
});
