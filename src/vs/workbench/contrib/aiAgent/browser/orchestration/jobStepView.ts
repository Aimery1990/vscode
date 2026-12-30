/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $ } from '../../../../../base/browser/dom.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { copyIconButton, showCopied } from '../../../../browser/copyIconButton.js';
import { accLink, accPill, accShortenedHint, setShortenedText } from '../../../customModules/browser/componentCardStyles.js';
import { RUN_COMMAND_TOOL } from '../../common/codingTools.js';
import { formatClockTime, formatRunDuration } from '../../../workflowsManager/common/ticketRunHistory.js';
import { askedOf } from '../../common/orchestration/askedFor.js';
import { commandInShort } from '../../common/orchestration/commandInShort.js';
import { CaseHow, countedCases, currentAttempt, Decision, FINISHED_STEPS, ICaseOutcome, IJob, IJobAction, IJobAttempt, IJobCase, IJobFile, IJobStep, IJobTask, IJobTry, JobRole, outcomeOf, planSteps, stepOfId } from '../../common/orchestration/jobModel.js';
import { ATTEMPT_LABELS, CASE_RESULT_LABELS, caseBeforeWords, caseHowWords, decisionWords, DID_NOT_PASS, failedAtLast, IStepField, isOfText, isStillCounting, JOB_IDS, judgmentFields, notChecked, onlyTestedAgain, placeName, progressWords, ROLE_LABELS, stepFields, wholeIds, withNames } from '../../common/orchestration/jobText.js';
import { decidingNow, IAtWork, readingNow, replyWords, stepNow, testNow, verifierNow } from '../../common/orchestration/atWork.js';
import { changeOf, IAttemptChange } from '../../common/orchestration/attemptChange.js';
import { countPoints, IPointCounts, ITryOf, lastPoint, oneStep, POINT_ORDER, pointOf, pointParts, PointState, pointsOfJob, requirementStands, STANDS_LABELS, standsCounts, triedIn, triesOf, worstOf } from '../../common/orchestration/jobStages.js';
import { isCut, reasonBeside } from '../../common/orchestration/wholeTexts.js';
import { changedAgain, IChangedAgain, IToldNow, IWorkStep, stepAtWork, stepsOfWork, toldIn, workStepName } from '../../common/orchestration/oneAiSteps.js';
import { RepliesNow } from '../../common/orchestration/repliesNow.js';
import { inOneLine, oneLine } from '../../common/orchestration/textParts.js';
import { DrawBudget, drawKeyed, IKeyedPart } from '../liveDraw.js';
import { ACTION_VISUALS, CASE_VISUALS, DECISION_PILLS, IJobVisual, inBetween, jobIcon, JobTone, LEVEL_VISUALS, POINT_VISUALS, PROGRESS_VISUALS, ROLE_VISUALS, stepVisual, toneClass, TRY_VISUALS, WORK_STEP_VISUALS } from './jobIcons.js';
import './media/jobView.css';

/*
 * AI-07: a step of a job with its eight fields and its three roles (Executor, Verifier, Judge), and the small parts the
 * whole job view (jobView.ts) is made of: a row that opens, a field, a list, a box with a long text.
 *
 * Everything shown comes from the job. The body of a row is made when the user opens it and is gone when it is folded, so
 * a job of thousands of calls costs what is seen of it.
 */

/** What a step needs from the place the view is in. */
export interface IJobStepHost {
	/** The call and result with this number, as the run log has it. */
	callText(no: number): string | undefined | Promise<string | undefined>;
	copy(text: string): void;
	openFile?(path: string): void;
	/** The path as the user knows it: without the folder the agent works in. */
	shownPath?(path: string): string;
}

/**
 * What the parts of a view share: the job as it is now, and what the user opened. There is one per view and it lives as
 * long as the view, so a click reads the job of the moment of the click.
 */
export interface IJobScreen {
	/** The list of what goes on, as it was drawn last (UI-252). */
	listNow?: HTMLElement;
	job: IJob;
	/** The run goes on now: without it nothing is shown as running. */
	live: boolean;
	/** How many rows this drawing may still make. */
	budget: DrawBudget;
	readonly host: IJobStepHost;
	isOpen(key: string): boolean;
	/** Opens or folds something, and draws. */
	setOpen(key: string, open: boolean): void;
	/** Goes to a requirement, a task, a step, a test case, or a plan ("T1/p2"). */
	reveal(id: string): void;
	/** The model that did the part of this role in the step (undefined: not known). */
	modelOf(role: JobRole, step: string): string | undefined;
	/** A time that counts up from here ("1:11"). */
	clock(since: number): HTMLElement;
	/** Since when a tool call runs. */
	callSince(no: number): number | undefined;
	/** UI-254: the text with everything whole that was cut in it when it was made. */
	whole(text: string): string;
	/** UI-255: when the work is over: how this check (or task, or requirement) stands at the end. Undefined: it does not count, for example it is of a plan that was given up. */
	atEnd(id: string): PointState | undefined;
	/** UI-255: goes to the first of these checks, at the next click to the next one. */
	showNext(ids: readonly string[]): void;
	/** The replies the conversations wait for. */
	readonly replies: RepliesNow;
	/** The phone gets all of it with every change: fewer rows of what goes on. */
	readonly short?: boolean;
}

// ----- the small parts -----

/** Words and elements in one line. */
export type Words = readonly (HTMLElement | string)[];
/** Words whose colour says something. */
export type Toned = readonly [words: string, tone: JobTone];

export const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
const capital = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);
/** The `sig` of a part: the values it shows. */
export const sigOf = (...values: readonly unknown[]) => JSON.stringify(values);
/** Without what is empty: rows and lists leave out what there is nothing to say about. */
const said = <T extends string | Toned>(...words: readonly (T | '')[]) => words.filter((w): w is T => w !== '');

export function setAttrs(el: HTMLElement, attrs: Readonly<Record<string, string>>): void {
	for (const [name, value] of Object.entries(attrs)) {
		if (el.getAttribute(name) !== value) {
			el.setAttribute(name, value);
		}
	}
}

/** An element that holds other parts and stays as long as they are drawn. */
export function group(key: string, cls: string, parts: readonly IKeyedPart[], attrs: Readonly<Record<string, string>> = {}): IKeyedPart {
	return {
		key, sig: '',
		create: () => $(`div.${cls}`),
		update: el => {
			setAttrs(el, attrs);
			drawKeyed(el, parts);
		}
	};
}

/** Plain words. */
export function textPart(key: string, cls: string, words: string): IKeyedPart {
	return { key, sig: sigOf(cls, words), create: () => $(`div.${cls}`, undefined, words) };
}

/** A text that may name tasks, steps and test cases. */
export function linkedPart(s: IJobScreen, key: string, cls: string, words: string): IKeyedPart {
	return { key, sig: sigOf(cls, words), create: () => $(`div.${cls}`, undefined, ...linked(s, words)) };
}

export function listPart(s: IJobScreen, key: string, lines: readonly string[]): IKeyedPart[] {
	return lines.length ? [{ key, sig: sigOf(lines), create: () => $('ul.job-list', undefined, ...lines.map(l => $('li', undefined, ...linked(s, l)))) }] : [];
}

/** So many points of a list stand there, the others are in a row that opens. */
const FIRST_POINTS = 10;
/** A point that is longer is one line until it is opened. */
const SHORT_POINT = 90;

/** UI-248: a list whose points may be whole paragraphs. All of each point is there: opened, its line shows it to its end. */
export function pointsPart(s: IJobScreen, key: string, points: readonly string[]): IKeyedPart[] {
	const state = (text: string): PointState => text.includes(DID_NOT_PASS) ? 'failed' : 'not_checked';
	const icon = (text: string) => jobIcon(POINT_VISUALS[state(text)]);
	const row = (cut: string, i: number): IKeyedPart => {
		const text = s.whole(cut);
		return text.length <= SHORT_POINT ? { key: `point ${i}`, sig: text, create: () => $('div.job-point', undefined, icon(text), ' ', ...linked(s, text)) }
			: wholeLine(s, `${key}:${i}`, text, () => linked(s, text), () => withNames(s.job, text), () => [icon(text)]);
	};
	points = [...points].sort((a, b) => POINT_ORDER.indexOf(state(a)) - POINT_ORDER.indexOf(state(b)));
	// (a row for one more would be as long as that one)
	const first = points.length > FIRST_POINTS + 1 ? FIRST_POINTS : points.length;
	const more = `${points.length - first} more`;
	return [
		...points.slice(0, first).map(row),
		...(first < points.length ? [fold(s, { key: `${key}:more`, cls: 'job-same', sig: more, row: () => [rowWords([more])], body: () => points.slice(first).map((p, i) => row(p, first + i)) })] : [])
	];
}

/** A word at the left, and at the right what it says. */
function labelled(key: string, cls: string, attrs: Record<string, string>, label: string, parts: readonly IKeyedPart[]): IKeyedPart {
	return {
		key, sig: label,
		create: () => $(`div.job-line.${cls}`, attrs, $('span.job-label', undefined, label), $('div.job-value')),
		update: el => drawKeyed(el.lastElementChild as HTMLElement, parts)
	};
}

/** One of the eight fields of a step; `parts` empty: why there is nothing here yet. */
function field(name: string, f: IStepField, parts: readonly IKeyedPart[]): IKeyedPart {
	return labelled(name, 'job-field', { 'data-field': name }, f.label, parts.length ? parts : [textPart('none', 'job-none', f.none ?? '')]);
}

