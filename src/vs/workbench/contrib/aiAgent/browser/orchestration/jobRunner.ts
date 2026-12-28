/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { DeferredPromise } from '../../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { isWindows } from '../../../../../base/common/platform.js';
import { AgentStopReason, describeStopReason, IAgentLoopResult } from '../../common/agentLoop.js';
import { WrapUpLimit } from '../../common/agentLongRun.js';
import { errorAsReason } from '../../common/writtenCalls.js';
import { JobFacts } from '../../common/orchestration/jobFacts.js';
import { withPlans } from '../../common/orchestration/howCalled.js';
import { checkIntake, conditionsDue, fallbackIntake, IIntake, intakeEvents, isPlannedIn, limitsOfUser, needEvents, nextTasks, readIntake, stateEvents } from '../../common/orchestration/jobGraph.js';
import { childrenOf, currentPlan, IJobTask, isEnded, JobEnd, JobStore, leafTasks, planSteps, SECOND_ROUND, SILENT, taskOf } from '../../common/orchestration/jobModel.js';
import { conditionRequest, IJobSource, intakeRequest, quotable, readCondition, termsOf } from '../../common/orchestration/jobPrompts.js';
import { isNotNeeded, openPoints } from '../../common/orchestration/jobText.js';
import { CONDITION_PROMPT, INTAKE_PROMPT } from '../../common/orchestration/rolePrompts.js';
import { Acceptance } from './acceptance.js';
import { FinalAnswer } from './finalAnswer.js';
import { JobBudget } from './jobBudget.js';
import { IJobHost, IJobResult, RunJob } from './jobHost.js';
import { SlottedTransport } from './modelSlots.js';
import { RoleCalls } from './roleCalls.js';
import { IJobEngine, TaskWorker, WorkStart } from './taskWorker.js';
import { Verification } from './verification.js';
import { WriteGate } from './writeGate.js';

/*
 * AI-07: runs a whole job: the plan, the tasks (several at the same time where nothing stands against it), the check of
 * everything at the end, and the answer. Who may start when is decided by jobGraph.ts from the needs of the tasks; how
 * one task is done, checked and judged is taskWorker.ts.
 */

/** Requests at once: a worker sends one at a time, and the checks (up to three calls for one step) go beside it. */
const SPARE_REQUESTS = 3;

/** The events after which another task may be able to start while the running ones go on. */
const NEWS = new Set(['artifact', 'result', 'reply', 'start_now']);

export const runJob: RunJob = async (host, store, token) => {
	const runner = new JobRunner(host, store, token);
	try {
		return await runner.run();
	} finally {
		runner.dispose();
	}
};

class JobRunner extends Disposable implements IJobEngine {
	readonly roles: RoleCalls;
	readonly checks: Verification;
	readonly facts = new JobFacts(isWindows, () => this.host.folders?.() ?? [], (task, path) => isPlannedIn(taskOf(this.store.job, task), path));
	readonly budget: JobBudget;
	readonly gate = new WriteGate();
	readonly transport: SlottedTransport;
	known: readonly IJobSource[] = [];
	/** Stops every worker and every role call: Stop of the user, a limit, a model that cannot be used. */
	private readonly cts: CancellationTokenSource;
	private answer: { readonly value: unknown } | undefined;
	private stopped: { readonly reason: AgentStopReason; readonly error?: string; readonly unreachable?: boolean } | undefined;
	private calls: number;
	/** The calls and the notes of the rounds before. */
	private readonly callsBefore: number;
	private readonly notesBefore: number;
	private readonly loopNotices = new Set<string>();
	/** A worker was asked for its result early, because this limit of the user was near. */
	private nearLimit: WrapUpLimit | undefined;
	private readonly running = new Map<string, Promise<void>>();
	/** Those of them the user started when every place was taken: they have a place of their own until they end. */
	private readonly extra = new Set<string>();
	/** How the worker of a task begins, when it is not simply the first or the next time. */
	private readonly starts = new Map<string, WorkStart>();
	/** The tasks that had their second round. */
	private readonly takenUp = new Set<string>();
	readonly toldOfUnsure = new Set<string>();
	readonly toldGone = new Set<string>();
	private news = new DeferredPromise<void>();

	constructor(readonly host: IJobHost, readonly store: JobStore, private readonly userToken: CancellationToken) {
		super();
		this.cts = this._register(new CancellationTokenSource(userToken));
		this.transport = new SlottedTransport(host.transport, host.options.maxWorkers + SPARE_REQUESTS);
		this.budget = new JobBudget(host.limits);
		this.roles = new RoleCalls(host, store, this.budget, this.transport);
		this.checks = new Verification(this);
		// (the numbers go on over the rounds: a number is one call of the whole job)
		this.callsBefore = this.calls = Math.max(0, ...store.job.tasks.flatMap(t => t.steps.flatMap(s => s.attempts.flatMap(a => a.actions.map(x => x.no)))));
		this.notesBefore = store.job.notes.length;
		this._register(store.onDidAdd(ev => {
			if (NEWS.has(ev.e)) {
				const news = this.news;
				this.news = new DeferredPromise<void>();
				void news.complete();
			}
		}));
	}

