/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { askedFor, askedOf, isNotChecked } from './askedFor.js';
import { listOf } from './atWork.js';
import type { IEndBoxNow } from './finalCheck.js';
import { currentAttempt, IJob, IJobRequirement, leafTasks } from './jobModel.js';
import { casesFor, isCorrecting, oneStep, pointsOfJob, standsLine, worstOf } from './jobStages.js';
import { isDoneConditionally, jobStateWords } from './jobText.js';

/*
 * UI-259: every stage a run of one AI can go through, in the order oneAi.ts has them. The graph shows all of them from the
 * first moment, so nothing comes that was not there before: what is not needed is passed over at once, and what a stopped run
 * did not get to says so. Only the parts of the work are named later, by the AI; they stand inside of "Work", whose place is
 * there already. A stage oneAi.ts gets belongs in here too: oneAiStages259.test.ts plays its runs and compares.
 */

export const ONE_AI_STAGES = { list: 'Read the task', work: 'Work', look: 'Check', corrections: 'Corrections', again: 'Check again', result: 'Result' } as const;
export type OneAiStage = keyof typeof ONE_AI_STAGES;
const ORDER = Object.keys(ONE_AI_STAGES) as readonly OneAiStage[];

/** A job one AI does, also before its only task is there. */
export const isOneAi = (job: IJob) => !!job.oneAi && leafTasks(job).length <= 1;

/** The stage the run is at, or was at when it ended. The list is written while the work goes on: that is `work`. */
export function oneAiStageAt(job: IJob): OneAiStage {
	const a = currentAttempt(oneStep(job));
	// (Continue: what the run before came to says nothing of this one)
	if (!a || a.at < job.begun) {
		return 'list';
	}
	// (a record of before may not say that the check was over; and what goes back to the AI is said a moment before the corrections begin)
	if (job.end && !a.judgment && (job.end.state === 'done' || job.end.state === 'not_done' && a.check.length)) {
		return 'result';
	}
	return a.judgment && a.judgment.decision !== 'retry' ? 'result' : isCorrecting(job) ? a.checkBegan ? 'again' : 'corrections' : a.checkBegan ? 'look' : 'work';
}

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** What each one is for, as long as it is still to come. */
const TO_COME: Readonly<Record<OneAiStage, readonly [string, string]>> = {
	list: ['', 'The AI writes down what you asked for, as a list of requirements.'],
	work: ['', 'The AI does the work. When the task has parts, they appear in here.'],
	look: ['Tries the finished work', 'When the work is done, the Verifier tries whether it does everything you asked for.'],
	corrections: ['If something is wrong', 'When the check finds something wrong, the AI corrects it. That happens once at most.'],
	again: ['After corrections', 'What showed each case runs once more on the corrected work. Nothing is corrected after that.'],
	result: ['The last step', 'You get the result. Nothing comes after it.']
};

/** `live`: the job goes on now. */
export function oneAiStageNow(job: IJob, stage: OneAiStage, live: boolean): IEndBoxNow {
	const goesOn = live && !job.end;
	const at = oneAiStageAt(job);
	const [mine, now] = [ORDER.indexOf(stage), ORDER.indexOf(at)];
	if (stage === 'list' && (now > 0 || job.requirements.length)) {
		return listNow(job, now, goesOn);
	}
	if (mine > now) {
		const passed = at === 'result' ? undefined : TO_COME[stage];
		return passed && goesOn ? { state: 'waiting', label: 'To come', second: passed[0], detail: passed[1] }
			: { state: 'not_run', label: 'Not reached', second: 'The run ended before it', detail: 'The run ended before it got here.' };
	}
	if (mine === now && !goesOn && stage !== 'result') {
		return endedIn(job, stage);
	}
	switch (stage) {
		case 'list': return { state: 'checking', label: 'Getting ready', second: 'Reads your request', detail: 'The AI reads your request first.' };
		case 'work': return workNow(job, mine === now);
		case 'look': return lookNow(job, mine === now);
		case 'corrections': case 'again': return isCorrecting(job) ? stage === 'again' ? againNow(job, mine === now) : correctionsNow(job, mine === now) : notNeeded(job, stage);
		case 'result': return resultNow(job, goesOn);
	}
}

/** What a stage came to when the run ended in it. */
const SO_FAR: Readonly<Record<Exclude<OneAiStage, 'result'>, (job: IJob) => string>> = {
	list: () => 'The work had not begun',
	work: () => 'Nothing was checked',
	look: job => triedOf(job, askedOf(job)),
	corrections: job => listOf(job.toCorrect),
	again: job => {
		const mine = askedOf(job).filter(r => job.toCorrect.includes(r.id));
		return triedOf(job, mine.length ? mine : job.requirements.filter(r => job.toCorrect.includes(r.id)));
	}
};

/** Of a check that was cut off: its commands say what it got to. */
function triedOf(job: IJob, wanted: readonly IJobRequirement[]): string {
	const tried = new Set(currentAttempt(oneStep(job))?.tries?.filter(t => t.ms !== undefined).flatMap(t => t.cases));
	const cases = casesFor(job);
	return `${wanted.filter(r => cases.get(r.id)?.some(c => tried.has(c.id))).length} of ${wanted.length} tried`;
}

