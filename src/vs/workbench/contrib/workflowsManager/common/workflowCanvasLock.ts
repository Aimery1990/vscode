/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { WORKFLOW_TRANSIENT_KEYS } from './workflowTransientFields.js';

/**
 * CI-100: workflow / Sub-Workflow canvas lock and external-change decisions (pure, shared by the canvas, the services,
 * the AI tools and the CLI scripts).
 *
 * The lock is stored in the canvas file itself, so every writer sees it: top-level `locked: true`, `lockedAt` (ISO time)
 * and `lockedBy` in `<workflow>/.agents/workflow_flowchart.json` or `<ticket>/.agents/sub_workflow.json`.
 *
 * A locked canvas is the definition only: a run of a locked workflow still runs; its runtime state goes to the run
 * files (last_run.json, run history). The only write into a locked definition file that is allowed is a run-state-only
 * one: the component telemetry keys below change, nothing of the definition does.
 */

/** Component keys that only hold the last run's telemetry (never part of the definition). */
export const CANVAS_RUNTIME_ONLY_KEYS: ReadonlySet<string> = new Set([
	'lastExecutionStatus', 'lastExecutionDurationMs', 'lastStartedAt', 'lastExecutedAt', 'lastExecutionOutput', 'lastExecutionLog', 'lastExecutionInputs',
	'pythonResult', 'pythonOutput', 'lastResolvedUrl', 'lastExecutedUrl',
	'httpResponseStatus', 'httpResponseStatusText', 'httpResponseHeaders', 'httpResponseBody', 'httpResponseData', 'httpLastExecutionTime', 'httpLastDurationMs',
	'tableLastExecutionTime', 'tableLastDurationMs', 'tableLastSqlOutput', 'debugPromptOutput', 'lastAiAgentRun', 'lastPromptTurns', 'lastPromptCheck',
	// CI-241: the run these results came from (componentLastResults.ts)
	'lastResultRunId'
]);

/** Voice Note audio keys: inline in a workflow canvas, a file reference in a Sub-Workflow ticket (CI-89). Not compared. */
const CANVAS_AUDIO_KEYS: ReadonlySet<string> = new Set(['audioDataUrl', 'audioFile', 'audioBytes']);

export const CANVAS_LOCK_KEYS = ['locked', 'lockedAt', 'lockedBy'] as const;

export interface ICanvasLock {
	readonly locked: boolean;
	/** ISO date time of the lock. */
	readonly lockedAt?: string;
	/** Who locked it (the signed-in account, or "User"). */
	readonly lockedBy?: string;
}

const UNLOCKED: ICanvasLock = { locked: false };

