/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { withLanguageRule } from '../../common/answerLanguage.js';
import { AgentLoopEvent, AgentStopReason, describeStopReason, IAgentAnswerReply, IAgentLoopCallbacks, IAgentLoopRequest, IAgentLoopResult, IAgentToolBudget, IAgentToolCall, IAgentToolOutcome } from '../../common/agentLoop.js';
import { IFileBeforeAfter } from '../../common/fileProgress.js';
import { parseJsonAnswer } from '../../common/aiAgentConfig.js';
import { RUN_COMMAND_TOOL } from '../../common/codingTools.js';
import { notRunHead } from '../../common/notRun.js';
import { someNames } from '../../common/restorePoints.js';
import { buildsProgram } from '../../common/orchestration/builtProgram.js';
import { looksBroken, unreadableCommand } from '../../common/orchestration/checkText.js';
import { callWords, diffsText } from '../../common/orchestration/jobFacts.js';
import { fallbackIntake } from '../../common/orchestration/jobGraph.js';
import { AttemptStart, CaseResult, currentAttempt, IJobAttempt, IJobFile, IJobStep, IJobTask, isEnded, JobEnd, JobStore, ONE_AI, SILENT, stepId, stepOf, taskOf } from '../../common/orchestration/jobModel.js';
import { IJobSource } from '../../common/orchestration/jobPrompts.js';
import { openPoints } from '../../common/orchestration/jobText.js';
import { SaidNow } from '../../common/orchestration/saidNow.js';
import {
	COMPARE_PROMPT, compareRequests, findingsMessage, goOnText, IFinding, IRan, IStillOpen, IVerdict, IWrong, LIST_FIRST, laterVerdict, LIST_POINTS_TOOL, LIST_PROMPT, listRequest, LookList, lookPrompt, lookReply, lookRequest, lookTools, NOBODY_LOOKED, notSeen, ONE_AI_RULES, ONE_AI_SUMMARY, oneAiAnswer,
	pointsOfChanges, readCompared, readStillWrong, readVerdict, STILL_WRONG_PROMPT, stillWrongRequest, TRY_COMMAND_TOOL, TRY_SECONDS, verdictAgain, withoutVerdict
} from '../../common/orchestration/oneAiText.js';
import { cutMiddle, inOneLine, oneLine } from '../../common/orchestration/textParts.js';
import { runAgentLoop } from '../agentLoopEngine.js';
import { JobBudget } from './jobBudget.js';
import { ICheckCommandResult, IJobHost, IJobPlace, IJobResult, IJobWorkerHost, RunJob } from './jobHost.js';
import { newlyGone, runTestAlone } from './loneTest.js';

/*
 * AI-66: one AI does the whole job in one conversation: it reads, changes everything, tests the whole, repairs and answers.
 * Then another AI looks at the finished work once: it writes down what was asked for with every case that names, and tries
 * each. What is wrong goes back once into the same conversation. Then the run ends, and what is still open is said.
 *
 * For the card, the website, the log and Continue it is a job like any other: one task with one step. The points of the
 * look are its requirements, their cases its test cases.
 */

const TASK = 'T1';
const STEP = stepId(TASK, 1);
const LOOK = `${TASK}-check`;
const LIST = `${TASK}-list`;
const COMPARE = `${TASK}-compare`;
const STILL = `${TASK}-still-wrong`;
const SAYS_NOTHING = 'The check says nothing about it';
/** The model turns of the list: it may have to read what the request names. */
const LIST_TURNS = 20;
/** The model turns of the look. Close to them it is told to give its verdict. */
const LOOK_TURNS = 80;
/** ... and so many more when its reply cannot be used, or leaves cases out. */
const LOOK_TURNS_AGAIN = 15;
const LOOK_ANSWERS = 3;
const DIFF_CHARS = 60_000;
const NOTE_CHANGES_MS = 120_000;
/** A command that took so long is not run a second time on the same files: what came out the first time counts. */
const SLOW_MS = 10_000;
const NO_COPY = 'There is no copy of the files as they were before the work.';
const BUILD_BEFORE = 'Not run: what a build makes would stay in the project, made from the old files. Copy the project to a temporary folder in the same command (mktemp -d), and build and run it there.';

export const runOneAi: RunJob = (host, store, token) => new OneAi(host, store, token).run();

interface ILook {
	readonly list: LookList;
	readonly verdict: IVerdict;
	readonly findings: readonly IFinding[];
	/** The final answer it was about. */
	readonly text: string;
}

interface ITried { readonly text: string; readonly isError?: boolean; readonly result: ICheckCommandResult }

/** What came out of the slow commands on the files as they are now. */
class SlowCommands {
	private readonly all = new Map<string, IRan>();
	private readonly told = new Set<string>();

	add(command: string, output: string, ms: number): void {
		if (ms >= SLOW_MS) {
			this.all.set(command.trim(), { command: command.trim(), output, ms });
		}
	}

	/** A file is another one now. */
	clear(): void {
		this.all.clear();
		this.told.clear();
	}

	/** Said once: whoever asks again has a reason (a server that was not ready, a test that fails now and then). */
	again(command: string): string | undefined {
		const had = this.all.get(command.trim());
		if (!had || this.told.has(had.command)) {
			return undefined;
		}
		this.told.add(had.command);
		return `Not run again: this command ran before (${Math.round(had.ms / 1000)} s), and no file was changed since. What came out then counts. Run it once more only when something else is different now.\n${had.output}`;
	}

	/** Somebody else reads on: he was told nothing yet. */
	forNext(): void {
		this.told.clear();
	}

	get list(): readonly IRan[] {
		return [...this.all.values()];
	}
}

class OneAi {
	private readonly budget: JobBudget;
	private readonly worker: IJobWorkerHost;
	private known: readonly IJobSource[] = [];
	private calls: number;
	private readonly callsBefore: number;
	private readonly notesBefore: number;
	private readonly loopNotices = new Set<string>();
	private readonly numbers = new WeakMap<IAgentToolCall, { readonly id: string; readonly no: number; readonly said?: string }>();
	private readonly saying = new SaidNow();
	private readonly listed = new Set<number>();
	private readonly usedIds = new Set<string>();
	private readonly toldGone = new Set<string>();
	private changedNow = new Set<string>();
	private noted = { files: 0, at: 0 };
	/** What was done beside files: tickets, workflows ... */
	private readonly did: string[] = [];
	private turnStart = 0;
	/** What the finished work is tried against. */
	private readonly list = new LookList();
	private readonly caseIds = new Map<string, string>();
	private listing: Promise<void> = Promise.resolve();
	private look: ILook | undefined;
	private looked = false;
	/** Why nobody looked, or the look came to nothing. */
	private notLooked: string | undefined;
	private answer: { readonly value: unknown } | undefined;
	private notReached: string | undefined;
	private unformed = 0;
	/** The newest final answer. */
	private text = '';
	private slow = new SlowCommands();
	/** The notes of a try that were said already: a command of the look may change the same file ten times. */
	private readonly toldTries = new Set<string>();
	private readonly toldBeside = new Set<string>();
	/** Nobody needs the list any more when the conversation ends without a finished work. */
	private readonly listStop: CancellationTokenSource;

