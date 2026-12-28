/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { distinct } from '../../../../../base/common/arrays.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { Sequencer } from '../../../../../base/common/async.js';
import { groupByMap } from '../../../../../base/common/collections.js';
import { isEqualOrParent } from '../../../../../base/common/extpath.js';
import { getOrSet } from '../../../../../base/common/map.js';
import { basename, isAbsolute, join, relative } from '../../../../../base/common/path.js';
import { isLinux, isWindows } from '../../../../../base/common/platform.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { IAgentImage, IAgentToolOutcome } from '../../common/agentLoop.js';
import { LOOK_AT_IMAGE_TOOL } from '../../common/codingTools.js';
import { classifyCommand } from '../../common/commandKind.js';
import { isSameFile } from '../../common/fileProgress.js';
import { isPictureName, isThatPicture, picturesNamedIn } from '../../common/pictures.js';
import { unsureClaimSentence } from '../../common/completionCheck.js';
import { documentsNamedIn, isNamedFile } from '../../common/deliveryCheck.js';
import { answerNotIn, AnswerLanguage } from '../../common/answerLanguage.js';
import { buildsProgram } from '../../common/orchestration/builtProgram.js';
import { answerWrongMessage, claimState, fileCaseResult, looksBroken, unreadableCommand } from '../../common/orchestration/checkText.js';
import { brokenLine, caseNamed, correctedLines, IJudgeReply, isLook, newExpected, notAgain, notNow, SKIPPED } from '../../common/orchestration/jobControl.js';
import { nextCaseId } from '../../common/orchestration/jobGraph.js';
import { countedCases, currentAttempt, currentPlan, FINISHED_STEPS, ICaseOutcome, IJobAttempt, IJobCase, IJobStep, IJobTask, leafTasks, outcomeOf, planSteps, stepOf, stepOfId, taskOf, taskOfId, TryingAs } from '../../common/orchestration/jobModel.js';
import { casesAgainRequest, casesRequest, checkRequest, correctionRequest, ICaseDraft, ICheckPictures, ICheckReply, IMaterial, INamedText, IWrongCase, partOfRequest, quotable, readCases, readCasesAgain, readCheck, repairRequest, sharedLines, termsOf } from '../../common/orchestration/jobPrompts.js';
import { CASES_AGAIN_PROMPT, CASES_PROMPT, CHECK_PROMPT } from '../../common/orchestration/rolePrompts.js';
import { DID_NOT_PASS, isLeftToTheEnd, isNoFault, JUDGE_NAMED, leftToTheEnd, stillCounts } from '../../common/orchestration/jobText.js';
import { formatClockTime } from '../../../workflowsManager/common/ticketRunHistory.js';
import { keyOfStart } from '../../common/orchestration/sharedStart.js';
import { isAskedFor, isNamedFor, maybeResult, upToTheRequest, withoutQuestion } from '../../common/orchestration/testResults.js';
import { inOneLine } from '../../common/orchestration/textParts.js';
import { commandIn } from './checkCommand.js';
import { IJobHost, IJobWorkerHost } from './jobHost.js';
import { ILeftFile, ILoneResult, ITestResults, runTestAlone } from './loneTest.js';
import { startingOnce } from './oneStart.js';
import { TestFiles } from './testFiles.js';
import { ISight, TestMemory } from './testMemory.js';
import type { IRoleReply } from './roleCalls.js';
import type { IJobEngine } from './taskWorker.js';

/*
 * AI-07: the Verifier. It writes the test cases of a step BEFORE the step changes anything, tries them (a new one must
 * fail now, one about what works already must pass), runs them after the work, and looks at what no command can show.
 * The program runs the commands and compares; the model only writes the cases and reads what has to be read. It is never
 * told what the Executor thinks or claims; the check of a text sees that text.
 */

/** One test may take this long. */
const CASE_TIMEOUT_SEC = 120;
/** AI-43: a test that ended before and was stopped at the last check (the computer was busy, or tests of other tasks ran too): so long it may take when it runs once more, and so many do. */
const AGAIN_TIMEOUT_SEC = 300, AGAIN_MAX = 3;
/** AI-64: a test that takes so long runs again only where it has to; one that took LONG_MS gets the time at once, else it would be stopped first. */
const SLOW_MS = 20_000, LONG_MS = 60_000;
/** The end of its output that is kept as evidence. */
const EVIDENCE_CHARS = 1_500;
/** AI-34: said with the result of a test that may have tried a mix. */
const HALF_BUILT = (command: string) => `The build in another test did not surely run to its end before (${command.slice(0, 200)}): when this one uses the built program, that may be part old, part new`;
/** Lines of Node's own code in a stack: they say nothing about the work, and take the place of other tests that failed. */
const NODE_FRAMES = /^[ \t]+at .*\bnode:(?:internal|async_hooks|test)\b.*\r?\n?/gm;
/** What the Verifier gets of one file, and of all files together. */
const FILE_CHARS = 12_000;
const FILES_CHARS = 48_000;
/** The same of the finished work. */
const FINISHED_FILE_CHARS = 24_000;
const FINISHED_CHARS = 90_000;
/** The end of a text that did not fit (readAll). */
const CUT = /\n\.\.\. \(\d+ more characters\)$/;
/** The number of the second look beside the calls that write test cases (up to three share the lines of a step). */
const LOOK_BESIDE = 4;
/** The number of the check of the text beside the look at the work. */
const TEXT_BESIDE = 6;
/** AI-35: so many pictures go with one check, `named` of those its points name; the Verifier looks at more with its tool. */
const PICTURES_OF_A_CHECK = { named: 6, all: 4 };
/** Turns the Verifier has to look things up. */
const LOOK_TURNS = 8;
/** A file no test can fail on. */
const DOCUMENT = /\.(?:md|markdown|txt|rst|adoc|csv|svg|png|jpe?g|gif)$/i;
// allow-any-unicode-next-line
const SCREENSHOT = /screen ?shots?\b|截图|截屏/i;
/** What the auto case of a text stands for. */
const AUTO_WHAT = 'The text names nothing that does not exist and claims nothing that was not done';

type Got = IJobAttempt['check'][number];
/** `broken`: what came out says that the test itself does not work. */
type Run = {
	readonly r: Got;
	/** It looks as if the test did not work, not the work. */
	readonly broken: boolean;
	/** The shell could not even read its command. */
	readonly unreadable?: boolean;
	/** It was stopped because it took too long. */
	readonly stopped?: true;
	/** When it began (it may have waited for the test of another task). */
	readonly began: number;
	/** AI-36: what it wrote in files of results. */
	readonly left?: readonly ILeftFile[];
	/** AI-36: the command found no fault, and it does not count only because of files the work may have to bring. `missing`: the request names one that is not there. */
	readonly lacks?: { readonly missing: boolean };
};

type OneCase = Pick<IJobCase, 'id' | 'how' | 'command' | 'file' | 'contains'> & Partial<Pick<IJobCase, 'covers'>>;
/** AI-51: what tests gave when their program ran for one before them, by their command. `again`: it had been started for them before. */
type SharedRuns = Map<string, { readonly run: Run; readonly again: boolean }>;
/** `next`: the tests that come after this one. */
interface IBeside { readonly shared: SharedRuns; readonly next: readonly IJobCase[] }
const builds = (c: IJobCase) => Number(!!c.command && buildsProgram(c.command));
/** What builds the program comes first: the others have to try the new one. */
const buildsFirst = (cases: readonly IJobCase[]) => [...cases].sort((a, b) => builds(b) - builds(a));
/** How the command of a test ended. `remember`: for TestMemory. */
interface IRan { readonly c: OneCase; readonly r: ILoneResult; readonly remember?: (run: Run) => void }

/** A test that failed, and how. */
export interface IFailed { readonly c: IJobCase; readonly r: Got }

/** A look at the last text for the user. */
export interface ITextCheck {
	/** What is wrong with it. */
	readonly wrong?: string;
	/** Why nobody can say whether something is: the check was not made, or gave nothing that can be used. */
	readonly unfinished?: string;
}

/** `text`: what the Executor gave. */
interface ICheckOf { readonly text?: string; readonly answers: boolean; diff(): Promise<string> }
type Drafts = readonly IRoleReply<readonly ICaseDraft[]>[];
/** A second look at the test cases of a step, while the work is done. `found`: it has ended. */
interface ILook { readonly stop: CancellationTokenSource; readonly ended: Promise<void>; readonly material: IMaterial; readonly cases: number; found?: readonly IWrongCase[] }

export class Verification {
	/** The steps whose cases are written or being written. */
	private readonly prepared = new Map<string, Promise<void>>();
	/** Test commands of the project that could not run (too slow, a program is missing): not tried again. */
	private readonly cannotRun = new Set<string>();
	/** ILoneTest.toldBeside. */
	private readonly toldBeside = new Set<string>();
	/** AI-43: the commands that were stopped also with more time: they do not get it again. */
	private readonly tooSlow = new Set<string>();
	/** AI-45: the slow tests that need not run again while nothing they can see changes. */
	private readonly memory: TestMemory<Run>;
	/** AI-36: what each command wrote another way than the work left it (ILacks.differ). */
	private readonly differ = new Map<string, readonly string[]>();
	/** AI-36: ITestResults.written, for each command. */
	private readonly written = new Map<string, ITestResults['written']>();
	/** AI-51: the starts (keyOfStart) that gave nothing to share. */
	private readonly inVain = new Set<string>();
	/** AI-51: of the files in the temporary folder that keep what a program printed (one test of a job runs at a time). */
	private readonly startName = `anyagent-start-${generateUuid().slice(0, 8)}`;
	/** Tests of two tasks at the same moment would take each other's files for their own (and a port, a database). One that only reads need not wait. */
	private readonly oneByOne = new Sequencer();
	/** The tasks of the tests in it, the one that runs first. */
	private readonly inRow: string[] = [];
	/** What was written for steps that have not begun yet, and per task the calls that write it. */
	private readonly drafted = new Map<string, Promise<Drafts>>();
	private readonly aheads = new Map<string, { readonly stop: CancellationTokenSource; readonly ended: Promise<void>; readonly plan: number; over?: boolean }>();
	/** The second looks of the steps that were not tested yet. */
	private readonly looks = new Map<string, ILook>();

	/** AI-64: how each command of a test ended the last time in this run. */
	private readonly last = new Map<string, { readonly run: Run; readonly ms: number; readonly at: number }>();

