/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { groupByMap } from '../../../../../base/common/collections.js';
import { NOT_REVIEWED } from '../../common/orchestration/answerText.js';
import { tookOut } from '../../common/orchestration/checkText.js';
import { diffsText } from '../../common/orchestration/jobFacts.js';
import { RUN_COMMAND_TOOL } from '../../common/codingTools.js';
import { nextTaskId, quotedIn } from '../../common/orchestration/jobGraph.js';
import { countedCases, currentAttempt, ICaseOutcome, IJobCase, IJobRequirement, IJobTask, leafTasks, outcomeOf, planSteps, RequirementState, taskOf, taskOfId } from '../../common/orchestration/jobModel.js';
import { acceptRequest, IAcceptReply, quotable, readAccept } from '../../common/orchestration/jobPrompts.js';
import { isNotNeeded, onlyTold } from '../../common/orchestration/jobText.js';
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
 * What is missing or has to be put back becomes a new task, and the work goes on, as long as each round finishes
 * something. The same point is not worked on for ever: after that the user is told that it is open.
 */

const ACCEPT_TURNS = 12;
/** What the Verifier gets of the changes at once (it can read the files itself). */
const DIFF_CHARS = 70_000;

/** So many of the words of an open point stand in a task that failed: it is the same point. */
const SAME_POINT = 0.6;
/** (a.txt is not c.txt, and page 3 is not page 4, however much of the rest is the same) */
const saysIt = (words: readonly string[], has: ReadonlySet<string>) => words.every(w => has.has(w) || !/[\d./_]/.test(w)) && words.filter(w => has.has(w)).length >= Math.max(1, words.length * SAME_POINT);
/** Rounds in which broken tests are repaired: two results that need the opposite would break each other for ever. */
const MOST_REPAIRS = 2;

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
	readonly changed: readonly { readonly what: string; readonly was: string; readonly files: readonly string[] }[];
}

/** A test that passed when its task was finished and fails now. */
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
const isRepairOf = (t: IJobTask, b: IBroken) => !!t.broke?.includes(b.c.id);
/** The same test of several tasks (the tests of the project are one of every step) is one matter. */
const sameTest = (b: IBroken) => b.c.command ?? b.c.id;

const NOTHING_BROKEN: { readonly broken: readonly IBroken[]; readonly none: readonly IJobCase[] } = { broken: [], none: [] };

export class Acceptance {
	/** Tasks finished when it was asked the last time: a round that finished nothing new is the last one. */
	private finished = -1;
	private repairs = 0;
	/** Open points of the round before, and the rounds in a row that did not bring them down: then it goes on no more. */
	private open = Infinity;
	private notFewer = 0;
	/** The tasks that put back what nobody asked to change, until their result is looked at. */
	private readonly undos = new Set<string>();
	/** The files somebody was asked to put back: once is enough, else each putting back would be put back in its turn. */
	private readonly undone = new Set<string>();
	/** What stays open whatever the verdict says, by requirement: it was repaired and is broken again, or it was asked for, got its task and is still not there. */
	private readonly left = new Map<string, readonly string[]>();
	/** The newest verdict on each requirement. */
	private readonly said = new Map<string, Verdict>();

	/** What the user only wants to be told and no result says in full, and those of them that were answered again already. */
	private owed: readonly string[] = [];
	private readonly answered = new Set<string>();

	private readonly points: PointCheck;

	constructor(private readonly e: IJobEngine) {
		this.points = new PointCheck(e);
	}

	/** What only the final answer can give now: it is checked for it. */
	leftToTheAnswer(): readonly IJobRequirement[] {
		return this.e.store.job.requirements.filter(r => this.owed.includes(r.id) && (r.state === 'partly' || r.state === 'not_met'));
	}

	/** One task of one step: its own check was the acceptance. */
	isByItself(): boolean {
		const leaves = leafTasks(this.e.store.job);
		return leaves.length <= 1 && leaves.every(t => planSteps(t).length <= 1);
	}

