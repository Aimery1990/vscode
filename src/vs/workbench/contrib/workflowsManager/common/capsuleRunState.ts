/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * UI-126: run progress of the capsules (pipeline steps) inside a canvas node: which one is running now, which ones are
 * done, which failed, were skipped, stopped or had their error ignored, and which have not run yet. The execution
 * service records it (`markStepRunning` / `markStepFinished`); the canvas reads it (`resolveCapsuleRunState`).
 */

import type { IWorkflowNodeExecutionState, IWorkflowStepRunState, WorkflowRunStatus, WorkflowStepRunStatus } from './workflowExecutionModel.js';

/** The parts of a node's run state the capsules read (the desktop node state, or the web's copy of it). */
export interface ICapsuleNodeStateInput {
	readonly status?: string;
	readonly stepStates?: Readonly<Record<number, IWorkflowStepRunState | undefined>>;
	readonly failedStepIndex?: number;
	readonly failedStepId?: string;
	readonly failedStepError?: string;
	readonly error?: string;
}

/** What a capsule shows. `not_run`: the node ran (or is running) this pass but has not reached this capsule. */
export type CapsuleRunStatus = 'running' | 'done' | 'failed' | 'skipped' | 'ignored' | 'stopped' | 'not_run';

export interface ICapsuleRunView {
	readonly status: CapsuleRunStatus;
	/** CSS class on the capsule (`capsule-run-<status>`). */
	readonly className: string;
	/** Codicon id of the small status icon (none for `not_run`). */
	readonly icon?: string;
	/** Plain English tooltip: a sentence first, then the raw error (if any) below it. */
	readonly tooltip: string;
	/** Raw error text (failed / ignored). */
	readonly error?: string;
}

/** Every class `resolveCapsuleRunState` may put on a capsule (to clear them before applying a new one). */
export const CAPSULE_RUN_CLASSES: readonly string[] = ['running', 'done', 'failed', 'skipped', 'ignored', 'stopped', 'not_run'].map(s => `capsule-run-${s.replace('_', '-')}`);

const ICONS: Record<CapsuleRunStatus, string | undefined> = {
	running: 'loading',
	done: 'check',
	failed: 'error',
	skipped: 'debug-step-over',
	ignored: 'warning',
	stopped: 'debug-stop',
	not_run: undefined
};

/** Records that step `index` of the node started (or started again, for a retry). */
export function markStepRunning(state: IWorkflowNodeExecutionState, index: number, stepId: string | undefined, now: number, attempt = 1): void {
	const steps = state.stepStates || (state.stepStates = {});
	steps[index] = { status: 'running', stepId, startedAt: now, attempt };
}

/**
 * Records how step `index` ended. A step that already ended (e.g. marked `stopped` when the run was stopped) keeps its
 * state, unless `force` is set.
 */
export function markStepFinished(
	state: IWorkflowNodeExecutionState,
	index: number,
	stepId: string | undefined,
	result: { status: Exclude<WorkflowStepRunStatus, 'running'>; error?: string; skipReason?: string },
	now: number,
	force = false
): void {
	const steps = state.stepStates || (state.stepStates = {});
	const prev = steps[index];
	if (prev && prev.status !== 'running' && !force) {
		return;
	}
	const next: IWorkflowStepRunState = { status: result.status, stepId: stepId ?? prev?.stepId, startedAt: prev?.startedAt ?? now, completedAt: now };
	if (prev?.attempt) {
		next.attempt = prev.attempt;
	}
	if (result.error) {
		next.error = result.error;
	}
	if (result.skipReason) {
		next.skipReason = result.skipReason;
	}
	steps[index] = next;
}

/** A node starts a new pass (a new run, or the next loop iteration): its capsules start over. */
export function resetStepStates(state: IWorkflowNodeExecutionState): void {
	state.stepStates = undefined;
}

/**
 * A run ended without finishing some steps (stopped / interrupted / completed while a step was still marked running):
 * those steps become `stopped` (`success` for a completed run). Returns whether anything changed.
 */
