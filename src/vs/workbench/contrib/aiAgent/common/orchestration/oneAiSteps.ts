/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CREDENTIAL_MASK } from '../../../customModules/common/credentialVault.js';
import { DELETE_FILE_TOOL, EDIT_FILE_TOOL, LIST_FILES_TOOL, LOOK_AT_IMAGE_TOOL, READ_FILE_TOOL, RUN_COMMAND_TOOL, SEARCH_FILES_TOOL, WRITE_FILE_TOOL } from '../codingTools.js';
import { isSameFile } from '../fileProgress.js';
import { PROTECTED_NOT_RECORDED } from '../protectedRecord.js';
import { currentAttempt, IJob, IJobAction, IJobAttempt } from './jobModel.js';
import { oneStep } from './jobStages.js';
import { oneLine } from './textParts.js';

/*
 * UI-246: the work of one AI (oneAi.ts), cut into steps in the order they were done: "Step 5 Test in the dark theme". Nobody
 * knows how many there will be. The AI names its parts itself (the event `part`); when it did not, a step begins with what
 * it said before an action, or when it works on other requirements than before.
 */

export interface IWorkStep {
	/** Counts on over all attempts. A step never gets another number: what is done later only comes behind it. */
	readonly no: number;
	readonly title: string;
	readonly a: IJobAttempt;
	/** So many actions of the attempt came before it. */
	readonly from: number;
	readonly actions: readonly IJobAction[];
	/** The requirements it was for. Empty: all of them, or none was named. */
	readonly serves: readonly string[];
	/** UI-272: the AI has not said for which requirements it is. */
	readonly unsaid?: true;
	/** over: something else came after it, or the work ended. It does not say that it was right. */
	readonly state: 'running' | 'over' | 'stopped';
	/** When its first action began (ms). */
	readonly begun?: number;
	/** From there to the end of its last action. */
	readonly ms?: number;
	readonly again?: IRanAgain;
}

/** The same script or command ran again and again in a step. */
export interface IRanAgain { readonly what: string; readonly times: number; /** So many of them ended with an error (of a command that hides it nobody knows). */ readonly failed: number }

/** Fewer say nothing. */
const OFTEN = 3;
const MOST_TITLE = 90;
/** What a step is called that nobody gave a name, and that is for no requirement in particular: the kinds of its actions. */
const KINDS: Readonly<Record<string, string>> = {
	[LIST_FILES_TOOL]: 'look for files', [SEARCH_FILES_TOOL]: 'search in files', [READ_FILE_TOOL]: 'read files', [LOOK_AT_IMAGE_TOOL]: 'look at pictures',
	[WRITE_FILE_TOOL]: 'change files', [EDIT_FILE_TOOL]: 'change files', [DELETE_FILE_TOOL]: 'delete files', [RUN_COMMAND_TOOL]: 'run commands'
};
const MOST_KINDS = 3;

/** `live`: the job goes on now. Empty: nothing was done yet, or another kind of job. */
export function stepsOfWork(job: IJob, live = !job.end): readonly IWorkStep[] {
	const step = oneStep(job);
	const newest = currentAttempt(step);
	const steps: IWorkStep[] = [];
	const wanted = job.requirements.filter(r => r.state !== 'dropped').map(r => r.id);
	for (const a of step?.attempts ?? []) {
		const groups = cut(a);
		let from = 0;
		groups.forEach((actions, i) => {
			const named = new Set(actions.flatMap(x => x.serves ?? []));
			const serves = wanted.length > 1 && wanted.every(id => named.has(id)) ? [] : [...named];
			const goesOn = i === groups.length - 1 && !a.report && !a.checking;
			steps.push({
				no: steps.length + 1, title: titleOf(job, a, actions, serves, i === 0, from > 0 && !!a.told?.some(t => t.after === from) && a.actions[from - 1].part === actions[0].part), a, from, actions, serves,
				state: !goesOn ? 'over' : live && a.n === newest?.n && !a.endedAt ? 'running' : 'stopped',
				...(!named.size && actions.some(x => x.unsaid) ? { unsaid: true } : {}), ...timeOf(actions), ...ranAgain(actions)
			});
			from += actions.length;
		});
	}
	return steps;
}

/** The step the AI is at. */
export const stepAtWork = (steps: readonly IWorkStep[]) => steps.at(-1)?.state === 'running' ? steps.at(-1) : undefined;

/** "Step 5" */
export const workStepName = (s: IWorkStep) => `Step ${s.no}`;

