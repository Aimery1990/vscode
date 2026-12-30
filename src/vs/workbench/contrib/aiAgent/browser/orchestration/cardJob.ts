/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { GOAL_NOT_REACHED_TOOL, IAgentLoopProgress, IAgentUsage, SUBMIT_FINAL_ANSWER_TOOL } from '../../common/agentLoop.js';
import { CardEffort, ONE_AI_MODE, strengthOf } from '../../common/thinkingLevels.js';
import { AI_AGENT_TOOL_RESULT_LIMIT } from '../../common/aiAgentConfig.js';
import { AGENT_FOLD_AT_CHARS, AGENT_LONG_RUN_STUBS, AGENT_WRAP_UP } from '../../common/agentLongRun.js';
import { IJobRef } from '../../common/aiAgentProgress.js';
import { ICodingToolContext, READ_FILE_TOOL } from '../../common/codingTools.js';
import { anyAgentTermsFor, RUN_COMPONENT_TOOL } from '../../common/componentTools.js';
import { EXPLORE_MAX_PARALLEL, EXPLORE_TOOL } from '../../common/exploreTool.js';
import { IIntentTimeline } from '../../common/intentPlan.js';
import { CARD_REACH } from '../../common/modelReach.js';
import { askedKey, isOneAi, JobEvent, JobStore, tokensOf } from '../../common/orchestration/jobModel.js';
import { timelineOfJob, withProtected } from '../../common/orchestration/jobTimeline.js';
import { withReadAgain } from '../../common/protectedRecord.js';
import type { IAiAgentCardDeps, IAiAgentCardRunInput, ICardRun, ICardWorkerEnd } from '../aiAgentCardRunner.js';
import { IAiAgentLiveRun } from '../aiAgentLiveRuns.js';
import { ICodingToolRun } from '../codingToolsService.js';
import { maskToolText } from '../runLogProtection.js';
import { changesOf } from './callChanges.js';
import { checkRunner, ICheckCommandDeps, SHELL_OF_TESTS, withItsOwnFiles } from './checkCommand.js';
import { folderContents } from './folderContents.js';
import { FolderSign, JobFolders, workInFolders } from './jobFolders.js';
import { IJobHost, IJobResult, IJobWorkerHost } from './jobHost.js';
import { jobKnowledge } from './jobKnowledge.js';
import { runJob } from './jobRunner.js';
import { runOneAi } from './oneAi.js';
import { watchReplies } from './replyWatch.js';
import { tasksLeft } from './savedJob.js';
import { mayWriteFiles } from './sharedFiles.js';

/*
 * AI-07: the run of an AI Agent card as a job of the agent engine (jobRunner.ts). The card keeps everything it had: its
 * model, tools, permissions and questions, protected locations, restore points, steps, log. This file only says to the
 * engine where each of them is (IJobHost).
 */

/** What Continue goes on with: the events of the rounds before, and what each open task was left in. */
export interface IEarlierJob {
	readonly events: readonly JobEvent[];
	readonly left: Readonly<Record<string, string>>;
}

export interface ICardJob {
	readonly store: JobStore;
	readonly result: IJobResult;
	/** A JSON card without an accepted answer: what was wrong with the last one. */
	readonly schemaProblem: string | undefined;
	/** The conversations of the tasks that are not done, for Continue (IAiAgentProgress.tasks). */
	left(): Record<string, string>;
}

const GET_TICKET_DATA_TOOL = 'anyagent_get_ticket_data';
/** The name of the worker the commands of the test cases run for, where files are shared. */
const CHECKS = 'checks';
/** Asked once per window: what a test command can use. */
const PROGRAMS = ['node', 'python3', 'git', 'jq', 'curl'];
let programs: Promise<string | undefined> | undefined;

/** What the Rules of the card and the instruction files of the project say. */
const rulesOf = (input: Pick<IAiAgentCardRunInput, 'instructions' | 'instructionFiles'>) => [input.instructions, input.instructionFiles].filter(x => x?.trim()).join('\n\n') || undefined;

/** What the user asks for in this card. (The instruction files of the project are not: they change while the work goes on, and the tasks read them as they are now.) */
const askedIn = (input: Pick<IAiAgentCardRunInput, 'goal' | 'instructions'>) => askedKey(input.goal, input.instructions);

/** The job Continue goes on with; `why`: there was one, and it cannot (its log is gone, or the user asks for something else by now). */
export async function earlierJob(input: Pick<IAiAgentCardRunInput, 'goal' | 'instructions' | 'resume' | 'jobOf'>): Promise<{ readonly job?: IEarlierJob; readonly why?: string }> {
	const ref = input.resume?.job;
	if (!ref) {
		return {};
	}
	const events = await input.jobOf?.(ref).catch(() => undefined);
	if (!events) {
		return { why: `The log of the run before could not be read, ${NEW_PLAN}` };
	}
	const start = events.filter(ev => ev.e === 'start').at(-1);
	return start?.e === 'start' && start.asked === askedIn(input) ? { job: { events, left: input.resume!.tasks ?? {} } }
		: { why: `The goal or the rules of the card are not the same as in the run before, ${NEW_PLAN}` };
}
const NEW_PLAN = 'so Continue made a new plan. The AI was told what had been done.';