/** Something known about a task, a plan or a test case; left out when there is nothing to say. */
export function fact(name: string, label: string, parts: readonly IKeyedPart[]): IKeyedPart[] {
	return parts.length ? [labelled(name, 'job-fact', { 'data-fact': name }, label, parts)] : [];
}

export function textFact(s: IJobScreen, name: string, label: string, words: string | undefined): IKeyedPart[] {
	return fact(name, label, words ? [linkedPart(s, 'text', 'job-text', words)] : []);
}

export interface IFold {
	/** Names the row in the view: what the user opened stays open under this name. */
	readonly key: string;
	readonly cls: string;
	readonly attrs?: Readonly<Record<string, string>>;
	/** Everything `row` shows. */
	readonly sig: string;
	/** What stands in the row, after its chevron. */
	row(): Words;
	/** UI-244: what goes on now, on a line of its own that never gets longer or shorter; it changes often, and the row stays. */
	readonly now?: readonly (Toned | string | IAtWork)[];
	/** Asked only while the row is open. */
	body(): readonly IKeyedPart[];
}

/** A row that opens. The element and its row stay, whatever changes: neither the keyboard focus nor what is open in the body is lost. */
export function fold(s: IJobScreen, f: IFold): IKeyedPart {
	return {
		key: f.key, sig: f.cls, row: true,
		create: () => {
			const el = $<HTMLDetailsElement>(`details.job-fold.${f.cls}`, { 'data-row': f.key });
			// (opened by something else than a click on the row, for example a search in the page)
			el.ontoggle = () => {
				if (el.isConnected && el.open !== s.isOpen(f.key)) {
					s.setOpen(f.key, el.open);
				}
			};
			return el;
		},
		update: el => {
			const open = s.isOpen(f.key);
			(el as HTMLDetailsElement).open = open;
			setAttrs(el, f.attrs ?? {});
			drawKeyed(el, [
				{
					key: 'summary', sig: '',
					create: () => {
						const summary = $('summary', { 'data-no-ticket-mentions': 'true' });
						summary.onclick = e => {
							e.preventDefault();
							s.setOpen(f.key, !s.isOpen(f.key));
						};
						return summary;
					},
					update: summary => drawKeyed(summary, [{
						key: 'row', sig: f.sig,
						create: () => $('div.job-row', undefined, $(`span.job-chevron${ThemeIcon.asCSSSelector(Codicon.chevronRight)}`, { 'aria-hidden': 'true' }), ...f.row()),
						update: row => drawLive(s, row, f.now)
					}])
				},
				...(open ? [{ key: 'body', sig: '', create: () => $('div.job-body'), update: (body: HTMLElement) => drawKeyed(body, f.body(), s.budget) }] : [])
			]);
		}
	};
}

/** The words of a row: what it is; at the right how it stands (below it when there is no room); under them what is to say about that. */
export function rowWords(title: Words, aside: readonly (HTMLElement | string | Toned)[] | 'now' = [], note: Words = []): HTMLElement {
	return $('div.job-words', undefined,
		$('span.job-title', undefined, ...title),
		...(aside === 'now' ? [livePlace()] : aside.length ? [$('span.job-aside', undefined, ...aside.map(w => typeof w === 'string' ? $('span', undefined, w) : Array.isArray(w) ? toned(w as Toned) : w as HTMLElement))] : []),
		...(note.length ? [$('span.job-note', undefined, ...note)] : []));
}

const isAtWork = (x: string | Toned | IAtWork): x is IAtWork => typeof x === 'object' && !Array.isArray(x);
export const idWords = (id: string) => $('span.job-id', undefined, id);
/** What goes on now, with the time since it began. */
export const nowParts = (s: IJobScreen, now: IAtWork): (HTMLElement | string)[] => now.since === undefined ? [now.words] : [now.words, s.clock(now.since)];
/** The place in a row for what goes on now (`drawLive` fills it). */
export const livePlace = () => $('span.job-aside.job-live');

export function drawLive(s: IJobScreen, row: HTMLElement, now: readonly (Toned | string | IAtWork)[] | undefined): void {
	const el = now && Array.from(row.children).flatMap(x => Array.from(x.children) as HTMLElement[]).find(x => x.classList.contains('job-live'));
	if (el) {
		drawKeyed(el, now.map((x, i): IKeyedPart => ({
			key: String(i), sig: sigOf(x),
			create: () => typeof x === 'string' ? $('span', undefined, x) : isAtWork(x) ? $('span.job-live-now', undefined, ...nowParts(s, x).flatMap((w, k) => k ? [' ', w] : [w])) : toned(x)
		})));
	}
}

const toned = ([words, tone]: Toned) => $(`span.job-toned.${toneClass(tone)}`, undefined, words);

/** The text with the tasks, steps and test cases it names as links; the id of a step or a case is replaced by words a reader knows. */
export function linked(s: IJobScreen, cut: string): Words {
	const value = s.whole(cut);
	const out: (HTMLElement | string)[] = [];
	let at = 0;
	for (const m of value.matchAll(JOB_IDS)) {
		// (the only task needs no name)
		const words = m[0].includes('/') || s.job.tasks.length > 1 ? placeName(s.job, m[0]) : undefined;
		if (words) {
			out.push(value.slice(at, m.index), nameLink(words, () => s.reveal(m[0])));
			at = m.index + m[0].length;
		}
	}
	out.push(value.slice(at));
	return out.filter(w => w !== '');
}

/** A link in the middle of a text. The name of a test is a whole sentence, and the words of a button do not flow with the text. */
function nameLink(words: string, onClick: () => void): HTMLElement {
	const link = $('a.acc-link.job-name-link', { role: 'button', tabindex: '0', title: words }, words);
	const go = (e: Event) => {
		e.preventDefault();
		e.stopPropagation();
		onClick();
	};
	link.onclick = go;
	link.onkeydown = e => {
		if (e.key === 'Enter' || e.key === ' ') {
			go(e);
		}
	};
	return link;
}

/** Copies the whole text, read at the click. */
export function copyButton(s: IJobScreen, key: string, title: string, read: () => string | undefined | Promise<string | undefined>): HTMLElement {
	const btn = copyIconButton('job-copy', title, { persist: { scope: s, key } });
	btn.onmousedown = e => e.stopPropagation();
	btn.onclick = async e => {
		e.preventDefault();
		e.stopPropagation();
		const value = await read();
		if (value) {
			s.host.copy(value);
		}
		showCopied(btn, !!value);
	};
	return btn;
}

/** UI-254: copies a text that stands there: the phone has it too. */
export function copyText(s: IJobScreen, key: string, title: string, text: string): HTMLElement {
	const btn = copyButton(s, key, title, () => text);
	if (s.short) {
		btn.dataset.copies = text;
	}
	return btn;
}

const FIRST_LINES = 3;
const FIRST_CHARS = 240;

/** The first lines of a text, and a button for the rest of it. */
export function longText(s: IJobScreen, key: string, value: string): IKeyedPart[] {
	const whole = value.trimEnd();
	const lines = whole.split('\n').slice(0, FIRST_LINES).join('\n');
	// (not in the middle of a word, unless the text has no spaces)
	const first = (lines.length > FIRST_CHARS ? lines.slice(0, FIRST_CHARS + 1).replace(/^([\s\S]{200,})\s\S*$/, '$1').slice(0, FIRST_CHARS) : lines).trimEnd();
	if (first === whole) {
		return [textPart('text', 'job-text', whole)];
	}
	const all = s.isOpen(key);
	return [
		textPart('text', 'job-text', all ? whole : `${first} ...`),
		{ key: 'more', sig: '', create: () => { const more = accLink('', () => s.setOpen(key, !s.isOpen(key))); more.dataset.turns = key; return more; }, update: el => { el.textContent = el.title = all ? 'Show less' : 'Show all'; } },
		...(all ? [{ key: 'copy', sig: whole, create: () => copyText(s, key, 'Copy all of it', whole) }] : [])
	];
}

interface IBox {
	readonly key: string;
	readonly sig: string;
	/** What the copy button says. Without it there is none, and all of the text stands there: the row around it has the button. */
	readonly copies?: string;
	read(): string | undefined | Promise<string | undefined>;
	/** What is said when there is no text. */
	readonly missing?: string;
}

/** A text as a program gave it: it scrolls in a box of its own; the button copies all of it, also what the box leaves out. */
function boxPart(s: IJobScreen, b: IBox): IKeyedPart {
	return {
		key: b.key, sig: b.sig,
		create: () => {
			const pre = $('pre.job-box-text', { tabindex: '0' });
			const hint = accShortenedHint();
			const el = $('div.job-box', undefined, $('div.job-box-main', undefined, pre, hint), ...(b.copies ? [copyButton(s, b.key, b.copies, () => b.read())] : []));
			const show = (value: string | undefined) => {
				el.classList.toggle('job-box-empty', !value);
				setShortenedText(pre, value || (b.missing ?? ''), hint, b.copies ? undefined : Infinity);
			};
			const value = b.read();
			if (typeof value === 'string' || value === undefined) {
				show(value);
			} else {
				pre.textContent = 'Reading the run log...';
				value.then(show, err => setShortenedText(pre, `The run log could not be read.\n${err}`, hint));
			}
			return el;
		}
	};
}

