/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { asksGit, foldersOfCommand, leavesAllElse, loadsByItself, namesInCommand, namesInScript, programsOfTests, scriptsStarted, wholePath } from '../../../common/orchestration/seenByTest.js';

/* AI-45: what a test can see, read from its command and from the scripts it runs. In doubt it is more, never less. */
suite('AI-45 what a test can see', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the folders a command runs in', () => {
		const table: [string, readonly string[] | undefined][] = [
			['npm test', ['/p']], ['cd web && npm test', ['/p/web']], ['cd /q/ && npm test', ['/q']], ['cd ../lib && cd sub && make test', ['/lib', '/lib/sub']],
			['npm run lint && cd web && npm test', ['/p', '/p/web']], ['cd "$DIR" && npm test', undefined], ['cd ~/shop && npm test', undefined], ['cd - && npm test', undefined]
		];
		assert.deepStrictEqual(table.map(([c]) => foldersOfCommand(c, '/p')), table.map(x => x[1]));
		assert.deepStrictEqual([foldersOfCommand('npm test', undefined), foldersOfCommand('cd /p && npm test', undefined)], [undefined, ['/p']]);
	});

	test('the names in a command and in a script', () => {
		const table: [string, string[]][] = [
			['for f in /tmp/check/*.mjs; do node "$f" || exit 1; done', ['/tmp/check/*.mjs']],
			['node scripts/check.mjs --config=./a.json > out.log 2>&1', ['scripts/check.mjs', './a.json', 'out.log']],
			['python3 -c "print(open(\'data/x.csv\').read())"', ['data/x.csv']],
			['curl -s http://localhost:3000/health', []], ['node "my checks/a b.js"', ['my checks/a b.js', 'checks/a', 'b.js']], ['npm test', []], ['node a.js --env .env', ['a.js', '.env']]
		];
		assert.deepStrictEqual(table.map(([c]) => namesInCommand(c).filter(n => n !== 'my')), table.map(x => x[1]));
		const script = [
			'import { a } from "./lib/a.mjs";', 'import(\'file:///q/lib/b.mjs\');', 'const data = `/q/data/list.json`;', 'const other = `${root}/x/y.js`;', 'fetch("https://example.org/a/b.js");',
			'cat /q/notes/today.txt | wc -l', '// see /q/docs/why.md', 'const re = /ab\\/cd/g;'
		].join('\n');
		assert.deepStrictEqual(namesInScript(script).sort(), ['./lib/a.mjs', '/q/data/list.json', '/q/docs/why.md', '/q/lib/b.mjs', '/q/notes/today.txt']);
		// what it loads without the ending of the file
		assert.deepStrictEqual(namesInScript('const r = require("./lib/rules");\nimport x from \'../shop\';\nimport { y } from "./y.mjs";\nimport fs from "fs";').sort(), ['../shop', '../shop.*', './lib/rules', './lib/rules.*', './y.mjs']);
		assert.deepStrictEqual(namesInScript('import json, rules\nfrom lib.shop import a\n  import late as l; late.go()\nfrom .near import b'), ['./json.py', './rules.py', './lib/shop.py', './late.py', './near.py']);
	});

	test('what a name means: nothing of the system, "~" is the folder of the user', () => {
		const table: [string, string | undefined][] = [['a/../b.js', '/p/b.js'], ['/private/tmp/x.js', '/tmp/x.js'], ['~/x.js', '/home/me/x.js'], ['/usr/bin/env', undefined], ['/dev/null', undefined], ['/', undefined]];
		assert.deepStrictEqual(table.map(([n]) => wholePath(n, '/p', '/home/me')), table.map(x => x[1]));
		assert.strictEqual(wholePath('~/x.js', '/p', undefined), undefined);
	});

	test('scripts of package.json, programs that load files by themselves, and those that ask git', () => {
		assert.deepStrictEqual(['npm test', 'npm run -s check:all && pnpm lint', 'yarn e2e'].map(scriptsStarted), [['test'], ['check:all', 'lint'], ['e2e']]);
		const loads = ['npx jest', 'pytest -q', 'python3 -m unittest', 'npm test', 'npm run test', 'go test ./...', 'cargo test', 'node --test', './gradlew check'];
		const no = ['node scripts/check.mjs', 'npm run check', 'python3 check.py', 'bash latest.sh', 'cat contest/a.txt'];
		assert.deepStrictEqual([loads.filter(c => !loadsByItself(c)), no.filter(loadsByItself)], [[], []]);
		const git = ['git log -1', 'npm test && git diff --quiet', 'b=$(git rev-parse HEAD)', 'execFileSync("git", ["log"])', 'gh pr view'];
		const without = ['cat .gitignore', 'ls .git/hooks', 'node a.js --no-git', 'grep -r digit src', 'https://github.com/a/b.git'];
		assert.deepStrictEqual([git.filter(c => !asksGit(c)), without.filter(asksGit)], [[], []]);
	});

	test('commands that surely leave alone what no file shows; every other one may have changed it', () => {
		const tests = programsOfTests(['cd /p && for t in dark light; do node scripts/look.mjs $t || exit 1; done', 'KEY=1 node scripts/shop.mjs']);
		const yes = [
			'cd /p && grep -rn "a > b" src | head -5; echo "exit=$?"', 'sleep 20; tail -5 /tmp/run.log', 'for f in a b; do echo "== $f"; ls /p/$f; done', 'while ! grep -q done /tmp/a.log; do sleep 2; done', 'awk \'{print $NF, $5}\' a.txt',
			'git add -A && git commit -q -m "add a list" && git push', 'git commit -F - <<\'EOF\'\nadd `x` and $(y)\nEOF', 'git -C /p log -1', 'git reset --soft HEAD~1', 'git rm --cached a.log', 'echo "$(git rev-parse HEAD)"',
			'npm test', 'npm run build 2>&1 | tail -3', 'python3 -m pytest -q', 'node scripts/shop.mjs > /tmp/x.log 2>&1', 'for t in dark light; do node scripts/look.mjs $t; done', 'node --check a.mjs', 'node scripts/zoom_check.mjs light', 'bash tests/all.sh',
			'mkdir -p /tmp/try && cp src/a.ts /tmp/try/a.ts', 'rm -f src/old.ts', 'cat > /tmp/a.mjs <<\'EOF\'\nconst a = `x`;\nEOF',
			'node -e "const f = require(\'./facts.json\'); console.log(f.a)"', 'python3 -c "import json; print(json.load(open(\'a.json\'))[\'a\'])"', 'node -e "const fs = require(\'fs\'); process.stdout.write(fs.readFileSync(\'a.txt\', \'utf8\'))"'
		];
		const no = [
			'node scripts/import.js', 'python3 manage.py loaddata a', 'bash scripts/restart.sh', 'git clean -fdX', 'git stash', 'git checkout main', 'git reset --hard', 'mv dist data', 'rm -rf node_modules/dep', 'rm -rf dist/*', 'npm run reset', 'npm run db:seed',
			'kill 123', 'docker compose up -d', 'psql -c "delete from a"', 'npm install', 'curl -X POST http://localhost:3000/reset', 'node server.js &', 'nohup node server.js > log 2>&1 &', './run.sh', 'chmod -x run',
			'echo "$(node scripts/import.js)"', 'echo `node scripts/import.js`', 'cat <(node scripts/import.js)', 'find . -name "*.db" -delete', 'sed -i "" s/a/b/ a.env', 'awk \'BEGIN { system("rm a") }\'', 'python3 - <<\'EOF\'\nimport os\nEOF', 'cat a | sh', 'node scripts/shop.mjs reset',
			'node -e "require(\'./lib/db\').reset()"', 'node -e "const { rmSync } = require(\'fs\'); rmSync(\'a\')"', 'node -e "require(\'fs\').writeFileSync(\'a\', \'\')"', 'node -e "fetch(\'http://localhost:3000/reset\')"', 'python3 -c "import subprocess; subprocess.run([\'x\'])"', 'python3 -c "open(\'a\', \'w\')"'
		];
		assert.deepStrictEqual([yes.filter(c => !leavesAllElse(c, tests)), no.filter(c => leavesAllElse(c, tests))], [[], []]);
	});
});
