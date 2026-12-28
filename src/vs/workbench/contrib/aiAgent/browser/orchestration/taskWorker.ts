/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { groupByMap } from '../../../../../base/common/collections.js';
import { AgentLoopEvent, AgentStopReason, IAgentLoopResult, IAgentLoopTool, IAgentToolBudget, IAgentToolCall, IAgentToolOutcome } from '../../common/agentLoop.js';
import { WrapUpLimit } from '../../common/agentLongRun.js';
import { parseJsonAnswer } from '../../common/aiAgentConfig.js';
import { withLanguageRule } from '../../common/answerLanguage.js';
import { backgroundIdOf, RUN_COMMAND_TOOL } from '../../common/codingTools.js';
import { isSameFile } from '../../common/fileProgress.js';
import { withDoubt } from '../../common/orchestration/answerText.js';
import { buildsProgram, isTemporary } from '../../common/orchestration/builtProgram.js';
import { aimingTools, aimRules, AIMS, newFindings, NOTE_TOOL, noteTools, quietMessage, withAim } from '../../common/orchestration/aims.js';
import { allowedDecisions, allPassed, allPassedTwice, CONTROL, fallbackJudgment, heldTo, IJudgeReply, judgeProblems, judgmentOf, lookBefore, mayBeSentBack, onlyDoubts, progressOf, ruleJudgment, sentBack, takesAsItIs, testsAgain } from '../../common/orchestration/jobControl.js';
import { callWords, diffsText, IAside, JobFacts } from '../../common/orchestration/jobFacts.js';
import { FailuresAgain } from '../../common/orchestration/failuresAgain.js';
import { newCodeFiles, withPlans } from '../../common/orchestration/howCalled.js';
import { checkSplit, isPlannedIn, mayWaitFor, nextStepId, nextTaskId, splitEvents } from '../../common/orchestration/jobGraph.js';
import { AttemptStart, BlockedKind, childrenOf, countedCases, currentAttempt, currentPlan, currentStep, depthOf, FINISHED_STEPS, IJobAttempt, IJobCase, IJobFile, IJobStep, IJobTask, IJudgment, isEnded, JobStore, leafTasks, outcomeOf, planSteps, ReportBy, SILENT, stepOfId, taskOf, TaskState } from '../../common/orchestration/jobModel.js';
import { IJobSource, judgeRequest, partOfRequest, readJudgeReply } from '../../common/orchestration/jobPrompts.js';
import { DID_NOT_PASS, isNoFault, JUDGE_NAMED } from '../../common/orchestration/jobText.js';
import { SaidNow } from '../../common/orchestration/saidNow.js';
import { JUDGE_PROMPT, WORKER_RULES } from '../../common/orchestration/rolePrompts.js';
import { withoutQuestion } from '../../common/orchestration/testResults.js';
import { inOneLine, paragraphs } from '../../common/orchestration/textParts.js';
import { importedFiles, isOwnCode, notImported, openPlaces, usersOfChanges } from '../../common/orchestration/usedElsewhere.js';
import { notRunHead } from '../../common/notRun.js';
import { someNames } from '../../common/restorePoints.js';
import { RunWatch } from '../../common/sameFailure.js';
import { errorAsReason, isWrittenCallsError } from '../../common/writtenCalls.js';
import { acceptedMessage, acceptedText, answerFirst, blockedArgs, buildFirstMessage, closingMessage, goOnMessage, IOpenCommits, IPlannedStep, isOpenCommit, looksEnded, NOT_BEFORE_PLAN, PLAN_FIRST, PLAN_NOW, planAcceptedMessage, PLANNED_BY_PROGRAM, putBackBeforePlan, readPlan, REPORT_BLOCKED_TOOL, reportWhenDone, resultText, sentBackMessage, SPLIT_TASK_TOOL, stepArgs, stepMessage, SUBMIT_PLAN_TOOL, SUBMIT_STEP_TOOL, taskMessage, workerTools } from '../../common/orchestration/workerText.js';
import { runAgentLoop } from '../agentLoopEngine.js';
import { ILlmTransport } from '../llmProviders/llmHttp.js';
import { JobBudget } from './jobBudget.js';
import { IJobHost, IJobPlace, IJobWorkerHost } from './jobHost.js';
import { newlyGone } from './loneTest.js';
import { RoleCalls } from './roleCalls.js';
import { Verification } from './verification.js';
import { WriteGate } from './writeGate.js';

/*
 * AI-07: works on ONE task until it has ended or has to wait. This is the closed loop of the engine:
 *
 *   the step -> its test cases are fixed before the first change -> the Executor works -> its report -> the cases run
 *   -> a decision (by rule when every case passed, else by the Judge) -> what was decided is done
 *
 * One conversation of the Executor per plan version. The Executor never sees the test cases before one fails, the
 * Verifier never sees what the Executor thinks or claims, and the Judge sees both sides and the facts.
 */

/** What the workers of a job share (made by jobRunner.ts). */
export interface IJobEngine {
	readonly host: IJobHost;
	readonly store: JobStore;
	readonly roles: RoleCalls;
	readonly checks: Verification;
	readonly facts: JobFacts;
	/** AI-43: the changed files nobody knows the author of that the user was told of. */
	readonly toldOfUnsure: Set<string>;
	/** AI-49: the files git ignores that the user was told to be gone (newlyGone). */
	readonly toldGone: Set<string>;
	readonly budget: JobBudget;
	/** Lets a test run while no other task changes anything. */
	readonly gate: WriteGate;
	/** The model access with a place for every request (modelSlots.ts). */
	readonly transport: ILlmTransport;
	/** Stop, a limit, or a model that cannot be used: the same for everybody who works on the job. */
	readonly token: CancellationToken;
	/** The job is one task: its text is the answer the user reads. */
	single(): boolean;
	/** What the request names (tickets, files) and the project: read by the program before the plan. */
	readonly known: readonly IJobSource[];
	/** The answer in the form the card asks for (IJobOptions.answerTool) was accepted. */
	setAnswer(value: unknown): void;
	/** The number of the next tool call in the whole job. */
	nextCall(): number;
	/** Something ends the whole job: a limit the user set, or the model cannot be used. */
	stop(reason: AgentStopReason, error?: string, unreachable?: boolean): void;
	/** What the loop of a worker told the user beside its answer: a limit was near, older steps could not be summarized. */
	told(notices: readonly string[], nearLimit?: WrapUpLimit): void;
	/** Nothing new may begin: Stop, a limit of the user, or a model that cannot be used. */
	ends(): boolean;
	/** No model call can be made any more, also none for a check: the tokens or the time of the user are used up. It stops the job. */
	spent(): boolean;
}

/** first: nobody worked on it; resume: go on with its plan (Continue, the user answered); again: a new way (second round); join: put the results of its parts together. */
export type WorkStart = 'first' | 'resume' | 'again' | 'join';

/** Parts of parts: deeper than this a plan with steps says the same with less overhead. */
const MOST_DEPTH = 2;
const NOTHING_OPEN: IOpenCommits = { own: [], perhaps: [] };
/** AI-43: the words of the note about a file that changed while a command ran. */
const NOT_NAMED = 'a command ran that does not name';
/** What the Judge gets of the changes. */
const DIFF_CHARS = 24_000;
/** So many conversations in a row may end without a plan, a report or a decision. */
const MOST_IDLE = 5;
/** The turns a worker has for its commit or the final answer after everything was accepted. */
const CLOSING_TURNS = 12;

interface IReported {
	readonly by: ReportBy;
	readonly text: string;
	readonly selfTest?: readonly string[];
	readonly problems?: readonly string[];
	/** report_blocked: what kind of help is missing. */
	readonly kind?: BlockedKind;
	/** The answer in the form the card asks for (IJobOptions.answerTool). */
	readonly answer?: { readonly value: unknown };
}

/** A judgment with what the engine needs to carry it out. */
interface IDecided extends Omit<IJudgment, 'at'> {
	/** revise: the reply of the Judge, with the wrong cases and the corrected Expected. */
	readonly reply?: IJudgeReply;
}

/** What goBack could do. */
interface IWentBack {
	readonly files: readonly string[];
	readonly left: readonly string[];
	readonly problem: string | undefined;
}

/** Whether the answer to a look at a command in the background says that it is over. */
const hasEnded = (text: string) => /"exit_code":/.test(text);

/** What an attempt changed is noted at its first change, and then after so long when more files were changed. */
const NOTE_CHANGES_MS = 120_000;

const NOT_AFTER_THE_END = 'Not run: everything is accepted and tested, so nothing is changed any more. Reply with your final text.';