/** The job as Continue finds it again. */
export function jobRefOf(store: JobStore, log: string | undefined): IJobRef {
	return { id: store.job.id, ...(log ? { log } : {}) };
}

export async function runCardJob(deps: IAiAgentCardDeps, input: IAiAgentCardRunInput, live: IAiAgentLiveRun, run: ICardRun, o: {
	readonly contextTokens?: number;
	/** earlierJob() */
	readonly before: { readonly job?: IEarlierJob; readonly why?: string };
	/** A model turn ended: the progress can be saved (after a crash, Continue goes on from there). */
	saved(now: () => ICardJobProgress): void;
}, token: CancellationToken): Promise<ICardJob> {
	const earlier = o.before.job;
	const disposables = new DisposableStore();
	const store = new JobStore(generateUuid(), input.goal, earlier?.events);
	try {
		live.job = store;
		live.protectedCalls = run.protectedCalls;
		showAsTimeline(live, store, run.protectedCalls);
		let usage: IAgentUsage = tokensOf(undefined);
		disposables.add(store.onDidAdd(ev => {
			if (ev.e === 'use') {
				usage = tokensOf({ input: usage.input + ev.input, output: usage.output + ev.output, cached: (usage.cached ?? 0) + (ev.cached ?? 0) });
			}
			run.log(r => r.job(ev));
			run.changed();
		}));
		const lefts = new Map<string, () => string>();
		const left = () => tasksLeft(store.job, lefts, earlier?.left);
		let schemaProblem: string | undefined;
		const host = await cardJobHost(deps, input, run, {
			contextTokens: o.contextTokens, earlier, notGoingOn: o.before.why, watch: worker => watchReplies(worker, store.job, run.changed), onWorkerEnd: end => { schemaProblem = end.schemaProblem ?? schemaProblem; }, onProgress: (task, now) => {
				lefts.set(task, now);
				o.saved(() => ({ steps: live.step, toolCalls: live.toolCalls, usage, progress: { recent: '' }, job: jobRefOf(store, input.runLog?.name?.()), tasks: left() }));
			}
		});
		const result = await (inOneConversation(input.config.agentEffort, earlier?.events) ? runOneAi : runJob)(host, store, token);
		return { store, result, schemaProblem, left };
	} finally {
		disposables.dispose();
	}
}

/**
 * AI-66: which flow does the work: the values of the card with which one AI does all of it, and another one looks at the end
 * (oneAi.ts). With every other one it is split into tasks, and each is checked (jobRunner.ts). Continue goes on the way the
 * job began.
 */
const ONE_AI_FOR: ReadonlySet<CardEffort | undefined> = new Set([ONE_AI_MODE]);
function inOneConversation(effort: CardEffort | undefined, earlier: readonly JobEvent[] | undefined): boolean {
	return earlier?.length ? isOneAi(earlier) : ONE_AI_FOR.has(effort);
}

/** The state of a run that goes on, as it is saved (Continue after a crash). */
export interface ICardJobProgress {
	readonly steps: number;
	readonly toolCalls: number;
	readonly usage: IAgentUsage;
	readonly progress: IAgentLoopProgress;
	readonly job: IJobRef;
	readonly tasks: Readonly<Record<string, string>>;
}

/** Everything that draws or sends the plan of a run (the card, the website, the phone) reads the timeline: made when it is read. */
function showAsTimeline(live: IAiAgentLiveRun, store: JobStore, protectedCalls: ReadonlySet<number>): void {
	let made: { readonly version: string; readonly timeline: IIntentTimeline } | undefined;
	Object.defineProperty(live, 'intent', {
		configurable: true, enumerable: true,
		get: () => {
			// (that a call touched a protected place is known a moment after its result is in the store)
			const version = `${store.version} ${protectedCalls.size}`;
			if (made?.version !== version) {
				made = { version, timeline: withProtected(timelineOfJob(store.job), protectedCalls) };
			}
			return made.timeline;
		}
	});
}

