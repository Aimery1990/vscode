/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { VSBuffer } from '../../../../base/common/buffer.js';
import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { ICompletionResult } from './ticketCompletionRule.js';
import { ITicketChangeRecord, parseTicketChangeRecords, ticketChangeRecordMatchesField } from './ticketChangeLog.js';

/**
 * CI-86: who set a ticket's status: the system (the completion rule, the dependency updater, a run's "on unsuccessful
 * run" status) or a person (a manual edit, an AI tool on the user's behalf, or unknown).
 *
 * An automatic Blocked is cleared (to the workspace's In Progress status) once the completion rule only waits again
 * (nothing failed any more); a Blocked set by a person is never cleared automatically.
 *
 * Provenance:
 * 1. going forward, every automatic status write leaves a marker, `.agents/status_provenance.json`
 *    (`{ status, setBy: "system", source, at }`). It counts while the status is still the marked one and no later
 *    status change is in the work log (a person who changed the status after it wins);
 * 2. otherwise (existing tickets) the newest status change in the work log (`.agents/Worklogs/*.log`) that set the
 *    current status decides: a Workflow entry written by the completion rule ("... failed → Blocked",
 *    "Blocked by ... → Blocked", "Blocked: last run failed ... → Blocked") is automatic, anything else is manual;
 * 3. nothing found: manual (unknown provenance is never cleared).
 */

export const STATUS_PROVENANCE_FILE_NAME = 'status_provenance.json';

/** How many of the newest work log files are searched for the latest status change. */
const MAX_WORKLOG_FILES = 40;
/** A status change logged up to this long after the marker is the marker's own write. */
const MARKER_TOLERANCE_MS = 2000;

export interface IStatusProvenanceMarker {
	readonly status: string;
	readonly setBy: 'system';
	/** What set it, e.g. "Completion rule" or "Ticket Run (unsuccessful run)". */
	readonly source: string;
	/** ISO time. */
	readonly at: string;
}

export type StatusProvenance = 'automatic' | 'manual';

/** The latest status change found in a ticket's work log. */
export interface IStatusChangeLogRecord {
	readonly actor: string;
	readonly actorName?: string;
	readonly newStatus?: string;
	/** Epoch ms. */
	readonly at: number;
}

function sameText(a: string | undefined, b: string | undefined): boolean {
	return (a || '').trim().toLowerCase() === (b || '').trim().toLowerCase();
}

export function serializeStatusProvenance(status: string, source: string, at: Date): string {
	const marker: IStatusProvenanceMarker = { status, setBy: 'system', source, at: at.toISOString() };
	return JSON.stringify(marker, undefined, '\t');
}

export function parseStatusProvenance(text: string | undefined): IStatusProvenanceMarker | undefined {
	if (!text) {
		return undefined;
	}
	try {
		const raw = JSON.parse(text);
		if (raw && typeof raw === 'object' && typeof raw.status === 'string' && raw.setBy === 'system' && typeof raw.at === 'string' && !isNaN(Date.parse(raw.at))) {
			return { status: raw.status, setBy: 'system', source: typeof raw.source === 'string' ? raw.source : '', at: raw.at };
		}
	} catch {
		// not a marker
	}
	return undefined;
}

/**
 * Whether a Workflow actor name is one the completion rule / dependency updater writes for an automatic Blocked:
 * "Children ANYAG-0006, ANYAG-0007 failed → Blocked" (CI-62), "Blocked by child X. → Blocked",
 * "Blocked: last run failed at "Y". → Blocked" (CI-75).
 */
export function isAutomaticBlockActorName(name: string | undefined): boolean {
	const n = (name || '').trim();
	return /→/.test(n) && (/\bfailed\b[^→]*→/i.test(n) || /^Blocked( by\b|:)/i.test(n));
}

/** Whether a logged status change was made automatically by the system (see {@link isAutomaticBlockActorName}). */
export function isAutomaticStatusChange(record: Pick<IStatusChangeLogRecord, 'actor' | 'actorName'>): boolean {
	return record.actor === 'Workflow' && isAutomaticBlockActorName(record.actorName);
}

/** The newest status change among work log entries (their texts, oldest first: on equal times the later one wins). */
export function latestStatusChange(entryTexts: readonly string[]): IStatusChangeLogRecord | undefined {
	let latest: IStatusChangeLogRecord | undefined;
	for (const text of entryTexts) {
		for (const r of parseTicketChangeRecords(text)) {
			if (!ticketChangeRecordMatchesField(r, 'status')) {
				continue;
			}
			const at = Date.parse(r.at);
			if (isNaN(at)) {
				continue;
			}
			if (!latest || at >= latest.at) {
				latest = toLogRecord(r, at);
			}
		}
	}
	return latest;
}

