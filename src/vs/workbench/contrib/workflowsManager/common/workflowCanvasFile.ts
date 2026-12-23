/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * CI-241 (ANYAG-1001): a workflow's canvas is kept in one place, `.agents/workflow_flowchart.json` (or the Sub-Workflow
 * definition file). An open Workflow editor holds the same canvas in memory and passes it to a run (that is the live
 * copy the user edits). Before, a run whose file could not be read or was broken quietly ran an older in-memory copy
 * (the entity snapshot's `customMetadata.flowchartJson`); that copy is gone, and a file that cannot be used stops the
 * run with a plain sentence and the original error.
 */

/** The parts of a canvas file a run uses. */
export interface ICanvasFileData {
	nodes: unknown[];
	links: unknown[];
	pythonPath?: string;
	[key: string]: unknown;
}

/** A canvas file that exists but cannot be used. `message` is the plain sentence plus "Original error: ...". */
export class WorkflowCanvasFileError extends Error {
	constructor(readonly filePath: string, readonly rawError: string) {
		super(canvasFileErrorMessage(filePath, rawError));
		this.name = 'WorkflowCanvasFileError';
	}
}

/** The message shown when a canvas file cannot be used: one plain sentence, then the raw error. */
export function canvasFileErrorMessage(filePath: string, rawError: string): string {
	return `The workflow could not run because its canvas file could not be read: ${filePath}. Fix or restore the file, then run again.\nOriginal error: ${rawError}`;
}

/** The message shown when an opened canvas file is broken: the canvas shows empty, and saving would replace the file. */
export function canvasFileOpenErrorMessage(filePath: string, rawError: string): string {
	return `This workflow's canvas file could not be read, so the canvas is shown empty: ${filePath}. Fix or restore the file before you edit here; saving the canvas replaces the file.\nOriginal error: ${rawError}`;
}

function linksOf(parsed: Record<string, unknown>): unknown[] {
	for (const key of ['links', 'connections', 'edges']) {
		if (Array.isArray(parsed[key])) {
			return parsed[key] as unknown[];
		}
	}
	return [];
}

/**
 * Reads the text of a canvas file. Throws {@link WorkflowCanvasFileError} when the text is not JSON or has no list of
 * components (`nodes`). Older files that keep the canvas as a JSON string under `customMetadata.flowchartJson` /
 * `flowchartJson` (inside the file itself) are still read.
 */
export function parseCanvasFileText(text: string, filePath: string): ICanvasFileData {
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch (err) {
		throw new WorkflowCanvasFileError(filePath, err instanceof Error ? err.message : String(err));
	}
	if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
		throw new WorkflowCanvasFileError(filePath, `The file holds ${Array.isArray(parsed) ? 'a list' : JSON.stringify(parsed)}, not a canvas object with "nodes".`);
	}
	const obj = parsed as Record<string, unknown>;
	if (Array.isArray(obj.nodes)) {
		return { ...obj, nodes: obj.nodes, links: linksOf(obj) };
	}
	const meta = obj.customMetadata as Record<string, unknown> | undefined;
	const embedded = meta?.['flowchartJson'] ?? obj.flowchartJson;
	if (embedded !== undefined) {
		let inner: unknown = embedded;
		if (typeof embedded === 'string') {
			try {
				inner = JSON.parse(embedded);
			} catch (err) {
				throw new WorkflowCanvasFileError(filePath, `flowchartJson: ${err instanceof Error ? err.message : String(err)}`);
			}
		}
		if (inner && typeof inner === 'object' && Array.isArray((inner as Record<string, unknown>).nodes)) {
			const innerObj = inner as Record<string, unknown>;
			return { ...innerObj, nodes: innerObj.nodes as unknown[], links: linksOf(innerObj) };
		}
	}
	throw new WorkflowCanvasFileError(filePath, 'The file has no "nodes" list.');
}
