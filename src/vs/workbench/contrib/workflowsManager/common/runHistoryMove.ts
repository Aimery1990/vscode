/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { VSBuffer } from '../../../../base/common/buffer.js';
import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import {
	formatRunTicketList, formatTicketRunFile, ITicketRunDetails, ITicketRunEntry, parseRunHistoryIndex, parseRunTicketList, parseTicketRunFile, RUN_HISTORY_DETAILS_FOLDER_NAME, RUN_HISTORY_FOLDER_NAME,
	RUN_HISTORY_INDEX_FILE_NAME, RUN_TICKET_LIST_FILE_NAME, sortRunsNewestFirst, TICKET_RUN_HISTORY_FILE_NAME
} from './ticketRunHistory.js';

/*
 * CI-199 (ANYAG-0865): moves the account's run history and workflow history into the tickets they belong to, once.
 *
 * Before: `accounts/<account>/run_history/index.json` + `runs/run_<id>.json` (one record per run of any ticket) and
 * `accounts/<account>/workflow_history/<the workflow's URI with every other character as _>_runs.json` (a second copy of
 * each workflow ticket's own `.agents/workflow_runs.json`).
 * After: `<ticket>/.agents/run_history.json` (the ticket's runs with their details) and `<ticket>/.agents/workflow_runs.json`
 * (unchanged place; runs only the old copy had are added), plus `accounts/<account>/tickets_with_runs.json` (which tickets
 * have runs, for the Records view).
 *
 * Steps: 1. copy both old folders to `<AnyAgent folder>/backups/<yyyymmdd-hhmm>_before_ci199/` (once; a backup already
 * made is reused); 2. merge every record into its ticket's file (by record id: running it again adds nothing);
 * 3. read every ticket file back and check each record is there; 4. only then remove the old folders. Records of tickets
 * whose folder no longer exists are not moved (they stay in the backup). Any error: the old folders stay, the next start
 * tries again.
 */

export interface IRunHistoryMoveResult {
	/** Nothing to move (the old folders are gone: done before). */
	readonly nothing: boolean;
	readonly backup?: URI;
	/** Records written into tickets now. */
	readonly moved: number;
	/** Records already in their ticket (an earlier, interrupted pass). */
	readonly already: number;
	/** Records of tickets that no longer exist (kept only in the backup). */
	readonly droppedGone: number;
	readonly tickets: number;
	/** Workflow runs added to `.agents/workflow_runs.json` files; old copies of tickets that are gone. */
	readonly workflowRunsAdded: number;
	readonly workflowFilesDropped: number;
	/** Old folders removed now. */
	readonly removed: readonly string[];
	/** Why the old folders were kept (a check failed); undefined: all fine. */
	readonly problem?: string;
}

const pad = (n: number) => String(n).padStart(2, '0');

/** `20261219-1430` */
export function backupStamp(d: Date): string {
	return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
}

export const CI199_BACKUP_SUFFIX = '_before_ci199';

async function readText(fileService: IFileService, uri: URI): Promise<string | undefined> {
	try {
		return (await fileService.readFile(uri)).value.toString();
	} catch {
		return undefined;
	}
}

/** The backup folder of this move: an existing `<stamp>_before_ci199` in `backups/`, else a new one named by `now`. */
async function backupFolder(fileService: IFileService, base: URI, now: Date): Promise<URI> {
	const backups = URI.joinPath(base, 'backups');
	try {
		const existing = ((await fileService.resolve(backups)).children ?? []).find(c => c.isDirectory && c.name.endsWith(CI199_BACKUP_SUFFIX));
		if (existing) {
			return existing.resource;
		}
	} catch {
		// no backups folder yet
	}
	return URI.joinPath(backups, `${backupStamp(now)}${CI199_BACKUP_SUFFIX}`);
}

/** The workflow ticket folder of a workflow URI (a folder, or a .json / .workflow file in it). */
function workflowFolder(workflowUri: string): URI | undefined {
	try {
		const uri = URI.parse(workflowUri);
		return /\.(json|workflow)$/i.test(uri.path) ? URI.joinPath(uri, '..') : uri;
	} catch {
		return undefined;
	}
}

/**
 * Moves `<accountDir>/run_history` and `<accountDir>/workflow_history` into the tickets (see above). `base` is the
 * AnyAgent folder (the backup goes to `<base>/backups/`).
 */
