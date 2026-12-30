/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { IAskedCounts, isMostlyUnchecked } from '../deliveryState.js';
import { countedCases, FINISHED_STEPS, IJob, IJobCase, IJobRequirement, IJobStep, leafTasks, outcomeOf, planSteps } from './jobModel.js';
import { oneLine } from './textParts.js';

/*
 * UI-257: how many of the things the user asked for could not be checked, counted here only. The state of a run ("Done
 * conditionally" or "Not checked") counts those nothing is known of; the first sentence of the answer (failureText.ts)
 * names those too of which only some checks are missing.
 */

/** What every work is looked at for, although nobody asks for it. */
export const NOTHING_ELSE = 'Nothing else is wrong';
export const AS_EVER = 'Everything else is as before';
export const DATA_STAYS = 'The data of the user is still his';

export const isOwn = (r: IJobRequirement) => [NOTHING_ELSE, AS_EVER, DATA_STAYS].includes(r.quote ?? r.title);

export const isCaseOf = (c: IJobCase, r: IJobRequirement) => {
	const words = r.quote ?? r.title;
	// (older runs have only the beginning of a long point)
	return c.covers === oneLine(words) || c.covers === oneLine(words, 300);
};

/** What is wrong with a requirement no case says anything of: its own state does. */
export const isWrongItself = (r: IJobRequirement) => r.state === 'not_met' || r.state === 'partly';

export interface IAskedFor {
	/** Everything the user asked for. */
	readonly all: readonly IJobRequirement[];
	/** Something of it does not work. */
	readonly wrong: readonly IJobRequirement[];
	/** Nothing of it was checked: no check passed, and none failed. */
	readonly unseen: readonly IJobRequirement[];
	/** Some of its checks passed, and others gave no result. */
	readonly partly: readonly IJobRequirement[];
	/** UI-260: what the program looks at besides (isOwn). It is in none of the numbers; undefined: nothing to say of it. */
	readonly other: 'wrong' | 'open' | undefined;
}

/** What the user asked for: what the program adds is no part of it. Every total of requirements the user reads is of these. */
export const askedOf = (job: IJob) => job.requirements.filter(r => r.state !== 'dropped' && !isOwn(r));

export function askedFor(job: IJob): IAskedFor {
	const all = askedOf(job);
	const others = job.requirements.filter(r => r.state !== 'dropped' && isOwn(r)).map(r => cameOut(job, r));
	const came = new Map(all.map(r => [r, cameOut(job, r)]));
	return { all, wrong: all.filter(r => came.get(r) === 'wrong'), unseen: all.filter(r => came.get(r) === 'unseen'), partly: all.filter(r => came.get(r) === 'partly'), other: others.includes('wrong') ? 'wrong' : others.some(o => o !== 'right') ? 'open' : undefined };
}

/** Of each case the last time it was tried counts, and what was never tried is not checked. */
const lastOf = (step: IJobStep, id: string) => outcomeOf(step.attempts.findLast(a => outcomeOf(a, id)), id)?.got;

function cameOut(job: IJob, r: IJobRequirement): 'wrong' | 'unseen' | 'partly' | 'right' {
	const step = job.oneAi ? job.tasks[0]?.steps[0] : undefined;
	if (!step) {
		// (split into tasks: a check belongs to a task, and nothing says which of its requirements it is for. So one passed check is enough, as for "met" on the card)
		const steps = leafTasks(job).filter(t => t.state === 'completed' && t.serves.includes(r.id)).flatMap(t => planSteps(t)).filter(s => FINISHED_STEPS.includes(s.state));
		const isUnseen = r.state === 'open' ? r.now === 'not_checked' || !steps.length : steps.some(s => s.state === 'unproven') && !steps.some(s => countedCases(s).some(c => lastOf(s, c.id) === 'pass'));
		return isWrongItself(r) ? 'wrong' : isUnseen ? 'unseen' : 'right';
	}
	const got = countedCases(step).filter(c => isCaseOf(c, r)).map(c => lastOf(step, c.id));
	return got.length ? got.includes('fail') ? 'wrong' : got.every(g => g === 'pass') ? 'right' : got.includes('pass') ? 'partly' : 'unseen'
		: isWrongItself(r) ? 'wrong' : r.state === 'met' ? 'right' : 'unseen';
}

export function askedCounts(job: IJob): IAskedCounts {
	const { all, unseen } = askedFor(job);
	return { all: all.length, unseen: unseen.length };
}

/** An ended job does not change (Continue begins it again). */
const ended = new WeakMap<IJob, { readonly end: unknown; readonly is: boolean }>();

/** It is over, and more than half of what the user asked for could not be checked. */
export function isNotChecked(job: IJob): boolean {
	if (!job.end) {
		return false;
	}
	let known = ended.get(job);
	if (known?.end !== job.end) {
		ended.set(job, known = { end: job.end, is: isMostlyUnchecked(askedCounts(job)) });
	}
	return known!.is;
}
