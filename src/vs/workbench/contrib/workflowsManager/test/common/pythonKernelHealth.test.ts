/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import {
	describeKernelStop, isAbandonedKernelDir, KERNEL_DIR_ABANDONED_MS, KERNEL_DIR_NO_HEARTBEAT_ABANDONED_MS, KERNEL_HEARTBEAT_STALE_MS, kernelDirName, kernelLiveness, kernelRestartFailedMessage,
	kernelStoppedDuringStepMessage, parseHeartbeatMs, parseKernelExitInfo, stderrTail
} from '../../common/pythonKernelHealth.js';

suite('CI-157 Python kernel health', () => {
	ensureNoDisposablesAreLeakedInTestSuite();
	const now = 1_765_700_000_000;

	test('a restart gets its own kernel folder', () => {
		assert.strictEqual(kernelDirName('run_1', 0), 'anyagent_wf_kernel_run_1');
		assert.strictEqual(kernelDirName('run_1', 2), 'anyagent_wf_kernel_run_1_r2');
	});

	test('heartbeat.flag is seconds since 1970 written by Python', () => {
		assert.strictEqual(parseHeartbeatMs('1765700000.25'), 1_765_700_000_250);
		assert.strictEqual(parseHeartbeatMs(''), undefined);
		assert.strictEqual(parseHeartbeatMs('garbage'), undefined);
		assert.strictEqual(parseHeartbeatMs(undefined), undefined);
	});

	test('alive: ready.flag present and a fresh heartbeat (or none, an older kernel.py)', () => {
		assert.strictEqual(kernelLiveness({ readyExists: true, heartbeatMs: now - 1500, now }), 'alive');
		assert.strictEqual(kernelLiveness({ readyExists: true, now }), 'alive');
		// a long step in a worker thread does not stop the main loop's heartbeat; a short gap is tolerated
		assert.strictEqual(kernelLiveness({ readyExists: true, heartbeatMs: now - KERNEL_HEARTBEAT_STALE_MS + 1000, now }), 'alive');
	});

	test('dead: process ended, exit recorded, ready.flag gone, or heartbeat stale', () => {
		assert.strictEqual(kernelLiveness({ readyExists: true, heartbeatMs: now, processExited: true, now }), 'dead');
		assert.strictEqual(kernelLiveness({ readyExists: true, heartbeatMs: now, exitRecorded: true, now }), 'dead');
		assert.strictEqual(kernelLiveness({ readyExists: false, heartbeatMs: now, now }), 'dead');
		assert.strictEqual(kernelLiveness({ readyExists: true, heartbeatMs: now - KERNEL_HEARTBEAT_STALE_MS - 1, now }), 'dead');
	});

	test('startup clean-up keeps the kernel folders of other windows / instances that are alive', () => {
		// a live kernel of another window: fresh heartbeat
		assert.strictEqual(isAbandonedKernelDir({ heartbeatMs: now - 2000, dirMtimeMs: now - 3 * KERNEL_DIR_ABANDONED_MS, now }), false);
		// a kernel that died long ago
		assert.strictEqual(isAbandonedKernelDir({ heartbeatMs: now - KERNEL_DIR_ABANDONED_MS - 1, now }), true);
		// an older kernel.py (no heartbeat): kept for a day after its folder last changed (it may serve a run waiting for a person)
		assert.strictEqual(isAbandonedKernelDir({ dirMtimeMs: now - 5000, now }), false);
		assert.strictEqual(isAbandonedKernelDir({ dirMtimeMs: now - KERNEL_DIR_ABANDONED_MS - 1, now }), false);
		assert.strictEqual(isAbandonedKernelDir({ dirMtimeMs: now - KERNEL_DIR_NO_HEARTBEAT_ABANDONED_MS - 1, now }), true);
		// a folder being created right now (no heartbeat, unknown time) is never removed
		assert.strictEqual(isAbandonedKernelDir({ now }), false);
	});

	test('kernel_exit.json is parsed; anything else is ignored', () => {
		assert.deepStrictEqual(parseKernelExitInfo('{"reason":"shutdown requested","exitCode":0,"pid":42}'), { reason: 'shutdown requested', exitCode: 0, pid: 42 });
		assert.strictEqual(parseKernelExitInfo('not json'), undefined);
		assert.strictEqual(parseKernelExitInfo(undefined), undefined);
	});

	test('stderr tail keeps the last lines of a traceback', () => {
		const tb = ['noise 1', '', 'Traceback (most recent call last):', '  File "kernel.py", line 3', 'MemoryError'].join('\n');
		assert.strictEqual(stderrTail(tb, 2), '  File "kernel.py", line 3\nMemoryError');
		assert.strictEqual(stderrTail(''), '');
		assert.strictEqual(stderrTail('x'.repeat(5000), 12, 100).length, 100);
	});

	test('the raw diagnosis names the exit reason / code and the stderr tail', () => {
		const a = describeKernelStop({ exit: { reason: 'its folder was removed (/tmp/k)', exitCode: 0, pid: 7 }, now, stderr: 'warn line' });
		assert.strictEqual(a, 'Python runtime exited: its folder was removed (/tmp/k) (exit code 0). pid 7. stderr:\nwarn line');
		assert.strictEqual(describeKernelStop({ terminalExitCode: 137, processExited: true, now }), 'Python process ended with exit code 137 (killed: kill -9 or out of memory).');
		assert.strictEqual(describeKernelStop({ terminalExitCode: 1, processExited: true, now }), 'Python process ended with exit code 1.');
		assert.strictEqual(describeKernelStop({ processExited: true, readyExists: true, now }), 'Python process was killed without an exit record (exit code none; killed by a signal, e.g. kill -9 or out of memory).');
		assert.strictEqual(describeKernelStop({ terminalExitCode: 0, processExited: true, readyExists: true, now }), 'Python process was killed without an exit record (exit code 0; killed by a signal, e.g. kill -9 or out of memory).');
		assert.strictEqual(describeKernelStop({ dirExists: false, now }), 'The Python runtime folder was removed while the run used it.');
		assert.match(describeKernelStop({ readyExists: false, dirExists: true, now }), /ended without saying why/);
		assert.strictEqual(describeKernelStop({ readyExists: true, dirExists: true, heartbeatMs: now - 60000, now }), 'The Python process stopped responding 60 s ago.');
	});

	test('step errors: one plain sentence, then the raw error', () => {
		assert.strictEqual(kernelStoppedDuringStepMessage('Python process ended with exit code 137.'),
			'The Python runtime stopped while this step was running, so the step did not finish. Original error: Python process ended with exit code 137.');
		assert.match(kernelRestartFailedMessage('No answer'), /^The Python runtime stopped and could not be started again, so this step did not run\. Original error: No answer$/);
	});
});
