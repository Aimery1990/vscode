/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { groupByMap } from '../../../../../base/common/collections.js';
import { isMacintosh, isWindows } from '../../../../../base/common/platform.js';
import { env as processEnv } from '../../../../../base/common/process.js';
import { escapeRegExpCharacters } from '../../../../../base/common/strings.js';
import { IWriteLimit } from '../../../../../platform/git/common/writeLimit.js';
import { parseAccessRefusal } from '../../common/aiAgentAccessRefusal.js';
import { changeWords, IAiRunLimit, ILimitedEnd, ILimitedResult, ILimitedRun, ILimitGrants, limitHint, NO_GRANTS, outsideNeeds } from '../../common/aiRunLimit.js';
import { ICodingToolContext, RUN_COMMAND_TOOL } from '../../common/codingTools.js';
import { filesOfCommand } from '../../common/commandFiles.js';
import { classifyCommand } from '../../common/commandKind.js';
import { askWhere, buildEnded, isOwnLog, isTemporary, maybeBuilt } from '../../common/orchestration/builtProgram.js';
import { IAskingRun } from '../../common/permissionRequest.js';
import { IAgentPermissionsService } from '../agentPermissionsService.js';
import { ICodingToolRun, IToldWhenSilent } from '../codingToolsService.js';
import { ICheckCommandResult, IJobHost } from './jobHost.js';
import { IOwnFiles } from './sharedFiles.js';

/*
 * AI-07: runs the command of a test case (IJobHost.runCheck). It goes through the command tool of the run, so the folders,
 * the protected locations, the environment and the limit of what programs may change hold for it as for every command of
 * the Executor. Two things are different:
 * 1. Nobody is asked. What would have to ask is not run, and the result says why.
 * 2. High-risk commands (delete folders, push, publish, send data ...) are never run, also where the user allowed
 *    commands: the user allowed them for the work, no test needs them, and a test runs again after every attempt.
 *
 * "Not run" is everything that says nothing about the work: a refusal, a missing program, what AnyAgent or the system
 * stopped. A failed test is only a command that ran and ended with an error of its own.
 */

/** Characters of the output that are kept: its end. */
const OUTPUT_MAX = 6000;
/** Of the shorter one of the two outputs, which comes last: the end of the text then shows how both ended. */
const SHORTER_OUTPUT_MAX = 700;

/** What somebody has to know who writes a command for a test. */
export const SHELL_OF_TESTS = isWindows ? 'cmd on Windows' : `bash on ${isMacintosh ? 'macOS (no "timeout", no GNU options, "wc" prints spaces before its number: compare it with -eq)' : 'Linux'}`;

