/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IAgentCredential, IAgentCredentialService } from '../../../agentsManager/common/agentsManager.js';
import { IToolData, IToolInvocation, IToolResult, ToolDataSource } from '../../../chat/common/tools/languageModelToolsService.js';
import { effectiveAiAgentConfig, explainAiAgentError, IAiAgentConfig } from '../../common/aiAgentConfig.js';
import { GOAL_NOT_REACHED_TOOL, IAiAgentCardRunInput, runAiAgentCard } from '../../browser/aiAgentCardRunner.js';
import { FakeLlmTransport, ScriptedReply } from './fakeLlmTransport.js';

/*
 * CI-167 (ANYAG-0744): an AI Agent run that did not reach its goal FAILS (not "Done"): (a) the agent says so with
 * report_goal_not_reached; (b) the goal asks to create / change / delete / run something and no such call succeeded.
 * The agent's own answer is kept as the original text below the plain sentence. A card without "Use other workspaces"
 * gets its own workspace filled in.
 */
suite('CI-167 AI Agent goal status', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const creds: IAgentCredential[] = [{ id: 'c-fake', name: 'Scripted', providerId: 'custom-openai', customUrl: 'http://127.0.0.1:9/v1', createdAt: 0, cachedModels: ['fake-model'] }];
	const credentials = {
		getCredentials: async () => creds,
		getDefaultModel: () => ({ providerId: 'custom-openai', modelId: 'fake-model', credentialId: 'c-fake' }),
		getApiKey: async (id: string) => `key-of-${id}`
	} as unknown as IAgentCredentialService;
	const toolIds = ['anyagent_query_workspace_tree', 'anyagent_list_custom_modules', 'anyagent_create_ticket', 'anyagent_list_workspaces'];
	const toolData = (id: string): IToolData => ({ id, displayName: id, modelDescription: `desc ${id}`, source: ToolDataSource.Internal, inputSchema: { type: 'object', properties: id === 'anyagent_create_ticket' ? { workspace_id: {}, ticket_type: {}, title: {} } : { workspace_id: {}, query: {} } } });

	async function run(config: IAiAgentConfig, goal: string, replies: ScriptedReply[], toolText: (inv: IToolInvocation) => string = () => '{"success": true, "ticketId": "SYN-0002"}', over: Partial<IAiAgentCardRunInput> = {}) {
		const transport = new FakeLlmTransport(replies);
		const invoked: IToolInvocation[] = [];
		const record = await runAiAgentCard({
			credentials,
			transport,
			tools: {
				getTool: id => toolIds.includes(id) ? toolData(id) : undefined,
				invokeTool: async (inv): Promise<IToolResult> => { invoked.push(inv); return { content: [{ kind: 'text', value: toolText(inv) }] }; }
			},
			resolveTicketFolder: async () => undefined
		}, {
			config: effectiveAiAgentConfig({}, { targetCredentialId: 'c-fake', targetModel: 'fake-model', ...config }),
			cardLabel: 'Write Spec',
			cardKey: `workflow:run#n#agent-${Math.random()}`,
			workspace: { folder: '/spaces/SYN', code: 'SYN' },
			goal,
			instructions: '',
			contextCards: [],
			chainTicketIds: [],
			agentFramesOnChain: [],
			token: CancellationToken.None,
			...over
		});
		return { record, transport, invoked };
	}

	test('(b) read-only card asked to create a ticket: FAILED with a plain sentence, the answer kept as the original text', async () => {
		const { record, transport } = await run({}, 'Create a requirements spec ticket.', [
			{ tools: [{ name: 'anyagent_list_custom_modules', args: {} }] },
			{ text: 'Unable to create ticket: CREATE_TICKETS tool is not available.' }
		]);
		assert.strictEqual(record.stopReason, 'error');
		assert.strictEqual(record.output, 'Unable to create ticket: CREATE_TICKETS tool is not available.');
		const shown = explainAiAgentError(record.stopReason, record.error);
		assert.match(shown.sentence, /^The AI Agent did not reach its goal: the goal asks it to create a ticket/);
		assert.strictEqual(shown.original, 'Unable to create ticket: CREATE_TICKETS tool is not available.');
		assert.strictEqual(record.goalNotReached, true);
		const sys = (transport.requests[0].body.messages as { content: string }[])[0].content;
		assert.match(sys, /call report_goal_not_reached once with the reason/);
		assert.match(sys, /You run in a workflow node \(no ticket\) of workspace SYN \(workspace_id SYN, folder \/spaces\/SYN\)/);
		assert.match(sys, /You work only in this workspace/);
		assert.ok((transport.requests[0].body.tools as { function: { name: string } }[]).some(t => t.function.name === GOAL_NOT_REACHED_TOOL));
	});

	test('(b) the create call succeeded: Done', async () => {
		const { record, invoked } = await run({ agentTools: ['tickets.read', 'templates.read', 'tickets.create'], agentScope: 'workspace' }, 'Create a requirements spec ticket.', [
			{ tools: [{ name: 'anyagent_create_ticket', args: { ticket_type: 'spec', title: 'Spec' } }] },
			{ text: 'Created SYN-0002.' }
		]);
		assert.strictEqual(record.stopReason, 'done', record.error);
		// the own workspace was filled in
		assert.strictEqual(invoked[0].parameters.workspace_id, 'SYN');
	});

	test('(b) the create call failed: FAILED', async () => {
		const { record } = await run({ agentTools: ['tickets.read', 'templates.read', 'tickets.create'], agentScope: 'workspace' }, 'Create a requirements spec ticket.', [
			{ tools: [{ name: 'anyagent_create_ticket', args: { ticket_type: 'spec', title: 'Spec' } }] },
			{ text: 'Done.' }
		], () => '{"success": false, "error": "no such template"}');
		assert.strictEqual(record.stopReason, 'error');
		assert.match(record.error!, /did not reach its goal/);
	});

	test('(a) the agent reports the goal not reached: FAILED with its reason, also for a read-only goal', async () => {
		const { record } = await run({}, 'Summarize the open tickets.', [
			{ text: 'There are no tickets to read.', tools: [{ name: GOAL_NOT_REACHED_TOOL, args: { reason: 'The workspace has no tickets' } }] }
		]);
		assert.strictEqual(record.stopReason, 'error');
		const shown = explainAiAgentError(record.stopReason, record.error);
		assert.strictEqual(shown.sentence, 'The AI Agent could not reach its goal: The workspace has no tickets.');
		assert.strictEqual(shown.original, 'There are no tickets to read.');
	});

	test('a read-only goal answered normally stays Done', async () => {
		const { record } = await run({}, 'Summarize the open tickets.', [{ text: 'Two tickets are open.' }]);
		assert.strictEqual(record.stopReason, 'done');
		assert.strictEqual(record.error, undefined);
		assert.strictEqual(record.goalNotReached, undefined);
	});

	test('JSON answer format: report_goal_not_reached wins over "no answer was given"', async () => {
		const { record } = await run({ agentAnswerFormat: 'json' }, 'Create a ticket.', [{ tools: [{ name: GOAL_NOT_REACHED_TOOL, args: { reason: 'I may not create tickets.' } }] }]);
		assert.strictEqual(record.stopReason, 'error');
		assert.match(record.error!, /^The AI Agent could not reach its goal: I may not create tickets\./);
	});

	test('own workspace: anyagent_list_workspaces is not given; another workspace is refused', async () => {
		const { record, transport, invoked } = await run({}, 'Summarize the tickets.', [
			{ tools: [{ name: 'anyagent_query_workspace_tree', args: { workspace_id: 'AIMER' } }, { name: 'anyagent_query_workspace_tree', args: {} }] },
			{ text: 'ok' }
		]);
		assert.strictEqual(record.stopReason, 'done');
		assert.ok(!(transport.requests[0].body.tools as { function: { name: string } }[]).some(t => t.function.name === 'anyagent_list_workspaces'));
		assert.deepStrictEqual(invoked.map(i => i.parameters.workspace_id), ['SYN']);
		assert.match(record.trace.find(t => t.kind === 'blocked')!.text!, /works only in its own workspace \(SYN\)/);
	});
});