function isRecord(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** The lock of a parsed canvas file (`{ locked: true, lockedAt, lockedBy }`); anything else is unlocked. */
export function readCanvasLock(raw: unknown): ICanvasLock {
	if (!isRecord(raw) || raw.locked !== true) {
		return UNLOCKED;
	}
	return {
		locked: true,
		...(typeof raw.lockedAt === 'string' ? { lockedAt: raw.lockedAt } : {}),
		...(typeof raw.lockedBy === 'string' ? { lockedBy: raw.lockedBy } : {})
	};
}

/** The lock of a canvas file's text; unreadable text is unlocked. */
export function readCanvasLockFromText(text: string | undefined): ICanvasLock {
	if (!text) {
		return UNLOCKED;
	}
	try {
		return readCanvasLock(JSON.parse(text));
	} catch {
		return UNLOCKED;
	}
}

/** Sets (locked) or removes (unlocked) the lock keys on a canvas object, in place; returns it. */
export function applyCanvasLock<T extends object>(target: T, lock: ICanvasLock): T {
	for (const key of CANVAS_LOCK_KEYS) {
		Reflect.deleteProperty(target, key);
	}
	if (lock.locked) {
		Object.assign(target, { locked: true, lockedAt: lock.lockedAt ?? new Date().toISOString(), lockedBy: lock.lockedBy ?? 'User' });
	}
	return target;
}

function stripped(value: unknown, depth: number): unknown {
	if (Array.isArray(value)) {
		return value.map(v => stripped(v, depth + 1));
	}
	if (!isRecord(value)) {
		return value;
	}
	const out: Record<string, unknown> = {};
	for (const key of Object.keys(value).sort()) {
		if (CANVAS_RUNTIME_ONLY_KEYS.has(key) || CANVAS_AUDIO_KEYS.has(key) || WORKFLOW_TRANSIENT_KEYS.has(key)) {
			continue;
		}
		const v = value[key];
		if (v === undefined || typeof v === 'function') {
			continue;
		}
		out[key] = stripped(v, depth + 1);
	}
	return out;
}

/** Workflow-wide settings saved with a workflow canvas (part of its definition). */
const CANVAS_SETTING_KEYS = ['routingMode', 'pythonPath', 'statusOnSuccessfulRun', 'statusOnFailedRun', 'runFolders'] as const;

/**
 * The definition of a canvas as one comparable string: its nodes and links with sorted keys, without run telemetry and
 * Voice Note audio, its workflow settings (unless `withSettings` is false: a Sub-Workflow canvas saves nodes and links
 * only) and the lock (unless `withLock` is false). Two canvases with the same string have the same definition.
 */
export function canonicalCanvas(raw: unknown, options?: { withLock?: boolean; withSettings?: boolean }): string {
	const obj = isRecord(raw) ? raw : {};
	const links = Array.isArray(obj.links) ? obj.links : Array.isArray(obj.connections) ? obj.connections : Array.isArray(obj.edges) ? obj.edges : [];
	const lock = readCanvasLock(obj);
	const settings: Record<string, unknown> = {};
	if (options?.withSettings !== false) {
		for (const key of CANVAS_SETTING_KEYS) {
			if (obj[key] !== undefined && obj[key] !== null && obj[key] !== '') {
				settings[key] = obj[key];
			}
		}
	}
	return JSON.stringify({
		nodes: stripped(Array.isArray(obj.nodes) ? JSON.parse(JSON.stringify(obj.nodes)) : [], 0),
		links: stripped(JSON.parse(JSON.stringify(links)), 0),
		settings,
		...(options?.withLock === false ? {} : { locked: lock.locked })
	});
}

export type CanvasWriteDecision =
	| { readonly allowed: true; readonly kind: 'unlocked' | 'unchanged' | 'runStateOnly' | 'lockChange' }
	| { readonly allowed: false; readonly kind: 'locked' };

/**
 * May `next` replace `current` (both parsed canvas files; `current` undefined = no file yet)?
 * - the file is not locked: yes;
 * - locked, the definition (nodes / links) unchanged and the lock unchanged: yes (`unchanged`, or `runStateOnly` when only
 *   run telemetry differs) when `allowRunStateOnly`, else only when the content is identical;
 * - locked, only the lock changes: only when `allowLockChange` (the Lock / Unlock button);
 * - anything else: no.
 */
export function decideCanvasWrite(current: unknown, next: unknown, options?: { allowLockChange?: boolean; allowRunStateOnly?: boolean }): CanvasWriteDecision {
	if (!readCanvasLock(current).locked) {
		return { allowed: true, kind: 'unlocked' };
	}
	const sameDefinition = canonicalCanvas(current, { withLock: false }) === canonicalCanvas(next, { withLock: false });
	const nextLocked = readCanvasLock(next).locked;
	if (sameDefinition && !nextLocked) {
		return options?.allowLockChange ? { allowed: true, kind: 'lockChange' } : { allowed: false, kind: 'locked' };
	}
	if (sameDefinition) {
		if (JSON.stringify(current) === JSON.stringify(next)) {
			return { allowed: true, kind: 'unchanged' };
		}
		return options?.allowRunStateOnly ? { allowed: true, kind: 'runStateOnly' } : { allowed: false, kind: 'locked' };
	}
	return { allowed: false, kind: 'locked' };
}

function labelOf(node: unknown): string {
	if (!isRecord(node)) {
		return '?';
	}
	const label = typeof node.label === 'string' && node.label.trim() ? node.label.trim() : typeof node.name === 'string' ? node.name : '';
	return label ? `"${label.slice(0, 40)}"` : String(node.id ?? '?');
}

function byId(list: unknown): Map<string, unknown> {
	const map = new Map<string, unknown>();
	for (const item of Array.isArray(list) ? list : []) {
		if (isRecord(item) && (typeof item.id === 'string' || typeof item.id === 'number')) {
			map.set(String(item.id), item);
		}
	}
	return map;
}

/** One line on what `next` changes against `current` (nodes / links added, removed, changed; the lock), for the work log. */
export function describeCanvasChange(current: unknown, next: unknown): string {
	const parts: string[] = [];
	const list = (items: string[]) => items.length > 5 ? `${items.slice(0, 5).join(', ')} and ${items.length - 5} more` : items.join(', ');
	for (const kind of ['nodes', 'links'] as const) {
		const before = byId(isRecord(current) ? current[kind] : undefined);
		const after = byId(isRecord(next) ? next[kind] : undefined);
		const added = [...after.keys()].filter(id => !before.has(id));
		const removed = [...before.keys()].filter(id => !after.has(id));
		const changed = [...after.keys()].filter(id => before.has(id) && JSON.stringify(stripped(before.get(id), 0)) !== JSON.stringify(stripped(after.get(id), 0)));
		const name = (id: string, map: Map<string, unknown>) => kind === 'nodes' ? labelOf(map.get(id)) : id;
		if (added.length) {
			parts.push(`${kind} added: ${list(added.map(id => name(id, after)))}`);
		}
		if (removed.length) {
			parts.push(`${kind} removed: ${list(removed.map(id => name(id, before)))}`);
		}
		if (changed.length) {
			parts.push(`${kind} changed: ${list(changed.map(id => name(id, after)))}`);
		}
	}
	const lockBefore = readCanvasLock(current).locked;
	const lockAfter = readCanvasLock(next).locked;
	if (lockBefore !== lockAfter) {
		parts.push(lockAfter ? 'lock it' : 'unlock it');
	}
	if (parts.length === 0 && next === undefined) {
		parts.push('delete the canvas');
	}
	return parts.length ? parts.join('; ') : 'rewrite the canvas (no node or link change)';
}

/** Thrown (and returned to AI tools as text) when a write to a locked workflow is refused. */
export class WorkflowLockedError extends Error {
	static readonly NAME = 'WorkflowLockedError';
	constructor(readonly workflowId: string, readonly source: string, readonly change?: string) {
		super(`Workflow ${workflowId} is locked; unlock it first.`);
		this.name = WorkflowLockedError.NAME;
	}
}

export function isWorkflowLockedError(err: unknown): err is WorkflowLockedError {
	return err instanceof WorkflowLockedError || (err instanceof Error && err.name === WorkflowLockedError.NAME);
}

/** At most one notice per key (source + workflow) per window, so a writer in a loop does not spam. */
export class CanvasLockNoticeThrottle {
	private readonly _last = new Map<string, number>();
	constructor(private readonly _windowMs = 10_000) { }
	shouldNotify(key: string, now: number = Date.now()): boolean {
		const last = this._last.get(key);
		if (last !== undefined && now - last < this._windowMs) {
			return false;
		}
		this._last.set(key, now);
		return true;
	}
}

export type ExternalCanvasChangeAction = 'ignore' | 'reload' | 'ask';

/**
 * What an open canvas does when its file changed on disk:
 * - the new content is one this canvas knows (it loaded or wrote it): `ignore` (its own write);
 * - no unsaved local edits, or the canvas is locked (read-only, it has no edits of its own): `reload` silently;
 * - unsaved local edits: `ask` (Reload, discarding the edits / Keep mine, overwriting); nothing happens until the user chooses.
 */
export function decideExternalCanvasChange(o: { diskCanonical: string; knownCanonicals: readonly string[]; hasLocalEdits: boolean; canvasLocked: boolean }): ExternalCanvasChangeAction {
	if (o.knownCanonicals.includes(o.diskCanonical)) {
		return 'ignore';
	}
	if (!o.hasLocalEdits || o.canvasLocked) {
		return 'reload';
	}
	return 'ask';
}