	constructor(private readonly e: IJobEngine) {
		this.memory = new TestMemory(e.host, e.facts);
	}

	/**
	 * Fixes the test cases of a step: called before its first call that changes something (`changes`: what it changes) and
	 * again when it reports (undefined; a step that changed nothing gets them only now). The first call does it, the
	 * others wait for it. Never fails: a step without test cases is checked by reading.
	 */
	prepare(task: IJobTask, step: IJobStep, changes: 'files' | 'other' | undefined, worker: IJobWorkerHost, token: CancellationToken): Promise<void> {
		let p = this.prepared.get(step.id);
		if (!p) {
			p = (step.cases.length ? this.goOn(task, step, worker, token) : this.write(task, step, changes, worker, token)).catch(err => this.byReading(task, step, errorText(err)));
			this.prepared.set(step.id, p);
		}
		return p;
	}

	/**
	 * A step begins: when it says which files it changes, its cases are written while the Executor still reads, so that its
	 * first change does not have to wait. A step that only makes new files waits until the Executor has read something (for
	 * a plan of its own it has): that shows the Verifier where they belong.
	 */
	async early(task: IJobTask, step: IJobStep, worker: IJobWorkerHost, token: CancellationToken): Promise<void> {
		if (task.output === 'change' && step.files.length && step.files.every(f => /\.\w+$/.test(f))) {
			const now = await Promise.all(step.files.map(f => this.readNow(f, token)));
			if ((now.some(text => text !== undefined) || worker.readLast().length) && !token.isCancellationRequested) {
				await this.prepare(task, step, 'files', worker, token);
			}
		}
	}

	/**
	 * A step begins: the tests of the steps after it are written meanwhile, one step after the other, so that those need not
	 * wait for them. They are added and tried when their step begins. (What only makes new files waits: where they belong is
	 * not known yet.)
	 */
	ahead(task: IJobTask, step: IJobStep, worker: IJobWorkerHost, token: CancellationToken): void {
		const plan = planSteps(task);
		const later = plan.slice(plan.indexOf(step) + 1).filter(s => !s.cases.length);
		const now = this.aheads.get(task.id);
		if (now && now.plan !== step.v) {
			now.stop.cancel();
		} else if (now && !now.over) {
			// (it goes on by itself; perhaps it writes the tests of this very step just now)
			return;
		}
		if (task.output !== 'change' || later.every(s => this.drafted.has(s.id))) {
			return;
		}
		const stop = new CancellationTokenSource(token);
		const each = async () => {
			for (const s of later) {
				if (this.drafted.has(s.id) || this.prepared.has(s.id) || !(await Promise.all(s.files.map(f => this.readNow(f, stop.token)))).some(text => text !== undefined)) {
					continue;
				}
				if (stop.token.isCancellationRequested) {
					break;
				}
				const drafts = this.draft(task, s, worker, stop.token).then(r => r.replies);
				this.drafted.set(s.id, drafts);
				await drafts;
			}
		};
		const ended = each().catch(() => { /* its step asks for them itself then */ }).finally(() => {
			mine.over = true;
			stop.dispose();
		});
		const mine: { stop: CancellationTokenSource; ended: Promise<void>; plan: number; over?: boolean } = { stop, ended, plan: step.v };
		this.aheads.set(task.id, mine);
	}

	/** Asks for the test cases of a step. */
	private async draft(task: IJobTask, step: IJobStep, worker: IJobWorkerHost, token: CancellationToken): Promise<{ readonly replies: Drafts; readonly material: IMaterial }> {
		const material = await this.material(task, step, worker, token);
		const shares = sharedLines(step.expected);
		const replies = await Promise.all(shares.map((lines, i) => this.e.roles.ask<readonly ICaseDraft[]>({
			role: 'verifier', what: 'write the test cases', task: task.id, on: step.id, system: CASES_PROMPT, ...(i ? { beside: i + 1 } : {}),
			// (measured on a document with 35 rules: each call thought about all of it, for minutes, and its tests were not better)
			...(shares.length > 1 ? { effort: 'low' as const } : {}),
			user: casesRequest(this.e.store.job, task, step, material, this.e.host.language, lines),
			read: json => {
				const drafts = readCases(json, step, { commands: !!this.e.host.runCheck });
				const own = typeof drafts === 'string' ? drafts : drafts.filter(d => lines.includes(d.covers));
				return own.length ? own : `no case is for one of these lines: ${lines.join('; ')}`;
			}
		}, token)));
		return { replies, material };
	}

	/** A repair: what showed the fault (a test that fails now, or the command that proved it) is its test, as far as this step is for its line. */
	private failedBefore(task: IJobTask, step: IJobStep): ICaseDraft[] {
		if (task.proofs) {
			return task.doneWhen.flatMap((line, i): ICaseDraft[] => task.proofs![i] && step.expected.includes(line) ? [{ covers: line, what: line, how: 'command', kind: 'new', command: task.proofs![i] }] : []);
		}
		const all = task.broke?.length ? this.e.store.job.tasks.flatMap(t => t.steps.flatMap(s => s.cases)) : [];
		return all.filter(c => task.broke!.includes(c.id) && step.expected.includes(c.covers || c.what) && (c.how === 'command' || c.how === 'file')).map(c => ({
			covers: c.covers || c.what, what: c.what, how: c.how as 'command' | 'file', kind: 'new', ...(c.command ? { command: c.command } : {}), ...(c.file ? { file: c.file } : {}), ...(c.contains ? { contains: c.contains } : {})
		}));
	}

	private async write(task: IJobTask, step: IJobStep, changes: 'files' | 'other' | undefined, worker: IJobWorkerHost, token: CancellationToken): Promise<void> {
		if (task.output === 'answer') {
			// what it delivers is its text, whatever it ran to find it out (a test would look for that text in a file)
			this.addLines(step, step.expected, 'answer', 'criteria');
			return;
		}
		if (changes === 'other') {
			// tickets, workflows, templates: read again afterwards; there is nothing a command could prove
			this.addLines(step, step.expected, 'look', 'criteria');
			return;
		}
		const known = this.failedBefore(task, step);
		const early = await this.drafted.get(step.id)?.catch(() => undefined);
		this.drafted.delete(step.id);
		// (nobody has to write a test when the ones that failed are for every line)
		const there = known.length && step.expected.every(l => known.some(d => d.covers === l)) ? [] : early?.some(r => r.value) ? early : undefined;
		const { replies, material } = there ? { replies: there, material: await this.material(task, step, worker, token) } : await this.draft(task, step, worker, token);
		if (token.isCancellationRequested) {
			// nothing was fixed: the next worker of this step asks again
			this.prepared.delete(step.id);
			return;
		}
		if (!known.length && replies.every(r => !r.value)) {
			this.byReading(task, step, replies[0].error ?? '');
			return;
		}
		// (every call thinks of the existing tests)
		await this.begin(task, step, [...known, ...replies.flatMap(r => r.value ?? [])], material, token);
	}

	/** The tests of a step are there: they are added, tried on the work as it is, and looked at once more. */
	private async begin(task: IJobTask, step: IJobStep, drafts: readonly ICaseDraft[], material: IMaterial, token: CancellationToken): Promise<void> {
		const cases = this.addDrafts(step, drafts.filter((d, i) => !d.command || drafts.findIndex(x => x.command === d.command) === i), material);
		cases.push(...this.addProjectTests(step, drafts, material));
		await this.tryBefore(task, step, cases, material, token);
		this.coverAll(task, step);
		this.lookAgain(task, step, material, token);
	}

	/**
	 * The Verifier goes through the commands of its cases once more while the Executor works: with every value worked out by
	 * hand it finds most of those a right solution would fail. (Measured on 19 wrong ones: 10 to 14 found with little
	 * thinking in one to two minutes; with more thinking 12 to 16, but that took longer than the work itself.) It knows
	 * nothing of the work, so the test is still fixed before anybody knows what comes out.
	 */
	private lookAgain(task: IJobTask, step: IJobStep, material: IMaterial, token: CancellationToken, only?: ReadonlySet<string>): ILook | undefined {
		const cases = countedCases(step).filter(c => c.how === 'command' && c.by === 'verifier' && (!only || only.has(c.id)));
		if (!cases.length || token.isCancellationRequested) {
			return undefined;
		}
		// (a step that was given up was never tested: nobody waits for the look at its cases)
		[...this.looks].filter(([id]) => id !== step.id && taskOfId(id) === task.id).forEach(([id, l]) => { l.stop.cancel(); this.looks.delete(id); });
		const stop = new CancellationTokenSource(token);
		const look: ILook = {
			stop, material, cases: cases.length,
			ended: this.e.roles.ask<readonly IWrongCase[]>({
				role: 'verifier', what: 'look at the test cases once more', task: task.id, on: step.id, beside: only ? LOOK_BESIDE + 1 : LOOK_BESIDE, system: CASES_AGAIN_PROMPT, effort: 'low',
				user: casesAgainRequest(this.e.store.job, task, step, cases, material, this.e.host.language), read: json => readCasesAgain(json, step, cases)
			}, stop.token).then(r => {
				look.found = r.value ?? [];
				stop.dispose();
			})
		};
		this.looks.set(step.id, look);
		return look;
	}

	/** What the second look found wrong is out, and its corrected form is there instead. */
	private takeUp(step: IJobStep, look: ILook | undefined): IJobCase[] {
		const wrong = (look?.found ?? []).flatMap(w => countedCases(step).filter(c => c.id === w.id).map(c => ({ c, w })));
		wrong.forEach(({ c, w }) => this.e.store.add({ e: 'case_out', id: c.id, why: `A second look, without knowing what the work gives, found it wrong: ${w.why}` }));
		return this.addDrafts(step, wrong.map(({ c, w }) => ({ covers: c.covers, what: w.what, how: 'command', kind: c.kind, command: w.command, replaces: c.id })), look?.material ?? {}, true);
	}

	/** The work is over: no call goes on without anybody who waits for it. */
	async end(): Promise<void> {
		const open = [...this.looks.values(), ...this.aheads.values()].map(l => { l.stop.cancel(); return l.ended; });
		this.looks.clear();
		this.aheads.clear();
		// (a test that still runs may have changed files: they go back before anybody says that the work is over)
		await Promise.all([...open, ...this.prepared.values()]);
	}

