/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

// (the real disk and the real ripgrep)
/* eslint-disable local/code-import-patterns, local/code-layering */
import assert from 'assert';
import * as fs from 'fs';
import { tmpdir } from 'os';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Emitter } from '../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { dirname, join } from '../../../../../base/common/path.js';
import { isWindows } from '../../../../../base/common/platform.js';
import { URI } from '../../../../../base/common/uri.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IEnvironmentService } from '../../../../../platform/environment/common/environment.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { DiskFileSystemProvider } from '../../../../../platform/files/node/diskFileSystemProvider.js';
import { ILocalGitService } from '../../../../../platform/git/common/localGitService.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { ISecretStorageService } from '../../../../../platform/secrets/common/secrets.js';
import { TestSecretStorageService } from '../../../../../platform/secrets/test/common/testSecretStorageService.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { IPathService } from '../../../../services/path/common/pathService.js';
import { ISearchComplete, ISearchService, ISerializedFileMatch, ITextQuery } from '../../../../services/search/common/search.js';
import { TextSearchEngineAdapter } from '../../../../services/search/node/textSearchAdapter.js';
import { TestStorageService } from '../../../../test/common/workbenchTestServices.js';
import { IAnyAgentIdentityChange, IAnyAgentIdentityService } from '../../../accountManagement/common/anyagentIdentity.js';
import { resetCurrentAnyAgentAccountForTests, setCurrentAnyAgentAccount } from '../../../customModules/common/anyagentAccountData.js';
import { AgentPermissionsService, IAgentPermissionsService } from '../../browser/agentPermissionsService.js';
import { CodingToolsService } from '../../browser/codingToolsService.js';
import { globMeantBy, goesOverLines, patternsMeantBy } from '../../common/searchedText.js';

/** The search the extension host runs for the window, with the real ripgrep. */
async function ripgrep(query: ITextQuery, token = CancellationToken.None): Promise<ISearchComplete> {
	const results: ISerializedFileMatch[] = [];
	const done = await new TextSearchEngineAdapter(query).search(token, found => results.push(...found), () => { });
	return { results: results.map(({ path, results }) => ({ resource: URI.file(path!), results })), limitHit: done.limitHit, messages: [] };
}

