/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { DisposableStore, IDisposable } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { InMemoryStorageService } from '../../../../../platform/storage/common/storage.js';
import { IPathService } from '../../../../services/path/common/pathService.js';
import { IIntentTimeline } from '../../../aiAgent/common/intentPlan.js';
import { applyDelivery } from '../../../aiAgent/common/deliveryState.js';
import { ICustomModulesService } from '../../../customModules/common/customModules.js';
import { IEntityPersistenceService } from '../../../entityPersistence/common/entityPersistence.js';
import { ITerminalService } from '../../../terminal/browser/terminal.js';
import { flushTicketChangeRecorder } from '../../../workspacesExplorer/browser/ticketChangeRecorder.js';
import { ticketChangeCoalescer } from '../../../workspacesExplorer/common/ticketChangeLog.js';
import { buildTicketStatusInfo } from '../../../workspacesExplorer/common/templateStatuses.js';
import { readTicketStatus } from '../../../workspacesExplorer/common/workspaceLifecycle.js';
import { IWorkspacesExplorerService } from '../../../workspacesExplorer/common/workspacesExplorer.js';
import type { IHumanDecisionService } from '../../common/humanDecision.js';
import type { ITicketRunActivityService } from '../../common/ticketRunActivity.js';
import { TicketWorkflowRuntime } from '../../browser/ticketWorkflowRuntime.js';
import { WorkflowExecutionService } from '../../browser/workflowExecutionService.js';
import { carriedOpenWork } from '../../common/runCompletionStatus.js';

/*
 * CI-252: "On successful run, set status to: Done" is not applied when an AI Agent card of the run finished with work
 * that is not done or not checked; "On unsuccessful run" is not applied either. A ticket run, a run of one card, a
 * workflow with the card in a node, and a workflow that runs such a ticket. The real runtime and engine; only the card's
 * own run is replaced.
 */
const ROOT = URI.file('/ws');
const LABEL = 'Builder';
const CARD = { id: 'ai_agent_1', label: LABEL, type: 'ai_agent', agentGoal: 'Build it.', agentTools: [] };
type End = 'done' | 'unchecked' | 'leftOut' | 'failed';

