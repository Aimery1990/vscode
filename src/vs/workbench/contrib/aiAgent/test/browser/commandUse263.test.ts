/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IComputerStop, IGitExecResult, IProgramUse } from '../../../../../platform/git/common/localGitService.js';
import { commandUseFields, programNewsText } from '../../common/commandUseText.js';

/** CI-263: the words. The measuring and stopping: platform/git/test/node/resourceWatch263.test.ts. */
suite('CI-263 memory and CPU in a command\'s result', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const GB = 1024 ** 3;
	const MB = 1024 ** 2;
	const p = (o: Partial<IProgramUse> = {}): IProgramUse => ({ pid: 12, name: 'node', command: 'node a.js', peakBytes: 50 * MB, bytes: 50 * MB, cpuPercent: 1, seconds: 76, ...o });
	const incident = p({ name: 'Helper', peakBytes: 7.8 * GB, growthPerSec: 100 * MB, cpuPercent: 680, busySeconds: 75, busyPercent: 680, gone: true, heavy: true });
	const said = (o: Partial<IGitExecResult>, programs: IProgramUse[] = [p()]) => commandUseFields({ exitCode: 0, timedOut: false, use: { computerBytes: 24 * GB, programs }, ...o }, x => x.name, true);

	test('nothing stands out: nothing is said', () => {
		assert.deepStrictEqual([said({}), said({ exitCode: 1 }), said({ exitCode: 143 }), said({}, [p({ peakBytes: 5 * GB, cpuPercent: 700, busySeconds: 40, busyPercent: 700 })]), said({ cancelled: true }, [p({ peakBytes: 5 * GB })]), commandUseFields({ exitCode: 1, timedOut: false }, x => x.name, true)], [{}, {}, {}, {}, {}, {}]);
	});

	test('the incident, also when the command itself ended well', () => {
		for (const o of [{}, { exitCode: 1 }, { timedOut: true, exitCode: 124 }]) {
			assert.strictEqual(said(o, [incident]).resources, 'What its programs used: pid 12 (Helper): 7.8 GB of memory (33% of this computer\'s 24.0 GB), growing by about 100 MB per second, 680% CPU (6.8 cores) for 75 s without a break, it ended after 76 s while the command went on. Memory that only grows, or cores that stay busy, are often an endless loop: look for one before you run it again.');
		}
	});

	test('a time limit: busy, or waiting', () => {
		const slow = { timedOut: true, exitCode: 124 };
		assert.strictEqual(said(slow, [p({ cpuPercent: 100 })]).resources, 'What its programs used: pid 12 (node): 100% CPU (1.0 cores).');
		assert.match(said(slow, [p({ cpuPercent: 87 })]).resources!, /87% CPU/); // (a loop on a busy computer gets less than a core)
		assert.match(said(slow).resources!, /used almost no CPU: they were waiting/);
		assert.deepStrictEqual(said(slow, [p({ cpuPercent: 40 })]), {});
	});

	test('a heavy build that ended well: the numbers without the hint', () => {
		assert.strictEqual(said({}, [p({ busySeconds: 90, busyPercent: 800, cpuPercent: 800, heavy: true })]).resources, 'What its programs used: pid 12 (node): 800% CPU (8.0 cores) for 90 s without a break.');
	});

	test('a crash', () => {
		assert.match(said({ exitCode: 128, signal: 'SIGSEGV' }).resources!, /^The program was ended by the signal SIGSEGV \(a crash: .*\); AnyAgent did not send it\.$/);
		assert.match(said({ exitCode: 134 }).resources!, /^Exit code 134 usually means that a program was ended by the signal SIGABRT/);
		assert.match(said({ exitCode: 138 }).resources!, /SIGBUS/);
		assert.deepStrictEqual(commandUseFields({ exitCode: 138, timedOut: false }, x => x.name, false), {});
	});

	const stop: IComputerStop = { why: 'memory', usedBytes: 9 * GB, growthPerSec: 110 * MB, computerBytes: 16 * GB, availableBytes: 0.7 * GB, programs: [p({ name: 'Helper', peakBytes: 7.8 * GB, cpuPercent: 560 }), p({ pid: 13 })] };

	test('stopped to protect the computer', () => {
		const r = said({ exitCode: 0, stoppedFor: stop });
		assert.deepStrictEqual([r.success, r.status], [false, 'stopped by AnyAgent: this computer\'s memory was nearly used up']);
		assert.strictEqual(r.resources, 'This computer was running out of memory (717 MB of 16.0 GB left), and these programs held 9.0 GB, growing by about 110 MB per second, so AnyAgent stopped them. Most: pid 12 (Helper): 7.8 GB of memory, 560% CPU (5.6 cores). Memory that only grows, or cores that stay busy, are often an endless loop: look for one before you run it again.');
		assert.match(said({ stoppedFor: { ...stop, why: 'disk', diskBefore: 40 * GB, diskFree: 1.2 * GB } }).resources!, /^Free disk space fell from 40\.0 GB to 1\.2 GB while the command ran, so AnyAgent stopped it/);
	});

	test('programs in the background', () => {
		assert.match(programNewsText({ computerBytes: 24 * GB, stopped: [stop], heavy: [{ ...incident, gone: undefined }] }, x => x.name), /^Programs an earlier command left running were stopped: This computer .* Programs of this run in the background use very much: pid 12 \(Helper\): 7\.8 GB .* without a break\. Memory that only grows.* They go on until you stop them\.$/);
	});
});
