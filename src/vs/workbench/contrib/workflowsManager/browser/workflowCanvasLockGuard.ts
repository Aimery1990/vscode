/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * CI-100: the one place every programmatic writer of a workflow / Sub-Workflow canvas file goes through.
 *
 * `guardCanvasWrite` reads the file on disk and refuses a write to a locked canvas (see `decideCanvasWrite`): it throws
 * a `WorkflowLockedError` ("Workflow FINDJ-XXXX is locked; unlock it first."), writes a warning entry into the ticket's
 * work log (standard TicketWorklogStorage) and shows a notification, both at most once per source and workflow per
 * short window. `setCanvasLockFile` is the Lock / Unlock button (canvas, ticket page): it changes only the lock keys
 * and logs the change.
 */

import { VSBuffer } from '../../../../base/common/buffer.js';
import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { INotificationService, Severity } from '../../../../platform/notification/common/notification.js';
import { TicketWorklogStorage } from '../../workspacesExplorer/browser/ticketWorklogStorage.js';
import { CanvasLockNoticeThrottle, ICanvasLock, WorkflowLockedError, applyCanvasLock, decideCanvasWrite, describeCanvasChange, readCanvasLock } from '../common/workflowCanvasLock.js';

/** Notices and work-log warnings of refused writes: one per source and workflow per 10 s. */
const noticeThrottle = new CanvasLockNoticeThrottle(10_000);
const worklogThrottle = new CanvasLockNoticeThrottle(10_000);

/** The ticket folder of a canvas file `<folder>/.agents/<file>.json`, else `undefined` (e.g. a pure diagram file). */
export function canvasTicketFolderOf(fileUri: URI): URI | undefined {
	const parts = fileUri.path.split('/');
	if (parts.length < 3 || parts[parts.length - 2] !== '.agents') {
		return undefined;
	}
	return fileUri.with({ path: parts.slice(0, -2).join('/') || '/' });
}

/** The ticket ID of a ticket folder (`- **Ticket ID**:` of its ticket.md), else its folder name. */
export async function readCanvasTicketId(fileService: IFileService, folder: URI): Promise<string> {
	try {
		const text = (await fileService.readFile(URI.joinPath(folder, '.agents', 'ticket.md'))).value.toString();
		const id = (text.match(/^-\s*\*\*Ticket ID\*\*:\s*(.+)$/m) || [])[1]?.trim();
		if (id && id !== 'None') {
			return id;
		}
	} catch { /* no ticket.md */ }
	return folder.path.split('/').filter(Boolean).pop() || folder.toString();
}

async function readCanvasFile(fileService: IFileService, fileUri: URI): Promise<{ exists: boolean; parsed: unknown }> {
	try {
		if (!await fileService.exists(fileUri)) {
			return { exists: false, parsed: undefined };
		}
		const text = (await fileService.readFile(fileUri)).value.toString();
		try {
			return { exists: true, parsed: JSON.parse(text) };
		} catch {
			return { exists: true, parsed: undefined };
		}
	} catch {
		return { exists: false, parsed: undefined };
	}
}

/** The lock of a canvas file on disk (unlocked when it is missing or unreadable). */
export async function readCanvasFileLock(fileService: IFileService, fileUri: URI): Promise<ICanvasLock> {
	return readCanvasLock((await readCanvasFile(fileService, fileUri)).parsed);
}

export interface ICanvasGuardOptions {
	/** Who or what writes, e.g. "AI tool anyagent_delete_ticket", "Extract to Sub-Workflow", "Sub-Workflow migration". */
	readonly source: string;
	readonly notificationService?: INotificationService;
	/** The Lock / Unlock button: a change of only the lock keys is allowed. */
	readonly allowLockChange?: boolean;
	/** The run engine: a change of only the run telemetry keys is allowed (the definition stays as it is). */
	readonly allowRunStateOnly?: boolean;
	/** What the writer tried to change, when there is no `next` content (e.g. "delete the ticket"). */
	readonly change?: string;
}

/**
 * Refuses (throws `WorkflowLockedError`, after the work-log warning and the notification) when writing `next` (parsed
 * canvas content; `undefined` = delete / replace in an unknown way) to the canvas file `fileUri` is not allowed by its lock.
 */
