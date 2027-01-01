/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CREDENTIAL_MASK } from '../../../customModules/common/credentialVault.js';
import { formatRunDuration } from '../../../workflowsManager/common/ticketRunHistory.js';
import type { IRunLogLine } from '../aiAgentRunLog.js';
import { PROTECTED_NOT_RECORDED } from '../protectedRecord.js';
import { applyJobEvent, AttemptStart, BlockedKind, BlockerKind, CaseHow, CaseKind, CaseResult, currentAttempt, DECISIONS, FAILURE_CAUSES, FINISHED_STEPS, IJob, IJobAction, IJobFile, IJobStep, IJobTask, JOB_ROLES, JobEnd, JobEvent, JobEventKind, JobPhase, JudgedBy, NeedKind, NeedState, newJob, planSteps, ProgressClass, ReportBy, RequirementNow, RequirementState, StepState, TASK_STATES, taskOf, taskOfId, TryingAs } from './jobModel.js';
import { ATTEMPT_LABELS, decisionWords, jobStateWords, jobSummaryLine, needWords, openPoints, planWords, questionLines, requirementWords, stepFields, stepName, taskNow, taskReason, tasksInOrder, uncheckedPoints, useLines, wholeIds, withNames } from './jobText.js';
import { saidWith } from './saidNow.js';
import { inOneLine } from './textParts.js';

/*
 * AI-07: the job in the log of its run (aiAgentRunLog.ts), one line per event:
 *
 *   {"t":"job","at":"...","e":"judge","on":"T1/S2","n":1,"by":"judge","decision":"retry", ...}
 *
 * A tool call of the Executor is no `job` line: it is the `step` line of its call with the number of the call in the job
 * (`no`), the step (`on`) and the attempt (`n`). Reading the lines again gives the same events, so the same job: Continue
 * and every later look at the run use it. A line that is damaged, cut or not there loses only itself.
 */

/** `t` of the lines. */
export const JOB_LINE = 'job';

// ----- the fields of the events -----

type EventOf<K extends JobEventKind> = Extract<JobEvent, { readonly e: K }>;
/**
 * What a field holds. id, ids: made by the program (T1/S2); a list: one of these words; causes: FailureCause[]; blocked:
 * BlockedKind; trying: TryingAs; now: RequirementNow. With "?" it may be missing. (A field of jobModel.ts that is not here, or may be missing there and not here, is
 * a compile error.)
 */
type Needed = 'id' | 'ids' | 'text' | 'texts' | 'number' | 'files' | readonly string[];
type Optional = 'id?' | 'ids?' | 'text?' | 'texts?' | 'number?' | 'flag?' | 'causes?' | 'blocked?' | 'trying?' | 'now?';
type Fields<K extends JobEventKind> = { readonly [F in Exclude<keyof EventOf<K>, 'e' | 'at'>]-?: undefined extends EventOf<K>[F] ? Optional : Needed };

/** All words of a type: a word that is missing is a compile error. */
const wordsOf = <T extends string>(all: Readonly<Record<T, true>>): readonly string[] => Object.keys(all);

const RESULTS = wordsOf<CaseResult>({ pass: true, fail: true, unclear: true, not_run: true });
const BLOCKED = wordsOf<BlockedKind>({ user: true, dependency: true, environment: true, impossible: true });
const TRYING = wordsOf<TryingAs>({ before: true, again: true, waits: true });
const NOW = wordsOf<RequirementNow>({ correcting: true, not_checked: true });

