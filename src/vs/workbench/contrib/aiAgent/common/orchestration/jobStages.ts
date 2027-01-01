/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { askedOf, isOwn } from './askedFor.js';
import { CaseResult, countedCases, currentAttempt, IJob, IJobAction, IJobAttempt, IJobCase, IJobRequirement, IJobStage, IJobStep, IJobTry, leafTasks, outcomeOf, planSteps } from './jobModel.js';
import { failedAtLast, isNoFault } from './jobText.js';
import { oneLine } from './textParts.js';

/*
 * UI-246: how the requirements of a job stand that one AI does in one conversation (oneAi.ts), and their stages, for the
 * page. All of the work is checked once, at the end: until then nobody knows whether something is right, only what the AI
 * said that it works on. What nobody said is not claimed.
 */

/** The only step of a job one AI does. Undefined: it is another job, or nothing has begun. */
export function oneStep(job: IJob): IJobStep | undefined {
	const leaves = job.oneAi ? leafTasks(job) : [];
	return leaves.length === 1 ? leaves[0].steps.at(-1) : undefined;
}

/** What the work goes on with after the check found something: the corrections. */
export const isCorrecting = (job: IJob) => !!oneStep(job) && currentAttempt(oneStep(job))?.start === 'retry';

/** The look at the finished work goes on: at all of it, or, after the corrections, at what was wrong. */
export function lookNow(job: IJob, live: boolean): 'all' | 'corrections' | undefined {
	const a = currentAttempt(oneStep(job));
	return live && !job.end && a?.checking && !a.judgment ? isCorrecting(job) ? 'corrections' : 'all' : undefined;
}

/**
 * unknown: nobody said anything about it. Before the check: `not_begun`: the AI named others, not this one; `not_said`: it did not
 * name this one, but may have worked on it: it did something without a word what for, or is at a later stage (UI-272);
 * `probably_...`: only of a stage, a guess (guessStages); `working`: it
 * works on it; `worked_on`: it did before. In the check: `checking`, and `tried`: that is over, and the result is not told yet.
 */
export type Stands = 'unknown' | 'not_begun' | 'not_said' | 'probably_working' | 'probably_worked_on' | 'working' | 'worked_on' | 'checking' | 'tried' | 'correcting' | 'met' | 'partly' | 'not_met' | 'partly_checked' | 'not_checked' | 'failed' | 'dropped';

export const STANDS_LABELS: Readonly<Record<Stands, string>> = {
	unknown: 'Not checked yet', not_begun: 'Not begun', not_said: 'Not named by the AI yet', working: 'Working on it', worked_on: 'Worked on, not checked yet', checking: 'Checking', tried: 'Tried, no result yet',
	probably_working: 'Probably working on it', probably_worked_on: 'Probably worked on',
	correcting: 'Being corrected', met: 'Met', partly: 'Partly met', not_met: 'Not met', partly_checked: 'Partly checked', not_checked: 'Not checked', failed: 'Failed', dropped: 'No longer wanted'
};

/** Some of its checks passed, though others gave no result. */
function hasPassed(job: IJob, r: IJobRequirement): boolean {
	const step = oneStep(job);
	return !!step && (casesFor(job).get(r.id) ?? []).some(c => outcomeOf(triedIn(step, c.id), c.id)?.got === 'pass');
}

export function requirementStands(job: IJob, r: IJobRequirement, live: boolean): Stands {
	if (r.state === 'dropped') {
		return 'dropped';
	}
	const last = live ? undefined : verdictOf(job, r);
	if (last) {
		return last;
	}
	if (!live && (r.state === 'partly' || r.state === 'not_met')) {
		return 'failed';
	}
	const { working, worked, checking, checked } = job.reqsNow;
	const look = lookNow(job, live);
	const isWrong = r.now === 'correcting';
	if (look) {
		const said = checking.length + checked.length > 0;
		if (said ? checking.includes(r.id) : look === 'all' || isWrong) {
			return 'checking';
		}
		if (checked.includes(r.id)) {
			return 'tried';
		}
	}
	if (r.state !== 'open' || r.now === 'not_checked') {
		return r.state !== 'open' ? r.state : hasPassed(job, r) ? 'partly_checked' : 'not_checked';
	}
	if (isWrong) {
		return look ? 'worked_on' : 'correcting';
	}
	return working.includes(r.id) ? live ? 'working' : 'worked_on' : worked.includes(r.id) ? 'worked_on' : notNamed(job, r.stage);
}

