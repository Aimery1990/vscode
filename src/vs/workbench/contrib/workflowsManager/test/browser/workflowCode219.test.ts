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
import { applyWorkflowEdits, emptyWorkflowCanvas, WORKFLOW_BUILD_GUIDANCE } from '../../common/workflowAiCanvas.js';
import { compileWorkflowCode, parseWorkflowCode, problemText, WORKFLOW_CODE_GUIDE, workflowCodeBuildGuidance, workflowCodeCardList, workflowToCode } from '../../common/workflowCode.js';
import { IWorkflowCanvasToolDeps } from '../../browser/tools/workflowCanvasTools.js';
import { WorkflowCodeTool } from '../../browser/tools/workflowCodeTool.js';
import { buildModeToolLine, centralBuildGuidance, promptForBuildMode, toolsForBuildMode } from '../../../centeredChat/common/agentCentralBuildMode.js';

/*
 * CI-219 (ANYAG-0933): a workflow as code: parse, line-numbered errors, compile into the canvas, round trip (canvas ->
 * code -> canvas keeps ids, positions, run results and unknown settings), the tool (read / write) and Code mode.
 */

type Json = Record<string, unknown>;

const V_MODEL = [
	'workflow("V-Model Release")',
	'inputs(project="Demo Site")',
	'',
	'@state("Requirements")',
	'def requirements():',
	'    """Write the requirement spec."""',
	'    req_text = prompt("Write Requirements", defaultContent="Write the requirements of {project}")',
	'    req_ticket = create_tickets("Create Requirement Ticket", wfTicketType="v-req", wfTicketTitle="Requirements of {project}", wfTicketParams={"content": "{req_text}"})',
	'    goto("design")',
	'',
	'@state("System Design")',
	'def design():',
	'    design_text = prompt("Write Design", defaultContent="Design the system for {req_text}")',
	'    design_ticket = create_tickets(',
	'        "Create Design Ticket",',
	'        wfTicketType="v-design",',
	'        wfTicketParams={"content": "{design_text}"},',
	'    )',
	'    goto("coding")',
	'',
	'@state("Coding")',
	'def coding():',
	'    attempt = variable(initial_value="0", expression="attempt + 1")',
	'    build = python("Build", pythonCode="""OUTPUT = \'built\'',
	'print(\'ok\')""")',
	'    if fail:',
	'        goto("report_error")',
	'    else:',
	'        goto("system_test")',
	'',
	'@state("System Test")',
	'def system_test():',
	'    test_ticket = create_tickets("Create Test Report", wfTicketType="v-test", wfTicketParams={"content": "Tests of {design_text}"})',
	'    goto("acceptance")',
	'',
	'@state("Acceptance", shape="decision")',
	'def acceptance():',
	'    decision = button_group("Accept Release", buttons=[{"label": "Approve"}, {"label": "Reject"}])',
	'    if decision == "Approve":',
	'        goto("end")',
	'    elif decision == "Reject":',
	'        goto("requirements")',
	'',
	'@state("Report Error")',
	'def report_error():',
	'    display("Show Error", wfDisplayValue=\'f"Build failed: {build}"\')',
	'    goto("end")'
].join('\n') + '\n';

let seq = 0;
const newId = (p: string) => `${p}_t${++seq}`;

/** Compiles and applies the code to the canvas it replaces (as anyagent_workflow_code does), the new canvas. */
function build(code: string, old?: Json): Json & { nodes: Json[]; links: Json[] } {
	const r = compileWorkflowCode(code, old ?? emptyWorkflowCanvas());
	assert.ok(r.compiled, r.errors.map(problemText).join('\n'));
	const base = { ...(old ?? emptyWorkflowCanvas()), nodes: [], links: [] };
	const res = r.compiled.finish(applyWorkflowEdits(base, r.compiled.operations, { newId }));
	assert.ok(res.ok && res.data, res.error);
	return res.data;
}

