/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Sequencer } from '../../../../base/common/async.js';

/**
 * UI-51: the run history behind the "Records" view, like a CI job's build history: every run of a ticket or a workflow
 * is its own record, numbered per ticket (#1, #2, …), kept even when the same ticket runs several times in a row.
 *
 * CI-199 (ANYAG-0865): the runs of a ticket are kept IN THE TICKET, one file:
 * - `<ticket>/.agents/run_history.json` ({@link ITicketRunFile}): the ticket's runs, oldest first, each record with what
 *   happened in it ({@link ITicketRunDetails}: per step status, duration, output and log tail, each shortened to
 *   {@link RUN_DETAIL_TEXT_LIMIT} characters, Check results, the status before / after, workflow node runs), and the
 *   last #n handed out. Deleting the ticket deletes its runs.
 * - `<AnyAgent folder>/accounts/<account>/tickets_with_runs.json` ({@link IRunTicketList}): only WHICH tickets have runs
 *   (their folders and when they last ran), so the Records view can show the runs of every workspace without searching
 *   them. A ticket whose file is gone (the ticket was deleted) leaves the list the next time it is written.
 * Kept per ticket: the last {@link RUN_HISTORY_MAX_RUNS} runs or {@link RUN_HISTORY_MAX_AGE_DAYS} days, whichever is
 * smaller; the details only for its last {@link RUN_HISTORY_MAX_DETAILED} runs (older runs keep their record).
 * Writes of one process are serialized ({@link TicketRunHistoryStore}); every change re-reads the ticket's file first,
 * so another window or the CLI loses nothing but a truly simultaneous write.
 * Before CI-199 the runs were in `accounts/<account>/run_history/index.json` + `runs/<record id>.json`
 * (moved into the tickets once: ticketRunHistoryMove.ts).
 */

/** Before CI-199: the account's run history folder (`accounts/<account>/run_history/index.json` + `runs/`). */
export const RUN_HISTORY_FOLDER_NAME = 'run_history';
export const RUN_HISTORY_INDEX_FILE_NAME = 'index.json';
export const RUN_HISTORY_DETAILS_FOLDER_NAME = 'runs';
/** CI-199: the runs of a ticket, `<ticket>/.agents/run_history.json`. */
export const TICKET_RUN_HISTORY_FILE_NAME = 'run_history.json';
/** CI-199: the account's list of tickets that have runs, `accounts/<account>/tickets_with_runs.json`. */
export const RUN_TICKET_LIST_FILE_NAME = 'tickets_with_runs.json';
/** Per ticket. */
export const RUN_HISTORY_MAX_RUNS = 50;
/** Per ticket: the runs whose details (steps, outputs) are kept. */
export const RUN_HISTORY_MAX_DETAILED = 20;
export const RUN_HISTORY_MAX_AGE_DAYS = 30;
export const RUN_HISTORY_MAX_AGE_MS = RUN_HISTORY_MAX_AGE_DAYS * 24 * 60 * 60 * 1000;
/** Step outputs, errors and log tails are shortened to this many characters in a run's details. */
export const RUN_DETAIL_TEXT_LIMIT = 4096;
/** A record still "running" in the file that no window here runs, older than this, was interrupted (app closed). */
export const RUN_HISTORY_STALE_RUNNING_MS = 6 * 60 * 60 * 1000;

/** The help line of the view (empty state and tooltip): what is kept. */
export const RUN_HISTORY_RETENTION_TEXT = `Each ticket keeps its runs in its own folder (.agents/run_history.json): the last ${RUN_HISTORY_MAX_RUNS} runs or ${RUN_HISTORY_MAX_AGE_DAYS} days, whichever is smaller, with the steps of the last ${RUN_HISTORY_MAX_DETAILED}.`;
export const RUN_DETAIL_TRUNCATION_TEXT = 'Outputs longer than 4 KB are shortened.';

export type TicketRunOutcome = 'running' | 'waiting' | 'succeeded' | 'failed' | 'stopped';
/** CI-141: `card` = only one card of the ticket ran (its Run button, anyagent_run_ticket only_card). */
export type TicketRunKind = 'ticket' | 'workflow' | 'card';

