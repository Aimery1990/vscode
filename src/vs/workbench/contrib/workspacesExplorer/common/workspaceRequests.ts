/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * CI-113: the workspace request inbox. A script or AI agent outside the app registers a workspace folder that already
 * exists by dropping a small JSON file into `<AnyAgent global folder>/workspace_requests/`:
 *
 *     { "action": "add", "path": "/abs/workspace/folder", "requestedBy": "AI Agent", "at": "2026-12-02T21:00:00Z" }
 *
 * The app reads pending requests at startup (once the signed-in account's list is loaded), while running (file
 * watcher) and on Refresh. Each request goes through the same checks as "Add Existing Workspace..." (UI-85); the file is
 * then moved to `workspace_requests/processed/` with the outcome added (`status`, `outcome`, `message`, ...), so the
 * script can read the result. Nothing is executed and nothing is written into the workspace folder.
 * This module holds the parts that need no workbench: parsing and validation, the processing loop and the messages.
 */

import { VSBuffer } from '../../../../base/common/buffer.js';
import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { ExistingWorkspaceAddDecision } from './workspaceAddExisting.js';

/** Subfolder of the inbox the handled requests are moved to. */
export const WORKSPACE_REQUESTS_PROCESSED_FOLDER = 'processed';
/** A request file larger than this is refused (requests are a few hundred bytes). */
export const WORKSPACE_REQUEST_MAX_BYTES = 64 * 1024;
/** At most this many requests are handled per pass (the rest wait for the next pass). */
export const WORKSPACE_REQUESTS_MAX_PER_PASS = 50;
/** A request file that is not valid JSON yet and is younger than this may still be being written: it is retried later. */
export const WORKSPACE_REQUEST_SETTLE_MS = 3000;

export const WORKSPACE_REQUEST_ACTIONS = ['add'] as const;
export type WorkspaceRequestAction = typeof WORKSPACE_REQUEST_ACTIONS[number];

export interface IWorkspaceRequest {
	readonly action: WorkspaceRequestAction;
	/** Absolute local folder path (trailing separators removed). */
	readonly path: string;
	/** Who asked (shown in the notification), e.g. "AI Agent". */
	readonly requestedBy?: string;
	/** When it was asked (free text, kept as written). */
	readonly at?: string;
}

/** The fields of a request file that could be read, kept in the processed record even when the request is invalid. */
export interface IWorkspaceRequestFields {
	readonly action?: string;
	readonly path?: string;
	readonly requestedBy?: string;
	readonly at?: string;
}

export type WorkspaceRequestParseResult =
	| { readonly ok: true; readonly request: IWorkspaceRequest }
	| { readonly ok: false; readonly error: string; readonly fields: IWorkspaceRequestFields; readonly notJson?: boolean };

/** Outcome of one request, written to the processed file. */
export type WorkspaceRequestOutcome =
	| 'added' | 'addedBack' | 'alreadyListed'
	| 'notWorkspace' | 'insideListed' | 'containsListed' | 'codeClash'
	| 'invalidRequest' | 'folderNotFound' | 'failed';

export type WorkspaceRequestStatus = 'ok' | 'error';

/** The processed file: the request fields plus the outcome. */
export interface IWorkspaceRequestRecord extends IWorkspaceRequestFields {
	readonly status: WorkspaceRequestStatus;
	readonly outcome: WorkspaceRequestOutcome;
	readonly message: string;
	/** The workspace that is now in the list (status ok). */
	readonly workspace?: { readonly name: string; readonly code?: string; readonly path: string };
	/** A listed workspace the request clashed with (inside / around it, same code). */
	readonly conflictsWith?: string;
	/** A folder that is not a workspace: a workspace found one level up or down. */
	readonly suggestion?: string;
	/** The request file name (inside the inbox). */
	readonly file: string;
	/** The account whose workspace list the request applied to. */
	readonly account: string;
	readonly processedAt: string;
	/** An unreadable request: the start of its text. */
	readonly raw?: string;
}

