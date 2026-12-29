/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { countedCases, currentAttempt, IJob, IJobAttempt, IJobCase, IJobRequirement, IJobStage, IJobStep, IJobTask, IJobTry, leafTasks, outcomeOf } from './jobModel.js';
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
 * unknown: nobody said anything about it. Before the check: `not_begun`: the AI named others, not this one; `working`: it
 * works on it; `worked_on`: it did before. In the check: `checking`, and `tried`: that is over, and the result is not told yet.
 */
export type Stands = 'unknown' | 'not_begun' | 'working' | 'worked_on' | 'checking' | 'tried' | 'correcting' | 'met' | 'partly' | 'not_met' | 'partly_checked' | 'not_checked' | 'dropped';

export const STANDS_LABELS: Readonly<Record<Stands, string>> = {
	unknown: 'Not checked yet', not_begun: 'Not begun', working: 'Working on it', worked_on: 'Worked on, not checked yet', checking: 'Checking', tried: 'Tried, no result yet',
	correcting: 'Being corrected', met: 'Met', partly: 'Partly met', not_met: 'Not met', partly_checked: 'Partly checked', not_checked: 'Not checked', dropped: 'No longer wanted'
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
	return working.includes(r.id) ? live ? 'working' : 'worked_on' : worked.includes(r.id) ? 'worked_on' : working.length + worked.length && mayBeAhead(job) ? 'not_begun' : 'unknown';
}

const ORDER: readonly (readonly [Stands, string])[] = [
	['met', 'met'], ['partly', 'partly met'], ['not_met', 'not met'], ['correcting', 'being corrected'], ['checking', 'being checked'], ['tried', 'tried'],
	['working', 'being worked on'], ['worked_on', 'worked on'], ['partly_checked', 'partly checked'], ['not_checked', 'not checked'], ['not_begun', 'not begun'], ['unknown', 'not checked yet']
];

/** What it does now, or did in between, is for all of the requirements: it names some with each call, and none then (`req_now`). */
const isForAll = (a: IJobAttempt | undefined, last?: true) => {
	const from = a?.actions.findIndex(x => x.serves) ?? -1;
	return from >= 0 && (last ? !a!.actions.at(-1)!.serves : a!.actions.slice(from).some(x => !x.serves));
};

/** What nobody named has not begun: only as long as the work goes on, and nothing was done for all of them. */
function mayBeAhead(job: IJob): boolean {
	const step = oneStep(job);
	return !currentAttempt(step)?.report && !step?.attempts.some(a => isForAll(a));
}

/** All of them are worked on at once now, by the word of the AI. */
export const worksOnAll = (job: IJob) => !job.end && !job.reqsNow.working.length && isForAll(currentAttempt(oneStep(job)), true);

/** The stage the AI works on now. It named it with a requirement: what is for all requirements is for no stage. */
export const stageAt = (job: IJob) => job.end || worksOnAll(job) ? undefined : job.stageNow;

/** How many requirements stand how: "2 not met". */
export function standsCounts(job: IJob, live: boolean, of: readonly IJobRequirement[] = job.requirements): readonly { readonly stands: Stands; readonly words: string }[] {
	const all = of.map(r => requirementStands(job, r, live));
	return ORDER.map(([stands, words]) => ({ stands, words, n: all.filter(x => x === stands).length })).filter(x => x.n).map(({ stands, words, n }) => ({ stands, words: `${n} ${words}` }));
}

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
}

/** Not "The whole work": with a state behind it that would be read as the state of the job. */
const FOR_ALL_STAGES = 'For all stages';

/** The stages in their order, and behind them what belongs to none. Empty: the job has no stages. `live`: the job goes on now. */
export function stagesOf(job: IJob, live = !job.end): readonly IStageNow[] {
	const isKnown = (id: string | undefined) => job.stages.some(s => s.id === id);
	const now = (id: string, stage: IJobStage | undefined, requirements: readonly IJobRequirement[]): IStageNow => {
		const each = requirements.map(r => requirementStands(job, r, live)).filter(s => s !== 'dropped');
		return { id, stage, requirements, each, state: stageStands(job, each, stage, live) };
	};
	const rest = job.requirements.filter(r => !isKnown(r.stage));
	return !job.stages.length ? [] : [
		...job.stages.map((stage, i) => now(`Stage ${i + 1}`, stage, job.requirements.filter(r => r.stage === stage.id))),
		...(rest.length ? [now(FOR_ALL_STAGES, undefined, rest)] : [])
	];
}