/** The steps for each requirement, by its id. One for all of them, or for none, is in none. */
export function stepsFor(steps: readonly IWorkStep[]): ReadonlyMap<string, readonly IWorkStep[]> {
	const all = new Map<string, IWorkStep[]>();
	steps.forEach(s => s.serves.forEach(id => {
		const had = all.get(id);
		if (had) {
			had.push(s);
		} else {
			all.set(id, [s]);
		}
	}));
	return all;
}

/** UI-250: after the AI was told to judge its way anew a step begins, also when it goes on with the same part. */
// ----- told to judge its way anew, and what was corrected (UI-250) -----

export interface IToldNow {
	readonly at: string;
	readonly why: string;
	/** So many actions of the attempt came before it. */
	readonly after: number;
	/** goes_on: nothing came after it yet; answered: it wrote its answer; ended: the run was over; else the next action. */
	readonly then: 'goes_on' | 'answered' | 'ended' | 'acted';
	/** What it said with its next action. Empty: it said something that is protected. Undefined: it said nothing. */
	readonly said?: string;
	/** The steps that came after it, up to the next time it was told. */
	readonly steps: readonly IWorkStep[];
}

/** When the AI was told in an attempt, and what is known of what came then. Nobody knows whether its way really changed. */
export function toldIn(a: IJobAttempt, steps: readonly IWorkStep[], live: boolean): readonly IToldNow[] {
	const mine = steps.filter(w => w.a.n === a.n);
	return (a.told ?? []).map(({ at, why, after }, i, all) => ({
		at, why, after,
		then: a.actions.length > after ? 'acted' : a.report ? 'answered' : live && !a.endedAt ? 'goes_on' : 'ended',
		said: a.actions[after]?.said,
		steps: mine.filter(w => w.from >= after && w.from < (all[i + 1]?.after ?? Infinity))
	}));
}

export interface IChangedAgain { readonly file: string; readonly by: IWorkStep }

/** The files that were changed again after the check: with the last step before it that had changed them, by its number. */
export function changedAgain(steps: readonly IWorkStep[]): ReadonlyMap<number, readonly IChangedAgain[]> {
	const found = new Map<number, IChangedAgain[]>();
	const changes = (w: IWorkStep, file: string) => w.actions.some(x => x.changed?.some(f => isSameFile(f, file)));
	for (const a of new Set(steps.map(w => w.a))) {
		if (a.start !== 'retry') {
			continue;
		}
		// (not what a command printed or built: only what is different in the work)
		for (const { path } of a.files) {
			const by = steps.find(w => w.a === a && changes(w, path));
			const had = by && steps.findLast(w => w.a.n < a.n && changes(w, path));
			if (had) {
				found.set(had.no, [...found.get(had.no) ?? [], { file: path, by }]);
			}
		}
	}
	return found;
}

function cut({ actions, told }: IJobAttempt): IJobAction[][] {
	const groups: IJobAction[][] = [];
	let last: IJobAction | undefined;
	for (const [i, x] of actions.entries()) {
		const begins = !last || told?.some(t => t.after === i) || x.part !== last.part
			|| x.part === undefined && (x.said !== undefined || (x.serves ?? []).join() !== (last.serves ?? []).join());
		if (begins) {
			groups.push([x]);
		} else {
			groups[groups.length - 1].push(x);
		}
		last = x;
	}
	return groups;
}

function titleOf(job: IJob, a: IJobAttempt, actions: readonly IJobAction[], serves: readonly string[], isFirst: boolean, goesOn: boolean): string {
	const { part, said } = actions[0];
	const words = part !== undefined && !(goesOn && said) ? oneLine(job.parts[part]?.title ?? '', MOST_TITLE) : firstSentence(said ?? '');
	return words || (serves.length ? `Work on ${serves.length > 1 ? `${serves.slice(0, -1).join(', ')} and ${serves[serves.length - 1]}` : serves[0]}`
		: isFirst && a.start === 'retry' ? 'Corrections after the check' : isFirst && a.start === 'resume' ? 'After the interruption' : kindsOf(actions));
}

