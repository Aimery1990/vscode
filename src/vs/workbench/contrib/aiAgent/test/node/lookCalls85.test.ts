/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { execFileSync } from 'child_process';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from '../../../../../base/common/path.js';
import { isWindows } from '../../../../../base/common/platform.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ILookCall } from '../../common/orchestration/evidence.js';
import { THEY_WAITED } from '../../common/commandUseText.js';
import { aloneCommand, areLeft, areWrittenSince, doneAgain, filesRead, inWrongFolder, isInPlaces, missesFile, neededBefore, neverEnded, printedFolder, readingParts, temporaryNamed, textsRead, timesCommand, writtenBy } from '../../common/orchestration/lookCalls.js';
import { checksIn, runsSomething, triesTheWork } from '../../common/orchestration/longChecks.js';

suite('AI-85 what a command of the look reads, and what has to run before it', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const callOf = (no: number, what: string, more: Partial<ILookCall> = {}): ILookCall => ({ no, what, isCommand: true, runs: true, text: '', at: no * 1000, ms: 500, ...more });
	const read = (command: string) => filesRead(command).map(f => [...f.folders, f.path].join(' > '));

	test('AI-121: the same number in "tail -c" is no file that both of them use', () => {
		const needs = (first: string, then: string) => neededBefore(callOf(2, then), [callOf(1, first)]).length;
		assert.deepStrictEqual([needs('node a.js | tail -c 2800', 'node b.js | tail -c 2800'), needs('tar -xf a.tar -C was', 'node was/a.js')], [0, 1]);
	});

	test('the files it reads: not what it looks for, not what it writes', () => {
		assert.deepStrictEqual([
			read('cd app && grep -n "a.b" out/facts.json'), read('node check.mjs > /tmp/a/out.log 2>&1; tail -20 /tmp/a/out.log'), read('jq .plays out/facts.json; cat x.txt'),
			read(`node -e 'const f = JSON.parse(require("fs").readFileSync("out/facts.json")); console.log(f.plays)'`), read('npm test'), read('sed -n 1,5p a.ts')
		], [['app > out/facts.json'], [], ['out/facts.json', 'x.txt'], ['out/facts.json'], [], ['a.ts']]);
	});

	/** In a folder of its own, in a real shell. */
	function inShell(work: (folder: string, sh: (command: string) => string) => void): void {
		const folder = mkdtempSync(join(tmpdir(), `it's `));
		try {
			work(folder, command => execFileSync('/bin/sh', ['-c', `${command}\ntrue`], { encoding: 'utf8', cwd: folder, stdio: ['ignore', 'pipe', 'ignore'] }));
		} finally {
			rmSync(folder, { recursive: true, force: true });
		}
	}
	const onShell = isWindows ? test.skip : test;

	onShell('a run has written a file when it is from its time', () => {
		inShell((folder, sh) => {
			const now = Date.now();
			writeFileSync(join(folder, 'old.json'), 'plays: true');
			utimesSync(join(folder, 'old.json'), now / 1000 - 3600, now / 1000 - 3600);
			writeFileSync(join(folder, 'new.json'), 'plays: false');
			const files = filesRead(`cd "${folder}" && cat old.json new.json none.json`);
			assert.strictEqual(files.length, 3);
			const calls = [callOf(1, 'node a.js', { at: now - 5000, until: now - 4000 }), callOf(2, 'node b.js', { at: now - 1000, until: now + 2000 }), callOf(3, 'cat b.js', { runs: false, at: now - 1000, until: now + 2000 })];
			assert.deepStrictEqual([files, files.slice(1), files.slice(2)].map(f => writtenBy(sh(timesCommand(f)), f, calls)?.map(c => c.no)), [undefined, [2], undefined], 'every one of them was written in a run of its own');
			// (AI-112: the old version ran, then the finished work: each has written its results)
			assert.deepStrictEqual(writtenBy(sh(timesCommand(files)), files, [callOf(1, 'node a.js', { at: now - 3_601_000, until: now - 3_599_000 }), ...calls.slice(1)])?.map(c => c.no), [1, 2]);
			assert.deepStrictEqual([files, files.slice(1), files.slice(2)].map(f => areWrittenSince(sh(timesCommand(f)), f, now - 1000)), [false, true, false]);
		});
	});

	test('the parts of a command that only read, each as a line of its own; in doubt none', () => {
		const parts = (command: string) => readingParts(command).map(p => p.before + p.line);
		assert.deepStrictEqual([
			parts('npm run build >/dev/null && grep -rn "loops" src'), parts('node other.js; grep -q autoplay a.js && echo "case 1.1: it plays"'), parts('cd app && F=a.json; node b.js; cat a.json | head -3'),
			parts(`node other.js; node -e 'console.log(JSON.parse(require("fs").readFileSync("f.json")).plays)'`), parts(`node a.js\npython3 - <<'E'\nimport json\nprint(json.load(open("f.json")))\nE\nls`)
		], [
			['grep -rn "loops" src'], ['grep -q autoplay a.js && echo "case 1.1: it plays"'], ['cd app && F=a.json && cat a.json | head -3'],
			[`node -e 'console.log(JSON.parse(require("fs").readFileSync("f.json")).plays)'`], [`python3 - <<'E'\nimport json\nprint(json.load(open("f.json")))\nE`, 'ls']
		]);
		assert.deepStrictEqual([
			'node check.js && echo "case 1.1: ok"', 'D=$(mktemp -d); node a.js > $D/o; cat $D/o', 'for f in a b; do node $f; cat $f.txt; done', 'cat data.csv | python3 filter.py', 'python3 filter.py "data.csv"', 'cp a b; rm c; sleep 3; node a.js', 'node a.js; echo "case 1.1: $?"', 'node a.js; cat a > b'
		].flatMap(parts), []);
	});

	onShell('what these parts print alone was there before; what the command itself has written is left out', () => {
		inShell((folder, sh) => {
			const now = Date.now();
			mkdirSync(join(folder, 'src'));
			mkdirSync(join(folder, 'out'));
			for (const [file, text, age] of [['src/player.js', '// player\nconst autoplay = true;\n', 3600], ['facts.json', '{"plays": true}\n', 3600], ['out/new.json', '{"stops": false}\n', 0]] as const) {
				writeFileSync(join(folder, file), text);
				utimesSync(join(folder, file), now / 1000 - age, now / 1000 - age);
			}
			const alone = (command: string) => sh(aloneCommand(readingParts(command), now - 5000)).trim();
			assert.deepStrictEqual([
				alone('node a.js; grep -rn autoplay src'), alone('node a.js; cat facts.json out/new.json'), alone('node a.js; cat out/new.json'), alone('node a.js; grep -rn stops out'), alone('node a.js; cat facts.json; grep -c autoplay src/player.js && echo "case 1.1: on"')
			], ['src/player.js:2:const autoplay = true;', '', '', '', '{"plays": true}\n1\ncase 1.1: on']);
			// (what it lists or counts can be what the run has just made)
			assert.deepStrictEqual([alone('node a.js; ls out'), alone('node a.js; find out -type f'), alone('node a.js; wc -l out/new.json'), alone('node a.js; head -3 out/*.json'), alone('node a.js; ls src')], ['', '', '', '', 'player.js']);
		});
	});

	test('the places for a moment a command names, whoever makes them', () => {
		assert.deepStrictEqual([
			'cp -R app /tmp/t1 && node /tmp/t1/cli.js', 'mkdir -p out/x tmp/y && cp a.js /tmp/../etc/x; git clone . /private/tmp/t2', 'DB=/tmp/x.json; node cli.js add milk'
		].map(temporaryNamed), [['/tmp/t1', '/tmp/t1/cli.js'], ['/tmp/t2'], ['/tmp/x.json']]);
	});

	test('AI-104: a file is its own when a try made the place it lies in', () => {
		assert.deepStrictEqual(['/tmp/v/a.mjs', '/private/tmp/v/x/b.json', '/tmp/v2/a.mjs', '/tmp/c.txt'].map(p => isInPlaces(p, ['/tmp/v', '/tmp/c.txt'])), [true, true, false, true]);
	});

	test('AI-104: a command that was stopped while its programs only waited: why nothing came out, and what ends it', () => {
		const ends = 'A program can have done everything and still not end, as long as a timer, a server, a window or a connection of it is open. Let a script of yours end itself as its last step, in Node with process.exit(0).)';
		const script = (then: string) => `cat > /tmp/v/w.mjs <<'EOF'\nimport './a | b.js';\nserver.listen(0);\nEOF\ncd app && node /tmp/v/w.mjs${then}`;
		assert.deepStrictEqual([
			neverEnded(script(' 2>&1 | tail -12'), THEY_WAITED), neverEnded(script(' 2>&1 | grep plays; echo "exit: $?"'), `\n${THEY_WAITED}`), neverEnded(script(' | tail -3'), `case 1.1: on\n${THEY_WAITED}`), neverEnded(script(''), THEY_WAITED), neverEnded(script(' | tail -3'), '')
		], [`(Nothing it printed is here: "tail" gives that out only when the program before it has ended. ${ends}`, `(Nothing it printed is here: "grep" gives that out only when the program before it has ended. ${ends}`, `(${ends}`, `(${ends}`, undefined]);
	});

	test('only what lies in a temporary folder is still there after a run', () => {
		assert.deepStrictEqual(['cat /tmp/x/a.log', 'cat out/a.log', 'cd /tmp/x && cat a.log', 'cat /tmp/x/a.log out/b.log', 'ls'].map(c => areLeft(filesRead(c))), [true, false, true, false, false]);
	});

	test('what it starts or reads was made by commands before it: they run first, in their order, each once', () => {
		const calls = [
			callOf(1, 'mkdir -p /tmp/w1 && cp -R . /tmp/w1/shop'), callOf(2, 'cd /tmp/w1/shop && npm run build'), callOf(3, 'node other.js'), callOf(4, 'npm run build', {}), callOf(5, 'npm run build'),
			callOf(6, 'node check.js > /tmp/w2/out.log'), callOf(7, 'cat facts.json > /tmp/f.txt'), callOf(8, 'grep -c x /tmp/w2/out.log')
		];
		const of = (what: string, no = 9, from?: ILookCall) => neededBefore({ no, what, from }, calls).map(c => c.no);
		assert.deepStrictEqual([of('node /tmp/w1/shop/cli.js'), of('grep plays /tmp/w2/out.log'), of('node cli.js'), of('node cli.js', 4), of('cat /tmp/other.txt', 4)], [[1, 2, 4], [4, 6], [4], [], []]);
		// (the file it reads stands in no words of the run that has written it)
		assert.deepStrictEqual([of('read_file /var/folders/a/b/T/anyagent-output-1/1.log', 4, calls[2]), neededBefore({ no: 3, what: 'cat /tmp/x/out.txt' }, [callOf(1, 'mkdir -p /tmp/x'), callOf(2, 'python3 report.py /tmp/x/out.txt')]).map(c => c.no)], [[3], [1, 2]]);
	});

	test('AI-104: a sign in a script makes no file, a word is no folder, and what really writes one is still found', () => {
		const script = (name: string, then = '') => `cat > /tmp/${name}.mjs <<'EOF'\nconst some = all.filter(x => x.n > 0);\nif (some.length > 1) { console.log("a > b", \`<b>${'$'}{some}</b> > c\`); }\nEOF\nnode /tmp/${name}.mjs${then}`;
		const calls = [
			callOf(1, script('one')), callOf(2, script('two', ' > /tmp/two.log')), callOf(3, `node -e "console.log(1 > 0, [1].map(x => x))"`), callOf(4, `sed 's/a/<b>/' old/n.json > new/n.json`), callOf(5, `node check.js > "/tmp/a b.log"`),
			callOf(6, 'node check.js > 0.log'), callOf(7, 'node check.js 2>&1 | tee run/all.log | tail -2'), callOf(8, `bash -c 'node check.js > in/shell.log'`), callOf(9, `bash <<EOF\nnode check.js > in/lines.log\nEOF`), callOf(10, `cat > go.sh <<'EOF'\nnode check.js > in/file.log\nEOF\nsh go.sh`)
		];
		const of = (what: string) => neededBefore({ no: 11, what }, calls).map(c => c.no);
		// (nothing of the signs in the scripts: 0, x, c, b)
		assert.deepStrictEqual([`git log | head -10; echo '--- the new files: 0 ---'; echo "b = 1, x, c"`, 'cat 10.log'].map(of), [[], []]);
		assert.deepStrictEqual(['node /tmp/one.mjs --again', 'grep -c x /tmp/two.log', 'diff old/n.json new/n.json', 'ls new/', 'cd new/ && cat n.json', 'cat "/tmp/a b.log"', 'cat 0.log', 'cat run/all.log', 'cat in/shell.log', 'cat in/lines.log', 'cat in/file.log'].map(of),
			[[1], [2], [4], [4], [4], [5], [6], [7], [8, 9, 10], [8, 9, 10], [8, 9, 10]]);
	});

	test('AI-104: a file that is not there now was made by a command before it, or belongs to the work', () => {
		const calls = [callOf(1, 'node make.js /tmp/x')], own = [...calls, callOf(2, `node -e "save(join(dir, 'facts.json'))"`)];
		const lacks = `Error: ENOENT: no such file or directory, open '/tmp/x/facts.json'`;
		assert.deepStrictEqual([missesFile(lacks, 'case 1.1: on', own), missesFile(lacks, 'case 1.1: on', calls), missesFile(lacks, lacks, own), missesFile('case 1.1: off', 'case 1.1: on', own)], [true, false, false, false]);
		assert.deepStrictEqual([neededBefore({ no: 3, what: 'node read.js' }, own).length, neededBefore({ no: 3, what: 'node read.js' }, [...own, callOf(4, 'node later.js')], true).map(c => c.no)], [0, [1, 2]]);
	});

	test('AI-145: a slow run that a later one does all over again does not run again before it', () => {
		const start = (log: string, then = `tail -3 ${log}`) => `cd /code/shop && SHOW=1 node /tmp/try.ts > ${log} 2>&1; echo "EXIT=$?" >> ${log}; ${then}`;
		const fix = (word: string, then = '') => `cd /tmp && python3 - <<'PY'\np='/tmp/try.ts'\ns=open(p).read().replace('a', '${word}')\nopen(p,'w').write(s)\nPY${then}`;
		const slow = (no: number, what: string): ILookCall => ({ ...callOf(no, what), ms: 240_000 });
		const calls = [callOf(1, `cat > /tmp/try.ts <<'EOF'\nrun();\nEOF`), slow(2, start('/tmp/one.log')), callOf(3, fix('b')), slow(4, fix('c', `\n${start('/tmp/two.log')}`)), slow(5, start('/tmp/three.log')), callOf(6, fix('d'))];
		const spared = (call: Pick<ILookCall, 'what' | 'from' | 'fromToo'>, all = calls) => doneAgain(neededBefore({ no: 9, ...call }, all), call).map(c => c.no);
		// (the one that changes the script as well always runs: what comes after it changes what it has left)
		assert.deepStrictEqual([neededBefore({ no: 9, what: start('/tmp/last.log') }, calls).map(c => c.no), spared({ what: start('/tmp/last.log') })], [[1, 2, 3, 4, 5, 6], [2, 5]]);
		assert.deepStrictEqual([
			// what an earlier one alone has written is read
			spared({ what: start('/tmp/last.log', 'diff /tmp/one.log /tmp/last.log') }),
			// it writes the same file anew
			spared({ what: start('/tmp/one.log', 'cat /tmp/one.log') }),
			// other words, another folder, another value, or nothing that starts it again
			spared({ what: start('/tmp/last.log').replace('try.ts', 'try.ts --short') }, calls.slice(0, 3)), spared({ what: start('/tmp/last.log').replace('/code/shop', '/code/old') }, calls.slice(0, 3)),
			spared({ what: start('/tmp/last.log').replace('SHOW=1', 'SHOW=2') }, calls.slice(0, 3)), spared({ what: 'grep -c run /tmp/try.ts' }, calls.slice(0, 3)),
			// it wrote what is read now
			spared({ what: start('/tmp/last.log'), from: calls[1] }), spared({ what: start('/tmp/last.log'), fromToo: [calls[4]] }),
			// quick ones run as ever
			spared({ what: start('/tmp/last.log') }, calls.map(c => ({ ...c, ms: 900 })))
		], [[5], [2, 5], [], [], [], [], [5], [2], []]);
	});

	test('AI-117: a proof that began in the wrong folder says nothing of the work', () => {
		const found = { ...callOf(1, 'cd "/code/my shop" && node receipt.mjs'), text: 'exit_code: 0\nTotal: $12.50' };
		const of = (what: string, text: string, calls = [found]) => inWrongFolder({ what, text }, calls);
		const lacks = `exit_code: 1\nError: Cannot find module '/work/receipt.mjs'`;
		assert.deepStrictEqual([
			of('out=$(node receipt.mjs); [ "$out" = "Total: $12.50" ]', lacks),
			of('node -e "import(\'./receipt.mjs\')"', `Error [ERR_MODULE_NOT_FOUND]: Cannot find module '/work/receipt.mjs' imported from /work/[eval1]`),
			of('python3 receipt.mjs', `python3: can't open file '/work/receipt.mjs': [Errno 2] No such file or directory`)
		].map(x => x?.folder), ['/code/my shop', '/code/my shop', '/code/my shop']);
		assert.deepStrictEqual([
			// (it went there and does not find it: then it is not there)
			of('cd "/code/my shop" && node receipt.mjs', lacks),
			// (a program of the work asks for a file that is not there: a fault)
			of('node receipt.mjs', `Error [ERR_MODULE_NOT_FOUND]: Cannot find module '/work/receipt.mjs' imported from /work/shop.mjs`),
			of('node receipt.mjs', `Error: Cannot find module './receipt.mjs'\nRequire stack:\n- /work/shop.js`),
			// (its command does not name it, no other one found it, or with its whole path)
			of('npm test', lacks), of('node receipt.mjs', lacks, [callOf(1, 'cd /code && npm test')]), of('node receipt.mjs', lacks, [{ ...found, text: lacks }]), of('node /work/receipt.mjs', lacks),
			of('node receipt.mjs', 'exit_code: 1\nTotal: $1250.00')
		], Array(8).fill(undefined));
	});

	test('a folder that an earlier command only printed is from that time', () => {
		const calls = [callOf(1, 'd=$(mktemp -d) && cp -R app $d/ && echo $d', { text: '/tmp/tmp.1Bc' }), callOf(2, 'mkdir -p /tmp/w && node cli.js', { text: 'saved in /tmp/w/a.txt and /tmp/v/b.txt' })];
		const of = (what: string, isWork = false) => printedFolder({ no: 3, what }, calls, () => isWork);
		assert.deepStrictEqual([of('cd /tmp/tmp.1Bc/app && node cli.js'), of('cd /tmp/tmp.1Bc/app && node cli.js', true), of('cat /tmp/w/a.txt'), of('mkdir -p /tmp/v && node cli.js > /tmp/v/b.txt'), of('node cli.js')], ['/tmp/tmp.1Bc', undefined, undefined, undefined, undefined]);
	});

	test('what gets something for the work is no check of it; git commit runs the hooks it has to do with', () => {
		assert.deepStrictEqual(['npm install', 'npm ci && npm test', 'pip install -r r.txt', 'npx playwright install', 'docker compose up -d', 'node check.mjs', 'npm test', './prog 3'].map(triesTheWork), [false, true, false, false, false, true, true, true]);
		assert.deepStrictEqual(['cp hooks/pre-commit .git/hooks/ && git commit -m x', 'git -c core.hooksPath=hooks commit -m x', 'git add a && git commit -m x', 'ls .git/hooks'].map(c => runsSomething(c)), [true, true, false, false]);
	});

	test('a program of the project in a file that awk, sed or jq runs is one; the names of what runs, without the builds', () => {
		assert.deepStrictEqual(['awk -f report.awk data.csv', 'jq -rf sum.jq a.json', `awk '{ print $1 }' data.csv`, 'jq .a a.json', 'sed -n 1,5p a.ts'].map(c => runsSomething(c)), [true, true, false, false, false]);
		assert.deepStrictEqual([runsSomething('npx tsc --noEmit; cat facts.json', false), runsSomething('npx tsc --noEmit; node a.js', false), checksIn('cd app && npm run build && node scripts/check.mjs dark > /tmp/a.log; tail /tmp/a.log')], [false, true, ['check.mjs']]);
	});

	test('AI-104: the texts for people a command reads, with the folder it went into: no code, and nothing from a temporary folder', () => {
		assert.deepStrictEqual([
			textsRead(`cd /work/app && grep -n '571' docs/report.md | head -5; cat src/a.ts notes.txt`),
			textsRead('cd /work && cd app && cat ./README.md; cat /other/CHANGES.markdown'),
			textsRead('cat /tmp/out.txt; cd /tmp/x && cat report.md'), textsRead('cat docs/*.md "$F.md"'), textsRead('node check.js')
		], [['/work/app/docs/report.md', '/work/app/notes.txt'], ['/work/app/./README.md', '/other/CHANGES.markdown'], [], [], []]);
	});
});