const FIRST_UNSURE = 5;

/** Files with what happened to them; a click opens one. Those nobody knows the author of (AI-43) stand by themselves: they need not be the work of the AI,
 * and a command that makes many files must not fill the page with them. */
export function filesPart(s: IJobScreen, key: string, files: readonly IJobFile[]): IKeyedPart[] {
	const shownOf = (f: IJobFile) => s.host.shownPath?.(f.path) ?? f.path;
	const row = (f: IJobFile) => $('div.job-file', { 'data-change': f.change },
		$('span.job-file-change', undefined, f.change),
		s.host.openFile && f.change !== 'deleted' ? accLink(shownOf(f), () => s.host.openFile?.(f.path), `Open ${f.path}`) : $('span.job-file-path', { title: f.path }, shownOf(f)));
	const listed = (name: string, list: readonly IJobFile[], line?: string): IKeyedPart => ({
		key: name, sig: sigOf(list, list.map(shownOf), line), create: () => $('div.job-files', undefined, ...list.filter(f => !f.unsure).map(row),
			...(line ? [$('div.job-small', undefined, line)] : []), ...list.filter(f => f.unsure).map(row))
	});
	const unsure = files.filter(f => f.unsure);
	// (a row for one more would be as long as that one)
	const more = unsure.length > FIRST_UNSURE + 1 ? unsure.slice(FIRST_UNSURE) : [];
	const words = plural(more.length, 'more file');
	return files.length ? [
		listed('files', files.filter(f => !more.includes(f)), unsure.length ? 'Changed while a command ran, nobody knows by whom:' : undefined),
		...(more.length ? [fold(s, { key: `${key}:unsure`, cls: 'job-same', sig: words, row: () => [rowWords([words])], body: () => [listed('more', more)] })] : [])
	] : [];
}

// ----- the Executor: tool calls -----

const toolName = (tool: string) => tool.replace(/^anyagent_/, '').replace(/_/g, ' ');
const callSig = (s: IJobScreen, a: IJobAction) => sigOf(a.tool, a.on, a.why, a.said, a.state, a.ms, a.notRun, s.live);
/** Of a command what really runs; all of it when the mouse is on it, and in the row that opens. */
const callWords = (a: IJobAction): Words => {
	const on = a.tool === RUN_COMMAND_TOOL ? commandInShort(a.on) : a.on;
	return [$('span.job-tool', undefined, toolName(a.tool)), on === a.on ? ` ${on}` : $('span', { title: a.on }, ` ${on}`)];
};

function callIcon(s: IJobScreen, a: IJobAction): HTMLElement {
	// (UI-255: a command that failed on the way says nothing about how the work came out)
	const looks = a.state === 'running' && !s.live ? CASE_VISUALS.not_run : a.state === 'failed' && !s.live ? inBetween(ACTION_VISUALS.failed) : ACTION_VISUALS[a.state];
	// (that something was not allowed must not be overlooked; what was only skipped is no matter. When the work is over yellow is only what was not checked)
	return jobIcon(a.state === 'blocked' && !/^skipped/i.test(a.notRun ?? '') ? { ...looks, tone: s.live ? 'warn' : 'accent' } : looks);
}

/** IJobStepHost.callText gave nothing. */
export const CALL_NOT_SAVED = 'The text of this call was not saved: it touched a protected place.';
export const callKey = (no: number) => `c:${no}`;

/** The state of a call when it is not simply done. */
export const callStateWords = (s: IJobScreen, a: IJobAction) => ({ running: s.live ? 'running' : 'interrupted', ok: '', failed: 'failed', blocked: a.notRun?.toLowerCase() ?? 'not run' })[a.state];

/** What the AI said before the call, and what it is for. */
const saidParts = (a: IJobAction): Words => [...(a.said ? [$('span.job-said', undefined, a.said)] : []), ...said(a.why ?? '')];

/** One tool call; opened: the whole call and its result. `on`: the list of all calls says where each one was made. */
export function callRow(s: IJobScreen, a: IJobAction, on?: { readonly key: string; readonly place: string; readonly words: string }): IKeyedPart {
	const aside = () => [...(on?.words ? [accLink(on.words, () => s.reveal(on.place))] : []), ...said(callStateWords(s, a), formatRunDuration(a.ms))];
	return fold(s, {
		key: on?.key ?? callKey(a.no), cls: 'job-call', attrs: { 'data-no': String(a.no), 'data-state': a.state }, sig: sigOf(callSig(s, a), on?.words),
		row: () => [callIcon(s, a), rowWords([...(on ? [$('span.job-call-no', undefined, String(a.no))] : []), ...callWords(a)], aside(), saidParts(a))],
		body: () => [boxPart(s, {
			key: `call ${a.no}`, sig: callSig(s, a), copies: 'Copy the whole call and its result', read: () => s.host.callText(a.no),
			missing: a.state === 'running' && s.live ? 'The call has not ended yet.' : CALL_NOT_SAVED
		})]
	});
}

/** What is open in the newest attempt stays open in the next one; an earlier attempt remembers it by itself. */
const nameOf = (step: IJobStep, a: IJobAttempt | undefined) => a && a !== currentAttempt(step) ? `${step.id}/a${a.n}` : step.id;

const actionsKey = (step: IJobStep, a: IJobAttempt | undefined) => `p:${nameOf(step, a)}:actions`;
const caseKey = (step: IJobStep, a: IJobAttempt | undefined, id: string) => `p:${nameOf(step, a)}:check:${id}`;
const outKey = (step: IJobStep) => `p:${step.id}:out`;
const sameKey = (step: IJobStep, a: IJobAttempt) => `p:${nameOf(step, a)}:same`;
const earlierKey = (step: IJobStep) => `p:${step.id}:earlier`;
const attemptKey = (step: IJobStep, a: IJobAttempt) => `a:${step.id}/a${a.n}`;

function actionParts(s: IJobScreen, step: IJobStep, a: IJobAttempt | undefined, f: IStepField): IKeyedPart[] {
	if (!a || !f.text) {
		return [];
	}
	const key = actionsKey(step, a);
	const last = a.actions[a.actions.length - 1];
	const before = a.before !== undefined ? [textPart('before', 'job-small', 'A copy of the files was kept before the first change.')] : [];
	if (isOneAi(s, step)) {
		// (they are in the steps of the work: workSteps)
		return [textPart('words', 'job-text', f.text), ...filesPart(s, key, a.files), ...before];
	}
	return [
		fold(s, {
			key, cls: 'job-actions', sig: f.text, row: () => [rowWords([f.text!])],
			body: () => [
				...filesPart(s, key, a.files),
				...before,
				...a.actions.map(x => callRow(s, x))
			]
		}),
		...(last && !a.report && !a.endedAt && !s.isOpen(key) ? callsNow(s, a.actions) : [])
	];
}

// ----- the steps of the work of one AI (UI-246) -----

const RESULT_AND_CHECK = 'The result and the check';
const isOneAi = (s: IJobScreen, step: IJobStep) => oneStep(s.job)?.id === step.id;
/** Where a step stands below the requirements; under one of them it is a row of its own. */
export const workStepKey = (no: number) => `u:${no}`;
const earlierStepsKey = (a: IJobAttempt) => `u:earlier ${a.n}`;
/** So many of the newest steps of an attempt always stand there, up to ten more than that; the others are in a row that opens. */
const NEWEST_STEPS = 20;
const hiddenSteps = (all: number) => all > NEWEST_STEPS + 10 ? Math.floor((all - NEWEST_STEPS) / 10) * 10 : 0;

/** A step of the work: the same number wherever it stands. That it is over does not say that it was right. `under`: the requirement it stands under. */
export function workStepRow(s: IJobScreen, w: IWorkStep, under?: string, changed: readonly IChangedAgain[] = []): IKeyedPart {
	const visual = WORK_STEP_VISUALS[w.state];
	const words = [plural(w.actions.length, 'action'), ...said(formatRunDuration(w.ms))];
	const now = w.state === 'running' ? [{ words: 'running', since: w.begun }, words[0]] : undefined;
	const stands = [w.state === 'stopped' ? 'stopped' : 'done', ...words];
	const { what, times, failed } = w.again ?? { what: '', times: 0, failed: 0 };
	const again = times ? `${what} ran ${times} times${failed ? `, ${failed} of them failed` : ''}` : '';
	const files = changed.slice(0, MOST_CHANGED);
	const more = changed.length - files.length;
	return fold(s, {
		key: under === undefined ? workStepKey(w.no) : `${under}:s${w.no}`, cls: 'job-work-step', attrs: { 'data-work-step': String(w.no), 'data-state': w.state },
		sig: sigOf(w.title, w.state, now ? 'now' : stands, again, changed.map(c => [c.file, c.by.no])), now,
		row: () => [jobIcon(visual), rowWords([idWords(workStepName(w)), ` ${w.title}`], now ? 'now' : stands, [
			...said(again),
			...files.map(c => $('span.job-changed-again', undefined, `${c.file.replace(/^.*[\\/]/, '')} was changed again in `, nameLink(workStepName(c.by), () => s.reveal(workStepKey(c.by.no))))),
			...(more > 0 ? [$('span.job-changed-again', undefined, `${plural(more, 'more file')} changed again after the check`)] : [])
		])],
		body: () => w.actions.map(a => callRow(s, a, under === undefined ? undefined : { key: `${under}:${a.no}`, place: '', words: '' }))
	});
}

