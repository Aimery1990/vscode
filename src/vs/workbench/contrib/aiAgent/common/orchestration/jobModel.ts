/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../../base/common/event.js';
import { hash } from '../../../../../base/common/hash.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';

/*
 * AI-07: the job model of the agent engine. A JOB is one run of an AI Agent card or one answer of Agent Central:
 *
 *   job -> requirements (WHAT the user wants) -> tasks (the WORK, a graph) -> plans (versions) -> steps -> attempts
 *
 * Everything that happens is an EVENT (JobEvent). applyJobEvent() is the only place that changes a job, so the screen,
 * the run log, Continue and the tests all read the same thing: a job is the sum of its events. The events are saved in the
 * run log of the run, one line each (common/orchestration/jobLog.ts); reading the lines again gives the same job.
 *
 * Every step has the eight fields the user asked for: Reason (`why`), Step (`title`), Expected (`expected`), Action (the
 * tool calls of its attempts), Result (`report`), Check (`check`), Progress and Decision (`judgment`).
 *
 * The values of the word types below are saved: never rename one, only add.
 */

// ----- the words -----

export type TaskState = 'draft' | 'analyzing' | 'blocked' | 'ready' | 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
export const TASK_STATES: readonly TaskState[] = ['draft', 'analyzing', 'blocked', 'ready', 'queued', 'running', 'completed', 'failed', 'cancelled'];
/** No worker will touch the task again, unless it is opened again (Continue, a finding of the acceptance). */
export const ENDED_STATES: readonly TaskState[] = ['completed', 'failed', 'cancelled'];

/** `partly` and `not_met` are the verdict of the acceptance or follow from the tasks; `dropped`: the user took it back. */
export type RequirementState = 'open' | 'met' | 'partly' | 'not_met' | 'dropped';
/** AI-66: why a requirement is `open` although somebody looked at it: it is put right just now, or not all of it could be tried. */
export type RequirementNow = 'correcting' | 'not_checked';

/**
 * data: the task uses a result (`what`) of the other one, and may start as soon as that result is there and checked;
 * completion: the other task must be finished; logical: only the order matters (both change the same file), it may also
 * start when the other one failed; condition: it is done only when `if` is true of the other one's result.
 */
export type NeedKind = 'data' | 'logical' | 'completion' | 'condition';
export type NeedState = 'open' | 'met' | 'not_met';

export type StepState = 'waiting' | 'running' | 'checking' | 'accepted' | 'unproven' | 'failed' | 'replaced';
/** The step counts as finished (`unproven`: taken, but something of it could not be checked). */
export const FINISHED_STEPS: readonly StepState[] = ['accepted', 'unproven'];

/** new: fails before the work and passes after it; still: works before the work and must go on working. */
export type CaseKind = 'new' | 'still';
/** command: exit code 0; file: a text is in a file (or the file is there); look: the Verifier reads; answer: read in the text the Executor gave; auto: a fact the program knows. */
export type CaseHow = 'command' | 'file' | 'look' | 'answer' | 'auto';
export type CaseResult = 'pass' | 'fail' | 'unclear' | 'not_run';

/** partial: closer than before, not all of it; none: nothing new passed; stagnation: none several times in a row; regression: something that worked is broken. */
export type ProgressClass = 'progress' | 'partial' | 'none' | 'stagnation' | 'regression' | 'blocked';
export type Decision = 'continue' | 'retry' | 'revise' | 'replan' | 'block' | 'abort';
export const DECISIONS: readonly Decision[] = ['continue', 'retry', 'revise', 'replan', 'block', 'abort'];
export type FailureCause = 'executor' | 'verifier' | 'planning' | 'context' | 'dependency' | 'environment';
export const FAILURE_CAUSES: readonly FailureCause[] = ['executor', 'verifier', 'planning', 'context', 'dependency', 'environment'];

export type JobRole = 'planner' | 'executor' | 'verifier' | 'judge' | 'writer';
export const JOB_ROLES: readonly JobRole[] = ['planner', 'executor', 'verifier', 'judge', 'writer'];
/** The error of a call of a role that was stopped: nothing failed. */
export const ROLE_STOPPED = 'stopped';
/** The report of an Executor that ended twice without a word. */
export const SILENT = 'The Executor stopped without a word.';

export type JobPhase = 'planning' | 'working' | 'accepting' | 'writing' | 'ended';
/** done: every requirement is met; not_done: it ended by itself with something open; stopped: by the user or a limit the user set. */
export type JobEnd = 'done' | 'not_done' | 'stopped' | 'error';

/** user: only the user can decide or do it; aside: everything was tried for now, one more round after the other tasks. */
export type BlockerKind = 'user' | 'dependency' | 'environment' | 'aside';

/** How an attempt began: the first one, after RETRY, after more time was given, only a new check (a test case was corrected), after an interruption. */
export type AttemptStart = 'first' | 'retry' | 'more' | 'recheck' | 'resume';
/** How the attempt's report came: the Executor's text or tool call; the program asked for a check because of a stall, a checkpoint; the Executor said that it cannot go on. */
export type ReportBy = 'text' | 'tool' | 'stall' | 'checkpoint' | 'blocked';
/** by `blocked`: what is missing, as the Executor says it. impossible: nothing can help (only then may the work be given up at once). */
export type BlockedKind = 'user' | 'dependency' | 'environment' | 'impossible';
/** rule: every case passed, no model call was needed; judge: a model call; program: the Judge's decision could not be used. */
export type JudgedBy = 'rule' | 'judge' | 'program';

// ----- the job -----

export interface ITokenUse {
	calls: number;
	input: number;
	output: number;
	/** AI-80: the part of `input` the provider read from its prompt cache (it costs much less). Not there: none was reported. */
	cached?: number;
	ms: number;
}

export interface IJobRequirement {
	readonly id: string;
	title: string;
	/** The user's own words it comes from (found in the request by the program). */
	quote?: string;
	doneWhen: readonly string[];
	/** UI-246: the stage it belongs to. */
	stage?: string;
	state: RequirementState;
	now?: RequirementNow;
	why?: string;
	missing?: string;
}

/**
 * UI-246: requirements that belong together, for whoever reads the page. The work is not done or checked stage by stage: how
 * one stands follows from its requirements (jobStages.ts). `needs`: the stages it builds on; nothing waits for that.
 */
export interface IJobStage { readonly id: string; readonly title: string; readonly needs: readonly string[] }

/**
 * UI-246: what was said of the requirements while one AI does all of the work: which ones it works on (`working`), worked on
 * before (`worked`), which ones the look at the end tries (`checking`) and tried by now (`checked`). None of it says that
 * something is right. All empty: nothing was said, so nobody knows.
 */
export interface IRequirementsNow { working: readonly string[]; worked: readonly string[]; checking: readonly string[]; checked: readonly string[] }

/** UI-246: a part of the work one AI does, as it names it right before the first action of it: "Test in the dark theme". */
export interface IJobPart { readonly id: string; readonly title: string; readonly at: string }