suite('CI-252 the status after a run with work that is not done or not checked', () => {
	const disposables = new DisposableStore();
	let fileService: FileService;
	let runtime: TicketWorkflowRuntime;
	let explorer: IWorkspacesExplorerService;
	/** How the card's next runs end (the last one repeats). */
	let ends: End[];
	const said: string[] = [];

	function record(end: End) {
		const intent: IIntentTimeline = { kind: 'work', source: 'model', items: [{ n: 1, title: 'Open it', doneWhen: 'it opens', output: 'change', state: 'answered' }, { n: 2, title: 'Test it', doneWhen: 'it passes', output: 'change', state: 'answered' }], order: [1, 2], entries: [], ended: true } as unknown as IIntentTimeline;
		applyDelivery(intent, { unchecked: end === 'unchecked' ? [{ n: 1, missing: 'open it' }] : [], leftOut: end === 'leftOut' ? ['zoom'] : [], tests: [] });
		return { output: 'It is built.', stopReason: end === 'failed' ? 'error' : 'done', steps: 1, toolCalls: 1, trace: [], notices: [], changes: [], usage: { input: 1, output: 1 }, model: 'm', provider: 'p', lastExecuted: new Date().toISOString(), intent };
	}

	setup(async () => {
		ticketChangeCoalescer.clear();
		said.length = 0;
		ends = ['done'];
		fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider(Schemas.file, disposables.add(new InMemoryFileSystemProvider())));
		await fileService.writeFile(URI.joinPath(ROOT, '.agents', 'ticket.md'), VSBuffer.fromString('# WS\n\n- **Ticket Type**: Workspace\n- **Status**: Todo\n'));
		const lifecycle = buildTicketStatusInfo([['Todo', 'Todo'], ['In Progress', 'In Progress'], ['Done', 'Done'], ['Blocked', 'Blocked']].map(([label, category]) => ({ label, category })));
		const known: Record<string, unknown> = {
			findWorkspaceRootUri: async () => ROOT, getWorkspaces: async () => [], getStatusInfoForTicket: async () => lifecycle,
			setEntityStatus: async (folder: URI, status: string) => fileService.writeFile(md(folder), VSBuffer.fromString((await text(md(folder))).replace(/- \*\*Status\*\*: .*/, `- **Status**: ${status}`)))
		};
		explorer = new Proxy(known, { get: (t, k) => k === 'then' ? undefined : t[String(k)] ?? (() => undefined) }) as unknown as IWorkspacesExplorerService;
		const instantiation = { invokeFunction: () => { throw new Error('service not available in the test'); } } as unknown as IInstantiationService;
		const entity = { getAllSnapshots: () => [], getSnapshot: () => undefined, saveSnapshot: async () => { } } as unknown as IEntityPersistenceService;
		const customModules = { getCustomModules: async () => [], getGlobalEntityTypeDir: () => URI.file('/home/.anyagent/entity_type') } as unknown as ICustomModulesService;
		runtime = new TicketWorkflowRuntime(entity, customModules, fileService, instantiation, new NullLogService(), explorer, {} as ITerminalService);
		(runtime as unknown as { _runAiAgentField(): Promise<unknown> })._runAiAgentField = async () => {
			const end = ends.length > 1 ? ends.shift()! : ends[0];
			const r = record(end);
			return { output: r.output, record: r, ticketValue: r, ...(end === 'failed' ? { error: 'it broke' } : {}) };
		};
	});
	teardown(() => {
		ticketChangeCoalescer.clear();
		disposables.clear();
	});
	ensureNoDisposablesAreLeakedInTestSuite();

	const md = (folder: URI) => URI.joinPath(folder, '.agents', 'ticket.md');
	const text = async (uri: URI) => (await fileService.readFile(uri)).value.toString();
	const statusOf = async (folder: URI) => readTicketStatus(await text(md(folder)));

	async function ticket(id: string): Promise<URI> {
		const folder = URI.joinPath(ROOT, id);
		await fileService.writeFile(URI.joinPath(folder, '.agents', 'freestyle_schema.json'), VSBuffer.fromString(JSON.stringify({ id: 'freestyle', name: 'Freestyle', color: '#2dd4bf', fields: [CARD] })));
		await fileService.writeFile(md(folder), VSBuffer.fromString(`# ${id}\n\n## Overview\n\n- **Ticket ID**: ${id}\n- **Ticket Type**: freestyle\n\n### Self Defined Data (If any)\n- **Self Defined Data Structure**: None\n- **Self Defined Data Value**: None\n\n- **Status**: In Progress\n- **Priority**: Medium\n`));
		return folder;
	}
	async function runTicket(end: End, onlyFieldId?: string) {
		ends = [end];
		const folder = await ticket(`T-${end}${onlyFieldId ? '-card' : ''}`);
		const result = await runtime.runTicket({ workspaceUri: ROOT, ticketIdOrPath: folder.fsPath, runBy: 'User', ...(onlyFieldId ? { onlyFieldId } : {}) });
		await flushTicketChangeRecorder();
		return { result, status: await statusOf(folder), folder };
	}

	test('ticket run: Done only when all is done and checked; a failed run is still Blocked', async () => {
		const seen: Record<string, string | undefined> = {};
		for (const end of ['done', 'unchecked', 'leftOut', 'failed'] as const) {
			seen[end] = (await runTicket(end)).status;
		}
		assert.deepStrictEqual(seen, { done: 'Done', unchecked: 'In Progress', leftOut: 'In Progress', failed: 'Blocked' });
		const { result, folder } = await runTicket('leftOut');
		const note = 'Status not changed: not all of the work is done or checked ("Builder": Finished, not all done).';
		assert.strictEqual(result.statusNote, note);
		assert.strictEqual(result.success, true, 'no failure');
		const logs = (await fileService.resolve(URI.joinPath(folder, '.agents', 'Worklogs'))).children ?? [];
		assert.ok((await Promise.all(logs.map(f => text(f.resource)))).some(t => t.includes(`Completed. ${note}`)), 'the work log says it');
	});

	test('a run of one card never changes the status', async () => {
		assert.deepStrictEqual([(await runTicket('done', CARD.id)).status, (await runTicket('unchecked', CARD.id)).status], ['In Progress', 'In Progress']);
	});

	/** A workflow ticket start -> nodes -> end on the real engine. */
	async function runWorkflow(id: string, nodes: { id: string; pipeline: unknown[] }[], links: { from: string; to: string; condition?: string }[]) {
		const folder = URI.joinPath(ROOT, id);
		await fileService.writeFile(md(folder), VSBuffer.fromString(`# ${id}\n\n- **Ticket ID**: ${id}\n- **Ticket Type**: workflow\n- **Status**: In Progress\n`));
		const stub = <T>(): T => new Proxy({}, { get: (_t, p) => p === 'then' ? undefined : () => undefined }) as T;
		const notify = { info: (m: string) => { said.push(m); }, warn: () => { }, error: (m: string) => { said.push(m); } } as unknown as INotificationService;
		const svc = new WorkflowExecutionService(
			stub<IEntityPersistenceService>(), fileService, new NullLogService(), notify, runtime,
			stub<ITerminalService>(), disposables.add(new InMemoryStorageService()), explorer, stub<IPathService>(), { getCustomModules: async () => [] } as unknown as ICustomModulesService,
			stub<IHumanDecisionService>(), undefined as unknown as ITicketRunActivityService
		);
		disposables.add((svc as unknown as { _runRecording: IDisposable })._runRecording);
		const engine = svc as unknown as { _startPythonKernel(): Promise<void>; _shutdownPythonKernel(): Promise<void>; _persistAndNotifyNodeComponents(): Promise<void>; _schedulePersist(uri: string): void; _subWorkflowFileListener?: IDisposable };
		engine._startPythonKernel = async () => { };
		engine._shutdownPythonKernel = async () => { };
		engine._persistAndNotifyNodeComponents = async () => { };
		engine._schedulePersist = () => { };
		try {
			const box = (n: string, type: string) => ({ id: n, label: n, type, x: 0, y: 0, width: 100, height: 60 });
			const run = await svc.executeWorkflow(folder.toString(), {
				fullSpeed: true,
				initialData: { nodes: [box('start', 'circle'), ...nodes.map(n => ({ ...box(n.id, 'round-rect'), pipeline: n.pipeline })), box('end', 'circle')], links: links.map((l, i) => ({ id: `l${i}`, ...l, ...(l.condition ? { label: l.condition } : {}) })) } as never
			});
			await svc.whenRunEnded(run.runId);
			await flushTicketChangeRecorder();
			return { run, status: await statusOf(folder) };
		} finally {
			engine._subWorkflowFileListener?.dispose();
		}
	}
	const agentStep = { id: 's1', type: 'component', component: CARD };
	const line = [{ from: 'start', to: 'build' }, { from: 'build', to: 'end' }];

	test('workflow run: the card in a node, and a ticket with such a card', async () => {
		const seen: Record<string, string | undefined> = {};
		for (const end of ['done', 'unchecked', 'leftOut', 'failed'] as const) {
			ends = [end];
			const { run, status } = await runWorkflow(`W-${end}`, [{ id: 'build', pipeline: [agentStep] }], line);
			seen[end] = status;
			assert.strictEqual(run.status, end === 'failed' ? 'failed' : 'completed', run.error);
			const statusLine = run.logs.map(x => x.message).find(m => m.startsWith('Status after run:'));
			assert.strictEqual(/not all of the work is done or checked: "Builder": (Finished, not all done|Done conditionally)/.test(statusLine ?? ''), end === 'unchecked' || end === 'leftOut', statusLine);
			assert.strictEqual(said.at(-1)?.includes('completed successfully'), end === 'done', said.at(-1));
		}
		assert.deepStrictEqual(seen, { done: 'Done', unchecked: 'In Progress', leftOut: 'In Progress', failed: 'Blocked' });
		ends = ['leftOut'];
		const folder = await ticket('T-in-flow');
		const viaTicket = await runWorkflow('W-ticket', [{ id: 'build', pipeline: [{ id: 's1', type: 'run_ticket', ticketName: 'T-in-flow', ticketUri: folder.toString() }] }], line);
		assert.deepStrictEqual([viaTicket.run.status, viaTicket.status, await statusOf(folder)], ['completed', 'In Progress', 'In Progress']);
	});

	test('workflow run: a later round that finishes its work settles it; "Run from here" keeps what an earlier node left open', async () => {
		ends = ['leftOut', 'done'];
		const twice = await runWorkflow('W-twice', [{ id: 'build', pipeline: [agentStep, { ...agentStep }] }], line);
		assert.deepStrictEqual([twice.run.openWork, twice.status], [undefined, 'Done']);
		assert.deepStrictEqual(carriedOpenWork({ openWork: { 'a#s1': 'x', 'b#s1': 'y' } }, new Set(['b'])), { openWork: { 'a#s1': 'x' } });
		assert.deepStrictEqual(carriedOpenWork({ openWork: { 'b#s1': 'y' } }, new Set(['b'])), {});
	});
});
