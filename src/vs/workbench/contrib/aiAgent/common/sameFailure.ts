/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { classifyCommand } from './commandKind.js';
import { isSameFile } from './fileProgress.js';

/*
 * CI-269: the same failure in the results of a goal, counted by code.
 *
 * Real case (2026-12-24): the program under test crashed each time a file was opened. The check script said "Target crashed",
 * then twice "Target page, context or browser has been closed". The agent took it for a fault of its script, changed the
 * script and ran it again. Nothing stopped it: each command ended with exit code 0 (the program ran in the background, its
 * output was shown with cat), the steps were rated "partly" (no two "not" in a row, no doubt about a "met"), and the model
 * call that compares the steps named the approach "open" each time.
 *
 * So the results themselves are compared. The unit is a run of a check (a command that runs something), not a look at its
 * output: a run counts once, however often its output is read.
 * - crash: a program crashed, or its page / browser was closed. One family, in any check of the goal.
 * - killed: ended by force or out of memory. timeLimit: the same check was stopped at its time limit.
 * - message: the same error lines (all of them) of the same check, or of a copy of it.
 * False alarms are worse than a late reminder: fewer or other errors are another failure, a command that only looks at
 * something is no run, a failure that the step expected does not count, nor a `message` the step was "met" with.
 * The count ends when the check gives what it should, or when a cause was shown by a step and something else than the check
 * was changed since. What happens at the second and third time: intentPlan.ts, with the cause of goalProgress.ts.
 */

export type FailureKind = 'crash' | 'killed' | 'timeLimit' | 'message';

/** The same failure of a goal (saved with it). */
export interface IFailureRecord {
	readonly kind: FailureKind;
	/** What makes it the same one (kind message: its error lines without what changes from run to run). */
	readonly key: string;
	times: number;
	/** The steps that showed it, with the original line (the first and the newest ones; no 0: an earlier round of the run). */
	seen: { no: number; line: string }[];
	/** The checks that failed so ("check.mjs", "npm test"). */
	checks: string[];
	/** The files changed since it came first. */
	changed: string[];
	/** What the failing programs used, as measured (CI-263). */
	use?: string;
	/** A step showed its cause. */
	causeShown?: true;
}

/** From this time on the cause comes before the next change. */
export const FAILURE_STOP_AT = 3;
const MAX_RECORDS = 6;
const MAX_LINE = 200;
const MAX_LINES = 40;

// ----- what a command runs -----

const SCRIPT = /^[^\s=]*?([^\\/\s=]+\.(?:[cm]?[jt]sx?|py|rb|pl|php|sh|bash|zsh|ps1|bat|cmd|lua|r|jl|go|swift|kts?|java|exe))$/i;
const INTERPRETER = /^(?:node|deno|bun|tsx|ts-node|npx|python[\d.]*|ruby|perl|php|bash|sh|zsh|lua|go|swift|java|pwsh|powershell)$/i;
/** Neither a check nor worth a count: they prepare the shell or a run. */
const NO_CHECK = /^(?:cd|pgrep|ps|jobs|export|set|unset|source|\.|kill|pkill|killall|mkdir|touch|rm|rmdir|cp|mv|ln|chmod|sleep|wait|echo|printf|true|false|exit)$/;
const WRAPPER = /^(?:env|nohup|time|timeout|gtimeout|nice|caffeinate|command|exec|xvfb-run)$/;
const isWrapper = (word: string) => /^\w+=/.test(word) || WRAPPER.test(baseName(word));

interface IRunCommand {
	/** Script files, or a program with its first words ("npm test"). Empty: it only looks at something. */
	readonly checks: readonly string[];
	/** The files its output goes to. */
	readonly outputs: readonly string[];
	/** Copied or renamed scripts: [new, old]. */
	readonly copies: readonly (readonly [string, string])[];
	/** Its exit code is not that of the program (a pipe, `; echo`, `|| true`, in the background). */
	readonly masked: boolean;
	/** The commands that edit files (sed -i, patch, git). */
	readonly edits: boolean;
}

const baseName = (p: string) => p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? p;