/** "Read files, change files" */
function kindsOf(actions: readonly IJobAction[]): string {
	const kinds = [...new Set(actions.map(x => KINDS[x.tool] ?? 'use other tools'))];
	const words = [...kinds.slice(0, MOST_KINDS), ...(kinds.length > MOST_KINDS ? ['more'] : [])].join(', ');
	return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The first line of a text without its Markdown, up to the end of its first sentence. */
function firstSentence(text: string): string {
	const line = text.split('\n').map(l => l.replace(/^[\s#>*-]+/, '').replace(/[*`]/g, '').trim()).find(l => l) ?? '';
	const sentence = /^.*?[^\s.](?:[.!?](?=\s+[^\sa-z])|[\u3002\uff01\uff1f])/.exec(line)?.[0] ?? line;
	return oneLine(sentence, MOST_TITLE).replace(/(?<!\.)[.:\u3002\uff1a]$/, '');
}

function timeOf(actions: readonly IJobAction[]): Pick<IWorkStep, 'begun' | 'ms'> {
	const begun = Date.parse(actions[0].at ?? '');
	const end = actions.reduce((last, x) => Math.max(last, (Date.parse(x.at ?? '') || 0) + (x.ms ?? 0)), 0);
	return isNaN(begun) ? {} : { begun, ms: Math.max(0, end - begun) };
}

// ----- what ran again and again -----

function ranAgain(actions: readonly IJobAction[]): Pick<IWorkStep, 'again'> {
	const counts = new Map<string, { what: string; times: number; failed: number }>();
	for (const x of actions) {
		if (x.tool === RUN_COMMAND_TOOL && (x.state === 'ok' || x.state === 'failed') && x.notRun === undefined) {
			for (const [key, what] of ranBy(x)) {
				const had = counts.get(key) ?? { what, times: 0, failed: 0 };
				had.times++;
				had.failed += x.state === 'failed' ? 1 : 0;
				counts.set(key, had);
			}
		}
	}
	const most = [...counts.values()].reduce<IRanAgain | undefined>((a, b) => !a || b.times > a.times ? b : a, undefined);
	return most && most.times >= OFTEN ? { again: most } : {};
}

type Ran = ReadonlyMap<string, string>;
const ranByAction = new WeakMap<IJobAction, Ran>();
/** A longer text may have been cut in the log: two of them that look the same need not be the same. */
const MOST_SAME = 1000;

/** What a command surely ran, each once: the scripts, by their path; of one that ran none, the whole command. What cannot be told is left out: rather too few than too many. */
function ranBy(x: IJobAction): Ran {
	let ran = ranByAction.get(x);
	if (!ran) {
		const text = x.on;
		const isWhole = !text.includes(PROTECTED_NOT_RECORDED) && !text.includes(CREDENTIAL_MASK);
		const scripts = isWhole ? scriptsRun(text) : new Map<string, string>();
		ran = scripts.size || !isWhole || text.length > MOST_SAME ? scripts : new Map([[`= ${text}`, oneLine(text, 60)]]);
		ranByAction.set(x, ran);
	}
	return ran;
}

interface IPart { readonly words: readonly string[]; /** What stands before it: it surely runs, or only when that before it went well (or did not). */ readonly after: 'any' | 'and' | 'or' }

const LEFT_OUT = /characters left out here/;

/** The commands of a shell line, without the texts it feeds them (<<EOF). Undefined: it cannot be read safely. */
function shellParts(text: string): readonly IPart[] | undefined {
	const parts: IPart[] = [];
	let words: string[] = [];
	let word: string | undefined;
	let after: IPart['after'] = 'any';
	const texts: string[] = [];
	const endWord = () => {
		if (word !== undefined) {
			words.push(word);
			word = undefined;
		}
	};
	const endPart = (next: IPart['after']) => {
		endWord();
		if (words.length) {
			parts.push({ words, after });
		}
		words = [];
		after = next;
	};
	for (let i = 0; i < text.length; i++) {
		const c = text[i];
		if (c === '\\') {
			word = (word ?? '') + (text[++i] === '\n' ? '' : text[i] ?? '');
		} else if (c === '\'' || c === '"') {
			let end = i + 1;
			for (; end < text.length && text[end] !== c; end++) {
				if (c === '"' && text[end] === '\\') {
					end++;
				}
			}
			if (end >= text.length) {
				return undefined;
			}
			word = (word ?? '') + text.slice(i + 1, end);
			i = end;
		} else if (c === '#' && word === undefined) {
			const end = text.indexOf('\n', i);
			i = end < 0 ? text.length : end - 1;
		} else if (c === '<' && text[i + 1] === '<' && text[i + 2] !== '<') {
			const m = /^<<-?\s*(['"]?)([\w-]+)\1/.exec(text.slice(i, i + 80));
			if (!m) {
				return undefined;
			}
			texts.push(m[2]);
			endWord();
			i += m[0].length - 1;
		} else if (c === '\n') {
			endPart('any');
			for (const name of texts.splice(0)) {
				const rest = text.slice(i + 1);
				const m = new RegExp(`^\\s*${name}[ \\t]*$`, 'm').exec(rest);
				if (!m) {
					return undefined;
				}
				i += m.index + m[0].length;
			}
		} else if (c === ';') {
			endPart('any');
		} else if (c === '&' && text[i + 1] === '&' || c === '|' && text[i + 1] === '|') {
			endPart(c === '&' ? 'and' : 'or');
			i++;
		} else if (c === '|') {
			// (both sides of a pipe run)
			endPart(after);
		} else if (c === '&' && !/[<>]$/.test(text.slice(0, i)) && text[i + 1] !== '>') {
			endPart('any');
		} else if (c === ' ' || c === '\t' || c === '\r') {
			endWord();
		} else {
			word = (word ?? '') + c;
		}
	}
	endPart('any');
	return parts.some(p => p.words.some(w => LEFT_OUT.test(w)) || LEFT_OUT.test(p.words.join(' '))) ? undefined : parts;
}

const RUNS_FILES = /^(?:node|bun|deno|python[\d.]*|ruby|perl|php|bash|sh|zsh|tsx|ts-node)$/;
const IS_SCRIPT = /^[^$`(){}*?<>=]+\.(?:[cm]?[jt]s|py|sh|rb|pl|php)$/;
/** Behind these a file is not run, or another word is meant. */
const NOT_A_RUN = /^(?:-c|-e|-p|-m|-n|-r|--check|--eval|--print|--require|--import|--loader|--experimental-loader|--test|--help|--version)(?:=|$)/;
/** They only say where and how the rest runs. */
const BEFORE = /^(?:cd|export|set|mkdir|source|\.|true|:)$/;

/** The scripts it ran by themselves (not a test runner with a list of files): the path, and the name a reader knows. */
function scriptsRun(text: string): Map<string, string> {
	const found = new Map<string, string>();
	let folder = '';
	let isSure = true;
	for (const { words, after } of shellParts(text) ?? []) {
		// (behind "a &&" it runs only when `a` went well, and that is not known)
		isSure = after === 'any' || after === 'and' && isSure;
		const at = words.findIndex(w => !/^\w+=/.test(w) && !/^(?:env|time|nohup|exec|command)$/.test(w));
		const from = words[at] === 'timeout' ? at + 2 : at;
		const command = words[from]?.replace(/^.*\//, '');
		const args = words.slice(from + 1);
		if (at < 0 || command === undefined) {
			continue;
		}
		if (command === 'cd') {
			folder = placeIn(folder, args[0] ?? '');
		} else if (isSure) {
			const script = RUNS_FILES.test(command) ? scriptOf(args) : /^(?:\.{0,2}\/)/.test(words[from]) && IS_SCRIPT.test(words[from]) ? words[from] : undefined;
			const name = /^(?:npm|pnpm|yarn)$/.test(command) ? packageScript(args) : undefined;
			if (script) {
				// ("index.js" alone says nothing)
				found.set(placeIn(folder, script), script.replace(/^.*\/(?!index\.)/, ''));
			} else if (name) {
				found.set(`${folder} ${name}`, `${command} ${name}`);
			}
		}
		isSure &&= BEFORE.test(command);
	}
	return found;
}

function scriptOf(args: readonly string[]): string | undefined {
	const at = args.findIndex(w => !w.startsWith('-'));
	return at >= 0 && !args.slice(0, at).some(w => NOT_A_RUN.test(w)) && IS_SCRIPT.test(args[at]) ? args[at] : undefined;
}

/** "run build": all of its words, for "run test a" and "run test b" are two things. */
function packageScript(args: readonly string[]): string | undefined {
	const words = args.filter(w => !/^(?:-s|--silent)$/.test(w));
	const end = words.findIndex(w => /[<>]/.test(w));
	const own = (end < 0 ? words : words.slice(0, end)).join(' ');
	return /^(?:run [\w:.-]+|test)(?: |$)/.test(own) ? oneLine(own, 60) : undefined;
}

function placeIn(folder: string, path: string): string {
	const all = /^[/~]/.test(path) || !folder ? path : `${folder}/${path}`;
	return all.replace(/\/(?:\.\/)+/g, '/').replace(/^\.\//, '');
}
