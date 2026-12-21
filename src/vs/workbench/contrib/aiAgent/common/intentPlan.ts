/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * UI-188 (ANYAG-0916): "What matters is seeing how the AI thinks, not which tools it called."
 *
 * 1. Intent: the first model call of an answer (no tools, so it is cheap) lists what the user asks for: 1 to 3 items,
 *    each with a "done when" line, and the order to do them in (the item whose result helps the others first). The
 *    model decides how many items; nothing is decided by keywords. A reply that is not JSON is read as numbered lines.
 * 2. Reason per step at no extra cost: every tool schema gets 4 optional fields (STEP_FIELDS): the plan item, why this
 *    call, the verdict on the previous result (met / partly / not) and an item done with its evidence. They are taken
 *    out before the tool runs; a call without them runs as before.
 * 3. Re-plan: 2 "not" verdicts in a row for one item, or calls that bring nothing new (UI-187), make one tool-free call
 *    that gets the request word for word (the anchor), the item and what was tried. At most MAX_REPLANS_PER_ITEM per
 *    item; after that the item is "could not finish" and the work moves on.
 * 4. The timeline (IIntentTimeline, small and saved with the answer / the card's run) is what the user sees: the items
 *    with their state, the order, and under each item its steps as "why -> verdict" and the changes of approach.
 */

/** The fields every tool call may carry (taken out before the tool runs). */
export const STEP_FIELDS = {
	item: 'plan_item',
	why: 'step_why',
	last: 'last_result',
	done: 'item_done'
} as const;

/** At most this many items in a plan. */
export const MAX_PLAN_ITEMS = 3;
/** "not" verdicts in a row for one item before a re-plan. */
export const NOT_VERDICTS_BEFORE_REPLAN = 2;
/** A reminder to fill the step fields (a call came without them) goes at most once in this many steps. */
export const REMINDER_EVERY_STEPS = 3;
/** At most this many re-plans per item; one more trigger marks the item "could not finish". */
export const MAX_REPLANS_PER_ITEM = 2;

export type IntentItemState = 'open' | 'active' | 'done' | 'answered' | 'failed';
export type StepVerdict = 'met' | 'partly' | 'not';
export type IntentStepState = 'running' | 'ok' | 'failed' | 'blocked';

export interface IIntentPlanItem {
	readonly title: string;
	readonly doneWhen: string;
	/** Why the item is at its place in the order (what it reuses from the earlier ones). */
	readonly whyHere?: string;
}

export interface IIntentPlan {
	readonly items: readonly IIntentPlanItem[];
	/** Item numbers (1-based) in the order to do them. */
	readonly order: readonly number[];
	readonly orderWhy?: string;
}

export interface IIntentItem {
	readonly n: number;
	readonly title: string;
	readonly doneWhen: string;
	readonly whyHere?: string;
	state: IntentItemState;
	/** done: the one-line evidence the model gave; failed: why it could not finish. */
	evidence?: string;
	/** done without steps of its own: the earlier item that covered it. */
	coveredBy?: number;
}

/** One entry of the timeline (time order). */
export type IIntentEntry =
	| { k: 'step'; item: number; tool: string; why?: string; verdict?: StepVerdict; verdictWhy?: string; state: IntentStepState; step: number }
	| { k: 'replan'; item: number; approach: string; why: string; answerNow?: boolean; capped?: boolean; order?: number[] }
	| { k: 'done'; item: number; evidence: string; coveredBy?: number };

/** What the user sees (saved with the answer / the card's run; small). */
export interface IIntentTimeline {
	readonly v: 1;
	/** The labels are in Chinese (the user's language). */
	readonly zh: boolean;
	readonly items: IIntentItem[];
	order: number[];
	readonly orderWhy?: string;
	/** The plan could not be read as asked (the request became one item): why, in plain words. */
	readonly planNote?: string;
	readonly entries: IIntentEntry[];
	/** The run ended (the item states are final). */
	ended?: boolean;
}

/** The step fields of one call (all optional). */
export interface IStepFields {
	readonly item?: number;
	readonly why?: string;
	readonly verdict?: StepVerdict;
	readonly verdictWhy?: string;
	/** item_done: the item and its evidence. */
	readonly done?: { readonly item?: number; readonly evidence: string };
}

// ---------------------------------------------------------------------------------------------------------------------
// Plan call

/** The system prompt of the plan call (one model call, no tools). */
export const PLAN_SYSTEM_PROMPT = `Before any work, read the user's request and list what they ask for. Reply with JSON only, no other text:
{"items":[{"title":"<what is asked, short>","done_when":"<how to tell it is done, one line>","why_here":"<why at this place in the order and what it reuses from the items before it, one line>"}],"order":[<item numbers in the order to do them>],"order_why":"<one line>"}
Rules:
1. 1 to 3 items, numbered in the order the user said them. A simple question or a single task is 1 item; then leave out order, order_why and why_here.
2. Order: put first the item whose result makes the others easier or already covers part of them; it need not be the order the user said them.
3. Write titles and lines in the user's language, in plain words.`;

const cut = (t: string, max: number) => t.length > max ? `${t.slice(0, max)}\n... [cut]` : t;

/** The user message of the plan call: the request (and a short context of the conversation before it). */
export function buildPlanRequest(request: string, context: string | undefined, languageRule: string | undefined): string {
	return [
		...(context?.trim() ? ['=== THE CONVERSATION BEFORE (short) ===', cut(context.trim(), 3000), ''] : []),
		'=== THE REQUEST ===',
		cut(String(request ?? '').trim(), 6000),
		'',
		`List the items now (JSON only).${languageRule ? ` ${languageRule}` : ''}`
	].join('\n');
}

function stripThinking(text: string): string {
	return String(text ?? '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
}

/** The first JSON object in a reply (a fenced block or the text from the first `{` to the last `}`). */
export function jsonObjectIn(text: string): Record<string, unknown> | undefined {
	const t = stripThinking(text);
	const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(t)?.[1];
	for (const candidate of [fenced, t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1)]) {
		if (!candidate || !candidate.trim().startsWith('{')) {
			continue;
		}
		try {
			const v = JSON.parse(candidate.trim());
			if (v && typeof v === 'object' && !Array.isArray(v)) {
				return v as Record<string, unknown>;
			}
		} catch { /* try the next */ }
	}
	return undefined;
}

const str = (v: unknown): string => typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : typeof v === 'number' ? String(v) : '';

/** `order` when it names each item 1..n once, else 1..n. */
function validOrder(order: unknown, n: number): number[] {
	const plain = Array.from({ length: n }, (_, i) => i + 1);
	if (!Array.isArray(order)) {
		return plain;
	}
	const nums = order.map(x => Number(x)).filter(x => Number.isInteger(x) && x >= 1 && x <= n);
	const unique = [...new Set(nums)];
	// a partial order: the named ones first, the rest after in their own order
	return unique.length ? [...unique, ...plain.filter(x => !unique.includes(x))] : plain;
}

// allow-any-unicode-next-line
/** The order named in a text line ("Order: 2 → 1 → 3", "顺序：2 → 1 → 3"); undefined when none. */
function orderInText(text: string): { order: number[]; why?: string } | undefined {
	// allow-any-unicode-next-line
	const m = /(?:^|\n)\s*(?:order|顺序)\s*[:：]\s*([\d\s→>\-,，、]+)(.*)$/im.exec(text);
	if (!m) {
		return undefined;
	}
	const order = (m[1].match(/\d+/g) ?? []).map(Number);
	// allow-any-unicode-next-line
	const why = m[2].replace(/^[\s,，;；]*(?:because|因为)?[\s:：,，]*/i, '').trim();
	return order.length ? { order, ...(why ? { why } : {}) } : undefined;
}

/**
 * The plan of a plan-call reply: its JSON, else numbered lines ("1. title — done when: ..."), else the request as one
 * item (`fallback`: why). Never fails.
 */
export function parseIntentPlan(reply: string, request: string): { plan: IIntentPlan; fallback?: string } {
	const json = jsonObjectIn(reply);
	if (json && Array.isArray(json.items)) {
		const items = (json.items as unknown[]).map(x => {
			if (typeof x === 'string') {
				return { title: str(x), doneWhen: '' };
			}
			const o = (x ?? {}) as Record<string, unknown>;
			const whyHere = str(o.why_here ?? o.whyHere);
			return { title: str(o.title ?? o.item ?? o.name), doneWhen: str(o.done_when ?? o.doneWhen ?? o.done), ...(whyHere ? { whyHere } : {}) };
		}).filter(i => i.title).slice(0, MAX_PLAN_ITEMS);
		if (items.length) {
			const orderWhy = str(json.order_why ?? json.orderWhy);
			return { plan: single({ items, order: validOrder(json.order, items.length), ...(orderWhy ? { orderWhy } : {}) }) };
		}
	}
	// text fallback: numbered or bulleted lines
	const text = stripThinking(reply);
	const items: IIntentPlanItem[] = [];
	for (const line of text.split('\n')) {
		// allow-any-unicode-next-line
		const m = /^\s*(?:\d+\s*[.)]\s+|\d+\s*[、:：]\s*|[-*•]\s+)(.+)$/.exec(line);
		// allow-any-unicode-next-line
		if (!m || /^\s*(?:order|顺序)\s*[:：]/i.test(m[1])) {
			continue;
		}
		// allow-any-unicode-next-line
		const parts = m[1].split(/\s*(?:[—–-]+\s*)?(?:done when|完成标准|完成条件)\s*[:：]?\s*/i);
		// allow-any-unicode-next-line
		const title = parts[0].replace(/[\s—–\-:：]+$/, '').trim();
		if (title) {
			items.push({ title, doneWhen: (parts[1] ?? '').trim() });
		}
		if (items.length >= MAX_PLAN_ITEMS) {
			break;
		}
	}
	if (items.length) {
		const order = orderInText(text);
		return { plan: single({ items, order: validOrder(order?.order, items.length), ...(order?.why ? { orderWhy: order.why } : {}) }), fallback: 'The plan was read from plain text (the model did not reply with JSON).' };
	}
	const firstLine = String(request ?? '').trim().split('\n').find(l => l.trim()) ?? '';
	const title = firstLine.length > 120 ? `${firstLine.slice(0, 117)}...` : firstLine;
	return { plan: { items: [{ title: title || 'The request', doneWhen: '' }], order: [1] }, fallback: 'The model did not list the items, so the request is one item.' };
}