const MOST_CHANGED = 2;

// ----- marks between the steps (UI-250) -----

/** A word with its icon and a border: seen without reading, and never by its colour alone. */
const mark = (icon: ThemeIcon, tone: JobTone, words: string) => $(`span.job-mark.${toneClass(tone)}`, undefined, $(`span.job-icon${ThemeIcon.asCSSSelector(icon)}`, { 'aria-hidden': 'true' }), words);

/** A text that is one line until it is opened; then all of it stands there, with a button to copy it. */
export function wholeLine(s: IJobScreen, key: string, sig: string, title: () => Words, copies: () => string, before: () => Words = () => [], stands: readonly (string | HTMLElement)[] = []): IKeyedPart {
	const open = s.isOpen(key);
	return fold(s, {
		key, cls: 'job-in-short.job-long-point', sig: sigOf(sig, stands.length, open), body: () => [],
		row: () => [...before(), rowWords(title(), [...stands, ...(open ? [copyText(s, key, 'Copy all of it', copies())] : [])])]
	});
}

const NO_WORDS: Readonly<Record<IToldNow['then'], string>> = {
	acted: 'The AI wrote nothing about it.', answered: 'The AI wrote its answer then.', ended: 'The run ended before the AI went on.', goes_on: 'The AI has not answered yet.'
};

/** The AI was told that it does not get further: why, and its own words after that. Whether its way is another one now nobody knows. */
function toldMark(s: IJobScreen, a: IJobAttempt, t: IToldNow): IKeyedPart {
	const time = formatClockTime(Date.parse(t.at));
	const [first, last] = [t.steps[0], t.steps[t.steps.length - 1]];
	const after = !first ? '' : first === last ? `${workStepName(first)} came after that.` : `${workStepName(first)} to ${last.no} came after that.`;
	const words = t.said === undefined ? NO_WORDS[t.then] : t.said ? '' : 'What the AI wrote is protected, so it is not shown.';
	return group(`told ${a.n}.${t.after}`, 'job-between', [
		{ key: 'head', sig: sigOf(time, t.why), create: () => $('div.job-between-head', undefined, mark(Codicon.lightbulb, 'judge', 'Told to rethink'), $('span', undefined, `at ${time}: ${t.why}.`)) },
		words ? textPart('words', 'job-small', words) : wholeLine(s, `told:${a.n}.${t.after}`, t.said!, () => [$('span.job-label', undefined, 'The AI then:'), ` ${t.said}`], () => t.said!),
		...(after ? [textPart('after', 'job-small', after)] : [])
	], { 'data-mark': 'told' });
}

/** The work after the check: what it was for, and how that stands now. */
function correctionsMark(s: IJobScreen, a: IJobAttempt, isNewest: boolean): IKeyedPart {
	const time = formatClockTime(Date.parse(a.at));
	const all = (a.corrects ?? []).flatMap(c => {
		const r = s.job.requirements.find(x => x.id === c.id);
		// (later work may have changed how it stands: that is no result of these corrections)
		return r ? [{ ...c, r, stands: isNewest ? requirementStands(s.job, r, s.live) : undefined }] : [];
	});
	const count = isNewest && all.length ? `, ${standsCounts(s.job, s.live, all.map(c => c.r)).map(x => x.words).join(', ')}` : '';
	return group(`began ${a.n}`, 'job-between', [
		{ key: 'head', sig: sigOf(time, all.length, count), create: () => $('div.job-between-head', undefined, mark(Codicon.tools, 'verifier', 'Corrections'), $('span', undefined, `after the check, since ${time}${all.length ? `: ${plural(all.length, 'requirement')}${count}` : ''}`)) },
		...all.map(c => wholeLine(s, `corrects:${a.n}:${c.id}`, sigOf(c.id, c.what || c.r.title, c.stands), () => [nameLink(c.id, () => s.reveal(c.id)), ` ${s.whole(c.what || c.r.title)}`], () => `${c.id} ${s.whole(c.what || c.r.title)}`, undefined, c.stands ? [STANDS_LABELS[c.stands]] : []))
	], { 'data-mark': 'corrections' });
}

/** Everything one AI did, in the order it did it: the steps of each attempt, and behind an earlier one what came out of it. */
export function workSteps(s: IJobScreen, task: IJobTask, step: IJobStep): IKeyedPart[] {
	const all = stepsOfWork(s.job, s.live);
	const now = stepAtWork(all);
	const again = changedAgain(all);
	return step.attempts.flatMap((a, i): IKeyedPart[] => {
		const mine = all.filter(w => w.a.n === a.n);
		const hidden = hiddenSteps(mine.length);
		const isNewest = i === step.attempts.length - 1;
		const told = toldIn(a, all, s.live && isNewest);
		const isHidden = (t: IToldNow) => !!t.steps[0] && t.steps[0].no < (mine[hidden]?.no ?? 0);
		const rows = (steps: readonly IWorkStep[]) => steps.flatMap(w => [...told.filter(t => t.steps[0] === w).map(t => toldMark(s, a, t)), workStepRow(s, w, undefined, again.get(w.no))]);
		const inside = told.filter(isHidden).length;
		return [
			...(i ? [a.start === 'retry' ? correctionsMark(s, a, isNewest) : textPart(`began ${a.n}`, 'job-small', beganWords(a))] : []),
			...(hidden ? [fold(s, {
				key: earlierStepsKey(a), cls: 'job-earlier', sig: sigOf(hidden, inside),
				row: () => [rowWords([`Earlier steps (${workStepName(mine[0])} to ${mine[hidden - 1].no})`], inside ? [[toldTimes(inside), 'judge']] : [])], body: () => rows(mine.slice(0, hidden))
			})] : []),
			...rows(mine.slice(hidden)),
			...told.filter(t => !t.steps.length).map(t => toldMark(s, a, t)),
			...(isNewest && listGoesOn(s, a, now) ? workCallsNow(s, all) : []),
			...(isNewest ? [] : [earlierAttempt(s, task, step, a)])
		];
	});
}

export const toldTimes = (n: number) => `told to rethink${n > 1 ? ` ${n} times` : ''}`;

/** UI-248: the step one AI is at, with what it does: seen while the list of the steps is closed. */
export function workNow(s: IJobScreen): IKeyedPart[] {
	const all = stepsOfWork(s.job, s.live);
	const now = stepAtWork(all);
	const a = currentAttempt(oneStep(s.job));
	const last = a && isAtIt(a) ? all.at(-1) : undefined;
	return last ? [workStepRow(s, now ?? last), ...(listGoesOn(s, a!, now) ? workCallsNow(s, all) : [])] : [];
}

const isAtIt = (a: IJobAttempt) => !a.report && !a.checking && !a.endedAt;
/** Also before the first call after Continue, or of the corrections. Not when the step it is at is open: its calls are there already. */
const listGoesOn = (s: IJobScreen, a: IJobAttempt, now: IWorkStep | undefined) => isAtIt(a) && !(now && s.isOpen(workStepKey(now.no)));

/** What came out of the work of one AI, and its last check. */
export const resultRow = (s: IJobScreen, task: IJobTask, step: IJobStep): IKeyedPart => stepRow(s, task, step, RESULT_AND_CHECK, '');

/** How the check of one AI stands while the work goes on (what goes on now is told with its time elsewhere). */
export const checkStands = (s: IJobScreen, task: IJobTask, step: IJobStep): (string | Toned)[] => standing(s, task, step, false).map(x => isAtWork(x) ? x.words : x);

/** The rows to open for a call of one AI. */
export function wayToWork(s: IJobScreen, no: number): string[] {
	const all = stepsOfWork(s.job, s.live);
	const at = all.find(w => w.actions.some(a => a.no === no));
	const mine = at ? all.filter(w => w.a.n === at.a.n) : [];
	return at ? [...(mine.indexOf(at) < hiddenSteps(mine.length) ? [earlierStepsKey(at.a)] : []), workStepKey(at.no), callKey(no)] : [];
}

/** A call on one line, which nothing opens. */
export const callLine = (s: IJobScreen, a: IJobAction, since = s.callSince(a.no)): IKeyedPart =>
	({ key: String(a.no), sig: sigOf(callSig(s, a), since), create: () => $('div.job-last-call', undefined, callIcon(s, a), rowWords(callWords(a), since === undefined ? said(callStateWords(s, a)) : [s.clock(since)])) });

/** So many of the newest calls (all of them are in the row that opens). */
const NOW_CALLS = 200;
const NOW_CALLS_SHORT = 30;
const mostNow = (s: IJobScreen) => s.short ? NOW_CALLS_SHORT : NOW_CALLS;

/** `step`: a line with its name stands above its calls (what it said is not repeated when that is the name). */
interface ICallsOf { readonly step?: IWorkStep; readonly calls: readonly IJobAction[] }

/**
 * What it does now is seen without opening anything. UI-244: a list that only grows, in a box of one height, so nothing
 * below it moves: what the AI said, and each call on one line. It stays at its end unless the user scrolled up
 * (by its style: column-reverse).
 */
export const callsNow = (s: IJobScreen, calls: readonly IJobAction[]) => callsBox(s, [{ calls: calls.slice(-mostNow(s)) }]);

