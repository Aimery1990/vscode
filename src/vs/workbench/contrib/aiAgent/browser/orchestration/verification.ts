/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { groupByMap } from '../../../../../base/common/collections.js';
import { isEqualOrParent } from '../../../../../base/common/extpath.js';
import { basename, isAbsolute, join, relative } from '../../../../../base/common/path.js';
import { isLinux } from '../../../../../base/common/platform.js';
import { unsureClaimSentence } from '../../common/completionCheck.js';
import { documentsNamedIn, isNamedFile } from '../../common/deliveryCheck.js';
import { answerNotIn, AnswerLanguage } from '../../common/answerLanguage.js';
import { answerWrongMessage, claimState, fileCaseResult, looksBroken, unreadableCommand } from '../../common/orchestration/checkText.js';
import { brokenLine, caseNamed, correctedLines, IJudgeReply, newExpected } from '../../common/orchestration/jobControl.js';
import { nextCaseId } from '../../common/orchestration/jobGraph.js';
import { countedCases, currentAttempt, currentPlan, IJobAttempt, IJobCase, IJobStep, IJobTask, leafTasks, outcomeOf, planSteps, stepOf, stepOfId, taskOf, taskOfId } from '../../common/orchestration/jobModel.js';
import { casesAgainRequest, casesRequest, checkRequest, correctionRequest, ICaseDraft, ICheckReply, IMaterial, INamedText, IWrongCase, readCases, readCasesAgain, readCheck, repairRequest, sharedLines } from '../../common/orchestration/jobPrompts.js';
import { someNames } from '../../common/restorePoints.js';
import { CASES_AGAIN_PROMPT, CASES_PROMPT, CHECK_PROMPT } from '../../common/orchestration/rolePrompts.js';
import { commandIn } from './checkCommand.js';
import { ICheckCommandResult, IJobHost, IJobWorkerHost } from './jobHost.js';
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
/** The end of its output that is kept as evidence. */
const EVIDENCE_CHARS = 1_500;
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
/** Turns the Verifier has to look things up. */
const LOOK_TURNS = 8;
/** A file no test can fail on. */
const DOCUMENT = /\.(?:md|markdown|txt|rst|adoc|csv|svg|png|jpe?g|gif)$/i;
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
};

/** A test that failed, and how. */
export interface IFailed { readonly c: IJobCase; readonly r: Got }

type Drafts = readonly IRoleReply<readonly ICaseDraft[]>[];
/** A second look at the test cases of a step, while the work is done. `found`: it has ended. */
interface ILook { readonly stop: CancellationTokenSource; readonly ended: Promise<void>; readonly material: IMaterial; readonly cases: number; found?: readonly IWrongCase[] }

export class Verification {
	/** The steps whose cases are written or being written. */
	private readonly prepared = new Map<string, Promise<void>>();
	/** Test commands of the project that could not run (too slow, a program is missing): not tried again. */
	private readonly cannotRun = new Set<string>();
	/** What was written for steps that have not begun yet, and per task the calls that write it. */
	private readonly drafted = new Map<string, Promise<Drafts>>();
	private readonly aheads = new Map<string, { readonly stop: CancellationTokenSource; readonly ended: Promise<void>; readonly plan: number; over?: boolean }>();
	/** The second looks of the steps that were not tested yet. */
	private readonly looks = new Map<string, ILook>();

	constructor(private readonly e: IJobEngine) { }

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
		const runs = await this.tryEach(task, cases, token);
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
			(await this.tryEach(task, this.addDrafts(step, better, material), token)).forEach((x, id) => runs.set(id, x));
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

	private async tryEach(task: IJobTask, cases: readonly IJobCase[], token: CancellationToken): Promise<Map<string, Run>> {
		const out = new Map<string, Run>();
		for (const c of cases) {
			if (c.how !== 'command' && c.how !== 'file') {
				continue;
			}
			const run = await this.runQuietly(task, c, token);
			if (token.isCancellationRequested) {
				break;
			}
			out.set(c.id, run);
			this.e.store.add({ e: 'case_before', id: c.id, got: run.r.got, ...(run.r.why ? { why: run.r.why } : {}) });
		}
		return out;
	}

	/** A case that did not pass while another task was changing files: what it gives in a quiet moment counts. */
	private async runQuietly(task: IJobTask, c: IJobCase, token: CancellationToken): Promise<Run> {
		const { gate } = this.e;
		const since = Date.now();
		const run = await this.runCase(c, token);
		return run.r.got !== 'pass' && gate.disturbed(task.id, since) ? await gate.quiet(task.id, () => this.runCase(c, token), token) ?? run : run;
	}