const ORDER: readonly (readonly [Stands, string])[] = [
	['failed', 'failed'], ['met', 'met'], ['partly', 'partly met'], ['not_met', 'not met'], ['correcting', 'being corrected'], ['checking', 'being checked'], ['tried', 'tried'],
	['working', 'being worked on'], ['worked_on', 'worked on'], ['partly_checked', 'partly checked'], ['not_checked', 'not checked'], ['not_begun', 'not begun'], ['not_said', 'not named by the AI yet'], ['unknown', 'not checked yet']
];

/** What it does now, or did in between, is for all of the requirements: it names some with each call, and none then (`req_now`). */
const isForAll = (a: IJobAttempt | undefined, last?: true) => {
	const from = a?.actions.findIndex(x => x.serves) ?? -1;
	const isAll = (x: IJobAction) => !x.serves && !x.unsaid;
	return from >= 0 && (last ? isAll(a!.actions.at(-1)!) : a!.actions.slice(from).some(isAll));
};

/** Something was done, and the AI did not say what for. */
export const hasUnsaid = (job: IJob) => !!job.partUnsaid || !!oneStep(job)?.attempts.some(a => a.actions.some(x => x.unsaid));

/**
 * How a requirement of this stage stands that the AI did not name. It has not begun only as long as the work goes on, nothing
 * was done for all of them or without a word what for, and no later stage has begun.
 */
function notNamed(job: IJob, stage: string | undefined): Stands {
	const step = oneStep(job);
	if (currentAttempt(step)?.report || step?.attempts.some(a => isForAll(a))) {
		return 'unknown';
	}
	return hasUnsaid(job) ? 'not_said' : notBegun(job, stage);
}

/** The same by what was named alone: whether this stage, or one behind it, has begun. */
function notBegun(job: IJob, stage: string | undefined): Stands {
	const named = [...job.reqsNow.working, ...job.reqsNow.worked];
	const begun = new Set([...job.stagesBegun, ...job.requirements.filter(r => named.includes(r.id)).map(r => r.stage)]);
	const at = job.stages.findIndex(s => s.id === stage);
	return at >= 0 && job.stages.findLastIndex(s => begun.has(s.id)) > at ? 'not_said' : named.length || stage !== undefined && job.stagesBegun.length ? 'not_begun' : 'unknown';
}

/** All of them are worked on at once now, by the word of the AI. */
export const worksOnAll = (job: IJob) => !job.end && !job.reqsNow.working.length && isForAll(currentAttempt(oneStep(job)), true);

/** The stages the AI works on now, by their ids: those of all requirements it named. What is for all requirements is for no stage. */
export function stagesAt(job: IJob): readonly (string | undefined)[] {
	const { working } = job.reqsNow;
	return job.end || worksOnAll(job) ? [] : working.length ? job.requirements.filter(r => working.includes(r.id)).map(r => r.stage) : [job.stageNow];
}

/** UI-260: what the program looks at besides is not counted with them, but said when it is not as it should be. */
const OTHER_STANDS: readonly (readonly [readonly Stands[], string])[] = [
	[['failed', 'not_met', 'partly'], 'something else is wrong'], [['correcting'], 'something else is being corrected'], [['not_checked', 'partly_checked'], 'not all else was checked']
];

