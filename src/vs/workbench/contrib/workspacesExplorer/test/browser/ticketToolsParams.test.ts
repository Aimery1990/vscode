/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { IPathService } from '../../../../services/path/common/pathService.js';
import { ICustomField } from '../../../entityPersistence/common/entityPersistence.js';
import { stringifyYaml } from '../../../customModules/common/templateYaml.js';
import { buildSubWorkflowDraftFromInput } from '../../../workflowsManager/common/subWorkflowTicket.js';
import { IWorkspacesExplorerService } from '../../common/workspacesExplorer.js';
import { DEFAULT_TICKET_STATUS_INFO } from '../../common/templateStatuses.js';
import { readTicketStatus, setTicketStatusLine } from '../../common/workspaceLifecycle.js';
import { checkCustomFieldValue, checkQueryTreeMaxDepth, ICreateTicketToolOptions, selectTableRows, TicketDataEngine } from '../../browser/tools/ticketDataEngine.js';
import { CreateTicketTool, DeleteTicketTool, ManageLinksTool, OperateTicketTableTool, UpdateTicketTool } from '../../browser/tools/ticketTools.js';
import { flushTicketChangeRecorder, writeTicketFile } from '../../browser/ticketChangeRecorder.js';
import { TicketChangeActorInput } from '../../common/ticketChangeLog.js';

/** A ticket.md shaped like the real ones. */
function ticketMd(id: string, type: string, values: Record<string, string>, extra: string[] = []): string {
	return [
		`# ${id}`, '', '## Overview', '',
		'- **Workspace ID**: PRM-0000',
		`- **Ticket ID**: ${id}`,
		`- **Ticket Type**: ${type}`, '',
		'### Profile Data', '- **Created By**: User', '- **Last Updated At**: 2026-12-01 09:00', '- **Last Updated By**: User', '',
		'### Self Defined Data (If any)',
		'- **Self Defined Data Value**:',
		...Object.entries(values).map(([k, v]) => `  - **${k}**: ${v}`),
		'',
		'- **Current AI Agent**: None',
		'- **Status**: Todo',
		'- **Priority**: Medium', '',
		'### Link', '- **Link To**: None', '- **Linked By**: None',
		...extra, ''
	].join('\n');
}

const FIELDS: ICustomField[] = [
	{ id: 'notes', label: 'Notes', type: 'textarea' },
	{ id: 'score', label: 'Score', type: 'number', min: 0, max: 10 },
	{ id: 'level', label: 'Level', type: 'select', options: ['Low', 'High'] },
	{ id: 'tags', label: 'Tags', type: 'multiselect', options: ['A', 'B'] },
	{ id: 'active', label: 'Active', type: 'switch' },
	{ id: 'due', label: 'Due', type: 'date' },
	{ id: 'window', label: 'Window', type: 'date_range' },
	{ id: 'items', label: 'Items', type: 'dynamic_list' },
	{ id: 'build', label: 'Build', type: 'git', gitCommand: 'status' },
	{ id: 'api', label: 'Api', type: 'http_request' }
];

const worklog = { user_request: 'r', update_summary: 's', update_details: 'd', update_conclusion: 'c' };