export async function guardCanvasWrite(fileService: IFileService, fileUri: URI, next: unknown, options: ICanvasGuardOptions): Promise<void> {
	const current = await readCanvasFile(fileService, fileUri);
	if (!current.exists) {
		return;
	}
	const decision = decideCanvasWrite(current.parsed, next, options);
	if (decision.allowed) {
		return;
	}
	throw await reportBlockedCanvasWrite(fileService, fileUri, {
		source: options.source,
		change: options.change ?? describeCanvasChange(current.parsed, next),
		notificationService: options.notificationService
	});
}

/**
 * Records a refused write to the locked canvas file `fileUri` (work-log warning + notification, throttled) and returns
 * the error for the caller to throw / return.
 */
export async function reportBlockedCanvasWrite(fileService: IFileService, fileUri: URI, o: { source: string; change: string; notificationService?: INotificationService; at?: Date }): Promise<WorkflowLockedError> {
	const folder = canvasTicketFolderOf(fileUri);
	const ticketId = folder ? await readCanvasTicketId(fileService, folder) : fileUri.path.split('/').pop() || fileUri.toString();
	const error = new WorkflowLockedError(ticketId, o.source, o.change);
	const key = `${o.source}|${fileUri.toString()}`;
	const at = o.at ?? new Date();
	if (folder && worklogThrottle.shouldNotify(`${key}|${o.change}`, at.getTime())) {
		try {
			await new TicketWorklogStorage(fileService).saveWorklog(folder, {
				update_summary: `Warning: blocked a change to locked workflow ${ticketId}`,
				update_details: [
					`- Who / what: ${o.source}`,
					`- When: ${at.toISOString()}`,
					`- Tried to change: ${o.change}`,
					`- File: ${fileUri.path.split('/').slice(-2).join('/')}`,
					'- Result: refused (the workflow is locked; unlock it first). The file was not changed.'
				].join('\n'),
				update_by: o.source,
				entry_kind: 'workflow_lock_warning'
			}, { customDate: at });
		} catch (err) {
			console.error('[CI-100] Could not write the lock warning into the work log:', err);
		}
	}
	if (o.notificationService && noticeThrottle.shouldNotify(key, at.getTime())) {
		o.notificationService.notify({
			severity: Severity.Warning,
			message: `Blocked a change to locked workflow ${ticketId} from ${o.source}. Unlock it first to change it.`
		});
	}
	return error;
}

/**
 * The Lock / Unlock button: sets or clears the lock keys of the canvas file (nothing else changes) and logs it in the
 * ticket's work log. Returns the new lock; `undefined` when the file does not exist or is not a canvas.
 */
export async function setCanvasLockFile(fileService: IFileService, fileUri: URI, locked: boolean, by: string): Promise<ICanvasLock | undefined> {
	const current = await readCanvasFile(fileService, fileUri);
	if (!current.exists || !current.parsed || typeof current.parsed !== 'object' || Array.isArray(current.parsed)) {
		return undefined;
	}
	const before = readCanvasLock(current.parsed);
	const lock: ICanvasLock = locked ? { locked: true, lockedAt: new Date().toISOString(), lockedBy: by || 'User' } : { locked: false };
	if (before.locked === locked) {
		return before;
	}
	const next = applyCanvasLock(current.parsed as object, lock);
	// A Sub-Workflow definition is written tab-indented with a final newline (serializeSubWorkflowDefinition); a workflow canvas as is
	const isSubWorkflow = fileUri.path.endsWith('/sub_workflow.json');
	await fileService.writeFile(fileUri, VSBuffer.fromString(isSubWorkflow ? JSON.stringify(next, null, '\t') + '\n' : JSON.stringify(next)));
	const folder = canvasTicketFolderOf(fileUri);
	if (folder) {
		const ticketId = await readCanvasTicketId(fileService, folder);
		try {
			await new TicketWorklogStorage(fileService).saveWorklog(folder, {
				update_summary: locked ? `Locked workflow ${ticketId}` : `Unlocked workflow ${ticketId}`,
				update_details: locked
					? `- ${by || 'User'} locked the canvas: it is read-only, and AI tools, scripts, migrations and template updates can not change it until it is unlocked. Runs still work.`
					: `- ${by || 'User'} unlocked the canvas: it can be edited again.`,
				update_by: by || 'User',
				entry_kind: 'workflow_lock'
			});
		} catch (err) {
			console.error('[CI-100] Could not log the lock change:', err);
		}
	}
	return lock;
}
