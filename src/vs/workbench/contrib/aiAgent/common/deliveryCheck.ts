/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { IAiAgentChange } from './aiAgentChanges.js';
import { headTail } from './codingTools.js';
import { hasFindings, IDeliveryVerdict, IUncheckedItem } from './deliveryState.js';
import { IIntentItem, IIntentTimeline, itemTitleText, jsonObjectIn } from './intentPlan.js';
import { isCheckedDocument } from './referenceCheck.js';

/*
 * CI-252: when is the work of an AI Agent card done? A real run said "6 of 6 done" after a compile and tests of small
 * helpers: nobody had opened the program, and parts of the design file were left out without a word.
 *
 * Before a run with two or more plan items ends, a fresh model call reviews it. It sees the request, the documents the
 * request names, the plan, the recorded steps with their real results and the changes; never the agent's own words. It
 * names, per change item, the steps that prove its "done when", and what was asked for but left out. Code then checks
 * those claims: a proof must be a step of this run that succeeded, not older than the item's last change of a code file (also by a command);
 * a left-out requirement must quote the request or a document word for word.
 *
 * What is open goes back to the agent (at most DELIVERY_ROUNDS times). What stays open is shown: the item gets the state
 * `unchecked` ("changed, not checked"), left-out requirements become one more item ("not done"). Neither counts as done.
 * The run itself does not fail for it. Pure logic; the calls are made by browser/deliveryCheckRunner.ts;
 * what the user sees is in deliveryState.ts.
 */

/** The trace / step label of the review. */
export const DELIVERY_CHECK = 'delivery_check';
/** At most this many times the agent is sent back to work. */
export const DELIVERY_ROUNDS = 2;
/** At most this many reviews in one run (one per answer that had new work before it). */
export const DELIVERY_MAX_REVIEWS = DELIVERY_ROUNDS + 1;
/** One review: its time, its model turns (more than one only to look up a part that was cut) and its tokens. */
export const DELIVERY_TIMEOUT_MS = 180_000;
export const DELIVERY_REVIEW_STEPS = 5;
export const DELIVERY_REVIEW_TOKENS = 200_000;
/** What the agent may use for the extra work, all rounds together; then it is told to finish, and later calls are not run. */
export const DELIVERY_EXTRA_CALLS = 60;
export const DELIVERY_EXTRA_TOKENS = 5_000_000;
/** After it was told to finish: calls that still run (to leave the files in a working state). */
export const DELIVERY_GRACE_CALLS = 10;

const LIMITS = { goal: 12_000, rules: 4_000, spec: 40_000, steps: 45_000, changes: 70_000, leftOut: 12, text: 240 };

export const DELIVERY_SYSTEM_PROMPT = [
	'You review work that an AI agent calls finished. You see the request, the documents it names, the plan, the agent\'s recorded steps with their real results, and the changes. Judge only from these.',
	'items: for each item to judge, compare its "done when" with the steps. "proof": the numbers of the steps whose result really shows it, made after the last change that matters to it. How a running program behaves is shown only by a step that ran the program, or a test that drives that behaviour; a compile, a lint, a commit or a test of something else does not show it. That a file, text or ticket exists is shown by the step that made it. A failed step proves nothing. All shown: "missing" is "". Else "missing": the check still to do, in a few plain words, and "tried": the number of a step that made this very check and was stopped by an error (0: no step did; a compile is no try).',
	'left_out: what the request or a document asks for in this work and the changes do not have. Go through the request and each document from the first line to the last, one requirement at a time (each control, option, place and rule is one), and look for each in the changes. Do not list: optional or later parts, wording and style, and whatever you cannot see (marked [cut] or "earlier round") and did not look up. "quote": its words, copied exactly.',
	'tests: listed existing tests that cover a changed file and did not run after its last change, or that failed.',
	'List in left_out and tests only what you looked for and did not find. Write "missing" and "what" in the language of the request. Reply with JSON only:',
	'{"items":[{"n":1,"proof":[12],"missing":"","tried":0}],"left_out":[{"what":"","quote":""}],"tests":[]}'
].join('\n');

