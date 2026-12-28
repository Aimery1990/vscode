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
import { IAiRunLimit, limitsOfTicketRuns } from '../../../aiAgent/common/aiRunLimit.js';
import { DEFAULT_TICKET_STATUS_INFO } from '../../../workspacesExplorer/common/templateStatuses.js';
import { IWorkspacesExplorerService } from '../../../workspacesExplorer/common/workspacesExplorer.js';
import { noteCallersOfRun } from '../../common/runWaits.js';
import { createSubWorkflowCallChain, extendSubWorkflowCallChain, withAiCall } from '../../common/subWorkflowCallGraph.js';
import { ILiveTicketRun, ITicketRunActivityService, ITicketRunStateChange, markPlannedInBatch, ticketRunKey } from '../../common/ticketRunActivity.js';
import { TicketAutoRunner } from '../../browser/ticketAutoRunner.js';
import { ITicketRunOptions, ITicketWorkflowRuntimeService } from '../../browser/ticketWorkflowRuntime.js';

/**
 * CI-132: the runner reacts to a passed run: the waiting tickets whose switch is on and whose tickets all passed (one
 * newer than their own last run) run once, as Workflow "after <ID> finished".
 */
suite('TicketAutoRunner (CI-132)', () => {
	const disposables = new DisposableStore();
	let fileService: FileService;
	let runner: TicketAutoRunner;
	let onState: Emitter<ITicketRunStateChange>;
	let started: ITicketRunOptions[];
	let live: Set<string>;
	const wsA = URI.from({ scheme: Schemas.inMemory, path: '/a' });
	const wsB = URI.from({ scheme: Schemas.inMemory, path: '/b' });
	const folder = (ws: URI, rel: string) => URI.joinPath(ws, ...rel.split('/'));
	const write = (uri: URI, text: string) => fileService.writeFile(uri, VSBuffer.fromString(text));

	async function ticket(ws: URI, rel: string, lines: string[] = [], status = 'Todo', type = 'task'): Promise<void> {
		const id = rel.split('/').pop()!;
		await write(URI.joinPath(folder(ws, rel), '.agents', 'ticket.md'), [`# ${id}`, '', `- **Ticket ID**: ${id}`, `- **Ticket Type**: ${type}`, `- **Status**: ${status}`, '', '### Link', '- **Link To**: None', '- **Linked By**: None', ...lines, ''].join('\n'));
	}
	async function lastRun(ws: URI, rel: string, status: 'Completed' | 'Failed', at: string): Promise<void> {
		await write(URI.joinPath(folder(ws, rel), '.agents', 'last_run.json'), JSON.stringify({ status, at }));
	}
	async function passed(ws: URI, rel: string, at: string, outcome: 'succeeded' | 'failed' = 'succeeded', runId = `r${Math.random()}`): Promise<void> {
		await lastRun(ws, rel, outcome === 'succeeded' ? 'Completed' : 'Failed', at);
		const key = ticketRunKey(folder(ws, rel));
		live.delete(key);
		const run = { runId, kind: 'ticket', ticketUri: key, ticketId: rel.split('/').pop()!, state: 'running', startedAt: Date.now() } as ILiveTicketRun;
		onState.fire({ ticketUri: key, state: 'ended', run, outcome });
		await runner.whenIdle();
	}
	const startedIds = () => started.map(o => URI.parse(o.ticketIdOrPath).path.split('/').pop());

	setup(async () => {
		fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider(Schemas.inMemory, disposables.add(new InMemoryFileSystemProvider())));
		onState = disposables.add(new Emitter<ITicketRunStateChange>());
		started = [];
		live = new Set();
		await write(URI.joinPath(wsA, '.agents', 'ticket.md'), '# A\n\n- **Ticket ID**: AAA-0000\n- **Ticket Type**: workspace\n- **Status**: Todo\n');
		await write(URI.joinPath(wsB, '.agents', 'ticket.md'), '# B\n\n- **Ticket ID**: BBB-0000\n- **Ticket Type**: workspace\n- **Status**: Todo\n');
		const explorer = {
			getWorkspaces: async () => [{ name: 'A', code: 'AAA', uri: wsA }, { name: 'B', code: 'BBB', uri: wsB }],
			getStatusInfoForTicket: async () => DEFAULT_TICKET_STATUS_INFO
		} as unknown as IWorkspacesExplorerService;
		const activity = {
			onDidChangeRunState: onState.event,
			getLiveRun: (u: URI | string) => live.has(ticketRunKey(u)) ? {} as ILiveTicketRun : undefined
		} as unknown as ITicketRunActivityService;
		const runtime = {
			// the started run stays live (as a run waiting for a person would) until the test ends it
			runTicket: async (o: ITicketRunOptions) => { started.push(o); live.add(ticketRunKey(URI.parse(o.ticketIdOrPath))); return { success: true }; }
		} as unknown as ITicketWorkflowRuntimeService;
		runner = disposables.add(new TicketAutoRunner(activity, runtime, fileService, explorer, new NullLogService()));
	});
	teardown(() => disposables.clear());
	ensureNoDisposablesAreLeakedInTestSuite();

	test('a passed dependency starts the dependent once, as Workflow "after <ID> finished"', async () => {
		await ticket(wsA, 'AAA-0001');
		await ticket(wsA, 'AAA-0002', ['- **Depends On**: AAA-0001']);
		await passed(wsA, 'AAA-0001', '2026-12-06T10:00:00.000Z');
		assert.deepStrictEqual(startedIds(), ['AAA-0002']);
		assert.strictEqual(started[0].runBy, 'Workflow');
		assert.strictEqual(started[0].runByName, 'after AAA-0001 finished');
		// the dependent ran after it: the same dependency run again starts nothing new... until it passes again
		await passed(wsA, 'AAA-0002', '2026-12-06T10:01:00.000Z');
		started = [];
		await passed(wsA, 'AAA-0001', '2026-12-06T10:00:30.000Z');
		assert.deepStrictEqual(startedIds(), [], 'own run newer: no run');
		await passed(wsA, 'AAA-0001', '2026-12-06T10:02:00.000Z');
		assert.deepStrictEqual(startedIds(), ['AAA-0002'], 'a new round');
	});

	test('CI-276: what starts after a run keeps the limit of this very run, also when the ticket ran twice at the same time or was moved', async () => {
		await ticket(wsA, 'AAA-0001');
		await ticket(wsA, 'AAA-0002', ['- **Depends On**: AAA-0001']);
		const one = {} as IAiRunLimit;
		const two = {} as IAiRunLimit;
		const limitOfLast = () => started.pop()!.callChain?.aiLimit;
		limitsOfTicketRuns.set('run one', one);
		limitsOfTicketRuns.set('run two', two);
		await passed(wsA, 'AAA-0001', '2026-12-06T10:00:00.000Z', 'succeeded', 'run one');
		assert.strictEqual(limitOfLast(), one);
		live.clear();
		await passed(wsA, 'AAA-0001', '2026-12-06T10:01:00.000Z', 'succeeded', 'run two');
		assert.strictEqual(limitOfLast(), two);
		live.clear();
		// (a run the user starts himself, after the runs of an AI)
		await passed(wsA, 'AAA-0001', '2026-12-06T10:02:00.000Z', 'succeeded', 'run of the user');
		assert.strictEqual(limitOfLast(), undefined);
		assert.deepStrictEqual([limitsOfTicketRuns.get('run one'), limitsOfTicketRuns.get('run two')], [undefined, undefined], 'nothing is kept of a run that ended');
	});

	test('CI-278: a run an AI started, that ends after the AI (a person pressed its button), does not start the ticket of that AI again', async () => {
		await ticket(wsA, 'AAA-0001');
		await ticket(wsA, 'AAA-0001/AAA-0002');
		await ticket(wsA, 'AAA-0003', [], 'Todo', 'workflow');
		await ticket(wsA, 'AAA-0003/AAA-0004');
		const ofTicket = withAiCall(extendSubWorkflowCallChain(createSubWorkflowCallChain({ kind: 'ticket', key: 'AAA-0001', label: 'AAA-0001' }), { kind: 'ai_agent', key: 'k', label: 'AI Agent' }), 'call');
		noteCallersOfRun('of the ticket', ofTicket);
		await passed(wsA, 'AAA-0001/AAA-0002', '2026-12-06T10:00:00.000Z', 'succeeded', 'of the ticket');
		assert.deepStrictEqual(startedIds(), []);
		noteCallersOfRun('of the workflow', withAiCall(createSubWorkflowCallChain({ kind: 'workflow', key: folder(wsA, 'AAA-0003').toString(), label: 'Flow' }), 'call'));
		await passed(wsA, 'AAA-0003/AAA-0004', '2026-12-06T10:00:10.000Z', 'succeeded', 'of the workflow');
		assert.deepStrictEqual(startedIds(), []);
		// run by the user: the parent runs after it as always
		await passed(wsA, 'AAA-0001/AAA-0002', '2026-12-06T10:01:00.000Z');
		assert.deepStrictEqual(startedIds(), ['AAA-0001']);
	});

	test('a failed run starts nothing; a dependency not passed yet holds the dependent', async () => {
		await ticket(wsA, 'AAA-0001');
		await ticket(wsA, 'AAA-0003');
		await ticket(wsA, 'AAA-0002', ['- **Depends On**: AAA-0001, AAA-0003']);
		await passed(wsA, 'AAA-0001', '2026-12-06T10:00:00.000Z', 'failed');
		await passed(wsA, 'AAA-0003', '2026-12-06T10:00:10.000Z');
		assert.deepStrictEqual(startedIds(), [], 'AAA-0001 failed');
		await passed(wsA, 'AAA-0001', '2026-12-06T10:00:20.000Z');
		assert.deepStrictEqual(startedIds(), ['AAA-0002'], 'both passed');
	});

	test('switch Off, an (Invalid) entry, a Removed dependent, a running one, one in a batch: no run', async () => {
		await ticket(wsA, 'AAA-0001');
		await ticket(wsA, 'AAA-0002', ['- **Depends On**: AAA-0001', '- **Run After Dependencies**: Off']);
		await ticket(wsA, 'AAA-0004', ['- **Depends On**: AAA-0001 (Invalid)']);
		await ticket(wsA, 'AAA-0005', ['- **Depends On**: AAA-0001'], 'Removed');
		await ticket(wsA, 'AAA-0006', ['- **Depends On**: AAA-0001']);
		await ticket(wsA, 'AAA-0007', ['- **Depends On**: AAA-0001']);
		live.add(ticketRunKey(folder(wsA, 'AAA-0006')));
		const unmark = markPlannedInBatch([folder(wsA, 'AAA-0007')]);
		await passed(wsA, 'AAA-0001', '2026-12-06T10:00:00.000Z');
		unmark();
		assert.deepStrictEqual(startedIds(), []);
	});

	test('a dependency in another workspace starts the dependent', async () => {
		await ticket(wsB, 'BBB-0001');
		await ticket(wsA, 'AAA-0002', ['- **Depends On**: BBB-0001']);
		await passed(wsB, 'BBB-0001', '2026-12-06T10:00:00.000Z');
		assert.deepStrictEqual(startedIds(), ['AAA-0002']);
		assert.strictEqual(started[0].workspaceUri.toString(), wsA.toString());
	});

	test('Follow Children: the parent runs when every counted child passed; an independent child is left out', async () => {
		await ticket(wsA, 'AAA-0010');
		await ticket(wsA, 'AAA-0010/AAA-0011');
		await ticket(wsA, 'AAA-0010/AAA-0012');
		await ticket(wsA, 'AAA-0010/AAA-0013', ['- **Independent from Parent**: Yes']);
		await passed(wsA, 'AAA-0010/AAA-0011', '2026-12-06T10:00:00.000Z');
		assert.deepStrictEqual(startedIds(), [], 'AAA-0012 has not run');
		await passed(wsA, 'AAA-0010/AAA-0013', '2026-12-06T10:00:05.000Z');
		assert.deepStrictEqual(startedIds(), [], 'an independent child starts nothing');
		await passed(wsA, 'AAA-0010/AAA-0012', '2026-12-06T10:00:10.000Z');
		assert.deepStrictEqual(startedIds(), ['AAA-0010'], 'AAA-0013 (independent, never ran) is not waited for');
	});

	test('Follow Children: Run After Children Off, or Follow Children Off: no run', async () => {
		await ticket(wsA, 'AAA-0010', ['- **Follow Children**: On', '- **Run After Children**: Off']);
		await ticket(wsA, 'AAA-0010/AAA-0011');
		await ticket(wsA, 'AAA-0020', ['- **Follow Children**: Off']);
		await ticket(wsA, 'AAA-0020/AAA-0021');
		await passed(wsA, 'AAA-0010/AAA-0011', '2026-12-06T10:00:00.000Z');
		await passed(wsA, 'AAA-0020/AAA-0021', '2026-12-06T10:00:00.000Z');
		assert.deepStrictEqual(startedIds(), []);
	});

	test('a cycle A <-> B stops after one round; a workflow with a locked canvas still runs (CI-100: the lock only blocks editing)', async () => {
		await ticket(wsA, 'AAA-0001', ['- **Depends On**: AAA-0002']);
		await ticket(wsA, 'AAA-0002', ['- **Depends On**: AAA-0001']);
		await passed(wsA, 'AAA-0001', '2026-12-06T10:00:00.000Z');
		assert.deepStrictEqual(startedIds(), ['AAA-0002']);
		// the started run of AAA-0002 ends (its round is AAA-0001 -> AAA-0002): AAA-0001 is not started again
		await passed(wsA, 'AAA-0002', '2026-12-06T10:00:10.000Z');
		assert.deepStrictEqual(startedIds(), ['AAA-0002']);

		await ticket(wsA, 'AAA-0030');
		await ticket(wsA, 'AAA-0031', ['- **Depends On**: AAA-0030'], 'Todo', 'workflow');
		await write(URI.joinPath(folder(wsA, 'AAA-0031'), '.agents', 'workflow_flowchart.json'), JSON.stringify({ locked: true, nodes: [] }));
		await passed(wsA, 'AAA-0030', '2026-12-06T10:00:20.000Z');
		assert.deepStrictEqual(startedIds(), ['AAA-0002', 'AAA-0031']);
	});
});