export interface IJobNeed {
	/** The task whose result is needed. */
	readonly on: string;
	kind: NeedKind;
	/** The name of the result (one of `gives` of the other task). */
	what?: string;
	/** kind condition: when this is true of the other task's result, the task is done; else it is cancelled. */
	when?: string;
	state: NeedState;
	why?: string;
}

export interface IJobCase {
	/** `<step>/C<n>` */
	readonly id: string;
	/** The line of `expected` it proves. */
	covers: string;
	what: string;
	how: CaseHow;
	kind: CaseKind;
	command?: string;
	file?: string;
	contains?: string;
	/** verifier: written by the Verifier; criteria: the plan's own "done when" line; program: added by the program. */
	by: 'verifier' | 'criteria' | 'program';
	at: string;
	/** It was written after the work had begun (a corrected case, a checkpoint without a change): shown to the user. */
	late?: boolean;
	replaces?: string;
	/** AI-85: it is seen by looking (a text, a file, git), nothing has to run for it. */
	inFiles?: boolean;
	before?: { readonly got: CaseResult; readonly why?: string };
	/** It counts no more: why, and the words of the request that show it. */
	out?: { readonly why: string; readonly quote?: string };
}

/** One tool call of the Executor (its arguments and result are the run log's `step` line with the same number). */
export interface IJobAction {
	/** The number of the call in the whole run. */
	readonly no: number;
	readonly tool: string;
	/** What it was made on, in a few words. */
	readonly on: string;
	readonly why?: string;
	/** UI-244: what the AI said right before it. */
	readonly said?: string;
	state: 'running' | 'ok' | 'failed' | 'blocked';
	ms?: number;
	/** The files, tickets ... it gave a new content. */
	changed?: readonly string[];
	/** blocked: the words that say why it was not run ("Skipped (already read)"). */
	notRun?: string;
	/** UI-246: the requirements the AI worked on when it made it (`req_now`). Not there: none was named, or all of them were. */
	readonly serves?: readonly string[];
	/** UI-272: it belongs to a part of which the AI has not said for which requirements it is. */
	readonly unsaid?: true;
	/** UI-246: the part of the work it belongs to, by its place in IJob.parts. Not there: none was named in this attempt yet. */
	readonly part?: number;
	/** When it began (of one that was not run: when that was noted). */
	readonly at?: string;
}

export interface IJobFile {
	readonly path: string;
	readonly change: 'created' | 'changed' | 'deleted';
	/** AI-43: it changed while a command ran that does not name it: nobody knows who wrote it (JobFacts.unsure). */
	readonly unsure?: true;
}

/**
 * What the AI said. The events have it without what came from a protected location, for they are saved and shown. The run
 * itself works on with all of it (`inFull`, only when something was left out): the other tasks, the final answer.
 */
export interface ISaid {
	readonly text?: string;
	readonly inFull?: string;
}

export const allOf = (said: ISaid | undefined): string | undefined => said?.inFull ?? said?.text;

export interface IJobReport extends ISaid {
	readonly by: ReportBy;
	readonly kind?: BlockedKind;
	readonly text: string;
	readonly selfTest: readonly string[];
	readonly problems: readonly string[];
	readonly at: string;
}

export interface ICaseOutcome {
	/** The id of the case. */
	readonly id: string;
	readonly got: CaseResult;
	readonly why?: string;
	/** What shows it: the end of an output, words copied from a file. */
	readonly evidence?: string;
	readonly ms?: number;
	/** A test of an earlier step that gives no result now, and passed before: what was done since then can be the reason (AI-37). */
	readonly worked?: boolean;
	/** `why` and `evidence` whole, as long as the run goes on (ISaid). Not there: nothing was left out. */
	readonly inFull?: ICaseTexts;
}

export type ICaseTexts = Pick<ICaseOutcome, 'why' | 'evidence'>;

/** What a test gave, for whoever goes on working with it in the same run. */
export const whole = (r: ICaseOutcome): ICaseOutcome => r.inFull ? { ...r, ...r.inFull } : r;

export interface IJudgment {
	readonly by: JudgedBy;
	readonly progress: ProgressClass;
	readonly decision: Decision;
	readonly why: string;
	readonly causes: readonly FailureCause[];
	/** The cases (ids) and facts it rests on. */
	readonly evidence: readonly string[];
	/** What has to be done now. */
	readonly next?: string;
	/** false: the files were put back to what they were before the attempt. */
	readonly keep?: boolean;
	/** The program corrected something the Judge said, and why. */
	readonly corrected?: string;
	readonly at: string;
}

/** A command of the look at the finished work. `cases` (ids): those it says it is for, and those it printed something for; there may be none. */
export interface IJobTry { readonly no: number; readonly command: string; readonly at: string; cases: readonly string[]; /** Not there: it runs. */ ms?: number; notRun?: string }

export interface IJobAttempt {
	readonly n: number;
	readonly start: AttemptStart;
	readonly at: string;
	endedAt?: string;
	readonly actions: IJobAction[];
	report?: IJobReport;
	/** The files that differ from the beginning of the attempt. */
	files: readonly IJobFile[];
	/** The restore point kept before its first change. */
	before?: string;
	/** It was taken back, but these of its files are not as before it. */
	notBack?: readonly string[];
	check: ICaseOutcome[];
	/** UI-250: when the AI was told to judge its way anew; `after`: so many actions it had done. */
	told?: { readonly at: string; readonly why: string; readonly after: number }[];
	/** UI-250: what the check had found wrong when this attempt began to correct it, by requirement. */
	corrects?: { readonly id: string; readonly what?: string }[];
	/** UI-246: the commands of the look at the finished work, in their order. */
	tries?: IJobTry[];
	/** The cases are being run now. */
	checking?: boolean;
	/** UI-259: the check of it began, also when it was cut off: then `checking` is over and there is no judgment. */
	checkBegan?: true;
	judgment?: IJudgment;
}

export interface IJobStep {
	/** `<task>/S<n>`: counts on over the plan versions, so an id is never used twice. */
	readonly id: string;
	/** The plan version it came with. */
	readonly v: number;
	title: string;
	/** Reason: why this step is needed. */
	why: string;
	expected: readonly string[];
	/** How the new things it makes are called and what comes back, fixed before the tests are written: the work, its tests and the later work keep to it. */
	calledLike?: readonly string[];
	/** The files it will change. */
	files: readonly string[];
	/** The names of the results other tasks may use as soon as the step is accepted. */
	gives: readonly string[];
	state: StepState;
	stateWhy?: string;
	readonly cases: IJobCase[];
	/** The test of it that runs or waits now (UI-234). */
	trying?: ITrying;
	readonly attempts: IJobAttempt[];
	/** Why its text was changed (REVISE), oldest first. */
	readonly revisions: { readonly at: string; readonly why: string; readonly title: string; readonly expected: readonly string[] }[];
}

/** before: on the project as it was before the work; again: the same test a second time; waits: until the tasks in `for` are quiet. */
export type TryingAs = 'before' | 'again' | 'waits';
/** `id`: of the case; `at`: since when; `also` (AI-51): the other cases of the step that the same start of the program is for. */
export interface ITrying { readonly id: string; readonly at: string; readonly as?: TryingAs; readonly for?: readonly string[]; readonly also?: readonly string[] }
/** A model call of a role that goes on now. `what`: as in its `use` event. */
export interface IAsking { readonly role: JobRole; readonly what: string; readonly task?: string; readonly on?: string; readonly at: string }

