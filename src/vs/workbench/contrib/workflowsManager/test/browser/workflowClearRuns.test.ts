/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { IDisposable } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { InMemoryStorageService } from '../../../../../platform/storage/common/storage.js';
import type { IEntityPersistenceService } from '../../../entityPersistence/common/entityPersistence.js';
import type { ICustomModulesService } from '../../../customModules/common/customModules.js';
import type { INotificationService } from '../../../../../platform/notification/common/notification.js';
import type { ITerminalService } from '../../../terminal/browser/terminal.js';
import type { IWorkspacesExplorerService } from '../../../workspacesExplorer/common/workspacesExplorer.js';
import { parseWorkflowRunsHead } from '../../../workspacesExplorer/common/ticketFailure.js';
import type { IPathService } from '../../../../services/path/common/pathService.js';
import type { IHumanDecisionService } from '../../common/humanDecision.js';
import type { ITicketRunActivityService } from '../../common/ticketRunActivity.js';
import type { IWorkflowExecutionRun } from '../../common/workflowExecutionModel.js';
import type { ITicketWorkflowRuntimeService } from '../../browser/ticketWorkflowRuntime.js';
import { WorkflowExecutionService } from '../../browser/workflowExecutionService.js';

const WF = 'file:///ws/wf';
const RUNS_FILE = URI.parse('file:///ws/wf/.agents/workflow_runs.json');

function run(runId: string, runNumber: number, status: IWorkflowExecutionRun['status'], startedAt: number): IWorkflowExecutionRun {
	return {
		runId, runNumber, workflowUri: WF, workflowName: 'WF', status, mode: 'standard', visitedNodeIds: ['a'], startedAt, updatedAt: startedAt + 10,
		completedAt: startedAt + 10, contextVariables: { answer: `value of ${runId}` }, logs: [{ id: 'l', timestamp: startedAt, level: 'info', message: `log of ${runId}` }],
		nodeStates: { a: { nodeId: 'a', nodeLabel: 'A', status: status === 'failed' ? 'failed' : 'success', startedAt, completedAt: startedAt + 10, executedTickets: [] } }
	};
}

