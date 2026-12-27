/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { groupByMap } from '../../../../../base/common/collections.js';
import { basename } from '../../../../../base/common/path.js';
import { NOT_REVIEWED } from '../../common/orchestration/answerText.js';
import { tookOut } from '../../common/orchestration/checkText.js';
import { diffsText } from '../../common/orchestration/jobFacts.js';
import { RUN_COMMAND_TOOL } from '../../common/codingTools.js';
import { nextTaskId, quotedIn } from '../../common/orchestration/jobGraph.js';
import { COMPARES, countedCases, currentAttempt, ICaseOutcome, IJobCase, IJobRequirement, IJobStep, IJobTask, leafTasks, outcomeOf, planSteps, RequirementState, taskOf, taskOfId } from '../../common/orchestration/jobModel.js';
import { acceptRequest, IAcceptReply, quotable, readAccept } from '../../common/orchestration/jobPrompts.js';
import { isLeftToTheEnd, isNotNeeded, onlyTold, UNASKED } from '../../common/orchestration/jobText.js';
import { ACCEPT_PROMPT } from '../../common/orchestration/rolePrompts.js';
import { inOneLine, oneLine, wordsOf } from '../../common/orchestration/textParts.js';
import { PointCheck } from './pointCheck.js';
import { IJobEngine } from './taskWorker.js';

/*
 * AI-07: is everything the user asked for really there? Asked when no task can go on any more:
 * 0. when the request or a document of it has many numbered points, the Verifier reads the work against them, a few at a
 *    time (pointCheck.ts);
 * 1. the tests of all finished tasks run once more (a later task may have broken what an earlier one made);
 * 2. the Verifier goes through the request and its documents, one demand at a time, and looks for each in the work.
 *    It also names what was changed though nobody asked for it.
 *
 * AI-64: the end comes for sure. What the user asked for and is not there, and what worked before and this work broke,
 * becomes new tasks: once, in as few as possible. When they are done, only what they touched is looked at again, and the run
 * ends. All else is only told to the user: what is open then, a test that never passed, and what was changed though nobody
 * asked for it. Continue may begin another round. (Seen in a real run of 14 hours: all was right after 7, and then six
 * checks added eight tasks, which undid and redid one text four times.)
 */

const ACCEPT_TURNS = 12;
/** What the Verifier gets of the changes at once (it can read the files itself). */
const DIFF_CHARS = 70_000;

/** So many of the words of an open point stand in a task that failed: it is the same point. */
const SAME_POINT = 0.6;
/** (a.txt is not c.txt, and page 3 is not page 4, however much of the rest is the same) */
const saysIt = (words: readonly string[], has: ReadonlySet<string>) => words.every(w => has.has(w) || !/[\d./_]/.test(w)) && words.filter(w => has.has(w)).length >= Math.max(1, words.length * SAME_POINT);
/**
 * So many open points are put right by one task. Nobody knows yet which files they are about, so tasks of their own would
 * wait for each other all the same, each with its own tests; and the same point is often said twice in other words.
 */
const POINTS_PER_TASK = 4;

const inGroups = <T>(list: readonly T[], size: number): T[][] => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));

const isTest = (path: string) => /(?:^|[\\/_.-])(?:tests?|spec|examples?)(?:[\\/_.-]|$)/i.test(path);
/** (a page docs/spec.md is no test, and an example is data) */
const isTestCode = (path: string) => /(?:^|[\\/_.-])tests?(?:[\\/_.-]|$)|[_.-]spec\.\w+$/i.test(path);

type Verdict = IAcceptReply['requirements'][number];

interface IReview extends Omit<IAcceptReply, 'changed'> {
	readonly changed: readonly { readonly what: string; readonly was: string }[];
}

/** A test of finished work that fails now. */
interface IBroken { readonly t: IJobTask; readonly c: IJobCase; readonly r: ICaseOutcome; readonly why: string }
const brokenOf = (t: IJobTask, c: IJobCase, r: ICaseOutcome): IBroken => ({ t, c, r, why: [r.why, r.evidence].filter(x => !!x).join('\n') });

