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
import type { IHumanDecisionService } from '../../common/humanDecision.js';
import type { ITicketRunActivityService } from '../../common/ticketRunActivity.js';
import type { IWorkflowExecutionRun, IWorkflowNodeExecutionState } from '../../common/workflowExecutionModel.js';
import { detectBackEdges, mustDrainBeforeStart, reachableFrom } from '../../common/workflowScheduling.js';
import type { ITicketWorkflowRuntimeService } from '../../browser/ticketWorkflowRuntime.js';
import { WorkflowExecutionService } from '../../browser/workflowExecutionService.js';

interface IExec { readonly id: string; readonly start: number; end?: number }
type Work = (v: Record<string, unknown>) => void | Promise<void>;

const delay = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const l = (from: string, to: string, condition?: string) => ({ id: `l_${from}_${to}`, from, to, ...(condition ? { condition, label: condition } : {}) });

/**
 * CI-105: loops must never run two rounds at once (the reason for the iteration draining barrier, e5614a991d7: in
 * FINDJ-2517 a new round started while the previous round's slow AI Prompt nodes still ran), while an independent
 * parallel branch must not hold a loop back (CI-102).
 */
suite('Workflow loop rounds never overlap (CI-105)', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	/** Runs `links` on the real engine; each node's work is `work[id]` (default: nothing). Returns every execution interval. */
	async function runFlow(links: { id: string; from: string; to: string; condition?: string }[], work: Record<string, Work>, diamonds: string[] = []): Promise<{ run: IWorkflowExecutionRun; execs: IExec[] }> {
		const ids = [...new Set(links.flatMap(x => [x.from, x.to]))];
		const data = {
			nodes: ids.map(id => ({ id, label: id === 'start' ? 'Start' : id === 'end' ? 'End' : id, type: id === 'start' || id === 'end' ? 'circle' : diamonds.includes(id) ? 'diamond' : 'round-rect', x: 0, y: 0, width: 100, height: 60 })),
			links
		};
		const fileService = store.add(new FileService(new NullLogService()));
		store.add(fileService.registerProvider(Schemas.file, store.add(new InMemoryFileSystemProvider())));
		const stub = <T>(): T => new Proxy({}, { get: (_t, p) => p === 'then' ? undefined : () => undefined }) as T;
		const svc = new WorkflowExecutionService(
			stub<IEntityPersistenceService>(), fileService, new NullLogService(), stub<INotificationService>(), stub<ITicketWorkflowRuntimeService>(),
			stub<ITerminalService>(), store.add(new InMemoryStorageService()), stub<IWorkspacesExplorerService>(), stub<IPathService>(), stub<ICustomModulesService>(),
			stub<IHumanDecisionService>(), undefined as unknown as ITicketRunActivityService
		);
		store.add((svc as unknown as { _runRecording: IDisposable })._runRecording);
		const engine = svc as unknown as {
			_startPythonKernel(): Promise<void>;
			_shutdownPythonKernel(): Promise<void>;
			_executeNode(run: IWorkflowExecutionRun, n: { id: string }, s: IWorkflowNodeExecutionState, p?: unknown): Promise<void>;
			_schedulePersist(uri: string): void;
			_subWorkflowFileListener?: IDisposable;
		};
		const execs: IExec[] = [];
		engine._startPythonKernel = async () => { };
		engine._shutdownPythonKernel = async () => { };
		engine._schedulePersist = () => { };
		engine._executeNode = async (r, n) => {
			const e: IExec = { id: n.id, start: performance.now() };
			execs.push(e);
			try {
				await work[n.id]?.(r.contextVariables);
			} finally {
				e.end = performance.now();
			}
		};
		try {
			const run = await svc.executeWorkflow('file:///ws/ci105_wf', { fullSpeed: true, initialData: data });
			for (let i = 0; i < 400 && run.status === 'running'; i++) {
				await delay(10);
			}
			return { run, execs };
		} finally {
			engine._subWorkflowFileListener?.dispose();
		}
	}

	/** No node ever has two overlapping executions. */
	function assertNoSelfOverlap(execs: IExec[]): void {
		for (const a of execs) {
			for (const b of execs) {
				if (a !== b && a.id === b.id && a.start < b.start) {
					assert.ok((a.end ?? Infinity) <= b.start, `${a.id} ran twice at once (${a.start.toFixed(1)}-${a.end?.toFixed(1)} and ${b.start.toFixed(1)})`);
				}
			}
		}
	}

	/** Each new round of `head` starts only when no node of `loopBody` from the previous round is still running. */
	function assertRoundsDrained(execs: IExec[], head: string, loopBody: string[]): void {
		const heads = execs.filter(e => e.id === head);
		for (const h of heads.slice(1)) {
			const stillRunning = execs.filter(e => loopBody.includes(e.id) && e !== h && e.start < h.start && (e.end ?? Infinity) > h.start);
			assert.deepStrictEqual(stillRunning.map(e => e.id), [], `a new round of ${head} started while ${stillRunning.map(e => e.id)} of the previous round still ran`);
		}
	}

	const inc = (k: string) => (v: Record<string, unknown>) => { v[k] = Number(v[k] || 0) + 1; };

	test('(a) FINDJ-3816 shape: an independent slow branch does not hold the loop back', async () => {
		const links = [l('start', 'sync'), l('start', 'search'), l('search', 'urls'), l('urls', 'dec'), l('dec', 'urls', 'i < 3'), l('dec', 'clean', 'i >= 3'), l('sync', 'join'), l('join', 'clean'), l('clean', 'end')];
		const { run, execs } = await runFlow(links, { search: v => { v.i = 0; }, urls: inc('i'), sync: () => delay(250) }, ['dec']);
		assert.strictEqual(run.status, 'completed', run.error);
		const syncEnd = execs.find(e => e.id === 'sync')!.end!;
		assert.strictEqual(execs.filter(e => e.id === 'urls').length, 3);
		assert.ok(execs.filter(e => e.id === 'urls').every(e => e.end! < syncEnd), 'all rounds ran while the slow branch was running');
		assertNoSelfOverlap(execs);
	});

	test('(b) a slow node on the returning path: the next round waits for it', async () => {
		const links = [l('start', 'init'), l('init', 'head'), l('head', 'slow'), l('slow', 'dec'), l('dec', 'head', 'i < 3'), l('dec', 'end', 'i >= 3')];
		const { run, execs } = await runFlow(links, { init: v => { v.i = 0; }, head: inc('i'), slow: () => delay(40) }, ['dec']);
		assert.strictEqual(run.status, 'completed', run.error);
		assert.strictEqual(execs.filter(e => e.id === 'head').length, 3);
		assertNoSelfOverlap(execs);
		assertRoundsDrained(execs, 'head', ['slow', 'dec']);
	});

	test('(c) a slow side branch inside the loop body that does not return to the head: the next round waits for it', async () => {
		// head -> fast -> dec -> head (loop); head -> side (slow) -> after (a join after the loop, with the loop exit)
		const links = [l('start', 'init'), l('init', 'head'), l('head', 'fast'), l('head', 'side'), l('fast', 'dec'), l('dec', 'head', 'i < 3'), l('dec', 'exit', 'i >= 3'), l('side', 'sidedone'), l('exit', 'after'), l('after', 'end')];
		const { run, execs } = await runFlow(links, { init: v => { v.i = 0; }, head: inc('i'), side: () => delay(60) }, ['dec']);
		assert.strictEqual(run.status, 'completed', run.error);
		assert.strictEqual(execs.filter(e => e.id === 'head').length, 3);
		assert.strictEqual(execs.filter(e => e.id === 'side').length, 3, 'every round runs its side branch (none is dropped)');
		assertNoSelfOverlap(execs);
		assertRoundsDrained(execs, 'head', ['fast', 'dec', 'side', 'sidedone']);
	});

	test('(d) nested loops with a slow side branch in the inner loop: no round of either loop overlaps', async () => {
		// outer: o -> inner loop (ih -> ib -> idec -> ih) -> odec -> o ; inner side: ih -> iside (slow)
		const links = [
			l('start', 'init'), l('init', 'o'), l('o', 'ih'), l('ih', 'ib'), l('ih', 'iside'), l('ib', 'idec'),
			l('idec', 'ih', 'j < 2'), l('idec', 'odec', 'j >= 2'), l('odec', 'o', 'i < 2'), l('odec', 'end', 'i >= 2')
		];
		const { run, execs } = await runFlow(links, { init: v => { v.i = 0; }, o: v => { v.i = Number(v.i) + 1; v.j = 0; }, ih: inc('j'), ib: () => delay(10), iside: () => delay(50) }, ['idec', 'odec']);
		assert.strictEqual(run.status, 'completed', run.error);
		assert.strictEqual(execs.filter(e => e.id === 'o').length, 2);
		assert.strictEqual(execs.filter(e => e.id === 'ih').length, 4);
		assert.strictEqual(execs.filter(e => e.id === 'iside').length, 4, 'every inner round runs its side branch');
		assertNoSelfOverlap(execs);
		assertRoundsDrained(execs, 'ih', ['ib', 'idec', 'iside']);
		assertRoundsDrained(execs, 'o', ['ih', 'ib', 'idec', 'iside', 'odec']);
	});

	test('(e) FINDJ-2517 shape (the original bug): a fork in the loop body with slow prompts joins before the next round', async () => {
		// head -> jobinfo (fast), workexp (slow), projexp (slower) -> post (join) -> dec -> head
		const links = [l('start', 'init'), l('init', 'head'), l('head', 'jobinfo'), l('head', 'workexp'), l('head', 'projexp'), l('jobinfo', 'post'), l('workexp', 'post'), l('projexp', 'post'), l('post', 'dec'), l('dec', 'head', 'i < 3'), l('dec', 'end', 'i >= 3')];
		const { run, execs } = await runFlow(links, { init: v => { v.i = 0; }, head: inc('i'), workexp: () => delay(30), projexp: () => delay(45) }, ['dec']);
		assert.strictEqual(run.status, 'completed', run.error);
		const posts = execs.filter(e => e.id === 'post');
		assert.strictEqual(posts.length, 3, 'the join runs once per round');
		for (const p of posts) {
			const slowRunning = execs.filter(e => (e.id === 'workexp' || e.id === 'projexp') && e.start < p.start && (e.end ?? Infinity) > p.start);
			assert.deepStrictEqual(slowRunning.map(e => e.id), [], 'the join never starts before its slow branches end');
		}
		assertNoSelfOverlap(execs);
		assertRoundsDrained(execs, 'head', ['jobinfo', 'workexp', 'projexp', 'post', 'dec']);
	});

	test('the drain rule: a queued loop head waits for running ancestors and descendants of its loop, never for an independent branch', () => {
		const links = [l('start', 'sync'), l('start', 'search'), l('search', 'urls'), l('urls', 'dec'), l('dec', 'urls'), l('urls', 'side'), l('side', 'after'), l('dec', 'clean'), l('sync', 'join'), l('join', 'clean')];
		const backEdges = detectBackEdges([...new Set(links.flatMap(x => [x.from, x.to]))], links, 'start');
		const drain = (running: string[]) => mustDrainBeforeStart('urls', { links, backEdges, generation: 2, currentDrainedGeneration: 1, runningNodeIds: running });
		assert.strictEqual(drain(['sync']), false, 'independent branch');
		assert.strictEqual(drain(['join']), false, 'independent branch after its join');
		assert.strictEqual(drain(['dec']), true, 'same loop');
		assert.strictEqual(drain(['search']), true, 'feeds the loop');
		assert.strictEqual(drain(['side']), true, 'a side branch of the loop body (previous round)');
		assert.ok(reachableFrom(links, 'urls').has('side'));
	});
});
