/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { NOT_REVIEWED } from './answerText.js';
import { listOf, placeOfAll } from './atWork.js';
import { countedCases, currentAttempt, IJob, IJobLook, IJobRequirement, leafTasks, planSteps, taskOf, taskOfId } from './jobModel.js';
import { isCorrecting, lookNow, oneStep, requirementStands, Stands } from './jobStages.js';
import { caseOf, isNotNeeded, onlyTold } from './jobText.js';

/*
 * UI-242: the end of a job as the graph shows it (Acceptance does it), from the moment the plan is made: the tests of all
 * tasks run again, then the work is compared with the request. The two boxes are only shown: they are no tasks, and nothing
 * counts them. A run whose check added tasks has two more behind these tasks, for then all of it was done once more.
 * UI-246: the work of one AI is looked at once, and then what was wrong is corrected: the boxes `look` and `corrections`.
 */

const NAMES = { tests: 'Run tests again', check: 'Final check', look: 'Check', corrections: 'Corrections' } as const;

/** A box of the end: `n` counts the rounds, from 0. */
export interface IEndBox {
	readonly kind: keyof typeof NAMES;
	readonly n: number;
}

/** What the graph calls it. No task has such an id. */
export const endBoxId = ({ kind, n }: IEndBox) => n ? `${NAMES[kind]} ${n + 1}` : NAMES[kind];

/** The checks that added tasks, in their order. Behind them stands one more: the next one, or the last one. */
export const checksThatAdded = (job: IJob): IJobLook[] => job.looks.filter(l => l.added.length);

/** The look a round shows: the one that added its tasks, or for the last round the one after that. What was found before the user pressed Continue says nothing about this round. */
function lookOf(job: IJob, n: number): IJobLook | undefined {
	const adding = checksThatAdded(job);
	const last = job.looks.at(-1);
	return adding[n] ?? (last && !last.added.length && last.round === job.round ? last : undefined);
}

/** The tests Acceptance.runAgain() takes: those that can be run, when several tasks changed files. */
const mayRunAgain = (job: IJob) => {
	const changed = leafTasks(job).filter(t => t.state === 'completed' && t.output === 'change' && t.files.length);
	return { tasks: changed.length, tests: changed.some(t => planSteps(t).flatMap(countedCases).some(c => c.how === 'command' || c.how === 'file')) };
};

/** The boxes at the end of each round, in their order. */
export function endBoxes(job: IJob): readonly (readonly IEndBox[])[] {
	if (!job.tasks.length) {
		return [];
	}
	if (oneStep(job)) {
		return [[{ kind: 'look', n: 0 }, ...(isCorrecting(job) ? [{ kind: 'corrections', n: 0 } as const] : [])]];
	}
	return Array.from({ length: checksThatAdded(job).length + 1 }, (_, n) => {
		const look = lookOf(job, n);
		const { tasks, tests } = mayRunAgain(job);
		// (one task is not tested twice; in a record from before 2026-12-26 nobody can tell the tests from the check)
		const unknown = !!look?.over && !look.again && tasks > 1 && tests;
		return [...(leafTasks(job).length > 1 && !unknown ? [{ kind: 'tests', n } as const] : []), { kind: 'check', n }];
	});
}

/** The box with this name; undefined: it is none, or it is not there (yet). */
export const endBoxOf = (job: IJob, id: string | undefined): IEndBox | undefined => endBoxes(job).flat().find(b => endBoxId(b) === id);

/** unsure: nobody could look at all of it; repaired: something failed, and tasks were added for it; added: it is over and gave tasks (a run of before). */
export type EndBoxState = 'waiting' | 'checking' | 'added' | 'passed' | 'repaired' | 'problems' | 'unsure' | 'not_needed' | 'stopped' | 'not_run';

export interface IEndBoxNow {
	readonly state: EndBoxState;
	readonly label: string;
	readonly second?: string;
	readonly detail: string;
	/** What is not as it was asked for. */
	readonly unmet?: readonly IJobRequirement[];
	/** The tasks that were not finished. */
	readonly left?: readonly string[];
	/** The tests that ran, by task. */
	readonly tests?: readonly { readonly task: string; readonly lines: readonly string[] }[];
}

const DOES = 'the finished work is compared with your request.';
const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** The tests go on now: nothing is compared with the request meanwhile. */
const testing = (look: IJobLook | undefined) => !!look?.again && !look.over && !look.compared;

/** `live`: the job goes on now. */
export const endBoxNow = (job: IJob, { kind, n }: IEndBox, live: boolean): IEndBoxNow => kind === 'tests' ? testsNow(job, n, live) : kind === 'look' ? oneLookNow(job, live) : kind === 'corrections' ? correctionsNow(job, live) : finalCheckNow(job, n, live);

