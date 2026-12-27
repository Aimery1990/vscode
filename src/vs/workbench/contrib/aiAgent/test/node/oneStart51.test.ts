/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { spawnSync } from 'child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from '../../../../../base/common/path.js';
import { isWindows } from '../../../../../base/common/platform.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { commandTokens } from '../../common/codingTools.js';
import { classifyCommand } from '../../common/commandKind.js';
import { tellingWhereItFails } from '../../common/failedCommand.js';
import { crashIn, inWordsOf, keyOfStart, lookCommand, NOT_SHARED, startCommand, startOf } from '../../common/orchestration/sharedStart.js';

/* AI-51: tests that start the same program and look at something else share one start, and each gives what it gives alone. */
suite('AI-51 one start of a program for several tests', () => {
	ensureNoDisposablesAreLeakedInTestSuite();
	const P = 'A=1 node check.mjs dark';
	const share = [
		`${P} && jq -e '.a == 1' /p/results/facts.json`, `${P}; test $? -eq 0`, `out=$(${P}); echo "$out" | tail -5; echo "$out" | grep -c ok`, `${P} 2>/dev/null | grep -c warn`, `${P}`, `${P} || exit 1`,
		`${P} && node -e "const f=JSON.parse(require('fs').readFileSync('facts.json','utf8'));if(!f.a)process.exit(1)"`, `${P} && test "$(find results -name '*.png' | wc -l)" -ge 2 # both`, `${P} | grep -v warn | wc -l`, `${P} && wc -l < a.txt`
	];

	test('which tests can share a start: the program is the same word for word, and the rest only looks', () => {
		assert.deepStrictEqual(share.map(keyOfStart), share.map(() => `\n${P}`));
		// (which of the two outputs came first is part of what these see)
		const merged = [`${P} > /tmp/x.log 2>&1; grep -q "^PASS" /tmp/x.log`, `out=$(${P} 2>&1); echo "$out" | tail -5`, `${P} 2>&1 | tail -1`, `${P} &> /tmp/x.log; tail -1 /tmp/x.log`, `${P} 1>/tmp/x.log 2>&1; tail -1 /tmp/x.log`];
		assert.deepStrictEqual(merged.map(keyOfStart), merged.map(() => `\n${P}\n2>&1`));
		assert.deepStrictEqual([`cd /p && ${P} && cat a.txt`, `cd "/p q"; B=2; ${P}`, `set -o pipefail; ${P} | tail -3`].map(c => startOf(c)?.before), ['cd /p &&', 'cd "/p q"; B=2;', 'set -o pipefail;']);
		assert.deepStrictEqual([`${P} | grep -v "a|b" | wc -l`, `out=$(${P} 2>/dev/null | sort | uniq -c); test -n "$out"`, `${P} 2>&1 | grep -cE 'x|y' 2>/dev/null || true`, `${P} 2>&1 | grep -v x | tail -1 | grep -q ready`, `echo "a"; ${P}`].map(c => !!startOf(c)), [true, true, true, true, false], 'read to the end');
		assert.deepStrictEqual([`cd /p && ${P} && jq .a r/facts.json && test -s "$D/x.log" && node -e "const f=JSON.parse(require('fs').readFileSync('/p/b.json'))"`, P].map(c => startOf(c)?.files), [['r/facts.json', 'JSON.parse', '/p/b.json'], []], 'a word of code more does no harm');
		// (the start names whatever the command tool finds in the tests, and as many as there are)
		const files = (...rest: string[]) => rest.map(c => startOf(`${P} && ${c}`)?.files);
		assert.deepStrictEqual(files('grep -q pages results/REPORT', `jq -e '.a == 1' r/a.json && jq -e '(.b // []) | length > 1' ./r/b.json`, 'cat r/*.json > /dev/null', 'test -s r/page:dark.json', 'cat .result', `node -e "require('./r\u00e9s/b.json')"`, `jq -e .ok "r/my report.json"`),
			[['results/REPORT'], ['.a == 1', 'r/a.json', '(.b // []) | length > 1', './r/b.json'], [], ['r/page:dark.json'], ['.result'], ['./r\u00e9s/b.json'], ['.ok', 'r/my report.json', 'report.json']]);
		const start = startCommand([startOf(`${P} && jq -e .ok "r/my report.json" && cat results/REPORT ${Array.from({ length: 30 }, (_, i) => `r/${i}`).join(' ')}`)!], 'n');
		assert.deepStrictEqual(['r/my report.json', 'results/REPORT', 'r/29'].filter(f => !classifyCommand(start).paths.some(p => p.path === f && p.role === 'read')), [], 'also as the tool reads the start');
		const alone = [
			`${P} && node other.mjs`, `${P} && ${P}`, `${P}; rm -rf results`, `${P} && sed -i '' 's/a/b/' a.txt`, `${P} & curl localhost:3000`, `rm -rf results && ${P}`, `d=$(mktemp -d); ${P} > "$d/x"; cat "$d/x"`, `for f in *.mjs; do node "$f"; done`,
			`grep -c red a.txt && ${P}`, `npm run build && test -f out/a.js`, `${P} <<'E'\nx\nE`, `node -e "console.log(1)" && cat a.txt`, `! ${P}`, `${P} "$(cat x)"; true`, `${P} && jq . a.json > b.json`, `${P} && python3 -c "open('a.txt','w').write('x')"`, `rm -rf / && true`, '',
			// its input, or words behind its output, belong to the program; a log in a folder that may not be there
			`${P} < good.txt | grep -q 6`, `${P} > /tmp/x.log light; true`, `${P} > /tmp/run/x.log; test -f a.txt`,
			// what reads it ends it
			`${P} | head -5 | tail -1`, `out=$(${P} 2>&1 | grep -v x | head -3)`, `${P} | sed -n '3p;3q'`, `${P} | awk 'NR==3{print;exit}'`, `${P} | grep -q ready`, `${P} 2>&1 | grep -v x | grep -m1 ready`, `${P} | grep -Eiq "a|b"`, `${P} | grep -l ready`, `${P} | cat | tail -f`, `${P} | node -e 1`, `${P} | grep "$(cat x)"`,
			// another shell says something else
			`${P} && test $SECONDS -lt 2`, `${P} /tmp/$$ && test -d /tmp/$$`, `${P} && test "\${RANDOM}" -gt 0`,
			// which output came first is not known
			`${P} 2>&1 1>/tmp/x.log; tail -1 /tmp/x.log`, `${P} 2>&1 >/dev/null | grep -c warn`, `${P} 2>/tmp/x.log 1>&2; tail -1 /tmp/x.log`,
			// the next test would see it
			`${P} >> /tmp/x.log; true`, `${P}; sleep 2; ls`, `${P} && sort -o a.txt a.txt`, `${P} && sort -ro a.txt a.txt`, `${P} && awk -f x.awk a.txt`, `${P} && rg --pre ./x.sh a`, `${P} && node -e "require('fs').cpSync('a','b')"`, `${P} && node -e "require('fs').openSync('a','w')"`,
			// the names behind it are those of another folder
			`${P} && cd results && jq -e .ok report.json`, `${P} && (cd results; cat report.json)`,
			// it reads the file at once, and not what the program prints
			`${P} | jq -e .ok results/facts.json`, `${P} | jq . results/facts.json`, `${P} | jq -r 'keys|length' facts.json`, `${P} | jq -e -f x.jq facts.json`, `${P} | grep -Ff words.txt`, `${P} | grep -c ok facts.json`, `${P} 2>&1 | cat a.txt`,
			// they change only the shell they run in
			'shopt -s nullglob; ls shots/*.png | wc -l', 'unset HOME; test -n "$HOME"', 'declare -i n=1; test $n = 1', 'trap "" INT; ls'
		];
		assert.deepStrictEqual(alone.filter(c => startOf(c)), []);
		const starts = share.map(c => startOf(`cd /p && ${c}`)!);
		assert.deepStrictEqual([startCommand(starts, 'n')!, ...starts.map((s, i) => lookCommand(s, 'n', 0, i === 9))].map(c => [classifyCommand(c).kind, c.startsWith('cd /p && ')]), Array(11).fill(['change', true]), 'the command tool asks nobody for them');
		// (the command tool looks at so many words with an ending: those of the program come first there too)
		const many = startCommand([startOf(`node merge.mjs ${Array.from({ length: 18 }, (_, i) => `ch${i}.md`).join(' ')} --out results/book.json && test -s other.json`)!], 'n');
		const named = commandTokens(many).filter(t => /[^\\/.]\.\w+$/.test(t));
		assert.deepStrictEqual([named[0], named[19], named.at(-1)], ['merge.mjs', 'results/book.json', 'other.json']);
	});

	(isWindows ? test.skip : test)('each test gives what it gives alone, says the same, and the program starts once', () => {
		const dir = mkdtempSync(join(tmpdir(), 'one-start-'));
		try {
			writeFileSync(join(dir, 'prog.mjs'), `import { appendFileSync, writeFileSync } from 'fs';
appendFileSync('starts.txt', 'x'); console.error('warn: something'); console.log('h\\u00e9llo ' + process.argv[2] + ' A=' + process.env.A); writeFileSync('facts.json', '{"a":1,"b":[true,true]}'); process.exit(Number(process.argv[3] || 0));`);
			const name = `anyagent-start-test-${process.pid}`;
			const env = { ...process.env, TMPDIR: dir };
			const bash = (command: string) => { const r = spawnSync('bash', ['-c', tellingWhereItFails(command)], { cwd: dir, encoding: 'utf8', env }); return { code: r.status!, out: r.stdout, err: r.stderr }; };
			const look = `node -e "const d=JSON.parse(require('fs').readFileSync('facts.json','utf8'));if(d.b.length!==2)process.exit(4);console.log('two')"`;
			const groups = [
				['A=1 node prog.mjs dark && grep -c a facts.json', 'A=1 node prog.mjs dark && grep -c nothing facts.json', 'A=1 node prog.mjs dark; test $? -eq 0', `A=1 node prog.mjs dark && ${look}`, 'A=1 node prog.mjs dark && [ "$(jq .a facts.json | wc -l)" = 3 ]'],
				['node prog.mjs dark 2>&1 | tail -1 | grep -q warn', 'node prog.mjs dark 2>&1 | tail -1 | grep -q llo', 'out=$(node prog.mjs dark 2>&1); echo "$out" | tail -1'],
				['A=2\nnode prog.mjs dark 3 && echo never', `A=2\nnode prog.mjs dark 3; [ $? -eq 3 ] && ${look}`, 'A=2\nnode prog.mjs dark 3 || exit 7', 'A=2\nv="$(node prog.mjs dark 3)"; [ "$v" = "h\u00e9llo dark A=undefined" ] # that is all']
			];
			const got = groups.map(commands => {
				assert.strictEqual(new Set(commands.map(keyOfStart)).size, 1);
				const starts = commands.map(c => startOf(c)!);
				rmSync(join(dir, 'starts.txt'), { force: true });
				const program = bash(startCommand(starts, name)!);
				const shared = starts.map((s, i) => { const r = bash(lookCommand(s, name, program.code, i === starts.length - 1)); return [r.code, r.out, inWordsOf(s, r.err, name)]; });
				return { starts: readFileSync(join(dir, 'starts.txt'), 'utf8').length, shared, alone: commands.map(c => { const r = bash(c); return [r.code, r.out, r.err]; }) };
			});
			assert.deepStrictEqual(got.map(g => [g.starts, g.shared]), got.map(g => [1, g.alone]));
			assert.deepStrictEqual(got.map(g => g.alone.map(a => a[0])), [[0, 1, 0, 0, 1], [1, 0, 0], [3, 0, 7, 0]]);
			assert.ok(/It failed at: \[ .*\n {2}with its values: /.test(String(got[0].shared[4][2])), 'a comparison that fails names its values');
			assert.ok(/It failed at: node prog\.mjs dark 3$/m.test(String(got[2].shared[0][2])), String(got[2].shared[0][2]));

			// a crash is named; what gives nothing to share, or is stopped, leaves nothing in the temporary folder
			const left = () => readdirSync('/tmp').filter(f => f.startsWith(name));
			assert.deepStrictEqual(left(), []);
			writeFileSync(join(dir, 'crash.mjs'), `process.kill(process.pid, 'SIGKILL'); setInterval(() => { }, 100);`);
			const crash = bash(startCommand([startOf('node crash.mjs; true')!], name)!);
			assert.deepStrictEqual([crash.code, crashIn(crash.err)?.replace(/: \d+$/, '')], [137, 'Killed']);
			const missing = bash(startCommand([startOf('nosuchprogram a && true')!], name)!);
			assert.deepStrictEqual([missing.code, /nosuchprogram: command not found/.test(missing.err), left()], [NOT_SHARED, true, []]);
			writeFileSync(join(dir, 'stay.mjs'), `console.log('begins'); process.kill(process.ppid, 'SIGTERM'); setTimeout(() => { }, 300);`);
			assert.deepStrictEqual([bash(startCommand([startOf('node stay.mjs; true')!], name)!).out, left()], ['begins\n', []]);
			// more than a pipe holds: alone Node loses the rest at its end.
			writeFileSync(join(dir, 'much.mjs'), `process.stdout.write('x'.repeat(70000)); process.exit(0);`);
			assert.deepStrictEqual([bash(startCommand([startOf('node much.mjs; true')!], name)!).code, left()], [NOT_SHARED, []]);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
