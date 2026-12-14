/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Sequencer } from '../../../../base/common/async.js';

/**
 * UI-51: the run history behind the "Records" view, like a CI job's build history: every run of a ticket or a workflow
 * is its own record, numbered per ticket (#1, #2, …), kept even when the same ticket runs several times in a row.
 *
 * Storage (in the AnyAgent global folder, `~/.anyagent` by default, next to `workflow_history`):
 * - `run_history/index.json`: the light index ({@link IRunHistoryIndex}): one {@link ITicketRunRecord} per run plus
 *   the per-ticket run counters;
 * - `run_history/runs/<record id>.json`: what happened in that run ({@link ITicketRunDetails}): per step status,
 *   duration, output and log tail (each shortened to {@link RUN_DETAIL_TEXT_LIMIT} characters), Check results, the
 *   status before / after, workflow node runs.
 * Kept: the last {@link RUN_HISTORY_MAX_RUNS} runs or {@link RUN_HISTORY_MAX_AGE_DAYS} days, whichever is smaller; the
 * detail file of a dropped record is deleted with it. Writes of one process are serialized ({@link TicketRunHistoryStore}),
 * every change re-reads the index first so another window or the CLI loses nothing but a truly simultaneous write.
 */

export const RUN_HISTORY_FOLDER_NAME = 'run_history';
export const RUN_HISTORY_INDEX_FILE_NAME = 'index.json';
export const RUN_HISTORY_DETAILS_FOLDER_NAME = 'runs';
export const RUN_HISTORY_MAX_RUNS = 500;
export const RUN_HISTORY_MAX_AGE_DAYS = 30;
export const RUN_HISTORY_MAX_AGE_MS = RUN_HISTORY_MAX_AGE_DAYS * 24 * 60 * 60 * 1000;
/** Step outputs, errors and log tails are shortened to this many characters in a run's details. */
export const RUN_DETAIL_TEXT_LIMIT = 4096;
/** A record still "running" in the file that no window here runs, older than this, was interrupted (app closed). */
export const RUN_HISTORY_STALE_RUNNING_MS = 6 * 60 * 60 * 1000;

/** The help line of the view (empty state and tooltip): what is kept. */
export const RUN_HISTORY_RETENTION_TEXT = `Keeps the last ${RUN_HISTORY_MAX_RUNS} runs or ${RUN_HISTORY_MAX_AGE_DAYS} days, whichever is smaller.`;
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
export function sortRunsNewestFirst(runs: readonly ITicketRunRecord[]): ITicketRunRecord[] {
	return runs.map((r, i) => ({ r, i })).sort((a, b) => (timeOf(b.r.startedAt) - timeOf(a.r.startedAt)) || (b.i - a.i)).map(x => x.r);
}

/**
 * The runs kept: started within the last {@link RUN_HISTORY_MAX_AGE_DAYS} days, at most {@link RUN_HISTORY_MAX_RUNS}
 * (the newest), whichever is smaller. Returns the kept runs (in their stored order) and the dropped ones.
 */
