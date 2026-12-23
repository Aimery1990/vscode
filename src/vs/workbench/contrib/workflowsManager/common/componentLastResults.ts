/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CANVAS_RUNTIME_ONLY_KEYS } from './workflowCanvasLock.js';

/**
 * CI-241 (ANYAG-1001): the last results a workflow canvas shows in each component (output, log, status, HTTP response,
 * AI Agent run, ...) are a copy derived from the run records (`.agents/workflow_runs.json`). The copy is kept in the
 * canvas file so each card shows its output after a restart, but it is marked with the run it came from
 * (`lastResultRunId`) and dropped when that run is gone: deleted from Run History, cleared, or Reset away. So a canvas
 * never shows (or feeds a partial run with) results of a run the user removed.
 */

/** Component keys that hold only the last run's results: the canvas lock list plus the older keys runs also wrote. */
export const COMPONENT_LAST_RESULT_KEYS: readonly string[] = [
	...CANVAS_RUNTIME_ONLY_KEYS,
	'lastExecutionExitCode', 'lastSentPrompt', 'pythonStructuredData', 'structuredData', 'debugSqlOutput', 'debugOutput'
];

/** The keys a run merges from its copy of a component into the canvas (the lock-allowed run-state keys). */
export const COMPONENT_RESULT_MERGE_KEYS: readonly string[] = [...CANVAS_RUNTIME_ONLY_KEYS];

type Rec = Record<string, unknown>;

function isRec(v: unknown): v is Rec {
	return !!v && typeof v === 'object' && !Array.isArray(v);
}

/** Whether a component holds any last-run result. */
export function hasComponentResults(component: unknown): boolean {
	return isRec(component) && COMPONENT_LAST_RESULT_KEYS.some(k => k !== 'lastResultRunId' && component[k] !== undefined);
}

/** Removes every last-run result from a component (its settings stay). Returns whether anything was removed. */
export function clearComponentResults(component: unknown): boolean {
	if (!isRec(component)) {
		return false;
	}
	let changed = false;
	for (const k of COMPONENT_LAST_RESULT_KEYS) {
		if (Object.prototype.hasOwnProperty.call(component, k)) {
			delete component[k];
			changed = true;
		}
	}
	return changed;
}

function componentsOf(node: unknown): Rec[] {
	const pipeline = isRec(node) ? node.pipeline : undefined;
	if (!Array.isArray(pipeline)) {
		return [];
	}
	return pipeline.map(step => isRec(step) ? step.component : undefined).filter(isRec);
}

/** Marks the components of a node that hold results with the run they came from. */
export function stampComponentResults(node: unknown, runId: string): void {
	if (!runId) {
		return;
	}
	for (const comp of componentsOf(node)) {
		if (hasComponentResults(comp)) {
			comp.lastResultRunId = runId;
		}
	}
}

/**
 * Whether a component's results belong to a run that still counts (`liveRunIds`: the workflow's runs in Run History
 * that were not Reset away). Results without a run mark (written before CI-241) count only while the workflow has such
 * a run at all.
 */
export function componentResultsAreLive(component: unknown, liveRunIds: ReadonlySet<string>): boolean {
	if (!hasComponentResults(component)) {
		return true;
	}
	const stamp = (component as Rec).lastResultRunId;
	return typeof stamp === 'string' && stamp ? liveRunIds.has(stamp) : liveRunIds.size > 0;
}

/**
 * Drops, in place, the results of every component whose run is gone (see {@link componentResultsAreLive}).
 * Returns how many components were cleared.
 */
export function dropResultsOfGoneRuns(canvas: unknown, liveRunIds: ReadonlySet<string>): number {
	const nodes = isRec(canvas) ? canvas.nodes : undefined;
	if (!Array.isArray(nodes)) {
		return 0;
	}
	let cleared = 0;
	for (const node of nodes) {
		for (const comp of componentsOf(node)) {
			if (!componentResultsAreLive(comp, liveRunIds) && clearComponentResults(comp)) {
				cleared++;
			}
		}
	}
	return cleared;
}