export interface IJobPlan {
	readonly v: number;
	readonly at: string;
	/** planner: the task's own plan; program: a small task is one step, taken from the task. */
	readonly by: 'planner' | 'program';
	/** From version 2: why the plan before was given up, how this one differs, what it rests on. */
	readonly why?: string;
	readonly differs?: string;
	readonly basis?: string;
	/** The ids of its steps in order; the finished ones of the plan before come first. */
	readonly steps: string[];
	replaced?: boolean;
}

export interface IJobBlocker {
	readonly kind: BlockerKind;
	readonly what: string;
	/** The question the user has to answer (IJob.questions). */
	readonly question?: string;
	readonly at: string;
}

export interface IJobTask {
	readonly id: string;
	readonly parent?: string;
	title: string;
	/** Reason: why this work is needed and why it is one task. */
	why: string;
	/** The requirements it serves. */
	serves: readonly string[];
	output: 'change' | 'answer';
	doneWhen: readonly string[];
	gives: readonly string[];
	/** The files or folders it creates or edits; "unknown": cannot be told yet. */
	changes: readonly string[];
	size: 'small' | 'large';
	/** plan: made at the start; split: a part of a larger task; acceptance: something was missing at the end; repair: another task cannot use the result of `repairs`. */
	by: 'plan' | 'split' | 'acceptance' | 'repair';
	/** The finished task whose result it corrects. */
	readonly repairs?: string;
	/** The test cases that passed when their task was finished and fail now: they are its own tests. */
	readonly broke?: readonly string[];
	/** For each line of `doneWhen` the command that showed that the finished work does not do it: they are its own tests. */
	readonly proofs?: readonly string[];
	/** Split: what has to be put together when the parts are done; empty: nothing. */
	join?: string;
	needs: IJobNeed[];
	state: TaskState;
	/** It was set aside, and is tried once more now that nothing else can run; it is not tried a third time in this round. */
	secondRound?: boolean;
	/** When the user pressed Continue the last time since it was made: how often it was sent back or planned anew counts from there. */
	continued?: string;
	stateWhy?: string;
	readonly at: string;
	startedAt?: string;
	endedAt?: string;
	blocker?: IJobBlocker;
	/** The user wants it to begin now, whatever else is going on: from the click until it begins. */
	startNow?: boolean;
	readonly plans: IJobPlan[];
	readonly steps: IJobStep[];
	/** Always the whole list: the newest one counts. */
	known?: IKnown;
	/** What the other tasks and the final answer get from it. */
	result?: string;
	/** All of it, as long as the run goes on (ISaid). */
	resultInFull?: string;
	files: readonly IJobFile[];
	/** The results that are there and checked. */
	readonly artifacts: (ISaid & { readonly name: string; readonly from: string })[];
	readonly use: ITokenUse;
}

/** AI-53: what the Executor knows about its task by now, in short lines. `on`: the step it was at (the task: it still planned). */
export interface IKnown { readonly on: string; readonly at: string; readonly found: readonly string[]; readonly ruledOut: readonly string[]; readonly open: readonly string[] }

/** Something only the user can decide: what was taken instead, or the answer. */
export interface IJobQuestion {
	readonly id: string;
	readonly question: string;
	/** What the work goes on with when nobody answers. */
	assume?: string;
	/** The task that waits for the answer. */
	readonly task?: string;
	answer?: string;
}

/** What the Verifier is asked for in the final check. */
export const COMPARES = 'check the finished work against the request';

/** The tests of all finished tasks, run once more at the end. */
export interface ITestsAgain {
	readonly count: number;
	/** The cases that ran by now. */
	readonly ran: string[];
	/** How it ended, as the engine says it; undefined: it goes on, or was stopped. */
	said?: string;
	failed?: number;
	/** So many gave no result. */
	none?: number;
}

/** UI-242: one look at everything at the end (Acceptance), and the tasks it added. It follows from the other events. */
export interface IJobLook {
	/** The round of the job it was in. */
	readonly round: number;
	readonly at: string;
	readonly added: string[];
	/** The tests of all finished tasks ran once more in it. */
	again?: ITestsAgain;
	/** The work was compared with the request (COMPARES), or that began. */
	compared?: true;
	over?: true;
}

export interface IJob {
	/** The trace id: `<id>/<task>/<step>/a<attempt>` names every attempt of every job. */
	readonly id: string;
	readonly at: string;
	round: number;
	/** When this round began: the first run, or the user pressed Continue. */
	begun: string;
	request: string;
	/** The Rules of the card in this run, as the user wrote them (a run from before UI-220, and a chat: none). Only for the user to read. */
	ownRules?: string;
	model?: string;
	phase: JobPhase;
	end?: { readonly state: JobEnd; readonly why?: string; readonly at: string };
	goal: string;
	constraints: readonly string[];
	/** The request asks for commits. */
	commits?: boolean;
	readonly questions: IJobQuestion[];
	readonly requirements: IJobRequirement[];
	/** AI-66: one AI does all of it, as one task with one step. */
	oneAi?: true;
	/** What the check found wrong and the attempt that goes on corrects, by the ids of the requirements. */
	toCorrect: string[];
	/** Empty: the request is small, or the job is one of tasks. */
	readonly stages: IJobStage[];
	/** The stages the AI said it works on, in the order it said so for the first time; `stageNow`: the last one it said, until that work is over. */
	readonly stagesBegun: string[];
	stageNow?: string;
	readonly reqsNow: IRequirementsNow;
	/** In the order they began. `partNow`: the place of the one that goes on; a new attempt begins without one. */
	readonly parts: IJobPart[];
	partNow?: number;
	/** UI-272: the AI has not said for which requirements the part is that goes on. */
	partUnsaid?: true;
	/** In the order they were made; a parent before its parts. */
	readonly tasks: IJobTask[];
	readonly use: Record<JobRole, ITokenUse>;
	readonly notes: { readonly at: string; readonly text: string }[];
	/** The documents whose numbered points the finished work was read against, one by one. */
	readonly readings: IJobReading[];
	readonly looks: IJobLook[];
	/** The model calls that go on now, but for those of the Executor (UI-234). */
	readonly asking: IAsking[];
}

/** `points`: how many were read; `wrong`: those the work does not do, as the document has them; `why`: what is wrong, for each of these. */
export interface IJobReading { readonly of: string; readonly points: number; readonly wrong: readonly string[]; readonly why: readonly string[]; readonly at: string }

// ----- the events -----