/** UI-251: one AI begins a new step after a call or two, so its list goes on over the steps. */
function workCallsNow(s: IJobScreen, steps: readonly IWorkStep[]): IKeyedPart[] {
	const newest: ICallsOf[] = [];
	for (let i = steps.length - 1, left = mostNow(s); i >= 0 && left > 0; i--) {
		const calls = steps[i].actions.slice(-left);
		newest.unshift({ step: steps[i], calls });
		left -= calls.length;
	}
	return callsBox(s, newest);
}

const stepLine = (w: IWorkStep): IKeyedPart => {
	const words = `${workStepName(w)} ${w.title}`;
	return { key: `step ${w.no}`, sig: words, create: () => $('div.job-small.job-calls-step', undefined, words) };
};

function callsBox(s: IJobScreen, all: readonly ICallsOf[]): IKeyedPart[] {
	return s.live && all.some(x => x.calls.length) ? [
		listBox(s, 'calls now', 'What it does now', () => all.flatMap(({ step, calls }) => [...(step ? [stepLine(step)] : []), ...calls.flatMap((a): IKeyedPart[] => {
			const since = a.state === 'running' ? s.callSince(a.no) : undefined;
			const words = a.why ?? '';
			return [
				...(a.said && !(a === step?.actions[0] && a.said.trim().replace(/[.:]$/, '') === step.title) ? [{ key: `said ${a.no}`, sig: a.said, create: () => $('div.job-said', undefined, a.said!) }] : []),
				...(words ? [{ key: `why ${a.no}`, sig: words, create: () => $('div.job-small', undefined, words) }] : []),
				callLine(s, a, since)
			];
		})]))
	] : [];
}

function listBox(s: IJobScreen, key: string, label: string, rows: () => readonly IKeyedPart[]): IKeyedPart {
	return {
		key, sig: '',
		create: () => $('div.job-calls-now', { tabindex: '0', role: 'group', 'aria-label': label }, $('div.job-calls-now-list')),
		update: el => {
			s.listNow = el;
			drawKeyed(el.firstElementChild as HTMLElement, rows());
		}
	};
}

function resultParts(s: IJobScreen, step: IJobStep, a: IJobAttempt | undefined, f: IStepField): IKeyedPart[] {
	return [...(f.text ? longText(s, `p:${nameOf(step, a)}:result`, f.text) : []), ...listPart(s, 'lines', f.lines ?? [])];
}

function executorState(s: IJobScreen, step: IJobStep, a: IJobAttempt | undefined): string | IAtWork {
	if (a && onlyTestedAgain(step, a)) {
		return '';
	}
	// (its words for a check in between and at the end are written after its report)
	const reply = s.live && a && !a.endedAt && !a.report && a === currentAttempt(step) ? s.replies.of('executor', step.id) : undefined;
	if (reply) {
		return { words: replyWords(reply, true), since: reply.since };
	}
	switch (a?.report?.by) {
		case 'text': case 'tool': return 'done';
		case 'blocked': return 'cannot go on';
		case 'stall': case 'checkpoint': return 'paused for a check';
		case undefined: return !a ? '' : a.endedAt || !s.live ? 'interrupted' : 'working';
	}
}

// ----- the Verifier: test cases -----

const HOW_WORDS: Readonly<Record<CaseHow, string>> = { command: 'command', file: 'file', look: 'read', answer: 'answer', auto: 'automatic' };
/** UI-234: the test that runs now. */
const TESTED_NOW: IJobVisual = { icon: Codicon.loading, tone: 'run', spin: true };
const WAITS: IJobVisual = { icon: Codicon.clock, tone: 'muted' };
const NOT_TESTED: IJobVisual = { icon: Codicon.circleLargeOutline, tone: 'muted' };

const NONE: ReadonlySet<string> = new Set();

const caseIn = (task: IJobTask, id: string) => task.steps.find(x => x.id === stepOfId(id))?.cases.find(c => c.id === id);
const passedWords = (a: IJobAttempt) => `${a.check.filter(r => r.got === 'pass').length} of ${a.check.length}`;
const testsWords = (a: IJobAttempt | undefined) => a?.check.length && !a.checking ? `${passedWords(a)} ${a.check.length === 1 ? 'test' : 'tests'} passed` : '';

/** The cases of an attempt: those it was tested with (the last step also runs the cases of the steps before it), and for the newest one those that will run. */
function casesOf(task: IJobTask, step: IJobStep, a: IJobAttempt | undefined): IJobCase[] {
	const tested = (a?.check ?? []).map(r => caseIn(task, r.id)).filter((c): c is IJobCase => !!c);
	if (a !== currentAttempt(step)) {
		return tested;
	}
	const own = countedCases(step);
	return [...own, ...tested.filter(c => !c.out && !own.includes(c))];
}

/** The tests in the closed row "9 same as before" (one alone is shown: the row would be as long). */
function sameAsBefore(step: IJobStep, a: IJobAttempt | undefined): ReadonlySet<string> {
	const same = a && changeOf(step, a)?.same;
	return same && same.size > 1 ? same : NONE;
}

/** "10 same as before: 4 passed, 6 not judged": a closed row must not look as if all of them passed. */
function sameWords(a: IJobAttempt, same: readonly IJobCase[]): string {
	const passed = same.filter(c => outcomeOf(a, c.id)?.got === 'pass').length;
	return `${same.length} same as before${passed === same.length ? '' : `: ${passed ? `${passed} passed, ` : ''}${same.length - passed} not judged`}`;
}

/** How checks came out, in the words and colours of every level (UI-255). */
export const pointWords = (n: IPointCounts): (string | Toned)[] => pointParts(n).map(({ state, words }) => pointToned(state, words));
const pointToned = (state: PointState, words: string): string | Toned => state === 'passed' ? words : [words, POINT_VISUALS[state].tone];
const POINT_STANDS: Readonly<Record<PointState, string>> = { failed: 'failed', not_checked: 'not checked', passed: 'passed' };

/** The work of one AI is over, and it was checked: undefined: it goes on, or it is other work. */
const pointsAtLast = (s: IJobScreen, step: IJobStep): IPointCounts | undefined => !s.live && isOneAi(s, step) ? pointsOfJob(s.job) : undefined;

/** What stands in the body of a check, one after the other. */
interface ICaseFact { readonly name: string; readonly label: string; readonly text: string; readonly isBox?: boolean }

export interface ICaseUnder {
	/** The name of the row there. */
	readonly key: string;
	/** How it stands while the work goes on. */
	readonly stands?: string | Toned;
	/** The commands that were tried for it. */
	readonly tries?: readonly ITryOf[];
}

/** `under`: the row stands in a place of its own, for example under a requirement. */
export function caseRow(s: IJobScreen, task: IJobTask, step: IJobStep, a: IJobAttempt | undefined, c: IJobCase, under?: ICaseUnder): IKeyedPart {
	const got = outcomeOf(a, c.id);
	const now = testAt(s, step, a, c, !!got);
	const from = stepOfId(c.id) === step.id ? 0 : planSteps(task).findIndex(x => x.id === stepOfId(c.id)) + 1;
	const words = said(from ? `from step ${from}` : '', c.out && a !== currentAttempt(step) ? 'taken out later' : '', isStillCounting(got) ? 'not run again' : '', HOW_WORDS[c.how]);
	const isLast = !!under || a === currentAttempt(step) && isInPlan(task, step);
	const end = !s.live && isLast && s.atEnd(c.id) === pointOf(got?.got) ? pointOf(got?.got) : undefined;
	// (what came out in between is no result: what is wrong at the end stands in red, and nothing else)
	const isPast = !end && (!s.live || !isLast);
	const stands = end ? [pointToned(end, POINT_STANDS[end])] : under?.stands ? [under.stands] : [];
	const old = c.replaces ? caseIn(task, c.replaces) : undefined;
	// (a reason may name another test)
	const reason = (text: string) => wholeIds(task, step.id, text);
	const late = !c.late ? '' : old ? `Added later instead of "${old.what}"${old.out ? `: ${reason(old.out.why)}` : ''}` : 'Added later: the work had begun already';
	const visual = end ? POINT_VISUALS[end] : now ? now.waits ? WAITS : TESTED_NOW : got ? isPast ? inBetween(CASE_VISUALS[got.got]) : CASE_VISUALS[got.got] : NOT_TESTED;
	const key = under?.key ?? caseKey(step, a, c.id);
	const open = s.isOpen(key);
	const what = open ? s.whole(c.what) : c.what;
	const facts = open ? caseFacts(s, c, what, got && { ...got, why: got.why && s.whole(reason(got.why)) }, !!end || isPast) : [];
	const copies = () => withNames(s.job, [
		what, ...facts.map(f => `${f.label}:${f.text.includes('\n') ? '\n' : ' '}${f.text}`),
		...(under?.tries?.length ? ['Commands that were tried for it:', ...new Set(under.tries.map(x => x.t.command + (x.t.notRun ? `\n(not run: ${x.t.notRun})` : '')))] : [])
	].join('\n'));
	return fold(s, {
		key, cls: 'job-case', attrs: { 'data-case': c.id, 'data-got': got?.got ?? '' }, sig: sigOf(what, visual.icon.id, visual.tone, stands, words, late, now, open && [facts, under?.tries?.length]),
		row: () => [jobIcon(visual), rowWords([what], [...(now ? nowParts(s, now) : []), ...stands, ...words, ...(open ? [copyText(s, key, 'Copy all of this check', copies())] : [])], linked(s, late))],
		body: () => facts.flatMap(f => f.isBox ? fact(f.name, f.label, [boxPart(s, { key: `${f.name} ${c.id}`, sig: f.text, read: () => f.text })]) : textFact(s, f.name, f.label, f.text))
	});
}