/** The verdict on these requirements; `good`: what is said when all of them are met. */
function verdictOn(job: IJob, wanted: readonly IJobRequirement[], good: string): IEndBoxNow {
	const stands = (...of: readonly Stands[]) => wanted.filter(r => of.includes(requirementStands(job, r, false)));
	const [unmet, open] = [stands('failed', 'partly', 'not_met'), stands('not_checked', 'partly_checked', 'unknown')];
	const all = count(wanted.length, 'requirement');
	const notTried = open.length ? `${open.length} of ${all} could not be checked: ${listOf(open.map(r => r.id))}.` : '';
	return unmet.length ? { state: 'problems', label: `${unmet.length} failed`, ...(open.length ? { second: `${open.length} not checked` } : {}), detail: [`${unmet.length} of ${all} failed: ${listOf(unmet.map(r => r.id))}.`, notTried].filter(x => x).join(' '), unmet }
		: open.length ? { state: 'unsure', label: `${open.length} not checked`, second: `of ${all}`, detail: notTried }
			: { state: 'passed', label: good, second: all, detail: 'It found nothing that is missing or broken.' };
}

const stoppedEarly = (live: boolean, detail: string): IEndBoxNow => ({ state: 'stopped', label: live ? 'Not finished' : 'Interrupted', detail });

/** UI-246: the look at the work of one AI. */
function oneLookNow(job: IJob, live: boolean): IEndBoxNow {
	const wanted = job.requirements.filter(r => r.state !== 'dropped');
	const a = currentAttempt(oneStep(job));
	if (isCorrecting(job)) {
		const n = job.toCorrect.length;
		return { state: 'repaired', label: `${n} to correct`, second: `of ${count(wanted.length, 'requirement')}`, detail: `It found something wrong with ${listOf(job.toCorrect)}. The AI got that back to correct it.` };
	}
	if (lookNow(job, live)) {
		const { checking, checked } = job.reqsNow;
		return { state: 'checking', label: checking.length ? `Checking ${listOf(checking)}` : 'Checking', second: checking.length + checked.length ? `${checked.length} of ${wanted.length} tried` : count(wanted.length, 'requirement'), detail: 'The Verifier tries whether the finished work does everything you asked for.' };
	}
	// (Continue: what was found in the run before says nothing about this one)
	if (a?.judgment && a.at >= job.begun) {
		return a.judgment.by === 'program' ? { state: 'not_run', label: 'Not checked', detail: a.judgment.why } : verdictOn(job, wanted, 'Passed');
	}
	return a?.checking ? stoppedEarly(!!job.end, 'The run ended before the work was checked.')
		: job.end ? { state: 'not_run', label: 'Not run', second: 'The run ended before it', detail: 'The run ended before this check began.' }
			: { state: 'waiting', label: 'Not started', detail: 'It comes last: the Verifier tries whether the finished work does everything you asked for.' };
}

/** UI-246: what the look found wrong is put right, and tried again. */
function correctionsNow(job: IJob, live: boolean): IEndBoxNow {
	const a = currentAttempt(oneStep(job));
	const names = listOf(job.toCorrect);
	if (a?.judgment) {
		return verdictOn(job, job.requirements.filter(r => job.toCorrect.includes(r.id)), 'All put right');
	}
	return !live || job.end ? stoppedEarly(!!job.end, `The run ended before ${names} ${job.toCorrect.length === 1 ? 'was' : 'were'} corrected and tried again.`)
		: a?.checking ? { state: 'checking', label: 'Checking again', second: names, detail: `The Verifier tries ${names} once more.` }
			: { state: 'checking', label: 'Correcting', second: names, detail: `The AI corrects what the check found wrong with ${names}.` };
}

function testsNow(job: IJob, n: number, live: boolean): IEndBoxNow {
	const look = lookOf(job, n);
	const again = look?.again;
	const over = !!look?.over || !!look?.compared;
	if (!again) {
		if (!look || !over) {
			return job.phase !== 'ended' ? { state: 'waiting', label: 'Not started', detail: 'When the tasks before it are done, the tests of all tasks run once more: a later task may have broken what an earlier one made.' }
				: { state: 'not_run', label: 'Not run', second: 'The run ended before it', detail: 'The run ended before the tests ran once more.' };
		}
		return { state: 'not_needed', label: 'Not needed', detail: mayRunAgain(job).tasks > 1 ? 'No task has a test that can be run.' : 'Not more than one task changed files, so no later task can have broken anything.' };
	}
	const tests = testsByTask(job, look);
	if (again.said === undefined || !over) {
		const id = job.tasks.flatMap(t => t.steps).find(s => s.trying)?.trying?.id;
		const place = id === undefined ? undefined : placeOfAll(job, id);
		return over ? { state: 'stopped', label: 'Not finished', second: 'The run ended early', detail: `${count(again.ran.length, 'test')} of ${again.count} ran before the run ended.`, tests }
			: !live ? { state: 'stopped', label: 'Interrupted', detail: 'The run is not going on now, and not all tests ran.', tests }
				: { state: 'checking', label: place ? `Running test ${place.at} of ${place.all}` : 'Running', detail: `${count(again.count, 'test')} of all tasks run once more, because a later task may have broken what an earlier one made.`, tests };
	}
	const detail = again.said;
	if (again.failed) {
		const repairs = look.added.filter(id => taskOf(job, id)?.broke?.length);
		return { state: repairs.length ? 'repaired' : 'problems', label: `${again.failed} of ${again.count} failed`, ...(repairs.length ? { second: `Repair: ${repairs.join(', ')}` } : {}), detail: repairs.length ? `${detail} ${listOf(repairs)} ${repairs.length > 1 ? 'repair' : 'repairs'} it.` : detail, tests };
	}
	return again.none ? { state: 'unsure', label: `${again.none} of ${again.count} gave no result`, detail, tests }
		: { state: 'passed', label: 'All passed', second: count(again.count, 'test'), detail, tests };
}