interface IJobEvents {
	/** A new job, or the next round of one (Continue: round 2 and up). `asked`: IJobHost.asked. `flow`: ONE_AI, when one AI does all of it (AI-66). */
	start: { id: string; round: number; request: string; model?: string; asked?: string; flow?: string };
	/** IJob.ownRules. (Not in `start`: a line of the log has room for only one long text.) */
	own_rules: { text: string };
	phase: { phase: JobPhase };
	goal: { goal: string; constraints: readonly string[]; commits?: boolean };
	question: { id: string; question: string; assume?: string; task?: string };
	/** The user answered a question. */
	reply: { id: string; reply: string };
	/** A requirement is added or said anew. */
	req: { id: string; title: string; quote?: string; doneWhen: readonly string[]; stage?: string };
	stage: { id: string; title: string; needs: readonly string[] };
	/** The AI says that it works on this one now. Never found out from files or words. */
	stage_now: { id: string };
	/**
	 * What is worked on or tried now, by the ids of the requirements (IRequirementsNow). A list that is not there changes nothing.
	 * `working` and `checking` replace the ones before, which were worked on or tried then; `worked` adds to what it was.
	 * `part`: the AI says it of the part that goes on, so it is true of all that was done in it so far.
	 */
	req_now: { working?: readonly string[]; worked?: readonly string[]; checking?: readonly string[]; part?: true };
	/**
	 * Right before the first action of a part of the work. `working` as in `req_now`; the id is only a name: one that comes again is a new part.
	 * `unsaid`: the AI did not say for which requirements it is: it is not for those of the part before it (UI-272).
	 */
	part: { id: string; title: string; working?: readonly string[]; unsaid?: true };
	req_state: { id: string; state: RequirementState; now?: RequirementNow; why?: string; missing?: string };
	/** A task is added or said anew (its needs come as `need` events). */
	task: { id: string; parent?: string; title: string; why?: string; serves: readonly string[]; output: 'change' | 'answer'; doneWhen: readonly string[]; gives?: readonly string[]; changes?: readonly string[]; size: 'small' | 'large'; by: IJobTask['by']; repairs?: string; broke?: readonly string[]; proofs?: readonly string[] };
	task_state: { task: string; state: TaskState; why?: string };
	/** The task was split into its parts. */
	split: { task: string; join?: string };
	need: { task: string; on: string; kind: NeedKind; what?: string; when?: string; state: NeedState; why?: string };
	blocker: { task: string; kind: BlockerKind; what: string; question?: string };
	unblocked: { task: string; why?: string };
	/** The user wants a task to begin now (jobGraph.ts, startNow). */
	start_now: { task: string };
	/** A plan version; its new steps follow as `step` events. `keeps`: the finished steps of the plan before. */
	plan: { task: string; v: number; by: IJobPlan['by']; why?: string; differs?: string; basis?: string; keeps?: readonly string[] };
	/** A step is added to the newest plan of its task, or said anew (`revised`: why). */
	step: { id: string; title: string; why?: string; expected: readonly string[]; calledLike?: readonly string[]; files?: readonly string[]; gives?: readonly string[]; revised?: string };
	step_state: { id: string; state: StepState; why?: string };
	case: { id: string; covers: string; what: string; how: CaseHow; kind: CaseKind; command?: string; file?: string; contains?: string; by: IJobCase['by']; late?: boolean; replaces?: string; inFiles?: boolean };
	case_before: { id: string; got: CaseResult; why?: string };
	/** A case counts no more. */
	case_out: { id: string; why: string; quote?: string };
	attempt: { on: string; n: number; start: AttemptStart };
	/** A tool call of the Executor began or ended (the log has it as its `step` line: jobLog.ts). */
	action: { on: string; n: number; no: number; tool: string; target: string; why?: string; said?: string; state: IJobAction['state']; ms?: number; changed?: readonly string[]; notRun?: string };
	/** AI-53: the list of what the Executor knows changed (IJobTask.known). `on`: the step, or the task while it plans. */
	known: { on: string; found: readonly string[]; ruledOut: readonly string[]; open: readonly string[] };
	report: { on: string; n: number; by: ReportBy; kind?: BlockedKind; text: string; selfTest?: readonly string[]; problems?: readonly string[] };
	/** The restore point kept before the first change of the attempt. */
	before: { on: string; n: number; ref: string };
	/** The attempt was taken back, but these files are not as before it (another task changed them too). */
	not_back: { on: string; n: number; paths: readonly string[] };
	/** What differs from the beginning of the attempt. */
	changed: { on: string; n: number; files: readonly IJobFile[] };
	/** The cases begin to run. */
	checking: { on: string; n: number };
	/** One test begins, or waits. Without `id`: none runs any more, and the last one has no result yet. (`got`, `case_before` and `case_out` say that it is over, too.) */
	trying: { on: string; n: number; id?: string; as?: TryingAs; for?: readonly string[]; also?: readonly string[] };
	/** A command of the look at the finished work began, or ended (`ms`): IJobTry. */
	look_try: { on: string; n: number; no: number; command: string; cases: readonly string[]; ms?: number; notRun?: string };
	got: { on: string; n: number; id: string; got: CaseResult; why?: string; evidence?: string; ms?: number; worked?: boolean };
	judge: { on: string; n: number; by: JudgedBy; progress: ProgressClass; decision: Decision; why: string; causes?: readonly FailureCause[]; evidence?: readonly string[]; next?: string; keep?: boolean; corrected?: string };
	artifact: { task: string; name: string; from: string; text?: string };
	/** What the task gives (it is finished). */
	result: { task: string; text: string; files: readonly IJobFile[] };
	/** A model call of a role begins; its `use` event says that it is over. (Not of the Executor: its turns follow one another.) */
	asks: { role: JobRole; what: string; task?: string; on?: string };
	/** The tokens of model calls. */
	use: { role: JobRole; what: string; task?: string; on?: string; model?: string; calls: number; input: number; output: number; cached?: number; ms: number; error?: string; /** The last reply, when it could not be used. */ said?: string };
	/** The finished work was read against the numbered points of a document (IJobReading). */
	reading: { of: string; points: number; wrong: readonly string[]; why: readonly string[] };
	/** `progress`: it only says how far the work is. The history shows it, the end of the run does not. */
	/** `told` (UI-250): the AI that works was told to judge its way anew, and why; `on` and `n`: in this attempt. */
	note: { text: string; progress?: boolean; told?: string; on?: string; n?: number };
	end: { state: JobEnd; why?: string };
}

/** AI-66: `flow` of a job one AI does in one conversation (oneAi.ts); Continue goes on with a job the way it began. */
export const ONE_AI = 'one_ai';
export const isOneAi = (events: readonly JobEvent[]) => events.some(ev => ev.e === 'start' && ev.flow === ONE_AI);

export type JobEventKind = keyof IJobEvents;
/** One thing that happened: `e` says what, `at` when (ISO time). */
export type JobEvent = { [K in JobEventKind]: { readonly e: K; readonly at: string } & Readonly<IJobEvents[K]> }[JobEventKind];
/** An event without its time (JobStore.add fills it in). */
export type JobEventInput = { [K in JobEventKind]: { readonly e: K } & Readonly<IJobEvents[K]> }[JobEventKind];
/** `inFull`: all of a text the event has only in part (`got`: of its two texts). It is in the job, never in an event. */
export type JobNews = JobEventInput & { readonly inFull?: string | ICaseTexts };

// ----- ids -----

export function stepId(task: string, n: number): string {
	return `${task}/S${n}`;
}

export function caseId(step: string, n: number): string {
	return `${step}/C${n}`;
}

/** The task a step or case id belongs to. */
export function taskOfId(id: string): string {
	return id.split('/')[0];
}