suite('AI ticket tools: parameters say what they do, wrong input is an error (CI-120, ANYAG-0365..0370)', () => {
	const disposables = new DisposableStore();
	let fileService: FileService;
	let engine: TicketDataEngine;
	let created: { customMetadata?: Record<string, string> }[];
	let workspaces: { name: string; code: string; uri: URI; isCurrent?: boolean }[];
	const ws = URI.file('/ws');
	const folder = (path: string) => URI.joinPath(ws, ...path.split('/'));
	const md = (path: string) => URI.joinPath(folder(path), '.agents', 'ticket.md');
	const read = async (path: string) => (await fileService.readFile(md(path))).value.toString();
	const write = (uri: URI, text: string) => fileService.writeFile(uri, VSBuffer.fromString(text));
	const rejects = async (p: Promise<unknown>, ...res: RegExp[]) => {
		await assert.rejects(p, (e: Error) => { for (const re of res) { assert.match(e.message, re); } return true; });
	};

	setup(async () => {
		created = [];
		workspaces = [{ name: 'Params', code: 'PRM', uri: ws, isCurrent: true }];
		fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider(Schemas.file, disposables.add(new InMemoryFileSystemProvider())));
		await write(URI.joinPath(ws, '.agents', 'ticket.md'), '# WS\n\n## Overview\n\n- **Workspace ID**: PRM-0000\n- **Ticket ID**: PRM-0000\n- **Ticket Type**: workspace\n- **Status**: Todo\n');
		await write(URI.joinPath(ws, '.agents', 'entity_type', 'prm.yaml'), stringifyYaml({ id: 'prm', name: 'Prm', fields: FIELDS }));
		await write(md('PRM-0001'), ticketMd('PRM-0001', 'prm', { Notes: 'first', Items: '[{"name":"a"}]' }));
		// a Freestyle ticket (its own structure) and a ticket of a type without any template
		await write(URI.joinPath(folder('PRM-0003'), '.agents', 'freestyle_schema.json'), JSON.stringify({ id: 'freestyle', name: 'Freestyle', fields: [{ id: 'title', label: 'Title', type: 'text' }] }));
		await write(md('PRM-0003'), ticketMd('PRM-0003', 'freestyle', { Title: 'F' }));
		await write(md('PRM-0004'), ticketMd('PRM-0004', 'notemplate', { Old: 'x' }));
		// PRM-0006 depends on PRM-0001 and PRM-0004 (CI-131: a leftover switch line of an old ticket.md is ignored)
		await write(md('PRM-0006'), ticketMd('PRM-0006', 'prm', {}, ['- **Depends On**: PRM-0001, PRM-0004', '- **Update Status From Dependencies**: Off']));
		// one ticket ID in two folders
		await write(md('PRM-0010'), ticketMd('PRM-0010', 'notemplate', {}));
		await write(md('PRM-0010/PRM-0005'), ticketMd('PRM-0005', 'notemplate', {}));
		await write(md('PRM-0011'), ticketMd('PRM-0011', 'notemplate', {}));
		await write(md('PRM-0011/PRM-0005'), ticketMd('PRM-0005', 'notemplate', {}));
		const wsService = {
			getWorkspaces: async () => workspaces.map(w => ({ ...w })),
			resolveEntityCode: async (u: URI) => workspaces.find(w => w.uri.toString() === u.toString())?.code ?? 'PRM',
			scanWorkspaceChildren: async () => [],
			getStatusInfoForTicket: async () => DEFAULT_TICKET_STATUS_INFO,
			getWorkspaceLabels: async () => [],
			refreshCaches: () => { },
			generateNextSequentialName: async () => ({ name: 'PRM-0020', code: 'PRM' }),
			createResourceUnderWorkspace: async (o: { customMetadata?: Record<string, string> }) => { created.push(o); return { uri: folder('PRM-0020') }; },
			setEntityStatus: async (f: URI, status: string, actor: TicketChangeActorInput) => {
				const uri = URI.joinPath(f, '.agents', 'ticket.md');
				const text = (await fileService.readFile(uri)).value.toString();
				await writeTicketFile(fileService, uri, setTicketStatusLine(text, status) ?? text, actor);
			}
		} as unknown as IWorkspacesExplorerService;
		engine = new TicketDataEngine(
			fileService, wsService, {} as IInstantiationService,
			{ userHome: () => URI.file('/home/u') } as unknown as IPathService, { get: () => undefined } as unknown as IStorageService
		);
	});
	teardown(async () => {
		await flushTicketChangeRecorder();
		disposables.clear();
	});
	ensureNoDisposablesAreLeakedInTestSuite();

	// ---------------- ANYAG-0365 getTicketData ----------------

	test('ANYAG-0365: getTicketData returns Depends On (links and field_path)', async () => {
		assert.ok((await read('PRM-0006')).includes('- **Depends On**: PRM-0001, PRM-0004'));
		const full = await engine.getTicketDataForTool('PRM-0000', 'PRM-0006');
		assert.deepStrictEqual(full.links, { link_to: 'None', linked_by: 'None', depends_on: 'PRM-0001, PRM-0004', run_after_dependencies: true }, 'CI-131: no update_status_from_dependencies');
		assert.strictEqual((await engine.getTicketDataForTool('PRM-0000', 'PRM-0006', '/Depends On')).value, 'PRM-0001, PRM-0004');
		await rejects(engine.getTicketDataForTool('PRM-0000', 'PRM-0006', '/Update Status From Dependencies'), /does not exist on ticket PRM-0006/);
		const none = await engine.getTicketDataForTool('PRM-0000', 'PRM-0001');
		assert.deepStrictEqual(none.links, { link_to: 'None', linked_by: 'None', depends_on: 'None', run_after_dependencies: false }, 'no line: None');
		await rejects(engine.getTicketDataForTool('PRM-0000', 'PRM-0001', '/Nope'), /Readable fields: .*\/Depends On/);
	});

	test('CI-132: getTicketData returns the effective run switches; updateTicket sets them (parameter or path), recorded in the history', async () => {
		const full = await engine.getTicketDataForTool('PRM-0000', 'PRM-0006');
		assert.strictEqual((full.links as Record<string, unknown>).run_after_dependencies, true, 'missing line + valid entries: on');
		assert.strictEqual(full.run_after_children, true, 'Follow Children on by default: on');
		assert.strictEqual((await engine.getTicketDataForTool('PRM-0000', 'PRM-0006', '/Run After Dependencies')).value, true);
		assert.strictEqual((await engine.getTicketDataForTool('PRM-0000', 'PRM-0006', '/Run After Children')).value, true);
		const r1 = await engine.updateTicket({ workspace_id: 'PRM-0000', ticket_id: 'PRM-0006', run_after_dependencies: false, worklog_record: worklog });
		assert.strictEqual((r1 as Record<string, unknown>).run_after_dependencies, false);
		assert.ok((await read('PRM-0006')).includes('- **Depends On**: PRM-0001, PRM-0004\n- **Run After Dependencies**: Off'), await read('PRM-0006'));
		const r2 = await engine.updateTicket({ workspace_id: 'PRM-0000', ticket_id: 'PRM-0006', updates: { '/Run After Children': 'off', '/run after dependencies': true }, worklog_record: worklog });
		assert.strictEqual((r2 as Record<string, unknown>).run_after_children, false);
		assert.strictEqual((r2 as Record<string, unknown>).run_after_dependencies, true);
		const text = await read('PRM-0006');
		assert.ok(text.includes('- **Run After Dependencies**: On') && text.includes('- **Run After Children**: Off'), text);
		assert.strictEqual((await engine.getTicketDataForTool('PRM-0000', 'PRM-0006')).run_after_children, false);
		await flushTicketChangeRecorder();
		const history = (await engine.getTicketHistory({ workspace_id: 'PRM-0000', ticket_id: 'PRM-0006' })).changes as { field: string; new?: string; actor?: string }[];
		assert.ok(history.some(e => e.field === 'run_after_dependencies' && e.new === 'On' && e.actor === 'AI Agent'), JSON.stringify(history));
		assert.ok(history.some(e => e.field === 'run_after_children' && e.new === 'Off'), JSON.stringify(history));
		await rejects(engine.updateTicket({ workspace_id: 'PRM-0000', ticket_id: 'PRM-0000', run_after_children: false, worklog_record: worklog }), /do not apply to a workspace root ticket/);
		const schema = new UpdateTicketTool(engine).getToolData().inputSchema as { properties: Record<string, { type: string }> };
		assert.strictEqual(schema.properties.run_after_dependencies.type, 'boolean');
		assert.strictEqual(schema.properties.run_after_children.type, 'boolean');
	});

	test('CI-132: manageLinks run_after_dependencies sets the sources\' switch in the same write; with link_type link it is an error', async () => {
		const res = await engine.manageLinks({ workspace_id: 'PRM-0000', source_ticket_ids: ['PRM-0001'], target_ticket_ids: ['PRM-0004'], action: 'add_links', link_type: 'depends_on', run_after_dependencies: false, worklog_record: worklog });
		assert.strictEqual(res.run_after_dependencies, false);
		assert.deepStrictEqual(res.run_after_dependencies_changed, ['PRM-0001']);
		assert.ok((await read('PRM-0001')).includes('- **Depends On**: PRM-0004\n- **Run After Dependencies**: Off'), await read('PRM-0001'));
		// only the switch changes: still written
		const again = await engine.manageLinks({ workspace_id: 'PRM-0000', source_ticket_ids: ['PRM-0001'], target_ticket_ids: ['PRM-0004'], action: 'add_links', link_type: 'depends_on', run_after_dependencies: true, worklog_record: worklog });
		assert.deepStrictEqual(again.run_after_dependencies_changed, ['PRM-0001']);
		assert.ok((await read('PRM-0001')).includes('- **Run After Dependencies**: On'));
		const before = await read('PRM-0001');
		await rejects(engine.manageLinks({ workspace_id: 'PRM-0000', source_ticket_ids: ['PRM-0001'], target_ticket_ids: ['PRM-0004'], action: 'add_links', link_type: 'link', run_after_dependencies: false, worklog_record: worklog }), /applies to link_type 'depends_on' only/);
		assert.strictEqual(await read('PRM-0001'), before);
		const schema = new ManageLinksTool(engine).getToolData().inputSchema as { properties: Record<string, { type: string }> };
		assert.strictEqual(schema.properties.run_after_dependencies.type, 'boolean');
	});

	// ---------------- ANYAG-0366 queryWorkspaceTree ----------------

	test('ANYAG-0366: max_depth is a whole number 1..10 (default 3); anything else is an error', async () => {
		assert.strictEqual(checkQueryTreeMaxDepth(undefined), 3);
		assert.strictEqual(checkQueryTreeMaxDepth(1), 1);
		assert.strictEqual(checkQueryTreeMaxDepth(10), 10);
		assert.strictEqual(checkQueryTreeMaxDepth('2'), 2);
		for (const bad of [0, -1, 1.5, 11, 'abc', true]) {
			assert.throws(() => checkQueryTreeMaxDepth(bad), /Invalid max_depth .*whole number from 1 to 10 \(default 3\)/, String(bad));
		}
		await rejects(engine.queryWorkspaceTree({ workspace_id: 'PRM-0000', max_depth: 0 }), /Invalid max_depth 0/);
	});

	test('ANYAG-0366: tree_view lists exactly max_depth levels; deeper tickets are counted, not listed', async () => {
		const one = await engine.queryWorkspaceTree({ workspace_id: 'PRM-0000', max_depth: 1 });
		assert.ok(one.tree_view.includes('PRM-0010') && one.tree_view.includes('(Status: Todo, 1 sub-items)'), one.tree_view);
		assert.ok(!one.tree_view.includes('PRM-0005'), 'level 2 is not listed with max_depth 1');
		assert.strictEqual(one.max_depth, 1);
		const two = await engine.queryWorkspaceTree({ workspace_id: 'PRM-0000', max_depth: 2 });
		assert.ok(two.tree_view.includes('PRM-0005'));
		assert.ok(one.matching_tickets.some(t => t.ticket_id === 'PRM-0005'), 'matching_tickets is not limited by max_depth');
	});

	test('ANYAG-0366: a parent_ticket_id used by two folders is an error listing the paths; the path works', async () => {
		await rejects(engine.queryWorkspaceTree({ workspace_id: 'PRM-0000', parent_ticket_id: 'PRM-0005' }), /Parent ticket 'PRM-0005' is ambiguous: 2 folders/, /'PRM-0010\/PRM-0005'/, /'PRM-0011\/PRM-0005'/);
		const res = await engine.queryWorkspaceTree({ workspace_id: 'PRM-0000', parent_ticket_id: 'PRM-0011/PRM-0005' });
		assert.strictEqual(res.base_ticket_path, '/PRM-0011/PRM-0005');
		const all = await engine.queryWorkspaceTree({ workspace_id: 'PRM-0000', query: '0005' });
		assert.deepStrictEqual(all.matching_tickets.map(t => t.ticket_path).sort(), ['/PRM-0010/PRM-0005', '/PRM-0011/PRM-0005'], 'each match names its folder');
	});

	// ---------------- ANYAG-0367 createTicket ----------------

	const create = (extra: Partial<ICreateTicketToolOptions>) => engine.createTicket({ workspace_id: 'PRM-0000', parent_ticket: '/', ticket_type: 'prm', title: 'New', worklog_record: worklog, ...extra });

	test('ANYAG-0367: custom_values keys must be cards of the template; nothing is created otherwise', async () => {
		await rejects(create({ custom_values: { Notes: 'ok', Nope: 1 } }), /Nothing was created: custom_values 'Nope' names no card of template 'prm'/, /'Notes' \(id notes, textarea\)/);
		assert.strictEqual(created.length, 0);
		await rejects(create({ custom_values: ['x'] as unknown as Record<string, unknown> }), /custom_values must be an object/);
		await rejects(create({ ticket_type: 'sub_workflow', custom_values: { Notes: 'x' } }), /'sub_workflow' ticket takes no custom_values \('Notes'\)/);
		assert.strictEqual(created.length, 0);
	});

	test('ANYAG-0367: values are stored under the card title, checked and normalized per card type', async () => {
		await create({ custom_values: { notes: 'line', score: 7, LEVEL: 'high', tags: ['a', 'B'], active: true, due: '2026-12-05', window: '2026-12-01 ~ 2026-12-05', items: [{ name: 'x' }] } });
		assert.deepStrictEqual(created[0].customMetadata, {
			Notes: 'line', Score: '7', Level: 'High', Tags: '["A","B"]', Active: 'true', Due: '2026-12-05', Window: '2026-12-01 ~ 2026-12-05', Items: '[{"name":"x"}]'
		});
		await rejects(create({ custom_values: { Window: { start: '2026-12-01', end: '2026-12-05' } } }), /Card 'Window' \(date_range\) takes one text 'start ~ end'/);
		await rejects(create({ custom_values: { Score: 11 } }), /"Score" must be between 0 and 10/);
		await rejects(create({ custom_values: { Level: 'Medium' } }), /'Medium' is not one of its options: 'Low', 'High'/);
		assert.strictEqual(created.length, 1);
	});

	test('ANYAG-0367: a built-in type without its template file stores the keys as given and lists them; CI-154: a type no template has is refused', async () => {
		const res = await create({ ticket_type: 'workflow', custom_values: { Anything: 'v' } });
		assert.deepStrictEqual(created[0].customMetadata, { Anything: 'v' });
		assert.deepStrictEqual(res.new_custom_fields, ['Anything']);
		await rejects(create({ ticket_type: 'notemplate', custom_values: { Anything: 'v' } }), /^Ticket type "notemplate" was not found: .*so no ticket was created\./);
		assert.strictEqual(created.length, 1);
	});

	test('ANYAG-0367: the documented sub_workflow_definition example is a valid definition', () => {
		const example = {
			name: 'Greet',
			nodes: [
				{ id: 'start', type: 'circle', label: 'Start', x: 40, y: 200, width: 64, height: 64 },
				{ id: 'hello', type: 'round-rect', label: 'Hello', x: 160, y: 190, width: 200, height: 90, pipeline: [{ id: 'step_hello', type: 'component', label: 'Hello', component: { id: 'comp_hello', type: 'python', label: 'Hello', outputVariableName: 'greeting', pythonCode: 'OUTPUT = \'Hello \' + str(TICKET_CONTEXT.get(\'name\'))' } }] },
				{ id: 'end', type: 'circle', label: 'End', x: 420, y: 200, width: 64, height: 64 }
			],
			links: [{ id: 'l1', from: 'start', to: 'hello' }, { id: 'l2', from: 'hello', to: 'end' }],
			inputs: [{ name: 'name', label: 'Name', defaultValue: 'World' }],
			outputs: [{ varName: 'greeting', label: 'Greeting', defaultFormat: 'text' }]
		};
		const res = buildSubWorkflowDraftFromInput(example, { name: 'Greet', sourceWorkflowUri: 'file:///ws/PRM-0040' });
		assert.strictEqual(res.error, undefined);
		assert.deepStrictEqual(res.draft?.nodeIds, ['start', 'hello', 'end']);
		assert.strictEqual(res.draft?.outputs[0].varName, 'greeting');
	});

	// ---------------- ANYAG-0368 updateTicket ----------------

	const update = (ticket_id: string, updates: Record<string, unknown>) => engine.updateTicket({ workspace_id: 'PRM-0000', ticket_id, updates, worklog_record: worklog });

	test('ANYAG-0368: an unknown card is an error listing the ticket\'s cards; nothing (not even the status) is written', async () => {
		const before = await read('PRM-0001');
		await rejects(update('PRM-0001', { '/Status': 'In Progress', '/Custom/Nope': 'x' }), /Nothing was changed on ticket PRM-0001: '\/Custom\/Nope' names no card of this ticket/, /'Score' \(id score, number\)/, /anyagent_generate_custom_module/);
		assert.strictEqual(await read('PRM-0001'), before);
		assert.strictEqual(readTicketStatus(await read('PRM-0001')), 'Todo');
	});

	test('ANYAG-0368: Freestyle: an unknown card is an error saying no AI tool adds its cards', async () => {
		await rejects(update('PRM-0003', { '/Custom/Budget': '5' }), /names no card of this ticket/, /Freestyle ticket's cards are defined in its own structure/);
	});

	test('ANYAG-0368: a ticket without a template stores a new key and says so', async () => {
		const res = await update('PRM-0004', { '/Custom/New Key': 'v' });
		assert.deepStrictEqual(res.new_custom_fields, ['New Key']);
		assert.ok((await read('PRM-0004')).includes('  - **New Key**: v'));
		const again = await update('PRM-0004', { '/Custom/Old': 'y' });
		assert.strictEqual(again.new_custom_fields, undefined, 'an existing stored key is no new field');
	});

	test('ANYAG-0368: input card values are checked (id or title) and normalized', async () => {
		await update('PRM-0001', { '/Custom/active': 'TRUE', '/Custom/Tags': 'A, b', '/Custom/Due': '2026-02-28' });
		const text = await read('PRM-0001');
		assert.ok(text.includes('  - **Active**: true') && text.includes('  - **Tags**: ["A","B"]') && text.includes('  - **Due**: 2026-02-28'), text);
		await rejects(update('PRM-0001', { '/Custom/Active': 'yes' }), /Card 'Active' \(switch\) takes true or false/);
		await rejects(update('PRM-0001', { '/Custom/Due': '2026-02-30' }), /Card 'Due' \(date\) takes YYYY-MM-DD/);
		await rejects(update('PRM-0001', { '/Custom/Tags': ['C'] }), /'C' is not an option\. Options: 'A', 'B'/);
	});

	test('ANYAG-0368: a list path that finds nothing is an error; add to a JSON list works', async () => {
		const before = await read('PRM-0001');
		await rejects(update('PRM-0001', { '/Custom/Items/zzz/name': 'b' }), /no entry 'zzz' with a sub-field 'name' in 'Items'/);
		await rejects(update('PRM-0001', { '/Custom/Items/zzz': null }), /no entry 'zzz' in 'Items'/);
		await rejects(update('PRM-0001', { '/Custom/Items/remove': 'zzz' }), /'Items' has no item named "zzz"/);
		await rejects(update('PRM-0001', { '/Custom/Items/zzz': { name: 'b' } }), /is not a path form this tool writes/);
		assert.strictEqual(await read('PRM-0001'), before);
		await update('PRM-0001', { '/Custom/Items/add': { name: 'b' } });
		assert.ok((await read('PRM-0001')).includes('  - **Items**: [{"name":"a"},{"name":"b"}]'));
		await update('PRM-0001', { '/Custom/Items/remove': 'a' });
		assert.ok((await read('PRM-0001')).includes('  - **Items**: [{"name":"b"}]'));
	});

	test('ANYAG-0368: checkCustomFieldValue accepts empty values and {variable} placeholders as they are', () => {
		const due = FIELDS.find(f => f.id === 'due')!;
		assert.strictEqual(checkCustomFieldValue(due, ''), '');
		assert.strictEqual(checkCustomFieldValue(due, '{start_date}'), '{start_date}');
		assert.strictEqual(checkCustomFieldValue(due, null), null);
		assert.strictEqual(checkCustomFieldValue({ id: 't', label: 'T', type: 'time_range' }, '09:00 ~ 18:00'), '09:00 ~ 18:00');
		assert.throws(() => checkCustomFieldValue({ id: 't', label: 'T', type: 'datetime_range' }, '2026-12-01'), /takes one text 'start ~ end'/);
		assert.deepStrictEqual(checkCustomFieldValue({ id: 'p', label: 'P', type: 'prompt' }, { userPrompt: 'x' }), { userPrompt: 'x' }, 'a valid runnable card value is unchanged');
		assert.deepStrictEqual(checkCustomFieldValue({ id: 'l', label: 'L', type: 'dynamic_list' }, [{ a: 1 }]), [{ a: 1 }], 'other types unchanged');
	});

	test('ANYAG-0384: a runnable card JSON with an unknown key or a wrong type is an error; nothing is written', async () => {
		const before = await read('PRM-0001');
		await rejects(update('PRM-0001', { '/Status': 'In Progress', '/Custom/Build': { gitCommand: 'add', gitRepoPath: '/repo', gitPath: 'a.txt' } }),
			/Nothing was changed on ticket PRM-0001: '\/Custom\/Build': Card 'Build' \(git\): unknown key\(s\) 'gitPath'/, /Keys: gitCommand \(status \| clone/, /gitPaths \(text\)/);
		await rejects(update('PRM-0001', { '/Custom/Build': { gitCommand: 'add', gitPaths: ['a.txt', 'b.txt'] } }), /'gitPaths' must be text/);
		await rejects(update('PRM-0001', { '/Custom/Api': '{"httpUrl":"https://x.test","httpAuthType":"oauth"}' }), /'httpAuthType' must be one of none \| bearer \| api_key \| basic \| custom/);
		await rejects(update('PRM-0001', { '/Custom/Api': { httpUrl: 'https://x.test', httpAuthType: 'bearer', httpAuthToken: 'sk-123' } }), /'httpAuthToken' must be a credential reference/);
		await rejects(update('PRM-0001', { '/Custom/Api': 'https://x.test' }), /takes a JSON object, not plain text/);
		assert.strictEqual(await read('PRM-0001'), before);
		await update('PRM-0001', { '/Custom/Build': { gitCommand: 'add', gitRepoPath: '/repo', gitPaths: 'a.txt "my file.txt"' } });
		await update('PRM-0001', { '/Custom/Api': { httpMethod: 'POST', httpUrl: 'https://x.test', httpHeaders: [{ key: 'X-A', value: '1', enabled: true }], httpAuthType: 'bearer', httpAuthToken: '{{credential:Api/token}}', httpBodyType: 'json', httpBodyContent: '{"a":1}' } });
		const text = await read('PRM-0001');
		assert.ok(text.includes('"gitPaths":"a.txt \\"my file.txt\\""') && text.includes('"httpAuthToken":"{{credential:Api/token}}"'), text);
	});

	// ---------------- ANYAG-0369 manageLinks ----------------

	test('CI-131 / ANYAG-0419: update_status_from_dependencies was removed: passing it is an error and nothing is changed', async () => {
		const before = await read('PRM-0001');
		for (const value of [true, false]) {
			await rejects(engine.manageLinks({ workspace_id: 'PRM-0000', source_ticket_ids: ['PRM-0001'], target_ticket_ids: ['PRM-0004'], action: 'add_links', link_type: 'depends_on', update_status_from_dependencies: value, worklog_record: worklog } as Parameters<TicketDataEngine['manageLinks']>[0]),
				/^update_status_from_dependencies was removed: Depends On no longer changes a ticket's status; nothing was changed\.$/);
		}
		assert.strictEqual(await read('PRM-0001'), before);
		const schema = new ManageLinksTool(engine).getToolData().inputSchema as { properties: Record<string, unknown> };
		assert.strictEqual(schema.properties.update_status_from_dependencies, undefined);
	});

	test('UI-102 / ANYAG-0418: Link To and Depends On may name tickets of other workspaces; both sides are written; ambiguous IDs are refused', async () => {
		const ws2 = URI.file('/ws2');
		const ws3 = URI.file('/ws3');
		const md2 = (root: URI, path: string) => URI.joinPath(root, ...path.split('/'), '.agents', 'ticket.md');
		await write(URI.joinPath(ws2, '.agents', 'ticket.md'), '# Other\n\n## Overview\n\n- **Ticket ID**: OTH-0000\n- **Ticket Type**: workspace\n- **Status**: Todo\n');
		await write(md2(ws2, 'OTH-0001'), ticketMd('OTH-0001', 'notemplate', {}).replace('PRM-0000', 'OTH-0000'));
		await write(md2(ws2, 'OTH-0001/OTH-0002'), ticketMd('OTH-0002', 'notemplate', {}).replace('PRM-0000', 'OTH-0000'));
		await write(md2(ws2, 'DUP-0001'), ticketMd('DUP-0001', 'notemplate', {}));
		await write(URI.joinPath(ws3, '.agents', 'ticket.md'), '# Third\n\n## Overview\n\n- **Ticket ID**: THR-0000\n- **Ticket Type**: workspace\n- **Status**: Todo\n');
		await write(md2(ws3, 'DUP-0001'), ticketMd('DUP-0001', 'notemplate', {}));
		workspaces.push({ name: 'Other', code: 'OTH', uri: ws2 }, { name: 'Third', code: 'THR', uri: ws3 });
		const readAt = async (uri: URI) => (await fileService.readFile(uri)).value.toString();

		// Link To a nested ticket of another workspace: its own Linked By is written in its workspace folder
		const link = await engine.manageLinks({ workspace_id: 'PRM-0000', source_ticket_ids: ['PRM-0001'], target_ticket_ids: ['OTH-0002'], action: 'add_links', worklog_record: worklog });
		assert.ok((await read('PRM-0001')).includes('- **Link To**: OTH-0002'));
		assert.ok((await readAt(md2(ws2, 'OTH-0001/OTH-0002'))).includes('- **Linked By**: PRM-0001'));
		assert.deepStrictEqual(link.changes.map(c => [c.ticket_id, c.field, c.workspace_id]), [['PRM-0001', 'Link To', undefined], ['OTH-0002', 'Linked By', 'OTH-0000']]);
		await flushTicketChangeRecorder();
		assert.ok(await fileService.exists(URI.joinPath(ws2, 'OTH-0001', 'OTH-0002', '.agents', 'Worklogs')), 'the work log record is on the other workspace\'s ticket');
		// Depends On (one side)
		await engine.manageLinks({ workspace_id: 'PRM-0000', source_ticket_ids: ['PRM-0001'], target_ticket_ids: ['OTH-0001'], action: 'add_links', link_type: 'depends_on', worklog_record: worklog });
		assert.ok((await read('PRM-0001')).includes('- **Depends On**: OTH-0001'));
		// the relation check knows tickets of other workspaces: no missing target, no one-sided link
		const report = await engine.relationOps.checkRelations(ws);
		assert.deepStrictEqual(report.issues.filter(i => i.ticket_id === 'PRM-0001' && i.field !== 'Ticket Path'), []);
		// an ID used in two other workspaces cannot be named; a workspace root is refused
		await rejects(engine.manageLinks({ workspace_id: 'PRM-0000', source_ticket_ids: ['PRM-0001'], target_ticket_ids: ['DUP-0001'], action: 'add_links', worklog_record: worklog }),
			/DUP-0001: target ticket ID is used by 2 tickets of other workspaces \('DUP-0001' in OTH-0000, 'DUP-0001' in THR-0000\): it cannot be named by its ID, so it cannot be linked/);
		await rejects(engine.manageLinks({ workspace_id: 'PRM-0000', source_ticket_ids: ['PRM-0001'], target_ticket_ids: ['OTH-0000'], action: 'add_links', worklog_record: worklog }), /OTH-0000: target is the workspace root/);
		await rejects(engine.manageLinks({ workspace_id: 'PRM-0000', source_ticket_ids: ['PRM-0001'], target_ticket_ids: ['NOPE-0001'], action: 'add_links', worklog_record: worklog }), /NOPE-0001: target ticket not found in any workspace/);
		// removing the link clears the other side too
		await engine.manageLinks({ workspace_id: 'PRM-0000', source_ticket_ids: ['PRM-0001'], target_ticket_ids: ['OTH-0002'], action: 'remove_links', worklog_record: worklog });
		assert.ok((await readAt(md2(ws2, 'OTH-0001/OTH-0002'))).includes('- **Linked By**: None'));
		// deleting a ticket of workspace 2 marks the entry in workspace 1 Invalid
		await engine.manageLinks({ workspace_id: 'PRM-0000', source_ticket_ids: ['PRM-0004'], target_ticket_ids: ['OTH-0002'], action: 'add_links', worklog_record: worklog });
		const del = await engine.relationOps.deleteTicketTree(URI.joinPath(ws2, 'OTH-0001'), { mode: 'remove', actor: 'User', source: 'test' });
		assert.ok((await read('PRM-0001')).includes('- **Depends On**: OTH-0001 (Invalid)'), await read('PRM-0001'));
		assert.ok((await read('PRM-0004')).includes('- **Link To**: OTH-0002 (Invalid)'));
		assert.deepStrictEqual(del.references_invalidated.filter(r => r.ticket_id.startsWith('PRM')).map(r => [r.ticket_id, r.field, r.id, r.workspace_id]).sort(), [['PRM-0001', 'Depends On', 'OTH-0001', 'PRM-0000'], ['PRM-0004', 'Link To', 'OTH-0002', 'PRM-0000']]);
	});

	test('ANYAG-0369: a ticket ID used by two folders must be named by its Ticket Path', async () => {
		await rejects(engine.manageLinks({ workspace_id: 'PRM-0000', source_ticket_ids: ['PRM-0005'], target_ticket_ids: ['PRM-0001'], action: 'add_links', worklog_record: worklog }),
			/Nothing was changed\. PRM-0005: source ticket ID is used by 2 folders \('PRM-0010\/PRM-0005', 'PRM-0011\/PRM-0005'\): pass the Ticket Path/);
		await rejects(engine.manageLinks({ workspace_id: 'PRM-0000', source_ticket_ids: ['PRM-0001'], target_ticket_ids: ['PRM-0005'], action: 'add_links', link_type: 'depends_on', worklog_record: worklog }),
			/PRM-0005: target ticket ID is used by 2 folders/);
		const before = await read('PRM-0010/PRM-0005');
		const res = await engine.manageLinks({ workspace_id: 'PRM-0000', source_ticket_ids: ['PRM-0011/PRM-0005'], target_ticket_ids: ['PRM-0001'], action: 'add_links', link_type: 'depends_on', worklog_record: worklog });
		assert.deepStrictEqual([res.sources, res.source_paths], [['PRM-0005'], ['PRM-0011/PRM-0005']]);
		assert.ok((await read('PRM-0011/PRM-0005')).includes('- **Depends On**: PRM-0001'));
		assert.strictEqual(await read('PRM-0010/PRM-0005'), before, 'the other folder with the same ID is untouched');
		await flushTicketChangeRecorder();
		assert.ok(await fileService.exists(URI.joinPath(folder('PRM-0011/PRM-0005'), '.agents', 'Worklogs')), 'the work log record is on the named folder');
		assert.ok(!(await fileService.exists(URI.joinPath(folder('PRM-0010/PRM-0005'), '.agents', 'Worklogs'))), 'no work log record on the other folder');
	});

	// ---------------- ANYAG-0370 operateTicketTable ----------------

	test('ANYAG-0370: selectTableRows: one selector per call; wrong ones are errors', () => {
		const cols = [{ name: 'id' }, { name: 'status' }];
		const rows = [{ id: 1, status: 'New' }, { id: 2, status: 'New' }, { id: 3, status: 'Done' }];
		assert.deepStrictEqual(selectTableRows({ row_indices: [0, 2, 2] }, cols, rows, 'T'), { kind: 'indices', indices: [0, 2] });
		assert.deepStrictEqual(selectTableRows({ match_column: 'STATUS', match_value: 'New' }, cols, rows, 'T'), { kind: 'match', indices: [0, 1] });
		assert.deepStrictEqual(selectTableRows({ match_column: 'id', match_value: 2 }, cols, rows, 'T'), { kind: 'match', indices: [1] }, 'compared as text');
		assert.deepStrictEqual(selectTableRows({}, cols, rows, 'T'), { kind: 'primary_key', indices: [] });
		assert.throws(() => selectTableRows({ row_indices: [0], match_column: 'id', match_value: 1 }, cols, rows, 'T'), /either row_indices or match_column \+ match_value, not both/);
		assert.throws(() => selectTableRows({ match_column: 'id' }, cols, rows, 'T'), /needs match_value/);
		assert.throws(() => selectTableRows({ match_value: 1 }, cols, rows, 'T'), /match_value needs match_column/);
		assert.throws(() => selectTableRows({ row_indices: [3, -1, 0.5] }, cols, rows, 'T'), /row_indices \[3,-1,0\.5\] out of range: table 'T' has 3 row\(s\), indices 0 to 2/);
		assert.throws(() => selectTableRows({ match_column: 'nope', match_value: 1 }, cols, rows, 'T'), /'nope' is not a column of table 'T'\. Columns: id, status/);
		assert.throws(() => selectTableRows({ match_column: 'id', match_value: 9 }, cols, rows, 'T'), /No row of table 'T' has id = 9/);
	});

	test('ANYAG-0370: update_rows / delete_rows write nothing on a wrong selector; upsert reports inserted rows', async () => {
		await write(URI.joinPath(ws, '.agents', 'entity_type', 'tbl.yaml'), stringifyYaml({ id: 'tbl', name: 'Tbl', fields: [{ id: 'jobs', label: 'Jobs', type: 'table' }] }));
		const value = JSON.stringify({ columns: [{ id: 'c1', name: 'id', label: 'id', dataType: 'INTEGER', primaryKey: true }, { id: 'c2', name: 'status', label: 'status', dataType: 'TEXT' }], rows: [{ id: 1, status: 'New' }, { id: 2, status: 'New' }], dbEngine: 'none', dbPath: '', tableName: 'jobs', autoSyncDb: false, lastSynced: '' });
		await write(md('PRM-0030'), ticketMd('PRM-0030', 'tbl', { Jobs: value }));
		const op = (extra: object) => engine.operateTicketTable({ workspace_id: 'PRM-0000', ticket_id: 'PRM-0030', table_field: 'Jobs', operation: 'update_rows', ...extra });
		const before = await read('PRM-0030');
		await rejects(op({ rows: [{ status: 'X' }], row_indices: [0], match_column: 'id', match_value: 1 }), /not both/);
		await rejects(op({ rows: [{ status: 'X' }], row_indices: [5] }), /out of range/);
		await rejects(op({ rows: [{ status: 'X' }, { status: 'Y' }], match_column: 'status', match_value: 'New' }), /exactly one object in 'rows'/);
		await rejects(op({ row_indices: [0] }), /'rows' is required for 'update_rows'/);
		await rejects(engine.operateTicketTable({ workspace_id: 'PRM-0000', ticket_id: 'PRM-0030', table_field: 'Jobs', operation: 'delete_rows' }), /'delete_rows' needs row_indices .* or match_column \+ match_value/);
		assert.strictEqual(await read('PRM-0030'), before);
		// the primary key wins only when no selector is given: row_indices now work on a table with a primary key
		const byIndex = await op({ rows: [{ status: 'Applied' }], row_indices: [1] });
		assert.deepStrictEqual(byIndex.rows, [{ id: 1, status: 'New' }, { id: 2, status: 'Applied' }]);
		const upsert = await op({ rows: [{ id: 1, status: 'Done' }, { id: 7, status: 'New' }] });
		assert.strictEqual(upsert.summary, 'Updated 1 row(s) and inserted 1 new row(s) (primary key not found) in table \'Jobs\'.');
		const del = await engine.operateTicketTable({ workspace_id: 'PRM-0000', ticket_id: 'PRM-0030', table_field: 'Jobs', operation: 'delete_rows', match_column: 'status', match_value: 'New' });
		assert.deepStrictEqual(del.rows, [{ id: 1, status: 'Done' }, { id: 2, status: 'Applied' }]);
	});

	// ---------------- CI-126: parent_path removed (a ticket is named by its ID or Ticket Path) ----------------

	const PARENT_PATH_REMOVED = /^parent_path was removed: pass the Ticket Path as ticket_id, e\.g\. 'DEMO-0001\/DEMO-0003'/;

	test('ANYAG-0395: getTicketHistory: parent_path is an error; the Ticket Path names the exact ticket', async () => {
		await rejects(engine.getTicketHistory({ workspace_id: 'PRM-0000', ticket_id: 'PRM-0005', parent_path: '/PRM-0011' } as Parameters<TicketDataEngine['getTicketHistory']>[0]), PARENT_PATH_REMOVED);
		const res = await engine.getTicketHistory({ workspace_id: 'PRM-0000', ticket_id: 'PRM-0011/PRM-0005' });
		assert.deepStrictEqual([res.ticket_id, res.ticket_path], ['PRM-0005', '/PRM-0011/PRM-0005']);
	});

	test('ANYAG-0396: createTicket takes parent_ticket (ID or Ticket Path, \'/\' for the root); parent_path is an error naming parent_ticket', async () => {
		const opts = { workspace_id: 'PRM-0000', ticket_type: 'prm', title: 'New', worklog_record: worklog };
		await rejects(engine.createTicket({ ...opts, parent_path: '/' } as unknown as ICreateTicketToolOptions), /^parent_path was renamed: pass parent_ticket, the ID or Ticket Path of the ticket to create under/);
		await rejects(engine.createTicket({ ...opts } as unknown as ICreateTicketToolOptions), /'parent_ticket' is required/);
		await rejects(engine.createTicket({ ...opts, parent_ticket: 'PRM-0005' }), /Nothing was created: parent_ticket 'PRM-0005' is ambiguous: 2 folders .*'PRM-0010\/PRM-0005', 'PRM-0011\/PRM-0005'/);
		await rejects(engine.createTicket({ ...opts, parent_ticket: 'PRM-0999' }), /Parent ticket 'PRM-0999' was not found/);
		assert.strictEqual(created.length, 0, 'nothing created on any error');
		await engine.createTicket({ ...opts, parent_ticket: 'PRM-0011/PRM-0005' });
		await engine.createTicket({ ...opts, parent_ticket: 'PRM-0001' });
		await engine.createTicket({ ...opts, parent_ticket: '/' });
		assert.deepStrictEqual((created as Array<{ targetParentUri: URI }>).map(c => c.targetParentUri.path), ['/ws/PRM-0011/PRM-0005', '/ws/PRM-0001', '/ws']);
		const schema = new CreateTicketTool(engine).getToolData().inputSchema as { properties: Record<string, unknown>; required: string[] };
		assert.deepStrictEqual([schema.properties.parent_path, schema.required.includes('parent_ticket')], [undefined, true]);
	});

	test('ANYAG-0397: updateTicket: parent_path is an error; updates cannot write Ticket Path / Parent Path / Sub Tickets (use moveTicket)', async () => {
		const before = await read('PRM-0011/PRM-0005');
		await rejects(engine.updateTicket({ workspace_id: 'PRM-0000', ticket_id: 'PRM-0005', parent_path: '/PRM-0011', updates: { '/Status': 'Done' }, worklog_record: worklog } as Parameters<TicketDataEngine['updateTicket']>[0]), PARENT_PATH_REMOVED);
		for (const p of ['/Ticket Path', 'Parent Path', '/Attributes/Parent Path', '/Sub Tickets', 'ticket_path', '/Parent Ticket ID']) {
			await rejects(engine.updateTicket({ workspace_id: 'PRM-0000', ticket_id: 'PRM-0011/PRM-0005', updates: { [p]: 'PRM-0010', '/Status': 'Done' }, worklog_record: worklog }), new RegExp(`^Nothing was changed: '${p.replace(/\//g, '\\/')}' cannot be written\\. .*use anyagent_move_ticket \\(moveTicket\\)`));
		}
		assert.strictEqual(await read('PRM-0011/PRM-0005'), before, 'nothing written');
		const res = await engine.updateTicket({ workspace_id: 'PRM-0000', ticket_id: 'PRM-0011/PRM-0005', updates: { '/Status': 'Done' }, worklog_record: worklog });
		assert.strictEqual(res.ticket_path, '/PRM-0011/PRM-0005');
		assert.strictEqual(readTicketStatus(await read('PRM-0011/PRM-0005')), 'Done');
	});

	test('ANYAG-0398: deleteTicket: parent_path is an error and nothing is removed', async () => {
		const before = await read('PRM-0011/PRM-0005');
		await rejects(engine.deleteTicket({ workspace_id: 'PRM-0000', ticket_id: 'PRM-0005', parent_path: '/PRM-0011', worklog_record: worklog } as Parameters<TicketDataEngine['deleteTicket']>[0]), PARENT_PATH_REMOVED);
		assert.strictEqual(await read('PRM-0011/PRM-0005'), before);
		assert.strictEqual((new DeleteTicketTool(engine).getToolData().inputSchema as { properties: Record<string, unknown> }).properties.parent_path, undefined);
	});

	test('ANYAG-0400: operateTicketTable: parent_path is an error; the Ticket Path names the exact ticket', async () => {
		await rejects(engine.operateTicketTable({ workspace_id: 'PRM-0000', ticket_id: 'PRM-0005', parent_path: '/PRM-0011', table_field: 'Jobs', operation: 'get_table' } as Parameters<TicketDataEngine['operateTicketTable']>[0]), PARENT_PATH_REMOVED);
		// the path resolves the exact folder: PRM-0011/PRM-0005 has no Data Table, so the error is about the table, not the ticket
		await rejects(engine.operateTicketTable({ workspace_id: 'PRM-0000', ticket_id: 'PRM-0011/PRM-0005', table_field: 'Jobs', operation: 'get_table' }), /Jobs/);
		assert.strictEqual((new OperateTicketTableTool(engine).getToolData().inputSchema as { properties: Record<string, unknown> }).properties.parent_path, undefined);
	});
});
