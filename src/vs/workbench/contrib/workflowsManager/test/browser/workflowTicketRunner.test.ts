/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { Emitter } from '../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { InMemoryStorageService } from '../../../../../platform/storage/common/storage.js';
import { IPathService } from '../../../../services/path/common/pathService.js';
import { ticketRunKey } from '../../common/ticketRunActivity.js';
import { IWorkflowEngineOptions, IWorkflowExecutionRun, IWorkflowNodeExecutionState } from '../../common/workflowExecutionModel.js';
import { TicketRunActivityService, WorkflowRunRecorder } from '../../browser/ticketRunActivityService.js';
import { ITicketRunOptions } from '../../browser/ticketWorkflowRuntime.js';
import { runWorkflowTicket } from '../../browser/workflowTicketRunner.js';
import { describeTicketRunForTool, summarizeTicketRunForTool } from '../../browser/tools/workflowTools.js';

type Script = (run: IWorkflowExecutionRun, engine: FakeEngine) => Promise<void>;

/** A workflow engine stand-in: runs `script` on the run, fires run events, ends like the real one (status after run, then ended). */
class FakeEngine {
	readonly onRun = new Emitter<IWorkflowExecutionRun>();
	readonly onDidChangeRunState = this.onRun.event;
	readonly started: { uri: string; options?: IWorkflowEngineOptions }[] = [];
	readonly stopped: string[] = [];
	private readonly _runs = new Map<string, { run: IWorkflowExecutionRun; ending: Promise<void>; stop: () => void }>();
	active: IWorkflowExecutionRun | undefined;

	constructor(private readonly _nodes: string[], private readonly _script: Script, private readonly _afterRun?: (run: IWorkflowExecutionRun) => Promise<void>) { }

	fire(run: IWorkflowExecutionRun): void {
		run.updatedAt = Date.now();
		this.onRun.fire(run);
	}

	async executeWorkflow(uri: URI | string, options?: IWorkflowEngineOptions): Promise<IWorkflowExecutionRun> {
		this.started.push({ uri: uri.toString(), options });
		const nodeStates: Record<string, IWorkflowNodeExecutionState> = {};
		this._nodes.forEach((label, i) => { nodeStates[`n${i}`] = { nodeId: `n${i}`, nodeLabel: label, status: 'pending', executedTickets: [] }; });
		const run: IWorkflowExecutionRun = {
			runId: `run_${this.started.length}`, runNumber: this.started.length, workflowUri: uri.toString(), workflowName: 'WF', status: 'running', mode: 'standard',
			visitedNodeIds: [], startedAt: Date.now(), updatedAt: Date.now(), contextVariables: { ...(options?.initialInputs ?? {}) }, nodeStates, executionPath: [], logs: [],
			...(options?.historyRecordId ? { historyRecordId: options.historyRecordId } : {})
		};
		let stop: () => void = () => { };
		const stoppedByUser = new Promise<void>(resolve => { stop = resolve; });
		this.active = run;
		this.fire(run);
		const ending = (async () => {
			await Promise.race([this._script(run, this), stoppedByUser]);
			if (run.status === 'running') {
				run.status = 'completed';
			}
			run.completedAt = Date.now();
			this.fire(run);
			await new Promise(r => setTimeout(r, 5));
			if (run.status !== 'stopped') {
				await this._afterRun?.(run);
			}
		})();
		this._runs.set(run.runId, { run, ending, stop });
		return run;
	}

	getActiveRun(): IWorkflowExecutionRun | undefined {
		return this.active && (this.active.status === 'running' || this.active.status === 'waiting_human') ? this.active : undefined;
	}

	async stopWorkflow(runId: string): Promise<{ readonly stopped: true }> {
		this.stopped.push(runId);
		const entry = this._runs.get(runId)!;
		entry.run.status = 'stopped';
		entry.stop();
		return { stopped: true };
	}

	async whenRunEnded(runId: string): Promise<IWorkflowExecutionRun | undefined> {
		const entry = this._runs.get(runId);
		await entry?.ending;
		return entry?.run;
	}
}

