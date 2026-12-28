/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { AgentStopReason, IAgentLoopProvider, IAgentLoopProgress, IAgentToolCall, IAgentToolExchange, IAgentToolOutcome, redactSecret } from '../../aiAgent/common/agentLoop.js';
import { ICodingToolContext, READ_FILE_TOOL } from '../../aiAgent/common/codingTools.js';
import { anyAgentTermsFor, RUN_COMPONENT_TOOL } from '../../aiAgent/common/componentTools.js';
import { EXPLORE_TOOL } from '../../aiAgent/common/exploreTool.js';
import { IJobRecord } from '../../aiAgent/common/aiAgentProgress.js';
import { IIntentTimeline } from '../../aiAgent/common/intentPlan.js';
import { countedCases, currentAttempt, IJob, IJobStep, IJobTask, JobEvent, JobStore, outcomeOf, planSteps, stepOf, taskOf } from '../../aiAgent/common/orchestration/jobModel.js';
import { CASE_RESULT_LABELS, decisionWords, requirementWords } from '../../aiAgent/common/orchestration/jobText.js';
import { IWebJob } from '../../aiAgent/common/orchestration/jobWebSteps.js';
import { timelineOfJob, withProtected } from '../../aiAgent/common/orchestration/jobTimeline.js';
import { mapRecordTexts } from '../../aiAgent/common/protectedRecord.js';
import { ICodingToolsService } from '../../aiAgent/browser/codingToolsService.js';
import { ILlmTransport } from '../../aiAgent/browser/llmProviders/llmHttp.js';
import { changesOf } from '../../aiAgent/browser/orchestration/callChanges.js';
import { folderContents } from '../../aiAgent/browser/orchestration/folderContents.js';
import { checkRunner, ICheckCommandDeps, SHELL_OF_TESTS, withItsOwnFiles } from '../../aiAgent/browser/orchestration/checkCommand.js';
import { FolderSign, JobFolders, workInFolders } from '../../aiAgent/browser/orchestration/jobFolders.js';
import { IJobHost, IJobPlace, IJobResult } from '../../aiAgent/browser/orchestration/jobHost.js';
import { jobKnowledge } from '../../aiAgent/browser/orchestration/jobKnowledge.js';
import { runJob } from '../../aiAgent/browser/orchestration/jobRunner.js';
import { watchReplies } from '../../aiAgent/browser/orchestration/replyWatch.js';
import { jobRecordOf } from '../../aiAgent/browser/orchestration/savedJob.js';
import { mayWriteFiles, SharedFiles } from '../../aiAgent/browser/orchestration/sharedFiles.js';
import { maskToolText } from '../../aiAgent/browser/runLogProtection.js';
import { FAKE_CLAIM_NUDGE } from '../common/agentCentralClaimGuard.js';
import { AgentCentralProgress } from '../common/agentCentralProgress.js';
import { isAgentCentralReadTool } from '../common/agentCentralRepeatReads.js';
import { AgentCentralAnswer, ICentralPlace, ICentralWorker } from './agentCentralConversation.js';
import { CentralJobFile } from './agentCentralJobFile.js';
import { AnswerProtection } from './agentCentralProtection.js';

/*
 * AI-07: one answer of Agent Central (Standard and Deep) as a job of the agent engine (jobRunner.ts): the request is
 * planned as tasks, each is done, tested and judged, and a message that asks for several things gets one answer at the
 * end. The chat keeps everything it had: its model, tools, permissions and questions, limits, steps, its text. This file
 * only says to the engine where each of them is (IJobHost), and to the chat what the job is doing.
 *
 * Agent Central keeps no copies of the files it changes, so nothing is put back after a failed attempt (no `points`).
 */

const GET_TICKET_DATA_TOOL = 'anyagent_get_ticket_data';
/** The name of the worker the commands of the test cases run for, where files are shared. */
const CHECKS = 'checks';