/** The step a case id belongs to. */
export function stepOfId(id: string): string {
	return id.split('/').slice(0, 2).join('/');
}

/** The name of an attempt in every record: `<job>/<task>/<step>/a<n>`. */
export function traceId(job: IJob, step: string, attempt: number): string {
	return `${job.id}/${step}/a${attempt}`;
}

// ----- reading a job -----

const NO_USE = (): ITokenUse => ({ calls: 0, input: 0, output: 0, ms: 0 });

export function newJob(id: string, at: string, request: string): IJob {
	return {
		id, at, round: 1, begun: at, request, phase: 'planning', goal: '', constraints: [], questions: [], requirements: [], toCorrect: [], stages: [], stagesBegun: [], reqsNow: { working: [], worked: [], checking: [], checked: [] }, parts: [], tasks: [],
		use: { planner: NO_USE(), executor: NO_USE(), verifier: NO_USE(), judge: NO_USE(), writer: NO_USE() }, notes: [], readings: [], looks: [], asking: []
	};
}

export function taskOf(job: IJob, id: string): IJobTask | undefined {
	return job.tasks.find(t => t.id === id);
}

export function stepOf(job: IJob, id: string): IJobStep | undefined {
	return taskOf(job, taskOfId(id))?.steps.find(s => s.id === id);
}

export function childrenOf(job: IJob, id: string): IJobTask[] {
	return job.tasks.filter(t => t.parent === id);
}

/** The tasks that are worked on themselves (a split one is done by its parts). */
export function leafTasks(job: IJob): IJobTask[] {
	const parents = new Set(job.tasks.map(t => t.parent));
	return job.tasks.filter(t => !parents.has(t.id));
}

/** 0 for a task of the plan, 1 for its parts, and so on. */
export function depthOf(job: IJob, id: string): number {
	let depth = 0;
	for (let t = taskOf(job, id); t?.parent && depth < 20; t = taskOf(job, t.parent)) {
		depth++;
	}
	return depth;
}

export function currentPlan(t: IJobTask): IJobPlan | undefined {
	const p = t.plans[t.plans.length - 1];
	return p?.replaced ? undefined : p;
}

/** The steps of the task's plan, in order. */
export function planSteps(t: IJobTask, plan = currentPlan(t)): IJobStep[] {
	return (plan?.steps ?? []).map(id => t.steps.find(s => s.id === id)).filter((s): s is IJobStep => !!s);
}

/** The step the work is at: the first one of the plan that is not finished. */
export function currentStep(t: IJobTask): IJobStep | undefined {
	return planSteps(t).find(s => !FINISHED_STEPS.includes(s.state));
}

export function currentAttempt(s: IJobStep | undefined): IJobAttempt | undefined {
	return s?.attempts[s.attempts.length - 1];
}

/** The cases that count (a withdrawn one does not). */
export function countedCases(s: IJobStep): IJobCase[] {
	return s.cases.filter(c => !c.out);
}

export function outcomeOf(a: IJobAttempt | undefined, id: string): ICaseOutcome | undefined {
	return a?.check.find(r => r.id === id);
}

export function openNeeds(t: IJobTask): IJobNeed[] {
	return t.needs.filter(n => n.state === 'open');
}

export function isEnded(t: IJobTask): boolean {
	return ENDED_STATES.includes(t.state);
}

/** The questions nobody answered; `blocking`: only those a task waits for. */
export function openQuestions(job: IJob, blocking = false): IJobQuestion[] {
	return job.questions.filter(q => q.answer === undefined && (!blocking || (q.task !== undefined && taskOf(job, q.task)?.blocker?.question === q.id)));
}

export interface IJobCounts {
	readonly states: Readonly<Record<TaskState, number>>;
	readonly tasks: number;
	readonly completed: number;
	readonly requirements: number;
	readonly met: number;
	/** 0 to 1: the finished steps of the finished and current plans; a task without a plan counts as one step. */
	readonly share: number;
}

export function jobCounts(job: IJob): IJobCounts {
	const states = Object.fromEntries(TASK_STATES.map(s => [s, 0])) as Record<TaskState, number>;
	const leaves = leafTasks(job);
	let share = 0;
	for (const t of leaves) {
		states[t.state]++;
		const steps = planSteps(t);
		share += t.state === 'completed' ? 1 : steps.length ? steps.filter(s => FINISHED_STEPS.includes(s.state)).length / (steps.length + 1) : 0;
	}
	const wanted = job.requirements.filter(r => r.state !== 'dropped');
	return {
		states, tasks: leaves.length, completed: states.completed,
		requirements: wanted.length, met: wanted.filter(r => r.state === 'met').length,
		share: leaves.length ? share / leaves.length : 0
	};
}

/** Everything the model calls of the job used. */
export function totalUse(job: IJob): ITokenUse {
	return JOB_ROLES.reduce((sum, r) => addUse(sum, job.use[r]), NO_USE());
}

function addUse(to: ITokenUse, u: Partial<ITokenUse>): ITokenUse {
	to.calls += u.calls ?? 0;
	to.input += u.input ?? 0;
	to.output += u.output ?? 0;
	to.ms += u.ms ?? 0;
	if (u.cached) {
		to.cached = (to.cached ?? 0) + u.cached;
	}
	return to;
}

/** The tokens of model calls as an event `use` has them (undefined: there was no call). */
export const tokensOf = (u: Partial<ITokenUse> | undefined): Pick<ITokenUse, 'input' | 'output' | 'cached'> =>
	({ input: u?.input ?? 0, output: u?.output ?? 0, ...(u?.cached ? { cached: u.cached } : {}) });

/** Why a task that was set aside is taken up again (also in the logs of before). */
export const SECOND_ROUND = 'The other tasks are finished: it is tried once more';

// ----- the one place that changes a job -----

/**
 * Applies one event. An event that does not fit (an unknown task, a cut line of an old log) changes nothing: a damaged
 * log still gives the rest of the job. Returns whether anything changed.
 */
