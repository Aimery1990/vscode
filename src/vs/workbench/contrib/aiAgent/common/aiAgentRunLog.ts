/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { AI_AGENT_NODE_RUNS_DIR } from './aiAgentOutput.js';

/*
 * CI-254 (ANYAG-1035): the log of an AI Agent run, written while it runs, so a person or another AI can check a long run
 * midway. Two files per run, below `.agents/ai_agent_runs/` of the ticket (or of the workflow, for a node's card):
 * - `<card>.<YYYYMMDD-HHMMSS>.log.jsonl`: the record: one JSON object per line, only ever added to;
 * - `<card>.<YYYYMMDD-HHMMSS>.log.md`: the same run to read, the steps grouped by plan item, made again from the record.
 * This file is pure: names, the lines, reading them back, the readable version, which old logs go.
 */

/** One line: `t` is its type, `at` the time it happened (ISO). */
export interface IRunLogLine {
	readonly t: string;
	readonly at: string;
	readonly [key: string]: unknown;
}

/** How a line says what was left out because it is (or shows) something protected. */
export const LEFT_OUT_OF_LOG = '[left out of this log]';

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

/** A log file (or its temporary copy): nothing on screen depends on it while it is written. */
export function isRunLogFile(path: string): boolean {
	return path.includes('.log.') && /[/\\]\.agents[/\\]ai_agent_runs[/\\][A-Za-z0-9_-]+\.\d{8}-\d{6}(?:-\d+)?\.log\.(?:jsonl|md)[^/\\]*$/.test(path);
}

/** Logs kept per card, and their size together. */
export const RUN_LOGS_KEPT = 5;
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
}

export const RUN_LOG_CAPS: IRunLogCaps = { call: 5000, result: 9000, text: 8000 };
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

const LONG_FIELDS: Readonly<Record<string, keyof IRunLogCaps>> = { call: 'call', result: 'result', text: 'text', answer: 'text', goal: 'text', why: 'text', expected: 'text', error: 'text' };

/** The line as it is written: long texts cut, each cut said in `<field>_cut` with the original length; never longer than RUN_LOG_LINE_MAX. */
export function runLogLineText(line: IRunLogLine, caps: IRunLogCaps = RUN_LOG_CAPS): string {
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
}

interface IViewItem {
	readonly n: number;
	readonly first: string;
	title: string;
	state: string;
	evidence?: string;
	readonly notes: string[];
	readonly steps: IViewStep[];
}

const STATE_WORDS: Readonly<Record<string, string>> = {
	open: 'Not started', active: 'In work', aside: 'Set aside for later', done: 'Done', answered: 'Answered, not marked done', unchecked: 'Changed, not checked', failed: 'Not finished', dropped: 'No longer in the plan'
};

const str = (v: unknown) => typeof v === 'string' ? v : '';
const num = (v: unknown) => typeof v === 'number' && isFinite(v) ? v : undefined;
const nums = (v: unknown) => Array.isArray(v) ? v.filter((x): x is number => typeof x === 'number') : [];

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

const VERDICT_WORDS: Readonly<Record<string, string>> = { met: 'as expected', partly: 'partly as expected', not: 'not as expected' };

/** Reads the lines one after the other (as they are written, or from the file) and writes the readable version. */
export class RunLogView {
	private readonly items = new Map<number, IViewItem>();
	private order: number[] = [];
	private readonly steps = new Map<number, IViewStep>();
	private readonly events: string[] = [];
	private readonly changes: string[] = [];
	private readonly rounds: { start: number; last: number; input: number; output: number }[] = [];
	private readonly other: IViewStep[] = [];
	private head: IRunLogLine | undefined;
	private said: string | undefined;
	private waiting: string | undefined;
	private hasPlan = false;
	/** The last line said the run ended. */
	ended = false;
	private endText = '';
	private answer = '';
	private lastAt = '';
	/** The number of the last step (Continue counts on from it). */
	lastStep = 0;
	/** Lines read. */
	count = 0;