/** One run in the index. Times are ISO strings. */
export interface ITicketRunRecord {
	readonly id: string;
	readonly kind: TicketRunKind;
	/** The ticket's folder (URI string). */
	readonly ticketPath: string;
	/** The workspace root (URI string), when known. */
	readonly workspace?: string;
	readonly ticketId: string;
	readonly title?: string;
	readonly type?: string;
	/** #n of this ticket's runs (1, 2, 3, …), never reused. */
	readonly runNumber?: number;
	readonly startedAt: string;
	readonly endedAt?: string;
	readonly outcome: TicketRunOutcome;
	readonly failedStep?: string;
	readonly error?: string;
	/** The card a waiting run waits at. */
	readonly waitingAt?: string;
	/** Only for a ticket with Check cards. */
	readonly checksPassed?: number;
	readonly checksTotal?: number;
	readonly checkFailed?: string;
	readonly runBy?: string;
	readonly runByName?: string;
	/** Set when the run was part of "Run Ticket and Its Children" (one id per batch). */
	readonly batchId?: string;
	/** The ID of the ticket "Run … and its children" was started on. */
	readonly batchRootId?: string;
	/** A Sub-Workflow run: the record id of the workflow run that called it. */
	readonly parentRunId?: string;
	/** Where the run happened: the app, or the CLI script. */
	readonly source?: 'app' | 'cli';
	/** CI-141: kind `card`: the title of the one card that ran. */
	readonly onlyCard?: string;
	/** CI-155: a workflow run with run folders on: the folder holding what the run produced (URI string). */
	readonly runFolder?: string;
}

export interface IRunHistoryIndex {
	readonly version: 1;
	readonly runs: readonly ITicketRunRecord[];
	/** Highest #n handed out per ticket folder (so numbers keep increasing after old runs are dropped). */
	readonly counters: { readonly [ticketPath: string]: number };
}

export type RunStepStatus = 'success' | 'failed' | 'ignored' | 'skipped';

export interface IRunStepDetail {
	readonly label: string;
	readonly type: string;
	readonly status: RunStepStatus;
	readonly durationMs?: number;
	readonly output?: string;
	readonly outputTruncated?: boolean;
	readonly error?: string;
	readonly log?: string;
	readonly logTruncated?: boolean;
	/** Check cards: what was expected and what the value was. */
	readonly check?: { readonly passed: boolean; readonly expected?: string; readonly actual?: string };
	/** CI-141: AI Agent cards: model steps, the tools used, why it stopped and how many things it changed. */
	readonly agent?: { readonly steps: number; readonly tools: readonly string[]; readonly stopReason: string; readonly changes: number };
}

export interface IRunNodeDetail {
	readonly label: string;
	readonly type?: string;
	readonly status: string;
	readonly durationMs?: number;
	readonly output?: string;
	readonly outputTruncated?: boolean;
	readonly error?: string;
}

/** What happened in one run (its own file). */
export interface ITicketRunDetails {
	readonly recordId: string;
	readonly statusBefore?: string;
	readonly statusAfter?: string;
	readonly steps?: readonly IRunStepDetail[];
	readonly nodes?: readonly IRunNodeDetail[];
}

// ---- small helpers ---------------------------------------------------------------------------------------------------

function str(raw: Record<string, unknown>, key: string): string | undefined {
	const v = raw[key];
	return typeof v === 'string' && v ? v : undefined;
}

function num(raw: Record<string, unknown>, key: string): number | undefined {
	const v = raw[key];
	return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

const OUTCOMES: readonly TicketRunOutcome[] = ['running', 'waiting', 'succeeded', 'failed', 'stopped'];

function parseRecord(value: unknown): ITicketRunRecord | undefined {
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		return undefined;
	}
	const raw = value as Record<string, unknown>;
	const id = str(raw, 'id');
	const ticketPath = str(raw, 'ticketPath');
	const startedAt = str(raw, 'startedAt');
	const outcome = str(raw, 'outcome') as TicketRunOutcome | undefined;
	if (!id || !ticketPath || !startedAt || !outcome || !OUTCOMES.includes(outcome)) {
		return undefined;
	}
	const rec: { -readonly [K in keyof ITicketRunRecord]: ITicketRunRecord[K] } = {
		id, kind: raw.kind === 'workflow' ? 'workflow' : raw.kind === 'card' ? 'card' : 'ticket', ticketPath, ticketId: str(raw, 'ticketId') || ticketPath.split('/').filter(Boolean).pop() || ticketPath, startedAt, outcome
	};
	for (const k of ['workspace', 'title', 'type', 'endedAt', 'failedStep', 'error', 'waitingAt', 'checkFailed', 'runBy', 'runByName', 'batchId', 'batchRootId', 'parentRunId', 'onlyCard', 'runFolder'] as const) {
		const v = str(raw, k);
		if (v) {
			rec[k] = v;
		}
	}
	for (const k of ['runNumber', 'checksPassed', 'checksTotal'] as const) {
		const v = num(raw, k);
		if (v !== undefined) {
			rec[k] = v;
		}
	}
	if (raw.source === 'app' || raw.source === 'cli') {
		rec.source = raw.source;
	}
	return rec;
}