export interface ICentralJobDeps {
	readonly transport: ILlmTransport;
	readonly provider: IAgentLoopProvider;
	/** The answer the user reads; its conversations are the workers of the job. */
	readonly answer: AgentCentralAnswer;
	/** What every conversation gets: system prompt, tools, thinking, history, pictures ... */
	readonly loop: IJobHost['loop'];
	readonly maxSteps: number;
	/** How many tasks at the same time (the setting). */
	readonly maxWorkers: number;
	/** Deep: the Verifier looks the facts of an answer up itself. */
	readonly verifyAnswersByReading: boolean;

	/** The user's own words. */
	readonly request: string;
	/** What goes with them (attached files, what the user is looking at). */
	readonly alongside?: string;
	/** The whole message as it is sent. */
	readonly userMessage: string;
	readonly rules?: string;
	/** The conversation before it, short. */
	readonly context?: string;
	readonly language?: string;

	/** Undefined: there are no file tools in this window. */
	readonly coding?: Pick<ICodingToolsService, 'run' | 'projectOverview' | 'checkReferences'>;
	/** The folders and permissions of now, for calls that ask nobody. */
	access(token: CancellationToken): Promise<ICodingToolContext>;
	mayRunCommands(ctx: ICodingToolContext): boolean;
	/** Runs a tool that only reads, for the roles; it never asks the user. */
	read(call: IAgentToolCall, token: CancellationToken): Promise<IAgentToolOutcome>;
	readonly shared: SharedFiles;
	readonly protection: AnswerProtection;
	/** The results the model gets before its first step (calls the user ran again, and what Try again goes on with). */
	readonly waiting?: () => readonly IAgentToolExchange[];
	/** Where the job is saved (undefined: the chat is not saved). */
	readonly file?: CentralJobFile;
	/** Something happened in the job. */
	readonly onChange?: () => void;
	/** The call with this number touched something protected. */
	readonly onProtected?: (no: number) => void;
}

/** The job of an answer for everything that shows, sends or saves it. */
export class CentralAnswerJob {
	private made: { readonly version: string; readonly mask?: AnswerProtection['mask']; readonly timeline: IIntentTimeline } | undefined;
	/** The numbers of the calls that touched something protected. */
	readonly protectedCalls = new Set<number>();
	private readonly numbers = new Set<number>();
	private counted = 0;

	/** `callText`: what a tool call was made with and gave, by its number in the job. */
	constructor(readonly store: JobStore, readonly callText: (no: number) => Promise<string | undefined>, private readonly protection?: Pick<AnswerProtection, 'mask'>) { }

	/** The plan as the website, the phone and older versions read it: with nothing of what came from a protected location. */
	get timeline(): IIntentTimeline {
		// (that a call touched one is known a moment after its result is in the store)
		const version = `${this.store.version} ${this.protectedCalls.size}`;
		const mask = this.protection?.mask;
		if (this.made?.version !== version || this.made.mask !== mask) {
			const t = withProtected(timelineOfJob(this.store.job), this.protectedCalls);
			// (of a call that runs, or was interrupted, only which tool it is: nobody has looked yet at what it touches)
			const running = new Set(this.store.job.tasks.flatMap(x => x.steps.flatMap(s => s.attempts.flatMap(a => a.actions.filter(c => c.state === 'running').map(c => c.no)))));
			const entries = t.entries.map(e => e.k === 'step' && e.no !== undefined && running.has(e.no) ? { ...e, act: undefined, target: undefined, madeWhat: undefined, got: e.got && 'Interrupted' } : e);
			this.made = { version, mask, timeline: mapRecordTexts({ ...t, entries }, mask ?? (x => x)) };
		}
		return this.made.timeline;
	}

	/** What the saved message keeps of it (the rest is in the file of the answer). */
	get record(): IJobRecord {
		return { ...jobRecordOf(this.store.job, undefined), ...(this.calls ? { calls: this.calls } : {}) };
	}

	/** UI-223: how many tool calls there are, also outside of the steps. */
	get calls(): number {
		for (; this.counted < this.store.events.length; this.counted++) {
			const ev = this.store.events[this.counted];
			if (ev.e === 'action') {
				this.numbers.add(ev.no);
			}
		}
		return this.numbers.size;
	}

