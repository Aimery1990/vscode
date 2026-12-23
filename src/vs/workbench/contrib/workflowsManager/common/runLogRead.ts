/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import type { IWorkflowExecutionRun } from './workflowExecutionModel.js';
import { describeRunRecordBy, ITicketRunDetails, ITicketRunRecord } from './ticketRunHistory.js';
import { parseRunFolderName, runFolderNameOf } from './workflowRunFolder.js';

/*
 * CI-178 (ANYAG-0784): the pure part of the AI tool anyagent_read_run_log. The runs of a ticket and their log lines come
 * from the same places the user sees them:
 * - workflow runs of the workflow engine (in memory, saved in `<workflow>/.agents/workflow_runs.json`, the last 8 runs
 *   with their last 500 log lines): the lines of the workflow editor's Execution Logs, the runs of its History tab;
 * - `run-log.txt` in a run folder (CI-155, written when the run ends, every line): older runs, or a run whose saved copy
 *   kept only its last lines;
 * - the run history (each ticket's `.agents/run_history.json`, CI-199; the Records view): every run of a ticket, workflow or card with who ran
 *   it, the result, the failed step and its error; for runs without log lines (plain ticket runs) the steps of its
 *   details (status, output, error, log tail) become the lines.
 */

export type RunLogLevel = 'info' | 'warn' | 'error' | 'debug';

export interface IRunLogLine {
	/** ms since epoch, when known. */
	readonly time?: number;
	/** Time text when only text is known (run-log.txt): `HH:MM:SS`. */
	readonly timeText?: string;
	readonly level: RunLogLevel;
	readonly nodeId?: string;
	/** The node (workflow) or the card (a plain ticket run, `card: true`) the line belongs to. */
	readonly node?: string;
	readonly card?: boolean;
	readonly message: string;
}

/** Where the lines of a run come from (said in the result). */
export type RunLogSource = 'execution_logs' | 'run_log_file' | 'run_history_steps';

export const RUN_LOG_SOURCE_TEXT: Readonly<Record<RunLogSource, string>> = {
	execution_logs: 'the workflow\'s Execution Logs (the run as the workflow editor shows it)',
	run_log_file: 'run-log.txt in the run folder',
	run_history_steps: 'the run history (Records view): one line per step with its result; no line-by-line log is kept for this run'
};

/** One run of a ticket, as listed. */
export interface IRunLogEntry {
	/** The value to pass as `run`: the workflow run id, the run history record id or the run folder name. */
	readonly run: string;
	readonly runNumber?: number;
	readonly kind: 'workflow' | 'sub_workflow' | 'ticket' | 'card';
	readonly startedAt?: number;
	readonly endedAt?: number;
	readonly status: string;
	readonly runBy?: string;
	readonly failedStep?: string;
	readonly error?: string;
	readonly runFolder?: string;
	readonly calledBy?: string;
	/** The engine run (log lines of the Execution Logs). */
	readonly engineRun?: IWorkflowExecutionRun;
	/** The run history record. */
	readonly record?: ITicketRunRecord;
	/** A run folder (URI string) with run-log.txt that no other entry covers. */
	readonly orphanFolder?: string;
}

/** Defaults and caps of the tool. */
export const RUN_LOG_DEFAULT_LIMIT = 200;
export const RUN_LOG_MAX_LIMIT = 1000;
export const RUN_LOG_LIST_DEFAULT_LIMIT = 20;
export const RUN_LOG_LIST_MAX_LIMIT = 100;
/** A longer single line is shortened in the result (said in the result). */
export const RUN_LOG_LINE_MAX_CHARS = 600;
/** The lines of one result stop at this many characters (the result says where the next page starts). */
export const RUN_LOG_RESULT_MAX_CHARS = 24000;
/** An engine run and a run history record that started within this many ms are the same run. */
const SAME_RUN_MS = 2000;

function timeOfIso(iso: string | undefined): number | undefined {
	const t = iso ? Date.parse(iso) : NaN;
	return Number.isFinite(t) ? t : undefined;
}

