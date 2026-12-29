/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { equals } from '../../../../../base/common/arrays.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { isEqualOrParent } from '../../../../../base/common/extpath.js';
import { relative } from '../../../../../base/common/path.js';
import { isLinux } from '../../../../../base/common/platform.js';
import { withLanguageRule } from '../../common/answerLanguage.js';
import { AgentLoopEvent, AgentStopReason, describeStopReason, IAgentAnswerReply, IAgentLoopCallbacks, IAgentLoopRequest, IAgentLoopResult, IAgentToolBudget, IAgentToolCall, IAgentToolOutcome } from '../../common/agentLoop.js';
import { IFileBeforeAfter } from '../../common/fileProgress.js';
import { parseJsonAnswer } from '../../common/aiAgentConfig.js';
import { backgroundIdOf, RUN_COMMAND_TOOL } from '../../common/codingTools.js';
import { notRunHead } from '../../common/notRun.js';
import { someNames } from '../../common/restorePoints.js';
import { errorAsReason } from '../../common/writtenCalls.js';
import { buildsProgram, inFolder } from '../../common/orchestration/builtProgram.js';
import { looksBroken, unreadableCommand } from '../../common/orchestration/checkText.js';
import { callWords, diffsText } from '../../common/orchestration/jobFacts.js';
import { fallbackIntake } from '../../common/orchestration/jobGraph.js';
import { AttemptStart, CaseResult, currentAttempt, IJobAttempt, IJobFile, IJobRequirement, IJobStep, IJobTask, isEnded, JobEnd, JobStore, ONE_AI, SILENT, stepId, stepOf, taskOf, tokensOf } from '../../common/orchestration/jobModel.js';
import { IJobSource } from '../../common/orchestration/jobPrompts.js';
import { openPoints } from '../../common/orchestration/jobText.js';
import { IWorkNow, LongChecks } from '../../common/orchestration/longChecks.js';
import { INotAsAsked, notAsAskedMessage, OWN_RESULTS_PROMPT, OwnResults, ownResultsRequest, readNotAsAsked } from '../../common/orchestration/ownResults.js';
import { SaidNow } from '../../common/orchestration/saidNow.js';
import { casesNamed, pointsSaid, pointsToName, withPoints } from '../../common/orchestration/saidPoints.js';
import {
	bothOutputs, COMPARE_PROMPT, compareRequests, findingsMessage, GO_ON_WITHOUT, goOnText, IDoubt, IFinding, IOutput, IRan, IStillOpen, ISuspect, IVerdict, IWrong, isCode, LIST_FIRST, laterVerdict, LIST_POINTS_TOOL, LIST_PROMPT, listRequest, LookList, lookPrompt, lookReply, lookRequest, lookTools, NO_COMMANDS, NOBODY_LOOKED, notSeen, ONE_AI_RULES, ONE_AI_SUMMARY, oneAiAnswer, ONLY_READ, ownWordsText,
	pointsOfChanges, printedOf, READ_PROMPT, readCompared, readRequest, readStillWrong, readSuspects, readVerdict, saysToo, STILL_WRONG_PROMPT, stillWrongRequest, suspectsText, TRY_COMMAND_TOOL, TRY_SECONDS, verdictAgain, withoutVerdict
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
const READ = `${TASK}-read`;
const STILL = `${TASK}-still-wrong`;
const OWN = `${TASK}-own-results`;
const SAYS_NOTHING = 'The check says nothing about it';
/** The model turns of the list: it may have to read what the request names. */
const LIST_TURNS = 20;
/** The model turns of the one who reads the changes. */
const READ_TURNS = 10;
/** The model turns of the look. Close to them it is told to give its verdict. */
const LOOK_TURNS = 80;
/** ... and so many more when its reply cannot be used, or leaves cases out. */
const LOOK_TURNS_AGAIN = 15;
const LOOK_ANSWERS = 3;
const DIFF_CHARS = 60_000;
const NOTE_CHANGES_MS = 120_000;
/** A command that took so long is not run a second time on the same files: what came out the first time counts. */
const SLOW_MS = 10_000;
const NO_OLD = 'Nobody saw what came out before the work, so nobody knows whether it is the same';
const NOT_SEEN = 'It was only read, and nothing that came out shows it';
const DISAGREE = 'One AI calls it right, another one does not';
const STOPPED = 'Stopped before anybody could tell';
/** What was compared of a case: when it is the same again, nobody compares it again. */
const seenOf = (...seen: readonly unknown[]) => JSON.stringify(seen);
/** Python would keep what it made of an old file, and take it for the new one that comes back in the same second with the same length. */
const NO_PYC = 'export PYTHONDONTWRITEBYTECODE=1\n';
const NO_COPY = 'There is no copy of the files as they were before the work.';
const ONLY_NOW = '(There are no old files to try it on: this is the finished work only.)\n';
const BUILD_BEFORE = 'Not run: what a build makes would stay in the project, made from the old files. Copy the project to a temporary folder in the same command (mktemp -d), and build and run it there.';
/** What was built stays when the old files come back. */
const BUILT = 'what was built from the finished work was still there: when the command starts that, it is the new one both times';
const BUILD_ASIDE = 'To see the old one, copy the project to a temporary folder in the same command (mktemp -d), and build and run it there.';

export const runOneAi: RunJob = (host, store, token) => new OneAi(host, store, token).run();

interface ILook {
	readonly list: LookList;
	readonly verdict: IVerdict;
	readonly findings: readonly IFinding[];
	/** The final answer it was about. */
	readonly text: string;
}

/** `plain`: what came out, without what AnyAgent has to say about it. */
interface ITried { readonly text: string; readonly plain: string; readonly isError?: boolean; /** What it built. */ readonly built: readonly string[] }
/** A command that ran on the files as they were before the work. */
interface ITriedBefore { readonly text: string; readonly plain: string; readonly but?: string; /** What it built from the old files. */ readonly built: readonly string[] }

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

	/** What came out, when it ran on these files. */
	outputOf(command: string): string | undefined {
		return this.all.get(command.trim())?.output;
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
	/** The stage of a point, by its number. */
	private readonly stages = new Map<number, string>();
	private listing: Promise<void> = Promise.resolve();
	private isListed = false;
	/** What the one who works was told of the numbers of the points. */
	private named: string | undefined;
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
	private readonly longChecks = new LongChecks();
	/** AI-83: what its calls gave, until somebody has read it. */
	private ownResults: OwnResults | undefined = new OwnResults();
	/** The answer that went back because of them. */
	private inHand: { readonly text: string; readonly answer: { readonly value: unknown } | undefined } | undefined;
	private readonly beganAt = Date.now();
	/** What the one who works is told after this turn. */
	private readonly toTell: { readonly text: string; readonly why: string }[] = [];
	/** The files are the finished work only between two tries. */
	private files: Promise<unknown> = Promise.resolve();
	/** The notes of a try that were said already: a command of the look may change the same file ten times. */
	private readonly toldTries = new Set<string>();
	private readonly toldBeside = new Set<string>();
	private toldNoCommands = false;
	/** There are cases that only show when something is run, and nothing could be run. */
	private onlyRead = false;
	/** The requirements that are being corrected, with the verdict from before: it counts again when nobody looks any more. */
	private readonly corrected = new Map<string, Pick<IJobRequirement, 'state' | 'missing'>>();
	/** A command of the look built the program from the finished work. */
	private built = false;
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
			this.longChecks.goesOn(store.events.filter(e => e.e === 'action'));
			this.begin(goesOn);
			this.listing = this.writeList().then(() => { this.isListed = true; });
			result = await this.converse(goesOn ? goOnText(host.leftAt?.(TASK), openBefore) : host.context ? `What was before:\n${host.context}` : undefined);
			result.notices.forEach(n => this.loopNotices.add(n));
			if (this.inHand && !this.looked && this.notReached === undefined && !this.token.isCancellationRequested) {
				// (AI-83: no second answer came, for it had no turns left: the first one counts, and somebody looks at the work as ever)
				this.answer ??= this.inHand.answer;
				await this.finished(this.inHand.text, this.token);
			}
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
		this.beginCorrections();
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
		const named = () => this.named;
		return runAgentLoop(host.transport, {
			...loop,
			tools: withPoints(loop.tools),
			provider: host.provider,
			systemPrompt: `${loop.systemPrompt}\n\n${ONE_AI_RULES}`,
			userMessage,
			maxSteps: budget.stepLimitFor(TASK),
			...(time !== undefined ? { timeLimitMs: time } : {}),
			longRun: { ...loop.longRun, get baseUserMessage() { return named() ? `${userMessage}\n\n${named()}` : userMessage; }, notes: ONE_AI_SUMMARY }
		}, {
			invokeTool: (call, t, b) => this.invoke(call, t, b),
			onAnswer: (text, { stepsLeft }, t) => this.answered(text, t, stepsLeft !== 0),
			onTurnEnd: async () => {
				if (this.changedNow.size > this.noted.files && Date.now() - this.noted.at > NOTE_CHANGES_MS) {
					await this.noteChanges();
				}
				// (UI-250: noted when it is really told: what it does next is what it made of it)
				const tell = this.toTell.splice(0);
				tell.forEach(t => this.noteTold(`AnyAgent told the AI: ${t.text.replace(/\n/g, ' ')}`, t.why));
				return { say: [...tell.map(t => t.text), this.namePoints()].filter(t => t).join('\n\n') || undefined };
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

	private noteTold(text: string, why: string): void {
		const { mask } = this.host;
		this.store.add({ e: 'note', text: mask(text), progress: true, told: mask(why), on: STEP, n: this.attempt.n });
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
				store.add({ e: 'use', role: 'executor', what: 'work', task: TASK, on: STEP, model: ev.model, calls: ev.calls ?? 1, ...tokensOf(ev.usage), ms: Date.now() - this.turnStart });
				break;
			case 'notice':
				if (ev.told) {
					this.noteTold(ev.text, ev.told);
				}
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
				worker.onEvent({ ...ev, call: { ...pointsSaid(ev.call).call, id } }, { ...this.place(no), ...(ev.kind === 'tool_call' ? { target } : {}) });
				return;
			}
		}
		worker.onEvent(ev, this.place());
	}

	// ----- the tools -----

	private async invoke(sent: IAgentToolCall, token: CancellationToken, budget?: IAgentToolBudget): Promise<IAgentToolOutcome> {
		const { host, store, worker } = this;
		const { options } = host;
		const { id, no, said: words } = this.numbered(sent);
		const said = pointsSaid(sent);
		const call = { ...said.call, id };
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
			const say = await this.finished(JSON.stringify(call.args.answer ?? call.args, null, 2), token, { value: call.args.answer });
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
		const at = { e: 'action' as const, on: STEP, n: attempt.n, no, tool: call.name, target, ...(call.why ? { why: host.mask(call.why) } : {}), ...(words ? { said: words } : {}) };
		const command = this.commandOf(call);
		const had = command === undefined ? undefined : this.slow.again(command);
		if (had !== undefined) {
			return { text: had, notRun: { by: 'skipped' } };
		}
		// (AI-83: also what is to run in the background)
		const partFirst = call.name === RUN_COMMAND_TOOL && typeof call.args.command === 'string' ? this.longChecks.before(call.args.command, call.args.cwd) : undefined;
		if (partFirst !== undefined) {
			return { text: partFirst, notRun: { by: 'part_first' } };
		}
		this.listed.add(no);
		if (this.isListed) {
			this.worksOn(said.points);
		}
		this.beginPart(said.part);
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
		if (!outcome.blocked && !outcome.notRun) {
			this.ownResults?.add(call, outcome.text, changed, host.readTools.some(t => t.name === call.name));
		}
		const again = outcome.blocked || outcome.notRun ? undefined : this.longChecks.result(no, call.name, call.args, outcome.text, Date.now() - started, changed, () => this.workNow());
		if (again?.why !== undefined) {
			this.toTell.push({ text: again.text, why: again.why });
		}
		if (changed.length || (changes && command === undefined)) {
			this.slow.clear();
		} else if (command !== undefined && !outcome.isError && !outcome.blocked && !outcome.notRun && backgroundIdOf(call.args, outcome.text) === undefined) {
			// (one that goes on in the background has no result yet)
			this.slow.add(command, outcome.text, Date.now() - started);
		}
		if (changes === 'other' && !outcome.isError && !outcome.blocked && !outcome.notRun) {
			this.did.push(oneLine(`${call.name.replace(/^anyagent_/, '')} ${target}`, 300));
		}
		if (command !== undefined && !host.runCheck && (outcome.blocked || outcome.notRun)) {
			if (!this.toldNoCommands) {
				this.toldNoCommands = true;
				store.add({ e: 'note', text: NO_COMMANDS });
			}
			return { ...outcome, text: `${outcome.text}\n\n${GO_ON_WITHOUT}` };
		}
		const gone = newlyGone(outcome.gone, this.toldGone);
		if (gone.length) {
			store.add({ e: 'note', text: host.mask(`Deleted while a command ran (${inOneLine([String(call.args.command ?? '')])}): ${someNames(gone)}. Git ignores that, so there is no copy to bring back.`) });
		}
		// (AI-83: only a word beside the result, nothing to stop for)
		return again && again.why === undefined ? { ...outcome, told: [outcome.told, again.text].filter(t => t).join('\n') } : outcome;
	}

	/** What nobody has begun is known only when the calls say which points they are for. */
	private workNow(): IWorkNow {
		const { reqsNow: { working, worked } } = this.store.job;
		const begun = new Set([...working, ...worked]);
		return { ms: Date.now() - this.beganAt, ...(begun.size ? { open: this.list.asked.filter(p => !begun.has(`R${p.n}`)).map(p => `${p.n} ${cutMiddle(inOneLine([p.point]), 60)}`) } : {}) };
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

	/** Once, when the list is there: from then on the one who works can say with a call which points it is for. */
	private namePoints(): string | undefined {
		const { asked } = this.list;
		if (this.named !== undefined || !this.isListed || !asked.length) {
			return undefined;
		}
		if (asked.length === 1) {
			this.worksOn([asked[0].n]);
		}
		this.named = asked.length > 1 ? pointsToName(asked) : '';
		return this.named || undefined;
	}

	/** Its own word, and no verdict. A call that names no point is for the same ones as the call before it; one that names all of them says nothing of any. */
	private worksOn(said: readonly number[]): void {
		const { store, list: { points, asked } } = this;
		const on = points.filter(p => said.includes(p.n));
		if (!on.length) {
			return;
		}
		const working = asked.length > 1 && asked.every(p => on.includes(p)) ? [] : on.map(p => `R${p.n}`);
		if (!equals(working, store.job.reqsNow.working)) {
			store.add({ e: 'req_now', working });
		}
		const stage = working.length ? this.stages.get(on[0].n) : undefined;
		if (stage && stage !== store.job.stageNow) {
			store.add({ e: 'stage_now', id: stage });
		}
	}

	/** The part of the work that begins with this call, by its own word. The same name again is the same part. */
	private beginPart(said: string | undefined): void {
		const { store, store: { job: { parts, partNow } } } = this;
		const title = said && this.host.mask(said);
		if (title && (partNow === undefined || parts[partNow].title !== title)) {
			store.add({ e: 'part', id: `P${parts.length + 1}`, title });
		}
	}

	/** The look tries these cases now. */
	private checks(cases: readonly string[]): void {
		const { store, list } = this;
		const checking = [...new Set(cases.map(c => `R${list.caseOf(c)!.point.n}`))];
		if (!equals(checking, store.job.reqsNow.checking)) {
			store.add({ e: 'req_now', checking });
		}
	}

	/** A command of the look begins: the page has it with the cases it is for. What it gives back says that it is over. */
	private tries(command: string, cases: readonly string[], isProof = false): (printed?: readonly string[], notRun?: string) => void {
		const { store, attempt, host } = this;
		this.noteList(isProof ? cases.map(id => ({ id, proof: command })) : []);
		if (cases.length) {
			this.checks(cases);
		}
		const at = { e: 'look_try' as const, on: STEP, n: attempt.n, no: (attempt.tries?.length ?? 0) + 1, command: host.mask(command) };
		const started = Date.now();
		const ids = (of: readonly string[]) => [...new Set(of)].map(c => this.caseId(c));
		store.add({ ...at, cases: ids(cases) });
		return (printed = [], notRun) => { store.add({ ...at, cases: ids([...cases, ...printed]), ms: Date.now() - started, ...(notRun ? { notRun: host.mask(notRun) } : {}) }); };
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
	private async answered(text: string, token: CancellationToken, canGoOn: boolean): Promise<string | undefined | IAgentAnswerReply> {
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
		const say = await this.finished(given, token, value, canGoOn);
		this.answer = say === undefined ? value ?? this.answer : this.answer;
		return say === undefined ? undefined : this.say(say);
	}

	private say(text: string): IAgentAnswerReply {
		return { retry: withLanguageRule(text, this.host.loop.languageRule), backToTools: true };
	}

	/** The AI says that it is finished. A text: what goes back to it, once. */
	private async finished(text: string, token: CancellationToken, answer?: { readonly value: unknown }, canGoOn = true): Promise<string | undefined> {
		const { store } = this;
		this.text = text;
		await this.noteChanges();
		const shown = canGoOn ? await this.byOwnResults(token) : undefined;
		this.inHand = shown === undefined ? undefined : { text, answer };
		if (shown !== undefined) {
			return shown;
		}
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
		if (!look) {
			return undefined;
		}
		this.look = look;
		this.noteLook(look, token.isCancellationRequested);
		if (token.isCancellationRequested) {
			return undefined;
		}
		if (!look.findings.length) {
			this.judge('continue', 'progress', `All ${look.verdict.right.size} cases that could be tried are right`);
			return undefined;
		}
		const message = findingsMessage(look.findings, look.list);
		this.judge('retry', 'partial', `Not as it was asked for: ${inOneLine(look.findings.map(f => f.what || f.seen))}`, message);
		this.beginAttempt('retry');
		this.beginCorrections();
		this.worksOn(look.findings.map(f => look.list.caseOf(f.id)!.point.n));
		return message;
	}

	/** AI-83: before anybody tries the work, once: what its own last results show not to be as asked goes back to it. */
	private async byOwnResults(token: CancellationToken): Promise<string | undefined> {
		const { host, list, ownResults: results } = this;
		if (!results?.any || this.looked || !host.runCheck || !(this.changedNow.size || this.did.length) || this.budget.isShort) {
			return undefined;
		}
		this.ownResults = undefined;
		await this.listing;
		if (!list.isWritten || token.isCancellationRequested) {
			return undefined;
		}
		let found: readonly INotAsAsked[] | undefined;
		await this.aside(OWN, 'read what its own last results show', { systemPrompt: OWN_RESULTS_PROMPT, userMessage: ownResultsRequest({ message: host.userMessage, points: list.asked, results, language: host.language }), tools: [], maxSteps: 2 }, {
			invokeTool: async () => ({ text: 'There are no tools.', isError: true }),
			onAnswer: reply => (found = readNotAsAsked(reply, list.asked, results)) ? undefined : 'Reply with the JSON only.'
		}, () => found ? undefined : 'Its reply could not be read', token);
		if (!found?.length || token.isCancellationRequested) {
			return undefined;
		}
		const message = notAsAskedMessage(found, host.options.answerTool);
		this.noteTold(`AnyAgent told the AI: ${oneLine(message)}`, `Its own last results show something else: ${[...new Set(found.map(f => `R${f.n}`))].join(', ')}`);
		this.worksOn(found.map(f => f.n));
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
		const outputs: IOutput[] = [];
		const proofs = new Map<string, ICheckCommandResult | undefined>();
		const askedProof = new Set<string>();
		/** What somebody who did not try them says of the cases that were called right; `of`: what he read. */
		const compared = new Map<string, { readonly of: string; readonly doubt?: IDoubt }>();
		/** The cases called right that are not, or that nobody saw. It is told of each once, and may show that it is right all the same. */
		let doubts: readonly IDoubt[] = [];
		const told = new Set<string>();
		/** What the one who reads the changes found, until the look was told. */
		let suspects: readonly ISuspect[] = [];
		const tellSuspects = () => {
			const now = suspects;
			suspects = [];
			return now.length ? suspectsText(now) : undefined;
		};
		let mostAnswers = LOOK_ANSWERS;
		const readStop = new CancellationTokenSource(token);
		let reading: Promise<void> = Promise.resolve();
		const startedAt = Date.now();
		this.slow.forNext();
		store.add({ e: 'asks', role: 'verifier', what, task: TASK, on: STEP });
		const { loop } = host;
		let r: IAgentLoopResult | undefined;
		try {
			const changes = await this.allChanges();
			const isOld = changes.some(c => c.before !== undefined);
			let hasOld = commands && isOld;
			const diff = diffsText(changes, DIFF_CHARS);
			const inProject = changes.map(c => ({ ...c, path: this.inProject(c.path) }));
			const more = pointsOfChanges(inProject);
			if (more) {
				list.add(more, []);
			}
			// (there is no last line of a decision in a text, and nobody calls it)
			if (inProject.some(c => isCode(c.path))) {
				reading = this.readChanges(diff, readStop.token).then(found => { suspects = found; });
			}
			const time = budget.timeLeftMs();
			r = await runAgentLoop(host.transport, {
				provider: host.provider, effort: loop.effort, reach: loop.reach, userImages: loop.userImages, maxInputChars: loop.maxInputChars, toolResultLimit: loop.toolResultLimit,
				systemPrompt: `${loop.systemPrompt}\n\n${lookPrompt(commands)}`,
				userMessage: lookRequest({ message: host.userMessage, rules: host.rules, known: this.known, diff, did: this.did, ...(commands ? { ran: this.slow.list } : { answer: text }), list: list.isWritten ? list.text() : undefined, language: host.language }),
				tools, maxSteps: LOOK_TURNS, ...(time !== undefined ? { timeLimitMs: time } : {}),
				longRun: { contextTokens: loop.longRun?.contextTokens, wrapUp: { fraction: 0.85, reserveSteps: 3, toolsOffAtStepsLeft: 1 } },
				languageRule: 'Reply with the JSON only, as described at the start.'
			}, {
				stepLimit: back => LOOK_TURNS + answers * LOOK_TURNS_AGAIN + back,
				tokenLimit: () => budget.tokenLimitFor(LOOK),
				invokeTool: async (sent, t) => {
					const call = own(sent);
					if (call.name === LIST_POINTS_TOOL) {
						return list.add(call.args, documents);
					}
					if (call.name === TRY_COMMAND_TOOL && host.runCheck) {
						if (!list.isWritten) {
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
							outputs.push({ text: had, command });
							return { text: had };
						}
						const [old, ran] = await this.alone(async () => {
							const over = this.tries(command, casesNamed(command).filter(c => list.caseOf(c)));
							const old = before && hasOld ? await this.tryBefore(command, text, seconds, t) : undefined;
							if (typeof old === 'string') {
								over([], old);
								return [old, undefined] as const;
							}
							// (a slow one that ran on the finished work before does not run there again, but for what it builds)
							const known = old && !old.built.length ? this.slow.outputOf(command) : undefined;
							const ran: ITried | undefined = t.isCancellationRequested ? undefined : known !== undefined ? { text: known, plain: known, built: [] } : await this.tryOut(command, text, seconds, t);
							over(ran && !ran.isError ? [...printedOf([{ text: ran.plain, old: old?.plain, command }], list).keys()] : [], ran?.isError ? ran.plain : undefined);
							const left = (old?.built ?? []).filter(f => !ran?.built.includes(f));
							if (left.length) {
								store.add({ e: 'note', text: host.mask(`A try on the files from before the work built ${someNames(left)} from them. Build the program again before you use it.`) });
							}
							return [old, ran && left.length ? { ...ran, text: `${ran.text}\n(${someNames(left)} ${left.length === 1 ? 'is' : 'are'} built from the old files now. Build the finished work again before you try anything else.)` } : ran] as const;
						});
						if (typeof old === 'string' || !ran) {
							hasOld &&= old !== NO_COPY;
							return { text: typeof old === 'string' ? old : '', isError: true };
						}
						if (!ran.isError) {
							outputs.push({ text: ran.plain, command, ...(old ? { old: old.plain, but: old.but } : {}) });
						}
						if (ran.isError) {
							return { text: `${before && !old ? ONLY_NOW : ''}${ran.text}`, isError: true };
						}
						return { text: `${old ? bothOutputs(old, ran, list, command) : `${before ? ONLY_NOW : ''}${ran.text}`}${ownWordsText({ text: ran.plain, command, ...(old ? { old: old.plain } : {}) }, list)}` };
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
				onTurnEnd: async () => ({ say: tellSuspects() }),
				onAnswer: async (reply, _left, t) => {
					answers++;
					if (!list.isWritten) {
						problem = 'it wrote no list of what was asked for';
						return answers < mostAnswers ? LIST_FIRST : undefined;
					}
					const now = readVerdict(reply, list);
					if (typeof now === 'string') {
						problem = now;
						return answers < mostAnswers ? `${now} ${lookReply(commands)}` : undefined;
					}
					for (const { what, ...w } of now.beside) {
						now.wrong.push({ ...w, what, id: list.also(what) });
					}
					const read = verdict = laterVerdict(verdict, now);
					findings = await this.proven(read.wrong, text, proofs, t);
					// (a proof is put right once. After that the finding goes back without one, and whether it is right then is not checked)
					const noProof = findings.filter(f => f.noProof && !askedProof.has(f.id));
					noProof.forEach(f => askedProof.add(f.id));
					const missing = withoutVerdict(read, list);
					const printed = printedOf(outputs, list);
					const of = (id: string) => seenOf(read.right.get(id), printed.get(id));
					const fresh = new Map([...read.right].filter(([id]) => compared.get(id)?.of !== of(id)));
					const [says] = await Promise.all([this.compare(fresh, list, printed, { changed: this.changedSoFar().paths, hasOld: isOld }, t), reading]);
					const say = tellSuspects();
					mostAnswers += say ? 1 : 0;
					says.forEach((doubt, id) => compared.set(id, { of: of(id), ...(doubt ? { doubt } : {}) }));
					// (without commands nothing can come out: that is said once, of the whole work)
					const all = [...read.right.keys()].flatMap(id => compared.get(id)?.doubt ?? []);
					doubts = all.filter(d => commands || d.other !== undefined);
					this.onlyRead = !commands && (doubts.length < all.length || read.notTried.length > 0);
					if (answers >= mostAnswers || t.isCancellationRequested) {
						return undefined;
					}
					const kind = (d: IDoubt) => `${d.id} ${d.other === undefined ? 'unseen' : 'other'}`;
					const ask = doubts.filter(d => !told.has(kind(d)));
					ask.forEach(d => told.add(kind(d)));
					return say || missing.length || noProof.length || ask.length ? verdictAgain({ missing, noProof, doubts: ask, suspects: say }) : undefined;
				}
			}, token);
		} finally {
			readStop.cancel();
			await reading;
			readStop.dispose();
			screen.dispose();
			this.checks([]);
			// (it may also end in the middle of what it was asked once more)
			const error = token.isCancellationRequested || verdict && r?.stopReason === 'done' ? undefined : host.mask(errorAsReason(r?.error) || (verdict ? '' : problem) || (r ? describeStopReason(r.stopReason) : 'It could not begin'));
			store.add({ e: 'use', role: 'verifier', what, task: TASK, on: STEP, model: host.provider.model, calls: r?.steps ?? 0, ...tokensOf(r?.usage), ms: Date.now() - startedAt, ...(error ? { error } : {}) });
			this.notLooked = verdict ? undefined : error;
			if (verdict && error) {
				verdict = { ...verdict, notTried: [...verdict.notTried, ...withoutVerdict(verdict, list).map(id => ({ id, why: `The check ended before it came to this: ${error}` }))] };
			}
		}
		if (!verdict) {
			return undefined;
		}
		if (token.isCancellationRequested) {
			// (in the middle: what a command showed counts, and what was compared without a doubt)
			const printed = printedOf(outputs, list);
			const unsure = [...verdict.right].filter(([id, seen]) => compared.get(id)?.of !== seenOf(seen, printed.get(id)) || compared.get(id)!.doubt).map(([id]) => id);
			return { list, verdict: notSeen(verdict, new Map(unsure.map(id => [id, STOPPED]))), findings: findings.filter(f => f.proof), text };
		}
		// something else came out, and it calls that right all the same: the one who did the work judges by the words of the request
		const other = doubts.flatMap((d): IFinding[] => d.other === undefined ? [] : [{ id: d.id, what: d.other, seen: verdict!.right.get(d.id) ?? '', isDoubt: true }]);
		const unseen = new Map(doubts.filter(d => d.other === undefined).map(({ id }) => [id, list.caseOf(id)!.case.asBefore ? NO_OLD : NOT_SEEN]));
		return { list, verdict: notSeen(verdict, unseen), findings: [...findings, ...other], text };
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
			const still = new Set(this.step.cases.filter(c => c.kind === 'still').map(c => c.what));
			list.add({ points: requirements.filter(r => r.state !== 'dropped').map(r => ({ from: 'request', point: r.quote ?? r.title, cases: r.doneWhen.filter(c => !still.has(c)), as_before: r.doneWhen.filter(c => still.has(c)) })) }, []);
			return;
		}
		let more = 1;
		let again = 2;
		await this.aside(LIST, 'write down what was asked for', {
			systemPrompt: LIST_PROMPT, userMessage: listRequest({ message: host.userMessage, rules: host.rules, known: this.known, language: host.language }), tools: [...host.readTools, ...lookTools({ commands: false, stages: true })], maxSteps: LIST_TURNS
		}, {
			invokeTool: async (call, t) => {
				if (call.name !== LIST_POINTS_TOOL) {
					return host.readTools.some(x => x.name === call.name) ? host.read({ ...call, id: `${LIST}/${call.id}` }, t) : { text: `There is no tool ${call.name} here.`, isError: true };
				}
				const got = list.add(call.args, this.documents);
				return got.isError ? { text: got.text, isError: true } : { text: got.text, ...(got.complete || !more-- ? { final: true } : {}) };
			},
			onAnswer: () => list.isWritten || !again-- ? undefined : LIST_FIRST
		}, () => list.isWritten ? undefined : 'It wrote no list', this.listStop.token);
		if (!store.job.end) {
			this.noteStages();
			this.noteList();
		}
	}

	/** One after the other: whoever tries something has the files for himself, and whoever reads finds the finished work. */
	private alone<T>(work: () => Promise<T>): Promise<T> {
		const now = this.files.then(work);
		this.files = now.catch(() => undefined);
		return now;
	}

	/** Somebody reads the changes for faults that trying easily misses, while the look tries. Nothing when that comes to nothing. */
	private async readChanges(diff: string, token: CancellationToken): Promise<readonly ISuspect[]> {
		const { host } = this;
		let found: ReturnType<typeof readSuspects>;
		let again = 1;
		await this.aside(READ, 'read the changes for faults', {
			systemPrompt: READ_PROMPT, userMessage: readRequest({ message: host.userMessage, rules: host.rules, known: this.known, diff, language: host.language }), tools: host.readTools, maxSteps: READ_TURNS,
			longRun: { wrapUp: { fraction: 0.8, reserveSteps: 2, toolsOffAtStepsLeft: 1 } }, languageRule: 'Reply with the JSON only, as described at the start.'
		}, {
			invokeTool: (call, t) => this.alone(() => host.read({ ...call, id: this.newId(READ, call.id) }, t)),
			onAnswer: reply => (found = readSuspects(reply)) || !again-- ? undefined : 'Reply with the JSON only.'
		}, () => found ? undefined : 'Its reply could not be read', token);
		return found ?? [];
	}

	/** Compares what came out with what must come out, by somebody who did not try it: every case he read, with his doubt when he has one. */
	private async compare(right: IVerdict['right'], list: LookList, printed: ReturnType<typeof printedOf>, files: { readonly changed: readonly string[]; readonly hasOld: boolean }, token: CancellationToken): Promise<ReadonlyMap<string, IDoubt | undefined>> {
		const all = new Map<string, IDoubt | undefined>();
		const { userMessage: message, rules, language } = this.host;
		await Promise.all(compareRequests(right, list, printed, { message, rules, known: this.known, ...files, language }).map(({ ids, text }, i) => {
			let now: ReturnType<typeof readCompared>;
			return this.aside(`${COMPARE}${i + 1}`, 'compare what was seen with what was asked for', { systemPrompt: COMPARE_PROMPT, userMessage: text, tools: [], maxSteps: 2 }, {
				invokeTool: async () => ({ text: 'There are no tools.', isError: true }),
				onAnswer: reply => {
					now = readCompared(reply, right);
					ids.forEach(id => now && all.set(id, now.find(d => d.id === id)));
					return now ? undefined : 'Reply with the JSON only.';
				}
			}, () => now ? undefined : 'Its reply could not be read', token);
		}));
		return all;
	}

	/** What nobody could show to be right after the corrections: whether it is still wrong, was dealt with, or its command cannot tell. */
	private async stillWrong(open: readonly IStillOpen[], list: LookList, token: CancellationToken): Promise<ReturnType<typeof readStillWrong>> {
		const { points } = this.host;
		const { before } = this.attempt;
		const corrected = before && points ? diffsText(await points.since(before, [...this.changedNow]), DIFF_CHARS) : '';
		let said: ReturnType<typeof readStillWrong>;
		await this.aside(STILL, 'see whether what was wrong is still wrong', { systemPrompt: STILL_WRONG_PROMPT, userMessage: stillWrongRequest(open, list, corrected, this.text, { message: this.host.userMessage, rules: this.host.rules, known: this.known }), tools: [], maxSteps: 2 }, {
			invokeTool: async () => ({ text: 'There are no tools.', isError: true }),
			onAnswer: reply => (said = readStillWrong(reply)) ? undefined : 'Reply with the JSON only.'
		}, () => said ? undefined : 'Its reply could not be read', token);
		return said;
	}

	/** A short question to the model beside the conversation. Never throws: `problem` says what it came to, and the run goes on without it. */
	private async aside(who: string, what: string, request: Pick<IAgentLoopRequest, 'systemPrompt' | 'userMessage' | 'tools' | 'maxSteps' | 'longRun' | 'languageRule'>, callbacks: Pick<IAgentLoopCallbacks, 'invokeTool' | 'onAnswer'>, problem: () => string | undefined, token: CancellationToken): Promise<void> {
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
			error = token.isCancellationRequested ? undefined : (error ?? errorAsReason(r?.error)) || problem();
			store.add({ e: 'use', role: 'verifier', what, task: TASK, model: host.provider.model, calls: r?.steps ?? 0, ...tokensOf(r?.usage), ms: Date.now() - startedAt, ...(error ? { error: host.mask(error) } : {}) });
		}
	}

	/** UI-246: the stages the points of the list belong to, said once. */
	private noteStages(): void {
		const { store, host, list } = this;
		list.stages().forEach(({ title, points, needs }, i) => {
			const id = `S${i + 1}`;
			store.add({ e: 'stage', id, title: host.mask(title), needs: needs.map(n => `S${n + 1}`) });
			points.forEach(n => this.stages.set(n, id));
		});
	}

	/** The points are the requirements of the job, their cases the test cases of its step. */
	private noteList(findings: readonly Pick<IFinding, 'id' | 'proof'>[] = []): void {
		const { store, host, task, step } = this;
		const mask = (t: string) => host.mask(t);
		for (const p of this.list.points) {
			const id = `R${p.n}`;
			const doneWhen = p.cases.map(c => mask(c.text));
			if (store.job.requirements.find(r => r.id === id)?.doneWhen.length !== doneWhen.length) {
				const stage = this.stages.get(p.n);
				store.add({ e: 'req', id, title: mask(oneLine(p.point, 160)), quote: mask(p.point), doneWhen, ...(stage ? { stage } : {}) });
			}
			for (const c of p.cases) {
				const f = findings.find(x => x.id === c.id);
				const id = this.caseId(c.id);
				if (!step.cases.some(x => x.id === id)) {
					const [covers, what] = this.wordsOf(c.id);
					store.add({ e: 'case', id, covers, what, how: f?.proof ? 'command' : 'look', kind: c.asBefore ? 'still' : 'new', by: 'verifier', ...(f?.proof ? { command: mask(f.proof) } : {}) });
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
	/** The path without the folder of the project: what stands above it says nothing about the file. */
	private inProject(path: string): string {
		const folders = this.host.folders?.() ?? [];
		const folder = folders.find(f => isEqualOrParent(path, f, !isLinux));
		return folder ? relative(folder, path) : inFolder(path, folders)?.rest ?? path;
	}

	private async allChanges(): Promise<readonly IFileBeforeAfter[]> {
		const { from, paths } = this.changedSoFar();
		return from && this.host.points && paths.length ? this.host.points.since(from, paths) : [];
	}

	/**
	 * `answer`: the final answer of the AI, which the command can read. What the command changes in the project goes back
	 * right after it (loneTest.ts): every try begins with the finished work, and nothing of a try stays with the user.
	 */
	private async tryOut(command: string, answer: string, seconds: number, token: CancellationToken, isOld?: boolean): Promise<ITried & { readonly result: ICheckCommandResult }> {
		const { host, store } = this;
		const result = await runTestAlone(host, (c, s, t) => host.runCheck!(`${isOld && /\bOLD\b/.test(c) ? 'export OLD=1\n' : ''}${isOld && /\bpy(?:thon|test)/.test(c) ? NO_PYC : ''}${/\bANSWER\b/.test(c) ? `export ANSWER='${answer.replaceAll(`'`, `'\\''`)}'\n` : ''}${c}`, s, t), {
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
		const built = result.built ?? [];
		this.built ||= !isOld && built.length > 0;
		if (!result.changed.length && result.notRun === undefined && !result.timedOut) {
			this.slow.add(command, text, result.ms);
		}
		return { result, built, plain: text, text: `${text}${result.changed.length ? `\n(It changed ${someNames(result.changed)} in the project. That is not kept: the next command begins with the finished work again.)` : ''}`, ...(result.notRun !== undefined ? { isError: true } : {}) };
	}

	/** The program was built for this work, in this run or in one before. */
	private get isBuilt(): boolean {
		return this.built || this.step.attempts.some(a => a.actions.some(x => x.tool === RUN_COMMAND_TOOL && x.state !== 'blocked' && buildsProgram(x.on)));
	}

	/** A command on the files as they were before the work: only so it is seen whether something is as before. The work comes back right after it. A text: why it did not run. */
	private async tryBefore(command: string, answer: string, seconds: number, token: CancellationToken): Promise<ITriedBefore | string> {
		const { points } = this.host;
		const { from, paths } = this.changedSoFar();
		const builds = buildsProgram(command);
		if (builds && !/\bmktemp\b|\/tmp\/|\bTMPDIR\b/.test(command)) {
			return BUILD_BEFORE;
		}
		const work = from && await points?.keep('the finished work', true);
		if (!points || !from || !work) {
			return NO_COPY;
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
			ran = isThere ? await this.slowAside(() => this.tryOut(command, answer, seconds, token, true)) : undefined;
			if (!ran || ran.isError) {
				return ran?.text ?? NO_COPY;
			}
			const not = [stays.length ? `No copy: ${someNames(stays)}.` : '', left ?? ''].filter(x => x).join(' ');
			const { plain, built } = ran;
			// (one that builds by itself starts what it built)
			const isNew = this.isBuilt && !builds && !built.length;
			const but = [not ? `not all files were as before: ${not}` : '', isNew ? `${BUILT}. The command: ${oneLine(command, 300)}` : ''].filter(x => x).join('; ');
			return { plain, built, text: `${not ? `(Not all files are as before. ${not})\n` : ''}${ran.text}${isNew ? `\n(${BUILT[0].toUpperCase()}${BUILT.slice(1)}. ${BUILD_ASIDE})` : ''}`, ...(but ? { but } : {}) };
		} finally {
			const lost = isThere ? await points.putBack(work, moves, true) : undefined;
			if (lost) {
				this.store.add({ e: 'note', text: this.host.mask(`After a try on the files from before the work, not all of the work could be brought back. ${lost}`) });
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
				ran.set(w.proof, await this.alone(() => this.prove(wrong.filter(x => x.proof === w.proof).map(x => x.id), w.proof!, answer, token)));
			}
			const r = w.proof ? ran.get(w.proof) : undefined;
			const isBroken = !!r && (looksBroken(r.output, r.exitCode) || unreadableCommand(r.output) !== undefined);
			const noProof = !r ? undefined : r.notRun !== undefined ? `it did not run (${r.notRun})` : r.timedOut ? 'it did not come to an end' : r.exitCode === 0 ? 'it ends with 0 now' : isBroken ? `the command itself cannot run: ${cutMiddle(r.output.trim(), 400)}` : undefined;
			out.push(r && !noProof ? { ...w, output: r.output.trim() } : { ...w, proof: undefined, ...(noProof ? { noProof } : {}) });
		}
		return out;
	}

	/** `cases`: those it shows to be wrong. */
	private async prove(cases: readonly string[], proof: string, answer: string, token: CancellationToken): Promise<ICheckCommandResult | undefined> {
		if (!this.host.runCheck) {
			return undefined;
		}
		const over = this.tries(proof, cases, true);
		const { result } = await this.tryOut(proof, answer, TRY_SECONDS.usual, token);
		over([], result.notRun);
		return result;
	}

	/** What the look saw goes into the job. */
	private noteLook({ list, verdict, findings }: ILook, isStopped: boolean): void {
		this.noteList(findings);
		for (const id of list.ids()) {
			const wrong = findings.filter(x => x.id === id);
			if (wrong.length) {
				this.got(id, 'fail', wrong.map(f => f.what || f.seen).join('; '), wrong.flatMap(f => [f.seen, f.output ?? '']).filter(x => x).join('\n'));
			} else if (verdict.right.has(id)) {
				this.got(id, 'pass', undefined, verdict.right.get(id));
			} else {
				this.got(id, 'not_run', verdict.notTried.find(x => x.id === id)?.why || (isStopped ? STOPPED : SAYS_NOTHING));
			}
		}
		this.noteRequirements(list, isStopped);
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

	private noteRequirements(list: LookList, isStopped: boolean): void {
		const { check } = this.attempt;
		for (const p of list.points) {
			const of = (is: (got: CaseResult) => boolean) => p.cases.flatMap(c => check.filter(r => r.id === this.caseId(c.id) && is(r.got)).map(r => this.host.mask(!r.why || saysToo(c.text, r.why) ? c.text : `${c.text}: ${r.why}`)));
			const [failed, unseen] = [of(got => got === 'fail'), of(got => got !== 'fail' && got !== 'pass')];
			const state = failed.length ? failed.length < p.cases.length ? 'partly' : 'not_met' : unseen.length ? 'open' : 'met';
			if (isStopped && state === 'open') {
				// (nobody came to an end with it: what was known of it before stays)
				continue;
			}
			this.corrected.delete(`R${p.n}`);
			this.store.add({ e: 'req_state', id: `R${p.n}`, state, ...(failed.length ? { missing: inOneLine(failed) } : unseen.length ? { now: 'not_checked' as const, why: inOneLine(unseen) } : {}) });
		}
	}

	/** What is not right is worked on now: it is no verdict any more. */
	private beginCorrections(): void {
		for (const { id, state, missing, why } of this.store.job.requirements) {
			if (state === 'partly' || state === 'not_met') {
				this.corrected.set(id, { state, missing });
				this.store.add({ e: 'req_state', id, state: 'open', now: 'correcting', ...(missing || why ? { why: missing || why } : {}) });
			}
		}
	}

	/** The run ends before somebody looked again. */
	private endCorrections(): void {
		this.corrected.forEach(({ state, missing }, id) => this.store.add({ e: 'req_state', id, state, ...(missing ? { missing } : {}) }));
		this.corrected.clear();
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
				const r = (await this.prove([finding.id], proof, text, token))!;
				const why = r.notRun !== undefined ? `its command did not run (${oneLine(r.notRun)})` : r.timedOut ? 'its command did not come to an end' : undefined;
				tried.push({ finding, is: why ? 'open' : r.exitCode === 0 ? 'right' : 'wrong', output: r.output.trim(), why });
			}
		}
		this.checks([]);
		const unsure = tried.filter(t => t.is !== 'right');
		const said = unsure.length && (isChanged || text !== before) ? await this.stillWrong(unsure, list, token) : undefined;
		unsure.forEach((t, i) => {
			const now = said?.get(i + 1);
			if (t.is === 'wrong') {
				t.is = now?.is === 'command' ? 'open' : 'wrong';
				t.why = now?.is === 'command' ? `the command that showed it cannot tell${now.why ? `: ${now.why}` : ''}` : undefined;
			} else if (t.finding.isDoubt) {
				t.is = now?.is === 'corrected' || now?.is === 'right' ? 'right' : 'open';
				t.why = t.is === 'right' ? now?.why : DISAGREE;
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
				this.got(id, 'not_run', open.every(t => t.why === DISAGREE) ? `${DISAGREE}: ${what(open)}` : `It was wrong (${what(open)}). Something was changed after that, and nobody could try whether it is right now${open[0].why ? `: ${open[0].why}` : ''}`);
			} else if (mine.length) {
				this.got(id, 'pass', undefined, mine.map(t => t.output || t.why || t.finding.seen).join('\n'));
			} else if (seen !== undefined) {
				this.got(id, 'pass', undefined, `Before the corrections: ${seen}`);
			} else {
				this.got(id, 'not_run', verdict.notTried.find(x => x.id === id)?.why || SAYS_NOTHING);
			}
		}
		this.noteRequirements(list, token.isCancellationRequested);
		if (token.isCancellationRequested) {
			return;
		}
		const [wrong, open] = ['wrong', 'open'].map(is => tried.filter(t => t.is === is).length);
		const all = `The ${findings.length === 1 ? 'thing that was wrong' : `${findings.length} things that were wrong`}`;
		this.judge('continue', wrong ? 'partial' : 'progress', wrong ? `${wrong} of the ${findings.length} things that were wrong ${wrong === 1 ? 'is' : 'are'} still open. The user is told` : open ? `${all}: nobody could try ${open === findings.length ? 'whether it is right now' : `${open} of them again`}. The user is told` : `${all} ${findings.length === 1 ? 'is' : 'are'} put right`);
	}

	// ----- the end -----

	/** Why the finished work counts as not checked. */
	private get notThrough(): string {
		return this.look ? 'The check of the finished work was stopped before its end' : `${NOBODY_LOOKED}: ${this.notLooked ?? 'the check came to nothing'}`;
	}

	private end(result: IAgentLoopResult): IJobResult {
		const { store, budget, host, step, task } = this;
		const { job } = store;
		const { check, judgment, report } = this.attempt;
		this.endCorrections();
		const cancelled = this.token.isCancellationRequested;
		// (the turn that brought the accepted answer may have been the last one the user allows)
		const accepted = !!judgment && judgment.decision === 'continue';
		const reason: AgentStopReason | undefined = cancelled ? 'cancelled' : result.stopReason === 'done' || result.stopReason === 'no_progress' && (this.text || this.notReached) || accepted ? undefined : result.stopReason;
		const silent = !reason && !this.text && this.notReached === undefined;
		if (!reason && !accepted && !silent && this.notReached === undefined) {
			store.add({ e: 'judge', on: STEP, n: this.attempt.n, by: 'program', progress: 'progress', decision: 'continue', why: this.notThrough });
		}
		if (reason || silent || this.notReached !== undefined) {
			const why = this.notReached ?? (silent ? SILENT : describeStopReason(reason!, result.error && host.mask(errorAsReason(result.error))));
			if (!report && !reason) {
				store.add({ e: 'report', on: STEP, n: this.attempt.n, by: this.notReached !== undefined ? 'blocked' : 'text', ...(this.notReached !== undefined ? { kind: 'impossible' as const } : {}), text: host.mask(why) });
			}
			store.add({ e: 'step_state', id: STEP, state: reason ? 'waiting' : 'failed', why });
			if (!isEnded(task)) {
				store.add({ e: 'task_state', task: TASK, state: reason ? 'cancelled' : 'failed', why });
			}
		} else {
			const open = check.filter(r => r.got !== 'pass').length;
			const why = !accepted ? this.notThrough : this.onlyRead ? ONLY_READ : undefined;
			store.add({ e: 'step_state', id: STEP, state: accepted && !open && !why ? 'accepted' : 'unproven', ...(why ? { why } : {}) });
			const files = [...new Map(step.attempts.flatMap(a => a.files).map(f => [f.path, f])).values()];
			store.add({ e: 'result', task: TASK, text: host.mask(this.text), files });
			store.add({ e: 'task_state', task: TASK, state: 'completed' });
		}
		const open = openPoints(job);
		const state: JobEnd = reason === 'error' ? 'error' : reason ? 'stopped' : open.length ? 'not_done' : 'done';
		store.add({ e: 'end', state, ...(reason ? { why: describeStopReason(reason, result.error && host.mask(errorAsReason(result.error))) } : open.length ? { why: open[0] } : {}) });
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