	/** Its calls for the website and the phone, while the answer is being written. */
	get forWeb(): IWebJob {
		return { job: this.store.job, events: this.store.events, running: true, hideOpen: true, protectedCalls: this.protectedCalls, callText: this.callText };
	}

	/** What came from a protected location taken out of a text. */
	mask(text: string): string {
		return this.protection ? this.protection.mask(text) : text;
	}
}

export interface ICentralJobEnd {
	readonly result: IJobResult;
	/** The only task ended before the AI wrote an answer: a limit, or it only went round in circles. The chat has one written from the last steps. */
	readonly unwritten?: { readonly steps?: IAgentLoopProgress; /** What the user reads under it: what is not done. */ readonly open: string };
}

/** Runs the job of an answer. Its text is in the answer when this ends, unless none was written (`unwritten`). */
export async function runCentralJob(d: ICentralJobDeps, store: JobStore, token: CancellationToken): Promise<ICentralJobEnd> {
	const disposables = new DisposableStore();
	const { progress } = d.answer.host;
	try {
		// (what is saved never has the key; the user's own words are no secret that a protected file gave away)
		d.protection.secret = d.provider.apiKey;
		await d.protection.setOwnWords([d.request, d.alongside, d.rules]);
		await d.protection.judgeAll(d.waiting?.() ?? []);
		if (progress) {
			progress.maskForWeb = t => d.protection.mask(t);
		}
		disposables.add(store.onDidAdd(ev => {
			d.file?.job(ev);
			if (progress) {
				addJobRows(progress, store.job, store.events, ev, secretsOf(d));
				d.answer.host.onProgress?.();
			}
			d.onChange?.();
		}));
		let left: (() => string) | undefined;
		const result = await runJob(await centralJobHost(d, store, (_task, now) => { left = now; }), store, token);
		if (!token.isCancellationRequested && isUnwritten(d.answer, result)) {
			// (the chat says itself which limit it was)
			return { result, unwritten: { ...(left ? { steps: { recent: left() } } : {}), open: isStoppedByLimit(result.stopReason) ? '' : result.finalText.trim() } };
		}
		if (!token.isCancellationRequested) {
			writeEnd(d.answer, result);
		}
		return { result };
	} finally {
		disposables.dispose();
		await d.file?.end();
	}
}

/** It neither answered nor said what it needs: it was stopped, or its last calls brought nothing new. */
function isUnwritten(answer: AgentCentralAnswer, { job, stopReason }: IJobResult): boolean {
	const last = job.tasks.length === 1 ? job.tasks[0].steps.at(-1) : undefined;
	return job.tasks.length <= 1 && !answer.text.trim() && (isStoppedByLimit(stopReason) || (stopReason === 'no_progress' && !!last && currentAttempt(last)?.report?.by === 'stall'));
}

/** The answer of the job in the text the user reads: what the last conversation wrote stands there already. */
function writeEnd(answer: AgentCentralAnswer, result: IJobResult): void {
	const { shown, claimGuard } = answer.host;
	const standing = answer.text.trim();
	const text = result.finalText.trim();
	if (!text || result.stopReason === 'error' && result.job.tasks.every(t => t.state !== 'completed') || isStoppedByLimit(result.stopReason) && result.job.tasks.length === 1) {
		// (the chat says itself why the only task was stopped, and an error)
		return;
	}
	if (standing && text.startsWith(standing)) {
		const more = text.slice(standing.length).trim();
		if (more) {
			shown.place().write(`\n\n${more}\n\n`);
		}
		return;
	}
	claimGuard.replaceSentBack(answer.text);
	shown.place().write(`\n\n${text}\n\n`);
}

/** For the texts of the job: the key, other secrets, and what came from a protected location. */
function maskOf(d: ICentralJobDeps): (text: string) => string {
	const secrets = secretsOf(d);
	return text => d.protection.maskSeen(secrets(text));
}

function secretsOf(d: ICentralJobDeps): (text: string) => string {
	return text => maskToolText(redactSecret(text, d.provider.apiKey));
}

