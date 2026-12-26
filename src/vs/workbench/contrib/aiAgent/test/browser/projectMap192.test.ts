/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../../base/common/async.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { runWithFakedTimers } from '../../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IEnvironmentService } from '../../../../../platform/environment/common/environment.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { IFileService, IResolveMetadataFileOptions } from '../../../../../platform/files/common/files.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { buildOverview, buildProjectIndex, findSymbols, IIndexFs, IProjectIndex, statsOf, subtreeText } from '../../../../../platform/projectMap/common/projectMapIndex.js';
import { IProjectMapNodeService, IProjectMapRequest, IProjectOverviewAnswer, IProjectPlaceRequest } from '../../../../../platform/projectMap/common/projectMapService.js';
import { IReferenceAnswer, IReferenceQuery, resolveReferences } from '../../../../../platform/projectMap/common/projectReferences.js';
import { excludeIndexFromGit, folderIndexFile, gitExcludeLine, IFolderIndexPlace } from '../../../../../platform/projectMap/common/folderIndexPlace.js';
import { codeMapFileName, codeMapFileStart, folderOfCodeMap, placeCodeMap } from '../../../../../platform/projectMap/common/workspaceCodeMaps.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IPathService } from '../../../../services/path/common/pathService.js';
import { IWorkspacesExplorerService } from '../../../workspacesExplorer/common/workspacesExplorer.js';
import { TestStorageService } from '../../../../test/common/workbenchTestServices.js';
import { AGENT_CENTRAL_TOOL_IDS } from '../../../centeredChat/common/agentCentralTools.js';
import { resetCurrentAnyAgentAccountForTests, setCurrentAnyAgentAccount } from '../../../customModules/common/anyagentAccountData.js';
import { buildAiAgentSystemPrompt } from '../../browser/aiAgentCardRunner.js';
import { CodingToolsService } from '../../browser/codingToolsService.js';
import { AgentPermissionsService, IAgentPermissionsService } from '../../browser/agentPermissionsService.js';
import { ISecretStorageService } from '../../../../../platform/secrets/common/secrets.js';
import { TestSecretStorageService } from '../../../../../platform/secrets/test/common/testSecretStorageService.js';
import { IAnyAgentIdentityService } from '../../../accountManagement/common/anyagentIdentity.js';
import { Event } from '../../../../../base/common/event.js';
import { fileServiceProjectFs, IProjectMapService, ProjectMapService } from '../../browser/projectMapService.js';
import { IAgentMemoryService, MemoryFolderStore } from '../../../centeredChat/common/agentMemory.js';
import { fileServiceMemoryAccess } from '../../../centeredChat/browser/agentMemoryService.js';
import { AGENT_TOOLS, agentToolEntry, toolAllowedBy } from '../../common/agentToolRegistry.js';
import { effectiveAiAgentConfig, pickAiAgentConfig } from '../../common/aiAgentConfig.js';
import { allowedToolIds } from '../../common/aiAgentToolGroups.js';
import { codingGuidance, ICodingToolContext, SECRET_PATH_PATTERNS } from '../../common/codingTools.js';
import { EXPLORE_OPTIONAL_TOOLS, exploreSystemPrompt, exploreToolSubset } from '../../common/exploreTool.js';
import {
	agoWords, FILE_OUTLINE_TOOL, FIND_SYMBOL_TOOL, migrateCi198Projects, overviewBudgetPerFolder, OVERVIEW_TOTAL_CHARS, PROJECT_MAP_TOOL, PROJECT_MAP_TOOL_IDS, projectMapGuidance, projectMapStatusLine,
	projectNoteMemoryName, projectNoteWrite, projectPlaceLine, SAVE_PROJECT_NOTE_TOOL
} from '../../common/projectMapTools.js';
import { mergeReferenceAnswers } from '../../common/referenceCheck.js';
import { instructionFilesBlock, INSTRUCTION_FILES_HEADING, readInstructionFiles } from '../../common/instructionFiles.js';

/*
 * CI-192: the project map as the AI Agent card and Agent Central use it: one tool list (parity), the permission each
 * tool needs, the overview in the system prompt (with the project notes), the four tools with the folder guard, a large
 * file read with its outline, reading by symbol, and the notes file.
 */
