/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { classifyCommand } from '../../common/commandKind.js';
import { filterProtectedOutput, ProtectedPathTest } from '../../common/commandOutputFilter.js';

/*
 * CI-217 (ANYAG-0931): high-risk kinds (one grant per kind), commands that print contents (filtered), commands whose
 * output cannot be filtered (asked first), and the output filter that leaves protected contents and names out.
 */
suite('CI-217 high-risk kinds, contents in command output', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('every high-risk command has its kind; a line needs every kind it has', () => {
		const risks = (c: string) => classifyCommand(c).risks;
		assert.deepStrictEqual(risks('git push'), ['push']);
		assert.deepStrictEqual(risks('rm -rf build'), ['delete']);
		assert.deepStrictEqual(risks('find . -delete'), ['delete']);
		assert.deepStrictEqual(risks('git reset --hard'), ['reset']);
		assert.deepStrictEqual(risks('git clean -fd'), ['clean']);
		assert.deepStrictEqual(risks('curl -d a=1 https://x'), ['send']);
		assert.deepStrictEqual(risks('wget --post-data a https://x'), ['send']);
		assert.deepStrictEqual(risks('sudo ls'), ['sudo']);
		assert.deepStrictEqual(risks('chmod -R 777 .'), ['permissions']);
		assert.deepStrictEqual(risks('ssh host ls'), ['remote']);
		assert.deepStrictEqual(risks('npm publish'), ['publish']);
		assert.deepStrictEqual(risks('dd if=a of=b'), ['system']);
		assert.deepStrictEqual(risks('git filter-branch'), ['history']);
		assert.deepStrictEqual(risks('git push && rm -rf x'), ['push', 'delete']);
		assert.deepStrictEqual(risks('bash -c "git reset --hard"'), ['reset']);
		assert.deepStrictEqual(risks('echo $(curl -d x https://y)'), ['send']);
		assert.deepStrictEqual(risks('git status'), []);
		assert.deepStrictEqual(risks('npm test'), []);
	});

	test('commands that print contents of a repository or a search: known, so their output is filtered', () => {
		const f = (c: string) => { const r = classifyCommand(c); return [r.gitContent, r.search, r.piped, r.redirected, r.unfilterable ?? '', r.gitPathspec ?? '']; };
		assert.deepStrictEqual(f('git diff'), [true, false, false, false, '', 'top']);
		assert.deepStrictEqual(f('git show HEAD'), [true, false, false, false, '', 'top']);
		assert.deepStrictEqual(f('git log -p'), [true, false, false, false, '', 'top']);
		assert.deepStrictEqual(f('git log --stat HEAD~3..HEAD'), [true, false, false, false, '', 'top']);
		assert.deepStrictEqual(f('cd sub && git diff HEAD'), [true, false, false, false, '', 'top']);
		assert.deepStrictEqual(f('git grep secret'), [true, true, false, false, '', 'cwd']);
		assert.deepStrictEqual(f('git log --oneline'), [false, false, false, false, '', ''], 'no contents, no names');
		assert.deepStrictEqual(f('git diff src/a.ts'), [true, false, false, false, '', ''], 'a path that is not a revision: no pathspec is added (it would change the meaning)');
		assert.deepStrictEqual(f('git diff -- src'), [true, false, false, false, '', ''], 'its own pathspec: left as it is (the output is filtered)');
		assert.deepStrictEqual(f('git stash show -p'), [true, false, false, false, '', '']);
		assert.deepStrictEqual(f('git blame a.ts'), [true, false, false, false, '', '']);
		assert.deepStrictEqual(f('grep -rn foo .'), [false, true, false, false, '', '']);
		assert.deepStrictEqual(f('rg foo'), [false, true, false, false, '', '']);
		// piped or written to a file: the filter cannot reach it (asked when the folder holds a protected location)
		assert.deepStrictEqual(f('git diff | grep token'), [true, false, true, false, '', '']);
		assert.deepStrictEqual(f('git log -p > all.txt'), [true, false, false, true, '', '']);
		assert.deepStrictEqual(f('grep -r foo . | head'), [false, true, true, false, '', '']);
		assert.deepStrictEqual(f('git show HEAD | tee out.txt'), [true, false, true, true, '', '']);
		assert.deepStrictEqual(f('echo "$(git diff)"'), [true, false, true, false, '', '']);
		// output that cannot be filtered at all
		for (const [c, why] of [['git archive HEAD', 'git archive'], ['git bundle create b.bundle --all', 'git bundle'], ['git format-patch -3', 'git format-patch'], ['git checkout-index -a --prefix=out/', 'git checkout-index'],
		['git cat-file -p HEAD:a', 'git cat-file'], ['git worktree add ../copy', 'git worktree'], ['tar -czf x.tgz .', 'tar'], ['zip -r x.zip src', 'zip'], ['cp -r src /tmp/x', 'cp'], ['rsync -a src/ dst/', 'rsync'], ['base64 a.bin', 'base64']] as const) {
			assert.strictEqual(classifyCommand(c).unfilterable, why, c);
		}
		assert.strictEqual(classifyCommand('cp a.txt b.txt').unfilterable, undefined, 'one file copied: its paths are checked');
		assert.strictEqual(classifyCommand('git stash list').unfilterable, undefined);
	});

	test('xargs with a read-only command is read-only only after a checked listing of the same line', () => {
		assert.strictEqual(classifyCommand(`find . -name '*.ts' | xargs wc -l`).kind, 'read');
		assert.strictEqual(classifyCommand('git ls-files | xargs wc -l').kind, 'read');
		assert.strictEqual(classifyCommand('grep -rl foo src | xargs head -1').kind, 'read');
		assert.strictEqual(classifyCommand('ls | xargs cat').kind, 'change', 'ls names are not checked paths');
		assert.strictEqual(classifyCommand('echo /etc/passwd | xargs cat').kind, 'change');
		assert.strictEqual(classifyCommand('xargs cat < list.txt').kind, 'change');
		assert.strictEqual(classifyCommand('find . | xargs rm').kind, 'change');
		assert.strictEqual(classifyCommand('find . | xargs rm -rf').kind, 'high');
	});

	test('paths that print contents without being named: searches, archives, git objects (HEAD:path)', () => {
		const paths = (c: string) => classifyCommand(c).paths.map(p => `${p.role}:${p.path}`);
		assert.deepStrictEqual(paths('grep -rn foo src'), ['search:src']);
		assert.deepStrictEqual(paths('grep -rh foo src'), ['list:src'], 'without file names: cannot be filtered, asked');
		assert.deepStrictEqual(paths('rg --no-filename foo'), ['list:.']);
		assert.deepStrictEqual(paths('rg -I foo'), ['list:.']);
		assert.deepStrictEqual(paths('git grep -h foo'), ['list:.']);
		assert.deepStrictEqual(paths('tar -czf out.tgz Vault'), ['archive:out.tgz', 'archive:Vault']);
		assert.deepStrictEqual(paths('git show HEAD:Vault/plan.txt'), ['repo:Vault/plan.txt']);
		assert.deepStrictEqual(paths('git show :Vault/plan.txt'), ['repo:Vault/plan.txt']);
		assert.deepStrictEqual(paths('git show HEAD~2:a.txt'), ['repo:a.txt']);
		assert.deepStrictEqual(paths('git fetch https://example.com/x.git'), [], 'a URL is no object path');
		assert.deepStrictEqual(paths('cat *'), ['read:*'], 'a glob (the window treats it as the whole folder)');
	});

	// a repository /r with the protected folder Vault (and .env files by name), the command ran in /r
	const protectedIn: ProtectedPathTest = (p, from, suffix) => {
		const t = p.replace(/^\.\//, '');
		if (suffix) {
			return 'vault/plan.txt'.endsWith(t.toLowerCase()) || t.toLowerCase().endsWith('vault/plan.txt');
		}
		const rel = from === 'repo' || from === 'cwd' ? t : t;
		return /^vault(\/|$)/i.test(rel) || /(^|\/)\.env(\..*)?$/i.test(rel) || /^\/r\/vault(\/|$)/i.test(rel);
	};

	test('git diff / show / log -p: whole sections of protected files are left out, the others stay', () => {
		const out = [
			'commit 1111111111111111111111111111111111111111',
			'Author: T <t@example.invalid>',
			'',
			'    change both',
			'',
			'diff --git a/README.md b/README.md',
			'index 1..2 100644',
			'--- a/README.md',
			'+++ b/README.md',
			'@@ -1 +1 @@',
			'-# P',
			'+# P2',
			'diff --git a/Vault/plan.txt b/Vault/plan.txt',
			'index 3..4 100644',
			'--- a/Vault/plan.txt',
			'+++ b/Vault/plan.txt',
			'@@ -1 +1 @@',
			'-MARK-PRIV old',
			'+MARK-PRIV new',
			'diff --git a/.env b/.env',
			'+TOKEN=x',
			'commit 2222222222222222222222222222222222222222',
			'    second',
			'diff --git a/src/a.ts b/src/a.ts',
			'+export const a = 2;'
		].join('\n');
		const r = filterProtectedOutput(out, protectedIn);
		assert.ok(!/MARK-PRIV|Vault|TOKEN|\.env/.test(r.text), r.text);
		assert.ok(/README\.md/.test(r.text) && /\+# P2/.test(r.text) && /commit 2222/.test(r.text) && /src\/a\.ts/.test(r.text) && /export const a = 2/.test(r.text), r.text);
		assert.strictEqual(r.dropped, 9);
		assert.ok(!/protected|left out|hidden|removed/i.test(r.text), 'no marker that tells a path was left out');
		// a rename into a protected folder: both sides are checked
		assert.ok(!/Vault/.test(filterProtectedOutput('diff --git a/x.txt b/Vault/x.txt\nsimilarity index 100%\nrename from x.txt\nrename to Vault/x.txt', protectedIn).text));
	});

	test('file lists of git log / show: --stat (also shortened and renamed), --name-only, --name-status, --numstat, --raw, ls-tree', () => {
		const lines = [
			' README.md            | 2 +-',
			' Vault/plan.txt       | 2 +-',
			' .../Vault/plan.txt   | 4 ++--',
			' {old => Vault}/x.txt | 0',
			' 3 files changed, 4 insertions(+), 4 deletions(-)',
			'Vault/plan.txt',
			'M\tVault/plan.txt',
			'R100\tsrc/x.txt\tVault/x.txt',
			'M\tsrc/a.ts',
			'1\t1\tVault/plan.txt',
			':100644 100644 abc1234 def5678 M\tVault/plan.txt',
			'100644 blob 0123456789abcdef0123456789abcdef01234567\tVault/plan.txt',
			'100644 blob 0123456789abcdef0123456789abcdef01234567\tREADME.md'
		];
		const r = filterProtectedOutput(lines.join('\n'), protectedIn).text.split('\n');
		assert.deepStrictEqual(r, [' README.md            | 2 +-', ' 3 files changed, 4 insertions(+), 4 deletions(-)', 'M\tsrc/a.ts', '100644 blob 0123456789abcdef0123456789abcdef01234567\tREADME.md']);
	});

	test('grep -r / rg / git grep: lines of protected files are left out (with ./, line numbers, context, -l, a revision)', () => {
		const lines = [
			'README.md:1:# P MARK',
			'Vault/plan.txt:1:MARK-PRIV the plan',
			'./Vault/plan.txt:2:MARK-PRIV more',
			'Vault/plan.txt-3-context line',
			'Vault/plan.txt',
			'HEAD:Vault/plan.txt:1:MARK-PRIV',
			'.env:1:TOKEN=abc',
			'src/a.ts:4:const MARK = 1',
			'Binary file Vault/x.bin matches',
			'grep: Vault/locked: Permission denied',
			'rg: Vault/y: Permission denied (os error 13)'
		];
		const r = filterProtectedOutput(lines.join('\n'), protectedIn).text;
		assert.deepStrictEqual(r.split('\n'), ['README.md:1:# P MARK', 'src/a.ts:4:const MARK = 1'], r);
	});

	test('nothing protected: the output is the same text', () => {
		const text = 'a\nb:1:c\n diff | 2 +-\n';
		assert.strictEqual(filterProtectedOutput(text, () => false).text, text);
		assert.strictEqual(filterProtectedOutput('', protectedIn).text, '');
	});
});