const FIELDS: { readonly [K in Exclude<JobEventKind, 'action'>]: Fields<K> } = {
	start: { id: 'text', round: 'number', request: 'text', model: 'text?', asked: 'text?', flow: 'text?' },
	own_rules: { text: 'text' },
	phase: { phase: wordsOf<JobPhase>({ planning: true, working: true, accepting: true, writing: true, ended: true }) },
	goal: { goal: 'text', constraints: 'texts', commits: 'flag?' },
	question: { id: 'id', question: 'text', assume: 'text?', task: 'id?' },
	reply: { id: 'id', reply: 'text' },
	req: { id: 'id', title: 'text', quote: 'text?', doneWhen: 'texts', stage: 'id?' },
	stage: { id: 'id', title: 'text', needs: 'ids' },
	stage_now: { id: 'id' },
	req_now: { working: 'ids?', worked: 'ids?', checking: 'ids?', part: 'flag?' },
	part: { id: 'id', title: 'text', working: 'ids?', unsaid: 'flag?' },
	req_state: { id: 'id', state: wordsOf<RequirementState>({ open: true, met: true, partly: true, not_met: true, dropped: true }), now: 'now?', why: 'text?', missing: 'text?' },
	task: { id: 'id', parent: 'id?', title: 'text', why: 'text?', serves: 'ids', output: wordsOf<IJobTask['output']>({ change: true, answer: true }), doneWhen: 'texts', gives: 'texts?', changes: 'texts?', size: wordsOf<IJobTask['size']>({ small: true, large: true }), by: wordsOf<IJobTask['by']>({ plan: true, split: true, acceptance: true, repair: true }), repairs: 'id?', broke: 'ids?', proofs: 'texts?' },
	task_state: { task: 'id', state: TASK_STATES, why: 'text?' },
	split: { task: 'id', join: 'text?' },
	need: { task: 'id', on: 'id', kind: wordsOf<NeedKind>({ data: true, logical: true, completion: true, condition: true }), what: 'text?', when: 'text?', state: wordsOf<NeedState>({ open: true, met: true, not_met: true }), why: 'text?' },
	blocker: { task: 'id', kind: wordsOf<BlockerKind>({ user: true, dependency: true, environment: true, aside: true }), what: 'text', question: 'id?' },
	unblocked: { task: 'id', why: 'text?' },
	start_now: { task: 'id' },
	plan: { task: 'id', v: 'number', by: wordsOf<EventOf<'plan'>['by']>({ planner: true, program: true }), why: 'text?', differs: 'text?', basis: 'text?', keeps: 'ids?' },
	step: { id: 'id', title: 'text', why: 'text?', expected: 'texts', calledLike: 'texts?', files: 'texts?', gives: 'texts?', revised: 'text?' },
	step_state: { id: 'id', state: wordsOf<StepState>({ waiting: true, running: true, checking: true, accepted: true, unproven: true, failed: true, replaced: true }), why: 'text?' },
	case: { id: 'id', covers: 'text', what: 'text', how: wordsOf<CaseHow>({ command: true, file: true, look: true, answer: true, auto: true }), kind: wordsOf<CaseKind>({ new: true, still: true }), command: 'text?', file: 'text?', contains: 'text?', by: wordsOf<EventOf<'case'>['by']>({ verifier: true, criteria: true, program: true }), late: 'flag?', replaces: 'id?', inFiles: 'flag?' },
	case_before: { id: 'id', got: RESULTS, why: 'text?' },
	case_out: { id: 'id', why: 'text', quote: 'text?' },
	attempt: { on: 'id', n: 'number', start: wordsOf<AttemptStart>({ first: true, retry: true, more: true, recheck: true, resume: true }) },
	known: { on: 'id', found: 'texts', ruledOut: 'texts', open: 'texts' },
	report: { on: 'id', n: 'number', by: wordsOf<ReportBy>({ text: true, tool: true, stall: true, checkpoint: true, blocked: true }), kind: 'blocked?', text: 'text', selfTest: 'texts?', problems: 'texts?' },
	before: { on: 'id', n: 'number', ref: 'text' },
	not_back: { on: 'id', n: 'number', paths: 'texts' },
	changed: { on: 'id', n: 'number', files: 'files' },
	checking: { on: 'id', n: 'number' },
	look_try: { on: 'id', n: 'number', no: 'number', command: 'text', cases: 'ids', ms: 'number?', notRun: 'text?' },
	trying: { on: 'id', n: 'number', id: 'id?', as: 'trying?', for: 'ids?', also: 'ids?' },
	got: { on: 'id', n: 'number', id: 'id', got: RESULTS, why: 'text?', evidence: 'text?', ms: 'number?', worked: 'flag?' },
	judge: { on: 'id', n: 'number', by: wordsOf<JudgedBy>({ rule: true, judge: true, program: true }), progress: wordsOf<ProgressClass>({ progress: true, partial: true, none: true, stagnation: true, regression: true, blocked: true }), decision: DECISIONS, why: 'text', causes: 'causes?', evidence: 'texts?', next: 'text?', keep: 'flag?', corrected: 'text?' },
	artifact: { task: 'id', name: 'text', from: 'id', text: 'text?' },
	result: { task: 'id', text: 'text', files: 'files' },
	asks: { role: JOB_ROLES, what: 'text', task: 'id?', on: 'id?' },
	use: { role: JOB_ROLES, what: 'text', task: 'id?', on: 'id?', model: 'text?', calls: 'number', input: 'number', output: 'number', cached: 'number?', ms: 'number', error: 'text?', said: 'text?' },
	reading: { of: 'text', points: 'number', wrong: 'texts', why: 'texts' },
	note: { text: 'text', progress: 'flag?', told: 'text?', on: 'id?', n: 'number?' },
	end: { state: wordsOf<JobEnd>({ done: true, not_done: true, stopped: true, error: true }), why: 'text?' }
};

