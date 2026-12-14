/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AgentEffort, IAgentLoopProvider, IAgentLoopRequest, IAgentToolCall, IAgentToolOutcome } from '../../common/agentLoop.js';
import { AGENT_DEFAULT_INPUT_MAX_CHARS, AGENT_TOOL_RESULT_MAX_CHARS, agentInputCharLimit, compactBlobsForAi, EARLIER_TOOL_RESULT_NOTE, EARLIER_TURN_NOTE, formatToolResultForChat, INPUT_TOO_LONG_MESSAGE, isInputTooLongError, IShrinkableText, prepareToolResultForModel, shrinkToFit } from '../../common/toolResultFit.js';
import { runAgentLoop } from '../../browser/agentLoopEngine.js';
import { FakeLlmTransport, IRecordedRequest, ScriptedReply } from './fakeLlmTransport.js';

/*
 * CI-148 (ANYAG-0643): a 7.4 million character tool result (a template list with an inline audio data URL and cached
 * query rows) went to the model, which refused the request. The cap of one tool result, its note, binary data left out,
 * the whole-request shrink before every model call (also inside one answer), the "input too long" retry and the plain
 * message, and the truthful chat line.
 */

const ALIYUN_400 = 'HTTP 400 Error from ALIBABA CLOUD MODEL STUDIO: <400> InternalError.Algo.InvalidParameter: Range of input length should be [1, 983616]';
const bigBase64 = (n: number) => { let s = ''; const a = 'UklGRrLSJwBXQVZFZm10IBAAAAABAAEAwF0AAIC7AAACABAAZGF0YY7SJwD2'; while (s.length < n) { s += a; } return s.slice(0, n); };