/** In the reason of a task: each line after it names a fault. */
const FAULTS = 'The faults now (what is wrong, not what is wanted):';
/** The title of a task for several points; each stands in full under Expected. */
const titleOf = (points: readonly string[]) => points.length > 1 ? inOneLine(points.map(p => oneLine(p, 70))) : points[0];
/**
 * A command tried what this task made. Who reads the finished work often says that something was never run although a test
 * did it (measured: in most of the replies), so where one ran this is not repeated to the user.
 */
const wasRun = (t: IJobTask) => planSteps(t).some(s => countedCases(s).some(c => c.how === 'command' && c.by === 'verifier' && outcomeOf(currentAttempt(s), c.id)?.got === 'pass'));
const lastChecked = (s: IJobStep) => s.attempts.filter(a => a.check.length).at(-1);
const isRepairOf = (t: IJobTask, b: IBroken) => !!t.broke?.includes(b.c.id);
/** The same test of several tasks (the tests of the project are one of every step) is one matter. */
const sameTest = (b: IBroken) => b.c.command ?? b.c.id;

const nameOf = (c: IJobCase) => c.command ?? c.id;

export class Acceptance {
	/** Tasks finished when it was asked the last time: a round that finished nothing new is not looked at. */
	private finished = -1;
	/** AI-64: the tasks of the one round of rework, once it was ordered. */
	private round: ReadonlySet<string> | undefined;
	/** The tasks that were there before the user started or continued the run: what they left open may be worked on once more. */
	private readonly earlier: ReadonlySet<string>;
	/** The tests that did not pass when all of them ran the last time. */
	private notPassed: ReadonlySet<string> = new Set();
	/** What was changed though nobody asked for it, by the requirement it is told with. */
	private readonly unasked = new Map<string, readonly string[]>();
	/** What stays open whatever the verdict says, by requirement: it was repaired and is broken again, or it was asked for, got its task and is still not there. */
	private readonly left = new Map<string, readonly string[]>();
	/** The newest verdict on each requirement. */
	private readonly said = new Map<string, Verdict>();

	/** What the user only wants to be told and no result says in full. */
	private owed: readonly string[] = [];

	private readonly points: PointCheck;

	constructor(private readonly e: IJobEngine) {
		this.points = new PointCheck(e);
		// (made when the work of this run is done: what this check adds comes later)
		this.earlier = new Set(e.store.job.tasks.filter(t => t.by === 'acceptance').map(t => t.id));
	}

	/** What only the final answer can give now: it is checked for it. */
	leftToTheAnswer(): readonly IJobRequirement[] {
		return this.e.store.job.requirements.filter(r => this.owed.includes(r.id) && (r.state === 'partly' || r.state === 'not_met'));
	}

	/** One task of one step: its own check was the acceptance. */
	isByItself(): boolean {
		const leaves = leafTasks(this.e.store.job);
		return leaves.length <= 1 && leaves.every(t => planSteps(t).length <= 1) && !leaves.some(t => planSteps(t).some(s => countedCases(s).some(c => this.isTriedAgain(t, c))));
	}

	/** The step was taken although this test failed. When the user presses Continue, it is worked on once more. */
	private isTriedAgain(t: IJobTask, c: IJobCase): boolean {
		return this.e.store.job.round > 1 && t.state === 'completed' && t.output === 'change' && (c.how === 'command' || c.how === 'file') && planSteps(t).some(s => s.cases.includes(c) && outcomeOf(lastChecked(s), c.id)?.got === 'fail');
	}

