/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { tookOut } from '../../common/orchestration/checkText.js';
import { diffsText } from '../../common/orchestration/jobFacts.js';
import { RUN_COMMAND_TOOL } from '../../common/codingTools.js';
import { nextTaskId, quotedIn } from '../../common/orchestration/jobGraph.js';
import { countedCases, IJobCase, IJobRequirement, IJobTask, leafTasks, planSteps, RequirementState } from '../../common/orchestration/jobModel.js';
import { acceptRequest, IAcceptReply, readAccept } from '../../common/orchestration/jobPrompts.js';
import { ACCEPT_PROMPT } from '../../common/orchestration/rolePrompts.js';
import { wordsOf } from '../../common/orchestration/textParts.js';
import { IJobEngine } from './taskWorker.js';

/*
 * AI-07: is everything the user asked for really there? Asked when no task can go on any more:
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
/** Rounds in which broken tests are repaired: two results that need the opposite would break each other for ever. */
const MOST_REPAIRS = 2;

interface IReview extends Omit<IAcceptReply, 'changed'> {
	readonly changed: readonly { readonly what: string; readonly was: string; readonly files: readonly string[] }[];
}

export class Acceptance {
	/** Tasks finished when it was asked the last time: a round that finished nothing new is the last one. */
	private finished = -1;
	private repairs = 0;
	/** Open points of the round before, and the rounds in a row that did not bring them down: then it goes on no more. */
	private open = Infinity;
	private notFewer = 0;
	/** The tasks that put back what nobody asked to change, until their result is looked at. */
	private readonly undos = new Set<string>();
	/** What was repaired and is broken again, by requirement: it stays open. */
	private readonly left = new Map<string, string>();

	constructor(private readonly e: IJobEngine) { }

	/** Sets the state of every requirement. True: there are new tasks. */
	async findsWork(): Promise<boolean> {
		const { store } = this.e;
		const { job } = store;
		const leaves = leafTasks(job);
		const done = leaves.filter(t => t.state === 'completed');
		if (leaves.length <= 1 && leaves.every(t => planSteps(t).length <= 1)) {
			// one step: its own check was the acceptance
			this.fromTasks();
			return false;
		}
		if (done.length <= this.finished) {
			this.fromTasks();
			return false;
		}
		this.finished = done.length;
		store.add({ e: 'phase', phase: 'accepting' });
		const broken = await this.withoutHarm(done);
		const reply = await this.review();
		if (this.e.token.isCancellationRequested) {
			this.fromTasks();
			return false;
		}
		const missing = [...(reply?.requirements ?? []).filter(r => r.state !== 'met' && r.missing).map(r => ({ what: r.missing, requirement: r.id })), ...(reply?.leftOut ?? [])];
		const again = broken.length > 0 && ++this.repairs > MOST_REPAIRS;
		this.left.clear();
		if (again) {
			broken.forEach(b => b.t.serves.forEach(r => this.left.set(r, b.c.covers || b.c.what)));
		}
		const points = [...missing.filter(m => !this.covered(m.what)).map(m => () => this.addMissing(m)), ...(reply?.changed ?? []).filter(c => !this.covered(c.what)).map(c => () => this.addUndo(c))];
		this.notFewer = points.length < this.open ? 0 : this.notFewer + 1;
		this.open = points.length;
		const added = [...(again ? [] : broken.map(b => this.addRepair(b.t, b.c, b.why))), ...(this.notFewer > 1 ? [] : points.map(add => add()))];
		this.fromTasks(reply);
		return added.length > 0;
	}

	/** Every test of the finished work, when several tasks changed files. */
	private async runAgain(done: readonly IJobTask[]): Promise<{ t: IJobTask; c: IJobCase; why: string }[]> {
		const changed = done.filter(t => t.output === 'change' && t.files.length);
		if (changed.length < 2) {
			return [];
		}
		const of = new Map<IJobCase, IJobTask>();
		changed.forEach(t => planSteps(t).flatMap(countedCases).filter(c => c.how === 'command' || c.how === 'file').forEach(c => of.set(c, t)));
		return (await this.e.checks.again([...of.keys()], this.e.token)).map(({ c, r }) => ({ t: of.get(c)!, c, why: [r.why, r.evidence].filter(x => !!x).join('\n') }));
	}