suite('CI-148 tool result cap and request fit', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('a result under the cap is unchanged; a longer one is cut at the cap with a plain note saying how much was cut', () => {
		const small = JSON.stringify({ a: 1, text: 'hello' }, undefined, 2);
		const p0 = prepareToolResultForModel(small);
		assert.strictEqual(p0.text, small);
		assert.strictEqual(p0.cutChars, 0);

		const lines = Array.from({ length: 5000 }, (_, i) => `  "line ${i}": "${'v'.repeat(30)}",`).join('\n');
		const big = `{\n${lines}\n  "end": 1\n}`;
		const p = prepareToolResultForModel(big);
		assert.ok(big.length > AGENT_TOOL_RESULT_MAX_CHARS * 4);
		assert.ok(p.text.length <= AGENT_TOOL_RESULT_MAX_CHARS + 600, String(p.text.length));
		assert.strictEqual(p.cutChars + p.keptChars, big.length);
		assert.ok(p.keptChars > AGENT_TOOL_RESULT_MAX_CHARS * 0.9 && p.keptChars <= AGENT_TOOL_RESULT_MAX_CHARS);
		assert.match(p.text, new RegExp(`\\n\\[truncated: ${p.cutChars} more characters of this tool result were NOT sent to you \\(you received the first ${p.keptChars} of ${big.length} characters\\)\\. Do not assume what the rest contains\\. Ask for less instead`));
		// cut at a line end (no half line before the note)
		assert.match(p.text.slice(0, p.keptChars), /,$/);
		// idempotent: the loop applies the same guard again without changing anything
		assert.strictEqual(prepareToolResultForModel(p.text).text, p.text);
	});

	test('binary data and cached rows are left out of a JSON result and named in omitted_for_ai (other values kept)', () => {
		const audio = `data:audio/wav;base64,${bigBase64(3_500_000)}`;
		const rows = Array.from({ length: 3000 }, (_, i) => ({ id: i, what_to_do: 'x'.repeat(200) }));
		const raw = JSON.stringify({ custom_modules: [{ id: 'listening', fields: [{ id: 'tts', label: 'Speak', type: 'tts', ttsAudioDataUrl: audio, ttsDisplayText: 'Je suis calme.' }] }, { id: 'jobs', fields: [{ id: 't', label: 'Jobs', type: 'table', lastQueryRows: rows, tableSqlQuery: 'SELECT 1' }] }], image: `data:image/png;base64,${bigBase64(5000)}`, blob: bigBase64(10000) }, undefined, 2);
		assert.ok(raw.length > 4_000_000);
		const p = prepareToolResultForModel(raw);
		assert.ok(p.text.length < 3000, String(p.text.length));
		assert.strictEqual(p.cutChars, 0);
		const out = JSON.parse(p.text);
		assert.strictEqual(out.custom_modules[0].fields[0].ttsAudioDataUrl, undefined);
		assert.strictEqual(out.custom_modules[0].fields[0].ttsDisplayText, 'Je suis calme.');
		assert.strictEqual(out.custom_modules[1].fields[0].lastQueryRows, undefined);
		assert.strictEqual(out.custom_modules[1].fields[0].tableSqlQuery, 'SELECT 1');
		assert.match(out.image, /^\[left out: image\/png data URL, 5k characters\]$/);
		assert.match(out.blob, /^\[left out: base64 data, 10k characters\]$/);
		assert.match(out.omitted_for_ai, /inline audio of a Text to Speech card/);
		assert.match(out.omitted_for_ai, /cached rows of the last table query .*\(3000 rows\)/);
		assert.strictEqual(p.omitted.length, 4);
		// ordinary long text (Python, prose) is never mistaken for binary data
		const code = { pythonCode: 'import sys\n'.repeat(500), prose: 'The quick brown fox jumps over the lazy dog. '.repeat(200) };
		assert.deepStrictEqual(compactBlobsForAi(code), code);
		// not JSON: data URLs inside plain text are replaced too
		const text = prepareToolResultForModel(`log line\n${audio.slice(0, 50000)}\nend`);
		assert.match(text.text, /^log line\n\[left out: audio\/wav data URL, 50k characters\]\nend$/);
	});

	test('the chat line says what the AI actually received: all of it, or only the first part', () => {
		const full = prepareToolResultForModel(JSON.stringify({ items: Array.from({ length: 300 }, (_, i) => `item ${i}`) }));
		const shownAll = formatToolResultForChat(full, 2500);
		assert.match(shownAll, /\.\.\. \(\d+ more characters not shown here; the AI received all of it\)$/);
		assert.doesNotMatch(shownAll, /read all of it/);

		const cut = prepareToolResultForModel('y'.repeat(100000));
		const shownCut = formatToolResultForChat(cut, 2500);
		assert.match(shownCut, /The result was too long: the AI received only the first 40000 characters; the remaining 60000 were NOT sent to it/);
		assert.doesNotMatch(shownCut, /received all/);

		const blob = prepareToolResultForModel(JSON.stringify({ a: `data:audio/wav;base64,${bigBase64(5000)}` }));
		assert.match(formatToolResultForChat(blob, 2500), /binary \/ cached data \(1 item\) was left out for the AI/);
		assert.strictEqual(formatToolResultForChat(prepareToolResultForModel('{"ok":true}'), 2500), '{\n  "ok": true\n}');
	});

	test('shrinkToFit: older tool results first, then earlier turns, then the newest tool results; the user message never', () => {
		const mk = (kind: IShrinkableText['kind'], text: string, latest = false) => { const box = { text }; return { box, part: { kind, latest, get: () => box.text, set: (t: string) => { box.text = t; } } as IShrinkableText }; };
		const h1 = mk('history', 'h'.repeat(5000));
		const h2 = mk('history', 'i'.repeat(5000));
		const user = mk('fixed', 'GOAL '.repeat(100));
		const old1 = mk('tool_result', 'o'.repeat(20000));
		const old2 = mk('tool_result', 'p'.repeat(20000));
		const new1 = mk('tool_result', 'n'.repeat(30000), true);
		const parts = [h1.part, h2.part, user.part, old1.part, old2.part, new1.part];

		// enough room after the older tool results are shortened: turns and the newest result stay
		let r = shrinkToFit(parts, 1000, 50000);
		assert.ok(r.fits && r.after <= 50000, JSON.stringify(r));
		assert.strictEqual(old1.box.text, EARLIER_TOOL_RESULT_NOTE);
		assert.strictEqual(old2.box.text, EARLIER_TOOL_RESULT_NOTE);
		assert.strictEqual(h1.box.text.length, 5000);
		assert.strictEqual(new1.box.text.length, 30000);
		assert.strictEqual(r.toolResultsShortened, 2);

		// tighter: the earlier turns go too, oldest first
		r = shrinkToFit(parts, 1000, 37000);
		assert.ok(r.fits, JSON.stringify(r));
		assert.strictEqual(h1.box.text, EARLIER_TURN_NOTE);
		assert.strictEqual(new1.box.text.length, 30000);

		// tighter still: the newest tool result is cut with the note
		r = shrinkToFit(parts, 1000, 12000);
		assert.ok(r.fits && r.after <= 12000, JSON.stringify(r));
		assert.strictEqual(h2.box.text, EARLIER_TURN_NOTE);
		assert.strictEqual(r.latestCut, 1);
		assert.match(new1.box.text, /^n+\n\[truncated: \d+ more characters of this tool result were NOT sent to you/);
		assert.strictEqual(user.box.text, 'GOAL '.repeat(100));

		// the fixed overhead alone is over the limit: reported, never a silent success
		assert.strictEqual(shrinkToFit([mk('fixed', 'x').part], 5000, 1000).fits, false);
	});

	test('the model limit and the "input too long" error texts', () => {
		assert.strictEqual(agentInputCharLimit('aliyun', 'qwen3.8-flash'), AGENT_DEFAULT_INPUT_MAX_CHARS);
		assert.ok(agentInputCharLimit('custom-openai', 'moonshot-v1-8k') < 30000);
		assert.ok(agentInputCharLimit('openai', 'gpt-4-32k') < 100000);
		assert.ok(isInputTooLongError(ALIYUN_400, 400));
		assert.ok(isInputTooLongError('HTTP 400 Error from OPENAI API: This model\'s maximum context length is 128000 tokens. However, your messages resulted in 2000000 tokens.'));
		assert.ok(isInputTooLongError('HTTP 400 Error from ANTHROPIC API: prompt is too long: 250000 tokens > 200000 maximum'));
		assert.ok(isInputTooLongError('HTTP 400 Error from GEMINI API: The input token count (3000000) exceeds the maximum number of tokens allowed (1048576).'));
		assert.ok(isInputTooLongError('', 413));
		assert.ok(!isInputTooLongError('HTTP 401 Error from OPENAI API: Incorrect API key provided'));
		assert.ok(!isInputTooLongError('HTTP 400 Error from OPENAI API: tools is not supported'));
	});
});