/** A one-item plan keeps no order notes (UI-188 addition: single-item plans skip the order). */
function single(plan: IIntentPlan): IIntentPlan {
	if (plan.items.length !== 1) {
		return plan;
	}
	return { items: [{ title: plan.items[0].title, doneWhen: plan.items[0].doneWhen }], order: [1] };
}

/**
 * The block added to the task the model works on: the plan, the order and how to report each step. Kept short (the
 * same lines each run; the plan status is re-sent with the tool results, see {@link IntentTracker.statusLine}).
 */
export function planBlock(plan: IIntentPlan): string {
	const lines = ['', '', '=== YOUR PLAN (made from the request; keep to it) ==='];
	plan.items.forEach((it, i) => lines.push(`${i + 1}. ${it.title}${it.doneWhen ? ` (done when: ${it.doneWhen})` : ''}`));
	if (plan.items.length > 1) {
		lines.push(`Order: ${plan.order.join(' → ')}${plan.orderWhy ? ` (${plan.orderWhy})` : ''}`);
	}
	lines.push(`With every tool call also send ${STEP_FIELDS.item} (the item number), ${STEP_FIELDS.why} (what this call should give for that item, one sentence in the user's language) and ${STEP_FIELDS.last} (your verdict on the previous call's result: "met", "partly" or "not", then a short reason). When an item is finished, send ${STEP_FIELDS.done} "<number>: <one-line evidence>"; an item already covered by an earlier one may be marked done at once.`);
	lines.push(plan.items.length > 1
		? 'Final answer: one conclusion line, then each item by number: its result with specifics, or "not done" and why.'
		: 'Final answer: start with a one-line conclusion.');
	return lines.join('\n');
}