export function emptyRunHistoryIndex(): IRunHistoryIndex {
	return { version: 1, runs: [], counters: {} };
}

/** Reads index.json; a missing or broken file is an empty history. */
export function parseRunHistoryIndex(text: string | undefined): IRunHistoryIndex {
	if (!text) {
		return emptyRunHistoryIndex();
	}
	try {
		const raw = JSON.parse(text) as Record<string, unknown>;
		const runs = Array.isArray(raw?.runs) ? raw.runs.map(parseRecord).filter((r): r is ITicketRunRecord => !!r) : [];
		const counters: { [k: string]: number } = {};
		if (raw?.counters && typeof raw.counters === 'object' && !Array.isArray(raw.counters)) {
			for (const [k, v] of Object.entries(raw.counters as Record<string, unknown>)) {
				if (typeof v === 'number' && Number.isFinite(v)) {
					counters[k] = v;
				}
			}
		}
		return { version: 1, runs, counters };
	} catch {
		return emptyRunHistoryIndex();
	}
}

export function formatRunHistoryIndex(index: IRunHistoryIndex): string {
	return JSON.stringify(index, undefined, '\t') + '\n';
}

function timeOf(iso: string | undefined): number {
	const t = iso ? Date.parse(iso) : NaN;
	return Number.isFinite(t) ? t : 0;
}

/** Newest first (by start time; the later record first on a tie). */
export function sortRunsNewestFirst<T extends ITicketRunRecord>(runs: readonly T[]): T[] {
	return runs.map((r, i) => ({ r, i })).sort((a, b) => (timeOf(b.r.startedAt) - timeOf(a.r.startedAt)) || (b.i - a.i)).map(x => x.r);
}

/**
 * The runs kept: started within the last {@link RUN_HISTORY_MAX_AGE_DAYS} days, at most {@link RUN_HISTORY_MAX_RUNS}
 * (the newest), whichever is smaller. Returns the kept runs (in their stored order) and the dropped ones.
 */
export function capRunHistory<T extends ITicketRunRecord>(runs: readonly T[], now: number, maxRuns = RUN_HISTORY_MAX_RUNS, maxAgeMs = RUN_HISTORY_MAX_AGE_MS): { kept: T[]; dropped: T[] } {
	const fresh = new Set(sortRunsNewestFirst(runs.filter(r => now - timeOf(r.startedAt) <= maxAgeMs)).slice(0, maxRuns).map(r => r.id));
	return { kept: runs.filter(r => fresh.has(r.id)), dropped: runs.filter(r => !fresh.has(r.id)) };
}

/** `text` shortened to `limit` characters (the start kept), with whether it was shortened. */
export function truncateRunText(text: string | undefined, limit = RUN_DETAIL_TEXT_LIMIT): { text?: string; truncated?: boolean } {
	if (text === undefined || text === '') {
		return {};
	}
	return text.length > limit ? { text: text.slice(0, limit), truncated: true } : { text };
}

/** The last `limit` characters of a log (the tail is what matters). */
export function tailRunText(text: string | undefined, limit = RUN_DETAIL_TEXT_LIMIT): { text?: string; truncated?: boolean } {
	if (text === undefined || text === '') {
		return {};
	}
	return text.length > limit ? { text: text.slice(text.length - limit), truncated: true } : { text };
}

/** Any value as display text (strings as is, the rest as JSON). */
export function runValueText(value: unknown): string | undefined {
	if (value === undefined || value === null) {
		return undefined;
	}
	if (typeof value === 'string') {
		return value;
	}
	try {
		return JSON.stringify(value, undefined, 2);
	} catch {
		return String(value);
	}
}

/** The shape of a runtime step result this module reads (see IPrimitiveExecutionStepResult). */
export interface IRunStepResultLike {
	readonly fieldLabel?: string;
	readonly fieldType?: string;
	readonly status?: string;
	readonly durationMs?: number;
	readonly output?: unknown;
	readonly error?: string;
	readonly failureIgnored?: boolean;
	readonly details?: { readonly [key: string]: unknown };
}