export class TaskWorker {
	private readonly host: IJobHost;
	private readonly store: JobStore;
	private readonly worker: IJobWorkerHost;
	/** The id and number of each call (the loop gives the same object to its events and to invokeTool). */
	private readonly calls = new WeakMap<IAgentToolCall, { readonly id: string; readonly no: number; readonly on: string; readonly n: number; readonly said?: string }>();
	private readonly saying = new SaidNow();
	/** The calls the job has an `action` event of. */
	private readonly listed = new Set<number>();
	private readonly usedIds = new Set<string>();
	/** The task ended, or it waits: no more conversation. */
	private over = false;
	/** The plan in use was given up in this conversation: it ends, the next one begins with a new plan. */
	private leaving = false;
	/** What was decided when the last conversation ended without a word: the next one begins with it. */
	private toSay: string | undefined;
	/** The plan came back once, because it did not say how new code is called. */
	private askedForCalls = false;
	/** The places the worker was told about (openPlaces): each one once. */
	private readonly toldPlaces = new Set<string>();
	/** Why the plan before was given up, and the new way. Until there is a new plan. */
	private givenUp: { readonly why: string; readonly next: string; readonly basis: string } | undefined;
	/** AI-31: commands in the background that were started to find out why, by background_id: the point from before each of them. */
	private readonly lookedFrom = new Map<string, string>();
	/** The whole work is accepted; the Executor only commits or writes the final answer (`final`). */
	private closing: { readonly final: boolean; readonly commit: IOpenCommits; asked: boolean; turns: number } | undefined;
	/** The files it was asked about whether they belong into its commit. */
	private readonly askedToCommit = new Set<string>();
	private planRefused = 0;
	/** Texts that were no answer in the form the card asks for. */
	private unformed = 0;
	/** The name of the loop that runs now: a new conversation counts its turns and tokens from 0 (JobBudget). */
	private loop = '';
	private loops = 0;
	private turns = 0;
	private turnStart = 0;
	/** The newest change, or build of a test, the worker was told about (IOldBuild.no). */
	private readonly toldToBuild = { look: -1, report: -1 };
	/** The files changed in the attempt so far, and since the last check. */
	private changedNow = new Set<string>();
	/** How many of them the job knows already, and when it was told. */
	private noted = { files: 0, at: 0 };
	private changedSinceCheck = false;
	/** AI-44: what fails again and again in the runs of this step. */
	private again: { readonly step: IJobStep; readonly failures: FailuresAgain } | undefined;
	/** AI-53: the turns since something moved: a file of the work, or what the worker knows. `looked`: in this turn something ran that moved nothing. */
	private quiet = { turns: 0, looked: false, told: false };
	/** AI-50: the turn in which it was told that somebody else makes the change it began with. */
	private toldToAnswer: number | undefined;
	/** Files were changed since the worker was reminded that nobody looks before it reports. */
	private newSinceReminder = false;

	constructor(private readonly e: IJobEngine, private readonly task: IJobTask, private start: WorkStart) {
		this.host = e.host;
		this.store = e.store;
		this.worker = e.host.worker(task.id, 'executor');
	}

	/** Never throws. The state of the task says how it ended. */
	async run(token: CancellationToken): Promise<void> {
		try {
			const last = currentPlan(this.task);
			const newest = this.task.steps.flatMap(s => s.attempts).filter(a => a.judgment).sort((a, b) => a.at < b.at ? -1 : 1).at(-1)?.judgment;
			const open = this.start === 'resume' ? currentAttempt(currentStep(this.task))?.judgment : undefined;
			if (this.start === 'again') {
				const judged = newest;
				this.givenUp = { why: judged?.why ?? this.task.stateWhy ?? 'It was set aside', next: judged?.next ?? '', basis: 'The other tasks are finished; this is the second round.' };
			} else if (this.start === 'resume' && last?.by === 'program' && this.makesOwnPlan() && !this.task.steps.some(s => s.attempts.some(a => a.files.length))) {
				// it stopped to ask before there was a real plan
				this.givenUp = { why: 'The work had to wait before there was a plan', next: '', basis: '' };
			} else if (open?.decision === 'replan') {
				// it stopped before there was a new plan: the one of before stays given up
				this.givenUp = this.newWay(open);
			} else if (this.start === 'resume' && last && planSteps(this.task).length && !this.step) {
				// it stopped when everything was accepted: only the end is missing
				const by = currentAttempt(planSteps(this.task).at(-1))?.report?.by;
				await this.close(by === 'text' || by === 'tool');
			}
			for (let idle = 0; !this.over && !token.isCancellationRequested;) {
				if (this.e.ends()) {
					return;
				}
				const before = this.moved();
				await this.converse(token);
				this.start = 'resume';
				idle = this.moved() === before ? idle + 1 : 0;
				if (idle > MOST_IDLE) {
					// (a safety net: the engine sets no limit of its own, so nothing may go round without a plan, a report or a decision)
					this.setState('failed', 'The AI gave neither a plan nor a result, whatever it was told');
					return;
				}
			}
		} finally {
			await this.endLooks();
			await this.noteOpenWork();
			await this.tellOfUnsure().catch(() => undefined);
			this.worker.dispose();
		}
	}

	/** The step the work is at. None while there is no plan, also when the one before was given up. */
	private get step(): IJobStep | undefined {
		return this.givenUp ? undefined : currentStep(this.task);
	}

	private newWay(j: Pick<IJudgment, 'why' | 'next' | 'evidence'>): { readonly why: string; readonly next: string; readonly basis: string } {
		return { why: j.why, next: j.next ?? '', basis: j.evidence.join('; ') };
	}

	/** What a conversation brings the task forward by: plans, attempts, decisions. */
	private moved(): number {
		return this.task.plans.length + this.task.steps.reduce((n, s) => n + s.attempts.reduce((m, a) => m + 1 + (a.judgment ? 1 : 0), 0), 0);
	}

	// ----- the conversation -----

	private async converse(token: CancellationToken): Promise<void> {
		this.leaving = false;
		this.planRefused = 0;
		this.turns = 0;
		this.worker.approachChanged();
		const { budget, transport } = this.e;
		const { loop, options } = this.host;
		const { task } = this;
		const loopName = this.loop = `${task.id}#${++this.loops}`;
		const resumed = this.start === 'resume' && !this.givenUp && task.steps.length > 0;
		const { closing } = this;
		const planned = !!closing || this.takePlanOfTask();
		const state = planned ? 'running' : 'analyzing';
		// (the runner has said it already, with its reason, for a task the user started beside the others)
		if (this.task.state !== state) {
			this.setState(state);
		}
		const single = this.e.single();
		const left = resumed ? this.host.leftAt?.(task.id) : undefined;
		const base = () => {
			const step = this.step;
			// (only while it is about the work that is done now: this is read again when the older steps are folded into notes)
			const said = toSay && attemptNow() === saidOf ? toSay : '';
			return `${this.host.userMessage}\n\n${taskMessage(this.store.job, task, { single, left, gone: this.givenUp })}${step && currentPlan(task)?.by === 'planner' ? `\n\n${stepMessage(task, step)}` : ''}${closing ? `\n\n${this.closingText(closing)}` : said ? `\n\n${said}` : ''}`;
		};
		const attemptNow = () => `${this.step?.id} ${currentAttempt(this.step)?.n}`;
		const { toSay } = this;
		const saidOf = attemptNow();
		this.toSay = undefined;
		if (planned && !closing && toSay === undefined) {
			// (only Continue begins the count of the tries anew: a conversation that ended without a word is no new beginning)
			this.beginAttempt(this.step!, !resumed ? 'first' : this.loops > 1 ? 'more' : 'resume');
		}
		const time = budget.timeLeftMs();
		const answers = [options.answerTool, options.cannotTool];
		const tools: IAgentLoopTool[] = [
			...aimingTools(loop.tools.filter(t => single || !answers.includes(t.name))),
			...noteTools(), ...workerTools({ plans: !planned, again: !!this.givenUp, maySplit: depthOf(this.store.job, task.id) < MOST_DEPTH, steps: !planned || currentPlan(task)?.by === 'planner', cannotTool: single && !!options.cannotTool })
		];
		const long = loop.longRun;
		const result = await runAgentLoop(transport, {
			...loop,
			provider: this.host.provider,
			systemPrompt: `${loop.systemPrompt}\n\n${single && options.cannotTool ? WORKER_RULES.replaceAll(REPORT_BLOCKED_TOOL, options.cannotTool) : WORKER_RULES}${aimRules()}`,
			userMessage: base(),
			tools,
			maxSteps: budget.stepLimitFor(loopName),
			...(time !== undefined ? { timeLimitMs: time } : {}),
			// (read when the older steps are folded into notes: the step the work is at then)
			...(long ? { longRun: { ...long, get baseUserMessage() { return base(); } } } : {})
		}, {
			invokeTool: (call, t, b) => this.invoke(call, t, b),
			onAnswer: async (text, _budget, t) => ({ retry: this.inLanguage(await this.answered(text, t)) }),
			onTurnEnd: (_turn, t) => this.turnEnded(t),
			stepLimit: () => budget.stepLimitFor(loopName),
			tokenLimit: () => budget.tokenLimitFor(loopName),
			takeToolExchanges: this.worker.takeToolExchanges,
			maskSaved: this.worker.maskSaved,
			// (the engine itself looks at repeated calls, after every turn; the host only learns what the model still has)
			noProgress: { repeated: () => undefined, restart: () => { }, bind: holds => this.worker.bind(holds) },
			onStepDone: this.host.onProgress ? state => this.host.onProgress!(task.id, () => {
				const p = state().progress;
				return [p.notes, p.recentSaved ?? p.recent].filter(x => !!x).join('\n\n');
			}) : undefined,
			onEvent: ev => this.onEvent(ev),
			onWriting: reply => this.worker.onWriting?.(reply, this.place())
		}, token);
		this.e.told(result.notices, result.wrappedUp);
		await this.ended(result, token);
	}

