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
import { IAiRunLimit, limitsOfTicketRuns } from '../../../aiAgent/common/aiRunLimit.js';
import { describeLiveRunChip, describeLiveRunTooltip, ITicketRunStateChange, ticketRunKey, workflowTicketFolder } from '../../common/ticketRunActivity.js';
import { IWorkflowExecutionRun } from '../../common/workflowExecutionModel.js';
import { TicketRunActivityService, WorkflowRunRecorder } from '../../browser/ticketRunActivityService.js';

suite('UI-50 live run state service', () => {
	const disposables = new DisposableStore();
	let fileService: FileService;
	let service: TicketRunActivityService;
	const home = URI.from({ scheme: Schemas.inMemory, path: '/home' });
	const ticket = URI.from({ scheme: Schemas.inMemory, path: '/ws/ANYAG-0202' });
	const ws = URI.from({ scheme: Schemas.inMemory, path: '/ws' });

	setup(async () => {
		fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider(Schemas.inMemory, disposables.add(new InMemoryFileSystemProvider())));
		const pathService = { userHome: () => home } as unknown as IPathService;
		service = disposables.add(new TicketRunActivityService(fileService, pathService, disposables.add(new InMemoryStorageService()), new NullLogService()));
		service.setHistoryFolder(URI.joinPath(home, '.anyagent', 'accounts', 'someone@example.com'));
		// CI-199: the runs are kept in the tickets (a ticket folder that does not exist gets nothing)
		for (const t of [ticket, URI.joinPath(ws, 'ANYAG-0300'), URI.joinPath(ws, 'ANYAG-0301')]) {
			await fileService.createFolder(t);
		}
	});
	teardown(() => disposables.clear());
	ensureNoDisposablesAreLeakedInTestSuite();

	test('a run is live (running, step i of n, waiting) until it ends; events carry ticket, workspace, state, step, start, runBy', async () => {
		const events: ITicketRunStateChange[] = [];
		disposables.add(service.onDidChangeRunState(e => events.push(e)));
		const startedAt = new Date(2026, 10, 29, 1, 30, 12).getTime();
		const id = service.beginRun({ ticketUri: URI.joinPath(ticket, '.agents', 'ticket.md'), workspace: ws, ticketId: 'ANYAG-0202', title: 'Blocked one', type: 'task', runBy: 'User', previousStatus: 'Blocked', totalSteps: 8, startedAt });
		const live = service.getLiveRun(ticket);
		assert.ok(live, 'live by its folder (the ticket.md path maps to the folder)');
		assert.strictEqual(live.state, 'running');
		assert.strictEqual(describeLiveRunChip(live), 'Running', 'before the first step');
		service.stepRun(id, { index: 3, total: 8, label: 'Run tests' });
		assert.strictEqual(describeLiveRunChip(service.getLiveRun(ticket.toString())!), 'Running · step 3 of 8');
		assert.strictEqual(describeLiveRunChip(service.getLiveRun(ticket)!, true), 'Running 3/8', 'the short form of the narrow tree row');
		assert.strictEqual(describeLiveRunTooltip(service.getLiveRun(ticket)!), 'Running since 01:30:12 (started by User). Previous status: Blocked');
		service.waitRun(id, 'Approve');
		assert.strictEqual(describeLiveRunChip(service.getLiveRun(ticket)!), 'Waiting for a person');
		service.resumeRun(id);
		service.endRun(id, { outcome: 'succeeded', statusAfter: 'Done', steps: [{ label: 'Run tests', type: 'python', status: 'success', output: 'ok' }] });
		assert.strictEqual(service.getLiveRun(ticket), undefined, 'the real status returns when the run ends');
		assert.deepStrictEqual(events.map(e => e.state), ['running', 'running', 'waiting', 'running', 'ended']);
		assert.ok(events.every(e => e.ticketUri === ticketRunKey(ticket) && e.workspace === ticketRunKey(ws) && e.run.runBy === 'User' && e.run.startedAt === startedAt));
		assert.deepStrictEqual(events[1].run.step, { index: 3, total: 8, label: 'Run tests' });

		await service.whenIdle();
		const history = await service.getHistory();
		assert.strictEqual(history.length, 1);
		assert.strictEqual(history[0].outcome, 'succeeded');
		assert.strictEqual(history[0].runNumber, 1);
		const details = await service.getRunDetails(id);
		assert.strictEqual(details?.statusBefore, 'Blocked');
		assert.strictEqual(details?.statusAfter, 'Done');
		assert.strictEqual(details?.steps?.[0].output, 'ok');
		// CI-199: in the ticket's own .agents/run_history.json; the account folder lists the ticket
		assert.ok(await fileService.exists(URI.joinPath(ticket, '.agents', 'run_history.json')));
		assert.ok((await fileService.readFile(URI.joinPath(home, '.anyagent', 'accounts', 'someone@example.com', 'tickets_with_runs.json'))).value.toString().includes(ticketRunKey(ticket)));
		assert.deepStrictEqual((await service.getTicketHistory(ticket)).map(r => r.id), [id]);
		assert.ok(!(await fileService.exists(URI.joinPath(home, '.anyagent', 'run_history'))), 'nothing in the old account-level folder');
	});

	test('nothing about the run is written into ticket.md', async () => {
		const md = URI.joinPath(ticket, '.agents', 'ticket.md');
		await fileService.writeFile(md, VSBuffer.fromString('# T\n- **Status**: Blocked\n'));
		const id = service.beginRun({ ticketUri: ticket, ticketId: 'ANYAG-0202', previousStatus: 'Blocked' });
		await service.whenIdle();
		assert.strictEqual((await fileService.readFile(md)).value.toString(), '# T\n- **Status**: Blocked\n');
		service.endRun(id, { outcome: 'failed', failedStep: 'X', error: 'boom' });
		await service.whenIdle();
	});

	test('three runs of the same ticket are three records #1-#3 with their own details', async () => {
		for (const [i, outcome] of (['succeeded', 'failed', 'succeeded'] as const).entries()) {
			const id = service.beginRun({ ticketUri: ticket, ticketId: 'ANYAG-0202' });
			service.endRun(id, { outcome, steps: [{ label: 'Out', type: 'text', status: outcome === 'failed' ? 'failed' : 'success', output: `run ${i + 1}` }] });
		}
		await service.whenIdle();
		const history = await service.getHistory();
		assert.deepStrictEqual(history.map(r => `${r.runNumber}:${r.outcome}`), ['1:succeeded', '2:failed', '3:succeeded']);
		assert.strictEqual((await service.getRunDetails(history[1].id))?.steps?.[0].output, 'run 2');
	});

	test('CI-276: the limit of a workflow run is known by the id of its record until what waits for it was started', async () => {
		const onRun = disposables.add(new Emitter<IWorkflowExecutionRun>());
		const onSub = disposables.add(new Emitter<IWorkflowExecutionRun>());
		const limits = new Map([['r1', {} as IAiRunLimit], ['r2', {} as IAiRunLimit]]);
		disposables.add(new WorkflowRunRecorder({ onDidChangeRunState: onRun.event, onDidChangeSubWorkflowRun: onSub.event }, service, undefined, r => limits.get(r.runId)));
		const run = (runId: string, ticket: string, more: Partial<IWorkflowExecutionRun> = {}): IWorkflowExecutionRun => ({ runId, workflowUri: URI.joinPath(ws, ticket).toString(), workflowName: ticket, status: 'running', mode: 'standard', visitedNodeIds: [], startedAt: Date.now(), updatedAt: Date.now(), contextVariables: {}, nodeStates: {}, logs: [], ...more });
		const ended: [string, boolean][] = [];
		disposables.add(service.onDidChangeRunState(e => {
			if (e.state === 'ended') {
				ended.push([e.run.ticketId, limitsOfTicketRuns.get(e.run.runId) === limits.get(e.run.ticketId === 'ANYAG-0300' ? 'r1' : 'r2')]);
			}
		}));
		// one that the workflow editor started, and one whose record its caller began (a workflow ticket run as a ticket)
		const recordId = service.beginRun({ kind: 'workflow', ticketUri: URI.joinPath(ws, 'ANYAG-0302'), ticketId: 'ANYAG-0302' });
		const direct = run('r1', 'ANYAG-0300');
		const asTicket = run('r2', 'ANYAG-0302', { historyRecordId: recordId });
		onRun.fire(direct);
		onRun.fire(asTicket);
		await new Promise(r => setTimeout(r, 10));
		onRun.fire({ ...direct, status: 'completed', completedAt: Date.now() });
		onRun.fire({ ...asTicket, status: 'completed', completedAt: Date.now() });
		await new Promise(r => setTimeout(r, 10));
		service.endRun(recordId, { outcome: 'succeeded' });
		assert.deepStrictEqual(ended, [['ANYAG-0300', true], ['ANYAG-0302', true]]);
		await service.whenIdle();
	});

	test('workflow runs are recorded from the engine events; a Sub-Workflow run under its caller', async () => {
		const onRun = disposables.add(new Emitter<IWorkflowExecutionRun>());
		const onSub = disposables.add(new Emitter<IWorkflowExecutionRun>());
		const recorder = new WorkflowRunRecorder({ onDidChangeRunState: onRun.event, onDidChangeSubWorkflowRun: onSub.event }, service, undefined);
		disposables.add(recorder);
		const wf = URI.joinPath(ws, 'ANYAG-0300').toString();
		const run: IWorkflowExecutionRun = { runId: 'r1', workflowUri: wf, workflowName: 'Nightly', status: 'running', mode: 'standard', visitedNodeIds: [], startedAt: Date.now(), updatedAt: Date.now(), contextVariables: {}, nodeStates: { n1: { nodeId: 'n1', nodeLabel: 'Build', status: 'running', executedTickets: [] }, n2: { nodeId: 'n2', nodeLabel: 'Test', status: 'pending', executedTickets: [] } }, logs: [] };
		onRun.fire(run);
		await new Promise(r => setTimeout(r, 10));
		assert.strictEqual(service.getLiveRun(wf)?.kind, 'workflow');
		const sub: IWorkflowExecutionRun = { ...run, runId: 'sub1', workflowName: 'Sub', isSubWorkflowRun: true, parentRunId: 'r1', workflowUri: URI.joinPath(ws, 'ANYAG-0301').toString() };
		onSub.fire(sub);
		await new Promise(r => setTimeout(r, 10));
		onSub.fire({ ...sub, status: 'completed', completedAt: Date.now() });
		run.nodeStates.n1.status = 'success';
		run.nodeStates.n2.status = 'failed';
		run.nodeStates.n2.error = 'tests failed';
		onRun.fire({ ...run, status: 'failed', error: 'tests failed', completedAt: Date.now() });
		await new Promise(r => setTimeout(r, 10));
		await service.whenIdle();
		const history = await service.getHistory();
		const top = history.find(r => r.ticketPath === ticketRunKey(wf))!;
		const child = history.find(r => r.title === 'Sub')!;
		assert.strictEqual(top.outcome, 'failed');
		assert.strictEqual(top.failedStep, 'Test');
		assert.strictEqual(child.parentRunId, top.id);
		assert.strictEqual(child.outcome, 'succeeded');
		assert.deepStrictEqual((await service.getRunDetails(top.id))?.nodes?.map(n => `${n.label}:${n.status}`), ['Build:success', 'Test:failed']);
		assert.strictEqual(workflowTicketFolder(`${wf}/.agents/workflow.json`), ticketRunKey(wf));
	});

	test('an idle or old workflow run (loaded from disk) is not recorded', async () => {
		const onRun = disposables.add(new Emitter<IWorkflowExecutionRun>());
		const onSub = disposables.add(new Emitter<IWorkflowExecutionRun>());
		disposables.add(new WorkflowRunRecorder({ onDidChangeRunState: onRun.event, onDidChangeSubWorkflowRun: onSub.event }, service, undefined));
		onRun.fire({ runId: 'old', workflowUri: 'inmemory:/ws/W', workflowName: 'W', status: 'completed', mode: 'standard', visitedNodeIds: [], startedAt: 1, updatedAt: 1, contextVariables: {}, nodeStates: {}, logs: [] });
		await new Promise(r => setTimeout(r, 10));
		await service.whenIdle();
		assert.strictEqual((await service.getHistory()).length, 0);
	});
});
