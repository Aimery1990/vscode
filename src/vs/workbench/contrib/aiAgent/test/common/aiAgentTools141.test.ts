/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { answerIdWarning, changesFromToolResult, findUntouchedMissingIds, mergeAiAgentChanges, ticketIdsInText } from '../../common/aiAgentChanges.js';
import { aiAgentStartProblem, checkAiAgentToolCall, IAiAgentGuardContext, workflowFolderOf } from '../../common/aiAgentGuard.js';
import { checkJsonSchema, parseJsonSchemaText } from '../../common/jsonSchemaCheck.js';
import { runStepDetailsFromResults } from '../../../workflowsManager/common/ticketRunHistory.js';

/*
 * CI-141: the rules of the four new tool groups (delete tickets, change templates, run tickets and workflows, add
 * workspaces): allow-list, change scope, recursion through the run tools; "What it changed" from tool results; the
 * answer ID check; the JSON Schema check of a JSON answer.
 */
suite('CI-141 AI Agent tools, changes, answer check', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const WS = '/ws';
	const folders: Record<string, string> = {
		'ANYAG-0001': `${WS}/ANYAG-0001`, 'ANYAG-0002': `${WS}/ANYAG-0001/ANYAG-0002`, 'ANYAG-0003': `${WS}/ANYAG-0001/ANYAG-0002/ANYAG-0003`,
		'ANYAG-0009': `${WS}/ANYAG-0009`, 'ANYAG-0010': `${WS}/ANYAG-0010`
	};
	const ctx = (over: Partial<IAiAgentGuardContext> = {}): IAiAgentGuardContext => ({
		permissions: ['tickets.read', 'tickets.delete', 'templates.create', 'templates.change', 'templates.delete', 'tickets.run', 'workspaces.add'], scope: 'children', cardLabel: 'AI Agent',
		ticketId: 'ANYAG-0002', ticketFolder: `${WS}/ANYAG-0001/ANYAG-0002`, workspaceFolder: WS, workspaceCode: 'ANYAG', chainTicketIds: [],
		resolveTicketFolder: async ref => folders[ref.split('/').filter(Boolean).pop() ?? ''],
		...over
	});
	const WL = { user_request: 'x', update_summary: 'x', update_details: 'x', update_conclusion: 'x' };

	test('each new group: works when ticked, refused when not ticked', async () => {
		const calls: [string, string, Record<string, unknown>][] = [
			['tickets.delete', 'anyagent_delete_ticket', { ticket_id: 'ANYAG-0003', worklog_record: WL }],
			['templates.create', 'anyagent_generate_custom_module', { module_id: 'bug', module_name: 'Bug' }],
			['tickets.run', 'anyagent_run_ticket', { ticket_id: 'ANYAG-0003' }],
			['workspaces.add', 'anyagent_create_workspace', { name: 'New', parent_folder: '/tmp' }]
		];
		for (const [group, tool, args] of calls) {
			assert.strictEqual(await checkAiAgentToolCall(ctx(), tool, args), undefined, `${tool} ticked`);
			const refused = await checkAiAgentToolCall(ctx({ permissions: ['tickets.read', 'templates.read'] }), tool, args);
			assert.match(refused!, /is not ticked on the card/, `${group} not ticked`);
		}
	});

	test('delete: inside the change scope only; never its own ticket, a ticket above it or a chain ticket', async () => {
		const del = (id: string) => ({ ticket_id: id, worklog_record: WL });
		assert.match((await checkAiAgentToolCall(ctx(), 'anyagent_delete_ticket', del('ANYAG-0002')))!, /cannot delete the ticket it runs in, a ticket above it/);
		assert.match((await checkAiAgentToolCall(ctx({ scope: 'workspace' }), 'anyagent_delete_ticket', del('ANYAG-0001')))!, /a ticket above it/);
		assert.match((await checkAiAgentToolCall(ctx({ scope: 'workspace', chainTicketIds: ['ANYAG-0009'] }), 'anyagent_delete_ticket', del('ANYAG-0009')))!, /running it/);
		assert.match((await checkAiAgentToolCall(ctx(), 'anyagent_delete_ticket', del('ANYAG-0010')))!, /deleting ANYAG-0010 is outside this AI Agent's change scope \(this ticket and its children\)/);
		assert.strictEqual(await checkAiAgentToolCall(ctx({ scope: 'workspace' }), 'anyagent_delete_ticket', del('ANYAG-0010')), undefined);
		assert.match((await checkAiAgentToolCall(ctx({ scope: 'ticket' }), 'anyagent_delete_ticket', del('ANYAG-0003')))!, /this ticket only/);
	});

	test('run: scope, recursion (own ticket, chain ticket, "with children" of a ticket above), workflows, runs it started', async () => {
		assert.match((await checkAiAgentToolCall(ctx(), 'anyagent_run_ticket', { ticket_id: 'ANYAG-0002' }))!, /cannot run the ticket it runs in.*Call chain: ANYAG-0002 -> ANYAG-0002/);
		assert.match((await checkAiAgentToolCall(ctx({ scope: 'workspace', chainTicketIds: ['ANYAG-0010'] }), 'anyagent_run_ticket', { ticket_id: 'ANYAG-0010' }))!, /Call chain: ANYAG-0010 -> ANYAG-0002 -> ANYAG-0010/);
		assert.match((await checkAiAgentToolCall(ctx({ scope: 'workspace' }), 'anyagent_run_ticket', { ticket_id: 'ANYAG-0001', include_children: true }))!, /with its children would run this AI Agent's own ticket ANYAG-0002 again/);
		assert.strictEqual(await checkAiAgentToolCall(ctx({ scope: 'workspace' }), 'anyagent_run_ticket', { ticket_id: 'ANYAG-0001' }), undefined);
		assert.match((await checkAiAgentToolCall(ctx(), 'anyagent_run_ticket', { ticket_id: 'ANYAG-0009' }))!, /running ANYAG-0009 is outside/);
		// workflows: on the chain / this ticket = recursion; else by folder inside the scope
		assert.strictEqual(workflowFolderOf('file:///ws/ANYAG-0001/ANYAG-0002/WF%201/.agents/workflow_flowchart.json'), '/ws/ANYAG-0001/ANYAG-0002/WF 1');
		assert.match((await checkAiAgentToolCall(ctx({ scope: 'workspace', chainTicketIds: ['ANYAG-0010'] }), 'anyagent_execute_workflow', { workflow_uri: 'file:///ws/ANYAG-0010' }))!, /cannot run the ticket it runs in, or a ticket that is running it/);
		assert.match((await checkAiAgentToolCall(ctx(), 'anyagent_execute_workflow', { workflow_uri: '/ws/ANYAG-0001/ANYAG-0002' }))!, /cannot run the ticket it runs in/);
		assert.strictEqual(await checkAiAgentToolCall(ctx(), 'anyagent_execute_workflow', { workflow_uri: 'file:///ws/ANYAG-0001/ANYAG-0002/ANYAG-0003' }), undefined);
		assert.match((await checkAiAgentToolCall(ctx(), 'anyagent_execute_workflow', { workflow_uri: '/ws/ANYAG-0010' }))!, /running the workflow 'ANYAG-0010' is outside/);
		assert.match((await checkAiAgentToolCall(ctx({ scope: 'workspace' }), 'anyagent_execute_workflow', { workflow_uri: '/elsewhere/WF' }))!, /may only change tickets of its own workspace \(ANYAG\), not '\/elsewhere\/WF'/);
		// continue / stop: only the runs it started itself
		assert.match((await checkAiAgentToolCall(ctx({ scope: 'workspace' }), 'anyagent_stop_workflow', { run_id: 'r1' }))!, /only continue or stop workflow runs it started itself.*'r1'/);
		assert.strictEqual(await checkAiAgentToolCall(ctx({ startedWorkflowRunIds: new Set(['r1']) }), 'anyagent_resume_workflow_step', { run_id: 'r1' }), undefined);
		// nesting: at most 2 AI Agents inside each other; never the same card again
		assert.match(aiAgentStartProblem('k1', new Set(), ['k1'])!, /would start itself again/);
		assert.match(aiAgentStartProblem('/ws/A-0003#ai_agent', new Set(), ['/ws/A-0001#ai_agent', '/ws/A-0001/A-0002#ai_agent'])!, /nest too deep \(more than 2 inside each other\): A-0001#ai_agent -> A-0002#ai_agent -> A-0003#ai_agent\./);
	});

	test('templates: own workspace only, not limited by the change scope; workspaces: not limited', async () => {
		assert.strictEqual(await checkAiAgentToolCall(ctx({ scope: 'ticket' }), 'anyagent_toggle_custom_module_status', { module_id: 'bug', action: 'disable', workspace_id: 'ANYAG' }), undefined);
		assert.match((await checkAiAgentToolCall(ctx(), 'anyagent_delete_custom_module', { module_id: 'bug', workspace_id: 'OTHER' }))!, /may only change templates of its own workspace \(ANYAG\)/);
		assert.strictEqual(await checkAiAgentToolCall(ctx({ scope: 'ticket' }), 'anyagent_add_existing_workspace', { folder_path: '/x/Other' }), undefined);
		// a workflow node (no ticket) may use them too
		assert.strictEqual(await checkAiAgentToolCall(ctx({ ticketId: undefined, ticketFolder: undefined }), 'anyagent_generate_custom_module', { module_id: 'x' }), undefined);
	});

	test('changes: from tool results only; merged per ticket / template / run / workspace', () => {
		const created = changesFromToolResult('anyagent_create_ticket', { title: 'New one' }, JSON.stringify({ success: true, ticket_id: 'ANYAG-0011', title: 'New one', folder_path: '/ws/ANYAG-0011' }));
		assert.deepStrictEqual(created, [{ kind: 'created', id: 'ANYAG-0011', open: 'ticket', target: 'ANYAG-0011', tool: 'anyagent_create_ticket', title: 'New one', what: 'created' }]);
		const upd = changesFromToolResult('anyagent_update_ticket', { ticket_id: 'ANYAG-0003', updates: { '/Attributes/Status': 'Done' } }, JSON.stringify({ ticket_id: 'ANYAG-0003', ticket_path: 'ANYAG-0001/ANYAG-0002/ANYAG-0003', status_change: { from: 'Todo', to: 'Done' } }));
		assert.deepStrictEqual([upd[0].kind, upd[0].target, upd[0].what], ['changed', 'ANYAG-0001/ANYAG-0002/ANYAG-0003', 'Status Done']);
		const del = changesFromToolResult('anyagent_delete_ticket', { ticket_id: 'ANYAG-0003' }, JSON.stringify({ ticket_id: 'ANYAG-0003', status_set_to: 'Removed', cascaded_child_tickets: ['ANYAG-0004'] }));
		assert.deepStrictEqual(del.map(d => [d.kind, d.id, d.what]), [['removed', 'ANYAG-0003', 'removed (Removed)'], ['removed', 'ANYAG-0004', 'removed (Removed), with ANYAG-0003']]);
		const tpl = changesFromToolResult('anyagent_generate_custom_module', { module_id: 'bug' }, JSON.stringify({ status: 'success', action: 'created', module: { id: 'bug', name: 'Bug' } }));
		assert.deepStrictEqual(tpl.map(t => [t.kind, t.id, t.title, t.what, t.open]), [['template', 'bug', 'Bug', 'created', 'template']]);
		assert.strictEqual(changesFromToolResult('anyagent_toggle_custom_module_status', { module_id: 'bug', action: 'disable' }, '{"module_id":"bug"}')[0].what, 'turned off');
		const ran = changesFromToolResult('anyagent_run_ticket', { ticket_id: 'ANYAG-0003' }, JSON.stringify({ success: false, ticketId: 'ANYAG-0003', failedStep: { label: 'Check', type: 'check', reason: 'x' } }));
		assert.deepStrictEqual([ran[0].kind, ran[0].what], ['ran', 'failed at \'Check\'']);
		const kids = changesFromToolResult('anyagent_run_ticket', { ticket_id: 'ANYAG-0001', include_children: true }, JSON.stringify({ rootId: 'ANYAG-0001', items: [], succeeded: ['ANYAG-0002'], failed: ['ANYAG-0001'], waiting: [] }));
		assert.deepStrictEqual(kids.map(k => `${k.id} ${k.what}`), ['ANYAG-0002 succeeded', 'ANYAG-0001 failed']);
		const wf = changesFromToolResult('anyagent_execute_workflow', {}, JSON.stringify({ runId: 'run_1', workflowUri: 'file:///ws/WF', workflowName: 'Flow', status: 'running', startedNewRun: true }));
		const ws = changesFromToolResult('anyagent_create_workspace', {}, JSON.stringify({ status: 'created', workspace: { name: 'New', code: 'NEW', workspace_id: 'NEW-0000', path: '/tmp/New' } }));
		assert.deepStrictEqual(ws.map(w => [w.kind, w.id, w.target, w.what]), [['workspace', 'NEW-0000', '/tmp/New', 'created']]);
		let list = mergeAiAgentChanges([], [...created, ...upd, ...wf]);
		list = mergeAiAgentChanges(list, changesFromToolResult('anyagent_update_ticket', { ticket_id: 'ANYAG-0011', updates: { '/Title': 'x' } }, '{"ticket_id":"ANYAG-0011"}'));
		list = mergeAiAgentChanges(list, changesFromToolResult('anyagent_update_ticket', { ticket_id: 'ANYAG-0003', updates: { '/Labels': 'x' } }, '{"ticket_id":"ANYAG-0003"}'));
		list = mergeAiAgentChanges(list, changesFromToolResult('anyagent_stop_workflow', { run_id: 'run_1' }, '{"runId":"run_1","status":"stopped"}'));
		list = mergeAiAgentChanges(list, del);
		assert.deepStrictEqual(list.map(c => `${c.kind} ${c.id} ${c.what}`), ['created ANYAG-0011 created', 'removed ANYAG-0003 removed (Removed)', 'ran run_1 stopped', 'removed ANYAG-0004 removed (Removed), with ANYAG-0003']);
		assert.strictEqual(list.find(c => c.id === 'run_1')!.target, 'file:///ws/WF');
		assert.deepStrictEqual(changesFromToolResult('anyagent_get_ticket_data', {}, '{"ticket_id":"ANYAG-0001"}'), []);
	});

	test('answer check: IDs the run never touched that do not exist', async () => {
		assert.deepStrictEqual(ticketIdsInText('Created ANYAG-0011 and ANYAG-0099; see ANYAG-0011, ISO-8601, UTF-8, abc-1234.'), ['ANYAG-0011', 'ANYAG-0099', 'ISO-8601']);
		const exists = async (id: string) => id.startsWith('ANYAG-') ? id === 'ANYAG-0050' : undefined;
		const missing = await findUntouchedMissingIds('I created ANYAG-0011, ANYAG-0050 and ANYAG-0099 (ISO-8601).', new Set(['ANYAG-0011']), exists);
		assert.deepStrictEqual(missing, ['ANYAG-0099']);
		assert.match(answerIdWarning(missing)!, /^Check the answer: the answer names ANYAG-0099, but no tool in this run touched that ticket, and that ticket does not exist\./);
		assert.strictEqual(answerIdWarning([]), undefined);
	});

	test('JSON Schema check', () => {
		const { schema } = parseJsonSchemaText('{"type":"object","required":["open","items"],"additionalProperties":false,"properties":{"open":{"type":"integer","minimum":0},"items":{"type":"array","items":{"type":"object","required":["id"],"properties":{"id":{"type":"string","pattern":"^[A-Z]+-\\\\d{4}$"},"status":{"enum":["open","done"]}}}}}}');
		assert.deepStrictEqual(checkJsonSchema({ open: 1, items: [{ id: 'ANYAG-0001', status: 'open' }] }, schema!), []);
		assert.deepStrictEqual(checkJsonSchema({ open: -1, items: [{ id: 'x', status: 'closed' }], extra: 1 }, schema!), [
			'answer.open must be at least 0 (got -1)',
			'answer.items[0].id must match the pattern ^[A-Z]+-\\d{4}$ (got "x")',
			'answer.items[0].status must be one of "open", "done" (got "closed")',
			'answer must not have "extra" (not in the schema)'
		]);
		assert.deepStrictEqual(checkJsonSchema('two', schema!), ['answer must be object (got string)']);
		assert.deepStrictEqual(checkJsonSchema({ items: [] }, schema!), ['answer must have "open"']);
		assert.deepStrictEqual(parseJsonSchemaText('').schema, {});
		assert.match(parseJsonSchemaText('{bad').error!, /not valid JSON/);
		assert.match(parseJsonSchemaText('[1]').error!, /must be a JSON object/);
		assert.deepStrictEqual(checkJsonSchema(3, { anyOf: [{ type: 'string' }, { type: 'integer' }] }), []);
		assert.deepStrictEqual(checkJsonSchema({ a: { b: 1 } }, { $defs: { B: { type: 'object', properties: { b: { type: 'string' } } } }, properties: { a: { $ref: '#/$defs/B' } } }), ['answer.a.b must be string (got integer)']);
	});

	test('run records: an AI Agent step keeps steps / tools used / stop reason / number of changes', () => {
		const [step] = runStepDetailsFromResults([{ fieldLabel: 'AI Agent', fieldType: 'ai_agent', status: 'success', durationMs: 5, output: 'ok', details: { steps: 3, toolsUsed: ['anyagent_create_ticket', 'anyagent_run_ticket x2'], stopReason: 'done', changes: [{}, {}] } }]);
		assert.deepStrictEqual(step.agent, { steps: 3, tools: ['anyagent_create_ticket', 'anyagent_run_ticket x2'], stopReason: 'done', changes: 2 });
		const [shell] = runStepDetailsFromResults([{ fieldLabel: 'Sh', fieldType: 'shell', status: 'success', durationMs: 1 }]);
		assert.strictEqual(shell.agent, undefined);
	});
});