export function applyJobEvent(job: IJob, ev: JobEvent, inFull?: JobNews['inFull']): boolean {
	switch (ev.e) {
		case 'start':
			job.round = Math.max(job.round, ev.round);
			job.begun = ev.at;
			job.request = ev.request || job.request;
			job.model = ev.model ?? job.model;
			job.end = undefined;
			job.oneAi = ev.flow === ONE_AI || job.oneAi;
			restNow(job);
			endLook(job);
			job.phase = job.tasks.length ? 'working' : 'planning';
			job.tasks.forEach(t => t.secondRound = undefined);
			endAttempts(job, ev.at);
			// (what the user clicked in a run that is over)
			job.tasks.forEach(t => { t.startNow = undefined; t.continued = ev.at; });
			return true;
		case 'own_rules':
			job.ownRules = ev.text;
			return true;
		case 'phase':
			job.phase = ev.phase;
			if (ev.phase === 'accepting') {
				lookNow(job, ev.at);
			} else {
				endLook(job);
			}
			return true;
		case 'goal':
			job.goal = ev.goal;
			job.constraints = ev.constraints;
			job.commits = ev.commits;
			return true;
		case 'question':
			if (job.questions.some(q => q.id === ev.id)) {
				return false;
			}
			job.questions.push({ id: ev.id, question: ev.question, assume: ev.assume, task: ev.task });
			return true;
		case 'reply': {
			const q = job.questions.find(x => x.id === ev.id);
			if (q) {
				q.answer = ev.reply;
			}
			return !!q;
		}
		case 'req': {
			const had = job.requirements.find(r => r.id === ev.id);
			if (had) {
				Object.assign(had, { title: ev.title, quote: ev.quote ?? had.quote, doneWhen: ev.doneWhen, stage: ev.stage ?? had.stage });
			} else {
				job.requirements.push({ id: ev.id, title: ev.title, quote: ev.quote, doneWhen: ev.doneWhen, stage: ev.stage, state: 'open' });
			}
			return true;
		}
		case 'stage':
			if (job.stages.some(s => s.id === ev.id)) {
				return false;
			}
			job.stages.push({ id: ev.id, title: ev.title, needs: ev.needs });
			return true;
		case 'stage_now':
			if (!job.stages.some(s => s.id === ev.id)) {
				return false;
			}
			if (!job.stagesBegun.includes(ev.id)) {
				job.stagesBegun.push(ev.id);
			}
			job.stageNow = ev.id;
			return true;
		case 'req_now':
			if (!sayNow(job, ev)) {
				return false;
			}
			if (ev.part && job.partUnsaid) {
				const serves = servedNow(job);
				for (const x of currentAttempt(job.tasks.at(-1)?.steps.at(-1))?.actions ?? []) {
					if (x.unsaid && x.part === job.partNow) {
						Object.assign(x, { unsaid: undefined, serves } satisfies Partial<IJobAction>);
					}
				}
			}
			// (what the program says it works on now: what was done before in this part stays as it is)
			job.partUnsaid = ev.working ? undefined : job.partUnsaid;
			return true;
		case 'part':
			if (!ev.title.trim()) {
				return false;
			}
			job.partNow = job.parts.push({ id: ev.id, title: ev.title, at: ev.at }) - 1;
			sayNow(job, { at: ev.at, e: 'req_now', working: ev.unsaid ? [] : ev.working });
			job.partUnsaid = ev.unsaid || undefined;
			job.stageNow = ev.unsaid ? undefined : job.stageNow;
			return true;
		case 'req_state': {
			const r = job.requirements.find(x => x.id === ev.id);
			if (r) {
				Object.assign(r, { state: ev.state, now: ev.now, why: ev.why, missing: ev.missing });
				if (ev.now === 'correcting' && !job.toCorrect.includes(ev.id)) {
					job.toCorrect.push(ev.id);
					const a = currentAttempt(job.tasks.at(-1)?.steps.at(-1));
					(a && (a.corrects ??= []))?.push({ id: ev.id, ...(ev.why ? { what: ev.why } : {}) });
				}
			}
			return !!r;
		}
		case 'task': {
			const had = taskOf(job, ev.id);
			const said = { title: ev.title, why: ev.why ?? had?.why ?? '', serves: ev.serves, output: ev.output, doneWhen: ev.doneWhen, gives: ev.gives ?? had?.gives ?? [], changes: ev.changes ?? had?.changes ?? [], size: ev.size };
			if (had) {
				Object.assign(had, said);
			} else {
				// (a part whose parent is not there, a lost line of a log, is a task of its own: nobody would ever show or do it)
				const parent = ev.parent !== undefined && taskOf(job, ev.parent) ? ev.parent : undefined;
				if (ev.by === 'acceptance') {
					lookNow(job, ev.at).added.push(ev.id);
				}
				job.tasks.push({ id: ev.id, parent, by: ev.by, repairs: ev.repairs, ...(ev.broke ? { broke: ev.broke } : {}), ...(ev.proofs ? { proofs: ev.proofs } : {}), ...said, needs: [], state: 'draft', at: ev.at, plans: [], steps: [], files: [], artifacts: [], use: NO_USE() });
			}
			return true;
		}
		case 'asks':
			job.asking.push({ role: ev.role, what: ev.what, task: ev.task, on: ev.on, at: ev.at });
			if (job.phase === 'accepting' && ev.role === 'verifier' && ev.what === COMPARES) {
				lookNow(job, ev.at).compared = true;
			}
			return true;
		case 'use': {
			const asked = job.asking.findIndex(a => a.role === ev.role && a.what === ev.what && a.task === ev.task && a.on === ev.on);
			if (asked >= 0) {
				job.asking.splice(asked, 1);
			}
			if (!job.use[ev.role]) {
				// a role of a newer version
				return false;
			}
			addUse(job.use[ev.role], ev);
			const t = ev.task !== undefined ? taskOf(job, ev.task) : undefined;
			if (t) {
				addUse(t.use, ev);
			}
			return true;
		}
		case 'reading':
			job.readings.push({ of: ev.of, points: ev.points, wrong: ev.wrong, why: ev.why, at: ev.at });
			return true;
		case 'note':
			if (ev.told) {
				const a = ev.on !== undefined ? stepOf(job, ev.on)?.attempts.find(x => x.n === ev.n) : undefined;
				(a && (a.told ??= []))?.push({ at: ev.at, why: ev.told, after: a!.actions.length });
			}
			if (!ev.progress) {
				job.notes.push({ at: ev.at, text: ev.text });
			} else if (job.phase === 'accepting') {
				noteOfTests(lookNow(job, ev.at), ev.text);
			}
			return true;
		case 'end':
			job.end = { state: ev.state, why: ev.why, at: ev.at };
			job.phase = 'ended';
			restNow(job);
			endLook(job);
			endAttempts(job, ev.at);
			return true;
		case 'task_state': case 'split': case 'need': case 'blocker': case 'unblocked': case 'start_now': case 'plan': case 'artifact': case 'result': {
			const t = taskOf(job, ev.task);
			return !!t && applyToTask(t, ev, typeof inFull === 'string' ? inFull : undefined);
		}
		case 'step': {
			const t = taskOf(job, taskOfId(ev.id));
			const plan = t?.plans[t.plans.length - 1];
			const had = t?.steps.find(s => s.id === ev.id);
			if (had) {
				had.revisions.push({ at: ev.at, why: ev.revised ?? '', title: had.title, expected: had.expected });
				Object.assign(had, { title: ev.title, why: ev.why ?? had.why, expected: ev.expected, files: ev.files ?? had.files, gives: ev.gives ?? had.gives, ...(ev.calledLike ? { calledLike: ev.calledLike } : {}) });
			} else if (t && plan) {
				t.steps.push({ id: ev.id, v: plan.v, title: ev.title, why: ev.why ?? '', expected: ev.expected, files: ev.files ?? [], gives: ev.gives ?? [], ...(ev.calledLike?.length ? { calledLike: ev.calledLike } : {}), state: 'waiting', cases: [], attempts: [], revisions: [] });
				plan.steps.push(ev.id);
			}
			return !!had || !!plan;
		}
		case 'step_state': {
			const s = stepOf(job, ev.id);
			if (s) {
				s.state = ev.state;
				s.stateWhy = ev.why;
			}
			return !!s;
		}
		case 'known': {
			const t = taskOf(job, taskOfId(ev.on));
			if (t) {
				t.known = { on: ev.on, at: ev.at, found: ev.found, ruledOut: ev.ruledOut, open: ev.open };
			}
			return !!t;
		}
		case 'case': case 'case_before': case 'case_out': {
			const s = stepOf(job, stepOfId(ev.id));
			if (s?.trying?.id === ev.id && ev.e !== 'case') {
				s.trying = undefined;
			}
			return !!s && applyToCases(s, ev);
		}
		case 'trying': {
			const s = stepOf(job, ev.on);
			if (s) {
				if (job.phase === 'accepting' && ev.id !== undefined && ev.as !== 'waits') {
					const { again } = lookNow(job, ev.at);
					again?.ran.push(...[ev.id, ...ev.also ?? []].filter(id => !again.ran.includes(id)));
				}
				s.trying = ev.id === undefined ? undefined : { id: ev.id, at: ev.at, ...(ev.as ? { as: ev.as } : {}), ...(ev.for ? { for: ev.for } : {}), ...(ev.also ? { also: ev.also } : {}) };
			}
			return !!s;
		}
		case 'attempt': {
			const s = stepOf(job, ev.on);
			if (!s || s.attempts.some(a => a.n === ev.n)) {
				return false;
			}
			endAttempt(currentAttempt(s), ev.at);
			restNow(job);
			job.partNow = undefined;
			job.toCorrect = [];
			s.trying = undefined;
			s.attempts.push({ n: ev.n, start: ev.start, at: ev.at, actions: [], files: [], check: [] });
			return true;
		}
		case 'action': case 'report': case 'before': case 'not_back': case 'changed': case 'checking': case 'look_try': case 'got': case 'judge': {
			const s = stepOf(job, ev.on);
			const a = s?.attempts.find(x => x.n === ev.n);
			// (a test of an earlier step runs with the last one: its result is an event of that one)
			const tested = ev.e === 'got' ? stepOf(job, stepOfId(ev.id)) : undefined;
			if (tested?.trying && ev.e === 'got' && tested.trying.id === ev.id) {
				tested.trying = undefined;
			}
			if (s && ev.e === 'judge') {
				s.trying = undefined;
			}
			if (a && ev.e === 'checking') {
				restNow(job);
			}
			return !!a && applyToAttempt(a, ev, inFull, { serves: servedNow(job), unsaid: job.partUnsaid, part: job.partNow });
		}
		default:
			// a kind of a newer version, read from a log
			return false;
	}
}