	single(): boolean {
		return this.store.job.tasks.length === 1;
	}

	get token(): CancellationToken {
		return this.cts.token;
	}

	setAnswer(value: unknown): void {
		this.answer = { value };
	}

	told(notices: readonly string[], nearLimit?: WrapUpLimit): void {
		notices.forEach(n => this.loopNotices.add(n));
		this.nearLimit ??= nearLimit;
	}

	nextCall(): number {
		return ++this.calls;
	}

	stop(reason: AgentStopReason, error?: string, unreachable?: boolean): void {
		if (!this.stopped) {
			this.stopped = { reason, ...(error ? { error: this.host.mask(error) } : {}), ...(unreachable ? { unreachable } : {}) };
			this.cts.cancel();
		}
	}

	async run(): Promise<IJobResult> {
		const { host, store } = this;
		const { job } = store;
		const goesOn = job.tasks.length > 0;
		store.add({ e: 'start', id: job.id, round: goesOn ? job.round + 1 : 1, request: host.request, model: host.provider.model, ...(host.asked ? { asked: host.asked } : {}) });
		if (host.ownRules) {
			store.add({ e: 'own_rules', text: host.ownRules });
		}
		if (host.notGoingOn) {
			store.add({ e: 'note', text: host.notGoingOn });
		}
		let text = '';
		try {
			this.known = await host.gather(this.cts.token).catch(() => []);
			if (goesOn) {
				this.facts.earlier(job, tool => host.readTools.some(t => t.name === tool));
				this.takeUp();
			} else {
				await this.plan();
			}
			await this.work();
			const acceptance = new Acceptance(this);
			do {
				// (a task of one step was accepted with its own check: this costs nothing, so it is said also at a limit)
				while (this.answered() || (acceptance.isByItself() || !this.ends()) && await acceptance.findsWork()) {
					await this.work();
				}
				this.ends();
				text = await new FinalAnswer(this, acceptance.leftToTheAnswer()).give(this.stopReason());
				// (the user may answer a question while the end is written)
			} while (this.answered());
		} catch (err) {
			// a defect of the engine: the run ends, and what is done stays
			this.stop('error', err instanceof Error ? err.message : String(err));
			store.add({ e: 'note', text: `The run stopped because of an error in AnyAgent: ${err instanceof Error ? err.stack ?? err.message : String(err)}` });
			await Promise.all(this.running.values());
		} finally {
			await this.checks.end();
		}
		return this.result(text);
	}

	spent(): boolean {
		const limit = this.budget.reached();
		if (limit === 'token_budget' || limit === 'timeout') {
			this.stop(limit);
		}
		return !!this.stopped;
	}

	/** The user answered, and the task that asked did not go on yet. */
	private answered(): boolean {
		return !this.stopped && !this.userToken.isCancellationRequested && !this.budget.reached() && this.store.job.tasks.some(t => t.blocker?.kind === 'user' && !this.asksUser(t));
	}

	ends(): boolean {
		if (this.stopped || this.userToken.isCancellationRequested) {
			return true;
		}
		const limit = this.budget.reached();
		// (the last model turn the user allows has begun: whoever has it finishes it, and what it reports is still checked)
		if (limit && (limit !== 'max_steps' || !this.running.size)) {
			this.stop(limit);
		}
		return !!limit;
	}

	/** Why the work ended before it was finished; undefined: it ended by itself. */
	private stopReason(): AgentStopReason | undefined {
		const { job } = this.store;
		const reason = this.userToken.isCancellationRequested ? 'cancelled' : this.stopped?.reason;
		// (one task that was finished and tested with the last turn, or the last tokens, the user allows)
		const finished = this.single() && job.tasks[0].state === 'completed' && job.requirements.every(r => r.state !== 'open');
		return finished && (reason === 'max_steps' || reason === 'token_budget' || reason === 'timeout') ? undefined : reason;
	}

	// ----- the plan -----

