/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { STOPPED_REPEATING } from '../approachChange.js';
import { caseInWords, faultIn, withoutPlaces } from './caseWords.js';
import { plain } from './jobGraph.js';
import { CaseResult, countedCases, IJob, IJobCase, IJobRequirement, outcomeOf } from './jobModel.js';
import { triedIn } from './jobStages.js';
import { taskStateWords } from './jobText.js';
import { oneLine } from './textParts.js';

/*
 * AI-86: a run of one AI that fails says clearly what failed: what the user asked for that does not work, what nobody could
 * check, and what he can do now. In his own points, without places in the code, and each thing once. (Seen: fifty lines that
 * all began with the whole goal, and under them the place of a fault that was not there any more.) Everything is worked out from
 * the saved job, so a card can draw it from there, for older runs too; the error itself stays below it as it was.
 */

/** What every work is looked at for, although nobody asks for it. */
export const NOTHING_ELSE = 'Nothing else is wrong';
export const AS_EVER = 'Everything else is as before';
export const DATA_STAYS = 'The data of the user is still his';
/** Before the reason of the check why it could not try something: the user may have to put that right first. */
export const COULD_NOT = 'could not be tried: ';
/** Said once, when the first command is refused that changes something. */
export const NO_COMMANDS = 'Run commands is off for this card, and a command that changes something was not allowed. So this run cannot build, test or commit anything. Switch Run commands on in the card to have that done.';
export const ONLY_READ = 'The finished work was only read and not tried: Run commands is off for this card';
/** What the AI said stands under it in the answer of a run that failed. */
export const SAID_LAST = 'What the AI said last (the check did not confirm it):';

/** `text`: what has to be true. `why`: what comes out instead, or why nobody could tell; none: it was just not tried. */
/** `isAgain`: it went back to the AI, and failed again. */
export interface IOutcomeCase { readonly id: string; readonly text: string; readonly why?: string; readonly isAgain?: boolean }
/** `isAsked`: the user asked for it. `of`: how many cases the point has. */
export interface IOutcomePoint { readonly id: string; readonly title: string; readonly isAsked: boolean; readonly of: number; readonly cases: readonly IOutcomeCase[] }
export interface IRunOutcome {
	/** One or two short sentences, with the numbers. */
	readonly head: string;
	readonly broken: readonly IOutcomePoint[];
	readonly unchecked: readonly IOutcomePoint[];
	/** Why nobody could check the work as a whole. */
	readonly note?: string;
	/** Why the AI did not go on, when it was stopped. */
	readonly stopped?: string;
	/** What was in the way of the check, in its words. */
	readonly missing: readonly string[];
	/** The card does not let the AI run commands. */
	readonly isWithoutCommands?: boolean;
	/** Everything the user asked for works. */
	readonly isAllRight?: boolean;
}

export const isCaseOf = (c: IJobCase, r: IJobRequirement) => {
	const words = r.quote ?? r.title;
	// (older runs have only the beginning of a long point)
	return c.covers === oneLine(words) || c.covers === oneLine(words, 300);
};

