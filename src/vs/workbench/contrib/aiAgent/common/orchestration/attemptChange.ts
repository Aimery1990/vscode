/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { ICaseOutcome, IJobAttempt, IJobStep, outcomeOf, whole } from './jobModel.js';

/*
 * UI-230: what is different in an attempt from the one before it, in one short line, and which results are the same. It is
 * compared with the last attempt that was tested, by the results alone; no model is asked.
 */

/** The beginning of what a test printed, without the names of temporary folders. gainOf() steers the engine with it; what is shown to the user compares all of the text: printedBy(). */
export const shownBy = (r: ICaseOutcome) => (whole(r).evidence || whole(r).why || '').replace(/(\/(?:T|tmp)\/)[^\s/'":]+/g, '$1').replace(/\s+/g, ' ').trim().slice(0, 200);

export interface IAttemptChange {
	/** The number of the attempt it is compared with: not always the one just before, which may have no tests. */
	readonly with: number;
	/** "Same 3 failures as attempt 3"; "2 newly passed, 1 still fails" */
	readonly line: string;
	/** The tests that came out as before; one that fails is never among them: it is always shown. */
	readonly same: ReadonlySet<string>;
}

/**
 * All that a test printed (what changed may stand far below a long list), without what is another text each time though
 * nothing changed: temporary folders and the numbered files in them, how long it took, the size of a removed folder.
 */
const printedBy = (r: ICaseOutcome) => (whole(r).evidence || whole(r).why || '')
	.replace(/(\/(?:T|tmp)\/)[^\s/'":]+/g, '$1')
	.replace(/(\/(?:T|tmp)\/(?:[^\s'":]*\/)?)\d+(\.\w+)/g, '$1$2')
	.replace(/\(\d+(?:\.\d+)?\s?[KMG]?B?\)(?= removed\b)/g, '')
	.replace(/\d+(?:\.\d+)?\s?(?:ms|s|sec|seconds?)\b/g, '')
	.replace(/\s+/g, ' ').trim();

const counted = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Undefined: there is nothing to compare with, or its tests are not all run. */
export function changeOf(step: IJobStep, attempt: IJobAttempt): IAttemptChange | undefined {
	const before = step.attempts.filter(a => a.n < attempt.n && a.check.length).at(-1);
	if (!before || !attempt.check.length || attempt.checking) {
		return undefined;
	}
	const caseOf = (id: string) => step.cases.find(c => c.id === id);
	// (who reads the work says the same in other words each time)
	const ran = (id: string) => ['command', 'file'].includes(caseOf(id)?.how ?? '');
	const now = attempt.check.map(r => ({ r, was: outcomeOf(before, r.id) }));
	const failed = now.filter(x => x.r.got === 'fail');
	const still = failed.filter(x => x.was?.got === 'fail');
	const otherwise = still.filter(x => ran(x.r.id) && printedBy(x.was!) !== printedBy(x.r)).length;
	// (a test that is new here, or could not run before, may have passed before the work)
	const broken = failed.filter(x => x.was?.got === 'pass' || !x.was && caseOf(x.r.id)?.before?.got === 'pass').length;
	const fails = failed.length - still.length - broken;
	const passed = now.filter(x => x.r.got === 'pass' && x.was && x.was.got !== 'pass').length;
	const added = now.filter(x => x.r.got === 'pass' && !x.was).length;
	const lost = now.filter(x => x.r.got !== 'pass' && x.r.got !== 'fail' && x.was && x.was.got !== x.r.got).length;
	const same = new Set(now.filter(x => x.r.got !== 'fail' && x.was?.got === x.r.got).map(x => x.r.id));
	const only = !broken && !fails && !passed && !added && !lost;
	const parts = [
		broken ? `${broken} worked before and ${broken === 1 ? 'fails' : 'fail'} now` : '',
		passed ? `${passed} newly passed` : '',
		still.length ? `${still.length} still ${still.length === 1 ? 'fails' : 'fail'}${!otherwise ? '' : otherwise === still.length ? ' in another way' : `, ${otherwise} in another way`}` : '',
		fails ? counted(fails, 'more fails', 'more fail') : '',
		added ? counted(added, 'new test passed', 'new tests passed') : '',
		lost ? `${lost} could not be judged now` : ''
	].filter(x => x);
	const line = only && still.length && !otherwise ? `Same ${still.length === 1 ? 'failure' : `${still.length} failures`} as attempt ${before.n}`
		: !parts.length ? `Same results as attempt ${before.n}` : parts.join(', ');
	return { with: before.n, line, same };
}