	/** Continue: the cases are there. Those that were not tried before the work are tried now, while nothing is changed yet. */
	private async goOn(task: IJobTask, step: IJobStep, worker: IJobWorkerHost, token: CancellationToken): Promise<void> {
		const left = countedCases(step).filter(c => (c.how === 'command' || c.how === 'file') && !c.late && !c.before);
		const untouched = !step.attempts.some(a => a.before !== undefined || a.files.length);
		if (task.output !== 'change' || step.attempts.some(a => a.check.length)) {
			return;
		}
		const material = await this.material(task, step, worker, token);
		if (left.length && untouched) {
			await this.tryBefore(task, step, left, material, token);
		}
		this.lookAgain(task, step, material, token);
	}

	private byReading(task: IJobTask, step: IJobStep, why: string): void {
		this.e.store.add({ e: 'note', text: `No test cases could be written for ${step.id}, so its own lines are checked by reading. ${why}`.trim() });
		this.coverAll(task, step);
	}

	/**
	 * New cases must fail before the work, the others must pass. Only a test that does not work itself is written again: for
	 * the others the program knows what to do, and asking cost a quarter of the Verifier's time and changed nothing.
	 */
	private async tryBefore(task: IJobTask, step: IJobStep, cases: readonly IJobCase[], material: IMaterial, token: CancellationToken): Promise<void> {
		const { store, roles } = this.e;
		const runs = await this.tryEach(task, cases, material, token);
		const broken = cases.filter(c => {
			const x = runs.get(c.id);
			return c.by === 'verifier' && !!x && (x.r.got === 'not_run' || x.broken);
		});
		if (broken.length && !token.isCancellationRequested) {
			const reply = await roles.ask<readonly ICaseDraft[]>({
				role: 'verifier', what: 'correct test cases that do not work', task: task.id, on: step.id, system: CASES_PROMPT, effort: 'low',
				user: repairRequest(store.job, task, step, broken.map(c => ({ c, r: runs.get(c.id)!.r })), material, this.e.host.language),
				read: json => readCases(json, step, { commands: !!this.e.host.runCheck, mayBeEmpty: true })
			}, token);
			const better = (reply.value ?? []).filter(d => broken.some(c => c.id === d.replaces));
			// (one can become several)
			for (const id of new Set(better.map(d => d.replaces!))) {
				store.add({ e: 'case_out', id, why: `Written again, it did not work: ${runs.get(id)?.r.why ?? 'no reason was given'}` });
			}
			(await this.tryEach(task, this.addDrafts(step, better, material), material, token)).forEach((x, id) => runs.set(id, x));
		}
		for (const c of countedCases(step)) {
			const got = runs.get(c.id)?.r;
			if (got?.got === 'not_run') {
				if (c.by === 'program') {
					this.cannotRun.add(c.command!);
				}
				store.add({ e: 'case_out', id: c.id, why: `It cannot run: ${got.why ?? 'no reason was given'}` });
			} else if (got?.got === 'fail' && c.kind === 'still' && (!c.covers || material.commands.some(t => c.command?.includes(t)))) {
				store.add({ e: 'case_out', id: c.id, why: 'It failed before the work began, so it says nothing about the work' });
			}
			// a new case that passes already stays: from now on it shows that nothing gets broken (caseKind). One that
			// looks broken stays too, the Verifier saw it. One that "holds already" and does not is in truth a new one: it shows
			// what the step brings (only the tests of the project say nothing when they failed before)
		}
		// a line whose tests all pass already: they cannot show that it was done, so somebody reads it too
		const left = countedCases(step).filter(c => c.covers);
		const shows = (c: IJobCase) => c.kind === 'still' || (runs.get(c.id)?.r.got ?? c.before?.got) !== 'pass';
		this.addLines(step, step.expected.filter(l => left.some(c => c.covers === l) && !left.some(c => c.covers === l && shows(c))), 'look', 'program');
	}

	private async tryEach(task: IJobTask, all: readonly IJobCase[], m: IMaterial, token: CancellationToken): Promise<Map<string, Run>> {
		const cases = buildsFirst(all);
		const out = new Map<string, Run>();
		// (AI-36: before the work nobody can have brought a file, so how the command ended counts. One that the request names is what the step is to bring)
		const counted = (c: IJobCase, run: Run): Run => {
			const { why, ...r } = run.r;
			return !run.lacks ? run : { ...run, r: run.lacks.missing && c.kind === 'new' ? { ...r, got: 'fail', why } : { ...r, got: 'pass' } };
		};
		const shared: SharedRuns = new Map();
		for (const [i, c] of cases.entries()) {
			if (c.how !== 'command' && c.how !== 'file') {
				continue;
			}
			const now = counted(c, await this.knownRun(c, token, true) ?? await this.runQuietly(task, c, token, { shared, next: cases.slice(i + 1) }, r => c.kind === 'new' && counted(c, r).r.got === 'fail' && !r.broken, 'before'));
			if (token.isCancellationRequested) {
				break;
			}
			const run = now.r.got === 'fail' && this.workedAtFirst(task, c, m) ? { ...now, r: { ...now.r, got: 'pass' as const, why: 'It passed before the work on this task began. What was done since then broke it' } } : now;
			out.set(c.id, run);
			this.e.store.add({ e: 'case_before', id: c.id, got: run.r.got, ...(run.r.why ? { why: run.r.why } : {}) });
		}
		return out;
	}

	/**
	 * A test of the project that fails before this step, but passed before the task began: an earlier plan broke it and was
	 * given up with its changes still there. (Seen in a play of a whole job: the second plan took the test for one that never
	 * passed, and the job ended as done.) Not one that was found to be wrong or out of date since then.
	 */
	private workedAtFirst(task: IJobTask, c: IJobCase, m: IMaterial): boolean {
		const plain = (o: { readonly command?: string }) => o.command && plainTest(m, o.command);
		// (the Verifier may have written it down itself, in other words)
		if (c.by !== 'program' && !m.commands.some(command => plain({ command }) === plain(c))) {
			return false;
		}
		const same = task.steps.flatMap(s => s.cases).filter(o => o !== c && plain(o) === plain(c));
		return same.some(o => o.before?.got === 'pass') && !same.some(o => o.out);
	}

	/**
	 * A case that did not pass while another task was changing files: what it gives in a quiet moment counts. `isExpected`:
	 * not worth the wait for that moment (what the step will bring is not there before the work).
	 */
	private async runQuietly(task: IJobTask, c: IJobCase, token: CancellationToken, beside: IBeside, isExpected?: (run: Run) => boolean, as?: TryingAs): Promise<Run> {
		const { gate } = this.e;
		const run = await this.runBeside(c, token, beside, as, undefined, isExpected);
		if (run.r.got === 'pass' || isExpected?.(run) || !gate.disturbed(task.id, run.began)) {
			return run;
		}
		const others = gate.others(task.id);
		if (others.length) {
			this.tell(c.id, 'waits', { others });
		}
		return await gate.quiet(task.id, () => this.runCase(c, token, 'again'), token) ?? run;
	}

	/**
	 * AI-51: what the test gave when its program ran for one before it, else it runs now, together with the next ones that
	 * only look at something else of the same program. One that failed at a start that was for another one gets a later start:
	 * it may need the second one ("it is still there after a restart"). Those that failed share that.
	 */
	private async runBeside(c: IJobCase, token: CancellationToken, { shared, next }: IBeside, as?: TryingAs, timeoutSec?: number, isExpected?: (run: Run) => boolean): Promise<Run> {
		const settled = (command: string) => {
			const had = shared.get(command);
			return had && (had.run.r.got !== 'fail' || had.again || isExpected?.(had.run)) ? had.run : undefined;
		};
		const had = c.command && settled(c.command);
		if (had) {
			return had;
		}
		const key = isWindows || !c.command ? undefined : keyOfStart(c.command);
		const others = key === undefined || this.inVain.has(key) ? [] : distinct(next.filter(o => o.command && o.command !== c.command && !settled(o.command) && stepOfId(o.id) === stepOfId(c.id) && keyOfStart(o.command) === key), o => o.command);
		return await this.runCase(c, token, as, timeoutSec, { cases: others, shared, again: !!c.command && shared.has(c.command) });
	}

	/** AI-45: what this test gave the last time, when nothing it can see has changed since. `orFailed`: also that it failed (before the work that is no news; after it a test that failed runs again). */
	private async knownRun(c: IJobCase, token: CancellationToken, orFailed = false): Promise<Run | undefined> {
		const known = c.how === 'command' ? await this.memory.known(c.command!, token) : undefined;
		if (!known || (known.run.r.got !== 'pass' && !(orFailed && known.run.r.got === 'fail'))) {
			return undefined;
		}
		const { ms: _ms, inFull, ...r } = known.run.r;
		const why = (said: string | undefined) => [said, stillCounts(r.got === 'pass', known.at)].filter(x => x).join('. ');
		return { ...known.run, r: { ...r, id: c.id, why: why(r.why), ...(inFull ? { inFull: { ...inFull, why: why(inFull.why ?? r.why) } } : {}) } };
	}

	/** AI-64: why a report of a step does not run this test; undefined: it runs. A slow one runs until it passed; then once with all others, when the tasks are done. */
	private atTheEnd(c: IJobCase): string | undefined {
		const had = this.last.get(c.command!);
		return !had ? undefined : had.run.stopped ? leftToTheEnd('it was stopped because it took too long, and there it gets more time')
			: had.ms >= SLOW_MS && had.run.r.got === 'pass' ? leftToTheEnd(`it passed at ${formatClockTime(had.at)} and takes ${Math.round(had.ms / 1000)} seconds`) : undefined;
	}

	/** UI-234: which test runs now, or waits (`others`: for these tasks), for whoever looks at the job. `also`: the tests the same start is for. */
	private tell(id: string, as?: TryingAs | 'over', { others, also }: { readonly others?: readonly string[]; readonly also?: readonly string[] } = {}): void {
		const { store } = this.e;
		const step = stepOf(store.job, stepOfId(id));
		// (a command that is to show a fault is no test of a step)
		if (step) {
			store.add({ e: 'trying', on: step.id, n: currentAttempt(step)?.n ?? 0, ...(as === 'over' ? {} : { id, ...(as ? { as } : {}), ...(others?.length ? { for: others } : {}), ...(also?.length ? { also } : {}) }) });
		}
	}

	// ----- after the work -----

