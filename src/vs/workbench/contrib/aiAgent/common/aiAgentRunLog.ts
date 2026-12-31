/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { AI_AGENT_NODE_RUNS_DIR } from './aiAgentOutput.js';
import { RunLogRounds } from './aiAgentRunRounds.js';
import { JOB_LINE, JobLogReader, jobMarkdown } from './orchestration/jobLog.js';
import { JOB_ROLES, totalUse } from './orchestration/jobModel.js';
import { historyLine, ROLE_LABELS, stepName } from './orchestration/jobText.js';
import { OneAiRunStages, STAGE_COLUMNS, stageCells } from './orchestration/oneAiRunStages.js';

/*
 * CI-254 (ANYAG-1035): the log of an AI Agent run, written while it runs, so a person or another AI can check a long run
 * midway. Two files per run, below `.agents/ai_agent_runs/` of the ticket (or of the workflow, for a node's card):
 * - `<card>.<YYYYMMDD-HHMMSS>.log.jsonl`: the record: one JSON object per line, only ever added to;
 * - `<card>.<YYYYMMDD-HHMMSS>.log.md`: the same run to read, the steps in time order, each with its plan item, made again from the record.
 * This file is pure: names, the lines, reading them back, the readable version, which old logs go.
 *
 * AI-07: a run of the agent engine is a job: what happens in it are the `job` lines (orchestration/jobLog.ts) between the
 * other ones, and the readable version shows its tasks instead of a plan.
 */

/** One line: `t` is its type, `at` the time it happened (ISO). */
export interface IRunLogLine {
	readonly t: string;
	readonly at: string;
	readonly [key: string]: unknown;
}

// ----- names -----

/** The first part of a card's log names (a ticket's card; a workflow node's card: node and card). */
export function runLogBase(cardId: string, nodeId?: string): string {
	const safe = (s: string) => s.replace(/[^A-Za-z0-9_-]+/g, '_').slice(0, 80) || 'x';
	return nodeId === undefined ? safe(cardId) : `${safe(nodeId)}-${safe(cardId)}`;
}

/** The folder of the logs below a ticket (or below the folder that holds a workflow's `.agents`). */
export const RUN_LOG_FOLDER: readonly string[] = ['.agents', AI_AGENT_NODE_RUNS_DIR];

const pad = (n: number, w = 2) => String(n).padStart(w, '0');

/** `<base>.<YYYYMMDD-HHMMSS>[-n]` */
export function runLogStem(base: string, at: Date, n = 1): string {
	return `${base}.${at.getFullYear()}${pad(at.getMonth() + 1)}${pad(at.getDate())}-${pad(at.getHours())}${pad(at.getMinutes())}${pad(at.getSeconds())}${n > 1 ? `-${n}` : ''}`;
}

export function runLogFiles(stem: string): { readonly log: string; readonly readable: string } {
	return { log: `${stem}.log.jsonl`, readable: `${stem}.log.md` };
}

const NAME = /^([A-Za-z0-9_-]+)\.(\d{8}-\d{6})(?:-(\d+))?\.log\.(jsonl|md)$/;

/** The parts of a log file's name; undefined for any other file. `order`: sorts the runs of a card by time. */
export function parseRunLogName(name: string): { readonly base: string; readonly stem: string; readonly order: string; readonly kind: 'jsonl' | 'md' } | undefined {
	const m = NAME.exec(name);
	return m ? { base: m[1], stem: name.slice(0, name.length - `.log.${m[4]}`.length), order: `${m[2]}-${(m[3] ?? '1').padStart(6, '0')}`, kind: m[4] as 'jsonl' | 'md' } : undefined;
}

const SHORT_RECORD_END = '.short_record.md';

/** UI-211: the page of what is left of a card's run that has no log (made again each time it is opened). */
export function shortRecordFile(base: string): string {
	return `${base}${SHORT_RECORD_END}`;
}

/** A log file, a short record (or a temporary copy): nothing on screen depends on it while it is written. */
export function isRunLogFile(path: string): boolean {
	return path.includes('.log.') && /[/\\]\.agents[/\\]ai_agent_runs[/\\][A-Za-z0-9_-]+\.\d{8}-\d{6}(?:-\d+)?\.log\.(?:jsonl|md)[^/\\]*$/.test(path) || path.includes(SHORT_RECORD_END) && /[/\\]\.agents[/\\]ai_agent_runs[/\\][A-Za-z0-9_-]+\.short_record\.md[^/\\]*$/.test(path);
}

/** Logs kept per card, and their size together (UI-211: 20, it was 5). */
export const RUN_LOGS_KEPT = 20;
export const RUN_LOGS_MAX_BYTES = 50 * 1024 * 1024;

/** The newest log of a card among file names. */
export function newestRunLog(names: readonly string[], base: string): string | undefined {
	return names.map(name => ({ name, p: parseRunLogName(name) })).filter(x => x.p?.base === base && x.p.kind === 'jsonl').sort((a, b) => a.p!.order < b.p!.order ? 1 : -1)[0]?.name;
}