/** A path as a command has it. */
export const quoted = (path: string) => /^[\w./\\:@+-]+$/.test(path) ? path : isWindows ? `"${path}"` : `'${path.replace(/'/g, `'\\''`)}'`;

/** The command with the folder it has to run in (undefined: it runs there by itself), unless it says it. */
export function commandIn(folder: string | undefined, command: string): string {
	return folder === undefined || goesTo(command, folder) ? command : `cd ${isWindows ? '/d ' : ''}${quoted(folder)} && ${command}`;
}

const goesTo = (command: string, folder: string) => new RegExp(`^\\s*cd\\s+(?:/d\\s+)?["']?${escapeRegExpCharacters(folder)}(?=["'\\s;&\\\\/]|$)`).test(command);

/** The folder a command goes to comes first: it is the project whose permissions count. */
function inItsFolder(ctx: ICodingToolContext, command: string): ICodingToolContext {
	const folder = ctx.allowedFolders.filter(f => goesTo(command, f)).sort((a, b) => b.length - a.length)[0];
	return folder === undefined ? ctx : { ...ctx, allowedFolders: [folder, ...ctx.allowedFolders.filter(f => f !== folder)] };
}

export interface ICheckCommandDeps {
	/** ICodingToolsService.run. The host keeps the call in the log (role: verifier) and holds copies for its restore points (`ctx.restore`). */
	run(tool: string, args: Record<string, unknown>, ctx: ICodingToolContext, token: CancellationToken): Promise<ICodingToolRun>;
	/** The context of the run now, with the files it read or changed as `watchedFiles`. */
	context(): ICodingToolContext;
}

/**
 * Whether the run may run commands: "Run commands" of its own, or what the user always allows in its project. Without it
 * there is no IJobHost.runCheck.
 */
export function mayRunCommands(ctx: ICodingToolContext, permissions: Pick<IAgentPermissionsService, 'projectOf' | 'hasProjectGrant'>): boolean {
	const project = permissions.projectOf(ctx.allowedFolders[0], ctx.allowedFolders);
	return ctx.permissions.includes('commands.run') || (!!project && permissions.hasProjectGrant(project, 'change'));
}

/**
 * The result of a test with the files that are surely its own: what a worker or its command wrote meanwhile, or may have
 * written, is its work and stays. (A temporary file that the test names is its own, whatever ran beside it.)
 */
export function withItsOwnFiles(r: ICodingToolRun, own: Pick<IOwnFiles, 'sure'>, folders: readonly string[] = []): ICodingToolRun {
	const files = r.commandFiles ?? [];
	if (!r.beside || !files.length) {
		return { ...r, commandFiles: files.filter(f => own.sure([f.path]).length) };
	}
	const named = r.command && filesOfCommand(r.command.command);
	const isOwn = (path: string) => !!named?.(path) && isTemporary(path, folders);
	return { ...r, commandFiles: files.filter(f => isOwn(f.path)), besideFiles: files.map(f => f.path).filter(p => !isOwn(p)) };
}

/**
 * AI-34: what of the changes of a test is no change of the work. A test writes its output into a log and reads it, and one
 * that builds the program first makes its files anew. (Seen in a real run: in a third of the tests that did not count
 * nothing else had changed, each ran twice, and what it had built was thrown away, so the next one tried the old program.)
 * `ask`: which of these files git ignores, or knows, in the folder; undefined: that is no repository; 'unknown': git did not say.
 */
async function sortedChanges(changed: readonly string[], command: string, cwd: string, folders: readonly string[], ask: (what: 'ignores' | 'knows', paths: readonly string[], cwd: string) => Promise<readonly string[] | undefined | 'unknown'>): Promise<Pick<ICheckCommandResult, 'changed' | 'own' | 'built'>> {
	const named = filesOfCommand(command);
	let own = changed.filter(p => isTemporary(p, folders) || isOwnLog(p, named(p), folders));
	// (what git knows is part of the project, also in a folder that is called "tmp")
	for (const [i, [folder, paths]] of [...groupByMap(own.filter(p => askWhere(p, folders) !== undefined), p => askWhere(p, folders)!)].entries()) {
		const known = i < GIT_ASKED_MAX ? await ask('knows', paths, folder) : 'unknown';
		own = known ? own.filter(p => !paths.includes(p) || (known !== 'unknown' && !known.includes(p))) : own;
	}
	const places = new Map<string, { readonly path: string; readonly sure: boolean }[]>();
	for (const path of changed.filter(p => !own.includes(p))) {
		const maybe = maybeBuilt(path, command, folders);
		if (maybe) {
			places.set(maybe.cwd, [...(places.get(maybe.cwd) ?? []), { path, sure: maybe.folder && maybe.builds }]);
		}
	}
	const built: string[] = [];
	for (const [folder, files] of [...places].slice(0, GIT_ASKED_MAX)) {
		const known = await ask('ignores', files.map(f => f.path), folder);
		built.push(...files.filter(f => known === undefined ? f.sure : known !== 'unknown' && known.includes(f.path)).map(f => f.path));
	}
	return {
		changed: changed.filter(p => !own.includes(p) && !built.includes(p)),
		...(own.length ? { own } : {}), ...(built.length ? { built } : {})
	};
}

export function checkRunner(deps: ICheckCommandDeps): NonNullable<IJobHost['runCheck']> {
	/** After how many seconds each command was stopped here the last time. */
	const stoppedAt = new Map<string, number>();
	return async (command, timeoutSec, token, whenSilent) => {
		const started = Date.now();
		const notRun = (why: string): ICheckCommandResult => ({ exitCode: -1, output: '', notRun: why, changed: [], ms: Date.now() - started });
		const { kind, reason } = classifyCommand(command, isWindows);
		if (kind === 'high') {
			return notRun(`A test may not do this: it ${reason}.`);
		}
		const base = inItsFolder(deps.context(), command);
		const limit = base.limit && new SilentLimit(base.limit);
		const ctx: ICodingToolContext = {
			...base, limit, protectedWaitMs: 0, byProgram: true, shell: 'bash',
			// (undefined: the tool would not look for changed files at all)
			watchedFiles: base.watchedFiles ?? [],
			// what the user allowed for one call was for that call
			changeOnce: undefined, approvedCommands: undefined, approvedProtected: undefined
		};
		let isStopped = false;
		const told: Partial<IToldWhenSilent> = whenSilent ? {
			whenSilent: async so => {
				const { why, ms, nextMs } = so;
				const files = Object.entries(so.files ?? {}).map(([path, end]) => `--- in ${path} ---\n${end.trim().slice(-OUTPUT_MAX)}`);
				isStopped = !await whenSilent({ why, ms, nextMs, limitSec: given, output: [outputOf({ stdout: so.stdout, stderr: so.stderr }, undefined), ...files].filter(x => x).join('\n') });
				return !isStopped;
			}
		} : {};
		let run: ICodingToolRun;
		let given = timeoutSec;
		try {
			run = await inItsTime(seconds => deps.run(RUN_COMMAND_TOOL, { command, timeout_sec: given = seconds }, { ...ctx, ...told }, token), timeoutSec, stoppedAt.get(command));
		} catch (err) {
			return notRun(`It could not be run. Original error: ${err instanceof Error ? err.message : String(err)}`);
		}
		if (run.isError || !run.command) {
			return notRun(refusalOf(run));
		}
		const data = jsonOf(run.text);
		const { cwd, exitCode, status } = run.command;
		const left = leftRunning(data);
		if (left && !token.isCancellationRequested) {
			// a server it did not close would answer the next test, with the code of now (a second: until its port is free)
			await deps.run(RUN_COMMAND_TOOL, { command: `kill ${left}; sleep 1`, cwd, timeout_sec: 10 }, ctx, token).catch(() => undefined);
		}
		const ofWork = (f: string) => !KEPT_BY_TOOLS.some(k => k.test(f));
		const beside = (run.besideFiles ?? []).filter(f => ofWork(f) && !isTemporary(f, base.allowedFolders));
		const gone = (run.gone ?? []).filter(f => ofWork(f) && !isTemporary(f, base.allowedFolders));
		const output = outputOf(data, limit?.note);
		const files = await sortedChanges((run.commandFiles ?? []).map(f => f.path).filter(ofWork), command, cwd, base.allowedFolders,
			(what, paths, folder) => askGit(deps, { ...ctx, limit: base.limit && new SilentLimit(base.limit) }, what, paths, folder, token));
		const ended = status.startsWith('stopped') || limit?.stopped ? buildEnded(command, 1, '') : exitCode === -1 ? undefined : buildEnded(command, exitCode, output);
		const result: ICheckCommandResult = {
			exitCode, output, ...files,
			// (a commit is a change that no copy of a file puts back)
			changed: [...files.changed, ...(run.commits?.length ? [`${cwd}/.git`] : [])],
			...(beside.length ? { beside } : {}), ...(gone.length ? { gone } : {}), ...(ended ? { build: ended } : {}), ...(left ? { leftRunning: true } : {}),
			ms: typeof data.duration_ms === 'number' ? data.duration_ms : Date.now() - started
		};
		if (/^stopped after the time limit/.test(status)) {
			stoppedAt.set(command, given);
			return { ...result, timedOut: true, stoppedAfter: given };
		}
		if (isStopped && status.startsWith('stopped by the user') && !token.isCancellationRequested) {
			// (AI-107: it says as much as one that came to its time limit)
			return { ...result, timedOut: true, stoppedAfter: Math.round(result.ms / 1000), isStopped };
		}
		const why = status.startsWith('stopped') ? `It was ${status}.` : limit?.stopped
			?? (exitCode === -1 ? `It could not be started. Original error: ${textOf(data.error) || status}`
				: exitCode !== 0 ? missingProgram(`${textOf(data.stderr)}\n${textOf(data.stdout)}`, command) : undefined);
		return why ? { ...result, notRun: why } : result;
	};
}

/** In so many folders at most git is asked after a test. A file in another one is a change of the work. */
const GIT_ASKED_MAX = 5;

/** Which of these files git ignores (never one that is in the repository), or which are in the repository; undefined: the folder is in none. */
async function askGit(deps: ICheckCommandDeps, ctx: ICodingToolContext, what: 'ignores' | 'knows', paths: readonly string[], cwd: string, token: CancellationToken): Promise<readonly string[] | undefined | 'unknown'> {
	const r = await deps.run(RUN_COMMAND_TOOL, { command: `git ${what === 'ignores' ? '-c core.quotePath=false check-ignore' : '--literal-pathspecs -c core.quotePath=false ls-files'} -- ${paths.map(quoted).join(' ')}`, cwd, timeout_sec: 10 }, ctx, token).catch(() => undefined);
	const data = r && !r.isError ? jsonOf(r.text) : {};
	const { exitCode } = r?.command ?? { exitCode: -1 };
	if (exitCode === 0) {
		// (ls-files takes a name for a pattern, check-ignore does not. It says the files it knows as seen from the folder.)
		return textOf(data.stdout).split(/\r?\n/).filter(Boolean).map(f => what === 'ignores' ? f : `${cwd}/${f}`);
	}
	return exitCode === 1 ? [] : /not a git repository/i.test(`${textOf(data.stderr)}\n${textOf(data.stdout)}`) ? undefined : 'unknown';
}

/** A test that was stopped gets more time by itself, up to this: one that hangs would get more each time. */
const MOST_SEC = 300;

/** The tool says once when such a command took longer in this run than the time it is given, and which time is enough. */
async function inItsTime(run: (seconds: number) => Promise<ICodingToolRun>, timeoutSec: number, stoppedAt: number | undefined): Promise<ICodingToolRun> {
	const most = stoppedAt === undefined ? Infinity : Math.max(timeoutSec, stoppedAt, MOST_SEC);
	for (let seconds = timeoutSec, tries = 1; ; tries++) {
		const r = await run(seconds);
		const error = r.isError ? textOf(jsonOf(r.text).error) : '';
		if (tries === 3 || !error.startsWith('Not started: the time limit')) {
			return r;
		}
		// (no time in it: it is at the limit already, and the same call again is run)
		seconds = Math.min(Number(/\btimeout_sec (\d+)/.exec(error)?.[1]) || seconds, most);
	}
}

/** Why the tool did not run it, in plain words. (Never that a place is protected: only the window knows that.) */
function refusalOf(run: ICodingToolRun): string {
	const refusal = parseAccessRefusal(run.text);
	if (refusal?.kind === 'permission') {
		return `This run may not do it: "${refusal.label ?? refusal.missing}" is not allowed.`;
	}
	if (refusal) {
		return `It uses ${(refusal.folders ?? [refusal.missing]).join(', ')}, which is not in the folders of this run.`;
	}
	if (run.ask?.kind === 'high') {
		return `It would need the user's OK: it ${run.ask.reason}.`;
	}
	if (run.ask) {
		return 'It would need the user\'s OK.';
	}
	const error = textOf(jsonOf(run.text).error) || run.text.trim();
	const plain = error.replace(/^(?:Not run|Refused|Not started):\s*/, '');
	return plain ? plain.charAt(0).toUpperCase() + plain.slice(1, 600) : 'The command tool gave no reason.';
}

/** What interpreters, test programs and compilers keep for themselves beside the work; nobody asked for it or misses it. */
const KEPT_BY_TOOLS: readonly RegExp[] = [
	/[\\/](?:__pycache__|\.(?:pytest|mypy|ruff)_cache|\.hypothesis|\.nyc_output|htmlcov|test-results|playwright-report)[\\/]/,
	/[\\/]node_modules[\\/]\.(?:cache|vite|vite-temp|vitest)[\\/]/,
	/[\\/]target[\\/](?:debug|release|tmp)[\\/]/,
	/[\\/]coverage[\\/](?:.*\.(?:html|json|info|xml|css|png)|(?:.*[\\/])?(?:prettify|sorter|block-navigation)\.js)$/,
	/[\\/](?:\.coverage(?:\.[^\\/]*)?|\.eslintcache|\.DS_Store|[^\\/]+\.(?:pyc|tsbuildinfo))$/
];

/** The end of what it printed, the longer one of the two outputs first, then what is worth knowing about its programs. */
function outputOf(data: Readonly<Record<string, unknown>>, note: string | undefined): string {
	const parts = (['stdout', 'stderr'] as const).map(name => ({ name, text: textOf(data[name]).trimEnd() })).filter(p => p.text).sort((a, b) => b.text.length - a.text.length);
	const shown = parts.map((p, i) => {
		const max = i ? SHORTER_OUTPUT_MAX : OUTPUT_MAX;
		return `${parts.length > 1 ? `--- ${p.name} ---\n` : ''}${p.text.length > max ? `[...] ${p.text.slice(-max)}` : p.text}`;
	});
	const file = textOf(data.output_file);
	const cut = parts.some((p, i) => p.text.length > (i ? SHORTER_OUTPUT_MAX : OUTPUT_MAX));
	return [...shown, note, textOf(data.resources), cut && /^(?:\/|[A-Za-z]:)/.test(file) ? `(All of the output: ${file})` : ''].filter(Boolean).join('\n');
}

/** The numbers of the programs it left running (startedProcessesText.ts). */
function leftRunning(data: Readonly<Record<string, unknown>>): string | undefined {
	return /\bStop with: kill (\d+(?: \d+)*)\./.exec(textOf(data.processes))?.[1];
}

/** Test programs that are called as `python -m <name>`. */
const PYTHON_TOOLS = /^(?:pytest|tox|nox|nose2?|coverage|mypy|pyright|ruff|flake8|pylint|black)$/;
/** How shells and the programs that start others say that there is no such program. */
const NOT_FOUND: readonly RegExp[] = [
	/command not found: ([^\s:]+)/g,
	/(?:^|\s)([^\s:]+): (?:command )?not found/g,
	/^(?:env|nice|nohup|timeout): .*?([\w.+-]+)\W?: No such file/gm,
	/'([^']+)' is not recognized as an internal or external command/g
];