const union = (a: readonly string[], b: readonly string[]) => [...a, ...b.filter(x => !a.includes(x))];
const without = (a: readonly string[], b: readonly string[]) => a.filter(x => !b.includes(x));

function sayNow(job: IJob, ev: EventOf<'req_now'>): boolean {
	const now = job.reqsNow;
	const known = (ids: readonly string[] | undefined) => {
		const mine = ids?.filter(id => job.requirements.some(r => r.id === id));
		return mine?.length || !ids?.length ? mine : undefined;
	};
	const [working, worked, checking] = [ev.working, ev.worked, ev.checking].map(known);
	if (worked) {
		now.worked = union(now.worked, worked);
		now.working = without(now.working, worked);
	}
	if (working) {
		now.worked = union(now.worked, without(now.working, working));
		now.working = working;
	}
	if (checking) {
		now.checked = without(union(now.checked, now.checking), checking);
		now.checking = checking;
	}
	return !!(working || worked || checking);
}

/** The work or the look is over, or begins anew: nothing is worked on or tried until it is said again. */
function restNow(job: IJob): void {
	const now = job.reqsNow;
	job.stageNow = undefined;
	job.partUnsaid = undefined;
	Object.assign(now, { worked: union(now.worked, now.working), working: [], checking: [], checked: [] } satisfies IRequirementsNow);
}

/** What is done now is for these requirements. For all of them, or nobody said for which: undefined. */
function servedNow(job: IJob): readonly string[] | undefined {
	const { working } = job.reqsNow;
	return working.length && job.requirements.some(r => r.state !== 'dropped' && !working.includes(r.id)) ? working : undefined;
}

/** The look that goes on. (Its two parts say `accepting` one after the other: that is one look.) */
function lookNow(job: IJob, at: string): IJobLook {
	const last = job.looks.at(-1);
	if (last && !last.over) {
		return last;
	}
	const look: IJobLook = { round: job.round, at, added: [] };
	job.looks.push(look);
	return look;
}

/** What Acceptance.runAgain() writes before and after the tests: the only place where the records have it (since 2026-12-26). */
function noteOfTests(look: IJobLook, text: string): void {
	const begins = /^The tests of all finished tasks run once more: (\d+)\.$/.exec(text);
	if (begins) {
		look.again = { count: Number(begins[1]), ran: [] };
		return;
	}
	const ends = /^(?:Of these \d+ tests, (\d+) failed|None of these \d+ tests failed)\.(?: (\d+) gave no result\.)?/.exec(text);
	if (ends && look.again) {
		Object.assign(look.again, { said: text, failed: Number(ends[1] ?? 0), none: Number(ends[2] ?? 0) } satisfies Partial<ITestsAgain>);
	}
}

function endLook(job: IJob): void {
	const last = job.looks.at(-1);
	if (last) {
		last.over = true;
	}
}

/** Work that was interrupted is over: it must not look as if it still ran or was still being tested. */
function endAttempt(a: IJobAttempt | undefined, at: string): void {
	if (a) {
		a.endedAt ??= at;
		a.checking = false;
	}
}

/** Nothing is tested and nobody is asked. (Also a job read from a log: whoever wrote it may have been ended in the middle of a test.) */
function nobodyAtWork(job: IJob): void {
	job.asking.length = 0;
	job.tasks.forEach(t => t.steps.forEach(s => { s.trying = undefined; }));
}

/** Stop, a crash, the next round: no attempt goes on (its task gets a new one), and no test or model call. */
function endAttempts(job: IJob, at: string): void {
	nobodyAtWork(job);
	job.tasks.forEach(t => t.steps.forEach(s => endAttempt(currentAttempt(s), at)));
}

/** Tells whether the user still asks for the same: the texts themselves are cut and masked in the log. */
export function askedKey(goal: string, rules: string | undefined): string {
	return [goal, rules].map(t => (hash(t?.trim() ?? '') >>> 0).toString(36)).join('-');
}

type EventOf<K extends JobEventKind> = Extract<JobEvent, { readonly e: K }>;