export function capRunHistory(runs: readonly ITicketRunRecord[], now: number, maxRuns = RUN_HISTORY_MAX_RUNS, maxAgeMs = RUN_HISTORY_MAX_AGE_MS): { kept: ITicketRunRecord[]; dropped: ITicketRunRecord[] } {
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

// ---- the store -------------------------------------------------------------------------------------------------------

/** File access of the store (the app: IFileService; tests: memory). Detail ids are record ids. */
export interface IRunHistoryIO {
	readIndex(): Promise<string | undefined>;
	writeIndex(text: string): Promise<void>;
	readDetails(id: string): Promise<string | undefined>;
	writeDetails(id: string, text: string): Promise<void>;
	deleteDetails(id: string): Promise<void>;
}

export type TicketRunRecordPatch = { -readonly [K in keyof ITicketRunRecord]?: ITicketRunRecord[K] };

/**
 * The run history store. Every change runs one after the other (no lost update between two runs of this process) and
 * re-reads the index first (changes from another window / the CLI are kept).
 */
export class TicketRunHistoryStore {
	private readonly _sequencer = new Sequencer();

	constructor(private readonly _io: IRunHistoryIO, private readonly _now: () => number = () => Date.now()) { }

	/** Adds a run; gives it the ticket's next #n (unless it has one). Returns the stored record. */
	append(record: ITicketRunRecord, details?: ITicketRunDetails): Promise<ITicketRunRecord> {
		return this._mutate(async index => {
			const counters = { ...index.counters };
			let stored = record;
			if (record.runNumber === undefined) {
				const previous = Math.max(counters[record.ticketPath] ?? 0, ...index.runs.filter(r => r.ticketPath === record.ticketPath).map(r => r.runNumber ?? 0));
				stored = { ...record, runNumber: previous + 1 };
			}
			counters[record.ticketPath] = Math.max(counters[record.ticketPath] ?? 0, stored.runNumber ?? 0);
			if (details) {
				await this._writeDetails({ ...details, recordId: stored.id });
			}
			return { index: { version: 1, runs: [...index.runs.filter(r => r.id !== stored.id), stored], counters }, result: stored };
		});
	}

	/** Changes a run (no-op when it is gone); `details` replaces its detail file. Returns the record, if any. */
	update(id: string, patch: TicketRunRecordPatch, details?: ITicketRunDetails): Promise<ITicketRunRecord | undefined> {
		return this._mutate(async index => {
			const at = index.runs.findIndex(r => r.id === id);
			if (at < 0) {
				return { index: undefined, result: undefined };
			}
			const updated: ITicketRunRecord = { ...index.runs[at], ...patch, id };
			if (details) {
				await this._writeDetails({ ...details, recordId: id });
			}
			const runs = [...index.runs];
			runs[at] = updated;
			return { index: { ...index, runs }, result: updated };
		});
	}

	/**
	 * Deletes every finished record and its detail file. Runs in progress are kept (they end later); the counters are
	 * kept, so #n keeps increasing. Returns how many records were deleted.
	 */
	clear(): Promise<number> {
		return this._mutate(async index => {
			const removed = index.runs.filter(r => !isRunInProgress(r));
			for (const r of removed) {
				await this._io.deleteDetails(r.id).catch(() => undefined);
			}
			return { index: { ...index, runs: index.runs.filter(r => isRunInProgress(r)) }, result: removed.length };
		});
	}

	/** The kept runs, in stored order (oldest first). */
	list(): Promise<ITicketRunRecord[]> {
		return this._sequencer.queue(async () => [...parseRunHistoryIndex(await this._io.readIndex()).runs]);
	}

	async details(id: string): Promise<ITicketRunDetails | undefined> {
		const text = await this._io.readDetails(id).catch(() => undefined);
		if (!text) {
			return undefined;
		}
		try {
			const raw = JSON.parse(text) as ITicketRunDetails;
			return raw && typeof raw === 'object' ? raw : undefined;
		} catch {
			return undefined;
		}
	}

	private async _writeDetails(details: ITicketRunDetails): Promise<void> {
		await this._io.writeDetails(details.recordId, JSON.stringify(details, undefined, '\t') + '\n');
	}

	private _mutate<T>(fn: (index: IRunHistoryIndex) => Promise<{ index: IRunHistoryIndex | undefined; result: T }>): Promise<T> {
		return this._sequencer.queue(async () => {
			const current = parseRunHistoryIndex(await this._io.readIndex());
			const { index, result } = await fn(current);
			if (index) {
				const { kept, dropped } = capRunHistory(index.runs, this._now());
				await this._io.writeIndex(formatRunHistoryIndex({ ...index, runs: kept }));
				for (const r of dropped) {
					await this._io.deleteDetails(r.id).catch(() => undefined);
				}
			}
			return result;
		});
	}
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
