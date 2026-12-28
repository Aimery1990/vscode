/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IAgentCredential, IAgentCredentialService } from '../../../agentsManager/common/agentsManager.js';
import { IToolData, IToolResult, ToolDataSource } from '../../../chat/common/tools/languageModelToolsService.js';
import { effectiveAiAgentConfig, explainAiAgentError, IAiAgentConfig } from '../../common/aiAgentConfig.js';
import { aiAgentPermissionProblem } from '../../common/aiAgentNeeds.js';
import { defaultTierModels, TIER_DEFAULT_RULES, tierModelsOf } from '../../common/modelRouting.js';
import { GOAL_NOT_REACHED_TOOL, runAiAgentCard } from '../../browser/aiAgentCardRunner.js';
import { FakeLlmTransport, IRecordedRequest, ScriptedReply } from './fakeLlmTransport.js';
import { DEMOW_0116_GOAL, DEMOW_0116_RULES, DEMOW_0116_TOOLS } from './fixtures/demow0116Goal.js';

/*
 * CI-195 (ANYAG-0855):
 * 1. the words of a goal never fail a run: the DEMOW-0116 card (a two-phase goal that describes a "Make ticket..."
 *    menu item) that wrote its design doc and answered is Done; report_goal_not_reached still fails a run;
 * 2. a small Default Model (qwen3.7-flash) is not the key's Strong model: a card with no model runs its main loop on the
 *    key's big model; a model the user picked (card or the key's Strong field) still wins.
 */
