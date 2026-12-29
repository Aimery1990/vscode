/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { runLogDuration } from '../aiAgentRunLog.js';
import { classifyCommand } from '../commandKind.js';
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
 * It was read, and after the next change the whole ran again all the same. So before that it is asked, once for each whole run:
 * what do you want to see from it now? Sent again, it runs. Only for a script of its own that is called in the very same way: a
 * build, an install or a server has no steps, and with other arguments it may be the part.
 */

/** From so many runs in a row on, when they took so long together. Told again at twice as much. `long`: a shorter run does not count. */
export const TOLD_AT = { runs: 4, ms: 10 * 60_000, long: 10_000 };
/** "node -e ..." alone is no check that is known again, nor is the end of a loop, what only keeps the output, or a commit. */
const NO_NAME = /^(?:(?:node|deno|bun|python[\d.]*|ruby|perl|php|bash|sh|zsh|pwsh|powershell|for|while|until|do|done|if|then|else|fi|esac)$|(?:tee|git)\b)/i;
/** "node check.mjs; jq .steps facts.json": what ran is the script. */
const IS_FILE = /\.\w+$/;
/** AI-83: "node check.mjs", "timeout 600 ./check.sh": the script itself is the program. ("npx eslint check.mjs" and "node --check check.mjs" only read it.) */
const RUNS_IT = /^(?:node|deno|bun|tsx|ts-node|python[\d.]*|ruby|perl|php|bash|sh|zsh|lua|pwsh|powershell)$/i;
const STARTS_IT = /^(?:\w+=.*|env|nohup|time|g?timeout|nice|caffeinate|command|exec|xvfb-run|-.*|[\d.]+[smh]?)$/;
const READS_IT = /^(?:-c|-n|-m|-e|-p|--check|--test)$/;
/** What waits, or puts another file in the place of one. */
const NO_PART_OF_A_CHECK = /^(?:sleep|wait|until|while|for|do|cp|mv|ln)$/;

/** AI-83: a few lines that try the work without a file for them: "node -e ...", "python3 - <<EOF". What takes less time than this only reads a value. */
const OWN_LINES = { by: /^(?:node|deno|bun|tsx|python[\d.]*|ruby|php)$/i, ms: 3000 };

/** AI-83: a check that takes so long is not run as a whole for one repair. Told at these runs (one that takes less than half as long is a part, and does not count). `asked`: from this time on it is worth a question. */
const WHOLE = { long: 30_000, told: [1, 3, 6, 12, 24], asked: 60_000 };

/** What the one who works is told; `why`: the reason in a few words, for whoever follows the work. Without it, it only stands beside the result. */
export interface IToldAnew { readonly text: string; readonly why?: string }

/** What the program knows of the work so far. */
export interface IWorkNow {
	/** Since it began. */
	readonly ms: number;
	/** What nobody has begun, as far as it was said. */
	readonly open?: readonly string[];
}

/** AI-83: how a script ran the last time, called in the very same way. */
interface ILastRun {
	readonly check: string;
	/** Those that took long. */
	runs: number;
	/** The last one; 0: none has ended, somebody stopped it, or nobody knows how long the script alone took. */
	ms: number;
	/** The work is not the same any more as when it began. */
	isChanged: boolean;
	/** Only a part of the check, or a short script or a few lines of its own, ran since that change. */
	isPartSeen: boolean;
	/** Whether all of it is needed. */
	isAsked: boolean;
	/** How often in a row the same was simply sent again: there is no part of it. */
	inVain: number;
}

