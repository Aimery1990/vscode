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
import type { INotificationService } from '../../../../../platform/notification/common/notification.js';
import type { ITerminalService } from '../../../terminal/browser/terminal.js';
import type { IWorkspacesExplorerService } from '../../../workspacesExplorer/common/workspacesExplorer.js';
import type { IPathService } from '../../../../services/path/common/pathService.js';
import { aiPressRefusal, IHumanDecisionRequest, IHumanDecisionService, normalizeDecisionButtons, PendingHumanDecisions } from '../../common/humanDecision.js';
import type { ITicketRunActivityService } from '../../common/ticketRunActivity.js';
import type { IWorkflowExecutionRun, IWorkflowNodeExecutionState } from '../../common/workflowExecutionModel.js';
import { hasOutgoingLink, isMarkerNode, pickEntryNode } from '../../common/workflowFlowShape.js';
import type { ITicketWorkflowRuntimeService } from '../../browser/ticketWorkflowRuntime.js';
import { WorkflowExecutionService } from '../../browser/workflowExecutionService.js';

const delay = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const n = (id: string, label: string, type = 'round-rect', extra: Record<string, unknown> = {}) => ({ id, label, type, x: 0, y: 0, width: 100, height: 60, ...extra });
const l = (from: string, to: string) => ({ id: `l_${from}_${to}`, from, to });

/**
 * CI-117 (ANYAG-0326): no run behavior comes from words in a node title. A run waits for a person only at an Action
 * Buttons card; start, end and markers come from the shape of the flow (links and cards), not from "Start" / "End".
 */