const pad = (n: number) => String(n).padStart(2, '0');

/** `2026-12-16 02:40:36` (local time). */
export function formatRunLogDateTime(ms: number): string {
	const d = new Date(ms);
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function clockOf(ms: number): string {
	const d = new Date(ms);
	return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** The run's result in plain words: running, waiting for a person, paused, succeeded, failed, stopped, interrupted. */
export function engineRunStatusText(status: string): string {
	switch (status) {
		case 'completed': return 'succeeded';
		case 'waiting_human': return 'waiting for a person';
		default: return status;
	}
}

/**
 * The runs of one ticket, newest first: engine runs (joined with their run history record by start time, for who ran it),
 * the other run history records, and run folders with a run-log.txt that neither names.
 */
export function mergeRunLogEntries(input: {
	readonly engineRuns: readonly IWorkflowExecutionRun[];
	readonly records: readonly ITicketRunRecord[];
	readonly runFolders?: readonly string[];
	readonly isInterrupted?: (r: ITicketRunRecord) => boolean;
}): IRunLogEntry[] {
	const entries: IRunLogEntry[] = [];
	const usedRecords = new Set<string>();
	const recordsByTime = input.records.map(r => ({ r, t: timeOfIso(r.startedAt) }));
	for (const run of input.engineRuns) {
		if (!run || !run.runId) {
			continue;
		}
		const match = recordsByTime.find(x => !usedRecords.has(x.r.id) && x.t !== undefined && Math.abs(x.t - run.startedAt) <= SAME_RUN_MS && (x.r.kind === 'workflow'));
		if (match) {
			usedRecords.add(match.r.id);
		}
		const failedNode = Object.values(run.nodeStates || {}).find(s => s && s.status === 'failed' && !s.carriedOverFromRunId);
		const by = match ? describeRunRecordBy(match.r) : '';
		entries.push({
			run: run.runId,
			...(run.runNumber !== undefined ? { runNumber: run.runNumber } : match?.r.runNumber !== undefined ? { runNumber: match.r.runNumber } : {}),
			kind: run.isSubWorkflowRun ? 'sub_workflow' : 'workflow',
			startedAt: run.startedAt,
			...(run.completedAt || match?.r.endedAt || !['running', 'paused', 'waiting_human', 'idle'].includes(run.status) ? { endedAt: run.completedAt || timeOfIso(match?.r.endedAt) || run.updatedAt } : {}),
			status: run.status === 'stopped' && run.stopReason === 'interrupted' ? 'interrupted' : engineRunStatusText(run.status),
			...(by ? { runBy: by } : {}),
			...(run.status === 'failed' && (failedNode?.nodeLabel || match?.r.failedStep) ? { failedStep: failedNode?.nodeLabel || match?.r.failedStep } : {}),
			...(run.error || failedNode?.error || failedNode?.failedStepError ? { error: run.error || failedNode?.error || failedNode?.failedStepError } : {}),
			...(run.runFolderUri ? { runFolder: run.runFolderUri } : {}),
			...(run.isSubWorkflowRun && run.callerNodeLabel ? { calledBy: run.callerNodeLabel } : {}),
			engineRun: run,
			...(match ? { record: match.r } : {})
		});
	}
	for (const { r, t } of recordsByTime) {
		if (usedRecords.has(r.id)) {
			continue;
		}
		const by = describeRunRecordBy(r);
		const endedAt = timeOfIso(r.endedAt);
		const interrupted = input.isInterrupted?.(r) ?? false;
		entries.push({
			run: r.id,
			...(r.runNumber !== undefined ? { runNumber: r.runNumber } : {}),
			kind: r.kind === 'workflow' ? (r.parentRunId || r.runBy === 'Workflow' ? 'sub_workflow' : 'workflow') : r.kind,
			...(t !== undefined ? { startedAt: t } : {}),
			...(endedAt !== undefined ? { endedAt } : {}),
			status: interrupted ? 'interrupted' : r.outcome === 'waiting' ? `waiting${r.waitingAt ? ` at ${r.waitingAt}` : ''}` : r.outcome,
			...(by ? { runBy: by } : {}),
			...(r.failedStep ? { failedStep: r.failedStep } : r.checkFailed ? { failedStep: r.checkFailed } : {}),
			...(r.error ? { error: r.error } : {}),
			...(r.runFolder ? { runFolder: r.runFolder } : {}),
			record: r
		});
	}
	const covered = new Set(entries.map(e => e.runFolder?.replace(/\/+$/, '')).filter((f): f is string => !!f));
	for (const folder of input.runFolders ?? []) {
		const clean = folder.replace(/\/+$/, '');
		if (covered.has(clean)) {
			continue;
		}
		const parsed = parseRunFolderName(runFolderNameOf(clean));
		if (!parsed) {
			continue;
		}
		const started = Date.parse(parsed.startedText.replace(' ', 'T') + ':00');
		entries.push({
			run: runFolderNameOf(clean),
			runNumber: parsed.runNumber,
			kind: 'workflow',
			...(Number.isFinite(started) ? { startedAt: started } : {}),
			status: 'unknown (see its run-log.txt)',
			runFolder: clean,
			orphanFolder: clean
		});
	}
	return entries.map((e, i) => ({ e, i })).sort((a, b) => ((b.e.startedAt ?? 0) - (a.e.startedAt ?? 0)) || (a.i - b.i)).map(x => x.e);
}

/** The entry `run` names: "latest" (or empty), a run number, a run id / record id, or a run folder name. */
export function findRunLogEntry(entries: readonly IRunLogEntry[], runRef: unknown): IRunLogEntry | undefined {
	const ref = runRef === undefined || runRef === null ? '' : String(runRef).trim();
	if (!ref || ref.toLowerCase() === 'latest' || ref.toLowerCase() === 'last') {
		return entries[0];
	}
	const byId = entries.find(e => e.run === ref || e.record?.id === ref || e.engineRun?.runId === ref);
	if (byId) {
		return byId;
	}
	const numText = ref.replace(/^(run\s*)?#?\s*/i, '');
	if (/^\d+$/.test(numText)) {
		const n = parseInt(numText, 10);
		return entries.find(e => e.runNumber === n);
	}
	const folderName = runFolderNameOf(ref);
	return entries.find(e => e.runFolder && runFolderNameOf(e.runFolder) === folderName);
}

/** The lines of an engine run (its Execution Logs). Node names: the canvas title, else the run's node label, else the id. */
export function linesOfEngineRun(run: IWorkflowExecutionRun, canvasLabels?: ReadonlyMap<string, string>): IRunLogLine[] {
	return (run.logs || []).map(l => {
		const label = l.nodeId ? (canvasLabels?.get(l.nodeId) || run.nodeStates?.[l.nodeId]?.nodeLabel || l.nodeId) : undefined;
		return {
			time: l.timestamp,
			level: normalizeLevel(l.level),
			...(l.nodeId ? { nodeId: l.nodeId } : {}),
			...(label ? { node: label } : {}),
			message: typeof l.message === 'string' ? l.message : String(l.message ?? '')
		};
	});
}

function normalizeLevel(level: unknown): RunLogLevel {
	const v = String(level ?? '').toLowerCase();
	return v === 'error' ? 'error' : v === 'warn' || v === 'warning' ? 'warn' : v === 'debug' ? 'debug' : 'info';
}

/** One run's part of a run-log.txt (a continued run adds its log below the earlier one). */
export interface IRunLogFileSection {
	readonly status?: string;
	readonly startedText?: string;
	readonly endedText?: string;
	readonly error?: string;
	readonly lines: IRunLogLine[];
}

const LOG_FILE_LINE_RE = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) \[(INFO|WARN|ERROR|DEBUG)\] ?(.*)$/;
const CONTINUED_MARK = '----- Continued run -----';

/**
 * Reads run-log.txt (formatRunFolderLog): header lines, an empty line, then `date time [LEVEL] node: message` lines; a line
 * without that start continues the message before (a message with line breaks). The node is recognised from the canvas
 * node titles (`nodeLabels`), since a message may contain ": " too.
 */
export function parseRunLogFile(text: string, nodeLabels: readonly string[] = []): IRunLogFileSection[] {
	const sections: IRunLogFileSection[] = [];
	const labels = [...new Set(nodeLabels.filter(Boolean))].sort((a, b) => b.length - a.length);
	for (const part of text.split(CONTINUED_MARK)) {
		const rows = part.replace(/^\n+/, '').split('\n');
		let status: string | undefined;
		let startedText: string | undefined;
		let endedText: string | undefined;
		let error: string | undefined;
		let i = 0;
		for (; i < rows.length && rows[i] !== ''; i++) {
			const m = /^(Workflow|Run folder|Status|Started|Ended|Error): (.*)$/.exec(rows[i]);
			if (!m) {
				break;
			}
			if (m[1] === 'Status') { status = m[2]; }
			if (m[1] === 'Started') { startedText = m[2]; }
			if (m[1] === 'Ended') { endedText = m[2]; }
			if (m[1] === 'Error') { error = m[2]; }
		}
		const lines: { -readonly [K in keyof IRunLogLine]: IRunLogLine[K] }[] = [];
		for (; i < rows.length; i++) {
			const row = rows[i];
			const m = LOG_FILE_LINE_RE.exec(row);
			if (m) {
				let rest = m[4];
				let node: string | undefined;
				const label = labels.find(l => rest.startsWith(`${l}: `));
				if (label) {
					node = label;
					rest = rest.slice(label.length + 2);
				}
				lines.push({ timeText: m[2], level: normalizeLevel(m[3]), ...(node ? { node } : {}), message: rest });
			} else if (lines.length > 0 && (row !== '' || i < rows.length - 1)) {
				lines[lines.length - 1].message += `\n${row}`;
			}
		}
		// the file ends with a line break: drop the empty continuation it adds to the last line
		if (lines.length > 0) {
			lines[lines.length - 1].message = lines[lines.length - 1].message.replace(/\n+$/, '');
		}
		if (startedText || lines.length > 0) {
			sections.push({ status, startedText, endedText, error, lines });
		}
	}
	return sections;
}

/** The section of run-log.txt of the run started at `startedAt` (by its "Started:" time), else undefined. */
export function runLogFileSectionOf(sections: readonly IRunLogFileSection[], startedAt: number | undefined): IRunLogFileSection | undefined {
	if (startedAt === undefined) {
		return undefined;
	}
	const text = formatRunLogDateTime(startedAt);
	return sections.find(s => s.startedText === text);
}

/** Lines from a run history record's details (a run without a line-by-line log: a plain ticket run, an old workflow run). */
export function linesOfRunDetails(record: ITicketRunRecord, details: ITicketRunDetails | undefined): IRunLogLine[] {
	const lines: IRunLogLine[] = [];
	const start = timeOfIso(record.startedAt);
	lines.push({ ...(start !== undefined ? { time: start } : {}), level: 'info', message: `Run started${record.runBy ? ` by ${describeRunRecordBy(record)}` : ''}${record.onlyCard ? ` (only the card '${record.onlyCard}')` : ''}` });
	for (const s of details?.steps ?? []) {
		const how = s.status === 'failed' ? 'failed' : s.status === 'ignored' ? 'failed, error ignored' : s.status === 'skipped' ? 'skipped' : 'succeeded';
		lines.push({ level: s.status === 'failed' ? 'error' : s.status === 'ignored' ? 'warn' : 'info', node: s.label, card: true, message: `Card '${s.label}' (${s.type || 'card'}) ${how}${typeof s.durationMs === 'number' ? ` in ${s.durationMs} ms` : ''}` });
		if (s.log) {
			for (const row of s.log.split('\n').filter(r => r.trim() !== '')) {
				lines.push({ level: 'info', node: s.label, card: true, message: row });
			}
			if (s.logTruncated) {
				lines.push({ level: 'info', node: s.label, card: true, message: '(only the end of this card\'s log was kept)' });
			}
		}
		if (s.output) {
			lines.push({ level: 'info', node: s.label, card: true, message: `Output: ${s.output}${s.outputTruncated ? ' (shortened in the run history)' : ''}` });
		}
		if (s.check) {
			lines.push({ level: s.check.passed ? 'info' : 'error', node: s.label, card: true, message: `Check ${s.check.passed ? 'passed' : 'did not pass'}${s.check.expected ? `: expected ${s.check.expected}` : ''}${s.check.actual !== undefined ? `, value ${s.check.actual}` : ''}` });
		}
		if (s.error) {
			lines.push({ level: s.status === 'ignored' ? 'warn' : 'error', node: s.label, card: true, message: s.error });
		}
	}
	for (const n of details?.nodes ?? []) {
		lines.push({ level: n.status === 'failed' ? 'error' : 'info', node: n.label, message: `Node '${n.label}' ${n.status === 'success' ? 'succeeded' : n.status}${typeof n.durationMs === 'number' ? ` in ${n.durationMs} ms` : ''}` });
		if (n.error) {
			lines.push({ level: 'error', node: n.label, message: n.error });
		}
	}
	const end = timeOfIso(record.endedAt);
	if (record.outcome !== 'running' && record.outcome !== 'waiting') {
		lines.push({ ...(end !== undefined ? { time: end } : {}), level: record.outcome === 'failed' ? 'error' : 'info', message: `Run ${record.outcome}${record.failedStep ? ` at '${record.failedStep}'` : ''}${record.error ? `: ${record.error}` : ''}` });
	}
	return lines;
}

export type RunLogLevelFilter = 'error' | 'warning';

export interface IRunLogFilter {
	readonly level?: RunLogLevelFilter;
	readonly node?: string;
	readonly contains?: string;
}

/** `level` as given ("error", "errors", "warning", "warn", ...) or undefined (all lines), or an error text. */
export function parseRunLogLevel(raw: unknown): { readonly level?: RunLogLevelFilter; readonly error?: string } {
	const v = raw === undefined || raw === null ? '' : String(raw).trim().toLowerCase();
	if (!v || v === 'all' || v === 'info') {
		return {};
	}
	if (v === 'error' || v === 'errors') {
		return { level: 'error' };
	}
	if (v === 'warning' || v === 'warnings' || v === 'warn') {
		return { level: 'warning' };
	}
	return { error: `Unknown level '${String(raw)}': use "error" (errors only) or "warning" (warnings and errors), or leave it out for all lines.` };
}

/** Whether `node` (a node id or title, any case) names the line's node. */
function nodeMatches(line: IRunLogLine, node: string): boolean {
	const want = node.trim().toLowerCase();
	return (!!line.nodeId && line.nodeId.toLowerCase() === want) || (!!line.node && line.node.trim().toLowerCase() === want);
}

/** The lines that pass the filter, each with its number in the whole log (1-based). */
export function filterRunLogLines(lines: readonly IRunLogLine[], filter: IRunLogFilter): { readonly n: number; readonly line: IRunLogLine }[] {
	const contains = filter.contains?.trim().toLowerCase();
	const node = filter.node?.trim();
	return lines.map((line, i) => ({ n: i + 1, line })).filter(({ line }) => {
		if (filter.level === 'error' && line.level !== 'error') {
			return false;
		}
		if (filter.level === 'warning' && line.level !== 'error' && line.level !== 'warn') {
			return false;
		}
		if (node && !nodeMatches(line, node)) {
			return false;
		}
		if (contains && !line.message.toLowerCase().includes(contains) && !(line.node ?? '').toLowerCase().includes(contains)) {
			return false;
		}
		return true;
	});
}

/** The node names of the lines (to say which exist when a node filter matches nothing). */
export function runLogNodeNames(lines: readonly IRunLogLine[]): string[] {
	return [...new Set(lines.map(l => l.node).filter((n): n is string => !!n))];
}

/** One line as text: `12. 02:40:36 ERROR [node: Fetch] message` (the number is the line's place in the whole log). */
export function formatRunLogLine(n: number, line: IRunLogLine, maxChars = RUN_LOG_LINE_MAX_CHARS): { readonly text: string; readonly shortened: boolean } {
	const time = line.time !== undefined ? clockOf(line.time) : line.timeText;
	const head = `${n}. ${time ? `${time} ` : ''}${line.level.toUpperCase()}${line.node ? ` [${line.card ? 'card' : 'node'}: ${line.node}]` : ''} `;
	const msg = line.message;
	if (msg.length <= maxChars) {
		return { text: head + msg, shortened: false };
	}
	return { text: `${head}${msg.slice(0, maxChars)} ... [line shortened: ${msg.length - maxChars} more characters]`, shortened: true };
}

export interface IRunLogPage {
	readonly lines: string[];
	/** Lines that pass the filter (all pages). */
	readonly matching: number;
	readonly offset: number;
	/** The offset of the next page, when there is more. */
	readonly nextOffset?: number;
	readonly shortenedLines: number;
	/** The page stopped early because of the character cap. */
	readonly stoppedAtCharCap: boolean;
}

/** One page of the (filtered) lines: from `offset` (0-based, into the matching lines), at most `limit` lines and the char cap. */
export function pageRunLogLines(matching: readonly { readonly n: number; readonly line: IRunLogLine }[], offset: number, limit: number, maxChars = RUN_LOG_RESULT_MAX_CHARS, lineMax = RUN_LOG_LINE_MAX_CHARS): IRunLogPage {
	const start = Math.max(0, Math.min(offset, matching.length));
	const out: string[] = [];
	let chars = 0;
	let shortened = 0;
	let stoppedAtCharCap = false;
	let i = start;
	for (; i < matching.length && out.length < limit; i++) {
		const f = formatRunLogLine(matching[i].n, matching[i].line, lineMax);
		if (out.length > 0 && chars + f.text.length + 1 > maxChars) {
			stoppedAtCharCap = true;
			break;
		}
		out.push(f.text);
		chars += f.text.length + 1;
		if (f.shortened) {
			shortened++;
		}
	}
	return { lines: out, matching: matching.length, offset: start, ...(i < matching.length ? { nextOffset: i } : {}), shortenedLines: shortened, stoppedAtCharCap };
}

/** A long error in the list keeps its start and its end (where a traceback names the error); the shortening is said. */
export function shortenError(error: string, head = 120, tail = 240): string {
	if (error.length <= head + tail + 40) {
		return error;
	}
	return `${error.slice(0, head)} ... [error shortened: ${error.length - head - tail} characters left out; read the run for the full error] ... ${error.slice(error.length - tail)}`;
}

/** A run entry as the list shows it (short keys, times as local text). */
export function describeRunLogEntry(e: IRunLogEntry): Record<string, unknown> {
	return {
		run: e.run,
		...(e.runNumber !== undefined ? { number: e.runNumber } : {}),
		...(e.kind !== 'workflow' && e.kind !== 'ticket' ? { kind: e.kind } : {}),
		...(e.startedAt !== undefined ? { started: formatRunLogDateTime(e.startedAt) } : {}),
		...(e.endedAt !== undefined ? { ended: formatRunLogDateTime(e.endedAt) } : {}),
		result: e.status,
		...(e.runBy ? { run_by: e.runBy } : {}),
		...(e.failedStep ? { failed_step: e.failedStep } : {}),
		...(e.error ? { error: shortenError(e.error) } : {}),
		...(e.runFolder ? { run_folder: runFolderNameOf(e.runFolder) } : {}),
		...(e.calledBy ? { called_by_node: e.calledBy } : {})
	};
}