/**
 * A program the command itself calls that this computer does not have. One that only a script of the project calls, or a
 * file that is not there, is no such thing: the work can be to add it.
 */
function missingProgram(output: string, command: string): string | undefined {
	// (also behind `X=1`, `env`, `timeout 10`, and in `bash -c "..."`)
	const calls = (name: string) => new RegExp(`(?:^|[;&|({"'\`\\n])\\s*(?:(?:[A-Za-z_]\\w*=\\S*|env|nice|nohup|time|timeout|exec|if|then|do|else|while|!|-\\S+|\\d\\S*)\\s+)*${escapeRegExpCharacters(name)}(?=$|[\\s;&|)}"'\`])`).test(command);
	for (const said of NOT_FOUND) {
		const name = [...output.matchAll(said)].map(m => m[1]).find(calls);
		if (name) {
			return `The program "${name}" was not found on this computer.`;
		}
	}
	const module = /No module named '?([\w.]+)/.exec(output)?.[1];
	return module && PYTHON_TOOLS.test(module) && new RegExp(`\\s-m\\s+${module}(?=$|[\\s;&|)])`).test(command)
		? `The Python program "${module}" was not found on this computer.` : undefined;
}

/** The system's words when it did not let a program do something. */
const HELD_BACK = /operation not permitted|not permitted|\bEPERM\b|sandbox/i;

