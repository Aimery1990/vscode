/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { bufferToStream, newWriteableBufferStream, VSBuffer } from '../../../../../base/common/buffer.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { IRequestContext, IRequestOptions } from '../../../../../base/parts/request/common/request.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { chatErrorText, DoneActions, tryAgainQuestion } from '../../../centeredChat/common/agentCentralTryAgain.js';
import { AgentCentralProgress } from '../../../centeredChat/common/agentCentralProgress.js';
import { agentCardStateForWeb } from '../../../anyagentWeb/common/anyagentWebCardRun.js';
import { planAnyAgentWebRequest } from '../../../anyagentWeb/common/anyagentWebRequests.js';
import { explainAiAgentError } from '../../common/aiAgentConfig.js';
import { AgentLoopEvent, IAgentLoopCallbacks, IAgentLoopProvider, IAgentLoopRequest } from '../../common/agentLoop.js';
import { CARD_REACH, CHAT_REACH, IReachState, isModelUnreachable, modelAddress, nextReachWait, reachStatusText, unreachableFrom } from '../../common/modelReach.js';
import { runAgentLoop } from '../../browser/agentLoopEngine.js';
import { ILlmTransport } from '../../browser/llmProviders/llmHttp.js';
import { FakeLlmTransport, ScriptedReply } from './fakeLlmTransport.js';

const RESET = 'net::ERR_CONNECTION_RESET';
const KEY = 'sk-test-secret-key-1234567890';

/** Fails the calls listed in `errors` (by request number), else answers from the script. */
class FlakyTransport implements ILlmTransport {
	calls = 0;
	readonly inner: FakeLlmTransport;
	constructor(replies: ScriptedReply[], private readonly errors: Readonly<Record<number, string>>) { this.inner = new FakeLlmTransport(replies); }
	request(options: IRequestOptions, token: CancellationToken): Promise<IRequestContext> {
		const error = this.errors[this.calls++];
		return error ? Promise.reject(new Error(error)) : this.inner.request(options, token);
	}
}