	constructor(private readonly host: IJobHost, private readonly store: JobStore, private readonly token: CancellationToken) {
		this.budget = new JobBudget(host.limits);
		this.worker = host.worker(TASK, 'executor');
		this.callsBefore = this.calls = Math.max(0, ...store.job.tasks.flatMap(t => t.steps.flatMap(s => s.attempts.flatMap(a => a.actions.map(x => x.no)))));
		this.notesBefore = store.job.notes.length;
		this.listStop = new CancellationTokenSource(token);
	}

	private get step(): IJobStep {
		return stepOf(this.store.job, STEP)!;
	}

	private get task(): IJobTask {
		return taskOf(this.store.job, TASK)!;
	}

	private get attempt(): IJobAttempt {
		return currentAttempt(this.step)!;
	}

	async run(): Promise<IJobResult> {
		const { host, store } = this;
		const { job } = store;
		const goesOn = job.tasks.length > 0;
		const openBefore = goesOn ? openPoints(job) : [];
		store.add({ e: 'start', id: job.id, round: goesOn ? job.round + 1 : 1, request: host.request, model: host.provider.model, ...(host.asked ? { asked: host.asked } : {}), flow: ONE_AI });
		if (host.ownRules) {
			store.add({ e: 'own_rules', text: host.ownRules });
		}
		if (host.notGoingOn) {
			store.add({ e: 'note', text: host.notGoingOn });
		}
		let result: IAgentLoopResult | undefined;
		try {
			this.known = await host.gather(this.token).catch(() => []);
			this.begin(goesOn);
			this.listing = this.writeList();
			result = await this.converse(goesOn ? goOnText(host.leftAt?.(TASK), openBefore) : host.context ? `What was before:\n${host.context}` : undefined);
			result.notices.forEach(n => this.loopNotices.add(n));
		} catch (err) {
			// a defect of the engine: the run ends, and what is done stays
			const error = err instanceof Error ? err.message : String(err);
			store.add({ e: 'note', text: `The run stopped because of an error in AnyAgent: ${err instanceof Error ? err.stack ?? err.message : error}` });
			result = { finalText: this.text, stopReason: 'error', steps: 0, toolCalls: 0, usage: { input: 0, output: 0 }, notices: [], error };
		} finally {
			this.listStop.cancel();
			await this.listing;
			this.listStop.dispose();
			await this.noteChanges().catch(() => undefined);
			this.worker.dispose();
		}
		return this.end(result);
	}

	/** One task with one step; Continue goes on with them. */
	private begin(goesOn: boolean): void {
		const { store, host } = this;
		if (!goesOn) {
			const { goal, tasks: [t] } = fallbackIntake(host.request);
			store.add({ e: 'goal', goal, constraints: [] });
			store.add({ e: 'task', id: TASK, title: t.title, why: t.why, serves: [], output: 'change', doneWhen: t.doneWhen, size: 'small', by: 'plan' });
			store.add({ e: 'plan', task: TASK, v: 1, by: 'program' });
			store.add({ e: 'step', id: STEP, title: t.title, why: t.why, expected: t.doneWhen });
		}
		store.add({ e: 'phase', phase: 'working' });
		store.add({ e: 'task_state', task: TASK, state: 'running' });
		this.beginAttempt(goesOn ? 'resume' : 'first');
	}

	private beginAttempt(start: AttemptStart): void {
		this.store.add({ e: 'step_state', id: STEP, state: 'running' });
		this.store.add({ e: 'attempt', on: STEP, n: (currentAttempt(this.step)?.n ?? 0) + 1, start });
		this.changedNow = new Set();
		this.noted = { files: 0, at: 0 };
	}

	// ----- the conversation -----

	private converse(before: string | undefined): Promise<IAgentLoopResult> {
		const { host, budget, worker } = this;
		const { loop } = host;
		const time = budget.timeLeftMs();
		const userMessage = before ? `${host.userMessage}\n\n${before}` : host.userMessage;
		return runAgentLoop(host.transport, {
			...loop,
			provider: host.provider,
			systemPrompt: `${loop.systemPrompt}\n\n${ONE_AI_RULES}`,
			userMessage,
			maxSteps: budget.stepLimitFor(TASK),
			...(time !== undefined ? { timeLimitMs: time } : {}),
			longRun: { ...loop.longRun, baseUserMessage: userMessage, notes: ONE_AI_SUMMARY }
		}, {
			invokeTool: (call, t, b) => this.invoke(call, t, b),
			onAnswer: (text, _budget, t) => this.answered(text, t),
			onTurnEnd: async () => {
				if (this.changedNow.size > this.noted.files && Date.now() - this.noted.at > NOTE_CHANGES_MS) {
					await this.noteChanges();
				}
				return undefined;
			},
			stepLimit: () => budget.stepLimitFor(TASK),
			tokenLimit: () => budget.tokenLimitFor(TASK),
			takeToolExchanges: worker.takeToolExchanges,
			maskSaved: worker.maskSaved,
			noProgress: { repeated: () => worker.repeated(), restart: () => worker.approachChanged(), bind: holds => worker.bind(holds) },
			onStepDone: host.onProgress ? state => host.onProgress!(TASK, () => {
				const p = state().progress;
				return [p.notes, p.recentSaved ?? p.recent].filter(x => !!x).join('\n\n');
			}) : undefined,
			onEvent: ev => this.onEvent(ev),
			onWriting: reply => worker.onWriting?.(reply, this.place())
		}, this.token);
	}

	private place(no?: number): IJobPlace {
		return { role: 'executor', task: TASK, step: STEP, attempt: this.attempt.n, ...(no !== undefined ? { no } : {}), answers: true };
	}

	private numbered(call: IAgentToolCall): { readonly id: string; readonly no: number; readonly said?: string } {
		let n = this.numbers.get(call);
		if (!n) {
			this.numbers.set(call, n = { id: this.newId(TASK, call.id), no: ++this.calls, ...this.saying.take(t => this.host.mask(t)) });
		}
		return n;
	}

