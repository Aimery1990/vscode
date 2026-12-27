/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { basename, dirname } from '../../../../../base/common/path.js';
import { env } from '../../../../../base/common/process.js';
import { isTemporary } from '../../common/orchestration/builtProgram.js';
import { IFactsMark, JobFacts } from '../../common/orchestration/jobFacts.js';
import { asksGit, foldersOfCommand, isScript, leavesAllElse, loadsByItself, namesInCommand, namesInScript, programsOfTests, scriptsStarted, wholePath } from '../../common/orchestration/seenByTest.js';
import { IJobContents, IJobHost } from './jobHost.js';

/*
 * AI-45: a slow test that ran does not run once more as long as nothing it can see has changed since. (Seen in a real run of
 * 209 minutes: 53 went into tests, and 12 of them into runs with the same files as the run before: a second report about a
 * text, a commit, a new ticket, the last check after a repair somewhere else.)
 *
 * What a test can see:
 * 1. Every file git knows or would list in the repositories its command runs in, whoever changed it. Only what is in them
 *    counts: a commit changes nothing, except for a test that asks git.
 * 2. The files that the command or the scripts it runs name, also those git ignores, and what the tools of the run changed.
 * 3. The built program, and what no file shows (a server, a database, installed packages): a build that made another
 *    program, or a command that is not known to leave such things as they are.
 * Whatever of it is not known in full means that the test runs. Only this process remembers: after Continue all of them run.
 */

/** A test that takes less is simply run. */
const SLOW_MS = 5_000;
/** So many names outside the project, and so much text of scripts, are looked through. */
const MOST_NAMES = 150, MOST_FILES = 60, MOST_CHARS = 2_000_000, LONGEST = 400_000;
/** From script to script: in the project two steps are enough to find what lies outside. */
const DEPTH = 4, DEPTH_INSIDE = 2;

type Repository = NonNullable<Awaited<ReturnType<IJobContents['repository']>>>;

interface ISeen {
	readonly repositories: readonly Repository[];
	/** The files that are named, with a sum of what is in them. */
	readonly named: ReadonlyMap<string, string>;
	/** The folders outside that a script names: often only the place for its results, so what is in them is not compared. */
	readonly folders: readonly string[];
	/** All texts that were read for it. */
	readonly words: string;
	/** Nothing is known to be left out: every script was read, and none loads files by itself. */
	readonly whole: boolean;
	/** It asks git. */
	readonly git: boolean;
}

/** What was there when a run began. */
export interface ISight {
	readonly seen: ISeen;
	readonly mark: IFactsMark;
	readonly program: ReturnType<JobFacts['program']>;
}
interface IRemembered<R> extends ISight {
	readonly run: R;
	readonly at: number;
	/** The named files as the run left them: a log it writes is another one each time. */
	readonly left: ReadonlyMap<string, string>;
}

const plain = (path: string) => path.replace(/^\/private(?=\/(?:tmp|var)\/)/, '');
const sameFiles = (a: ReadonlyMap<string, string>, b: ReadonlyMap<string, string>) => a.size === b.size && [...a].every(([p, sum]) => b.get(p) === sum);

export class TestMemory<R> {
	private readonly runs = new Map<string, IRemembered<R>>();
	/** How long each command took the last time. One that fails at once says nothing: what it tries may not be there yet. */
	private readonly took = new Map<string, number>();

	constructor(private readonly host: Pick<IJobHost, 'contents' | 'readFile' | 'folders' | 'commandsRunIn'>, private readonly facts: JobFacts) { }

	/** Right before a run. Undefined: this run is not remembered (the last one was fast, or what it sees is not known). `isEarly`: before the work, when only one that is known to be slow is worth the look. */
	async begins(command: string, token: CancellationToken, isEarly = false): Promise<ISight | undefined> {
		this.runs.delete(command);
		if (!this.host.contents || (this.took.get(command) ?? (isEarly ? 0 : Infinity)) < SLOW_MS) {
			return undefined;
		}
		const [mark, program] = [this.facts.mark(), this.facts.program()];
		const seen = await this.look(command, [], token);
		return seen && { seen, mark, program };
	}

	/** Right after it: what is needed to remember it. Undefined: it is not. `built`: it built the program itself. */
	async ended(command: string, ms: number, passed: boolean, sight: ISight | undefined, built: boolean, token: CancellationToken): Promise<((run: R) => void) | undefined> {
		if (passed || ms >= SLOW_MS) {
			this.took.set(command, ms);
		}
		const at = Date.now();
		if (!sight || ms < SLOW_MS) {
			return undefined;
		}
		const names = [...sight.seen.named.keys()];
		const left = names.length ? await this.host.contents!.of(names, token) : new Map<string, string>();
		// (who builds first tries the new program, whatever there was before)
		const program = this.facts.program();
		return left && (run => this.runs.set(command, { ...sight, program: program === 'new' && (built || sight.program === 'new') ? 'new' : 'old', run, at, left }));
	}

	/** The last run of this command, when nothing it can see has changed since. */
	async known(command: string, token: CancellationToken): Promise<{ readonly run: R; readonly at: number } | undefined> {
		const had = this.runs.get(command);
		if (!had || !this.asBefore(command, had)) {
			return undefined;
		}
		const now = await this.look(command, had.seen.repositories, token);
		const { seen, left } = had;
		return now && now.repositories.length === seen.repositories.length && now.repositories.every((r, i) => sameFiles(r.files, seen.repositories[i].files) && (!seen.git || r.head === seen.repositories[i].head))
			// (a script that somebody saved while it ran is not the one that ran)
			&& now.named.size === seen.named.size && [...now.named].every(([p, sum]) => seen.named.has(p) && (sum === seen.named.get(p) || (!isScript(p) && sum === left.get(p))))
			&& !token.isCancellationRequested && this.asBefore(command, had) ? { run: had.run, at: had.at } : undefined;
	}

