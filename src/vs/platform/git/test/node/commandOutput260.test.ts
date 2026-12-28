/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'fs';
import * as os from 'os';
import { join } from '../../../../base/common/path.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import { createCommandOutputFolder } from '../../node/commandOutputFolder.js';
import { LocalGitService } from '../../node/localGitService.js';

/** CI-260 with real processes. */
suite('CI-260 output of a running command', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	let dir: string;
	setup(() => { dir = mkdtempSync(join(os.tmpdir(), 'ci260-')); });
	teardown(() => rmSync(dir, { recursive: true, force: true }));

	test('the output so far, then the whole result; the time limit keeps it; stop', async function () {
		if (process.platform === 'win32') { this.skip(); }
		this.timeout(20000);
		const service = new LocalGitService(new NullLogService());
		const run = (id: string, script: string, timeoutMs = 10000) => service.execShell(id, { shell: 'sh', platformShell: true, script, cwd: dir, timeoutMs, keepTail: true, follow: { runId: 'r' } });
		const until = async (id: string, text: string) => { for (let i = 0; i < 200; i++) { const o = await service.commandOutput(id); if (o?.stdout.includes(text)) { return o; } await new Promise(r => setTimeout(r, 25)); } return undefined; };
		const going = run('a', 'echo one; echo err >&2; while [ ! -f go ]; do sleep 0.05; done; echo two');
		const so = await until('a', 'one');
		assert.deepStrictEqual([so?.stdout, so?.stdoutBytes], ['one\n', 4]);
		assert.ok(so!.lastOutputMs !== undefined && so!.lastOutputMs <= so!.durationMs);
		writeFileSync(join(dir, 'go'), '');
		const r = await going;
		assert.deepStrictEqual([r.stdout, r.stderr, r.exitCode], ['one\ntwo\n', 'err\n', 0]);
		assert.strictEqual(await service.commandOutput('a'), undefined);
		const slow = await run('b', 'echo part; sleep 30', 700);
		assert.deepStrictEqual([slow.timedOut, slow.stdout], [true, 'part\n']);
		assert.ok(slow.lastOutputMs! < 700);
		const stopped = run('c', 'echo x; sleep 30');
		await until('c', 'x');
		await service.cancel('c');
		assert.deepStrictEqual([(await stopped).cancelled, (await stopped).stdout], [true, 'x\n']);
		assert.strictEqual((await run('d', 'true')).lastOutputMs, undefined);
		await service.endCommandRun('r');
	});

	test('the folder: only this user reads it; folders older than a day go, everything else stays', async function () {
		if (process.platform === 'win32') { this.skip(); }
		const old = new Date(Date.now() - 25 * 3600_000);
		const make = (name: string, aged: boolean) => { mkdirSync(join(dir, name)); writeFileSync(join(dir, name, '1.log'), 'x'); if (aged) { utimesSync(join(dir, name), old, old); } };
		make('anyagent-output-abcdef', true);
		make('anyagent-output-ghijkl', false);
		make('anyagent-output-of-the-user', true);
		make('other', true);
		symlinkSync(join(dir, 'other'), join(dir, 'anyagent-output-mnopqr'));
		const errors: string[] = [];
		const folder = await createCommandOutputFolder(m => errors.push(m), dir);
		assert.strictEqual(statSync(folder).mode & 0o777, 0o700);
		assert.deepStrictEqual(['anyagent-output-abcdef', 'anyagent-output-ghijkl', 'anyagent-output-of-the-user', 'other/1.log', 'anyagent-output-mnopqr'].map(n => existsSync(join(dir, n))), [false, true, true, true, true]);
		assert.deepStrictEqual(errors, []);
	});
});