suite('UI-212 a model that cannot be reached', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const provider: IAgentLoopProvider = { providerId: 'custom-openai', model: 'qwen-local', apiKey: KEY, baseUrl: 'http://127.0.0.1:1/v1' };
	const quick = { waitsMs: [1, 1, 1], maxMs: 10000 };
	const run = async (transport: ILlmTransport, over: Partial<IAgentLoopRequest> = {}, extra: Partial<IAgentLoopCallbacks> = {}, token: CancellationToken = CancellationToken.None) => {
		const events: AgentLoopEvent[] = [];
		const ran: string[] = [];
		const result = await runAgentLoop(transport, {
			provider, systemPrompt: 'SYS', userMessage: 'Q', effort: 'default', maxSteps: 10, reach: quick,
			tools: [{ name: 'anyagent_update_ticket', description: 'w', inputSchema: { type: 'object', properties: {} } }], ...over
		}, { invokeTool: async c => { ran.push(c.name); return { text: 'ok' }; }, onEvent: e => { events.push(e); }, ...extra }, token);
		return { result, events, ran, reach: events.flatMap(e => e.kind === 'reach' ? [e.reach.state] : []) };
	};
	const change: ScriptedReply = { tools: [{ name: 'anyagent_update_ticket', args: { a: 1 } }] };

	test('reset, refused, timed out, then it answers: the same call again, the tool runs once, the text comes once', async () => {
		const t = new FlakyTransport([change, { text: 'Done.' }], { 1: RESET, 2: 'net::ERR_CONNECTION_REFUSED', 3: 'net::ERR_CONNECTION_TIMED_OUT' });
		const { result, events, ran, reach } = await run(t);
		assert.deepStrictEqual([result.stopReason, result.finalText, result.steps, t.calls, ran], ['done', 'Done.', 2, 5, ['anyagent_update_ticket']]);
		assert.deepStrictEqual(reach, ['waiting', 'trying', 'waiting', 'trying', 'waiting', 'trying', 'reached']);
		assert.strictEqual(events.flatMap(e => e.kind === 'text_delta' ? [e.text] : []).join(''), 'Done.');
		assert.deepStrictEqual(t.inner.requests.map(r => (r.body.messages as unknown[]).length), [2, 4]);
	});

	test('it stays away: one plain sentence with the model and its address, then the original error unchanged; no key', async () => {
		const { result, reach } = await run(new FlakyTransport([], { 0: RESET, 1: RESET, 2: RESET, 3: `${RESET} ${KEY}` }));
		assert.deepStrictEqual([result.stopReason, result.unreachable, reach[reach.length - 1]], ['error', true, 'gave_up']);
		const { sentence, original } = explainAiAgentError(result.stopReason, result.error);
		assert.strictEqual(sentence, 'Could not reach the model "qwen-local" (http://127.0.0.1:1/v1): its service may be off or restarting.');
		assert.ok(original?.startsWith(RESET) && !result.error?.includes(KEY));
		assert.strictEqual(unreachableFrom(result)?.sentence, sentence);
		assert.strictEqual(chatErrorText(unreachableFrom({ unreachable: true, error: `S.\n\nOriginal error: ${RESET}` })), `\n\n**Error:** S.\n\nOriginal error:\n\n\`\`\`\n${RESET}\n\`\`\``);
		assert.strictEqual(chatErrorText(new Error('other')), '\n\n**Error:** other');
	});

	test('the plan call: tried again too; when the model stays away the run ends there, not after a second round', async () => {
		const t = new FlakyTransport([], Object.fromEntries([...Array(20).keys()].map(i => [i, RESET])));
		const { result } = await run(t, { intent: { request: 'Q' } });
		assert.deepStrictEqual([result.unreachable, result.steps, t.calls], [true, 0, 4]);
	});

	/** Sends the first part of a stream, then the connection breaks (`times`), else the whole of it. */
	const breaksOff = (stream: readonly object[], parts: number, times: number) => {
		const asked: string[] = [];
		const line = (e: object) => VSBuffer.fromString(`data: ${JSON.stringify(e)}\n\n`);
		const transport: ILlmTransport = {
			request: async o => {
				asked.push(o.data ?? '');
				const broken = asked.length <= times;
				const reply = newWriteableBufferStream();
				stream.slice(0, broken ? parts : undefined).forEach(e => { reply.write(line(e)); });
				setTimeout(() => {
					if (broken) {
						reply.error(new Error(RESET));
					}
					reply.end();
				}, 1);
				return { res: { statusCode: 200, headers: {} }, stream: reply };
			}
		};
		return { transport, asked };
	};
	const chat = (delta: object, end?: string) => ({ choices: [{ delta, ...(end ? { finish_reason: end } : {}) }] });

	test('AI-37: a reply that breaks off in the middle is dropped and the same request sent again; with every kind of model', async () => {
		const kinds: [IAgentLoopProvider, object[], number][] = [
			[provider, [chat({ reasoning: 'Let me think.' }), chat({ content: 'Half an ans' }), chat({ content: 'wer.' }), chat({ tool_calls: [{ index: 0, id: 'c1', function: { name: 'anyagent_update_ticket', arguments: '{"a":1}' } }] }, 'tool_calls')], 3],
			[{ providerId: 'anthropic', model: 'claude', apiKey: KEY }, [
				{ type: 'message_start', message: {} },
				{ type: 'content_block_start', content_block: { type: 'text', text: '' } }, { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Half an ans' } },
				{ type: 'content_block_delta', delta: { type: 'text_delta', text: 'wer.' } }, { type: 'content_block_stop' },
				{ type: 'content_block_start', content_block: { type: 'tool_use', id: 'c1', name: 'anyagent_update_ticket' } }, { type: 'content_block_delta', delta: { type: 'input_json_delta', partial_json: '{"a":1}' } }, { type: 'content_block_stop' },
				{ type: 'message_delta', delta: { stop_reason: 'tool_use' } }
			], 8],
			[{ providerId: 'gemini', model: 'gemini', apiKey: KEY }, [
				{ candidates: [{ content: { parts: [{ text: 'Half an ans' }] } }] }, { candidates: [{ content: { parts: [{ text: 'wer.' }] } }] },
				{ candidates: [{ content: { parts: [{ functionCall: { name: 'anyagent_update_ticket', args: { a: 1 } } }] } }] }
			], 2]
		];
		for (const [of, stream, parts] of kinds) {
			const { transport, asked } = breaksOff(stream, parts, 2);
			const { events, ran, reach } = await run(transport, { provider: of, maxSteps: 1 });
			// what is left is the last try alone: its words, one call
			let words = '';
			for (const e of events) {
				words = e.kind === 'reply_dropped' ? '' : e.kind === 'text_delta' ? words + e.text : words;
			}
			assert.deepStrictEqual([words, ran, events.filter(e => e.kind === 'reply_dropped').length, reach], ['Half an answer.', ['anyagent_update_ticket'], 2, ['waiting', 'trying', 'reached', 'waiting', 'trying', 'reached']], of.providerId);
			assert.deepStrictEqual([asked.length, new Set(asked).size], [3, 1], of.providerId);
		}
	});

	test('AI-37: it breaks off again and again: the tries have an end, then the plain sentence and the error as it came', async () => {
		const { transport, asked } = breaksOff([chat({ content: 'Half an ans' }), chat({ content: 'wer.' }, 'stop')], 1, 99);
		const { result, reach } = await run(transport);
		assert.deepStrictEqual([asked.length, result.unreachable, reach.at(-1)], [4, true, 'gave_up']);
		assert.ok(result.error?.endsWith(`Original error: ${RESET}`));
	});

	test('AI-37: it says that it answers again with the first word, not when the whole reply is there', async () => {
		const { transport } = breaksOff([chat({ content: 'Half an ans' }), chat({ content: 'wer.' }, 'stop')], 0, 1);
		const { events } = await run(transport);
		const at = (is: (e: AgentLoopEvent) => boolean) => events.findIndex(is);
		const reached = at(e => e.kind === 'reach' && e.reach.state === 'reached');
		assert.ok(reached > 0 && reached < at(e => e.kind === 'text_delta'), JSON.stringify(events.map(e => e.kind)));
		assert.strictEqual(events.filter(e => e.kind === 'reach' && e.reach.state === 'reached').length, 1);
	});

	test('AI-37: the server says in the reply that it broke off: the half reply is dropped and asked for again, but not when the request is wrong', async () => {
		const kinds: [IAgentLoopProvider, object, object][] = [
			[provider, chat({ content: 'Half an ans' }), chat({ content: 'Whole.' }, 'stop')],
			[{ providerId: 'gemini', model: 'gemini', apiKey: KEY }, { candidates: [{ content: { parts: [{ text: 'Half an ans' }] } }] }, { candidates: [{ content: { parts: [{ text: 'Whole.' }] } }] }]
		];
		for (const [of, half, whole] of kinds) {
			for (const [error, tries] of [[{ message: 'EngineCore died', code: 500 }, 2], ['EngineCore died', 2], [{ message: 'EngineCore died', code: 400 }, 1],
			[{ message: 'EngineCore died', code: 'server_error', type: 'server_error' }, 2], [{ message: 'EngineCore died', type: 'invalid_request_error', code: '' }, 1], [{ message: 'EngineCore died', code: 'data_inspection_failed' }, 1], [{ message: 'EngineCore died', code: 'context_length_exceeded' }, 1]] as const) {
				let asked = 0;
				const { result, events } = await run({ request: async () => ({ res: { statusCode: 200, headers: {} }, stream: bufferToStream(VSBuffer.fromString((++asked === 1 ? [half, { error }] : [whole]).map(e => `data: ${JSON.stringify(e)}\n\n`).join('') + 'data: [DONE]\n\n')) }) }, { provider: of });
				assert.deepStrictEqual([asked, events.filter(e => e.kind === 'reply_dropped').length], [tries, tries - 1], of.providerId);
				assert.ok(tries === 1 ? result.error?.includes('EngineCore died') && result.stopReason === 'error' : result.finalText === 'Whole.', JSON.stringify([result.error, result.finalText]));
			}
		}
	});

	test('AI-37: a field for errors that says nothing, and an error after the end of the reply: it is whole', async () => {
		const says = async (...parts: object[]) => {
			let asked = 0;
			const { result } = await run({ request: async () => ({ res: { statusCode: 200, headers: {} }, stream: bufferToStream(VSBuffer.fromString((asked++, parts).map(e => `data: ${JSON.stringify(e)}\n\n`).join('') + 'data: [DONE]\n\n')) }) });
			return [result.finalText, asked];
		};
		for (const error of [{}, null, '', ' ', { message: '', type: '', param: '', code: null }, { code: 0, message: '' }]) {
			assert.deepStrictEqual(await says({ ...chat({ content: 'Whole' }), error }, { ...chat({ content: '.' }, 'stop'), error }), ['Whole.', 1], JSON.stringify(error));
		}
		assert.deepStrictEqual(await says(chat({ content: 'Whole.' }, 'stop'), { error: { message: 'No count of the tokens', code: 500 } }), ['Whole.', 1]);
		assert.deepStrictEqual(await says(chat({ content: 'Half' }), { ...chat({ content: '' }, 'error'), error: { message: 'The provider is gone', code: 502 } }), ['', 4]);
	});

	test('AI-37: the plan broke off: nothing of a step is dropped', async () => {
		const plan = JSON.stringify({ items: [{ title: 'One' }] });
		const { transport } = breaksOff([chat({ content: plan.slice(0, 9) }), chat({ content: plan.slice(9) }, 'stop')], 1, 1);
		const { events } = await run(transport, { intent: { request: 'Q' }, maxSteps: 1 });
		assert.deepStrictEqual(events.filter(e => e.kind === 'reply_dropped'), []);
	});

	test('AI-37: a letter that is cut between two pieces arrives whole', async () => {
		// allow-any-unicode-next-line
		const bytes = VSBuffer.fromString(`data: ${JSON.stringify(chat({ content: '写完了 ✓' }, 'stop'))}\n\n`);
		const { result } = await run({
			request: async () => {
				const stream = newWriteableBufferStream();
				for (let i = 0; i < bytes.byteLength; i++) {
					stream.write(bytes.slice(i, i + 1));
				}
				stream.end();
				return { res: { statusCode: 200, headers: {} }, stream };
			}
		});
		// allow-any-unicode-next-line
		assert.strictEqual(result.finalText, '写完了 ✓');
	});

	test('AI-37: thoughts are no answer yet: a line lost after them, or after thoughts that used up the reply, is tried again', async () => {
		for (const name of ['reasoning', 'reasoning_content']) {
			const t = new FlakyTransport([{ thinking: 'Let me think', thinkingAs: [name], cutOff: true }, { thinking: 'Short', thinkingAs: [name], text: 'Done.' }], { 1: RESET });
			const { result, reach, events } = await run(t, { provider: { ...provider, model: 'gpt-5.2' }, effort: 'high' });
			assert.deepStrictEqual([result.stopReason, result.finalText, t.calls, reach], ['done', 'Done.', 3, ['waiting', 'trying', 'reached']], name);
			assert.strictEqual(events.flatMap(e => e.kind === 'thinking' ? [e.text] : []).join(''), 'Let me think\n\nShort', 'the thoughts of two tries are not one sentence');
		}
	});

	test('a server that is still loading (HTTP 503) is waited for; other errors end the run at once; no policy: as before', async () => {
		let calls = 0;
		const loading = (status: number, body: string): ILlmTransport => ({ request: async () => { calls++; return { res: { statusCode: status, headers: {} }, stream: bufferToStream(VSBuffer.fromString(body)) }; } });
		const busy = await run(loading(503, '{"error":{"message":"Loading model"}}'));
		assert.strictEqual(calls, 4);
		assert.match(busy.result.error ?? '', /^No answer from the model "qwen-local" \(http:\/\/127\.0\.0\.1:1\/v1\): its service may be off, busy or restarting\.\n\nOriginal error: HTTP 503 .*Loading model/);
		calls = 0;
		const refused = await run(loading(401, '{"error":{"message":"bad key"}}'));
		assert.deepStrictEqual([calls, refused.result.unreachable, refused.reach], [1, undefined, []]);
		const plain = await run(new FlakyTransport([], { 0: RESET }), { reach: undefined });
		assert.deepStrictEqual([plain.result.error, plain.result.unreachable, plain.reach], [RESET, undefined, []]);
	});

	test('Stop ends the wait at once', async () => {
		const cts = new CancellationTokenSource();
		const started = Date.now();
		const { result } = await run(new FlakyTransport([], { 0: RESET }), { reach: { waitsMs: [60000], maxMs: 100000 } }, { onEvent: e => { if (e.kind === 'reach') { setTimeout(() => cts.cancel(), 5); } } }, cts.token);
		assert.ok(result.stopReason === 'cancelled' && Date.now() - started < 5000);
		cts.dispose();
	});

	test('how long: the chat about half a minute, the card up to 15 minutes', () => {
		const tries = (policy: typeof CHAT_REACH) => { let n = 0, at = 0; for (let w = nextReachWait(policy, 1, 0); w !== undefined; w = nextReachWait(policy, ++n + 1, at)) { at += w; } return [n, at]; };
		assert.deepStrictEqual(tries(CHAT_REACH), [5, 30000]);
		const [n, at] = tries(CARD_REACH);
		assert.ok(n > 25 && at > 14 * 60000 && at <= 15 * 60000);
	});

	test('which errors count, and the address without a password', () => {
		for (const e of [RESET, 'net::ERR_EMPTY_RESPONSE', 'net::ERR_NAME_NOT_RESOLVED', 'connect ECONNREFUSED 127.0.0.1:9', 'Failed to fetch', 'Fetch timeout: 60000ms', 'Offline']) {
			assert.ok(isModelUnreachable(e), e);
		}
		for (const e of ['net::ERR_CERT_AUTHORITY_INVALID', 'The AI Agent has no goal.', 'Unexpected token']) {
			assert.ok(!isModelUnreachable(e), e);
		}
		assert.ok(!isModelUnreachable(RESET, 400));
		assert.strictEqual(modelAddress({ providerId: 'custom-openai', baseUrl: 'http://me:secret@box:8000/v1/?key=abc' }), 'http://box:8000/v1');
	});

	test('AI-81: what a call that failed cost counts in Agent Central, but its step has no reply yet', () => {
		const p = new AgentCentralProgress(10, () => 1000);
		const used = (failed?: true): AgentLoopEvent => ({ kind: 'usage', step: 1, usage: { input: 100, output: 10 }, total: { input: 100, output: 10 }, ...(failed ? { failed } : {}) });
		const state = () => p.toWeb().rows.map(r => r.state);
		p.handle({ kind: 'step_start', step: 1 });
		p.handle(used(true));
		assert.deepStrictEqual(state(), ['running']);
		p.handle(used());
		assert.deepStrictEqual(state(), ['ok']);
	});

	test('the status line and the step row of a chat answer, on the computer and the website', () => {
		let now = 1000;
		const p = new AgentCentralProgress(10, () => now);
		const reach = (state: IReachState['state'], nextAt?: number): AgentLoopEvent => ({ kind: 'reach', step: 1, reach: { state, what: 'Could not reach the model "m" (http://x)', error: RESET, failed: 1, since: 1000, ...(nextAt ? { nextAt } : {}) } });
		p.handle({ kind: 'step_start', step: 1 });
		p.handle(reach('waiting', 5000));
		assert.strictEqual(p.toWeb().activity, 'Could not reach the model "m" (http://x). Trying again in 4 s.');
		p.handle(reach('trying', 5000));
		now = 5100;
		assert.match(p.activityText(), /Trying again now\.$/);
		now = 20000;
		assert.strictEqual(p.activityText(), 'Tried again. Waiting for the model to answer.');
		p.handle(reach('reached'));
		const row = p.toWeb().rows[1];
		assert.deepStrictEqual([p.toWeb().rows.length, row.state, row.label], [2, 'ok', 'Could not reach the model "m" (http://x) at first. It answers again (after 1 try, 19 s).']);
		assert.ok(row.full_text?.endsWith(`Original error: ${RESET}`));
		assert.strictEqual(p.activityText(), 'Waiting for the model…');
		// AI-37: its replies break off again and again: the same row; once a reply was whole, the next time has its own
		p.handle(reach('waiting', 25_000));
		assert.deepStrictEqual([p.toWeb().rows.length, p.toWeb().rows[1].state], [2, 'running']);
		p.handle(reach('reached'));
		p.handle({ kind: 'usage', step: 1, usage: { input: 1, output: 1 }, total: { input: 1, output: 1 }, model: 'm', byModel: {} });
		p.handle(reach('waiting', 25_000));
		assert.deepStrictEqual(p.toWeb().rows.map(r => r.state), ['ok', 'ok', 'running']);
	});

	test('the phone shows a waiting card', () => {
		const reach: IReachState = { state: 'waiting', what: 'Could not reach the model "m" (http://x)', error: RESET, failed: 2, since: 0, nextAt: Date.now() + 3000 };
		const web = agentCardStateForWeb({ startedAt: 0, maxSteps: 0, step: 1, toolCalls: 0, tokens: 0, text: '', reach }, t => t);
		assert.strictEqual(web.no_model?.error, RESET);
		assert.match(web.no_model.text, /Trying again in 3 s\.$/);
		assert.match(reachStatusText({ ...reach, nextAt: 1 }, 5), /Trying again now\.$/);
	});

	test('Try again: only for the last answer; an action already done is not done twice', () => {
		const user = { id: 'u', role: 'user' as const };
		const failed = { id: 'a', role: 'assistant' as const, tryAgain: 1 as const };
		const ranTools = { id: 'a', role: 'assistant' as const, tryAgain: 2 as const };
		assert.strictEqual(tryAgainQuestion([user, failed], 'a', false), 0);
		assert.strictEqual(tryAgainQuestion([user, ranTools], 'a', false), undefined);
		assert.strictEqual(tryAgainQuestion([user, { id: 'b', role: 'assistant' }, ranTools], 'a', true), 0);
		assert.strictEqual(tryAgainQuestion([user, failed, user], 'a', false), undefined);
		assert.strictEqual(tryAgainQuestion([user, { id: 'a', role: 'assistant' }], 'a', true), undefined);
		const done = new DoneActions([
			{ name: 'anyagent_create_ticket', args: { title: 'x' }, text: 'DEMO-0001' }, { name: 'anyagent_read_file', args: { path: 'p' }, text: 'old' },
			{ name: 'anyagent_run_command', args: { command: 'c' }, text: 'ran' }, { name: 'anyagent_update_ticket', args: {}, text: 'no', isError: true }
		]);
		assert.match(done.take({ name: 'anyagent_create_ticket', args: { title: 'x' } }) ?? '', /already done[\s\S]*DEMO-0001$/);
		assert.strictEqual(done.take({ name: 'anyagent_create_ticket', args: { title: 'x' } }), undefined);
		assert.ok(done.take({ name: 'anyagent_run_command', args: { command: 'c' } }));
		assert.strictEqual(done.take({ name: 'anyagent_read_file', args: { path: 'p' } }), undefined);
		assert.strictEqual(done.take({ name: 'anyagent_update_ticket', args: {} }), undefined);
		assert.deepStrictEqual(planAnyAgentWebRequest('chat.send', { session_id: 's', try_again: 'a' }), { kind: 'chatTryAgain', sessionId: 's', messageId: 'a' });
		assert.strictEqual(planAnyAgentWebRequest('chat.send', { try_again: 'a' }).kind, 'error');
	});
});
