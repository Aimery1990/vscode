/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IAgentCredential, IAgentCredentialService } from '../../../agentsManager/common/agentsManager.js';
import { AgentCentralProgress } from '../../../centeredChat/common/agentCentralProgress.js';
import { describeAgentCentralToolsForPrompt } from '../../../centeredChat/common/agentCentralTools.js';
import { IToolData, IToolResult, ToolDataSource } from '../../../chat/common/tools/languageModelToolsService.js';
import { AGENT_NOTES_SYSTEM_PROMPT } from '../../common/agentLongRun.js';
import { IAgentLoopProvider } from '../../common/agentLoop.js';
import { AGENT_TOOLS } from '../../common/agentToolRegistry.js';
import { effectiveAiAgentConfig, IAiAgentConfig, pickAiAgentConfig, pickAiAgentRunRecord, buildAiAgentTicketValue } from '../../common/aiAgentConfig.js';
import { formatAiAgentLog, toolsUsedOfTrace } from '../../common/aiAgentOutput.js';
import { allowedToolIds } from '../../common/aiAgentToolGroups.js';
import { canExplore, EXPLORE_GUIDANCE, EXPLORE_TOOL, ExploreRepeatGuard, exploreToolSubset, parseExploreArgs, readExploreReply } from '../../common/exploreTool.js';
import { addModelUsage, defaultTierModels, formatUsageByModel, IModelPickContext, MODEL_TASKS, ModelTaskKind, pickModelForTask, routingNoOpReason, routingStatusLine, tierModelsOf } from '../../common/modelRouting.js';
import { InMemoryStorageService } from '../../../../../platform/storage/common/storage.js';
import { agentRoutingFor, isAutoModelOn, modelForDefaultModelTask, setAutoModelOn } from '../../browser/agentModelRouting.js';
import { runAgentLoop } from '../../browser/agentLoopEngine.js';
import { IAiAgentCardRunInput, runAiAgentCard } from '../../browser/aiAgentCardRunner.js';
import { runExplore } from '../../browser/exploreRunner.js';
import { FakeLlmTransport, IRecordedRequest, ScriptedReply } from './fakeLlmTransport.js';

/*
 * CI-193 (ANYAG-0849): automatic model choice by task. The Fast / Strong defaults of a key come from its own model
 * list; pickModelForTask is the one table; anyagent_explore runs on the Fast model with a read-only subset of the
 * caller's tools; tokens are counted per model; Stop ends the helper; with the switch off nothing changes.
 */