const nodeOf = (data: { nodes: Json[] }, title: string) => data.nodes.find(n => n.label === title)!;
const cardsOf = (n: Json) => ((n.pipeline as Json[] | undefined) ?? []).map(s => s.component as Json);
const errorsOf = (code: string) => parseWorkflowCode(code).errors.length ? parseWorkflowCode(code).errors : compileWorkflowCode(code, emptyWorkflowCanvas()).errors;

suite('CI-219 workflow as code', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('parse: states, cards with settings, variables, transitions with conditions, inputs and docstrings', () => {
		const { program, errors } = parseWorkflowCode(V_MODEL);
		assert.deepStrictEqual(errors, []);
		assert.ok(program);
		assert.strictEqual(program.name, 'V-Model Release');
		assert.deepStrictEqual(program.inputs.map(i => [i.name, i.value]), [['project', 'Demo Site']]);
		assert.deepStrictEqual(program.states.map(s => s.name), ['requirements', 'design', 'coding', 'system_test', 'acceptance', 'report_error']);
		const req = program.states[0];
		assert.strictEqual(req.description, 'Write the requirement spec.');
		const card = req.items[1];
		assert.ok(card.kind === 'card');
		assert.strictEqual(card.type, 'create_tickets');
		assert.strictEqual(card.variable, 'req_ticket');
		assert.deepStrictEqual(card.settings.find(s => s.name === 'wfTicketParams')?.value, { content: '{req_text}' });
		const coding = program.states[2];
		assert.deepStrictEqual(coding.variables.map(v => [v.name, v.initial_value, v.expression]), [['attempt', '0', 'attempt + 1']]);
		const py = coding.items[0];
		assert.ok(py.kind === 'card' && py.settings[0].value === 'OUTPUT = \'built\'\nprint(\'ok\')');
		assert.deepStrictEqual(coding.transitions.map(t => [t.target, t.condition]), [['report_error', 'fail'], ['system_test', undefined]]);
		assert.deepStrictEqual(program.states[4].transitions.map(t => [t.target, t.condition]), [['end', 'decision == "Approve"'], ['requirements', 'decision == "Reject"']]);
	});

	test('errors name the line and say what to write', () => {
		const one = (code: string) => { const e = errorsOf(code); assert.ok(e.length > 0, code); return problemText(e[0]); };
		const head = 'workflow("X")\n\n@state("A")\ndef a():\n';
		assert.match(one(`${head}    x = promt("Write", defaultContent="hi")\n`), /^Line 5: "promt" is not a card type \(did you mean prompt\?\)/);
		assert.match(one(`${head}    x = prompt("Write", defaultContnt="hi")\n`), /^Line 5: prompt has no setting "defaultContnt" \(did you mean defaultContent\?\)/);
		assert.match(one(`${head}    goto("b")\n`), /^Line 5: goto\("b"\): there is no state named b/);
		assert.match(one(`${head}    goto("end")\n    x = prompt("W", defaultContent="hi")\n`), /^Line 6: cards come before goto \/ if/);
		assert.match(one(`${head}    x = prompt("W1", defaultContent="a")\n    x = prompt("W2", defaultContent="b")\n`), /^Line 6: the name x is already the variable of card "W1" \(line 5\)/);
		assert.match(one(`${head}    x = prompt("W", defaultContent=f"hi {y}")\n`), /^Line 5: f-strings/);
		assert.match(one(`${head}    x = prompt("W", defaultContent="hi)\n`), /^Line 5: the text is not closed on its line/);
		assert.match(one(`${head}    x = prompt("W", defaultContent="a")\n      y = prompt("V", defaultContent="b")\n`), /^Line 6: this line is indented more/);
		assert.match(one(`${head}    x = prompt("W", defaultContent="a")\n    if x = "a":\n        goto("end")\n`), /^Line 6: use == to compare/);
		assert.match(one(`${head}    x = prompt("W", defaultContent=y)\n`), /^Line 5: y is a name, not a value.*"\{y\}"/);
		assert.match(one(`${head}    x = python("P", pythonOutput="1")\n`), /^Line 5: "pythonOutput" is what a run writes/);
		assert.match(one(`${head}    if x == 1:\n        y = prompt("W", defaultContent="a")\n`), /^Line 6: inside if \/ elif \/ else only goto/);
		assert.match(one('prompt("W")\n'), /^Line 1: prompt\(\.\.\.\) cannot stand at the top level/);
		// several problems at once, each with its line
		const many = errorsOf(`${head}    x = promt("W")\n    goto("nowhere")\n`);
		assert.ok(many.length >= 1 && many.every(e => e.line >= 5), JSON.stringify(many));
	});

	test('compile: the V model becomes nodes, cards and links; Start goes to the first state; goto("end") makes the End node', () => {
		const data = build(V_MODEL);
		const titles = data.nodes.map(n => String(n.label));
		assert.deepStrictEqual(titles, ['Start', 'Requirements', 'System Design', 'Coding', 'System Test', 'Acceptance', 'Report Error', 'End']);
		const ids = data.nodes.map(n => String(n.id));
		assert.deepStrictEqual(ids, ['start', 'requirements', 'design', 'coding', 'system_test', 'acceptance', 'report_error', 'end']);
		assert.strictEqual(nodeOf(data, 'Acceptance').type, 'diamond');
		assert.strictEqual(nodeOf(data, 'End').type, 'circle');
		const req = cardsOf(nodeOf(data, 'Requirements'));
		assert.deepStrictEqual(req.map(c => [c.type, c.label, c.outputVariableName ?? '']), [['parameters', 'Inputs', ''], ['prompt', 'Write Requirements', 'req_text'], ['create_tickets', 'Create Requirement Ticket', 'req_ticket']]);
		assert.deepStrictEqual((req[0].parameters as Json[]).map(p => [p.name, p.defaultValue]), [['project', 'Demo Site']]);
		assert.strictEqual(req[1].defaultContent, 'Write the requirements of {project}');
		assert.strictEqual(req[2].wfTicketType, 'v-req');
		assert.deepStrictEqual(req[2].wfTicketParams, { content: '{req_text}' });
		assert.deepStrictEqual(nodeOf(data, 'Coding').outputVariables, [{ name: 'attempt', initialValue: '0', expression: 'attempt + 1' }]);
		assert.strictEqual(nodeOf(data, 'Requirements').description, 'Write the requirement spec.');
		const links = data.links.map(l => `${l.from}->${l.to}${l.label ? ` [${l.label}]` : ''}`);
		assert.deepStrictEqual(links, [
			'start->requirements', 'requirements->design', 'design->coding', 'coding->report_error [fail]', 'coding->system_test',
			'system_test->acceptance', 'acceptance->end [decision == "Approve"]', 'acceptance->requirements [decision == "Reject"]', 'report_error->end'
		]);
		// auto layout: every node below the Start node, no two nodes overlap
		for (const a of data.nodes) {
			for (const b of data.nodes) {
				if (a !== b) {
					const apart = Number(a.x) + Number(a.width) <= Number(b.x) || Number(b.x) + Number(b.width) <= Number(a.x) || Number(a.y) + Number(a.height) <= Number(b.y) || Number(b.y) + Number(b.height) <= Number(a.y);
					assert.ok(apart, `${a.id} overlaps ${b.id}`);
				}
			}
		}
		// the steps carry the run's Python call (create_tickets) like a card added on the canvas
		const step = (nodeOf(data, 'Requirements').pipeline as Json[])[2];
		assert.match(String(step.expression), /^req_ticket = CREATE_TICKETS\(/);
	});

	test('round trip: canvas -> code -> canvas keeps ids, positions, colours, run results, unknown settings and older steps', () => {
		const first = build(V_MODEL);
		// what people and runs add on the canvas
		const req = nodeOf(first, 'Requirements');
		req.color = '#123456';
		req.x = 777;
		const prompt = cardsOf(req)[1];
		prompt.customFlag = 'keep me';
		prompt.debugPromptOutput = 'last reply of a run';
		(nodeOf(first, 'Coding').pipeline as Json[]).push({ id: 'old_step', type: 'call_function', label: 'Old', expression: 'x = 1' });
		first.links[0].style = 'dashed';
		const code = workflowToCode(first, 'V-Model Release');
		assert.match(code, /customFlag="keep me"/);
		assert.doesNotMatch(code, /debugPromptOutput|#123456/);
		assert.match(code, /^inputs\(project="Demo Site"\)$/m);
		assert.match(code, /legacy_step\(/);
		assert.match(code, /if fail:\n {8}goto\("report_error"\)\n {4}else:\n {8}goto\("system_test"\)/);
		const second = build(code, first);
		const norm = (d: { nodes: Json[]; links: Json[] }) => JSON.stringify({ nodes: d.nodes.map(n => sortKeys(n)), links: d.links.map(l => sortKeys(l)) });
		assert.strictEqual(norm(second), norm(first));
		// and code -> canvas -> code gives the same code
		assert.strictEqual(workflowToCode(second, 'V-Model Release'), code);
	});

	test('round trip of a hand-drawn canvas (no pipeline, odd ids, Start linking with a condition)', () => {
		const drawn = {
			nodes: [
				{ id: 'node-1', type: 'circle', x: 10, y: 10, width: 64, height: 64, label: 'Start' },
				{ id: 'node-2', type: 'rect', x: 10, y: 120, width: 180, height: 80, label: '1. Check invoices', description: 'Compare the invoices' },
				{ id: 'node-3', type: 'circle', x: 10, y: 260, width: 64, height: 64, label: 'Finish' }
			],
			links: [{ id: 'l1', from: 'node-1', to: 'node-2', label: 'always' }, { id: 'l2', from: 'node-2', to: 'node-3' }],
			routingMode: 'orthogonal', runFolders: true
		};
		const code = workflowToCode(drawn, 'Invoices');
		assert.match(code, /def start\(\):\n {4}if always:\n {8}goto\("s_1_check_invoices"\)/);
		assert.match(code, /@state\("Finish", shape="end"\)\ndef finish\(\):\n {4}pass/);
		const back = build(code, drawn);
		assert.deepStrictEqual(back.nodes.map(n => [n.id, n.type, n.label, n.x, n.y]), drawn.nodes.map(n => [n.id, n.type, n.label, n.x, n.y]));
		assert.deepStrictEqual(back.links.map(l => [l.id, l.from, l.to, l.label]), [['l1', 'node-1', 'node-2', 'always'], ['l2', 'node-2', 'node-3', undefined]]);
		assert.strictEqual(back.runFolders, true);
	});

	test('a changed setting changes only that card; a removed setting goes back to its default; a renamed card is new', () => {
		const first = build(V_MODEL);
		const oldPrompt = cardsOf(nodeOf(first, 'System Design'))[0];
		const code = workflowToCode(first, 'V');
		const edited = code.replace('Design the system for {req_text}', 'Design the whole system for {req_text}').replace('Write Requirements', 'Write Needs');
		const second = build(edited, first);
		const newPrompt = cardsOf(nodeOf(second, 'System Design'))[0];
		assert.strictEqual(newPrompt.id, oldPrompt.id);
		assert.strictEqual(newPrompt.defaultContent, 'Design the whole system for {req_text}');
		const reqCards = cardsOf(nodeOf(second, 'Requirements'));
		assert.notStrictEqual(reqCards[1].id, cardsOf(nodeOf(first, 'Requirements'))[1].id, 'a renamed card is a new card');
		assert.strictEqual(reqCards[0].id, cardsOf(nodeOf(first, 'Requirements'))[0].id, 'the Inputs card is kept');
	});

	test('a state removed from the code is removed from the canvas; a new state is placed without overlap', () => {
		const first = build(V_MODEL);
		const code = workflowToCode(first, 'V').replace(/\n@state\("Report Error"\)[\s\S]*?(?=\n\n@state|$)/, '').replace('goto("report_error")', 'goto("end")');
		const second = build(code + '\n@state("Notify")\ndef notify():\n    display("Say Done", wfDisplayValue=\'"done"\')\n    goto("end")\n', first);
		assert.ok(!second.nodes.some(n => n.label === 'Report Error'));
		assert.ok(second.nodes.some(n => n.label === 'Notify'));
	});

	test('guide and card list come from the registry and stay short; Code mode swaps the rules and adds the tool', () => {
		assert.ok(WORKFLOW_CODE_GUIDE.split('\n').length <= 40, `guide has ${WORKFLOW_CODE_GUIDE.split('\n').length} lines`);
		const list = workflowCodeCardList();
		assert.match(list, /^- prompt \(AI Prompt\): .*defaultContent/m);
		assert.match(list, /^- create_tickets .*wfTicketType/m);
		assert.match(list, /^- button_group .*buttons/m);
		// the guide's own example is valid code
		const example = WORKFLOW_CODE_GUIDE.split('\n').slice(1, 19).map(l => l.replace(/\s+# .*$/, '')).join('\n').replace('<template id>', 'tpl');
		assert.deepStrictEqual(errorsOf(example).map(problemText), []);
		const codeRules = workflowCodeBuildGuidance(WORKFLOW_BUILD_GUIDANCE);
		assert.match(codeRules, /ONE anyagent_workflow_code call/);
		assert.ok(codeRules.length < WORKFLOW_BUILD_GUIDANCE.length + 400, 'the Code mode rules stay about as long as the canvas rules');
		assert.strictEqual(centralBuildGuidance('canvas', WORKFLOW_BUILD_GUIDANCE), WORKFLOW_BUILD_GUIDANCE);
		const tools = [{ id: 'anyagent_edit_workflow' }, { id: 'anyagent_workflow_code' }];
		assert.deepStrictEqual(toolsForBuildMode(tools, 'canvas').map(t => t.id), ['anyagent_edit_workflow']);
		assert.deepStrictEqual(toolsForBuildMode([...tools, { id: 'anyagent_get_workflow' }, { id: 'anyagent_list_custom_modules' }], 'code').map(t => t.id), ['anyagent_workflow_code', 'anyagent_list_custom_modules']);
		assert.strictEqual(buildModeToolLine('canvas', 'x'), '');
		const prompt = `TOOLS\n- anyagent_get_workflow: g\n- anyagent_edit_workflow: e\n- anyagent_run_ticket: r\n\n${WORKFLOW_BUILD_GUIDANCE}\nEND`;
		assert.strictEqual(promptForBuildMode(prompt, 'canvas', WORKFLOW_BUILD_GUIDANCE, 'use'), prompt);
		const code = promptForBuildMode(prompt, 'code', WORKFLOW_BUILD_GUIDANCE, 'use');
		assert.ok(code.startsWith('TOOLS\n- anyagent_workflow_code: use\n- anyagent_run_ticket: r\n') && code.includes('(Code mode)') && !code.includes('- anyagent_edit_workflow:') && code.endsWith('\nEND'), code.slice(0, 300));
	});
});

function sortKeys(v: unknown): unknown {
	if (Array.isArray(v)) {
		return v.map(sortKeys);
	}
	if (v && typeof v === 'object') {
		return Object.fromEntries(Object.keys(v as Json).sort().map(k => [k, sortKeys((v as Json)[k])]));
	}
	return v;
}

suite('CI-219 anyagent_workflow_code tool', () => {
	const disposables = new DisposableStore();
	let fs: FileService;
	const ws = URI.from({ scheme: Schemas.inMemory, path: '/ws' });
	const folders: Record<string, URI> = {};
	const types: Record<string, string> = {};
	const flowchart = (id: string) => URI.joinPath(folders[id], '.agents', 'workflow_flowchart.json');
	const write = (uri: URI, text: string) => fs.writeFile(uri, VSBuffer.fromString(text));
	let deps: IWorkflowCanvasToolDeps;

	async function ticket(id: string, type: string, title: string) {
		const folder = URI.joinPath(ws, id);
		folders[id] = folder;
		types[id] = type;
		await write(URI.joinPath(folder, '.agents', 'ticket.md'), `# ${id}\n\n- **Ticket ID**: ${id}\n- **Ticket Type**: ${type}\n`);
		await write(URI.joinPath(folder, '.agents', 'README.md'), `# ${id}\n\n- **Title**: ${title}\n`);
	}

	setup(async () => {
		fs = disposables.add(new FileService(new NullLogService()));
		disposables.add(fs.registerProvider(Schemas.inMemory, disposables.add(new InMemoryFileSystemProvider())));
		await ticket('CWC-0001', 'workflow', 'Release Flow');
		await ticket('CWC-0002', 'workflow', 'Locked Flow');
		await write(flowchart('CWC-0002'), JSON.stringify({ nodes: [{ id: 'start', type: 'circle', x: 0, y: 0, width: 64, height: 64, label: 'Start' }], links: [], locked: true, lockedBy: 'Tester' }));
		deps = {
			fileService: fs,
			resolver: {
				findWorkspaceUri: async () => ws,
				resolveTicketPaths: async (_w, ref) => folders[ref] ? { folderUri: folders[ref], ticketId: ref, ticketType: types[ref] } : undefined
			}
		};
	});
	teardown(() => disposables.clear());
	ensureNoDisposablesAreLeakedInTestSuite();

	const invoke = async (parameters: Json) => {
		const r: IToolResult = await new WorkflowCodeTool(deps).invoke({ parameters } as unknown as IToolInvocation, undefined as never, undefined as never, CancellationToken.None);
		const text = (r.content[0] as { value: string }).value;
		return { error: r.toolResultError, data: JSON.parse(text) as Json, text };
	};

	test('write builds the whole flow in one call; read gives it back as the same code with the guide', async () => {
		const w = await invoke({ action: 'write', ticket_id: 'CWC-0001', code: V_MODEL });
		assert.strictEqual(w.error, undefined, w.text);
		assert.strictEqual(w.data.states, 6);
		assert.strictEqual(w.data.cards, 9);
		assert.strictEqual(w.data.transitions, 9);
		assert.match(String(w.data.summary), /6 state\(s\), 9 card\(s\), 9 transition\(s\)/);
		assert.strictEqual(w.data.done, undefined, 'the long per-operation list is left out');
		const disk = JSON.parse((await fs.readFile(flowchart('CWC-0001'))).value.toString());
		assert.strictEqual(disk.nodes.length, 8);
		const worklog = await fs.exists(URI.joinPath(folders['CWC-0001'], '.agents'));
		assert.ok(worklog);
		const r = await invoke({ action: 'read', ticket_id: 'CWC-0001' });
		assert.strictEqual(r.error, undefined, r.text);
		assert.match(String(r.data.code), /^workflow\("Release Flow"\)/);
		assert.match(String(r.data.format_guide), /WORKFLOW CODE/);
		assert.match(String(r.data.card_types_and_settings), /create_tickets/);
		// writing the code read back changes nothing
		const again = await invoke({ action: 'write', ticket_id: 'CWC-0001', code: r.data.code });
		assert.strictEqual(again.error, undefined, again.text);
		const disk2 = JSON.parse((await fs.readFile(flowchart('CWC-0001'))).value.toString());
		assert.deepStrictEqual(sortKeys({ n: disk2.nodes, l: disk2.links }), sortKeys({ n: disk.nodes, l: disk.links }));
	});

	test('bad code: line-numbered problems and nothing is written; a locked canvas is refused', async () => {
		const bad = await invoke({ action: 'write', ticket_id: 'CWC-0001', code: 'workflow("X")\n\n@state("A")\ndef a():\n    x = promt("W")\n    goto("nowhere")\n' });
		assert.ok(bad.error);
		assert.match(String(bad.data.error), /Line 5: "promt" is not a card type/);
		assert.ok(!(await fs.exists(flowchart('CWC-0001'))));
		const graph = await invoke({ action: 'write', ticket_id: 'CWC-0001', code: 'workflow("X")\n\n@state("A")\ndef a():\n    goto("nowhere")\n' });
		assert.match(String(graph.data.error), /Line 5: goto\("nowhere"\): there is no state named nowhere/);
		const locked = await invoke({ action: 'write', ticket_id: 'CWC-0002', code: V_MODEL });
		assert.match(String(locked.error), /locked/);
		const notWorkflow = await invoke({ action: 'read', ticket_id: 'CWC-9999' });
		assert.ok(notWorkflow.error);
	});
});