/** UI-255: every check of the work of one AI that is over: what failed, what could not be checked, and the others in a row that opens. */
export function pointRows(s: IJobScreen, task: IJobTask, step: IJobStep, at: string): IKeyedPart[] {
	const all = countedCases(step);
	const of = (state: PointState) => all.filter(c => lastPoint(step, c.id) === state);
	const row = (c: IJobCase) => caseRow(s, task, step, triedIn(step, c.id) ?? currentAttempt(step), c, { key: pointKey(at, c.id), tries: triesOfCase(s, step, c.id) });
	const [open, passed] = [of('not_checked'), of('passed')];
	const first = open.length > FIRST_POINTS + 1 ? FIRST_POINTS : open.length;
	const more = `${open.length - first} more not checked`;
	const others = plural(passed.length, 'check').replace(/$/, ' passed');
	return [
		...of('failed').map(row), ...open.slice(0, first).map(row),
		...(first < open.length ? [fold(s, { key: `${at}:more`, cls: 'job-same', sig: more, row: () => [jobIcon(POINT_VISUALS.not_checked), rowWords([toned([more, 'warn'])])], body: () => open.slice(first).map(row) })] : []),
		...(passed.length ? [fold(s, { key: `${at}:passed`, cls: 'job-same', sig: others, row: () => [jobIcon(POINT_VISUALS.passed), rowWords([others])], body: () => passed.map(row) })] : [])
	];
}

const pointKey = (at: string, id: string) => `${at}:${id}`;
const triesOfCase = (s: IJobScreen, step: IJobStep, id: string) => step.attempts.flatMap(a => triesOf(s.job, a, s.live)).filter(x => x.t.cases.includes(id));

/** The rows to open for a check in the list of `pointRows`, itself with them. */
export function wayToPoint(step: IJobStep, at: string, id: string): string[] {
	const state = lastPoint(step, id);
	const open = countedCases(step).filter(c => lastPoint(step, c.id) === 'not_checked').map(c => c.id);
	return [...(state === 'passed' ? [`${at}:passed`] : open.length > FIRST_POINTS + 1 && open.indexOf(id) >= FIRST_POINTS ? [`${at}:more`] : []), pointKey(at, id)];
}

/** What is done with this test now. A test nobody can run is done while the Verifier reads the work. */
function testAt(s: IJobScreen, step: IJobStep, a: IJobAttempt | undefined, c: IJobCase, isDone: boolean): (IAtWork & { readonly waits: boolean }) | undefined {
	if (!s.live || a !== currentAttempt(step)) {
		return undefined;
	}
	const now = testNow(s.job, step);
	if (now) {
		return now.id === c.id || now.also.includes(c.id) ? { words: now.short, since: now.since, waits: now.waits } : undefined;
	}
	// (all of them are read together: the time stands above)
	return c.how === 'look' && !isDone && readingNow(s.job, step) ? { words: 'being read', waits: false } : undefined;
}

function caseFacts(s: IJobScreen, c: IJobCase, what: string, got: ICaseOutcome | undefined, isOver: boolean): ICaseFact[] {
	const before = caseBeforeWords(c);
	const beforeWhy = c.before?.got === 'fail' || c.before?.got === 'pass' ? c.before.why : undefined;
	const time = got?.ms !== undefined ? ` (${formatRunDuration(got.ms)})` : '';
	const said = got && (isOver ? capital(POINT_STANDS[pointOf(got.got)]) : CASE_RESULT_LABELS[got.got]);
	const why = got?.why && reasonBeside(what, got.why);
	const one = (name: string, label: string, text: string | undefined, isBox?: true): ICaseFact[] => text ? [{ name, label, text, isBox }] : [];
	return [
		...one('covers', 'Proves', c.covers === c.what ? undefined : s.whole(c.covers)),
		// (the name of a file stays as it is)
		...(c.how === 'command' && c.command ? one('how', 'Command', c.command, true) : one('how', 'Test', c.how === 'file' ? caseHowWords(c) : capital(caseHowWords(c)))),
		...one('by', 'Comes from', c.by === 'criteria' ? 'The plan itself: the Verifier wrote no test for it' : c.by === 'program' && c.how !== 'auto' ? 'Added by AnyAgent' : undefined),
		...one('before', 'Before', before && `${capital(before)}${beforeWhy ? `: ${beforeWhy}` : ''}`),
		...one('now', 'Now', said && `${said}${time}${why ? `: ${why}` : ''}`),
		...one('evidence', 'Shown by', got?.evidence, true),
		...one('cut', 'Note', isOver && isCut(what) ? 'The end of the first line was not saved in this run.' : undefined)
	];
}

/** UI-246: a command of the look, opened: all of it. What came out is told with the check it was for. `under`: names the place of the row. */
export function tryRow(s: IJobScreen, step: IJobStep, { a, t, runs }: ITryOf, under: string): IKeyedPart {
	const cut = t.ms === undefined && !runs;
	const stands = runs ? 'running' : cut ? 'stopped before it ended' : t.notRun !== undefined ? 'not run' : formatRunDuration(t.ms);
	return fold(s, {
		key: `y:${under}:${a.n}:${t.no}`, cls: 'job-try', attrs: { 'data-try': `${a.n}/${t.no}` }, sig: sigOf(t.command, stands, t.notRun, step.attempts.length > 1),
		row: () => [jobIcon(TRY_VISUALS[runs ? 'running' : cut || t.notRun !== undefined ? 'not_run' : 'ended']),
		rowWords([$('span', { title: t.command }, oneLine(commandInShort(t.command), 160))], [...(runs ? ['running', s.clock(Date.parse(t.at))] : said(stands)), ...said(step.attempts.length < 2 ? '' : a.start === 'retry' ? 'after the corrections' : 'first check')], said(t.notRun ?? ''))],
		body: () => [boxPart(s, { key: 'command', sig: t.command, copies: 'Copy the command', read: () => t.command })]
	});
}

/**
 * UI-253: the check while the run goes on, on one line that never goes away: the command that runs, and after it the same one
 * with how long it took, until the next begins (most take less than a second, and the model thinks between them). What came
 * out of it nobody wrote down: that is told with the check it was for. `runs`: it is shown as running.
 */
export function tryNowRow(s: IJobScreen, now: { readonly t: IJobTry; readonly runs: boolean } | undefined): IKeyedPart {
	if (!now) {
		return { key: 'none', sig: '', create: () => $('div.job-row', undefined, jobIcon(TRY_VISUALS.running), rowWords([$('span.job-try-label', undefined, 'Checking now:'), ' no command yet'])) };
	}
	const { t, runs } = now;
	const stands = runs ? '' : t.notRun !== undefined ? 'not run' : t.ms === undefined ? 'stopped' : `done, ${formatRunDuration(t.ms)}`;
	return fold(s, {
		key: 'y:now', cls: 'job-try', attrs: { 'data-try': String(t.no) }, sig: sigOf(t.command, t.at, stands),
		row: () => [jobIcon(TRY_VISUALS[runs ? 'running' : t.notRun !== undefined ? 'not_run' : 'ended']),
		rowWords([$('span.job-try-label', undefined, runs ? 'Checking now:' : 'Last check:'), $('span', { title: t.command }, ` ${oneLine(commandInShort(t.command), 160)}`)], [runs ? s.clock(Date.parse(t.at)) : stands])],
		body: () => [boxPart(s, { key: 'command', sig: t.command, copies: 'Copy the command', read: () => t.command }), ...(t.notRun ? [textPart('why', 'job-small', t.notRun)] : [])]
	});
}

/** UI-253: the commands of the check so far, the newest at the bottom: a list of one height, as that of the steps. */
export function triesNow(s: IJobScreen, step: IJobStep): IKeyedPart[] {
	const all = s.live ? step.attempts.flatMap(a => triesOf(s.job, a, true)).slice(-mostNow(s)) : [];
	return all.length ? [listBox(s, 'tries now', 'What the check ran', () => all.map(({ a, t, runs }): IKeyedPart => {
		const stands = runs ? '' : t.notRun !== undefined ? 'not run' : t.ms === undefined ? 'stopped' : formatRunDuration(t.ms);
		return {
			key: `${a.n}:${t.no}`, sig: sigOf(stands),
			create: () => $('div.job-last-call', undefined, jobIcon(TRY_VISUALS[runs ? 'running' : t.notRun !== undefined || t.ms === undefined ? 'not_run' : 'ended']),
				rowWords([$('span', { title: t.command }, oneLine(commandInShort(t.command), 160))], [runs ? s.clock(Date.parse(t.at)) : stands]))
		};
	}))] : [];
}

/** All commands of the look, also those that are for no check. */
function tryParts(s: IJobScreen, step: IJobStep, a: IJobAttempt | undefined): IKeyedPart[] {
	const all = a ? triesOf(s.job, a, s.live) : [];
	const key = `p:${nameOf(step, a)}:tries`;
	const words = plural(all.length, 'command');
	return all.length ? [
		fold(s, { key, cls: 'job-tries', sig: words, row: () => [rowWords(['What it tried'], [words])], body: () => all.map(x => tryRow(s, step, x, key)) })
	] : [];
}