const LOG_STEP_TYPES = new Set(['python', 'python_script', 'shell', 'git', 'ssh', 'ssh_commands', 'terminal']);

/** The steps of a ticket run as stored in its details (outputs / errors shortened, the log tail of script cards). */
export function runStepDetailsFromResults(steps: readonly IRunStepResultLike[] | undefined): IRunStepDetail[] {
	return (steps ?? []).map(s => {
		const d = s.details ?? {};
		const skipped = d.skipped === true;
		const status: RunStepStatus = skipped ? 'skipped' : s.failureIgnored ? 'ignored' : s.status === 'failed' ? 'failed' : 'success';
		const out = truncateRunText(runValueText(s.output));
		const err = truncateRunText(s.error);
		const type = s.fieldType || '';
		const logRaw = typeof d.commandLogs === 'string' ? d.commandLogs : typeof d.logs === 'string' ? d.logs : typeof d.stdout === 'string' ? `${d.stdout}${typeof d.stderr === 'string' && d.stderr ? `\n${d.stderr}` : ''}` : undefined;
		const log = LOG_STEP_TYPES.has(type) || logRaw ? tailRunText(logRaw) : {};
		const check = type === 'check' && typeof d.passed === 'boolean'
			? { passed: d.passed, ...(typeof d.expected === 'string' && d.expected ? { expected: d.expected } : {}), ...(typeof d.actual === 'string' ? { actual: truncateRunText(d.actual).text ?? '' } : {}) }
			: undefined;
		// CI-141: an AI Agent step: steps / tools used / stop reason / number of changes
		const agent = type === 'ai_agent' && typeof d.stopReason === 'string'
			? { steps: typeof d.steps === 'number' ? d.steps : 0, tools: Array.isArray(d.toolsUsed) ? d.toolsUsed.map(String) : [], stopReason: d.stopReason, changes: Array.isArray(d.changes) ? d.changes.length : 0 }
			: undefined;
		return {
			label: s.fieldLabel || type || 'Step',
			type,
			status,
			...(typeof s.durationMs === 'number' ? { durationMs: s.durationMs } : {}),
			...(out.text !== undefined ? { output: out.text } : {}),
			...(out.truncated ? { outputTruncated: true } : {}),
			...(err.text !== undefined ? { error: err.text } : {}),
			...(log.text !== undefined ? { log: log.text } : {}),
			...(log.truncated ? { logTruncated: true } : {}),
			...(check ? { check } : {}),
			...(agent ? { agent } : {})
		};
	});
}

// ---- the store (CI-199: one file per ticket) --------------------------------------------------------------------------

/** One run in a ticket's file: its record and (for the latest runs) what happened in it. */
export interface ITicketRunEntry extends ITicketRunRecord {
	readonly details?: Omit<ITicketRunDetails, 'recordId'>;
}

/** `<ticket>/.agents/run_history.json` */
export interface ITicketRunFile {
	readonly about: string;
	readonly version: 1;
	/** Highest #n handed out for this ticket (numbers keep increasing after old runs are dropped). */
	readonly lastRunNumber: number;
	/** Oldest first. */
	readonly runs: readonly ITicketRunEntry[];
}

/** `accounts/<account>/tickets_with_runs.json`: ticket folder (URI string) -> where and when it last ran. */
export interface IRunTicketList {
	readonly about: string;
	readonly version: 1;
	readonly tickets: { readonly [ticketPath: string]: { readonly workspace?: string; readonly lastRunAt: string } };
}

export const TICKET_RUN_FILE_ABOUT = 'AnyAgent: the runs of this ticket (Run history / Records view). Deleting this file deletes them.';
export const RUN_TICKET_LIST_ABOUT = 'AnyAgent: which tickets have runs (each ticket keeps its runs in its own .agents/run_history.json). Rebuilt as tickets run; safe to delete (the Records view then shows tickets again once they run).';

export function emptyTicketRunFile(): ITicketRunFile {
	return { about: TICKET_RUN_FILE_ABOUT, version: 1, lastRunNumber: 0, runs: [] };
}

