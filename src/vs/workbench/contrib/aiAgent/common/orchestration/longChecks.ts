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
 * notices. What the program can count is told, and the one who works judges it anew: is there a reason why the next run would
 * end differently? With one it goes on, without one it does first what does not need this. The program decides nothing.
 *
 * It is no fault to repair something in many runs: with fewer places that fail, or other ones, the work moves, and the count
 * begins anew. A run that gives no result (its time was over, nothing of its output was shown) does not move it. Told is it only
 * when it cost real time, for quick checks harm nobody. How a check is known again, and what failed in it: sameFailure.ts.
 */

/** From so many runs in a row on, when they took so long together. Told again at twice as much. `long`: a shorter run does not count. */
export const TOLD_AT = { runs: 4, ms: 10 * 60_000, long: 10_000 };
/** "node -e ..." alone is no check that is known again. */
const NO_NAME = /^(?:node|deno|bun|python[\d.]*|ruby|perl|php|bash|sh|zsh|pwsh|powershell)$/i;

/** What the one who works is told; `why`: the reason in a few words, for whoever follows the work. */
export interface IToldAnew { readonly text: string; readonly why: string }

/** What the program knows of the work so far. */
export interface IWorkNow {
	/** Since it began. */
	readonly ms: number;
	/** What nobody has begun, as far as it was said. */
	readonly open?: readonly string[];
}

interface ISeries {
	runs: number;
	ms: number;
	/** The fewest places a run failed at, as far as its output says it. */
	best?: number;
	/** Every place that failed in one of them, and in how many. */
	readonly places: Map<string, number>;
	/** What was changed since the first of them. */
	readonly changed: Set<string>;
	due: { readonly runs: number; readonly ms: number };
	told: number;
}

export class LongChecks {
	private readonly watch = new RunWatch();
	private readonly all = new Map<string, ISeries>();
	/** The commands in the background whose end was seen. */
	private readonly ended = new Set<string>();

	/** The result of a call. `tookMs`: with the time the user took to allow it; `changed`: the files that are different after it. Undefined: there is nothing to say. */
	result(no: number, tool: string, args: Record<string, unknown>, text: string, tookMs: number, changed: readonly string[], now?: () => IWorkNow): IToldAnew | undefined {
		const took = Number(/(?<!\\)"duration_ms"\s*:\s*(\d+)/.exec(text)?.[1] ?? tookMs);
		// (one that went on in the background counts when its end is seen, with the time it took)
		const id = typeof args.background_id === 'string' ? args.background_id.trim() : undefined;
		const isNews = id !== undefined && /(?<!\\)"exit_code"/.test(text) && !this.ended.has(id);
		const ms = isNews ? took : Math.min(tookMs, took);
		const command = isNews ? commandOf(text) : typeof args.command === 'string' ? args.command : '';
		if (isNews) {
			this.ended.add(id);
		}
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
		const goesOn = !isNews && /(?<!\\)"background_id"/.test(text);
		if (!check || ms < TOLD_AT.long || news?.passed || goesOn) {
			return undefined;
		}
		const { places, count } = failingPlaces(command, text, [check]);
		const had = this.all.get(check);
		const isFurther = had && (places.length > 0 && had.places.size > 0 && !places.some(p => had.places.has(p)) || count !== undefined && had.best !== undefined && count < had.best);
		const s: ISeries = had && !isFurther ? had : { runs: 0, ms: 0, places: new Map(), changed: new Set(work), due: TOLD_AT, told: 0 };
		this.all.set(check, s);
		s.runs++;
		s.ms += ms;
		s.best = count === undefined ? s.best : Math.min(count, s.best ?? count);
		places.forEach(p => s.places.set(p, (s.places.get(p) ?? 0) + 1));
		if (s.runs < s.due.runs || s.ms < s.due.ms) {
			return undefined;
		}
		s.due = { runs: s.runs * 2, ms: s.ms * 2 };
		const isAgain = s.told++ > 0;
		const say = (isAgain ? leaveIt : judgeAnew)(check, s, now?.());
		return { text: say, why: `${say.slice(0, say.indexOf(THAT_TOOK))}${isAgain ? '; told to leave it for now' : ''}` };
	}
}

const nameOf = (path: string) => path.split(/[\\/]/).pop() ?? path;

function commandOf(text: string): string {
	try {
		const { command } = JSON.parse(text) as Record<string, unknown>;
		return typeof command === 'string' ? command : '';
	} catch {
		return '';
	}
}

const minutes = (ms: number) => Math.round(ms / 60_000);

/** Ends the sentence that says why it is told. */
const THAT_TOOK = '. That took ';

/** What was counted. */
function facts(check: string, s: ISeries, now: IWorkNow | undefined): string[] {
	const most = [...s.places].sort((a, b) => b[1] - a[1]);
	const files = [...new Set([...s.changed].map(nameOf))];
	const list = (all: readonly string[], n: number) => `${all.slice(0, n).join(', ')}${all.length > n ? ` and ${all.length - n} more` : ''}`;
	return [
		`"${check}" did not pass ${s.runs} times in a row${THAT_TOOK}${minutes(s.ms)}${now ? ` of the ${Math.max(minutes(now.ms), minutes(s.ms))}` : ''} minutes${now ? ' of this work' : ''}.`,
		most.length ? `What failed: ${list(most.map(([p, n]) => `${cutMiddle(inOneLine([p]), 120)} (in ${n} of ${s.runs})`), 5)}.` : 'No run said what failed.',
		files.length ? `Changed in between: ${files.every(f => f === check) ? 'only the check itself, nothing of the work' : list(files, 5)}.` : 'Nothing was changed in between.',
		now?.open?.length ? `Not begun yet: ${list(now.open, 8)}.` : ''
	].filter(l => l);
}

const COME_BACK = 'When the rest is done, come back to it once. What is still open then goes into your answer as "not tried" or "not done, because it needs ...", never as done.';

/** The first time: the one who works judges it, with a reason that others can read. */
function judgeAnew(check: string, s: ISeries, now: IWorkNow | undefined): string {
	return [
		...facts(check, s, now),
		'Judge this anew before your next call, and write it down in the same reply, in a few lines:',
		'1. Did one of these runs bring you nearer? Where is the cause: in the work, in the check, or around them (this computer, a window, a service)? Which fact shows it?',
		'2. What will you change now, and why should the check get further with that?',
		'With a good reason, do it. Without one, stop here for now and go on with everything that does not need this:',
		'- The work is there and only could not be tried: what builds on it can go on.',
		'- The work itself is missing or wrong: leave what needs it.',
		COME_BACK
	].join('\n');
}

function leaveIt(check: string, s: ISeries, now: IWorkNow | undefined): string {
	return [...facts(check, s, now), `Leave it now, also when you have one more idea. Go on with what does not need it${now?.open?.length ? ', first with what is not begun yet' : ''}. ${COME_BACK}`].join('\n');
}
