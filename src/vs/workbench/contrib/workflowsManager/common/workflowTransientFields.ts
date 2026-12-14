/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * UI-134: canvas UI state kept on nodes and links in memory only (double-click detection times). It is never written
 * to `workflow_flowchart.json`; values left in older files are ignored when a file is read (the file is not rewritten
 * just to drop them; the next real save leaves them out).
 */
export const WORKFLOW_TRANSIENT_KEYS: ReadonlySet<string> = new Set(['_lastClickTime', '_lastLineClickTime', '_lastLabelClickTime']);

/** `JSON.stringify` replacer that leaves out the transient canvas fields. */
export function withoutTransientFields(key: string, value: unknown): unknown {
	return WORKFLOW_TRANSIENT_KEYS.has(key) ? undefined : value;
}

/** The canvas data as saved: JSON without the transient canvas fields. */
export function serializeFlowchart(data: unknown, space?: number): string {
	return JSON.stringify(data, withoutTransientFields, space);
}

/** Removes the transient canvas fields from the nodes and links of canvas data read from a file (in place). */
export function stripTransientFields<T>(data: T): T {
	const d = data as { nodes?: unknown; links?: unknown } | undefined;
	for (const list of [d?.nodes, d?.links]) {
		if (Array.isArray(list)) {
			for (const item of list) {
				if (item && typeof item === 'object') {
					for (const k of WORKFLOW_TRANSIENT_KEYS) {
						delete (item as Record<string, unknown>)[k];
					}
				}
			}
		}
	}
	return data;
}