	/** Sets the state of every requirement. True: there are new tasks. */
	async findsWork(): Promise<boolean> {
		const { store } = this.e;
		const { job } = store;
		const done = leafTasks(job).filter(t => t.state === 'completed');
		const byItself = this.isByItself();
		const added = await this.goThroughPoints(done);
		if (byItself || done.length <= this.finished) {
			this.round ??= added.length ? new Set(added) : undefined;
			this.fromTasks();
			return added.length > 0;
		}
		const isFirstLook = this.finished < 0;
		this.finished = done.length;
		store.add({ e: 'phase', phase: 'accepting' });
		const { failed, none } = await this.runAgain(done);
		const broken = this.withoutWrongTests(await this.withoutOutdated(failed));
		this.notPassed = new Set([...broken.map(b => b.c), ...none].map(nameOf));
		const reply = await this.review(broken.map(b => b.c));
		if (this.e.token.isCancellationRequested) {
			// nobody looked at all of it: Continue does
			return false;
		}
		const isFirst = !this.round;
		const touched = new Set(job.tasks.filter(t => this.round?.has(t.id)).flatMap(t => t.serves));
		this.keepVerdicts(reply?.requirements.filter(r => isFirstLook || touched.has(r.id)));
		// (whoever was to repair it could not, or waits for something: nobody is sent the same way once more. And what never passed was tried when its step was done: only Continue sends somebody for it)
		const repair = isFirst ? broken.filter(b => (this.e.checks.workedOnce(b.c) || this.isTriedAgain(b.t, b.c)) && !leafTasks(job).some(t => isRepairOf(t, b) && t.state !== 'completed')) : [];
		this.left.clear();
		broken.filter(b => !repair.includes(b)).forEach(b => b.t.serves.forEach(r => this.stays(r, b.c.covers || b.c.what)));
		this.points.open().forEach(p => this.stays(this.nearest(p.point), `${oneLine(p.point, 140)} (${oneLine(p.why)})`));
		// (what a task brings that waits for the user, or that failed, is open with that task: nobody else does it meanwhile)
		const waits = (id: string) => leafTasks(job).some(t => t.serves.includes(id) && t.state !== 'completed' && !isNotNeeded(t));
		const lacking = (reply?.requirements ?? []).filter(r => r.state !== 'met' && r.missing && !waits(r.id));
		const told = onlyTold(job).map(r => r.id);
		const toSay = lacking.filter(r => r.told && told.includes(r.id));
		this.owed = toSay.map(r => r.id);
		// (often the same is named once more as left out)
		const leftOut = (reply?.leftOut ?? []).filter(l => !toSay.some(r => quotedIn(l.quote, r.quote) || quotedIn(r.quote, l.quote)));
		// (what no words of the user ask for is told with its requirement, and nobody is sent for it)
		const missing = !isFirst ? [] : [
			...lacking.filter(r => !toSay.includes(r) && r.quote).map(r => ({ what: r.missing, quote: r.quote, requirement: r.id })), ...leftOut.map(l => ({ ...l, requirement: undefined }))
		].filter(m => !this.covering(m.what));
		added.push(...inGroups([...groupByMap(repair, sameTest).values()], POINTS_PER_TASK).map(tests => this.addRepair(tests)), ...inGroups(missing, POINTS_PER_TASK).map(points => this.addMissing(points)));
		// (what the user only wants to be told is answered again when all the work is done, once: it may be about this work. After more work the final answer says it)
		added.push(...(isFirst && !added.length ? toSay.map(r => this.addAnswer(r)) : []));
		// what was left out belongs to no verdict: nobody would hear of it
		leftOut.filter(l => { const by = this.covering(l.what); return by ? by.state === 'completed' : !missing.some(m => m.what === l.what) && (isFirstLook || touched.has(this.nearest(l.what) ?? '')); }).forEach(l => this.stays(this.nearest(l.what), l.what));
		reply?.changed.filter(c => !this.covering(c.what) && !missing.some(m => saysIt([...wordsOf(c.what)], wordsOf(m.what)))).forEach(c => this.tell(c));
		this.round ??= added.length ? new Set(added) : undefined;
		this.fromTasks();
		return added.length > 0;
	}

	/** What the work does not do as a long document says becomes tasks, each with the commands that showed it. */
	private async goThroughPoints(done: readonly IJobTask[]): Promise<string[]> {
		const files = [...new Set(done.flatMap(t => t.files.filter(f => f.change !== 'deleted').map(f => f.path)))];
		// (what does the work before what tests it: the last ones may not fit any more)
		const found = await this.points.faults(files.sort((a, b) => Number(isTest(a)) - Number(isTest(b))));
		const groups = found.flatMap(({ document, faults }) => inGroups(faults, POINTS_PER_TASK).map(group => ({ document, group })));
		return groups.map(({ document, group }) => this.addTask({
			title: `Put right: ${titleOf(group.map(f => oneLine(f.point, group.length > 1 ? 70 : 140)))}`, serves: [...new Set(group.map(f => this.nearest(f.point)).filter(r => r !== undefined))],
			why: [
				`The finished work was read against each point of ${document}, and this is not as it says. Look first whether it is so: the words of the document decide.`,
				...group.map(f => `${oneLine(f.point, 80)}\n${f.why}${f.example ? `\n${f.example}` : ''}`)
			].join('\n\n'),
			doneWhen: group.map(f => f.point), changes: ['unknown'], proofs: group.map(f => f.command)
		}));
	}

