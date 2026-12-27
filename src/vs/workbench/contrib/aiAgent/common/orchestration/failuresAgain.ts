/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { RunWatch, TEST_TITLE } from '../sameFailure.js';

/*
 * AI-44: whether the work goes round. A worker changes something, runs its check, and the same thing fails as before the
 * change. (Seen in a real run: one check script ran 13 times in 40 minutes, each time after another change of the script or
 * of the work. The way was given up after the third look at it.) That it takes many turns says nothing: in the same run 31 of
 * 33 looks that came after a number of turns ended with "go on".
 *
 * What counts are the lines that say what failed, not the exit code: "node check.mjs > out.txt; echo done" ends well, whatever
 * the script found. How to read a run and its output is in sameFailure.ts. It is the same failure when the same tests fail as
 * before, no more and no fewer: with one test less the work moves, and most test programs print some lines at every failure
 * ("make: *** [test] Error 1"), whichever test it was.
 */

/** So many times the same failure came, each time after a change, before the work is looked at. */
export const SAME_FAILURE_AT = 4;
/** The same for a check that ends with a fault each time, whatever fails in it: something else each time can also be a way forward. */
export const SAME_CHECK_AT = 6;

/** "3 failed, 2 passed" says how many, not what. */
const ONLY_COUNTS = /^\W*(?:[a-z]*\W*)?(?:#|\d+) (?:passing|passed|failing|failed|failures?|errors?|checks?|tests?|problems?)\b|\bwith (?:#|\d+) (?:errors?|problems?)\b/i;
/** What stands behind the name of a test is what was measured this time: "FAIL the page grows - widths 234 -> 327". */
const MEASURED = /\s+(?:\u2014|\u2013|--?|::|=>|->)\s.*$/;
/** The line names the test that failed. */
const NAMES_IT = /^\W*(?:failed|fail)\b.*\w/i;

interface ISeen {
	/** How many runs showed it, each after a change since the one before. */
	times: number;
	/** The changes that were made when it was seen last. */
	at: number;
	/** From so many times on it is told. */
	due: number;
	/** So often at least it has to come once more after it was told. */
	readonly step: number;
	readonly says: string;
	/** The checks it came from. */
	readonly checks: Set<string>;
}

/** The failures in the runs of one step. */
export class FailuresAgain {
	private readonly watch = new RunWatch();
	private readonly seen = new Map<string, ISeen>();
	private changes = 0;

	/** Files were changed. */
	changed(): void {
		this.changes++;
	}

	/** The result of a call: a run, or a look at what a run in the background printed. */
	result(no: number, tool: string, args: Record<string, unknown>, text: string): void {
		const news = this.watch.result(no, tool, args, text);
		if (news?.passed) {
			// (the same words also come when all is well)
			news.passed.plain.forEach(l => this.watch.noise.add(l));
			this.seen.forEach((s, key) => news.passed!.checks.some(c => s.checks.has(c)) && this.seen.delete(key));
		}
		const checks = news?.failed?.checks ?? news?.unsaid?.checks ?? [];
		checks.forEach(c => this.count(`check ${c}`, SAME_CHECK_AT, `${c} ended with a fault`, [c]));
		const failure = news?.failed?.failure;
		if (failure) {
			const all = failure.kind !== 'message' ? [failure.line] : failure.key.split('\n').filter(l => !ONLY_COUNTS.test(l));
			const named = all.filter(l => TEST_TITLE.test(l) || NAMES_IT.test(l));
			const lines = [...new Set((named.length ? named : all).map(l => l.replace(/^not ok \d+ - /, 'not ok ').replace(MEASURED, '')).filter(l => l.length > 3))];
			if (lines.length) {
				this.count(lines.join('\n'), SAME_FAILURE_AT, lines.slice(0, 3).map(l => l.slice(0, 300)).join('; '), checks);
			}
		}
	}

	private count(key: string, step: number, says: string, checks: readonly string[]): void {
		const had = this.seen.get(key);
		if (!had) {
			this.seen.set(key, { times: 1, at: this.changes, due: step, step, says, checks: new Set(checks) });
			return;
		}
		checks.forEach(c => had.checks.add(c));
		if (had.at < this.changes) {
			had.times++;
			had.at = this.changes;
		}
	}

	/**
	 * What came back again and again, as the end of "It is looked at now, because ". Told once: afterwards it has to come twice as
	 * often. (It may have nothing to do with the work: a message the program always prints.)
	 */
	take(): string | undefined {
		const back = [...this.seen.values()].filter(s => s.times >= s.due).sort((a, b) => a.step - b.step || b.times - a.times);
		if (!back.length) {
			return undefined;
		}
		// (one look is about everything that came up to now)
		this.seen.forEach(s => { s.due = Math.max(s.due, s.times * 2, s.times + s.step); });
		const { times, step } = back[0];
		const what = back.filter(s => s.step === step).slice(0, 3).map(s => s.says).join('; ');
		return step === SAME_CHECK_AT ? `${what} ${times} times, each time after another change` : `the same failure came ${times} times, each time after another change: ${what}`;
	}
}
