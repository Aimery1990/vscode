/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { startShellCommand } from '../../node/shellCommandRunner.js';
import { LocalGitService } from '../../node/localGitService.js';
import { NullLogService } from '../../../log/common/log.js';
import { spawnSync } from 'child_process';
import * as os from 'os';

const alive = (pattern: string) => (spawnSync('pgrep', ['-f', pattern], { encoding: 'utf8' }).stdout || '').trim();
const settle = (ms: number) => new Promise(r => setTimeout(r, ms));

/*
 * CI-188: the AI Agent's commands: long output keeps its start and its end, secret-looking variables are not passed on
 * (unless listed), and Stop kills the command with its child processes.
 */
suite('CI-188 command runner', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('keepTail: the start and the end of a long output, with the total size', async function () {
		if (process.platform === 'win32') { this.skip(); }
		const r = await startShellCommand({ shell: 'sh', platformShell: true, script: 'echo FIRST; i=0; while [ $i -lt 3000 ]; do echo line-$i-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx; i=$((i+1)); done; echo LAST', maxOutputBytes: 4000, keepTail: true }).result;
		assert.strictEqual(r.exitCode, 0);
		assert.ok(r.stdout.startsWith('FIRST'));
		assert.ok(r.stdout.trimEnd().endsWith('LAST'));
		assert.match(r.stdout, /bytes of output left out here/);
		assert.ok((r.stdoutBytes ?? 0) > 100000);
	});

	test('secret-looking variables are removed unless listed', async function () {
		if (process.platform === 'win32') { this.skip(); }
		process.env['CI188_FAKE_TOKEN'] = 'secret-value-188';
		process.env['CI188_KEEP_TOKEN'] = 'kept-188';
		try {
			const r = await startShellCommand({ shell: 'sh', platformShell: true, script: 'echo "a=${CI188_FAKE_TOKEN:-none} b=${CI188_KEEP_TOKEN:-none} p=${PATH:+set}"', removeSecretEnv: { keep: ['CI188_KEEP_TOKEN'] } }).result;
			assert.strictEqual(r.stdout.trim(), 'a=none b=kept-188 p=set');
		} finally {
			delete process.env['CI188_FAKE_TOKEN'];
			delete process.env['CI188_KEEP_TOKEN'];
		}
	});

	test('kill stops the command and its child processes', async function () {
		if (process.platform === 'win32') { this.skip(); }
		const running = startShellCommand({ shell: 'sh', platformShell: true, script: 'sleep 30 & sleep 30; echo never' });
		setTimeout(() => running.kill(), 300);
		const started = Date.now();
		const r = await running.result;
		assert.ok(Date.now() - started < 5000);
		assert.strictEqual(r.cancelled, true);
		assert.ok(!r.stdout.includes('never'));
	});

	test('CI-189: cancelled before it was spawned (cwd still being checked): it never runs', async function () {
		if (process.platform === 'win32') { this.skip(); }
		const running = startShellCommand({ shell: 'sh', platformShell: true, script: 'sleep 57.1; echo never', cwd: os.tmpdir() });
		running.kill();
		const r = await running.result;
		assert.strictEqual(r.cancelled, true);
		await settle(300);
		assert.strictEqual(alive('sleep 57.1'), '');
	});

	test('CI-189: cancelled right at spawn: the process group is killed', async function () {
		if (process.platform === 'win32') { this.skip(); }
		const running = startShellCommand({ shell: 'sh', platformShell: true, script: 'sleep 57.2 & sleep 57.2; echo never' });
		running.kill();
		const r = await running.result;
		assert.strictEqual(r.cancelled, true);
		await settle(300);
		assert.strictEqual(alive('sleep 57.2'), '');
	});

	test('CI-189: a child that ignores SIGTERM is not left behind when the shell ends', async function () {
		if (process.platform === 'win32') { this.skip(); }
		const running = startShellCommand({ shell: 'sh', platformShell: true, script: '(trap "" TERM; sleep 57.3) & sleep 57.3; echo never' });
		await settle(400);
		running.kill();
		const r = await running.result;
		assert.strictEqual(r.cancelled, true);
		await settle(300);
		assert.strictEqual(alive('sleep 57.3'), '');
	});

	test('CI-288: a stopped command ends although a program outside its group holds the output open', async function () {
		if (process.platform === 'win32') { this.skip(); }
		this.timeout(15000);
		const hold = `const c=require('child_process').spawn('sleep',['57.5'],{detached:true,stdio:['ignore','inherit','inherit']});c.unref();console.log('left')`;
		const started = Date.now();
		try {
			const r = await startShellCommand({ shell: 'sh', platformShell: true, script: `"${process.execPath}" -e "${hold}"`, env: { ELECTRON_RUN_AS_NODE: '1' }, timeoutMs: 1500 }).result;
			assert.deepStrictEqual({ timedOut: r.timedOut, said: r.stdout.trim() }, { timedOut: true, said: 'left' });
			assert.ok(Date.now() - started < 8000);
		} finally {
			alive('sleep 57.5').split('\n').filter(x => x).forEach(pid => process.kill(Number(pid)));
		}
	});

	test('CI-189: a cancel that overtakes the start (same operation id) still stops it', async function () {
		if (process.platform === 'win32') { this.skip(); }
		const service = new LocalGitService(new NullLogService());
		await service.cancel('op-189');
		const started = Date.now();
		const r = await service.execShell('op-189', { shell: 'sh', platformShell: true, script: 'sleep 57.4; echo never' });
		assert.strictEqual(r.cancelled, true);
		assert.ok(Date.now() - started < 3000);
		await settle(300);
		assert.strictEqual(alive('sleep 57.4'), '');
	});
});