export function settleRunningSteps(state: IWorkflowNodeExecutionState, completed: boolean, now: number): boolean {
	let changed = false;
	for (const [key, st] of Object.entries(state.stepStates || {})) {
		if (st && st.status === 'running') {
			state.stepStates![Number(key)] = { ...st, status: completed ? 'success' : 'stopped', completedAt: st.completedAt || now };
			changed = true;
		}
	}
	return changed;
}

function isLiveRunStatus(status: WorkflowRunStatus | string | undefined): boolean {
	return status === 'running' || status === 'paused' || status === 'waiting_human';
}

function view(status: CapsuleRunStatus, tooltip: string, error?: string): ICapsuleRunView {
	return { status, className: `capsule-run-${status.replace('_', '-')}`, icon: ICONS[status], tooltip: error ? `${tooltip}\n\nError:\n${error}` : tooltip, error };
}

/**
 * What capsule `pipelineIndex` (step id `stepId`) of a node shows for the run on the canvas. `undefined`: no run
 * information for this node, so the capsule looks normal.
 */
export function resolveCapsuleRunState(
	run: { status: WorkflowRunStatus | string } | undefined,
	nodeState: ICapsuleNodeStateInput | undefined,
	pipelineIndex: number,
	stepId?: string
): ICapsuleRunView | undefined {
	if (!run || !nodeState || pipelineIndex < 0) {
		return undefined;
	}
	const entry = nodeState.stepStates?.[pipelineIndex];
	const sameStep = !!entry && (!entry.stepId || !stepId || entry.stepId === stepId);
	if (entry && sameStep) {
		switch (entry.status) {
			case 'running': {
				const nodeLive = nodeState.status === 'running' || nodeState.status === 'waiting_human';
				if (nodeLive && isLiveRunStatus(run.status)) {
					return nodeState.status === 'waiting_human'
						? view('running', 'Running now: waiting for your decision.')
						: view('running', entry.attempt && entry.attempt > 1 ? `Running now (attempt ${entry.attempt}).` : 'Running now.');
				}
				return view('stopped', 'Stopped: the run ended before this step finished.');
			}
			case 'success':
				return view('done', 'Done: this step finished in the latest run.');
			case 'failed':
				return view('failed', 'Failed: this step stopped the node.', entry.error || nodeState.failedStepError || nodeState.error || 'No error message.');
			case 'ignored':
				return view('ignored', 'Error ignored: this step failed, but "Ignore error" is on, so the run went on.', entry.error);
			case 'skipped':
				return view('skipped', entry.skipReason === 'disabled'
					? 'Skipped: this step is turned off, so it did not run.'
					: `Skipped: this step did not run${entry.skipReason ? ` (${entry.skipReason})` : ''}.`);
			case 'stopped':
				return view('stopped', 'Stopped: the run was stopped while this step was running.');
		}
	}
	// A run saved before UI-126 only knows which step failed
	if (!nodeState.stepStates && nodeState.status === 'failed' && (
		nodeState.failedStepIndex !== undefined ? nodeState.failedStepIndex === pipelineIndex : !!(stepId && nodeState.failedStepId === stepId)
	)) {
		return view('failed', 'Failed: this step stopped the node.', nodeState.failedStepError || nodeState.error || 'No error message.');
	}
	if (nodeState.stepStates) {
		if (nodeState.status === 'running' || nodeState.status === 'waiting_human') {
			return view('not_run', 'Not run yet: waiting for the steps before it.');
		}
		return view('not_run', 'Not run: the node ended before reaching this step.');
	}
	return undefined;
}

/**
 * UI-126: whether a failed capsule's stored value is worth showing as the value of an earlier pass. Not when there is
 * none, or when it is only this failure's error again (the failed step wrote its error as its output).
 */
export function isEarlierValueWorthShowing(valueText: string | undefined, error: string | undefined): boolean {
	const value = (valueText || '').trim();
	if (!value) {
		return false;
	}
	const err = (error || '').trim();
	if (err && (value === err || value.includes(err) || err.includes(value))) {
		return false;
	}
	// error markers the runtime writes as a failed card's output
	return !/^\[?(?:AI |Python |HTTP |Shell |Git |SQL )?(?:Execution )?Error\b/i.test(value);
}
