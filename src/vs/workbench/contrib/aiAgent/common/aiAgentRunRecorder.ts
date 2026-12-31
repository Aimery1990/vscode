/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { AgentLoopEvent, IAgentToolCall } from './agentLoop.js';
import { IAiAgentTraceEntry } from './aiAgentConfig.js';
import { IRunLogLine } from './aiAgentRunLog.js';
import { IIntentStepEntry, IIntentTimeline } from './intentPlan.js';
import { notRunHead, notRunReason } from './notRun.js';
import { jobEventLine } from './orchestration/jobLog.js';
import { JobEvent, JobRole } from './orchestration/jobModel.js';

/*
 * CI-254: turns what happens in a run into the lines of its log (common/aiAgentRunLog.ts). Pure and cheap: it only
 * collects; the writer (browser/aiAgentRunLogWriter.ts) masks, cuts and writes. Step numbers count the calls of this
 * round from 1; the writer adds the steps of the earlier rounds of the same log.
 *
 * AI-07: in a job several workers record at the same time. Steps, turns and tokens are counted over all of them; what
 * belongs to one conversation is kept per worker, and each line says where it belongs (IRunLogPlace).
 */

/** A tool call of a line: the writer decides whether it may be shown (protected locations) and adds `call` / `result`. */
export interface IRunLogCall {
	readonly tool: string;
	/** Arguments that were not valid JSON are the text the model sent. */
	readonly args: Readonly<Record<string, unknown>> | string;
	readonly result?: string;
	/** It was not run (nothing of a file can be in its result). */
	readonly notRun?: boolean;
	/** The user was asked about a protected location for it: never shown. */
	readonly protected?: boolean;
	/** The user has allowed protected locations, so its result may show one (set by the writer). */
	granted?: boolean;
	/** CI-264: whether it touches something protected, when the run has checked that already. */
	readonly judged?: boolean;
}

export interface IRunLogRaw {
	readonly line: IRunLogLine;
	readonly call?: IRunLogCall;
}

/** The fields of a line that hold step numbers (counted in this round). */
export const RUN_LOG_STEP_FIELDS = ['step', 'about', 'after_step', 'of_step', 'during_step'] as const;

export interface IRunLogStart {
	readonly card: string;
	readonly ticket?: string;
	readonly goal: string;
	readonly rules?: string;
	readonly model: string;
	readonly provider: string;
	readonly settings?: string;
	readonly limits: { readonly steps?: number; readonly seconds?: number; readonly tokens?: number };
	readonly round: number;
	/** UI-211: Continue: what was saved of the rounds before this one. */
	readonly earlier?: { readonly rounds: number; readonly steps: number; readonly durationMs: number; readonly savedAt: string; readonly text: string };
}

export interface IRunLogEnd {
	readonly reason: string;
	readonly reasonText: string;
	/** UI-216: it ended by itself with work left (runShortfall). */
	readonly openWork?: string;
	/** CI-320: the problems it found besides its task, one line each. */
	readonly issues?: readonly string[];
	readonly error?: string;
	readonly answer?: string;
	readonly steps: number;
	readonly toolCalls: number;
	readonly durationMs: number;
	readonly input: number;
	readonly output: number;
	readonly cached?: number;
	readonly notices: readonly string[];
}

/** AI-07: the worker of a job, and the place of its work in it (the fields are those of IJobPlace, browser/orchestration/jobHost.ts). */
export interface IRunLogPlace {
	readonly role: JobRole;
	readonly task?: string;
	/** The id of the step ("T1/S2"). */
	readonly step?: string;
	readonly attempt?: number;
	/** The number of the call in the whole job. */
	readonly no?: number;
	/** What the call is made on, when it begins. */
	readonly target?: string;
}

/** What belongs to one conversation: a run has one, a job one per worker. */
interface ITalk {
	turn: number;
	turnAt: number;
	modelMs?: number;
	/** The step whose result came last (the steps of a sub-task follow it). */
	lastResult: number;
}

/** So many names of what a call of a job changed: hundreds of them would leave no room for the call itself. */
const JOB_CHANGED_MAX = 40;

interface IOpenStep {
	readonly n: number;
	readonly at: number;
	readonly base: Record<string, unknown>;
	readonly entry?: IIntentStepEntry;
	protected?: boolean;
	waitedMs?: number;
}

/** The names of the reviews of an answer in the steps (`sub.tool` of a trace entry). */
const REVIEWS: Readonly<Record<string, string>> = { completion_check: 'completion check', reference_check: 'reference check', answer_check: 'answer check', delivery_check: 'delivery check' };