	/** Runs the cases on the work as it is now; every result is an event of the attempt. `text`: what the Executor gave. */
	async check(task: IJobTask, step: IJobStep, attempt: IJobAttempt, o: ICheckOf, worker: IJobWorkerHost, token: CancellationToken): Promise<void> {
		const { store, host } = this.e;
		store.add({ e: 'checking', on: step.id, n: attempt.n });
		const add = (r: Got) => store.add({ e: 'got', on: step.id, n: attempt.n, ...r });
		const plan = planSteps(task, currentPlan(task));
		const last = plan[plan.length - 1] === step;
		const look = this.looks.get(step.id);
		this.looks.delete(step.id);
		this.takeUp(step, look);
		let own = countedCases(step);
		// what an earlier step proved must still be true when the task ends
		const before = last ? plan.filter(s => s !== step).flatMap(countedCases) : [];
		const earlier = before.filter(c => c.how === 'command' || c.how === 'file');
		// (a test that was taken out after its step was done, and is read now: nobody looked yet)
		const owed = before.filter(c => c.how === 'look' && c.late && !task.steps.some(s => s.attempts.some(a => outcomeOf(a, c.id)?.got === 'pass')));
		/**
		 * It passed at an attempt of this task, or a test it was written instead of did. (The model names that one: only what was
		 * there before it counts, or two could name each other. And when it gave nothing in its own step, that step was taken with it.)
		 */
		const passedBefore = (c: IJobCase, home: IJobStep | undefined): boolean => {
			const cases = home?.cases ?? [];
			const [at, old] = [cases.indexOf(c), cases.findIndex(x => x.id === c.replaces)];
			return task.steps.some(s => s.attempts.some(a => outcomeOf(a, c.id)?.got === 'pass'))
				|| (old >= 0 && old < at && !home?.attempts.some(a => outcomeOf(a, c.id)) && passedBefore(cases[old], home));
		};
		const addTested = (r: Got) => {
			const c = r.got === 'pass' || r.got === 'fail' ? undefined : earlier.find(x => x.id === r.id);
			add(c && passedBefore(c, plan.find(s => s.cases.includes(c))) ? { ...r, worked: true } : r);
		};
		let failed = false;
		const told = (r: Got) => {
			addTested(r);
			failed ||= r.got === 'fail';
		};
		/** What did not pass while the second look still goes on: it may be the test. */
		const held: Got[] = [];
		let looked = false;
		const left = new TestFiles(() => host.folders?.() ?? []);
		/** (the tests of the project belong to every step: once is enough) */
		const ran = new Map<string, Run>();
		const shared: SharedRuns = new Map();
		const tryIt = async (c: IJobCase, next: readonly IJobCase[]) => {
			const run = c.command && ran.get(c.command) || await this.knownRun(c, token) || await this.runQuietly(task, c, token, { shared, next });
			ran.set(c.command ?? c.id, run);
			const { unreadable } = run;
			const r = { ...run.r, id: c.id };
			if (token.isCancellationRequested) {
				return;
			}
			if (unreadable && c.before?.got !== 'pass' && c.before?.got !== 'fail' && own.includes(c)) {
				// (nobody can make the work pass it, and nothing is learned from it)
				store.add({ e: 'case_out', id: c.id, why: r.why! });
			} else if (r.got !== 'pass' && look && !look.found && !looked && own.includes(c)) {
				held.push(r);
				this.tell(c.id, 'over');
			} else {
				left.add(c.command, run.left);
				// (what the shell could read before the work and cannot read now: this is what the work says. And a file an
				// earlier step brought is made anew at the end, not after each step that changes the code: filesThatDiffer)
				told(unreadable ? { ...r, got: 'fail' } : run.lacks && !run.lacks.missing && !own.includes(c) ? { ...r, why: withoutQuestion(r.why!), ...(r.inFull ? { inFull: { ...r.inFull, why: withoutQuestion(r.inFull.why ?? r.why!) } } : {}) } : r);
			}
		};
		const runs = (cases: readonly IJobCase[]) => buildsFirst(cases.filter(x => x.how === 'command' || x.how === 'file'));
		/** AI-37: what a look in between does not run again, and why. AI-36: nor a report what nothing depends on. */
		const out = new Map<IJobCase, string>();
		// (one task of one step has no end where all tests run)
		const hasEnd = !isLook(attempt) && (plan.length > 1 || leafTasks(store.job).length > 1);
		const leaveOut = (c: IJobCase) => !host.runCheck || c.how !== 'command' || builds(c) ? undefined : (hasEnd ? this.atTheEnd(c) : undefined) ?? (own.includes(c) ? undefined : notNow(task, attempt, c, failed)) ?? notAgain(step, attempt, c.id);
		const list = runs([...own, ...earlier]);
		for (const [i, c] of list.entries()) {
			const why = leaveOut(c);
			if (why) {
				out.set(c, why);
			} else {
				await tryIt(c, list.slice(i + 1).filter(o => !leaveOut(o)));
			}
		}
		if (held.length && look && !token.isCancellationRequested) {
			// (only these matter now: a look at them alone is often there before the look at all of them)
			const some = held.length < look.cases ? this.lookAgain(task, step, look.material, token, new Set(held.map(r => r.id))) : undefined;
			this.looks.delete(step.id);
			await Promise.race([look.ended, ...(some ? [some.ended] : [])]);
			looked = true;
			const corrected = this.takeUp(step, look.found ? look : some);
			[look, some].forEach(l => l?.stop.cancel());
			own = countedCases(step);
			// (what a wrong test wrote says nothing of the work)
			for (const r of held) {
				const c = own.find(x => x.id === r.id);
				if (c) {
					left.add(c.command, ran.get(c.command ?? c.id)?.left);
					told(r);
				}
			}
			for (const [i, c] of corrected.entries()) {
				await tryIt(c, corrected.slice(i + 1));
			}
		} else {
			look?.stop.cancel();
		}
		if (token.isCancellationRequested) {
			return;
		}
		// (after those that ran: a check that is stopped before has nothing but real results)
		out.forEach((why, c) => c.out ? undefined : (why === SKIPPED.test || isLeftToTheEnd({ id: c.id, got: 'not_run', why }) ? add : addTested)({ id: c.id, got: 'not_run', why }));
		this.coverAll(task, step, true);
		own = countedCases(step);
		const toRead = [...own.filter(c => c.how === 'look'), ...owed];
		if (failed) {
			toRead.forEach(c => add({ id: c.id, got: 'not_run', why: SKIPPED.look }));
		}
		const diff = failed || !toRead.length ? '' : await o.diff();
		const reading = failed || !toRead.length ? undefined : this.read(task, step, toRead, undefined, diff, token, last ? o.text : undefined, left);
		const addLooked = async () => (await reading)?.results.forEach(add);
		if (token.isCancellationRequested || o.text === undefined || (task.output !== 'answer' && !o.answers)) {
			await addLooked();
			return;
		}
		const answers = own.filter(c => c.how === 'answer');
		// (what the Judge found to be no fault stays none, however often a check says it again)
		const refuted = task.steps.flatMap(s => s.cases.filter(c => c.how === 'auto' && c.out).flatMap(c => s.attempts.map(a => outcomeOf(a, c.id)?.why)));
		const fault = (said: string | undefined) => said && !refuted.includes(said) ? said : undefined;
		const free = fault(await this.checkFree(o.text, worker, token));
		const auto = this.autoCase(step);
		if (free || failed) {
			// (the cheap check found something, or the work itself is not right yet: no model call for the text)
			await addLooked();
			add({ id: auto.id, got: free ? 'fail' : 'not_run', ...(free ? { why: free } : { why: SKIPPED.test }) });
			answers.forEach(c => add({ id: c.id, got: 'not_run', why: free ? SKIPPED.text : SKIPPED.test }));
			return;
		}
		// (the work and the text are read at the same time)
		const [reply] = await Promise.all([this.read(task, step, answers, o.text, await o.diff(), token), addLooked()]);
		if (token.isCancellationRequested) {
			return;
		}
		reply?.results.forEach(add);
		const wrong = fault(reply?.wrong);
		// (how many names were looked up, and which; when something is wrong, only that is told)
		const seen = worker.textChecked?.();
		add({ id: auto.id, ...(wrong ? { got: 'fail', why: wrong } : reply?.doubt ? { got: 'unclear', why: reply.doubt } : { got: 'pass', ...(seen ? { evidence: seen } : {}) }) });
	}

	/** The last text for the user (the Writer's, or the end of a job of several steps): what is wrong with it. */
	async checkAnswer(task: IJobTask | undefined, text: string, worker: IJobWorkerHost, token: CancellationToken): Promise<ITextCheck> {
		const free = await this.checkFree(text, worker, token);
		const { wrong = free, failed: unfinished } = free ? {} : await this.read(task, undefined, [], text, '', token) ?? {};
		return token.isCancellationRequested ? {} : { wrong, unfinished };
	}

	/** Which of these lines the last text for the user does not say. One the check says nothing about counts as not said; a check that was not made says nothing about any. */
	async notSaid(lines: readonly string[], text: string, token: CancellationToken): Promise<Pick<ITextCheck, 'unfinished'> & { readonly lacks: readonly string[] }> {
		const cases = lines.map((l, i): IJobCase => ({ id: `C${i + 1}`, covers: l, what: l, how: 'answer', kind: 'new', by: 'program', at: '' }));
		const reply = cases.length ? await this.read(undefined, undefined, cases, text, '', token) : undefined;
		return !reply || reply.failed !== undefined ? { lacks: [], unfinished: reply?.failed } : { lacks: lines.filter((_, i) => reply.results.find(r => r.id === cases[i].id)?.got !== 'pass') };
	}

	/** What the user is told when nobody could look at the answer to its end. */
	noteUnfinished({ unfinished }: ITextCheck): void {
		if (unfinished !== undefined) {
			this.e.store.add({ e: 'note', text: `The check of the answer was not finished: ${unfinished}` });
		}
	}

	/** The same as a message to whoever wrote it, once: a second correction rarely says anything better. */
	async sendBack(task: IJobTask | undefined, text: string, worker: IJobWorkerHost, token: CancellationToken): Promise<string | undefined> {
		const check = await this.checkAnswer(task, text, worker, token);
		const { wrong } = check;
		this.noteUnfinished(check);
		if (wrong) {
			this.e.store.add({ e: 'note', text: `The answer was written again. ${wrong}` });
		}
		return wrong && answerWrongMessage(wrong);
	}

