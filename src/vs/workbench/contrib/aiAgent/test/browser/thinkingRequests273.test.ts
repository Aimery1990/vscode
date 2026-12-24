/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { bufferToStream, VSBuffer } from '../../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { IRequestContext, IRequestOptions } from '../../../../../base/parts/request/common/request.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ModelLevelTableLoader } from '../../browser/modelLevels.contribution.js';
import { runAgentLoop } from '../../browser/agentLoopEngine.js';
import { bindThinkingSelect } from '../../browser/thinkingSelect.js';
import { AgentEffort, IAgentLoopProvider } from '../../common/agentLoop.js';
import { parseModelLevelTable } from '../../common/thinkingLevels.js';
import { thinkingMemory, ThinkingMemory } from '../../common/thinkingMemory.js';
import { BUILT_IN_MODEL_LEVELS } from '../../common/builtInModelLevels.js';
import { FakeLlmTransport, ScriptedReply } from './fakeLlmTransport.js';

const EXPLAINING = /does not know|not known|unknown model|no thinking setting|levels/i;

suite('CI-273 thinking levels: requests, control and table', () => {
	ensureNoDisposablesAreLeakedInTestSuite();
	const builtIn = parseModelLevelTable(BUILT_IN_MODEL_LEVELS)!;

	teardown(() => {
		thinkingMemory.attach(undefined);
		thinkingMemory.setTable(builtIn);
	});

	const provider = (model: string, port: number, providerId = 'custom-openai'): IAgentLoopProvider => ({ providerId, model, apiKey: 'sk-test', ...(providerId === 'custom-openai' ? { baseUrl: `http://127.0.0.1:${port}/v1` } : {}) });
	const run = async (p: IAgentLoopProvider, effort: AgentEffort, replies: ScriptedReply[]) => {
		const transport = new FakeLlmTransport(replies);
		const result = await runAgentLoop(transport, { provider: p, systemPrompt: 'SYS', userMessage: 'Q', tools: [], effort, maxSteps: 3 }, { invokeTool: async () => ({ text: '' }) }, CancellationToken.None);
		return { result, bodies: transport.requests.map(r => r.body) };
	};

	test('a refused level: the listed ones are used in the same request, the next run starts with them, no error is shown', async () => {
		const p = provider('gpu-llm', 101);
		const refuse = { status: 400, error: 'unsupported Qwen5 reasoning_effort "xhigh"; expected max, medium, low, or off' };
		const first = await run(p, 'high', [refuse, { text: 'answer' }]);
		assert.deepStrictEqual(first.bodies.map(b => b.reasoning_effort), ['xhigh', 'max']);
		assert.strictEqual(first.result.stopReason, 'done');
		assert.strictEqual(first.result.finalText, 'answer');
		assert.deepStrictEqual(first.result.notices, []);
		const second = await run(p, 'medium', [{ text: 'answer' }]);
		assert.deepStrictEqual(second.bodies.map(b => b.reasoning_effort), ['medium']);
	});

	test('a refusal without a list: the same request without the setting, then the model is unknown (one request, nothing sent)', async () => {
		const p = provider('gpu-llm', 102);
		const first = await run(p, 'low', [{ status: 400, error: 'Unrecognized request argument supplied: reasoning_effort' }, { text: 'answer' }]);
		assert.deepStrictEqual(first.bodies.map(b => b.reasoning_effort), ['low', undefined]);
		assert.deepStrictEqual([first.result.stopReason, first.result.notices], ['done', []]);
		const second = await run(p, 'high', [{ text: 'answer' }]);
		assert.strictEqual(second.bodies.length, 1);
		assert.ok(!/reasoning|thinking|effort/.test(JSON.stringify(second.bodies[0])));
	});

	test('Claude and Gemini: a refused level is corrected the same way', async () => {
		const c = await run(provider('claude-opus-5-6', 0, 'anthropic'), 'high', [{ status: 400, error: 'output_config.effort: Input should be \'low\', \'medium\' or \'high\'' }, { text: 'ok' }]);
		assert.deepStrictEqual(c.bodies.map(b => (b.output_config as { effort: string }).effort), ['max', 'high']);
		assert.ok(c.bodies.every(b => Number(b.max_tokens) >= 64_000), 'room for the answer beside the thinking');
	});

	test('thinking that used up the output limit: asked once more with the lowest strength, never an empty answer', async () => {
		const { bodies, result } = await run(provider('gpu-llm', 103), 'high', [{ thinking: 'long', cutOff: true }, { text: 'answer' }]);
		assert.deepStrictEqual(bodies.map(b => b.reasoning_effort), ['xhigh', 'low']);
		assert.strictEqual(result.finalText, 'answer');
	});

	// ----- the control -----

	const control = (model: () => string, value: () => string | undefined, set: (v: string) => void = () => { }) => {
		const select = mainWindow.document.createElement('select');
		const hint = mainWindow.document.createElement('div');
		const bound = bindThinkingSelect(select, hint, { value, target: () => ({ providerId: 'custom-openai', baseUrl: 'http://127.0.0.1:104/v1', model: model() }), withTools: false, set });
		return { select, hint, bound, options: () => [...select.options].map(o => o.text) };
	};

	test('unknown model: greyed out with only "Model default", no sentence and no tooltip; the saved value comes back; a new table unlocks it', () => {
		let model = 'gpu-llm';
		const c = control(() => model, () => 'high');
		assert.deepStrictEqual([c.select.disabled, c.select.value, c.options()], [false, 'high', ['Quick', 'Standard', 'Deep']]);
		assert.ok(c.select.title.includes('Deep uses this model\'s "xhigh".'));
		assert.strictEqual(c.hint.textContent, 'Deep uses this model\'s "xhigh".');
		model = 'their-model';
		c.bound.refresh();
		assert.deepStrictEqual([c.select.disabled, c.options(), c.select.title, c.hint.textContent, c.hint.style.display], [true, ['Model default'], '', '', 'none']);
		assert.ok(!EXPLAINING.test(c.select.outerHTML + c.hint.outerHTML));
		model = 'gpu-llm';
		c.bound.refresh();
		assert.deepStrictEqual([c.select.disabled, c.select.value], [false, 'high']);
		model = 'their-model';
		c.bound.refresh();
		thinkingMemory.setTable(parseModelLevelTable({ schema: 1, version: 'with-it', rows: [{ provider: 'custom', model: 'their-model', levels: ['low', 'high', 'max'] }] })!);
		assert.deepStrictEqual([c.select.disabled, c.select.value, c.hint.textContent], [false, 'high', 'Deep uses this model\'s "max".']);
	});

	test('an older card without a value shows "Model default" until another one is chosen', () => {
		let saved: string | undefined;
		const c = control(() => 'gpu-llm', () => saved, v => { saved = v; });
		assert.deepStrictEqual([c.select.value, c.options()], ['default', ['Model default', 'Quick', 'Standard', 'Deep']]);
		c.select.value = 'low';
		c.select.dispatchEvent(new mainWindow.Event('change'));
		assert.deepStrictEqual([saved, c.options()], ['low', ['Quick', 'Standard', 'Deep']]);
	});

	// ----- the table of our server -----

	const rows = (deep: string) => [{ provider: 'custom', model: 'gpu-llm', levels: ['low', 'high', 'xhigh', 'max'], deep }];
	const good = (version: string, deep: string) => JSON.stringify({ schema: 1, version, rows: rows(deep) });
	interface IServer { status: number; text: string; etag?: string; hang?: boolean }
	const loader = (server: IServer, saved?: string, timeoutMs = 50) => {
		const memory = new ThinkingMemory();
		const seen: IRequestOptions[] = [];
		const kept = { text: saved };
		const l = new ModelLevelTableLoader({
			request: async (options: IRequestOptions, token: CancellationToken): Promise<IRequestContext> => {
				seen.push(options);
				if (server.hang) {
					await new Promise<void>(r => { const d = token.onCancellationRequested(() => { d.dispose(); r(); }); });
					throw new Error('cancelled');
				}
				const same = !!server.etag && options.headers?.['If-None-Match'] === server.etag;
				return { res: { statusCode: same ? 304 : server.status, headers: server.etag ? { etag: server.etag } : {} }, stream: bufferToStream(VSBuffer.fromString(same ? '' : server.text)) };
			}
		}, () => 'http://127.0.0.1:1/anyagent/', { load: () => kept.text, save: t => { kept.text = t; } }, memory, () => { }, timeoutMs);
		return { l, memory, seen, kept };
	};

	test('start: the new table is used and kept; not changed: 304 and nothing happens; a new version is used at once', async () => {
		const server: IServer = { status: 200, text: good('n1', 'xhigh'), etag: '"n1"' };
		const t = loader(server);
		await t.l.refresh();
		assert.strictEqual(t.memory.tableVersion, 'n1');
		await t.l.refresh();
		assert.strictEqual(t.seen[1].headers?.['If-None-Match'], '"n1"');
		Object.assign(server, { text: good('n2', 'max'), etag: '"n2"' });
		await Promise.all([t.l.refresh(), t.l.refresh(), t.l.refresh()]);
		assert.strictEqual(t.seen.length, 3, 'requests at the same time are one');
		assert.strictEqual(t.memory.tableVersion, 'n2');
		// after a restart without the server: the kept copy
		const offline = loader({ status: 500, text: '' }, t.kept.text);
		await offline.l.refresh();
		assert.strictEqual(offline.memory.tableVersion, 'n2');
	});

	test('no server and no kept copy: the built-in table; a broken or huge table: the last good one stays', async () => {
		const offline = loader({ status: 503, text: '' });
		await offline.l.refresh();
		assert.strictEqual(offline.memory.tableVersion, builtIn.version);
		const server: IServer = { status: 200, text: good('n1', 'max') };
		const t = loader(server);
		await t.l.refresh();
		for (const text of ['{"schema":1,"version":"n2","rows":[{"provider":"custom"}]}', '<html>', `${good('n3', 'max')}${' '.repeat(300_000)}`]) {
			server.text = text;
			await t.l.refresh();
			assert.strictEqual(t.memory.tableVersion, 'n1');
			assert.ok(t.kept.text!.includes('n1'));
		}
		const brokenCopy = loader({ status: 503, text: '' }, '{"etag":"x","text":"nope"}');
		assert.strictEqual(brokenCopy.memory.tableVersion, builtIn.version);
	});

	test('a slow server is given up after the limit; the request says nothing about the model, address or account', async () => {
		const t = loader({ status: 200, text: '', hang: true });
		await t.l.refresh();
		assert.strictEqual(t.memory.tableVersion, builtIn.version);
		assert.strictEqual(t.seen[0].url, 'http://127.0.0.1:1/anyagent/api/model-levels?schema=1');
		assert.deepStrictEqual(Object.keys(t.seen[0].headers ?? {}), ['Accept']);
		assert.strictEqual(t.seen[0].data, undefined);
	});
});