	add(l: IRunLogLine): void {
		this.count++;
		this.lastAt = l.at || this.lastAt;
		const time = Date.parse(l.at);
		if (l.t === 'run_start' || l.t === 'continue') {
			this.rounds.push({ start: time, last: time, input: 0, output: 0 });
			this.ended = false;
			this.waiting = undefined;
			if (l.t === 'run_start') {
				this.head = l;
			}
		}
		const round = this.rounds[this.rounds.length - 1];
		if (round && isFinite(time) && l.t !== 'interrupted') {
			round.last = Math.max(round.last, time);
		}
		switch (l.t) {
			case 'continue':
				this.events.push(`${clock(l.at)} Continued by the user (round ${num(l.round) ?? '?'}).`);
				break;
			case 'interrupted':
				this.events.push(`${clock(l.at)} The run before this point was interrupted: AnyAgent was closed or stopped working. Its last line is of ${runLogTime(str(l.last_line_at))}.`);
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
						it.notes.push(`Renamed from "${plain(it.title, 200)}" to "${plain(str(i.title), 200)}" when the run was continued`);
						it.title = str(i.title);
					}
				}
				this.order = nums(l.order);
				if (str(l.note)) {
					this.changes.push(`${clock(l.at)} ${plain(str(l.note), 300)}`);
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
				this.said = oneLine(str(l.text), 300);
				break;
			case 'notice':
			case 'sent_back':
			case 'review':
				this.events.push(`${clock(l.at)} ${l.t === 'review' ? `Review (${str(l.by) || 'check'}): ` : l.t === 'sent_back' ? `A call of ${str(l.tool)} was sent back to the agent, not run: ` : ''}${plain(str(l.text), 400)}`);
				break;
			case 'permission_wait':
				if (l.phase === 'start') {
					this.waiting = str(l.asks);
				} else {
					this.waiting = undefined;
					this.events.push(`${clock(l.at)} Waited ${runLogDuration(num(l.waited_ms) ?? 0)} for permission (${plain(str(l.asks), 200)}): ${plain(str(l.answer), 200)}`);
				}
				break;
			case 'run_end':
				this.ended = true;
				this.waiting = undefined;
				this.endText = str(l.reason_text) || str(l.reason);
				this.answer = str(l.answer);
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
				this.events.push(`${clock(l.at)} The run ended: ${plain(this.endText, 300)}`);
				break;
		}
	}

	private item(n: number, title: string): IViewItem {
		let i = this.items.get(n);
		if (!i) {
			i = { n, first: title, title, state: 'open', notes: [], steps: [] };
			this.items.set(n, i);
		}
		return i;
	}

	private step(l: IRunLogLine): IViewStep {
		const n = num(l.step) ?? 0;
		let s = this.steps.get(n);
		if (!s) {
			s = { n, tool: str(l.tool), at: l.at, status: 'running', subs: 0 };
			this.steps.set(n, s);
			this.lastStep = Math.max(this.lastStep, n);
			const item = num(l.item);
			(item !== undefined ? this.item(item, str(l.item_title)).steps : this.other).push(s);
			if (this.said) {
				s.said = this.said;
				this.said = undefined;
			}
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

	private planChange(l: IRunLogLine): void {
		const n = num(l.item) ?? 0;
		const title = str(l.title);
		const it = n ? this.item(n, title) : undefined;
		const after = num(l.after_step) ? ` (after step ${l.after_step})` : ' (before the first step)';
		const why = str(l.why) ? ` Why: ${plain(str(l.why), 300)}` : '';
		let text = '';
		switch (str(l.change)) {
			case 'added':
				text = `added: ${plain(title, 200)}`;
				break;
			case 'renamed':
				it!.title = title;
				text = `renamed from "${plain(str(l.was), 200)}" to "${plain(title, 200)}"`;
				break;
			case 'split':
				text = `split into items ${nums(l.into).join(', ')}.${why}`;
				break;
			case 'new_approach':
				text = `new approach: ${plain(str(l.approach) || '-', 300).replace(/[.\s]+$/, '')}.${why}`;
				break;
			case 'set_aside':
				text = `set aside for later.${why}`;
				break;
			case 'back':
				text = `taken up again.${why}`;
				break;
			case 'gave_up':
				text = `no further approach is tried.${why}`;
				break;
			case 'reminded':
				text = `the agent was reminded that this item has no output yet.`;
				break;
			case 'done':
				if (it) {
					it.evidence = str(l.evidence) || it.evidence;
				}
				return;
			case 'state':
				if (it) {
					it.state = str(l.to) || it.state;
					it.evidence = str(l.evidence) || it.evidence;
				}
				text = `now: ${str(l.to) === 'open' ? 'Not in work any more, not finished' : STATE_WORDS[str(l.to)] ?? str(l.to)}${str(l.evidence) ? ` (${plain(str(l.evidence), 300)})` : ''}`;
				break;
			case 'reordered':
				this.order = nums(l.order);
				this.changes.push(`${clock(l.at)} New order of the items${after}: ${this.order.join(', ')}`);
				return;
			default:
				return;
		}
		it?.notes.push(`${text[0].toUpperCase()}${text.slice(1)}${after}`);
		this.changes.push(`${clock(l.at)} Item ${n} ${text}${after}`);
	}

	private spent(s: IViewStep, now: number): number {
		return (s.modelMs ?? 0) + (s.ms ?? (s.status === 'running' ? Math.max(0, now - Date.parse(s.at)) : 0));
	}

	/** `logName`: the file with the full record, next to this one. */
	render(state: RunLogState, logName: string, nowMs: number): string {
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
		out.push(`- This page was made: ${runLogTime(new Date(nowMs).toISOString())}${state === 'running' ? '. It is made again about every 30 seconds while the run goes on; if this time is long ago, the run was interrupted' : ''}`);
		const items = this.sorted();
		if (last) {
			const item = items.find(i => i.steps.includes(last));
			const cur = running[0] ?? last;
			out.push(`- ${running.length ? `Running now: step ${running.map(s => s.n).join(', ')}, ${code(cur.tool, 80)} since ${clock(cur.at)} (${runLogDuration(Math.max(0, now - Date.parse(cur.at)))})` : `Last step: ${last.n}, ${code(last.tool, 80)} at ${clock(last.at)}`}${item ? `, item ${item.n}` : ''}`);
		} else {
			out.push('- No step has run yet');
		}
		const elapsed = this.rounds.reduce((a, r, i) => a + Math.max(0, (state === 'running' && i === this.rounds.length - 1 ? now : r.last) - r.start), 0);
		out.push(`- Started: ${runLogTime(h?.at ?? '')}; ran for ${runLogDuration(elapsed)}${this.rounds.length > 1 ? ` in ${this.rounds.length} rounds` : ''}`);
		const input = this.rounds.reduce((a, r) => a + r.input, 0);
		const output = this.rounds.reduce((a, r) => a + r.output, 0);
		out.push(`- Tokens so far: ${input.toLocaleString('en-US')} in, ${output.toLocaleString('en-US')} out; model: ${plain(str(h?.model) || '-', 80)}`);
		if (h?.goal) {
			out.push(`- Goal: ${plain(str(h.goal), 500)}`);
		}
		out.push(`- Full record: ${code(logName, 200)} in the same folder, one JSON object per line. Look up a step there by its number, for example ${code(`"step":${last?.n ?? 1},`, 40)}. Texts are shortened here; protected content is left out of both files.`, '');

		out.push('## Plan', '');
		if (items.length) {
			out.push('| Item | First title | Title now | State | Steps | Time spent | Failed calls | Last activity |', '|---|---|---|---|---|---|---|---|');
			for (const i of items) {
				const lastStep = i.steps[i.steps.length - 1];
				out.push(`| ${i.n} | ${plain(i.first, 160)} | ${i.title === i.first ? 'same' : plain(i.title, 160)} | ${this.stateOf(i)} | ${i.steps.length} | ${runLogDuration(i.steps.reduce((a, s) => a + this.spent(s, now), 0))} | ${i.steps.filter(s => s.status === 'failed' || s.status === 'blocked').length} | ${lastStep ? `${clock(lastStep.at)} (step ${lastStep.n})` : '-'} |`);
			}
		} else {
			out.push(this.hasPlan ? 'The plan has no items.' : 'The agent has not made a plan yet.');
		}
		out.push('', '## Changes of the plan', '', ...(this.changes.length ? this.changes.map(c => `- ${c}`) : ['None so far.']));
		out.push('', '## What else happened', '', ...(this.events.length ? this.events.map(e => `- ${e}`) : ['Nothing so far.']), '');
		for (const i of items) {
			out.push(`## Item ${i.n}: ${plain(i.first, 200)}`, '');
			if (i.title !== i.first) {
				out.push(`Title now: ${plain(i.title, 200)}`, '');
			}
			out.push(`State: ${this.stateOf(i)}${i.evidence ? `. The agent's evidence: ${plain(i.evidence, 400)}` : ''}`, '');
			if (i.notes.length) {
				out.push(...i.notes.map(n => `- ${n}`), '');
			}
			if (!i.steps.length) {
				out.push('No steps yet.', '');
			}
			i.steps.forEach(s => this.renderStep(out, s, now));
		}
		if (this.other.length) {
			out.push('## Steps that belong to no item', '');
			this.other.forEach(s => this.renderStep(out, s, now));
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
		const card = s.card !== undefined && s.card !== s.n ? ` (${s.round && s.round > 1 ? `round ${s.round}, ` : ''}step ${s.card} on the card)` : '';
		out.push(`**Step ${s.n}**${card} · ${clock(s.at)} · ${s.status === 'running' ? `running for ${runLogDuration(Math.max(0, now - Date.parse(s.at)))}` : runLogDuration(s.ms ?? 0)} · ${code(s.tool, 80)} · ${s.status}`);
		if (s.said) {
			out.push(`- Said before: ${plain(s.said, 300)}`);
		}
		out.push(`- Why: ${s.why ? plain(s.why, 400) : 'not given'}`);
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