	/** The ids of a provider are only unique in one answer of one conversation. */
	private newId(who: string, id: string): string {
		let own = `${who}/${id}`;
		for (let i = 2; this.usedIds.has(own); i++) {
			own = `${who}/${id}#${i}`;
		}
		this.usedIds.add(own);
		return own;
	}

	private onEvent(ev: AgentLoopEvent): void {
		const { store, host, worker } = this;
		this.saying.event(ev);
		switch (ev.kind) {
			case 'step_start':
				this.turnStart = Date.now();
				this.budget.addTurn(TASK);
				break;
			case 'usage':
				this.budget.addTokens(ev.usage, TASK, ev.model);
				store.add({ e: 'use', role: 'executor', what: 'work', task: TASK, on: STEP, model: ev.model, calls: ev.calls ?? 1, input: ev.usage.input, output: ev.usage.output, ms: Date.now() - this.turnStart });
				break;
			case 'tool_call': case 'tool_result': case 'sent_back': {
				const { id, no, said } = this.numbered(ev.call);
				const target = host.mask(callWords(ev.call));
				if (ev.kind === 'tool_result' && !this.listed.has(no)) {
					// (one that was never run: the list of all calls has it too)
					this.listed.add(no);
					const { outcome } = ev;
					const notRun = ev.call.argsProblem ? 'Not run: its arguments were not valid JSON' : outcome.notRun && notRunHead(outcome.notRun);
					store.add({ e: 'action', on: STEP, n: this.attempt.n, no, tool: ev.call.name, target, ...(said ? { said } : {}), state: notRun ? 'blocked' : outcome.isError ? 'failed' : 'ok', ms: ev.durationMs, ...(notRun ? { notRun } : {}) });
				}
				worker.onEvent({ ...ev, call: { ...ev.call, id } }, { ...this.place(no), ...(ev.kind === 'tool_call' ? { target } : {}) });
				return;
			}
		}
		worker.onEvent(ev, this.place());
	}

	// ----- the tools -----

	private async invoke(sent: IAgentToolCall, token: CancellationToken, budget?: IAgentToolBudget): Promise<IAgentToolOutcome> {
		const { host, store, worker } = this;
		const { options } = host;
		const { id, no, said } = this.numbered(sent);
		const call = { ...sent, id };
		if (options.cannotTool && call.name === options.cannotTool) {
			this.notReached = host.mask(String(call.args.reason ?? '').trim()) || 'No reason was given.';
			return { text: 'The run ends now.', final: true };
		}
		if (options.answerTool && call.name === options.answerTool) {
			// (the host checks the form of the answer; then it is an answer like any other)
			const formed = await worker.invokeTool(call, token, budget);
			if (!formed.final) {
				return formed;
			}
			const say = await this.finished(JSON.stringify(call.args.answer ?? call.args, null, 2), token);
			if (say !== undefined) {
				return { text: withLanguageRule(say, host.loop.languageRule), isError: true };
			}
			this.answer = { value: call.args.answer };
			return formed;
		}
		const { attempt } = this;
		const changes = host.changes(call);
		if (changes === 'files' && !attempt.before) {
			const ref = await host.points?.keep(this.looked ? 'before the corrections' : 'before the work');
			if (ref !== undefined) {
				store.add({ e: 'before', on: STEP, n: attempt.n, ref });
			}
		}
		const target = host.mask(callWords(call));
		const at = { e: 'action' as const, on: STEP, n: attempt.n, no, tool: call.name, target, ...(call.why ? { why: host.mask(call.why) } : {}), ...(said ? { said } : {}) };
		const command = this.commandOf(call);
		const had = command === undefined ? undefined : this.slow.again(command);
		if (had !== undefined) {
			return { text: had, notRun: { by: 'skipped' } };
		}
		this.listed.add(no);
		store.add({ ...at, state: 'running' });
		const started = Date.now();
		const outcome = await worker.invokeTool(call, token, budget);
		if (outcome.subSteps) {
			this.budget.addTurn(TASK, outcome.subSteps);
		}
		const files = outcome.changedFiles ?? [];
		const changed = [...new Set([...files, ...(outcome.made ?? [])])];
		store.add({ ...at, state: outcome.blocked || outcome.notRun ? 'blocked' : outcome.isError || outcome.commandFailed ? 'failed' : 'ok', ms: Date.now() - started, ...(changed.length ? { changed } : {}), ...(outcome.notRun ? { notRun: notRunHead(outcome.notRun) } : {}) });
		files.forEach(f => this.changedNow.add(f));
		if (changed.length || (changes && command === undefined)) {
			this.slow.clear();
		} else if (command !== undefined && !outcome.isError && !outcome.blocked && !outcome.notRun) {
			this.slow.add(command, outcome.text, Date.now() - started);
		}
		if (changes === 'other' && !outcome.isError && !outcome.blocked && !outcome.notRun) {
			this.did.push(oneLine(`${call.name.replace(/^anyagent_/, '')} ${target}`, 300));
		}
		const gone = newlyGone(outcome.gone, this.toldGone);
		if (gone.length) {
			store.add({ e: 'note', text: host.mask(`Deleted while a command ran (${inOneLine([String(call.args.command ?? '')])}): ${someNames(gone)}. Git ignores that, so there is no copy to bring back.`) });
		}
		return outcome;
	}

	/** The command of a call that waits for its end; the folder is said when it is another one than the project's. */
	private commandOf(call: IAgentToolCall): string | undefined {
		const { command, cwd, background } = call.args;
		if (call.name !== RUN_COMMAND_TOOL || typeof command !== 'string' || background) {
			return undefined;
		}
		const at = this.host.commandsRunIn;
		const plain = at && command.trim().startsWith(`cd ${at} && `) ? command.trim().slice(`cd ${at} && `.length) : command;
		return typeof cwd === 'string' && cwd && cwd !== at && cwd !== '.' ? `cd ${cwd} && ${plain}` : plain;
	}

	/** What the attempt changed so far. */
	private async noteChanges(): Promise<void> {
		const { attempt, host } = this;
		const paths = [...this.changedNow];
		this.noted = { files: paths.length, at: Date.now() };
		if (!paths.length) {
			return;
		}
		const files: IJobFile[] = attempt.before && host.points
			? (await host.points.since(attempt.before, paths)).map(f => ({ path: f.path, change: f.before === undefined ? 'created' : f.after === undefined ? 'deleted' : 'changed' }))
			: paths.map(path => ({ path, change: 'changed' }));
		if (JSON.stringify(files) !== JSON.stringify(attempt.files)) {
			this.store.add({ e: 'changed', on: STEP, n: attempt.n, files });
		}
	}