export class AiAgentRunRecorder {
	private n = 0;
	private readonly talks = new Map<string, ITalk>();
	/** The model turns of all workers of a job, and its lines. */
	private jobTurns = 0;
	private jobLines = 0;
	/** What the calls of a job are made on, by their number. */
	private readonly targets = new Map<number, string>();
	private model: string | undefined;
	private total: { input: number; output: number; cached?: number } | undefined;
	private readonly open = new Map<string, IOpenStep>();
	/** Steps whose verdict has not come yet. */
	private readonly unjudged = new Map<IIntentStepEntry, number>();
	private entries = 0;
	private items: Map<number, { title: string; state: string }> | undefined;
	private order: readonly number[] = [];
	private traced = 0;
	/** By the number of the call that waits (0: a run without a job). */
	private readonly waits = new Map<number, { readonly at: number; readonly asks: string; readonly step?: number; readonly tool: string }>();
	private readonly full = new Map<string, string>();
	private readonly skip = new Set<string>();

	constructor(private readonly write: (raw: IRunLogRaw) => void, private readonly now: () => number = Date.now) { }

	private add(t: string, fields: Record<string, unknown>, call?: IRunLogCall, at = this.now()): void {
		this.write({ line: { t, at: new Date(at).toISOString(), ...fields }, ...(call ? { call } : {}) });
	}

	/** `continued`: the user pressed Continue (the writer goes on in the log of the earlier rounds). */
	start(s: IRunLogStart): void {
		this.model = s.model;
		this.add(s.round > 1 ? 'continue' : 'run_start', {
			round: s.round, card: s.card, ticket: s.ticket, goal: s.goal, rules: s.rules || undefined, model: s.model, provider: s.provider, settings: s.settings, limits: { steps: s.limits.steps ?? 'no limit', seconds: s.limits.seconds ?? 'no limit', tokens: s.limits.tokens ?? 'no limit' },
			...(s.earlier ? { earlier: { rounds: s.earlier.rounds, steps: s.earlier.steps, duration_ms: s.earlier.durationMs, saved_at: s.earlier.savedAt } } : {})
		});
		if (s.earlier?.text) {
			// (the writer leaves it out when the log has these rounds)
			this.add('earlier_rounds', { text: s.earlier.text });
		}
	}

	/** AI-98: something about the run that is no step of it, for whoever reads the log. `place` (AI-109): a role that works beside another one has no steps of its own on the card. */
	note(text: string, place?: IRunLogPlace): void {
		this.add('notice', { after_step: this.n, ...this.at(place), text });
	}

	private talk(place: IRunLogPlace | undefined): ITalk {
		const key = place ? `${place.role} ${place.task ?? ''}` : '';
		let t = this.talks.get(key);
		if (!t) {
			t = { turn: 0, turnAt: 0, lastResult: 0 };
			this.talks.set(key, t);
		}
		return t;
	}

	/** Where a line belongs in the job. */
	private at(place: IRunLogPlace | undefined): Record<string, unknown> {
		return place ? { no: place.no, task: place.task, on: place.step, n: place.attempt, role: place.role === 'executor' ? undefined : place.role } : {};
	}

	/** AI-07: something happened in the job. `start` comes before its first event, the `action` event of a call before `event`. */
	job(ev: JobEvent): void {
		if (ev.e === 'action') {
			// (no line of its own: the `step` line of the call says the rest)
			this.targets.set(ev.no, ev.target);
			return;
		}
		const line = jobEventLine(ev);
		if (line) {
			this.write({ line: { ...line, nr: ++this.jobLines } });
		}
	}