async function cardJobHost(deps: IAiAgentCardDeps, input: IAiAgentCardRunInput, run: ICardRun, o: { readonly contextTokens?: number; readonly earlier?: IEarlierJob; readonly notGoingOn?: string; watch(worker: IJobWorkerHost): IJobWorkerHost; onProgress(task: string, left: () => string): void; onWorkerEnd(end: ICardWorkerEnd): void }): Promise<IJobHost> {
	const { c, model, json, allowed, tools, routing, restore, protection, languageRule, shared } = run;
	const coding = deps.coding;
	const context = () => ({ ...coding!.context, protectedWaitMs: 0 });
	// the Planner, the Verifier and the Judge read as the Executor does: no secrets, and what comes from a protected location is known from then on (no record repeats it)
	const seen = async (tool: string, args: Record<string, unknown>, r: ICodingToolRun): Promise<ICodingToolRun> => {
		const text = maskedResult(r.text);
		if (input.protection) {
			await protection.judge({ tool, args, result: text });
		}
		return { ...r, text };
	};
	const plainly: Pick<ICheckCommandDeps, 'run' | 'context'> | undefined = coding && { run: async (tool, args, ctx, t) => seen(tool, args, await coding.run(tool, args, t, ctx)), context };
	const files = c.agentTools.includes('files.read') ? plainly : undefined;
	const byTests = new Set<string>();
	let commandsRun = false;
	/** Asked each time: "Always allow" can come while the work goes on. (Taken away meanwhile, the command tool refuses.) */
	const mayTest = () => commandsRun ||= !!coding && (coding.mayRunCommands?.() ?? c.agentTools.includes('commands.run'));
	const commands: ICheckCommandDeps | undefined = coding && {
		context,
		// a test that changes files is undone by the engine: the copies are taken like for a command of the Executor
		run: async (tool, args, ctx, t) => {
			const kept = restore?.begin(CHECKS);
			const own = shared.start(CHECKS, mayWriteFiles(tool, args));
			try {
				// (whether a change is the test's own is tried out: Verification.runAlone)
				const r = await coding.run(tool, args, t, { ...ctx, watchedFiles: run.watchedFiles(), ...(kept ? { restore: { ...kept, names: () => { } } } : {}) });
				const done = withItsOwnFiles(r, own, ctx.allowedFolders);
				await kept?.after(done.commandFiles ?? []);
				done.commandFiles?.forEach(f => byTests.add(f.path));
				return seen(tool, args, done);
			} finally {
				own.end();
			}
		}
	};
	const runTest = commands && checkRunner(commands);
	const knowledgeWith = (ctx: () => ICodingToolContext) => jobKnowledge({
		request: input.goal, rules: input.instructions, values: input.contextCards, terms: anyAgentTermsFor(t => allowed.has(t)), files: files && { ...files, context: ctx },
		...(allowed.has(GET_TICKET_DATA_TOOL) ? { readTicket: (args, t) => run.readQuietly({ id: generateUuid(), name: GET_TICKET_DATA_TOOL, args: { ...args } }, t) } : {}),
		...(coding?.overview ? { overview: () => coding.overview!() } : {}),
		...(coding?.checkReferences ? { findFiles: query => coding.checkReferences!(query) } : {})
	});
	const folders = new JobFolders(() => coding?.context.allowedFolders ?? []);
	const knowledge = knowledgeWith(context);
	const work = coding ? workInFolders(folders, context, knowledgeWith) : undefined;
	const points = restore?.forJob(files => run.filesPutBack(files, byTests));
	// (running a component also reads outputs, but it can run a script too: whoever only checks gets no such tool)
	const readTools = tools.filter(t => t.name !== EXPLORE_TOOL && t.name !== RUN_COMPONENT_TOOL && run.onlyReads(t.name));
	return {
		gather: knowledge.gather, readFile: work?.readFile ?? knowledge.readFile, testsOf: work?.testsOf ?? knowledge.testsOf, usersOf: work?.usersOf ?? knowledge.usersOf,
		transport: deps.transport, provider: model.provider,
		loop: {
			systemPrompt: run.systemPrompt, tools, toolGroups: run.toolGroups, effort: strengthOf(c.agentEffort), reach: CARD_REACH, toolResultLimit: AI_AGENT_TOOL_RESULT_LIMIT,
			...(languageRule ? { languageRule } : {}),
			longRun: { stubs: AGENT_LONG_RUN_STUBS, foldAtChars: AGENT_FOLD_AT_CHARS, ...(o.contextTokens ? { contextTokens: o.contextTokens } : {}), wrapUp: AGENT_WRAP_UP },
			...(routing.active ? { parallelTools: [EXPLORE_TOOL], maxParallel: EXPLORE_MAX_PARALLEL } : {})
		},
		limits: { maxSteps: c.agentMaxSteps ?? Number.POSITIVE_INFINITY, timeLimitMs: c.agentTimeLimitSec ? c.agentTimeLimitSec * 1000 : undefined, maxTotalTokens: c.agentMaxTokens },
		options: { maxWorkers: c.agentConcurrentTasks, verifyAnswersByReading: false, cannotTool: GOAL_NOT_REACHED_TOOL, ...(json ? { answerTool: SUBMIT_FINAL_ANSWER_TOOL } : {}) },
		request: input.goal, ...earlierWork(input, run, !!o.earlier), language: run.cardLanguage,
		rules: rulesOf(input), ownRules: input.instructions?.trim() || undefined, asked: askedIn(input), notGoingOn: o.notGoingOn,
		...(o.earlier ? { earlier: o.earlier.events, leftAt: task => o.earlier!.left[task] && withReadAgain(o.earlier!.left[task]) } : {}),
		worker: (name, role) => {
			const w = run.makeWorker(name, role, true, inOneConversation(input.config.agentEffort, o.earlier?.events));
			return o.watch({
				invokeTool: async (call, t, budget) => {
					const done = await w.invokeTool(call, t, budget);
					if (call.name === READ_FILE_TOOL && !done.isError) {
						folders.saw(call.args.path, FolderSign.Read);
					}
					done.changedFiles?.forEach(f => folders.saw(f, FolderSign.Changed));
					return done;
				},
				onEvent: (event, place) => w.onEvent(event, place), takeToolExchanges: w.takeToolExchanges,
				...(input.protection ? { maskSaved: (text: string) => protection.maskSeen(text) } : {}),
				repeated: w.noProgress.repeated, isSpent: w.noProgress.isSpent, approachChanged: w.noProgress.restart, bind: w.noProgress.bind,
				readLast: w.filesRead, checkText: (text, t) => w.checkText(text, t), textChecked: w.textChecked, dispose: () => o.onWorkerEnd(w.end())
			});
		},
		changes: call => changesOf(call),
		readTools, read: async (call, t, given) => work ? work.read(call, t, c => run.readQuietly(c, t, given)) : run.readQuietly(call, t, given),
		folders: () => coding?.context.allowedFolders ?? [],
		get runCheck() { return mayTest() ? runTest : undefined; },
		get commandsRunIn() { return mayTest() ? coding?.context.allowedFolders[0] : undefined; },
		contents: plainly && folderContents(plainly), shell: SHELL_OF_TESTS, programs: commands && mayTest() ? await programsHere(commands) : undefined,
		...(points ? { points: { ...points, keep: async (title, forTest) => points.keep((await protection.masker())(title), forTest), since: async (point, paths) => (await points.since(point, paths)).map(f => ({ ...f, before: masked(f.before), after: masked(f.after) })) } } : {}),
		places: restore?.temporary,
		get notCommitted() { return restore && mayTest() ? () => restore.notCommitted() : undefined; },
		mask: text => protection.maskSeen(maskToolText(text)), maskSecrets: maskToolText,
		...(deps.otherProblems && inOneConversation(c.agentEffort, o.earlier?.events) ? { knownProblems: () => deps.otherProblems!.known() } : {}),
		onProgress: o.onProgress
	};
}

