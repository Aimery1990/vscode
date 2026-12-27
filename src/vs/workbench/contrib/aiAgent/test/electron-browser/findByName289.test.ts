/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

// (the real disk and the real ripgrep)
/* eslint-disable local/code-import-patterns, local/code-layering */
import assert from 'assert';
import * as fs from 'fs';
import { tmpdir } from 'os';
import { timeout } from '../../../../../base/common/async.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Emitter } from '../../../../../base/common/event.js';
import { Schemas } from '../../../../../base/common/network.js';
import { dirname, join } from '../../../../../base/common/path.js';
import { isWindows } from '../../../../../base/common/platform.js';
import { URI } from '../../../../../base/common/uri.js';
import { runWithFakedTimers } from '../../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IEnvironmentService } from '../../../../../platform/environment/common/environment.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { DiskFileSystemProvider } from '../../../../../platform/files/node/diskFileSystemProvider.js';
import { ILocalGitService } from '../../../../../platform/git/common/localGitService.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { ISecretStorageService } from '../../../../../platform/secrets/common/secrets.js';
import { TestSecretStorageService } from '../../../../../platform/secrets/test/common/testSecretStorageService.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { IPathService } from '../../../../services/path/common/pathService.js';
import { IFileQuery, IFileMatch, isSerializedFileMatch, ISearchComplete, ISearchService } from '../../../../services/search/common/search.js';
import { SearchService as RawSearchService } from '../../../../services/search/node/rawSearchService.js';
import { TestStorageService } from '../../../../test/common/workbenchTestServices.js';
import { IAnyAgentIdentityChange, IAnyAgentIdentityService } from '../../../accountManagement/common/anyagentIdentity.js';
import { resetCurrentAnyAgentAccountForTests, setCurrentAnyAgentAccount } from '../../../customModules/common/anyagentAccountData.js';
import { AgentPermissionsService, IAgentPermissionsService } from '../../browser/agentPermissionsService.js';
import { CodingToolsService } from '../../browser/codingToolsService.js';

/** The search the extension host runs for the window, with the real ripgrep. */
async function ripgrep(query: IFileQuery): Promise<ISearchComplete> {
	const results: IFileMatch[] = [];
	const done = await new RawSearchService().doFileSearch(query, undefined, p => {
		for (const m of Array.isArray(p) ? p : [p]) {
			if (isSerializedFileMatch(m)) {
				results.push({ resource: URI.file(m.path) });
			}
		}
	});
	return { results, limitHit: done.limitHit, messages: [] };
}

/*
 * CI-289 (ANYAG-1198): anyagent_list_files with a glob finds a file at any depth, and says so when it did not look
 * everywhere. On a real folder.
 */