	private async plan(): Promise<void> {
		const { host, store } = this;
		store.add({ e: 'phase', phase: 'planning' });
		let last: ReturnType<typeof checkIntake> | undefined;
		const reply = await this.roles.ask<IIntake>({
			role: 'planner', what: 'plan the job', system: INTAKE_PROMPT,
			user: intakeRequest({ request: host.request, rules: host.rules, context: host.context, known: this.known, language: host.language }),
			read: json => {
				const said = [host.rules ?? '', ...quotable(this.known).map(k => `${k.name}\n${k.text}`)].join('\n');
				const read = readIntake(json);
				// (a model sometimes takes a sentence about AnyAgent as if the user had set that limit)
				const constraints = limitsOfUser(read.constraints, termsOf(this.known), [host.request, host.context ?? '', said].join('\n'));
				last = checkIntake({ ...read, constraints }, host.request, said);
				return last.problems.length ? last.problems.join('\n') : last.intake;
			}
		}, this.cts.token);
		if (this.ends()) {
			return;
		}
		if (reply.failed) {
			// (the model gave no answer at all: Continue asks for the plan again)
			this.stop('error', reply.error, reply.unreachable);
			return;
		}
		if (!reply.value) {
			store.add({ e: 'note', text: `The request could not be split into tasks, so it is one task. ${reply.error ?? ''}`.trim() });
		}
		last?.notes.forEach(text => store.add({ e: 'note', text }));
		const intake = reply.value ?? fallbackIntake(host.request);
		const tasks = await withPlans(intake.tasks, f => host.readFile(f, this.cts.token));
		if (!this.ends()) {
			intakeEvents({ ...intake, tasks }).forEach(ev => store.add(ev));
		}
	}

	/** Continue: what is done or was not needed stays; the rest is opened again (what it needs follows from the graph). */
	private takeUp(): void {
		const { store } = this;
		const { job } = store;
		for (const t of job.tasks) {
			if (t.state === 'completed' || isNotNeeded(t)) {
				continue;
			}
			// (it waits for the answer as before, also when the job was stopped meanwhile)
			const asks = this.asksUser(t);
			if (t.blocker && !asks) {
				store.add({ e: 'unblocked', task: t.id, why: 'Taken up again' });
			}
			if (!asks && !childrenOf(job, t.id).length) {
				this.starts.set(t.id, t.state === 'failed' ? 'again' : t.steps.length ? 'resume' : 'first');
			}
			if (isEnded(t)) {
				store.add({ e: 'task_state', task: t.id, state: 'draft', why: 'Taken up again' });
			}
		}
	}

	/** It waits for an answer of the user that is not there yet. */
	private asksUser(t: IJobTask): boolean {
		return t.blocker?.kind === 'user' && this.store.job.questions.find(q => q.id === t.blocker!.question)?.answer === undefined;
	}

	/** It, a part of it, or a task it waits for asks the user. */
	private waitsForUser(t: IJobTask, seen = new Set<string>()): boolean {
		const { job } = this.store;
		seen.add(t.id);
		return this.asksUser(t) || [...t.needs.filter(n => n.state === 'open').map(n => taskOf(job, n.on)), ...childrenOf(job, t.id)]
			.some(o => !!o && !isEnded(o) && !seen.has(o.id) && this.waitsForUser(o, seen));
	}

	// ----- the work -----

	private async work(): Promise<void> {
		const { store, host } = this;
		store.add({ e: 'phase', phase: 'working' });
		for (; ;) {
			const news = this.news.p;
			if (!this.ends()) {
				await this.askConditions();
				this.refresh();
				for (const t of nextTasks(store.job, new Set(this.running.keys()), host.options.maxWorkers, this.extra.size)) {
					this.begin(t);
				}
				this.refresh();
			}
			if (this.running.size) {
				await Promise.race([...this.running.values(), news]);
			} else if (this.ends() || !this.secondRound()) {
				break;
			}
		}
		this.close();
	}

	private begin(t: IJobTask): void {
		const { maxWorkers } = this.host.options;
		if (this.running.size >= maxWorkers + this.extra.size) {
			this.extra.add(t.id);
			this.transport.addSlots(1);
			this.store.add({
				e: 'task_state', task: t.id, state: t.size === 'large' && !currentPlan(t) ? 'analyzing' : 'running',
				why: `You started it beside the others: until it ends, up to ${maxWorkers + this.extra.size} tasks are worked on at the same time, then ${maxWorkers + this.extra.size - 1} again`
			});
		}
		const start = this.starts.get(t.id) ?? (childrenOf(this.store.job, t.id).length ? 'join' : t.steps.length ? 'resume' : 'first');
		this.starts.delete(t.id);
		this.running.set(t.id, new TaskWorker(this, t, start).run(this.cts.token).catch(err => {
			this.store.add({ e: 'task_state', task: t.id, state: 'failed', why: `An error in AnyAgent: ${err instanceof Error ? err.message : String(err)}` });
		}).finally(() => {
			this.running.delete(t.id);
			if (this.extra.delete(t.id)) {
				this.transport.addSlots(-1);
			}
		}));
	}

