/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../../../base/common/async.js';
import { VSBuffer } from '../../../../../../base/common/buffer.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../../base/common/cancellation.js';
import { Emitter } from '../../../../../../base/common/event.js';
import { Schemas } from '../../../../../../base/common/network.js';
import { isWindows } from '../../../../../../base/common/platform.js';
import { env } from '../../../../../../base/common/process.js';
import { URI } from '../../../../../../base/common/uri.js';
import { runWithFakedTimers } from '../../../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IEnvironmentService } from '../../../../../../platform/environment/common/environment.js';
import { FileService } from '../../../../../../platform/files/common/fileService.js';
import { IFileService } from '../../../../../../platform/files/common/files.js';
import { InMemoryFileSystemProvider } from '../../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILogService, NullLogService } from '../../../../../../platform/log/common/log.js';
import { IMapFile, IProjectIndex } from '../../../../../../platform/projectMap/common/projectMapIndex.js';
import { IReferenceQuery, resolveReferences } from '../../../../../../platform/projectMap/common/projectReferences.js';
import { ISecretStorageService } from '../../../../../../platform/secrets/common/secrets.js';
import { TestSecretStorageService } from '../../../../../../platform/secrets/test/common/testSecretStorageService.js';
import { IStorageService } from '../../../../../../platform/storage/common/storage.js';
import { IWorkspaceContextService } from '../../../../../../platform/workspace/common/workspace.js';
import { IPathService } from '../../../../../services/path/common/pathService.js';
import { TestStorageService } from '../../../../../test/common/workbenchTestServices.js';
import { IAnyAgentIdentityChange, IAnyAgentIdentityService } from '../../../../accountManagement/common/anyagentIdentity.js';
import { resetCurrentAnyAgentAccountForTests, setCurrentAnyAgentAccount } from '../../../../customModules/common/anyagentAccountData.js';
import { ticketReadForAi } from '../../../../workspacesExplorer/common/ticketOverview.js';
import { AgentPermissionsService, IAgentPermissionsService } from '../../../browser/agentPermissionsService.js';
import { CodingToolsService, ICodingAsk } from '../../../browser/codingToolsService.js';
import { IJobKnowledgeDeps, jobKnowledge } from '../../../browser/orchestration/jobKnowledge.js';
import { refusalResultFor } from '../../../common/aiAgentAccessRefusal.js';
import { ICodingToolContext, SEARCH_FILES_TOOL } from '../../../common/codingTools.js';
import { intakeRequest } from '../../../common/orchestration/jobPrompts.js';

const { None } = CancellationToken;
const NO_FILE = 'there is no such file';
const NOT_FREE = 'its text is not shown, because this run cannot read it without the user\'s OK';

/** What anyagent_get_ticket_data gives for a ticket. */
const ticket = (id: string, title: string, status: string, o: Record<string, unknown> = {}) => ({
	workspace_id: 'DEMO-0000', ticket_id: id, ticket_path: id, ticket_type: 'task', title, description: '', status, children: [], self_defined_data: {},
	links: { link_to: 'None', linked_by: 'None', depends_on: 'None' }, schema_definition: null, ...o
});

