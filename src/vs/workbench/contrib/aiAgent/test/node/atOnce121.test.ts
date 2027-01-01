/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { spawn, spawnSync } from 'child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from '../../../../../base/common/path.js';
import { isWindows } from '../../../../../base/common/platform.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AT_THE_SAME_TIME, atOnce, commandsOf, inPlaces, placesOf, secondsFor } from '../../common/orchestration/atOnce.js';
import { neededBefore, readingParts } from '../../common/orchestration/lookCalls.js';
import { runsSomething } from '../../common/orchestration/longChecks.js';

suite('AI-121 several commands of the check at the same time', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const inShell = (command: string) => {
		const at = Date.now();
		const r = spawnSync('/bin/bash', ['-c', command], { encoding: 'utf8' });
		return { out: r.stdout, code: r.status, ms: Date.now() - at };
	};
	const onShell = isWindows ? test.skip : test;
	const node = (code: string) => `node - <<'EOF'\n${code}\nEOF`;

	onShell('they take as long as the slowest one, and each gives its own output and exit code, in their order', () => {
		const slow = (words: string, code = 0) => node(`setTimeout(() => { console.log('${words}'); process.exit(${code}); }, 700)`);
		const { out, code, ms } = inShell(atOnce([slow('case 1.1: 7:20'), slow('case 1.2: 5:10', 3), slow('case 1.3: 0:00')], true));
		assert.deepStrictEqual([out.trim().split(/\n+/), code, ms < 1900], [['=== command 1: exit code 0', 'case 1.1: 7:20', '=== command 2: exit code 3', 'case 1.2: 5:10', '=== command 3: exit code 0', 'case 1.3: 0:00'], 3, true], `${ms} ms`);
	});

	/** Writes down when it begins and ends. */
	const noted = (log: string, name: string, ms: number, code = 0) => node(`const fs = require('fs'); fs.appendFileSync('${log}', '+${name}\\n'); setTimeout(() => { fs.appendFileSync('${log}', '-${name}\\n'); console.log('case ${name}'); process.exit(${code}); }, ${ms})`);

	for (const shell of ['/bin/bash', '/bin/zsh', '/bin/sh']) {
		onShell(`seven of them: never more than three run, each gives its own output and exit code, in their order (${shell})`, function () {
			if (!existsSync(shell)) {
				this.skip();
			}
			const folder = mkdtempSync(join(tmpdir(), 'atOnce'));
			try {
				const log = join(folder, 'log');
				// (the first one is the slowest: the others do not wait for it)
				const command = atOnce([900, 100, 300, 200, 100, 250, 100].map((ms, i) => noted(log, `${i + 1}`, ms, i === 4 ? 3 : 0)), true);
				const r = spawnSync(shell, ['-c', command], { encoding: 'utf8' });
				const lines = readFileSync(log, 'utf8').trim().split('\n');
				let now = 0;
				const most = Math.max(...lines.map(l => now += l.startsWith('+') ? 1 : -1));
				assert.deepStrictEqual([most, now, lines.length, r.status, r.stderr], [AT_THE_SAME_TIME, 0, 14, 3, '']);
				assert.deepStrictEqual(r.stdout.trim().split(/\n+/), [1, 2, 3, 4, 5, 6, 7].flatMap(n => [`=== command ${n}: exit code ${n === 5 ? 3 : 0}`, `case ${n}`]));
			} finally {
				rmSync(folder, { recursive: true, force: true });
			}
		}).timeout(20_000);
	}

	onShell('stopped in the middle (AnyAgent stops the whole group): nothing goes on, and what waited never begins', async () => {
		const folder = mkdtempSync(join(tmpdir(), 'atOnce'));
		try {
			const log = join(folder, 'log');
			const lines = () => existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [];
			const p = spawn('/bin/bash', ['-c', atOnce([1, 2, 3, 4, 5, 6, 7].map(n => noted(log, `${n}`, 1500)), true)], { detached: true, stdio: 'ignore' });
			const ended = new Promise(done => p.on('close', done));
			for (let i = 0; i < 200 && lines().length < 3; i++) {
				await new Promise(done => setTimeout(done, 20));
			}
			process.kill(-p.pid!, 'SIGTERM');
			await ended;
			// (longer than any of them would still run: the stop itself takes a few ms)
			await new Promise(done => setTimeout(done, 2000));
			let isLeft = true;
			try { process.kill(-p.pid!, 0); } catch { isLeft = false; }
			assert.deepStrictEqual([lines().map(l => l[0]), isLeft], [['+', '+', '+'], false]);
		} finally {
			rmSync(folder, { recursive: true, force: true });
		}
	}).timeout(20_000);

	test('what is made of several takes their places when it runs beside others, and a longer row gets more time', async () => {
		const many = (n: number) => atOnce(Array.from({ length: n }, (_, i) => `node ${i}.js`), true);
		assert.deepStrictEqual([['npm test', many(2), many(3), many(7)].map(placesOf), [1, 3, 4, 7].map(n => secondsFor(100, Array(n).fill('x')))], [[1, 2, 3, 3], [100, 100, 200, 300]]);
		let [now, most] = [0, 0];
		const ended: number[] = [];
		await inPlaces([1, 1, 3, 2, 1, 1, 2].map((places, i) => ({
			places, run: async () => {
				most = Math.max(most, now += places);
				await new Promise(done => setTimeout(done, 5));
				now -= places;
				ended.push(i);
			}
		})));
		assert.deepStrictEqual([most, now, ended.length], [3, 0, 7]);
	});

	onShell('of a long output the end is given back, and where all of it is', () => {
		const { out } = inShell(atOnce([node(`for (let i = 0; i < 2000; i++) { console.log('line ' + i); }`), 'node --version'], true));
		const file = /\(Only its end\. All of it: (\/.+)\)/.exec(out)?.[1];
		assert.deepStrictEqual([out.length < 6000, out.includes('line 1999\n'), out.includes('line 5\n'), inShell(`wc -l < '${file}'`).out.trim()], [true, true, false, '2000']);
	});

	test('for everything else it is one command that runs something, reads nothing by itself, and has nothing to do with another one', () => {
		for (const more of [[], ['node 1.js', 'node 2.js', 'node 3.js']]) {
			const [a, b] = [atOnce(['node check.js', 'npm test', ...more], true), atOnce(['node check.js', 'node main.js board', ...more], true)];
			const call = (no: number, what: string) => ({ no, what, isCommand: true, runs: true, text: '', at: no, ms: 1 });
			assert.deepStrictEqual([runsSomething(a), readingParts(a), neededBefore(call(2, b), [call(1, a)]).length, atOnce(['node check.js', 'npm test', ...more], true) === a], [true, [], 0, true]);
		}
	});

	test('one command stays as it is, and those that only read, or have no such shell, run one after the other', () => {
		assert.deepStrictEqual([atOnce([], true), atOnce(['npm test'], true), atOnce(['cat a.md', 'grep -n x b.js'], true), atOnce(['npm test', 'node a.js'], false)], ['', 'npm test', 'cat a.md\ngrep -n x b.js', 'npm test & node a.js']);
	});

	test('the ways in which a model gives them', () => {
		assert.deepStrictEqual([commandsOf({ command: ' npm test ' }), commandsOf({ commands: ['a', 'b', 'a', '', 3] }), commandsOf({ commands: '["a","b"]' }), commandsOf({ commands: 'npm test' }), commandsOf({ command: 'a', commands: ['a', 'b'] }), commandsOf({})],
			[['npm test'], ['a', 'b'], ['a', 'b'], ['npm test'], ['a', 'b'], []]);
	});
});