function checkParts(s: IJobScreen, task: IJobTask, step: IJobStep, a: IJobAttempt | undefined, f: IStepField): IKeyedPart[] {
	const newest = a === currentAttempt(step);
	const now = s.live && newest ? testNow(s.job, step) ?? readingNow(s.job, step) : undefined;
	const cases = casesOf(task, step, a);
	// (what was not checked is never hidden when the work is over)
	const same = cases.filter(c => sameAsBefore(step, a).has(c.id) && (s.live || outcomeOf(a, c.id)?.got === 'pass'));
	const failed = cases.filter(c => outcomeOf(a, c.id)?.got === 'fail');
	const rows = (key: string, of: readonly IJobCase[]) => of.length ? [group(key, 'job-cases', of.map(c => caseRow(s, task, step, a, c)))] : [];
	const isEnd = newest && !!pointsAtLast(s, step);
	// (while the work goes on no row changes its place)
	const byResult = (of: readonly IJobCase[]) => s.live ? of : POINT_ORDER.flatMap(state => of.filter(c => pointOf(outcomeOf(a, c.id)?.got) === state));
	const first = newest ? cases.filter(c => !c.late && !isOfText(c)).map(c => c.at).sort()[0] : undefined;
	const out = newest ? step.cases.filter(c => c.out) : [];
	return [
		// (the results themselves are the rows, their sum stands in the head of the panel)
		...(now ? [{
			key: 'words', sig: sigOf(now),
			create: () => $('div.job-text.job-at-work', undefined, ...nowParts(s, now))
		}] : a?.checking && f.text ? [textPart('words', 'job-text', f.text)] : a?.check.length ? [] : [textPart('words', 'job-none', f.none ?? '')]),
		...tryParts(s, step, a),
		// (a row never changes its place: a case that failed goes to the group above the others)
		...(isEnd ? [group('points', 'job-cases', pointRows(s, task, step, `p:${step.id}:check`))] : [...rows('failed', failed), ...rows('cases', byResult(cases.filter(c => !failed.includes(c) && !same.includes(c))))]),
		...(same.length && !isEnd ? [fold(s, { key: sameKey(step, a!), cls: 'job-same', sig: sameWords(a!, same), row: () => [rowWords([sameWords(a!, same)])], body: () => rows('cases', same) })] : []),
		...(first ? [textPart('written', 'job-small', `Written before the work began, at ${formatClockTime(Date.parse(first))}`)] : []),
		...(out.length ? [fold(s, {
			key: outKey(step), cls: 'job-out', sig: String(out.length), row: () => [rowWords([`Taken out (${out.length})`])],
			body: () => out.map(c => ({
				key: c.id, sig: sigOf(c.what, c.out),
				create: () => $('div.job-case-out', { 'data-case': c.id }, $('div', undefined, c.what), $('div.job-small', undefined, ...linked(s, `Why: ${wholeIds(task, step.id, c.out!.why)}`)),
					...(c.out!.quote ? [$('div.job-small', undefined, `The request says: "${c.out!.quote}"`)] : []))
			}))
		})] : [])
	];
}

function verifierState(s: IJobScreen, step: IJobStep, a: IJobAttempt | undefined): string | IAtWork {
	const now = s.live && a === currentAttempt(step) ? verifierNow(s.job, step) : undefined;
	const reply = now && s.replies.of('verifier', step.id);
	if (now) {
		// (while a test runs its row has the time)
		return testNow(s.job, step) ? now.words : reply?.part ? { ...now, words: `${now.words}, ${replyWords(reply, true)}` } : now;
	}
	const points = a === currentAttempt(step) ? pointsAtLast(s, step) : undefined;
	if (points) {
		return pointParts(points).map(p => p.words).join(', ');
	}
	return a?.checking && s.live && !decidingNow(s.job, step) ? 'testing' : a?.check.length ? `${passedWords(a)} passed` : '';
}

// ----- the Judge -----

const DECISION_TONES: Readonly<Record<(typeof DECISION_PILLS)[Decision], JobTone>> = { success: 'ok', accent: 'accent', warning: 'warn', error: 'bad' };

function decisionToned(a: IJobAttempt | undefined): Toned | '' {
	return a?.judgment ? [decisionWords(a.judgment).label, DECISION_TONES[DECISION_PILLS[a.judgment.decision]]] : '';
}

function decisionParts(s: IJobScreen, task: IJobTask, step: IJobStep, a: IJobAttempt | undefined, f: IStepField): IKeyedPart[] {
	const j = a?.judgment;
	if (!j) {
		return [];
	}
	const { label } = decisionWords(j);
	// (who decided stands in the head of the panel)
	const { why } = judgmentFields(s.job, step.id, j);
	const plan = j.decision === 'replan' ? task.plans.find(p => p.v > step.v && p.at >= j.at) : undefined;
	return [
		{ key: 'decision', sig: sigOf(label, why), create: () => $('div.job-decision', undefined, accPill(label, DECISION_PILLS[j.decision]), $('span.job-text', undefined, ...linked(s, why))) },
		...listPart(s, 'lines', f.lines ?? []),
		...(plan ? [{ key: 'plan', sig: String(plan.v), create: () => $('div.job-text', undefined, accLink(`New plan: version ${plan.v}`, () => s.reveal(`${task.id}/p${plan.v}`))) }] : [])
	];
}

function judgeState(s: IJobScreen, step: IJobStep, a: IJobAttempt | undefined): string | IAtWork {
	if (a?.judgment) {
		return { rule: 'by rule', judge: '', program: 'by the program' }[a.judgment.by];
	}
	const now = s.live && a === currentAttempt(step) ? decidingNow(s.job, step) : undefined;
	const reply = now && s.replies.of('judge', step.id);
	return now ? { words: reply?.part ? `deciding, ${replyWords(reply, true)}` : 'deciding', since: now.since } : '';
}

// ----- a step -----

/** The page of one AI calls them checks everywhere. */
const checksWords = (a: IJobAttempt | undefined) => testsWords(a).replace(/\btest/g, 'check');

/** Not a step of a plan that was given up. */
const isInPlan = (task: IJobTask, step: IJobStep) => planSteps(task).includes(step);
const notCheckedIn = (s: IJobScreen, task: IJobTask, step: IJobStep) => s.live || !isInPlan(task, step) ? 0 : casesOf(task, step, currentAttempt(step)).filter(c => s.atEnd(c.id) === 'not_checked' && outcomeOf(currentAttempt(step), c.id)?.got !== 'pass').length;
/** Nothing in it is wrong at the end: it is of a plan that was given up, or what failed was put right by another step. */
const isSettled = (s: IJobScreen, task: IJobTask, step: IJobStep) => !s.live && !pointsAtLast(s, step) && task.state !== 'failed' && !step.cases.some(c => s.atEnd(c.id) === 'failed');

/** How a step stands, for the right side of its row. */
function standing(s: IJobScreen, task: IJobTask, step: IJobStep, waits: boolean): (string | Toned | IAtWork)[] {
	const points = pointsAtLast(s, step);
	if (points) {
		return pointWords(points);
	}
	const a = currentAttempt(step);
	const tries = a && step.attempts.length > 1 ? `attempt ${a.n}` : '';
	const tests = testsWords(a);
	const decision = decisionToned(a);
	const unproven: string | Toned = failedAtLast(step).length ? [`${failedAtLast(step).length} failed`, 'bad'] : notCheckedIn(s, task, step) ? [`${notCheckedIn(s, task, step)} not checked`, 'warn'] : 'done conditionally';
	// (at the end the tests of finished steps run once more)
	if (s.live && testNow(s.job, step) && FINISHED_STEPS.includes(step.state)) {
		return [stepNow(s.job, step), ...said(tries)];
	}
	if (isOneAi(s, step)) {
		// (what came out of a check is told all at once at its end; what is to be done then stands in the steps behind it)
		const { checking, checked } = s.job.reqsNow;
		const wanted = askedOf(s.job);
		if (a?.checking && !a.judgment) {
			return [!s.live ? 'interrupted' : checking.length + checked.length ? `checking, ${wanted.filter(r => checked.includes(r.id)).length} of ${wanted.length} requirements tried` : 'checking'];
		}
		const words = checksWords(a);
		return FINISHED_STEPS.includes(step.state) ? said<string | Toned>(words, step.state === 'unproven' ? unproven : words ? '' : 'done') : s.live ? ['not yet'] : said<string | Toned>(words, ['not finished', 'bad']);
	}
	switch (step.state) {
		case 'running': case 'checking': return [waits ? 'not finished' : s.live ? stepNow(s.job, step, s.replies) : 'interrupted', ...said(tries)];
		case 'unproven': return said<string | Toned>(tests, unproven, tries);
		case 'failed': return said<string | Toned>(tests, decision || ['not finished', 'bad'], tries);
		default: return said<string | Toned>(tests, decision, a ? tries : 'not started');
	}
}

export const stepKey = (id: string) => `s:${id}`;