function toLogRecord(r: ITicketChangeRecord, at: number): IStatusChangeLogRecord {
	return { actor: r.actor, ...(r.actorName ? { actorName: r.actorName } : {}), ...(r.new !== undefined ? { newStatus: r.new } : {}), at };
}

/** Who set `currentStatus` (pure). See the module comment for the order. */
export function decideStatusProvenance(input: {
	readonly currentStatus: string | undefined;
	readonly marker?: IStatusProvenanceMarker;
	readonly latestLogged?: IStatusChangeLogRecord;
}): StatusProvenance {
	const { currentStatus, marker, latestLogged } = input;
	if (!currentStatus?.trim()) {
		return 'manual';
	}
	if (marker && sameText(marker.status, currentStatus)) {
		const markedAt = Date.parse(marker.at);
		if (!latestLogged || latestLogged.at <= markedAt + MARKER_TOLERANCE_MS) {
			return 'automatic';
		}
	}
	if (latestLogged && sameText(latestLogged.newStatus, currentStatus) && isAutomaticStatusChange(latestLogged)) {
		return 'automatic';
	}
	return 'manual';
}

// ---------------------------------------------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------------------------------------------

/** Records that the system set `status` on the ticket in `ticketFolder` (never throws). */
export async function writeStatusProvenance(fileService: IFileService, ticketFolder: URI, status: string, source: string, at: Date = new Date()): Promise<void> {
	try {
		await fileService.writeFile(URI.joinPath(ticketFolder, '.agents', STATUS_PROVENANCE_FILE_NAME), VSBuffer.fromString(serializeStatusProvenance(status, source, at)));
	} catch {
		// the work log fallback still applies
	}
}

/** The newest status change in the ticket's work log files (the newest {@link MAX_WORKLOG_FILES}; never throws). */
export async function readLatestStatusChange(fileService: IFileService, ticketFolder: URI): Promise<IStatusChangeLogRecord | undefined> {
	try {
		const dir = URI.joinPath(ticketFolder, '.agents', 'Worklogs');
		const names = ((await fileService.resolve(dir)).children ?? [])
			.filter(c => !c.isDirectory && /\.log$/i.test(c.name))
			.map(c => c.name)
			.sort((a, b) => b.localeCompare(a))
			.slice(0, MAX_WORKLOG_FILES)
			.reverse(); // oldest first: a later entry wins a tie on the change time
		const texts: string[] = [];
		for (const name of names) {
			try {
				texts.push((await fileService.readFile(URI.joinPath(dir, name), { length: 65536 })).value.toString());
			} catch {
				// skip
			}
		}
		return latestStatusChange(texts);
	} catch {
		return undefined;
	}
}

/** Who set the ticket's current status (reads the marker and the work log; never throws). */
export async function readStatusProvenance(fileService: IFileService, ticketFolder: URI, currentStatus: string | undefined): Promise<StatusProvenance> {
	let marker: IStatusProvenanceMarker | undefined;
	try {
		marker = parseStatusProvenance((await fileService.readFile(URI.joinPath(ticketFolder, '.agents', STATUS_PROVENANCE_FILE_NAME), { length: 4096 })).value.toString());
	} catch {
		marker = undefined;
	}
	return decideStatusProvenance({ currentStatus, marker, latestLogged: await readLatestStatusChange(fileService, ticketFolder) });
}

// ---------------------------------------------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------------------------------------------

/** The work log summary of an automatic Blocked cleared by the completion rule. */
export function unblockWorkLogSummary(inProgressStatus: string): string {
	return `No child or dependency is blocked any more → ${inProgressStatus}`;
}

/**
 * The completion text (status chip tooltip, "Run Ticket and Its Children" line) while the rule waits and the ticket is
 * Blocked: an automatic Blocked is (being) cleared; a Blocked set by a person stays.
 */
export function describeWaitingWhileBlocked(result: ICompletionResult, provenance: StatusProvenance, inProgressStatus: string): ICompletionResult {
	if (result.result !== 'waiting') {
		return result;
	}
	const waiting = result.tooltip;
	const sentence = provenance === 'automatic'
		? `No child or dependency is blocked any more; the automatic Blocked is cleared to ${inProgressStatus} (${waiting}).`
		: `Blocked by a person: nothing it follows is blocked, but a status set by a person is never cleared automatically (${waiting}).`;
	return { ...result, reasons: [sentence], tooltip: sentence.replace(/\.$/, ''), resultLine: sentence };
}