	/** An event of the loop, before the caller changes anything for it. `place`: the worker of a job it comes from. */
	event(e: AgentLoopEvent, sentArgs?: Record<string, unknown>, place?: IRunLogPlace): void {
		const talk = this.talk(place);
		switch (e.kind) {
			case 'step_start':
				talk.turn = place ? ++this.jobTurns : e.step;
				talk.turnAt = this.now();
				talk.modelMs = undefined;
				break;
			case 'usage':
				// (each conversation of a job counts its own total)
				this.total = place && this.total ? { input: this.total.input + e.usage.input, output: this.total.output + e.usage.output, cached: (this.total.cached ?? 0) + (e.usage.cached ?? 0) } : e.total;
				break;
			case 'intent':
				this.intent(e.timeline);
				break;
			case 'tool_call':
				this.call(place ? talk.turn : e.step, e.call, place);
				break;
			case 'tool_result':
				this.result(e, sentArgs, place);
				break;
			case 'notice':
				if (e.repeats) {
					// AI-37: where it went round, for whoever wants to know later why it was ended (the notice itself comes with the steps)
					this.add('reply_ended', { turn: talk.turn, after_step: this.n, ...this.at(place), model: this.model, part: e.repeats.part, chars: e.repeats.chars, ...(talk.turnAt ? { duration_ms: this.now() - talk.turnAt } : {}), repeats: e.repeats.says });
				}
				break;
			case 'sent_back':
				this.add('sent_back', { turn: place ? talk.turn : e.step, after_step: this.n, ...this.at(place), tool: e.call.name, text: e.text }, { tool: e.call.name, args: e.call.args, notRun: true });
				break;
		}
	}

	private call(turn: number, call: IAgentToolCall, place: IRunLogPlace | undefined): void {
		const at = this.now();
		const talk = this.talk(place);
		const first = talk.modelMs === undefined;
		if (first) {
			talk.modelMs = talk.turnAt ? at - talk.turnAt : 0;
		}
		// the entry of the plan's timeline that was made for this call just now (a job has no such timeline)
		const entry = place ? undefined : [...this.unjudged].reverse().find(([e, n]) => n === 0 && e.tool === call.name)?.[0];
		const n = ++this.n;
		if (entry) {
			this.unjudged.set(entry, n);
		}
		const where = { ...this.at(place), ...(place ? { target: place.target ?? this.targets.get(place.no ?? 0) } : {}) };
		const base: Record<string, unknown> = {
			step: n, turn, ...where, ...(entry ? { card_step: entry.no, item: entry.item, item_title: this.items?.get(entry.item)?.title } : {}), tool: call.name, why: entry?.why ?? call.why, expected: entry?.expect,
			...(entry?.auto?.length ? { not_given_by_agent: entry.auto } : {}), model: this.model, ...(first ? { model_ms: talk.modelMs } : {})
		};
		this.open.set(call.id, { n, at, base, ...(entry ? { entry } : {}) });
		this.add('step_started', { step: n, turn, ...where, card_step: base.card_step, item: base.item, item_title: base.item_title, tool: call.name, why: base.why, expected: base.expected }, { tool: call.name, args: call.argsProblem ? call.argsProblem.raw : call.args, notRun: true }, at);
	}

	private result(e: Extract<AgentLoopEvent, { kind: 'tool_result' }>, sentArgs: Record<string, unknown> | undefined, place: IRunLogPlace | undefined): void {
		const s = this.open.get(e.call.id);
		this.open.delete(e.call.id);
		this.talk(place).lastResult = s?.n ?? this.n;
		const target = place && this.targets.get(place.no ?? 0);
		this.targets.delete(place?.no ?? 0);
		const o = e.outcome;
		const cut = place && o.made && o.made.length > JOB_CHANGED_MAX ? { kept: JOB_CHANGED_MAX, of: o.made.length } : undefined;
		const notRun = !!o.blocked || !!o.notRun || !!e.call.argsProblem;
		const status = o.blocked || o.notRun ? 'blocked' : o.isError || o.commandFailed ? 'failed' : 'ok';
		this.add('step', {
			...(s?.base ?? { step: ++this.n, turn: place ? this.talk(place).turn : e.step, ...this.at(place), tool: e.call.name }), ...(target !== undefined ? { target } : {}),
			started_at: new Date(s?.at ?? this.now() - e.durationMs).toISOString(), duration_ms: e.durationMs, ...(s?.waitedMs ? { waited_for_permission_ms: s.waitedMs } : {}),
			status, ...(o.notRun ? { not_run: [notRunHead(o.notRun), notRunReason(o.notRun)].filter(Boolean).join(': ') } : {}),
			...(o.made?.length ? { changed: cut ? o.made.slice(0, cut.kept) : o.made } : {}), ...(cut ? { changed_cut: cut } : {}), ...(o.passed ? { passed: true } : {}),
			...(this.total ? { tokens_so_far: { input: this.total.input, output: this.total.output, ...(this.total.cached ? { cached: this.total.cached } : {}) } } : {})
		}, {
			tool: e.call.name, args: e.call.argsProblem ? e.call.argsProblem.raw : sentArgs ?? e.call.args,
			result: e.call.argsProblem ? `The arguments were not valid JSON, so the tool was not run. ${e.call.argsProblem.parserError}` : o.blocked ?? o.text,
			...(notRun ? { notRun: true } : {}), ...(s?.protected ? { protected: true } : {}), ...(o.protected !== undefined ? { judged: o.protected } : {})
		});
	}

