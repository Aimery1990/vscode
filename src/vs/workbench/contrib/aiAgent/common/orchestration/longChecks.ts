/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { isSameFile } from '../fileProgress.js';
import { failingPlaces, readRunCommand, RunWatch } from '../sameFailure.js';
import { cutMiddle, inOneLine } from './textParts.js';

/*
 * AI-68: a check that takes long fails again and again, and the one who works does nothing else any more. (Seen in a real run:
 * 21 runs of one check script in 94 minutes, the same three places failed nearly every time, and all that was changed in
 * between was the script. Most of what was asked for had not been begun.) Each single run looks like work, so nobody else
 * notices. What the program can count is told, and what to do first instead; it decides nothing.
 *
 * It is no fault to repair something in many runs: with fewer places that fail, or other ones, the work moves, and the count
 * begins anew. A run that gives no result (its time was over, nothing of its output was shown) does not move it. Told is it only
 * when it cost real time, for quick checks harm nobody. How a check is known again, and what failed in it: sameFailure.ts.
 */

/** From so many runs in a row on, when they took so long together. Told again at twice as much. `long`: a shorter run does not count. */
export const TOLD_AT = { runs: 4, ms: 10 * 60_000, long: 10_000 };
/** "node -e ..." alone is no check that is known again. */
const NO_NAME = /^(?:node|deno|bun|python[\d.]*|ruby|perl|php|bash|sh|zsh|pwsh|powershell)$/i;

interface ISeries {
	runs: number;
	ms: number;
	/** The fewest places a run failed at, as far as its output says it. */
	best?: number;
	/** Every place that failed in one of them. */
	readonly places: Set<string>;
	last: readonly string[];
	/** What was changed since the first of them. */
	readonly changed: Set<string>;
	due: { readonly runs: number; readonly ms: number };
	told: number;
}

export class LongChecks {
	private readonly watch = new RunWatch();
	private readonly all = new Map<string, ISeries>();

	/** The result of a call. `tookMs`: with the time the user took to allow it; `changed`: the files that are different after it. Undefined: there is nothing to say. */
	result(no: number, tool: string, args: Record<string, unknown>, text: string, tookMs: number, changed: readonly string[]): string | undefined {
		const ms = Math.min(tookMs, Number(/(?<!\\)"duration_ms"\s*:\s*(\d+)/.exec(text)?.[1] ?? tookMs));
		const command = typeof args.command === 'string' ? args.command : '';
		const { outputs } = readRunCommand(command);
		// (what a command changes without naming it is what it printed or made: no work)
		const work = changed.filter(f => !command || command.includes(nameOf(f)) && !outputs.some(o => isSameFile(f, o)));
		this.all.forEach(s => work.forEach(f => s.changed.add(f)));

		const check = this.watch.checksOf(command).filter(c => !NO_NAME.test(c)).at(-1);
		const news = this.watch.result(no, tool, args, text);
		for (const c of news?.passed?.checks ?? []) {
			// ("node --check it.mjs" passes in no time: that is not the check)
			const s = this.all.get(c);
			if (s && !(command && ms < TOLD_AT.long && ms < s.ms / s.runs / 10)) {
				this.all.delete(c);
			}
		}
		if (!check || ms < TOLD_AT.long || news?.passed) {
			return undefined;
		}
		const { places, count } = failingPlaces(command, text, [check]);
		const had = this.all.get(check);
		const isFurther = had && (places.length > 0 && had.places.size > 0 && !places.some(p => had.places.has(p)) || count !== undefined && had.best !== undefined && count < had.best);
		const s: ISeries = had && !isFurther ? had : { runs: 0, ms: 0, places: new Set(), last: [], changed: new Set(work), due: TOLD_AT, told: 0 };
		this.all.set(check, s);
		s.runs++;
		s.ms += ms;
		s.best = count === undefined ? s.best : Math.min(count, s.best ?? count);
		places.forEach(p => s.places.add(p));
		s.last = places.length ? places : s.last;
		if (s.runs < s.due.runs || s.ms < s.due.ms) {
			return undefined;
		}
		s.due = { runs: s.runs * 2, ms: s.ms * 2 };
		return this.says(check, s, !!s.told++);
	}

	private says(check: string, s: ISeries, again: boolean): string {
		const only = s.changed.size > 0 && [...s.changed].every(f => nameOf(f) === check);
		return [
			`"${check}" did not pass ${s.runs} times in a row now, ${Math.round(s.ms / 60_000)} minutes in all, and it does not get further.${s.last.length ? ` What fails: ${cutMiddle(inOneLine(s.last), 400)}.` : ''}${only ? ' In between only the check itself was changed, nothing of the work.' : ''}`,
			`${again ? 'Leave it now.' : 'Do not run it again with one more small change.'} First do everything else that was asked for and is still open. After that look at one of these places alone, with something that takes seconds, or see it in another way. When that does not work either, say in your answer that it was not tried, and why.`
		].join('\n');
	}
}

const nameOf = (path: string) => path.split(/[\\/]/).pop() ?? path;