/** One recorded tool call of the run. `no`: its step number in the plan's chain. */
export interface IDeliveryStep {
	readonly no: number;
	readonly tool: string;
	/** The command line, else the arguments. */
	readonly call: string;
	readonly text: string;
	readonly ok: boolean;
	/** It can only read (a read tool, a read-only command). */
	readonly readOnly: boolean;
	/** The names of the files, tickets and templates that got a new content. */
	readonly changed: readonly string[];
}

const oneLine = (t: string) => t.replace(/\s+/g, ' ').trim();
const clip = (t: string, max: number) => t.length > max ? `${t.slice(0, max - 3)}...` : t;
const cutMark = (t: string, max: number) => t.length > max ? `${t.slice(0, max)}\n[cut: ${t.length - max} more characters]` : t;

// ---------------------------------------------------------------------------------------------------------------------
// What is reviewed

/** Whether a command or tool result says that it worked (a command that failed is no tool error). */
export function callWorked(text: string, isError: boolean): boolean {
	return !isError && !/^\s*\{\s*"success"\s*:\s*false\b/.test(text);
}

/** The change items the review judges: with a change of their own, or said to be covered by another change; those of an earlier round only when they were worked on again or are not finished. */
export function itemsToJudge(t: IIntentTimeline, steps: readonly IDeliveryStep[]): IIntentItem[] {
	const itemOf = stepItems(t);
	const worked = new Set(steps.map(s => itemOf.get(s.no)));
	return t.items.filter(it => it.state !== 'failed' && it.state !== 'aside'
		&& (it.output === 'change' || (!it.output && !!it.made?.changes.length))
		&& (worked.has(it.n) || it.state !== 'done'));
}

/** Whether a run is reviewed: two or more items (a small task gets no extra model call), and it changed something. */
export function needsDeliveryCheck(t: IIntentTimeline | undefined, steps: readonly IDeliveryStep[]): t is IIntentTimeline {
	return !!t && t.items.length > 1 && (steps.some(s => s.changed.length > 0) || t.items.some(it => !!it.unchecked)) && itemsToJudge(t, steps).length > 0;
}

/** The item of each step number (a split may have moved steps to another item since they ran). */
function stepItems(t: IIntentTimeline): Map<number, number> {
	const out = new Map<number, number>();
	for (const e of t.entries) {
		if (e.k === 'step' && e.no !== undefined) {
			out.set(e.no, e.item);
		}
	}
	return out;
}

/** The documents (.md, .txt) a text names, as written there. */
export function documentsNamedIn(text: string): string[] {
	// allow-any-unicode-next-line
	return [...new Set([...text.matchAll(/(?:[A-Za-z]:)?[^\s"'`<>|()\[\]{}（）「」《》“”，。；：、,;:]+\.(?:md|markdown|txt)(?![\w-])/gi)].map(m => m[0]))];
}

/** Whether `path` is the file that `named` means ("docs/spec.md", "spec.md" or the whole path). */
export function isNamedFile(path: string, named: string): boolean {
	const norm = (p: string) => p.replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
	const p = norm(path);
	const n = norm(named);
	return p === n || p.endsWith(`/${n}`);
}

const CODE_EXT = /\.(?:[cm]?[jt]sx?|py|go|rs|java|kt|swift|c|cc|cpp|h|hpp|cs|rb|php|vue|svelte|css|scss|html)$/i;
const TEST_FILE = /(?:^|[/\\])(?:test_[^/\\]+|[^/\\]+(?:\.test|\.spec|_test|_spec|Tests?)\.[^./\\]+)$/;

export function isTestFile(path: string): boolean {
	return TEST_FILE.test(path);
}

/** Files with these names are named by nearly every test. */
const COMMON_STEMS = new Set(['index', 'main', 'app', 'utils', 'util', 'types', 'common', 'constants', 'test', 'tests', 'config', 'styles', 'style']);

/** The search for the existing tests that name a changed file: the pattern and the glob; undefined: nothing to look for. */
export function coveringTestsSearch(changedFiles: readonly string[]): { query: string; glob: string } | undefined {
	const stems = [...new Set(changedFiles.filter(f => CODE_EXT.test(f) && !isTestFile(f)).map(f => (f.split(/[/\\]/).pop() ?? '').replace(/\.[^.]+$/, '')))]
		.filter(s => s.length > 3 && !COMMON_STEMS.has(s.toLowerCase())).slice(0, 12);
	return stems.length ? { query: `\\b(${stems.map(s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})\\b`, glob: '**/{test_*,*.test.*,*.spec.*,*_test.*,*_spec.*,*Test.*,*Tests.*}' } : undefined;
}

/** The test files of a search result ("path:line: text"), the ones with the most matches first; not the run's own new tests. */
export function coveringTests(matches: readonly string[], own: readonly string[], max = 12): string[] {
	const counts = new Map<string, number>();
	for (const m of matches) {
		const file = /^(.+?):\d+: /.exec(m)?.[1];
		if (file && isTestFile(file) && !own.some(o => isNamedFile(o, file))) {
			counts.set(file, (counts.get(file) ?? 0) + 1);
		}
	}
	return [...counts].sort((a, b) => b[1] - a[1]).slice(0, max).map(([f]) => f);
}

// ---------------------------------------------------------------------------------------------------------------------
// The request

export interface IDeliveryDocument {
	readonly name: string;
	readonly text: string;
}

export interface IDeliveryInput {
	readonly goal: string;
	readonly rules?: string;
	readonly documents: readonly IDeliveryDocument[];
	readonly timeline: IIntentTimeline;
	readonly steps: readonly IDeliveryStep[];
	readonly changes: readonly IAiAgentChange[];
	/** Files that differ since the start, but no step of this run is known to have changed them. */
	readonly otherChanges?: readonly string[];
	readonly tests: readonly string[];
}

/** What a call printed: a command's output, else the result. */
function resultWords(s: IDeliveryStep, max: number): string {
	let text = s.text;
	try {
		const o = JSON.parse(s.text) as Record<string, unknown>;
		if (o && typeof o === 'object' && (o.exit_code !== undefined || o.stdout !== undefined)) {
			text = [typeof o.exit_code === 'number' ? `exit code ${o.exit_code}` : '', String(o.stdout ?? ''), String(o.stderr ?? '')].filter(Boolean).join('; ');
		} else if (o && typeof o === 'object') {
			text = JSON.stringify(o);
		}
	} catch { /* plain text */ }
	const t = oneLine(text);
	// the end of an output says how it went ("12 passing", "1 failing")
	return t.length <= max ? t : `${t.slice(0, Math.floor(max / 4))} ... ${t.slice(-Math.floor(max * 3 / 4))}`;
}

function stepLine(s: IDeliveryStep, item: number | undefined, callMax: number, resultMax: number): string {
	const head = `${s.no}.${item !== undefined ? ` [item ${item}]` : ''} ${s.changed.length ? `CHANGED ${s.changed.join(', ')} with ` : ''}`;
	const short = s.changed.length > 0 && !/run_command$/.test(s.tool);
	return `${head}${s.tool}${short ? '' : ` ${headTail(oneLine(s.call), callMax).text.replace(/\s*\n\s*/g, ' ')}`} -> ${s.ok ? 'ok' : 'FAILED'}: ${resultWords(s, short ? Math.min(120, resultMax) : resultMax)}`;
}

/** The steps as numbered lines within the size limit: read-only looks go first, then the lengths, then the oldest. */
export function stepsText(t: IIntentTimeline, steps: readonly IDeliveryStep[], max = LIMITS.steps): string {
	const itemOf = stepItems(t);
	const firstChange = steps.findIndex(s => s.changed.length > 0);
	const levels: [call: number, result: number, keep: (s: IDeliveryStep, i: number) => boolean][] = [
		[400, 600, (s, i) => !s.readOnly || i > firstChange],
		[300, 400, s => !s.readOnly],
		[200, 250, s => !s.readOnly],
		[140, 140, s => !s.readOnly]
	];
	let lines: string[] = [];
	let looks = true;
	for (const [call, result, keep] of levels) {
		lines = steps.filter(keep).map(s => stepLine(s, itemOf.get(s.no), call, result));
		looks = call === levels[0][0];
		if (lines.reduce((n, l) => n + l.length + 1, 0) <= max) {
			break;
		}
	}
	let size = lines.reduce((n, l) => n + l.length + 1, 0);
	let dropped = 0;
	while (size > max && lines.length > 1) {
		size -= lines.shift()!.length + 1;
		dropped++;
	}
	const noLooks = lines.length + dropped < steps.length && !looks ? '[steps that only read are not listed]\n' : '';
	return `${noLooks}${dropped ? `[cut: ${dropped} earlier steps]\n` : ''}${lines.join('\n')}` || '(none)';
}

const FILE_KINDS = new Set(['file_created', 'file_changed', 'file_deleted']);

/** The changes: each file's diff (the small ones whole, the rest of the space shared by the large ones), then the others in one line each. */
export function changesText(changes: readonly IAiAgentChange[], max = LIMITS.changes): { text: string; cut: boolean } {
	const files = changes.filter(c => FILE_KINDS.has(c.kind));
	const share = new Map<IAiAgentChange, number>();
	let left = max;
	[...files].sort((a, b) => (a.diff?.length ?? 0) - (b.diff?.length ?? 0)).forEach((c, i) => {
		const n = Math.min(c.diff?.length ?? 0, Math.floor(left / (files.length - i)));
		share.set(c, n);
		left -= n;
	});
	let cut = false;
	const parts = files.map(c => {
		const diff = c.diff ?? '';
		const n = share.get(c)!;
		cut ||= n < diff.length || /\[diff cut: /.test(diff);
		return `--- ${c.title || c.id} (${c.kind === 'file_created' ? 'new file' : c.kind === 'file_deleted' ? 'deleted' : 'changed'})\n${cutMark(diff, n)}`;
	});
	const others = changes.filter(c => !FILE_KINDS.has(c.kind) && c.kind !== 'command').slice(-100).map(c => `- ${c.kind} ${c.id}${c.title && c.title !== c.id ? ` "${clip(oneLine(c.title), 200)}"` : ''}${c.what ? ` (${clip(oneLine(c.what), 200)})` : ''}`);
	return { text: [...parts, ...others].join('\n') || '(none in this round)', cut };
}

function planText(t: IIntentTimeline, judged: readonly IIntentItem[]): string {
	return [
		...t.items.map(it => `${itemTitleText(it)}${it.doneWhen ? `\n   done when: ${it.doneWhen}` : ''}${it.made?.changes.length ? `\n   changed: ${it.made.changes.join(', ')}` : ''}`),
		`Items to judge: ${judged.map(it => it.n).join(', ')}`
	].join('\n');
}

/** Files an earlier round of the run changed (Continue): the review sees their names only. */
function earlierChanges(t: IIntentTimeline, steps: readonly IDeliveryStep[]): string[] {
	const now = new Set(steps.flatMap(s => s.changed));
	return [...new Set(t.items.flatMap(it => it.made?.changes ?? []))].filter(c => !now.has(c));
}

/**
 * The user message of a review. `shown`: the same without the long texts (kept with the step of the review). `lookUp`:
 * something was cut or changed in an earlier round, so read tools help.
 */
export function deliveryRequest(input: IDeliveryInput): { text: string; shown: string; lookUp: boolean } {
	const judged = itemsToJudge(input.timeline, input.steps);
	const changes = changesText(input.changes);
	const earlier = earlierChanges(input.timeline, input.steps);
	let specLeft = LIMITS.spec;
	const docs = input.documents.map(d => {
		const text = cutMark(d.text, Math.max(0, specLeft));
		specLeft -= d.text.length;
		return { title: `DOCUMENT ${d.name}`, text, long: true };
	});
	const parts: { title: string; text: string; long?: boolean }[] = [
		{ title: 'REQUEST', text: cutMark(input.goal.trim(), LIMITS.goal) },
		...(input.rules?.trim() ? [{ title: 'RULES', text: cutMark(input.rules.trim(), LIMITS.rules) }] : []),
		...docs,
		{ title: 'PLAN', text: planText(input.timeline, judged) },
		{ title: 'STEPS (in order)', text: stepsText(input.timeline, input.steps) },
		...(input.tests.length ? [{ title: 'EXISTING TESTS THAT NAME A CHANGED FILE', text: input.tests.map(f => `- ${f}`).join('\n') }] : []),
		...(earlier.length ? [{ title: 'CHANGED IN AN EARLIER ROUND (not shown)', text: earlier.join(', ') }] : []),
		{ title: 'CHANGES', text: changes.text, long: true },
		...(input.otherChanges?.length ? [{ title: 'ALSO CHANGED SINCE THE START (not by a step that is known; not shown)', text: clip(input.otherChanges.join(', '), 4000) }] : [])
	];
	return {
		text: [...parts.map(p => `=== ${p.title} ===\n${p.text}`), 'Review it now. JSON only.'].join('\n\n'),
		shown: parts.map(p => `=== ${p.title} ===\n${p.long ? `(${p.text.length} characters)` : p.text}`).join('\n\n'),
		lookUp: changes.cut || earlier.length > 0 || specLeft < 0 || !!input.otherChanges?.length
	};
}

// ---------------------------------------------------------------------------------------------------------------------
// The reply

const quoteKey = (t: string) => t.toLowerCase().replace(/[*_`>#|"'\s\u2018\u2019\u201c\u201d]+/g, '');

/** The words shown when a proof does not count. */
const CHECK_AGAIN = 'check it again: the last check was before the last change';

/**
 * The review's reply, checked by code against the recorded run: only steps that exist, worked and are not older than the
 * item's own last change of a code file prove an item; a requirement counts as left out only with words that are really
 * in the request or a document. A text: why the reply cannot be used.
 */
export function readDeliveryReply(reply: string, input: Pick<IDeliveryInput, 'goal' | 'rules' | 'documents' | 'timeline' | 'steps' | 'tests'>): IDeliveryVerdict | string {
	const o = jsonObjectIn(reply);
	if (!o || !Array.isArray(o.items)) {
		return 'the reply is not the JSON that was asked for';
	}
	const str = (v: unknown) => typeof v === 'string' ? oneLine(v) : '';
	const int = (v: unknown) => Math.floor(Number(v)) || 0;
	const itemOf = stepItems(input.timeline);
	const at = new Map(input.steps.map((s, i) => [s.no, i]));
	const unchecked: IUncheckedItem[] = [];
	for (const it of itemsToJudge(input.timeline, input.steps)) {
		const r = (o.items as Record<string, unknown>[]).find(x => !!x && typeof x === 'object' && int(x.n) === it.n);
		if (!r) {
			// not judged: nothing is claimed about it
			continue;
		}
		const lastChange = input.steps.reduce((last, s, i) => itemOf.get(s.no) === it.n && s.changed.some(n => isCodeName(n, s.tool)) ? i : last, -1);
		const proof = (Array.isArray(r.proof) ? r.proof : [r.proof]).map(int).map(n => at.get(n)).filter((i): i is number => i !== undefined && input.steps[i].ok);
		const missing = clip(str(r.missing), LIMITS.text);
		if (!missing && proof.some(i => i >= lastChange)) {
			continue;
		}
		const tried = at.get(int(r.tried));
		unchecked.push({
			n: it.n,
			missing: missing || (proof.length ? `${CHECK_AGAIN}${it.doneWhen ? ` (${clip(it.doneWhen, LIMITS.text)})` : ''}` : clip(it.doneWhen, LIMITS.text) || itemTitleText(it)),
			...(tried !== undefined && !input.steps[tried].readOnly ? { tried: input.steps[tried].no } : {})
		});
	}
	const source = quoteKey([input.goal, input.rules ?? '', ...input.documents.map(d => d.text)].join('\n'));
	const leftOut: string[] = [];
	for (const x of Array.isArray(o.left_out) ? o.left_out as Record<string, unknown>[] : []) {
		const what = clip(str(x?.what), LIMITS.text);
		const quote = quoteKey(str(x?.quote));
		if (what && quote.length >= 4 && source.includes(quote) && !leftOut.includes(what) && leftOut.length < LIMITS.leftOut) {
			leftOut.push(what);
		}
	}
	const tests = [...new Set((Array.isArray(o.tests) ? o.tests : []).map(str))].filter(f => input.tests.includes(f));
	return { unchecked, leftOut, tests };
}

/**
 * A changed file that makes an earlier check too old: no document, test, commit, ticket or template written after it. Of a
 * command's files only code: a run or a test may write reports and data.
 */
function isCodeName(name: string, tool: string): boolean {
	return !/^(?:ticket|template|workflow|commit) /.test(name) && !isCheckedDocument(name) && !isTestFile(name) && (!/run_command$/.test(tool) || CODE_EXT.test(name));
}

// ---------------------------------------------------------------------------------------------------------------------
// Back to work, or accept

export interface IDeliveryAsk {
	/** How often the agent was sent back so far. */
	readonly sentBack: number;
	/** The number of steps recorded when it was sent back last. */
	readonly stepsAtAsk: number;
	/** What was open then. */
	readonly before?: IDeliveryVerdict;
}

/**
 * Whether the agent is sent back. The first time: whenever something is open. The second (last) time: a check was not
 * even tried, or a left-out part was not worked on, or only some of them are done now.
 */
export function goesBack(v: IDeliveryVerdict, ask: IDeliveryAsk, steps: readonly IDeliveryStep[]): boolean {
	if (!hasFindings(v) || ask.sentBack >= DELIVERY_ROUNDS) {
		return false;
	}
	if (ask.sentBack === 0) {
		return true;
	}
	const since = steps.slice(ask.stepsAtAsk);
	return v.unchecked.some(u => u.tried === undefined)
		|| (v.leftOut.length > 0 && (!since.some(s => s.changed.length > 0) || v.leftOut.length < (ask.before?.leftOut.length ?? 0)));
}

/** The message that sends the agent back to work (short: it stays in the conversation). */
export function deliveryMessage(v: IDeliveryVerdict, again: boolean): string {
	return [
		again ? 'Still open (a check counts as impossible only after a real try in this run):' : 'Not finished yet. A review of the request against your steps found this open.',
		...(v.unchecked.length ? ['Not checked since the last change:', ...v.unchecked.map(u => `- item ${u.n}: ${u.missing}${u.tried !== undefined ? ` (step ${u.tried} tried it and could not)` : ''}`)] : []),
		...(v.leftOut.length ? ['Asked for, but not in your work:', ...v.leftOut.map(x => `- ${x}`)] : []),
		...(v.tests.length ? ['Existing tests of the files you changed that did not run or failed (run them too, not only your new ones, and report every failure):', ...v.tests.map(x => `- ${x}`)] : []),
		'Do this now with your tools, then give the whole final answer again. If something cannot be done, try it first, then say in the answer what you tried and the exact error.'
	].join('\n');
}

export const DELIVERY_FINISH_NOW = 'The extra work after the review has reached its limit. Leave everything in a working state and give your final answer now; say what is still open.';

/** When a later review could not run: what the last one found, without the items that were worked on successfully since then. */
export function withoutNewWork(v: IDeliveryVerdict, t: IIntentTimeline, steps: readonly IDeliveryStep[], stepsAtAsk: number): IDeliveryVerdict {
	const itemOf = stepItems(t);
	const since = steps.slice(stepsAtAsk).filter(s => s.ok && !s.readOnly);
	const worked = new Set(since.map(s => itemOf.get(s.no)));
	return { unchecked: v.unchecked.filter(u => !worked.has(u.n)), leftOut: since.some(s => s.changed.length > 0) ? [] : v.leftOut, tests: since.length ? [] : v.tests };
}

export function deliverySkippedNotice(error: string): string {
	return `The review of the finished work did not run, so an item may be shown as done without a check of it.\n\nOriginal error: ${error}`;
}

/** The text of the review's step in the trace; its first line is the row's title. */
export function deliveryStepText(v: IDeliveryVerdict | undefined, back: boolean, error?: string): string {
	if (!v) {
		return `Skipped: ${error ?? 'unknown error'}`;
	}
	if (!hasFindings(v)) {
		return 'Every item was checked and nothing is left out.';
	}
	const counts = [v.unchecked.length ? `${v.unchecked.length} not checked` : '', v.leftOut.length ? `${v.leftOut.length} left out` : '', v.tests.length ? `${v.tests.length} existing test file${v.tests.length === 1 ? '' : 's'} to run` : ''].filter(Boolean).join(', ');
	return [`${counts}${back ? ' (sent back)' : ''}`, ...findingLines(v)].join('\n');
}

function findingLines(v: IDeliveryVerdict): string[] {
	return [
		...v.unchecked.map(u => `Not checked: item ${u.n}: ${u.missing}${u.tried !== undefined ? ` (tried in step ${u.tried})` : ''}`),
		...v.leftOut.map(x => `Not done: ${x}`),
		...v.tests.map(x => `Existing test not run or failed: ${x}`)
	];
}
