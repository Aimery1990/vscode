/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $ } from '../../../../../base/browser/dom.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { CaseResult, Decision, IJob, IJobAction, IJobRequirement, IJobStep, IJobTask, JobRole, ProgressClass, RequirementState, StepState, TaskState } from '../../common/orchestration/jobModel.js';
import { EndBoxState, IEndBox } from '../../common/orchestration/finalCheck.js';
import { PointState, Stands } from '../../common/orchestration/jobStages.js';
import { IWorkStep } from '../../common/orchestration/oneAiSteps.js';
import { failedAtLast, taskNow } from '../../common/orchestration/jobText.js';
import './media/jobIcons.css';

/*
 * AI-07: the icon and the colour of every state of a job, one table for the tree, the list, the graph and the step
 * panels. The words are in common/orchestration/jobText.ts: a state is never shown by its icon or colour alone.
 */

/** What a colour says. An element with the class toneClass(tone) has the colour as `--job-tone` (media/jobIcons.css): for its text, border or background. */
export type JobTone = 'muted' | 'run' | 'accent' | 'ok' | 'warn' | 'user' | 'bad' | 'executor' | 'verifier' | 'judge';

export function toneClass(tone: JobTone): string {
	return `job-tone-${tone}`;
}

export interface IJobVisual {
	readonly icon: ThemeIcon;
	readonly tone: JobTone;
	readonly spin?: boolean;
}

const RUNS: IJobVisual = { icon: Codicon.loading, tone: 'run', spin: true };
/** It was at work when the job ended or was interrupted: nothing turns any more. */
const STOOD_STILL: IJobVisual = { icon: Codicon.circleLargeOutline, tone: 'muted' };
export const WAITS_FOR_USER: IJobVisual = { icon: Codicon.commentDiscussion, tone: 'user' };
/** UI-226: tried without success, and tried again later: not like a task that has not begun, nor like one that asks the user. */
const RETRY_LATER: IJobVisual = { icon: Codicon.debugRestart, tone: 'warn' };
const NEVER_TRIED: IJobVisual = { icon: Codicon.circleSlash, tone: 'muted' };
/** UI-229: done, but something could not be judged: green like Done, an open circle, nothing like Retry later. */
export const CONDITIONAL: IJobVisual = { icon: Codicon.pass, tone: 'ok' };

/** UI-255: at least one check was tried and is wrong: the same on every level, from the head down to the check. */
const FAILED: IJobVisual = { icon: Codicon.error, tone: 'bad' };
/** UI-255: nothing wrong was found, but something could not be tried. */
const NOT_CHECKED: IJobVisual = { icon: Codicon.question, tone: 'warn' };
/** What holds checks: by the worst of them. */
export const LEVEL_VISUALS: Readonly<Record<PointState, IJobVisual>> = { failed: FAILED, not_checked: NOT_CHECKED, passed: { icon: Codicon.passFilled, tone: 'ok' } };
/** A single check, when the work is over. */
export const POINT_VISUALS: Readonly<Record<PointState, IJobVisual>> = { failed: { icon: Codicon.close, tone: 'bad' }, not_checked: NOT_CHECKED, passed: { icon: Codicon.check, tone: 'ok' } };
/** What was so in between, and is not how it ended. */
export const inBetween = (v: IJobVisual): IJobVisual => ({ ...v, tone: 'muted' });

export const TASK_VISUALS: Readonly<Record<TaskState, IJobVisual>> = {
	draft: { icon: Codicon.circleLargeOutline, tone: 'muted' },
	analyzing: RUNS,
	blocked: { icon: Codicon.clock, tone: 'muted' },
	ready: { icon: Codicon.playCircle, tone: 'accent' },
	queued: { icon: Codicon.listOrdered, tone: 'muted' },
	running: RUNS,
	completed: { icon: Codicon.passFilled, tone: 'ok' },
	failed: { icon: Codicon.error, tone: 'bad' },
	cancelled: { icon: Codicon.circleSlash, tone: 'muted' }
};

export const STEP_VISUALS: Readonly<Record<StepState, IJobVisual>> = {
	waiting: { icon: Codicon.circleLargeOutline, tone: 'muted' },
	running: RUNS,
	checking: RUNS,
	accepted: { icon: Codicon.passFilled, tone: 'ok' },
	unproven: CONDITIONAL,
	failed: { icon: Codicon.error, tone: 'bad' },
	replaced: { icon: Codicon.circleSlash, tone: 'muted' }
};