(isWindows ? suite.skip : suite)('CI-289 find a file by its name', function () {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	this.timeout(60_000);
	let top: string;
	let root: string;
	const DEEP = 'a/b/c/d/e/f/deep.ts';

	setup(() => {
		setCurrentAnyAgentAccount('aaaaaaaaaaaaaaaa');
		top = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'ci289-')));
		root = join(top, 'p');
		const files = [DEEP, 'a/b/near.ts', 'top.ts', 'z.md', '.gitignore', '.ignore', 'made/gen.ts', 'a/.hidden/.dot.ts', 'src/one.ts', 'src/x/two.tsx', 'test/x/three.js', '.env', 'a/b/c/d/.env', 'Vault/plan.ts',
			'node_modules/m/m.ts', 'a/out/o.ts', 'a/b/out', 'sp ace/ü.ts', 'app/i/page.ts', 'app/[id]/page.ts'];
		for (const f of [...files.map(f => join(root, f)), join(top, 'elsewhere/away.ts')]) {
			fs.mkdirSync(dirname(f), { recursive: true });
			fs.writeFileSync(f, 'x\n');
		}
		fs.writeFileSync(join(root, '.gitignore'), 'made/\n');
		fs.writeFileSync(join(root, '.ignore'), 'deep.ts\n');
		fs.symlinkSync(join(top, 'elsewhere'), join(root, 'a/link'));
		fs.symlinkSync(root, join(root, 'a/circle'));
		fs.symlinkSync('top.ts', join(root, 'linked.ts'));
	});
	teardown(() => {
		fs.rmSync(top, { recursive: true, force: true });
		resetCurrentAnyAgentAccountForTests();
	});

	/** `search`: what the search service does; undefined: there is none. */
	async function tool(search?: (query: IFileQuery, token?: CancellationToken) => Promise<ISearchComplete>, disk = true) {
		const files = store.add(new FileService(new NullLogService()));
		store.add(files.registerProvider(Schemas.file, store.add(disk ? new DiskFileSystemProvider(new NullLogService()) : new InMemoryFileSystemProvider())));
		const inst = store.add(new TestInstantiationService());
		inst.stub(IFileService, files);
		inst.stub(ILogService, new NullLogService());
		inst.stub(IStorageService, store.add(new TestStorageService()));
		inst.stub(ISecretStorageService, new TestSecretStorageService());
		inst.stub(IConfigurationService, new TestConfigurationService());
		inst.stub(IPathService, { userHome: (o?: { preferLocal: boolean }) => o?.preferLocal ? URI.file('/home/u') : Promise.resolve(URI.file('/home/u')) } as unknown as IPathService);
		inst.stub(IAnyAgentIdentityService, { identityState: 'resolving', identity: undefined, onDidChangeIdentity: store.add(new Emitter<IAnyAgentIdentityChange>()).event } as unknown as IAnyAgentIdentityService);
		inst.stub(IWorkspaceContextService, { getWorkspace: () => ({ folders: [] }) } as unknown as IWorkspaceContextService);
		inst.stub(IEnvironmentService, { userRoamingDataHome: URI.file('/home/u/appdata/User') } as unknown as IEnvironmentService);
		inst.stub(ILocalGitService, {} as unknown as ILocalGitService);
		if (search) {
			inst.stub(ISearchService, { fileSearch: search } as unknown as ISearchService);
		}
		const permissions = store.add(inst.createInstance(AgentPermissionsService));
		inst.stub(IAgentPermissionsService, permissions);
		const coding = inst.createInstance(CodingToolsService);
		const list = async (args: Record<string, unknown>, token = CancellationToken.None) => {
			const r = await coding.run('anyagent_list_files', args, { allowedFolders: [root], permissions: ['files.read'], who: 'this AI Agent', whereToAdd: 'w' }, token);
			const data = JSON.parse(r.text) as { success: boolean; entries: string[]; not_all?: string; not_deeper?: string; note?: string; skipped_folders?: string };
			assert.ok(data.success, r.text);
			return { ...data, names: data.entries.map(e => e.replace(/ \(\d+ bytes\)$/, '')), leftOut: r.leftOut };
		};
		return { list, permissions, files };
	}

	for (const [title, search] of [['ripgrep', ripgrep], ['no search service', undefined], ['a search that fails', async () => { throw new Error('no'); }]] as const) {
		test(`${title}: a file is found at any depth, hidden and ignored ones too; a given depth is kept`, async () => {
			const { list } = await tool(search);
			const found = await list({ glob: '**/deep.ts' });
			assert.deepStrictEqual([found.entries, found.not_all, found.not_deeper, found.note], [[`${DEEP} (2 bytes)`], undefined, undefined, undefined]);
			// (folders first, then files, by name)
			assert.deepStrictEqual((await list({ glob: '**/*.ts' })).names, ['a/.hidden/.dot.ts', DEEP, 'a/b/near.ts', 'app/[id]/page.ts', 'app/i/page.ts', 'made/gen.ts', 'sp ace/ü.ts', 'src/one.ts', 'Vault/plan.ts', 'linked.ts', 'top.ts']);
			const near = await list({ glob: '**/*.ts', folder: 'a', depth: 2 });
			assert.deepStrictEqual([near.names, near.not_deeper], [['.hidden/.dot.ts', 'b/near.ts'], 'Searched only 2 levels down: a file may be deeper. Leave depth out to search them all.']);
			assert.deepStrictEqual((await list({ glob: '**/*.ts', depth: 1 })).names, ['linked.ts', 'top.ts']);
			assert.deepStrictEqual((await list({ glob: '**/{m,o}.ts' })).names, []);
			assert.deepStrictEqual((await list({ glob: '**/{m,o}.ts', include_skipped: true })).names, ['a/out/o.ts', 'node_modules/m/m.ts']);
			assert.strictEqual((await list({ glob: '**/away.ts' })).note, 'No matching file found. Links to other folders are not followed.');
			const plain = await list({ glob: 'deep.ts' });
			assert.deepStrictEqual([plain.names, plain.note], [[], 'No matching file in the folder itself. To search the folders below too, use the glob "**/deep.ts".']);
		});

		test(`${title}: protected files are left out and noted`, async () => {
			const { list, permissions } = await tool(search);
			const env = await list({ glob: '**/.env' });
			assert.deepStrictEqual([env.names, env.leftOut], [[], ['builtin:env']]);
			assert.strictEqual((await list({ glob: '**/*.md' })).leftOut, undefined);
			await permissions.addEntry(join(root, 'Vault'));
			const plan = await list({ glob: '**/pl*.ts' });
			assert.deepStrictEqual([plan.names, plan.leftOut?.length], [[], 1]);
			assert.strictEqual((await list({ glob: '**/*.md', folder: 'src' })).leftOut, undefined);
		});
	}

	test('a glob means the same for ripgrep as for the walk', async () => {
		const [fast, walk] = [await tool(ripgrep), await tool()];
		let some = 0;
		for (const glob of ['*.ts', '**/*.ts', 'src/**', '**', '*', '*/*', 'src', 'src/', './top.ts', '/top.ts', 'top.ts', 'TOP.ts', '**/x/*', '**/*.{ts,tsx}', '{src,test}/**/*.*', '{**/*.js,**/*.tsx}', '**/[a-n]*.ts', '**/[!a-n]*.ts',
			'**/[id]/page.ts', '**/?.ts', '**/??*.ts', '**/*?.ts', '*/?/*', '**/[ü].ts', '**/[!a-z].ts', 'app/[[]id]/*', 'sp ace/*', '**/ü.ts', '**/.*', 'a/**/deep.ts', '**.ts', '**/out', '[', '**/{a', '**/a}', '!top.ts', '**/*.{js,{ts,tsx}}', 'a\\b', '**/ne*']) {
			const [a, b] = [await fast.list({ glob }), await walk.list({ glob })];
			assert.deepStrictEqual(a.entries, b.entries, glob);
			some += a.entries.length ? 1 : 0;
		}
		assert.ok(some > 15, String(some));
	});

	test('a list without a glob says that it did not go deeper', async () => {
		const { list } = await tool(ripgrep);
		const all = await list({ folder: 'a/b' });
		assert.deepStrictEqual([all.names, all.not_deeper], [['c/', 'c/d/', 'c/d/e/', 'near.ts', 'out'], '1 folder was not opened (depth 3). Use a larger depth, list one of them, or find a file by its name with glob.']);
		assert.strictEqual((await list({ folder: 'a/b', depth: 9 })).not_deeper, undefined);
	});

	test('a search that is not finished says that the file may still exist', async () => {
		let stopped = 0;
		await runWithFakedTimers({ useFakeTimers: true }, async () => {
			const { list, files } = await tool(async (_q, token) => {
				store.add(token!.onCancellationRequested(() => stopped++));
				await timeout(60_000);
				return { results: [], messages: [] };
			}, false);
			await files.writeFile(URI.file(join(root, 'top.ts')), VSBuffer.fromString('x'));
			await files.writeFile(URI.file(join(root, DEEP)), VSBuffer.fromString('x'));
			const r = await list({ glob: '**/*.ts' });
			assert.deepStrictEqual([r.names, r.note], [['top.ts'], undefined]);
			assert.strictEqual(r.not_all, 'The search was stopped after 10 seconds, before it was finished. A file that is not listed here may still exist. Search in a subfolder, or give a depth.');
		});
		assert.strictEqual(stopped, 1);
		const limit = await (await tool(async q => ripgrep({ ...q, maxResults: 1 }))).list({ glob: 'a/**/*.ts' });
		assert.match(limit.not_all!, /^The search was stopped at \d+ files\. A file that is not listed here may still exist\./);
	});

	test('at most 400 files are listed, and how many more there are', async () => {
		fs.mkdirSync(join(root, 'many'));
		for (let i = 0; i < 405; i++) {
			fs.writeFileSync(join(root, 'many', `${1000 + i}.txt`), '');
		}
		const r = await (await tool(ripgrep)).list({ glob: '**/*.txt' });
		assert.deepStrictEqual([r.entries.length, r.entries[0], r.names[399], r.note], [400, 'many/1000.txt (0 bytes)', 'many/1399.txt', '5 more matching files not shown. Use a narrower glob or a subfolder.']);
	});
});