/** Reads a ticket's run file; a missing or broken file is an empty one. */
export function parseTicketRunFile(text: string | undefined): ITicketRunFile {
	if (!text) {
		return emptyTicketRunFile();
	}
	try {
		const raw = JSON.parse(text) as Record<string, unknown>;
		const runs: ITicketRunEntry[] = [];
		for (const r of Array.isArray(raw?.runs) ? raw.runs : []) {
			const rec = parseRecord(r);
			if (rec) {
				const d = (r as { details?: unknown }).details;
				runs.push(d && typeof d === 'object' && !Array.isArray(d) ? { ...rec, details: d as ITicketRunEntry['details'] } : rec);
			}
		}
		const last = typeof raw?.lastRunNumber === 'number' && Number.isFinite(raw.lastRunNumber) ? raw.lastRunNumber : 0;
		return { about: TICKET_RUN_FILE_ABOUT, version: 1, lastRunNumber: Math.max(last, ...runs.map(r => r.runNumber ?? 0)), runs };
	} catch {
		return emptyTicketRunFile();
	}
}

export function formatTicketRunFile(file: ITicketRunFile): string {
	return JSON.stringify({ about: TICKET_RUN_FILE_ABOUT, version: 1, lastRunNumber: file.lastRunNumber, runs: file.runs }, undefined, '\t') + '\n';
}

export function parseRunTicketList(text: string | undefined): IRunTicketList {
	try {
		const raw = text ? JSON.parse(text) as Record<string, unknown> : undefined;
		const tickets: { [k: string]: { workspace?: string; lastRunAt: string } } = {};
		if (raw?.tickets && typeof raw.tickets === 'object' && !Array.isArray(raw.tickets)) {
			for (const [k, v] of Object.entries(raw.tickets as Record<string, unknown>)) {
				const e = v as { workspace?: unknown; lastRunAt?: unknown } | undefined;
				if (e && typeof e.lastRunAt === 'string') {
					tickets[k] = { ...(typeof e.workspace === 'string' && e.workspace ? { workspace: e.workspace } : {}), lastRunAt: e.lastRunAt };
				}
			}
		}
		return { about: RUN_TICKET_LIST_ABOUT, version: 1, tickets };
	} catch {
		return { about: RUN_TICKET_LIST_ABOUT, version: 1, tickets: {} };
	}
}

export function formatRunTicketList(list: IRunTicketList): string {
	return JSON.stringify({ about: RUN_TICKET_LIST_ABOUT, version: 1, tickets: list.tickets }, undefined, '\t') + '\n';
}

/** The runs of a ticket kept: {@link capRunHistory} per ticket, and the details of its last {@link RUN_HISTORY_MAX_DETAILED} runs only. */
export function capTicketRuns(runs: readonly ITicketRunEntry[], now: number): { kept: ITicketRunEntry[]; dropped: ITicketRunEntry[] } {
	const { kept, dropped } = capRunHistory(runs, now);
	const detailed = new Set(sortRunsNewestFirst(kept).slice(0, RUN_HISTORY_MAX_DETAILED).map(r => r.id));
	return { kept: kept.map(r => r.details && !detailed.has(r.id) ? withoutDetails(r) : r), dropped };
}

function withoutDetails(r: ITicketRunEntry): ITicketRunRecord {
	const { details: _details, ...rec } = r;
	return rec;
}

/** File access of the store (the app: IFileService; tests: memory). `ticketPath` is the ticket folder (URI string). */
export interface IRunHistoryIO {
	/** `<ticket>/.agents/run_history.json` (undefined: missing). */
	readTicket(ticketPath: string): Promise<string | undefined>;
	/** Writes it; false when the ticket folder does not exist (nothing is written for a ticket that is gone). */
	writeTicket(ticketPath: string, text: string): Promise<boolean>;
	readList(): Promise<string | undefined>;
	writeList(text: string): Promise<void>;
}

export type TicketRunRecordPatch = { -readonly [K in keyof ITicketRunRecord]?: ITicketRunRecord[K] };

/**
 * The run history store. Every change runs one after the other (no lost update between two runs of this process) and
 * re-reads the ticket's file first (changes from another window / the CLI are kept).
 */
export class TicketRunHistoryStore {
	private readonly _sequencer = new Sequencer();
	/** Record id -> ticket folder (from appends and reads). */
	private readonly _ticketOf = new Map<string, string>();

	constructor(private readonly _io: IRunHistoryIO, private readonly _now: () => number = () => Date.now()) { }