/** Runs node `i` (running, then its outcome), recording it in the execution path like the engine. */
async function step(engine: FakeEngine, run: IWorkflowExecutionRun, i: number, status: 'success' | 'failed', extra: Partial<IWorkflowNodeExecutionState> = {}): Promise<void> {
	const st = run.nodeStates[`n${i}`];
	st.status = 'running';
	st.startedAt = Date.now();
	run.currentNodeId = st.nodeId;
	run.executionPath!.push({ stepIndex: i, nodeId: st.nodeId, nodeLabel: st.nodeLabel, nodeType: 'round-rect', startedAt: Date.now(), status: 'running', operations: [] });
	engine.fire(run);
	await new Promise(r => setTimeout(r, 2));
	Object.assign(st, { status, completedAt: Date.now(), durationMs: 2 }, extra);
	if (status === 'failed') {
		run.status = 'failed';
		run.error = `Node '${st.nodeLabel}' failed: ${extra.error}`;
	}
	engine.fire(run);
}

suite('CI-80 a workflow ticket run as a ticket runs its flowchart', () => {
	const disposables = new DisposableStore();
	let fileService: FileService;
	let activity: TicketRunActivityService;
	const home = URI.from({ scheme: Schemas.inMemory, path: '/home' });
	const ws = URI.from({ scheme: Schemas.inMemory, path: '/ws' });
	const folder = URI.joinPath(ws, 'ANYAG-0129');
	const ticket = { ticketId: 'ANYAG-0129', ticketName: 'ANYAG-0129', title: 'Shell flow', ticketType: 'workflow', entityUri: folder.toString(), status: 'Todo' };

	setup(async () => {
		fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider(Schemas.inMemory, disposables.add(new InMemoryFileSystemProvider())));
		activity = disposables.add(new TicketRunActivityService(fileService, { userHome: () => home } as unknown as IPathService, disposables.add(new InMemoryStorageService()), new NullLogService()));
		activity.setHistoryFolder(URI.joinPath(home, '.anyagent', 'run_history'));
		await fileService.writeFile(URI.joinPath(folder, '.agents', 'ticket.md'), VSBuffer.fromString('# ANYAG-0129\n\n- **Ticket ID**: ANYAG-0129\n- **Ticket Type**: workflow\n- **Status**: Todo\n'));
	});
	teardown(() => disposables.clear());
	ensureNoDisposablesAreLeakedInTestSuite();

	/** The engine's CI-58 "status after a run" (Done / Blocked), written after the run's end event like the real engine. */
	const statusAfterRun = async (run: IWorkflowExecutionRun) => {
		await fileService.writeFile(URI.joinPath(folder, '.agents', 'ticket.md'), VSBuffer.fromString(`# ANYAG-0129\n\n- **Ticket ID**: ANYAG-0129\n- **Ticket Type**: workflow\n- **Status**: ${run.status === 'completed' ? 'Done' : 'Blocked'}\n`));
	};
	const lastRun = async () => JSON.parse((await fileService.readFile(URI.joinPath(folder, '.agents', 'last_run.json'))).value.toString());
	const setup2 = (engine: FakeEngine) => {
		disposables.add(engine.onRun);
		// the engine's own recorder (UI-51), as in the app: it must not add a second record
		disposables.add(new WorkflowRunRecorder({ onDidChangeRunState: engine.onDidChangeRunState, onDidChangeSubWorkflowRun: disposables.add(new Emitter<IWorkflowExecutionRun>()).event }, activity, undefined));
		return { engine, fileService, logService: new NullLogService(), activity };
	};
	const request = (options: Partial<ITicketRunOptions> = {}, isCancelled = () => false) => ({
		options: { workspaceUri: ws, ticketIdOrPath: folder.toString(), ...options },
		ticket, ticketFolder: folder, workspace: ws,
		origin: options.runBy ? { by: options.runBy, ...(options.runByName ? { name: options.runByName } : {}) } : undefined,
		isCancelled, startTime: Date.now()
	});

	test('completed → success: the graph runs, node results like steps, last_run.json and ONE history record with runBy and the status after the run', async () => {
		const engine = new FakeEngine(['Start', 'Run Shell'], async (run, e) => {
			await step(e, run, 0, 'success');
			await step(e, run, 1, 'success', { output: 'node-ok' });
		}, statusAfterRun);
		const progress: string[] = [];
		const res = await runWorkflowTicket(setup2(engine), request({ runBy: 'AI Agent', runByName: 'Bot', inputParams: { p: 1 }, onStepProgress: s => progress.push(`${s.fieldLabel}:${s.status}`) }));
		assert.strictEqual(res.success, true);
		assert.strictEqual(res.status, 'success');
		assert.strictEqual(res.kind, 'workflow');
		assert.deepStrictEqual(res.stepResults.map(s => `${s.fieldLabel}:${s.fieldType}:${s.status}`), ['Start:workflow_node:success', 'Run Shell:workflow_node:success']);
		assert.strictEqual(res.output, 'node-ok');
		assert.deepStrictEqual(progress, ['Start:success', 'Run Shell:success']);
		assert.strictEqual(engine.started.length, 1);
		assert.strictEqual(engine.started[0].uri, folder.toString());
		assert.strictEqual(engine.started[0].options?.mode, 'standard');
		assert.deepStrictEqual(engine.started[0].options?.initialInputs, { p: 1 });
		const record = await lastRun();
		assert.strictEqual(record.status, 'Completed');
		assert.strictEqual(record.runBy, 'AI Agent');
		assert.strictEqual(record.runByName, 'Bot');
		await activity.whenIdle();
		const history = await activity.getHistory();
		assert.strictEqual(history.length, 1, 'one record: the engine recorder reports into the record of the ticket run');
		assert.strictEqual(history[0].kind, 'workflow');
		assert.strictEqual(history[0].outcome, 'succeeded');
		assert.strictEqual(history[0].runBy, 'AI Agent');
		assert.strictEqual(history[0].ticketPath, ticketRunKey(folder));
		const details = await activity.getRunDetails(history[0].id);
		assert.strictEqual(details?.statusBefore, 'Todo');
		assert.strictEqual(details?.statusAfter, 'Done');
		assert.deepStrictEqual(details?.nodes?.map(n => `${n.label}:${n.status}`), ['Start:success', 'Run Shell:success']);
		const summary = summarizeTicketRunForTool(res, 'AI Agent (Bot)', 'Done');
		assert.strictEqual(summary.kind, 'workflow');
		assert.strictEqual(summary.steps, undefined);
		assert.deepStrictEqual(summary.nodes?.map(n => `${n.label}:${n.type}:${n.status}`), ['Start:workflow_node:success', 'Run Shell:workflow_node:success']);
		assert.strictEqual(summary.stepCounts, '2 nodes: 2 succeeded');
		assert.match(describeTicketRunForTool(summary), /^Workflow ticket 'ANYAG-0129' ran successfully in \d+ms \(2 nodes: 2 succeeded\)$/);
	});

	test('CI-243: the ticket moved while its flowchart runs: last_run.json lands in the new place, the old folder is not created again', async () => {
		const moved = URI.joinPath(ws, 'Archive', 'ANYAG-0129 renamed');
		const engine = new FakeEngine(['Start', 'Run Shell'], async (run, e) => {
			await step(e, run, 0, 'success');
			await fileService.move(folder, moved);
			await step(e, run, 1, 'success', { output: 'node-ok' });
		});
		const res = await runWorkflowTicket(setup2(engine), request({ runBy: 'User' }));
		assert.strictEqual(res.success, true, res.error);
		assert.strictEqual(await fileService.exists(folder), false, 'no copy of the old folder');
		const record = JSON.parse((await fileService.readFile(URI.joinPath(moved, '.agents', 'last_run.json'))).value.toString());
		assert.strictEqual(record.status, 'Completed');
		await activity.whenIdle();
	});

	test('failed → failed with the failing node as failedStep (last_run.json and the record name it)', async () => {
		const engine = new FakeEngine(['Start', 'Check Node', 'After'], async (run, e) => {
			await step(e, run, 0, 'success');
			await step(e, run, 1, 'failed', { error: 'Expected out contains "ok", got "bad"' });
		}, statusAfterRun);
		const res = await runWorkflowTicket(setup2(engine), request({ runBy: 'User' }));
		assert.strictEqual(res.success, false);
		assert.strictEqual(res.status, 'failed');
		assert.strictEqual(res.failedStep, 'Check Node');
		assert.strictEqual(res.error, 'Expected out contains "ok", got "bad"');
		assert.deepStrictEqual(res.stepResults.map(s => s.fieldLabel), ['Start', 'Check Node'], 'a node that did not run is not listed');
		const record = await lastRun();
		assert.deepStrictEqual([record.status, record.failedStep, record.error, record.runBy], ['Failed', 'Check Node', 'Expected out contains "ok", got "bad"', 'User']);
		await activity.whenIdle();
		const [h] = await activity.getHistory();
		assert.deepStrictEqual([h.outcome, h.failedStep], ['failed', 'Check Node']);
		assert.strictEqual((await activity.getRunDetails(h.id))?.statusAfter, 'Blocked');
		const summary = summarizeTicketRunForTool(res, 'User');
		assert.strictEqual(describeTicketRunForTool(summary), 'Workflow ticket \'ANYAG-0129\' failed at node \'Check Node\': Expected out contains "ok", got "bad"');
	});

	test('waiting (Button Group / review) → waiting; the record and last_run.json are finished when the run ends', async () => {
		let decide: () => void = () => { };
		const decided = new Promise<void>(resolve => { decide = resolve; });
		const engine = new FakeEngine(['Start', 'Approve'], async (run, e) => {
			await step(e, run, 0, 'success');
			const st = run.nodeStates.n1;
			st.status = 'waiting_human';
			run.currentNodeId = 'n1';
			run.status = 'waiting_human';
			e.fire(run);
			await decided;
			run.status = 'running';
			st.status = 'success';
			e.fire(run);
		}, statusAfterRun);
		const messages: string[] = [];
		const res = await runWorkflowTicket(setup2(engine), request({ runBy: 'User', runBatchId: 'b1', runBatchRootId: 'ANYAG-0001', onStepMessage: m => messages.push(`${m.fieldType}:${m.fieldLabel}`) }));
		assert.strictEqual(res.status, 'waiting');
		assert.strictEqual(res.success, false);
		assert.strictEqual(res.waitingAt, 'Approve');
		assert.deepStrictEqual(messages, ['button_group:Approve'], 'the same signal as a ticket\'s Button Group ("Run … and its children" leaves it waiting)');
		await new Promise(r => setTimeout(r, 10));
		assert.strictEqual(activity.getLiveRun(folder)?.state, 'waiting');
		assert.strictEqual(await fileService.exists(URI.joinPath(folder, '.agents', 'last_run.json')), false);
		decide();
		await engine.whenRunEnded('run_1');
		await new Promise(r => setTimeout(r, 20));
		await activity.whenIdle();
		assert.strictEqual((await lastRun()).status, 'Completed');
		const [h] = await activity.getHistory();
		assert.deepStrictEqual([h.outcome, h.batchId, h.batchRootId], ['succeeded', 'b1', 'ANYAG-0001']);
	});

	test('stopped → stopped (Stop asks the engine to stop the run; last_run.json says Stopped)', async () => {
		let cancelled = false;
		const engine = new FakeEngine(['Start', 'Long'], async (run, e) => {
			await step(e, run, 0, 'success');
			run.nodeStates.n1.status = 'running';
			e.fire(run);
			cancelled = true;
			await new Promise(() => { /* runs until stopped */ });
		});
		const res = await runWorkflowTicket(setup2(engine), request({ runBy: 'User' }, () => cancelled));
		assert.strictEqual(res.status, 'stopped');
		assert.strictEqual(res.success, false);
		assert.deepStrictEqual(engine.stopped, ['run_1']);
		assert.strictEqual((await lastRun()).status, 'Stopped');
		await activity.whenIdle();
		assert.strictEqual((await activity.getHistory())[0].outcome, 'stopped');
	});

	test('a workflow that is already running is not started twice', async () => {
		const engine = new FakeEngine(['Start'], async () => { /* never called */ });
		engine.active = { runId: 'other', runNumber: 7, workflowUri: folder.toString(), workflowName: 'WF', status: 'running', mode: 'standard', visitedNodeIds: [], startedAt: 1, updatedAt: 1, contextVariables: {}, nodeStates: {}, logs: [] };
		const res = await runWorkflowTicket(setup2(engine), request({ runBy: 'User' }));
		assert.strictEqual(res.success, false);
		assert.match(res.error ?? '', /already running \(run #7\)/);
		assert.strictEqual(engine.started.length, 0);
	});
});