	/** The verdicts of this look. Where it gave none: the one of before counts, unless its point was worked on since. */
	private keepVerdicts(verdicts: readonly Verdict[] = []): void {
		verdicts.forEach(r => this.said.set(r.id, r));
		for (const [id, v] of this.said) {
			if (!verdicts.includes(v) && v.state !== 'met' && this.covering(v.missing)?.state === 'completed') {
				this.said.delete(id);
			}
		}
	}

	private stays(requirement: string | undefined, what: string): void {
		if (requirement !== undefined) {
			this.left.set(requirement, [...new Set([...this.left.get(requirement) ?? [], what])]);
		}
	}

	/** AI-64: nobody asked for this change. It stays, and the user hears of it. */
	private tell({ what, was }: IReview['changed'][number]): void {
		const id = this.nearest(what);
		if (id !== undefined) {
			this.unasked.set(id, [...new Set([...this.unasked.get(id) ?? [], `${oneLine(what)} (before the work: ${oneLine(was.replace(/^[-+]/gm, ''), 140)})`])]);
		}
	}

	/** The requirement that says most of these words. */
	private nearest(what: string): string | undefined {
		const words = [...wordsOf(what)];
		const shared = (r: IJobRequirement) => { const has = wordsOf([r.title, r.quote ?? '', ...r.doneWhen].join('\n')); return words.filter(w => has.has(w)).length; };
		return this.e.store.job.requirements.filter(r => r.state !== 'dropped').map(r => ({ r, n: shared(r) })).sort((a, b) => b.n - a.n)[0]?.r.id;
	}

	/**
	 * Every test of the finished work, when several tasks changed files, and what a step had left for the end. After the round
	 * of rework: the fast ones, and of the slow ones those that did not pass or that look at what the round touched.
	 */
	private async runAgain(done: readonly IJobTask[]): Promise<{ readonly failed: readonly IBroken[]; readonly none: readonly IJobCase[] }> {
		const { checks, store, token } = this.e;
		const changed = done.filter(t => t.output === 'change' && t.files.length);
		const files = new Set(changed.filter(t => this.round?.has(t.id)).flatMap(t => t.files.map(f => f.path)));
		const isTouched = (t: IJobTask, c: IJobCase) => this.notPassed.has(nameOf(c)) || t.files.some(f => files.has(f.path)) || [...files].some(p => c.command?.includes(basename(p)));
		const of = new Map<IJobCase, IJobTask>();
		const not = new Set<string>();
		for (const t of done) {
			// (the last step of a task leaves out the tests of the steps before it as well)
			const isLeft = (c: IJobCase) => planSteps(t).some(s => isLeftToTheEnd(outcomeOf(currentAttempt(s), c.id)));
			for (const c of planSteps(t).flatMap(countedCases).filter(c => c.how === 'command' || c.how === 'file')) {
				if (!isLeft(c) && !this.isTriedAgain(t, c) && (changed.length < 2 || !changed.includes(t))) {
					continue;
				}
				if (this.round && checks.isSlow(c) && !isTouched(t, c)) {
					not.add(nameOf(c));
				} else {
					of.set(c, t);
				}
			}
		}
		const count = (cases: readonly IJobCase[]) => new Set(cases.map(nameOf)).size;
		const tests = count([...of.keys()]);
		if (not.size) {
			store.add({ e: 'note', text: `${not.size === 1 ? 'One slow test is' : `${not.size} slow tests are`} not run again after the last repairs: ${not.size === 1 ? 'it' : 'they'} passed before, and the repairs changed nothing that belongs to ${not.size === 1 ? 'it' : 'them'}.` });
		}
		if (!tests) {
			return { failed: [], none: [] };
		}
		// (in a long job this takes half an hour in which nothing else is said)
		store.add({ e: 'note', progress: true, text: `The tests of all finished tasks run once more: ${tests}.` });
		const { failed, none, known } = await checks.again([...of.keys()], token, true);
		if (!token.isCancellationRequested) {
			const wrong = count(failed.map(f => f.c));
			const left = !known ? '' : known === 1 ? ' One did not run again: it passed before, and since then AnyAgent saw no change of what it depends on.' : ` ${known} did not run again: they passed before, and since then AnyAgent saw no change of what they depend on.`;
			const without = none.length ? ` ${count(none)} gave no result.` : '';
			store.add({ e: 'note', progress: true, text: `${wrong ? `Of these ${tests} tests, ${wrong} failed.` : `None of these ${tests} tests failed.`}${without}${left}` });
		}
		return { failed: failed.map(({ c, r }) => brokenOf(of.get(c)!, c, r)), none };
	}

