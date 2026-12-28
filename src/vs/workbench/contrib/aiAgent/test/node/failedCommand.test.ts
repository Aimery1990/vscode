/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { spawnSync } from 'child_process';
import { isWindows } from '../../../../../base/common/platform.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { tellingWhereItFails } from '../../common/failedCommand.js';

(isWindows ? suite.skip : suite)('AiAgent AI-07: bash says where the command of a test failed', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	/** What it adds to stderr; the exit code and the rest of the output have to be those of the script alone. */
	function added(script: string, env?: Record<string, string>): string {
		const run = (s: string) => spawnSync('/bin/bash', ['-c', s], { encoding: 'utf8', env: { PATH: process.env['PATH'], ...env } });
		const alone = run(script);
		const told = run(tellingWhereItFails(script));
		assert.deepStrictEqual([told.status, told.stdout], [alone.status, alone.stdout], script);
		assert.ok(told.stderr.startsWith(alone.stderr), `${script}\n${told.stderr}`);
		return told.stderr.slice(alone.stderr.length).trimEnd();
	}

	test('a comparison: with the values it got', () => {
		assert.strictEqual(added('a="  3"; echo "$a" && [ "$a" = 3 ] && echo never'), 'It failed at: [ "$a" = 3 ]\n  with its values: [ "  3" = 3 ]');
		assert.strictEqual(added('[ "$(printf "a\\nb\\n" | grep -c a)" = 2 ]'), 'It failed at: [ "$(printf "a\\nb\\n" | grep -c a)" = 2 ]\n  with its values: [ 1 = 2 ]');
		assert.strictEqual(added('for i in 1 2 3; do [ $i -lt 3 ] || exit 4; done'), 'It failed at: [ $i -lt 3 ]\n  with its values: [ 3 -lt 3 ]');
		assert.strictEqual(added('a=; test "$a" = x && echo yes'), 'It failed at: test "$a" = x\n  with its values: test "" = x');
		assert.strictEqual(added('test -f /not/there && echo yes'), 'It failed at: test -f /not/there', 'nothing new in the values');
		assert.deepStrictEqual(['sh -c "exit 3"; test $? -eq 0', 'sh -c "exit 3"; [ "$?" = 0 ]', 'sh -c "exit 3"; [[ $? == 0 ]]'].map(s => added(s)), ['test $? -eq 0', '[ "$?" = 0 ]', '[[ $? == 0 ]]'].map(s => `It failed at: ${s}`), 'how the command before ended is not known any more');
		for (const env of [{}, { LC_ALL: 'C' }, { LANG: 'en_US.UTF-8' }] as Record<string, string>[]) {
			// allow-any-unicode-next-line
			assert.strictEqual(added('a="没有超 x"; [ "$a" = "三本" ]', env), 'It failed at: [ "$a" = "三本" ]\n  with its values: [ "没有超 x" = 三本 ]');
			// allow-any-unicode-next-line
			assert.strictEqual(added('a="没有超 x"; [[ $a == "三本" ]]', env), 'It failed at: [[ $a == "三本" ]]\n  with its values: [[ 没有超 x == 三本 ]]');
		}
	});

	test('any other command of the line: its words; what is printed before the end does not hide it', () => {
		assert.strictEqual(added('out=$(printf "x\\n") && echo "$out" | grep -q z && echo never'), 'It failed at: grep -q z');
		assert.strictEqual(added('o=5; [ "$o" = 5 ] && [ "$o" = 6 ] || { echo "got $o"; exit 1; }'), 'It failed at: [ "$o" = 6 ]\n  with its values: [ 5 = 6 ]');
		assert.strictEqual(added('grep -q x /not/there; r=$?; exit $r'), 'It failed at: grep -q x /not/there');
		assert.strictEqual(added('set -e; x=1; [ $x = 2 ]; echo never'), 'It failed at: [ $x = 2 ]\n  with its values: [ 1 = 2 ]');
	});

	test('a comparison with a program that may take its time is not done again', () => {
		assert.strictEqual(added('a=$(node -p 7); [ "$(node -p 7)" = 8 ]'), 'It failed at: [ "$(node -p 7)" = 8 ]');
		assert.strictEqual(added('a=$(node -p 7); [ "$a" = 8 ]'), 'It failed at: [ "$a" = 8 ]\n  with its values: [ 7 = 8 ]');
	});

	test('nothing is said when nothing failed, when it would be wrong, or when it is said anyway', () => {
		for (const script of [
			'false; echo ok', 'x=1; if [ $x = 2 ]; then echo a; fi',
			// (the command that made it end with 1 worked)
			'ls /not/there 2>/dev/null; if echo bad | grep -q bad; then echo "a bad word"; exit 1; fi',
			'(cd / && [ 1 = 2 ])', 'exit 5', 'trap "echo bye" EXIT; [ 1 = 2 ]', 'node -e "process.exit(1)" | cat; [ ${PIPESTATUS[0]} = 0 ]',
			'set -o pipefail; false | cat', 'node -e "process.exit(3)"', 'cd / && node -e "process.exit(3); 1"'
		]) {
			assert.strictEqual(added(script), '', script);
		}
	});

	test('one program alone and a script with traps of its own stay as they are; a wrong line is shown without the added one', () => {
		for (const script of ['npm test', 'cd /p && node -e "a; b"', 'trap "x" EXIT; false', 'set -x; false']) {
			assert.strictEqual(tellingWhereItFails(script), script);
		}
		const { stderr } = spawnSync('/bin/bash', ['-c', tellingWhereItFails('echo a && syntax ( error')], { encoding: 'utf8' });
		assert.ok(/syntax error/.test(stderr) && !stderr.includes('__f'), stderr);
	});
});