/** `name`: "Step 2", its place in the plan it is shown in. `title`: what stands behind it. */
export function stepRow(s: IJobScreen, task: IJobTask, step: IJobStep, name: string, title = step.title): IKeyedPart {
	// (a task that was set aside, or waits for an answer, leaves its step where it is: nothing turns there)
	const waits = s.live && task.state === 'blocked';
	const a = currentAttempt(step);
	// (what goes on is told by the steps of its work, not by the row about the check)
	const isAhead = s.live && !waits && !!a && !a.report && !a.checking && isOneAi(s, step);
	const points = pointsAtLast(s, step);
	const worst = points && worstOf(points);
	const visual = isAhead ? NOT_TESTED : worst ? LEVEL_VISUALS[worst] : isSettled(s, task, step) ? withoutRed(stepVisual(step, false)) : stepVisual(step, s.live && !waits);
	const stands = isAhead ? ['not yet'] : standing(s, task, step, waits).map(x => typeof x !== 'string' && !isAtWork(x) && x[1] === 'bad' && isSettled(s, task, step) ? x[0] : x);
	const now = stands.some(isAtWork) ? stands : undefined;
	const open = notChecked(step);
	// (what one AI left open stands above its steps: JobView.judged)
	const note = open.length && task.state === 'completed' && isOneAi(s, step) ? '' : open.length ? `Not checked: ${inOneLine(open)}` : step.state === 'failed' ? wholeIds(task, step.id, step.stateWhy ?? '') : '';
	return fold(s, {
		key: stepKey(step.id), cls: 'job-step', attrs: { 'data-step': step.id, 'data-state': step.state },
		sig: sigOf(name, title, visual.icon.id, visual.tone, now ? 'now' : stands, note), now,
		row: () => [jobIcon(visual), rowWords([idWords(name), ...(title ? [` ${title}`] : [])], now ? 'now' : stands.filter((x): x is string | Toned => !isAtWork(x)), linked(s, note))],
		body: () => stepBody(s, task, step)
	});
}

/** So many earlier attempts stand below the newest one (the one before it first), more in a row of their own. */
const FEW_ATTEMPTS = 3;

function stepBody(s: IJobScreen, task: IJobTask, step: IJobStep): IKeyedPart[] {
	const [reason, title, expected] = stepFields(s.job, step);
	const earlier = step.attempts.slice(0, -1).reverse();
	const attempts = () => earlier.map(a => earlierAttempt(s, task, step, a));
	if (isOneAi(s, step)) {
		// (why it is done, and what an earlier attempt gave, stands elsewhere)
		return [field('expected', expected, listPart(s, 'lines', expected.lines ?? [])), newestAttempt(s, task, step)];
	}
	return [
		field('reason', reason, reason.text ? [linkedPart(s, 'text', 'job-text', reason.text)] : []),
		field('step', title, [textPart('text', 'job-text', step.title), ...step.revisions.flatMap((r, i) => [
			linkedPart(s, `why ${i}`, 'job-small', `Corrected: ${wholeIds(task, step.id, r.why) || 'no reason was given'}`),
			fold(s, { key: `p:${step.id}:before${i}`, cls: 'job-before', sig: '', row: () => [rowWords(['The text before'])], body: () => [textPart('text', 'job-text', r.title), ...listPart(s, 'expected', r.expected)] })
		])]),
		field('expected', expected, listPart(s, 'lines', expected.lines ?? [])),
		newestAttempt(s, task, step),
		...(earlier.length > FEW_ATTEMPTS ? [fold(s, { key: earlierKey(step), cls: 'job-earlier', sig: String(earlier.length), row: () => [rowWords([`Earlier attempts (${earlier.length})`])], body: attempts })] : attempts())
	];
}

const withoutRed = (v: IJobVisual) => v.tone === 'bad' ? inBetween(v) : v;

const beganWords = (a: IJobAttempt) => `${ATTEMPT_LABELS[a.start]} at ${formatClockTime(Date.parse(a.at))}`;

/** The work of one AI goes on: nothing is tried a second time from its start. */
const beganAgain = (a: IJobAttempt) => a.start === 'retry' ? `Corrections after the check, since ${formatClockTime(Date.parse(a.at))}` : beganWords(a);

/** Before the first attempt its fields say that nothing began yet. */
function newestAttempt(s: IJobScreen, task: IJobTask, step: IJobStep): IKeyedPart {
	const a = currentAttempt(step);
	const change = a && changeOf(step, a);
	return group('attempt', 'job-attempt', [
		...(change ? [changePart(s, change, !s.live, isInPlan(task, step))] : []),
		...(a && step.attempts.length > 1 ? [textPart('began', 'job-small', isOneAi(s, step) ? beganAgain(a) : `Attempt ${a.n}: ${beganWords(a)}`)] : []),
		rolePanels(s, task, step, a)
	], { 'data-n': String(a?.n ?? 0) });
}

/** What is different from the attempt before; of work that is over each part leads to its checks (UI-255). */
function changePart(s: IJobScreen, change: IAttemptChange, isOver: boolean, counts: boolean): IKeyedPart {
	return {
		key: 'change', sig: sigOf(change.line, change.parts, isOver, change.parts.map(p => p.ids.map(id => s.atEnd(id)))),
		create: () => $('div.job-change', undefined, ...(isOver && change.parts.length ? change.parts.flatMap(({ words, state, ids }, i) => [
			...(i ? [', '] : []), $(`span.job-toned.${toneClass(counts && ids.some(id => s.atEnd(id) === state) ? POINT_VISUALS[state].tone : 'muted')}`, undefined, accLink(words, () => s.showNext(ids), 'Show the check. Click again for the next one'))
		]) : [change.line]))
	};
}

function earlierAttempt(s: IJobScreen, task: IJobTask, step: IJobStep, a: IJobAttempt): IKeyedPart {
	const one = isOneAi(s, step);
	const name = step.attempts[step.attempts.indexOf(a) + 1]?.start === 'retry' ? 'The check before the corrections' : RESULT_AND_CHECK;
	const wasThen = pointParts(countPoints(a.check.map(r => pointOf(r.got)))).map(p => p.words).join(', ');
	// (how it was then: no colour, that is for how it is now)
	const words = one ? [wasThen ? `then: ${wasThen}` : 'interrupted'] : said<string | Toned>(testsWords(a), a.judgment ? decisionWords(a.judgment).label : 'interrupted');
	const change = one ? undefined : changeOf(step, a)?.line;
	return fold(s, {
		key: attemptKey(step, a), cls: 'job-attempt', attrs: { 'data-n': String(a.n) }, sig: sigOf(a.start, a.at, name, words, change),
		row: () => [...(one ? [jobIcon(WORK_STEP_VISUALS.over)] : []), rowWords(one ? [idWords(name)] : [idWords(`Attempt ${a.n}`), ` ${beganWords(a)}`], words, change ? [change] : [])],
		body: () => [rolePanels(s, task, step, a)]
	});
}

/** The three panels: who does the work, who tests it, who decides. */
function rolePanels(s: IJobScreen, task: IJobTask, step: IJobStep, a: IJobAttempt | undefined): IKeyedPart {
	const [, , , action, result, check, progress, decision] = stepFields(s.job, step, a, s.live);
	const j = a?.judgment;
	const panel = (role: JobRole, does: string, asked: boolean, state: string | IAtWork, fields: readonly IKeyedPart[]): IKeyedPart => {
		const words = [...said(asked ? s.modelOf(role, step.id) ?? '' : ''), ...(state === '' ? [] : [state])];
		return {
			key: role, sig: '',
			create: () => $(`div.job-role.${toneClass(ROLE_VISUALS[role].tone)}`, { 'data-role': role, role: 'group', 'aria-label': `${ROLE_LABELS[role]}, ${does}` }),
			update: el => drawKeyed(el, [
				{
					key: 'head', sig: '', create: () => $('div.job-role-head', undefined, jobIcon(ROLE_VISUALS[role]), rowWords([idWords(ROLE_LABELS[role]), $('span.job-does', undefined, ` ${does}`)], 'now')),
					update: head => drawLive(s, head, words)
				},
				...fields
			])
		};
	};
	return group('roles', 'job-roles', [
		panel('executor', 'does the work', !!a && !onlyTestedAgain(step, a), executorState(s, step, a), [
			field('action', action, actionParts(s, step, a, action)),
			field('result', result, resultParts(s, step, a, result))
		]),
		panel('verifier', 'tests it', step.cases.length > 0, verifierState(s, step, a), [
			field('check', check, checkParts(s, task, step, a, check))
		]),
		panel('judge', 'decides', !!j && j.by !== 'rule', judgeState(s, step, a), [
			field('progress', progress, j ? [{ key: 'progress', sig: j.progress, create: () => $('div.job-progress', undefined, jobIcon(s.live && a === currentAttempt(step) ? PROGRESS_VISUALS[j.progress] : inBetween(PROGRESS_VISUALS[j.progress])), $('span', undefined, progressWords(j.progress))) }] : []),
			field('decision', decision, decisionParts(s, task, step, a, decision))
		])
	]);
}

/** The rows to open for a tool call of a step, from outside to inside (empty: it is not one of its calls). */
export function wayToCall(step: IJobStep, no: number): string[] {
	const a = step.attempts.find(x => x.actions.some(c => c.no === no));
	return a ? [...(a === currentAttempt(step) ? [] : [earlierKey(step), attemptKey(step, a)]), actionsKey(step, a), callKey(no)] : [];
}

/** The rows to open for a test case of a step. */
export function wayToCase(step: IJobStep, id: string): string[] {
	return step.cases.find(c => c.id === id)?.out ? [outKey(step)] : [...(sameAsBefore(step, currentAttempt(step)).has(id) ? [sameKey(step, currentAttempt(step)!)] : []), caseKey(step, currentAttempt(step), id)];
}