	/** What a later task changed on purpose is not broken: the tests that wanted it as it was before are corrected. */
	private async withoutOutdated(broken: readonly IBroken[]): Promise<readonly IBroken[]> {
		const { checks, store, token } = this.e;
		// (a repair is on its way or was there: its own tests decide)
		const fresh = broken.filter(b => !leafTasks(store.job).some(t => isRepairOf(t, b)));
		if (!fresh.length || token.isCancellationRequested) {
			return broken;
		}
		const left = await checks.withoutOutdated(fresh.map(({ c, r }) => ({ c, r })), token);
		return [...broken.filter(b => !fresh.includes(b)), ...left.map(({ c, r }) => brokenOf(fresh.find(b => b.c === c)?.t ?? taskOf(store.job, taskOfId(c.id))!, c, r))];
	}

	/**
	 * A test fails still although its repair was accepted, and what was tested for the same lines there passes: it asks for
	 * something else than the lines do, mostly for a name or a form it had guessed. (Seen in a real run: such a test was
	 * repaired twice for nothing, and then three requirements were told as not finished.)
	 */
	private withoutWrongTests(broken: readonly IBroken[]): IBroken[] {
		const { store } = this.e;
		return broken.filter(b => {
			const repaired = leafTasks(store.job).find(t => isRepairOf(t, b) && t.state === 'completed');
			const own = repaired ? planSteps(repaired).flatMap(countedCases).filter(c => c.how === 'command' || c.how === 'file') : [];
			if (!repaired || !own.length || own.some(c => broken.some(x => x.c === c))) {
				return true;
			}
			store.add({ e: 'case_out', id: b.c.id, why: `${repaired.id} was to repair this, and its own tests for the same lines pass: this test asks for something else` });
			return false;
		});
	}

	private async review(broken: readonly IJobCase[]): Promise<IReview | undefined> {
		const { store, roles, facts, host, known, token } = this.e;
		const { job } = store;
		const paths = [...new Set([...job.tasks.flatMap(t => t.files.map(f => f.path)), ...facts.changedPaths()])];
		// (the files as they were before anybody changed one)
		const start = job.tasks.flatMap(t => t.steps.flatMap(s => s.attempts)).filter(a => a.before !== undefined).sort((a, b) => a.at < b.at ? -1 : 1)[0]?.before;
		const all = start !== undefined && host.points && paths.length ? await host.points.since(start, paths) : [];
		// (AI-43: what nobody knows the author of is shown by itself: nothing of it is put back, no test is asked for because of it)
		const unsure = facts.unsure().filter(u => !all.length || all.some(f => f.path === u.path));
		const isUnsure = (path: string) => unsure.some(u => u.path === path);
		const files = all.filter(f => !isUnsure(f.path));
		const own = paths.filter(p => !isUnsure(p));
		const diff = diffsText(files, DIFF_CHARS);
		const project = own.length ? await host.testsOf(own, token) : undefined;
		const tests = (project?.files ?? []).map(file => ({ file, ran: this.howItRan(file, project!.commands, broken) }));
		let asked = 0;
		const now = diff ? [] : await this.e.checks.asTheyAre(own, DIFF_CHARS, token);
		const reply = await roles.look<IAcceptReply>({
			role: 'verifier', what: COMPARES, system: ACCEPT_PROMPT,
			user: acceptRequest(job, { diff, files: now, unsure, meanwhile: diffsText(all.filter(f => isUnsure(f.path)), DIFF_CHARS), known, tests, differ: this.e.checks.filesThatDiffer() }),
			read: json => readAccept(json, job, asked++ > 0), maxTurns: ACCEPT_TURNS
		}, token);
		if (!reply.value) {
			if (!token.isCancellationRequested) {
				store.add({ e: 'note', text: `The finished work could not be checked against the whole request. ${reply.error ?? ''}`.trim() });
			}
			return undefined;
		}
		// asked for is only what the user, or a document of the request, really says
		const request = [job.request, host.rules ?? '', ...quotable(known).map(k => k.text), ...(reply.seen ?? [])].join('\n');
		return {
			requirements: reply.value.requirements.map(r => r.quote && !quotedIn(r.quote, request) ? { ...r, quote: '' } : r), leftOut: reply.value.leftOut.filter(l => quotedIn(l.quote, request)),
			changed: reply.value.changed.map(c => ({ what: c.what, was: host.mask(c.was), files: files.filter(f => tookOut(c.was, f)).map(f => f.path) })).filter(c => !c.files.every(isTestCode)).map(({ what, was }) => ({ what, was }))
		};
	}