	/** Brings needs and states up to date: answers of the user, results that are there, parts that are done. */
	private refresh(): void {
		const { store } = this;
		const { job } = store;
		for (const t of job.tasks) {
			if (t.blocker?.kind === 'user' && !this.asksUser(t)) {
				store.add({ e: 'unblocked', task: t.id, why: 'The user answered' });
				this.starts.set(t.id, 'resume');
			} else if (t.blocker && t.startNow) {
				// (its last try, when nothing else can run, is still to come)
				store.add({ e: 'unblocked', task: t.id, why: 'You started it: it is tried again in another way' });
				this.starts.set(t.id, 'again');
			}
		}
		needEvents(job).forEach(ev => store.add(ev));
		stateEvents(job, new Set(this.running.keys()), this.host.options.maxWorkers, this.extra.size).forEach(ev => store.add(ev));
	}

	/** "Only when ...": the other task is done, now its result says whether this one is needed. */
	private async askConditions(): Promise<void> {
		for (const { task, need } of conditionsDue(this.store.job)) {
			const reply = await this.roles.ask<{ readonly holds?: boolean; readonly why: string }>({
				role: 'judge', what: 'decide a condition', task: task.id, system: CONDITION_PROMPT, user: conditionRequest(need, taskOf(this.store.job, need.on)!, this.host.language), read: readCondition
			}, this.cts.token);
			if (reply.failed) {
				this.stop('error', reply.error, reply.unreachable);
			}
			if (this.ends()) {
				return;
			}
			const holds = reply.value?.holds ?? true;
			if (reply.value?.holds === undefined) {
				// (rather do the work than leave it out, and say so)
				this.store.add({ e: 'note', text: `"${task.title}" is only needed ${need.when ? `if ${need.when}` : 'on a condition'}. Nobody could tell whether that is so, so it is done. ${reply.value?.why || reply.error || ''}`.trim() });
			}
			this.store.add({ e: 'need', task: task.id, on: need.on, kind: need.kind, what: need.what, when: need.when, state: holds ? 'met' : 'not_met', why: reply.value?.why || reply.error });
		}
	}

	/** Nothing else can run: every task that was set aside is tried once more in another way. */
	private secondRound(): boolean {
		const { store } = this;
		let any = false;
		for (const t of leafTasks(store.job)) {
			if (t.state === 'blocked' && t.blocker && t.blocker.kind !== 'user' && !this.takenUp.has(t.id)) {
				this.takenUp.add(t.id);
				this.starts.set(t.id, 'again');
				store.add({ e: 'unblocked', task: t.id, why: SECOND_ROUND });
				any = true;
			}
		}
		return any;
	}

	/** The work ended: what is still open gets the state it really has. */
	private close(): void {
		const { store } = this;
		const reason = this.stopReason();
		for (const t of store.job.tasks) {
			if (isEnded(t) || (!reason && this.waitsForUser(t))) {
				continue;
			}
			if (reason) {
				store.add({ e: 'task_state', task: t.id, state: 'cancelled', why: describeStopReason(reason, errorAsReason(this.stopped?.error)) });
			} else {
				store.add({ e: 'task_state', task: t.id, state: 'failed', why: t.blocker?.what ?? t.stateWhy ?? 'It could not be finished' });
			}
		}
	}

	// ----- the end -----

	private result(finalText: string): IJobResult {
		const { store } = this;
		const { job } = store;
		const reason = this.stopReason();
		const open = openPoints(job);
		const state: JobEnd = reason === 'error' ? 'error' : reason ? 'stopped' : open.length ? 'not_done' : 'done';
		store.add({ e: 'end', state, ...(reason ? { why: describeStopReason(reason, errorAsReason(this.stopped?.error)) } : open.length ? { why: open[0] } : {}) });
		const only = this.single() ? job.tasks[0] : undefined;
		const lastJudged = only && planSteps(only).at(-1)?.attempts.at(-1);
		const use = this.budget.total();
		const loop: IAgentLoopResult = {
			finalText,
			stopReason: reason ?? (state === 'not_done' ? 'no_progress' : 'done'),
			steps: use.turns, toolCalls: this.calls - this.callsBefore,
			usage: use.usage, usageByModel: use.byModel,
			// (those of the rounds before were told then)
			notices: [...this.loopNotices, ...job.notes.slice(this.notesBefore).map(n => n.text)],
			...(this.nearLimit ? { wrappedUp: this.nearLimit } : {}),
			...(this.stopped?.error ? { error: this.stopped.error } : {}),
			...(this.stopped?.unreachable ? { unreachable: true } : {}),
			...(state !== 'done' ? { progress: { recent: this.host.mask(job.goal) } } : {})
		};
		return {
			...loop, job, open,
			...(only?.state === 'failed' && lastJudged?.report?.text === SILENT ? { emptyAnswer: true } : {}),
			...(only?.state === 'failed' && lastJudged?.report?.by === 'blocked' ? { notReached: lastJudged.report.text } : {}),
			...(this.answer ? { answer: this.answer.value } : {})
		};
	}
}
