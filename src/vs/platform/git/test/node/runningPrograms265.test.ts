/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mkdtempSync, rmSync } from 'fs';
import * as os from 'os';
import { join } from '../../../../base/common/path.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import { LocalGitService } from '../../node/localGitService.js';
import { IProcessDetails, IProcessInfo } from '../../node/processSnapshot.js';
import { STARTED_BY_ENV, StartedProcesses } from '../../node/startedProcesses.js';

/** CI-265: whose a running program is. Nothing is closed here but a "sleep" of the test's own. */
suite('CI-265 whose a program is', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	type P = IProcessInfo & IProcessDetails;
	const p = (pid: number, ppid: number, exe: string, o: Partial<P> = {}): P => ({ pid, ppid, pgid: pid, uid: 501, start: `s${pid}`, startedAt: Date.now(), exe, command: exe, ...o });

	test('AnyAgent, its helpers and terminals, another AnyAgent, the run\'s own test app of the same name, others', async () => {
		const app = '/Applications/Any Agent.app/Contents';
		const dev = '/dev/.build/electron/Any Agent.app/Contents';
		const helper = '/Frameworks/Any Agent Helper.app/Contents/MacOS/Any Agent Helper';
		const mark = `A=1 ${STARTED_BY_ENV}=r/c;`;
		const table = [
			p(1, 0, '/sbin/launchd', { uid: 0 }),
			p(50, 1, '/bin/zsh'), // AnyAgent was started from this shell
			p(100, 50, `${dev}/MacOS/Any Agent`), p(101, 100, dev + helper), p(102, 100, dev + helper), p(103, 100, dev + helper),
			p(110, 103, '/bin/zsh'), p(111, 110, '/usr/local/bin/node'), // a terminal, and what a person runs in it
			p(120, 1, `${app}/MacOS/Any Agent`), p(121, 120, app + helper), p(122, 121, '/bin/zsh'), // the installed one
			p(200, 102, '/bin/zsh'), // the command
			p(300, 1, `${dev}/MacOS/Any Agent`, { env: mark }), p(301, 300, dev + helper), // the run's test app
			p(310, 1, '/w/My.app/Contents/MacOS/My', { env: `${mark} XPC_SERVICE_NAME=application.my.1` }), // opened by the run with "open"
			p(320, 1, '/usr/local/bin/tmux', { env: mark }),
			p(400, 1, '/usr/local/bin/node')
		];
		const s = new StartedProcesses({ list: async () => table, details: async pids => new Map(table.filter(x => pids.includes(x.pid)).map(x => [x.pid, x])) }, { uid: 501, pid: 102, platform: 'darwin', settleMs: 0, home: '/Users/me', env: {}, signal: () => assert.fail('nothing is closed') });
		const f = s.follow('r', 'c', 'x');
		f.started(200);
		const of = async (id: string) => { const by: Record<string, number[]> = { run: [], anyagent: [], other: [] }; (await s.programs(id)).forEach(x => by[x.of].push(x.pid)); return by; };
		assert.deepStrictEqual(await of('r'), { run: [200, 300, 301, 310], anyagent: [1, 50, 100, 101, 102, 103, 110, 120, 121, 122], other: [111, 320, 400] });
		// for another run nothing of it is its own
		assert.deepStrictEqual((await of('r2')).run, []);
		// by number: only those that are still the same programs and the run's own
		const signals: string[] = [];
		(s as unknown as { signal: (pid: number, signal: string) => void }).signal = (pid, signal) => { signals.push(`${pid} ${signal}`); table.splice(table.findIndex(x => x.pid === pid), 1); };
		const same = (pid: number, start = `s${pid}`) => ({ pid, start });
		assert.deepStrictEqual(await s.closeByNumber('r', [same(301), same(300, 'another'), same(101), same(120), same(320), same(400), same(999)], 'SIGKILL'), [301]);
		assert.deepStrictEqual(await s.closeByNumber('r2', [same(300)], 'SIGKILL'), []);
		assert.deepStrictEqual(await s.closeByNumber('r', [same(300)], 'nonsense'), []);
		assert.deepStrictEqual(signals, ['301 SIGKILL']);
		f.exited();
		await f.ended();
		s.forget('r');
	});

	test('real programs: what an earlier command left is the agent\'s, also without a run (keepId)', async function () {
		if (process.platform !== 'darwin' && process.platform !== 'linux') { this.skip(); }
		this.timeout(20000);
		const dir = mkdtempSync(join(os.tmpdir(), 'ci265-'));
		const service = new LocalGitService(new NullLogService());
		let pid = 0;
		try {
			const r = await service.execShell('a', { shell: 'sh', platformShell: true, script: 'sleep 57.265 >/dev/null 2>&1 & sleep 0.1', cwd: dir, follow: { keepId: 'k' } });
			pid = r.stillRunning![0].pid;
			const of = async (id: string) => (await service.runningPrograms(id))!.find(x => x.pid === pid)?.of;
			assert.deepStrictEqual([await of('k'), await of('other')], ['run', 'other']);
			assert.strictEqual((await service.runningPrograms('k'))!.find(x => x.pid === process.pid)?.of, 'anyagent');
		} finally {
			if (pid) { process.kill(pid, 'SIGKILL'); }
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
