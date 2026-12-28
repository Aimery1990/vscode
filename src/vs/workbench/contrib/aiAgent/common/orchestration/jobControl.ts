/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { plain, quotedIn } from './jobGraph.js';
import { countedCases, Decision, DECISIONS, FailureCause, FINISHED_STEPS, ICaseOutcome, IJob, IJobAttempt, IJobCase, IJobStep, IJobTask, IJudgment, outcomeOf, ProgressClass, stepOfId, whole } from './jobModel.js';
import { failedAtLast, isLeftToTheEnd, isUpToTheRequest, NOT_AGAIN, progressWords } from './jobText.js';

/*
 * AI-07: how the work on a step goes on (section 9 of the specification). What the tests can say is never asked from a
 * model: how far an attempt came, whether the step can be taken without the Judge, which decisions are open (so that no way
 * is tried for ever), whether the reply of the Judge can be used, and what counts when it cannot.
 */

export const CONTROL = {
	/** retry: only with fewer attempts in a row without a newly passed case (the one that is judged included). */
	attemptsWithoutGain: 2,
	/** AI-64: the work on a step is sent back so often at most (retry, or replan: another way), and with the corrections of its tests (revise) this makes so many rounds. Then the step is taken as it is, and what is open is said. */
	sendBacksPerStep: 2,
	roundsPerStep: 3,
	/** replan: only with fewer plan versions in a row without a finished step. (AI-64: one other plan.) */
	plansWithoutGain: 2,
	/** AI-64: and never more plan versions of a task than this since the user pressed Continue, whatever they finished: each may finish a step and then stop at the next one. */
	plansPerTask: 4,
	/** Who still reads after so many model turns is asked for the plan. */
	planTurns: 40,
	/** AI-44: after so many turns without a report, and with new changes, one line reminds the worker of it. */
	reminderTurns: 40,
	/**
	 * A look at the work after so many model turns of one attempt, for a worker that never reports; no limit, the work goes on.
	 * (AI-44: it was 40. In a real run of 209 minutes these looks took 53, and 31 of 33 ended with "go on". Work that does not
	 * move is seen without counting turns: calls that bring nothing new, and failuresAgain.ts.)
	 */
	checkpointTurns: 200,
	/** The same when all tests passed at the look before: the worker was told to finish. */
	checkpointTurnsWhenPassed: 40,
	/** continue at a checkpoint: at most so many attempts in a row without a newly passed case. */
	checkpointsWithoutGain: 2,
	/** The same when nothing was there to be tested (AI-37): who reads has no result yet, but that does not go on for ever either. */
	looksWithoutGain: 4
} as const;

// ----- what the tests say -----

/** A look in between: nobody said that the step is done. */
export const isLook = (a: IJobAttempt) => a.report?.by === 'checkpoint' || a.report?.by === 'stall';

/** The results of an attempt: each case of the step that counts, and the cases of earlier steps that ran again with the last one. */
function resultsOf(step: IJobStep, attempt: IJobAttempt): ICaseOutcome[] {
	return [
		...countedCases(step).flatMap((c): ICaseOutcome[] => {
			const r = outcomeOf(attempt, c.id);
			// (at a look in between there is no text yet that could be checked: this is no open test)
			return r ? [r] : isLook(attempt) && (c.how === 'auto' || c.how === 'answer') ? [] : [{ id: c.id, got: 'not_run' }];
		}),
		...attempt.check.filter(r => stepOfId(r.id) !== step.id)
	];
}

/**
 * It did not pass, and that matters for the step. A test of an earlier step without a result does not when it never had one:
 * that step was taken with it, and nothing done here gives it one. When it passed before, it does.
 */
const isMissing = (step: IJobStep, r: ICaseOutcome) => r.got === 'fail' || (r.got !== 'pass' && !isLeftToTheEnd(r) && (stepOfId(r.id) === step.id || !!r.worked));
const openOf = (step: IJobStep, attempt: IJobAttempt) => resultsOf(step, attempt).filter(r => isMissing(step, r));

/** The tests ran at this attempt, and everything passed. */
export const allPassed = (step: IJobStep, attempt: IJobAttempt | undefined) => !!attempt?.check.length && !openOf(step, attempt).length;

/** What an attempt brought, by the ids of the cases. */
export interface IAttemptGain {
	/** They pass now and never did before. */
	readonly passed: readonly string[];
	/** They worked before and fail now. */
	readonly broken: readonly string[];
	/** They fail exactly as at the look before. */
	readonly same: readonly string[];
	/** The most cases of the step that passed at an earlier look; undefined: this is the first one. */
	readonly best?: number;
	/** Something passes that never did, or more passes at once than at any look before. */
	readonly closer: boolean;
}

/** How long something ran, and when, as test runners and builds write it. */
const RUNNER_TIMES: readonly RegExp[] = [
	// 1) opens the note (12ms) · ok 3 - reads (2 ms) · --- FAIL: TestRead (0.01s) · FAIL src/a.test.ts (5.2 s) · 3 passing (20s)
	/^([^\S\n]*(?:[\u2713-\u2718\u00d7\u25cb\u25cf\u221a]|\d+[.)]|\d+ (?:passing|failing|passed|failed|flaky)\b|(?:not )?ok \d|--- (?:FAIL|PASS|SKIP):|(?:PASS|FAIL)\s+\S+\.\w+)[^\n]*)\(\d+(?:[.,]\d+)? ?m?s\)(?=[^\S\n]*$)/gm,
	// 3 failed, 2 passed in 1.24s · Ran 3 tests in 0.001s · compiled successfully in 340 ms
	/(\b(?:tests?|passed|failed|skipped|errors?|warnings?|successfully|finished|done|built|compiled|completed)\b[^\n]*? in) \d+(?:\.\d+)? ?m?s\b(?: \([\d:]+\))?(?=[^\S\n]*[.=]*[^\S\n]*$)/gim,
	// Time: 1.2 s, estimated 2 s · Duration 1.2s (tests 30ms) · duration_ms 12.3 · Start at 10:02:03
	/^([^\S\n]*(?:Time|Duration):?)[^\S\n]+\d+(?:\.\d+)? ?m?s(?:, estimated [^\n]*| \([^\n]*\))?(?=[^\S\n]*$)/gm,
	/\b(duration_ms:?|Start at)[^\S\n]+\d[\d.:]*/g
];