suite('CI-192 project map tools and notes', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('one tool list: the map tools are on both sides; notes need Change memory and Read files', () => {
		for (const id of PROJECT_MAP_TOOL_IDS) {
			assert.ok(AGENT_TOOLS.some(t => t.id === id), `${id} is in the tool list`);
			assert.ok(AGENT_CENTRAL_TOOL_IDS.includes(id), `${id} is an Agent Central tool`);
			assert.ok(id.startsWith('anyagent_'));
		}
		const read = allowedToolIds(['files.read']);
		assert.ok(read.has(PROJECT_MAP_TOOL) && read.has(FIND_SYMBOL_TOOL) && read.has(FILE_OUTLINE_TOOL));
		assert.ok(!read.has(SAVE_PROJECT_NOTE_TOOL), 'Read files alone does not write notes');
		assert.ok(!allowedToolIds(['memory.change']).has(SAVE_PROJECT_NOTE_TOOL), 'Change memory alone has no folder to write notes about');
		assert.ok(allowedToolIds(['files.read', 'memory.change']).has(SAVE_PROJECT_NOTE_TOOL));
		const entry = agentToolEntry(SAVE_PROJECT_NOTE_TOOL)!;
		assert.ok(!toolAllowedBy(entry, ['memory.change']) && toolAllowedBy(entry, ['memory.change', 'files.read']));
		assert.ok(!allowedToolIds(['tickets.read', 'commands.run']).has(PROJECT_MAP_TOOL));
	});

	test('anyagent_explore (CI-193): its helper gets the read-only map tools of its caller, never the note tool', () => {
		assert.deepStrictEqual([...EXPLORE_OPTIONAL_TOOLS], [PROJECT_MAP_TOOL, FIND_SYMBOL_TOOL, FILE_OUTLINE_TOOL], 'the names the helper looks up are the names of the map tools');
		const reader = exploreToolSubset([...allowedToolIds(['files.read', 'memory.change'])]);
		assert.deepStrictEqual(reader, ['anyagent_list_files', 'anyagent_read_file', 'anyagent_search_files', PROJECT_MAP_TOOL, FIND_SYMBOL_TOOL, FILE_OUTLINE_TOOL]);
		assert.ok(!reader.includes(SAVE_PROJECT_NOTE_TOOL), 'the helper only reads');
		assert.deepStrictEqual(exploreToolSubset(['anyagent_read_file']), ['anyagent_read_file'], 'a caller without the map tools: the helper has none either');
		const withMap = exploreSystemPrompt(['/p'], reader);
		assert.match(withMap, /Start from the project map: anyagent_find_symbol \(where something is defined\), anyagent_file_outline/);
		assert.match(withMap, /Your tools: anyagent_list_files, anyagent_read_file, anyagent_search_files, anyagent_project_map, anyagent_find_symbol, anyagent_file_outline\./);
		assert.ok(!exploreSystemPrompt(['/p'], ['anyagent_read_file']).includes('project map'));
	});

	test('guidance: start from the overview, symbols before text search, whole functions; notes only with Change memory', () => {
		const g = codingGuidance({ allowedFolders: ['/p'], permissions: ['files.read'] });
		assert.match(g, /PROJECT MAP: AnyAgent has already mapped these folders/);
		assert.match(g, /first use anyagent_find_symbol/);
		assert.match(g, /Read a whole function, class or file in one call/);
		assert.ok(!g.includes(SAVE_PROJECT_NOTE_TOOL));
		assert.ok(codingGuidance({ allowedFolders: ['/p'], permissions: ['files.read', 'memory.change'] }).includes(`when you are told to wrap up, save what you learned about how the project works that a later run would need with ${SAVE_PROJECT_NOTE_TOOL}`));
		assert.ok(!codingGuidance({ allowedFolders: ['/p'], permissions: ['commands.run'] }).includes('PROJECT MAP'), 'no map without Read files');
		assert.ok(projectMapGuidance(['files.read']).length < 700, 'the guidance stays short');
	});

	test('the system prompt of a card carries the overview after the file guidance', () => {
		const config = effectiveAiAgentConfig(pickAiAgentConfig({ agentGoal: 'x', agentTools: ['files.read'] }), {});
		const prompt = buildAiAgentSystemPrompt({ config, cardLabel: 'Agent', instructions: '' }, ['anyagent_read_file', PROJECT_MAP_TOOL], ['/p'], '=== PROJECT OVERVIEW ===\nPROJECT OVERVIEW: /p');
		assert.ok(prompt.indexOf('FILES AND COMMANDS') < prompt.indexOf('=== PROJECT OVERVIEW ==='));
		// CI-218: the tools are named (their short lines are the tools' own descriptions)
		assert.ok(prompt.includes(`Tools you may use (no others): anyagent_read_file, ${PROJECT_MAP_TOOL}.`));
		const without = buildAiAgentSystemPrompt({ config, cardLabel: 'Agent', instructions: '' }, ['anyagent_read_file'], ['/p']);
		assert.ok(!without.includes('=== PROJECT OVERVIEW ==='));
	});

	test('CI-199 a project note is a Workspace memory: name from the folder and title, the folder in its text', () => {
		assert.strictEqual(projectNoteMemoryName('shop', 'Build and test'), 'code-shop-build-and-test');
		const w = projectNoteWrite({ title: '  Build  ', text: 'Run npm test.' }, '/repo/shop', 'shop', 'this AI Agent');
		assert.ok(w.ok);
		assert.deepStrictEqual(w.ok && w.request, { action: 'add', name: 'code-shop-build', description: 'Build', type: 'project', body: 'Code folder: /repo/shop\n\nRun npm test.', source: 'this AI Agent', trustedParts: ['/repo/shop'] });
		const replace = projectNoteWrite({ name: 'code-shop-build', text: 'Run npm run test:all.' }, '/repo/shop', 'shop', 's');
		assert.ok(replace.ok && replace.request.action === 'update' && replace.request.name === 'code-shop-build');
		const del = projectNoteWrite({ name: 'code-shop-build', delete: true }, '/repo/shop', 'shop', 's');
		assert.deepStrictEqual(del.ok && del.request, { action: 'delete', name: 'code-shop-build' });
		assert.match((projectNoteWrite({ title: 'x' }, '/p', 'p', 's') as { error: string }).error, /needs a "title" and a "text"/);
		assert.match((projectNoteWrite({ title: 'x', text: 'y'.repeat(2001) }, '/p', 'p', 's') as { error: string }).error, /too long/);
		assert.match((projectNoteWrite({ delete: true }, '/p', 'p', 's') as { error: string }).error, /give the name of its memory/);
		assert.strictEqual(overviewBudgetPerFolder(1), OVERVIEW_TOTAL_CHARS);
		assert.strictEqual(overviewBudgetPerFolder(4) * 4, OVERVIEW_TOTAL_CHARS);
		assert.strictEqual(overviewBudgetPerFolder(30), overviewBudgetPerFolder(8), 'more than 8 folders: 8 get an overview');
	});

	test('the settings line and the folder of a map', () => {
		const now = 1000000000;
		assert.strictEqual(projectMapStatusLine({ files: 17604, outlined: 9812, builtAt: now - 120000 }, now), 'Index: 17,604 files, 9,812 with outlines, updated 2 min ago');
		assert.strictEqual(projectMapStatusLine(undefined, now), 'Index: not made yet');
		assert.deepStrictEqual([agoWords(now - 5000, now), agoWords(now - 3600000, now), agoWords(now - 3 * 3600000, now), agoWords(now - 72 * 3600000, now)], ['just now', '1 hour ago', '3 hours ago', '3 days ago']);
		// UI-181: the index is the folder's own; the line says where it is saved, nothing when it is not on disk
		assert.strictEqual(projectPlaceLine({ mapFile: '/shop/.anyagent/index/code_index.json', inFolder: true, savedIn: '/shop/.anyagent' }), 'Saved in /shop/.anyagent');
		assert.strictEqual(projectPlaceLine({ problem: 'The project map is only available in the AnyAgent desktop app.' }), '');
	});

	// ---------------------------------------------------------------------------------------------------------------
	// the service with files in memory
	// ---------------------------------------------------------------------------------------------------------------

	/** The shared-process service of the tests: the same indexer over the file service of the test. */
	class TestNodeService implements IProjectMapNodeService {
		async findMaps() { return { files: [], incomplete: false }; }
		async cleanMap() { return true; }
		declare readonly _serviceBrand: undefined;
		readonly held = new Map<string, IProjectIndex>();
		builds = 0;
		requests: IProjectMapRequest[] = [];
		constructor(private readonly files: IFileService) { }
		private fs(): IIndexFs {
			return {
				sep: '/',
				readdir: async dir => ((await this.files.resolve(URI.file(dir))).children ?? []).map(c => ({ name: c.name, kind: c.isDirectory ? 'dir' as const : 'file' as const })),
				stat: async path => { try { const s = await this.files.resolve(URI.file(path), { resolveMetadata: true }); return { size: s.size, mtime: 1 }; } catch { return undefined; } },
				read: async path => { try { return (await this.files.readFile(URI.file(path))).value.buffer; } catch { return undefined; } }
			};
		}
		private async get(request: IProjectMapRequest, force = false): Promise<IProjectIndex> {
			this.requests.push(request);
			const file = new RegExp(request.secretFile, 'i');
			const folder = new RegExp(request.secretFolder, 'i');
			const isSecret = (rel: string) => { const segs = rel.split('/'); return file.test(segs[segs.length - 1]) || segs.some(s => folder.test(s)); };
			this.builds++;
			const { index } = await buildProjectIndex(this.fs(), request.folder, { previous: force ? undefined : this.held.get(request.folder), isSecret, now: 777 });
			this.held.set(request.folder, index);
			// CI-217: like the shared-process service, the answers leave out what the request hides
			return request.hideSecret ? { ...index, files: index.files.filter(f => f.f !== 's') } : index;
		}
		async refresh(request: IProjectMapRequest, options?: { force?: boolean }) { return statsOf(await this.get(request, options?.force), 0, 0, request.mapFile); }
		async stats(request: IProjectMapRequest) { const i = this.held.get(request.folder); return i ? statsOf(i, 0, 0, request.mapFile) : undefined; }
		async overview(request: IProjectMapRequest, budgetChars: number, _waitMs?: number): Promise<IProjectOverviewAnswer> { const i = await this.get(request); return { text: buildOverview(i, budgetChars), stats: statsOf(i) }; }
		async subtree(request: IProjectMapRequest, query: Parameters<IProjectMapNodeService['subtree']>[1]): ReturnType<IProjectMapNodeService['subtree']> { return subtreeText(await this.get(request), query); }
		async findSymbol(request: IProjectMapRequest, query: { name: string; kind?: string; references?: boolean }): ReturnType<IProjectMapNodeService['findSymbol']> {
			const r = findSymbols(await this.get(request), query.name, query.kind);
			return { hits: r.hits.map(h => ({ ...h, text: `line ${h.line}` })), total: r.total, ...(query.references ? { references: ['src/use.ts:3: uses it'] } : {}) };
		}
		async summary(request: IProjectMapRequest) { return `# Project map of ${request.folder}`; }
		// CI-201: the map part of the reference check (no text search here)
		async checkReferences(request: IProjectMapRequest, query: IReferenceQuery, _waitMs?: number): Promise<IReferenceAnswer> { return resolveReferences(await this.get(request), query); }
		// UI-181: the same placement code as the shared process (the folder's own hidden folder, Git exclude)
		async folderPlace(request: { folder: string }): Promise<IFolderIndexPlace> {
			const gitExcluded = await excludeIndexFromGit(fileServiceProjectFs(this.files), request.folder);
			return { mapFile: folderIndexFile(request.folder), inFolder: true, ...(gitExcluded ? { gitExcluded } : {}) };
		}
		// CI-199: the same placement code as the shared process, over the files of the test
		async place(request: IProjectPlaceRequest) {
			return placeCodeMap(fileServiceProjectFs(this.files), request.workspace, request.folder, new Date());
		}
	}

	const BIG = Array.from({ length: 300 }, (_, i) => `export function helper${i}(items: number[]): number {\n\tlet total = 0;\n\tfor (const n of items) {\n\t\ttotal += n * ${i};\n\t}\n\treturn total;\n}\n`).join('\n');

	async function setup(signedIn = true) {
		const files = store.add(new FileService(new NullLogService()));
		store.add(files.registerProvider(Schemas.file, store.add(new InMemoryFileSystemProvider())));
		const write = (path: string, text: string) => files.writeFile(URI.file(path), VSBuffer.fromString(text));
		await write('/p/README.md', '# Shop\n\nA small web shop.\n');
		await write('/p/package.json', JSON.stringify({ name: 'shop', scripts: { test: 'mocha' } }));
		await write('/p/.env', 'TOKEN=abcdef123456\n');
		await write('/p/src/cart.ts', 'export class Cart {\n\tadd(item: string): void {\n\t\tthis.items.push(item);\n\t}\n\tprivate items: string[] = [];\n}\n\nexport function total(c: Cart): number {\n\treturn 0;\n}\n');
		await write('/p/src/big.ts', BIG);
		await write('/p/src/notes.txt', 'plain text\n');
		await write('/other/x.ts', 'export function outside() { }\n');
		// CI-198: the AnyAgent workspace the runs belong to
		await write('/ws/.agents/sequences.json', '{}');
		if (signedIn) {
			setCurrentAnyAgentAccount('aaaaaaaaaaaaaaaa');
		} else {
			setCurrentAnyAgentAccount(undefined);
		}
		const node = new TestNodeService(files);
		const opened: string[] = [];
		const inst = store.add(new TestInstantiationService());
		inst.stub(IFileService, files);
		inst.stub(ILogService, new NullLogService());
		inst.stub(IStorageService, store.add(new TestStorageService()));
		inst.stub(IProjectMapNodeService, node);
		inst.stub(IPathService, { userHome: async () => URI.file('/home/u') } as unknown as IPathService);
		inst.stub(IEditorService, { openEditor: async (input: { resource: URI }) => { opened.push(input.resource.toString()); return undefined; } } as unknown as IEditorService);
		let memoryOn = true;
		inst.stub(IAgentMemoryService, { isEnabled: () => memoryOn, notifyChanged: () => { } } as unknown as IAgentMemoryService);
		inst.stub(IConfigurationService, new TestConfigurationService());
		inst.stub(IWorkspaceContextService, { getWorkspace: () => ({ folders: [] }) } as unknown as IWorkspaceContextService);
		inst.stub(IEnvironmentService, { userRoamingDataHome: URI.file('/home/u/appdata/User') } as unknown as IEnvironmentService);
		inst.stub(IWorkspacesExplorerService, { getWorkspaces: async () => [{ uri: URI.file('/ws') }] } as unknown as IWorkspacesExplorerService);
		const map = inst.createInstance(ProjectMapService);
		inst.stub(IProjectMapService, map);
		// CI-216: the access rules of the device (nothing protected here)
		inst.stub(ISecretStorageService, new TestSecretStorageService());
		inst.stub(IAnyAgentIdentityService, { identityState: 'signedIn', identity: undefined, onDidChangeIdentity: Event.None } as unknown as IAnyAgentIdentityService);
		inst.stub(IAgentPermissionsService, store.add(inst.createInstance(AgentPermissionsService)));
		const coding = inst.createInstance(CodingToolsService);
		const ctx: ICodingToolContext = { allowedFolders: ['/p'], protectedFolders: ['/home/u/.anyagent/accounts'], permissions: ['files.read', 'memory.change'], who: 'this AI Agent', whereToAdd: 'the card\'s settings > "Folders the agent may use"', workspaceFolder: '/ws' };
		const run = async (tool: string, args: Record<string, unknown>, c: ICodingToolContext = ctx): Promise<Record<string, unknown>> => {
			const r = await coding.run(tool, args, c, CancellationToken.None);
			return { ...JSON.parse(r.text) as Record<string, unknown>, isError: r.isError };
		};
		const memory = new MemoryFolderStore('workspace', URI.file('/ws/.agents/memory'), fileServiceMemoryAccess(files));
		return { files, node, map, coding, ctx, run, opened, write, memory, setMemoryOn: (on: boolean) => { memoryOn = on; } };
	}

	teardown(() => resetCurrentAnyAgentAccountForTests());

	test('overview of a run: the folder, its notes; nothing without Read files; the same bytes twice', async () => {
		const t = await setup();
		assert.strictEqual(await t.map.overview({ allowedFolders: ['/p'], permissions: ['commands.run'] }), '');
		assert.strictEqual(await t.map.overview({ allowedFolders: [], permissions: ['files.read'] }), '');
		const first = await t.coding.projectOverview(t.ctx);
		assert.match(first, /^=== PROJECT OVERVIEW \(made by AnyAgent from the files of your folders; you do not need to find this out again\) ===\nPROJECT OVERVIEW: \/p\nSize: 5 files/);
		assert.match(first, /About: Shop A small web shop\./);
		assert.match(first, /- npm run test {2}\(mocha\)/);
		assert.ok(!first.includes('abcdef123456'), 'no secret file content');
		assert.ok(first.length <= OVERVIEW_TOTAL_CHARS + 200);
		assert.strictEqual(await t.coding.projectOverview(t.ctx), first);
		// UI-181: the index is one file in the folder's own hidden folder; the secret rules of the file tools go with the request
		const request = t.node.requests[0];
		assert.strictEqual(request.mapFile, '/p/.anyagent/index/code_index.json');
		assert.deepStrictEqual([request.secretFile, request.secretFolder], [SECRET_PATH_PATTERNS.file, SECRET_PATH_PATTERNS.folder]);
		// CI-199: a fact saved now is a Workspace memory (the memory list gives it to the AI), not a second copy in the overview
		const saved = await t.run(SAVE_PROJECT_NOTE_TOOL, { title: 'Cart', text: 'Cart lives in src/cart.ts; total() is not implemented yet.' });
		assert.deepStrictEqual([saved.success, saved.action, saved.memory, saved.type, saved.file], [true, 'added', 'code-p-cart', 'project', '/ws/.agents/memory/code-p-cart.md']);
		const second = await t.coding.projectOverview(t.ctx);
		assert.strictEqual(second, first, 'the overview stays the same bytes');
		assert.match(second, /Facts earlier runs learned about this code are Workspace memories of type "project"/);
		// two folders share the budget
		const two = await t.map.overview({ allowedFolders: ['/p', '/other'], permissions: ['files.read'] });
		assert.ok(two.includes('PROJECT OVERVIEW: /p') && two.includes('PROJECT OVERVIEW: /other'));
	});

	test('anyagent_project_map, anyagent_find_symbol, anyagent_file_outline', async () => {
		const t = await setup();
		const map = await t.run(PROJECT_MAP_TOOL, {});
		assert.deepStrictEqual([map.success, map.folder, map.path, map.files, map.with_symbols], [true, '/p', '.', 5, true], 'CI-217: .env left out');
		assert.match(String(map.map), /src\/ \(3 files: TypeScript\)\n {2}src\/big\.ts \(TypeScript, 2,399 lines\)\n {4}function helper0 {2}1-7/);
		// CI-217: files that likely hold secrets are protected locations: the map leaves them out
		assert.doesNotMatch(String(map.map), /\.env/);
		assert.strictEqual(map.page, undefined, 'one page');
		const sub = await t.run(PROJECT_MAP_TOOL, { path: 'src', with_symbols: false, depth: 1 });
		assert.strictEqual(sub.map, 'src/big.ts (TypeScript, 2,399 lines)\nsrc/cart.ts (TypeScript, 10 lines)\nsrc/notes.txt (Text, 1 lines)');
		const missing = await t.run(PROJECT_MAP_TOOL, { path: 'source' });
		assert.ok(missing.success === false && /is not in the project map of \/p/.test(String(missing.error)));
		const outside = await t.run(PROJECT_MAP_TOOL, { folder: '/other' });
		assert.ok(outside.success === false && /outside the folders this AI Agent may use/.test(String(outside.error)), 'the folder guard');

		const sym = await t.run(FIND_SYMBOL_TOOL, { name: 'Cart.add', with_references: true });
		assert.deepStrictEqual(sym.definitions, ['src/cart.ts:2-4  method Cart.add  |  line 2']);
		assert.deepStrictEqual(sym.references, ['src/use.ts:3: uses it']);
		const none = await t.run(FIND_SYMBOL_TOOL, { name: 'doesNotExist' });
		assert.ok(none.success === true && /No symbol named "doesNotExist"/.test(String(none.note)));
		assert.ok((await t.run(FIND_SYMBOL_TOOL, {})).success === false);

		const outline = await t.run(FILE_OUTLINE_TOOL, { path: 'src/cart.ts' });
		assert.deepStrictEqual([outline.path, outline.lines, outline.outline], ['/p/src/cart.ts', 10, 'class Cart  1-6\n  method add  2-4\nfunction total  8-10']);
		assert.match(String((await t.run(FILE_OUTLINE_TOOL, { path: 'src/notes.txt' })).note), /No outline/);
		// CI-217: .env is a protected location now: refused with the words of a path outside the folders (the window asks the user)
		assert.match(String((await t.run(FILE_OUTLINE_TOOL, { path: '.env' })).error), /is outside the folders/);
		assert.match(String((await t.run(FILE_OUTLINE_TOOL, { path: '/other/x.ts' })).error), /outside the folders/);
		assert.match(String((await t.run(FILE_OUTLINE_TOOL, { path: 'src/nope.ts' })).error), /does not exist/);
	});

	test('permissions: no Read files, no Change memory', async () => {
		const t = await setup();
		const noRead = await t.run(PROJECT_MAP_TOOL, {}, { ...t.ctx, permissions: ['commands.run'] });
		assert.ok(noRead.success === false && /may not use anyagent_project_map \(it needs "Read files"\)/.test(String(noRead.error)));
		const noMemory = await t.run(SAVE_PROJECT_NOTE_TOOL, { title: 'a', text: 'b' }, { ...t.ctx, permissions: ['files.read'] });
		assert.ok(noMemory.success === false && /it needs "Change memory"/.test(String(noMemory.error)));
		const noFiles = await t.run(SAVE_PROJECT_NOTE_TOOL, { title: 'a', text: 'b' }, { ...t.ctx, permissions: ['memory.change'] });
		assert.ok(noFiles.success === false && /it needs "Read files"/.test(String(noFiles.error)));
	});

	test('anyagent_read_file: a large file comes with its outline; symbol reads one function; small files as before', async () => {
		const t = await setup();
		const big = await t.run('anyagent_read_file', { path: 'src/big.ts' });
		assert.strictEqual(big.success, true);
		assert.match(String(big.lines), /^1-\d+ of 2399$/);
		assert.ok(String(big.content).startsWith('1: export function helper0(items: number[]): number {'), 'the first part is still returned');
		assert.match(String(big.outline), /^function helper0 {2}1-7\nfunction helper1 {2}9-15\n/);
		assert.match(String(big.outline), /\(150 more: anyagent_file_outline lists all\)$/);
		assert.ok(JSON.stringify(big, undefined, 2).length < 19000, 'the outline and the first part fit the tool result cap together');
		assert.ok(String(big.content).length <= 9000 && String(big.content).length > 8000);
		assert.match(String(big.note), /Read the rest with start_line \d+\. The file is large: "outline" lists what it holds/);
		const part = await t.run('anyagent_read_file', { path: 'src/big.ts', start_line: 1, end_line: 3 });
		assert.ok(part.outline === undefined && part.lines === '1-3 of 2399', 'a range is answered as before');
		// AI-07: quotes and tabs take two characters in a result; a first line that is too long for a place beside the outline gets the room for itself
		const code = `\nexport const quotes = '${'"'.repeat(150)}';`.repeat(150);
		await t.files.writeFile(URI.file('/p/src/quotes.ts'), VSBuffer.fromString(code));
		const quotes = await t.run('anyagent_read_file', { path: 'src/quotes.ts' });
		assert.ok(quotes.outline && JSON.stringify(quotes, undefined, 2).length < 19000 && String(quotes.content).split('\n').length > 20);
		await t.files.writeFile(URI.file('/p/src/long.ts'), VSBuffer.fromString(`// ${'x'.repeat(15000)}${code}`));
		const long = await t.run('anyagent_read_file', { path: 'src/long.ts' });
		assert.deepStrictEqual([long.outline, String(long.content).split('\n')[0].length, String(long.lines).startsWith('1-')], [undefined, 15006, true]);
		const small = await t.run('anyagent_read_file', { path: 'src/cart.ts' });
		assert.deepStrictEqual(Object.keys(small).sort(), ['content', 'isError', 'lines', 'path', 'success']);
		const sym = await t.run('anyagent_read_file', { path: 'src/big.ts', symbol: 'helper250' });
		assert.deepStrictEqual([sym.symbol, sym.lines], ['function helper250', '2001-2007 of 2399']);
		assert.ok(String(sym.content).startsWith('2001: export function helper250(') && String(sym.content).endsWith('2007: }'));
		const method = await t.run('anyagent_read_file', { path: 'src/cart.ts', symbol: 'Cart.add' });
		assert.deepStrictEqual([method.symbol, method.lines], ['method Cart.add', '2-4 of 10']);
		const missing = await t.run('anyagent_read_file', { path: 'src/cart.ts', symbol: 'remove' });
		assert.ok(missing.success === false && /no function, class or method named "remove"/.test(String(missing.error)));
		assert.strictEqual(missing.outline, 'class Cart  1-6\n  method add  2-4\nfunction total  8-10');
	});

	test('CI-199 project notes: saved as Workspace memories, replaced and deleted by name, secrets refused, refused when signed out or memory is off', async () => {
		const t = await setup();
		await t.run(SAVE_PROJECT_NOTE_TOOL, { title: 'Build', text: 'npm run compile, then scripts/test.sh.' });
		const second = await t.run(SAVE_PROJECT_NOTE_TOOL, { title: 'Layout', text: 'UI code is under src/ui.' });
		assert.strictEqual(second.memory, 'code-p-layout');
		const mem = await t.memory.read('code-p-build');
		assert.deepStrictEqual([mem?.type, mem?.description, mem?.body], ['project', 'Build', 'Code folder: /p\n\nnpm run compile, then scripts/test.sh.']);
		assert.match((await t.files.readFile(URI.file('/ws/.agents/memory/MEMORY.md'))).value.toString(), /- \[code-p-build\]\(code-p-build\.md\) — Build/);
		const updated = await t.run(SAVE_PROJECT_NOTE_TOOL, { name: 'code-p-build', text: 'npm run transpile-client, then scripts/test.sh.' });
		assert.deepStrictEqual([updated.action, updated.memory], ['updated', 'code-p-build']);
		const deleted = await t.run(SAVE_PROJECT_NOTE_TOOL, { name: 'code-p-layout', delete: true });
		assert.strictEqual(deleted.action, 'deleted');
		assert.deepStrictEqual((await t.memory.list()).map(m => m.name), ['code-p-build']);
		const secret = await t.run(SAVE_PROJECT_NOTE_TOOL, { title: 'Key', text: 'the token is ghp_abcdefghijklmnopqrstuvwx1234' });
		assert.ok(secret.success === false && /Not saved: the memory looks like it contains a GitHub token/.test(String(secret.error)), String(secret.error));
		assert.match(String((await t.run(SAVE_PROJECT_NOTE_TOOL, { folder: '/other', title: 'a', text: 'b' })).error), /outside the folders/);
		t.setMemoryOn(false);
		assert.match(String((await t.run(SAVE_PROJECT_NOTE_TOOL, { title: 'a', text: 'b' })).error), /turned off "Use memory"/);
		t.setMemoryOn(true);
		// what the settings show: the map file, where facts go; Open map shows the summary (nothing written)
		const host = t.map.forWorkspace('/ws');
		await host.status('/p', true);
		const status = await host.status('/p');
		assert.deepStrictEqual([status.state, status.files, status.outlined], ['ready', 5, 3]); // CI-234: .env is not in the map
		assert.deepStrictEqual(await host.place('/p'), { mapFile: '/p/.anyagent/index/code_index.json', inFolder: true, savedIn: '/p/.anyagent', memoryFolder: '/ws/.agents/memory' });
		const builds = t.node.builds;
		assert.strictEqual((await host.rebuild('/p')).state, 'ready');
		assert.strictEqual(t.node.builds, builds + 1);

		const out = await setup(false);
		const refused = await out.run(SAVE_PROJECT_NOTE_TOOL, { title: 'a', text: 'b' });
		assert.ok(refused.success === false && /nobody is signed in/i.test(String(refused.error)));
		assert.strictEqual(out.node.requests.every(r => r.mapFile === '/p/.anyagent/index/code_index.json'), true, 'signed out: the folder\'s index is still the folder\'s own (only notes need an account)');
		assert.strictEqual((await out.map.status('/p', '/ws')).state, 'none');
		assert.match(await out.coding.projectOverview(out.ctx), /PROJECT OVERVIEW: \/p/, 'signed out, the overview is still built (in memory)');
	});

	// ---------------------------------------------------------------------------------------------------------------
	// CI-199 (ANYAG-0865): one map file per code folder in .agents/cache; CI-198's .agents/projects moves into memory
	// ---------------------------------------------------------------------------------------------------------------

	test('CI-199 map files: readable names, a clash adds the parent folder (never a hash), the folder is read from the first bytes', async () => {
		const t = await setup();
		const fs = fileServiceProjectFs(t.files);
		await t.write('/a/app/x.txt', 'a');
		await t.write('/b/app/x.txt', 'b');
		await t.write('/c/b/app/x.txt', 'c');
		const now = new Date();
		const one = await placeCodeMap(fs, '/ws', '/a/app', now);
		const two = await placeCodeMap(fs, '/ws', '/b/app', now);
		const three = await placeCodeMap(fs, '/ws', '/c/b/app', now);
		assert.deepStrictEqual([one.mapFile, two.mapFile, three.mapFile], ['/ws/.agents/cache/code_map_app.json', '/ws/.agents/cache/code_map_app_from_b.json', '/ws/.agents/cache/code_map_app_from_b_2.json']);
		assert.strictEqual((await placeCodeMap(fs, '/ws', '/b/app', now)).name, 'app_from_b', 'found again by the folder in the file');
		assert.strictEqual(folderOfCodeMap(await fs.readHead(two.mapFile, 4096)), '/b/app');
		assert.strictEqual(folderOfCodeMap(`${codeMapFileStart('/x/"q"/y')},"index":{}}`), '/x/"q"/y');
		assert.strictEqual(codeMapFileName('shop'), 'code_map_shop.json');
		// the cache stays out of Git only when the workspace itself is a Git repository
		assert.strictEqual(await t.files.exists(URI.file('/ws/.agents/cache/.gitignore')), false);
		await t.write('/ws/.git/HEAD', 'ref: refs/heads/main\n');
		await placeCodeMap(fs, '/ws', '/a/app', now);
		assert.strictEqual((await t.files.readFile(URI.file('/ws/.agents/cache/.gitignore'))).value.toString(), '*\n');
		// a folder that is gone: its map goes; nothing else in .agents is touched
		await t.files.del(URI.file('/b/app'), { recursive: true });
		const after = await placeCodeMap(fs, '/ws', '/a/app', now);
		assert.deepStrictEqual(after.removed, ['/ws/.agents/cache/code_map_app_from_b.json']);
		assert.deepStrictEqual((await t.files.resolve(URI.file('/ws/.agents'))).children!.map(c => c.name).sort(), ['cache', 'sequences.json']);
	});

	test('CI-199 a map not used for 30 days is removed; one used now stays', async () => {
		const t = await setup();
		const files = new Map<string, { text: string; mtime: number }>();
		const day = 24 * 3600 * 1000;
		const now = new Date(Date.UTC(2026, 11, 19));
		const fs = {
			readText: async (p: string) => files.get(p)?.text,
			readHead: async (p: string, n: number) => files.get(p)?.text.slice(0, n),
			writeText: async (p: string, text: string) => { files.set(p, { text, mtime: now.getTime() }); },
			list: async (dir: string) => [...files.keys()].filter(k => k.startsWith(`${dir}/`) && !k.slice(dir.length + 1).includes('/')).map(k => ({ name: k.slice(dir.length + 1), kind: 'file' as const })),
			exists: async (p: string) => p === '/old' || p === '/new' || files.has(p),
			remove: async (p: string) => { files.delete(p); },
			mtime: async (p: string) => files.get(p)?.mtime,
			touch: async (p: string) => { const f = files.get(p); if (f) { f.mtime = now.getTime(); } }
		};
		files.set('/ws/.agents/cache/code_map_old.json', { text: `${codeMapFileStart('/old')}}`, mtime: now.getTime() - 31 * day });
		files.set('/ws/.agents/cache/code_map_new.json', { text: `${codeMapFileStart('/new')}}`, mtime: now.getTime() - 29 * day });
		const r = await placeCodeMap(fs, '/ws', '/new', now);
		assert.deepStrictEqual(r.removed, ['/ws/.agents/cache/code_map_old.json']);
		assert.strictEqual(files.get('/ws/.agents/cache/code_map_new.json')?.mtime, now.getTime(), 'using a map marks it used');
		assert.ok(t);
	});

	test('CI-199 migration: CI-198 .agents/projects notes become Workspace memories (twice is safe), maps dropped, only that folder removed', async () => {
		const t = await setup();
		const fs = fileServiceProjectFs(t.files);
		const notes = '# Project notes: shop\n\n## Build\n<!-- note n1, saved 2026-12-18 -->\nRun npm test.\n\n## Layout\n<!-- note n2, saved 2026-12-18 -->\nUI under src/ui.\n';
		await t.write('/ws/.agents/projects/README.md', '# Code projects');
		await t.write('/ws/.agents/projects/shop/project.json', JSON.stringify({ name: 'shop', keys: ['git-dir:/repo/shop/.git'], copies: [{ label: 'shop', folder: '/repo/shop', lastUsed: '2026-12-18T00:00:00.000Z' }, { label: 'shop-fix', folder: '/var/folders/89/vdwqwywn7zd37lp1_5j_mq1r0000gn/T/shop-fix', lastUsed: '2026-12-18T00:00:00.000Z' }] }));
		await t.write('/ws/.agents/projects/shop/notes/notes.md', notes);
		await t.write('/ws/.agents/projects/shop/maps/shop/index.json', '{}');
		await t.write('/ws/.agents/ticket.md', '# WS');
		await t.write('/ws/.agents/instruction.md', '# Instruction - WS');
		// a memory with the same name but other text is kept; the note gets "-2"
		await t.memory.write({ action: 'add', name: 'code-shop-layout', description: 'Layout', type: 'fact', body: 'something else' });
		const before = (await t.files.readFile(URI.file('/ws/.agents/instruction.md'))).value.toString();
		const r = await migrateCi198Projects(fs, '/ws', t.memory);
		assert.deepStrictEqual([r.added, r.already, r.removed, r.kept], [['code-shop-build', 'code-shop-layout-2'], 0, true, undefined]);
		const build = await t.memory.read('code-shop-build');
		// a long temp folder path is not taken for a key (AnyAgent wrote it, the secret check leaves it out)
		assert.deepStrictEqual([build?.type, build?.description, build?.body], ['project', 'Build', 'Code folder: /repo/shop, /var/folders/89/vdwqwywn7zd37lp1_5j_mq1r0000gn/T/shop-fix\n\nRun npm test.']);
		assert.strictEqual(await t.files.exists(URI.file('/ws/.agents/projects')), false);
		assert.strictEqual((await t.files.readFile(URI.file('/ws/.agents/instruction.md'))).value.toString(), before, 'other .agents files are untouched');
		assert.ok(await t.files.exists(URI.file('/ws/.agents/ticket.md')));
		// twice: nothing to do; a half-done pass (folder still there, memories already written) adds no duplicates
		assert.deepStrictEqual(await migrateCi198Projects(fs, '/ws', t.memory), { added: [], already: 0, removed: false });
		await t.write('/ws/.agents/projects/shop/notes/notes.md', notes);
		await t.write('/ws/.agents/projects/shop/project.json', JSON.stringify({ copies: [{ label: 'shop', folder: '/repo/shop' }, { label: 'shop-fix', folder: '/var/folders/89/vdwqwywn7zd37lp1_5j_mq1r0000gn/T/shop-fix' }] }));
		const again = await migrateCi198Projects(fs, '/ws', t.memory);
		assert.deepStrictEqual([again.added, again.already, again.removed], [[], 2, true]);
		assert.deepStrictEqual((await t.memory.list()).map(m => m.name).sort(), ['code-shop-build', 'code-shop-layout', 'code-shop-layout-2']);
		// the service does it for the account's workspaces, once
		await t.write('/ws/.agents/projects/app/notes/notes.md', '# Project notes: app\n\n## Start\nnpm start.\n');
		await t.map.migrateWorkspaces();
		assert.ok(await t.memory.read('code-app-start'));
		assert.strictEqual(await t.files.exists(URI.file('/ws/.agents/projects')), false);
	});

	test('CI-199 / UI-181 no workspace: the index is still the folder\'s own, notes refused with a plain sentence, nothing written in a workspace', async () => {
		const t = await setup();
		const none: ICodingToolContext = { ...t.ctx, workspaceFolder: undefined };
		assert.match(await t.coding.projectOverview(none), /PROJECT OVERVIEW: \/p/);
		const refused = await t.run(SAVE_PROJECT_NOTE_TOOL, { title: 'a', text: 'b' }, none);
		assert.ok(refused.success === false && /Not saved: what the AI learns about code is kept in the Workspace memory of the run's AnyAgent workspace\. This run belongs to no AnyAgent workspace/.test(String(refused.error)), String(refused.error));
		const notWs = await t.run(SAVE_PROJECT_NOTE_TOOL, { title: 'a', text: 'b' }, { ...t.ctx, workspaceFolder: '/other' });
		assert.ok(notWs.success === false && /belongs to no AnyAgent workspace/.test(String(notWs.error)));
		assert.ok(t.node.requests.every(r => r.mapFile === '/p/.anyagent/index/code_index.json'), 'UI-181: the index is the folder\'s own, with or without a workspace');
		assert.strictEqual(await t.files.exists(URI.file('/ws/.agents/cache')), false);
		assert.strictEqual(await t.files.exists(URI.file('/other/.agents')), false);
		const place = await t.map.forWorkspace(undefined).place('/p');
		assert.ok(place.mapFile === '/p/.anyagent/index/code_index.json' && projectPlaceLine(place) === 'Saved in /p/.anyagent' && place.memoryFolder === undefined, JSON.stringify(place));
	});

	test('UI-181 the index is the folder\'s own: an older workspace map seeds it, Git keeps it out; notes stay Workspace memories', async () => {
		const t = await setup();
		await t.write('/ws/.agents/cache/code_map_p.json', `${codeMapFileStart('/p')},"stats":{"files":1},"index":{}}\n`);
		await t.write('/ws/.agents/cache/code_map_q.json', `${codeMapFileStart('/q')}}\n`);
		await t.coding.projectOverview(t.ctx);
		const r = t.node.requests[0];
		assert.deepStrictEqual([r.mapFile, r.seedFile], ['/p/.anyagent/index/code_index.json', '/ws/.agents/cache/code_map_p.json']);
		// a repository: its own .git/info/exclude gets the index folder (never a .gitignore)
		await t.write('/repo/.git/HEAD', 'ref: refs/heads/main\n');
		await t.write('/repo/sub/x.ts', 'export const x = 1;\n');
		await t.map.overview({ allowedFolders: ['/repo/sub'], permissions: ['files.read'], workspaceFolder: '/ws' });
		assert.strictEqual((await t.files.readFile(URI.file('/repo/.git/info/exclude'))).value.toString().trim().split('\n').pop(), gitExcludeLine('/repo', '/repo/sub'));
		assert.strictEqual(await t.files.exists(URI.file('/repo/.gitignore')), false);
		assert.strictEqual(await t.files.exists(URI.file('/repo/sub/.gitignore')), false);
		assert.strictEqual(folderIndexFile('/repo/sub'), '/repo/sub/.anyagent/index/code_index.json');
		// learned facts: still Workspace memories of the run's workspace
		const saved = await t.run(SAVE_PROJECT_NOTE_TOOL, { title: 'Cart', text: 'Cart lives in src/cart.ts.' });
		assert.strictEqual(saved.file, '/ws/.agents/memory/code-p-cart.md');
	});

	test('CI-199 a workspace mapped as a folder leaves out its own .agents/cache and .agents/projects', async () => {
		const t = await setup();
		await t.write('/ws/README.md', '# Workspace\n');
		await t.write('/ws/.agents/cache/code_map_x.json', '{}');
		await t.write('/ws/.agents/projects/shop/notes/notes.md', '# notes');
		await t.write('/ws/.agents/memory/a.md', 'memory');
		const text = await t.map.overview({ allowedFolders: ['/ws'], permissions: ['files.read'], workspaceFolder: '/ws' });
		assert.match(text, /PROJECT OVERVIEW: \/ws/);
		const index = t.node.held.get('/ws')!;
		assert.ok(index.files.every(f => !f.p.startsWith('.agents/projects/') && !f.p.startsWith('.agents/cache/')), index.files.map(f => f.p).join(', '));
		assert.ok(index.files.some(f => f.p === '.agents/memory/a.md'));
	});

	test('CI-199 instruction.md: the workspace\'s and the ticket\'s in the card\'s system prompt, capped, the same bytes twice', async () => {
		const t = await setup();
		await t.write('/ws/.agents/instruction.md', '# Instruction - WS\n\n- **Ticket Type Prompt**: A workspace is the root.\n');
		await t.write('/ws/WS-0001/.agents/instruction.md', `# Instruction - WS-0001\n\n- **Ticket Prompt**: Write the report.\n${'x'.repeat(7000)}`);
		const read = async (p: string) => { try { return (await t.files.readFile(URI.file(p))).value.toString(); } catch { return undefined; } };
		const files = await readInstructionFiles(read, '/ws', '/ws/WS-0001');
		assert.deepStrictEqual(files.map(f => [f.kind, f.path]), [['workspace', '/ws/.agents/instruction.md'], ['ticket', '/ws/WS-0001/.agents/instruction.md']]);
		const block = instructionFilesBlock(files);
		assert.ok(block.startsWith(INSTRUCTION_FILES_HEADING));
		assert.ok(block.indexOf('A workspace is the root.') < block.indexOf('Write the report.'), 'the workspace first (changes least)');
		assert.match(block, /\[\.\.\. \d+ more characters not shown\]$/);
		assert.ok(block.length < 10000 + 600, String(block.length));
		assert.strictEqual(instructionFilesBlock(await readInstructionFiles(read, '/ws', '/ws/WS-0001')), block, 'the same bytes');
		assert.strictEqual((await readInstructionFiles(read, '/ws', '/ws')).length, 1, 'the workspace ticket is read once');
		assert.strictEqual(instructionFilesBlock(await readInstructionFiles(read, '/none', undefined)), '');
		const config = effectiveAiAgentConfig(pickAiAgentConfig({ agentGoal: 'x', agentTools: ['tickets.read'] }), {});
		const prompt = buildAiAgentSystemPrompt({ config, cardLabel: 'Agent', instructions: 'Be brief.', instructionFiles: block }, ['anyagent_get_ticket_data']);
		assert.ok(prompt.includes('--- Workspace instruction (/ws/.agents/instruction.md) ---') && prompt.includes('--- Ticket instruction (/ws/WS-0001/.agents/instruction.md) ---'));
		assert.ok(prompt.indexOf(INSTRUCTION_FILES_HEADING) < prompt.indexOf('=== RULES FROM THE USER ==='));
		assert.ok(!buildAiAgentSystemPrompt({ config, cardLabel: 'Agent', instructions: '' }, []).includes(INSTRUCTION_FILES_HEADING));
	});

	// ---------------------------------------------------------------------------------------------------------------
	// AI-39 (ANYAG-1182): nobody waits long for the map of a very large folder
	// ---------------------------------------------------------------------------------------------------------------

	test('AI-39 the overviews of all folders are asked for together and waited for a few seconds; the wait of a run does not grow with its folders', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const t = await setup();
		const asked: [string, number | undefined][] = [];
		const overview = t.node.overview.bind(t.node);
		t.node.overview = async (request: IProjectMapRequest, budget: number, waitMs?: number): Promise<IProjectOverviewAnswer> => {
			asked.push([request.folder, waitMs]);
			if (request.folder.startsWith('/stuck')) {
				return new Promise(() => { });
			}
			await timeout(request.folder === '/slow' ? waitMs! : 10);
			return request.folder === '/slow' ? { text: '' } : { ...await overview(request, budget), ...(request.folder === '/other' ? { asOf: new Date(2026, 11, 6, 9, 5).getTime() } : {}) };
		};
		const started = Date.now();
		const text = await t.map.overview({ allowedFolders: ['/slow', '/p', '/stuck1', '/stuck2', '/other'], permissions: ['files.read'] });
		assert.ok(Date.now() - started <= 8_500, `${Date.now() - started} ms`);
		assert.deepStrictEqual(asked.map(a => a[0]), ['/slow', '/p', '/stuck1', '/stuck2', '/other']);
		assert.ok(asked.every(([, ms]) => ms !== undefined && ms > 4_000 && ms <= 5_000), JSON.stringify(asked));
		assert.deepStrictEqual([...text.matchAll(/^PROJECT OVERVIEW: (.*)\n(.{0,14})/gm)].map(m => [m[1], m[2]]), [['/slow', 'There is no ma'], ['/p', 'Size: 5 files,'], ['/stuck1', 'There is no ma'], ['/stuck2', 'There is no ma'], ['/other', 'Size: 1 files,']]);
		assert.match(text, /\n\(This is how the folder was on 2026-12-06 09:05\. Later changes are not in it\.\)\n/);
		assert.match(text, /Use anyagent_list_files and anyagent_search_files in it\. anyagent_project_map with folder \/slow gives it later\.\n/);
	}));

	test('AI-39 a folder that does not even say where its map is (a disk that is gone) takes nothing from the others, and ends no check', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const t = await setup();
		const place = t.node.folderPlace.bind(t.node);
		t.node.folderPlace = async (request: { folder: string }): Promise<IFolderIndexPlace> => request.folder === '/gone' ? new Promise(() => { }) : place(request);
		const ctx = { allowedFolders: ['/gone', '/p'], permissions: ['files.read' as const] };
		let started = Date.now();
		const text = await t.map.overview(ctx);
		assert.deepStrictEqual([...text.matchAll(/^PROJECT OVERVIEW: (.*)\n(.{0,14})/gm)].map(m => [m[1], m[2]]), [['/gone', 'There is no ma'], ['/p', 'Size: 5 files,']]);
		assert.ok(Date.now() - started <= 8_500, `${Date.now() - started} ms`);
		started = Date.now();
		const answers = await t.map.checkReferences(ctx, { paths: [{ path: 'src/cart.ts' }, { path: '/gone/x.ts' }], names: [] });
		assert.deepStrictEqual([...mergeReferenceAnswers(answers ?? []).paths.values()].map(p => [p.path, p.state]), [['src/cart.ts', 'found'], ['/gone/x.ts', 'unchecked']]);
		assert.ok(Date.now() - started <= 13_500, `${Date.now() - started} ms`);
	}));

	test('AI-39 the map tools wait for a large folder as long as a check does: then the older map with its time, or what to use instead', async () => {
		const t = await setup();
		const ctx = { ...t.ctx, allowedFolders: ['/p', '/other'] };
		const [subtree, findSymbol] = [t.node.subtree.bind(t.node), t.node.findSymbol.bind(t.node)];
		const waits: (number | undefined)[] = [];
		let asOf: number | undefined = new Date(2026, 11, 6, 9, 5).getTime();
		t.node.subtree = async (request, query, waitMs?: number) => { waits.push(waitMs); return asOf ? { ...(await subtree(request, query))!, asOf } : undefined; };
		t.node.findSymbol = async (request, query, waitMs?: number) => { waits.push(waitMs); return request.folder === '/p' ? findSymbol(request, query) : asOf ? { ...(await findSymbol(request, query))!, asOf } : undefined; };
		assert.strictEqual((await t.run(PROJECT_MAP_TOOL, { path: 'src' }, ctx)).as_of, 'This is how the folder was on 2026-12-06 09:05. Later changes are not in it.');
		await t.write('/p/dist/out.js', '');
		assert.match(String((await t.run(PROJECT_MAP_TOOL, { path: 'none' }, ctx)).error), /\(it does not exist\)\.$/);
		assert.match(String((await t.run(PROJECT_MAP_TOOL, { path: 'dist' }, ctx)).error), /\(it is ignored \/ build output, or it is newer than the map\)\.$/);
		assert.strictEqual((await t.run(FIND_SYMBOL_TOOL, { name: 'Cart' }, ctx)).note, '/other: This is how the folder was on 2026-12-06 09:05. Later changes are not in it. A line can have moved.');
		// a folder with more files than a map holds: what is not in it can still be there
		const some = t.node.subtree;
		t.node.subtree = async (request, query) => ({ ...(await subtree(request, query))!, part: true });
		assert.match(String((await t.run(PROJECT_MAP_TOOL, { path: 'dist' }, ctx)).error), /\(it is ignored \/ build output, or it is newer than the map, or the map does not hold it\)\.$/);
		assert.match(String((await t.run(PROJECT_MAP_TOOL, { path: 'src' }, ctx)).not_all), /^The folder has more files than its map holds/);
		t.node.subtree = some;
		asOf = undefined;
		const none = 'There is no map of this folder yet (for a large folder it takes longer). Use anyagent_list_files and anyagent_search_files in it.';
		const map = await t.run(PROJECT_MAP_TOOL, { path: 'src' }, ctx);
		assert.deepStrictEqual([map.success, map.map, map.note], [true, '', `${none} Ask again later.`]);
		const found = await t.run(FIND_SYMBOL_TOOL, { name: 'Cart' }, ctx);
		assert.ok((found.definitions as string[]).length > 0);
		assert.strictEqual(found.note, `Not searched: /other. ${none}`);
		assert.ok(String((await t.run(FIND_SYMBOL_TOOL, { name: 'nobodyHasThis' }, ctx)).note).endsWith(` Not searched: /other. ${none}`));
		assert.ok(waits.length > 5 && waits.every(ms => ms === 10_000));
	});

	test('AI-39 a list of a very large folder ends after some seconds: what was seen, and which folders were not opened', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const t = await setup();
		for (const p of ['a/one/x.ts', 'a/two/y.ts', 'b/z.ts', 'c/w.ts', 'last.txt']) {
			await t.write(`/big/${p}`, 'x\n');
		}
		const ctx = { ...t.ctx, allowedFolders: ['/big'] };
		const resolve = t.files.resolve.bind(t.files);
		let ms = 0;
		t.files.resolve = (async (uri: URI, options: IResolveMetadataFileOptions) => { await timeout(uri.path.startsWith('/big') ? ms : 0); return resolve(uri, options); }) as typeof t.files.resolve;
		const list = async (args: Record<string, unknown> = {}) => {
			const started = Date.now();
			const { success, entries, not_all, error } = await t.run('anyagent_list_files', { folder: '/big', depth: 12, ...args }, ctx);
			assert.ok(Date.now() - started <= 10_500, `${Date.now() - started} ms`);
			return [success, (entries as string[] | undefined)?.map(e => e.replace(/ \(.*/, '')), not_all ?? error];
		};
		const all = ['a/', 'a/one/', 'a/one/x.ts', 'a/two/', 'a/two/y.ts', 'b/', 'b/z.ts', 'c/', 'c/w.ts', 'last.txt'];
		assert.deepStrictEqual(await list(), [true, all, undefined]);
		ms = 2_800;
		assert.deepStrictEqual(await list(), [true, ['a/', 'a/one/', 'a/one/x.ts', 'a/two/', 'b/', 'c/', 'last.txt'], 'The list was stopped after 10 seconds. 3 folders were not opened, so what is in there is missing here: a/two, b, c. List one of them, or use a smaller depth.']);
		assert.deepStrictEqual(await list({ depth: 1 }), [true, ['a/', 'b/', 'c/', 'last.txt'], undefined]);
		ms = 60_000;
		assert.deepStrictEqual(await list(), [false, undefined, 'The folder "/big" could not be opened within 10 seconds: it holds very many files, or its disk does not answer.']);
	}));

	test('AI-39 the computer\'s folder for temporary files: no map by itself, all the room for the others; searched and mapped only when it is named', async () => {
		const t = await setup();
		await t.write('/tmp1/x.ts', 'export function leftover() { }\n');
		const place = t.node.folderPlace.bind(t.node);
		t.node.folderPlace = async (request: { folder: string }): Promise<IFolderIndexPlace> => request.folder === '/tmp1' ? { inFolder: false, temporary: true } : place(request);
		const budgets: [string, number][] = [];
		const overview = t.node.overview.bind(t.node);
		t.node.overview = async (request: IProjectMapRequest, budget: number) => { budgets.push([request.folder, budget]); return overview(request, budget); };
		const ctx = { ...t.ctx, allowedFolders: ['/p', '/tmp1'] };
		const text = await t.map.overview(ctx);
		assert.deepStrictEqual(budgets, [['/p', OVERVIEW_TOTAL_CHARS]]);
		assert.match(text, /\nPROJECT OVERVIEW: \/tmp1\nThis is the computer's folder for temporary files: there is no map of it\. The file tools work in it as in the other folders\.\n/);
		assert.strictEqual(t.node.requests.filter(r => r.folder === '/tmp1').length, 0);
		const status = await t.map.status('/tmp1', '/ws', true);
		assert.deepStrictEqual([status.state, status.temporary, status.problem], ['none', true, undefined]);
		assert.match((await t.map.place('/tmp1', '/ws')).problem!, /folder for temporary files/);

		// find_symbol: the other folders; the answer says what was not searched
		const none = await t.run(FIND_SYMBOL_TOOL, { name: 'leftover' }, ctx);
		assert.deepStrictEqual([none.folders, none.definitions], [['/p'], []]);
		assert.match(String(none.note), /Not searched: \/tmp1 \(the computer's folder for temporary files; give it as folder to search it\)\.$/);
		assert.strictEqual(t.node.requests.filter(r => r.folder === '/tmp1').length, 0);
		assert.deepStrictEqual((await t.run(FIND_SYMBOL_TOOL, { name: 'leftover', folder: '/tmp1' }, ctx)).definitions, ['x.ts:1-1  function leftover  |  line 1']);
		assert.deepStrictEqual((await t.run(FIND_SYMBOL_TOOL, { name: 'leftover' }, { ...ctx, allowedFolders: ['/tmp1'] })).folders, ['/tmp1'], 'the only folder of the run');
		assert.ok(t.node.requests.filter(r => r.folder === '/tmp1').every(r => r.temporary && !r.mapFile), 'kept in memory only');
		// it stands first: a call without a folder is about the project, and its paths are whole ones (a relative one is read in the first folder)
		const first = { ...t.ctx, allowedFolders: ['/tmp1', '/p'] };
		assert.strictEqual((await t.run(PROJECT_MAP_TOOL, {}, first)).folder, '/p');
		assert.ok(((await t.run(FIND_SYMBOL_TOOL, { name: 'Cart' }, first)).definitions as string[]).every(d => d.startsWith('/p/src/')));
		// (a relative path that is there is read there, as the file tools do; any other one is looked for in the project)
		await t.write('/tmp1/work/y.ts', 'export function draft() { }\n');
		assert.deepStrictEqual([(await t.run(PROJECT_MAP_TOOL, { path: 'work' }, first)).folder, (await t.run(PROJECT_MAP_TOOL, { path: 'src' }, first)).folder], ['/tmp1', '/p']);
		assert.deepStrictEqual([(await t.run(PROJECT_MAP_TOOL, { path: '.' }, first)).folder, (await t.run(PROJECT_MAP_TOOL, { path: './' }, first)).folder], ['/p', '/p'], 'the whole project');
		// the files in it are read, written and found as ever
		assert.match(String((await t.run('anyagent_read_file', { path: '/tmp1/x.ts' }, ctx)).content), /leftover/);
	});

	test('AI-39 references: the workspace is looked up at the same time as the folders: two maps that are not ready cost the time of one, and nothing is called missing', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const t = await setup();
		await t.write('/ws/notes/plan.md', '# Plan\n');
		const check = t.node.checkReferences.bind(t.node);
		let late: readonly string[] = [];
		const asked: [string, boolean | undefined][] = [];
		t.node.checkReferences = async (request: IProjectMapRequest, query: IReferenceQuery, waitMs?: number): Promise<IReferenceAnswer> => {
			asked.push([request.folder, query.before]);
			if (late.includes(request.folder)) {
				await timeout(waitMs!);
				return { folder: request.folder, knows: 'none', paths: query.paths.map(p => ({ ...p, state: 'unchecked' })), names: query.names.map(name => ({ name, state: 'unchecked' })) };
			}
			return check(request, query);
		};
		const query = { paths: [{ path: 'src/cart.ts' }, { path: 'src/card.ts' }, { path: 'notes/plan.md' }], names: [], before: true };
		const ctx = { ...t.ctx, readFolders: ['/ws'] };
		const states = async () => {
			const started = Date.now();
			const { paths } = mergeReferenceAnswers(await t.coding.checkReferences(ctx, query) ?? []);
			return [query.paths.map(q => paths.get(`${q.path}\n`)?.state), Date.now() - started >= 3_000, Date.now() - started <= 3_500];
		};
		assert.deepStrictEqual(await states(), [['found', 'missing', 'found'], false, true]);
		late = ['/ws'];
		assert.deepStrictEqual(await states(), [['found', 'unchecked', 'unchecked'], true, true]);
		late = ['/p', '/ws'];
		assert.deepStrictEqual(await states(), [['unchecked', 'unchecked', 'unchecked'], true, true]);
		assert.ok(asked.every(a => a[1]), JSON.stringify(asked));
		// a whole path into a folder of the run is not one of the workspace: it stays missing
		late = [];
		const whole = mergeReferenceAnswers(await t.coding.checkReferences(ctx, { ...query, paths: [{ path: '/p/src/none.ts' }, { path: 'src/none.ts' }] }) ?? []);
		assert.deepStrictEqual([...whole.paths.values()].map(p => p.state), ['missing', 'missing']);
		late = ['/ws'];
		const wholeLate = mergeReferenceAnswers(await t.coding.checkReferences(ctx, { ...query, paths: [{ path: '/p/src/none.ts' }, { path: 'src/none.ts' }] }) ?? []);
		assert.deepStrictEqual([...wholeLate.paths.values()].map(p => p.state), ['missing', 'unchecked']);
		// all of them are in the folders of the run: nobody waits for the workspace
		const started = Date.now();
		await t.coding.checkReferences(ctx, { ...query, paths: [{ path: 'src/cart.ts' }] });
		assert.ok(Date.now() - started < 1_000, `${Date.now() - started} ms`);
	}));

	test('AI-39 references: the files the run changed are named to the map of their folder, from there', async () => {
		const t = await setup();
		const asked: [string, readonly string[] | undefined][] = [];
		const check = t.node.checkReferences.bind(t.node);
		t.node.checkReferences = async (request: IProjectMapRequest, query: IReferenceQuery) => { asked.push([request.folder, query.changed]); return check(request, query); };
		const ctx = { allowedFolders: ['/p', '/other'], permissions: ['files.read' as const] };
		await t.map.checkReferences(ctx, { paths: [], names: ['Cart'], changed: ['/p/src/a.ts', '/other/b/c.ts', '/pp/x.ts', '/p/d.ts'] });
		await t.map.checkReferences(ctx, { paths: [], names: ['Cart'] });
		assert.deepStrictEqual(asked, [['/p', ['src/a.ts', 'd.ts']], ['/other', ['b/c.ts']], ['/p', undefined], ['/other', undefined]]);
	});

	test('AI-39 references: while nothing is known about one folder, nothing is called missing because of the others', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const t = await setup();
		const check = t.node.checkReferences.bind(t.node);
		const waits: (number | undefined)[] = [];
		let late: 'answer' | 'nothing' | 'old' | undefined;
		t.node.checkReferences = async (request: IProjectMapRequest, query: IReferenceQuery, waitMs?: number): Promise<IReferenceAnswer> => {
			waits.push(waitMs);
			if (request.folder === '/other' && late) {
				return late === 'nothing' ? new Promise(() => { }) : { folder: '/other', knows: late === 'old' ? 'part' : 'none', paths: query.paths.map(p => ({ ...p, state: 'unchecked' })), names: query.names.map(name => ({ name, state: 'unchecked' })) };
			}
			return check(request, query);
		};
		const ctx = { allowedFolders: ['/p', '/other'], permissions: ['files.read' as const] };
		const query = { paths: [{ path: 'src/cart.ts' }, { path: 'src/card.ts' }, { path: 'src/cart.ts', line: 9_000 }, { path: '/p/src/cart.ts', line: 9_000 }, { path: '/other/x.ts' }], names: [] };
		const states = async () => mergeReferenceAnswers(await t.map.checkReferences(ctx, query) ?? []).paths;
		assert.deepStrictEqual([...(await states()).values()].map(p => p.state), ['found', 'missing', 'found', 'found', 'found']);
		for (late of ['answer', 'nothing', 'old'] as const) {
			const now = [...(await states()).values()];
			assert.deepStrictEqual(now.map(p => [p.path, p.state]), [['src/cart.ts', 'found'], ['src/card.ts', 'unchecked'], ['src/cart.ts', 'unchecked'], ['/p/src/cart.ts', 'found'], ['/other/x.ts', 'unchecked']]);
			assert.strictEqual(now[3].lineOk, false, 'the very file that was named');
			assert.strictEqual(now[1].suggestion, 'src/cart.ts');
		}
		assert.ok(waits.every(ms => ms === 10_000));

		// the computer's folder for temporary files: it says nothing about the others
		const place = t.node.folderPlace.bind(t.node);
		t.node.folderPlace = async (request: { folder: string }): Promise<IFolderIndexPlace> => request.folder === '/tmp1' ? { inFolder: false, temporary: true } : place(request);
		await t.write('/tmp1/x.ts', '');
		late = 'old';
		const temporary = await t.map.checkReferences({ ...ctx, allowedFolders: ['/p', '/tmp1'] }, { paths: query.paths.slice(0, 2), names: [] });
		assert.deepStrictEqual(temporary?.[0].paths.map(p => p.state), ['found', 'missing']);

		// the start of a run asks for less
		waits.length = 0;
		await t.map.checkReferences(ctx, { ...query, before: true });
		assert.deepStrictEqual(waits, [3_000, 3_000]);
	}));
});
