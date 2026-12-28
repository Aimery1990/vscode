/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Emitter } from '../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IEnvironmentService } from '../../../../../platform/environment/common/environment.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { IGitExecResult, ILocalGitService, IShellExecRequest } from '../../../../../platform/git/common/localGitService.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { folderIndexFile } from '../../../../../platform/projectMap/common/folderIndexPlace.js';
import { buildOverview, buildProjectIndex, findSymbols, IIndexFs, IProjectIndex, statsOf, subtreeText, withoutEntries } from '../../../../../platform/projectMap/common/projectMapIndex.js';
import { ICleanMapRequest, IFindMapsRequest, IFoundMapFile, IProjectMapNodeService, IProjectMapRequest } from '../../../../../platform/projectMap/common/projectMapService.js';
import { IReferenceQuery, resolveReferences } from '../../../../../platform/projectMap/common/projectReferences.js';
import { ISecretStorageService } from '../../../../../platform/secrets/common/secrets.js';
import { TestSecretStorageService } from '../../../../../platform/secrets/test/common/testSecretStorageService.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { IPathService } from '../../../../services/path/common/pathService.js';
import { TestStorageService } from '../../../../test/common/workbenchTestServices.js';
import { IAnyAgentIdentityChange, IAnyAgentIdentityService } from '../../../accountManagement/common/anyagentIdentity.js';
import { markAnyAgentAccountFolderReady, resetCurrentAnyAgentAccountForTests, setCurrentAnyAgentAccount } from '../../../customModules/common/anyagentAccountData.js';
import { AgentPermissionsService, IAgentPermissionsService } from '../../browser/agentPermissionsService.js';
import { ProjectMapProtectionContribution } from '../../browser/codingTools.contribution.js';
import { CodingToolsService } from '../../browser/codingToolsService.js';
import { IProjectMapService, ProjectMapService } from '../../browser/projectMapService.js';
import { ICodingToolContext, withoutMapLines } from '../../common/codingTools.js';

/*
 * CI-250 (ANYAG-1019): the window side: a location protected after the project maps were made is not named by any tool of
 * the AI (map, outline, list, search, read, grep / cat / find), the map files are clean at once, at startup, or before
 * their next use, and nothing keeps the path in clear text. The shared process side works on real files in
 * platform/projectMap/test/node/mapProtection250.test.ts.
 */