	// ----- the answer -----

	/** A reply without a tool call: the final answer, or what the model reads then. */
	private async answered(text: string, token: CancellationToken): Promise<string | undefined | IAgentAnswerReply> {
		if (!text.trim()) {
			return undefined;
		}
		const { answerTool } = this.host.options;
		let given = text;
		let value: { readonly value: unknown } | undefined;
		if (answerTool) {
			const parsed = parseJsonAnswer(text);
			const got = parsed.error === undefined ? await this.worker.invokeTool({ id: `${TASK}/form/${this.unformed}`, name: answerTool, args: { answer: parsed.value } }, token) : undefined;
			if (got?.final) {
				value = { value: parsed.value };
				given = JSON.stringify(parsed.value, null, 2);
			} else if (++this.unformed <= 2) {
				return this.say(`${got?.text ?? `Your answer was not accepted: ${parsed.error}.`} Give it by calling ${answerTool}.`);
			}
		}
		const say = await this.finished(given, token);
		this.answer = say === undefined ? value ?? this.answer : this.answer;
		return say === undefined ? undefined : this.say(say);
	}

	private say(text: string): IAgentAnswerReply {
		return { retry: withLanguageRule(text, this.host.loop.languageRule), backToTools: true };
	}

	/** The AI says that it is finished. A text: what goes back to it, once. */
	private async finished(text: string, token: CancellationToken): Promise<string | undefined> {
		const { store } = this;
		this.text = text;
		await this.noteChanges();
		store.add({ e: 'report', on: STEP, n: this.attempt.n, by: 'text', text: this.host.mask(text) });
		store.add({ e: 'step_state', id: STEP, state: 'checking' });
		store.add({ e: 'checking', on: STEP, n: this.attempt.n });
		if (this.look) {
			await this.lookAgain(this.look, token);
			return undefined;
		}
		if (this.looked) {
			return undefined;
		}
		this.looked = true;
		const look = await this.lookOnce(text, token);
		if (token.isCancellationRequested || !look) {
			return undefined;
		}
		this.look = look;
		this.noteLook(look);
		if (!look.findings.length) {
			this.judge('continue', 'progress', `All ${look.verdict.right.size} cases that could be tried are right`);
			return undefined;
		}
		const message = findingsMessage(look.findings, look.list);
		this.judge('retry', 'partial', `Not as it was asked for: ${inOneLine(look.findings.map(f => f.what || f.seen))}`, message);
		this.beginAttempt('retry');
		return message;
	}

	private judge(decision: 'continue' | 'retry', progress: 'progress' | 'partial', why: string, next?: string): void {
		this.store.add({ e: 'judge', on: STEP, n: this.attempt.n, by: 'rule', progress, decision, why: this.host.mask(why), ...(next ? { next: this.host.mask(next) } : {}) });
	}

	// ----- the look at the finished work -----

	/** Undefined: it came to nothing (`notLooked` says why). */
	private async lookOnce(text: string, token: CancellationToken): Promise<ILook | undefined> {
		const { host, store, budget } = this;
		const limit = budget.reached();
		if (limit === 'token_budget' || limit === 'timeout') {
			this.notLooked = describeStopReason(limit);
			return undefined;
		}
		const { list, documents } = this;
		await this.listing;
		const commands = !!host.runCheck;
		const tools = [...host.readTools, ...lookTools({ commands, shell: host.shell, programs: host.programs })];
		const what = 'try the finished work';
		const place: IJobPlace = { role: 'verifier', task: TASK, step: STEP, attempt: this.attempt.n };
		const screen = host.worker(LOOK, 'verifier');
		const ids = new Map<IAgentToolCall, IAgentToolCall>();
		const own = (call: IAgentToolCall) => {
			let c = ids.get(call);
			if (!c) {
				ids.set(call, c = { ...call, id: this.newId(LOOK, call.id) });
			}
			return c;
		};
		let verdict: IVerdict | undefined;
		let findings: IFinding[] = [];
		let answers = 0;
		let problem = '';
		/** What its commands printed. */
		const printed: string[] = [];
		const proofs = new Map<string, ICheckCommandResult | undefined>();
		const askedProof = new Set<string>();
		/** The cases it calls right although something else was seen, until it says something new about them. */
		let other: ReadonlyMap<string, string> | undefined;
		const startedAt = Date.now();
		this.slow.forNext();
		store.add({ e: 'asks', role: 'verifier', what, task: TASK, on: STEP });
		const { loop } = host;
		let r: IAgentLoopResult | undefined;
		try {
			const changes = await this.allChanges();
			const diff = diffsText(changes, DIFF_CHARS);
			const more = pointsOfChanges(changes);
			if (more) {
				list.add(more, []);
			}
			const time = budget.timeLeftMs();
			r = await runAgentLoop(host.transport, {
				provider: host.provider, effort: loop.effort, reach: loop.reach, userImages: loop.userImages, maxInputChars: loop.maxInputChars, toolResultLimit: loop.toolResultLimit,
				systemPrompt: `${loop.systemPrompt}\n\n${lookPrompt(commands)}`,
				userMessage: lookRequest({ message: host.userMessage, rules: host.rules, known: this.known, diff, did: this.did, ...(commands ? { ran: this.slow.list } : { answer: text }), list: list.size ? list.text() : undefined, language: host.language }),
				tools, maxSteps: LOOK_TURNS, ...(time !== undefined ? { timeLimitMs: time } : {}),
				longRun: { contextTokens: loop.longRun?.contextTokens, wrapUp: { fraction: 0.85, reserveSteps: 3, toolsOffAtStepsLeft: 1 } },
				languageRule: 'Reply with the JSON only, as described at the start.'
			}, {
				stepLimit: () => LOOK_TURNS + answers * LOOK_TURNS_AGAIN,
				tokenLimit: () => budget.tokenLimitFor(LOOK),
				invokeTool: async (sent, t) => {
					const call = own(sent);
					if (call.name === LIST_POINTS_TOOL) {
						return list.add(call.args, documents);
					}
					if (call.name === TRY_COMMAND_TOOL && host.runCheck) {
						if (!list.size) {
							return { text: LIST_FIRST, isError: true };
						}
						const command = String(call.args.command ?? '').trim();
						if (!command) {
							return { text: 'There is no "command".', isError: true };
						}
						const seconds = Math.min(TRY_SECONDS.most, Math.max(1, Number(call.args.seconds) || TRY_SECONDS.usual));
						const before = call.args.before === true || call.args.before === 'true';
						const had = before ? undefined : this.slow.again(command);
						if (had !== undefined) {
							printed.push(had);
							return { text: had };
						}
						const ran = await (before ? this.tryBefore(command, text, seconds, t) : this.tryOut(command, text, seconds, t));
						if (!ran.isError) {
							printed.push(ran.text);
						}
						return { text: ran.text, ...(ran.isError ? { isError: true } : {}) };
					}
					return host.readTools.some(x => x.name === call.name) ? host.read(call, t) : { text: `There is no tool ${call.name} here.`, isError: true };
				},
				onEvent: ev => {
					if (ev.kind === 'usage') {
						budget.addTokens(ev.usage, LOOK, ev.model);
					}
					screen.onEvent(ev.kind === 'tool_call' || ev.kind === 'tool_result' || ev.kind === 'sent_back' ? { ...ev, call: own(ev.call) } : ev, place);
				},
				onWriting: reply => screen.onWriting?.(reply, place),
				onAnswer: async (reply, _left, t) => {
					answers++;
					if (!list.size) {
						problem = 'it wrote no list of what was asked for';
						return answers < LOOK_ANSWERS ? LIST_FIRST : undefined;
					}
					const now = readVerdict(reply, list);
					if (typeof now === 'string') {
						problem = now;
						return answers < LOOK_ANSWERS ? `${now} ${lookReply(commands)}` : undefined;
					}
					for (const { what, ...w } of now.beside) {
						now.wrong.push({ ...w, what, id: list.also(what) });
					}
					const read = verdict = laterVerdict(verdict, now);
					findings = await this.proven(read.wrong, text, proofs, t);
					// (a proof is put right once. After that the finding goes back without one, and whether it is right then is not checked)
					const noProof = findings.filter(f => f.noProof && !askedProof.has(f.id));
					noProof.forEach(f => askedProof.add(f.id));
					const last = answers >= LOOK_ANSWERS || t.isCancellationRequested;
					other = other ? new Map([...other].filter(([id]) => !now.says.has(id))) : last ? undefined : await this.compare(read, list, printed, t);
					const missing = [...withoutVerdict(read, list), ...(answers > 1 ? other?.keys() ?? [] : [])];
					return !last && (missing.length || noProof.length || other?.size) ? verdictAgain(missing, noProof, answers > 1 ? undefined : other) : undefined;
				}
			}, token);
		} finally {
			screen.dispose();
			const error = token.isCancellationRequested || verdict ? undefined : host.mask(r?.error || problem || (r ? describeStopReason(r.stopReason) : 'It could not begin'));
			store.add({ e: 'use', role: 'verifier', what, task: TASK, on: STEP, model: host.provider.model, calls: r?.steps ?? 0, input: r?.usage.input ?? 0, output: r?.usage.output ?? 0, ms: Date.now() - startedAt, ...(error ? { error } : {}) });
			this.notLooked = verdict ? undefined : error;
		}
		return verdict && { list, verdict: notSeen(verdict, other), findings, text };
	}