	/**
	 * What does not work any more. A change that was put back, and a test of what the user asked for fails since then: the
	 * change was needed, so it stays, and what the task did is taken back (nothing else touched its files since).
	 */
	private async withoutHarm(done: readonly IJobTask[]): Promise<{ t: IJobTask; c: IJobCase; why: string }[]> {
		const { store, host, token } = this.e;
		let left = done;
		let broken = await this.runAgain(left);
		for (const id of [...this.undos].reverse()) {
			this.undos.delete(id);
			const t = left.find(x => x.id === id);
			const from = t?.steps.flatMap(s => s.attempts).find(a => a.before !== undefined);
			const paths = t?.files.map(f => f.path) ?? [];
			const later = store.job.tasks.some(o => o !== t && o.files.some(f => paths.includes(f.path)) && o.steps.some(s => s.attempts.some(a => from && a.at > from.at)));
			const harm = broken.find(b => b.t !== t);
			if (!t || !from || !harm || later || !paths.length || !host.points || token.isCancellationRequested) {
				continue;
			}
			const problem = await host.points.putBack(from.before!, paths);
			if (problem) {
				store.add({ e: 'note', text: `Not everything could be put back for ${id}: ${problem}` });
			}
			const why = `Taken back: what was asked for needs this change. Without it, this failed: ${harm.c.what}`;
			planSteps(t).flatMap(countedCases).forEach(c => store.add({ e: 'case_out', id: c.id, why }));
			store.add({ e: 'result', task: id, text: why, files: [] });
			left = left.filter(x => x !== t);
			broken = await this.runAgain(left);
		}
		return broken;
	}

	private async review(): Promise<IReview | undefined> {
		const { store, roles, facts, host, known, token } = this.e;
		const { job } = store;
		const paths = [...new Set([...job.tasks.flatMap(t => t.files.map(f => f.path)), ...facts.changedPaths()])];
		// (the files as they were before anybody changed one)
		const start = job.tasks.flatMap(t => t.steps.flatMap(s => s.attempts)).filter(a => a.before !== undefined).sort((a, b) => a.at < b.at ? -1 : 1)[0]?.before;
		const files = start !== undefined && host.points && paths.length ? await host.points.since(start, paths) : [];
		const diff = diffsText(files, DIFF_CHARS);
		const tests = paths.length ? (await host.testsOf(paths, token)).files.map(file => ({ file, ran: this.howItRan(file) })) : [];
		const reply = await roles.look<IAcceptReply>({
			role: 'verifier', what: 'check the finished work against the request', system: ACCEPT_PROMPT,
			user: acceptRequest(job, { diff, known, tests }),
			read: json => readAccept(json, job), maxTurns: ACCEPT_TURNS
		}, token);
		if (!reply.value) {
			if (!token.isCancellationRequested) {
				store.add({ e: 'note', text: `The finished work could not be checked against the whole request. ${reply.error ?? ''}`.trim() });
			}
			return undefined;
		}
		// asked for is only what the user, or a document of the request, really says
		const asked = [job.request, host.rules ?? '', ...known.map(k => k.text), ...(reply.seen ?? [])].join('\n');
		return {
			...reply.value, leftOut: reply.value.leftOut.filter(l => quotedIn(l.quote, asked)),
			changed: reply.value.changed.map(c => ({ what: c.what, was: host.mask(c.was), files: files.filter(f => tookOut(c.was, f)).map(f => f.path) })).filter(c => c.files.length)
		};
	}