/** `phase` and `change` mean something else in the other lines of the log. */
const LINE_NAME: Readonly<Record<string, string>> = { phase: 'job_phase' };
const nameInLine = (field: string) => LINE_NAME[field] ?? field;

function fieldsOf(e: unknown): Readonly<Record<string, Needed | Optional>> | undefined {
	return typeof e === 'string' && Object.hasOwn(FIELDS, e) ? FIELDS[e as Exclude<JobEventKind, 'action'>] : undefined;
}

// ----- writing -----

/** The line of an event, nothing shortened (runLogLineText does that, after the masks); undefined: it is no line of its own (`action`). */
export function jobEventLine(ev: JobEvent): IRunLogLine | undefined {
	if (ev.e === 'action') {
		return undefined;
	}
	const { at, e, ...fields } = ev;
	return {
		t: JOB_LINE, at, e,
		...Object.fromEntries(Object.entries(fields).map(([k, v]) => [nameInLine(k), k === 'files' && (ev.e === 'changed' || ev.e === 'result') ? ev.files.map(f => ({ path: f.path, how_changed: f.change, ...(f.unsure ? { author: NOT_KNOWN } : {}) })) : v]))
	};
}

/** AI-43: the author of a changed file (IJobFile.unsure). */
const NOT_KNOWN = 'not known';

/** An id the program made: T1, T2.1/S3, T1/S1/C2, R4, Q1. */
const OWN_ID = /^[A-Z]\d+(?:\.\d+)*(?:\/[A-Z]\d+)*$/;

/**
 * The words of a line that only the program makes: ids, states, numbers. The masks of the log must not take "T1/S2" for a
 * path in a protected folder: without them no line belongs to anything.
 */
export function ownJobWords(line: IRunLogLine): Record<string, unknown> {
	const own: Record<string, unknown> = {};
	const keep = (key: string, ok: (v: unknown) => boolean) => {
		if (ok(line[key])) {
			own[key] = line[key];
		}
	};
	const isId = (v: unknown) => typeof v === 'string' && OWN_ID.test(v);
	if (line.t !== JOB_LINE) {
		['task', 'on'].forEach(k => keep(k, isId));
		keep('role', v => JOB_ROLES.some(r => r === v));
		return own;
	}
	const fields = fieldsOf(line.e);
	if (fields) {
		own.e = line.e;
	}
	for (const [name, field] of Object.entries(fields ?? {})) {
		const kind = typeof field === 'string' ? field.replace('?', '') : field;
		keep(nameInLine(name), v => typeof kind !== 'string' ? kind.some(w => w === v)
			: kind === 'id' ? isId(v) : kind === 'blocked' ? BLOCKED.some(w => w === v) : kind === 'trying' ? TRYING.some(w => w === v) : kind === 'now' ? NOW.some(w => w === v)
				: (kind === 'ids' || kind === 'causes') && Array.isArray(v) && v.every(x => isId(x) || FAILURE_CAUSES.some(c => c === x)));
	}
	return own;
}

// ----- reading -----

const str = (v: unknown) => typeof v === 'string' ? v : undefined;
const num = (v: unknown) => typeof v === 'number' && isFinite(v) ? v : undefined;
const FILE_CHANGES: readonly unknown[] = ['created', 'changed', 'deleted'];

function isFile(v: unknown): v is { readonly path: string; readonly how_changed: IJobFile['change']; readonly author?: unknown } {
	const f = v as { readonly path?: unknown; readonly how_changed?: unknown } | undefined;
	return typeof f?.path === 'string' && FILE_CHANGES.includes(f.how_changed);
}

