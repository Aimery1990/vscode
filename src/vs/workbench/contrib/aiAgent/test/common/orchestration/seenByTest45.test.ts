/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { asksGit, changesNoFile, foldersOfCommand, loadsByItself, namesInCommand, namesInScript, scriptsStarted, wholePath } from '../../../common/orchestration/seenByTest.js';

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
			['curl -s http://localhost:3000/health', []], ['node "my checks/a b.js"', ['my checks/a b.js', 'checks/a', 'b.js']], ['npm test', []]
		];
		assert.deepStrictEqual(table.map(([c]) => namesInCommand(c).filter(n => n !== 'my')), table.map(x => x[1]));
		const script = [
			'import { a } from "./lib/a.mjs";', 'import(\'file:///q/lib/b.mjs\');', 'const data = `/q/data/list.json`;', 'const other = `${root}/x/y.js`;', 'fetch("https://example.org/a/b.js");',
			'cat /q/notes/today.txt | wc -l', '// see /q/docs/why.md', 'const re = /ab\\/cd/g;'
		].join('\n');
		assert.deepStrictEqual(namesInScript(script).sort(), ['./lib/a.mjs', '/q/data/list.json', '/q/docs/why.md', '/q/lib/b.mjs', '/q/notes/today.txt']);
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

	test('commands that change what no file shows', () => {
		const yes = [
			'kill 123', 'pkill -f server', 'docker compose up -d', 'psql -c "delete from a"', 'sqlite3 a.db "insert into t values (1)"', 'npm install', 'npm ci', 'pnpm add left-pad', 'pip install x', 'uv sync', 'brew install y',
			'curl -X POST http://localhost:3000/reset', 'curl -s -d "a=1" http://localhost:3000', 'npx prisma migrate deploy', 'npm run migrate', 'npm run db:seed', 'node server.js &', 'nohup node server.js > log 2>&1 &'
		];
		const no = ['npm test', 'npm run build', 'node a.js 2>&1 | tail -5', 'node a.js &> log', 'a && b', 'curl -s http://localhost:3000/health', 'curl -X GET http://localhost:3000', 'git commit -m "add a list"', 'mkdir -p out', 'python3 gen.py > data.json'];
		assert.deepStrictEqual([yes.filter(c => !changesNoFile(c)), no.filter(changesNoFile)], [[], []]);
	});
});
