/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { Event } from '../../../../../base/common/event.js';
import { IDisposable } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { InMemoryStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import type { IEntityPersistenceService } from '../../../entityPersistence/common/entityPersistence.js';
import type { ICustomModulesService } from '../../../customModules/common/customModules.js';
import type { INotificationService } from '../../../../../platform/notification/common/notification.js';
import type { ITerminalService } from '../../../terminal/browser/terminal.js';
import type { IWorkspacesExplorerService } from '../../../workspacesExplorer/common/workspacesExplorer.js';
import type { IPathService } from '../../../../services/path/common/pathService.js';
import type { IEditorService } from '../../../../services/editor/common/editorService.js';
import type { IHumanDecisionService } from '../../common/humanDecision.js';
import type { ITicketRunActivityService } from '../../common/ticketRunActivity.js';
import type { IWorkflowExecutionRun } from '../../common/workflowExecutionModel.js';
import type { ITicketWorkflowRuntimeService } from '../../browser/ticketWorkflowRuntime.js';
import { WorkflowExecutionService } from '../../browser/workflowExecutionService.js';
import { WorkflowsManagerService } from '../../browser/workflowsManagerService.js';
import { canvasChangedSinceGenerated, computeCanvasFingerprint, ISyncFlowchartData, PythonToWorkflowParser, withCanvasFingerprint, WorkflowToPythonConverter } from '../../browser/workflowPythonSync.js';
import { parseCanvasFileText, WorkflowCanvasFileError } from '../../common/workflowCanvasFile.js';
import { clearComponentResults, dropResultsOfRemovedRuns, resultsBelongToRemovedRun, stampComponentResults } from '../../common/componentLastResults.js';
import { folderDisplayName, parseWorkflowTicketIdentity } from '../../common/savedWorkflowIdentity.js';
import { accountStorageKey } from '../../../customModules/common/anyagentAccountData.js';

const WF = 'file:///ws/wf';
const CANVAS = URI.parse('file:///ws/wf/.agents/workflow_flowchart.json');
const RUNS_FILE = URI.parse('file:///ws/wf/.agents/workflow_runs.json');

function run(runId: string, runNumber: number, startedAt: number): IWorkflowExecutionRun {
	return {
		runId, runNumber, workflowUri: WF, workflowName: 'WF', status: 'completed', mode: 'standard', visitedNodeIds: ['a'], startedAt, updatedAt: startedAt + 10,
		completedAt: startedAt + 10, contextVariables: { answer: runId }, logs: [],
		nodeStates: { a: { nodeId: 'a', nodeLabel: 'A', status: 'success', startedAt, completedAt: startedAt + 10, executedTickets: [] } }
	};
}

function canvasWithResult(runId: string | undefined): Record<string, unknown> {
	return {
		nodes: [{
			id: 'a', label: 'A', type: 'round-rect', pipeline: [{
				id: 's1', component: { id: 'c1', type: 'python', label: 'Code', pythonCode: 'x = 1', lastExecutionOutput: 'old output', lastExecutionStatus: 'success', ...(runId ? { lastResultRunId: runId } : {}) }
			}]
		}],
		links: []
	};
}

suite('CI-241: one source per workflow data', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function fileSystem(): FileService {
		const fs = store.add(new FileService(new NullLogService()));
		store.add(fs.registerProvider(Schemas.file, store.add(new InMemoryFileSystemProvider())));
		return fs;
	}

	function engine(fs: FileService, snapshotCanvas?: string) {
		const stub = <T>(): T => new Proxy({}, { get: (_t, p) => p === 'then' ? undefined : () => undefined }) as T;
		const ticketRuntime = { ...stub<object>(), cancelAllActiveOperations: async () => 0 } as unknown as ITicketWorkflowRuntimeService;
		const pathService = { userHome: () => URI.parse('file:///home') } as unknown as IPathService;
		// an entity snapshot that still holds an (older) canvas copy: it must never be used
		const entity = { getSnapshot: () => snapshotCanvas ? { customMetadata: { flowchartJson: snapshotCanvas } } : undefined } as unknown as IEntityPersistenceService;
		const svc = new WorkflowExecutionService(
			entity, fs, new NullLogService(), stub<INotificationService>(), ticketRuntime,
			stub<ITerminalService>(), store.add(new InMemoryStorageService()), stub<IWorkspacesExplorerService>(), pathService, stub<ICustomModulesService>(),
			stub<IHumanDecisionService>(), undefined as unknown as ITicketRunActivityService
		);
		store.add((svc as unknown as { _runRecording: IDisposable })._runRecording);
		(svc as unknown as { _shutdownPythonKernel(): Promise<void> })._shutdownPythonKernel = async () => { };
		return svc;
	}

	async function waitFor<T>(read: () => Promise<T>, check: (v: T) => boolean, what: string): Promise<T> {
		let last: T | undefined;
		for (let i = 0; i < 300; i++) {
			try {
				last = await read();
				if (check(last)) {
					return last;
				}
			} catch { }
			await new Promise(r => setTimeout(r, 10));
		}
		assert.fail(`${what} never matched; last: ${JSON.stringify(last)?.slice(0, 300)}`);
	}

	const readJson = (fs: FileService, uri: URI) => async () => JSON.parse((await fs.readFile(uri)).value.toString());
	type Loader = { _loadFlowchartData(uri: string, options?: { initialData?: unknown }): Promise<{ nodes: { id: string }[] } | undefined> };

	// 1. canvas file vs in-memory snapshot
	test('1a: a broken canvas file stops the run with a plain sentence and the original error; the snapshot copy is not used', async () => {
		const fs = fileSystem();
		await fs.writeFile(CANVAS, VSBuffer.fromString('{"nodes": [ {"id": "a"'));
		const svc = engine(fs, JSON.stringify({ nodes: [{ id: 'old' }], links: [] }));
		await assert.rejects(svc.executeWorkflow(WF), (err: Error) => {
			assert.ok(err instanceof WorkflowCanvasFileError, String(err));
			assert.ok(err.message.startsWith('The workflow could not run because its canvas file could not be read: '), err.message);
			assert.ok(err.message.includes('workflow_flowchart.json'), err.message);
			assert.ok(/\nOriginal error: .+/.test(err.message), 'raw JSON error kept below the sentence');
			return true;
		});
		const io = await svc.getWorkflowIOContract(WF);
		assert.strictEqual(io.isValid, false);
		assert.ok(io.errors[0].includes('Original error:'), io.errors[0]);
	});

	test('1b: a canvas file without "nodes" is an error too; a missing file is no canvas (never the snapshot)', async () => {
		const fs = fileSystem();
		const svc = engine(fs, JSON.stringify({ nodes: [{ id: 'old' }], links: [] }));
		assert.strictEqual(await (svc as unknown as Loader)._loadFlowchartData(WF), undefined, 'no file: no canvas (the old snapshot copy is not run)');
		await fs.writeFile(CANVAS, VSBuffer.fromString('{"links": []}'));
		await assert.rejects((svc as unknown as Loader)._loadFlowchartData(WF), /has no "nodes" list/);
	});

	test('1c: the open editor canvas (passed as initialData) is the live copy and wins over the file', async () => {
		const fs = fileSystem();
		await fs.writeFile(CANVAS, VSBuffer.fromString('not json'));
		const svc = engine(fs);
		const data = await (svc as unknown as Loader)._loadFlowchartData(WF, { initialData: { nodes: [{ id: 'live', pipeline: [] }], links: [] } });
		assert.deepStrictEqual(data?.nodes.map(n => n.id), ['live']);
		await fs.writeFile(CANVAS, VSBuffer.fromString(JSON.stringify({ nodes: [{ id: 'file' }], connections: [{ id: 'l' }] })));
		assert.deepStrictEqual((await (svc as unknown as Loader)._loadFlowchartData(WF))?.nodes.map(n => n.id), ['file']);
	});

	test('1d: parseCanvasFileText reads nodes / connections and the older embedded flowchartJson form', () => {
		assert.deepStrictEqual(parseCanvasFileText('{"nodes":[{"id":"a"}],"edges":[{"id":"e"}]}', 'f').links, [{ id: 'e' }]);
		assert.deepStrictEqual(parseCanvasFileText(JSON.stringify({ customMetadata: { flowchartJson: JSON.stringify({ nodes: [{ id: 'x' }], links: [] }) } }), 'f').nodes, [{ id: 'x' }]);
		assert.throws(() => parseCanvasFileText('[1,2]', '/p/f.json'), (e: WorkflowCanvasFileError) => e.filePath === '/p/f.json' && e.message.includes('Original error:'));
	});

	// 2. Sync to Workflow checks the canvas did not change since the Python file was made
	function canvas(code: string, x = 10): ISyncFlowchartData {
		return {
			nodes: [
				{ id: 'a', type: 'round-rect', x, y: 10, width: 100, height: 50, label: 'Step A', pipeline: [{ id: 'p1', type: 'python', code, expression: code } as never] },
				{ id: 'b', type: 'round-rect', x: 300, y: 10, width: 100, height: 50, label: 'Step B' }
			],
			links: [{ id: 'l1', from: 'a', to: 'b', style: 'arrow-single' }]
		} as unknown as ISyncFlowchartData;
	}

	test('2a: the Python file records the canvas; unchanged canvas syncs, a moved component still syncs', () => {
		const data = canvas('x = 1');
		const py = WorkflowToPythonConverter.convertWorkflowToPython(data, { workflowId: 'WF-1', workflowName: 'WF', workflowUri: WF });
		const parsed = PythonToWorkflowParser.parseWorkflowPythonFile(py);
		assert.strictEqual(parsed.canvasFingerprint, computeCanvasFingerprint(data));
		assert.ok(!parsed.nodes.some(n => n.code.includes('CANVAS_FINGERPRINT')), 'the header line never becomes node code');
		assert.strictEqual(canvasChangedSinceGenerated(parsed.canvasFingerprint, data), undefined);
		assert.strictEqual(canvasChangedSinceGenerated(parsed.canvasFingerprint, canvas('x = 1', 500)), undefined, 'moving a component does not block');
	});

	test('2b: a canvas edited after the Python file was made is refused (newer canvas edits are not overwritten)', () => {
		const py = WorkflowToPythonConverter.convertWorkflowToPython(canvas('x = 1'), { workflowUri: WF });
		const recorded = PythonToWorkflowParser.parseWorkflowPythonFile(py).canvasFingerprint;
		const edited = canvas('x = 2  # edited on the canvas');
		const why = canvasChangedSinceGenerated(recorded, edited);
		assert.ok(why?.startsWith('Sync to Workflow stopped: the canvas changed after this Python file was made'), why);
		const renamed = canvas('x = 1');
		renamed.nodes[1].label = 'Renamed by AI';
		assert.ok(canvasChangedSinceGenerated(recorded, renamed), 'a renamed component counts as a change');
		assert.ok(canvasChangedSinceGenerated(undefined, edited)?.includes('does not say which version of the canvas'), 'a file without the record is not trusted');
	});

	test('2c: after a sync the file gets the new canvas fingerprint (also added to an older file)', () => {
		const py = WorkflowToPythonConverter.convertWorkflowToPython(canvas('x = 1'), { workflowUri: WF });
		const updated = withCanvasFingerprint(py, 'abc123');
		assert.strictEqual(PythonToWorkflowParser.parseWorkflowPythonFile(updated).canvasFingerprint, 'abc123');
		const older = py.replace(/^# CANVAS_FINGERPRINT:.*\n/m, '');
		assert.strictEqual(PythonToWorkflowParser.parseWorkflowPythonFile(older).canvasFingerprint, undefined);
		assert.strictEqual(PythonToWorkflowParser.parseWorkflowPythonFile(withCanvasFingerprint(older, 'f00')).canvasFingerprint, 'f00');
	});

	// 3. the old account-folder copy of the runs
	test('3a: runs only in the old account-folder copy are not loaded; clearing also empties that copy', async () => {
		const fs = fileSystem();
		const svc = engine(fs);
		const legacy = (svc as unknown as { _legacyRunsCopyUri(u: string): URI })._legacyRunsCopyUri(WF);
		await fs.writeFile(legacy, VSBuffer.fromString(JSON.stringify([run('run_old', 1, 1000)])));
		assert.deepStrictEqual(await svc.loadRunsForWorkflow(WF), [], 'the left-behind copy is never read');

		await fs.writeFile(RUNS_FILE, VSBuffer.fromString(JSON.stringify([run('run_2', 2, 2000), run('run_1', 1, 1000)])));
		const svc2 = engine(fs);
		assert.strictEqual((await svc2.loadRunsForWorkflow(WF)).length, 2);
		svc2.clearRuns(WF);
		await waitFor(readJson(fs, RUNS_FILE), (r: unknown[]) => r.length === 0, 'workflow_runs.json');
		await waitFor(readJson(fs, legacy), (r: unknown[]) => r.length === 0, 'the old copy');
		const restarted = engine(fs);
		assert.deepStrictEqual(await restarted.loadRunsForWorkflow(WF), [], 'cleared runs do not come back after a restart');
	});

	// 4. component last results in the canvas file are derived from the run records
	test('4a: results are marked with their run and dropped only when the user removes that run (or all runs)', () => {
		const data = canvasWithResult(undefined);
		const comp = () => (data.nodes as { pipeline: { component: Record<string, unknown> }[] }[])[0].pipeline[0].component;
		stampComponentResults((data.nodes as unknown[])[0], 'run_1');
		assert.strictEqual(comp().lastResultRunId, 'run_1');
		assert.ok(!resultsBelongToRemovedRun(comp(), new Set(['run_2'])));
		assert.strictEqual(dropResultsOfRemovedRuns(data, new Set(['run_2'])), 0, 'deleting another run keeps it');
		assert.strictEqual(dropResultsOfRemovedRuns(data, new Set(['run_1'])), 1, 'deleting its run drops it');
		assert.strictEqual(comp().lastExecutionOutput, undefined);
		assert.strictEqual(comp().lastResultRunId, undefined);
		assert.strictEqual(comp().pythonCode, 'x = 1', 'settings stay');

		const legacy = canvasWithResult(undefined);
		assert.strictEqual(dropResultsOfRemovedRuns(legacy, new Set(['run_9'])), 0, 'older unmarked results stay when one run is deleted');
		assert.strictEqual(dropResultsOfRemovedRuns(legacy, 'all'), 1, 'and go on Clear All / Reset');
		const c = { lastExecutionOutput: 1, httpResponseBody: 'b', structuredData: {}, label: 'L' };
		assert.ok(clearComponentResults(c));
		assert.deepStrictEqual(c, { label: 'L' });
	});

	test('4b: a result from run #1 survives 9+ later runs of other components (run #1 aged out of the kept history)', async () => {
		const fs = fileSystem();
		// run #1 produced the result; runs #2..#10 ran other components; only the last 8 runs are kept
		const later = Array.from({ length: 9 }, (_, i) => run(`run_${i + 2}`, i + 2, 2000 + i * 100)).reverse();
		await fs.writeFile(RUNS_FILE, VSBuffer.fromString(JSON.stringify(later)));
		await fs.writeFile(CANVAS, VSBuffer.fromString(JSON.stringify(canvasWithResult('run_1'))));
		const svc = engine(fs);
		assert.ok(!(await svc.loadRunsForWorkflow(WF)).some(r => r.runId === 'run_1'), 'run #1 is not in the history any more');
		await svc.persistRunsForWorkflow(WF);
		svc.deleteRun('run_5');
		await new Promise(r => setTimeout(r, 80));
		const comp = (await readJson(fs, CANVAS)()).nodes[0].pipeline[0].component;
		assert.strictEqual(comp.lastExecutionOutput, 'old output', 'the card keeps its output');
		assert.strictEqual(comp.lastResultRunId, 'run_1');
	});

	test('4c: Delete of its run, then Clear All / Reset without an open canvas remove results from the canvas file', async () => {
		const fs = fileSystem();
		await fs.writeFile(RUNS_FILE, VSBuffer.fromString(JSON.stringify([run('run_2', 2, 2000), run('run_1', 1, 1000)])));
		await fs.writeFile(CANVAS, VSBuffer.fromString(JSON.stringify(canvasWithResult('run_1'))));
		const svc = engine(fs);
		await svc.loadRunsForWorkflow(WF);
		const removed: unknown[] = [];
		store.add(svc.onDidRemoveRuns(e => removed.push(e)));
		type Canvas = { nodes: { pipeline: { component: Record<string, unknown> }[] }[] };
		const out = (c: Canvas) => c.nodes[0].pipeline[0].component.lastExecutionOutput;

		svc.deleteRun('run_2');
		await new Promise(r => setTimeout(r, 50));
		assert.strictEqual(out(await readJson(fs, CANVAS)()), 'old output', 'deleting another run keeps it');
		svc.deleteRun('run_1');
		await waitFor(readJson(fs, CANVAS), (c: Canvas) => out(c) === undefined, 'result of the deleted run gone');

		await fs.writeFile(CANVAS, VSBuffer.fromString(JSON.stringify(canvasWithResult('run_aged'))));
		svc.resetWorkflow(WF);
		const after = await waitFor(readJson(fs, CANVAS), (c: Canvas) => out(c) === undefined, 'Reset clears every result');
		assert.strictEqual(after.nodes[0].pipeline[0].component.pythonCode, 'x = 1');

		await fs.writeFile(CANVAS, VSBuffer.fromString(JSON.stringify(canvasWithResult(undefined))));
		svc.clearRuns(WF);
		await waitFor(readJson(fs, CANVAS), (c: Canvas) => out(c) === undefined, 'Clear All clears every result');
		assert.deepStrictEqual(removed, [{ workflowUri: WF, runIds: ['run_2'] }, { workflowUri: WF, runIds: ['run_1'] }, { workflowUri: WF }, { workflowUri: WF }], 'an open canvas is told which runs');
	});

	// 5. saved workflows list: names from the workflow ticket files
	test('5a: ticket identity is read from ticket.md / README.md (indented card lines are not the ticket\'s)', () => {
		const id = parseWorkflowTicketIdentity('- **Ticket ID**: WF-7\n- **Title**: Old title\n  - **Title**: a card', '# Heading\n- **Title**: New title\n- **Description**: Line one\n');
		assert.deepStrictEqual(id, { ticketId: 'WF-7', title: 'New title', description: 'Line one' });
		assert.deepStrictEqual(parseWorkflowTicketIdentity(undefined, undefined), {});
		assert.strictEqual(folderDisplayName(URI.parse('file:///a/My%20Flow')), 'My Flow');
	});

	test('5b: the Workflows list shows the name from the files, not the stored copy; storage keeps only the location', async () => {
		const fs = fileSystem();
		const folder = URI.parse('file:///elsewhere/flow_a');
		await fs.writeFile(URI.joinPath(folder, '.agents', 'ticket.md'), VSBuffer.fromString('- **Ticket ID**: FLOW-1\n- **Title**: Renamed title\n'));
		await fs.writeFile(URI.joinPath(folder, '.agents', 'README.md'), VSBuffer.fromString('- **Description**: From the file\n'));
		const storage = store.add(new InMemoryStorageService());
		storage.store('workflowsManager.savedWorkflows', JSON.stringify([{ uri: folder.toString(), name: 'Stale name', description: 'Stale description', belongsToWorkspaceName: 'Stale WS' }]), StorageScope.PROFILE, StorageTarget.USER);
		const editorService = { getEditors: () => [], onDidActiveEditorChange: Event.None } as unknown as IEditorService;
		const entity = { onDidChangeSnapshots: Event.None } as unknown as IEntityPersistenceService;
		const explorer = { onDidChangeWorkspaces: Event.None, getWorkspaces: async () => [], getMetadataSnapshot: () => undefined, findWorkspaceRootUri: async (u: URI) => u } as unknown as IWorkspacesExplorerService;
		const svc = store.add(new WorkflowsManagerService(fs, storage, editorService, entity, explorer));
		const list = await svc.getWorkflows();
		assert.strictEqual(list.length, 1);
		assert.strictEqual(list[0].name, 'flow_a');
		assert.strictEqual(list[0].ticketId, 'FLOW-1');
		assert.strictEqual(list[0].title, 'Renamed title');
		assert.strictEqual(list[0].description, 'From the file');
		assert.strictEqual(list[0].belongsToWorkspaceName, '');
		await svc.saveWorkflow({ uri: URI.parse('file:///elsewhere/flow_b').toString(), name: 'Never stored' });
		const raw = storage.get(accountStorageKey('workflowsManager.savedWorkflows', storage), StorageScope.PROFILE, '');
		assert.ok(raw.includes('flow_b'), raw);
		assert.ok(!raw.includes('Never stored') && !raw.includes('Stale name'), `only locations are stored: ${raw}`);
	});
});