/** The value of a field as the event has it; undefined: it is not there, or it is something else. */
function valueOf(v: unknown, field: Needed | Optional): unknown {
	if (typeof field !== 'string') {
		return field.some(w => w === v) ? v : undefined;
	}
	switch (field) {
		case 'id': case 'id?': case 'text': case 'text?': return str(v);
		case 'number': case 'number?': return num(v);
		case 'flag?': return typeof v === 'boolean' ? v : undefined;
		case 'ids': case 'ids?': case 'texts': case 'texts?': return Array.isArray(v) ? v.filter(x => typeof x === 'string') : undefined;
		case 'causes?': return Array.isArray(v) ? v.filter(x => FAILURE_CAUSES.includes(x)) : undefined;
		case 'blocked?': return BLOCKED.some(w => w === v) ? v : undefined;
		case 'trying?': return TRYING.some(w => w === v) ? v : undefined;
		case 'now?': return NOW.some(w => w === v) ? v : undefined;
		case 'files': return Array.isArray(v) ? v.filter(isFile).map((f): IJobFile => ({ path: f.path, change: f.how_changed, ...(f.author === NOT_KNOWN ? { unsure: true } : {}) })) : undefined;
	}
}

/** What makes a test case run: half of a command must never run, and half of a text is not what has to be in a file. */
const RUNS = ['command', 'file', 'contains'] as const;
const isMasked = (v: unknown) => typeof v === 'string' && (v.includes(CREDENTIAL_MASK) || v.includes(PROTECTED_NOT_RECORDED));

function eventOf(l: IRunLogLine): JobEvent | undefined {
	const fields = fieldsOf(l.e);
	if (!fields) {
		return undefined;
	}
	const ev: Record<string, unknown> = { e: l.e, at: l.at };
	for (const [name, field] of Object.entries(fields)) {
		const v = valueOf(l[nameInLine(name)], field);
		if (v !== undefined) {
			ev[name] = v;
		} else if (typeof field !== 'string' || !field.endsWith('?')) {
			return undefined;
		}
	}
	if (l.e === 'case' && RUNS.some(k => l[`${k}_cut`] !== undefined || isMasked(l[k]))) {
		RUNS.forEach(k => delete ev[k]);
		ev.how = 'look';
	}
	if (Array.isArray(ev.proofs) && (l.doneWhen_cut !== undefined || l.proofs_cut !== undefined || ev.proofs.some(isMasked))) {
		// (each command belongs to the line at its place)
		delete ev.proofs;
	}
	if (l.e === 'step' && l.calledLike_cut !== undefined) {
		// ("make it exactly so" is no word for half a line)
		delete ev.calledLike;
	}
	return ev as unknown as JobEvent;
}

const ACTION_STATES: readonly unknown[] = ['ok', 'failed', 'blocked'];
/** A round of the run is over, or a new one begins: nothing of before is still running. */
const ROUND_LINES: readonly string[] = ['run_start', 'continue', 'interrupted', 'run_end'];

/** Reads the lines one after the other, over all files of the run: the events of the newest job in them, and that job. */
export class JobLogReader {
	private list: JobEvent[] = [];
	private last: IJob | undefined;
	private id: string | undefined;
	/** After a write that failed half way, the same lines are written again: each has its time and number. */
	private readonly seen = new Set<string>();
	private readonly running = new Map<number, EventOf<'action'>>();
	/** UI-244: what the AI said and thought before its call of this number. */
	private before: { readonly no: number; text?: string; thinking?: string } | undefined;

	get events(): readonly JobEvent[] {
		return this.list;
	}

	/** Undefined: no line of a job yet. */
	get job(): IJob | undefined {
		return this.last;
	}

	/** Returns the events of this line (most lines have one or none). */
	add(l: IRunLogLine): readonly JobEvent[] {
		if (l.t === 'text' || l.t === 'thinking') {
			const no = num(l.no);
			if (no !== undefined) {
				this.before = { ...(this.before?.no === no ? this.before : { no }), [l.t]: str(l.text) };
			}
			return [];
		}
		const events = l.t === JOB_LINE ? this.jobLine(l) : l.t === 'step_started' || l.t === 'step' ? this.call(l) : ROUND_LINES.includes(l.t) ? this.notFinished(l.at) : [];
		for (const ev of events) {
			if (ev.e === 'start') {
				const id = isMasked(ev.id) ? undefined : ev.id;
				// (the first line of a job may be lost: its next round goes on with what is there)
				if (ev.round <= 1 || (this.id !== undefined && id !== undefined && this.id !== id)) {
					this.list = [];
					this.last = undefined;
				}
				this.id = id;
			}
			this.last ??= newJob(this.id ?? '', ev.at, ev.e === 'start' ? ev.request : '');
			this.list.push(ev);
			applyJobEvent(this.last, ev);
		}
		return events;
	}