	/**
	 * Runs cases of finished tasks once more (the acceptance): what fails, and what gave no result. `patient`: a test that was
	 * stopped although it is known to end runs once more after all others, with more time. (Seen in a real run: two tests that
	 * had failed at the check before were stopped after 120 seconds, and the run went on as if nothing was wrong.)
	 */
	async again(cases: readonly IJobCase[], token: CancellationToken, patient = false): Promise<{ readonly failed: readonly IFailed[]; readonly none: readonly IJobCase[]; readonly known: number }> {
		const failed: IFailed[] = [];
		const none: IJobCase[] = [];
		const slow = new Map<string, IJobCase[]>();
		const known = new Set<Run>();
		/** AI-64: these are known to need the time, so they are not stopped first. */
		const long = new Set<string>();
		const needsTime = ({ command }: IJobCase) => {
			const had = command === undefined || !patient || this.tooSlow.has(command) ? undefined : this.last.get(command);
			if (!had || !(had.run.stopped || had.ms >= LONG_MS) || (!long.has(command!) && long.size + slow.size >= AGAIN_MAX)) {
				return false;
			}
			long.add(command!);
			return true;
		};
		const runAll = async (list: readonly IJobCase[], isSecond = false) => {
			const ran = new Map<string, Run>();
			const shared: SharedRuns = new Map();
			for (const [i, c] of list.entries()) {
				const had = c.command && ran.get(c.command) || (isSecond ? undefined : await this.knownRun(c, token));
				const beside = { shared, next: list.slice(i + 1) };
				const isLong = !had && !isSecond && needsTime(c);
				const run = had || await (isSecond ? this.runBeside(c, token, beside, 'again', AGAIN_TIMEOUT_SEC) : this.runBeside(c, token, beside, undefined, isLong ? AGAIN_TIMEOUT_SEC : undefined));
				if (had && !ran.has(c.command!)) {
					known.add(had);
				}
				ran.set(c.command ?? c.id, run);
				const r: Got = { ...run.r, id: c.id };
				if (token.isCancellationRequested) {
					break;
				}
				if (patient && !isSecond && !isLong && run.stopped && c.command && !this.tooSlow.has(c.command) && (slow.has(c.command) || slow.size + long.size < AGAIN_MAX && list.some(o => o.command === c.command && this.endedBefore(o)))) {
					getOrSet(slow, c.command, []).push(c);
				} else {
					if ((isSecond || isLong) && run.stopped) {
						this.tooSlow.add(c.command!);
					}
					if (r.got === 'fail') {
						failed.push({ c, r });
					} else if (run.lacks?.missing && this.passedOnce(c)) {
						// (AI-36: the work had brought the file, and a later task took it away)
						const gone = (why = '') => `It passed before, and now a file is gone. ${withoutQuestion(why)}`;
						failed.push({ c, r: { ...r, got: 'fail', why: gone(r.why), ...(r.inFull ? { inFull: { ...r.inFull, why: gone(r.inFull.why ?? r.why) } } : {}) } });
					} else if (r.got !== 'pass') {
						none.push(c);
						// (a file of results that is another one now: the Verifier is told, and says whether it was to stay)
						if (!run.lacks && outcomeOf(currentAttempt(stepOf(this.e.store.job, stepOfId(c.id))!), c.id)?.got === 'pass') {
							this.opens(c, r);
						}
					}
					this.noteLate(c, r);
				}
				if (stepOf(this.e.store.job, stepOfId(c.id))?.trying) {
					this.tell(c.id, 'over');
				}
			}
		};
		await runAll(buildsFirst(cases));
		if (slow.size && !token.isCancellationRequested) {
			const one = slow.size === 1;
			this.e.store.add({ e: 'note', progress: true, text: `${one ? 'One test was' : `${slow.size} tests were`} stopped because ${one ? 'it' : 'they'} took too long, but ended by ${one ? 'itself' : 'themselves'} before: ${one ? 'it runs' : 'they run'} once more with more time, up to ${AGAIN_TIMEOUT_SEC} seconds${one ? '' : ' each'}.` });
			await runAll([...slow.values()].flat(), true);
		}
		return { failed, none, known: known.size };
	}

	/** AI-64: it passed before the work or at a step, or the test it takes the place of did: when it fails now, this work broke it. */
	workedOnce(c: IJobCase): boolean {
		const old = c.replaces === undefined ? undefined : stepOf(this.e.store.job, stepOfId(c.id))?.cases.find(x => x.id === c.replaces);
		return c.before?.got === 'pass' || this.passedOnce(c) || (!!old && this.workedOnce(old));
	}

	private passedOnce(c: IJobCase): boolean {
		return !!stepOf(this.e.store.job, stepOfId(c.id))?.attempts.some(a => { const r = outcomeOf(a, c.id); return r?.got === 'pass' || !!r?.worked; });
	}

	/** Whether the test, or the one it takes the place of, passed or failed at any time: it is known to end by itself. (One that failed before the work may have ended at once, for there was nothing yet.) */
	private endedBefore(c: IJobCase): boolean {
		const step = stepOf(this.e.store.job, stepOfId(c.id));
		const old = c.replaces === undefined ? undefined : step?.cases.find(x => x.id === c.replaces);
		return c.before?.got === 'pass' || !!step?.attempts.some(a => ['pass', 'fail'].includes(outcomeOf(a, c.id)?.got ?? '')) || (!!old && this.endedBefore(old));
	}

	/** AI-64: a test that passed at its step fails now, or gives no result any more, and nobody works on it: its step says so. False: that step is not finished. */
	opens(c: IJobCase, r: Got): boolean {
		const { store } = this.e;
		const home = stepOf(store.job, stepOfId(c.id));
		const last = home && currentAttempt(home);
		if (!last || !FINISHED_STEPS.includes(home.state)) {
			return false;
		}
		const had = outcomeOf(last, c.id);
		store.add({ e: 'got', on: home.id, n: last.n, ...r, ...(had?.got === 'pass' || had?.worked ? { worked: true } : {}) });
		store.add({ e: 'step_state', id: home.id, state: 'unproven', why: `Not checked: ${inOneLine([`${c.what}${r.got === 'fail' ? DID_NOT_PASS : r.why ? ` (${withoutQuestion(r.why)})` : ''}`, (home.stateWhy ?? '').replace(/^Not checked: /, '')].filter(x => x))}` });
		return true;
	}

	/** What was written after the last attempt of its step has no result yet, or one from before a repair. AI-64: a step had no result of it, or was taken although it failed: what it gives now counts. (That it gives none now does not take a failure back.) */
	private noteLate(c: IJobCase, r: Got): void {
		const { store } = this.e;
		const home = stepOf(store.job, stepOfId(c.id));
		for (const step of taskOf(store.job, taskOfId(c.id))?.steps ?? []) {
			const attempt = currentAttempt(step);
			const had = outcomeOf(attempt, c.id);
			if (attempt && (had?.got === 'fail' ? r.got === 'pass' : had?.got === 'not_run' ? r.got !== had.got || r.why !== had.why : (step === home && c.late && had?.got !== r.got))) {
				store.add({ e: 'got', on: step.id, n: attempt.n, ...r, ...(had?.worked && r.got !== 'pass' ? { worked: true } : {}) });
				// (nothing is open any more; that the words of its report were not read, because a test had failed, says nothing about the work)
				const isFine = (x: ICaseOutcome) => x.got === 'pass' || isNoFault(step, attempt, x.id) || step.cases.some(o => o.id === x.id && (o.out || (o.how === 'auto' && x.got === 'not_run')));
				if (step.state === 'unproven' && !step.stateWhy?.includes(JUDGE_NAMED) && countedCases(step).every(x => x.how === 'auto' || outcomeOf(attempt, x.id)) && attempt.check.every(isFine)) {
					store.add({ e: 'step_state', id: step.id, state: 'accepted' });
				}
			}
		}
	}

	/**
	 * Tests of finished tasks that fail now. A later task may have changed on purpose what they look at (the list is sorted
	 * now), then the test is out of date and not the work. So the Verifier looks at them once more with the whole request,
	 * without knowing what came out. What it finds wrong is out, and its corrected form takes its place; only what fails
	 * then is broken. (Seen in the real program: the repair of a list that was right was asked for, with a test that wanted
	 * the order of before.)
	 */
	async withoutOutdated(failed: readonly IFailed[], token: CancellationToken): Promise<IFailed[]> {
		const { store } = this.e;
		const { job } = store;
		const looked = await Promise.all([...groupByMap(failed.filter(f => f.c.how === 'command' && f.c.by === 'verifier'), f => stepOfId(f.c.id))].map(async ([id, list]) => {
			const step = stepOf(job, id);
			const task = taskOf(job, taskOfId(id));
			const ended = currentAttempt(step)?.endedAt ?? '';
			const since = step && task ? leafTasks(job).filter(t => t !== task && t.state === 'completed' && t.output === 'change' && t.files.length && t.steps.some(s => (currentAttempt(s)?.endedAt ?? '') > ended)) : [];
			if (!step || !task || !since.length) {
				return [];
			}
			const material = await this.material(task, step, { readLast: () => [] }, token);
			const cases = list.map(f => f.c);
			const reply = await this.e.roles.ask<readonly IWrongCase[]>({
				role: 'verifier', what: 'see whether earlier test cases still fit', task: task.id, on: step.id, system: CASES_AGAIN_PROMPT,
				user: casesAgainRequest(job, task, step, cases, material, this.e.host.language, since), read: json => readCasesAgain(json, step, cases)
			}, token);
			return (reply.value ?? []).map(w => ({ step, material, w, c: cases.find(c => c.id === w.id)! }));
		}));
		if (token.isCancellationRequested) {
			return [...failed];
		}
		const wrong = looked.flat();
		const corrected = wrong.flatMap(({ step, material, w, c }) => {
			store.add({ e: 'case_out', id: c.id, why: `It does not fit any more what was asked for: ${w.why}` });
			return this.addDrafts(step, [{ covers: c.covers, what: w.what, how: 'command', kind: c.kind, command: w.command, replaces: c.id }], material, true);
		});
		const now = await this.again(corrected, token, true);
		if (now.none.length && !token.isCancellationRequested) {
			const one = now.none.length === 1;
			store.add({ e: 'note', text: `${one ? 'A corrected test' : `${now.none.length} corrected tests`} gave no result, so ${one ? 'this is' : 'these are'} not checked: ${inOneLine(now.none.map(c => c.what))}` });
		}
		return [...failed.filter(f => !wrong.some(x => x.c === f.c)), ...now.failed];
	}