	/** Sets the state of every requirement. True: there are new tasks. */
	async findsWork(): Promise<boolean> {
		const { store } = this.e;
		const { job } = store;
		const done = leafTasks(job).filter(t => t.state === 'completed');
		if (await this.goThroughPoints(done)) {
			return true;
		}
		if (this.isByItself()) {
			this.fromTasks();
			return false;
		}
		if (done.length <= this.finished) {
			this.fromTasks();
			return false;
		}
		this.finished = done.length;
		store.add({ e: 'phase', phase: 'accepting' });
		const all = this.withoutWrongTests(await this.withoutOutdated(await this.withoutHarm(done)));
		// (whoever was to repair it could not, or waits for something: nobody is sent the same way once more)
		const given = all.filter(b => leafTasks(job).some(t => isRepairOf(t, b) && t.state !== 'completed'));
		const broken = all.filter(b => !given.includes(b));
		const reply = await this.review(all.map(b => b.c));
		if (this.e.token.isCancellationRequested) {
			// nobody looked at all of it: Continue does
			return false;
		}
		this.keepVerdicts(reply);
		const again = broken.length > 0 && ++this.repairs > MOST_REPAIRS;
		this.left.clear();
		[...given, ...(again ? broken : [])].forEach(b => b.t.serves.forEach(r => this.stays(r, b.c.covers || b.c.what)));
		this.points.open().forEach(p => this.stays(this.nearest(p.point), `${oneLine(p.point, 140)} (${oneLine(p.why)})`));
		// (what a task brings that waits for the user, or that failed, is open with that task: nobody else does it meanwhile)
		const waits = (id: string) => leafTasks(job).some(t => t.serves.includes(id) && t.state !== 'completed' && !isNotNeeded(t));
		const lacking = (reply?.requirements ?? []).filter(r => r.state !== 'met' && r.missing && !waits(r.id));
		const told = onlyTold(job).map(r => r.id);
		const toSay = lacking.filter(r => r.told && told.includes(r.id));
		this.owed = toSay.map(r => r.id);
		const missing = [
			...lacking.filter(r => !toSay.includes(r)).map(r => ({ what: r.missing, quote: r.quote, requirement: r.id })),
			// (often the same is named once more as left out)
			...(reply?.leftOut ?? []).filter(l => !toSay.some(r => quotedIn(l.quote, r.quote) || quotedIn(r.quote, l.quote))).map(l => ({ ...l, requirement: undefined }))
		].map(m => ({ ...m, by: this.covering(m.what) }));
		// (what is put right anyway is not put back as well: seen in the real program, both named the wrong order of one list)
		const undo = (reply?.changed ?? []).filter(c => !this.covering(c.what) && !c.files.every(f => this.undone.has(f)) && !missing.some(m => saysIt([...wordsOf(c.what)], wordsOf(m.what))));
		const fresh = missing.filter(m => !m.by);
		this.notFewer = fresh.length + undo.length < this.open ? 0 : this.notFewer + 1;
		this.open = fresh.length + undo.length;
		const goesOn = this.notFewer <= 1;
		const added = [
			...(again ? [] : inGroups([...groupByMap(broken, sameTest).values()], POINTS_PER_TASK).map(tests => this.addRepair(tests))),
			...(goesOn ? [...inGroups(fresh, POINTS_PER_TASK).map(points => this.addMissing(points)), ...undo.map(c => this.addUndo(c))] : [])
		];
		// (what the user only wants to be told is answered again when all the work is done, once: it may be about this work)
		added.push(...(added.length ? [] : toSay.filter(r => !this.answered.has(r.id)).map(r => this.addAnswer(r))));
		// what was left out belongs to no verdict: nobody would hear of it
		missing.filter(m => m.requirement === undefined && (m.by ? m.by.state === 'completed' : !goesOn)).forEach(m => this.stays(this.nearest(m.what), m.what));
		this.fromTasks();
		return added.length > 0;
	}

	/** What the work does not do as a long document says becomes tasks, each with the commands that showed it. True: there are some. */
	private async goThroughPoints(done: readonly IJobTask[]): Promise<boolean> {
		const files = [...new Set(done.flatMap(t => t.files.filter(f => f.change !== 'deleted').map(f => f.path)))];
		// (what does the work before what tests it: the last ones may not fit any more)
		const found = await this.points.faults(files.sort((a, b) => Number(isTest(a)) - Number(isTest(b))));
		const groups = found.flatMap(({ document, faults }) => inGroups(faults, POINTS_PER_TASK).map(group => ({ document, group })));
		groups.forEach(({ document, group }) => this.addTask({
			title: `Put right: ${titleOf(group.map(f => oneLine(f.point, group.length > 1 ? 70 : 140)))}`, serves: [...new Set(group.map(f => this.nearest(f.point)).filter(r => r !== undefined))],
			why: [
				`The finished work was read against each point of ${document}, and this is not as it says. Look first whether it is so: the words of the document decide.`,
				...group.map(f => `${oneLine(f.point, 80)}\n${f.why}${f.example ? `\n${f.example}` : ''}`)
			].join('\n\n'),
			doneWhen: group.map(f => f.point), changes: ['unknown'], proofs: group.map(f => f.command)
		}));
		return groups.length > 0;
	}

	/** The verdicts of this look. Where it gave none: the one of before counts, unless its point was worked on since. */
	private keepVerdicts(reply: IReview | undefined): void {
		reply?.requirements.forEach(r => this.said.set(r.id, r));
		for (const [id, v] of this.said) {
			if (!reply?.requirements.includes(v) && v.state !== 'met' && this.covering(v.missing)?.state === 'completed') {
				this.said.delete(id);
			}
		}
	}

