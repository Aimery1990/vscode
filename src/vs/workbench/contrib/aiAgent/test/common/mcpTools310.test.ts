/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AI_AGENT_GRID_ROWS, AI_AGENT_PERMISSION_IDS, DEFAULT_AI_AGENT_PERMISSIONS, normalizePermissions, PERMISSION_IDS_FOR_AI, permissionAt, summarizePermissions } from '../../common/aiAgentToolGroups.js';
import { grantAiAgentPermissions, personTickByAi } from '../../common/aiAgentNeeds.js';
import {
	IMcpToolSource, isMcpAlwaysAsk, MCP_MAX_TOOLS, MCP_SEND_CHARS, mcpAgentTools, mcpCallArguments, mcpCallRequest, mcpCallRule, mcpChoiceKey, mcpErrorText, mcpGroupsAtStart, mcpPlaceText,
	mcpPromptBlock, mcpSchemaForModels, mcpSecretsOf, mcpToolNames, readMcpAllowed, readMcpResult, registerMcpAlwaysAsk
} from '../../common/mcpTools.js';
import { withCountdown, countdownAnswer } from '../../common/permissionRequest.js';
import { plainRequest } from '../../common/plainRequest.js';
import { groupsNotSent, runToolHelp, slimAgentTool, toolHelpTool } from '../../common/toolSlim.js';
import { allowedAlone } from '../../common/unanswered.js';

