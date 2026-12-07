/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { IDisposable } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { InMemoryStorageService } from '../../../../../platform/storage/common/storage.js';
import type { IEntityPersistenceService } from '../../../entityPersistence/common/entityPersistence.js';
import type { ICustomModulesService } from '../../../customModules/common/customModules.js';
import { classifyStepFailure, stepFailureOutcome } from '../../../customModules/common/ignoreError.js';
import type { INotificationService } from '../../../../../platform/notification/common/notification.js';
import type { ITerminalService } from '../../../terminal/browser/terminal.js';
import type { IWorkspacesExplorerService } from '../../../workspacesExplorer/common/workspacesExplorer.js';
import type { IPathService } from '../../../../services/path/common/pathService.js';
import type { IHumanDecisionService } from '../../common/humanDecision.js';
import type { ITicketRunActivityService } from '../../common/ticketRunActivity.js';
import type { IWorkflowExecutionRun } from '../../common/workflowExecutionModel.js';
import { INTERRUPTED_RUN_ERROR, isActiveRunStatus, markStaleRunInterrupted, settleUnfinishedNodes, subWorkflowStoppedByUserMessage } from '../../common/workflowRunStop.js';
import type { ITicketWorkflowRuntimeService } from '../../browser/ticketWorkflowRuntime.js';
import { WorkflowExecutionService } from '../../browser/workflowExecutionService.js';

function run(runId: string, status: IWorkflowExecutionRun['status'], extra: Partial<IWorkflowExecutionRun> = {}): IWorkflowExecutionRun {
	return {
		runId, workflowUri: 'file:///ws/wf', workflowName: runId, status, mode: 'standard', visitedNodeIds: ['a', 'b'], startedAt: 1000, updatedAt: 5000,
		contextVariables: {}, logs: [{ id: 'l', timestamp: 1000, level: 'info', message: 'Executing node: A' }],
		nodeStates: {
			a: { nodeId: 'a', nodeLabel: 'A', status: 'success', startedAt: 1000, completedAt: 2000, executedTickets: [] },
			b: { nodeId: 'b', nodeLabel: 'B', status: 'running', startedAt: 2000, executedTickets: [] }
		},
		executionPath: [{ stepIndex: 1, nodeId: 'b', nodeLabel: 'B', startedAt: 2000, status: 'running', operations: [] }],
		currentNodeId: 'b',
		...extra
	};
}

