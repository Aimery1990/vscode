/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from '../../../../../base/common/path.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { DiskFileSystemProvider } from '../../../../../platform/files/node/diskFileSystemProvider.js';
import { LocalGitService } from '../../../../../platform/git/node/localGitService.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { ILiveTicketRun, ITicketRunActivityService } from '../../../workflowsManager/common/ticketRunActivity.js';
import { GitReportError } from '../../common/gitRemote.js';
import { WorkspaceGitService } from '../../common/workspaceGitService.js';

/** With the real git, on repositories in a temporary folder. */
suite('CI-324, CI-325 Add, Commit, Push and Pull', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let root: string, bare: string, ws: string, other: string, service: WorkspaceGitService, live: Partial<ILiveTicketRun>[];

	const sh = (cwd: string, ...args: string[]) => {
		const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
		assert.strictEqual(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
		return r.stdout.trim();
	};
	const put = (path: string, text: string) => { fs.mkdirSync(dirname(path), { recursive: true }); fs.writeFileSync(path, text); };
	const uri = (...p: string[]) => URI.file(join(ws, ...p));
	const refused = async (run: Promise<unknown>) => {
		try {
			await run;
		} catch (err) {
			assert.ok(err instanceof GitReportError, String(err));
			return err.report;
		}
		throw new Error('it did not fail');
	};
	const me = (repo: string) => { sh(repo, 'config', 'user.name', 't'); sh(repo, 'config', 'user.email', 't@t'); sh(repo, 'config', 'commit.gpgsign', 'false'); };

	setup(() => {
		root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'ci324-')));
		bare = join(root, 'shop.git'); ws = join(root, 'ws'); other = join(root, 'other');
		sh(root, 'init', '-q', '--bare', '-b', 'main', bare);
		sh(root, 'clone', '-q', bare, other); me(other);
		put(join(other, 'a.txt'), 'a'); put(join(other, 'b.txt'), 'b'); sh(other, 'add', '.'); sh(other, 'commit', '-qm', 'one'); sh(other, 'push', '-q', 'origin', 'HEAD:main');
		sh(root, 'clone', '-q', bare, ws); me(ws);
		const files = store.add(new FileService(new NullLogService()));
		store.add(files.registerProvider(Schemas.file, store.add(new DiskFileSystemProvider(new NullLogService()))));
		live = [];
		service = new WorkspaceGitService(files, new LocalGitService(new NullLogService()), { getLiveRuns: () => live } as unknown as ITicketRunActivityService);
	});
	teardown(() => fs.rmSync(root, { recursive: true, force: true }));

	test('a ticket is committed alone: with its new files, without other changes and without what the user has staged', async () => {
		put(join(ws, 'T-1', '.agents', 'ticket.md'), 'one'); put(join(ws, 'T-1', 'T-2', 'ü [x]*.txt'), 'two'); put(join(ws, 'T-10', 'x.txt'), 'other');
		put(join(ws, 'a.txt'), 'staged'); sh(ws, 'add', 'a.txt'); put(join(ws, 'b.txt'), 'changed');
		assert.deepStrictEqual((await service.getChanges(uri(), uri('T-1'))), { branch: 'main', files: [{ path: 'T-1/.agents/ticket.md', kind: 'new' }, { path: 'T-1/T-2/ü [x]*.txt', kind: 'new' }], otherRepositories: [] });
		const made = await service.commit(uri(), uri('T-1'), 'Update T-1 "quoted"\n\nmore');
		assert.deepStrictEqual([made.files, sh(ws, 'log', '-1', '--format=%s'), sh(ws, '-c', 'core.quotePath=false', 'show', '--name-only', '--format=', 'HEAD').split('\n')], [2, 'Update T-1 "quoted"', ['T-1/.agents/ticket.md', 'T-1/T-2/ü [x]*.txt']]);
		assert.deepStrictEqual(sh(ws, 'status', '--porcelain').split('\n').map(l => l.trim()), ['M  a.txt', 'M b.txt', '?? T-10/']);
		// one file; a deleted file; the workspace
		fs.rmSync(join(ws, 'T-1', '.agents', 'ticket.md'));
		assert.deepStrictEqual((await service.getChanges(uri(), uri('T-1'))).files, [{ path: 'T-1/.agents/ticket.md', kind: 'deleted' }]);
		await service.commit(uri(), uri('b.txt'), 'b');
		assert.strictEqual(sh(ws, 'show', '--name-status', '--format=', 'HEAD'), 'M\tb.txt');
		assert.deepStrictEqual([(await service.commit(uri(), uri(), 'staged')).files, (await service.commit(uri(), uri(), 'rest')).files], [1, 2]);
		assert.deepStrictEqual([sh(ws, 'status', '--porcelain'), (await service.getChanges(uri(), uri())).files, (await refused(service.commit(uri(), uri(), 'x'))).text], ['', [], 'There is nothing to commit here.']);
	});

	test('Add takes the item only; a commit then takes the added files of the item, as they were added, and nothing else', async () => {
		put(join(ws, 'T-1', 'n.txt'), 'new'); put(join(ws, 'T-1', 'gone.txt'), 'g'); put(join(ws, 'T-1', 'c.txt'), 'c'); await service.commit(uri(), uri('T-1'), 'base');
		fs.rmSync(join(ws, 'T-1', 'gone.txt')); put(join(ws, 'T-1', 'c.txt'), 'c2'); put(join(ws, 'T-1', 'ü [x]*.txt'), 'x'); put(join(ws, 'a.txt'), 'outside'); put(join(ws, 'T-10', 'x.txt'), 'other');
		assert.deepStrictEqual(await service.add(uri(), uri('T-1')), { files: 3, before: 0, otherRepositories: [] });
		assert.deepStrictEqual(await service.add(uri(), uri('T-1')), { files: 0, before: 3, otherRepositories: [] });
		assert.deepStrictEqual(sh(ws, '-c', 'core.quotePath=false', 'diff', '--cached', '--name-status').split('\n'), ['M\tT-1/c.txt', 'D\tT-1/gone.txt', 'A\tT-1/ü [x]*.txt']);
		// changed again after Add; another new file that is not added; an added file elsewhere, changed after that too
		put(join(ws, 'T-1', 'c.txt'), 'c3'); put(join(ws, 'T-1', 'later.txt'), 'l'); await service.add(uri(), uri('a.txt')); put(join(ws, 'a.txt'), 'outside 2');
		assert.deepStrictEqual((await service.getChanges(uri(), uri('T-1'))).files, [
			{ path: 'T-1/c.txt', kind: 'changed', added: 'changed', changedAfterAdd: true }, { path: 'T-1/gone.txt', kind: 'deleted', added: 'deleted' },
			{ path: 'T-1/ü [x]*.txt', kind: 'new', added: 'new' }, { path: 'T-1/later.txt', kind: 'new' }]);
		assert.strictEqual((await service.commit(uri(), uri('T-1'), 'added')).files, 3);
		assert.deepStrictEqual([sh(ws, '-c', 'core.quotePath=false', 'show', '--name-only', '--format=', 'HEAD').split('\n'), sh(ws, 'show', 'HEAD:T-1/c.txt'), sh(ws, 'show', ':a.txt'), fs.readFileSync(join(ws, 'T-1', 'c.txt'), 'utf8')],
			[['T-1/c.txt', 'T-1/gone.txt', 'T-1/ü [x]*.txt'], 'c2', 'outside', 'c3']);
		assert.deepStrictEqual(sh(ws, 'status', '--porcelain', '-uall').split('\n').map(l => l.trim()), ['M T-1/c.txt', 'MM a.txt', '?? T-1/later.txt', '?? T-10/x.txt']);
		// the workspace: what is added in all of it; then nothing is added, so everything
		assert.deepStrictEqual([(await service.commit(uri(), uri(), 'ws')).files, sh(ws, 'show', '--name-only', '--format=', 'HEAD'), sh(ws, 'show', 'HEAD:a.txt')], [1, 'a.txt', 'outside']);
		assert.strictEqual((await service.commit(uri(), uri(), 'rest')).files, 4);
		assert.deepStrictEqual([await service.add(uri(), uri()), sh(ws, 'status', '--porcelain'), fs.readdirSync(join(ws, '.git')).filter(f => f.startsWith('anyagent'))], [{ files: 0, before: 0, otherRepositories: [] }, '', []]);
	});

	test('Add leaves out what is ignored and other repositories, and does not touch a merge with conflicts', async () => {
		put(join(ws, '.gitignore'), 'out/\n'); put(join(ws, 'out', 'kept.txt'), '1'); sh(ws, 'add', '-f', 'out/kept.txt'); sh(ws, 'add', '.gitignore'); sh(ws, 'commit', '-qm', 'i');
		put(join(ws, 'out', 'o.txt'), 'o');
		assert.deepStrictEqual(await service.add(uri(), uri('out', 'o.txt')), { files: 0, before: 0, otherRepositories: [], ignored: true });
		put(join(ws, 'out', 'kept.txt'), '2'); sh(ws, 'clone', '-q', bare, join(ws, 'T-1', 'inner')); put(join(ws, 'T-1', 'n.txt'), 'n');
		assert.deepStrictEqual([await service.add(uri(), uri('out')), await service.add(uri(), uri('T-1'))], [{ files: 1, before: 0, otherRepositories: [] }, { files: 1, before: 0, otherRepositories: ['T-1/inner'] }]);
		assert.deepStrictEqual(sh(ws, 'diff', '--cached', '--name-only').split('\n'), ['T-1/n.txt', 'out/kept.txt']);
		await service.commit(uri(), uri(), 'x');
		sh(ws, 'switch', '-qc', 'b1'); put(join(ws, 'a.txt'), 'b1'); await service.commit(uri(), uri('a.txt'), 'b1'); sh(ws, 'switch', '-q', 'main'); put(join(ws, 'a.txt'), 'm'); await service.commit(uri(), uri('a.txt'), 'm');
		assert.notStrictEqual(spawnSync('git', ['merge', 'b1'], { cwd: ws }).status, 0);
		assert.match((await refused(service.add(uri(), uri('a.txt')))).text, /have conflicts/);
		put(join(ws, 'b.txt'), 'x'); await service.add(uri(), uri('b.txt'));
		assert.match((await refused(service.commit(uri(), uri('b.txt'), 'part'))).text, /A merge is not finished/);
		assert.strictEqual(sh(ws, 'log', '-1', '--format=%s'), 'm');
	});

	test('a commit that does not work (a check of the repository refuses it) leaves the staging as it was', async () => {
		put(join(ws, 'T-1', 'n.txt'), 'n'); put(join(ws, 'T-1', 'mine.txt'), 'm'); sh(ws, 'add', 'T-1/mine.txt'); put(join(ws, 'a.txt'), 'x');
		put(join(ws, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\necho "file does not exist in the list" >&2\nexit 1\n'); fs.chmodSync(join(ws, '.git', 'hooks', 'pre-commit'), 0o755);
		const before = sh(ws, 'status', '--porcelain', '-uall');
		assert.deepStrictEqual(await refused(service.commit(uri(), uri('T-1'), 'm')), { kind: 'failed', text: 'The commit was not made. The original message is below.', raw: 'file does not exist in the list' });
		assert.strictEqual(sh(ws, 'status', '--porcelain', '-uall'), before);
	});

	test('a folder with its own repository is not taken in; a ticket that is one belongs to it; caches are left out', async () => {
		sh(ws, 'clone', '-q', bare, join(ws, 'T-1')); put(join(ws, 'T-1', 'in.txt'), 'x'); put(join(ws, 'n.txt'), 'n');
		put(join(ws, '.agents', 'cache', 'map.json'), 'x'); put(join(ws, 'T-2', '.agents', 'ai_agent_runs', 'c.progress.json'), 'x'); put(join(ws, 'T-2', '.agents', 'fields', 'c.txt'), 'x'); put(join(ws, '.anyagent', 'index', 'i'), 'x');
		put(join(ws, '.git', 'info', 'exclude'), '# mine\nprivate.txt'); put(join(ws, 'private.txt'), 'p');
		const all = await service.getChanges(uri(), uri());
		assert.deepStrictEqual([all.files.map(f => f.path), all.otherRepositories], [['T-2/.agents/fields/c.txt', 'n.txt'], ['T-1']]);
		assert.strictEqual((await service.commit(uri(), uri(), 'all')).files, 2);
		assert.deepStrictEqual(sh(ws, 'show', '--name-only', '--format=', 'HEAD').split('\n'), ['T-2/.agents/fields/c.txt', 'n.txt']);
		await service.getChanges(uri(), uri());
		const exclude = fs.readFileSync(join(ws, '.git', 'info', 'exclude'), 'utf8');
		assert.ok(exclude.startsWith('# mine\nprivate.txt\n# AnyAgent') && exclude.match(/cache/g)?.length === 2, exclude);
		assert.strictEqual((await service.getChanges(uri(), uri('private.txt'))).ignored, true);
		const found = async (...p: string[]) => (await service.findRepository(uri(...p), uri()))?.fsPath;
		assert.deepStrictEqual([await found('T-1', 'in.txt'), await found('T-2', '.agents'), await found(), await service.findRepository(URI.file(join(ws, 'T-2')), URI.file(join(ws, 'T-2')))], [join(ws, 'T-1'), ws, ws, undefined]);
	});

	test('push: the current branch; a new branch is connected; newer commits on the server are never overwritten', async () => {
		assert.deepStrictEqual([(await service.getUnpushed(uri())).count, (await service.getUnpushed(uri())).newBranch], [0, false]);
		put(join(ws, 'T-1', 'n.txt'), 'n'); await service.commit(uri(), uri('T-1'), 'ticket'); put(join(ws, 'left.txt'), 'l');
		assert.deepStrictEqual(await service.getUnpushed(uri()), { branch: 'main', remote: 'origin', address: bare, newBranch: false, count: 1, subjects: ['ticket'], uncommitted: 1 });
		await service.push(uri());
		assert.deepStrictEqual([sh(bare, 'log', '-1', '--format=%s', 'main'), sh(bare, 'ls-tree', '-r', '--name-only', 'main').split('\n'), (await service.getUnpushed(uri())).count], ['ticket', ['T-1/n.txt', 'a.txt', 'b.txt'], 0]);
		// the server is ahead
		sh(other, 'pull', '-q', 'origin', 'main'); put(join(other, 'o.txt'), 'o'); sh(other, 'add', '.'); sh(other, 'commit', '-qm', 'theirs'); sh(other, 'push', '-q', 'origin', 'HEAD:main');
		await service.commit(uri(), uri('left.txt'), 'mine');
		const no = await refused(service.push(uri()));
		assert.deepStrictEqual([no.text, sh(bare, 'log', '-1', '--format=%s', 'main'), /rejected/.test(no.raw ?? '')], ['The server has newer commits. Pull first, then push again. Nothing was pushed.', 'theirs', true]);
		sh(ws, 'switch', '-qc', 'feature/x');
		assert.deepStrictEqual([(await service.getUnpushed(uri())).newBranch, (await service.getUnpushed(uri())).count], [true, 1]);
		await service.push(uri());
		assert.deepStrictEqual([sh(bare, 'log', '-1', '--format=%s', 'feature/x'), sh(ws, 'rev-parse', '--abbrev-ref', '@{u}')], ['mine', 'origin/feature/x']);
		// connected to a branch with another name: refused, never pushed into it
		sh(ws, 'switch', '-qc', 'odd', '--track', 'origin/main'); put(join(ws, 'z.txt'), 'z'); await service.commit(uri(), uri('z.txt'), 'z');
		assert.match((await refused(service.push(uri()))).text, /another name/);
		sh(ws, 'remote', 'remove', 'origin');
		assert.match((await refused(service.push(uri()))).text, /no remote address/);
	});

	test('pull: only what needs no merge; not while a ticket runs; local changes are never lost', async () => {
		const theirs = (file: string, text: string) => { sh(other, 'pull', '-q', 'origin', 'main'); put(join(other, file), text); sh(other, 'add', '.'); sh(other, 'commit', '-qm', `theirs ${text}`); sh(other, 'push', '-q', 'origin', 'HEAD:main'); };
		const pull = () => service.pull(uri(), uri());
		assert.strictEqual(await pull(), 0);
		theirs('o.txt', '1'); theirs('o.txt', '2'); put(join(ws, 'b.txt'), 'my change');
		live = [{ ticketId: 'T-1', ticketUri: uri('T-1').toString() }];
		assert.match((await refused(pull())).text, /^T-1 of this workspace is running/);
		live = [{ ticketId: 'X', ticketUri: URI.file(join(root, 'elsewhere', 'X')).toString() }];
		assert.deepStrictEqual([await pull(), fs.readFileSync(join(ws, 'o.txt'), 'utf8'), fs.readFileSync(join(ws, 'b.txt'), 'utf8')], [2, '2', 'my change']);
		theirs('b.txt', '3');
		assert.deepStrictEqual([(await refused(pull())).text, fs.readFileSync(join(ws, 'b.txt'), 'utf8')], ['Files that are changed here have changed on the server too. Nothing was changed. Commit your changes first.', 'my change']);
		await service.commit(uri(), uri('b.txt'), 'mine');
		assert.match((await refused(pull())).text, /Both this computer and the server have new commits/);
		assert.deepStrictEqual([sh(ws, 'log', '-1', '--format=%s'), sh(ws, 'status', '--porcelain')], ['mine', '']);
	});

	test('an empty repository: the first commit and the first push', async () => {
		const blank = join(root, 'blank.git'), first = join(root, 'first');
		sh(root, 'init', '-q', '--bare', '-b', 'main', blank); sh(root, 'clone', '-q', blank, first); me(first); sh(first, 'symbolic-ref', 'HEAD', 'refs/heads/main');
		assert.match((await refused(service.getUnpushed(URI.file(first)))).text, /no commit yet/);
		put(join(first, 'T-1', 'a.txt'), 'a'); put(join(first, 'x.txt'), 'x');
		await service.add(URI.file(first), URI.file(first)); await service.commit(URI.file(first), URI.file(join(first, 'T-1')), 'first');
		await service.push(URI.file(first));
		assert.deepStrictEqual([sh(blank, 'ls-tree', '-r', '--name-only', 'main'), sh(first, 'status', '--porcelain')], ['T-1/a.txt', 'A  x.txt']);
	});
});