export async function moveRunHistoryIntoTickets(fileService: IFileService, base: URI, accountDir: URI, now = new Date()): Promise<IRunHistoryMoveResult> {
	const runDir = URI.joinPath(accountDir, RUN_HISTORY_FOLDER_NAME);
	const wfDir = URI.joinPath(accountDir, 'workflow_history');
	const hasRuns = await fileService.exists(runDir);
	const hasWf = await fileService.exists(wfDir);
	if (!hasRuns && !hasWf) {
		return { nothing: true, moved: 0, already: 0, droppedGone: 0, tickets: 0, workflowRunsAdded: 0, workflowFilesDropped: 0, removed: [] };
	}
	// 1. the backup (copied once; an existing copy of a folder is kept as it is)
	const backup = await backupFolder(fileService, base, now);
	for (const [dir, name] of [[runDir, RUN_HISTORY_FOLDER_NAME], [wfDir, 'workflow_history']] as const) {
		if (await fileService.exists(dir) && !(await fileService.exists(URI.joinPath(backup, name)))) {
			await fileService.copy(dir, URI.joinPath(backup, name), false);
		}
	}
	// 2. the run records, per ticket
	let moved = 0, already = 0, droppedGone = 0, tickets = 0;
	const problems: string[] = [];
	const expected = new Map<string, Set<string>>();
	if (hasRuns) {
		const index = parseRunHistoryIndex(await readText(fileService, URI.joinPath(runDir, RUN_HISTORY_INDEX_FILE_NAME)));
		const byTicket = new Map<string, ITicketRunEntry[]>();
		for (const r of index.runs) {
			const list = byTicket.get(r.ticketPath) ?? [];
			list.push(r);
			byTicket.set(r.ticketPath, list);
		}
		const listUri = URI.joinPath(accountDir, RUN_TICKET_LIST_FILE_NAME);
		const ticketList = parseRunTicketList(await readText(fileService, listUri));
		const listed = { ...ticketList.tickets };
		for (const [ticketPath, runs] of byTicket) {
			const folder = URI.parse(ticketPath);
			if (!(await fileService.exists(folder))) {
				droppedGone += runs.length;
				continue;
			}
			const fileUri = URI.joinPath(folder, '.agents', TICKET_RUN_HISTORY_FILE_NAME);
			const file = parseTicketRunFile(await readText(fileService, fileUri), ticketPath);
			const have = new Set(file.runs.map(r => r.id));
			const added: ITicketRunEntry[] = [];
			for (const r of runs) {
				if (have.has(r.id)) {
					already++;
					continue;
				}
				let details: ITicketRunDetails | undefined;
				try {
					const text = await readText(fileService, URI.joinPath(runDir, RUN_HISTORY_DETAILS_FOLDER_NAME, `${r.id.replace(/[^A-Za-z0-9_.-]/g, '_')}.json`));
					details = text ? JSON.parse(text) as ITicketRunDetails : undefined;
				} catch {
					details = undefined;
				}
				const { recordId: _id, ...body } = details ?? { recordId: r.id };
				added.push(details ? { ...r, details: body } : r);
			}
			expected.set(fileUri.toString(), new Set(runs.map(r => r.id)));
			tickets++;
			if (added.length) {
				// oldest first, as the store keeps them; no cap here (the store caps on the next run of the ticket)
				const all = sortRunsNewestFirst([...file.runs, ...added]).reverse() as ITicketRunEntry[];
				const lastRunNumber = Math.max(file.lastRunNumber, index.counters[ticketPath] ?? 0, ...all.map(r => r.runNumber ?? 0));
				await fileService.writeFile(fileUri, VSBuffer.fromString(formatTicketRunFile({ ...file, lastRunNumber, runs: all })));
				moved += added.length;
			}
			const newest = sortRunsNewestFirst([...file.runs, ...added])[0];
			if (newest) {
				listed[ticketPath] = { ...(newest.workspace ? { workspace: newest.workspace } : {}), lastRunAt: newest.endedAt ?? newest.startedAt };
			}
		}
		await fileService.writeFile(listUri, VSBuffer.fromString(formatRunTicketList({ ...ticketList, tickets: listed })));
		// 3. check every record is in its ticket now
		for (const [file, ids] of expected) {
			const back = new Set(parseTicketRunFile(await readText(fileService, URI.parse(file))).runs.map(r => r.id));
			const missing = [...ids].filter(id => !back.has(id));
			if (missing.length) {
				problems.push(`${missing.length} run(s) are not in ${URI.parse(file).fsPath}`);
			}
		}
	}
	// the workflow history: the old copies -> each workflow ticket's own .agents/workflow_runs.json
	let workflowRunsAdded = 0, workflowFilesDropped = 0;
	if (hasWf) {
		let children: { name: string; resource: URI; isDirectory: boolean }[] = [];
		try {
			children = (await fileService.resolve(wfDir)).children ?? [];
		} catch {
			children = [];
		}
		for (const child of children) {
			if (child.isDirectory || !child.name.endsWith('_runs.json')) {
				continue;
			}
			let runs: { runId?: string; workflowUri?: string; startedAt?: number }[] = [];
			try {
				const parsed = JSON.parse((await readText(fileService, child.resource)) ?? '[]');
				runs = Array.isArray(parsed) ? parsed : [];
			} catch {
				runs = [];
			}
			const uri = runs.find(r => typeof r?.workflowUri === 'string')?.workflowUri;
			const folder = uri ? workflowFolder(uri) : undefined;
			if (!folder || !(await fileService.exists(folder))) {
				workflowFilesDropped++;
				continue;
			}
			const primary = URI.joinPath(folder, '.agents', 'workflow_runs.json');
			let have: { runId?: string; startedAt?: number }[] = [];
			try {
				const parsed = JSON.parse((await readText(fileService, primary)) ?? '[]');
				have = Array.isArray(parsed) ? parsed : [];
			} catch {
				problems.push(`${primary.fsPath} could not be read`);
				continue;
			}
			const ids = new Set(have.map(r => r?.runId));
			const add = runs.filter(r => r?.runId && !ids.has(r.runId));
			if (add.length) {
				const all = [...have, ...add].sort((a, b) => (b?.startedAt || 0) - (a?.startedAt || 0));
				await fileService.writeFile(primary, VSBuffer.fromString(JSON.stringify(all)));
				workflowRunsAdded += add.length;
				const back = JSON.parse((await readText(fileService, primary)) ?? '[]') as { runId?: string }[];
				if (!add.every(r => back.some(b => b?.runId === r.runId))) {
					problems.push(`the runs of ${primary.fsPath} did not all arrive`);
				}
			}
		}
	}
	// 4. remove the old folders only when everything arrived
	const removed: string[] = [];
	if (!problems.length) {
		for (const dir of [runDir, wfDir]) {
			if (await fileService.exists(dir)) {
				await fileService.del(dir, { recursive: true, useTrash: false });
				removed.push(dir.fsPath);
			}
		}
	}
	return { nothing: false, backup, moved, already, droppedGone, tickets, workflowRunsAdded, workflowFilesDropped, removed, ...(problems.length ? { problem: problems.join('; ') } : {}) };
}