/** The files of older runs of the same card that go: the newest ones stay, up to a count and a size. Never `current`. */
export function runLogsToRemove(files: readonly { readonly name: string; readonly size: number }[], base: string, current: string, keep = RUN_LOGS_KEPT, maxBytes = RUN_LOGS_MAX_BYTES): string[] {
	const runs = new Map<string, { order: string; size: number; names: string[] }>();
	for (const f of files) {
		const p = parseRunLogName(f.name);
		if (p?.base === base) {
			const r = runs.get(p.stem) ?? { order: p.order, size: 0, names: [] };
			r.size += f.size;
			r.names.push(f.name);
			runs.set(p.stem, r);
		}
	}
	let count = 1; // the current one, also before its first line
	let bytes = runs.get(current)?.size ?? 0;
	const out: string[] = [];
	let full = false;
	for (const [, r] of [...runs].filter(([stem]) => stem !== current).sort(([, a], [, b]) => a.order < b.order ? 1 : -1)) {
		full ||= count + 1 > keep || bytes + r.size > maxBytes;
		if (full) {
			out.push(...r.names);
		} else {
			count++;
			bytes += r.size;
		}
	}
	return out;
}

// ----- lines -----

/** The longest line (characters): the file tool of the agents shows at most 16,000 of a line. */
export const RUN_LOG_LINE_MAX = 15500;

export interface IRunLogCaps {
	readonly call: number;
	readonly result: number;
	readonly text: number;
	/** AI-07: the whole arguments and results of the calls come after their line (runLogRowsText). */
	readonly whole?: true;
}

export const RUN_LOG_CAPS: IRunLogCaps = { call: 5000, result: 9000, text: 8000, whole: true };
/** A very long run: smaller entries once its log has this many bytes. */
export const RUN_LOG_SMALL_AFTER = 15 * 1024 * 1024;
export const RUN_LOG_SMALL_CAPS: IRunLogCaps = { call: 1200, result: 2000, text: 1500 };

/** The start and the end of a long text; says what was cut. */
export function headAndTail(text: string, limit: number): string {
	if (text.length <= limit) {
		return text;
	}
	const tail = Math.floor(limit / 4);
	return `${text.slice(0, limit - tail)}\n[... ${text.length - limit} characters cut ...]\n${text.slice(text.length - tail)}`;
}

const LONG_FIELDS: Readonly<Record<string, 'call' | 'result' | 'text'>> = { call: 'call', result: 'result', text: 'text', answer: 'text', goal: 'text', why: 'text', expected: 'text', error: 'text' };

/**
 * A line of the job: the job is made again from it, so it is whole as long as it fits. Else its texts get shorter, and its
 * lists too: as many entries as fit, each entry its start and end (the path of a file is never cut).
 */
function jobLineText(line: IRunLogLine): string {
	let text = JSON.stringify(line);
	for (let limit = RUN_LOG_LINE_MAX; text.length > RUN_LOG_LINE_MAX && limit > 20; limit = Math.floor(limit * 0.7)) {
		const out: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(line)) {
			let short = v;
			if (typeof v === 'string') {
				short = headAndTail(v, limit);
			} else if (Array.isArray(v)) {
				let left = limit;
				const entries = v.map(x => typeof x === 'string' ? headAndTail(x, Math.floor(limit / 12)) : x);
				short = entries.filter(x => (left -= JSON.stringify(x).length) >= 0);
			}
			out[k] = short;
			if (JSON.stringify(short) !== JSON.stringify(v)) {
				out[`${k}_cut`] = { kept: Array.isArray(short) ? short.length : limit, of: Array.isArray(v) || typeof v === 'string' ? v.length : 0 };
			}
		}
		text = JSON.stringify(out);
	}
	return text.length <= RUN_LOG_LINE_MAX ? text : JSON.stringify({ t: line.t, at: line.at, too_long: text.length });
}

/** The line as it is written: long texts cut, each cut said in `<field>_cut` with the original length; never longer than RUN_LOG_LINE_MAX. */
export function runLogLineText(line: IRunLogLine, caps: IRunLogCaps = RUN_LOG_CAPS): string {
	if (line.t === JOB_LINE) {
		return jobLineText(line);
	}
	let scale = 1;
	for (; ;) {
		const out: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(line)) {
			if (v === undefined) {
				continue;
			}
			const cap = LONG_FIELDS[k];
			const limit = cap ? Math.floor(caps[cap] * scale) : Math.floor(2000 * scale);
			if (typeof v === 'string' && v.length > limit) {
				out[k] = headAndTail(v, limit);
				out[`${k}_cut`] = { kept: limit, of: v.length };
			} else {
				out[k] = v;
			}
		}
		const text = JSON.stringify(out);
		if (text.length <= RUN_LOG_LINE_MAX || scale < 0.02) {
			return text.length <= RUN_LOG_LINE_MAX ? text : JSON.stringify({ t: line.t, at: line.at, ...(line.step !== undefined ? { step: line.step } : {}), too_long: text.length });
		}
		scale *= 0.7;
	}
}

/** AI-07: a part of a text that the line right before it has no room for. */
export const LONG_TEXT_LINE = 'long_text';

