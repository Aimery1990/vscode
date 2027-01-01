/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import type * as http from 'http';
import { AddressInfo } from 'net';
import { tmpdir } from 'os';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { Schemas } from '../../../../../base/common/network.js';
import { dirname, join } from '../../../../../base/common/path.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { DiskFileSystemProvider } from '../../../../../platform/files/node/diskFileSystemProvider.js';
import { LocalGitService } from '../../../../../platform/git/node/localGitService.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { ITicketRunActivityService } from '../../../workflowsManager/common/ticketRunActivity.js';
import { cloneRepository } from '../../common/gitFolder.js';
import { hasInnerRepositories, IRepositoryNode, RepositoryTree, submoduleUrl } from '../../common/repositoryTree.js';
import { WorkspaceGitService } from '../../common/workspaceGitService.js';

/** With the real git, on repositories in a temporary folder and a small server on this computer. */
suite('CI-329 the repositories inside, level by level', function () {
	this.timeout(30_000); // (many small git commands)
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let root: string, files: FileService, git: LocalGitService, server: http.Server, address: string;

	const sh = (cwd: string, ...args: string[]) => {
		const r = spawnSync('git', ['-c', 'protocol.file.allow=always', '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' });
		assert.strictEqual(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
		return r.stdout.trim();
	};
	const put = (path: string, text: string) => { fs.mkdirSync(dirname(path), { recursive: true }); fs.writeFileSync(path, text); };
	const bare = (name: string) => join(root, `${name}.git`), work = (name: string) => join(root, 'work', name);
	const head = (at: string, rev = 'HEAD') => sh(at, 'rev-parse', rev);
	const branch = (at: string) => spawnSync('git', ['symbolic-ref', '--short', '-q', 'HEAD'], { cwd: at, encoding: 'utf8' }).stdout.trim();
	/** A repository with one file and these repositories in it, on its "server". */
	const make = (name: string, inside: readonly (readonly [string, string])[] = []) => {
		sh(root, 'init', '-q', '--bare', '-b', 'main', bare(name));
		sh(root, 'clone', '-q', bare(name), work(name)); sh(work(name), 'symbolic-ref', 'HEAD', 'refs/heads/main');
		put(join(work(name), `${name}.txt`), '1'); sh(work(name), 'add', '.');
		for (const [path, url] of inside) { sh(work(name), 'submodule', '--quiet', 'add', url, path); }
		save(name, 'one');
	};
	const save = (name: string, message: string) => { sh(work(name), 'add', '.'); sh(work(name), 'commit', '-qm', message); sh(work(name), 'push', '-q', 'origin', 'HEAD:main'); };
	/** Records an address and a commit without asking whether they exist. */
	const record = (name: string, path: string, url: string, commit: string) => {
		sh(work(name), 'config', '--file', '.gitmodules', `submodule.${path}.path`, path); sh(work(name), 'config', '--file', '.gitmodules', `submodule.${path}.url`, url);
		sh(work(name), 'add', '.gitmodules'); sh(work(name), 'update-index', '--add', '--cacheinfo', `160000,${commit},${path}`); sh(work(name), 'commit', '-qm', `record ${path}`); sh(work(name), 'push', '-q', 'origin', 'HEAD:main');
	};
	const all = (node: IRepositoryNode, level = 0): string[] => [`${' '.repeat(level)}${node.name} ${node.state}`, ...node.children.flatMap(c => all(c, level + 1))];
	const find = (node: IRepositoryNode, ...path: string[]): IRepositoryNode => path.length ? find(node.children.find(c => c.name === path[0])!, ...path.slice(1)) : node;
	const clone = (name: string, folder = join(root, 'ws')) => store.add(new RepositoryTree(files, git, {
		name, folder: URI.file(folder), fetch: async (log, token) => { await cloneRepository(files, git, URI.file(folder), bare(name), undefined, token, { log }); return 'Downloaded.'; }
	}));
	const pull = (folder = join(root, 'ws')) => {
		const service = new WorkspaceGitService(files, git, { getLiveRuns: () => [] } as unknown as ITicketRunActivityService);
		return store.add(new RepositoryTree(files, git, { name: 'ws', folder: URI.file(folder), fetch: async (log, token) => `Pulled ${await service.pull(URI.file(folder), URI.file(folder), token, log)}.` }));
	};
	const none = CancellationToken.None;

	setup(async () => {
		root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'ci329-'))); fs.mkdirSync(join(root, 'work'));
		files = store.add(new FileService(new NullLogService())); store.add(files.registerProvider(Schemas.file, store.add(new DiskFileSystemProvider(new NullLogService()))));
		git = new LocalGitService(new NullLogService());
		server = (await import('http')).createServer((_q, r) => { r.writeHead(401, { 'WWW-Authenticate': 'Basic realm="x"' }).end(); });
		await new Promise<void>(r => server.listen(0, '127.0.0.1', r)); address = `127.0.0.1:${(server.address() as AddressInfo).port}`;
		make('deep'); make('mid', [['deep', '../deep.git']]); make('plain'); make('top', [['a/mid', bare('mid')], ['plain', bare('plain')]]);
	});
	teardown(async () => { await new Promise(r => { server.closeAllConnections(); server.close(r); }); fs.rmSync(root, { recursive: true, force: true }); });

	test('addresses that start from the one above', () => {
		assert.deepStrictEqual([['../x.git', 'https://h/o/r.git'], ['./x', 'https://h/o/r/'], ['../../p/x.git', 'git@h:o/r.git'], ['../x.git', 'git@h:r.git'], ['https://h/y', 'https://h/o'], ['../x.git', '/a/r.git']].map(([a, b]) => submoduleUrl(a, b)),
			['https://h/o/x.git', 'https://h/o/r/x', 'git@h:p/x.git', 'git@h:x.git', 'https://h/y', '/a/x.git']);
	});

	test('three levels: upper ones first, on a branch when it is the newest commit, each with its own log', async () => {
		record('top', 'old', bare('plain'), head(work('plain'))); put(join(work('plain'), 'plain.txt'), '2'); save('plain', 'two');
		const tree = clone('top'), order: string[] = [];
		store.add(tree.onDidChange(n => { if (n.state !== 'waiting' && n.state !== 'working' && !order.includes(n.name)) { order.push(n.name); } }));
		await tree.run(none);
		const ws = join(root, 'ws');
		assert.deepStrictEqual(all(tree.root), ['top done', ' a/mid done', '  deep done', ' old done', ' plain done']);
		assert.deepStrictEqual([order[0], order.at(-1)], ['top', 'deep']);
		assert.deepStrictEqual([branch(join(ws, 'a/mid')), branch(join(ws, 'a/mid/deep')), branch(join(ws, 'old')), fs.readFileSync(join(ws, 'old', 'plain.txt'), 'utf8'), fs.readFileSync(join(ws, 'a/mid/deep/deep.txt'), 'utf8')], ['main', 'main', '', '1', '1']);
		assert.match(find(tree.root, 'old').note, /It is on no branch/);
		assert.match(find(tree.root, 'a/mid', 'deep').log, /\$ git ls-remote [^]*\$ git clone [^]*Cloning into[^]*\$ git [^]*switch [^]*Branch: main/);
		assert.deepStrictEqual([sh(ws, 'status', '--porcelain'), sh(join(ws, 'a/mid'), 'status', '--porcelain'), sh(join(ws, 'a/mid'), 'rev-parse', '--abbrev-ref', '@{u}')], ['', '', 'origin/main']);
		assert.ok(await hasInnerRepositories(git, URI.file(ws)) && !await hasInnerRepositories(git, URI.file(join(ws, 'plain'))));
	});

	test('failures: the others go on, what is below is not fetched, the reason and the text of git, no password; one is tried again alone', async () => {
		record('mid', 'secret', `http://ann:s3cretPass@${address}/x.git`, head(work('deep'))); record('mid', 'gone', join(root, 'later.git'), head(work('deep')));
		record('top', 'a/mid', bare('mid'), head(work('mid'))); record('top', 'lost', bare('plain'), 'a'.repeat(40)); record('top', 'none', '', head(work('deep')));
		const tree = clone('top'); await tree.run(none);
		assert.deepStrictEqual(all(tree.root), ['top done', ' a/mid done', '  deep done', '  gone failed', '  secret failed', ' lost failed', ' none failed', ' plain done']);
		const secret = find(tree.root, 'a/mid', 'secret'), gone = find(tree.root, 'a/mid', 'gone');
		assert.match(secret.note, /^No permission/); assert.match(secret.raw ?? '', /fatal:/); assert.match(gone.note, /no Git repository at this address/);
		assert.match(find(tree.root, 'lost').note, /is not on the server/); assert.match(find(tree.root, 'none').note, /no address/);
		assert.ok(!JSON.stringify([secret.note, secret.raw, secret.log, tree.root.log, find(tree.root, 'a/mid').log]).includes('s3cret'), secret.log);
		assert.deepStrictEqual(fs.readdirSync(join(root, 'ws', 'lost')), []);
		// again, that one alone
		sh(root, 'clone', '-q', '--bare', bare('deep'), join(root, 'later.git')); const touched = new Set<string>(); store.add(tree.onDidChange(n => touched.add(n.name)));
		await tree.run(none, gone);
		assert.deepStrictEqual([gone.state, [...touched]], ['done', ['gone']]); assert.match(gone.log, /no Git repository[^]*\$ git clone/);
	});

	test('a pull: what the user has in a repository is never touched; the rest goes to the recorded commit', async () => {
		make('dirty'); make('ahead'); make('newer'); make('folder');
		for (const name of ['dirty', 'ahead', 'newer', 'folder']) { record('top', name, bare(name), head(work(name))); }
		await clone('top').run(none);
		const ws = join(root, 'ws'), at = (name: string) => join(ws, name);
		put(join(at('dirty'), 'mine.txt'), 'mine'); put(join(at('ahead'), 'mine.txt'), 'mine'); sh(at('ahead'), 'add', '.'); sh(at('ahead'), 'commit', '-qm', 'mine');
		put(join(work('newer'), 'newer.txt'), '2'); save('newer', 'two'); sh(at('newer'), 'pull', '-q');
		fs.rmSync(at('folder'), { recursive: true }); put(join(at('folder'), '.env'), 'secret');
		for (const name of ['deep', 'dirty', 'ahead', 'plain']) { put(join(work(name), `${name}.txt`), '2'); save(name, 'two'); }
		sh(work('mid'), 'submodule', '--quiet', 'update', '--init', '--remote'); save('mid', 'deep two');
		for (const name of ['dirty', 'ahead', 'plain']) { sh(work('top'), 'update-index', '--cacheinfo', `160000,${head(work(name))},${name}`); }
		sh(work('top'), 'update-index', '--cacheinfo', `160000,${head(work('mid'))},a/mid`); sh(work('top'), 'commit', '-qm', 'all two'); sh(work('top'), 'push', '-q', 'origin', 'HEAD:main');
		const mine = ['dirty', 'ahead', 'newer'].map(n => head(at(n)));
		const tree = pull(); await tree.run(none);
		assert.deepStrictEqual(all(tree.root), ['ws done', ' a/mid done', '  deep done', ' ahead skipped', ' dirty skipped', ' folder failed', ' newer skipped', ' plain done']);
		assert.deepStrictEqual([mine, fs.readFileSync(join(at('dirty'), 'mine.txt'), 'utf8'), fs.readFileSync(join(at('folder'), '.env'), 'utf8')], [['dirty', 'ahead', 'newer'].map(n => head(at(n))), 'mine', 'secret']);
		assert.match(find(tree.root, 'dirty').note, /1 file or folder is not committed/); assert.match(find(tree.root, 'ahead').note, /1 commit is not on the server/); assert.match(find(tree.root, 'newer').note, /newer commit/); assert.match(find(tree.root, 'folder').note, /\.env/);
		assert.deepStrictEqual([head(at('a/mid')) === head(work('mid')), branch(at('a/mid')), fs.readFileSync(join(at('a/mid'), 'deep', 'deep.txt'), 'utf8'), branch(join(at('a/mid'), 'deep')), branch(at('plain'))], [true, 'main', '2', 'main', 'main']);
		// the topmost one fails: nothing below is touched, and it is said for all levels
		fs.renameSync(bare('top'), `${bare('top')}x`); const second = pull(); await second.run(none);
		assert.deepStrictEqual([second.root.state, find(second.root, 'a/mid', 'deep').state, find(second.root, 'plain').note], ['failed', 'notFetched', 'Not fetched, because the repository above it failed.']);
	});

	test('stopped: what was fetched stays, the rest is said, and it can go on; paths and addresses that lead out are refused', async () => {
		const tree = clone('top'), stop = store.add(new CancellationTokenSource());
		store.add(tree.onDidChange(n => { if (n.name === 'top' && n.state === 'done') { stop.cancel(); } })); await tree.run(stop.token);
		assert.deepStrictEqual(all(tree.root), ['top done', ' a/mid stopped', ' plain stopped']); assert.ok(fs.existsSync(join(root, 'ws', 'top.txt')));
		await tree.run(none, find(tree.root, 'a/mid')); assert.deepStrictEqual(all(tree.root), ['top done', ' a/mid done', '  deep done', ' plain stopped']);
		// a link on the way to the folder, and a private folder as the address
		const out = join(root, 'out'), ws = join(root, 'ws'); fs.mkdirSync(out); record('top', 'link/x', bare('plain'), head(work('plain'))); sh(ws, 'pull', '-q');
		fs.rmSync(join(ws, 'link'), { recursive: true, force: true }); fs.symlinkSync(out, join(ws, 'link'));
		const again = () => store.add(new RepositoryTree(files, git, { name: 'ws', folder: URI.file(ws), fetch: async () => '' })), second = again(); await second.run(none);
		assert.deepStrictEqual([find(second.root, 'link/x').state, /leads out/.test(find(second.root, 'link/x').note), fs.readdirSync(out)], ['failed', true, []]);
		sh(ws, 'remote', 'set-url', 'origin', 'https://127.0.0.1:1/top.git'); fs.rmSync(join(ws, 'plain'), { recursive: true }); fs.mkdirSync(join(ws, 'plain'));
		const third = again(); await third.run(none);
		assert.match(find(third.root, 'plain').note, /private files/);
	});
});