	/** The documents and tickets that belong to the request. */
	private get documents(): readonly IJobSource[] {
		return this.known.filter(k => k.kind === 'file' || k.kind === 'ticket');
	}

	/**
	 * Writes down what was asked for, with its cases, while the work goes on: from the words of the user alone, so nothing
	 * in it is bent to what the work does. It costs no time, and the user sees from the beginning what is looked at in the
	 * end. Never throws: without a list the look writes it.
	 */
	private async writeList(): Promise<void> {
		const { host, store, list } = this;
		const { requirements } = store.job;
		if (requirements.length) {
			// (Continue: the list of the run before is tried again as a whole)
			list.add({ points: requirements.filter(r => r.state !== 'dropped').map(r => ({ from: 'request', point: r.quote ?? r.title, cases: r.doneWhen })) }, []);
			return;
		}
		let more = 1;
		await this.aside(LIST, 'write down what was asked for', {
			systemPrompt: LIST_PROMPT, userMessage: listRequest({ message: host.userMessage, rules: host.rules, known: this.known, language: host.language }), tools: [...host.readTools, ...lookTools({ commands: false })], maxSteps: LIST_TURNS
		}, {
			invokeTool: async (call, t) => {
				if (call.name !== LIST_POINTS_TOOL) {
					return host.readTools.some(x => x.name === call.name) ? host.read({ ...call, id: `${LIST}/${call.id}` }, t) : { text: `There is no tool ${call.name} here.`, isError: true };
				}
				const got = list.add(call.args, this.documents);
				return got.isError ? { text: got.text, isError: true } : { text: got.text, ...(got.complete || !more-- ? { final: true } : {}) };
			},
			onAnswer: () => list.size ? undefined : LIST_FIRST
		}, () => list.size ? undefined : 'It wrote no list', this.listStop.token);
		if (!store.job.end) {
			this.noteList();
		}
	}

	/** Compares what was seen with what must come out, by somebody who did not try it. Nothing when that comes to nothing. */
	private async compare(verdict: IVerdict, list: LookList, printed: readonly string[], token: CancellationToken): Promise<ReadonlyMap<string, string>> {
		const other = new Map<string, string>();
		await Promise.all(compareRequests(verdict, list, printed).map((userMessage, i) => {
			let said = false;
			return this.aside(`${COMPARE}${i + 1}`, 'compare what was seen with what was asked for', { systemPrompt: COMPARE_PROMPT, userMessage, tools: [], maxSteps: 2 }, {
				invokeTool: async () => ({ text: 'There are no tools.', isError: true }),
				onAnswer: reply => {
					const now = readCompared(reply, verdict);
					now?.forEach(o => other.set(o.id, o.why));
					said ||= !!now;
					return now ? undefined : 'Reply with the JSON only.';
				}
			}, () => said ? undefined : 'Its reply could not be read', token);
		}));
		return other;
	}

	/** What nobody could show to be right after the corrections: whether it is still wrong, was dealt with, or its command cannot tell. */
	private async stillWrong(open: readonly IStillOpen[], list: LookList, token: CancellationToken): Promise<ReturnType<typeof readStillWrong>> {
		const { points } = this.host;
		const { before } = this.attempt;
		const corrected = before && points ? diffsText(await points.since(before, [...this.changedNow]), DIFF_CHARS) : '';
		let said: ReturnType<typeof readStillWrong>;
		await this.aside(STILL, 'see whether what was wrong is still wrong', { systemPrompt: STILL_WRONG_PROMPT, userMessage: stillWrongRequest(open, list, corrected, this.text), tools: [], maxSteps: 2 }, {
			invokeTool: async () => ({ text: 'There are no tools.', isError: true }),
			onAnswer: reply => (said = readStillWrong(reply)) ? undefined : 'Reply with the JSON only.'
		}, () => said ? undefined : 'Its reply could not be read', token);
		return said;
	}