suite('CI-117 node titles never change how a run goes', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function engine(decisions?: IHumanDecisionService) {
		const fileService = store.add(new FileService(new NullLogService()));
		store.add(fileService.registerProvider(Schemas.file, store.add(new InMemoryFileSystemProvider())));
		const stub = <T>(): T => new Proxy({}, { get: (_t, p) => p === 'then' ? undefined : () => undefined }) as T;
		const svc = new WorkflowExecutionService(
			stub<IEntityPersistenceService>(), fileService, new NullLogService(), stub<INotificationService>(), stub<ITicketWorkflowRuntimeService>(),
			stub<ITerminalService>(), store.add(new InMemoryStorageService()), stub<IWorkspacesExplorerService>(), stub<IPathService>(), stub<ICustomModulesService>(),
			decisions ?? stub<IHumanDecisionService>(), undefined as unknown as ITicketRunActivityService
		);
		store.add((svc as unknown as { _runRecording: IDisposable })._runRecording);
		const e = svc as unknown as {
			_startPythonKernel(): Promise<void>; _shutdownPythonKernel(): Promise<void>; _schedulePersist(uri: string): void; persistRunsForWorkflow(): Promise<void>;
			_subWorkflowFileListener?: IDisposable;
			_runs: Map<string, IWorkflowExecutionRun>;
			_executeNode(run: IWorkflowExecutionRun, node: unknown, state: IWorkflowNodeExecutionState): Promise<void>;
		};
		e._startPythonKernel = async () => { };
		e._shutdownPythonKernel = async () => { };
		e._schedulePersist = () => { };
		e.persistRunsForWorkflow = async () => { };
		return { svc, e };
	}

	async function runFlow(nodes: ReturnType<typeof n>[], links: ReturnType<typeof l>[]): Promise<IWorkflowExecutionRun> {
		const { svc, e } = engine();
		try {
			const run = await svc.executeWorkflow('file:///ws/ci117_wf', { fullSpeed: true, initialData: { nodes, links } });
			for (let i = 0; i < 300 && run.status === 'running'; i++) {
				await delay(10);
			}
			return run;
		} finally {
			e._subWorkflowFileListener?.dispose();
		}
	}

	test('nodes titled review / approval / human / manual run straight through (no Action Buttons card, no wait)', async () => {
		const run = await runFlow(
			[n('s', 'Start', 'circle'), n('a', 'Human review'), n('b', 'Manager approval'), n('c', 'Manual step'), n('z', 'End', 'circle')],
			[l('s', 'a'), l('a', 'b'), l('b', 'c'), l('c', 'z')]
		);
		assert.strictEqual(run.status, 'completed', run.error);
		assert.ok(['a', 'b', 'c', 'z'].every(id => run.nodeStates[id]?.status === 'success'), JSON.stringify(Object.values(run.nodeStates).map(s => [s.nodeId, s.status])));
	});

	test('a node titled "End" / "Stop" with an outgoing link does not end the branch; the run goes on', async () => {
		const run = await runFlow(
			[n('s', 'Start', 'circle'), n('stop', 'Stop'), n('end', 'End'), n('next', 'Send the report')],
			[l('s', 'stop'), l('stop', 'end'), l('end', 'next')]
		);
		assert.strictEqual(run.status, 'completed', run.error);
		assert.strictEqual(run.nodeStates['next']?.status, 'success', 'the node after "Stop" and "End" ran');
	});

	test('the run starts at the node with no incoming link, whatever the titles say', async () => {
		const run = await runFlow(
			[n('end', 'End', 'circle'), n('first', 'Debug'), n('second', 'Start')],
			[l('first', 'second'), l('second', 'end')]
		);
		assert.strictEqual(run.status, 'completed', run.error);
		assert.strictEqual(run.executionPath?.[0]?.nodeId, 'first');
	});

	test('a circle titled "Start" with cards is not skipped; an empty circle with any title only passes on', async () => {
		const { e } = engine();
		const r = { runId: 'r', workflowUri: 'file:///ws/x', workflowName: 'x', status: 'running', mode: 'standard', visitedNodeIds: [], startedAt: 1, updatedAt: 1, contextVariables: {}, logs: [], fullSpeed: true, nodeStates: {}, executionPath: [] } as unknown as IWorkflowExecutionRun;
		const state = (id: string): IWorkflowNodeExecutionState => ({ nodeId: id, nodeLabel: id, status: 'running', startedAt: 1, executedTickets: [] });
		const empty = state('m');
		await e._executeNode(r, n('m', 'Human review', 'circle'), empty);
		assert.deepStrictEqual(empty.output, { message: 'Workflow started' }, 'an empty circle, whatever its title, is a marker');
		assert.strictEqual(r.status, 'running');
		assert.strictEqual(isMarkerNode(n('s', 'Start', 'circle', { pipeline: [{ id: 'p', type: 'component' }] })), false, 'a "Start" circle with a card runs its card');
		assert.strictEqual(isMarkerNode(n('s', 'Start', 'round-rect')), false);
		assert.strictEqual(isMarkerNode(n('s', 'Anything', 'circle')), true);
	});

	test('pickEntryNode / hasOutgoingLink read only links and cards', () => {
		const nodes = [n('end', 'End', 'circle'), n('a', 'A'), n('b', 'B'), n('mk', 'Go', 'circle')];
		assert.strictEqual(pickEntryNode(nodes, [l('a', 'b'), l('b', 'end')])?.id, 'a', 'a lone circle with no links is not the start');
		assert.strictEqual(pickEntryNode(nodes, [l('a', 'end'), l('mk', 'b')])?.id, 'mk', 'two starts: the only marker circle');
		assert.strictEqual(pickEntryNode([n('x', 'Start', 'circle', { pipeline: [{}] }), n('y', 'Y')], [l('x', 'y')])?.id, 'x');
		assert.strictEqual(pickEntryNode(nodes, [l('a', 'b')], 'b')?.id, 'b', 'a named start node wins');
		assert.strictEqual(pickEntryNode([n('a', 'A'), n('b', 'B')], [l('a', 'b'), l('b', 'a')])?.id, 'a', 'a pure cycle starts at the first node');
		assert.strictEqual(hasOutgoingLink(n('end', 'End'), [l('end', 'a')]), true);
		assert.strictEqual(hasOutgoingLink(n('a', 'A'), [l('end', 'a')]), false);
	});

	test('an Action Buttons gate is the only wait; with "Let the AI press these buttons" off the AI is refused and the run keeps waiting, on: the AI press goes through', async () => {
		const pending = new PendingHumanDecisions();
		const withFallback = <T>(own: Record<string, unknown>): T => new Proxy(own, { get: (t, p) => typeof p === 'string' && Object.prototype.hasOwnProperty.call(t, p) ? t[p] : (p === 'then' ? undefined : () => undefined) }) as unknown as T;
		const decisions = withFallback<IHumanDecisionService>({
			findForWorkflowRun: (id: string) => pending.findForWorkflowRun(id),
			resolve: (id: string, input: unknown, by?: string) => pending.resolve(id, input, by),
			request: (req: IHumanDecisionRequest) => pending.add(req).promise,
			cancelForWorkflowRun: () => undefined
		});
		const { svc, e } = engine(decisions);
		const buttons = normalizeDecisionButtons([{ id: 'ok', label: 'Approve' }, { id: 'no', label: 'Reject' }]);
		for (const allowAiPress of [false, true]) {
			const runId = `g${allowAiPress}`;
			const r = { runId, workflowUri: '', workflowName: runId, status: 'waiting_human', mode: 'standard', visitedNodeIds: [], startedAt: 1, updatedAt: 1, contextVariables: {}, logs: [], fullSpeed: true, nodeStates: {}, executionPath: [] } as unknown as IWorkflowExecutionRun;
			e._runs.set(runId, r);
			const p = pending.add({ fieldId: 'f', fieldLabel: 'Release gate', buttons, workflowRunId: runId, workflowNodeId: 'gate', workflowNodeLabel: 'Ship it', allowAiPress });
			const out = await svc.resumeWorkflow(runId, { label: 'Approve' }, { ai: { who: 'AI Agent', reason: 'test' } });
			if (allowAiPress) {
				assert.strictEqual(out.resumed, true, out.resumed ? '' : out.error);
				assert.strictEqual((await p.promise)?.label, 'Approve');
			} else {
				assert.ok(!out.resumed && /Let the AI press these buttons/.test(out.error), JSON.stringify(out));
				assert.ok(pending.findForWorkflowRun(runId), 'still waiting for a person');
				assert.ok(aiPressRefusal({ fieldLabel: 'x', buttons }), 'unset = off');
				const byPerson = await svc.resumeWorkflow(runId, { label: 'Reject', by: 'User' });
				assert.strictEqual(byPerson.resumed, true, 'a person can still press it');
				assert.strictEqual((await p.promise)?.label, 'Reject');
			}
		}
	});
});
