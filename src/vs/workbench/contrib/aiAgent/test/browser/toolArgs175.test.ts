/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AgentEffort, AgentLoopEvent, IAgentLoopProvider, IAgentLoopRequest, IAgentToolCall } from '../../common/agentLoop.js';
import { coerceArgsToSchema, findJsonError, parseToolArguments, removeTrailingCommas, textAround, toolArgsErrorForModel, toolArgsProblemSummary } from '../../common/toolArgs.js';
import { runAgentLoop } from '../../browser/agentLoopEngine.js';
import { AgentCentralProgress } from '../../../centeredChat/common/agentCentralProgress.js';
import { FakeLlmTransport, ScriptedReply } from './fakeLlmTransport.js';

/*
 * CI-175 (ANYAG-0777): tool arguments that are not valid JSON never run as {} (they gave misleading errors such as
 * '"operations" must be a non-empty list'); the model gets the real cause; safe slips are repaired silently.
 */
suite('CI-175 tool arguments: parse, repair, error text', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const ops = (n: number) => JSON.stringify({ workflow_id: 'wf1', operations: Array.from({ length: n }, (_, i) => ({ op: 'add_node', id: `n${i}`, label: `Step ${i}` })) });

	test('valid JSON: parsed, no repairs; empty text is {}', () => {
		assert.deepStrictEqual(parseToolArguments('{"a":1}'), { args: { a: 1 }, repairs: [] });
		assert.deepStrictEqual(parseToolArguments(''), { args: {}, repairs: [] });
		assert.deepStrictEqual(parseToolArguments(undefined), { args: {}, repairs: [] });
	});

	test('trailing commas are removed (never inside strings)', () => {
		const r = parseToolArguments('{"a": [1, 2, ], "b": "x, ]", }');
		assert.deepStrictEqual(r.args, { a: [1, 2], b: 'x, ]' });
		assert.deepStrictEqual(r.repairs, ['removed trailing commas']);
		assert.strictEqual(removeTrailingCommas('{"s":"a,}"}'), '{"s":"a,}"}');
	});

	test('a ```json fence around the object is removed', () => {
		const r = parseToolArguments('```json\n{"a": 1}\n```');
		assert.deepStrictEqual(r.args, { a: 1 });
		assert.deepStrictEqual(r.repairs, ['removed a ```json fence']);
		assert.deepStrictEqual(parseToolArguments('```\n{"a": [1,],}\n```').args, { a: [1] });
	});

	test('broken JSON: no args, the parser error, the position, the length; not cut off when it does not end early', () => {
		const raw = '{"workflow_id": "wf1" "operations": []}';
		const r = parseToolArguments(raw);
		assert.deepStrictEqual(r.args, {});
		assert.ok(r.problem);
		assert.strictEqual(r.problem!.position, raw.indexOf('"operations"'));
		assert.strictEqual(r.problem!.length, raw.length);
		assert.strictEqual(r.problem!.cutOff, false);
		assert.strictEqual(r.problem!.raw, raw);
		assert.ok(r.problem!.parserError.length > 0);
	});

	test('JSON that ends early is called cut off (also when the provider said nothing)', () => {
		const full = ops(40);
		const raw = full.slice(0, 1500);
		const r = parseToolArguments(raw);
		assert.strictEqual(r.problem!.cutOff, true);
		assert.strictEqual(r.problem!.position, raw.length);
		assert.strictEqual(parseToolArguments('{"a": 1 x', true).problem!.cutOff, true, 'the provider said length');
	});

	test('valid JSON that is not an object is refused', () => {
		const r = parseToolArguments('[1, 2]');
		assert.ok(r.problem?.notObject);
		assert.match(toolArgsErrorForModel('t', r.problem!), /must be one JSON object/);
		assert.ok(parseToolArguments('"text"').problem?.notObject);
	});

	test('findJsonError: valid texts give undefined, positions of common slips', () => {
		for (const ok of ['{}', '[]', '{"a":[1,2.5e3,-0,true,false,null,"x\\n\\u00e9"]}', ' {"a" : {"b": []}} ']) {
			assert.strictEqual(findJsonError(ok), undefined, ok);
		}
		assert.deepStrictEqual(findJsonError('{"a":1,}'), { position: 7, atEnd: false });
		assert.deepStrictEqual(findJsonError('{"a":"x'), { position: 7, atEnd: true });
		assert.deepStrictEqual(findJsonError('{"a":1} x'), { position: 8, atEnd: false });
		assert.deepStrictEqual(findJsonError('{\'a\':1}'), { position: 1, atEnd: false });
	});

	test('the model text: short, the cause, ~60 characters around the position, the length; never the whole text', () => {
		const full = ops(200);
		const raw = full.slice(0, 3000);
		const p = parseToolArguments(raw, true).problem!;
		const text = toolArgsErrorForModel('anyagent_edit_workflow', p);
		assert.match(text, /^Not run: the arguments of this anyagent_edit_workflow call were not valid JSON \(3,000 characters\)/);
		assert.match(text, /Parser error: /);
		assert.match(text, /At character 3,001: …/);
		assert.match(text, /cut off/);
		assert.match(text, /under 15 operations or items per call/);
		assert.ok(text.length < 800, String(text.length));
		assert.ok(!text.includes(raw.slice(0, 200)));
		const around = textAround('a'.repeat(100) + 'X' + 'b'.repeat(100), 100);
		assert.strictEqual(around, `…${'a'.repeat(30)}[HERE]X${'b'.repeat(29)}…`);
		assert.strictEqual(textAround('{"a":\n1', 5), '{"a":[HERE]\\n1');
	});

	test('a broken (not cut off) call says fix the JSON, and no batch advice', () => {
		const text = toolArgsErrorForModel('anyagent_update_ticket', parseToolArguments('{"a" 1}').problem!);
		assert.match(text, /Fix the JSON and call the tool again/);
		assert.ok(!/cut off/.test(text));
	});

	test('the plain sentence for the user', () => {
		assert.strictEqual(toolArgsProblemSummary(parseToolArguments(ops(2000).slice(0, 12345)).problem!), 'The AI\'s tool request was not valid JSON (cut off at 12,345 characters)');
		assert.strictEqual(toolArgsProblemSummary(parseToolArguments('{"a" 1}').problem!), 'The AI\'s tool request was not valid JSON (error at character 6 of 7)');
		assert.strictEqual(toolArgsProblemSummary(parseToolArguments('[1]').problem!), 'The AI\'s tool request was not a JSON object');
	});

	test('coerceArgsToSchema: a list / object sent as a JSON string is taken; strings stay strings; nothing else is guessed', () => {
		const schema = { type: 'object', properties: { operations: { type: 'array' }, config: { type: 'object' }, label: { type: 'string' }, either: { type: ['string', 'array'] }, many: { anyOf: [{ type: 'array' }, { type: 'null' }] } } };
		const r = coerceArgsToSchema({ operations: '[{"op":"add_node"},]', config: ' {"a":1}', label: '[x]', either: '[1]', many: '[2]' }, schema);
		assert.deepStrictEqual(r.args, { operations: [{ op: 'add_node' }], config: { a: 1 }, label: '[x]', either: '[1]', many: [2] });
		assert.deepStrictEqual(r.repairs, ['"operations" was a JSON string', '"config" was a JSON string', '"many" was a JSON string']);
		// wrong type or not JSON: unchanged (same object)
		const same = { operations: '{"a":1}', config: '[1]' };
		assert.strictEqual(coerceArgsToSchema(same, schema).args, same);
		const broken = { operations: '[{"a":' };
		assert.strictEqual(coerceArgsToSchema(broken, schema).args, broken);
		assert.strictEqual(coerceArgsToSchema(broken, undefined).args, broken);
	});
});