	private stays(requirement: string | undefined, what: string): void {
		if (requirement !== undefined) {
			this.left.set(requirement, [...new Set([...this.left.get(requirement) ?? [], what])]);
		}
	}

	/** The requirement that says most of these words. */
	private nearest(what: string): string | undefined {
		const words = [...wordsOf(what)];
		const shared = (r: IJobRequirement) => { const has = wordsOf([r.title, r.quote ?? '', ...r.doneWhen].join('\n')); return words.filter(w => has.has(w)).length; };
		return this.e.store.job.requirements.filter(r => r.state !== 'dropped').map(r => ({ r, n: shared(r) })).sort((a, b) => b.n - a.n)[0]?.r.id;
	}

	/** Every test of the finished work, when several tasks (`least`) changed files. */
	private async runAgain(done: readonly IJobTask[], least = 2): Promise<typeof NOTHING_BROKEN> {
		const changed = done.filter(t => t.output === 'change' && t.files.length);
		if (changed.length < least) {
			return NOTHING_BROKEN;
		}
		const of = new Map<IJobCase, IJobTask>();
		changed.forEach(t => planSteps(t).flatMap(countedCases).filter(c => c.how === 'command' || c.how === 'file').forEach(c => of.set(c, t)));
		if (!of.size) {
			return NOTHING_BROKEN;
		}
		const count = (cases: readonly IJobCase[]) => new Set(cases.map(c => c.command ?? c.id)).size;
		const tests = count([...of.keys()]);
		// (in a long job this takes half an hour in which nothing else is said)
		this.e.store.add({ e: 'note', progress: true, text: `The tests of all finished tasks run once more: ${tests}.` });
		const { failed, none, known } = await this.e.checks.again([...of.keys()], this.e.token, true);
		if (!this.e.token.isCancellationRequested) {
			const wrong = count(failed.map(f => f.c));
			const left = !known ? '' : known === 1 ? ' One did not run again: it passed before, and since then AnyAgent saw no change of what it depends on.' : ` ${known} did not run again: they passed before, and since then AnyAgent saw no change of what they depend on.`;
			const without = none.length ? ` ${count(none)} gave no result.` : '';
			this.e.store.add({ e: 'note', progress: true, text: `${wrong ? `Of these ${tests} tests, ${wrong} failed.` : `None of these ${tests} tests failed.`}${without}${left}` });
		}
		return { broken: failed.map(({ c, r }) => brokenOf(of.get(c)!, c, r)), none };
	}