/** What the add step (the app's `addExistingWorkspace`) reports back. */
export interface IWorkspaceRequestAddOutcome {
	readonly decision: ExistingWorkspaceAddDecision;
	readonly message: string;
	/** The workspace to show (the added one or the listed one it matched; for a clash the listed one). */
	readonly workspacePath?: string;
	/** Display name of the requested workspace (its Title, else the folder name). */
	readonly name?: string;
	readonly code?: string;
	readonly suggestionPath?: string;
}

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

function cleanText(value: unknown, max: number): string | undefined {
	if (typeof value !== 'string') {
		return undefined;
	}
	const text = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
	if (!text) {
		return undefined;
	}
	return text.length > max ? text.slice(0, max - 1) + '…' : text;
}

/**
 * Validates the `path` of a request: an absolute LOCAL folder path. Refused: not a string, empty, a URL, `~`, a relative
 * path, a network path (`\\server\x`), `.` / `..` segments, control characters. Returns the path without trailing
 * separators, or the error text.
 */
export function validateWorkspaceRequestPath(raw: unknown, isWindows: boolean): { readonly ok: true; readonly path: string } | { readonly ok: false; readonly error: string } {
	if (typeof raw !== 'string' || !raw.trim()) {
		return { ok: false, error: 'The request has no "path": give the absolute path of the workspace folder.' };
	}
	const value = raw.trim();
	if (value.length > 4096 || CONTROL_CHARS.test(value)) {
		return { ok: false, error: 'The "path" is not a valid folder path.' };
	}
	if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(value)) {
		return { ok: false, error: `"${value}" is a URL. Give the absolute path of a local folder.` };
	}
	if (value.startsWith('~')) {
		return { ok: false, error: `"${value}" starts with ~. Give the full absolute path of the folder.` };
	}
	if (value.startsWith('\\\\') || value.startsWith('//')) {
		return { ok: false, error: `"${value}" is a network path. Only local folders can be added.` };
	}
	const absolute = isWindows ? /^[a-zA-Z]:[\\/]/.test(value) : value.startsWith('/');
	if (!absolute) {
		return { ok: false, error: `"${value}" is not an absolute path. Give the full path of the folder, e.g. /Users/you/Documents/My-Workspace.` };
	}
	if (value.split(/[\\/]+/).some(segment => segment === '.' || segment === '..')) {
		return { ok: false, error: `"${value}" contains "." or ".." segments. Give the plain absolute path of the folder.` };
	}
	let end = value.length;
	while (end > 1 && (value[end - 1] === '/' || value[end - 1] === '\\') && !(isWindows && end === 3)) {
		end--;
	}
	return { ok: true, path: value.substring(0, end) };
}

/** Parses and validates the text of a request file. */
export function parseWorkspaceRequest(text: string, isWindows: boolean): WorkspaceRequestParseResult {
	let data: unknown;
	try {
		data = JSON.parse(text);
	} catch {
		return { ok: false, notJson: true, error: 'The request file is not valid JSON.', fields: {} };
	}
	if (!data || typeof data !== 'object' || Array.isArray(data)) {
		return { ok: false, error: 'The request file must hold one JSON object such as {"action": "add", "path": "/abs/folder"}.', fields: {} };
	}
	const obj = data as Record<string, unknown>;
	const fields: IWorkspaceRequestFields = {
		action: cleanText(obj.action, 40),
		path: typeof obj.path === 'string' ? obj.path.slice(0, 4096) : undefined,
		requestedBy: cleanText(obj.requestedBy, 80),
		at: cleanText(obj.at, 64)
	};
	if (!fields.action) {
		return { ok: false, error: 'The request has no "action". Use "add".', fields };
	}
	const action = fields.action.toLowerCase();
	if (!(WORKSPACE_REQUEST_ACTIONS as readonly string[]).includes(action)) {
		return { ok: false, error: `Unknown action "${fields.action}". Only "add" is supported (it adds an existing workspace folder to the list).`, fields };
	}
	const checked = validateWorkspaceRequestPath(obj.path, isWindows);
	if (!checked.ok) {
		return { ok: false, error: checked.error, fields };
	}
	return { ok: true, request: { action: 'add', path: checked.path, requestedBy: fields.requestedBy, at: fields.at } };
}

/** True for a file in the inbox that is a pending request (`*.json`, not hidden; `*.json.tmp` files are still being written). */
export function isPendingWorkspaceRequestFile(name: string): boolean {
	return name.toLowerCase().endsWith('.json') && !name.startsWith('.');
}