export function readRunCommand(command: string): IRunCommand {
	const all = classifyCommand(command);
	const checks: string[] = [];
	const copies: [string, string][] = [];
	let edits = false;
	const outputs = [...command.matchAll(/(?:(?<![=\-])>>?|\btee(?:\s+-a)?)\s*(["']?)([^\s"';&|()<>]+)\1/g)].map(m => m[2]).filter(p => !p.startsWith('/dev/'));
	for (const s of all.segments) {
		const text = command.slice(s.words[0]?.s ?? 0, s.end);
		let words = s.words.map(w => w.v);
		const wrapped = isWrapper(words[0] ?? '');
		while (words.length && (isWrapper(words[0]) || (wrapped && /^(?:-.*|[\d.]+[smh]?)$/.test(words[0])))) {
			words = words.slice(1);
		}
		const name = baseName(words[0] ?? '');
		const scripts = words.map(w => SCRIPT.exec(w)?.[1]).filter((w): w is string => !!w);
		if (/^(?:cp|mv)$/.test(name) && scripts.length === 2) {
			copies.push([scripts[1], scripts[0]]);
		}
		edits ||= /^(?:sed|perl|patch|git)$/.test(name) && classifyCommand(text).kind !== 'read';
		if (!name || NO_CHECK.test(name) || classifyCommand(words.length === s.words.length ? text : words.join(' ')).kind === 'read') {
			continue;
		}
		const script = INTERPRETER.test(name) || SCRIPT.test(words[0]) ? scripts[0] : undefined;
		checks.push(script ?? [name, ...words.slice(1).filter(w => /^[\w:@./-]+$/.test(w) && !w.startsWith('-')).slice(0, 2)].join(' '));
	}
	return { checks: [...new Set(checks)], outputs, copies, masked: all.piped || /[;&|\n]\s*\S/.test(command.replace(/&&/g, '').replace(/\d?>&\d/g, '')) || /&\s*\)?\s*$/.test(command), edits };
}

/** A check that is a file of its own (not "npm test"). */
const isScript = (check: string) => SCRIPT.test(check);

// ----- the failure in a result -----

export interface IFailure {
	readonly kind: FailureKind;
	readonly key: string;
	/** The original line. */
	readonly line: string;
}

/** The small table of words. `own`: the words say it on their own; else the line must be an error. */
const FAMILIES: readonly { readonly kind: FailureKind; readonly words: RegExp; readonly own?: true }[] = [
	{ kind: 'killed', own: true, words: /\bheap out of memory\b|\bOOMKilled\b|^(?:\S+:\s)*Killed(?:: 9)?(?:\s|$)|\bended by the signal SIGKILL\b|\brunning out of memory\b.*\bAnyAgent stopped\b/ },
	{ kind: 'killed', words: /\bout of memory\b|\bSIGKILL\b/i },
	{ kind: 'crash', own: true, words: /\bsegmentation fault\b|\bcore dumped\b|\babort trap\b|\bbus error\b|\billegal instruction\b|\brender(?:er)?[- ]process[- ]gone\b|\bended by the signal SIG(?:SEGV|ABRT|BUS|ILL|TRAP|FPE)\b/i },
	{ kind: 'crash', words: /\b(?:target|page|tab|browser|window|renderer|process|program|app|application|worker|kernel|server|simulator)\b[^:;"{}]{0,40}\bcrashed\b|\bSIG(?:SEGV|ABRT|BUS|ILL|TRAP|FPE)\b|\bEXC_BAD_ACCESS\b|\baccess violation\b/i },
	{ kind: 'crash', words: /\b(?:target|page|tab|browser|browser context|renderer)\b(?:[^:;"{}]{0,30}\b(?:has been|have been|was|is|already))? (?:closed|disconnected)\b/i }
];
const SIGNAL_EXIT: Readonly<Record<number, FailureKind>> = { 132: 'crash', 133: 'crash', 134: 'crash', 135: 'crash', 136: 'crash', 138: 'crash', 139: 'crash', 137: 'killed', 124: 'timeLimit' };

const PASS_LINE = /^\s*(?:[\u2713\u2714\u221A]|ok\b|\[?pass(?:ed)?\b|#\s)/i;
const ERROR_WORD = /(?:error|exception|fatal|panic|uncaught|unhandled)\b/i;
/** An error line whatever the exit code says. */
const STRICT = /^\W*(?:FAILED|FAIL|FATAL|fatal)\b|^\s*(?:[\u2717\u2718\u2715\u2716\u274C]|not ok\b)|(?::|\.\.\.)\s*FAILED\s*$|^\s*(?:Uncaught\s+)?[A-Za-z_.]*(?:Error|Exception)\b[^:]*:|\berror(?: \w+\d+)?:|^error(?:\[\w+\])?:/;
const LOOSE = /\b\w*(?:error|exception)s?\b|\b(?:failed|failing|failures?|fatal|panic|cannot|can't|not found|denied|refused|unexpected|expected)\b/i;
/** The title of a failed test: which one failed makes the difference. */
export const TEST_TITLE = /^\s*(?:\d+\)|[\u2717\u2718\u00D7\u2715\u2716\u274C\u25CF]|not ok\b|--- FAIL\b)/;
/** Also "FATAL none", "error: null": what a script prints when nothing went wrong. */
const NOTHING_FAILED = /\b(?:0|no) (?:errors?|failures?|failed|failing|problems?)\b|\b(?:errors?|fatal|exceptions?|failures?|failed)["']?\s*[:=]?\s+(?:none|null|undefined|false|nil|0|""|''|\[\]|\{\})\s*[,;.]?\s*$/i;
const PASS_SUMMARY = /\b[1-9]\d* (?:passing|passed)\b|\ball (?:\w+ )?pass(?:ed)?\b/i;
const FAIL_SUMMARY = /\b[1-9]\d* (?:failing|failed|errors?|failures?)\b/i;
/** Also "NODE_EXIT:1". ("code: 404" is the answer of a server.) */
const PRINTED_EXIT = /(?:\b|_)(?:exit|exit[_ ]?code|exit[_ ]?status|rc|code(?=\s*[=:]\s*1?\d{1,2}\b))\s*[=:]\s*(\d{1,3})\b/i;

/** A line without what changes from run to run: times, places, ids, long numbers, folders, temporary names, the script's name. */
export function plainErrorLine(line: string, scripts: readonly string[] = []): string {
	let t = line.replace(/\x1b\[[\d;]*[A-Za-z]/g, '');
	t = t.replace(/(?:file:\/\/)?(?:[A-Za-z]:)?(?:[\\/][\w.@%+~-]+){2,}[\\/]?/g, p => /[\\/](?:tmp|temp|T|var[\\/]folders)[\\/]/i.test(p) ? '<temp>' : baseName(p));
	for (const s of scripts.filter(isScript)) {
		t = t.split(s).join('<script>');
	}
	return t
		.replace(/\d{4}-\d\d-\d\d(?:[T ][\d:.,]+(?:Z|[+-]\d\d:?\d\d)?)?|\b\d{1,2}:\d\d:\d\d(?:[.,]\d+)?\b/g, '<time>')
		.replace(/\b(?:0x[0-9a-f]+|[0-9a-f]{8}-[0-9a-f-]{20,}|(?=[0-9a-f]*\d)[0-9a-f]{8,})\b/gi, '#')
		.replace(/:\d+(?::\d+)?(?=\D|$)|\(\d+,\s*\d+\)|\b(?:line|pid|port|column|attempt)\s*[:=#]?\s*\d+/gi, ':#')
		.replace(/\b\d+(?:\.\d+)?\s*(?:ms|s|sec|secs|seconds?|minutes?|min|[KMG]i?B|bytes)\b/gi, '#')
		.replace(/\d{5,}/g, '#')
		.replace(/\s+/g, ' ').trim().toLowerCase();
}

/** The original line, short: from the error on. */
function shownLine(line: string, at = 0): string {
	const start = Math.max(0, ...[...line.slice(0, at + 1).matchAll(/\b[A-Za-z_.]*(?:Error|Exception)\s*:/g)].map(m => m.index));
	const t = line.slice(start).replace(/\s+/g, ' ').trim().replace(/["'}\] ]+$/, '');
	return t.length > MAX_LINE ? `${t.slice(0, MAX_LINE - 3)}...` : t;
}

export interface IRunOutput {
	readonly text: string;
	readonly exit?: number;
	readonly timedOut?: boolean;
	/** The exit code is not that of the program. */
	readonly masked?: boolean;
	/** The words about its programs (CI-263). */
	readonly use?: string;
}

/** "exit=1" in the output of "node check.mjs > out.txt; echo exit=$?"; 0: none that says so. */
const printedExit = (lines: readonly string[]) => lines.map(l => Number(PRINTED_EXIT.exec(l)?.[1] ?? 0)).find(x => x > 0) ?? 0;

/** Its last command ended with 0, but it says "4 failing", or the exit code of the program was printed: that is no run that passed. */
const saysFailed = (text: string) => { const lines = text.split(/\r?\n/).filter(l => !PASS_LINE.test(l)); return !!printedExit(lines) || lines.some(l => FAIL_SUMMARY.test(l)); };

/** The failure a run's output shows; undefined: none. `noise`: lines that also came with a run that passed. */
export function failureIn(o: IRunOutput, scripts: readonly string[] = [], noise: ReadonlySet<string> = new Set()): IFailure | undefined {
	const lines = o.text.split(/\r?\n/).filter(l => l.trim() && !PASS_LINE.test(l));
	const exit = o.exit || printedExit(lines);
	const passed = !exit && !o.timedOut && PASS_SUMMARY.test(o.text) && !FAIL_SUMMARY.test(o.text);
	if (passed) {
		return undefined;
	}
	for (const f of FAMILIES) {
		for (const l of [...lines, ...(o.use ? [o.use] : [])]) {
			const m = f.words.exec(l);
			// without an error word it must be how the line starts ("Renderer process crashed")
			if (m && (f.own || ERROR_WORD.test(l.slice(0, m.index)) || /^\W*(?:the )?$/i.test(l.slice(0, m.index)))) {
				const plain = plainErrorLine(shownLine(l, m.index), scripts);
				if (!noise.has(plain)) {
					return { kind: f.kind, key: plain, line: shownLine(l, m.index) };
				}
			}
		}
	}
	if (o.timedOut || SIGNAL_EXIT[exit]) {
		const kind = o.timedOut ? 'timeLimit' : SIGNAL_EXIT[exit];
		return { kind, key: kind, line: o.timedOut ? 'stopped after its time limit' : `exit code ${exit}` };
	}
	if (!exit && !o.masked) {
		return undefined;
	}
	// (AI-44: "FAIL the menu opens" is one in both cases. Only the line that counts them was found, and with an exit code of 1 not even that)
	const failed = !!exit || saysFailed(o.text);
	const isError = (l: string) => (STRICT.test(l) || (failed && LOOSE.test(l))) && !NOTHING_FAILED.test(l) && !/^\s*Traceback/.test(l);
	// an assertion says little on its own: the line before it (often the test) belongs to it
	const errors = lines.filter((l, i) => isError(l) || TEST_TITLE.test(l) || (/assert|expected/i.test(lines[i + 1] ?? '') && isError(lines[i + 1]))).slice(0, MAX_LINES)
		.map(l => ({ l, plain: plainErrorLine(l, scripts) })).filter(x => x.plain && !noise.has(x.plain));
	const main = errors.find(x => ERROR_WORD.test(x.l)) ?? errors.find(x => isError(x.l));
	if (!main) {
		return undefined;
	}
	const plain = [...new Set(errors.map(x => x.plain))].sort();
	return { kind: 'message', key: plain.join('\n').slice(0, 1500), line: shownLine(main.l) };
}

/** What stands behind the name of a test is what was measured this time: "FAIL the page grows - widths 234 -> 327". */
const MEASURED = /\s+(?:\u2014|\u2013|--?|::|=>|->)\s.*$/;
/** "3 failed, 2 passed" says how many, not what. */
const HOW_MANY = /(?:^|[^\w.])(\d+) (?:failing|failed|failures?|errors?)\b|(?:^|\s)[#\u2139] fail (\d+)/gi;
/** Only a part of what a run printed is shown. */
const SHOWS_PART = /\b(?:tail|head|grep|egrep|rg|awk|cut)\b|\bsed\s+-n\b/;

/**
 * AI-68: the places a run failed at, by the names its output gives them, whatever was said about each this time: "opens
 * "ERROR Timeout 8000ms"" and "opens "ERROR the window is closed"" are one. `count`: how many there are; undefined: only a part
 * of the output is shown, or nothing.
 */
export function failingPlaces(command: string, text: string, scripts: readonly string[] = []): { readonly places: readonly string[]; readonly count: number | undefined } {
	const shown = shownOf(text);
	const places = new Set<string>();
	for (const line of shown.split(/\r?\n/)) {
		if (PASS_LINE.test(line) || /[\u2713\u2714\u221A]/.test(line) || NOTHING_FAILED.test(line) || !(STRICT.test(line) || TEST_TITLE.test(line) || ERROR_WORD.test(line)) || line.replace(HOW_MANY, '') !== line) {
			continue;
		}
		const at = /\b\w*(?:error|exception|fatal|panic)\b/i.exec(line)?.index ?? 0;
		const head = plainErrorLine(line.slice(0, at), scripts).replace(/[\W_]+$/, '');
		// (a place in a file is no name: there each error counts for itself)
		const place = /[a-z]{3}/.test(head) && !/:#/.test(plainErrorLine(line.slice(0, at), scripts)) ? head : plainErrorLine(line, scripts).replace(MEASURED, '');
		if (place) {
			places.add(place);
		}
	}
	const said = [...shown.matchAll(HOW_MANY)].map(m => Number(m[1] ?? m[2])).filter(n => n > 0);
	const isPart = SHOWS_PART.test(command) || /the middle of long output is left out/.test(text);
	return { places: [...places].slice(0, MAX_LINES), count: said.length ? said.at(-1) : places.size && !isPart ? places.size : undefined };
}

/** "loginWorks "ERROR Timeout ..."", "TypeError: x is not a function", "FAIL: the menu opens". In a test's own name ("TestParseError::test_it") it is no error. */
const SAYS_ERROR = /(?<![\w:.])[A-Z]\w*(?:Error|Exception)(?=\s*(?::(?!:)|$))|\bERROR\b(?!\w)|\bpanic:/;
const SAYS_FAIL = /^\W*(?:FAIL(?:ED)?|FATAL)\b[\]:\s]+\S|\w.*(?::|\.\.\.)\s*FAILED$/;
/** What went well, the sum of all, where it was, and the fields of an error that is printed as a whole: the line with its text says more. */
const NO_FAULT = /\bPASS(?:ED)?\b|^\s*=== |^\W*(?:overall|total|summary|results?|status)\b|^\s*at\s|^\s*(?:name|code|type|kind|stack|cause|generatedMessage|operator)\s*:/i;

/** AI-89: one failure a run printed. `line`: for whoever reads it. */
export interface IFault { readonly key: string; readonly line: string }

/**
 * AI-89: the failures a run printed, each by the words of its line, without what is another one in every run. What is not surely a
 * failure is left out, and when only the titles of tests are to be seen and no error, it is not known how they failed: then none.
 */
export function faultsIn(text: string, scripts: readonly string[] = []): readonly IFault[] {
	const all = new Map<string, IFault>();
	let isTold = false;
	for (const line of shownOf(text).split(/\r?\n/)) {
		// (its text goes on in the same line, often with written line breaks and what it waited for behind them)
		const l = line.split(/\\n|Call log:/)[0].replace(/\x1b\[[\d;]*[A-Za-z]/g, '').trim();
		const at = SAYS_ERROR.exec(l);
		const isFail = SAYS_FAIL.test(l);
		if (PASS_LINE.test(l) || /[\u2713\u2714\u221A]/.test(l) || NO_FAULT.test(l) || NOTHING_FAILED.test(l) || l.replace(HOW_MANY, '') !== l || !at && !isFail && !TEST_TITLE.test(l)) {
			continue;
		}
		// (behind a bracket it is a list with an error somewhere in it: what a page said, not what the check says)
		if (at && /[[{]/.test(l.slice(0, at.index).replace(/^\W+/, ''))) {
			continue;
		}
		isTold ||= !!at || isFail;
		const key = plainErrorLine(l, scripts).replace(/[^\p{L}\p{N}#]+/gu, ' ').trim();
		if (key.length > 2 && !all.has(key)) {
			all.set(key, { key, line: l.replace(/^[\s"'`=>*#-]+|["'`}\] ]+$/g, '').replace(/\s+/g, ' ') });
		}
	}
	return isTold ? [...all.values()].slice(0, MAX_LINES) : [];
}

/** Everything a run printed, as far as its result has it. */
export function shownOf(text: string): string {
	try {
		const { stdout, stderr, output_in_files: files } = JSON.parse(text) as Record<string, unknown>;
		return [stdout, stderr, ...Object.values(files ?? {})].filter(t => typeof t === 'string').join('\n');
	} catch {
		return `${field(text, 'stdout')}\n${field(text, 'stderr')}`;
	}
}

// ----- what the step expected -----

/** Whether the step said that this failure is what it wants to see. A part with a "no", "if" or "whether" says nothing. */
export function expectsFailure(expect: string | undefined, kind: FailureKind): boolean {
	// allow-any-unicode-next-line
	const words = kind === 'message' ? /\b(?:fail(?:s|ed|ing|ure|ures)?|errors?|rejects?|rejected|refused|refuses|exit code [1-9])\b|报错|失败|拒绝/i : kind === 'timeLimit' ? /\btime(?:s|d)? ?(?:out|limit)\b|超时/i : /\bcrash(?:es|ed)?\b|\bkilled\b|\bSIG[A-Z]{3,}\b|\bexit code 1[23]\d\b|崩溃/i;
	// allow-any-unicode-next-line
	const open = /\b(?:no|not|without|never|none|nothing|zero|gone|fewer|less|if|whether|may|might|instead|or|why)\b|\b0\b|n't|[无没不未非零或]|是否|如果|若|消失|减少|原因/i;
	// allow-any-unicode-next-line
	return !!expect && expect.replace(/"[^"]*"|`[^`]*`/g, '').split(/[,;.，；。、()（）\n]/).some(part => words.test(part) && !open.test(part));
}

// ----- the runs of a goal -----

interface IRun {
	readonly no: number;
	readonly checks: readonly string[];
	readonly outputs: readonly string[];
	readonly masked: boolean;
	readonly background?: string;
	readonly expect?: string;
	counted?: boolean;
	ended?: boolean;
	exit?: number;
}

/** A failure that was seen now, in run `run`. */
export interface ISeenFailure {
	/** The step that showed it. */
	readonly no: number;
	readonly failure: IFailure;
	readonly checks: readonly string[];
	readonly use?: string;
}

/** What the result of a step says: a failure of a run, or a run that ended without one. `unsaid` (AI-44): it ended with a fault, and no line says what it is. */
export interface IStepNews {
	readonly unsaid?: { readonly checks: readonly string[]; readonly exit: number };
	readonly failed?: ISeenFailure;
	readonly passed?: { readonly no: number; readonly checks: readonly string[]; readonly plain: readonly string[] };
}

const field = (text: string, name: string): string => {
	const raw = new RegExp(`"${name}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)`).exec(text)?.[1] ?? '';
	try {
		return JSON.parse(`"${raw}"`);
	} catch {
		return raw.replace(/\\n/g, '\n').replace(/\\"/g, '"');
	}
};

/** Only what was measured: the hint of CI-263 is a guess about the cause. */
const measured = (t: string) => t.replace(/\s*Memory that only grows, or cores that stay busy[^.]*\./g, '').replace(/ They go on until you stop them\./g, '').replace(/\s+/g, ' ').trim();

/** Which runs there were and what came of them (this round of the run only). */
export class RunWatch {
	private readonly runs: IRun[] = [];
	private readonly copyOf = new Map<string, string>();
	private use = '';
	private lastRunOfUse = 0;
	/** Error lines that also come when all is well. */
	readonly noise = new Set<string>();

	/** The first name of a script that was copied or renamed. */
	original(check: string): string {
		for (let i = 0; i < 5; i++) {
			const from = this.copyOf.get(check);
			if (!from) {
				break;
			}
			check = from;
		}
		return check;
	}

	/** Whether a command edits files (sed -i, patch, git). */
	static edits(command: string): boolean {
		return readRunCommand(command).edits;
	}

	/** Whether these files, which the command changed, are more than what it printed or left in a temporary folder. */
	static changesMore(command: string, files: readonly string[], isTemporary: (path: string) => boolean): boolean {
		const { edits, outputs } = readRunCommand(command);
		return edits || files.some(f => isScript(f) || (!isTemporary(f) && !outputs.some(o => isSameFile(f, o))));
	}

	/** The checks a command would run. */
	checksOf(command: unknown): string[] {
		return typeof command === 'string' ? readRunCommand(command).checks.map(c => this.original(c)) : [];
	}

	/** The result of a step that runs or looks at something. */
	result(no: number, tool: string, args: Record<string, unknown>, text: string, expect?: string): IStepNews | undefined {
		if (!/(^|_)run_command$/.test(tool)) {
			return /(^|_)(?:run|execute)_/.test(tool) ? this.toolRun(no, tool, args, text, expect) : typeof args.path === 'string' && !/(^|_)(?:write|edit|delete)_/.test(tool) ? this.look(no, args.path, { text: field(text, 'content') || text }, text, expect) : undefined;
		}
		const use = measured([field(text, 'resources'), field(text, 'background_programs')].filter(Boolean).join(' '));
		if (use) {
			this.use = use;
			this.lastRunOfUse = this.runs.at(-1)?.no ?? no;
		}
		for (const m of field(text, 'background_ended').matchAll(/(\S+) \((?:exit code (\d+)|stopped)/g)) {
			const run = this.runs.find(r => r.background === m[1]);
			if (run) {
				run.ended = true;
				run.exit = Number(m[2] ?? 1);
			}
		}
		const status = field(text, 'status');
		const exit = /"exit_code"\s*:\s*(-?\d+)/.exec(text)?.[1];
		const out: IRunOutput = { text: `${field(text, 'stdout')}\n${field(text, 'stderr')}`, ...(exit !== undefined ? { exit: Number(exit) } : {}), ...(status.startsWith('stopped after the time limit') ? { timedOut: true } : {}), ...(use ? { use } : {}) };
		const id = args.background_id ?? (/"background_id"\s*:/.test(text) ? field(text, 'background_id') : undefined);
		const known = id !== undefined ? this.runs.find(r => r.background === id) : undefined;
		if (known) {
			if (exit !== undefined && !/^stopped (?:as|by)/.test(status)) {
				known.ended = true;
				known.exit = Number(exit);
			}
			return this.news(known, no, { ...out, masked: known.masked }, expect);
		}
		if (typeof args.command !== 'string' || (exit === undefined && !id) || /^stopped (?:as you|by the user)/.test(status)) {
			// it was not started, or the user or the agent ended it
			return undefined;
		}
		const cmd = readRunCommand(args.command);
		cmd.copies.forEach(([to, from]) => { if (to !== from) { this.copyOf.set(to, from); } });
		if (!cmd.checks.length) {
			return this.look(no, args.command, out, text, expect);
		}
		const left = /&\s*\)|&\s*$|&\s*;|&\s*echo|&\s+/.test(args.command.replace(/&&|\d?>&\d|&>/g, '')) && !/\bwait\b/.test(args.command);
		const run: IRun = {
			no, checks: cmd.checks.map(c => this.original(c)), outputs: [...cmd.outputs, field(text, 'output_file')].filter(Boolean), masked: cmd.masked,
			...(id ? { background: String(id) } : {}), ...(expect ? { expect } : {}), ...(id || left ? {} : { ended: true, exit: Number(exit) })
		};
		this.runs.push(run);
		this.runs.splice(0, Math.max(0, this.runs.length - 60));
		return this.news(run, no, { ...out, masked: cmd.masked }, expect);
	}

	/** A look at the output file of a run: the failure is that run's. */
	private look(no: number, where: string, out: IRunOutput, _text: string, expect: string | undefined): IStepNews | undefined {
		const run = [...this.runs].reverse().find(r => r.outputs.some(p => (baseName(p).length > 1 && where.includes(p)) || (baseName(p).length > 5 && baseName(where) === baseName(p))));
		if (run && !run.background && !run.ended && out.text.trim()) {
			// started with & : its output is all that says it ended (a check "met" decides)
			run.ended = true;
		}
		return run && this.news(run, no, { text: out.text, masked: true, ...(out.use ? { use: out.use } : {}) }, expect);
	}

	/** A ticket, a component or a workflow that was run. */
	private toolRun(no: number, tool: string, args: Record<string, unknown>, text: string, expect: string | undefined): IStepNews | undefined {
		const error = /"success"\s*:\s*false/.test(text) ? field(text, 'error') : '';
		if (/^Not (?:run|started|allowed)/.test(error)) {
			return undefined;
		}
		const what = `${tool.replace(/^anyagent_/, '')} ${Object.values(args).filter(v => typeof v === 'string' && v.length <= 80).slice(0, 2).join(' ')}`.trim();
		return this.news({ no, checks: [what], outputs: [], masked: false, ended: true, exit: error ? 1 : 0, ...(expect ? { expect } : {}) }, no, { text: error, exit: error ? 1 : 0 }, expect);
	}

	private news(run: IRun, no: number, o: IRunOutput, expect: string | undefined): IStepNews | undefined {
		if (run.counted) {
			return undefined;
		}
		const failure = failureIn(o, run.checks, this.noise);
		if (failure) {
			if (expectsFailure(expect, failure.kind) || expectsFailure(run.expect, failure.kind)) {
				return undefined;
			}
			run.counted = true;
			const use = o.use || (this.lastRunOfUse >= run.no ? this.use : '');
			return { failed: { no, failure, checks: run.checks, ...(use ? { use } : {}) } };
		}
		// a run in the background that only started says nothing yet
		const unsaid = run.ended ? run.exit || printedExit(o.text.split(/\r?\n/)) : 0;
		return unsaid ? { unsaid: { checks: run.checks, exit: unsaid } } : run.ended && !run.exit && o.text.trim() && !saysFailed(o.text) ? { passed: { no, checks: run.checks, plain: o.text.split(/\r?\n/).filter(l => LOOSE.test(l)).slice(0, MAX_LINES).map(l => plainErrorLine(l, run.checks)) } } : undefined;
	}
}

// ----- the records of the goals -----

const sameChecks = (a: readonly string[], b: readonly string[]) => a.some(c => b.includes(c));

/** Whether `f` is the failure of record `r`. `derived`: whether a check was written since the failure came first (a rewritten check). */
function isSame(r: IFailureRecord, s: ISeenFailure, derived: (check: string, since: number) => boolean): boolean {
	if (r.kind !== s.failure.kind || (r.kind === 'message' && r.key !== s.failure.key)) {
		return false;
	}
	if (r.kind === 'crash' || r.kind === 'killed' || sameChecks(r.checks, s.checks)) {
		return true;
	}
	// two scripts with a slip of the pen are no repeated failure
	return !/^\W*(?:syntax|indentation)error/m.test(s.failure.key) && r.checks.some(isScript) && s.checks.some(c => isScript(c) && derived(c, r.seen[0].no));
}

/**
 * Counts a failure for a goal; returns its record. A crash with the very same line that another goal had goes on with that
 * goal's count (`others`): the program under test is the same.
 */
export function countFailure(own: IFailureRecord[], others: readonly IFailureRecord[][], s: ISeenFailure, derived: (check: string, since: number) => boolean): IFailureRecord {
	let r = own.find(x => isSame(x, s, derived));
	if (!r && (s.failure.kind === 'crash' || s.failure.kind === 'killed')) {
		for (const list of others) {
			const i = list.findIndex(x => x.kind === s.failure.kind && x.seen.some(y => plainErrorLine(y.line, x.checks) === s.failure.key));
			if (i >= 0) {
				own.push(r = list.splice(i, 1)[0]);
				break;
			}
		}
	}
	if (!r) {
		own.push(r = { kind: s.failure.kind, key: s.failure.key, times: 0, seen: [], checks: [], changed: [] });
		own.splice(0, Math.max(0, own.length - MAX_RECORDS));
	}
	r.times++;
	r.seen.push({ no: s.no, line: s.failure.line });
	if (r.seen.length > 5) {
		r.seen.splice(1, 1);
	}
	r.checks.push(...s.checks.filter(c => !r.checks.includes(c)));
	if (s.use) {
		r.use = s.use.length > 300 ? `${s.use.slice(0, 297)}...` : s.use;
	}
	delete r.causeShown;
	return r;
}

/** A file was changed: noted; returns the records without those whose cause was shown and which are not only a change of the check. */
export function afterFileChange(records: IFailureRecord[], files: readonly string[], original: (check: string) => string): IFailureRecord[] {
	const names = files.map(baseName).filter(Boolean);
	for (const r of records) {
		r.changed.push(...names.filter(f => !r.changed.includes(f)));
		r.changed.splice(0, Math.max(0, r.changed.length - 5));
	}
	return records.filter(r => !(r.causeShown && names.some(f => !r.checks.includes(original(f)))));
}

const WHAT: Readonly<Record<FailureKind, string>> = { crash: 'a program crashed or was closed', killed: 'a program was ended by force or ran out of memory', timeLimit: 'the check was stopped at its time limit', message: 'the same error' };

const list = (a: readonly (string | number)[]) => a.length > 1 ? `${a.slice(0, -1).join(', ')} and ${a.at(-1)}` : String(a[0] ?? '');

/** "3 times (steps 40, 44 and 48)" */
export function failureTimes(r: IFailureRecord): string {
	const now = r.seen.filter(s => s.no > 0).map(s => s.no);
	const where = [now.length ? `step${now.length > 1 ? 's' : ''} ${r.times > r.seen.length ? `${now[0]} ... ${list(now.slice(1))}` : list(now)}` : '', r.seen.some(s => !s.no) ? `${now.length ? 'and ' : ''}in an earlier round` : ''].filter(Boolean).join(' ');
	return `${r.times} time${r.times === 1 ? '' : 's'}${where ? ` (${where})` : ''}`;
}

/** The facts, one per line: the original lines, what was changed meanwhile, what the programs used. */
function failureFacts(r: IFailureRecord, original: (check: string) => string): string {
	const lines = r.seen.filter((s, i) => r.seen.findIndex(x => x.line === s.line) === i);
	const onlyCheck = r.changed.length > 0 && r.changed.every(f => r.checks.includes(original(f)));
	return [
		...lines.map(s => `${s.no ? `Step ${s.no}` : 'Earlier'}: ${s.line}`),
		r.changed.length ? `Changed since the first time: ${r.changed.join(', ')}${onlyCheck ? ' (only the check itself)' : ''}.` : 'No file was changed since the first time.',
		...(r.use ? [`Measured: ${r.use}`] : [])
	].join('\n');
}

export function failureAgainMessage(r: IFailureRecord, original: (check: string) => string): string {
	return `SAME FAILURE, ${failureTimes(r)}: ${WHAT[r.kind]}.\n${failureFacts(r, original)}`;
}

export function failureStopMessage(r: IFailureRecord, original: (check: string) => string): string {
	return `STOP: FIND THE CAUSE FIRST. The same failure came ${failureTimes(r)}: ${WHAT[r.kind]}.\n${failureFacts(r, original)}\nBefore the next change or the next run of this check, run or read one small thing that shows why it happens. If that needs a change or this check, send last_decision "diagnose: <what it will show>" with it. Then send last_decision "cause: <the cause>, shown by step <n>" and go on with what follows from it.`;
}

export function failureNotRunMessage(r: IFailureRecord, noCheckYet: boolean): string {
	return `Not run: the same failure came ${r.times} times (${r.seen.at(-1)?.line ?? ''}), and ${noCheckYet ? 'no step since then shows a cause' : 'its cause is not known yet'}. First run or read one small thing that shows it (a change or this check only for that: last_decision "diagnose: <what it will show>"), then send last_decision "cause: <the cause>, shown by step <n>" with this call.`;
}

/** One line for the list of what was tried (from the second time on). */
export function failureLines(records: readonly IFailureRecord[] | undefined): string[] {
	return (records ?? []).filter(r => r.times > 1).map(r => `Same failure ${failureTimes(r)}: ${r.seen.at(-1)?.line ?? r.kind}`);
}

const KINDS: readonly string[] = ['crash', 'killed', 'timeLimit', 'message'];
const texts = (v: unknown, max: number) => (Array.isArray(v) ? v : []).filter((x): x is string => typeof x === 'string').slice(-max);

/** Saved records (Continue): step numbers start again in every round. */
export function readFailures(value: unknown): IFailureRecord[] {
	return (Array.isArray(value) ? value as Partial<IFailureRecord>[] : []).filter(r => !!r && KINDS.includes(r.kind!) && typeof r.key === 'string' && Number(r.times) > 0).slice(-MAX_RECORDS).map((r): IFailureRecord => ({
		kind: r.kind!, key: r.key!, times: Math.floor(Number(r.times)),
		seen: (Array.isArray(r.seen) ? r.seen : []).filter(s => typeof s?.line === 'string').slice(-2).map(s => ({ no: 0, line: s.line })),
		checks: texts(r.checks, 20), changed: texts(r.changed, 5), ...(typeof r.use === 'string' ? { use: r.use } : {}), ...(r.causeShown ? { causeShown: true as const } : {})
	})).filter(r => r.seen.length);
}

export function mapFailures(records: readonly IFailureRecord[], f: (text: string) => string): IFailureRecord[] {
	return records.map(r => ({ ...r, key: f(r.key), seen: r.seen.map(s => ({ ...s, line: f(s.line) })), checks: r.checks.map(f), changed: r.changed.map(f), ...(r.use ? { use: f(r.use) } : {}) }));
}