/** UI-242, UI-246: the boxes at the end of the graph. Red is only what nobody repairs. */
const END_BOX_VISUALS: Readonly<Record<EndBoxState, IJobVisual>> = {
	waiting: { icon: Codicon.checklist, tone: 'muted' },
	checking: RUNS,
	added: { icon: Codicon.add, tone: 'accent' },
	passed: { icon: Codicon.passFilled, tone: 'ok' },
	repaired: { icon: Codicon.tools, tone: 'accent' },
	problems: { icon: Codicon.error, tone: 'bad' },
	unsure: { icon: Codicon.question, tone: 'warn' },
	not_needed: NEVER_TRIED,
	stopped: STOOD_STILL,
	not_run: NEVER_TRIED,
	// (green too, but not the filled mark of what was done)
	passed_over: { icon: Codicon.debugStepOver, tone: 'ok' },
	broke: { icon: Codicon.error, tone: 'bad' }
};

/** UI-259: of one AI. Where the run stopped must not look like a stage that is still to come, nor a check that is over like one that goes on. */
const ONE_AI_VISUALS: Partial<Record<EndBoxState, IJobVisual>> = {
	stopped: { icon: Codicon.debugPause, tone: 'warn' },
	repaired: { icon: Codicon.tools, tone: 'ok' }
};

export const endBoxVisual = (box: IEndBox, state: EndBoxState): IJobVisual => box.kind !== 'tests' && box.kind !== 'check' && ONE_AI_VISUALS[state] || (state !== 'waiting' || box.kind === 'check' ? END_BOX_VISUALS[state] : { icon: box.kind === 'tests' ? Codicon.beaker : Codicon.circleLargeOutline, tone: 'muted' });

export const REQUIREMENT_VISUALS: Readonly<Record<RequirementState, IJobVisual>> = {
	open: { icon: Codicon.circleLargeOutline, tone: 'muted' },
	met: { icon: Codicon.passFilled, tone: 'ok' },
	partly: { icon: Codicon.dash, tone: 'warn' },
	not_met: { icon: Codicon.error, tone: 'bad' },
	dropped: { icon: Codicon.circleSlash, tone: 'muted' }
};

/** UI-245: what is being corrected still goes on; what could not be tried is no fault. */
export function requirementVisual(r: IJobRequirement, live: boolean): IJobVisual {
	const now = r.state === 'open' ? r.now : undefined;
	if (!live && (r.state === 'partly' || r.state === 'not_met' || now === 'not_checked')) {
		return now ? NOT_CHECKED : FAILED;
	}
	return now === 'correcting' && live ? { icon: Codicon.loading, tone: 'run', spin: true } : now === 'not_checked' ? { icon: Codicon.question, tone: 'muted' } : REQUIREMENT_VISUALS[r.state];
}

/** UI-246: green is only what was checked. */
const STANDS_VISUALS: Readonly<Record<Stands, IJobVisual>> = {
	unknown: REQUIREMENT_VISUALS.open,
	not_begun: REQUIREMENT_VISUALS.open,
	not_said: REQUIREMENT_VISUALS.open,
	working: RUNS,
	probably_working: RUNS,
	probably_worked_on: { icon: Codicon.circleFilled, tone: 'muted' },
	worked_on: { icon: Codicon.circleFilled, tone: 'muted' },
	checking: RUNS,
	tried: { icon: Codicon.circleFilled, tone: 'muted' },
	correcting: RUNS,
	met: REQUIREMENT_VISUALS.met,
	partly: REQUIREMENT_VISUALS.partly,
	not_met: REQUIREMENT_VISUALS.not_met,
	partly_checked: { icon: Codicon.question, tone: 'muted' },
	not_checked: { icon: Codicon.question, tone: 'muted' },
	failed: FAILED,
	dropped: REQUIREMENT_VISUALS.dropped
};

/** Of a requirement or a stage. */
export const standsVisual = (state: Stands, live: boolean): IJobVisual => !live && (state === 'not_checked' || state === 'partly_checked') ? NOT_CHECKED : stillOr(STANDS_VISUALS[state], live);

