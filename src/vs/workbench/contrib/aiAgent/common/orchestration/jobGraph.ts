/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { ticketIdsInText } from '../aiAgentChanges.js';
import { caseId, childrenOf, currentPlan, depthOf, IJob, IJobFile, IJobNeed, IJobRequirement, IJobStep, IJobTask, isEnded, JobEventInput, JobNews, JobStore, leafTasks, NeedKind, NeedState, planSteps, stepId, taskOf, TaskState } from './jobModel.js';

/*
 * AI-07: the graph of a job. The first half turns the plan a model wrote (the intake of a request, the parts of a split
 * task) into tasks that can run: every reference is right, no task waits for itself, two tasks that change the same file
 * come one after the other. The second half says which needs are met, in what state every task is and why, and which tasks
 * begin now. It asks no model and remembers nothing: the same job always gives the same answer, so no state goes back and
 * forth.
 */

export interface IIntakeNeed {
	readonly on: string;
	readonly kind: NeedKind;
	readonly what?: string;
	readonly when?: string;
}

export interface IIntakeTask {
	readonly id: string;
	readonly title: string;
	readonly why: string;
	readonly serves: readonly string[];
	readonly output: 'change' | 'answer';
	readonly doneWhen: readonly string[];
	readonly gives: readonly string[];
	readonly needs: readonly IIntakeNeed[];
	readonly changes: readonly string[];
	readonly size: 'small' | 'large';
}

export interface IIntake {
	readonly goal: string;
	readonly constraints: readonly string[];
	readonly requirements: readonly { readonly id: string; readonly title: string; readonly quote?: string; readonly doneWhen: readonly string[] }[];
	readonly tasks: readonly IIntakeTask[];
	readonly questions: readonly { readonly question: string; readonly assume?: string }[];
	readonly commits: boolean;
}

// ----- texts -----