	/** Whether a test of the project ran after the last change, and how it ended: as a test of a task (`broken`: those that fail now), or by the worker. */
	private howItRan(file: string, commands: readonly string[], broken: readonly IJobCase[]): string {
		const name = file.split('/').pop()!;
		const tests = leafTasks(this.e.store.job).filter(t => t.state === 'completed').flatMap(t => planSteps(t).flatMap(s => countedCases(s).map(c => ({ c, r: outcomeOf(currentAttempt(s), c.id) }))))
			.filter(({ c, r }) => c.how === 'command' && r && r.got !== 'not_run' && [name, ...commands].some(x => c.command?.includes(x)));
		if (tests.length) {
			return `ran after the last change (${tests[0].c.command}), ${tests.every(({ c, r }) => r!.got === 'pass' && !broken.includes(c)) ? 'passed' : 'failed'}`;
		}
		const calls = this.e.facts.of();
		const ran = calls.filter(f => f.tool === RUN_COMMAND_TOOL && (f.call.includes(name) || f.text.includes(name))).at(-1);
		if (!ran) {
			return 'not run';
		}
		return `ran ${this.e.facts.changedAfter(ran.no) ? 'before' : 'after'} the last change, ${ran.ok ? 'passed' : 'failed'}`;
	}

	/**
	 * One task for what was broken: nobody knows the causes yet, and often it is one for all. Its tests are the ones that
	 * failed. (Seen in a real run: with new tests, written without knowing them, two repairs were accepted that had not
	 * found what was wrong, a row somebody had left in a file; twice, for minutes.)
	 */
	private addRepair(tests: readonly (readonly IBroken[])[]): string {
		const each = tests.map(([{ t, c, why }]) => `${this.e.checks.workedOnce(c) ? `It worked when ${t.id} was finished and does not any more` : `${t.id} could not do this`}: ${c.what}\n${why.slice(0, 1200)}${c.command ? `\nThe test: ${c.command.slice(0, 1200)}` : ''}`);
		const all = tests.flat();
		return this.addTask({
			title: `Repair: ${titleOf(tests.map(([b]) => b.c.what))}`, why: each.join('\n\n'), serves: [...new Set(all.flatMap(b => b.t.serves))],
			doneWhen: [...new Set(tests.map(([b]) => b.c.covers || b.c.what))], changes: [...new Set(all.flatMap(({ t }) => { const own = t.files.filter(f => !f.unsure).map(f => f.path); return own.length ? own : t.changes; }))], repairs: all[0].t.id, broke: all.map(b => b.c.id)
		});
	}

	/**
	 * What has to be is said in the words of the user, never in the words of the finding: those name the fault. (Seen in a
	 * real run: "the line also counts what was saved otherwise" stood under Expected, so the tests asked for exactly that, and
	 * the fault was built in for good.)
	 */
	private addMissing(points: readonly { readonly what: string; readonly quote: string; readonly requirement?: string }[]): string {
		const wanted = [...new Set(points.map(m => m.quote))];
		return this.addTask({
			title: `Put right: ${titleOf(wanted.map(w => oneLine(w, wanted.length > 1 ? 70 : 140)))}`, serves: [...new Set(points.map(m => m.requirement).filter(r => r !== undefined))],
			why: `The check of the finished work found that this is not as it was asked for. ${FAULTS}\n${points.map(m => `- ${oneLine(m.what)}`).join('\n')}`,
			doneWhen: wanted, changes: ['unknown']
		});
	}