	/** A short question to the model beside the conversation. Never throws: `problem` says what it came to, and the run goes on without it. */
	private async aside(who: string, what: string, request: Pick<IAgentLoopRequest, 'systemPrompt' | 'userMessage' | 'tools' | 'maxSteps'>, callbacks: Pick<IAgentLoopCallbacks, 'invokeTool' | 'onAnswer'>, problem: () => string | undefined, token: CancellationToken): Promise<void> {
		const { host, store, budget } = this;
		const { loop } = host;
		const startedAt = Date.now();
		store.add({ e: 'asks', role: 'verifier', what, task: TASK });
		const screen = host.worker(who, 'verifier');
		let r: IAgentLoopResult | undefined;
		let error: string | undefined;
		try {
			const time = budget.timeLeftMs();
			r = await runAgentLoop(host.transport, {
				provider: host.provider, effort: loop.effort, reach: loop.reach, userImages: loop.userImages, maxInputChars: loop.maxInputChars, ...request, ...(time !== undefined ? { timeLimitMs: time } : {})
			}, {
				...callbacks,
				tokenLimit: () => budget.tokenLimitFor(who),
				onEvent: ev => {
					if (ev.kind === 'usage') {
						budget.addTokens(ev.usage, who, ev.model);
					}
					screen.onEvent(ev.kind === 'tool_call' || ev.kind === 'tool_result' || ev.kind === 'sent_back' ? { ...ev, call: { ...ev.call, id: `${who}/${ev.call.id}` } } : ev, { role: 'verifier', task: TASK });
				}
			}, token);
		} catch (err) {
			error = err instanceof Error ? err.message : String(err);
		} finally {
			screen.dispose();
			error = token.isCancellationRequested ? undefined : (error ?? r?.error) || problem();
			store.add({ e: 'use', role: 'verifier', what, task: TASK, model: host.provider.model, calls: r?.steps ?? 0, input: r?.usage.input ?? 0, output: r?.usage.output ?? 0, ms: Date.now() - startedAt, ...(error ? { error: host.mask(error) } : {}) });
		}
	}

	/** The points are the requirements of the job, their cases the test cases of its step. */
	private noteList(findings: readonly IFinding[] = []): void {
		const { store, host, task, step } = this;
		const mask = (t: string) => host.mask(t);
		for (const p of this.list.points) {
			const id = `R${p.n}`;
			const doneWhen = p.cases.map(c => mask(c.text));
			if (store.job.requirements.find(r => r.id === id)?.doneWhen.length !== doneWhen.length) {
				store.add({ e: 'req', id, title: mask(oneLine(p.point, 160)), quote: mask(p.point), doneWhen });
			}
			for (const c of p.cases) {
				const f = findings.find(x => x.id === c.id);
				const id = this.caseId(c.id);
				if (!step.cases.some(x => x.id === id)) {
					const [covers, what] = this.wordsOf(c.id);
					store.add({ e: 'case', id, covers, what, how: f?.proof ? 'command' : 'look', kind: 'new', by: 'verifier', ...(f?.proof ? { command: mask(f.proof) } : {}) });
				}
			}
		}
		const serves = this.list.points.map(p => `R${p.n}`);
		if (serves.length !== task.serves.length) {
			store.add({ e: 'task', id: TASK, title: task.title, serves, output: task.output, doneWhen: task.doneWhen, size: task.size, by: task.by });
		}
	}

	private changedSoFar(): { readonly from: string | undefined; readonly paths: readonly string[] } {
		const { attempts } = this.step;
		return { from: attempts.find(a => a.before)?.before, paths: [...new Set(attempts.flatMap(a => a.files.map(f => f.path)))] };
	}

	/** Every file the job changed, as it was before and as it is now. */
	private async allChanges(): Promise<readonly IFileBeforeAfter[]> {
		const { from, paths } = this.changedSoFar();
		return from && this.host.points && paths.length ? this.host.points.since(from, paths) : [];
	}

	/**
	 * `answer`: the final answer of the AI, which the command can read. What the command changes in the project goes back
	 * right after it (loneTest.ts): every try begins with the finished work, and nothing of a try stays with the user.
	 */
	private async tryOut(command: string, answer: string, seconds: number, token: CancellationToken): Promise<ITried> {
		const { host, store } = this;
		const result = await runTestAlone(host, (c, s, t) => host.runCheck!(/\bANSWER\b/.test(c) ? `export ANSWER='${answer.replaceAll(`'`, `'\\''`)}'\n${c}` : c, s, t), {
			id: 'of the finished work', command, timeoutSec: seconds, allBack: true, toldBeside: this.toldBeside, toldGone: this.toldGone,
			note: text => {
				const kind = text.replace(/restore point \d+/g, 'a restore point');
				if (!this.toldTries.has(kind)) {
					this.toldTries.add(kind);
					store.add({ e: 'note', text: host.mask(text) });
				}
			}
		}, token);
		const head = result.notRun !== undefined ? `Not run: ${result.notRun}` : result.timedOut ? `Stopped after ${result.stoppedAfter ?? seconds} seconds.` : `exit_code: ${result.exitCode}`;
		const text = `${head}\n${result.output.trim() || '(it printed nothing)'}`;
		if (!result.changed.length && result.notRun === undefined && !result.timedOut) {
			this.slow.add(command, text, result.ms);
		}
		return { result, text: `${text}${result.changed.length ? `\n(It changed ${someNames(result.changed)} in the project. That is not kept: the next command begins with the finished work again.)` : ''}`, ...(result.notRun !== undefined ? { isError: true } : {}) };
	}