	/** The loop is over: by our own decision, or by itself. */
	private async ended(result: IAgentLoopResult, token: CancellationToken): Promise<void> {
		if (this.over || this.leaving || token.isCancellationRequested) {
			return;
		}
		if (this.closing && isWrittenCallsError(result.error)) {
			// (the work itself is accepted: only its last words did not come)
			this.store.add({ e: 'note', text: `The last words about "${this.task.title}" did not come: ${errorAsReason(result.error)}` });
			await this.finish();
			return;
		}
		if (result.stopReason !== 'done') {
			this.over = true;
			if (result.stopReason !== 'max_steps') {
				this.e.stop(result.stopReason, result.error, result.unreachable);
			}
			// (else another task may still have the last turn the user allows: the job stops when nobody works any more)
			return;
		}
		if (this.closing) {
			await this.finish(result.finalText);
			return;
		}
		// it said nothing twice: what there is gets checked, and the work goes on in a new conversation
		if (this.step) {
			// (the attempt that begins then is the one of the new conversation, which also reads what was decided)
			this.toSay = await this.settle({ by: 'stall', text: result.finalText || SILENT }, token);
		} else if (++this.planRefused > 2) {
			this.planByProgram();
		}
	}

	/** Where a model turn or a call belongs. */
	private place(no?: number): IJobPlace {
		const step = this.step;
		const planning = !step && !this.closing;
		return {
			role: planning ? 'planner' : 'executor', task: this.task.id,
			...(step ? { step: step.id, attempt: currentAttempt(step)?.n } : {}),
			...(no !== undefined ? { no } : {}),
			...(this.e.single() && (this.closing || planSteps(this.task).length === 1) ? { answers: true } : {})
		};
	}

	/** The number of a call, and the attempt it was sent in (its result can come when the next step has begun). */
	private numbered(call: IAgentToolCall): { readonly id: string; readonly no: number; readonly on: string; readonly n: number; readonly said?: string } {
		let n = this.calls.get(call);
		if (!n) {
			let id = `${this.task.id}/${call.id}`;
			for (let i = 2; this.usedIds.has(id); i++) {
				id = `${this.task.id}/${call.id}#${i}`;
			}
			this.usedIds.add(id);
			n = { id, no: this.e.nextCall(), on: this.step?.id ?? this.task.id, n: currentAttempt(this.step)?.n ?? 0, ...this.saying.take(t => this.host.mask(t)) };
			this.calls.set(call, n);
		}
		return n;
	}

	private onEvent(ev: AgentLoopEvent): void {
		this.saying.event(ev);
		switch (ev.kind) {
			case 'step_start':
				this.turns++;
				this.turnStart = Date.now();
				this.e.budget.addTurn(this.loop);
				break;
			case 'usage': {
				this.e.budget.addTokens(ev.usage, this.loop, ev.model);
				const { role, step } = this.place();
				this.store.add({ e: 'use', role, what: role === 'planner' ? 'plan' : 'work', task: this.task.id, on: step, model: ev.model, calls: ev.calls ?? 1, input: ev.usage.input, output: ev.usage.output, ms: Date.now() - this.turnStart });
				break;
			}
			case 'tool_call': case 'tool_result': case 'sent_back': {
				const { id, no, on, n, said } = this.numbered(ev.call);
				if (ev.kind === 'tool_result' && !this.listed.has(no)) {
					// a call of the engine itself (a plan, a report), or one that was never run: the list of all calls has them too
					this.listed.add(no);
					const { outcome } = ev;
					const notRun = ev.call.argsProblem ? 'Not run: its arguments were not valid JSON' : outcome.notRun && notRunHead(outcome.notRun);
					this.store.add({ e: 'action', on, n, no, tool: ev.call.name, target: this.host.mask(callWords(ev.call)), ...(said ? { said } : {}), state: notRun ? 'blocked' : outcome.isError ? 'failed' : 'ok', ms: ev.durationMs, ...(notRun ? { notRun } : {}) });
				}
				this.worker.onEvent({ ...ev, call: withAim({ ...ev.call, id }) }, { ...this.place(no), ...(ev.kind === 'tool_call' ? { target: this.host.mask(callWords(ev.call)) } : {}) });
				return;
			}
		}
		this.worker.onEvent(ev, this.place());
	}

	/** After the calls of a turn: does the work still move? (No limit: the work goes on after the check.) */
	private async turnEnded(token: CancellationToken): Promise<{ readonly say?: string; readonly stop?: boolean } | undefined> {
		if (this.over || this.leaving) {
			return { stop: true };
		}
		await this.noteInBetween();
		this.quiet.turns += this.quiet.looked ? 1 : 0;
		this.quiet.looked = false;
		const repeated = this.worker.repeated();
		if (this.closing && (repeated || ++this.closing.turns > CLOSING_TURNS)) {
			// the work itself is accepted: nothing is worth more turns now
			await this.finish();
			return { stop: true };
		}
		const step = this.step;
		const many = this.turns >= (!step ? CONTROL.planTurns : allPassed(step, lookBefore(step, currentAttempt(step)!)) ? CONTROL.checkpointTurnsWhenPassed : this.host.lookAfterTurns ?? CONTROL.checkpointTurns);
		const failures = !this.closing && step && this.again?.step === step ? this.again.failures.take() : undefined;
		if (token.isCancellationRequested || this.closing || (!repeated && !many && !failures)) {
			if (step && !this.closing && AIMS.quietTurns && !this.quiet.told && this.quiet.turns >= AIMS.quietTurns) {
				this.quiet.told = true;
				return { say: this.inLanguage(quietMessage(this.quiet.turns)) };
			}
			if (step && !this.closing && this.newSinceReminder && this.turns % CONTROL.reminderTurns === 0) {
				this.newSinceReminder = false;
				return { say: this.inLanguage(reportWhenDone(this.task)) };
			}
			return undefined;
		}
		if (!step) {
			// it still reads for its plan
			this.turns = 0;
			this.worker.approachChanged();
			if (++this.planRefused > 1) {
				this.planByProgram();
				return { say: this.inLanguage(PLANNED_BY_PROGRAM) };
			}
			return { say: this.inLanguage(PLAN_NOW) };
		}
		const say = await this.settle(repeated
			? { by: 'stall', text: `The last calls brought nothing new:\n${repeated.map(r => `- ${r}`).join('\n')}` }
			: { by: 'checkpoint', text: failures ?? `there was no report for ${this.turns} model turns` }, token);
		return say === undefined ? { stop: true } : { say: this.inLanguage(say) };
	}

	/** What the program sees before anything is tested: the worker does this first and reports again. */
	private async notReady(token: CancellationToken): Promise<string | undefined> {
		return this.buildFirst('report') ?? this.openPlaces(token);
	}

	/** `at` a look the worker reads it among other things and may still be in the middle of its work: the report asks for it once more. */
	private buildFirst(at: 'look' | 'report'): string | undefined {
		const old = this.e.facts.oldBuild(this.task.id);
		// (a test that builds runs first, so the others try the new program)
		const testsBuild = () => planSteps(this.task).flatMap(countedCases).some(c => !!c.command && buildsProgram(c.command));
		if (old && old.no > this.toldToBuild[at] && (old.half || !testsBuild())) {
			// (of each change once: it may be right that nothing has to be built)
			this.toldToBuild[at] = old.no;
			return buildFirstMessage(old);
		}
		return undefined;
	}

	/** What goes to the model says which language the user reads: a mid-size model answers in the language of the last message. */
	private inLanguage(say: string | undefined): string | undefined {
		return say === undefined ? undefined : withLanguageRule(say, this.host.loop.languageRule);
	}

	/** A reply without a tool call. A text: what the Executor reads next; undefined: the conversation is over. */
	private async answered(text: string, token: CancellationToken): Promise<string | undefined> {
		if (this.over || this.leaving || !text.trim()) {
			// (an empty reply: the loop asks for an answer once by itself)
			return undefined;
		}
		if (!this.step && !this.closing) {
			if (++this.planRefused <= 1) {
				return PLAN_FIRST;
			}
			// it wants to answer instead of planning: one step, and this is its report
			this.planByProgram();
		}
		const formed = await this.formed(text, token);
		if (formed?.say !== undefined) {
			return formed.say;
		}
		if (this.closing) {
			return this.closed(formed?.text ?? text, token, formed?.answer);
		}
		const open = await this.notReady(token);
		return open ? `${open} Then give your report again.` : this.settle(formed?.answer ? { by: 'tool', text: formed.text!, answer: formed.answer } : { by: 'text', text }, token);
	}

	/**
	 * A card that asks for a fixed form gets a text where its answer is due: it is taken when it has that form, else the
	 * Executor is asked for it (twice; then the text is checked as it is, and the card says that its answer is not valid).
	 */
	private async formed(text: string, token: CancellationToken): Promise<{ readonly say?: string; readonly text?: string; readonly answer?: IReported['answer'] } | undefined> {
		const { answerTool } = this.host.options;
		if (!answerTool || !this.place().answers || (this.closing && !this.closing.final)) {
			return undefined;
		}
		const { value, error } = parseJsonAnswer(text);
		const got = error === undefined ? await this.worker.invokeTool({ id: `${this.task.id}/form/${this.unformed}`, name: answerTool, args: { answer: value } }, token) : undefined;
		if (got?.final) {
			return { text: JSON.stringify(value, null, 2), answer: { value } };
		}
		return ++this.unformed <= 2 ? { say: `${got?.text ?? `Your answer was not accepted: ${error}.`} Give it by calling ${answerTool}.` } : undefined;
	}