	// ----- the plan -----

	private intent(t: IIntentTimeline): void {
		if (!t.items.length) {
			return;
		}
		if (!this.items) {
			this.add('plan', { after_step: this.n, items: t.items.map(i => ({ n: i.n, title: i.title, state: i.state, done_when: i.doneWhen, ...(i.evidence ? { evidence: i.evidence } : {}) })), order: [...t.order], order_why: t.orderWhy, note: t.planNote });
			this.items = new Map();
			t.items.forEach(i => this.items!.set(i.n, { title: i.title, state: i.state }));
			this.order = [...t.order];
			// the steps of an earlier round are in the log already
			const mine = t.entries.findIndex(e => e.k === 'step' && e.state === 'running');
			this.entries = t.entries.some(e => e.k === 'step' && e.state !== 'running') ? (mine >= 0 ? mine : t.entries.length) : 0;
		}
		const change = (item: number | undefined, kind: string, fields: Record<string, unknown> = {}) => this.add('plan_change', { after_step: this.n, item, ...(item !== undefined ? { title: this.items!.get(item)?.title ?? t.items.find(i => i.n === item)?.title } : {}), change: kind, ...fields });
		// what the agent decided, then what it did to the plan
		for (; this.entries < t.entries.length; this.entries++) {
			const e = t.entries[this.entries];
			if (e.k === 'step') {
				this.unjudged.set(e, 0);
			} else if (e.k === 'done') {
				change(e.item, 'done', { evidence: e.evidence, covered_by_item: e.coveredBy });
			} else {
				const by = e.byModel ? { by: 'the agent' } : {};
				const kind = e.split ? 'split' : e.remind ? 'reminded' : e.aside ? 'set_aside' : e.capped ? 'gave_up' : e.back ? 'back' : e.note === 'again' || e.note === 'failure' ? 'same_failure' : 'new_approach';
				change(e.item, kind, { ...by, why: e.why || undefined, approach: e.approach || undefined, ...(e.split ? { into: e.split } : {}) });
			}
		}
		for (const i of t.items) {
			const had = this.items.get(i.n);
			if (!had) {
				this.items.set(i.n, { title: i.title, state: 'open' });
				change(i.n, 'added', { done_when: i.doneWhen });
			} else if (had.title !== i.title) {
				const was = had.title;
				had.title = i.title;
				change(i.n, 'renamed', { was });
			}
			const now = this.items.get(i.n)!;
			if (now.state !== i.state) {
				const from = now.state;
				now.state = i.state;
				change(i.n, 'state', { from, to: i.state, evidence: i.evidence });
			}
		}
		if (t.order.join() !== this.order.join()) {
			const was = this.order;
			this.order = [...t.order];
			change(undefined, 'reordered', { order: [...t.order], was_order: was });
		}
		// verdicts that came: parallel calls of one turn share one
		const judged = new Map<string, { about: number[]; e: IIntentStepEntry }>();
		for (const [e, n] of this.unjudged) {
			if (n > 0 && !e.verdict && e.decision?.auto) {
				this.unjudged.delete(e); // the agent said nothing about it
			} else if (n > 0 && (e.verdict || (e.decision && e.state !== 'running'))) {
				const key = `${e.step}|${e.verdict}|${e.verdictWhy}`;
				const g = judged.get(key) ?? { about: [], e };
				g.about.push(n);
				judged.set(key, g);
				this.unjudged.delete(e);
			}
		}
		for (const { about, e } of judged.values()) {
			this.add('verdict', { about, verdict: e.verdict ?? 'not given', why: e.verdictWhy, progress: e.progress?.level, progress_why: e.progress?.why, decision: e.decision?.kind, decision_why: e.decision?.why, given_in_turn: this.talk(undefined).turn });
		}
	}

	// ----- the rest -----

	/** A text of the steps was cut for the card: the log takes the whole one. */
	cutTo(kept: string, whole: string): void {
		this.full.set(kept, whole);
	}