/** `key`: with everything that may make it do something else. `beside`: what else runs in the line. */
interface ICall { readonly key: string; readonly check: string; readonly beside: readonly string[] }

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
	private readonly last = new Map<string, ILastRun>();
	/** The files that were written or changed as work, by their names, and the short scripts of these that ran. */
	private readonly written = new Set<string>();
	private ownScript: { readonly name: string; readonly ms: number } | undefined;
	/** How long everything else took that ran alone in its line. */
	private readonly alone = new Map<string, number>();
	/** The commands in the background: how each was called, and whose end was seen. */
	private readonly calls = new Map<string, ICall | undefined>();
	private readonly ended = new Set<string>();

	/**
	 * AI-83: before a command is started. What it is answered instead when it would run all of a check once more that took long,
	 * and something was changed since. Undefined: it starts. That is so too when the same is sent again.
	 */
	before(command: string, cwd?: unknown): string | undefined {
		const call = this.callOf(command, cwd);
		const r = call && this.last.get(call.key);
		// (a call that takes clearly less time than another one of the same check is the part)
		if (!r || r.isAsked || !r.isChanged || r.isPartSeen || r.inVain > 1 || r.ms < Math.max(WHOLE.asked, ...[...this.last.values()].map(o => o.check === r.check ? o.ms * 0.8 : 0))) {
			return undefined;
		}
		r.isAsked = true;
		const took = runLogDuration(r.ms);
		const own = this.ownScript && this.ownScript.name !== r.check && `, like "${this.ownScript.name}" (${runLogDuration(this.ownScript.ms)}) before`;
		return `Not started yet, and nothing else of this command line either: it is the whole check once more ("${r.check}", ${took}, run ${r.runs + 1}). What do you want to see from it now? If it is one step, see only that: add an option to the check that runs just this step (a few lines, and from then on each try takes seconds, not ${took}), or use a short script of your own${own || ''}. Only when everything is repaired and all steps have to be seen, or when the step cannot run alone, send the same command again, with the reason in one line. Then it runs.`;
	}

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
		const { masked } = readRunCommand(command);
		// (what a command changes without naming it is what it printed or made: no work)
		const by = command || (id !== undefined ? commandOf(text) : '');
		const { outputs } = readRunCommand(by);
		const work = changed.filter(f => !by || by.includes(nameOf(f)) && !outputs.some(o => isSameFile(plainPath(f), plainPath(o))));
		this.all.forEach(s => work.forEach(f => s.changed.add(f)));

		const check = this.checkOf(command);
		const goesOn = !isNews && /(?<!\\)"background_id"/.test(text);
		const stopped = /(?<!\\)"status"\s*:\s*"stopped( as you| by the user)?/.exec(text);
		const call = id !== undefined ? this.calls.get(id) : this.callOf(command, args.cwd);
		if (goesOn && id === undefined) {
			this.calls.set(/(?<!\\)"background_id"\s*:\s*"([^"]*)/.exec(text)?.[1] ?? '', call);
		}
		// (what the run in the background wrote itself, its results, is no change of the work)
		this.last.forEach((r, key) => {
			if (work.length && !(id !== undefined && key === call?.key)) {
				r.isChanged = true;
				r.isPartSeen = false;
			}
		});
		[...work, ...outputs].forEach(f => this.written.add(nameOf(f)));
		if (call && id === undefined) {
			const r = this.last.get(call.key) ?? { check: call.check, runs: 0, ms: 0, isChanged: false, isPartSeen: false, isAsked: false, inVain: 0 };
			r.inVain += r.isAsked ? 1 : 0;
			r.isChanged = r.isPartSeen = r.isAsked = false;
			this.last.set(call.key, r);
		}
		if (command && !goesOn) {
			const ran = this.watch.checksOf(command);
			// (one that a signal or its time limit ended was no whole run: often it is a server)
			const exit = Number(/(?<!\\)"exit_code"\s*:\s*(-?\d+)/.exec(text)?.[1] ?? 0);
			const isGood = !exit && !work.length && !/&\s*$/.test(command);
			if (check) {
				if (ran.filter(c => !NO_NAME.test(c)).length === 1) {
					this.alone.set(check, ms);
				}
				this.ran(check, call, stopped || exit >= 124 && exit < 255 ? 0 : ms, isGood);
			} else if (isGood && ms >= OWN_LINES.ms && ms < WHOLE.long / 2 && ran.some(c => OWN_LINES.by.test(c))) {
				this.last.forEach(partSeen);
			}
		}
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
		if (!check || ms < TOLD_AT.long || goesOn) {
			return undefined;
		}
		// (one that was stopped gave no values: often it is a server)
		const part = stopped?.[1] ? undefined : this.onlyThePart(check, ms);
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

	/** The check a command is about. */
	private checkOf(command: string): string | undefined {
		const checks = this.watch.checksOf(command).filter(c => !NO_NAME.test(c));
		return checks.filter(c => IS_FILE.test(c) && !/\s/.test(c)).at(-1) ?? checks.at(-1);
	}

	/**
	 * AI-83: how a script is called, with everything that may make it do something else: the folder, its arguments, what is set for
	 * it, what it reads. Undefined: the line runs no script of its own, only reads it, waits for something, or does work besides (it
	 * changes a file, it brings its own text).
	 */
	private callOf(command: string, cwd: unknown): ICall | undefined {
		const check = command.includes('<<') || command.length > 8000 ? undefined : this.checkOf(command);
		if (check === undefined || !IS_FILE.test(check) || /\s/.test(check)) {
			return undefined;
		}
		const key: string[] = [typeof cwd === 'string' ? cwd : ''];
		const beside: string[] = [];
		let isIn = false;
		for (const s of classifyCommand(command).segments) {
			const text = command.slice(s.words[0]?.s ?? 0, s.end);
			const words = s.words.map(w => w.v);
			const checks = this.watch.checksOf(text);
			if (checks.includes(check)) {
				const at = words.findIndex(w => nameOf(w) === check);
				const before = words.slice(0, Math.max(at, 0));
				const by = before.findLastIndex(w => RUNS_IT.test(nameOf(w)));
				if (by < 0 ? !before.every(w => STARTS_IT.test(w)) : before.slice(by + 1).some(w => READS_IT.test(w) || !w.startsWith('-') && w !== 'run')) {
					return undefined;
				}
				isIn = true;
				// (the time it may take, and what only starts it, are no part of it)
				key.push(...before.filter(w => /^\w+=/.test(w)), ...words.slice(Math.max(at, 0)), ...[...text.matchAll(/<\s*[^\s<>&|;]+/g)].map(m => m[0]));
			} else if (NO_PART_OF_A_CHECK.test(s.name) || readRunCommand(text).edits || !isIn && s.toFile && /^(?:echo|printf|cat)$/.test(s.name)) {
				// (what is written behind it, like "echo $? >> its.log", is what came of it)
				return undefined;
			} else if (/^(?:cd|export|source|\.|\w+=.*)$/.test(s.name) || s.toPipe && !checks.length) {
				key.push(...words);
			}
			beside.push(...checks.filter(c => c !== check && !NO_NAME.test(c)));
		}
		return { key: JSON.stringify(key), check, beside };
	}

	/** One that has ended. `ms`: 0, somebody ended it before its end; `isGood`: it ended with 0, changed nothing of the work and left nothing running. */
	private ran(check: string, call: ICall | undefined, ms: number, isGood: boolean): void {
		// (how long the script alone took: without the build before it, when that is known)
		const others = call?.beside.map(c => this.alone.get(c));
		const own = others?.some(o => o === undefined) ? 0 : Math.max(0, ms - (others ?? []).reduce<number>((sum, o) => sum + (o ?? 0), 0));
		const isOwnScript = isGood && ms >= 1000 && ms < WHOLE.long / 2 && this.written.has(check) && !this.whole.has(check);
		this.ownScript = isOwnScript ? { name: check, ms } : this.ownScript;
		this.last.forEach((o, key) => {
			if (isOwnScript || call && key !== call.key && o.check === check && ms >= 1000 && ms < o.ms / 2) {
				partSeen(o);
			}
		});
		const r = call && this.last.get(call.key);
		if (r && (own || !ms)) {
			r.ms = own;
			r.runs += own >= WHOLE.long ? 1 : 0;
		}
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

function partSeen(r: ILastRun): void {
	r.isPartSeen = true;
	r.inVain = r.isAsked ? -1 : 0;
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
