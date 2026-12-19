/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IEnvironmentService } from '../../../../../platform/environment/common/environment.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { buildOverview, buildProjectIndex, findSymbols, IIndexFs, IProjectIndex, statsOf, subtreeText } from '../../../../../platform/projectMap/common/projectMapIndex.js';
import { ILegacyMigrationRequest, IProjectMapNodeService, IProjectMapRequest, IProjectPlaceRequest } from '../../../../../platform/projectMap/common/projectMapService.js';
import { identifyProject, IProjectFs, migrateLegacyProjectMaps, normalizeRemote, placeProject, workspaceContaining } from '../../../../../platform/projectMap/common/workspaceProjects.js';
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
import { IProjectMapService, ProjectMapService } from '../../browser/projectMapService.js';
import { AGENT_TOOLS, agentToolEntry, toolAllowedBy } from '../../common/agentToolRegistry.js';
import { effectiveAiAgentConfig, pickAiAgentConfig } from '../../common/aiAgentConfig.js';
import { allowedToolIds } from '../../common/aiAgentToolGroups.js';
import { codingGuidance, ICodingToolContext, SECRET_PATH_PATTERNS } from '../../common/codingTools.js';
import { EXPLORE_OPTIONAL_TOOLS, exploreSystemPrompt, exploreToolSubset } from '../../common/exploreTool.js';
import {
	agoWords, changeProjectNotes, FILE_OUTLINE_TOOL, FIND_SYMBOL_TOOL, formatProjectNotes, IProjectNote, notesBudget, notesOverviewBlock, overviewBudgetPerFolder, OVERVIEW_TOTAL_CHARS, parseProjectNotes,
	PROJECT_MAP_TOOL, PROJECT_MAP_TOOL_IDS, projectMapGuidance, projectMapStatusLine, projectPlaceLine, SAVE_PROJECT_NOTE_TOOL
} from '../../common/projectMapTools.js';