	/** A command that is to show a fault of the finished work: whether it does, and what came out. */
	async tryCommand(command: string, token: CancellationToken): Promise<{ readonly shows: boolean; readonly text: string }> {
		const { r, broken } = await this.runCase({ id: 'of a fault', how: 'command', command }, token);
		return { shows: r.got === 'fail' && !broken, text: [r.got === 'pass' ? 'It ended with exit code 0.' : r.why ?? '', r.evidence ? `It printed:\n${r.evidence}` : ''].filter(x => x).join(' ') };
	}

	// ----- the Judge found the test or the step wrong -----

	/**
	 * What the Judge found wrong before the work goes on: the lines of Expected it wrote anew (they and what was tested for
	 * the old ones get new cases), and single test cases. The Verifier sees why each is wrong and what came out.
	 */
	async correct(task: IJobTask, step: IJobStep, attempt: IJobAttempt, reply: Pick<IJudgeReply, 'wrongCases' | 'expected' | 'why'>, worker: IJobWorkerHost, token: CancellationToken): Promise<void> {
		const { store } = this.e;
		const lines = correctedLines(reply, step);
		if (lines.length) {
			store.add({ e: 'step', id: step.id, title: step.title, expected: newExpected(reply, task, step), revised: reply.why });
			countedCases(step).filter(c => c.covers && !step.expected.includes(c.covers)).forEach(c => store.add({ e: 'case_out', id: c.id, why: `The step asks for something else now: ${reply.why}`, ...(quoteFor(reply, c, task, step) ?? {}) }));
			const open = step.expected.filter(l => !countedCases(step).some(c => c.covers === l));
			if (open.length && task.output === 'change') {
				await this.writeAgain(task, step, m => casesRequest(store.job, task, { ...step, expected: open }, m, this.e.host.language), 'write the test cases of the corrected step', { id: step.id, expected: open }, worker, token);
			}
			this.coverAll(task, step, true);
		}
		const found = reply.wrongCases.map(w => ({ ...w, c: caseNamed(task, step, w.id) })).filter((x): x is typeof x & { c: IJobCase } => !!x.c && !x.c.out)
			.map(({ c, why, quote }) => ({ c, why, quote, r: outcomeOf(attempt, c.id) }));
		found.forEach(({ c, why, quote }) => store.add({ e: 'case_out', id: c.id, why, ...(quote ? { quote } : {}) }));
		// (a test of an earlier step runs again with the last one: it is corrected where it belongs)
		for (const of of new Set(found.map(x => stepOfId(x.c.id)))) {
			const owner = task.steps.find(s => s.id === of)!;
			// (one that was written again and is wrong again: from now on somebody reads whether its line is done; what the program itself looks at is not written anew)
			const again = found.filter(x => stepOfId(x.c.id) === of && !x.c.late && x.c.how !== 'auto');
			if (again.length) {
				await this.writeAgain(task, owner, m => correctionRequest(store.job, task, owner, again, m, this.e.host.language), 'correct a wrong test case', owner, worker, token);
			}
			this.coverAll(task, owner, true);
		}
	}

	/** The same while the Executor reads what it has to correct: the wrong tests are out at once, its next change waits for the new ones. */
	correctMeanwhile(task: IJobTask, step: IJobStep, attempt: IJobAttempt, reply: Pick<IJudgeReply, 'wrongCases' | 'why'>, worker: IJobWorkerHost, token: CancellationToken): void {
		this.prepared.set(step.id, this.correct(task, step, attempt, { wrongCases: reply.wrongCases, why: reply.why }, worker, token).catch(err => this.byReading(task, step, errorText(err))));
	}

	private async writeAgain(task: IJobTask, step: IJobStep, user: (m: IMaterial) => string, what: string, lines: Pick<IJobStep, 'id' | 'expected'>, worker: IJobWorkerHost, token: CancellationToken): Promise<void> {
		const material = await this.material(task, step, worker, token);
		const reply = await this.e.roles.ask<readonly ICaseDraft[]>({
			role: 'verifier', what, task: task.id, on: step.id, system: CASES_PROMPT, user: user(material),
			read: json => readCases(json, lines, { commands: !!this.e.host.runCheck, mayBeEmpty: true })
		}, token);
		// (an answer is not in the files: what has to be read, is read in the text)
		this.addDrafts(step, (reply.value ?? []).map(d => d.how === 'look' && (task.output === 'answer' || step.cases.find(c => c.id === d.replaces)?.how === 'answer') ? { ...d, how: 'answer' } : d), material, true);
	}

	// ----- one case -----

	/** `others` (AI-51): tests with the same start (keyOfStart). The program runs once for all, and what each of them gave goes into `shared`. */
	private async runCase(c: OneCase, token: CancellationToken, as?: TryingAs, timeoutSec = CASE_TIMEOUT_SEC, others?: { readonly cases: readonly OneCase[]; readonly shared: SharedRuns; readonly again: boolean }): Promise<Run> {
		const { host } = this.e;
		// (asked for once: Agent Central gives none any more when the right is taken back while the test waits, and then the command itself says so)
		const { runCheck: runIt } = host;
		let began = Date.now();
		if (c.how === 'file') {
			return { r: { id: c.id, ...fileCaseResult(await host.readFile(c.file!, token), c) }, broken: false, began };
		}
		if (!runIt) {
			return { r: { id: c.id, got: 'not_run', why: 'This run may not run commands' }, broken: false, began };
		}
		const run = async (cases: readonly OneCase[]) => {
			const commands = cases.map(x => x.command!);
			const once = cases.length > 1 ? startingOnce(runIt, commands, this.startName) : undefined;
			const sights: (ISight | undefined)[] = [];
			for (const command of commands) {
				sights.push(await this.memory.begins(command, token, as === 'before'));
			}
			began = Date.now();
			const also = cases.slice(1).map(x => x.id);
			this.tell(c.id, as, { also });
			let runs = 0;
			const runCheck: typeof host.runCheck = (...args) => {
				if (runs++) {
					this.tell(c.id, 'again', { also });
				}
				return (once?.run ?? runIt)(...args);
			};
			const ran = await runTestAlone(host, runCheck, { id: c.id, command: commands.join('\n'), timeoutSec, note: text => this.e.store.add({ e: 'note', text }), toldBeside: this.toldBeside, toldGone: this.e.toldGone, isWork: (path, as) => this.isWork(path, as), results: this.resultsOf(cases) }, token);
			if (ran.build) {
				this.e.facts.builtByTest(commands[0], ran.build === 'done');
			}
			const { changed, left, lacks, stoppedOnce } = ran;
			// (when it changed something that counts, whose fault that is shows only when each of them runs by itself. What was stopped would be stopped again.)
			const parts = !once ? [ran] : ran.notRun || (changed.length && !ran.timedOut) ? [] : once.parts() ?? [];
			const out: IRan[] = [];
			for (const [i, part] of parts.entries()) {
				out.push({ c: cases[i], r: { ...part, changed, left, lacks, stoppedOnce }, remember: await this.memory.ended(commands[i], part.ms, part.exitCode === 0, sights[i], ran.build === 'done', token) });
			}
			return out;
		};
		const alone = async () => {
			const ran = others?.cases.length ? await run([c, ...others.cases]) : [];
			if (!ran.length && others?.cases.length) {
				// (in doubt each of them starts it itself)
				this.inVain.add(keyOfStart(c.command!)!);
			}
			return ran.length ? ran : await run([c]);
		};
		const reads = classifyCommand(c.command!, isWindows).kind === 'read';
		// (one that only reads does not wait for the others: what the last build left is known when it begins)
		let mixed = this.e.facts.halfBuilt();
		const inRow = async () => {
			if (this.inRow.length) {
				this.tell(c.id, 'waits', { others: [...new Set(this.inRow)].filter(t => t !== taskOfId(c.id)) });
			}
			this.inRow.push(taskOfId(c.id));
			try {
				return await this.oneByOne.queue(async () => {
					mixed = this.e.facts.halfBuilt();
					return await alone();
				});
			} finally {
				this.inRow.splice(this.inRow.indexOf(taskOfId(c.id)), 1);
			}
		};
		const ran = await (reads ? alone() : inRow()).catch((err: unknown) => {
			// (whoever catches it goes on: no test may look as if it still ran)
			this.tell(c.id, 'over');
			throw err;
		});
		const [own, ...more] = ran.map(x => {
			const run = this.runOf(x, began, mixed, timeoutSec);
			this.last.set(x.c.command!, { run, ms: x.r.ms, at: Date.now() });
			return run;
		});
		more.forEach((run, i) => others!.shared.set(ran[i + 1].c.command!, { run, again: others!.again }));
		return own;
	}