/**
 * Continue without a job to go on with (a run from before the agent engine, its log is gone, or another goal by now): a
 * new job, whose Planner and Executors read what was done before.
 */
function earlierWork(input: Pick<IAiAgentCardRunInput, 'resume'>, run: ICardRun, goesOn: boolean): Pick<IJobHost, 'userMessage' | 'context'> {
	return input.resume && !goesOn ? { userMessage: run.userMessage, context: input.resume.text } : { userMessage: run.baseUserMessage };
}

const masked = (text: string | undefined) => text === undefined ? undefined : maskToolText(text);

/** A tool's result with its secrets masked, text by text: masking the whole JSON at once can take a quote away with a secret. */
function maskedResult(text: string): string {
	try {
		return JSON.stringify(JSON.parse(text), (_key, value: unknown) => typeof value === 'string' ? maskToolText(value) : value);
	} catch {
		return maskToolText(text);
	}
}

/** "node 24.1.0, Python 3.14.0, git 2.50": a test that needs something else could not run. It is run like a test: nobody is asked about it. */
export function programsHere(commands: ICheckCommandDeps): Promise<string | undefined> {
	return programs ??= (async () => {
		const line = PROGRAMS.map(p => `${p} --version`).join('; ');
		const { output: printed } = await checkRunner(commands)(line, 10, CancellationToken.None);
		const found = PROGRAMS.flatMap(p => {
			const said = printed.split('\n').find(l => l.trim() && (p === 'node' ? /^v\d/.test(l) : l.toLowerCase().includes(p === 'python3' ? 'python 3' : p)));
			const version = said && /\d+(?:\.\d+)+/.exec(said)?.[0];
			return version ? [`${p} ${version}`] : [];
		});
		return found.join(', ') || undefined;
	})().catch(() => undefined);
}

/** For the tests: forgets what programs there are. */
export function forgetPrograms(): void {
	programs = undefined;
}
