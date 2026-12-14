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
import { componentTypeTag } from '../../../customModules/common/componentRegistry.js';
import type { INotificationService } from '../../../../../platform/notification/common/notification.js';
import type { ITerminalService } from '../../../terminal/browser/terminal.js';
import type { IWorkspacesExplorerService } from '../../../workspacesExplorer/common/workspacesExplorer.js';
import type { IPathService } from '../../../../services/path/common/pathService.js';
import type { IHumanDecisionService } from '../../common/humanDecision.js';
import type { ITicketRunActivityService } from '../../common/ticketRunActivity.js';
import type { IWorkflowExecutionRun, IWorkflowLogEntry, IWorkflowNodeExecutionState } from '../../common/workflowExecutionModel.js';
import { detectBackEdges, isBackEdge, mustDrainBeforeStart, reachableFrom } from '../../common/workflowScheduling.js';
import type { ITicketWorkflowRuntimeService } from '../../browser/ticketWorkflowRuntime.js';
import { WorkflowExecutionService } from '../../browser/workflowExecutionService.js';

/** The shape of FINDJ-3816 "Job Group Key to JD View List" (CI-102), node ids optionally namespaced like a Sub-Workflow run. */
function findj3816Shape(ns = '') {
	const id = (s: string) => ns + s;
	const l = (from: string, to: string, condition?: string) => ({ id: `${ns}l_${from}_${to}`, from: id(from), to: id(to), ...(condition ? { condition, label: condition } : {}) });
	const nodeIds = ['input', 'start', 'sync', 'existing', 'raw', 'search', 'urls', 'decision', 'prep', 'join', 'clean', 'end'].map(id);
	const links = [
		l('input', 'start'), l('start', 'sync'), l('start', 'existing'), l('start', 'raw'), l('raw', 'search'), l('search', 'urls'),
		l('urls', 'decision'),
		l('decision', 'urls', 'start_offset < start_offset_max'),
		l('decision', 'prep', 'current_job_idx < len(my_positions) - 1 and start_offset >= start_offset_max'),
		l('prep', 'urls'),
		l('decision', 'clean', 'current_job_idx == len(my_positions) - 1 and start_offset >= start_offset_max'),
		l('sync', 'join'), l('existing', 'join'), l('join', 'clean'), l('clean', 'end')
	];
	return { id, nodeIds, links };
}