function isStoppedByLimit(reason: AgentStopReason): boolean {
	return reason === 'max_steps' || reason === 'timeout' || reason === 'token_budget';
}

export async function centralJobHost(d: ICentralJobDeps, store: JobStore, onProgress?: IJobHost['onProgress']): Promise<IJobHost> {
	const { coding, protection, shared } = d;
	// what the calls of the program itself may do is asked anew before they run: the user allows things while the answer runs
	let ctx: ICodingToolContext = await d.access(CancellationToken.None);
	const now = async (token: CancellationToken) => { ctx = await d.access(token); };
	const mask = maskOf(d);
	const folders = new JobFolders(() => ctx.allowedFolders);
	const here = (): ICodingToolContext => ({ ...ctx, allowedFolders: folders.inOrder });
	const files: Pick<ICheckCommandDeps, 'run' | 'context'> | undefined = coding && {
		context: here,
		run: async (tool, args, c, t) => {
			const r = await coding.run(tool, args, c, t);
			// (what comes from a protected location is known from then on: nothing that is saved repeats it)
			await protection.judge({ tool, args, result: r.text });
			return r;
		}
	};
	const knowledgeWith = (context: () => ICodingToolContext) => jobKnowledge({
		request: d.request, rules: d.rules, terms: anyAgentTermsFor(name => d.loop.tools.some(t => t.name === name)), files: files && { ...files, context },
		...(d.loop.tools.some(t => t.name === GET_TICKET_DATA_TOOL) ? { readTicket: (args, t) => d.read({ id: generateUuid(), name: GET_TICKET_DATA_TOOL, args: { ...args } }, t) } : {}),
		...(coding ? { overview: () => coding.projectOverview(ctx), findFiles: query => coding.checkReferences(ctx, query) } : {})
	});
	const knowledge = knowledgeWith(here);
	const work = workInFolders(folders, here, knowledgeWith);
	const check = files && checkRunner({
		...files,
		run: async (tool, args, c, t) => {
			const own = shared.start(CHECKS, mayWriteFiles(tool, args));
			try {
				return withItsOwnFiles(await files.run(tool, args, c, t), own, c.allowedFolders);
			} finally {
				own.end();
			}
		}
	});
	return {
		transport: d.transport, provider: d.provider, loop: d.loop,
		limits: { maxSteps: d.maxSteps },
		options: { maxWorkers: d.maxWorkers, verifyAnswersByReading: d.verifyAnswersByReading, writesStuckAnswer: true },
		request: d.request, userMessage: d.userMessage, rules: d.rules, context: d.context, language: d.language,
		gather: async token => {
			const alongside = d.alongside?.trim();
			return [...(alongside ? [{ kind: 'values' as const, name: 'What goes with the message', text: alongside }] : []), ...await knowledge.gather(token)];
		},
		readFile: async (path, token) => { await now(token); return work.readFile(path, token); },
		testsOf: async (paths, token) => { await now(token); return work.testsOf(paths, token); },
		usersOf: async (paths, token) => { await now(token); return work.usersOf(paths, token); },
		worker: name => watchReplies(centralWorkerHost(d, store, name, folders), store.job, () => d.onChange?.()),
		changes: call => changesOf(call),
		get runCheck() {
			// (each command is checked for the folder it runs in)
			const allowed = () => ctx.allowedFolders.length ? ctx.allowedFolders.some(f => d.mayRunCommands({ ...ctx, allowedFolders: [f, ...ctx.allowedFolders.filter(x => x !== f)] })) : d.mayRunCommands(ctx);
			return check && allowed() ? async (command: string, timeoutSec: number, token: CancellationToken) => { await now(token); return check(command, timeoutSec, token); } : undefined;
		},
		contents: files && folderContents({ ...files, run: async (tool, args, c, t) => { await now(t); return files.run(tool, args, { ...c, allowedFolders: here().allowedFolders }, t); } }),
		folders: () => ctx.allowedFolders,
		shell: SHELL_OF_TESTS,
		// (what runs a component is among the tools that only read because of the components that do: it can run a command too)
		readTools: d.loop.tools.filter(t => isAgentCentralReadTool(t.name) && t.name !== EXPLORE_TOOL && t.name !== RUN_COMPONENT_TOOL),
		read: async (call, token) => {
			await now(token);
			return judged(protection, call, await work.read(call, token, c => d.read(c, token)));
		},
		mask, maskSecrets: secretsOf(d), onProgress
	};
}

