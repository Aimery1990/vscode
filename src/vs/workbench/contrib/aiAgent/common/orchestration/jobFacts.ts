/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { getOrSet } from '../../../../../base/common/map.js';
import { escapeRegExpCharacters } from '../../../../../base/common/strings.js';
import { IAgentToolCall, IAgentToolOutcome } from '../agentLoop.js';
import { fileChangeItem, IAiAgentChange } from '../aiAgentChanges.js';
import { backgroundIdOf, LOOK_AT_IMAGE_TOOL, READ_FILE_TOOL, RUN_COMMAND_TOOL, unifiedDiff } from '../codingTools.js';
import { filesOfCommand, IsNamed } from '../commandFiles.js';
import { callWorked, changesText, isProgramFile } from '../deliveryCheck.js';
import { IFileBeforeAfter, isSameFile } from '../fileProgress.js';
import { isPictureName, isThatPicture } from '../pictures.js';
import { someNames } from '../restorePoints.js';
import { IChangeCalls, RunEvidence } from '../runEvidence.js';
import { compactBlobsForAi, prepareToolResultForModel } from '../toolResultFit.js';
import { buildsProgram, inFolder, isTemporary, maybeBuilt } from './builtProgram.js';
import { IJob, IJobAction } from './jobModel.js';
import { changedNames as names } from './jobText.js';
import { isAmongResults } from './testResults.js';
import { isOwnCode } from './usedElsewhere.js';

/*
 * AI-07: what the tool calls of a job really did and gave, per task, kept while the job runs. The Verifier and the Judge
 * read this instead of what the Executor says, and the words they give as proof are looked up in it.
 *
 * The form of the texts was measured with our own model (jobs repository, docs/agent_engine/tools/check_accuracy.py):
 * change it only together with a new measurement.
 */

export interface IJobFact {
	/** The number of the call in the job. */
	readonly no: number;
	readonly tool: string;
	/** What it was made on (callWords). */
	readonly call: string;
	/** What it gave, to be read. */
	readonly text: string;
	readonly ok: boolean;
	readonly readOnly: boolean;
	/** The names of the files, tickets, commits ... that are new or have a new content. */
	readonly changed: readonly string[];
	/** The command or ticket run that passed. */
	readonly passed?: string;
}

interface IFact extends IJobFact {
	readonly task: string;
	/** How a command ended ("exit code 1"), or a call of an earlier round that did not work. */
	readonly ended?: string;
	/** Of an earlier round: what it gave is not known any more. */
	readonly earlier?: boolean;
	/** The file a read tool was called on. */
	readonly read?: string;
	/** The command in the background it looked at. */
	readonly ran?: string;
	/** The number of the command in the background it started or looked at. */
	readonly background?: string;
	/** The picture that was looked at. */
	readonly picture?: string;
	/** When it ended (not known of an earlier round). */
	readonly at?: number;
	/** It was not run: the model has the same result already. */
	readonly repeat: boolean;
	/** The paths of the changed files. */
	readonly files: readonly string[];
	/** Of these, the ones that were there before the command, which does not name them. */
	readonly aside: readonly string[];
	/** The same, when a command of another task ran at the same time and may have written them. */
	readonly shared: readonly string[];
	/** AI-43: all changed files the command does not name and does not change by its kind, also new ones. */
	readonly unnamed: readonly string[];
	/** The text as quotes are looked up in it (made once: a run may have thousands of calls). */
	readonly keys: readonly string[];
}

const oneLine = (t: string) => t.replace(/\s+/g, ' ').trim();
const clip = (t: string, max: number) => t.length > max ? `${t.slice(0, max - 3)}...` : t;
const shortName = (tool: string) => tool.replace(/^anyagent_/, '');

// ----- what a call was made on, and what it gave -----

/** What a call was made on, in a few words: the command, the file and its lines, what was looked for, the ticket. Never all of its arguments. */
export function callWords(call: Pick<IAgentToolCall, 'args'>): string {
	const args = call.args ?? {};
	const word = (v: unknown) => typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '';
	const first = (...names: readonly string[]) => names.map(n => word(args[n])).find(w => w) ?? '';
	const command = first('command', 'cmd');
	const path = first('path', 'file_path', 'file');
	const query = first('query');
	if (command) {
		return command;
	}
	if (query) {
		const where = first('folder') || path;
		return `"${query}"${where ? ` in ${where}` : ''}`;
	}
	const source = first('from_path');
	if (source) {
		return `${source} lines ${first('from_line')}-${first('to_line')} to ${first('to_path')}`;
	}
	if (path) {
		const from = first('start_line');
		const to = first('end_line');
		return [path, first('symbol') || (from || to ? `lines ${from || 1}-${to || 'end'}` : '')].filter(Boolean).join(' ');
	}
	// (a long value is a text the call writes)
	const values = Object.values(args).map(v => v && typeof v === 'object' && !Array.isArray(v) ? Object.keys(v).join(', ') : word(v));
	return clip(values.filter(w => w && w.length <= 80 && !w.includes('\n')).join(', '), 200);
}

