/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IAgentCredential, IAgentCredentialService } from '../../../agentsManager/common/agentsManager.js';
import { IToolData, IToolInvocation, IToolResult, ToolDataSource } from '../../../chat/common/tools/languageModelToolsService.js';
import { effectiveAiAgentConfig, IAiAgentConfig } from '../../common/aiAgentConfig.js';
import { IAiAgentCardRunInput, runAiAgentCard } from '../../browser/aiAgentCardRunner.js';
import { aiAgentLiveRuns } from '../../browser/aiAgentLiveRuns.js';
import { resolveAgentModel } from '../../browser/aiAgentModel.js';
import { FakeLlmTransport, ScriptedReply } from './fakeLlmTransport.js';
import { aiAgentReadsMemory } from '../../common/cardWorkspaceMemory.js';
import { buildMemoryPromptBlock } from '../../../centeredChat/common/agentMemory.js';

/*
 * CI-140: one AI Agent card run with a scripted model and fake tools: the model sees only the allowed tools, a call to
 * another tool or outside the change scope is not run (and the step says so), secrets in tool results are masked, the
 * card's credential ID is used, a JSON answer is parsed, the live run is published.
 */
suite('CI-140 AI Agent card run', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const creds: IAgentCredential[] = [
		{ id: 'c-openai', name: 'OpenAI main', providerId: 'openai', createdAt: 0, cachedModels: ['gpt-5.5'] },
		{ id: 'c-fake', name: 'Scripted', providerId: 'custom-openai', customUrl: 'http://127.0.0.1:9/v1', createdAt: 0, cachedModels: ['fake-model'] }
	];
	const credentials = {
		getCredentials: async () => creds,
		getDefaultModel: () => ({ providerId: 'openai', modelId: 'gpt-5.5', credentialId: 'c-openai' }),
		getApiKey: async (id: string) => `key-of-${id}`
	} as unknown as IAgentCredentialService;
	const toolIds = ['anyagent_get_ticket_data', 'anyagent_update_ticket', 'anyagent_delete_ticket', 'anyagent_list_credentials'];
	const toolData = (id: string): IToolData => ({ id, displayName: id, modelDescription: `desc ${id}`, source: ToolDataSource.Internal, inputSchema: { type: 'object', properties: {} } });

	async function runCard(config: IAiAgentConfig, replies: ScriptedReply[], toolText: (inv: IToolInvocation) => string = () => '{"ok": true}', over: Partial<IAiAgentCardRunInput> = {}) {
		const transport = new FakeLlmTransport(replies);
		const invoked: IToolInvocation[] = [];
		const record = await runAiAgentCard({
			oneLoop: true,
			credentials,
			transport,
			tools: {
				getTool: id => toolIds.includes(id) ? toolData(id) : undefined,
				invokeTool: async (inv): Promise<IToolResult> => { invoked.push(inv); return { content: [{ kind: 'text', value: toolText(inv) }] }; }
			},
			resolveTicketFolder: async ref => ({ 'ANYAG-0001': '/ws/ANYAG-0001', 'ANYAG-0002': '/ws/ANYAG-0001/ANYAG-0002', 'ANYAG-0009': '/ws/ANYAG-0009' } as Record<string, string>)[ref]
		}, {
			config: effectiveAiAgentConfig({}, { targetCredentialId: 'c-fake', targetModel: 'fake-model', ...config }),
			cardLabel: 'AI Agent',
			cardKey: `/ws/ANYAG-0001#agent-${Math.random()}`,
			ticket: { id: 'ANYAG-0001', title: 'Parent', path: '/ANYAG-0001', folder: '/ws/ANYAG-0001' },
			workspace: { folder: '/ws', code: 'ANYAG' },
			goal: 'Do the task.',
			instructions: '',
			contextCards: [],
			chainTicketIds: [],
			agentFramesOnChain: [],
			token: CancellationToken.None,
			...over
		});
		return { record, transport, invoked };
	}

	test('only the ticked groups reach the model; the credential ID of the card is used', async () => {
		// CI-171: the default now also creates and runs tickets: a read-only card ticks only the read permissions
		const { record, transport } = await runCard({ agentGoal: 'g', agentTools: ['tickets.read', 'templates.read'] }, [{ text: 'answer' }]);
		assert.strictEqual(record.stopReason, 'done');
		const r0 = transport.requests[0];
		assert.strictEqual(r0.url, 'http://127.0.0.1:9/v1/chat/completions');
		assert.strictEqual(r0.headers['Authorization'], 'Bearer key-of-c-fake');
		assert.deepStrictEqual((r0.body.tools as { function: { name: string } }[]).map(t => t.function.name), ['anyagent_get_ticket_data', 'anyagent_list_credentials', 'report_goal_not_reached', 'anyagent_tool_help']);
		const sys = (r0.body.messages as { content: string }[])[0].content;
		assert.match(sys, /You may only read/);
		assert.match(sys, /Your ticket: ANYAG-0001 "Parent" \(Ticket Path \/ANYAG-0001\)/);
		assert.strictEqual(r0.body.reasoning_effort, undefined, 'fake-model: its levels are not known, nothing is sent');
		assert.strictEqual(record.provider, 'custom-openai');
		assert.strictEqual(record.model, 'fake-model');
	});

	test('CI-197: Read memory ticked (also on an old card without the switch) sends the memory list in its first request; unticked sends none', async () => {
		const block = buildMemoryPromptBlock(true, [{ label: 'Workspace memory', scope: 'workspace', folder: '/ws/.agents/memory', memories: [{ name: 'report-day', description: 'Weekly reports go out on Friday', updated: '' }] }], undefined, { canChange: false });
		// the runtime adds the block only when Read memory is ticked (ticketWorkflowRuntime: aiAgentReadsMemory(config.agentTools))
		const firstSystem = async (cardConfig: IAiAgentConfig) => {
			const resolved = effectiveAiAgentConfig({}, { targetCredentialId: 'c-fake', targetModel: 'fake-model', ...cardConfig });
			const { transport } = await runCard(cardConfig, [{ text: 'answer' }], undefined, { memoryBlock: aiAgentReadsMemory(resolved.agentTools) ? block : undefined });
			return (transport.requests[0].body.messages as { content: string }[])[0].content;
		};
		const unset = await firstSystem({ agentGoal: 'g', agentTools: ['tickets.read'] });
		assert.ok(unset.includes('LONG-TERM MEMORY') && unset.includes('report-day'), 'old list, switch never set -> Read ticked -> memory list sent');
		const off = await firstSystem({ agentGoal: 'g', agentTools: ['tickets.read'], useWorkspaceMemory: false });
		assert.ok(!off.includes('LONG-TERM MEMORY') && !off.includes('report-day'), 'old switch false -> Read not ticked -> no memory list');
		const unticked = await firstSystem({ agentGoal: 'g', agentTools: ['tickets.read'], agentToolsVersion: 2 });
		assert.ok(!unticked.includes('report-day'), 'Read unticked after CI-197 -> no memory list');
	});

	test('a disallowed tool is not run; the step says Not allowed; the model is told', async () => {
		const { record, invoked, transport } = await runCard({ agentGoal: 'g' }, [
			{ tools: [{ name: 'anyagent_delete_ticket', args: { ticket_id: 'ANYAG-0002' } }] },
			{ text: 'I could not delete it.' }
		]);
		assert.strictEqual(record.stopReason, 'done');
		assert.deepStrictEqual(invoked.map(i => i.toolId), []);
		assert.strictEqual(record.trace.find(t => t.kind === 'blocked')?.tool, 'anyagent_delete_ticket');
		assert.match(JSON.stringify(transport.requests[1].body.messages), /Not run: anyagent_delete_ticket is not allowed/);
	});

	test('change tools work when ticked, only inside the change scope (no approval step)', async () => {
		const { record, invoked } = await runCard({ agentGoal: 'g', agentTools: ['tickets.read', 'tickets.change'] }, [
			{ tools: [{ name: 'anyagent_update_ticket', args: { ticket_id: 'ANYAG-0002', updates: { '/Status': 'Done' } } }, { name: 'anyagent_update_ticket', args: { ticket_id: 'ANYAG-0009', updates: { '/Status': 'Done' } } }] },
			{ text: 'Updated the child.' }
		]);
		assert.strictEqual(record.stopReason, 'done');
		assert.deepStrictEqual(invoked.map(i => i.parameters.ticket_id), ['ANYAG-0002']);
		assert.deepStrictEqual(record.trace.filter(t => t.kind === 'tool' || t.kind === 'blocked').map(t => t.kind), ['tool', 'blocked']);
	});

	test('secrets in tool results are masked before the model and the trace see them', async () => {
		const { record, transport } = await runCard({ agentGoal: 'g' }, [
			{ tools: [{ name: 'anyagent_get_ticket_data', args: {} }] },
			{ text: 'ok' }
		], () => JSON.stringify({ note: 'token=sk-proj-ABCDEFGHIJKLMNOPQRSTUVWX', Bearer: 'x' }));
		const sent = JSON.stringify(transport.requests[1].body);
		assert.ok(!sent.includes('sk-proj-ABCDEFGHIJKLMNOPQRSTUVWX'), sent);
		assert.ok(!JSON.stringify(record.trace).includes('sk-proj-ABCDEFGHIJKLMNOPQRSTUVWX'));
	});

	test('limit reached: failed, the partial answer is kept, the error names the limit', async () => {
		const loop: ScriptedReply = { text: 'half done', tools: [{ name: 'anyagent_get_ticket_data', args: {} }] };
		const { record } = await runCard({ agentGoal: 'g', agentMaxSteps: 2 }, [loop, loop, loop]);
		assert.strictEqual(record.stopReason, 'max_steps');
		// CI-191: the partial answer, then "What was done" written from the steps; the sentence first, the raw reason below
		assert.match(String(record.output), /^half done\n\n---\n\nWhat was done \(written by AnyAgent from the steps/);
		assert.match(record.error!, /^The agent used all its steps before it finished\. [^\n]*\n\nOriginal error: Stopped at step limit$/);
	});

	test('JSON answer: parsed into an object; not JSON: the card fails', async () => {
		const ok = await runCard({ agentGoal: 'g', agentAnswerFormat: 'json' }, [{ text: '```json\n{"open": 2}\n```' }]);
		assert.deepStrictEqual(ok.record.output, { open: 2 });
		// CI-141: an answer that is not JSON goes back to the model; still not JSON at the step limit: the card fails
		const bad = await runCard({ agentGoal: 'g', agentAnswerFormat: 'json', agentMaxSteps: 2 }, [{ text: 'two open' }, { text: 'still two' }]);
		assert.strictEqual(bad.record.stopReason, 'max_steps');
		assert.match(bad.record.error!, /answer is still not valid \(The answer is not valid JSON/);
	});

	test('no goal, a missing credential, the same card running, nesting too deep: not started', async () => {
		assert.match((await runCard({ agentGoal: '' }, [], undefined, { goal: '  ' })).record.error!, /no goal/);
		assert.match((await runCard({ agentGoal: 'g', targetCredentialId: 'gone' }, [])).record.error!, /no longer exists/);
		const key = '/ws/ANYAG-0001#busy';
		const slow = runCard({ agentGoal: 'g' }, [{ text: 'slow', delayMs: 200 }], undefined, { cardKey: key });
		await new Promise(r => setTimeout(r, 20));
		assert.ok(aiAgentLiveRuns.isRunning(key));
		const second = await runCard({ agentGoal: 'g' }, [{ text: 'x' }], undefined, { cardKey: key });
		assert.match(second.record.error!, /already running/);
		assert.strictEqual((await slow).record.stopReason, 'done');
		assert.ok(!aiAgentLiveRuns.isRunning(key));
		assert.match((await runCard({ agentGoal: 'g' }, [], undefined, { agentFramesOnChain: ['a', 'b'] })).record.error!, /nest too deep/);
	});

	test('model resolution: credential ID first, then the default model of the provider', async () => {
		const a = await resolveAgentModel(credentials, { credentialId: 'c-fake' });
		assert.deepStrictEqual([a.credential.id, a.provider.model, a.provider.baseUrl], ['c-fake', 'fake-model', 'http://127.0.0.1:9/v1']);
		const b = await resolveAgentModel(credentials, {});
		assert.deepStrictEqual([b.credential.id, b.provider.model, b.provider.baseUrl], ['c-openai', 'gpt-5.5', 'https://api.openai.com/v1']);
		await assert.rejects(resolveAgentModel(credentials, { providerId: 'gemini' }), /No AI credential found for provider 'gemini'/);
	});
});