suite('Workflow parallel scheduling (CI-102)', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	for (const ns of ['', 'ci102_parallel_loop__']) {
		const label = ns ? 'in a Sub-Workflow namespace' : 'top-level ids';
		test(`loop-back edges are found from the Input entry (${label})`, () => {
			const { id, nodeIds, links } = findj3816Shape(ns);
			const back = detectBackEdges(nodeIds, links, id('input'));
			const backLinks = links.filter(l => isBackEdge(back, l)).map(l => `${l.from}->${l.to}`).sort();
			assert.deepStrictEqual(backLinks, [`${id('decision')}->${id('urls')}`, `${id('prep')}->${id('urls')}`].sort());
			assert.ok(!isBackEdge(back, links.find(l => l.from === id('search'))!), 'Search -> URLs is the forward entry into the loop');
		});

		test(`the loop node does not wait for an unrelated slow branch, only for nodes that feed it (${label})`, () => {
			const { id, nodeIds, links } = findj3816Shape(ns);
			const backEdges = detectBackEdges(nodeIds, links, id('input'));
			const state = (running: string[], generation: number, currentDrainedGeneration: number) => ({ links, backEdges, generation, currentDrainedGeneration, runningNodeIds: running.map(id) });
			// first entry through Search -> URLs while Sync (slow ticket / HTTP) and Existing are still running
			assert.strictEqual(mustDrainBeforeStart(id('urls'), state(['sync', 'existing'], 1, 1)), false);
			// a new iteration (generation 2) while Sync still runs: still not blocked
			assert.strictEqual(mustDrainBeforeStart(id('urls'), state(['sync'], 2, 1)), false);
			// a node of the same loop is still running: the iteration waits for it
			assert.strictEqual(mustDrainBeforeStart(id('urls'), state(['sync', 'prep'], 2, 1)), true);
			assert.strictEqual(mustDrainBeforeStart(id('urls'), state(['decision'], 3, 2)), true);
			// a node feeding the loop (Search) is still running: wait
			assert.strictEqual(mustDrainBeforeStart(id('urls'), state(['search'], 1, 1)), true);
			// an ordinary node of the current generation never waits
			assert.strictEqual(mustDrainBeforeStart(id('join'), state(['urls', 'sync'], 1, 1)), false);
			assert.ok(reachableFrom(links, id('sync')).has(id('clean')) && !reachableFrom(links, id('sync')).has(id('urls')));
		});
	}

	test('parallel pipelines: the loop runs while a slow branch runs, logs stay with their node, the join runs once (real engine)', async () => {
		const { id, links } = findj3816Shape();
		const node = (nid: string, label: string, type = 'round-rect') => ({ id: nid, label, type, x: 0, y: 0, width: 100, height: 60 });
		const data = {
			nodes: [
				node('input', 'Input'), node('start', 'Start', 'circle'), node('sync', 'Sync Status'),
				{ ...node('existing', 'Existing Jobs'), pipeline: [{ id: 'st_marker', type: 'component', label: 'Existing Marker', component: { id: 'existing_marker', label: 'Existing Marker', type: 'text', defaultContent: 'x', outputVariableName: 'existing_marker' } }] },
				node('raw', 'Resume Raw'), node('search', 'Search'), node('urls', 'Job URLs'), node('decision', 'Decision', 'diamond'),
				node('prep', 'Prepare Next'), node('join', 'Join'), node('clean', 'Clean'), node('end', 'End', 'circle')
			],
			links
		};

		const fileService = store.add(new FileService(new NullLogService()));
		store.add(fileService.registerProvider(Schemas.file, store.add(new InMemoryFileSystemProvider())));
		const stub = <T>(): T => new Proxy({}, { get: (_t, p) => p === 'then' ? undefined : () => undefined }) as T;
		// a component card of a node pipeline runs through the ticket runtime: it just succeeds here
		const ticketRuntime = { ...stub<object>(), executeNodeComponent: async () => ({ status: 'success', output: 'x', durationMs: 1 }) } as unknown as ITicketWorkflowRuntimeService;
		const svc = new WorkflowExecutionService(
			stub<IEntityPersistenceService>(), fileService, new NullLogService(), stub<INotificationService>(), ticketRuntime,
			stub<ITerminalService>(), store.add(new InMemoryStorageService()), stub<IWorkspacesExplorerService>(), stub<IPathService>(), stub<ICustomModulesService>(),
			stub<IHumanDecisionService>(), undefined as unknown as ITicketRunActivityService
		);

		// The nodes' own work is faked (no Python kernel); Existing then runs its REAL pipeline (a text card) after the
		// nodes started later have become the run's "current node".
		const engine = svc as unknown as {
			_startPythonKernel(): Promise<void>;
			_shutdownPythonKernel(): Promise<void>;
			_executeNode(run: IWorkflowExecutionRun, n: { id: string }, s: IWorkflowNodeExecutionState, p?: unknown): Promise<void>;
			_schedulePersist(uri: string): void;
		};
		store.add((svc as unknown as { _runRecording: IDisposable })._runRecording);
		const realExecuteNode = engine._executeNode.bind(svc);
		const delay = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
		let syncDone = false;
		const urlsRunsBeforeSyncDone: boolean[] = [];
		engine._startPythonKernel = async () => { };
		engine._shutdownPythonKernel = async () => { };
		engine._schedulePersist = () => { };
		engine._executeNode = async (run, n, s, p) => {
			const v = run.contextVariables;
			switch (n.id) {
				case 'sync': await delay(400); syncDone = true; return;
				case 'existing': await delay(60); return realExecuteNode(run, n, s, p);
				case 'raw': v.my_positions = ['a', 'b']; return;
				case 'search': await delay(10); v.start_offset = 0; v.current_job_idx = 0; v.start_offset_max = 3; v.urls_hits = 0; return;
				case 'urls': urlsRunsBeforeSyncDone.push(!syncDone); v.start_offset = Number(v.start_offset) + 1; v.urls_hits = Number(v.urls_hits) + 1; return;
				case 'prep': v.current_job_idx = Number(v.current_job_idx) + 1; v.start_offset = 0; return;
				case 'clean': v.clean_runs = Number(v.clean_runs || 0) + 1; v.clean_after_sync = syncDone; return;
				default: return realExecuteNode(run, n, s, p);
			}
		};
		const logs: IWorkflowLogEntry[] = [];
		const listener = svc.onDidEmitLog(e => logs.push(e.log));
		try {
			const run = await svc.executeWorkflow('file:///ws/ci102_wf', { fullSpeed: true, initialData: data });
			for (let i = 0; i < 200 && run.status === 'running'; i++) {
				await delay(25);
			}
			assert.strictEqual(run.status, 'completed', run.error + ' :: ' + logs.filter(l => l.level === 'error').map(l => l.message + JSON.stringify(l.data)).join(' / '));
			assert.deepStrictEqual(urlsRunsBeforeSyncDone, [true, true, true, true, true, true], 'all 6 loop runs happen while the slow branch is still running');
			assert.strictEqual(run.contextVariables.clean_runs, 1, 'the join of the loop exit and the slow branch runs once');
			assert.strictEqual(run.contextVariables.clean_after_sync, true);
			// UI-124: step logs name a component by its display name (a 'text' card is [SINGLE-LINE INPUT], no longer [TEXT])
			const tag = componentTypeTag('text');
			const marker = logs.filter(l => l.message.includes(`Component [${tag}] 'Existing Marker'`) || l.message.includes(`[${tag}] 'Existing Marker' ->`));
			assert.deepStrictEqual(marker.map(l => l.nodeId), [id('existing'), id('existing')], 'step logs of a parallel pipeline keep their own node');
			assert.ok(!logs.some(l => l.nodeId !== id('existing') && /Existing Marker|'Existing Jobs'/.test(l.message)));
		} finally {
			listener.dispose();
			(svc as unknown as { _subWorkflowFileListener?: IDisposable })._subWorkflowFileListener?.dispose();
		}
	});
});