suite('CI-193 model routing', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	// ---------------------------------------------------------------------------------------------------------
	// tier defaults
	// ---------------------------------------------------------------------------------------------------------

	const ALIYUN = ['qwen3.8-max', 'qwen3.7-flash', 'qwen3.5-flash', 'qwen-flash', 'qwen-turbo', 'qwen3.7-plus', 'qwen3-coder-plus', 'qwen-vl-max', 'qwen3-tts-flash', 'text-embedding-v4', 'glm-4.6-flash', 'deepseek-v3.2', 'kimi-k2'];

	test('tier defaults come from the key\'s own model list', () => {
		assert.deepStrictEqual(defaultTierModels(ALIYUN), { strong: 'qwen3.8-max', fast: 'qwen3.7-flash' });
		// the Default Model of the key is the strong one; the fast one is of the same family
		assert.deepStrictEqual(defaultTierModels(ALIYUN, 'qwen3.7-plus'), { strong: 'qwen3.7-plus', fast: 'qwen3.7-flash' });
		assert.deepStrictEqual(defaultTierModels(ALIYUN, 'deepseek-v3.2'), { strong: 'deepseek-v3.2', fast: 'glm-4.6-flash' }, 'no cheap model of the same family: the newest one of another family');
		// a Default Model that is not in this key's list is not used
		assert.strictEqual(defaultTierModels(ALIYUN, 'gpt-5.5').strong, 'qwen3.8-max');
		assert.deepStrictEqual(defaultTierModels(['claude-opus-4-5-20251101', 'claude-sonnet-4-5-20250929', 'claude-haiku-4-5-20251001', 'claude-3-5-haiku-20241022', 'claude-3-haiku-20240307']), { strong: 'claude-opus-4-5-20251101', fast: 'claude-haiku-4-5-20251001' });
		assert.deepStrictEqual(defaultTierModels(['gpt-5.5', 'gpt-5.5-pro', 'gpt-5-mini', 'gpt-4.1-mini', 'gpt-4o-mini', 'gpt-5-nano', 'o4-mini', 'gpt-4o-mini-tts', 'text-embedding-3-small'], 'gpt-5.5'), { strong: 'gpt-5.5', fast: 'gpt-5-mini' });
		assert.deepStrictEqual(defaultTierModels(['gemini-3-pro-preview', 'gemini-2.5-pro', 'gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-3-flash-preview', 'gemini-2.5-flash-image']), { strong: 'gemini-2.5-pro', fast: 'gemini-2.5-flash' }, 'stable before preview; flash before flash-lite; never an image model');
		// nothing to choose
		assert.deepStrictEqual(defaultTierModels(['llama3']), { strong: 'llama3' });
		assert.deepStrictEqual(defaultTierModels([]), {});
		assert.deepStrictEqual(defaultTierModels(['big-model', 'other-model']), { strong: 'big-model' }, 'no cheaper model: no fast tier');
		for (const list of [ALIYUN, ['a', 'b-mini'], ['x-flash']]) {
			const t = defaultTierModels(list);
			assert.ok((!t.fast || list.includes(t.fast)) && (!t.strong || list.includes(t.strong)), 'never a model that is not in the list');
		}
	});

	test('the user\'s own Fast / Strong model of a key wins over the default', () => {
		const t = tierModelsOf({ cachedModels: ALIYUN, fastModel: 'qwen-turbo' });
		assert.strictEqual(t.fast, 'qwen-turbo');
		assert.strictEqual(t.fastIsDefault, false);
		assert.strictEqual(t.strong, 'qwen3.8-max');
		assert.strictEqual(t.strongIsDefault, true);
		assert.strictEqual(t.defaults.fast, 'qwen3.7-flash');
	});

	// ---------------------------------------------------------------------------------------------------------
	// pickModelForTask
	// ---------------------------------------------------------------------------------------------------------

	test('pickModelForTask: the table of every task kind', () => {
		const ctx: IModelPickContext = { auto: true, selectedModel: 'qwen3.8-max', tiers: { fast: 'qwen3.7-flash', strong: 'qwen3.8-max' }, models: ALIYUN };
		const expected: Record<ModelTaskKind, string> = {
			'agent.main': 'qwen3.8-max',
			'workflow.build': 'qwen3.8-max',
			'agent.explore': 'qwen3.7-flash',
			'agent.notes': 'qwen3.7-flash',
			'agent.check': 'qwen3.7-flash',
			'agent.permissionHint': 'qwen3.7-flash',
			'agent.requestWords': 'qwen3.7-flash',
			'prompt.tableCopy': 'qwen3.7-flash',
			'chat.compaction': 'qwen3.7-flash',
			'memory.cleanup': 'qwen3.7-flash',
			'ticket.summary': 'qwen3.7-flash',
			'quicknote.title': 'qwen3.7-flash',
			'quicknote.polish': 'qwen3.7-flash',
			'prompt.card': 'qwen3.8-max',
			'connection.test': 'qwen3.8-max',
			'voice': 'qwen3.8-max'
		};
		assert.deepStrictEqual(Object.keys(expected).sort(), Object.keys(MODEL_TASKS).sort(), 'every task kind is in the table');
		for (const kind of Object.keys(MODEL_TASKS) as ModelTaskKind[]) {
			const pick = pickModelForTask(kind, ctx);
			assert.strictEqual(pick.model, expected[kind], kind);
			assert.strictEqual(pick.routed, expected[kind] !== 'qwen3.8-max', kind);
			assert.ok(pick.why.length > 10);
			// off: everything uses the one selected model
			assert.deepStrictEqual([pickModelForTask(kind, { ...ctx, auto: false }).model, pickModelForTask(kind, { ...ctx, auto: false }).routed], ['qwen3.8-max', false], `${kind} off`);
		}
		// the card's own model does the strong work even when the key's Strong model is another one
		assert.strictEqual(pickModelForTask('agent.main', { ...ctx, selectedModel: 'qwen3.7-plus' }).model, 'qwen3.7-plus');
		assert.strictEqual(pickModelForTask('agent.explore', { ...ctx, selectedModel: 'qwen3.7-plus' }).model, 'qwen3.7-flash');
		// nothing selected: the key's Strong model
		assert.strictEqual(pickModelForTask('agent.main', { ...ctx, selectedModel: '' }).model, 'qwen3.8-max');
	});

	test('routing does nothing, and says why, when there is nothing cheaper to route to', () => {
		const base: IModelPickContext = { auto: true, selectedModel: 'qwen3.8-max', tiers: { fast: 'qwen3.7-flash', strong: 'qwen3.8-max' }, models: ALIYUN };
		assert.strictEqual(routingNoOpReason(base), undefined);
		assert.match(routingStatusLine(base), /^Main work: qwen3\.8-max \(the strongest one used\)\. Simple helper work: qwen3\.7-flash\./);
		assert.match(routingNoOpReason({ ...base, auto: false })!, /is off: every task uses qwen3\.8-max/);
		assert.match(routingNoOpReason({ ...base, models: ['only-one'], tiers: { strong: 'only-one' }, selectedModel: 'only-one' })!, /only one model/);
		assert.match(routingNoOpReason({ ...base, tiers: { strong: 'qwen3.8-max' } })!, /no cheaper model/);
		assert.match(routingNoOpReason({ ...base, selectedModel: 'qwen3.7-flash' })!, /already the Fast model/);
		assert.match(routingNoOpReason({ ...base, selectedModel: 'qwen-turbo' })!, /already the smallest kind of this key/);
		for (const ctx of [{ ...base, selectedModel: 'qwen3.7-flash' }, { ...base, selectedModel: 'qwen-turbo' }, { ...base, tiers: {} }]) {
			const pick = pickModelForTask('agent.explore', ctx);
			assert.deepStrictEqual([pick.model, pick.routed], [ctx.selectedModel, false]);
		}
	});

	// ---------------------------------------------------------------------------------------------------------
	// explore: permissions subset, reply, never twice
	// ---------------------------------------------------------------------------------------------------------

	test('explore: the helper gets only the read-only tools its caller has', () => {
		const full = ['anyagent_list_files', 'anyagent_read_file', 'anyagent_search_files', 'anyagent_write_file', 'anyagent_edit_file', 'anyagent_delete_file', 'anyagent_run_command', 'anyagent_update_ticket', EXPLORE_TOOL];
		assert.deepStrictEqual(exploreToolSubset(full), ['anyagent_list_files', 'anyagent_read_file', 'anyagent_search_files']);
		// the project-map tools only when the caller has them (looked up by name)
		assert.deepStrictEqual(exploreToolSubset([...full, 'anyagent_find_symbol', 'anyagent_save_project_note']), ['anyagent_list_files', 'anyagent_read_file', 'anyagent_search_files', 'anyagent_find_symbol']);
		assert.deepStrictEqual(exploreToolSubset(['anyagent_update_ticket', 'anyagent_run_command']), []);
		assert.strictEqual(canExplore(full), true);
		assert.strictEqual(canExplore(['anyagent_run_command', EXPLORE_TOOL]), false, 'a caller that cannot read files has no helper');
		assert.strictEqual(canExplore(['anyagent_read_file']), false);
		// one tool list: the card gets it with "Read files", Agent Central from the same registry
		assert.ok([...allowedToolIds(['files.read'])].includes(EXPLORE_TOOL));
		assert.ok(![...allowedToolIds(['tickets.read', 'commands.run'])].includes(EXPLORE_TOOL));
		assert.deepStrictEqual(AGENT_TOOLS.find(t => t.id === EXPLORE_TOOL)?.permissions, ['files.read']);
		assert.ok(!describeAgentCentralToolsForPrompt().includes(EXPLORE_TOOL), 'Agent Central names it only in its own block, when it is given');
	});

	test('explore: arguments, reply and the "never ask twice" guard', () => {
		assert.deepStrictEqual(parseExploreArgs({ question: ' Where is X? ', folders: 'src', max_steps: 99 }), { question: 'Where is X?', folders: ['src'], paths: [], maxSteps: 20 });
		assert.match(String(parseExploreArgs({})), /needs a question/);
		assert.deepStrictEqual(readExploreReply('Answer: in a.ts\nEvidence:\n- a.ts:3: x\nCONFIDENCE: sure'), { answer: 'Answer: in a.ts\nEvidence:\n- a.ts:3: x', confident: true });
		assert.strictEqual(readExploreReply('Answer: maybe b.ts\nCONFIDENCE: not sure').confident, false);
		assert.strictEqual(readExploreReply('I looked around.').confident, false, 'no confidence line: not sure');
		assert.strictEqual(readExploreReply('').confident, false);
		const guard = new ExploreRepeatGuard();
		assert.strictEqual(guard.check('Where is X?'), undefined);
		guard.record('Where is X?', false);
		assert.match(guard.check('where is x')!, /Not run again/);
		guard.record('Where is Y?', true);
		assert.strictEqual(guard.check('Where is Y?'), undefined);
	});

	const KEY = 'sk-test-secret-key-193-abcdef';
	const FAST = 'fake-flash';
	const STRONG = 'fake-max';
	const fastProvider: IAgentLoopProvider = { providerId: 'custom-openai', model: FAST, apiKey: KEY, baseUrl: 'http://127.0.0.1:1/v1' };
	const readTool = { name: 'anyagent_read_file', description: 'read', inputSchema: { type: 'object', properties: { path: { type: 'string' } } } };
	const modelOf = (r: IRecordedRequest) => String(r.body.model);
	const systemOf = (r: IRecordedRequest) => String((r.body.messages as { content: string }[])[0].content);
	const isHelper = (r: IRecordedRequest) => systemOf(r).startsWith('You look things up in files');

	test('explore runner: a write tool or a nested helper is never run; the result carries the usage of the Fast model', async () => {
		const transport = new FakeLlmTransport([
			{ tools: [{ name: 'anyagent_write_file', args: { path: 'a.ts', content: 'x' }, id: 'w1' }, { name: EXPLORE_TOOL, args: { question: 'again?' }, id: 'e1' }, { name: 'anyagent_read_file', args: { path: 'a.ts' }, id: 'r1' }], usage: { input: 100, output: 10 } },
			{ text: 'Answer: it is in a.ts\nEvidence:\n- a.ts:1: x\nCONFIDENCE: sure', usage: { input: 150, output: 20, cached: 50 } }
		]);
		const invoked: string[] = [];
		const run = await runExplore({
			transport, provider: fastProvider, tools: [readTool], allowedFolders: ['/proj'], guard: new ExploreRepeatGuard(),
			invoke: async call => { invoked.push(call.name); return { text: '1: x' }; }
		}, { question: 'Where is it?' }, CancellationToken.None);
		assert.deepStrictEqual(invoked, ['anyagent_read_file'], 'only the read tool reached the caller');
		assert.ok(transport.requests.every(r => modelOf(r) === FAST));
		assert.deepStrictEqual((transport.requests[0].body.tools as { function: { name: string } }[]).map(t => t.function.name), ['anyagent_read_file']);
		const result = JSON.parse(run.outcome.text);
		assert.deepStrictEqual([result.success, result.confident, result.model, result.steps], [true, true, FAST, 2]);
		assert.match(result.answer, /a\.ts:1/);
		assert.deepStrictEqual(run.outcome.subUsage, { [FAST]: { input: 250, output: 30, cached: 50 } });
		assert.strictEqual(run.outcome.subSteps, 2);
		assert.deepStrictEqual(run.steps.map(s => [s.step, s.kind, s.tool ?? '', s.model]), [[1, 'tool', 'anyagent_write_file', FAST], [1, 'tool', EXPLORE_TOOL, FAST], [1, 'tool', 'anyagent_read_file', FAST], [2, 'text', '', FAST]]);
		assert.ok(!run.outcome.text.includes(KEY));
	});

	test('explore runner: a failed or unsure helper is not asked the same question again; the run\'s step budget bounds it', async () => {
		const guard = new ExploreRepeatGuard();
		const host = (transport: FakeLlmTransport) => ({ transport, provider: fastProvider, tools: [readTool], allowedFolders: ['/proj'], guard, invoke: async () => ({ text: 'x' }) });
		const failing = new FakeLlmTransport([{ status: 500, error: `boom ${KEY}` }]);
		const failed = await runExplore(host(failing), { question: 'Q1' }, CancellationToken.None);
		assert.strictEqual(failed.outcome.isError, true);
		assert.match(JSON.parse(failed.outcome.text).error, /^The helper failed\.\n\nOriginal error: /);
		assert.ok(!failed.outcome.text.includes(KEY), 'the key is never in the result');
		assert.match(JSON.parse(failed.outcome.text).advice, /Look it up yourself/);
		const again = new FakeLlmTransport([{ text: 'never' }]);
		const refused = await runExplore(host(again), { question: 'q1' }, CancellationToken.None);
		assert.match(refused.outcome.text, /Not run again/);
		assert.strictEqual(again.requests.length, 0, 'no model call for a question that already failed');
		const unsure = await runExplore(host(new FakeLlmTransport([{ text: 'Answer: maybe\nCONFIDENCE: not sure' }])), { question: 'Q2' }, CancellationToken.None);
		assert.strictEqual(JSON.parse(unsure.outcome.text).confident, false);
		assert.match(JSON.parse(unsure.outcome.text).note, /do not call anyagent_explore again/);
		assert.match((await runExplore(host(again), { question: 'Q2' }, CancellationToken.None)).outcome.text, /Not run again/);
		// the caller's remaining steps bound the helper
		const looping = new FakeLlmTransport(() => ({ tools: [{ name: 'anyagent_read_file', args: { path: 'a' } }], usage: { input: 10, output: 1 } }));
		const bounded = await runExplore(host(looping), { question: 'Q3', max_steps: 15 }, CancellationToken.None, { stepsLeft: 2 });
		assert.strictEqual(looping.requests.length, 2);
		assert.strictEqual(bounded.outcome.subSteps, 2);
		assert.match((await runExplore(host(looping), { question: 'Q4' }, CancellationToken.None, { stepsLeft: 0 })).outcome.text, /No steps are left/);
	});

	// ---------------------------------------------------------------------------------------------------------
	// engine: usage per model, parallel calls, limits of the whole run
	// ---------------------------------------------------------------------------------------------------------

	test('engine: sub-task tokens and steps count toward the run; parallel tools run together (bounded), results in call order', async () => {
		const main: IAgentLoopProvider = { ...fastProvider, model: STRONG };
		const exploreTool = { name: EXPLORE_TOOL, description: 'd', inputSchema: { type: 'object', properties: { question: { type: 'string' } } } };
		const transport = new FakeLlmTransport([
			{ tools: ['a', 'b', 'c', 'd'].map(q => ({ name: EXPLORE_TOOL, args: { question: q }, id: `e_${q}` })), usage: { input: 1000, output: 20 } },
			{ text: 'done', usage: { input: 1200, output: 30 } }
		]);
		let running = 0;
		let most = 0;
		const requests: Record<string, number> = {};
		const result = await runAgentLoop(transport, { provider: main, systemPrompt: 'S', userMessage: 'G', tools: [exploreTool], effort: 'default', maxSteps: 30, parallelTools: [EXPLORE_TOOL], maxParallel: 3 }, {
			onEvent: e => { if (e.kind === 'usage') { requests[e.model!] = (requests[e.model!] ?? 0) + (e.calls ?? 1); } },
			invokeTool: async call => {
				running++;
				most = Math.max(most, running);
				await new Promise(r => setTimeout(r, call.args.question === 'a' ? 30 : 5));
				running--;
				return { text: `answer ${call.args.question}`, subUsage: { [FAST]: { input: 100, output: 5 } }, subSteps: 2 };
			}
		}, CancellationToken.None);
		assert.strictEqual(most, 3, 'at most 3 at the same time');
		assert.deepStrictEqual((transport.requests[1].body.messages as { role: string; content: string }[]).filter(m => m.role === 'tool').map(m => m.content), ['answer a', 'answer b', 'answer c', 'answer d']);
		assert.deepStrictEqual(result.usageByModel, { [STRONG]: { input: 2200, output: 50 }, [FAST]: { input: 400, output: 20 } });
		assert.deepStrictEqual([result.usage.input, result.usage.output], [2600, 70], 'the total has both models');
		assert.strictEqual(result.subSteps, 8);
		assert.deepStrictEqual(requests, { [STRONG]: 2, [FAST]: 8 }, 'every request of the helper counts');
		// the step limit covers the helper's model calls too
		const limited = await runAgentLoop(new FakeLlmTransport(() => ({ tools: [{ name: EXPLORE_TOOL, args: { question: 'x' } }], usage: { input: 10, output: 1 } })), { provider: main, systemPrompt: 'S', userMessage: 'G', tools: [exploreTool], effort: 'default', maxSteps: 6 }, {
			invokeTool: async (_c, _t, budget) => ({ text: `left ${budget?.stepsLeft}`, subSteps: 2 })
		}, CancellationToken.None);
		assert.strictEqual(limited.stopReason, 'max_steps');
		assert.strictEqual(limited.steps + (limited.subSteps ?? 0), 6);
		// the token limit too
		const tokens = await runAgentLoop(new FakeLlmTransport(() => ({ tools: [{ name: EXPLORE_TOOL, args: { question: 'x' } }], usage: { input: 100, output: 1 } })), { provider: main, systemPrompt: 'S', userMessage: 'G', tools: [exploreTool], effort: 'default', maxSteps: 30, maxTotalTokens: 5000 }, {
			invokeTool: async (_c, _t, budget) => { assert.ok((budget?.tokensLeft ?? 0) <= 5000); return { text: 'x', subUsage: { [FAST]: { input: 3000, output: 0 } }, subSteps: 1 }; }
		}, CancellationToken.None);
		assert.strictEqual(tokens.stopReason, 'token_budget');
		assert.strictEqual(tokens.steps, 2);
	});

	test('engine: the notes of a long run are written by systemProvider (the Fast model); without it by the run\'s model', async () => {
		const main: IAgentLoopProvider = { ...fastProvider, model: STRONG };
		const script = (r: IRecordedRequest, i: number): ScriptedReply => systemOf(r) === AGENT_NOTES_SYSTEM_PROMPT ? { text: 'NOTES', usage: { input: 500, output: 50 } } : i < 9 ? { tools: [{ name: 'anyagent_read_file', args: { path: `f${i}` }, id: `c${i}` }], usage: { input: 1000, output: 10 } } : { text: 'final', usage: { input: 10, output: 1 } };
		const long = (n: number) => `file ${n}\n${'x'.repeat(3000)}`;
		for (const routed of [true, false]) {
			const transport = new FakeLlmTransport(script);
			let n = 0;
			const result = await runAgentLoop(transport, { provider: main, systemPrompt: 'S', userMessage: 'G', tools: [readTool], effort: 'default', maxSteps: 30, longRun: { foldAtChars: 12000 }, ...(routed ? { systemProvider: fastProvider } : {}) }, { invokeTool: async () => ({ text: long(n++) }) }, CancellationToken.None);
			const notes = transport.requests.filter(r => systemOf(r) === AGENT_NOTES_SYSTEM_PROMPT);
			assert.ok(notes.length >= 1);
			assert.ok(notes.every(r => modelOf(r) === (routed ? FAST : STRONG)), `notes on ${routed ? 'the Fast model' : 'the selected model'}`);
			assert.ok(transport.requests.filter(r => systemOf(r) !== AGENT_NOTES_SYSTEM_PROMPT).every(r => modelOf(r) === STRONG));
			assert.strictEqual(!!result.usageByModel?.[FAST], routed);
			assert.strictEqual(result.usageByModel?.[FAST]?.input ?? 0, routed ? 500 * notes.length : 0);
		}
	});

	// ---------------------------------------------------------------------------------------------------------
	// card
	// ---------------------------------------------------------------------------------------------------------

	const creds: IAgentCredential[] = [{ id: 'c-fake', name: 'Scripted', providerId: 'custom-openai', customUrl: 'http://127.0.0.1:9/v1', createdAt: 0, cachedModels: [STRONG, FAST, 'fake-embedding'] }];
	const credentialsOf = (list: IAgentCredential[]) => ({
		getCredentials: async () => list,
		getDefaultModel: () => ({ providerId: 'custom-openai', modelId: STRONG, credentialId: 'c-fake' }),
		getApiKey: async () => KEY
	} as unknown as IAgentCredentialService);
	const toolData = (id: string): IToolData => ({ id, displayName: id, modelDescription: `desc ${id}`, source: ToolDataSource.Internal, inputSchema: { type: 'object', properties: {} } });
	const CODING = ['anyagent_list_files', 'anyagent_read_file', 'anyagent_search_files', 'anyagent_write_file', 'anyagent_edit_file'];

	async function runCard(config: IAiAgentConfig, replies: (r: IRecordedRequest, i: number) => ScriptedReply, over: Partial<IAiAgentCardRunInput> = {}, list = creds) {
		const transport = new FakeLlmTransport(replies);
		const ran: { tool: string; args: Record<string, unknown> }[] = [];
		const record = await runAiAgentCard({
			oneLoop: true,
			credentials: credentialsOf(list),
			transport,
			tools: {
				getTool: id => CODING.includes(id) || id === EXPLORE_TOOL ? toolData(id) : undefined,
				invokeTool: async (): Promise<IToolResult> => ({ content: [{ kind: 'text', value: '{}' }] })
			},
			resolveTicketFolder: async () => '/ws/ANYAG-0001',
			coding: {
				context: { allowedFolders: ['/proj'], permissions: ['files.read', 'files.change'], who: 'This AI Agent', whereToAdd: 'the card' },
				run: async (toolId, args) => { ran.push({ tool: toolId, args }); return { text: toolId === 'anyagent_search_files' ? 'src/retry.ts:12: export const RETRY_DELAY_MS = 250;' : `1: content of ${args.path} ${KEY}`, isError: false }; }
			}
		}, {
			config: effectiveAiAgentConfig({}, { targetCredentialId: 'c-fake', targetModel: STRONG, agentTools: ['files.read', 'files.change'], ...config }),
			cardLabel: 'AI Agent',
			cardKey: `/ws/ANYAG-0001#agent-${Math.random()}`,
			ticket: { id: 'ANYAG-0001', title: 'T', path: '/ANYAG-0001', folder: '/ws/ANYAG-0001' },
			workspace: { folder: '/ws', code: 'ANYAG' },
			goal: 'Find where the retry delay is set.',
			instructions: '',
			contextCards: [],
			chainTicketIds: [],
			agentFramesOnChain: [],
			token: CancellationToken.None,
			...over
		});
		return { record, transport, ran };
	}

	/** The strong model asks the helper, then answers; the helper searches, reads and answers. */
	const routedScript = (r: IRecordedRequest): ScriptedReply => {
		const turns = (r.body.messages as { role: string }[]).filter(m => m.role === 'tool').length;
		if (isHelper(r)) {
			return turns === 0 ? { tools: [{ name: 'anyagent_search_files', args: { query: 'RETRY_DELAY' }, id: 's1' }], usage: { input: 300, output: 10 } }
				: turns === 1 ? { text: 'Reading it.', tools: [{ name: 'anyagent_read_file', args: { path: 'src/retry.ts' }, id: 'r1' }], usage: { input: 400, output: 10, cached: 200 } }
					: { text: 'Answer: RETRY_DELAY_MS is set in src/retry.ts.\nEvidence:\n- src/retry.ts:12: export const RETRY_DELAY_MS = 250;\nCONFIDENCE: sure', usage: { input: 500, output: 40 } };
		}
		return turns === 0 ? { tools: [{ name: EXPLORE_TOOL, args: { question: 'Where is the retry delay set?' }, id: 'e1' }], usage: { input: 2000, output: 30 } }
			: { text: 'The retry delay is RETRY_DELAY_MS in src/retry.ts:12.', usage: { input: 2300, output: 25 } };
	};

	test('card, switch on: the main loop uses the selected model, the helper the Fast model; tokens per model; nested steps', async () => {
		const { record, transport, ran } = await runCard({}, routedScript);
		assert.strictEqual(record.stopReason, 'done', record.error);
		const mainReqs = transport.requests.filter(r => !isHelper(r));
		const helperReqs = transport.requests.filter(isHelper);
		assert.deepStrictEqual([mainReqs.length, helperReqs.length], [2, 3]);
		assert.ok(mainReqs.every(r => modelOf(r) === STRONG));
		assert.ok(helperReqs.every(r => modelOf(r) === FAST));
		// the main model is given the tool and the short guidance; the helper only read tools
		assert.ok((mainReqs[0].body.tools as { function: { name: string } }[]).some(t => t.function.name === EXPLORE_TOOL));
		assert.ok(systemOf(mainReqs[0]).includes(EXPLORE_GUIDANCE));
		assert.deepStrictEqual((helperReqs[0].body.tools as { function: { name: string } }[]).map(t => t.function.name).sort(), ['anyagent_list_files', 'anyagent_read_file', 'anyagent_search_files']);
		assert.ok(systemOf(helperReqs[0]).includes('1. /proj'));
		assert.deepStrictEqual(ran.map(r => r.tool), ['anyagent_search_files', 'anyagent_read_file'], 'the helper\'s calls ran with the card\'s own tools');
		// usage per model, and the total of both
		// UI-188: + 100 / 10 of the plan call (the fake's default plan reply)
		assert.deepStrictEqual(record.usage.byModel, { [STRONG]: { input: 4400, output: 65 }, [FAST]: { input: 1200, output: 60, cached: 200 } });
		assert.deepStrictEqual([record.usage.input, record.usage.output, record.usage.cached], [5600, 125, 200]);
		assert.deepStrictEqual([record.steps, record.toolCalls], [2, 1]);
		// the helper's steps are nested under its call and name the model
		assert.deepStrictEqual(record.trace.map(t => [t.step, t.kind, t.tool ?? '', t.sub ? `${t.sub.model}#${t.sub.step}` : '']), [
			[1, 'tool', EXPLORE_TOOL, ''],
			[1, 'tool', 'anyagent_search_files', `${FAST}#1`],
			[1, 'text', '', `${FAST}#2`],
			[1, 'tool', 'anyagent_read_file', `${FAST}#2`],
			[1, 'text', '', `${FAST}#3`]
		]);
		assert.deepStrictEqual(toolsUsedOfTrace(record.trace), [EXPLORE_TOOL]);
		assert.ok(!JSON.stringify(record).includes(KEY), 'secrets of tool results are masked in the helper\'s steps too');
		const log = formatAiAgentLog(record, 'AI Agent');
		assert.ok(log.includes(`By model: ${STRONG}: input 4,400, output 65 · ${FAST}: input 1,200 (cached 200), output 60`), log.slice(0, 600));
		assert.ok(log.includes(`    Step 1 · Explore helper (${FAST}) step 1 · Used tool: anyagent_search_files`));
		assert.ok(log.includes('      src/retry.ts:12: export const RETRY_DELAY_MS = 250;'), 'Copy all steps has the helper\'s full results');
		// stored with the card and read back
		const back = pickAiAgentRunRecord(JSON.parse(JSON.stringify(buildAiAgentTicketValue(pickAiAgentConfig({}), record))))!;
		assert.deepStrictEqual(back.usage.byModel, record.usage.byModel);
		assert.deepStrictEqual(back.trace[1].sub, { tool: EXPLORE_TOOL, model: FAST, step: 1 });
	});

	test('card, switch off: everything uses the selected model exactly as before (no helper, no guidance)', async () => {
		assert.strictEqual(effectiveAiAgentConfig({}, {}).agentAutoModel, true, 'on by default');
		assert.strictEqual(effectiveAiAgentConfig({ agentAutoModel: false }, {}).agentAutoModel, false);
		assert.strictEqual(effectiveAiAgentConfig({ agentAutoModel: false }, { agentAutoModel: true }).agentAutoModel, true);
		assert.strictEqual(pickAiAgentConfig({ agentAutoModel: 'false' }).agentAutoModel, false);
		const script = (r: IRecordedRequest): ScriptedReply => (r.body.messages as { role: string }[]).some(m => m.role === 'tool') ? { text: 'It is in src/retry.ts.', usage: { input: 900, output: 10 } } : { tools: [{ name: 'anyagent_search_files', args: { query: 'RETRY' }, id: 's1' }], usage: { input: 800, output: 10 } };
		const { record, transport } = await runCard({ agentAutoModel: false }, script);
		assert.strictEqual(record.stopReason, 'done', record.error);
		assert.ok(transport.requests.every(r => modelOf(r) === STRONG));
		assert.ok(!(transport.requests[0].body.tools as { function: { name: string } }[]).some(t => t.function.name === EXPLORE_TOOL));
		assert.ok(!systemOf(transport.requests[0]).includes('LOOKING THINGS UP'));
		assert.ok(!systemOf(transport.requests[0]).includes(EXPLORE_TOOL));
		// UI-188: + 100 / 10 of the plan call
		assert.deepStrictEqual(record.usage.byModel, { [STRONG]: { input: 1800, output: 30 } });
		assert.ok(record.trace.every(t => !t.sub));
		// a model that asks for the helper anyway gets a plain refusal, and no Fast model call is made
		const asks = await runCard({ agentAutoModel: false }, r => (r.body.messages as { role: string }[]).some(m => m.role === 'tool') ? { text: 'ok' } : { tools: [{ name: EXPLORE_TOOL, args: { question: 'x' }, id: 'e1' }] });
		assert.ok(asks.transport.requests.every(r => modelOf(r) === STRONG));
		assert.match(asks.record.trace[0].text ?? '', /not available in this run/);
	});

	test('card: routing is a no-op when the key has one model or the selected model is the Fast one; no helper without "Read files"', async () => {
		const one = await runCard({}, () => ({ text: 'done' }), {}, [{ ...creds[0], cachedModels: [STRONG] }]);
		assert.ok(!(one.transport.requests[0].body.tools as { function: { name: string } }[]).some(t => t.function.name === EXPLORE_TOOL));
		const fastSelected = await runCard({ targetModel: FAST }, () => ({ text: 'done' }));
		assert.ok(fastSelected.transport.requests.every(r => modelOf(r) === FAST));
		assert.ok(!(fastSelected.transport.requests[0].body.tools as { function: { name: string } }[]).some(t => t.function.name === EXPLORE_TOOL));
		const noFiles = await runCard({ agentTools: ['tickets.read'] }, () => ({ text: 'done' }));
		assert.ok(!((noFiles.transport.requests[0].body.tools ?? []) as { function: { name: string } }[]).some(t => t.function.name === EXPLORE_TOOL));
		// the user's own Fast model of the key is the one used
		const own = await runCard({}, routedScript, {}, [{ ...creds[0], cachedModels: [STRONG, FAST, 'other-mini'], fastModel: 'other-mini' }]);
		assert.deepStrictEqual(Object.keys(own.record.usage.byModel ?? {}), [STRONG, 'other-mini']);
		// no model picked on the card: the key's Strong model (here the user's own) while the switch is on; off: as before (the Default Model)
		const strongKey = [{ ...creds[0], cachedModels: [STRONG, FAST, 'other-max'], strongModel: 'other-max' }];
		const noModelOn = await runCard({ targetModel: undefined }, () => ({ text: 'done' }), {}, strongKey);
		assert.deepStrictEqual(noModelOn.transport.requests.map(modelOf), ['other-max']);
		assert.strictEqual(noModelOn.record.model, 'other-max');
		const noModelOff = await runCard({ targetModel: undefined, agentAutoModel: false }, () => ({ text: 'done' }), {}, strongKey);
		assert.deepStrictEqual(noModelOff.transport.requests.map(modelOf), [STRONG]);
		const noModelDefault = await runCard({ targetModel: undefined }, () => ({ text: 'done' }));
		assert.deepStrictEqual(noModelDefault.transport.requests.map(modelOf), [STRONG], 'the Default Model of the key is its Strong model by rule');
		const routing = agentRoutingFor({ providerId: 'custom-openai', model: STRONG, apiKey: KEY }, creds[0], true, undefined);
		assert.deepStrictEqual([routing.active, routing.providerFor('agent.explore').model, routing.providerFor('agent.main').model, routing.providerFor('agent.explore').apiKey], [true, FAST, STRONG, KEY]);
	});

	test('card: Stop while the helper works ends the run (cancelled), with the tokens counted so far', async () => {
		const cts = new CancellationTokenSource();
		const script = (r: IRecordedRequest): ScriptedReply => {
			if (isHelper(r)) {
				const turns = (r.body.messages as { role: string }[]).filter(m => m.role === 'tool').length;
				if (turns === 1) {
					setTimeout(() => cts.cancel(), 10);
					return { text: 'late', delayMs: 5000, usage: { input: 1, output: 1 } };
				}
				return { tools: [{ name: 'anyagent_search_files', args: { query: 'x' }, id: 's1' }], usage: { input: 300, output: 10 } };
			}
			return { tools: [{ name: EXPLORE_TOOL, args: { question: 'Where?' }, id: 'e1' }], usage: { input: 2000, output: 30 } };
		};
		const started = Date.now();
		const { record, transport } = await runCard({}, script, { token: cts.token });
		cts.dispose();
		assert.ok(Date.now() - started < 3000, 'Stop does not wait for the helper\'s model call');
		assert.strictEqual(record.stopReason, 'cancelled');
		assert.strictEqual(transport.requests.filter(r => !isHelper(r)).length, 1, 'the main model is not called again after Stop');
		// UI-188: + 100 / 10 of the plan call
		assert.deepStrictEqual(record.usage.byModel?.[STRONG], { input: 2100, output: 40 });
	});

	test('features on the Default Model (ticket summaries, Quick Notes): the Fast model of its key while the app-wide switch is on', async () => {
		const storage = new InMemoryStorageService();
		const model = { providerId: 'custom-openai', modelId: STRONG, credentialId: 'c-fake' };
		assert.strictEqual(isAutoModelOn(storage), true, 'on by default');
		assert.deepStrictEqual([(await modelForDefaultModelTask('ticket.summary', credentialsOf(creds), storage, model)).model, (await modelForDefaultModelTask('quicknote.title', credentialsOf(creds), storage, model)).routed], [FAST, true]);
		setAutoModelOn(storage, false);
		assert.strictEqual((await modelForDefaultModelTask('ticket.summary', credentialsOf(creds), storage, model)).model, STRONG);
		setAutoModelOn(storage, true);
		// a key that cannot be found (or read): the model as it is
		assert.strictEqual((await modelForDefaultModelTask('ticket.summary', credentialsOf([]), storage, model)).model, STRONG);
		assert.strictEqual((await modelForDefaultModelTask('ticket.summary', { getDefaultModel: () => model } as unknown as IAgentCredentialService, storage, model)).model, STRONG);
		storage.dispose();
	});

	// ---------------------------------------------------------------------------------------------------------
	// usage per model: text, Agent Central's progress
	// ---------------------------------------------------------------------------------------------------------

	test('usage per model: the line, and Agent Central\'s progress keeps it with the answer', () => {
		let table = addModelUsage(undefined, STRONG, { input: 1000, output: 10, cached: 400 });
		table = addModelUsage(table, FAST, { input: 300, output: 5 });
		table = addModelUsage(table, STRONG, { input: 500, output: 5 });
		assert.strictEqual(formatUsageByModel(table), `${STRONG}: input 1,500 (cached 400), output 15 · ${FAST}: input 300, output 5`);
		assert.strictEqual(formatUsageByModel(undefined), '');
		let now = 1000;
		const p = new AgentCentralProgress(40, () => now);
		p.handle({ kind: 'step_start', step: 1 });
		p.handle({ kind: 'usage', step: 1, usage: { input: 1000, output: 10 }, total: { input: 1000, output: 10 }, model: STRONG, byModel: { [STRONG]: { input: 1000, output: 10 } } });
		p.handle({ kind: 'tool_call', step: 1, call: { id: 'e1', name: EXPLORE_TOOL, args: {} } });
		now += 500;
		p.addHelperRow(FAST, 'Reading a file', false, 200);
		p.handle({ kind: 'usage', step: 1, usage: { input: 300, output: 5 }, total: { input: 1300, output: 15 }, model: FAST, byModel: { [STRONG]: { input: 1000, output: 10 }, [FAST]: { input: 300, output: 5 } } });
		p.handle({ kind: 'tool_result', step: 1, call: { id: 'e1', name: EXPLORE_TOOL, args: {} }, outcome: { text: '{}' }, durationMs: 500 });
		p.finish('done');
		assert.strictEqual(p.modelsText(), `By model: ${STRONG}: input 1,000, output 10 · ${FAST}: input 300, output 5`);
		assert.deepStrictEqual(p.rows.map(r => p.rowLabel(r)), ['Model picked 1 tool', 'Looking it up with a helper', `Explore helper (${FAST}): Reading a file`]);
		assert.strictEqual(p.rows[1].state, 'ok');
		const back = AgentCentralProgress.fromRecord(JSON.parse(JSON.stringify(p.toRecord())))!;
		assert.strictEqual(back.modelsText(), p.modelsText());
		assert.strictEqual(back.toWeb().models, p.modelsText());
		assert.strictEqual(new AgentCentralProgress(40).modelsText(), '');
	});
});