/** How many of the requirements of the user stand how: "2 not met". `of`: of these only. */
export function standsCounts(job: IJob, live: boolean, of?: readonly IJobRequirement[]): readonly { readonly stands: Stands; readonly words: string }[] {
	const all = (of ?? askedOf(job)).map(r => requirementStands(job, r, live));
	// (the worst first)
	const order = live ? ORDER : [...ORDER].sort((a, b) => Number(b[0] === 'failed') - Number(a[0] === 'failed') || Number(b[0] === 'not_checked') - Number(a[0] === 'not_checked'));
	const counts = order.map(([stands, words]) => ({ stands, words, n: all.filter(x => x === stands).length })).filter(x => x.n).map(({ stands, words, n }) => ({ stands, words: `${n} ${words}` }));
	const besides = of ? [] : job.requirements.filter(isOwn).map(r => requirementStands(job, r, live));
	const other = OTHER_STANDS.find(([is]) => is.some(s => besides.includes(s)));
	return other ? [...counts, { stands: other[0].find(s => besides.includes(s))!, words: other[1] }] : counts;
}

// ----- a guess, for the page only -----

interface IStageGuess { readonly now?: string; readonly before: ReadonlySet<string> }

/**
 * UI-272: a GUESS, so that the user sees at a glance where the work is while the AI has not said it: the first stage none of
 * whose requirements was named until then; when each was, the one that was worked on last. `now`: for what goes on; `before`:
 * for what was done without a word and was never told. Only the page shows it, always with "probably": nothing that the AI
 * reads and no verdict may use it.
 */
function guessStages(job: IJob): IStageGuess {
	const before = new Set<string>(), begun = new Set<string>();
	const stageOf = (id: string) => job.requirements.find(r => r.id === id)?.stage;
	let last: string | undefined;
	const guess = () => job.stages.find(s => !begun.has(s.id))?.id ?? last;
	for (const x of oneStep(job)?.attempts.flatMap(a => a.actions) ?? []) {
		for (const s of (x.serves ?? []).map(stageOf)) {
			if (s !== undefined) {
				begun.add(last = s);
			}
		}
		const on = x.unsaid && guess();
		if (on) {
			before.add(on);
		}
	}
	const now = job.partUnsaid && !job.end ? guess() : undefined;
	return { ...(now !== undefined ? { now } : {}), before };
}

/** The stage that probably goes on: a guess (guessStages). */
export const stageProbably = (job: IJob) => guessStages(job).now;

/** "3 being worked on, 2 worked on, 9 not begun" */
export const standsLine = (job: IJob, live: boolean): string => standsCounts(job, live).map(x => x.words).join(', ');

// ----- the stages -----

export interface IStageNow {
	/** What the page calls it: "Stage 2". No task has such an id. */
	readonly id: string;
	/** Undefined: the requirements that belong to no stage (what every work is looked at for in the end). */
	readonly stage: IJobStage | undefined;
	readonly requirements: readonly IJobRequirement[];
	readonly state: Stands;
	/** How each of the requirements stands that are still wanted. */
	readonly each: readonly Stands[];
	/** UI-255: when the work is over: how the checks of its requirements came out. */
	readonly points?: IPointCounts;
}

/** Not "The whole work": with a state behind it that would be read as the state of the job. */
const FOR_ALL_STAGES = 'For all stages';

/** The stages in their order, and behind them what belongs to none. Empty: the job has no stages. `live`: the job goes on now. */
export function stagesOf(job: IJob, live = !job.end): readonly IStageNow[] {
	const isKnown = (id: string | undefined) => job.stages.some(s => s.id === id);
	const guess = hasUnsaid(job) ? guessStages(job) : undefined;
	const now = (id: string, stage: IJobStage | undefined, requirements: readonly IJobRequirement[]): IStageNow => {
		const each = requirements.map(r => requirementStands(job, r, live)).filter(s => s !== 'dropped');
		const points = live || !hasResults(job) ? undefined : addedUp(requirements.map(r => pointsFor(job, r)));
		return { id, stage, requirements, each, state: withGuess(job, stageStands(job, each, stage, live), stage, guess, live), ...(points ? { points } : {}) };
	};
	const rest = job.requirements.filter(r => !isKnown(r.stage));
	return !job.stages.length ? [] : [
		...job.stages.map((stage, i) => now(`Stage ${i + 1}`, stage, job.requirements.filter(r => r.stage === stage.id))),
		...(rest.length ? [now(FOR_ALL_STAGES, undefined, rest)] : [])
	];
}

