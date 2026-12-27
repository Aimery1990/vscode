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
import { bytesInCommit, entriesInCommit, formsInFolder, GitRead, IAsInFolder, ignoredByRules, NOT_KNOWN_BEFORE, ShellRead, sizesInIndex, textInCommit } from '../../common/repoEvidence.js';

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
	/** As if the files lay there for a while: git trusts the size and the time it knows of them. */
	const settle = () => {
		run('ls-files', '-z').split('\0').filter(Boolean).forEach(f => fs.utimesSync(join(repo, f), 1e9, 1e9));
		run('update-index', '--refresh');
	};
	/** What the engine takes for the text before a command, for files git lists as not changed. */
	const known = async (name: string, isIndexNew = false): Promise<IAsInFolder & { readonly other: boolean }> => {
		const { other, lines } = await formsInFolder(git, [name]);
		return { other: other.has(name), lines: lines.get(name), ...(isIndexNew ? {} : { size: (await sizesInIndex(git, [name])).get(name) }) };
	};
	/** `isIndexNew`: the command wrote the list of git itself, so nobody knows the sizes. */
	const before = async (head: string, name: string, isIndexNew = false) => {
		const as = await known(name, isIndexNew);
		return as.other ? NOT_KNOWN_BEFORE : textInCommit(git, head, name, as);
	};
	const bytes = async (head: string, name: string, isIndexNew = false) => bytesInCommit(git, shell, head, name, await known(name, isIndexNew));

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
			assert.deepStrictEqual([await before(head, 'a.bat', true), await textInCommit(git, head, 'a.bat', { size: 9 }), await textInCommit(git, head, 'a.bat', { size: 0, lines: 'texts' })], [NOT_KNOWN_BEFORE, NOT_KNOWN_BEFORE, NOT_KNOWN_BEFORE]);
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
		assert.deepStrictEqual([await bytesInCommit(git, shell, head, 'new.png'), await bytesInCommit(git, async () => undefined, head, 'a.txt'), await bytesInCommit(git, shell, 'HEAD; touch x', 'a.txt')], [undefined, undefined, undefined]);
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
		const there = async (isIndexNew: boolean) => (await Promise.all(['plain.txt', 'said.csv', 'never.dat'].map(async n => (await bytes(head, n, isIndexNew))?.byteLength === latin.length)));
		assert.deepStrictEqual([await there(true), await there(false)], [[true, false, true], [true, true, true]]);
		run('config', 'core.autocrlf', 'input');
		assert.deepStrictEqual([await there(true), await there(false)], [[false, false, true], [true, true, true]]);
	});

	test('git has other settings now than when it put the file there: the size it had decides, never the settings alone', async () => {
		const crlf = 'one\r\ntwo\r\n';
		const names = ['a.txt', 'b.old'];
		names.forEach(n => put(n, 'one\ntwo\n'));
		run('config', 'core.autocrlf', 'true');
		commit();
		settle();
		run('config', '--unset', 'core.autocrlf');
		put('c.txt', 'c');
		run('add', 'c.txt');
		run('commit', '-q', '-m', 'y');
		const head = run('rev-parse', 'HEAD').trim();
		assert.deepStrictEqual([run('status', '--porcelain'), there('a.txt').toString(), await before(head, 'a.txt')], ['', crlf, crlf]);
		// the same setting by the older name of "text", without a value, or when git gives no answer
		put('.gitattributes', '*.old crlf\n');
		assert.deepStrictEqual([(await known('b.old')).lines, (await known('a.txt')).lines], ['all', undefined]);
		fs.appendFileSync(join(repo, '.git/config'), '[core]\n\tautocrlf\n');
		assert.strictEqual((await known('a.txt')).lines, 'texts');
		assert.strictEqual((await formsInFolder(async args => args[0] === 'config' ? { exitCode: 124, stdout: '' } : git(args), ['a.txt'])).lines.get('a.txt'), 'texts');
	});

	test('a program took something out before the commit, and it is not asked any more: what lay in the folder is not known', async () => {
		run('config', 'filter.strip.clean', 'grep -v result');
		run('config', 'filter.strip.smudge', 'cat');
		put('.gitattributes', '*.ipynb filter=strip\n');
		put('n.ipynb', 'cell\nresult 1\n');
		run('add', '-A');
		run('commit', '-q', '-m', 'x');
		settle();
		run('rm', '-q', '.gitattributes');
		run('commit', '-q', '-m', 'y');
		const head = run('rev-parse', 'HEAD').trim();
		assert.deepStrictEqual([run('status', '--porcelain'), (await known('n.ipynb')).other, await before(head, 'n.ipynb')], ['', false, NOT_KNOWN_BEFORE]);
	});

	test('a rule that calls every file a text spoils a picture in the commit: it is not taken for the one in the folder', async () => {
		const photo = Buffer.from([0xFF, 0xD8, 0xFF, 0, 13, 10, 7, 13, 10]);
		put('.gitattributes', '* eol=lf\n*.auto text=auto\n');
		put('logo.jpg', photo);
		put('logo.auto', photo);
		run('add', '-A');
		run('commit', '-q', '-m', 'x');
		const head = run('rev-parse', 'HEAD').trim();
		for (const isIndexNew of [true, false]) {
			assert.deepStrictEqual([await bytes(head, 'logo.jpg', isIndexNew), (await bytes(head, 'logo.auto', isIndexNew))?.byteLength], [undefined, photo.length]);
		}
	});

	test('which files git would say nothing of if nobody had added them', async () => {
		put('.gitignore', '*.local\ndist/\n');
		const names = ['my.local', 'dist/a.js', 'a.txt', 'not there.txt', 'gr\u00fcn.local', 'a"b.local', 'a"b.txt', ':x.local'];
		names.filter(n => n !== 'not there.txt').forEach(n => put(n, 'x'));
		run('add', '-f', '-A');
		assert.deepStrictEqual([...await ignoredByRules(git, names)], ['my.local', 'dist/a.js', 'gr\u00fcn.local', 'a"b.local', 'a"b.txt', ':x.local']);
		assert.deepStrictEqual([[...await ignoredByRules(git, ['a.txt'])], [...await ignoredByRules(async () => undefined, ['a.txt'])]], [[], ['a.txt']]);
	});
});
