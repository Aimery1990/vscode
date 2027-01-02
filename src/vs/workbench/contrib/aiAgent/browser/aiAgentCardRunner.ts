/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { raceCancellation } from '../../../../base/common/async.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { isMacintosh, isWindows } from '../../../../base/common/platform.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { IAgentCredentialService } from '../../agentsManager/common/agentsManager.js';
import { isOwnServerKey } from '../../agentsManager/common/ownServer.js';
import { isThinkingKnown, thinkingApiOf } from '../common/agentEffort.js';
import { strengthOf } from '../common/thinkingLevels.js';
import { AGENT_TOOLS, writesText } from '../common/agentToolRegistry.js';
import { cardToolGroups, slimAgentTool, TOOL_HELP_TOOL } from '../common/toolSlim.js';
import { ANYAGENT_AUTOTEST_BUILD_MODE_ENV, effectiveBuildMode, WORKFLOW_CODE_TOOL_ID } from '../../centeredChat/common/agentCentralBuildMode.js';
import { env as processEnv } from '../../../../base/common/process.js';
import { AGENT_WORK_GUIDE, isComponentTool, RUN_COMPONENT_TOOL } from '../common/componentTools.js';
import { IToolData, IToolInvocation, IToolResult } from '../../chat/common/tools/languageModelToolsService.js';
import { maskSecretsInTextForWeb } from '../../workspacesExplorer/common/aiSecretMask.js';
import { AgentLoopEvent, AgentStopReason, describeStopReason, IAgentAnswerReply, IAgentUsage, IAgentLoopTool, IAgentToolBudget, IAgentToolCall, IAgentToolExchange, IAgentToolOutcome, INoProgressHost, redactSecret, GOAL_NOT_REACHED_TOOL, IAgentLoopProgress, IAgentLoopResult, SUBMIT_FINAL_ANSWER_TOOL } from '../common/agentLoop.js';
import { toolArgsProblemSummary } from '../common/toolArgs.js';
import { AI_AGENT_TOOL_RESULT_LIMIT, aiAgentRunStartLine, AiAgentScope, cutText, traceTextLimit, IAiAgentLimitsSetByCard, IAiAgentRunRecord, IAiAgentTraceEntry, IResolvedAiAgentConfig, parseJsonAnswer, withOwnServerLimits } from '../common/aiAgentConfig.js';
import { answerIdWarning, changesFromToolResult, commandChangeItem, componentChangeItem, fileChangeItem, findUntouchedMissingIds, IAiAgentChange, mergeAiAgentChanges, setFileChange, ticketIdsInText } from '../common/aiAgentChanges.js';
import { changesWholeFile, CODING_TOOL_DEFS, codingGuidance, EDIT_FILE_TOOL, filesChangedBy, ICodingToolContext, isCodingTool, READ_FILE_TOOL, RUN_COMMAND_TOOL, unifiedDiff } from '../common/codingTools.js';
import { chatMessageText, COPY_GUIDE, CopyRead, copiedWords, ICopySeenText, isCopyError, prepareCopyArgs, TicketCopySource, withCopyNotes } from '../common/copyValue.js';
import { isProjectMapTool } from '../common/projectMapTools.js';
import { AGENT_FOLD_AT_CHARS, AGENT_LONG_RUN_STUBS, AGENT_WRAP_UP, CARD_CONCLUSION_SYSTEM_PROMPT, cardConclusionRequest, tokensTowardLimit } from '../common/agentLongRun.js';
import { IAiAgentRunInProgress } from '../common/aiAgentRunInProgress.js';
import { addTotals, buildAiAgentProgress, buildContinueMessage, IAiAgentProgress, IAiAgentRoundTotals, IJobRef, partialAnswerWithSummary, stoppedRunError, tokenLimitDetail, whatWasDone } from '../common/aiAgentProgress.js';
import { ICodingToolRun, requestForAsk, writtenBy } from './codingToolsService.js';
import { limitsOfToolCalls, runNoting } from '../common/aiRunLimit.js';
import { fillRequestWords } from './requestWordsRunner.js';
import { maskToolText, RunLogProtection } from './runLogProtection.js';
import { AiAgentRunRecorder, IRunLogRaw } from '../common/aiAgentRunRecorder.js';
import { mapRecordTexts, PROTECTED_NOT_RECORDED } from '../common/protectedRecord.js';
import { TEXT_NOT_KNOWN } from '../common/repoEvidence.js';
import { RestorePointRun } from './restorePointRun.js';
import { isRestoreLookup, RESTORE_POINTS_TOOL, RESTORE_POINTS_TOOL_DEF } from '../common/restorePoints.js';
import { runAskingToolApproval } from '../common/toolApproval.js';
import { withUserWords } from '../common/userSaid.js';
import { aiAgentStartProblem, checkAiAgentToolCall, GuardGrant, guardGrantsNeeded, IAiAgentGuardContext, otherWorkspaceNamed, withGuardGrant, withOwnWorkspace, withRealWorkspace } from '../common/aiAgentGuard.js';
import { checkJsonSchema, parseJsonSchemaText } from '../common/jsonSchemaCheck.js';
import { AI_AGENT_PERMISSIONS, allowedToolIds, permissionById, isTemplateChangeTool, notAllowedToolText, permissionsChangeThings, permissionsOfTool } from '../common/aiAgentToolGroups.js';
import { ASK_PERMISSION_GUIDANCE, decidedAloneLine, decidedAloneSummary, withCountdown, attachmentPathsOf, toolApprovalRequest, buildOnceRequest, buildPermissionRequest, buildScopeRequest, buildShellConfirmRequest, buildSkillRequest, skillChoicesOf, foldersToOffer, IShellConfirmAsk, IAskingRun, IPermissionAnswer, IPermissionRequest, isAllowAnswer, outsideReadLine, outsideReadsSummary, permissionAnswerWords, permissionNoteText, refusedRun, runAskingPermission } from '../common/permissionRequest.js';
import { AccessRefusalTracker, accessRefusalError, CARD_PERMISSIONS_WHERE, CARD_REFUSAL_ADVICE, IAccessRefusal, parseAccessRefusal, refusalResultFor } from '../common/aiAgentAccessRefusal.js';
import { runAgentLoop } from './agentLoopEngine.js';
import { notFinishedText } from '../common/approachChange.js';
import { answeredByConclusion, notDoneItems, unfixedChangesText } from '../common/intentPlan.js';
import { aiAgentLiveRuns, IAiAgentLiveRun } from './aiAgentLiveRuns.js';
import type { IMcpToolsService } from './mcpToolsService.js';
import type { IWebPagesService } from './webPagesService.js';
import { isWebTool, WEB_GROUP, WEB_USE_PERMISSION, webPromptBlock, webToolDefs } from '../common/webPages.js';
import type { ISkillAllowance } from '../../../../platform/skills/common/skills.js';
import type { ISkillSet } from '../../skills/common/skillsService.js';
import { READ_SKILL_TOOL, READ_SKILL_TOOL_DEF } from '../../skills/common/skillText.js';
import type { IOtherProblemsHost } from './otherProblemTickets.js';
import { IOtherProblemsRecord, issueLines, issuesIn, withoutTicket } from '../common/otherProblems.js';
import { isMcpToolName, MCP_USE_PERMISSION } from '../common/mcpTools.js';
import { resolveAgentModel } from './aiAgentModel.js';
import { accuracyCheckMessage, accuracyStepText, accuracySummary, accuracyUnverifiedNotice, ANSWER_ACCURACY_ROUNDS, ANSWER_CHECK, ChangeEvidence, checkAnswerAccuracy, ESTIMATE_RULE, EVIDENCE_RULE, modelIdentityLine } from '../common/answerAccuracy.js';
// CI-193: model routing (the Fast model for look-ups and notes) and the anyagent_explore helper
import { agentRoutingFor, defaultModelIdOf } from './agentModelRouting.js';
import { tierModelsOf } from '../common/modelRouting.js';
import { runExplore } from './exploreRunner.js';
import { classifyCommand } from '../common/commandKind.js';
import { contextSizeOf } from '../common/contextLimits.js';
import { FileProgress, IFileBeforeAfter, recordChanges, WATCHED_FILES_MAX } from '../common/fileProgress.js';
import { serverContextTokens } from './modelContext.js';
import { canExplore, EXPLORE_GUIDANCE, EXPLORE_MAX_PARALLEL, EXPLORE_TOOL, EXPLORE_TOOL_DEF, ExploreRepeatGuard, exploreToolSubset, IExploreStep } from '../common/exploreTool.js';
import { CARD_REACH, reachStatusText, reachStepText } from '../common/modelReach.js';
import { ILlmTransport } from './llmProviders/llmHttp.js';
import { COMPLETION_CHECK, COMPLETION_RECHECKS, completionContinueMessage, completionMissingNotice, completionSkippedNotice, completionStepText, confirmFalseClaim, FALSE_CLAIM_CORRECTIONS, FALSE_CLAIM_IGNORED, falseClaimSentence, runActivityList, unsureClaimMessage, unsureClaimSentence } from '../common/completionCheck.js';
import { NoProgressTracker, RepeatedFileReads } from '../common/repeatFileReads.js';
import { answerNotIn, decidedAnswerLanguageOf, languageRuleFor, rewriteRequest, rewriteSystemPrompt } from '../common/answerLanguage.js';
import { aiAgentOpenWork, toolsUsedOfTrace } from '../common/aiAgentOutput.js';
import { runCompletionCheck } from './completionCheckRunner.js';
import { commitName, effectText, IChangeCalls, RunEvidence } from '../common/runEvidence.js';
import { IReferenceAnswer, IReferenceQuery } from '../../../../platform/projectMap/common/projectReferences.js';
import { codeWordsOf, extractReferences, IRefSource, SeenInToolResults, isCheckedDocument, judgeReferences, mergeReferenceAnswers, REFERENCE_CHECK, REFERENCE_CHECK_BY, REFERENCE_RECHECKS, referenceCheckMessage, referenceQuery, referenceStepArgs, referenceStepSummary, referenceStepText, referenceUnverifiedNotice } from '../common/referenceCheck.js';
import { DeliveryCheck } from './deliveryCheckRunner.js';
import { deliveryText, IDeliveryVerdict, runShortfall, savedShortfall } from '../common/deliveryState.js';
import { notAllowedForWeb, registerLeftOut, registerNotAllowed } from '../common/leftOutCalls.js';
import type { OwnApiCheck } from '../common/ownApiCard.js';
import type { OwnPushCheck } from '../common/ownPushCheck.js';
import { webAnsweredRequests } from '../../centeredChat/common/webAnsweredRequests.js';
import { WORKFLOW_BUILD_GUIDANCE } from '../../workflowsManager/common/workflowAiCanvas.js';
import { runIdsOfToolResult } from '../../workflowsManager/common/runWaits.js';
import { AI_BUTTON_PRESS_RULE, AI_CALLER_PARAM } from '../../workflowsManager/common/humanDecision.js';
import { withAiAgentTemplatePermission } from '../../workflowsManager/common/workflowTemplateInputs.js';
import { nextStep, outcomeText, runOutcome } from '../common/orchestration/failureText.js';
import { IJob, JobEvent, openQuestions } from '../common/orchestration/jobModel.js';
import { timelineOfJob, withProtected } from '../common/orchestration/jobTimeline.js';
import { NOTE_TOOL } from '../common/orchestration/aims.js';
import { finishedWithout } from '../common/orchestration/finishedWithout.js';
import { REPORT_BLOCKED_TOOL, SPLIT_TASK_TOOL, SUBMIT_PLAN_TOOL, SUBMIT_STEP_TOOL } from '../common/orchestration/workerText.js';
import { AskQueue } from './orchestration/askQueue.js';
import { earlierJob, jobRefOf, runCardJob } from './orchestration/cardJob.js';
import { IJobPlace } from './orchestration/jobHost.js';
import { jobRecordOf } from './orchestration/savedJob.js';
import { IOwnFiles, mayWriteFiles, notRunOfRefused, SharedFiles } from './orchestration/sharedFiles.js';

/*
 * CI-140: one run of an AI Agent card (ticket run, the card's Run, a workflow node). Builds the card's own system
 * prompt, gives the model only the tools of the ticked groups, checks every call again (aiAgentGuard.ts), masks
 * secrets in tool results, records the steps and returns the run record that is stored on the ticket.
 * AI-07: the agent engine works on the goal (orchestration/cardJob.ts): it plans tasks, has them done, tested and judged.
 * Its workers are conversations of one run: openCardRun has what they share, its makeWorker what belongs to one of them.
 */

/** AI-07: 'old' runs a card without the agent engine, to compare the two (test builds only). */
const ANYAGENT_AUTOTEST_AGENT_ENGINE_ENV = 'ANYAGENT_AUTOTEST_AGENT_ENGINE';

/** The tools service calls the runner needs. */
export interface IAiAgentToolHost {
	getTool(id: string): IToolData | undefined;
	invokeTool(invocation: IToolInvocation, countTokens: (text: string, token: CancellationToken) => Promise<number>, token: CancellationToken): Promise<IToolResult>;
}

export interface IAiAgentCardDeps {
	readonly credentials: IAgentCredentialService;
	readonly tools: IAiAgentToolHost;
	readonly transport: ILlmTransport;
	/** The folder (file system path) of a ticket named by ID or Ticket Path, or undefined. */
	resolveTicketFolder(ref: string): Promise<string | undefined>;
	/** CI-143: whether a template (module ID) exists for the card's workspace (undefined: cannot tell). */
	templateExists?(moduleId: string): Promise<boolean | undefined>;
	/**
	 * CI-141: whether a ticket ID exists in any managed workspace (undefined: cannot tell, e.g. no workspace has that
	 * code). Used to warn about an answer that names tickets that do not exist.
	 */
	ticketExists?(id: string): Promise<boolean | undefined>;
	/** CI-281: the real path (links resolved) of something that exists. */
	realpath?(path: string): Promise<string | undefined>;
	/** CI-281: another workspace in words for the user ("the workspace Shop (/w/shop)"), by its code or a folder in it. */
	workspaceWords?(ref: string): Promise<string | undefined>;
	/** CI-282: the folder of a workspace, by its code. */
	workspaceFolderOf?(code: string): Promise<string | undefined>;
	/** CI-282: whether a place (real path) is a protected location the user has not opened. */
	protectedPlace?(path: string, access: 'read' | 'change'): Promise<boolean>;
	/**
	 * CI-141: runs anyagent_run_ticket / anyagent_execute_workflow with this agent on the call chain (so the runs it
	 * starts know who started them: recursion and nesting guard). Undefined for other tools (they go to `tools`).
	 */
	invokeWithCallChain?(toolId: string, parameters: Record<string, unknown>, token: CancellationToken, askShellConfirm?: (shell: IShellConfirmAsk) => Promise<IPermissionAnswer>): Promise<IToolResult> | undefined;
	/**
	 * CI-188: runs the file and command tools with this card's allowed folders (codingToolsService.ts). Undefined: they
	 * cannot run here (a call says so).
	 */
	/**
	 * CI-196: check the final answer by meaning (one short model call against the goal and what the run did); not done:
	 * the agent goes on. The app always sets it; unit tests that script every model reply leave it out.
	 */
	readonly checkCompletion?: boolean;
	/** AI-07: the way before the agent engine: one conversation that plans, works and answers. For the unit tests that script every reply of it. */
	readonly oneLoop?: boolean;
	/** CI-196: the estimated input price of a model (the saved price table), so helper models stay cheaper than the picked one. */
	readonly priceOf?: (model: string) => number | undefined;
	readonly coding?: {
		/** The card's context now (CI-202: Always allow changes it during the run). */
		readonly context: ICodingToolContext;
		/** CI-202: `ctx`: the context of this one call (Allow once); default `context`. */
		run(toolId: string, args: Record<string, unknown>, token: CancellationToken, ctx?: ICodingToolContext): Promise<ICodingToolRun>;
		/** CI-257: the run is over: closes what its commands left running; what was closed, in one sentence. */
		endCommands?(): Promise<string | undefined>;
		/** AI-07: whether commands run without a question (the card's permission, or what the user always allows in the project). */
		mayRunCommands?(): boolean;
		/** CI-192: the PROJECT OVERVIEW of the card's folders for the system prompt. */
		overview?(): Promise<string>;
		/** CI-202: the folder to offer for a refused path (its git project root, else the folder itself). */
		suggestFolder?(folder: string): Promise<string>;
		/** CI-201: looks up the paths and names of the final answer (and the documents the run wrote) in the folders' project map; no model call. */
		checkReferences?(query: IReferenceQuery): Promise<IReferenceAnswer[] | undefined>;
		/** CI-204: the refusal of a call's attachment paths outside `ctx`'s folders (or a secret file); undefined: all fine. */
		checkAttachments?(toolId: string, args: Record<string, unknown>, ctx: ICodingToolContext): Promise<ICodingToolRun | undefined>;
		/** CI-276: how the limit of the run (`context.limit`) asks for what a program was stopped at; `stopped` ends the wait. */
		setLimitAsker?(ask: (request: IPermissionRequest, stopped?: () => boolean) => Promise<IPermissionAnswer>): void;
		/** CI-284: judges a git push nobody answers (ownPushCheck.ts); one for the run. */
		readonly ownPush?: OwnPushCheck;
		/** CI-284: judges a web request nobody answers. */
		readonly ownApi?: OwnApiCheck;
		/** CI-259: the restore points of this run (`id`: of the run Continue goes on with). */
		restorePoints?(key: string, id: string | undefined): Promise<RestorePointRun>;
		/** CI-216: stores a grant Agent Central and the cards share (a project's changes, git push); true when it was one. */
		applySharedAnswer?(request: IPermissionRequest, answer: IPermissionAnswer): Promise<boolean>;
		/** CI-216: an Allow of a protected location (false: the identity check was not passed, nothing allowed). */
		confirmAnswer?(request: IPermissionRequest, answer: IPermissionAnswer, who: string): Promise<boolean>;
	};
	/**
	 * CI-202 (ANYAG-0873): a call refused for a missing permission or folder asks the user (the card shows the request,
	 * status "Waiting for your permission") and waits; the run's time limit still counts. Undefined: refused as before.
	 */
	readonly askPermission?: (request: IPermissionRequest, token: CancellationToken) => Promise<IPermissionAnswer>;
	/** CI-208: reads the ticket sources of {"copy": ...} values (a field, a card's setting, an attachment) after the checks. */
	readonly copySources?: { read(source: TicketCopySource): Promise<CopyRead> };
	/** CI-202: "Always allow": tick the permission / add the folder on the card (saved with the run). */
	readonly persistGrant?: (request: IPermissionRequest) => Promise<void> | void;
	/** CI-210: "Always allow" of a skill after its request ended. */
	readonly allowSkills?: (changes: readonly ISkillAllowance[]) => Promise<void>;
	/** CI-310: the tools of the user's MCP servers. Undefined: none here. */
	readonly mcp?: Pick<IMcpToolsService, 'prepare' | 'run' | 'allowAlways'>;
	/** CI-322: work on web pages. Undefined: not here. */
	readonly web?: IWebPagesService;
	/** CI-313: makes tickets for the problems that are not the task. Undefined: the card does not want them. */
	readonly otherProblems?: IOtherProblemsHost;
}

/** CI-191: the notice of a run that answered early because it was close to a limit (its progress is saved). */
/** CI-211: the notice of a run that was told to finish near a limit and then said the goal is not reached. */
export const WRAPPED_UP_NOT_REACHED_NOTICE = 'The run was close to a limit, so the AI stopped early and said the goal is not reached yet. Its progress was saved: press Continue to go on from where it stopped, with a new budget.';
export const WRAPPED_UP_NOTICE = 'The AI answered early because the run was close to a limit, so the answer may not cover everything. Its progress was saved: press Continue to go on with a new budget.';

/** CI-191: the notice of a failed run whose progress was saved (Continue goes on from it). */
/** UI-187: the tokens per model with the run's own extra calls (conclusion, rewrite) added to `model`. */
function withExtraUsage(byModel: Readonly<Record<string, IAgentUsage>>, model: string, extra: readonly IAgentUsage[]): Record<string, IAgentUsage> {
	const out: Record<string, IAgentUsage> = { ...byModel };
	for (const u of extra) {
		const had = out[model] ?? { input: 0, output: 0 };
		const cached = (had.cached ?? 0) + (u.cached ?? 0);
		out[model] = { input: had.input + u.input, output: had.output + u.output, ...(cached ? { cached } : {}), ...(had.estimated || u.estimated ? { estimated: true } : {}) };
	}
	return out;
}