	/** A command on the files as they were before the work: only so it is seen whether something is as before. The work comes back right after it. */
	private async tryBefore(command: string, answer: string, seconds: number, token: CancellationToken): Promise<{ readonly text: string; readonly isError?: boolean }> {
		const { points } = this.host;
		const { from, paths } = this.changedSoFar();
		if (!paths.length) {
			const { text, isError } = await this.tryOut(command, answer, seconds, token);
			return { text: `(No file was changed by the work, so this is how it is now.)\n${text}`, isError };
		}
		if (buildsProgram(command) && !/\bmktemp\b|\/tmp\/|\bTMPDIR\b/.test(command)) {
			return { text: BUILD_BEFORE, isError: true };
		}
		const work = from && await points?.keep('the finished work', true);
		if (!points || !from || !work) {
			return { text: NO_COPY, isError: true };
		}
		// (what no copy is kept of cannot come back: it stays where it is all the time)
		const stays = (await points.since(work, paths)).map(f => f.path);
		const moves = paths.filter(p => !stays.includes(p));
		const over = await points.tryOut(from, work, moves, this.task.title);
		let ran: ITried | undefined;
		let isThere = false;
		try {
			const left = await points.putBack(from, moves, true);
			isThere = (await points.since(work, moves)).length > 0;
			ran = isThere ? await this.slowAside(() => this.tryOut(command, answer, seconds, token)) : undefined;
			const not = [stays.length ? `No copy: ${someNames(stays)}.` : '', left ?? ''].filter(x => x).join(' ');
			return ran ? { text: `${not ? `(Not all files are as before. ${not})\n` : ''}${ran.text}${ran.result.built?.length ? `\n(It built ${someNames(ran.result.built)} from the old files. Build the finished work again now, before you try anything else.)` : ''}`, isError: ran.isError } : { text: NO_COPY, isError: true };
		} finally {
			const lost = isThere ? await points.putBack(work, moves, true) : undefined;
			if (lost) {
				this.store.add({ e: 'note', text: this.host.mask(`After a try on the files from before the work, not all of the work could be brought back. ${lost}`) });
			}
			if (ran?.result.built?.length) {
				this.store.add({ e: 'note', text: this.host.mask(`A try on the files from before the work built ${someNames(ran.result.built)} from them. Build the program again before you use it.`) });
			}
			await over();
			await (lost ? points.release(work, 'the finished work', moves) : points.release(work));
		}
	}

	/** What is seen on the old files says nothing about the finished work. */
	private async slowAside<T>(work: () => Promise<T>): Promise<T> {
		const had = this.slow;
		this.slow = new SlowCommands();
		try {
			return await work();
		} finally {
			this.slow = had;
		}
	}

	/** Runs the proofs, each once: a finding keeps only a proof that fails now. */
	private async proven(wrong: readonly IWrong[], answer: string, ran: Map<string, ICheckCommandResult | undefined>, token: CancellationToken): Promise<IFinding[]> {
		const out: IFinding[] = [];
		for (const w of wrong) {
			if (w.proof && !ran.has(w.proof) && !token.isCancellationRequested) {
				ran.set(w.proof, await this.prove(w.proof, answer, token));
			}
			const r = w.proof ? ran.get(w.proof) : undefined;
			const isBroken = !!r && (looksBroken(r.output, r.exitCode) || unreadableCommand(r.output) !== undefined);
			const noProof = !r ? undefined : r.notRun !== undefined ? `it did not run (${r.notRun})` : r.timedOut ? 'it did not come to an end' : r.exitCode === 0 ? 'it ends with 0 now' : isBroken ? `the command itself cannot run: ${cutMiddle(r.output.trim(), 400)}` : undefined;
			out.push(r && !noProof ? { ...w, output: r.output.trim() } : { ...w, proof: undefined, ...(noProof ? { noProof } : {}) });
		}
		return out;
	}

	private async prove(proof: string, answer: string, token: CancellationToken): Promise<ICheckCommandResult | undefined> {
		return this.host.runCheck && (await this.tryOut(proof, answer, TRY_SECONDS.usual, token)).result;
	}

	/** What the look saw goes into the job. */
	private noteLook({ list, verdict, findings }: ILook): void {
		this.noteList(findings);
		for (const id of list.ids()) {
			const wrong = findings.filter(x => x.id === id);
			if (wrong.length) {
				this.got(id, 'fail', wrong.map(f => f.what || f.seen).join('; '), wrong.flatMap(f => [f.seen, f.output ?? '']).filter(x => x).join('\n'));
			} else if (verdict.right.has(id)) {
				this.got(id, 'pass', undefined, verdict.right.get(id));
			} else {
				this.got(id, 'not_run', verdict.notTried.find(x => x.id === id)?.why || SAYS_NOTHING);
			}
		}
		this.noteRequirements(list);
	}

	/** The test case of the job ("T1/S1/C7") for a number of the list ("2.3"). In a run that goes on it has one already. */
	private caseId(n: string): string {
		let id = this.caseIds.get(n);
		if (!id) {
			const { cases } = this.step;
			const [covers, what] = this.wordsOf(n);
			id = cases.find(c => c.covers === covers && c.what === what)?.id ?? `${STEP}/C${1 + Math.max(0, ...cases.map(c => Number(/\d+$/.exec(c.id)?.[0] ?? 0)))}`;
			this.caseIds.set(n, id);
		}
		return id;
	}

	private wordsOf(n: string): readonly [covers: string, what: string] {
		const { point, case: c } = this.list.caseOf(n)!;
		return [this.host.mask(oneLine(point.point, 300)), this.host.mask(c.text)];
	}

	private got(id: string, got: CaseResult, why?: string, evidence?: string): void {
		const { mask } = this.host;
		this.store.add({ e: 'got', on: STEP, n: this.attempt.n, id: this.caseId(id), got, ...(why ? { why: mask(why) } : {}), ...(evidence ? { evidence: mask(evidence) } : {}) });
	}

	private noteRequirements(list: LookList): void {
		const { check } = this.attempt;
		for (const p of list.points) {
			const failed = p.cases.flatMap(c => check.filter(r => r.id === this.caseId(c.id) && r.got === 'fail').map(r => ({ c, r })));
			const state = !failed.length ? 'met' : failed.length < p.cases.length ? 'partly' : 'not_met';
			this.store.add({ e: 'req_state', id: `R${p.n}`, state, ...(failed.length ? { missing: inOneLine(failed.map(({ c, r }) => this.host.mask(r.why ? `${c.text}: ${r.why}` : c.text))) } : {}) });
		}
	}