/** What is known comes first: only where nobody said anything, or for what goes on now, there is the guess. */
function withGuess(job: IJob, state: Stands, stage: IJobStage | undefined, guess: IStageGuess | undefined, live: boolean): Stands {
	if (!stage || !guess || state !== 'not_said' && state !== 'worked_on') {
		return state;
	}
	return live && guess.now === stage.id ? 'probably_working' : state === 'worked_on' ? state : guess.before.has(stage.id) ? 'probably_worked_on' : notBegun(job, stage.id);
}

function stageStands(job: IJob, each: readonly Stands[], stage: IJobStage | undefined, live: boolean): Stands {
	const has = (...states: readonly Stands[]) => each.some(s => states.includes(s));
	const all = (...states: readonly Stands[]) => each.length > 0 && each.every(s => states.includes(s));
	const isNamed = !!stage && live && stagesAt(job).includes(stage.id);
	const worst = live ? undefined : has('failed') ? 'failed' : has('not_checked') ? 'not_checked' : undefined;
	return worst ? worst : has('correcting') ? 'correcting'
		: has('checking') || has('tried') && !all('tried', 'met') ? 'checking'
			: has('working') ? 'working'
				: has('partly', 'not_met') ? all('not_met') ? 'not_met' : 'partly'
					: all('met') ? 'met'
						: has('tried') ? 'tried' : isNamed ? 'working'
							: has('partly_checked') || has('not_checked') && has('met') ? 'partly_checked' : has('not_checked') ? 'not_checked'
								: has('worked_on') || !!stage && job.stagesBegun.includes(stage.id) ? 'worked_on'
									// (what nobody named belongs to all the work: nothing is said of it)
									: has('not_said') ? 'not_said' : has('not_begun') ? 'not_begun' : stage ? notNamed(job, stage.id) : 'unknown';
}

/** Of a stage nobody knows whether it is the one that goes on: all of it is said, in the box on two lines. */
const STAGE_NOT_SAID = 'The AI has not said if it began';

/** `label`: not there while nobody can say how it stands. `count`: how many of its requirements that is true of; when it is all of them, only how many there are. */
export function stageWords(s: IStageNow): { readonly label?: string; readonly count: string } {
	const n = (...states: readonly Stands[]) => s.each.filter(x => states.includes(x)).length;
	const all = s.each.length;
	const total = `${all} requirement${all === 1 ? '' : 's'}`;
	const part = (count: number, words: string) => count === all ? total : `${count} of ${all} ${words}`;
	const isNow = s.state === 'working' || s.state === 'checking' ? n(s.state) : 0;
	if (s.points && (s.state === 'failed' || s.state === 'not_checked')) {
		const [first, ...others] = pointParts(s.points).map(p => p.words);
		return others.length ? { label: first, count: others.join(', ') } : first ? { count: first } : { label: STANDS_LABELS[s.state], count: total };
	}
	return {
		...(s.state !== 'unknown' ? { label: s.state === 'not_said' && s.stage ? STAGE_NOT_SAID : STANDS_LABELS[s.state] } : {}),
		count: isNow ? part(isNow, 'now') : n('met', 'partly', 'not_met', 'partly_checked', 'not_checked', 'correcting') ? part(n('met'), 'met') : n('tried') ? part(n('tried'), 'tried') : n('worked_on') ? part(n('worked_on'), 'worked on') : total
	};
}

/** What the graph has a box for: the stages, when one AI does the work as one task. Empty: the tasks. */
export const stagesInGraph = (job: IJob, live = !job.end): readonly IStageNow[] => oneStep(job) ? stagesOf(job, live).filter(s => s.stage) : [];

// ----- what belongs to a requirement -----

const addTo = <T>(map: Map<string, T[]>, key: string, value: T) => {
	const had = map.get(key);
	if (had) {
		had.push(value);
	} else {
		map.set(key, [value]);
	}
};

