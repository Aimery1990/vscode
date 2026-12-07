/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IToolInvocation, IToolResult } from '../../../chat/common/tools/languageModelToolsService.js';
import { IWorkflowExecutionRun } from '../../common/workflowExecutionModel.js';
import { IWorkflowExecutionService } from '../../common/workflowExecutionService.js';
import { ExecuteWorkflowTool, ExecuteWorkflowToolId, GetWorkflowStateTool, GetWorkflowStateToolId, normalizeWorkflowUri, ResumeWorkflowStepTool, ResumeWorkflowStepToolId, StopWorkflowTool, StopWorkflowToolId } from '../../browser/tools/workflowTools.js';

/*
 * ANYAG-0373: executeWorkflow accepts a file:// URI or an absolute path (never a name), checks the mode, returns at the
 * start and says when no new run started. ANYAG-0374: getWorkflowState: run_id wins, a mismatch with workflow_uri is
 * an error, workflow_uri alone gives the latest run.
 */

const WF = 'file:///tmp/demo-ws/DEMO-0005';

function run(runId: string, workflowUri: string, status: IWorkflowExecutionRun['status'], startedAt: number): IWorkflowExecutionRun {
	return {
		runId, workflowUri, workflowName: 'Demo Flow', status, mode: 'standard', currentNodeId: undefined, visitedNodeIds: [],
		startedAt, updatedAt: startedAt, contextVariables: {}, nodeStates: {}, linkStates: {}, executionPath: [], logs: []
	} as unknown as IWorkflowExecutionRun;
}

function setup(runs: IWorkflowExecutionRun[] = [], active?: IWorkflowExecutionRun, saved: IWorkflowExecutionRun[] = []) {
	const executed: { uri: string; options: unknown }[] = [];
	const loaded: string[] = [];
	const service = {
		getActiveRun: (uri: string) => active && active.workflowUri === uri ? active : undefined,
		getRun: (id: string) => runs.find(r => r.runId === id),
		getRunsForWorkflow: (uri: string) => runs.filter(r => r.workflowUri === uri).sort((a, b) => b.startedAt - a.startedAt),
		loadRunsForWorkflow: async (uri: string) => { loaded.push(uri); runs.push(...saved.filter(r => r.workflowUri === uri)); return saved; },
		executeWorkflow: async (uri: string, options: { mode: IWorkflowExecutionRun['mode'] }) => {
			executed.push({ uri, options });
			if (active && active.workflowUri === uri && (active.status === 'running' || active.status === 'waiting_human')) {
				return active;
			}
			return { ...run('run_new', uri, 'running', 100), mode: options.mode };
		}
	} as unknown as IWorkflowExecutionService;
	const call = (tool: ExecuteWorkflowTool | GetWorkflowStateTool, toolId: string, parameters: Record<string, unknown>): Promise<IToolResult> =>
		tool.invoke({ callId: 'c', toolId, parameters, context: undefined } as IToolInvocation, async () => 0, { report: () => { } }, CancellationToken.None);
	return {
		executed, loaded,
		execute: (p: Record<string, unknown>) => call(new ExecuteWorkflowTool(service), ExecuteWorkflowToolId, p),
		state: (p: Record<string, unknown>) => call(new GetWorkflowStateTool(service), GetWorkflowStateToolId, p)
	};
}

function json(result: IToolResult) {
	const part = result.content[0];
	return JSON.parse(part && part.kind === 'text' ? part.value : '{}');
}