	// ----- the tools -----

	private async invoke(sent: IAgentToolCall, token: CancellationToken, budget?: IAgentToolBudget): Promise<IAgentToolOutcome> {
		const { id, no, said } = this.numbered(sent);
		const call = withAim({ ...sent, id });
		if (this.over || this.leaving) {
			return { text: 'Not run: this task has ended.', final: true, notRun: { by: 'skipped' } };
		}
		const own = await this.ownTool(call, token, budget);
		if (own) {
			return own;
		}
		const changes = this.host.changes(call);
		const step = this.step;
		// (a way was given up: why it failed is found out by running something, and what that changes goes back)
		const looks = !step && !this.closing && !!this.givenUp && call.name === RUN_COMMAND_TOOL && !!this.host.points;
		if (!step && !this.closing && changes && !(looks && changes === 'files')) {
			return { text: NOT_BEFORE_PLAN, isError: true, notRun: { by: 'rule' } };
		}
		if (this.closing && changes && !(isOpenCommit(this.closing.commit) && call.name === RUN_COMMAND_TOOL)) {
			return { text: NOT_AFTER_THE_END, isError: true, notRun: { by: 'rule' } };
		}
		const theirs = step && !this.closing && changes === 'files' && call.name !== RUN_COMMAND_TOOL ? this.workOfOthers(String(call.args?.path ?? '')) : undefined;
		if (theirs) {
			return { text: theirs, isError: true, notRun: { by: 'rule' } };
		}
		const attempt = currentAttempt(step);
		if (step && changes) {
			await this.e.checks.prepare(this.task, step, changes, this.worker, token);
			if (token.isCancellationRequested) {
				return { text: 'Stopped.', isError: true, notRun: { by: 'skipped' } };
			}
			if (attempt && !attempt.before && changes === 'files') {
				const ref = await this.host.points?.keep(`before ${step.id} (${step.title})`);
				if (ref !== undefined) {
					this.store.add({ e: 'before', on: step.id, n: attempt.n, ref });
				}
			}
		}
		const target = this.host.mask(callWords(call));
		const at = { e: 'action' as const, on: step?.id ?? this.task.id, n: attempt?.n ?? 0, no, tool: call.name, target, ...(call.why ? { why: this.host.mask(call.why) } : {}), ...(said ? { said } : {}) };
		this.listed.add(no);
		this.store.add({ ...at, state: 'running' });
		const started = Date.now();
		const ref = this.closing && changes ? await this.host.points?.keep('before the commit') : undefined;
		// (a question for a permission says what the call is for)
		const tool = () => this.worker.invokeTool({ ...call, why: call.why ?? step?.title ?? this.task.title }, token, budget);
		let back: IWentBack | undefined;
		const run = !looks ? tool : async () => {
			const r = await this.lookForCause(call, !!changes, tool);
			back = r.back;
			return r.outcome;
		};
		// (undefined: Stop came while it waited for a test of another task)
		const outcome = await (changes ? this.e.gate.write(this.task.id, run, token) : run()) ?? { text: 'Stopped.', isError: true, notRun: { by: 'skipped' as const } };
		if (outcome.subSteps) {
			this.e.budget.addTurn(this.loop, outcome.subSteps);
		}
		const files = outcome.changedFiles ?? [];
		const changed = [...new Set([...files, ...(outcome.made ?? [])])];
		this.store.add({ ...at, state: outcome.blocked || outcome.notRun ? 'blocked' : outcome.isError || outcome.commandFailed ? 'failed' : 'ok', ms: Date.now() - started, ...(changed.length ? { changed } : {}), ...(outcome.notRun ? { notRun: notRunHead(outcome.notRun) } : {}) });
		files.forEach(f => this.changedNow.add(f));
		this.changedSinceCheck ||= changed.length > 0 || !!outcome.commits?.length;
		this.newSinceReminder ||= changed.length > 0;
		if (outcome.commits?.length || changed.some(f => !isTemporary(f, this.host.folders?.() ?? []))) {
			this.quiet = { turns: 0, looked: false, told: false };
		} else if (!call.args.background_id) {
			// (who waits for a program in the background is not lost)
			this.quiet.looked = true;
		}
		if (step) {
			this.watchFailures(step, call, outcome, no);
		}
		this.e.facts.add(this.task.id, call, outcome, no, !changes);
		const gone = newlyGone(outcome.gone, this.e.toldGone);
		if (gone.length) {
			this.store.add({ e: 'note', text: this.host.mask(`Deleted while a command ran (${inOneLine([String(call.args.command ?? '')])}): ${someNames(gone)}. Git ignores that, so there is no copy to bring back.`) });
		}
		if (back) {
			this.e.facts.putBack(back.files, this.task.id, back.left.length ? undefined : no);
			return { ...outcome, text: `${outcome.text}\n\n${putBackBeforePlan(back.files, back.left, back.problem)}` };
		}
		if (this.closing && files.length) {
			const harm = await this.changedAtTheEnd(files, ref, token);
			return harm ? { ...outcome, text: `${outcome.text}\n\n${harm}` } : outcome;
		}
		return outcome;
	}

	/** AI-50: the task only asks for an answer, and this is a file another task is there to change. Told once, with all the calls of that turn. */
	private workOfOthers(path: string): string | undefined {
		const { task, toldToAnswer = this.turns } = this;
		const other = path && task.output === 'answer' && toldToAnswer === this.turns && !isPlannedIn(task, path) ? leafTasks(this.store.job).find(o => o !== task && !isEnded(o) && isPlannedIn(o, path)) : undefined;
		if (!other) {
			return undefined;
		}
		this.toldToAnswer = this.turns;
		return this.host.mask(answerFirst(task, other, path));
	}

	/** AI-44: a change of the work or of a check, and what fails after it. */
	private watchFailures(step: IJobStep, call: IAgentToolCall, outcome: IAgentToolOutcome, no: number): void {
		if (this.again?.step !== step) {
			this.again = { step, failures: new FailuresAgain() };
		}
		const { failures } = this.again;
		const files = outcome.changedFiles ?? [];
		// (a run that only writes its log changes nothing; a command that edits does it before it runs something)
		if (call.name === RUN_COMMAND_TOOL ? RunWatch.changesMore(String(call.args.command ?? ''), files, f => isTemporary(f, this.host.folders?.() ?? [])) : files.length || outcome.made?.length) {
			failures.changed();
		}
		failures.result(no, call.name, call.args, outcome.text);
	}

	/**
	 * AI-31: a command that is run before there is a new plan, to find out why the old way failed. It is allowed what every
	 * command of this task is. What it changed goes back at once, also when it was stopped: no test and no other task sees it.
	 */
	private async lookForCause(call: IAgentToolCall, changes: boolean, tool: () => Promise<IAgentToolOutcome>): Promise<{ readonly outcome: IAgentToolOutcome; readonly back?: IWentBack }> {
		const from = changes ? await this.host.points!.keep('before a look for the cause') : this.lookedFrom.get(String(call.args.background_id));
		if (changes && from === undefined) {
			return { outcome: { text: NOT_BEFORE_PLAN, isError: true, notRun: { by: 'rule' } } };
		}
		const outcome = await tool();
		const id = changes ? backgroundIdOf(call.args, outcome.text) : undefined;
		if (id) {
			this.lookedFrom.set(id, from!);
		} else if (!changes && hasEnded(outcome.text)) {
			this.lookedFrom.delete(String(call.args.background_id));
		}
		return { outcome, ...(from !== undefined && outcome.changedFiles?.length ? { back: await this.goBack(from, outcome.changedFiles) } : {}) };
	}

	/**
	 * AI-31: what still looks for the cause in the background ends with the looking: a new plan is there, or the work is over
	 * (Stop too). What it changed goes back, for nobody has asked for it. The words for the worker; undefined: nothing was left.
	 */
	private async endLooks(): Promise<string | undefined> {
		const open = [...this.lookedFrom].reverse();
		this.lookedFrom.clear();
		const changed = new Set<string>();
		for (const [id, from] of open) {
			try {
				const outcome = await this.worker.invokeTool({ id: `${this.task.id}/end of ${id}`, name: RUN_COMMAND_TOOL, args: { background_id: id, stop: true } }, CancellationToken.None);
				const files = outcome.changedFiles ?? [];
				// (no test of another task sees the files half way)
				const back = files.length ? await this.e.gate.write(this.task.id, () => this.goBack(from, files), CancellationToken.None) : undefined;
				files.forEach(f => changed.add(f));
				if (back?.left.length) {
					this.store.add({ e: 'note', text: `A command that looked for the cause of a failure changed ${back.left.join(', ')}, and that could not be put back: ${back.problem}` });
				}
			} catch (err) {
				this.store.add({ e: 'note', text: `What a command in the background changed while it looked for the cause of a failure may still be there: ${err instanceof Error ? err.message : String(err)}` });
			}
		}
		return open.length ? looksEnded(open.map(([id]) => id).reverse(), [...changed]) : undefined;
	}

