/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { spawnSync } from 'child_process';
import { isWindows } from '../../../../../base/common/platform.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { atOnce, commandsOf } from '../../common/orchestration/atOnce.js';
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

	onShell('of a long output the end is given back, and where all of it is', () => {
		const { out } = inShell(atOnce([node(`for (let i = 0; i < 2000; i++) { console.log('line ' + i); }`), 'node --version'], true));
		const file = /\(Only its end\. All of it: (\/.+)\)/.exec(out)?.[1];
		assert.deepStrictEqual([out.length < 6000, out.includes('line 1999\n'), out.includes('line 5\n'), inShell(`wc -l < '${file}'`).out.trim()], [true, true, false, '2000']);
	});

	test('for everything else it is one command that runs something, reads nothing by itself, and has nothing to do with another one', () => {
		const [a, b] = [atOnce(['node check.js', 'npm test'], true), atOnce(['node check.js', 'node main.js board'], true)];
		const call = (no: number, what: string) => ({ no, what, isCommand: true, runs: true, text: '', at: no, ms: 1 });
		assert.deepStrictEqual([runsSomething(a), readingParts(a), neededBefore(call(2, b), [call(1, a)]).length, atOnce(['node check.js', 'npm test'], true) === a], [true, [], 0, true]);
	});

	test('one command stays as it is, and those that only read, or have no such shell, run one after the other', () => {
		assert.deepStrictEqual([atOnce([], true), atOnce(['npm test'], true), atOnce(['cat a.md', 'grep -n x b.js'], true), atOnce(['npm test', 'node a.js'], false)], ['', 'npm test', 'cat a.md\ngrep -n x b.js', 'npm test & node a.js']);
	});

	test('the ways in which a model gives them', () => {
		assert.deepStrictEqual([commandsOf({ command: ' npm test ' }), commandsOf({ commands: ['a', 'b', 'a', '', 3] }), commandsOf({ commands: '["a","b"]' }), commandsOf({ commands: 'npm test' }), commandsOf({ command: 'a', commands: ['a', 'b'] }), commandsOf({})],
			[['npm test'], ['a', 'b'], ['a', 'b'], ['npm test'], ['a', 'b'], []]);
	});
});
