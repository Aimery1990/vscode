/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { VSBuffer } from '../../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { IDisposable } from '../../../../../base/common/lifecycle.js';
import { AgentLoopEvent, IAgentLoopCallbacks, IAgentLoopProvider, IAgentLoopRequest, IAgentLoopResult, IAgentLoopTool, IAgentToolBudget, IAgentToolCall, IAgentToolOutcome, IReplyWriting } from '../../common/agentLoop.js';
import { IFileBeforeAfter } from '../../common/fileProgress.js';
import { IKnownProblem, IOtherProblem } from '../../common/otherProblems.js';
import { IJob, JobEvent, JobRole, JobStore } from '../../common/orchestration/jobModel.js';
import { IJobSource } from '../../common/orchestration/jobPrompts.js';
import { ITemporaryPlaces } from '../../common/orchestration/ownTemporary.js';
import { ILlmTransport } from '../llmProviders/llmHttp.js';

/*
 * AI-07: what the agent engine (jobRunner.ts) needs from the place it runs in: an AI Agent card (aiAgentCardRunner.ts) or
 * an answer of Agent Central (centeredChatWidget.ts). The host owns the model access, the tools with all their checks
 * (permissions, folders, protected locations, questions to the user), the screen and the log. The engine owns the plan,
 * who works on what, the test cases, the checks and the decisions. It never touches a file or a tool itself.
 */

/** Where a model turn or a tool call belongs. */
export interface IJobPlace {
	readonly role: JobRole;
	readonly task?: string;
	/** The id of the step ("T1/S2"). */
	readonly step?: string;
	readonly attempt?: number;
	/** tool_call / tool_result: the number of the call in the whole job, over all workers and rounds. */
	readonly no?: number;
	/** tool_call: what it is made on, in a few words. */
	readonly target?: string;
	/** The text of this conversation is the answer the user reads: a job of one task, or the final answer. */
	readonly answers?: boolean;
}

/** What the host keeps for one conversation (a worker has one at a time): never shared between two of them. */
export interface IJobWorkerHost extends IDisposable {
	/** Runs a tool call with every check of the host; `call.id` is unique in the job. Must not throw. */
	invokeTool(call: IAgentToolCall, token: CancellationToken, budget?: IAgentToolBudget): Promise<IAgentToolOutcome>;
	/** Everything the loop reports, for the screen and the log. */
	onEvent(event: AgentLoopEvent, place: IJobPlace): void;
	/** AI-37: how far the reply is that this conversation waits for (at most once a second). Only for the screen. */
	onWriting?(reply: IReplyWriting, place: IJobPlace): void;
	readonly takeToolExchanges?: IAgentLoopCallbacks['takeToolExchanges'];
	readonly maskSaved?: IAgentLoopCallbacks['maskSaved'];
	/** The last calls when they only repeat what the model already has; undefined: it moves on. */
	repeated(): readonly string[] | undefined;
	/** AI-89: it was asked often enough about calls that are almost the same. */
	isSpent?(): boolean;
	/** The work goes another way (a decision of the Judge): count again, and let lost content be read once more. */
	approachChanged(): void;
	/** `holds` says whether a tool result is still whole in what the model reads. Called for every new conversation: what was read before it is not in it. */
	bind(holds: (resultText: string) => boolean): void;
	/** The files this worker read last, the newest first (the paths as the host shows them). */
	readLast(): readonly string[];
	/** The checks of an answer that need no model call (names that do not exist, files called done without a change, sums). A text: what is wrong. */
	checkText?(text: string, token: CancellationToken): Promise<string | undefined>;
	/** What the last of these checks looked at, in one line or more ("10 names checked, all found"). */
	textChecked?(): string | undefined;
}

/** Copies of the files a job changes. */
export interface IJobPoints {
	/** Keeps the changed files as they are now; the name of the point (undefined: it could not be kept). `forTest`: only until the test is over. */
	keep(title: string, forTest?: boolean): Promise<string | undefined>;
	/** The text of these files at the point and now (only those that differ). */
	since(point: string, paths: readonly string[]): Promise<readonly IFileBeforeAfter[]>;
	/**
	 * Puts these files back to what they were at the point. A text: what was left as it is, and why. What somebody else
	 * wrote, or may have written while a command ran, stays. `proven`: that a test itself made these changes was tried out.
	 */
	putBack(point: string, paths: readonly string[], proven?: boolean): Promise<string | undefined>;
	/**
	 * The test a point was kept for is over: until then it is never one of those that go when there are too many.
	 * `keepAs`: it stays under this title; the number the user knows it by. `files`: only for these, so an older point that
	 * has the same of them does as well.
	 */
	release(point: string, keepAs?: string, files?: readonly string[]): Promise<number | undefined>;
	/**
	 * Right before these files go back to `before` only to try something out: when AnyAgent ends before the result is
	 * called, its next start brings them to what they are at `after`. `work`: whose work is taken away for that, as the
	 * user reads it (without it: a test runs once more). `isBack`: `before` is what a try left in the files, and `after` what
	 * they were before it.
	 */
	tryOut(before: string, after: string, paths: readonly string[], work?: string, isBack?: true): Promise<() => Promise<void>>;
	/** AI-36: what a file was at the point, as it is on the disk. Undefined: it was not there, or there is no copy of it. */
	contentOf(point: string, path: string): Promise<VSBuffer | undefined>;
}