	/** Adds a run; gives it the ticket's next #n (unless it has one). Returns the stored record. */
	append(record: ITicketRunRecord, details?: ITicketRunDetails): Promise<ITicketRunRecord> {
		this._ticketOf.set(record.id, record.ticketPath);
		return this._mutate(record.ticketPath, async file => {
			let stored = record;
			if (record.runNumber === undefined) {
				const previous = Math.max(file.lastRunNumber, ...file.runs.map(r => r.runNumber ?? 0));
				stored = { ...record, runNumber: previous + 1 };
			}
			const entry: ITicketRunEntry = details ? { ...stored, details: detailsBody(details) } : stored;
			return { file: { ...file, lastRunNumber: Math.max(file.lastRunNumber, stored.runNumber ?? 0), runs: [...file.runs.filter(r => r.id !== stored.id), entry] }, result: stored };
		});
	}

	/** Changes a run (no-op when it is gone); `details` replaces its details. Returns the record, if any. */
	async update(id: string, patch: TicketRunRecordPatch, details?: ITicketRunDetails): Promise<ITicketRunRecord | undefined> {
		const ticketPath = this._ticketOf.get(id) ?? (await this._findTicket(id));
		if (!ticketPath) {
			return undefined;
		}
		return this._mutate(ticketPath, async file => {
			const at = file.runs.findIndex(r => r.id === id);
			if (at < 0) {
				return { file: undefined, result: undefined };
			}
			const updated: ITicketRunEntry = { ...file.runs[at], ...patch, id, ...(details ? { details: detailsBody(details) } : {}) };
			const runs = [...file.runs];
			runs[at] = updated;
			return { file: { ...file, runs }, result: withoutDetails(updated) };
		});
	}

	/**
	 * Deletes every finished record (with its details) of every ticket in the list. Runs in progress are kept (they end
	 * later); the #n counters are kept. Returns how many records were deleted.
	 */
	async clear(): Promise<number> {
		let removed = 0;
		for (const ticketPath of Object.keys(parseRunTicketList(await this._io.readList()).tickets)) {
			removed += await this._mutate(ticketPath, async file => {
				const gone = file.runs.filter(r => !isRunInProgress(r)).length;
				return { file: gone ? { ...file, runs: file.runs.filter(r => isRunInProgress(r)) } : undefined, result: gone };
			});
		}
		return removed;
	}

	/** The kept runs of every ticket in the list (oldest first per ticket). */
	list(): Promise<ITicketRunRecord[]> {
		return this._sequencer.queue(async () => {
			const out: ITicketRunRecord[] = [];
			const tickets = Object.keys(parseRunTicketList(await this._io.readList()).tickets);
			const files = await Promise.all(tickets.map(t => this._io.readTicket(t).catch(() => undefined)));
			for (const text of files) {
				for (const r of parseTicketRunFile(text).runs) {
					this._ticketOf.set(r.id, r.ticketPath);
					out.push(withoutDetails(r));
				}
			}
			return out;
		});
	}

	/** The kept runs of one ticket (oldest first). */
	listTicket(ticketPath: string): Promise<ITicketRunRecord[]> {
		return this._sequencer.queue(async () => parseTicketRunFile(await this._io.readTicket(ticketPath).catch(() => undefined)).runs.map(r => {
			this._ticketOf.set(r.id, r.ticketPath);
			return withoutDetails(r);
		}));
	}

	async details(id: string, ticketPath?: string): Promise<ITicketRunDetails | undefined> {
		const where = ticketPath ?? this._ticketOf.get(id) ?? (await this._findTicket(id));
		if (!where) {
			return undefined;
		}
		const entry = parseTicketRunFile(await this._io.readTicket(where).catch(() => undefined)).runs.find(r => r.id === id);
		return entry?.details ? { ...entry.details, recordId: id } : undefined;
	}

	private async _findTicket(id: string): Promise<string | undefined> {
		await this.list();
		return this._ticketOf.get(id);
	}

	private _mutate<T>(ticketPath: string, fn: (file: ITicketRunFile) => Promise<{ file: ITicketRunFile | undefined; result: T }>): Promise<T> {
		return this._sequencer.queue(async () => {
			const current = parseTicketRunFile(await this._io.readTicket(ticketPath));
			const { file, result } = await fn(current);
			if (file) {
				const { kept } = capTicketRuns(file.runs, this._now());
				const written = await this._io.writeTicket(ticketPath, formatTicketRunFile({ ...file, runs: kept }));
				// the list of tickets with runs (the Records view reads it); a ticket that is gone leaves it
				const list = parseRunTicketList(await this._io.readList());
				const tickets = { ...list.tickets };
				const last = kept.length ? sortRunsNewestFirst(kept)[0] : undefined;
				if (written && last) {
					tickets[ticketPath] = { ...(last.workspace ? { workspace: last.workspace } : {}), lastRunAt: last.endedAt ?? last.startedAt };
				} else {
					delete tickets[ticketPath];
				}
				const now = this._now();
				for (const [k, v] of Object.entries(tickets)) {
					if (now - timeOf(v.lastRunAt) > RUN_HISTORY_MAX_AGE_MS) {
						delete tickets[k];
					}
				}
				await this._io.writeList(formatRunTicketList({ ...list, tickets }));
			}
			return result;
		});
	}
}

