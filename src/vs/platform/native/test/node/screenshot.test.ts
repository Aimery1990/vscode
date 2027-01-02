/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as fs from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from '../../../../base/common/path.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { IScreenshotHost, ScreenshotTaker } from '../../node/screenshot.js';

suite('CI-358 screenshot', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	let temp: string;
	setup(async () => { temp = await fs.promises.mkdtemp(join(tmpdir(), 'ci358-')); });
	teardown(() => fs.promises.rm(temp, { recursive: true, force: true }));

	const taker = (host: Partial<IScreenshotHost>) => new ScreenshotTaker({ allowed: () => true, ask: async () => { }, capture: async () => '', ...host }, temp);
	const left = () => fs.promises.readdir(temp);

	test('gives the bytes and deletes the file; the folder is private', async () => {
		let mode = 0;
		const shot = await taker({
			capture: async file => { mode = (await fs.promises.stat(dirname(file))).mode & 0o777; await fs.promises.writeFile(file, 'png bytes'); return ''; }
		}).take();
		assert.deepStrictEqual([shot instanceof VSBuffer && shot.toString(), mode, await left()], ['png bytes', 0o700, []]);
	});

	test('Esc (no file) gives nothing', async () => {
		assert.deepStrictEqual([await taker({}).take(), await left()], [undefined, []]);
	});

	test('a failure keeps the original words and the next one works', async () => {
		let fails = true;
		const t = taker({ capture: async file => { if (fails) { return 'could not create image'; } await fs.promises.writeFile(file, 'x'); return ''; } });
		await assert.rejects(t.take(), /^Error: could not create image$/);
		fails = false;
		assert.ok(await t.take() instanceof VSBuffer);
		assert.deepStrictEqual(await left(), []);
	});

	test('a second click while one is open starts nothing', async () => {
		let started = 0;
		let finish: () => void = () => { };
		const t = taker({ capture: file => { started++; return new Promise(resolve => { finish = () => { fs.writeFileSync(file, 'x'); resolve(''); }; }); } });
		const first = t.take();
		assert.strictEqual(await t.take(), undefined);
		while (!started) { await new Promise(resolve => setTimeout(resolve, 1)); }
		finish();
		assert.deepStrictEqual([await first instanceof VSBuffer, started], [true, 1]);
	});

	test('without the permission macOS is asked and no picture is taken', async () => {
		const calls: string[] = [];
		const t = taker({ allowed: () => false, ask: async () => { calls.push('ask'); throw new Error('Failed to get sources.'); }, capture: async () => { calls.push('capture'); return ''; } });
		assert.deepStrictEqual([await t.take(), calls], ['notAllowed', ['ask']]);
	});
});
