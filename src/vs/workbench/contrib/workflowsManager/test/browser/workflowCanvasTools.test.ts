/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { IToolInvocation, IToolResult } from '../../../chat/common/tools/languageModelToolsService.js';
import { checkAiAgentToolCall, IAiAgentGuardContext } from '../../../aiAgent/common/aiAgentGuard.js';
import { allowedToolIds, permissionsOfTool } from '../../../aiAgent/common/aiAgentToolGroups.js';
import { changesFromToolResult } from '../../../aiAgent/common/aiAgentChanges.js';
import { applyWorkflowEdits, checkWorkflowGraph, describeWorkflowForAi, WORKFLOW_BUILD_GUIDANCE } from '../../common/workflowAiCanvas.js';
import { isSecretLikeFileName } from '../../common/workflowAiContext.js';
import { EditWorkflowTool, GetWorkflowContextTool, GetWorkflowTool, IWorkflowCanvasToolDeps } from '../../browser/tools/workflowCanvasTools.js';
import { summarizeTicketRunForTool } from '../../browser/tools/workflowTools.js';
import { ICustomModule } from '../../../entityPersistence/common/entityPersistence.js';

/*
 * CI-144: the AI builds a workflow canvas. anyagent_edit_workflow: all or nothing, the AI's own ids for new nodes, the
 * lock refusal, the graph warnings, the top-to-bottom placement, cards; anyagent_get_workflow; the context tool never
 * returns a secret; permissions and the change scope; the run result carries the run ID.
 */

type Json = Record<string, unknown>;

const SECRET = 'sk-live-ci144-never-shown-0123456789';

function ticketMd(id: string, type: string): string {
	return `# ${id}\n\n## Overview\n\n- **Workspace ID**: CIW-0000\n- **Ticket ID**: ${id}\n- **Ticket Type**: ${type}\n\n- **Status**: Todo\n`;
}

