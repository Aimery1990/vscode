/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import type { IWorkflowExecutionRun, IWorkflowNodeExecutionState } from '../../common/workflowExecutionModel.js';
import { CAPSULE_RUN_CLASSES, isEarlierValueWorthShowing, markStepFinished, markStepRunning, resetStepStates, resolveCapsuleRunState, settleRunningSteps } from '../../common/capsuleRunState.js';
import { settleUnfinishedNodes } from '../../common/workflowRunStop.js';

const nodeState = (status: IWorkflowNodeExecutionState['status'] = 'running'): IWorkflowNodeExecutionState => ({ nodeId: 'n', nodeLabel: 'N', status, executedTickets: [] });
const statuses = (run: { status: string }, ns: IWorkflowNodeExecutionState, ids: string[]) => ids.map((id, i) => resolveCapsuleRunState(run, ns, i, id)?.status);

suite('UI-126 capsule run state', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('mid-run: first capsule done, second running, third not run yet', () => {
		const ns = nodeState();
		markStepRunning(ns, 0, 'a', 1);
		markStepFinished(ns, 0, 'a', { status: 'success' }, 2);
		markStepRunning(ns, 1, 'b', 3);
		assert.deepStrictEqual(statuses({ status: 'running' }, ns, ['a', 'b', 'c']), ['done', 'running', 'not_run']);
		const running = resolveCapsuleRunState({ status: 'running' }, ns, 1, 'b')!;
		assert.strictEqual(running.className, 'capsule-run-running');
		assert.strictEqual(running.icon, 'loading');
		assert.strictEqual(resolveCapsuleRunState({ status: 'running' }, ns, 2, 'c')!.icon, undefined);
	});

	test('after the run every capsule is done; the state stays while the run is the latest one', () => {
		const ns = nodeState();
		['a', 'b', 'c'].forEach((id, i) => { markStepRunning(ns, i, id, i); markStepFinished(ns, i, id, { status: 'success' }, i + 1); });
		ns.status = 'success';
		assert.deepStrictEqual(statuses({ status: 'completed' }, ns, ['a', 'b', 'c']), ['done', 'done', 'done']);
	});

	test('a failed capsule is red with its raw error below a plain sentence; later capsules are not run', () => {
		const ns = nodeState();
		markStepRunning(ns, 0, 'a', 1);
		markStepFinished(ns, 0, 'a', { status: 'success' }, 2);
		markStepRunning(ns, 1, 'b', 3);
		markStepFinished(ns, 1, 'b', { status: 'failed', error: 'HTTP 500: {"error":"boom"}' }, 4);
		ns.status = 'failed';
		ns.failedStepIndex = 1;
		assert.deepStrictEqual(statuses({ status: 'failed' }, ns, ['a', 'b', 'c']), ['done', 'failed', 'not_run']);
		const failed = resolveCapsuleRunState({ status: 'failed' }, ns, 1, 'b')!;
		assert.strictEqual(failed.icon, 'error');
		assert.strictEqual(failed.error, 'HTTP 500: {"error":"boom"}');
		assert.ok(/^Failed: .*\n\nError:\nHTTP 500: \{"error":"boom"\}$/.test(failed.tooltip), failed.tooltip);
	});

	test('the failed capsule is found by pipeline index (regression: the canvas compared it with the 1-based step number)', () => {
		const ns = nodeState('failed');
		ns.failedStepIndex = 0;
		ns.failedStepError = 'first step broke';
		// a run saved before UI-126: only failedStepIndex is known
		assert.strictEqual(resolveCapsuleRunState({ status: 'failed' }, ns, 0, 'a')?.status, 'failed');
		assert.strictEqual(resolveCapsuleRunState({ status: 'failed' }, ns, 1, 'b'), undefined);
	});

	test('skipped, error ignored and stopped look different from each other and from done', () => {
		const ns = nodeState();
		markStepFinished(ns, 0, 'a', { status: 'skipped', skipReason: 'disabled' }, 1);
		markStepRunning(ns, 1, 'b', 2);
		markStepFinished(ns, 1, 'b', { status: 'ignored', error: 'bad value' }, 3);
		markStepRunning(ns, 2, 'c', 4);
		const run = { status: 'running' };
		const views = ['a', 'b', 'c'].map((id, i) => resolveCapsuleRunState(run, ns, i, id)!);
		assert.deepStrictEqual(views.map(v => v.status), ['skipped', 'ignored', 'running']);
		assert.ok(/turned off/.test(views[0].tooltip));
		assert.ok(/Ignore error/.test(views[1].tooltip) && /bad value/.test(views[1].tooltip));
		assert.strictEqual(new Set(views.map(v => v.icon)).size, 3);
		// Stop: the running capsule becomes stopped (settled), and a later finish does not overwrite it
		const fullRun = { status: 'stopped', nodeStates: { n: ns } } as unknown as IWorkflowExecutionRun;
		assert.strictEqual(settleUnfinishedNodes(fullRun, 'Stopped by user', 9), true);
		assert.strictEqual(ns.stepStates![2].status, 'stopped');
		markStepFinished(ns, 2, 'c', { status: 'success' }, 10);
		const stopped = resolveCapsuleRunState(fullRun, ns, 2, 'c')!;
		assert.strictEqual(stopped.status, 'stopped');
		assert.strictEqual(stopped.icon, 'debug-stop');
	});

	test('a capsule left running by a run that ended shows stopped even without settling; a completed run settles it to done', () => {
		const ns = nodeState();
		markStepRunning(ns, 0, 'a', 1);
		ns.status = 'pending';
		assert.strictEqual(resolveCapsuleRunState({ status: 'stopped' }, ns, 0, 'a')?.status, 'stopped');
		const ns2 = nodeState();
		markStepRunning(ns2, 0, 'a', 1);
		assert.strictEqual(settleRunningSteps(ns2, true, 5), true);
		assert.strictEqual(ns2.stepStates![0].status, 'success');
	});

	test('a loop iteration starts over: only the current pass is shown', () => {
		const ns = nodeState();
		['a', 'b'].forEach((id, i) => { markStepRunning(ns, i, id, i); markStepFinished(ns, i, id, { status: 'success' }, i + 1); });
		resetStepStates(ns); // the node starts its next iteration
		markStepRunning(ns, 0, 'a', 10);
		assert.deepStrictEqual(statuses({ status: 'running' }, ns, ['a', 'b']), ['running', 'not_run']);
		// a retry shows the attempt number
		markStepRunning(ns, 0, 'a', 11, 2);
		assert.ok(/attempt 2/.test(resolveCapsuleRunState({ status: 'running' }, ns, 0, 'a')!.tooltip));
	});

	test('no run information keeps the normal look; a capsule replaced since the run does not take the old state', () => {
		assert.strictEqual(resolveCapsuleRunState(undefined, nodeState(), 0, 'a'), undefined);
		assert.strictEqual(resolveCapsuleRunState({ status: 'running' }, undefined, 0, 'a'), undefined);
		assert.strictEqual(resolveCapsuleRunState({ status: 'completed' }, nodeState('success'), 0, 'a'), undefined);
		const ns = nodeState('success');
		markStepRunning(ns, 0, 'old', 1);
		markStepFinished(ns, 0, 'old', { status: 'success' }, 2);
		assert.strictEqual(resolveCapsuleRunState({ status: 'completed' }, ns, 0, 'new')?.status, 'not_run');
	});

	test('waiting for a decision counts as running; every class can be cleared', () => {
		const ns = nodeState('waiting_human');
		markStepRunning(ns, 0, 'gate', 1);
		const v = resolveCapsuleRunState({ status: 'waiting_human' }, ns, 0, 'gate')!;
		assert.strictEqual(v.status, 'running');
		assert.ok(/decision/.test(v.tooltip));
		assert.deepStrictEqual([...CAPSULE_RUN_CLASSES].sort(), ['capsule-run-done', 'capsule-run-failed', 'capsule-run-ignored', 'capsule-run-not-run', 'capsule-run-running', 'capsule-run-skipped', 'capsule-run-stopped']);
	});

	test('a failed capsule shows an earlier value only when a real one exists, never its own error again', () => {
		const err = '[AI Execution Error: HTTP Error 500: upstream overloaded]';
		assert.strictEqual(isEarlierValueWorthShowing(err, err), false);
		assert.strictEqual(isEarlierValueWorthShowing('', err), false);
		assert.strictEqual(isEarlierValueWorthShowing(undefined, err), false);
		assert.strictEqual(isEarlierValueWorthShowing('[Execution Error]: other text', 'something else'), false);
		assert.strictEqual(isEarlierValueWorthShowing('REQ-1 The system shall show progress.', err), true);
		assert.strictEqual(isEarlierValueWorthShowing('{"ticket":"FINDJ-3677"}', 'Fetch failed'), true);
	});
});
