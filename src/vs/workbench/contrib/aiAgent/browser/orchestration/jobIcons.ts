/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $ } from '../../../../../base/browser/dom.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { CaseResult, Decision, IJobAction, IJobStep, IJobTask, JobRole, planSteps, ProgressClass, RequirementState, StepState, TaskState } from '../../common/orchestration/jobModel.js';
import './media/jobIcons.css';

/*
 * AI-07: the icon and the colour of every state of a job, one table for the tree, the list, the graph and the step
 * panels. The words are in common/orchestration/jobText.ts: a state is never shown by its icon or colour alone.
 */

/** What a colour says. An element with the class toneClass(tone) has the colour as `--job-tone` (media/jobIcons.css): for its text, border or background. */
export type JobTone = 'muted' | 'run' | 'accent' | 'ok' | 'warn' | 'bad' | 'executor' | 'verifier' | 'judge';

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
const WAITS_FOR_USER: IJobVisual = { icon: Codicon.question, tone: 'warn' };
const NOT_ALL_CHECKED: IJobVisual = { icon: Codicon.question, tone: 'warn' };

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
	unproven: NOT_ALL_CHECKED,
	failed: { icon: Codicon.error, tone: 'bad' },
	replaced: { icon: Codicon.circleSlash, tone: 'muted' }
};

export const REQUIREMENT_VISUALS: Readonly<Record<RequirementState, IJobVisual>> = {
	open: { icon: Codicon.circleLargeOutline, tone: 'muted' },
	met: { icon: Codicon.passFilled, tone: 'ok' },
	partly: { icon: Codicon.dash, tone: 'warn' },
	not_met: { icon: Codicon.error, tone: 'bad' },
	dropped: { icon: Codicon.circleSlash, tone: 'muted' }
};

export const CASE_VISUALS: Readonly<Record<CaseResult, IJobVisual>> = {
	pass: { icon: Codicon.check, tone: 'ok' },
	fail: { icon: Codicon.close, tone: 'bad' },
	unclear: { icon: Codicon.question, tone: 'warn' },
	not_run: { icon: Codicon.circleSlash, tone: 'muted' }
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
export function taskVisual(t: IJobTask, live: boolean): IJobVisual {
	if (t.state === 'blocked' && t.blocker?.kind === 'user') {
		return WAITS_FOR_USER;
	}
	if (t.state === 'completed' && planSteps(t).some(s => s.state === 'unproven')) {
		return NOT_ALL_CHECKED;
	}
	return stillOr(TASK_VISUALS[t.state], live);
}

export function stepVisual(s: IJobStep, live: boolean): IJobVisual {
	return stillOr(STEP_VISUALS[s.state], live);
}

function stillOr(v: IJobVisual, live: boolean): IJobVisual {
	return v.spin && !live ? STOOD_STILL : v;
}

/** The icon in its colour; the word stands beside it, so a screen reader does not read the icon. */
export function jobIcon(v: IJobVisual): HTMLElement {
	return $(`span.job-icon.${toneClass(v.tone)}${ThemeIcon.asCSSSelector(v.icon)}${v.spin ? '.codicon-modifier-spin' : ''}`, { 'aria-hidden': 'true' });
}