/** The run ended in this stage, and not because the stage was over. */
function endedIn(job: IJob, stage: Exclude<OneAiStage, 'result'>): IEndBoxNow {
	const { end } = job;
	const second = SO_FAR[stage](job);
	const what = `${stage === 'work' ? 'The work' : `"${ONE_AI_STAGES[stage]}"`} was not finished.`;
	return !end ? { state: 'stopped', label: 'Interrupted', second, detail: `The run is not going on now. ${what}` }
		: end.state === 'stopped' ? { state: 'stopped', label: 'Stopped here', second, detail: `The run was stopped here. ${what}` }
			: { state: 'broke', label: 'Failed here', second, detail: `The run ended here. ${what}${end.why ? ` ${end.why}` : ''}` };
}

function listNow(job: IJob, now: number, goesOn: boolean): IEndBoxNow {
	const { length } = askedOf(job);
	return length ? { state: 'passed', label: 'Done', second: count(length, 'requirement'), detail: `What you asked for is written down as ${count(length, 'requirement')}.` }
		: goesOn && now < ORDER.indexOf('look') ? { state: 'checking', label: 'Writing the list', second: 'The work has begun too', detail: 'The AI writes down what you asked for, as a list of requirements. The work begins at the same time.' }
			: goesOn ? { state: 'checking', label: 'Writing the list', second: 'Together with the check', detail: 'There was no list yet, so the check writes it.' }
				: { state: 'stopped', label: 'Not finished', second: 'No list was written', detail: 'The run ended before the list of requirements was written.' };
}

function workNow(job: IJob, isNow: boolean): IEndBoxNow {
	const line = job.requirements.length ? `${standsLine(job, true)}.` : '';
	return isNow ? { state: 'checking', label: 'Working', ...(job.requirements.length ? {} : { second: 'Its parts appear in here' }), detail: line || 'The AI does the work. When the task has parts, they appear in here.' }
		: { state: 'passed', label: 'Done', second: 'The check says how good it is', detail: 'The AI said that it is finished. Whether everything is right, the check says.' };
}

/**
 * The verdict on these requirements of the user; `good`: what is said when all of them are met. What the program looked at
 * besides is not in the numbers: when it is not as it should be, words say so.
 */
function verdictOn(job: IJob, wanted: readonly IJobRequirement[], good: string): IEndBoxNow {
	const came = askedFor(job), { other } = came;
	const unmet = wanted.filter(r => came.wrong.includes(r));
	const open = wanted.filter(r => came.unseen.includes(r) || came.partly.includes(r));
	const all = count(wanted.length, 'requirement');
	const notTried = [open.length ? `${open.length} of ${all} could not be checked: ${listOf(open.map(r => r.id))}.` : '', other ? `${OTHER[other].box}.` : ''].filter(x => x).join(' ');
	const allMet = wanted.length === 1 ? '1 requirement met' : wanted.length ? `All ${wanted.length} requirements met` : 'Not one you asked for';
	if (other && !unmet.length && (other === 'wrong' || !open.length)) {
		return { state: other === 'wrong' ? 'problems' : 'unsure', label: OTHER[other].box, second: open.length ? `${open.length} not checked` : allMet, detail: `${notTried} ${open.length || !wanted.length ? '' : `${allMet}.`}`.trim() };
	}
	return unmet.length ? { state: 'problems', label: `${unmet.length} failed`, second: other === 'wrong' ? 'And something else' : open.length ? `${open.length} not checked` : `of ${all}`, detail: [`${unmet.length} of ${all} failed: ${listOf(unmet.map(r => r.id))}.`, notTried].filter(x => x).join(' '), unmet }
		: open.length ? { state: 'unsure', label: `${open.length} not checked`, second: `of ${all}`, detail: notTried }
			: { state: 'passed', label: good, second: wanted.length ? all : 'Nothing else is wrong now', detail: 'It found nothing that is missing or broken.' };
}

/** UI-246: the look at the work of one AI. */
function lookNow(job: IJob, isNow: boolean): IEndBoxNow {
	const wanted = askedOf(job);
	if (isNow) {
		const { checking, checked } = job.reqsNow;
		return { state: 'checking', label: checking.length ? `Checking ${listOf(checking)}` : 'Checking', second: checking.length + checked.length ? `${wanted.filter(r => checked.includes(r.id)).length} of ${wanted.length} tried` : count(wanted.length, 'requirement'), detail: 'The Verifier tries whether the finished work does everything you asked for.' };
	}
	if (isCorrecting(job)) {
		const mine = wanted.filter(r => job.toCorrect.includes(r.id)).length;
		const words = !mine ? { label: OTHER.wrong.box, second: 'Goes back to be corrected' }
			: { label: `Found ${mine} to correct`, second: mine < job.toCorrect.length ? OTHER.wrong.box : `of ${count(wanted.length, 'requirement')}` };
		return { state: 'repaired', ...words, detail: `It found something wrong with ${listOf(job.toCorrect)}. The AI got that back to correct it.` };
	}
	return isUnchecked(job) ? { state: 'not_run', label: 'Not checked', second: 'The check did not run', detail: currentAttempt(oneStep(job))!.judgment?.why ?? 'The work was not checked.' } : verdictOn(job, wanted, 'Passed');
}

