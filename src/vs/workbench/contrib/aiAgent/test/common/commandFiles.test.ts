/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { filesOfCommand } from '../../common/commandFiles.js';

/** AI-07: a file a command works on by its name is taken for its own change; one it only reads, runs or commits is not. */
suite('AI-07 the files a command works on', () => {
	ensureNoDisposablesAreLeakedInTestSuite();
	const FILES = ['/proj/a.ts', '/proj/src/a.ts', '/proj/src/my file.txt'];

	function check(cases: readonly (readonly [string, readonly boolean[]])[]): void {
		for (const [command, want] of cases) {
			const isNamed = filesOfCommand(command);
			assert.deepStrictEqual(FILES.map(f => isNamed(f)), want, command);
		}
	}

	test('by name, from whatever folder', () => check([
		['node fix.js a.ts', [true, true, false]], ['cd src && sed -i "" s/x/y/ a.ts', [true, true, false]], ['prettier --write src/a.ts', [false, true, false]], ['cat > "/proj/a.ts" <<EOF', [true, false, false]],
		['python3 -c "open(\'../src/a.ts\',\'w\')"', [false, true, false]], ['rm "src/my file.txt"', [false, false, true]], ['npm test', [false, false, false]], ['node ba.ts a.tsx a.ts.map lib/a.ts', [false, false, false]],
		['tool --out=./a.ts;ls', [true, true, false]], ['node src\\a.ts', [false, false, false]], ['node fix.js src\\a.ts', [false, true, false]], ['', [false, false, false]]
	]));

	test('AI-43: what it reaches without naming the very file has no known author, whatever program does it', () => {
		const lines = [
			// git, formatters, package managers
			'git checkout main', 'git checkout src', 'git checkout -- .', 'git restore src', 'git reset --hard', 'git stash pop', 'git clean -fd', 'git pull && npm test', 'git rm -r src', 'git mv src lib', 'npx prettier --write .', 'npx prettier --write src', 'eslint --fix src', 'black .', 'cargo fmt', 'npm install a', 'npm run format',
			// a pattern, a folder, what is copied or moved into one, what another program gives it
			'sed -i "" s/x/y/ src/*.ts', 'prettier --write "**/*.{ts,js}"', 'rm -rf src', 'rm -f src/*', 'cp -r lib src', 'cp lib/b.ts src', 'mv lib/* src/', 'tar xzf x.tgz -C src', 'find src -name "*.ts" -exec sed -i "" s/x/y/ {} +', 'find . -name a.ts -delete', 'grep -rl x src | xargs sed -i "" s/x/y/', 'git ls-files "*.ts" | xargs npx prettier --write',
			'for f in src/*.ts; do sed -i "" s/x/y/ "$f"; done', 'cd src && cp ../lib/*.ts .', 'rm -rf "$d"/*', 'node gen.js src'
		];
		check(lines.map(l => [l, [false, false, false]]));
	});

	test('not what it only reads, runs, tests or commits; what another part of the line writes counts', () => check([
		['node --test src/a.ts', [false, false, false]], ['node a.ts', [false, false, false]], ['npx jest src/a.ts', [false, false, false]], ['npm test -- src/a.ts', [false, false, false]],
		['grep -c x src/a.ts && npm test', [false, false, false]], ['cat a.ts', [false, false, false]], ['git commit -m "tidy a.ts"', [false, false, false]], ['git add src/a.ts && git commit -m x', [false, false, false]],
		['git checkout -- src/a.ts', [false, true, false]], ['git -C src mv b.ts a.ts', [true, true, false]], ['git -C src diff a.ts', [false, false, false]], ['node --test src/a.ts && sed -i "" s/x/y/ src/a.ts', [false, true, false]], ['node a.ts src/a.ts', [false, true, false]]
	]));

	test('what stands before the program, and the program itself, name nothing', () => check([
		['NODE_ENV=test node src/a.ts', [false, false, false]], ['npx tsx src/a.ts', [false, false, false]], ['timeout 60 node a.ts', [false, false, false]], ['env A=1 nice node a.ts', [false, false, false]], ['./a.ts x', [false, false, false]],
		['npx eslint src/a.ts', [false, false, false]], ['npx eslint --fix src/a.ts', [false, true, false]], ['NODE_ENV=test npx prettier --write src/a.ts', [false, true, false]], ['GIT_EDITOR=true git commit -m "tidy a.ts"', [false, false, false]],
		['python3 -m py_compile src/a.ts', [false, false, false]], ['deno test src/a.ts', [false, false, false]], ['npx playwright test src/a.ts', [false, false, false]], ['go run src/a.ts', [false, false, false]], ['npm run fmt -- src/a.ts', [false, true, false]],
		['npx tsx fix.ts src/a.ts', [false, true, false]], ['cp src/a.ts b.ts', [false, false, false]], ['cp b.ts src/a.ts', [false, true, false]], ['mv src/a.ts b.ts', [false, true, false]],
		['if grep -q x src/a.ts; then npm run build; fi', [false, false, false]], ['[ -f src/a.ts ] && npm run build', [false, false, false]], ['CI=1 cat src/a.ts && npm run build', [false, false, false]], ['timeout 60 grep x src/a.ts; npm run build', [false, false, false]],
		['if grep -q x b.ts; then sed -i.bak s/x/y/ src/a.ts; fi', [false, true, false]], ['CI=1 sed -i "" s/x/y/ src/a.ts', [false, true, false]]
	]));

	test('a project in a folder with a blank in its name: the whole path names the file', () => {
		const files = ['/My Projects/shop/src/a.ts', '/My Projects/shop/a.ts'];
		assert.deepStrictEqual(['sed -i "" s/x/y/ "/My Projects/shop/src/a.ts"', 'node gen.js > "/My Projects/shop/src/a.ts"', 'cat "/My Projects/shop/src/a.ts"'].map(c => files.map(f => filesOfCommand(c)(f))), [[true, false], [true, false], [false, false]]);
	});

	test('the words of a quoted script say nothing about the program; what code only loads is not written', () => check([
		['sed -i "" "s/ jest / vitest /" a.ts', [true, true, false]], ['node -e "require(\'fs\').writeFileSync(\'src/a.ts\', \'node --test\')"', [false, true, false]], ['node --eval "fs.writeFileSync(\'src/a.ts\', 1)"', [false, true, false]],
		['node -e "const { x } = require(\'./src/a.ts\'); process.exit(x)"', [false, false, false]], ['node --input-type=module -e "import { x } from \'./src/a.ts\'"', [false, false, false]], ['sort -o a.ts a.ts', [true, true, false]], ['sort a.ts', [false, false, false]],
		['bash -c "sed -i s/x/y/ src/a.ts"', [false, true, false]], ['bash -c "node src/a.ts"', [false, false, false]]
	]));
});
