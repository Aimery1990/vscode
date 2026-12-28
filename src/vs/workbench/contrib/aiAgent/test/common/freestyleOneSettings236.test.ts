/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { aiAgentRunSettingsMismatch, aiAgentRunSettingsOf, aiAgentRunStartLine, aiAgentValueWithoutSettings, cardAiAgentConfig, describeAiAgentRunSettings, effectiveAiAgentConfig, freestyleAiAgentSettings, pickAiAgentConfig, setAiAgentSettingsOnField } from '../../common/aiAgentConfig.js';

/*
 * CI-236 (ANYAG-0995): a Freestyle ticket's AI Agent card has one set of settings, its structure's. The DEMOW-0116 shape:
 * the structure (set in the Component settings dialog) says gpu-llm / high / No limit, while a copy an AI wrote into the
 * card's ticket value on 12-20 says aliyun qwen3.8-max / medium / 7200 s. The panel and the run must both use gpu-llm.
 */
suite('CI-236 Freestyle AI Agent card: one set of settings', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const structure = () => ({
		id: 'ai_agent_2', label: 'Reader phase 2', type: 'ai_agent', disabled: false, outputVariableName: 'ai_agent_2',
		agentGoal: 'Build the Reader card.', agentInstructions: '1. Do not merge.', agentFolders: ['/wt/reader'],
		agentTimeLimitSec: 0, agentMaxSteps: 0, agentMaxTokens: 0,
		targetProvider: 'custom-openai', targetModel: 'gpu-llm', targetCredentialId: 'cred-gpu', agentEffort: 'high', agentAutoModel: true, agentAnswerFormat: 'text',
		agentTools: ['tickets.read', 'files.read', 'files.change'],
		agentToolsGrantedBy: [{ permission: 'files.change', by: 'User', because: 'structure' }]
	});
	const staleValue = () => ({
		agentGoal: 'Build the Reader card.', agentInstructions: '1. Do not merge.',
		targetProvider: 'aliyun', targetModel: 'qwen3.8-max', targetCredentialId: 'cred-aliyun', agentEffort: 'medium',
		agentTools: ['tickets.read', 'files.read', 'files.change'], agentToolsVersion: 2, agentToolsGrantedBy: [{ permission: 'files.change', by: 'AI (anyagent_edit_components)', because: 'value' }],
		agentTimeLimitSec: 7200, agentAnswerFormat: 'text', limitsSetBy: { by: 'AI', because: 'no reason given', at: '2026-12-20T05:36:57.322Z', values: { agentTimeLimitSec: 7200 } },
		agentFolders: ['/wt/reader'], agentUseWorkspaceFolder: false, agentAutoModel: true,
		output: 'partial answer', trace: [{ step: 1, kind: 'text', text: 'hi' }], usage: { input: 1, output: 1, total: 2 }, stopReason: 'timeout', notices: [],
		lastExecuted: '2026-12-23T11:34:23.159Z', steps: 27, toolCalls: 47, durationMs: 7203865, model: 'qwen3.8-max', provider: 'aliyun',
		progress: { version: 1, rounds: 3, text: 'notes', totals: { steps: 1, toolCalls: 1, input: 1, output: 1, cached: 0, durationMs: 1 }, savedAt: 'x' }, round: 3
	});

	test('DEMOW-0116 shape: the structure wins; the run gets gpu-llm, high, no limits', () => {
		const { config } = freestyleAiAgentSettings(pickAiAgentConfig(structure()), pickAiAgentConfig(staleValue()));
		const run = effectiveAiAgentConfig(config, {});
		assert.strictEqual(run.targetProvider, 'custom-openai');
		assert.strictEqual(run.targetModel, 'gpu-llm');
		assert.strictEqual(run.targetCredentialId, 'cred-gpu');
		assert.strictEqual(run.agentEffort, 'high');
		assert.strictEqual(run.agentTimeLimitSec, undefined, 'No limit');
		assert.strictEqual(run.agentMaxSteps, undefined);
		assert.strictEqual(run.agentMaxTokens, undefined);
		// a setting only the value has still applies (nothing the user had is lost)
		assert.strictEqual(run.agentUseWorkspaceFolder, false);
		// the stale limit record of the value is not shown for a limit the structure sets
		assert.strictEqual(config.limitsSetBy, undefined);
		// the ticks come from the structure with its own record of who ticked them
		assert.deepStrictEqual(config.agentToolsGrantedBy?.map(g => g.because), ['structure']);
	});

	test('the panel (cardAiAgentConfig) shows exactly what the run uses', () => {
		const shown = cardAiAgentConfig(pickAiAgentConfig(structure()), pickAiAgentConfig(staleValue()), true);
		const run = effectiveAiAgentConfig(freestyleAiAgentSettings(pickAiAgentConfig(structure()), pickAiAgentConfig(staleValue())).config, {});
		const fromShown = effectiveAiAgentConfig(shown, {});
		assert.deepStrictEqual(fromShown, run);
		assert.strictEqual(shown.targetModel, 'gpu-llm');
		assert.strictEqual(shown.agentTimeLimitSec, 0);
	});

	test('a value-only model (structure has none) is used with its provider and key; a structure model never mixes with the value\'s key', () => {
		const s = pickAiAgentConfig({ agentGoal: 'G' });
		const v = pickAiAgentConfig({ targetProvider: 'aliyun', targetModel: 'qwen3.8-max', targetCredentialId: 'k1', agentEffort: 'low' });
		const { config, fromValue } = freestyleAiAgentSettings(s, v);
		assert.deepStrictEqual([config.targetProvider, config.targetModel, config.targetCredentialId, config.agentEffort], ['aliyun', 'qwen3.8-max', 'k1', 'low']);
		assert.deepStrictEqual(Object.keys(fromValue).sort(), ['agentEffort', 'targetCredentialId', 'targetModel', 'targetProvider']);
		const mixed = freestyleAiAgentSettings(pickAiAgentConfig({ targetModel: 'gpu-llm' }), v).config;
		assert.deepStrictEqual([mixed.targetProvider, mixed.targetModel, mixed.targetCredentialId], [undefined, 'gpu-llm', undefined]);
	});

	test('a template ticket keeps its rule: the ticket value wins over the template default', () => {
		const shown = cardAiAgentConfig(pickAiAgentConfig({ agentGoal: 'T', targetModel: 'm1', agentEffort: 'low' }), pickAiAgentConfig({ targetModel: 'm2', agentEffort: 'high' }), false);
		assert.deepStrictEqual([shown.targetModel, shown.agentEffort, shown.agentGoal], ['m2', 'high', 'T']);
	});

	test('saving: the structure field gets all settings, the value keeps only the run (output, steps, progress)', () => {
		const field: Record<string, unknown> = structure();
		const shown = cardAiAgentConfig(pickAiAgentConfig(field), pickAiAgentConfig(staleValue()), true);
		setAiAgentSettingsOnField(field, { ...shown, agentEffort: 'low', agentGoal: undefined });
		assert.strictEqual(field.agentEffort, 'low');
		assert.strictEqual(Object.prototype.hasOwnProperty.call(field, 'agentGoal'), false, 'an emptied setting is removed');
		assert.strictEqual(field.agentUseWorkspaceFolder, false, 'the value-only setting moved into the structure');
		assert.deepStrictEqual([field.id, field.label, field.type, field.disabled, field.outputVariableName], ['ai_agent_2', 'Reader phase 2', 'ai_agent', false, 'ai_agent_2']);
		const kept = aiAgentValueWithoutSettings(staleValue());
		for (const k of ['targetModel', 'targetProvider', 'targetCredentialId', 'agentEffort', 'agentTimeLimitSec', 'limitsSetBy', 'agentGoal', 'agentTools', 'agentToolsVersion', 'agentUseWorkspaceFolder']) {
			assert.strictEqual(Object.prototype.hasOwnProperty.call(kept, k), false, k);
		}
		for (const k of ['output', 'trace', 'usage', 'stopReason', 'progress', 'round', 'model', 'provider', 'steps']) {
			assert.ok(Object.prototype.hasOwnProperty.call(kept, k), k);
		}
		assert.strictEqual(aiAgentValueWithoutSettings({ output: 1, agentEffort: 'low' }, { agentEffort: 'high' }).agentEffort, 'high');
	});

	test('the safety net: a run whose model, thinking or limits differ from the panel does not start; the error names both', () => {
		const panel = aiAgentRunSettingsOf(effectiveAiAgentConfig(cardAiAgentConfig(pickAiAgentConfig(structure()), pickAiAgentConfig(staleValue()), true), {}));
		// the DEMOW-0116 run before the fix: the value's copy won
		const before = aiAgentRunSettingsOf(effectiveAiAgentConfig(pickAiAgentConfig(structure()), pickAiAgentConfig(staleValue())));
		const error = aiAgentRunSettingsMismatch('Reader phase 2', panel, before);
		assert.strictEqual(error, 'AI Agent \'Reader phase 2\' was not started: it would run with aliyun / qwen3.8-max, thinking Standard, no step limit, 7200 s, no token limit, but its settings show custom-openai / gpu-llm, thinking Deep, no step limit, no time limit, no token limit. Open the card\'s settings, check them and save, then run it again.');
		// the run after the fix uses what the panel shows
		const after = aiAgentRunSettingsOf(effectiveAiAgentConfig(freestyleAiAgentSettings(pickAiAgentConfig(structure()), pickAiAgentConfig(staleValue())).config, {}));
		assert.strictEqual(aiAgentRunSettingsMismatch('Reader phase 2', panel, after), undefined);
		// one setting alone is enough to stop it
		assert.ok(aiAgentRunSettingsMismatch('X', panel, { ...after, effort: 'low' }));
		assert.ok(aiAgentRunSettingsMismatch('X', panel, { ...after, timeLimitSec: 600 }));
		assert.ok(aiAgentRunSettingsMismatch('X', panel, { ...after, credentialId: 'other' }));
		assert.strictEqual(describeAiAgentRunSettings({ effort: 'medium', maxSteps: 40, timeLimitSec: 1200, maxTokens: 300000 }), 'the default model, thinking Standard, 40 steps, 1200 s, 300000 tokens');
	});

	test('the line a card shows when its run starts: provider / model, key, thinking, limits', () => {
		assert.strictEqual(aiAgentRunStartLine({ provider: 'custom-openai', model: 'gpu-llm', keyName: 'GPU server' }, { agentEffort: 'high', agentMaxSteps: undefined, agentTimeLimitSec: undefined, agentMaxTokens: undefined }),
			'This run uses custom-openai / gpu-llm (key GPU server), thinking Deep, limits: no step limit, no time limit, no token limit.');
		assert.strictEqual(aiAgentRunStartLine({ provider: 'aliyun', model: 'qwen3.8-max' }, { agentEffort: 'medium', agentMaxSteps: 40, agentTimeLimitSec: 7200, agentMaxTokens: 300000 }),
			'This run uses aliyun / qwen3.8-max, thinking Standard, limits: 40 steps, 7200 s, 300000 tokens.');
	});
});