	/** New entries of the card's steps: thinking, texts, notices, reviews, steps of sub-tasks (the calls themselves come as events). `place`: the worker of a job they come from. */
	sync(trace: readonly IAiAgentTraceEntry[], place?: IRunLogPlace): void {
		const talk = this.talk(place);
		for (; this.traced < trace.length; this.traced++) {
			const x = trace[this.traced];
			const text = this.full.get(x.text ?? '') ?? x.text;
			const args = this.full.get(x.args ?? '') ?? x.args;
			const time = x.durationMs !== undefined ? { duration_ms: x.durationMs } : {};
			const turn = place ? talk.turn : x.step;
			if (x.sub && REVIEWS[x.sub.tool]) {
				this.add('review', { by: REVIEWS[x.sub.tool], after_step: this.n, turn, model: x.sub.model, checked: args, text, ...time });
			} else if (x.sub) {
				let parsed: Record<string, unknown> | string = args ?? '';
				try {
					const o: unknown = JSON.parse(args ?? '');
					parsed = o && typeof o === 'object' ? o as Record<string, unknown> : parsed;
				} catch { /* as it is */ }
				this.add('sub_step', { of_step: talk.lastResult, turn, task: x.sub.tool, sub_step: x.sub.step, model: x.sub.model, tool: x.tool, status: x.isError ? 'failed' : 'ok', ...time }, { tool: x.tool ?? '', args: parsed, result: text });
			} else if (x.kind === 'thinking' || x.kind === 'text') {
				this.add(x.kind, { after_step: this.n, turn, ...this.at(place), text });
			} else if (x.kind === 'notice' && !this.skip.delete(x.text ?? '')) {
				this.add('notice', { after_step: this.n, turn, ...this.at(place), text, ...time });
			}
		}
		this.full.clear();
	}

	/** The open step of a call of a job. */
	private stepOf(place: IRunLogPlace | undefined): IOpenStep | undefined {
		return place?.no === undefined ? undefined : [...this.open.values()].find(s => s.base.no === place.no);
	}

	/** `place`: the call of a job that waits (another worker may run the same tool now). */
	waitStart(r: { readonly kind: string; readonly action: string; readonly needs?: string; readonly tool: string }, place?: IRunLogPlace): void {
		const hidden = r.kind === 'protected' || r.kind === 'wait';
		const step = this.stepOf(place) ?? [...this.open.values()].reverse().find(s => s.base.tool === r.tool) ?? [...this.open.values()].pop();
		if (step && r.kind === 'protected') {
			step.protected = true;
		}
		const asks = hidden ? 'access to a protected location' : r.action;
		this.waits.set(place?.no ?? 0, { at: this.now(), asks, tool: r.tool, ...(step ? { step: step.n } : {}) });
		this.add('permission_wait', { phase: 'start', during_step: step?.n, tool: r.tool, asks });
	}

	/** `note`: the notice the card's steps get for it (it is not logged twice); `opened`: protected items may be in the result now. */
	waitEnd(answer: string, note?: string, opened?: boolean, place?: IRunLogPlace): void {
		const w = this.waits.get(place?.no ?? 0);
		this.waits.delete(place?.no ?? 0);
		if (note) {
			this.skip.add(note);
		}
		if (w) {
			const waited = this.now() - w.at;
			const step = [...this.open.values()].find(s => s.n === w.step);
			if (step) {
				step.protected ||= opened;
				step.waitedMs = (step.waitedMs ?? 0) + waited;
			}
			this.add('permission_wait', { phase: 'end', during_step: w.step, tool: w.tool, asks: w.asks, answer, waited_ms: waited });
		}
	}

	/** The user opened access to protected items and the call ran again: said, never shown. */
	ranAgain(tool: string, args: Readonly<Record<string, unknown>>, result: string, place?: IRunLogPlace): void {
		this.add('sub_step', { of_step: this.stepOf(place)?.n ?? this.n, task: 'run again by the user with access to protected items', tool, status: 'ok' }, { tool, args, result, protected: true });
	}

	end(r: IRunLogEnd, thinking?: string): void {
		if (thinking?.trim()) {
			this.add('thinking', { after_step: this.n, turn: this.jobTurns || this.talk(undefined).turn, text: thinking.trim() });
		}
		this.add('run_end', {
			reason: r.reason, reason_text: r.reasonText, open_work: r.openWork, issues: r.issues, error: r.error, answer: r.answer || undefined, after_step: this.n,
			totals: { model_turns: r.steps, tool_calls: r.toolCalls, duration_ms: r.durationMs, input: r.input, output: r.output, ...(r.cached ? { cached: r.cached } : {}) }, notices: r.notices.length ? r.notices : undefined
		});
	}
}