	private jobLine(l: IRunLogLine): readonly JobEvent[] {
		const nr = num(l.nr);
		if (nr !== undefined) {
			const key = `${l.at} ${nr}`;
			if (this.seen.has(key)) {
				return [];
			}
			this.seen.add(key);
		}
		const ev = eventOf(l);
		return ev ? [ev] : [];
	}

	/** The tool call of a worker, also while it plans its task (the calls of the other roles are no actions). */
	private call(l: IRunLogLine): readonly JobEvent[] {
		const planning = l.role === 'planner';
		const on = str(planning ? l.task : l.on);
		const n = planning ? 0 : num(l.n);
		const no = num(l.no);
		if (on === undefined || n === undefined || no === undefined || (!planning && l.role !== undefined && l.role !== 'executor')) {
			return [];
		}
		const had = this.running.get(no);
		const state = l.t === 'step_started' ? 'running' : ACTION_STATES.includes(l.status) ? l.status as IJobAction['state'] : 'ok';
		const why = str(l.why) ?? had?.why;
		const said = had?.said ?? (this.before?.no === no ? saidWith(this.before.text, this.before.thinking) : undefined);
		const ms = num(l.duration_ms);
		const ev: EventOf<'action'> = {
			e: 'action', at: l.at, on, n, no, tool: str(l.tool) ?? had?.tool ?? '', target: str(l.target) ?? had?.target ?? '', ...(why !== undefined ? { why } : {}), ...(said ? { said } : {}), state,
			...(ms !== undefined ? { ms } : {}), ...(str(l.not_run) ? { notRun: str(l.not_run)!.split(': ')[0] } : {}), ...(Array.isArray(l.changed) ? { changed: l.changed.filter((x): x is string => typeof x === 'string') } : {})
		};
		if (state === 'running') {
			this.running.set(no, ev);
		} else {
			this.running.delete(no);
		}
		return [ev];
	}

	private notFinished(at: string): readonly JobEvent[] {
		const events = [...this.running.values()].map((ev): JobEvent => ({ ...ev, at, state: 'failed' }));
		this.running.clear();
		return events;
	}
}

/** The events of the newest job in the lines of a run (all files of it, the oldest first). */
export function jobEventsOf(lines: readonly IRunLogLine[]): JobEvent[] {
	const reader = new JobLogReader();
	lines.forEach(l => reader.add(l));
	return [...reader.events];
}

// ----- the readable log -----