/** Maps the add decision to the record's status and outcome. */
export function toWorkspaceRequestOutcome(decision: ExistingWorkspaceAddDecision): { readonly status: WorkspaceRequestStatus; readonly outcome: WorkspaceRequestOutcome } {
	switch (decision.kind) {
		case 'add': return { status: 'ok', outcome: decision.readded ? 'addedBack' : 'added' };
		case 'alreadyListed': return { status: 'ok', outcome: 'alreadyListed' };
		default: return { status: 'error', outcome: decision.kind };
	}
}

/** The one short notification for a handled request. */
export function describeWorkspaceRequestRecord(record: IWorkspaceRequestRecord): { readonly severity: 'info' | 'warning'; readonly message: string } {
	const by = record.requestedBy ? ` (requested by ${record.requestedBy})` : '';
	const name = record.workspace?.name;
	switch (record.outcome) {
		case 'added':
			return { severity: 'info', message: `Workspace '${name}' was added${by}.` };
		case 'addedBack':
			return { severity: 'info', message: `Workspace '${name}' was added back to the list${by}.` };
		case 'alreadyListed':
			return { severity: 'info', message: `Workspace '${name}' is already in the list${by}.` };
		default:
			return { severity: 'warning', message: `A workspace request${by} was not applied: ${record.message}` };
	}
}

/** More requests than this in one pass are announced with one summary notification instead of one each. */
export const WORKSPACE_REQUESTS_MAX_SINGLE_NOTIFICATIONS = 3;

/**
 * The notification for the requests of one pass: one per request (up to {@link WORKSPACE_REQUESTS_MAX_SINGLE_NOTIFICATIONS}),
 * else one summary (`processedFolder`: where the details are).
 */
export function describeWorkspaceRequestPass(records: readonly IWorkspaceRequestRecord[], processedFolder: string): readonly { readonly severity: 'info' | 'warning'; readonly message: string; readonly record?: IWorkspaceRequestRecord }[] {
	if (records.length <= WORKSPACE_REQUESTS_MAX_SINGLE_NOTIFICATIONS) {
		return records.map(record => ({ ...describeWorkspaceRequestRecord(record), record }));
	}
	const ok = records.filter(r => r.status === 'ok');
	const failed = records.filter(r => r.status !== 'ok');
	const names = ok.map(r => `'${r.workspace?.name}'`).join(', ');
	const parts = [`${records.length} workspace requests were handled: ${ok.length} applied${names ? ` (${names})` : ''}, ${failed.length} not applied.`];
	if (failed.length) {
		parts.push(`First reason: ${failed[0].message} All results are in ${processedFolder}.`);
	}
	return [{ severity: failed.length ? 'warning' : 'info', message: parts.join(' ') }];
}

export interface IWorkspaceRequestProcessorDeps {
	readonly fileService: IFileService;
	/** The inbox folder (`<global folder>/workspace_requests`). */
	readonly inbox: URI;
	readonly isWindows: boolean;
	/** The signed-in account whose list the requests apply to (recorded). */
	readonly account: string;
	readonly now: () => Date;
	/** Adds the folder to the list (the app's UI-85 `addExistingWorkspace`). */
	add(folder: URI): Promise<IWorkspaceRequestAddOutcome>;
	/** Request files to leave alone (e.g. ones whose processed file could not be written before). */
	readonly skip?: ReadonlySet<string>;
	/** CI-186: where the handled requests are recorded (default `<inbox>/processed`); the app uses the account's own folder. */
	readonly processedFolder?: URI;
}

export interface IWorkspaceRequestPassResult {
	readonly records: readonly IWorkspaceRequestRecord[];
	/** Files that were still being written (not JSON yet): retry later. */
	readonly deferred: readonly string[];
	/** Files whose processed record could not be written or whose request could not be removed. */
	readonly stuck: readonly string[];
}