suite('CI-144 AI builds workflow canvases', () => {
	const disposables = new DisposableStore();
	let fs: FileService;
	const ws = URI.from({ scheme: Schemas.inMemory, path: '/ws' });
	const folders: Record<string, URI> = {};
	const types: Record<string, string> = {};
	const flowchart = (id: string) => URI.joinPath(folders[id], '.agents', 'workflow_flowchart.json');
	const write = (uri: URI, text: string) => fs.writeFile(uri, VSBuffer.fromString(text));
	const readJson = async (uri: URI) => JSON.parse((await fs.readFile(uri)).value.toString());
	let deps: IWorkflowCanvasToolDeps;

	async function ticket(id: string, type: string, parent?: string, title?: string) {
		const folder = URI.joinPath(parent ? folders[parent] : ws, id);
		folders[id] = folder;
		types[id] = type;
		await write(URI.joinPath(folder, '.agents', 'ticket.md'), ticketMd(id, type));
		await write(URI.joinPath(folder, '.agents', 'README.md'), `# ${id}\n\n- **Title**: ${title ?? id}\n`);
	}

	setup(async () => {
		fs = disposables.add(new FileService(new NullLogService()));
		disposables.add(fs.registerProvider(Schemas.inMemory, disposables.add(new InMemoryFileSystemProvider())));
		await write(URI.joinPath(ws, '.agents', 'ticket.md'), ticketMd('CIW-0000', 'workspace'));
		await ticket('CIW-0001', 'job', undefined, 'Hiring');
		await ticket('CIW-0002', 'workflow', 'CIW-0001', 'Screen applicants');
		await ticket('CIW-0003', 'task', 'CIW-0001', 'Sibling task');
		await ticket('CIW-0004', 'sub_workflow', 'CIW-0002', 'Score one CV');
		await ticket('CIW-0005', 'task', undefined, 'Not a workflow');
		await ticket('CIW-0006', 'workflow', undefined, 'Locked flow');
		await write(URI.joinPath(folders['CIW-0004'], '.agents', 'sub_workflow.json'), JSON.stringify({ id: 'CIW-0004', name: 'Score one CV', nodes: [], links: [], inputs: [{ name: 'cv_text', defaultValue: '' }], outputs: [{ varName: 'score', label: 'score', defaultFormat: 'text' }] }));
		await write(flowchart('CIW-0002'), JSON.stringify({ nodes: [{ id: 'start', type: 'circle', x: 100, y: 40, width: 64, height: 64, label: 'Start' }, { id: 'n1', type: 'round-rect', x: 60, y: 160, width: 180, height: 80, label: '1. Process Pipeline' }], links: [{ id: 'l1', from: 'start', to: 'n1', style: 'arrow-single' }], routingMode: 'orthogonal', statusOnSuccessfulRun: 'Done' }));
		await write(flowchart('CIW-0006'), JSON.stringify({ nodes: [{ id: 'start', type: 'circle', x: 0, y: 0, width: 64, height: 64, label: 'Start' }], links: [], locked: true, lockedBy: 'Tester', lockedAt: '2026-12-13T00:00:00Z' }));
		// files of the workflow ticket: a CSV, notes, a secret .env, a key file and a config with a token
		await write(URI.joinPath(folders['CIW-0002'], 'applicants.csv'), 'name,email\nAda,ada@example.com\n');
		await write(URI.joinPath(folders['CIW-0002'], 'notes.md'), '# Notes\nScreen every CV within 2 days.\n');
		await write(URI.joinPath(folders['CIW-0002'], '.env'), `OPENAI_API_KEY=${SECRET}\n`);
		await write(URI.joinPath(folders['CIW-0002'], 'deploy.pem'), `-----BEGIN PRIVATE KEY-----\n${SECRET}\n`);
		await write(URI.joinPath(folders['CIW-0002'], 'settings.json'), JSON.stringify({ apiKey: SECRET, model: 'x' }));
		deps = {
			fileService: fs,
			resolver: {
				findWorkspaceUri: async () => ws,
				resolveTicketPaths: async (_w, ref) => {
					const id = ref.split('/').filter(Boolean).pop() ?? ref;
					return folders[id] ? { folderUri: folders[id], ticketId: id, ticketType: types[id] } : undefined;
				}
			},
			resolveIOContract: data => ({ inputs: (data.nodes as Json[]).flatMap(n => ((n.pipeline as Json[] | undefined) ?? []).flatMap(s => ((s.component as Json)?.type === 'parameters' ? ((s.component as Json).parameters as Json[]) : []).map(p => ({ name: String(p.name), label: String(p.name), defaultValue: String(p.defaultValue ?? ''), componentId: '', componentLabel: '' })))), outputs: [] }),
			listCredentialNames: async () => [{ title: 'OpenAI', items: [{ name: 'API Key', reference: '{{credential:OpenAI/API Key}}' }] }]
		};
	});

	teardown(() => disposables.clear());
	ensureNoDisposablesAreLeakedInTestSuite();

	const invoke = async (tool: { invoke(i: IToolInvocation, c: never, p: never, t: CancellationToken): Promise<IToolResult> }, parameters: Json) => {
		const r = await tool.invoke({ parameters } as unknown as IToolInvocation, undefined as never, undefined as never, CancellationToken.None);
		const text = (r.content[0] as { value: string }).value;
		return { error: r.toolResultError, data: JSON.parse(text) as Json, text };
	};

	test('edit: new nodes with the AI\'s own ids are linked in the same call; skeleton descriptions; placed top to bottom without overlap', async () => {
		const before = (await fs.readFile(flowchart('CIW-0002'))).value.toString();
		const r = await invoke(new EditWorkflowTool(deps), {
			ticket_id: 'CIW-0002', operations: [
				{ op: 'remove_node', node: 'n1' },
				{ op: 'add_node', id: 'load', title: 'Load applicants', description: 'Read applicants.csv into a list.' },
				{ op: 'add_node', id: 'empty', title: 'Any applicants?', shape: 'decision' },
				{ op: 'add_node', id: 'score', title: 'Score each CV', description: 'Call the Score one CV sub-workflow for every applicant.' },
				{ op: 'add_node', id: 'notify', title: 'Tell the recruiter', description: 'Send the shortlist.' },
				{ op: 'add_node', id: 'end', title: 'End' },
				{ op: 'add_link', from: 'start', to: 'load' },
				{ op: 'add_link', from: 'load', to: 'empty' },
				{ op: 'add_link', from: 'empty', to: 'score', condition: 'len(load_applicants) > 0' },
				{ op: 'add_link', from: 'empty', to: 'notify', condition: 'len(load_applicants) == 0' },
				{ op: 'add_link', from: 'score', to: 'notify' },
				{ op: 'add_link', from: 'notify', to: 'end' }
			]
		});
		assert.strictEqual(r.error, undefined, r.text);
		const disk = await readJson(flowchart('CIW-0002'));
		assert.notStrictEqual(JSON.stringify(disk), before);
		assert.deepStrictEqual(disk.nodes.map((n: Json) => n.id), ['start', 'load', 'empty', 'score', 'notify', 'end']);
		assert.strictEqual(disk.statusOnSuccessfulRun, 'Done', 'other keys of the file are kept');
		assert.strictEqual(disk.nodes.find((n: Json) => n.id === 'load').description, 'Read applicants.csv into a list.');
		assert.strictEqual(disk.nodes.find((n: Json) => n.id === 'empty').type, 'diamond');
		assert.strictEqual(disk.nodes.find((n: Json) => n.id === 'end').type, 'circle');
		assert.ok(disk.links.some((l: Json) => l.from === 'empty' && l.to === 'score' && l.label === 'len(load_applicants) > 0' && l.condition === 'len(load_applicants) > 0'));
		assert.deepStrictEqual((r.data.created as Json).nodes, { load: 'load', empty: 'empty', score: 'score', notify: 'notify', end: 'end' });
		// placement: each new node below the node that links to it, no two nodes overlap
		const byId = new Map<string, Json>(disk.nodes.map((n: Json) => [String(n.id), n]));
		const y = (id: string) => Number(byId.get(id)!.y);
		assert.ok(y('load') > y('start') && y('empty') > y('load') && y('score') > y('empty') && y('end') > y('notify'), JSON.stringify(disk.nodes.map((n: Json) => [n.id, n.x, n.y])));
		for (const a of disk.nodes) {
			for (const b of disk.nodes) {
				if (a !== b) {
					const apart = a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y;
					assert.ok(apart, `${a.id} overlaps ${b.id}`);
				}
			}
		}
		assert.deepStrictEqual(r.data.warnings, [], JSON.stringify(r.data.warnings));
		// the work log records the change
		const logs = ((await fs.resolve(URI.joinPath(folders['CIW-0002'], '.agents'))).children ?? []).map(c => c.name);
		assert.ok(logs.some(n => /worklog/i.test(n)), logs.join(','));
		// read back: descriptions, shapes, Start
		const g = await invoke(new GetWorkflowTool(deps), { ticket_id: 'CIW-0002' });
		assert.strictEqual(g.data.start_node, 'start');
		assert.strictEqual(g.data.locked, false);
		const nodes = g.data.nodes as Json[];
		assert.strictEqual(nodes.find(n => n.id === 'load')!.description, 'Read applicants.csv into a list.');
		assert.strictEqual(nodes.find(n => n.id === 'empty')!.shape, 'decision');
		assert.strictEqual(nodes.find(n => n.id === 'end')!.shape, 'end');
	});

	test('edit: all or nothing: a bad operation in the middle changes nothing', async () => {
		const before = (await fs.readFile(flowchart('CIW-0002'))).value.toString();
		const r = await invoke(new EditWorkflowTool(deps), {
			ticket_id: 'CIW-0002', operations: [
				{ op: 'add_node', id: 'a', title: 'A' },
				{ op: 'add_link', from: 'start', to: 'a' },
				{ op: 'add_link', from: 'a', to: 'does_not_exist' },
				{ op: 'add_node', id: 'b', title: 'B' }
			]
		});
		assert.match(String(r.error), /^Operation 3 \(add_link\): no node 'does_not_exist'\..*Nothing was changed\.$/s);
		assert.strictEqual((await fs.readFile(flowchart('CIW-0002'))).value.toString(), before);
		const dup = await invoke(new EditWorkflowTool(deps), { ticket_id: 'CIW-0002', operations: [{ op: 'add_node', id: 'start', title: 'Again' }] });
		assert.match(String(dup.error), /a node with id 'start' already exists/);
		const unknownKey = await invoke(new EditWorkflowTool(deps), { ticket_id: 'CIW-0002', operations: [{ op: 'add_link', from: 'start', to: 'n1', label: 'x' }] });
		assert.match(String(unknownKey.error), /add_link does not take "label"\. It takes: id, from, to, condition/);
		const secret = await invoke(new EditWorkflowTool(deps), { ticket_id: 'CIW-0002', operations: [{ op: 'add_card', node: 'n1', type: 'http_request', title: 'Call API', settings: { httpUrl: 'https://example.com', httpAuthToken: SECRET } }] });
		assert.match(String(secret.error), /httpAuthToken' must reference a credential/);
		assert.strictEqual((await fs.readFile(flowchart('CIW-0002'))).value.toString(), before);
		const notWorkflow = await invoke(new EditWorkflowTool(deps), { ticket_id: 'CIW-0005', operations: [{ op: 'add_node', title: 'X' }] });
		assert.match(String(notWorkflow.error), /CIW-0005 is a task ticket, not a workflow/);
	});

	test('edit: a locked canvas is refused with a clear message and stays as it is', async () => {
		const before = (await fs.readFile(flowchart('CIW-0006'))).value.toString();
		const r = await invoke(new EditWorkflowTool(deps), { ticket_id: 'CIW-0006', operations: [{ op: 'add_node', title: 'Fetch' }] });
		assert.match(String(r.error), /Workflow CIW-0006 is locked \(locked by Tester at 2026-12-13T00:00:00Z\), so its canvas cannot be changed; nothing was changed\. Ask the user to unlock it with the Lock button/);
		assert.strictEqual(r.data.locked, true);
		assert.strictEqual((await fs.readFile(flowchart('CIW-0006'))).value.toString(), before);
		const g = await invoke(new GetWorkflowTool(deps), { ticket_id: 'CIW-0006' });
		assert.strictEqual(g.data.locked, true);
		assert.strictEqual(g.data.locked_by, 'Tester');
	});

	test('edit: cards (settings, variables, built-in calls, Inputs / Output / Action Buttons), a loop with an exit, update and remove', async () => {
		const ops = [
			{ op: 'update_node', node: 'n1', title: 'Fetch jobs', description: 'Get the open jobs.', variables: [{ name: 'attempt', initial_value: '0', expression: '+= 1' }] },
			{ op: 'add_card', node: 'n1', type: 'parameters', title: 'Inputs', settings: { parameters: [{ name: 'city', default_value: 'Boston' }] } },
			{ op: 'add_card', node: 'n1', type: 'python', title: 'Fetch Jobs', settings: { pythonCode: 'OUTPUT = [1, 2]' } },
			{ op: 'add_card', node: 'n1', type: 'run_tickets', title: 'Run Report', variable: 'report_run', settings: { wfTicketTarget: 'CIW-0003' } },
			{ op: 'add_node', id: 'gate', title: 'Approve list', cards: [{ type: 'button_group', title: 'Decide', settings: { buttons: [{ label: 'Approve' }, { label: 'Reject' }] } }] },
			{ op: 'add_node', id: 'out', title: 'Result', cards: [{ type: 'output', title: 'Output', settings: { outputSpecs: [{ name: 'jobs', value: '{fetch_jobs}' }] } }] },
			{ op: 'add_node', id: 'end', title: 'End' },
			{ op: 'add_link', from: 'n1', to: 'n1', condition: 'attempt < 3 and not fetch_jobs' },
			{ op: 'add_link', from: 'n1', to: 'gate', condition: 'attempt >= 3 or fetch_jobs' },
			{ op: 'add_link', from: 'gate', to: 'out', condition: 'yes' },
			{ op: 'add_link', from: 'gate', to: 'end', condition: 'reject' },
			{ op: 'add_link', from: 'out', to: 'end' }
		];
		const r = await invoke(new EditWorkflowTool(deps), { ticket_id: 'CIW-0002', operations: ops });
		assert.strictEqual(r.error, undefined, r.text);
		const disk = await readJson(flowchart('CIW-0002'));
		const n1 = disk.nodes.find((n: Json) => n.id === 'n1');
		assert.deepStrictEqual(n1.outputVariables, [{ name: 'attempt', initialValue: '0', expression: '+= 1' }]);
		const py = n1.pipeline.find((s: Json) => (s.component as Json).type === 'python');
		assert.strictEqual(py.component.pythonCode, 'OUTPUT = [1, 2]');
		assert.strictEqual(py.component.outputVariableName, 'fetch_jobs');
		assert.strictEqual(py.type, 'component');
		const run = n1.pipeline.find((s: Json) => (s.component as Json).type === 'run_tickets');
		assert.strictEqual(run.type, 'call_function');
		assert.strictEqual(run.expression, 'report_run = RUN_TICKETS(ticket="CIW-0003", params={})');
		assert.strictEqual(n1.pipeline[0].component.parameters[0].name, 'city');
		const gate = disk.nodes.find((n: Json) => n.id === 'gate');
		assert.deepStrictEqual(gate.pipeline[0].component.buttons.map((b: Json) => b.label), ['Approve', 'Reject']);
		const out = disk.nodes.find((n: Json) => n.id === 'out');
		assert.strictEqual(out.pipeline[0].component.outputSpecs[0].sourceExpression, '{fetch_jobs}');
		// CI-145: "Approve list" says a person acts and has its Action Buttons card: no warning; the loop has an exit and conditions
		assert.deepStrictEqual((r.data.warnings as Json[]).map(w => w.problem), []);
		const cards = (r.data.created as Json).cards as Json[];
		assert.ok(cards.some(c => c.title === 'Fetch Jobs' && c.variable === 'fetch_jobs'));
		// update / remove a card
		const u = await invoke(new EditWorkflowTool(deps), {
			ticket_id: 'CIW-0002', operations: [
				{ op: 'update_card', node: 'n1', card: 'Fetch Jobs', settings: { pythonCode: 'OUTPUT = [3]' }, ignore_error: true },
				{ op: 'remove_card', node: 'n1', card: 'Run Report' },
				{ op: 'set_link_condition', from: 'out', to: 'end', condition: 'always' }
			]
		});
		assert.strictEqual(u.error, undefined, u.text);
		const disk2 = await readJson(flowchart('CIW-0002'));
		const n1b = disk2.nodes.find((n: Json) => n.id === 'n1');
		assert.strictEqual(n1b.pipeline.length, 2);
		assert.strictEqual(n1b.pipeline[1].component.pythonCode, 'OUTPUT = [3]');
		assert.strictEqual(n1b.pipeline[1].component.ignoreError, true);
		const g = await invoke(new GetWorkflowTool(deps), { ticket_id: 'CIW-0002' });
		const gn1 = (g.data.nodes as Json[]).find(n => n.id === 'n1')!;
		assert.deepStrictEqual((gn1.cards as Json[]).map(c => [c.title, c.type, c.variable ?? null]), [['Inputs', 'parameters', null], ['Fetch Jobs', 'python', 'fetch_jobs']]);
		assert.deepStrictEqual(gn1.variables, [{ name: 'attempt', initial_value: '0', expression: '+= 1' }]);
		assert.strictEqual(((g.data.links as Json[]).find(l => l.from === 'out')!).condition, 'always');
	});

	test('graph warnings: no Start, unreachable, dead end, loop without exit / condition, dangling link, a person step without buttons, decision without conditions, missing setting', () => {
		const w = (data: Json) => checkWorkflowGraph(data).map(x => x.problem);
		const n = (id: string, label: string, type = 'round-rect', extra: Json = {}) => ({ id, label, type, x: 0, y: 0, width: 100, height: 60, ...extra });
		assert.ok(w({ nodes: [n('a', 'A'), n('b', 'B')], links: [{ id: 'l', from: 'a', to: 'b' }] }).includes('no_start'));
		const base = [n('s', 'Start', 'circle'), n('a', 'A'), n('e', 'End', 'circle')];
		assert.deepStrictEqual(w({ nodes: [...base, n('x', 'Orphan')], links: [{ id: '1', from: 's', to: 'a' }, { id: '2', from: 'a', to: 'e' }] }).sort(), ['dead_end', 'unreachable']);
		assert.ok(w({ nodes: base, links: [{ id: '1', from: 's', to: 'a' }, { id: '2', from: 'a', to: 'a' }] }).includes('loop_without_exit'));
		assert.ok(w({ nodes: base, links: [{ id: '1', from: 's', to: 'a' }, { id: '2', from: 'a', to: 'a' }, { id: '3', from: 'a', to: 'e' }] }).includes('loop_without_condition'));
		assert.ok(!w({ nodes: base, links: [{ id: '1', from: 's', to: 'a' }, { id: '2', from: 'a', to: 'a', label: 'i < 3' }, { id: '3', from: 'a', to: 'e', label: 'i >= 3' }] }).some(p => p.startsWith('loop')));
		assert.ok(w({ nodes: base, links: [{ id: '1', from: 's', to: 'a' }, { id: '2', from: 'a', to: 'gone' }, { id: '3', from: 'a', to: 'e' }] }).includes('dangling_link'));
		// CI-145: words never make a run wait: a step that says a person acts but has no Action Buttons card is warned about
		// (CI-146: only once the flow has cards, and only for a clear phrase such as "Get approval")
		const card = (id: string) => ({ pipeline: [{ id: `s_${id}`, type: 'component', component: { id: `c_${id}`, type: 'python', label: `Code ${id}`, pythonCode: 'OUTPUT = 1' } }] });
		const pause = checkWorkflowGraph({ nodes: [base[0], n('p', 'Prepare', 'round-rect', card('p')), n('r', 'Get approval'), base[2]], links: [{ id: '1', from: 's', to: 'p' }, { id: '0', from: 'p', to: 'r' }, { id: '2', from: 'r', to: 'e' }] });
		assert.match(pause.find(x => x.problem === 'person_step_without_buttons')!.message, /says a person should act \("Get approval"\) but has no Action Buttons card, so runs do NOT stop there/);
		assert.ok(w({ nodes: [base[0], n('d', 'Ok?', 'diamond'), n('a', 'A'), base[2]], links: [{ id: '1', from: 's', to: 'd' }, { id: '2', from: 'd', to: 'a' }, { id: '3', from: 'd', to: 'e' }, { id: '4', from: 'a', to: 'e' }] }).includes('decision_without_conditions'));
		const missing = checkWorkflowGraph({ nodes: [base[0], n('a', 'A', 'round-rect', { pipeline: [{ id: 's1', type: 'component', component: { id: 'c1', type: 'shell', label: 'Run' } }] }), base[2]], links: [{ id: '1', from: 's', to: 'a' }, { id: '2', from: 'a', to: 'e' }] });
		assert.match(missing.find(x => x.problem === 'missing_setting')!.message, /Card 'Run' in node 'A' \(a\) has no shellScript yet/);
		// the AI reads the same warnings
		const read = describeWorkflowForAi({ nodes: [n('r', 'Manual check'), n('b', 'Release', 'round-rect', { pipeline: [{ id: 's1', type: 'component', component: { id: 'c1', type: 'button_group', label: 'Go', buttons: [{ id: 'b1', label: 'Approve' }] } }] })], links: [] }, 'workflow').nodes as Json[];
		assert.strictEqual(read[0].waits_for_person, undefined, 'a title never makes a node wait');
		assert.strictEqual(read[0].waits_for_person_by_title, undefined);
		assert.strictEqual(read[1].waits_for_person, true, 'an Action Buttons card does');
		const withButtons = checkWorkflowGraph({ nodes: [base[0], n('r', 'Manager review', 'round-rect', { pipeline: [{ id: 's1', type: 'component', component: { id: 'c1', type: 'button_group', label: 'Review', buttons: [{ id: 'b1', label: 'Approve' }] } }] }), base[2]], links: [{ id: '1', from: 's', to: 'r' }, { id: '2', from: 'r', to: 'e' }] });
		assert.ok(!withButtons.some(x => x.problem === 'person_step_without_buttons'), 'no warning when the step has buttons');
		const described = checkWorkflowGraph({ nodes: [base[0], n('x', 'Send', 'round-rect', { description: 'The manager must approve the invoice first', ...card('x') }), base[2]], links: [{ id: '1', from: 's', to: 'x' }, { id: '2', from: 'x', to: 'e' }] });
		assert.ok(described.some(x => x.problem === 'person_step_without_buttons'), 'the description counts too');
	});

	test('CI-145: the AI cannot turn on "Let the AI press these buttons"; an approval step gets an Action Buttons card', async () => {
		const r = await invoke(new EditWorkflowTool(deps), { ticket_id: 'CIW-0002', operations: [{ op: 'add_node', id: 'ok', title: 'Approve', cards: [{ type: 'button_group', title: 'Review', settings: { buttons: [{ label: 'Approve' }], allowAiPress: true } }] }] });
		assert.ok(r.error, 'refused');
		assert.match(String(r.text), /can only be set by a person in the card's settings; the AI cannot set it/);
		const before = await readJson(flowchart('CIW-0002'));
		assert.ok(!before.nodes.some((n: Json) => n.id === 'ok'), 'all or nothing: nothing added');
		const r2 = await invoke(new EditWorkflowTool(deps), { ticket_id: 'CIW-0002', operations: [{ op: 'add_node', id: 'ok', title: 'Manager review', cards: [{ type: 'button_group', title: 'Review', settings: { buttons: [{ label: 'Approve' }, { label: 'Reject' }] } }] }, { op: 'add_link', from: 'start', to: 'ok' }] });
		assert.strictEqual(r2.error, undefined, r2.text);
		const card = (await readJson(flowchart('CIW-0002'))).nodes.find((n: Json) => n.id === 'ok').pipeline[0].component;
		assert.strictEqual(card.allowAiPress, undefined, 'default off');
		assert.ok(!(r2.data.warnings as Json[]).some(w => w.problem === 'person_step_without_buttons'));
		assert.match(WORKFLOW_BUILD_GUIDANCE, /A run waits for a person ONLY at an Action Buttons card/);
		assert.doesNotMatch(WORKFLOW_BUILD_GUIDANCE, /makes every run stop there/);
	});

	test('CI-146: the run engine\'s Sub-Workflow cycle check is reported by edit and get (sub_workflow_cycle)', async () => {
		const roots: Json[] = [];
		const cyc: IWorkflowCanvasToolDeps = { ...deps, checkCallCycle: async root => { roots.push(root as unknown as Json); return 'Recursive Sub-Workflow call: Screen applicants -> Score one CV -> Screen applicants.'; } };
		const r = await invoke(new EditWorkflowTool(cyc), { ticket_id: 'CIW-0002', operations: [{ op: 'update_node', node: 'n1', title: 'Score' }] });
		assert.strictEqual(r.error, undefined, r.text);
		const w = (r.data.warnings as Json[]).find(x => x.problem === 'sub_workflow_cycle')!;
		assert.match(String(w.message), /^A run will NOT start: Recursive Sub-Workflow call/);
		assert.strictEqual(roots[0].kind, 'workflow');
		assert.strictEqual(roots[0].label, 'CIW-0002');
		const g = await invoke(new GetWorkflowTool(cyc), { ticket_id: 'CIW-0002' });
		assert.ok((g.data.warnings as Json[]).some(x => x.problem === 'sub_workflow_cycle'));
		const none = await invoke(new GetWorkflowTool({ ...deps, checkCallCycle: async () => undefined }), { ticket_id: 'CIW-0002' });
		assert.ok(!(none.data.warnings as Json[]).some(x => x.problem === 'sub_workflow_cycle'));
	});

	test('layout: nodes without a position go under their parent, children side by side, never on an existing node', () => {
		const data = { nodes: [{ id: 'start', type: 'circle', x: 200, y: 40, width: 64, height: 64, label: 'Start' }, { id: 'old', type: 'round-rect', x: 120, y: 160, width: 240, height: 80, label: 'Old' }], links: [] };
		const r = applyWorkflowEdits(data, [
			{ op: 'add_node', id: 'a', title: 'A' }, { op: 'add_node', id: 'b', title: 'B' }, { op: 'add_node', id: 'c', title: 'C', position: { x: 900, y: 900 } },
			{ op: 'add_link', from: 'start', to: 'a' }, { op: 'add_link', from: 'start', to: 'b' }
		], { newId: p => `${p}_x` });
		assert.ok(r.ok, r.error);
		const nodes = r.data!.nodes;
		const get = (id: string) => nodes.find(n => n.id === id)!;
		assert.deepStrictEqual([get('c').x, get('c').y], [900, 900], 'a given position is kept');
		assert.deepStrictEqual(r.placed.sort(), ['a', 'b']);
		assert.ok(Number(get('a').y) > 104 && Number(get('b').y) > 104);
		for (const id of ['a', 'b']) {
			const n = get(id);
			const o = get('old');
			assert.ok(Number(n.x) >= Number(o.x) + Number(o.width) || Number(n.x) + Number(n.width) <= Number(o.x) || Number(n.y) >= Number(o.y) + Number(o.height) || Number(n.y) + Number(n.height) <= Number(o.y), `${id} on Old`);
		}
		assert.notStrictEqual(get('a').x, get('b').x);
	});

	test('sub-workflow: the edit is saved in sub_workflow.json with the inputs it gives and the ticket.md summary', async () => {
		const r = await invoke(new EditWorkflowTool(deps), {
			ticket_id: 'CIW-0004', operations: [
				{ op: 'add_node', id: 'start', title: 'Start' },
				{ op: 'add_node', id: 'in', title: 'Read CV', cards: [{ type: 'parameters', title: 'Inputs', settings: { parameters: [{ name: 'cv_text' }, { name: 'job' }] } }] },
				{ op: 'add_link', from: 'start', to: 'in' }
			]
		});
		assert.strictEqual(r.error, undefined, r.text);
		const def = await readJson(URI.joinPath(folders['CIW-0004'], '.agents', 'sub_workflow.json'));
		assert.strictEqual(def.id, 'CIW-0004');
		assert.strictEqual(def.name, 'Score one CV');
		assert.deepStrictEqual(def.nodeIds, ['start', 'in']);
		assert.deepStrictEqual(def.inputs.map((i: Json) => i.name), ['cv_text', 'job']);
		const g = await invoke(new GetWorkflowTool(deps), { ticket_id: 'CIW-0004' });
		assert.strictEqual(g.data.kind, 'sub_workflow');
		assert.strictEqual(g.data.node_count, 2);
	});

	test('context: files with previews, secret files by name only, no secret value anywhere; nearby tickets, sub-workflows, card types, credential names', async () => {
		const r = await invoke(new GetWorkflowContextTool(deps), { ticket_id: 'CIW-0002' });
		assert.strictEqual(r.error, undefined, r.text);
		assert.ok(!r.text.includes(SECRET), 'no secret value in the result');
		const files = r.data.files as Json[];
		assert.deepStrictEqual(files.map(f => f.name).sort(), ['applicants.csv', 'notes.md', 'settings.json']);
		assert.match(String(files.find(f => f.name === 'notes.md')!.preview), /Screen every CV within 2 days/);
		assert.match(String(files.find(f => f.name === 'applicants.csv')!.preview), /name,email/);
		assert.deepStrictEqual((r.data.secret_files_not_read as string[]).sort(), ['.env', 'deploy.pem']);
		assert.deepStrictEqual(r.data.parent, { ticket_id: 'CIW-0001', type: 'job', title: 'Hiring' });
		assert.deepStrictEqual((r.data.siblings as Json[]).map(s => s.ticket_id), ['CIW-0003']);
		assert.deepStrictEqual((r.data.children as Json[]).map(s => s.ticket_id), ['CIW-0004']);
		const sub = (r.data.sub_workflows as Json[])[0];
		assert.strictEqual(sub.ticket_id, 'CIW-0004');
		assert.deepStrictEqual(sub.inputs, [{ name: 'cv_text' }]);
		assert.deepStrictEqual(sub.outputs, [{ name: 'score', format: 'text' }]);
		const types = (r.data.card_types as Json[]).map(c => c.type);
		for (const t of ['parameters', 'output', 'python', 'shell', 'http_request', 'prompt', 'ai_agent', 'button_group', 'sub_workflow']) {
			assert.ok(types.includes(t), t);
		}
		assert.deepStrictEqual(r.data.credentials, [{ title: 'OpenAI', items: [{ name: 'API Key', reference: '{{credential:OpenAI/API Key}}' }] }]);
		assert.ok((r.data.rules as string[]).some(x => /waits for a person ONLY at an Action Buttons card/.test(x)));
		assert.ok((r.data.rules as string[]).some(x => /Let the AI press these buttons/.test(x)));
		// CI-173: the full building rules come with the context
		assert.match(String(r.data.build_guide), /DOCUMENTS FROM A TEMPLATE/);
		assert.match(String(r.data.build_guide), /user_said/);
		assert.ok(!(r.data.rules as string[]).some(x => /"human", "approval", "review", "manual"/.test(x)), 'the old title rule is gone');
		assert.ok(isSecretLikeFileName('.env.local') && isSecretLikeFileName('id_rsa') && isSecretLikeFileName('my_token.txt') && !isSecretLikeFileName('report.md'));
	});

	test('permissions and change scope; changes list; guidance text; run result carries the run ID', async () => {
		assert.deepStrictEqual(permissionsOfTool('anyagent_get_workflow').map(p => p.id), ['tickets.read']);
		assert.deepStrictEqual(permissionsOfTool('anyagent_get_workflow_context').map(p => p.id), ['tickets.read']);
		assert.deepStrictEqual(permissionsOfTool('anyagent_edit_workflow').map(p => p.id), ['tickets.change']);
		assert.ok(allowedToolIds(['tickets.run']).has('anyagent_stop_workflow') && allowedToolIds(['tickets.read']).has('anyagent_get_workflow_state'));
		const ctx = (over: Partial<IAiAgentGuardContext> = {}): IAiAgentGuardContext => ({
			permissions: ['tickets.read', 'tickets.change'], scope: 'children', cardLabel: 'AI Agent', ticketId: 'CIW-0001', ticketFolder: '/ws/CIW-0001', workspaceFolder: '/ws', workspaceCode: 'CIW', chainTicketIds: [],
			resolveTicketFolder: async ref => ({ 'CIW-0002': '/ws/CIW-0001/CIW-0002', 'CIW-0006': '/ws/CIW-0006' } as Record<string, string>)[ref.split('/').pop() ?? ''], ...over
		});
		assert.strictEqual(await checkAiAgentToolCall(ctx(), 'anyagent_edit_workflow', { ticket_id: 'CIW-0002', operations: [] }), undefined);
		assert.match((await checkAiAgentToolCall(ctx(), 'anyagent_edit_workflow', { ticket_id: 'CIW-0006', operations: [] }))!, /changing CIW-0006 is outside this AI Agent's change scope/);
		assert.match((await checkAiAgentToolCall(ctx({ permissions: ['tickets.read'] }), 'anyagent_edit_workflow', { ticket_id: 'CIW-0002' }))!, /"Change tickets" is not ticked/);
		assert.strictEqual(await checkAiAgentToolCall(ctx({ permissions: ['tickets.read'] }), 'anyagent_get_workflow_context', { ticket_id: 'CIW-0006' }), undefined);
		assert.deepStrictEqual(changesFromToolResult('anyagent_edit_workflow', { ticket_id: 'CIW-0002' }, JSON.stringify({ ticket_id: 'CIW-0002', done: ['a', 'b'] })).map(c => [c.kind, c.id, c.what]), [['changed', 'CIW-0002', 'workflow canvas (2 changes)']]);
		assert.match(WORKFLOW_BUILD_GUIDANCE, /What I added that you didn't mention/);
		assert.match(WORKFLOW_BUILD_GUIDANCE, /SKELETON/);
		const s = summarizeTicketRunForTool({ success: true, ticketId: 'CIW-0002', kind: 'workflow', status: 'success', durationMs: 5, workflowRunId: 'run-123', stepResults: [] }, 'AI Agent');
		assert.strictEqual(s.runId, 'run-123');
		assert.strictEqual(summarizeTicketRunForTool({ success: true, ticketId: 'T', durationMs: 5, workflowRunId: 'x', stepResults: [] }, 'AI Agent').runId, undefined, 'a plain ticket run has no run ID');
	});

	test('CI-164: saving a workflow gives the templates its Create Tickets steps use the missing Inputs (backup kept); complete templates and unused ones are not written; unknown names of its own cards are listed', async () => {
		const tplDir = URI.from({ scheme: Schemas.inMemory, path: '/global/entity_type' });
		const histDir = (id: string) => URI.joinPath(tplDir, '.history', id);
		const title = { id: 'title', label: 'Title', type: 'text', required: true };
		const agent = { id: 'ai_agent_1', label: 'Generate Spec', type: 'ai_agent', agentGoal: 'Spec for {project_name} on {technology_stack}.', targetModel: 'kept-model' };
		const store: ICustomModule[] = [
			{ id: 'spec-like', name: 'Spec Like', fields: [title, agent] } as ICustomModule,
			{ id: 'complete', name: 'Complete', fields: [title, { id: 'inputs', label: 'Inputs', type: 'parameters', parameters: [{ id: 'p1', name: 'project_name', defaultValue: 'Kept' }, { id: 'p2', name: 'technology_stack', defaultValue: '' }] }, agent] } as ICustomModule,
			{ id: 'unused', name: 'Unused', fields: [title, agent] } as ICustomModule
		];
		for (const m of store) {
			await write(URI.joinPath(tplDir, `${m.id}.yaml`), JSON.stringify(m));
		}
		const saved: string[] = [];
		deps = {
			...deps, templates: {
				list: async () => store.map(m => JSON.parse(JSON.stringify(m))),
				save: async all => {
					for (const m of all) {
						const file = URI.joinPath(tplDir, `${m.id}.yaml`);
						const old = (await fs.readFile(file)).value.toString();
						if (old !== JSON.stringify(m)) {
							saved.push(m.id);
							await fs.writeFile(URI.joinPath(histDir(m.id), 'v1_20261214-000000.yaml'), VSBuffer.fromString(old));
							await write(file, JSON.stringify(m));
						}
					}
				},
				location: async m => ({ file: URI.joinPath(tplDir, `${m.id}.yaml`), historyDir: histDir(m.id) })
			}
		};
		const r = await invoke(new EditWorkflowTool(deps), {
			ticket_id: 'CIW-0002', operations: [
				{ op: 'add_card', node: 'n1', type: 'parameters', title: 'Project Inputs', settings: { parameters: [{ name: 'project_name', default_value: 'Shop' }] } },
				{
					op: 'add_node', id: 'mk', title: 'Create specs', cards: [
						{ type: 'create_tickets', title: 'Create Spec', settings: { wfTicketType: 'spec-like', wfTicketTitle: 'Spec', wfTicketParams: {} } },
						{ type: 'create_tickets', title: 'Create Complete', settings: { wfTicketType: 'complete', wfTicketTitle: 'C', wfTicketParams: {} } },
						{ type: 'prompt', title: 'Summarize', settings: { defaultContent: 'Summarize {project_name} and {mystery_value}' } }
					]
				},
				{ op: 'add_link', from: 'n1', to: 'mk' }
			]
		});
		assert.strictEqual(r.error, undefined, r.text);
		assert.deepStrictEqual(saved, ['spec-like'], 'only the incomplete template the workflow uses is written');
		const updated = r.data.templates_updated as Json[];
		assert.strictEqual(updated.length, 1, r.text);
		assert.deepStrictEqual(updated[0].inputs_added, [{ name: 'project_name', used_by: ['Generate Spec'] }, { name: 'technology_stack', used_by: ['Generate Spec'] }]);
		assert.strictEqual(updated[0].backup, URI.joinPath(histDir('spec-like'), 'v1_20261214-000000.yaml').fsPath);
		assert.deepStrictEqual(updated[0].filled_from_workflow_variables, ['project_name']);
		assert.deepStrictEqual(updated[0].new_tickets_need_values, ['technology_stack']);
		assert.match(String(r.data.tell_the_user), /Create Tickets fills \{project_name\} automatically.*no variable named \{technology_stack\}, so the new tickets will need a value/);
		const disk = JSON.parse((await fs.readFile(URI.joinPath(tplDir, 'spec-like.yaml'))).value.toString());
		assert.deepStrictEqual(disk.fields.map((f: Json) => f.id), ['title', 'inputs', 'ai_agent_1']);
		assert.strictEqual(disk.fields[2].targetModel, 'kept-model', 'other template data is kept');
		assert.deepStrictEqual(r.data.undefined_variables, [{ node: 'Create specs', node_id: 'mk', card: 'Summarize', names: ['mystery_value'] }]);
		assert.ok(String(r.data.undefined_variables_suggestion).includes('Nothing was changed for them'));
		assert.deepStrictEqual(changesFromToolResult('anyagent_edit_workflow', { ticket_id: 'CIW-0002' }, r.text).map(c => [c.kind, c.id, c.what]), [['changed', 'CIW-0002', 'workflow canvas (3 changes)'], ['template', 'spec-like', 'Inputs added: project_name, technology_stack']]);
		// a second save: the template is complete now, nothing is written again
		saved.length = 0;
		store[0] = disk;
		const again = await invoke(new EditWorkflowTool(deps), { ticket_id: 'CIW-0002', operations: [{ op: 'update_node', node: 'mk', description: 'Make the specs' }] });
		assert.strictEqual(again.error, undefined, again.text);
		assert.deepStrictEqual(saved, []);
		assert.strictEqual(again.data.templates_updated, undefined);
	});

	test('CI-165: anyagent_get_workflow names the templates its Create Tickets cards use and the Inputs they miss (nothing is written)', async () => {
		const title = { id: 'title', label: 'Title', type: 'text', required: true };
		const agent = { id: 'ai_agent_1', label: 'Generate Spec', type: 'ai_agent', agentGoal: 'Spec for {project_name}.', targetModel: 'm' };
		let saves = 0;
		const store = [{ id: 'spec-like', name: 'Spec Like', fields: [title, agent] }, { id: 'v-model-spec', name: 'V Model Spec', fields: [title, agent] }] as ICustomModule[];
		deps = { ...deps, templates: { list: async () => store, save: async () => { saves++; }, location: async () => { throw new Error('not reached'); } } };
		const plain = await invoke(new GetWorkflowTool(deps), { ticket_id: 'CIW-0002' });
		assert.strictEqual(plain.data.ticket_templates, undefined, 'a workflow that creates no tickets has no ticket_templates');
		// add the Create Tickets card with the old tool path (without CI-164 completing the template: no store while editing)
		const edit = await invoke(new EditWorkflowTool({ ...deps, templates: undefined }), { ticket_id: 'CIW-0002', operations: [{ op: 'add_card', node: 'n1', type: 'create_tickets', title: 'Make Spec', settings: { wfTicketType: 'spec-like', wfTicketTitle: 'S', wfTicketParams: {} } }] });
		assert.strictEqual(edit.error, undefined, edit.text);
		const g = await invoke(new GetWorkflowTool(deps), { ticket_id: 'CIW-0002' });
		assert.strictEqual(g.error, undefined, g.text);
		const rows = g.data.ticket_templates as Json[];
		assert.deepStrictEqual(rows.map(r => [r.card, r.template, r.status, (r.missing_inputs as string[]).join(',')]), [['Make Spec', 'spec-like', 'missing_inputs', 'project_name']]);
		assert.ok(String(g.data.ticket_templates_hint).includes('{"workspace_id": "CIW", "module_id": "spec-like"}'), String(g.data.ticket_templates_hint));
		assert.ok(!g.text.includes('v-model-spec'));
		assert.strictEqual(saves, 0);
		deps = { ...deps, templates: { list: async () => { throw new Error('disk gone'); }, save: async () => { }, location: async () => { throw new Error('x'); } } };
		const broken = await invoke(new GetWorkflowTool(deps), { ticket_id: 'CIW-0002' });
		assert.strictEqual(broken.error, undefined);
		assert.match(String(broken.data.ticket_templates_error), /could not be read\. Original error: disk gone/);
	});

	test('CI-164: a template card reading {x.y} of an undefined x is not changed; the canvas is still saved', async () => {
		const bad = { id: 'bad', name: 'Bad', fields: [{ id: 'title', label: 'Title', type: 'text' }, { id: 'chk', label: 'Check Api', type: 'check', checkValue: '{api.status}' }] } as ICustomModule;
		let saves = 0;
		deps = { ...deps, templates: { list: async () => [bad], save: async () => { saves++; }, location: async () => { throw new Error('not reached'); } } };
		const r = await invoke(new EditWorkflowTool(deps), { ticket_id: 'CIW-0002', operations: [{ op: 'add_card', node: 'n1', type: 'create_tickets', title: 'Make', settings: { wfTicketType: 'bad', wfTicketTitle: 'B', wfTicketParams: {} } }] });
		assert.strictEqual(r.error, undefined, r.text);
		assert.strictEqual(saves, 0);
		assert.match(String((r.data.templates_not_updated as Json[])[0].reason), /^Template "Bad" was not changed: Card "Check Api" uses \{api\.status\}/);
		assert.ok((await readJson(flowchart('CIW-0002'))).nodes.find((n: Json) => n.id === 'n1').pipeline.length === 1);
	});

	test('CI-164: called by an AI Agent card without "Change templates", no template is changed; they are listed with the reason', async () => {
		const spec = { id: 'spec-like', name: 'Spec Like', fields: [{ id: 'title', label: 'Title', type: 'text' }, { id: 'ai_agent_1', label: 'Generate Spec', type: 'ai_agent', agentGoal: 'Spec for {project_name}.' }] } as ICustomModule;
		let saves = 0;
		deps = { ...deps, templates: { list: async () => [spec], save: async () => { saves++; }, location: async () => { throw new Error('not reached'); } } };
		const r = await invoke(new EditWorkflowTool(deps), { ticket_id: 'CIW-0002', _ai_may_change_templates: false, operations: [{ op: 'add_card', node: 'n1', type: 'create_tickets', title: 'Make', settings: { wfTicketType: 'spec-like', wfTicketTitle: 'S', wfTicketParams: {} } }] });
		assert.strictEqual(r.error, undefined, r.text);
		assert.strictEqual(saves, 0);
		assert.strictEqual(r.data.templates_updated, undefined);
		const reason = String((r.data.templates_not_updated as Json[])[0].reason);
		assert.match(reason, /^Template "Spec Like" needs Inputs for \{project_name\}, but this AI Agent card may not change templates, so it was not changed\./);
		assert.ok(String(r.data.tell_the_user).includes('this AI Agent card may not change templates'));
		assert.strictEqual((await readJson(flowchart('CIW-0002'))).nodes.find((n: Json) => n.id === 'n1').pipeline.length, 1, 'the canvas is saved');
	});
});