/**
 * The line of the log, and after it the whole arguments and result of a call when the line had to shorten them: the copy
 * button of a call copies all of it, wherever the run is looked at. A log that got very long has no such parts any more.
 */
export function runLogRowsText(line: IRunLogLine, caps: IRunLogCaps = RUN_LOG_CAPS): string {
	const rows = [runLogLineText(line, caps)];
	if (caps.whole && (line.t === 'step' || line.t === 'sub_step')) {
		const said = parseRunLogLines(rows[0])[0];
		for (const of of ['call', 'result']) {
			const text = line[of];
			if (typeof text !== 'string' || said?.[of] === text) {
				continue;
			}
			for (let at = 0, part = 1; at < text.length; part++) {
				let take = RUN_LOG_LINE_MAX - 500;
				const row = () => JSON.stringify({ t: LONG_TEXT_LINE, at: line.at, of, part, ...(at + take >= text.length ? { last: true } : {}), text: text.slice(at, at + take) });
				let out = row();
				while (out.length > RUN_LOG_LINE_MAX) {
					// (quotes and line breaks take two characters)
					take = Math.floor(take * Math.min(0.9, RUN_LOG_LINE_MAX / out.length));
					out = row();
				}
				rows.push(out);
				at += take;
			}
		}
	}
	return rows.join('\n');
}

/** A line with the whole texts that came after it (`parts`); a text that is not complete there stays as the line has it. */
export function withLongTexts(line: IRunLogLine, parts: readonly IRunLogLine[]): IRunLogLine {
	const whole: Record<string, unknown> = {};
	for (const of of ['call', 'result']) {
		const mine = parts.filter(p => p.t === LONG_TEXT_LINE && p.of === of);
		if (mine.length && mine.at(-1)!.last === true && mine.every((p, i) => p.part === i + 1)) {
			whole[of] = mine.map(p => p.text).join('');
			whole[`${of}_cut`] = undefined;
		}
	}
	return { ...line, ...whole };
}

/** The lines of a log; a blank line or one that was not written to its end (the app was closed) is left out. */
export function parseRunLogLines(text: string): IRunLogLine[] {
	const out: IRunLogLine[] = [];
	for (const raw of text.split('\n')) {
		if (!raw.trim()) {
			continue;
		}
		try {
			const o: unknown = JSON.parse(raw);
			if (o && typeof o === 'object' && typeof (o as IRunLogLine).t === 'string') {
				out.push(o as IRunLogLine);
			}
		} catch {
			// a torn line
		}
	}
	return out;
}

// ----- the readable version -----

/** Whether the run goes on: known by who asks (a log cannot say itself that the app was closed). */
export type RunLogState = 'running' | 'interrupted' | 'ended';

interface IViewStep {
	readonly n: number;
	readonly tool: string;
	at: string;
	turn?: number;
	card?: number;
	round?: number;
	ms?: number;
	/** The model's time before it (thinking, writing the call). */
	modelMs?: number;
	status: string;
	why?: string;
	expected?: string;
	call?: string;
	result?: string;
	error?: string;
	verdict?: string;
	said?: string;
	subs: number;
	readonly item?: number;
	/** The title its item had then. */
	readonly itemTitle: string;
	/** AI-07: the number of the call in the job, and where it belongs ("Verifier, T2, step 1, attempt 2"). */
	readonly no?: number;
	readonly place?: () => string;
}

/** "step 4, 5"; AI-07: "call 4, 5" (a step of a job is more than one tool call). */
function stepNumbers(steps: readonly IViewStep[], after = ''): string {
	const calls = steps.every(s => s.no !== undefined);
	return `${calls ? 'call' : 'step'}${after} ${steps.map(s => calls ? s.no : s.n).join(', ')}`;
}

/** UI-260: a stage of the run begins or ends. */
interface IViewHeading {
	readonly heading: () => string;
}

/** What the page shows below the plan, in time order: a step, or one line about what happened between two steps (of a job: in the words of the job as it is when the page is made). */
type ViewEntry = IViewStep | string | (() => string | undefined) | IViewHeading;

const isHeading = (e: IViewStep | IViewHeading): e is IViewHeading => (e as Partial<IViewHeading>).heading !== undefined;

interface IViewItem {
	readonly n: number;
	readonly first: string;
	title: string;
	state: string;
	evidence?: string;
	readonly steps: IViewStep[];
}

const STATE_WORDS: Readonly<Record<string, string>> = {
	open: 'Not started', active: 'In work', aside: 'Set aside for later', done: 'Done', answered: 'Answered, not marked done', unchecked: 'Changed, not checked', failed: 'Not finished', dropped: 'No longer in the plan'
};

const str = (v: unknown) => typeof v === 'string' ? v : '';
const num = (v: unknown) => typeof v === 'number' && isFinite(v) ? v : undefined;
const nums = (v: unknown) => Array.isArray(v) ? v.filter((x): x is number => typeof x === 'number') : [];
/** AI-07: which worker of a job a line belongs to (a run without a job has one). */
const workerOf = (l: IRunLogLine) => `${str(l.role)} ${str(l.task)}`;

function oneLine(text: string, limit: number): string {
	const t = text.replace(/\s+/g, ' ').trim();
	return t.length > limit ? `${t.slice(0, limit - 3)}...` : t;
}