async function handleOne(deps: IWorkspaceRequestProcessorDeps, file: URI, name: string, mtime: number, size: number): Promise<IWorkspaceRequestRecord | 'deferred'> {
	const base = { file: name, account: deps.account || 'unauthenticated', processedAt: deps.now().toISOString() };
	if (size > WORKSPACE_REQUEST_MAX_BYTES) {
		return { ...base, status: 'error', outcome: 'invalidRequest', message: `The request file is too large (${size} bytes; at most ${WORKSPACE_REQUEST_MAX_BYTES}).` };
	}
	let text: string;
	try {
		text = (await deps.fileService.readFile(file)).value.toString();
	} catch (err) {
		return { ...base, status: 'error', outcome: 'failed', message: `The request file could not be read: ${(err as Error | undefined)?.message ?? String(err)}` };
	}
	const parsed = parseWorkspaceRequest(text, deps.isWindows);
	if (!parsed.ok) {
		if (parsed.notJson && deps.now().getTime() - mtime < WORKSPACE_REQUEST_SETTLE_MS) {
			return 'deferred';
		}
		return { ...base, ...parsed.fields, status: 'error', outcome: 'invalidRequest', message: parsed.error, raw: parsed.notJson ? text.slice(0, 2000) : undefined };
	}
	const request = parsed.request;
	const fields = { action: request.action, path: request.path, requestedBy: request.requestedBy, at: request.at };
	const folder = URI.file(request.path);
	try {
		const stat = await deps.fileService.stat(folder);
		if (!stat.isDirectory) {
			return { ...base, ...fields, status: 'error', outcome: 'folderNotFound', message: `"${request.path}" is a file, not a folder. Give the workspace folder (the one that contains .agents).` };
		}
	} catch {
		return { ...base, ...fields, status: 'error', outcome: 'folderNotFound', message: `The folder "${request.path}" does not exist.` };
	}
	let added: IWorkspaceRequestAddOutcome;
	try {
		added = await deps.add(folder);
	} catch (err) {
		return { ...base, ...fields, status: 'error', outcome: 'failed', message: `The workspace could not be added: ${(err as Error | undefined)?.message ?? String(err)}` };
	}
	const { status, outcome } = toWorkspaceRequestOutcome(added.decision);
	return {
		...base, ...fields, status, outcome, message: added.message,
		workspace: status === 'ok' ? { name: added.name ?? request.path.split(/[\\/]/).pop() ?? request.path, code: added.code, path: added.workspacePath ?? request.path } : undefined,
		conflictsWith: status === 'error' && added.workspacePath ? added.workspacePath : undefined,
		suggestion: added.suggestionPath
	};
}

/**
 * One pass over the inbox: every pending request (oldest name first, at most {@link WORKSPACE_REQUESTS_MAX_PER_PASS}) is
 * handled, its record written to `processed/<same name>` and the request file deleted. Never throws for a bad request.
 */
export async function processWorkspaceRequestInbox(deps: IWorkspaceRequestProcessorDeps): Promise<IWorkspaceRequestPassResult> {
	const records: IWorkspaceRequestRecord[] = [];
	const deferred: string[] = [];
	const stuck: string[] = [];
	let children;
	try {
		children = (await deps.fileService.resolve(deps.inbox, { resolveMetadata: true })).children ?? [];
	} catch {
		return { records, deferred, stuck }; // no inbox yet: nothing to do
	}
	const pending = children
		.filter(c => c.isFile && isPendingWorkspaceRequestFile(c.name) && !deps.skip?.has(c.name))
		.sort((a, b) => a.name.localeCompare(b.name))
		.slice(0, WORKSPACE_REQUESTS_MAX_PER_PASS);
	const processedFolder = deps.processedFolder ?? URI.joinPath(deps.inbox, WORKSPACE_REQUESTS_PROCESSED_FOLDER);
	for (const entry of pending) {
		const result = await handleOne(deps, entry.resource, entry.name, entry.mtime ?? 0, entry.size ?? 0);
		if (result === 'deferred') {
			deferred.push(entry.name);
			continue;
		}
		records.push(result);
		try {
			await deps.fileService.writeFile(URI.joinPath(processedFolder, entry.name), VSBuffer.fromString(JSON.stringify(result, undefined, 2) + '\n'));
			await deps.fileService.del(entry.resource);
		} catch {
			stuck.push(entry.name);
		}
	}
	return { records, deferred, stuck };
}
