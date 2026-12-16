/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { NOT_ALLOWED_FROM_WEB, planAnyAgentWebRequest } from '../../common/anyagentWebRequests.js';
import { fullTextForWeb, labelParts, linkPathData, normalizeWorkflowFlowchart, orthogonalWaypoints, stripLocalPaths, workflowForWeb, workflowNodeForWeb } from '../../common/anyagentWebWorkflow.js';

interface ITestNode { id: string; status?: string; failed_badge?: string; fill?: string; stroke?: string; capsules: Record<string, unknown>[]; open_tickets?: unknown; details: { components: { settings: { value: string }[] }[]; run: { error: string; output: string } } }
interface ITestEdge { id: string; status?: string; stroke: string; marker_end?: string }

const MASK = '[hidden]';
const mask = (t: string) => t.replace(/sk-[A-Za-z0-9]{8,}/g, MASK);

const FLOW = {
	nodes: [
		{ id: 'start', type: 'start', x: 40, y: 100, label: 'Start' },
		{ id: 'fetch', type: 'round-rect', x: 200, y: 92, width: 200, height: 80, label: 'Fetch data', description: '  Get the new rows with key sk-ABCDEFGH12345678\nthen count them  ', textAlign: 'left', color: '#38bdf8', pipeline: [{ id: 's1', type: 'run_ticket', ticketName: 'WF-0003', ticketType: 'task', parameters: 'a=1' }] },
		{ id: 'check', type: 'decision', x: 480, y: 72, label: 'OK?', description: '   ' },
		{ id: 'sub', type: 'round-rect', x: 700, y: 0, width: 220, height: 90, label: 'Call sub', pipeline: [{ id: 's2', type: 'component', component: { id: 'c1', type: 'sub_workflow', label: 'Clean up', subWorkflowId: 'WF-0004', subWorkflowName: 'Clean up' } }] },
		{ id: 'py', type: 'rect', position: { x: 700, y: 200 }, label: 'Python', pipeline: [{ id: 's3', type: 'call_function', functionName: 'PYTHON', expression: 'api_key = "sk-ABCDEFGH12345678"\nprint(1)' }] },
		{ id: 'end', type: 'circle', x: 1000, y: 120, label: 'End' }
	],
	connections: [
		{ id: 'l1', from: 'start', to: 'fetch' },
		{ id: 'l2', from: 'fetch', to: 'check' },
		{ id: 'l3', from: 'check', to: 'sub', label: '@ok == \'yes\'' },
		{ id: 'l4', source: 'check', target: 'py', style: 'dashed', label: 'else' },
		{ id: 'l5', from: 'sub', to: 'end', style: 'arrow-double', color: '#ffffff' },
		{ id: 'l6', from: 'py', to: 'nowhere' }
	]
};