/** CI-252: the tokens per model of two checks of one answer. */
function addUsage(a: Readonly<Record<string, IAgentUsage>>, b: Readonly<Record<string, IAgentUsage>> | undefined): Record<string, IAgentUsage> {
	return Object.entries(b ?? {}).reduce((all, [model, u]) => withExtraUsage(all, model, [u]), { ...a });
}

/** UI-187: a run whose last calls only repeated what it already had was stopped (its tools were turned off). */
export const STALLED_NOTICE = 'Stopped: its last calls brought nothing new. Its progress was saved: press Continue to go on from where it stopped, or Run to start over.';

/** CI-284: nobody answered a request, so it was not allowed. */
export const NOT_ALLOWED_NOTICE = 'Some requests were not allowed because nobody answered. The progress was saved: allow what the AI may do, then press Continue.';

/** CI-300: ... and the work was finished another way: there is nothing to go on with. */
export const FINISHED_WITHOUT_NOTICE = 'Some requests were not allowed because nobody answered. The AI finished the work without them.';

/** CI-247: the notice of a run that ended by itself while an item of its plan is not finished. */
export const ITEMS_LEFT_NOTICE = 'Not every item of the plan is finished. The progress was saved: press Continue to go on with what is left, or Run to start over.';

export const PROGRESS_SAVED_NOTICE = 'The progress of this run was saved: press Continue to go on from where it stopped, or Run to start over.';

/**
 * CI-167: the tool every AI Agent ends a run with when it could not reach its goal (a tool it needs is missing or
 * refused, the data is not there ...). The card then FAILS with the reason; the agent's own answer is kept.
 */
export { GOAL_NOT_REACHED_TOOL, SUBMIT_FINAL_ANSWER_TOOL };

/** CI-167: the plain sentence of a run whose agent said it could not reach the goal. */
export function goalNotReachedSentence(reason: string): string {
	const r = reason.trim().replace(/\s+/g, ' ');
	return `The AI Agent could not reach its goal${r ? `: ${r.length > 300 ? `${r.slice(0, 297)}...` : r}` : '.'}${/[.!?]$/.test(r) ? '' : r ? '.' : ''}`;
}

const ENGINE_TOOLS: ReadonlySet<string> = new Set([SUBMIT_PLAN_TOOL, SUBMIT_STEP_TOOL, SPLIT_TASK_TOOL, REPORT_BLOCKED_TOOL, NOTE_TOOL, GOAL_NOT_REACHED_TOOL]);

/** AI-07: the error of a job that ended by itself with something not done: what the user can do, then `original` (what is not done, and why). */
export function jobNotDoneError(job: IJob, original: string, saved: boolean, notAllowed: readonly string[] = []): string {
	const asked = openQuestions(job, true).map(q => q.question);
	const failed = asked.length ? undefined : runOutcome(job);
	if (failed) {
		return `${outcomeText(failed)}\n\n${nextStep(failed, saved, notAllowed)}\n\nOriginal error: ${original}`;
	}
	const what = !saved ? ' Its answer and what was done are below.'
		: asked.length ? ' Write your answer under the question and press "Answer and continue": the work goes on from its saved progress.'
			: ' Its answer and what was done are below, and its progress was saved: press Continue to go on from there with a new budget, or Run to start over.';
	return `${asked.length ? `The AI Agent needs your answer before it can go on: ${asked.join(' ')}` : 'The AI Agent could not finish everything.'}${what}\n\nOriginal error: ${original}`;
}

/** CI-167: a failed-goal error: the plain sentence first, then the agent's own answer as the original text. */
export function goalFailureError(sentence: string, answer: string): string {
	const raw = answer.trim();
	return raw ? `${sentence}\n\nOriginal error: ${raw}` : sentence;
}

export interface IAiAgentCardRunInput {
	readonly config: IResolvedAiAgentConfig;
	readonly cardLabel: string;
	/** UI-218: a card of a workflow node: the folder of its workflow. */
	readonly workflow?: string;
	/** aiAgentLiveRuns key of this card. */
	readonly cardKey: string;
	/** Ticket run: the ticket; a workflow node has none. */
	readonly ticket?: { readonly id: string; readonly title?: string; readonly path?: string; readonly folder: string };
	readonly workspace?: { readonly folder?: string; readonly code?: string };
	/** Goal and rules with {variables} filled in. */
	readonly goal: string;
	readonly instructions: string;
	/** CI-283: what the user wrote as Goal and Rules, without the values of the {variables} (tickets, files and answers are not his words). */
	readonly userWords?: readonly string[];
	/**
	 * The values of the cards the agent is shown (secrets already masked). CI-209: the card run passes none (card values
	 * come in through {card title} in the goal); kept for other hosts.
	 */
	readonly contextCards: readonly { readonly label: string; readonly value: string }[];
	/** CI-197: "Read memory" is ticked: the memory list of the user and the workspace (the Agent Central block); undefined when not. */
	readonly memoryBlock?: string;
	/** CI-199: the instruction.md of the workspace and of the ticket (common/instructionFiles.ts); undefined / '' when none. */
	readonly instructionFiles?: string;
	/** CI-210: the skills picked on the card. */
	readonly skills?: ISkillSet;
	readonly chainTicketIds: readonly string[];
	/** Keys of the AI Agent cards running this one (outermost first). */
	readonly agentFramesOnChain: readonly string[];
	readonly token: CancellationToken;
	/** CI-191: "Continue": the saved progress of the stopped run to go on from (a fresh budget for this round). */
	readonly resume?: IAiAgentProgress;
	/**
	 * CI-212: the limits the card (or its template) holds as numbers (aiAgentLimitsSetByCard). With a key that runs on the
	 * user's own server, a limit not set here is No limit. Undefined: the config's numbers are kept.
	 */
	readonly limitsSetByCard?: IAiAgentLimitsSetByCard;
	/** A short progress line for the ticket run (step messages). */
	onProgress?(message: string): void;
	/** CI-248: a step ended: `make` gives what is saved of the running run (AiAgentProgressSaver calls it when it writes). */
	onStepDone?(make: () => Promise<IAiAgentRunInProgress>): void;
	/** CI-254: the log of this run (aiAgentRunLogWriter.ts): takes a line at once, never throws. `apiKey`: masked in it. */
	readonly runLog?: { add(raw: IRunLogRaw): void; setSecret(apiKey: string | undefined): void; /** Its name (known after its first line). */ name?(): string | undefined; /** Writes its lines now, so it has a name. Never throws. */ flush?(): Promise<void> };
	/** AI-07: the events of a job in the log of an earlier run (Continue goes on with it). */
	jobOf?(ref: IJobRef): Promise<readonly JobEvent[] | undefined>;
	onLogProblem?(err: unknown): void;
	/** CI-264: keeps what came from protected locations out of the steps, the answer and the progress that are saved. */
	readonly protection?: RunLogProtection;
}

const SCOPE_WORDS: Readonly<Record<AiAgentScope, string>> = {
	ticket: 'this ticket only',
	children: 'this ticket and its child tickets',
	workspace: 'any ticket of this workspace'
};

/** CI-208: the read whose checks a copy from a ticket passes. */
const GET_TICKET_DATA_TOOL = 'anyagent_get_ticket_data';

/** CI-177: the card's agent takes the shortest way (one tool call / script instead of many reasoning turns). */
export const AI_AGENT_SHORTEST_WAY = 'Take the shortest way: prefer one tool call or script over many reasoning turns, and stop as soon as the goal is met.';

/** The card's system prompt (not the Agent Central one). */
export function buildAiAgentSystemPrompt(input: Pick<IAiAgentCardRunInput, 'config' | 'cardLabel' | 'ticket' | 'workspace' | 'instructions' | 'memoryBlock' | 'instructionFiles'>, toolIds: readonly string[], codingFolders?: readonly string[], projectOverview?: string, identity?: string, readFolders?: readonly string[], limit?: { readonly readOnlyFolders?: readonly string[]; readonly programsLimited?: boolean }): string {
	const c = input.config;
	const lines: string[] = [];
	lines.push('You are an AI Agent card in AnyAgent. You work on your own, step by step: call tools to look things up or make changes, read their results, then decide the next step. When the goal is reached, reply WITHOUT calling a tool: that reply is your final answer and becomes the card\'s result.');
	if (identity) {
		// CI-215 (ANYAG-0926): which model and key run this card (modelIdentityLine)
		lines.push(identity);
	}
	// CI-177: fewer model turns = fewer tokens, less cost and risk
	lines.push(AI_AGENT_SHORTEST_WAY);
	const wsCode = input.workspace?.code?.replace(/-0000$/i, '');
	const wsWords = wsCode ? `workspace ${wsCode} (workspace_id ${wsCode}${input.workspace?.folder ? `, folder ${input.workspace.folder}` : ''})` : (input.workspace?.folder ? `the workspace in ${input.workspace.folder}` : '');
	if (input.ticket) {
		lines.push(`Your ticket: ${input.ticket.id}${input.ticket.title ? ` "${input.ticket.title}"` : ''}${input.ticket.path ? ` (Ticket Path ${input.ticket.path})` : ''}${wsWords ? `, ${wsWords}` : ''}. Your card is "${input.cardLabel}".`);
	} else {
		lines.push(`You run in a workflow node (no ticket)${wsWords ? ` of ${wsWords}` : ''}. Your card is "${input.cardLabel}".`);
	}
	if (wsWords && !c.agentTools.includes('workspaces.read')) {
		// CI-167: it stays in its own workspace (aiAgentGuard.ts otherWorkspaceProblem)
		lines.push('You work only in this workspace: leave workspace_id out (this workspace is used); other workspaces are refused. Do not look for your ticket or templates elsewhere.');
	}
	// CI-191: each limit may be "No limit"
	const limits = [c.agentMaxSteps ? `at most ${c.agentMaxSteps} steps (one step = one reply of yours)` : '', c.agentTimeLimitSec ? `${c.agentTimeLimitSec} seconds` : '', c.agentMaxTokens ? `${c.agentMaxTokens} tokens in total` : ''].filter(Boolean);
	lines.push(limits.length ? `Limits: ${limits.join(', ')}. Finish well before them.` : 'Limits: none are set, so work until the goal is done; still take the shortest way.');
	// CI-218: the names only (each tool's own short description says what it does; anyagent_tool_help gives its full
	// guide, and the tools of groups not sent at first are sent once asked for or called)
	lines.push(toolIds.length > 0 ? `Tools you may use (no others): ${toolIds.join(', ')}. Some are sent only when you ask: anyagent_tool_help names them and gives full guides.` : 'You have no tools: answer from the goal and the card values you were given.');
	const ticked = c.agentTools;
	if (permissionsChangeThings(ticked)) {
		const scoped = AI_AGENT_PERMISSIONS.some(p => p.scoped && ticked.includes(p.id));
		if (scoped) {
			lines.push(`Tickets you may change, delete or run: ${SCOPE_WORDS[c.agentScope]}. A change anywhere else is refused.`);
		}
		if (ticked.includes('tickets.run')) {
			lines.push('You may continue or stop only the workflow runs you started yourself in this run. A run of a ticket that contains another AI Agent may start it, but AI Agents never run inside each other more than 2 deep.');
		}
		const tpl = (['templates.create', 'templates.change', 'templates.delete'] as const).filter(p => ticked.includes(p)).map(p => p.split('.')[1]);
		if (tpl.length > 0) {
			lines.push(`Templates: you may ${tpl.join(', ')} templates of your own workspace only (the change scope does not apply to templates).${ticked.includes('templates.create') && !ticked.includes('templates.change') ? ' You may not change a template that already exists.' : ''}${ticked.includes('templates.change') && !ticked.includes('templates.create') ? ' You may not create a new template.' : ''}`);
		}
	} else {
		lines.push('You may only read: you cannot change anything.');
	}
	if (toolIds.length > 0) {
		// CI-189: the same short guide Agent Central gets (run directly, a Freestyle ticket, or a template / workflow)
		lines.push(AGENT_WORK_GUIDE);
	}
	if (toolIds.some(writesText)) {
		// CI-208: long texts that exist somewhere are copied, never retyped
		lines.push(COPY_GUIDE);
	}
	if (toolIds.some(isCodingTool)) {
		// CI-188: how to write code with the file and command tools, and in which folders
		lines.push(codingGuidance({ allowedFolders: codingFolders ?? [], permissions: c.agentTools, readFolders, ...limit }));
		// CI-202: what is not ticked is asked for when the call is made (never worked around)
		lines.push(ASK_PERMISSION_GUIDANCE);
		if (projectOverview) {
			// CI-192: what the folders hold, given up front (the same bytes run to run while the files are the same)
			lines.push(projectOverview);
		}
	}
	if (toolIds.includes(EXPLORE_TOOL)) {
		// CI-193: look-ups go to the helper on the Fast model
		lines.push(EXPLORE_GUIDANCE);
	}
	if (toolIds.includes('anyagent_resume_workflow_step')) {
		// CI-145: pressing Action Buttons is the user's choice per card
		lines.push(AI_BUTTON_PRESS_RULE);
	}
	if (toolIds.includes('anyagent_edit_workflow')) {
		// CI-144: building a workflow from a description
		lines.push(WORKFLOW_BUILD_GUIDANCE);
	}
	lines.push(`You cannot run this ticket, change your own card ("${input.cardLabel}") or read credential values.`);
	lines.push('Do the real work with your tools. If the goal asks you to create, change, delete or run something, call the tool that does it; never describe the work in your answer instead of doing it. Never say you created, changed, deleted or ran something unless a tool call for it succeeded in this run (a call that returned an error or "Not run" did nothing). Name tickets, templates and workflows by the real IDs the tool results gave you; never invent an ID. The card itself lists what your tool calls changed, so your answer is a short summary of the result for the people and the later cards that read it.');
	// CI-215: claims need evidence of this run; estimates show their arithmetic
	lines.push(`${EVIDENCE_RULE} ${ESTIMATE_RULE}`);
	lines.push(`If you cannot reach the goal (a tool you need is not in your list or was refused, something the goal needs does not exist ...), do not answer as if you were done: call ${GOAL_NOT_REACHED_TOOL} once with the reason in one plain sentence. The card then shows that it failed, so the workflow can take its failure path. When the goal asks you yourself to create, change, delete or run something, it is not reached until such a tool call succeeded; a feature the goal only describes, or a later phase you must wait with, is not your task now.`);
	if (c.agentAnswerFormat === 'json') {
		lines.push(`Final answer format: JSON. When you are done, call the tool ${SUBMIT_FINAL_ANSWER_TOOL} once with {"answer": <your JSON answer>}${c.agentAnswerSchema.trim() ? `; the answer must match this JSON Schema:\n${c.agentAnswerSchema.trim()}\n` : '. '}If the answer is not accepted, the result says why: fix it and call ${SUBMIT_FINAL_ANSWER_TOOL} again.`);
	} else {
		lines.push('Final answer format: plain text (Markdown allowed). Keep it to what the goal asks for.');
	}
	if (input.instructionFiles) {
		// CI-199: the workspace's and the ticket's .agents/instruction.md (written by AnyAgent for the AI)
		lines.push(input.instructionFiles);
	}
	if (input.memoryBlock) {
		// CI-197: only with "Read memory" ticked (the read tools come with it; writing needs "Change memory")
		lines.push(input.memoryBlock);
	}
	if (input.instructions.trim()) {
		lines.push(`=== RULES FROM THE USER ===\n${input.instructions.trim()}`);
	}
	return lines.join('\n\n');
}

/** CI-196: the message that sends a JSON card's text ending back: submit the answer with the tool, matching the schema. */
export function jsonResubmitMessage(problem: string, schemaText: string): string {
	const schema = schemaText.trim();
	const shown = schema.length > 2000 ? `${schema.slice(0, 2000)} ... [cut]` : schema;
	return `Your answer was not accepted: ${problem}. Give the final answer by calling ${SUBMIT_FINAL_ANSWER_TOOL} with {"answer": <your JSON answer>}${shown ? ` matching this JSON Schema:\n${shown}` : ''}. Do not answer with plain text.`;
}

