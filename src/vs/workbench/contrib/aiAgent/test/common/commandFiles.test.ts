/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { changesByKind, filesOfCommand } from '../../common/commandFiles.js';

/** AI-07: a file a command works on by its name is taken for its own change; one it only reads, runs or commits is not. */
suite('AI-07 the files a command works on', () => {
	ensureNoDisposablesAreLeakedInTestSuite();
	const FILES = ['/proj/a.ts', '/proj/src/a.ts', '/proj/src/my file.txt'];

	function check(cases: readonly (readonly [string, readonly boolean[]])[], files = FILES, cwd?: string): void {
		for (const [command, want] of cases) {
			const isNamed = filesOfCommand(command, undefined, cwd);
			assert.deepStrictEqual(files.map(f => isNamed(f)), want, command);
		}
	}

	test('by name, from whatever folder', () => check([
		['node fix.js a.ts', [true, true, false]], ['cd src && sed -i "" s/x/y/ a.ts', [true, true, false]], ['prettier --write src/a.ts', [false, true, false]], ['cat > "/proj/a.ts" <<EOF', [true, false, false]],
		['python3 -c "open(\'../src/a.ts\',\'w\')"', [false, true, false]], ['rm "src/my file.txt"', [false, false, true]], ['npm test', [false, false, false]], ['node ba.ts a.tsx a.ts.map lib/a.ts', [false, false, false]],
		['tool --out=./a.ts;ls', [true, true, false]], ['node src\\a.ts', [false, false, false]], ['node fix.js src\\a.ts', [false, true, false]], ['', [false, false, false]]
	]));

	test('AI-43: what a command changes by its kind, though it does not name it', () => {
		const files = ['/proj/src/a.ts', '/proj/package.json', '/proj/build/x.js'];
		for (const [command, want] of [
			['git checkout main', [true, true, true]], ['git -C . stash pop', [true, true, true]], ['git stash list && node a.js', [false, false, false]], ['git commit -am x', [false, false, false]], ['bash -c "git merge x"', [true, true, true]],
			// git writes only what it is told to, and a new branch, a reset without --hard or a look at the list writes nothing
			['git checkout -b fix && npm test', [false, false, false]], ['git switch -c fix', [false, false, false]], ['git checkout -b fix origin/main', [true, true, true]], ['git checkout -- src', [true, false, false]], ['git checkout HEAD -- src/a.ts', [true, false, false]], ['git checkout lib/b.ts', [false, false, false]],
			['git restore src/b.ts', [false, false, false]], ['git restore .', [true, true, true]], ['git restore --staged .', [false, false, false]], ['git reset -q', [false, false, false]], ['git reset --soft HEAD~1', [false, false, false]], ['git reset --hard', [true, true, true]], ['git rm --cached x.log', [false, false, false]], ['git rm -r src', [true, false, false]],
			['git clean -nd', [false, false, false]], ['git stash drop', [false, false, false]], ['git stash push -- src', [true, false, false]], ['cd /other && git pull && npm test', [false, false, false]], ['git -C /other pull', [false, false, false]], ['cd src && git pull', [true, true, true]], ['git apply --check x.patch', [false, false, false]],
			// however the program is started
			['npx -y prettier@3 --write .', [true, true, true]], ['npx @biomejs/biome@latest check --write src', [true, false, false]], ['pnpm exec prettier --write src', [true, false, false]], ['yarn eslint src --fix', [true, false, false]], ['npm exec -- prettier --write .', [true, true, true]], ['pnpm prettier --check .', [false, false, false]],
			['python3 -m black src', [true, false, false]], ['uv run ruff format src', [true, false, false]], ['poetry run black src', [true, false, false]], ['go fmt ./...', [true, true, true]], ['cargo clippy --fix --allow-dirty', [true, true, true]], ['prettier --config x.json --write src', [true, false, false]], ['patch -p1 < x.patch', [true, true, true]],
			['pnpm --filter web add zod', [false, true, false]], ['npm --prefix web install', [false, true, false]], ['yarn workspace web add zod', [false, true, false]], ['pnpm -F web test', [false, false, false]], ['npm audit', [false, false, false]], ['npm audit fix', [false, true, false]],
			['(cd build && npm ci); npx prettier --write src', [true, true, false]], ['(cd build && prettier --write .)', [false, false, true]],
			['npm install lodash', [false, true, false]], ['yarn', [false, true, false]], ['npm test', [false, false, false]], ['npm run format', [false, false, false]], ['node gen.js src', [false, false, false]],
			['npx prettier --write .', [true, true, true]], ['npx prettier --write src', [true, false, false]], ['npx prettier --check .', [false, false, false]], ['cd src && eslint --fix .', [true, false, false]], ['ruff check --fix', [true, true, true]],
			['cd /other && black .', [false, false, false]], ['rm -rf build', [false, false, true]], ['cp -r x /proj/src', [true, false, false]], ['cp -r src /tmp/backup', [false, false, false]], ['tar czf /tmp/b.tgz src', [false, false, false]], ['rsync -a src/ /tmp/b/', [false, false, false]], ['tar xzf x.tgz -C src', [true, false, false]], ['cp x.ts src', [false, false, false]], ['cp lib/a.ts src', [true, false, false]], ['cargo fmt', [true, true, true]], ['', [false, false, false]]
		] as const) {
			assert.deepStrictEqual([files.map(f => changesByKind(command, '/proj')(f)), command], [want, command]);
		}
		// (nobody knows the folder it runs in: a folder is found by its name)
		assert.deepStrictEqual(['prettier --write src', 'prettier --write .', 'rm -rf lib'].map(c => changesByKind(c)('/proj/src/a.ts')), [true, true, false]);
	});

	test('not what it only reads, runs, tests or commits; what another part of the line writes counts', () => check([
		['node --test src/a.ts', [false, false, false]], ['node a.ts', [false, false, false]], ['npx jest src/a.ts', [false, false, false]], ['npm test -- src/a.ts', [false, false, false]],
		['grep -c x src/a.ts && npm test', [false, false, false]], ['cat a.ts', [false, false, false]], ['git commit -m "tidy a.ts"', [false, false, false]], ['git add src/a.ts && git commit -m x', [false, false, false]],
		['git checkout -- src/a.ts', [false, true, false]], ['git -C src mv b.ts a.ts', [true, true, false]], ['git -C src diff a.ts', [false, false, false]], ['node --test src/a.ts && sed -i "" s/x/y/ src/a.ts', [false, true, false]], ['node a.ts src/a.ts', [false, true, false]]
	]));

	test('by a pattern, from the folder the command runs in', () => {
		check([['sed -i "" s/x/y/ src/*.ts', [false, true, false]], ['prettier --write "**/*.{ts,js}"', [true, true, false]], ['sed -i "" s/x/y/ *.ts', [true, false, false]], ['cat src/*.ts', [false, false, false]]], FILES, '/proj');
		check([['sed -i "" s/x/y/ *.ts', [false, true, false]]], FILES, '/proj/src');
	});

	test('what stands before the program, and the program itself, name nothing', () => check([
		['NODE_ENV=test node src/a.ts', [false, false, false]], ['npx tsx src/a.ts', [false, false, false]], ['timeout 60 node a.ts', [false, false, false]], ['env A=1 nice node a.ts', [false, false, false]], ['./a.ts x', [false, false, false]],
		['npx eslint src/a.ts', [false, false, false]], ['npx eslint --fix src/a.ts', [false, true, false]], ['NODE_ENV=test npx prettier --write src/a.ts', [false, true, false]], ['GIT_EDITOR=true git commit -m "tidy a.ts"', [false, false, false]],
		['python3 -m py_compile src/a.ts', [false, false, false]], ['deno test src/a.ts', [false, false, false]], ['npx playwright test src/a.ts', [false, false, false]], ['go run src/a.ts', [false, false, false]], ['npm run fmt -- src/a.ts', [false, true, false]],
		['npx tsx fix.ts src/a.ts', [false, true, false]], ['cp src/a.ts b.ts', [false, false, false]], ['cp b.ts src/a.ts', [false, true, false]], ['mv src/a.ts b.ts', [false, true, false]]
	]));

	test('the words of a quoted script say nothing about the program; what code only loads is not written', () => check([
		['sed -i "" "s/ jest / vitest /" a.ts', [true, true, false]], ['node -e "require(\'fs\').writeFileSync(\'src/a.ts\', \'node --test\')"', [false, true, false]], ['node --eval "fs.writeFileSync(\'src/a.ts\', 1)"', [false, true, false]],
		['node -e "const { x } = require(\'./src/a.ts\'); process.exit(x)"', [false, false, false]], ['node --input-type=module -e "import { x } from \'./src/a.ts\'"', [false, false, false]], ['sort -o a.ts a.ts', [true, true, false]], ['sort a.ts', [false, false, false]],
		['bash -c "sed -i s/x/y/ src/a.ts"', [false, true, false]], ['bash -c "node src/a.ts"', [false, false, false]]
	]));

	test('each part of the line has its own folder', () => check([
		['cd src && sed -i "" s/x/y/ *.ts && cd .. && npm run build', [false, true, false]], ['cd src && cp ../*.ts . && cd ..', [false, true, false]], ['cd /proj/src; prettier --write *.ts', [false, true, false]], ['prettier --write *.ts && cd src', [true, false, false]]
	], FILES, '/proj'));

	test('a pattern that begins with a variable, or with everything outside, names no file of the project', () => {
		const lines = ['npm run build && rm -f "$TMPDIR"/*', 'd=$(mktemp -d) && npm run build && rm -rf "$d"/*', 'cp -r $OUT/* dist/', 'rm -f ../*', 'cp ../shared/*.ts docs/', 'rm -f ~/x/*', 'rm -f /tmp/x/*', 'cd $X && rm -f *'];
		check(lines.map(l => [l, [false, false, false]]), FILES, '/proj');
		check(lines.map(l => [l, [false, false, false]]));
	});

	test('the files a program is given by find, or by the part before it', () => {
		const all = ['/proj/a.ts', '/proj/src/a.ts', '/proj/src/deep/b.ts', '/proj/src/c.md'];
		check([
			['find src -name "*.ts" -exec sed -i "" s/x/y/ {} +', [false, true, true, false]], ['find . -name "*.md" -delete', [false, false, false, true]], ['find src -type f -exec sed -i "" s/x/y/ {} +', [false, true, true, true]],
			['find src -name "*.ts" -exec grep -l x {} +', [false, false, false, false]], ['find src -name "*.ts" | xargs sed -i "" s/x/y/', [false, true, true, false]], ['find src -name "*.ts" | xargs -n 1 grep x', [false, false, false, false]],
			['grep -rl x src | xargs sed -i "" s/x/y/', [false, true, true, true]], ['git ls-files "*.ts" | xargs npx prettier --write', [true, true, true, false]], ['git grep -l x | xargs sed -i "" s/x/y/', [true, true, true, true]], ['rg -l x | xargs sed -i "" s/x/y/', [true, true, true, true]], ['rg -l x src | xargs sed -i "" s/x/y/', [false, true, true, true]], ['rg -l x | xargs cat', [false, false, false, false]], ['find src -name "*.ts"', [false, false, false, false]]
		], all, '/proj');
	});

	test('what is moved or copied into a folder has its name of before there; a folder that is new belongs to the command', () => {
		const all = ['/proj/src/a.ts', '/proj/lib/a.ts', '/proj/lib/deep/b.md', '/proj/lib/x.js'];
		check([['mv src/*.ts lib/', [true, true, false, false]], ['cp src/*.ts lib', [false, true, false, false]], ['git mv src lib', [false, false, false, false]]], all, '/proj');
		const isNamed = filesOfCommand('git mv src lib', undefined, '/proj');
		assert.deepStrictEqual(all.map(f => isNamed(f, true)), [false, true, true, true]);
	});
});