suite('CI-250 project maps and the protection list (window)', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const SECRET = /Vault250|hiddenThing250|Nested250/;
	teardown(() => resetCurrentAnyAgentAccountForTests());

	class Log extends NullLogService {
		readonly lines: string[] = [];
		override info(m: string): void { this.lines.push(m); }
		override warn(m: string): void { this.lines.push(m); }
	}

	/** The shared process of the tests: the same indexer and filter over the files of the test. */
	class MapNode implements IProjectMapNodeService {
		declare readonly _serviceBrand: undefined;
		private readonly checked = new Map<string, string>();
		stuck = false;
		constructor(private readonly files: IFileService) { }
		async text(file: string): Promise<string | undefined> { try { return (await this.files.readFile(URI.file(file))).value.toString(); } catch { return undefined; } }
		async write(file: string, text: string): Promise<void> { await this.files.writeFile(URI.file(file), VSBuffer.fromString(text)); }
		private indexFs(): IIndexFs {
			return {
				sep: '/',
				readdir: async dir => ((await this.files.resolve(URI.file(dir))).children ?? []).map(c => ({ name: c.name, kind: c.isDirectory ? 'dir' as const : 'file' as const })),
				stat: async path => { try { const s = await this.files.resolve(URI.file(path), { resolveMetadata: true }); return { size: s.size, mtime: 1 }; } catch { return undefined; } },
				read: async path => { try { return (await this.files.readFile(URI.file(path))).value.buffer; } catch { return undefined; } }
			};
		}
		private leftOut(r: { leaveOut?: readonly string[] }) { return (rel: string) => (r.leaveOut ?? []).some(h => rel.toLowerCase() === h.toLowerCase() || rel.toLowerCase().startsWith(`${h.toLowerCase()}/`)); }
		private async get(r: IProjectMapRequest): Promise<IProjectIndex> {
			const { index } = await buildProjectIndex(this.indexFs(), r.folder, { isSecret: () => false, isLeftOut: this.leftOut(r), now: 777 });
			if (r.mapFile) {
				await this.write(r.mapFile, JSON.stringify({ folder: r.folder, index }));
			}
			return index;
		}
		async findMaps(r: IFindMapsRequest) {
			const found: IFoundMapFile[] = [];
			const walk = async (dir: URI): Promise<void> => {
				for (const c of (await this.files.resolve(dir)).children ?? []) {
					if (c.isDirectory) {
						await walk(c.resource);
					} else if (/\/(?:code_index|code_map_[^/]*)\.json$/.test(c.resource.path)) {
						const file = c.resource.path;
						const text = (await this.text(file))!;
						found.push({ file, folders: [JSON.parse(text).folder], clean: this.checked.get(file) === r.protection.sig + text });
					}
				}
			};
			for (const root of r.roots) {
				await walk(URI.file(root)).catch(() => undefined);
			}
			return { files: found, incomplete: false };
		}
		async cleanMap(r: ICleanMapRequest) {
			if (this.stuck) {
				return false;
			}
			const data = JSON.parse((await this.text(r.file))!);
			const text = JSON.stringify({ ...data, index: withoutEntries(data.index, this.leftOut(r)) ?? data.index });
			await this.write(r.file, text);
			this.checked.set(r.file, r.protection.sig + text);
			return true;
		}
		async refresh(r: IProjectMapRequest) { return statsOf(await this.get(r), 0, 0, r.mapFile); }
		async stats() { return undefined; }
		async overview(r: IProjectMapRequest, budget: number) { const i = await this.get(r); return { text: buildOverview(i, budget), stats: statsOf(i) }; }
		async subtree(r: IProjectMapRequest, q: Parameters<IProjectMapNodeService['subtree']>[1]) { return subtreeText(await this.get(r), q); }
		async findSymbol(r: IProjectMapRequest, q: { name: string; kind?: string }) { const f = findSymbols(await this.get(r), q.name, q.kind); return { hits: f.hits, total: f.total }; }
		async summary() { return ''; }
		async checkReferences(r: IProjectMapRequest, q: IReferenceQuery) { return resolveReferences(await this.get(r), q); }
		async folderPlace(r: { folder: string }) { return { mapFile: folderIndexFile(r.folder), inFolder: true }; }
		async place(): Promise<never> { throw new Error('not used'); }
	}

	async function create(s: Pick<DisposableStore, 'add'>, o: { codingFolders?: string[] } = {}) {
		setCurrentAnyAgentAccount('aaaaaaaaaaaaaaaa');
		const log = new Log();
		const files = s.add(new FileService(log));
		s.add(files.registerProvider(Schemas.file, s.add(new InMemoryFileSystemProvider())));
		const node = new MapNode(files);
		for (const r of ['/repo', '/other']) {
			await node.write(`${r}/src/open.ts`, 'export function openThing(): void { }\n');
			await node.write(`${r}/Vault250/hidden.ts`, 'export function hiddenThing250(): void { }\n');
		}
		/** What the commands of these tests print: every file with its text (the index in one line), like cat and grep -rn. */
		const shell = async (cwd: string, script: string): Promise<string> => {
			const lines: string[] = [];
			const walk = async (dir: URI): Promise<void> => {
				for (const c of (await files.resolve(dir)).children ?? []) {
					if (c.isDirectory) {
						await walk(c.resource);
					} else {
						lines.push(`.${c.resource.path.slice(cwd.length)}:1:${(await node.text(c.resource.path))!.trimEnd()}`);
					}
				}
			};
			if (/^(?:cat|find|grep -o)/.test(script)) {
				return `${await node.text(folderIndexFile(cwd.replace(/\/\.anyagent\/index$/, '')))}\n`;
			}
			await walk(URI.file(cwd));
			return `${lines.join('\n')}\n`;
		};
		const storage = s.add(new TestStorageService());
		const inst = s.add(new TestInstantiationService());
		inst.stub(IFileService, files);
		inst.stub(ILogService, log);
		inst.stub(IStorageService, storage);
		inst.stub(ISecretStorageService, new TestSecretStorageService());
		inst.stub(IConfigurationService, new TestConfigurationService({ anyagent: { agentCentral: { codingFolders: o.codingFolders ?? [] } } }));
		inst.stub(IPathService, { userHome: (x?: { preferLocal: boolean }) => x?.preferLocal ? URI.file('/home/u') : Promise.resolve(URI.file('/home/u')) } as unknown as IPathService);
		inst.stub(IAnyAgentIdentityService, { identityState: 'resolving', identity: undefined, onDidChangeIdentity: s.add(new Emitter<IAnyAgentIdentityChange>()).event } as unknown as IAnyAgentIdentityService);
		inst.stub(IWorkspaceContextService, { getWorkspace: () => ({ folders: [] }) } as unknown as IWorkspaceContextService);
		inst.stub(IEnvironmentService, { userRoamingDataHome: URI.file('/home/u/appdata/User') } as unknown as IEnvironmentService);
		inst.stub(IProjectMapNodeService, node);
		inst.stub(ILocalGitService, {
			execShell: async (_id: string, req: IShellExecRequest): Promise<IGitExecResult> => ({ exitCode: 0, stdout: await shell(req.cwd!, req.script), stderr: '', durationMs: 1, timedOut: false }),
			cancel: async () => { }
		} as unknown as ILocalGitService);
		const perms = s.add(inst.createInstance(AgentPermissionsService));
		inst.stub(IAgentPermissionsService, perms);
		const maps = inst.createInstance(ProjectMapService);
		inst.stub(IProjectMapService, maps);
		const coding = inst.createInstance(CodingToolsService);
		const index = async (folder = '/repo') => (await node.text(folderIndexFile(folder)))!;
		return { inst, log, storage, perms, maps, coding, node, index };
	}

	const ctx = (folders = ['/repo']): ICodingToolContext => ({ allowedFolders: folders, permissions: ['files.read', 'files.change', 'commands.run'], commandsConsent: true, who: 'this AI Agent', whereToAdd: 'w' });
	const until = async (what: string, fn: () => Promise<boolean>) => { for (let i = 0; i < 200; i++) { if (await fn()) { return; } await new Promise(r => setTimeout(r, 10)); } assert.fail(what); };

	test('protected after the map was made: no tool names it, removing the protection brings it back', async function () {
		this.timeout(60000);
		const { coding, perms, storage, log, node, index } = await create(store);
		const run = async (tool: string, args: Record<string, unknown>) => (await coding.run(tool, args, ctx(), CancellationToken.None)).text;
		const cmd = (command: string) => run('anyagent_run_command', { command });
		await coding.projectOverview(ctx());
		assert.ok(SECRET.test(await index()));
		const stale = await index();
		assert.ok(SECRET.test(await cmd('cat .anyagent/index/code_index.json')), 'before: the index names it');
		assert.strictEqual(await perms.addEntry('/repo/Vault250'), '');
		const calls: [string, Record<string, unknown>][] = [
			['anyagent_run_command', { command: 'cat .anyagent/index/code_index.json' }],
			['anyagent_run_command', { command: 'grep -rn Thing .' }],
			['anyagent_run_command', { command: 'grep -o "Thing.*" .anyagent/index/code_index.json' }],
			['anyagent_run_command', { command: 'cat *.json', cwd: '/repo/.anyagent/index' }],
			['anyagent_run_command', { command: 'find . -name "code_index*" -exec cat {} +' }],
			['anyagent_read_file', { path: '.anyagent/index/code_index.json' }],
			['anyagent_search_files', { query: 'Thing' }],
			['anyagent_list_files', { folder: '.' }],
			['anyagent_project_map', {}],
			['anyagent_find_symbol', { name: 'hiddenThing250' }],
			['anyagent_file_outline', { path: '.anyagent/index/code_index.json' }]
		];
		for (const [tool, args] of calls) {
			// the stale file is put back before each call: the call itself has to clean it
			await node.write(folderIndexFile('/repo'), stale);
			const text = tool === 'anyagent_find_symbol' ? (await run(tool, args)).replace(/No symbol named "[^"]*"|"No symbol named[^\n]*/g, '') : await run(tool, args);
			assert.ok(!SECRET.test(text), `${tool} ${JSON.stringify(args)}: ${text.match(/.{0,80}(Vault250|hiddenThing250).{0,40}/)?.[0]}`);
			assert.ok(!SECRET.test(await index()), `${tool}: the file is clean after it`);
		}
		assert.ok(/openThing/.test(await cmd('grep -rn Thing .')), 'the rest is still found');
		assert.ok(!SECRET.test(await coding.projectOverview(ctx())));
		// nothing keeps the path in clear text
		const kept = [0, 1, -1].flatMap(sc => storage.keys(sc as never, 1).concat(storage.keys(sc as never, 0)).map(k => storage.get(k, sc as never))).join('\n');
		assert.ok(!SECRET.test(kept) && !SECRET.test(log.lines.join('\n')), log.lines.join('\n'));
		await perms.removeEntry(perms.entries()[0].id);
		assert.ok(/hiddenThing250/.test(await run('anyagent_find_symbol', { name: 'hiddenThing250' })));
		await until('the index holds it again', async () => SECRET.test(await index()));
	});

	test('at once for the folders AnyAgent knows; other maps before their next use; a sub-folder\'s and an older map too', async function () {
		this.timeout(60000);
		const { inst, coding, perms, maps, node, index } = await create(store, { codingFolders: ['/repo'] });
		const other = '/other';
		const sub = '/repo/pkg';
		await node.write('/repo/pkg/Nested250/x.ts', 'export function nested(): void { }\n');
		for (const f of ['/repo', other, sub]) {
			// built by another window: this one never used them
			await node.refresh({ folder: f, mapFile: folderIndexFile(f), secretFile: '', secretFolder: '' });
		}
		const old = '/repo/.agents/cache/code_map_other.json';
		await node.write(old, await index(other));
		store.add(inst.createInstance(ProjectMapProtectionContribution));
		await maps.checkKnownMaps();
		assert.ok(SECRET.test(await index()), 'nothing protected yet');
		// a change that is not about the locations (a grant) does not stop the later checks
		await perms.addProjectGrant('/repo', 'change');
		await perms.addEntry('/repo/Vault250');
		await perms.addEntry('/repo/pkg/Nested250');
		await perms.addEntry('/other/Vault250');
		await until('the known maps are clean', async () => ![await index(), await index(sub), await node.text(old)].some(t => SECRET.test(t!)));
		assert.ok(SECRET.test(await index(other)), 'a folder AnyAgent does not know now');
		const r = await coding.run('anyagent_run_command', { command: 'cat .anyagent/index/code_index.json' }, ctx([other]), CancellationToken.None);
		assert.ok(!r.isError && /openThing/.test(r.text) && !SECRET.test(r.text), r.text);
		assert.ok(!SECRET.test(await index(other)));
	});

	test('at startup: maps made earlier are checked against the list', async function () {
		this.timeout(60000);
		const { inst, perms, node, index } = await create(store, { codingFolders: ['/repo'] });
		await perms.addEntry('/repo/Vault250');
		await node.refresh({ folder: '/repo', mapFile: folderIndexFile('/repo'), secretFile: '', secretFolder: '' });
		assert.ok(SECRET.test(await index()));
		store.add(inst.createInstance(ProjectMapProtectionContribution));
		markAnyAgentAccountFolderReady();
		await until('clean after the start', async () => !SECRET.test(await index()));
	});

	test('a map that cannot be cleaned is left out of every result', async function () {
		this.timeout(60000);
		const { coding, perms, node, index } = await create(store);
		node.stuck = true;
		await coding.projectOverview(ctx());
		const stale = await index();
		await perms.addEntry('/repo/Vault250');
		for (const args of [{ command: 'cat .anyagent/index/code_index.json' }, { command: 'cat *.json', cwd: '/repo/.anyagent/index' }, { command: 'grep -rn Thing .' }]) {
			await node.write(folderIndexFile('/repo'), stale);
			const r = await coding.run('anyagent_run_command', args, ctx(), CancellationToken.None);
			assert.ok(!SECRET.test(r.text), r.text);
		}
		await node.write(folderIndexFile('/repo'), stale);
		const s = await coding.run('anyagent_search_files', { query: 'Thing' }, ctx(), CancellationToken.None);
		assert.ok(/openThing/.test(s.text) && !SECRET.test(s.text), s.text);
		const f = await coding.run('anyagent_read_file', { path: '.anyagent/index/code_index.json' }, ctx(), CancellationToken.None);
		assert.ok(f.isError && !SECRET.test(f.text));
	});

	test('the lines of a map file are taken out of a result', () => {
		const t = JSON.stringify({ stdout: './a.ts:1: x\n./.anyagent/index/code_index.json:1:{"p":"V"}\n.agents/cache/code_map_a.json:1:V', matches: ['a.ts:1: code_index.json', '.anyagent/index/code_index.json:1: V'] });
		assert.deepStrictEqual(JSON.parse(withoutMapLines(t)), { stdout: './a.ts:1: x', matches: ['a.ts:1: code_index.json'] });
	});
});