	/** What the end of a command says of its test. */
	private runOf({ c, r, remember }: IRan, began: number, mixed: string | undefined, timeoutSec: number): Run {
		const { host } = this.e;
		const evidence = r.output.replace(NODE_FRAMES, '').trim().slice(-EVIDENCE_CHARS);
		/** (the same run works on with the whole text: two failures that look the same once they are masked are not the same) */
		const result = (got: Got['got'], says?: string): Got => {
			const why = [says, mixed && !r.build ? HALF_BUILT(mixed) : ''].filter(x => x).join('. ') || undefined;
			const texts = (hide: (text: string) => string) => ({ ...(why ? { why: hide(why) } : {}), evidence: hide(evidence) });
			const [masked, inFull] = [texts(host.mask), texts(host.maskSecrets)];
			return { id: c.id, got, ...masked, ms: r.ms, ...(masked.why !== inFull.why || masked.evidence !== inFull.evidence ? { inFull } : {}) };
		};
		const { lacks } = r;
		this.differ.set(c.command!, (lacks?.differ ?? []).map(host.mask));
		/** A command that ends with a fault although it made the files anew: the work is wrong, whatever is in them. */
		const isFault = !!r.exitCode && !!lacks?.alone;
		const ended = r.notRun ?? (r.timedOut ? `It was stopped after ${r.stoppedAfter ?? timeoutSec} seconds` : undefined);
		if (lacks?.alone && !isFault && !ended) {
			return { r: result('not_run', lacks.asks ? upToTheRequest(lacks.why) : lacks.why), broken: false, lacks: { missing: lacks.asks === 'missing' }, began, left: r.left };
		}
		// (and how it ended, or nobody would hear that it failed: whether a file it made is a fault is not the only thing that is open)
		const how = ended ?? (r.exitCode ? [`It ended with exit code ${r.exitCode}`, brokenLine(r.output) ?? ''].filter(x => x).join(': ') : '');
		const notRun = r.changed.length && !isFault && !(lacks?.alone && ended)
			? [`The test itself changed files (${r.changed.slice(0, 3).join(', ')}), so it does not count`, ...(lacks ? [how, withoutQuestion(lacks.why)] : [])].filter(x => x).join('. ') : ended;
		if (notRun) {
			return { r: result('not_run', notRun), broken: false, ...(r.timedOut || r.stoppedOnce ? { stopped: true as const } : {}), began, left: r.left };
		}
		const unreadable = r.exitCode ? unreadableCommand(r.output) : undefined;
		if (unreadable) {
			return { r: result('not_run', `The shell cannot read the command of this test: ${unreadable}`), broken: true, unreadable: true, began, left: r.left };
		}
		const run: Run = { r: r.exitCode ? result('fail', [[`Exit code ${r.exitCode}`, brokenLine(r.output) ?? ''].filter(x => x).join(': '), lacks?.asks ? lacks.why : ''].filter(x => x).join('. ')) : result('pass'), broken: r.exitCode !== 0 && looksBroken(r.output, r.exitCode), began, left: r.left };
		if (!run.broken && !mixed) {
			remember?.(run);
		}
		return run;
	}

	/** AI-36: files the work brought, and a test that still counts wrote them with something else in them when it ran the last time. Whether that is right only the request can say. */
	filesThatDiffer(): string[] {
		const counted = new Set(leafTasks(this.e.store.job).filter(t => t.state === 'completed').flatMap(t => planSteps(t).flatMap(countedCases)).map(c => c.command));
		return [...new Set([...this.differ].flatMap(([command, files]) => counted.has(command) ? files : []))];
	}

	/** AI-36: which files a test wrote are only what the program found, and which of them the work may have to bring. */
	private resultsOf(cases: readonly OneCase[]): ITestResults {
		const [c] = cases;
		const covers = cases.map(x => x.covers);
		const { store, facts, host, known } = this.e;
		const task = taskOf(store.job, taskOfId(c.id));
		// (not what the Verifier says of its own test: it names the file there because the test writes it)
		const ofStep = (s: IJobStep) => [s.title, ...s.expected, ...s.files];
		const linesOf = (t: IJobTask) => [t.title, ...t.doneWhen, ...t.changes, ...t.gives, ...t.steps.flatMap(ofStep)];
		const lines = [...(task ? linesOf(task) : []), ...covers].join('\n');
		const words = [
			host.request, ...partOfRequest(known).map(k => k.text), ...store.job.requirements.flatMap(r => [r.quote, ...r.doneWhen]), ...store.job.tasks.flatMap(linesOf), ...covers
		].join('\n');
		// (a file a later step brings is not missing yet)
		const steps = task ? planSteps(task) : [];
		const until = steps.findIndex(s => s.id === stepOfId(c.id)) + 1;
		const due = !until || until === steps.length ? lines : [...steps.slice(0, until).flatMap(ofStep), ...covers].join('\n');
		return {
			isResult: path => maybeResult(path, host.folders?.() ?? []) && !facts.writtenByTool(path),
			isAskedFor: path => isAskedFor(path, words, lines),
			isNamed: path => isNamedFor(path, due),
			isOld: path => task && facts.isOlderThanCode(path, task.id),
			// (what comes after a program that others start too only looks at things)
			written: getOrSet(this.written, keyOfStart(c.command!) ?? c.command!, { paths: new Set(), shapes: new Map() })
		};
	}

	/**
	 * AI-34: a log or the output of a build that a tool of a worker wrote, and a log a step has to deliver: a test that makes
	 * it itself cannot show that it is there. (What a build makes stays, so it is there.)
	 */
	private isWork(path: string, as: 'own' | 'built'): boolean {
		const { store, facts } = this.e;
		return facts.writtenByTool(path) || (as === 'own' && store.job.tasks.some(t => [...t.changes, ...t.steps.flatMap(s => s.files)].some(f => isSameFile(path, f))));
	}

	// ----- what has to be read -----

	/**
	 * One call of the Verifier for cases that need reading, and for a text. `report`: what the Executor says at the end of
	 * the task, for a point that asks something of the answer. `failed`: why the call gave nothing. Undefined: it was stopped.
	 */
	private async read(task: IJobTask | undefined, step: IJobStep | undefined, cases: readonly IJobCase[], text: string | undefined, diff: string, token: CancellationToken, report?: string, left?: TestFiles): Promise<{ readonly results: readonly Got[]; readonly wrong?: string; readonly doubt?: string; readonly failed?: string } | undefined> {
		const { store, roles, host, facts, known } = this.e;
		// (no diff: Agent Central has no restore points. The words of a point name the files that matter most.)
		const said = cases.map(c => `${c.what} ${c.covers}`).join('\n');
		const files = task && text === undefined && !diff ? await this.asTheyAre(facts.changedPaths(task.id).sort((a, b) => Number(said.includes(basename(b))) - Number(said.includes(basename(a)))), FILES_CHARS, token) : [];
		const withTools = text === undefined || !!host.options.verifyAnswersByReading;
		const pictures = await this.picturesFor(task, cases, left, token);
		const check = () => {
			const blind = roles.blind;
			const told = { ...pictures, shown: pictures.images.map(i => i.name), before: roles.userPictures, blind, ...(withTools ? { tool: LOOK_AT_IMAGE_TOOL } : {}) };
			const user = checkRequest(store.job, task, step, cases, { text, report, facts, diff, files, known, language: host.language, pictures: told, ...(withTools ? { left: left?.all } : {}) });
			const o = {
				role: 'verifier' as const, what: text === undefined ? 'look at the work' : 'check the text', task: task?.id, on: step?.id, ...(text === undefined ? {} : { beside: TEXT_BESIDE }), system: CHECK_PROMPT, user,
				...(pictures.images.length && !blind ? { pictures: pictures.images } : {}), read: (json: Record<string, unknown>) => readCheck(json, step)
			};
			return withTools ? roles.look<ICheckReply>({ ...o, maxTurns: LOOK_TURNS, left }, token) : roles.ask<ICheckReply>(o, token);
		};
		const couldSee = pictures.images.length > 0 && !roles.blind;
		let reply = await check();
		if (couldSee && roles.blind && !token.isCancellationRequested) {
			// (the request said that the pictures go with it, and the model takes none: it is asked again with what is true)
			reply = await check();
		}
		const { value } = reply;
		if (!value) {
			const failed = reply.error ?? 'no reply';
			const why = `The check gave no usable result: ${failed}`;
			return token.isCancellationRequested ? undefined : { results: cases.map(c => ({ id: c.id, got: 'not_run', why })), doubt: why, failed };
		}
		const read = [diff, ...files.map(f => f.text), text ?? report ?? '', ...quotable(known).map(k => k.text), ...(reply.seen ?? []), ...pictures.missing.map(m => m.why)];
		const isSeen = (path: string) => !!reply.pictures?.some(p => isThatPicture(p, path));
		const results = cases.map((c): Got => {
			const r = value.results.find(x => x.id === c.id);
			if (!r) {
				return { id: c.id, got: 'unclear', why: 'The check said nothing about it' };
			}
			const evidence = r.evidence ?? '';
			const about = picturesOf(c).flatMap(name => pictures.filesOf(name).map(path => ({ path, name: pictures.filesOf(name).length > 1 ? path : name })));
			const unseen = about.filter(p => !isSeen(p.path));
			// AI-35: a picture nobody saw proves nothing, whatever is said of it. (One that was seen is enough for a fail, and so is a file that is not there.)
			if (unseen.length && !(r.got === 'fail' && (unseen.length < about.length || facts.shows(task?.id, evidence, read)))) {
				const missing = pictures.missing.find(m => unseen.some(p => p.path === m.name))?.why;
				return { ...r, got: 'unclear', why: `Nobody could look at ${unseen.map(p => p.name).join(', ')}: ${roles.blind ? 'the model of this run takes no pictures' : missing ?? (unseen.length > 1 ? 'they were not opened' : 'it was not opened')}` };
			}
			const sawIt = about.length > 0 || !!reply.pictures?.some(p => evidence.toLowerCase().includes(basename(p).toLowerCase()));
			return r.got === 'pass' && !(sawIt && evidence.trim()) && !facts.shows(task?.id, evidence, read) ? { ...r, got: 'unclear', why: `${r.why ?? ''} (The words it named as proof are not in what it read.)`.trim() } : r;
		});
		if (text === undefined) {
			return { results };
		}
		// (what the letters show to be in the right language is no fault)
		if (value.wrongLanguage && host.language && answerNotIn(host.language as AnswerLanguage, text)) {
			return { results, wrong: `It is not written in ${host.language}.` };
		}
		const claim = claimState(value.falseClaim, text, facts.calls());
		return { results, ...(claim === 'untrue' ? { wrong: `It says that something was done which the run did not do: "${value.falseClaim}"` } : claim ? { doubt: unsureClaimSentence(value.falseClaim) } : {}) };
	}