function stageStands(job: IJob, each: readonly Stands[], stage: IJobStage | undefined, live: boolean): Stands {
	const has = (...states: readonly Stands[]) => each.some(s => states.includes(s));
	const all = (...states: readonly Stands[]) => each.length > 0 && each.every(s => states.includes(s));
	const isNamed = !!stage && stageAt(job) === stage.id && live;
	return has('correcting') ? 'correcting'
		: has('checking') || has('tried') && !all('tried', 'met') ? 'checking'
			: has('working') ? 'working'
				: has('partly', 'not_met') ? all('not_met') ? 'not_met' : 'partly'
					: all('met') ? 'met'
						: has('tried') ? 'tried' : isNamed ? 'working'
							: has('partly_checked') || has('not_checked') && has('met') ? 'partly_checked' : has('not_checked') ? 'not_checked'
								: has('worked_on') || !!stage && job.stagesBegun.includes(stage.id) ? 'worked_on'
									// (what nobody named belongs to all the work: nothing is said of it)
									: has('not_begun') || !!stage && job.stagesBegun.length && mayBeAhead(job) ? 'not_begun' : 'unknown';
}

/** `label`: not there while nobody can say how it stands. `count`: how many of its requirements that is true of; when it is all of them, only how many there are. */
export function stageWords(s: IStageNow): { readonly label?: string; readonly count: string } {
	const n = (...states: readonly Stands[]) => s.each.filter(x => states.includes(x)).length;
	const all = s.each.length;
	const total = `${all} requirement${all === 1 ? '' : 's'}`;
	const part = (count: number, words: string) => count === all ? total : `${count} of ${all} ${words}`;
	const isNow = s.state === 'working' || s.state === 'checking' ? n(s.state) : 0;
	return {
		...(s.state !== 'unknown' ? { label: STANDS_LABELS[s.state] } : {}),
		count: isNow ? part(isNow, 'now') : n('met', 'partly', 'not_met', 'partly_checked', 'not_checked', 'correcting') ? part(n('met'), 'met') : n('tried') ? part(n('tried'), 'tried') : n('worked_on') ? part(n('worked_on'), 'worked on') : total
	};
}

/** What the graph has a box for: the stages, when one AI does the work as one task. Empty: the tasks. */
export const stagesInGraph = (job: IJob, live = !job.end): readonly IStageNow[] => oneStep(job) ? stagesOf(job, live).filter(s => s.stage) : [];

/** The stages as the layout reads tasks: which one builds on which. */
export function stagesAsTasks(job: IJob): readonly Pick<IJobTask, 'id' | 'needs'>[] {
	const stages = stagesInGraph(job);
	return stages.map(({ id, stage }) => ({
		id, needs: stage!.needs.flatMap(n => {
			const on = stages.find(s => s.stage!.id === n)?.id;
			return on === undefined || on === id ? [] : [{ on, kind: 'data' as const, state: 'open' as const }];
		})
	}));
}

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
 * line, its `covers` says whose it is. One that belongs to none, or to all, is in none.
 */
export function casesFor(job: IJob): ReadonlyMap<string, readonly IJobCase[]> {
	const all = new Map<string, IJobCase[]>();
	const wanted = job.requirements.filter(r => r.state !== 'dropped');
	const byLine = new Map<string, IJobRequirement[]>();
	wanted.forEach(r => new Set(r.doneWhen).forEach(line => addTo(byLine, line, r)));
	const step = oneStep(job);
	for (const c of step ? countedCases(step) : []) {
		const same = byLine.get(c.what) ?? [];
		const covers = oneLine(c.covers).replace(/\.\.\.$/, '');
		const own = same.length > 1 ? same.filter(r => oneLine(r.quote ?? r.title).startsWith(covers)) : same;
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