	/**
	 * What does not work any more. A change that was put back, and a test of what the user asked for fails since then: the
	 * change was needed, so it stays, and what the task did is taken back (nothing else touched its files since).
	 */
	private async withoutHarm(done: readonly IJobTask[]): Promise<readonly IBroken[]> {
		const { store, host, token } = this.e;
		let left = done;
		let { broken } = await this.runAgain(left);
		for (const id of [...this.undos].reverse()) {
			this.undos.delete(id);
			const t = left.find(x => x.id === id);
			const from = t?.steps.flatMap(s => s.attempts).find(a => a.before !== undefined);
			const paths = t?.files.map(f => f.path) ?? [];
			const later = store.job.tasks.some(o => o !== t && o.files.some(f => paths.includes(f.path)) && o.steps.some(s => s.attempts.some(a => from && a.at > from.at)));
			const fails = broken.filter(b => b.t !== t);
			if (!t || !from || !fails.length || later || !paths.length || !host.points || token.isCancellationRequested) {
				continue;
			}
			const now = await host.points.keep(`before the change of ${id} is taken back`);
			// (when AnyAgent ends meanwhile, the work is there again after its next start)
			const over = now === undefined ? undefined : await host.points.tryOut(from.before!, now, paths, host.mask(`the work of "${t.title}"`));
			let problem: string | undefined;
			let after: typeof NOTHING_BROKEN;
			let harm: IBroken | undefined;
			try {
				problem = await host.points.putBack(from.before!, paths);
				after = await this.runAgain(left.filter(x => x !== t), 1);
				// (a test without a result does not show that it passes)
				harm = fails.find(b => !after.broken.some(a => a.c === b.c) && !after.none.includes(b.c));
				if (token.isCancellationRequested || !harm) {
					// it fails for another reason: the change stays put back
					const lost = now === undefined ? 'no copy of it could be kept.' : await host.points.putBack(now, paths);
					if (lost) {
						store.add({ e: 'note', text: `The change of ${id} was taken away for a try, and not all of it could be brought back: ${lost}` });
					}
					continue;
				}
			} catch (err) {
				await (now === undefined ? undefined : host.points.putBack(now, paths));
				throw err;
			} finally {
				await over?.();
			}
			if (problem) {
				store.add({ e: 'note', text: `Not everything could be put back for ${id}: ${problem}` });
			}
			const why = `Taken back: what was asked for needs this change. Without it, this failed: ${harm.c.what}`;
			planSteps(t).flatMap(countedCases).forEach(c => store.add({ e: 'case_out', id: c.id, why }));
			store.add({ e: 'result', task: id, text: why, files: [] });
			left = left.filter(x => x !== t);
			broken = [...after.broken, ...fails.filter(b => after.none.includes(b.c))];
		}
		return broken;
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
			role: 'verifier', what: 'check the finished work against the request', system: ACCEPT_PROMPT,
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
			changed: reply.value.changed.map(c => ({ what: c.what, was: host.mask(c.was), files: files.filter(f => tookOut(c.was, f)).map(f => f.path) })).filter(c => !c.files.every(isTestCode))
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
		const each = tests.map(([{ t, c, why }]) => `It worked when ${t.id} was finished and does not any more: ${c.what}\n${why.slice(0, 1200)}${c.command ? `\nThe test: ${c.command.slice(0, 1200)}` : ''}`);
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
	private addMissing(points: readonly { readonly what: string; readonly quote?: string; readonly requirement?: string }[]): string {
		const { requirements } = this.e.store.job;
		const lines = (id: string | undefined) => requirements.find(r => r.id === id)?.doneWhen.join('; ');
		// (nobody found the words that ask for it: the lines of the plan, and the finding as what it is)
		const wanted = [...new Set(points.map(m => m.quote || `${lines(m.requirement) ?? 'What the request asks for'}. All of it is there, also what was found wrong or missing: ${oneLine(m.what)}`))];
		return this.addTask({
			title: `Put right: ${titleOf(wanted.map(w => oneLine(w, wanted.length > 1 ? 70 : 140)))}`, serves: [...new Set(points.map(m => m.requirement).filter(r => r !== undefined))],
			why: `The check of the finished work found that this is not as it was asked for. ${FAULTS}\n${points.map(m => `- ${oneLine(m.what)}`).join('\n')}`,
			doneWhen: wanted, changes: ['unknown']
		});
	}

	private addAnswer(v: Verdict): string {
		const r = this.e.store.job.requirements.find(x => x.id === v.id)!;
		this.answered.add(r.id);
		return this.addTask({
			title: `Answer again: ${r.title}`, serves: [r.id], doneWhen: r.doneWhen.length ? r.doneWhen : [r.title], changes: [], output: 'answer',
			why: `More was done since this was answered, or the answer was not complete. The check of the finished work found: ${v.missing}\nLook at what is there now and give the whole answer: it takes the place of the earlier one.`
		});
	}

	private addUndo(c: IReview['changed'][number]): string {
		c.files.forEach(f => this.undone.add(f));
		const id = this.addTask({
			title: `Put back: ${c.what}`, why: `Nobody asked for this change. Before the work it was: ${c.was}`, serves: [], changes: c.files,
			doneWhen: [`This is again as it was before the work, unless what was asked for cannot work without the change: ${c.was}`]
		});
		this.undos.add(id);
		return id;
	}

	private addTask(t: Pick<IJobTask, 'title' | 'why' | 'serves' | 'doneWhen' | 'changes' | 'repairs' | 'broke' | 'proofs'> & Partial<Pick<IJobTask, 'output'>>): string {
		const { store } = this.e;
		const id = nextTaskId(store.job);
		store.add({ e: 'task', id, output: 'change', ...t, size: 'small', by: 'acceptance' });
		return id;
	}

	/** The task that names an open point already: one that is not finished, or one this check made for it. It needs no second one. */
	private covering(what: string): IJobTask | undefined {
		const words = [...wordsOf(what)];
		return !words.length ? undefined : leafTasks(this.e.store.job).find(t => {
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
				const left = this.left.get(r.id) ?? [];
				this.set(r, left.length && said?.state !== 'not_met' ? 'partly' : said?.state ?? 'met', inOneLine([...left, said?.missing ?? ''].filter(x => x)),
					said ? said.untested && !mine.some(wasRun) ? `Not tried by running it: ${said.untested}` : undefined : byItself ? undefined : NOT_REVIEWED);
			}
		}
	}

	private set(r: IJobRequirement, state: RequirementState, missing?: string, why?: string): void {
		if (r.state !== state || r.missing !== (missing || undefined) || r.why !== why) {
			this.e.store.add({ e: 'req_state', id: r.id, state, ...(missing ? { missing } : {}), ...(why ? { why } : {}) });
		}
	}
}
