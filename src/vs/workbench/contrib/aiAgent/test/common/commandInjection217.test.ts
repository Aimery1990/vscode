/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { injectExcludes, IExcludeSpec } from '../../common/commandInjection.js';
import { classifyCommand } from '../../common/commandKind.js';
import { filterProtectedOutput, ProtectedPathTest } from '../../common/commandOutputFilter.js';

/*
 * CI-217 (ANYAG-0931): everyday read-only commands run without a request: the commands that walk folders get
 * excludes before they run (so protected entries never enter their output or a pipe), and listings are filtered.
 */
suite('CI-217 excludes for everyday commands, listing filter', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const spec: IExcludeSpec = { cwdRels: ['Vault'], repoRels: ['Vault'], fileNames: ['.env', '.env.*', 'id_rsa*'], folderNames: ['.ssh'] };
	const inject = (c: string, s: IExcludeSpec = spec) => injectExcludes(c, classifyCommand(c), s);

	test('git: pathspec excludes at the end of the git part (also before a pipe or a redirection)', () => {
		const ex = ` -- ':/' ':(top,exclude,icase)Vault' ':(top,exclude,glob,icase)**/.env' ':(top,exclude,glob,icase)**/.env.*' ':(top,exclude,glob,icase)**/id_rsa*' ':(top,exclude,glob,icase)**/.ssh/**'`;
		assert.strictEqual(inject('git diff').script, `git diff${ex}`);
		assert.strictEqual(inject('git show HEAD').script, `git show HEAD${ex}`);
		assert.strictEqual(inject('git log -p | head -50').script, `git log -p${ex} | head -50`);
		assert.strictEqual(inject('git diff | head').script, `git diff${ex} | head`);
		assert.strictEqual(inject('cd src && git diff HEAD~1').script, `cd src && git diff HEAD~1${ex}`);
		assert.strictEqual(inject('git log -p > all.txt').script, `git log -p > all.txt${ex}`, 'after the redirection is still an argument of git');
		assert.ok(inject('git grep foo').script.startsWith('git grep foo -- . '), 'git grep: from the folder it runs in');
		assert.strictEqual(inject('git log --oneline -20').script, 'git log --oneline -20', 'no contents: nothing added');
		assert.strictEqual(inject('git status').script, 'git status');
		// a path argument without --: no excludes (the meaning would change)
		assert.strictEqual(inject('git diff src/a.ts').script, 'git diff src/a.ts');
		// CI-230: its own `-- <paths>`: the excludes after those paths, also before a pipe
		const own = ` ':(top,exclude,icase)Vault' ':(top,exclude,glob,icase)**/.env' ':(top,exclude,glob,icase)**/.env.*' ':(top,exclude,glob,icase)**/id_rsa*' ':(top,exclude,glob,icase)**/.ssh/**'`;
		assert.strictEqual(inject('git show HEAD -- src/a.ts src/b.ts | head -80').script, `git show HEAD -- src/a.ts src/b.ts${own} | head -80`);
		assert.strictEqual(inject('cd /r && git diff HEAD~1 -- src').script, `cd /r && git diff HEAD~1 -- src${own}`);
		assert.strictEqual(inject('git grep foo -- src | head').script, `git grep foo -- src${own} | head`);
		assert.deepStrictEqual(inject('git diff -- src | grep x').uncovered, []);
		assert.deepStrictEqual(inject('git log -p -- . | head').uncovered, []);
		assert.deepStrictEqual(inject('git diff | grep x').uncovered, []);
	});

	test('grep -r / rg: excludes right after the name; find: a prune clause; tree: -I', () => {
		assert.strictEqual(inject('grep -rn foo .').script, `grep --exclude='Vault' --exclude='.env' --exclude='.env.*' --exclude='id_rsa*' --exclude-dir='Vault' --exclude-dir='.ssh' -rn foo .`);
		assert.ok(inject('grep -rn foo src | wc -l').script.startsWith(`grep --exclude='Vault'`) && inject('grep -rn foo src | wc -l').script.endsWith(' -rn foo src | wc -l'));
		assert.strictEqual(inject('rg -l foo').script, `rg --iglob '!Vault' --iglob '!.env' --iglob '!.env.*' --iglob '!id_rsa*' --iglob '!.ssh' -l foo`);
		const prune = `\\( -ipath '*/Vault' -o -iname 'Vault' -o -iname '.env' -o -iname '.env.*' -o -iname 'id_rsa*' -o -iname '.ssh' \\) -prune -o`;
		assert.strictEqual(inject(`find . -name '*.ts'`).script, `find . ${prune} \\( -name '*.ts' \\) -print`);
		assert.strictEqual(inject('find . -type f | head').script, `find . ${prune} \\( -type f \\) -print | head`);
		assert.strictEqual(inject('find .').script, `find . ${prune} -print`);
		assert.strictEqual(inject('find src -name x -exec cat {} +').script, `find src ${prune} \\( -name x -exec cat {} + \\)`, 'an action of its own: no -print added');
		assert.strictEqual(inject(`find . -name '*.ts' | xargs wc -l`).script, `find . ${prune} \\( -name '*.ts' \\) -print | xargs wc -l`);
		assert.strictEqual(inject('tree -L 2').script, `tree -I 'Vault|.env|.env.*|id_rsa*|.ssh' -L 2`);
	});

	test('ls cannot exclude: alone it is filtered; into a pipe it is "not covered" (asked when the folder holds one)', () => {
		assert.deepStrictEqual([inject('ls -la').script, inject('ls -la').uncovered.length], ['ls -la', 0]);
		assert.deepStrictEqual(inject('ls | xargs cat').uncovered.map(s => s.name), ['ls']);
		assert.deepStrictEqual(inject('cd src && ls').uncovered, []);
	});

	test('nothing protected near the folder: the line is not changed; a name that cannot be quoted: not covered', () => {
		const none: IExcludeSpec = { cwdRels: [], repoRels: [], fileNames: [], folderNames: [] };
		for (const c of ['git diff', 'grep -rn foo .', 'find . -type f | head', 'tree']) {
			assert.deepStrictEqual([inject(c, none).script, inject(c, none).uncovered.length], [c, 0]);
		}
		assert.deepStrictEqual(inject('grep -rn x . | head', { ...spec, cwdRels: ['it\'s'] }).uncovered.map(s => s.name), ['grep']);
	});

	test('listings: names of protected entries are left out (ls, ls -l, ls -R blocks, symlinks, tree lines); others stay', () => {
		const isProtected: ProtectedPathTest = p => /^(?:src\/)?(?:vault|\.env|\.ssh)(?:\/|$)/i.test(p.replace(/^\.\//, ''));
		const ls = ['README.md', 'Vault', '.env', 'src'].join('\n');
		assert.strictEqual(filterProtectedOutput(ls, isProtected, { listing: true }).text, 'README.md\nsrc');
		const long = ['total 16', 'drwxr-xr-x  3 u  staff   96 Dec 21 18:00 Vault', '-rw-r--r--  1 u  staff   10 Dec 21 18:00 .env', 'lrwxr-xr-x  1 u  staff    5 Dec 21 18:00 link -> .env', '-rw-r--r--  1 u  staff   10 Dec 21 18:00 README.md'].join('\n');
		assert.strictEqual(filterProtectedOutput(long, isProtected, { listing: true }).text, ['total 16', 'lrwxr-xr-x  1 u  staff    5 Dec 21 18:00 link -> .env', '-rw-r--r--  1 u  staff   10 Dec 21 18:00 README.md'].join('\n'));
		const rec = ['README.md', 'Vault', 'src', '', './Vault:', 'plan.txt', 'notes', '', './src:', 'a.ts', '.env', '', './src/.ssh:', 'id'].join('\n');
		assert.deepStrictEqual(filterProtectedOutput(rec, isProtected, { listing: true }).text.split('\n'), ['README.md', 'src', '', '', './src:', 'a.ts', '']);
		assert.strictEqual(filterProtectedOutput('.\n├── README.md\n├── Vault\n└── src', isProtected, { listing: true }).text, '.\n├── README.md\n└── src');
		// git status lines
		const status = ['On branch main', '\tmodified:   README.md', '\tmodified:   Vault/plan.txt', '\tnew file:   .env', 'Untracked files:', '\tVault/new.txt', ' M src/a.ts', '?? .env'].join('\n');
		assert.deepStrictEqual(filterProtectedOutput(status, isProtected).text.split('\n'), ['On branch main', '\tmodified:   README.md', 'Untracked files:', ' M src/a.ts']);
	});
});