	/** These files go back to what they were at the point: which did, and why not all of them. */
	private async goBack(point: string, files: readonly string[]): Promise<IWentBack> {
		const points = this.host.points!;
		const problem = await points.putBack(point, files);
		const left = problem ? (await points.since(point, files)).map(f => f.path) : [];
		return { files: files.filter(f => !left.includes(f)), left, problem };
	}

	/** A command changed files after everything was accepted (a commit that formats them): the tests must still pass, else they go back. */
	private async changedAtTheEnd(files: readonly string[], ref: string | undefined, token: CancellationToken): Promise<string | undefined> {
		const cases = planSteps(this.task).flatMap(countedCases).filter(c => c.how === 'command' || c.how === 'file');
		const { failed: [failed] } = await this.e.checks.again(cases, token);
		const step = planSteps(this.task).at(-1)!;
		if (!failed || ref === undefined || !this.host.points) {
			await this.noteChanges(step, currentAttempt(step)!);
			return undefined;
		}
		const { files: back, left, problem } = await this.goBack(ref, files);
		this.e.facts.putBack(back, this.task.id);
		return `This changed ${files.join(', ')}, and after it a test failed (${failed.c.what}). ${left.length ? `Not all of it could be put back (${problem}). Tell the user so, and` : 'The files were put back:'} change nothing any more.`;
	}

	/** The engine's own tools, and the host's tools that end the work. */
	private async ownTool(call: IAgentToolCall, token: CancellationToken, budget?: IAgentToolBudget): Promise<IAgentToolOutcome | undefined> {
		const { options } = this.host;
		const reply = async (report: IReported): Promise<IAgentToolOutcome> => {
			const say = await this.settle(report, token);
			return say === undefined ? { text: 'Done.', final: true } : { text: this.inLanguage(say)! };
		};
		switch (call.name) {
			case SUBMIT_PLAN_TOOL:
				return this.takePlan(call.args, token);
			case SPLIT_TASK_TOOL:
				return this.split(call.args, token);
			case NOTE_TOOL: {
				const now = newFindings(call.args, this.task.known);
				const safe = (lines: readonly string[]) => lines.map(l => this.host.mask(l));
				if (now) {
					this.quiet = { turns: 0, looked: false, told: false };
					this.store.add({ e: 'known', on: this.step?.id ?? this.task.id, found: safe(now.found), ruledOut: safe(now.ruledOut), open: safe(now.open) });
				}
				return { text: 'Noted.' };
			}
			case SUBMIT_STEP_TOOL: {
				if (!this.step) {
					return { text: this.closing ? this.closingText({ ...this.closing, commit: NOTHING_OPEN }) : PLAN_FIRST, isError: true };
				}
				const r = stepArgs(call.args);
				if (typeof r === 'string') {
					return { text: r, isError: true };
				}
				const open = await this.notReady(token);
				return open ? { text: `${open} Then call ${SUBMIT_STEP_TOOL} again.`, isError: true } : reply({ by: 'tool', ...r });
			}
			case REPORT_BLOCKED_TOOL: {
				const r = blockedArgs(call.args);
				if (typeof r === 'string') {
					return { text: r, isError: true };
				}
				this.stepForReport();
				return reply({ by: 'blocked', text: r.text, kind: r.kind });
			}
		}
		if (options.cannotTool && call.name === options.cannotTool) {
			this.stepForReport();
			return reply({ by: 'blocked', kind: 'impossible', text: String(call.args.reason ?? '').trim() || 'No reason was given.' });
		}
		if (options.answerTool && call.name === options.answerTool) {
			const open = this.closing ? undefined : await this.notReady(token);
			if (open) {
				return { text: `${open} Then give the answer again.`, isError: true };
			}
			// the host checks the form of the answer; then it is a report like any other
			const formed = await this.worker.invokeTool(call, token, budget);
			if (!formed.final) {
				return formed;
			}
			const answer = { value: call.args.answer };
			const text = JSON.stringify(call.args.answer ?? call.args, null, 2);
			this.stepForReport();
			const say = this.closing ? await this.closed(text, token, answer) : await this.settle({ by: 'tool', text, answer }, token);
			return say === undefined ? formed : { text: this.inLanguage(say)! };
		}
		return undefined;
	}

	// ----- the plan -----

	/** A large task is planned by its worker; a small one, and one whose parts are done, is one step. */
	private makesOwnPlan(): boolean {
		return this.task.size === 'large' && !childrenOf(this.store.job, this.task.id).length;
	}

	/** Gives the task its plan where the program makes it. False: the worker has to plan first. */
	private takePlanOfTask(): boolean {
		if (this.step) {
			return true;
		}
		if (this.makesOwnPlan()) {
			return false;
		}
		this.planByProgram(false);
		return true;
	}

	/** One step that is the whole task (a small task, the putting together of parts, or a worker that would not plan). */
	private planByProgram(begin = true): void {
		const t = this.task;
		const join = childrenOf(this.store.job, t.id).length ? t.join : undefined;
		const gone = this.givenUp;
		this.addPlan('program', [{
			title: join ?? t.title,
			why: [join ? 'The parts are done; now they are put together.' : t.why, gone?.next ? `New way: ${gone.next}` : ''].filter(x => x).join(' '),
			expected: t.doneWhen, files: t.changes.filter(f => f !== 'unknown'), gives: t.gives
		}], gone?.next);
		if (begin) {
			this.beginAttempt(this.step!, 'first');
			this.setState('running');
		}
	}

	private addPlan(by: 'planner' | 'program', steps: readonly IPlannedStep[], differs?: string): void {
		const t = this.task;
		const gone = this.givenUp;
		this.givenUp = undefined;
		const keeps = t.steps.filter(s => FINISHED_STEPS.includes(s.state)).map(s => s.id);
		this.store.add({ e: 'plan', task: t.id, v: Math.max(0, ...t.plans.map(p => p.v)) + 1, by, keeps, ...(gone ? { why: gone.why, differs, basis: gone.basis } : {}) });
		for (const s of steps) {
			this.store.add({ e: 'step', id: nextStepId(t), title: s.title, why: s.why, expected: s.expected, files: s.files, gives: s.gives, ...(s.calledLike?.length ? { calledLike: s.calledLike } : {}) });
		}
	}

	private async takePlan(args: Record<string, unknown>, token: CancellationToken): Promise<IAgentToolOutcome> {
		if (this.step || this.closing) {
			return { text: 'There is a plan already. Go on with the current step.', isError: true };
		}
		const { steps, differs, problems } = readPlan(args, this.task, !!this.givenUp);
		if (problems.length) {
			return { text: `Not accepted:\n${problems.map(p => `- ${p}`).join('\n')}\nCorrect it and call ${SUBMIT_PLAN_TOOL} again.`, isError: true };
		}
		if (!this.askedForCalls) {
			// (asked once: it may be right that nothing calls it)
			const silent = await Promise.all(steps.map(async s => s.calledLike?.length ? [] : newCodeFiles(s.files, f => this.host.readFile(f, token))));
			if (silent.some(files => files.length)) {
				this.askedForCalls = true;
				return { text: `Not accepted:\n${silent.flatMap((files, i) => files.length ? [`- Step ${i + 1} makes ${files.join(', ')}, and its "called_like" is empty.`] : []).join('\n')}\nThe tests are written now, from "called_like": say there how what is new is called and what comes back, with example values. [] is right only when nothing else calls it. Then call ${SUBMIT_PLAN_TOOL} again with all steps.`, isError: true };
			}
		}
		const ended = await this.endLooks();
		this.addPlan('planner', steps, differs || this.givenUp?.next);
		const first = this.step!;
		this.beginAttempt(first, 'first');
		this.setState('running');
		return { text: this.inLanguage(paragraphs(ended, planAcceptedMessage(this.task, first)))! };
	}

	private async split(args: Record<string, unknown>, token: CancellationToken): Promise<IAgentToolOutcome> {
		if (this.step || this.closing) {
			return { text: 'The work on this task has begun: it cannot be split any more. Go on with the current step.', isError: true };
		}
		const { parts, join, problems } = checkSplit(this.store.job, this.task, args);
		if (problems.length) {
			return { text: `Not accepted:\n${problems.map(p => `- ${p}`).join('\n')}\nCorrect it, or call ${SUBMIT_PLAN_TOOL} and do it yourself step by step.`, isError: true };
		}
		splitEvents(this.task, await withPlans(parts, f => this.host.readFile(f, token)), join).forEach(ev => this.store.add(ev));
		this.setState('running', 'Its parts are being done');
		this.over = true;
		return { text: 'Accepted: the parts are done as tasks of their own.', final: true };
	}

	// ----- the closed loop: report, check, decision -----