/** AI-45: what is in the files right now, whoever changed them. Undefined: that could not be said in full. */
export interface IJobContents {
	/** The files of the repository a folder lies in that are not as in `commit` (undefined: the newest one, `head`), with a sum of what is in them ('': it is gone). */
	repository(folder: string, commit: string | undefined, token: CancellationToken): Promise<{ readonly root: string; readonly head: string; readonly commit: string; readonly files: ReadonlyMap<string, string> } | undefined>;
	/** The same of these paths ("*" can be in them); 'folder': it is no file, or by its name none in a place where the run may not look. */
	of(paths: readonly string[], token: CancellationToken): Promise<ReadonlyMap<string, string> | undefined>;
}

export interface ICheckCommandResult {
	readonly exitCode: number;
	/** What it printed (the end of a long output). */
	readonly output: string;
	readonly timedOut?: boolean;
	/** ... after so many seconds: a command that took longer before gets more than it was asked with. */
	readonly stoppedAfter?: number;
	/** AI-107: ... because whoever was told that it may hang said so (WhenSilent). */
	readonly isStopped?: true;
	/** It could not be run at all: not allowed, too risky, the program is missing. */
	readonly notRun?: string;
	/** The files it changed (a check must not change the work). */
	readonly changed: readonly string[];
	/** AI-34: files it changed that are its own: a log it was told to write, something in the temporary folder. */
	readonly own?: readonly string[];
	/** AI-34: what the build in it made and git ignores. It stays: the next test has to try the new program too. */
	readonly built?: readonly string[];
	/** AI-34: there is a build in the command, and it surely ran to its end, or it may have stopped in the middle. */
	readonly build?: 'done' | 'half';
	/** A program it started still ran when it was over, and was ended. */
	readonly leftRunning?: boolean;
	/** Files that changed meanwhile, while a program of the run worked in the background: nobody can tell which of the two it was. */
	readonly beside?: readonly string[];
	/** AI-49: files and folders that are gone and that git ignored: nobody has a copy of them, so trying it out again shows nothing. */
	readonly gone?: readonly string[];
	readonly ms: number;
}

/** AI-107: a command that still runs, and may hang. */
export interface ISilentCheck {
	/** So long it runs already, and so long it may run. */
	readonly ms: number;
	readonly limitSec: number;
	/** Why it may hang. */
	readonly why: string;
	/** What it printed so far (the end of a long output). */
	readonly output: string;
	/** Going on, it is said again after so long without anything new. */
	readonly nextMs: number;
}
/** True: it goes on. False: it is stopped. */
export type WhenSilent = (so: ISilentCheck) => Promise<boolean>;

/** The limits the user set, for the whole job (undefined / Infinity: none). The engine sets none of its own. */
export interface IJobLimits {
	readonly maxSteps: number;
	readonly timeLimitMs?: number;
	readonly maxTotalTokens?: number;
}

export interface IJobOptions {
	/** How many tasks may be worked on at the same time (1: one after the other). */
	readonly maxWorkers: number;
	/** The Verifier looks up the facts of an answer itself, with the read tools (Agent Central's Deep level); else it judges from what the run read. */
	readonly verifyAnswersByReading: boolean;
	/** The host writes the answer from what was read when its only task, an answer, comes no further (Agent Central's last call without tools). */
	readonly writesStuckAnswer?: boolean;
	/** The tools that end a loop: the JSON answer of a card, "I cannot reach the goal". */
	readonly answerTool?: string;
	readonly cannotTool?: string;
}

export interface IJobHost {
	readonly transport: ILlmTransport;
	readonly provider: IAgentLoopProvider;
	/** What every conversation of a worker gets: system prompt, tools, thinking ... as the host sent it before the engine. */
	readonly loop: Omit<IAgentLoopRequest, 'provider' | 'userMessage' | 'maxSteps' | 'timeLimitMs' | 'maxTotalTokens' | 'intent' | 'endTools'>;
	readonly limits: IJobLimits;
	readonly options: IJobOptions;

	/** The user's own words (the Goal of the card, the newest message of the chat). */
	readonly request: string;
	/** The whole first message as the host builds it (the goal with the card's values and context). */
	readonly userMessage: string;
	/** Rules that hold for all the work. */
	readonly rules?: string;
	/** The part of them that the user wrote on the card, for the view (IJob.ownRules). */
	readonly ownRules?: string;
	/** A short text of the conversation before the request. */
	readonly context?: string;
	/** The language of the user ("Chinese"); undefined: not known. */
	readonly language?: string;