// ---------------------------------------------------------------------------------------------------------------------
// Step fields

const FIELD_SCHEMA: Readonly<Record<string, object>> = {
	[STEP_FIELDS.item]: { type: 'integer', description: 'Plan item number this call works on.' },
	[STEP_FIELDS.why]: { type: 'string', description: 'Why this call: what it should give for the item (one sentence, in the language of the user\u2019s request).' },
	[STEP_FIELDS.last]: { type: 'string', description: 'Verdict on the previous call\'s result: met, partly or not, then a short reason.' },
	[STEP_FIELDS.done]: { type: 'string', description: '"<item number>: <one-line evidence>" when an item is finished.' }
};

/**
 * A tool's schema with the step fields added as optional properties (a field the tool already has is left as it is
 * and not added). `added`: the fields added (only those are taken out of a call).
 */
export function withStepFields(schema: object | undefined): { schema: object; added: string[] } {
	const s = (schema ?? { type: 'object', properties: {} }) as { type?: unknown; properties?: Record<string, unknown> };
	if (s.type !== undefined && s.type !== 'object') {
		return { schema: schema ?? s, added: [] };
	}
	const props = { ...(s.properties ?? {}) };
	const added: string[] = [];
	for (const [name, def] of Object.entries(FIELD_SCHEMA)) {
		if (!Object.prototype.hasOwnProperty.call(props, name)) {
			props[name] = def;
			added.push(name);
		}
	}
	return { schema: { ...s, type: 'object', properties: props }, added };
}