	// ----- after the work -----

	/** Runs the cases on the work as it is now; every result is an event of the attempt. `text`: what the Executor gave. */
	async check(task: IJobTask, step: IJobStep, attempt: IJobAttempt, o: { readonly text?: string; readonly answers: boolean; diff(): Promise<string> }, worker: IJobWorkerHost, token: CancellationToken): Promise<void> {
		const { store } = this.e;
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
		let failed = false;
		const told = (r: Got) => {
			add(r);
			failed ||= r.got === 'fail';
		};
		/** What did not pass while the second look still goes on: it may be the test. */
		const held: Got[] = [];
		let looked = false;
		/** (the tests of the project belong to every step: once is enough) */
		const ran = new Map<string, Run>();
		const tryIt = async (c: IJobCase) => {
			const run = c.command && ran.get(c.command) || await this.runQuietly(task, c, token);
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
			} else {
				// (what the shell could read before the work and cannot read now: this is what the work says)
				told(unreadable ? { ...r, got: 'fail' } : r);
			}
		};
		const runs = (cases: readonly IJobCase[]) => cases.filter(x => x.how === 'command' || x.how === 'file');
		for (const c of runs([...own, ...earlier])) {
			await tryIt(c);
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
			held.filter(r => own.some(c => c.id === r.id)).forEach(told);
			for (const c of corrected) {
				await tryIt(c);
			}
		} else {
			look?.stop.cancel();
		}
		if (token.isCancellationRequested) {
			return;
		}
		this.coverAll(task, step, true);
		own = countedCases(step);
		const toRead = [...own.filter(c => c.how === 'look'), ...owed];
		if (failed) {
			toRead.forEach(c => add({ id: c.id, got: 'not_run', why: 'Not looked at: a test that runs failed first' }));
		}
		const reading = failed || !toRead.length ? undefined : this.read(task, step, toRead, undefined, await o.diff(), token, last ? o.text : undefined);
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
			add({ id: auto.id, got: free ? 'fail' : 'not_run', ...(free ? { why: free } : { why: 'Not checked: a test failed first' }) });
			answers.forEach(c => add({ id: c.id, got: 'not_run', why: free ? 'Not checked: the text has to be corrected first' : 'Not checked: a test failed first' }));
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
	async checkAnswer(task: IJobTask | undefined, text: string, worker: IJobWorkerHost, token: CancellationToken): Promise<string | undefined> {
		const wrong = await this.checkFree(text, worker, token) ?? (await this.read(task, undefined, [], text, '', token))?.wrong;
		return token.isCancellationRequested ? undefined : wrong;
	}

	/** Which of these lines the last text for the user does not say; without a verdict on one it counts as not said. */
	async notSaid(lines: readonly string[], text: string, token: CancellationToken): Promise<readonly string[]> {
		const cases = lines.map((l, i): IJobCase => ({ id: `C${i + 1}`, covers: l, what: l, how: 'answer', kind: 'new', by: 'program', at: '' }));
		const reply = cases.length ? await this.read(undefined, undefined, cases, text, '', token) : undefined;
		return lines.filter((_, i) => reply?.results.find(r => r.id === cases[i].id)?.got !== 'pass');
	}

	/** The same as a message to whoever wrote it, once: a second correction rarely says anything better. */
	async sendBack(task: IJobTask | undefined, text: string, worker: IJobWorkerHost, token: CancellationToken): Promise<string | undefined> {
		const wrong = await this.checkAnswer(task, text, worker, token);
		if (wrong) {
			this.e.store.add({ e: 'note', text: `The answer was written again. ${wrong}` });
		}
		return wrong && answerWrongMessage(wrong);
	}

	/** Runs cases of finished tasks once more (the acceptance). Only what fails is returned. */
	async again(cases: readonly IJobCase[], token: CancellationToken): Promise<IFailed[]> {
		const out: { c: IJobCase; r: Got }[] = [];
		const ran = new Map<string, Run>();
		for (const c of cases) {
			const run = c.command && ran.get(c.command) || await this.runCase(c, token);
			ran.set(c.command ?? c.id, run);
			const r = { ...run.r, id: c.id };
			if (token.isCancellationRequested) {
				break;
			}
			if (r.got === 'fail') {
				out.push({ c, r });
			}
			this.noteLate(c, r);
		}
		return out;
	}