	/** What the tools of the run did since then is nothing this test can see. */
	private asBefore(command: string, { seen, mark, program }: IRemembered<R>): boolean {
		const since = this.facts.since(mark);
		const folders = this.host.folders?.() ?? [];
		const tests = programsOfTests(this.took.keys());
		if (since.ran || since.commands.some(c => !leavesAllElse(c, tests) || (seen.git && asksGit(c))) || since.names.some(n => n && command.includes(n)) || (since.built && (program !== 'new' || this.facts.program() === 'old'))) {
			return false;
		}
		// (in a repository git may not list what changed)
		return since.files.map(plain).every(p => !seen.repositories.some(r => p.startsWith(`${r.root}/`)) && !seen.named.has(p) && !seen.words.includes(basename(p))
			&& !seen.folders.some(f => p.startsWith(`${f}/`)) && (seen.whole || isTemporary(p, folders)));
	}

	/** `as`: the repositories as they were then (their changes are said against the same commit). */
	private async look(command: string, as: readonly Repository[], token: CancellationToken): Promise<ISeen | undefined> {
		const contents = this.host.contents!;
		const folders = foldersOfCommand(command, this.host.commandsRunIn);
		if (!folders || folders.length > 3) {
			return undefined;
		}
		const repositories: Repository[] = [];
		for (const folder of folders) {
			if (!repositories.some(r => plain(folder) === r.root || plain(folder).startsWith(`${r.root}/`))) {
				const found = await contents.repository(folder, as[repositories.length]?.commit, token);
				if (!found) {
					return undefined;
				}
				repositories.push(found);
			}
		}
		const isInside = (p: string) => repositories.some(r => p === r.root || p.startsWith(`${r.root}/`));
		const files = new Map<string, string>();
		const places: string[] = [];
		const done = new Set<string>();
		const texts = [command];
		let whole = !loadsByItself(command);
		let read = 0;
		let names = new Set(folders.flatMap(f => namesInCommand(command).map(n => wholePath(n, f, env['HOME']))).filter(p => p !== undefined));
		const started = scriptsStarted(command);
		// (one that starts another one adds it to the list)
		for (const name of started) {
			for (const folder of folders) {
				const script = packageScript(await this.host.readFile(`${folder}/package.json`, token), name);
				if (script !== undefined) {
					texts.push(script);
					whole &&= !loadsByItself(script);
					namesInCommand(script).map(n => wholePath(n, folder, env['HOME'])).forEach(p => p && names.add(p));
					started.push(...scriptsStarted(script).filter(n => !started.includes(n)));
				}
			}
		}
		if (texts.some(t => /\bmake\b/.test(t))) {
			folders.forEach(f => names.add(`${f}/Makefile`));
		}
		for (let depth = 0; names.size; depth++) {
			const fresh = [...names].filter(p => !done.has(p));
			fresh.forEach(p => done.add(p));
			if (done.size > MOST_NAMES) {
				return undefined;
			}
			const sums = fresh.length ? await contents.of(fresh, token) : new Map<string, string>();
			const all = [...sums ?? []].map(([p, sum]) => [plain(p), sum] as const);
			// (what is in a folder inside, git knows)
			const others = all.filter(([p, sum]) => sum === 'folder' && !isInside(p)).map(([p]) => p);
			if (!sums || (!depth && others.length)) {
				// (a folder the command itself names: what is in it nobody looks through)
				return undefined;
			}
			// (the temporary folder, or the one of the user, says nothing)
			places.push(...others.filter(p => p.split('/').length > 3));
			const found = all.filter(([, sum]) => sum !== 'folder');
			found.forEach(([p, sum]) => files.set(p, sum));
			names = new Set();
			for (const path of found.flatMap(([p, sum]) => sum && isScript(p) ? [p] : [])) {
				const text = await this.host.readFile(path, token);
				if (text === undefined || text.length > LONGEST) {
					whole = false;
					continue;
				}
				texts.push(text);
				const next = namesInScript(text).map(n => wholePath(n, dirname(path), env['HOME'])).filter(p => p !== undefined && !done.has(p)) as string[];
				if (depth + 1 >= (isInside(path) ? DEPTH_INSIDE : DEPTH) || ++read > MOST_FILES) {
					whole &&= !next.some(isScript);
					next.filter(p => !isInside(p)).slice(0, depth + 1 < DEPTH ? undefined : 0).forEach(p => names.add(p));
				} else {
					next.forEach(p => names.add(p));
				}
			}
			if (read > MOST_FILES * 2 || texts.reduce((n, t) => n + t.length, 0) > MOST_CHARS || token.isCancellationRequested) {
				return undefined;
			}
		}
		return { repositories, named: files, folders: places, words: texts.join('\n'), whole, git: texts.some(asksGit) };
	}
}

function packageScript(text: string | undefined, name: string): string | undefined {
	try {
		const script: unknown = (JSON.parse(text ?? '{}') as { scripts?: Record<string, unknown> }).scripts?.[name];
		return typeof script === 'string' ? script : undefined;
	} catch {
		return undefined;
	}
}
