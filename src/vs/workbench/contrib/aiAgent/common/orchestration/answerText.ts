/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { plain } from './jobGraph.js';
import { allOf, countedCases, currentAttempt, IJob, IJobTask, leafTasks, outcomeOf, planSteps } from './jobModel.js';
import { openPoints, UNASKED, uncheckedPoints } from './jobText.js';
import { bullets } from './textParts.js';
import { resultText } from './workerText.js';

/*
 * AI-07: what the program itself writes under or instead of an answer: what is not finished must never be missing, and a
 * job that was stopped says what is there, without another model call.
 */

/** How much of a task's result an answer put together by the program shows. */
const RESULT_CHARS = 1_500;

/** Why a requirement counts as met although the check of the whole request gave no verdict on it. */
export const NOT_REVIEWED = 'The work was tested, but nobody checked it against the whole request';

/** Why a requirement that the answer itself fulfils counts as met although the check of the answer was not finished. */
export const NOT_READ = 'Nobody checked whether this answer says it';

/** (a point of several lines stays one point) */
const points = (lines: readonly string[]) => bullets(lines.map(l => l.replace(/\n+/g, '\n  ')));

/** The newest text of the one who works on a task: its result, or what it said last. */
export function currentText(t: IJobTask): string {
	if (t.result !== undefined) {
		return t.resultInFull ?? t.result;
	}
	const reports = t.steps.flatMap(s => s.attempts).map(a => a.report).filter(r => r && r.by !== 'stall' && r.by !== 'checkpoint');
	return allOf(reports[reports.length - 1]) ?? resultText(t);
}

/** What an answer still says after it was corrected once, although the check did not agree. */
export function withDoubt(text: string, wrong: string | undefined): string {
	return wrong ? `${text.trim()}\n\nPlease look at this yourself, the check of the answer did not agree: ${wrong}` : text;
}

/** The answer of a job of one task. What was said about work that did not pass is not the answer: it is told as what was said. */
export function answerOfTask(t: IJobTask, job: IJob): string {
	if (t.state === 'completed') {
		return withOpenPoints(currentText(t), job);
	}
	const last = t.steps.flatMap(s => s.attempts).filter(a => a.report && a.report.by !== 'stall' && a.report.by !== 'checkpoint').at(-1);
	const said = last && last.judgment?.decision !== 'continue' ? allOf(last.report)!.trim() : '';
	return withOpenPoints(resultText(t), job, said && `What the AI said last${last!.report!.by === 'blocked' ? '' : ' (the checks did not confirm it)'}:\n${said}`);
}

/** The text with what is open and was not checked, as far as it does not say so itself. `below`: what comes under all of it. */
export function withOpenPoints(text: string, job: IJob, below = ''): string {
	const said = plain(text);
	const isNew = (point: string) => !said.includes(plain(point));
	const open = openPoints(job).filter(isNew);
	// (a doubt about an answer stands beside it in the job; under every answer it would only be noise)
	const unreviewed = job.requirements.filter(r => r.state === 'met' && r.why === NOT_REVIEWED);
	const unread = job.requirements.filter(r => r.state === 'met' && r.why === NOT_READ);
	const unchecked = [
		...(job.tasks.some(t => t.output === 'change') ? uncheckedPoints(job).filter(isNew) : []),
		...(unreviewed.length ? [`${NOT_REVIEWED}${unreviewed.length < job.requirements.length ? `: ${unreviewed.map(r => `"${r.title}"`).join(', ')}` : ''}.`] : []),
		...(unread.length ? [`${NOT_READ}: ${unread.map(r => `"${r.title}"`).join(', ')}.`] : [])
	];
	const unasked = job.requirements.filter(r => r.why?.startsWith(UNASKED)).map(r => r.why!.slice(UNASKED.length)).filter(isNew);
	const doubts = wrongPoints(job).filter(isNew);
	return [
		text.trim(), open.length ? `Not finished:\n${points(open)}` : '', unchecked.length ? `Not checked:\n${points(unchecked)}` : '', unasked.length ? `${UNASKED.trim()}\n${points(unasked)}` : '',
		doubts.length ? `Please look at this yourself, the check of the answer did not agree:\n${points(doubts)}` : '', below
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
