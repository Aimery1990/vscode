/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { runLogDuration } from '../aiAgentRunLog.js';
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
 * begins anew. A run that gives no result (its time was over, nothing of its output was shown) does not move it. How each one
 * ended is not always seen here (its output may be in a file), so nothing says that they all failed. Told is it only when it cost
 * real time, for quick checks harm nobody. How a check is known again, and what failed in it: sameFailure.ts.
 *
 * AI-83: before that, already after the first run of such a check, it is told to repair with the part that shows the fault and to
 * keep the whole for the end. (Seen in a real run: one step of a window check did not work, and all twelve steps ran 13 times,
 * over three minutes each.) Which part that is only the one who works knows. It is told beside the result: nothing to stop for.
 */

/** From so many runs in a row on, when they took so long together. Told again at twice as much. `long`: a shorter run does not count. */
export const TOLD_AT = { runs: 4, ms: 10 * 60_000, long: 10_000 };
/** "node -e ..." alone is no check that is known again, nor is the end of a loop, what only keeps the output, or a commit. */
const NO_NAME = /^(?:(?:node|deno|bun|python[\d.]*|ruby|perl|php|bash|sh|zsh|pwsh|powershell|for|while|until|do|done|if|then|else|fi|esac)$|(?:tee|git)\b)/i;
/** "node check.mjs; jq .steps facts.json": what ran is the script. */
const IS_FILE = /\.\w+$/;

/** AI-83: a check that takes so long is not run as a whole for one repair. Told at these runs (one that takes less than half as long is a part, and does not count). */
const WHOLE = { long: 30_000, told: [1, 3, 6, 12, 24] };

/** What the one who works is told; `why`: the reason in a few words, for whoever follows the work. Without it, it only stands beside the result. */
export interface IToldAnew { readonly text: string; readonly why?: string }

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
	/** How often a check ran for its whole time, and how long that is. */
	private readonly whole = new Map<string, { runs: number; ms: number; readonly longest: number }>();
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
		const { outputs, masked } = readRunCommand(command);
		// (what a command changes without naming it is what it printed or made: no work)
		const work = changed.filter(f => !command || command.includes(nameOf(f)) && !outputs.some(o => isSameFile(plainPath(f), plainPath(o))));
		this.all.forEach(s => work.forEach(f => s.changed.add(f)));

		const checks = this.watch.checksOf(command).filter(c => !NO_NAME.test(c));
		const check = checks.filter(c => IS_FILE.test(c) && !/\s/.test(c)).at(-1) ?? checks.at(-1);
		const news = this.watch.result(no, tool, args, text);
		// (one that says nothing at all passed too, when nothing else can have ended with that 0)
		const isSilentPass = !masked && /(?<!\\)"exit_code"\s*:\s*0\b/.test(text);
		for (const c of news?.passed?.checks ?? (isSilentPass && check ? [check] : [])) {
			// ("node --check it.mjs" passes in no time: that is not the check)
			const s = this.all.get(c);
			if (s && !(command && ms < TOLD_AT.long && ms < s.ms / s.runs / 10)) {
				this.all.delete(c);
			}
		}
		const goesOn = !isNews && /(?<!\\)"background_id"/.test(text);
		if (!check || ms < TOLD_AT.long || goesOn) {
			return undefined;
		}
		const part = this.onlyThePart(check, ms);
		if (news?.passed || isSilentPass) {
			return part;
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
			return part;
		}
		s.due = { runs: s.runs * 2, ms: s.ms * 2 };
		const isAgain = s.told++ > 0;
		const say = (isAgain ? leaveIt : judgeAnew)(check, s, now?.());
		return { text: say, why: `${say.slice(0, say.indexOf(THAT_TOOK))}${isAgain ? '; told to leave it for now' : ''}` };
	}

	private onlyThePart(check: string, ms: number): IToldAnew | undefined {
		const had = this.whole.get(check);
		if (ms < WHOLE.long || had && ms < had.longest / 2) {
			return undefined;
		}
		const w = { runs: (had?.runs ?? 0) + 1, ms: (had?.ms ?? 0) + ms, longest: Math.max(ms, had?.longest ?? 0) };
		this.whole.set(check, w);
		if (!WHOLE.told.includes(w.runs)) {
			return undefined;
		}
		const how = 'an option of the check, one test, or a few lines of your own that do just this step and print its values';
		const only = `run only the part that shows it: ${how}. All of it runs once more at the end.`;
		const say = w.runs > 1 ? `ran ${w.runs} times now, ${runLogDuration(w.ms)} together. While you repair one thing, ${only}`
			: this.whole.size > 1 ? `took ${runLogDuration(ms)}. While you repair one thing, run only the part of it that shows it.`
				: `took ${runLogDuration(ms)}. Read each value it gave beside what was asked for: what it ended with does not show that. When a value is wrong, do not run all of it again while you repair that, ${only}`;
		return { text: `(AnyAgent note: "${check}" ${say})` };
	}
}

/** On a Mac /tmp is /private/tmp, and both names are told. */
const plainPath = (path: string) => path.replace(/^\/private(?=\/(?:tmp|var)\/)/, '');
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
		`"${check}" ran ${s.runs} times in a row, and it was not seen here that one of them passed${THAT_TOOK}${minutes(s.ms)}${now ? ` of the ${Math.max(minutes(now.ms), minutes(s.ms))}` : ''} minutes${now ? ' of this work' : ''}.`,
		most.length ? `What failed: ${list(most.map(([p, n]) => `${cutMiddle(inOneLine([p]), 120)} (in ${n} of ${s.runs})`), 5)}.` : 'What failed, if anything did, was not seen here.',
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
		'1. Did one of these runs pass, or bring you nearer? Where is the cause: in the work, in the check, or around them (this computer, a window, a service)? Which fact shows it?',
		'2. What will you change now, and why should the check get further with that?',
		'With a good reason, do it, and until it works run only the part of the check that shows it. Without one, stop here for now and go on with everything that does not need this:',
		'- The work is there and only could not be tried: what builds on it can go on.',
		'- The work itself is missing or wrong: leave what needs it.',
		COME_BACK
	].join('\n');
}

function leaveIt(check: string, s: ISeries, now: IWorkNow | undefined): string {
	return [...facts(check, s, now), `Leave it now, also when you have one more idea. Go on with what does not need it${now?.open?.length ? ', first with what is not begun yet' : ''}. ${COME_BACK}`].join('\n');
}