	/** Whether a test of the project ran after the last change, and how it ended. */
	private howItRan(file: string): string {
		const name = file.split('/').pop()!;
		const calls = this.e.facts.of();
		const ran = calls.filter(f => f.tool === RUN_COMMAND_TOOL && (f.call.includes(name) || f.text.includes(name))).at(-1);
		if (!ran) {
			return 'not run';
		}
		const late = calls.some(f => f.no > ran.no && f.changed.length);
		return `ran ${late ? 'before' : 'after'} the last change, ${ran.ok ? 'passed' : 'failed'}`;
	}

	private addRepair(t: IJobTask, c: IJobCase, why: string): string {
		return this.addTask({ title: `Repair: ${c.what}`, why: `It worked when ${t.id} was finished and does not any more:\n${why}`.slice(0, 1500), serves: t.serves, doneWhen: [c.covers || c.what], changes: t.files.map(f => f.path), repairs: t.id });
	}

	private addMissing(m: { readonly what: string; readonly quote?: string; readonly requirement?: string }): string {
		// (the words name what is wrong: as a criterion they would ask for the fault itself)
		return this.addTask({
			title: `Put right: ${m.what}`, why: `The check of the finished work found this wrong or missing${m.quote ? `. It was asked for: "${m.quote}"` : ''}`, serves: m.requirement ? [m.requirement] : [],
			doneWhen: [`This was found wrong or missing and is right now, as the request wants it: ${m.what}`], changes: ['unknown']
		});
	}

	private addUndo(c: IReview['changed'][number]): string {
		const id = this.addTask({
			title: `Put back: ${c.what}`, why: `Nobody asked for this change. Before the work it was: ${c.was}`, serves: [], changes: c.files,
			doneWhen: [`This is again as it was before the work, unless what was asked for cannot work without the change: ${c.was}`]
		});
		this.undos.add(id);
		return id;
	}

	private addTask(t: Pick<IJobTask, 'title' | 'why' | 'serves' | 'doneWhen' | 'changes' | 'repairs'>): string {
		const { store } = this.e;
		const id = nextTaskId(store.job);
		store.add({ e: 'task', id, ...t, output: 'change', size: 'small', by: 'acceptance' });
		return id;
	}

	/** An open point needs no second task when one that failed names it already, or one of this check was done for it. */
	private covered(what: string): boolean {
		const words = [...wordsOf(what)];
		// (a.txt is not c.txt, and page 3 is not page 4, however much of the rest is the same)
		const names = words.filter(w => /[\d./_]/.test(w));
		return leafTasks(this.e.store.job).some(t => {
			const has = t.state === 'completed' && t.by !== 'acceptance' ? new Set<string>() : wordsOf([t.title, ...t.doneWhen].join('\n'));
			return names.every(w => has.has(w)) && words.filter(w => has.has(w)).length >= Math.max(1, words.length * SAME_POINT);
		});
	}

	/** A requirement whose tasks are not all done is not met, whatever anybody says (stateEvents() says so already). */
	private fromTasks(reply?: Pick<IAcceptReply, 'requirements'>): void {
		const { job } = this.e.store;
		for (const r of job.requirements) {
			const mine = job.tasks.filter(t => t.serves.includes(r.id));
			if (r.state !== 'dropped' && mine.every(t => t.state === 'completed' || t.state === 'cancelled') && mine.some(t => t.state === 'completed')) {
				const said = reply?.requirements.find(x => x.id === r.id);
				const left = this.left.get(r.id);
				this.set(r, left && said?.state !== 'not_met' ? 'partly' : said?.state ?? 'met', [left, said?.missing].filter(x => x).join('; '), said?.untested ? `Not tried by running it: ${said.untested}` : undefined);
			}
		}
	}

	private set(r: IJobRequirement, state: RequirementState, missing?: string, why?: string): void {
		if (r.state !== state || r.missing !== (missing || undefined) || r.why !== why) {
			this.e.store.add({ e: 'req_state', id: r.id, state, ...(missing ? { missing } : {}), ...(why ? { why } : {}) });
		}
	}
}