	private addAnswer(v: Verdict): string {
		const r = this.e.store.job.requirements.find(x => x.id === v.id)!;
		return this.addTask({
			title: `Answer again: ${r.title}`, serves: [r.id], doneWhen: r.doneWhen.length ? r.doneWhen : [r.title], changes: [], output: 'answer',
			why: `More was done since this was answered, or the answer was not complete. The check of the finished work found: ${v.missing}\nLook at what is there now and give the whole answer: it takes the place of the earlier one.`
		});
	}

	private addTask(t: Pick<IJobTask, 'title' | 'why' | 'serves' | 'doneWhen' | 'changes' | 'repairs' | 'broke' | 'proofs'> & Partial<Pick<IJobTask, 'output'>>): string {
		const { store } = this.e;
		const id = nextTaskId(store.job);
		store.add({ e: 'task', id, output: 'change', ...t, size: 'small', by: 'acceptance' });
		return id;
	}

	/** The task that names an open point already: one that is not finished, or one this check made for it since the run began. It needs no second one. */
	private covering(what: string): IJobTask | undefined {
		const words = [...wordsOf(what)];
		return !words.length ? undefined : leafTasks(this.e.store.job).filter(t => t.state !== 'completed' || !this.earlier.has(t.id)).find(t => {
			// (several points of one task are several points: a new one is not covered because each of them has a word of it)
			const faults = t.why.includes(FAULTS) ? t.why.slice(t.why.indexOf(FAULTS)).split('\n').slice(1) : [];
			const said = t.by !== 'acceptance' ? t.state === 'completed' ? [] : [[t.title, ...t.doneWhen].join('\n')] : faults.length ? faults : t.doneWhen.length > 1 ? t.doneWhen : [[t.title, ...t.doneWhen].join('\n')];
			return said.map(wordsOf).some(has => saysIt(words, has));
		});
	}

	/** A requirement whose tasks are not all done is not met, whatever anybody says (stateEvents() says so already). */
	private fromTasks(): void {
		const { job } = this.e.store;
		const byItself = this.isByItself();
		for (const r of job.requirements) {
			const mine = job.tasks.filter(t => t.serves.includes(r.id));
			if (r.state !== 'dropped' && mine.every(t => t.state === 'completed' || t.state === 'cancelled') && mine.some(t => t.state === 'completed')) {
				const said = this.said.get(r.id);
				const left = [...new Set([...this.left.get(r.id) ?? [], ...mine.flatMap(t => this.neverPassed(t, said))])];
				const unasked = this.unasked.get(r.id);
				this.set(r, left.length && said?.state !== 'not_met' ? 'partly' : said?.state ?? 'met', inOneLine([...left, said?.missing ?? ''].filter(x => x)),
					unasked ? UNASKED + inOneLine(unasked) : said ? said.untested && !mine.some(wasRun) ? `Not tried by running it: ${said.untested}` : undefined : byItself ? undefined : NOT_REVIEWED);
			}
		}
	}

	/** AI-64: a step was taken although this failed: it had been sent back often enough, or the Judge found that what was asked for is there. */
	private neverPassed(t: IJobTask, said: Verdict | undefined): string[] {
		return t.output !== 'change' ? [] : planSteps(t).flatMap(s => {
			const last = lastChecked(s);
			return countedCases(s).filter(c => outcomeOf(last, c.id)?.got === 'fail' && (c.how === 'command' || c.how === 'file' || (last!.judgment?.by !== 'judge' && said?.state !== 'met'))).map(c => c.covers || c.what);
		});
	}

	private set(r: IJobRequirement, state: RequirementState, missing?: string, why?: string): void {
		if (r.state !== state || r.missing !== (missing || undefined) || r.why !== why) {
			this.e.store.add({ e: 'req_state', id: r.id, state, ...(missing ? { missing } : {}), ...(why ? { why } : {}) });
		}
	}
}