/** Text shown inside `...` (Markdown cannot act on it). */
const code = (text: string, limit: number) => `\`${oneLine(text, limit).replace(/`/g, '\'')}\``;
const plain = (text: string, limit: number) => oneLine(text, limit).replace(/[<>*_[\]#`|\\]/g, c => `\\${c}`);

export function runLogTime(iso: string): string {
	const d = new Date(iso);
	return isFinite(d.getTime()) ? `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}` : '-';
}

const clock = (iso: string) => runLogTime(iso).slice(11) || '-';

export function runLogDuration(ms: number): string {
	if (ms < 60_000) {
		return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`;
	}
	const min = Math.floor(ms / 60_000);
	return min < 60 ? `${min} min ${Math.floor(ms / 1000) % 60} s` : `${Math.floor(min / 60)} h ${min % 60} min`;
}

/** "1-4, 9" */
export function stepRanges(steps: readonly number[], max = 40): string {
	const ranges: [number, number][] = [];
	for (const n of [...steps].sort((a, b) => a - b)) {
		const last = ranges[ranges.length - 1];
		if (last && n <= last[1] + 1) {
			last[1] = n;
		} else {
			ranges.push([n, n]);
		}
	}
	const text = ranges.slice(0, max).map(([a, b]) => a === b ? `${a}` : `${a}-${b}`).join(', ');
	return ranges.length > max ? `${text} and ${ranges.length - max} more ranges` : text || '-';
}

/** The readable version is made again this often while the run goes on (and at once when it is opened). */
export const RUN_LOG_READABLE_MS = 30_000;
const READABLE_MAX_MS = 5 * 60_000;
/** It is written whole each time: a longer page is made less often, so that about this much is written per second at most. */
const READABLE_BYTES_PER_SEC = 2048;

/** CI-266: the time to the next readable version after one of `bytes`. */
export function readableEveryMs(bytes: number, least = RUN_LOG_READABLE_MS): number {
	return Math.max(least, Math.min(READABLE_MAX_MS, bytes / READABLE_BYTES_PER_SEC * 1000));
}

const EARLIER_ROUNDS_HEADING = '## Earlier rounds (short record)';
const STEPS_HEADING = '## Steps in time order';
const CONTINUED = /^> [\d:]{8} Continued by the user \(round (?:\d+|\?)\)\.$/;

/** UI-211: the line (from 1) of a readable log where round `index` (from 0) of its `of` rounds begins, or its short record of the earlier rounds. */
export function runLogLineOf(text: string, place: { readonly index: number; readonly of: number } | 'earlier'): number {
	const lines = text.split('\n');
	const steps = lines.indexOf(STEPS_HEADING);
	if (place === 'earlier') {
		return lines.indexOf(EARLIER_ROUNDS_HEADING) + 1 || 1;
	}
	const starts = lines.flatMap((l, i) => i > steps && CONTINUED.test(l) ? [i + 1] : []);
	// (the first round of a run was not continued)
	return starts[place.index - (place.of - starts.length)] ?? steps + 1;
}

const VERDICT_WORDS: Readonly<Record<string, string>> = { met: 'as expected', partly: 'partly as expected', not: 'not as expected' };
/** AI-37: the parts of a reply. */
const ENDED_PART: Readonly<Record<string, string>> = { text: 'text', thinking: 'thinking', arguments: 'call of a tool' };

/** Reads the lines one after the other (as they are written, or from the file) and writes the readable version. */
export class RunLogView {
	private readonly items = new Map<number, IViewItem>();
	private order: number[] = [];
	private readonly steps = new Map<number, IViewStep>();
	private readonly timeline: ViewEntry[] = [];
	/** The item of the step before (null: it had none; undefined: no step yet). */
	private itemNow: number | null | undefined;
	/** A line said just now that the run goes back to this item. */
	private backTo: number | undefined;
	private dayNow = '';
	/** The rounds in this log, and (same index) their tokens. */
	readonly track = new RunLogRounds();
	private readonly tokens: { input: number; output: number }[] = [];
	/** UI-211: the short record of the rounds before this log. */
	private kept = '';
	private head: IRunLogLine | undefined;
	/** What was said last, for the next step (AI-07: of the same worker). */
	private readonly said = new Map<string, string>();
	private waiting: string | undefined;
	/** AI-07: the job of the run. */
	private readonly jobLines = new JobLogReader();
	/** UI-260: the stages it went through, when one AI does it. */
	private readonly stages = new OneAiRunStages();
	private hasPlan = false;
	/** The last line said the run ended. */
	ended = false;
	private endText = '';
	private answer = '';
	/** CI-320: the problems it found besides its task. */
	private issues: readonly string[] = [];
	private lastAt = '';
	/** The number of the last step (Continue counts on from it). */
	lastStep = 0;
	/** Lines read. */
	count = 0;

	add(l: IRunLogLine): void {
		if (l.t === LONG_TEXT_LINE) {
			return;
		}
		this.count++;
		this.lastAt = l.at || this.lastAt;
		this.track.add(l);
		if (l.t === 'run_start' || l.t === 'continue') {
			this.ended = false;
			this.waiting = undefined;
			if (l.t === 'run_start') {
				this.head = l;
			}
		}
		while (this.tokens.length < this.track.rounds.length) {
			this.tokens.push({ input: 0, output: 0 });
		}
		const round = this.tokens[this.tokens.length - 1];
		for (const ev of this.jobLines.add(l)) {
			const job = this.jobLines.job;
			// (a call is a step of the page, and that a round begins is said already)
			if (job && ev.e !== 'action' && ev.e !== 'start') {
				this.day(ev.at);
				this.timeline.push(() => {
					const h = historyLine(job, ev);
					return h && `${clock(ev.at)} ${plain(h.text, 500)}`;
				});
			}
			for (const { at, text } of job ? this.stages.add(job, ev) : []) {
				this.day(at);
				// (a long outcome stands whole under "What happened")
				this.timeline.push({ heading: () => `${clock(at)} ${plain(typeof text === 'string' ? text : text(), 400)}` });
			}
		}
		switch (l.t) {
			case 'continue':
				this.line(l, `Continued by the user (round ${num(l.round) ?? '?'}).`);
				this.itemNow = undefined;
				break;
			case 'earlier_rounds':
				this.kept += str(l.text);
				break;
			case 'interrupted':
				this.line(l, `The run before this point was interrupted: AnyAgent was closed or stopped working. Its last line is of ${runLogTime(str(l.last_line_at))}.`);
				for (const s of this.steps.values()) {
					if (s.status === 'running') {
						s.status = 'interrupted';
					}
				}
				break;
			case 'plan':
				if (this.hasPlan) {
					// Continue: the same items as a rule; one that is not in this plan any more says so
					this.items.forEach(i => { i.state = 'dropped'; });
				}
				this.hasPlan = true;
				for (const i of Array.isArray(l.items) ? l.items as Record<string, unknown>[] : []) {
					const it = this.item(num(i.n) ?? 0, str(i.title));
					it.state = str(i.state) || 'open';
					if (it.title !== str(i.title)) {
						this.line(l, `Item ${it.n} renamed from "${plain(it.title, 200)}" to "${plain(str(i.title), 200)}"`);
						it.title = str(i.title);
					}
				}
				this.order = nums(l.order);
				if (str(l.note)) {
					this.line(l, plain(str(l.note), 300));
				}
				break;
			case 'plan_change':
				this.planChange(l);
				break;
			case 'step_started': {
				const s = this.step(l);
				s.status = 'running';
				break;
			}
			case 'step': {
				const s = this.step(l);
				s.status = str(l.status) || 'ok';
				s.ms = num(l.duration_ms);
				s.modelMs = num(l.model_ms);
				s.result = oneLine(str(l.result), 260);
				s.error = str(l.error) || str(l.not_run) || undefined;
				const t = l.tokens_so_far as { input?: unknown; output?: unknown } | undefined;
				if (round && t) {
					round.input = num(t.input) ?? round.input;
					round.output = num(t.output) ?? round.output;
				}
				break;
			}
			case 'verdict':
				for (const n of nums(l.about)) {
					const s = this.steps.get(n);
					if (s) {
						s.verdict = `${VERDICT_WORDS[str(l.verdict)] ?? str(l.verdict)}${str(l.why) ? `: ${oneLine(str(l.why), 300)}` : ''}${str(l.decision) ? `. Next: ${str(l.decision)}${str(l.decision_why) ? ` (${oneLine(str(l.decision_why), 200)})` : ''}` : ''}`;
					}
				}
				break;
			case 'sub_step': {
				const s = this.steps.get(num(l.of_step) ?? -1);
				if (s) {
					s.subs++;
				}
				break;
			}
			case 'text':
				this.said.set(workerOf(l), oneLine(str(l.text), 300));
				break;
			case 'notice':
			case 'sent_back':
			case 'review':
				this.line(l, `${l.t === 'review' ? `Review (${str(l.by) || 'check'}): ` : l.t === 'sent_back' ? `A call of ${str(l.tool)} was sent back to the agent, not run: ` : ''}${plain(str(l.text), 400)}`);
				break;
			case 'reply_ended':
				this.line(l, `A reply of the AI${str(l.role) ? ` (${str(l.role)})` : ''} was ended after ${num(l.chars) ?? '?'} characters, for its ${ENDED_PART[str(l.part)] ?? 'text'} said the same again and again: ${plain(str(l.repeats), 200) || 'one word without an end'}`);
				break;
			case 'permission_wait':
				if (l.phase === 'start') {
					this.waiting = str(l.asks);
				} else {
					this.waiting = undefined;
					const during = this.steps.get(num(l.during_step) ?? 0);
					this.line(l, `Waited ${runLogDuration(num(l.waited_ms) ?? 0)} for permission${num(l.during_step) ? ` in ${during ? stepNumbers([during]) : `step ${l.during_step}`}` : ''} (${plain(str(l.asks), 200)}): ${plain(str(l.answer), 200)}`);
				}
				break;
			case 'run_end':
				this.ended = true;
				this.waiting = undefined;
				this.endText = str(l.reason_text) || str(l.reason);
				this.answer = str(l.answer);
				this.issues = Array.isArray(l.issues) ? l.issues.filter((x): x is string => typeof x === 'string') : [];
				if (round) {
					const t = l.totals as { input?: unknown; output?: unknown } | undefined;
					round.input = num(t?.input) ?? round.input;
					round.output = num(t?.output) ?? round.output;
				}
				for (const s of this.steps.values()) {
					if (s.status === 'running') {
						s.status = 'not finished';
					}
				}
				this.line(l, `The run ended: ${plain(this.endText, 300)}`);
				break;
		}
	}

	private line(l: IRunLogLine, text: string): void {
		this.day(l.at);
		this.timeline.push(`${clock(l.at)} ${text}`);
	}

	/** The entries say the time only: a new day gets a line. */
	private day(at: string): void {
		const day = runLogTime(at).slice(0, 10);
		if (/^\d{4}-/.test(day)) {
			if (this.dayNow && day !== this.dayNow) {
				this.timeline.push(day);
			}
			this.dayNow = day;
		}
	}

	private item(n: number, title: string): IViewItem {
		let i = this.items.get(n);
		if (!i) {
			i = { n, first: title, title, state: 'open', steps: [] };
			this.items.set(n, i);
		}
		return i;
	}

	private step(l: IRunLogLine): IViewStep {
		const n = num(l.step) ?? 0;
		let s = this.steps.get(n);
		if (!s) {
			const item = num(l.item);
			s = { n, tool: str(l.tool), at: l.at, status: 'running', subs: 0, ...(item !== undefined ? { item } : {}), itemTitle: str(l.item_title), ...(num(l.no) !== undefined ? { no: num(l.no), place: this.placeOf(l) } : this.helperOf(l)) };
			this.steps.set(n, s);
			this.lastStep = Math.max(this.lastStep, n);
			const of = item !== undefined ? this.item(item, s.itemTitle) : undefined;
			if (this.itemNow !== (item ?? null)) {
				if (of && this.backTo !== item) {
					this.line(l, `${of.steps.length ? 'Back to' : 'Begins with'} item ${item}: ${plain(s.itemTitle || of.title, 200)}`);
				} else if (!of && this.itemNow !== undefined) {
					this.line(l, 'Goes on without an item');
				}
				this.itemNow = item ?? null;
			}
			this.backTo = undefined;
			of?.steps.push(s);
			this.day(l.at);
			this.timeline.push(s);
			s.said = this.said.get(workerOf(l));
			this.said.delete(workerOf(l));
		}
		s.at = str(l.started_at) || s.at;
		s.turn = num(l.turn) ?? s.turn;
		s.card = num(l.card_step) ?? s.card;
		s.round = num(l.round) ?? s.round;
		s.why = oneLine(str(l.why), 400) || s.why;
		s.expected = oneLine(str(l.expected), 300) || s.expected;
		s.call = oneLine(str(l.call), 300) || s.call;
		return s;
	}

	/** AI-07: "T2, step 1, attempt 2", for another role than the Executor with its name in front. */
	private placeOf(l: IRunLogLine): () => string {
		const job = this.jobLines.job;
		const role = JOB_ROLES.find(r => r === l.role);
		const attempt = num(l.n) ?? 1;
		return () => [role ? ROLE_LABELS[role] : '', (job && str(l.on) ? stepName(job, str(l.on)) : '') || str(l.task), attempt > 1 ? `attempt ${attempt}` : ''].filter(Boolean).join(', ');
	}

	/** UI-260: a call of another role that is no call of the job: of one AI the stage it belongs to ("Check"), else the role. */
	private helperOf(l: IRunLogLine): Pick<IViewStep, 'place'> {
		const role = JOB_ROLES.find(r => r === l.role);
		const name = role && (role === 'verifier' && this.jobLines.job?.oneAi ? this.stages.nameNow() : ROLE_LABELS[role]);
		return name ? { place: () => name } : {};
	}

	private planChange(l: IRunLogLine): void {
		const n = num(l.item) ?? 0;
		const title = str(l.title);
		const it = n ? this.item(n, title) : undefined;
		const why = str(l.why) ? ` Why: ${plain(str(l.why), 300)}` : '';
		const say = (text: string) => this.line(l, `Item ${n} ${text}`);
		switch (str(l.change)) {
			case 'added':
				say(`added: ${plain(title, 200)}`);
				break;
			case 'renamed':
				it!.title = title;
				say(`renamed from "${plain(str(l.was), 200)}" to "${plain(title, 200)}"`);
				break;
			case 'split':
				say(`split into items ${nums(l.into).join(', ')}.${why}`);
				break;
			case 'new_approach':
				say(`gets a new approach: ${plain(str(l.approach) || '-', 300).replace(/[.\s]+$/, '')}.${why}`);
				break;
			case 'same_failure':
				say(`the same failure came again: ${plain(str(l.approach) || '-', 300)}`);
				break;
			case 'set_aside':
				say(`set aside for later.${why}`);
				break;
			case 'back':
				say(`taken up again.${why}`);
				this.backTo = n;
				break;
			case 'gave_up':
				say(`gets no further approach.${why}`);
				break;
			case 'reminded':
				say('has no output yet; the agent was reminded.');
				break;
			case 'done':
				// (its state follows)
				if (it) {
					it.evidence = str(l.evidence) || it.evidence;
				}
				break;
			case 'state': {
				const to = str(l.to);
				if (it) {
					it.state = to || it.state;
					it.evidence = str(l.evidence) || it.evidence;
				}
				// in work, set aside, not in work any more: other lines and the steps say it
				if (!['open', 'active', 'aside'].includes(to)) {
					const evidence = str(l.evidence) || (to === 'done' ? it?.evidence ?? '' : '');
					say(`is now: ${STATE_WORDS[to] ?? to}${evidence ? ` (${plain(evidence, 300)})` : ''}`);
				}
				break;
			}
			case 'reordered':
				this.order = nums(l.order);
				this.line(l, `New order of the items: ${this.order.join(', ')}`);
				break;
		}
	}

	private spent(s: IViewStep, now: number): number {
		return (s.modelMs ?? 0) + (s.ms ?? (s.status === 'running' ? Math.max(0, now - Date.parse(s.at)) : 0));
	}

	/** `logName`: the file with the full record, next to this one. `everyMs`: how often the page is made again while the run goes on. */
	render(state: RunLogState, logName: string, nowMs: number, everyMs = RUN_LOG_READABLE_MS): string {
		const now = state === 'running' ? nowMs : Date.parse(this.lastAt) || nowMs;
		const out: string[] = [];
		const h = this.head;
		const card = str(h?.card) || 'AI Agent';
		out.push(`# Run log: ${plain(card, 120)}${str(h?.ticket) ? ` (${plain(str(h?.ticket), 60)})` : ''}`, '');
		const last = this.steps.get(this.lastStep);
		const running = [...this.steps.values()].filter(s => s.status === 'running');
		const stateWords = state === 'running' ? (this.waiting ? `Running, waiting for permission: ${plain(this.waiting, 200)}` : 'Running')
			: state === 'interrupted' ? `Interrupted: AnyAgent was closed or stopped working while it ran. The last line is of ${runLogTime(this.lastAt)}`
				: `Ended: ${plain(this.endText || '-', 300)}`;
		out.push(`- State: **${stateWords}**`);
		if (state !== 'running') {
			out.push(...this.issues.map(x => `- Issue found: ${plain(x, 300)}`));
		}
		out.push(`- This page was made: ${runLogTime(new Date(nowMs).toISOString())}${state === 'running' ? `. While the run goes on it is made again about every ${everyMs < 90_000 ? `${Math.round(everyMs / 1000)} seconds` : `${Math.round(everyMs / 60_000)} minutes`}, and at once by "Open run log"; if this time is much longer ago, the run was interrupted` : ''}`);
		const items = this.sorted();
		if (last) {
			const item = items.find(i => i.steps.includes(last));
			const cur = running[0] ?? last;
			out.push(`- ${running.length ? `Running now: ${stepNumbers(running)}, ${code(cur.tool, 80)} since ${clock(cur.at)} (${runLogDuration(Math.max(0, now - Date.parse(cur.at)))})` : `Last ${stepNumbers([last], ':')}, ${code(last.tool, 80)} at ${clock(last.at)}`}${item ? `, item ${item.n}` : cur.place?.() ? `, ${cur.place()}` : ''}`);
		} else {
			out.push('- No step has run yet');
		}
		const { rounds, earlier, continuedFrom } = this.track;
		const elapsed = rounds.reduce((a, r, i) => a + (Math.max(0, (state === 'running' && i === rounds.length - 1 ? now : Date.parse(r.last)) - Date.parse(r.at)) || 0), 0);
		out.push(`- Started: ${runLogTime(h?.at ?? '')}; ran for ${runLogDuration(elapsed)}${rounds.length > 1 ? ` in ${rounds.length} rounds` : ''}`);
		if (continuedFrom) {
			out.push(`- Earlier rounds: their log is ${code(continuedFrom.replace(/\.jsonl$/, '.md'), 200)} in the same folder`);
		} else if (earlier || this.kept) {
			out.push(`- Earlier rounds: ${[earlier ? `${earlier.rounds} round${earlier.rounds === 1 ? '' : 's'}` : '', earlier?.steps !== undefined ? `${earlier.steps} steps` : '', earlier?.ms !== undefined ? runLogDuration(earlier.ms) : ''].filter(Boolean).join(', ') || 'yes'}. They have no full log${this.kept ? '; what was kept of them is under "Earlier rounds"' : ''}`);
		}
		const job = this.jobLines.job;
		// (while a job runs, only its own record has the calls of every role)
		const use = job && totalUse(job);
		const input = Math.max(use?.input ?? 0, this.tokens.reduce((a, r) => a + r.input, 0));
		const output = Math.max(use?.output ?? 0, this.tokens.reduce((a, r) => a + r.output, 0));
		out.push(`- Tokens so far: ${input.toLocaleString('en-US')} in, ${output.toLocaleString('en-US')} out; model: ${plain(str(h?.model) || '-', 80)}`);
		if (h?.goal) {
			out.push(`- Goal: ${plain(str(h.goal), 500)}${job?.oneAi ? ` (${str(h.goal).length > 500 ? 'Shortened here. ' : ''}Given to the AI as a whole with its first request.)` : ''}`);
		}
		out.push(`- Full record: ${code(logName, 200)} in the same folder, one JSON object per line. Look up a ${job ? 'call' : 'step'} there by its number, for example ${code(job ? `"no":${last?.no ?? 1},` : `"step":${last?.n ?? 1},`, 40)}. Texts are shortened here; protected content is left out of both files.`, '');

		const stages = job ? this.stages.all(job, state === 'running') : [];
		if (stages.length) {
			out.push('## What happened', '', `| ${STAGE_COLUMNS.join(' | ')} |`, `|${STAGE_COLUMNS.map(() => '---|').join('')}`, ...stageCells(stages).map(cells => `| ${cells.map(c => plain(c, 4000)).join(' | ')} |`), '');
		}
		out.push(...(job ? jobMarkdown(job) : []));
		if (!job || items.length) {
			out.push('## Plan', '');
		}
		if (items.length) {
			out.push('| Item | First title | Title now | State | Steps | Step numbers | Time spent | Failed calls | Last activity |', '|---|---|---|---|---|---|---|---|---|');
			for (const i of items) {
				const lastStep = i.steps[i.steps.length - 1];
				out.push(`| ${i.n} | ${plain(i.first, 160)} | ${i.title === i.first ? 'same' : plain(i.title, 160)} | ${this.stateOf(i)} | ${i.steps.length} | ${stepRanges(i.steps.map(s => s.n))} | ${runLogDuration(i.steps.reduce((a, s) => a + this.spent(s, now), 0))} | ${i.steps.filter(s => s.status === 'failed' || s.status === 'blocked').length} | ${lastStep ? `${clock(lastStep.at)} (step ${lastStep.n})` : '-'} |`);
			}
		} else if (!job) {
			out.push(this.hasPlan ? 'The plan has no items.' : 'The agent has not made a plan yet.');
		}
		if (this.kept) {
			out.push('', EARLIER_ROUNDS_HEADING, '', ...this.kept.split('\n').map(x => `    ${x}`));
		}
		out.push('', STEPS_HEADING, '');
		if (!this.timeline.length) {
			out.push('Nothing so far.', '');
		}
		for (const entry of this.timeline) {
			const e = typeof entry === 'function' ? entry() : entry;
			if (typeof e === 'string') {
				out.push(`> ${e}`, '');
			} else if (e && isHeading(e)) {
				out.push(`### ${e.heading()}`, '');
			} else if (e) {
				this.renderStep(out, e, now);
			}
		}
		if (this.answer) {
			out.push('## Answer of the run', '', ...headAndTail(this.answer, 4000).split('\n').map(x => `    ${x}`), '');
		}
		return out.join('\n');
	}

	private stateOf(i: IViewItem): string {
		return i.state === 'open' && i.steps.length ? 'Begun, not finished' : STATE_WORDS[i.state] ?? i.state;
	}

	private sorted(): IViewItem[] {
		const at = (n: number) => { const i = this.order.indexOf(n); return i < 0 ? this.order.length + n : i; };
		return [...this.items.values()].sort((a, b) => at(a.n) - at(b.n));
	}

	private renderStep(out: string[], s: IViewStep, now: number): void {
		const card = s.no === undefined && s.card !== undefined && s.card !== s.n ? ` (${s.round && s.round > 1 ? `round ${s.round}, ` : ''}step ${s.card} on the card)` : '';
		const place = s.item !== undefined ? `item ${s.item}${s.itemTitle ? `: ${plain(s.itemTitle, 100)}` : ''}` : s.place?.() ?? 'no item';
		out.push(`**${s.no !== undefined ? `Call ${s.no}` : `Step ${s.n}`}**${card} · ${place} · ${clock(s.at)} · ${s.status === 'running' ? `running for ${runLogDuration(Math.max(0, now - Date.parse(s.at)))}` : runLogDuration(s.ms ?? 0)} · ${code(s.tool, 80)} · ${s.status}`);
		if (s.said) {
			out.push(`- Said before: ${plain(s.said, 300)}`);
		}
		// (a call of a job belongs to a step, whose reason stands there)
		if (s.why || s.no === undefined) {
			out.push(`- Why: ${s.why ? plain(s.why, 400) : 'not given'}`);
		}
		if (s.expected) {
			out.push(`- Expected: ${plain(s.expected, 300)}`);
		}
		if (s.call) {
			out.push(`- Call: ${code(s.call, 300)}`);
		}
		if (s.subs) {
			out.push(`- ${s.subs} step${s.subs === 1 ? '' : 's'} of a sub-task (in the full record: ${code(`"of_step":${s.n},`, 40)})`);
		}
		if (s.error) {
			out.push(`- Not run: ${plain(s.error, 260)}`);
		}
		if (s.result) {
			out.push(`- Result: ${code(s.result, 260)}`);
		}
		if (s.verdict) {
			out.push(`- The agent's own verdict: ${plain(s.verdict, 460)}`);
		}
		out.push('');
	}
}
