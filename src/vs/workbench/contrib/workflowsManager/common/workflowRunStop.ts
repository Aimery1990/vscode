/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * CI-103: how a workflow run ends when it is stopped (by the user, by the run that called it) or interrupted (AnyAgent
 * was closed while it ran), so nothing is left showing "running".
 */

import type { IWorkflowExecutionRun, WorkflowRunStatus } from './workflowExecutionModel.js';
import { settleRunningSteps } from './capsuleRunState.js';

/** A run that has not ended yet. */
export function isActiveRunStatus(status: WorkflowRunStatus | string | undefined): boolean {
	return status === 'running' || status === 'paused' || status === 'waiting_human';
}

export const INTERRUPTED_RUN_ERROR = 'Interrupted: AnyAgent was closed or restarted while this run was running. Run it again.';

/** Log / step text of a Sub-Workflow run ended because its caller was stopped. */
export function stoppedByParentMessage(parentRunId: string): string {
	return `Stopped by parent run ${parentRunId}`;
}

/** The error of the calling node when the user stopped the Sub-Workflow run it was waiting for. */
export function subWorkflowStoppedByUserMessage(subWorkflowName: string): string {
	return `Sub-workflow '${subWorkflowName}' was stopped by the user`;
}

/**
 * Ends the unfinished parts of a run that is no longer executing: nodes still `running` / `waiting_human` go back to
 * `pending` (not run to the end; `success` for a run that completed), execution-path steps still `running` fail with
 * `reason` (succeed for a completed run). Returns whether anything changed.
 */
export function settleUnfinishedNodes(run: IWorkflowExecutionRun, reason: string, now: number): boolean {
	const completed = run.status === 'completed';
	let changed = false;
	for (const ns of Object.values(run.nodeStates || {})) {
		// UI-126: a capsule still running when the run ended shows Stopped (Done for a completed run)
		if (ns && settleRunningSteps(ns, completed, now)) {
			changed = true;
		}
		if (ns && (ns.status === 'running' || ns.status === 'waiting_human')) {
			ns.status = completed ? 'success' : 'pending';
			ns.completedAt = ns.completedAt || now;
			ns.durationMs = Math.max(0, ns.completedAt - (ns.startedAt || ns.completedAt));
			ns.waitingHumanPrompt = undefined;
			changed = true;
		}
	}
	for (const ps of run.executionPath || []) {
		if (ps && ps.status === 'running') {
			ps.status = completed ? 'success' : 'failed';
			if (!completed) {
				ps.error = reason;
			}
			ps.completedAt = ps.completedAt || now;
			ps.durationMs = Math.max(0, ps.completedAt - (ps.startedAt || ps.completedAt));
			changed = true;
		}
	}
	if (run.currentNodeId !== undefined && !isActiveRunStatus(run.status)) {
		run.currentNodeId = undefined;
		changed = true;
	}
	return changed;
}

/**
 * A run loaded from disk that no process is executing any more (CI-103): one saved as running / paused / waiting is
 * marked stopped with reason `interrupted` (or completed, when its log already says it finished), with an error and a
 * log line saying so; unfinished nodes and steps of any loaded run are settled. Returns whether anything changed.
 */
export function markStaleRunInterrupted(run: IWorkflowExecutionRun, now: number): boolean {
	let changed = false;
	if (isActiveRunStatus(run.status)) {
		const logs = Array.isArray(run.logs) ? run.logs : (run.logs = []);
		const lastLog = logs.length > 0 ? logs[logs.length - 1] : undefined;
		const endedAt = run.updatedAt || now;
		if (typeof lastLog?.message === 'string' && lastLog.message.includes('executed successfully to completion')) {
			run.status = 'completed';
		} else {
			run.status = 'stopped';
			run.stopReason = 'interrupted';
			run.error = run.error || INTERRUPTED_RUN_ERROR;
			logs.push({ id: `log_${now}_intr`, timestamp: now, level: 'warn', message: INTERRUPTED_RUN_ERROR });
		}
		run.completedAt = run.completedAt || endedAt;
		run.durationMs = Math.max(0, run.completedAt - (run.startedAt || run.completedAt));
		run.currentNodeId = undefined;
		changed = true;
	}
	const reason = run.stopReason === 'interrupted' ? 'Interrupted' : 'Stopped';
	return settleUnfinishedNodes(run, reason, run.completedAt || now) || changed;
}