(isWindows ? suite.skip : suite)('AI-56 a search finds what is there', function () {
	// (the search engine itself keeps a listener on a token that is over)
	const store = new DisposableStore();
	this.timeout(60_000);
	let top: string;
	let root: string;

	setup(() => {
		setCurrentAnyAgentAccount('aaaaaaaaaaaaaaaa');
		top = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'ai56-')));
		root = join(top, 'p');
		const files: Record<string, string> = {
			'src/door.ts': 'export function openDoor() {\n\treturn close(1);\n}\nconst a = b || c;\n',
			'src/deep/er/door.ts': 'openDoor();\n',
			'src/deep/a [1]{x}.ts': 'openDoor();\n',
			'src/deep/a (1)(x).ts': 'openDoor(); // beside it\n',
			'src/style.css': '.door { }\n',
			'src/run.log': 'openDoor failed\n',
			'top.ts': 'let kind: string | undefined;\n',
			'made/gen.ts': 'openDoor(); generated();\n',
			'node_modules/m/door.ts': 'openDoor();\n',
			'.env': 'KEY=openDoor\n',
			'.gitignore': 'made/\n*.log\n',
			'Vault/plan.ts': 'openDoor();\n',
			'src/out': 'openDoor, seen\n',
			'src/Cafe\u0301.txt': 'openDoor, seen\n',
			'src/app.php': 'use App\\Models\\User;\r\nclass A {\r\n}\r\n',
			'made/big.js': 'needle\n'.repeat(20)
		};
		for (const [f, text] of [...Object.entries(files).map(([f, t]) => [join(root, f), t]), [join(top, 'elsewhere/x.ts'), 'openDoor();\n']]) {
			fs.mkdirSync(dirname(f), { recursive: true });
			fs.writeFileSync(f, text);
		}
		// (git ignores something only in a repository)
		fs.mkdirSync(join(root, '.git'));
		fs.symlinkSync(join(top, 'elsewhere'), join(root, 'src/link'));
		fs.symlinkSync(join(root, 'Vault'), join(root, 'src/linkvault'));
		fs.symlinkSync(join(root, '.env'), join(root, 'src/linkenv.txt'));
	});
	teardown(() => {
		store.clear();
		fs.rmSync(top, { recursive: true, force: true });
		resetCurrentAnyAgentAccountForTests();
	});

	async function tool(search?: (query: ITextQuery, token?: CancellationToken) => Promise<ISearchComplete>) {
		const files = store.add(new FileService(new NullLogService()));
		store.add(files.registerProvider(Schemas.file, store.add(new DiskFileSystemProvider(new NullLogService()))));
		const asked: string[] = [];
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
			inst.stub(ISearchService, { textSearch: (q: ITextQuery, t?: CancellationToken) => { asked.push(q.contentPattern.pattern); return search(q, t); } } as unknown as ISearchService);
		}
		const permissions = store.add(inst.createInstance(AgentPermissionsService));
		inst.stub(IAgentPermissionsService, permissions);
		const coding = inst.createInstance(CodingToolsService);
		const run = (tool: string, args: Record<string, unknown>) => coding.run(`anyagent_${tool}`, args, { allowedFolders: [root], permissions: ['files.read'], who: 'this AI Agent', whereToAdd: 'w' }, CancellationToken.None);
		const find = async (args: Record<string, unknown>) => {
			asked.length = 0;
			const r = await run('search_files', args);
			const data = JSON.parse(r.text) as { success: boolean; error?: string; folder: string; file?: string; engine: string; matches: string[]; total_matches: number; note?: string };
			return { ...data, matches: [...data.matches ?? []].sort(), leftOut: r.leftOut };
		};
		return { find, run, permissions, asked };
	}

	for (const [title, search] of [['ripgrep', ripgrep], ['no search service', undefined], ['a search that fails', async () => { throw new Error('no'); }]] as const) {
		const ignores = search === ripgrep;

		test(`${title}: a file given as the folder is searched, and only this file`, async () => {
			const { find } = await tool(search);
			const one = await find({ folder: 'src/door.ts', query: 'opendoor' });
			assert.deepStrictEqual([one.folder, one.file, one.matches, one.total_matches, one.note], [join(root, 'src'), join(root, 'src/door.ts'), ['door.ts:1: export function openDoor() {'], 1, undefined]);
			// a glob beside it says nothing more; signs of a glob in the name are only signs; git ignores the log, but it was asked for
			assert.deepStrictEqual((await find({ folder: join(root, 'src/door.ts'), query: 'close(1)', glob: '*.css' })).matches, ['door.ts:2: \treturn close(1);']);
			assert.deepStrictEqual((await find({ folder: 'src/deep/a [1]{x}.ts', query: 'openDoor' })).matches, ['a [1]{x}.ts:1: openDoor();']);
			assert.deepStrictEqual((await find({ folder: 'src/run.log', query: '^open.*failed$', is_regex: true })).matches, ['run.log:1: openDoor failed']);
			// (a file with the name of a folder that is skipped, and a letter that is stored in two parts)
			assert.deepStrictEqual((await find({ folder: 'src/out', query: 'openDoor' })).matches, ['out:1: openDoor, seen']);
			assert.strictEqual((await find({ folder: 'src/Caf\u00e9.txt', query: 'openDoor' })).total_matches, 1);
			const none = await find({ folder: 'src/door.ts', query: 'window' });
			assert.deepStrictEqual([none.success, none.total_matches, none.note], [true, 0, 'No matches. Searched for this text in this one file.']);
		});

		test(`${title}: a name without a folder is looked for at any depth`, async () => {
			const { find } = await tool(search);
			assert.deepStrictEqual((await find({ query: 'openDoor', glob: 'door.ts' })).matches, ['src/deep/er/door.ts:1: openDoor();', 'src/door.ts:1: export function openDoor() {']);
			assert.deepStrictEqual((await find({ query: 'door', glob: '*.{css,md}' })).matches, ['src/style.css:1: .door { }']);
			assert.deepStrictEqual((await find({ query: 'openDoor', glob: '{door,plan}.ts', folder: 'src/deep' })).matches, ['er/door.ts:1: openDoor();']);
			assert.deepStrictEqual((await find({ query: 'openDoor', glob: './src/*.ts' })).matches, ['src/door.ts:1: export function openDoor() {']);
			const none = await find({ query: 'openDoor', glob: '*.css' });
			assert.deepStrictEqual(none.note, `No matches. Searched for this text in the files that fit "**/*.css" in this folder and below. ${ignores ? 'What git ignores (unless the glob fits its name) and links' : 'Links'} are left out.`);
		});

		test(`${title}: a text that is nowhere as it is written is looked for as a pattern, and the answer says so`, async () => {
			const { find } = await tool(search);
			const said = 'This text was not found as it is written. These are the matches for it as a regular expression (is_regex: true).';
			const choice = await find({ query: 'close|nothing|openDoor\\(', folder: 'src/door.ts' });
			assert.deepStrictEqual([choice.matches, choice.note], [['door.ts:1: export function openDoor() {', 'door.ts:2: \treturn close(1);'], said]);
			assert.deepStrictEqual((await find({ query: 'nothing\\|close', folder: 'src' })).matches, ['door.ts:2: \treturn close(1);']);
			assert.deepStrictEqual((await find({ query: 'open.*\\(\\) \\{' })).matches, ['src/door.ts:1: export function openDoor() {']);
			// not a regular expression: its parts, as they are
			assert.deepStrictEqual((await find({ query: 'close(|window(' })).matches, ['src/door.ts:2: \treturn close(1);']);
			// what is there as it is written stays as it is
			const or = await find({ query: 'b || c' });
			assert.deepStrictEqual([or.matches, or.note], [['src/door.ts:4: const a = b || c;'], undefined]);
			const union = await find({ query: 'string | undefined' });
			assert.deepStrictEqual([union.matches, union.note], [['top.ts:1: let kind: string | undefined;'], undefined]);
			assert.strictEqual((await find({ query: 'number | undefined' })).total_matches, 0);
			const none = await find({ query: 'window|curtain', folder: 'src' });
			assert.match(none.note!, /^No matches\. Searched for this text, and for it as a regular expression in the files in this folder and below/);
			assert.match((await find({ query: 'window|curtain', is_regex: true })).note!, /^No matches\. Searched for this regular expression in the files in this folder/);
		});

		test(`${title}: what is protected stays unseen, by whatever name`, async () => {
			const { find, run, permissions } = await tool(search);
			await permissions.addEntry(join(root, 'Vault'));
			for (const path of ['.env', 'Vault/plan.ts', join(top, 'elsewhere/x.ts')]) {
				const [read, found] = [await run('read_file', { path }), await run('search_files', { folder: path, query: 'open|KEY' })];
				assert.deepStrictEqual([found.isError, found.ask?.kind, /openDoor/.test(found.text)], [read.isError, read.ask?.kind, false], `${path}: ${found.text}`);
			}
			const all = await find({ query: 'KEY=|openDoor\\(\\);', glob: '{.env,plan.ts,door.ts}' });
			assert.deepStrictEqual([all.matches, all.leftOut?.length], [['src/deep/er/door.ts:1: openDoor();'], 2]);
		});

		test(`${title}: a link in the project shows nothing that may not be read`, async () => {
			const { find, permissions } = await tool(search);
			await permissions.addEntry(join(root, 'Vault'));
			for (const args of [{ query: 'openDoor' }, { query: 'openDoor', glob: '*.{ts,txt}' }, { query: 'nothing|openDoor' }]) {
				const { matches } = await find({ ...args, folder: 'src' });
				assert.deepStrictEqual([matches.length > 2, matches.filter(m => /link|Vault|KEY/.test(m))], [true, []], JSON.stringify(args));
			}
		});

		test(`${title}: every file is no glob, several lines are one text`, async () => {
			const { find } = await tool(search);
			assert.strictEqual((await find({ query: 'needle', glob: '*' })).total_matches, ignores ? 0 : 20);
			for (const query of ['class A {\n}', 'openDoor() {\n\treturn close(1);\n}']) {
				assert.match((await find({ query, folder: 'src' })).matches.join(), /:[12]: (?:class A|export function openDoor)?/, query);
				assert.strictEqual((await find({ query, folder: 'src' })).total_matches, 1, query);
			}
			assert.strictEqual((await find({ query: 'class A \\{\\n\\}', is_regex: true, folder: 'src/app.php' })).total_matches, 1);
		});

		test(`${title}: a pattern with "the rest of the line" finds each line, and a pattern over lines each place`, async () => {
			const { find } = await tool(search);
			fs.writeFileSync(join(root, 'src/set.ts'), Array.from({ length: 40 }, (_, i) => `export const SET_${i} = ${i};\n`).join(''));
			fs.writeFileSync(join(root, 'src/car.py'), 'import os\n\n\nclass Car:\n    def go(self):\n        pass\n\n    def stop(self):\n        pass\n');
			const each = await find({ query: '^export\\s+const\\s+[^\\n]+', is_regex: true, folder: 'src' });
			assert.deepStrictEqual([each.total_matches, each.matches.includes('set.ts:40: export const SET_39 = 39;')], [40, true]);
			assert.deepStrictEqual((await find({ query: '^\\s*(class|def)\\s+\\w+[^\\n]*:', is_regex: true, folder: 'src' })).matches, ['car.py:4: class Car:', 'car.py:5:     def go(self):', 'car.py:8:     def stop(self):']);
			// (these go over the end of a line: what touches is one match for ripgrep)
			const pairs = await find({ query: '^\\s*export const SET_\\d*[02468] [^\\n]*\\n[^\\n]*;\\n', is_regex: true, folder: 'src' });
			assert.deepStrictEqual([pairs.total_matches, pairs.matches.includes('set.ts:39: export const SET_38 = 38;\nexport const SET_39 = 39;')], [20, true], pairs.matches[0]);
			assert.deepStrictEqual((await find({ query: '\\n+    def stop', is_regex: true, folder: 'src' })).matches, ['car.py:6:         pass\n\n    def stop(self):']);
		});

		test(`${title}: a file that is no text is said to be none`, async () => {
			const { find } = await tool(search);
			fs.writeFileSync(join(root, 'src/server.dat'), 'start\nopenDoor\0\0\0\nopenDoor\n');
			assert.strictEqual((await find({ query: 'openDoor', folder: 'src/server.dat' })).note, 'Nothing was searched: this is a binary file, not text.');
			assert.match((await find({ query: 'nowhere', folder: 'src/style.css' })).note!, /^No matches\. Searched for this text in this one file\./);
		});

		test(`${title}: a folder that is not there is said`, async () => {
			const { find } = await tool(search);
			const gone = await find({ query: 'x', folder: 'src/none' });
			assert.deepStrictEqual([gone.success, gone.error], [false, 'The folder "src/none" does not exist.']);
		});
	}

	test('ripgrep is asked a second time only when the first gave nothing', async () => {
		const { find, asked } = await tool(ripgrep);
		await find({ query: 'b || c' });
		assert.deepStrictEqual(asked, ['b || c']);
		await find({ query: 'nothing' });
		assert.deepStrictEqual(asked, ['nothing']);
		await find({ query: 'close|window' });
		assert.deepStrictEqual(asked, ['close|window', 'close|window']);
		// what ripgrep does not read as a pattern was a text: no file is read one by one for that
		const php = await find({ query: 'App\\Models\\Zork' });
		assert.deepStrictEqual([php.engine, asked, php.note], ['ripgrep', ['App\\Models\\Zork', 'App\\Models\\Zork'], 'No matches. Searched for this text in the files in this folder and below. What git ignores and links are left out.']);
	});

	test('more lines than are looked for: the number is not said as if it were the whole', async () => {
		const { find } = await tool(ripgrep);
		fs.writeFileSync(join(root, 'many.txt'), 'needle\n'.repeat(3000));
		fs.writeFileSync(join(root, 'wide.csv'), `${'yes,'.repeat(50)}\n`.repeat(100));
		const many = await find({ query: 'needle', folder: 'many.txt' });
		assert.deepStrictEqual([many.total_matches, many.note], [600, 'The search stopped at its limit: at least 600 lines match, maybe more. Narrow the query, the folder or the glob.']);
		assert.match((await find({ query: 'yes', folder: 'wide.csv' })).note ?? '', /^The search stopped at its limit: at least \d+ lines match, maybe more\./);
	});

	test('that a protected folder has many matches is not told', async () => {
		const { find, permissions } = await tool(ripgrep);
		for (const [folder, text] of [['Contracts', 'ACME'], ['app/[secret]', 'Beta']]) {
			fs.mkdirSync(join(root, folder), { recursive: true });
			fs.writeFileSync(join(root, folder, 'list.csv'), `${text} Corp\n`.repeat(800));
			await permissions.addEntry(join(root, folder));
		}
		const nowhere = await find({ query: 'Nowhere Corp' });
		for (const query of ['ACME Corp', 'Beta Corp']) {
			const r = await find({ query });
			assert.deepStrictEqual([r.total_matches, r.note], [0, nowhere.note], query);
		}
	});

	test('what goes over the end of a line', () => {
		const over = (query: string) => goesOverLines(query, true);
		assert.deepStrictEqual(['a\\nb', '\\r\\n', '[\\s\\n]x', '[^\\n]*\\n', 'a\nb'].map(over), Array(5).fill(true));
		assert.deepStrictEqual(['[^\\n]*', 'x[^\\r\\n]+;', '[^\\]\\n]', 'C:\\\\new', 'a.b'].map(over), Array(5).fill(false));
		assert.deepStrictEqual([goesOverLines('a\\nb', false), goesOverLines('a\nb', false)], [false, true]);
	});

	test('what a text may have been meant as', () => {
		assert.deepStrictEqual(patternsMeantBy('a.b|c'), ['a.b|c', 'a\\.b|c']);
		assert.deepStrictEqual(patternsMeantBy('open\\|close'), ['open|close']);
		assert.deepStrictEqual(patternsMeantBy('open(|close('), ['open\\(|close\\(']);
		assert.deepStrictEqual(patternsMeantBy('a|'), []);
		assert.deepStrictEqual(patternsMeantBy('|a|b'), ['a|b']);
		assert.deepStrictEqual(patternsMeantBy('x*|y*'), ['x\\*|y\\*']);
		assert.deepStrictEqual(patternsMeantBy('\\bopen\\b'), ['\\bopen\\b']);
		assert.deepStrictEqual(patternsMeantBy('^import '), ['^import ']);
		for (const text of ['a || b', 'string | undefined', 'openDoor()', 'a.b', 'price: 5$', '[x]', '|', '||', '.*']) {
			assert.deepStrictEqual(patternsMeantBy(text), [], text);
		}
		assert.deepStrictEqual(['*.ts', './*.ts', 'src/*.ts', '**/*.ts', '*', '**', '**/*', '*.*', './', 'b*', '.env*'].map(globMeantBy), ['**/*.ts', '*.ts', 'src/*.ts', '**/*.ts', ...Array(5).fill(undefined), '**/b*', '**/.env*']);
	});
});