suite('CI-175 tool arguments in the agent loop (every provider)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const KEY = 'sk-test-secret-key-1234567890';
	const providers: Record<string, IAgentLoopProvider> = {
		openai: { providerId: 'custom-openai', model: 'qwen3.7-flash', apiKey: KEY, baseUrl: 'http://127.0.0.1:1/v1' },
		anthropic: { providerId: 'anthropic', model: 'claude-opus-5-5', apiKey: KEY },
	};
	const tools = [{ name: 'anyagent_edit_workflow', description: 'edit', inputSchema: { type: 'object', properties: { workflow_id: { type: 'string' }, operations: { type: 'array', items: { type: 'object' } } } } }];
	const run = async (provider: IAgentLoopProvider, replies: ScriptedReply[] | ((req: { url: string }, n: number) => ScriptedReply)) => {
		const transport = new FakeLlmTransport(replies as ScriptedReply[]);
		const events: AgentLoopEvent[] = [];
		const calls: IAgentToolCall[] = [];
		const req: IAgentLoopRequest = { provider, systemPrompt: 'SYS', userMessage: 'GOAL', tools, effort: 'default' as AgentEffort, maxSteps: 10 };
		const result = await runAgentLoop(transport, req, {
			invokeTool: async c => {
				calls.push(c);
				const list = c.args.operations;
				return Array.isArray(list) && list.length ? { text: `{"success":true,"applied":${list.length}}` } : { text: '{"success":false,"error":"\\"operations\\" must be a non-empty list"}', isError: true };
			},
			onEvent: e => events.push(e)
		}, CancellationToken.None);
		return { result, transport, events, calls };
	};
	const good = JSON.stringify({ workflow_id: 'wf1', operations: [{ op: 'add_node', id: 'a' }] });
	const big = JSON.stringify({ workflow_id: 'wf1', operations: Array.from({ length: 50 }, (_, i) => ({ op: 'add_node', id: `n${i}`, label: `A step with a long label ${i}` })) });

	for (const name of ['openai', 'anthropic']) {
		test(`${name}: broken args are not run; the model gets the real cause; its corrected call runs`, async () => {
			const raw = '{"workflow_id": "wf1", "operations": [{"op": "add_node" "id": "a"}]}';
			const { result, transport, events, calls } = await run(providers[name], [
				{ tools: [{ name: 'anyagent_edit_workflow', args: {}, rawArgs: raw }] },
				{ tools: [{ name: 'anyagent_edit_workflow', args: JSON.parse(good) }] },
				{ text: 'Done.' }
			]);
			assert.strictEqual(result.stopReason, 'done');
			assert.strictEqual(calls.length, 1, 'only the good call ran');
			assert.deepStrictEqual(calls[0].args.operations, [{ op: 'add_node', id: 'a' }]);
			const sent = JSON.stringify(transport.requests[1].body);
			assert.match(sent, /Not run: the arguments of this anyagent_edit_workflow call were not valid JSON/);
			assert.match(sent, /Fix the JSON and call the tool again/);
			assert.ok(!sent.includes('non-empty list'));
			assert.ok(!sent.includes('\\"add_node\\" \\"id\\"'), 'the broken text is not sent back');
			const failed = events.find(e => e.kind === 'tool_result' && !!e.call.argsProblem) as Extract<AgentLoopEvent, { kind: 'tool_result' }>;
			assert.ok(failed && failed.outcome.isError);
			assert.strictEqual(failed.call.argsProblem!.raw, raw, 'the raw text stays for the log');
		});

		test(`${name}: output cut off (length / max_tokens): the message says so and asks for smaller batches`, async () => {
			const { transport, calls } = await run(providers[name], [
				{ tools: [{ name: 'anyagent_edit_workflow', args: {}, rawArgs: big.slice(0, 1800) }], cutOff: true },
				{ text: 'ok' }
			]);
			assert.strictEqual(calls.length, 0);
			const sent = JSON.stringify(transport.requests[1].body);
			assert.match(sent, /Your output was cut off/);
			assert.match(sent, /under 15 operations or items per call/);
			assert.match(sent, /1,800 characters/);
		});

		test(`${name}: operations sent as a JSON string, and trailing commas, are accepted`, async () => {
			const { calls } = await run(providers[name], [
				{ tools: [{ name: 'anyagent_edit_workflow', args: { workflow_id: 'wf1', operations: JSON.stringify([{ op: 'add_node', id: 'a' }]) } }] },
				{ tools: [{ name: 'anyagent_edit_workflow', args: {}, rawArgs: '{"workflow_id": "wf1", "operations": [{"op": "add_node", "id": "b",},],}' }] },
				{ text: 'ok' }
			]);
			assert.deepStrictEqual(calls.map(c => c.args.operations), [[{ op: 'add_node', id: 'a' }], [{ op: 'add_node', id: 'b' }]]);
		});
	}

	test('openai: the broken arguments are replayed as {} in the conversation (valid JSON for the provider)', async () => {
		const { transport } = await run(providers.openai, [
			{ tools: [{ name: 'anyagent_edit_workflow', args: {}, rawArgs: '{"a" 1}' }] },
			{ text: 'ok' }
		]);
		const msgs = transport.requests[1].body.messages as { role: string; tool_calls?: { function: { arguments: string } }[] }[];
		assert.strictEqual(msgs.find(m => m.role === 'assistant')!.tool_calls![0].function.arguments, '{}');
	});

	test('responses API: cut off (status incomplete) and broken args are reported, not run', async () => {
		const { transport, calls } = await run(providers.openai, (req, n) => n === 0
			? { status: 400, error: 'This model is only supported in v1/responses and not in v1/chat/completions.' }
			: n === 1 ? { tools: [{ name: 'anyagent_edit_workflow', args: {}, rawArgs: big.slice(0, 900) }], cutOff: true } : { text: 'ok' });
		assert.strictEqual(calls.length, 0);
		const third = transport.requests[2];
		assert.ok(third.url.endsWith('/responses'));
		const input = third.body.input as { type?: string; arguments?: string; output?: string }[];
		assert.strictEqual(input.find(i => i.type === 'function_call')!.arguments, '{}');
		assert.match(input.find(i => i.type === 'function_call_output')!.output!, /Your output was cut off/);
	});

	test('the Agent Central step row shows the plain reason (live and saved)', async () => {
		const { events } = await run(providers.openai, [
			{ tools: [{ name: 'anyagent_edit_workflow', args: {}, rawArgs: big.slice(0, 1234) }], cutOff: true },
			{ text: 'ok' }
		]);
		const progress = new AgentCentralProgress(40);
		events.forEach(e => progress.handle(e));
		progress.finish('done');
		const row = progress.rows.find(r => r.kind === 'tool')!;
		assert.strictEqual(row.state, 'failed');
		assert.strictEqual(progress.rowLabel(row), 'Changing the workflow, not run: The AI\'s tool request was not valid JSON (cut off at 1,234 characters)');
		const saved = AgentCentralProgress.fromRecord(progress.toRecord())!;
		assert.strictEqual(saved.rowLabel(saved.rows.find(r => r.kind === 'tool')!), progress.rowLabel(row));
	});
});
