/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { Emitter } from '../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IAiAgentRunRecord } from '../../../aiAgent/common/aiAgentConfig.js';
import { IFoundIssue, REPAIRS_FILE } from '../../../aiAgent/common/issueRepairs.js';
import { IRepairPlace } from '../../../aiAgent/browser/issueRepairs.js';
import { DEFAULT_TICKET_STATUS_INFO } from '../../../workspacesExplorer/common/templateStatuses.js';
import { IWorkspacesExplorerService } from '../../../workspacesExplorer/common/workspacesExplorer.js';
import { ILiveTicketRun, ITicketRunActivityService, ITicketRunStateChange, ticketRunKey } from '../../common/ticketRunActivity.js';
import { IssueRepairRunner } from '../../browser/issueRepairRunner.js';
import { ITicketRunOptions, ITicketWorkflowRuntimeService } from '../../browser/ticketWorkflowRuntime.js';

class QuickRunner extends IssueRepairRunner {
	protected override readonly ms = { quiet: 20, look: 5 };
}

/** The order of the repairs, what they wait for and what waits for them, with a runtime that only pretends to run. */
suite('IssueRepairRunner (CI-321)', () => {
	const disposables = new DisposableStore(), workspace = URI.file('/repairs321');
	let runner: IssueRepairRunner, files: FileService, onState: Emitter<ITicketRunStateChange>, live: Map<string, ILiveTicketRun>, events: string[], cards: Map<string, unknown[]>;
	/** How the repair of a ticket ends, once the test lets it. */
	let ends: Map<string, DeferredPromise<Partial<IAiAgentRunRecord>>>;
	const folderOf = (ticket: string) => URI.joinPath(workspace, ticket);
	const agent = (folder: string) => [{ id: 'ai_agent', label: 'AI Agent', type: 'ai_agent', agentToolsVersion: 2, agentUseWorkspaceFolder: false, agentTools: ['files.change'], agentFolders: [folder] }];
	const issue = (n: number): IFoundIssue => ({ ticket: `R-${n}`, path: `R-${n}`, title: `Issue ${n}`, key: `k${n}`, what: 'w' });
	const place: IRepairPlace = { workspace, folder: folderOf('R-1'), ticket: 'R-1', card: 'agent' };
	const record = (more: Partial<IAiAgentRunRecord> = {}) => ({ stopReason: 'done', steps: 3, ...more }) as IAiAgentRunRecord;
	const view = () => runner.viewOf(place);
	const words = () => view()?.rows.map(r => `${r.ticket} ${r.state}`).join();

	function begin(ticketId: string): () => void {
		const key = ticketRunKey(folderOf(ticketId)), run: ILiveTicketRun = { runId: `run ${ticketId}`, kind: 'ticket', ticketUri: key, workspace: workspace.toString(), ticketId, state: 'running', startedAt: 1 };
		live.set(ticketId, run);
		onState.fire({ ticketUri: key, state: 'running', run });
		return () => { live.delete(ticketId); onState.fire({ ticketUri: key, state: 'ended', run, outcome: 'succeeded' }); };
	}
	async function until(what: () => unknown): Promise<void> {
		for (let i = 0; i < 400 && !what(); i++) {
			await timeout(5);
		}
		assert.ok(what(), `${what} (${events.join('; ')}; ${words()}; ${view()?.now})`);
	}
	const found = (...n: number[]) => runner.cardEnded(place, { record: record(), isOn: true, made: n.map(issue), cameBack: [] });
	const enter = (by: string, folder: string, isCancelled = () => false) => runner.enterCard({ by, folders: [folder], isCancelled, onWait: text => events.push(`${by}: ${text ?? 'goes on'}`) });
	const end = (n: number, r: Partial<IAiAgentRunRecord> = {}) => ends.get(`R-${n}`)!.complete(r);

	setup(() => {
		files = disposables.add(new FileService(new NullLogService()));
		disposables.add(files.registerProvider(Schemas.file, disposables.add(new InMemoryFileSystemProvider())));
		onState = disposables.add(new Emitter<ITicketRunStateChange>());
		live = new Map(); events = [];
		cards = new Map([1, 2, 3, 4].map(n => [`R-${n}`, agent('/code/a')]));
		ends = new Map([2, 3, 4].map(n => [`R-${n}`, new DeferredPromise<Partial<IAiAgentRunRecord>>()]));
		const runtime = {
			getTicket: async (_ws: URI, ref: string) => {
				const ticketId = ref.split('/').pop()!, fields = cards.get(ticketId);
				return fields ? { success: true, ticketId, ticketType: 'freestyle', status: 'Todo', entityUri: folderOf(ticketId).toString(), schema: { fields }, customMetadata: {} } : { success: false };
			},
			runTicket: async (o: ITicketRunOptions) => {
				const ticketId = o.ticketIdOrPath.split('/').pop()!, over = begin(ticketId);
				events.push(`${ticketId} starts`);
				const ending = ends.get(ticketId)!;
				while (!ending.isSettled && !o.isCancelled?.()) {
					await timeout(5);
				}
				const result = record(ending.isSettled ? await ending.p : { stopReason: 'cancelled' });
				events.push(`${ticketId} ${result.stopReason}`);
				await runner.cardEnded({ ...place, folder: folderOf(ticketId), ticket: ticketId }, { record: result, isOn: true, made: [], cameBack: [] });
				over();
				return { success: result.stopReason === 'done' };
			}
		} as unknown as ITicketWorkflowRuntimeService;
		runner = disposables.add(new QuickRunner(
			{ onDidChangeRunState: onState.event, getLiveRuns: () => [...live.values()] } as unknown as ITicketRunActivityService, runtime, files,
			{ getStatusInfoForTicket: async () => DEFAULT_TICKET_STATUS_INFO } as unknown as IWorkspacesExplorerService,
			{ warn: (text: string) => events.push(text) } as unknown as INotificationService, new NullLogService()));
		return files.writeFile(URI.joinPath(place.folder, '.agents', 'ticket.md'), VSBuffer.fromString('# R-1'));
	});
	teardown(async () => {
		// (what waits for a repair ends before its services do)
		await runner.stop(place);
		ends.forEach(e => { void e.complete({}); });
		await timeout(30);
		disposables.clear();
	});
	ensureNoDisposablesAreLeakedInTestSuite();

	test('one after another in the order they were found; what the first finds comes last', async () => {
		await found(2, 3);
		await until(() => events.length === 1);
		await runner.cardEnded({ ...place, folder: folderOf('R-2'), ticket: 'R-2' }, { record: record(), isOn: true, made: [issue(4)], cameBack: [] });
		void end(2); void end(3); void end(4);
		await until(() => !view()?.canStop);
		assert.deepStrictEqual([events, words()], [['R-2 starts', 'R-2 done', 'R-3 starts', 'R-3 done', 'R-4 starts', 'R-4 done'], 'R-2 done,R-3 done,R-4 done']);
		const saved = JSON.parse((await files.readFile(URI.joinPath(place.folder, '.agents', REPAIRS_FILE))).value.toString());
		assert.deepStrictEqual([saved.workingSince, saved.repairs.length], [undefined, 3]);
	});

	test('a card in the same folder waits until the running repair is over, is never the reason to stop it, and goes before the next repair', async () => {
		await found(2, 3);
		await until(() => events.length === 1);
		const entered = enter('U-1', '/code/a/sub');
		await until(() => events.length === 2);
		await timeout(40);
		assert.deepStrictEqual(events, ['R-2 starts', 'U-1: Waits for the repair of R-2']);
		void end(2);
		const leave = await entered;
		await until(() => view()?.now === 'Starts when the run of U-1 is over');
		await timeout(60);
		assert.deepStrictEqual(events.slice(2), ['R-2 done', 'U-1: goes on']);
		leave();
		await until(() => events.at(-1) === 'R-3 starts');
	});

	test('a run whose cards change other folders, or none, goes on beside the repairs', async () => {
		cards.set('U-1', agent('/code/b')); cards.set('U-2', [{ type: 'quiz' }]);
		const over = [begin('U-1'), begin('U-2')];
		await found(2, 3);
		await until(() => events.length === 1);
		(await enter('U-1', '/code/b'))();
		(await runner.enterCard({ by: 'U-3', folders: [], isCancelled: () => false, onWait: () => events.push('waits') }))();
		void end(2);
		await until(() => events.at(-1) === 'R-3 starts');
		assert.deepStrictEqual(events, ['R-2 starts', 'R-2 done', 'R-3 starts']);
		over.forEach(o => o());
	});

	test('the next repair waits for a run in the same folder, and for one whose folders are not known', async () => {
		for (const fields of [agent('/code'), [{ type: 'run_tickets' }]]) {
			cards.set('U-1', fields);
			const over = begin('U-1'), at = events.length;
			await found(2);
			await until(() => view()?.now === 'Starts when the run of U-1 is over');
			await timeout(60);
			assert.strictEqual(events.length, at);
			over();
			await until(() => events.length > at);
			assert.strictEqual(events[at], 'R-2 starts');
			await runner.stop(place);
			await until(() => events.at(-1) === 'R-2 cancelled');
			await files.del(URI.joinPath(place.folder, '.agents', REPAIRS_FILE));
		}
	});

	test('Stop on a card that waits: it does not wait any more, and the repair goes on', async () => {
		await found(2);
		await until(() => events.length === 1);
		let isStopped = false;
		const entered = enter('U-1', '/code/a', () => isStopped);
		await until(() => events.length === 2);
		isStopped = true;
		(await entered)();
		assert.strictEqual(words(), 'R-2 repairing');
	});

	test('Stop on the list: the running one and the rest; a card that waited goes on', async () => {
		await found(2, 3);
		await until(() => events.length === 1);
		const entered = enter('U-1', '/code/a');
		await until(() => events.length === 2);
		await runner.stop(place);
		(await entered)();
		await timeout(60);
		assert.deepStrictEqual([events.includes('R-3 starts'), words(), view()?.canGoOn], [false, 'R-2 stopped,R-3 stopped', true]);
	});

	test('a key that is refused pauses the rest; "Continue" starts them again; the result of one repair does not', async () => {
		await found(2, 3, 4);
		await until(() => events.length === 1);
		void end(2, { stopReason: 'error', goalNotReached: true, error: 'no' });
		await until(() => events.at(-1) === 'R-3 starts');
		void end(3, { stopReason: 'error', error: 'HTTP 401 Unauthorized' });
		await until(() => view()?.pause);
		await timeout(60);
		assert.deepStrictEqual([words(), view()?.now, view()?.canGoOn, events.includes('R-4 starts')], ['R-2 not_done,R-3 waiting,R-4 waiting', 'Paused', true, false]);
		ends.set('R-3', new DeferredPromise());
		await runner.goOn(place);
		await until(() => events.at(-1) === 'R-3 starts');
	});
});
