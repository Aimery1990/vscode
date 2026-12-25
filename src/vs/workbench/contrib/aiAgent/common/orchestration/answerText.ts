/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { countedCases, currentAttempt, IJob, IJobTask, leafTasks, outcomeOf, planSteps } from './jobModel.js';
import { openPoints, uncheckedPoints } from './jobText.js';
import { bullets, textKey } from './textParts.js';
import { resultText } from './workerText.js';

/*
 * AI-07: what the program itself writes under or instead of an answer: what is not finished must never be missing, and a
 * job that was stopped says what is there, without another model call.
 */

/** How much of a task's result an answer put together by the program shows. */
const RESULT_CHARS = 1_500;

/** (a point of several lines stays one point) */
const points = (lines: readonly string[]) => bullets(lines.map(l => l.replace(/\n+/g, '\n  ')));

/** The newest text of the one who works on a task: its result, or what it said last. */
export function currentText(t: IJobTask): string {
	if (t.result !== undefined) {
		return t.result;
	}
	const reports = t.steps.flatMap(s => s.attempts).map(a => a.report).filter(r => r && r.by !== 'stall' && r.by !== 'checkpoint');
	return reports[reports.length - 1]?.text ?? resultText(t);
}

/** The text with what is open and was not checked, as far as it does not say so itself. */
export function withOpenPoints(text: string, job: IJob): string {
	const said = textKey(text);
	const isNew = (point: string) => !said.includes(textKey(point));
	const open = openPoints(job).filter(isNew);
	// (a doubt about an answer stands beside it in the job; under every answer it would only be noise)
	const unchecked = job.tasks.some(t => t.output === 'change') ? uncheckedPoints(job).filter(isNew) : [];
	const doubts = wrongPoints(job).filter(isNew);
	return [
		text.trim(), open.length ? `Not finished:\n${points(open)}` : '', unchecked.length ? `Not checked:\n${points(unchecked)}` : '',
		doubts.length ? `Please look at this yourself, the check of the answer did not agree:\n${points(doubts)}` : ''
	].filter(x => x).join('\n\n');
}

/** What the Verifier still found wrong with an answer nobody could make better. */
function wrongPoints(job: IJob): string[] {
	return job.tasks.filter(t => t.output === 'answer' && t.state === 'completed').flatMap(t => planSteps(t)).flatMap(s => {
		const last = currentAttempt(s);
		return countedCases(s).map(c => ({ c, r: outcomeOf(last, c.id) })).filter(({ r }) => r?.got === 'fail').map(({ c, r }) => `${c.what}${r!.why ? `: ${r!.why}` : ''}`);
	});
}

/** The answer of a job that cannot be written by a model any more (stopped, a limit, no reply). */
export function answerByCode(job: IJob): string {
	const leaves = leafTasks(job);
	const done = leaves.filter(t => t.state === 'completed');
	const head = leaves.length ? `${done.length} of ${leaves.length} tasks are done.` : '';
	const results = done.map(t => {
		const result = currentText(t).trim();
		return `${t.title}${result ? `: ${result.length > RESULT_CHARS ? `${result.slice(0, RESULT_CHARS)} ...` : result}` : ''}`;
	});
	return withOpenPoints([head, results.length ? `Done:\n${points(results)}` : ''].filter(x => x).join('\n\n'), job);
}