suite('Workflow Run History: delete is saved, Reset keeps it (CI-185)', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function setup(fileService?: FileService) {
		const fs = fileService ?? store.add(new FileService(new NullLogService()));
		if (!fileService) {
			store.add(fs.registerProvider(Schemas.file, store.add(new InMemoryFileSystemProvider())));
		}
		const stub = <T>(): T => new Proxy({}, { get: (_t, p) => p === 'then' ? undefined : () => undefined }) as T;
		const ticketRuntime = { ...stub<object>(), cancelAllActiveOperations: async () => 0 } as unknown as ITicketWorkflowRuntimeService;
		const pathService = { userHome: () => URI.parse('file:///home') } as unknown as IPathService;
		const svc = new WorkflowExecutionService(
			stub<IEntityPersistenceService>(), fs, new NullLogService(), stub<INotificationService>(), ticketRuntime,
			stub<ITerminalService>(), store.add(new InMemoryStorageService()), stub<IWorkspacesExplorerService>(), pathService, stub<ICustomModulesService>(),
			stub<IHumanDecisionService>(), undefined as unknown as ITicketRunActivityService
		);
		store.add((svc as unknown as { _runRecording: IDisposable })._runRecording);
		(svc as unknown as { _shutdownPythonKernel(): Promise<void> })._shutdownPythonKernel = async () => { };
		return { fs, svc };
	}

	/** Waits (max 3 s) until workflow_runs.json satisfies `check`; the service saves without awaiting. */
	async function waitForFile(fs: FileService, check: (runs: IWorkflowExecutionRun[]) => boolean): Promise<IWorkflowExecutionRun[]> {
		let last: IWorkflowExecutionRun[] = [];
		for (let i = 0; i < 300; i++) {
			try {
				last = JSON.parse((await fs.readFile(RUNS_FILE)).value.toString());
				if (check(last)) {
					return last;
				}
			} catch { }
			await new Promise(r => setTimeout(r, 10));
		}
		assert.fail(`workflow_runs.json never matched; last content: ${JSON.stringify(last).slice(0, 300)}`);
	}

	async function seed(fs: FileService): Promise<void> {
		const runs = [run('run_2', 2, 'failed', 2000), run('run_1', 1, 'completed', 1000)];
		await fs.writeFile(RUNS_FILE, VSBuffer.fromString(JSON.stringify(runs)));
	}

	test('Clear All Run History deletes the runs from workflow_runs.json; they do not come back after a restart', async () => {
		const { fs, svc } = setup();
		await seed(fs);
		assert.strictEqual((await svc.loadRunsForWorkflow(WF)).length, 2);

		svc.clearRuns(WF);
		assert.strictEqual(svc.getRunsForWorkflow(WF).length, 0);
		await waitForFile(fs, runs => runs.length === 0);

		const restarted = setup(fs).svc;
		assert.deepStrictEqual(await restarted.loadRunsForWorkflow(WF), [], 'deleted runs stay deleted after a restart (the backup copy was emptied too)');
	});

	test('clearRuns() without a workflow also saves every workflow it emptied', async () => {
		const { fs, svc } = setup();
		await seed(fs);
		await svc.loadRunsForWorkflow(WF);
		svc.clearRuns();
		await waitForFile(fs, runs => runs.length === 0);
	});

	test('Reset keeps saved run history (marked resetAt); the canvas stays idle after a restart; old runs no longer mark failure', async () => {
		const { fs, svc } = setup();
		await seed(fs);
		await svc.loadRunsForWorkflow(WF);
		assert.strictEqual(svc.getActiveRun(WF)?.runId, 'run_2', 'before Reset the latest run is on the canvas');

		const changes: IWorkflowExecutionRun[] = [];
		store.add(svc.onDidChangeRunState(r => changes.push(r)));
		svc.resetWorkflow(WF);
		assert.strictEqual(svc.getActiveRun(WF), undefined, 'canvas idle');
		assert.strictEqual(changes[changes.length - 1]?.status, 'idle');
		assert.deepStrictEqual(svc.getRunsForWorkflow(WF).map(r => r.runId), ['run_2', 'run_1'], 'Run History still lists both runs');

		const saved = await waitForFile(fs, runs => runs.length === 2 && runs.every(r => typeof r.resetAt === 'number'));
		assert.deepStrictEqual(saved.map(r => [r.runId, r.contextVariables.answer]), [['run_2', 'value of run_2'], ['run_1', 'value of run_1']], 'saved history kept with its data');
		const head = (await fs.readFile(RUNS_FILE)).value.toString().slice(0, 4096);
		assert.ok(head.startsWith('[{"resetAt":'), 'resetAt is the first key of each run');
		assert.strictEqual(parseWorkflowRunsHead(head), undefined, 'a failed run before Reset no longer marks the workflow ticket failed');

		// selected-node reset after a whole Reset does not bring an old run back onto the canvas
		svc.resetNodes(WF, ['a']);
		assert.strictEqual(svc.getActiveRun(WF), undefined);

		const restarted = setup(fs).svc;
		assert.deepStrictEqual((await restarted.loadRunsForWorkflow(WF)).map(r => r.runId), ['run_2', 'run_1'], 'history is back after a restart');
		assert.strictEqual(restarted.getActiveRun(WF), undefined, 'but the canvas stays idle');

		// deleting after a Reset still deletes for good
		restarted.clearRuns(WF);
		await waitForFile(fs, runs => runs.length === 0);
	});

	test('a run after Reset is shown again and counts for failure as usual', () => {
		const head = JSON.stringify([{ runId: 'run_3', runNumber: 3, status: 'failed', startedAt: 3000 }, { resetAt: 2500, runId: 'run_2', status: 'failed' }]);
		assert.deepStrictEqual(parseWorkflowRunsHead(head), { status: 'failed', runNumber: 3, at: 3000 });
	});
});