/**
 * What a failure says, without what is different in every run: the name of a temporary folder, the number of a log file, the
 * line of a file, how long a test ran, when it ran, the size of a folder. All of the text counts: one of several failures
 * inside a test can be gone while its beginning is the same. (AI-31, seen in a real run: 27 of 30 were longer than the 200
 * characters that were compared.) A number the test itself measured ("seen in 4.9 s", "found in 3 files") stays: another one
 * is news. So a time only goes where a test runner writes it; in doubt two failures are different.
 */
export const failureText = (text: string) => RUNNER_TIMES.reduce((t, r) => t.replace(r, '$1'), text)
	.replace(/(\/(?:T|tmp)\/)[^\s/'":]+/g, '$1').replace(/\/\d+(\.(?:log|txt|out)\b)/g, '/$1')
	.replace(/(\.[a-z]\w{0,4})(?::\d+(?::\d+)?|\(\d+,\d+\))/gi, '$1')
	.replace(/\(\d+(?:[.,]\d+)? ?[KMG]i?B?\)/g, '')
	.replace(/\b\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(?:[.,]\d+)?Z?/g, '').replace(/\[\d\d:\d\d:\d\d(?:[.,]\d+)?\]/g, '')
	.replace(/\s+/g, ' ').trim();
const shown = (r: ICaseOutcome) => failureText(whole(r).evidence || whole(r).why || '');

export function gainOf(step: IJobStep, attempt: IJobAttempt): IAttemptGain {
	// (a text that claims nothing false is no result of the work: it neither counts as a gain nor as something broken)
	const auto = new Set(step.cases.filter(c => c.how === 'auto').map(c => c.id));
	const cases = countedCases(step).filter(c => !auto.has(c.id));
	const earlier = step.attempts.filter(a => a.n < attempt.n && a.check.length);
	const worked = new Set([...cases.filter(c => c.before?.got === 'pass').map(c => c.id), ...earlier.flatMap(a => a.check.filter(r => r.got === 'pass').map(r => r.id))]);
	const now = resultsOf(step, attempt);
	const failed = now.filter(r => r.got === 'fail');
	const ofStep = (r: ICaseOutcome) => stepOfId(r.id) === step.id;
	const ids = (list: readonly ICaseOutcome[]) => list.map(r => r.id);
	const passing = ids(now.filter(r => r.got === 'pass' && ofStep(r) && !auto.has(r.id)));
	const passed = passing.filter(id => !worked.has(id));
	const best = earlier.length ? Math.max(...earlier.map(a => cases.filter(c => outcomeOf(a, c.id)?.got === 'pass').length)) : undefined;
	return {
		passed,
		// (the step a case of before belongs to was accepted with it)
		broken: ids(failed.filter(r => !auto.has(r.id) && (worked.has(r.id) || !ofStep(r)))),
		same: ids(failed.filter(r => {
			const was = outcomeOf(earlier[earlier.length - 1], r.id);
			return was?.got === 'fail' && shown(was) === shown(r);
		})),
		...(best !== undefined ? { best } : {}),
		closer: passed.length > 0 || (best !== undefined && passing.length > best)
	};
}

/**
 * Two tests of which the work never passes both: one passed while the other failed, that was corrected, and then the first
 * one failed. (Seen in a real run: two tests wanted different numbers in the same cell, and six attempts went from the one
 * to the other.) `at`: the attempt that passed the first.
 */
export function atOdds(step: IJobStep, attempt: IJobAttempt): { readonly passed: string; readonly failed: string; readonly at: number }[] {
	const ran = step.attempts.filter(a => a.n <= attempt.n && a.check.length);
	const ids = countedCases(step).filter(c => c.how !== 'auto').map(c => c.id);
	const got = (a: IJobAttempt, id: string) => outcomeOf(a, id)?.got;
	const pairs = ran.slice(1).flatMap((now, i) => ids.filter(p => got(ran[i], p) === 'pass' && got(now, p) === 'fail')
		.flatMap(p => ids.filter(f => got(ran[i], f) === 'fail' && got(now, f) !== 'fail').map(f => ({ passed: p, failed: f, at: ran[i].n }))));
	const both = (p: { passed: string; failed: string }) => ran.some(a => got(a, p.passed) === 'pass' && got(a, p.failed) === 'pass');
	return pairs.filter((p, i) => !both(p) && [p.passed, p.failed].some(id => got(attempt, id) === 'fail') && pairs.findIndex(q => q.passed === p.passed && q.failed === p.failed) === i);
}

/**
 * The attempts in a row, up to this one, that came no closer. A checkpoint after which the work just went on is no try:
 * `looks` says which of them count all the same, those at which something was tested, or each (who reads for a long time
 * has no result yet).
 */
function withoutGain(step: IJobStep, attempt: IJobAttempt, looks: 'none' | 'tested' | 'each' = 'tested'): number {
	let row = 0;
	for (const a of step.attempts.filter(x => x.n <= attempt.n)) {
		const { closer } = gainOf(step, a);
		// (Continue: the user wants it to go on, so the count begins anew)
		if (closer || a.start === 'resume') {
			row = 0;
		}
		// (a new check alone is no try, and neither is an attempt that was interrupted)
		const says = a.report?.by !== 'checkpoint' || looks === 'each' || (looks === 'tested' && a.check.length > 0) || (!!a.judgment && a.judgment.decision !== 'continue');
		if (!closer && says && a.start !== 'recheck' && (a.judgment || a.n === attempt.n)) {
			row++;
		}
	}
	return row;
}

/**
 * AI-31: the work was sent back, and now every failing test fails exactly as then and nothing newly passed: what was taken
 * for the cause is not the cause. (Seen in a real run: the same three tests failed four times, each time after another
 * guess. Of three such steps that were sent back once more none came closer.) Work that was only looked at in between was
 * not sent back, and the same work tested once more is no try.
 */
export function sameAgain(step: IJobStep, attempt: IJobAttempt): boolean {
	const ran = step.attempts.filter(a => a.n < attempt.n && a.check.length);
	const sent = ran.findLast(a => a.judgment && a.judgment.decision !== 'continue');
	const since = sent && step.attempts.filter(a => a.n > sent.n && a.n <= attempt.n);
	const failed = resultsOf(step, attempt).filter(r => r.got === 'fail');
	return sent?.judgment?.decision === 'retry' && failed.length > 0 && !since!.some(a => a.start === 'resume' || a.start === 'recheck' || gainOf(step, a).closer)
		&& failed.every(r => { const was = outcomeOf(sent, r.id); return was?.got === 'fail' && shown(was) === shown(r); });
}

/**
 * AI-64: how often the step was sent back, and its tests corrected, since the user pressed Continue. A new plan is one of
 * these times, and its first step goes on with the count: it is there for what the step before it could not do.
 */
export function sentBack(task: IJobTask, step: IJobStep): { readonly work: number; readonly tests: number } {
	const at = step.attempts.findLastIndex(a => a.start === 'resume');
	const since = step.attempts.slice(Math.max(0, at));
	const n = (d: Decision) => since.filter(a => a.judgment?.decision === d).length;
	const isFirst = at < 0 && task.steps.find(s => s.v === step.v) === step;
	const before = isFirst ? task.steps.findLast(s => s.v === step.v - 1 && s.attempts.some((a, i) => i === s.attempts.length - 1 && a.judgment?.decision === 'replan' && a.judgment.at >= (task.continued ?? ''))) : undefined;
	const had = before ? sentBack(task, before) : { work: 0, tests: 0 };
	return { work: had.work + n('retry') + n('replan'), tests: had.tests + n('revise') };
}
export function mayBeSentBack(task: IJobTask, step: IJobStep): boolean {
	const { work, tests } = sentBack(task, step);
	return work < CONTROL.sendBacksPerStep && work + tests < CONTROL.roundsPerStep;
}

export function progressOf(step: IJobStep, attempt: IJobAttempt): ProgressClass {
	if (attempt.report?.by === 'blocked') {
		return 'blocked';
	}
	if (resultsOf(step, attempt).length && !openOf(step, attempt).length) {
		return 'progress';
	}
	const gain = gainOf(step, attempt);
	return gain.broken.length ? 'regression' : gain.closer ? 'partial' : withoutGain(step, attempt) > 1 ? 'stagnation' : 'none';
}

const isRead = (c: IJobCase | undefined) => c?.how === 'look' || c?.how === 'answer';

// ----- the looks in between -----

/** The attempt at which the tests ran last, when the work only went on since then. (One in between without a test was a look at which nothing had changed.) */
export function lookBefore(step: IJobStep, attempt: IJobAttempt): IJobAttempt | undefined {
	const before = step.attempts.filter(a => a.n < attempt.n);
	const at = before.findLastIndex(a => a.check.length > 0);
	return attempt.start === 'more' && at >= 0 && before.slice(at + 1).every(a => a.start === 'more') ? before[at] : undefined;
}

/** AI-37: everything passes, and at the look before it did too: the worker was told to finish and to report it, and goes on all the same. */
export const allPassedTwice = (step: IJobStep, attempt: IJobAttempt) => isLook(attempt) && allPassed(step, attempt) && allPassed(step, lookBefore(step, attempt));

/** Nothing new for so many looks that the work does not go on as it is. `soon`: it will be so at this look, unless something newly passes (its tests did not run yet). */
function isUsedUp(step: IJobStep, attempt: IJobAttempt, soon = false): boolean {
	const upTo = soon ? step.attempts.findLast(a => a.n < attempt.n) : attempt;
	const row = (looks: 'none' | 'tested' | 'each') => (upTo ? withoutGain(step, upTo, looks) : 0) + Number(soon);
	return attempt.report?.by === 'checkpoint' ? row('tested') > CONTROL.checkpointsWithoutGain || row('each') > CONTROL.looksWithoutGain
		: attempt.report?.by === 'stall' && row('none') >= CONTROL.attemptsWithoutGain;
}

/** AI-37: at this look the step may be taken (see takesAsItIs), as far as it can be known before its tests ran. */
const mayEnd = (step: IJobStep, attempt: IJobAttempt) => allPassed(step, lookBefore(step, attempt)) || isUsedUp(step, attempt, true);

/**
 * AI-37: the tests run at this look although no file was changed since they ran last. A step is only taken on tests that ran
 * on the work as it is now: a command can have changed something that is no file (a server was stopped, a table was
 * emptied).
 */
export function testsAgain(step: IJobStep, attempt: IJobAttempt): boolean {
	return isLook(attempt) && step.attempts.some(a => a.n < attempt.n && a.check.length) && mayEnd(step, attempt);
}

/**
 * AI-37: at this look "continue" of the Judge takes the step as it is, with what could not be checked named: the tests ran
 * and none failed (nor hangs now, when it is one of an earlier step that passed before), and either the looks are used up, or everything passed twice. Work in which nothing is wrong is not given
 * up because a test gives no result or because nobody reports it. Only the Judge says so: a test can also give no result
 * because the work is not finished, and there can be more to do than the tests see. (Without a usable reply of the Judge the
 * tests count, as at a report: a step of which everything passed twice is taken, any other is not.) Not when the text of the
 * report is what was asked for: there is none.
 */
export function takesAsItIs(task: IJobTask, step: IJobStep, attempt: IJobAttempt): boolean {
	return isLook(attempt) && attempt.check.length > 0 && task.output !== 'answer' && !resultsOf(step, attempt).some(r => r.got === 'fail' || (r.worked && r.got !== 'pass'))
		&& (isUsedUp(step, attempt) || allPassedTwice(step, attempt));
}

/** The attempts up to this one that were tested, since the user pressed Continue. */
function testedSince(step: IJobStep, attempt: IJobAttempt): IJobAttempt[] {
	const upTo = step.attempts.filter(a => a.n <= attempt.n);
	return upTo.slice(Math.max(0, upTo.findLastIndex(a => a.start === 'resume'))).filter(a => a.check.length);
}

/**
 * AI-37: the cases that gave no result at this check and at the ones before it, and how many times in a row. (Seen in a real
 * run: three tests gave no result at eleven looks, and because nothing failed it was told to go on each time.)
 */
export function noResultAgain(step: IJobStep, attempt: IJobAttempt): { readonly id: string; readonly times: number; readonly why?: string; readonly left?: boolean }[] {
	const checks = testedSince(step, attempt).reverse();
	const open = (r: ICaseOutcome | undefined) => r?.got === 'not_run' || r?.got === 'unclear';
	const cases = [...countedCases(step).filter(c => c.how !== 'auto').map(c => c.id), ...attempt.check.filter(r => r.worked).map(r => r.id)];
	return checks[0] !== attempt ? [] : cases.flatMap(id => {
		// (one that was not run again, or that waited for the others, is no try of it: what the last one gave counts)
		const tried = checks.map(a => outcomeOf(a, id)).filter(r => !isLeft(r) && !isSkipped(r));
		const end = tried.findIndex(r => !open(r));
		const times = end < 0 ? tried.length : end;
		return times > 1 ? [{ id, times, why: tried[0]?.why, ...(isLeft(outcomeOf(attempt, id)) ? { left: true } : {}) }] : [];
	});
}

const isLeft = (r: ICaseOutcome | undefined) => r?.got === 'not_run' && !!r.why?.startsWith(NOT_AGAIN);
/** Nobody looked, because something else has to be put right first. */
export const SKIPPED = { look: 'Not looked at: a test that runs failed first', test: 'Not checked: a test failed first', text: 'Not checked: the text has to be corrected first' } as const;
const isSkipped = (r: ICaseOutcome | undefined) => r?.got === 'not_run' && Object.values(SKIPPED).some(w => r.why?.startsWith(w));
/** Why a test gave no result, without the files, numbers and names in it. */
function kindOf(r: ICaseOutcome): string {
	let [last, text] = ['', r.why ?? ''];
	// (from the inside out: a file may be called "shot (1).png")
	while (text !== last) {
		[last, text] = [text, text.replace(/\([^()]*\)/g, '')];
	}
	return text.replace(/\d+/g, '#');
}

/**
 * AI-37: why a look in between does not run this test again; undefined: it runs. Its last two runs since Continue gave no
 * result, for the same reason, and one of them came after the work was last sent back (so a correction is seen). A report
 * of the step runs everything, and so do a check after a test was corrected and a look at which the step may be taken or
 * be given up. (Seen in a real run: three such tests took 11 of the 12 minutes of each look.) Not for a test that builds the
 * program: the others would try the old one.
 */
export function notAgain(step: IJobStep, attempt: IJobAttempt, id: string): string | undefined {
	if (attempt.start === 'recheck' || !isLook(attempt) || mayEnd(step, attempt)) {
		return undefined;
	}
	const since = testedSince(step, attempt).filter(a => a !== attempt);
	const runs = since.filter(a => outcomeOf(a, id) && !isLeft(outcomeOf(a, id))).reverse();
	const [last, before] = runs.map(a => outcomeOf(a, id)!);
	// (also at a look or a report at which nothing was tested)
	const sent = step.attempts.findLast(a => a.n < attempt.n && a.judgment && a.judgment.decision !== 'continue');
	if (last?.got !== 'not_run' || before?.got !== 'not_run' || kindOf(last) !== kindOf(before) || (sent && runs[0].n <= sent.n)) {
		return undefined;
	}
	const end = runs.findIndex(a => outcomeOf(a, id)!.got !== 'not_run');
	return `${NOT_AGAIN} at this look: it gave no result ${end < 0 ? runs.length : end} times in a row${last.why ? ` (${last.why})` : ''}. It runs when the step is reported`;
}

/** AI-36: from here on a test is slow: it is not run where nothing depends on it. */
const SLOW_MS = 20_000;

/**
 * AI-36: why a test of an earlier step is not run at this check; undefined: it runs. Only when a test of the step itself has
 * failed: then the step is not taken now, and before it is taken they all run.
 * - Its step was taken without a result of it, and here it gave none again for the same reason: it says nothing new. (After
 *   Continue it runs again: something may be different then.)
 * - A slow one waits for the next report.
 */
export function notNow(task: IJobTask, attempt: IJobAttempt, c: IJobCase, failed: boolean): string | undefined {
	if (!failed) {
		return undefined;
	}
	const home = stepOfId(c.id);
	const all = task.steps.flatMap(s => s.attempts.map(a => ({ a, of: s.id, r: outcomeOf(a, c.id) })));
	const tried = all.slice(Math.max(0, all.findLastIndex(x => x.a.start === 'resume'))).filter(x => x.r && !isLeft(x.r) && !isSkipped(x.r));
	const [last, before] = tried.reverse();
	if (last && before && last.of !== home && all.every(x => !x.r || x.r.got === 'not_run') && kindOf(last.r!) === kindOf(before.r!)) {
		return `${NOT_AGAIN}: its step was taken without a result of it, and it gave none after that either${last.r!.why ? ` (${last.r!.why})` : ''}`;
	}
	return !isLook(attempt) && (tried.find(x => x.r!.ms !== undefined)?.r!.ms ?? 0) >= SLOW_MS ? SKIPPED.test : undefined;
}

/**
 * Section 9.1; undefined: the Judge is asked. `unproven`: what could not be checked (the step is taken all the same). At a
 * checkpoint or a stall `continue` means that the Executor finishes the step, it is not taken yet. (AI-37: there it is only
 * said while something moves. That nothing failed is not enough: a test without a result says nothing, and that everything
 * passes is said once, also when the Judge sent the work back since then: who said what is missing looks whether it is there.
 * Whether the work is finished is for the Judge to see, see takesAsItIs. AI-36: nor is a step taken by rule with a file the
 * request names that is not there, or is another one than the finished work gives.)
 */
export function ruleJudgment(step: IJobStep, attempt: IJobAttempt): { readonly progress: ProgressClass; readonly decision: 'continue'; readonly why: string; readonly unproven: readonly string[] } | undefined {
	const looked = isLook(attempt);
	const results = resultsOf(step, attempt);
	const later = results.filter(isLeftToTheEnd).length;
	const now = results.filter(r => !isLeftToTheEnd(r) && (!looked || r.got === 'pass' || isMissing(step, r)));
	const before = testedSince(step, attempt).filter(a => a !== attempt);
	if (looked && (allPassed(step, attempt) ? before.some(a => allPassed(step, a)) : before.length > 0) && !gainOf(step, attempt).closer) {
		return undefined;
	}
	const how = (r: ICaseOutcome) => step.cases.find(c => c.id === r.id)?.how;
	// (that a text claims nothing false proves nothing about work that a command was to try)
	const proves = now.every(r => how(r) !== 'command') ? now : now.filter(r => how(r) !== 'auto');
	const passed = proves.filter(r => r.got === 'pass').length;
	const open = now.filter(r => r.got !== 'pass');
	// (only the Verifier could look, it was asked and gave no answer; a command that did not run, or a look at the work in
	// which nothing was tested, is for the Judge: else who only repeats himself would be told to go on for ever)
	const noVerifier = now.length > 0 && now.every(r => {
		const c = step.cases.find(x => x.id === r.id);
		return c?.how === 'auto' ? r.got !== 'fail' : r.got === 'not_run' && isRead(c);
	});
	if (attempt.report?.by === 'blocked' || now.some(r => r.got === 'fail') || open.some(isUpToTheRequest) || (!passed && !noVerifier)) {
		return undefined;
	}
	const all = !open.length ? now.length > 1 ? `All ${now.length} tests passed` : 'The test passed'
		: passed ? `${now.length - open.length} of ${now.length} tests passed, none failed` : `The tests could not run${open[0].why ? `: ${open[0].why}` : ''}`;
	return {
		progress: progressOf(step, attempt), decision: 'continue', why: later ? `${all}. ${later === 1 ? 'A slow one runs' : `${later} slow ones run`} at the end` : all,
		unproven: open.map(r => `${step.cases.find(c => c.id === r.id)?.what ?? r.id}${r.why ? ` (${r.why})` : ''}`)
	};
}

/**
 * Nothing but the reading of the Verifier speaks against an answer. Such a task never fails: it is completed as `unproven`
 * with the open point (section 9.5).
 */
export function onlyDoubts(task: IJobTask, step: IJobStep, attempt: IJobAttempt): boolean {
	return task.output === 'answer' && attempt.report?.by !== 'blocked' && resultsOf(step, attempt).every(r => r.got !== 'fail' || isRead(step.cases.find(c => c.id === r.id)));
}

// ----- which decisions are open -----

/** The plan versions in a row, the newest included, of which no step was finished. */
function plansWithoutGain(task: IJobTask): number {
	let row = 0;
	for (const { v } of task.plans) {
		const own = task.steps.filter(s => s.v === v);
		const resumed = own.some(s => s.attempts.some(a => a.start === 'resume'));
		// (a step that was only taken because it had been sent back often enough is no gain)
		row = own.some(s => FINISHED_STEPS.includes(s.state) && !failedAtLast(s).length) ? 0 : resumed ? 1 : row + 1;
	}
	return row;
}

/** `oldBuild`: the tests tried the program as it was before the last change, so they say nothing about it. */
export function allowedDecisions(_job: IJob, task: IJobTask, step: IJobStep, attempt: IJobAttempt, oldBuild = false): Decision[] {
	const by = attempt.report?.by;
	const failed = resultsOf(step, attempt).filter(r => r.got === 'fail').length;
	// a checkpoint goes on while something moves; who only repeats itself (a stall) never goes on as it is
	// (AI-37: unless everything passes: then it is told once more to finish)
	/** AI-64: only what somebody read speaks against it: whether the user asked for it the Judge can see. What a command shows to be wrong is corrected. */
	const onlyRead = task.output === 'change' && attempt.check.every(r => r.got !== 'fail' || step.cases.find(c => c.id === r.id)?.how === 'look');
	const moves = !isUsedUp(step, attempt) && (!failed || gainOf(step, attempt).same.length < failed);
	const open: Readonly<Record<Decision, boolean>> = {
		continue: takesAsItIs(task, step, attempt) || (by === 'checkpoint' ? moves : by === 'stall' ? moves && allPassed(step, attempt) : by !== 'blocked' && (!failed || onlyRead)),
		// (with an old program once more, not for ever: perhaps nothing had to be built)
		retry: mayBeSentBack(task, step) && withoutGain(step, attempt, 'none') < CONTROL.attemptsWithoutGain + (oldBuild ? 1 : 0) && (oldBuild || !sameAgain(step, attempt)),
		revise: mayBeSentBack(task, step),
		replan: plansWithoutGain(task) < CONTROL.plansWithoutGain && task.plans.filter(p => p.at >= (task.continued ?? '')).length < CONTROL.plansPerTask,
		block: true,
		abort: (task.plans.length > 1 || attempt.report?.kind === 'impossible') && !onlyDoubts(task, step, attempt)
	};
	return DECISIONS.filter(d => open[d]);
}

// ----- the reply of the Judge -----

export interface IJudgeReply {
	readonly causes: readonly { readonly cause: FailureCause; readonly why: string }[];
	readonly progress?: ProgressClass;
	readonly decision: Decision;
	readonly why: string;
	readonly evidence: readonly string[];
	readonly next: string;
	readonly wrongCases: readonly { readonly id: string; readonly why: string; readonly quote: string }[];
	/** revise: all lines of Expected as they must be, when Expected itself contradicts the request. */
	readonly expected?: readonly string[];
	readonly keep: boolean;
	readonly question: string;
}

/** The lines of Expected that the Judge writes anew (the same line said again is none): they need new test cases. */
export function correctedLines(reply: Pick<IJudgeReply, 'expected'>, step: IJobStep): string[] {
	const had = new Set(step.expected.map(plain));
	return (reply.expected ?? []).filter(e => plain(e) && !had.has(plain(e)));
}

/**
 * Expected after the Judge wrote lines of it anew. Only the lines whose tests it named as wrong give way: a line it left
 * out of its reply is still asked for.
 */
export function newExpected(reply: Pick<IJudgeReply, 'expected' | 'wrongCases'>, task: IJobTask, step: IJobStep): string[] {
	const had = new Map(step.expected.map(l => [plain(l), l]));
	const said = [...new Set((reply.expected ?? []).filter(l => plain(l)).map(l => had.get(plain(l)) ?? l))];
	const wrong = new Set(reply.wrongCases.map(w => caseNamed(task, step, w.id)?.covers));
	return [...said, ...step.expected.filter(l => !said.includes(l) && !wrong.has(l))];
}

/** The case a reply means with "C2", "S1/C2" or the whole id: one of this step, else one of an earlier step that ran again. */
export function caseNamed(task: IJobTask, step: IJobStep, name: string): IJobCase | undefined {
	const said = /\b(?:[\w.]+\/)*C\d+\b/i.exec(name)?.[0].toUpperCase();
	const cases = [step, ...task.steps].flatMap(countedCases);
	return said === undefined ? undefined : cases.find(c => c.id === said) ?? cases.find(c => c.id.endsWith(`/${said}`));
}

/** The output of a command says that the test itself is broken, not the work. */
export const BROKEN_TEST = /SyntaxError|syntax error|unexpected (?:token|EOF|end)|parse error|unmatched ['"(]|command not found|No such file or directory|can't open file|Cannot find (?:module|package)|mktemp: |mkdtemp failed|ModuleNotFoundError|ERR_MODULE_NOT_FOUND/i;

/** The line of an output that says so. */
export function brokenLine(output: string): string | undefined {
	return output.split('\n').find(l => BROKEN_TEST.test(l))?.trim().slice(0, 200);
}

/** It did not run, or it is broken itself: a new test, or one that said the same before the work began (else the work may be what is broken). */
function cannotRun(c: IJobCase, r: ICaseOutcome | undefined): boolean {
	if (isRead(c) || !r || (r.got !== 'fail' && r.got !== 'not_run')) {
		return false;
	}
	const line = r.got === 'fail' ? brokenLine(`${r.why ?? ''}\n${r.evidence ?? ''}`) : '';
	return line !== undefined && (!line || !c.before || !!c.before.why?.includes(line));
}

/** So few letters stand in every text. */
const SHORTEST_QUOTE = 4;

/** Why the way that was gone cannot be gone once more, for the model. */
const noRetry = (task: IJobTask, step: IJobStep, attempt: IJobAttempt) => ` "retry" is not open any more: ${!mayBeSentBack(task, step) ? `the step was sent back often enough` : sameAgain(step, attempt) ? 'it was sent back already, and exactly the same failed again' : `${withoutGain(step, attempt, 'none')} attempts in a row passed no new test`}. What you found still counts: put it into "why" and "next" of the decision you take.`;
const noContinue = (step: IJobStep, attempt: IJobAttempt) => attempt.report?.by !== 'checkpoint' ? '' : ` "continue" is not open any more: ${isUsedUp(step, attempt) ? `${withoutGain(step, attempt, 'each')} looks in a row brought nothing new, and the same way brings the same again` : 'every test that fails now failed at the look before too, with the same words'}.`;

/** What is wrong with a reply (empty: usable), for the model. `rules`: the rules of the host, a quote may come from there. */
export function judgeProblems(reply: IJudgeReply, job: IJob, task: IJobTask, step: IJobStep, attempt: IJobAttempt, allowed: readonly Decision[], rules = ''): string[] {
	if (!allowed.includes(reply.decision)) {
		return [`"decision" must be one of: ${allowed.join(', ')}.${reply.decision === 'retry' ? noRetry(task, step, attempt) : reply.decision === 'continue' ? noContinue(step, attempt) : ''}`];
	}
	const problems = reply.why ? [] : ['"why" is missing: say why you decide so.'];
	const asked = [job.request, rules, ...job.constraints, ...job.requirements.filter(r => task.serves.includes(r.id)).flatMap(r => [r.quote ?? '', ...r.doneWhen]), ...task.doneWhen].join('\n');
	const says = (text: string, quote: string) => plain(quote).length >= SHORTEST_QUOTE && quotedIn(quote, text);
	for (const { id, quote } of reply.wrongCases) {
		const c = caseNamed(task, step, id);
		if (!c) {
			problems.push(`There is no test case ${id}.`);
		} else if (!cannotRun(c, outcomeOf(attempt, c.id)) && !says([asked, ...step.expected, ...(step.calledLike ?? []), c.command ?? ''].join('\n'), quote)) {
			problems.push(`${id}: the quote is not in the request, in the step (Expected, Called like this) or in its command. A test case is wrong only when their words show it: copy them exactly. When there are none, take the case out of "wrong_cases" and decide without it (then "revise" is only right when another case or Expected is wrong).`);
		}
	}
	const { decision, next } = reply;
	const tried = decision === 'replan' && [...triedApproaches(task), ...task.steps.flatMap(s => s.attempts.map(a => a.judgment?.next ?? ''))].find(a => a && sameApproach(a, next));
	if ((decision === 'retry' || decision === 'replan') && !next) {
		problems.push('"next" is missing: say what must be done now.');
	} else if (tried) {
		problems.push(`"next" is nearly the same as what was tried already: "${tried}". Name a way of another kind, or take another decision.`);
	}
	if (decision === 'revise') {
		const corrected = correctedLines(reply, step).length > 0;
		if (corrected && !reply.wrongCases.some(w => says(asked, w.quote))) {
			problems.push('"expected" changes what the step asks for: this needs a quote of the request that shows it, in "wrong_cases".');
		} else if (!corrected && !reply.wrongCases.length) {
			const failed = resultsOf(step, attempt).filter(r => r.got === 'fail').map(r => r.id.slice(step.id.length + 1)).join(', ');
			problems.push(`"revise" says that a test case or Expected is wrong, and your reply names none. Is a test wrong: put it into "wrong_cases" as {"id":"<${failed ? `one of ${failed}` : 'its id'}>","why":"<what it tests wrongly>","quote":"<the words that show it>"}. Is the work wrong: take another decision (${allowed.filter(d => d !== 'revise').join(', ')}).`);
		}
	}
	if (decision === 'block' && attempt.report?.kind === 'user' && !reply.question) {
		problems.push('"question" is missing: ask the user what must be decided.');
	}
	if (decision === 'abort' && !reply.evidence.length) {
		problems.push('"evidence" is missing: name what proves that it cannot be done.');
	}
	if (decision === 'replan' && !reply.evidence.length && !reply.causes.some(c => c.why)) {
		problems.push('"evidence" is missing: name what shows that the old way does not work.');
	}
	return problems;
}

type JudgmentText = Pick<IJudgment, 'by' | 'progress' | 'decision' | 'why' | 'causes' | 'evidence' | 'next' | 'keep' | 'corrected'>;

const openIds = (step: IJobStep, attempt: IJobAttempt) => resultsOf(step, attempt).filter(r => r.got !== 'pass').map(r => r.id);

/** The judgment that counts: the tests correct the progress, and files are only put back when that is possible. */
export function judgmentOf(reply: IJudgeReply, step: IJobStep, attempt: IJobAttempt): JudgmentText {
	const progress = progressOf(step, attempt);
	const corrected: string[] = [];
	// ("no progress, again" is what the program counts, and whether the work can go on no test says)
	const measured = (p: ProgressClass) => p === 'stagnation' ? 'none' : p;
	if (reply.progress && reply.progress !== 'blocked' && progress !== 'blocked' && measured(reply.progress) !== measured(progress)) {
		corrected.push(`the Judge said "${progressWords(reply.progress)}", the tests show "${progressWords(progress)}"`);
	}
	// (revise tests the same work again: nothing is put back)
	const back = !reply.keep && reply.decision !== 'continue' && reply.decision !== 'revise' && attempt.files.length > 0;
	if (back && attempt.before === undefined) {
		corrected.push('the Judge wanted the files put back, but there is no copy of them from before this try');
	}
	const evidence = [...new Set([...reply.causes.map(c => c.why), ...reply.evidence].filter(e => e))];
	return {
		by: 'judge', progress, decision: reply.decision, why: reply.why, causes: [...new Set(reply.causes.map(c => c.cause))],
		evidence: evidence.length ? evidence : openIds(step, attempt),
		...(reply.next ? { next: reply.next } : {}),
		...(back && attempt.before !== undefined ? { keep: false } : {}),
		...(corrected.length ? { corrected: corrected.join('; ') } : {})
	};
}

/** The same way once more although it had brought nothing (heldTo): a step gets this once. */
function hadOneMore(step: IJobStep): boolean {
	// (as it was counted when it was decided: a look in between is a try only when the work was sent back after it)
	return step.attempts.some(a => a.judgment?.decision === 'retry' && withoutGain({ ...step, attempts: step.attempts.map(x => x === a ? { ...a, judgment: undefined } : x) }, a, 'none') >= CONTROL.attemptsWithoutGain);
}

/** The words that count for a decision the program had to correct. */
const WHAT_IT_FOUND_COUNTS = 'what it found counts';

/**
 * What counts when the Judge, asked again, still gives no reply that can be used as it is: a decision that is not open, or
 * a detail is missing (undefined: it does not say why, so there is nothing to go by). It read the work, the counting did
 * not, so what it found is never lost. The way it wants to go on is gone when that is open. It wants the work corrected
 * and names what was not tried: the step gets this one more try. Else another plan is made, from its reasons. That the work
 * goes on, or is taken as it is (AI-37), is never said in its name. (Seen in a
 * real run: twice "retry" with what was missing, and the program made a new plan with the words "The Judge gave no usable
 * answer"; once "revise" that named no test, and the program put the whole task aside.)
 */
export function heldTo(reply: IJudgeReply, task: IJobTask, step: IJobStep, attempt: IJobAttempt, allowed: readonly Decision[]): JudgmentText | undefined {
	// (what it named as the cause, or as the next thing to do, says why as well)
	const reason = reply.why || reply.causes.find(c => c.why)?.why || reply.next;
	if (!reason) {
		return undefined;
	}
	const wants = reply.decision;
	const open = allowed.includes(wants);
	const isNew = !!reply.next && !step.attempts.some(a => a.judgment?.next && sameApproach(a.judgment.next, reply.next));
	const goesOn = open && (wants === 'retry' || wants === 'replan' || (wants === 'continue' && isLook(attempt)));
	// (the same failed twice: with a new plan its new idea is tried, not in the same way once more)
	const oneMore = !goesOn && !(sameAgain(step, attempt) && allowed.includes('replan')) && !allowed.includes('retry') && (wants === 'retry' || wants === 'revise') && isNew && !hadOneMore(step) && mayBeSentBack(task, step);
	const other = fallbackJudgment(task, step, attempt, allowed.filter(d => d !== 'continue'), '');
	const decision = goesOn ? wants : oneMore ? 'retry' : other.decision;
	const next = reply.next || (decision === other.decision ? other.next ?? '' : '');
	const own = judgmentOf({ ...reply, why: reason, decision, next }, step, attempt);
	const why = !open ? oneMore ? 'the Judge stayed with "retry" after it was told that nothing new had passed: the step gets this one more try' : `the Judge stayed with "${wants}", which is not open here`
		: goesOn ? `something was missing in the reply of the Judge, ${WHAT_IT_FOUND_COUNTS}` : `the Judge said "${wants}", but not what that needs, so it is "${decision}": ${WHAT_IT_FOUND_COUNTS}`;
	return { ...own, corrected: [own.corrected, why].filter(x => x).join('; ') };
}

/**
 * What counts when the Judge gave nothing that could be used. `problem`: what was wrong, in a sentence. The program never
 * puts a task aside for that alone: when nothing else is open, the step gets one more try with what was said last. It takes
 * no step either of which something was not checked (AI-37): `allowed` without "continue" where that would take it.
 */
export function fallbackJudgment(task: IJobTask, step: IJobStep, attempt: IJobAttempt, allowed: readonly Decision[], problem: string): JudgmentText {
	const results = resultsOf(step, attempt);
	const failed = results.some(r => r.got === 'fail');
	// (at a look in between nobody said that it is done: what passes and nothing against it is no reason to go another way)
	const fine = isLook(attempt) && !failed && results.some(r => r.got === 'pass');
	const open = (['continue', 'retry', 'replan'] as const).find(d => allowed.includes(d) && (d !== 'continue' || fine));
	const decision = open ?? (hadOneMore(step) || !mayBeSentBack(task, step) ? allowed.includes('block') || !allowed.includes('abort') ? 'block' : 'abort' : 'retry');
	const last = open ? undefined : step.attempts.map(a => a.judgment?.next).filter(n => n).pop();
	const next = { continue: '', retry: last ?? (failed ? 'Correct what the failed tests show' : fine ? 'Finish what is missing and report the step' : 'Finish the step in another way than before'), replan: 'Take another way than before', block: '', abort: '' }[decision];
	return { by: 'program', progress: progressOf(step, attempt), decision, why: problem, causes: [], evidence: openIds(step, attempt), ...(next ? { next } : {}) };
}

// ----- the ways that were tried -----

/** The approaches of a task so far, oldest first, in words: what a plan did differently, the first one by its steps. */
export function triedApproaches(task: IJobTask): string[] {
	return task.plans.map(p => p.differs || task.steps.filter(s => s.v === p.v).map(s => s.title).join('; ') || task.title);
}

/** The words that say something: longer than 3 letters; of a script without spaces each pair of characters. */
function wordsOf(text: string): Set<string> {
	const t = text.normalize('NFKC').toLowerCase();
	const runs = (t.match(/(?:(?![\x00-\x7f])[\p{L}\p{N}])+/gu) ?? []).map(run => [...run]);
	return new Set([...(t.match(/[a-z0-9_]{4,}/g) ?? []), ...runs.flatMap(run => run.slice(1).map((c, i) => run[i] + c))]);
}

/**
 * Nearly the same words. Measured on replies of the Judge: the same way said again shares 0.13 to 0.86 of the words of the
 * longer text, really different ways for one step up to 0.46. So only a copy can be told by its words; that a way is not
 * tried for ever is what plansWithoutGain is for.
 */
const SAME_WORDS = 0.6;

export function sameApproach(a: string, b: string): boolean {
	const [x, y] = [wordsOf(a), wordsOf(b)];
	const both = [...x].filter(w => y.has(w)).length;
	return plain(a) === plain(b) || both > 0 && both / Math.max(x.size, y.size) >= SAME_WORDS;
}