	private beginAttempt(step: IJobStep, start: AttemptStart): void {
		const before = currentAttempt(step)?.before;
		this.turns = 0;
		this.changedSinceCheck = this.newSinceReminder = false;
		this.quiet = { turns: 0, looked: false, told: false };
		// (what came back up to now was looked at with this decision)
		this.again?.failures.take();
		this.store.add({ e: 'step_state', id: step.id, state: 'running' });
		const n = Math.max(0, ...step.attempts.map(a => a.n)) + 1;
		this.store.add({ e: 'attempt', on: step.id, n, start });
		if (start === 'recheck') {
			// the same work once more: what it changed still counts from the same beginning
			if (before) {
				this.store.add({ e: 'before', on: step.id, n, ref: before });
			}
		} else {
			this.changedNow = new Set();
			this.noted = { files: 0, at: 0 };
			this.worker.approachChanged();
			if (start === 'first') {
				void this.e.checks.early(this.task, step, this.worker, this.e.token);
			}
			if (start === 'first' || start === 'resume') {
				this.e.checks.ahead(this.task, step, this.worker, this.e.token);
			}
		}
	}

	/** A worker that did not plan has no step its report could belong to. */
	private stepForReport(): void {
		if (!this.step && !this.closing) {
			this.planByProgram();
		}
	}

	/**
	 * Checks what there is, lets it be decided, and does what was decided. What the Executor reads next; undefined: the
	 * conversation is over. Never throws: the loop would swallow the error and the task would go round for ever.
	 */
	private async settle(report: IReported, token: CancellationToken): Promise<string | undefined> {
		try {
			return await this.checkAndDecide(report, token);
		} catch (err) {
			const why = `The check could not be done because of an error in AnyAgent: ${err instanceof Error ? err.message : String(err)}`;
			this.store.add({ e: 'note', text: `${why}${err instanceof Error && err.stack ? `\n${err.stack}` : ''}` });
			this.setState('failed', why);
			this.over = true;
			return undefined;
		}
	}

	private async checkAndDecide(report: IReported, token: CancellationToken): Promise<string | undefined> {
		const { checks } = this.e;
		const step = this.step!;
		for (; ;) {
			const attempt = currentAttempt(step)!;
			this.store.add({ e: 'report', on: step.id, n: attempt.n, by: report.by, ...(report.kind ? { kind: report.kind } : {}), ...this.said(report.text), selfTest: report.selfTest?.map(x => this.host.mask(x)), problems: report.problems?.map(x => this.host.mask(x)) });
			await this.noteChanges(step, attempt);
			const real = report.by === 'text' || report.by === 'tool';
			if (real || (report.by !== 'blocked' && this.changedSinceCheck) || attempt.start === 'recheck' || testsAgain(step, attempt)) {
				await checks.prepare(this.task, step, undefined, this.worker, token);
				this.store.add({ e: 'step_state', id: step.id, state: 'checking' });
				await checks.check(this.task, step, attempt, { ...(real ? { text: report.text } : {}), answers: !!this.place().answers, diff: () => this.diffOf(step) }, this.worker, token);
				this.changedSinceCheck = false;
			}
			// (tokens or time ran out: what nobody could check or judge stays open, Continue goes on from here)
			if (token.isCancellationRequested || (!(allPassed(step, attempt) && attempt.check.every(r => r.got === 'pass' || stepOfId(r.id) === step.id)) && this.e.spent())) {
				return undefined;
			}
			const { reply, ...judgment } = await this.decide(step, attempt, report, token);
			if (token.isCancellationRequested || (judgment.by === 'program' && this.e.spent())) {
				return undefined;
			}
			this.store.add({ e: 'judge', on: step.id, n: attempt.n, ...judgment });
			switch (judgment.decision) {
				case 'continue':
					if (real) {
						return this.accept(step, attempt, report);
					}
					if (judgment.by !== 'rule' && takesAsItIs(this.task, step, attempt)) {
						return this.accept(step, attempt, { by: report.by, text: acceptedText(attempt) });
					}
					this.beginAttempt(step, 'more');
					return goOnMessage(this.task, step, attempt, this.buildFirst('look'));
				case 'retry':
					await this.putBack(step, attempt, judgment.keep);
					if (reply?.wrongCases.length) {
						// the work has to be corrected, and some of its tests too
						checks.correctMeanwhile(this.task, step, attempt, reply, this.worker, token);
					}
					this.beginAttempt(step, 'retry');
					return sentBackMessage(this.task, step, attempt);
				case 'revise':
					// what was tested was wrong, not the work: the corrected tests run on the same work
					await checks.correct(this.task, step, attempt, reply!, this.worker, token);
					this.beginAttempt(step, 'recheck');
					continue;
				case 'replan':
					await this.putBack(step, attempt, judgment.keep);
					this.givenUp = this.newWay(judgment);
					this.leaving = true;
					return undefined;
				case 'block':
					await this.putBack(step, attempt, judgment.keep);
					this.block(judgment, reply?.question);
					return undefined;
				case 'abort':
					await this.putBack(step, attempt, judgment.keep);
					this.store.add({ e: 'step_state', id: step.id, state: 'failed', why: judgment.why });
					this.setState('failed', judgment.why);
					this.over = true;
					return undefined;
			}
		}
	}

