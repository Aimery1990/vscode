/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { groupByMap } from '../../../../../base/common/collections.js';
import { isWindows } from '../../../../../base/common/platform.js';
import { PROTECTED_NOT_RECORDED } from '../protectedRecord.js';
import { someNames } from '../restorePoints.js';
import { withLastQuote } from './checkText.js';
import { callsBefore, callsOf } from './howCalled.js';
import { allPassedTwice, atOdds, gainOf, IJudgeReply, isLook, lookBefore, noResultAgain, sameAgain, takesAsItIs } from './jobControl.js';
import { IUnsure, JobFacts } from './jobFacts.js';
import { plain } from './jobGraph.js';
import { allOf, CaseHow, CaseKind, CaseResult, countedCases, currentPlan, Decision, DECISIONS, FAILURE_CAUSES, FINISHED_STEPS, ICaseOutcome, IJob, IJobAttempt, IJobCase, IJobNeed, IJobReport, IJobRequirement, IJobStep, IJobTask, leafTasks, openQuestions, outcomeOf, planSteps, ProgressClass, RequirementState, SILENT, taskOf, taskOfId, whole } from './jobModel.js';
import { answeredAgain, isNotNeeded, notAllDone, isUpToTheRequest, onlyTold, openPoints, unaskedNow, uncheckedPoints } from './jobText.js';
import { bullets, cutMiddle, cutStart, listed, oneLine, said, saidList, saidObjects, section, wordsOf } from './textParts.js';
import { othersWork, readingsOf } from './workerText.js';

/*
 * AI-07: what the Planner, the Verifier, the Judge and the Writer read, and how their replies are read (their prompts are
 * in rolePrompts.ts). The headings, their order and the lengths were measured on a mid-size model (jobs repository,
 * docs/agent_engine/tools/*_accuracy.py): measure again when one of them changes.
 */

const LIMITS = {
	context: 3_000, request: 12_000, rules: 4_000, known: 62_000, documents: 40_000, document: 40_000, answer: 12_000, diff: 12_000,
	did: 3_000, gave: 24_000, claim: 4_000, output: 1_500, result: 8_000, lastCalls: 20,
	/** the Judge: the changes, a test that failed (only with the whole of it can be seen whether the test is wrong), one that passed */
	judgeDiff: 24_000, failedTest: 5_000, test: 300,
	/** AI-43: what changed while a command ran, and nobody knows by whom */
	meanwhile: 6_000,
	/** acceptance: what a task says, and one of its tests */
	taskSays: 2_000, taskTest: 600,
	/** the answer: the results of all tasks together */
	results: 40_000
};

/** A text the program read before the plan. */
export interface IJobSource {
	/** values: what a card gives the agent beside its goal. project: background, not part of what was asked for. terms: what things are called where the work is done; it asks for nothing and proves nothing. */
	readonly kind: 'ticket' | 'file' | 'values' | 'project' | 'terms';
	/** `SHOP-7 "Weather service" (Todo)`, the path of the file, or a title such as "The project". */
	readonly name: string;
	readonly text: string;
}

/** What is as good as the request itself: the tickets, documents and values that belong to it. */
export const partOfRequest = (known: readonly IJobSource[]): IJobSource[] => known.filter(k => k.kind !== 'project' && k.kind !== 'terms');
/** What can be quoted as said, or shows how something is. */
export const quotable = (known: readonly IJobSource[]): IJobSource[] => known.filter(k => k.kind !== 'terms');
/** The words of AnyAgent for whoever plans or checks; '': this run has no use for them. */
export const termsOf = (known: readonly IJobSource[]): string => known.filter(k => k.kind === 'terms').map(k => k.text.trim()).join('\n');

const theTerms = (terms: string | undefined) => section('WHAT THINGS ARE CALLED HERE (it asks for nothing)', terms ?? '');
const ask = (parts: readonly string[], last: string) => [...parts.filter(p => p), last].join('\n\n');
const write = (fields: string, language: string | undefined) => language ? ` Write ${fields} in ${language}.` : '';
const theRequest = (job: IJob) => section('THE REQUEST', cutMiddle(job.request, LIMITS.request));
const theRules = (job: IJob) => section('THE RULES (how to work; they are no tasks)', cutMiddle(bullets(job.constraints), LIMITS.rules));

// ----- the plan of the job -----

