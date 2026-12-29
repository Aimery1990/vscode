/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { isTrue } from './codingTools.js';
import { isSameFile } from './fileProgress.js';
import { deliveryFinal, itemShortfall } from './deliveryState.js';
import { addCause, approachesText, approachLines, causeMissingMessage, causeWantedText, countStep, failureToExplain, findCauseMessage, goalLimitReached, gotNearer, IGoalRecord, mapGoals, MAX_CAUSE_REFUSALS, MAX_DIAGNOSE_CHANGES, newGoal, readGoals, spentText, takeApproaches } from './goalProgress.js';
import { SKIPPED_READ_START } from './notRun.js';
import { afterFileChange, countFailure, failureAgainMessage, FAILURE_STOP_AT, failureNotRunMessage, failureStopMessage, IFailureRecord, ISeenFailure, IStepNews, RunWatch } from './sameFailure.js';
import { IResultFact, IStepCheckDue, IStepCheckReply, parseStepChecks, resultExcerpt, resultFact, STEP_CHECK_BATCH, STEP_CHECK_BATCH_MAX } from './stepCheck.js';

/*
 * UI-188 (ANYAG-0916): "What matters is seeing how the AI thinks, not which tools it called."
 *
 * 1. Intent: the first model call of an answer (no tools, so it is cheap) lists what the user asks for: 1 to 3 items,
 *    each with a "done when" line, and the order to do them in (the item whose result helps the others first). The
 *    model decides how many items; nothing is decided by keywords. A reply that is not JSON is read as numbered lines.
 * 2. Reason per step at no extra cost: every tool schema gets optional fields (STEP_FIELDS). They are taken out before
 *    the tool runs.
 * 3. Re-plan: 2 "not" verdicts in a row for one item, or calls that bring nothing new (UI-187), make one tool-free call
 *    that gets the request word for word (the anchor), the item and what was tried. At most MAX_REPLANS_PER_ITEM per
 *    item; after that the item is "could not finish" and the work moves on. CI-247 (the AI Agent card, `twoRounds`): the
 *    item is set aside instead; when the others are finished the work comes back to it for a second round with a fresh
 *    approach (at once when it is the only one left). Only after that round it is "could not finish".
 * 4. The timeline (IIntentTimeline, small and saved with the answer / the card's run) is what the user sees.
 *
 * UI-190 (ANYAG-0923): every step is one chain of 7 parts, and the skeleton is enforced in code:
 *   Reason (step_why) -> Expected (step_expect) -> Action (written by code from the tool and its arguments) -> Result
 *   (a sentence made by code from the tool result; never raw JSON) -> Check (last_result: met / partly / not + why) ->
 *   Progress (last_progress: none / little / half / most / done + why) -> Decision (last_decision: continue / fix N /
 *   change direction, always with a reason).
 * - Reason and Expected come with the call itself; Check, Progress and Decision about a step come with the first call
 *   of the next model turn (it has read the result). The schemas list step_why and step_expect as required.
 * - The gate (IntentTracker.gate): a call missing a part is NOT run; the model gets one short tool error ("Not run:
 *   add ..."). At most MAX_GATE_REJECTIONS turns in a row are sent back; after that the call runs and the missing parts
 *   are filled in code and marked "auto (the AI did not give it)". The counts are kept (timeline.gate).
 * - Wrong changes are first-class: a change step (write / edit / create / delete / update) is flagged in code when it
 *   is checked "not", when it failed but was checked met (or the answer claims it, UI-186), or when a later change
 *   overwrites / reverts it; the model gets one short line to say why it was wrong and fix it ("fix N: why"). The
 *   wrong step shows "fixed in step N" or "not fixed"; the fix step shows "Fixing step N" with both reasons; a wrong
 *   change never fixed is also said under the final answer.
 * - The final evaluation: the model ends its answer with a small [eval] block (per item check and progress, the last
 *   step's check, done or not, the next decision); it is parsed, taken out of the answer, and every part it lacks is
 *   filled from the recorded steps and marked auto.
 *
 * CI-249 (the AI Agent card, `twoRounds`): the items are small pieces with a result that can be checked, and what counts
 * as progress is decided by code from what a step produced, never from its check mark:
 * - the plan call splits large work into at most MAX_PLAN_PIECES items; an item found too large later is split by the
 *   model (decision "split: a | b") or by the re-plan call, up to MAX_RUN_PIECES items in one run;
 * - each item has an `output`: change (files, tickets, templates) or answer (findings, a report, something run). Missing:
 *   the item is never pushed to write and never refused (as before CI-249);
 * - a step's `made`: a real change (fileProgress.ts), a check command that passed, a new finding of an answer item, or
 *   none ("Read only, nothing produced"), whatever the model says about its progress;
 * - a change item is done only with a change of its own, or with the AI's words why it has none (`noChange`): none was
 *   needed, or the change of another item covers it (a model often writes several pieces in one file; a run with the
 *   real model was told "nothing was changed" for four finished pieces and then added things nobody asked for). While
 *   the run changed nothing at all, only "no change needed: <why>" counts;
 * - a change item that only reads gets a short reminder after REMIND_TO_WRITE_AFTER steps, then at growing distances.
 *
 * CI-256: a step's check is measured against what the step expected (stepCheck.ts). It goes to the last call of the turn
 * before (reads of that turn share it), or to the steps it names by number; never to an older step of another turn.
 *
 * CI-255: an item that is split keeps its first title and done-when (`first`), and all its pieces belong to one goal
 * (`goal`): what was tried for it and its limits are kept per goal (goalProgress.ts).
 */

/** The fields every tool call may carry (taken out before the tool runs). */
export const STEP_FIELDS = {
	item: 'plan_item',
	why: 'step_why',
	expect: 'step_expect',
	last: 'last_result',
	progress: 'last_progress',
	decision: 'last_decision',
	done: 'item_done'
} as const;

/** At most this many items in a plan (Agent Central). */
export const MAX_PLAN_ITEMS = 3;
/**
 * CI-249 (AI Agent card): the items of the plan call. A job of one run rarely has more results that can be checked one by
 * one, and the plan's status goes to the model with every step, so it must stay short. More are joined into the last one.
 */
export const MAX_PLAN_PIECES = 6;
/** CI-249: the items of a run after splits (a full plan can still split one large item into MAX_SPLIT_PIECES). */
export const MAX_RUN_PIECES = 10;
/** CI-249: the pieces of one split. */
export const MAX_SPLIT_PIECES = 4;
/**
 * CI-249: steps in a row without output on a change item before the model is reminded to write. 30: reading the parts of
 * a large codebase that one piece needs takes some 10 to 25 calls, so normal study is over before it, and the run that
 * read 225 steps would have been told at step 30. The distance doubles each time (30, 90, 210 ...).
 */
export const REMIND_TO_WRITE_AFTER = 30;
/** "not" verdicts in a row for one item before a re-plan. */
export const NOT_VERDICTS_BEFORE_REPLAN = 2;
/** A reminder to fill the step fields (a call came without them) goes at most once in this many steps. */
export const REMINDER_EVERY_STEPS = 3;
/** At most this many re-plans per item; one more trigger marks the item "could not finish". */
export const MAX_REPLANS_PER_ITEM = 2;
/** CI-247 (AI Agent card): the rounds of an item, each with MAX_REPLANS_PER_ITEM changes of approach (the fresh one of round 2 counts). */
export const PLAN_ROUNDS = 2;
/**
 * CI-247: the stalls of one item in one run. A real change of a file starts the changes of approach of the item again,
 * but this total is never given back (a model that writes something trivial between its stalls still ends). Also the
 * most changes of approach an item gets for its "not" checks.
 */