// allow-any-unicode-next-line
/** A verdict text ("not: the file has no reader code", "met", "部分：...") as a verdict and its reason. */
export function parseVerdict(value: unknown): { verdict?: StepVerdict; why?: string } {
	const t = str(value);
	if (!t) {
		return {};
	}
	// allow-any-unicode-next-line
	const m = /^\s*["'`]?(met|partly|partial|partially|not met|not|no|yes|ok|done|达成|满足|部分达成|部分|未达成|未满足|没有达成|不满足)["'`]?\s*(?:[:：\-—,，.;；]\s*|\s+|$)([\s\S]*)$/i.exec(t);
	if (!m) {
		return { why: t };
	}
	const word = m[1].toLowerCase();
	// allow-any-unicode-next-line
	const verdict: StepVerdict = /^(met|yes|ok|done|达成|满足)$/.test(word) ? 'met' : /^(partly|partial|partially|部分达成|部分)$/.test(word) ? 'partly' : 'not';
	const why = m[2].trim();
	return { verdict, ...(why ? { why } : {}) };
}

/** item_done ("2: the log lists 5 runs", 2, true) as the item and its evidence. */
export function parseItemDone(value: unknown): { item?: number; evidence: string } | undefined {
	if (value === undefined || value === null || value === false || value === '') {
		return undefined;
	}
	if (value === true) {
		return { evidence: '' };
	}
	if (typeof value === 'number') {
		return Number.isInteger(value) ? { item: value, evidence: '' } : undefined;
	}
	const t = str(value);
	if (!t) {
		return undefined;
	}
	// allow-any-unicode-next-line
	const m = /^\s*(?:item\s*)?#?(\d+)\s*(?:[:：\-—,，.]\s*|\s+|$)([\s\S]*)$/i.exec(t);
	return m ? { item: Number(m[1]), evidence: m[2].trim() } : { evidence: t };
}

/** A call's arguments without the step fields it got (`added`: the fields its schema got), and those fields. */
export function stripStepFields(args: Record<string, unknown>, added: readonly string[] = Object.values(STEP_FIELDS)): { args: Record<string, unknown>; fields: IStepFields; had: boolean } {
	const rest: Record<string, unknown> = {};
	const raw: Record<string, unknown> = {};
	for (const [k, v] of Object.entries(args ?? {})) {
		if (added.includes(k)) {
			raw[k] = v;
		} else {
			rest[k] = v;
		}
	}
	const itemNum = Number(raw[STEP_FIELDS.item]);
	const why = str(raw[STEP_FIELDS.why]);
	const last = parseVerdict(raw[STEP_FIELDS.last]);
	const done = parseItemDone(raw[STEP_FIELDS.done]);
	const fields: IStepFields = {
		...(Number.isInteger(itemNum) && itemNum > 0 ? { item: itemNum } : {}),
		...(why ? { why } : {}),
		...(last.verdict ? { verdict: last.verdict } : {}),
		...(last.why ? { verdictWhy: last.why } : {}),
		...(done ? { done } : {})
	};
	return { args: rest, fields, had: Object.keys(raw).length > 0 };
}

// ---------------------------------------------------------------------------------------------------------------------
// Re-plan call

/** The system prompt of the re-plan call (one model call, no tools). */
export const REPLAN_SYSTEM_PROMPT = `You check one item of a plan whose steps are not working. You get the user's request word for word (stay with what it asks), the plan, the item and what was tried for it with the results. Decide one of:
- "new_approach": a different way to do the item (not what was tried), with the reason it should work;
- "answer": the item should be answered now with what is known.
Reply with JSON only: {"decision":"new_approach" or "answer","approach":"<one sentence>","why":"<one sentence>","order":[<the item numbers still to do, in the order to do them; optional>]}
Write approach and why in the user's language, in plain words.`;

export interface IReplanDecision {
	readonly answerNow: boolean;
	readonly approach: string;
	readonly why: string;
	readonly order?: number[];
}

/** The user message of the re-plan call. */
export function buildReplanRequest(request: string, timeline: IIntentTimeline, item: number, trigger: string, languageRule: string | undefined): string {
	const it = timeline.items.find(i => i.n === item);
	const tried = timeline.entries.filter(e => e.item === item && e.k !== 'done').map(e => e.k === 'step'
		? `- ${e.tool}${e.why ? `: ${e.why}` : ''} -> ${e.state === 'failed' ? 'failed' : e.state === 'blocked' ? 'not run (repeat)' : 'ran'}${e.verdict ? `, verdict ${e.verdict}${e.verdictWhy ? ` (${e.verdictWhy})` : ''}` : ''}`
		: `- changed approach: ${e.k === 'replan' ? e.approach : ''}`);
	return [
		'=== THE USER\'S REQUEST (word for word) ===',
		cut(String(request ?? '').trim(), 4000),
		'',
		'=== THE PLAN ===',
		...timeline.items.map(i => `${i.n}. ${i.title} [${i.state}]${i.doneWhen ? ` (done when: ${i.doneWhen})` : ''}`),
		`Order: ${timeline.order.join(' → ')}`,
		'',
		`=== ITEM ${item}: ${it?.title ?? ''} ===`,
		`Why it is checked now: ${trigger}`,
		'What was tried (oldest first):',
		...(tried.length ? tried.slice(-12) : ['- (nothing yet)']),
		'',
		`Decide now (JSON only).${languageRule ? ` ${languageRule}` : ''}`
	].join('\n');
}

/** The re-plan reply (JSON, else its text as the new approach; an empty reply: answer with what is known). */
export function parseReplan(reply: string): IReplanDecision {
	const json = jsonObjectIn(reply);
	if (json) {
		const decision = str(json.decision).toLowerCase();
		const order = Array.isArray(json.order) ? (json.order as unknown[]).map(Number).filter(n => Number.isInteger(n) && n > 0) : undefined;
		return { answerNow: decision.startsWith('answer'), approach: str(json.approach), why: str(json.why), ...(order?.length ? { order } : {}) };
	}
	const text = stripThinking(reply).replace(/\s+/g, ' ').trim();
	return text ? { answerNow: false, approach: text.length > 300 ? `${text.slice(0, 297)}...` : text, why: '' } : { answerNow: true, approach: '', why: 'The re-plan call wrote nothing.' };
}

// ---------------------------------------------------------------------------------------------------------------------
// Tracker

/** What the loop should do after a step's tool results. */
export interface IReplanDue {
	readonly item: number;
	/** Plain words for the re-plan request. */
	readonly trigger: string;
}

/**
 * The state of one answer's plan: fed the step fields of each call and its result; says when a re-plan is due; keeps
 * the timeline the user sees. Pure logic (unit tested).
 */
export class IntentTracker {
	readonly timeline: IIntentTimeline;
	private active: number | undefined;
	private readonly notsInRow = new Map<number, number>();
	private readonly replans = new Map<number, number>();
	private noProgressItem: number | undefined;
	private lastStep: number | undefined;
	/** The step of the last reminder to fill the step fields. */
	private lastReminder: number | undefined;

	constructor(plan: IIntentPlan, zh: boolean, planNote?: string) {
		this.timeline = {
			v: 1, zh,
			items: plan.items.map((it, i) => ({ n: i + 1, title: it.title, doneWhen: it.doneWhen, ...(it.whyHere ? { whyHere: it.whyHere } : {}), state: 'open' as IntentItemState })),
			order: [...plan.order],
			...(plan.orderWhy ? { orderWhy: plan.orderWhy } : {}),
			...(planNote ? { planNote } : {}),
			entries: []
		};
		this.activate(this.nextOpen());
	}

	/** The item worked on now. */
	get activeItem(): number | undefined {
		return this.active;
	}

	private item(n: number | undefined) {
		return n === undefined ? undefined : this.timeline.items.find(i => i.n === n);
	}

	private finished(n: number): boolean {
		const s = this.item(n)?.state;
		return s === 'done' || s === 'failed' || s === 'answered';
	}

	/** The first item in the order that is not finished. */
	private nextOpen(): number | undefined {
		return this.timeline.order.find(n => !this.finished(n));
	}

	private activate(n: number | undefined): void {
		const prev = this.item(this.active);
		if (prev && prev.state === 'active' && prev.n !== n) {
			prev.state = 'open';
		}
		this.active = n;
		const it = this.item(n);
		if (it && it.state === 'open') {
			it.state = 'active';
		}
	}

	private stepsOf(n: number): number {
		return this.timeline.entries.filter(e => e.k === 'step' && e.item === n).length;
	}

	/**
	 * A tool call with its step fields: the verdict goes to the previous step, the call becomes a step of its item (the
	 * active one when it names none), an item_done marks that item done. Returns the step's entry index.
	 */
	onCall(tool: string, fields: IStepFields, step: number): number {
		if (fields.verdict) {
			// the verdict judges a result the model has read: the newest step of an earlier model turn, of the item the call
			// names (else the newest earlier step). Calls of one turn share it once; a step already judged is never changed.
			const earlier = (e: IIntentEntry): e is Extract<IIntentEntry, { k: 'step' }> => e.k === 'step' && e.step < step;
			const steps = this.timeline.entries.filter(earlier);
			const ofItem = fields.item !== undefined ? steps.filter(e => e.item === fields.item) : [];
			const prev = (ofItem.length ? ofItem : steps).at(-1);
			if (prev && !prev.verdict) {
				prev.verdict = fields.verdict;
				if (fields.verdictWhy) {
					prev.verdictWhy = fields.verdictWhy;
				}
				this.notsInRow.set(prev.item, fields.verdict === 'not' ? (this.notsInRow.get(prev.item) ?? 0) + 1 : 0);
			}
		}
		let n = fields.item !== undefined && this.item(fields.item) ? fields.item : this.active ?? this.timeline.order[0] ?? 1;
		if (n !== this.active && !this.finished(n)) {
			this.activate(n);
		} else if (this.finished(n) && this.item(this.active) && !this.finished(this.active!)) {
			// a step on an item already finished belongs to the item worked on now
			n = this.active!;
		}
		this.timeline.entries.push({ k: 'step', item: n, tool, ...(fields.why ? { why: fields.why } : {}), state: 'running', step });
		this.lastStep = this.timeline.entries.length - 1;
		if (fields.done) {
			this.markDone(fields.done.item ?? n, fields.done.evidence, n);
		}
		return this.lastStep;
	}

	/** A step's result: `noProgress` when the UI-187 check says the calls bring nothing new. */
	onResult(index: number, state: IntentStepState, noProgress = false): void {
		const e = this.timeline.entries[index];
		if (e?.k === 'step') {
			e.state = state;
			if (noProgress) {
				this.noProgressItem = e.item;
			}
		}
	}

	/** Marks item `n` done (`by`: the item of the call that said so). */
	private markDone(n: number, evidence: string, by: number): void {
		const it = this.item(n);
		if (!it || it.state === 'done') {
			return;
		}
		// marked done while working on another item, with no step of its own: covered by the item finished last (else the
		// item worked on now). A step of its own that finishes it is its own work, not "covered".
		let coveredBy: number | undefined;
		if (by !== n && this.stepsOf(n) === 0) {
			const lastDone = [...this.timeline.entries].reverse().find(e => e.k === 'done' && e.item !== n);
			coveredBy = lastDone?.item ?? by;
		}
		it.state = 'done';
		it.evidence = evidence;
		if (coveredBy !== undefined) {
			it.coveredBy = coveredBy;
		}
		this.timeline.entries.push({ k: 'done', item: n, evidence, ...(coveredBy !== undefined ? { coveredBy } : {}) });
		this.notsInRow.delete(n);
		if (this.noProgressItem === n) {
			this.noProgressItem = undefined;
		}
		if (this.active === n) {
			this.activate(this.nextOpen());
		}
	}

	/** Whether a re-plan is due now (after a step's results): 2 "not" verdicts in a row, or no progress. */
	replanDue(): IReplanDue | undefined {
		for (const [n, count] of this.notsInRow) {
			if (count >= NOT_VERDICTS_BEFORE_REPLAN && !this.finished(n)) {
				return { item: n, trigger: `the last ${count} steps did not meet their reason` };
			}
		}
		if (this.noProgressItem !== undefined && !this.finished(this.noProgressItem)) {
			return { item: this.noProgressItem, trigger: 'the last calls brought nothing new' };
		}
		return undefined;
	}

	/** Re-plans of item `n` so far. */
	replansOf(n: number): number {
		return this.replans.get(n) ?? 0;
	}

	/**
	 * A re-plan of item `n` is due: 'call' (make the re-plan call, then {@link applyReplan}) or 'cap' (the item had
	 * MAX_REPLANS_PER_ITEM already: it is now "could not finish" and the next item is active).
	 */
	startReplan(n: number, reason: string): 'call' | 'cap' {
		this.notsInRow.delete(n);
		if (this.noProgressItem === n) {
			this.noProgressItem = undefined;
		}
		if (this.replansOf(n) >= MAX_REPLANS_PER_ITEM) {
			const it = this.item(n);
			if (it) {
				it.state = 'failed';
				it.evidence = reason;
			}
			this.timeline.entries.push({ k: 'replan', item: n, approach: '', why: reason, capped: true });
			if (this.active === n || this.active === undefined) {
				this.activate(this.nextOpen());
			}
			return 'cap';
		}
		this.replans.set(n, this.replansOf(n) + 1);
		return 'call';
	}

	/** The re-plan call's decision for item `n` (a new order of the items still to do is kept when it names them all). */
	applyReplan(n: number, d: IReplanDecision): void {
		let order: number[] | undefined;
		if (d.order?.length) {
			const left = this.timeline.order.filter(x => !this.finished(x));
			const named = d.order.filter(x => left.includes(x));
			const next = [...new Set(named)];
			const full = [...next, ...left.filter(x => !next.includes(x))];
			if (full.join() !== left.join()) {
				order = full;
				const doneFirst = this.timeline.order.filter(x => this.finished(x));
				this.timeline.order = [...doneFirst, ...full];
			}
		}
		this.timeline.entries.push({ k: 'replan', item: n, approach: d.approach, why: d.why, ...(d.answerNow ? { answerNow: true } : {}), ...(order ? { order } : {}) });
		if (d.answerNow) {
			const it = this.item(n);
			if (it && !this.finished(n)) {
				it.state = 'answered';
			}
			if (this.active === n) {
				this.activate(this.nextOpen());
			}
		} else if (order && !this.finished(this.active ?? -1)) {
			this.activate(this.active);
		}
	}

	/** The message the model gets after a re-plan (or the cap); ends with the language rule. */
	replanMessage(n: number, outcome: 'cap' | IReplanDecision, languageRule?: string): string {
		const it = this.item(n);
		const name = `item ${n}${it ? ` (${it.title})` : ''}`;
		const next = this.active !== undefined && this.active !== n ? ` Go on with item ${this.active}.` : '';
		let text: string;
		if (outcome === 'cap') {
			text = `PLAN CHANGE: ${name} could not be finished after ${MAX_REPLANS_PER_ITEM} changes of approach. Stop working on it; in the final answer say it was not done and why.${next}`;
		} else if (outcome.answerNow) {
			text = `PLAN CHANGE: answer ${name} now with what is known${outcome.why ? ` (${outcome.why})` : ''}; no more calls for it.${next}`;
		} else {
			const order = this.timeline.entries[this.timeline.entries.length - 1];
			const reordered = order?.k === 'replan' && order.order ? ` New order of the items left: ${order.order.join(' → ')}.` : '';
			text = `PLAN CHANGE for ${name}: the last steps did not work. New approach: ${outcome.approach || '(none given)'}${outcome.why ? ` Why: ${outcome.why}` : ''}${reordered} Do not repeat what was tried.`;
		}
		return languageRule?.trim() ? `${text} ${languageRule.trim()}` : text;
	}

	/**
	 * The note the model gets after a step's tool results (a separate message, never inside a tool result, so results
	 * stay as the tools gave them): a plan of 2+ items: its status every step; a call of the step came without the step
	 * fields: a one-line reminder (with the item worked on), at most once every REMINDER_EVERY_STEPS steps. Undefined:
	 * nothing to say.
	 */
	stepNote(step: number, fieldsMissing: boolean): string | undefined {
		const parts: string[] = [];
		if (this.timeline.items.length > 1) {
			parts.push(this.statusLine());
		}
		if (fieldsMissing && (this.lastReminder === undefined || step - this.lastReminder >= REMINDER_EVERY_STEPS)) {
			this.lastReminder = step;
			parts.push(this.fieldsReminder());
		}
		return parts.length ? parts.join('\n') : undefined;
	}

	/** The one-line reminder to fill the step fields (with the item worked on). */
	fieldsReminder(): string {
		const it = this.item(this.active);
		return `${it ? `Working on item ${it.n}: ${it.title}. ` : ''}Fill ${STEP_FIELDS.item}/${STEP_FIELDS.why}/${STEP_FIELDS.last} on every tool call.`;
	}

	/** The short plan block re-sent with each step's results (instead of growing prose). */
	statusLine(): string {
		const word = (it: IIntentItem) => it.state === 'active' ? 'working' : it.state === 'answered' ? 'answer with what is known' : it.state === 'failed' ? 'could not finish' : it.state;
		const parts = this.timeline.order.map(n => this.item(n)).filter((i): i is IIntentItem => !!i).map(it => `${it.n} ${word(it)}`);
		return `[PLAN: ${parts.join(' · ')}. Send ${STEP_FIELDS.item}, ${STEP_FIELDS.why}, ${STEP_FIELDS.last} with each call; ${STEP_FIELDS.done} when an item is finished.]`;
	}

	/**
	 * The run ended: a step still running is stopped; an item not done is "answered" when the run gave its answer and the
	 * item was worked on or the answer covers it, else it stays open (shown "not finished").
	 */
	finish(stopReason: string, answered: boolean): void {
		for (const e of this.timeline.entries) {
			if (e.k === 'step' && e.state === 'running') {
				e.state = 'failed';
			}
		}
		for (const it of this.timeline.items) {
			if (it.state === 'active' || it.state === 'open') {
				it.state = stopReason === 'done' && answered ? 'answered' : 'open';
			}
		}
		this.timeline.ended = true;
	}

	/** A copy of the timeline (for events and saving). */
	snapshot(): IIntentTimeline {
		return JSON.parse(JSON.stringify(this.timeline));
	}
}

// ---------------------------------------------------------------------------------------------------------------------
// What the user sees (shared by Agent Central and the AI Agent card)

export interface IntentWords {
	readonly understood: string;
	readonly order: string;
	readonly because: string;
	readonly doneWhen: string;
	readonly state: Readonly<Record<IntentItemState, string>>;
	readonly notFinished: string;
	readonly verdict: Readonly<Record<StepVerdict, string>>;
	readonly noReason: string;
	readonly changed: string;
	readonly answerNow: string;
	readonly capped: string;
	readonly covered: (n: number) => string;
	readonly doneLine: string;
	readonly newOrder: string;
	readonly running: string;
	readonly failed: string;
	readonly blocked: string;
}

const WORDS: { readonly en: IntentWords; readonly zh: IntentWords } = {
	en: {
		understood: 'I understood you want:',
		order: 'Order',
		because: 'because',
		doneWhen: 'done when',
		state: { open: 'not started', active: 'working on it', done: 'done', answered: 'answered', failed: 'could not finish' },
		notFinished: 'not finished',
		verdict: { met: 'met', partly: 'partly met', not: 'not met' },
		noReason: 'Step without a reason',
		changed: 'Changed approach',
		answerNow: 'Answer with what is known',
		capped: 'Could not finish',
		covered: (n: number) => `Already covered by item ${n}`,
		doneLine: 'Done',
		newOrder: 'new order',
		running: 'running',
		failed: 'failed',
		blocked: 'not run again'
	},
	zh: {
		// allow-any-unicode-next-line
		understood: '我理解你要：',
		// allow-any-unicode-next-line
		order: '顺序',
		// allow-any-unicode-next-line
		because: '因为',
		// allow-any-unicode-next-line
		doneWhen: '完成标准',
		// allow-any-unicode-next-line
		state: { open: '未开始', active: '进行中', done: '已完成', answered: '已回答', failed: '未能完成' },
		// allow-any-unicode-next-line
		notFinished: '未完成',
		// allow-any-unicode-next-line
		verdict: { met: '达成', partly: '部分达成', not: '未达成' },
		// allow-any-unicode-next-line
		noReason: '这一步没有说明原因',
		// allow-any-unicode-next-line
		changed: '换了做法',
		// allow-any-unicode-next-line
		answerNow: '用已知信息回答',
		// allow-any-unicode-next-line
		capped: '未能完成',
		// allow-any-unicode-next-line
		covered: (n: number) => `第 ${n} 项已经覆盖`,
		// allow-any-unicode-next-line
		doneLine: '完成',
		// allow-any-unicode-next-line
		newOrder: '新顺序',
		// allow-any-unicode-next-line
		running: '进行中',
		// allow-any-unicode-next-line
		failed: '失败',
		// allow-any-unicode-next-line
		blocked: '未重复执行'
	}
};

/** The labels of a timeline (English or Chinese). */
export function intentWords(zh: boolean): IntentWords {
	return zh ? WORDS.zh : WORDS.en;
}

/** The state words of an item ("done", "could not finish", "not finished" for an open item of an ended run). */
export function itemStateText(t: IIntentTimeline, it: IIntentItem): string {
	const w = intentWords(t.zh);
	return t.ended && it.state === 'open' ? w.notFinished : w.state[it.state];
}

// allow-any-unicode-next-line
/** "Order: 2 → 1 → 3, because ..." / "顺序：2 → 1 → 3，因为……" (undefined for a one-item plan). */
export function orderLine(t: IIntentTimeline): string | undefined {
	if (t.items.length < 2) {
		return undefined;
	}
	const w = intentWords(t.zh);
	const seq = t.order.join(' → ');
	if (t.zh) {
		// allow-any-unicode-next-line
		return `${w.order}：${seq}${t.orderWhy ? `，${w.because}${t.orderWhy}` : ''}`;
	}
	return `${w.order}: ${seq}${t.orderWhy ? `, ${w.because} ${t.orderWhy.replace(/^because\s+/i, '')}` : ''}`;
}

/** The words of an item's title row ("1. Summarize the runs"). */
export function itemTitleText(it: IIntentItem): string {
	return `${it.n}. ${it.title}`;
}

/** The one-line words of a timeline entry ("Read the run log to see the errors → not met: no errors in it"). */
export function entryText(t: IIntentTimeline, e: IIntentEntry): string {
	const w = intentWords(t.zh);
	// allow-any-unicode-next-line
	const colon = t.zh ? '：' : ': ';
	switch (e.k) {
		case 'step': {
			const why = e.why ?? w.noReason;
			const result = e.verdict ? `${w.verdict[e.verdict]}${e.verdictWhy ? `${colon}${e.verdictWhy}` : ''}` : e.state === 'running' ? w.running : e.state === 'failed' ? w.failed : e.state === 'blocked' ? w.blocked : '';
			return result ? `${why} → ${result}` : why;
		}
		case 'replan': {
			if (e.capped) {
				return `${w.capped}${e.why ? `${colon}${e.why}` : ''}`;
			}
			const head = e.answerNow ? w.answerNow : w.changed;
			const order = e.order ? ` (${w.newOrder}${colon}${e.order.join(' → ')})` : '';
			// allow-any-unicode-next-line
			const body = [e.approach, e.why ? `${w.because}${t.zh ? '' : ' '}${e.why}` : ''].filter(Boolean).join(t.zh ? '，' : ', ');
			return `${head}${body ? `${colon}${body}` : ''}${order}`;
		}
		case 'done':
			return e.coveredBy !== undefined ? `${w.covered(e.coveredBy)}${e.evidence ? `${colon}${e.evidence}` : ''}` : `${w.doneLine}${e.evidence ? `${colon}${e.evidence}` : ''}`;
	}
}

/** The items in the order they were worked on, each with its timeline entries (index into `entries`). */
export function groupedTimeline(t: IIntentTimeline): { item: IIntentItem; entries: { e: IIntentEntry; index: number }[] }[] {
	const order = [...t.order, ...t.items.map(i => i.n).filter(n => !t.order.includes(n))];
	return order.map(n => t.items.find(i => i.n === n)).filter((i): i is IIntentItem => !!i).map(item => ({
		item,
		entries: t.entries.map((e, index) => ({ e, index })).filter(x => x.e.item === item.n)
	}));
}

/** The timeline as plain text (Copy of the whole timeline; also the steps of a reopened chat in a test). */
export function timelineText(t: IIntentTimeline): string {
	const w = intentWords(t.zh);
	const lines = [w.understood];
	for (const it of t.items) {
		// allow-any-unicode-next-line
		lines.push(`${itemTitleText(it)} [${itemStateText(t, it)}]${it.doneWhen ? ` (${w.doneWhen}${t.zh ? '：' : ': '}${it.doneWhen})` : ''}`);
	}
	const order = orderLine(t);
	if (order) {
		lines.push(order);
	}
	for (const g of groupedTimeline(t)) {
		lines.push('', `${itemTitleText(g.item)} [${itemStateText(t, g.item)}]`);
		if (g.item.whyHere && t.items.length > 1) {
			lines.push(`  ${g.item.whyHere}`);
		}
		for (const x of g.entries) {
			lines.push(`  - ${entryText(t, x.e)}${x.e.k === 'step' ? ` (${x.e.tool})` : ''}`);
		}
	}
	return lines.join('\n');
}

/**
 * The full text of each step entry: the step's tool call (its parameters and result), matched in order by tool name
 * from `calls` (the answer's tool blocks / the card's trace). `skipBlocked`: steps not run again have no call of their
 * own (Agent Central writes no block for them).
 */
export function stepCallTexts(t: IIntentTimeline, calls: readonly { readonly tool: string; readonly text: string }[], skipBlocked: boolean): Map<number, string> {
	const out = new Map<number, string>();
	let next = 0;
	t.entries.forEach((e, index) => {
		if (e.k !== 'step' || (skipBlocked && e.state === 'blocked')) {
			return;
		}
		let j = next;
		while (j < calls.length && calls[j].tool !== e.tool) {
			j++;
		}
		if (j < calls.length) {
			out.set(index, calls[j].text);
			next = j + 1;
		}
	});
	return out;
}

/**
 * The answer was written after the run by the conclusion call (from what was read): the items still open that have
 * steps are "answered" (the conclusion covers them); items never worked on stay "not finished".
 */
export function answeredByConclusion(t: IIntentTimeline): IIntentTimeline {
	const worked = new Set(t.entries.filter(e => e.k === 'step').map(e => e.item));
	return { ...t, items: t.items.map(it => it.state === 'open' && worked.has(it.n) ? { ...it, state: 'answered' as IntentItemState } : it) };
}

/** A saved timeline (undefined when it is not one). */
export function readIntentTimeline(value: unknown): IIntentTimeline | undefined {
	const t = value as IIntentTimeline | undefined;
	if (!t || typeof t !== 'object' || t.v !== 1 || !Array.isArray(t.items) || !Array.isArray(t.entries) || !Array.isArray(t.order)) {
		return undefined;
	}
	return t;
}