function centralWorkerHost(d: ICentralJobDeps, store: JobStore, name: string, folders: JobFolders): ReturnType<IJobHost['worker']> {
	const { claimGuard } = d.answer.host;
	const worker: ICentralWorker = d.answer.makeWorker(name, '');
	/** Where it works now. */
	let at: IJobPlace | undefined;
	/** What the user reads as the reason when a call asks for a permission: the step it is made for. */
	const why = () => at?.step && stepOf(store.job, at.step)?.title || at?.task && taskOf(store.job, at.task)?.title || undefined;
	return {
		invokeTool: async (call, token, budget) => {
			const o = await worker.invokeTool({ ...call, why: call.why ?? why() }, token, budget);
			if (call.name === READ_FILE_TOOL && !o.isError) {
				folders.saw(call.args.path, FolderSign.Read);
			}
			o.changedFiles?.forEach(f => folders.saw(f, FolderSign.Changed));
			return judged(d.protection, call, o);
		},
		onEvent: (event, place) => {
			at = place;
			if (event.kind === 'tool_result' && event.outcome.protected && place.no !== undefined) {
				d.onProtected?.(place.no);
			}
			d.file?.event(event, place);
			worker.onEvent(event, centralPlaceOf(store.job, place));
		},
		takeToolExchanges: worker.takeToolExchanges,
		repeated: worker.noProgress.repeated, approachChanged: worker.noProgress.restart, bind: worker.noProgress.bind,
		readLast: worker.filesRead,
		// a tool record that was typed instead of made (CI-172), then what is not there and what was not done (CI-205, CI-215)
		checkText: async (text, token) => (at?.answers ? claimGuard.onAnswer(text) : undefined) || (claimGuard.check(text) && FAKE_CLAIM_NUDGE) || worker.checkText(text, token),
		dispose: () => worker.end()
	};
}

/** Whether a call touched something protected is known from now on: later texts that repeat it are masked. */
async function judged(protection: AnswerProtection, call: IAgentToolCall, o: IAgentToolOutcome): Promise<IAgentToolOutcome> {
	// (a call that ran in the chat was looked at there)
	return o.protected !== undefined ? o : { ...o, protected: await protection.judge({ tool: call.name, args: call.args, result: o.text, ...(o.blocked || o.notRun ? { notRun: true } : {}) }) };
}

// ----- what the chat shows of the job while it runs -----

const short = (title: string, max = 60) => title.length > max ? `${title.slice(0, max - 3).trimEnd()}...` : title;

/** Where an event belongs, in the words of the status line. */
export function centralPlaceOf(job: IJob, p: IJobPlace): ICentralPlace {
	const task = p.task === undefined ? undefined : taskOf(job, p.task);
	const title = task && job.tasks.length > 1 ? `${task.id} ${short(task.title)}` : '';
	if (p.role === 'writer') {
		return { answers: true };
	}
	if (p.role === 'executor' || (p.role === 'planner' && task)) {
		const steps = task ? planSteps(task) : [];
		const n = steps.findIndex(s => s.id === p.step) + 1;
		const at = p.role === 'planner' ? 'planning' : steps.length > 1 && n ? `step ${n} of ${steps.length}` : '';
		const where = [title, at].filter(Boolean).join(', ');
		return { ...(p.answers ? { answers: true } : {}), where: where.charAt(0).toUpperCase() + where.slice(1) };
	}
	const step = task && p.step ? stepOf(job, p.step) : undefined;
	const doing = p.role === 'planner' ? 'Understanding the request'
		: p.role === 'judge' ? 'Deciding what to do next'
			: !task ? 'Checking the whole result'
				: !step || currentAttempt(step)?.report ? `Checking ${thingOf(task)}` : 'Preparing the tests';
	return { beside: title ? `${title}: ${doing.charAt(0).toLowerCase()}${doing.slice(1)}` : doing };
}

