/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import type { Server } from 'http';
import { AddressInfo } from 'net';
import { tmpdir } from 'os';
import { join } from '../../../../../base/common/path.js';
import { CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { isCancellationError } from '../../../../../base/common/errors.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { DiskFileSystemProvider } from '../../../../../platform/files/node/diskFileSystemProvider.js';
import { IGitExecResult } from '../../../../../platform/git/common/localGitService.js';
import { LocalGitService } from '../../../../../platform/git/node/localGitService.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { cloneRepository, cloneTarget, countGitStatus, filesInTheWay, readRepository, repositoryFolderName } from '../../common/gitFolder.js';
import { checkGitRemote, explainGitFailure, gitInputProblem, GitReportError, parseLsRemote, publicGitUrl, withoutGitSecrets } from '../../common/gitRemote.js';

/** With the real git, repositories in a temporary folder and a small server on this computer. */
suite('UI-267 Git repository of a new item', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let root: string, bare: string, empty: string, git: LocalGitService, files: FileService, server: Server, http: string;

	const sh = (cwd: string, ...args: string[]) => {
		const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
		assert.strictEqual(r.status, 0, r.stderr);
		return r.stdout.trim();
	};
	const at = (...p: string[]) => URI.file(join(root, ...p));
	const list = (dir: string) => fs.existsSync(dir) ? fs.readdirSync(dir).sort() : undefined;
	const refused = async (run: Promise<unknown>) => {
		try {
			await run;
		} catch (err) {
			assert.ok(err instanceof GitReportError, String(err));
			return err.report;
		}
		throw new Error('it did not fail');
	};

	suiteSetup(async () => {
		root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'ui267-')));
		const work = join(root, 'work');
		fs.mkdirSync(work);
		sh(work, 'init', '-q', '-b', 'main');
		fs.writeFileSync(join(work, 'a.txt'), 'main');
		sh(work, 'add', '.'); sh(work, 'commit', '-qm', 'one');
		for (let i = 1; i <= 7; i++) { sh(work, 'branch', `b${i}`); }
		sh(work, 'switch', '-qc', 'dev/x');
		fs.writeFileSync(join(work, 'b.txt'), 'dev');
		sh(work, 'add', '.'); sh(work, 'commit', '-qm', 'two'); sh(work, 'switch', '-q', 'main');
		bare = join(root, 'repo.git'); empty = join(root, 'empty.git');
		sh(root, 'clone', '-q', '--bare', work, bare);
		sh(root, 'init', '-q', '--bare', '-b', 'main', empty);
		const { createServer } = await import('http');
		server = createServer((req, res) => {
			if (req.url?.startsWith('/slow')) { return; }
			res.writeHead(req.url?.startsWith('/private') ? 401 : 404, { 'WWW-Authenticate': 'Basic realm="x"' }).end();
		});
		await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
		http = `127.0.0.1:${(server.address() as AddressInfo).port}`;
	});
	suiteTeardown(() => {
		server.closeAllConnections();
		server.close();
		fs.rmSync(root, { recursive: true, force: true });
	});
	setup(() => {
		git = new LocalGitService(new NullLogService());
		files = store.add(new FileService(new NullLogService()));
		store.add(files.registerProvider(Schemas.file, store.add(new DiskFileSystemProvider(new NullLogService()))));
	});

	test('asks the server: default branch, a branch that is there or not, an empty repository, no repository', async () => {
		const ask = async (url: string, branch?: string) => { const r = await checkGitRemote(git, url, branch); return [r.kind, r.text]; };
		assert.deepStrictEqual([await ask(bare), await ask(`file://${bare}`, 'dev/x'), await ask(bare, 'nope'), await ask(empty), await ask(empty, 'main'), await ask(join(root, 'missing'))], [
			['ok', 'This repository can be pulled. Default branch: main.'],
			['ok', `This repository can be pulled. It has the branch 'dev/x'.`],
			['failed', `This repository can be reached, but it has no branch 'nope'. It has: main, b1, b2, b3, b4 and 4 more.`],
			['ok', 'This repository can be reached, but it is empty: it has no branches and no files yet.'],
			['ok', 'This repository can be reached, but it is empty: it has no branches and no files yet.'],
			['failed', 'There is no Git repository at this address.'],
		]);
		assert.match((await checkGitRemote(git, join(root, 'missing'))).raw ?? '', /does not appear to be a git repository/);
	});

	test('a server that refuses, has nothing, is not there or does not answer; the password is never shown', async () => {
		const noSignIn = await checkGitRemote(git, `http://${http}/private.git`);
		const wrong = await checkGitRemote(git, `http://ann:s3cretPass@${http}/private.git`);
		const none = await checkGitRemote(git, `http://${http}/none.git`);
		const gone = await checkGitRemote(git, 'http://127.0.0.1:1/x.git');
		assert.deepStrictEqual([noSignIn, wrong, none, gone].map(r => [r.kind, r.text.split(/[:.]/)[0], !!r.raw]), [
			['failed', 'No permission', true], ['failed', 'No permission', true], ['failed', 'The server has no such repository, or this computer may not see it', true], ['failed', 'The server cannot be reached', true]
		]);
		assert.ok(!JSON.stringify(wrong).includes('s3cretPass'), wrong.raw);
		const stop = new CancellationTokenSource();
		const started = Date.now();
		setTimeout(() => stop.cancel(), 300);
		await assert.rejects(checkGitRemote(git, `http://${http}/slow.git`, undefined, stop.token), isCancellationError);
		assert.ok(Date.now() - started < 8000);
		stop.dispose();
	});

	test('addresses that git would run or read as an option are never given to git', async () => {
		const made = join(root, 'made-by-ext');
		const bad = [`ext::sh -c "touch% ${made}"`, '--upload-pack=touch', 'ssh://-oProxyCommand=x/y', 'ssh://git@-x/y', 'a\nb'];
		assert.deepStrictEqual(bad.map(u => !!gitInputProblem(u)), bad.map(() => true));
		assert.deepStrictEqual(['git@github.com:org/repo.git', 'https://github.com/org/repo.git', 'ssh://git@host:22/~/r.git', '/a b/c', 'C:\\repo'].map(u => gitInputProblem(u)), [undefined, undefined, undefined, undefined, undefined]);
		assert.deepStrictEqual(['-x', 'a b', 'a..b', 'x.lock', 'a*'].map(b => !!gitInputProblem('/r', b)), [true, true, true, true, true]);
		assert.strictEqual(gitInputProblem('/r', 'feature/user-auth_1.2'), undefined);
		assert.strictEqual((await checkGitRemote(git, bad[0])).kind, 'failed');
		assert.strictEqual((await refused(cloneRepository(files, git, at('ext'), bad[0]))).kind, 'failed');
		assert.deepStrictEqual([fs.existsSync(made), fs.existsSync(join(root, 'ext'))], [false, false]);
	});

	test('passwords and tokens are taken out; reasons that are not known are not guessed', () => {
		const url = 'https://ghp_Abc123@github.com/o/r.git';
		assert.deepStrictEqual([
			withoutGitSecrets(`fatal: unable to access '${url}/': ghp_Abc123`, url), withoutGitSecrets('x https://u:p%40ss@h/r p@ss y', 'https://u:p%40ss@h/r'),
			withoutGitSecrets('ssh://git@h/r and git@h:r', 'ssh://git@h/r'), withoutGitSecrets('https://h/r?private_token=abc&x=1')
		], [`fatal: unable to access 'https://***@github.com/o/r.git/': ***`, 'x https://***@h/r *** y', 'ssh://git@h/r and git@h:r', 'https://h/r?private_token=***&x=1']);
		const failed = (stderr: string, more: Partial<IGitExecResult> = {}) => explainGitFailure({ exitCode: 128, stdout: '', stderr, durationMs: 1, timedOut: false, ...more }, 'Failed.').split(/[.:]/)[0];
		assert.deepStrictEqual([
			failed('git@github.com: Permission denied (publickey).\nfatal: Could not read from remote repository.'), failed('ERROR: Repository not found.\nfatal: Could not read from remote repository.'),
			failed('Host key verification failed.\nfatal: Could not read'), failed('ssh: Could not resolve hostname nowhere: nodename nor servname provided'),
			failed('', { exitCode: -1, error: `git executable not found ('git').` }), failed('xcode-select: note: no developer tools were found')
		], ['No permission', 'The server has no such repository, or this computer may not see it', 'This computer does not know this server yet', 'The server was not found', 'Git is not installed on this computer', 'Git is not installed on this computer']);
		assert.strictEqual(explainGitFailure({ exitCode: 1, stdout: '', stderr: 'fatal: odd', durationMs: 1, timedOut: false }, 'Failed.'), 'Failed. The original message is below.');
		assert.strictEqual(explainGitFailure({ exitCode: 124, stdout: '', stderr: '', durationMs: 1, timedOut: true }, 'Failed.'), 'Failed. The server took too long to answer.');
		assert.deepStrictEqual(parseLsRemote(`ref: refs/heads/m\tHEAD\n${'a'.repeat(40)}\tHEAD\n${'a'.repeat(40)}\trefs/heads/m\n${'b'.repeat(40)}\trefs/remotes/o/refs/heads/z\n`), { defaultBranch: 'm', branches: ['m'] });
	});

	test('new and empty folders: the repository with the files of the wanted branch', async () => {
		fs.mkdirSync(join(root, 'there'));
		fs.writeFileSync(join(root, 'there', '.DS_Store'), 'x');
		await cloneRepository(files, git, at('new', 'one'), bare);
		await cloneRepository(files, git, at('there'), bare, 'dev/x');
		await cloneRepository(files, git, at('from-empty'), empty, 'start');
		assert.deepStrictEqual([list(join(root, 'new', 'one')), list(join(root, 'there')), list(join(root, 'from-empty'))], [['.git', 'a.txt'], ['.git', 'a.txt', 'b.txt'], ['.git']]);
		assert.deepStrictEqual([await readRepository(git, at('new', 'one')), await readRepository(git, at('there')), await readRepository(git, at('from-empty'))],
			[{ kind: 'root', branch: 'main', remote: bare, changes: 0 }, { kind: 'root', branch: 'dev/x', remote: bare, changes: 0 }, { kind: 'root', branch: 'start', remote: empty, changes: 0 }]);
		assert.strictEqual(sh(join(root, 'there'), 'status', '--porcelain'), '');
	});

	test('it fails: nothing is left of it, and what was there before is still there', async () => {
		fs.mkdirSync(join(root, 'was-empty'));
		fs.writeFileSync(join(root, 'was-empty', '.DS_Store'), 'finder');
		const before = list(root);
		assert.match((await refused(cloneRepository(files, git, at('p', 'q', 'r'), join(root, 'missing')))).text, /no Git repository/);
		assert.match((await refused(cloneRepository(files, git, at('p', 'q', 'r'), bare, 'nope'))).text, /no branch 'nope'/);
		// the server lists the branches, but the download itself fails: an object of the repository is gone
		const broken = join(root, 'broken.git');
		sh(root, 'clone', '-q', '--bare', '--no-hardlinks', bare, broken);
		fs.rmSync(join(broken, 'objects'), { recursive: true });
		fs.mkdirSync(join(broken, 'objects'));
		assert.strictEqual((await checkGitRemote(git, `file://${broken}`)).kind, 'ok');
		for (const folder of [at('p', 'q', 'r'), at('was-empty')]) {
			const report = await refused(cloneRepository(files, git, folder, `file://${broken}`));
			assert.deepStrictEqual([report.kind, !!report.raw], ['failed', true]);
		}
		fs.rmSync(broken, { recursive: true });
		assert.deepStrictEqual([list(root), list(join(root, 'was-empty')), fs.readFileSync(join(root, 'was-empty', '.DS_Store'), 'utf8')], [before, ['.DS_Store'], 'finder']);
	});

	test('stopped while it downloads: nothing is left', async () => {
		const stop = new CancellationTokenSource();
		const half = new class extends LocalGitService {
			override async exec(...args: Parameters<LocalGitService['exec']>): Promise<IGitExecResult> {
				if (args[1][0] === 'clone') {
					fs.mkdirSync(join(root, 'stopped', '.git'), { recursive: true });
					stop.cancel();
				}
				return super.exec(...args);
			}
		}(new NullLogService());
		await assert.rejects(cloneRepository(files, half, at('stopped'), bare, undefined, stop.token), isCancellationError);
		assert.strictEqual(fs.existsSync(join(root, 'stopped')), false);
		stop.dispose();
	});

	test('where it is downloaded to: an empty folder itself, else a folder of its own; a folder with files is never touched', async () => {
		fs.mkdirSync(join(root, 'blank'));
		fs.mkdirSync(join(root, 'full', 'repo'), { recursive: true });
		fs.writeFileSync(join(root, 'full', 'repo', 'mine.txt'), 'mine');
		assert.deepStrictEqual([(await cloneTarget(files, at('blank'), bare)).fsPath, (await cloneTarget(files, at('not-there'), bare)).fsPath, (await cloneTarget(files, at('full'), bare)).fsPath],
			[join(root, 'blank'), join(root, 'not-there'), join(root, 'full', 'repo')]);
		assert.match((await refused(cloneRepository(files, git, at('full', 'repo'), bare))).text, /already exists and is not empty/);
		assert.deepStrictEqual(list(join(root, 'full', 'repo')), ['mine.txt']);
		assert.deepStrictEqual(['git@github.com:Org/Urbay_Stores.git', 'https://h/o/my.app.git/', 'host:repo', '/a/b c.git', 'https://h/..'].map(repositoryFolderName), ['Urbay_Stores', 'my.app', 'repo', 'b-c', 'repository']);
	});

	test('a folder that has a repository: what is read about it, and nothing is written', async () => {
		const mine = join(root, 'mine');
		sh(root, 'clone', '-q', bare, mine);
		fs.mkdirSync(join(mine, 'src', 'deep'), { recursive: true });
		fs.writeFileSync(join(mine, 'src', 'deep', 'new.txt'), 'x');
		fs.writeFileSync(join(mine, 'a.txt'), 'changed');
		sh(mine, 'remote', 'set-url', 'origin', 'https://ann:s3cretPass@example.com/r.git');
		const index = () => { const s = fs.statSync(join(mine, '.git', 'index')); return `${s.size} ${s.mtimeMs}`; };
		const before = index();
		assert.deepStrictEqual(await readRepository(git, at('mine')), { kind: 'root', branch: 'main', remote: 'https://example.com/r.git', changes: 2 });
		const inside = await readRepository(git, at('mine', 'src', 'deep'));
		assert.deepStrictEqual([inside.kind, inside.kind === 'inside' && inside.root.fsPath, (await readRepository(git, at('full'))).kind, index()], ['inside', mine, 'none', before]);
		fs.mkdirSync(join(mine, '.agents'));
		fs.writeFileSync(join(mine, '.agents', 'README.md'), 'own');
		assert.deepStrictEqual([await filesInTheWay(files, at('mine')), await filesInTheWay(files, at('full'))], [['.agents/README.md'], []]);
		assert.deepStrictEqual([countGitStatus('R  new\0old\0?? x\0 M y\0'), countGitStatus(''), publicGitUrl('https://TOKEN123@h/r.git'), publicGitUrl('git@h:o/r.git')], [3, 0, 'https://h/r.git', 'git@h:o/r.git']);
	});
});