/**
 * The cases of each requirement, by its id. A case has the words of a line of `doneWhen`; when two requirements have the same
 * line, its `covers` says whose it is, and also for one whose words are in no line (something else that was found). One that
 * belongs to none, or to all, is in none.
 */
export function casesFor(job: IJob): ReadonlyMap<string, readonly IJobCase[]> {
	const all = new Map<string, IJobCase[]>();
	const wanted = job.requirements.filter(r => r.state !== 'dropped');
	const byLine = new Map<string, IJobRequirement[]>();
	wanted.forEach(r => new Set(r.doneWhen).forEach(line => addTo(byLine, line, r)));
	const step = oneStep(job);
	for (const c of step ? countedCases(step) : []) {
		const line = byLine.get(c.what) ?? [];
		const covers = oneLine(c.covers).replace(/\.\.\.$/, '');
		const same = line.length ? line : wanted.filter(r => covers && oneLine(r.quote ?? r.title).startsWith(covers));
		const own = line.length > 1 ? line.filter(r => oneLine(r.quote ?? r.title).startsWith(covers)) : same;
		const mine = own.length ? own : same;
		if (mine.length < wanted.length || wanted.length === 1) {
			mine.forEach(r => addTo(all, r.id, c));
		}
	}
	return all;
}

export interface ITryOf {
	readonly a: IJobAttempt;
	readonly t: IJobTry;
	/** It has no end, and the look goes on. */
	readonly runs: boolean;
}

/** The commands of the look in an attempt. One without an end in a look that is over was cut off. */
export const triesOf = (job: IJob, a: IJobAttempt, live: boolean): readonly ITryOf[] => {
	const isLook = !!lookNow(job, live) && a === currentAttempt(oneStep(job));
	return (a.tries ?? []).map(t => ({ a, t, runs: isLook && t.ms === undefined }));
};

/** The commands that were tried for each case, by its id. One that is for no case is in none. */
export function triesFor(job: IJob, live: boolean): ReadonlyMap<string, readonly ITryOf[]> {
	const all = new Map<string, ITryOf[]>();
	oneStep(job)?.attempts.forEach(a => triesOf(job, a, live).forEach(x => x.t.cases.forEach(id => addTo(all, id, x))));
	return all;
}

/** The newest attempt in which a case was tried: a check after the corrections begins without results. */
export const triedIn = (step: IJobStep, id: string): IJobAttempt | undefined => step.attempts.findLast(a => outcomeOf(a, id));

// ----- how the checks came out in the end (UI-255) -----

/** failed: it was tried and is wrong. not_checked: nobody found anything wrong, but it could not be tried. These two are never mixed. */
export type PointState = 'failed' | 'not_checked' | 'passed';
export type IPointCounts = Readonly<Record<PointState, number>>;

const NO_POINTS: IPointCounts = { failed: 0, not_checked: 0, passed: 0 };
/** The worst first: so they stand in every list. */
export const POINT_ORDER: readonly PointState[] = ['failed', 'not_checked', 'passed'];
const POINT_WORDS: Readonly<Record<PointState, string>> = { failed: 'failed', not_checked: 'not checked', passed: 'passed' };

export const pointOf = (got: CaseResult | undefined): PointState => got === 'fail' ? 'failed' : got === 'pass' ? 'passed' : 'not_checked';

/** What stands at the end: the last time it was tried. What failed before and was put right is no failure. */
export const lastPoint = (step: IJobStep, id: string): PointState => pointOf(outcomeOf(triedIn(step, id), id)?.got);

export const countPoints = (all: readonly PointState[]): IPointCounts => all.reduce((n, x) => ({ ...n, [x]: n[x] + 1 }), NO_POINTS);
const addedUp = (all: readonly IPointCounts[]): IPointCounts => all.reduce((n, x) => ({ failed: n.failed + x.failed, not_checked: n.not_checked + x.not_checked, passed: n.passed + x.passed }), NO_POINTS);

export const worstOf = (n: IPointCounts): PointState | undefined => POINT_ORDER.find(x => n[x]);