const oneLine = (text: string, max: number) => {
	const t = text.replace(/\s+/g, ' ').trim();
	return t.length > max ? `${t.slice(0, max - 3)}...` : t;
};
/** Text that Markdown cannot act on. */
const md = (text: string, max = 400) => oneLine(text, max).replace(/[<>*_[\]#`|\\]/g, c => `\\${c}`);

/** "1-4, 9": the numbers of the calls, which are listed below with everything. */
function callRanges(actions: readonly IJobAction[]): string {
	const ranges: [number, number][] = [];
	for (const { no } of [...actions].sort((a, b) => a.no - b.no)) {
		const last = ranges[ranges.length - 1];
		if (last && no === last[1] + 1) {
			last[1] = no;
		} else {
			ranges.push([no, no]);
		}
	}
	return ranges.map(([a, b]) => a === b ? `${a}` : `${a}-${b}`).join(', ');
}

function stepLines(job: IJob, s: IJobStep): string[] {
	const say = (text: string, max?: number) => md(withNames(job, text, false), max);
	const a = currentAttempt(s);
	const earlier = s.attempts.slice(0, -1).map(x => `${ATTEMPT_LABELS[x.start]}${x.judgment ? `, then "${decisionWords(x.judgment).label}": ${oneLine(wholeIds(taskOf(job, taskOfId(s.id)), s.id, x.judgment.why), 200)}` : ', it was interrupted'}`);
	return [
		`**${[stepName(job, s.id), md(s.title, 200)].filter(Boolean).join(': ')}**${a && s.attempts.length > 1 ? ` (attempt ${a.n})` : ''}`, '',
		...stepFields(job, s).flatMap(f => {
			// (each call has its own entry below)
			const calls = f.label === 'Action' && a?.actions.length ? ` (call ${oneLine(callRanges(a.actions), 200)} below)` : '';
			return [`- ${f.label}: ${say(f.text ?? f.none ?? '', 600)}${calls}`.trimEnd(), ...(f.label === 'Action' ? [] : f.lines ?? []).map(l => `  - ${say(l)}`)];
		}),
		...(earlier.length ? [`- Earlier attempts: ${inOneLine(earlier.map((x, i) => `${i + 1}. ${say(x)}`))}`] : []),
		''
	];
}

function taskLines(job: IJob, t: IJobTask): string[] {
	const say = (text: string) => md(withNames(job, text, false));
	const state = taskNow(job, t);
	const given = t.plans.filter(p => p.replaced);
	const steps = planSteps(t);
	const old = t.steps.filter(s => !steps.includes(s));
	return [
		`### ${t.id} ${md(t.title, 200)}: ${state.label}`, '',
		...taskReason(state).map(x => `- ${say(x)}`),
		...(t.why ? [`- Why: ${say(t.why)}`] : []),
		...(t.doneWhen.length ? [`- Done when: ${inOneLine(t.doneWhen.map(l => say(l)))}`] : []),
		...given.map(p => {
			const next = t.plans.find(q => q.v === p.v + 1);
			const { why, differs } = next ? planWords(t, next) : { why: '', differs: '' };
			return `- Plan ${p.v} was given up${why ? `: ${say(why).replace(/[.\s]+$/, '')}` : ''}${differs ? `. What is different now: ${say(differs)}` : ''}`;
		}),
		'', ...steps.flatMap(s => stepLines(job, s)),
		...(old.length ? ['Steps of the plans that were given up:', '', ...old.flatMap(s => stepLines(job, s))] : [])
	];
}

/** The "Tasks" part of the readable log: what was asked for, the tasks with their state, the steps with their eight fields. */
export function jobMarkdown(job: IJob): string[] {
	const say = (text: string, max?: number) => md(withNames(job, text, false), max);
	const state = jobStateWords(job);
	const summary = jobSummaryLine(job);
	const cell = (parts: readonly string[]) => inOneLine(parts.map(p => say(p, 300))) || '-';
	const points = (label: string, lines: readonly string[]) => lines.length ? [`- ${label}:`, ...lines.map(l => `  - ${say(l)}`)] : [];
	return [
		'## Tasks', '',
		`- Goal: ${say(job.goal || job.request, 500)}`,
		`- State: ${[...(summary.startsWith(state.label) ? [] : [state.label]), ...(state.why ? [say(state.why).replace(/[.\s]+$/, '')] : []), summary].join('. ')}`,
		...points('Rules for all the work', job.constraints),
		...points('Questions', questionLines(job)),
		...(job.end ? points('Not finished', openPoints(job)) : []),
		...points('Not checked', uncheckedPoints(job)),
		...points('Model use', useLines(job)),
		'',
		...(job.requirements.length ? [
			'| What you asked for | State | Your words | Done when |', '|---|---|---|---|',
			...job.requirements.map(r => {
				const w = requirementWords(r);
				return `| ${r.id} ${say(r.title, 200)} | ${w.label}${w.why ? ` (${say(w.why).replace(/\.$/, '')})` : ''} | ${r.quote ? md(r.quote, 300) : '-'} | ${cell(r.doneWhen)} |`;
			}), ''
		] : []),
		...(job.tasks.length > 1 ? [
			'| Task | State | Steps | Needs | Time |', '|---|---|---|---|---|',
			...tasksInOrder(job).map(t => {
				const steps = planSteps(t);
				const ms = t.startedAt && t.endedAt ? Date.parse(t.endedAt) - Date.parse(t.startedAt) : undefined;
				return `| ${t.id} ${md(t.title, 200)} | ${taskNow(job, t).label} | ${steps.length ? `${steps.filter(s => FINISHED_STEPS.includes(s.state)).length} of ${steps.length} done` : '-'} | ${cell(t.needs.map(needWords))} | ${ms !== undefined ? formatRunDuration(ms) : '-'} |`;
			}), ''
		] : []),
		...tasksInOrder(job).flatMap(t => taskLines(job, t))
	];
}
