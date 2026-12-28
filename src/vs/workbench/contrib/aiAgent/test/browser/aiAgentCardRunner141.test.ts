/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IAgentCredential, IAgentCredentialService } from '../../../agentsManager/common/agentsManager.js';
import { IToolData, IToolInvocation, IToolResult, ToolDataSource } from '../../../chat/common/tools/languageModelToolsService.js';
import { effectiveAiAgentConfig, IAiAgentConfig } from '../../common/aiAgentConfig.js';
import { aiAgentStepDetails, IAiAgentCardDeps, IAiAgentCardRunInput, runAiAgentCard } from '../../browser/aiAgentCardRunner.js';
import { FakeLlmTransport, ScriptedReply } from './fakeLlmTransport.js';

/*
 * CI-141: AI Agent card runs with the four new tool groups (scripted model, fake tools): ticked tools run, unticked are
 * refused; run tools go through the call-chain invoker; "What it changed" comes from successful results only; an answer
 * naming a ticket that does not exist gets a warning; a JSON answer is checked against the schema (submit_final_answer,
 * retries within the step limit, a clear error when it never matches).
 */
suite('CI-141 AI Agent card: new tool groups, changes, answer check, JSON Schema', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const creds: IAgentCredential[] = [{ id: 'c-fake', name: 'Scripted', providerId: 'custom-openai', customUrl: 'http://127.0.0.1:9/v1', createdAt: 0, cachedModels: ['fake-model'] }];
	const credentials = {
		getCredentials: async () => creds,
		getDefaultModel: () => undefined,
		getApiKey: async () => 'k'
	} as unknown as IAgentCredentialService;
	const toolIds = ['anyagent_get_ticket_data', 'anyagent_create_ticket', 'anyagent_update_ticket', 'anyagent_delete_ticket', 'anyagent_generate_custom_module', 'anyagent_run_ticket', 'anyagent_execute_workflow', 'anyagent_create_workspace'];
	const toolData = (id: string): IToolData => ({ id, displayName: id, modelDescription: `desc ${id}`, source: ToolDataSource.Internal, inputSchema: { type: 'object', properties: {} } });
	const folders: Record<string, string> = { 'ANYAG-0001': '/ws/ANYAG-0001', 'ANYAG-0002': '/ws/ANYAG-0001/ANYAG-0002', 'ANYAG-0009': '/ws/ANYAG-0009' };
	const RESULTS: Record<string, (p: Record<string, unknown>) => unknown> = {
		anyagent_create_ticket: p => ({ success: true, ticket_id: 'ANYAG-0011', title: p.title }),
		anyagent_delete_ticket: p => ({ success: true, ticket_id: p.ticket_id, status_set_to: 'Removed', cascaded_child_tickets: [] }),
		anyagent_generate_custom_module: p => ({ status: 'success', action: 'created', module: { id: p.module_id, name: 'Bug' } }),
		anyagent_run_ticket: p => ({ success: true, ticketId: p.ticket_id, title: 'Child' }),
		anyagent_create_workspace: () => ({ status: 'created', workspace: { name: 'New', code: 'NEW', workspace_id: 'NEW-0000', path: '/tmp/New' } })
	};

	async function runCard(config: IAiAgentConfig, replies: ScriptedReply[] | ((n: number) => ScriptedReply), over: Partial<IAiAgentCardDeps> = {}) {
		const transport = new FakeLlmTransport(typeof replies === 'function' ? (_r, n) => replies(n) : replies);
		const invoked: IToolInvocation[] = [];
		const record = await runAiAgentCard({
			oneLoop: true,
			credentials,
			transport,
			tools: {
				getTool: id => toolIds.includes(id) ? toolData(id) : undefined,
				invokeTool: async (inv): Promise<IToolResult> => {
					invoked.push(inv);
					if (inv.parameters.fail) {
						return { content: [{ kind: 'text', value: '{"error":"boom"}' }], toolResultError: 'boom' };
					}
					return { content: [{ kind: 'text', value: JSON.stringify(RESULTS[inv.toolId]?.(inv.parameters) ?? { ok: true }) }] };
				}
			},
			resolveTicketFolder: async ref => folders[ref.split('/').filter(Boolean).pop() ?? ''],
			ticketExists: async id => id.startsWith('ANYAG-') ? !!folders[id] : undefined,
			...over
		}, {
			config: effectiveAiAgentConfig({}, { targetCredentialId: 'c-fake', targetModel: 'fake-model', agentGoal: 'g', ...config }),
			cardLabel: 'AI Agent',
			cardKey: `/ws/ANYAG-0001#agent-${Math.random()}`,
			ticket: { id: 'ANYAG-0001', title: 'Parent', path: '/ANYAG-0001', folder: '/ws/ANYAG-0001' },
			workspace: { folder: '/ws', code: 'ANYAG' },
			goal: 'Do the task.',
			instructions: '',
			contextCards: [],
			chainTicketIds: [],
			agentFramesOnChain: [],
			token: CancellationToken.None
		} satisfies IAiAgentCardRunInput);
		return { record, transport, invoked };
	}
	const toolsOf = (t: FakeLlmTransport, n = 0) => (t.requests[n].body.tools as { function: { name: string } }[] | undefined ?? []).map(x => x.function.name);

	test('ticked groups act without asking; "What it changed" lists the real results; unticked: not given, refused', async () => {
		const script: ScriptedReply[] = [
			{
				tools: [
					{ name: 'anyagent_create_ticket', args: { parent_ticket: 'ANYAG-0001', title: 'New one' } },
					{ name: 'anyagent_delete_ticket', args: { ticket_id: 'ANYAG-0002' } },
					{ name: 'anyagent_generate_custom_module', args: { module_id: 'bug' } },
					{ name: 'anyagent_create_workspace', args: { name: 'New', parent_folder: '/tmp' } },
					{ name: 'anyagent_update_ticket', args: { ticket_id: 'ANYAG-0002', updates: {}, fail: true } }
				]
			},
			{ text: 'Created ANYAG-0011, removed ANYAG-0002.' }
		];
		const all = await runCard({ agentTools: ['tickets.read', 'tickets.create', 'tickets.change', 'tickets.delete', 'templates.create', 'templates.change', 'workspaces.add'] }, script);
		assert.strictEqual(all.record.stopReason, 'done');
		assert.deepStrictEqual(all.invoked.map(i => i.toolId), ['anyagent_create_ticket', 'anyagent_delete_ticket', 'anyagent_generate_custom_module', 'anyagent_create_workspace', 'anyagent_update_ticket']);
		// the template tool gets its own workspace and does not open the designer
		assert.deepStrictEqual([all.invoked[2].parameters.workspace_id, all.invoked[2].parameters.auto_open], ['ANYAG', false]);
		// the failed update is not a change
		assert.deepStrictEqual(all.record.changes!.map(c => `${c.kind} ${c.id}`), ['created ANYAG-0011', 'removed ANYAG-0002', 'template bug', 'workspace NEW-0000']);
		assert.deepStrictEqual(all.record.notices, []);
		assert.match(JSON.stringify(aiAgentStepDetails(all.record).changes), /ANYAG-0011/);
		assert.match(String((all.transport.requests[0].body.messages as { content: string }[])[0].content), /never describe the work in your answer instead of doing it/);

		const none = await runCard({ agentTools: ['tickets.read'] }, script);
		assert.deepStrictEqual(toolsOf(none.transport), ['anyagent_get_ticket_data', 'report_goal_not_reached', 'anyagent_tool_help']);
		assert.deepStrictEqual(none.invoked, []);
		assert.strictEqual(none.record.trace.filter(t => t.kind === 'blocked').length, 5);
		assert.deepStrictEqual(none.record.changes, []);
		// the answer names tickets no tool touched: ANYAG-0011 does not exist -> warning; ANYAG-0002 exists -> none
		assert.deepStrictEqual(none.record.notices, ['Check the answer: the answer names ANYAG-0011, but no tool in this run touched that ticket, and that ticket does not exist.']);
	});

	test('run tools go through the call-chain invoker (recursion / nesting guard); the result is a change', async () => {
		const chained: string[] = [];
		const { record, invoked } = await runCard({ agentTools: ['tickets.read', 'tickets.run'] }, [
			{ tools: [{ name: 'anyagent_run_ticket', args: { ticket_id: 'ANYAG-0002' } }, { name: 'anyagent_run_ticket', args: { ticket_id: 'ANYAG-0001' } }] },
			{ text: 'Ran ANYAG-0002.' }
		], {
			invokeWithCallChain: (toolId, params) => {
				if (toolId !== 'anyagent_run_ticket') {
					return undefined;
				}
				chained.push(String(params.ticket_id));
				return Promise.resolve({ content: [{ kind: 'text', value: JSON.stringify({ success: true, ticketId: params.ticket_id }) }] });
			}
		});
		assert.deepStrictEqual(chained, ['ANYAG-0002']);
		assert.deepStrictEqual(invoked, []);
		assert.match(record.trace.find(t => t.kind === 'blocked')!.text!, /cannot run the ticket it runs in/);
		assert.deepStrictEqual(record.changes!.map(c => `${c.kind} ${c.id} ${c.what}`), ['ran ANYAG-0002 succeeded']);
	});

	test('JSON: submit_final_answer checked against the schema; a wrong answer is sent back; fixed -> output', async () => {
		const schema = '{"type":"object","required":["open"],"properties":{"open":{"type":"integer"}}}';
		const { record, transport } = await runCard({ agentAnswerFormat: 'json', agentAnswerSchema: schema }, [
			{ tools: [{ name: 'submit_final_answer', args: { answer: { open: 'two' } } }] },
			{ tools: [{ name: 'submit_final_answer', args: { answer: { open: 2 } } }] }
		]);
		assert.strictEqual(record.stopReason, 'done');
		assert.deepStrictEqual(record.output, { open: 2 });
		const tool = (transport.requests[0].body.tools as { function: { name: string; parameters: { properties: { answer: unknown } } } }[]).find(t => t.function.name === 'submit_final_answer')!;
		assert.deepStrictEqual(tool.function.parameters.properties.answer, JSON.parse(schema));
		assert.match(JSON.stringify(transport.requests[1].body.messages), /Not accepted: the answer does not match the JSON Schema: answer.open must be integer \(got string\)/);
		assert.strictEqual(transport.requests.length, 2);
	});

	test('JSON: a plain-text answer that does not match is sent back; never matching fails with the schema problem', async () => {
		const schema = '{"type":"object","required":["open"]}';
		const fixed = await runCard({ agentAnswerFormat: 'json', agentAnswerSchema: schema }, [{ text: 'two open' }, { text: '{"open": 2}' }]);
		assert.deepStrictEqual([fixed.record.stopReason, fixed.record.output], ['done', { open: 2 }]);
		assert.match(JSON.stringify(fixed.transport.requests[1].body.messages), /Your answer was not accepted: The answer is not valid JSON/);
		const never = await runCard({ agentAnswerFormat: 'json', agentAnswerSchema: schema, agentMaxSteps: 3 }, () => ({ tools: [{ name: 'submit_final_answer', args: { answer: { closed: 1 } } }] }));
		assert.strictEqual(never.record.stopReason, 'max_steps');
		// CI-191: the plain sentence first, then the original reason
		assert.match(never.record.error!, /\n\nOriginal error: Stopped at step limit: the answer is still not valid \(answer must have "open"\)\.$/);
		assert.strictEqual(never.transport.requests.length, 3);
		const badSchema = await runCard({ agentAnswerFormat: 'json', agentAnswerSchema: '{oops' }, [{ text: '{}' }]);
		assert.match(badSchema.record.error!, /JSON Schema is not valid JSON.*Fix "JSON Schema"/);
		// text format: no submit tool, no check
		const text = await runCard({}, [{ text: 'fine' }]);
		assert.ok(!toolsOf(text.transport).includes('submit_final_answer'));
	});
});