export const CASE_VISUALS: Readonly<Record<CaseResult, IJobVisual>> = {
	pass: { icon: Codicon.check, tone: 'ok' },
	fail: { icon: Codicon.close, tone: 'bad' },
	unclear: { icon: Codicon.question, tone: 'warn' },
	not_run: { icon: Codicon.circleSlash, tone: 'muted' }
};

/** UI-246: a step of the work of one AI. That it is over does not say that it was right. */
export const WORK_STEP_VISUALS: Readonly<Record<IWorkStep['state'], IJobVisual>> = {
	running: { icon: Codicon.loading, tone: 'run', spin: true },
	over: { icon: Codicon.circleFilled, tone: 'muted' },
	stopped: { icon: Codicon.stopCircle, tone: 'muted' }
};

/** UI-246: a command of the look. It came to its end: that says nothing about right or wrong. */
export const TRY_VISUALS: Readonly<Record<'running' | 'ended' | 'not_run', IJobVisual>> = {
	running: RUNS,
	ended: { icon: Codicon.terminal, tone: 'muted' },
	not_run: NEVER_TRIED
};

/** A tool call of the Executor. */
export const ACTION_VISUALS: Readonly<Record<IJobAction['state'], IJobVisual>> = {
	running: RUNS,
	ok: { icon: Codicon.check, tone: 'ok' },
	failed: { icon: Codicon.close, tone: 'bad' },
	blocked: { icon: Codicon.circleSlash, tone: 'muted' }
};

export const PROGRESS_VISUALS: Readonly<Record<ProgressClass, IJobVisual>> = {
	progress: { icon: Codicon.arrowUp, tone: 'ok' },
	partial: { icon: Codicon.arrowUp, tone: 'warn' },
	none: { icon: Codicon.dash, tone: 'muted' },
	stagnation: { icon: Codicon.sync, tone: 'warn' },
	regression: { icon: Codicon.arrowDown, tone: 'bad' },
	blocked: { icon: Codicon.clock, tone: 'warn' }
};

/** The variant of the pill (accPill) of a decision. */
export const DECISION_PILLS: Readonly<Record<Decision, 'success' | 'accent' | 'warning' | 'error'>> = {
	continue: 'success', retry: 'accent', revise: 'accent', replan: 'accent', block: 'warning', abort: 'error'
};

/** The three roles of a step have colours of their own, so that the state colours stay free for states. */
export const ROLE_VISUALS: Readonly<Record<JobRole, IJobVisual>> = {
	planner: { icon: Codicon.listTree, tone: 'muted' },
	executor: { icon: Codicon.tools, tone: 'executor' },
	verifier: { icon: Codicon.beaker, tone: 'verifier' },
	judge: { icon: Codicon.law, tone: 'judge' },
	writer: { icon: Codicon.edit, tone: 'muted' }
};

/** `live`: the job goes on now; without it nothing is shown as running. */
export function taskVisual(job: IJob, t: IJobTask, live: boolean): IJobVisual {
	const { group, asks } = taskNow(job, t, live || !job.end);
	if (asks) {
		return WAITS_FOR_USER;
	}
	if (group === 'retry' || group === 'not_done') {
		return group === 'retry' ? RETRY_LATER : NEVER_TRIED;
	}
	if (group === 'conditional' || group === 'not_checked' || group === 'partly') {
		return group === 'partly' ? FAILED : group === 'not_checked' ? NOT_CHECKED : CONDITIONAL;
	}
	return stillOr(TASK_VISUALS[group], live);
}

export function stepVisual(s: IJobStep, live: boolean): IJobVisual {
	return failedAtLast(s).length ? FAILED : stillOr(STEP_VISUALS[s.state], live);
}

function stillOr(v: IJobVisual, live: boolean): IJobVisual {
	return v.spin && !live ? STOOD_STILL : v;
}

/** The icon in its colour; the word stands beside it, so a screen reader does not read the icon. */
export function jobIcon(v: IJobVisual): HTMLElement {
	return $(`span.job-icon.${toneClass(v.tone)}${ThemeIcon.asCSSSelector(v.icon)}${v.spin ? '.codicon-modifier-spin' : ''}`, { 'aria-hidden': 'true' });
}