	/** AI-35: the pictures these points name, then those the worker made or looked at: a point about what one shows is judged by seeing it. */
	private async picturesFor(task: IJobTask | undefined, cases: readonly IJobCase[], left: TestFiles | undefined, token: CancellationToken): Promise<Pick<ICheckPictures, 'missing' | 'more' | 'older'> & { readonly images: readonly IAgentImage[]; filesOf(name: string): readonly string[] }> {
		const { host, facts } = this.e;
		const images: IAgentImage[] = [];
		const missing: { name: string; why: string }[] = [];
		const more: string[] = [];
		const older: { name: string; code: string[] }[] = [];
		const worked = facts.picturePaths(task?.id);
		const ofTests = (left?.all ?? []).filter(f => isPictureName(f.path) && !worked.some(w => isThatPicture(f.name, w)));
		// (a name without its folder can mean several pictures: then all of them)
		const filesOf = (name: string) => { const all = [...worked.filter(p => isThatPicture(p, name)), ...ofTests.filter(f => isThatPicture(f.path, name)).map(f => f.name)]; return all.length ? all : [name]; };
		if (cases.length && host.readTools.some(t => t.name === LOOK_AT_IMAGE_TOOL)) {
			const named = new Set(cases.flatMap(c => picturesOf(c).flatMap(filesOf)));
			for (const path of new Set([...named, ...worked])) {
				if (images.length >= (named.has(path) ? PICTURES_OF_A_CHECK.named : PICTURES_OF_A_CHECK.all)) {
					more.push(path);
					continue;
				}
				const call = { id: `check-${images.length + missing.length + 1}`, name: LOOK_AT_IMAGE_TOOL, args: { path } };
				const made = left?.of(call);
				const r = await host.read(made?.call ?? call, token, made?.given).catch((err): IAgentToolOutcome => ({ text: errorText(err), isError: true }));
				images.push(...r.images ?? []);
				const code = r.images?.length ? facts.changedSince(path, Date.parse(String(saidIn(r.text).changed))) : [];
				if (code.length) {
					older.push({ name: path, code });
				}
				if (named.has(path) && !r.images?.length) {
					missing.push({ name: path, why: String(saidIn(r.text).error ?? r.text) });
				}
			}
		}
		return { images, missing, more, older, filesOf };
	}

	private async checkFree(text: string, worker: IJobWorkerHost, token: CancellationToken): Promise<string | undefined> {
		return worker.checkText?.(text, token);
	}

	// ----- the material and the cases -----

	/** What the request rests on, the files as they are now, the tests that name them and the project's test commands: facts, read by the program. */
	private async material(task: IJobTask, step: IJobStep, worker: Pick<IJobWorkerHost, 'readLast'>, token: CancellationToken): Promise<IMaterial> {
		const { host, known } = this.e;
		const own = [...new Set([...step.files, ...worker.readLast()])];
		const tests: Awaited<ReturnType<IJobHost['testsOf']>> = await host.testsOf(own, token).catch(() => ({ files: [], commands: [] }));
		// (every path as it is from the folder where the commands run)
		const at = tests.folder;
		const shown = (path: string) => at !== undefined && isAbsolute(path) && isEqualOrParent(path, at, !isLinux) ? relative(at, path) || path : path;
		const files = await this.readAll([...own, ...tests.files].map(shown), FILE_CHARS, FILES_CHARS, token, at);
		// a document that only the task names (it stands in a ticket, say) belongs to what was asked for as well
		const named = documentsNamedIn([task.title, task.why, ...task.doneWhen, step.title, ...step.expected].join('\n'))
			.filter(n => ![...known.map(k => k.name), ...files.map(f => f.path)].some(p => isNamedFile(p, n)));
		return {
			files: this.notTold(files),
			missing: step.files.map(shown).filter(f => !files.some(x => x.path === f) && !isPictureName(f)), ...this.aboutPictures(task, step),
			commands: tests.commands, ...this.whereCommandsRun(tests.folder), ...(host.runCheck ? { shell: host.shell ?? 'the shell of this computer', programs: host.programs } : {}),
			terms: termsOf(known), documents: [...partOfRequest(known).map(k => ({ name: k.name, text: k.text })), ...(await this.readAll(named, FILE_CHARS, FILE_CHARS, token)).map(d => ({ name: d.path, text: d.text }))]
		};
	}

	/** These files with what stands in them now, together up to `max` characters. */
	async asTheyAre(paths: readonly string[], max: number, token: CancellationToken): Promise<readonly INamedText[]> {
		return this.notTold(await this.readAll(paths, FILE_CHARS, max, token));
	}

	/** The finished work: these files (the most important first) and those that were read for it. `missing`: what did not fit. */
	async finished(paths: readonly string[], token: CancellationToken): Promise<IMaterial> {
		const { host, known, facts } = this.e;
		const all = await this.readAll([...paths, ...facts.readPaths()], FINISHED_FILE_CHARS, FINISHED_CHARS, token);
		const full = all.reduce((n, f) => n + f.text.length, 0) >= FINISHED_CHARS;
		return {
			files: this.notTold(all), terms: termsOf(known), documents: partOfRequest(known).map(k => ({ name: k.name, text: k.text })),
			missing: paths.filter(p => { const f = all.find(x => x.path === p); return f ? CUT.test(f.text) : full; }),
			commands: [], ...this.whereCommandsRun((await host.testsOf(paths, token).catch(() => undefined))?.folder), shell: host.shell ?? 'the shell of this computer', programs: host.programs
		};
	}

	/** AI-35: whoever writes the cases knows whether a picture can be looked at. */
	private aboutPictures(task: IJobTask, step: IJobStep): Pick<IMaterial, 'pictures'> {
		const told = [step.title, ...step.expected, ...step.files, task.title, ...task.doneWhen].join('\n');
		const tool = this.e.host.readTools.some(t => t.name === LOOK_AT_IMAGE_TOOL);
		return picturesNamedIn(told).length || SCREENSHOT.test(told) ? { pictures: tool && !this.e.roles.blind ? 'seen' : 'not_seen' } : {};
	}

	private whereCommandsRun(folder: string | undefined): Pick<IMaterial, 'folder' | 'goTo'> {
		const { commandsRunIn } = this.e.host;
		return { folder: folder ?? commandsRunIn, ...(folder !== undefined && folder !== commandsRunIn ? { goTo: folder } : {}) };
	}

	/** Without the documents of the request that are as they were: each is told once. */
	private notTold<T extends { readonly path: string; readonly text: string }>(files: readonly T[]): T[] {
		return files.filter(f => !this.e.known.some(k => k.kind === 'file' && isNamedFile(f.path, k.name) && k.text.trim() === f.text.trim()));
	}

	/** The texts of these files, each up to `each` characters, all together up to `max`. `folder`: where a relative path begins. */
	private async readAll(paths: readonly string[], each: number, max: number, token: CancellationToken, folder?: string): Promise<{ readonly path: string; readonly text: string }[]> {
		const out: { path: string; text: string }[] = [];
		let room = max;
		for (const path of new Set(paths)) {
			const text = room > 0 ? await this.readNow(folder === undefined || isAbsolute(path) ? path : join(folder, path), token) : undefined;
			if (text !== undefined) {
				const part = text.slice(0, Math.min(each, room));
				room -= part.length;
				out.push({ path, text: part.length < text.length ? `${part}\n... (${text.length - part.length} more characters)` : part });
			}
		}
		return out;
	}

	private async readNow(path: string, token: CancellationToken): Promise<string | undefined> {
		return this.e.host.readFile(path, token).catch(() => undefined);
	}

	/** `m`: what they were written from (a case that says itself where it runs still does so in the next round and after a restart). */
	private addDrafts(step: IJobStep, drafts: readonly ICaseDraft[], m: Pick<IMaterial, 'goTo'>, late = false): IJobCase[] {
		return drafts.map(d => {
			const id = nextCaseId(step);
			this.e.store.add({
				e: 'case', id, by: 'verifier', ...d, ...(d.command ? { command: commandIn(m.goTo, d.command) } : {}),
				...(d.file && m.goTo !== undefined && !isAbsolute(d.file) ? { file: join(m.goTo, d.file) } : {}), ...(late ? { late } : {})
			});
			return step.cases.find(c => c.id === id)!;
		});
	}

	private addLines(step: IJobStep, lines: readonly string[], how: 'look' | 'answer', by: 'criteria' | 'program', late = false): void {
		for (const line of lines) {
			this.e.store.add({ e: 'case', id: nextCaseId(step), covers: line, what: line, how, kind: 'new', by, ...(late ? { late } : {}) });
		}
	}

	/**
	 * The tests of the project, when the Verifier did not think of them: what passed before this step still has to pass after
	 * it. (A step that changes only documents cannot break them.)
	 */
	private addProjectTests(step: IJobStep, drafts: readonly ICaseDraft[], m: IMaterial): IJobCase[] {
		const command = m.commands[0] && commandIn(m.goTo, m.commands[0]);
		const same = (d: ICaseDraft) => !!d.command && plainTest(m, d.command) === plainTest(m, command);
		if (!command || !this.e.host.runCheck || this.cannotRun.has(command) || drafts.some(same) || (step.files.length && step.files.every(f => DOCUMENT.test(f)))) {
			return [];
		}
		const id = nextCaseId(step);
		this.e.store.add({ e: 'case', id, covers: '', what: 'The tests of the project still pass', how: 'command', kind: 'still', by: 'program', command });
		return step.cases.filter(c => c.id === id);
	}

	/** Every line of Expected has a case that counts: one without gets read. */
	private coverAll(task: IJobTask, step: IJobStep, late = false): void {
		this.addLines(step, step.expected.filter(l => !countedCases(step).some(c => c.covers === l)), task.output === 'answer' ? 'answer' : 'look', 'program', late);
	}

	private autoCase(step: IJobStep): IJobCase {
		const had = countedCases(step).find(c => c.how === 'auto');
		if (had) {
			return had;
		}
		const id = nextCaseId(step);
		this.e.store.add({ e: 'case', id, covers: '', what: AUTO_WHAT, how: 'auto', kind: 'new', by: 'program' });
		return step.cases.find(c => c.id === id)!;
	}
}

/** The words of the request with which the Judge showed that what this case stands for is wrong. */
function quoteFor(reply: Pick<IJudgeReply, 'wrongCases'>, c: IJobCase, task: IJobTask, step: IJobStep): { readonly quote: string } | undefined {
	const quote = reply.wrongCases.find(w => caseNamed(task, step, w.id) === c)?.quote || reply.wrongCases.find(w => w.quote)?.quote;
	return quote ? { quote } : undefined;
}

/** A command that runs the tests of the project, without what is only another way to write it ("npm test" is "npm run test"). */
const plainTest = (m: IMaterial, command: string) => commandIn(m.goTo, command).replace(/\s*(?:\d?>|\|).*$/s, '').replace(/\bnpm (?:run )?test\b/, 'npm test').trim();

/** AI-35: the pictures a case is about; the ones of its Expected line only when it names none itself. */
function picturesOf(c: IJobCase): readonly string[] {
	const own = picturesNamedIn(c.what);
	return own.length ? own : picturesNamedIn(c.covers);
}

/** The fields of a result of a tool. */
function saidIn(result: string): { readonly error?: unknown; readonly changed?: unknown } {
	try {
		return JSON.parse(result);
	} catch {
		return {};
	}
}

function errorText(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}