/** The run came to its result, and nobody looked at the work. */
function isUnchecked(job: IJob): boolean {
	const { judgment, check } = currentAttempt(oneStep(job))!;
	return judgment ? judgment.by === 'program' : !check.length;
}

/** The check is over, and nothing went back to the AI. */
const notNeeded = (job: IJob, stage: 'corrections' | 'again'): IEndBoxNow => isUnchecked(job)
	? { state: 'not_run', label: 'Not run', second: 'Nothing was checked', detail: 'The work was not checked, so nobody knows whether something had to be corrected.' }
	: stage === 'corrections' ? { state: 'passed_over', label: 'Not needed', second: 'Nothing wrong was found', detail: 'Not needed: the check found nothing wrong.' }
		: { state: 'passed_over', label: 'Not needed', second: 'Nothing was corrected', detail: 'Not needed: nothing was corrected, so there is nothing to check again.' };

function correctionsNow(job: IJob, isNow: boolean): IEndBoxNow {
	const names = listOf(job.toCorrect);
	return isNow ? { state: 'checking', label: 'Correcting', second: names, detail: `The AI corrects what the check found wrong with ${names}. This happens once at most.` }
		: { state: 'passed', label: 'Done', second: names, detail: `The AI corrected what the check found wrong with ${names}. Whether it is right now, "${ONE_AI_STAGES.again}" says.` };
}

function againNow(job: IJob, isNow: boolean): IEndBoxNow {
	const names = listOf(job.toCorrect);
	return isNow ? { state: 'checking', label: 'Checking again', second: names, detail: `What showed each case runs once more, for ${names} and for what was right before.` }
		// (with what was right before and is broken now)
		: verdictOn(job, askedOf(job).filter(r => job.toCorrect.includes(r.id) || askedFor(job).wrong.includes(r)), 'All put right');
}

/** What the program looked at besides, when it is not as it should be: as a line of a box, and behind the numbers. */
const OTHER = { wrong: { box: 'Something else is wrong', after: 'something else is wrong' }, open: { box: 'Not all else was checked', after: 'not all else was checked' } } as const;

function resultParts(job: IJob) {
	const { all, wrong, unseen, partly, other } = askedFor(job);
	const open = unseen.length + partly.length;
	return { all: all.length, met: all.length - wrong.length - open, failed: wrong.length, open, other };
}

/** What the run came to, whole: "21 of 23 met, 2 not checked", "23 of 23 met, but something else is wrong". */
export function resultWords(job: IJob): string {
	const { all, met, failed, open, other } = resultParts(job);
	return `${[`${met} of ${all} met`, ...(failed ? [`${failed} failed`] : []), ...(open ? [`${open} not checked`] : [])].join(', ')}${other ? `, ${met === all ? 'but' : 'and'} ${OTHER[other].after}` : ''}`;
}

/** The same for the one line of the box: the worst first, and never without what is wrong besides. What finds no room is in the detail. */
function shortResult(job: IJob): string {
	const { all, met, failed, open, other } = resultParts(job);
	return !all ? 'The run is over'
		: other && met === all ? OTHER[other].box
			: other === 'wrong' ? failed ? `${failed} failed, more is wrong` : OTHER.wrong.box
				: other === 'open' && failed && !open ? `${failed} failed, some untried`
					// (two numbers of two digits: the box is not wider)
					: failed && open ? `${failed} failed, ${open} ${failed > 9 && open > 9 ? 'untried' : 'not checked'}`
						: failed ? `${met} met, ${failed} failed`
							: open ? `${met} met, ${open} not checked` : `${met} of ${all} met`;
}

function resultNow(job: IJob, goesOn: boolean): IEndBoxNow {
	const { end } = job;
	if (!end) {
		return goesOn ? { state: 'checking', label: 'Finishing', second: 'The last step', detail: 'You get the result now. Nothing comes after it.' } : { state: 'stopped', label: 'Interrupted', detail: 'The run is not going on now, and it had not ended yet.' };
	}
	const { label, why } = jobStateWords(job);
	const points = pointsOfJob(job);
	const state = end.state === 'error' ? 'broke' : end.state === 'stopped' ? 'stopped' : end.state === 'done' ? isDoneConditionally(job) && isNotChecked(job) ? 'unsure' : 'passed' : points && worstOf(points) === 'not_checked' ? 'unsure' : 'problems';
	return { state, label, second: shortResult(job), detail: [why, askedOf(job).length ? `${resultWords(job)}.` : '', 'The run is over. Nothing comes after this.'].filter(x => x).join(' ') };
}
