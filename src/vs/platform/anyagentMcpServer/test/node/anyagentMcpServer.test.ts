/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { promises as fs, statSync } from 'fs';
import { connect } from 'net';
import { tmpdir } from 'os';
import { PassThrough } from 'stream';
import { timeout } from '../../../../base/common/async.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { join } from '../../../../base/common/path.js';
import { isWindows } from '../../../../base/common/platform.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import { IMcpServerRequest, MCP_SERVER_LINK_FILE } from '../../common/anyagentMcpServer.js';
import { AnyAgentMcpServerMain } from '../../node/anyagentMcpServerMain.js';
import { NOT_REACHED, serveMcp } from '../../node/mcpServe.js';

const TOOL = { name: 'anyagent_list_workspaces', description: 'List', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true, destructiveHint: false } };

suite('AnyAgent MCP server', () => {
	const store = new DisposableStore();
	let dir: string;
	setup(async () => { dir = await fs.mkdtemp(join(tmpdir(), 'mcps-')); });
	teardown(async () => { store.clear(); await timeout(20); await fs.rm(dir, { recursive: true, force: true }); });
	ensureNoDisposablesAreLeakedInTestSuite();

	function app(answer: (r: IMcpServerRequest, main: AnyAgentMcpServerMain) => void): AnyAgentMcpServerMain {
		const main = store.add(new AnyAgentMcpServerMain(dir, { command: 'x', args: [], env: {} }, () => true, new NullLogService()));
		store.add(main.onRequest(r => answer(r, main)));
		return main;
	}

	const answering = (r: IMcpServerRequest, main: AnyAgentMcpServerMain) =>
		void main.respond(r.id, r.tool ? { result: { text: `${r.app}|${r.tool}|${JSON.stringify(r.args)}`, isError: false } } : { tools: [TOOL] });

	function aiApp() {
		const input = new PassThrough(), output = new PassThrough();
		const got: { id?: unknown; method?: string; result?: Record<string, unknown>; error?: { code: number } }[] = [];
		let text = '';
		output.on('data', d => { text += d; const lines = text.split('\n'); text = lines.pop()!; got.push(...lines.map(l => JSON.parse(l))); });
		const done = serveMcp(dir, '1', input, output);
		store.add({ dispose: () => input.end() });
		const send = (m: object) => input.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
		const until = async <T>(find: () => T | undefined): Promise<T> => {
			for (let i = 0; i < 500; i++) {
				const v = find();
				if (v) { return v; }
				await timeout(10);
			}
			throw new Error(`Nothing came. Got: ${JSON.stringify(got)}`);
		};
		let id = 0;
		const ask = (method: string, params: object = {}) => { const n = ++id; send({ id: n, method, params }); return until(() => got.find(m => m.id === n)); };
		const start = async () => { const r = await ask('initialize', { protocolVersion: '2025-06-18', clientInfo: { name: 'codex' } }); send({ method: 'notifications/initialized' }); return r; };
		return { ask, send, start, got, until, input, done };
	}

	test('an AI app connects, lists and calls', async () => {
		await app(answering).attach(1, true);
		const a = aiApp();
		const hello = await a.start();
		const list = await a.ask('tools/list');
		const call = await a.ask('tools/call', { name: 'anyagent_list_workspaces', arguments: { a: 1 } });
		const unknown = await a.ask('resources/list');
		assert.deepStrictEqual([hello.result!.protocolVersion, list.result, call.result, unknown.error!.code], [
			'2025-06-18', { tools: [TOOL] },
			{ content: [{ type: 'text', text: 'codex|anyagent_list_workspaces|{"a":1}' }], isError: false }, -32601]);
		a.input.end();
		await a.done;
	});

	test('AnyAgent is closed and comes back', async () => {
		const first = app(answering);
		await first.attach(1, true);
		const a = aiApp();
		await a.start();
		await a.ask('tools/list');
		await first.stop();
		const away = await a.ask('tools/call', { name: TOOL.name });
		const kept = await a.ask('tools/list');
		assert.deepStrictEqual([away.result, kept.result], [{ content: [{ type: 'text', text: NOT_REACHED }], isError: true }, { tools: [TOOL] }]);
		await app(answering).attach(1, true);
		const back = await a.ask('tools/call', { name: TOOL.name });
		assert.strictEqual(back.result!.isError, false);
	});

	test('a window that is gone is told, a cancelled call is stopped', async () => {
		const asked: IMcpServerRequest[] = [];
		const cancelled: string[] = [];
		const main = app(r => { asked.push(r); });
		store.add(main.onCancel(id => { cancelled.push(id); }));
		await main.attach(7, true);
		const a = aiApp();
		await a.start();
		const waiting = a.ask('tools/call', { name: TOOL.name });
		await a.until(() => asked.length === 1);
		main.windowGone(7);
		assert.match(JSON.stringify((await waiting).result), /closed or reloaded/);
		await main.attach(8, true);
		a.send({ id: 'c', method: 'tools/call', params: { name: TOOL.name } });
		await a.until(() => asked.length === 2);
		a.send({ method: 'notifications/cancelled', params: { requestId: 'c' } });
		await a.until(() => cancelled.length === 1);
		assert.deepStrictEqual([asked.map(r => r.windowId), cancelled], [[7, 8], [asked[1].id]]);
	});

	test('nobody gets in without the secret, and the file is only for the user', async () => {
		let asked = 0;
		const main = app(() => { asked++; });
		await main.attach(1, true);
		const file = join(dir, MCP_SERVER_LINK_FILE);
		const { socket } = JSON.parse(await fs.readFile(file, 'utf8'));
		if (!isWindows) {
			assert.deepStrictEqual([statSync(file).mode & 0o777, statSync(socket).mode & 0o777], [0o600, 0o600]);
		}
		for (const first of [{ hello: 'wrong', app: 'x' }, { id: 1, list: true }]) {
			const closed = await new Promise<boolean>(resolve => {
				const s = connect(socket, () => s.write(JSON.stringify(first) + '\n' + JSON.stringify({ id: 2, list: true }) + '\n'));
				s.on('error', () => { });
				s.on('close', () => resolve(true));
			});
			assert.ok(closed);
		}
		await main.stop();
		assert.deepStrictEqual([asked, await fs.access(file).then(() => true, () => false)], [0, false]);
	});
});