suite('AnyAgent Web: the workflow canvas (ANYAG-0610 / UI-116)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('getWorkflow needs a workspace and a ticket, passes nothing else on and stays read only', () => {
		assert.deepStrictEqual(planAnyAgentWebRequest('getWorkflow', { workspace_id: 'WF-0000', ticket_id: ' WF-0001 ', nodes: [], save: true }), { kind: 'workflow', workspaceId: 'WF-0000', ticketId: 'WF-0001' });
		assert.strictEqual(planAnyAgentWebRequest('getWorkflow', { workspace_id: 'WF-0000' }).kind, 'error');
		assert.strictEqual(planAnyAgentWebRequest('getWorkflow', { ticket_id: 'WF-0001' }).kind, 'error');
		for (const m of ['saveWorkflow', 'runWorkflow', 'setWorkflow', 'getworkflow']) {
			assert.deepStrictEqual(planAnyAgentWebRequest(m, { workspace_id: 'WF-0000', ticket_id: 'WF-0001' }), { kind: 'error', error: NOT_ALLOWED_FROM_WEB }, m);
		}
	});

	test('the flowchart is read like the Workflow Editor loads it (defaults, shapes, links / connections / edges)', () => {
		const d = normalizeWorkflowFlowchart(FLOW);
		assert.deepStrictEqual(d.nodes.map(n => [n.id, n.type, n.x, n.y, n.width, n.height]), [
			['start', 'circle', 40, 100, 64, 64], ['fetch', 'round-rect', 200, 92, 200, 80], ['check', 'diamond', 480, 72, 120, 120],
			['sub', 'round-rect', 700, 0, 220, 90], ['py', 'rect', 700, 200, 180, 80], ['end', 'circle', 1000, 120, 64, 64]
		]);
		assert.deepStrictEqual(d.links.map(l => [l.id, l.from, l.to, l.style]), [['l1', 'start', 'fetch', 'arrow-single'], ['l2', 'fetch', 'check', 'arrow-single'], ['l3', 'check', 'sub', 'arrow-single'], ['l4', 'check', 'py', 'dashed'], ['l5', 'sub', 'end', 'arrow-double'], ['l6', 'py', 'nowhere', 'arrow-single']]);
		assert.strictEqual(d.routingMode, 'orthogonal');
		assert.deepStrictEqual(normalizeWorkflowFlowchart(null), { nodes: [], links: [], routingMode: 'orthogonal' });
	});

	test('connection lines use the canvas geometry (orthogonal with rounded corners, arrow offsets)', () => {
		assert.deepStrictEqual(orthogonalWaypoints(0, 0, 'right', 100, 50, 'left'), [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 50 }, { x: 100, y: 50 }]);
		assert.strictEqual(linkPathData(0, 0, 'right', 100, 5, 'left', 'orthogonal'), 'M 0 0 L 100 0');
		assert.strictEqual(linkPathData(0, 0, 'right', 100, 50, 'left', 'orthogonal'), 'M 0 0 L 45 0 Q 50 0 50 5 L 50 45 Q 50 50 55 50 L 100 50');
		const web = workflowForWeb(normalizeWorkflowFlowchart(FLOW), undefined, mask) as { edges: { id: string; d: string; marker_end?: string; marker_start?: string; dashed?: boolean; stroke: string }[] };
		assert.deepStrictEqual(web.edges.map(e => e.id), ['l1', 'l2', 'l3', 'l4', 'l5'], 'a link to a missing node is not drawn');
		// start (40..104, centre y 132) -> fetch (left 200, centre y 132): straight, ends 8px before the node for the arrow
		assert.strictEqual(web.edges[0].d, 'M 104 132 L 192 132');
		assert.strictEqual(web.edges[0].marker_end, 'arrow-0d9488');
		assert.strictEqual(web.edges[3].dashed, true);
		assert.strictEqual(web.edges[4].marker_start, 'arrow-ffffff');
		assert.strictEqual(web.edges[4].stroke, '#ffffff');
	});

	test('nodes carry the box, capsules, run state, read-only details and links to their tickets; secrets are masked', () => {
		const run = {
			runNumber: 3, status: 'failed',
			nodeStates: {
				start: { status: 'success' }, fetch: { status: 'success', output: { tickets: 1 } },
				check: { status: 'success' }, py: { status: 'failed', error: 'boom sk-ABCDEFGH12345678', failedStepIndex: 0 },
				sub: { status: 'running' }
			},
			linkStates: { l3: { status: 'passed' }, l4: { status: 'error' } }
		};
		const web = workflowForWeb(normalizeWorkflowFlowchart(FLOW), run, mask) as unknown as { nodes: ITestNode[]; edges: ITestEdge[]; run: Record<string, unknown> };
		const n = Object.fromEntries(web.nodes.map(x => [x.id, x]));
		assert.strictEqual(n.start.status, 'success');
		assert.strictEqual(n.sub.status, undefined, 'running only shows while the run is live');
		assert.strictEqual(n.py.status, 'failed');
		assert.strictEqual(n.py.failed_badge, '[X] Failed (Step #1) [View Log]');
		assert.strictEqual(n.fetch.fill, 'rgba(56, 189, 248, 0.12)');
		assert.strictEqual(n.check.stroke, '#0d9488');
		assert.deepStrictEqual(n.fetch.capsules[0], { kind: 'ticket', icon: 'checklist', text: 'WF-0003', param: 'a=1', color: '#a78bfa', bg: 'rgba(167, 139, 250, 0.18)', border: '1px solid #a78bfa44', ticket_type: 'task' });
		assert.strictEqual(n.sub.capsules[0].icon, 'anyagent-workflow', 'UI-130: the Call Sub-Workflow capsule uses the Workflow icon');
		assert.strictEqual(n.sub.capsules[0].text, 'clean_up = Clean up (Sub-Workflow)');
		assert.deepStrictEqual(n.sub.open_tickets, [{ ticket_id: 'WF-0004', label: 'Open sub-workflow WF-0004', kind: 'sub_workflow' }]);
		assert.deepStrictEqual(n.fetch.open_tickets, [{ ticket_id: 'WF-0003', label: 'Open ticket WF-0003', kind: 'ticket' }]);
		const all = JSON.stringify(web);
		assert.ok(!all.includes('sk-ABCDEFGH12345678'), 'no secret anywhere');
		assert.ok(n.py.details.components[0].settings.some(s => s.value.includes(MASK)));
		assert.ok(n.py.details.run.error.includes(MASK));
		assert.strictEqual(n.fetch.details.run.output, '{\n "tickets": 1\n}');
		assert.strictEqual(web.edges.find(e => e.id === 'l3')!.status, 'passed');
		assert.strictEqual(web.edges.find(e => e.id === 'l3')!.marker_end, 'arrow-0d9488');
		assert.strictEqual(web.edges.find(e => e.id === 'l4')!.stroke, '#ef4444');
		assert.deepStrictEqual(web.run, { run_number: 3, status: 'failed', live: false });
	});

	test('a node\'s description is shown under the title like the desktop canvas (trimmed, masked, node text alignment) (CI-144)', () => {
		const d = normalizeWorkflowFlowchart(FLOW);
		assert.strictEqual(d.nodes.find(x => x.id === 'fetch')!.description, 'Get the new rows with key sk-ABCDEFGH12345678\nthen count them');
		assert.strictEqual(d.nodes.find(x => x.id === 'check')!.description, undefined, 'blank descriptions are dropped');
		const web = workflowForWeb(d, undefined, mask) as unknown as { nodes: (ITestNode & { description?: string; description_align?: string })[] };
		const n = Object.fromEntries(web.nodes.map(x => [x.id, x]));
		assert.strictEqual(n.fetch.description, `Get the new rows with key ${MASK}\nthen count them`);
		assert.strictEqual(n.fetch.description_align, 'left');
		assert.deepStrictEqual(Object.keys(n.check).filter(k => k.startsWith('description')), [], 'no description keys for a blank one');
		assert.deepStrictEqual(Object.keys(n.start).filter(k => k.startsWith('description')), []);
	});

	test('condition labels get variable chips; local paths never leave the computer', () => {
		assert.deepStrictEqual(labelParts('@ok == \'yes\'', new Set(['ok'])), [{ var: 'ok' }, { text: ' == \'yes\'' }]);
		assert.deepStrictEqual(labelParts('@nope > 1', new Set()), [{ var: 'nope', undefined: true }, { text: ' > 1' }]);
		assert.strictEqual(stripLocalPaths('saved to /tmp/ws/WF-0001/out.txt and /Users/me/x.txt', ['/tmp/ws']), 'saved to ./WF-0001/out.txt and <local path>');
		assert.strictEqual(stripLocalPaths('file:///Users/me/a b', []), '<local path> b');
	});

	test('capsules carry the same run states as the desktop canvas, by pipeline index (UI-126)', () => {
		const py = (id: string, v: string) => ({ id, type: 'call_function', functionName: 'PYTHON', expression: `${v} = 1`, targetVariable: v });
		const flow = { nodes: [{ id: 'b', type: 'round-rect', x: 0, y: 0, width: 300, height: 120, label: 'Build', pipeline: [py('p0', 'a'), py('p1', 'b'), py('p2', 'c')] }], links: [] };
		const capsOf = (run: Parameters<typeof workflowForWeb>[1]) => (workflowForWeb(normalizeWorkflowFlowchart(flow), run, mask) as unknown as { nodes: ITestNode[] }).nodes[0].capsules;
		const mid = capsOf({ status: 'running', nodeStates: { b: { status: 'running', stepStates: { 0: { status: 'success', stepId: 'p0' }, 1: { status: 'running', stepId: 'p1' } } } } });
		assert.deepStrictEqual(mid.map(c => c.run_state), ['done', 'running', 'not_run']);
		assert.deepStrictEqual(mid.map(c => c.run_icon), ['check', 'loading', undefined]);
		assert.strictEqual(mid[1].run_title, 'Step 2: Running now.');
		const failed = capsOf({ status: 'failed', nodeStates: { b: { status: 'failed', failedStepIndex: 1, stepStates: { 0: { status: 'success', stepId: 'p0' }, 1: { status: 'failed', stepId: 'p1', error: 'boom sk-ABCDEFGH12345678' } } } } });
		assert.deepStrictEqual(failed.map(c => c.run_state), ['done', 'failed', 'not_run']);
		assert.deepStrictEqual(failed.map(c => !!c.failed), [false, true, false], 'the failed step itself is red, not the one after it');
		assert.strictEqual(failed[1].run_title, `Step 2: Failed: this step stopped the node.\n\nError:\nboom ${MASK}`);
		const stopped = capsOf({ status: 'stopped', nodeStates: { b: { status: 'pending', stepStates: { 0: { status: 'skipped', stepId: 'p0', skipReason: 'disabled' }, 1: { status: 'ignored', stepId: 'p1', error: 'x' }, 2: { status: 'stopped', stepId: 'p2' } } } } });
		assert.deepStrictEqual(stopped.map(c => c.run_state), ['skipped', 'ignored', 'stopped']);
		assert.deepStrictEqual(capsOf(undefined).map(c => c.run_state), [undefined, undefined, undefined]);
	});

	// ---------------- UI-159 (ANYAG-0785): one node, complete, for the web's node panel ----------------

	interface INodeAnswer {
		node_id: string; label: string; kind_label: string; run_number?: number;
		run?: { status: string; error?: string; error_sentence?: string; original_error?: string; output?: string; failed_step?: string; duration_ms?: number };
		cards: { id: string; step: number; title: string; type?: string; variable?: string; state: string; status_label: string; meta?: string; value?: string; value_is_json?: boolean; error_sentence?: string; original_error?: string; log?: string; empty_hint: string; settings: { name: string; value: string }[] }[];
		log_lines: { time?: number; level: string; message: string }[]; log_lines_left_out?: number;
	}
	const LONG_ERROR = `Traceback (most recent call last):\n${'  File "step.py", line 12, in run\n    raise ValueError("bad row")\n'.repeat(60)}ValueError: bad row with key sk-ABCDEFGH12345678 END-OF-ERROR`;
	const nodeFlow = {
		nodes: [{
			id: 'deliver', type: 'round-rect', x: 0, y: 0, width: 260, height: 110, label: 'Deliver', pipeline: [
				{ id: 'p1', type: 'component', component: { id: 'c1', type: 'check', label: 'Check Answer', outputVariableName: 'v_check', lastExecutionStatus: 'success', lastExecutionOutput: true, lastExecutionDurationMs: 909, lastExecutedAt: '6:03:45 PM', lastExecutionLog: 'checked: ok' } },
				{ id: 'p2', type: 'component', component: { id: 'c2', type: 'ssh', label: 'Remote Host', sshHost: '127.0.0.1', lastExecutionStatus: 'failed', lastExecutionLog: `[Execution Error]: ${LONG_ERROR}` } },
				{ id: 'p3', type: 'component', component: { id: 'c3', type: 'http_request', label: 'Notify', outputVariableName: 'v_notify' } }
			]
		}], links: []
	};
	const nodeRun = {
		runNumber: 7, status: 'failed', startedAt: 1000,
		nodeStates: { deliver: { status: 'failed', startedAt: 1000, completedAt: 4000, durationMs: 3000, error: LONG_ERROR, failedStepIndex: 1, stepStates: { 0: { status: 'success' as const, stepId: 'p1' }, 1: { status: 'failed' as const, stepId: 'p2', error: LONG_ERROR } } } },
		logs: [
			{ timestamp: 1000, level: 'info', nodeId: 'deliver', message: 'Node started' },
			{ timestamp: 1500, level: 'info', nodeId: 'other', message: 'not this node' },
			{ timestamp: 4000, level: 'error', nodeId: 'deliver', message: `Step 2 failed: ${LONG_ERROR}` }
		]
	};

	test('getWorkflowNode needs a workspace, a ticket and a node; passes nothing else on', () => {
		assert.deepStrictEqual(planAnyAgentWebRequest('getWorkflowNode', { workspace_id: 'WF-0000', ticket_id: 'WF-0001', node_id: ' deliver ', save: true }), { kind: 'workflowNode', workspaceId: 'WF-0000', ticketId: 'WF-0001', nodeId: 'deliver' });
		assert.strictEqual(planAnyAgentWebRequest('getWorkflowNode', { workspace_id: 'WF-0000', ticket_id: 'WF-0001' }).kind, 'error');
		assert.strictEqual(planAnyAgentWebRequest('getWorkflowNode', { workspace_id: 'WF-0000', node_id: 'x' }).kind, 'error');
		assert.strictEqual(planAnyAgentWebRequest('saveWorkflowNode', { workspace_id: 'WF-0000', ticket_id: 'WF-0001', node_id: 'x' }).kind, 'error');
	});

	test('one node: the whole error (masked), a plain sentence, the run, each card\'s last output and the node\'s log lines', () => {
		const n = workflowNodeForWeb(normalizeWorkflowFlowchart(nodeFlow), nodeRun, 'deliver', mask) as unknown as INodeAnswer;
		const maskedError = LONG_ERROR.replace('sk-ABCDEFGH12345678', MASK);
		assert.ok(LONG_ERROR.length > 3000);
		assert.strictEqual(n.label, 'Deliver');
		assert.strictEqual(n.run_number, 7);
		assert.strictEqual(n.run?.status, 'failed');
		assert.strictEqual(n.run?.error, maskedError, 'the error is whole (getWorkflow cuts it at 2000), secrets masked');
		assert.ok(n.run?.error?.endsWith('END-OF-ERROR'));
		assert.strictEqual(n.run?.error_sentence, 'This node failed when it last ran.');
		assert.strictEqual(n.run?.original_error, maskedError);
		assert.strictEqual(n.run?.failed_step, 'Step #2');
		assert.deepStrictEqual(n.cards.map(c => [c.title, c.type, c.variable, c.state, c.status_label]), [
			['Check Answer', 'check', 'v_check', 'succeeded', 'Succeeded'],
			['Remote Host', 'ssh', 'remote_host', 'failed', 'Failed'],
			['Notify', 'http_request', 'v_notify', 'none', 'Not run yet']
		]);
		assert.strictEqual(n.cards[0].value, 'true');
		assert.strictEqual(n.cards[0].value_is_json, true);
		assert.strictEqual(n.cards[0].meta, 'Ran 6:03:45 PM · 909 ms');
		assert.strictEqual(n.cards[0].log, 'checked: ok');
		assert.strictEqual(n.cards[1].error_sentence, 'This component failed when it last ran.');
		assert.strictEqual(n.cards[1].original_error, maskedError);
		assert.strictEqual(n.cards[1].log, `[Execution Error]: ${maskedError}`);
		assert.strictEqual(n.cards[2].value, undefined);
		assert.match(n.cards[2].empty_hint, /Not run yet/);
		assert.ok(n.cards.every(c => c.settings.every(s => !/^lastExecution|^lastExecutedAt$/.test(s.name))), 'the last run is the Output area, not a setting');
		assert.deepStrictEqual(n.log_lines.map(l => [l.time, l.level, l.message.slice(0, 13)]), [[1000, 'info', 'Node started'], [4000, 'error', 'Step 2 failed']]);
		assert.ok(n.log_lines[1].message.endsWith('END-OF-ERROR') && !n.log_lines[1].message.includes('sk-ABCDEFGH'));
		assert.strictEqual(workflowNodeForWeb(normalizeWorkflowFlowchart(nodeFlow), nodeRun, 'nope', mask), undefined);
	});

	test('a card without its own last-run values takes the step\'s run state; no run: nothing about a run', () => {
		const flow = { nodes: [{ id: 'b', type: 'round-rect', x: 0, y: 0, width: 300, height: 120, label: 'Build', pipeline: [{ id: 'p0', type: 'component', component: { id: 'c0', type: 'shell', label: 'Build It' } }] }], links: [] };
		const n = workflowNodeForWeb(normalizeWorkflowFlowchart(flow), { status: 'failed', nodeStates: { b: { status: 'failed', stepStates: { 0: { status: 'failed', stepId: 'p0', error: 'exit 2' } } } } }, 'b', mask) as unknown as INodeAnswer;
		assert.deepStrictEqual([n.cards[0].state, n.cards[0].original_error], ['failed', 'exit 2']);
		const idle = workflowNodeForWeb(normalizeWorkflowFlowchart(flow), undefined, 'b', mask) as unknown as INodeAnswer;
		assert.strictEqual(idle.run, undefined);
		assert.deepStrictEqual(idle.log_lines, []);
		assert.strictEqual(idle.cards[0].state, 'none');
	});

	test('only a text far longer than any real one is cut, and it says so', () => {
		assert.strictEqual(fullTextForWeb('abc', 5), 'abc');
		assert.strictEqual(fullTextForWeb('abcdefgh', 5), 'abcde\n\n[Cut here: 3 more characters are on the computer.]');
	});
});

