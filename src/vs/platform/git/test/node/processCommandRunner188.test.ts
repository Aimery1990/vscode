/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { startShellCommand } from '../../node/shellCommandRunner.js';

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
});