	/** What the user asked for, as a key (askedKey): Continue goes on with a job only while this is the same. */
	readonly asked?: string;
	/** The events of the rounds before (Continue), oldest first. */
	readonly earlier?: readonly JobEvent[];
	/** Continue, but with a new job: the user is told why. */
	readonly notGoingOn?: string;
	/** The conversation a task was left in, by task id: notes and the last steps as text (Continue). */
	leftAt?(task: string): string | undefined;

	/** Reads what the request and the rules name (tickets, files) and the project's overview: one entry each. No model call. */
	gather(token: CancellationToken): Promise<readonly IJobSource[]>;
	/** A worker of the job: the Executor of a task, or the Verifier. `name`: "T2", "T2-check". */
	worker(name: string, role: JobRole): IJobWorkerHost;

	/** What a call can change: files (also through a command), something else (tickets, workflows ...), or nothing. */
	changes(call: IAgentToolCall): 'files' | 'other' | undefined;
	/** The text of a file; undefined: there is none, or it may not be read. Never asks the user. */
	readFile(path: string, token: CancellationToken): Promise<string | undefined>;
	/** The tests that name one of these files, and the test commands the project has. No model call. */
	testsOf(paths: readonly string[], token: CancellationToken): Promise<{ readonly files: readonly string[]; readonly commands: readonly string[]; readonly folder?: string }>;
	/** The code files that import one of these, no tests (a search for its name in the import lines). No model call. */
	usersOf?(paths: readonly string[], token: CancellationToken): Promise<readonly string[]>;
	/** The folders the work is done in, with their full paths. */
	folders?(): readonly string[];
	/** Where the commands of test cases run when they do not say it themselves; undefined: that can change, so they always say it. */
	readonly commandsRunIn?: string;
	/** How the commands of test cases run here, for whoever writes one: "bash on macOS (no "timeout", no GNU options)". */
	readonly shell?: string;
	/** The programs they can use: "node 24, python3 3.14, curl". */
	readonly programs?: string;
	/**
	 * Runs the command of a test case with the limits of the run; never asks the user. Undefined: this run may not run commands.
	 * `whenSilent`: somebody can say whether it goes on when it may hang. Without it only the time limit counts.
	 */
	readonly runCheck?: (command: string, timeoutSec: number, token: CancellationToken, whenSilent?: WhenSilent) => Promise<ICheckCommandResult>;
	/** Undefined: it cannot be asked here, so every test runs each time. */
	readonly contents?: IJobContents;
	/** The tools that only read, for the Verifier; calls of them never ask the user. */
	readonly readTools: readonly IAgentLoopTool[];
	/** `given`: what the file the call names was when a test had just run (testFiles.ts); the tool shows that instead of what is in it now. */
	read(call: IAgentToolCall, token: CancellationToken, given?: VSBuffer): Promise<IAgentToolOutcome>;
	/** Undefined: no copies are kept here, so nothing can be put back. */
	readonly points?: IJobPoints;
	/** AI-104: the temporary folders of the computer, for what the check puts there. */
	readonly places?: ITemporaryPlaces;
	/** The changed files that are not committed; undefined: the job does not commit. */
	notCommitted?(): Promise<readonly string[]>;
	/** Masks secrets and protected content in a text that is saved. */
	mask(text: string): string;
	/** Only the keys and passwords in it masked: what the models of this run may read, also when it comes from a protected location the run may read. */
	maskSecrets(text: string): string;
	/** For checks: a look at the work after so many model turns without a report (else CONTROL.checkpointTurns). */
	readonly lookAfterTurns?: number;
	/** CI-313: problems beside the task that have an open ticket already, so that `sameAs` can name one. Undefined: this run makes no tickets for them. */
	knownProblems?(): Promise<readonly IKnownProblem[]>;
	/** The state of the work so that it can be saved while it runs (after every model turn of a worker). */
	onProgress?(task: string, left: () => string): void;
}

/** What a job ends with; the fields of a loop's result keep their meaning for the code around it. */
export interface IJobResult extends IAgentLoopResult {
	readonly job: IJob;
	/** What is not done, each in one plain sentence (empty: everything is). */
	readonly open: readonly string[];
	/** The reason the goal cannot be reached, when the work ended with that. */
	readonly notReached?: string;
	/** The accepted value of `options.answerTool`. */
	readonly answer?: unknown;
	/** CI-313: problems that were not asked for and that this work did not cause; masked. The card makes tickets of them. */
	readonly otherProblems?: readonly IOtherProblem[];
}

export type RunJob = (host: IJobHost, store: JobStore, token: CancellationToken) => Promise<IJobResult>;