export const MAX_STALLS_PER_ITEM = 20;
/** UI-190: at most this many model turns in a row are sent back for missing parts; then the calls run (parts auto). */
export const MAX_GATE_REJECTIONS = 2;
/** UI-190: at most this many calls share one reason ("same as above"), within one model turn and the next. */
export const MAX_GROUP_CALLS = 5;
// allow-any-unicode-next-line
const SAME_ABOVE = /^\s*["'`]?(?:same as above|same as previous|ditto|同上)["'`.。]?\s*$/i;
// allow-any-unicode-next-line
const SAME_BELOW = /^\s*["'`]?(?:same as below|同下)["'`.。]?\s*$/i;

/** `aside` (CI-247): set aside for later; the work comes back to it when the other items are finished. `unchecked` (CI-252): changed, but nothing showed that it works. */
export type IntentItemState = 'open' | 'active' | 'aside' | 'done' | 'answered' | 'unchecked' | 'failed';
export type StepVerdict = 'met' | 'partly' | 'not';
export type IntentStepState = 'running' | 'ok' | 'failed' | 'blocked';
/** UI-190: how far a step moved its item (coarse; 'forward': moved on, amount not said; 'unknown': not known). */
export type ProgressLevel = 'back' | 'none' | 'little' | 'half' | 'most' | 'done' | 'forward' | 'unknown';
/** UI-190: the parts of a step the model must give (the others are written by code). */
export type StepPart = 'why' | 'expect' | 'check' | 'progress' | 'decision';
/** `diagnose`, `cause` (CI-255): a change made only to find out why an approach failed; the cause that was found. */
export type DecisionKind = 'continue' | 'fix' | 'change' | 'split' | 'diagnose' | 'cause';
/** CI-249: what an item has to give: a change (files, tickets, templates) or an answer (anything else). */
export type ItemOutput = 'change' | 'answer';
/** CI-249: what a step produced; none: it only read, or its call changed nothing new. */
export type StepMade = 'change' | 'check' | 'found' | 'none';

/** CI-249: what an item produced so far (names of the changed things, commands that passed, findings). */
export interface IItemMade {
	readonly changes: string[];
	readonly checks: string[];
	readonly found: string[];
}

/** CI-249: what one call produced, decided by code. `changed`: the names of what got a new content. */
export interface IStepOutput {
	readonly changed?: readonly string[];
	readonly passed?: string;
	/** CI-251: the paths of the files it changed (new content or not). */
	readonly files?: readonly string[];
	/** CI-264: it touches a protected location. */
	readonly protected?: boolean;
}

export interface IIntentPlanItem {
	readonly title: string;
	readonly doneWhen: string;
	/** Why the item is at its place in the order (what it reuses from the earlier ones). */
	readonly whyHere?: string;
	/** CI-249: AI Agent card only; undefined: the plan did not say. */
	readonly output?: ItemOutput;
}

export interface IIntentPlan {
	readonly items: readonly IIntentPlanItem[];
	/** Item numbers (1-based) in the order to do them. */
	readonly order: readonly number[];
	readonly orderWhy?: string;
	/** CI-259: the task or the card's rules ask for git commits (the plan call says so). */
	readonly commits?: boolean;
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
	/** CI-249 */
	readonly output?: ItemOutput;
	made?: IItemMade;
	/** CI-249: a change item done without a change of its own: why (the AI's words). */
	noChange?: string;
	/** CI-252: the check that is missing (state `unchecked`; also while a later round works on it); the item holds requirements that were left out. */
	unchecked?: string;
	/** UI-243: `unchecked` as single points, when there are several. */
	uncheckedPoints?: string[];
	readonly leftOut?: readonly string[];
	/** CI-255: a piece of a split item: the title and done-when of the item in the first plan, and its number. */
	readonly first?: IFirstGoal;
	readonly goal?: number;
}

/** CI-255 */
export interface IFirstGoal {
	readonly title: string;
	readonly doneWhen: string;
}

/** UI-190: whether a step moved its item forward (the model's words, else derived in code: `auto`). */
export interface IStepProgress {
	readonly level: ProgressLevel;
	readonly why?: string;
	readonly auto?: boolean;
}

/** UI-190: what the AI decided after a step (always with a reason). */
export interface IStepDecision {
	readonly kind: DecisionKind;
	readonly why?: string;
	/** fix: the step that was wrong. */
	readonly fixStep?: number;
	/** fix: the step that does the fix (undefined: not done yet). */
	fixedBy?: number;
	/** change: the new approach. */
	readonly approach?: string;
	readonly auto?: boolean;
}

/**
 * UI-190: a change step that was (or may have been) wrong. `suspect`: flagged in code (`signal`), the AI has not said
 * why; `wrong`: the AI said it was wrong (`why`). `fixedIn`: the step that fixed it (`fixAuto`: linked in code, a later
 * change of the same target). `failed`: the step itself failed (its fix is a retry).
 */
export interface IWrongMark {
	status: 'suspect' | 'wrong';
	why?: string;
	signal?: string;
	fixedIn?: number;
	fixAuto?: boolean;
	failed?: boolean;
}

/** UI-190: on a fix step: the earlier step it fixes and why that one was wrong. */
export interface IFixLink {
	readonly step: number;
	readonly why?: string;
	readonly auto?: boolean;
}

/** One step of the timeline (a tool call). The UI-190 fields are optional (UI-188 timelines have none). */
export interface IIntentStepEntry {
	k: 'step';
	item: number;
	tool: string;
	why?: string;
	verdict?: StepVerdict;
	verdictWhy?: string;
	/** CI-256: `verdict` is no longer the AI's own check: what the AI had said, and what the result really shows. */
	corrected?: { readonly said: StepVerdict; readonly why: string };
	state: IntentStepState;
	/** The model turn of the call. */
	step: number;
	/** UI-190: the step's number in the chain (1 = the first call of the answer that ran). */
	no?: number;
	/** UI-190: Action: what was done, written by code from the tool and its arguments. */
	act?: string;
	/** UI-190: Expected (step_expect). */
	expect?: string;
	/** UI-190: Result: one sentence made by code from the tool result. */
	got?: string;
	/** UI-190: the call changes something; `target`: what it changed (shown name). */
	change?: boolean;
	target?: string;
	progress?: IStepProgress;
	decision?: IStepDecision;
	/** UI-190: the parts the AI did not give (filled in code, shown "auto (the AI did not give it)"). */
	auto?: StepPart[];
	wrong?: IWrongMark;
	fixes?: IFixLink;
	/** UI-190: the step said "same as above / below": its reason and expected are those of its group's anchor. */
	same?: boolean;
	/** UI-190: the group (the chain number of the step with the real reason) of steps that share one purpose. */
	group?: number;
	/** CI-249: what the step produced (undefined: not known, e.g. an older run) and what it was. */
	made?: StepMade;
	madeWhat?: string;
	/** CI-264: it touches a protected location: what it did and what came back are not saved. */
	protected?: true;
}

/** One entry of the timeline (time order). */
export type IIntentEntry =
	| IIntentStepEntry
	/** CI-247: `aside`: the item was set aside (no new approach yet); `back`: its second round (`only`: at once, it was the only item left). */
	| { k: 'replan'; item: number; approach: string; why: string; answerNow?: boolean; capped?: boolean; order?: number[]; byModel?: boolean; fromStep?: number; aside?: boolean; back?: 'return' | 'only'; /** CI-249: the item (`was`: its title) was split into these item numbers. */ split?: number[]; was?: string; /** CI-249: a reminder to write after this many steps without output. */ remind?: number; /** CI-255: back at an approach that had failed (`approach`, `why`): its cause comes first; or no nearer to the goal (`why`). */ note?: 'circle' | 'stuck' | /** CI-269: the same failure came again (`approach`: its line and how often); its cause comes first. */ 'again' | 'failure' | /** CI-259: a restore point was kept / the agent went back to one (`why`: which, and the files). */ 'kept' | 'wentBack' }
	| { k: 'done'; item: number; evidence: string; coveredBy?: number };

/** UI-190: the final evaluation (from the [eval] block of the final answer; missing parts filled from the steps). */
export interface IFinalEval {
	readonly items: readonly { readonly n: number; readonly check: StepVerdict; readonly why?: string; readonly progress: ProgressLevel; readonly progressWhy?: string; readonly auto?: boolean; /** The answer for this item (the [eval] "conclusion n:" line, else from its evidence: `conclusionAuto`). */ readonly conclusion?: string; readonly conclusionAuto?: boolean }[];
	/** The wrong changes (from the steps, never from the model's words). */
	readonly wrong: readonly { readonly step: number; readonly act: string; readonly why?: string; readonly fixedIn?: number; readonly suspect?: boolean; readonly failed?: boolean }[];
	readonly done: boolean;
	readonly doneWhy?: string;
	readonly doneAuto?: boolean;
	readonly next: { readonly kind: 'done' | 'continue' | 'new'; readonly text?: string; readonly auto?: boolean };
}

/** UI-190: what the gate did in this answer. */
export interface IGateCounts {
	/** Calls sent back (not run) for missing parts. */
	rejected: number;
	/** Turns that gave all parts right after a send-back. */
	complied: number;
	/** Calls run after MAX_GATE_REJECTIONS send-backs, with parts filled in code. */
	capped: number;
}

/** What the user sees (saved with the answer / the card's run; small). */
export interface IIntentTimeline {
	readonly v: 1;
	/** Old saved records only (CI-232: ignored; the labels are always English). */
	readonly zh?: boolean;
	readonly items: IIntentItem[];
	order: number[];
	readonly orderWhy?: string;
	/** The plan could not be read as asked (the request became one item): why, in plain words. */
	readonly planNote?: string;
	/** CI-252: existing tests of changed files that did not run, or failed. */
	testsNotRun?: string[];
	readonly entries: IIntentEntry[];
	/** CI-255: per item of the first plan that was worked on: what was tried for it (the AI Agent card). */
	goals?: IGoalRecord[];
	/** The run ended (the item states are final). */
	ended?: boolean;
	/** UI-257: how many things the user asked for, and how many of them could not be checked (askedFor.ts). Runs from before have none. */
	readonly asked?: { readonly all: number; readonly unseen: number };
	/** UI-190 */
	gate?: IGateCounts;
	final?: IFinalEval;
	/**
	 * UI-196: made at the Standard thinking level (Agent Central): only Reason and Expected are asked for (no Check,
	 * Progress, Decision, no [eval] block), and a one-item plan has no gate. The timeline then shows the short chain.
	 */
	light?: boolean;
}

/** item_done of a call. `also` (CI-249): more items in the same field ("1: ... 2: ..."). */
export interface IItemDone {
	readonly item?: number;
	readonly evidence: string;
	readonly also?: readonly { readonly item: number; readonly evidence: string }[];
}

/** The step fields of one call (all optional). */
export interface IStepFields {
	readonly item?: number;
	readonly why?: string;
	readonly verdict?: StepVerdict;
	readonly verdictWhy?: string;
	/** CI-256: checks that name their steps ("12 met: ...; 13 not: ..."). */
	readonly checks?: readonly { readonly no: number; readonly verdict: StepVerdict; readonly why?: string }[];
	/** item_done: the item and its evidence. */
	readonly done?: IItemDone;
	/** UI-190 */
	readonly expect?: string;
	readonly progress?: { readonly level: ProgressLevel; readonly why?: string; /** CI-249: a new finding the last call gave. */ readonly found?: string };
	readonly decision?: { readonly kind?: DecisionKind; readonly why?: string; readonly fixStep?: number; readonly fixTarget?: string; readonly approach?: string; /** CI-255: cause: the step that shows it. */ readonly step?: number; /** CI-249 */ readonly pieces?: readonly IIntentPlanItem[] };
	/** UI-190: step_why was "same as above" / "same as below" (step_expect may say the same). */
	readonly same?: 'above' | 'below';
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

/** CI-249: the system prompt of the AI Agent card's plan call: small pieces, each with a result and its kind of output. */
export const PIECES_PLAN_SYSTEM_PROMPT = `Before any work, read the user's request and list what they ask for. Reply with JSON only, no other text:
{"items":[{"title":"<what is delivered, short>","done_when":"<one result that can be checked: a file with X exists, a command passes, a question is answered with evidence>","output":"change" or "answer","why_here":"<why at this place in the order and what it reuses from the items before it, one line>"}],"order":[<item numbers in the order to do them>],"order_why":"<one line>","commits":true or false}
Rules:
1. A simple question or a small task is 1 item: do not pad it. Then leave out order, order_why and why_here.
2. Split large work into small pieces, at most ${MAX_PLAN_PIECES} items in all. Each piece delivers one result; the first one already works in a simple form and the next ones add to it. Reading and planning are part of the piece that needs them, not items.
3. output: "change" when files, tickets or templates must be created or edited; "answer" for anything else (findings, a report, something that is only run or checked).
4. Order: put first the item whose result makes the others easier or already covers part of them; it need not be the order the user said them.
5. Add nothing the request does not ask for (no extra features, samples or files). You have not read the files it names: done_when refers to such a file by name instead of guessing what it says.
6. Write titles and lines in the user's language, in plain words.
7. commits: true only when the request or the rules ask you to make git commits. They do not mention it, or forbid it: false.`;

const cut = (t: string, max: number) => t.length > max ? `${t.slice(0, max)}\n... [cut]` : t;

/** The user message of the plan call: the request (and a short context of the conversation before it). */
export function buildPlanRequest(request: string, context: string | undefined, languageRule: string | undefined, rules?: string): string {
	return [
		...(context?.trim() ? ['=== THE CONVERSATION BEFORE (short) ===', cut(context.trim(), 3000), ''] : []),
		'=== THE REQUEST ===',
		cut(String(request ?? '').trim(), 6000),
		// CI-259
		...(rules?.trim() ? ['', '=== THE RULES (how to work; they are no items) ===', cut(rules.trim(), 3000)] : []),
		'',
		`List the items now (JSON only).${languageRule ? ` ${languageRule}` : ''}`
	].join('\n');
}

export function stripThinking(text: string): string {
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
 * item (`fallback`: why). Never fails. `pieces` (CI-249, the AI Agent card): up to MAX_PLAN_PIECES items with their output.
 */
export function parseIntentPlan(reply: string, request: string, pieces = false): { plan: IIntentPlan; fallback?: string } {
	const json = jsonObjectIn(reply);
	if (json && Array.isArray(json.items)) {
		const all = (json.items as unknown[]).map((x): IIntentPlanItem => {
			if (typeof x === 'string') {
				return { title: str(x), doneWhen: '' };
			}
			return planItemOf(x, pieces);
		}).filter(i => i.title);
		const items = pieces ? joinOver(all, MAX_PLAN_PIECES) : all.slice(0, MAX_PLAN_ITEMS);
		if (items.length) {
			const orderWhy = str(json.order_why ?? json.orderWhy);
			return { plan: { ...single({ items, order: validOrder(json.order, items.length), ...(orderWhy ? { orderWhy } : {}) }), ...(pieces && json.commits === true ? { commits: true } : {}) } };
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
		if (items.length >= (pieces ? MAX_PLAN_PIECES : MAX_PLAN_ITEMS)) {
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
	const { title, doneWhen, output } = plan.items[0];
	return { items: [{ title, doneWhen, ...(output ? { output } : {}) }], order: [1] };
}

/** One item of a plan / split reply. `withOutput`: CI-249; a value that is neither "change" nor "answer" is left out. */
function planItemOf(x: unknown, withOutput: boolean): IIntentPlanItem {
	const o = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
	const whyHere = str(o.why_here ?? o.whyHere);
	const said = str(o.output).toLowerCase();
	return { title: str(o.title ?? o.item ?? o.name), doneWhen: str(o.done_when ?? o.doneWhen ?? o.done), ...(whyHere ? { whyHere } : {}), ...(withOutput && (said === 'change' || said === 'answer') ? { output: said } : {}) };
}

/** CI-249: at most `max` items: the rest is joined into the last one (nothing the user asked for is dropped). */
function joinOver(items: readonly IIntentPlanItem[], max: number): readonly IIntentPlanItem[] {
	if (items.length <= max) {
		return items;
	}
	const rest = items.slice(max - 1);
	const output = rest.some(i => i.output === 'change') ? 'change' : rest.every(i => i.output === 'answer') ? 'answer' : undefined;
	return [...items.slice(0, max - 1), { title: rest.map(i => i.title).join('; '), doneWhen: rest.map(i => i.doneWhen).filter(Boolean).join('; '), ...(output ? { output } : {}) }];
}

/** CI-249: the pieces of a "split:" decision ("first page | search box (done when: it filters)"). */
function piecesInText(text: string): IIntentPlanItem[] {
	return text.split('|').map(p => {
		const m = /^([\s\S]*?)\s*\(?\s*done when\s*:?\s*([\s\S]*?)\)?\s*$/i.exec(p);
		return { title: (m ? m[1] : p).trim(), doneWhen: m ? m[2].trim() : '' };
	}).filter(p => p.title);
}

/** CI-249: the final check of a change item without a change. */
const NO_CHANGE_MADE = 'nothing was changed for it';

/** CI-249: whether a change item still has neither a change of its own nor a reason why none was needed. */
export function lacksChange(it: IIntentItem | undefined): boolean {
	return it?.output === 'change' && !it.made?.changes.length && !it.noChange;
}

/** CI-249: whether an item of the run really changed something. */
function anyChange(t: IIntentTimeline): boolean {
	return t.items.some(it => !!it.made?.changes.length);
}

/** CI-249: the reason in "no change needed: <why>" (the words the plan block asks for); undefined: none given. */
export function noChangeReason(text: string | undefined): string | undefined {
	// allow-any-unicode-next-line
	const m = /(?:no changes? (?:is |are |was |were )?needed|(?:无需|不需要)(?:修改|改动|更改))\s*[:：,，\-—]*\s*([\s\S]+)$/i.exec(str(text));
	return m?.[1].trim() || undefined;
}


/** UI-190: the final evaluation block the model ends its answer with (parsed and taken out of the answer). */
export const EVAL_BLOCK_FORMAT = '[eval]\nitem <n>: met|partly|not: <why>; progress: none|little|half|most|done\nconclusion <n>: <the answer for item n, 1-2 sentences>\nlast: met|partly|not: <why about your last call>; progress: <level>\ndone: yes|no: <why>\nnext: done | continue: <what is left> | new direction: <which, why>\n[/eval]';

/** An item as a line for the model: "2. Search box (change; done when: it filters)". */
function planItemLine(n: number, it: IIntentPlanItem): string {
	const notes = [it.output, it.doneWhen ? `done when: ${it.doneWhen}` : ''].filter(Boolean).join('; ');
	return `${n}. ${it.title}${notes ? ` (${notes})` : ''}`;
}

/**
 * The block added to the task the model works on: the plan, the order and how to report each step. Kept short (the
 * same lines each run; the plan status is re-sent with the tool results, see {@link IntentTracker.statusLine}).
 */
export function planBlock(plan: IIntentPlan, light = false, pieces = false): string {
	const lines = ['', '', '=== YOUR PLAN (made from the request; keep to it) ==='];
	plan.items.forEach((it, i) => lines.push(planItemLine(i + 1, it)));
	if (plan.items.length > 1) {
		lines.push(`Order: ${plan.order.join(' → ')}${plan.orderWhy ? ` (${plan.orderWhy})` : ''}`);
	}
	if (light) {
		// UI-196 (Standard): Reason and Expected only; a one-item plan has no gate (the fields are optional)
		lines.push(plan.items.length > 1
			? `Every tool call must carry (a call without them is sent back, not run): ${STEP_FIELDS.item}; ${STEP_FIELDS.why} (the reason, in the user's language); ${STEP_FIELDS.expect} (what it should return). When an item is finished, send ${STEP_FIELDS.done} "<number>: <one-line evidence>".`
			: `Tool calls may carry ${STEP_FIELDS.why} (the reason, in the user's language) and ${STEP_FIELDS.expect} (what it should return).`);
		lines.push(plan.items.length > 1
			? 'Final answer: one conclusion line, then each item by number: its result with specifics, or "not done" and why.'
			: 'Final answer: start with a one-line conclusion.');
		return lines.join('\n');
	}
	// UI-190: the 7-part skeleton; a call without its parts is sent back, not run
	lines.push(`Every tool call must carry (a call without them is sent back, not run): ${STEP_FIELDS.item}; ${STEP_FIELDS.why} (the reason, in the user's language); ${STEP_FIELDS.expect} (what it should return). From the 2nd call on, about the previous call: ${STEP_FIELDS.last} "met|partly|not: <why>" (met only if what its ${STEP_FIELDS.expect} said came back; that it ran is not enough), ${STEP_FIELDS.progress} "none|little|half|most|done: <why>", ${STEP_FIELDS.decision} "continue: <why>" or "fix <step number>: <why that step was wrong>" (this call fixes it) or "change: <new approach>, <why>". Steps are numbered by your calls that ran, from 1. When an item is finished, send ${STEP_FIELDS.done} "<number>: <one-line evidence>"; an item already covered by an earlier one may be marked done at once. Calls with one purpose (e.g. reading several files) may send ${STEP_FIELDS.why} and ${STEP_FIELDS.expect} "same as above" after the first one, which gives them in full (same item, at most ${MAX_GROUP_CALLS} calls, never on a change; their check comes once on the next turn).`);
	if (pieces) {
		// CI-249
		lines.push([
			...(plan.items.some(i => i.output === 'change') ? [`A "change" item needs a real change of a file, ticket or template. If none is needed, or another item's change covers it, say so: ${STEP_FIELDS.done} "<number>: no change needed: <why>".`] : []),
			...(plan.items.some(i => i.output === 'answer') ? [`On an "answer" item, end ${STEP_FIELDS.progress} with "; found: <new fact, where>" when the call gave one.`] : []),
			`If an item is too large: ${STEP_FIELDS.decision} "split: <piece> | <piece>".`
		].join(' '));
	}
	lines.push(plan.items.length > 1
		? 'Final answer: one conclusion line, then each item by number: its result with specifics, or "not done" and why.'
		: 'Final answer: start with a one-line conclusion.');
	lines.push(`End the final answer with:\n${EVAL_BLOCK_FORMAT}`);
	return lines.join('\n');
}

// ---------------------------------------------------------------------------------------------------------------------
// Step fields

// CI-218: names and types only (they are in every tool's schema); the plan block of the task explains each in full
const FIELD_SCHEMA: Readonly<Record<string, object>> = {
	[STEP_FIELDS.item]: { type: 'integer' },
	[STEP_FIELDS.why]: { type: 'string' },
	[STEP_FIELDS.expect]: { type: 'string' },
	[STEP_FIELDS.last]: { type: 'string' },
	[STEP_FIELDS.progress]: { type: 'string' },
	[STEP_FIELDS.decision]: { type: 'string' },
	[STEP_FIELDS.done]: { type: 'string' }
};
/** UI-190: listed as required in the schemas (some providers honour it; the gate enforces it anyway). */
const REQUIRED_FIELDS: readonly string[] = [STEP_FIELDS.why, STEP_FIELDS.expect];
/** UI-196: the step fields of the Standard thinking level (no Check, Progress, Decision). */
export const LIGHT_STEP_FIELDS: readonly string[] = [STEP_FIELDS.item, STEP_FIELDS.why, STEP_FIELDS.expect, STEP_FIELDS.done];

/**
 * A tool's schema with the step fields added as optional properties (a field the tool already has is left as it is
 * and not added); step_why and step_expect are added to `required`. `added`: the fields added (only those are taken
 * out of a call).
 */
export function withStepFields(schema: object | undefined, only?: { readonly fields: readonly string[]; readonly required: boolean }): { schema: object; added: string[] } {
	const s = (schema ?? { type: 'object', properties: {} }) as { type?: unknown; properties?: Record<string, unknown>; required?: unknown };
	if (s.type !== undefined && s.type !== 'object') {
		return { schema: schema ?? s, added: [] };
	}
	const props = { ...(s.properties ?? {}) };
	const added: string[] = [];
	for (const [name, def] of Object.entries(FIELD_SCHEMA)) {
		// UI-196: the Standard level adds only its fields
		if (only && !only.fields.includes(name)) {
			continue;
		}
		if (!Object.prototype.hasOwnProperty.call(props, name)) {
			props[name] = def;
			added.push(name);
		}
	}
	const required = [...(Array.isArray(s.required) ? s.required as string[] : []), ...(only && !only.required ? [] : REQUIRED_FIELDS.filter(f => added.includes(f)))];
	return { schema: { ...s, type: 'object', properties: props, ...(required.length ? { required } : {}) }, added };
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

/** UI-190: a progress text ("half: found the cause", "none", "most - 2 of 3 read") as a coarse level and its reason. */
export function parseProgress(value: unknown): { level?: ProgressLevel; why?: string; found?: string } {
	// CI-249: "little: read the limits; found: the limit is 20 (approachChange.ts)"
	// allow-any-unicode-next-line
	const f = /(?:^|[\s;；,，.。(])found\s*[:：]\s*([\s\S]+)$/i.exec(str(value));
	const found = f && !/^(?:nothing|none|no|n\/a)\b/i.test(f[1]) ? f[1].trim() : undefined;
	// allow-any-unicode-next-line
	const rest = parseProgressLevel(f ? str(value).slice(0, f.index).replace(/[\s;；,，]+$/, '') : str(value));
	return found ? { level: 'little', ...rest, found } : rest;
}

function parseProgressLevel(value: string): { level?: ProgressLevel; why?: string } {
	// allow-any-unicode-next-line
	const t = value.replace(/^\s*(?:progress|进度|进展)\s*[:：]\s*/i, '');
	if (!t) {
		return {};
	}
	const words: [ProgressLevel, RegExp][] = [
		// allow-any-unicode-next-line
		['back', /^(went back(?:wards)?|backwards?|back|倒退了?|后退了?|退步)/i],
		// allow-any-unicode-next-line
		['none', /^(none|no progress|no|nothing|zero|0%?|无进展|没有进展|没进展|无|没有)/i],
		// allow-any-unicode-next-line
		['little', /^(a little|little|some|small|slight|一点|少量|一些|少许|小)/i],
		// allow-any-unicode-next-line
		['half', /^(about half|half|50%|一半|约一半|过半)/i],
		// allow-any-unicode-next-line
		['most', /^(mostly|most|almost|大部分|大半|多数|基本)/i],
		// allow-any-unicode-next-line
		['done', /^(done|complete|completed|all|full|100%|完成|全部|已完成)/i]
	];
	for (const [level, re] of words) {
		const m = re.exec(t);
		if (m) {
			// allow-any-unicode-next-line
			const why = t.slice(m[0].length).replace(/^[\s:：\-—,，.;；]+/, '').trim();
			return { level, ...(why ? { why } : {}) };
		}
	}
	return { level: 'forward', why: t };
}

// allow-any-unicode-next-line
/**
 * UI-190: a decision text as its kind and parts: "continue: why", "fix 3: why it was wrong" ("fix step 3", "fix a.ts:
 * why"), "change: new approach, because why" (and the same words in Chinese). Anything else is a reason without a kind.
 */
export function parseDecision(value: unknown): { kind?: DecisionKind; why?: string; fixStep?: number; fixTarget?: string; approach?: string; step?: number; pieces?: IIntentPlanItem[] } {
	const t = str(value);
	if (!t) {
		return {};
	}
	// allow-any-unicode-next-line
	const sep = /^[\s:：\-—,，.;；]+/;
	// allow-any-unicode-next-line
	const cont = /^\s*["'`]?(continue|go on|keep going|keep|proceed|继续)["'`]?([\s\S]*)$/i.exec(t);
	if (cont) {
		const why = cont[2].replace(sep, '').trim();
		return { kind: 'continue', ...(why ? { why } : {}) };
	}
	// CI-249: "split: first piece | second piece"
	// allow-any-unicode-next-line
	const split = /^\s*["'`]?split["'`]?\s*[:：]\s*([\s\S]*)$/i.exec(t);
	const pieces = split ? piecesInText(split[1]) : [];
	if (split && pieces.length > 1) {
		return { kind: 'split', approach: split[1].trim(), pieces };
	}
	// allow-any-unicode-next-line
	const fix = /^\s*["'`]?(fix|fixing|repair|undo|correct|修正|修复|撤销)["'`]?\s*(?:step\s*|第\s*)?#?(\d+)?\s*(?:步)?([\s\S]*)$/i.exec(t);
	if (fix) {
		let rest = fix[3].replace(sep, '').trim();
		let fixTarget: string | undefined;
		if (!fix[2]) {
			// "fix a.ts: why": the name before the first colon is what is fixed
			// allow-any-unicode-next-line
			const named = /^([^\s:：]+)\s*[:：]\s*([\s\S]*)$/.exec(rest);
			if (named) {
				fixTarget = named[1];
				rest = named[2].trim();
			}
		}
		return { kind: 'fix', ...(fix[2] ? { fixStep: Number(fix[2]) } : {}), ...(fixTarget ? { fixTarget } : {}), ...(rest ? { why: rest } : {}) };
	}
	// allow-any-unicode-next-line
	const change = /^\s*["'`]?(change direction|change approach|change|new direction|new approach|re-?plan|switch|换方向|换做法|换思路|重新规划)["'`]?([\s\S]*)$/i.exec(t);
	if (change) {
		const rest = change[2].replace(sep, '').trim();
		// allow-any-unicode-next-line
		const m = /^([\s\S]*?)[,，;；.。]?\s*(?:\bbecause\b|\bsince\b|\bwhy:|因为|理由[:：]?)\s*([\s\S]+)$/i.exec(rest);
		const approach = (m ? m[1] : rest).trim();
		const why = m?.[2].trim();
		return { kind: 'change', ...(approach ? { approach } : {}), ...(why ? { why } : {}) };
	}
	// CI-255: "diagnose: what the check will show", "cause: the cause, shown by step 12"
	const cause = /^\s*["'`]?(diagnose|cause)["'`]?\s*[:\uFF1A]\s*([\s\S]+)$/i.exec(t);
	if (cause) {
		const kind = cause[1].toLowerCase() as 'diagnose' | 'cause';
		const shown = kind === 'cause' ? /\bstep\s*#?(\d+)/i.exec(cause[2]) : null;
		return { kind, why: cause[2].trim(), ...(shown ? { step: Number(shown[1]) } : {}) };
	}
	return { why: t };
}

/** item_done ("2: the log lists 5 runs", 2, true; several: "1: ...\n2: ..." or "1: ...; 2: ...") as the item and its evidence. */
export function parseItemDone(value: unknown): IItemDone | undefined {
	if (value === undefined || value === null || value === false || value === '') {
		return undefined;
	}
	if (value === true) {
		return { evidence: '' };
	}
	if (typeof value === 'number') {
		return Number.isInteger(value) ? { item: value, evidence: '' } : undefined;
	}
	// the line ends stay: they part the items
	const t = typeof value === 'string' ? value.trim() : str(value);
	if (!t) {
		return undefined;
	}
	// allow-any-unicode-next-line
	const m = /^\s*(?:item\s*)?#?(\d+)\s*(?:[:：\-—,，.]\s*|\s+|$)([\s\S]*)$/i.exec(t);
	if (!m) {
		return { evidence: str(t) };
	}
	// CI-249: the next items, each at the start of a line or after a ";", with a higher number
	// allow-any-unicode-next-line
	const parts = m[2].split(/(?:\n|[;；])\s*(?:item\s*)?#?(?=\d{1,2}\s*[:：])/i);
	const also: { item: number; evidence: string }[] = [];
	let evidence = str(parts[0]);
	let last = Number(m[1]);
	for (const p of parts.slice(1)) {
		// allow-any-unicode-next-line
		const next = /^(\d{1,2})\s*[:：]\s*([\s\S]*)$/.exec(p)!;
		if (Number(next[1]) > last) {
			last = Number(next[1]);
			also.push({ item: last, evidence: str(next[2]) });
		} else if (also.length) {
			also[also.length - 1].evidence += `; ${str(p)}`;
		} else {
			evidence += `; ${str(p)}`;
		}
	}
	return { item: Number(m[1]), evidence, ...(also.length ? { also } : {}) };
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
	const rawWhy = str(raw[STEP_FIELDS.why]);
	const rawExpect = str(raw[STEP_FIELDS.expect]);
	// UI-190: "same as above / below" is no reason of its own (the gate checks where it may be used)
	const same: 'above' | 'below' | undefined = SAME_ABOVE.test(rawWhy) ? 'above' : SAME_BELOW.test(rawWhy) ? 'below' : undefined;
	const why = same ? '' : rawWhy;
	const expect = same && (SAME_ABOVE.test(rawExpect) || SAME_BELOW.test(rawExpect) || !rawExpect) ? '' : rawExpect;
	const checks = parseStepChecks(raw[STEP_FIELDS.last]);
	const last = checks.length ? {} : parseVerdict(raw[STEP_FIELDS.last]);
	const progress = parseProgress(raw[STEP_FIELDS.progress]);
	const decision = parseDecision(raw[STEP_FIELDS.decision]);
	const done = parseItemDone(raw[STEP_FIELDS.done]);
	const fields: IStepFields = {
		...(Number.isInteger(itemNum) && itemNum > 0 ? { item: itemNum } : {}),
		...(why ? { why } : {}),
		...(last.verdict ? { verdict: last.verdict } : {}),
		...(last.why ? { verdictWhy: last.why } : {}),
		...(checks.length ? { checks } : {}),
		...(done ? { done } : {}),
		...(expect ? { expect } : {}),
		...(progress.level ? { progress: { level: progress.level, ...(progress.why ? { why: progress.why } : {}), ...(progress.found ? { found: progress.found } : {}) } } : {}),
		...(decision.kind || decision.why ? { decision } : {}),
		...(same ? { same } : {})
	};
	return { args: rest, fields, had: Object.keys(raw).length > 0 };
}

// ---------------------------------------------------------------------------------------------------------------------
// UI-190: what code writes about a step (Action, Result, the changed target)

const shortTool = (tool: string) => String(tool ?? '').replace(/^anyagent_/, '');
const clip = (t: string, max: number) => t.length > max ? `${t.slice(0, max - 3)}...` : t;
const baseName = (p: unknown): string => {
	const s = typeof p === 'string' ? p.trim() : '';
	return s ? (s.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || s) : '';
};
const ticketOf = (args: Record<string, unknown>): string => baseName(args.ticket_id ?? args.ticket ?? args.ticketId);
const fieldNames = (updates: unknown): string[] => updates && typeof updates === 'object' && !Array.isArray(updates) ? Object.keys(updates as object).map(k => k.split('/').filter(Boolean).pop() ?? k) : [];

/** UI-190: whether a tool changes something (write / edit / create / delete / update ...; running is not a change). */
export function isChangeTool(tool: string): boolean {
	return /(^|_)(write|edit|copy|update|create|delete|move|save|generate|toggle|manage|add|remove|rename|set|operate)(_|$)/.test(shortTool(tool));
}

/** UI-190: what a change call changes, as "<kind>:<name>" (the same target twice means the same thing changed). */
export function changeTarget(tool: string, args: Record<string, unknown>): string | undefined {
	const p = args.path ?? args.file_path ?? args.file ?? args.to_path;
	if (typeof p === 'string' && p.trim()) {
		return `file:${p.trim()}`;
	}
	const t = ticketOf(args);
	if (t) {
		return `ticket:${t}`;
	}
	const id = str(args.template_id ?? args.type_id ?? args.module_id ?? args.workflow_id ?? args.id ?? args.name ?? args.title);
	return id ? `${shortTool(tool)}:${id}` : undefined;
}

/** The shown name of a change target ("a.ts", "ticket U1-0003"). */
function targetLabel(target: string): string {
	const i = target.indexOf(':');
	const kind = target.slice(0, i);
	const name = target.slice(i + 1);
	return kind === 'file' ? baseName(name) : kind === 'ticket' ? `ticket ${name}` : name;
}

/**
 * UI-190: the Action line of a step: what was done, from the tool and its arguments ("Read a.ts lines 10-40",
 * "Searched files for "agentFolders"", "Updated ticket U1-0003 (Status)"). Never the raw arguments.
 */
export function actionText(tool: string, args: Record<string, unknown>): string {
	const a = args ?? {};
	const f = baseName(a.path ?? a.file_path ?? a.file);
	const id = ticketOf(a);
	const q = (v: unknown) => `"${clip(str(v), 60)}"`;
	const name = shortTool(tool);
	switch (name) {
		case 'read_file': {
			const s = Number(a.start_line);
			const e = Number(a.end_line);
			if (str(a.symbol)) {
				return `Read ${str(a.symbol)} in ${f}`;
			}
			if (s > 0 && e > 0) {
				return `Read ${f} lines ${s}-${e}`;
			}
			return s > 0 ? `Read ${f} from line ${s}` : `Read ${f}`;
		}
		case 'look_at_image': return `Looked at the picture ${f}`;
		case 'search_files': return `Searched files for ${q(a.query)}`;
		case 'list_files': return `Listed the files in ${baseName(a.folder) || 'the folder'}`;
		case 'write_file': return `Wrote ${f}`;
		case 'edit_file': return `Edited ${f}`;
		case 'copy_lines': return `${isTrue(a.move) ? 'Moved' : 'Copied'} lines ${Number(a.from_line)}-${Number(a.to_line)} of ${baseName(a.from_path)}${a.from_path === a.to_path ? '' : ` to ${baseName(a.to_path)}`}`;
		case 'delete_file': return `Deleted ${f}`;
		case 'file_outline': return `Read the outline of ${f}`;
		case 'find_symbol': return `Looked up ${q(a.name ?? a.symbol ?? a.query)}`;
		case 'project_map': return 'Looked at the project map';
		case 'get_ticket_data': return `Read ticket ${id}`;
		case 'get_ticket_history': return `Read the history of ticket ${id}`;
		case 'update_ticket': {
			const fields = fieldNames(a.updates);
			return `Updated ticket ${id}${fields.length ? ` (${fields.join(', ')})` : ''}`;
		}
		case 'create_ticket': return `Created ticket ${q(a.title)}`;
		case 'delete_ticket': return `Deleted ticket ${id}`;
		case 'move_ticket': return `Moved ticket ${id}`;
		case 'run_ticket': return `Ran ticket ${id}`;
		case 'read_run_log': return `Read the run log of ${id || 'the ticket'}`;
		case 'run_command': return `Ran the command ${q(a.command ?? a.cmd)}`;
		case 'restore_points': return a.action === 'restore' ? `${WENT_BACK}${str(a.point)}` : a.action === 'compare' ? `Compared ${f || 'the files'} with restore point ${str(a.point)}` : 'Looked at the restore points';
		case 'edit_components': return `Changed the cards of ticket ${id}`;
	}
	const words = name.replace(/_/g, ' ');
	const main = f || id || str(a.query ?? a.name ?? a.type ?? a.component_type ?? a.id ?? a.title ?? a.workspace_id);
	return `${words.charAt(0).toUpperCase()}${words.slice(1)}${main ? ` (${clip(main, 60)})` : ''}`;
}

/** CI-259: the Action of a step that put files back. */
const WENT_BACK = 'Went back to restore point ';

/** The Result of a step whose call was a repeat of an earlier read. */
const SKIPPED_STEP_RESULT = 'Skipped: the same as an earlier call';

/**
 * UI-190: the Result of a step in one plain sentence, made from the tool result: failed and why, or what came back
 * (counts, names); never the raw JSON.
 */
export function resultSentence(text: string, state: IntentStepState): string {
	if (state === 'blocked') {
		// CI-246: a skipped repeat is no refusal; a refused call says why
		return !text || text.startsWith(SKIPPED_READ_START) ? SKIPPED_STEP_RESULT : resultSentence(text, 'failed').replace(/^Failed: /, '');
	}
	const t = String(text ?? '').trim();
	let json: unknown;
	if (/^[[{]/.test(t)) {
		try { json = JSON.parse(t); } catch { /* not JSON */ }
	}
	const o = json && typeof json === 'object' && !Array.isArray(json) ? json as Record<string, unknown> : undefined;
	const firstLine = (s: string) => clip(s.split('\n').map(l => l.trim()).find(l => l) ?? '', 140);
	if (state === 'failed' || o?.success === false) {
		const err = str(o?.error ?? o?.message ?? o?.reason) || firstLine(t.replace(/^Tool execution error:\s*/i, ''));
		return `Failed${err ? `: ${clip(err, 140)}` : ''}`;
	}
	const ok = 'OK';
	if (Array.isArray(json)) {
		return `${ok}: ${json.length} entries`;
	}
	if (o) {
		const data = o.data && typeof o.data === 'object' && !Array.isArray(o.data) ? o.data as Record<string, unknown> : o;
		const parts: string[] = [];
		for (const [k, v] of Object.entries(data)) {
			if (parts.length >= 4) {
				break;
			}
			if (Array.isArray(v)) {
				parts.push(`${v.length} ${k}`);
			} else if (typeof v === 'number' && /count|total|matches|lines|size|steps|runs/i.test(k)) {
				parts.push(`${k} ${v}`);
			} else if (typeof v === 'string' && v.trim() && v.length <= 80 && /^(title|name|ticket_id|id|path|status|state|message|result)$/i.test(k)) {
				parts.push(`${k} "${clip(v.trim(), 60)}"`);
			}
		}
		return parts.length ? `${ok}: ${parts.join(', ')}` : ok;
	}
	const lines = t.split('\n').filter(l => l.trim());
	if (!lines.length) {
		return 'Nothing came back';
	}
	const numbered = lines.filter(l => /^\s*\d+:\s/.test(l)).length;
	if (numbered >= Math.max(1, lines.length / 2)) {
		return `Got ${numbered} line${numbered === 1 ? '' : 's'}`;
	}
	const matches = lines.filter(l => /^[^:\n]+:\d+:/.test(l)).length;
	if (matches >= Math.max(1, lines.length / 2)) {
		return `Found ${matches} match${matches === 1 ? '' : 'es'}`;
	}
	return `Got ${lines.length} line${lines.length === 1 ? '' : 's'}: "${clip(lines[0].trim(), 100)}"`;
}

// ---------------------------------------------------------------------------------------------------------------------
// UI-190: the final evaluation block

/** The [eval] blocks of an answer (a new expression each time: it is global). */
const evalBlocks = () => /\[eval\]([\s\S]*?)(?:\[\/eval\]|$)/gi;

/** The answer without its [eval] blocks (what the user reads). */
export function stripFinalEval(text: string): string {
	const t = String(text ?? '');
	return /\[eval\]/i.test(t) ? t.replace(evalBlocks(), '').replace(/\n{3,}/g, '\n\n').trim() : t;
}

/** What the model's [eval] block said (each part optional). */
export interface IParsedEval {
	readonly items: Map<number, { verdict?: StepVerdict; why?: string; progress?: ProgressLevel; progressWhy?: string; conclusion?: string }>;
	readonly last?: { verdict?: StepVerdict; why?: string; progress?: ProgressLevel; progressWhy?: string; /** CI-249 */ found?: string };
	readonly done?: { yes: boolean; why?: string };
	readonly next?: { kind: 'done' | 'continue' | 'new'; text?: string };
}

/** The last [eval] block of an answer (undefined when there is none). */
export function parseFinalEval(text: string): IParsedEval | undefined {
	const blocks = [...String(text ?? '').matchAll(evalBlocks())];
	if (!blocks.length) {
		return undefined;
	}
	const items = new Map<number, { verdict?: StepVerdict; why?: string; progress?: ProgressLevel; progressWhy?: string; conclusion?: string }>();
	let last: IParsedEval['last'];
	let done: IParsedEval['done'];
	let next: IParsedEval['next'];
	const checkAndProgress = (rest: string) => {
		// allow-any-unicode-next-line
		const [check, prog] = rest.split(/[;；]\s*(?=(?:progress|进度|进展)\s*[:：])/i);
		const v = parseVerdict(check);
		const p = parseProgress(prog ?? '');
		return { ...(v.verdict ? { verdict: v.verdict } : {}), ...(v.why ? { why: v.why } : {}), ...(p.level ? { progress: p.level } : {}), ...(p.why ? { progressWhy: p.why } : {}), ...(p.found ? { found: p.found } : {}) };
	};
	for (const raw of blocks[blocks.length - 1][1].split('\n')) {
		const line = raw.replace(/^[\s\-*]+/, '').trim();
		// allow-any-unicode-next-line
		let m = /^(?:item\s*#?(\d+)|第\s*(\d+)\s*项)\s*[:：]\s*([\s\S]*)$/i.exec(line);
		if (m) {
			const n = Number(m[1] ?? m[2]);
			items.set(n, { ...items.get(n), ...checkAndProgress(m[3]) });
			continue;
		}
		// UI-190: the answer for one item ("conclusion 2: ...")
		// allow-any-unicode-next-line
		m = /^(?:conclusion\s*#?(\d+)|结论\s*(\d+)|第\s*(\d+)\s*项结论)\s*[:：]\s*([\s\S]*)$/i.exec(line);
		if (m) {
			const n = Number(m[1] ?? m[2] ?? m[3]);
			if (m[4].trim()) {
				items.set(n, { ...items.get(n), conclusion: m[4].trim() });
			}
			continue;
		}
		// allow-any-unicode-next-line
		m = /^(?:last(?: step| call)?|最后一步)\s*[:：]\s*([\s\S]*)$/i.exec(line);
		if (m) {
			last = checkAndProgress(m[1]);
			continue;
		}
		// allow-any-unicode-next-line
		m = /^(?:done|完成)\s*[:：]\s*(yes|no|是|否|完成|未完成|没有)\s*(?:[:：\-—,，.;；]\s*)?([\s\S]*)$/i.exec(line);
		if (m) {
			// allow-any-unicode-next-line
			done = { yes: /^(yes|是|完成)$/i.test(m[1]), ...(m[2].trim() ? { why: m[2].trim() } : {}) };
			continue;
		}
		// allow-any-unicode-next-line
		m = /^(?:next|下一步)\s*[:：]\s*([\s\S]*)$/i.exec(line);
		if (m) {
			const d = parseDecision(m[1]);
			const textOf = (s: string | undefined) => s?.trim() || undefined;
			// allow-any-unicode-next-line
			if (/^\s*(done|nothing|完成|结束)\b/i.test(m[1]) || /^\s*(done|nothing|完成|结束)\s*$/i.test(m[1])) {
				next = { kind: 'done' };
			} else if (d.kind === 'continue') {
				next = { kind: 'continue', ...(textOf(d.why) ? { text: d.why } : {}) };
			} else if (d.kind === 'change') {
				const text = [d.approach, d.why].filter(Boolean).join(', ');
				next = { kind: 'new', ...(text ? { text } : {}) };
			} else {
				next = { kind: 'continue', ...(textOf(m[1]) ? { text: m[1].trim() } : {}) };
			}
		}
	}
	return { items, ...(last ? { last } : {}), ...(done ? { done } : {}), ...(next ? { next } : {}) };
}

// ---------------------------------------------------------------------------------------------------------------------
// Re-plan call

/** The system prompt of the re-plan call (one model call, no tools). */
export const REPLAN_SYSTEM_PROMPT = `You check one item of a plan whose steps are not working. You get the user's request word for word (stay with what it asks), the plan, the item and what was tried for it with the results. Decide one of:
- "new_approach": a different way to do the item (not what was tried), with the reason it should work;
- "answer": the item should be answered now with what is known.
Reply with JSON only: {"decision":"new_approach" or "answer","approach":"<one sentence>","why":"<one sentence>","order":[<the item numbers still to do, in the order to do them; optional>]}
Write approach and why in the user's language, in plain words.`;

/** CI-249: the AI Agent card's re-plan call: an item may also be split. */
export const PIECES_REPLAN_SYSTEM_PROMPT = REPLAN_SYSTEM_PROMPT
	.replace('known.\nReply', `known;\n- "split": the item is too large: 2 to ${MAX_SPLIT_PIECES} smaller pieces of it instead, each with one result that can be checked, the first one the simplest that works.\nReply`)
	.replace('or "answer","approach"', 'or "answer" or "split","approach"')
	.replace('; optional>]}', '; optional>],"pieces":[{"title":"...","done_when":"...","output":"change" or "answer"}] (split only)}')
	// a real run was sent the wrong way by a re-plan that made up how the code had to behave
	+ '\nYou have not seen the files: do not state how something must behave. Say which file to read or what to print to find out, then what to do.';

export interface IReplanDecision {
	readonly answerNow: boolean;
	readonly approach: string;
	readonly why: string;
	readonly order?: number[];
	/** CI-249: the pieces the item is split into. */
	readonly pieces?: readonly IIntentPlanItem[];
}

/** CI-247: what a re-plan of an AI Agent card's item also gets. */
export interface IReplanExtra {
	/** The calls that were repeated and brought nothing new. */
	readonly repeated?: readonly string[];
	/** The second round of the item: everything already tried, instead of the newest steps. */
	readonly allTried?: readonly string[];
}

/** The user message of the re-plan call. */
export function buildReplanRequest(request: string, timeline: IIntentTimeline, item: number, trigger: string, languageRule: string | undefined, extra?: IReplanExtra): string {
	const it = timeline.items.find(i => i.n === item);
	const tried = timeline.entries.filter(e => e.item === item && e.k !== 'done' && !(e.k === 'replan' && (e.split || e.remind || e.note))).map(e => e.k === 'step'
		? `- ${e.tool}${e.why ? `: ${e.why}` : ''} -> ${e.state === 'failed' ? 'failed' : e.state === 'blocked' ? 'not run (repeat)' : 'ran'}${e.verdict ? `, verdict ${stepVerdict(e)}${e.verdictWhy ? ` (${e.verdictWhy})` : ''}` : ''}`
		: `- changed approach: ${e.k === 'replan' ? e.approach : ''}`);
	// CI-255: what was tried for the whole goal, not only the newest steps of this piece
	const goal = timeline.goals?.find(g => g.n === (it?.goal ?? item));
	const goalLines = goal ? [
		...(it?.first ? [`It is a part of: ${it.first.title}${it.first.doneWhen ? ` (done when: ${it.first.doneWhen})` : ''}. That stays the goal.`] : []),
		...(goal.approaches.length ? [approachesText(goal), 'A new approach is none of the failed ones.'] : [])
	] : [];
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
		...goalLines,
		// CI-249
		...(extra && it?.output === 'change' ? [`Its output is a change. Made so far: ${it.made?.changes.length ? it.made.changes.slice(-10).join(', ') : 'nothing'}.`] : []),
		...(extra?.repeated?.length ? ['These calls were repeated and brought nothing new:', ...extra.repeated.map(r => `- ${r}`)] : []),
		extra?.allTried ? 'Everything already tried (oldest first):' : 'What was tried (oldest first):',
		...(extra?.allTried ? extra.allTried.map(l => `- ${l}`) : tried.length ? tried.slice(-12) : ['- (nothing yet)']),
		'',
		...(extra?.allTried ? ['This is the last round for this item: decide "new_approach" with a fresh approach that is none of the above.', '']
			: extra ? ['Decide "answer" only when the item is really finished or fully answered by what is known; work that is still to be done needs a "new_approach".', ''] : []),
		`Decide now (JSON only).${languageRule ? ` ${languageRule}` : ''}`
	].join('\n');
}

/** The re-plan reply (JSON, else its text as the new approach; an empty reply: answer with what is known). */
export function parseReplan(reply: string): IReplanDecision {
	const json = jsonObjectIn(reply);
	if (json) {
		const decision = str(json.decision).toLowerCase();
		const order = Array.isArray(json.order) ? (json.order as unknown[]).map(Number).filter(n => Number.isInteger(n) && n > 0) : undefined;
		// CI-249
		const pieces = decision.startsWith('split') && Array.isArray(json.pieces) ? (json.pieces as unknown[]).map(p => typeof p === 'string' ? { title: str(p), doneWhen: '' } : planItemOf(p, true)).filter(p => p.title) : [];
		return { answerNow: decision.startsWith('answer'), approach: str(json.approach), why: str(json.why), ...(order?.length ? { order } : {}), ...(pieces.length > 1 ? { pieces } : {}) };
	}
	const text = stripThinking(reply).replace(/\s+/g, ' ').trim();
	return text ? { answerNow: false, approach: text.length > 300 ? `${text.slice(0, 297)}...` : text, why: '' } : { answerNow: true, approach: '', why: 'The re-plan call wrote nothing.' };
}


// ---------------------------------------------------------------------------------------------------------------------
// CI-247: the plan a stopped run leaves for Continue

/** One item of a saved plan. */
export interface IIntentResumeItem extends IIntentPlanItem {
	readonly state: 'open' | 'aside' | 'done' | 'answered';
	readonly evidence?: string;
	/** The round it is in and the changes of approach used in that round. */
	readonly round: number;
	readonly changes: number;
	/** What was tried for it, one line each (oldest first). */
	readonly tried: readonly string[];
	/** CI-249 */
	readonly made?: IItemMade;
	readonly noChange?: string;
	/** CI-252 */
	readonly unchecked?: string;
	readonly leftOut?: readonly string[];
	/** CI-255 */
	readonly first?: IFirstGoal;
	readonly goal?: number;
}

/** The plan of a run that did not finish. `forRequest`: the request it was made from (another request gets a new plan; undefined: read from a record before CI-247). */
export interface IIntentResume {
	readonly v: 1;
	readonly forRequest?: number;
	readonly items: readonly IIntentResumeItem[];
	readonly order: readonly number[];
	readonly orderWhy?: string;
	/** CI-255: what was tried per goal, and its counts. */
	readonly goals?: readonly IGoalRecord[];
	/** CI-259 */
	readonly commits?: boolean;
}

/** At most this many lines of what was tried are kept per item, each cut to MAX_TRIED_CHARS. */
const MAX_TRIED_LINES = 30;
const MAX_TRIED_CHARS = 300;
/** CI-249: at most this many names / findings are kept per item, each cut to MAX_MADE_CHARS. */
const MAX_MADE = 40;
const MAX_MADE_CHARS = 200;

/** A saved plan (undefined when it is not a usable one). */
export function readIntentResume(value: unknown): IIntentResume | undefined {
	const r = value as Partial<IIntentResume> | undefined;
	if (!r || typeof r !== 'object' || r.v !== 1 || !Array.isArray(r.items) || !r.items.length || r.items.length > MAX_RUN_PIECES + 1) {
		return undefined;
	}
	const count = (v: unknown, min: number, max: number) => Math.min(max, Math.max(min, Math.floor(Number(v)) || min));
	const items: IIntentResumeItem[] = [];
	for (const it of r.items as Partial<IIntentResumeItem>[]) {
		if (!it || typeof it.title !== 'string' || !it.title) {
			return undefined;
		}
		items.push({
			title: it.title, doneWhen: str(it.doneWhen), ...(it.whyHere ? { whyHere: str(it.whyHere) } : {}),
			state: it.state === 'aside' || it.state === 'done' || it.state === 'answered' ? it.state : 'open',
			...(it.evidence ? { evidence: str(it.evidence) } : {}),
			round: count(it.round, 1, PLAN_ROUNDS), changes: count(it.changes, 0, MAX_REPLANS_PER_ITEM),
			tried: Array.isArray(it.tried) ? it.tried.map(str).filter(Boolean).slice(-MAX_TRIED_LINES) : [],
			// CI-249
			...outputFields(it, str),
			...firstOf(it, str)
		});
	}
	const goals = readGoals(r.goals);
	return { v: 1, ...(typeof r.forRequest === 'number' ? { forRequest: r.forRequest } : {}), items, order: validOrder(r.order, items.length), ...(r.orderWhy ? { orderWhy: str(r.orderWhy) } : {}), ...(goals ? { goals } : {}), ...(r.commits === true ? { commits: true } : {}) };
}

/** CI-255: the first title and done-when of a piece, copied. */
function firstOf(it: Pick<Partial<IIntentResumeItem>, 'first' | 'goal'>, f: (text: string) => string = t => t): { first?: IFirstGoal; goal?: number } {
	return it.first && typeof it.first.title === 'string' && Number.isInteger(it.goal) ? { first: { title: f(it.first.title), doneWhen: f(it.first.doneWhen ?? '') }, goal: it.goal } : {};
}

/** CI-249: the output fields of an item, copied (`f`: applied to each text); empty for a plan without them. */
function outputFields(it: Pick<Partial<IIntentResumeItem>, 'output' | 'made' | 'noChange' | 'unchecked' | 'leftOut'>, f: (text: string) => string = t => t): { output?: ItemOutput; made?: IItemMade; noChange?: string; unchecked?: string; leftOut?: string[] } {
	const list = (v: unknown): string[] => Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').map(f).slice(-MAX_MADE) : [];
	return {
		...(it.output === 'change' || it.output === 'answer' ? { output: it.output } : {}),
		...(it.made && typeof it.made === 'object' ? { made: { changes: list(it.made.changes), checks: list(it.made.checks), found: list(it.made.found) } } : {}),
		...(typeof it.noChange === 'string' && it.noChange ? { noChange: f(it.noChange) } : {}),
		// CI-252
		...(typeof it.unchecked === 'string' && it.unchecked ? { unchecked: f(it.unchecked) } : {}),
		...(list(it.leftOut).length ? { leftOut: list(it.leftOut) } : {})
	};
}

/** The saved plan with `f` applied to its texts (secrets are masked before it is saved). */
export function mapIntentResume(r: IIntentResume, f: (text: string) => string): IIntentResume {
	return { ...r, items: r.items.map(it => ({ ...it, title: f(it.title), doneWhen: f(it.doneWhen), ...(it.whyHere ? { whyHere: f(it.whyHere) } : {}), ...(it.evidence ? { evidence: f(it.evidence) } : {}), tried: it.tried.map(f), ...outputFields(it, f), ...firstOf(it, f) })), ...(r.orderWhy ? { orderWhy: f(r.orderWhy) } : {}), ...(r.goals ? { goals: mapGoals(r.goals, f) } : {}) };
}

/** Where a saved plan stands, for the task of the next round (after {@link planBlock}). */
export function resumedPlanBlock(r: IIntentResume): string {
	const word = (it: IIntentResumeItem) => it.state === 'aside' ? `set aside after ${MAX_REPLANS_PER_ITEM} changes of approach; you come back to it when the others are finished` : it.state === 'open' ? it.unchecked ? `changed, but not checked: ${it.unchecked}` : 'not finished' : `${it.state}${it.evidence ? `: ${it.evidence}` : ''}`;
	// CI-249
	const made = (it: IIntentResumeItem) => `${it.made?.changes.length ? `; changed so far: ${it.made.changes.slice(-10).join(', ')}` : ''}${it.made?.found.length ? `; found so far: ${it.made.found.slice(-5).join(' / ')}` : ''}`;
	return `\nWhere the plan stands (from the earlier round):\n${r.items.map((it, i) => `${i + 1}. ${word(it)}${made(it)}`).join('\n')}`;
}

/** CI-247: the items that could not be finished, each with why. */
export function notDoneItems(t: IIntentTimeline | undefined): string[] {
	return (t?.items ?? []).filter(it => it.state === 'failed').map(it => `item ${it.n} (${it.title})${it.evidence ? `: ${it.evidence}` : ''}`);
}

/** Everything tried for item `n` in a timeline, one line each (the same line once, with how often), oldest first. */
function triedOf(t: IIntentTimeline, n: number): string[] {
	const lines = new Map<string, number>();
	for (const e of t.entries) {
		if (e.item !== n || e.k === 'done' || (e.k === 'replan' && (!e.approach || e.note))) {
			continue;
		}
		const line = e.k === 'replan' ? `approach: ${e.approach}` : `${e.act ?? e.tool}${e.why ? ` (${e.why})` : ''} -> ${e.state === 'failed' ? 'failed' : e.state === 'blocked' ? 'not run (repeat)' : 'ran'}${e.verdict ? `, ${stepVerdict(e)}${e.verdictWhy ? `: ${e.verdictWhy}` : ''}` : ''}`;
		lines.set(line, (lines.get(line) ?? 0) + 1);
	}
	return [...lines].map(([l, k]) => clip((k > 1 ? `${l} (${k} times)` : l).replace(/\s+/g, ' ').trim(), MAX_TRIED_CHARS)).slice(-MAX_TRIED_LINES);
}

/** The items of an ended run that are still to do: not finished, or the agent's own final check says "not met". */
export function unfinishedItems(t: IIntentTimeline): number[] {
	const notMet = new Set((t.final?.items ?? []).filter(it => it.check === 'not' && !it.auto).map(it => it.n));
	return t.items.filter(it => (it.state !== 'done' && it.state !== 'answered') || notMet.has(it.n)).map(it => it.n);
}

/**
 * The plan of a run from before CI-247 in which an item was given up after its changes of approach ("Could not
 * finish"): that item counts as set aside, so Continue goes back to it. Undefined: no such item.
 */
export function planOfCappedRun(t: IIntentTimeline | undefined): IIntentResume | undefined {
	const capped = new Set((t?.entries ?? []).filter(e => e.k === 'replan' && e.capped).map(e => e.item));
	if (!t || !t.items.some(it => it.state === 'failed' && capped.has(it.n))) {
		return undefined;
	}
	return readIntentResume({
		v: 1, order: t.order, ...(t.orderWhy ? { orderWhy: t.orderWhy } : {}),
		items: t.items.map(it => ({
			title: it.title, doneWhen: it.doneWhen, ...(it.whyHere ? { whyHere: it.whyHere } : {}),
			state: it.state === 'failed' ? 'aside' : it.state === 'done' || it.state === 'answered' ? it.state : 'open',
			...(it.evidence && it.state !== 'failed' ? { evidence: it.evidence } : {}),
			round: 1, changes: it.state === 'failed' ? MAX_REPLANS_PER_ITEM : 0, tried: triedOf(t, it.n), ...outputFields(it)
		}))
	});
}

// ---------------------------------------------------------------------------------------------------------------------
// Tracker

/** What the loop should do after a step's tool results. */
export interface IReplanDue {
	readonly item: number;
	/** Plain words for the re-plan request. */
	readonly trigger: string;
	/** CI-255: the whole goal of the item is stuck (`trigger`: "no nearer to its goal after ..."). */
	readonly goal?: true;
}

/** UI-190: the gate's answer for one call. */
export type GateResult = { readonly run: true; readonly auto: readonly StepPart[] } | { readonly run: false; readonly message: string };

/** UI-190: what a change call changed (to see a later change overwrite or revert it). */
interface IChangePrint {
	readonly target: string;
	readonly whole: boolean;
	readonly fields: readonly string[];
	readonly oldText?: string;
	readonly newText?: string;
}

const PART_FIELD: Readonly<Record<StepPart, string>> = { why: STEP_FIELDS.why, expect: STEP_FIELDS.expect, check: STEP_FIELDS.last, progress: STEP_FIELDS.progress, decision: STEP_FIELDS.decision };

/**
 * The state of one answer's plan: fed the step fields of each call and its result; says when a re-plan is due; keeps
 * the timeline the user sees. Pure logic (unit tested).
 */
export class IntentTracker {
	readonly timeline: IIntentTimeline;
	private active: number | undefined;
	private readonly notsInRow = new Map<number, number>();
	private readonly replans = new Map<number, number>();
	/** CI-247: the round of each item (none: 1), the step count at its last re-plan, what earlier rounds of the run tried. */
	private readonly rounds = new Map<number, number>();
	private readonly replanAt = new Map<number, number>();
	/** CI-247: per item, never given back: its stalls, and its changes of approach for "not" checks. */
	private readonly stalls = new Map<number, number>();
	private readonly notChanges = new Map<number, number>();
	private readonly triedBefore = new Map<number, readonly string[]>();
	private lastStep: number | undefined;
	/** The step of the last reminder to fill the step fields. */
	private lastReminder: number | undefined;
	// UI-190
	private stepCount = 0;
	private readonly prints = new Map<number, IChangePrint>();
	/** Short lines for the model about a change that may be wrong (sent once with the next step note). */
	private readonly checks: string[] = [];
	/** A "fix N" decision given on a call that changes nothing: the next change call does the fix. */
	private pendingFix: { step: number; why?: string; decidedOn: number } | undefined;
	private gateTurn: number | undefined;
	private gateFirstOfTurn = false;
	private gateTurnRejected = false;
	private gateTurnComplied = false;
	private rejectedTurnsInRow = 0;
	private finalReminded = false;
	private pendingBelow: IIntentStepEntry[] = [];
	// CI-249
	/** Per item: its steps since its last output, when the next reminder to write is due, and the distance to it. */
	private readonly idle = new Map<number, { steps: number; next: number; gap: number }>();
	/** item_done of change items without a change so far: decided when the results of the step are there. */
	private pendingDone: { item: number; evidence: string; by: number }[] = [];
	private wasSplit = false;
	// CI-256
	/** Per command / run: what came back, until it was compared with what was expected; its fact; the command (a later one is the same). */
	private readonly results = new Map<number, { readonly text: string; readonly fact?: IResultFact; readonly key: string }>();
	/** Commands whose exit code above 0 was what was expected. */
	private readonly expectedExits = new Set<string>();
	/** Per item: up to which step its commands were compared, and how many more until the next time. */
	private readonly compared = new Map<number, { to: number; batch: number }>();
	// CI-255
	/** When the last step ended (the working time of a goal). */
	private lastStepAt: number;
	/** The new approach the AI just decided for, while approaches of the goal have failed. */
	private turnedTo: { goal: number; approach: string } | undefined;
	/** The model turn that may change something to find a cause. */
	private diagnoseTurn: number | undefined;
	/** Goals of which an item was finished or a command passed since the last check (only when that check gave no answer). */
	private readonly movedByFact = new Set<number>();
	// CI-259
	/** The task asks for commits. */
	readonly commits: boolean;
	/** Finished items that were already told to the caller. */
	private readonly told = new Set<number>();
	/** Goals whose agent changed on without looking for the cause of a failed approach (CI-269: or of a failure that kept coming), in words. */
	private readonly noCauseSought = new Map<number, string>();
	// CI-269
	/** The runs of this round, and what failed or passed in them. */
	private readonly runs = new RunWatch();
	/** What a result showed, until the step has its check (a crash is counted at once). */
	private unchecked: { no: number; news: IStepNews }[] = [];
	/** What a "met" took back, in case that check turns out wrong: an error that did not count, a count that ended. */
	private readonly takenBack = new Map<number, () => void>();
	/** Files the agent wrote or edited: the step when it did first. */
	private readonly written = new Map<string, number>();
	/** The arguments of the steps that run. */
	private readonly args = new Map<number, Record<string, unknown>>();
	/** Per goal: the script files it ran. */
	private readonly ranFor = new Map<number, Set<string>>();

	/**
	 * `light` (UI-196, the Standard thinking level): the gate asks only Reason and Expected, and a one-item plan has no
	 * gate at all. `twoRounds` (CI-247, the AI Agent card): an item without progress is set aside for a second round.
	 */
	constructor(plan: IIntentPlan, planNote?: string, private readonly light = false, private readonly twoRounds = false, private readonly now: () => number = Date.now) {
		this.lastStepAt = now();
		this.commits = !!plan.commits;
		this.timeline = {
			v: 1,
			...(light ? { light: true } : {}),
			items: plan.items.map((it, i) => ({ n: i + 1, title: it.title, doneWhen: it.doneWhen, ...(it.whyHere ? { whyHere: it.whyHere } : {}), ...(it.output ? { output: it.output } : {}), state: 'open' as IntentItemState })),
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

	private isAside(n: number): boolean {
		return this.item(n)?.state === 'aside';
	}

	/** The first item in the order that is not finished (and not set aside). */
	private nextOpen(): number | undefined {
		return this.timeline.order.find(n => !this.finished(n) && !this.isAside(n));
	}

	/** CI-247: goes on from the saved plan of the earlier round (the constructor got its items). */
	restore(r: IIntentResume): void {
		r.items.forEach((saved, i) => {
			const it = this.timeline.items[i];
			it.state = saved.state;
			if (saved.evidence) {
				it.evidence = saved.evidence;
			}
			this.rounds.set(it.n, saved.round);
			this.replans.set(it.n, saved.changes);
			this.triedBefore.set(it.n, saved.tried);
			Object.assign(it, outputFields(saved), firstOf(saved));
			if (this.finished(it.n)) {
				this.told.add(it.n);
			}
		});
		if (r.goals) {
			this.timeline.goals = mapGoals(r.goals, t => t);
		}
		this.active = undefined;
		this.activate(this.nextOpen());
	}

	/** CI-247: the plan for Continue (before {@link finish}); undefined when every item is finished. An item that could not be finished gets its second round again. `unfinished` (after {@link finish}): the items still to do. */
	resumeState(forRequest: number, unfinished?: readonly number[]): IIntentResume | undefined {
		const left = unfinished ?? this.timeline.items.filter(it => !this.finished(it.n) || it.state === 'failed').map(it => it.n);
		if (!left.length) {
			return undefined;
		}
		return {
			v: 1, forRequest, order: [...this.timeline.order], ...(this.timeline.orderWhy ? { orderWhy: this.timeline.orderWhy } : {}),
			items: this.timeline.items.map(it => ({
				title: it.title, doneWhen: it.doneWhen, ...(it.whyHere ? { whyHere: it.whyHere } : {}),
				state: it.state === 'aside' || it.state === 'failed' ? 'aside' : left.includes(it.n) ? 'open' : it.state === 'done' ? 'done' : 'answered',
				...(it.evidence && it.state !== 'failed' ? { evidence: it.evidence } : {}),
				round: it.state === 'failed' ? 1 : this.roundOf(it.n), changes: it.state === 'failed' ? MAX_REPLANS_PER_ITEM : this.replansOf(it.n),
				tried: this.tried(it.n), ...outputFields(it), ...firstOf(it)
			})),
			...(this.timeline.goals?.length ? { goals: mapGoals(this.timeline.goals, t => t) } : {}),
			...(this.commits ? { commits: true } : {})
		};
	}

	/** CI-259: the items finished since the last call of this. */
	takeFinished(): IIntentItem[] {
		const fresh = this.timeline.items.filter(it => (it.state === 'done' || it.state === 'answered') && !this.told.has(it.n));
		fresh.forEach(it => this.told.add(it.n));
		return fresh;
	}

	/** CI-259: the line of a restore point that was kept, or that the agent went back to. */
	noteRestore(note: 'kept' | 'wentBack', text: string, item = this.active ?? this.steps().at(-1)?.item ?? this.timeline.items[0].n): void {
		this.timeline.entries.push({ k: 'replan', item, approach: '', why: text, note });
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

	private steps(): IIntentStepEntry[] {
		return this.timeline.entries.filter((e): e is IIntentStepEntry => e.k === 'step');
	}

	/** UI-190: the step with chain number `no`. */
	private stepNo(no: number | undefined): IIntentStepEntry | undefined {
		return no === undefined ? undefined : this.steps().find(e => e.no === no);
	}

	private get gate_(): IGateCounts {
		return this.timeline.gate ??= { rejected: 0, complied: 0, capped: 0 };
	}

	/** UI-190: the steps of the group `gid` (the chain number of its anchor). */
	private groupOf(gid: number): IIntentStepEntry[] {
		return this.steps().filter(e => e.group === gid || e.no === gid);
	}

	/**
	 * UI-190: whether a "same as above / below" call may share a reason: never on a change; "above" right after a step
	 * (or group) of the same item that has a real reason, while the group has fewer than MAX_GROUP_CALLS calls and began
	 * in this model turn or the one before; "below" only when a later call of this turn gives the full reason.
	 */
	private sameAllowed(fields: IStepFields, step: number, tool: string, laterReasonInTurn: boolean): { continuesFromLastTurn: boolean } | undefined {
		if (isChangeTool(tool)) {
			return undefined;
		}
		if (fields.same === 'below') {
			return laterReasonInTurn ? { continuesFromLastTurn: false } : undefined;
		}
		const prev = this.steps().at(-1);
		const item = fields.item ?? this.active;
		if (!prev || prev.change || (item !== undefined && prev.item !== item) || prev.state === 'blocked') {
			return undefined;
		}
		const gid = prev.group ?? prev.no;
		const members = gid !== undefined ? this.groupOf(gid) : [prev];
		const anchor = members.find(e => !e.same && e.why);
		if (!anchor || members.length >= MAX_GROUP_CALLS || Math.min(...members.map(e => e.step)) < step - 1) {
			return undefined;
		}
		return { continuesFromLastTurn: prev.step < step };
	}

	/**
	 * UI-190: the gate, before a call runs (`step`: its model turn). A call must carry Reason and Expected; the first
	 * call of a turn after the first turn also the Check, Progress and Decision of the previous step. Missing parts:
	 * the call is not run and the model gets `message` (a short tool error), at most MAX_GATE_REJECTIONS turns in a row;
	 * then the call runs and `auto` lists the parts filled in code.
	 */
	gate(fields: IStepFields, step: number, tool = '', laterReasonInTurn = false, args: Record<string, unknown> = {}): GateResult {
		if (this.light && this.timeline.items.length <= 1) {
			// UI-196 (Standard): a one-item plan has no gate (the step fields are optional)
			return { run: true, auto: [] };
		}
		if (this.gateTurn !== step) {
			if (this.gateTurn !== undefined) {
				this.rejectedTurnsInRow = this.gateTurnRejected ? this.rejectedTurnsInRow + 1 : 0;
			}
			this.gateTurn = step;
			this.gateFirstOfTurn = true;
			this.gateTurnRejected = false;
			this.gateTurnComplied = false;
		}
		// UI-190: "same as above / below" shares the reason of a group of calls with one purpose
		const same = fields.same ? this.sameAllowed(fields, step, tool, laterReasonInTurn) : undefined;
		if (fields.same && !same && this.rejectedTurnsInRow < MAX_GATE_REJECTIONS) {
			this.gateTurnRejected = true;
			this.gate_.rejected++;
			return { run: false, message: `Not run: "same as above" needs a full ${STEP_FIELDS.why} right before it (same item, at most ${MAX_GROUP_CALLS} calls, never on a change). Send a full ${STEP_FIELDS.why} and ${STEP_FIELDS.expect}, then the same call again.` };
		}
		this.checkFailures(fields);
		const noCause = this.causeMissing(fields, step, tool, args);
		if (noCause) {
			return { run: false, message: noCause };
		}
		// a group that goes on into the next turn gets its check once, after the group
		const judging = this.gateFirstOfTurn && this.steps().some(e => e.step < step) && !same?.continuesFromLastTurn;
		const missing: StepPart[] = [];
		if (!fields.why && !same) {
			missing.push('why');
		}
		if (!fields.expect && !same) {
			missing.push('expect');
		}
		if (judging && !this.light) {
			if (!fields.verdict && !fields.checks?.length) {
				missing.push('check');
			}
			if (!fields.progress) {
				missing.push('progress');
			}
			if (!fields.decision?.kind || (fields.decision.kind === 'split' && !this.twoRounds)) {
				missing.push('decision');
			}
		}
		if (!missing.length) {
			// the first call of a turn that runs carries the check of the previous step (one sent back does not count)
			this.gateFirstOfTurn = false;
			if (this.rejectedTurnsInRow > 0 && !this.gateTurnComplied) {
				this.gateTurnComplied = true;
				this.gate_.complied++;
			}
			return { run: true, auto: [] };
		}
		if (this.rejectedTurnsInRow >= MAX_GATE_REJECTIONS) {
			this.gateFirstOfTurn = false;
			this.gate_.capped++;
			return { run: true, auto: missing };
		}
		this.gateTurnRejected = true;
		this.gate_.rejected++;
		return { run: false, message: `Not run: add ${missing.map(p => PART_FIELD[p]).join(', ')}, then send the same call again.` };
	}

	/**
	 * A tool call with its step fields: the check, progress and decision go to the previous step, the call becomes a step
	 * of its item (the active one when it names none), an item_done marks that item done. `args`: the call's own
	 * arguments (UI-190: the Action line, the changed target); `auto`: the parts the gate let through missing. Returns
	 * the step's entry index.
	 */
	onCall(tool: string, fields: IStepFields, step: number, args: Record<string, unknown> = {}, auto: readonly StepPart[] = []): number {
		const no = ++this.stepCount;
		let judged: IIntentStepEntry | undefined;
		let judgedTurn: IIntentStepEntry[] = [];
		{
			// the check judges a result the model has read: the newest step of the model turn before (CI-256: never an older one,
			// also when the call goes on with another item), of the item the call names when that turn worked on it.
			// UI-190: the other calls of that same turn (parallel calls, the same item) without a check get the same check
			// and progress (CI-256: only reads, or calls that share one reason: a command or a change has its own result); the
			// decision goes to the newest one. A step checked by the answer's [eval] still gets its decision.
			const earlier = this.steps().filter(e => e.step < step);
			const steps = earlier.filter(e => e.step === earlier.at(-1)!.step);
			const ofItem = fields.item !== undefined ? steps.filter(e => e.item === fields.item) : [];
			const prev = (ofItem.length ? ofItem : steps).at(-1);
			this.takeNumberedChecks(fields, earlier);
			const judging = !!fields.verdict || !!fields.checks?.length || !!fields.progress || !!fields.decision || auto.some(p => p === 'check' || p === 'progress' || p === 'decision');
			if (prev && !prev.decision && judging) {
				judged = prev;
				// the calls of that turn (same item) and of its group share the check
				const turn = this.steps().filter(e => ((e.step === prev.step && e.item === prev.item) || (prev.group !== undefined && e.group === prev.group)) && !e.verdict && !e.decision);
				judgedTurn = (turn.length ? turn : [prev]).filter(s => s === prev || (s.group !== undefined && s.group === prev.group) || (onlyRead(s) && onlyRead(prev) && !callFailed(s)));
				for (const s of judgedTurn) {
					if (fields.verdict && !s.verdict) {
						s.verdict = fields.verdict;
						if (fields.verdictWhy) {
							s.verdictWhy = fields.verdictWhy;
						}
					}
					const missed = auto.filter(p => p === 'check' || p === 'progress' || p === 'decision');
					if (missed.length) {
						s.auto = [...new Set([...(s.auto ?? []), ...missed])];
					}
					if (!s.progress || s.progress.auto) {
						// CI-249: a finding of an item that does not record any stays in the AI's words
						const p = fields.progress;
						const why = [p?.why, p?.found && !this.records(s.item) ? p.found : ''].filter(Boolean).join('; ');
						s.progress = p ? { level: p.level, ...(why ? { why } : {}) } : autoProgress(s);
					}
				}
				// CI-247: a check of a step from before the change of approach says nothing about the new one
				if (fields.progress?.found) {
					this.addFinding(prev, fields.progress.found);
				}
				if (fields.verdict) {
					judgedTurn.forEach(s => this.checkByFact(s));
				}
				if (fields.verdict && !(this.twoRounds && (prev.no ?? 0) <= (this.replanAt.get(prev.item) ?? 0))) {
					this.notsInRow.set(prev.item, stepVerdict(prev) === 'not' ? (this.notsInRow.get(prev.item) ?? 0) + 1 : 0);
				}
			}
		}
		let n = fields.item !== undefined && this.item(fields.item) ? fields.item : this.active ?? this.timeline.order[0] ?? 1;
		if (n !== this.active && !this.finished(n) && !this.isAside(n)) {
			this.activate(n);
		} else if ((this.finished(n) || this.isAside(n)) && this.item(this.active) && !this.finished(this.active!)) {
			// a step on an item already finished (or set aside, CI-247) belongs to the item worked on now
			n = this.active!;
		}
		const change = isChangeTool(tool);
		const target = change ? changeTarget(tool, args) : undefined;
		if (this.twoRounds && !this.light) {
			this.args.set(no, args);
		}
		const own = auto.filter(p => p === 'why' || p === 'expect');
		const entry: IIntentStepEntry = {
			k: 'step', item: n, tool, ...(fields.why ? { why: fields.why } : {}), state: 'running', step,
			no, act: actionText(tool, args),
			...(fields.expect ? { expect: fields.expect } : {}),
			...(change ? { change: true } : {}),
			...(target ? { target: targetLabel(target) } : {}),
			...(own.length ? { auto: own } : {})
		};
		// the decision about the previous step (UI-190): continue / fix N (this call or the next change does it) / change
		// direction (shown as the new approach before this step)
		if (judged) {
			const d = fields.decision;
			if (d?.kind === 'change') {
				judged.decision = { kind: 'change', ...(d.approach ? { approach: d.approach } : {}), ...(d.why ? { why: d.why } : {}) };
				this.timeline.entries.push({ k: 'replan', item: judged.item, approach: d.approach ?? '', why: d.why ?? '', byModel: true, fromStep: judged.no });
				this.notsInRow.delete(judged.item);
				const g = this.twoRounds ? this.goalOf(judged.item) : undefined;
				if (g?.approaches.some(a => a.outcome === 'failed') && d.approach) {
					this.turnedTo = { goal: g.n, approach: d.approach };
				}
			} else if (d?.kind === 'fix') {
				const wrong = this.resolveFixTarget(d.fixStep, d.fixTarget, judged);
				judged.decision = { kind: 'fix', ...(wrong?.no !== undefined ? { fixStep: wrong.no } : {}), ...(d.why ? { why: d.why } : {}) };
				// only a change can be wrong and fixed; "fix" of a read (e.g. a failed read done again) is a plain decision
				if (wrong?.no !== undefined && wrong.change) {
					this.markWrong(wrong, d.why, judged, entry, change);
				}
			} else if (d?.kind === 'split' && this.twoRounds) {
				// CI-249: the item this call works on is split (its first piece keeps the number, so this call belongs to it)
				judged.decision = { kind: 'split', ...(d.approach ? { approach: d.approach } : {}) };
				this.checks.push(this.splitItem(n, d.pieces ?? [], '', judged.no) ? this.splitText(n) : `Item ${n} was not split: a plan has at most ${MAX_RUN_PIECES} items.`);
			} else if (d?.kind === 'diagnose' || d?.kind === 'cause') {
				judged.decision = { kind: d.kind, ...(d.why ? { why: d.why } : {}) };
				this.takeCause(fields, d.kind, n);
			} else if (d?.kind === 'continue') {
				judged.decision = { kind: 'continue', ...(d.why ? { why: d.why } : {}) };
			} else {
				judged.decision = autoDecision(judged);
			}
			for (const s of judgedTurn) {
				this.flagJudged(s);
			}
		}
		if (!entry.fixes && change && this.pendingFix) {
			const wrong = this.stepNo(this.pendingFix.step);
			if (wrong?.wrong && wrong.wrong.fixedIn === undefined) {
				wrong.wrong.fixedIn = no;
				entry.fixes = { step: wrong.no!, ...(this.pendingFix.why ? { why: this.pendingFix.why } : {}) };
				const decided = this.stepNo(this.pendingFix.decidedOn);
				if (decided?.decision?.kind === 'fix') {
					decided.decision.fixedBy = no;
				}
			}
			this.pendingFix = undefined;
		}
		// UI-190: a call that shares the reason of its group ("same as above"); "same as below" waits for the call of
		// this turn that gives the reason
		if (fields.same === 'above') {
			const prev = this.steps().at(-1);
			if (prev?.no !== undefined) {
				const gid = prev.group ?? prev.no;
				prev.group = gid;
				entry.same = true;
				entry.group = gid;
			}
		} else if (fields.same === 'below') {
			entry.same = true;
			this.pendingBelow.push(entry);
		} else if (fields.why && this.pendingBelow.length) {
			for (const p of this.pendingBelow.filter(x => x.step === step && x.item === entry.item)) {
				p.group = no;
			}
			if (this.pendingBelow.some(x => x.group === no)) {
				entry.group = no;
			}
			this.pendingBelow = [];
		}
		this.timeline.entries.push(entry);
		this.lastStep = this.timeline.entries.length - 1;
		if (change && target) {
			this.prints.set(no, {
				target,
				whole: /write_file|delete|create/.test(tool),
				fields: fieldNames(args.updates),
				...(typeof args.old_text === 'string' ? { oldText: args.old_text } : {}),
				...(typeof args.new_text === 'string' ? { newText: args.new_text } : {})
			});
		}
		for (const d of fields.done ? [fields.done, ...(fields.done.also ?? [])] : []) {
			const done = { item: d.item ?? n, evidence: d.evidence, by: n };
			if (lacksChange(this.item(done.item)) && !noChangeReason(done.evidence)) {
				// CI-249: this very call may make the change (or the change that covers it)
				this.pendingDone.push(done);
			} else {
				this.markDone(done.item, done.evidence, done.by);
			}
		}
		return this.lastStep;
	}

	// ----- CI-256: a check is measured against what the step expected -----

	/** The checks that name their steps; the AI may change its own check, not one the result spoke against. */
	private takeNumberedChecks(fields: IStepFields, earlier: readonly IIntentStepEntry[]): void {
		for (const c of fields.checks ?? []) {
			const e = earlier.find(s => s.no === c.no);
			if (!e || e.corrected) {
				continue;
			}
			e.verdict = c.verdict;
			if (c.why) {
				e.verdictWhy = c.why;
			} else {
				delete e.verdictWhy;
			}
			e.progress ??= autoProgress(e);
			this.checkByFact(e);
			this.recountNots(e);
			this.flagJudged(e);
		}
	}

	/** A command that did not run to its end met nothing. */
	private checkByFact(e: IIntentStepEntry): void {
		const stopped = this.results.get(e.no ?? 0)?.fact?.stopped;
		if (e.verdict === 'met' && stopped && !this.light) {
			this.correct(e, 'not', stopped);
		}
	}

	private correct(e: IIntentStepEntry, verdict: StepVerdict, why: string): void {
		e.corrected = { said: e.verdict!, why: clip(why, MAX_TRIED_CHARS) };
		e.verdict = verdict;
		if (verdict === 'not') {
			e.progress = { level: 'none', auto: true };
			if (e.made === 'check') {
				// "Passed: <command>" is no result of the item when it did not show what was expected
				const checks = this.item(e.item)?.made?.checks;
				checks?.splice(0, checks.length, ...checks.filter(c => c !== e.madeWhat));
				e.made = 'none';
				delete e.madeWhat;
			}
		}
		this.checks.push(`Step ${e.no} counts as ${verdict === 'not' ? 'not met' : 'partly met'}, not as ${e.corrected.said}: ${e.corrected.why}.${e.expect ? ` It expected: ${clip(e.expect, 160)}.` : ''}`);
	}

	/** The "not" checks in a row of an item, after a check was given or corrected by number. */
	private recountNots(e: IIntentStepEntry): void {
		let n = 0;
		for (const s of this.steps().filter(x => x.item === e.item && x.verdict && (x.no ?? 0) > (this.replanAt.get(e.item) ?? 0)).reverse()) {
			if (stepVerdict(s) !== 'not') {
				break;
			}
			n++;
		}
		this.notsInRow.set(e.item, n);
	}

	/** CI-255: whether steps must be compared with what they expected now, and the goal looked at; undefined: no. */
	checkDue(): IStepCheckDue | undefined {
		const last = this.steps().at(-1);
		if (!this.twoRounds || this.light || !last) {
			return undefined;
		}
		const goal = this.goalOf(last.item);
		const at = this.comparedOf(goal.n);
		const all = this.steps().filter(e => this.goalNo(e.item) === goal.n);
		const since = all.filter(e => (e.no ?? 0) > at.to);
		const judged = since.filter(e => this.results.has(e.no ?? 0) && e.state === 'ok' && e.verdict);
		const limit = goalLimitReached(goal) || this.noCauseSought.has(goal.n);
		const turn = this.turnedTo?.goal === goal.n ? this.turnedTo.approach : undefined;
		if (!limit && !turn && judged.length < at.batch && !judged.some(e => this.isDoubt(e))) {
			return undefined;
		}
		this.turnedTo = undefined;
		// a step the AI has not checked yet is compared the next time
		const to = Math.max(at.to, ...since.filter(e => e.verdict).map(e => e.no!));
		const it = this.item(last.item);
		return {
			item: last.item, goal, to, ...(it && it.title !== goal.title ? { piece: it.title } : {}), ...(limit ? { limit } : {}), ...(turn ? { turn } : {}),
			ask: judged.filter(e => e.verdict !== 'not' && !e.corrected).map(e => e.no!),
			steps: all.filter(e => e.no! <= to && (limit || e.no! > at.to)).slice(-24).map(e => ({ e, ...(this.results.has(e.no!) ? { result: this.results.get(e.no!)!.text } : {}) }))
		};
	}

	private comparedOf(n: number): { to: number; batch: number } {
		let at = this.compared.get(n);
		if (!at) {
			this.compared.set(n, at = { to: 0, batch: STEP_CHECK_BATCH });
		}
		return at;
	}

	/** Checked "met", but the command ended with an exit code above 0 (not yet known to be what it expects). */
	private isDoubt(e: IIntentStepEntry): boolean {
		const r = this.results.get(e.no ?? 0);
		return e.verdict === 'met' && !!r?.fact?.exit && !this.expectedExits.has(r.key);
	}

	/**
	 * The reply to a due check (undefined: the call failed or could not be read: the AI is asked about a doubt itself).
	 * Returns the item whose goal needs another strategy now (CI-255).
	 */
	applyCheck(due: IStepCheckDue, reply: IStepCheckReply | undefined): IReplanDue | undefined {
		const at = this.comparedOf(due.goal.n);
		const from = at.to;
		at.to = due.to;
		let wrong = 0;
		for (const no of due.ask) {
			const e = this.stepNo(no);
			if (!e?.verdict) {
				continue;
			}
			const said = reply?.steps.find(s => s.step === no);
			const doubt = this.isDoubt(e);
			if (said && RANK[said.check] < RANK[e.verdict]) {
				wrong++;
				this.correct(e, said.check, said.why);
				this.recountNots(e);
				this.flagJudged(e);
				this.takenBack.get(no)?.();
				this.takenBack.delete(no);
			} else if (doubt && said) {
				this.expectedExits.add(this.results.get(no)!.key);
			} else if (doubt) {
				this.checks.push(`Step ${no} ended with exit code ${this.results.get(no)!.fact!.exit}, but you checked it "met". It expected: ${clip(e.expect ?? '', 160)}. If that did not come back, send ${STEP_FIELDS.last} "${no} not: <why>".`);
			}
		}
		const nearer = this.isNearer(due, reply, from);
		at.batch = wrong || nearer === false ? STEP_CHECK_BATCH : reply ? Math.min(at.batch * 2, STEP_CHECK_BATCH_MAX) : at.batch;
		for (const no of [...this.results.keys()].filter(n => n <= due.to && this.goalNo(this.stepNo(n)?.item ?? 0) === due.goal.n)) {
			this.results.delete(no);
		}
		return this.lookAtGoal(due, reply, nearer);
	}

	// ----- CI-255: the goal of the items (goalProgress.ts) -----

	private goalNo(n: number): number {
		return this.item(n)?.goal ?? n;
	}

	private goalOf(n: number): IGoalRecord {
		const no = this.goalNo(n);
		const goals = this.timeline.goals ??= [];
		let g = goals.find(x => x.n === no);
		if (!g) {
			const it = this.item(n);
			goals.push(g = newGoal(no, it?.first?.title ?? it?.title ?? '', it?.first?.doneWhen ?? it?.doneWhen ?? ''));
		}
		return g;
	}

	/** Whether a check says that the goal got nearer, with a step that can show it; undefined: it did not say. */
	private isNearer(due: IStepCheckDue, reply: IStepCheckReply | undefined, from: number): boolean | undefined {
		if (!reply?.nearer) {
			return undefined;
		}
		const e = reply.nearer.yes ? this.stepNo(reply.nearer.step) : undefined;
		return !!e && e.no! > from && this.goalNo(e.item) === due.goal.n && e.state === 'ok' && stepVerdict(e) !== 'not';
	}

	private lookAtGoal(due: IStepCheckDue, reply: IStepCheckReply | undefined, nearer: boolean | undefined): IReplanDue | undefined {
		const g = due.goal;
		const { back, newlyFailed } = takeApproaches(g, reply?.approaches ?? [], this.stepCount, (step, after) => {
			const e = this.stepNo(step);
			return !!e && step > after && e.state === 'ok' && !e.change;
		}, after => !!due.turn || this.steps().some(e => e.no! > after && this.goalNo(e.item) === g.n && e.made === 'change'));
		// only when the check gave no answer: a finished item or a passed command since the last limit
		const moved = this.movedByFact.has(g.n);
		if (due.limit) {
			this.movedByFact.delete(g.n);
		}
		const notSought = this.noCauseSought.get(g.n);
		this.noCauseSought.delete(g.n);
		if (nearer ?? (due.limit && moved)) {
			gotNearer(g, !!due.limit);
			return undefined;
		}
		const item = this.active !== undefined && this.goalNo(this.active) === g.n ? this.active : due.item;
		let reason = notSought ? notSought : due.limit ? spentText(g) : undefined;
		if (due.limit) {
			g.steps = g.ms = 0;
		}
		if (back && !g.cause && !reason) {
			g.circles++;
			// a goal is given up only when its steps or time are used up, never for a return alone
			if (g.circles > 1 && g.misses < 3) {
				reason = `back again at an approach that had failed (${back.what})`;
			} else {
				g.cause = { approach: back.n, since: this.stepCount, refused: 0, diagnosed: 0 };
				this.notsInRow.delete(item);
				this.timeline.entries.push({ k: 'replan', item, approach: back.what, why: back.why ?? '', note: 'circle' });
				this.checks.push(findCauseMessage(g, back));
				return undefined;
			}
		}
		if (reason && !this.finished(item)) {
			return { item, trigger: reason, goal: true };
		}
		if (newlyFailed) {
			this.checks.push(`${approachesText(g)}\nDo not go back to a failed one without a new fact.`);
		}
		return undefined;
	}

	/** Why a change is not run now: the cause of a failed approach must be found first. Undefined: it may run. */
	private causeMissing(fields: IStepFields, step: number, tool: string, args: Record<string, unknown>): string | undefined {
		const item = fields.item !== undefined && this.item(fields.item) && !this.finished(fields.item) ? fields.item : this.active;
		// CI-269: a check that keeps failing waits too, also when the call names another item
		const again = isChangeTool(tool) ? undefined : this.rerunOf(args.command);
		const g = again ?? (this.twoRounds && item !== undefined ? this.goalOf(item) : undefined);
		if (!g?.cause || (!isChangeTool(tool) && !again) || this.diagnoseTurn === step) {
			return undefined;
		}
		const failure = g.cause.failure ? failureToExplain(g) : undefined;
		const d = fields.decision;
		if (d?.kind === 'diagnose' && g.cause.diagnosed < MAX_DIAGNOSE_CHANGES) {
			return undefined;
		}
		if (d?.kind === 'cause' && this.causeStep(g, d.step)) {
			return undefined;
		}
		if (++g.cause.refused >= MAX_CAUSE_REFUSALS) {
			// it does not look for the cause: the strategy changes instead
			delete g.cause;
			this.noCauseSought.set(g.n, failure ? `the same failure came ${failure.times} times, and its cause was not looked for` : 'back at an approach that had failed, and its cause was not looked for');
			return undefined;
		}
		return failure ? failureNotRunMessage(failure, d?.kind === 'cause') : causeMissingMessage(g, d?.kind === 'cause');
	}

	/** The step that can show the cause: run or read since the work went back to the failed approach. */
	private causeStep(g: IGoalRecord, no: number | undefined): IIntentStepEntry | undefined {
		const can = (e: IIntentStepEntry | undefined) => !!e && e.no! > (g.cause?.since ?? 0) && !e.change && e.state === 'ok';
		const named = this.stepNo(no);
		return can(named) ? named : this.steps().filter(can).at(-1);
	}

	private takeCause(fields: IStepFields, kind: 'diagnose' | 'cause', item: number): void {
		const own = this.twoRounds ? this.goalOf(item) : undefined;
		// CI-269: the failure may belong to another item than the call that explains it
		const g = own?.cause ? own : this.timeline.goals?.find(x => x.cause?.failure) ?? own;
		if (!g?.cause) {
			// before it was asked for: a step since the failure that shows it, named by its number
			const shown = kind === 'cause' && fields.decision?.why ? this.stepNo(fields.decision.step) : undefined;
			const r = g?.failures?.filter(x => shown && !shown.change && shown.state === 'ok' && shown.no! >= (x.seen.at(-1)?.no ?? 0)).at(-1);
			if (g && r) {
				r.causeShown = true;
				addCause(g, fields.decision!.why!, shown!.no!);
			}
			return;
		}
		if (kind === 'diagnose') {
			g.cause.refused = 0;
			g.cause.diagnosed++;
			this.diagnoseTurn = this.gateTurn;
			return;
		}
		const shown = this.causeStep(g, fields.decision?.step);
		if (shown && fields.decision?.why) {
			const r = g.cause.failure ? failureToExplain(g) : undefined;
			if (r) {
				r.causeShown = true;
			}
			addCause(g, fields.decision.why, shown.no!);
		}
	}

	// ----- CI-269: the same failure in the results (sameFailure.ts) -----

	/** The goal whose failing check a command would run again while the cause is missing. */
	private rerunOf(command: unknown): IGoalRecord | undefined {
		const waiting = (this.timeline.goals ?? []).filter(g => g.cause?.failure && failureToExplain(g));
		const checks = waiting.length ? this.runs.checksOf(command) : [];
		return waiting.find(g => checks.some(c => failureToExplain(g)!.checks.includes(c) || this.ranFor.get(g.n)?.has(c)));
	}

	/** The result of a step: a failure or a passed run in it. A crash counts at once; an error message when the step has its check. */
	private watchResult(e: IIntentStepEntry, text: string, files: readonly string[]): void {
		const args = this.args.get(e.no!) ?? {};
		this.args.delete(e.no!);
		const g = this.goalOf(e.item);
		const command = typeof args.command === 'string' ? args.command : undefined;
		if (files.length && (e.change || (command && RunWatch.edits(command)))) {
			for (const f of files.map(baseName)) {
				if (!this.written.has(f)) {
					this.written.set(f, e.no!);
				}
			}
			for (const goal of this.timeline.goals ?? []) {
				if (goal.failures?.length && (goal === g || goal.cause?.failure)) {
					goal.failures = afterFileChange(goal.failures, files, c => this.runs.original(c));
				}
			}
		}
		if (e.change) {
			return;
		}
		const ran = this.runs.checksOf(command).filter(c => /\.\w+$/.test(c));
		if (ran.length) {
			this.ranFor.set(g.n, new Set([...this.ranFor.get(g.n) ?? [], ...ran]));
		}
		const news = this.runs.result(e.no!, e.tool, args, text, e.expect);
		if (news?.failed && news.failed.failure.kind !== 'message') {
			this.countFailed(g, news.failed);
		} else if (news) {
			this.unchecked.push({ no: e.no!, news });
		}
	}

	/** The checks of the last steps are there (`fields`: those of the next call): what their results showed is counted or ends a count. */
	private checkFailures(fields: IStepFields): void {
		const waiting = this.unchecked;
		this.unchecked = [];
		for (const w of waiting) {
			const e = this.stepNo(w.no);
			const verdict = e?.verdict ?? fields.checks?.find(c => c.no === w.no)?.verdict ?? fields.verdict;
			if (!e || !verdict) {
				if (e) {
					this.unchecked.push(w);
				}
				continue;
			}
			const g = this.goalOf(e.item);
			const { failed, passed } = w.news;
			if (failed && verdict !== 'met') {
				this.countFailed(g, failed);
			} else if (failed) {
				// it came with what the step wanted to see (a known failure, a test that should fail)
				this.takenBack.set(w.no, () => this.countFailed(g, failed));
			} else if (passed && verdict === 'met' && g.failures) {
				passed.plain.forEach(l => this.runs.noise.add(l));
				const ended = g.failures.filter(r => r.checks.some(c => passed.checks.includes(c)));
				if (ended.length) {
					g.failures = g.failures.filter(r => !ended.includes(r));
					if (g.cause?.failure && !failureToExplain(g)) {
						delete g.cause;
					}
					this.takenBack.set(w.no, () => { g.failures = [...ended, ...g.failures ?? []]; });
				}
			}
		}
	}

	/** 2nd time: one reminder with the facts. From the 3rd time on: the cause comes before the next change or run of the check. */
	private countFailed(g: IGoalRecord, s: ISeenFailure): void {
		const others = (this.timeline.goals ?? []).filter(x => x !== g && x.failures?.length);
		const r: IFailureRecord = countFailure(g.failures ??= [], others.map(x => x.failures!), s, (check, since) => (this.written.get(check) ?? 0) > since);
		for (const x of others) {
			if (x.cause?.failure && !failureToExplain(x)) {
				// its count goes on here
				delete x.cause;
			}
		}
		const original = (c: string) => this.runs.original(c);
		const note = (kind: 'again' | 'failure') => this.timeline.entries.push({ k: 'replan', item: this.stepNo(s.no)?.item ?? g.n, approach: `${s.failure.line} (${r.times} times)`, why: '', note: kind });
		if (r.times === FAILURE_STOP_AT - 1) {
			note('again');
			this.checks.push(failureAgainMessage(r, original));
		} else if (r.times >= FAILURE_STOP_AT && !g.cause?.failure) {
			g.cause = { ...(g.cause?.approach !== undefined ? { approach: g.cause.approach } : {}), failure: true, since: s.no, refused: 0, diagnosed: 0 };
			this.notsInRow.delete(this.stepNo(s.no)?.item ?? g.n);
			note('failure');
			this.checks.push(failureStopMessage(r, original));
		}
	}

	/**
	 * A goal needs another strategy: 'call' (the re-plan call, with everything tried), 'aside' (all its open pieces wait
	 * until the other items are finished), 'fresh' (nothing else is left: its second round now) or 'cap' (this piece could
	 * not be finished). In this order; only getting nearer to the goal starts it again.
	 */
	startGoalChange(due: IReplanDue): 'call' | 'cap' | 'aside' | 'fresh' {
		const g = this.goalOf(due.item);
		g.misses++;
		g.steps = g.ms = g.circles = 0;
		g.stretch = 1;
		delete g.cause;
		this.notsInRow.delete(due.item);
		this.replanAt.set(due.item, this.stepCount);
		if (g.misses === 1 || g.misses === 3) {
			this.timeline.entries.push({ k: 'replan', item: due.item, approach: '', why: due.trigger, note: 'stuck' });
			return 'call';
		}
		const open = this.timeline.items.filter(it => this.goalNo(it.n) === g.n && !this.finished(it.n));
		if (g.misses === 2) {
			const others = this.timeline.items.filter(it => this.goalNo(it.n) !== g.n && !this.finished(it.n));
			if (!others.length) {
				this.startSecondRound(due.item);
				return 'fresh';
			}
			for (const it of open) {
				it.state = 'aside';
				this.timeline.entries.push({ k: 'replan', item: it.n, approach: '', why: due.trigger, aside: true });
			}
			// the others come first, also those set aside before
			const mine = open.map(it => it.n);
			this.timeline.order = [...this.timeline.order.filter(n => !mine.includes(n)), ...this.timeline.order.filter(n => mine.includes(n))];
			this.active = undefined;
			this.activate(this.nextOpen());
			return 'aside';
		}
		// the other pieces of it get one more window each
		g.misses = 3;
		const it = this.item(due.item);
		if (it) {
			it.state = 'failed';
			it.evidence = due.trigger;
		}
		this.timeline.entries.push({ k: 'replan', item: due.item, approach: '', why: due.trigger, capped: true });
		if (this.active === due.item || this.active === undefined) {
			this.activate(this.nextOpen());
		}
		return 'cap';
	}

	/** What was tried for the goal of item `n`, for a message to the model. */
	approachesNote(n: number): string {
		const text = this.twoRounds ? approachesText(this.goalOf(n)) : '';
		return text ? `\n${text}` : '';
	}

	/** The first goals of split items and what was tried, for the task of a new conversation (after a fold, on Continue). */
	goalsBlock(): string {
		const lines = (this.timeline.goals ?? []).flatMap(g => {
			const pieces = this.timeline.items.filter(it => this.goalNo(it.n) === g.n);
			if (!pieces.some(it => !this.finished(it.n))) {
				return [];
			}
			const tried = approachesText(g);
			return [
				...(pieces.some(it => it.first) ? [`Items ${pieces.map(it => it.n).join(', ')} are parts of: ${planItemLine(g.n, g).replace(/^\d+\. /, '')}. That stays the goal.`] : []),
				...(tried ? [tried] : []),
				...[causeWantedText(g)].filter((t): t is string => !!t)
			];
		});
		return lines.length ? `\n${lines.join('\n')}` : '';
	}

	/** UI-190: the step a "fix" decision names: its number, else the newest change of the named target, else the judged change step. */
	private resolveFixTarget(no: number | undefined, target: string | undefined, judged: IIntentStepEntry): IIntentStepEntry | undefined {
		const byNo = this.stepNo(no);
		if (byNo) {
			return byNo;
		}
		if (target) {
			const t = target.toLowerCase();
			// allow-any-unicode-next-line
			const named = this.steps().filter(e => e.change && e.target && (e.target.toLowerCase().includes(t) || t.includes(e.target.toLowerCase().replace(/^(ticket|票) /, '')))).at(-1);
			if (named) {
				return named;
			}
		}
		return judged.change ? judged : this.steps().filter(e => e.wrong && e.wrong.fixedIn === undefined).at(-1);
	}

	/** UI-190: the AI said step `wrong` was wrong (`why`); the call now (`entry`, a change) or the next change fixes it. */
	private markWrong(wrong: IIntentStepEntry, why: string | undefined, decided: IIntentStepEntry, entry: IIntentStepEntry, entryChanges: boolean): void {
		const had = wrong.wrong;
		wrong.wrong = { ...(had ?? {}), status: 'wrong', ...(why ? { why } : {}), ...(wrong.state === 'failed' ? { failed: true } : {}) };
		if (had?.fixedIn !== undefined && had.fixedIn <= (entry.no ?? 0)) {
			// already changed again by a later step (linked in code): the AI now says why; that step stays the fix
			wrong.wrong.fixAuto = false;
			const fixer = this.stepNo(had.fixedIn);
			if (fixer) {
				fixer.fixes = { step: wrong.no!, ...(why ? { why } : {}) };
			}
			if (decided.decision) {
				decided.decision.fixedBy = had.fixedIn;
			}
			return;
		}
		delete wrong.wrong.fixedIn;
		delete wrong.wrong.fixAuto;
		if (entryChanges) {
			wrong.wrong.fixedIn = entry.no;
			entry.fixes = { step: wrong.no!, ...(why ? { why } : {}) };
			if (decided.decision) {
				decided.decision.fixedBy = entry.no;
			}
		} else {
			this.pendingFix = { step: wrong.no!, ...(why ? { why } : {}), decidedOn: decided.no! };
		}
	}

	/** UI-190: a judged change step that looks wrong: flagged in code, and the AI gets one short line to check it. */
	private flagJudged(e: IIntentStepEntry): void {
		if (!e.change || e.wrong || e.decision?.kind === 'fix') {
			return;
		}
		if (e.state === 'ok' && e.verdict === 'not') {
			// allow-any-unicode-next-line
			this.flag(e, `checked "not"${e.verdictWhy ? `: ${e.verdictWhy}` : ''}`,
				`Step ${e.no} (${e.act}) was checked "not". If that change was wrong, send ${STEP_FIELDS.decision} "fix ${e.no}: <why it was wrong>" with the call that fixes it; else say why it can stay.`);
		} else if (e.state === 'failed' && (e.verdict === 'met' || e.verdict === 'partly')) {
			// allow-any-unicode-next-line
			this.flag(e, 'it failed, but was checked met',
				`Step ${e.no} (${e.act}) failed, but you checked it "${e.verdict}". Fix it (${STEP_FIELDS.decision} "fix ${e.no}: <why>") or say in the answer that it was not done.`);
		}
	}

	private flag(e: IIntentStepEntry, signal: string, line: string): void {
		e.wrong = { status: 'suspect', signal, ...(e.state === 'failed' ? { failed: true } : {}) };
		// the AI's own progress words are kept; else the flag sets it back
		if (!e.progress || e.progress.auto) {
			e.progress = { level: 'back', why: signal, auto: true };
		}
		this.checks.push(line);
	}

	/** A step's result; `text`: the tool result (UI-190: the Result sentence); `output`: what it produced (CI-249). */
	onResult(index: number, state: IntentStepState, text?: string, output?: IStepOutput): void {
		const e = this.timeline.entries[index];
		if (e?.k !== 'step') {
			return;
		}
		e.state = state;
		if (output?.protected) {
			e.protected = true;
		}
		if (text !== undefined || state === 'blocked') {
			e.got = resultSentence(text ?? '', state);
		}
		if (state === 'ok' && text && e.no !== undefined && !e.change && !onlyRead(e)) {
			// CI-256
			const fact = resultFact(text);
			const command = /"command"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(text)?.[1] ?? e.act ?? e.tool;
			this.results.set(e.no, { text: resultExcerpt(text), ...(fact ? { fact } : {}), key: `${fact?.exit ?? 0} ${command}` });
		}
		if (this.twoRounds && !this.light && e.no !== undefined && state !== 'blocked') {
			this.watchResult(e, text ?? '', output?.files?.length ? output.files : e.change && state === 'ok' && output?.changed ? [e.target ?? ''] : []);
		}
		if (e.change && e.no !== undefined) {
			this.afterChange(e);
		}
		if (state === 'ok') {
			this.linkFixed(e, output?.files ?? []);
		}
		if (this.twoRounds) {
			this.noteOutput(e, index, output);
			const now = this.now();
			countStep(this.goalOf(e.item), now - this.lastStepAt);
			this.lastStepAt = now;
			if (output?.passed) {
				this.movedByFact.add(this.goalNo(e.item));
			}
		}
	}

	// ----- CI-249: what the steps produced -----

	private madeOf(it: IIntentItem): IItemMade {
		return it.made ??= { changes: [], checks: [], found: [] };
	}

	private addMade(list: string[], what: string): void {
		const text = clip(what.replace(/\s+/g, ' ').trim(), MAX_MADE_CHARS);
		if (text && !list.includes(text)) {
			list.push(text);
			list.splice(0, Math.max(0, list.length - MAX_MADE));
		}
	}

	private idleOf(n: number): { steps: number; next: number; gap: number } {
		let idle = this.idle.get(n);
		if (!idle) {
			this.idle.set(n, idle = { steps: 0, next: REMIND_TO_WRITE_AFTER, gap: REMIND_TO_WRITE_AFTER });
		}
		return idle;
	}

	private noteOutput(e: IIntentStepEntry, index: number, output: IStepOutput | undefined): void {
		const it = this.item(e.item);
		if (!it) {
			return;
		}
		e.made = output?.changed ? 'change' : output?.passed ? 'check' : 'none';
		if (output?.changed) {
			const made = this.madeOf(it);
			output.changed.forEach(c => this.addMade(made.changes, c));
			e.madeWhat = clip(output.changed.join(', '), MAX_MADE_CHARS);
			this.onRealChange(index);
		} else if (output?.passed) {
			this.addMade(this.madeOf(it).checks, output.passed);
			e.madeWhat = clip(output.passed, MAX_MADE_CHARS);
		}
		// a command that passes before the item changed anything checks nothing of it yet
		if (output?.changed || (output?.passed && it.made?.changes.length)) {
			this.idle.delete(e.item);
		} else {
			this.idleOf(e.item).steps++;
		}
	}

	/** Whether findings are recorded for item `n`: any item of the AI Agent card but a change item. */
	private records(n: number): boolean {
		return this.twoRounds && this.item(n)?.output !== 'change';
	}

	/** A finding the AI named for step `e` of an item that is no change item (the same words again are not new). */
	private addFinding(e: IIntentStepEntry, found: string): void {
		const it = this.item(e.item);
		if (!it || !this.records(it.n)) {
			return;
		}
		const key = (t: string) => t.toLowerCase().replace(/[\s.,;:"'`]+/g, ' ').trim();
		const made = this.madeOf(it);
		const text = clip(found.replace(/\s+/g, ' ').trim(), MAX_MADE_CHARS);
		if (!made.found.some(f => key(f) === key(text))) {
			this.addMade(made.found, text);
			if (e.made === 'none') {
				e.made = 'found';
				e.madeWhat = text;
			}
		}
	}

	/** After the results of a model turn: the item_done of change items that had no change before it; whether there was any. */
	settleDone(): boolean {
		const pending = this.pendingDone.splice(0);
		pending.forEach(d => this.markDone(d.item, d.evidence, d.by));
		return pending.length > 0;
	}

	/** Whether item `n` still needs a change (or the reason why none is needed). */
	needsChange(n: number): boolean {
		return lacksChange(this.item(n));
	}

	/** Why a change item without a change of its own counts as done (the AI's words); undefined: it does not. */
	private whyNoChange(words: string | undefined): string | undefined {
		return noChangeReason(words) ?? (anyChange(this.timeline) ? words?.trim() || undefined : undefined);
	}

	/** The question about change items without a change, before the run ends. */
	private unchangedText(left: readonly IIntentItem[], reason: string): string {
		const names = left.map(it => `item ${it.n} (${it.title})`).join(', ');
		return anyChange(this.timeline)
			? `no change is recorded for ${names}. If something is missing there, do it now. If other changes cover it, change nothing more: answer again and say what covers it.`
			: `nothing was changed for ${names}. Make the change now, or ${reason}`;
	}

	/**
	 * The reminder to write, when the change item worked on had enough steps without output; undefined: not due. It never
	 * ends anything; the caller leaves it out while another message about the same stall is due.
	 */
	writeReminder(): string | undefined {
		const it = this.item(this.active);
		const idle = it && this.idle.get(it.n);
		if (!this.twoRounds || it?.output !== 'change' || !idle || idle.steps < idle.next) {
			return undefined;
		}
		const again = idle.gap > REMIND_TO_WRITE_AFTER;
		idle.gap *= 2;
		idle.next = idle.steps + idle.gap;
		this.timeline.entries.push({ k: 'replan', item: it.n, approach: '', why: '', remind: idle.steps });
		return `Item ${it.n} (${it.title}): ${idle.steps} steps ${it.made?.changes.length ? 'since its last change' : 'and no change yet'}. Write a first working version of this piece now with what you know, and look up the rest when you need it.${again ? ` Too large? ${STEP_FIELDS.decision} "split: <piece> | <piece>".` : ''}`;
	}

	/** Before a call that ends the run (`done`: its item_done): once, what to do about change items without a change. */
	endReminder(done?: IStepFields['done']): string | undefined {
		for (const d of done ? [done, ...(done.also ?? [])] : []) {
			if (d.item !== undefined && this.whyNoChange(d.evidence)) {
				this.markDone(d.item, d.evidence, d.item);
			}
		}
		const left = this.timeline.items.filter(it => lacksChange(it) && it.state !== 'failed');
		if (!left.length || this.finalReminded || this.light) {
			return undefined;
		}
		this.finalReminded = true;
		return `Not yet: ${this.unchangedText(left, `send ${STEP_FIELDS.done} "<n>: no change needed: <why>".`)}`;
	}

	/** Splits item `n`: the first piece keeps its number and what it had, the others get new numbers right after it. */
	private splitItem(n: number, wanted: readonly IIntentPlanItem[], why: string, fromStep?: number): boolean {
		const items = this.timeline.items;
		const i = items.findIndex(x => x.n === n);
		const pieces = joinOver(wanted, Math.min(MAX_SPLIT_PIECES, MAX_RUN_PIECES - items.length + 1));
		if (i < 0 || this.finished(n) || pieces.length < 2) {
			return false;
		}
		const { whyHere: _whyHere, ...old } = items[i];
		const outputOf = (p: IIntentPlanItem) => p.output ?? old.output;
		const first = pieces[0];
		// CI-255: the goal stays the item's first title and done-when, whatever it is split into
		const goal = this.goalOf(n);
		const part = { first: { title: goal.title, doneWhen: goal.doneWhen }, goal: goal.n };
		items[i] = { ...old, title: first.title, doneWhen: first.doneWhen, output: outputOf(first), ...part };
		const numbers = [n];
		for (const p of pieces.slice(1)) {
			const next = Math.max(...items.map(x => x.n)) + 1;
			items.push({ n: next, title: p.title, doneWhen: p.doneWhen, ...(outputOf(p) ? { output: outputOf(p) } : {}), state: 'open', ...part });
			// a split gives no new stalls (MAX_STALLS_PER_ITEM stays a hard total)
			this.stalls.set(next, this.stalls.get(n) ?? 0);
			numbers.push(next);
		}
		this.timeline.order.splice(this.timeline.order.indexOf(n) + 1, 0, ...numbers.slice(1));
		this.timeline.entries.push({ k: 'replan', item: n, approach: '', why, split: numbers, was: old.title, ...(fromStep !== undefined ? { byModel: true, fromStep } : {}) });
		this.notsInRow.delete(n);
		this.idle.delete(n);
		this.wasSplit = true;
		return true;
	}

	/** What the model reads about the split of item `n`. */
	private splitText(n: number): string {
		const e = [...this.timeline.entries].reverse().find(x => x.k === 'replan' && x.item === n && x.split);
		const lines = e?.k === 'replan' ? (e.split ?? []).map(k => this.item(k)).filter((x): x is IIntentItem => !!x).map(x => planItemLine(x.n, x)) : [];
		return `Item ${n} is split into smaller pieces:\n${lines.join('\n')}\nOrder: ${this.timeline.order.join(' → ')}. Finish item ${n} first.${this.item(n)?.first ? ` The goal stays: ${this.item(n)!.first!.title}${this.item(n)!.first!.doneWhen ? ` (done when: ${this.item(n)!.first!.doneWhen})` : ''}.` : ''}`;
	}

	/** The items as they are now, for the task of a new conversation (empty when nothing was split). */
	splitPlanBlock(): string {
		return this.wasSplit ? `\nItems were split since; the plan is now:\n${this.timeline.items.map(x => planItemLine(x.n, x)).join('\n')}\nOrder: ${this.timeline.order.join(' → ')}` : '';
	}

	/** UI-190: a change ran: link it to an earlier change of the same target it redoes (a failed one) or overwrites. */
	private afterChange(e: IIntentStepEntry): void {
		const p = this.prints.get(e.no!);
		if (e.state === 'failed' && e.fixes) {
			// the fix itself failed: the wrong step is not fixed
			const mark = this.stepNo(e.fixes.step)?.wrong;
			if (mark && mark.fixedIn === e.no) {
				delete mark.fixedIn;
				for (const s of this.steps()) {
					if (s.decision?.fixedBy === e.no) {
						delete s.decision!.fixedBy;
					}
				}
			}
			return;
		}
		if (e.state !== 'ok' || !p) {
			return;
		}
		const earlier = this.steps().filter(s => s.change && s.no !== undefined && s.no < e.no! && this.prints.get(s.no)?.target === p.target && s.wrong?.fixedIn === undefined);
		const failed = earlier.filter(s => s.state === 'failed').at(-1);
		if (failed && !e.fixes) {
			failed.wrong = { ...(failed.wrong ?? { status: 'wrong' }), failed: true, fixedIn: e.no, fixAuto: true, ...(failed.wrong?.why || failed.wrong?.signal ? {} : { why: failed.got }) };
			e.fixes = { step: failed.no!, auto: true };
			return;
		}
		const over = earlier.filter(s => s.state === 'ok').reverse().find(s => {
			const q = this.prints.get(s.no!)!;
			if (p.whole || /delete/.test(e.tool)) {
				return true;
			}
			if (q.fields.length && p.fields.some(f => q.fields.includes(f))) {
				return true;
			}
			return !!(q.newText && p.oldText && Math.min(q.newText.trim().length, p.oldText.trim().length) >= 8 && (q.newText.includes(p.oldText) || p.oldText.includes(q.newText)));
		});
		if (!over || e.fixes?.step === over.no) {
			return;
		}
		const q = this.prints.get(over.no!)!;
		const reverted = q.oldText !== undefined && p.newText !== undefined && q.oldText === p.newText && p.oldText === q.newText;
		// allow-any-unicode-next-line
		const signal = `step ${e.no} ${reverted ? 'reverted it' : 'changed the same thing again'}`;
		over.wrong = { ...(over.wrong ?? { status: 'suspect' }), signal, fixedIn: e.no, fixAuto: true };
		e.fixes ??= { step: over.no!, auto: true };
		this.checks.push(`Step ${e.no} ${reverted ? 'reverted' : 'changed again'} what step ${over.no} (${over.act}) changed. If step ${over.no} was wrong, say why: ${STEP_FIELDS.decision} "fix ${over.no}: <why it was wrong>".`);
	}

	/**
	 * CI-251: a step (also a command) that changed `files`, or the target of an earlier step, settles every earlier change
	 * of the same target that failed or was wrong.
	 */
	private linkFixed(e: IIntentStepEntry, files: readonly string[]): void {
		const own = e.no !== undefined ? this.prints.get(e.no)?.target : undefined;
		if (e.no === undefined || (!files.length && !own)) {
			return;
		}
		for (const s of this.steps()) {
			const target = s.no !== undefined && s.no < e.no ? this.prints.get(s.no)?.target : undefined;
			if (!target || s.wrong?.fixedIn !== undefined || (s.state !== 'failed' && !s.wrong)) {
				continue;
			}
			if (target !== own && !(target.startsWith('file:') && files.some(f => isSameFile(f, target.slice('file:'.length))))) {
				continue;
			}
			const failed = s.state === 'failed';
			s.wrong = { ...(s.wrong ?? { status: 'wrong', why: s.got }), ...(failed ? { failed: true } : {}), fixedIn: e.no, fixAuto: true };
			for (const d of this.steps()) {
				if (d.decision?.kind === 'fix' && d.decision.fixStep === s.no) {
					d.decision.fixedBy = e.no;
				}
			}
			// the newest one it settles
			if (!e.fixes || (e.fixes.auto && e.fixes.step < s.no!)) {
				e.fixes = { step: s.no!, auto: true };
			}
			if (this.pendingFix?.step === s.no) {
				this.pendingFix = undefined;
			}
		}
	}

	/**
	 * UI-190 (UI-186): the answer claims a change that failed: the newest failed change step not fixed is flagged (the
	 * completion check found the claim). Returns whether a step was flagged.
	 */
	onFalseClaim(claim: string): boolean {
		const e = this.steps().filter(s => s.change && s.state === 'failed' && s.wrong?.fixedIn === undefined).at(-1);
		if (!e) {
			return false;
		}
		const quote = clip(str(claim), 120);
		// allow-any-unicode-next-line
		const signal = `it failed, but the answer says it succeeded: "${quote}"`;
		e.wrong = { ...(e.wrong ?? {}), status: e.wrong?.status ?? 'suspect', signal, failed: true };
		if (!e.progress || e.progress.auto) {
			e.progress = { level: 'back', why: signal, auto: true };
		}
		return true;
	}

	/** UI-190: the change steps that were (or may have been) wrong and are not fixed (a failed change counts once it was claimed). */
	unfixed(): IIntentStepEntry[] {
		return unfixedSteps(this.timeline);
	}

	/**
	 * UI-190: before the final answer is taken: one line (once per answer) when a wrong change is not fixed: fix it now
	 * or say so in the answer. Undefined: nothing to say.
	 */
	finalReminder(): string | undefined {
		// a failed change: nothing was changed; a claim of it is corrected by the completion check (UI-186)
		const open = this.unfixed().filter(e => !e.wrong?.failed);
		// CI-249: a change item without a change, unless the answer itself says it was not done
		const unchanged = this.timeline.items.filter(it => lacksChange(it) && it.state !== 'failed' && this.parsedEval?.items.get(it.n)?.verdict !== 'not');
		// UI-196 (Standard): no fix round (the Decision field is not asked for)
		if ((!open.length && !unchanged.length) || this.finalReminded || this.light) {
			return undefined;
		}
		this.finalReminded = true;
		const ask = unchanged.length ? this.unchangedText(unchanged, 'give the reason in the [eval] block: "item <n>: met: no change needed: <why>; progress: done".') : '';
		const noChange = ask.charAt(0).toUpperCase() + ask.slice(1);
		if (!open.length) {
			return noChange;
		}
		return (noChange ? `${noChange} ` : '') + open.map(e => `Not fixed: step ${e.no} (${e.act}) ${e.wrong?.why ? `was wrong: ${e.wrong.why}` : `may be wrong: ${e.wrong?.signal ?? ''}`}.`).join(' ') + ` Fix it now (${STEP_FIELDS.decision} "fix <step>: <why it was wrong>"), or say in your answer that it was not fixed and why.`;
	}

	/** Marks item `n` done (`by`: the item of the call that said so). */
	private markDone(n: number, evidence: string, by: number): void {
		const it = this.item(n);
		if (!it || it.state === 'done') {
			return;
		}
		if (lacksChange(it)) {
			// CI-249: a change item is not done with nothing changed, unless the AI says why
			const why = this.whyNoChange(evidence);
			if (!why) {
				this.checks.push(`Item ${n} is not done yet: no file, ticket or template was changed for it. Make the change, or send ${STEP_FIELDS.done} "${n}: no change needed: <why>".`);
				return;
			}
			it.noChange = clip(why, MAX_MADE_CHARS);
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
		if (it.output === 'answer' && this.twoRounds && evidence && !it.made?.found.length) {
			// CI-249: its answer is its finding
			this.addMade(this.madeOf(it).found, evidence);
		}
		if (coveredBy !== undefined) {
			it.coveredBy = coveredBy;
		}
		const goal = this.goalNo(n);
		this.movedByFact.add(goal);
		if (it.first?.doneWhen && !this.light && !this.timeline.items.some(x => this.goalNo(x.n) === goal && !this.finished(x.n))) {
			// CI-255: the pieces are finished; the first done-when is still what was asked for
			this.checks.push(`All parts of "${it.first.title}" are finished. It is done when: ${it.first.doneWhen}. If no result shows that yet, show it now or say what is missing.`);
		}
		this.timeline.entries.push({ k: 'done', item: n, evidence, ...(coveredBy !== undefined ? { coveredBy } : {}) });
		this.notsInRow.delete(n);
		if (this.active === n) {
			this.activate(this.nextOpen());
		}
	}

	/** Whether a re-plan is due now (after a step's results): 2 "not" verdicts in a row, or no progress (`stalled`: the last calls brought nothing new). */
	replanDue(stalled = false): IReplanDue | undefined {
		for (const [n, count] of this.notsInRow) {
			// CI-247: in the last round only a stall gives an item up; "not" checks alone still bring something new
			const lastChange = this.twoRounds && ((this.roundOf(n) >= PLAN_ROUNDS && this.replansOf(n) >= MAX_REPLANS_PER_ITEM) || (this.notChanges.get(n) ?? 0) >= MAX_STALLS_PER_ITEM);
			if (count >= NOT_VERDICTS_BEFORE_REPLAN && !this.finished(n) && (stalled || !lastChange)) {
				return { item: n, trigger: `the last ${count} steps did not meet their reason` };
			}
		}
		if (stalled && this.active !== undefined && !this.finished(this.active)) {
			return { item: this.active, trigger: 'the last calls brought nothing new' };
		}
		return undefined;
	}

	private roundOf(n: number): number {
		return this.rounds.get(n) ?? 1;
	}

	/** CI-247: a step of item `n` really changed a file: its changes of approach start again (MAX_STALLS_PER_ITEM does not). */
	onRealChange(index: number): void {
		const e = this.timeline.entries[index];
		if (this.twoRounds && e?.k === 'step' && !this.finished(e.item) && !this.isAside(e.item)) {
			this.rounds.delete(e.item);
			this.replans.delete(e.item);
		}
	}

	/** CI-247: whether the next stall of item `n` is its last one, whatever it changed in between. */
	private lastStall(n: number): boolean {
		return this.twoRounds && (this.stalls.get(n) ?? 0) + 1 >= MAX_STALLS_PER_ITEM;
	}

	/** Why item `n` gets no further change of approach now. */
	capReason(n: number, trigger: string, stalled = false): string {
		if (stalled && this.lastStall(n)) {
			return `no progress ${MAX_STALLS_PER_ITEM} times in this run (${trigger})`;
		}
		const second = this.roundOf(n) > 1;
		return `no progress after ${second ? `${PLAN_ROUNDS} rounds with ` : ''}${second ? PLAN_ROUNDS * MAX_REPLANS_PER_ITEM : MAX_REPLANS_PER_ITEM} changes of approach (${trigger})`;
	}

	/** CI-247: everything tried for item `n`, one line each (the same line once, with how often), oldest first. */
	tried(n: number): string[] {
		return [...(this.triedBefore.get(n) ?? []), ...triedOf(this.timeline, n)].slice(-MAX_TRIED_LINES);
	}

	/** CI-247: the items that could not be finished after both rounds, each with why. */
	notDone(): string[] {
		return notDoneItems(this.timeline);
	}

	/** CI-247: whether nothing is left to work on (set-aside items are left). */
	get allFinished(): boolean {
		return this.timeline.items.every(it => this.finished(it.n));
	}

	/** Starts the second round of item `n`; its fresh approach is the first change of it. */
	private startSecondRound(n: number): void {
		this.rounds.set(n, PLAN_ROUNDS);
		this.replans.set(n, 1);
		this.replanAt.set(n, this.stepCount);
		const it = this.item(n);
		if (it) {
			it.state = 'open';
		}
		this.activate(n);
	}

	/**
	 * CI-247: comes back to the first set-aside item when no other item is left to work on (`now`: the run is about to
	 * end, so at once): its second round starts. Undefined: nothing to come back to.
	 */
	takeReturn(now = false): number | undefined {
		const n = this.timeline.order.find(x => this.isAside(x));
		if (n === undefined || (!now && this.nextOpen() !== undefined)) {
			return undefined;
		}
		this.startSecondRound(n);
		return n;
	}

	/** CI-247: before a call that ends the run (`done`: its item_done): whether set-aside items are still left. */
	asideLeft(done?: IStepFields['done']): boolean {
		for (const d of done ? [done, ...(done.also ?? [])] : []) {
			if (d.item !== undefined && this.isAside(d.item)) {
				this.markDone(d.item, d.evidence, d.item);
			}
		}
		return this.timeline.items.some(it => it.state === 'aside');
	}

	/** CI-247: an answer without a tool call came: the set-aside items its [eval] block checks "met" are done; whether others are left. */
	asideLeftAfterAnswer(): boolean {
		for (const [n, said] of this.parsedEval?.items ?? []) {
			if (said.verdict === 'met' && this.isAside(n) && (!lacksChange(this.item(n)) || this.whyNoChange(said.why))) {
				this.markDone(n, lacksChange(this.item(n)) ? said.why ?? '' : said.conclusion ?? said.why ?? '', n);
			}
		}
		return this.asideLeft();
	}

	/** Re-plans of item `n` so far. */
	replansOf(n: number): number {
		return this.replans.get(n) ?? 0;
	}

	/**
	 * A re-plan of item `n` is due: 'call' (make the re-plan call, then {@link applyReplan}) or 'cap' (the item had
	 * MAX_REPLANS_PER_ITEM already: it is now "could not finish" and the next item is active). CI-247 (`twoRounds`), after
	 * the first round: 'aside' (it waits until the others are finished) or, as the only item left, 'fresh' (its second
	 * round starts now: make the call with everything tried). `stalled`: the calls brought nothing new (counted toward
	 * MAX_STALLS_PER_ITEM), else its checks said "not".
	 */
	startReplan(n: number, reason: string, stalled = false): 'call' | 'cap' | 'aside' | 'fresh' {
		this.notsInRow.delete(n);
		this.replanAt.set(n, this.stepCount);
		// CI-249: a change of approach is a message of its own: the reminder to write waits for a new row of steps
		const idle = this.idleOf(n);
		idle.next = Math.max(idle.next, idle.steps + REMIND_TO_WRITE_AFTER);
		const last = stalled && this.lastStall(n);
		const total = stalled ? this.stalls : this.notChanges;
		total.set(n, (total.get(n) ?? 0) + 1);
		if (last || this.replansOf(n) >= MAX_REPLANS_PER_ITEM) {
			const it = this.item(n);
			if (!last && this.twoRounds && it && this.roundOf(n) < PLAN_ROUNDS) {
				if (!this.timeline.items.some(x => x.n !== n && !this.finished(x.n))) {
					this.startSecondRound(n);
					return 'fresh';
				}
				it.state = 'aside';
				this.timeline.entries.push({ k: 'replan', item: n, approach: '', why: reason, aside: true });
				if (this.active === n || this.active === undefined) {
					this.active = undefined;
					this.activate(this.nextOpen());
				}
				return 'aside';
			}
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
	applyReplan(n: number, d: IReplanDecision, back?: 'return' | 'only'): void {
		// CI-249: the item is split; without room for more items its first piece is the new approach
		if (d.pieces && this.splitItem(n, d.pieces, d.why)) {
			return;
		}
		if (d.pieces) {
			d = { ...d, approach: d.approach || d.pieces[0].title };
		}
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
		this.timeline.entries.push({ k: 'replan', item: n, approach: d.approach, why: d.why, ...(d.answerNow ? { answerNow: true } : {}), ...(order ? { order } : {}), ...(back ? { back } : {}) });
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

	/** The message the model gets after a re-plan (or the cap); ends with the language rule. `back`, `extra`: CI-247. */
	replanMessage(n: number, outcome: 'cap' | 'aside' | IReplanDecision, languageRule?: string, back?: 'return' | 'only', extra = '', goalWhy?: string): string {
		const it = this.item(n);
		const name = `item ${n}${it ? ` (${it.title})` : ''}`;
		const next = this.active !== undefined && this.active !== n ? ` Go on with item ${this.active}.` : '';
		let text: string;
		const last = this.timeline.entries.at(-1);
		if (typeof outcome === 'object' && last?.k === 'replan' && last.split) {
			text = `PLAN CHANGE. ${this.splitText(n)}${outcome.why ? ` Why: ${outcome.why}` : ''}`;
		} else if (goalWhy && outcome === 'aside') {
			// CI-255
			text = `PLAN CHANGE: ${name}${this.timeline.items.some(x => x.n !== n && x.state === 'aside' && this.goalNo(x.n) === this.goalNo(n)) ? ' and the other parts of its goal are' : ' is'} set aside for now: ${goalWhy}. You come back when the other items are finished.${next}`;
		} else if (goalWhy && outcome === 'cap') {
			text = `PLAN CHANGE: ${name} could not be finished: ${goalWhy}, also with other strategies. Stop working on it; in the final answer say it was not done and why.${next}`;
		} else if (goalWhy && typeof outcome === 'object' && !outcome.answerNow) {
			text = `CHANGE YOUR STRATEGY for ${name}: ${goalWhy}. Leave the way you were on. New approach: ${outcome.approach}${outcome.why ? ` Why: ${outcome.why}` : ''} First show with one small step that it can work.`;
		} else if (outcome === 'aside') {
			text = `PLAN CHANGE: ${name} is set aside for now after ${MAX_REPLANS_PER_ITEM} changes of approach. It is not given up: you come back to it when the other items are finished.${next}`;
		} else if (back && outcome !== 'cap') {
			const tried = this.tried(n).filter(l => l !== clip(`approach: ${outcome.approach}`, MAX_TRIED_CHARS));
			text = `${back === 'return' ? `BACK TO ${name}, which was set aside.` : `PLAN CHANGE for ${name}: ${MAX_REPLANS_PER_ITEM} changes of approach did not work.`} Work on it now with a fresh approach: ${outcome.approach}${outcome.why ? ` Why: ${outcome.why}` : ''}\nAlready tried for it, do not repeat it:\n${tried.map(l => `- ${l}`).join('\n')}`;
		} else if (outcome === 'cap') {
			text = `PLAN CHANGE: ${name} could not be finished${(this.stalls.get(n) ?? 0) >= MAX_STALLS_PER_ITEM ? `: no progress ${MAX_STALLS_PER_ITEM} times` : ` after ${this.roundOf(n) > 1 ? `${PLAN_ROUNDS} rounds with ${PLAN_ROUNDS * MAX_REPLANS_PER_ITEM}` : MAX_REPLANS_PER_ITEM} changes of approach`}. Stop working on it; in the final answer say it was not done and why.${next}`;
		} else if (outcome.answerNow) {
			text = `PLAN CHANGE: answer ${name} now with what is known${outcome.why ? ` (${outcome.why})` : ''}; no more calls for it.${next}`;
		} else {
			const order = this.timeline.entries[this.timeline.entries.length - 1];
			const reordered = order?.k === 'replan' && order.order ? ` New order of the items left: ${order.order.join(' → ')}.` : '';
			text = `PLAN CHANGE for ${name}: the last steps did not work. New approach: ${outcome.approach || '(none given)'}${outcome.why ? ` Why: ${outcome.why}` : ''}${reordered} Do not repeat what was tried.`;
		}
		text += extra;
		return languageRule?.trim() ? `${text} ${languageRule.trim()}` : text;
	}

	/**
	 * The note the model gets after a step's tool results (a separate message, never inside a tool result, so results
	 * stay as the tools gave them): a plan of 2+ items: its status every step; UI-190: the number of each change step
	 * that ran ("[step 4 = Updated ticket X]", so a fix can name it) and the lines about changes that may be wrong; a
	 * call of the step came without the step fields: a one-line reminder, at most once every REMINDER_EVERY_STEPS steps.
	 * Undefined: nothing to say.
	 */
	stepNote(step: number, fieldsMissing: boolean): string | undefined {
		const parts: string[] = [];
		if (this.timeline.items.length > 1) {
			parts.push(this.statusLine());
		}
		const ofStep = this.steps().filter(e => e.step === step && e.state !== 'blocked');
		// CI-256: several calls, not only reads: each result needs its own check
		const several = !this.light && ofStep.length > 1 && !ofStep.every(onlyRead);
		const named = several ? ofStep : ofStep.filter(e => e.change);
		if (named.length) {
			parts.push(named.map(e => `[step ${e.no} = ${e.act}${e.state === 'failed' ? ': FAILED' : ''}]`).join(' ') + (several ? ` Check each by its number: ${STEP_FIELDS.last} "${ofStep[0].no} met: <why>; ${ofStep[1].no} not: <why>".` : ''));
		}
		// UI-196 (Standard): the lines asking for a "fix N" Decision are not sent (that field is not asked for)
		const checks = this.checks.splice(0);
		if (!this.light) {
			parts.push(...checks);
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
		const fields = this.light ? [STEP_FIELDS.item, STEP_FIELDS.why, STEP_FIELDS.expect] : [STEP_FIELDS.item, STEP_FIELDS.why, STEP_FIELDS.expect, STEP_FIELDS.last, STEP_FIELDS.progress, STEP_FIELDS.decision];
		return `${it ? `Working on item ${it.n}: ${it.title}. ` : ''}Fill ${fields.join('/')} on every tool call.`;
	}

	/** The short plan block re-sent with each step's results (instead of growing prose). */
	statusLine(): string {
		const word = (it: IIntentItem) => it.state === 'active' ? 'working' : it.state === 'answered' ? 'answer with what is known' : it.state === 'failed' ? 'could not finish' : it.state === 'aside' ? 'set aside, comes later' : it.state;
		const parts = this.timeline.order.map(n => this.item(n)).filter((i): i is IIntentItem => !!i).map(it => `${it.n} ${word(it)}`);
		const fields = this.light ? [STEP_FIELDS.item, STEP_FIELDS.why, STEP_FIELDS.expect] : [STEP_FIELDS.item, STEP_FIELDS.why, STEP_FIELDS.expect, STEP_FIELDS.last, STEP_FIELDS.progress, STEP_FIELDS.decision];
		return `[PLAN: ${parts.join(' · ')}. Send ${fields.join(', ')} with each call; ${STEP_FIELDS.done} when an item is finished.]`;
	}

	/**
	 * UI-190: a reply without tool calls (an answer): its [eval] block is read (the last step's check and progress, the
	 * final evaluation) and taken out; returns the answer without it. A later answer (one sent back) replaces it.
	 */
	onAnswer(text: string): string {
		const parsed = parseFinalEval(text);
		this.parsedEval = parsed;
		const last = this.steps().at(-1);
		if (last && parsed?.last && !last.verdict) {
			// the last turn's calls (parallel calls of the same item) share the answer's check of the last step
			const turn = this.steps().filter(e => e.step === last.step && e.item === last.item && !e.verdict);
			for (const s of turn) {
				if (parsed.last.verdict) {
					s.verdict = parsed.last.verdict;
					if (parsed.last.why) {
						s.verdictWhy = parsed.last.why;
					}
				}
				if (parsed.last.progress) {
					s.progress = { level: parsed.last.progress, ...(parsed.last.progressWhy ? { why: parsed.last.progressWhy } : {}) };
				}
				this.flagJudged(s);
			}
			if (parsed.last.found) {
				this.addFinding(last, parsed.last.found);
			}
		}
		// CI-249: "item 2: met: no change needed: <why>"
		this.settleDone();
		for (const [n, said] of parsed?.items ?? []) {
			const words = said.why ?? said.conclusion;
			if (said.verdict === 'met' && lacksChange(this.item(n)) && this.whyNoChange(words)) {
				this.markDone(n, words!, n);
			}
		}
		return parsed ? stripFinalEval(text) : text;
	}
	private parsedEval: IParsedEval | undefined;

	/**
	 * The run ended: a step still running is stopped; an item not done is "answered" when the run gave its answer and the
	 * item was worked on or the answer covers it, else it stays open (shown "not finished"). UI-190: the last step gets
	 * its check / progress / decision from code when the answer gave none (marked auto), and the final evaluation is made.
	 */
	finish(stopReason: string, answered: boolean): void {
		for (const e of this.timeline.entries) {
			if (e.k === 'step' && e.state === 'running') {
				e.state = 'failed';
			}
		}
		// CI-247: an item that had both rounds is not done, whatever the answer's own check says
		// CI-249: nor is a change item without a change (after the question "is something missing?" the answer is taken)
		this.settleDone();
		const asked = this.finalReminded && stopReason === 'done' && answered && anyChange(this.timeline);
		const failed = this.twoRounds ? this.timeline.items.filter(it => it.state === 'failed' || (lacksChange(it) && !asked)) : [];
		if (failed.length) {
			const said = new Map(this.parsedEval?.items ?? []);
			for (const it of failed) {
				const own = said.get(it.n);
				said.set(it.n, { ...(own?.conclusion ? { conclusion: own.conclusion } : {}), verdict: 'not', ...(own?.verdict !== 'met' && own?.why ? { why: own.why } : it.evidence ? { why: it.evidence } : lacksChange(it) ? { why: NO_CHANGE_MADE } : {}), progress: own?.progress && own.progress !== 'done' ? own.progress : 'none' });
			}
			this.parsedEval = { items: said, ...(this.parsedEval?.last ? { last: this.parsedEval.last } : {}), ...(this.parsedEval?.done?.yes === false ? { done: this.parsedEval.done } : {}), ...(this.parsedEval?.next && this.parsedEval.next.kind !== 'done' ? { next: this.parsedEval.next } : {}) };
		}
		for (const it of this.timeline.items) {
			if (it.state === 'aside') {
				it.state = 'open';
			} else if (it.state === 'active' || it.state === 'open') {
				it.state = stopReason === 'done' && answered ? 'answered' : 'open';
			}
		}
		const last = this.steps().at(-1);
		if (last && last.no !== undefined) {
			const missed: StepPart[] = [];
			if (!last.verdict) {
				missed.push('check');
			}
			if (!last.progress) {
				missed.push('progress');
				last.progress = autoProgress(last);
			}
			if (!last.decision) {
				// the answer is the last step's decision (no tool call follows)
				last.decision = { kind: 'continue', auto: true };
			}
			if (missed.length) {
				last.auto = [...new Set([...(last.auto ?? []), ...missed])];
			}
		}
		this.timeline.ended = true;
		// an item the answer's own check says was not done is not "answered" (shown "not finished")
		for (const [n, said] of this.parsedEval?.items ?? []) {
			const it = this.item(n);
			if (it && it.state === 'answered' && said.verdict === 'not') {
				it.state = 'open';
			}
		}
		this.timeline.final = buildFinalEval(this.timeline, this.parsedEval);
	}

	/** A copy of the timeline (for events and saving). */
	snapshot(): IIntentTimeline {
		return JSON.parse(JSON.stringify(this.timeline));
	}
}

/** CI-251: whether a step's call failed or was refused (a repeated read that was skipped is neither). */
function callFailed(e: IIntentStepEntry): boolean {
	return e.state === 'failed' || (e.state === 'blocked' && blockedWord(e, WORDS) === WORDS.blocked);
}

const RANK: Readonly<Record<StepVerdict, number>> = { not: 0, partly: 1, met: 2 };

/** CI-251: the check of a step: a failed call never met anything, whatever the AI said (also in runs saved before). */
export function stepVerdict(e: IIntentStepEntry): StepVerdict | undefined {
	return e.verdict === 'met' && callFailed(e) ? 'not' : e.verdict;
}

/** UI-190: the coarse progress of a step derived from its check (marked auto): met: moved forward, not: none. */
function autoProgress(e: IIntentStepEntry): IStepProgress {
	if (e.wrong) {
		return { level: 'back', auto: true };
	}
	if (e.made === 'none') {
		// CI-249: it met its expectation, but it produced nothing
		return { level: 'none', auto: true };
	}
	switch (stepVerdict(e)) {
		case 'met': return { level: 'forward', auto: true };
		case 'partly': return { level: 'little', auto: true };
		case 'not': return { level: 'none', auto: true };
	}
	return { level: e.state === 'failed' || e.state === 'blocked' ? 'none' : 'unknown', auto: true };
}

/** UI-190: the decision derived from the check (marked auto): met / partly: continue; not: fix (a change) or change direction. */
function autoDecision(e: IIntentStepEntry): IStepDecision {
	if (e.verdict === 'not' || e.state === 'failed') {
		return e.change ? { kind: 'fix', ...(e.no !== undefined ? { fixStep: e.no } : {}), auto: true } : { kind: 'change', auto: true };
	}
	return { kind: 'continue', auto: true };
}

/** UI-190: the change steps that were (or may have been) wrong and are not fixed. */
export function unfixedSteps(t: IIntentTimeline): IIntentStepEntry[] {
	return t.entries.filter((e): e is IIntentStepEntry => e.k === 'step' && !!e.wrong && e.wrong.fixedIn === undefined);
}

/** What is left of a run in words ("item 2, fix step 3, redo step 5"). */
function leftTextOf(left: readonly { readonly n: number }[], open: readonly { readonly step: number; readonly failed?: boolean }[]): string {
	return [...left.map(it => `item ${it.n}`), ...open.map(w => w.failed ? `redo step ${w.step}` : `fix step ${w.step}`)].join(', ');
}

/**
 * UI-190: the final evaluation: what the model's [eval] block said, every missing part filled from the recorded steps
 * (marked auto): per item check and progress from its state; the wrong changes always from the steps; done when every
 * item is done or answered and no wrong change is left; the next decision from what is left.
 */
export function buildFinalEval(t: IIntentTimeline, said: IParsedEval | undefined): IFinalEval {
	const wrong = t.entries.filter((e): e is IIntentStepEntry => e.k === 'step' && !!e.wrong).map(e => ({
		step: e.no ?? 0, act: e.act ?? e.tool,
		...(e.wrong!.why || e.wrong!.signal ? { why: e.wrong!.why ?? e.wrong!.signal } : {}),
		...(e.wrong!.fixedIn !== undefined ? { fixedIn: e.wrong!.fixedIn } : {}),
		...(e.wrong!.status === 'suspect' ? { suspect: true } : {}),
		...(e.wrong!.failed ? { failed: true } : {})
	}));
	const items = t.items.map(it => {
		const s = said?.items.get(it.n);
		const lastProgress = [...t.entries].reverse().find((e): e is IIntentStepEntry => e.k === 'step' && e.item === it.n && !!e.progress)?.progress;
		// an item the run answered (UI-188 "answered") counts as met, like its check mark in the list
		const check: StepVerdict = it.state === 'done' || it.state === 'answered' ? 'met' : 'not';
		const progress: ProgressLevel = it.state === 'done' || it.state === 'answered' ? 'done' : lastProgress?.level ?? 'none';
		const autoWhy = it.state === 'done' ? it.evidence || undefined : it.state === 'failed' ? it.evidence : undefined;
		// the item's answer: the AI's "conclusion n:" line, else its evidence / its check's reason (auto)
		const autoConclusion = it.evidence || s?.why || autoWhy;
		const conclusion = s?.conclusion ? { conclusion: s.conclusion } : autoConclusion ? { conclusion: autoConclusion, conclusionAuto: true } : {};
		if (s?.verdict && s.progress) {
			return { n: it.n, check: s.verdict, ...(s.why ? { why: s.why } : {}), progress: s.progress, ...(s.progressWhy ? { progressWhy: s.progressWhy } : {}), ...conclusion };
		}
		return { n: it.n, check: s?.verdict ?? check, ...(s?.why ?? autoWhy ? { why: s?.why ?? autoWhy } : {}), progress: s?.progress ?? progress, ...(s?.progressWhy ? { progressWhy: s.progressWhy } : {}), auto: true, ...conclusion };
	});
	const open = wrong.filter(w => w.fixedIn === undefined);
	const left = t.items.filter(it => it.state !== 'done' && it.state !== 'answered');
	const leftText = leftTextOf(left, open);
	const doneAuto = !left.length && !open.length;
	const done = said?.done ? { done: said.done.yes, ...(said.done.why ? { doneWhy: said.done.why } : {}) } : { done: doneAuto, ...(leftText ? { doneWhy: leftText } : {}), doneAuto: true };
	const next = said?.next ? { ...said.next } : doneAuto ? { kind: 'done' as const, auto: true } : { kind: 'continue' as const, ...(leftText ? { text: leftText } : {}), auto: true };
	return { items, wrong, ...done, next };
}

// ---------------------------------------------------------------------------------------------------------------------
// What the user sees (shared by Agent Central and the AI Agent card)

export interface IntentWords {
	readonly understood: string;
	readonly order: string;
	readonly because: string;
	readonly doneWhen: string;
	readonly state: Readonly<Record<IntentItemState, string>>;
	readonly notDone: string;
	readonly notFinished: string;
	readonly verdict: Readonly<Record<StepVerdict, string>>;
	readonly corrected: (said: StepVerdict) => string;
	readonly noReason: string;
	readonly changed: string;
	readonly answerNow: string;
	readonly capped: string;
	readonly aside: string;
	readonly back: Readonly<Record<'return' | 'only', string>>;
	readonly covered: (n: number) => string;
	readonly doneLine: string;
	readonly newOrder: string;
	readonly running: string;
	readonly failed: string;
	readonly blocked: string;
	readonly skipped: string;
	// UI-190
	readonly part: Readonly<Record<'why' | 'expect' | 'action' | 'result' | 'check' | 'progress' | 'decision', string>>;
	readonly stepNo: (n: number) => string;
	readonly auto: string;
	readonly autoMissing: string;
	readonly notGiven: string;
	readonly notChecked: string;
	readonly level: Readonly<Record<ProgressLevel, string>>;
	readonly decision: Readonly<Record<DecisionKind, string>>;
	readonly fixStep: (n: number) => string;
	readonly fixDoneIn: (n: number) => string;
	readonly fixNotDone: string;
	readonly wrongFixed: (n: number) => string;
	readonly wrongNotFixed: string;
	readonly maybeWrongFixed: (n: number) => string;
	readonly maybeWrongNotFixed: string;
	readonly failedRedone: (n: number) => string;
	readonly failedNotRedone: string;
	readonly fixing: (n: number) => string;
	readonly whyWrong: string;
	readonly whyFix: string;
	readonly itemsDone: (done: number, total: number) => string;
	readonly stepCounts: (steps: number, met: number, partly: number, not: number) => string;
	readonly gateLine: (g: IGateCounts) => string;
	readonly finalHead: string;
	readonly wrongChanges: string;
	readonly requestDone: (yes: boolean) => string;
	readonly next: Readonly<Record<'done' | 'continue' | 'new', string>>;
	readonly modelChanged: string;
	readonly conclusion: string;
	readonly stepsNode: (n: number) => string;
	readonly conclusionsOnly: string;
	readonly expandAll: string;
	readonly collapseAll: string;
	readonly allSteps: string;
	readonly toolCall: string;
	readonly runOrder: (k: number) => string;
	readonly sameAbove: string;
	readonly actions: (n: number) => string;
	readonly stepsRange: (a: number, b: number) => string;
	readonly reasonCounts: (own: number, same: number, auto: number) => string;
	// CI-249
	readonly output: Readonly<Record<ItemOutput, string>>;
	readonly readOnly: string;
	readonly nothingProduced: string;
	readonly noFinding: string;
	readonly noChangeYet: string;
	readonly aiSaid: string;
	readonly made: Readonly<Record<'change' | 'check' | 'found', string>>;
	readonly noChangeNeeded: string;
	readonly noOwnChange: string;
	readonly idleSteps: (n: number) => string;
	readonly split: string;
	readonly remind: (steps: number) => string;
	// CI-255
	readonly firstGoal: string;
	readonly tried: string;
	readonly note: Readonly<Record<'circle' | 'stuck' | 'again' | 'failure' | 'kept' | 'wentBack', string>>;
}

const WORDS: IntentWords = {
	understood: 'I understood you want:',
	order: 'Order',
	because: 'because',
	doneWhen: 'done when',
	state: { open: 'not started', active: 'working on it', aside: 'set aside for later', done: 'done', answered: 'answered', unchecked: 'changed, not checked', failed: 'could not finish' },
	notDone: 'not done',
	notFinished: 'not finished',
	verdict: { met: 'met', partly: 'partly met', not: 'not met' },
	corrected: (said: StepVerdict) => `(the AI had checked it "${said}")`,
	noReason: 'Step without a reason',
	changed: 'Changed approach',
	answerNow: 'Answer with what is known',
	capped: 'Could not finish',
	aside: 'Set aside for later',
	back: { return: 'Back to this item with a fresh approach', only: 'Fresh approach' },
	covered: (n: number) => `Already covered by item ${n}`,
	doneLine: 'Done',
	newOrder: 'new order',
	running: 'running',
	failed: 'failed',
	blocked: 'not allowed',
	skipped: 'skipped (already read)',
	part: { why: 'Reason', expect: 'Expected', action: 'Action', result: 'Result', check: 'Check', progress: 'Progress', decision: 'Decision' },
	stepNo: (n: number) => `Step ${n}`,
	auto: ' (auto)',
	autoMissing: 'auto (the AI did not give it)',
	notGiven: 'not given',
	notChecked: 'not checked yet',
	level: { back: 'went backwards', none: 'no progress', little: 'moved a little', half: 'about half done', most: 'mostly done', done: 'item done', forward: 'moved forward', unknown: 'not known' },
	decision: { continue: 'Continue', fix: 'Fix', change: 'Change direction', split: 'Split into smaller pieces', diagnose: 'Find the cause first', cause: 'Cause found' },
	fixStep: (n: number) => `Fix step ${n}`,
	fixDoneIn: (n: number) => `fixed in step ${n}`,
	fixNotDone: 'not fixed yet',
	wrongFixed: (n: number) => `Wrong - fixed in step ${n}`,
	wrongNotFixed: 'Wrong - not fixed',
	maybeWrongFixed: (n: number) => `Possibly wrong - changed again in step ${n}`,
	maybeWrongNotFixed: 'Possibly wrong - not checked or fixed',
	failedRedone: (n: number) => `Failed - done again in step ${n}`,
	failedNotRedone: 'Failed - not done again',
	fixing: (n: number) => `Fixing step ${n}`,
	whyWrong: 'why it was wrong',
	whyFix: 'why this fix',
	itemsDone: (done: number, total: number) => `${done} of ${total} item${total === 1 ? '' : 's'} done`,
	stepCounts: (steps: number, met: number, partly: number, not: number) => `${steps} step${steps === 1 ? '' : 's'}: ${met} met, ${partly} partly, ${not} not`,
	gateLine: (g: IGateCounts) => `${g.rejected} call${g.rejected === 1 ? '' : 's'} sent back for missing parts${g.complied ? `, ${g.complied} then complied` : ''}${g.capped ? `, ${g.capped} ran with parts filled in by AnyAgent` : ''}`,
	finalHead: 'Final check',
	wrongChanges: 'Wrong changes',
	requestDone: (yes: boolean) => `Request done: ${yes ? 'yes' : 'no'}`,
	next: { done: 'Next: done', continue: 'Next: continue', new: 'Next: new direction' },
	modelChanged: 'Change direction',
	conclusion: 'Conclusion',
	stepsNode: (n: number) => `Steps (${n})`,
	conclusionsOnly: 'Conclusions only',
	expandAll: 'Expand all',
	collapseAll: 'Collapse all',
	allSteps: 'All steps',
	toolCall: 'Tool call (parameters and result)',
	runOrder: (k: number) => `done ${k}${k === 1 ? 'st' : k === 2 ? 'nd' : k === 3 ? 'rd' : 'th'}`,
	sameAbove: 'same as above',
	actions: (n: number) => `${n} actions`,
	stepsRange: (a: number, b: number) => `Steps ${a}-${b}`,
	reasonCounts: (own: number, same: number, auto: number) => `Reasons: ${own} own · ${same} "same as above" · ${auto} filled in automatically`,
	output: { change: 'Output: a change', answer: 'Output: an answer' },
	readOnly: 'Read only',
	nothingProduced: 'nothing produced yet',
	noFinding: 'no new finding',
	noChangeYet: 'No change made yet',
	aiSaid: 'the AI said',
	made: { change: 'Changed', check: 'Passed', found: 'Found' },
	noChangeNeeded: 'No change needed',
	noOwnChange: 'No change of its own',
	idleSteps: (n: number) => `${n} produced nothing`,
	split: 'Split into smaller pieces',
	remind: (steps: number) => `Reminded to write a first version (${steps} steps without a change)`,
	firstGoal: 'First goal',
	tried: 'Tried for this goal',
	note: { circle: 'Back at an approach that had failed, so its cause comes first', stuck: 'Needs another strategy', again: 'The same failure came again', failure: 'The same failure keeps coming, so its cause comes first', kept: 'Restore point kept', wentBack: 'Went back to restore point' }
};

/**
 * The labels of a timeline. CI-232: always English (the product's language); only what the AI wrote is in the user's
 * language. Old saved timelines with `zh: true` show these English labels too.
 */
export function intentWords(): IntentWords {
	return WORDS;
}

/** The state words of an item ("done", "could not finish", "not finished" for an open item of an ended run). */
export function itemStateText(t: IIntentTimeline, it: IIntentItem): string {
	const w = intentWords();
	return t.ended && it.state === 'open' ? it.leftOut ? w.notDone : w.notFinished : w.state[it.state];
}

/** "Order: 2 → 1 → 3, because ..." (undefined for a one-item plan; the reason is the AI's own words). */
export function orderLine(t: IIntentTimeline): string | undefined {
	if (t.items.length < 2) {
		return undefined;
	}
	const w = intentWords();
	const seq = t.order.join(' → ');
	// allow-any-unicode-next-line
	return `${w.order}: ${seq}${t.orderWhy ? `, ${w.because} ${t.orderWhy.replace(/^(?:because\s+|因为\s*)/i, '')}` : ''}`;
}

/** The words of an item's title row ("1. Summarize the runs"). */
export function itemTitleText(it: IIntentItem): string {
	return `${it.n}. ${it.title}`;
}


/** UI-190: the step with the real reason of `e`'s group (undefined: no group). */
export function groupAnchor(t: IIntentTimeline, e: IIntentStepEntry): IIntentStepEntry | undefined {
	if (e.group === undefined) {
		return undefined;
	}
	return t.entries.find((x): x is IIntentStepEntry => x.k === 'step' && x.no === e.group);
}

/** UI-190: steps with their own reason / "same as above" / filled in automatically. */
export function reasonCounts(t: IIntentTimeline): { own: number; same: number; auto: number; text: string } {
	const steps = t.entries.filter((e): e is IIntentStepEntry => e.k === 'step' && e.no !== undefined);
	const own = steps.filter(e => !!e.why && !e.same).length;
	const same = steps.filter(e => e.same).length;
	const auto = steps.filter(e => !e.why && !e.same).length;
	return { own, same, auto, text: intentWords().reasonCounts(own, same, auto) };
}

/** UI-190: the reason of a step: the AI's, else its Action marked auto. */
function reasonOf(t: IIntentTimeline, e: IIntentStepEntry): string {
	const w = intentWords();
	const anchor = groupAnchor(t, e);
	if (e.same && anchor?.why) {
		return `${anchor.why} (${w.sameAbove})`;
	}
	return e.why ?? (e.act ? `${e.act}${w.auto}` : w.noReason);
}

/** CI-246: a blocked step: a skipped repeated read (also as saved before CI-246), or a call that was refused. */
function blockedWord(e: IIntentStepEntry, w: IntentWords): string {
	return !e.got || e.got === SKIPPED_STEP_RESULT || e.got.startsWith('Not run again:') ? w.skipped : w.blocked;
}

/** The one-line words of a timeline entry ("Read the run log to see the errors → not met: no errors in it"). */
export function entryText(t: IIntentTimeline, e: IIntentEntry): string {
	const w = intentWords();
	const colon = ': ';
	switch (e.k) {
		case 'step': {
			const why = reasonOf(t, e);
			const verdict = stepVerdict(e);
			// CI-251: a failed call: what came back, not the AI's words for a success
			const said = e.corrected ? `${e.corrected.why} ${w.corrected(e.corrected.said)}` : verdict === e.verdict ? e.verdictWhy : e.got;
			const result = verdict ? `${w.verdict[verdict]}${said ? `${colon}${said}` : ''}` : e.state === 'running' ? w.running : e.state === 'failed' ? w.failed : e.state === 'blocked' ? blockedWord(e, w) : '';
			return result ? `${why} → ${result}` : why;
		}
		case 'replan': {
			if (e.capped) {
				return `${w.capped}${e.why ? `${colon}${e.why}` : ''}`;
			}
			if (e.remind) {
				return w.remind(e.remind);
			}
			if (e.note) {
				const body = [e.approach, e.why].filter(Boolean).join(': ');
				return `${w.note[e.note]}${body ? `${colon}${body}` : ''}`;
			}
			if (e.split) {
				return `${w.split}${colon}${e.split.map(n => t.items.find(i => i.n === n)).filter((i): i is IIntentItem => !!i).map(itemTitleText).join(', ')}${e.was ? ` (was${colon}${e.was})` : ''}${e.why ? `, ${w.because} ${e.why}` : ''}`;
			}
			if (e.aside) {
				return `${w.aside}${e.why ? `${colon}${e.why}` : ''}`;
			}
			const head = e.back ? w.back[e.back] : e.answerNow ? w.answerNow : e.byModel ? w.modelChanged : w.changed;
			const order = e.order ? ` (${w.newOrder}${colon}${e.order.join(' → ')})` : '';
			// allow-any-unicode-next-line
			const body = [e.why ? e.approach.replace(/[.。]$/, '') : e.approach, e.why ? `${w.because} ${e.why}` : ''].filter(Boolean).join(', ');
			return `${head}${body ? `${colon}${body}` : ''}${order}`;
		}
		case 'done':
			return e.coveredBy !== undefined ? `${w.covered(e.coveredBy)}${e.evidence ? `${colon}${e.evidence}` : ''}` : `${w.doneLine}${e.evidence ? `${colon}${e.evidence}` : ''}`;
	}
}

/** CI-249: whether a step only read (its tool neither changes nor runs anything). */
function onlyRead(e: IIntentStepEntry): boolean {
	return !e.change && !/(^|_)(run|execute|resume|stop)(_|$)/.test(shortTool(e.tool)) && !e.act?.startsWith(WENT_BACK);
}

/** CI-255: the first title and done-when of a piece of a split item; undefined: the item is still what it was. */
export function firstGoalText(it: IIntentItem): string | undefined {
	const w = intentWords();
	return it.first ? `${w.firstGoal}: ${it.first.title}${it.first.doneWhen ? ` (${w.doneWhen}: ${it.first.doneWhen})` : ''}` : undefined;
}

/** CI-255: what was tried for the goal, one line each, under its first item. */
export function triedLines(t: IIntentTimeline, it: IIntentItem): string[] {
	const g = t.goals?.find(x => x.n === it.n);
	return g ? approachLines(g) : [];
}

/** CI-249: the steps that produced nothing must not look like progress: their check mark is not green. */
export function producedNothing(e: IIntentStepEntry): boolean {
	return e.made === 'none';
}

/** CI-249: what a step produced ("Changed a.ts", "Read only, nothing produced yet"); undefined: not known. */
function stepMadeText(t: IIntentTimeline, e: IIntentStepEntry): string | undefined {
	const w = intentWords();
	if (!e.made) {
		return undefined;
	}
	if (e.made !== 'none') {
		return `${w.made[e.made]}${': '}${e.madeWhat ?? ''}`;
	}
	const it = t.items.find(i => i.n === e.item);
	const what = it?.output === 'answer' ? w.noFinding : w.nothingProduced;
	return onlyRead(e) ? `${w.readOnly}, ${what}` : what.charAt(0).toUpperCase() + what.slice(1);
}

/** CI-249: an item's kind of output and what it produced so far; undefined: the run has no such record. */
export function itemMadeText(t: IIntentTimeline, it: IIntentItem): string | undefined {
	const w = intentWords();
	const colon = ': ';
	const list = (items: readonly string[]) => `${items.slice(0, 6).join(', ')}${items.length > 6 ? ` and ${items.length - 6} more` : ''}`;
	const parts = [
		...(it.made?.changes.length ? [`${w.made.change}${colon}${list(it.made.changes)}`] : []),
		...(it.made?.checks.length ? [`${w.made.check}${colon}${list(it.made.checks)}`] : []),
		...(it.made?.found.length ? [`${w.made.found}${colon}${list(it.made.found)}`] : []),
		...(it.noChange ? [`${anyChange(t) ? w.noOwnChange : w.noChangeNeeded}${colon}${it.noChange}`] : [])
	];
	if (!it.output) {
		return parts.length ? parts.join(' · ') : undefined;
	}
	const steps = t.entries.filter((e): e is IIntentStepEntry => e.k === 'step' && e.item === it.n);
	// an answered item has its answer in the conclusion
	const answered = it.output === 'answer' && (it.state === 'done' || it.state === 'answered');
	if (steps.length && !answered && !(it.output === 'change' ? it.made?.changes.length || it.noChange : parts.length)) {
		const none = it.output === 'change' ? w.nothingProduced : w.noFinding;
		parts.push(steps.every(onlyRead) ? `${w.readOnly}, ${none}` : it.output === 'change' ? w.noChangeYet : none.charAt(0).toUpperCase() + none.slice(1));
	}
	return [w.output[it.output], ...parts].join(' · ');
}

/** UI-190: one labelled part of a step's chain. `kind`: auto (filled by code), warn (the AI did not give it), wrong / fix. */
export interface IChainLine {
	readonly part: 'why' | 'expect' | 'action' | 'result' | 'check' | 'progress' | 'decision' | 'wrong' | 'fixing';
	readonly label: string;
	readonly text: string;
	readonly kind?: 'auto' | 'warn' | 'wrong' | 'fixed' | 'fix' | 'muted';
	/** A step this line links to (the fix step / the wrong step). */
	readonly link?: number;
}

/**
 * UI-190: the 7 parts of a step in order (Reason, Expected, Action, Result, Check, Progress, Decision), then the wrong
 * mark / the fix it does. Parts filled in code are marked auto; parts the AI did not give are marked "auto (the AI did
 * not give it)" (warn). A UI-188 step (no `no`) gives only what it has.
 */
export function stepChain(t: IIntentTimeline, e: IIntentStepEntry): IChainLine[] {
	const w = intentWords();
	const colon = ': ';
	const missing = new Set(e.auto ?? []);
	const lines: IChainLine[] = [];
	const ui190 = e.no !== undefined;
	const tag = (text: string, p: StepPart, auto: boolean) => missing.has(p) ? `${text} - ${w.autoMissing}` : auto ? `${text}${w.auto}` : text;
	const anchor = e.same ? groupAnchor(t, e) : undefined;
	if (anchor?.why) {
		lines.push({ part: 'why', label: w.part.why, text: `${anchor.why} (${w.sameAbove})` });
	} else {
		lines.push(e.why ? { part: 'why', label: w.part.why, text: e.why } : { part: 'why', label: w.part.why, text: tag(e.act ?? w.noReason, 'why', true), kind: missing.has('why') ? 'warn' : 'auto' });
	}
	if (e.fixes) {
		lines.push({ part: 'fixing', label: w.fixing(e.fixes.step), text: `${w.whyWrong}${colon}${e.fixes.why ?? `${w.notGiven}${w.auto}`}`, kind: 'fix', link: e.fixes.step });
	}
	if (ui190) {
		const expect = e.expect ?? (anchor?.expect ? `${anchor.expect} (${w.sameAbove})` : undefined);
		lines.push(expect ? { part: 'expect', label: w.part.expect, text: expect } : { part: 'expect', label: w.part.expect, text: tag(w.notGiven, 'expect', false), kind: missing.has('expect') ? 'warn' : 'muted' });
		lines.push({ part: 'action', label: w.part.action, text: e.act ?? e.tool, kind: 'muted' });
	}
	// the AI's words about the result, unless the call failed (then what really came back)
	const byAi = e.verdictWhy !== undefined && !(e.state === 'failed' && e.got);
	const result = byAi ? e.verdictWhy : e.got ?? e.verdictWhy;
	if (ui190 || result) {
		lines.push({ part: 'result', label: w.part.result, text: result ? (byAi ? result : `${result}${w.auto}`) : e.state === 'running' ? w.running : w.notGiven, ...(byAi ? {} : { kind: 'muted' as const }) });
	}
	const pending = !e.verdict && !t.ended && (e.state === 'running' || !t.entries.some(x => x.k === 'step' && x.step > e.step));
	const verdict = stepVerdict(e);
	if (verdict) {
		// the AI's reason is already the Result line: the Check says the verdict only (no repeat)
		lines.push({ part: 'check', label: w.part.check, text: e.corrected ? `${w.verdict[verdict]}${colon}${e.corrected.why} ${w.corrected(e.corrected.said)}` : `${w.verdict[verdict]}${e.verdictWhy && !byAi && verdict === e.verdict ? `${colon}${e.verdictWhy}` : ''}` });
	} else if (ui190) {
		const derived = e.state === 'failed' ? w.verdict.not : e.state === 'blocked' ? blockedWord(e, w) : '';
		lines.push(pending ? { part: 'check', label: w.part.check, text: w.notChecked, kind: 'muted' } : { part: 'check', label: w.part.check, text: `${derived || w.notGiven} - ${w.autoMissing}`, kind: 'warn' });
	}
	const made = stepMadeText(t, e);
	if (made && !(pending && e.made === 'none')) {
		// CI-249: what the step really produced, then the AI's own words about it
		const p = e.progress;
		const said = p && !p.auto ? `${w.level[p.level]}${p.why ? `${colon}${p.why}` : ''}` : '';
		lines.push({ part: 'progress', label: w.part.progress, text: `${made}${said ? ` (${w.aiSaid}${colon}${said})` : ''}`, ...(e.made === 'none' ? { kind: 'muted' as const } : {}) });
	} else if (e.progress) {
		const p = e.progress;
		const text = `${w.level[p.level]}${p.why ? `${colon}${p.why}` : ''}`;
		lines.push({ part: 'progress', label: w.part.progress, text: p.auto ? (missing.has('progress') ? `${text} - ${w.autoMissing}` : `${text}${w.auto}`) : text, ...(p.auto ? { kind: missing.has('progress') ? 'warn' as const : 'auto' as const } : {}) });
	} else if (ui190 && !pending) {
		lines.push({ part: 'progress', label: w.part.progress, text: `${w.level.unknown} - ${w.autoMissing}`, kind: 'warn' });
	}
	if (e.decision) {
		const d = e.decision;
		const why = d.why ? `${colon}${d.why}` : '';
		let text: string;
		if (d.kind === 'fix') {
			const n = d.fixStep;
			const fixesChange = n !== undefined && t.entries.some(x => x.k === 'step' && x.no === n && x.change);
			text = `${n !== undefined ? w.fixStep(n) : w.decision.fix}${why}${fixesChange ? ` (${d.fixedBy !== undefined ? w.fixDoneIn(d.fixedBy) : w.fixNotDone})` : ''}`;
		} else if (d.kind === 'change') {
			// allow-any-unicode-next-line
			text = `${w.decision.change}${d.approach || d.why ? colon : ''}${[d.approach, d.why ? `${w.because} ${d.why}` : ''].filter(Boolean).join(', ')}`;
		} else if (d.kind === 'split') {
			text = `${w.decision.split}${d.approach ? `${colon}${d.approach}` : ''}`;
		} else {
			text = `${w.decision[d.kind]}${why}`;
		}
		const missed = missing.has('decision');
		lines.push({ part: 'decision', label: w.part.decision, text: d.auto ? (missed ? `${text} - ${w.autoMissing}` : `${text}${w.auto}`) : text, ...(d.auto ? { kind: missed ? 'warn' as const : 'auto' as const } : {}), ...(d.kind === 'fix' && d.fixedBy !== undefined ? { link: d.fixedBy } : {}) });
	}
	if (e.wrong) {
		const m = e.wrong;
		const head = m.failed && m.fixedIn !== undefined ? w.failedRedone(m.fixedIn)
			: m.failed && m.fixedIn === undefined ? w.failedNotRedone
				: m.status === 'wrong' ? (m.fixedIn !== undefined ? w.wrongFixed(m.fixedIn) : w.wrongNotFixed)
					: (m.fixedIn !== undefined ? w.maybeWrongFixed(m.fixedIn) : w.maybeWrongNotFixed);
		const why = m.why ?? m.signal;
		const reasonPart = m.status === 'wrong' && !m.why && !m.failed ? `${w.whyWrong}${colon}${w.notGiven}` : why ?? '';
		lines.push({ part: 'wrong', label: head, text: `${reasonPart}${m.status === 'suspect' && m.fixedIn !== undefined && m.fixAuto ? ` (${w.whyWrong}${colon}${w.notGiven})` : ''}`, kind: m.fixedIn !== undefined ? 'fixed' : 'wrong', ...(m.fixedIn !== undefined ? { link: m.fixedIn } : {}) });
	}
	// UI-196 (Standard): the short chain (Reason, Expected, Action, Result and any wrong / fix mark): Check, Progress and
	// Decision were not asked for
	return t.light ? lines.filter(l => l.part !== 'check' && l.part !== 'progress' && l.part !== 'decision') : lines;
}

/** UI-190: a chain as plain text lines ("Reason: ..."). */
export function chainText(t: IIntentTimeline, e: IIntentStepEntry): string[] {
	const colon = ': ';
	return stepChain(t, e).map(l => `${l.label}${l.text ? `${colon}${l.text}` : ''}`);
}

/** UI-190: items done of all items: "1 of 3 items done" (the final check's "met" items once there is one). */
export function overallProgress(t: IIntentTimeline): { done: number; total: number; text: string } {
	// with the final check: the items it checks "met"; before it: the items done or answered
	const done = t.final ? t.final.items.filter(i => i.check === 'met').length : t.items.filter(i => i.state === 'done' || i.state === 'answered').length;
	return { done, total: t.items.length, text: intentWords().itemsDone(done, t.items.length) };
}

/** UI-207: up to this many segments the bar shows one 10px block per step (13 x 10px + 12 x 2px gaps = 154px). */
export const BAR_SINGLE_MAX = 13;

/**
 * UI-207 (ANYAG-0996): the blocks of a progress bar. Up to `BAR_SINGLE_MAX` segments: one block per segment. More: one
 * continuous strip where each run of equal neighbours is one block whose share is its length (`n`), so the bar keeps
 * its fixed width at any step count and never draws past its own box over the text beside it.
 */
export function barRuns(segments: readonly string[], singleMax = BAR_SINGLE_MAX): { dense: boolean; runs: { cls: string; n: number }[] } {
	if (segments.length <= singleMax) {
		return { dense: false, runs: segments.map(cls => ({ cls, n: 1 })) };
	}
	const runs: { cls: string; n: number }[] = [];
	for (const cls of segments) {
		const last = runs[runs.length - 1];
		if (last && last.cls === cls) {
			last.n++;
		} else {
			runs.push({ cls, n: 1 });
		}
	}
	return { dense: true, runs };
}

/** UI-190: an item's steps by their check: "3 steps: 2 met, 1 partly, 0 not" (no numbers are made up). */
export function itemProgress(t: IIntentTimeline, n: number): { steps: number; met: number; partly: number; not: number; text: string; last?: IStepProgress } {
	const steps = t.entries.filter((e): e is IIntentStepEntry => e.k === 'step' && e.item === n);
	const met = steps.filter(e => stepVerdict(e) === 'met').length;
	const partly = steps.filter(e => e.verdict === 'partly').length;
	const not = steps.filter(e => stepVerdict(e) === 'not').length;
	const last = [...steps].reverse().find(e => e.progress)?.progress;
	// CI-249
	const idle = steps.filter(producedNothing).length;
	return { steps: steps.length, met, partly, not, text: `${intentWords().stepCounts(steps.length, met, partly, not)}${idle ? ` · ${intentWords().idleSteps(idle)}` : ''}`, ...(last ? { last } : {}) };
}

/** UI-190: the final evaluation as lines (label, text, auto). */
export function finalEvalLines(t: IIntentTimeline): { text: string; kind?: 'auto' | 'wrong' | 'fixed' | 'head' }[] {
	const f = t.final;
	if (!f) {
		return [];
	}
	const w = intentWords();
	const colon = ': ';
	const out: { text: string; kind?: 'auto' | 'wrong' | 'fixed' | 'head' }[] = [];
	// UI-196 (Standard): no overall check was asked for; only the wrong changes are shown
	const light = !!t.light;
	// the per-item checks and answers are under each item (itemConclusion); here the overall check
	if (f.wrong.length) {
		out.push({ text: w.wrongChanges, kind: 'head' });
		for (const x of f.wrong) {
			const head = x.failed ? (x.fixedIn !== undefined ? w.failedRedone(x.fixedIn) : w.failedNotRedone) : x.fixedIn !== undefined ? (x.suspect ? w.maybeWrongFixed(x.fixedIn) : w.wrongFixed(x.fixedIn)) : (x.suspect ? w.maybeWrongNotFixed : w.wrongNotFixed);
			out.push({ text: `${w.stepNo(x.step)} (${x.act}): ${head}${x.why ? `${colon}${x.why}` : ''}`, kind: x.fixedIn !== undefined ? 'fixed' : 'wrong' });
		}
	}
	if (light) {
		return out;
	}
	// the auto texts ("item 1, fix step 3") are made again here: an old record may hold them in another language
	const left = leftTextOf(t.items.filter(it => it.state !== 'done' && it.state !== 'answered'), f.wrong.filter(x => x.fixedIn === undefined));
	const doneWhy = f.doneAuto ? left : f.doneWhy;
	const nextText = f.next.auto ? (f.next.kind === 'continue' ? left : '') : f.next.text;
	out.push({ text: `${w.requestDone(f.done)}${doneWhy ? `${colon}${doneWhy}` : ''}${f.doneAuto ? `${w.auto}` : ''}`, ...(f.doneAuto ? { kind: 'auto' as const } : {}) });
	out.push({ text: `${w.next[f.next.kind]}${nextText ? `${colon}${nextText}` : ''}${f.next.auto ? `${w.auto}` : ''}`, ...(f.next.auto ? { kind: 'auto' as const } : {}) });
	return out;
}

/** UI-190: an item's conclusion node: its answer and its final check / progress (undefined before the final check). */
export function itemConclusion(t: IIntentTimeline, n: number): { text: string; textAuto: boolean; check: StepVerdict; checkLine: string; checkAuto: boolean } | undefined {
	const i = t.final?.items.find(x => x.n === n);
	if (!i) {
		return undefined;
	}
	const w = intentWords();
	const colon = ': ';
	return {
		text: i.conclusion ?? w.notGiven,
		textAuto: !!i.conclusionAuto || !i.conclusion,
		check: i.check,
		checkLine: `${w.part.check}${colon}${w.verdict[i.check]}${i.why ? `${colon}${i.why}` : ''}; ${w.part.progress}${colon}${w.level[i.progress]}${i.progressWhy ? `${colon}${i.progressWhy}` : ''}`,
		checkAuto: !!i.auto
	};
}

/**
 * UI-190: the line under the final answer when a wrong change was not fixed (never silent): "Not fixed: step 3
 * (Updated ticket X) was wrong: ... It was not fixed." Undefined when every wrong change was fixed.
 */
export function unfixedChangesText(t: IIntentTimeline): string | undefined {
	// a failed change changed nothing: its flag stays in the chain and the final check; a claim of it gets the UI-186 line
	// CI-251: unless the AI decided to do it again and did not
	const open = unfixedSteps(t).filter(e => !e.wrong?.failed || (e.wrong.status === 'wrong' && !e.wrong.signal));
	if (!open.length) {
		return undefined;
	}
	return open.map(e => {
		if (e.wrong?.failed) {
			return `**Not done:** step ${e.no} (${e.act}) failed${e.got ? `: ${e.got.replace(/^Failed: /, '').replace(/[.\u3002]+$/, '')}` : ''}. No later step is known to have done it.`;
		}
		const why = e.wrong?.why ?? e.wrong?.signal;
		return `**Not fixed:** step ${e.no} (${e.act}) ${e.wrong?.status === 'wrong' ? 'was wrong' : 'may be wrong'}${why ? `: ${why}` : ''}. It was not fixed.`;
	}).join('\n\n');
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
	const w = intentWords();
	const lines = [w.understood];
	for (const it of t.items) {
		lines.push(`${itemTitleText(it)} [${itemStateText(t, it)}]${it.doneWhen ? ` (${w.doneWhen}${': '}${it.doneWhen})` : ''}`);
	}
	const order = orderLine(t);
	if (order) {
		lines.push(order);
	}
	if (t.entries.some(e => e.k === 'step' && e.no !== undefined)) {
		lines.push(overallProgress(t).text);
	}
	if (t.gate?.rejected) {
		lines.push(w.gateLine(t.gate));
	}
	if (t.entries.some(e => e.k === 'step' && e.no !== undefined)) {
		lines.push(reasonCounts(t).text);
	}
	for (const g of groupedTimeline(t)) {
		lines.push('', `${itemTitleText(g.item)} [${itemStateText(t, g.item)}]`);
		if (g.item.whyHere && t.items.length > 1) {
			lines.push(`  ${g.item.whyHere}`);
		}
		if (g.entries.some(x => x.e.k === 'step' && x.e.no !== undefined)) {
			lines.push(`  ${itemProgress(t, g.item.n).text}`);
		}
		const first = firstGoalText(g.item);
		if (first) {
			lines.push(`  ${first}`);
		}
		const made = itemMadeText(t, g.item);
		if (made) {
			lines.push(`  ${made}`);
		}
		const tried = triedLines(t, g.item);
		if (tried.length) {
			lines.push(`  ${w.tried}:`, ...tried.map(l => `    ${l}`));
		}
		const shortfall = itemShortfall(g.item);
		if (shortfall) {
			lines.push(`  ${shortfall}`);
		}
		for (const x of g.entries) {
			if (x.e.k === 'step' && x.e.no !== undefined) {
				lines.push(`  - ${w.stepNo(x.e.no)} (${x.e.tool})`);
				lines.push(...chainText(t, x.e).map(l => `      ${l}`));
			} else {
				lines.push(`  - ${entryText(t, x.e)}${x.e.k === 'step' ? ` (${x.e.tool})` : ''}`);
			}
		}
		const c = itemConclusion(t, g.item.n);
		if (c) {
			lines.push(`  ${w.conclusion}${': '}${c.text}${c.textAuto ? w.auto : ''}`, `    ${c.checkLine}${c.checkAuto ? w.auto : ''}`);
		}
	}
	const fin = finalEvalLines(t);
	if (fin.length) {
		lines.push('', w.finalHead, ...fin.map(l => `  ${l.text}`));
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
	const out = { ...t, items: t.items.map(it => it.state === 'open' && worked.has(it.n) && !lacksChange(it) && !it.leftOut ? { ...it, state: 'answered' as IntentItemState } : it) };
	return out.final ? deliveryFinal({ ...out, final: buildFinalEval(out, undefined) }) : out;
}

/** A saved timeline (undefined when it is not one). */
export function readIntentTimeline(value: unknown): IIntentTimeline | undefined {
	const t = value as IIntentTimeline | undefined;
	if (!t || typeof t !== 'object' || t.v !== 1 || !Array.isArray(t.items) || !Array.isArray(t.entries) || !Array.isArray(t.order)) {
		return undefined;
	}
	return t;
}