/** Letters and digits only, in lower case: to see whether two texts say the same words. */
export function plain(text: string): string {
	return text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

/** The words of the quote are really in the text; of one that was shortened ("the button ... is red") every piece. */
export function quotedIn(quote: string, text: string): boolean {
	const pieces = quote.split(/\.{3}|\u2026/).map(plain).filter(piece => piece);
	return pieces.length > 0 && pieces.every(piece => plain(text).includes(piece));
}

/** So many letters are no chance: a shorter limit ("No document") is the user's, also when the terms have the same words. */
const COPIED = 25;

/**
 * The limits without those a model took from what it was told about AnyAgent (`terms`): a sentence copied from there, or one
 * in other words about a thing only the terms name (.agents). `said`: everything the user said and what belongs to it.
 */
export function limitsOfUser(limits: readonly string[], terms: string, said: string): string[] {
	const names = (terms.match(/(?<![\w.])\.\w+/g) ?? []).filter(n => !said.includes(n));
	return limits.filter(l => quotedIn(l, said) || !names.some(n => l.includes(n)) && !(plain(l).length >= COPIED && quotedIn(l, terms)));
}

/** "T1, T2 and T3" */
const listed = (names: readonly string[]) => names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;

// ----- reading what a model wrote: whatever is not there or of another kind is empty -----

const line = (v: unknown): string => typeof v === 'string' || typeof v === 'number' ? String(v).replace(/\s+/g, ' ').trim() : '';

/** A list of lines, nothing twice; a single text is a list of one. */
const lines = (v: unknown): string[] => [...new Set((Array.isArray(v) ? v : [v]).map(line).filter(t => t))];

/** Names of other entries: a list, or one text with commas. */
const names = (v: unknown): string[] => lines(v).flatMap(t => t.split(/\s*[,;]\s*/)).filter(t => t);

/** The objects of a list; a bare text or number stands for the object that has only this field. */
const entries = (v: unknown, field: string): Record<string, unknown>[] =>
	(Array.isArray(v) ? v : [v]).filter(x => x !== undefined && x !== null).map(x => typeof x === 'object' ? x : { [field]: x });

/** `changes` of a task that cannot tell yet what it will change. */
export const UNKNOWN = 'unknown';
/** A word where a list or a text was asked for. */
const NOTHING = /^(?:none|nothing|no|n\/a|-)\.?$/i;

function readNeeds(v: unknown): IIntakeNeed[] {
	return entries(v, 'task').flatMap(n => {
		const what = line(n.what);
		const when = line(n.if);
		const kind: NeedKind = when ? 'condition' : what ? 'data' : 'completion';
		return names(n.task ?? n.part ?? n.on).map(on => ({ on, kind, ...(what ? { what } : {}), ...(when ? { when } : {}) }));
	});
}

/** `otherwise`: the output when neither `output` nor `changes` says it. */
function readTask(t: Record<string, unknown>, id: string, otherwise: IIntakeTask['output']): IIntakeTask {
	const changes = lines(t.changes).filter(c => !NOTHING.test(c));
	const said = line(t.output).toLowerCase();
	const output = said === 'change' || said === 'answer' ? said : changes.length ? 'change' : Array.isArray(t.changes) ? 'answer' : otherwise;
	return {
		id: line(t.id) || id, title: line(t.title), why: line(t.why), serves: names(t.for), output,
		doneWhen: lines(t.done_when), gives: lines(t.gives), needs: readNeeds(t.needs),
		// (an empty list says that it edits nothing, no list says nothing)
		changes: changes.length || output === 'answer' || Array.isArray(t.changes) ? changes : [UNKNOWN],
		size: line(t.size).toLowerCase() === 'large' ? 'large' : 'small'
	};
}

/** Reads the JSON of a reply; what is not there gets an empty value. */
export function readIntake(json: Record<string, unknown>): IIntake {
	return {
		goal: line(json.goal),
		constraints: lines(json.constraints),
		requirements: entries(json.requirements, 'title').map((r, i) => ({ id: line(r.id) || `R${i + 1}`, title: line(r.title), ...(line(r.quote) ? { quote: line(r.quote) } : {}), doneWhen: lines(r.done_when) })),
		tasks: entries(json.tasks, 'title').map((t, i) => readTask(t, `T${i + 1}`, 'change')),
		questions: entries(json.unclear, 'question').map(q => ({ question: line(q.question), ...(line(q.assume) ? { assume: line(q.assume) } : {}) })).filter(q => q.question),
		commits: json.commits === true || line(json.commits).toLowerCase() === 'true'
	};
}

// ----- files and folders -----

interface IPlace {
	/** 0: in the project, 1: in the home folder, 2: from the root of the disk. */
	readonly from: number;
	readonly parts: readonly string[];
}

/** The path in what a model wrote as one: "src/a.ts (new)", "src/a.ts:12", with or without quotes. */
export function barePath(text: string): string {
	const noQuotes = (t: string) => t.trim().replace(/^['"`]+|['"`]+$/g, '');
	return noQuotes(noQuotes(text).replace(/^file:\/\//i, '').replace(/(?:\s+\(|\s*\uff08)[^()\uff08\uff09]*[)\uff09]$/, '').replace(/(?::\d+)+$/, ''));
}

function placeOf(text: string): IPlace {
	const path = barePath(text).replace(/\\/g, '/').normalize('NFC').toLowerCase();
	const parts: string[] = [];
	for (const part of path.replace(/^~(?=\/|$)/, '').split('/')) {
		if (/[*{]/.test(part)) {
			// "src/**/*.ts": everything below src
			break;
		}
		if (part === '..' && parts.length && parts[parts.length - 1] !== '..') {
			parts.pop();
		} else if (part && part !== '.') {
			parts.push(part);
		}
	}
	return { from: /^(?:[a-z]:)?\//.test(path) ? 2 : /^~(?:\/|$)/.test(path) ? 1 : 0, parts };
}

/** The same file, or one is a folder that holds the other. */
export function samePlace(a: string, b: string): boolean {
	const [low, high] = [placeOf(a), placeOf(b)].sort((x, y) => x.from - y.from);
	const agree = (at: number) => low.parts.every((part, i) => at + i >= high.parts.length || part === high.parts[at + i]);
	// "src/a.ts" and "/Users/me/project/src/a.ts": nobody says where the project is, so the first may begin at any part of the second
	return low.from === high.from || !high.parts.length ? agree(0) : high.parts.some((_, at) => agree(at));
}

/** "unknown", "Unknown.", "unknown files in src/", but not a file of that name. */
const isUnknown = (text: string) => /^\W*unknown\b(?![\\/]|\.\w)/i.test(text);
/** Not "unknown", and not words about files ("the old log files"). */
const isPlace = (text: string) => !isUnknown(text) && (/[\\/.]/.test(text) || /^[\w@+$-]+$/.test(text));

/** The tickets in words that are no path: "DEMO-0133 worklog" is that ticket. (But "the files of DEMO-0133" are files nobody knows.) */
const ticketsIn = (text: string) => isPlace(text) || /\bfiles?\b|\u6587\u4ef6/i.test(text) ? [] : ticketIdsInText(text).filter(id => !STANDARDS.test(id));
/** AI-46: what was written as a file. (Seen in a real run: "DEMO-0133 worklog" was taken for files nobody knows, and a task waited 36 minutes for nothing.) */
const placesIn = (texts: readonly string[]) => [...new Set(texts.flatMap(t => { const tickets = ticketsIn(t); return tickets.length ? tickets : [t]; }))];

/**
 * What a task changes, as far as it is known. AI-46: "unknown" only counts when nothing else is said. (Seen in a real run:
 * ["readerTts.ts", "unknown"] waited for ["readerChatHost.ts", "unknown"].) A file nobody named that two of them change after
 * all is safe with the file tools: sharedFiles.ts refuses to replace what another one wrote. But a command can do it, so
 * words that say there are more files ("all files that import it") count.
 */
function placesOf(t: IJobTask): readonly string[] {
	const all = placesIn([...t.changes, ...planSteps(t).flatMap(s => s.files)]);
	const said = all.filter(p => !isUnknown(p));
	return said.length ? said : all;
}

/** AI-43: whether the plan of a task says that it changes this file, or a folder it lies in. */
export const isPlannedIn = (t: IJobTask | undefined, path: string): boolean => !!t && placesOf(t).some(p => isPlace(p) && samePlace(p, path));

/** Two tasks cannot be worked on at the same time: both change `file`, or nobody knows yet which files `unknown` changes. */
interface IClash { readonly file?: string; readonly unknown?: 'this' | 'that' }

function clashOf(t: IJobTask, other: IJobTask): IClash | undefined {
	return clashOfPlaces(placesOf(t), placesOf(other));
}

function clashOfPlaces(mine: readonly string[], its: readonly string[]): IClash | undefined {
	if (!mine.length || !its.length) {
		return undefined;
	}
	if (!its.every(isPlace) || !mine.every(isPlace)) {
		return { unknown: its.every(isPlace) ? 'this' : 'that' };
	}
	const both = mine.find(p => its.some(q => samePlace(p, q)));
	return both !== undefined ? { file: both } : undefined;
}

/** Why a task cannot be worked on beside another one, as the end of "Waits for "; undefined: it can. */
function clash(t: IJobTask, other: IJobTask): string | undefined {
	const c = clashOf(t, other);
	return c && (c.file !== undefined ? `${other.id}, which also changes ${c.file}` : `${other.id}: it is not known yet which files ${c.unknown} task changes`);
}

/** Whether two tasks change the same place; false: they do not, or it is not known yet. */
export function changeTheSame(a: IJobTask, b: IJobTask): boolean {
	const its = placesOf(b);
	return placesOf(a).some(p => isPlace(p) && its.some(q => isPlace(q) && samePlace(p, q)));
}

/** UI-242: two tasks that are not worked on at the same time, only because both change the same files, or nobody knows yet which ones. */
export interface IOneAfterTheOther { readonly from: string; readonly to: string }

const orders = new WeakMap<IJob, { readonly of: string; readonly pairs: readonly IOneAfterTheOther[] }>();

/**
 * Who comes after whom because of the files: as it was for tasks that began, as it will be for the others. Of tasks that
 * change the same there is a pair for each two of them, for each task from the nearest one before it back.
 */
export function oneAfterTheOther(job: IJob): readonly IOneAfterTheOther[] {
	const leaves = leafTasks(job).filter(t => t.startedAt || !isEnded(t));
	// (asked for at every drawing, and comparing paths takes time)
	const of = JSON.stringify([leaves.map(t => [t.id, t.changes, planSteps(t).map(s => s.files), t.startedAt, t.endedAt, t.startNow]), job.tasks.map(t => t.needs.map(n => [n.on, n.state]))]);
	let known = orders.get(job);
	if (known?.of !== of) {
		known = { of, pairs: findOrder(job, leaves) };
		orders.set(job, known);
	}
	return known.pairs;
}

function findOrder(job: IJob, leaves: readonly IJobTask[]): IOneAfterTheOther[] {
	const byTurn = new JobNow(job).byTurn(leaves.filter(t => !t.startedAt));
	const began = leaves.filter(t => t.startedAt).sort((a, b) => a.startedAt! < b.startedAt! ? -1 : a.startedAt! > b.startedAt! ? 1 : 0);
	const all = [...began, ...byTurn].map(t => {
		// (what a task was to change when it was made says why another one waited: its plan may know better since)
		const [now, first] = [placesOf(t), placesIn(t.changes)];
		return { t, now, first: now.join('\n') === first.join('\n') ? now : first };
	});
	return all.flatMap((b, i) => all.slice(0, i).filter(a => {
		if (!b.t.startedAt) {
			return !!clashOfPlaces(a.now, b.now);
		}
		return !!a.t.endedAt && b.t.startedAt >= a.t.endedAt && !!(clashOfPlaces(a.now, b.now) ?? clashOfPlaces(a.first, b.first));
	}).map(a => ({ from: a.t.id, to: b.t.id })).reverse());
}

/** The tasks that come to an end by themselves, now or later: a task that was set aside is tried again when they have. */
export function tasksThatGoOn(job: IJob): IJobTask[] {
	const now = new JobNow(job);
	return leafTasks(job).filter(t => !isEnded(t) && now.goesOn(t));
}

export function mayRunTogether(a: IJobTask, b: IJobTask): boolean {
	return !clashOf(a, b);
}

// ----- the tickets and files a request names -----

const FILE_ENDINGS = new Set(('ts tsx mts cts js jsx mjs cjs json jsonc jsonl md mdx txt rtf log env py ipynb sh zsh bat ps1 css scss sass less html htm svg png jpg jpeg gif webp ico icns '
	+ 'pdf csv tsv xlsx xls docx doc pptx ppt yaml yml toml ini cfg conf lock xml plist sql sqlite java kt kts swift go rs rb php c h cc cpp hpp m mm cs vue svelte lua dart scala gradle '
	+ 'tex srt vtt mp3 wav m4a flac mp4 mov mkv webm zip gz tar dmg exe pkg ttf otf woff woff2').split(' '));
/** "Node.js", "console.log", "process.env", "f.lock" are no files: with these endings only a name with a folder is one. */
const NOT_ALONE = new Set('js log env lock c h m'.split(' '));
/** They look like the id of a ticket. */
const STANDARDS = /^(?:ISO|IEC|IEEE|RFC|CVE|DIN|ANSI|UTF|SHA)-/;

/** The tickets and files a text names, as it writes them. In doubt a name is left out: nobody should be asked about "Node.js". */
export function namesIn(text: string): string[] {
	const said = text.replace(/```[\s\S]*?(?:```|$)/g, ' ').replace(/\b(?:https?|file):\/\/\S+/gi, ' ');
	const files: string[] = [];
	for (const m of said.matchAll(/[\w@~.+$\\/:-]+/g)) {
		const after = said.slice(m.index + m[0].length, m.index + m[0].length + 8);
		const name = m[0].replace(/[.:\\/-]+$/, '').replace(/:\d+$/, '');
		const ending = /[^\\/.]\.([a-z][a-z0-9]*)$/i.exec(name)?.[1].toLowerCase() ?? '';
		// (a line of an error report, "a.ts:12:5" or "a.py", line 3", names what went wrong, not what to do; "res.json()" is a call)
		if (!FILE_ENDINGS.has(ending) || /:\d+$/.test(name) || /^", line/.test(after) || after.startsWith('(')) {
			continue;
		}
		const first = /^[^\\/]+(?=[\\/])/.exec(name)?.[0];
		// "example.com/a.html", "Vue.js/Next.js"
		if (first === undefined ? NOT_ALONE.has(ending) : /^(?:[\w-]+\.)+[a-z]{2,}$/i.test(first)) {
			continue;
		}
		files.push(name);
	}
	return [...new Set([...ticketIdsInText(said).filter(id => !STANDARDS.test(id)), ...files])];
}

/** The names of the request that nothing in the plan mentions. */
function forgottenNames(raw: IIntake, request: string): string[] {
	const all = namesIn(request);
	const plan = JSON.stringify(raw);
	const last = (name: string) => name.split(/[\\/]/).pop()!;
	return all.filter(name => {
		// (two files with the same name in two folders: the name alone does not say which one is meant)
		const looked = all.some(x => x !== name && last(x).toLowerCase() === last(name).toLowerCase()) ? name.replace(/^\.[\\/]/, '') : last(name);
		return !new RegExp(`(?<![\\w-])${looked.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`, 'i').test(plan)
			&& !raw.tasks.some(t => t.changes.some(c => isPlace(c) && samePlace(c, name)));
	});
}

// ----- checking the tasks of a plan -----

/** The way from one task to another one along `next`, both included; undefined: there is none. */
function way(from: string, to: string, next: (id: string) => readonly string[], seen = new Set<string>()): string[] | undefined {
	if (from === to) {
		return [to];
	}
	seen.add(from);
	for (const id of next(from)) {
		const rest = seen.has(id) ? undefined : way(id, to, next, seen);
		if (rest) {
			return [from, ...rest];
		}
	}
	return undefined;
}

const nextOf = (tasks: readonly IIntakeTask[]) => (id: string) => tasks.find(t => t.id === id)?.needs.map(n => n.on) ?? [];

interface ICheckedTasks {
	readonly tasks: readonly IIntakeTask[];
	readonly problems: readonly string[];
	readonly notes: readonly string[];
	/** The needs of something that is not in the plan. They are left out. */
	readonly lost: readonly { readonly by: string; readonly on: string }[];
}

/**
 * Makes tasks that can run of those a model wrote, with new ids. `problems` are for the model, with the ids it wrote;
 * `notes` say what code repaired. The tasks can run also when a problem is left: a need that closes a circle is left out.
 */
function checkTasks(raw: readonly IIntakeTask[], newId: (n: number) => string): ICheckedTasks {
	const problems: string[] = [];
	const notes: string[] = [];
	const lost: { by: string; on: string }[] = [];
	const said = raw.filter(t => t.title || t.doneWhen.length);
	const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
	const tasks = said.map((t, i) => {
		const title = t.title || t.doneWhen[0];
		return { ...t, id: newId(i + 1), title, doneWhen: t.doneWhen.length ? t.doneWhen : [title], gives: [...t.gives], needs: [] as IIntakeNeed[] };
	});

	const asked = said.flatMap((t, by) => t.needs.flatMap(need => {
		const on = said.findIndex(x => same(x.id, need.on));
		if (on < 0) {
			lost.push({ by: t.id, on: need.on });
		}
		return on < 0 ? [] : [{ by, on, need }];
	}));
	// (those that agree with the order of the plan first: of a circle the need against the order is left out)
	for (const { by, on, need } of asked.sort((a, b) => Number(a.on > a.by) - Number(b.on > b.by))) {
		const circle = way(tasks[on].id, tasks[by].id, nextOf(tasks))?.map(id => said[tasks.findIndex(t => t.id === id)].id);
		if (circle) {
			const all = [circle[circle.length - 1], ...circle];
			problems.push(on === by ? `${said[by].id} needs itself.` : `${circle.map((id, i) => `${all[i]} needs ${id}`).join(', ')}: they wait for each other, none of them could begin. Take out the need that is not necessary.`);
			continue;
		}
		const what = need.what && (tasks[on].gives.find(g => plain(g) === plain(need.what!)) ?? need.what);
		if (what && !tasks[on].gives.includes(what)) {
			tasks[on].gives.push(what);
			notes.push(`${tasks[on].id} also gives "${what}", because ${tasks[by].id} uses it`);
		}
		// (a need is known by its task, its kind and its result: two conditions on the same result are one)
		const had = tasks[by].needs.findIndex(n => n.on === tasks[on].id && n.kind === need.kind && n.what === what);
		const when = had < 0 ? need.when : lines([...(tasks[by].needs[had].when ?? '').split(' and '), need.when]).join(' and ');
		tasks[by].needs.splice(had < 0 ? tasks[by].needs.length : had, 1, { on: tasks[on].id, kind: need.kind, ...(what ? { what } : {}), ...(when ? { when } : {}) });
	}

	tasks.forEach((t, j) => {
		// (from the nearest one back: T3 waits for T2 and so for T1)
		for (const before of tasks.slice(0, j).reverse()) {
			const its = placesIn(before.changes);
			const both = placesIn(t.changes).find(p => isPlace(p) && its.some(q => isPlace(q) && samePlace(p, q)));
			if (both !== undefined && !way(t.id, before.id, nextOf(tasks)) && !way(before.id, t.id, nextOf(tasks))) {
				t.needs.push({ on: before.id, kind: 'logical' });
				notes.push(`${t.id} waits for ${before.id}, because both change ${both}`);
			}
		}
	});
	return { tasks, problems, notes, lost };
}

// ----- the intake of a request (section 4 of the specification) -----

const MANY_TASKS = 12;

/**
 * `problems` go back to the model once; `notes` say what code repaired. `known`: what the model read beside the request
 * (tickets, files, rules, the conversation before): the words of a requirement may come from there. With at least one task
 * the intake that comes back can run, also when problems are left: then it still says more than fallbackIntake().
 */
export function checkIntake(raw: IIntake, request: string, known = ''): { readonly intake: IIntake; readonly problems: readonly string[]; readonly notes: readonly string[] } {
	const checked = checkTasks(raw.tasks, n => `T${n}`);
	const problems: string[] = [];
	const notes: string[] = [];

	const said = raw.requirements.filter(r => r.title || r.doneWhen.length || r.quote);
	const requirements = said.map((r, i) => {
		const title = r.title || r.doneWhen[0] || r.quote!;
		const quote = r.quote && (quotedIn(r.quote, request) || quotedIn(r.quote, known)) ? r.quote : undefined;
		if (r.quote && !quote) {
			notes.push(`These words of R${i + 1} are not in the request and are left out: "${r.quote}"`);
		}
		return { id: `R${i + 1}`, title, ...(quote ? { quote } : {}), doneWhen: r.doneWhen.length ? r.doneWhen : [title] };
	});
	if (!requirements.length) {
		problems.push('There is no requirement: say what the user wants.');
		requirements.push(...fallbackIntake(request).requirements.map(r => ({ ...r, title: raw.goal || r.title })));
	}

	const tasks = checked.tasks.map(t => {
		const own = requirements.filter((_, i) => t.serves.some(id => id.toLowerCase() === said[i]?.id.toLowerCase()));
		const serves = own.length || requirements.length > 1 ? own : requirements;
		return { ...t, serves: serves.map(r => r.id), why: t.why || (serves.length ? `It is needed for: ${serves.map(r => r.title).join('; ')}` : '') };
	});
	if (!tasks.length) {
		problems.push('There is no task: say which work has to be done.');
	} else {
		problems.push(...requirements.filter(r => !tasks.some(t => t.serves.includes(r.id))).map(r =>
			`No task takes care of ${said[Number(r.id.slice(1)) - 1].id} "${r.title}": put its id into "for" of the task that does it, or add a task.`));
	}
	problems.push(...checked.problems, ...forgottenNames(raw, request).map(name => `The request names ${name}, but nothing in the plan mentions it.`));
	notes.push(...checked.lost.map(l => `${l.by} needed ${l.on}, which is not in the plan`), ...checked.notes, ...(tasks.length > MANY_TASKS ? [`${tasks.length} tasks were planned`] : []));

	return { intake: { ...raw, goal: raw.goal || requirements.map(r => r.title).join('; '), requirements, tasks }, problems, notes };
}

/** When no plan can be used: the whole request is one requirement and one task. */
export function fallbackIntake(request: string): IIntake {
	const first = line(request.trim().split('\n')[0]);
	const title = first.length > 120 ? `${first.slice(0, 117)}...` : first || 'The request';
	const doneWhen = ['Everything the request asks for is done'];
	return {
		goal: title, constraints: [], questions: [], commits: false,
		requirements: [{ id: 'R1', title, ...(first ? { quote: first } : {}), doneWhen }],
		tasks: [{
			id: 'T1', title, why: 'It is what the user asked for', serves: ['R1'], output: 'change', doneWhen, gives: [], needs: [], changes: [UNKNOWN],
			size: request.trim().length > 400 || namesIn(request).length > 1 ? 'large' : 'small'
		}]
	};
}

function taskEvents(tasks: readonly IIntakeTask[], by: IJobTask['by'], parent?: string): JobEventInput[] {
	return [
		...tasks.map(({ needs: _needs, ...t }): JobEventInput => ({ e: 'task', ...t, by, ...(parent !== undefined ? { parent } : {}) })),
		...tasks.flatMap(t => t.needs.map((n): JobEventInput => ({ e: 'need', task: t.id, ...n, state: 'open' })))
	];
}

/** The plan as events. The states of the tasks come from stateEvents(). */
export function intakeEvents(intake: IIntake): JobEventInput[] {
	return [
		{ e: 'goal', goal: intake.goal, constraints: intake.constraints, ...(intake.commits ? { commits: true } : {}) },
		...intake.questions.map((q, i): JobEventInput => ({ e: 'question', id: `Q${i + 1}`, ...q })),
		...intake.requirements.map((r): JobEventInput => ({ e: 'req', ...r })),
		...taskEvents(intake.tasks, 'plan')
	];
}

// ----- splitting a task (section 6.4) -----

const MAX_DEPTH = 2;

/** The parts of a task; `args` as the model sent them. The problems are the answer of the tool. */
export function checkSplit(job: IJob, parent: IJobTask, args: Record<string, unknown>): { readonly parts: readonly IIntakeTask[]; readonly join: string; readonly problems: readonly string[] } {
	/** 2, "2", "part 2", "#2", "T3.2" */
	const partName = (on: string) => {
		const number = on.replace(`${parent.id}.`, '').replace(/^(?:part|p|#)\s*/i, '');
		return /^\d+$/.test(number) ? `part ${number}` : on;
	};
	const raw = entries(args.parts, 'title').map((p, i) => {
		const t = readTask(p, '', parent.output);
		return { ...t, id: `part ${i + 1}`, serves: parent.serves, needs: t.needs.map(n => ({ ...n, on: partName(n.on) })) };
	});
	const { tasks: parts, problems: found, lost } = checkTasks(raw, n => `${parent.id}.${n}`);
	const problems = [...lost.map(l => `${l.by} needs "${l.on}", which is no part: "needs" has the numbers of other parts (the first part is 1).`), ...found];
	if (childrenOf(job, parent.id).length) {
		problems.push('This task was split already.');
	} else if (depthOf(job, parent.id) >= MAX_DEPTH) {
		problems.push('This task is a part of a part and is not split any further: make steps (submit_plan).');
	} else if (parts.length < 2) {
		problems.push('That is one piece of work: make steps (submit_plan), or name at least two parts.');
	} else if (!parts.some((a, i) => parts.slice(i + 1).some(b => !way(a.id, b.id, nextOf(parts)) && !way(b.id, a.id, nextOf(parts))))) {
		problems.push('Each part has to wait for another one (it needs its result, or both change the same file), so nothing can be done at the same time: make them steps (submit_plan).');
	}
	const join = line(args.join);
	return { parts, join: NOTHING.test(join) ? '' : join, problems };
}

export function splitEvents(parent: IJobTask, parts: readonly IIntakeTask[], join: string): JobEventInput[] {
	return [{ e: 'split', task: parent.id, ...(join ? { join } : {}) }, ...taskEvents(parts, 'split', parent.id)];
}

// ----- the job as it is now (section 5) -----

/** `not needed`: what it depended on is not so. */
type TaskEnd = 'completed' | 'failed' | 'cancelled' | 'not needed';

/** Why a task that has not ended cannot be worked on. */
interface IHold {
	readonly why: string;
	/** Nothing that is worked on changes it: the user or something outside is needed, or what it needs was not finished. */
	readonly stuck?: boolean;
}

const notFinished = (id: string) => `${id} was not finished`;

/** A result that is there and checked, by its name. A split task gives also what one of its parts gave. */
export function givenResult(job: IJob, task: string, name: string): IJobTask['artifacts'][number] | undefined {
	const own = taskOf(job, task)?.artifacts.find(a => plain(a.name) === plain(name));
	return own ?? childrenOf(job, task).map(p => givenResult(job, p.id, name)).find(a => a);
}

/**
 * What follows from the facts of a job. The needs, the states and who begins come from the same place, so they always
 * agree, and one look is enough: what follows from an event that is not written yet is seen too.
 */
class JobNow {
	private readonly ends = new Map<string, TaskEnd | undefined>();
	private readonly chains = new Map<string, number>();
	private going: ReadonlySet<string> | undefined;
	private starting: readonly IJobTask[] | undefined;
	private readonly workers: number;

	/** `extra`: places beside `maxWorkers`, for tasks the user started when all of those were taken. */
	constructor(private readonly job: IJob, private readonly running: ReadonlySet<string> = new Set(), maxWorkers = 1, private readonly extra = 0) {
		this.workers = Math.max(1, Math.floor(maxWorkers) || 1);
	}

	/** How a task has ended (undefined: it has not). A split task ends with its parts, and goes on when one of them does. */
	end(t: IJobTask): TaskEnd | undefined {
		if (!this.ends.has(t.id)) {
			// (so that it comes to an end also when a damaged log makes a circle)
			this.ends.set(t.id, undefined);
			this.ends.set(t.id, this.findEnd(t));
		}
		return this.ends.get(t.id);
	}

	private findEnd(t: IJobTask): TaskEnd | undefined {
		const parts = childrenOf(this.job, t.id).map(p => this.end(p));
		if (parts.includes(undefined)) {
			return undefined;
		}
		if (t.state === 'completed' || t.state === 'failed') {
			return t.state;
		}
		if (parts.length ? parts.every(e => e === 'not needed') : this.notNeeded(t)) {
			return 'not needed';
		}
		if (t.state === 'cancelled' || !parts.length) {
			return t.state === 'cancelled' ? 'cancelled' : undefined;
		}
		return parts.find(e => e === 'failed') ?? parts.find(e => e === 'cancelled') ?? (t.join ? undefined : 'completed');
	}

	/** Why a task is not needed: a condition does not hold, or what would have shown it was not needed itself. */
	private notNeeded(t: IJobTask): string | undefined {
		for (const n of t.needs.filter(x => x.kind === 'condition')) {
			const { state, why } = this.need(t, n);
			if (state === 'not_met' && why !== notFinished(n.on)) {
				return `Not needed: ${why || `this is not so: ${n.when}`}`;
			}
		}
		return undefined;
	}

	/** Its worker is at it, or it was split: then its parts are. */
	private hasBegun(t: IJobTask): boolean {
		return (t.state === 'running' || t.state === 'analyzing') && !t.blocker && t.needs.every(n => n.state === 'met') || childrenOf(this.job, t.id).length > 0;
	}

	need(t: IJobTask, n: IJobNeed): { readonly state: NeedState; readonly why?: string } {
		if (n.state === 'met' && this.hasBegun(t)) {
			// it is worked on with what it got: that is not taken back
			return n;
		}
		const on = taskOf(this.job, n.on);
		if (!on) {
			return { state: 'met', why: `${n.on} is not in the plan` };
		}
		const repair = this.repairOf(on, t);
		if (repair && (n.kind === 'data' || n.kind === 'completion')) {
			return { state: 'open', why: `${repair.id} corrects it first` };
		}
		if (n.kind === 'data' && n.what && givenResult(this.job, n.on, n.what)) {
			// (it was checked, so it is good also when the rest of the other task failed)
			return { state: 'met' };
		}
		switch (this.end(on)) {
			case 'completed':
				// (whether a condition holds is asked once, now that the result is there)
				return n.kind !== 'condition' || !n.when ? { state: 'met' } : n.why === notFinished(n.on) ? { state: 'open' } : n;
			case 'not needed':
				// "install the driver if it is missing, then print": it was there, so nothing is in the way of printing
				return { state: n.kind === 'condition' ? 'not_met' : 'met', why: `${n.on} was not needed` };
			case 'failed':
			case 'cancelled':
				return n.kind === 'logical' ? { state: 'met' } : { state: 'not_met', why: notFinished(n.on) };
		}
		if (n.kind !== 'logical') {
			return { state: 'open' };
		}
		if (t.startNow) {
			// (the other one has not begun, or it could not have been started: now that one waits)
			return { state: 'met', why: 'You started it first' };
		}
		// (only the same file: no reason to wait for the answer of the user to the other task, or for a task that waits for this one)
		return !this.goesOn(on) ? { state: 'met', why: `${n.on} cannot go on now` }
			: this.waitsFor(on, t.id, true) ? { state: 'met', why: `${n.on} waits for this task` } : { state: 'open' };
	}

	/** The task that corrects the result of another one now. Only one that nothing can hold up: nobody may wait for it in vain. */
	private repairOf(on: IJobTask, t: IJobTask): IJobTask | undefined {
		return this.job.tasks.find(r => r.repairs === on.id && r !== t && !t.needs.some(n => n.on === r.id) && !r.needs.length && !r.blocker && !this.end(r) && !childrenOf(this.job, r.id).length);
	}

	/**
	 * It cannot end before the other one has: it needs it, or a task that waits for it, or one of its parts does. `order`:
	 * on the way from what it needs to the other one it also counts when only the order matters.
	 */
	waitsFor(t: IJobTask, other: string, order: boolean): boolean {
		const after = (x: IJobTask, all: boolean) => this.end(x) ? [] : [...x.needs.filter(n => n.kind === 'logical' ? all : this.need(x, n).state !== 'met').map(n => n.on), ...this.openParts(x).map(p => p.id)];
		return after(t, false).some(id => !!way(id, other, from => {
			const x = taskOf(this.job, from);
			return x ? after(x, order) : [];
		}));
	}

	/**
	 * It comes to an end by itself, now or after the tasks it waits for. Not when the user or something outside is needed,
	 * when what it needs was not finished, or when it waits for such a task. Where only the order matters nothing is in the
	 * way for ever, so these needs do not count.
	 */
	goesOn(t: IJobTask): boolean {
		if (!this.going) {
			const going = new Set<string>();
			const tasks = this.job.tasks.filter(x => !x.blocker && !this.end(x)).map(x => ({ id: x.id, needs: x.needs.filter(n => n.kind !== 'logical').map(n => ({ on: n.on, ...this.need(x, n) })), parts: this.openParts(x) }));
			const more = () => tasks.filter(x => !going.has(x.id) && (!x.parts.length || x.parts.some(p => going.has(p.id)))
				&& x.needs.every(n => n.state === 'met' || (n.state === 'open' && (going.has(n.on) || !!this.end(taskOf(this.job, n.on)!)))));
			for (let found = more(); found.length; found = more()) {
				found.forEach(x => going.add(x.id));
			}
			this.going = going;
		}
		return this.going.has(t.id);
	}

	hold(t: IJobTask): IHold | undefined {
		const unwanted = this.notNeeded(t);
		if (unwanted) {
			return { why: unwanted };
		}
		const needs = t.needs.map(n => ({ n, now: this.need(t, n) }));
		if (t.blocker) {
			return { why: t.blocker.what, stuck: true };
		}
		const missing = needs.filter(x => x.now.state === 'not_met').map(x => x.n);
		if (missing.length) {
			return { why: `Needs ${listed(missing.map(n => this.wanted(t, n)))}, which ${new Set(missing.map(n => n.on)).size > 1 ? 'were' : 'was'} not finished`, stuck: true };
		}
		const open = needs.filter(x => x.now.state === 'open');
		if (open.length) {
			return { why: `Waits for ${listed(open.map(x => `${this.wanted(t, x.n)}${x.now.why ? ` (${x.now.why})` : ''}`))}`, stuck: !this.goesOn(t) };
		}
		const parts = this.openParts(t);
		return parts.length && !this.goesOn(t) ? { why: `Its part ${parts[0].id}: ${this.hold(parts[0])!.why}`, stuck: true } : undefined;
	}

	/** Why the user cannot have a task begin now, in one sentence. */
	notNow(t: IJobTask): string | undefined {
		if (this.job.end) {
			return 'The run has ended.';
		}
		if (this.end(t) || isEnded(t)) {
			return t.state === 'completed' ? 'It is done already.' : 'It has ended.';
		}
		if (this.openParts(t).length) {
			return 'It was split into parts. Start one of them.';
		}
		if (t.state === 'running' || t.state === 'analyzing') {
			return 'It is being worked on now.';
		}
		if (t.startNow || t.state === 'ready') {
			return 'It is starting now.';
		}
		if (t.blocker?.kind === 'user') {
			return 'It waits for your answer.';
		}
		const needs = t.needs.filter(n => n.kind !== 'logical').map(n => ({ on: n.on, ...this.need(t, n) }));
		const ids = (state: NeedState) => [...new Set(needs.filter(n => n.state === state).map(n => n.on))];
		const [missing, open] = [ids('not_met'), ids('open')];
		if (missing.length) {
			return `It needs ${listed(missing)}, which ${missing.length > 1 ? 'were' : 'was'} not finished.`;
		}
		if (open.length) {
			return `${listed(open)} ${open.length > 1 ? 'have' : 'has'} to be done first.`;
		}
		for (const o of this.job.tasks) {
			const c = o !== t && (o.state === 'running' || o.state === 'analyzing' || o.state === 'ready') && !this.openParts(o).length ? clashOf(t, o) : undefined;
			if (c) {
				return c.file !== undefined ? `${o.id} is changing the same file: ${c.file}.` : `${o.id} is being worked on, and it is not known yet whether both change the same files.`;
			}
		}
		return undefined;
	}

	private wanted(t: IJobTask, n: IJobNeed): string {
		switch (n.kind) {
			case 'data': return n.what ? `"${n.what}" from ${n.on}` : n.on;
			case 'completion': return n.on;
			case 'condition': return `${n.on} (it shows whether this is needed)`;
			case 'logical': {
				const its = placesOf(taskOf(this.job, n.on)!);
				const both = placesOf(t).find(p => isPlace(p) && its.some(q => isPlace(q) && samePlace(p, q)));
				return both !== undefined ? `${n.on} (it also changes ${both})` : n.on;
			}
		}
	}

	openParts(t: IJobTask): IJobTask[] {
		return childrenOf(this.job, t.id).filter(p => !this.end(p));
	}

	/** The state of a task and why; undefined: it has ended and stays so. */
	state(t: IJobTask): { readonly state: TaskState; readonly why?: string } | undefined {
		const end = this.end(t);
		if (end) {
			return isEnded(t) ? undefined : end === 'not needed' ? { state: 'cancelled', why: this.notNeeded(t) ?? 'Not needed: none of its parts was needed' } : { state: end, why: this.partsWhy(t, end) };
		}
		const hold = this.hold(t);
		if (hold) {
			return { state: 'blocked', why: hold.why };
		}
		const split = childrenOf(this.job, t.id).length > 0;
		if (this.openParts(t).length) {
			return { state: 'running' };
		}
		if (this.running.has(t.id)) {
			// (from looking to working: its worker says that itself, when its plan is there)
			return { state: t.state === 'analyzing' || t.state === 'running' ? t.state : t.size === 'large' && !split && !currentPlan(t) ? 'analyzing' : 'running' };
		}
		if (this.next().includes(t)) {
			return { state: 'ready', ...(split ? { why: 'Its parts are done, now they are put together' } : {}) };
		}
		// (those that begin now count as running: the reason is the same before and after they began)
		const beside = this.job.tasks.filter(o => this.running.has(o.id) || this.next().includes(o)).map(o => clash(t, o)).find(why => why);
		return { state: 'queued', why: beside ? `Waits for ${beside}` : this.workers > 1 ? `Waits for its turn: ${this.workers} tasks are worked on at the same time` : 'Waits for its turn: the tasks are done one after the other' };
	}

	private partsWhy(t: IJobTask, end: TaskEnd): string | undefined {
		const part = childrenOf(this.job, t.id).find(p => this.end(p) === end);
		return end === 'completed' || !part ? undefined : `Its part ${end === 'failed' ? notFinished(part.id) : `${part.id} was cancelled`}${part.stateWhy ? `: ${part.stateWhy}` : ''}`;
	}

	/** The tasks that begin now, the most important first. What the user started needs no free place. */
	next(): readonly IJobTask[] {
		if (!this.starting) {
			const busy = this.job.tasks.filter(t => this.running.has(t.id));
			const free = this.workers + this.extra - this.running.size;
			const starting: IJobTask[] = [];
			const waiting = this.job.tasks.filter(t => !this.running.has(t.id) && !this.end(t) && !this.hold(t) && !this.openParts(t).length);
			for (const t of this.byTurn(waiting)) {
				if ((t.startNow || starting.length < free) && [...busy, ...starting].every(o => mayRunTogether(t, o))) {
					starting.push(t);
				}
			}
			this.starting = starting;
		}
		return this.starting;
	}

	/** The most important first: in this order they begin. */
	byTurn(tasks: readonly IJobTask[]): IJobTask[] {
		return [...tasks].sort((a, b) => Number(!!b.startNow) - Number(!!a.startNow) || this.chain(b) - this.chain(a) || a.id.localeCompare(b.id, 'en', { numeric: true }));
	}

	/** How many tasks wait for this one, one behind the other. */
	private chain(t: IJobTask): number {
		if (!this.chains.has(t.id)) {
			this.chains.set(t.id, 0);
			const waiting = this.job.tasks.filter(w => !this.end(w) && w.needs.some(n => n.on === t.id && this.need(w, n).state === 'open'));
			// (what waits for a split task waits for each of its parts)
			const parent = t.parent !== undefined ? taskOf(this.job, t.parent) : undefined;
			this.chains.set(t.id, Math.max(0, ...waiting.map(w => 1 + this.chain(w)), parent ? (parent.join ? 1 : 0) + this.chain(parent) : 0));
		}
		return this.chains.get(t.id)!;
	}
}

/**
 * The needs that are met or not met now (conditions only when their task did not end well). A split task also gets the
 * results its parts gave, by the names it promised, so that whoever needs them finds them there.
 */
export function needEvents(job: IJob): JobNews[] {
	const now = new JobNow(job);
	return [
		...job.tasks.flatMap(t => t.gives.flatMap((name): JobNews[] => {
			const given = givenResult(job, t.id, name);
			return !given || t.artifacts.includes(given) ? [] : [{ e: 'artifact', task: t.id, name, from: given.from, ...(given.text !== undefined ? { text: given.text } : {}), ...(given.inFull !== undefined ? { inFull: given.inFull } : {}) }];
		})),
		...job.tasks.filter(t => !isEnded(t)).flatMap(t => t.needs.flatMap((n): JobEventInput[] => {
			const { state, why } = now.need(t, n);
			return state === n.state ? [] : [{ e: 'need', task: t.id, on: n.on, kind: n.kind, ...(n.what !== undefined ? { what: n.what } : {}), ...(n.when !== undefined ? { when: n.when } : {}), state, ...(why ? { why } : {}) }];
		}))
	];
}

/** The conditions that can be asked now: the task they look at is completed. The answer is a `need` event (met, not_met) with its reason. */
export function conditionsDue(job: IJob): { readonly task: IJobTask; readonly need: IJobNeed }[] {
	const now = new JobNow(job);
	return job.tasks.filter(t => !isEnded(t)).flatMap(task => task.needs
		.filter(n => n.kind === 'condition' && now.need(task, n).state === 'open' && now.end(taskOf(job, n.on)!) === 'completed')
		.map(need => ({ task, need })));
}

/** The files of the parts together: what the first one created stays created. */
function filesOf(parts: readonly IJobTask[]): IJobFile[] {
	const files = new Map<string, IJobFile>();
	for (const f of parts.flatMap(p => p.files)) {
		files.set(f.path, f.change === 'changed' && files.get(f.path)?.change === 'created' ? files.get(f.path)! : f);
	}
	return [...files.values()];
}

/** The tasks of a requirement; the parts of a split task stand behind it. */
function requirementState(now: JobNow, r: IJobRequirement, tasks: readonly IJobTask[]): JobEventInput | undefined {
	const open = tasks.filter(t => !now.end(t));
	if (open.length) {
		// work goes on for something that was not reached
		return (r.state === 'partly' || r.state === 'not_met') && open.some(t => !now.hold(t)?.stuck) ? { e: 'req_state', id: r.id, state: 'open' } : undefined;
	}
	const missing = tasks.filter(t => ['failed', 'cancelled'].includes(now.end(t)!));
	return missing.length && (r.state === 'open' || r.state === 'met')
		? { e: 'req_state', id: r.id, state: tasks.some(t => now.end(t) === 'completed') ? 'partly' : 'not_met', why: `${listed(missing.map(t => t.id))} ${missing.length > 1 ? 'were' : 'was'} not finished` }
		: undefined;
}

/**
 * The states that follow from the needs and from who is running, each with its plain reason; only real changes. A task that
 * has not ended and is not in `running` can begin: its end is written before it leaves `running`. A requirement whose tasks
 * have all ended, and not all well, is not (or partly) met; that it is met only the acceptance says.
 */
export function stateEvents(job: IJob, running: ReadonlySet<string>, maxWorkers: number, extra = 0): JobNews[] {
	const now = new JobNow(job, running, maxWorkers, extra);
	const tasks = job.tasks.flatMap((t): JobNews[] => {
		const is = now.state(t);
		// (why it runs or is ready was said by whoever made it so; what it waits for can change while it waits)
		if (!is || is.state === t.state && ((is.why || undefined) === t.stateWhy || (is.state !== 'blocked' && is.state !== 'queued'))) {
			return [];
		}
		const { state, why } = is;
		const parts = childrenOf(job, t.id).filter(p => p.state === 'completed');
		const together = (result: (p: IJobTask) => string | undefined) => parts.map(p => `${p.title}:\n${result(p) ?? ''}`.trim()).join('\n\n');
		return [
			...(state === 'completed' ? [{ e: 'result' as const, task: t.id, text: together(p => p.result), ...(parts.some(p => p.resultInFull !== undefined) ? { inFull: together(p => p.resultInFull ?? p.result) } : {}), files: filesOf(parts) }] : []),
			{ e: 'task_state', task: t.id, state, ...(why ? { why } : {}) }
		];
	});
	const requirements = job.requirements.map(r => requirementState(now, r, job.tasks.filter(t => t.parent === undefined && t.serves.includes(r.id))));
	return [...tasks, ...requirements.filter(ev => ev !== undefined)];
}

/** Which ready tasks start now, the most important first: the one with the longest row of tasks waiting for it, then the order of the plan. */
export function nextTasks(job: IJob, running: ReadonlySet<string>, maxWorkers: number, extra = 0): IJobTask[] {
	return [...new JobNow(job, running, maxWorkers, extra).next()];
}

/** What the user can do with a task that has not begun, or was set aside. */
export interface IStartNow {
	/** Why it cannot begin now, one plain sentence; undefined: it can. */
	readonly why?: string;
	/** It was set aside: it is tried again, in another way. */
	readonly again?: boolean;
}

/** Whether the user can have a task begin now. For a run that goes on; no model call, no file: it may be asked for every drawing. */
export function canStartNow(job: IJob, taskId: string): IStartNow {
	const t = taskOf(job, taskId);
	const why = t ? new JobNow(job).notNow(t) : `There is no task ${taskId}.`;
	return { ...(why !== undefined ? { why } : {}), ...(t?.blocker && t.blocker.kind !== 'user' ? { again: true } : {}) };
}

/**
 * The user wants a task to begin now: beside the others when every place is taken, and in another way when it was set
 * aside. The runner hears it from the event. With a `why` in the answer nothing happened (also the second of two clicks).
 */
export function startNow(run: Pick<JobStore, 'job' | 'add'>, taskId: string): IStartNow {
	const now = canStartNow(run.job, taskId);
	if (now.why === undefined) {
		run.add({ e: 'start_now', task: taskId });
	}
	return now;
}

/**
 * A task that is worked on turns out to need another one. False: they would wait for each other for ever (the other one is
 * the task itself, holds it, is a part of it, or waits for it), or there is no such task. That it would only come after
 * this one, because both change the same file, is no reason: this order gives way.
 */
export function mayWaitFor(job: IJob, task: string, on: string): boolean {
	const other = taskOf(job, on);
	return !!other && on !== task && !new JobNow(job).waitsFor(other, task, false);
}

// ----- new ids: a number is never used twice, also when one before it is missing -----

const nextNumber = (ids: readonly string[], before: string) =>
	1 + Math.max(0, ...ids.map(id => id.startsWith(before) ? Number(id.slice(before.length)) : 0).filter(n => Number.isInteger(n)));

export function nextTaskId(job: IJob, parent?: string): string {
	const before = parent !== undefined ? `${parent}.` : 'T';
	return `${before}${nextNumber(job.tasks.map(t => t.id), before)}`;
}

export function nextStepId(task: IJobTask): string {
	return stepId(task.id, nextNumber(task.steps.map(s => s.id), stepId(task.id, 0).slice(0, -1)));
}

export function nextCaseId(step: IJobStep): string {
	return caseId(step.id, nextNumber(step.cases.map(c => c.id), caseId(step.id, 0).slice(0, -1)));
}
