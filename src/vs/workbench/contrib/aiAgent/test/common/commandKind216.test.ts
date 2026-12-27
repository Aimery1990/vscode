/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { classifyCommand, CommandKind } from '../../common/commandKind.js';

/*
 * CI-216 (ANYAG-0927): the command kinds are decided in code: read-only (runs at once in the project), change (once per
 * project), high risk (every time; git push can be always allowed in a project). Unknown or unreadable: change.
 */
suite('CI-216 command kinds', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const kind = (c: string): CommandKind => classifyCommand(c).kind;
	const check = (list: readonly string[], want: CommandKind) => {
		for (const c of list) {
			assert.strictEqual(kind(c), want, `${JSON.stringify(c)}: ${classifyCommand(c).reason}`);
		}
	};

	test('read-only commands and read-only compound lines', () => {
		check([
			'ls', 'ls -la', 'pwd', 'cat README.md', 'head -n 20 src/a.ts', 'tail -5 log.txt', 'wc -l *.ts', 'grep -rn "TODO" src', 'rg TODO', 'find . -name "*.ts"',
			'stat a', 'du -sh .', 'which node', 'echo hello', 'file a.bin', 'git log', 'git log --oneline -n 5', 'git status', 'git diff', 'git diff HEAD~1 -- src',
			'git show HEAD --stat', 'git branch', 'git branch -a', 'git rev-parse HEAD', 'git blame src/a.ts', 'git stash list', 'git config user.name', 'git remote -v',
			'git tag', 'git tag --list', 'git -C sub log', 'git --no-pager log', 'sed -n 1,5p f', 'sort a.txt', 'uniq a.txt', 'jq .name package.json', 'node --version', 'npm --version',
			'tree -L 2', 'diff a b', 'less a', 'cut -d, -f1 a.csv', 'tr a b', 'basename /a/b', 'date', 'whoami', 'uname -a', 'git clean -n'
		], 'read');
		check([
			'cd x && git log', 'cd src && ls', 'git log | head -5', 'git status && git diff', 'ls; pwd', 'cat a || echo missing', 'grep foo * 2>&1', 'ls 2>/dev/null', 'ls >/dev/null 2>&1',
			'echo $(date)', 'echo `whoami`', 'cat <<EOF\nhello\nEOF', '(cd a && ls)', 'find . -type f | wc -l', 'git log --oneline | grep fix | head -3', 'cat a\\ b',
			'git log -n 3 && git show HEAD', 'ls src | sort | uniq', 'bash -c "git status"'
		], 'read');
	});

	test('change commands, and lines that are not read-only for one part', () => {
		check([
			'git add .', 'git commit -m "x"', 'git checkout main', 'git switch dev', 'git merge feature', 'git stash', 'git stash pop', 'git pull', 'git fetch', 'git rebase main',
			'git branch new-branch', 'git branch -d old', 'git tag v1', 'git config user.name x', 'git restore a', 'npm install', 'pnpm i', 'yarn', 'npm test', 'npm run build', 'make',
			'python -m pytest', 'cargo build', 'touch a', 'mkdir b', 'cp a b', 'mv a b', 'rm a.txt', 'chmod 644 a.txt', 'sed -i s/a/b/ f', 'sed -i.bak s/a/b/ f', 'sed -i~ s/a/b/ f', 'sed -Ei.orig s/a/b/ f', 'sed --in-place=.b s/a/b/ f', 'curl https://example.com', 'wget https://x/y',
			'./build.sh', 'unknowncmd --flag', 'awk "{print}" a'
		], 'change');
		check([
			'ls > out.txt', 'echo hi >> log', 'cat a | tee b', 'git log > x.txt', 'ls &', 'FOO=1 ls', 'env', 'printenv', 'env FOO=1 ls', 'find . -name x -exec rm {} \\;',
			'find . -exec cat {} +', 'ls | xargs cat', 'sort -o out a', 'uniq a b', 'git diff --output=d.txt', 'cat $HOME/x', 'cd $DIR && ls', 'echo $(touch x)', 'ls `mkdir z`',
			'cat <(git log) > x', 'tee >(cat) < a', 'ls "unterminated', 'echo a\\', 'cat > x <<EOF\nhi\nEOF', 'cd - && ls', 'rg --pre ./x foo', 'fd -x rm', 'file -C -m m', 'git grep -O foo', 'sort --compress-program=gzip a', 'git help -w log', 'for f in *; do cat $f; done', 'if true; then ls; fi', 'eval ls', 'xargs < list'
		], 'change');
	});

	test('high-risk commands (git push only can be always allowed in a project)', () => {
		check([
			'rm -rf build', 'rm -r x', 'rm -fr x', 'rm -R x', 'rm --recursive x', 'rm *', 'rm -f /', 'sudo ls', 'sudo rm a', 'doas ls', 'git push', 'git push origin main', 'git push --force',
			'git reset --hard', 'git reset --hard HEAD~1', 'git clean -fd', 'git clean -f', 'chmod -R 777 .', 'chmod 777 /', 'chown -R me .', 'curl -X POST https://x', 'curl -d a=1 https://x',
			'curl --data @f https://x', 'curl -F f=@a https://x', 'curl -T a https://x', 'curl --json {} https://x', 'curl -XPUT https://x', 'wget --post-data a=1 https://x', 'npm publish',
			'docker push img', 'ssh host ls', 'scp a host:b', 'dd if=/dev/zero of=x', 'find . -delete', 'rsync -a a host:b', 'rsync --delete a b', 'git filter-branch'
		], 'high');
		check(['echo $(rm -rf x)', 'ls; rm -rf /', 'cat a && sudo cat b', 'ls | xargs rm -rf', 'bash -c "git push"', 'sh -c "rm -r x"', 'find . -exec rm -rf {} \\;'], 'high');
		assert.strictEqual(classifyCommand('git push origin main').push, true);
		assert.strictEqual(classifyCommand('git status && git push').push, true, 'read parts do not change "push only"');
		assert.strictEqual(classifyCommand('git push && rm -rf x').push, false, 'another high-risk part: never always-allowable');
		assert.strictEqual(classifyCommand('rm -rf x').push, false);
		assert.match(classifyCommand('git push').reason, /git push/);
		assert.match(classifyCommand('sudo ls').reason, /administrator/);
	});

	test('the paths it names: cd targets (in order), reads, listings of the folder, write targets', () => {
		const paths = (c: string) => classifyCommand(c).paths.map(p => `${p.role}:${[...p.base, p.path].join('>')}`);
		assert.deepStrictEqual(paths('cd x && git log'), ['cd:x']);
		assert.deepStrictEqual(paths('cd .. && ls'), ['cd:..', 'list:..>.']);
		assert.deepStrictEqual(paths('cat /etc/hosts'), ['read:/etc/hosts']);
		assert.deepStrictEqual(paths('head -n 5 /abs/file'), ['read:/abs/file'], 'the value of -n is not a path');
		assert.deepStrictEqual(paths('grep -rn foo src'), ['search:src'], 'the pattern is not a path (CI-217: a search with file names is filtered)');
		assert.deepStrictEqual(paths('grep foo a.txt'), ['read:a.txt']);
		assert.deepStrictEqual(paths('rg TODO'), ['search:.']);
		assert.deepStrictEqual(paths('ls'), ['list:.']);
		assert.deepStrictEqual(paths('find ~/x -name y'), ['list:~/x']);
		assert.deepStrictEqual(paths('git -C ../other log'), ['cd:../other']);
		assert.deepStrictEqual(paths('ls > out.txt'), ['write:out.txt', 'list:.']);
		assert.deepStrictEqual(paths('cp a /tmp/b'), ['write:a', 'write:/tmp/b']);
		assert.deepStrictEqual(paths('cat < in.txt'), ['read:in.txt']);
		assert.deepStrictEqual(paths('cd'), ['cd:~'], 'cd alone goes home (outside the project)');
		assert.deepStrictEqual(paths('echo /etc/passwd'), [], 'echo reads nothing');
		assert.deepStrictEqual(paths('sed -n 1p /a/f'), ['read:/a/f'], 'the sed script is not a path');
	});

	test('nothing to run, or syntax it cannot read: change (asked)', () => {
		assert.strictEqual(classifyCommand('').kind, 'change');
		assert.strictEqual(classifyCommand('   ').kind, 'change');
		assert.match(classifyCommand('ls "x').reason, /could not be read with certainty/);
		assert.strictEqual(classifyCommand('ls $(').kind, 'change');
		assert.strictEqual(classifyCommand('a'.repeat(5) + ' && '.repeat(1) + 'ls').kind, 'change', 'an unknown first part');
	});

	test('Windows cmd.exe lines (no backslash escapes)', () => {
		assert.strictEqual(classifyCommand('dir C:\\x', true).kind, 'read');
		assert.strictEqual(classifyCommand('type C:\\x\\a.txt', true).kind, 'read');
		assert.deepStrictEqual(classifyCommand('type C:\\x\\a.txt', true).paths.map(p => p.path), ['C:\\x\\a.txt']);
		assert.strictEqual(classifyCommand('del /s x', true).kind, 'high');
		assert.strictEqual(classifyCommand('echo %PATH%', true).kind, 'read');
	});
});