/** Undefined: it is no run of one AI, or it did not begin. */
export function runOutcome(job: IJob): IRunOutcome | undefined {
	const [task] = job.tasks;
	const step = task?.steps[0];
	if (!job.oneAi || !step) {
		return undefined;
	}
	const asked = job.requirements.filter(r => r.state !== 'dropped' && !isOwn(r));
	// (as on the card: of each case the last time it was tried counts, and what was never tried is not checked)
	const resultOf = (c: IJobCase) => outcomeOf(triedIn(step, c.id), c.id);
	const points = (is: (got: CaseResult) => boolean) => job.requirements.filter(r => r.state !== 'dropped').flatMap((r): IOutcomePoint[] => {
		const all = countedCases(step).filter(c => isCaseOf(c, r));
		const cases = all.flatMap((c): IOutcomeCase[] => {
			const got = resultOf(c);
			const { text, why } = caseInWords(faultIn(c.what) === undefined ? c.what : withoutPlaces(c.what), got?.got ?? 'not_run', got?.why && withoutPlaces(got.why));
			const isAgain = got?.got === 'fail' && step.attempts.filter(a => outcomeOf(a, c.id)?.got === 'fail').length > 1;
			return is(got?.got ?? 'not_run') ? [{ id: c.id, text, ...(why ? { why } : {}), ...(isAgain ? { isAgain } : {}) }] : [];
		});
		// (no case says anything of it: its own state does)
		const isWrong = r.state === 'not_met' || r.state === 'partly';
		if (!all.length && isWrong && is('fail')) {
			const missing = r.missing ?? r.title;
			cases.push({ id: r.id, text: withoutPlaces(faultIn(missing) ?? missing) });
		}
		const isUntold = !all.length && !isWrong && !isOwn(r) && r.state !== 'met' && is('not_run');
		return cases.length || isUntold ? [{ id: r.id, title: (r.quote ?? r.title).trim(), isAsked: !isOwn(r), of: all.length, cases }] : [];
	});
	const [broken, unchecked] = [points(got => got === 'fail'), points(got => got !== 'fail' && got !== 'pass')];
	const [wrong, open] = [broken, unchecked].map(all => all.filter(p => p.isAsked));
	const beside = broken.filter(p => !p.isAsked).reduce((n, p) => n + p.cases.length, 0);
	const more = open.filter(p => !wrong.some(b => b.id === p.id));
	const why = task.state === 'completed' ? undefined : taskStateWords(task).why;
	const note = step.state === 'unproven' ? step.stateWhy : undefined;
	const others = `${beside} other ${beside === 1 ? 'thing is' : 'things are'} wrong now.`;
	const unseen = more.every(p => p.cases.length >= p.of) ? 'could not be checked' : 'could not be checked completely';
	const of = `of the ${asked.length} things you asked for`;
	const one = asked.length === 1;
	const isPart = wrong.every(p => p.cases.length < p.of);
	const [only] = wrong;
	const unsaid = open.find(p => p.id === only?.id)?.cases.length;
	const doesNot = one ? `What you asked for does not work${isPart ? ` completely: ${only?.cases.length} of ${only?.of} cases ${only?.cases.length === 1 ? 'is' : 'are'} wrong${unsaid ? `, and ${unsaid} could not be checked` : ''}` : ''}.`
		: `${wrong.length} ${of} ${wrong.length === 1 ? 'does' : 'do'} not work${isPart ? ' completely' : ''}${more.length ? `, and ${more.length} ${unseen}` : ''}.`;
	const isAllRight = task.state === 'completed' && !note && asked.length > 0 && !wrong.length && !more.length;
	const head = [
		task.state === 'completed' ? '' : `The work is not finished${why ? `: ${withoutPlaces(why).replace(/[.\s]+$/, '')}` : ''}.`,
		wrong.length ? doesNot : more.length ? one ? `What you asked for ${unseen}.` : `${more.length} ${of} ${unseen}.` : '',
		// (its own faults are not what the user asked for: he must not think that his wish failed)
		!beside ? '' : isAllRight ? `Everything you asked for works, but ${others}` : others
	].filter(x => x).join(' ');
	const missing = [...new Set(countedCases(step).flatMap(c => { const said = resultOf(c); return said?.got === 'not_run' && said.why?.startsWith(COULD_NOT) ? [withoutPlaces(said.why.slice(COULD_NOT.length))] : []; }))].filter(x => x);
	const isWithoutCommands = note === ONLY_READ || job.notes.some(n => n.text === NO_COMMANDS && n.at >= (job.begun ?? ''));
	const isStopped = job.notes.some(n => n.text === STOPPED_REPEATING && n.at >= (job.begun ?? ''));
	return { head, broken, unchecked, missing, ...(note ? { note } : {}), ...(isStopped ? { stopped: STOPPED_REPEATING } : {}), ...(isWithoutCommands ? { isWithoutCommands } : {}), ...(isAllRight ? { isAllRight } : {}) };
}

const isOwn = (r: IJobRequirement) => [NOTHING_ELSE, AS_EVER, DATA_STAYS].includes(r.quote ?? r.title);

