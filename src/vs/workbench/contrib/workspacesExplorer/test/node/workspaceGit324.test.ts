/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import { tmpdir } from 'os';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { isCancellationError } from '../../../../../base/common/errors.js';
import { dirname, join } from '../../../../../base/common/path.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { DiskFileSystemProvider } from '../../../../../platform/files/node/diskFileSystemProvider.js';
import { LocalGitService } from '../../../../../platform/git/node/localGitService.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { ILiveTicketRun, ITicketRunActivityService } from '../../../workflowsManager/common/ticketRunActivity.js';
import { repositoryName } from '../../common/gitIgnoreFile.js';
import { GitReportError } from '../../common/gitRemote.js';
import { IGitSetUpOptions } from '../../common/workspaceGit.js';
import { WorkspaceGitService } from '../../common/workspaceGitService.js';

/** With the real git, on repositories in a temporary folder. */
suite('CI-324, CI-325 Add, Commit, Push and Pull', function () {
	this.timeout(30_000); // (many small git commands)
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
		assert.deepStrictEqual((await service.getChanges(uri(), uri('T-1'))), { branch: 'main', files: [{ path: 'T-1/.agents/ticket.md', kind: 'new' }, { path: 'T-1/T-2/ü [x]*.txt', kind: 'new' }], otherRepositories: [], withoutCommit: [] });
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

	test('a file that was changed to the same size right after the list of files was written is in the commit', async () => {
		// Git only reads such a file again when the list is not newer than the file: the copy that is committed from must not hide it
		const then = new Date(2001, 1, 1), index = join(ws, '.git', 'index'); sh(ws, 'config', 'core.trustctime', 'false');
		for (const name of ['a.txt', 'b.txt']) {
			fs.utimesSync(join(ws, name), then, then); sh(ws, 'update-index', '--refresh'); fs.utimesSync(index, then, then);
			put(join(ws, name), 'X'); fs.utimesSync(join(ws, name), then, then);
			const others = name === 'b.txt'; if (others) { put(join(ws, 'n.txt'), 'new'); }
			assert.strictEqual((await service.commit(uri(), others ? uri() : uri(name), name)).files, others ? 2 : 1);
			assert.deepStrictEqual([sh(ws, 'show', `HEAD:${name}`), sh(ws, 'status', '--porcelain'), sh(ws, 'show', '--name-only', '--format=', 'HEAD')], ['X', '', others ? 'b.txt\nn.txt' : 'a.txt']);
		}
	});

	test('Add takes the item only; a commit then takes the added files of the item, as they were added, and nothing else', async () => {
		put(join(ws, 'T-1', 'n.txt'), 'new'); put(join(ws, 'T-1', 'gone.txt'), 'g'); put(join(ws, 'T-1', 'c.txt'), 'c'); await service.commit(uri(), uri('T-1'), 'base');
		fs.rmSync(join(ws, 'T-1', 'gone.txt')); put(join(ws, 'T-1', 'c.txt'), 'c2'); put(join(ws, 'T-1', 'ü [x]*.txt'), 'x'); put(join(ws, 'a.txt'), 'outside'); put(join(ws, 'T-10', 'x.txt'), 'other');
		assert.deepStrictEqual(await service.add(uri(), uri('T-1')), { files: 3, before: 0, otherRepositories: [], withoutCommit: [] });
		assert.deepStrictEqual(await service.add(uri(), uri('T-1')), { files: 0, before: 3, otherRepositories: [], withoutCommit: [] });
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
		assert.deepStrictEqual([await service.add(uri(), uri()), sh(ws, 'status', '--porcelain'), fs.readdirSync(join(ws, '.git')).filter(f => f.startsWith('anyagent'))], [{ files: 0, before: 0, otherRepositories: [], withoutCommit: [] }, '', []]);
	});

	test('Add leaves out what is ignored and other repositories, and does not touch a merge with conflicts', async () => {
		put(join(ws, '.gitignore'), 'out/\n'); put(join(ws, 'out', 'kept.txt'), '1'); sh(ws, 'add', '-f', 'out/kept.txt'); sh(ws, 'add', '.gitignore'); sh(ws, 'commit', '-qm', 'i');
		put(join(ws, 'out', 'o.txt'), 'o');
		assert.deepStrictEqual(await service.add(uri(), uri('out', 'o.txt')), { files: 0, before: 0, otherRepositories: [], withoutCommit: [], ignored: true });
		put(join(ws, 'out', 'kept.txt'), '2'); sh(ws, 'clone', '-q', bare, join(ws, 'T-1', 'inner')); put(join(ws, 'T-1', 'n.txt'), 'n');
		assert.deepStrictEqual([await service.add(uri(), uri('out')), await service.add(uri(), uri('T-1'))], [{ files: 1, before: 0, otherRepositories: [], withoutCommit: [] }, { files: 1, before: 0, otherRepositories: ['T-1/inner'], withoutCommit: [] }]);
		assert.deepStrictEqual(sh(ws, 'diff', '--cached', '--name-only').split('\n'), ['T-1/n.txt', 'out/kept.txt']);
		await service.commit(uri(), uri(), 'x');
		sh(ws, 'switch', '-qc', 'b1'); put(join(ws, 'a.txt'), 'b1'); await service.commit(uri(), uri('a.txt'), 'b1'); sh(ws, 'switch', '-q', 'main'); put(join(ws, 'a.txt'), 'm'); await service.commit(uri(), uri('a.txt'), 'm');
		assert.notStrictEqual(spawnSync('git', ['merge', 'b1'], { cwd: ws }).status, 0);
		assert.match((await refused(service.add(uri(), uri('a.txt')))).text, /have conflicts/);
		put(join(ws, 'b.txt'), 'x'); await service.add(uri(), uri('b.txt'));
		assert.match((await refused(service.commit(uri(), uri('b.txt'), 'part'))).text, /A merge is not finished/);
		assert.strictEqual(sh(ws, 'log', '-1', '--format=%s'), 'm');
	});

	suite('CI-326 .gitignore and the run logs of AI Agent cards', () => {
		const log = (ticket: string, name: string, text = 'log') => put(join(ws, ticket, '.agents', 'ai_agent_runs', name), text);
		const LINE = '**/.agents/ai_agent_runs/';
		const inHead = () => sh(ws, 'ls-tree', '-r', '--name-only', 'HEAD').split('\n');
		const ignoreFile = () => fs.readFileSync(join(ws, '.gitignore'), 'utf8');
		const ask = async (item: string, purpose: 'add' | 'commit' = 'commit') => (await service.getRunLogsQuestion(uri(), uri(item), purpose))?.files.map(f => f.path);

		test('asked once; Include keeps the answer in .git/config and changes no file', async () => {
			log('T-1', 'c.1.log.md', '12345'); log('T-1', 'c.1.log.jsonl'); put(join(ws, 'T-1', '.agents', 'worklog.md'), 'w'); put(join(ws, 'T-1', '.agents', 'Worklogs', 'w.md'), 'w'); put(join(ws, 'T-2', 'n.txt'), 'n');
			assert.deepStrictEqual(await service.getRunLogsQuestion(uri(), uri('T-1'), 'commit'), { files: [{ path: 'T-1/.agents/ai_agent_runs/c.1.log.jsonl', size: 3 }, { path: 'T-1/.agents/ai_agent_runs/c.1.log.md', size: 5 }], committed: 0 });
			assert.strictEqual(await ask('T-2'), undefined);
			const status = sh(ws, 'status', '--porcelain', '-uall');
			assert.match((await refused(service.commit(uri(), uri('T-1'), 'm'))).text, /Choose first/);
			assert.match((await refused(service.add(uri(), uri('T-1')))).text, /Choose first/);
			assert.strictEqual(sh(ws, 'status', '--porcelain', '-uall'), status);
			assert.strictEqual((await service.commit(uri(), uri('T-1'), 'm', 'include')).files, 4);
			log('T-2', 'd.log.md');
			assert.deepStrictEqual([await ask('T-2'), await ask('T-2', 'add'), fs.existsSync(join(ws, '.gitignore')), sh(ws, 'config', '--local', 'anyagent.runLogs')], [undefined, undefined, false, 'include']);
			assert.strictEqual((await service.commit(uri(), uri('T-2'), 'm2')).files, 2);
		});

		test('Leave Out with a commit: .gitignore goes with it, what was committed earlier is taken off the list, all files stay on the disk', async () => {
			put(join(ws, '.gitignore'), '# mine\r\nout/'); log('T-0', 'old.log.md'); sh(ws, 'add', '.'); sh(ws, 'commit', '-qm', 'old');
			log('T-1', 'c.log.md'); log('T-0', 'old.log.md', 'changed'); put(join(ws, 'T-1', 'n.txt'), 'n'); put(join(ws, 'a.txt'), 'mine'); sh(ws, 'add', 'a.txt'); put(join(ws, 'b.txt'), 'other');
			assert.strictEqual((await service.getRunLogsQuestion(uri(), uri('T-1'), 'commit'))?.committed, 1);
			assert.deepStrictEqual(await service.getChanges(uri(), uri('T-1'), 'leaveOut'), { branch: 'main', otherRepositories: [], withoutCommit: [], logsTakenOff: 1, files: [{ path: '.gitignore', kind: 'changed' }, { path: 'T-1/n.txt', kind: 'new' }] });
			assert.strictEqual(ignoreFile(), '# mine\r\nout/'); // (looking changes nothing)
			assert.strictEqual((await service.commit(uri(), uri('T-1'), 'm', 'leaveOut')).files, 2);
			assert.deepStrictEqual([sh(ws, 'show', '--name-status', '--format=', 'HEAD').split('\n'), ignoreFile()], [['M\t.gitignore', 'D\tT-0/.agents/ai_agent_runs/old.log.md', 'A\tT-1/n.txt'], `# mine\r\nout/\r\n\r\n# AnyAgent: run logs of AI Agent cards\r\n${LINE}\r\n`]);
			assert.deepStrictEqual([fs.readFileSync(join(ws, 'T-0', '.agents', 'ai_agent_runs', 'old.log.md'), 'utf8'), fs.existsSync(join(ws, 'T-1', '.agents', 'ai_agent_runs', 'c.log.md')), sh(ws, 'status', '--porcelain').split('\n').map(l => l.trim())], ['changed', true, ['M  a.txt', 'M b.txt']]);
			log('T-1', 'd.log.md');
			assert.deepStrictEqual([await ask('T-1'), (await service.getChanges(uri(), uri('T-1'))).files], [undefined, []]);
		});

		test('Leave Out with Add: the next commit of the ticket takes .gitignore with it; nothing is asked again', async () => {
			log('T-0', 'old.log.md'); sh(ws, 'add', '.'); sh(ws, 'commit', '-qm', 'old');
			log('T-1', 'c.log.md'); put(join(ws, 'T-1', 'n.txt'), 'n');
			assert.deepStrictEqual(await ask('T-1', 'add'), ['T-1/.agents/ai_agent_runs/c.log.md']);
			assert.deepStrictEqual(await service.add(uri(), uri('T-1'), 'leaveOut'), { files: 2, before: 0, otherRepositories: [], withoutCommit: [] });
			assert.deepStrictEqual(sh(ws, 'diff', '--cached', '--name-status').split('\n'), ['A\t.gitignore', 'D\tT-0/.agents/ai_agent_runs/old.log.md', 'A\tT-1/n.txt']);
			assert.strictEqual(await ask('T-1'), undefined);
			assert.deepStrictEqual(await service.getChanges(uri(), uri('T-1')), { branch: 'main', otherRepositories: [], withoutCommit: [], logsTakenOff: 1, files: [{ path: '.gitignore', kind: 'new', added: 'new' }, { path: 'T-1/n.txt', kind: 'new', added: 'new' }] });
			assert.strictEqual((await service.commit(uri(), uri('T-1'), 'm')).files, 2);
			assert.deepStrictEqual([inHead(), sh(ws, 'status', '--porcelain')], [['.gitignore', 'T-1/n.txt', 'a.txt', 'b.txt'], '']);
			// from now on .gitignore is a file like any other
			put(join(ws, '.gitignore'), `${ignoreFile()}x/\n`); await service.add(uri(), uri('.gitignore')); put(join(ws, 'T-1', 'n.txt'), 'n2');
			await service.commit(uri(), uri('T-1'), 'm2');
			assert.strictEqual(sh(ws, 'show', '--name-only', '--format=', 'HEAD'), 'T-1/n.txt');
		});

		test('Leave Out with Add on one ticket does not keep the changes of another ticket out of its commit', async () => {
			log('T-1', 'c.log.md'); put(join(ws, 'T-1', 'n.txt'), 'n'); await service.add(uri(), uri('T-1'), 'leaveOut'); put(join(ws, 'T-2', 'm.txt'), 'm');
			assert.deepStrictEqual(await service.add(uri(), uri('T-1')), { files: 0, before: 1, otherRepositories: [], withoutCommit: [] });
			assert.strictEqual((await service.commit(uri(), uri('T-2'), 'two')).files, 2);
			assert.deepStrictEqual([sh(ws, 'show', '--name-only', '--format=', 'HEAD').split('\n'), sh(ws, 'status', '--porcelain')], [['.gitignore', 'T-2/m.txt'], 'A  T-1/n.txt']);
		});

		test('a commit that fails leaves .gitignore and the list as they were; logs that are not in the commit are not asked for', async () => {
			log('T-0', 'old.log.md'); sh(ws, 'add', '.'); sh(ws, 'commit', '-qm', 'old'); log('T-1', 'c.log.md'); put(join(ws, 'T-1', 'n.txt'), 'n');
			put(join(ws, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\nexit 1\n'); fs.chmodSync(join(ws, '.git', 'hooks', 'pre-commit'), 0o755);
			const before = sh(ws, 'status', '--porcelain', '-uall');
			await refused(service.commit(uri(), uri('T-1'), 'm', 'leaveOut'));
			assert.deepStrictEqual([sh(ws, 'status', '--porcelain', '-uall'), fs.existsSync(join(ws, '.gitignore')), await ask('T-1')], [before, false, ['T-1/.agents/ai_agent_runs/c.log.md']]);
			await service.add(uri(), uri('T-1', 'n.txt'));
			assert.deepStrictEqual([await ask('T-1'), await ask('T-1', 'add')], [undefined, ['T-1/.agents/ai_agent_runs/c.log.md']]);
			put(join(ws, '.gitignore'), 'ai_agent_runs/\n');
			assert.strictEqual(await ask('T-1', 'add'), undefined);
		});

		test('a new .gitignore: committed and pushed alone; not pushed when other commits would go with it', async () => {
			put(join(ws, 'a.txt'), 'staged'); sh(ws, 'add', 'a.txt'); put(join(ws, 'n.txt'), 'n');
			assert.deepStrictEqual(await service.addIgnoreFile(uri()), { pushedTo: bare });
			assert.deepStrictEqual([sh(bare, 'show', '--name-only', '--format=%s', 'main').split('\n').filter(Boolean), sh(ws, 'diff', '--cached', '--name-only')], [['Add .gitignore', '.gitignore'], 'a.txt']);
			put(join(ws, '.env'), 'secret'); put(join(ws, 'T', '.agents', 'cache', 'c'), 'x');
			assert.deepStrictEqual((await service.getChanges(uri(), uri())).files.map(f => f.path), ['a.txt', 'n.txt']);
			// an empty server; a commit that is not pushed yet; a server that is gone; no server; a file that exists is never changed
			const made = async (name: string, prepare: (at: string) => void) => { const at = join(root, name); prepare(at); me(at); return service.addIgnoreFile(URI.file(at)); };
			const blank = join(root, 'blank.git'); sh(root, 'init', '-q', '--bare', '-b', 'main', blank);
			assert.deepStrictEqual([await made('c1', at => sh(root, 'clone', '-q', blank, at)), sh(blank, 'ls-tree', '--name-only', 'main')], [{ pushedTo: blank }, '.gitignore']);
			const waiting = await made('c2', at => { sh(root, 'clone', '-q', '--branch', 'main', bare, at); sh(at, 'rm', '-q', '.gitignore'); sh(at, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'mine'); });
			assert.deepStrictEqual([/other commits that are not on the server/.test(waiting.notPushed?.text ?? ''), sh(join(root, 'c2'), 'log', '-1', '--format=%s'), sh(bare, 'log', '-1', '--format=%s', 'main')], [true, 'Add .gitignore', 'Add .gitignore']);
			const gone = await made('c3', at => { sh(root, 'clone', '-q', bare, at); sh(at, 'reset', '-q', '--hard', 'HEAD~1'); sh(at, 'remote', 'set-url', 'origin', join(root, 'gone.git')); });
			assert.deepStrictEqual([gone.notPushed?.kind, !!gone.notPushed?.raw], ['failed', true]);
			assert.deepStrictEqual(await made('c4', at => sh(root, 'init', '-q', '-b', 'main', at)), {});
			fs.writeFileSync(join(ws, '.gitignore'), 'own'); const head = sh(ws, 'rev-parse', 'HEAD');
			assert.deepStrictEqual([await service.addIgnoreFile(uri()), ignoreFile(), sh(ws, 'rev-parse', 'HEAD')], [{}, 'own', head]);
		});
	});

	suite('CI-326 Set Up Git', () => {
		const inHead = (at: string, rev = 'HEAD') => sh(at, 'ls-tree', '-r', '--name-only', rev).split('\n');
		const inIndex = () => sh(ws, 'ls-files').split('\n');
		/** Every file on the disk with its content, without those of git. */
		const disk = (at = ws) => fs.readdirSync(at, { recursive: true, withFileTypes: true }).filter(e => e.isFile() && e.name !== '.git' && !join(e.parentPath, e.name).includes('/.git/')).map(e => `${join(e.parentPath, e.name).slice(at.length)}=${fs.readFileSync(join(e.parentPath, e.name), 'utf8')}`).sort();
		const setUp = (folder: string, options: Partial<IGitSetUpOptions> = {}, token?: CancellationToken) => service.setUp(uri(folder), uri(), { name: 'T-1-Shop', addIgnoreFile: true, firstCommit: true, ...options }, token);
		const blankServer = (name: string) => { const at = join(root, name); sh(root, 'init', '-q', '--bare', '-b', 'main', at); return at; };
		const ticket = () => {
			put(join(ws, 'T-1', '.agents', 'ticket.md'), 'ticket'); put(join(ws, 'T-1', 'src', 'ü [x]*.txt'), 'x'); put(join(ws, 'T-2', 'n.txt'), 'n');
			sh(ws, 'add', '.'); sh(ws, 'commit', '-qm', 'tickets'); put(join(ws, 'T-1', 'later.txt'), 'later');
		};
		let env: NodeJS.ProcessEnv;
		// (the new repository has no name of its own for the commits)
		setup(() => { env = { ...process.env }; Object.assign(process.env, { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' }); });
		teardown(() => { process.env = env; });

		test('names', () => {
			assert.deepStrictEqual(['URBAY-0001 Urbay Store / OPLs', 'T-1 商店', '..', 'a.git', 'ok_1.x'].map(repositoryName), ['URBAY-0001-Urbay-Store-OPLs', 'T-1', 'repository', 'a', 'ok_1.x']);
		});

		test('files the upper repository has: all stay on the disk; its next commit has only the commit of the sub-repository', async () => {
			ticket(); const shop = blankServer('shop1.git'), before = disk(), listBefore = sh(ws, 'ls-files', '-s');
			const facts = await service.getSetUpFacts(uri('T-1'), uri());
			assert.deepStrictEqual([facts.upper?.root.fsPath, facts.upper?.inWorkspace, facts.upper?.listed, facts.files], [ws, true, 2, ['.agents/ticket.md', 'src/ü [x]*.txt', 'later.txt']]);
			assert.deepStrictEqual(await setUp('T-1', { url: shop }), { committed: 4, pushedTo: shop });
			assert.deepStrictEqual([inHead(shop, 'main').length, sh(join(ws, 'T-1'), 'status', '--porcelain'), sh(ws, 'ls-files', '-s') === listBefore, await service.getName(uri('T-1'))], [4, '', true, 'T-1-Shop']);
			assert.strictEqual((await service.findRepository(uri('T-1', 'src'), uri()))?.fsPath, join(ws, 'T-1'));
			// the upper one: staged things elsewhere stay as they are
			put(join(ws, 'a.txt'), 'staged'); sh(ws, 'add', 'a.txt'); put(join(ws, 'T-1', 'open.txt'), 'open');
			const head = sh(join(ws, 'T-1'), 'rev-parse', 'HEAD'), T1 = (await service.getChanges(uri(), uri())).files.find(f => f.path === 'T-1');
			assert.deepStrictEqual(T1, { path: 'T-1', kind: 'new', repository: { commit: head.slice(0, 7), address: shop, uncommitted: 1, unpushed: 0, filesTakenOff: 2 } });
			sh(ws, 'reset', '-q');
			assert.strictEqual((await service.commit(uri(), uri(), 'upper')).files, 3);
			assert.deepStrictEqual([inHead(ws), sh(ws, 'ls-tree', 'HEAD', 'T-1'), sh(ws, 'status', '--porcelain', '--ignore-submodules=dirty')], [['.gitmodules', 'T-1', 'T-2/n.txt', 'a.txt', 'b.txt'], `160000 commit ${head}\tT-1`, '']);
			assert.deepStrictEqual(disk().filter(l => !/^\/(T-1\/\.gitignore|T-1\/open|\.gitmodules|a\.txt)/.test(l)), before.filter(l => !l.startsWith('/a.txt')));
			assert.deepStrictEqual((await service.getChanges(uri(), uri())).files, []);
			// others get it with the upper one
			await service.push(uri());
			sh(root, '-c', 'protocol.file.allow=always', 'clone', '-q', '--recurse-submodules', bare, join(root, 'theirs'));
			assert.deepStrictEqual(disk(join(root, 'theirs', 'T-1')), disk(join(ws, 'T-1')).filter(l => !l.startsWith('/open')));
			// a new commit in it is one change of the upper one; Add, then commit of it alone
			await service.commit(uri('T-1'), uri('T-1'), 'more');
			assert.deepStrictEqual((await service.getChanges(uri(), uri())).files.map(f => [f.path, f.kind, f.repository?.unpushed]), [['T-1', 'changed', 1]]);
			assert.strictEqual((await service.add(uri(), uri())).files, 1);
			assert.strictEqual((await service.add(uri(), uri())).before, 1);
			await service.commit(uri(), uri(), 'more');
			assert.strictEqual(sh(ws, 'rev-parse', 'HEAD:T-1'), sh(join(ws, 'T-1'), 'rev-parse', 'HEAD'));
		});

		test('Add in the upper repository, then a commit of the ticket above: .gitmodules goes with it', async () => {
			ticket(); put(join(ws, 'T-1', 'T-3', 'in.txt'), 'in'); sh(ws, 'add', '.'); sh(ws, 'commit', '-qm', 'more');
			await setUp('T-1/T-3', { name: 'T-3', url: blankServer('shop2.git') });
			assert.strictEqual((await service.add(uri(), uri('T-1'))).files, 2);
			put(join(ws, 'b.txt'), 'b2'); await service.add(uri(), uri('b.txt'));
			assert.deepStrictEqual((await service.getChanges(uri(), uri('T-1'))).files.map(f => [f.path, f.added]), [['T-1/T-3', 'new'], ['.gitmodules', 'new']]);
			assert.strictEqual((await service.commit(uri(), uri('T-1'), 'm')).files, 2);
			assert.deepStrictEqual([sh(ws, 'show', '--name-status', '--format=', '--no-renames', 'HEAD').split('\n'), sh(ws, 'status', '--porcelain')], [['A\t.gitmodules', 'A\tT-1/T-3', 'D\tT-1/T-3/in.txt'], 'M  b.txt']);
		});

		test('without an address nothing is written to .gitmodules; without a commit the upper one leaves the files alone', async () => {
			ticket();
			assert.deepStrictEqual(await setUp('T-1', { firstCommit: false, addIgnoreFile: false }), { committed: 0 });
			put(join(ws, 'b.txt'), 'b2'); const list = inIndex();
			assert.deepStrictEqual(await service.getChanges(uri(), uri()), { branch: 'main', files: [{ path: 'b.txt', kind: 'changed' }], otherRepositories: [], withoutCommit: ['T-1'] });
			await service.commit(uri(), uri(), 'b');
			assert.deepStrictEqual([inHead(ws), inIndex()], [list, list]);
			assert.match((await refused(service.push(uri('T-1')))).text, /no remote address/);
			await service.commit(uri('T-1'), uri('T-1'), 'first'); await service.commit(uri(), uri(), 'record');
			assert.deepStrictEqual([inHead(ws), fs.existsSync(join(ws, '.gitmodules'))], [['T-1', 'T-2/n.txt', 'a.txt', 'b.txt'], false]);
		});

		test('CI-328 an address later: saved with the first push only; the next upper commit has it, even when nothing else has changed', async () => {
			ticket(); await setUp('T-1'); await service.commit(uri(), uri(), 'record');
			const shop = blankServer('later.git'), address = () => spawnSync('git', ['remote', '-v'], { cwd: join(ws, 'T-1'), encoding: 'utf8' }).stdout;
			assert.deepStrictEqual(await service.getUnpushed(uri('T-1')), { branch: 'main', remote: undefined, address: undefined, newBranch: true, count: 1, subjects: ['First commit'], uncommitted: 0 });
			const connect = (url: string, token?: CancellationToken) => service.connectAndPush(uri('T-1'), url, token);
			// refused, not there, no address, refused by the server, cancelled: no address is kept
			const main = sh(bare, 'rev-parse', 'main');
			assert.match((await refused(connect(bare))).text, /has files already/);
			assert.ok((await refused(connect(join(root, 'missing.git')))).raw);
			assert.match((await refused(connect(''))).text, /Fill in/);
			const hook = join(shop, 'hooks', 'pre-receive'); put(hook, '#!/bin/sh\nexit 1\n'); fs.chmodSync(hook, 0o755);
			assert.match((await refused(connect(shop))).text, /refused the push/);
			put(hook, '#!/bin/sh\nsleep 3\nexit 1\n');
			const source = new CancellationTokenSource(), running = connect(shop, source.token);
			for (let i = 0; i < 200 && !address(); i++) { await new Promise(r => setTimeout(r, 20)); }
			source.cancel(); await assert.rejects(running, isCancellationError); source.dispose();
			assert.deepStrictEqual([address(), sh(bare, 'rev-parse', 'main'), (await service.getChanges(uri(), uri())).files], ['', main, []]);
			fs.rmSync(hook);
			await connect(shop);
			assert.deepStrictEqual([inHead(shop, 'main').length, (await service.getUnpushed(uri('T-1'))).count, sh(join(ws, 'T-1'), 'rev-parse', '--abbrev-ref', '@{u}')], [4, 0, 'origin/main']);
			// an address that is there is never changed
			assert.match((await refused(connect(blankServer('other.git')))).text, /address already/);
			assert.ok(address().includes(shop));
			// the upper one
			assert.deepStrictEqual((await service.getChanges(uri(), uri())).files, [{ path: '.gitmodules', kind: 'new' }]);
			assert.strictEqual((await service.add(uri(), uri())).files, 1);
			assert.strictEqual((await service.add(uri(), uri())).before, 1);
			sh(ws, 'reset', '-q'); fs.rmSync(join(ws, '.gitmodules'));
			await service.commit(uri(), uri(), 'address'); await service.push(uri());
			assert.deepStrictEqual([sh(ws, 'show', '--name-only', '--format=', 'HEAD'), sh(ws, 'status', '--porcelain'), (await service.getChanges(uri(), uri())).files], ['.gitmodules', '', []]);
			sh(root, '-c', 'protocol.file.allow=always', 'clone', '-q', '--recurse-submodules', bare, join(root, 'theirs2'));
			assert.deepStrictEqual(disk(join(root, 'theirs2', 'T-1')), disk(join(ws, 'T-1')));
		});

		test('CI-328 the push arrives although it is cancelled: the address is kept, so that it can go on', async () => {
			ticket(); await setUp('T-1'); const shop = blankServer('arrived.git');
			const hook = join(shop, 'hooks', 'post-receive'); put(hook, '#!/bin/sh\nsleep 4\n'); fs.chmodSync(hook, 0o755);
			const source = new CancellationTokenSource(), running = service.connectAndPush(uri('T-1'), shop, source.token);
			for (let i = 0; i < 300 && spawnSync('git', ['rev-parse', '--verify', '-q', 'main'], { cwd: shop }).status !== 0; i++) { await new Promise(r => setTimeout(r, 20)); }
			source.cancel(); await assert.rejects(running, isCancellationError); source.dispose();
			assert.strictEqual(sh(join(ws, 'T-1'), 'remote', 'get-url', 'origin'), shop);
			await service.push(uri('T-1'));
			assert.strictEqual((await service.getUnpushed(uri('T-1'))).count, 0);
		});

		test('what the upper one leaves out never gets into the first commit; run logs are asked for here again', async () => {
			put(join(ws, '.gitignore'), 'secret*\n/T-1/build/\n.env\n'); ticket(); put(join(ws, 'T-1', 'secret.key'), 's'); put(join(ws, 'T-1', 'build', 'o'), 'o'); put(join(ws, 'T-1', '.env'), 'e');
			put(join(ws, 'T-1', '.agents', 'ai_agent_runs', 'c.log.md'), 'log');
			const facts = await service.getSetUpFacts(uri('T-1'), uri());
			assert.deepStrictEqual([facts.runLogs?.files, facts.ignoreFile?.endsWith('# Left out by the upper repository\n/build/\n/secret.key\n')], [[{ path: '.agents/ai_agent_runs/c.log.md', size: 3 }], true]);
			assert.match((await refused(setUp('T-1'))).text, /Choose first/);
			assert.strictEqual(fs.existsSync(join(ws, 'T-1', '.git')), false);
			await setUp('T-1', { runLogs: 'leaveOut' });
			assert.deepStrictEqual([sh(join(ws, 'T-1'), '-c', 'core.quotePath=false', 'ls-files').split('\n'), (await service.getChanges(uri('T-1'), uri('T-1'))).files], [['.agents/ticket.md', '.gitignore', 'later.txt', 'src/ü [x]*.txt'], []]);
		});

		test('it fails or is cancelled: both levels are as they were', async () => {
			ticket(); const state = () => [disk(), sh(ws, 'status', '--porcelain', '-uall'), sh(ws, 'ls-files', '-s'), fs.readFileSync(join(ws, '.git', 'config'), 'utf8'), fs.existsSync(join(ws, 'T-1', '.git'))];
			await service.getChanges(uri(), uri()); const before = state();
			assert.match((await refused(setUp('T-1', { url: bare }))).text, /has files already/);
			assert.ok((await refused(setUp('T-1', { url: join(root, 'missing.git') }))).raw);
			assert.match((await refused(setUp('T-1', { name: 'T 1' }))).text, /for example: T-1/);
			assert.deepStrictEqual(state(), before);
			// a check of git refuses the first commit
			const templates = join(root, 'templates'); put(join(templates, 'hooks', 'pre-commit'), '#!/bin/sh\nexit 1\n'); fs.chmodSync(join(templates, 'hooks', 'pre-commit'), 0o755);
			process.env['GIT_TEMPLATE_DIR'] = templates;
			assert.match((await refused(setUp('T-1'))).text, /first commit was not made/);
			assert.deepStrictEqual(state(), before);
			// cancelled in the middle of it
			put(join(templates, 'hooks', 'pre-commit'), '#!/bin/sh\nsleep 20\n');
			const source = new CancellationTokenSource(), running = setUp('T-1', {}, source.token);
			for (let i = 0; i < 200 && !fs.existsSync(join(ws, 'T-1', '.gitignore')); i++) { await new Promise(r => setTimeout(r, 20)); }
			await new Promise(r => setTimeout(r, 300)); source.cancel();
			await assert.rejects(running, isCancellationError); source.dispose();
			assert.deepStrictEqual(state(), before);
		});

		test('the upper commit fails: its list and .gitmodules are as they were', async () => {
			ticket(); await setUp('T-1', { url: blankServer('shop3.git') });
			put(join(ws, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\nexit 1\n'); fs.chmodSync(join(ws, '.git', 'hooks', 'pre-commit'), 0o755);
			const list = sh(ws, 'ls-files', '-s');
			await refused(service.commit(uri(), uri(), 'm'));
			assert.deepStrictEqual([sh(ws, 'ls-files', '-s'), fs.existsSync(join(ws, '.gitmodules'))], [list, false]);
		});

		test('a folder without an upper repository; a repository that lies there by chance is still left alone', async () => {
			const plain = join(root, 'plain'); put(join(plain, 'T-1', 'n.txt'), 'n');
			const at = (p: string) => URI.file(join(plain, p));
			assert.deepStrictEqual((await service.getSetUpFacts(at('T-1'), URI.file(plain))).upper, undefined);
			assert.deepStrictEqual(await service.setUp(at('T-1'), URI.file(plain), { name: 'T-1', addIgnoreFile: true, firstCommit: false }), { committed: 1 });
			assert.deepStrictEqual([inHead(join(plain, 'T-1')), sh(join(plain, 'T-1'), 'status', '--porcelain')], [['.gitignore'], '?? n.txt']);
			// the workspace gets one later: it records the one that was set up, not the one that lies there
			sh(root, 'clone', '-q', bare, join(plain, 'chance'));
			await service.setUp(URI.file(plain), URI.file(plain), { name: 'plain', addIgnoreFile: true, firstCommit: false });
			const changes = await service.getChanges(URI.file(plain), URI.file(plain));
			assert.deepStrictEqual([changes.files.map(f => f.path), changes.otherRepositories], [['T-1'], ['chance']]);
			await service.commit(URI.file(plain), URI.file(plain), 'm');
			assert.deepStrictEqual(inHead(plain), ['.gitignore', 'T-1']);
			// moved with its ticket
			fs.mkdirSync(join(plain, 'T-9')); fs.renameSync(join(plain, 'T-1'), join(plain, 'T-9', 'T-1'));
			await service.commit(URI.file(plain), URI.file(plain), 'moved');
			assert.deepStrictEqual(inHead(plain), ['.gitignore', 'T-9/T-1']);
		});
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