/** The file tools are the real ones, on files in memory. */
suite('AI-07 what a host knows without a model', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	teardown(() => resetCurrentAnyAgentAccountForTests());

	async function setup(files: Record<string, string>, o: Partial<IJobKnowledgeDeps> & { readonly tickets?: readonly ReturnType<typeof ticket>[]; readonly ctx?: Partial<ICodingToolContext> } = {}) {
		setCurrentAnyAgentAccount('aaaaaaaaaaaaaaaa');
		const service = store.add(new FileService(new NullLogService()));
		store.add(service.registerProvider(Schemas.file, store.add(new InMemoryFileSystemProvider())));
		for (const [path, text] of Object.entries({ '/p/.keep': '', ...files })) {
			await service.writeFile(URI.file(path), VSBuffer.fromString(text));
		}
		const inst = store.add(new TestInstantiationService());
		inst.stub(IFileService, service);
		inst.stub(ILogService, new NullLogService());
		inst.stub(IStorageService, store.add(new TestStorageService()));
		inst.stub(ISecretStorageService, new TestSecretStorageService());
		inst.stub(IConfigurationService, new TestConfigurationService());
		inst.stub(IPathService, { userHome: (x?: { preferLocal: boolean }) => x?.preferLocal ? URI.file('/home/u') : Promise.resolve(URI.file('/home/u')) } as unknown as IPathService);
		inst.stub(IAnyAgentIdentityService, { identityState: 'signedIn', identity: undefined, onDidChangeIdentity: store.add(new Emitter<IAnyAgentIdentityChange>()).event } as unknown as IAnyAgentIdentityService);
		inst.stub(IWorkspaceContextService, { getWorkspace: () => ({ folders: [] }) } as unknown as IWorkspaceContextService);
		inst.stub(IEnvironmentService, { userRoamingDataHome: URI.file('/home/u/appdata/User') } as unknown as IEnvironmentService);
		const permissions = store.add(inst.createInstance(AgentPermissionsService));
		inst.stub(IAgentPermissionsService, permissions);
		const coding = inst.createInstance(CodingToolsService);
		const asked: ICodingAsk[] = [];
		const ticketsRead: string[] = [];
		const { tickets, ctx, ...deps } = o;
		const knowledge = (request: string, more: Partial<IJobKnowledgeDeps> = {}) => jobKnowledge({
			request,
			files: {
				run: async (...args) => {
					const r = await coding.run(...args);
					if (r.ask) {
						asked.push(r.ask);
					}
					return r;
				},
				context: () => ({ allowedFolders: ['/p'], permissions: ['files.read'], who: 'this AI Agent', whereToAdd: 'the card', protectedWaitMs: 10_000, ...ctx })
			},
			readTicket: async ({ ticket_id, field_path }) => {
				ticketsRead.push(field_path ? `${ticket_id} ${field_path}` : ticket_id);
				const t = tickets?.find(x => x.ticket_id === ticket_id);
				if (!t) {
					return { text: JSON.stringify({ error: `Workspace '' not found.` }), isError: true };
				}
				const value = field_path === '/Description' ? t.description : (t.self_defined_data as Record<string, unknown>)[field_path?.replace('/Custom/', '') ?? ''];
				return { text: JSON.stringify(field_path ? { ticket_id, field_path, value } : ticketReadForAi(t)), isError: false };
			},
			...deps, ...more
		});
		const gather = (request: string, more?: Partial<IJobKnowledgeDeps>) => knowledge(request, more).gather(None);
		return { service, permissions, knowledge, gather, asked, ticketsRead };
	}

	/** What the Planner reads of it. */
	const known = (sources: Awaited<ReturnType<ReturnType<typeof jobKnowledge>['gather']>>) => intakeRequest({ request: 'x', known: sources }).split(/=== WHAT IS KNOWN[^\n]*===\n/)[1]?.replace(/\n\nPlan it now[^]*$/, '');

	suite('for the plan', () => {
		test('tickets, files and the project in the form the prompt was measured with', async () => {
			const { gather, ticketsRead } = await setup({ '/p/docs/todo.md': '# To do\n- [ ] Search\n' }, {
				tickets: [
					ticket('DEMO-0100', 'Launch of version 3', 'In Progress', {
						description: 'Everything that has to be ready.', children: [{ ticket_id: 'DEMO-0101', title: 'Price page', status: 'Done' }, { ticket_id: 'DEMO-0102', title: 'Press text', status: 'Todo' }],
						links: { depends_on: 'DEMO-0090, DEMO-0091' }
					}),
					ticket('DEMO-0090', 'New logo', 'Done')
				],
				overview: async () => '=== PROJECT OVERVIEW (made by AnyAgent from the files of your folders; you do not need to find this out again) ===\nPROJECT OVERVIEW: /p\nSize: 3 files\nFacts earlier runs learned about this code are Workspace memories of type "project" (in the memory list, when you can read memory).'
			});
			assert.strictEqual(known(await gather('Do DEMO-0100 and work through docs/todo.md.')), [
				'--- Ticket DEMO-0100 "Launch of version 3" (In Progress) ---\nEverything that has to be ready.\nChild tickets: DEMO-0101 "Price page" (Done), DEMO-0102 "Press text" (Todo)\nDepends on: DEMO-0090 "New logo" (Done), DEMO-0091',
				'--- File docs/todo.md ---\n# To do\n- [ ] Search',
				'--- The project ---\nPROJECT OVERVIEW: /p\nSize: 3 files'
			].join('\n\n'));
			assert.deepStrictEqual(ticketsRead, ['DEMO-0100', 'DEMO-0090', 'DEMO-0091']);
			// (a ticket that is named and needed is read once)
			await gather('Do DEMO-0100 and DEMO-0090.');
			assert.deepStrictEqual(ticketsRead.slice(3).sort(), ['DEMO-0090', 'DEMO-0091', 'DEMO-0100']);
		});

		test('a request that names nothing: only the project; nothing at all: no entry', async () => {
			const { gather, ticketsRead } = await setup({}, { overview: async () => 'PROJECT OVERVIEW: /p' });
			assert.deepStrictEqual(await gather('Use ISO-8601 dates with Node.js, see https://example.com/readme.md.'), [{ kind: 'project', name: 'The project', text: 'PROJECT OVERVIEW: /p' }]);
			assert.deepStrictEqual(await gather('hi', { overview: async () => { throw new Error('no map'); } }), []);
			assert.deepStrictEqual(ticketsRead, []);
		});

		test('AI-13: what things are called in AnyAgent stands first, also when nothing else is known', async () => {
			const { gather } = await setup({}, { overview: async () => 'PROJECT OVERVIEW: /p' });
			const terms = { kind: 'terms', name: 'Where the work is done: AnyAgent', text: 'A flow is a Workflow ticket.' };
			assert.deepStrictEqual(await gather('hi', { terms: 'A flow is a Workflow ticket.' }), [terms, { kind: 'project', name: 'The project', text: 'PROJECT OVERVIEW: /p' }]);
			assert.deepStrictEqual(await gather('hi', { terms: 'A flow is a Workflow ticket.', overview: undefined }), [terms]);
		});

		test('what is not there, or may not be read, is told, with the same words for every closed place; nobody is asked', async () => {
			const { gather, permissions } = await setup({ '/other/o.md': 'OTHER', '/p/closed/plan.md': 'PLAN', '/p/img/logo.png': 'a\u0000b', '/p/data/x.md': 'DATA', '/p/ok.md': '' }, { ctx: { protectedFolders: ['/p/data'] } });
			assert.strictEqual(await permissions.addEntry('/p/closed', '/p'), '');
			const request = 'Do DEMO-0404 and DEMO-0405. Read out/letter.md, /other/o.md, closed/plan.md, data/x.md, ok.md and img/logo.png.';
			assert.deepStrictEqual(await gather(request), [
				{ kind: 'file', name: 'ok.md', text: '(The file is empty.)' },
				{
					kind: 'project', name: 'Named, but not shown here', text: [
						'- DEMO-0404, DEMO-0405: there is no such ticket',
						`- out/letter.md: ${NO_FILE}`,
						`- /other/o.md, closed/plan.md, data/x.md: ${NOT_FREE}`,
						'- img/logo.png: it is there, but it is not a text'
					].join('\n')
				}
			]);
		});

		test('a run without folders, without the permission to read, without these tools', async () => {
			const refused = refusalResultFor({ whereToAdd: 'the card' }, { kind: 'permission', missing: 'tickets.read', whereToAdd: 'the card', error: 'Not run.' });
			for (const [o, tickets, files] of [
				[{ ctx: { allowedFolders: [] } }, 'there is no such ticket', NOT_FREE],
				[{ ctx: { permissions: [] }, readTicket: async () => ({ text: refused, isError: true }) }, 'this run may not read tickets', 'this run may not read files'],
				[{ files: undefined, readTicket: undefined }, 'this run may not read tickets', 'this run may not read files'],
				[{ readTicket: async () => { throw new Error('disk error'); } }, 'it could not be read (disk error)', NO_FILE]
			] as const) {
				const { gather, knowledge } = await setup({}, o);
				assert.deepStrictEqual((await gather('Do DEMO-0404, see a.md')).map(s => s.text), [`- DEMO-0404: ${tickets}\n- a.md: ${files}`]);
				assert.deepStrictEqual(await knowledge('x').testsOf(['a.ts'], None), { files: [], commands: [] });
			}
		});

		test('a protected place stays out also when the user allowed it for the work', async () => {
			const { gather, knowledge, permissions } = await setup({ '/p/closed/plan.md': 'PLAN' });
			await permissions.addEntry('/p/closed', '/p');
			assert.strictEqual(await permissions.setPin('482913', '482913'), '');
			assert.strictEqual(await permissions.verifyPin('482913'), '');
			assert.strictEqual(await permissions.allowProtected((await permissions.protectedHit('/p/closed/plan.md', ['/p'], 'test'))!, '15m', 'test'), true);
			assert.deepStrictEqual((await gather('Do closed/plan.md')).map(s => s.text), [`- closed/plan.md: ${NOT_FREE}`]);
			// (its test cases need it: the work is in it)
			assert.strictEqual(await knowledge('x').readFile('closed/plan.md', None), 'PLAN');
		});

		test('a file in another folder of the run, by its whole path, without its folder, with a slip in its name', async () => {
			const files = { '/p/docs/a.md': 'A', '/q/b.md': 'B', '/w/c.md': 'C', '/p/src/deep/d.ts': 'D', '/p/docs/release.md': 'R' };
			const index = { folder: '/p', files: [{ p: 'docs/a.md' }, { p: 'src/deep/d.ts' }, { p: 'docs/release.md' }] as unknown as IMapFile[] } as unknown as IProjectIndex;
			const { gather } = await setup(files, { ctx: { allowedFolders: ['/p', '/q'], readFolders: ['/w'] }, findFiles: async query => [resolveReferences(index, query, new Map())] });
			assert.deepStrictEqual(await gather('See /p/docs/a.md, ./docs/a.md, b.md, c.md, deep/d.ts and docs/relaese.md.'), [
				{ kind: 'file', name: 'docs/a.md', text: 'A' },
				{ kind: 'file', name: '/q/b.md', text: 'B' },
				{ kind: 'file', name: '/w/c.md', text: 'C' },
				// (no document: the Verifier reads it as it is then, not as it was)
				{ kind: 'project', name: 'File src/deep/d.ts', text: 'D' },
				{ kind: 'project', name: 'Named, but not shown here', text: `- docs/relaese.md: ${NO_FILE} (the nearest one is docs/release.md)` }
			]);

			// AI-39: a folder that is not searched (its map is still being built, a place for temporary files): nobody knows that there is none
			const partly = await setup(files, { findFiles: async query => [resolveReferences(index, query, new Map()), { folder: '/big', knows: 'none', paths: [], names: [] }] });
			assert.deepStrictEqual((await partly.gather('See docs/relaese.md and no.md.')).map(x => x.text), [
				'- docs/relaese.md: it is not at the place named, and not every folder could be searched for it (the nearest one is docs/release.md)\n- no.md: it is not at the place named, and not every folder could be searched for it'
			]);
		});

		test('AI-39: names that are not where they say are looked up once, all together, and only then', async () => {
			const files = { '/p/docs/a.md': 'A', '/p/src/deep/d.ts': 'D' };
			const index = { folder: '/p', files: Object.keys(files).map(f => ({ p: f.slice(3) })) as unknown as IMapFile[] } as unknown as IProjectIndex;
			const asked: IReferenceQuery[] = [];
			const { gather } = await setup(files, { findFiles: async query => { asked.push(query); return [resolveReferences(index, query, new Map())]; } });
			await gather('See docs/a.md.');
			assert.strictEqual(asked.length, 0);
			assert.deepStrictEqual((await gather('Read docs/a.md, write ./src/x1.ts, src/x2.ts and /q/x3.ts, change deep/d.ts.')).map(x => x.name), ['docs/a.md', 'File src/deep/d.ts', 'Named, but not shown here']);
			assert.deepStrictEqual([asked.length, asked[0].before], [1, true]);
			assert.deepStrictEqual(asked[0].paths.map(p => p.path).filter(p => !p.startsWith('docs/')).sort(), ['deep/d.ts', 'src/x1.ts', 'src/x2.ts']);
		});

		test('a name in a Chinese sentence without spaces', async () => {
			// allow-any-unicode-next-line
			const { gather } = await setup({ '/p/docs/改版说明.md': '一', '/p/计划.md': '二', '/p/docs/spec.md': '三' });
			// allow-any-unicode-next-line
			assert.deepStrictEqual((await gather('请按docs/改版说明.md做，再看看计划.md，最后对照docs/spec.md检查。')).map(s => [s.name, s.text]), [['docs/改版说明.md', '一'], ['计划.md', '二'], ['docs/spec.md', '三']]);
			// allow-any-unicode-next-line
			assert.deepStrictEqual((await gather('请写docs/new.md。')).map(s => s.text), [`- docs/new.md: ${NO_FILE}`]);
		});

		test('what a ticket says in its cards, and when it is done', async () => {
			const { gather } = await setup({}, {
				tickets: [ticket('DEMO-0007', 'Weather', 'Todo', {
					description: 'A service.',
					self_defined_data: {
						Requirement: 'Temperature and text', Empty: '', Urgent: 'true',
						Run: JSON.stringify({ agentGoal: 'Write getWeather(city)', targetModel: 'm' }), Build: JSON.stringify({ shellScript: 'make' }),
						Result: JSON.stringify({ checkLastResult: { passed: false } })
					},
					schema_definition: {
						fields: [
							{ id: 'r', label: 'Result', type: 'check', checkValue: '{Build}', checkCriteria: { conditions: [{ op: 'contains', value: '0 failed' }] } },
							{ id: 't', label: 'Run', type: 'ai_agent', agentGoal: 'The goal of the template' }, { id: 'l', label: 'Later', type: 'ai_agent', agentGoal: 'Send it' }, { id: 's', label: 'Script', type: 'shell' },
							{ id: 'n', label: 'Count', type: 'check', checkMode: 'number', checkValue: '{n}', checkCriteria: { min: 3 } }
						]
					}
				})]
			});
			assert.deepStrictEqual((await gather('Do DEMO-0007')).map(s => s.text), [[
				'A service.', 'Requirement: Temperature and text', 'Urgent: true', 'Run: Write getWeather(city)', 'Later: Send it',
				'Done when: {Build} contains "0 failed" (ignore case); {n} is a number at least 3', 'Also in the ticket, not shown here: Build'
			].join('\n')]);
		});

		test('a very large ticket: its fields are read one by one', async () => {
			const { gather, ticketsRead } = await setup({}, {
				tickets: [ticket('DEMO-0008', 'Big', 'Todo', {
					description: `Start ${'d'.repeat(2000)} end.`,
					self_defined_data: { Requirement: 'Twelve pages', Log: 'x'.repeat(250_000), Run: JSON.stringify({ agentGoal: 'Print it', trace: 'y'.repeat(40_000) }) }
				})]
			});
			const [{ text }] = await gather('Do DEMO-0008');
			assert.strictEqual(text, `Start ${'d'.repeat(2000)} end.\nRequirement: Twelve pages\nRun: Print it\nAlso in the ticket, not shown here: Log`);
			assert.deepStrictEqual(ticketsRead, ['DEMO-0008', 'DEMO-0008 /Description', 'DEMO-0008 /Custom/Requirement', 'DEMO-0008 /Custom/Run']);
		});

		test('too many names: the first ones are read, the others are told', async () => {
			const ids = Array.from({ length: 22 }, (_, i) => `DEMO-${String(i + 1).padStart(4, '0')}`);
			const { gather, ticketsRead } = await setup(Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`/p/${i}.md`, `text ${i}`])), { tickets: ids.map((id, i) => ticket(id, `Title ${id}`, 'Todo', i ? {} : { links: { depends_on: ids.slice(10, 18).join(', ') } })) });
			assert.deepStrictEqual((await gather(Array.from({ length: 22 }, (_, i) => `no${i}.md`).join(' '))).map(x => x.text.split('\n').map(l => l.replace(/^.*: /, ''))), [[NO_FILE, 'it was not read, because so many files are named']]);
			const sources = await gather(`${ids.join(' ')} 0.md 1.md 2.md 3.md 4.md 5.md`);
			assert.deepStrictEqual(sources.map(s => s.name), [...ids.slice(0, 6).map(id => `${id} "Title ${id}" (Todo)`), '0.md', '1.md', '2.md', '3.md', 'Named, but not shown here']);
			assert.deepStrictEqual(sources.slice(0, 2).map(x => x.text), [`Depends on: ${ids.slice(10, 16).map(id => `${id} "Title ${id}" (Todo)`).join(', ')}, DEMO-0017, DEMO-0018`, '(It has no description.)']);
			assert.strictEqual(sources.at(-1)!.text, [
				`- ${ids.slice(6, 20).map(id => `${id} "Title ${id}" (Todo)`).join(', ')}: only the title is shown, because more than 6 tickets are named`,
				'- DEMO-0021, DEMO-0022: it was not read, because so many tickets are named',
				'- 4.md, 5.md: it was not read, because so many files are named'
			].join('\n'));
			assert.strictEqual(ticketsRead.length, 20);
		});

		test('one long text is cut at the end of a line and says so; its last lines stay', async () => {
			const lines = Array.from({ length: 3000 }, (_, i) => `line ${i}`).join('\n');
			const { gather } = await setup({ '/p/a.md': lines }, { tickets: [ticket('DEMO-0009', 'Long', 'Todo', { description: lines, children: [{ ticket_id: 'DEMO-0010', title: 'Part', status: 'Todo' }] })] });
			const [t, f] = await gather('DEMO-0009, a.md');
			for (const [text, most, end] of [[t.text, 12_000, '\nChild tickets: DEMO-0010 "Part" (Todo)'], [f.text, 24_000, '']] as const) {
				const [, shown, first, all] = /^([^]*)\n\.\.\. \(cut here: the first (\d+) of (\d+) characters\)/.exec(text)!;
				assert.deepStrictEqual([shown.length, Number(all), text.length <= most && text.length > most - 100, lines.startsWith(`${shown}\n`), text.endsWith(`characters)${end}`)], [Number(first), lines.length, true, true, true]);
			}
		});

		test('everything is long: it fits into what the Planner gets, short parts stay whole', async () => {
			const long = 'word '.repeat(6000);
			const ids = Array.from({ length: 6 }, (_, i) => `DEMO-000${i + 1}`);
			const { gather } = await setup(Object.fromEntries(['a', 'b', 'c', 'd'].map(n => [`/p/${n}.md`, n === 'd' ? 'short' : long])), {
				tickets: ids.map(id => ticket(id, 'T', 'Todo', { description: long })), overview: async () => `PROJECT OVERVIEW: /p\n${long}`,
				values: [{ label: 'City', value: 'Rome' }, { label: 'Empty', value: ' ' }]
			});
			const sources = await gather(`${ids.join(' ')} a.md b.md c.md d.md`);
			const text = known(sources)!;
			assert.ok(text.length <= 60_000 && text.length > 58_000, String(text.length));
			assert.ok(!text.includes('characters left out here'), 'cut once more by the request');
			assert.deepStrictEqual(sources.filter(s => !s.text.includes('(cut here')).map(s => [s.kind, s.name, s.text]), [['file', 'd.md', 'short'], ['values', 'Card values the agent is given', '### City\nRome']]);
			assert.ok(sources.every(s => s.text.length >= 3000 || !s.text.includes('(cut here')), sources.map(s => s.text.length).join());
		});

		test('Stop ends it at once', async () => {
			const cts = store.add(new CancellationTokenSource());
			const { knowledge } = await setup({}, { readTicket: () => new DeferredPromise<{ text: string; isError: boolean }>().p });
			const result = knowledge('Do DEMO-0001').gather(cts.token);
			cts.cancel();
			assert.deepStrictEqual(await result, []);
		});
	});

	suite('the tests of a project', () => {
		const python = isWindows ? 'python' : 'python3';
		const testsOf = async (files: Record<string, string>, paths: readonly string[], ctx?: Partial<ICodingToolContext>) => (await setup(files, { ctx })).knowledge('x').testsOf(paths, None);

		test('tests with the name of the file, then those that name it; not the ones that were changed themselves', async () => {
			assert.deepStrictEqual(await testsOf({
				'/p/src/cart.ts': '', '/p/src/db.ts': '', '/p/src/cart.test.ts': '', '/p/src/app.ts': '',
				'/p/test/unit/db.test.ts': 'x', '/p/test/orders.test.ts': 'import { cart } from "../src/cart";', '/p/test/other.test.ts': 'nothing', '/p/test/mydb.test.ts': 'x', '/p/node_modules/m/cart.test.ts': 'cart'
			}, ['src/cart.ts', '/p/src/db.ts', 'README.md']), { files: ['src/cart.test.ts', 'test/unit/db.test.ts', 'test/orders.test.ts'], commands: [] });
			assert.deepStrictEqual((await testsOf({ '/p/src/cart.ts': '', '/p/src/cart.test.ts': 'cart', '/p/test/orders.test.ts': 'cart' }, ['src/cart.ts', '/p/src/cart.test.ts'])).files, ['test/orders.test.ts']);
			assert.deepStrictEqual((await testsOf({ '/p/src/cart.ts': '', '/p/src/cart.spec.ts': '', '/p/test/cart.test.ts': '', '/q/orders.test.ts': 'cart' }, ['src/cart.ts'], { allowedFolders: ['/p', '/q'] })).files, ['src/cart.spec.ts', 'test/cart.test.ts']);
			// other languages, a file with a name that is a pattern, a file outside the folders
			assert.deepStrictEqual((await testsOf({ '/p/a/cart.py': '', '/p/tests/test_cart.py': '', '/p/a/Order.java': '', '/p/test/OrderTest.java': '', '/p/a/sum.go': '', '/p/a/sum_test.go': '', '/p/a/[id].ts': '' }, ['a/cart.py', 'a/Order.java', 'a/sum.go', 'a/[id].ts', '/x/y.ts'])).files,
				['tests/test_cart.py', 'test/OrderTest.java', 'a/sum_test.go']);
		});

		test('AI-39: a search that takes too long (a folder with very many files) gives nothing after some seconds; the rest is told', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const knows = (await setup({})).knowledge('x', {
				files: {
					run: async (tool, args) => tool === SEARCH_FILES_TOOL ? new Promise(() => { }) : { text: JSON.stringify({ success: true, entries: args.folder === '/p/src' ? ['cart.test.ts (3 bytes)'] : [] }), isError: false },
					context: () => ({ allowedFolders: ['/p'], permissions: ['files.read'], who: 'this AI Agent', whereToAdd: 'the card' })
				}
			});
			const started = Date.now();
			assert.deepStrictEqual(await knows.testsOf(['src/cart.ts'], None), { files: ['src/cart.test.ts'], commands: [] });
			assert.deepStrictEqual(await knows.usersOf(['src/cart.ts'], None), []);
			assert.ok(Date.now() - started <= 25_000, `${Date.now() - started} ms`);
		}));

		test('the code that imports a file: no tests, not the file itself', async () => {
			const usersOf = async (files: Record<string, string>, paths: readonly string[], ctx?: Partial<ICodingToolContext>) => (await setup(files, { ctx })).knowledge('x').usersOf(paths, None);
			const files = {
				'/p/src/cart.ts': `import x from './cart';`, '/p/src/shop.ts': `import {\n	a\n} from './cart.js';\nimport y from './cart';`, '/p/src/cart.test.ts': `import './cart';`, '/p/src/view.ts': 'cart.add();', '/p/notes.md': 'from cart',
				'/p/app/week.py': 'from . import cart', '/q/x.ts': `const c = require('/p/src/cart');`, '/p/node_modules/m/a.ts': `import './cart';`
			};
			assert.deepStrictEqual([...await usersOf(files, ['src/cart.ts'])].sort(), ['app/week.py', 'src/shop.ts']);
			assert.deepStrictEqual([await usersOf(files, ['notes.md']), await usersOf(files, ['/x/y.ts']), await usersOf(files, [])], [[], [], []]);
		});

		test('a protected folder is left out, and nobody is waited for', async () => {
			const { knowledge, permissions, asked } = await setup({ '/p/cart.ts': '', '/p/tests/cart.test.ts': 'cart', '/p/tests/closed/cart.test.ts': 'cart', '/p/package.json': '{"scripts":{"test":"x"}}' });
			await permissions.addEntry('/p/tests/closed', '/p');
			assert.deepStrictEqual(await knowledge('x').testsOf(['cart.ts'], None), { files: ['tests/cart.test.ts'], commands: ['npm run test'] });
			assert.deepStrictEqual(asked, []);
		});

		test('scripts that test and end by themselves', async () => {
			const scripts = { build: 'tsc', test: 'node --test', 'test:unit': 'jest unit', 'test:watch': 'jest --watch', 'test-ui': 'vitest --ui', latest: 'npm view x', e2e: 'playwright test' };
			assert.deepStrictEqual((await testsOf({ '/p/package.json': JSON.stringify({ scripts }), '/p/Makefile': 'all:\n\ttrue\ntest: all\n\ttrue\n' }, ['src/a.ts'])).commands, ['npm run test', 'npm run test:unit', 'npm run e2e', 'make test']);
			assert.deepStrictEqual((await testsOf({ '/p/package.json': JSON.stringify({ scripts: { test: 'echo "Error: no test specified" && exit 1' } }) }, [])).commands, []);
		});

		test('the project a file is in: the nearest folder that declares tests, as a command for the first folder', async () => {
			const files = {
				'/p/package.json': '{"scripts":{"test":"x"}}', '/p/shop/package.json': '{"scripts":{"test":"y"}}', '/p/shop/lib/package.json': '{"name":"lib"}', '/p/shop/lib/a.ts': '',
				'/p/my app/pyproject.toml': '[tool.pytest.ini_options]', '/q/go.mod': 'module q', '/q/x/a.go': ''
			};
			const o = { allowedFolders: ['/p', '/q'] };
			assert.deepStrictEqual((await testsOf(files, ['shop/lib/a.ts', 'shop/new/b.ts'], o)).commands, ['cd shop && npm run test']);
			assert.deepStrictEqual((await testsOf(files, ['a.ts', 'my app/a.py', '/q/x/a.go'], o)).commands, ['npm run test', `cd ${isWindows ? '"my app"' : '\'my app\''} && ${python} -m pytest`, 'cd /q && go test ./...']);
			assert.deepStrictEqual((await testsOf(files, [], o)).commands, ['npm run test']);
		});

		test('a Python project that does not say how its tests run', async () => {
			assert.deepStrictEqual((await testsOf({ '/p/a.py': '', '/p/tests/test_a.py': 'import unittest\n' }, ['a.py'])).commands, [`${python} -m unittest discover -s tests`]);
			assert.deepStrictEqual((await testsOf({ '/p/a.py': '', '/p/test_a.py': 'from unittest import TestCase\n' }, ['a.py'])).commands, [`${python} -m unittest`]);
			assert.deepStrictEqual((await testsOf({ '/p/shop/a.py': '', '/p/shop/tests/unit/test_a.py': 'import pytest\nimport unittest\n' }, ['shop/a.py'])).commands, [`cd shop && ${python} -m pytest`]);
			assert.deepStrictEqual((await testsOf({ '/p/a.ts': '', '/p/tools/test_a.py': 'import unittest\n' }, ['a.ts'])).commands, []);
		});
	});

	test('the text of a file: with the folders of the run; none where it may not read; never a question', async () => {
		const { knowledge, asked } = await setup({ '/p/a.txt': 'line 1\nline 2\n', '/p/empty.txt': '', '/w/c.md': 'C', '/other/o.txt': 'OTHER', [`${env.HOME}/h.txt`]: 'H' }, { ctx: { readFolders: ['/w', env.HOME!] } });
		const read = (path: string) => knowledge('x').readFile(path, None);
		assert.deepStrictEqual(await Promise.all(['a.txt', '/p/a.txt', 'empty.txt', '/w/c.md', '~/h.txt', 'no.txt', '/other/o.txt', '../other/o.txt', ''].map(read)), ['line 1\nline 2\n', 'line 1\nline 2\n', '', 'C', 'H', undefined, undefined, undefined, undefined]);
		assert.deepStrictEqual(asked, []);
	});
});
