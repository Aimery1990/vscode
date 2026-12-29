/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { posix } from '../../../../../base/common/path.js';
import { shownOf } from '../sameFailure.js';
import { ICheckCall } from './longChecks.js';
import { oneLine } from './textParts.js';

/*
 * AI-96: the work goes round and nothing fails. (Seen in a real run: a window check ran 20 times in 44 minutes, two minutes each,
 * and always ended with 0, for what it measured stood in a file that another command read. Before each of the last eight runs the
 * one who works broke the file and mended it again, so the very same code was tried.) What asks about failures saw none.
 *
 * So one fact is compared here that needs no failure and no exit code: before a check runs, all the files that were changed since its
 * last run are to the letter what they were then. When words were said again and again, or values that were spoken of stayed the same,
 * that is told with it. It brings no question of its own: in healthy work both are often so.
 *
 * It is a question with these facts in it, and nothing is refused: the same command sent again runs. The next one comes only after
 * two more rounds, then four, then eight. What is not known for certain is not asked about: a file whose content could not be read,
 * anything else that ran since then, a run that was ended before its end, a program that was built only now.
 */

/** After a question so many rounds without one, then twice as many. A round: the work was changed, and a check ran after it. */
const QUIET = 2;
/** A check that took less than this is quicker run than asked about. */
const LONG_MS = 10_000;
/** Of the words of the one who works: shorter ones ("Let me run the check again.") come in any work. */
const WORDS = 80;
/** So many named values are a measurement; "123 errors" or "42 passing" is none. */
const VALUES = 8;
/** So many of them are named in the question. */
const SHOWN = 5;
/** So many files are looked at. */
const MOST_FILES = 200;