/** So many cases are named one by one; of more, the first of each point. */
const NAMED = { all: 12, each: 2 };
const CASE_CHARS = 400;
/** Each shortened for itself: what is long must not hide why, and that it was not tried. */
function lineOf({ text, why }: IOutcomeCase): string {
	const isLong = why !== undefined && text.length + why.length > CASE_CHARS;
	return why === undefined ? oneLine(text, CASE_CHARS) : isLong ? `${oneLine(text, Math.max(CASE_CHARS / 2, CASE_CHARS - why.length))}: ${oneLine(why, Math.max(CASE_CHARS / 2, CASE_CHARS - text.length))}` : oneLine(`${text}: ${why}`);
}

function linesOf(points: readonly IOutcomePoint[]): string[] {
	const isLong = points.reduce((n, p) => n + p.cases.length, 0) > NAMED.all;
	return points.flatMap(({ title, cases, isAsked, of }) => {
		const lines = (isLong ? cases.slice(0, NAMED.each) : cases).map(lineOf);
		const more = cases.length - lines.length;
		// (what nobody asked for needs no heading of its own; one case that says the same as the point stands for both)
		return !isAsked && !more || cases.length === 1 && plain(cases[0].text).includes(plain(title)) ? lines.map(l => `- ${l}`) : [`- ${oneLine(title, 200)}${cases.length < of ? ` (${cases.length} of ${of} cases)` : ''}`, ...lines.map(l => `  - ${l}`), ...(more ? [`  - and ${more} more`] : [])];
	});
}

/** The first thing the user reads of a run that failed. */
export function outcomeText({ head, broken, unchecked, note, stopped, isAllRight }: IRunOutcome): string {
	const part = (title: string, lines: readonly string[]) => lines.length ? `${title}:\n${lines.join('\n')}` : '';
	return [
		// (right under it, in the same part: the page keeps the first part in sight and lets the middle ones scroll)
		[isAllRight ? head : `Failed. ${head}`.trim(), ...(stopped ? [stopped] : [])].join('\n'),
		part('Does not work', linesOf(broken.filter(p => p.isAsked))),
		part('Also wrong now', linesOf(broken.filter(p => !p.isAsked))),
		part('Not checked', [...(note ? [`- ${note}`] : []), ...linesOf(unchecked)])
	].filter(x => x).join('\n\n');
}

/** So many things that were in the way are named. */
const MISSING = 2;
const quoted = (all: readonly string[], chars: number) => `${all.slice(0, MISSING).map(x => oneLine(x, chars).replace(/[.\s]+$/, '')).join('; ')}${all.length > MISSING ? ` (and ${all.length - MISSING} more, see the list)` : ''}`;

/**
 * What the user can do. Continue alone is named only when nothing of his is missing; else that is named. `isSaved`: Continue
 * can go on from there. `notAllowed`: what the AI asked to do and nobody answered.
 */
export function nextStep({ broken, note, missing, isWithoutCommands }: IRunOutcome, isSaved: boolean, notAllowed: readonly string[] = []): string {
	const goOn = isSaved ? 'press Continue' : 'press Run to start again';
	const first = notAllowed.length ? `allow what the AI asked for and nobody answered (${quoted(notAllowed, 120)}), then ${goOn}.`
		: isWithoutCommands ? `switch Run commands on in the card, then ${goOn}. Without it the AI can build and test nothing.`
			: note ? `the check of the work did not come to its end (the reason stands under "Not checked"). Put that right, then ${goOn}.`
				: missing.length ? `this was in the way of the check: ${quoted(missing, 160)}. Put that right if you can, then ${goOn}.`
					: `${goOn}${isSaved ? ', and the AI goes on with what is listed here' : ''}.`;
	const again = broken.flatMap(p => p.cases.filter(c => c.isAgain));
	const twice = again.length ? ` ${again.length === 1 ? `"${oneLine(again[0].text, 160)}"` : `${again.length} of the cases that do not work`} failed again after the AI went over it once more: read in its answer what it says of it, or change the request and say more exactly what has to come out.` : '';
	return `What to do next: ${first}${twice} The answer of the AI and what it did are below.`;
}
