/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { execFileSync, spawnSync } from 'child_process';
import * as fs from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from '../../../../../base/common/path.js';
import { isWindows } from '../../../../../base/common/platform.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { bytesInCommit, entriesInCommit, formsInFolder, GitRead, NOT_KNOWN_BEFORE, ShellRead, sizesInIndex, textInCommit } from '../../common/repoEvidence.js';

/*
 * AI-36: what a file was before a command changed it is read from the commit, asked of the real git. Only what surely lay in
 * the folder counts: a program that writes it back would else spoil the file.
 */
(isWindows ? suite.skip : suite)('AI-36 a file as it was in the folder, read from the commit', function () {
	ensureNoDisposablesAreLeakedInTestSuite();
	this.timeout(60_000);

	const PICTURE = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0xFF, 0xFE, 10, 13]);
	let repo: string;
	const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
	const run = (...args: string[]) => execFileSync('git', args, { cwd: repo, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
	const git: GitRead = async args => { const r = spawnSync('git', [...args], { cwd: repo, env, encoding: 'utf8' }); return { exitCode: r.status ?? 1, stdout: r.stdout }; };
	const shell: ShellRead = async script => { const r = spawnSync('/bin/bash', ['-c', script], { cwd: repo, env, encoding: 'utf8' }); return { exitCode: r.status ?? 1, stdout: r.stdout }; };
	const put = (name: string, content: string | Buffer) => { fs.mkdirSync(dirname(join(repo, name)), { recursive: true }); fs.writeFileSync(join(repo, name), content); };
	/** Commits what is there and takes it into the folder anew, as git does it. */
	const commit = (): string => {
		run('add', '-A');
		run('commit', '-q', '-m', 'x');
		run('ls-files', '-z').split('\0').filter(f => f && f !== '.gitattributes').forEach(f => fs.rmSync(join(repo, f)));
		run('checkout', '-q', '--', '.');
		return run('rev-parse', 'HEAD').trim();
	};
	const there = (name: string) => fs.readFileSync(join(repo, name));
	/** What the engine takes for the text before a command, for files git lists as not changed. */
	const before = async (head: string, name: string) => {
		const { other, lines } = await formsInFolder(git, [name]);
		return other.has(name) ? NOT_KNOWN_BEFORE : textInCommit(git, head, name, lines.has(name) ? (await sizesInIndex(git, [name])).get(name) ?? 0 : undefined);
	};
	const bytes = async (head: string, name: string) => bytesInCommit(git, shell, head, name, (await formsInFolder(git, [name])).lines.has(name));

	setup(() => {
		repo = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'ai36-')));
		run('init', '-q', '-b', 'main');
		run('config', 'user.name', 'T');
		run('config', 'user.email', 't@example.com');
	});
	teardown(() => fs.rmSync(repo, { recursive: true, force: true }));

	test('a picture comes back byte by byte, also with a name a shell would read as something else', async () => {
		const names = ['results/shot.png', `it's "$(x)" *.png`, ':(top)a.png'];
		names.forEach(n => put(n, PICTURE));
		const head = commit();
		for (const n of names) {
			assert.ok((await bytes(head, n))?.buffer.every((b, i) => b === PICTURE[i]), n);
		}
	});

	test('a text has the line ends it had in the folder, whoever made it: git or a program', async () => {
		const [lf, crlf] = ['one\ntwo\n', 'one\r\ntwo\r\n'];
		const names = ['a.bat', 'b.sh', 'c.txt', 'd.auto'];
		const inFolder = () => names.map(n => there(n).toString());
		for (const [setting, byGit] of [[undefined, [crlf, lf, lf, lf]], ['true', [crlf, lf, crlf, crlf]]] as const) {
			if (setting) {
				run('config', 'core.autocrlf', setting);
			}
			put('.gitattributes', '*.bat text eol=crlf\n*.sh text eol=lf\n*.auto text=auto\n');
			names.forEach(n => put(n, lf));
			// (made by a program with LF, and git finds nothing to change)
			run('add', '-A');
			run('commit', '-q', '--allow-empty', '-m', `made ${setting}`);
			const head = run('rev-parse', 'HEAD').trim();
			run('status');
			assert.deepStrictEqual([await Promise.all(names.map(n => before(head, n))), inFolder()], [[lf, lf, lf, lf], [lf, lf, lf, lf]]);
			names.forEach(n => fs.rmSync(join(repo, n)));
			run('checkout', '-q', '--', '.');
			assert.deepStrictEqual([await Promise.all(names.map(n => before(head, n))), inFolder()], [byGit, byGit]);
			// (nobody knows the size: only what cannot have other line ends is certain)
			assert.deepStrictEqual([await textInCommit(git, head, 'a.bat', 0), await textInCommit(git, head, 'a.bat', 9)], [NOT_KNOWN_BEFORE, NOT_KNOWN_BEFORE]);
			names.forEach(n => put(n, 'other'));
		}
	});

	test('what the commit has at a path, whatever git says of the file now', async () => {
		put('a.txt', 'a');
		put('dir/run.sh', 'b');
		fs.chmodSync(join(repo, 'dir/run.sh'), 0o755);
		fs.symlinkSync('a.txt', join(repo, 'link'));
		run('init', '-q', 'sub');
		const inSub = (...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args], { cwd: join(repo, 'sub'), env, stdio: 'ignore' });
		inSub('commit', '-q', '--allow-empty', '-m', 'x');
		run('-c', 'advice.addEmbeddedRepo=false', 'add', '-A');
		run('commit', '-q', '-m', 'x');
		const head = run('rev-parse', 'HEAD').trim();
		run('rm', '-r', '-q', '--cached', '.');
		const all = ['a.txt', 'dir/run.sh', 'link', 'sub', 'new.txt', 'A.txt'];
		assert.deepStrictEqual([...await entriesInCommit(git, head, all)].sort(), [['a.txt', 'file'], ['dir/run.sh', 'program'], ['link', 'link'], ['sub', 'repository']]);
		assert.deepStrictEqual([...await entriesInCommit(git, head, ['dir'])], [['dir', 'folder']]);
		assert.deepStrictEqual([...await entriesInCommit(async () => undefined, head, ['a.txt', 'new.txt'])], [['a.txt', 'unknown'], ['new.txt', 'unknown']]);
	});

	test('it was not there: only when git says so. No answer, or a commit nobody knows, is "not known"', async () => {
		put('a.txt', 'a');
		const head = commit();
		assert.deepStrictEqual([await textInCommit(git, head, 'a.txt'), await textInCommit(git, head, 'new.txt'), await textInCommit(async () => undefined, head, 'a.txt'), await textInCommit(git, 'f'.repeat(40), 'a.txt')], ['a', undefined, NOT_KNOWN_BEFORE, NOT_KNOWN_BEFORE]);
		assert.deepStrictEqual([await bytesInCommit(git, shell, head, 'new.png', false), await bytesInCommit(git, async () => undefined, head, 'a.txt', false), await bytesInCommit(git, shell, 'HEAD; touch x', 'a.txt', false)], [undefined, undefined, undefined]);
	});

	test('a filter, another encoding, words git fills in: what lies in the folder is not what the commit has, so nobody says what it was', async () => {
		run('config', 'filter.strip.clean', 'sed s/result/-/');
		run('config', 'filter.strip.smudge', 'cat');
		put('.gitattributes', '*.ipynb filter=strip\n*.big filter=lfs\n*.u16 working-tree-encoding=UTF-16LE\n*.id ident\n');
		['a.ipynb', 'b.big', 'd.id', 'e.txt', 'with space.txt'].forEach(n => put(n, 'result'));
		put('c.u16', Buffer.from('result', 'utf16le'));
		commit();
		const all = ['a.ipynb', 'b.big', 'c.u16', 'd.id', 'e.txt', 'with space.txt'];
		const other = async (g: GitRead, files: readonly string[]) => [...(await formsInFolder(g, files)).other];
		assert.deepStrictEqual(await other(git, all), ['a.ipynb', 'b.big', 'c.u16', 'd.id']);
		assert.deepStrictEqual(await other(async () => undefined, all), all);
		// (more than fit into one question)
		const many = Array.from({ length: 450 }, (_, i) => i % 150 ? `f${i}.txt` : `f${i}.ipynb`);
		assert.deepStrictEqual(await other(git, many), ['f0.ipynb', 'f150.ipynb', 'f300.ipynb']);
	});

	test('a link is no file, and what Git LFS keeps in the commit never comes in the place of a picture', async () => {
		put('real.png', PICTURE);
		fs.symlinkSync('real.png', join(repo, 'link.png'));
		put('large.png', `version https://git-lfs.github.com/spec/v1\noid sha256:${'a'.repeat(64)}\nsize 10\n`);
		const head = commit();
		assert.deepStrictEqual([await bytes(head, 'link.png'), await bytes(head, 'large.png'), (await bytes(head, 'real.png'))?.byteLength], [undefined, undefined, PICTURE.length]);
	});

	test('the bytes of a text of which git may change the line ends are not known, those of any other are', async () => {
		const latin = Buffer.from('gr\u00fc\u00dfe\nzwei\n', 'latin1');
		['plain.txt', 'said.csv', 'never.dat'].forEach(n => put(n, latin));
		put('.gitattributes', '*.csv text eol=lf\n*.dat -text\n');
		const head = commit();
		const known = async () => (await Promise.all(['plain.txt', 'said.csv', 'never.dat'].map(async n => (await bytes(head, n))?.byteLength === latin.length)));
		assert.deepStrictEqual(await known(), [true, false, true]);
		run('config', 'core.autocrlf', 'input');
		assert.deepStrictEqual(await known(), [false, false, true]);
	});
});