const unescaped = (json: string) => json.replace(/\\([\\"n])/g, (_, c) => c === 'n' ? '\n' : c);

/** The result of a call to be read. Our tools answer with JSON, whose escapes (\n, \") would glue words together, so its texts are taken out. */
function readable(raw: string): { readonly text: string; readonly ended?: string } {
	let json: unknown;
	try {
		json = JSON.parse(raw);
	} catch { /* plain text, or the start of a long JSON */ }
	if (!json || typeof json !== 'object' || Array.isArray(json)) {
		const text = prepareToolResultForModel(raw).text.trim();
		return { text: !json && text.startsWith('{') ? unescaped(text) : text };
	}
	const { success: _success, ...o } = compactBlobsForAi(json as Record<string, unknown>);
	const status = typeof o.status === 'string' ? o.status : '';
	// (a command that was stopped has no exit code of its own)
	const ended = typeof o.exit_code !== 'number' ? undefined : !status || /^(?:succeeded|failed)/.test(status) ? `exit code ${o.exit_code}` : status;
	const texts = ['error', 'content', 'text', 'stdout', 'stderr'].map(k => o[k]).filter((t): t is string => typeof t === 'string' && !!t.trim()).map(t => t.trimEnd());
	const lists = ['matches', 'entries'].map(k => o[k]).filter(l => Array.isArray(l)).map(l => l.map(x => typeof x === 'string' ? x : JSON.stringify(x)).join('\n') || '(nothing found)');
	const parts = [...(ended ? [ended] : []), ...texts, ...lists];
	return { text: prepareToolResultForModel(parts.length ? parts.join('\n') : unescaped(JSON.stringify(o, undefined, 1))).text, ...(ended ? { ended } : {}) };
}

// ----- the texts -----

/** The start and the end of a long text. */
function cut(text: string, max: number): string {
	const t = text.trim();
	return t.length <= max ? t : `${t.slice(0, Math.floor(max * 0.6))}\n[cut: ${t.length - max} more characters]\n${t.slice(t.length - Math.floor(max * 0.4))}`;
}
const CUT_MARK = 45;

/** How much of each text is shown: the short ones whole, the long ones share the rest. */
function shares(sizes: readonly number[], max: number): number[] {
	const out: number[] = [];
	let left = max;
	sizes.map((size, i) => ({ size, i })).sort((a, b) => a.size - b.size).forEach(({ size, i }, k) => {
		out[i] = Math.max(0, Math.min(size, Math.floor(left / (sizes.length - k))));
		left -= out[i];
	});
	return out;
}

/** So many of the newest entries fit (at least one). */
function newestThatFit(sizes: readonly number[], max: number): number {
	let count = 0;
	for (let left = max; count < sizes.length && (left -= sizes[sizes.length - 1 - count]) >= 0; count++) { /* the next one */ }
	return Math.max(1, count);
}

const headOf = (f: IFact) => `${shortName(f.tool)} ${clip(oneLine(f.call), 400)}`.trim();
const NAMES = 12;
/** AI-43: before the names of files that changed while a command ran that does not name them. */
const MEANWHILE = 'changed meanwhile, nobody knows by whom';

/** AI-43: what a call changed, and what only changed while it ran (`unsure`: JobFacts.unsure). */
function changedBy(f: IFact, unsure: ReadonlySet<string>): { readonly own: readonly string[]; readonly meanwhile: readonly string[] } {
	const not = f.unnamed.filter(p => unsure.has(p));
	const isNot = (name: string) => not.some(p => p === name || isSameFile(p, name));
	return not.length ? { own: f.changed.filter(n => !isNot(n)), meanwhile: f.changed.filter(isNot) } : { own: f.changed, meanwhile: [] };
}

function didLine(f: IFact, unsure: ReadonlySet<string>): string {
	const { own, meanwhile } = changedBy(f, unsure);
	const changed = [own.length ? `changed: ${someNames(own, NAMES)}` : '', meanwhile.length ? `${MEANWHILE}: ${someNames(meanwhile, NAMES)}` : ''].filter(Boolean).join(', ');
	return `${f.no}. ${headOf(f)} -> ${f.ok || f.ended ? [f.ended ?? 'ok', changed].filter(Boolean).join(', ') : `FAILED, ${changed || 'nothing changed'}: ${oneLine(f.text).slice(0, 200)}`}`;
}

/** The same with what the call gave: the start and the end, where the output of a program says how it went. */
function lastLine(f: IFact, unsure: ReadonlySet<string>): string {
	const { own: files, meanwhile } = changedBy(f, unsure);
	const own = f.changed.length > 0 && f.tool !== RUN_COMMAND_TOOL;
	const head = `${f.no}. ${files.length ? `CHANGED ${someNames(files, NAMES)} with ` : ''}${own ? shortName(f.tool) : headOf(f)}${meanwhile.length ? ` (${MEANWHILE}: ${someNames(meanwhile, NAMES)})` : ''}`;
	if (f.repeat) {
		return `${head} -> not run again: the same was read before`;
	}
	const gave = own && f.ok ? '' : f.text.replace(/^exit code 0(?:\n|$)/, '').split('\n').map(oneLine).filter(Boolean).join('; ');
	const words = gave.length > 300 ? `${gave.slice(0, 120)} ... ${gave.slice(-175)}` : gave;
	return `${head} -> ${f.earlier ? f.ended ?? 'ok' : `${f.ok ? 'ok' : 'FAILED'}${words ? `: ${words}` : ''}`}`;
}

/** The changed files with their diffs (`files`: IJobPoints.since), within `max`; empty: nothing differs. */
export function diffsText(files: readonly IFileBeforeAfter[], max: number): string {
	const items = files.map(f => fileChangeItem(f.path, f.before, f.after, '', unifiedDiff(f.path, f.before, f.after), f.path)).filter((x): x is IAiAgentChange => !!x);
	return items.length ? changesText(items, max).text : '';
}

// ----- are these words really there? -----

/** Letters and digits only: a quote may differ in spaces, marks and capitals. */
const key = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
/** A read file has line numbers, which a quote may leave out. */
const unnumbered = (t: string) => t.replace(/^[ \t]*\d+: /gm, '');
const keysOf = (t: string) => [...new Set([key(unnumbered(t)), key(t)])];
/** Long enough to be there only when it was copied: 8 letters or digits; a Chinese character says about as much as 3 of them. */
const isLong = (k: string) => [...k].reduce((n, c) => n + (c >= '\u3400' && c <= '\u9fff' ? 3 : 1), 0) >= 8;
/** What stands between several quotes that a model wrote as one. */
const BETWEEN = /\.{3}|\u2026|\n|\s\/\s|[;\uff1b|\u2192\u3002\uff1a]|->|["\u201c\u201d\u300c\u300d`()\uff08\uff09]|,\s|[\u3001\uff0c]|\s\d+\.\s/;

interface ISource {
	readonly text: string;
	readonly keys: readonly string[];
}

/** One long piece of the words is enough; when all are short ("8086"), each must be there as a word of its own. */
function isShown(words: string, sources: readonly ISource[]): boolean {
	const said = unnumbered(words);
	const has = (k: string) => isLong(k) && sources.some(s => s.keys.some(x => x.includes(k)));
	if (has(key(said))) {
		return true;
	}
	const pieces = said.split(BETWEEN).map(p => p.trim()).filter(p => key(p));
	if (pieces.some(p => isLong(key(p)))) {
		return pieces.some(p => has(key(p)));
	}
	const texts = sources.map(s => unnumbered(s.text).toLowerCase());
	return pieces.length > 0 && pieces.every(p => {
		const word = new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRegExpCharacters(p.toLowerCase())}(?![\\p{L}\\p{N}_])`, 'u');
		return texts.some(t => word.test(t));
	});
}

// ----- the facts of a job -----

const lastPart = (path: string) => path.split(/[\\/]/).pop() ?? path;

/** How a call of an earlier round ended, when it did not work: more is not known. */
const ENDED: Readonly<Record<IJobAction['state'], string | undefined>> = { ok: undefined, failed: 'failed', blocked: 'not run', running: 'interrupted' };

/** A file that was there before the job, and the command that changed it without naming it. */
export interface IAside {
	readonly path: string;
	readonly command: string;
	/** Another command ran at the same time (of another task, card or chat) and may have written it. */
	readonly shared?: true;
}

/** AI-43: a file that changed while a command ran that does not name it, and that no tool of the run wrote: nobody can tell whose work it is. */
export interface IUnsure {
	readonly path: string;
	readonly command: string;
	/** It was not there before the command. */
	readonly isNew?: true;
}
/** What a tool changes by the way because that is its work: the lists of package managers, what test runners and builds keep. */
const KEPT_BY_TOOLS = /(?:^|\/)(?:package\.json|[\w.-]*lock(?:file)?(?:\.\w+)?|npm-shrinkwrap\.json|pyproject\.toml|Cargo\.toml|go\.(?:mod|sum)|Gemfile|composer\.json|requirements[\w.-]*\.txt|[\w.-]+\.(?:snap|tsbuildinfo|log|map|pyc)|\.coverage)$|(?:^|\/)(?:node_modules|dist|build|out|target|coverage|__pycache__|__snapshots__|\.[\w-]+)\//i;
/** Of these, what nobody writes by hand. (A folder "build" often holds code of its own: there only what changes while something is built is made by the build.) */
const MADE_BY_TOOLS = /\.(?:snap|tsbuildinfo|pyc)$|(?:^|\/)(?:node_modules|coverage|__pycache__|__snapshots__)\//i;

const MADE_BY_BUILDS = /\.map$|(?:^|\/)(?:dist|build|out|target)\//i;

/** Why the built program is not the work as it is now (JobFacts.oldBuild). */
export interface IOldBuild {
	/** The code that is newer than the last build that ran to its end. */
	readonly files: readonly string[];
	/** The last build. */
	readonly command: string;
	/** The call of the newest change, or after which the build ran. */
	readonly no: number;
	/** The last build was in a test and may have stopped in the middle: the program is part old, part new, also when no code is newer. */
	readonly half?: true;
}

/** AI-45: a moment in the record. */
export interface IFactsMark { readonly calls: number; readonly back: number; readonly builds: number }
export interface IFactsSince {
	/** The files that were changed, or put back. */
	readonly files: readonly string[];
	/** What was changed that is no file: tickets, workflows. */
	readonly names: readonly string[];
	readonly commands: readonly string[];
	/** The program was built. */
	readonly built: boolean;
	/** Other commands run in the background now than then, or a tool ran something (a ticket, a component). */
	readonly ran: boolean;
}

/** When something happened that is no call: after which call, and in which order after the same call. */
interface IMoment {
	readonly no: number;
	readonly nth?: number;
}
const isLater = (a: IMoment, b: IMoment) => a.no !== b.no ? a.no > b.no : (a.nth ?? 0) > (b.nth ?? 0);

/** At least so much of a result is shown, else it is left out. */
const LEAST = 400;

export class JobFacts {
	private readonly facts: IFact[] = [];
	private readonly evidence: RunEvidence;
	/** The names of the files that went back to what they were, until they are changed again. */
	private readonly undone = new Set<string>();
	/** Files that went back, and the calls whose own changes went back (what they built is gone). */
	private readonly back: (IMoment & { readonly task: string; readonly files: readonly string[] })[] = [];
	private readonly gone = new Set<number>();
	/** The commands in the background, and what they work on by name (background_id). */
	private readonly background = new Map<string, { readonly words: string; readonly named: IsNamed }>();
	/** The builds in the commands of tests, and whether each surely ran to its end. */
	private readonly testBuilds: (IMoment & { readonly command: string; readonly done: boolean })[] = [];

	/** `folders`: those the run works in. `isPlanned`: whether the plan of a task says that it changes this file. */
	constructor(windows = false, private readonly folders: () => readonly string[] = () => [], private readonly isPlanned: (task: string, path: string) => boolean = () => false) {
		this.evidence = new RunEvidence(windows);
	}

	/** Continue: what the rounds before did, as the job knows it (what the calls gave is not in it). `readOnly`: whether a tool only reads. */
	earlier(job: IJob, readOnly: (tool: string) => boolean): void {
		for (const task of job.tasks) {
			const attempts = task.steps.flatMap(s => s.attempts);
			const paths = [...new Set(attempts.flatMap(a => a.files.map(f => f.path)))];
			// (each attempt says it for its own calls: a later one may have worked on the file)
			for (const [a, unsure] of attempts.flatMap(x => { const not = new Set(x.files.filter(f => f.unsure).map(f => f.path)); return x.actions.map(c => [c, not] as const); })) {
				const changed = a.changed ?? [];
				// (a job that was read again has the names of the changed files only: the lists of the attempts have the paths)
				const files = [...new Set(changed.flatMap(name => {
					const known = paths.filter(p => isSameFile(p, name));
					return known.length || lastPart(name) === name ? known : [name];
				}))];
				const reads = !changed.length && readOnly(a.tool);
				const ended = ENDED[a.state];
				this.facts.push({ task: task.id, no: a.no, tool: a.tool, call: a.on, text: '', readOnly: reads, ok: a.state === 'ok', changed: names(changed), files, aside: [], shared: [], unnamed: a.tool === RUN_COMMAND_TOOL ? files.filter(f => unsure.has(f)) : [], repeat: false, keys: [], earlier: true, ...(ended ? { ended } : {}) });
				this.evidence.record({ tool: a.tool, args: a.tool === RUN_COMMAND_TOOL ? { command: a.on } : { path: a.on }, text: '', failed: a.state !== 'ok', readOnly: reads, files: files.length ? files : changed });
			}
		}
	}

	/** What was changed, what failed and was not done again: to tell whether a sentence about the work is true. */
	calls(): IChangeCalls {
		const all = this.evidence.calls();
		const undone = (n: string) => this.undone.has(lastPart(n));
		return !this.undone.size ? all : {
			...all, changedNames: all.changedNames?.filter(n => !undone(n)), failedNames: [...(all.failedNames ?? []), ...(all.changedNames ?? []).filter(undone)]
		};
	}

	/** These files are again as they were before: nobody may say that they were changed. `call`: only what this call changed. */
	putBack(paths: readonly string[], task: string, call?: number): void {
		if (call !== undefined) {
			this.gone.add(call);
		} else {
			this.back.push({ task, files: paths, ...this.now() });
		}
		// (a sentence names a file by its last part: another changed file of this name keeps it true)
		paths.filter(p => !this.changedPaths().some(o => o !== p && lastPart(o) === lastPart(p))).forEach(p => this.undone.add(lastPart(p)));
	}

	/** A call of an Executor and what came back. A call that was refused or failed is a fact too. */
	add(task: string, call: IAgentToolCall, outcome: IAgentToolOutcome, no: number, readOnly: boolean): void {
		const { text, ended } = readable(outcome.text);
		const files = outcome.changedFiles ?? [];
		files.forEach(p => this.undone.delete(lastPart(p)));
		const words = callWords(call);
		const read = call.args?.path;
		const id = backgroundIdOf(call.args, outcome.text);
		const line = () => ({ words, named: filesOfCommand(words) });
		if (id) {
			this.background.set(id, line());
		}
		const ran = call.name === RUN_COMMAND_TOOL && files.length ? this.background.get(id ?? String(call.args?.background_id)) ?? line() : undefined;
		const unnamed = (paths: readonly string[] = []) => ran ? paths.filter(p => !ran.named(p)) : [];
		this.evidence.record({ tool: call.name, args: call.args ?? {}, text: outcome.text, failed: !!outcome.isError || !!outcome.blocked || !!outcome.notRun, readOnly, files, commits: outcome.commits });
		this.facts.push({
			task, no, tool: call.name, call: words, ...(ran && ran.words !== words ? { ran: ran.words } : {}), ...(id ?? call.args?.background_id ? { background: id ?? String(call.args.background_id) } : {}), text, readOnly, at: Date.now(),
			ok: callWorked(outcome.text, !!outcome.isError) && !outcome.blocked && !outcome.notRun && !outcome.commandFailed && !call.argsProblem,
			changed: outcome.made?.length ? outcome.made : files.length ? files : outcome.realChange ? [words || shortName(call.name)] : [],
			files, aside: unnamed(outcome.overwritten), shared: unnamed(outcome.overwrittenBeside), unnamed: unnamed(files), repeat: outcome.notRun?.by === 'skipped', keys: keysOf(text),
			...(ended ? { ended } : {}), ...(call.name === READ_FILE_TOOL && typeof read === 'string' ? { read } : {}), ...(call.name === LOOK_AT_IMAGE_TOOL && typeof read === 'string' ? { picture: read } : {}), ...(outcome.passed ? { passed: outcome.passed } : {})
		});
	}

	/** In the order of the calls (undefined: of all tasks). */
	of(task?: string): readonly IJobFact[] {
		return this.list(task);
	}

	private list(task: string | undefined, repeats = false): IFact[] {
		return this.facts.filter(f => (task === undefined || f.task === task) && (repeats || !f.repeat)).sort((a, b) => a.no - b.no);
	}

	/** "What the run did", one line a call. Too long: the calls that only read are counted, then the oldest go. */
	did(task: string | undefined, max: number): string {
		const all = this.list(task);
		if (!all.length) {
			return 'Nothing: no tool was called and nothing was changed.';
		}
		const unsure = this.unsurePaths(task);
		const whole = all.map(f => didLine(f, unsure)).join('\n');
		if (whole.length <= max) {
			return whole;
		}
		const work = all.filter(f => !f.readOnly);
		const lines = (work.length ? work : all).map(f => didLine(f, unsure));
		const count = newestThatFit(lines.map(l => l.length + 1), max - 80);
		return [
			...(count < lines.length ? [`[cut: ${lines.length - count} earlier calls]`] : []), ...lines.slice(-count),
			...(lines.length < all.length ? [`(${all.length - lines.length} calls that only read are not listed)`] : [])
		].join('\n');
	}

	/** What the calls gave, the newest first. (What a change answers says nothing: its diff shows it.) */
	gave(task: string | undefined, max: number): string {
		const calls = this.list(task).filter(f => !(f.changed.length && f.ok && f.tool !== RUN_COMMAND_TOOL));
		const all = calls.filter(f => !f.earlier);
		const lost = calls.length - all.length;
		const lostLine = lost ? [`[what ${lost} ${lost === 1 ? 'call' : 'calls'} of earlier rounds gave is not known any more]`] : [];
		// the same call with the same result: the newest one says it
		const newest = new Map(all.map(f => [`${f.tool}\n${f.call}\n${f.text}`, f]));
		const got = all.filter(f => newest.get(`${f.tool}\n${f.call}\n${f.text}`) === f);
		if (!got.length) {
			return lostLine[0] ?? '(nothing)';
		}
		const most = max - 40 - (lost ? 80 : 0);
		const heads = got.map(f => `--- ${f.no}. ${headOf(f)}${this.isOld(f) ? ' (before it was changed)' : ''}`);
		const count = newestThatFit(got.map((f, i) => heads[i].length + CUT_MARK + Math.min(f.text.length, LEAST)), most);
		const shown = got.slice(-count);
		const shownHeads = heads.slice(-count);
		const room = shares(shown.map(f => f.text.length), most - shownHeads.reduce((n, h) => n + h.length + CUT_MARK, 0));
		return [
			...shown.map((f, i) => `${shownHeads[i]}\n${cut(f.text, room[i])}`).reverse(),
			...(count < got.length ? [`[cut: ${got.length - count} earlier results]`] : []), ...lostLine
		].join('\n');
	}

	/** A file that was read, and changed later (also by another task). */
	private isOld(f: IFact): boolean {
		const { read } = f;
		const name = read && lastPart(read);
		return !!read && !!name && this.facts.some(x => x.no > f.no && [...x.files, ...x.changed].some(c => c.endsWith(name) && isSameFile(c, read)));
	}

	/** The last calls with what they gave in a few words, one line each (for the Judge). */
	last(task: string | undefined, count: number): string[] {
		const unsure = this.unsurePaths(task);
		return this.list(task, true).slice(-count).map(f => lastLine(f, unsure));
	}

	/** The files the work was done with: every one that was read. */
	readPaths(): string[] {
		return [...new Set(this.list(undefined).flatMap(f => f.read && !f.earlier ? [f.read] : []))];
	}

	/** Whether the job read or changed this file. */
	knows(path: string): boolean {
		return this.facts.some(f => (!!f.read && isSameFile(path, f.read)) || f.files.some(p => isSameFile(path, p)));
	}

	/**
	 * The files that were there before the job, and that a command was the first to change, without naming them: a test or a
	 * try-out may have written into real data. No code, and nothing that tools keep. (The user may have saved one just then: nobody can tell.)
	 * `shared`: a file that is only known to have changed while another command ran too. Each task has its own of these.
	 */
	asides(task?: string): IAside[] {
		/** What the calls of which tasks work on by name, or made. */
		const known = new Map<string, Set<string>>();
		const sure = new Map<string, IAside & { readonly task: string }>();
		const maybe: (IAside & { readonly task: string })[] = [];
		for (const f of this.list(undefined)) {
			const data = (p: string) => !isOwnCode(p) && !KEPT_BY_TOOLS.test(p.replaceAll('\\', '/')) && !isTemporary(p, this.folders());
			f.aside.filter(p => data(p) && !known.has(p) && !sure.has(p)).forEach(path => sure.set(path, { path, command: f.ran ?? f.call, task: f.task }));
			maybe.push(...f.shared.filter(p => data(p) && !known.get(p)?.has(f.task)).map(path => ({ path, command: f.ran ?? f.call, task: f.task, shared: true as const })));
			f.files.filter(p => !f.aside.includes(p) && !f.shared.includes(p)).forEach(p => getOrSet(known, p, new Set<string>()).add(f.task));
		}
		const of = (a: { readonly task: string }) => task === undefined || a.task === task;
		const out = [...sure.values()].filter(of);
		// (the first one of each file; one that surely changed it says more than two that may have)
		maybe.filter(of).forEach(a => out.some(o => o.path === a.path) || out.push(a));
		return out.map(({ path, command, shared }) => ({ path, command, ...(shared ? { shared } : {}) }));
	}

	/**
	 * AI-43: the files that only changed while commands ran that do not name them. No tool of the run wrote them, and no plan
	 * says that the task changes them. The command may have written them, or another one, the user or another program: so
	 * they are never a fault, and nobody puts them back. (Seen in a real run: another program changed a file during a test,
	 * and the last check had it taken out again.) What only builds and test runners write is their work.
	 * `task`: as it is for this task; without one: those that are nobody's.
	 */
	unsure(task?: string): IUnsure[] {
		const all = this.facts.filter(f => f.files.length);
		const isMade = (p: string, command: string) => { const file = inFolder(p, this.folders())?.rest ?? p.replaceAll('\\', '/'); return MADE_BY_TOOLS.test(file) || (MADE_BY_BUILDS.test(file) && buildsProgram(command)); };
		const isOwn = (f: IFact, p: string) => !f.unnamed.includes(p) || this.isPlanned(f.task, p) || isMade(p, f.ran ?? f.call);
		const own = new Set(all.filter(f => task === undefined || f.task === task).flatMap(f => f.files.filter(p => isOwn(f, p))));
		const out = new Map<string, IUnsure>();
		for (const f of this.list(task)) {
			f.unnamed.filter(p => !own.has(p) && !out.has(p)).forEach(path => out.set(path, { path, command: f.ran ?? f.call, ...(f.aside.includes(path) || f.shared.includes(path) || f.earlier ? {} : { isNew: true as const }) }));
		}
		return [...out.values()];
	}

	/** Whether anything changed after this call, whoever did it. */
	changedAfter(no: number): boolean {
		return this.facts.some(f => f.no > no && f.changed.length > 0);
	}

	private unsurePaths(task: string | undefined): ReadonlySet<string> {
		return new Set(this.unsure(task).map(u => u.path));
	}

	/** AI-35: the pictures its calls made or looked at, the newest first. */
	picturePaths(task: string | undefined): string[] {
		const looked = (f: IFact) => f.tool === LOOK_AT_IMAGE_TOOL && f.ok ? [f.picture ?? f.call] : [];
		const all = [...new Set(this.list(task).reverse().flatMap(f => [...looked(f), ...f.files.filter(isPictureName)]))];
		// (looked at with a short path and changed with the whole one: one picture)
		return all.filter(p => !all.some(o => o !== p && isThatPicture(o, p) && !isThatPicture(p, o)));
	}

	/** AI-35: the code that was changed after the work had made this picture (`made`: the time of the file): it shows the program as it was before that. */
	changedSince(picture: string, made: number): string[] {
		const own = (f: IFact) => f.files.some(p => isThatPicture(p, picture));
		const all = this.list(undefined);
		return all.some(own) ? [...new Set(all.filter(f => f.at !== undefined && f.at > made && !own(f)).flatMap(f => f.files.filter(isProgramFile)))] : [];
	}

	/** AI-34: a test built the program. `done`: the build surely ran to its end. */
	builtByTest(command: string, done: boolean): void {
		this.testBuilds.push({ ...this.now(), command: oneLine(command), done });
	}

	private now(): IMoment {
		return { no: Math.max(0, ...this.facts.map(f => f.no)), nth: this.back.length + this.testBuilds.length + 1 };
	}

	/** The last build that ran to its end, of a call or of a test, and one of a test after it that may have stopped in the middle. */
	private builds(): { readonly done?: IMoment & { readonly command: string }; readonly half?: IMoment & { readonly command: string } } {
		const call = this.facts.findLast(f => f.tool === RUN_COMMAND_TOOL && f.ok && buildsProgram(f.call) && !this.gone.has(f.no));
		const since = this.testBuilds.filter(b => !call || isLater(b, call));
		const last = since.at(-1);
		return { done: since.findLast(b => b.done) ?? (call && { no: call.no, command: call.call }), ...(last && !last.done ? { half: last } : {}) };
	}

	/** The command of a test whose build may have stopped in the middle, as long as nothing was built after it. */
	halfBuilt(): string | undefined {
		return this.builds().half?.command;
	}

	/** AI-45: where the record ends now, for {@link since}. (In the order in which the calls ended: a long command began before others.) */
	mark(): IFactsMark {
		return { calls: this.facts.length, back: this.back.length, builds: this.testBuilds.length };
	}

	/** AI-45: what the work did since then, whoever looks at a test that ran at that time. */
	since(mark: IFactsMark): IFactsSince {
		const calls = this.facts.slice(mark.calls).filter(f => !f.readOnly || f.files.length);
		const commands = calls.filter(f => f.tool === RUN_COMMAND_TOOL).map(f => f.ran ?? f.call);
		return {
			// (what a build made is told by `built`)
			files: [...new Set([...calls.flatMap(f => f.tool === RUN_COMMAND_TOOL ? f.files.filter(p => !(buildsProgram(f.call) && maybeBuilt(p, f.call, this.folders()))) : f.files), ...this.back.slice(mark.back).flatMap(b => b.files)])], commands,
			names: calls.filter(f => !f.files.length && f.tool !== RUN_COMMAND_TOOL).flatMap(f => f.changed),
			built: commands.some(buildsProgram) || this.testBuilds.length > mark.builds,
			ran: calls.some(f => f.tool !== RUN_COMMAND_TOOL && /_(?:run|execute|resume|stop)_/.test(f.tool)) || this.running(mark.calls) !== this.running()
		};
	}

	/** The commands that ran in the background after so many calls, as far as the work looked at them. */
	private running(calls = this.facts.length): string {
		const now = new Set<string>();
		this.facts.slice(0, calls).forEach(f => f.background && (f.ended ? now.delete(f.background) : now.add(f.background)));
		return [...now].sort().join();
	}

	/** AI-45: whether the built program is the code as it is now; undefined: nobody saw a build. */
	program(): 'new' | 'old' | undefined {
		const { done, half } = this.builds();
		const wrote = this.facts.filter(f => !this.gone.has(f.no) && !(f.tool === RUN_COMMAND_TOOL && buildsProgram(f.call)));
		return half ? 'old' : done && ([...wrote, ...this.back].some(x => isLater(x, done) && this.codeOf(x.files).length) ? 'old' : 'new');
	}

	private codeOf(files: readonly string[]): string[] {
		return files.filter(p => isOwnCode(p) && !isTemporary(p, this.folders()));
	}

	/**
	 * Why the built program is not the work of a task as it is now: code it changed, or that went back, after the last build
	 * (of any task or test), or a build that may have stopped in the middle. Undefined: nothing is newer, or no build was seen.
	 */
	oldBuild(task: string): IOldBuild | undefined {
		const { done, half } = this.builds();
		// (what a build makes is no code of its own)
		const wrote = this.list(task).filter(f => !this.gone.has(f.no) && !(f.tool === RUN_COMMAND_TOOL && buildsProgram(f.call)));
		const newer = done ? [...wrote, ...this.back.filter(b => b.task === task)].filter(x => isLater(x, done) && this.codeOf(x.files).length) : [];
		const files = [...new Set(newer.flatMap(x => this.codeOf(x.files)))];
		const build = half ?? (files.length ? done : undefined);
		return build && { files, command: build.command, no: Math.max(0, half?.no ?? 0, ...newer.map(x => x.no)), ...(half ? { half: true } : {}) };
	}

	/**
	 * AI-36: the task changed its code, or that went back, after a call of it wrote this file the last time (or none did):
	 * what is in it can be of the work before. A command that writes the same again changes nothing, so nobody sees it: the
	 * same command after the last change counts. A page and its style are code here (a picture shows them), but not the pages
	 * of a report.
	 */
	isOlderThanCode(path: string, task: string): boolean {
		const mine = this.list(task).filter(f => !this.gone.has(f.no));
		const wrote = mine.findLast(f => f.files.some(p => isSameFile(p, path)));
		const newer = [...mine, ...this.back.filter(b => b.task === task)].filter(x => (!wrote || isLater(x, wrote))
			&& x.files.some(p => (isOwnCode(p) || (isProgramFile(p) && !isAmongResults(p, this.folders()))) && !isTemporary(p, this.folders())));
		return newer.length > 0 && !mine.some(f => f.tool === RUN_COMMAND_TOOL && f.ok && newer.every(x => isLater(f, x))
			&& wrote?.tool === RUN_COMMAND_TOOL && f.call === wrote.call);
	}

	/** Whether a file was written by a tool that is given its content, not by a command. */
	writtenByTool(path: string): boolean {
		return this.toolWriter(path) !== undefined;
	}

	/** The task whose tool wrote a file last (what a command wrote does not count). */
	toolWriter(path: string): string | undefined {
		// (the whole path: src/a.js is not what out/a.js is built from)
		const plain = (p: string) => p.replaceAll('\\', '/').replace(/^\/private(?=\/(?:tmp|var)\/)/, '');
		return this.facts.findLast(f => f.tool !== RUN_COMMAND_TOOL && f.files.some(p => plain(p) === plain(path)))?.task;
	}

	/** The paths of the files its calls changed (also by a command). */
	changedPaths(task?: string): string[] {
		return [...new Set(this.list(task).flatMap(f => f.files))];
	}

	/**
	 * Whether these words are really in what the calls did and gave, or in one of the `others` (the changes, the files, the
	 * answer, what the Verifier read itself): words that are nowhere prove nothing.
	 */
	shows(task: string | undefined, words: string, others: readonly string[] = []): boolean {
		const facts = this.list(task);
		const unsure = this.unsurePaths(task);
		const texts = [facts.map(f => didLine(f, unsure)).join('\n'), ...others];
		return isShown(words, [...facts, ...texts.map(text => ({ text, keys: keysOf(text) }))]);
	}
}