/** "h": 216, 'visible': False, paused=0, "playing": [false, true]. */
const VALUE = /(?<![\w.-])["']?([A-Za-z_][\w.-]*)["']?\s*[:=]\s*(\[[^[\]{}]*\]|(?:true|false|null|none)\b|-?\d+(?:\.\d+)?(?![\w.:/-]))/gi;
/** What is another one in every run: "took", "load_ms", "startTime". A whole word: "items", "viewport" and "update" are none. */
const OF_THE_RUN = /(?:^|[_.-])(?:ms|took|elapsed|duration|(?:run|up)?time|date|timestamp|pid|port|seed)$|(?<=[a-z\d])(?:M[sS]|Took|Elapsed|Duration|Time|Date|Timestamp|P[iI][dD]|Port|Seed)$/;
const isOfTheRun = (name: string) => OF_THE_RUN.test(name) || OF_THE_RUN.test(name.toLowerCase());
/** What the one who works is asked; `why`: the reason in a few words, for whoever follows the work. */
export interface ICircle { readonly text: string; readonly why: string }

/** What a call was, as far as LongChecks could read it. */
export interface ICallMade {
	/** The files of the work that are different after it. */
	readonly work: readonly string[];
	/** The check it ran. */
	readonly check?: string;
	/** Something ended it before its end, or files were changed while it ran: it is no try. */
	readonly isCut?: boolean;
	/** The commands in it that made the program anew from its code. */
	readonly builds?: readonly string[];
	/** The command in the background that began, was waited for, or ended with it. */
	readonly background?: string;
	readonly goesOn?: boolean;
	/** It may have changed something else than these files: a program was started, something installed. */
	readonly isOther: boolean;
	/** What it printed can be compared: a check ran, or it only read something. */
	readonly isLook: boolean;
	readonly ms: number;
	/** The result as the model reads it. */
	readonly text: string;
	/** What the one who works said before it. */
	readonly words?: string;
}

/** What is known before a run. */
interface IRunNow {
	readonly check: string;
	readonly words: readonly string[];
	/** What was in the changed files; and how much had been changed then. */
	readonly sums: ReadonlyMap<string, string> | undefined;
	readonly changes: number;
	/** The builds since the last change. */
	readonly built: string;
	/** In so many runs before it the code was the same. */
	readonly times: number;
	/** It is known that the code is another one than in the last run. */
	readonly isNew: boolean;
}

interface ISameValues { readonly values: readonly INamedValue[]; readonly key: string; times: number; round: number }
interface INamedValue { readonly name: string; readonly value: string }

export class Circles {
	private round = 0;
	/** Something of the work was changed since the last check. */
	private isChanged = false;
	private changes = 0;
	/** The files of the work, each with its last change. */
	private readonly changedAt = new Map<string, number>();
	/** The builds since the last change; and whether there was one since the last check. */
	private built: string[] = [];
	private isBuiltSince = false;
	private next: IRunNow | undefined;
	/** The last check, when nothing else ran since then. */
	private last: IRunNow & { readonly ms: number } | undefined;
	/** The checks in the background. */
	private readonly begun = new Map<string, IRunNow>();
	private readonly values = new Map<string, ISameValues>();
	private readonly said = new Map<string, { times: number; round: number }>();
	private lastWords = '';
	private askedIn = -1;
	private quiet = { until: 0, rounds: QUIET };

	/** What has to be known of before a check runs: the files that were changed, and the places in which it differs from the last run. */
	filesOf(call: ICheckCall): readonly string[] {
		const places = this.last && otherPlaces(this.last.words, call);
		return this.changedAt.size > MOST_FILES ? [] : [...new Set([...this.changedAt.keys(), ...(places ?? []).flatMap(p => [p.before, p.now])])];
	}

	/** Before a check runs. `sums`: what is in `filesOf` now, by their contents; undefined: not known. */
	before(call: ICheckCall, sums: ReadonlyMap<string, string> | undefined): ICircle | undefined {
		const { last } = this;
		const built = [...new Set([...this.built, ...call.builds ?? []])].join('\n');
		// (another place for the results is no other call: the one of that run is there, and nothing is at the new one yet)
		const isSame = !!last && last.built === built && !(this.isBuiltSince && !built)
			&& !!otherPlaces(last.words, call)?.every(p => sums?.get(p.now) === '' && !!sums.get(p.before))
			&& [...this.changedAt].every(([f, at]) => at <= last.changes || isSum(sums?.get(f)) && sums?.get(f) === last.sums?.get(f));
		const isNew = !!last && [...this.changedAt].some(([f, at]) => at > last.changes && isSum(sums?.get(f)) && sums?.get(f) !== last.sums?.get(f));
		this.next = { check: call.check, words: call.words, sums, changes: this.changes, built, times: isSame ? last.times + 1 : 0, isNew };
		if (!isSame || last.changes === this.changes || last.ms < LONG_MS || this.askedIn === this.round || this.round < this.quiet.until) {
			return undefined;
		}
		this.quiet = { until: this.round + this.quiet.rounds, rounds: this.quiet.rounds * 2 };
		const files = [...this.changedAt].filter(([, at]) => at > last.changes).map(([f]) => nameOf(f));
		const why = `The changed files are to the letter as they were when "${call.check}" ran the last time`;
		return {
			why, text: circleText([
				`${why}: ${someOf(files, 4)}. What was changed in between cancels itself out, so this run would try the same once more.${last.times ? ` It ran ${last.times + 1} times with this code.` : ''}`,
				...this.alsoSame()
			])
		};
	}

	/** After a call ran. */
	result(call: ICallMade): void {
		const { check, background, goesOn } = call;
		const next = background !== undefined && check !== undefined ? this.begun.get(background) : this.next;
		this.next = undefined;
		if (call.isOther || check !== undefined) {
			// (what ran beside a check may have made it another one)
			this.begun.clear();
			this.last = undefined;
		}
		if (goesOn && background !== undefined && call.isOther && next) {
			this.begun.set(background, next);
		}
		if (check !== undefined) {
			this.round += this.isChanged ? 1 : 0;
			this.isChanged = this.isBuiltSince = false;
			if (next?.check === check && next.changes === this.changes && !call.isCut) {
				this.last = { ...next, ms: call.ms };
				if (next.isNew) {
					// (something else was tried: when it goes round after that, it is a new circle)
					this.quiet = { until: 0, rounds: QUIET };
				}
			}
		}
		this.note(oneLine(call.words ?? ''));
		if (call.work.length) {
			this.changes++;
			this.isChanged = true;
			this.built = [];
			call.work.forEach(f => this.changedAt.set(f, this.changes));
		}
		if (call.builds?.length) {
			this.built.push(...call.builds);
			this.isBuiltSince ||= check === undefined;
		}
		if (call.isLook) {
			this.look(shownOf(call.text));
		}
	}

	/** Something else was asked in this round: one question is enough for it. */
	askedOther(): void {
		this.askedIn = this.round;
	}

	private note(words: string): void {
		if (words.length < WORDS) {
			return;
		}
		this.lastWords = words;
		const had = this.said.get(words);
		if (had?.round !== this.round) {
			this.said.set(words, { times: (had?.times ?? 0) + 1, round: this.round });
		}
	}

	private look(shown: string): void {
		const values = valuesIn(shown);
		if (values.length < VALUES) {
			return;
		}
		const names = values.map(v => v.name).join('\n');
		const key = values.map(v => v.value).join('\n');
		const had = this.values.get(names);
		const isSame = had?.key === key;
		if (!isSame || had.round < this.round) {
			this.values.set(names, { values, key, times: isSame && had.round === this.round - 1 ? had.times + 1 : 1, round: this.round });
		}
	}

	/** What else is the same as in the rounds before. */
	private alsoSame(): string[] {
		// (of all that is read only the numbers that the one who works spoke of have to do with what it is about)
		const spoken = new Set(this.lastWords.match(/\d{2,}(?:\.\d+)?/g) ?? []);
		const [values] = [...this.values.values()].filter(v => v.times >= 2 && v.round === this.round)
			.map(v => ({ times: v.times, shown: [...new Set(v.values.filter(x => spoken.has(x.value)).map(x => `${x.name} ${x.value}`))] }))
			.filter(v => v.shown.length).sort((a, b) => b.times - a.times);
		const [words] = [...this.said].filter(([, s]) => s.times >= 2 && s.round === this.round).sort((a, b) => b[1].times - a[1].times);
		return [
			...(values ? [`After each of the last ${values.times} runs these values were the same: ${someOf(values.shown, SHOWN)}.`] : []),
			...(words ? [`You wrote the same words ${words[1].times} times, with changes and runs in between: "${oneLine(words[0], 240)}"`] : [])
		];
	}
}

function circleText(facts: readonly string[]): string {
	return [
		'Not started yet, and nothing else of this command line either. AnyAgent compared, and this is what it found:',
		...facts.map(f => `- ${f}`),
		'What is different this time that will change the result? Write the answer in one or two lines at the beginning of your next reply, and make your next call in the same reply.',
		'You decide. The same command sent again runs. What is still open at the end is told as open in your answer, never as done.'
	].join('\n');
}

/**
 * In what a call differs from an earlier one, when that is only the last name of a place ("OUT=results/run-2", then "OUT=results/done").
 * Undefined: something else is different, or nobody can say where that is. Whether it is a place for results, what is there tells.
 */
export function otherPlaces(before: readonly string[], { words, folder }: ICheckCall): readonly { readonly before: string; readonly now: string }[] | undefined {
	const at = words.flatMap((w, i) => w === before[i] ? [] : [i]);
	const isPlace = (i: number) => words[i].includes('/') && posix.dirname(words[i]) === posix.dirname(before[i]);
	if (before.length !== words.length || !at.every(isPlace) || at.length && !folder) {
		return undefined;
	}
	const whole = (w: string) => posix.resolve(folder ?? '/', w.replace(/^\w+=/, ''));
	return at.map(i => ({ before: whole(before[i]), now: whole(words[i]) }));
}

/** (testMemory.ts) '' is a file that is not there, 'folder' one nobody could say anything of. */
const isSum = (sum: string | undefined) => sum !== undefined && sum !== 'folder';

function valuesIn(shown: string): INamedValue[] {
	const all: INamedValue[] = [];
	for (const raw of shown.split(/\r?\n/)) {
		const line = raw.trim();
		const label = /^[A-Za-z_][\w.-]*(?=\s*[ {[:])/.exec(line)?.[0];
		for (const [, name, value] of line.matchAll(VALUE)) {
			if (!isOfTheRun(name)) {
				all.push({ name: label && label !== name ? `${label}.${name}` : name, value: oneLine(value, 60) });
			}
		}
	}
	return all;
}

const nameOf = (path: string) => path.split(/[\\/]/).pop() ?? path;
const someOf = (all: readonly string[], n: number) => `${all.slice(0, n).join(', ')}${all.length > n ? ` and ${all.length - n} more` : ''}`;