	/** (what was written after the last attempt of its step has no result yet, or one from before a repair) */
	private noteLate(c: IJobCase, r: Got): void {
		const step = stepOf(this.e.store.job, stepOfId(c.id));
		const attempt = currentAttempt(step);
		if (step && attempt && c.late && outcomeOf(attempt, c.id)?.got !== r.got) {
			this.e.store.add({ e: 'got', on: step.id, n: attempt.n, ...r });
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
		return [...failed.filter(f => !wrong.some(x => x.c === f.c)), ...await this.again(corrected, token)];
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

	private async runCase(c: Pick<IJobCase, 'id' | 'how' | 'command' | 'file' | 'contains'>, token: CancellationToken): Promise<Run> {
		const { host } = this.e;
		if (c.how === 'file') {
			return { r: { id: c.id, ...fileCaseResult(await host.readFile(c.file!, token), c) }, broken: false };
		}
		if (!host.runCheck) {
			return { r: { id: c.id, got: 'not_run', why: 'This run may not run commands' }, broken: false };
		}
		const r = await this.runAlone(c.id, c.command!, host.runCheck, token);
		const evidence = host.mask(r.output.replace(NODE_FRAMES, '').trim().slice(-EVIDENCE_CHARS));
		const notRun = r.changed.length ? `The test itself changed files (${r.changed.slice(0, 3).join(', ')}), so it does not count` : r.notRun ?? (r.timedOut ? `It was stopped after ${CASE_TIMEOUT_SEC} seconds` : undefined);
		if (notRun) {
			return { r: { id: c.id, got: 'not_run', why: notRun, evidence, ms: r.ms }, broken: false };
		}
		const unreadable = r.exitCode ? unreadableCommand(r.output) : undefined;
		if (unreadable) {
			return { r: { id: c.id, got: 'not_run', why: `The shell cannot read the command of this test: ${host.mask(unreadable)}`, evidence, ms: r.ms }, broken: true, unreadable: true };
		}
		return { r: { id: c.id, got: r.exitCode === 0 ? 'pass' : 'fail', ...(r.exitCode ? { why: [`Exit code ${r.exitCode}`, host.mask(brokenLine(r.output) ?? '')].filter(x => x).join(': ') } : {}), evidence, ms: r.ms }, broken: r.exitCode !== 0 && looksBroken(r.output, r.exitCode) };
	}

	/**
	 * A test must not touch the work: what it changed goes back. But somebody else may have saved a file while it ran (the
	 * user in another editor, another program), and nobody can see who wrote it. So the test runs once more: only what is
	 * written then again was the test, and goes back. The rest stays as it is, and both are said.
	 */
	private async runAlone(id: string, command: string, runCheck: NonNullable<IJobHost['runCheck']>, token: CancellationToken): Promise<ICheckCommandResult> {
		const { host, store } = this.e;
		const { points } = host;
		const note = (text: string) => store.add({ e: 'note', text });
		const before = await points?.keep(`before the test ${id}`);
		const one = await runCheck(command, CASE_TIMEOUT_SEC, token);
		if (!one.changed.length) {
			return one;
		}
		if (!points || before === undefined) {
			// (no copies: a second run would only change them once more)
			note(`${someNames(one.changed)} changed while the test ${id} ran. There is no copy to go back to, so it stays as it is now.`);
			return one;
		}
		// (a file that is gone holds nobody's work: it is there again before the test shows whether it deletes it)
		const there = await points.writtenAt(one.changed);
		const gone = one.changed.filter((_p, i) => there[i] === undefined);
		const notThere = gone.length ? await points.putBack(before, gone, true) : undefined;
		if (token.isCancellationRequested) {
			const changed = one.changed.filter(p => !gone.includes(p));
			if (changed.length) {
				note(`${someNames(changed)} changed while the test ${id} ran, and then the run was stopped. Nobody could try out whether the test wrote that, so it stays as it is now.`);
			}
			return one;
		}
		const written = await points.writtenAt(one.changed);
		await points.keep(`before the test ${id} once more`);
		const two = await runCheck(command, CASE_TIMEOUT_SEC, token);
		const now = await points.writtenAt(one.changed);
		// (a test that writes the same text once more changes nothing but the time)
		const again = one.changed.filter((p, i) => two.changed.includes(p) || now[i] !== written[i]);
		if (again.length) {
			const problem = await points.putBack(before, again, true);
			note(`The test ${id} itself changed ${someNames(again)}. ${problem ?? 'It was put back to what it was before the test.'}`);
		}
		const once = (paths: readonly string[]) => paths.filter(p => !again.includes(p));
		const deleted = once(gone);
		const left = once([...one.changed.filter(p => !gone.includes(p)), ...two.changed.filter(p => !one.changed.includes(p))]);
		if (deleted.length) {
			note(`${someNames(deleted)} was deleted while the test ${id} ran, and not when it ran once more. ${notThere ?? 'Nobody can tell who did that, so it is there again.'}`);
		}
		if (left.length) {
			note(`${someNames(left)} changed while the test ${id} ran, and not when it ran once more. Nobody can tell who wrote that, so it was left as it is.`);
		}
		return { ...two, changed: again };
	}

	// ----- what has to be read -----

	/**
	 * One call of the Verifier for cases that need reading, and for a text. `report`: what the Executor says at the end of
	 * the task, for a point that asks something of the answer. Undefined: it was stopped.
	 */
	private async read(task: IJobTask | undefined, step: IJobStep | undefined, cases: readonly IJobCase[], text: string | undefined, diff: string, token: CancellationToken, report?: string): Promise<{ readonly results: readonly Got[]; readonly wrong?: string; readonly doubt?: string } | undefined> {
		const { store, roles, host, facts, known } = this.e;
		// (no diff: Agent Central has no restore points. The words of a point name the files that matter most.)
		const said = cases.map(c => `${c.what} ${c.covers}`).join('\n');
		const files = task && text === undefined && !diff ? await this.asTheyAre(facts.changedPaths(task.id).sort((a, b) => Number(said.includes(basename(b))) - Number(said.includes(basename(a)))), FILES_CHARS, token) : [];
		const user = checkRequest(store.job, task, step, cases, { text, report, facts, diff, files, known, language: host.language });
		const o = { role: 'verifier' as const, what: text === undefined ? 'look at the work' : 'check the text', task: task?.id, on: step?.id, ...(text === undefined ? {} : { beside: TEXT_BESIDE }), system: CHECK_PROMPT, user, read: (json: Record<string, unknown>) => readCheck(json, step) };
		const withTools = text === undefined || host.options.verifyAnswersByReading;
		const reply = withTools ? await roles.look<ICheckReply>({ ...o, maxTurns: LOOK_TURNS }, token) : await roles.ask<ICheckReply>(o, token);
		const { value } = reply;
		if (!value) {
			const why = `The check gave no usable result: ${reply.error ?? 'no reply'}`;
			return token.isCancellationRequested ? undefined : { results: cases.map(c => ({ id: c.id, got: 'not_run', why })), doubt: why };
		}
		const read = [diff, ...files.map(f => f.text), text ?? report ?? '', ...known.map(k => k.text), ...(reply.seen ?? [])];
		const results = cases.map((c): Got => {
			const r = value.results.find(x => x.id === c.id);
			if (!r) {
				return { id: c.id, got: 'unclear', why: 'The check said nothing about it' };
			}
			return r.got === 'pass' && !facts.shows(task?.id, r.evidence ?? '', read) ? { ...r, got: 'unclear', why: `${r.why ?? ''} (The words it named as proof are not in what it read.)`.trim() } : r;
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
			missing: step.files.map(shown).filter(f => !files.some(x => x.path === f)),
			commands: tests.commands, ...this.whereCommandsRun(tests.folder), ...(host.runCheck ? { shell: host.shell ?? 'the shell of this computer', programs: host.programs } : {}),
			documents: [...known.filter(k => k.kind !== 'project').map(k => ({ name: k.name, text: k.text })), ...(await this.readAll(named, FILE_CHARS, FILE_CHARS, token)).map(d => ({ name: d.path, text: d.text }))]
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
			files: this.notTold(all), documents: known.filter(k => k.kind !== 'project').map(k => ({ name: k.name, text: k.text })),
			missing: paths.filter(p => { const f = all.find(x => x.path === p); return f ? CUT.test(f.text) : full; }),
			commands: [], ...this.whereCommandsRun((await host.testsOf(paths, token).catch(() => undefined))?.folder), shell: host.shell ?? 'the shell of this computer', programs: host.programs
		};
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
		// ("npm test" is "npm run test")
		const plain = (c: string) => commandIn(m.goTo, c).replace(/\s*(?:\d?>|\|).*$/s, '').replace(/\bnpm (?:run )?test\b/, 'npm test').trim();
		const same = (d: ICaseDraft) => !!d.command && plain(d.command) === plain(command);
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

function errorText(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}