function detailsBody(details: ITicketRunDetails): Omit<ITicketRunDetails, 'recordId'> {
	const { recordId: _id, ...body } = details;
	return body;
}

// ---- grouping and words ----------------------------------------------------------------------------------------------

export type RunHistoryFilter = 'all' | 'running' | 'failed';

/** One ticket in a section: its latest run is the row; its earlier runs and (workflows) sub-runs are under it. */
export interface IRunHistoryTicketGroup {
	readonly ticketPath: string;
	readonly latest: ITicketRunRecord;
	/** Every kept run of this ticket in this section, newest first (the latest included). */
	readonly runs: readonly ITicketRunRecord[];
}

export interface IRunHistoryWorkspaceGroup {
	readonly workspace: string;
	readonly name: string;
	readonly tickets: readonly IRunHistoryTicketGroup[];
}

export interface IRunHistorySections {
	readonly running: readonly IRunHistoryWorkspaceGroup[];
	readonly recent: readonly IRunHistoryWorkspaceGroup[];
	/** Sub-Workflow runs by the record id of the run that called them, newest first. */
	readonly childrenOf: ReadonlyMap<string, readonly ITicketRunRecord[]>;
}

export function isRunInProgress(r: Pick<ITicketRunRecord, 'outcome'>): boolean {
	return r.outcome === 'running' || r.outcome === 'waiting';
}

/** A record still in progress in the file that nobody here runs and that is older than the stale limit. */
export function isRunInterrupted(r: ITicketRunRecord, isLive: (r: ITicketRunRecord) => boolean, now: number): boolean {
	return isRunInProgress(r) && !isLive(r) && now - timeOf(r.startedAt) > RUN_HISTORY_STALE_RUNNING_MS;
}

function workspaceName(workspace: string): string {
	const clean = workspace.replace(/\/+$/, '');
	try {
		return decodeURIComponent(clean.split('/').pop() || clean);
	} catch {
		return clean.split('/').pop() || clean;
	}
}

/**
 * The view's two sections, grouped by workspace (newest activity first) then by ticket (newest run first). "Running now"
 * holds the runs in progress; "Recent runs" the finished (and interrupted) ones. Filter `running` keeps only the first
 * section, `failed` only tickets whose latest finished run failed.
 */
export function groupRunHistory(records: readonly ITicketRunRecord[], opts: { readonly filter?: RunHistoryFilter; readonly isLive?: (r: ITicketRunRecord) => boolean; readonly now?: number } = {}): IRunHistorySections {
	const filter = opts.filter ?? 'all';
	const isLive = opts.isLive ?? (() => false);
	const now = opts.now ?? Date.now();
	const sorted = sortRunsNewestFirst(records);
	const childrenOf = new Map<string, ITicketRunRecord[]>();
	const top: ITicketRunRecord[] = [];
	const ids = new Set(records.map(r => r.id));
	for (const r of sorted) {
		if (r.parentRunId && ids.has(r.parentRunId)) {
			const list = childrenOf.get(r.parentRunId) ?? [];
			list.push(r);
			childrenOf.set(r.parentRunId, list);
		} else {
			top.push(r);
		}
	}
	const inProgress = top.filter(r => isRunInProgress(r) && !isRunInterrupted(r, isLive, now));
	const finished = top.filter(r => !isRunInProgress(r) || isRunInterrupted(r, isLive, now));
	const group = (list: readonly ITicketRunRecord[], keep: (g: IRunHistoryTicketGroup) => boolean): IRunHistoryWorkspaceGroup[] => {
		const byWs = new Map<string, Map<string, ITicketRunRecord[]>>();
		for (const r of list) {
			const ws = r.workspace || '';
			const tickets = byWs.get(ws) ?? new Map<string, ITicketRunRecord[]>();
			const runs = tickets.get(r.ticketPath) ?? [];
			runs.push(r);
			tickets.set(r.ticketPath, runs);
			byWs.set(ws, tickets);
		}
		const out: IRunHistoryWorkspaceGroup[] = [];
		for (const [ws, tickets] of byWs) {
			const groups = [...tickets].map(([ticketPath, runs]) => ({ ticketPath, latest: runs[0], runs })).filter(keep);
			if (groups.length > 0) {
				out.push({ workspace: ws, name: ws ? workspaceName(ws) : 'Other', tickets: groups });
			}
		}
		return out;
	};
	return {
		running: filter === 'failed' ? [] : group(inProgress, () => true),
		recent: filter === 'running' ? [] : group(finished, g => filter !== 'failed' || g.latest.outcome === 'failed'),
		childrenOf
	};
}