/**
 * The limit of the run for one command that nobody is asked about. The system holds the command to the folders of the run
 * as always; what it stops stays stopped, and is remembered here.
 */
export class SilentLimit implements IAiRunLimit {
	/** It failed because of the limit: that says nothing about the work. */
	stopped: string | undefined;
	/** It failed and something was stopped, but its output does not say that this was the reason. */
	note: string | undefined;

	constructor(private readonly inner: IAiRunLimit) { }

	async run<T extends ILimitedResult>(run: ILimitedRun, start: (limit: IWriteLimit | undefined) => Promise<T>): Promise<ILimitedEnd<T>> {
		const limit = await this.inner.limitFor(run, NO_GRANTS);
		const result = await start(limit);
		const needs = outsideNeeds(result, limit, processEnv['HOME']);
		if (needs.failed) {
			this.stopped = `AnyAgent could not hold it to the folders of this run. Original error: ${needs.failed}`;
		} else if (result.exitCode !== 0) {
			const places = [...needs.files, ...needs.git, ...needs.never];
			const wanted = [...(places.length ? [changeWords(places)] : []), ...needs.outside];
			const why = [wanted.length ? `AnyAgent stopped it: it wanted to ${wanted.join(' and to ')}, outside the folders this run may change.` : '', limitHint(result, needs)].filter(Boolean).join(' ');
			if (why && HELD_BACK.test(`${result.stderr}\n${result.stdout}`)) {
				this.stopped = why;
			} else if (why) {
				this.note = why;
			}
		}
		return { result, waitedMs: 0 };
	}

	async askFirst(_run: ILimitedRun, paths: readonly string[]): Promise<IAskingRun> {
		return { isError: true, text: JSON.stringify({ success: false, error: `It wants to ${changeWords(paths)}, outside the folders this run may change.` }) };
	}

	writeLimit(): IWriteLimit { return this.inner.writeLimit(); }
	mayChange(realPath: string): Promise<boolean> { return this.inner.mayChange(realPath); }
	limitFor(run: ILimitedRun, grants: ILimitGrants): Promise<IWriteLimit | undefined> { return this.inner.limitFor(run, grants); }
	// nothing is allowed for a test beyond what the run may do
	plus(): IAiRunLimit { return this; }
	noting(): IAiRunLimit { return this; }
	allow(): void { }
	async settle(): Promise<{}> { return {}; }
}

function jsonOf(text: string): Readonly<Record<string, unknown>> {
	try {
		const value: unknown = JSON.parse(text);
		return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
	} catch {
		return {};
	}
}

function textOf(value: unknown): string {
	return typeof value === 'string' ? value : '';
}