function applyToTask(t: IJobTask, ev: EventOf<'task_state' | 'split' | 'need' | 'blocker' | 'unblocked' | 'start_now' | 'plan' | 'artifact' | 'result'>, inFull: string | undefined): boolean {
	switch (ev.e) {
		case 'task_state':
			t.state = ev.state;
			t.stateWhy = ev.why;
			if (ev.state === 'analyzing' || ev.state === 'running') {
				t.startedAt ??= ev.at;
				t.startNow = undefined;
			}
			t.endedAt = isEnded(t) ? ev.at : undefined;
			return true;
		case 'split':
			t.join = ev.join ?? '';
			return true;
		case 'need': {
			const had = t.needs.find(n => n.on === ev.on && n.kind === ev.kind && n.what === ev.what);
			if (had) {
				Object.assign(had, { state: ev.state, why: ev.why, when: ev.when ?? had.when });
			} else {
				t.needs.push({ on: ev.on, kind: ev.kind, what: ev.what, when: ev.when, state: ev.state, why: ev.why });
			}
			return true;
		}
		case 'blocker':
			t.blocker = { kind: ev.kind, what: ev.what, question: ev.question, at: ev.at };
			return true;
		case 'unblocked':
			t.blocker = undefined;
			if (ev.why === SECOND_ROUND) {
				t.secondRound = true;
			}
			return true;
		case 'start_now':
			t.startNow = true;
			return true;
		case 'plan': {
			if (t.plans.some(p => p.v === ev.v)) {
				return false;
			}
			const before = t.plans[t.plans.length - 1];
			const keeps = (ev.keeps ?? []).filter(id => t.steps.some(s => s.id === id));
			if (before) {
				before.replaced = true;
				for (const s of planSteps(t, before)) {
					if (!keeps.includes(s.id)) {
						s.state = 'replaced';
						s.stateWhy = ev.why;
					}
				}
			}
			t.plans.push({ v: ev.v, at: ev.at, by: ev.by, why: ev.why, differs: ev.differs, basis: ev.basis, steps: keeps });
			return true;
		}
		case 'artifact': {
			// (a later step that gives it again: its newer text counts)
			const had = t.artifacts.findIndex(a => a.name === ev.name);
			t.artifacts.splice(had < 0 ? t.artifacts.length : had, 1, { name: ev.name, from: ev.from, text: ev.text, ...(inFull !== undefined ? { inFull } : {}) });
			return true;
		}
		case 'result':
			t.result = ev.text;
			t.resultInFull = inFull;
			t.files = ev.files;
			return true;
	}
}

function applyToCases(s: IJobStep, ev: EventOf<'case' | 'case_before' | 'case_out'>): boolean {
	const had = s.cases.find(c => c.id === ev.id);
	if (ev.e === 'case') {
		if (had) {
			return false;
		}
		const { e: _e, ...c } = ev;
		s.cases.push({ ...c });
		return true;
	}
	if (!had) {
		return false;
	}
	if (ev.e === 'case_before') {
		had.before = { got: ev.got, why: ev.why };
	} else {
		had.out = { why: ev.why, quote: ev.quote };
	}
	return true;
}

function applyToAttempt(a: IJobAttempt, ev: EventOf<'action' | 'report' | 'before' | 'not_back' | 'changed' | 'checking' | 'look_try' | 'got' | 'judge'>, inFull: JobNews['inFull'], { serves, unsaid, part }: Pick<IJobAction, 'serves' | 'unsaid' | 'part'>): boolean {
	switch (ev.e) {
		case 'action': {
			const had = a.actions.find(x => x.no === ev.no);
			if (had) {
				Object.assign(had, { state: ev.state, ms: ev.ms, changed: ev.changed, notRun: ev.notRun });
			} else {
				a.actions.push({ no: ev.no, tool: ev.tool, on: ev.target, why: ev.why, ...(ev.said ? { said: ev.said } : {}), state: ev.state, ms: ev.ms, changed: ev.changed, notRun: ev.notRun, ...(serves ? { serves } : {}), ...(unsaid ? { unsaid } : {}), ...(part !== undefined ? { part } : {}), at: ev.at });
			}
			return true;
		}
		case 'report':
			a.report = { by: ev.by, kind: ev.kind, text: ev.text, ...(typeof inFull === 'string' ? { inFull } : {}), selfTest: ev.selfTest ?? [], problems: ev.problems ?? [], at: ev.at };
			return true;
		case 'not_back':
			a.notBack = ev.paths;
			return true;
		case 'before':
			a.before = ev.ref;
			return true;
		case 'changed':
			a.files = ev.files;
			return true;
		case 'checking':
			a.checking = true;
			a.checkBegan = true;
			a.check.length = 0;
			return true;
		case 'look_try': {
			const had = a.tries?.find(x => x.no === ev.no);
			if (had) {
				Object.assign(had, { cases: ev.cases, ms: ev.ms, notRun: ev.notRun } satisfies Partial<IJobTry>);
			} else {
				(a.tries ??= []).push({ no: ev.no, command: ev.command, at: ev.at, cases: ev.cases, ms: ev.ms, notRun: ev.notRun });
			}
			return true;
		}
		case 'got': {
			const r: ICaseOutcome = { id: ev.id, got: ev.got, why: ev.why, evidence: ev.evidence, ms: ev.ms, ...(ev.worked ? { worked: true } : {}), ...(typeof inFull === 'object' ? { inFull } : {}) };
			const i = a.check.findIndex(x => x.id === ev.id);
			if (i >= 0) {
				a.check[i] = r;
			} else {
				a.check.push(r);
			}
			return true;
		}
		case 'judge':
			a.checking = false;
			a.endedAt = ev.at;
			a.judgment = { by: ev.by, progress: ev.progress, decision: ev.decision, why: ev.why, causes: ev.causes ?? [], evidence: ev.evidence ?? [], next: ev.next, keep: ev.keep, corrected: ev.corrected, at: ev.at };
			return true;
	}
}

// ----- the job while it runs -----

/** The job of a run with its events: the engine adds, the log writer and the screen listen. */
export class JobStore extends Disposable {
	private readonly _onDidAdd = this._register(new Emitter<JobEvent>());
	/** Fires for every event, after it was applied. */
	readonly onDidAdd: Event<JobEvent> = this._onDidAdd.event;
	private readonly _events: JobEvent[] = [];
	/** Counts the events: what is on the screen is up to date when it has seen this number. */
	get version(): number { return this._events.length; }
	get events(): readonly JobEvent[] { return this._events; }
	readonly job: IJob;

	/** `earlier`: the events of the rounds before (Continue). */
	constructor(id: string, request: string, earlier: readonly JobEvent[] = [], private readonly now: () => Date = () => new Date()) {
		super();
		const first = earlier.find(ev => ev.e === 'start');
		this.job = newJob(first?.e === 'start' ? first.id : id, first?.at ?? this.now().toISOString(), request);
		for (const ev of earlier) {
			this._events.push(ev);
			applyJobEvent(this.job, ev);
		}
		nobodyAtWork(this.job);
	}

	add({ inFull, ...input }: JobNews): JobEvent {
		const ev: JobEvent = Object.assign(input, { at: this.now().toISOString() });
		this._events.push(ev);
		applyJobEvent(this.job, ev, inFull);
		this._onDidAdd.fire(ev);
		return ev;
	}
}

/** The job of saved events. */
export function jobOfEvents(events: readonly JobEvent[]): IJob | undefined {
	const first = events.find(ev => ev.e === 'start');
	if (first?.e !== 'start') {
		return undefined;
	}
	const job = newJob(first.id, first.at, first.request);
	for (const ev of events) {
		applyJobEvent(job, ev);
	}
	nobodyAtWork(job);
	return job;
}