suite('CI-148 agent loop keeps every request within the model limit', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const providers: IAgentLoopProvider[] = [
		{ providerId: 'aliyun', model: 'qwen-test', apiKey: 'k', baseUrl: 'http://127.0.0.1:1/v1' },
		{ providerId: 'anthropic', model: 'claude-test', apiKey: 'k' },
		{ providerId: 'gemini', model: 'gemini-test', apiKey: 'k' },
	];
	const tools = [{ name: 'anyagent_list_custom_modules', description: 'list', inputSchema: { type: 'object', properties: {} } }, { name: 'anyagent_get_workflow', description: 'read', inputSchema: { type: 'object', properties: {} } }];
	const req = (provider: IAgentLoopProvider, over: Partial<IAgentLoopRequest> = {}): IAgentLoopRequest => ({ provider, systemPrompt: 'SYS', userMessage: 'Build the workflow', tools, effort: 'default' as AgentEffort, maxSteps: 10, ...over });
	const size = (r: IRecordedRequest) => JSON.stringify(r.body).length;
	/** A scripted model that refuses (with the Aliyun 400) every request over `limit` characters. */
	const limited = (limit: number, script: ScriptedReply[]) => new FakeLlmTransport((r, n) => size(r) > limit ? { status: 400, error: ALIYUN_400 } : (script[n] ?? { text: 'Done.' }));
	const run = (transport: FakeLlmTransport, request: IAgentLoopRequest, invoke: (c: IAgentToolCall) => IAgentToolOutcome) =>
		runAgentLoop(transport, request, { invokeTool: async c => invoke(c) }, CancellationToken.None);

	for (const provider of providers) {
		test(`${provider.providerId}: three tool results of one answer (one of 7 MB) stay under the limit, the answer finishes`, async () => {
			const huge = JSON.stringify({ custom_modules: [{ id: 'x', fields: [{ id: 'tts', ttsAudioDataUrl: `data:audio/wav;base64,${bigBase64(7_000_000)}` }] }], filler: Array.from({ length: 4000 }, (_, i) => `row ${i} ${'z'.repeat(40)}`) });
			const script: ScriptedReply[] = [
				{ tools: [{ name: 'anyagent_list_custom_modules', args: {} }] },
				{ tools: [{ name: 'anyagent_get_workflow', args: {} }] },
				{ tools: [{ name: 'anyagent_get_workflow', args: { again: true } }] },
				{ text: 'Built it.' }
			];
			const transport = new FakeLlmTransport((_r, n) => script[n] ?? { text: 'Built it.' });
			const result = await run(transport, req(provider, { maxInputChars: 120000 }), c => ({ text: c.name === 'anyagent_list_custom_modules' ? huge : JSON.stringify({ canvas: 'w'.repeat(30000) }) }));
			assert.strictEqual(result.stopReason, 'done', result.error);
			assert.strictEqual(result.finalText, 'Built it.');
			for (const r of transport.requests) {
				assert.ok(size(r) <= 120000 + 2000, `request of ${size(r)} characters`);
			}
			const all = JSON.stringify(transport.requests.map(r => r.body));
			assert.ok(!all.includes(bigBase64(5000)), 'the audio never reaches the model');
			assert.match(all, /truncated: \d+ more characters of this tool result were NOT sent to you/);
		});
	}

	test('the provider still says "input too long": one retry with half the input, then it works', async () => {
		const transport = limited(60000, [
			{ tools: [{ name: 'anyagent_get_workflow', args: {} }] },
			{ text: 'unused' }
		]);
		// the loop thinks the model takes 200k (default would be 400k), the provider takes 60k
		const result = await run(transport, req(providers[0], { maxInputChars: 200000, toolResultLimit: 100000 }), () => ({ text: 'q'.repeat(39000) + '\n' + 'r'.repeat(39000) }));
		assert.strictEqual(result.stopReason, 'done', result.error);
		const statuses = transport.requests.map(r => size(r) > 60000 ? 'refused' : 'ok');
		assert.deepStrictEqual(statuses, ['ok', 'refused', 'ok']);
	});

	test('still too long after shortening: a plain message first, then the original HTTP error kept below it', async () => {
		const transport = limited(1000, [{ tools: [{ name: 'anyagent_get_workflow', args: {} }] }]);
		const result = await run(transport, req(providers[0]), () => ({ text: 'x'.repeat(5000) }));
		assert.strictEqual(result.stopReason, 'error');
		assert.ok(result.error!.startsWith(INPUT_TOO_LONG_MESSAGE + '\n\nOriginal error: '), result.error);
		assert.match(result.error!, /983616/);
		// the request with the tool result, then once more with a smaller input, then the message
		assert.deepStrictEqual(transport.requests.map(r => size(r) > 1000 ? 'refused' : 'ok'), ['ok', 'refused', 'refused']);
		assert.ok(size(transport.requests[2]) < size(transport.requests[1]));
	});

	test('refused and nothing left to shorten: the plain message right away (no pointless retry)', async () => {
		const transport = limited(50, []);
		const result = await run(transport, req(providers[0]), () => ({ text: 'x' }));
		assert.ok(result.error!.startsWith(INPUT_TOO_LONG_MESSAGE + '\n\nOriginal error: '), result.error);
		assert.strictEqual(transport.requests.length, 1);
	});

	test('the local limit is only an estimate: a request still over it after shortening is sent, and the provider decides', async () => {
		const transport = new FakeLlmTransport([{ text: 'fine' }]);
		const result = await run(transport, req(providers[0], { systemPrompt: 'S'.repeat(5000), maxInputChars: 1000 }), () => ({ text: 'x' }));
		assert.strictEqual(result.stopReason, 'done');
		assert.strictEqual(transport.requests.length, 1);
	});

	test('earlier turns are shortened before the newest tool result when the request is over the limit', async () => {
		const history = [
			{ role: 'user' as const, text: 'U'.repeat(30000) },
			{ role: 'assistant' as const, text: 'A'.repeat(30000) }
		];
		const transport = new FakeLlmTransport([{ tools: [{ name: 'anyagent_get_workflow', args: {} }] }, { text: 'ok' }]);
		const result = await run(transport, req(providers[0], { history, maxInputChars: 50000 }), () => ({ text: 'T'.repeat(20000) }));
		assert.strictEqual(result.stopReason, 'done', result.error);
		const last = transport.requests[transport.requests.length - 1].body.messages as { role: string; content: string }[];
		assert.strictEqual(last[1].content, EARLIER_TURN_NOTE);
		assert.strictEqual(last.find(m => m.role === 'tool')!.content, 'T'.repeat(20000));
		assert.strictEqual(last[3].content, 'Build the workflow');
	});
});