/** What each test tried; how it ended, where the record says it (only what failed is kept, with the task that repairs it). */
function testsByTask(job: IJob, look: IJobLook): NonNullable<IEndBoxNow['tests']> {
	const { ran, said, failed, none } = look.again!;
	const nameOf = (id: string) => caseOf(job, id)?.command ?? id;
	const broke = new Set(look.added.flatMap(id => taskOf(job, id)?.broke ?? []).map(nameOf));
	const known = said !== undefined && !none && broke.size === failed;
	return [...new Set(ran.map(taskOfId))].map(task => ({
		task, lines: ran.filter(id => taskOfId(id) === task).map(id => {
			const how = broke.has(nameOf(id)) ? 'Failed: ' : known ? 'Passed: ' : '';
			return `${how}${caseOf(job, id)?.what ?? id}`;
		})
	}));
}

function finalCheckNow(job: IJob, n: number, live: boolean): IEndBoxNow {
	const adding = checksThatAdded(job);
	if (n < adding.length) {
		const { added } = adding[n];
		return { state: 'added', label: `Added ${count(added.length, 'task')}`, second: added.join(', '), detail: `Something was still to be done, so it added ${listOf(added)}. Behind them stands ${endBoxId({ kind: 'check', n: n + 1 })}.` };
	}
	const look = lookOf(job, n);
	if (job.phase === 'planning' || job.phase === 'working' || testing(look)) {
		return { state: 'waiting', label: 'Not started', detail: `It comes last: ${DOES}` };
	}
	if (job.phase === 'accepting') {
		return live ? { state: 'checking', label: 'Checking', detail: `${DOES.charAt(0).toUpperCase()}${DOES.slice(1)}` }
			: { state: 'stopped', label: 'Interrupted', detail: 'The run is not going on now, and this check was not finished.' };
	}
	if (job.end?.state === 'stopped' || job.end?.state === 'error') {
		return look && (look.compared || !look.again) ? { state: 'stopped', label: 'Not finished', second: 'The run ended early', detail: 'The run ended before everything was checked and answered.' }
			: { state: 'not_run', label: 'Not run', second: 'The run ended before it', detail: 'The run ended before this check began.' };
	}
	const leaves = leafTasks(job);
	const left = leaves.filter(t => t.state !== 'completed' && !isNotNeeded(t)).map(t => t.id);
	if (!look) {
		return !left.length && leaves.length === 1 && planSteps(leaves[0]).length <= 1
			? { state: 'not_needed', label: 'Not needed', second: 'One task, checked already', detail: 'There was only one task with one step. Its own check was enough.' }
			: { state: 'not_run', label: 'Not run', ...(n ? { second: 'Nothing new was finished' } : {}), detail: n ? 'None of the added tasks was finished, so there was nothing new to check.' : 'This check did not run.' };
	}
	const wanted = job.requirements.filter(r => r.state !== 'dropped');
	const unmet = wanted.filter(r => r.state !== 'met');
	const problems = unmet.length || left.length;
	if (!job.end && live && unmet.length && !left.length && onlyTold(job).length && unmet.every(r => onlyTold(job).includes(r))) {
		return { state: 'checking', label: 'Checking', detail: 'The work is checked. What only the answer can say is looked at when the answer is written.' };
	}
	if (problems || job.end?.state === 'not_done') {
		return {
			state: 'problems', label: problems ? count(problems, 'problem') : 'Not everything is done', unmet, left,
			detail: unmet.length ? `${unmet.length} of ${count(wanted.length, 'requirement')} ${unmet.length === 1 ? 'is' : 'are'} not met:` : left.length ? `Not finished: ${listOf(left)}.` : 'The run ended with something open.'
		};
	}
	return wanted.some(r => r.why === NOT_REVIEWED)
		? { state: 'unsure', label: 'Not fully checked', detail: 'The finished work could not be compared with your whole request.' }
		: { state: 'passed', label: 'Passed', detail: 'It found nothing that is missing or broken.' };
}