suite('CI-195 goal check and Strong default', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const ALIYUN = ['qwen3.8-max', 'qwen3.7-flash', 'qwen3.5-flash', 'qwen-flash', 'qwen-turbo', 'qwen3.7-plus', 'qwen3-coder-plus', 'qwen-vl-max', 'qwen3-tts-flash', 'text-embedding-v4'];
	const DOC = '/proj/docs/design_reader_component.md';
	const ANSWER = 'Phase 1 完成：设计文档已写入 ' + DOC + '。等待您确认后开始第二阶段。';

	function deps(cred: IAgentCredential, defaultModelId: string, transport: FakeLlmTransport, written: string[]) {
		return {
			credentials: {
				getCredentials: async () => [cred],
				getDefaultModel: () => ({ providerId: cred.providerId, modelId: defaultModelId, credentialId: cred.id }),
				getApiKey: async () => 'key-of-test'
			} as unknown as IAgentCredentialService,
			transport,
			tools: {
				getTool: (id: string): IToolData | undefined => ({ id, displayName: id, modelDescription: `desc ${id}`, source: ToolDataSource.Internal, inputSchema: { type: 'object', properties: { path: {}, content: {} } } }),
				invokeTool: async (): Promise<IToolResult> => ({ content: [{ kind: 'text', value: '{"success": true}' }] })
			},
			resolveTicketFolder: async () => undefined,
			coding: {
				context: { allowedFolders: ['/proj'], permissions: ['files.read', 'files.create', 'files.change'], who: 'This AI Agent', whereToAdd: 'the card' },
				run: async (toolId: string, args: Record<string, unknown>) => {
					if (toolId === 'anyagent_write_file') {
						written.push(String(args.path));
						return { text: JSON.stringify({ success: true, path: args.path }), isError: false, file: { path: String(args.path), after: String(args.content) } };
					}
					return { text: '{"success": true, "items": []}', isError: false };
				}
			}
		};
	}

	async function runDemow(replies: ScriptedReply[] | ((r: IRecordedRequest, i: number) => ScriptedReply), config: IAiAgentConfig = {}, cred: IAgentCredential = { id: 'c1', name: 'Aliyun', providerId: 'custom-openai', customUrl: 'http://127.0.0.1:9/v1', createdAt: 0, cachedModels: ALIYUN }, defaultModelId = 'qwen3.8-max') {
		const transport = new FakeLlmTransport(replies);
		const written: string[] = [];
		const record = await runAiAgentCard({ ...deps(cred, defaultModelId, transport, written), oneLoop: true }, {
			config: effectiveAiAgentConfig({}, { agentTools: [...DEMOW_0116_TOOLS], agentFolders: ['/proj'], ...config }),
			cardLabel: 'AI Agent',
			cardKey: `/ws/DEMOW-0116#agent-${Math.random()}`,
			ticket: { id: 'DEMOW-0116', title: 'Reader', path: '/DEMOW-0116', folder: '/ws/DEMOW-0116' },
			workspace: { folder: '/ws', code: 'DEMOW' },
			goal: DEMOW_0116_GOAL,
			instructions: DEMOW_0116_RULES,
			contextCards: [],
			chainTicketIds: [],
			agentFramesOnChain: [],
			token: CancellationToken.None
		});
		return { record, transport, written };
	}

	const writeThenAnswer: ScriptedReply[] = [
		{ tools: [{ name: 'anyagent_list_files', args: { path: '/proj/docs' } }] },
		{ tools: [{ name: 'anyagent_write_file', args: { path: DOC, content: '# Reader 设计\n' } }] },
		{ text: ANSWER }
	];

	test('the DEMOW-0116 goal: phase 1 written and answered (write_file + final answer) is Done, not "goal not reached"', async () => {
		const { record, written } = await runDemow(writeThenAnswer);
		assert.strictEqual(record.stopReason, 'done', record.error);
		assert.strictEqual(record.error, undefined);
		assert.strictEqual(record.goalNotReached, undefined);
		assert.strictEqual(record.output, ANSWER);
		assert.deepStrictEqual(written, [DOC]);
		// the same goal answered without any tool call is Done too: the words of the goal are never checked
		const plain = await runDemow([{ text: ANSWER }]);
		assert.strictEqual(plain.record.stopReason, 'done', plain.record.error);
		// the system prompt says a described feature or a later phase is not its task now
		const sys = String((plain.transport.requests[0].body.messages as { content: string }[])[0].content);
		assert.match(sys, /a feature the goal only describes, or a later phase you must wait with, is not your task now/);
	});

	test('report_goal_not_reached still fails the run (plain sentence, answer kept below)', async () => {
		const { record } = await runDemow([
			{ text: 'I could not read the folder.', tools: [{ name: GOAL_NOT_REACHED_TOOL, args: { reason: 'The folder /proj/src is not allowed' } }] }
		]);
		assert.strictEqual(record.stopReason, 'error');
		assert.strictEqual(record.goalNotReached, true);
		const shown = explainAiAgentError(record.stopReason, record.error);
		assert.strictEqual(shown.sentence, 'The AI Agent could not reach its goal: The folder /proj/src is not allowed.');
		assert.strictEqual(shown.original, 'I could not read the folder.');
	});

	test('the permission warning for this goal is a hint ("may need", "ignore"), never "fails"', () => {
		// as on the card: all its tools ticked: nothing to say
		assert.strictEqual(aiAgentPermissionProblem({ agentGoal: DEMOW_0116_GOAL, agentInstructions: DEMOW_0116_RULES, agentTools: [...DEMOW_0116_TOOLS] }, false), undefined);
		// CI-196: no hint from the words alone; a hint judged by meaning is shown as "may need" with its reason
		assert.strictEqual(aiAgentPermissionProblem({ agentGoal: DEMOW_0116_GOAL, agentInstructions: DEMOW_0116_RULES, agentTools: ['tickets.read', 'files.read', 'files.create', 'files.change', 'commands.run'] }, false), undefined);
		const p = aiAgentPermissionProblem({ agentGoal: DEMOW_0116_GOAL, agentInstructions: DEMOW_0116_RULES, agentTools: ['tickets.read', 'files.read', 'files.create', 'files.change', 'commands.run'] }, false, 'AI Agent', undefined, { needs: [{ permission: 'components.run', because: 'run the component' }], reason: 'Phase 1 runs the component itself.', model: 'qwen3.7-flash' })!;
		assert.ok(p.missing.includes('components.run'), p.missing.join());
		assert.match(p.ui.title, /^This agent may need/);
		assert.match(p.ui.problems[0], /^The goal may need the agent to run components/);
		assert.match(p.ui.steps[0], /If the text only describes it, ignore this hint\.$/);
		assert.match(p.message, /may need .*If the text only describes it, ignore this\./);
		for (const s of [p.message, p.ui.title, ...p.ui.problems, ...p.ui.steps]) {
			assert.doesNotMatch(s, /\bfails?\b/);
		}
	});

	test('Strong default: a flash Default Model is not the Strong model; the key\'s max model is', () => {
		assert.deepStrictEqual(defaultTierModels(ALIYUN, 'qwen3.7-flash'), { strong: 'qwen3.8-max', fast: 'qwen3.7-flash' });
		assert.strictEqual(defaultTierModels(ALIYUN, 'qwen-turbo').strong, 'qwen3.8-max');
		assert.strictEqual(defaultTierModels(['claude-opus-4-5', 'claude-haiku-4-5'], 'claude-haiku-4-5').strong, 'claude-opus-4-5');
		assert.strictEqual(defaultTierModels(['gpt-5.5', 'gpt-5-mini'], 'gpt-5-mini').strong, 'gpt-5.5', 'no strong word: the first model that is not small');
		// a big Default Model is still the Strong model (unchanged)
		assert.strictEqual(defaultTierModels(ALIYUN, 'qwen3.7-plus').strong, 'qwen3.7-plus');
		// only small models: the Default Model as before
		assert.strictEqual(defaultTierModels(['qwen3.7-flash', 'qwen-turbo'], 'qwen3.7-flash').strong, 'qwen3.7-flash');
		// the user's own Strong model of the key wins, even a flash one
		assert.strictEqual(tierModelsOf({ cachedModels: ALIYUN, strongModel: 'qwen3.7-flash' }, 'qwen3.7-flash').strong, 'qwen3.7-flash');
		assert.match(TIER_DEFAULT_RULES[0], /is not a small model \(flash, haiku, mini, turbo, nano, lite, small\)/);
	});

	test('card with no model on a key whose Default Model is flash: the main loop runs on the max model; a picked model wins', async () => {
		const models = (t: FakeLlmTransport) => t.requests.filter(r => !String((r.body.messages as { content: string }[])[0].content).startsWith('You look things up in files')).map(r => String(r.body.model));
		const noModel = await runDemow(writeThenAnswer, {}, undefined, 'qwen3.7-flash');
		assert.strictEqual(noModel.record.stopReason, 'done', noModel.record.error);
		assert.deepStrictEqual([...new Set(models(noModel.transport))], ['qwen3.8-max']);
		assert.strictEqual(noModel.record.model, 'qwen3.8-max', 'the card result names the model that did the main work');
		// picked on the card: that model
		const picked = await runDemow(writeThenAnswer, { targetCredentialId: 'c1', targetProvider: 'custom-openai', targetModel: 'qwen3.7-flash' }, undefined, 'qwen3.7-flash');
		assert.deepStrictEqual([...new Set(models(picked.transport))], ['qwen3.7-flash']);
		// the key's own Strong field: that model
		const own = await runDemow(writeThenAnswer, {}, { id: 'c1', name: 'Aliyun', providerId: 'custom-openai', customUrl: 'http://127.0.0.1:9/v1', createdAt: 0, cachedModels: ALIYUN, strongModel: 'qwen3.7-plus' }, 'qwen3.7-flash');
		assert.deepStrictEqual([...new Set(models(own.transport))], ['qwen3.7-plus']);
	});
});