/** "1 failed", "48 not checked", "15 passed" */
export const pointParts = (n: IPointCounts): readonly { readonly state: PointState; readonly words: string }[] =>
	POINT_ORDER.filter(x => n[x]).map(state => ({ state, words: `${n[state]} ${POINT_WORDS[state]}` }));

/** Something of the work of one AI was checked at least once. */
const hasResults = (job: IJob) => !!oneStep(job)?.attempts.some(a => a.check.length > 0);

/** Something that failed, was not checked or passed: the id of a check, or of the task or the requirement when no check says it. */
export interface IPointAtEnd { readonly id: string; readonly state: PointState }

/** Everything that came out in the end, the worst first. */
export function pointsAtEnd(job: IJob): readonly IPointAtEnd[] {
	const step = oneStep(job);
	const all: IPointAtEnd[] = [];
	if (step) {
		if (hasResults(job)) {
			all.push(...countedCases(step).map(c => ({ id: c.id, state: lastPoint(step, c.id) })));
		}
	} else {
		for (const t of leafTasks(job)) {
			const mine = planSteps(t).filter(s => s.attempts.some(a => a.check.length)).flatMap(s => stepPoints(s));
			all.push(...mine, ...(t.state === 'failed' && !mine.some(p => p.state === 'failed') ? [{ id: t.id, state: 'failed' as const }] : []));
		}
	}
	// (a requirement that is not met though each of its checks passed)
	const isKnown = (r: IJobRequirement) => step ? worstOf(pointsFor(job, r)) !== undefined : all.some(p => p.state === 'failed');
	all.push(...job.requirements.filter(r => (r.state === 'partly' || r.state === 'not_met') && !isKnown(r)).map(r => ({ id: r.id, state: 'failed' as const })));
	return POINT_ORDER.flatMap(state => all.filter(p => p.state === state));
}

/** The tests of a step of a task among several. What the program took as it is counts as passed. */
function stepPoints(s: IJobStep): IPointAtEnd[] {
	const last = s.attempts.findLast(a => a.check.length > 0);
	const failed = failedAtLast(s);
	return countedCases(s).map(c => {
		const r = outcomeOf(last, c.id);
		const state = pointOf(r?.got);
		const isTaken = s.state === 'accepted' || c.how === 'auto' && !r || isNoFault(s, last, c.id);
		return { id: c.id, state: isTaken ? 'passed' : state === 'failed' && s.state === 'unproven' && !failed.includes(c) ? 'not_checked' : state };
	});
}

/** The checks of the work of one AI, as they stand at the end. Undefined: it is other work, or nothing was checked. */
export function pointsOfJob(job: IJob): IPointCounts | undefined {
	return hasResults(job) ? countPoints(pointsAtEnd(job).map(p => p.state)) : undefined;
}

/** An ended job does not change (Continue begins it again). */
const casesOfEnded = new WeakMap<IJob, { readonly end: unknown; readonly cases: ReturnType<typeof casesFor> }>();

function casesAtEnd(job: IJob): ReturnType<typeof casesFor> {
	if (!job.end) {
		return casesFor(job);
	}
	let known = casesOfEnded.get(job);
	if (known?.end !== job.end) {
		casesOfEnded.set(job, known = { end: job.end, cases: casesFor(job) });
	}
	return known.cases;
}

export function pointsFor(job: IJob, r: IJobRequirement): IPointCounts {
	const step = oneStep(job);
	return step && r.state !== 'dropped' ? countPoints((casesAtEnd(job).get(r.id) ?? []).map(c => lastPoint(step, c.id))) : NO_POINTS;
}

/** How a requirement stands when the work is over: by its checks. One without checks: by what was said of it. */
function verdictOf(job: IJob, r: IJobRequirement): Stands | undefined {
	if (!hasResults(job)) {
		return undefined;
	}
	const worst = worstOf(pointsFor(job, r));
	return worst === 'passed' ? 'met' : worst ?? (r.state === 'partly' || r.state === 'not_met' ? 'failed' : r.state === 'met' ? 'met' : 'not_checked');
}