/** The first user message: the goal plus the card values the agent is shown. */
export function buildAiAgentUserMessage(goal: string, contextCards: readonly { label: string; value: string }[]): string {
	const parts = [`Goal:\n${goal.trim()}`];
	if (contextCards.length > 0) {
		parts.push(`Card values of this ticket you were given:\n${contextCards.map(c => `### ${c.label}\n${c.value}`).join('\n\n')}`);
	}
	return parts.join('\n\n');
}

function toolResultText(result: IToolResult): { text: string; isError: boolean } {
	const toolMsg = typeof result.toolResultMessage === 'string' ? result.toolResultMessage : result.toolResultMessage?.value;
	const error = result.toolResultError ? (typeof result.toolResultError === 'string' ? result.toolResultError : 'The tool failed.') : undefined;
	const text = result.content?.map(c => c.kind === 'text' ? c.value : '').join('\n') || toolMsg || (error ? `Error: ${error}` : 'Success');
	return { text, isError: !!error };
}

function emptyRecord(stopReason: AgentStopReason, error: string, startedAt: number, model?: string, provider?: string): IAiAgentRunRecord {
	return { output: '', trace: [], usage: { input: 0, output: 0, total: 0 }, stopReason, notices: [], lastExecuted: new Date().toISOString(), startedAt: new Date(startedAt).toISOString(), steps: 0, toolCalls: 0, durationMs: Date.now() - startedAt, model, provider, error };
}

/**
 * CI-203 (ANYAG-0879): the permission request of one grant a refused card call needs (see guardGrantsNeeded): a
 * permission and the change scope have Always allow (ticked on the card); another workspace and a workflow run the agent
 * did not start are for this one call only.
 */
export function guardGrantRequest(grant: GuardGrant, o: { readonly id: string; readonly key: string; readonly who: string; readonly tool: string; readonly args: Record<string, unknown>; readonly error: string; readonly workspace?: string; readonly otherWorkspace?: string }): IPermissionRequest {
	switch (grant.kind) {
		case 'scope':
			return buildScopeRequest({ id: o.id, key: o.key, who: o.who, tool: o.tool, args: o.args, error: o.error, ...(o.otherWorkspace ? { workspace: o.otherWorkspace } : {}) });
		case 'otherWorkspace': {
			const own = o.workspace ? ` (${o.workspace.replace(/-0000$/i, '')})` : '';
			return buildOnceRequest({ id: o.id, key: o.key, asker: 'card', who: o.who, tool: o.tool, args: o.args, ...(o.otherWorkspace ? { workspace: o.otherWorkspace } : {}), why: `This is in another workspace, not the one this card works in${own}, so it needs your OK for this one call. (${o.error})`, needs: 'your OK to work in another workspace (this call only)' });
		}
		case 'otherRun':
			return buildOnceRequest({ id: o.id, key: o.key, asker: 'card', who: o.who, tool: o.tool, args: o.args, action: `${o.tool === 'anyagent_stop_workflow' ? 'Stop' : 'Continue'} the workflow run ${typeof o.args.run_id === 'string' ? o.args.run_id : ''}`.trim(), why: `This run was not started by this agent, so it needs your OK for this one call. (${o.error})`, needs: 'your OK to act on a workflow run it did not start (this call only)' });
		default:
			return buildPermissionRequest({ id: o.id, key: o.key, asker: 'card', who: o.who, tool: o.tool, args: o.args, ...(o.otherWorkspace ? { workspace: o.otherWorkspace } : {}), refusal: { kind: 'permission', missing: grant.permission, label: permissionById(grant.permission)?.label, whereToAdd: CARD_PERMISSIONS_WHERE, error: o.error } });
	}
}

/** How a conversation ended, for the record of the run. */
export interface ICardWorkerEnd {
	/** CI-167: the "not reached" reason the agent gave (report_goal_not_reached). */
	readonly notReached?: string;
	/** A JSON card: the accepted answer, and what is wrong with the last one that was not. */
	readonly jsonAnswer?: { readonly value: unknown };
	readonly schemaProblem?: string;
	/** CI-190: its access refusals, and whether they ended it. */
	readonly access: AccessRefusalTracker;
	readonly accessStopped: boolean;
}

/**
 * AI-07: one conversation of a run, with everything that belongs to it alone: what it read, sent and changed, its
 * repeats, its evidence, the counters of its checks. Several can go on at the same time, and their models give the same
 * call ids and turn numbers.
 */
export interface ICardWorker {
	readonly name: string;
	readonly role: string;
	/** Runs a tool call with every check of the card. */
	invokeTool(call: IAgentToolCall, token: CancellationToken, budget?: IAgentToolBudget): Promise<IAgentToolOutcome>;
	/** Everything the loop reports, for the screen and the log. `place.answers`: its text is the answer the user reads (without a place it is). */
	onEvent(event: AgentLoopEvent, place?: IJobPlace): void;
	takeToolExchanges(): readonly IAgentToolExchange[];
	readonly noProgress: Required<Omit<INoProgressHost, 'once' | 'getsFurther'>>;
	/**
	 * The checks of a text that need no model call (names that do not exist, files called done without a change, sums):
	 * what is wrong with it. Each check says so only a few times; after that it leaves a notice, and nothing is wrong.
	 */
	checkText(text: string, token: CancellationToken, budget?: IAgentToolBudget, callId?: string): Promise<string | undefined>;
	/** Which names and paths the last of these checks looked up, and what it found. */
	textChecked(): string | undefined;
	/** All checks of its answer: the JSON Schema, checkText, the review of the work and the goal (these two ask the model). */
	onAnswer(text: string, budget: IAgentToolBudget, token: CancellationToken): Promise<IAgentAnswerReply>;
	onAnswerSentBack(): void;
	delivery(): IDeliveryVerdict | undefined;
	/** What it really did so far, for the check of its text. */
	did(): { readonly list: string; readonly calls: IChangeCalls };
	/** The files it read, the newest first. */
	filesRead(): readonly string[];
	/** Its loop is over. */
	end(): ICardWorkerEnd;
}

/**
 * Opens a run: what all its conversations share (the model and the tools, what the user allowed, the changed files and
 * their restore points, the protected locations, the steps, the notices, the log), and `makeWorker` for each of them.
 * `failed`: it cannot start.
 */
export async function openCardRun(deps: IAiAgentCardDeps, input: IAiAgentCardRunInput, live: IAiAgentLiveRun, startedAt: number) {
	let c = input.config;
	const protection = input.protection ?? new RunLogProtection();
	live.protection = protection;
	live.workflow = input.workflow;
	let model;
	try {
		model = await resolveAgentModel(deps.credentials, { credentialId: c.targetCredentialId, providerId: c.targetProvider, modelId: c.targetModel });
	} catch (err) {
		return { failed: emptyRecord('error', err instanceof Error ? err.message : String(err), startedAt, c.targetModel, c.targetProvider) };
	}
	// CI-212, AI-18: a model on the user's own server costs nothing per token: there is no limit unless the card set one (a
	// host that does not say what the card set keeps the config's numbers)
	if (input.limitsSetByCard && isOwnServerKey(model.credential)) {
		c = withOwnServerLimits(c, input.limitsSetByCard, true);
		live.maxSteps = c.agentMaxSteps ?? 0;
	}
	const allowed = allowedToolIds(c.agentTools);
	// CI-218: the ticked tools decide the groups sent at first (the file and command tools given only to ask are not)
	const ticked = new Set(allowed);
	if (deps.askPermission && deps.coding) {
		// CI-202: the file, command and component tools are given; a call that needs more than is ticked asks the user
		[...CODING_TOOL_DEFS.map(t => t.id), RUN_COMPONENT_TOOL].forEach(id => allowed.add(id));
	}
	// CI-218: the workflow-as-code tool only when AnyAgent builds workflows by code (BUILD_WORKFLOWS_BY; dev builds: the test variable)
	if (effectiveBuildMode(!processEnv['VSCODE_DEV'], processEnv[ANYAGENT_AUTOTEST_BUILD_MODE_ENV]) !== 'code') {
		allowed.delete(WORKFLOW_CODE_TOOL_ID);
	}
	// CI-193: anyagent_explore is given below, only when the model is chosen automatically
	const toolData = [...allowed].filter(id => id !== EXPLORE_TOOL).map(id => deps.tools.getTool(id)).filter((t): t is IToolData => !!t);
	// CI-218: short descriptions and slim schemas; the full guides come from anyagent_tool_help
	const tools: IAgentLoopTool[] = toolData.map(slimAgentTool);
	// CI-310: the tools of the user's MCP servers. The servers are started only for a card with "Use MCP tools"; a card
	// without it knows what is known of them already, and its call asks
	const mcpTicked = c.agentTools.includes(MCP_USE_PERMISSION);
	const mcp = mcpTicked || deps.askPermission ? await deps.mcp?.prepare({ asker: 'card', start: mcpTicked }, live.cts.token) : undefined;
	tools.push(...mcp?.tools.map(t => t.tool) ?? []);
	// CI-322: a web page in AnyAgent; a card without "Use web pages" only knows that there is such a group, and its call asks
	const webTicked = c.agentTools.includes(WEB_USE_PERMISSION);
	const web = webTicked || deps.askPermission ? deps.web : undefined;
	if (web) {
		tools.push(...webToolDefs(web.inChrome));
	}
	if (input.skills) {
		tools.push({ ...READ_SKILL_TOOL_DEF, group: 'core' });
	}
	const toolGroups = { sent: [...cardToolGroups(tools, ticked), ...mcpTicked ? mcp?.groupsAtStart() ?? [] : [], ...webTicked && web ? [WEB_GROUP] : []] };
	if (!c.targetModel?.trim() && c.agentAutoModel) {
		// CI-193: no model picked on the card: the key's Strong model does the strong work (the Default Model when it
		// belongs to the key; CI-195: not when the Default Model is a small one like a flash model, then the key's
		// big model; switch off: the model as before)
		const strong = tierModelsOf(model.credential, defaultModelIdOf(model.credential, deps.credentials.getDefaultModel())).strong;
		if (strong && strong !== model.provider.model) {
			model = { ...model, provider: { ...model.provider, model: strong } };
		}
	}
	// CI-236: the card shows plainly what this run really uses (provider and model after the key and the automatic
	// choice are resolved, thinking, limits)
	const startLine = aiAgentRunStartLine({ provider: model.provider.providerId, model: model.provider.model, keyName: model.credential?.name, thinkingKnown: isThinkingKnown(model.provider, thinkingApiOf(model.provider.providerId, true)) }, c);
	live.usedSettings = startLine;
	aiAgentLiveRuns.changed(input.cardKey);
	// CI-193: which model does what in this run (the card's switch, the key's Fast model)
	const routing = agentRoutingFor(model.provider, model.credential, c.agentAutoModel, deps.credentials.getDefaultModel(), deps.priceOf);
	const exploreToolIds = exploreToolSubset(tools.map(t => t.name));
	const exploreTools = tools.filter(t => exploreToolIds.includes(t.name));
	if (routing.active && allowed.has(EXPLORE_TOOL) && canExplore([EXPLORE_TOOL, ...exploreToolIds])) {
		tools.push({ name: EXPLORE_TOOL, description: EXPLORE_TOOL_DEF.description, inputSchema: EXPLORE_TOOL_DEF.inputSchema });
	}
	// CI-141: a JSON answer is given with submit_final_answer and checked against the card's JSON Schema
	const json = c.agentAnswerFormat === 'json';
	const schema = json ? parseJsonSchemaText(c.agentAnswerSchema) : { schema: {} };
	if (schema.error) {
		return { failed: emptyRecord('error', `${schema.error} Fix "JSON Schema" in the AI Agent settings.`, startedAt, model.provider.model, model.provider.providerId) };
	}
	// CI-167: the structured "not reached" ending (every format)
	tools.push({
		name: GOAL_NOT_REACHED_TOOL,
		description: 'Call this ONLY when you cannot reach the goal: give the reason in one plain sentence (e.g. "I have no tool to create tickets."). The run ends and the card fails with this reason. Do not call it when the goal is reached.',
		inputSchema: { type: 'object', properties: { reason: { type: 'string', description: 'Why the goal cannot be reached, in one plain sentence.' } }, required: ['reason'] }
	});
	if (json) {
		tools.push({
			name: SUBMIT_FINAL_ANSWER_TOOL,
			description: 'Give your final answer (call it once, when you are done). The answer is checked against the card\'s JSON Schema; if it does not match, the result says what is wrong: fix it and call this tool again.',
			inputSchema: { type: 'object', properties: { answer: schema.schema && Object.keys(schema.schema).length > 0 ? schema.schema : { description: 'Your answer as a JSON value (object, list, text, number ...).' } }, required: ['answer'] }
		});
	}
	// CI-192: the project overview of the card's folders (built with no model call; '' when the card may not read files)
	let projectOverview = '';
	if (tools.some(t => isCodingTool(t.name)) && deps.coding?.overview) {
		try {
			projectOverview = await deps.coding.overview();
		} catch {
			projectOverview = '';
		}
	}
	// CI-259: the contents of the files this run changes are kept, so that the agent can go back
	// (AI-11: another window may still try something out with these points: Stop ends the wait for it)
	const restore = allowed.has(EDIT_FILE_TOOL) ? await raceCancellation(deps.coding?.restorePoints?.(input.cardKey, input.resume?.restorePoints).catch(() => undefined) ?? Promise.resolve(undefined), live.cts.token) : undefined;
	if (restore) {
		tools.push({ ...RESTORE_POINTS_TOOL_DEF, group: 'files' });
	}
	const ownSystemPrompt = buildAiAgentSystemPrompt({ ...input, config: c }, tools.map(t => t.name).filter(n => n !== SUBMIT_FINAL_ANSWER_TOOL && n !== GOAL_NOT_REACHED_TOOL), deps.coding?.context.allowedFolders, projectOverview,
		modelIdentityLine({ model: model.provider.model, keyName: model.credential?.name, providerId: model.provider.providerId, ownServer: isOwnServerKey(model.credential), auto: !c.targetModel?.trim() && c.agentAutoModel }), deps.coding?.context.readFolders,
		{ readOnlyFolders: deps.coding?.context.readOnlyFolders, programsLimited: isMacintosh && !!deps.coding?.context.limit });
	let systemPrompt = [ownSystemPrompt, mcp?.prompt, web ? webPromptBlock(webTicked, web.inChrome) : ''].filter(Boolean).join('\n\n');
	// (a round that never got them does not lose them for the next Continue)
	const pointsId = restore?.id ?? input.resume?.restorePoints;
	const withPoints = <T extends IAiAgentProgress | undefined>(p: T): T => p && pointsId ? { ...p, restorePoints: pointsId } : p;
	const schemaProps = new Map(toolData.map(t => [t.id, Object.keys((t.inputSchema as { properties?: object } | undefined)?.properties ?? {})]));
	const baseUserMessage = buildAiAgentUserMessage(input.goal, input.contextCards);
	// UI-187 (ANYAG-0915): the answer language from the card's own Goal and Rules (nothing when they are mixed): every
	// message AnyAgent adds names it, and an answer clearly in another language gets one rewrite
	const cardLanguage = decidedAnswerLanguageOf(`${input.goal ?? ''}\n${input.instructions ?? ''}`);
	const languageRule = languageRuleFor(cardLanguage, 'the language of the goal');
	const lang = (text: string) => languageRule ? `${text} ${languageRule}` : text;
	// CI-191: Continue starts from the saved progress
	const userMessage = input.resume ? buildContinueMessage(baseUserMessage, input.resume) : baseUserMessage;
	const round = (input.resume?.rounds ?? 0) + 1;
	if (round > 1) {
		live.round = round;
		live.earlierSteps = input.resume?.totals.steps;
	}
	const startedWorkflowRunIds = new Set<string>();
	/** IDs seen in this run's tool calls and results (an answer may name them). */
	const touchedIds = new Set<string>();
	let guardCtx: IAiAgentGuardContext = {
		permissions: c.agentTools,
		scope: c.agentScope,
		cardLabel: input.cardLabel,
		ticketId: input.ticket?.id,
		ticketFolder: input.ticket?.folder,
		workspaceFolder: input.workspace?.folder,
		workspaceCode: input.workspace?.code,
		chainTicketIds: input.chainTicketIds,
		startedWorkflowRunIds,
		resolveTicketFolder: (ref: string) => deps.resolveTicketFolder(ref),
		...(deps.realpath ? { realpath: (path: string) => deps.realpath!(path) } : {}),
		...(deps.workspaceFolderOf ? { workspaceFolderOf: (code: string) => deps.workspaceFolderOf!(code) } : {}),
		...(deps.protectedPlace ? { protectedPlace: (path: string, access: 'read' | 'change') => deps.protectedPlace!(path, access) } : {}),
		templateExists: deps.templateExists ? (moduleId: string) => deps.templateExists!(moduleId) : undefined
	};
	const trace: IAiAgentTraceEntry[] = live.trace;
	/** The last line that the model answers again. */
	let reachNotice: IAiAgentTraceEntry | undefined;
	/** UI-173: step texts are kept whole (as the model saw them) up to the trace budget, so Copy copies them whole. */
	let traceChars = 0;
	const keep = (text: string) => {
		const whole = protection.maskSeen(text);
		const kept = cutText(whole, traceTextLimit(traceChars));
		traceChars += kept.length;
		if (kept !== whole) {
			log(r => r.cutTo(kept, whole));
		}
		return kept;
	};
	/** CI-264: what a review was given quotes the steps and their results: not kept once the run used something protected. */
	const checkedArgs = (text: string) => protection.used ? PROTECTED_NOT_RECORDED : keep(text);
	/** What the model thinks, by the number of its turn in the run. */
	const thinking = new Map<number, string>();
	// CI-254: the log of the run; a problem with it never touches the run
	const recorder = input.runLog ? new AiAgentRunRecorder(raw => input.runLog!.add(raw)) : undefined;
	const log = (f: (r: AiAgentRunRecorder) => void) => {
		if (recorder) {
			try {
				f(recorder);
			} catch (err) {
				input.onLogProblem?.(err);
			}
		}
	};
	const lastThinking = () => [...thinking.values()].join('\n\n');
	input.runLog?.setSecret(model.provider.apiKey);
	protection.secret = model.provider.apiKey;
	log(r => r.start({
		card: input.cardLabel, ticket: input.ticket?.id, goal: input.goal, rules: input.instructions, model: model.provider.model, provider: model.provider.providerId, settings: startLine,
		limits: { steps: c.agentMaxSteps, seconds: c.agentTimeLimitSec, tokens: c.agentMaxTokens }, round,
		...(input.resume ? { earlier: { rounds: input.resume.rounds, steps: input.resume.totals.steps, durationMs: input.resume.totals.durationMs, savedAt: input.resume.savedAt, text: input.resume.text } } : {})
	}));
	const changedAt = (place?: IJobPlace) => {
		log(r => r.sync(trace, place));
		aiAgentLiveRuns.changed(input.cardKey);
	};
	const changed = () => changedAt();
	if (restore?.broughtBack) {
		// AI-07: AnyAgent ended while files were as before a test
		live.notices.push(restore.broughtBack);
		trace.push({ step: 0, kind: 'notice', text: restore.broughtBack });
		changed();
	}
	/** CI-188: each file's content before this run first touched it (undefined: it did not exist). */
	const filesBefore = new Map<string, string | undefined>();
	/** CI-252: the files commands changed: the text before the run's first change, and now. */
	const commandChanged = new Map<string, IFileBeforeAfter>();
	/** CI-201: each file's content after this run's last change (undefined: deleted). */
	const filesAfter = new Map<string, string | undefined>();
	/** CI-247: whether the run really changes files (its changes of approach then start again). */
	const fileProgress = new FileProgress();
	/** CI-249: a changed file's name: its path inside the first folder, or "<folder>/<path>" inside another folder of the card. */
	const producedName = (p: string) => {
		const inFirst = shownPath(p);
		const other = inFirst === p ? deps.coding?.context.allowedFolders.map(f => f.replace(/[/\\]+$/, '')).find(f => f && (p.startsWith(`${f}/`) || p.startsWith(`${f}\\`))) : undefined;
		return other ? p.slice(other.length - (other.split(/[/\\]/).pop() ?? '').length) : inFirst;
	};
	let commandCount = 0;
	let componentCount = 0;
	const firstFolder = deps.coding?.context.allowedFolders[0]?.replace(/[/\\]+$/, '');
	/** CI-253: the folders the agent may read: the allowed ones and the workspace of its ticket. */
	const readableFolders = () => [...deps.coding?.context.allowedFolders ?? [], ...deps.coding?.context.readFolders ?? []];
	const shownPath = (p: string) => firstFolder && (p.startsWith(`${firstFolder}/`) || p.startsWith(`${firstFolder}\\`)) ? p.slice(firstFolder.length + 1) : p;
	/** CI-216: the reads outside the project the user allowed in this run (the summary lists them). */
	const outsideReads: string[] = [];
	/** CI-284: what was decided when nobody answered, and what of it was not allowed (the end of the run lists it). */
	const decidedAlone: string[] = [];
	const notAllowed: string[] = [];
	/** CI-300: when each of them was decided. */
	const notAllowedAt: string[] = [];
	/** The calls that have their "Allow access…" already. */
	const offered = new Set<string>();
	const pushRules = deps.askPermission ? deps.coding?.ownPush : undefined;
	void pushRules?.start();
	/** UI-210: the tokens of the sentences in this run's permission requests. */
	const wordsUsage: { readonly model: string; readonly usage: IAgentUsage }[] = [];
	/** CI-217: "Don't ask again in this run" on the 10 s card. */
	let noWait = false;
	/** AI-07: the card shows one question at a time; the tasks of a job can ask at the same time. */
	const asks = new AskQueue();
	/** AI-07: the files the tasks of a job read and change at the same time. */
	const shared = new SharedFiles(() => firstFolder);
	/** UI-187 (ANYAG-0915): the tools that only read (a failed one is not a failed change). */
	const readOnlyTools = new Set([...AI_AGENT_PERMISSIONS.filter(p => !p.changes).flatMap(p => p.tools), READ_SKILL_TOOL]);
	/** AI-07: what one task of a job saw and changed is known to all: the next task and the answer are built on it. */
	const seenInJob = new SeenInToolResults();
	const changedInJob = new ChangeEvidence();
	const refusedInJob = new AccessRefusalTracker();
	/** CI-284: the push or web request of its own work that may be done once when nobody answers. */
	const ownWork = async (r: IPermissionRequest): Promise<Pick<IPermissionRequest, 'ownPush' | 'ownApi'>> =>
		r.kind === 'risk' && r.push && r.tool === RUN_COMMAND_TOOL && await pushRules?.allows(r.command, r.place?.cwd) ? { ownPush: true }
			: deps.askPermission && await deps.coding?.ownApi?.allows(r) ? { ownApi: true } : {};
	/**
	 * CI-202: shows a permission request on the card ("Waiting for your permission") and waits for the click. `turn`: of
	 * the call that asks (not known: the newest). Every question of the run comes through here.
	 */
	const askOnCard = async (asked: IPermissionRequest, token: CancellationToken, why?: string, turn?: number, place?: IJobPlace, grant?: GuardGrant): Promise<IPermissionAnswer> => {
		// CI-284: a request nobody answers is decided when the wait is over
		const request = withCountdown({ ...asked, ...await ownWork(asked) }, deps.coding?.context.protectedWaitMs);
		return asks.ask(request, token, async () => {
			const a = await showOnCard(request, token, why, turn, place);
			noteAlone(request, a, grant);
			return a;
		});
	};
	const noteAlone = (request: IPermissionRequest, a: IPermissionAnswer, grant?: GuardGrant) => {
		const line = request.kind === 'wait' ? undefined : decidedAloneLine(request, a);
		if (!line) {
			return;
		}
		decidedAlone.push(line);
		if (a.alone) {
			if (!request.outside && !request.ownPush && !request.ownApi) {
				outsideReads.push(outsideReadLine({ action: request.neutral?.action ?? request.action, why: request.why }, true));
			}
			return;
		}
		notAllowed.push(request.neutral?.action ?? request.action);
		notAllowedAt.push(new Date().toISOString());
		const key = registerNotAllowed({
			request,
			allow: async () => {
				if (request.skills) {
					await deps.allowSkills?.(request.skills.map(s => ({ id: s.id, allow: true })));
				} else if (request.mcp && !request.mcp.reads) {
					deps.mcp?.allowAlways(request);
				} else if (!(await deps.coding?.applySharedAnswer?.(request, { answer: 'always' }))) {
					await deps.persistGrant?.(request);
				}
				if (grant) {
					guardCtx = withGuardGrant(guardCtx, grant);
				}
				return live.result ? live.result.progress ? 'Allowed. Press Continue to go on, or Run to start over.' : 'Allowed for the next run.' : 'Allowed for the next time the AI asks for it.';
			}
		});
		if (key) {
			live.notAllowed = [...(live.notAllowed ?? []), key];
			void notAllowedForWeb(key, protection);
			changed();
		}
	};
	const showOnCard = async (request: IPermissionRequest, token: CancellationToken, why?: string, turn?: number, place?: IJobPlace): Promise<IPermissionAnswer> => {
		live.permissionRequest = request;
		if (deps.askPermission) {
			// UI-210: the AI's own sentence for the user, filled into the request while it is shown (it waits for nothing)
			void fillRequestWords(deps.transport, routing.providerFor('agent.requestWords'), {
				request, task: protection.maskSeen(input.goal), why: protection.maskSeen(request.why ?? why ?? ''), ...(cardLanguage ? { language: cardLanguage } : {})
			}, token).then(r => {
				if (r) {
					wordsUsage.push({ model: r.provider.model, usage: r.usage });
				}
			});
		}
		log(r => r.waitStart(request, place));
		input.onProgress?.(`Step ${turn ?? live.step} · Waiting for your permission`);
		changed();
		let a: IPermissionAnswer = { answer: 'cancelled' };
		try {
			a = deps.askPermission ? await deps.askPermission(request, token) : a;
			if (a.alone && (request.ownPush || request.ownApi) && !Object.keys(await ownWork(request)).length) {
				// CI-284: something changed while it waited
				a = { answer: 'timeout', ...(a.waitedSec !== undefined ? { waitedSec: a.waitedSec } : {}) };
			}
			return a;
		} finally {
			live.permissionRequest = undefined;
			if (request.kind === 'wait') {
				// CI-217: the 10 s card leaves no note (the AI is not told about it)
				noWait ||= !!a.noWaitAgain;
				log(r => a.marks?.length ? r.waitEnd('Allowed for this call', undefined, true, place) : r.waitEnd('Ran with the protected items left out', undefined, undefined, place));
			} else {
				// CI-216: a protected location is told like any path outside the folders (the steps go back to the model on Continue)
				// UI-209: " Answered on AnyAgent Web." when the click came from there
				const note = `Permission: ${permissionNoteText(request, a)}${webAnsweredRequests.suffix(request.id)}`;
				log(r => r.waitEnd(`${permissionAnswerWords(a)}${webAnsweredRequests.suffix(request.id)}`, note, undefined, place));
				live.notices.push(note);
				trace.push({ step: turn ?? live.step, kind: 'notice', text: note });
			}
			changed();
		}
	};
	if (deps.askPermission) {
		deps.coding?.setLimitAsker?.(async (request, stopped) => {
			const waiting = new CancellationTokenSource(live.cts.token);
			const poll = mainWindow.setInterval(() => { if (stopped?.()) { waiting.cancel(); } }, 300);
			try {
				return await askOnCard(request, waiting.token, request.why);
			} finally {
				mainWindow.clearInterval(poll);
				waiting.dispose();
			}
		});
	}
	/** AI-07: the calls of a job (their numbers) that touched something protected. */
	const protectedCalls = new Set<number>();
	const openCalls = new Map<string, { readonly no?: number; readonly tool: string; readonly args: Readonly<Record<string, unknown>> }>();
	live.openCalls = openCalls;
	/** The changed files in protected locations: how the list of changes calls them. */
	const protectedFiles = new Map<string, string>();
	let taskKnown = false;
	const checkNotices: string[] = [];
	if (input.skills) {
		// CI-210: the user was asked when picking them; here only about those nobody was asked about. Without an answer the run goes on without
		const { toAsk } = input.skills;
		const a = toAsk.length ? await askOnCard(buildSkillRequest({ id: generateUuid(), key: input.cardKey, asker: 'card', who: `AI Agent "${input.cardLabel || 'AI Agent'}"`, skills: toAsk }), live.cts.token) : undefined;
		if (a) {
			await input.skills.decide(skillChoicesOf(toAsk, a));
		}
		const { used, notUsed, prompt } = input.skills;
		if (!used) {
			tools.splice(tools.findIndex(t => t.name === READ_SKILL_TOOL), 1);
		}
		if (prompt) {
			systemPrompt += `\n\n${prompt}`;
		}
		if (a?.answer !== 'cancelled') {
			for (const note of [used ? `Used: ${used.includes('; ') ? 'the skills' : 'the skill'} ${used}.` : undefined, notUsed]) {
				if (note) {
					live.notices.push(note);
					checkNotices.push(note);
					trace.push({ step: 0, kind: 'notice', text: note });
				}
			}
			changed();
		}
	}
	/** CI-208: the files this run read (CI-247: a command may change them). */
	const readFiles = new Set<string>();
	/** What each conversation read: a change by one makes it out of date in all of them. */
	const reads = new Set<RepeatedFileReads>();
	/** AI-82: and what each one does again: after a change by one it is no repeat for any of them. */
	const repeats = new Set<NoProgressTracker>();
	/** Each loop counts its turns from 1; in the run (the steps, the log, the screen) every turn has its own number. */
	let turns = 0;
	/** The files a command may change: those the run read or changed. */
	const watchedFiles = () => [...new Set([...readFiles, ...filesAfter.keys()])].slice(-WATCHED_FILES_MAX);
	/** AI-07: a read for the plan or the Verifier: with the checks of the card, and nobody is asked. */
	const readQuietly = async (call: IAgentToolCall, token: CancellationToken, given?: VSBuffer): Promise<IAgentToolOutcome> => {
		const done = async (r: Pick<IAgentToolOutcome, 'text' | 'isError' | 'images'>, args: Record<string, unknown>): Promise<IAgentToolOutcome> => {
			const text = maskToolText(r.text);
			return { text, isError: r.isError, ...(r.images ? { images: r.images } : {}), ...(input.protection ? { protected: await protection.judge({ tool: call.name, args, result: text }) } : {}) };
		};
		if (call.name === READ_SKILL_TOOL && input.skills) {
			return done(await input.skills.read(call.args), call.args);
		}
		if (isCodingTool(call.name) || isProjectMapTool(call.name)) {
			return deps.coding ? done(await deps.coding.run(call.name, call.args, token, { ...deps.coding.context, protectedWaitMs: 0, ...(given ? { given } : {}) }), call.args) : { text: 'Files cannot be read here.', isError: true };
		}
		const args = withOwnWorkspace(guardCtx, call.name, await withRealWorkspace(guardCtx, call.name, call.args), schemaProps.get(call.name) ?? []);
		const refused = readOnlyTools.has(call.name) ? await checkAiAgentToolCall(guardCtx, call.name, args) : notAllowedToolText(call.name);
		if (refused) {
			return { text: refused, isError: true, notRun: { by: 'setting' } };
		}
		try {
			return await done(toolResultText(await deps.tools.invokeTool({ callId: call.id, toolId: call.name, parameters: args, context: undefined }, async () => 0, token)), args);
		} catch (err) {
			return { text: `Tool execution error: ${maskToolText(err instanceof Error ? err.message : String(err))}`, isError: true };
		}
	};
	/** A file was written, or put back to an earlier content (`back`): the list of changes shows what is different since the run began. */
	const fileChanged = async (file: IFileBeforeAfter, tool: string, back: boolean, change: (add: (list: readonly IAiAgentChange[]) => readonly IAiAgentChange[]) => void) => {
		if (!filesBefore.has(file.path)) {
			// (what a command changed: its text before that command; undefined: the command made the file)
			const byCommand = back ? commandChanged.get(file.path) : undefined;
			const first = byCommand?.before;
			filesBefore.set(file.path, byCommand && !TEXT_NOT_KNOWN.some(t => first?.startsWith(t)) ? first : file.before);
		}
		const before = filesBefore.get(file.path);
		filesAfter.set(file.path, file.after);
		const item = fileChangeItem(file.path, before, file.after, tool, unifiedDiff(shownPath(file.path), before, file.after), shownPath(file.path));
		if (input.protection && await protection.holds(file.path)) {
			const id = protectedFiles.get(file.path) ?? `protected-${protectedFiles.size + 1}`;
			protectedFiles.set(file.path, id);
			change(list => setFileChange(list, id, item && { kind: item.kind, id, title: PROTECTED_NOT_RECORDED, open: item.open, target: '', tool: item.tool, what: item.what }));
		} else {
			change(list => setFileChange(list, file.path, item));
		}
		if (back && commandChanged.has(file.path)) {
			commandChanged.set(file.path, { ...commandChanged.get(file.path)!, after: file.after });
		}
	};
	/** AI-07: which task changed a file last. */
	const changedBy = new Map<string, string>();
	/**
	 * AI-07: the engine put these files back to a restore point. It counts as a change of the task whose work is taken back:
	 * that one is told so and may go on with them, any other one that knew them has to read them again. `byTests`: files a
	 * test command changed: put back, they are no change of the run.
	 */
	const filesPutBack = async (files: readonly IFileBeforeAfter[], byTests: ReadonlySet<string>) => {
		files.forEach(f => shared.noteChanged(changedBy.get(f.path) ?? '', [f.path]));
		reads.forEach(r => r.record(RESTORE_POINTS_TOOL, {}, '', 0, false, false));
		repeats.forEach(r => r.changed());
		for (const file of files.filter(f => !byTests.has(f.path) || filesBefore.has(f.path) || commandChanged.has(f.path))) {
			await fileChanged(file, RESTORE_POINTS_TOOL, true, add => { live.changes = add(live.changes); });
		}
		changed();
	};
	/**
	 * A conversation of this run. `name`: its own ('' for the only one). `inJob` (AI-07): a worker of the agent engine; its
	 * call ids are unique already, and the engine checks its work and its answer. `asks` (AI-89): a call that brings nothing new
	 * is only asked about, and it decides (One AI; a worker of Thorough has its Judge, the others their plan).
	 */
	/** AI-07: how many conversations there were: what one read is not in another one, also of the same task (ICodingToolContext.reader). */
	let conversations = 0;
	const makeWorker = (name: string, role: string, inJob = false, asks = false): ICardWorker => {
		/** The Planner, the Verifier, the Judge: their turns are no steps of the work, and their text is for the engine. */
		const beside = inJob && role !== 'executor';
		let conversation = ++conversations;
		/** Its calls that a helper made (CI-193): this conversation gets only the summary, so it has not seen those files. */
		const byHelper = new Set<string>();
		/** Where its last event belongs in the job, and its calls that run. */
		let here: IJobPlace | undefined;
		const placeOf = new Map<string, IJobPlace>();
		const changed = () => changedAt(here);
		/** The turn that runs now: its number in this conversation (the one the model knows) and in the run. */
		let step = 0;
		let turn = 0;
		/** What the model wrote in this turn. The card shows it while it comes when it is the answer the user reads. */
		let turnText = '';
		let answers = true;
		const setTurnText = (text: string) => {
			turnText = text;
			if (answers) {
				live.text = text;
			}
		};
		/** The id of a call where all conversations meet (their models give the same ids). */
		const idInRun = (id: string) => name && !inJob ? `${name}/${id}` : id;
		const inRun = <E extends AgentLoopEvent>(e: E): E => {
			const { step, call } = e as { readonly step?: number; readonly call?: IAgentToolCall };
			return { ...e, ...(step === undefined ? {} : { step: turn }), ...(call ? { call: { ...call, id: idInRun(call.id) } } : {}) };
		};
		const exploreGuard = new ExploreRepeatGuard();
		/** The helper's steps of each anyagent_explore call (shown under that call in the step list). */
		const exploreSteps = new Map<string, readonly IExploreStep[]>();
		/** CI-167: the "not reached" reason the agent gave (report_goal_not_reached). */
		let notReached: string | undefined;
		/** The parameters each call was really run with (the trace shows these). */
		const sentParameters = new Map<string, Record<string, unknown>>();
		let jsonAnswer: { value: unknown } | undefined;
		let schemaProblem: string | undefined;
		const acceptJson = (value: unknown): string | undefined => {
			const problems = checkJsonSchema(value, schema.schema ?? {});
			if (problems.length > 0) {
				schemaProblem = problems.join('; ');
				return schemaProblem;
			}
			jsonAnswer = { value };
			schemaProblem = undefined;
			return undefined;
		};
		/** CI-249: the commands and ticket runs that passed since the last real change (again without a change is nothing new). */
		const passedChecks = new Set<string>();
		const producedBy = (files: readonly IFileBeforeAfter[], passed: string | undefined): Pick<IAgentToolOutcome, 'realChange' | 'made' | 'passed'> => {
			const made = [...new Set(fileProgress.fresh(files).map(p => producedName(p).replace(/^((?:ticket|template) \S+) \/.*$/, '$1')))];
			if (made.length) {
				passedChecks.clear();
			}
			const fresh = !!passed && !passedChecks.has(passed);
			if (fresh) {
				passedChecks.add(passed);
			}
			return { ...(made.length ? { realChange: true, made } : {}), ...(fresh ? { passed } : {}) };
		};
		/** What this conversation did: its part of `live.changes`, its tool calls, the files it wrote, and those it read (in this order, each time). */
		let ownChanges: readonly IAiAgentChange[] = [];
		const ownCalls: IAiAgentTraceEntry[] = [];
		const wrote = new Set<string>();
		const read: string[] = [];
		const change = (add: (list: readonly IAiAgentChange[]) => readonly IAiAgentChange[]) => {
			live.changes = add(live.changes);
			ownChanges = add(ownChanges);
		};
		/** CI-217: calls the user ran again after opening access (they reach the AI as normal tool results). */
		const exchanges: IAgentToolExchange[] = [];
		let ended = false;
		/** CI-264: the calls (by id; the reads made for a call are "<id>/copy1") that touch a protected location, and those the user was asked about one for. */
		const touching = new Set<string>();
		const askedProtected = new Set<string>();
		const judge = async (call: IAgentToolCall, args: Record<string, unknown>, result: string, notRun: boolean): Promise<boolean> => {
			if (!input.protection) {
				return false;
			}
			if (!taskKnown) {
				taskKnown = true;
				await protection.setOwnWords([input.goal, input.instructions, live.intent?.items.map(i => [i.title, i.doneWhen])]);
			}
			// (a text copied from a protected file, or a helper that read one)
			const inside = [...touching].some(id => id.startsWith(`${call.id}/`));
			const touched = await protection.judge({ tool: call.name, args, result, ...(notRun ? { notRun } : {}), ...(inside || askedProtected.has(call.id) ? { protected: true } : {}) });
			if (touched && !call.id.endsWith('/seen')) {
				touching.add(call.id);
			}
			return touched;
		};
		const runCoding = async (call: IAgentToolCall, token: CancellationToken): Promise<IAgentToolOutcome> => {
			// AI-07: other tasks may read and change files at the same time
			const own = shared.start(name, mayWriteFiles(call.name, call.args));
			try {
				return await runCodingCall(call, token, own);
			} finally {
				own.end();
			}
		};
		const runCodingCall = async (call: IAgentToolCall, token: CancellationToken, own: IOwnFiles): Promise<IAgentToolOutcome> => {
			if (!deps.coding) {
				return { text: JSON.stringify({ success: false, error: `${call.name} cannot run here (files and commands are only available in the desktop app).` }), isError: true };
			}
			sentParameters.set(call.id, call.args);
			const coding = deps.coding;
			const ask = deps.askPermission;
			// CI-202: a refused call asks the user and, on Allow, runs again; Don't allow: the agent goes on without it
			const who = `AI Agent "${input.cardLabel || 'AI Agent'}"`;
			// CI-217: the 10 s card only where it can be shown (and not after "Don't ask again in this run")
			// CI-247: a command may change the files the run read or changed
			const watched = call.name === RUN_COMMAND_TOOL ? { watchedFiles: watchedFiles() } : {};
			const kept = restore?.begin(name || undefined);
			const codingContext = () => ({ ...coding.context, ...(byHelper.has(call.id) ? {} : { reader: `${name}/${conversation}` }), ...watched, ...(kept ? { restore: kept } : {}), ...(ask && !noWait ? {} : { protectedWaitMs: 0 }) });
			const offerAccess = (entries: readonly string[], note?: string, level?: 'read' | 'change') => {
				live.leftOut = [...(live.leftOut ?? []), registerLeftOut({
					entries, who, ...(note ? { note } : {}), ...(level ? { level } : {}),
					...(coding.context.workspaceCode ? { workspace: coding.context.workspaceCode } : {}),
					...(coding.context.allowedFolders[0] ? { project: coding.context.allowedFolders[0] } : {}),
					rerun: async once => {
						if (ended) {
							return 'The run has ended. Run the card again to use it.';
						}
						const base = codingContext();
						const again = await coding.run(call.name, call.args, CancellationToken.None, { ...base, restore: undefined, protectedWaitMs: 0, approvedProtected: [...(base.approvedProtected ?? []), ...once] });
						log(r => r.ranAgain(call.name, call.args, again.text, placeOf.get(call.id)));
						await protection.judge({ tool: call.name, args: call.args, result: maskToolText(again.text), protected: true });
						exchanges.push({ name: call.name, args: call.args, text: maskToolText(again.text), protected: true, ...(again.isError ? { isError: true } : {}) });
						return 'Ran again. The AI gets the new result in its next step.';
					}
				})];
				changed();
			};
			const runIt = async (): Promise<Partial<ICodingToolRun> & IAskingRun> => ask ? runAskingPermission({
				tool: call.name, args: call.args,
				context: codingContext,
				run: ctx => coding.run(call.name, call.args, token, ctx),
				parse: parseAccessRefusal,
				// CI-216: a change in a project, a high-risk command, a protected location, a read outside the project
				special: async result => requestForAsk(result as Partial<ICodingToolRun> & { text: string }, {
					id: generateUuid(), key: input.cardKey, asker: 'card', who, tool: call.name, args: call.args, why: call.why,
					folder: async missing => coding.suggestFolder ? coding.suggestFolder(missing) : undefined,
					// CI-246: also after "Don't ask again in this run" (that is about items left out only)
					protectedWaitMs: coding.context.protectedWaitMs
				}),
				request: async refusal => buildPermissionRequest({
					id: generateUuid(), key: input.cardKey, asker: 'card', who, refusal, tool: call.name, args: call.args, why: call.why,
					folders: await foldersToOffer(refusal, folder => coding.suggestFolder?.(folder) ?? Promise.resolve(undefined))
				}),
				ask: request => askOnCard(request, token, call.why, turn, placeOf.get(call.id)),
				confirm: async (request, a) => coding.confirmAnswer ? coding.confirmAnswer(request, a, who) : request.kind !== 'protected',
				onAnswer: (request, a) => {
					if (request.kind === 'protected' || a.marks?.length) {
						askedProtected.add(call.id);
					}
					if (request.kind === 'protected' && a.answer === 'timeout' && request.hit && !offered.has(`${request.tool} ${request.args}`)) {
						offered.add(`${request.tool} ${request.args}`);
						// CI-284: "Allow access…" stays there for it
						offerAccess([request.hit.entry], 'Not allowed (nobody answered): something in a protected location.', request.hit.access);
					}
					// CI-216: every read outside the project is listed in the run's summary
					if (request.outside && isAllowAnswer(a)) {
						outsideReads.push(outsideReadLine(request, a.alone));
					}
				},
				persist: async (request, a) => {
					if (!(await coding.applySharedAnswer?.(request, a))) {
						await deps.persistGrant?.(request);
					}
				}
			}) : coding.run(call.name, call.args, token, codingContext());
			const files = filesChangedBy(call.name, call.args);
			const readFrom = shared.now;
			const turnTaken = files ? await shared.change(name, files, changesWholeFile(call.name), runIt, token) : await runIt();
			const { refused } = turnTaken as { readonly refused?: string };
			if (refused !== undefined) {
				return { text: JSON.stringify({ success: false, error: refused }), isError: true, notRun: notRunOfRefused(refused) };
			}
			const ran = turnTaken as Partial<ICodingToolRun> & IAskingRun;
			const r = ran.commandFiles ? { ...ran, commandFiles: ran.commandFiles.filter(f => own.own([f.path]).length) } : ran;
			const changedNow = [...(r.commandFiles ?? []).filter(f => f.before !== f.after), ...(r.restored?.files ?? []), ...writtenBy(r)].map(f => f.path);
			shared.noteChanged(name, changedNow);
			changedNow.forEach(f => changedBy.set(f, name));
			if (r.leftOut?.length && ask) {
				// CI-217: protected items were left out: the card offers the user "Allow access…" and "Run again"
				offerAccess(r.leftOut);
			}
			if (r.note) {
				// CI-216: "Read-only command, allowed automatically" in the steps
				trace.push({ step: turn, kind: 'notice', text: r.note });
				changed();
			}
			if (call.name === READ_FILE_TOOL && !r.isError && typeof call.args.path === 'string' && !/\/(copy\d+|seen)$/.test(call.id)) {
				// CI-208: a file the AI read (the safety net compares long retyped texts with it)
				readFiles.add(call.args.path);
				read.push(call.args.path);
				if (!byHelper.has(call.id)) {
					shared.noteRead(name, call.args.path, readFrom);
				}
			}
			const touched = await judge(call, call.args, maskToolText(r.text), !!r.notRun || !!r.ask);
			for (const file of r.file ? writtenBy(r) : r.restored?.files ?? []) {
				wrote.add(file.path);
				await fileChanged(file, call.name, !!r.restored, change);
			}
			await kept?.after([...writtenBy(r), ...(r.commandFiles ?? [])]);
			shared.noteBackground(name, call.args, r.text);
			if (r.commandFiles?.length) {
				// (a command of another task ran at the same time: these files may be its work, so nobody takes them back alone)
				for (const other of own.others(r.beside)) {
					await restore?.mayBeOf(other, r.commandFiles.map(f => f.path));
				}
			}
			const restoreProblem = restore?.takeProblem();
			if (restoreProblem) {
				live.notices.push(restoreProblem);
				trace.push({ step: turn, kind: 'notice', text: restoreProblem });
				changed();
			}
			const commandFiles = (r.commandFiles ?? []).filter(f => f.before !== f.after);
			const overwritten = commandFiles.filter(f => f.before !== undefined).map(f => f.path);
			for (const f of commandFiles) {
				// CI-252: for the review: the text before the run's first change of it, and now
				const first = commandChanged.get(f.path) ?? (filesBefore.has(f.path) ? { before: filesBefore.get(f.path) } : f);
				commandChanged.set(f.path, { path: f.path, ...(first.before !== undefined ? { before: first.before } : {}), ...(f.after !== undefined ? { after: f.after } : {}) });
			}
			for (const f of writtenBy(r).filter(f => commandChanged.has(f.path))) {
				commandChanged.set(f.path, { ...commandChanged.get(f.path)!, after: f.after });
			}
			const commits = (r.commits ?? []).map(x => ({ id: x.id, title: maskToolText(x.title) }));
			if (r.command) {
				// CI-251: what the files and git show it changed
				const effect = maskToolText(effectText(commandFiles.map(f => producedName(f.path)), commits, r.gone?.map(p => producedName(p))));
				const item = commandChangeItem(++commandCount, touched ? PROTECTED_NOT_RECORDED : r.command.command, r.command.cwd, r.command.exitCode, r.command.status, effect, classifyCommand(r.command.command, isWindows).kind === 'read');
				change(list => [...list, item]);
			}
			if (r.component) {
				const item = componentChangeItem(++componentCount, r.component.type, r.component.label, r.component.status, r.component.durationMs);
				change(list => [...list, item]);
			}
			// CI-246: the step says who or what stopped a refused call (no window to ask: a protected location, or a setting)
			const notRun = r.notRun ?? (!ask && r.ask?.kind === 'protected' ? { by: 'protected' as const } : undefined);
			const changedFiles = [...writtenBy(r).filter(f => f.before !== f.after).map(f => f.path), ...commandFiles.map(f => f.path), ...(r.restored?.files ?? []).map(f => f.path)];
			// CI-249: a command that passed counts, unless all it can do is read
			const passed = r.command?.exitCode === 0 && classifyCommand(r.command.command, isWindows).kind !== 'read' ? maskToolText(r.command.command) : undefined;
			return {
				text: maskToolText(r.text), isError: r.isError, ...(r.images ? { images: r.images } : {}), ...(input.protection ? { protected: touched } : {}), ...(notRun ? { notRun } : {}), ...(r.isError ? {} : {
					...producedBy([...writtenBy(r), ...commandFiles, ...(r.restored?.files ?? []), ...commits.map(x => ({ path: commitName(x), after: x.id }))], passed),
					...(changedFiles.length ? { changedFiles } : {}),
					...(overwritten.length ? own.met(r.beside).length ? { overwrittenBeside: overwritten } : { overwritten } : {}),
					...(r.gone ? { gone: r.gone } : {}),
					...(commits.length ? { commits } : {}),
					...(r.restored ? { wentBack: r.restored.line } : {}),
					...(r.command && r.command.exitCode !== 0 ? { commandFailed: true as const } : {})
				})
			};
		};
		// CI-196: the completion check (by meaning) of each final answer; at most COMPLETION_RECHECKS times back to work
		let checks = 0;
		let sentBack = 0;
		/** The check's trace entries of a submit_final_answer call (shown after that call's own entry). */
		const checkStepsOf = new Map<string, IAiAgentTraceEntry[]>();
		/** CI-201: the step entries of a check: after the submit_final_answer call that gave the answer, else now. */
		const addCheckEntries = (entries: IAiAgentTraceEntry[], callId: string | undefined) => {
			if (callId) {
				checkStepsOf.set(callId, [...(checkStepsOf.get(callId) ?? []), ...entries]);
			} else {
				trace.push(...entries);
				changed();
			}
		};
		// CI-201: the reference check (no model call) of each final answer and the documents the run wrote; at most
		// REFERENCE_RECHECKS times back to work. Names from the goal, rules and card values and the tool names are not checked.
		let refChecks = 0;
		let refSentBack = 0;
		let refSaid: string | undefined;
		const refIgnored = new Set<string>([...tools.map(t => t.name), ...AGENT_TOOLS.map(t => t.id), ...codeWordsOf([input.goal, input.instructions, ...input.contextCards.map(x => x.value)].join('\n'))]);
		// CI-214 (ANYAG-0920): names and paths the run's tool results showed (ticket values, settings, listings, files) are real
		const refSeen = inJob ? seenInJob : new SeenInToolResults();
		const checkReferences = async (answerText: string, budget: IAgentToolBudget | undefined, token: CancellationToken, callId?: string): Promise<string | undefined> => {
			refSaid = undefined;
			const lookUp = deps.coding?.checkReferences;
			if (!lookUp || !c.agentTools.includes('files.read') || notReached !== undefined || token.isCancellationRequested) {
				return undefined;
			}
			const sources: IRefSource[] = [{ name: 'the final answer', text: answerText }];
			for (const [p, text] of filesAfter) {
				if (wrote.has(p) && text !== undefined && isCheckedDocument(p)) {
					sources.push({ name: shownPath(p), text });
				}
			}
			const refs = extractReferences(sources, { names: refIgnored, created: filesAfter.keys(), seen: refSeen });
			if (refs.length === 0) {
				return undefined;
			}
			const started = Date.now();
			let answers: IReferenceAnswer[] | undefined;
			try {
				answers = await lookUp(referenceQuery(refs, new Set([...filesAfter.keys(), ...commandChanged.keys()])));
			} catch {
				answers = undefined;
			}
			if (!answers) {
				return undefined;
			}
			const result = judgeReferences(refs, mergeReferenceAnswers(answers), sources.map(x => x.name));
			const n = ++refChecks;
			const canGoOn = refSentBack < REFERENCE_RECHECKS && (budget?.stepsLeft === undefined || budget.stepsLeft >= 1) && (budget?.tokensLeft === undefined || budget.tokensLeft > 0);
			const goesOn = result.missing.length > 0 && canGoOn;
			refSaid = referenceStepText(result, goesOn);
			const entries: IAiAgentTraceEntry[] = [];
			if (goesOn && !callId && turnText.trim()) {
				// the answer that was sent back stays in the steps (it is not the final answer)
				entries.push({ step: turn, kind: 'text', text: keep(turnText.trim()) });
				setTurnText('');
			}
			entries.push({ step: turn, kind: 'text', args: checkedArgs(referenceStepArgs(result, deps.coding?.context.allowedFolders ?? [])), text: keep(refSaid), durationMs: Date.now() - started, sub: { tool: REFERENCE_CHECK, model: REFERENCE_CHECK_BY, step: n } });
			input.onProgress?.(`Step ${turn} · reference check: ${referenceStepSummary(result, goesOn)}`);
			if (result.missing.length > 0 && !goesOn) {
				const note = referenceUnverifiedNotice(result);
				if (!checkNotices.includes(note)) {
					checkNotices.push(note);
					live.notices.push(note);
					entries.push({ step: turn, kind: 'notice', text: note });
				}
			}
			addCheckEntries(entries, callId);
			if (goesOn) {
				refSentBack++;
				return lang(referenceCheckMessage(result));
			}
			return undefined;
		};
		// CI-215 (ANYAG-0926): files claimed as done need a commit / diff / file change of this run's tool results, and an
		// estimate must add up (no model call; sent back at most ANSWER_ACCURACY_ROUNDS times, then a note)
		const changeEvidence = inJob ? changedInJob : new ChangeEvidence();
		let accChecks = 0;
		let accSentBack = 0;
		const checkAccuracy = (answerText: string, budget: IAgentToolBudget | undefined, callId?: string): string | undefined => {
			if (notReached !== undefined || !answerText.trim()) {
				return undefined;
			}
			const started = Date.now();
			const result = checkAnswerAccuracy(answerText, changeEvidence);
			if (!result) {
				return undefined;
			}
			const n = ++accChecks;
			const goesOn = accSentBack < ANSWER_ACCURACY_ROUNDS && (budget?.stepsLeft === undefined || budget.stepsLeft >= 1) && (budget?.tokensLeft === undefined || budget.tokensLeft > 0);
			const entries: IAiAgentTraceEntry[] = [];
			if (goesOn && !callId && turnText.trim()) {
				// the answer that was sent back stays in the steps (it is not the final answer)
				entries.push({ step: turn, kind: 'text', text: keep(turnText.trim()) });
				setTurnText('');
			}
			entries.push({ step: turn, kind: 'text', args: 'The final answer: files marked as done, against the commits, diffs and file changes of this run\'s tool results; estimates, against steps x time per step (no model call).', text: keep(accuracyStepText(result, changeEvidence, goesOn)), durationMs: Date.now() - started, sub: { tool: ANSWER_CHECK, model: REFERENCE_CHECK_BY, step: n } });
			input.onProgress?.(`Step ${turn} · answer check: ${accuracySummary(result)}`);
			if (!goesOn) {
				const note = accuracyUnverifiedNotice(result, changeEvidence);
				if (!checkNotices.includes(note)) {
					checkNotices.push(note);
					live.notices.push(note);
					entries.push({ step: turn, kind: 'notice', text: note });
				}
			}
			addCheckEntries(entries, callId);
			if (goesOn) {
				accSentBack++;
				return lang(accuracyCheckMessage(result, changeEvidence));
			}
			return undefined;
		};
		const checkText = async (answerText: string, token: CancellationToken, budget?: IAgentToolBudget, callId?: string): Promise<string | undefined> => {
			return await checkReferences(answerText, budget, token, callId) ?? checkAccuracy(answerText, budget, callId);
		};
		// UI-187 (ANYAG-0915): at most one correction round for an untrue claim
		let claimRounds = 0;
		// CI-251: what the calls really changed, and the failures that were not done again
		const evidence = new RunEvidence(isWindows);
		const did = () => ({ list: runActivityList(ownChanges, toolsUsedOfTrace(ownCalls), evidence.failures()), calls: evidence.calls() });
		const checkAnswer = async (answerText: string, budget: IAgentToolBudget | undefined, token: CancellationToken, callId?: string): Promise<IAgentAnswerReply> => {
			// CI-201: first the references (free); a run sent back for them is not judged by the model this time
			const wrong = await checkText(answerText, token, budget, callId);
			if (wrong) {
				return { retry: wrong, backToTools: true };
			}
			if (!deps.checkCompletion || notReached !== undefined || !answerText.trim() || token.isCancellationRequested) {
				return {};
			}
			// CI-252: are the items really checked, and is nothing left out? (a fresh call that does not see this answer)
			const review = await delivery.onAnswer(budget, token);
			const entries: IAiAgentTraceEntry[] = [];
			if (review.retry && !callId && turnText.trim()) {
				// the answer that was sent back stays in the steps (it is not the final answer)
				entries.push({ step: turn, kind: 'text', text: keep(turnText.trim()) });
				setTurnText('');
			}
			if (review.entry) {
				entries.push({ step: turn, kind: 'text', ...review.entry, args: checkedArgs(review.entry.args ?? ''), text: keep(review.entry.text ?? '') });
				input.onProgress?.(`Step ${turn} · review of the work (${review.entry.sub?.model})`);
				if (review.notice && !checkNotices.includes(review.notice)) {
					checkNotices.push(review.notice);
					live.notices.push(review.notice);
					entries.push({ step: turn, kind: 'notice', text: review.notice });
				}
			}
			if (entries.length) {
				addCheckEntries(entries, callId);
			}
			if (review.retry) {
				return { retry: lang(review.retry), backToTools: true, ...(review.subUsage ? { subUsage: review.subUsage } : {}) };
			}
			const checked = await checkByGoal(answerText, budget, token, callId);
			return review.subUsage ? { ...checked, subUsage: addUsage(review.subUsage, checked.subUsage) } : checked;
		};
		const checkByGoal = async (answerText: string, budget: IAgentToolBudget | undefined, token: CancellationToken, callId?: string): Promise<IAgentAnswerReply> => {
			const checkProvider = routing.providerFor('agent.check');
			const n = ++checks;
			const run = await runCompletionCheck(deps.transport, checkProvider, {
				goal: input.goal,
				rules: input.instructions,
				answer: answerText,
				did: did().list,
				...(cardLanguage ? { language: cardLanguage } : {})
			}, token);
			const subUsage: Record<string, IAgentUsage> | undefined = run.usage ? { [run.model]: run.usage } : undefined;
			// UI-187: a false-claim flag counts only when its quote is in the answer and no change backs it
			const confirmed = run.verdict ? confirmFalseClaim(run.verdict, answerText, evidence.calls()) : undefined;
			const verdict = confirmed?.verdict;
			// CI-251: a sentence that can be neither confirmed nor ruled out is never called untrue
			const unsure = !!confirmed?.unsure;
			const canGoOn = sentBack < COMPLETION_RECHECKS && (budget?.stepsLeft === undefined || budget.stepsLeft >= 1) && (budget?.tokensLeft === undefined || budget.tokensLeft > 0);
			// CI-252: after the review sent the agent back, only an untrue claim does so again (one limit for the rounds of a run)
			const goesOn = !!verdict && !verdict.done && canGoOn && (verdict.falseClaim ? claimRounds < FALSE_CLAIM_CORRECTIONS : !delivery.wentBack);
			const entries: IAiAgentTraceEntry[] = [];
			if (goesOn && !callId && turnText.trim()) {
				// the answer that was sent back stays in the steps (it is not the final answer)
				entries.push({ step: turn, kind: 'text', text: keep(turnText.trim()) });
				setTurnText('');
			}
			entries.push({ step: turn, kind: 'text', args: checkedArgs(run.request), text: keep(`${completionStepText(verdict, run.error)}${confirmed?.ignored ? `\n${FALSE_CLAIM_IGNORED}` : ''}`), ...(run.error ? { isError: true } : {}), durationMs: run.durationMs, sub: { tool: COMPLETION_CHECK, model: run.model, step: n } });
			input.onProgress?.(`Step ${turn} · completion check (${run.model})`);
			// UI-186 (ANYAG-0905): an answer that says a change was made that failed or was never made gets a notice (like
			// the CI-141 warning of tickets the run never touched)
			if (verdict?.falseClaim) {
				const warning = unsure ? unsureClaimSentence(verdict.falseClaim) : falseClaimSentence(verdict.falseClaim);
				if (!(unsure && goesOn) && !checkNotices.includes(warning)) {
					checkNotices.push(warning);
					live.notices.push(warning);
					entries.push({ step: turn, kind: 'notice', text: warning });
				}
			}
			let note: string | undefined;
			if (run.error) {
				note = completionSkippedNotice(run.error);
			} else if (verdict && !verdict.done && !goesOn && !verdict.falseClaim) {
				note = completionMissingNotice(verdict);
			}
			if (note && !checkNotices.includes(note)) {
				checkNotices.push(note);
				live.notices.push(note);
				entries.push({ step: turn, kind: 'notice', text: note });
			}
			addCheckEntries(entries, callId);
			if (goesOn) {
				sentBack++;
				if (verdict!.falseClaim) {
					claimRounds++;
				}
				return { retry: unsure ? unsureClaimMessage(verdict!.falseClaim!, languageRule || undefined) : completionContinueMessage(verdict!, false, languageRule || undefined), ...(subUsage ? { subUsage } : {}), ...(verdict?.falseClaim && !unsure ? { falseClaim: verdict.falseClaim } : {}) };
			}
			return { ...(subUsage ? { subUsage } : {}), ...(verdict?.falseClaim && !unsure ? { falseClaim: verdict.falseClaim } : {}) };
		};
		// CI-252: the review of the finished work: the run's steps with their results, against the request and its documents
		const delivery = new DeliveryCheck({
			transport: deps.transport, provider: model.provider, goal: input.goal, rules: input.instructions,
			allowedFolders: readableFolders(),
			timeline: () => live.intent, changes: () => live.changes ?? [],
			shown: producedName,
			commandFiles: () => commandChanged,
			ownFiles: () => ({ created: [...filesBefore].filter(([, text]) => text === undefined).map(([p]) => p), changed: [...filesAfter.keys()], read: [...new Set(read)] }),
			readTools: deps.coding && c.agentTools.includes('files.read') ? tools.filter(t => isCodingTool(t.name)) : [],
			// (never a permission request: what the card may not read is left out of the review)
			read: async (tool, args, token) => {
				const r = await deps.coding!.run(tool, args, token, { ...deps.coding!.context, protectedWaitMs: 0 });
				return { text: r.text, isError: r.isError };
			},
			isReadCommand: command => classifyCommand(command, isWindows).kind === 'read',
			isReadTool: tool => readOnlyTools.has(tool),
			mask: maskToolText
		});
		/** CI-190: the access refusals of this run (a folder outside the allowed ones, a permission not ticked). */
		const access = inJob ? refusedInJob : new AccessRefusalTracker();
		let accessStopped = false;
		// UI-187 (ANYAG-0915): a file range inside one already read (or the same list / search) is not run again (it is
		// when the model no longer has the earlier result in full); calls in a row that bring nothing new get a note, then the loop changes the
		// approach (CI-247, approachChange.ts)
		const fileReads = new RepeatedFileReads({ keepRecent: AGENT_LONG_RUN_STUBS.keepRecent, maxChars: AGENT_LONG_RUN_STUBS.headChars }, languageRule, asks);
		reads.add(fileReads);
		const noProgress = new NoProgressTracker(asks);
		repeats.add(noProgress);
		const invokeTool = async (call: IAgentToolCall, token: CancellationToken, budget?: IAgentToolBudget): Promise<IAgentToolOutcome> => {
			const ends = call.name === GOAL_NOT_REACHED_TOOL || call.name === SUBMIT_FINAL_ANSWER_TOOL;
			const repeat = ends ? undefined : fileReads.check(call.name, call.args, step);
			if (repeat?.kind === 'block') {
				const remind = noProgress.onResult(call.name, repeat.text, true, call.args) === 'remind';
				return { text: remind ? `${repeat.text}\n\n${lang(noProgress.note)}` : repeat.text, blocked: repeat.text, notRun: { by: 'skipped' } };
			}
			let outcome = await invokeJudged(call, token, budget);
			const said = outcome.text;
			if (!ends) {
				delivery.note(call, outcome);
				refSeen.add(outcome.text, !!outcome.isError || !!outcome.blocked, call.args);
				evidence.record({ tool: call.name, args: call.args, text: outcome.text, failed: !!outcome.isError || !!outcome.blocked, readOnly: readOnlyTools.has(call.name) || call.name === EXPLORE_TOOL || isRestoreLookup(call.name, call.args), files: outcome.changedFiles, commits: outcome.commits });
				changeEvidence.add(call.name, call.args, outcome.text, !!outcome.isError || !!outcome.blocked);
				const onlyReads = readOnlyTools.has(call.name) || isRestoreLookup(call.name, call.args);
				for (const r of onlyReads ? [fileReads] : reads) {
					r.record(call.name, call.args, outcome.text, step, !!outcome.isError || !!outcome.blocked, onlyReads);
				}
				if (outcome.realChange) {
					// CI-247: something new, also when the tool's own words are the same (an edit of the same file)
					noProgress.restart();
					repeats.forEach(r => r.changed());
				}
				// CI-247: a re-read of lost content is no repeat
				const isOther = repeat?.isSame?.(outcome.text) === false;
				const again = isOther ? undefined : repeat;
				const remind = !outcome.realChange && !(again && !again.counts) && noProgress.onResult(call.name, outcome.text, !!outcome.blocked || !!again?.counts, call.args, onlyReads) === 'remind';
				const notes = [again?.kind === 'reread' ? again.text : undefined, remind ? lang(noProgress.note) : undefined].filter((n): n is string => !!n);
				if (notes.length) {
					outcome = { ...outcome, told: notes.join('\n\n') };
				}
			} else if (!outcome.final) {
				// CI-247: a submitted answer that was not accepted brings the run no further
				noProgress.onResult(call.name, outcome.text, true);
			}
			if (ends || accessStopped) {
				return outcome;
			}
			// CI-202: with asking, a refusal is answered by the user (the run goes on); without it (no window) the old stop
			// (a note added to the text above does not hide the refusal)
			const refusal: IAccessRefusal | undefined = deps.askPermission ? undefined : parseAccessRefusal(said);
			if (access.record(turn, refusal) && !inJob) {
				// the refusals repeat, or the agent goes on after it was told to stop: the run ends (goal not reached)
				accessStopped = true;
				return { ...outcome, final: true };
			}
			return outcome;
		};
		/** CI-284: whether the other workspace of a call is known, and nothing protected is at its place. */
		const isKnownPlace = async (grant: GuardGrant, tool: string, args: Record<string, unknown>): Promise<boolean> => {
			if (!deps.protectedPlace || !(grant.kind === 'otherWorkspace' || (grant.kind === 'permission' && grant.permission === 'workspaces.read'))) {
				return false;
			}
			const other = await otherWorkspaceNamed(guardCtx, tool, args);
			const folder = other && (/^(?:\/|[A-Za-z]:[\\/])/.test(other) ? other : await deps.workspaceFolderOf?.(other));
			const real = folder && (deps.realpath ? await deps.realpath(folder) : folder);
			return !!real && !await deps.protectedPlace(real, 'read');
		};
		/**
		 * The checks of one call before it runs (CI-190 permissions, CI-203 grants asked one by one): the context it runs
		 * with, or the outcome that stops it. CI-208: also the check of a copy's ticket read.
		 */
		const guardCall = async (call: IAgentToolCall, token: CancellationToken): Promise<{ ok: true; callCtx: IAiAgentGuardContext } | { ok: false; outcome: IAgentToolOutcome }> => {
			let refused = await checkAiAgentToolCall(guardCtx, call.name, call.args);
			// the context this call runs with (CI-202: Allow once widens it for this call only)
			let callCtx = guardCtx;
			if (refused && deps.askPermission && refused === notAllowedToolText(call.name) && (isCodingTool(call.name) || call.name === RUN_COMPONENT_TOOL)) {
				// CI-202: files, commands and components check the permission the call needs themselves (from its
				// arguments: changing an existing file is "Change files") and ask the user for it
				refused = undefined;
			}
			// CI-203 (ANYAG-0879): every grant the call needs is asked one by one (a permission, "Whole workspace", this call in
			// another workspace, a workflow run it did not start); on Allow this same call runs
			const grants = refused && deps.askPermission ? await guardGrantsNeeded(guardCtx, call.name, call.args) : undefined;
			if (refused && grants && deps.askPermission) {
				const who = `AI Agent "${input.cardLabel || 'AI Agent'}"`;
				// (a folder of its own workspace given as the workspace is not called a workspace in the request either)
				const args = await withRealWorkspace(guardCtx, call.name, call.args);
				const other = await otherWorkspaceNamed(guardCtx, call.name, args);
				const otherWorkspace = other ? await deps.workspaceWords?.(other) ?? `the ${other.startsWith('/') ? 'folder' : 'workspace'} ${other}` : undefined;
				for (const grant of grants) {
					const request = guardGrantRequest(grant, { id: generateUuid(), key: input.cardKey, who, tool: call.name, args, error: refused, workspace: input.workspace?.code, ...(otherWorkspace ? { otherWorkspace } : {}) });
					const a = await askOnCard({ ...request, ...(await isKnownPlace(grant, call.name, args) ? { knownPlace: true } : {}) }, token, call.why, turn, placeOf.get(call.id), grant);
					if (!isAllowAnswer(a)) {
						return { ok: false, outcome: refusedRun(request, a) };
					}
					if (a.answer === 'always' && (grant.kind === 'permission' || grant.kind === 'scope')) {
						await deps.persistGrant?.(request);
						guardCtx = withGuardGrant(guardCtx, grant);
					}
					callCtx = withGuardGrant(callCtx, grant);
				}
				refused = await checkAiAgentToolCall(callCtx, call.name, call.args);
			}
			if (refused) {
				// CI-190: a tool whose permission is not ticked: what is missing, where to tick it, and to stop
				const perm = refused === notAllowedToolText(call.name) ? permissionsOfTool(call.name)[0] : undefined;
				const text = perm ? refusalResultFor({ whereToAdd: CARD_PERMISSIONS_WHERE, refusalAdvice: CARD_REFUSAL_ADVICE }, { kind: 'permission', missing: perm.id, label: perm.label, whereToAdd: CARD_PERMISSIONS_WHERE, error: refused }) : refused;
				// CI-246: something the card's settings could allow, or a fixed rule (deleting its own ticket, running itself ...)
				const by = perm || (await guardGrantsNeeded(callCtx, call.name, call.args))?.length ? 'setting' : 'rule';
				return { ok: false, outcome: { text, blocked: refused, isError: true, notRun: { by } } };
			}
			return { ok: true, callCtx };
		};
		const readCopyFile = async (path: string, token: CancellationToken, id: string): Promise<CopyRead> => {
			const r = await runCoding({ id, name: READ_FILE_TOOL, args: { path, whole_text: true } }, token);
			try {
				const j = JSON.parse(r.text);
				return j.success === true && typeof j.text === 'string' ? { text: j.text } : { error: String(j.error ?? 'not read') };
			} catch {
				return { error: r.text.slice(0, 300) };
			}
		};
		/**
		 * CI-208 (ANYAG-0892): {"copy": ...} values of a tool that writes text are pasted verbatim, each source read with this
		 * card's own rules (a file: Read files and its folders, asked for when missing; a ticket: the checks of
		 * anyagent_get_ticket_data, other workspaces asked for); a long retyped text the AI saw is replaced by the exact text.
		 */
		const prepareCopy = async (call: IAgentToolCall, token: CancellationToken): Promise<{ ok: true; call: IAgentToolCall; notes: readonly string[] } | { ok: false; outcome: IAgentToolOutcome }> => {
			if (!writesText(call.name)) {
				return { ok: true, call, notes: [] };
			}
			let n = 0;
			const prepared = await prepareCopyArgs(call.args, {
				read: async src => {
					const id = `${call.id}/copy${++n}`;
					if (src.kind === 'file') {
						return readCopyFile(src.path, token, id);
					}
					if (src.kind === 'chat_message') {
						// a card run has one message: its task (the goal and the card values it was given)
						return chatMessageText([{ role: 'user', content: baseUserMessage }], src.message);
					}
					const readArgs = withOwnWorkspace(guardCtx, GET_TICKET_DATA_TOOL, await withRealWorkspace(guardCtx, GET_TICKET_DATA_TOOL, { ticket_id: src.ticket_id, ...(src.workspace_id ? { workspace_id: src.workspace_id } : {}) }), schemaProps.get(GET_TICKET_DATA_TOOL) ?? ['workspace_id', 'ticket_id']);
					const g = await guardCall({ id, name: GET_TICKET_DATA_TOOL, args: readArgs }, token);
					if (!g.ok) {
						let why = g.outcome.text;
						try { why = String(JSON.parse(why).error ?? why); } catch { /* plain text */ }
						return { error: `this card may not read ticket ${src.ticket_id}: ${why}` };
					}
					if (!deps.copySources) {
						return { error: 'tickets cannot be copied from here' };
					}
					const ws = typeof readArgs.workspace_id === 'string' ? readArgs.workspace_id : undefined;
					return deps.copySources.read({ ...src, ...(ws ? { workspace_id: ws } : {}) });
				},
				seen: async () => {
					const out: ICopySeenText[] = [];
					const own = input.ticket?.id;
					if (own) {
						out.push({ label: 'this card\'s Goal', text: input.goal, copy: { ticket_id: own, card: input.cardLabel, setting: 'goal' } });
						if (input.instructions) {
							out.push({ label: 'this card\'s Rules', text: input.instructions, copy: { ticket_id: own, card: input.cardLabel, setting: 'rules' } });
						}
						for (const c of input.contextCards) {
							out.push({ label: `the card value "${c.label}"`, text: c.value, copy: { ticket_id: own, field: c.label } });
						}
					}
					for (const path of new Set(read)) {
						const r = await readCopyFile(path, token, `${call.id}/seen`);
						if (!isCopyError(r)) {
							out.push({ label: `the file "${path}"`, text: r.text, copy: { file: path } });
						}
					}
					return out;
				}
			});
			if (isCopyError(prepared)) {
				return { ok: false, outcome: { text: JSON.stringify({ success: false, error: prepared.error }), isError: true } };
			}
			const said = [...(prepared.copied.length ? [`Copied ${copiedWords(prepared.copied)}`] : []), ...prepared.replaced.map(r => `Replaced a retyped text at ${r.at} with an exact copy of ${r.label} (${r.chars} characters)`)];
			if (said.length) {
				const note = `${said.join('. ')}.`;
				live.notices.push(note);
				trace.push({ step: turn, kind: 'notice', text: note });
				changed();
			}
			return { ok: true, call: { ...call, args: prepared.args }, notes: prepared.notes };
		};
		/** CI-264: runs a call and says whether it touches a protected location. */
		const invokeJudged = async (call: IAgentToolCall, token: CancellationToken, budget?: IAgentToolBudget): Promise<IAgentToolOutcome> => {
			const o = await invokeToolOnce(call, token, budget);
			if (!input.protection || o.protected !== undefined || call.name === GOAL_NOT_REACHED_TOOL || call.name === SUBMIT_FINAL_ANSWER_TOOL) {
				return o;
			}
			return { ...o, protected: await judge(call, sentParameters.get(call.id) ?? call.args, o.text, !!o.blocked || !!o.notRun) };
		};
		/** CI-310: a call of a tool of an MCP server: it asks on the card (also when "Use MCP tools" is not ticked). */
		const runMcp = async (call: IAgentToolCall, token: CancellationToken): Promise<IAgentToolOutcome> => {
			if (!deps.mcp || !mcp) {
				return { text: notAllowedToolText(call.name), blocked: notAllowedToolText(call.name), isError: true, notRun: { by: 'setting' } };
			}
			sentParameters.set(call.id, call.args);
			const who = `AI Agent "${input.cardLabel || 'AI Agent'}"`;
			const grant: GuardGrant = { kind: 'permission', permission: MCP_USE_PERMISSION };
			return deps.mcp.run({
				set: mcp, name: call.name, args: call.args, token, asker: 'card', key: input.cardKey, who, why: call.why,
				...(deps.askPermission ? { ask: request => askOnCard(request, token, call.why, turn, placeOf.get(call.id), request.kind === 'permission' ? grant : undefined) } : {}),
				...(guardCtx.permissions.includes(MCP_USE_PERMISSION) ? {} : {
					unticked: {
						request: () => guardGrantRequest(grant, { id: generateUuid(), key: input.cardKey, who, tool: call.name, args: call.args, error: '' }),
						allowed: async request => { await deps.persistGrant?.(request); guardCtx = withGuardGrant(guardCtx, grant); }
					}
				})
			});
		};
		/** CI-322: a step on a web page: it asks on the card for what webRisk.ts names, and for a card without "Use web pages". */
		const runWeb = async (call: IAgentToolCall, token: CancellationToken): Promise<IAgentToolOutcome> => {
			if (!web) {
				return { text: notAllowedToolText(call.name), blocked: notAllowedToolText(call.name), isError: true, notRun: { by: 'setting' } };
			}
			sentParameters.set(call.id, call.args);
			const who = `AI Agent "${input.cardLabel || 'AI Agent'}"`;
			const grant: GuardGrant = { kind: 'permission', permission: WEB_USE_PERMISSION };
			const r = await web.run({
				key: input.cardKey, name: call.name, args: call.args, token, asker: 'card', who, userWords: baseUserMessage, ticked: guardCtx.permissions.includes(WEB_USE_PERMISSION),
				...(deps.askPermission ? { ask: request => askOnCard(request, token, call.why, turn, placeOf.get(call.id), request.kind === 'permission' ? grant : undefined) } : {}),
				unticked: {
					request: () => guardGrantRequest(grant, { id: generateUuid(), key: input.cardKey, who, tool: call.name, args: call.args, error: '' }),
					allowed: async (request, answer) => {
						if (answer.answer !== 'once') {
							await deps.persistGrant?.(request);
							guardCtx = withGuardGrant(guardCtx, grant);
						}
					}
				}
			});
			if (r.secret && call.args.text !== undefined) {
				sentParameters.set(call.id, { ...call.args, text: '(not kept)' });
			}
			return { text: r.text, ...(r.isError ? { isError: true } : {}), ...(r.notRun ? { notRun: r.notRun } : {}) };
		};
		const invokeToolOnce = async (call: IAgentToolCall, token: CancellationToken, budget?: IAgentToolBudget): Promise<IAgentToolOutcome> => {
			// CI-284: how the repositories are set up is noted before the first call
			await pushRules?.start();
			if (json && call.name === SUBMIT_FINAL_ANSWER_TOOL) {
				if (!Object.prototype.hasOwnProperty.call(call.args, 'answer')) {
					schemaProblem = 'the call has no "answer"';
					return { text: `Not accepted: call ${SUBMIT_FINAL_ANSWER_TOOL} with {"answer": <your JSON answer>}.`, isError: true };
				}
				const problem = acceptJson(call.args.answer);
				if (problem) {
					return { text: `Not accepted: the answer does not match the JSON Schema: ${problem}. Fix it and call ${SUBMIT_FINAL_ANSWER_TOOL} again.`, isError: true };
				}
				if (inJob) {
					return { text: 'Answer accepted.', final: true };
				}
				// CI-196: the format is right; is the work done (by meaning)?
				const check = await checkAnswer(JSON.stringify(call.args.answer, null, 2), budget, token, call.id);
				if (check.retry) {
					jsonAnswer = undefined;
					return { text: `The answer's format is right, but the work is not done. ${check.retry} Then call ${SUBMIT_FINAL_ANSWER_TOOL} again.`, isError: true, ...(check.subUsage ? { subUsage: check.subUsage } : {}) };
				}
				return { text: 'Answer accepted.', final: true, ...(check.subUsage ? { subUsage: check.subUsage } : {}) };
			}
			if (call.name === GOAL_NOT_REACHED_TOOL) {
				notReached = typeof call.args.reason === 'string' && call.args.reason.trim() ? call.args.reason.trim() : 'no reason was given';
				return { text: 'Noted: the card will show that the goal was not reached.', final: true };
			}
			if (call.name === RESTORE_POINTS_TOOL) {
				// CI-259: it checks the permission and each path itself, like an edit
				return runCoding(call, token);
			}
			if (call.name === READ_SKILL_TOOL && input.skills) {
				return input.skills.read(call.args);
			}
			if (isMcpToolName(call.name)) {
				return runMcp(call, token);
			}
			if (isWebTool(call.name)) {
				return runWeb(call, token);
			}
			const g = await guardCall(call, token);
			if (!g.ok) {
				return g.outcome;
			}
			const callCtx = g.callCtx;
			const prepared = await prepareCopy(call, token);
			if (!prepared.ok) {
				return prepared.outcome;
			}
			call = prepared.call;
			const copyNotes = prepared.notes;
			if (call.name === EXPLORE_TOOL) {
				// CI-193: a helper on the Fast model looks it up with this card's own read tools (each of its calls goes
				// through the same checks as the card's own calls, so it can never do more than the card)
				if (!tools.some(t => t.name === EXPLORE_TOOL)) {
					return { text: JSON.stringify({ success: false, error: `${EXPLORE_TOOL} is not available in this run. Look it up yourself with your read tools.` }), isError: true };
				}
				sentParameters.set(call.id, call.args);
				const run = await runExplore({
					transport: deps.transport,
					provider: routing.providerFor('agent.explore'),
					tools: exploreTools,
					allowedFolders: readableFolders(),
					guard: exploreGuard,
					invoke: (sub, t) => {
						const id = `${call.id}/${sub.id}`;
						byHelper.add(id);
						return invokeJudged({ ...sub, id }, t);
					},
					onStep: s => input.onProgress?.(`Step ${turn} · ${EXPLORE_TOOL} (${s.model}) · ${s.tool ?? 'answer'}`)
				}, call.args, token, budget);
				exploreSteps.set(call.id, run.steps);
				return { ...run.outcome, text: maskToolText(run.outcome.text) };
			}
			if (isCodingTool(call.name) || isComponentTool(call.name) || isProjectMapTool(call.name)) {
				// CI-188: files and commands run with this card's allowed folders; CI-189: components too
				const out = await runCoding(call, token);
				return copyNotes.length ? { ...out, text: withCopyNotes(out.text, copyNotes) } : out;
			}
			const callArgs = call.args;
			// CI-167: its own workspace when the model left it out (without "Use other workspaces")
			let parameters = withOwnWorkspace(callCtx, call.name, await withRealWorkspace(callCtx, call.name, callArgs), schemaProps.get(call.name) ?? []);
			if (call.name === 'anyagent_resume_workflow_step') {
				// CI-145: a button press is written to the Work Log as this agent's
				parameters = { ...parameters, [AI_CALLER_PARAM]: `AI Agent "${input.cardLabel || 'AI Agent'}"` };
			}
			// CI-164: anyagent_edit_workflow adds missing Inputs to templates only with the "Change templates" permission
			parameters = withAiAgentTemplatePermission(call.name, parameters, callCtx.permissions.includes('templates.change'));
			if (isTemplateChangeTool(call.name)) {
				// CI-141: templates of its own workspace; the designer is not opened during a run
				parameters = { ...parameters, ...(parameters.workspace_id === undefined && input.workspace?.code ? { workspace_id: input.workspace.code } : {}), ...(call.name === 'anyagent_generate_custom_module' && parameters.auto_open === undefined ? { auto_open: false } : {}) };
			}
			try {
				sentParameters.set(call.id, parameters);
				const who = `AI Agent "${input.cardLabel || 'AI Agent'}"`;
				// CI-203 (B5): an AI-written Shell script in a ticket this agent runs asks a person's Confirm on the card
				const askShell = deps.askPermission ? async (shell: IShellConfirmAsk) => askOnCard(buildShellConfirmRequest({ id: generateUuid(), key: input.cardKey, asker: 'card', who, tool: call.name, shell }), token, call.why, turn, placeOf.get(call.id)) : undefined;
				const invokeOnce = (args: Record<string, unknown>) => withUserWords(args, input.userWords ?? [], async params => {
					// (its own id: another card at work can have a call with the same one, and the limit of a call is found by it)
					const invocation = { callId: generateUuid(), toolId: call.name, parameters: params, context: undefined };
					return toolResultText(await (deps.invokeWithCallChain?.(call.name, params, token, askShell) ?? runNoting(deps.coding?.context.limit, limit => limitsOfToolCalls.during(invocation.callId, limit, () => deps.tools.invokeTool(invocation, async t => Math.ceil(t.length / 4), token)))));
				});
				// CI-203 (D3 / D5): a tool that needs the user's OK (unlock a canvas, high-risk card permissions) asks on the card
				// and the same call goes on
				const invokeAsking = (params: Record<string, unknown>) => deps.askPermission ? runAskingToolApproval({
					args: params, run: invokeOnce,
					ask: async need => {
						const request = toolApprovalRequest(need, { id: generateUuid(), key: input.cardKey, asker: 'card', who, tool: call.name, args: params });
						const a = await askOnCard(request, token, call.why, turn, placeOf.get(call.id));
						return a.answer === 'timeout' ? { refused: refusedRun(request, a) } : a.answer === 'cancelled' ? 'cancelled' : isAllowAnswer(a) ? 'allow' : 'deny';
					}
				}) : invokeOnce(params);
				const coding = deps.coding;
				// CI-204 (ANYAG-0880): files to attach only from the folders this card may use; outside: ask (Allow once / add
				// the folder / Don't allow), then the same call
				const ran: IAskingRun = coding?.checkAttachments && deps.askPermission && attachmentPathsOf(call.name, parameters).length > 0 ? await runAskingPermission({
					tool: call.name, args: parameters,
					context: () => coding.context,
					run: async ctx => (await coding.checkAttachments!(call.name, parameters, ctx)) ?? invokeAsking(parameters),
					parse: parseAccessRefusal,
					// the file's own folder is offered (not a wider project folder)
					request: async refusal => refusal.kind === 'folder' ? buildPermissionRequest({ id: generateUuid(), key: input.cardKey, asker: 'card', who, refusal, tool: call.name, args: parameters }) : undefined,
					// CI-216: a file to attach in a protected location asks with the identity check
					special: async result => requestForAsk(result as Partial<ICodingToolRun> & { text: string }, { id: generateUuid(), key: input.cardKey, asker: 'card', who, tool: call.name, args: parameters, why: call.why, protectedWaitMs: coding.context.protectedWaitMs }),
					confirm: async (request, a) => coding.confirmAnswer ? coding.confirmAnswer(request, a, who) : request.kind !== 'protected',
					ask: request => askOnCard(request, token, call.why, turn, placeOf.get(call.id)),
					onAnswer: request => {
						if (request.kind === 'protected') {
							askedProtected.add(call.id);
						}
					},
					persist: async request => { await deps.persistGrant?.(request); }
				}) : await invokeAsking(parameters);
				const { text, isError, notRun } = ran;
				for (const id of ticketIdsInText(`${JSON.stringify(parameters)}\n${text}`)) {
					touchedIds.add(id.toUpperCase());
				}
				let produced: ReturnType<typeof producedBy> = {};
				if (!isError) {
					// CI-141: "What the agent changed" comes only from calls that ran and succeeded
					const found = changesFromToolResult(call.name, parameters, text);
					if (found.length > 0) {
						change(list => mergeAiAgentChanges(list, found));
					}
					// CI-249: ticket and template changes count like file changes
					const ran = found.filter(f => f.kind === 'ran' && f.open === 'ticket');
					produced = producedBy(recordChanges(call.name, parameters, text), ran.length && ran.every(f => f.what?.startsWith('succeeded')) ? `ticket ${ran.map(f => f.id).join(', ')} ran` : undefined);
					if (call.name === 'anyagent_execute_workflow') {
						found.forEach(f => startedWorkflowRunIds.add(f.id));
					} else if (call.name === 'anyagent_run_ticket') {
						// CI-144: a workflow ticket's run (its runId) was started by this agent too
						// CI-278: also the inner run (a Sub-Workflow) whose button waits
						runIdsOfToolResult(text).forEach(id => startedWorkflowRunIds.add(id));
					} else if (call.name === 'anyagent_get_workflow_state') {
						const ids = runIdsOfToolResult(text);
						if (startedWorkflowRunIds.has(ids[0])) {
							ids.forEach(id => startedWorkflowRunIds.add(id));
						}
					}
				}
				return { text: withCopyNotes(maskToolText(text), copyNotes), isError, ...(notRun ? { notRun } : {}), ...produced };
			} catch (err) {
				return { text: `Tool execution error: ${maskToolText(err instanceof Error ? err.message : String(err))}`, isError: true };
			}
		};
		/** The check of an answer without a tool call (CI-141, CI-196). */
		const answerReply = async (text: string, budget: IAgentToolBudget, token: CancellationToken): Promise<IAgentAnswerReply> => {
			if (!json) {
				// CI-196: a text answer: judged by meaning against the goal
				return checkAnswer(text, budget, token);
			}
			if (jsonAnswer) {
				return {};
			}
			// CI-196: a JSON card that ended with text instead of submit_final_answer is sent back to submit it
			const parsed = parseJsonAnswer(text);
			const problem = parsed.error ?? acceptJson(parsed.value);
			if (parsed.error) {
				schemaProblem = text.trim() ? parsed.error : 'no answer was given';
			}
			if (problem !== undefined) {
				return { retry: lang(jsonResubmitMessage(text.trim() ? problem : 'you gave no answer', c.agentAnswerSchema)) };
			}
			const check = await checkAnswer(JSON.stringify(parsed.value, null, 2), budget, token);
			if (check.retry) {
				jsonAnswer = undefined;
			}
			return check;
		};
		return {
			name, role, invokeTool,
			// CI-217: calls the user ran again after "Allow access…" (as normal tool calls and results)
			takeToolExchanges: () => exchanges.splice(0),
			// CI-247: the calls only repeat what the agent already has: the loop changes the approach and goes on
			noProgress: {
				repeated: () => noProgress.repeated,
				restart: () => { noProgress.restart(); fileReads.approachChanged(); },
				repeating: () => noProgress.repeatsInARow > 0,
				asks,
				isSpent: () => noProgress.isSpent,
				bind: holds => { fileReads.bind(holds); noProgress.bind(holds); conversation = ++conversations; }
			},
			// UI-190: the loop asked the agent to fix a wrong change first: the answer it had written stays in the steps
			onAnswerSentBack: () => {
				if (turnText.trim()) {
					trace.push({ step: turn, kind: 'text', text: keep(turnText.trim()) });
					setTurnText('');
					changed();
				}
			},
			delivery: () => delivery.result,
			onAnswer: async (text: string, budget: IAgentToolBudget, token: CancellationToken): Promise<IAgentAnswerReply> => {
				const reply = await answerReply(text, budget, token);
				if (reply.retry !== undefined) {
					noProgress.onResult('your answer, which was not accepted', '', true);
				}
				return reply;
			},
			onEvent: (e, place) => {
				answers = !place || !!place.answers;
				here = place;
				if (e.kind === 'step_start') {
					step = e.step;
					turn = beside ? turns : ++turns;
				} else if (e.kind === 'tool_call' && place) {
					placeOf.set(e.call.id, place);
				}
				if (e.kind === 'tool_call') {
					openCalls.set(e.call.id, { no: place?.no, tool: e.call.name, args: e.call.args });
				} else if (e.kind === 'tool_result') {
					if (e.outcome.protected && place?.no !== undefined) {
						protectedCalls.add(place.no);
					}
					openCalls.delete(e.call.id);
				}
				if (e.kind !== 'tool_call' || beside) {
					log(r => r.event(inRun(e), e.kind === 'tool_result' ? sentParameters.get(e.call.id) : undefined, place));
				}
				if (beside && e.kind === 'notice') {
					log(r => r.note(e.text, place));
				}
				if (beside && ['thinking', 'reply_dropped', 'tool_call', 'tool_result', 'notice'].includes(e.kind)) {
					// (what they look up is in the log; what they found is an event of the job)
					return;
				}
				switch (e.kind) {
					case 'step_start':
						setTurnText('');
						if (!beside) {
							live.step = turn;
							input.onProgress?.(`Step ${turn}${c.agentMaxSteps ? ` of ${c.agentMaxSteps}` : ''}${place?.task ? ` · ${place.step ?? place.task}` : ''}`);
						}
						break;
					case 'reply_dropped':
						setTurnText(e.kept ?? '');
						thinking.delete(turn);
						break;
					case 'text_delta':
						setTurnText(turnText + e.text);
						break;
					case 'thinking':
						thinking.set(turn, (thinking.get(turn) ?? '') + e.text);
						return;
					case 'tool_call': {
						const thought = thinking.get(turn);
						if (thought && thought.trim()) {
							trace.push({ step: turn, kind: 'thinking', text: keep(thought.trim()) });
							thinking.delete(turn);
						}
						if (turnText.trim()) {
							trace.push({ step: turn, kind: 'text', text: keep(turnText.trim()) });
							setTurnText('');
						}
						// (what it thought and said comes before the call)
						log(r => { r.sync(trace, place); r.event(inRun(e), undefined, place); });
						input.onProgress?.(`Step ${turn}${c.agentMaxSteps ? ` of ${c.agentMaxSteps}` : ''} · ${e.call.name}`);
						break;
					}
					case 'tool_result':
						live.toolCalls++;
						if (e.call.name === TOOL_HELP_TOOL || e.call.argsProblem) {
							// CI-247: these calls never reach invokeTool, but they can repeat for ever too
							noProgress.onResult(e.call.name, e.outcome.text, !!e.call.argsProblem, e.call.argsProblem ? undefined : e.call.args);
						}
						ownCalls.push({
							step: turn,
							// CI-246: a call the user (or no answer) stopped was not run either
							kind: e.outcome.blocked || e.outcome.notRun ? 'blocked' : 'tool',
							tool: e.call.name,
							// CI-175: arguments that were not valid JSON: what the AI sent (the call was not run)
							args: e.outcome.protected ? PROTECTED_NOT_RECORDED : keep(maskToolText(e.call.argsProblem ? e.call.argsProblem.raw : JSON.stringify(sentParameters.get(e.call.id) ?? e.call.args))),
							text: e.outcome.protected ? PROTECTED_NOT_RECORDED : keep(e.call.argsProblem ? `${toolArgsProblemSummary(e.call.argsProblem)}, so the tool was not run.\nOriginal error: ${e.call.argsProblem.parserError}` : (e.outcome.blocked ?? e.outcome.text)),
							...(e.outcome.isError && !e.outcome.blocked && !e.outcome.notRun ? { isError: true } : {}),
							...(e.outcome.notRun ? { notRun: e.outcome.notRun } : {}),
							durationMs: e.durationMs
						});
						trace.push(ownCalls.at(-1)!);
						// CI-193: the helper's own steps, nested under its call (each with the model that made it)
						for (const s of exploreSteps.get(e.call.id) ?? []) {
							trace.push({ step: turn, kind: s.kind, ...(s.tool ? { tool: s.tool } : {}), ...(s.args !== undefined ? { args: s.protected ? PROTECTED_NOT_RECORDED : keep(maskToolText(s.args)) } : {}), ...(s.text !== undefined ? { text: s.protected ? PROTECTED_NOT_RECORDED : keep(maskToolText(s.text)) } : {}), ...(s.isError ? { isError: true } : {}), ...(s.durationMs !== undefined ? { durationMs: s.durationMs } : {}), sub: { tool: EXPLORE_TOOL, model: s.model, step: s.step } });
						}
						exploreSteps.delete(e.call.id);
						// CI-196: the completion check of a submitted answer
						trace.push(...(checkStepsOf.get(e.call.id) ?? []));
						checkStepsOf.delete(e.call.id);
						placeOf.delete(e.call.id);
						break;
					case 'notice':
						live.notices.push(e.text);
						trace.push({ step: turn, kind: 'notice', text: e.text });
						break;
					case 'reach': {
						const over = e.reach.state === 'reached' || e.reach.state === 'gave_up';
						live.reach = over ? undefined : e.reach;
						if (over) {
							// (its replies may break off again and again: one line for the same step, it says how many tries it were)
							trace.splice(trace.at(-1) === reachNotice && reachNotice?.step === Math.max(1, turn) ? trace.length - 1 : trace.length, 1, reachNotice = { step: Math.max(1, turn), kind: 'notice', text: `${reachStepText(e.reach, Date.now())}\nOriginal error: ${e.reach.error}` });
						}
						input.onProgress?.(over ? `Step ${Math.max(1, turn)}` : reachStatusText(e.reach, Date.now()));
						break;
					}
					case 'usage':
						// (a loop's own total is only a part of the run's)
						live.tokens += e.usage.input + e.usage.output;
						live.cached = (live.cached ?? 0) + (e.usage.cached ?? 0) || undefined;
						break;
					case 'intent':
						// UI-188: the plan and its timeline (the card's run view draws it)
						live.intent = e.timeline;
						break;
				}
				changed();
			},
			checkText, textChecked: () => refSaid, did,
			filesRead: () => [...new Set([...read].reverse())],
			end: () => {
				ended = true;
				reads.delete(fileReads);
				repeats.delete(noProgress);
				return { notReached, jsonAnswer, schemaProblem, access, accessStopped };
			}
		};
	};
	return {
		c, model, json, allowed, tools, toolGroups, routing, restore, withPoints, systemPrompt, baseUserMessage, userMessage, cardLanguage, languageRule, round, startLine,
		protection, trace, changed, firstFolder, outsideReads, decidedAlone, notAllowed, notAllowedAt, wordsUsage, checkNotices, touchedIds, log, lastThinking, makeWorker,
		shared, refusedInJob, watchedFiles, readQuietly, filesPutBack, protectedCalls, onlyReads: (tool: string) => readOnlyTools.has(tool)
	};
}

/** What all conversations of a run share, see openCardRun. */
export type ICardRun = Exclude<Awaited<ReturnType<typeof openCardRun>>, { readonly failed: IAiAgentRunRecord }>;

/**
 * Runs the card. Never throws: a problem is a record with `stopReason` other than `done` and an `error` (the caller
 * fails the card with it).
 */
export async function runAiAgentCard(deps: IAiAgentCardDeps, input: IAiAgentCardRunInput): Promise<IAiAgentRunRecord> {
	const startedAt = Date.now();
	const startProblem = aiAgentStartProblem(input.cardKey, aiAgentLiveRuns.running(), input.agentFramesOnChain);
	if (startProblem) {
		return emptyRecord('error', startProblem, startedAt);
	}
	if (!input.goal.trim()) {
		// CI-152: the card shows this result (not the one of an earlier run)
		const noGoal = emptyRecord('error', 'The AI Agent has no goal. Write what it should do in "Goal".', startedAt);
		aiAgentLiveRuns.ended(input.cardKey, noGoal);
		return noGoal;
	}
	const cts = new CancellationTokenSource(input.token);
	const live = aiAgentLiveRuns.start(input.cardKey, input.config.agentMaxSteps ?? 0, cts);
	let record: IAiAgentRunRecord | undefined;
	let logged: ((f: (r: AiAgentRunRecorder) => void) => void) | undefined;
	let lastThinking: (() => string | undefined) | undefined;
	try {
		const run = await openCardRun(deps, input, live, startedAt);
		if (run.failed) {
			record = run.failed;
			return record;
		}
		const {
			c, model, json, allowed, tools, toolGroups, routing, restore, withPoints, systemPrompt, baseUserMessage, userMessage, cardLanguage, languageRule, round, startLine,
			protection, trace, changed, firstFolder, outsideReads, decidedAlone, notAllowed, notAllowedAt, wordsUsage, checkNotices, touchedIds, protectedCalls
		} = run;
		logged = run.log;
		lastThinking = run.lastThinking;
		// CI-247, AI-98: when the steps are folded into notes: the same for every model unless the card says when, but the user's own server may say that it can read less
		const { tokens: contextTokens, says } = contextSizeOf(model.provider, isOwnServerKey(model.credential) ? await serverContextTokens(deps.transport, model.provider, cts.token) : undefined, c.agentContextTokens);
		run.log(r => r.note(says));
		/** AI-07: Continue finds the job in the log: a run of a second had ended before its first lines were written and the log had a name. */
		const logNamed = async () => input.runLog?.name?.() ? undefined : input.runLog?.flush?.();
		// (how the agent talks to the engine is nothing it did for the user)
		const whatItDid = () => whatWasDone(trace.filter(t => !t.tool || !ENGINE_TOOLS.has(t.tool)), live.changes, firstFolder);
		/** CI-248: the progress is saved while the run goes on, so a crash or restart does not lose it. */
		const savedNow = (state: () => { readonly steps: number; readonly toolCalls: number; readonly usage: IAgentUsage; readonly progress: IAgentLoopProgress; readonly job?: IJobRef; readonly tasks?: Readonly<Record<string, string>> }) => input.onStepDone?.(async () => {
			await logNamed();
			const s = state();
			const done = whatItDid();
			const totals: IAiAgentRoundTotals = { steps: s.steps, toolCalls: s.toolCalls, input: s.usage.input, output: s.usage.output, cached: s.usage.cached ?? 0, durationMs: Date.now() - startedAt };
			const progress = withPoints(buildAiAgentProgress({ loop: s.progress, partialAnswer: '', whatWasDone: done, rounds: round, totals: input.resume ? addTotals(input.resume.totals, totals) : totals, apiKey: model.provider.apiKey, earlier: input.resume, job: s.job, tasks: s.tasks }));
			const saved: IAiAgentRunInProgress = { version: 1, startedAt: new Date(startedAt).toISOString(), savedAt: progress.savedAt, steps: s.steps, toolCalls: s.toolCalls, model: model.provider.model, provider: model.provider.providerId, whatWasDone: maskSecretsInTextForWeb(redactSecret(done, model.provider.apiKey)), progress };
			return mapRecordTexts(saved, await protection.masker());
		});
		// AI-07: the agent engine does the work. The way before it stays until both were compared on real work (test builds only).
		const oneLoop = deps.oneLoop || !!processEnv['VSCODE_DEV'] && processEnv[ANYAGENT_AUTOTEST_AGENT_ENGINE_ENV] === 'old';
		const job = oneLoop ? undefined : await runCardJob(deps, input, live, run, { contextTokens, before: await earlierJob(input), saved: now => savedNow(now) }, cts.token);
		const inOneLoop = async (): Promise<{ readonly result: IAgentLoopResult; readonly end: ICardWorkerEnd }> => {
			const worker = run.makeWorker('', 'executor');
			const result = await runAgentLoop(deps.transport, {
				provider: model.provider,
				systemPrompt,
				userMessage,
				tools,
				toolGroups,
				effort: strengthOf(c.agentEffort),
				// CI-191: a limit set to No limit is not passed (the run goes on until done, Stop or an error)
				// UI-212: a model that restarts does not fail the run: it waits and tries again
				reach: CARD_REACH,
				maxSteps: c.agentMaxSteps ?? Number.POSITIVE_INFINITY,
				timeLimitMs: c.agentTimeLimitSec ? c.agentTimeLimitSec * 1000 : undefined,
				maxTotalTokens: c.agentMaxTokens,
				toolResultLimit: AI_AGENT_TOOL_RESULT_LIMIT,
				// UI-187: the wrap-up, tools-off and nudge messages name the answer language (from the Goal and Rules)
				...(languageRule ? { languageRule } : {}),
				// UI-188: the items the Goal asks for and their order first; every tool call says its item, why and the last verdict
				// CI-247: Continue goes on with the plan of the earlier round
				intent: { request: input.goal, rules: input.instructions, ...(input.resume?.plan ? { resume: input.resume.plan } : {}) },
				endTools: [SUBMIT_FINAL_ANSWER_TOOL, GOAL_NOT_REACHED_TOOL],
				// CI-191: older tool results become stubs (in batches, so the provider cache keeps hitting), a long
				// conversation is folded into notes, and close to a limit the AI is told to deliver what it has
				longRun: { stubs: AGENT_LONG_RUN_STUBS, foldAtChars: AGENT_FOLD_AT_CHARS, ...(contextTokens ? { contextTokens } : {}), wrapUp: AGENT_WRAP_UP, baseUserMessage, ...(input.resume?.notes ? { priorNotes: input.resume.notes } : {}) },
				// CI-193: the run's own notes are written by the Fast model; several explore calls of a step run together
				...(routing.active ? { parallelTools: [EXPLORE_TOOL], maxParallel: EXPLORE_MAX_PARALLEL } : {})
			}, {
				invokeTool: worker.invokeTool,
				takeToolExchanges: worker.takeToolExchanges,
				noProgress: worker.noProgress,
				// CI-259: a restore point after each finished item; the reminder when the task asks for commits
				...(restore ? { onItemFinished: async (item: string) => restore.keep((await protection.masker())(item)), ...(allowed.has(RUN_COMMAND_TOOL) ? { notCommitted: () => restore.notCommitted() } : {}) } : {}),
				// CI-248: the progress is saved while the run goes on, so a crash or restart does not lose it
				// CI-264: without what came from protected locations
				...(input.protection ? { maskSaved: (text: string) => protection.maskSeen(text) } : {}),
				onStepDone: input.onStepDone ? state => savedNow(state) : undefined,
				onAnswerSentBack: worker.onAnswerSentBack,
				delivery: worker.delivery,
				onAnswer: worker.onAnswer,
				onEvent: worker.onEvent
			}, cts.token);
			return { result, end: worker.end() };
		};
		const { result, end } = job ? { result: job.result as IAgentLoopResult, end: { notReached: job.result.notReached, ...(job.result.answer !== undefined ? { jsonAnswer: { value: job.result.answer } } : {}), schemaProblem: job.schemaProblem, access: run.refusedInJob, accessStopped: false } } : await inOneLoop();
		const { notReached, jsonAnswer, schemaProblem, access, accessStopped } = end;
		const intent = job ? withProtected(timelineOfJob(job.store.job), protectedCalls) : result.intent;
		if (job) {
			await logNamed();
		}
		// (what the tasks of a job were left in is saved by task: jobLeft)
		const lastSteps: IAgentLoopProgress | undefined = job ? { recent: '' } : result.progress;
		/** AI-07: what Continue finds the job again with. */
		const jobLeft = () => job ? { job: jobRefOf(job.store, input.runLog?.name?.()), tasks: job.left() } : {};

		if (accessStopped) {
			trace.push({ step: result.steps, kind: 'notice', text: `Stopped: the agent was refused access in ${access.refusedSteps} step${access.refusedSteps === 1 ? '' : 's'}${access.callsAfterRefusal ? ` and made ${access.callsAfterRefusal} more tool call${access.callsAfterRefusal === 1 ? '' : 's'} after it was told to stop` : ''}.` });
		}
		// UI-187: stopped because its calls brought nothing new and no answer came (or it still asked for tools): one call
		// without tools writes the answer from what was read (a text card; a JSON card keeps the CI-196 path)
		let finalText = result.finalText;
		const extraUsage: IAgentUsage[] = [];
		const oneCall = async (label: string, system: string, user: string): Promise<string | undefined> => {
			const started = Date.now();
			let text: string | undefined;
			let failure: string | undefined;
			try {
				const r = await runAgentLoop(deps.transport, { provider: model.provider, systemPrompt: system, userMessage: user, tools: [], effort: 'default', maxSteps: 1 }, { invokeTool: async () => ({ text: 'No tools here.', isError: true }) }, cts.token);
				extraUsage.push(r.usage);
				text = r.stopReason === 'done' ? r.finalText.replace(/<think>[\s\S]*?<\/think>/g, '').trim() || undefined : undefined;
				failure = r.stopReason === 'done' ? (text ? undefined : 'The model wrote nothing.') : (r.error || describeStopReason(r.stopReason, r.error));
			} catch (err) {
				failure = err instanceof Error ? err.message : String(err);
			}
			trace.push({ step: result.steps, kind: 'notice', text: failure ? `${label}: failed.\nOriginal error: ${redactSecret(failure, model.provider.apiKey)}` : `${label} (${model.provider.model}).`, durationMs: Date.now() - started });
			changed();
			return text;
		};
		// CI-247: every change of approach was used and something is not done (the agent's own report counts first)
		const noFurther = result.stopReason === 'no_progress' && notReached === undefined;
		const loopStop: AgentStopReason = result.stopReason === 'no_progress' && !noFurther ? 'done' : result.stopReason;
		const notDone = job ? job.result.open : noFurther ? notDoneItems(result.intent) : [];
		// UI-188: the conclusion call answers the items that were worked on
		let concluded = false;
		if (result.stalled && !json && notReached === undefined && !accessStopped && (result.endedAskingTools || !finalText.trim()) && !cts.token.isCancellationRequested) {
			const written = await oneCall('Answer written from what was read, without tools', CARD_CONCLUSION_SYSTEM_PROMPT, cardConclusionRequest(input.goal, result.progress, languageRule || undefined, notDone));
			if (written) {
				finalText = written;
				concluded = true;
			}
		}
		// UI-187: an answer clearly in another language than the Goal and Rules gets one rewrite (no tools)
		const wrongLanguage = !json && (loopStop === 'done' || noFurther) && !cts.token.isCancellationRequested ? answerNotIn(cardLanguage, finalText) : undefined;
		if (wrongLanguage) {
			const rewritten = await oneCall(`Answer rewritten in ${wrongLanguage}, the language of the goal`, rewriteSystemPrompt(wrongLanguage), rewriteRequest(wrongLanguage, input.goal, finalText));
			if (rewritten) {
				finalText = rewritten;
			}
		}
		// UI-190: a wrong change that was not fixed is said under the answer (never silent; a JSON card keeps its JSON)
		const unfixed = !json && result.intent ? unfixedChangesText(result.intent) : undefined;
		if (unfixed && finalText.trim()) {
			finalText = `${finalText.trim()}\n\n${unfixed}`;
		}
		// CI-252: what was changed but not checked, and what was asked for but not done: under the answer and saved with it
		const open = deliveryText(result.intent);
		if (open && !json && finalText.trim()) {
			finalText = `${finalText.trim()}\n\n${open}`;
		}
		// AI-07: stopped in the middle, a job says what is not finished; what its only worker had written until then is kept
		const withLastWords = (text: string) => {
			const words = job!.store.job.tasks.length > 1 ? '' : live.text.trim() || trace.filter(t => t.kind === 'text').at(-1)?.text?.trim();
			return words && !text.includes(words) ? `${text}\n\nWhat the AI said last:\n${words}` : text;
		};
		if (noFurther && !json && !job) {
			// CI-247: always said, whatever the model wrote
			finalText = `${finalText.trim()}\n\n${notFinishedText(notDone)}`.trim();
		}
		let output: unknown = finalText;
		let goalNotReached = false;
		let stopReason = loopStop;
		let error = result.error ? redactSecret(result.error, model.provider.apiKey) : undefined;
		if (json) {
			if (jsonAnswer) {
				output = jsonAnswer.value;
			} else if (stopReason === 'done' && notReached === undefined && !accessStopped) {
				// CI-196: not reachable through the loop (a text ending is sent back to submit); kept as a safety net
				stopReason = 'error';
				error = `The answer is still not valid: ${schemaProblem ?? 'no answer was given'}.`;
			} else if (stopReason === 'max_steps' && schemaProblem) {
				error = `Stopped at step limit: the answer is still not valid (${schemaProblem}).`;
			} else if ((stopReason === 'token_budget' || stopReason === 'timeout') && schemaProblem) {
				error = `${describeStopReason(stopReason)}: the answer is still not valid (${schemaProblem}).`;
			}
		}
		if (accessStopped || (access.refusals.length > 0 && (notReached !== undefined ? stopReason === 'done' : job && noFurther))) {
			// CI-190: refused access (folder / permission): the plain sentence names what is missing and where to add
			// it; the agent's own reason and the raw refusals are kept below
			stopReason = 'error';
			error = accessRefusalError(access.refusals, notReached ?? (job && notDone.join(' ')));
			goalNotReached = true;
		} else if (stopReason === 'done') {
			// CI-167: the agent said it could not reach its goal: the run FAILS (the workflow takes its failure path); the
			// answer is kept. CI-195 (ANYAG-0855): the goal text itself is never read to fail a run (a goal that describes a
			// feature with "make a ticket" in it failed a correct run); only the agent's report, a limit or error stop, or a
			// JSON answer that does not match fails it
			if (notReached !== undefined) {
				const answerText = typeof output === 'string' ? output : (output === undefined ? '' : JSON.stringify(output));
				stopReason = 'error';
				error = goalFailureError(goalNotReachedSentence(notReached), answerText || notReached);
				goalNotReached = true;
			}
		}
		if (noFurther && stopReason === 'no_progress') {
			error = notDone.length ? `Not finished: ${notDone.join('; ')}` : 'No progress after every change of approach.';
			goalNotReached = true;
		}
		if (stopReason !== 'done' && !error) {
			error = describeStopReason(stopReason);
		}
		// CI-191: a run that stopped before it finished keeps its partial answer plus "What was done" (from the
		// steps), and a ticket card saves its progress for Continue
		// UI-187: the conclusion and rewrite calls count toward the run's usage
		const usageAll: IAgentUsage = [...extraUsage, ...wordsUsage.map(w => w.usage)].reduce<IAgentUsage>((a, u) => ({ input: a.input + u.input, output: a.output + u.output, ...((a.cached ?? 0) + (u.cached ?? 0) ? { cached: (a.cached ?? 0) + (u.cached ?? 0) } : {}), ...(a.estimated || u.estimated ? { estimated: true } : {}) }), result.usage);
		const towardLimit = tokensTowardLimit(usageAll);
		const roundTotals: IAiAgentRoundTotals = { steps: result.steps, toolCalls: result.toolCalls, input: usageAll.input, output: usageAll.output, cached: usageAll.cached ?? 0, durationMs: Date.now() - startedAt };
		const allRounds = input.resume ? addTotals(input.resume.totals, roundTotals) : roundTotals;
		let progress: IAiAgentProgress | undefined;
		let doneSummary: string | undefined;
		const notices = [...result.notices, ...checkNotices.filter(n => !result.notices.includes(n))];
		// CI-216: every read outside the project the user allowed in this run, in the summary
		const outsideSummary = outsideReadsSummary(outsideReads);
		if (open && json) {
			notices.push(open);
		}
		if (outsideSummary) {
			notices.push(outsideSummary);
		}
		// CI-284: what was decided without the user
		const alone = decidedAloneSummary(decidedAlone);
		if (alone) {
			notices.push(alone);
		}
		// CI-322: a message box of a web page that nobody answered
		const closedBox = await deps.web?.closeBoxes(input.cardKey);
		if (closedBox) {
			notices.push(closedBox);
		}
		const notRun = [...new Set(notAllowed)];
		// CI-257: what the commands of this run left running is closed now, and the run says so
		const closed = await deps.coding?.endCommands?.();
		if (closed) {
			notices.push(closed);
			trace.push({ step: result.steps, kind: 'notice', text: closed });
			changed();
		}
		// (a continued run must know that a server it had started is gone)
		const whatThisRunDid = () => {
			const done = whatItDid();
			const more = [
				...(closed ? [closed] : []),
				...(notRun.length ? [`Nobody answered these requests for permission in time, so they were not run: ${notRun.join('; ')}. The user may have allowed them since: if the task still needs one, make that call first.`] : [])
			];
			return more.reduce((t, l) => `${t}\n${t.split('\n').length + 1}. ${l}`, done);
		};
		if (loopStop !== 'done') {
			doneSummary = whatThisRunDid();
			if (!jsonAnswer) {
				output = partialAnswerWithSummary(noFurther ? finalText : job && !json ? withLastWords(result.finalText) : result.finalText, doneSummary);
			}
			if (input.ticket) {
				progress = result.steps > 0 ? buildAiAgentProgress({ loop: lastSteps, partialAnswer: result.finalText, whatWasDone: doneSummary, rounds: round, totals: allRounds, apiKey: model.provider.apiKey, earlier: input.resume, ...jobLeft() }) : input.resume;
			}
			if (stopReason !== 'error' && stopReason !== 'done') {
				const original = stopReason === 'token_budget' ? tokenLimitDetail(towardLimit, c.agentMaxTokens ?? 0, result.usage.cached ?? 0) : (error ?? describeStopReason(stopReason));
				error = job && noFurther ? jobNotDoneError(job.store.job, original, !!progress, notRun) : stoppedRunError(stopReason, original, !!progress);
			} else if (progress) {
				notices.push(PROGRESS_SAVED_NOTICE);
			}
		} else if ((result.stalled || result.stopReason === 'no_progress') && !accessStopped && (stopReason === 'done' || goalNotReached)) {
			// UI-187: stopped because its last calls brought nothing new (the tools were turned off): like the wrap-up below,
			// not a failure of its own (only the agent's own report makes it "goal not reached"); Continue goes on
			if (input.ticket) {
				doneSummary = whatThisRunDid();
				progress = buildAiAgentProgress({ loop: lastSteps, partialAnswer: finalText, whatWasDone: doneSummary, rounds: round, totals: allRounds, apiKey: model.provider.apiKey, earlier: input.resume, ...jobLeft() });
			}
			if (!job) {
				notices.push(progress ? STALLED_NOTICE : STALLED_NOTICE.split('.')[0] + '.');
			} else if (progress) {
				// (the agent said it, nothing was repeated)
				notices.push(PROGRESS_SAVED_NOTICE);
			}
		} else if (result.progress && !result.wrappedUp && input.ticket && !accessStopped && stopReason === 'done') {
			// CI-247: it ended by itself with an item not finished: Continue goes on with that item (not when the agent itself
			// reported that the goal cannot be reached)
			doneSummary = whatThisRunDid();
			progress = buildAiAgentProgress({ loop: lastSteps, partialAnswer: finalText, whatWasDone: doneSummary, rounds: round, totals: allRounds, apiKey: model.provider.apiKey, earlier: input.resume, ...jobLeft() });
			notices.push(ITEMS_LEFT_NOTICE);
		} else if (result.wrappedUp && input.ticket && !accessStopped && (stopReason === 'done' || goalNotReached)) {
			// the AI was told to finish early (close to a limit) and answered with what it had: Continue goes on.
			// CI-211 (ANYAG-0903): also when it then said the goal is not reached (it was stopped, not finished: DEMOW-0116
			// showed only Run, which starts over)
			doneSummary = whatThisRunDid();
			// (a job whose tasks are all done has nothing left to take up: Continue plans what is missing with what was done)
			progress = buildAiAgentProgress({ loop: lastSteps, partialAnswer: result.finalText, whatWasDone: doneSummary, rounds: round, totals: allRounds, apiKey: model.provider.apiKey, earlier: input.resume, ...(stopReason === 'done' ? {} : jobLeft()) });
			notices.push(goalNotReached ? WRAPPED_UP_NOT_REACHED_NOTICE : WRAPPED_UP_NOTICE);
		} else if (notRun.length && job && stopReason === 'done' && !goalNotReached && !job.result.open.length && finishedWithout(job.store.events, notAllowedAt)) {
			notices.push(FINISHED_WITHOUT_NOTICE);
		} else if (notRun.length && input.ticket && !accessStopped && (stopReason === 'done' || goalNotReached)) {
			// CI-284: the user can allow it now and go on (with a new plan when this one is finished)
			doneSummary = whatThisRunDid();
			progress = buildAiAgentProgress({ loop: lastSteps, partialAnswer: finalText, whatWasDone: doneSummary, rounds: round, totals: allRounds, apiKey: model.provider.apiKey, earlier: input.resume, ...(stopReason === 'done' ? {} : jobLeft()) });
			notices.push(NOT_ALLOWED_NOTICE);
		}
		// CI-141: an answer that names tickets this run never touched and that do not exist gets a visible warning
		if (deps.ticketExists) {
			const answerText = typeof output === 'string' ? output : JSON.stringify(output ?? '');
			for (const c2 of live.changes) {
				touchedIds.add(c2.id.toUpperCase());
			}
			const warning = answerIdWarning(await findUntouchedMissingIds(answerText, touchedIds, id => deps.ticketExists!(id)));
			if (warning) {
				notices.push(warning);
				trace.push({ step: result.steps, kind: 'notice', text: warning });
			}
		}
		// CI-313: the problems beside the task become tickets (one AI only: the other ways of working hand over none)
		const found = job?.result.otherProblems;
		let otherProblems: IOtherProblemsRecord | undefined;
		if (found?.length) {
			const clean = (text: string) => protection.maskSeen(maskToolText(text ?? ''));
			const problems = found.map(p => ({ ...p, title: clean(p.title), what: clean(p.what), howToSee: clean(p.howToSee), seen: clean(p.seen) }));
			try {
				// (CI-320: "Do not create": they are shown all the same)
				otherProblems = deps.otherProblems ? await deps.otherProblems.save(problems, cardLanguage) : { tickets: [], noTicket: problems.map(withoutTicket) };
			} catch (err) {
				// (the run itself is done: its result is never lost for this)
				otherProblems = { tickets: [], noTicket: problems.map(withoutTicket), notes: [`The tickets were not created. Original error: ${err instanceof Error ? err.message : String(err)}`] };
			}
		}
		record = {
			output,
			trace: [...trace],
			usage: { input: usageAll.input, output: usageAll.output, total: usageAll.input + usageAll.output, ...(usageAll.cached ? { cached: usageAll.cached } : {}), towardLimit, ...(usageAll.estimated ? { estimated: true } : {}), ...(result.usageByModel ? { byModel: wordsUsage.reduce((all, w) => withExtraUsage(all, w.model, [w.usage]), withExtraUsage(result.usageByModel, model.provider.model, extraUsage)) } : {}) },
			stopReason,
			notices,
			lastExecuted: new Date().toISOString(),
			startedAt: new Date(startedAt).toISOString(),
			steps: result.steps,
			toolCalls: result.toolCalls,
			durationMs: Date.now() - startedAt,
			model: model.provider.model,
			provider: model.provider.providerId,
			usedSettings: startLine,
			changes: [...live.changes],
			...(error ? { error } : {}),
			...(goalNotReached ? { goalNotReached: true } : {}),
			// CI-191
			...(progress ? { progress: withPoints(progress) } : {}),
			...(round > 1 ? { round, allRounds } : {}),
			...(doneSummary ? { whatWasDone: doneSummary } : {}),
			...(result.wrappedUp ? { wrappedUp: result.wrappedUp } : {}),
			...(intent ? { intent: concluded && !noFurther ? answeredByConclusion(intent) : intent } : {}),
			...(job ? { job: jobRecordOf(job.store.job, input.runLog?.name?.()) } : {}),
			...(otherProblems ? { otherProblems } : {})
		};
		record = await protection.record(record);
		return record;
	} finally {
		const end = record ?? emptyRecord('error', 'The run ended unexpectedly.', startedAt);
		logged?.(r => {
			r.sync(end.trace);
			r.end({
				reason: end.stopReason, reasonText: describeStopReason(end.stopReason, end.error), openWork: savedShortfall(aiAgentOpenWork(end)), error: end.error, answer: typeof end.output === 'string' ? end.output : JSON.stringify(end.output),
				steps: end.steps, toolCalls: end.toolCalls, durationMs: end.durationMs, input: end.usage.input, output: end.usage.output, cached: end.usage.cached, notices: end.notices,
				...(issuesIn(end.otherProblems) ? { issues: issueLines(end.otherProblems) } : {})
			}, lastThinking?.());
		});
		live.job?.dispose();
		void deps.web?.end(input.cardKey);
		aiAgentLiveRuns.finish(input.cardKey, record ?? emptyRecord('error', 'The run ended unexpectedly.', startedAt));
		cts.dispose();
	}
}

/** One line for logs / run details: "3 steps, 4 tool calls (anyagent_get_ticket_data ×2, ...), Done, 12.3k tokens". */
export function summarizeAiAgentRun(record: IAiAgentRunRecord): string {
	const counts = new Map<string, number>();
	for (const t of record.trace) {
		if (t.tool) {
			counts.set(t.tool, (counts.get(t.tool) ?? 0) + 1);
		}
	}
	const tools = [...counts.entries()].map(([id, n]) => n > 1 ? `${id} x${n}` : id).join(', ');
	const changes = record.changes?.length ? `, ${record.changes.length} change${record.changes.length === 1 ? '' : 's'}` : '';
	return `${record.steps} step${record.steps === 1 ? '' : 's'}, ${record.toolCalls} tool call${record.toolCalls === 1 ? '' : 's'}${tools ? ` (${tools})` : ''}, ${describeStopReason(record.stopReason, record.error)}, ${record.usage.total} tokens${changes}`;
}

/** The tools a run used, in the order first used, with counts ("anyagent_get_ticket_data x2"). */
export function aiAgentToolsUsed(record: IAiAgentRunRecord): string[] {
	const counts = new Map<string, number>();
	for (const t of record.trace) {
		if (t.tool && t.kind === 'tool') {
			counts.set(t.tool, (counts.get(t.tool) ?? 0) + 1);
		}
	}
	return [...counts.entries()].map(([id, n]) => n > 1 ? `${id} x${n}` : id);
}

/**
 * CI-141: the step details of an AI Agent run (the run record of the ticket / workflow and the anyagent_run_ticket
 * result): summary, steps, tool calls, tools used, stop reason, usage, model, notices and what it changed.
 */
export function aiAgentStepDetails(record: IAiAgentRunRecord): Record<string, unknown> {
	return {
		summary: summarizeAiAgentRun(record),
		steps: record.steps,
		toolCalls: record.toolCalls,
		toolsUsed: aiAgentToolsUsed(record),
		stopReason: record.stopReason,
		usage: record.usage,
		model: record.model,
		provider: record.provider,
		notices: record.notices,
		changes: record.changes ?? [],
		// CI-167: a reported "goal not reached" (ignore-able with "Ignore error"; never retried automatically)
		...(record.goalNotReached ? { goalNotReached: true } : {}),
		// CI-252: "Finished, not all done": the status after a successful run is not applied
		...(record.stopReason === 'done' && runShortfall(record.intent) ? { openWork: runShortfall(record.intent) } : {})
	};
}