export function intakeRequest(o: { readonly request: string; readonly rules?: string; readonly context?: string; readonly known: readonly IJobSource[]; readonly language?: string }): string {
	const known = quotable(o.known).map(k => `--- ${k.kind === 'ticket' ? 'Ticket ' : k.kind === 'file' ? 'File ' : ''}${k.name} ---\n${k.text.trim()}`).join('\n\n');
	return ask([
		section('THE CONVERSATION BEFORE (short)', cutMiddle(o.context ?? '', LIMITS.context)),
		section('THE REQUEST', cutMiddle(o.request, LIMITS.request)),
		section('THE RULES (how to work; they are no tasks)', cutMiddle(o.rules ?? '', LIMITS.rules)),
		theTerms(termsOf(o.known)),
		section('WHAT IS KNOWN (to look things up; it sets no constraints)', cutMiddle(known, LIMITS.known))
	], `Plan it now (JSON only).${o.language ? ` Answer in ${o.language} (the user's language).` : ''}`);
}

// ----- the test cases -----

/** What the test cases of a step are written from: facts the program read, never words of the Executor. */
export interface IMaterial {
	/** What the request rests on: the tickets and documents it names. */
	readonly documents: readonly { readonly name: string; readonly text: string }[];
	/** What things are called where the work is done. */
	readonly terms?: string;
	/** The step's files and what belongs to them, as they are now. */
	readonly files: readonly { readonly path: string; readonly text: string }[];
	/** Files of the step that are not there yet. */
	readonly missing: readonly string[];
	/** The test commands of the project. */
	readonly commands: readonly string[];
	/** How commands run here ("bash on macOS"); undefined: this run may not run commands. */
	readonly shell?: string;
	/** The programs a command can use, with their versions. */
	readonly programs?: string;
	/** The folder the commands run in. */
	readonly folder?: string;
	/** The same folder when a command has to go there first (the program puts it in front). */
	readonly goTo?: string;
	/** AI-35: the step is about pictures: whether whoever checks can see one. */
	readonly pictures?: 'seen' | 'not_seen';
}

const PICTURE_CASES: Readonly<Record<NonNullable<IMaterial['pictures']>, string>> = {
	seen: 'Whoever checks can see a picture file (png, jpg, gif, webp). What a picture has to show is a case with "how":"look": "what" names the file and what must be seen in it. That the file is there or is not empty says nothing about what it shows.',
	not_seen: 'The model of this run takes no pictures, so nobody here can see what one shows. Test the same thing with a command where that is possible.'
};

const placeOfCommands = (m: IMaterial) => m.folder ?? 'the project folder';

/** A test case as the Verifier wrote it. */
export interface ICaseDraft {
	readonly covers: string;
	readonly what: string;
	readonly how: CaseHow;
	readonly kind: CaseKind;
	readonly command?: string;
	readonly file?: string;
	readonly contains?: string;
	/** The id of the case it stands for. */
	readonly replaces?: string;
}

/** What the request rests on, in sections of their own, all together up to the limit. */
function documentParts(documents: readonly { readonly name: string; readonly text: string }[], heading = ''): string[] {
	let room = LIMITS.documents;
	return documents.map(d => {
		const text = room > 0 ? cutMiddle(d.text, room) : '';
		room -= text.length;
		return section(`${heading}${d.name}`, text);
	});
}

/** What the steps after this one do: nobody may ask it of this step. */
function laterSteps(t: IJobTask, step: IJobStep, what: string): string {
	const plan = planSteps(t);
	const later = plan.slice(plan.indexOf(step) + 1);
	return plan.includes(step) && later.length ? `What later steps do (${what}): ${later.map(s => s.title).join('; ')}` : '';
}

/** What stands before a step whose tests are written while the ones before it are still at work. */
function earlierSteps(t: IJobTask, step: IJobStep): string {
	const plan = planSteps(t);
	const open = plan.slice(0, Math.max(0, plan.indexOf(step))).filter(s => !FINISHED_STEPS.includes(s.state));
	return open.length ? section('WHAT IS DONE BEFORE THIS STEP (it is there when your tests run; the files below do not show all of it yet)', open.map(s => [s.title, bullets(s.expected), callsOf(s)].filter(x => x).join('\n')).join('\n')) : '';
}

function casesParts(job: IJob, t: IJobTask, step: IJobStep, m: IMaterial): string[] {
	const alone = leafTasks(job).length === 1 && planSteps(t).length <= 1;
	return [
		theRequest(job), ...readingsOf(job, true), theRules(job), ...documentParts(m.documents), theTerms(m.terms),
		alone ? '' : section('THE TASK (the step is one part of it)', `${t.title}\nWhy: ${t.why}\nDone when:\n${bullets(t.doneWhen)}`),
		section('THE STEP', [step.title, `Why: ${step.why}`, `Expected:\n${bullets(step.expected)}`, callsOf(step), step.files.length ? `Files: ${step.files.join(', ')}` : '', laterSteps(t, step, 'not there yet when your tests run')].filter(x => x).join('\n')),
		callsBefore(job, t), earlierSteps(t, step),
		...m.files.map(f => section(`FILE ${f.path} (as it is now)`, f.text)),
		...m.missing.map(f => section(`FILE ${f} (as it is now)`, '(not there yet)')),
		section('WHAT YOU MAY USE', [
			m.shell ? `command, file, look\nCommands run in ${placeOfCommands(m)} with ${m.shell}.${m.programs ? ` There are: ${m.programs}` : ''}` : 'file, look (no commands here)',
			m.commands.length ? `Tests of the project: ${m.commands.join(', ')}` : '', m.pictures ? PICTURE_CASES[m.pictures] : ''
		].filter(x => x).join('\n'))
	];
}

/** `lines`: only for these lines of Expected (the end of the request, so that what several calls share is read once). */
export function casesRequest(job: IJob, t: IJobTask, step: IJobStep, m: IMaterial, language?: string, lines: readonly string[] = step.expected): string {
	const last = lines.length === step.expected.length ? 'Write the test cases now (JSON only).'
		: `Write the test cases now, only for these lines of Expected (somebody else writes those of the other lines; JSON only):\n${bullets(lines)}\n`;
	return ask(casesParts(job, t, step, m), `${last}${write('"what" and "look"', language)}`.trim());
}

/** One call writes the cases of so many lines well; a longer Expected is shared, and the calls run at the same time. */
const LINES_OF_A_CALL = 4;
const MOST_CALLS = 3;

/** The lines of Expected, shared between the calls that write test cases for them. */
export function sharedLines(expected: readonly string[]): readonly (readonly string[])[] {
	const calls = expected.length <= LINES_OF_A_CALL + 1 ? 1 : Math.min(MOST_CALLS, Math.ceil(expected.length / LINES_OF_A_CALL));
	const size = Math.ceil(expected.length / calls);
	return Array.from({ length: calls }, (_, i) => expected.slice(i * size, (i + 1) * size));
}

/**
 * The commands of the test cases, to be looked at once more by somebody who does not know what the work gives. `since`: the
 * step is done, these tasks were finished after it, and now the cases fail.
 */
export function casesAgainRequest(job: IJob, t: IJobTask, step: IJobStep, cases: readonly IJobCase[], m: IMaterial, language?: string, since: readonly IJobTask[] = []): string {
	const told = cases.map(c => `${caseRef(step, c.id)} (${c.kind}): ${c.what}\nCovers: ${c.covers || '(what works already)'}\nCommand: ${c.command}`).join('\n\n');
	const later = since.length ? section('DONE SINCE THEN', [
		'The step is finished, and these tasks were finished after it. A case that wants what the request as a whole does not give any more (an order, a number, a text that one of them had to change) is wrong now: correct it, so that it still tests its own line. A case whose result the request still wants is right, whatever they did.',
		...since.map(o => `${o.title}\n${bullets(o.doneWhen)}`)
	].join('\n')) : '';
	return ask([...casesParts(job, t, step, m), later, section('THE TEST CASES', told)], `Look at every case now (JSON only).${write('"why" and "what"', language)}`);
}

/** A test case that is wrong, and how it is right. */
export interface IWrongCase { readonly id: string; readonly why: string; readonly what: string; readonly command: string }

/** The cases the second look found wrong. A finding without another command says nothing that could be used. */
export function readCasesAgain(json: Record<string, unknown>, step: Pick<IJobStep, 'id'>, cases: readonly IJobCase[]): readonly IWrongCase[] | string {
	if (!Array.isArray(json.cases)) {
		return 'it has no "cases" list.';
	}
	return saidObjects(json.cases, 'id').filter(raw => raw.right === false).flatMap(raw => {
		const c = cases.find(x => x.id === caseOfRef(step.id, said(raw.id)));
		const command = isWindows ? said(raw.command) : withLastQuote(said(raw.command));
		return c && command && command !== c.command ? [{ id: c.id, why: oneLine(said(raw.why)) || 'It asks for something else than the request', what: oneLine(said(raw.what)) || c.what, command }] : [];
	});
}

const testOf = (c: IJobCase) => c.how === 'command' ? `command: ${c.command}` : c.how === 'file' ? `file: ${c.file}${c.contains ? ` contains: ${c.contains}` : ' is there'}` : 'somebody reads it';

/** The cases that could not run when they were tried before the work. */
export function repairRequest(job: IJob, t: IJobTask, step: IJobStep, broken: readonly { readonly c: IJobCase; readonly r: ICaseOutcome }[], m: IMaterial, language?: string): string {
	const tried = broken.map(({ c, r }) => ({ c, r: whole(r) })).map(({ c, r }) => [
		`${caseRef(step, c.id)} (${c.kind}): ${c.what}`, `  ${testOf(c)}`,
		'  It could not run as it is written.',
		`  What came out: ${cutStart(r.evidence || r.why || '(nothing)', LIMITS.output)}`
	].join('\n')).join('\n');
	return ask([...casesParts(job, t, step, m), section('YOUR TEST CASES WERE TRIED BEFORE THE WORK', tried)],
		`Correct what is wrong with them: reply with the corrected cases only, each with "replaces":"<its id>" (JSON only). {"cases":[]} when they are right as they are, for example because the step will make the file that is missing.${write('"what" and "look"', language)}`);
}

/** The cases the Judge found wrong. */
export function correctionRequest(job: IJob, t: IJobTask, step: IJobStep, wrong: readonly { readonly c: IJobCase; readonly r?: ICaseOutcome; readonly why: string; readonly quote: string }[], m: IMaterial, language?: string): string {
	const told = wrong.map(x => ({ ...x, r: x.r && whole(x.r) })).map(({ c, r, why, quote }) => [
		`${caseRef(step, c.id)}: ${c.what}`, `  It has to show: ${c.covers}`, `  ${testOf(c)}`,
		r ? `  What came out: ${cutStart(r.evidence || r.why || '(nothing)', LIMITS.output)}` : '', `  Why it is wrong: ${why}`, quote ? `  The words that show it: "${quote}"` : ''
	].filter(x => x).join('\n')).join('\n');
	return ask([...casesParts(job, t, step, m), section('THESE TEST CASES ARE WRONG', told)],
		`Reply with one corrected case for each of them, with "replaces":"<its id>" (JSON only).${write('"what" and "look"', language)}`);
}

/** More would only repeat each other. */
const MOST_CASES = 8;

/** Reads the cases of a reply; a text: why it cannot be used. `step`: its lines are what the cases cover. */
export function readCases(json: Record<string, unknown>, step: Pick<IJobStep, 'id' | 'expected'>, o: { readonly commands: boolean; readonly mayBeEmpty?: boolean }): readonly ICaseDraft[] | string {
	if (!Array.isArray(json.cases)) {
		return 'it has no "cases" list.';
	}
	const cases: ICaseDraft[] = [];
	const dropped: string[] = [];
	for (const raw of saidObjects(json.cases, 'what')) {
		const command = isWindows ? said(raw.command) : withLastQuote(said(raw.command));
		const file = said(raw.file).replace(/^\.\//, '');
		const named: CaseHow = raw.how === 'command' || raw.how === 'file' || raw.how === 'look' ? raw.how : command ? 'command' : file ? 'file' : 'look';
		// (a file without the text that must be in it: somebody has to read it, that it is there proves nothing)
		const how: CaseHow = named === 'file' && file && !said(raw.contains) ? 'look' : named;
		if ((how === 'command' && !command) || (how === 'file' && !file) || (how === 'command' && !o.commands)) {
			dropped.push(how === 'command' && command ? 'no commands can run here' : `a ${how} case without its ${how}`);
			continue;
		}
		const covers = nearestLine(said(raw.covers), said(raw.what), step.expected);
		const replaces = said(raw.replaces);
		cases.push({
			covers, what: `${how !== named && !said(raw.what).includes(file) ? `${file}: ` : ''}${oneLine(said(raw.what) || said(raw.look)) || covers}`, how, kind: raw.kind === 'still' ? 'still' : 'new',
			...(how === 'command' ? { command } : {}), ...(how === 'file' ? { file, contains: said(raw.contains) } : {}), ...(replaces ? { replaces: caseOfRef(step.id, replaces) } : {})
		});
	}
	return cases.length || o.mayBeEmpty && !dropped.length ? cases.slice(0, MOST_CASES) : `no case can be used${dropped.length ? ` (${[...new Set(dropped)].join('; ')})` : ''}.`;
}

/** The line of Expected a case means: its number, the same words, else the one it shares the most words with, else the first. */
function nearestLine(covers: string, what: string, expected: readonly string[]): string {
	const n = Number(/^(?:line\s*)?(\d+)\.?$/i.exec(covers)?.[1]);
	const same = expected.find(e => plain(e) === plain(covers));
	if (same || n >= 1 && n <= expected.length) {
		return same ?? expected[n - 1];
	}
	const own = wordsOf(`${covers} ${what}`);
	const score = expected.map(e => {
		const line = wordsOf(e);
		return [...line].filter(w => own.has(w)).length / (line.size || 1);
	});
	return expected[Math.max(0, score.indexOf(Math.max(...score)))];
}

// ----- the short names of the test cases -----

/** "C2" for a case of this step, "S1/C2" for one of an earlier step. */
export function caseRef(step: Pick<IJobStep, 'id'>, id: string): string {
	return id.startsWith(`${step.id}/`) ? id.slice(step.id.length + 1) : id.slice(taskOfId(id).length + 1);
}

/** The whole id again, whatever part of it a model wrote. */
export function caseOfRef(step: string, ref: string): string {
	const [, s, c] = /(?:(S\d+)\s*\/\s*)?(C\d+)/i.exec(ref) ?? [undefined, undefined, ref];
	return s ? `${taskOfId(step)}/${s.toUpperCase()}/${c.toUpperCase()}` : `${step}/${c.toUpperCase()}`;
}

// ----- the check of what has to be read -----

export interface ICheckReply {
	/** By the whole id of the case. */
	readonly results: readonly ICaseOutcome[];
	/** A sentence of the text that says something was done which was not. */
	readonly falseClaim: string;
	readonly wrongLanguage: boolean;
}

/** The text of a file. */
export interface INamedText { readonly path: string; readonly text: string }

export interface ICheckMaterial {
	/** The text to check; undefined: the work itself is looked at. */
	readonly text?: string;
	/** Beside the work: what its worker says at the end. */
	readonly report?: string;
	readonly facts: JobFacts;
	/** What the step changed. */
	readonly diff?: string;
	/** The files the task changed, where nobody can say what was changed in them (no restore points). */
	readonly files?: readonly INamedText[];
	readonly known: readonly IJobSource[];
	readonly language?: string;
	/** AI-35: the pictures the points are about. */
	readonly pictures?: ICheckPictures;
	/** AI-36: files of results the tests wrote just now. They went back, but the read tools of this call show them. */
	readonly left?: readonly { readonly name: string; readonly commands: readonly string[] }[];
}

/** AI-35: what whoever checks is told about pictures. */
export interface ICheckPictures {
	/** Their names, in the order they go with the message. */
	readonly shown: readonly string[];
	/** How many pictures of the user stand before them. */
	readonly before: number;
	/** The ones that could not be shown, each with why. */
	readonly missing: readonly { readonly name: string; readonly why: string }[];
	/** The ones the work made before it changed this code. */
	readonly older: readonly { readonly name: string; readonly code: readonly string[] }[];
	/** Pictures of the work that are not shown, because there are more. */
	readonly more: readonly string[];
	/** The model takes no pictures. */
	readonly blind: boolean;
	/** The tool that shows one, when this call has it. */
	readonly tool?: string;
}

export function picturesPart(p: ICheckPictures | undefined): string {
	if (!p || !(p.shown.length || p.missing.length || p.more.length)) {
		return '';
	}
	const names = [...p.shown, ...p.more].join(', ');
	return section('THE PICTURES', [
		p.blind && names ? `The model of this run takes no pictures: nobody here sees ${names}. A point about what a picture shows is "unclear", whatever a tool or the worker says of it.` : '',
		!p.blind && p.shown.length ? [
			`These go with this message${p.before ? `, after the ${p.before} of the user` : ''}: ${p.shown.map((n, i) => `${i + 1}. ${n}`).join(', ')}`,
			`You see them yourself: judge what one shows from the picture, not from what anybody says of it. The "evidence" is then its name and what you see there that decides, like "shot.png: the button Save is grey".${p.tool ? ` Something small: look at that part of it with ${p.tool} and "area".` : ''}`
		].join('\n') : '',
		...(p.blind ? [] : p.older.map(o => `${o.name} was made before the last change of the work (${someNames(o.code, 3)}). It shows the work as it was then: a point that this change can have touched is "unclear".`)),
		!p.blind && p.more.length ? `More pictures of the work: ${p.more.join(', ')}${p.tool ? `. Look at one with ${p.tool} when a point is about it.` : ' (not shown)'}` : '',
		...p.missing.map(m => `${m.name} could not be shown: ${m.why}`)
	].filter(x => x).join('\n'));
}

const leftByTests = (files: ICheckMaterial['left']) => section('WRITTEN BY THE TESTS THAT RAN JUST NOW', files?.length
	? `${files.slice(0, 20).map(f => `${f.name} (written by: ${oneLine(f.commands.join('; '), 160)})`).join('\n')}${files.length > 20 ? `\nand ${files.length - 20} more in the same folders` : ''}\nThis is what the program showed when it was tried out. The files are gone again, so no list of a folder has them, but the read tools open them by these paths. They are not a part of the work.` : '');

const filesNow = (files: readonly INamedText[] | undefined) => (files ?? []).map(f => section(`FILE ${f.path} (as it is now)`, f.text));

const MEANWHILE = 'No tool of this work wrote these files. They changed while a command ran that does not name them: that command may have written them, or another one, the user or another program that worked at the same time. Nobody can tell. So whatever the rules say of these files, that they changed is no fault of this work, and nobody asks for them to be put back. What the request wants in such a file counts as done when it is there.';

/** AI-43: the files nobody knows the author of (JobFacts.unsure). `diff`: what is different in them. */
function changedMeanwhile(files: readonly IUnsure[], diff = ''): string {
	const lines = [...groupByMap([...files], f => oneLine(f.command, 200))].map(([command, all]) => `- while this ran: ${command}\n  ${someNames(all.map(f => `${f.path}${f.isNew ? ' (new)' : ''}`), 12)}`);
	return section('CHANGED MEANWHILE, NOBODY KNOWS BY WHOM', files.length ? [MEANWHILE, ...lines, cutMiddle(diff, LIMITS.meanwhile)].filter(x => x).join('\n') : '');
}

/** `task` undefined: a text about the whole job. */
export function checkRequest(job: IJob, t: IJobTask | undefined, step: IJobStep | undefined, cases: readonly IJobCase[], o: ICheckMaterial): string {
	const points = cases.map(c => `${step ? caseRef(step, c.id) : c.id}: ${c.what}${plain(c.what) === plain(c.covers) ? '' : `\n  It has to show: ${c.covers}`}`).join('\n');
	const known = partOfRequest(o.known).map(k => `--- ${k.name} ---\n${k.text.trim()}`).join('\n\n');
	return ask([
		theRequest(job), ...readingsOf(job, true), theRules(job), section('WHAT IS KNOWN', cutMiddle(known, LIMITS.documents)), theTerms(termsOf(o.known)),
		section('THE POINTS (fixed before the work began)', points || '(none: only look for a false claim and at the language)'),
		section('WHAT THE RUN REALLY DID', o.facts.did(t?.id, LIMITS.did) || 'Nothing: no tool was called and nothing was changed.'),
		section('WHAT ITS TOOLS GAVE (the newest first)', o.facts.gave(t?.id, LIMITS.gave)),
		section('WHAT IS CHANGED', cutMiddle(o.diff ?? '', LIMITS.diff)), changedMeanwhile(o.facts.unsure(t?.id)), ...filesNow(o.files), picturesPart(o.pictures), leftByTests(o.left),
		o.text !== undefined && o.language ? section('ANSWER LANGUAGE', `${o.language} (the user's language)`) : '',
		section('THE ANSWER', cutMiddle(o.text ?? '', LIMITS.answer)),
		section('WHAT THE WORKER ANSWERS (for a point that asks something of the answer; of the work itself it proves nothing)', cutMiddle(o.report ?? '', LIMITS.answer))
	], `Check every point now (JSON only).${write('"why"', o.language)}`);
}

const RESULTS: readonly CaseResult[] = ['pass', 'fail', 'unclear'];

export function readCheck(json: Record<string, unknown>, step: Pick<IJobStep, 'id'> | undefined): ICheckReply {
	const results = new Map<string, ICaseOutcome>();
	const list = saidObjects(json.results, 'id');
	for (const r of list) {
		const got = RESULTS.find(x => x === said(r.got).toLowerCase());
		const id = step ? caseOfRef(step.id, said(r.id)) : said(r.id);
		if (got && !results.has(id)) {
			results.set(id, { id, got, ...(said(r.why) ? { why: said(r.why) } : {}), ...(said(r.evidence) ? { evidence: said(r.evidence) } : {}) });
		}
	}
	// (a bracket that is missing puts these two into the last entry of the list)
	const top = [json, ...list].find(x => x.false_claim !== undefined || x.wrong_language !== undefined) ?? {};
	return { results: [...results.values()], falseClaim: said(top.false_claim), wrongLanguage: top.wrong_language === true || said(top.wrong_language) === 'true' };
}

// ----- the decision -----

const DECISION_MEANS: Readonly<Record<Decision, string>> = {
	continue: 'go on working in the same way', retry: 'the way is right, something must be corrected', revise: 'a test case is wrong, or the step asks for the wrong thing',
	replan: 'this way does not work, take another one', block: 'it cannot go on now: the user must decide or do something, or something outside is missing', abort: 'it cannot be done at all, and the evidence proves it'
};
/** `continue` at a report, and at a look in between at which the work does not go on any more. */
const TAKEN_AS_IT_IS = 'the step is taken now as it is, and the user reads what was not checked';
/** AI-36: the same two when the tests passed, and only the request can say whether a file is a fault. */
const UP_TO_YOU: Partial<Record<Decision, string>> = {
	continue: 'by the request what is open is no fault. The step is taken',
	retry: `${DECISION_MEANS.retry}: a file the request asks for is not there or not right, or a test failed`
};
/** AI-64: only what somebody read speaks against the step. */
const WHAT_WAS_ASKED: Partial<Record<Decision, string>> = {
	continue: 'what the request asks for is there, and what is open is something else. The step is taken, and the user reads what is open',
	retry: `${DECISION_MEANS.retry}: something the request asks for is wrong or missing in the result`
};
const GOT: Readonly<Record<CaseResult, string>> = { pass: 'PASS', fail: 'FAIL', unclear: 'UNCLEAR', not_run: 'NOT RUN' };

export interface IJudgeMaterial {
	readonly allowed: readonly Decision[];
	readonly facts: JobFacts;
	/** What the step changed so far, over all its attempts. */
	readonly diff: string;
	/** AI-43: the same of the files nobody knows the author of. */
	readonly meanwhile?: string;
	/** The tickets and documents the request names. */
	readonly known?: readonly IJobSource[];
	readonly language?: string;
}

export function judgeRequest(job: IJob, t: IJobTask, step: IJobStep, a: IJobAttempt, o: IJudgeMaterial): string {
	const plan = planSteps(t);
	const files = [...new Map(step.attempts.flatMap(x => x.files).map(f => [f.path, f])).values()];
	const unsure = o.facts.unsure(t.id).filter(u => files.some(f => f.path === u.path));
	return ask([
		theRequest(job), ...readingsOf(job, true), section('THE RULES', bullets(job.constraints)), ...documentParts(partOfRequest(o.known ?? []), 'PART OF THE REQUEST: '), theTerms(termsOf(o.known ?? [])),
		section('THE TASK AND THE STEP', [
			`Task ${t.id}: ${t.title}`, `Why: ${t.why}`, `Done when:\n${bullets(t.doneWhen)}`, onlyAnAnswer(job, t), ...t.needs.map(n => needLine(job, n)),
			`Step ${plan.indexOf(step) + 1} of ${plan.length}: ${step.title}`, `Why: ${step.why}`, `Expected:\n${bullets(step.expected)}`, callsOf(step), step.files.length ? `Files: ${step.files.join(', ')}` : '',
			laterSteps(t, step, 'leave it to them')
		].filter(x => x).join('\n')),
		section('WHAT THE WORKER SAYS (a claim, no proof)', claimOf(a.report)),
		section('WHAT REALLY CHANGED', [...files.filter(f => !unsure.some(u => u.path === f.path)).map(f => `${f.path} (${f.change})`), cutMiddle(o.diff, LIMITS.judgeDiff)].filter(x => x).join('\n') || 'Nothing.'),
		changedMeanwhile(unsure, o.meanwhile),
		section('WHAT THE RUN DID (the last calls)', o.facts.last(t.id, LIMITS.lastCalls).join('\n')),
		section('THE BUILT PROGRAM IS NOT THE WORK AS IT IS NOW', oldBuild(o.facts, t.id)),
		section('THE TEST REPORT', testReport(step, a) || 'No test case was run.'),
		section('EARLIER ATTEMPTS', attemptLines(t, step, a) || 'None, this is the first attempt.'),
		section('WHERE WE ARE', whereWeAre(job, t, step, a, { oldBuild: !!o.facts.oldBuild(t.id), allowed: o.allowed })),
		section('DECISIONS YOU MAY TAKE', bullets(o.allowed.map(d => `${d}: ${(isUpToTheJudge(t, step, a) ? UP_TO_YOU[d] : !isLook(a) && o.allowed.includes('continue') && a.check.some(r => r.got === 'fail') ? WHAT_WAS_ASKED[d] : undefined) ?? (d === 'continue' && isTaken(t, step, a) ? TAKEN_AS_IT_IS : DECISION_MEANS[d])}`)))
	], `Decide now (JSON only).${write('"why", "next" and "question"', o.language)}`);
}

/** AI-50: the Judge reads the whole request, and asked a task that was to find a reason for the repair, its tests and a commit. */
function onlyAnAnswer(job: IJob, t: IJobTask): string {
	const others = t.output === 'answer' ? othersWork(job, t) : [];
	return others.length ? `This task only asks for an answer: nothing has to be changed or committed for it. The rest is done by others, ask for none of it here:\n${bullets(others)}` : '';
}

/** Whether "continue" takes the step now, or the work only goes on. */
const isTaken = (t: IJobTask, step: IJobStep, a: IJobAttempt) => !isLook(a) || takesAsItIs(t, step, a);
/** AI-36: nothing else is open than files of which only the request can say whether they are a fault. */
function isUpToTheJudge(t: IJobTask, step: IJobStep, a: IJobAttempt): boolean {
	const open = a.check.filter(r => r.got !== 'pass');
	return isTaken(t, step, a) && open.length > 0 && open.every(isUpToTheRequest);
}

/** AI-28, AI-34: the tests tried a program that is older than the work, or part old, part new. (Seen in a real run: the Judge had a change thrown away that never ran.) */
function oldBuild(facts: JobFacts, task: string): string {
	const old = facts.oldBuild(task);
	if (!old) {
		return '';
	}
	const build = oneLine(old.command, 200);
	return old.half
		? `The last build was in a test (${build}) and did not surely run to its end${old.files.length ? `, and ${someNames(old.files, 6)} changed since the last one that did` : ''}. What a test says that uses the built program may be wrong. Then the program is built first.`
		: `${someNames(old.files, 6)} changed after the last build (${build}). A test that uses the built program tried the old one: that it fails, or fails as before, says nothing about this change. Then the program is built first, and nothing of the change is taken back.`;
}

function needLine(job: IJob, n: IJobNeed): string {
	const on = taskOf(job, n.on);
	const text = allOf(on?.artifacts.find(x => x.name === n.what)) ?? on?.resultInFull ?? on?.result ?? '';
	return on ? `It uses the result of ${on.id} "${n.what || on.title}" (${on.state}): ${[notAllDone(planSteps(on)), oneLine(text, 400)].filter(x => x).join('\n')}` : '';
}

function claimOf(r: IJobReport | undefined): string {
	if (!r) {
		return '(no report)';
	}
	if (r.by === 'stall' && r.text === SILENT) {
		return '(no report: the worker stopped without an answer, also after it was asked to go on)';
	}
	if (r.by === 'stall') {
		return `(no report: the work was stopped because the last calls only repeated what was already there)\n${r.text}`;
	}
	if (r.by === 'checkpoint') {
		return `(no report yet. It is looked at now, because ${r.text})`;
	}
	return [
		r.by === 'blocked' ? `It says that it cannot go on (${r.kind ?? 'environment'}).` : '', cutMiddle(allOf(r)!, LIMITS.claim),
		r.selfTest.length ? `Its own tests:\n${bullets(r.selfTest)}` : '', r.problems.length ? `Problems it names:\n${bullets(r.problems)}` : ''
	].filter(x => x).join('\n');
}

/** AI-37: at a look at which nothing had changed no test ran again: what they gave the last time still counts. */
function testReport(step: IJobStep, a: IJobAttempt): string {
	const last = isLook(a) && !a.check.length ? lookBefore(step, a) : undefined;
	return last ? `(No file was changed since attempt ${last.n}, so the tests did not run again. This is what they gave then.)\n${reportLines(step, last)}` : reportLines(step, a);
}

/** Every case with what it gave before the work and now; for a failed one the end of its output. */
function reportLines(step: IJobStep, a: IJobAttempt): string {
	const off = a.report?.by === 'blocked';
	const earlier = a.check.filter(r => !step.cases.some(c => c.id === r.id) && (r.got === 'fail' || r.worked || isUpToTheRequest(r))).map(whole);
	const lines = countedCases(step).map(c => {
		const had = outcomeOf(a, c.id);
		const r = had && whole(had);
		return [
			`${caseRef(step, c.id)} (${c.kind}): ${c.what}`, r?.got === 'fail' && c.command?.includes('\n') ? `  test:\n${indented(cutMiddle(testOf(c), LIMITS.failedTest))}` : `  test: ${oneLine(testOf(c), r?.got === 'fail' ? LIMITS.failedTest : LIMITS.test)}`,
			off || !r ? '' : `  ${c.before ? `before the work: ${GOT[c.before.got]}, now: ` : 'now: '}${GOT[r.got]}${r.why ? ` (${r.why})` : ''}`,
			!off && r?.got === 'fail' && r.evidence ? `  the end of its output:\n${indented(r.evidence.slice(-LIMITS.output))}` : ''
		].filter(x => x).join('\n');
	});
	return [
		off && lines.length ? '(The program did not run the test cases, because the worker says that it cannot go on.)' : '', ...lines,
		...earlier.map(r => `${caseRef(step, r.id)} (a test of an earlier step, ${r.got === 'fail' || r.worked ? 'it passed then' : 'which was taken with this open'})\n  now: ${GOT[r.got]}${r.why ? ` (${r.why})` : ''}${r.evidence ? `\n  the end of its output:\n${indented(r.evidence.slice(-LIMITS.output))}` : ''}`)
	].filter(x => x).join('\n');
}

const indented = (text: string) => text.split('\n').map(l => `    ${l}`).join('\n');

/** What was tried on this task before: the ways that were given up, and the attempts on this step. */
function attemptLines(t: IJobTask, step: IJobStep, now: IJobAttempt): string {
	const plan = currentPlan(t);
	const lines: string[] = [];
	for (const p of t.plans) {
		const next = t.plans.find(q => q.v === p.v + 1);
		const steps = planSteps(t, p);
		lines.push(`Plan ${p.v}: ${steps.map(s => s.title).join('; ')}${next?.why ? `. Given up: ${next.why}` : ''}`);
		for (const s of p === plan ? [step] : steps) {
			for (const a of s.attempts.filter(x => x !== now && x.judgment)) {
				const failed = a.check.filter(r => r.got === 'fail').map(whole);
				const what = (id: string) => p === plan ? caseRef(s, id) : s.cases.find(c => c.id === id)?.what ?? caseRef(s, id);
				const passed = a.check.filter(r => r.got === 'pass').map(r => r.id);
				lines.push(`- Attempt ${a.n}: ${p === plan ? `passed ${passed.map(what).join(', ') || 'nothing'}` : `${passed.length} of ${a.check.length} test cases passed`}${failed.length ? `; failed ${failed.map(r => `${what(r.id)} (${oneLine(r.evidence || r.why || '', 200)})`).join('; ')}` : ''}. Decision: ${a.judgment!.decision}${a.judgment!.next ? `: ${a.judgment!.next}` : ''}`);
			}
		}
	}
	return lines.length > 1 ? lines.join('\n') : '';
}

/** What the other tasks that are worked on now changed since this attempt began: half of a change can break a test here. */
function othersNow(job: IJob, t: IJobTask, since: string): string {
	const others = leafTasks(job).filter(x => x !== t && x.state === 'running').map(x => {
		const changed = new Set(x.steps.flatMap(s => s.attempts).filter(o => !o.endedAt || o.endedAt > since).flatMap(o => o.actions.flatMap(c => c.changed ?? [])));
		return changed.size ? `${x.id} "${x.title}" (changes ${[...changed].slice(0, 6).join(', ')})` : '';
	}).filter(x => x);
	return others.length ? `Other tasks are being worked on at the same time and are not finished: ${others.join('; ')}.` : '';
}

/** AI-37: at a look in between nothing is new: everything passes once more, or tests give no result again and again. Only decisions that are open are named. */
function nothingNew(t: IJobTask, step: IJobStep, a: IJobAttempt, { allowed, oldBuild }: { readonly oldBuild: boolean; readonly allowed: readonly Decision[] }): string {
	const again = noResultAgain(step, a);
	const can = (d: Decision) => allowed.includes(d);
	if (!isLook(a)) {
		return '';
	}
	if (allPassedTwice(step, a) && takesAsItIs(t, step, a)) {
		return oldBuild ? `Everything passes, and at the look before it did too, but the program that was tested is older than the work.${can('retry') ? ' Does a test use the built program: retry, "next" says that it is built first.' : ''} Does nothing that is built use the files that changed, and is the work finished: continue; the step is taken now.` : `Everything passes, and at the look before it did too. The worker was told to finish the step and to report it, and it goes on all the same. The work is finished: continue; the step is taken now.${can('retry') ? ' Something that was asked for is missing: retry, "next" names it.' : ''}`;
	}
	// (measured with gpu-llm, 100 replies each: without "no reason to block" it stopped finished work in 8 of 40 cases to ask the user for a printer or a phone)
	const untestable = 'The work is finished and only its test cannot run here, for a device, an account or a program is missing for it: no reason to block, but';
	return again.length ? [
		`No result again: ${again.map(r => `${caseRef(step, r.id)}, ${r.times} times in a row${r.why ? ` (${oneLine(r.why, 160)})` : ''}${r.left ? ', so it was not run at this look' : ''}`).join('; ')}. The same way gives no result once more, so find out why.`,
		can('retry') || can('replan') ? `The work hangs, or something the test needs is missing in it: ${can('retry') ? 'retry' : 'replan'}, "next" names the place.` : '',
		can('revise') ? 'The test cannot give a result as it is written, or takes too long: revise, with the test in "wrong_cases" and in "next" how to see the same in another way.' : '',
		can('continue') && takesAsItIs(t, step, a) ? `${untestable} continue; the step is taken now as it is, and the user reads what was not checked.`
			: can('retry') ? `${untestable} retry, and "next" says what is still missing and that the step is reported then; it is taken, and the user reads what was not checked.` : ''
	].filter(x => x).join(' ') : '';
}

function whereWeAre(job: IJob, t: IJobTask, step: IJobStep, a: IJobAttempt, o: { readonly oldBuild: boolean; readonly allowed: readonly Decision[] }): string {
	const passed = a.check.filter(r => r.got === 'pass').length;
	const c = gainOf(step, a);
	const names = (ids: readonly string[]) => ids.map(id => caseRef(step, id)).join(', ');
	const ran = a.report?.by !== 'blocked' && a.check.length > 0;
	const own = a.files.filter(f => !f.unsure);
	return [
		`Attempt ${a.n}, plan ${currentPlan(t)?.v ?? 1}.${a.check.length ? ` ${passed} of ${a.check.length} test cases pass${c.best !== undefined ? `, ${c.best} in the best attempt before` : ''}.` : ''}`,
		ran ? `Newly passed: ${names(c.passed) || 'none'}.` : '',
		ran && c.broken.length ? `Worked before and fails now: ${names(c.broken)}.` : '',
		ran && c.same.length ? `Exactly the same failure as in the attempt before: ${names(c.same)}.` : '',
		ran ? nothingNew(t, step, a, o) : '',
		...(ran ? atOdds(step, a) : []).slice(0, 2).map(p => `${caseRef(step, p.passed)} and ${caseRef(step, p.failed)} were never passed together: attempt ${p.at} passed ${caseRef(step, p.passed)} and failed ${caseRef(step, p.failed)}, and when that was corrected ${caseRef(step, p.passed)} failed. Perhaps they contradict each other, and no work can pass both. Work out from the words of the request, one step after the other, which of them is right. If one is wrong: revise. Do not send the worker back to what was there before.`),
		ran && sameAgain(step, a) && !o.oldBuild ? 'It was sent back for this before, and every failing test fails exactly as then: what was taken for the cause is not the cause. Say what it is now, with what shows it: the test is wrong (revise), the work is wrong at another place than was thought or this way cannot work (replan). When nothing you see shows it, take replan, and "next" begins with what has to be measured or read to find it.' : '',
		ran ? own.length ? `Changed in this attempt: ${someNames(own.map(f => f.path), 8)}.` : a.files.length ? 'In this attempt only files changed that nobody knows the author of.' : 'Nothing was changed in this attempt.' : '',
		a.files.length ? a.before ? 'The files of this attempt can be put back to what they were before it.' : 'The files cannot be put back.' : '',
		othersNow(job, t, a.at),
		`Tokens used for this task: ${(t.use.input + t.use.output).toLocaleString('en-US')}.`
	].filter(x => x).join('\n');
}

const PROGRESS: readonly ProgressClass[] = ['progress', 'partial', 'none', 'stagnation', 'regression', 'blocked'];

/** The reply as it was meant; whether it may be used is decided by judgeProblems(). */
export function readJudgeReply(json: Record<string, unknown>, step: Pick<IJobStep, 'id'>): IJudgeReply {
	const word = (v: unknown) => said(v).toLowerCase().split(/\s/)[0].replace(/^["'.,:]+|["'.,:]+$/g, '');
	// "executor: what shows it", or the same as an object
	const causes = saidObjects(json.causes, 'cause').map(c => {
		const [, name, why] = /^\s*(\w+)\s*:\s*([\s\S]*)$/.exec(said(c.cause)) ?? [undefined, said(c.cause), ''];
		return { cause: FAILURE_CAUSES.find(x => x === word(name)), why: said(c.why) || why.trim() };
	});
	return {
		causes: causes.filter((c): c is IJudgeReply['causes'][number] => !!c.cause),
		progress: PROGRESS.find(p => p === word(json.progress)),
		// (not one of them: judgeProblems() says so)
		decision: DECISIONS.find(d => d === word(json.decision)) ?? said(json.decision) as Decision,
		why: oneLine(said(json.why)), evidence: saidList(json.evidence), next: said(json.next),
		wrongCases: saidObjects(json.wrong_cases, 'id').filter(w => said(w.id)).map(w => ({ id: caseOfRef(step.id, said(w.id)), why: said(w.why), quote: said(w.quote) })),
		expected: saidList(json.expected),
		keep: json.keep !== false && said(json.keep).toLowerCase() !== 'false', question: said(json.question)
	};
}

// ----- a condition -----

export function conditionRequest(need: IJobNeed, on: IJobTask, language?: string): string {
	return ask([section('THE CONDITION', need.when ?? ''), section(`THE RESULT OF ${on.id} "${on.title}"`, cutMiddle(on.resultInFull ?? on.result ?? '', LIMITS.result))], `Does the condition hold? (JSON only)${write('"why"', language)}`);
}

/** `holds` undefined: the result does not say it. */
export function readCondition(json: Record<string, unknown>): { readonly holds?: boolean; readonly why: string } | string {
	const word = typeof json.holds === 'boolean' ? String(json.holds) : said(json.holds).toLowerCase();
	if (!word) {
		return 'it has no "holds": true, false or "unclear".';
	}
	const holds = word === 'true' || word === 'yes' ? true : word === 'false' || word === 'no' ? false : undefined;
	return { ...(holds === undefined ? {} : { holds }), why: said(json.why) };
}

// ----- the numbered points of a document -----

export function pointsRequest(job: IJob, document: string, points: readonly string[], language?: string): string {
	return ask([theRequest(job), ...readingsOf(job, true), theRules(job), section(`THE NUMBERED POINTS OF ${document}`, points.map((p, i) => `[${i + 1}] ${p}`).join('\n'))], `Which of these points were asked for? (JSON only)${write('"why"', language)}`);
}

/** The indexes of the points that were asked for. */
export function readPoints(json: Record<string, unknown>, count: number): readonly number[] | string {
	if (json.points === undefined) {
		return 'it has no "points".';
	}
	if (said(json.points).toLowerCase() === 'all') {
		return Array.from({ length: count }, (_, i) => i);
	}
	return [...new Set(listed(json.points).map(p => Number(said(p).replace(/^\[|\]$/g, '')) - 1))].filter(i => i >= 0 && i < count).sort((a, b) => a - b);
}

/** What the Verifier says of one point (`at`: its index). */
export interface IPointReply {
	readonly at: number;
	readonly state: 'right' | 'wrong' | 'unsure';
	readonly why: string;
	readonly example?: string;
	readonly command?: string;
}

/** A point named wrong whose command did not show it. `came`: what came out. */
export interface IClaim extends IPointReply { readonly came?: string }

/** `m.missing`: files of the work that did not fit in here. What several calls share stands first. */
function pointCheckParts(job: IJob, document: string, points: readonly string[], m: IMaterial): string[] {
	return [
		theRequest(job), ...readingsOf(job, true), theRules(job), ...documentParts(m.documents, 'DOCUMENT '), theTerms(m.terms),
		...m.files.map(f => section(`FILE ${f.path} (as it is now)`, f.text)),
		section('MORE FILES OF THE WORK (read them when a point needs them)', m.missing.join('\n')),
		section('WHERE COMMANDS RUN', `${m.folder ?? 'The project folder'}, with ${m.shell}.${m.programs ? ` There are: ${m.programs}` : ''}`),
		section(`YOUR POINTS, of ${document}`, points.join('\n'))
	];
}

export function pointsCheckRequest(job: IJob, document: string, points: readonly string[], m: IMaterial, language?: string): string {
	return ask(pointCheckParts(job, document, points, m), `Check them now (JSON only).${write('"why" and "example"', language)}`);
}

export function pointsAgainRequest(job: IJob, document: string, points: readonly string[], m: IMaterial, claims: readonly IClaim[], language?: string): string {
	const open = claims.map(c => [
		`[${c.at + 1}] You said it is wrong: ${c.why}${c.example ? `\nYour example: ${c.example}` : ''}`,
		c.command ? `Your command: ${c.command}\nIt did not show it. ${c.came || 'It printed nothing.'}` : 'You gave no command that shows it.'
	].join('\n')).join('\n');
	return ask([...pointCheckParts(job, document, points, m), section('NOT SHOWN YET', open)],
		`Look at these ${claims.length > 1 ? 'points' : 'one point'} once more, only at ${claims.length > 1 ? 'them' : 'it'}. Is it really wrong: give a command that shows it (exit code 1 now). Else say "right". (JSON only)${write('"why" and "example"', language)}`);
}

/** The reply about these points (their indexes). */
export function readPointCheck(json: Record<string, unknown>, which: readonly number[]): readonly IPointReply[] | string {
	const all = saidObjects(json.points ?? json.rules, 'n').flatMap((o): IPointReply[] => {
		const at = Number(said(o.n).replace(/^\[|\]$/g, '')) - 1;
		const state = said(o.state).toLowerCase();
		const example = said(o.example);
		const command = said(o.command);
		return !which.includes(at) ? [] : [{
			at, state: state === 'wrong' || state === 'right' ? state : 'unsure', why: said(o.why),
			...(state === 'wrong' && example ? { example } : {}), ...(state === 'wrong' && command ? { command } : {})
		}];
	});
	const left = which.filter(i => !all.some(p => p.at === i));
	return left.length ? `"points" says nothing about ${left.map(i => `[${i + 1}]`).join(', ')}.` : all;
}

// ----- the whole job against the request -----

export interface IAcceptReply {
	/** `missing`: what of it is not there or wrong; `quote`: the words that ask for it (the caller looks whether they are there); `untested`: what nobody tried by running it. */
	readonly requirements: readonly { readonly id: string; readonly state: RequirementState; readonly missing: string; readonly quote: string; readonly untested: string; /** Missing is only that the user is told it. */ readonly told?: boolean }[];
	/** Asked for, and not there: each with the words of the request or a document (the caller looks whether they are there). */
	readonly leftOut: readonly { readonly what: string; readonly quote: string }[];
	/** Works in another way now, or is gone, though nobody asked for it; `was`: the old line (the caller looks whether it stood there). */
	readonly changed: readonly { readonly what: string; readonly was: string }[];
}

export interface IAcceptMaterial {
	/** The changes of the whole job. */
	readonly diff: string;
	/** Without a diff: the files that were changed, as they are now. */
	readonly files?: readonly INamedText[];
	/** AI-43: the files nobody knows the author of (they are not in `diff`), and what is different in them. */
	readonly unsure?: readonly IUnsure[];
	readonly meanwhile?: string;
	/** AI-36: files of the work that say something else than what a test wrote just now, one line each. */
	readonly differ?: readonly string[];
	readonly known: readonly IJobSource[];
	/** The tests of the project that name a changed file, and how they ran. */
	readonly tests: readonly { readonly file: string; readonly ran: string }[];
}

const RAN: Readonly<Record<CaseResult, string>> = { pass: 'passed', fail: 'failed', unclear: 'not checked', not_run: 'not checked' };
const under = (text: string) => text.replace(/\n/g, '\n   ');

/** The tasks with what they say and how each of their tests ended. */
function tasksText(job: IJob): string {
	return leafTasks(job).map(t => {
		const tested = planSteps(t).flatMap(s => countedCases(s).map(c => ({ c, r: outcomeOf(s.attempts[s.attempts.length - 1], c.id) }))).filter(x => x.r && x.c.how !== 'auto');
		return [
			`${t.id} (for ${t.serves.join(', ') || 'nothing named'}): ${t.title} - ${t.state}${t.state !== 'completed' && t.stateWhy ? `: ${t.stateWhy}` : ''}`,
			answeredAgain(job, t) ? `   (answered again by ${answeredAgain(job, t)!.id}: only that counts)` : t.result ? `   result: ${under(cutMiddle(t.resultInFull ?? t.result, LIMITS.taskSays))}` : '',
			...tested.map(({ c, r }) => `   ${RAN[r!.got]}: ${under(cutMiddle(c.what, LIMITS.taskTest))}`),
			t.state === 'completed' && !tested.length && t.output === 'change' ? '   (nothing was tested)' : ''
		].filter(x => x).join('\n');
	}).join('\n');
}

/** AI-36. (Seen in a play of a whole job: the numbers "as they were before the change" were written over with those after it, because a rule called the file out of date.) */
const DIFFER = 'A test started the program once more, and it wrote these files with something else in them, or made one that was not there. They were put back, so they are as the work left them. That is right when a file has to keep what was so at an earlier time, when the test gave the program something else to work on, or when every run writes something else or adds to it. It is a fault when the request wants the file to show what the finished work gives: then it is out of date, its requirement is not met, and "missing" names the file.';

export function acceptRequest(job: IJob, o: IAcceptMaterial): string {
	const told = onlyTold(job).map(r => r.id);
	return ask([
		theRequest(job), ...readingsOf(job, true), section('THE RULES', cutMiddle(bullets(job.constraints), LIMITS.rules)),
		...partOfRequest(o.known).map(k => section(`DOCUMENT ${k.name}`, cutMiddle(k.text, LIMITS.document))), theTerms(termsOf(o.known)),
		section('THE REQUIREMENTS', job.requirements.map(r => [`${r.id}: ${r.title}`, ...r.doneWhen.map(d => `   done when: ${d}`)].join('\n')).join('\n')),
		section('THE FINAL ANSWER', told.length ? `Nobody wrote it yet: it is made after your check, from the results of the tasks. So "the answer does not say it in one place" is no fault. When all that is missing of ${listed(told)} is something the user has to be told (a fact that no result gives, or that a result gives wrongly), "missing" begins with ANSWER: and names that fact. When something in the files is missing or wrong, it does not begin so.` : ''),
		section('THE TASKS, WHAT THEY GAVE AND HOW THEY WERE TESTED', tasksText(job)),
		section('EXISTING TESTS THAT NAME A CHANGED FILE', bullets(o.tests.map(t => `${t.file}: ${t.ran}`))),
		section('FILES OF THE WORK THAT A TEST WROTE ANOTHER WAY JUST NOW', o.differ?.length ? `${DIFFER}\n${bullets(o.differ)}` : ''),
		section('THE CHANGES', o.diff || (o.files?.length ? 'What stood in these files before the work is not known. They are shown as they are now.' : '(no file was changed)')), changedMeanwhile(o.unsure ?? [], o.meanwhile), ...filesNow(o.files)
	], 'Check it now (JSON only).');
}

/** What the reply puts before a missing point that only the final answer has to give. */
const TOLD = /^ANSWER\b\s*[:\uff1a]?\s*/;

/** `mayLack`: a requirement without a verdict, or a fault without the words that ask for it, is no reason to ask again (it was asked for already). */
export function readAccept(json: Record<string, unknown>, job: IJob, mayLack = false): IAcceptReply | string {
	if (!Array.isArray(json.requirements)) {
		return 'it has no "requirements" list.';
	}
	const states: readonly RequirementState[] = ['met', 'partly', 'not_met'];
	const requirements = saidObjects(json.requirements, 'id').map(r => ({ id: said(r.id).toUpperCase(), state: states.find(s => s === said(r.state).toLowerCase().replace(/[\s-]+/g, '_')), missing: said(r.missing).replace(TOLD, ''), quote: said(r.quote), untested: said(r.untested), ...(TOLD.test(said(r.missing)) ? { told: true } : {}) }))
		.filter((r): r is IAcceptReply['requirements'][number] => !!r.state && job.requirements.some(x => x.id === r.id));
	const lacks = job.requirements.filter(r => r.state !== 'dropped' && !requirements.some(x => x.id === r.id)).map(r => r.id);
	if (lacks.length && !mayLack) {
		return `"requirements" needs one entry with "state": "met", "partly" or "not_met" for each of ${lacks.join(', ')}.`;
	}
	// (AI-64: only one round of work comes after this, and nobody can do what was not named)
	const blank = requirements.filter(r => r.state !== 'met' && !r.missing).map(r => r.id);
	const wrong = blank.length ? [`${blank.join(', ')} ${blank.length > 1 ? 'need' : 'needs'} "missing": what of it is not there or is wrong now. When nothing is, the state is "met".`] : [];
	const unsaid = requirements.filter(r => r.state !== 'met' && r.missing && !r.quote).map(r => r.id);
	if (unsaid.length) {
		wrong.push(`${unsaid.join(', ')} ${unsaid.length > 1 ? 'need' : 'needs'} "quote": the words of the request, the rules or a document that ask for what is missing, copied exactly.`);
	}
	if (wrong.length && !mayLack) {
		return wrong.join(' ');
	}
	return { requirements, leftOut: saidObjects(json.left_out, 'what').map(l => ({ what: said(l.what), quote: said(l.quote) })).filter(l => l.what && l.quote), changed: saidObjects(json.changed, 'what').map(c => ({ what: said(c.what), was: said(c.was) })).filter(c => c.what && c.was) };
}

// ----- the answer -----

/** How much of each text is shown: the short ones whole, the long ones share the rest. */
function shares(sizes: readonly number[], max: number): number[] {
	const out: number[] = [];
	let left = max;
	sizes.map((size, i) => ({ size, i })).sort((a, b) => a.size - b.size).forEach(({ size, i }, k) => {
		out[i] = Math.min(size, Math.floor(left / (sizes.length - k)));
		left -= out[i];
	});
	return out;
}

const STANDS: Readonly<Record<RequirementState, string>> = { met: 'done', partly: 'partly', not_met: 'not done', open: 'not done', dropped: 'not needed' };

/** Continue: the Writer reads no files. */
const NOT_SAVED = `"${PROTECTED_NOT_RECORDED}" stands for something from a protected location: it was not saved, and you cannot read it. Do not guess it: say that it is missing where the answer needs it.`;

/** `owed`: what the user only wants to be told and no result says in full yet: the answer itself has to. */
export function writerRequest(job: IJob, o: { readonly rules?: string; readonly language?: string; readonly answerTool?: string; readonly owed?: readonly IJobRequirement[] }): string {
	const tasks = leafTasks(job).filter(t => !isNotNeeded(t) && !answeredAgain(job, t));
	const owed = o.owed ?? [];
	const others = { ...job, requirements: job.requirements.filter(r => !owed.some(x => x.id === r.id)) };
	const room = shares(tasks.map(t => (t.resultInFull ?? t.result ?? '').length), LIMITS.results);
	const done = tasks.map((t, i) => {
		const tested = planSteps(t).flatMap(s => countedCases(s).filter(c => c.how !== 'auto' && outcomeOf(s.attempts[s.attempts.length - 1], c.id)?.got === 'pass')).map(c => c.what);
		return [
			`--- ${t.title} (${t.state === 'completed' ? 'done' : 'not done'})`, t.state !== 'completed' && t.stateWhy ? `why: ${t.stateWhy}` : '',
			t.output === 'answer' && t.serves.some(id => owed.some(r => r.id === id)) ? '(This was said before the last work was done: correct what does not fit any more, and add what is missing.)' : '',
			t.result ? cutMiddle(t.resultInFull ?? t.result, room[i]) : '', t.files.some(f => !f.unsure) ? `files: ${t.files.filter(f => !f.unsure).map(f => f.path).join(', ')}` : '', tested.length ? `tested: ${tested.join('; ')}` : ''
		].filter(x => x).join('\n');
	}).join('\n\n');
	const assumed = job.questions.filter(q => q.assume && q.answer === undefined).map(q => `${q.question} ${q.assume}`);
	const back = tasks.filter(t => t.state !== 'completed').flatMap(t => t.steps.flatMap(s => s.attempts)).filter(a => a.judgment?.keep === false).flatMap(a => a.files.map(f => f.path));
	return ask([
		theRequest(job), section('THE RULES', cutMiddle(o.rules ?? '', LIMITS.rules)),
		section('WHAT WAS ASKED FOR, AND HOW IT STANDS', bullets([...others.requirements.map(r => `${r.title}: ${STANDS[r.state]}${[r.missing, r.state === 'met' ? r.why : ''].filter(x => x).map(x => ` (${x})`).join('')}`), ...unaskedNow(job)])),
		section('WHAT WAS DONE', done), done.includes(PROTECTED_NOT_RECORDED) ? NOT_SAVED : '',
		section('YOUR ANSWER ITSELF HAS TO SAY THIS', bullets(owed.map(r => `${r.doneWhen.join('; ') || r.title}${r.missing ? ` (the check of the results found: ${r.missing})` : ''}`))),
		section('NOT DONE', bullets(openPoints(others))), section('COULD NOT BE TESTED', bullets(uncheckedPoints(job))),
		section('ASSUMED, BECAUSE NOBODY SAID IT', bullets(assumed)), section('PUT BACK AS IT WAS', bullets([...new Set(back)])),
		section('QUESTIONS TO THE USER', bullets(openQuestions(job, true).map(q => q.question))),
		o.language ? section('ANSWER LANGUAGE', o.language) : ''
	], `Write the answer now${o.answerTool ? `: give it with ${o.answerTool}` : ''}.`);
}