	private async decide(step: IJobStep, attempt: IJobAttempt, report: IReported, token: CancellationToken): Promise<IDecided> {
		const { job } = this.store;
		const { host, known } = this.e;
		const rule = ruleJudgment(step, attempt);
		if (rule) {
			return { by: 'rule', progress: rule.progress, decision: rule.decision, why: rule.why, causes: [], evidence: [] };
		}
		if (!mayBeSentBack(this.task, step) && (report.by === 'text' || report.by === 'tool')) {
			// (AI-64: seen in a real run: the code was right after 10 minutes, and its task ended after 134)
			const { work, tests } = sentBack(this.task, step);
			const times = (n: number) => n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`;
			const why = [work ? `the work was sent back ${times(work)}` : '', tests ? `its tests were corrected ${times(tests)}` : ''].filter(x => x).join(', and ');
			return { by: 'rule', progress: progressOf(step, attempt), decision: 'continue', why: `${why.charAt(0).toUpperCase()}${why.slice(1)}. It is taken as it is, and what is open is said`, causes: [], evidence: [] };
		}
		const allowed = allowedDecisions(job, this.task, step, attempt, !!this.e.facts.oldBuild(this.task.id));
		if (host.options.writesStuckAnswer && report.by === 'stall' && !allowed.includes('retry') && this.task.output === 'answer' && this.e.single() && !this.task.steps.some(s => s.attempts.some(a => a.files.length))) {
			// (it only reads: with another plan it reads the same again)
			return { by: 'rule', progress: progressOf(step, attempt), decision: 'abort', why: report.text === SILENT ? 'The AI stopped without an answer, also after it was asked to go on' : 'It was told that its calls bring nothing new, and it only repeated them again', causes: [], evidence: [] };
		}
		if (!allowed.includes('retry') && (report.by === 'text' || report.by === 'tool') && onlyDoubts(this.task, step, attempt)) {
			// (an answer nobody could make better: the user gets it, and what speaks against it)
			return { by: 'rule', progress: progressOf(step, attempt), decision: 'continue', why: 'It was corrected and the Verifier still does not agree: the answer is given together with that doubt', causes: [], evidence: [] };
		}
		// what the tickets and documents of the request say is as good as the request
		const rules = [host.rules ?? '', ...partOfRequest(known).map(k => k.text)].join('\n');
		let said: IJudgeReply | undefined;
		const reply = await this.e.roles.ask<IJudgeReply>({
			role: 'judge', what: 'decide', task: this.task.id, on: step.id, answers: 3, system: JUDGE_PROMPT,
			user: judgeRequest(job, this.task, step, attempt, { allowed, facts: this.e.facts, diff: await this.diffOf(step), meanwhile: await this.diffOf(step, true), known, language: this.host.language }),
			read: json => {
				const r = said = readJudgeReply(json, step);
				const problems = judgeProblems(r, job, this.task, step, attempt, allowed, rules);
				return problems.length ? problems.join('\n') : r;
			}
		}, token);
		if (reply.value?.decision === 'block' && !reply.value.question && this.start === 'again' && (report.by === 'text' || report.by === 'tool') && onlyDoubts(this.task, step, attempt)) {
			return { by: 'rule', progress: progressOf(step, attempt), decision: 'continue', why: `Nobody can make this answer better, so it is given together with the doubt. The Judge: ${reply.value.why}`, causes: [], evidence: [] };
		}
		// (what the program may do without a Judge: a step is only taken when everything passed twice, with the program as it is now, and when the Judge did not say something else)
		const asTheTests = allPassedTwice(step, attempt) && !this.e.facts.oldBuild(this.task.id) && (!said || said.decision === 'continue');
		const open = takesAsItIs(this.task, step, attempt) && !asTheTests ? allowed.filter(d => d !== 'continue') : allowed;
		return reply.value
			? { ...judgmentOf(reply.value, step, attempt), reply: reply.value }
			: said && !token.isCancellationRequested && heldTo(said, this.task, step, attempt, allowed)
			|| fallbackJudgment(this.task, step, attempt, open, `The Judge gave no usable answer: ${reply.error ?? 'no reply'}`);
	}

	/** The step is done: its results are there for the others, and the next step begins. */
	private async accept(step: IJobStep, attempt: IJobAttempt, report: IReported): Promise<string | undefined> {
		const t = this.task;
		const later = attempt.check.filter(r => stepOfId(r.id) !== step.id).map(r => t.steps.flatMap(s => s.cases).find(c => c.id === r.id)).filter((c): c is IJobCase => !!c);
		// (AI-64: a test of an earlier step fails now, or gives no result any more, and nobody puts it right: it is that step that is not all done, for whoever reads it)
		const broken = later.filter(c => { const r = outcomeOf(attempt, c.id)!; return !c.out && (r.got === 'fail' || r.worked) && this.e.checks.opens(c, r); });
		const unproven = [...countedCases(step), ...later.filter(c => !broken.includes(c))].map(c => ({ c, r: outcomeOf(attempt, c.id) })).filter(({ c, r }) => r ? r.got !== 'pass' && !isNoFault(step, attempt, c.id) : c.how !== 'auto').map(({ c, r }) => `${c.what}${r?.got === 'fail' ? DID_NOT_PASS : ''}${r?.why ? ` (${withoutQuestion(r.why)})` : ''}`);
		// (the program took it because the Judge could not be used: nobody looked whether what the Judge had named since the look before is there now)
		const first = attempt.judgment?.by === 'program' ? lookBefore(step, attempt) : undefined;
		const named = first && step.attempts.findLast(a => a.n >= first.n && a.n < attempt.n && a.judgment?.next)?.judgment?.next;
		unproven.push(...(named ? [JUDGE_NAMED + named] : []));
		this.store.add({ e: 'step_state', id: step.id, state: unproven.length ? 'unproven' : 'accepted', ...(unproven.length ? { why: `Not checked: ${inOneLine(unproven)}` } : {}) });
		for (const name of step.gives) {
			this.store.add({ e: 'artifact', task: t.id, name, from: step.id, ...this.said(report.text, 2000) });
		}
		await this.host.points?.keep(`${step.id} (${step.title})`);
		const next = this.step;
		if (next) {
			const open = await this.openCommits();
			this.beginAttempt(next, 'first');
			return acceptedMessage(t, step, next, open);
		}
		if (report.answer) {
			this.e.setAnswer(report.answer.value);
		}
		return this.close(report.by === 'text' || report.by === 'tool');
	}

	/** Every step is accepted. `reported`: by the Executor itself. What it still has to do: a commit, the final answer; undefined: nothing, the task is done. */
	private async close(reported: boolean): Promise<string | undefined> {
		const commit = await this.openCommits();
		const final = this.e.single() && (planSteps(this.task).length > 1 || !reported);
		if (!final && !isOpenCommit(commit)) {
			await this.finish();
			return undefined;
		}
		this.closing = { final, commit, asked: false, turns: 0 };
		return this.closingText(this.closing);
	}

	private closingText(o: { readonly final: boolean; readonly commit: IOpenCommits }): string {
		return closingMessage(this.task, { answerTool: this.host.options.answerTool, commit: o.commit, final: o.final });
	}

	/** The last words after everything was accepted: a commit was made, or the final answer for the user is there. */
	private async closed(text: string, token: CancellationToken, answer?: IReported['answer']): Promise<string | undefined> {
		const closing = this.closing!;
		let doubt: string | undefined;
		if (closing.final && !closing.asked) {
			closing.asked = true;
			const wrong = await this.e.checks.sendBack(this.task, text, this.worker, token);
			if (wrong) {
				return wrong;
			}
		} else if (closing.final) {
			const check = await this.e.checks.checkAnswer(this.task, text, this.worker, token);
			this.e.checks.noteUnfinished(check);
			doubt = check.wrong;
		}
		if (token.isCancellationRequested) {
			return undefined;
		}
		if (answer) {
			this.e.setAnswer(answer.value);
		}
		await this.finish(closing.final ? answer ? text : withDoubt(text, doubt) : undefined);
		return undefined;
	}

	/** For the event without what came from a protected location, for the rest of the run in full. */
	private said(text: string, max?: number): { readonly text: string; readonly inFull?: string } {
		const masked = this.host.mask(text).slice(0, max);
		const inFull = text.slice(0, max);
		return { text: masked, ...(masked !== inFull ? { inFull } : {}) };
	}

	private async finish(answer?: string): Promise<void> {
		const t = this.task;
		const files = new Map<string, IJobFile>();
		t.steps.forEach(s => s.attempts.forEach(a => a.files.forEach(f => {
			const had = files.get(f.path);
			files.set(f.path, { path: f.path, change: had?.change === 'created' && f.change === 'changed' ? had.change : f.change });
		})));
		// (what only a command had made may have been worked on since)
		const unsure = this.unsurePaths();
		unsure.forEach(path => files.has(path) && files.set(path, { ...files.get(path)!, unsure: true }));
		// (what an attempt changed may have been put back)
		const from = this.pointBefore();
		const real = from !== undefined && files.size && this.host.points ? new Set((await this.host.points.since(from, [...files.keys()])).map(f => f.path)) : undefined;
		this.store.add({ e: 'result', task: t.id, ...this.said(answer ?? resultText(t)), files: [...files.values()].filter(f => !real || real.has(f.path)) });
		const unproven = planSteps(t).filter(s => s.state === 'unproven');
		this.setState('completed', unproven.length ? inOneLine(unproven.map(s => s.stateWhy ?? '').filter(x => x)) : undefined);
		this.over = true;
	}

	/** The point before anything of this task was done. */
	private pointBefore(): string | undefined {
		return this.task.steps.flatMap(s => s.attempts).filter(a => a.before !== undefined).sort((a, b) => a.at < b.at ? -1 : 1)[0]?.before;
	}

	/** The work on this task cannot go on now: the user, another task or something outside is needed. */
	private block(judgment: Pick<IJudgment, 'why' | 'next' | 'causes'>, question: string | undefined): void {
		const { store } = this;
		const { job } = store;
		const t = this.task;
		const { why } = judgment;
		const asked = question?.trim();
		const other = judgment.causes.includes('dependency') ? this.taskThatGives(`${judgment.next ?? ''} ${why}`, judgment.next || why) : undefined;
		if (asked) {
			const id = `Q${job.questions.length + 1}`;
			store.add({ e: 'question', id, question: asked, task: t.id });
			store.add({ e: 'blocker', task: t.id, kind: 'user', what: asked, question: id });
			this.setState('blocked', asked);
		} else if (other) {
			// (its state follows from the need)
			store.add({ e: 'need', task: t.id, on: other.id, kind: 'completion', state: 'open', why });
		} else {
			store.add({ e: 'blocker', task: t.id, kind: judgment.causes.includes('environment') ? 'environment' : 'aside', what: why });
			this.setState('blocked', why);
		}
		this.over = true;
	}

	/**
	 * The task this one has to wait for: "T2 must write the seat numbers into seats.json, then this goes on". When T2 is
	 * finished already, its result gets a task that corrects it, once: this task needed it and could not use it.
	 */
	private taskThatGives(said: string, what: string): IJobTask | undefined {
		const { store } = this;
		const { job } = store;
		const t = this.task;
		const named = (said.match(/\bT\d+(?:\.\d+)*\b/g) ?? []).filter(id => id !== t.id).map(id => taskOf(job, id)).filter((x): x is IJobTask => !!x);
		const open = named.find(x => !isEnded(x) && mayWaitFor(job, t.id, x.id));
		// (a correction that did not help is not corrected again: T3 repairs T1, so T1 had its second chance)
		const first = (x: IJobTask | undefined): string | undefined => x?.repairs ? first(taskOf(job, x.repairs)) ?? x.repairs : x?.id;
		const lacking = named.find(x => x.state === 'completed' && !t.needs.some(n => taskOf(job, n.on)?.repairs && first(taskOf(job, n.on)) === first(x)));
		if (open || !lacking) {
			return open;
		}
		const id = nextTaskId(job);
		const own = lacking.files.filter(f => !f.unsure).map(f => f.path);
		store.add({
			e: 'task', id, title: `Correct the result of ${lacking.id}: ${lacking.title}`, why: `${t.id} (${t.title}) needs it and cannot use it as it is: ${what}`, serves: lacking.serves, output: lacking.output,
			doneWhen: [what], changes: own.length ? own : lacking.changes, size: 'small', by: 'repair', repairs: lacking.id
		});
		return taskOf(job, id);
	}

	// ----- the files -----

	/** AI-43: the changed files of this task nobody knows the author of. */
	private unsurePaths(): ReadonlySet<string> {
		return new Set(this.e.facts.unsure(this.task.id).map(u => u.path));
	}

	/** What differs from the beginning of the attempt. */
	private async noteChanges(step: IJobStep, attempt: IJobAttempt): Promise<void> {
		const paths = [...this.changedNow];
		if (!paths.length) {
			return;
		}
		const files: IJobFile[] = attempt.before && this.host.points
			? (await this.host.points.since(attempt.before, paths)).map(f => ({ path: f.path, change: f.before === undefined ? 'created' : f.after === undefined ? 'deleted' : 'changed' }))
			: paths.map(path => ({ path, change: 'changed' }));
		const unsure = this.unsurePaths();
		files.forEach((f, i) => { files[i] = unsure.has(f.path) ? { ...f, unsure: true } : f; });
		if (JSON.stringify(files) === JSON.stringify(attempt.files)) {
			// (noted in between already)
			return;
		}
		this.store.add({ e: 'changed', on: step.id, n: attempt.n, files });
	}

	/** The same while the work goes on, now and then: when AnyAgent itself is ended nobody notes anything any more, and Continue has only what is in the log. */
	private async noteInBetween(): Promise<void> {
		if (this.changedNow.size > this.noted.files && Date.now() - this.noted.at > NOTE_CHANGES_MS) {
			this.noted = { files: this.changedNow.size, at: Date.now() };
			await this.noteOpenWork();
		}
	}

	/** The work is broken off (Stop, a limit, an error) before anybody looked at it. Continue begins a new attempt, so what this one changed is noted now: else no test and no reader would know of it. */
	private async noteOpenWork(): Promise<void> {
		const { step } = this;
		const attempt = currentAttempt(step);
		if (step && attempt && !attempt.report) {
			try {
				await this.noteChanges(step, attempt);
			} catch { /* the job is over: there is nobody to tell */ }
		}
	}

	/**
	 * What the program itself sees in the change before anything is tested: a function that is called and not imported, and
	 * code that uses what is different now and that nobody looked at. The worker hears of each place once.
	 */
	private async openPlaces(token: CancellationToken): Promise<string | undefined> {
		const { step, host } = this;
		const { facts } = this.e;
		const unsure = this.unsurePaths();
		const paths = [...new Set([...step?.attempts.flatMap(a => a.files.map(f => f.path)) ?? [], ...this.changedNow])].filter(p => !unsure.has(p));
		const from = step?.attempts.find(a => a.before)?.before;
		const isNew = (place: string) => !this.toldPlaces.has(place) && !!this.toldPlaces.add(place);
		try {
			// (what a command of another task may have written is not this worker's to take out)
			const asides = (await this.asides(step)).filter(a => !a.shared && isNew(a.path));
			if (!from || !host.points || !paths.some(isOwnCode)) {
				return openPlaces([], [], asides);
			}
			const changes = await host.points.since(from, paths);
			const now = changes.flatMap(c => isOwnCode(c.path) && c.after !== undefined ? [{ path: c.path, text: c.after }] : []);
			const read = async (files: readonly string[]) => (await Promise.all([...new Set(files)].map(async path => ({ path, text: await host.readFile(path, token) ?? '' })))).filter(f => f.text);
			const made = facts.changedPaths().filter(isOwnCode);
			const lacking = (await Promise.all(now.map(async f => notImported(f, await read([...importedFiles(f), ...made])).map(l => ({ path: f.path, ...l }))))).flat();
			const seen = (p: string) => paths.some(own => isSameFile(own, p)) || facts.knows(p) || facts.of().some(f => f.call.includes(p.split(/[\\/]/).pop()!));
			const old = changes.filter(c => c.before !== undefined && isOwnCode(c.path)).map(c => c.path);
			const uses = usersOfChanges(changes, await read((old.length ? await host.usersOf?.(old, token) ?? [] : []).filter(p => !seen(p))));
			return token.isCancellationRequested ? undefined : openPlaces(lacking.filter(l => isNew(`${l.path} ${l.name}`)), uses.filter(u => isNew(`${u.path} ${u.of}`)), asides);
		} catch {
			// (a help, no test: the tests say what is wrong)
			return undefined;
		}
	}

	/**
	 * AI-43: when the work on the task is over, however it ended, the user hears once of each file that nobody knows who
	 * changed it: it stays as it is. Not of one that another task works on. A file that was not there before only when the job commits and this one is still open.
	 */
	private async tellOfUnsure(): Promise<void> {
		const { facts, toldOfUnsure } = this.e;
		const { job } = this.store;
		const open = job.commits ? await this.host.notCommitted?.() : undefined;
		const isTold = (path: string) => toldOfUnsure.has(path) || job.notes.some(n => n.text.includes(NOT_NAMED) && n.text.includes(this.host.mask(path)));
		const all = facts.unsure(this.task.id).filter(u => !this.isOthers(u.path) && !job.tasks.some(t => isPlannedIn(t, u.path)) && !isTemporary(u.path, this.host.folders?.() ?? [])
			&& (open ? open.some(f => isSameFile(f, u.path)) : !u.isNew) && !isTold(u.path));
		const from = this.pointBefore();
		const differ = all.length && from !== undefined && this.host.points ? await this.host.points.since(from, all.map(u => u.path)) : undefined;
		const isGone = (path: string) => !!differ?.some(d => d.path === path && d.after === undefined);
		for (const gone of [false, true]) {
			for (const [command, files] of groupByMap(all.filter(u => (!differ || differ.some(d => d.path === u.path)) && isGone(u.path) === gone), u => u.command)) {
				files.forEach(u => toldOfUnsure.add(u.path));
				const [them, are, is] = files.length > 1 ? ['them', 'they are', 'are'] : ['it', 'it is', 'is'];
				const [happened, did, left] = gone ? [`${is} gone since`, 'deleted', `did not bring ${them} back`] : ['changed while', 'written', `left ${them} as ${are}`];
				this.store.add({ e: 'note', text: this.host.mask(`${someNames(files.map(u => u.path), 6)} ${happened} ${NOT_NAMED} ${them} (${inOneLine([command])}). That command may have ${did} ${them}, or somebody else did: AI Agent ${left}${open ? ` and did not commit ${gone ? 'that' : them}` : ''}. Look whether you want that.`) });
			}
		}
	}

	/** The files a command changed by the way (JobFacts.asides), as far as they are still different and the plan does not name them. */
	private async asides(step: IJobStep | undefined): Promise<readonly (IAside & { readonly isGone?: boolean })[]> {
		const planned = (t: IJobTask) => [...t.changes, ...t.steps.flatMap(s => s.files)];
		const found = this.e.facts.asides(this.task.id).filter(a => ![...this.task.changes, ...step?.files ?? [], ...(a.shared ? this.store.job.tasks.flatMap(planned) : [])].some(f => isSameFile(f, a.path)));
		const from = step?.attempts.find(a => a.before)?.before;
		if (!found.length || from === undefined || !this.host.points) {
			return found;
		}
		const differ = await this.host.points.since(from, found.map(a => a.path));
		return found.flatMap(a => differ.filter(d => d.path === a.path).slice(0, 1).map(d => ({ ...a, isGone: d.after === undefined })));
	}

	/** What the step changed so far, over all its attempts (empty: nothing, or no copies are kept here). `unsure`: only the files nobody knows the author of, which are left out else. */
	private async diffOf(step: IJobStep, unsure = false): Promise<string> {
		const from = step.attempts.find(a => a.before)?.before;
		const nobodys = this.unsurePaths();
		const paths = [...new Set(step.attempts.flatMap(a => a.files.map(f => f.path)))].filter(p => nobodys.has(p) === unsure);
		return from && paths.length && this.host.points ? diffsText(await this.host.points.since(from, paths), DIFF_CHARS) : '';
	}

	/** `keep` false: the files of this attempt go back to what they were before it. */
	private async putBack(step: IJobStep, attempt: IJobAttempt, keep: boolean | undefined): Promise<void> {
		// (AI-43: what nobody knows the author of stays, and nobody is asked for it)
		const paths = attempt.files.filter(f => !f.unsure).map(f => f.path);
		if (keep !== false || !attempt.before || !paths.length || !this.host.points) {
			return;
		}
		const { files: back, left, problem } = await this.goBack(attempt.before, paths);
		if (problem) {
			this.store.add({ e: 'note', text: `Not everything could be put back for ${this.task.id}: ${problem}` });
		}
		if (left.length) {
			this.store.add({ e: 'not_back', on: step.id, n: attempt.n, paths: left });
		}
		this.e.facts.putBack(back, this.task.id);
	}

	/** What the tool of another task wrote last, which has not ended: that one goes on with it. */
	private isOthers(path: string): boolean {
		const by = this.e.facts.toolWriter(path);
		return by !== this.task.id && leafTasks(this.store.job).some(t => t.id === by && !isEnded(t));
	}

	/** The files of this task that are not committed, when the job commits. What a command of it has perhaps written is asked about once. */
	private async openCommits(): Promise<IOpenCommits> {
		const all = this.store.job.commits ? await this.host.notCommitted?.() ?? [] : [];
		if (!all.length) {
			return NOTHING_OPEN;
		}
		const isIt = (path: string) => all.some(f => path === f || path.endsWith(`/${f}`));
		const unsure = this.e.facts.unsure(this.task.id);
		const perhaps = unsure.filter(u => isIt(u.path) && !this.isOthers(u.path) && !isTemporary(u.path, this.host.folders?.() ?? []) && !this.askedToCommit.has(u.path)).map(({ path, command }) => ({ path, command }));
		perhaps.forEach(p => this.askedToCommit.add(p.path));
		const mine = this.e.facts.changedPaths(this.task.id).filter(p => !unsure.some(u => u.path === p));
		return { own: all.filter(f => mine.some(m => m === f || m.endsWith(`/${f}`))), perhaps };
	}

	private setState(state: TaskState, why?: string): void {
		if (this.task.state !== state || this.task.stateWhy !== why) {
			this.store.add({ e: 'task_state', task: this.task.id, state, ...(why ? { why } : {}) });
		}
	}
}