const thingOf = (t: IJobTask) => t.output === 'answer' ? 'the answer' : 'the work';

/** The steps of the answer: what was understood, and what every check found. This computer shows them as they are; the progress masks them for the website. */
function addJobRows(progress: AgentCentralProgress, job: IJob, events: readonly JobEvent[], ev: JobEvent, secrets: (text: string) => string): void {
	const add = (label: string, detail: string, ms: number, state: 'ok' | 'failed' | 'warning') => progress.addJobRow(secrets(label), secrets(detail), ms, state);
	const msSince = (at: string | undefined) => at ? Math.max(0, Date.parse(ev.at) - Date.parse(at)) : 0;
	if (ev.e === 'phase' && ev.phase === 'working' && events.filter(x => x.e === 'phase' && x.phase === 'working').length === 1) {
		const n = job.tasks.length;
		const label = `Understood the request: ${n} task${n === 1 ? '' : 's'}`;
		add(label, [label, ...job.tasks.map(t => `${t.id}. ${t.title}${t.doneWhen.length ? ` (done when: ${t.doneWhen.join('; ')})` : ''}`), ...job.notes.map(x => x.text)].join('\n'), msSince(events[0]?.at), job.notes.length ? 'warning' : 'ok');
	} else if (ev.e === 'judge') {
		const step = stepOf(job, ev.on);
		const task = taskOf(job, ev.on.split('/')[0]);
		if (step && task) {
			const since = events.findLast(x => x.e === 'checking' && x.on === ev.on && x.n === ev.n)?.at;
			const row = checkRow(job, task, step);
			add(row.label, row.detail, msSince(since), row.state);
		}
	} else if (ev.e === 'phase' && ev.phase === 'writing') {
		const met = job.requirements.filter(r => r.state === 'met').length;
		const wanted = job.requirements.filter(r => r.state !== 'dropped');
		const label = `Checked the whole result: ${met} of ${wanted.length} ${wanted.length === 1 ? 'thing' : 'things'} you asked for ${met === 1 ? 'is' : 'are'} done`;
		add(label, [label, ...wanted.map(r => `${r.id}. ${r.title}: ${requirementWords(r).label}${r.why ? ` (${r.why})` : ''}`)].join('\n'), msSince(events.findLast(x => x.e === 'phase' && x.phase === 'accepting')?.at), met === wanted.length ? 'ok' : 'warning');
	}
}

function checkRow(job: IJob, task: IJobTask, step: IJobStep): { readonly label: string; readonly detail: string; readonly state: 'ok' | 'failed' | 'warning' } {
	const attempt = currentAttempt(step)!;
	const j = attempt.judgment!;
	const cases = countedCases(step).map(c => ({ c, r: outcomeOf(attempt, c.id) })).filter(x => x.r);
	const passed = cases.filter(x => x.r!.got === 'pass').length;
	const decided = j.decision === 'continue' ? '' : `. Now: ${decisionWords(j).label.toLowerCase()}`;
	const of = job.tasks.length > 1 || planSteps(task).length > 1 ? `"${short(planSteps(task).length > 1 ? step.title : task.title)}"` : thingOf(task);
	const label = `Checked ${of}: ${cases.length ? `${passed} of ${cases.length} ${cases.length === 1 ? 'point' : 'points'} right` : 'nothing could be checked'}${decided}`;
	return {
		label, state: j.decision === 'continue' ? passed === cases.length ? 'ok' : 'warning' : j.decision === 'abort' ? 'failed' : 'warning',
		detail: [label, ...cases.map(({ c, r }) => `- ${c.what}: ${CASE_RESULT_LABELS[r!.got]}${r!.why ? ` (${r!.why})` : ''}`), ...(j.why ? [j.why] : [])].join('\n')
	};
}