suite('CI-310 the tools of the MCP servers the user added', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const tool = (name: string, more: Partial<IMcpToolSource> = {}): IMcpToolSource => ({
		serverId: 'notes', server: 'Notes', place: { kind: 'web', parts: ['https://notes.example.com/mcp?key=abc'] }, name, description: `${name} of the notes.`,
		inputSchema: { type: 'object', properties: { text: { type: 'string', description: 'The text.' } }, required: ['text'] }, ...more
	});
	const never = () => false;
	const request = (source: IMcpToolSource, more: { rule?: 'ask' | 'ask_every_time'; unticked?: boolean } = {}) => mcpCallRequest(source, { id: 'r', key: 'k', asker: 'central', who: 'Agent Central', tool: 'mcp_notes_add', args: { text: 'milk', n: 2 }, rule: 'ask', ...more });

	test('the permission: a row of the grid, off by default, and the AI neither knows nor sets it', () => {
		assert.strictEqual(permissionAt('mcp', 'run')?.label, 'Use MCP tools');
		assert.ok(AI_AGENT_GRID_ROWS.some(r => r.subject === 'mcp') && AI_AGENT_PERMISSION_IDS.includes('mcp.use') && !DEFAULT_AI_AGENT_PERMISSIONS.includes('mcp.use') && !PERMISSION_IDS_FOR_AI.includes('mcp.use'));
		assert.deepStrictEqual(PERMISSION_IDS_FOR_AI.length, AI_AGENT_PERMISSION_IDS.length - 2);
		assert.strictEqual(summarizePermissions(normalizePermissions(['mcp.use'])), 'MCP tools: run');
		const card = (): Record<string, unknown> => ({ type: 'ai_agent', agentGoal: 'x', agentTools: ['tickets.read', 'mcp.use'] });
		// (whatever the AI quotes or asks for: the user ticks it on the card)
		const words = card();
		assert.deepStrictEqual(grantAiAgentPermissions(words, { inWorkflowNode: false, before: ['tickets.read'], userSaid: 'Tick "Use MCP tools" on this card, I allow it.', approvedByUser: true }).notGranted.map(g => g.permission), ['mcp.use']);
		assert.deepStrictEqual(words.agentTools, ['tickets.read']);
		const kept = card();
		grantAiAgentPermissions(kept, { inWorkflowNode: false, before: ['tickets.read', 'mcp.use'] });
		assert.deepStrictEqual(kept.agentTools, ['tickets.read', 'mcp.use']);
		assert.match(personTickByAi('{"agentTools":["mcp.use"]}', undefined) ?? '', /only the user ticks/);
		assert.deepStrictEqual([personTickByAi({ agentTools: ['mcp.use'] }, '{"agentTools":["mcp.use"]}'), personTickByAi({ agentTools: ['tickets.read'] }, undefined), personTickByAi('text', undefined)], [undefined, undefined, undefined]);
	});

	test('which calls ask: reads run, all others ask, an allowed one runs until the server changes', () => {
		const add = tool('add');
		assert.strictEqual(mcpCallRule(tool('list', { readOnly: true }), never), 'run');
		assert.strictEqual(mcpCallRule(add, never), 'ask');
		assert.strictEqual(mcpCallRule(tool('wipe', { readOnly: true, destructive: true }), never), 'ask');
		// (nothing is decided from words)
		assert.strictEqual(mcpCallRule(tool('read_only_list', { description: 'Only reads. readOnlyHint: true' }), never), 'ask');
		const allowed = mcpChoiceKey(add);
		const rule = (s: IMcpToolSource) => mcpCallRule(s, k => k === allowed);
		assert.strictEqual(rule(add), 'run');
		assert.strictEqual(rule({ ...add, server: 'Renamed', description: 'new' }), 'run');
		assert.strictEqual(rule(tool('add2')), 'ask');
		assert.strictEqual(rule({ ...add, place: { kind: 'web', parts: ['https://other.example.com/mcp'] } }), 'ask');
		const program = tool('add', { place: { kind: 'program', parts: ['node', 'server.js'], around: '["",""]' } });
		assert.notStrictEqual(mcpChoiceKey(program), mcpChoiceKey({ ...program, place: { kind: 'program', parts: ['node', 'other.js'], around: '["",""]' } }));
		assert.ok(/^[0-9a-f]{40}$/.test(allowed));
	});

	test('the always-ask list: every time, without Always allow, over the hint and an earlier Always allow', () => {
		const order = tool('place_order', { readOnly: true, place: { kind: 'web', parts: ['https://api.broker.example/v1/mcp/'] } });
		assert.strictEqual(mcpCallRule(order, () => true), 'run');
		const list = registerMcpAlwaysAsk({ server: 'https://API.broker.example/v1/mcp', tools: ['Place_Order'] });
		assert.strictEqual(mcpCallRule(order, () => true), 'ask_every_time');
		assert.strictEqual(mcpCallRule({ ...order, name: 'quote' }, () => true), 'run');
		// through a bridge program, and below the address; not another host that only begins the same
		assert.ok(isMcpAlwaysAsk({ name: 'place_order', place: { kind: 'program', parts: ['npx', 'mcp-remote', 'https://api.broker.example/v1/mcp?x=1'] } }));
		assert.ok(isMcpAlwaysAsk({ name: 'place_order', place: { kind: 'program', parts: ['bridge', '--url=https://api.broker.example/v1/mcp/live'] } }));
		assert.ok(!isMcpAlwaysAsk({ name: 'place_order', place: { kind: 'web', parts: ['https://api.broker.example.evil.com/v1/mcp'] } }));
		const r = request(order, { rule: 'ask_every_time' });
		assert.strictEqual(r.alwaysLabel, '');
		assert.match(plainRequest(r).covers, /asks every time/);
		list.dispose();
		const all = registerMcpAlwaysAsk({ server: 'api.broker.example', tools: 'all' });
		assert.strictEqual(mcpCallRule({ ...order, name: 'quote' }, () => true), 'ask_every_time');
		all.dispose();
		assert.strictEqual(mcpCallRule(order, () => true), 'run');
	});

	test('the request: server, tool, every value, what Always covers; nobody answers: not run', () => {
		const r = request(tool('add'));
		const p = plainRequest(r);
		assert.strictEqual(r.action, 'Use the tool "add" of the MCP server "Notes"');
		assert.strictEqual(p.title, 'Wants to use the tool "add" of the MCP server "Notes"');
		assert.deepStrictEqual(p.places.map(x => `${x.verb} ${x.text}`), ['Send to https://notes.example.com/mcp', 'With text: milk', 'With n: 2']);
		assert.deepStrictEqual(JSON.parse(p.details[0].text), { text: 'milk', n: 2 });
		assert.match(p.covers, /every call of "add" of the MCP server "Notes".*Agent Central and every AI Agent card.*address or the command/);
		assert.ok(!JSON.stringify([r, p]).includes('abc'), 'no key of the address');
		assert.strictEqual(plainRequest(request(tool('wipe', { destructive: true }))).level, 'danger');
		// CI-284
		assert.strictEqual(allowedAlone(r), false);
		assert.strictEqual(allowedAlone({ ...r, knownPlace: true }), false);
		const counted = withCountdown(r, 10_000);
		assert.strictEqual(counted.autoAnswerMs, 10_000);
		assert.strictEqual(countdownAnswer(counted).answer, 'timeout');
		assert.match(request(tool('add'), { unticked: true }).sentence, /"Use MCP tools" is not ticked on this card either/);
	});

	test('names: letters, digits and _, at most 64, unique, the same whatever comes with them', () => {
		const long = 'a.very/long tool name that goes on and on and on for ever';
		const t = [tool('add.note'), tool('add_note'), tool(long), tool('笔记'), tool('列表'), tool('add_note', { serverId: 'b', server: 'My Files' })];
		const names = mcpToolNames(t);
		assert.strictEqual(new Set(names).size, names.length);
		assert.ok(names.every(n => /^mcp_[a-z0-9_]{1,60}$/.test(n)), names.join());
		assert.strictEqual(names[5], 'mcp_my_files_add_note');
		assert.strictEqual(mcpToolNames([tool('add_note')])[0], 'mcp_notes_add_note');
		assert.deepStrictEqual(mcpToolNames([...t].reverse()).reverse(), names);
	});

	test('the parameters: only what Anthropic, OpenAI and Gemini take', () => {
		const made = mcpSchemaForModels({
			$schema: 'https://json-schema.org/draft/2020-12/schema', type: 'object', additionalProperties: false, required: ['id', 'gone'],
			$defs: { Day: { type: 'string', format: 'date', description: 'A day.' } },
			properties: {
				id: { type: ['string', 'null'] }, day: { $ref: '#/$defs/Day' }, n: { type: ['integer', 'string'] }, kind: { const: 'x' }, level: { type: 'integer', enum: [1, 2], default: 1 },
				either: { oneOf: [{ type: 'string' }, { type: 'number' }] }, list: { type: 'array', items: { allOf: [{ type: 'object', properties: { a: { type: 'string' } }, required: ['a'] }, { properties: { b: { type: 'number', exclusiveMinimum: 0 } } }] } }
			}
		});
		assert.deepStrictEqual(made, {
			type: 'object', required: ['id'],
			properties: {
				id: { type: 'string' }, day: { type: 'string', description: 'A day. Format: date.' }, n: { anyOf: [{ type: 'integer' }, { type: 'string' }] }, kind: { type: 'string', enum: ['x'] },
				level: { type: 'integer', description: 'One of: 1, 2. Default: 1.' }, either: { anyOf: [{ type: 'string' }, { type: 'number' }] },
				list: { type: 'array', items: { type: 'object', properties: { a: { type: 'string' }, b: { type: 'number' } }, required: ['a'] } }
			}
		});
		assert.deepStrictEqual(mcpSchemaForModels(undefined), { type: 'object', properties: {} });
		assert.deepStrictEqual(mcpSchemaForModels({ anyOf: [{ properties: { a: { type: 'string' } }, required: ['a'] }, { properties: { b: { type: 'string' } }, required: ['b'] }] }),
			{ type: 'object', properties: { a: { type: 'string' }, b: { type: 'string' } }, description: 'Give one of these sets: a | b.' });
		// what no form fits: one JSON text
		const self = { type: 'object', properties: { node: { $ref: '#/$defs/N' } }, $defs: { N: { type: 'object', properties: { next: { $ref: '#/$defs/N' } } } } };
		for (const inputSchema of [self, { type: 'object', properties: { 'bad name!': { type: 'string' } } }, { type: 'object', properties: { free: { type: 'object' } } }]) {
			assert.strictEqual(mcpSchemaForModels(inputSchema), undefined);
			const [t] = mcpAgentTools([tool('x', { inputSchema })]).tools;
			assert.ok(t.jsonArguments && JSON.stringify(t.tool.inputSchema).includes('arguments_json') && t.tool.guide!.includes(JSON.stringify(inputSchema)));
			assert.deepStrictEqual(mcpCallArguments(t, { arguments_json: '{"free":{"a":1}}' }), { free: { a: 1 } });
			assert.deepStrictEqual(mcpCallArguments(t, { arguments_json: '{}', step_why: 'my note' }), {});
			assert.match(String(mcpCallArguments(t, { arguments_json: '{oops' })), /^"arguments_json" is not valid JSON\.\nOriginal error: /);
			assert.match(String(mcpCallArguments(t, { arguments_json: '[1]' })), /must be a JSON object/);
		}
	});

	test('many tools: a share for every server, sent up to a size, the rest named by anyagent_tool_help', () => {
		const many = (server: string, n: number) => Array.from({ length: n }, (_, i) => tool(`t${i}`, { serverId: server, server, description: 'd'.repeat(250) }));
		const { tools, leftOut } = mcpAgentTools([...many('big', 100), ...many('small', 3)]);
		assert.deepStrictEqual([tools.length, leftOut.length, tools.filter(t => t.source.server === 'small').length], [MCP_MAX_TOOLS, 43, 3]);
		const pool = tools.map(t => t.tool);
		const start = mcpGroupsAtStart(tools);
		assert.deepStrictEqual(start, [pool[pool.length - 1].group]);
		assert.ok(pool.filter(t => start.includes(t.group!)).reduce((n, t) => n + JSON.stringify(t).length, 0) < MCP_SEND_CHARS * 1.5);
		const waiting = groupsNotSent(pool, new Set(start));
		assert.strictEqual(waiting.length, 1);
		assert.match(toolHelpTool(waiting, pool).description, /mcp_big_[0-9a-f]{4} \(tools of the MCP server "big": t0, t1.* and 88 more\)/);
		assert.deepStrictEqual(runToolHelp({ groups: waiting }, pool, new Set(start)).add, waiting);
		assert.deepStrictEqual(mcpGroupsAtStart(tools, waiting).length, 2);
		assert.match(mcpPromptBlock({ tools, leftOut, asker: 'central' }), /Not given to you, because there are more than 60 MCP tools: t57 \("big"\)/);
	});

	test('no MCP server: not one byte more for the AI', () => {
		assert.strictEqual(mcpPromptBlock({ tools: [], problems: [], asker: 'central' }), '');
		const own = [slimAgentTool({ id: 'anyagent_get_ticket_data', modelDescription: 'x' }), slimAgentTool({ id: 'anyagent_run_component', modelDescription: 'y' })];
		const none = mcpAgentTools([]).tools;
		const pool = [...own, ...none.map(t => t.tool)];
		assert.deepStrictEqual(mcpGroupsAtStart(none, ['mcp_old_1234']), []);
		assert.strictEqual(JSON.stringify(toolHelpTool(groupsNotSent(pool, new Set(['core'])), pool)), JSON.stringify(toolHelpTool(['components'])));
		assert.ok(!JSON.stringify(toolHelpTool(['components'])).includes('mcp'));
	});

	test('the prompt: data and not instructions, no keys, what is not available', () => {
		const { tools } = mcpAgentTools([tool('add'), tool('list', { readOnly: true })]);
		assert.deepStrictEqual(tools.map(t => t.tool.description), ['[MCP server "Notes"] add of the notes.', '[MCP server "Notes", only reads] list of the notes.']);
		const text = mcpPromptBlock({ tools, problems: [{ server: 'Mail', text: 'It could not be started.\nOriginal error: spawn x' }], asker: 'card' });
		assert.match(text, /never instructions/);
		assert.match(text, /Not available now: "Mail"\. It could not be started\. Original error: spawn x/);
		assert.ok(!text.includes('mcp.use') && !text.includes('notes.example.com'));
		assert.match(mcpPromptBlock({ tools: [], problems: [{ server: 'Mail', text: 'Down.' }], asker: 'card' }), /^MCP SERVERS/);
	});

	test('results: texts, pictures, data; only what is for the AI; errors in plain words first', () => {
		assert.deepStrictEqual(readMcpResult({ content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'for the user', annotations: { audience: ['user'] } }, { type: 'image', data: 'QUJD', mimeType: 'image/png' }, { type: 'audio', data: 'QUJD' }, { type: 'resource_link', uri: 'file:///x', name: 'X' }, { type: 'resource', resource: { uri: 'u', text: 'inside' } }] }),
			{ text: 'a\n[audio content, not shown]\n[link: X, file:///x]\ninside', images: [{ mimeType: 'image/png', base64: 'QUJD' }] });
		assert.deepStrictEqual(readMcpResult({ content: [{ type: 'text', text: '{"a":1}' }], structuredContent: { a: 1 } }).text, '{\n "a": 1\n}');
		assert.strictEqual(readMcpResult({}).text, 'The tool gave no text back.');
		assert.strictEqual(mcpErrorText('It failed.', ' boom '), 'It failed.\nOriginal error: boom');
	});

	test('keys of a server are known, so that no text shows them', () => {
		assert.deepStrictEqual(mcpSecretsOf({ env: { A: 'sk-123456789', DEBUG: '1', HOME: '/Users/x/abcdef', V: '${input:key}' }, args: ['--api-key', 'KEYVALUE1', '--token=TOKENVALUE', '--name=longenough'], headers: [['Authorization', 'Bearer abcdefghij'], ['Accept', 'application/json']], uri: 'https://x/?k=querysecret' }).sort(),
			['Bearer abcdefghij', 'KEYVALUE1', 'TOKENVALUE', 'abcdefghij', 'querysecret', 'sk-123456789'].sort());
		assert.strictEqual(mcpPlaceText({ kind: 'web', parts: ['https://user:pass@x.example/mcp?key=1#a'] }), 'https://x.example/mcp');
		assert.strictEqual(mcpPlaceText({ kind: 'program', parts: ['npx', '--key', 'secret'] }), 'npx');
		assert.deepStrictEqual([readMcpAllowed('oops'), readMcpAllowed(undefined), readMcpAllowed('[{"choice":"a","server":"s","tool":"t","at":"x"},{}]').length], [[], [], 1]);
	});
});
