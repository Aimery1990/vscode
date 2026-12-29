/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { posix } from '../../../../../base/common/path.js';
import { runLogDuration } from '../aiAgentRunLog.js';
import { classifyCommand } from '../commandKind.js';
import { isSameFile } from '../fileProgress.js';
import { failingPlaces, faultsIn, readRunCommand, RunWatch, shownOf } from '../sameFailure.js';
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
 * what do you want to see from it now? It is only a question, and what the program took the line for stands in it: the same line
 * sent again always runs, for the one who works knows what a line is for, and the program does not. It asks only for a script of
 * its own that is called in the very same way, when everything else in the line is of a kind that it knows as harmless: a build,
 * a look at the syntax, an echo, what only reads. With anything else in the line, or in doubt, it runs without a word. (Seen in a
 * real run: 13 whole runs in 69 minutes, nearly each with another "tail" or "grep" behind it.)
 *
 * And from the second run after a repair on, the advice to look for the cause first. (Seen there too: over 300 lines changed on
 * guesses.)
 *
 * AI-89: nothing is an order here, the one who works decides (the user's decision). When the first question did not help, the
 * next one asks for something concrete: what did each of the last runs show, what will be changed now, why will it come out
 * otherwise, and with a check of its own: is the work wrong, or the check? The same is asked much earlier when the very same
 * failure comes out again and again, whatever script or command shows it. (Seen in a real run: one step of a window check failed
 * 40 times in 55 minutes, called in 30 ways and from three copies of the script. The fault was in the script.) What the lines
 * say is compared, not what they are about: a run that prints a failure the others did not is on its way, so then nobody asks.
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
/** To wait for a run is no try, and a test runner does not show the step of another check. */
const NO_TRY = /\s--test\b|(?:^|[\s;&|(])(?:sleep|wait)\b/;

/** What only sets something for the rest of the line. It is a part of how the script is called. */
const SETS = /^(?:cd|export|unset|set|\w+=.*)$/;
/** Builds, and what looks at the code without running it. */
const BUILDS = [
	/^(?:npm|pnpm|yarn|bun)(?: -[\w-]+)*(?: run)?(?: -[\w-]+)* [\w:.-]*(?:build|compile|transpile|bundle|typecheck|type-check|check-types|tsc|lint)[\w:.-]*(?: |$)/,
	/^(?:(?:npx|bunx|pnpm exec|yarn)(?: -[\w-]+)* )?(?:[\w./-]*\/)?(?:tsc|tsgo|esbuild|swc|webpack|rollup|eslint|ruff check|mypy|flake8|pyright)(?: |$)/,
	/^node(?: --[\w=-]+)* [\w./-]*node_modules\/[\w./-]*\/(?:tsc|eslint(?:\.js)?)(?: |$)/,
	/^(?:make(?: -\S+)*(?: (?:all|build|compile))?$|cargo (?:build|check|clippy)\b|go (?:build|vet)\b|dotnet build\b|swift build\b|cmake --build\b|(?:mvn|(?:\.\/)?gradlew?)(?: -\S+)* (?:compile|assemble|build)\b)/,
	/^(?:node|deno|bun) (?:--check|-c|check) |^(?:bash|sh|zsh) -n |^python[\d.]* -m py_compile |^php -l |^ruby -c /
];
const GOES_ON_OR_CHANGES = / --?(?:fix|write|watch|serve|w)\b/;
/** A few lines of code that only read: all they use is one of these, and no word of them writes, deletes or starts something. */
const READS_WITH = /^(?:json|re|sys|os|glob|collections|datetime|time|math|statistics|itertools|functools|pathlib|csv|textwrap|hashlib|difflib|(?:node:)?(?:fs|path|os|util|assert|url)|[^'"]*\.json)$/;
const NOT_ONLY_READS = /\b(?:write\w*|append(?:File|_text)\w*|unlink\w*|rm|rmSync|rmdir\w*|rmtree|remove\w*|rename\w*|renames|mkdir\w*|makedirs|touch|copy\w*|cp|cpSync|symlink\w*|link|linkSync|truncate\w*|ch(?:mod|own)\w*|utime\w*|spawn\w*|popen|Popen|system|startfile|fork\w*|kill\w*|fetch|WebSocket|urlopen|eval|Function|__import__|importlib|getattr|dump|save\w*|createWriteStream|open(?:Sync)?File)\b|\.replace\(\s*[^,()]*\)|\bexec\s*\(\s*open/;
/** A file that is opened to change it. */
const OPENS_TO_CHANGE = /,\s*(?:mode\s*=\s*)?["'](?:[rbt]*[wax][+bt]*|[rbt]+\+[bt]*)["']\s*[,)]/;
/** A text in the code says nothing about what it does. (One with code in it stays: f"...", `...`.) */
const A_TEXT = /(?<![\w`])(["'])(?:\\.|(?!\1)[^\\\n])*\1/g;

/** AI-83: a few lines that try the work without a file for them: "node -e ...", "python3 - <<EOF". What takes less time than this only reads a value. */
const OWN_LINES = { by: /^(?:node|deno|bun|tsx|python[\d.]*|ruby|php)$/i, ms: 3000 };

/** AI-83: a check that takes so long is not run as a whole for one repair. Told at these runs (one that takes less than half as long is a part, and does not count). `asked`: from this time on it is worth a question. */
const WHOLE = { long: 30_000, told: [1, 3, 6, 12, 24], asked: 60_000 };
/** The list of earlier runs: one that takes less than `from` is none (it only reads the check); so many of them are shown, the new one counted too. */
const TRIED = { from: 1000, shown: 6, chars: 200 };
/** One that takes less than this share of the whole is a part of it. */
const PART = 0.8;
/** The runs of a long check, with a repair of the work before each but the first, at which it is told to look for the cause. */
const CAUSE_AT = [2, 4, 8];

/** AI-89: the same failure, in so many runs that took so long together (each of them longer than `from`). Then again after twice as many. */
const SAME_FAULT = { runs: 4, ms: 60_000, from: 1000 };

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
	/** The last one that came to its end; 0: none has. */
	ms: number;
	/** How long the script alone took is known. Else it is the time of the line, with a build in it. */
	isSure: boolean;
	/** What was changed of the work since it began. */
	readonly changed: Set<string>;
	/** Only a part of the check, or a short script or a few lines of its own, ran since the last change; or all of it, in a line that says more. */
	isPartSeen: boolean;
	isAsked: boolean;
	/** What else stood in its line. */
	line: ILine;
	/** How it was called then, with the place for its results. */
	words: readonly string[];
}

/** One run of a check: how it was called, what was changed since the one before it, and what came out. */
interface ITriedRun { readonly n: number; readonly called: string; readonly ms: number; readonly after: readonly string[]; readonly came: string }

interface ILine { readonly before: readonly string[]; readonly behind: readonly string[] }

/** `key`, `how`: with everything that may make it do something else. `called`: for whoever reads it. `beside`: the builds in the line. */
interface ICall extends ILine { readonly key: string; readonly how: readonly (readonly string[])[]; readonly check: string; readonly called: string; readonly beside: readonly string[] }

/** AI-96: how a check is called. */
export interface ICheckCall {
	readonly check: string;
	/** With everything that may make it do something else, the folder first. */
	readonly words: readonly string[];
	/** Where it runs, when that is said in full. */
	readonly folder?: string;
	/** The commands before it that make the program anew from its code. */
	readonly builds?: readonly string[];
	/** The same one for each call that does the same. */
	readonly key?: string;
}

/** AI-96: the last call, for whoever compares the rounds (circles.ts). */
interface ILastCall {
	readonly command: string;
	readonly ms: number;
	readonly work: readonly string[];
	readonly goesOn: boolean;
	/** The command in the background that began, was waited for, or ended with it. */
	readonly background?: string;
	/** Something ended it before its end, it could not start, or files were changed while it ran: it is no try. */
	readonly isCut: boolean;
	readonly builds: readonly string[];
	readonly check?: string;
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

/** AI-89: a failure that came out of several runs, of whatever check. */
interface ISameFault {
	readonly line: string;
	runs: number;
	ms: number;
	/** From so many runs on it is asked about. */
	due: number;
	/** What was changed since the first of these runs, and the scripts that showed it. */
	readonly changed: Set<string>;
	readonly checks: Set<string>;
}

export class LongChecks {
	private readonly watch = new RunWatch();
	private readonly faults = new Map<string, ISameFault>();
	/** What the last run of each check, and the last one of each command, said that failed. */
	private readonly lastFaults = new Map<string, { readonly count?: number; readonly keys: readonly string[] }>();
	/** The runs with something failed since it was asked last. */
	private sinceAsked = SAME_FAULT.runs;
	private readonly all = new Map<string, ISeries>();
	/** What the runs of the check gave that the last call ran, from its second run on: whoever repairs in many rounds loses sight of what he tried. */
	soFar: string | undefined;
	/** AI-96: what the last call was. */
	lastCall: ILastCall | undefined;
	/** How often a check ran for its whole time, and how long that is. */
	private readonly whole = new Map<string, { runs: number; ms: number; readonly longest: number }>();
	/** How often such a check, or a part of it, ran after a repair of the work, the first run counted too. */
	private readonly tries = new Map<string, { n: number; ms: number; readonly changed: Set<string> }>();
	private readonly last = new Map<string, ILastRun>();
	/** The runs of each check, a part of it too, the newest at the end, and what was changed since. */
	private readonly runs = new Map<string, { n: number; longest: number; list: ITriedRun[]; readonly changed: Set<string>; readonly values: Map<string, string> }>();
	/** The files that were written or changed as work, by their names, and the short scripts of these that ran. */
	private readonly written = new Set<string>();
	/** The files that were changed as work, by their names. */
	private readonly worked = new Set<string>();
	private ownScript: { readonly name: string; readonly ms: number } | undefined;
	/** The files that a check wrote itself. */
	private readonly results = new Set<string>();
	/** How long everything else took that ran alone in its line. */
	private readonly alone = new Map<string, number>();
	/** AI-99: the calls that are one of `last` with another place for the results. */
	private readonly sameAs = new Map<string, string>();
	/** The commands in the background: how each was called, and whose end was seen. */
	private readonly calls = new Map<string, ICall | undefined>();
	private readonly ended = new Set<string>();

	/**
	 * AI-83: before a command is started. What is asked instead when it would run all of a check once more that took long, something
	 * was changed since, and no part of it was seen after that. Undefined: it starts. So it does whenever the same is sent again.
	 */
	before(command: string, cwd?: unknown): string | undefined {
		const call = this.callOf(command, cwd);
		const r = call && this.last.get(call.key);
		// (a call that takes clearly less time than another one of the same check is the part)
		if (!r || !r.changed.size || r.isPartSeen || r.isAsked || r.ms < Math.max(WHOLE.asked, ...[...this.last.values()].map(o => o.check === r.check ? o.ms * PART : 0))) {
			return undefined;
		}
		r.isAsked = true;
		const took = runLogDuration(r.ms);
		const own = this.ownScript && this.ownScript.name !== r.check ? `, like "${this.ownScript.name}" (${runLogDuration(this.ownScript.ms)}) before` : '';
		// (the question first: with "when this is wrong, send it again" before it, a real model sent it again in 10 of 11 tries, and so in none of 10)
		return [
			`Not started yet, and nothing else of this command line either: it is all of "${call.called}" once more (run ${r.runs + 1}, ${took} the last time), after a change of ${someOf([...r.changed], 4)}. What do you want to see from it now? If it is one step, see only that: add an option to the check that runs just this step (a few lines, and from then on each try takes seconds, not ${took}), or use a short script of your own${own}. Only when everything is repaired and all steps have to be seen, or when the step cannot run alone, send the same command again, with the reason in one line. Then it runs.`,
			`(AnyAgent knows it by the script and its arguments. ${differenceOf(r.line, call, !!otherPlaces(r.words, this.callIn(command, cwd)!)?.length)} If this line is for something else than this check, just send it again.)`
		].join('\n');
	}

	/** AI-96: the check a line runs, and how. A line that the program cannot read in full is only the same as the very same line. */
	callIn(command: string, cwd: unknown): ICheckCall | undefined {
		const call = this.callOf(command, cwd);
		if (!call) {
			const check = triesTheWork(command) ? this.checkOf(command) : undefined;
			return check === undefined ? undefined : { check, words: [typeof cwd === 'string' ? cwd : '', command], builds: buildsIn(command) };
		}
		const [settings, ...how] = call.how;
		// (the folder it was started in, and each "cd" after it)
		const steps = settings.flatMap((w, i) => i === 0 ? [w] : settings[i - 1] === 'cd' ? [w] : []);
		const from = steps.findLastIndex(w => w.startsWith('/'));
		// (the time it may take: behind "| tail" nobody sees that it was over)
		const limits = command.match(/\bg?timeout\s+(?:-\S+\s+)*\d\S*/g) ?? [];
		const folder = from < 0 || steps.slice(from).some(w => /[$`~*?]/.test(w)) ? undefined : posix.join(...steps.slice(from).filter(w => w));
		return { check: call.check, words: [...settings, ...how.flat(), ...limits], builds: buildsIn(command), key: call.key, ...(folder ? { folder } : {}) };
	}

	/**
	 * AI-99: the places in which a call differs from an earlier one, when that is all: maybe the results only go to another folder each
	 * time. (Seen in a real run: "RESULTS=out/a", then "RESULTS=out/b"... So 36 runs of two minutes each were 36 checks, and nobody was
	 * asked for a part of it.) Whether it is so, `know` is told: by what is at these places.
	 */
	placesOf(run: ICheckCall): readonly string[] {
		return (this.elsewhere(run)?.places ?? []).flatMap(p => [p.before, p.now]);
	}

	know(run: ICheckCall, sums: ReadonlyMap<string, string> | undefined): void {
		const one = this.elsewhere(run);
		if (one && run.key !== undefined && one.places.every(p => isNewPlace(p, sums))) {
			this.sameAs.set(run.key, one.key);
		}
	}

	private elsewhere(run: ICheckCall): { readonly key: string; readonly places: readonly IOtherPlace[] } | undefined {
		// (after "Continue" there may be several: the newest one)
		for (const [key, r] of [...this.last].reverse()) {
			const places = r.check === run.check ? otherPlaces(r.words, run) : undefined;
			if (places) {
				return { key, places };
			}
		}
		return undefined;
	}

	/** Continue: what ran before, as the job has it (without the folder a call named, and without what was printed). */
	goesOn(earlier: readonly { readonly tool: string; readonly target: string; readonly state: string; readonly ms?: number; readonly changed?: readonly string[] }[]): void {
		for (const { tool, target, state, ms, changed } of earlier) {
			// (each call is there twice: when it began, and how it ended)
			if (state === 'ok' || state === 'failed') {
				this.note(/(?:^|_)run_command$/.test(tool) ? { command: target } : {}, JSON.stringify({ exit_code: state === 'ok' ? 0 : 1 }), ms ?? 0, changed ?? []);
			}
		}
	}

	/** The result of a call. `tookMs`: with the time the user took to allow it; `changed`: the files that are different after it. Undefined: there is nothing to say. */
	result(no: number, tool: string, args: Record<string, unknown>, text: string, tookMs: number, changed: readonly string[], now?: () => IWorkNow): IToldAnew | undefined {
		const { command, ms, work, goesOn, stopped, isCut, background } = this.note(args, text, tookMs, changed);
		this.soFar = this.listOf(command, ms, text, work, goesOn);
		const { masked } = readRunCommand(command);
		this.all.forEach(s => work.forEach(f => s.changed.add(f)));
		const check = this.checkOf(command);
		const isRun = !goesOn && !!check && triesTheWork(command);
		// (a command that was not started, for its time limit is too short, is no call: nothing is as it was not before)
		this.lastCall = command && !goesOn && !/(?<!\\)"exit_code"/.test(text) ? undefined : { command, ms, work, goesOn, isCut, builds: goesOn ? [] : buildsIn(command), ...(background ? { background } : {}), ...(isRun ? { check } : {}) };
		const news = this.watch.result(no, tool, args, text);
		// (one that says nothing at all passed too, when nothing else can have ended with that 0)
		const isSilentPass = !masked && /(?<!\\)"exit_code"\s*:\s*0\b/.test(text);
		const passed = news?.passed?.checks ?? (isSilentPass && check ? [check] : []);
		const asked = goesOn ? undefined : this.sameFault(command, check, ms, text, work, !!check && passed.includes(check));
		for (const c of passed) {
			// ("node --check it.mjs" passes in no time: that is not the check)
			const s = this.all.get(c);
			if (s && !(command && ms < TOLD_AT.long && ms < s.ms / s.runs / 10)) {
				this.all.delete(c);
			}
		}
		if (!check || ms < TOLD_AT.long || goesOn) {
			return asked;
		}
		// (one that was stopped gave no values: often it is a server)
		const part = stopped?.[1] ? undefined : this.causeFirst(check, ms) ?? this.onlyThePart(check, ms);
		if (news?.passed || isSilentPass) {
			return asked ?? part;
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
		const isDue = s.runs >= s.due.runs && s.ms >= s.due.ms;
		if (!asked && !isDue) {
			return part;
		}
		// (one question at a time: what was just asked of one step counts for the check too)
		s.due = { runs: s.runs * 2, ms: Math.max(TOLD_AT.ms, s.ms * 2) };
		const isAgain = s.told++ > 0;
		if (!isDue) {
			return asked;
		}
		this.sinceAsked = 0;
		const say = isAgain ? askedAgain(facts(check, s, now?.()), this.written.has(check) ? check : undefined, onlyThis([...s.changed].map(nameOf), check)) : judgeAnew(check, s, now?.());
		return { text: say, why: say.slice(0, say.indexOf(THAT_TOOK)) };
	}

	/** AI-89: a run in which nothing failed but what failed in the very same way often enough: what is asked. */
	private sameFault(command: string, check = '', ms: number, text: string, work: readonly string[], isPassed: boolean): IToldAnew | undefined {
		work.map(nameOf).forEach(w => { this.faults.forEach(f => f.changed.add(w)); this.worked.add(w); });
		if (ms < SAME_FAULT.from || !triesTheWork(command)) {
			return undefined;
		}
		const now = faultsIn(text, check ? [check] : []);
		const { count } = failingPlaces(command, text, check ? [check] : []);
		const keys = now.map(f => f.key);
		const [before, same] = [this.lastFaults.get(check), this.lastFaults.get(command)];
		// (fewer than in the run before, or everything passed: the work moves)
		const isFewer = count !== undefined && before?.count !== undefined && count < before.count || !!same && keys.length > 0 && keys.length < same.keys.length && keys.every(k => same.keys.includes(k));
		// (the very same command showed them before, and now it shows none)
		const isOver = !now.length && (isPassed || !!same?.keys.length);
		if (isFewer || isOver) {
			this.faults.forEach((f, key) => { if (f.checks.has(check)) { this.faults.delete(key); } });
		}
		if (now.length || isOver) {
			[check, command].forEach(c => this.lastFaults.set(c, { count: now.length ? count : 0, keys }));
		}
		if (!now.length) {
			return undefined;
		}
		this.sinceAsked++;
		const all = now.map(({ key, line }) => {
			const f = this.faults.get(key) ?? { line, runs: 0, ms: 0, due: SAME_FAULT.runs, changed: new Set<string>(), checks: new Set<string>() };
			this.faults.set(key, f);
			f.runs++;
			f.ms += ms;
			f.checks.add(check);
			return f;
		});
		if (this.sinceAsked < SAME_FAULT.runs || all.some(f => f.runs < f.due || f.ms < SAME_FAULT.ms)) {
			return undefined;
		}
		this.sinceAsked = 0;
		all.forEach(f => { f.due = f.runs * 2; });
		const f = all.reduce((a, b) => b.runs > a.runs ? b : a);
		const changed = [...f.changed];
		// (a script that is all the work there is, is the work)
		const own = [...f.checks].filter(c => this.written.has(c) && [...this.worked].some(w => !f.checks.has(w)));
		const say = askedAgain([
			`The same failure came out of ${f.runs} runs: ${short(f.line, 200).replace(/[.\s]+$/, '')}${THAT_TOOK}${runLogDuration(f.ms)} together.${all.length > 1 ? ` So did ${someOf(all.filter(o => o !== f).map(o => short(o.line, 80)), 3)}.` : ''}`,
			`Changed since the first of them: ${changed.length ? someOf(changed, 5) : 'nothing'}.`
		], own.at(-1), own.length > 0 && changed.length > 0 && changed.every(c => own.includes(c)));
		return { text: say, why: say.slice(0, say.indexOf(THAT_TOOK)) };
	}

	private listOf(command: string, ms: number, text: string, work: readonly string[], goesOn: boolean): string | undefined {
		this.runs.forEach(r => work.forEach(f => r.changed.add(nameOf(f))));
		const check = goesOn || ms < TRIED.from ? undefined : this.checkOf(command);
		if (!check || BUILDS.some(b => b.test(check))) {
			return undefined;
		}
		const r = this.runs.get(check) ?? { n: 0, longest: 0, list: [], changed: new Set<string>(), values: new Map<string, string>() };
		this.runs.set(check, r);
		r.longest = Math.max(r.longest, ms);
		r.list = [...r.list, { n: ++r.n, called: this.callOf(command, undefined)?.called ?? check, ms, after: [...r.changed], came: cameOut(command, text, check, r.values) }].slice(-TRIED.shown);
		r.changed.clear();
		return r.list.length < 2 || r.longest < WHOLE.long ? undefined : [
			`(AnyAgent note: what the runs of "${check}" gave so far, this one at the end, so that nothing is tried twice:`,
			// (how it was called only where that is another way than the run before)
			...r.list.map((t, i) => `- run ${t.n}${t.called === (r.list[i - 1]?.called ?? check) ? '' : `, ${short(t.called.replace(/(?<==)\S*\//g, '.../'), 110)}`}, ${runLogDuration(t.ms)}${t.after.length ? `, after a change of ${someOf(t.after, 3)}` : ''}: ${t.came}`)
		].join('\n') + ')';
	}

	/** AI-83: what a call that ran means for the next run of all of a check. */
	private note(args: Record<string, unknown>, text: string, tookMs: number, changed: readonly string[]) {
		const took = Number(/(?<!\\)"duration_ms"\s*:\s*(\d+)/.exec(text)?.[1] ?? tookMs);
		// (one that went on in the background counts when its end is seen, with the time it took)
		const id = typeof args.background_id === 'string' ? args.background_id.trim() : undefined;
		const isNews = id !== undefined && /(?<!\\)"exit_code"/.test(text) && !this.ended.has(id);
		const ms = isNews ? took : Math.min(tookMs, took);
		const command = isNews ? commandOf(text) : typeof args.command === 'string' ? args.command : '';
		if (isNews) {
			this.ended.add(id);
		}
		// (what a command changes without naming it is what it printed or made: no work)
		const by = command || (id !== undefined ? commandOf(text) : '');
		const { outputs } = readRunCommand(by);
		const goesOn = !isNews && /(?<!\\)"background_id"/.test(text);
		const stopped = /(?<!\\)"status"\s*:\s*"stopped( as you| by the user)?/.exec(text);
		const call = id !== undefined ? this.calls.get(id) : this.callOf(command, args.cwd);
		// (in a line with nothing else but the check and what is harmless, they are the results of the check, also when the line reads them)
		if (call) {
			changed.forEach(f => this.results.add(plainPath(f)));
		}
		// (what is changed with a tool for files is work, also when a check wrote that file once)
		const work = changed.filter(f => !by && id === undefined || !this.results.has(plainPath(f)) && (!by || by.includes(nameOf(f)) && !outputs.some(o => isSameFile(plainPath(f), plainPath(o)))));
		const background = id ?? (goesOn ? /(?<!\\)"background_id"\s*:\s*"([^"]*)/.exec(text)?.[1] ?? '' : undefined);
		if (goesOn && id === undefined) {
			this.calls.set(background ?? '', call);
		}
		// (what the run in the background wrote itself, its results, is no change of the work)
		this.last.forEach((r, key) => {
			if (work.length && !(id !== undefined && key === call?.key)) {
				work.forEach(f => r.changed.add(nameOf(f)));
				r.isPartSeen = false;
			}
		});
		this.tries.forEach((t, c) => work.filter(f => nameOf(f) !== c).forEach(f => t.changed.add(nameOf(f))));
		[...work, ...outputs].forEach(f => this.written.add(nameOf(f)));
		if (call && id === undefined) {
			const r = this.last.get(call.key) ?? { check: call.check, runs: 0, ms: 0, isSure: false, changed: new Set<string>(), isPartSeen: false, isAsked: false, line: call, words: [] };
			r.changed.clear();
			r.isPartSeen = r.isAsked = false;
			r.line = call;
			r.words = this.callIn(command, args.cwd)?.words ?? [];
			this.last.set(call.key, r);
		}
		// (one that a signal or its time limit ended was no whole run: often it is a server)
		const exit = Number(/(?<!\\)"exit_code"\s*:\s*(-?\d+)/.exec(text)?.[1] ?? 0);
		const isCut = !!stopped || exit >= 124 && exit < 255;
		if (command && !goesOn) {
			this.ran(command, call, isCut ? 0 : ms, !exit && !work.length && !/&\s*$/.test(command));
		}
		return { command, ms, work, goesOn, stopped, isCut: isCut || exit < 0 || /(?<!\\)"changed_meanwhile"/.test(text), background };
	}

	/** The check a command is about. */
	private checkOf(command: string): string | undefined {
		const checks = this.watch.checksOf(command).filter(c => !NO_NAME.test(c));
		return checks.filter(c => IS_FILE.test(c) && !/\s/.test(c)).at(-1) ?? checks.at(-1);
	}

	/**
	 * AI-83: how a script is called, with everything that may make it do something else: the folder, its arguments, what is set for
	 * it, what it reads. Undefined: the line runs no script of its own, or there is something in it that the program does not know
	 * as harmless: another script, a file that is changed, copied or deleted, something that goes on, a loop, a commit.
	 */
	private callOf(command: string, cwd: unknown): ICall | undefined {
		const segments = command.length > 20_000 ? [] : classifyCommand(command).segments;
		const settings: string[] = [typeof cwd === 'string' ? cwd : ''];
		const calls: { readonly check: string; readonly how: readonly string[] }[] = [];
		const line = { before: [] as string[], behind: [] as string[] };
		const beside: string[] = [];
		const outputs: string[] = [];
		let input: string[] = [];
		let isFromCheck = false;
		for (const [i, s] of segments.entries()) {
			const text = command.slice(s.words[0]?.s ?? 0, s.end);
			const after = command.slice(s.end, segments[i + 1]?.words[0]?.s ?? command.length);
			const words = s.words.map(w => w.v);
			// (what goes on beside the rest, or puts what another command prints into this one)
			if (/^[\s)]*(?:\d?>&\d\s*)*&(?![&>])/.test(after) || s.words.some(w => w.dyn && /\$\(|`/.test(w.v))) {
				return undefined;
			}
			const checks = this.watch.checksOf(text);
			const script = checks.find(c => IS_FILE.test(c) && !/\s/.test(c));
			const how = script === undefined || /^\s*<</.test(after) ? undefined : howItRuns(script, words, after);
			if (script !== undefined && how) {
				calls.push({ check: script, how: [...input, ...how] });
				outputs.push(...readRunCommand(text).outputs);
				line.behind.push(...readRunCommand(text).outputs.map(o => `> ${o}`));
			} else if (SETS.test(s.name) || /^(?:source|\.)$/.test(s.name) && /[\\/]activate$/.test(words[1] ?? '')) {
				settings.push(...words);
			} else {
				const { outputs: to } = readRunCommand(text);
				// (what the check printed goes into a file, or a line more into that file)
				const keeps = s.name === 'tee' ? isFromCheck : /^(?:echo|printf)$/.test(s.name) && to.length > 0 && to.every(o => outputs.includes(o));
				if (!keeps && !isHarmless(s.name, words, text, s.toFile, codeBehind(command, s.end, after))) {
					return undefined;
				}
				outputs.push(...keeps ? to : []);
				(calls.length ? line.behind : line.before).push(short(text, 80));
				beside.push(...checks.filter(c => !NO_NAME.test(c)));
			}
			isFromCheck = s.toPipe && (isFromCheck || !!how);
			input = s.toPipe && !how ? [...input, ...words] : [];
		}
		const { check } = calls[0] ?? {};
		const how = [settings, ...calls.map(c => c.how)];
		const key = JSON.stringify(how);
		return check !== undefined && calls.every(c => c.check === check) ? {
			key: this.sameAs.get(key) ?? key, how, check, called: calls.map(c => shownCall(check, c.how)).join(' and '), ...line,
			// ("node --check check.mjs" and "npx eslint check.mjs" go by the name of the check too)
			beside: beside.filter(c => c !== check)
		} : undefined;
	}

	/** One that has ended. `ms`: 0, somebody ended it before its end; `isGood`: it ended with 0, changed nothing of the work and left nothing running. */
	private ran(command: string, call: ICall | undefined, ms: number, isGood: boolean): void {
		const names = this.watch.checksOf(command);
		const named = names.filter(c => !NO_NAME.test(c));
		if (named.length === 1 && ms) {
			this.alone.set(named[0], ms);
		}
		// (how long the script alone took: without the build before it, when that is known)
		const others = call?.beside.map(c => this.alone.get(c)) ?? [];
		const own = Math.max(0, ms - others.reduce<number>((sum, o) => sum + (o ?? 0), 0));
		const isSure = !others.some(o => o === undefined);

		const isShort = isGood && ms < WHOLE.long / 2 && !NO_TRY.test(command);
		const script = call?.check ?? this.checkOf(command);
		const isOwnScript = isShort && ms >= 1000 && script !== undefined && (!!call || command.includes('<<') || runsItself(command, script)) && this.written.has(script) && ![...this.last.values()].some(o => o.check === script && o.ms >= WHOLE.long);
		const isOwnLines = isShort && ms >= OWN_LINES.ms && names.some(c => OWN_LINES.by.test(c)) && !named.some(c => IS_FILE.test(c));
		this.ownScript = isOwnScript ? { name: script, ms } : this.ownScript;
		this.last.forEach((o, key) => {
			if (isOwnScript || isOwnLines || call && key !== call.key && o.check === call.check && own >= 1000 && own < o.ms * PART) {
				o.isPartSeen = true;
			} else if (!call && named.includes(o.check) && runsItself(command, o.check)) {
				// (it ran in a line that the program does not know: nobody can say here how much of it)
				o.isPartSeen = true;
			}
		});
		const r = call && this.last.get(call.key);
		if (r && own) {
			// (the build in the line may be what took the time: what was known of the script alone stays)
			if (isSure || !r.isSure) {
				r.ms = own;
				r.isSure = isSure;
			}
			r.runs += r.ms >= WHOLE.long ? 1 : 0;
		}
	}

	/** The work was changed after a run of a long check, and it, or a part of it, ran again: what is still wrong now was repaired on a guess. */
	private causeFirst(check: string, ms: number): IToldAnew | undefined {
		const t = this.tries.get(check);
		if (t) {
			t.ms += ms;
		}
		if (!t?.changed.size) {
			return undefined;
		}
		const changed = someOf([...t.changed], 3);
		t.changed.clear();
		return CAUSE_AT.includes(++t.n) ? { text: `(AnyAgent note: "${check}" ran ${t.n > 2 ? `${t.n - 1} times` : 'again'} after a repair now, ${runLogDuration(t.ms)} together, the last time after a change of ${changed}. If what you repaired is still wrong, it is strongly advised to look for the cause before the next repair: let just this step print, in their order, the events, the values before and after them, and every error, also those that the code catches and drops. The fact that shows the cause says what to repair.)` } : undefined;
	}

	private onlyThePart(check: string, ms: number): IToldAnew | undefined {
		const had = this.whole.get(check);
		if (ms < WHOLE.long || had && ms < had.longest * PART) {
			return undefined;
		}
		const w = { runs: (had?.runs ?? 0) + 1, ms: (had?.ms ?? 0) + ms, longest: Math.max(ms, had?.longest ?? 0) };
		this.whole.set(check, w);
		this.tries.set(check, this.tries.get(check) ?? { n: 1, ms, changed: new Set() });
		if (!WHOLE.told.includes(w.runs)) {
			return undefined;
		}
		const how = 'an option of the check, or a few lines of your own that do just this step and print its values';
		const only = `run only the part that shows it: ${how}. All of it runs once more at the end.`;
		const say = w.runs > 1 ? `ran ${w.runs} times now, ${runLogDuration(w.ms)} together. While you repair one thing, ${only}`
			: this.whole.size > 1 ? `took ${runLogDuration(ms)}. While you repair one thing, run only the part of it that shows it.`
				: `took ${runLogDuration(ms)}. Read each value it gave beside what was asked for: what it ended with does not show that. When a value is wrong, do not run all of it again while you repair that, ${only}`;
		return { text: `(AnyAgent note: "${check}" ${say})` };
	}
}

/** The words that make a script do what it does: what is set for it, its arguments, the file it reads. Undefined: the line only reads the script, or another program runs it. */
function howItRuns(check: string, words: readonly string[], after: string): string[] | undefined {
	const at = Math.max(words.findIndex(w => nameOf(w) === check), 0);
	const before = words.slice(0, at);
	const by = before.findLastIndex(w => RUNS_IT.test(nameOf(w)));
	if (by < 0 ? !before.every(w => STARTS_IT.test(w)) : before.slice(by + 1).some(w => READS_IT.test(w) || !w.startsWith('-') && w !== 'run')) {
		return undefined;
	}
	// (the time it may take, and what only starts it, are no part of it)
	return [...before.filter(w => /^\w+=/.test(w)), (words[at] ?? '').replace(/^\.\//, ''), ...words.slice(at + 1), ...[...after.matchAll(/<\s*[^\s<>&|;]+/g)].map(m => m[0])];
}

/** Whether a line runs this script: not only a look at whether it can be read. */
function runsItself(command: string, check: string): boolean {
	return classifyCommand(command).segments.some(s => {
		const words = s.words.map(w => w.v);
		return words.some(w => nameOf(w) === check) && !!howItRuns(check, words, '');
	});
}

/** "check.mjs dark (ONLY=pause)". */
function shownCall(check: string, how: readonly string[]): string {
	const at = how.findIndex(w => nameOf(w) === check);
	return `${short([check, ...how.slice(at + 1)].join(' '), 120)}${at > 0 ? ` (${short(how.slice(0, at).join(' '), 120)})` : ''}`;
}

/** "npm install", "cargo fetch", "docker compose up": they get something, and try nothing. */
const GETS = /^\S+ (?:\S+ )?(?:install|i|ci|add|fetch|pull|clone|sync|update|upgrade|venv|up)\b/;
/** Whether it tries the work, and not only gets what the work needs. */
export const triesTheWork = (command: string): boolean => runsSomething(command, false) && !(checksIn(command).length && checksIn(command).every(c => GETS.test(c)));

/** AI-85: what of the project a command runs, by its names. A build is none of it. */
export const checksIn = (command: string): readonly string[] => readRunCommand(command).checks.filter(c => !BUILDS.some(b => b.test(c)));

/** Whether something of the project may run in a line, a test too, and a build when `orBuilds`. Not: it only reads files, or prints what stands in them. */
export function runsSomething(command: string, orBuilds = true): boolean {
	let line = command.replace(/\$\(\([^()]*\)\)/g, '1');
	let isInner = false;
	// (what runs inside of the line, the innermost first. Code in a document or in single quotes is no line of the shell)
	for (let before = ''; before !== line && !/<</.test(line);) {
		before = line;
		line = line.replace(/'[^']*'|[$<>]\(([^()]*)\)|`([^`\n]*)`/g, (all: string, a: string | undefined, b: string | undefined) => {
			const inner = a ?? b;
			isInner ||= inner !== undefined && lineRuns(inner, orBuilds);
			return inner === undefined ? all : 'X';
		});
	}
	return isInner || lineRuns(line, orBuilds);
}

/** Words before a command, or of a loop: "OLD=1 node check.mjs", "if node a.js; then ...". */
const NO_COMMAND = /^(?:\w+=.*|if|elif|then|else|while|until|do|done|fi|esac|!|\{|\})$/;
/** They wait, read, print, or move files about: nothing of the project runs in them. */
const NO_PROGRAM = /^(?:for|case|sleep|wait|true|false|:|test|cp|mv|rm|mkdir|rmdir|touch|ln|chmod|ditto|rsync|tee|tar|zip|unzip|gzip|gunzip|git|trap|local|return|read|shift|sips|echo|printf|cat|head|tail|e?grep|rg|wc|ls|sort|uniq|diff|cmp|comm|jq|cut|tr|nl|sed|file|stat|du|tree|basename|dirname|realpath|pwd|date|shasum|md5|md5sum|strings|column|od|xxd|hexdump|which|type|less|more)$/;

/** Where the line has to do with hooks, git runs them. */
const STARTS_HOOKS = /\s(?:commit|merge|push|rebase|am|checkout|switch)\b/;
/** A program for one of them, in a file: "awk -f report.awk", "jq -f sum.jq". */
const RUNS_FILE = { by: /^(?:sed|[gmn]?awk|jq)$/, as: /^(?:-[a-zA-Z]*f|--from-file|--file(?:=.*)?)$/ };

function lineRuns(line: string, orBuilds: boolean): boolean {
	// (where it writes to does not matter here: what it reads may be kept in a file for the next look)
	const kept = line.replace(/"(?:[^"\\\n]|\\.)*"|'[^'\n]*'|(?<![<>=])\d?>>?\s*(?:&\d|"[^"\n]*"|'[^'\n]*'|[^\s;&|()<>'"]+)/g, m => /^["']/.test(m) ? m : ' ');
	const { kind, segments } = classifyCommand(kept);
	const runsFile = segments.some(({ words }) => words.some((w, i) => RUNS_FILE.by.test(w.v) && words.slice(i + 1).some(x => RUNS_FILE.as.test(x.v))));
	// (a line that cannot be read may run anything)
	return runsFile || kind !== 'read' && (!segments.length || segments.some((s, i) => {
		const from = s.words.findIndex(w => !NO_COMMAND.test(w.v));
		const words = from < 0 ? [] : s.words.slice(from).map(w => w.v);
		const name = words[0]?.replace(/^.*\//, '');
		if (name === 'git' && STARTS_HOOKS.test(words.join(' ')) && /\bhooks(?:Path)?\b/.test(kept)) {
			return true;
		}
		if (!name || SETS.test(name) || NO_PROGRAM.test(name)) {
			return false;
		}
		// (they start what stands behind them)
		const started = name === 'find' ? words.findIndex(w => /^-(?:exec|ok)(?:dir)?$/.test(w)) + 1 : name === 'xargs' ? words.findIndex((w, k) => k > 0 && !/^(?:-.*|\d+|\{\})$/.test(w)) : 0;
		if (started > 0) {
			return lineRuns(words.slice(started).join(' '), orBuilds);
		}
		const text = kept.slice(s.words[from].s, s.end);
		const after = kept.slice(s.end, segments[i + 1]?.words[0]?.s ?? kept.length);
		return orBuilds && BUILDS.some(b => b.test(words.join(' '))) || !isHarmless(name, words, text, false, codeBehind(kept, s.end, after));
	}));
}

/** AI-96: a line that only builds, reads or prints: after it everything else is as it was. */
export function onlyLooks(command: string): boolean {
	const segments = command.length > 20_000 ? [] : classifyCommand(command).segments;
	return segments.length > 0 && !/(?<![&>])&(?![&>\d])\s*(?:$|\S)/.test(command.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, '""')) && segments.every((s, i) => {
		const after = command.slice(s.end, segments[i + 1]?.words[0]?.s ?? command.length);
		return SETS.test(s.name) || isHarmless(s.name, s.words.map(w => w.v), command.slice(s.words[0]?.s ?? 0, s.end), s.toFile, codeBehind(command, s.end, after));
	});
}

/** Of the builds: these only say whether it could be built. */
const ONLY_SAYS = /\b(?:lint|type-?check|check-types|noEmit|check|clippy|vet|eslint|ruff|mypy|flake8|pyright|py_compile)\b|^\S+ -[nlc] /i;
/** AI-96: what in a line makes the program anew from its code. */
const buildsIn = (command: string): readonly string[] => command.length > 20_000 ? [] : classifyCommand(command).segments
	.map(s => withoutStart(s.words.map(w => w.v))).filter(line => BUILDS.some(b => b.test(line)) && !ONLY_SAYS.test(line));

/** "timeout 600 npm run build": what is started. */
const withoutStart = (words: readonly string[]) => words.slice(Math.max(0, words.findIndex(w => !STARTS_IT.test(w)))).join(' ');

/** What cannot make the check do something else: a build, a look at the syntax, and what only reads or prints. */
function isHarmless(name: string, words: readonly string[], text: string, toFile: boolean, code: string | undefined): boolean {
	const line = withoutStart(words);
	if (BUILDS.some(b => b.test(line))) {
		return !GOES_ON_OR_CHANGES.test(line);
	}
	if (toFile || /^(?:sleep|wait)$/.test(name)) {
		return false;
	}
	if (/^(?:exit|pgrep|\[|\[\[)$/.test(name) || /^python[\d.]* -m json\.tool\b/.test(line)) {
		return true;
	}
	if (/^[gmn]?awk$/.test(name)) {
		return !/system|getline|>|\|/.test(line);
	}
	if (/^(?:node|python[\d.]*)$/.test(name)) {
		const at = words.findIndex(w => /^(?:-c|-e|-p|-pe|--eval|--print)$/.test(w));
		const own = at > 0 ? words[at + 1] : words.slice(1).every(w => w.startsWith('-')) ? code : undefined;
		return own !== undefined && onlyReads(own);
	}
	return classifyCommand(text).kind === 'read';
}

function onlyReads(code: string): boolean {
	const uses = [
		...[...code.matchAll(/^\s*(?:from\s+([\w.]+)\s+import|import\s+([\w., ]+))/gm), ...code.matchAll(/;\s*(?:from\s+([\w.]+)\s+import|import\s+([\w., ]+))/g)].flatMap(m => (m[1] ?? m[2]).split(',').map(u => u.trim().split(/[.\s]/)[0])),
		...[...code.matchAll(/(?:\brequire\s*\(|\bimport\s*\(|\bfrom\s)\s*(["'`])(.*?)\1/g)].map(m => m[2])
	];
	// (what is loaded by a name that is not written there is not known)
	return uses.every(u => READS_WITH.test(u)) && !NOT_ONLY_READS.test(code.replace(A_TEXT, '""')) && !OPENS_TO_CHANGE.test(code) && !/\b(?:require|import)\s*\(\s*[^"'`\s]/.test(code);
}

/** The text that is given to a program behind "<<". */
function codeBehind(command: string, end: number, after: string): string | undefined {
	const mark = /^\s*<<-?\s*(["']?)([\w.-]+)\1/.exec(after)?.[2];
	const lines = mark === undefined ? [] : command.slice(end).split('\n').slice(1);
	const last = lines.findIndex(l => l.trim() === mark);
	return last < 0 ? undefined : lines.slice(0, last).join('\n');
}

/** In one line, and not too long. */
function short(text: string, max: number): string {
	const line = text.replace(/\s+/g, ' ').trim();
	return line.length > max ? `${line.slice(0, max - 3)}...` : line;
}

interface IOtherPlace { readonly before: string; readonly now: string }

/**
 * In what a call differs from an earlier one, when that is only the last name of a place ("OUT=results/run-2", then "OUT=results/done").
 * Undefined: something else is different, or nobody can say where that is. Whether it is a place for results, what is there tells.
 */
export function otherPlaces(before: readonly string[], { words, folder }: ICheckCall): readonly IOtherPlace[] | undefined {
	const at = words.flatMap((w, i) => w === before[i] ? [] : [i]);
	const isPlace = (i: number) => words[i].includes('/') && posix.dirname(words[i]) === posix.dirname(before[i]);
	if (before.length !== words.length || !at.every(isPlace) || at.length && !folder) {
		return undefined;
	}
	const whole = (w: string) => posix.resolve(folder ?? '/', w.replace(/^\w+=/, ''));
	return at.map(i => ({ before: whole(before[i]), now: whole(words[i]) }));
}

/** It is one for results: what the earlier run left is there, and nothing is at the new one yet. `sums`: what is at both, by their contents. */
export const isNewPlace = (p: IOtherPlace, sums: ReadonlyMap<string, string> | undefined): boolean => sums?.get(p.now) === '' && !!sums.get(p.before);

const someOf = (all: readonly string[], n: number) => `${all.slice(0, n).join(', ')}${all.length > n ? ` and ${all.length - n} more` : ''}`;

/** What stands in the line now and did not the last time, and the other way round. */
function differenceOf(then: ILine, now: ILine, isElsewhere: boolean): string {
	const parts = (['before', 'behind'] as const).flatMap(at => {
		const more = now[at].filter(t => !then[at].includes(t));
		const gone = then[at].filter(t => !now[at].includes(t));
		return [more.length ? `${at} it there is now ${someOf(more, 3)}` : '', gone.length ? `${at} it there is no more ${someOf(gone, 3)}` : ''].filter(t => t);
	});
	parts.unshift(...isElsewhere ? ['another place for its results'] : []);
	return parts.length ? `What differs in the line: ${parts.join('; ')}.` : 'The line is the same as the last time.';
}

/** "playing": [false, true], paused=0. The numbers count only as nothing or something: times and sizes are others in each run. */
const VALUE = /(?<![\w.-])["']?([A-Za-z_][\w.-]*)["']?\s*[:=]\s*(\[[^[\]{}]*\]|true\b|false\b|-?\d+(?:\.\d+)?(?![\w.:/-]))/gi;
const valueOf = (text: string): string | undefined => /^(?:true|false)$/i.test(text) ? text.toLowerCase() : /^-?\d/.test(text) ? Number(text) ? 'not 0' : '0' : undefined;

/** The yes/no values and numbers of an output by their names, each with the first word of its line in front. */
function valuesIn(lines: readonly string[]): Map<string, string> {
	const all = new Map<string, string[]>();
	for (const line of lines) {
		const label = /^[A-Za-z_][\w.-]*(?=\s*[ {[:])/.exec(line)?.[0];
		for (const [, name, value] of line.matchAll(VALUE)) {
			const values = (value.startsWith('[') ? value.slice(1, -1).split(',').map(v => v.trim().replace(/^["']|["']$/g, '')) : [value]).flatMap(v => valueOf(v) ?? []);
			const key = label && label !== name ? `${label}.${name}` : name;
			if (values.length) {
				all.set(key, [...all.get(key) ?? [], ...values]);
			}
		}
	}
	return new Map([...all].map(([key, values]) => [key, short(values.join(','), 40)]));
}

/** What came out of a run, as far as the program can read it: which values are others than the last time, else what failed, else its last lines. `known`: the newest value of each name. */
function cameOut(command: string, text: string, check: string, known: Map<string, string>): string {
	const exit = /(?<!\\)"exit_code"\s*:\s*(-?\d+)/.exec(text)?.[1];
	const end = /(?<!\\)"status"\s*:\s*"stopped/.test(text) ? 'stopped before its end' : exit && exit !== '0' ? `ended with ${exit}` : '';
	const lines = shownOf(text).split(/\r?\n/).map(l => l.trim()).filter(l => /[\p{L}\p{N}]/u.test(l));
	const values = valuesIn(lines);
	const both = [...values].filter(([key]) => known.has(key));
	const others = both.filter(([key, value]) => known.get(key) !== value).map(([key, value]) => `${key} ${known.get(key)} -> ${value}`);
	values.forEach((value, key) => known.set(key, value));
	const { places } = failingPlaces(command, text, [check]);
	const said = others.length ? `now otherwise: ${someOf(others, 4)}` : both.length > 2 ? `the same ${both.length} values as before` : places.length ? someOf(places.map(p => short(p, 80)), 3) : lines.slice(-2).map(l => short(l, 90)).join(' / ');
	return short([end, said].filter(t => t).join(', ') || 'nothing was printed', TRIED.chars);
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

/** Whether nothing but the check itself was changed. */
const onlyThis = (changed: readonly string[], check: string) => changed.length > 0 && changed.every(f => f === check);

/** AI-89: after the first question, or when one step fails in the same way again and again. `own`: the check is a script of his own. */
function askedAgain(known: readonly string[], own: string | undefined, isOnlyChange: boolean): string {
	return [
		...known,
		'AnyAgent asks. Write the answer as text at the beginning of your next reply, one or two lines for each, and make your next call in the same reply:',
		'1. What did each of these runs show you?',
		'2. What will you change now, and why will it come out otherwise this time?',
		...(own ? [`3. "${own}" is your own script${isOnlyChange ? ', and nothing else was changed' : ''}: is the work wrong, or the script? Which fact shows it? When you do not know, look at the state itself at that moment (a picture, what is there, the values) before you change one of them.`] : []),
		`You decide. With an answer to 2 go on, any command runs. Without one, go on with what does not need this, and come back to it later. What is still open at the end is told as open in your answer, never as done.`
	].join('\n');
}
