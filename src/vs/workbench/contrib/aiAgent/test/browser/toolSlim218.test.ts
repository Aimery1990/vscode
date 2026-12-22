/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AgentEffort, IAgentLoopProvider, IAgentLoopRequest, IAgentLoopTool } from '../../common/agentLoop.js';
import { AGENT_TOOLS } from '../../common/agentToolRegistry.js';
import { withStepFields } from '../../common/intentPlan.js';
import { AGENT_TOOL_GROUPS, cardToolGroups, centralToolGroups, firstSentence, groupsOfTools, runToolHelp, shortParamText, slimAgentTool, slimSchema, TOOL_HELP_TOOL, toolHelpTool } from '../../common/toolSlim.js';
import { runAgentLoop } from '../../browser/agentLoopEngine.js';
import { FakeLlmTransport, IRecordedRequest, ScriptedReply } from './fakeLlmTransport.js';

/*
 * CI-218 (ANYAG-0932): short tool descriptions and slim schemas by default, the full guide on request
 * (anyagent_tool_help), and only the tool groups the request needs (others asked for, then kept for the run).
 */
suite('CI-218 slim tools', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const LONG = 'Build or change a workflow canvas. ' + 'It has many rules and examples. '.repeat(40);
	const schema = {
		type: 'object',
		properties: {
			ticket_id: { type: 'string', description: 'The ticket ID (e.g. DEMO-0001, or a path). It must exist. Never invent one.' },
			mode: { type: 'string', enum: ['a', 'b'], description: 'Which mode. A long second sentence with more rules.' },
			ops: { type: 'array', items: { type: 'object', properties: { op: { type: 'string', enum: ['add', 'remove'], description: 'The operation. More words.' } }, required: ['op'] }, examples: [{ op: 'add' }] }
		},
		required: ['ticket_id', 'ops']
	};

	test('a parameter keeps its first sentence without examples; types, enums and required stay', () => {
		assert.strictEqual(firstSentence('Use it now. Then more.'), 'Use it now.');
		assert.strictEqual(firstSentence('See e.g. this one. Then.'), 'See e.g. this one.');
		assert.strictEqual(shortParamText('The ticket ID (e.g. DEMO-0001, or a path). It must exist.'), 'The ticket ID.');
		assert.ok(firstSentence('x '.repeat(200), 50).endsWith('…') && firstSentence('x '.repeat(200), 50).length <= 50);
		const s = slimSchema(schema);
		const p = (s.schema as { properties: Record<string, { description?: string; enum?: string[]; items?: { properties: Record<string, { description?: string; enum?: string[] }>; required?: string[] }; examples?: unknown }> }).properties;
		assert.strictEqual(p.ticket_id.description, 'The ticket ID.');
		assert.deepStrictEqual(p.mode.enum, ['a', 'b']);
		assert.strictEqual(p.mode.description, 'Which mode.');
		assert.strictEqual(p.ops.items!.properties.op.description, 'The operation.');
		assert.deepStrictEqual(p.ops.items!.properties.op.enum, ['add', 'remove']);
		assert.deepStrictEqual(p.ops.items!.required, ['op']);
		assert.strictEqual(p.ops.examples, undefined);
		assert.deepStrictEqual((s.schema as { required: string[] }).required, ['ticket_id', 'ops']);
		assert.ok(s.cut);
		assert.ok(s.notes.some(n => n.path === 'ops[].op' && n.full === 'The operation. More words.'));
	});

	test('a tool gets its registry short line plus the guide pointer; the guide keeps every word', () => {
		const t = slimAgentTool({ id: 'anyagent_edit_workflow', modelDescription: LONG, inputSchema: schema });
		const entry = AGENT_TOOLS.find(e => e.id === 'anyagent_edit_workflow')!;
		assert.strictEqual(t.description, `${entry.short} Full guide: anyagent_tool_help.`);
		assert.ok(/user_said/.test(t.description), 'the safety rule stays in the short line');
		assert.strictEqual(t.group, 'workflow');
		assert.ok(t.guide!.includes(LONG.trim()));
		assert.ok(t.guide!.includes('- ticket_id: The ticket ID (e.g. DEMO-0001, or a path). It must exist. Never invent one.'));
		// a short tool without cut text has no guide and no pointer
		const plain = slimAgentTool({ id: 'anyagent_stop_workflow', modelDescription: 'Stop a running, paused or daemon workflow run.', inputSchema: { type: 'object', properties: { run_id: { type: 'string', description: 'The run.' } } } });
		assert.strictEqual(plain.description, 'Stop a running, paused or daemon workflow run.');
		assert.strictEqual(plain.guide, undefined);
		// a tool outside the registry keeps the start of its own description
		const other = slimAgentTool({ id: 'report_goal_not_reached', modelDescription: 'Call this ONLY when you cannot reach the goal.', inputSchema: { type: 'object', properties: {} } });
		assert.strictEqual(other.description, 'Call this ONLY when you cannot reach the goal.');
		assert.strictEqual(other.group, undefined);
	});

	test('every registry tool has a group and a short line of at most 2 lines (about 320 characters)', () => {
		const groups = new Set(AGENT_TOOL_GROUPS.map(g => g.id));
		for (const e of AGENT_TOOLS) {
			assert.ok(groups.has(e.group), `${e.id} has a known group`);
			assert.ok((e.short ?? e.use).length <= 320, `${e.id}: ${(e.short ?? e.use).length} characters`);
		}
	});

	test('the step fields add only names and types to each tool', () => {
		const r = withStepFields({ type: 'object', properties: {} });
		assert.ok(JSON.stringify(r.schema).length < 300, JSON.stringify(r.schema));
		assert.deepStrictEqual((r.schema as { required: string[] }).required, ['step_why', 'step_expect']);
	});

	test('the groups: Agent Central from its focus and settings; a card from its ticks; never from words', () => {
		assert.deepStrictEqual(centralToolGroups({ view: 'workflow', ticket: true, files: false }), ['core', 'tickets', 'workflow', 'templates']);
		assert.deepStrictEqual(centralToolGroups({ view: 'details', ticket: true, files: false }), ['core', 'tickets']);
		assert.deepStrictEqual(centralToolGroups({ ticket: false, files: false }), ['core', 'tickets', 'workflow', 'templates']);
		assert.deepStrictEqual(centralToolGroups({ view: 'details', ticket: true, files: true, earlier: ['components', 'nonsense'] }), ['core', 'tickets', 'files', 'components']);
		const tools: IAgentLoopTool[] = [{ name: 'a', description: '', inputSchema: {}, group: 'tickets' }, { name: 'b', description: '', inputSchema: {}, group: 'files' }];
		assert.deepStrictEqual(cardToolGroups(tools, new Set(['a'])), ['core', 'tickets']);
		assert.deepStrictEqual(groupsOfTools(['anyagent_edit_workflow', 'anyagent_get_ticket_data', 'anyagent_read_file']), ['workflow', 'files']);
	});

	test('anyagent_tool_help: guides by name, groups added, unknown names listed', () => {
		const pool: IAgentLoopTool[] = [
			{ name: 'anyagent_get_ticket_data', description: 'read', inputSchema: {}, group: 'core' },
			{ name: 'anyagent_edit_workflow', description: 'edit Full guide: anyagent_tool_help.', inputSchema: {}, group: 'workflow', guide: '# anyagent_edit_workflow\nTHE FULL GUIDE' }
		];
		const sent = new Set(['core']);
		const help = toolHelpTool(['workflow']);
		assert.ok(help.description.includes('workflow (read, build, run and watch workflow canvases)'));
		const a = runToolHelp({ names: ['anyagent_edit_workflow'] }, pool, sent);
		assert.ok(!a.isError && a.text.includes('THE FULL GUIDE'));
		assert.deepStrictEqual(a.add, ['workflow'], 'naming a tool of a group not sent adds that group');
		const b = runToolHelp({ groups: ['workflow'] }, pool, sent);
		assert.deepStrictEqual(b.add, ['workflow']);
		assert.ok(JSON.parse(b.text).tools_added.includes('anyagent_edit_workflow'));
		const c = runToolHelp({ names: ['anyagent_nope'] }, pool, sent);
		assert.ok(c.isError && JSON.parse(c.text).unknown_tools[0] === 'anyagent_nope');
		assert.ok(runToolHelp({}, pool, sent).isError);
	});

	// ----- the loop engine -----

	const own: IAgentLoopProvider = { providerId: 'custom-openai', model: 'qwen3-coder', apiKey: 'sk-test-secret-1234567890', baseUrl: 'http://127.0.0.1:1/v1' };
	const pool: IAgentLoopTool[] = [
		{ name: 'anyagent_get_ticket_data', description: 'read', inputSchema: { type: 'object', properties: { ticket_id: { type: 'string' } } }, group: 'core' },
		{ name: 'anyagent_get_workflow', description: 'canvas', inputSchema: { type: 'object', properties: { ticket_id: { type: 'string' } } }, group: 'workflow', guide: '# anyagent_get_workflow\nCANVAS GUIDE' },
		{ name: 'report_goal_not_reached', description: 'end', inputSchema: { type: 'object', properties: {} } }
	];
	const req = (over: Partial<IAgentLoopRequest> = {}): IAgentLoopRequest => ({ provider: own, systemPrompt: 'SYS', userMessage: 'Q', tools: pool, effort: 'default' as AgentEffort, maxSteps: 30, toolGroups: { sent: ['core'] }, ...over });
	const names = (r: IRecordedRequest) => ((r.body.tools as { function: { name: string } }[]) ?? []).map(t => t.function.name);
	const msgs = (r: IRecordedRequest) => (r.body.messages as { role: string; content: unknown }[]);

	test('engine: a group not sent is asked for, then sent; anyagent_tool_help is not a step and needs no step fields', async () => {
		const added: string[] = [];
		const ran: string[] = [];
		const replies: ScriptedReply[] = [
			{ tools: [{ name: TOOL_HELP_TOOL, args: { groups: ['workflow'], names: ['anyagent_get_workflow'] } }] },
			{ tools: [{ name: 'anyagent_get_workflow', args: { ticket_id: 'W-1' } }] },
			{ text: 'Done.' }
		];
		const transport = new FakeLlmTransport(replies);
		const result = await runAgentLoop(transport, req({ toolGroups: { sent: ['core'], onAdded: g => added.push(...g) }, intent: { request: 'Q', zh: false } }), { invokeTool: async c => { ran.push(c.name); return { text: '{"success":true}' }; } }, CancellationToken.None);
		assert.strictEqual(result.finalText, 'Done.');
		assert.deepStrictEqual(names(transport.requests[0]), ['anyagent_get_ticket_data', 'report_goal_not_reached', TOOL_HELP_TOOL]);
		assert.deepStrictEqual(names(transport.requests[1]), ['anyagent_get_ticket_data', 'anyagent_get_workflow', 'report_goal_not_reached', TOOL_HELP_TOOL]);
		assert.ok(String(msgs(transport.requests[1]).find(m => m.role === 'tool')!.content).includes('CANVAS GUIDE'));
		assert.deepStrictEqual(ran, ['anyagent_get_workflow'], 'the help call never reaches the tool invoker');
		assert.deepStrictEqual(added, ['workflow']);
		const helpSchema = (transport.requests[0].body.tools as { function: { name: string; parameters: { properties: object } } }[]).find(t => t.function.name === TOOL_HELP_TOOL)!.function.parameters;
		assert.ok(!Object.keys(helpSchema.properties).includes('step_why'), 'the help tool has no step fields');
		const added2 = (transport.requests[1].body.tools as { function: { name: string; parameters: { properties: object } } }[]).find(t => t.function.name === 'anyagent_get_workflow')!.function.parameters;
		assert.ok(Object.keys(added2.properties).includes('step_why'), 'an added group gets the step fields too');
	});

	test('engine: calling a tool of a group not sent runs it and sends its group from then on', async () => {
		const added: string[] = [];
		const replies: ScriptedReply[] = [
			{ tools: [{ name: 'anyagent_get_workflow', args: { ticket_id: 'W-1' } }] },
			{ text: 'Done.' }
		];
		const transport = new FakeLlmTransport(replies);
		const ran: string[] = [];
		await runAgentLoop(transport, req({ toolGroups: { sent: ['core'], onAdded: g => added.push(...g) } }), { invokeTool: async c => { ran.push(c.name); return { text: '{"success":true}' }; } }, CancellationToken.None);
		assert.deepStrictEqual(ran, ['anyagent_get_workflow']);
		assert.ok(names(transport.requests[1]).includes('anyagent_get_workflow'));
		assert.deepStrictEqual(added, ['workflow']);
	});

	test('engine: the first failed call of a tool with a guide gets its full guide, once', async () => {
		const replies: ScriptedReply[] = [
			{ tools: [{ name: 'anyagent_get_workflow', args: { ticket_id: 'W-1' } }] },
			{ tools: [{ name: 'anyagent_get_workflow', args: { ticket_id: 'W-2' } }] },
			{ text: 'Done.' }
		];
		const transport = new FakeLlmTransport(replies);
		await runAgentLoop(transport, req({ toolGroups: { sent: ['core', 'workflow'] } }), { invokeTool: async () => ({ text: '{"success":false,"error":"bad"}', isError: true }) }, CancellationToken.None);
		const toolTexts = (r: IRecordedRequest) => msgs(r).filter(m => m.role === 'tool').map(m => String(m.content));
		assert.ok(toolTexts(transport.requests[1])[0].includes('CANVAS GUIDE'));
		assert.strictEqual(JSON.parse(toolTexts(transport.requests[1])[0]).error, 'bad', 'a JSON result stays valid JSON; the guide is in tool_guide');
		assert.ok(!toolTexts(transport.requests[2])[1].includes('CANVAS GUIDE'), 'only once');
	});

	test('engine: without toolGroups every tool is sent and there is no help tool (as before)', async () => {
		const transport = new FakeLlmTransport([{ text: 'Done.' }]);
		await runAgentLoop(transport, req({ toolGroups: undefined }), { invokeTool: async () => ({ text: 'x' }) }, CancellationToken.None);
		assert.deepStrictEqual(names(transport.requests[0]), ['anyagent_get_ticket_data', 'anyagent_get_workflow', 'report_goal_not_reached']);
	});
});