suite('Workflow run stop / interrupted runs (CI-103)', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('a run saved as running is marked Interrupted: stopped, reason, error, log line; its nodes and steps end', () => {
		const r = run('r1', 'running');
		assert.strictEqual(markStaleRunInterrupted(r, 9000), true);
		assert.strictEqual(r.status, 'stopped');
		assert.strictEqual(r.stopReason, 'interrupted');
		assert.strictEqual(r.error, INTERRUPTED_RUN_ERROR);
		assert.strictEqual(r.logs[r.logs.length - 1].message, INTERRUPTED_RUN_ERROR);
		assert.strictEqual(r.completedAt, 5000, 'ended when it was last saved');
		assert.strictEqual(r.currentNodeId, undefined);
		assert.strictEqual(r.nodeStates.b.status, 'pending');
		assert.strictEqual(r.nodeStates.a.status, 'success');
		assert.deepStrictEqual([r.executionPath![0].status, r.executionPath![0].error], ['failed', 'Interrupted']);
		assert.strictEqual(markStaleRunInterrupted(r, 9500), false, 'idempotent');
	});

	test('paused / waiting runs are interrupted too; a finished log means completed; ended runs only settle their nodes', () => {
		for (const s of ['paused', 'waiting_human'] as const) {
			const r = run('r_' + s, s);
			markStaleRunInterrupted(r, 9000);
			assert.deepStrictEqual([r.status, r.stopReason], ['stopped', 'interrupted']);
		}
		const done = run('r2', 'running', { logs: [{ id: 'l', timestamp: 1, level: 'info', message: `Workflow 'x' executed successfully to completion in 1.0s!` }] });
		markStaleRunInterrupted(done, 9000);
		assert.deepStrictEqual([done.status, done.stopReason, done.nodeStates.b.status], ['completed', undefined, 'success']);
		const failed = run('r3', 'failed');
		assert.strictEqual(markStaleRunInterrupted(failed, 9000), true);
		assert.deepStrictEqual([failed.status, failed.stopReason, failed.nodeStates.b.status], ['failed', undefined, 'pending']);
		assert.ok(isActiveRunStatus('running') && !isActiveRunStatus('stopped'));
	});

	test('a stuck Sub-Workflow run shaped like FINDJ-3436\'s (running, parent stopped, several nodes running) is interrupted', () => {
		const sub = run('subrun_1796023343241_jeswy', 'running', {
			workflowName: 'Job Group Key to JD View List', fullSpeed: false, trigger: 'manual', currentNodeId: 'search',
			isSubWorkflowRun: true, subWorkflowNamespace: 'job_group_list', subWorkflowId: 'FINDJ-3816', parentRunId: 'run_1796023340129_pps0f',
			parentWorkflowUri: 'file:///ws/wf', callerNodeId: 'call', callerNodeLabel: 'Job Group Key to JD View List',
			contextVariables: { current_job_key: 'Python Automation Engineer', start_offset_max: 5, __callerInputKeys__: ['current_job_key', 'start_offset_max'] },
			nodeStates: {
				sync: { nodeId: 'sync', nodeLabel: 'Sync Resume Jobs Status', status: 'running', startedAt: 2000, executedTickets: [] },
				existing: { nodeId: 'existing', nodeLabel: 'Get Existing Jobs', status: 'running', startedAt: 2000, executedTickets: [] },
				search: { nodeId: 'search', nodeLabel: 'Search Jobs', status: 'running', startedAt: 3000, executedTickets: [] },
				urls: { nodeId: 'urls', nodeLabel: 'Get Job URLs by Resume Raw Position List', status: 'pending', executedTickets: [] }
			}
		});
		assert.strictEqual(markStaleRunInterrupted(sub, 9000), true);
		assert.deepStrictEqual([sub.status, sub.stopReason, sub.currentNodeId, sub.isSubWorkflowRun, sub.parentRunId], ['stopped', 'interrupted', undefined, true, 'run_1796023340129_pps0f']);
		assert.deepStrictEqual(Object.values(sub.nodeStates).map(n => n.status), ['pending', 'pending', 'pending', 'pending']);
	});

	test('settling a stopped run never leaves a node or step running', () => {
		const r = run('r4', 'stopped');
		assert.strictEqual(settleUnfinishedNodes(r, 'Stopped by parent run p1', 7000), true);
		assert.deepStrictEqual(Object.values(r.nodeStates).map(n => n.status), ['success', 'pending']);
		assert.strictEqual(r.executionPath![0].error, 'Stopped by parent run p1');
	});

	test('a stopped Sub-Workflow is a failure "Ignore error" never swallows', () => {
		const msg = subWorkflowStoppedByUserMessage('Job Group Key to JD View List');
		assert.strictEqual(msg, `Sub-workflow 'Job Group Key to JD View List' was stopped by the user`);
		assert.strictEqual(classifyStepFailure('sub_workflow', { cancelled: true }), 'exception');
		const outcome = stepFailureOutcome({ type: 'sub_workflow', ignoreError: true }, msg, undefined, classifyStepFailure('sub_workflow', undefined));
		assert.deepStrictEqual([outcome.status, outcome.continueRun, outcome.ignoreRefused], ['failed', false, true]);
	});

	test('stopping a run stops its Sub-Workflow runs recursively ("Stopped by parent run"); stopping a child stops only it (real engine)', async () => {
		const fileService = store.add(new FileService(new NullLogService()));
		store.add(fileService.registerProvider(Schemas.file, store.add(new InMemoryFileSystemProvider())));
		const stub = <T>(): T => new Proxy({}, { get: (_t, p) => p === 'then' ? undefined : () => undefined }) as T;
		let cancelAllCalls = 0;
		const ticketRuntime = { ...stub<object>(), cancelAllActiveOperations: async () => { cancelAllCalls++; return 0; } } as unknown as ITicketWorkflowRuntimeService;
		const svc = new WorkflowExecutionService(
			stub<IEntityPersistenceService>(), fileService, new NullLogService(), stub<INotificationService>(), ticketRuntime,
			stub<ITerminalService>(), store.add(new InMemoryStorageService()), stub<IWorkspacesExplorerService>(), stub<IPathService>(), stub<ICustomModulesService>(),
			stub<IHumanDecisionService>(), undefined as unknown as ITicketRunActivityService
		);
		store.add((svc as unknown as { _runRecording: IDisposable })._runRecording);
		const engine = svc as unknown as { _runs: Map<string, IWorkflowExecutionRun>; _shutdownPythonKernel(): Promise<void>; persistRunsForWorkflow(): Promise<void> };
		engine._shutdownPythonKernel = async () => { };
		engine.persistRunsForWorkflow = async () => { };

		const parent = run('p', 'running');
		const child = run('c', 'running', { isSubWorkflowRun: true, parentRunId: 'p' });
		const grand = run('g', 'running', { isSubWorkflowRun: true, parentRunId: 'c' });
		const sibling = run('s', 'completed', { isSubWorkflowRun: true, parentRunId: 'p', nodeStates: {} });
		const other = run('o', 'running');
		for (const r of [parent, child, grand, sibling, other]) {
			engine._runs.set(r.runId, r);
		}

		await svc.stopWorkflow('g');
		assert.deepStrictEqual([grand.status, grand.stopReason, child.status, parent.status], ['stopped', 'user', 'running', 'running'], 'a child Stop stops only the child');

		grand.status = 'running';
		grand.stopReason = undefined;
		await svc.stopWorkflow('p');
		assert.deepStrictEqual([parent.status, parent.stopReason], ['stopped', 'user']);
		assert.deepStrictEqual([child.status, child.stopReason, child.stoppedByRunId], ['stopped', 'parent', 'p']);
		assert.deepStrictEqual([grand.status, grand.stopReason, grand.stoppedByRunId], ['stopped', 'parent', 'c']);
		assert.ok(child.logs.some(l => l.message.startsWith('Stopped by parent run p')));
		assert.ok(grand.logs.some(l => l.message.startsWith('Stopped by parent run c')));
		assert.strictEqual(sibling.status, 'completed', 'an ended Sub-Workflow run is left alone');
		assert.strictEqual(other.status, 'running', 'an unrelated run is left alone');
		assert.ok([parent, child, grand].every(r => Object.values(r.nodeStates).every(n => n.status !== 'running')));
		assert.strictEqual(cancelAllCalls, 2, 'in-flight operations are cancelled once per user Stop');
	});

	test('CI-136: stop / resume of an unknown run, an ended run, a paused run and a button gate that is not matched (real engine)', async () => {
		const fileService = store.add(new FileService(new NullLogService()));
		store.add(fileService.registerProvider(Schemas.file, store.add(new InMemoryFileSystemProvider())));
		const stub = <T>(): T => new Proxy({}, { get: (_t, p) => p === 'then' ? undefined : () => undefined }) as T;
		const pending = { id: 'd1', fieldLabel: 'Approve Gate', workflowNodeId: 'b', buttons: [{ id: 'btn_ok', label: 'Approve' }, { id: 'btn_no', label: 'Reject' }] };
		const resolved: unknown[] = [];
		const own: Record<string, unknown> = {
			findForWorkflowRun: (id: string) => id === 'w' ? pending : undefined,
			resolve: (_id: string, input: { label?: string }) => { resolved.push(input); return input?.label === 'Approve' ? { label: 'Approve', by: 'User' } : undefined; }
		};
		const decisions = new Proxy(own, { get: (t, p) => typeof p === 'string' && Object.prototype.hasOwnProperty.call(t, p) ? t[p] : (p === 'then' ? undefined : () => undefined) }) as unknown as IHumanDecisionService;
		const ticketRuntime = { ...stub<object>(), cancelAllActiveOperations: async () => 0 } as unknown as ITicketWorkflowRuntimeService;
		const svc = new WorkflowExecutionService(
			stub<IEntityPersistenceService>(), fileService, new NullLogService(), stub<INotificationService>(), ticketRuntime,
			stub<ITerminalService>(), store.add(new InMemoryStorageService()), stub<IWorkspacesExplorerService>(), stub<IPathService>(), stub<ICustomModulesService>(),
			decisions, undefined as unknown as ITicketRunActivityService
		);
		store.add((svc as unknown as { _runRecording: IDisposable })._runRecording);
		const engine = svc as unknown as { _runs: Map<string, IWorkflowExecutionRun>; _shutdownPythonKernel(): Promise<void>; persistRunsForWorkflow(): Promise<void> };
		engine._shutdownPythonKernel = async () => { };
		engine.persistRunsForWorkflow = async () => { };
		const done = run('done', 'completed', { completedAt: 7000, currentNodeId: undefined });
		const failed = run('failed', 'failed', { completedAt: 8000, currentNodeId: undefined });
		const paused = run('p', 'paused');
		const waiting = run('w', 'waiting_human');
		const active = run('a', 'running');
		for (const r of [done, failed, paused, waiting, active]) {
			engine._runs.set(r.runId, r);
		}

		const unknownStop = await svc.stopWorkflow('nope');
		assert.strictEqual(unknownStop.stopped, false);
		assert.match(unknownStop.stopped ? '' : unknownStop.error, /No workflow run with run_id 'nope' in this app session.*Nothing was stopped\./);
		for (const r of [done, failed]) {
			const before = { status: r.status, completedAt: r.completedAt, logs: r.logs.length };
			const out = await svc.stopWorkflow(r.runId);
			assert.strictEqual(out.stopped, false);
			assert.match(out.stopped ? '' : out.error, new RegExp(`Run '${r.runId}' already ended \\(${r.status} at .*\\); it was left as it is\\.`));
			assert.deepStrictEqual({ status: r.status, completedAt: r.completedAt, logs: r.logs.length }, before, 'an ended run is never rewritten');
		}
		assert.deepStrictEqual(await svc.stopWorkflow('a'), { stopped: true });
		assert.strictEqual(active.status, 'stopped');

		const unknownResume = await svc.resumeWorkflow('nope');
		assert.match(unknownResume.resumed ? '' : unknownResume.error, /No workflow run with run_id 'nope' in this app session.*Nothing was resumed\./);
		const endedResume = await svc.resumeWorkflow('done');
		assert.match(endedResume.resumed ? '' : endedResume.error, /Run 'done' is completed, not paused or waiting for a person\. Nothing was resumed\./);
		assert.strictEqual(done.status, 'completed');

		const wrongButton = await svc.resumeWorkflow('w', { label: 'Maybe' });
		assert.strictEqual(wrongButton.resumed, false);
		assert.match(wrongButton.resumed ? '' : wrongButton.error, /'Approve Gate' is still waiting: the input does not name one of its buttons\. Its buttons: 'Approve' \(buttonId 'btn_ok'\), 'Reject' \(buttonId 'btn_no'\)\./);
		assert.strictEqual(waiting.status, 'waiting_human');
		assert.deepStrictEqual(await svc.resumeWorkflow('w', { label: 'Approve' }), { resumed: true });

		assert.deepStrictEqual(await svc.resumeWorkflow('p'), { resumed: true });
		assert.strictEqual(paused.status, 'running');
	});
});