/** "Run succeeded", "Run failed at "<step>"", "Waiting for a person", "Stopped", "Running", "Interrupted". */
export function describeRunRecordOutcome(r: Pick<ITicketRunRecord, 'outcome' | 'failedStep'>, interrupted = false): string {
	if (interrupted) {
		return 'Interrupted';
	}
	switch (r.outcome) {
		case 'succeeded': return 'Run succeeded';
		case 'failed': return r.failedStep ? `Run failed at "${r.failedStep}"` : 'Run failed';
		case 'waiting': return 'Waiting for a person';
		case 'stopped': return 'Stopped';
		case 'running': return 'Running';
	}
}

/** "Checks passed (2/2)", "Check failed: <name>", "Checks not finished (1/2 passed)", or undefined without Checks. */
export function describeRunRecordChecks(r: Pick<ITicketRunRecord, 'checksPassed' | 'checksTotal' | 'checkFailed'>): string | undefined {
	if (r.checkFailed) {
		return `Check failed: ${r.checkFailed}`;
	}
	if (!r.checksTotal) {
		return undefined;
	}
	const passed = r.checksPassed ?? 0;
	return passed >= r.checksTotal ? `Checks passed (${passed}/${r.checksTotal})` : `Checks not finished (${passed}/${r.checksTotal} passed)`;
}

/** "User", "AI Agent (Claude)", "Workflow (Nightly)" or ''. */
export function describeRunRecordBy(r: Pick<ITicketRunRecord, 'runBy' | 'runByName'>): string {
	if (!r.runBy) {
		return '';
	}
	return r.runByName ? `${r.runBy} (${r.runByName})` : r.runBy;
}

/** "850 ms", "4.2 s", "1 min 5 s", "1 h 2 min". */
export function formatRunDuration(ms: number | undefined): string {
	if (ms === undefined || !Number.isFinite(ms) || ms < 0) {
		return '';
	}
	if (ms < 1000) {
		return `${Math.round(ms)} ms`;
	}
	const s = ms / 1000;
	if (s < 60) {
		return `${s < 10 ? s.toFixed(1) : Math.round(s)} s`;
	}
	const totalS = Math.round(s);
	const m = Math.floor(totalS / 60);
	if (m < 60) {
		const rest = totalS % 60;
		return rest ? `${m} min ${rest} s` : `${m} min`;
	}
	const h = Math.floor(m / 60);
	const restM = m % 60;
	return restM ? `${h} h ${restM} min` : `${h} h`;
}

/** The duration of a record (ended, or until `now` while in progress). */
export function runRecordDurationMs(r: Pick<ITicketRunRecord, 'startedAt' | 'endedAt'>, now: number): number | undefined {
	const start = timeOf(r.startedAt);
	if (!start) {
		return undefined;
	}
	const end = r.endedAt ? timeOf(r.endedAt) : now;
	return end >= start ? end - start : undefined;
}

/** "just now", "5 min ago", "3 h ago", "2 d ago". */
export function formatRelativeRunTime(iso: string, now: number): string {
	const t = timeOf(iso);
	if (!t) {
		return '';
	}
	const diff = Math.max(0, now - t);
	if (diff < 45 * 1000) {
		return 'just now';
	}
	const min = Math.round(diff / 60000);
	if (min < 60) {
		return `${Math.max(1, min)} min ago`;
	}
	const h = Math.round(min / 60);
	if (h < 24) {
		return `${h} h ago`;
	}
	return `${Math.round(h / 24)} d ago`;
}

const pad2 = (n: number) => String(n).padStart(2, '0');

/** "2026-11-29 01:30:12" (local time). */
export function formatAbsoluteRunTime(iso: string | number): string {
	const d = new Date(typeof iso === 'number' ? iso : timeOf(iso));
	return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

/** "01:30:12" (local time). */
export function formatClockTime(ms: number): string {
	const d = new Date(ms);
	return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}
