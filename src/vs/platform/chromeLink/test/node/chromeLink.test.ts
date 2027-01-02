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
import { CHROME_EXTENSION_ORIGIN, CHROME_LINK_FILE, CHROME_LINK_FOLDER } from '../../common/chromeLink.js';
import { runChromeHost } from '../../node/chromeHost.js';
import { ChromeLinkMain } from '../../node/chromeLinkMain.js';
import { readNativeMessages, writeNativeMessage } from '../../node/nativeMessages.js';

(isWindows ? suite.skip : suite)('AnyAgent and Chrome', () => {
	const store = new DisposableStore();
	let dir: string, hosts: string;
	setup(async () => {
		dir = await fs.mkdtemp(join(tmpdir(), 'chl-'));
		hosts = join(dir, 'Chrome', 'NativeMessagingHosts');
		await fs.mkdir(join(dir, 'Chrome'));
	});
	teardown(async () => { store.clear(); await timeout(30); await fs.rm(dir, { recursive: true, force: true }); });
	ensureNoDisposablesAreLeakedInTestSuite();

	const registration = () => fs.readFile(join(hosts, 'com.urbay.anyagent.json'), 'utf8').then(t => JSON.parse(t), () => undefined);
	const app = () => store.add(new ChromeLinkMain(dir, hosts, { command: '/Apps/Any Agent', args: [`it's.js`, 'chrome-host'], env: { ELECTRON_RUN_AS_NODE: '1' } }, new NullLogService()));

	/** What Chrome does: it starts the program for an extension. */
	function chrome(origin = CHROME_EXTENSION_ORIGIN) {
		const input = new PassThrough(), output = new PassThrough(), got: Record<string, unknown>[] = [];
		readNativeMessages(output, m => got.push(m), () => assert.fail('not a message'));
		let isOver = false;
		const done = runChromeHost(dir, origin, input, output).then(() => { isOver = true; });
		store.add({ dispose: () => input.end() });
		return { got, done, isOver: () => isOver, send: (m: object) => writeNativeMessage(input, m), close: () => input.end() };
	}
	async function until(what: string, is: () => boolean | Promise<boolean>): Promise<void> {
		for (let i = 0; i < 300; i++) {
			if (await is()) { return; }
			await timeout(10);
		}
		assert.fail(`Never: ${what}`);
	}

	test('messages in one, in crumbs, and longer than Chrome takes at once', async () => {
		const stream = new PassThrough(), got: Record<string, unknown>[] = [], sizes: number[] = [];
		let isBad = false;
		readNativeMessages(stream, m => got.push(m), () => { isBad = true; });
		const small = { a: '\u00e9\u4e2d"\\' };
		const all: Buffer[] = [];
		writeNativeMessage({ write: (b: Buffer) => { all.push(b); return true; } } as unknown as NodeJS.WritableStream, small);
		for (const byte of Buffer.concat([...all, ...all])) { stream.write(Buffer.from([byte])); }
		await until('two', () => got.length === 2);
		assert.deepStrictEqual([...got], [small, small]);

		got.length = 0;
		const big = { cdp: { text: '"\\\u4e2d\ud83d\ude00'.repeat(200_000) } };
		writeNativeMessage({ write: (b: Buffer) => { sizes.push(b.length); stream.write(b); return true; } } as unknown as NodeJS.WritableStream, big);
		await until('last', () => got.at(-1)?.last === true);
		assert.ok(Math.max(...sizes) < 1024 * 1024, String(Math.max(...sizes)));
		assert.deepStrictEqual(JSON.parse(got.map(m => m.part).join('')), big);

		stream.write(Buffer.from([255, 255, 255, 255, 1]));
		await until('bad', () => isBad);
	});

	test('connect writes the registration for our extension only, disconnect deletes it', async () => {
		const main = app();
		await main.start();
		assert.deepStrictEqual(await main.getState(), { isRegistered: false, file: join(hosts, 'com.urbay.anyagent.json'), folder: '' });
		assert.strictEqual(await fs.stat(join(dir, CHROME_LINK_FOLDER)).then(() => true, () => false), false);

		assert.strictEqual((await main.connect()).isRegistered, true);
		const r = await registration(), launcher = await fs.readFile(r.path, 'utf8');
		assert.deepStrictEqual([r.allowed_origins, r.type], [[CHROME_EXTENSION_ORIGIN], 'stdio']);
		assert.ok(launcher.includes(`exec '/Apps/Any Agent' 'it'\\''s.js' 'chrome-host' "$@"`), launcher);
		assert.deepStrictEqual([statSync(join(dir, CHROME_LINK_FOLDER)).mode & 0o777, statSync(join(dir, CHROME_LINK_FOLDER, CHROME_LINK_FILE)).mode & 0o777, statSync(r.path).mode & 0o777], [0o700, 0o600, 0o700]);

		assert.strictEqual((await main.disconnect()).isRegistered, false);
		assert.strictEqual(await registration(), undefined);
		assert.strictEqual(await fs.stat(join(dir, CHROME_LINK_FOLDER)).then(() => true, () => false), false);
	});

	test('the registration of another AnyAgent stays; without Chrome nothing is written', async () => {
		await fs.mkdir(hosts);
		await fs.writeFile(join(hosts, 'com.urbay.anyagent.json'), JSON.stringify({ path: '/other' }));
		const main = app();
		assert.strictEqual((await main.disconnect()).isRegistered, false);
		assert.deepStrictEqual(await registration(), { path: '/other' });
		await fs.rm(join(dir, 'Chrome'), { recursive: true });
		await assert.rejects(main.connect(), /Google Chrome was not found/);
		assert.strictEqual(await fs.stat(join(dir, 'Chrome')).then(() => true, () => false), false);
	});

	test('messages both ways; AnyAgent closed and opened again; Disconnect ends the program', async () => {
		const first = app();
		await first.connect();
		const c = chrome();
		await until('link', () => c.got.some(m => m.link === true));
		c.send({ extension: '0.1.0' });
		await until('version', async () => (await first.getState()).extension === '0.1.0');
		const heard: object[] = [];
		store.add(first.onCDPMessage(m => heard.push(m)));
		c.send({ cdp: { id: 1, result: {} } });
		await first.send({ cdp: { id: 2, method: 'x' } });
		await until('both', () => heard.length === 1 && c.got.some(m => !!m.cdp));

		first.dispose();
		await until('closed', () => c.got.at(-1)?.link === false);
		await timeout(200);
		assert.strictEqual(c.isOver(), false, 'it waits');
		const second = app();
		await second.start();
		await until('back', () => c.got.at(-1)?.yours === true);

		await second.disconnect();
		await c.done;
		assert.ok(c.got.some(m => m.bye === true));
		await assert.rejects(second.send({ idle: true }), /not connected/);
	});

	test('another extension and a wrong secret are not let in', async () => {
		const main = app();
		await main.connect();
		const other = chrome('chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/');
		await other.done;
		assert.deepStrictEqual(other.got, []);

		const link = JSON.parse(await fs.readFile(join(dir, CHROME_LINK_FOLDER, CHROME_LINK_FILE), 'utf8'));
		for (const first of [`{"hello":"${'0'.repeat(64)}"}\n`, '{"cdp":{}}\n', 'GET / HTTP/1.1\n\n']) {
			let answer = '';
			await new Promise<void>(resolve => {
				const socket = connect(link.socket, () => socket.write(first));
				socket.on('data', d => answer += d).on('error', () => { }).on('close', () => resolve());
			});
			assert.strictEqual(answer, '');
		}
	});

	test('pages, questions and answers; the profile where the user clicks takes over; the next one when it is gone', async () => {
		const main = app();
		await main.connect();
		const events: object[] = [], heard: object[] = [], pages: string[] = [];
		store.add(main.onEvent(e => events.push(e)));
		store.add(main.onCDPMessage(m => heard.push(m)));
		store.add(main.onDidChangePages(p => pages.push(p.map(x => `${x.id} ${x.title}`).join())));
		const a = chrome();
		await until('a', () => a.got.at(-1)?.yours === true);
		const b = chrome();
		await until('b waits', () => b.got.at(-1)?.yours === false);
		b.send({ pages: [{ id: 9, title: 'of b' }] });
		b.send({ cdp: { id: 1 } });
		a.send({ pages: [{ id: 1, title: 'of a', url: 'https://a.example/', visible: true }, { title: 'no id' }] });
		await until('pages', () => pages.length > 0);
		assert.deepStrictEqual(await main.getPages(), [{ id: 1, title: 'of a', url: 'https://a.example/', visible: true, front: false, loading: false, loud: false }]);

		const show = main.ask({ do: 'show', tab: 1 }), close = main.ask({ do: 'close', tab: 1 });
		await until('asked', () => a.got.filter(m => !!m.ask).length === 2);
		const [first, second] = a.got.filter(m => !!m.ask);
		a.send({ answer: second.id, error: 'no' });
		a.send({ answer: first.id, value: 5 });
		assert.strictEqual(await show, 5);
		await assert.rejects(close, /^Error: no$/);

		a.send({ opened: { id: 2, parent: 1 } });
		a.send({ input: 1 });
		a.send({ stopped: true });
		const lost = assert.rejects(main.ask({ do: 'open', on: true }), /not connected/);
		await until('events', () => events.length === 3);
		b.send({ take: true });
		await until('b', () => b.got.at(-1)?.yours === true);
		await until('a hears it', () => a.got.at(-1)?.yours === false);
		await lost;
		assert.deepStrictEqual([events, pages, heard], [[{ opened: { id: 2, parent: 1 } }, { input: 1 }, { stopped: true }, { gone: true }], ['1 of a', ''], []]);

		b.close();
		await until('a again', () => a.got.at(-1)?.yours === true);
	});

	test('Chrome was closed: AnyAgent hears of it', async () => {
		const main = app();
		await main.connect();
		const c = chrome();
		await until('link', () => c.got.some(m => m.link === true));
		c.send({ extension: '0.1.0' });
		await until('there', async () => !!(await main.getState()).extension);
		c.close();
		await c.done;
		await until('gone', async () => !(await main.getState()).extension);
	});
});