	/** After the corrections: the proofs run once more. Nobody looks again. */
	private async lookAgain({ list, verdict, findings, text: before }: ILook, token: CancellationToken): Promise<void> {
		const { text } = this;
		const isChanged = this.changedNow.size > 0;
		const tried: { finding: IFinding; is: 'right' | 'wrong' | 'open'; output?: string; why?: string }[] = [];
		for (const finding of findings) {
			const { proof } = finding;
			if (!proof || token.isCancellationRequested) {
				tried.push({ finding, is: 'open' });
			} else if (!isChanged && !/\bANSWER\b/.test(proof)) {
				// (the same command on the same files says the same)
				tried.push({ finding, is: 'wrong', output: finding.output });
			} else {
				const r = (await this.prove(proof, text, token))!;
				const why = r.notRun !== undefined ? `its command did not run (${oneLine(r.notRun)})` : r.timedOut ? 'its command did not come to an end' : undefined;
				tried.push({ finding, is: why ? 'open' : r.exitCode === 0 ? 'right' : 'wrong', output: r.output.trim(), why });
			}
		}
		const unsure = tried.filter(t => t.is !== 'right');
		const said = unsure.length && (isChanged || text !== before) ? await this.stillWrong(unsure, list, token) : undefined;
		unsure.forEach((t, i) => {
			const now = said?.get(i + 1);
			if (t.is === 'wrong') {
				t.is = now?.is === 'command' ? 'open' : 'wrong';
				t.why = now?.is === 'command' ? `the command that showed it cannot tell${now.why ? `: ${now.why}` : ''}` : undefined;
			} else if (now?.is === 'wrong' || (!now && !isChanged)) {
				t.is = 'wrong';
				t.why = now?.why;
			}
		});
		for (const id of list.ids()) {
			const mine = tried.filter(t => t.finding.id === id);
			const what = (all: typeof mine) => all.map(t => t.finding.what || t.finding.seen).join('; ');
			const [wrong, open] = [mine.filter(t => t.is === 'wrong'), mine.filter(t => t.is === 'open')];
			const seen = verdict.right.get(id);
			if (wrong.length) {
				this.got(id, 'fail', what(wrong), wrong.map(t => t.output || t.why || t.finding.seen).join('\n'));
			} else if (open.length) {
				this.got(id, 'not_run', `It was wrong (${what(open)}). Something was changed after that, and nobody could try whether it is right now${open[0].why ? `: ${open[0].why}` : ''}`);
			} else if (mine.length) {
				this.got(id, 'pass', undefined, mine.map(t => t.output).join('\n'));
			} else if (seen !== undefined) {
				this.got(id, 'pass', undefined, `Before the corrections: ${seen}`);
			} else {
				this.got(id, 'not_run', verdict.notTried.find(x => x.id === id)?.why || SAYS_NOTHING);
			}
		}
		if (token.isCancellationRequested) {
			return;
		}
		this.noteRequirements(list);
		const [wrong, open] = ['wrong', 'open'].map(is => tried.filter(t => t.is === is).length);
		const all = `The ${findings.length === 1 ? 'thing that was wrong' : `${findings.length} things that were wrong`}`;
		this.judge('continue', wrong ? 'partial' : 'progress', wrong ? `${wrong} of the ${findings.length} things that were wrong ${wrong === 1 ? 'is' : 'are'} still open. The user is told` : open ? `${all}: nobody could try ${open === findings.length ? 'whether it is right now' : `${open} of them again`}. The user is told` : `${all} ${findings.length === 1 ? 'is' : 'are'} put right`);
	}

	// ----- the end -----

	private end(result: IAgentLoopResult): IJobResult {
		const { store, budget, host, step, task } = this;
		const { job } = store;
		const { check, judgment, report } = this.attempt;
		const cancelled = this.token.isCancellationRequested;
		// (the turn that brought the accepted answer may have been the last one the user allows)
		const accepted = !!judgment && judgment.decision === 'continue';
		const reason: AgentStopReason | undefined = cancelled ? 'cancelled' : result.stopReason === 'done' || result.stopReason === 'no_progress' && (this.text || this.notReached) || accepted ? undefined : result.stopReason;
		const silent = !reason && !this.text && this.notReached === undefined;
		if (!reason && !accepted && !silent && this.notReached === undefined) {
			store.add({ e: 'judge', on: STEP, n: this.attempt.n, by: 'program', progress: 'progress', decision: 'continue', why: `${NOBODY_LOOKED}: ${this.notLooked ?? 'the check came to nothing'}` });
		}
		if (reason || silent || this.notReached !== undefined) {
			const why = this.notReached ?? (silent ? SILENT : describeStopReason(reason!, result.error && host.mask(result.error)));
			if (!report && !reason) {
				store.add({ e: 'report', on: STEP, n: this.attempt.n, by: this.notReached !== undefined ? 'blocked' : 'text', ...(this.notReached !== undefined ? { kind: 'impossible' as const } : {}), text: host.mask(why) });
			}
			store.add({ e: 'step_state', id: STEP, state: reason ? 'waiting' : 'failed', why });
			if (!isEnded(task)) {
				store.add({ e: 'task_state', task: TASK, state: reason ? 'cancelled' : 'failed', why });
			}
		} else {
			const open = check.filter(r => r.got !== 'pass').length;
			store.add({ e: 'step_state', id: STEP, state: accepted && !open ? 'accepted' : 'unproven', ...(!accepted ? { why: `${NOBODY_LOOKED}: ${this.notLooked ?? 'the check came to nothing'}` } : {}) });
			const files = [...new Map(step.attempts.flatMap(a => a.files).map(f => [f.path, f])).values()];
			store.add({ e: 'result', task: TASK, text: host.mask(this.text), files });
			store.add({ e: 'task_state', task: TASK, state: 'completed' });
		}
		const open = openPoints(job);
		const state: JobEnd = reason === 'error' ? 'error' : reason ? 'stopped' : open.length ? 'not_done' : 'done';
		store.add({ e: 'end', state, ...(reason ? { why: describeStopReason(reason, result.error && host.mask(result.error)) } : open.length ? { why: open[0] } : {}) });
		const use = budget.total();
		return {
			finalText: oneAiAnswer(host.mask(this.text || result.finalText), job, step),
			stopReason: reason ?? (state === 'not_done' ? 'no_progress' : 'done'),
			steps: use.turns, toolCalls: this.calls - this.callsBefore, usage: use.usage, usageByModel: use.byModel,
			notices: [...this.loopNotices, ...job.notes.slice(this.notesBefore).map(n => n.text)],
			...(result.wrappedUp ? { wrappedUp: result.wrappedUp } : {}),
			...(reason && result.error ? { error: host.mask(result.error) } : {}),
			...(result.unreachable ? { unreachable: true } : {}),
			...(state !== 'done' ? { progress: { recent: host.mask(job.goal) } } : {}),
			job, open,
			...(silent ? { emptyAnswer: true } : {}),
			...(this.notReached !== undefined ? { notReached: this.notReached } : {}),
			...(this.answer ? { answer: this.answer.value } : {})
		};
	}
}