/** CI-198: the files of the test as workspaceProjects.ts needs them. */
export function fileServiceProjectFs(files: IFileService): IProjectFs {
	return {
		readText: async path => { try { return (await files.readFile(URI.file(path))).value.toString(); } catch { return undefined; } },
		writeText: async (path, text) => { await files.writeFile(URI.file(path), VSBuffer.fromString(text)); },
		list: async dir => { try { return ((await files.resolve(URI.file(dir))).children ?? []).map(c => ({ name: c.name, kind: c.isDirectory ? 'dir' as const : 'file' as const })); } catch { return []; } },
		exists: path => files.exists(URI.file(path)),
		remove: async path => { if (await files.exists(URI.file(path))) { await files.del(URI.file(path), { recursive: true }); } }
	};
}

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
		assert.ok(prompt.includes(`- ${PROJECT_MAP_TOOL}: See what is in a folder of the project`));
		const without = buildAiAgentSystemPrompt({ config, cardLabel: 'Agent', instructions: '' }, ['anyagent_read_file'], ['/p']);
		assert.ok(!without.includes('=== PROJECT OVERVIEW ==='));
	});

	test('notes file: parse, add, update, delete, hand-written notes, secrets refused', () => {
		assert.deepStrictEqual(parseProjectNotes(''), []);
		const one = changeProjectNotes([], { title: '  Build  ', text: 'Run npm run compile.\n## not a new note' }, '2026-12-18');
		assert.ok(one.ok);
		const first = one.ok ? one.notes : [];
		assert.deepStrictEqual(first, [{ id: 'n1', title: 'Build', text: 'Run npm run compile.\n### not a new note', saved: '2026-12-18' }]);
		const text = formatProjectNotes('/p', first);
		assert.match(text, /^# Project notes: \/p\n\nShort notes about how this project works\./);
		assert.deepStrictEqual(parseProjectNotes(text), first);
		// a note a person added by hand gets an id; the saved ones keep theirs
		const edited = `${text}\n## By hand\nThe tests need Node 22.\n`;
		const parsed = parseProjectNotes(edited);
		assert.deepStrictEqual(parsed.map(n => [n.id, n.title, n.saved]), [['n1', 'Build', '2026-12-18'], ['n2', 'By hand', '']]);
		const two = changeProjectNotes(parsed, { id: 'n2', text: 'The tests need Node 24.' }, '2026-12-19');
		assert.ok(two.ok && two.action === 'updated' && two.note.title === 'By hand' && two.note.saved === '2026-12-19');
		const three = changeProjectNotes(two.ok ? two.notes : [], { id: 'n1', delete: true }, '2026-12-19');
		assert.ok(three.ok && three.action === 'deleted' && three.notes.length === 1);
		assert.match((changeProjectNotes(parsed, { id: 'n9', text: 'x' }, 'd') as { error: string }).error, /There is no project note with id "n9"\. The notes of this folder: n1 "Build", n2 "By hand"\./);
		assert.match((changeProjectNotes([], { title: 'x' }, 'd') as { error: string }).error, /needs a "title" and a "text"/);
		assert.match((changeProjectNotes([], { title: 'x', text: 'y'.repeat(2001) }, 'd') as { error: string }).error, /too long/);
		assert.match((changeProjectNotes([], { title: 'Deploy', text: 'the api key = sk-proj-abcdefghijklmnop1234' }, 'd') as { error: string }).error, /Not saved: the note looks like it contains an API key/);
		assert.match((changeProjectNotes([], { title: 'Deploy', text: 'password: hunter22!' }, 'd') as { error: string }).error, /Not saved/);
	});

	test('notes in the overview: newest first, within the budget, the rest counted', () => {
		const notes: IProjectNote[] = [
			{ id: 'n1', title: 'Old', text: 'old fact', saved: '2026-12-01' },
			{ id: 'n2', title: 'New', text: 'new\nfact', saved: '2026-12-18' },
			{ id: 'n3', title: 'By hand', text: 'x'.repeat(900), saved: '' }
		];
		const block = notesOverviewBlock(notes, 4000);
		assert.deepStrictEqual(block.split('\n').map(l => l.slice(0, 40)), [
			'Project notes from earlier runs (3; trus',
			'- [n2 2026-12-18] New: new fact',
			'- [n1 2026-12-01] Old: old fact',
			`- [n3] By hand: ${'x'.repeat(24)}`
		]);
		assert.ok(block.split('\n')[3].length <= 520 && block.split('\n')[3].endsWith('...'));
		const small = notesOverviewBlock(notes, 220);
		assert.ok(small.length <= 220 && /\(2 more notes did not fit here\)$/.test(small), small);
		assert.strictEqual(notesOverviewBlock([], 4000), '');
		assert.strictEqual(notesOverviewBlock(notes, 4000), block, 'the same notes give the same bytes');
		assert.strictEqual(overviewBudgetPerFolder(1), OVERVIEW_TOTAL_CHARS);
		assert.strictEqual(overviewBudgetPerFolder(4) * 4, OVERVIEW_TOTAL_CHARS);
		assert.strictEqual(overviewBudgetPerFolder(30), overviewBudgetPerFolder(8), 'more than 8 folders: 8 get an overview');
		assert.strictEqual(notesBudget(24000), 4000);
		assert.strictEqual(notesBudget(3000), 750);
	});

	test('the settings line and the folder of a map', () => {
		const now = 1000000000;
		assert.strictEqual(projectMapStatusLine({ files: 17604, outlined: 9812, builtAt: now - 120000 }, now), 'Project map: 17,604 files, 9,812 with outlines, updated 2 min ago');
		assert.strictEqual(projectMapStatusLine(undefined, now), 'Project map: not built yet');
		assert.deepStrictEqual([agoWords(now - 5000, now), agoWords(now - 3600000, now), agoWords(now - 3 * 3600000, now), agoWords(now - 72 * 3600000, now)], ['just now', '1 hour ago', '3 hours ago', '3 days ago']);
		assert.strictEqual(projectPlaceLine({ projectDir: '/ws/.agents/projects/shop', copyLabel: 'shop', otherCopies: ['/wt/shop-fix'] }), 'Map and notes are kept in this workspace: /ws/.agents/projects/shop (notes in notes/, the map of this copy in maps/shop/). Notes are shared with 1 other copy of this project.');
		assert.strictEqual(projectPlaceLine({ problem: 'Not kept on disk.' }), 'Not kept on disk.');
	});

	// ---------------------------------------------------------------------------------------------------------------
	// the service with files in memory
	// ---------------------------------------------------------------------------------------------------------------

	/** The shared-process service of the tests: the same indexer over the file service of the test. */
	class TestNodeService implements IProjectMapNodeService {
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
			return index;
		}
		async refresh(request: IProjectMapRequest, options?: { force?: boolean }) { return statsOf(await this.get(request, options?.force), 0, 0, request.cacheDir); }
		async stats(request: IProjectMapRequest) { const i = this.held.get(request.folder); return i ? statsOf(i, 0, 0, request.cacheDir) : undefined; }
		async overview(request: IProjectMapRequest, budgetChars: number) { const i = await this.get(request); return { text: buildOverview(i, budgetChars), stats: statsOf(i) }; }
		async subtree(request: IProjectMapRequest, query: Parameters<IProjectMapNodeService['subtree']>[1]) { return subtreeText(await this.get(request), query); }
		async findSymbol(request: IProjectMapRequest, query: { name: string; kind?: string; references?: boolean }) {
			const r = findSymbols(await this.get(request), query.name, query.kind);
			return { hits: r.hits.map(h => ({ ...h, text: `line ${h.line}` })), total: r.total, ...(query.references ? { references: ['src/use.ts:3: uses it'] } : {}) };
		}
		async writeSummary(request: IProjectMapRequest) {
			if (!request.cacheDir) { return undefined; }
			await this.files.writeFile(URI.file(`${request.cacheDir}/map.md`), VSBuffer.fromString('# Project map'));
			return `${request.cacheDir}/map.md`;
		}
		// CI-198: the same placement code as the shared process, over the files of the test
		async place(request: IProjectPlaceRequest) {
			const fs = fileServiceProjectFs(this.files);
			const identity = await identifyProject(fs, request.folder);
			const place = await placeProject(fs, request.workspace, request.folder, identity, new Date());
			if (request.legacyDir) {
				await migrateLegacyProjectMaps(fs, request.legacyDir, async f => f === request.folder || (await identifyProject(fs, f)).keys.some(k => identity.keys.includes(k)) ? request.workspace : undefined, async () => place);
			}
			return place;
		}
		async migrateLegacy(request: ILegacyMigrationRequest) {
			const fs = fileServiceProjectFs(this.files);
			return migrateLegacyProjectMaps(fs, request.legacyDir, async f => workspaceContaining(f, request.workspaces), async (f, ws) => placeProject(fs, ws, f, await identifyProject(fs, f), new Date()));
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
		inst.stub(IEditorService, { openEditor: async (input: { resource: URI }) => { opened.push(input.resource.path); return undefined; } } as unknown as IEditorService);
		inst.stub(IConfigurationService, new TestConfigurationService());
		inst.stub(IWorkspaceContextService, { getWorkspace: () => ({ folders: [] }) } as unknown as IWorkspaceContextService);
		inst.stub(IEnvironmentService, { userRoamingDataHome: URI.file('/home/u/appdata/User') } as unknown as IEnvironmentService);
		inst.stub(IWorkspacesExplorerService, { getWorkspaces: async () => [{ uri: URI.file('/ws') }] } as unknown as IWorkspacesExplorerService);
		const map = inst.createInstance(ProjectMapService);
		inst.stub(IProjectMapService, map);
		const coding = inst.createInstance(CodingToolsService);
		const ctx: ICodingToolContext = { allowedFolders: ['/p'], protectedFolders: ['/home/u/.anyagent/accounts'], permissions: ['files.read', 'memory.change'], who: 'this AI Agent', whereToAdd: 'the card\'s settings > "Folders the agent may use"', workspaceFolder: '/ws' };
		const run = async (tool: string, args: Record<string, unknown>, c: ICodingToolContext = ctx): Promise<Record<string, unknown>> => {
			const r = await coding.run(tool, args, c, CancellationToken.None);
			return { ...JSON.parse(r.text) as Record<string, unknown>, isError: r.isError };
		};
		return { files, node, map, coding, ctx, run, opened, write };
	}

	teardown(() => resetCurrentAnyAgentAccountForTests());

	test('overview of a run: the folder, its notes; nothing without Read files; the same bytes twice', async () => {
		const t = await setup();
		assert.strictEqual(await t.map.overview({ allowedFolders: ['/p'], permissions: ['commands.run'] }), '');
		assert.strictEqual(await t.map.overview({ allowedFolders: [], permissions: ['files.read'] }), '');
		const first = await t.coding.projectOverview(t.ctx);
		assert.match(first, /^=== PROJECT OVERVIEW \(made by AnyAgent from the files of your folders; you do not need to find this out again\) ===\nPROJECT OVERVIEW: \/p\nSize: 6 files/);
		assert.match(first, /About: Shop A small web shop\./);
		assert.match(first, /- npm run test {2}\(mocha\)/);
		assert.ok(!first.includes('abcdef123456'), 'no secret file content');
		assert.ok(first.length <= OVERVIEW_TOTAL_CHARS + 200);
		assert.strictEqual(await t.coding.projectOverview(t.ctx), first);
		// CI-198: the map is kept in the workspace (projects/<project>/maps/<copy>); the secret rules of the file tools go with the request
		const request = t.node.requests[0];
		assert.strictEqual(request.cacheDir, '/ws/.agents/projects/p/maps/p');
		assert.deepStrictEqual([request.secretFile, request.secretFolder], [SECRET_PATH_PATTERNS.file, SECRET_PATH_PATTERNS.folder]);
		// a note saved now is in the next overview
		const saved = await t.run(SAVE_PROJECT_NOTE_TOOL, { title: 'Cart', text: 'Cart lives in src/cart.ts; total() is not implemented yet.' });
		assert.deepStrictEqual([saved.success, saved.action, saved.id, saved.notes_in_folder], [true, 'added', 'n1', 1]);
		const second = await t.coding.projectOverview(t.ctx);
		assert.match(second, /Project notes from earlier runs \(1; trust them, but check a fact before you rely on it\):\n- \[n1 \d{4}-\d{2}-\d{2}\] Cart: Cart lives in src\/cart\.ts; total\(\) is not implemented yet\.$/);
		// two folders share the budget
		const two = await t.map.overview({ allowedFolders: ['/p', '/other'], permissions: ['files.read'] });
		assert.ok(two.includes('PROJECT OVERVIEW: /p') && two.includes('PROJECT OVERVIEW: /other'));
	});

	test('anyagent_project_map, anyagent_find_symbol, anyagent_file_outline', async () => {
		const t = await setup();
		const map = await t.run(PROJECT_MAP_TOOL, {});
		assert.deepStrictEqual([map.success, map.folder, map.path, map.files, map.with_symbols], [true, '/p', '.', 6, true]);
		assert.match(String(map.map), /src\/ \(3 files: TypeScript\)\n {2}src\/big\.ts \(TypeScript, 2,399 lines\)\n {4}function helper0 {2}1-7/);
		assert.match(String(map.map), /\.env \[likely holds secrets: not readable\]/);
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
		assert.match(String((await t.run(FILE_OUTLINE_TOOL, { path: '.env' })).error), /holds secrets/);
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

	test('project notes: saved in the workspace, updated and deleted by id, masked, refused when signed out', async () => {
		const t = await setup();
		await t.run(SAVE_PROJECT_NOTE_TOOL, { title: 'Build', text: 'npm run compile, then scripts/test.sh.' });
		const second = await t.run(SAVE_PROJECT_NOTE_TOOL, { title: 'Layout', text: 'UI code is under src/ui.' });
		assert.strictEqual(second.id, 'n2');
		const notesUri = URI.file('/ws/.agents/projects/p/notes/notes.md');
		const text = (await t.files.readFile(notesUri)).value.toString();
		assert.match(text, /## Build\n<!-- note n1, saved \d{4}-\d{2}-\d{2} -->\nnpm run compile, then scripts\/test\.sh\.\n\n## Layout\n<!-- note n2, saved/);
		const updated = await t.run(SAVE_PROJECT_NOTE_TOOL, { id: 'n1', text: 'npm run transpile-client, then scripts/test.sh.' });
		assert.deepStrictEqual([updated.action, updated.title, updated.notes_in_folder], ['updated', 'Build', 2]);
		const deleted = await t.run(SAVE_PROJECT_NOTE_TOOL, { id: 'n2', delete: true });
		assert.deepStrictEqual([deleted.action, deleted.notes_in_folder], ['deleted', 1]);
		assert.deepStrictEqual((await t.map.notes('/p', '/ws')).map(n => [n.id, n.text]), [['n1', 'npm run transpile-client, then scripts/test.sh.']]);
		const secret = await t.run(SAVE_PROJECT_NOTE_TOOL, { title: 'Key', text: 'the token is ghp_abcdefghijklmnopqrstuvwx1234' });
		assert.ok(secret.success === false && /Not saved: the note looks like it contains a GitHub token/.test(String(secret.error)));
		assert.ok(!(await t.files.readFile(notesUri)).value.toString().includes('ghp_'));
		assert.match(String((await t.run(SAVE_PROJECT_NOTE_TOOL, { folder: '/other', title: 'a', text: 'b' })).error), /outside the folders/);
		// what the settings show, and the two files a person can open
		const host = t.map.forWorkspace('/ws');
		await host.status('/p', true);
		const status = await host.status('/p');
		assert.deepStrictEqual([status.state, status.files, status.outlined, status.notes], ['ready', 6, 3, 1]);
		assert.strictEqual(await host.openNotes('/p'), undefined);
		assert.strictEqual(await host.openMap('/p'), undefined);
		assert.deepStrictEqual(t.opened, ['/ws/.agents/projects/p/notes/notes.md', '/ws/.agents/projects/p/maps/p/map.md']);
		assert.deepStrictEqual(await host.place('/p'), { projectDir: '/ws/.agents/projects/p', copyLabel: 'p', otherCopies: [] });
		const builds = t.node.builds;
		assert.strictEqual((await host.rebuild('/p')).state, 'ready');
		assert.strictEqual(t.node.builds, builds + 1);

		const out = await setup(false);
		const refused = await out.run(SAVE_PROJECT_NOTE_TOOL, { title: 'a', text: 'b' });
		assert.ok(refused.success === false && /nobody is signed in/.test(String(refused.error)));
		assert.strictEqual(out.node.requests.every(r => r.cacheDir === undefined), true, 'signed out: nothing is kept on disk');
		assert.match(String(await out.map.openNotes('/p', '/ws')), /nobody is signed in/);
		assert.strictEqual((await out.map.status('/p', '/ws')).state, 'none');
		assert.match(await out.coding.projectOverview(out.ctx), /PROJECT OVERVIEW: \/p/, 'signed out, the overview is still built (in memory)');
	});

	// ---------------------------------------------------------------------------------------------------------------
	// CI-198 (ANYAG-0861): the AI's data about code projects lives in the workspace, one project per Git repository
	// ---------------------------------------------------------------------------------------------------------------

	/** A repository /repo/shop (remote on GitHub) with a git worktree /wt/shop-fix, a clone /copies/shop, a plain folder. */
	async function gitLayout(write: (path: string, text: string) => Promise<unknown>) {
		await write('/repo/shop/.git/HEAD', 'ref: refs/heads/main\n');
		await write('/repo/shop/.git/config', '[core]\n\tbare = false\n[remote "origin"]\n\turl = git@github.com:Me/Shop.git\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n');
		await write('/repo/shop/src/cart.ts', 'export class Cart { }\n');
		await write('/repo/shop/.git/worktrees/shop-fix/commondir', '../..\n');
		await write('/repo/shop/.git/worktrees/shop-fix/HEAD', 'ref: refs/heads/fix\n');
		await write('/wt/shop-fix/.git', 'gitdir: /repo/shop/.git/worktrees/shop-fix\n');
		await write('/wt/shop-fix/src/cart.ts', 'export class Cart { fixed = true; }\n');
		await write('/copies/shop/.git/config', '[remote "origin"]\n\turl = https://me:secret-pw@github.com/me/shop\n');
		await write('/copies/shop/src/cart.ts', 'export class Cart { }\n');
		await write('/plain/notes.txt', 'no git here\n');
	}

	test('CI-198 identity: worktrees and clones of one repository are one project; a folder outside Git is its own', async () => {
		const t = await setup();
		await gitLayout(t.write);
		const fs = fileServiceProjectFs(t.files);
		const main = await identifyProject(fs, '/repo/shop');
		const worktree = await identifyProject(fs, '/wt/shop-fix');
		const clone = await identifyProject(fs, '/copies/shop');
		assert.deepStrictEqual(main, { kind: 'git', keys: ['git-remote:github.com/me/shop', 'git-dir:/repo/shop/.git'], name: 'shop', checkout: '/repo/shop' });
		assert.deepStrictEqual(worktree.keys, main.keys, 'a worktree: the same repository (common git folder and remote)');
		assert.strictEqual(worktree.name, 'shop');
		assert.ok(clone.keys.includes('git-remote:github.com/me/shop') && !JSON.stringify(clone).includes('secret-pw'), 'a clone: the same remote, never the password of the URL');
		assert.deepStrictEqual(await identifyProject(fs, '/plain'), { kind: 'folder', keys: ['folder:/plain'], name: 'plain' });
		const sub = await identifyProject(fs, '/wt/shop-fix/src');
		assert.deepStrictEqual([sub.name, sub.keys[0]], ['src', 'git-remote:github.com/me/shop#src'], 'a folder inside a repository: that part of it');
		assert.strictEqual(normalizeRemote('https://user:tok@GitHub.com/Me/Shop.git/'), 'github.com/me/shop');
		assert.strictEqual(normalizeRemote('ssh://git@host:2222/team/app.git'), 'host:2222/team/app');
	});

	test('CI-198 layout: maps per copy and notes shared by the copies, inside the workspace; nothing in the account folder', async () => {
		const t = await setup();
		await gitLayout(t.write);
		const copyA: ICodingToolContext = { ...t.ctx, allowedFolders: ['/repo/shop'] };
		const copyB: ICodingToolContext = { ...t.ctx, allowedFolders: ['/wt/shop-fix'] };
		const saved = await t.run(SAVE_PROJECT_NOTE_TOOL, { title: 'Tests', text: 'Run npm test in the project folder.' }, copyA);
		assert.deepStrictEqual([saved.success, saved.project, saved.notes_file], [true, 'shop', '/ws/.agents/projects/shop/notes/notes.md']);
		const overviewB = await t.coding.projectOverview(copyB);
		assert.match(overviewB, /PROJECT OVERVIEW: \/wt\/shop-fix/);
		assert.match(overviewB, /\] Tests: Run npm test in the project folder\./, 'the note saved from copy A is in the overview of copy B');
		await t.coding.projectOverview(copyA);
		const requests = t.node.requests.map(r => r.cacheDir);
		assert.ok(requests.includes('/ws/.agents/projects/shop/maps/shop') && requests.includes('/ws/.agents/projects/shop/maps/shop-fix'), requests.join(', '));
		const record = JSON.parse((await t.files.readFile(URI.file('/ws/.agents/projects/shop/project.json'))).value.toString());
		assert.deepStrictEqual([record.name, record.kind, record.keys], ['shop', 'git', ['git-remote:github.com/me/shop', 'git-dir:/repo/shop/.git']]);
		assert.deepStrictEqual(record.copies.map((c: { label: string }) => c.label).sort(), ['shop', 'shop-fix']);
		assert.ok(record.copies.every((c: { lastUsed: string }) => /^\d{4}-\d{2}-\d{2}T/.test(c.lastUsed)));
		// a person opening .agents/projects reads what it is; the maps are not committed
		assert.match((await t.files.readFile(URI.file('/ws/.agents/projects/README.md'))).value.toString(), /^# Code projects \(kept by AnyAgent\)/);
		assert.strictEqual((await t.files.readFile(URI.file('/ws/.agents/projects/.gitignore'))).value.toString().split('\n')[1], '*/maps/');
		assert.strictEqual(await t.files.exists(URI.file('/home/u/.anyagent')), false, 'nothing is written in the account folder');
		// the settings of the copy say where and name the other copy
		assert.deepStrictEqual(await t.map.forWorkspace('/ws').place('/wt/shop-fix'), { projectDir: '/ws/.agents/projects/shop', copyLabel: 'shop-fix', otherCopies: ['/repo/shop'] });
	});

	test('CI-198 names: readable, a clash gets the parent folder name (never a hash); copies whose folder is gone are dropped with their maps', async () => {
		const t = await setup();
		await gitLayout(t.write);
		await t.write('/a/app/x.txt', 'a');
		await t.write('/b/app/x.txt', 'b');
		const fs = fileServiceProjectFs(t.files);
		const now = new Date(Date.UTC(2026, 11, 19));
		const one = await placeProject(fs, '/ws', '/a/app', await identifyProject(fs, '/a/app'), now);
		const two = await placeProject(fs, '/ws', '/b/app', await identifyProject(fs, '/b/app'), now);
		assert.deepStrictEqual([one.name, two.name], ['app', 'app-b']);
		assert.strictEqual((await placeProject(fs, '/ws', '/a/app', await identifyProject(fs, '/a/app'), now)).name, 'app', 'found again by its identity');
		const main = await placeProject(fs, '/ws', '/repo/shop', await identifyProject(fs, '/repo/shop'), now);
		const clone = await placeProject(fs, '/ws', '/copies/shop', await identifyProject(fs, '/copies/shop'), now);
		assert.deepStrictEqual([main.projectDir, clone.projectDir, main.copyLabel, clone.copyLabel], ['/ws/.agents/projects/shop', '/ws/.agents/projects/shop', 'shop', 'shop-copies']);
		const fix = await placeProject(fs, '/ws', '/wt/shop-fix', await identifyProject(fs, '/wt/shop-fix'), now);
		await t.write(`${fix.mapDir}/index.json`, '{}');
		await t.write('/ws/.agents/projects/shop/maps/left-by-hand/index.json', '{}');
		await t.files.del(URI.file('/wt/shop-fix'), { recursive: true });
		const after = await placeProject(fs, '/ws', '/repo/shop', await identifyProject(fs, '/repo/shop'), now);
		assert.deepStrictEqual(after.removedCopies, ['/wt/shop-fix']);
		assert.deepStrictEqual(after.copies.map(c => c.label), ['shop', 'shop-copies']);
		assert.strictEqual(await t.files.exists(URI.file('/ws/.agents/projects/shop/maps/shop-fix')), false, 'the map of the gone copy is removed');
		assert.strictEqual(await t.files.exists(URI.file('/ws/.agents/projects/shop/maps/left-by-hand')), false, 'a map folder no copy owns is removed');
		const names = (await t.files.resolve(URI.file('/ws/.agents/projects'))).children!.map(c => c.name).sort();
		assert.deepStrictEqual(names, ['.gitignore', 'README.md', 'app', 'app-b', 'shop']);
	});

	test('CI-198 migration: old notes move into the workspace (twice is safe), old maps are dropped, unknown ones wait', async () => {
		const t = await setup();
		await gitLayout(t.write);
		const old = '/home/u/.anyagent/accounts/aaaaaaaaaaaaaaaa/project_maps';
		const notes = (folder: string, ...titles: string[]) => formatProjectNotes(folder, titles.map((title, i) => ({ id: `n${i + 1}`, title, text: `About ${title}.`, saved: '2026-12-18' })));
		await t.write(`${old}/Demo-5a64fea06aaf329f/meta.json`, JSON.stringify({ folder: '/ws' }));
		await t.write(`${old}/Demo-5a64fea06aaf329f/notes.md`, notes('/ws', 'Tickets'));
		await t.write(`${old}/Demo-5a64fea06aaf329f/index.json`, '{}');
		await t.write(`${old}/shop-0123456789abcdef/meta.json`, JSON.stringify({ folder: '/repo/shop' }));
		await t.write(`${old}/shop-0123456789abcdef/notes.md`, notes('/repo/shop', 'Build', 'Layout'));
		await t.write(`${old}/cache-only-aaaaaaaaaaaaaaaa/index.json`, '{}');
		await t.write(`${old}/gone-bbbbbbbbbbbbbbbb/notes.md`, notes('/nowhere/gone', 'Old'));
		await t.write('/repo/shop/keep.txt', 'a user file');
		// the first use in the workspace: notes of a folder inside it move, cache-only folders go, the others wait
		await t.coding.projectOverview(t.ctx);
		assert.deepStrictEqual((await t.map.notes('/ws', '/ws')).map(n => n.title), ['Tickets']);
		const left = async () => (await t.files.resolve(URI.file(old))).children!.map(c => c.name).sort();
		assert.deepStrictEqual(await left(), ['gone-bbbbbbbbbbbbbbbb', 'shop-0123456789abcdef']);
		// a run on the repository in this workspace takes its notes in
		await t.coding.projectOverview({ ...t.ctx, allowedFolders: ['/wt/shop-fix'] });
		assert.deepStrictEqual((await t.map.notes('/repo/shop', '/ws')).map(n => [n.id, n.title]), [['n1', 'Build'], ['n2', 'Layout']]);
		assert.deepStrictEqual(await left(), ['gone-bbbbbbbbbbbbbbbb'], 'the folder nobody uses keeps its notes');
		// running again changes nothing and adds no copies of the notes
		const again = await t.node.migrateLegacy({ legacyDir: old, workspaces: ['/ws'] });
		assert.deepStrictEqual([again.moved.length, again.removed.length, again.kept.map(k => k.folder)], [0, 0, ['/nowhere/gone']]);
		await t.write(`${old}/shop-again/meta.json`, JSON.stringify({ folder: '/repo/shop' }));
		await t.write(`${old}/shop-again/notes.md`, notes('/repo/shop', 'Build', 'Layout'));
		await t.coding.projectOverview({ ...t.ctx, allowedFolders: ['/repo/shop'] });
		const fs = fileServiceProjectFs(t.files);
		await t.node.place({ folder: '/repo/shop', workspace: '/ws', legacyDir: old });
		assert.deepStrictEqual((await t.map.notes('/repo/shop', '/ws')).map(n => n.title), ['Build', 'Layout'], 'no note twice');
		assert.strictEqual(await fs.readText('/repo/shop/keep.txt'), 'a user file', 'user files are never touched');
		// when the last old folder goes, the old project_maps folder goes too
		await t.write('/nowhere/gone/x.txt', 'the folder is back, inside a workspace now');
		await t.node.migrateLegacy({ legacyDir: old, workspaces: ['/ws', '/nowhere'] });
		assert.strictEqual(await t.files.exists(URI.file(old)), false);
	});

	test('CI-198 no workspace: the map only in memory, notes refused with a plain sentence, nothing written', async () => {
		const t = await setup();
		const none: ICodingToolContext = { ...t.ctx, workspaceFolder: undefined };
		assert.match(await t.coding.projectOverview(none), /PROJECT OVERVIEW: \/p/);
		const refused = await t.run(SAVE_PROJECT_NOTE_TOOL, { title: 'a', text: 'b' }, none);
		assert.ok(refused.success === false && /Not saved: project notes are kept in the AnyAgent workspace of the run\. Not kept on disk: this run belongs to no AnyAgent workspace/.test(String(refused.error)), String(refused.error));
		// a folder that is not an AnyAgent workspace (no .agents settings, not in the list) counts as none
		const notWs = await t.run(SAVE_PROJECT_NOTE_TOOL, { title: 'a', text: 'b' }, { ...t.ctx, workspaceFolder: '/other' });
		assert.ok(notWs.success === false && /belongs to no AnyAgent workspace/.test(String(notWs.error)));
		assert.ok(t.node.requests.every(r => r.cacheDir === undefined));
		assert.strictEqual(await t.files.exists(URI.file('/ws/.agents/projects')), false);
		assert.strictEqual(await t.files.exists(URI.file('/other/.agents')), false);
		const place = await t.map.forWorkspace(undefined).place('/p');
		assert.ok(place.projectDir === undefined && /kept in memory only/.test(projectPlaceLine(place)));
	});

	test('CI-198 a workspace mapped as a folder leaves out its own .agents/projects', async () => {
		const t = await setup();
		await t.write('/ws/README.md', '# Workspace\n');
		await t.write('/ws/.agents/projects/shop/maps/shop/map.md', '# big map');
		await t.write('/ws/.agents/projects/shop/notes/notes.md', '# notes');
		await t.write('/ws/.agents/memory/a.md', 'memory');
		const text = await t.map.overview({ allowedFolders: ['/ws'], permissions: ['files.read'], workspaceFolder: '/ws' });
		assert.match(text, /PROJECT OVERVIEW: \/ws/);
		const index = t.node.held.get('/ws')!;
		assert.ok(index.files.every(f => !f.p.startsWith('.agents/projects/')), index.files.map(f => f.p).join(', '));
		assert.ok(index.files.some(f => f.p === '.agents/memory/a.md'));
	});
});