suite('ANYAG-0373 / ANYAG-0374 executeWorkflow and getWorkflowState', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('workflow_uri: absolute path and file:// URI give the same folder key; the flowchart file maps to its folder', () => {
		for (const raw of ['/tmp/demo-ws/DEMO-0005', '/tmp/demo-ws/DEMO-0005/', WF, `${WF}/`, '/tmp/demo-ws/DEMO-0005/.agents/workflow_flowchart.json']) {
			assert.deepStrictEqual(normalizeWorkflowUri(raw), { ok: true, uri: WF }, raw);
		}
		assert.deepStrictEqual(normalizeWorkflowUri('/tmp/flows/a.workflow'), { ok: true, uri: 'file:///tmp/flows/a.workflow' });
	});

	test('a name, a relative path or nothing is an error that lists the accepted forms; nothing runs', async () => {
		const { execute, executed } = setup();
		for (const raw of ['Demo Flow', 'DEMO-0005', 'flows/DEMO-0005', '']) {
			const res = await execute({ workflow_uri: raw });
			assert.match(String(res.toolResultError), /a file:\/\/ URI .* or an absolute path/, raw);
		}
		assert.strictEqual(executed.length, 0);
	});

	test('an unknown mode is an error listing the modes; a known mode in any case runs', async () => {
		const { execute, executed } = setup();
		const bad = await execute({ workflow_uri: WF, mode: 'once' });
		assert.match(String(bad.toolResultError), /Unknown mode 'once': use one of standard, daemon, step/);
		assert.strictEqual(executed.length, 0);
		const ok = await execute({ workflow_uri: '/tmp/demo-ws/DEMO-0005', mode: 'Step' });
		assert.strictEqual(ok.toolResultError, undefined);
		assert.deepStrictEqual(executed, [{ uri: WF, options: { mode: 'step', initialInputs: undefined } }]);
		const out = json(ok);
		assert.strictEqual(out.status, 'running');
		assert.strictEqual(out.startedNewRun, true);
		assert.match(out.note, /goes on in the background; call anyagent_get_workflow_state/);
	});

	test('a workflow that already runs: the existing run is returned with startedNewRun false', async () => {
		const busy = run('run_old', WF, 'waiting_human', 50);
		const { execute } = setup([busy], busy);
		const res = await execute({ workflow_uri: WF, initial_inputs: { city: 'Boston' } });
		const out = json(res);
		assert.strictEqual(out.runId, 'run_old');
		assert.strictEqual(out.startedNewRun, false);
		assert.match(String(res.toolResultMessage), /already running .* no new run was started/);
	});

	test('getWorkflowState: run_id wins; unknown run_id or a run of another workflow is an error', async () => {
		const a = run('run_a', WF, 'completed', 10);
		const b = run('run_b', 'file:///tmp/demo-ws/DEMO-0006', 'running', 20);
		const { state } = setup([a, b], b);
		assert.strictEqual(json(await state({ run_id: 'run_a' })).runId, 'run_a');
		assert.strictEqual(json(await state({ run_id: 'run_a', workflow_uri: '/tmp/demo-ws/DEMO-0005' })).runId, 'run_a');
		assert.match(String((await state({ run_id: 'run_b', workflow_uri: WF })).toolResultError), /run_id 'run_b' belongs to workflow 'file:\/\/\/tmp\/demo-ws\/DEMO-0006', not to 'file:\/\/\/tmp\/demo-ws\/DEMO-0005'/);
		assert.match(String((await state({ run_id: 'run_x', workflow_uri: WF })).toolResultError), /No workflow run with run_id 'run_x'/);
		assert.match(String((await state({})).toolResultError), /Give 'run_id' .* or 'workflow_uri'/);
	});

	test('getWorkflowState with workflow_uri only: the latest run whatever its status, loading saved runs first', async () => {
		const older = run('run_1', WF, 'failed', 10);
		const newer = run('run_2', WF, 'completed', 20);
		const { state, loaded } = setup([], undefined, [older, newer]);
		const out = json(await state({ workflow_uri: '/tmp/demo-ws/DEMO-0005' }));
		assert.deepStrictEqual(loaded, [WF]);
		assert.strictEqual(out.runId, 'run_2');
		assert.strictEqual(out.status, 'completed');
		const none = setup();
		assert.match(String((await none.state({ workflow_uri: WF })).toolResultError), /has no run yet/);
	});

	test('CI-136 resumeWorkflowStep / stopWorkflow: the engine\'s refusal is an error, never "resumed" / "stopped"', async () => {
		const calls: string[] = [];
		const service = {
			resumeWorkflow: async (id: string, input?: unknown) => {
				calls.push(`resume ${id} ${JSON.stringify(input)}`);
				return id === 'run_p' ? { resumed: true } : { resumed: false, error: `Run '${id}' is completed, not paused or waiting for a person. Nothing was resumed.` };
			},
			stopWorkflow: async (id: string) => {
				calls.push(`stop ${id}`);
				return id === 'run_a' ? { stopped: true } : { stopped: false, error: `Run '${id}' already ended (completed at 2026-12-07T08:00:00.000Z); it was left as it is.` };
			}
		} as unknown as IWorkflowExecutionService;
		const invoke = (tool: ResumeWorkflowStepTool | StopWorkflowTool, toolId: string, parameters: Record<string, unknown>) =>
			tool.invoke({ callId: 'c', toolId, parameters, context: undefined } as IToolInvocation, async () => 0, { report: () => { } }, CancellationToken.None);
		const resume = (p: Record<string, unknown>) => invoke(new ResumeWorkflowStepTool(service), ResumeWorkflowStepToolId, p);
		const stop = (p: Record<string, unknown>) => invoke(new StopWorkflowTool(service), StopWorkflowToolId, p);

		assert.strictEqual((await resume({})).toolResultError, '\'run_id\' is required.');
		assert.strictEqual((await stop({})).toolResultError, '\'run_id\' is required.');
		assert.deepStrictEqual(json(await resume({ run_id: 'run_p', user_input: { label: 'Approve' } })), { runId: 'run_p', status: 'resumed' });
		const notPaused = await resume({ run_id: 'run_done' });
		assert.match(String(notPaused.toolResultError), /Run 'run_done' is completed, not paused or waiting/);
		assert.deepStrictEqual(json(notPaused), { error: notPaused.toolResultError });
		assert.deepStrictEqual(json(await stop({ run_id: 'run_a' })), { runId: 'run_a', status: 'stopped' });
		const ended = await stop({ run_id: 'run_done' });
		assert.match(String(ended.toolResultError), /already ended \(completed at .*\); it was left as it is/);
		assert.deepStrictEqual(calls, ['resume run_p {"label":"Approve"}', 'resume run_done undefined', 'stop run_a', 'stop run_done']);
	});
});
