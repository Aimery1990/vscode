/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { hasKey } from '../../../../base/common/types.js';
import type { CopyRead, TicketCopySource } from '../../aiAgent/common/copyValue.js';
import { PROTECTED_WAIT_SETTING, protectedWaitMsOf } from '../../aiAgent/common/agentProtection.js';
import { notRunHead, notRunOf } from '../../aiAgent/common/notRun.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IComponentRunRequest, IComponentRunResult } from '../../aiAgent/browser/componentToolsRun.js';
import { IAiRunLimit, ILimitedStart, limitedStart, limitsOfTicketRuns, withLimitNote } from '../../aiAgent/common/aiRunLimit.js';
import { ICodingToolsService } from '../../aiAgent/browser/codingToolsService.js';
import { IMcpToolsService } from '../../aiAgent/browser/mcpToolsService.js';
import { IWebPagesService } from '../../aiAgent/browser/webPagesService.js';
import { ISkillSet, ISkillsService } from '../../skills/common/skillsService.js';
import { skillPlaceOfCard, skillPlaceOfNode } from '../../skills/common/skillText.js';
import { ICodingToolContext } from '../../aiAgent/common/codingTools.js';
import { IPermissionAnswer, IPermissionRequest, IShellConfirmAsk, requestFolders } from '../../aiAgent/common/permissionRequest.js';
import { readCanvasLock } from '../common/workflowCanvasLock.js';
import { CARD_FOLDERS_WHERE, CARD_PERMISSIONS_WHERE, CARD_REFUSAL_ADVICE } from '../../aiAgent/common/aiAgentAccessRefusal.js';
import { URI } from '../../../../base/common/uri.js';
import { basename as resourceBasename, isEqualOrParent, relativePath } from '../../../../base/common/resources.js';
import { mediaSubtitlesFileName, pickMediaSubtitlesState, resolveMediaSubtitlesConfig } from '../../voiceModels/common/subtitleConfig.js';
import { ISubtitleDocument, matchSubtitleDocument, toTimedText } from '../../voiceModels/common/subtitles.js';
import { IVoiceModelService } from '../../voiceModels/common/voiceModel.js';
import { extractMediaSubtitleDocument, readMediaSubtitleDocument, resolveMediaUri, writeMediaSubtitleDocument } from '../../voiceModels/browser/mediaSubtitleJob.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IInstantiationService, createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { databaseLabel, isNetworkAddress, isServerDatabase, safeDatabaseTarget } from '../../../../platform/databases/common/databaseAddress.js';
import { IDatabaseConnectionsService } from '../../customModules/common/databaseConnections.js';
import { ProjectTurns } from './projectTurns.js';
import { runServerTableOperation } from './serverTableOperations.js';
import { IEntityPersistenceService, IBaseEntitySnapshot, CustomFieldType, ICustomField, ICustomModule, IOutputSpec, ITableColumnDefinition, ITableDbRelation, parseTableDbRelations, storedTableColumns, TableColumnDataType, ISshRawCommandEntry, generateSmartPythonVarName, detectMediaFileInfo, normalizeSshQuickCommands, normalizeSshCommandsList, cleanInterpolatedSshCommand, buildSshCommandsJsonObject, formatSshCommandsJsonOutput, normalizeNumberFieldValue, normalizeHttpTicketValue, normalizeSshTicketValue, HTTP_REQUEST_CONFIG_KEYS, isHttpTicketValue, isSshTicketValue, httpTicketValueOutputText, sshTicketValueOutputText, IGitRunResult, IShellRunResult } from '../../entityPersistence/common/entityPersistence.js';
import { ICustomModulesService } from '../../customModules/common/customModules.js';
import { CredentialRunResolver, ICredentialVaultService, resolveCredentialRefsInPairs } from '../../customModules/common/credentialVault.js';
import { browserSecretVariableNames, effectiveBrowserVariables, maskBrowserCredentialHeaders, maskBrowserCredentials, maskSecrets, mergeBrowserRequestHeaders, resolveBrowserCredentialUrl } from '../../customModules/common/browserCredentials.js';
import { effectiveScheduleConfig, normalizeScheduleTicketValue, pickScheduleConfig, scheduleMainOutput } from '../../customModules/common/scheduleComponent.js';
import { effectiveQuizConfig, normalizeQuizTicketValue, pickQuizConfig, quizMainOutput, quizOwnSettings } from '../../customModules/common/quizComponent.js';
import { generateQuizQuestions, IQuizEnv, readChosenMaterials } from '../../customModules/browser/quizEngine.js';
import { filterRunValues, IRemovedValue, isLegacyComponent, isSnapshotTicketType, moduleFromSnapshot, readRemovedValues, readTemplateSnapshot } from '../../customModules/common/templateSnapshot.js';
import { createDefaultFreestyleSchema, getProgrammaticTicketTypeError, isFreestyleTicketType, readFreestyleSchema, writeFreestyleSchema } from '../../customModules/common/freestyleTicket.js';
import { SUB_WORKFLOW_TICKET_TYPE, isSubWorkflowTicketType } from '../../customModules/common/subWorkflowType.js';
import type { AgentEffort } from '../../aiAgent/common/agentLoop.js';
import { parseThinkingStrength } from '../../aiAgent/common/thinkingLevels.js';
import { promptCardSettings, promptValueAfterRun, promptValueObject } from '../../customModules/common/promptCardSettings.js';
import { noTtsModelMessage, ttsCardSettings, ttsTargetOf, ttsValueAfterRun, ttsValueObject } from '../../customModules/common/ttsCardSettings.js';
import { pythonCodeOfValue, pythonValueAfterRun } from '../../customModules/common/pythonCardValue.js';
import { freestyleValueForRun, voiceNoteContent } from '../../customModules/common/freestyleCardSettings.js';
import { getTemplateCreateTypeError } from '../../customModules/common/templateNameClash.js';
import { BUILT_IN_TICKET_TYPES, findTicketTypeTemplate, ticketTypeNotFoundError } from '../../customModules/common/ticketTypeChoice.js';
import { SKIP_REASON_DISABLED } from '../common/stepOutcome.js';
import { GET_TICKETS_NO_FILTER_ERROR, pickTicketField, ticketFieldItem, unknownTicketFieldError } from '../common/ticketFieldPick.js';
import { PYTHON_TIME_LIMIT_KEY, judgePythonScriptEnd, pickPythonTimeLimitSetting, pythonScriptNeedsHostRpc, pythonTimeLimitMs, resolvePythonTimeLimit } from '../common/pythonScriptLimit.js';
import { ISubWorkflowContract, ISubWorkflowTicketSummary, buildSubWorkflowContract, buildSubWorkflowTicketMetadata, buildSubWorkflowTicketSummary, getSubWorkflowDefinitionUri, parseSubWorkflowDefinition, subWorkflowSummaryFromMetadata } from '../common/subWorkflowTicket.js';
import { voiceNoteClipHasAudio } from '../common/subWorkflowVoiceNotes.js';
import { readVoiceNoteAudioDataUrl } from '../common/subWorkflowVoiceNoteFiles.js';
import { stripInlineVoiceAudioFromValueText } from '../../workspacesExplorer/common/ticketVoiceNotes.js';
import { buildPrimitivesCatalog } from '../../customModules/common/componentRegistry.js';
import { IAgentCredentialService, IPromptHistoryMessage, ISpeechModelReference, getGlobalDefaultModel, resolveDefaultModelId } from '../../agentsManager/common/agentsManager.js';
import { defaultTtsVoiceFor } from '../../agentsManager/common/qwenTts.js';
import { IWorkspacesExplorerService } from '../../workspacesExplorer/common/workspacesExplorer.js';
import { TicketWorklogStorage } from '../../workspacesExplorer/browser/ticketWorklogStorage.js';
import { writeTicketFile } from '../../workspacesExplorer/browser/ticketChangeRecorder.js';
import { decodeTicketDescription } from '../../workspacesExplorer/common/ticketDescription.js';
import { guessComponentTypeFromName } from '../../workspacesExplorer/common/fieldKindFallback.js';
import { checkTicketAttachments, withTicketAttachmentChange } from '../../workspacesExplorer/browser/ticketAttachmentIntegrity.js';
import { readTicketFileResolved, resolveTicketFieldValue, ticketFolderOfFile } from '../../workspacesExplorer/browser/ticketFieldFiles.js';
import { ticketFieldValueForFile } from '../../workspacesExplorer/common/ticketFieldReferences.js';
import { decideTicketRunStatus } from './runCompletionStatus.js';
import { openWorkOfSteps, openWorkStatusNote } from '../common/runCompletionStatus.js';
import { TicketRunLocation } from './ticketRunLocation.js';
import { ITicketChangeActor, TicketChangeActorKind } from '../../workspacesExplorer/common/ticketChangeLog.js';
import { mergeRunWriteBack, parseTicketMdValues } from '../../workspacesExplorer/common/ticketCustomValues.js';
import { ITicketLastRunRecord, ITicketRunOrigin, lastRunCardFromStep, lastRunTicketOutcome, mergeCardRunIntoLastRun, readTicketLastRunRecord, ticketLastRunRecordFromSteps, TicketRunBy, writeTicketLastRunRecord } from '../../workspacesExplorer/common/ticketFailure.js';
import { IWebContentExtractorService, WebContentExtractResult } from '../../../../platform/webContentExtractor/common/webContentExtractor.js';
import { IRequestService, asText } from '../../../../platform/request/common/request.js';
import { IMainProcessService } from '../../../../platform/ipc/common/mainProcessService.js';
import { RequestChannelClient } from '../../../../platform/request/common/requestIpc.js';
import { ITerminalService } from '../../terminal/browser/terminal.js';
import { ISubWorkflowDefinition, hasWorkflowProperty, isWorkflowRecord } from '../common/workflowExecutionModel.js';
import { buildDynamicListContextValue } from '../common/dynamicListValue.js';
import { publishStoredComponentResults, ticketRunDescription, ticketRunOriginOf, ticketRunTitle } from '../common/ticketRunContext.js';
import { describeRunWait, endedOrWaiting, noteCallersOfRun, runWaitMessage, waitsOfAiCall } from '../common/runWaits.js';
import { ISubWorkflowCallChain, callChainAiAgentKeys, callChainTicketIds, createSubWorkflowCallChain, describeCallGraphNode, extendSubWorkflowCallChain, aiOnlyCallChain, gateOwnersOf, runsTogetherOf, withAiCall, withAiRunLimit } from '../common/subWorkflowCallGraph.js';
import { IRunTerminal, LimitedTerminal, ONLY_OWN_FILES } from './limitedTerminal.js';
import { ILanguageModelToolsService } from '../../chat/common/tools/languageModelToolsService.js';
import { AI_AGENT_TOOLS_VERSION, foldersAfterAlways, aiAgentAllowedFolders, aiAgentReadFolders, aiAgentLimitsSetByCard, aiAgentValueAfterRun, effectiveAiAgentConfig, aiAgentRunSettingsMismatch, aiAgentRunSettingsOf, cardAiAgentConfig, failedAiAgentRunRecord, freestyleAiAgentSettings, hasCredentialReference, IAiAgentConfig, IAiAgentRunRecord, IAiAgentRunSettings, parseAiAgentTicketValue, pickAiAgentConfig, pickAiAgentRunRecord } from '../../aiAgent/common/aiAgentConfig.js';
import { aiAgentStepDetails, IAiAgentCardDeps, runAiAgentCard, summarizeAiAgentRun } from '../../aiAgent/browser/aiAgentCardRunner.js';
import { AI_AGENT_NODE_RUNS_DIR, compactAiAgentRecordForNode, nodeFullRunFileName, nodeFullRunFileText } from '../../aiAgent/common/aiAgentOutput.js';
import { aiAgentReadsMemory, buildCardMemoryText, ICardMemoryText, isCardMemoryOn, withCardMemory } from '../../aiAgent/common/cardWorkspaceMemory.js';
import { continuePromptConversation, IPromptConversationResult, IPromptTurn, promptCheckLine, promptCheckOf, promptConversationText, promptFixAttemptsOf, promptFollowUpsOf } from '../../customModules/common/promptChat.js';
import { instructionFilesBlock, readInstructionFiles } from '../../aiAgent/common/instructionFiles.js';
import { IAgentMemoryService } from '../../centeredChat/common/agentMemory.js';
import { aiAgentLiveRuns } from '../../aiAgent/browser/aiAgentLiveRuns.js';
import { AiAgentProgressSaver, readInterruptedRun } from '../../aiAgent/browser/aiAgentProgressSaver.js';
import { AiAgentRunLogWriter, runLogFolderOfWorkflow } from '../../aiAgent/browser/aiAgentRunLogWriter.js';
import { mayRunCommands } from '../../aiAgent/browser/orchestration/checkCommand.js';
import { IOtherProblemsHost, IProblemRepairs, localTimeText, OtherProblemTickets, WorkspaceProblemTickets } from '../../aiAgent/browser/otherProblemTickets.js';
import { issueRepairs, IRepairPlace } from '../../aiAgent/browser/issueRepairs.js';
import { foldersCardChanges, IFoundIssue, repairCardSettings, repairGoal } from '../../aiAgent/common/issueRepairs.js';
import { IOtherProblem, IProblemFinder, OTHER_PROBLEMS_OFF } from '../../aiAgent/common/otherProblems.js';
import { savedJobOfRun } from '../../aiAgent/browser/orchestration/savedJob.js';
import { RunLogProtection } from '../../aiAgent/browser/runLogProtection.js';
import { IAgentPermissionsService } from '../../aiAgent/browser/agentPermissionsService.js';
import { runLogBase } from '../../aiAgent/common/aiAgentRunLog.js';
import { IAiAgentRunInProgress } from '../../aiAgent/common/aiAgentRunInProgress.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IHostService } from '../../../services/host/browser/host.js';
import { AiAgentPermissionId } from '../../aiAgent/common/aiAgentToolGroups.js';
import { createAiAgentRunToolInvoker, getAiAgentRunToolHost } from './aiAgentRunTools.js';
import { ILlmTransport } from '../../aiAgent/browser/llmProviders/llmHttp.js';
import { modelTransport } from '../../aiAgent/browser/llmProviders/modelTransport.js';
import { otherWindows } from '../../aiAgent/browser/llmProviders/otherWindows.js';
import { aiAgentValueForGoal, unresolvedCardTitles } from '../../aiAgent/common/aiAgentGoalValues.js';
import { ISubWorkflowInvocationResult, IWorkflowExecutionService } from '../common/workflowExecutionService.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { IGitExecResult, ILocalGitService } from '../../../../platform/git/common/localGitService.js';
import { isInOrAt, IWriteLimit } from '../../../../platform/git/common/writeLimit.js';
import { IPathService } from '../../../services/path/common/pathService.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { isMacintosh } from '../../../../base/common/platform.js';
import { env as processEnv } from '../../../../base/common/process.js';
import { IHumanDecisionContext, IHumanDecisionService, normalizeDecisionButtons, publishButtonGroupOutputs, resolveWaitingPrompt } from '../common/humanDecision.js';
import { IShellComponentConfig, ShellPlanResult, buildShellPlan, buildShellTicketValue, computeShellConfirmationHash, effectiveShellConfig, getShellConfirmationKey, shellTypeOf, isShellConfigConfirmed, isShellTicketValue, normalizeShellTicketValue, pickShellConfig, publishShellOutputs, runShellPlan, shellFailureResult, shellMainOutput, shellNeedsConfirmationMessage, shellTicketValueOutputText, shellCredentialKey, shellCredentialRefs, SHELL_MAX_OUTPUT_BYTES } from '../../customModules/common/shellComponent.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { inputPriceReader, isAutoModelOn } from '../../aiAgent/browser/agentModelRouting.js';
import { checkPermissionHint } from '../../aiAgent/browser/permissionHintRunner.js';
import { judgeTableCopy } from '../../aiAgent/browser/tableCopyRunner.js';
import { storageJudgeStore } from '../../aiAgent/browser/aiJudgeStore.js';
import { tableCopyNote } from '../../aiAgent/common/tableCopyCheck.js';
import { GIT_COMPONENT_TIMEOUT_MS, IGitComponentConfig, buildGitPlan, buildGitTicketValue, effectiveGitConfig, gitCommandOf, gitFailureResult, gitLegacyAddAllNotice, gitMainOutput, gitTicketValueOutputText, isGitReferenceOnly, isGitTicketValue, normalizeGitTicketValue, pickGitConfig, publishGitOutputs, runGitPlan } from '../../customModules/common/gitComponent.js';
import { outputVariableNameOf, publishOutputVariableAliases, resolveOutputVariableNames } from '../../customModules/common/outputVariable.js';
import { dataComponentOutput } from '../../customModules/common/componentOutput.js';
import { inputNamesOf, inputsFromRunContext, isReportableVariableName, templateVariableTokenRe } from '../../customModules/common/selfContainedInputs.js';
import { buildTableSqlWorkLog, effectiveTableColumns, formatSqlChangeLogEntry, hasWritingSqlStatements, ISqlStatementRecord, ISqlTableColumn, ITableSqlWorkLogRecord, planTableHeaderUpdate, serverKindOf, SQL_CHANGE_LOG_FILE, SQL_CHANGE_LOG_FOLDER, SQL_CHANGE_LOG_HEADER, TableSqlActor } from '../../customModules/common/tableSqlLog.js';
import { getAnyAgentGlobalFolders } from '../../customModules/common/anyagentGlobalPaths.js';
import { isRowEditStatement, ITableRowKey, ITableRowStatement, rowEditFailureRecords } from '../../customModules/common/tableRowEdits.js';
import { effectiveTableAutoWriteDb, ITableDbWriteChoice, keptTableValueOf, planSqlStatementDbWrite, TABLE_DB_WRITE_BUTTON, TABLE_DB_WRITE_BUTTONS, tableDbWriteWaitingPrompt } from '../../customModules/common/tableDbWrite.js';
import { buildCheckTicketValue, effectiveCheckConfig, normalizeCheckTicketValue, pickCheckConfig, runCheckCard } from '../../customModules/common/checkComponent.js';
import { classifyStepFailure, NOT_IGNORED_NOTE, stepFailureOutcome } from '../../customModules/common/ignoreError.js';
import { isAnyAgentWriteAllowed, whenAnyAgentWriteAllowed } from '../../accountManagement/common/anyagentIdentity.js';
import { ITicketRunActivityService, workflowTicketFolder } from '../common/ticketRunActivity.js';
import { runStepDetailsFromResults } from '../common/ticketRunHistory.js';
import { summarizeRunChecks } from '../common/ticketRunWithChildren.js';
import { SQLITE_SCRIPT_PYTHON } from '../common/sqliteScript.js';
import { readTicketStatus, readTopLevelMetadata } from '../../workspacesExplorer/common/workspaceLifecycle.js';
import { isWorkflowTicketType } from '../common/workflowTicketRun.js';
import { runWorkflowTicket } from './workflowTicketRunner.js';

export const ITicketWorkflowRuntimeService = createDecorator<ITicketWorkflowRuntimeService>('ticketWorkflowRuntimeService');

/**
 * Returns the variable placeholders (`{name}`, `{{name}}`, `@{name}`, optionally with `.field` / `["key"]` access) of
 * `template` that interpolation left unresolved in `rendered`.
 *
 * The template is aligned against the rendered text (literal text must match; each placeholder is either kept
 * verbatim or replaced by some value), so a placeholder that only appears in `rendered` because an inserted
 * VALUE contains it (e.g. a table output that logs "resolved from {Table_Name}") is not reported as missing.
 * JSON-like text such as `{"en": "..."}` is never reported because a placeholder must start with an identifier.
 */
/** CI-140: the card of "only this card": by id, else by title (case ignored). */
export function findOnlyRunField<T extends { id: string; label?: string }>(fields: readonly T[], idOrLabel: string): T | undefined {
	const want = (idOrLabel || '').trim();
	const lower = want.toLowerCase();
	return fields.find(f => f.id === want) ?? fields.find(f => (f.label || '').trim().toLowerCase() === lower) ?? fields.find(f => (f.id || '').toLowerCase() === lower);
}

export function findUnresolvedTemplateVariables(template: string, rendered: string): string[] {
	if (!template) {
		return [];
	}
	// Same brace syntax as the interpolators; only identifier-like names are reportable
	const tokenRe = templateVariableTokenRe();
	type LiteralToken = { lit: string };
	type PlaceholderToken = { ph: string; name: string };
	type Token = LiteralToken | PlaceholderToken;
	const isPlaceholder = (t: Token): t is PlaceholderToken => 'ph' in t;
	const isLiteral = (t: Token): t is LiteralToken => 'lit' in t;
	const tokens: Token[] = [];
	let last = 0;
	let m: RegExpExecArray | null;
	while ((m = tokenRe.exec(template)) !== null) {
		tokens.push({ lit: template.slice(last, m.index) });
		tokens.push({ ph: m[0], name: m[1].trim() });
		last = tokenRe.lastIndex;
	}
	tokens.push({ lit: template.slice(last) });
	const reportable = (t: { name: string }) => isReportableVariableName(t.name);
	if (!tokens.some(t => isPlaceholder(t) && reportable(t) && rendered.includes(t.ph))) {
		return [];
	}

	// Backtracking alignment: tokens alternate lit, ph, lit, ph, ..., lit
	let budget = 20000;
	const align = (ti: number, pos: number): Set<string> | null => {
		if (--budget < 0) {
			return null;
		}
		const tok = tokens[ti];
		if (isLiteral(tok)) {
			if (!rendered.startsWith(tok.lit, pos)) {
				return null;
			}
			const next = pos + tok.lit.length;
			if (ti === tokens.length - 1) {
				return next === rendered.length ? new Set<string>() : null;
			}
			return align(ti + 1, next);
		}
		const following = tokens[ti + 1] as { lit: string };
		const isLastPh = ti + 1 === tokens.length - 1;
		// Option 1: the placeholder was left verbatim
		if (rendered.startsWith(tok.ph, pos)) {
			const res = align(ti + 1, pos + tok.ph.length);
			if (res) {
				if (reportable(tok)) {
					res.add(tok.name);
				}
				return res;
			}
		}
		// Option 2: the placeholder was replaced by some value ending where the following literal starts
		if (isLastPh) {
			const end = rendered.length - following.lit.length;
			return end >= pos ? align(ti + 1, end) : null;
		}
		if (!following.lit) {
			return null; // adjacent placeholders: ambiguous
		}
		let idx = rendered.indexOf(following.lit, pos);
		while (idx !== -1) {
			const res = align(ti + 1, idx);
			if (res) {
				return res;
			}
			if (budget < 0) {
				return null;
			}
			idx = rendered.indexOf(following.lit, idx + 1);
		}
		return null;
	};
	const aligned = align(0, 0);
	if (aligned) {
		return Array.from(aligned);
	}

	// Could not align (e.g. other rewriting such as @Field substitution): a placeholder is missing only if it
	// still appears at least as often as in the template (a resolved one can only reappear inside values)
	const count = (text: string, needle: string) => text.split(needle).length - 1;
	const missing = new Set<string>();
	for (const t of tokens) {
		if (isPlaceholder(t) && reportable(t) && count(rendered, t.ph) >= count(template, t.ph)) {
			missing.add(t.name);
		}
	}
	return Array.from(missing);
}

export interface ITicketCreateOptions {
	workspaceUri: string | URI;
	targetPath?: string;
	ticketType: string;
	title: string;
	folderName?: string;
	name?: string;
	description?: string;
	status?: string;
	priority?: string;
	parameters?: Record<string, unknown>;
	fieldValues?: Record<string, unknown>;
	autoRun?: boolean;
	/** CI-276: an AI started what creates the ticket: a run of it (`autoRun`) keeps the limit. */
	aiLimit?: IAiRunLimit;
	/** CI-74: who starts the run when `autoRun` is set (see {@link ITicketRunOptions.runBy}). */
	runBy?: TicketRunBy;
	runByName?: string;
	/** CI-314: who creates the ticket (default `Workflow`: a card, a node or a Python script of a run). */
	createdBy?: TicketChangeActorKind;
}

export interface ITicketCreateResult {
	success: boolean;
	ticketId: string;
	ticketName: string;
	ticketType: string;
	title?: string;
	status?: string;
	createdAt?: string;
	entityUri: string;
	targetFolder: string;
	parameters?: Record<string, unknown>;
	fields: Record<string, unknown>;
	outputs?: Record<string, unknown>;
	isHandle?: boolean;
	error?: string;
}

export interface ITicketGetResult {
	success: boolean;
	ticketId: string;
	ticketName: string;
	ticketType: string;
	entityUri: string;
	title: string;
	description: string;
	status: string;
	priority: string;
	customMetadata: Record<string, string>;
	output?: unknown;
	outputs?: Record<string, unknown>;
	schema?: ICustomModule;
	/** CI-83: values of components removed from the ticket's snapshot (`.agents/removed_values.json`). */
	removedValues?: IRemovedValue[];
	/** Sub-Workflow tickets only (CI-23): the full calling contract (inputs, outputs, source workflow). */
	subWorkflow?: ISubWorkflowContract;
	error?: string;
}

export interface ITicketRunOptions {
	workspaceUri: string | URI;
	ticketIdOrPath: string;
	inputParams?: Record<string, unknown>;
	isCancelled?: () => boolean;
	onStepStart?: (info: { fieldId: string; fieldLabel: string; fieldType: string; stepIndex: number; totalSteps: number }) => void;
	onStepProgress?: (stepResult: IPrimitiveExecutionStepResult, index: number, total: number) => void;
	/** Progress of a long running step, e.g. subtitle extraction of an MP3 / MP4 Player (CI-46). */
	onStepMessage?: (info: { fieldId: string; fieldLabel: string; fieldType: string; message: string }) => void;
	/** Set when the ticket runs inside a workflow / Sub-Workflow run: who called whom (CI-38 recursion guard). */
	callChain?: ISubWorkflowCallChain;
	/** CI-359: the runs this one belongs to, when no `callChain` says it (ISubWorkflowCallChain.together). */
	together?: object;
	/** Workflow run / node that waits when the ticket reaches a Button Group gate (CI-25). */
	humanDecisionContext?: IHumanDecisionContext;
	/**
	 * CI-74: who started the run, recorded in `last_run.json` (information only, every origin counts the same):
	 * `User` (Run button), `AI Agent` (anyagent_run_ticket tool), `Workflow`. When missing, a run inside a workflow
	 * (its call chain holds a workflow frame) is recorded as `Workflow`; otherwise the record has no `runBy`.
	 */
	runBy?: TicketRunBy;
	/** CI-74: the AI agent's or workflow's name, when known. */
	runByName?: string;
	/** UI-51: set when the run is part of "Run Ticket and Its Children" (one id per batch, recorded in the run history). */
	runBatchId?: string;
	/** UI-51: the ID of the ticket "Run … and its children" was started on. */
	runBatchRootId?: string;
	/**
	 * CI-140: run only this card (its id or title): the other cards do not run (their saved values are the context),
	 * Check cards are not judged, the "After a run" status is not applied and the ticket's last run record (the tree's
	 * failure marker) is not changed. The card's value is saved as in a whole run.
	 */
	onlyFieldId?: string;
	/**
	 * CI-191: with `onlyFieldId` on an AI Agent card: "Continue": the card goes on from the progress its stopped run
	 * saved (a fresh budget for this round). Set only by the card's Continue button (CI-321: and for the repair of an issue,
	 * whose ticket has only this card), never by AI tools.
	 */
	aiAgentContinue?: boolean;
	/**
	 * CI-236: with `onlyFieldId` on an AI Agent card started from its Run / Continue button: the model, thinking and
	 * limits the card's settings panel shows. A run that would use other settings does not start (its error names both).
	 */
	aiAgentShown?: IAiAgentRunSettings;
	/**
	 * CI-189: the run was started by an AI the user allowed to run commands ("Run commands" on the AI Agent card, Agent
	 * Central "Files and Commands": full): its Shell scripts run without a person's Confirm (the permission is the
	 * approval). Never a tool parameter: set only by the AI Agent card runner and Agent Central.
	 */
	aiApprovedShell?: boolean;
	/**
	 * CI-203 (ANYAG-0879, B5): the run was started by an AI that can ask the user (an AI Agent card, Agent Central): an
	 * AI-written Shell script nobody confirmed shows a Confirm request (with the script) instead of failing; "Confirm and
	 * run" confirms it like the card's Confirm button and the step runs. Never a tool parameter.
	 */
	askShellConfirm?: (shell: IShellConfirmAsk) => Promise<IPermissionAnswer>;
}


/** CI-110: the values a ticket run started from (see `mergeRunWriteBack`). */
interface IRunWriteBackBase {
	readonly fileAtStart: Record<string, string>;
	readonly runAtStart: Record<string, string>;
}

export interface IPrimitiveExecutionStepResult {
	fieldId: string;
	fieldLabel: string;
	fieldType: string;
	output?: unknown;
	/** `skipped`: the card did not run (see `skipReason`); neither a success nor a failure (CI-78). */
	status: 'success' | 'skipped' | 'failed';
	/** CI-78: why a skipped card did not run, e.g. `disabled`. */
	skipReason?: string;
	durationMs: number;
	/** CI-357: ISO times of this card's own run (not set for a card that was skipped). */
	startedAt?: string;
	endedAt?: string;
	error?: string;
	/**
	 * CI-71: the card failed (see `error`) but its "Ignore error" switch is on: `status` is `success` so the run went on
	 * and the failure does not count; `output` is what its output variable holds.
	 */
	failureIgnored?: boolean;
	/** CI-71: "Ignore error" was on, but the failure is an exception, so it was not ignored (the note to show). */
	ignoreRefused?: string;
	details?: IPrimitiveExecutionStepDetails;
}

/** Free-form execution details of a primitive step; `commandLogs` / `logs` hold captured textual logs. */
export interface IPrimitiveExecutionStepDetails {
	commandLogs?: string;
	logs?: string;
	[key: string]: unknown;
}

/**
 * A component (`ICustomField`) together with the runtime-only execution state that the runtime records on the
 * component object while running it (shown by the editors, never part of the saved template schema).
 */
export interface IRuntimeCustomField extends ICustomField {
	previousLabels?: string[];
	lastExecutionStatus?: string;
	lastExecutionLog?: string;
	lastExecutionOutput?: unknown;
	lastExecutionDurationMs?: number;
	lastExecutionExitCode?: number;
	/** CI-168: an AI Agent node's last run record (shown in the node's component settings). */
	lastAiAgentRun?: IAiAgentRunRecord;
	lastExecutedUrl?: string;
	/** CI-357: ISO times: when the last run of this component started and when it finished. */
	lastStartedAt?: string;
	lastExecutedAt?: string;
	lastQueryRows?: unknown;
	lastSentPrompt?: unknown;
	ttsLastAudioPath?: string;
	ttsLastCacheKey?: string;
}

/** The labels a component was previously known by (`previousLabels`), or `[]`. */
function getPreviousLabels(field: IRuntimeCustomField): string[] {
	return Array.isArray(field.previousLabels) ? field.previousLabels : [];
}

export interface IHttpRequestExecutionResult {
	status: number;
	statusText: string;
	ok: boolean;
	headers: Record<string, string>;
	body: unknown;
	data: unknown;
	rawText: string;
	url: string;
	method: string;
	durationMs: number;
	error?: string;
}

export interface ITicketRunResult {
	success: boolean;
	ticketId: string;
	ticketName: string;
	title?: string;
	ticketType: string;
	entityUri: string;
	/**
	 * `waiting` / `stopped`: only for a workflow ticket (CI-80) whose flowchart waits for a person (the run goes on and
	 * is recorded when it ends) or was stopped; `success` is false for both.
	 */
	status: 'success' | 'failed' | 'waiting' | 'stopped';
	output: unknown;
	/** The cards that ran; for a workflow ticket (CI-80) the nodes that ran (`fieldType` `workflow_node`). */
	stepResults: IPrimitiveExecutionStepResult[];
	contextVariables: Record<string, unknown>;
	durationMs: number;
	error?: string;
	/** CI-80: `workflow` when the ticket is a workflow and its flowchart ran. */
	kind?: 'ticket' | 'workflow';
	/** CI-252: a successful run whose AI Agent cards left work open ('"Builder": Finished, not all done'). */
	openWork?: string;
	/** CI-252: said to the person when that kept the status as it was. */
	statusNote?: string;
	/** CI-80: the failing node of a failed workflow run. */
	failedStep?: string;
	/** CI-80: the node a waiting workflow run waits at. */
	waitingAt?: string;
	/** CI-80: the workflow engine's run (shown in the workflow editor's run history). */
	workflowRunId?: string;
	workflowRunNumber?: number;
}

export interface IPrimitiveCatalogItem {
	type: string;
	label: string;
	icon: string;
	category: 'input' | 'processing' | 'output' | 'data' | 'composite';
	description: string;
	executionBehavior: string;
	supportedInputs?: string[];
	supportedOutputs?: string[];
	/** Where the component can be placed. Omitted = both ticket templates and workflow nodes. */
	usableIn?: ('ticket' | 'node')[];
	/** Limits and caveats. */
	notes?: string[];
}

export interface IPythonExecutionResult {
	success: boolean;
	output: string;
	result?: unknown;
	exitCode: number;
	durationMs: number;
	pythonPath: string;
	error?: string;
}

/** Options of one Python script run. */
export interface IPythonScriptRunOptions {
	/**
	 * The card's "Time limit" in seconds (CI-77) as configured: the ticket's own value, else the template's (see
	 * `pickPythonTimeLimitSetting`). Empty: the default (120 s, 600 s for scripts calling the app). 0: no limit. Negative / not a number: the
	 * run fails with an error naming the setting, without running.
	 */
	readonly timeLimitSec?: unknown;
	/**
	 * CI-155: the workflow run's run folder: the script starts inside it and CREATE_TICKETS paths are relative to it
	 * ("." = the run folder). Unset: the workspace folder given, as before.
	 */
	readonly runFolderUri?: URI;
	/** CI-189: cancels only this script (anyagent_run_component Stop). */
	readonly token?: CancellationToken;
	/** CI-276: an AI started the run: the script runs inside its limit. */
	readonly ai?: ILimitedStart;
	/** CI-278: the run the script belongs to: a button in a ticket the script runs holds that run up. */
	readonly startedBy?: Pick<ISubWorkflowCallChain, 'aiCallId' | 'runIds'> & Partial<Pick<ISubWorkflowCallChain, 'frames' | 'abort' | 'together' | 'isBelowAnyCard'>>;
}

export interface IVirtualEnvResult {
	success: boolean;
	venvPath: string;
	pythonPath: string;
	output: string;
	error?: string;
}

export interface IPythonTestResult {
	success: boolean;
	version: string;
	error?: string;
}

export interface IPythonEnvironmentDetectionResult {
	isValid: boolean;
	isVenv: boolean;
	interpreterPath: string;
	venvRoot?: string;
	version?: string;
	error?: string;
}

export interface ISqliteTableOperationOptions {
	workspaceUri?: string | URI;
	ticketUri?: string | URI;
	workingDirUri?: string | URI;
	dbPath?: string;
	tableName: string;
	action: 'init_db' | 'save' | 'update' | 'insert' | 'update_header' | 'inspect_schema' | 'load' | 'load_schema' | 'delete_data' | 'drop_table' | 'list_tables' | 'query' | 'edit_rows';
	columns?: ITableColumnDefinition[];
	rows?: Array<Record<string, unknown>>;
	whereClause?: string;
	sqlQuery?: string;
	limit?: number;
	offset?: number;
	/**
	 * CI-54, `update_header`: the exact statements to run (in one transaction), from `planTableHeaderUpdate`. Absent:
	 * the runtime inspects the table and plans them itself.
	 */
	ddlStatements?: string[];
	/** CI-54, `update_header` without `ddlStatements`: `after` column name -> its name in the database. */
	columnRenames?: ReadonlyMap<string, string>;
	/**
	 * CI-133, `edit_rows`: the row changes made by hand on the card (from `planTableRowEdits`), run in one transaction;
	 * each must change exactly `expectRows` rows, else everything is rolled back.
	 */
	rowStatements?: readonly ITableRowStatement[];
	/**
	 * CI-54 / CI-134: who runs the statements and whose work log gets them. Read-only statements are never logged. A
	 * statement that changes the database is ALWAYS logged, also without this option: then as "User" with the action
	 * `SQLite <action>`, into the ticket `ticketUri` / `workingDirUri` when it is one, else into the SQL Change Log.
	 */
	sqlLog?: ISqliteSqlLogOptions;
	/** CI-276: an AI started the run: the database engine runs inside its limit. */
	ai?: ILimitedStart;
}

/** CI-54: where and as whom the SQL statements of one Data Table operation are logged. */
export interface ISqliteSqlLogOptions {
	/**
	 * The ticket folder whose work log gets the entry. A workflow file (`<ticket>/.agents/workflow.json`) means its
	 * workflow ticket. Absent or not a ticket (CI-134): the entry goes into the SQL Change Log
	 * (`<AnyAgent global folder>/logs/sql_changes.md`) instead.
	 */
	ticketUri?: string | URI;
	/** CI-134: where the change is made when that is not a ticket, e.g. `Template designer, template "Job"`. */
	source?: string;
	actor: TableSqlActor;
	actorName?: string;
	/** The Data Table component (its label). */
	component?: string;
	/** What ran the statements, e.g. "Apply columns to database". */
	action: string;
	/** The columns before a header update (when the caller inspected them already). */
	beforeColumns?: readonly ISqlTableColumn[];
	/** Secret values to mask (CI-34). */
	secrets?: readonly string[];
}

export interface ISqliteTableOperationResult {
	success: boolean;
	dbPath: string;
	tableName: string;
	action: string;
	tableExists?: boolean;
	addedColumns?: string[];
	removedColumns?: string[];
	columns?: ITableColumnDefinition[];
	rows?: Array<Record<string, unknown>>;
	isSelectQuery?: boolean;
	isPragmaQuery?: boolean;
	queryColumns?: ITableColumnDefinition[];
	queryRows?: Array<Record<string, unknown>>;
	tables?: string[];
	/** CI-316, `list_tables`: the tables and views. */
	tableList?: ITableDbRelation[];
	/** CI-316, a database server: the version, whether the table is a view, whether `rowCount` is the server's estimate. */
	serverVersion?: string;
	tableKind?: 'table' | 'view';
	rowCountEstimated?: boolean;
	/** CI-316: the password of the connection is not on this computer (or was refused): the person has to type it. */
	needsPassword?: boolean;
	rowCount?: number;
	affectedRows?: number;
	message?: string;
	error?: string;
	/** CI-54: every statement run against the database, in order (read-only internal lookups are not included). */
	statements?: ISqlStatementRecord[];
	/** CI-54: the statements ran in one transaction that was rolled back. */
	rolledBack?: boolean;
	/** CI-133, `load` / `edit_rows`: how a row is told apart (primary key, row id, or not at all, with the reason). */
	rowKey?: ITableRowKey;
	/** CI-133, `load` / `edit_rows` on a table found by its row id: the row id of each row in `rows`. */
	rowIds?: Array<number | null>;
	/** CI-134: where the statements that changed the database were logged (a ticket's work log or the SQL Change Log). */
	sqlLoggedTo?: ISqlLogDestination;
}

/** CI-134: where one operation's statements were logged. */
export interface ISqlLogDestination {
	readonly kind: 'ticket' | 'sql_change_log';
	/** The ticket folder, or the SQL Change Log file. */
	readonly uri: URI;
}

export interface ISshCommandOptions {
	workspaceUri?: string | URI;
	host: string;
	port?: number | string;
	user?: string;
	password?: string;
	command?: string;
	cwd?: string;
	action?: 'connect' | 'exec';
	timeoutSec?: number;
	/** CI-276: an AI started the run: ssh runs inside its limit on this computer. */
	ai?: ILimitedStart;
}

export interface ISshCommandResult {
	success: boolean;
	connectionFailed?: boolean;
	host: string;
	port: number;
	user: string;
	cwd: string;
	command: string;
	output: string;
	exitCode: number;
	durationMs: number;
	systemInfo?: string;
	error?: string;
}

export interface ISshBatchCommandProgress {
	index: number;
	total: number;
	command: string;
	phase: 'start' | 'done';
	cwd: string;
	rawOutput?: string;
	jsonOutput?: string;
	result?: ISshCommandResult;
}

export interface ISshBatchExecutionOptions {
	workspaceUri?: string | URI;
	host: string;
	port?: number | string;
	user?: string;
	password?: string;
	cwd?: string;
	commands: ReadonlyArray<string>;
	outputLines?: number;
	existingTerminalLog?: string;
	contextVariables?: Record<string, unknown>;
	isCancelled?: () => boolean;
	onCommandProgress?: (progress: ISshBatchCommandProgress) => void;
	/** CI-276: see ISshCommandOptions. */
	ai?: ILimitedStart;
}

export interface ISshBatchExecutionResult {
	success: boolean;
	connectionFailed?: boolean;
	host: string;
	port: number;
	user: string;
	cwd: string;
	resolvedCommands: string[];
	rawEntries: ISshRawCommandEntry[];
	jsonOutput: string;
	terminalTranscript: string;
	exitCode: number;
	durationMs: number;
	error?: string;
	failedCommandIndex?: number;
	failedCommand?: string;
}

/** CI-136: a Python built-in was called without a ticket (None or an empty text). */
function isMissingTicketArgument(target: unknown): boolean {
	return target === undefined || target === null || (typeof target === 'string' && !target.trim());
}

export interface ITicketWorkflowRuntimeService {
	readonly _serviceBrand: undefined;

	createTickets(options: ITicketCreateOptions): Promise<ITicketCreateResult>;
	createTicket(options: ITicketCreateOptions): Promise<ITicketCreateResult>;
	CREATE_TICKETS(options: ITicketCreateOptions): Promise<ITicketCreateResult>;

	/**
	 * Without `field`: a single ticket (`ITicketGetResult`), or an array of matching ticket summaries for a query object.
	 * With `field`: the value (or array of values) of that field.
	 */
	getTickets(workspaceUri: string | URI, querySpecOrTarget: unknown, field?: string): Promise<unknown>;
	/** Returns the ticket (`ticketIdOrPath` is an id / name / path string or a ticket handle object). */
	getTicket(workspaceUri: string | URI, ticketIdOrPath: unknown): Promise<ITicketGetResult>;
	/** Returns the value of `field` of the ticket, or the ticket itself when `field` is empty. */
	getTicket(workspaceUri: string | URI, ticketIdOrPath: unknown, field: string | undefined): Promise<unknown>;
	GET_TICKETS(workspaceUri: string | URI, querySpecOrTarget: unknown, field?: string): Promise<unknown>;
	GET_TICKET(workspaceUri: string | URI, ticketIdOrPath: unknown): Promise<ITicketGetResult>;
	GET_TICKET(workspaceUri: string | URI, ticketIdOrPath: unknown, field: string | undefined): Promise<unknown>;

	/** Returns the ticket's OUTPUT component values, or `null` when the ticket has none. */
	getOutputs(workspaceUri: string | URI, ticketOrId: unknown): Promise<Record<string, unknown> | null>;
	/** Returns the value of one output field (or all outputs when `field` is empty), or `null`. */
	getOutputs(workspaceUri: string | URI, ticketOrId: unknown, field: string | undefined): Promise<unknown>;
	GET_OUTPUTS(workspaceUri: string | URI, ticketOrId: unknown): Promise<Record<string, unknown> | null>;
	GET_OUTPUTS(workspaceUri: string | URI, ticketOrId: unknown, field: string | undefined): Promise<unknown>;

	runTickets(options: ITicketRunOptions): Promise<ITicketRunResult>;
	runTicket(options: ITicketRunOptions): Promise<ITicketRunResult>;
	RUN_TICKETS(options: ITicketRunOptions): Promise<ITicketRunResult>;

	getPrimitivesCatalog(workspaceUri?: string | URI): Promise<IPrimitiveCatalogItem[]>;
	GET_PRIMITIVES_CATALOG(workspaceUri?: string | URI): Promise<IPrimitiveCatalogItem[]>;

	/**
	 * CI-136: the Python built-ins (ticket Python cards and workflow Python) GET_TICKET / GET_TICKETS / GET_OUTPUTS /
	 * CREATE_TICKETS. They follow the AI tools reference and THROW on errors (missing arguments, ticket not found,
	 * unknown field, no filter), so the Python step sees the error instead of None or the input text.
	 */
	getTicketForPython(workspaceUri: string | URI, target: unknown, field?: unknown): Promise<unknown>;
	getTicketsForPython(workspaceUri: string | URI, query: Record<string, unknown>): Promise<unknown[]>;
	getOutputsForPython(workspaceUri: string | URI, target: unknown, field?: unknown): Promise<unknown>;
	createTicketForPython(options: ITicketCreateOptions): Promise<ITicketCreateResult>;

	executePythonScript(
		workspaceUri: string | URI,
		ticketUri: string | URI,
		pythonPath: string,
		code: string,
		contextVariables?: Record<string, unknown>,
		externalScripts?: string[],
		runOrigin?: ITicketRunOrigin,
		options?: IPythonScriptRunOptions
	): Promise<IPythonExecutionResult>;

	createVirtualEnv(
		workspaceUri: string | URI,
		venvName?: string
	): Promise<IVirtualEnvResult>;

	testPythonInterpreter(
		workspaceUri: string | URI,
		pythonPath: string
	): Promise<IPythonTestResult>;

	detectPythonEnvironment(
		workspaceUri: string | URI,
		candidatePath?: string
	): Promise<IPythonEnvironmentDetectionResult>;

	executeSqliteTableOperation(
		options: ISqliteTableOperationOptions
	): Promise<ISqliteTableOperationResult>;

	/** CI-134: the SQL Change Log file (database changes made outside any ticket); undefined when it can not be resolved. */
	getSqlChangeLogUri(): URI | undefined;

	executeSshCommand(
		options: ISshCommandOptions
	): Promise<ISshCommandResult>;

	executeSshBatchCommands(
		options: ISshBatchExecutionOptions
	): Promise<ISshBatchExecutionResult>;

	openInteractiveSshTerminal(
		options: ISshCommandOptions
	): Promise<void>;

	executeHttpRequest(
		field: IRuntimeCustomField,
		contextVariables: Record<string, unknown>,
		/** CI-189: cancels only this request (anyagent_run_component Stop). */
		token?: CancellationToken
	): Promise<IHttpRequestExecutionResult>;

	executeNodeComponent(
		workspaceUri: string | URI,
		workingDirUri: string | URI,
		field: IRuntimeCustomField,
		contextVariables: Record<string, unknown>,
		humanDecisionContext?: IHumanDecisionContext,
		/** CI-141: the workflow run's call chain (an AI Agent node passes it on to the runs it starts). */
		callChain?: ISubWorkflowCallChain,
		/**
		 * CI-155: the workflow run's run folder: Python and Shell cards start in it, Create Tickets paths are relative to it,
		 * Text to Speech audio is saved in it. Unset: as before.
		 */
		runFolderUri?: URI,
		/** CI-189: an AI with "Run commands" runs it (its permission is the approval of an AI-written Shell script). */
		aiOptions?: { readonly aiApprovedShell?: boolean; readonly token?: CancellationToken }
	): Promise<IPrimitiveExecutionStepResult>;

	/** CI-276: the service that runs programs inside the limit of an AI run. Throws where it is not available. */
	localPrograms(): ILocalGitService;

	/** CI-189: anyagent_run_component: one component, the workflow-node path, no ticket (aiAgent/browser/componentToolsRun.ts). */
	runComponentForAi(request: IComponentRunRequest): Promise<IComponentRunResult>;

	/**
	 * Runs a git component configuration (CI-24): resolves {variables} (with `resolve`, or from `contextVariables`),
	 * builds the argv, runs git through the shared-process git service and returns the result. Never throws.
	 * `baseDir` is the folder relative paths resolve against.
	 */
	executeGitComponent(
		config: IGitComponentConfig,
		options: { contextVariables?: Record<string, unknown>; resolve?: (text: string) => string; baseDir?: string; token?: CancellationToken; ai?: ILimitedStart }
	): Promise<IGitRunResult>;

	/**
	 * Runs a shell component configuration (CI-55). Fails without running when no marker in `confirmationMarkers`
	 * confirms this script (`confirmWhere` names where a person can confirm it). {variables} (from `resolve`, or from
	 * `contextVariables`) are passed as ANYAGENT_VAR_* environment variables, never pasted into the script. Runs in the
	 * shared process; Stop kills the process group. Never throws.
	 */
	executeShellComponent(
		config: IShellComponentConfig,
		options: { contextVariables?: Record<string, unknown>; resolve?: (text: string) => string; baseDir?: string; confirmationMarkers: readonly (string | undefined)[]; confirmWhere: string; approvedByAi?: boolean; token?: CancellationToken; ai?: ILimitedStart }
	): Promise<IShellRunResult>;

	validateAndSanitizeComponentOutput(
		fieldType: CustomFieldType | string,
		field: ICustomField | undefined,
		rawVal: unknown
	): unknown;

	cancelAllActiveOperations(reason?: string): Promise<number>;
	resetCancellation(): void;

	analyzeWorkflowPythonNodesWithAst(
		workspaceUri: string | URI,
		pythonPath: string | undefined,
		nodes: Array<{ nodeId: string; title: string; code: string; codeStartLine: number }>
	): Promise<{
		invoked: boolean;
		spansByNodeId: Map<string, Array<{ lineno: number; end_lineno: number }>>;
		syntaxErrors: Array<{ nodeId: string; title: string; line: number; message: string }>;
	}>;
}


/** The temporary folder of this computer's user. */
function tempFolderUri(): URI {
	return URI.file((processEnv['TMPDIR'] || processEnv['TEMP'] || '/tmp').replace(/[\\/]+$/, '') || '/tmp');
}

/** CI-276: a step's result with what the limit stopped: in its error, or besides it when the step went well without that. */
function withStepLimitNote<T extends { ok: boolean; error?: string }>(result: T, note: string | undefined): T & { limitNote?: string } {
	return !note ? result : result.ok ? { ...result, limitNote: note } : { ...result, error: withLimitNote(result.error, note) };
}

/** CI-306: how the text of a prompt without an answer begins (refused, or a reply without an answer). The step fails; the ticket's own rows never take the place of the answer. */
const AI_NO_ANSWER = '[AI Execution Error, no answer: ';

export class TicketWorkflowRuntime implements ITicketWorkflowRuntimeService {
	declare readonly _serviceBrand: undefined;


	private _cancelEpoch = 0;
	private readonly _activeTerminals = new Set<{ terminal: IRunTerminal; abort: () => void; label: string }>();
	private readonly _activeAbortControllers = new Set<AbortController>();

	constructor(
		@IEntityPersistenceService private readonly entityPersistenceService: IEntityPersistenceService,
		@ICustomModulesService private readonly customModulesService: ICustomModulesService,
		@IFileService private readonly fileService: IFileService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@ILogService private readonly logService: ILogService,
		@IWorkspacesExplorerService private readonly workspacesExplorerService: IWorkspacesExplorerService,
		@ITerminalService private readonly terminalService: ITerminalService
	) { }

	resetCancellation(): void {
		// Cancellation uses monotonic _cancelEpoch so new operations are automatically valid
	}

	async cancelAllActiveOperations(reason?: string): Promise<number> {
		this._cancelEpoch++;
		const cancelReason = reason || 'Execution stopped by user';
		let terminatedCount = 0;

		if (this._activeAbortControllers.size > 0) {
			for (const controller of Array.from(this._activeAbortControllers)) {
				try {
					controller.abort(new Error(cancelReason));
					terminatedCount++;
				} catch { }
			}
			this._activeAbortControllers.clear();
		}

		if (this._activeTerminals.size > 0) {
			for (const entry of Array.from(this._activeTerminals)) {
				terminatedCount++;
				try {
					entry.terminal.sendText?.('\x03', false);
				} catch { }
				try {
					entry.abort();
				} catch { }
				try {
					entry.terminal.dispose?.();
				} catch { }
			}
			this._activeTerminals.clear();
		}

		this.logService.info(`[TicketWorkflowRuntime] cancelAllActiveOperations (${cancelReason}): terminated ${terminatedCount} in-flight task(s)/terminal(s).`);
		return terminatedCount;
	}

	/**
	 * 1. createTicket:
	 * Creates a new ticket entity in the workspace based on a schema (custom module or built-in).
	 */
	async createTicket(options: ITicketCreateOptions): Promise<ITicketCreateResult> {
		try {
			const wsUri = this._toUri(options.workspaceUri);
			const title = options.title?.trim() || 'New Ticket';
			const ticketType = options.ticketType?.trim() || 'task';

			// Freestyle tickets can only be created manually in the UI (create dialog), never by workflows, Python or AI tools
			const reservedTypeError = getProgrammaticTicketTypeError(ticketType);
			if (reservedTypeError) {
				throw new Error(reservedTypeError);
			}

			// 1. Locate schema definition (normalize spaces, hyphens, and underscores so "Job_Filter", "Job Filter", and "job-filter" all match)
			const allModules = await this.customModulesService.getCustomModules(wsUri);
			const matchedModule = this._findMatchingCustomModule(allModules, ticketType);
			const reservedTemplateError = getTemplateCreateTypeError(matchedModule);
			if (reservedTemplateError) {
				// A (legacy) template whose name clashes with a built-in ticket type (Freestyle or sub_workflow) would produce a ticket read as that type
				throw new Error(reservedTemplateError);
			}
			// CI-154: a built-in type (Task, Workflow, ...) is created even when its template file is missing
			const builtInType = matchedModule ? undefined : findTicketTypeTemplate(BUILT_IN_TICKET_TYPES, ticketType);
			const canonicalTicketType = matchedModule ? matchedModule.id : (builtInType?.id ?? ticketType);

			// 2. Prepare target parent folder path & find root workspace URI
			const targetSubPath = (options.targetPath || '').trim().replace(/^\/+|\/+$/g, '');
			const parentFolderUri = targetSubPath ? URI.joinPath(wsUri, targetSubPath) : wsUri;

			if (isSubWorkflowTicketType(ticketType)) {
				return await this._createSubWorkflowTicket(options, parentFolderUri, title);
			}
			// CI-154: a type no template has is refused (it used to create a ticket of that unknown type, with no cards)
			if (!matchedModule && !builtInType) {
				throw new Error(ticketTypeNotFoundError(ticketType, allModules));
			}
			const rootWsUri = await this.workspacesExplorerService.findWorkspaceRootUri(parentFolderUri);

			// 3. Generate sequential ticket ID and code matching workspace convention (e.g. NEOWO-0011)
			const { name: seqCode, code: activeCode } = await this.workspacesExplorerService.generateNextSequentialName(parentFolderUri, ticketType);
			const ticketCode = seqCode; // e.g. "NEOWO-0011"
			const ticketEntityCode = activeCode; // e.g. "NEOWO"

			// Folder name: if user explicitly provided a folder name, use it; otherwise use the sequential ticket code (e.g. "NEOWO-0011")
			const folderName = (options.folderName || options.name || ticketCode).replace(/[^a-zA-Z0-9_-]/g, '-');
			const ticketFolderUri = URI.joinPath(parentFolderUri, folderName);

			// Collision check: verify if the target ticket folder already exists
			const folderExists = await this.fileService.exists(ticketFolderUri);
			if (folderExists) {
				const errMsg = `Ticket '${folderName}' already exists at path '${parentFolderUri.fsPath}'. Cannot create duplicate ticket with the same name. Please specify a different title or target path.`;
				this.logService.warn(`[TicketWorkflowRuntime] ${errMsg}`);
				return {
					success: false,
					ticketId: '',
					ticketName: folderName,
					ticketType: ticketType,
					entityUri: ticketFolderUri.toString(),
					targetFolder: ticketFolderUri.fsPath,
					fields: {},
					error: errMsg
				};
			}

			// Update persistent monotonic sequence in .agents/sequences.json
			const numMatch = ticketCode.match(/-(\d+)$/);
			if (numMatch) {
				const num = parseInt(numMatch[1], 10);
				if (!isNaN(num)) {
					await this.workspacesExplorerService.updateWorkspaceSequence(rootWsUri, activeCode, num);
				}
			}

			// 4. Initialize field values and customMetadata
			const customMetadata: Record<string, string> = {};
			const initialFields = { ...(options.parameters || {}), ...(options.fieldValues || {}) };
			const normalizeKeyForLookup = (s: string) => s.trim().toLowerCase().replace(/[-_\s]+/g, '_');
			const lookupInitialField = (key?: string): unknown => {
				if (!key) { return undefined; }
				if (initialFields[key] !== undefined) { return initialFields[key]; }
				const norm = normalizeKeyForLookup(key);
				for (const [ik, iv] of Object.entries(initialFields)) {
					if (normalizeKeyForLookup(ik) === norm) {
						return iv;
					}
				}
				return undefined;
			};

			if (matchedModule?.fields && Array.isArray(matchedModule.fields)) {
				for (const f of matchedModule.fields) {
					const fKey = f.label || f.id;
					if (f.type === 'parameters' && f.parameters) {
						const paramObj: Record<string, unknown> = {};
						for (const p of f.parameters) {
							const pKey = p.name || p.id;
							const matchedVal = lookupInitialField(pKey) ?? lookupInitialField(p.label);
							const hasMatched = matchedVal !== undefined && matchedVal !== null && (typeof matchedVal !== 'string' || matchedVal.trim() !== '');
							const hasDefault = p.defaultValue !== undefined && p.defaultValue !== null && (typeof p.defaultValue !== 'string' || String(p.defaultValue).trim() !== '');
							const pVal = hasMatched ? matchedVal : (hasDefault ? p.defaultValue : (matchedVal ?? ''));
							paramObj[pKey] = pVal;
						}
						customMetadata[fKey] = JSON.stringify(paramObj);
					} else if (f.type === 'browser') {
						const urlVal = initialFields[fKey] || f.defaultUrl || '';
						const contentVal = (isWorkflowRecord(initialFields[fKey]) && initialFields[fKey].content)
							? initialFields[fKey].content
							: (typeof initialFields[fKey] === 'string' && initialFields[fKey].trim() ? initialFields[fKey] : '');
						// Credentials stay in the template (the run falls back to them); the ticket keeps only its own
						customMetadata[fKey] = JSON.stringify({
							url: String(urlVal),
							content: String(contentVal),
							credentials: [],
							lastFetched: contentVal ? new Date().toISOString() : ''
						});
					} else if (f.type === 'python') {
						const codeVal = (typeof initialFields[fKey] === 'string' ? initialFields[fKey] : '') || f.pythonCode || f.defaultContent || '';
						customMetadata[fKey] = JSON.stringify({
							pythonPath: f.pythonPath || '',
							pythonEnvMode: f.pythonEnvMode || 'existing',
							code: String(codeVal),
							output: '',
							exitCode: undefined,
							durationMs: undefined,
							lastExecuted: ''
						});
					} else if (f.type === 'prompt') {
						const passedVal = initialFields[fKey] ?? initialFields[f.id];
						const preInjectedPrompt = f.defaultContent || '';
						let userPrompts: string[] = (Array.isArray(f.defaultUserPrompts) && f.defaultUserPrompts.length > 0)
							? [...f.defaultUserPrompts]
							: [f.defaultUserPrompt || ''];
						if (Array.isArray(passedVal)) {
							userPrompts = passedVal.map(item => String(item ?? ''));
						} else if (typeof passedVal === 'string' && passedVal.trim()) {
							userPrompts = [passedVal];
						} else if (isWorkflowRecord(passedVal)) {
							if (Array.isArray(passedVal.userPrompts)) {
								userPrompts = passedVal.userPrompts.map((item: unknown) => String(item ?? ''));
							} else if (passedVal.userPrompt !== undefined) {
								userPrompts = [String(passedVal.userPrompt)];
							}
						}
						const nonEmpty = userPrompts.map(s => (s || '').trim()).filter(s => s.length > 0);
						const userPrompt = userPrompts.length <= 1
							? (userPrompts[0] || '')
							: nonEmpty.map((s, i) => `[User Input #${i + 1}]:\n${s}`).join('\n\n');
						customMetadata[fKey] = JSON.stringify({
							userPrompt,
							userPrompts,
							preInjectedPrompt,
							prompt: String(preInjectedPrompt || userPrompt),
							targetProvider: f.targetProvider || (f.targetModel ? '' : (getGlobalDefaultModel()?.providerId || '')),
							targetModel: f.targetModel || resolveDefaultModelId(f.targetProvider, 'gpt-4o'),
							output: ''
						});
					} else if (f.type === 'tts') {
						let ttsVal = f.defaultContent || '';
						let ttsDisplayVal = f.ttsDisplayText || '';
						const passedVal = initialFields[fKey] ?? initialFields[f.id];
						if (typeof passedVal === 'string' && passedVal.trim()) {
							ttsVal = passedVal;
						} else if (isWorkflowRecord(passedVal)) {
							if (passedVal.text !== undefined) { ttsVal = String(passedVal.text); }
							if (passedVal.displayText !== undefined) { ttsDisplayVal = String(passedVal.displayText); }
							else if (passedVal.ttsDisplayText !== undefined) { ttsDisplayVal = String(passedVal.ttsDisplayText); }
						}
						customMetadata[fKey] = JSON.stringify({
							text: String(ttsVal),
							displayText: String(ttsDisplayVal),
							ttsShowSpeechTextInTicket: Boolean(f.ttsShowSpeechTextInTicket),
							targetCredentialId: f.targetCredentialId || '',
							targetProvider: f.targetProvider || 'gemini',
							targetModel: f.targetModel || '',
							ttsFormat: f.ttsFormat || 'mp3',
							ttsVoice: f.ttsVoice || (f.targetModel ? 'Kore' : ''),
							ttsLanguage: f.ttsLanguage || '',
							ttsAutoPlay: Boolean(f.ttsAutoPlay),
							audioFileName: '',
							audioRelativePath: '',
							lastGenerated: '',
							lastSynthesizedText: ''
						});
					} else if (f.type === 'media_player') {
						let mediaPath = f.mediaFilePath || '';
						let mediaName = f.mediaFileName || '';
						let mediaRate = typeof f.mediaPlaybackRate === 'number' ? f.mediaPlaybackRate : 1.0;
						const passedVal = initialFields[fKey] ?? initialFields[f.id];
						if (typeof passedVal === 'string' && passedVal.trim()) {
							mediaPath = passedVal.trim();
							mediaName = mediaPath.split(/[\\/]/).pop() || mediaPath;
						} else if (isWorkflowRecord(passedVal)) {
							if (passedVal.mediaFilePath !== undefined) { mediaPath = String(passedVal.mediaFilePath); }
							else if (passedVal.filePath !== undefined) { mediaPath = String(passedVal.filePath); }
							if (passedVal.mediaFileName !== undefined) { mediaName = String(passedVal.mediaFileName); }
							else if (passedVal.fileName !== undefined) { mediaName = String(passedVal.fileName); }
							if (typeof passedVal.mediaPlaybackRate === 'number') { mediaRate = passedVal.mediaPlaybackRate; }
						}
						const detected = detectMediaFileInfo(mediaName || mediaPath, f.mediaMimeType);
						customMetadata[fKey] = JSON.stringify({
							mediaFilePath: mediaPath,
							mediaFileName: mediaName || (mediaPath ? (mediaPath.split(/[\\/]/).pop() || mediaPath) : ''),
							mediaKind: f.mediaKind || detected.kind,
							mediaMimeType: f.mediaMimeType || detected.mimeType,
							mediaPlaybackRate: mediaRate,
							mediaAutoPlay: Boolean(f.mediaAutoPlay)
						});
					} else if (f.type === 'voice_note') {
						const clips = Array.isArray(f.voiceClips) ? f.voiceClips : [];
						const combinedTranscript = f.voiceTranscript || clips.map(c => (c.transcript || '').trim()).filter(Boolean).join('\n\n');
						customMetadata[fKey] = JSON.stringify({
							voiceClips: clips,
							voiceTranscript: combinedTranscript,
							voiceAutoTranscribe: f.voiceAutoTranscribe !== false,
							voicePlaybackRate: typeof f.voicePlaybackRate === 'number' ? f.voicePlaybackRate : 1.0
						});
					} else if (f.type === 'ssh') {
						let sshHost = f.sshHost || '';
						let sshPort: number | string = f.sshPort || 22;
						let sshUser = f.sshUser || 'root';
						let sshPassword = f.sshPassword || '';
						let sshCwd = f.sshCwd || '';
						let sshCommands = normalizeSshCommandsList(f.sshCommands, f.sshCommand || f.defaultContent || '');
						let sshOutputLines = typeof f.sshOutputLines === 'number' && f.sshOutputLines > 0 ? f.sshOutputLines : 50;
						const passedVal = initialFields[fKey] ?? initialFields[f.id];
						if (typeof passedVal === 'string' && passedVal.trim()) {
							sshCommands = [passedVal.trim()];
						} else if (Array.isArray(passedVal)) {
							sshCommands = normalizeSshCommandsList(passedVal);
						} else if (isWorkflowRecord(passedVal)) {
							const pv = normalizeSshTicketValue(passedVal) ?? {};
							if (pv.sshHost !== undefined) { sshHost = String(pv.sshHost ?? ''); }
							if (pv.sshPort !== undefined) { sshPort = pv.sshPort ?? 22; }
							if (pv.sshUser !== undefined) { sshUser = String(pv.sshUser ?? 'root'); }
							if (pv.sshPassword !== undefined) { sshPassword = String(pv.sshPassword ?? ''); }
							if (pv.sshCwd !== undefined) { sshCwd = String(pv.sshCwd ?? ''); }
							if (Array.isArray(pv.sshCommands)) {
								sshCommands = normalizeSshCommandsList(pv.sshCommands);
							} else if (pv.sshCommand !== undefined) {
								sshCommands = normalizeSshCommandsList(undefined, String(pv.sshCommand ?? ''));
							}
							if (pv.sshOutputLines !== undefined) {
								const parsedN = Number(pv.sshOutputLines);
								if (!isNaN(parsedN) && parsedN > 0) { sshOutputLines = Math.floor(parsedN); }
							}
						}
						customMetadata[fKey] = JSON.stringify({
							sshHost,
							sshPort: Number(sshPort) || 22,
							sshUser,
							sshPassword,
							sshCwd,
							sshCommand: sshCommands[0] || '',
							sshCommands,
							sshOutputLines,
							sshQuickCommands: normalizeSshQuickCommands(f.sshQuickCommands),
							sshOutput: '',
							sshLastRawOutput: '',
							sshLastRawEntries: [],
							sshLastOutput: '',
							history: []
						});
					} else if (f.type === 'http_request') {
						// Same property names as the template config; start from the template, then apply the passed value.
						const httpValue: Record<string, unknown> = {};
						for (const key of HTTP_REQUEST_CONFIG_KEYS) {
							const templateVal: unknown = Reflect.get(f, key);
							if (templateVal !== undefined) {
								httpValue[key] = templateVal;
							}
						}
						if (!httpValue.httpUrl && f.defaultUrl) {
							httpValue.httpUrl = f.defaultUrl;
						}
						const passedVal = initialFields[fKey] ?? initialFields[f.id];
						if (typeof passedVal === 'string' && /^https?:\/\//i.test(passedVal.trim())) {
							httpValue.httpUrl = passedVal.trim();
						} else if (isWorkflowRecord(passedVal)) {
							const pv = normalizeHttpTicketValue(passedVal) ?? {};
							for (const key of HTTP_REQUEST_CONFIG_KEYS) {
								if (pv[key] !== undefined) {
									httpValue[key] = key === 'httpBodyContent' && typeof pv[key] !== 'string' ? JSON.stringify(pv[key]) : pv[key];
								}
							}
							if (passedVal.body !== undefined && typeof passedVal.body !== 'string' && httpValue.httpBodyContent === undefined) {
								httpValue.httpBodyContent = JSON.stringify(passedVal.body);
							}
						}
						httpValue.httpMethod = String(httpValue.httpMethod || 'GET').toUpperCase();
						httpValue.httpUrl = httpValue.httpUrl || '';
						customMetadata[fKey] = JSON.stringify(httpValue);
					} else if (f.type === 'table') {
						const passedVal = lookupInitialField(fKey) ?? lookupInitialField(f.id) ?? lookupInitialField(f.outputVariableName);
						const isBoundSqlite = f.tableDbEngine !== 'none' && Boolean(f.tableDbPath && f.tableDbPath.trim());
						let rowsVal: unknown[] = !isBoundSqlite && Array.isArray(f.tableRows) ? f.tableRows : [];
						if (Array.isArray(passedVal)) {
							rowsVal = passedVal;
						} else if (isWorkflowRecord(passedVal) && Array.isArray(passedVal.rows)) {
							rowsVal = passedVal.rows;
						}
						customMetadata[fKey] = JSON.stringify({
							columns: Array.isArray(f.tableColumns) ? f.tableColumns : [],
							rows: rowsVal,
							dbEngine: f.tableDbEngine || 'sqlite',
							dbPath: f.tableDbPath || '',
							tableName: f.tableDbTableName || (isServerDatabase(f.tableDbPath) ? '' : this._cleanKey(fKey) || 'ticket_table'),
							...(f.tableDbTables ? { dbTables: f.tableDbTables } : {}),
							autoSyncDb: Boolean(f.tableAutoSyncDb),
							sqlQuery: f.tableSqlQuery || '',
							sqlOutput: ''
						});
					} else if (f.type === 'output') {
						const passedVal = initialFields[fKey] ?? initialFields[f.id];
						if (passedVal !== undefined) {
							customMetadata[fKey] = typeof passedVal === 'object' ? JSON.stringify(passedVal) : String(passedVal);
						} else {
							customMetadata[fKey] = JSON.stringify({});
						}
					} else {
						// CI-158: by label or id, spelled with any case / spaces / `-` / `_` (the same match as the leftovers below)
						const passedVal = lookupInitialField(fKey) ?? lookupInitialField(f.id);
						if (passedVal !== undefined) {
							customMetadata[fKey] = typeof passedVal === 'object' && passedVal !== null ? JSON.stringify(passedVal) : String(passedVal);
						}
					}
				}
			}

			// Apply any additional passed-in custom fields (exclude parameter names that belong to parameters primitives)
			const knownParamNames = new Set<string>();
			const knownParamNorms = new Set<string>();
			if (matchedModule?.fields) {
				for (const f of matchedModule.fields) {
					if (f.type === 'parameters' && Array.isArray(f.parameters)) {
						for (const p of f.parameters) {
							if (p.name) { knownParamNames.add(p.name); knownParamNorms.add(normalizeKeyForLookup(p.name)); }
							if (p.id) { knownParamNames.add(p.id); knownParamNorms.add(normalizeKeyForLookup(p.id)); }
							if (p.label) { knownParamNames.add(p.label); knownParamNorms.add(normalizeKeyForLookup(p.label)); }
						}
					}
				}
			}

			// CI-158: a value the template's fields took (matched by label OR id) is stored under that field only. It used to
			// be stored a second time under its own key when that was the field id (e.g. `description` for the field
			// "Specification Content": an extra `description` value next to the card, holding the whole text again).
			const templateFieldNorms = new Set<string>();
			for (const f of matchedModule?.fields ?? []) {
				for (const name of [f.id, f.label]) {
					if (name) { templateFieldNorms.add(normalizeKeyForLookup(name)); }
				}
			}
			// CI-158 (one rule for `description`): a value whose name matches a template field fills that field, never the
			// built-in Description. Only when the template has no such field does a value named `description` fill the
			// ticket's built-in Description (unless `options.description` gives it); it is not also kept as a value.
			let descriptionFromValues: string | undefined;
			for (const [k, v] of Object.entries(initialFields)) {
				const norm = normalizeKeyForLookup(k);
				if (templateFieldNorms.has(norm) || knownParamNames.has(k) || knownParamNorms.has(norm)) {
					continue;
				}
				if (norm === 'description') {
					if (descriptionFromValues === undefined && v !== undefined && v !== null) {
						descriptionFromValues = typeof v === 'object' ? JSON.stringify(v) : String(v);
					}
					continue;
				}
				if (customMetadata[k] === undefined) {
					customMetadata[k] = typeof v === 'object' ? JSON.stringify(v) : String(v);
				}
			}

			// 5. Persist entity files via entityPersistenceService
			const snapshot: IBaseEntitySnapshot = {
				entityUri: ticketFolderUri.toString(),
				entityName: folderName,
				title: title,
				ticketId: ticketCode,
				entityCode: ticketEntityCode,
				entityType: canonicalTicketType,
				status: options.status || (matchedModule?.statuses?.[0]?.label) || 'Todo',
				priority: options.priority || 'Medium',
				description: options.description || (descriptionFromValues?.trim() ? descriptionFromValues : undefined) || `${matchedModule?.name || ticketType}: ${title}`,
				belongsToWorkspaceUri: rootWsUri.toString(),
				typeDefinition: matchedModule ? `.agents/entity_type/${matchedModule.id}.yaml` : undefined,
				typePrompt: matchedModule?.prompt,
				customMetadata: customMetadata
			};

			await this.entityPersistenceService.writeEntity4MDFiles(snapshot, parentFolderUri, true, options.createdBy ?? 'Workflow');

			this.logService.info(`[TicketWorkflowRuntime] Created ticket '${ticketCode}' (${title}) at ${ticketFolderUri.fsPath}`);

			const createdAt = new Date().toISOString();
			const ticketResult: ITicketCreateResult = {
				success: true,
				ticketId: ticketCode,
				ticketName: folderName,
				ticketType: canonicalTicketType,
				title: title,
				status: snapshot.status || 'Todo',
				createdAt: createdAt,
				entityUri: ticketFolderUri.toString(),
				targetFolder: ticketFolderUri.fsPath,
				parameters: initialFields,
				fields: customMetadata,
				isHandle: true
			};

			if (options.autoRun) {
				const runRes = await this.runTicket({
					workspaceUri: options.workspaceUri,
					ticketIdOrPath: ticketCode,
					inputParams: options.parameters || options.fieldValues,
					...(options.aiLimit ? { callChain: withAiRunLimit(createSubWorkflowCallChain(), options.aiLimit) } : {}),
					runBy: options.runBy,
					runByName: options.runByName
				});
				if (runRes.success) {
					return {
						...ticketResult,
						status: 'Success',
						fields: runRes.fields || customMetadata,
						// (a `null` output is passed through unchanged, as before)
						outputs: (runRes.output !== undefined && typeof runRes.output === 'object') ? runRes.output as Record<string, unknown> : this._extractTicketOutputs(runRes.fields || customMetadata, matchedModule)
					};
				}
			}

			return ticketResult;
		} catch (err) {
			this.logService.error(`[TicketWorkflowRuntime] Failed to create ticket:`, err);
			return {
				success: false,
				ticketId: '',
				ticketName: '',
				ticketType: options.ticketType,
				entityUri: '',
				targetFolder: '',
				fields: {},
				error: err.message || String(err)
			};
		}
	}

	/**
	 * 2. getTicket:
	 * Fetches detailed ticket data, custom metadata, and execution outputs by ticketId, name, path, or ticket handle.
	 */
	async getTicket(workspaceUri: string | URI, ticketIdOrPath: unknown): Promise<ITicketGetResult>;
	async getTicket(workspaceUri: string | URI, ticketIdOrPath: unknown, field: string | undefined): Promise<unknown>;
	async getTicket(workspaceUri: string | URI, ticketIdOrPath: unknown, field?: string): Promise<unknown> {
		let rawIdentifier = '';
		try {
			// CI-136: no workspace (GET_OUTPUTS without workspace_uri): only the open workspaces are searched; an empty
			// workspace used to become "/" and its children were scanned
			const wsGiven = typeof workspaceUri === 'string' ? workspaceUri.trim() !== '' : !!workspaceUri;
			const wsUri = this._toUri(workspaceUri);
			let directEntityUri: URI | undefined;

			if (isWorkflowRecord(ticketIdOrPath)) {
				rawIdentifier = String(
					ticketIdOrPath.ticketId ||
					ticketIdOrPath.ticketName ||
					ticketIdOrPath.ticket_id ||
					ticketIdOrPath.ticket_name ||
					ticketIdOrPath.id ||
					ticketIdOrPath.title ||
					''
				).trim();
				const uriCand = ticketIdOrPath.entityUri || ticketIdOrPath.targetFolder || ticketIdOrPath.path;
				if (uriCand && typeof uriCand === 'string' && uriCand.trim()) {
					const parsedCand = this._toUri(uriCand.trim());
					if (await this.fileService.exists(parsedCand)) {
						directEntityUri = parsedCand;
					}
				}
			} else {
				rawIdentifier = String(ticketIdOrPath ?? '').trim();
			}

			const needle = rawIdentifier.toLowerCase();

			// Build prioritized search roots: current dir, parent workspace root, up to 3 parent folders, and all registered workspaces
			const searchRoots: URI[] = [];
			const seenRoots = new Set<string>();
			const addRoot = (u?: URI) => {
				if (!u) { return; }
				const cleanU = u.path.endsWith('/.agents') ? URI.joinPath(u, '..') : u;
				const key = cleanU.toString().toLowerCase();
				if (!seenRoots.has(key)) {
					seenRoots.add(key);
					searchRoots.push(cleanU);
				}
			};

			// the workspace of workspaceUri: its tickets win over same-named tickets elsewhere
			const ownRoots: URI[] = [];
			if (wsGiven) {
				addRoot(wsUri);
				ownRoots.push(wsUri);
				try {
					const rootWs = await this.workspacesExplorerService.findWorkspaceRootUri(wsUri);
					addRoot(rootWs);
					ownRoots.push(rootWs);
				} catch { }
				let curParent = wsUri.path.endsWith('/.agents') ? URI.joinPath(wsUri, '..') : wsUri;
				for (let depth = 0; depth < 3; depth++) {
					const nextParent = URI.joinPath(curParent, '..');
					if (nextParent.toString() === curParent.toString()) { break; }
					addRoot(nextParent);
					curParent = nextParent;
				}
			}
			try {
				const allWs = await this.workspacesExplorerService.getWorkspaces();
				for (const w of allWs) {
					if (w.uri) { addRoot(w.uri); }
				}
			} catch { }

			// 1. Search in cached snapshots first
			const allSnapshots = this.entityPersistenceService.getAllSnapshots();
			// ANYAG-0375: a ticket ID held by several tickets is never resolved to the first one found: the one inside
			// workspaceUri wins; otherwise it is an error listing their paths
			let matched: IBaseEntitySnapshot | undefined;
			if (directEntityUri) {
				// a ticket handle with an existing entityUri names exactly that folder
				const directStr = directEntityUri.toString().toLowerCase();
				matched = allSnapshots.find(s => s.entityUri?.toLowerCase() === directStr);
			} else if (needle) {
				const byFolder = new Map<string, IBaseEntitySnapshot>();
				for (const s of allSnapshots) {
					if (s.ticketId?.toLowerCase() === needle) {
						const folderKey = String(s.entityUri || '').replace(/\/(\.agents\/)?ticket\.md$/i, '').replace(/\/+$/, '').toLowerCase();
						if (!byFolder.has(folderKey)) {
							byFolder.set(folderKey, s);
						}
					}
				}
				const sameId = [...byFolder.values()];
				if (sameId.length > 1) {
					const wsKey = wsUri.toString().replace(/\/+$/, '').toLowerCase();
					const inWorkspace = !wsGiven ? [] : sameId.filter(s => (s.belongsToWorkspaceUri || '').replace(/\/+$/, '').toLowerCase() === wsKey || String(s.entityUri || '').toLowerCase().startsWith(wsKey + '/'));
					if (inWorkspace.length === 1) {
						matched = inWorkspace[0];
					} else {
						const paths = (inWorkspace.length > 1 ? inWorkspace : sameId).map(s => { try { return URI.parse(s.entityUri).fsPath; } catch { return s.entityUri; } });
						return {
							success: false,
							ticketId: rawIdentifier,
							ticketName: '',
							ticketType: '',
							entityUri: '',
							title: '',
							description: '',
							status: '',
							priority: '',
							customMetadata: {},
							error: `Ambiguous ticket: ${paths.length} tickets have the ID '${rawIdentifier}' (${paths.join(', ')}). Pass the absolute folder path (or file:// URI) of the one you mean instead of the ID.`
						};
					}
				} else {
					matched = sameId[0];
				}
			}

			if (!matched && needle && !directEntityUri) {
				const isMatch = (s: IBaseEntitySnapshot) =>
					s.ticketId?.toLowerCase() === needle ||
					s.entityName.toLowerCase() === needle ||
					s.title?.toLowerCase() === needle ||
					s.entityUri.toLowerCase() === needle ||
					s.entityUri.toLowerCase().endsWith('/' + needle);

				const rootPrefixes = searchRoots.map(r => r.toString().toLowerCase());
				const wsMatches = allSnapshots.filter(s => {
					const sWs = (s.belongsToWorkspaceUri || '').toLowerCase();
					const sUri = (s.entityUri || '').toLowerCase();
					const inWs = rootPrefixes.some(prefix => sWs === prefix || sUri.startsWith(prefix));
					return inWs && isMatch(s);
				});

				const candidates = wsMatches.length > 0 ? wsMatches : allSnapshots.filter(isMatch);
				if (candidates.length > 1) {
					const exactIdMatch = candidates.find(c => c.ticketId?.toLowerCase() === needle || c.entityName.toLowerCase() === needle);
					if (exactIdMatch) {
						matched = exactIdMatch;
					} else {
						const matchedIds = candidates.map(c => c.ticketId || c.entityName);
						return {
							success: false,
							ticketId: rawIdentifier,
							ticketName: '',
							ticketType: '',
							entityUri: '',
							title: '',
							description: '',
							status: '',
							priority: '',
							customMetadata: {},
							error: `Ambiguous ticket: found ${candidates.length} tickets matching name '${rawIdentifier}' (${matchedIds.join(', ')}). Pass the ticket ID or the absolute folder path (or file:// URI) of the one you mean.`
						};
					}
				} else if (candidates.length === 1) {
					matched = candidates[0];
				}
			}

			// CI-136: a ticket the app has not loaded yet is not in the snapshot cache; the workspace ticket index (the one
			// "Go to Ticket" uses, every ticket of every open workspace at any depth) is matched the same way
			let indexUri: URI | undefined;
			if (!matched && needle && !directEntityUri) {
				try {
					const index = await this.workspacesExplorerService.getTicketSearchIndex();
					const hits = index.entries.filter(e => {
						const u = e.resource.toString().toLowerCase();
						return e.ticketId?.toLowerCase() === needle || resourceBasename(e.resource).toLowerCase() === needle || (e.title || '').toLowerCase() === needle || u === needle || u.endsWith('/' + needle);
					});
					const rootKeys = ownRoots.map(r => r.toString().toLowerCase().replace(/\/+$/, ''));
					const inRoots = wsGiven ? hits.filter(e => rootKeys.some(k => e.resource.toString().toLowerCase().startsWith(k + '/'))) : [];
					const candidates = inRoots.length > 0 ? inRoots : hits;
					const exact = candidates.filter(e => e.ticketId?.toLowerCase() === needle || resourceBasename(e.resource).toLowerCase() === needle);
					const notFound = (error: string) => ({ success: false, ticketId: rawIdentifier, ticketName: '', ticketType: '', entityUri: '', title: '', description: '', status: '', priority: '', customMetadata: {}, error });
					if (exact.length === 1 || (exact.length === 0 && candidates.length === 1)) {
						indexUri = (exact[0] ?? candidates[0]).resource;
					} else if (exact.length > 1) {
						return notFound(`Ambiguous ticket: ${exact.length} tickets have the ID '${rawIdentifier}' (${exact.map(e => e.resource.fsPath).join(', ')}). Pass the absolute folder path (or file:// URI) of the one you mean instead of the ID.`);
					} else if (candidates.length > 1) {
						return notFound(`Ambiguous ticket: found ${candidates.length} tickets matching name '${rawIdentifier}' (${candidates.map(e => e.ticketId || resourceBasename(e.resource)).join(', ')}). Pass the ticket ID or the absolute folder path (or file:// URI) of the one you mean.`);
					}
				} catch { }
			}

			// 2. If not found in snapshot cache, try direct path in searchRoots or scan workspace children
			let ticketUri: URI | undefined = directEntityUri || (matched ? URI.parse(matched.entityUri) : indexUri);
			if (ticketUri && !(await this.fileService.exists(ticketUri))) {
				ticketUri = undefined;
			}

			if (!ticketUri && rawIdentifier) {
				// 2a. Check if rawIdentifier is already an absolute path or file:// URI
				if (rawIdentifier.startsWith('file://') || rawIdentifier.startsWith('/')) {
					const absCand = this._toUri(rawIdentifier);
					if (await this.fileService.exists(absCand)) {
						ticketUri = absCand;
					}
				}

				// 2b. Check direct subfolder under each searchRoot (e.g. <workspace>/FINDJ-0002)
				if (!ticketUri) {
					for (const rootUri of searchRoots) {
						const candidateUri = URI.joinPath(rootUri, rawIdentifier);
						if (await this.fileService.exists(candidateUri)) {
							const hasAgentsTicket = await this.fileService.exists(URI.joinPath(candidateUri, '.agents', 'ticket.md'));
							const hasRootTicket = await this.fileService.exists(URI.joinPath(candidateUri, 'ticket.md'));
							const hasReadme = await this.fileService.exists(URI.joinPath(candidateUri, '.agents', 'README.md'));
							if (hasAgentsTicket || hasRootTicket || hasReadme) {
								ticketUri = candidateUri;
								break;
							}
						}
					}
				}

				// 2c. Scan children across searchRoots
				if (!ticketUri) {
					for (const rootUri of searchRoots) {
						try {
							const wsChildren = await this.workspacesExplorerService.scanWorkspaceChildren(rootUri, true);
							const matchingChildren: { id: string; name: string; uri: URI }[] = [];
							for (const child of wsChildren) {
								if (child.type === 'file' || child.type === 'folder') { continue; }
								const snap = this.workspacesExplorerService.getMetadataSnapshot(child.uri);
								const titleMatch = snap?.title?.toLowerCase() === needle;
								const idMatch = child.name.toLowerCase() === needle || snap?.ticketId?.toLowerCase() === needle;
								if (titleMatch || idMatch) {
									matchingChildren.push(child);
								}
							}
							if (matchingChildren.length === 1) {
								ticketUri = matchingChildren[0].uri;
								break;
							} else if (matchingChildren.length > 1) {
								const exactChild = matchingChildren.find(c => c.name.toLowerCase() === needle);
								if (exactChild) {
									ticketUri = exactChild.uri;
									break;
								}
							}
						} catch { }
					}
				}
			}

			if (!ticketUri) {
				return {
					success: false,
					ticketId: rawIdentifier,
					ticketName: '',
					ticketType: '',
					entityUri: '',
					title: '',
					description: '',
					status: '',
					priority: '',
					customMetadata: {},
					error: wsGiven ? `Ticket '${rawIdentifier}' not found in workspace '${wsUri.fsPath}'.` : `Ticket '${rawIdentifier}' not found in any open workspace.`
				};
			}

			// Read ticket files
			const ticketData = await this._readTicketFiles(ticketUri, matched);

			// Load schema definition (search ticket's parent workspace first, then wsUri)
			let schema: ICustomModule | undefined;
			let removedValues: IRemovedValue[] = [];
			if (isFreestyleTicketType(ticketData.ticketType)) {
				// A Freestyle ticket has no template: its components are stored in the ticket folder
				schema = await readFreestyleSchema(this.fileService, ticketUri) ?? createDefaultFreestyleSchema();
			} else if (ticketData.ticketType) {
				let ticketWsUri = URI.joinPath(ticketUri, '..');
				try {
					ticketWsUri = await this.workspacesExplorerService.findWorkspaceRootUri(ticketUri);
				} catch { }
				const modules = await this.customModulesService.getCustomModules(ticketWsUri);
				schema = this._findMatchingCustomModule(modules, ticketData.ticketType);
				if (!schema && wsGiven && ticketWsUri.toString() !== wsUri.toString()) {
					const fallbackModules = await this.customModulesService.getCustomModules(wsUri);
					schema = this._findMatchingCustomModule(fallbackModules, ticketData.ticketType);
				}
				// CI-83: a ticket with a template snapshot opens and runs with ITS structure, not the live template
				if (isSnapshotTicketType(ticketData.ticketType)) {
					const ticketFolder = ticketUri.path.endsWith('.md') ? ticketFolderOfFile(ticketUri) : ticketUri;
					const templateSnapshot = await readTemplateSnapshot(this.fileService, ticketFolder);
					if (templateSnapshot) {
						schema = moduleFromSnapshot(templateSnapshot, schema);
						// archived values and Legacy cards: never injected into runs
						removedValues = [
							...await readRemovedValues(this.fileService, ticketFolder),
							...templateSnapshot.fields.filter(isLegacyComponent).map(f => ({ label: f.label || f.id, id: f.id, type: f.type, value: '', removedAt: '' }))
						];
					}
				}
			}

			// CI-92: never hand out Voice Note audio (GET_TICKET / GET_OUTPUTS): an old ticket that still has it inline
			// keeps only the clip sizes; current tickets reference recording files anyway
			for (const [k, v] of Object.entries(ticketData.customMetadata || {})) {
				if (typeof v === 'string' && v.includes('audioDataUrl')) {
					ticketData.customMetadata[k] = stripInlineVoiceAudioFromValueText(v);
				}
			}
			const strictOutputs = this._extractStrictOutputsComponent(ticketData.customMetadata, schema);
			const ticketOutputs = strictOutputs !== null ? strictOutputs : this._extractTicketOutputs(ticketData.customMetadata, schema);

			// Sanitize customMetadata to strip massive internal debug payloads (e.g. 500KB+ lastSentPayload)
			const sanitizedCustomMetadata: Record<string, string> = {};
			for (const [k, v] of Object.entries(ticketData.customMetadata || {})) {
				if (typeof v === 'string' && v.length > 2000 && v.includes('"lastSentPayload"')) {
					try {
						const parsed = JSON.parse(v);
						if (isWorkflowRecord(parsed) && Reflect.has(parsed, 'lastSentPayload')) {
							delete parsed.lastSentPayload;
							sanitizedCustomMetadata[k] = JSON.stringify(parsed);
							continue;
						}
					} catch { }
				}
				sanitizedCustomMetadata[k] = v;
			}

			const ticketResult: ITicketGetResult = {
				success: true,
				ticketId: ticketData.ticketId,
				ticketName: ticketData.entityName,
				ticketType: ticketData.ticketType,
				entityUri: ticketUri.toString(),
				title: ticketData.title,
				description: ticketData.description,
				status: ticketData.status,
				priority: ticketData.priority,
				customMetadata: sanitizedCustomMetadata,
				outputs: ticketOutputs
			};
			if (isSubWorkflowTicketType(ticketData.ticketType)) {
				// A Sub-Workflow ticket: its calling contract comes from the definition file in the ticket folder
				const subDef = await this._readSubWorkflowDefinition(ticketUri, ticketData.ticketId);
				if (subDef) {
					ticketResult.subWorkflow = buildSubWorkflowContract(subDef);
				}
			}
			try {
				Object.defineProperty(ticketResult, 'output', {
					value: ticketData.customMetadata['Output'] || ticketData.customMetadata['Output 1'] || ticketData.customMetadata['output'] || ticketData.customMetadata['Result'] || ticketData.customMetadata['result'],
					enumerable: false,
					configurable: true,
					writable: true
				});
				Object.defineProperty(ticketResult, 'schema', {
					value: schema,
					enumerable: false,
					configurable: true,
					writable: true
				});
				Object.defineProperty(ticketResult, 'removedValues', {
					value: removedValues,
					enumerable: false,
					configurable: true,
					writable: true
				});
			} catch { }

			if (field && typeof field === 'string' && field.trim()) {
				const fKey = field.trim();
				if (hasWorkflowProperty(ticketResult, fKey)) {
					return ticketResult[fKey];
				}
				if (isWorkflowRecord(ticketOutputs) && Reflect.has(ticketOutputs, fKey)) {
					return ticketOutputs[fKey];
				}
				if (ticketData.customMetadata && Reflect.has(ticketData.customMetadata, fKey)) {
					return ticketData.customMetadata[fKey];
				}
				const lowerKey = fKey.toLowerCase();
				for (const [k, v] of Object.entries(ticketOutputs || {})) {
					if (k.toLowerCase() === lowerKey) { return v; }
				}
				for (const [k, v] of Object.entries(ticketData.customMetadata || {})) {
					if (k.toLowerCase() === lowerKey) { return v; }
				}
				return undefined;
			}

			return ticketResult;
		} catch (err) {
			return {
				success: false,
				ticketId: rawIdentifier || String(ticketIdOrPath ?? ''),
				ticketName: '',
				ticketType: '',
				entityUri: '',
				title: '',
				description: '',
				status: '',
				priority: '',
				customMetadata: {},
				error: err.message || String(err)
			};
		}
	}

	/**
	 * 2b. getOutputs / GET_OUTPUTS:
	 * Returns ONLY the dictionary of output fields configured in the ticket's OUTPUT component (outputSpecs).
	 * - If the ticket's template does NOT have an OUTPUT component, returns null (None).
	 * - If the ticket's template HAS an OUTPUT component, returns an object mapping each output field label
	 *   to its parsed value (JSON object/array if valid JSON, string if text, or null/None if empty/missing).
	 */
	async getOutputs(workspaceUri: string | URI, ticketOrId: unknown): Promise<Record<string, unknown> | null>;
	async getOutputs(workspaceUri: string | URI, ticketOrId: unknown, field: string | undefined): Promise<unknown>;
	async getOutputs(workspaceUri: string | URI, ticketOrId: unknown, field?: string): Promise<unknown> {
		try {
			if (ticketOrId === undefined || ticketOrId === null || ticketOrId === '') {
				return null;
			}
			let outDict: Record<string, unknown> | null = null;
			const ticketRes = await this.getTicket(workspaceUri, ticketOrId);
			const targetSchema: ICustomModule | undefined = ticketRes?.schema || (isWorkflowRecord(ticketOrId) ? ticketOrId.schema as ICustomModule | undefined : undefined);
			if (!ticketRes.success) {
				// Fallback if ticketOrId is an in-memory ticket handle with customMetadata/fields and schema
				if (isWorkflowRecord(ticketOrId) && (ticketOrId.customMetadata || ticketOrId.fields)) {
					const meta = (ticketOrId.customMetadata || ticketOrId.fields || {}) as Record<string, string>;
					outDict = this._extractStrictOutputsComponent(meta, ticketOrId.schema as ICustomModule | undefined);
				}
			} else if (!(ticketRes.schema?.fields || []).some(f => f.type === 'output')) {
				// CI-136: a ticket whose template (or own structure) has no Output card has no outputs: null, as documented
				// (its other card values used to be returned as if they were outputs)
				return null;
			} else {
				outDict = this._extractStrictOutputsComponent(ticketRes.customMetadata, ticketRes.schema);
			}
			if (!outDict) {
				return null;
			}
			if (field && typeof field === 'string' && field.trim()) {
				const trimmedField = field.trim();
				const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
				const normField = norm(trimmedField);

				// 1. Direct key match
				if (outDict[trimmedField] !== undefined) {
					return outDict[trimmedField];
				}
				// 2. Case-insensitive key match
				const matchedKey = Object.keys(outDict).find(k => !k.startsWith('__') && k.toLowerCase() === trimmedField.toLowerCase());
				if (matchedKey && outDict[matchedKey] !== undefined) {
					return outDict[matchedKey];
				}
				// 3. Normalized key match (stripping spaces, underscores, symbols)
				const normKey = Object.keys(outDict).find(k => !k.startsWith('__') && norm(k) === normField);
				if (normKey && outDict[normKey] !== undefined) {
					return outDict[normKey];
				}
				// 4. Aliases dictionary
				if (isWorkflowRecord(outDict['__field_aliases__'])) {
					const aliases = outDict['__field_aliases__'];
					// Alias values are output keys (property-key coercion == String() for JSON values)
					if (aliases[trimmedField] && outDict[String(aliases[trimmedField])] !== undefined) {
						return outDict[String(aliases[trimmedField])];
					}
					const aliasKey = Object.keys(aliases).find(k => k.toLowerCase() === trimmedField.toLowerCase() || norm(k) === normField);
					if (aliasKey && aliases[aliasKey] && outDict[String(aliases[aliasKey])] !== undefined) {
						return outDict[String(aliases[aliasKey])];
					}
				}
				// 5. Schema fields matching (by outputVariableName, id, label, previousLabels)
				if (targetSchema?.fields && Array.isArray(targetSchema.fields)) {
					const matchedField = targetSchema.fields.find(f => {
						if (f.type === 'output') { return false; }
						const prevs: string[] = getPreviousLabels(f);
						return (
							f.label === trimmedField ||
							f.id === trimmedField ||
							f.outputVariableName === trimmedField ||
							norm(f.label || '') === normField ||
							norm(f.id || '') === normField ||
							norm(f.outputVariableName || '') === normField ||
							prevs.some(p => norm(p) === normField)
						);
					});
					if (matchedField) {
						const candKeys = [matchedField.label, matchedField.id, matchedField.outputVariableName].filter(Boolean) as string[];
						for (const ck of candKeys) {
							if (outDict[ck] !== undefined) { return outDict[ck]; }
							const mk = Object.keys(outDict).find(k => !k.startsWith('__') && (k.toLowerCase() === ck.toLowerCase() || norm(k) === norm(ck)));
							if (mk && outDict[mk] !== undefined) { return outDict[mk]; }
						}
						const customMeta = ticketRes?.customMetadata || (isWorkflowRecord(ticketOrId) ? (ticketOrId.customMetadata || ticketOrId.fields) : undefined);
						if (customMeta) {
							for (const ck of candKeys) {
								if (customMeta[ck] !== undefined) {
									return this._extractCleanRealizedValueFromMeta(customMeta[ck]);
								}
							}
						}
					}
				}
				// 6. Substring prefix match on outDict keys
				if (normField.length >= 3) {
					const subKey = Object.keys(outDict).find(k => !k.startsWith('__') && (norm(k).includes(normField) || normField.includes(norm(k))));
					if (subKey && outDict[subKey] !== undefined) {
						return outDict[subKey];
					}
				}
				return null;
			}
			const cleanOut: Record<string, unknown> = {};
			for (const [k, v] of Object.entries(outDict)) {
				if (!k.startsWith('__')) {
					cleanOut[k] = v;
				}
			}
			return cleanOut;
		} catch (err) {
			this.logService.warn(`[TicketWorkflowRuntime] getOutputs failed:`, err);
			return null;
		}
	}

	async GET_OUTPUTS(workspaceUri: string | URI, ticketOrId: unknown): Promise<Record<string, unknown> | null>;
	async GET_OUTPUTS(workspaceUri: string | URI, ticketOrId: unknown, field: string | undefined): Promise<unknown>;
	async GET_OUTPUTS(workspaceUri: string | URI, ticketOrId: unknown, field?: string): Promise<unknown> {
		return this.getOutputs(workspaceUri, ticketOrId, field);
	}

	/**
	 * 3. runTicket:
	 * Sequentially executes each primitive on a ticket schema from top to bottom.
	 * Resolves parameters, performs browser extractions, executes AI prompts, formats outputs, and returns result.
	 */
	async runTicket(options: ITicketRunOptions): Promise<ITicketRunResult> {
		const startTime = Date.now();
		const startEpoch = this._cancelEpoch;
		const isCancelled = () => this._cancelEpoch !== startEpoch || Boolean(options.isCancelled?.());
		const stepResults: IPrimitiveExecutionStepResult[] = [];
		const contextVariables: Record<string, unknown> = {};
		/** Target status of the button chosen at a Button Group gate (CI-25); replaces "Completed" at the end. */
		let decidedStatus: string | undefined;
		/** Set when a person stopped the run at a Button Group gate: a stop is not a failure (CI-58). */
		let stoppedByUser = false;
		/** CI-74: who started the run; nested runs it starts (RUN_TICKETS card / Python) inherit it. */
		const runOrigin = ticketRunOriginOf(options);
		/** UI-50 / UI-51: the live run (Running chip) and its run history record. */
		const activity = this._getRunActivityService();
		let activityRunId: string | undefined;
		/** CI-243: where the ticket is now (it may be moved or renamed while it runs); every write of the run goes there. */
		let ticketLocation: TicketRunLocation | undefined;
		/** CI-248: the AI Agent cards of this run whose progress is saved while they run. */
		const agentSavers: AiAgentProgressSaver[] = [];

		try {
			if (isCancelled()) {
				throw new Error('Ticket execution cancelled by Stop request');
			}
			const ticketResult = await this.getTicket(options.workspaceUri, options.ticketIdOrPath);
			if (!ticketResult.success) {
				throw new Error(ticketResult.error || `Unable to locate ticket '${options.ticketIdOrPath}'`);
			}

			const wsUri = this._toUri(options.workspaceUri);
			let ticketUri = URI.parse(ticketResult.entityUri);
			// Attachments changed outside the app since they were recorded are logged before the run uses them.
			await checkTicketAttachments(this.fileService, ticketUri);

			// CI-80: a workflow ticket runs its flowchart (through the workflow engine, like the workflow editor's Run)
			const runFolder = ticketUri.path.endsWith('.md') ? ticketFolderOfFile(ticketUri) : ticketUri;
			if (await this._isWorkflowTicket(runFolder, ticketResult.ticketType)) {
				const engine = this._getWorkflowExecutionService();
				if (!engine) {
					throw new Error(`'${ticketResult.ticketId}' is a workflow, but the workflow engine is not available.`);
				}
				return await runWorkflowTicket({
					engine,
					fileService: this.fileService,
					logService: this.logService,
					activity,
					whenWriteAllowed: () => isAnyAgentWriteAllowed() ? Promise.resolve() : whenAnyAgentWriteAllowed()
				}, { options, ticket: ticketResult, ticketFolder: runFolder, workspace: wsUri, origin: runOrigin, isCancelled, startTime });
			}
			// CI-243: a move or rename of the ticket during the run is followed (ticketUri is always its current place)
			ticketLocation = new TicketRunLocation(this.fileService, ticketUri, ticketResult.ticketId, wsUri, moved => {
				this.logService.info(`[TicketWorkflowRuntime] '${ticketResult.ticketId}' was moved while it runs: its results go to ${moved.toString()}`);
				ticketUri = moved;
			});
			const runLocation = ticketLocation;
			const schema = ticketResult.schema;
			// CI-83: values of components removed from the ticket's structure (archived by an update) are never injected
			const customMetadata = filterRunValues({ ...ticketResult.customMetadata }, schema?.fields ?? [], ticketResult.removedValues ?? []);
			// CI-238 (ANYAG-0998): a Freestyle card's settings are its structure's: a setting copy left in its value (Shell,
			// Check, Schedule, Git, Quiz, Table) never wins over it (one that the structure lacks still fills in)
			if (isFreestyleTicketType(ticketResult.ticketType)) {
				for (const f of schema?.fields ?? []) {
					for (const key of new Set([f.label, f.id].filter((k): k is string => !!k))) {
						if (customMetadata[key] !== undefined) {
							customMetadata[key] = freestyleValueForRun(f.type, f, customMetadata[key]);
						}
					}
				}
			}
			// CI-110: what the file and the run held at the start: the write-back at the end writes only what the run changed
			const writeBack: IRunWriteBackBase | undefined = await this._readRunWriteBackBase(ticketUri, customMetadata);
			const inputOverrides = options.inputParams || {};

			// Pre-populate context variables with initial ticket metadata
			contextVariables['title'] = ticketResult.title;
			contextVariables['description'] = ticketResult.description;
			contextVariables['ticketId'] = ticketResult.ticketId;
			contextVariables['ticketName'] = ticketResult.ticketName;
			contextVariables['status'] = ticketResult.status;

			// Add customMetadata entries into context (clean primitive contents so variables interpolate properly)
			for (const [k, v] of Object.entries(customMetadata)) {
				const cleanVal = this._getCleanPrimitiveContent(v);
				contextVariables[k] = cleanVal;
				contextVariables[this._cleanKey(k)] = cleanVal;
			}

			// Add input overrides into context
			for (const [k, v] of Object.entries(inputOverrides)) {
				contextVariables[k] = v;
				contextVariables[this._cleanKey(k)] = v;
			}

			// Determine execution sequence from schema fields, or fallback to known metadata keys
			const fieldsToRun: IRuntimeCustomField[] = (schema?.fields && Array.isArray(schema.fields) && schema.fields.length > 0)
				? schema.fields
				: this._synthesizeFieldsFromMetadata(customMetadata);
			const typesGuessed = !(schema?.fields && Array.isArray(schema.fields) && schema.fields.length > 0);
			if (typesGuessed) {
				this.logService.warn(`[TicketWorkflowRuntime] '${ticketResult.ticketId}' has no template, snapshot or structure: component types guessed from field names (${fieldsToRun.map(f => `${f.label}: ${f.type}`).join(', ')})`);
			}

			// CI-72: every component's output variable, unique within the ticket (an automatic name never shadows another card's)
			const runVarNames = resolveOutputVariableNames(fieldsToRun);

			// CI-140: "only this card" (anyagent_run_ticket only_card, the card's own Run)
			const onlyField = options.onlyFieldId ? findOnlyRunField(fieldsToRun, options.onlyFieldId) : undefined;
			if (options.onlyFieldId && !onlyField) {
				throw new Error(`Card '${options.onlyFieldId}' was not found on ticket '${ticketResult.ticketId}'. Cards: ${fieldsToRun.filter(f => f.id !== 'title' && f.id !== 'description').map(f => `'${f.label || f.id}'`).join(', ')}.`);
			}

			// UI-50 / UI-51: the ticket shows Running (step i of n counts the enabled cards) until the run ends
			const runnableFieldCount = onlyField ? 1 : fieldsToRun.filter(f => f.id !== 'title' && f.id !== 'description' && !f.disabled).length;
			const enabledCheckCount = fieldsToRun.filter(f => f.type === 'check' && !f.disabled).length;
			let runnableFieldIndex = 0;
			if (activity) {
				try {
					activityRunId = activity.beginRun({
						// CI-141: only one card ran: a "card" run record
						...(onlyField ? { kind: 'card' as const, onlyCard: onlyField.label || onlyField.id } : {}),
						ticketUri: ticketUri.path.endsWith('.md') ? ticketFolderOfFile(ticketUri) : ticketUri,
						workspace: wsUri,
						ticketId: ticketResult.ticketId,
						title: ticketResult.title,
						type: ticketResult.ticketType,
						runBy: runOrigin?.by,
						runByName: runOrigin?.name,
						previousStatus: ticketResult.status,
						batchId: options.runBatchId,
						batchRootId: options.runBatchRootId,
						totalSteps: runnableFieldCount
					});
					// CI-276: tickets that run after this one keep its limit (ticketAutoRunner.ts)
					limitsOfTicketRuns.set(activityRunId, options.callChain?.aiLimit);
					noteCallersOfRun(activityRunId, options.callChain); // CI-278
				} catch (err) {
					this.logService.warn('[TicketWorkflowRuntime] could not report the run start', err);
				}
			}

			// Result components (git / shell / button_group) that have not run yet in this run show their last stored
			// result in the canonical shape (label = text, <name>_result = dict), as on a single card run (CI-67)
			publishStoredComponentResults(contextVariables, fieldsToRun, customMetadata);

			// Pre-populate context with static defaults and contents from all fields
			for (const f of fieldsToRun) {
				const fKey = f.label || f.id;
				if (contextVariables[fKey] === undefined) {
					let defaultVal: unknown = f.defaultContent ?? f.defaultValue ?? '';
					if (f.type === 'parameters' && f.parameters) {
						const pMap: Record<string, unknown> = {};
						f.parameters.forEach(p => {
							if (p.name) {
								// CI-91: a default value is read like in a workflow node (and like a value saved on the ticket):
								// literals become numbers / booleans / None / lists / dicts, quoted text stays text
								const hasVal = p.defaultValue !== undefined && p.defaultValue !== '' && p.defaultValue !== null;
								const dVal = hasVal ? this._parseInputStringLiteral(p.defaultValue) : p.defaultValue;
								pMap[p.name] = hasVal ? dVal : null;
								if (hasVal && contextVariables[p.name] === undefined) {
									contextVariables[p.name] = dVal;
								}
							}
						});
						defaultVal = pMap;
					} else if (f.type === 'browser') {
						defaultVal = f.defaultContent || f.defaultUrl || '';
					}
					if (defaultVal) {
						contextVariables[fKey] = defaultVal;
						contextVariables[this._cleanKey(fKey)] = defaultVal;
					}
				}
			}

			// Call chain for Call Sub-Workflow cards and nested ticket runs (CI-38)
			const ticketFrame = { kind: 'ticket' as const, key: ticketResult.ticketId, label: describeCallGraphNode('ticket', '', ticketResult.ticketId) };
			const ticketCallChain = options.callChain ? extendSubWorkflowCallChain(options.callChain, ticketFrame) : { ...createSubWorkflowCallChain(ticketFrame), ...(options.together ? { together: options.together } : {}) };
			if (!options.callChain?.frames.length && fieldsToRun.some(f => f.type === 'sub_workflow' && !f.disabled)) {
				// Up-front recursion check: a template whose calls form a cycle never starts
				const cycleError = await this._getWorkflowExecutionService()?.checkSubWorkflowCallCycle(
					{ kind: 'template', key: schema?.id || ticketResult.ticketType || ticketResult.ticketId, label: schema?.name || ticketResult.ticketType || ticketResult.ticketId, fields: fieldsToRun },
					ticketUri.toString(),
					wsUri
				);
				if (cycleError) {
					throw new Error(cycleError);
				}
			}

			this.logService.info(`[TicketWorkflowRuntime] Running ticket '${ticketResult.ticketId}' with ${fieldsToRun.length} primitive(s)...`);

			let finalOutput: unknown = undefined;
			let fieldIndex = 0;
			const totalFieldsCount = fieldsToRun.length;

			// Step-by-step sequential primitive execution
			for (const field of fieldsToRun) {
				fieldIndex++;
				if (isCancelled()) {
					throw new Error('Ticket execution cancelled by Stop request');
				}
				if (onlyField && field !== onlyField) {
					continue;
				}
				const stepStart = Date.now();
				const fieldLabel = field.label || field.id;
				const fieldType = field.type;
				// CI-243: a ticket moved outside the app since the last card is found again before this card runs
				ticketUri = (await runLocation.resolve()) ?? ticketUri;

				try {
					options.onStepStart?.({
						fieldId: field.id,
						fieldLabel: fieldLabel,
						fieldType: fieldType,
						stepIndex: fieldIndex,
						totalSteps: totalFieldsCount
					});
				} catch { }

				// Record root fields title and description as explicit step results for complete visibility
				if (field.id === 'title') {
					// {Title} is the ticket's title (README.md); the ticket ID stays available as {ticketName} / {ticketId} (CI-56)
					const titleVal = ticketRunTitle(inputOverrides, customMetadata, ticketResult);
					const titleStepRes: IPrimitiveExecutionStepResult = {
						fieldId: field.id,
						fieldLabel: field.label || 'Title',
						fieldType: 'text',
						output: titleVal,
						status: 'success',
						durationMs: 0,
						details: {
							fieldLabel: field.label || 'Title',
							type: 'text',
							initialValue: titleVal,
							runtimeValue: titleVal,
							value: titleVal
						}
					};
					stepResults.push(titleStepRes);
					try { options.onStepProgress?.(titleStepRes, fieldIndex, totalFieldsCount); } catch { }
					contextVariables['title'] = titleVal;
					continue;
				}
				if (field.id === 'description') {
					const descVal = ticketRunDescription(inputOverrides, customMetadata, ticketResult, field.defaultContent);
					const descStepRes: IPrimitiveExecutionStepResult = {
						fieldId: field.id,
						fieldLabel: field.label || 'Description',
						fieldType: 'textarea',
						output: descVal,
						status: 'success',
						durationMs: 0,
						details: {
							fieldLabel: field.label || 'Description',
							type: 'textarea',
							initialValue: descVal,
							runtimeValue: descVal,
							value: descVal
						}
					};
					stepResults.push(descStepRes);
					try { options.onStepProgress?.(descStepRes, fieldIndex, totalFieldsCount); } catch { }
					contextVariables['description'] = descVal;
					continue;
				}

				if (field.disabled) {
					const skipMsg = `>>> Component [${fieldType}] "${fieldLabel}" is DISABLED (skipped execution).`;
					field.lastExecutionStatus = 'skipped';
					field.lastExecutionLog = skipMsg;
					const skipStepRes: IPrimitiveExecutionStepResult = {
						fieldId: field.id,
						fieldLabel: fieldLabel,
						fieldType: fieldType,
						output: undefined,
						// CI-78: a disabled card did not run: skipped, never success
						status: 'skipped',
						skipReason: SKIP_REASON_DISABLED,
						durationMs: 0,
						details: {
							fieldLabel: fieldLabel,
							type: fieldType,
							skipped: true,
							disabled: true,
							message: skipMsg
						}
					};
					stepResults.push(skipStepRes);
					try { options.onStepProgress?.(skipStepRes, fieldIndex, totalFieldsCount); } catch { }
					this.logService.info(`[TicketWorkflowRuntime] Component '${fieldLabel}' is disabled, skipping execution.`);
					continue;
				}

				let stepOutput: unknown = undefined;
				let stepDetails: Record<string, unknown> = {};
				runnableFieldIndex++;
				if (activityRunId) {
					activity?.stepRun(activityRunId, { index: runnableFieldIndex, total: runnableFieldCount, label: fieldLabel });
				}

				try {
					switch (fieldType) {
						case 'parameters': {
							// 1. Parameters Primitive: resolve runtime arguments, saved ticket parameters, and defaults
							const resolvedParams: Record<string, unknown> = {};
							let savedParamObj: Record<string, unknown> = {};
							const rawSavedParams = customMetadata[fieldLabel] ?? customMetadata[field.id];
							if (typeof rawSavedParams === 'string' && rawSavedParams.trim().startsWith('{')) {
								try {
									const parsed = JSON.parse(rawSavedParams.trim());
									if (isWorkflowRecord(parsed) && !Array.isArray(parsed)) {
										savedParamObj = parsed;
									}
								} catch { }
							} else if (isWorkflowRecord(rawSavedParams) && !Array.isArray(rawSavedParams)) {
								savedParamObj = rawSavedParams as Record<string, unknown>;
							}

							const lookupFromMap = (map: Record<string, unknown>, key?: string): unknown => {
								if (!key) { return undefined; }
								if (map[key] !== undefined) { return map[key]; }
								const norm = key.trim().toLowerCase().replace(/[-_\s]+/g, '_');
								for (const [mk, mv] of Object.entries(map)) {
									if (mk.trim().toLowerCase().replace(/[-_\s]+/g, '_') === norm) {
										return mv;
									}
								}
								return undefined;
							};

							const isNonEmptyParam = (val: unknown): boolean => {
								if (val === undefined || val === null) { return false; }
								if (typeof val === 'string' && val.trim() === '') { return false; }
								return true;
							};

							if (field.parameters && Array.isArray(field.parameters)) {
								for (const p of field.parameters) {
									const pKey = p.name || p.id;
									const overrideVal = lookupFromMap(inputOverrides, pKey) ?? lookupFromMap(inputOverrides, p.label);
									const savedVal = lookupFromMap(savedParamObj, pKey)
										?? lookupFromMap(savedParamObj, p.label)
										?? lookupFromMap(customMetadata, pKey)
										?? lookupFromMap(customMetadata, p.label);
									const ctxVal = contextVariables[pKey];

									let val: unknown;
									if (isNonEmptyParam(overrideVal)) {
										val = overrideVal;
									} else if (isNonEmptyParam(savedVal)) {
										val = this._parseInputStringLiteral(savedVal);
									} else if (isNonEmptyParam(ctxVal)) {
										val = ctxVal;
									} else if (isNonEmptyParam(p.defaultValue)) {
										val = this._parseInputStringLiteral(p.defaultValue);
									} else {
										val = (overrideVal !== undefined && overrideVal !== null)
											? overrideVal
											: ((savedVal !== undefined && savedVal !== null)
												? this._parseInputStringLiteral(savedVal)
												: ((ctxVal !== undefined && ctxVal !== null)
													? ctxVal
													: undefined));
									}

									if (val !== undefined) {
										resolvedParams[pKey] = val;
										contextVariables[pKey] = val;
										if (p.label) {
											contextVariables[p.label] = val;
										}
									}
									// Clean up any loose top-level parameter entries in customMetadata from legacy ticket creation
									if (pKey && pKey !== fieldLabel && customMetadata[pKey] !== undefined) {
										delete customMetadata[pKey];
									}
									if (p.label && p.label !== fieldLabel && customMetadata[p.label] !== undefined) {
										delete customMetadata[p.label];
									}
								}
							}
							customMetadata[fieldLabel] = JSON.stringify(resolvedParams);
							stepOutput = resolvedParams;
							contextVariables['Parameters'] = { ...(contextVariables['Parameters'] || {}), ...resolvedParams };
							contextVariables['Inputs'] = { ...(contextVariables['Inputs'] || {}), ...resolvedParams };
							contextVariables[fieldLabel] = resolvedParams;
							contextVariables[this._cleanKey(fieldLabel)] = resolvedParams;
							stepDetails = {
								parameters: resolvedParams,
								parameterCount: Object.keys(resolvedParams).length,
								schema: (field.parameters || []).map(p => ({ name: p.name || p.id, type: p.type, defaultValue: p.defaultValue }))
							};
							break;
						}

						case 'browser': {
							// 2. Browser Primitive: resolve URL template, existing content, credentials, and fetch
							let targetUrl = '';
							let existingContent = '';
							// A credential list stored on the ticket (older tickets) is written back untouched but never used
							let ticketCreds: unknown = undefined;
							// UI-71: login credentials the ticket added (credential references only)
							let ticketLogin: unknown = undefined;
							// UI-76: the ticket's own variable table (replaces the template's when present)
							let ticketVariables: unknown = undefined;

							if (inputOverrides[fieldLabel]) {
								targetUrl = String(inputOverrides[fieldLabel]).trim();
							} else if (customMetadata[fieldLabel]) {
								const metaVal: unknown = customMetadata[fieldLabel];
								if (typeof metaVal === 'string') {
									const trimmed = metaVal.trim();
									if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
										try {
											const parsed = JSON.parse(trimmed);
											if (parsed.url) { targetUrl = String(parsed.url).trim(); }
											if (parsed.content) { existingContent = String(parsed.content); }
											if (Array.isArray(parsed.credentials)) { ticketCreds = parsed.credentials; }
											if (Array.isArray(parsed.loginCredentials)) { ticketLogin = parsed.loginCredentials; }
											if (Array.isArray(parsed.variables)) { ticketVariables = parsed.variables; }
										} catch {
											targetUrl = trimmed;
										}
									} else {
										targetUrl = trimmed;
									}
								} else if (isWorkflowRecord(metaVal)) {
									if (metaVal.url) { targetUrl = String(metaVal.url).trim(); }
									if (metaVal.content) { existingContent = String(metaVal.content); }
									if (Array.isArray(metaVal.credentials)) { ticketCreds = metaVal.credentials; }
									if (Array.isArray(metaVal.loginCredentials)) { ticketLogin = metaVal.loginCredentials; }
									if (Array.isArray(metaVal.variables)) { ticketVariables = metaVal.variables; }
								}
							}

							if (!targetUrl && field.defaultUrl) {
								targetUrl = field.defaultUrl.trim();
							}

							// The template's credentials: {name} in the URL -> its encoded value, the others are request headers.
							// Only the masked URL is logged, shown or stored.
							// CI-34: credential references in the values are resolved here (missing one: the step fails) and masked
							const browserCredentials = this._createCredentialResolver();
							const rawBrowserVars = effectiveBrowserVariables(field.credentials, { loginCredentials: ticketLogin, variables: ticketVariables }).variables;
							const browserCreds = await resolveCredentialRefsInPairs(rawBrowserVars, browserCredentials);
							// UI-76: only secret values (credentials, {variables}, secret-looking names) are masked as ••••
							const resolvedBrowserUrl = resolveBrowserCredentialUrl(targetUrl, browserCreds, t => this._interpolateVariables(t, contextVariables), browserSecretVariableNames(rawBrowserVars));
							const interpolatedUrl = resolvedBrowserUrl.url;
							const shownUrl = resolvedBrowserUrl.maskedUrl;
							const maskBrowserSecrets = (text: string) => maskSecrets(text, resolvedBrowserUrl.secrets);
							if (interpolatedUrl) {
								field.lastResolvedUrl = shownUrl;
								field.lastExecutedUrl = shownUrl;
								field.lastExecutedAt = new Date().toISOString();
								field.lastExecutionStatus = 'success';
							}

							let retryLogs: string[] = [];
							let fetchAttempts = 0;
							let finalFetchError: string | undefined;

							if (interpolatedUrl && /^https?:\/\//i.test(interpolatedUrl.trim())) {
								const maxRetries = (typeof field.browserMaxRetries === 'number' && Number.isFinite(field.browserMaxRetries))
									? Math.max(0, Math.min(10, Math.floor(field.browserMaxRetries)))
									: 3;
								const retryDelayMs = (typeof field.browserRetryDelayMs === 'number' && Number.isFinite(field.browserRetryDelayMs))
									? Math.max(0, Math.min(60000, Math.floor(field.browserRetryDelayMs)))
									: 1000;
								this.logService.info(`[TicketWorkflowRuntime] Fetching web content from: ${shownUrl} (maxRetries=${maxRetries}, delay=${retryDelayMs}ms)`);
								const extracted = await this._extractWebContentWithRetry(interpolatedUrl, {
									maxRetries,
									retryDelayMs,
									label: fieldLabel,
									maskText: maskBrowserSecrets,
									headers: resolvedBrowserUrl.headers,
									onRetryLog: (msg) => {
										this.logService.warn(`[TicketWorkflowRuntime] ${msg}`);
										options.onProgress?.({
											stepIndex: stepIdx,
											totalSteps: fieldsToRun.length,
											fieldId: field.id,
											fieldLabel,
											fieldType: fieldType,
											status: 'running',
											message: msg
										});
									},
									checkCancelled: () => {
										if (this._cancelEpoch !== startEpoch) {
											throw new Error('Ticket execution cancelled by Stop request');
										}
									}
								});
								retryLogs = extracted.retryLogs;
								fetchAttempts = extracted.attempts;
								finalFetchError = extracted.lastError;
								const fetchFailed = Boolean(finalFetchError) || !extracted.content || extracted.content.startsWith('[Fetch Failed') || extracted.content.startsWith('HTTP Error');
								if (fetchFailed && existingContent) {
									this.logService.info(`[TicketWorkflowRuntime] Web fetch failed after ${fetchAttempts} attempt(s); using preloaded content (${existingContent.length} chars)`);
									stepOutput = existingContent;
									finalFetchError = undefined;
								} else {
									stepOutput = browserCredentials.mask(extracted.content || existingContent || (finalFetchError ? `[Fetch Failed: ${finalFetchError}]` : ''));
								}

								// The raw URL template (with {name}) and any credential list already on the ticket are kept as stored
								customMetadata[fieldLabel] = JSON.stringify({
									url: targetUrl,
									resolvedUrl: shownUrl,
									content: stepOutput,
									...(Array.isArray(ticketCreds) ? { credentials: ticketCreds } : {}),
									...(Array.isArray(ticketLogin) ? { loginCredentials: ticketLogin } : {}),
									...(Array.isArray(ticketVariables) ? { variables: ticketVariables } : {}),
									lastFetched: new Date().toISOString()
								});
								customMetadata[`${fieldLabel}_url`] = shownUrl;
								customMetadata[`${fieldLabel}_resolved_url`] = shownUrl;
								contextVariables[fieldLabel] = stepOutput;
								contextVariables[this._cleanKey(fieldLabel)] = stepOutput;
								contextVariables[`${this._cleanKey(fieldLabel)}_url`] = shownUrl;
								contextVariables[`${this._cleanKey(fieldLabel)}_resolved_url`] = shownUrl;
								// CI-48: also under the raw label, like a workflow node
								contextVariables[`${fieldLabel}_url`] = shownUrl;
								contextVariables[`${fieldLabel}_resolved_url`] = shownUrl;
							} else if (existingContent) {
								stepOutput = existingContent;
								customMetadata[fieldLabel] = JSON.stringify({
									url: targetUrl || '',
									content: stepOutput,
									...(Array.isArray(ticketCreds) ? { credentials: ticketCreds } : {}),
									...(Array.isArray(ticketLogin) ? { loginCredentials: ticketLogin } : {}),
									...(Array.isArray(ticketVariables) ? { variables: ticketVariables } : {}),
									lastFetched: new Date().toISOString()
								});
								customMetadata[`${fieldLabel}_resolved_url`] = targetUrl;
								contextVariables[fieldLabel] = stepOutput;
								contextVariables[this._cleanKey(fieldLabel)] = stepOutput;
							} else {
								stepOutput = `[Browser: Skipped - Invalid or empty URL: '${shownUrl || targetUrl}']`;
								contextVariables[fieldLabel] = stepOutput;
							}

							stepDetails = {
								targetUrl: targetUrl,
								requestedUrl: shownUrl || targetUrl,
								resolvedUrl: shownUrl || targetUrl,
								content: stepOutput,
								contentLength: typeof stepOutput === 'string' ? stepOutput.length : 0,
								credentials: maskBrowserCredentials(browserCreds),
								requestHeaders: maskBrowserCredentialHeaders(resolvedBrowserUrl.headers),
								attempts: fetchAttempts,
								retryLogs
							};

							if (finalFetchError || (typeof stepOutput === 'string' && (stepOutput.startsWith('[Fetch Failed') || stepOutput.startsWith('HTTP Error') || stepOutput.startsWith('[Browser: Skipped - Invalid or empty URL')))) {
								field.lastExecutionStatus = 'failed';
								const errSummary = finalFetchError || String(stepOutput);
								field.lastExecutionLog = [
									`>>> Browser Fetch Failed: ${shownUrl || targetUrl}`,
									...retryLogs,
									`Final Error: ${errSummary}`
								].join('\n');
								throw new Error(errSummary);
							}
							if (retryLogs.length > 0) {
								field.lastExecutionLog = [
									`>>> Visited Target URL: ${shownUrl || targetUrl}`,
									...retryLogs,
									`Extracted Length: ${typeof stepOutput === 'string' ? stepOutput.length : 0} chars`
								].join('\n');
							}
							break;
						}

						case 'prompt': {
							// 3. AI Prompt Primitive: combine Pre-Injected Prompt (field.defaultContent) + User Prompt(s) in order, interpolate variables, and call LLM
							// CI-238 (ANYAG-0998): provider, model, key and Pre-injected prompt follow the one rule the card on the
							// ticket page shows (promptCardSettings): a copy an older run left in the value never wins
							const promptFreestyle = isFreestyleTicketType(ticketResult.ticketType);
							const promptSettings = promptCardSettings(field, customMetadata[fieldLabel], promptFreestyle);
							const preInjectedPrompt = promptSettings.preInjectedPrompt;
							const isUserInputVisible = field.promptUserInputVisible !== false;
							let userPrompt = isUserInputVisible ? (field.defaultUserPrompt || '').trim() : '';
							let userPrompts: string[] = (isUserInputVisible && Array.isArray(field.defaultUserPrompts) && field.defaultUserPrompts.length > 0)
								? [...field.defaultUserPrompts]
								: [];
							let legacySavedPrompt = '';
							const promptModel = promptSettings.model;
							const promptProvider = promptSettings.provider;
							const promptCredentialId = promptSettings.credentialId;
							let existingPromptOutput = '';

							if (customMetadata[fieldLabel]) {
								const metaVal: unknown = customMetadata[fieldLabel];
								const parsed = promptValueObject(metaVal);
								if (parsed) {
									if (isUserInputVisible) {
										if (Array.isArray(parsed.userPrompts)) {
											userPrompts = parsed.userPrompts.map((item: unknown) => String(item ?? ''));
										}
										if (parsed.userPrompt !== undefined) { userPrompt = String(parsed.userPrompt).trim(); }
									}
									if (parsed.prompt !== undefined && parsed.userPrompt === undefined && !Array.isArray(parsed.userPrompts)) { legacySavedPrompt = String(parsed.prompt).trim(); }
									if (parsed.output) { existingPromptOutput = String(parsed.output); }
								} else if (typeof metaVal === 'string') {
									legacySavedPrompt = metaVal.trim();
								}
							}

							if (!userPrompt && legacySavedPrompt && legacySavedPrompt !== preInjectedPrompt && !legacySavedPrompt.startsWith(preInjectedPrompt)) {
								userPrompt = legacySavedPrompt;
							}

							const nonEmptyUserInputs = userPrompts.map(s => (s || '').trim()).filter(s => s.length > 0);
							let rawPrompt = '';
							if (nonEmptyUserInputs.length > 1 || (userPrompts.length > 1 && nonEmptyUserInputs.length >= 1)) {
								const multiBody = [
									`The user has provided ${nonEmptyUserInputs.length} separate input segment(s) in sequential order below. Please process all ${nonEmptyUserInputs.length} user input(s) together according to the instructions:`,
									'',
									...nonEmptyUserInputs.map((seg, idx) => `[User Input #${idx + 1} of ${nonEmptyUserInputs.length}]:\n${seg}`)
								].join('\n\n');
								userPrompt = nonEmptyUserInputs.map((seg, idx) => `[User Input #${idx + 1}]:\n${seg}`).join('\n\n');
								rawPrompt = preInjectedPrompt
									? `${preInjectedPrompt}\n\n--- [USER PROMPT INPUTS (${nonEmptyUserInputs.length} SEPARATE USER INPUTS IN ORDER)] ---\n${multiBody}`
									: `--- [USER PROMPT INPUTS (${nonEmptyUserInputs.length} SEPARATE USER INPUTS IN ORDER)] ---\n${multiBody}`;
							} else {
								const singleUser = nonEmptyUserInputs[0] || userPrompt;
								rawPrompt = (preInjectedPrompt && singleUser)
									? `${preInjectedPrompt}\n\n--- [USER PROMPT / INSTRUCTIONS] ---\n${singleUser}`
									: (preInjectedPrompt || singleUser || legacySavedPrompt);
							}

							const interpolatedPrompt = this._interpolateVariables(rawPrompt, contextVariables);

							this.logService.info(`[TicketWorkflowRuntime] Executing AI Prompt with model '${promptModel}' (provider: ${promptProvider || 'auto'})...`);
							let aiResponse = '';
							let promptMemory: ICardMemoryText | undefined;
							// CI-196: rows copied exactly when the prompt only asks for them (judged by meaning, visible note)
							const tableCopy = await this._aiPromptTableCopy(rawPrompt, contextVariables, customMetadata, { credentialId: promptCredentialId, providerId: promptProvider, modelId: promptModel });
							if (tableCopy) {
								this.logService.info(`[TicketWorkflowRuntime] AI Prompt '${fieldLabel}': ${tableCopy.note}`);
								aiResponse = tableCopy.json;
							} else {
								this._assertPromptVariablesResolved(fieldLabel, rawPrompt, interpolatedPrompt);
								try {
									// CI-163 / CI-197: "Use memory" on: the full text of the saved memories before the prompt
									promptMemory = isCardMemoryOn(field.useWorkspaceMemory) ? await this._promptCardMemory(ticketUri.path.endsWith('.md') ? ticketFolderOfFile(ticketUri) : ticketUri) : undefined;
									aiResponse = await this._executePrompt(promptModel, withCardMemory(interpolatedPrompt, promptMemory?.block), promptProvider, promptCredentialId, undefined, promptSettings.thinking);
								} catch (promptErr) {
									this.logService.warn(`[TicketWorkflowRuntime] AI Prompt call failed, checking for existing output:`, promptErr);
								}
								if (!aiResponse || /"error"\s*:\s*"[^"]*(?:rows|records|preview|omitted|batches)/i.test(aiResponse) || (aiResponse.startsWith('[AI ') && !aiResponse.startsWith(AI_NO_ANSWER))) {
									const fallbackTableJson = this._tryExtractJsonRecordsFromTablePrompt(rawPrompt, contextVariables, customMetadata, true);
									if (fallbackTableJson !== undefined) {
										this.logService.info(`[TicketWorkflowRuntime] Recovered full table records after LLM truncation/error for '${fieldLabel}'.`);
										aiResponse = fallbackTableJson;
									}
								}
							}

							const nowIso = new Date().toISOString();
							stepOutput = aiResponse || existingPromptOutput || 'No output generated from AI model';
							// CI-221: the template's follow-up prompts, then the answer check (with fix requests)
							const promptFailedFirst = typeof stepOutput !== 'string' || stepOutput.startsWith('[AI Execution Error') || stepOutput.startsWith('[AI Service Error') || stepOutput.startsWith('[AI Execution Notice');
							const promptConversation = !promptFailedFirst && this._cancelEpoch === startEpoch ? await this._promptConversationAfterFirstAnswer(field, fieldLabel, {
								user: this._interpolateVariables(nonEmptyUserInputs.length > 1 ? userPrompt : (nonEmptyUserInputs[0] || userPrompt), contextVariables).trim() || interpolatedPrompt,
								sent: withCardMemory(interpolatedPrompt, promptMemory?.block),
								answer: String(stepOutput),
								at: nowIso
							}, contextVariables, { modelId: promptModel, providerId: promptProvider, credentialId: promptCredentialId, thinking: promptSettings.thinking }, { workspaceUri: wsUri, ticketUri, runOrigin, ai: limitedStart(options.callChain?.aiLimit, `Check the answer of the AI Prompt card "${fieldLabel}" of ticket ${ticketResult.ticketId}`) }) : undefined;
							if (promptConversation) {
								stepOutput = promptConversation.turns[promptConversation.turns.length - 1].answer;
							}
							// CI-238: a run writes only its result into the card's value (never settings: the user's prompts, the
							// ticket's own model and the locks stay as they are)
							customMetadata[fieldLabel] = JSON.stringify(promptValueAfterRun(field, customMetadata[fieldLabel], {
								interpolatedPrompt: interpolatedPrompt,
								output: stepOutput,
								...(tableCopy ? { note: tableCopy.note } : promptMemory?.note ? { note: promptMemory.note } : {}),
								...(promptConversation && promptConversation.turns.length > 1 ? { turns: promptConversation.turns } : {}),
								...(promptConversation?.check ? { check: promptConversation.check } : {}),
								lastExecuted: nowIso,
								executedAt: nowIso,
								lastSentPayload: {
									model: promptModel,
									provider: promptProvider || 'auto',
									...(promptCredentialId ? { credentialId: promptCredentialId } : {}),
									sentAt: nowIso,
									combinedPrompt: interpolatedPrompt
								}
							}, promptFreestyle));
							contextVariables[fieldLabel] = stepOutput;
							contextVariables[this._cleanKey(fieldLabel)] = stepOutput;

							stepDetails = {
								rawPrompt: rawPrompt,
								sentPrompt: interpolatedPrompt,
								model: promptModel,
								provider: promptProvider || 'auto',
								response: stepOutput,
								...(tableCopy ? { note: tableCopy.note, modelCalled: false } : promptMemory?.note ? { note: promptMemory.note } : {}),
								...(promptConversation && promptConversation.turns.length > 1 ? { turns: promptConversation.turns.length } : {}),
								...(promptConversation?.check ? { check: promptCheckLine(promptConversation.check) } : {})
							};

							if (typeof stepOutput === 'string' && (stepOutput.startsWith('[AI Execution Error') || stepOutput.startsWith('[AI Service Error') || stepOutput.startsWith('[AI Execution Notice'))) {
								throw new Error(stepOutput);
							}
							if (promptConversation?.error) {
								throw new Error(promptConversation.error);
							}
							if (promptConversation?.check && !promptConversation.check.passed) {
								throw new Error(promptCheckLine(promptConversation.check));
							}
							break;
						}

						case 'ai_agent': {
							// CI-140: AI Agent card: the shared agent loop with the card's tools, limits and thinking strength
							const agentTicketFolder = ticketUri.path.endsWith('.md') ? ticketFolderOfFile(ticketUri) : ticketUri;
							const agentKey = aiAgentLiveRuns.cardKey(agentTicketFolder.fsPath, field.id || fieldLabel);
							const agentFolderNow = async () => (await runLocation.resolve()) ? runLocation.folder : undefined;
							// CI-248: the progress is saved while the card runs; a card that runs already keeps its own saver
							const agentCardId = field.id || fieldLabel;
							const agentRuns = aiAgentLiveRuns.isRunning(agentKey);
							const interrupted = agentRuns ? undefined : await readInterruptedRun(this.fileService, agentKey, agentTicketFolder, agentCardId, pickAiAgentRunRecord(parseAiAgentTicketValue(customMetadata[fieldLabel]))?.lastExecuted);
							const agentSaver = agentRuns ? undefined : new AiAgentProgressSaver(agentKey, agentCardId, agentFolderNow, this.fileService, this.logService);
							if (agentSaver) {
								agentSavers.push(agentSaver);
							}
							const agentRun = await this._runAiAgentField(field, fieldLabel, customMetadata[fieldLabel], contextVariables, {
								...(agentSaver ? { saver: agentSaver } : {}),
								...(interrupted ? { interrupted } : {}),
								ticket: { id: ticketResult.ticketId, title: ticketResult.title, folder: agentTicketFolder, currentFolder: agentFolderNow },
								workspaceUri: wsUri,
								callChain: ticketCallChain,
								cardKey: agentKey,
								storedValues: customMetadata,
								cardTitles: fieldsToRun.map(f => f.label || '').filter(Boolean),
								// CI-191: Continue (only this card, from its button; CI-321: or a repair that was interrupted)
								continueRun: !!options.aiAgentContinue,
								freestyle: isFreestyleTicketType(ticketResult.ticketType),
								shown: options.onlyFieldId ? options.aiAgentShown : undefined
							}, isCancelled, message => {
								try { options.onStepMessage?.({ fieldId: field.id, fieldLabel, fieldType, message }); } catch { }
							});
							customMetadata[fieldLabel] = JSON.stringify(agentRun.ticketValue);
							stepDetails = aiAgentStepDetails(agentRun.record);
							if (agentRun.error) {
								throw new Error(agentRun.error);
							}
							stepOutput = agentRun.output;
							contextVariables[fieldLabel] = stepOutput;
							contextVariables[this._cleanKey(fieldLabel)] = stepOutput;
							break;
						}

						case 'tts': {
							// 3.5 Audio / TTS Primitive: check cached local MP3 file or synthesize speech via LLM API
							// CI-238 (ANYAG-0998): key, provider, model, voice ... by the one rule the card on the ticket page shows
							// (ttsCardSettings); a copy an older run left in the value never wins
							const ttsFreestyle = isFreestyleTicketType(ticketResult.ticketType);
							const ttsSettings = ttsCardSettings(field, customMetadata[fieldLabel], ttsFreestyle);
							let rawText = field.defaultContent || '';
							let displayText = field.ttsDisplayText || '';
							// CI-298: the card's own model, else the user's Speech Model, else the run stops (when audio has to be made)
							const ttsTarget = ttsTargetOf(ttsSettings, this.speechModel());
							const targetCredId = ttsTarget?.targetCredentialId;
							const targetProvider = ttsTarget?.targetProvider;
							const targetModel = ttsTarget?.targetModel;
							const ttsFormat = ttsSettings.ttsFormat;
							const ttsVoice = ttsTarget?.ttsVoice;
							const ttsLanguage = ttsSettings.ttsLanguage;
							let audioFileName = '';
							let audioRelativePath = '';
							let lastGenerated = '';
							let lastSynthesizedText = '';

							const ttsValue = ttsValueObject(customMetadata[fieldLabel]);
							if (ttsValue) {
								if (ttsValue.text !== undefined) { rawText = String(ttsValue.text); }
								if (ttsValue.displayText !== undefined) { displayText = String(ttsValue.displayText); }
								else if (ttsValue.ttsDisplayText !== undefined) { displayText = String(ttsValue.ttsDisplayText); }
								if (ttsValue.audioFileName) { audioFileName = String(ttsValue.audioFileName); }
								if (ttsValue.audioRelativePath) { audioRelativePath = String(ttsValue.audioRelativePath); }
								if (ttsValue.lastGenerated) { lastGenerated = String(ttsValue.lastGenerated); }
								if (ttsValue.lastSynthesizedText !== undefined) { lastSynthesizedText = String(ttsValue.lastSynthesizedText); }
							} else if (typeof customMetadata[fieldLabel] === 'string' && String(customMetadata[fieldLabel]).trim()) {
								// a plain text value is the card's display text (as the page shows it)
								displayText = String(customMetadata[fieldLabel]).trim();
							}

							const effectiveSynthSource = rawText.trim() ? rawText : displayText;
							const interpolatedText = this._interpolateVariables(effectiveSynthSource, contextVariables).trim();

							// Check if MP3 already exists on disk and text has not changed
							let isCachedOnDisk = false;
							if (audioRelativePath && interpolatedText && lastSynthesizedText === interpolatedText) {
								const existingAudioUri = URI.joinPath(ticketUri, audioRelativePath);
								if (await this.fileService.exists(existingAudioUri)) {
									isCachedOnDisk = true;
								}
							}

							if (isCachedOnDisk) {
								this.logService.info(`[TicketWorkflowRuntime] Reusing existing saved TTS audio '${audioRelativePath}' without repeating LLM API call.`);
								stepOutput = audioRelativePath;
							} else if (interpolatedText) {
								if (!ttsTarget) {
									throw new Error(noTtsModelMessage(fieldLabel));
								}
								const credService = this.instantiationService.invokeFunction(accessor => {
									try { return accessor.get(IAgentCredentialService); } catch { return undefined; }
								});
								if (!credService?.synthesizeSpeech) {
									throw new Error(`Text to Speech '${fieldLabel}': credential service unavailable.`);
								}
								const ttsRes = await credService.synthesizeSpeech({
									text: interpolatedText,
									modelId: targetModel,
									credentialId: targetCredId || undefined,
									providerId: targetProvider,
									format: ttsFormat,
									voice: ttsVoice,
									language: ttsLanguage || undefined
								});
								if (!ttsRes.success || !ttsRes.audioBuffer) {
									// CI-298: a failed card like any other (classifyStepFailure: an exception, as a failed AI Prompt), as in a workflow node
									throw new Error(`Text to Speech '${fieldLabel}' failed: ${ttsRes.error || 'synthesis failed'}`);
								}
								const attachDir = URI.joinPath(ticketUri, 'attachments');
								if (!(await this.fileService.exists(attachDir))) {
									await this.fileService.createFolder(attachDir);
								}
								const safeKey = this._cleanKey(fieldLabel) || 'tts_audio';
								audioFileName = `tts_${safeKey}.${ttsRes.format || ttsFormat}`;
								audioRelativePath = `attachments/${audioFileName}`;
								const audioUri = URI.joinPath(ticketUri, audioRelativePath);
								const audioBytes = ttsRes.audioBuffer;
								await withTicketAttachmentChange(this.fileService, ticketUri, 'Workflow', () => this.fileService.writeFile(audioUri, VSBuffer.wrap(audioBytes)));
								lastGenerated = new Date().toISOString();
								lastSynthesizedText = interpolatedText;
								stepOutput = audioRelativePath;
							} else {
								stepOutput = '[TTS Skipped: Empty text]';
							}

							// CI-238: a run writes only the audio it made (the text and the settings stay as they are)
							customMetadata[fieldLabel] = JSON.stringify(ttsValueAfterRun(field, customMetadata[fieldLabel], { audioFileName, audioRelativePath, lastGenerated, lastSynthesizedText }, ttsFreestyle));
							contextVariables[fieldLabel] = stepOutput;
							contextVariables[this._cleanKey(fieldLabel)] = stepOutput;

							stepDetails = {
								text: interpolatedText,
								model: targetModel,
								provider: targetProvider,
								format: ttsFormat,
								audioFile: audioRelativePath,
								cached: isCachedOnDisk
							};
							break;
						}

						case 'media_player': {
							let mediaFilePath = field.mediaFilePath || '';
							let mediaFileName = field.mediaFileName || '';
							let mediaPlaybackRate = typeof field.mediaPlaybackRate === 'number' ? field.mediaPlaybackRate : 1.0;
							let mediaAutoPlay = Boolean(field.mediaAutoPlay);
							let mediaMimeType = field.mediaMimeType || '';
							let storedMediaValue: Record<string, unknown> | undefined;

							if (customMetadata[fieldLabel]) {
								const metaVal = customMetadata[fieldLabel];
								if (typeof metaVal === 'string') {
									const trimmed = metaVal.trim();
									if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
										try {
											const parsed = JSON.parse(trimmed);
											storedMediaValue = isWorkflowRecord(parsed) ? parsed : undefined;
											if (parsed.mediaFilePath !== undefined) { mediaFilePath = String(parsed.mediaFilePath); }
											else if (parsed.filePath !== undefined) { mediaFilePath = String(parsed.filePath); }
											if (parsed.mediaFileName !== undefined) { mediaFileName = String(parsed.mediaFileName); }
											else if (parsed.fileName !== undefined) { mediaFileName = String(parsed.fileName); }
											if (parsed.mediaMimeType !== undefined) { mediaMimeType = String(parsed.mediaMimeType); }
											if (typeof parsed.mediaPlaybackRate === 'number') { mediaPlaybackRate = parsed.mediaPlaybackRate; }
											if (parsed.mediaAutoPlay !== undefined) { mediaAutoPlay = Boolean(parsed.mediaAutoPlay); }
										} catch {
											mediaFilePath = trimmed;
										}
									} else {
										mediaFilePath = trimmed;
									}
								}
							}

							const interpolatedPath = this._interpolateVariables(mediaFilePath, contextVariables).trim();
							const resolvedName = mediaFileName || (interpolatedPath ? (interpolatedPath.split(/[\\/]/).pop() || interpolatedPath) : '');
							const detected = detectMediaFileInfo(resolvedName || interpolatedPath, mediaMimeType);
							stepOutput = interpolatedPath || resolvedName || '';

							const mediaValue = {
								mediaFilePath: interpolatedPath,
								mediaFileName: resolvedName,
								mediaKind: detected.kind,
								mediaMimeType: detected.mimeType,
								mediaPlaybackRate,
								mediaAutoPlay,
								// Keep the subtitles file reference and dictation answers (CI-45).
								...pickMediaSubtitlesState(storedMediaValue)
							};
							customMetadata[fieldLabel] = JSON.stringify(mediaValue);
							stepDetails = {
								filePath: interpolatedPath,
								fileName: resolvedName,
								mediaKind: detected.kind,
								mimeType: detected.mimeType,
								playbackRate: mediaPlaybackRate
							};
							// Subtitles enabled (CI-46): saved subtitles of this file, else extracted now; a failed or
							// refused extraction fails the step (thrown) like any other component error.
							if (field.mediaSubtitlesEnabled) {
								const subs = await this._ensureMediaSubtitles(ticketUri, fieldLabel, field, interpolatedPath, resolvedName, storedMediaValue, isCancelled, message => {
									try { options.onStepMessage?.({ fieldId: field.id, fieldLabel, fieldType, message }); } catch { }
								});
								stepDetails.logs = subs.log;
								if (subs.doc) {
									customMetadata[fieldLabel] = JSON.stringify({ ...mediaValue, subtitlesFile: subs.subtitlesFile });
									const subtitlesText = toTimedText(subs.doc.segments);
									stepDetails.subtitlesFile = subs.subtitlesFile;
									stepDetails.subtitleLines = subs.doc.segments.length;
									stepDetails.subtitlesExtracted = subs.extracted;
									contextVariables[`${fieldLabel} Path`] = stepOutput;
									contextVariables[`${fieldLabel} Subtitles`] = subtitlesText;
									contextVariables[this._cleanKey(`${fieldLabel} Subtitles`)] = subtitlesText;
									stepOutput = subtitlesText;
								}
							}
							contextVariables[fieldLabel] = stepOutput;
							contextVariables[this._cleanKey(fieldLabel)] = stepOutput;
							break;
						}

						case 'voice_note': {
							if (!field.voiceRunInFlow) {
								// Voice Note is commentary-only by default — skip execution
								continue;
							}
							// CI-238: the recordings the card on the page shows: the ticket's (its value) when it has them, else the card's
							const voiceContent = voiceNoteContent(field, customMetadata[fieldLabel] ?? customMetadata[field.id]);
							const clips = voiceContent.clips.filter(c => voiceNoteClipHasAudio(c));
							const rate = typeof field.voicePlaybackRate === 'number' && Number.isFinite(field.voicePlaybackRate) ? field.voicePlaybackRate : 1.0;
							const playedCount = await this._playVoiceNoteClipsSequentially(clips, rate, ticketUri);
							const combinedTranscript = (voiceContent.transcript || clips.map(c => (c.transcript || '').trim()).filter(Boolean).join('\n\n')).trim();
							stepOutput = combinedTranscript;
							contextVariables[fieldLabel] = stepOutput;
							contextVariables[this._cleanKey(fieldLabel)] = stepOutput;
							stepDetails = {
								clipCount: clips.length,
								playedCount,
								transcript: combinedTranscript
							};
							break;
						}

						case 'python': {
							// 4. Python Primitive: execute automation script using specified interpreter or virtualenv
							let rawCode = field.pythonCode || '';
							let pythonPath = field.pythonPath || '';
							let externalScripts: string[] = Array.isArray(field.externalScripts) ? [...field.externalScripts] : [];
							// CI-77: "Time limit" stored on this ticket's card wins over the template's, like code / pythonPath
							let ticketTimeLimit: unknown = undefined;

							const rawMetaVal: unknown = customMetadata[fieldLabel];
							if (rawMetaVal) {
								if (typeof rawMetaVal === 'string') {
									const trimmed = rawMetaVal.trim();
									if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
										try {
											const parsed = JSON.parse(trimmed);
											// CI-238: one code key: `code` (what the page shows), the older `pythonCode` only without it
											if (pythonCodeOfValue(parsed) !== undefined) { rawCode = pythonCodeOfValue(parsed)!; }
											if (parsed.pythonPath !== undefined) { pythonPath = String(parsed.pythonPath); }
											if (Array.isArray(parsed.externalScripts)) { externalScripts = parsed.externalScripts; }
											if (parsed[PYTHON_TIME_LIMIT_KEY] !== undefined) { ticketTimeLimit = parsed[PYTHON_TIME_LIMIT_KEY]; }
										} catch {
											rawCode = trimmed;
										}
									} else {
										rawCode = trimmed;
									}
								} else if (isWorkflowRecord(rawMetaVal)) {
									if (pythonCodeOfValue(rawMetaVal) !== undefined) { rawCode = pythonCodeOfValue(rawMetaVal)!; }
									if (rawMetaVal.pythonPath !== undefined) {
										const p = rawMetaVal.pythonPath;
										if (isWorkflowRecord(p)) {
											pythonPath = String(p.interpreterPath || p.pythonPath || '');
										} else {
											const s = String(p);
											pythonPath = s === '[object Object]' ? '' : s;
										}
									}
									if (Array.isArray(rawMetaVal.externalScripts)) {
										externalScripts = rawMetaVal.externalScripts;
									}
									if (rawMetaVal[PYTHON_TIME_LIMIT_KEY] !== undefined) { ticketTimeLimit = rawMetaVal[PYTHON_TIME_LIMIT_KEY]; }
								}
							}

							if (!rawCode && field.defaultContent) {
								rawCode = field.defaultContent;
							}

							const interpolatedCode = this._interpolateVariables(rawCode, contextVariables);

							this.logService.info(`[TicketWorkflowRuntime] Executing Python primitive '${fieldLabel}'...`);
							const execResult = await this.executePythonScript(wsUri, ticketUri, pythonPath, interpolatedCode, contextVariables, externalScripts, runOrigin, {
								timeLimitSec: pickPythonTimeLimitSetting(ticketTimeLimit, field.pythonTimeoutSec),
								ai: limitedStart(options.callChain?.aiLimit, `Run the Python script "${fieldLabel}" of ticket ${ticketResult.ticketId}`),
								startedBy: options.callChain
							});

							// CI-72: the output is OUTPUT (or set_output / RESULT), None (null) when the script does not set it;
							// the console output stays on the card and in {var}_logs
							const returnVal = execResult.result !== undefined ? execResult.result : null;
							stepOutput = returnVal;
							// CI-238: a run writes only its result (the code, interpreter, scripts, time limit and lock stay as
							// they are; an older `pythonCode` becomes `code`): never the template's code copied into the value
							customMetadata[fieldLabel] = JSON.stringify(pythonValueAfterRun(customMetadata[fieldLabel], {
								interpolatedCode: interpolatedCode,
								result: execResult.result,
								output: execResult.output,
								exitCode: execResult.exitCode,
								durationMs: execResult.durationMs,
								lastExecuted: new Date().toISOString()
							}));
							contextVariables[fieldLabel] = returnVal;
							contextVariables[this._cleanKey(fieldLabel)] = returnVal;
							contextVariables[`${this._cleanKey(fieldLabel)}_result`] = execResult.result;
							contextVariables[`${this._cleanKey(fieldLabel)}_output`] = returnVal;
							contextVariables[`${this._cleanKey(fieldLabel)}_logs`] = execResult.output;
							contextVariables[`${this._cleanKey(fieldLabel)}_code`] = rawCode;

							stepDetails = {
								pythonPath: execResult.pythonPath || pythonPath,
								rawCode: rawCode,
								executedCode: interpolatedCode,
								commandLogs: execResult.output, // stdout & stderr
								result: execResult.result,
								exitCode: execResult.exitCode,
								durationMs: execResult.durationMs,
								error: (execResult.exitCode !== 0 || !execResult.success) ? (execResult.error || `Python script exited with code ${execResult.exitCode}`) : undefined
							};

							if (execResult.exitCode !== 0 || !execResult.success) {
								const pyErrMsg = execResult.error || `Python script exited with code ${execResult.exitCode}${execResult.output ? `:\n${execResult.output}` : ''}`;
								throw new Error(pyErrMsg);
							}
							break;
						}

						case 'ssh': {
							let sshHost = field.sshHost || '';
							let sshPort: number | string = field.sshPort || 22;
							let sshUser = field.sshUser || 'root';
							let sshPassword = field.sshPassword || '';
							let sshCwd = field.sshCwd || '';
							let rawCommandsList: string[] = normalizeSshCommandsList(field.sshCommands, field.sshCommand || field.defaultContent || '');
							let existingOutput = field.sshOutput || '';
							let sshOutputLines: number = typeof field.sshOutputLines === 'number' && field.sshOutputLines > 0 ? field.sshOutputLines : 50;
							let history: unknown[] = [];

							const rawSshMeta = customMetadata[fieldLabel];
							const sshVal = normalizeSshTicketValue(rawSshMeta);
							if (sshVal) {
								// Ticket value uses the same names as the template config (sshHost, sshPort, ...).
								if (sshVal.sshHost !== undefined) { sshHost = String(sshVal.sshHost ?? ''); }
								if (sshVal.sshPort !== undefined) { sshPort = sshVal.sshPort ?? 22; }
								if (sshVal.sshUser !== undefined) { sshUser = String(sshVal.sshUser ?? 'root'); }
								if (sshVal.sshPassword !== undefined) { sshPassword = String(sshVal.sshPassword ?? ''); }
								if (sshVal.sshCwd !== undefined) { sshCwd = String(sshVal.sshCwd ?? ''); }
								if (Array.isArray(sshVal.sshCommands)) {
									rawCommandsList = normalizeSshCommandsList(sshVal.sshCommands);
								} else if (sshVal.sshCommand !== undefined) {
									rawCommandsList = normalizeSshCommandsList(undefined, String(sshVal.sshCommand ?? ''));
								}
								if (sshVal.sshOutput !== undefined) { existingOutput = String(sshVal.sshOutput); }
								if (sshVal.sshOutputLines !== undefined) {
									const parsedN = Number(sshVal.sshOutputLines);
									if (!isNaN(parsedN) && parsedN > 0) { sshOutputLines = Math.floor(parsedN); }
								}
								if (Array.isArray(sshVal.history)) { history = sshVal.history; }
							} else if (typeof rawSshMeta === 'string' && rawSshMeta.trim()) {
								rawCommandsList = [rawSshMeta.trim()];
							} else if (Array.isArray(rawSshMeta)) {
								rawCommandsList = normalizeSshCommandsList(rawSshMeta);
							}

							if (inputOverrides[fieldLabel] !== undefined) {
								const ovVal = inputOverrides[fieldLabel];
								if (typeof ovVal === 'string') {
									rawCommandsList = [ovVal];
								} else if (Array.isArray(ovVal)) {
									rawCommandsList = normalizeSshCommandsList(ovVal);
								} else if (isWorkflowRecord(ovVal)) {
									const ov = normalizeSshTicketValue(ovVal) ?? {};
									if (ov.sshHost) { sshHost = String(ov.sshHost); }
									if (ov.sshPort) { sshPort = ov.sshPort; }
									if (ov.sshUser) { sshUser = String(ov.sshUser); }
									if (ov.sshPassword) { sshPassword = String(ov.sshPassword); }
									if (ov.sshCwd) { sshCwd = String(ov.sshCwd); }
									if (Array.isArray(ov.sshCommands)) {
										rawCommandsList = normalizeSshCommandsList(ov.sshCommands);
									} else if (ov.sshCommand) {
										rawCommandsList = normalizeSshCommandsList(undefined, String(ov.sshCommand));
									}
									if (ov.sshOutputLines) {
										const parsedN = Number(ov.sshOutputLines);
										if (!isNaN(parsedN) && parsedN > 0) { sshOutputLines = Math.floor(parsedN); }
									}
								}
							}

							const batchRes = await this.executeSshBatchCommands({
								workspaceUri: wsUri,
								host: sshHost,
								port: sshPort,
								user: sshUser,
								password: sshPassword,
								cwd: sshCwd,
								commands: rawCommandsList,
								outputLines: sshOutputLines,
								existingTerminalLog: existingOutput,
								contextVariables,
								isCancelled,
								ai: limitedStart(options.callChain?.aiLimit, `Run the SSH card "${fieldLabel}" of ticket ${ticketResult.ticketId}`),
								onCommandProgress: (prog) => {
									if (prog.phase === 'done' && prog.result) {
										history = [...history.slice(-49), {
											timestamp: new Date().toISOString(),
											cwd: prog.cwd || '~',
											command: prog.command,
											output: prog.rawOutput || '',
											exitCode: prog.result.exitCode,
											durationMs: prog.result.durationMs
										}];
									}
								}
							});

							if (!batchRes.success) {
								stepDetails = {
									host: batchRes.host,
									port: batchRes.port,
									user: batchRes.user,
									cwd: batchRes.cwd,
									commands: batchRes.resolvedCommands,
									failedCommandIndex: batchRes.failedCommandIndex,
									failedCommand: batchRes.failedCommand,
									error: batchRes.error
								};
								const sshErr = batchRes.error || `SSH Connection Failed (${batchRes.user}@${batchRes.host}:${batchRes.port})`;
								// CI-109: the card shows that its latest run failed (its earlier output is kept), also after a reopen
								customMetadata[fieldLabel] = JSON.stringify({
									...(normalizeSshTicketValue(rawSshMeta) ?? {}),
									exitCode: batchRes.exitCode,
									durationMs: batchRes.durationMs,
									sshLastExecuted: new Date().toISOString(),
									sshLastError: sshErr
								});
								throw new Error(sshErr);
							}

							stepOutput = batchRes.jsonOutput;
							// Saved with the template config names. Config values are kept RAW (e.g. `{SSH_PASSWORD}`), never the
							// resolved secret; resolved host/commands go to the run details only.
							customMetadata[fieldLabel] = JSON.stringify({
								sshHost,
								sshPort,
								sshUser,
								sshPassword,
								sshCwd: batchRes.cwd || sshCwd,
								sshCommand: rawCommandsList[0] || '',
								sshCommands: rawCommandsList,
								sshOutputLines,
								sshQuickCommands: normalizeSshQuickCommands((normalizeSshTicketValue(rawSshMeta)?.sshQuickCommands) ?? field.sshQuickCommands),
								sshOutput: batchRes.terminalTranscript,
								sshLastRawOutput: batchRes.rawEntries.length > 0 ? batchRes.rawEntries[batchRes.rawEntries.length - 1].rawOutput : '',
								sshLastRawEntries: batchRes.rawEntries,
								sshLastOutput: stepOutput,
								exitCode: batchRes.exitCode,
								durationMs: batchRes.durationMs,
								sshLastExecuted: new Date().toISOString(),
								history
							});
							stepDetails = {
								host: batchRes.host,
								port: batchRes.port,
								user: batchRes.user,
								cwd: batchRes.cwd,
								commands: batchRes.resolvedCommands,
								outputLines: sshOutputLines,
								output: stepOutput,
								exitCode: batchRes.exitCode,
								durationMs: batchRes.durationMs
							};
							if (batchRes.exitCode !== 0) {
								throw new Error(`SSH commands exited with code ${batchRes.exitCode}`);
							}
							contextVariables[fieldLabel] = stepOutput;
							contextVariables[this._cleanKey(fieldLabel)] = stepOutput;
							contextVariables[`${this._cleanKey(fieldLabel)}_output`] = stepOutput;
							break;
						}

						case 'button_group': {
							// Human approval gate (CI-25): wait until a person clicks one of the buttons
							const buttons = normalizeDecisionButtons(field.buttons);
							const decisions = this._getHumanDecisionService();
							if (!decisions) {
								throw new Error(`'${fieldLabel}' needs a decision but the decision service is not available.`);
							}
							try { options.onStepMessage?.({ fieldId: field.id, fieldLabel, fieldType, message: 'Waiting for your decision' }); } catch { }
							if (activityRunId) {
								activity?.waitRun(activityRunId, fieldLabel);
							}
							const decision = await decisions.request({
								fieldId: field.id,
								fieldLabel,
								buttons,
								ticketUri: ticketResult.entityUri,
								ticketId: ticketResult.ticketId,
								ticketTitle: ticketResult.title,
								workflowRunId: options.humanDecisionContext?.workflowRunId,
								workflowNodeId: options.humanDecisionContext?.workflowNodeId,
								workflowNodeLabel: options.humanDecisionContext?.workflowNodeLabel,
								...gateOwnersOf(options.callChain),
								...(activityRunId ? { runRecordId: activityRunId } : {}),
								// CI-145: the card's "Let the AI press these buttons" (default off)
								allowAiPress: field.allowAiPress === true,
								waitingPrompt: resolveWaitingPrompt(field.waitingPrompt, text => this._interpolateVariables(text, contextVariables))
							}, isCancelled, this._stopRunAtGate(options.humanDecisionContext));
							if (activityRunId) {
								activity?.resumeRun(activityRunId);
							}
							if (!decision) {
								stoppedByUser = true;
								throw new Error(`Stopped: the run was stopped while '${fieldLabel}' was waiting for a decision.`);
							}
							customMetadata[fieldLabel] = JSON.stringify(decision);
							if (decision.targetStatus) {
								decidedStatus = decision.targetStatus;
							}
							stepOutput = publishButtonGroupOutputs(contextVariables, fieldLabel, decision, [outputVariableNameOf(field, fieldLabel, runVarNames)]);
							stepDetails = { ...decision, buttons: buttons.map(b => b.label) };
							break;
						}

						case 'git': {
							// Git component (CI-24): the ticket's own settings win over the template
							const rawGitMeta = customMetadata[fieldLabel] ?? customMetadata[field.id];
							const ticketGit = normalizeGitTicketValue(rawGitMeta);
							const gitConfig = effectiveGitConfig(pickGitConfig(field), ticketGit);
							if (isGitReferenceOnly(gitConfig)) {
								// Pre CI-24 reference-only component: nothing to run
								stepOutput = this._interpolateVariables(String(gitConfig.gitRemoteUrl ?? ''), contextVariables);
								contextVariables[fieldLabel] = stepOutput;
								contextVariables[this._cleanKey(fieldLabel)] = stepOutput;
								stepDetails = { referenceOnly: true, gitRemoteUrl: stepOutput, gitBranch: field.gitBranch };
								break;
							}
							const gitRes = await this.executeGitComponent(gitConfig, { contextVariables, baseDir: wsUri.fsPath, ai: limitedStart(options.callChain?.aiLimit, `Run the Git card "${fieldLabel}" of ticket ${ticketResult.ticketId}`) });
							customMetadata[fieldLabel] = JSON.stringify(buildGitTicketValue(ticketGit, gitRes));
							stepOutput = publishGitOutputs(contextVariables, fieldLabel, gitRes, [outputVariableNameOf(field, fieldLabel, runVarNames)]);
							// CI-63: an older commit card with "add all first" now only commits; the run details say so
							const gitNotice = gitLegacyAddAllNotice(gitConfig);
							stepDetails = gitNotice ? { ...gitRes, notice: gitNotice } : { ...gitRes };
							if (!gitRes.ok) {
								throw new Error(gitRes.error ? `${gitRes.command || `git ${gitRes.gitCommand}`}: ${gitRes.error}${gitRes.stderr && gitRes.stderr !== gitRes.error ? `\n${gitRes.stderr.slice(0, 2000)}` : ''}` : `git failed with exit code ${gitRes.exitCode}`);
							}
							break;
						}

						case 'shell': {
							// Shell component (CI-55): the ticket's own settings win over the template; never retried
							const rawShellMeta = customMetadata[fieldLabel] ?? customMetadata[field.id];
							const ticketShell = normalizeShellTicketValue(rawShellMeta);
							const shellConfig = effectiveShellConfig(pickShellConfig(field), ticketShell);
							const shellWhere = `ticket '${ticketResult.title || ticketResult.ticketId}'`;
							let confirmedNow: string | undefined;
							// CI-203: also a ticket run inside a run an AI started (its call chain carries the asker)
							const askShell = options.askShellConfirm ?? options.callChain?.askShellConfirm;
							const shellRes = await this.executeShellComponent(shellConfig, {
								contextVariables,
								baseDir: wsUri.fsPath,
								ai: limitedStart(options.callChain?.aiLimit, `Run the Shell script "${fieldLabel}" of ticket ${ticketResult.ticketId}`),
								confirmationMarkers: [field.shellConfirmedHash, ticketShell?.shellConfirmedHash],
								approvedByAi: options.aiApprovedShell === true || options.callChain?.aiApprovedShell === true,
								confirmWhere: shellWhere,
								// CI-203 (B5): the AI that runs this ticket asks a person to confirm the script, then the step runs
								...(askShell ? { askConfirm: () => askShell({ shell: shellTypeOf(shellConfig), script: String(shellConfig.shellScript ?? ''), cwd: String(shellConfig.shellCwd ?? '').trim() || undefined, cardLabel: fieldLabel, where: shellWhere }), onConfirmed: (marker: string) => { confirmedNow = marker; } } : {})
							});
							customMetadata[fieldLabel] = JSON.stringify(buildShellTicketValue(confirmedNow ? { ...(ticketShell ?? {}), shellConfirmedHash: confirmedNow } : ticketShell, shellRes));
							stepOutput = publishShellOutputs(contextVariables, fieldLabel, shellRes, [outputVariableNameOf(field, fieldLabel, runVarNames)]);
							stepDetails = { ...shellRes };
							if (!shellRes.ok) {
								throw new Error(shellRes.needsConfirmation ? (shellRes.error ?? 'Shell script needs confirmation') : `${shellRes.shell} script '${fieldLabel}': ${shellRes.error || `exit code ${shellRes.exitCode}`}${shellRes.stderr && shellRes.stderr !== shellRes.error ? `\n${shellRes.stderr.slice(0, 2000)}` : ''}`);
							}
							break;
						}

						case 'schedule': {
							// Schedule component (CI-179): the scheduler starts runs; in a run it only publishes its rule as a sentence
							const scheduleConfig = effectiveScheduleConfig(pickScheduleConfig(field), normalizeScheduleTicketValue(customMetadata[fieldLabel] ?? customMetadata[field.id]));
							stepOutput = scheduleMainOutput(scheduleConfig);
							contextVariables[fieldLabel] = stepOutput;
							contextVariables[this._cleanKey(fieldLabel)] = stepOutput;
							stepDetails = { schedule: stepOutput, paused: scheduleConfig.schedulePaused === true };
							break;
						}

						case 'quiz': {
							// Quiz component (CI-220): makes its questions with AI first when asked to and it has none; then
							// publishes the last submitted result
							const runFolder = ticketUri.path.endsWith('.md') ? ticketFolderOfFile(ticketUri) : ticketUri;
							const quizRun = await this._runQuizCard(field, fieldLabel, customMetadata, fieldsToRun, runFolder);
							stepOutput = quizRun.output;
							contextVariables[fieldLabel] = stepOutput;
							contextVariables[this._cleanKey(fieldLabel)] = stepOutput;
							stepDetails = quizRun.details;
							break;
						}

						case 'check': {
							// Check component (CI-71): resolve the value, judge it; a failed check fails the step
							const ticketCheck = normalizeCheckTicketValue(customMetadata[fieldLabel] ?? customMetadata[field.id]);
							const checkConfig = effectiveCheckConfig(pickCheckConfig(field), ticketCheck);
							const { result: checkRes, output: checkOutput, details: checkDetails } = runCheckCard(checkConfig, text => this._interpolateVariables(text, contextVariables));
							customMetadata[fieldLabel] = JSON.stringify(buildCheckTicketValue(ticketCheck, checkRes));
							// CI-72: the output is true (passed) / false; the reason stays on the card and in the run record
							stepOutput = checkOutput;
							contextVariables[fieldLabel] = stepOutput;
							contextVariables[this._cleanKey(fieldLabel)] = stepOutput;
							stepDetails = checkDetails;
							if (!checkRes.passed) {
								throw new Error(checkRes.error || 'Check failed');
							}
							break;
						}

						case 'http_request': {
							const effectiveField: IRuntimeCustomField = { ...field };
							const rawHttpMeta = customMetadata[fieldLabel] ?? customMetadata[field.id];
							const httpVal = normalizeHttpTicketValue(rawHttpMeta);
							if (httpVal) {
								// The ticket value uses the template config names; every request setting saved on the ticket wins.
								for (const key of HTTP_REQUEST_CONFIG_KEYS) {
									const v = httpVal[key];
									if (v === undefined || v === null) {
										continue;
									}
									if ((key === 'httpParams' || key === 'httpHeaders') && !Array.isArray(v)) {
										continue;
									}
									if (key === 'httpTimeoutMs') {
										const n = Number(v);
										if (!isNaN(n) && n > 0) {
											effectiveField.httpTimeoutMs = n;
										}
										continue;
									}
									if (key === 'httpUrl' && String(v).trim() === '') {
										continue;
									}
									Reflect.set(effectiveField, key, v);
								}
							}
							const httpRes = await this.executeHttpRequest(effectiveField, contextVariables);
							field.httpResponseStatus = httpRes.status;
							field.httpResponseStatusText = httpRes.statusText;
							field.httpResponseHeaders = httpRes.headers;
							field.httpResponseBody = httpRes.rawText;
							field.httpResponseData = httpRes.data;
							field.defaultContent = typeof httpRes.data === 'object' ? JSON.stringify(httpRes.data, null, 2) : (httpRes.rawText || '');
							field.httpLastExecutionTime = new Date().toISOString();
							field.httpLastDurationMs = httpRes.durationMs;

							// Pure business output: ONLY the response payload, NEVER transport/HTTP metadata!
							const cleanHttpData = (httpRes.data !== undefined && httpRes.data !== null)
								? httpRes.data
								: (httpRes.body !== undefined && httpRes.body !== null ? httpRes.body : (httpRes.rawText || ''));
							stepOutput = cleanHttpData;

							// Keep the request settings (template config names) and add the response next to them, instead of
							// replacing the whole ticket value with the response.
							const savedHttp: Record<string, unknown> = { ...(httpVal ?? {}) };
							for (const key of HTTP_REQUEST_CONFIG_KEYS) {
								const effectiveVal: unknown = Reflect.get(effectiveField, key);
								if (savedHttp[key] === undefined && effectiveVal !== undefined) {
									savedHttp[key] = effectiveVal;
								}
							}
							Object.assign(savedHttp, {
								httpResponseStatus: httpRes.status,
								httpResponseStatusText: httpRes.statusText,
								httpResponseHeaders: httpRes.headers,
								httpResponseBody: httpRes.rawText,
								httpResponseData: httpRes.data,
								httpLastExecutionTime: new Date().toISOString(),
								httpLastDurationMs: httpRes.durationMs
							});
							customMetadata[fieldLabel] = JSON.stringify(savedHttp);
							customMetadata[`${fieldLabel}_status`] = String(httpRes.status);
							customMetadata[`${fieldLabel}_ok`] = String(httpRes.ok);

							contextVariables[fieldLabel] = cleanHttpData;
							contextVariables[this._cleanKey(fieldLabel)] = cleanHttpData;
							if (field.outputVariableName) {
								contextVariables[field.outputVariableName] = cleanHttpData;
								contextVariables[this._cleanKey(field.outputVariableName)] = cleanHttpData;
							}
							if (field.id) {
								contextVariables[field.id] = cleanHttpData;
							}
							const prevLabels = getPreviousLabels(field);
							for (const pl of prevLabels) {
								if (pl && typeof pl === 'string') {
									contextVariables[pl] = cleanHttpData;
									contextVariables[this._cleanKey(pl)] = cleanHttpData;
								}
							}
							contextVariables[`${fieldLabel}_status`] = httpRes.status;
							contextVariables[`${this._cleanKey(fieldLabel)}_status`] = httpRes.status;
							contextVariables[`${fieldLabel}_ok`] = httpRes.ok;
							contextVariables[`${this._cleanKey(fieldLabel)}_ok`] = httpRes.ok;
							if (httpRes.data !== null && httpRes.data !== undefined) {
								contextVariables[`${fieldLabel}_data`] = httpRes.data;
								contextVariables[`${this._cleanKey(fieldLabel)}_data`] = httpRes.data;
							}
							contextVariables[`${fieldLabel}_body`] = httpRes.body;
							contextVariables[`${this._cleanKey(fieldLabel)}_body`] = httpRes.body;
							contextVariables[`${fieldLabel}_raw`] = httpRes.rawText;
							contextVariables[`${this._cleanKey(fieldLabel)}_raw`] = httpRes.rawText;

							stepDetails = {
								method: httpRes.method,
								url: httpRes.url,
								status: httpRes.status,
								statusText: httpRes.statusText,
								ok: httpRes.ok,
								headers: httpRes.headers,
								durationMs: httpRes.durationMs,
								error: httpRes.error
							};

							if (!httpRes.ok) {
								const httpErrMsg = httpRes.error || `HTTP ${httpRes.method} to '${httpRes.url}' failed with status ${httpRes.status} ${httpRes.statusText || ''}`;
								throw new Error(httpErrMsg);
							}
							break;
						}

						case 'table': {
							// 4.5 Data Table (SQLite / Structured Grid) Primitive
							const defaultTableSlug = this._cleanKey(fieldLabel) || 'ticket_table';
							let tableColumns: ITableColumnDefinition[] = Array.isArray(field.tableColumns) ? [...field.tableColumns] : [];
							let tableRows: Record<string, unknown>[] = Array.isArray(field.tableRows) ? [...field.tableRows] : [];
							let dbEngine: string = field.tableDbEngine || 'sqlite';
							let dbPath = field.tableDbPath || '';
							let dbTableName = field.tableDbTableName || defaultTableSlug;
							let autoSyncDb = Boolean(field.tableAutoSyncDb);
							let sqlQuery = field.tableSqlQuery || '';
							let cardTables = field.tableDbTables;
							// CI-123: the ticket's own "Write changes to the database automatically" wins over the template's
							let ticketAutoWriteDb: boolean | undefined;
							let keptTableValue: Record<string, unknown> = {};

							const rawTableMeta = customMetadata[fieldLabel];
							if (rawTableMeta) {
								let parsedObj: unknown = undefined;
								if (typeof rawTableMeta === 'string') {
									const trimmed = rawTableMeta.trim();
									if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
										try {
											parsedObj = JSON.parse(trimmed);
										} catch { }
									}
								} else if (isWorkflowRecord(rawTableMeta)) {
									parsedObj = rawTableMeta;
								}
								if (isWorkflowRecord(parsedObj)) {
									if (Array.isArray(parsedObj.columns) && parsedObj.columns.length > 0) { tableColumns = parsedObj.columns; }
									if (Array.isArray(parsedObj.rows) && parsedObj.rows.length > 0) { tableRows = parsedObj.rows; }
									if (parsedObj.dbEngine) { dbEngine = String(parsedObj.dbEngine); }
									cardTables = parseTableDbRelations(parsedObj.dbTables) ?? cardTables;
									if (typeof parsedObj.dbPath === 'string' && parsedObj.dbPath.trim() !== '') { dbPath = parsedObj.dbPath; }
									if (typeof parsedObj.tableName === 'string' && parsedObj.tableName.trim() !== '') {
										if (!(field.tableDbTableName && parsedObj.tableName.trim() === defaultTableSlug && field.tableDbTableName !== defaultTableSlug)) {
											dbTableName = parsedObj.tableName;
										}
									}
									if (parsedObj.autoSyncDb !== undefined) { autoSyncDb = Boolean(parsedObj.autoSyncDb); }
									if (typeof parsedObj.sqlQuery === 'string' && parsedObj.sqlQuery.trim() !== '') { sqlQuery = parsedObj.sqlQuery; }
									if (typeof parsedObj.autoWriteDb === 'boolean') { ticketAutoWriteDb = parsedObj.autoWriteDb; }
									keptTableValue = keptTableValueOf(parsedObj);
								}
							}
							const autoWriteDb = effectiveTableAutoWriteDb(field.tableAutoWriteDb, ticketAutoWriteDb);
							let dbWriteChoice: ITableDbWriteChoice | undefined;

							// CI-316: a card with a database server, or with several tables, takes names as they are and reads what
							// the SQL returned; without SQL (or when it returned nothing) the first table or view
							dbPath = safeDatabaseTarget(dbPath);
							const onServer = isServerDatabase(dbPath);
							const severalTables = onServer || (cardTables?.length ?? 0) > 1;
							if (severalTables) {
								dbTableName = cardTables?.[0]?.name || (onServer && !field.tableDbTableName && dbTableName === defaultTableSlug ? '' : dbTableName);
							}
							const rawDbTableName = dbTableName.trim();
							const isParamTableExpr = /\{[^{}]+\}/.test(rawDbTableName);
							const resolvedDbPath = this._interpolateVariables(dbPath.trim(), contextVariables).trim() || dbPath.trim();
							let resolvedTableName = this._interpolateVariables(rawDbTableName, contextVariables).trim();
							if (!resolvedTableName || /\{[^{}]+\}/.test(resolvedTableName)) {
								resolvedTableName = rawDbTableName.replace(/\{|\}/g, '').trim();
							}
							resolvedTableName = severalTables ? resolvedTableName : resolvedTableName.replace(/[^a-zA-Z0-9_]/g, '_').replace(/^_+|_+$/g, '') || 'ticket_table';
							const hasConfiguredSqlQuery = Boolean(sqlQuery && sqlQuery.trim());

							let sqliteSyncResult: ISqliteTableOperationResult | undefined;
							const tableAi = limitedStart(options.callChain?.aiLimit, `Change the database of the table "${fieldLabel}" of ticket ${ticketResult.ticketId}`);
							if (severalTables && !hasConfiguredSqlQuery) {
								if (!resolvedTableName) {
									throw new Error(`'${fieldLabel}' has no table and no SQL statement. Add a table or view to the card, or write an SQL statement.`);
								}
								const target = { ai: tableAi, workspaceUri: wsUri, ticketUri, dbPath: resolvedDbPath, tableName: resolvedTableName };
								let loadRes = await this.executeSqliteTableOperation({ ...target, action: 'load' });
								if (!loadRes.success && loadRes.tableExists === false && (isParamTableExpr || autoSyncDb) && tableColumns.length > 0) {
									loadRes = await this.executeSqliteTableOperation({
										...target, action: 'update_header', columns: tableColumns, rows: [],
										sqlLog: { ticketUri, actor: 'Workflow', component: fieldLabel, action: 'Workflow run (create empty table if missing)' }
									});
								}
								if (!loadRes.success) {
									throw new Error(loadRes.error || `The table '${resolvedTableName}' could not be read.`);
								}
								tableColumns = storedTableColumns(loadRes.columns ?? []);
								tableRows = loadRes.rows ?? [];
								sqliteSyncResult = loadRes;
							} else if (!severalTables && dbEngine === 'sqlite' && resolvedDbPath && resolvedTableName) {
								if (hasConfiguredSqlQuery) {
									// When sqlQuery is configured, execute the SQL statement according to its own semantics
									// (INSERT, SELECT, UPDATE, DELETE) without pre-syncing static tableRows into SQLite.
									if ((isParamTableExpr || autoSyncDb) && tableColumns.length > 0) {
										const inspectRes = await this.executeSqliteTableOperation({
											ai: tableAi,
											workspaceUri: wsUri,
											ticketUri,
											dbPath: resolvedDbPath,
											tableName: resolvedTableName,
											action: 'inspect_schema'
										});
										if (inspectRes.success && !inspectRes.tableExists) {
											const createRes = await this.executeSqliteTableOperation({
												ai: tableAi,
												workspaceUri: wsUri,
												ticketUri,
												dbPath: resolvedDbPath,
												tableName: resolvedTableName,
												action: 'update_header',
												columns: tableColumns,
												rows: [],
												sqlLog: { ticketUri, actor: 'Workflow', component: fieldLabel, action: 'Workflow run (create empty table if missing)' }
											});
											if (createRes.success) {
												sqliteSyncResult = createRes;
											}
										}
									}
								} else {
									// Never auto-push static template/ticket tableRows into an external SQLite database on workflow run.
									// Instead, inspect the SQLite table: if it exists, load its current schema & rows; if not, create empty header when configured.
									const inspectRes = await this.executeSqliteTableOperation({
										ai: tableAi,
										workspaceUri: wsUri,
										ticketUri,
										dbPath: resolvedDbPath,
										tableName: resolvedTableName,
										action: 'inspect_schema'
									});
									if (inspectRes.success && inspectRes.tableExists) {
										if (Array.isArray(inspectRes.columns) && inspectRes.columns.length > 0) {
											tableColumns = inspectRes.columns;
										}
										const loadRes = await this.executeSqliteTableOperation({
											ai: tableAi,
											workspaceUri: wsUri,
											ticketUri,
											dbPath: resolvedDbPath,
											tableName: resolvedTableName,
											action: 'load'
										});
										if (loadRes.success) {
											if (Array.isArray(loadRes.columns) && loadRes.columns.length > 0) {
												tableColumns = loadRes.columns;
											}
											if (Array.isArray(loadRes.rows)) {
												tableRows = loadRes.rows;
											}
											sqliteSyncResult = loadRes;
										}
									} else if ((isParamTableExpr || autoSyncDb) && tableColumns.length > 0) {
										const createRes = await this.executeSqliteTableOperation({
											ai: tableAi,
											workspaceUri: wsUri,
											ticketUri,
											dbPath: resolvedDbPath,
											tableName: resolvedTableName,
											action: 'update_header',
											columns: tableColumns,
											rows: [],
											sqlLog: { ticketUri, actor: 'Workflow', component: fieldLabel, action: 'Workflow run (create empty table if missing)' }
										});
										if (createRes.success) {
											sqliteSyncResult = createRes;
										}
									}
								}
							}

							let sqlOutputText = '';
							let interpolatedSql = '';
							let cleanedInterpolatedSql = '';
							let sqlRes: ISqliteTableOperationResult | undefined = undefined;
							if (sqlQuery.trim()) {
								interpolatedSql = this._interpolateVariables(sqlQuery.trim(), contextVariables);
								if (isParamTableExpr && rawDbTableName && interpolatedSql.includes(rawDbTableName)) {
									interpolatedSql = interpolatedSql.split(rawDbTableName).join(resolvedTableName);
								}
								cleanedInterpolatedSql = interpolatedSql
									.replace(/^```(?:sql|sqlite|sqlite3)?\s*\n?/i, '')
									.replace(/\n?```\s*$/i, '')
									.trim();
								// CI-123: SQL that changes the database waits for the user when "Write changes to the database
								// automatically" is off: the run pauses at this card (Write to Database / Don't Write)
								const dbWritePlan = dbEngine !== 'none' && resolvedDbPath ? planSqlStatementDbWrite(cleanedInterpolatedSql || interpolatedSql, resolvedTableName, resolvedDbPath) : undefined;
								if (dbWritePlan && !autoWriteDb) {
									const decisions = this._getHumanDecisionService();
									if (!decisions) {
										throw new Error(`'${fieldLabel}' needs your confirmation to write to the database, but the decision service is not available.`);
									}
									const waitingPrompt = tableDbWriteWaitingPrompt(dbWritePlan.summary);
									try { options.onStepMessage?.({ fieldId: field.id, fieldLabel, fieldType, message: waitingPrompt }); } catch { }
									if (activityRunId) {
										activity?.waitRun(activityRunId, fieldLabel);
									}
									const dbDecision = await decisions.request({
										fieldId: field.id,
										fieldLabel,
										buttons: TABLE_DB_WRITE_BUTTONS,
										ticketUri: ticketResult.entityUri,
										ticketId: ticketResult.ticketId,
										ticketTitle: ticketResult.title,
										workflowRunId: options.humanDecisionContext?.workflowRunId,
										workflowNodeId: options.humanDecisionContext?.workflowNodeId,
										workflowNodeLabel: options.humanDecisionContext?.workflowNodeLabel,
										...gateOwnersOf(options.callChain),
										...(activityRunId ? { runRecordId: activityRunId } : {}),
										waitingPrompt,
										detailLines: dbWritePlan.statements
									}, isCancelled, this._stopRunAtGate(options.humanDecisionContext));
									if (activityRunId) {
										activity?.resumeRun(activityRunId);
									}
									if (!dbDecision) {
										stoppedByUser = true;
										throw new Error(`Stopped: the run was stopped while '${fieldLabel}' was waiting for the database confirmation.`);
									}
									dbWriteChoice = {
										choice: dbDecision.buttonId === TABLE_DB_WRITE_BUTTON.id ? 'written' : 'skipped_by_user',
										by: dbDecision.by,
										at: dbDecision.at,
										summary: dbWritePlan.summary,
										statements: dbWritePlan.statements
									};
								}
								if (dbWriteChoice?.choice === 'skipped_by_user') {
									sqlOutputText = [
										`Status: NOT WRITTEN (Don't Write chosen by ${dbWriteChoice.by} at ${dbWriteChoice.at})`,
										`Database: ${resolvedDbPath}`,
										`Target Table: ${resolvedTableName || '(none)'}`,
										`Skipped: ${dbWriteChoice.summary}`,
										'',
										'--- [Resolved SQL Statement (not run)] ---',
										cleanedInterpolatedSql || interpolatedSql
									].join('\n');
								} else {
									const sqlStartMs = Date.now();
									sqlRes = await this.executeSqliteTableOperation({
										ai: tableAi,
										workspaceUri: wsUri,
										ticketUri,
										dbPath: resolvedDbPath,
										tableName: resolvedTableName,
										action: 'query',
										columns: tableColumns,
										rows: tableRows,
										sqlQuery: cleanedInterpolatedSql || interpolatedSql,
										sqlLog: { ticketUri, actor: 'Workflow', component: fieldLabel, action: 'Workflow run (SQL statement)' }
									});
									const elapsedSec = ((Date.now() - sqlStartMs) / 1000).toFixed(1);
									if (sqlRes.success) {
										// Never overwrite tableColumns with arbitrary query result columns (e.g. PRAGMA or partial SELECT).
										// Always synchronize tableColumns from the actual SQLite table schema (sqlRes.columns / sqlRes.tableExists).
										if (severalTables) {
											tableColumns = storedTableColumns((sqlRes.isSelectQuery ? sqlRes.queryColumns : sqlRes.columns) ?? []);
										} else if (sqlRes.tableExists === false) {
											tableColumns = [];
										} else if (Array.isArray(sqlRes.columns) && sqlRes.columns.length > 0) {
											tableColumns = sqlRes.columns;
										}
										if (sqlRes.isSelectQuery && !sqlRes.isPragmaQuery && Array.isArray(sqlRes.queryRows)) {
											tableRows = sqlRes.queryRows;
										} else if (!sqlRes.isPragmaQuery && Array.isArray(sqlRes.rows)) {
											tableRows = sqlRes.rows;
										} else if (sqlRes.isPragmaQuery) {
											tableRows = [];
										}
										sqliteSyncResult = sqlRes;
										const summaryLines: string[] = [
											`Status: SUCCESS (${elapsedSec}s)`,
											`Database: ${resolvedDbPath || ':memory:'}`,
											`Target Table: ${resolvedTableName || '(none)'}${rawDbTableName && rawDbTableName !== resolvedTableName ? ` (resolved from ${rawDbTableName})` : ''}`,
											`Result: ${sqlRes.message || 'SQL statement executed successfully.'}`,
											'',
											'--- [Resolved SQL Statement] ---',
											cleanedInterpolatedSql || interpolatedSql
										];
										if (sqlRes.isSelectQuery && Array.isArray(sqlRes.queryRows)) {
											if (!sqlRes.isPragmaQuery && sqlRes.queryRows.length > 10) {
												const previewSlice = sqlRes.queryRows.slice(0, 10);
												const omittedCount = sqlRes.queryRows.length - previewSlice.length;
												summaryLines.push('', `--- [Query Rows Preview (Showing first ${previewSlice.length} of ${sqlRes.queryRows.length} row(s))] ---`);
												summaryLines.push(JSON.stringify(previewSlice, null, 2));
												summaryLines.push(`... (${omittedCount} more row(s) omitted in text preview; all ${sqlRes.queryRows.length} rows are preserved in runtime data)`);
											} else {
												summaryLines.push('', `--- [Query Rows Preview (${sqlRes.queryRows.length} row(s))] ---`);
												summaryLines.push(JSON.stringify(sqlRes.queryRows, null, 2));
											}
										}
										sqlOutputText = summaryLines.join('\n');
									} else {
										sqlOutputText = [
											`Status: FAILED (${elapsedSec}s)`,
											`Database: ${resolvedDbPath || ':memory:'}`,
											`Target Table: ${resolvedTableName || '(none)'}`,
											`SQL Error: ${sqlRes.error || 'Execution failed'}`,
											'',
											'--- [Resolved SQL Statement] ---',
											cleanedInterpolatedSql || interpolatedSql
										].join('\n');
										const errTablePayload = {
											...keptTableValue,
											columns: tableColumns,
											rows: tableRows,
											dbEngine,
											dbPath,
											tableName: dbTableName,
											...(cardTables ? { dbTables: cardTables } : {}),
											...(severalTables ? { rowsFrom: 'sql' } : {}),
											autoSyncDb,
											sqlQuery,
											sqlOutput: sqlOutputText,
											output: sqlOutputText
										};
										customMetadata[fieldLabel] = JSON.stringify(errTablePayload);
										throw new Error(sqlRes.error || 'SQL statement execution failed');
									}
								}
							} else if (sqliteSyncResult) {
								sqlOutputText = sqliteSyncResult.message || JSON.stringify(sqliteSyncResult.rows || []);
								if (!sqliteSyncResult.success) {
									throw new Error(sqliteSyncResult.error || 'Database operation failed');
								}
							}

							const tablePayload = {
								...keptTableValue,
								...(dbWriteChoice ? { lastDbWrite: dbWriteChoice } : {}),
								columns: tableColumns,
								rows: tableRows,
								queryColumns: (sqliteSyncResult?.isSelectQuery && !sqliteSyncResult?.isPragmaQuery && Array.isArray(sqliteSyncResult?.queryColumns))
									? sqliteSyncResult.queryColumns
									: undefined,
								queryRows: (sqliteSyncResult?.isSelectQuery && !sqliteSyncResult?.isPragmaQuery && Array.isArray(sqliteSyncResult?.queryRows))
									? sqliteSyncResult.queryRows
									: undefined,
								dbEngine,
								dbPath,
								tableName: dbTableName,
								...(cardTables ? { dbTables: cardTables } : {}),
								...(severalTables && hasConfiguredSqlQuery && sqliteSyncResult?.isSelectQuery ? { rowsFrom: 'sql' } : {}),
								autoSyncDb,
								sqlQuery,
								sqlOutput: sqlOutputText,
								output: Array.isArray(tableRows) && tableRows.length > 0 ? JSON.stringify(tableRows) : (sqlOutputText || JSON.stringify(tableRows)),
								lastSynced: sqliteSyncResult?.success ? new Date().toISOString() : undefined
							};
							customMetadata[fieldLabel] = JSON.stringify(tablePayload);
							const tableOutputVal = (Array.isArray(tableRows) && tableRows.length > 0)
								? tableRows
								: (sqlOutputText && sqlOutputText.trim() !== '' ? sqlOutputText.trim() : tableRows);
							stepOutput = tableOutputVal;
							contextVariables[fieldLabel] = tablePayload;
							contextVariables[this._cleanKey(fieldLabel)] = tablePayload;
							contextVariables[`${fieldLabel}.output`] = sqlOutputText || tableRows;
							contextVariables[`${fieldLabel}.sqlOutput`] = sqlOutputText;
							contextVariables[`${fieldLabel}.table`] = this._formatTablePayloadAsMarkdown(tableColumns, tableRows);
							contextVariables[`${fieldLabel}.rows`] = tableRows;
							contextVariables[`${fieldLabel}.json`] = JSON.stringify(tableRows);
							contextVariables[`${fieldLabel}.columns`] = tableColumns;
							contextVariables[`${fieldLabel}.dbPath`] = dbPath;
							contextVariables[`${fieldLabel}.tableName`] = dbTableName;

							const cleanFieldLabel = this._cleanKey(fieldLabel);
							contextVariables[`${cleanFieldLabel}.output`] = sqlOutputText || tableRows;
							contextVariables[`${cleanFieldLabel}.sqlOutput`] = sqlOutputText;
							contextVariables[`${cleanFieldLabel}.table`] = this._formatTablePayloadAsMarkdown(tableColumns, tableRows);
							contextVariables[`${cleanFieldLabel}.rows`] = tableRows;
							contextVariables[`${cleanFieldLabel}.json`] = JSON.stringify(tableRows);
							contextVariables[`${cleanFieldLabel}.columns`] = tableColumns;
							contextVariables[`${cleanFieldLabel}.dbPath`] = dbPath;
							contextVariables[`${cleanFieldLabel}.tableName`] = dbTableName;
							contextVariables[`${cleanFieldLabel}_payload`] = tablePayload;
							contextVariables[`${cleanFieldLabel}_output`] = sqlOutputText;
							contextVariables[`${cleanFieldLabel}_rows`] = tableRows;
							contextVariables[`${cleanFieldLabel}_columns`] = tableColumns;
							contextVariables[`${cleanFieldLabel}_db_path`] = dbPath;
							contextVariables[`${cleanFieldLabel}_table_name`] = dbTableName;

							stepDetails = {
								columns: tableColumns,
								rowCount: tableRows.length,
								dbEngine,
								dbPath,
								tableName: dbTableName,
								sqlQuery: sqlQuery ? (cleanedInterpolatedSql || interpolatedSql || sqlQuery) : undefined,
								sqlOutput: sqlOutputText,
								autoWriteDb,
								databaseWrite: dbWriteChoice ? dbWriteChoice.choice : undefined,
								databaseWriteDecision: dbWriteChoice,
								error: (sqlRes && !sqlRes.success) ? (sqlRes.error || 'SQL statement execution failed') : undefined,
								sqliteSync: sqliteSyncResult ? {
									success: sqliteSyncResult.success,
									message: sqliteSyncResult.message,
									rowsAffected: sqliteSyncResult.rowsAffected,
									error: sqliteSyncResult.error
								} : undefined
							};

							if (sqlRes && !sqlRes.success) {
								const errMsg = sqlRes.error || `SQL Error: Execution failed on table '${resolvedTableName}' in '${resolvedDbPath}'`;
								throw new Error(errMsg);
							}
							break;
						}

						case 'output': {
							// 4. Output Manifest Primitive: aggregate enabled primitive outputs
							const aggregatedMap: Record<string, unknown> = {};
							const specs: IOutputSpec[] = field.outputSpecs || [];
							const enabledSpecs = specs.filter(s => s.enabled !== false);

							if (enabledSpecs.length > 0) {
								for (const spec of enabledSpecs) {
									const specKey = (spec.label || spec.varName || spec.fieldKey || '').trim();
									if (!specKey) {
										continue;
									}
									let rawVal: unknown;
									if (spec.isCustom || (spec.sourceExpression && spec.sourceExpression.trim().length > 0)) {
										rawVal = this._resolveOutputSpecValue(spec, contextVariables);
									} else {
										const matchedSchemaField = fieldsToRun.find(f =>
											f.type !== 'output' && (
												f.label === specKey ||
												f.label === spec.fieldKey ||
												f.id === spec.fieldKey ||
												f.id === specKey
											)
										);
										const outVarCand = matchedSchemaField
											? ((matchedSchemaField.outputVariableName || '').trim() || generateSmartPythonVarName(matchedSchemaField.label || matchedSchemaField.id, matchedSchemaField.type))
											: '';
										rawVal = contextVariables[specKey]
											?? contextVariables[spec.fieldKey]
											?? contextVariables[this._cleanKey(specKey)]
											?? (spec.fieldKey ? contextVariables[this._cleanKey(spec.fieldKey)] : undefined)
											?? (spec.varName ? contextVariables[spec.varName] : undefined)
											?? (matchedSchemaField?.label ? contextVariables[matchedSchemaField.label] : undefined)
											?? (matchedSchemaField?.id ? contextVariables[matchedSchemaField.id] : undefined)
											?? (outVarCand ? contextVariables[outVarCand] : undefined)
											?? customMetadata[specKey]
											?? customMetadata[spec.fieldKey];
									}
									const formattedVal = spec.isCustom ? rawVal : this._formatOutputValue(rawVal, spec.defaultFormat || 'table');
									aggregatedMap[specKey] = formattedVal;
									contextVariables[specKey] = formattedVal;
									contextVariables[this._cleanKey(specKey)] = formattedVal;
									if (spec.varName && spec.varName.trim()) {
										contextVariables[spec.varName.trim()] = formattedVal;
									}
								}
								stepOutput = aggregatedMap;
								finalOutput = aggregatedMap;
							} else {
								for (const sr of stepResults) {
									if (sr.fieldType !== 'output' && sr.fieldLabel && sr.output !== undefined) {
										aggregatedMap[sr.fieldLabel] = sr.output;
									}
								}
								stepOutput = Object.keys(aggregatedMap).length > 0
									? aggregatedMap
									: (contextVariables['prompt'] || contextVariables['AI Prompt 1'] || contextVariables['browser'] || contextVariables['Browser 1'] || 'Processed successfully');
								finalOutput = stepOutput;
							}

							if (field.id && fieldLabel && field.id.toLowerCase().replace(/_/g, ' ') !== fieldLabel.toLowerCase().replace(/_/g, ' ')) {
								for (const existingKey of Object.keys(customMetadata)) {
									const ekNorm = existingKey.toLowerCase().replace(/_/g, ' ');
									if (existingKey.toLowerCase() === field.id.toLowerCase() || ekNorm === field.id.toLowerCase().replace(/_/g, ' ')) {
										delete customMetadata[existingKey];
									}
								}
							}
							delete customMetadata['outputSpecs'];
							delete customMetadata['output_specs'];
							const outputPayloadToPersist = (isWorkflowRecord(stepOutput) && !Array.isArray(stepOutput))
								? { ...stepOutput, lastUpdated: new Date().toISOString() }
								: stepOutput;
							customMetadata[fieldLabel] = typeof outputPayloadToPersist === 'object' ? JSON.stringify(outputPayloadToPersist) : String(outputPayloadToPersist);
							contextVariables[fieldLabel] = stepOutput;
							contextVariables['output'] = stepOutput;
							// CI-48: also OUTPUT, the name a workflow node uses (both work in tickets and nodes)
							contextVariables['OUTPUT'] = stepOutput;

							stepDetails = {
								outputSpecs: field.outputSpecs || [],
								aggregatedOutputs: aggregatedMap
							};
							break;
						}

						case 'create_tickets': {
							const tType = this._interpolateVariables(field.wfTicketType || '', contextVariables).trim();
							if (!tType) {
								throw new Error(`Create Tickets card "${fieldLabel}" has no Ticket Type. Choose one in the card's settings; no ticket was created.`);
							}
							const tTitle = this._interpolateVariables(field.wfTicketTitle || `Ticket ${fieldLabel}`, contextVariables).trim();
							const tPath = this._interpolateVariables(field.wfTicketPath || '.', contextVariables).trim();
							const resolvedParams: Record<string, unknown> = {};
							if (isWorkflowRecord(field.wfTicketParams)) {
								for (const [pk, pv] of Object.entries(field.wfTicketParams)) {
									if (pv === undefined || pv === '') { continue; }
									const singleVar = String(pv).trim().match(/^\{([^{}]+)\}$/);
									resolvedParams[pk] = (singleVar && contextVariables[singleVar[1].trim()] !== undefined)
										? contextVariables[singleVar[1].trim()]
										: this._interpolateVariables(String(pv), contextVariables);
								}
							}
							const inputsFromRun = await this._fillNewTicketInputsFromRun(wsUri, tType, resolvedParams, contextVariables);
							const createdRes = await this.createTicket({
								workspaceUri: wsUri,
								targetPath: tPath,
								ticketType: tType,
								title: tTitle,
								parameters: resolvedParams
							});
							stepOutput = createdRes;
							contextVariables[fieldLabel] = createdRes;
							contextVariables[this._cleanKey(fieldLabel)] = createdRes;
							customMetadata[fieldLabel] = JSON.stringify(createdRes);
							stepDetails = { ticketType: tType, title: tTitle, path: tPath, parameters: resolvedParams, ...(inputsFromRun.length ? { inputsFromRun } : {}), createdTicket: createdRes };
							if (!createdRes || !createdRes.success) {
								const errMsg = createdRes?.error || `Failed to create ticket '${tTitle}'`;
								stepDetails.error = errMsg;
								throw new Error(errMsg);
							}
							break;
						}

						case 'run_tickets': {
							const rawTarget = (field.wfTicketTarget || '').trim();
							const singleVar = rawTarget.match(/^\{([^{}]+)\}$/);
							let resolvedTarget: unknown = (singleVar && contextVariables[singleVar[1].trim()] !== undefined)
								? contextVariables[singleVar[1].trim()]
								: this._interpolateVariables(rawTarget, contextVariables).trim();
							if (isWorkflowRecord(resolvedTarget)) {
								resolvedTarget = resolvedTarget.ticketId || resolvedTarget.entityUri || resolvedTarget.ticketName || '';
							}
							const resolvedParams: Record<string, unknown> = {};
							if (isWorkflowRecord(field.wfTicketParams)) {
								for (const [pk, pv] of Object.entries(field.wfTicketParams)) {
									if (pv === undefined || pv === '') { continue; }
									const pVar = String(pv).trim().match(/^\{([^{}]+)\}$/);
									resolvedParams[pk] = (pVar && contextVariables[pVar[1].trim()] !== undefined)
										? contextVariables[pVar[1].trim()]
										: this._interpolateVariables(String(pv), contextVariables);
								}
							}
							const runRes = await this.runTicket({
								workspaceUri: wsUri,
								ticketIdOrPath: String(resolvedTarget || ''),
								inputParams: resolvedParams,
								callChain: ticketCallChain,
								humanDecisionContext: options.humanDecisionContext,
								runBy: runOrigin?.by,
								runByName: runOrigin?.name
							});
							stepOutput = runRes;
							contextVariables[fieldLabel] = runRes;
							contextVariables[this._cleanKey(fieldLabel)] = runRes;
							customMetadata[fieldLabel] = JSON.stringify({ ticketId: runRes.ticketId, status: runRes.status, output: runRes.output });
							stepDetails = { targetTicket: resolvedTarget, parameters: resolvedParams, result: runRes };
							if (!runRes || !runRes.success || runRes.status === 'failed') {
								const errMsg = runRes?.error || `Run tickets failed for target '${resolvedTarget}'`;
								stepDetails.error = errMsg;
								throw new Error(errMsg);
							}
							break;
						}

						case 'get_outputs': {
							const rawTarget = (field.wfTicketTarget || '').trim();
							const singleVar = rawTarget.match(/^\{([^{}]+)\}$/);
							const resolvedTarget: unknown = (singleVar && contextVariables[singleVar[1].trim()] !== undefined)
								? contextVariables[singleVar[1].trim()]
								: this._interpolateVariables(rawTarget, contextVariables).trim();
							const targetField = (field.wfTicketField || '').trim() || undefined;
							const outMap = await this.getOutputs(wsUri, resolvedTarget, targetField);
							stepOutput = outMap;
							contextVariables[fieldLabel] = outMap;
							contextVariables[this._cleanKey(fieldLabel)] = outMap;
							customMetadata[fieldLabel] = JSON.stringify(outMap);
							stepDetails = { targetTicket: resolvedTarget, field: targetField, outputs: outMap };
							break;
						}

						case 'get_ticket': {
							const targetId = field.wfTicketId ? this._interpolateVariables(field.wfTicketId, contextVariables).trim() : '';
							const targetVar = field.wfTicketVariable ? this._interpolateVariables(field.wfTicketVariable, contextVariables).trim() : '';
							const rawTarget = (field.wfTicketTarget ? this._interpolateVariables(field.wfTicketTarget, contextVariables).trim() : '') || targetId || targetVar;
							const singleVar = rawTarget.match(/^\{([^{}]+)\}$/);
							const resolvedTarget: unknown = (singleVar && contextVariables[singleVar[1].trim()] !== undefined)
								? contextVariables[singleVar[1].trim()]
								: (contextVariables[rawTarget] !== undefined ? contextVariables[rawTarget] : rawTarget);
							const fieldName = field.wfTicketField ? this._interpolateVariables(field.wfTicketField, contextVariables).trim() : undefined;
							const foundRes = await this.getTicket(wsUri, resolvedTarget, fieldName);
							stepOutput = foundRes;
							contextVariables[fieldLabel] = foundRes;
							contextVariables[this._cleanKey(fieldLabel)] = foundRes;
							if (field.outputVariableName) {
								contextVariables[field.outputVariableName] = foundRes;
							}
							customMetadata[fieldLabel] = JSON.stringify(foundRes);
							stepDetails = { target: resolvedTarget, field: fieldName, result: foundRes };
							break;
						}

						case 'get_tickets': {
							const query = this._buildGetTicketsQuery(field, contextVariables);
							const found = await this.getTickets(wsUri, query);
							stepOutput = found;
							contextVariables[fieldLabel] = found;
							contextVariables[this._cleanKey(fieldLabel)] = found;
							if (field.outputVariableName) {
								contextVariables[field.outputVariableName] = found;
							}
							customMetadata[fieldLabel] = JSON.stringify(found);
							stepDetails = { query, count: Array.isArray(found) ? found.length : 0, result: found };
							break;
						}

						case 'sub_workflow': {
							// Call Sub-Workflow (CI-38): same execution path as the workflow node step
							const invocation = await this._invokeSubWorkflowField(field, fieldLabel, contextVariables, ticketUri, ticketCallChain);
							stepDetails = { subWorkflowId: field.subWorkflowId, subWorkflowName: invocation.subWorkflowName, inputs: invocation.resolvedInputs, output: invocation.output, ...(invocation.openWork ? { openWork: invocation.openWork } : {}) };
							field.lastExecutionStatus = invocation.success ? 'success' : 'failed';
							field.lastExecutionDurationMs = invocation.durationMs;
							field.lastExecutedAt = new Date().toISOString();
							field.lastExecutionOutput = invocation.output;
							field.lastExecutionLog = invocation.success
								? `>>> Sub-Workflow '${invocation.subWorkflowName}' completed in ${invocation.durationMs}ms\nInputs: ${JSON.stringify(invocation.resolvedInputs ?? {})}\nOutputs: ${invocation.output === null ? 'None' : JSON.stringify(invocation.output, null, 2)}`
								: `>>> ${invocation.error}`;
							if (!invocation.success) {
								stepDetails.error = invocation.error;
								throw new Error(invocation.error || `Sub-Workflow '${fieldLabel}' failed`);
							}
							stepOutput = invocation.output ?? null;
							contextVariables[fieldLabel] = stepOutput;
							contextVariables[this._cleanKey(fieldLabel)] = stepOutput;
							customMetadata[fieldLabel] = JSON.stringify(stepOutput);
							break;
						}

						case 'display': {
							const rawDisp = (field.wfDisplayValue || '').trim();
							const resolvedVal = await this._evaluateDisplayExpression(wsUri, ticketUri, rawDisp, contextVariables, limitedStart(options.callChain?.aiLimit, `Work out the display card "${fieldLabel}" of ticket ${ticketResult.ticketId}`));
							stepOutput = resolvedVal;
							stepDetails = { displayExpr: rawDisp, value: resolvedVal };
							break;
						}

						case 'dynamic_list': {
							// Dynamic List / Reusable Class: publishes its items as a JSON array (CI-44)
							const rawList = inputOverrides[fieldLabel] !== undefined
								? inputOverrides[fieldLabel]
								: (customMetadata[fieldLabel] ?? customMetadata[field.id] ?? field.defaultContent ?? field.defaultValue);
							const items = this._resolveDynamicListItems(field, fieldLabel, rawList);
							stepOutput = items;
							this._publishDynamicListContext(contextVariables, field, fieldLabel, items);
							stepDetails = { fieldLabel, type: fieldType, itemCount: items.length, value: items };
							break;
						}

						default: {
							// 5. Standard field (text, textarea, number, select, multiselect, date, switch, classes, etc.)
							const rawVal = inputOverrides[fieldLabel] !== undefined
								? inputOverrides[fieldLabel]
								: (customMetadata[fieldLabel] !== undefined ? customMetadata[fieldLabel] : (field.defaultContent || ''));
							let resolvedVal: unknown = typeof rawVal === 'string'
								? this._interpolateVariables(rawVal, contextVariables)
								: rawVal;
							if (fieldType === 'number') {
								// Enforce the component's range / precision on the final (interpolated) value
								const numCheck = normalizeNumberFieldValue({ label: fieldLabel, min: field.min, max: field.max, precision: field.precision }, resolvedVal);
								if (!numCheck.ok) {
									throw new Error(numCheck.error);
								}
								resolvedVal = numCheck.value;
							}
							// CI-72: the output other components see (switch → boolean, multiselect → list, number → number,
							// ranges → {start, end}); the stored ticket value is unchanged
							resolvedVal = dataComponentOutput(fieldType, resolvedVal);
							stepOutput = resolvedVal;
							contextVariables[fieldLabel] = resolvedVal;
							contextVariables[this._cleanKey(fieldLabel)] = resolvedVal;

							stepDetails = {
								fieldLabel: fieldLabel,
								type: fieldType,
								initialValue: rawVal,
								runtimeValue: resolvedVal,
								value: resolvedVal,
								options: field.options,
								defaultValue: field.defaultValue
							};
							break;
						}
					}

					if (stepOutput !== undefined) {
						// A Sub-Workflow returns its outputs exactly (a dict with e.g. status / data keys is not an HTTP envelope)
						const sanitizedStepOut = fieldType === 'sub_workflow' ? stepOutput : this.validateAndSanitizeComponentOutput(fieldType, field, stepOutput);
						stepOutput = sanitizedStepOut;
						const outVarName = outputVariableNameOf(field, fieldLabel, runVarNames);
						if (outVarName && fieldType !== 'parameters' && fieldType !== 'output' && fieldType !== 'display') {
							contextVariables[outVarName] = sanitizedStepOut;
							contextVariables[this._cleanKey(outVarName)] = sanitizedStepOut;
							// Sub-fields / suffixed outputs published under the label also go under the variable (UI-27)
							publishOutputVariableAliases(contextVariables, fieldType, fieldLabel, outVarName);
						}
						if (field.id) {
							contextVariables[field.id] = sanitizedStepOut;
						}
						const prevLabels = getPreviousLabels(field);
						for (const pl of prevLabels) {
							if (pl && typeof pl === 'string') {
								contextVariables[pl] = sanitizedStepOut;
								contextVariables[this._cleanKey(pl)] = sanitizedStepOut;
							}
						}
					}

					const successStepRes: IPrimitiveExecutionStepResult = {
						fieldId: field.id,
						fieldLabel: fieldLabel,
						fieldType: fieldType,
						output: stepOutput,
						status: 'success',
						durationMs: Date.now() - stepStart,
						startedAt: new Date(stepStart).toISOString(),
						endedAt: new Date().toISOString(),
						details: typesGuessed ? { ...stepDetails, typeGuessed: true } : stepDetails
					};
					stepResults.push(successStepRes);
					try { options.onStepProgress?.(successStepRes, fieldIndex, totalFieldsCount); } catch { }
				} catch (stepErr) {
					if (isCancelled()) {
						throw stepErr;
					}
					const stepError: string = stepErr?.message || String(stepErr);
					// CI-71: "Ignore error" on: the card shows its failure, the run goes on and the failure does not count;
					// its output variable holds what it published on failure (git / shell: stderr), else the error text
					// Exceptions (crash, could not start, invalid config, timeout, Stop) are never ignored (PO rule)
					const failure = stoppedByUser ? stepFailureOutcome(undefined, stepError) : stepFailureOutcome(field, stepError, stepOutput, classifyStepFailure(fieldType, stepDetails));
					if (failure.continueRun) {
						this.logService.info(`[TicketWorkflowRuntime] Step '${fieldLabel}' failed (error ignored, the run goes on): ${stepError}`);
						const ignoredOutput = failure.output;
						contextVariables[fieldLabel] = ignoredOutput;
						contextVariables[this._cleanKey(fieldLabel)] = ignoredOutput;
						const ignoredVarName = outputVariableNameOf(field, fieldLabel, runVarNames);
						if (ignoredVarName && fieldType !== 'parameters' && fieldType !== 'output' && fieldType !== 'display') {
							contextVariables[ignoredVarName] = ignoredOutput;
							contextVariables[this._cleanKey(ignoredVarName)] = ignoredOutput;
							publishOutputVariableAliases(contextVariables, fieldType, fieldLabel, ignoredVarName);
						}
						if (field.id) {
							contextVariables[field.id] = ignoredOutput;
						}
						const ignoredStepRes: IPrimitiveExecutionStepResult = {
							fieldId: field.id,
							fieldLabel: fieldLabel,
							fieldType: fieldType,
							output: ignoredOutput,
							status: 'success',
							failureIgnored: true,
							error: stepError,
							durationMs: Date.now() - stepStart,
							startedAt: new Date(stepStart).toISOString(),
							endedAt: new Date().toISOString(),
							details: typesGuessed ? { ...stepDetails, typeGuessed: true } : stepDetails
						};
						stepResults.push(ignoredStepRes);
						try { options.onStepProgress?.(ignoredStepRes, fieldIndex, totalFieldsCount); } catch { }
						continue;
					}
					this.logService.error(`[TicketWorkflowRuntime] Step '${fieldLabel}' failed:`, stepErr);
					const failedStepRes: IPrimitiveExecutionStepResult = {
						fieldId: field.id,
						fieldLabel: fieldLabel,
						fieldType: fieldType,
						status: 'failed',
						error: stepError,
						...(failure.ignoreRefused ? { ignoreRefused: NOT_IGNORED_NOTE } : {}),
						durationMs: Date.now() - stepStart,
						startedAt: new Date(stepStart).toISOString(),
						endedAt: new Date().toISOString(),
						details: typesGuessed ? { ...stepDetails, typeGuessed: true } : stepDetails
					};
					stepResults.push(failedStepRes);
					try { options.onStepProgress?.(failedStepRes, fieldIndex, totalFieldsCount); } catch { }
					// Interrupt subsequent step execution on first failure
					break;
				}
			}

			if (isCancelled()) {
				throw new Error('Ticket execution cancelled by Stop request');
			}

			// CI-72: a run is unsuccessful only when a component failed (an error that is not ignored, or an exception) or a
			// Check did not pass (a failing Check is a failed step); field values are never judged
			const hasFailedSteps = stepResults.some(s => s.status === 'failed');
			const executionStatus: string = hasFailedSteps ? 'Failed' : 'Completed';

			// If no explicit output primitive was present, fallback to the last step's output
			if (finalOutput === undefined) {
				const lastSuccessful = [...stepResults].reverse().find(s => s.status === 'success' && s.output !== undefined);
				finalOutput = lastSuccessful ? lastSuccessful.output : (hasFailedSteps ? 'Ticket execution aborted due to step failure.' : 'Ticket completed without explicit output.');
			}

			// Save updated ticket metadata and append worklog entry
			// Field changes of this run are recorded in the ticket's work log as the Workflow (CI-50)
			const callerWorkflow = options.callChain?.frames.find(f => f.kind === 'workflow' || f.kind === 'sub_workflow');
			const runActor: ITicketChangeActor = { kind: 'Workflow', name: callerWorkflow?.label || 'Ticket Run' };
			if (!isAnyAgentWriteAllowed()) {
				// UI-40: signed out during the run: the results are written once the signed-in account is confirmed
				this.logService.info(`[TicketWorkflowRuntime] Not signed in: the results of '${ticketResult.ticketId}' are saved once the signed-in account is confirmed.`);
				await whenAnyAgentWriteAllowed();
			}
			// CI-243: the results go where the ticket is now (moved or renamed during the run); a ticket that is gone gets
			// none (writing them at the old place would create an empty copy of the old folder there)
			const ticketNow = await runLocation.resolve();
			if (ticketNow) {
				ticketUri = ticketNow;
			} else {
				this.logService.warn(`[TicketWorkflowRuntime] '${ticketResult.ticketId}' is no longer at ${ticketUri.toString()} and was not found in its workspace: the results of this run are not saved.`);
			}
			/** The ticket folder now (a move during the writes below is followed too). */
			const ticketFolderNow = () => ticketUri.path.endsWith('.md') ? ticketFolderOfFile(ticketUri) : ticketUri;
			// UI-20: run outcome for the Workspaces tree's failure markers (before ticket.md, whose change triggers the rescan)
			// a run stopped by a person at a gate is recorded as Stopped: not red, not a failure for dependents
			// CI-243: a run of one card updates that card's result in the record (the ticket's one last result)
			let lastRunRecord: ITicketLastRunRecord | undefined;
			if (!ticketNow) {
				// gone: nothing is written
			} else if (!onlyField) {
				lastRunRecord = ticketLastRunRecordFromSteps(stepResults, new Date(), stoppedByUser, runOrigin);
				await writeTicketLastRunRecord(this.fileService, ticketFolderNow(), lastRunRecord);
			} else {
				const cardStep = stoppedByUser ? undefined : (stepResults.find(s => s.fieldId === onlyField.id) ?? stepResults[stepResults.length - 1]);
				const previous = await readTicketLastRunRecord(this.fileService, ticketFolderNow());
				lastRunRecord = mergeCardRunIntoLastRun(previous, cardStep ? lastRunCardFromStep(cardStep, new Date().toISOString()) : undefined, runOrigin);
				if (lastRunRecord && lastRunRecord !== previous) {
					await writeTicketLastRunRecord(this.fileService, ticketFolderNow(), lastRunRecord);
				}
			}
			// CI-58: the status after the run: a Button Group target status, else the "on successful / failed run"
			// setting (Done / Blocked by default); a stopped run leaves it
			const explicitStatus = hasFailedSteps ? undefined : decidedStatus;
			const openWork = hasFailedSteps ? undefined : openWorkOfSteps(stepResults);
			const statusDecision = await decideTicketRunStatus({ fileService: this.fileService, workspacesExplorerService: this.workspacesExplorerService, customModulesService: this.customModulesService, logService: this.logService }, {
				ticketFolder: ticketFolderNow(),
				schema,
				outcome: stoppedByUser ? 'stopped' : hasFailedSteps ? 'failed' : 'success',
				statusAtStart: ticketResult.status,
				explicitStatus,
				openWork
			});
			// CI-140: running one card never changes the ticket's status
			const statusToWrite = onlyField ? undefined : (explicitStatus || (statusDecision.action === 'set' ? statusDecision.status : undefined));
			this.logService.info(`[TicketWorkflowRuntime] Status after run of '${ticketResult.ticketId}': ${statusToWrite ? `'${statusToWrite}'` : 'not changed'} (${explicitStatus ? 'set by a step of the run' : statusDecision.reason})`);
			const statusNote = !onlyField && statusDecision.action === 'keep' && statusDecision.openWork ? openWorkStatusNote(statusDecision.openWork) : undefined;
			// CI-106: the run's output is stored in an `Output` value only when the template has an Output component
			const templateHasOutput = !!schema?.fields?.some(f => f.type === 'output' && /^output$/i.test((f.label || f.id || '').trim()));
			if (ticketNow) {
				await this._persistExecutionState(() => ticketUri, ticketResult, customMetadata, finalOutput, statusNote ? `${executionStatus}. ${statusNote}` : executionStatus, runActor, statusToWrite, templateHasOutput, writeBack);
				// CI-248: the results of its AI Agent cards are saved now: their progress files go
				await Promise.all(agentSavers.map(s => s.remove()));
			}
			const totalDuration = Date.now() - startTime;
			this.logService.info(`[TicketWorkflowRuntime] Finished running ticket '${ticketResult.ticketId}' in ${totalDuration}ms (status: ${executionStatus})`);

			if (activityRunId && activity) {
				// UI-50 / UI-51: the real status chip returns; the run history keeps this run's outcome and details
				let statusAfter: string | undefined;
				try {
					statusAfter = readTicketStatus((await this.fileService.readFile(URI.joinPath(ticketFolderNow(), '.agents', 'ticket.md'))).value.toString());
				} catch {
					statusAfter = statusToWrite;
				}
				const failedStepRes = stepResults.find(s => s.status === 'failed');
				const checks = enabledCheckCount > 0 ? summarizeRunChecks(stepResults, enabledCheckCount) : undefined;
				activity.endRun(activityRunId, {
					outcome: stoppedByUser ? 'stopped' : hasFailedSteps ? 'failed' : 'succeeded',
					...(hasFailedSteps && !stoppedByUser ? { failedStep: failedStepRes?.fieldLabel, error: failedStepRes?.error } : {}),
					...(checks ? { checks } : {}),
					...(statusAfter ? { statusAfter } : {}),
					...lastRunTicketOutcome(lastRunRecord),
					steps: runStepDetailsFromResults(stepResults)
				});
				activityRunId = undefined;
			}

			const outField = schema?.fields?.find(f => f.type === 'output');
			if (hasFailedSteps) {
				const failedStep = stepResults.find(s => s.status === 'failed');
				const failureError = failedStep?.error || `Step '${failedStep?.fieldLabel || 'Unknown'}' failed`;
				return {
					success: false,
					ticketId: ticketResult.ticketId,
					ticketName: ticketResult.ticketName,
					title: ticketResult.title,
					ticketType: ticketResult.ticketType,
					entityUri: ticketResult.entityUri,
					status: 'failed',
					output: finalOutput,
					outputSpecs: outField?.outputSpecs || [],
					stepResults: stepResults,
					contextVariables: contextVariables,
					durationMs: totalDuration,
					error: failureError
				};
			}

			return {
				success: true,
				ticketId: ticketResult.ticketId,
				ticketName: ticketResult.ticketName,
				title: ticketResult.title,
				ticketType: ticketResult.ticketType,
				entityUri: ticketResult.entityUri,
				status: 'success',
				output: finalOutput,
				outputSpecs: outField?.outputSpecs || [],
				stepResults: stepResults,
				contextVariables: contextVariables,
				durationMs: totalDuration,
				...(openWork ? { openWork } : {}),
				...(statusNote ? { statusNote } : {})
			};
		} catch (err) {
			this.logService.error(`[TicketWorkflowRuntime] Execution failed:`, err);
			if (activityRunId && activity) {
				// a Stop (or an error outside a step) ends the live run too
				const cancelled = isCancelled();
				activity.endRun(activityRunId, {
					outcome: cancelled ? 'stopped' : 'failed',
					...(cancelled ? {} : { error: err?.message || String(err) }),
					steps: runStepDetailsFromResults(stepResults)
				});
				activityRunId = undefined;
			}
			return {
				success: false,
				ticketId: options.ticketIdOrPath,
				ticketName: '',
				ticketType: '',
				entityUri: '',
				status: 'failed',
				output: undefined,
				stepResults: stepResults,
				contextVariables: contextVariables,
				durationMs: Date.now() - startTime,
				error: err.message || String(err)
			};
		} finally {
			agentSavers.forEach(s => s.release());
			ticketLocation?.dispose();
		}
	}

	/**
	 * CI-80: whether a ticket is a workflow, decided the way CI-58 / CI-75 do: the `Ticket Type` (or `Type`) of its
	 * ticket.md, else the type the ticket was read with.
	 */
	private async _isWorkflowTicket(ticketFolder: URI, fallbackType: string | undefined): Promise<boolean> {
		try {
			const text = (await this.fileService.readFile(URI.joinPath(ticketFolder, '.agents', 'ticket.md'))).value.toString();
			const type = readTopLevelMetadata(text, 'Ticket Type') || readTopLevelMetadata(text, 'Type');
			if (type) {
				return isWorkflowTicketType(type);
			}
		} catch {
			// no ticket.md: the type it was read with
		}
		return isWorkflowTicketType(fallbackType);
	}

	/**
	 * "Stop this run" at a Button Group gate (CI-25): stops the whole workflow run when the gate waits inside one; a
	 * ticket run on its own ends because the cancelled wait fails the step (later steps do not run).
	 */
	private _stopRunAtGate(context: IHumanDecisionContext | undefined): (() => void) | undefined {
		if (!context?.workflowRunId) {
			return undefined;
		}
		const runId = context.workflowRunId;
		return () => {
			this._getWorkflowExecutionService()?.stopWorkflow(runId).catch(err => this.logService.warn('[TicketWorkflowRuntime] Could not stop the workflow run:', err));
		};
	}

	/** Pending human decisions of Button Group gates (CI-25), resolved lazily. */
	private _getHumanDecisionService(): IHumanDecisionService | undefined {
		try {
			return this.instantiationService.invokeFunction(accessor => accessor.get(IHumanDecisionService));
		} catch {
			return undefined;
		}
	}

	/** UI-50 / UI-51: live runs and the run history, resolved lazily (missing in a bare test setup). */
	private _getRunActivityService(): ITicketRunActivityService | undefined {
		try {
			return this.instantiationService.invokeFunction(accessor => accessor.get(ITicketRunActivityService));
		} catch {
			return undefined;
		}
	}

	/** The workflow execution service, resolved lazily (it depends on this runtime). */
	private _getWorkflowExecutionService(): IWorkflowExecutionService | undefined {
		try {
			return this.instantiationService.invokeFunction(accessor => accessor.get(IWorkflowExecutionService));
		} catch {
			return undefined;
		}
	}

	/** Runs the Sub-Workflow of a Call Sub-Workflow card with its bound inputs (CI-38). Never rejects. */
	private async _invokeSubWorkflowField(field: IRuntimeCustomField, fieldLabel: string, contextVariables: Record<string, unknown>, ticketUri: URI, callChain: ISubWorkflowCallChain): Promise<ISubWorkflowInvocationResult> {
		const executionService = this._getWorkflowExecutionService();
		if (!executionService) {
			return { success: false, durationMs: 0, error: `Sub-Workflow '${fieldLabel}' cannot run: the workflow engine is not available.` };
		}
		const bindings: Record<string, string> = {};
		if (isWorkflowRecord(field.subWorkflowInputs) && !Array.isArray(field.subWorkflowInputs)) {
			for (const [name, value] of Object.entries(field.subWorkflowInputs)) {
				bindings[name] = typeof value === 'string' ? value : JSON.stringify(value);
			}
		}
		return executionService.invokeSubWorkflow({
			reference: (field.subWorkflowId || '').trim(),
			inputBindings: bindings,
			variables: contextVariables,
			contextUri: ticketUri.toString(),
			callerLabel: fieldLabel,
			callChain
		});
	}

	private _parseInputStringLiteral(val: unknown): unknown {
		if (typeof val !== 'string') {
			return val;
		}
		const trimmed = val.trim();
		if (!trimmed) {
			return val;
		}
		// 1. Explicit quoted string literal (Python-style "..." or '...') -> always keep as string (e.g. '2' or "2" -> "2")
		if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
			try {
				const parsed = JSON.parse(trimmed);
				if (typeof parsed === 'string') {
					return parsed;
				}
			} catch {
				// Keep original if not a valid single quoted string literal
			}
		}
		if (trimmed.length >= 2 && trimmed.startsWith('\'') && trimmed.endsWith('\'')) {
			const inner = trimmed.slice(1, -1);
			if (!/(^|[^\\])'/.test(inner)) {
				return inner.replace(/\\'/g, '\'').replace(/\\\\/g, '\\');
			}
		}
		// 2. Unquoted numeric literal (int / float) -> number (e.g. 2 -> 2, 3.14 -> 3.14)
		if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(trimmed)) {
			const num = Number(trimmed);
			if (Number.isFinite(num)) {
				return num;
			}
		}
		// 3. Unquoted boolean / None literals
		if (trimmed === 'true' || trimmed === 'True') {
			return true;
		}
		if (trimmed === 'false' || trimmed === 'False') {
			return false;
		}
		if (trimmed === 'null' || trimmed === 'None') {
			return null;
		}
		// 4. Unquoted JSON list / dict literals
		if ((trimmed.startsWith('[') && trimmed.endsWith(']')) || (trimmed.startsWith('{') && trimmed.endsWith('}'))) {
			try {
				return JSON.parse(trimmed);
			} catch {
				return val;
			}
		}
		return val;
	}

	async executeNodeComponent(
		workspaceUri: string | URI,
		workingDirUri: string | URI,
		field: IRuntimeCustomField,
		contextVariables: Record<string, unknown>,
		humanDecisionContext?: IHumanDecisionContext,
		callChain?: ISubWorkflowCallChain,
		runFolderUri?: URI,
		aiOptions?: { readonly aiApprovedShell?: boolean; readonly token?: CancellationToken }
	): Promise<IPrimitiveExecutionStepResult> {
		const stepStart = Date.now();
		const executedAt = new Date().toLocaleTimeString();
		const wsUri = typeof workspaceUri === 'string' ? URI.parse(workspaceUri) : workspaceUri;
		const workUri = typeof workingDirUri === 'string' ? URI.parse(workingDirUri) : workingDirUri;
		const fieldLabel = (field.label || field.id || field.type || 'Component').trim();
		const fieldType = field.type;
		let stepOutput: unknown = undefined;
		let stepDetails: Record<string, unknown> | undefined = undefined;
		const nodeOf = humanDecisionContext?.workflowNodeLabel;
		const ai = (action: string) => limitedStart(callChain?.aiLimit, nodeOf ? `${action} of the workflow node "${nodeOf}"` : action, runFolderUri ? [runFolderUri.fsPath] : []);

		const describeRuntimeValue = (val: unknown): { typeTag: string; preview: string } => {
			if (val === null || val === undefined) {
				return { typeTag: 'None', preview: 'None' };
			}
			if (Array.isArray(val)) {
				const jsonStr = JSON.stringify(val, null, 2);
				return {
					typeTag: `list (${val.length} item${val.length === 1 ? '' : 's'})`,
					preview: jsonStr
				};
			}
			if (typeof val === 'object') {
				const keys = Object.keys(val);
				const jsonStr = JSON.stringify(val, null, 2);
				return {
					typeTag: `dict (${keys.length} key${keys.length === 1 ? '' : 's'})`,
					preview: jsonStr
				};
			}
			const strVal = String(val);
			return {
				typeTag: `${typeof val}${typeof val === 'string' ? ` (${strVal.length} chars)` : ''}`,
				preview: strVal
			};
		};

		if (field.disabled) {
			const durationMs = Date.now() - stepStart;
			const skipMsg = `>>> Component [${fieldType}] "${fieldLabel}" is DISABLED (skipped execution).`;
			field.lastExecutionStatus = 'skipped';
			field.lastExecutionLog = skipMsg;
			this.logService.info(`[TicketWorkflowRuntime] Node Component '${fieldLabel}' is disabled, skipping execution.`);
			return {
				fieldId: field.id,
				fieldLabel,
				fieldType,
				output: undefined,
				status: 'skipped',
				skipReason: SKIP_REASON_DISABLED,
				durationMs,
				details: { skipped: true, disabled: true, message: skipMsg }
			};
		}

		field.lastStartedAt = new Date(stepStart).toISOString();
		try {
			const startEpoch = this._cancelEpoch;
			const ensureNotCancelled = () => {
				if (this._cancelEpoch !== startEpoch) {
					throw new Error('Component execution cancelled by Stop request');
				}
			};
			ensureNotCancelled();
			switch (fieldType) {
				case 'parameters': {
					const resolvedParams: Record<string, unknown> = {};
					const traceLines: string[] = [
						`>>> Executing Component [INPUTS]: "${fieldLabel}"`,
						`Timestamp: ${executedAt}`
					];
					if (Array.isArray(field.parameters)) {
						const callerKeys: string[] = Array.isArray(contextVariables['__callerInputKeys__']) ? contextVariables['__callerInputKeys__'] : [];
						for (const p of field.parameters) {
							const pKey = (p.name || p.id || '').trim();
							if (!pKey) { continue; }
							const rawDef = p.defaultValue ?? '';
							const singleVar = typeof rawDef === 'string' ? rawDef.trim().match(/^\{([^{}]+)\}$/) : null;
							const isNonEmpty = (v: unknown) => v !== undefined && v !== null && (typeof v !== 'string' || v.trim() !== '');
							const isCallerOverride = callerKeys.includes(pKey) && isNonEmpty(contextVariables[pKey]);
							let val: unknown;
							let sourceNote = '';
							if (isCallerOverride) {
								// Explicitly passed by Sub-Workflow caller: takes priority over default value
								val = contextVariables[pKey];
								sourceNote = '(from caller)';
							} else if (singleVar && contextVariables[singleVar[1].trim()] !== undefined) {
								val = contextVariables[singleVar[1].trim()];
								sourceNote = `(from ${rawDef})`;
							} else if (typeof rawDef === 'string' && rawDef.includes('{')) {
								val = this._parseInputStringLiteral(this._interpolateVariables(rawDef, contextVariables));
								sourceNote = `(from ${rawDef})`;
							} else if (isNonEmpty(rawDef)) {
								val = this._parseInputStringLiteral(rawDef);
								sourceNote = '(default)';
							} else if (isNonEmpty(contextVariables[pKey])) {
								val = contextVariables[pKey];
								sourceNote = '(from context)';
							} else if (contextVariables[pKey] !== undefined) {
								val = contextVariables[pKey];
								sourceNote = '(from context)';
							} else {
								val = undefined;
								sourceNote = '(required — no default)';
							}
							if (val !== undefined) {
								resolvedParams[pKey] = val;
								contextVariables[pKey] = val;
								const desc = describeRuntimeValue(val);
								traceLines.push(`\n• ${pKey} = ${desc.preview}  ${sourceNote}  [Type: ${desc.typeTag}]`);
							} else {
								traceLines.push(`\n• ${pKey}  ${sourceNote}`);
							}
						}
					}
					stepOutput = resolvedParams;
					contextVariables['Parameters'] = { ...(contextVariables['Parameters'] || {}), ...resolvedParams };
					contextVariables['Inputs'] = { ...(contextVariables['Inputs'] || {}), ...resolvedParams };
					contextVariables[fieldLabel] = resolvedParams;
					contextVariables[this._cleanKey(fieldLabel)] = resolvedParams;
					stepDetails = { parameters: resolvedParams };
					field.lastExecutionLog = traceLines.join('\n');
					field.lastExecutionOutput = resolvedParams;
					break;
				}
				case 'prompt': {
					const preInjected = (field.defaultContent || '').trim();
					const userPromptList = Array.isArray(field.defaultUserPrompts) && field.defaultUserPrompts.length > 0
						? field.defaultUserPrompts.map((s: string) => (s || '').trim()).filter(Boolean)
						: ((field.defaultUserPrompt || '').trim() ? [(field.defaultUserPrompt || '').trim()] : []);
					const userPrompt = userPromptList.join('\n\n');
					const rawPrompt = (preInjected && userPrompt)
						? `${preInjected}\n\n--- [USER PROMPT / INSTRUCTIONS] ---\n${userPrompt}`
						: (preInjected || userPrompt);
					const interpolatedPrompt = this._interpolateVariables(rawPrompt, contextVariables);
					const promptModel = field.targetModel || resolveDefaultModelId(field.targetProvider, 'gemini-2.5-flash');
					const promptProvider = field.targetProvider || (field.targetModel ? undefined : getGlobalDefaultModel()?.providerId);
					let rawAiResp = '';
					let nodeMemory: ICardMemoryText | undefined;
					// CI-196: rows copied exactly when the prompt only asks for them (judged by meaning, visible note)
					const nodeTableCopy = await this._aiPromptTableCopy(rawPrompt, contextVariables, undefined, { credentialId: field.targetCredentialId, providerId: promptProvider, modelId: promptModel });
					if (nodeTableCopy) {
						this.logService.info(`[TicketWorkflowRuntime] AI Prompt '${fieldLabel}': ${nodeTableCopy.note}`);
						rawAiResp = nodeTableCopy.json;
					} else {
						this._assertPromptVariablesResolved(fieldLabel, rawPrompt, interpolatedPrompt);
						// CI-163 / CI-197: "Use memory" on: the full text of the saved memories (the node's workspace)
						nodeMemory = isCardMemoryOn(field.useWorkspaceMemory) ? await this._promptCardMemory(wsUri) : undefined;
						rawAiResp = await this._executePrompt(promptModel, withCardMemory(interpolatedPrompt, nodeMemory?.block), promptProvider, field.targetCredentialId, undefined, parseThinkingStrength(field.promptThinking));
						if (!rawAiResp || /"error"\s*:\s*"[^"]*(?:rows|records|preview|omitted|batches)/i.test(rawAiResp) || (rawAiResp.startsWith('[AI ') && !rawAiResp.startsWith(AI_NO_ANSWER))) {
							const fallbackTableJson = this._tryExtractJsonRecordsFromTablePrompt(rawPrompt, contextVariables, undefined, true);
							if (fallbackTableJson !== undefined) {
								rawAiResp = fallbackTableJson;
							}
						}
					}
					// CI-221: the card's follow-up prompts, then the answer check (with fix requests)
					const nodeHadChat = field.lastPromptTurns !== undefined || field.lastPromptCheck !== undefined;
					const nodeFirstFailed = typeof rawAiResp !== 'string' || !rawAiResp || rawAiResp.startsWith('[AI Execution Error') || rawAiResp.startsWith('[AI Service Error') || rawAiResp.startsWith('[AI Execution Notice');
					const nodeConversation = nodeFirstFailed ? undefined : await this._promptConversationAfterFirstAnswer(field, fieldLabel, {
						user: this._interpolateVariables(userPrompt, contextVariables).trim() || interpolatedPrompt,
						sent: withCardMemory(interpolatedPrompt, nodeMemory?.block),
						answer: rawAiResp,
						at: new Date().toISOString()
					}, contextVariables, { modelId: promptModel, providerId: promptProvider, credentialId: field.targetCredentialId, thinking: parseThinkingStrength(field.promptThinking) }, { workspaceUri: wsUri, ticketUri: workUri, ...(aiOptions?.token ? { token: aiOptions.token } : {}), ai: ai(`Check the answer of the AI Prompt "${fieldLabel}"`) });
					if (nodeConversation) {
						rawAiResp = nodeConversation.turns[nodeConversation.turns.length - 1].answer;
					}
					// the last run's conversation and check (empty / null replace an earlier run's, which the canvas keeps)
					if (nodeConversation || nodeHadChat) {
						field.lastPromptTurns = nodeConversation && nodeConversation.turns.length > 1 ? nodeConversation.turns : [];
						field.lastPromptCheck = nodeConversation?.check ?? null;
					}
					let parsedOutput: unknown = rawAiResp;
					if (typeof rawAiResp === 'string') {
						let candidateJson = rawAiResp.trim();
						if (candidateJson.startsWith('```')) {
							candidateJson = candidateJson.replace(/^```(?:json)?\s*\r?\n?/i, '').replace(/\r?\n?```\s*$/, '').trim();
						}
						if ((candidateJson.startsWith('{') && candidateJson.endsWith('}')) || (candidateJson.startsWith('[') && candidateJson.endsWith(']'))) {
							try {
								parsedOutput = JSON.parse(candidateJson);
							} catch {
								parsedOutput = rawAiResp;
							}
						}
					}
					stepOutput = parsedOutput;
					contextVariables[fieldLabel] = stepOutput;
					contextVariables[this._cleanKey(fieldLabel)] = stepOutput;
					const formattedResp = typeof rawAiResp === 'string' ? rawAiResp : JSON.stringify(stepOutput, null, 2);
					// CI-153: keep the full reply (the boxes shorten it for display; Copy copies all of it)
					field.debugPromptOutput = formattedResp;
					delete field.lastSentPrompt;
					// CI-196: a table copy says so in the node's log (no model call)
					// CI-197: so does memory that was not sent in full
					const nodeNote = nodeTableCopy?.note ?? nodeMemory?.note;
					// CI-221: the check line and the conversation (more than one turn) in the node's log
					const nodeChatLines = [
						...(nodeConversation?.check ? [promptCheckLine(nodeConversation.check)] : []),
						...(nodeConversation?.error ? [`Could not send a message: ${nodeConversation.error}`] : []),
						...(nodeConversation && nodeConversation.turns.length > 1 ? [`Conversation (${nodeConversation.turns.length} turns):\n${promptConversationText(nodeConversation.turns)}`] : [])
					];
					const nodeLogBody = nodeChatLines.length ? `${nodeChatLines.join('\n\n')}\n\nFinal answer:\n${formattedResp}${nodeConversation?.check?.raw ? `\n\n${nodeConversation.check.raw}` : ''}` : formattedResp;
					field.lastExecutionLog = nodeNote ? `Note: ${nodeNote}\n\n${nodeLogBody}` : nodeLogBody;
					field.lastExecutionOutput = stepOutput;
					stepDetails = { model: promptModel, provider: promptProvider, prompt: interpolatedPrompt, response: stepOutput, ...(nodeTableCopy ? { note: nodeTableCopy.note, modelCalled: false } : nodeMemory?.note ? { note: nodeMemory.note } : {}), ...(nodeConversation && nodeConversation.turns.length > 1 ? { turns: nodeConversation.turns.length } : {}), ...(nodeConversation?.check ? { check: promptCheckLine(nodeConversation.check) } : {}) };
					if (typeof rawAiResp === 'string' && (rawAiResp.startsWith('[AI Execution Error') || rawAiResp.startsWith('[AI Service Error'))) {
						stepDetails.error = rawAiResp;
						throw new Error(rawAiResp);
					}
					if (nodeConversation?.error) {
						stepDetails.error = nodeConversation.error;
						throw new Error(nodeConversation.error);
					}
					if (nodeConversation?.check && !nodeConversation.check.passed) {
						const nodeCheckLine = promptCheckLine(nodeConversation.check);
						stepDetails.error = nodeCheckLine;
						// the fix attempts were the retries: the node does not run the card again (like an AI Agent that did not reach its goal)
						stepDetails.goalNotReached = true;
						throw new Error(nodeCheckLine);
					}
					break;
				}
				case 'ai_agent': {
					// CI-140: the same AI Agent run as in a ticket run (no ticket: changes need the "Whole workspace" scope)
					// CI-168: nothing of an earlier run stays when this one fails before it starts
					delete field.lastAiAgentRun;
					delete field.lastExecutionLog;
					let nodeWorkspace: URI | undefined;
					try {
						nodeWorkspace = await this.workspacesExplorerService.findWorkspaceRootUri(wsUri);
					} catch {
						nodeWorkspace = undefined;
					}
					const nodeKey = `workflow:${humanDecisionContext?.workflowRunId ?? 'run'}#${humanDecisionContext?.workflowNodeId ?? ''}#${field.id || fieldLabel}`;
					const agentRun = await this._runAiAgentField(field, fieldLabel, undefined, contextVariables, {
						workspaceUri: nodeWorkspace,
						callChain,
						cardKey: nodeKey,
						// CI-203: "Always allow" on this card is saved into the workflow definition (the card's own settings)
						...(humanDecisionContext?.workflowNodeId ? { node: { workflowUri: wsUri, nodeId: humanDecisionContext.workflowNodeId, field } } : {})
					}, () => this._cancelEpoch !== startEpoch);
					const traceLines = agentRun.record.trace.map(t => `Step ${t.step} · ${t.kind === 'tool' ? `Used tool: ${t.tool}` : t.kind === 'blocked' ? `${notRunHead(notRunOf(t))}: ${t.tool}` : t.kind === 'notice' ? `Note: ${t.text}` : t.kind === 'thinking' ? `Thinking: ${(t.text || '').slice(0, 160)}` : (t.text || '').slice(0, 160)}`);
					const changeLines = (agentRun.record.changes ?? []).map(ch => `Changed · ${ch.kind} ${ch.id}${ch.title ? ` "${ch.title}"` : ''}${ch.what ? `: ${ch.what}` : ''}`);
					field.lastExecutionLog = [`>>> AI Agent "${fieldLabel}": ${summarizeAiAgentRun(agentRun.record)}`, ...traceLines, ...changeLines, ...agentRun.record.notices.map(n => `Note: ${n}`), '', typeof agentRun.output === 'string' ? agentRun.output : JSON.stringify(agentRun.output, null, 2)].join('\n');
					// CI-168: the run record, shown in the node's component settings (Output area)
					// UI-173: the full record goes to a file next to the workflow, so Copy in the node settings copies all of it
					field.lastAiAgentRun = compactAiAgentRecordForNode(agentRun.record, await this._writeNodeFullAiAgentRun(wsUri, humanDecisionContext?.workflowNodeId, field.id || fieldLabel, agentRun.record));
					stepDetails = aiAgentStepDetails(agentRun.record);
					if (agentRun.error) {
						stepDetails.error = agentRun.error;
						throw new Error(agentRun.error);
					}
					stepOutput = agentRun.output;
					field.lastExecutionOutput = stepOutput;
					contextVariables[fieldLabel] = stepOutput;
					contextVariables[this._cleanKey(fieldLabel)] = stepOutput;
					break;
				}
				case 'python': {
					const rawCode = field.pythonCode || field.defaultValue || field.defaultContent || '';
					const interpolatedCode = this._interpolateVariables(rawCode, contextVariables);
					const pyRes = await this.executePythonScript(wsUri, workUri, field.pythonPath || '', interpolatedCode, contextVariables, field.externalScripts, { by: 'Workflow' }, { timeLimitSec: field.pythonTimeoutSec, ...(runFolderUri ? { runFolderUri } : {}), ...(aiOptions?.token ? { token: aiOptions.token } : {}), ai: ai(`Run the Python script "${fieldLabel}"`), startedBy: callChain });
					// CI-153: keep the full output (shortened only for display)
					const fullPyOutput = pyRes.output || '(Script pipeline completed with no stdout/stderr output)';
					field.pythonOutput = fullPyOutput;
					field.lastExecutionLog = fullPyOutput;
					stepDetails = {
						exitCode: pyRes.exitCode,
						output: pyRes.output,
						result: pyRes.result,
						runDir: pyRes.runDir,
						durationMs: pyRes.durationMs
					};
					// CI-48: the same suffixed outputs as a ticket run (set before the exit check, like there)
					const pyCleanLabel = this._cleanKey(fieldLabel);
					contextVariables[`${pyCleanLabel}_result`] = pyRes.result;
					contextVariables[`${pyCleanLabel}_output`] = pyRes.result !== undefined ? pyRes.result : null;
					contextVariables[`${pyCleanLabel}_logs`] = pyRes.output;
					contextVariables[`${pyCleanLabel}_code`] = rawCode;
					if (pyRes.exitCode !== 0 || !pyRes.success) {
						const errDetail = pyRes.error || (pyRes.output ? pyRes.output.trim() : `Python script exited with code ${pyRes.exitCode}`);
						stepDetails.error = errDetail;
						throw new Error(errDetail);
					}
					// CI-72: OUTPUT, or None (null) when the script does not set it
					stepOutput = pyRes.result !== undefined ? pyRes.result : null;
					contextVariables[fieldLabel] = stepOutput;
					contextVariables[this._cleanKey(fieldLabel)] = stepOutput;
					field.pythonResult = pyRes.result;
					field.lastExecutionOutput = stepOutput;
					break;
				}
				case 'table': {
					const dbPath = safeDatabaseTarget(this._interpolateVariables(field.tableDbPath || '', contextVariables).trim());
					// CI-316: see the ticket run (severalTables)
					const severalTables = isServerDatabase(dbPath) || (field.tableDbTables?.length ?? 0) > 1;
					const tblName = this._interpolateVariables((severalTables && field.tableDbTables?.[0]?.name) || field.tableDbTableName || (isServerDatabase(dbPath) ? '' : this._cleanKey(fieldLabel) || 'node_table'), contextVariables).trim();
					const sqlQuery = this._interpolateVariables(field.tableSqlQuery || '', contextVariables).trim();
					// CI-123: SQL that changes the database waits for the user when "Write changes to the database
					// automatically" is off (the workflow waits at this node like an Action Buttons gate)
					const nodeDbWritePlan = sqlQuery && dbPath && field.tableDbEngine !== 'none' ? planSqlStatementDbWrite(sqlQuery, tblName, dbPath) : undefined;
					if (isServerDatabase(dbPath) && !sqlQuery && !tblName) {
						throw new Error(`'${fieldLabel}' has no table and no SQL statement. Add a table or view to the card, or write an SQL statement.`);
					}
					let nodeDbWriteChoice: ITableDbWriteChoice | undefined;
					if (nodeDbWritePlan && !effectiveTableAutoWriteDb(field.tableAutoWriteDb)) {
						const decisions = this._getHumanDecisionService();
						if (!decisions) {
							throw new Error(`'${fieldLabel}' needs your confirmation to write to the database, but the decision service is not available.`);
						}
						const nodeDbDecision = await decisions.request({
							fieldId: field.id,
							fieldLabel,
							buttons: TABLE_DB_WRITE_BUTTONS,
							workflowRunId: humanDecisionContext?.workflowRunId,
							workflowNodeId: humanDecisionContext?.workflowNodeId,
							workflowNodeLabel: humanDecisionContext?.workflowNodeLabel,
							...gateOwnersOf(callChain),
							waitingPrompt: tableDbWriteWaitingPrompt(nodeDbWritePlan.summary),
							detailLines: nodeDbWritePlan.statements
						}, () => this._cancelEpoch !== startEpoch, this._stopRunAtGate(humanDecisionContext));
						if (!nodeDbDecision) {
							throw new Error(`Stopped: the run was stopped while '${fieldLabel}' was waiting for the database confirmation.`);
						}
						nodeDbWriteChoice = {
							choice: nodeDbDecision.buttonId === TABLE_DB_WRITE_BUTTON.id ? 'written' : 'skipped_by_user',
							by: nodeDbDecision.by,
							at: nodeDbDecision.at,
							summary: nodeDbWritePlan.summary,
							statements: nodeDbWritePlan.statements
						};
					}
					const sqlRes: ISqliteTableOperationResult = nodeDbWriteChoice?.choice === 'skipped_by_user'
						? { success: true, dbPath, tableName: tblName, action: 'query', rows: [], message: `Not written to the database: Don't Write chosen by ${nodeDbWriteChoice.by} at ${nodeDbWriteChoice.at} (${nodeDbWriteChoice.summary}).` }
						: await this.executeSqliteTableOperation({
							ai: ai(`Change the database of the table "${fieldLabel}"`),
							workspaceUri: wsUri,
							ticketUri: workUri,
							dbPath,
							tableName: tblName,
							action: sqlQuery ? 'query' : 'load',
							columns: field.tableColumns || [],
							rows: field.tableRows || [],
							sqlQuery: sqlQuery || undefined,
							sqlLog: { ticketUri: workUri, actor: 'Workflow', component: fieldLabel, action: 'Workflow node run (SQL statement)' }
						});
					stepOutput = sqlRes.isSelectQuery && Array.isArray(sqlRes.queryRows) ? sqlRes.queryRows : (sqlRes.rows || []);
					if (sqlRes.isSelectQuery && Array.isArray(sqlRes.queryRows)) {
						field.lastQueryRows = sqlRes.queryRows;
					}
					if (!dbPath || (field.tableDbEngine || 'sqlite') === 'none') {
						if (sqlRes.isSelectQuery && Array.isArray(sqlRes.queryRows)) {
							field.tableRows = sqlRes.queryRows;
						} else if (Array.isArray(sqlRes.rows)) {
							field.tableRows = sqlRes.rows;
						}
					} else {
						// Do not persist database snapshots into workflow_flowchart.json
						field.tableRows = [];
					}
					const elapsedSec = ((Date.now() - stepStart) / 1000).toFixed(2);
					const sqlSummaryLines: string[] = [
						`Status: ${sqlRes.success ? 'SUCCESS' : 'FAILED'} (${elapsedSec}s)`,
						`Database: ${dbPath || ':memory:'}`,
						`Target Table: ${tblName}`,
						`Result: ${sqlRes.message || (sqlRes.success ? 'SQL statement executed successfully.' : (sqlRes.error || 'Execution failed'))}`,
						'',
						'--- [Resolved SQL Statement] ---',
						sqlQuery || `SELECT * FROM "${tblName}"`
					];
					if (Array.isArray(stepOutput)) {
						const previewSlice = stepOutput.slice(0, 10);
						const omittedCount = stepOutput.length - previewSlice.length;
						sqlSummaryLines.push('', `--- [Result Rows (Showing ${previewSlice.length} of ${stepOutput.length} row(s))] ---`);
						sqlSummaryLines.push(JSON.stringify(previewSlice, null, 2));
						if (omittedCount > 0) {
							sqlSummaryLines.push(`... (${omittedCount} more row(s) omitted in text preview; all ${stepOutput.length} rows are preserved in runtime data)`);
						}
					}
					field.debugSqlOutput = sqlSummaryLines.join('\n');
					field.lastExecutionLog = field.debugSqlOutput;
					field.lastExecutionOutput = stepOutput;
					const nodeTablePayload = {
						columns: severalTables && sqlRes.success ? storedTableColumns((sqlRes.isSelectQuery ? sqlRes.queryColumns : sqlRes.columns) ?? []) : field.tableColumns || [],
						rows: Array.isArray(stepOutput) ? stepOutput : (field.tableRows || []),
						dbEngine: field.tableDbEngine || 'sqlite',
						dbPath,
						tableName: tblName,
						...(field.tableDbTables ? { dbTables: field.tableDbTables } : {}),
						...(severalTables && sqlQuery && (sqlRes.isSelectQuery || !sqlRes.success) ? { rowsFrom: 'sql' } : {}),
						sqlQuery,
						sqlOutput: field.debugSqlOutput,
						output: (Array.isArray(stepOutput) && stepOutput.length > 0) ? JSON.stringify(stepOutput) : (field.debugSqlOutput || JSON.stringify(stepOutput))
					};
					contextVariables[fieldLabel] = nodeTablePayload;
					contextVariables[this._cleanKey(fieldLabel)] = nodeTablePayload;
					contextVariables[`${fieldLabel}.output`] = field.debugSqlOutput || stepOutput;
					contextVariables[`${fieldLabel}.sqlOutput`] = field.debugSqlOutput;
					contextVariables[`${fieldLabel}.rows`] = stepOutput;
					contextVariables[`${fieldLabel}.json`] = JSON.stringify(stepOutput);
					contextVariables[`${this._cleanKey(fieldLabel)}_output`] = field.debugSqlOutput;
					contextVariables[`${this._cleanKey(fieldLabel)}_rows`] = stepOutput;
					contextVariables[`${this._cleanKey(fieldLabel)}_payload`] = nodeTablePayload;
					// CI-48: the rest of what a ticket run publishes (the names above keep their node values)
					const nodeTableColumns = nodeTablePayload.columns;
					const nodeTableMarkdown = this._formatTablePayloadAsMarkdown(nodeTableColumns, nodeTablePayload.rows);
					const nodeCleanLabel = this._cleanKey(fieldLabel);
					for (const base of new Set([fieldLabel, nodeCleanLabel])) {
						contextVariables[`${base}.table`] = nodeTableMarkdown;
						contextVariables[`${base}.columns`] = nodeTableColumns;
						contextVariables[`${base}.dbPath`] = dbPath;
						contextVariables[`${base}.tableName`] = tblName;
					}
					if (nodeCleanLabel !== fieldLabel) {
						contextVariables[`${nodeCleanLabel}.output`] = contextVariables[`${fieldLabel}.output`];
						contextVariables[`${nodeCleanLabel}.sqlOutput`] = contextVariables[`${fieldLabel}.sqlOutput`];
						contextVariables[`${nodeCleanLabel}.rows`] = contextVariables[`${fieldLabel}.rows`];
						contextVariables[`${nodeCleanLabel}.json`] = contextVariables[`${fieldLabel}.json`];
					}
					contextVariables[`${nodeCleanLabel}_columns`] = nodeTableColumns;
					contextVariables[`${nodeCleanLabel}_db_path`] = dbPath;
					contextVariables[`${nodeCleanLabel}_table_name`] = tblName;
					stepDetails = { dbPath, tableName: tblName, sqlQuery, rowCount: Array.isArray(stepOutput) ? stepOutput.length : 0, ...(nodeDbWriteChoice ? { databaseWrite: nodeDbWriteChoice.choice, databaseWriteDecision: nodeDbWriteChoice } : {}) };
					if (!sqlRes.success) {
						field.lastExecutionStatus = 'failed';
						field.lastExecutionDurationMs = Date.now() - stepStart;
						field.lastExecutedAt = new Date().toISOString();
						return {
							fieldId: field.id,
							fieldLabel,
							fieldType,
							output: stepOutput,
							status: 'failed',
							error: sqlRes.error || 'SQL execution failed',
							durationMs: Date.now() - stepStart,
							details: stepDetails
						};
					}
					break;
				}
				case 'browser': {
					// {name} of a credential -> its encoded value, the other credentials are request headers; only the masked URL
					// is logged, shown or stored
					// CI-34: credential references in the values are resolved here (missing one: the step fails) and masked
					const browserCredentials = this._createCredentialResolver();
					const browserCredList = await resolveCredentialRefsInPairs(field.credentials, browserCredentials);
					const resolvedBrowserUrl = resolveBrowserCredentialUrl((field.defaultUrl || '').trim(), browserCredList, t => this._interpolateVariables(t, contextVariables), browserSecretVariableNames(field.credentials));
					const interpolatedUrl = resolvedBrowserUrl.url.trim();
					const shownUrl = resolvedBrowserUrl.maskedUrl.trim();
					if (interpolatedUrl) {
						field.lastResolvedUrl = shownUrl;
						field.lastExecutedUrl = shownUrl;
					}
					const maxRetries = (typeof field.browserMaxRetries === 'number' && Number.isFinite(field.browserMaxRetries))
						? Math.max(0, Math.min(10, Math.floor(field.browserMaxRetries)))
						: 3;
					const retryDelayMs = (typeof field.browserRetryDelayMs === 'number' && Number.isFinite(field.browserRetryDelayMs))
						? Math.max(0, Math.min(60000, Math.floor(field.browserRetryDelayMs)))
						: 1000;
					const extracted = interpolatedUrl
						? await this._extractWebContentWithRetry(interpolatedUrl, {
							maxRetries,
							retryDelayMs,
							label: fieldLabel,
							maskText: text => maskSecrets(text, resolvedBrowserUrl.secrets),
							headers: resolvedBrowserUrl.headers,
							onRetryLog: (msg) => this.logService.warn(`[TicketWorkflowRuntime] ${msg}`),
							checkCancelled: ensureNotCancelled
						})
						: { title: '', content: '', attempts: 0, retryLogs: [] as string[], lastError: 'Invalid or empty URL' };
					const extractedText = browserCredentials.mask(extracted.content || '');
					stepOutput = extractedText;
					stepDetails = {
						rawUrl: field.defaultUrl,
						url: shownUrl,
						resolvedUrl: shownUrl,
						contentLength: extractedText.length,
						requestHeaders: maskBrowserCredentialHeaders(resolvedBrowserUrl.headers),
						attempts: extracted.attempts,
						retryLogs: extracted.retryLogs
					};
					if (extracted.lastError || (typeof extractedText === 'string' && (extractedText.startsWith('[Fetch Failed') || extractedText.startsWith('HTTP Error')))) {
						const errMsg = extracted.lastError || extractedText;
						field.lastExecutionStatus = 'failed';
						field.lastExecutionLog = [
							`>>> Browser Fetch Failed: ${shownUrl || '(empty)'}`,
							...extracted.retryLogs,
							`Final Error: ${errMsg}`
						].join('\n');
						throw new Error(errMsg);
					}
					field.lastExecutionStatus = 'success';
					const previewText = extractedText; // CI-153: full text (shortened only for display)
					const retryHeader = extracted.retryLogs.length > 0 ? `${extracted.retryLogs.join('\n')}\n` : '';
					field.lastExecutionLog = `>>> Visited Target URL: ${shownUrl || '(empty)'}\n${retryHeader}Extracted Length: ${extractedText.length} chars\n\n${previewText}`;
					field.lastExecutionOutput = extractedText;
					contextVariables[fieldLabel] = extractedText;
					contextVariables[this._cleanKey(fieldLabel)] = extractedText;
					contextVariables[`${fieldLabel}_url`] = shownUrl;
					contextVariables[`${this._cleanKey(fieldLabel)}_url`] = shownUrl;
					contextVariables[`${fieldLabel}_resolved_url`] = shownUrl;
					contextVariables[`${this._cleanKey(fieldLabel)}_resolved_url`] = shownUrl;
					break;
				}
				case 'tts': {
					// Text-to-speech inside a workflow node: synthesize the (interpolated) text and save the audio under
					// <workflow>/attachments/. Reuses the previous file when the text and voice settings are unchanged.
					const ttsFormat = (field.ttsFormat || 'mp3').toLowerCase();
					const ttsLanguage = field.ttsLanguage || '';
					const sourceText = (field.defaultContent || '').trim() ? (field.defaultContent || '') : (field.ttsDisplayText || '');
					const ttsText = this._interpolateVariables(sourceText, contextVariables).trim();
					if (!ttsText) {
						throw new Error(`Text to Speech '${fieldLabel}': the text is empty.`);
					}
					// CI-298: the step's own model, else the user's Speech Model, else the run stops
					const ownProvider = field.targetProvider || 'gemini';
					const ttsTarget = ttsTargetOf({ targetCredentialId: field.targetCredentialId, targetProvider: ownProvider, targetModel: field.targetModel, ttsVoice: field.ttsVoice || (field.targetModel ? defaultTtsVoiceFor(ownProvider) : '') }, this.speechModel());
					if (!ttsTarget) {
						throw new Error(noTtsModelMessage(fieldLabel));
					}
					const { targetProvider: ttsProvider, targetModel: ttsModel, ttsVoice } = ttsTarget;
					const cacheKey = JSON.stringify(ttsLanguage ? [ttsText, ttsProvider, ttsModel, ttsVoice, ttsFormat, ttsLanguage] : [ttsText, ttsProvider, ttsModel, ttsVoice, ttsFormat]);
					const prevPath: string = field.ttsLastAudioPath || '';
					let audioPath = '';
					let cached = false;
					if (prevPath && field.ttsLastCacheKey === cacheKey && await this.fileService.exists(URI.file(prevPath))) {
						audioPath = prevPath;
						cached = true;
					} else {
						const credService = this.instantiationService.invokeFunction(accessor => {
							try { return accessor.get(IAgentCredentialService); } catch { return undefined; }
						});
						if (!credService?.synthesizeSpeech) {
							throw new Error(`Text to Speech '${fieldLabel}': credential service unavailable.`);
						}
						const ttsRes = await credService.synthesizeSpeech({
							text: ttsText,
							modelId: ttsModel,
							credentialId: ttsTarget.targetCredentialId || undefined,
							providerId: ttsProvider,
							format: ttsFormat,
							voice: ttsVoice,
							language: ttsLanguage || undefined
						});
						if (!ttsRes.success || !ttsRes.audioBuffer) {
							throw new Error(`Text to Speech '${fieldLabel}' failed: ${ttsRes.error || 'synthesis failed'}`);
						}
						// CI-155: with a run folder the audio is one of the run's results
						const attachDir = URI.joinPath(runFolderUri ?? workUri, 'attachments');
						if (!(await this.fileService.exists(attachDir))) {
							await this.fileService.createFolder(attachDir);
						}
						const audioUri = URI.joinPath(attachDir, `tts_${this._cleanKey(fieldLabel) || 'audio'}_${Date.now()}.${ttsRes.format || ttsFormat}`);
						await this.fileService.writeFile(audioUri, VSBuffer.wrap(ttsRes.audioBuffer));
						audioPath = audioUri.fsPath;
						field.ttsLastAudioPath = audioPath;
						field.ttsLastCacheKey = cacheKey;
					}
					field.ttsAudioFile = audioPath;
					stepOutput = audioPath;
					contextVariables[fieldLabel] = stepOutput;
					contextVariables[this._cleanKey(fieldLabel)] = stepOutput;
					if (field.outputVariableName) {
						contextVariables[field.outputVariableName] = stepOutput;
					}
					stepDetails = { text: ttsText, provider: ttsProvider, model: ttsModel, voice: ttsVoice, format: ttsFormat, audioFile: audioPath, cached };
					field.lastExecutionLog = `>>> TEXT TO SPEECH (${ttsProvider}/${ttsModel}, voice ${ttsVoice})${cached ? ' [reused cached audio]' : ''}\n${audioPath}`;
					field.lastExecutionOutput = stepOutput;
					break;
				}
				case 'media_player': {
					const rawPath = field.mediaFilePath || field.defaultContent || '';
					const interpolatedPath = this._interpolateVariables(rawPath, contextVariables).trim();
					const resolvedName = field.mediaFileName || (interpolatedPath ? (interpolatedPath.split(/[\\/]/).pop() || interpolatedPath) : '');
					const detected = detectMediaFileInfo(resolvedName || interpolatedPath, field.mediaMimeType);
					const rate = typeof field.mediaPlaybackRate === 'number' ? field.mediaPlaybackRate : 1.0;
					stepOutput = interpolatedPath || resolvedName || '';
					field.mediaFilePath = interpolatedPath;
					if (resolvedName) {
						field.mediaFileName = resolvedName;
					}
					field.mediaKind = detected.kind;
					field.mediaMimeType = detected.mimeType;
					field.lastExecutionLog = `>>> MP3 / MP4 Player [${detected.kind.toUpperCase()}]: ${resolvedName || '(no file selected)'}\nPath: ${interpolatedPath || '(none)'}\nFormat: ${detected.ext.toUpperCase()} (${detected.mimeType})\nPlayback Speed: ${rate}x`;
					stepDetails = {
						filePath: interpolatedPath,
						fileName: resolvedName,
						mediaKind: detected.kind,
						mimeType: detected.mimeType,
						playbackRate: rate
					};
					if (field.mediaSubtitlesEnabled) {
						// CI-48: subtitles like in a ticket run, kept in the workflow folder (attachments/subtitles_<label>.json)
						// and reused while the file is unchanged; a failed extraction fails the step. The node's output stays
						// the media path (as before); the subtitles are published as {Label Subtitles} / {Label Path}.
						const subtitlesFolder = /\.(json|workflow)$/i.test(workUri.path) ? URI.joinPath(workUri, '..') : workUri;
						const subs = await this._ensureMediaSubtitles(subtitlesFolder, fieldLabel, field, interpolatedPath, resolvedName, { subtitlesFile: mediaSubtitlesFileName(fieldLabel) }, () => this._cancelEpoch !== startEpoch, () => { });
						stepDetails.logs = subs.log;
						field.lastExecutionLog += `\n${subs.log}`;
						if (subs.doc) {
							const subtitlesText = toTimedText(subs.doc.segments);
							stepDetails.subtitlesFile = subs.subtitlesFile;
							stepDetails.subtitleLines = subs.doc.segments.length;
							stepDetails.subtitlesExtracted = subs.extracted;
							contextVariables[`${fieldLabel} Path`] = stepOutput;
							contextVariables[`${fieldLabel} Subtitles`] = subtitlesText;
							contextVariables[this._cleanKey(`${fieldLabel} Subtitles`)] = subtitlesText;
						}
					}
					field.lastExecutionOutput = stepOutput;
					contextVariables[fieldLabel] = stepOutput;
					contextVariables[this._cleanKey(fieldLabel)] = stepOutput;
					break;
				}
				case 'voice_note': {
					if (!field.voiceRunInFlow) {
						// Voice Note is commentary-only by default — no-op on execution
						stepOutput = '';
						stepDetails = { skipped: true, reason: 'voice_note_commentary_only' };
						break;
					}
					const clips = Array.isArray(field.voiceClips) ? field.voiceClips.filter(c => !!c?.audioDataUrl) : [];
					const rate = typeof field.voicePlaybackRate === 'number' && Number.isFinite(field.voicePlaybackRate) ? field.voicePlaybackRate : 1.0;
					const playedCount = await this._playVoiceNoteClipsSequentially(clips, rate);
					const transcript = (field.voiceTranscript || clips.map(c => (c.transcript || '').trim()).filter(Boolean).join('\n\n')).trim();
					stepOutput = transcript;
					field.lastExecutionLog = `>>> Voice Note Playback: played ${playedCount}/${clips.length} clip(s) at ${rate}x\n${transcript || '(no transcript text)'}`;
					field.lastExecutionOutput = stepOutput;
					contextVariables[fieldLabel] = stepOutput;
					contextVariables[this._cleanKey(fieldLabel)] = stepOutput;
					stepDetails = {
						clipCount: clips.length,
						playedCount,
						playbackRate: rate,
						transcript
					};
					break;
				}
				case 'ssh': {
					const rawCommandsList = normalizeSshCommandsList(field.sshCommands, field.sshCommand || field.defaultContent || '');
					const sshOutLines = typeof field.sshOutputLines === 'number' && field.sshOutputLines > 0 ? field.sshOutputLines : 50;

					const batchRes = await this.executeSshBatchCommands({
						workspaceUri: wsUri,
						host: field.sshHost || '',
						port: field.sshPort || 22,
						user: field.sshUser || 'root',
						password: field.sshPassword || '',
						cwd: field.sshCwd || '',
						commands: rawCommandsList,
						outputLines: sshOutLines,
						existingTerminalLog: field.sshOutput || '',
						contextVariables,
						ai: ai(`Run the SSH component "${fieldLabel}"`)
					});

					field.sshOutput = batchRes.terminalTranscript;
					field.sshLastRawEntries = batchRes.rawEntries;
					field.sshLastRawOutput = batchRes.rawEntries.length > 0 ? batchRes.rawEntries[batchRes.rawEntries.length - 1].rawOutput : '';
					field.sshLastOutput = batchRes.jsonOutput;
					if (batchRes.cwd) {
						field.sshCwd = batchRes.cwd;
					}

					if (!batchRes.success) {
						const connErrMsg = batchRes.error || `SSH Connection Failed (${batchRes.user}@${batchRes.host}:${batchRes.port})`;
						field.lastExecutionLog = `>>> SSH [${batchRes.user}@${batchRes.host || '(no host)'}:${batchRes.port}] Connection Error:\n${connErrMsg}`;
						field.lastExecutionOutput = batchRes.jsonOutput;
						field.lastExecutionExitCode = batchRes.exitCode;
						field.lastExecutionStatus = 'failed';
						field.lastExecutionDurationMs = batchRes.durationMs || (Date.now() - stepStart);
						field.lastExecutedAt = new Date().toISOString();
						return {
							fieldId: field.id,
							fieldLabel,
							fieldType,
							output: batchRes.jsonOutput,
							status: 'failed',
							error: connErrMsg,
							durationMs: batchRes.durationMs || (Date.now() - stepStart),
							details: {
								host: batchRes.host,
								port: batchRes.port,
								user: batchRes.user,
								cwd: batchRes.cwd,
								commands: batchRes.resolvedCommands,
								failedCommandIndex: batchRes.failedCommandIndex,
								failedCommand: batchRes.failedCommand,
								outputLines: sshOutLines,
								output: batchRes.jsonOutput,
								exitCode: batchRes.exitCode,
								durationMs: batchRes.durationMs,
								error: connErrMsg
							}
						};
					}

					stepOutput = batchRes.jsonOutput;
					field.lastExecutionLog = `>>> SSH [${batchRes.user}@${batchRes.host}:${batchRes.port}] (${batchRes.cwd || '~'}) [${batchRes.resolvedCommands.length} command(s), Output: Last ${sshOutLines} lines/cmd]\n${stepOutput}`;
					field.lastExecutionOutput = stepOutput;
					field.lastExecutionExitCode = batchRes.exitCode;
					field.lastExecutionStatus = 'success';
					field.lastExecutionDurationMs = batchRes.durationMs || (Date.now() - stepStart);
					field.lastExecutedAt = new Date().toISOString();
					stepDetails = {
						host: batchRes.host,
						port: batchRes.port,
						user: batchRes.user,
						cwd: batchRes.cwd,
						commands: batchRes.resolvedCommands,
						outputLines: sshOutLines,
						output: stepOutput,
						exitCode: batchRes.exitCode,
						durationMs: batchRes.durationMs
					};
					contextVariables[fieldLabel] = stepOutput;
					contextVariables[this._cleanKey(fieldLabel)] = stepOutput;
					// CI-48: like a ticket run
					contextVariables[`${this._cleanKey(fieldLabel)}_output`] = stepOutput;
					break;
				}
				case 'button_group': {
					// Human approval gate (CI-25): the workflow waits until a person clicks one of the buttons
					const buttons = normalizeDecisionButtons(field.buttons);
					const decisions = this._getHumanDecisionService();
					if (!decisions) {
						throw new Error(`'${fieldLabel}' needs a decision but the decision service is not available.`);
					}
					const decision = await decisions.request({
						fieldId: field.id,
						fieldLabel,
						buttons,
						workflowRunId: humanDecisionContext?.workflowRunId,
						workflowNodeId: humanDecisionContext?.workflowNodeId,
						workflowNodeLabel: humanDecisionContext?.workflowNodeLabel,
						...gateOwnersOf(callChain),
						// CI-145: the card's "Let the AI press these buttons" (default off)
						allowAiPress: field.allowAiPress === true,
						waitingPrompt: resolveWaitingPrompt(field.waitingPrompt, text => this._interpolateVariables(text, contextVariables))
					}, () => this._cancelEpoch !== startEpoch, this._stopRunAtGate(humanDecisionContext));
					if (!decision) {
						throw new Error(`Stopped: the run was stopped while '${fieldLabel}' was waiting for a decision.`);
					}
					stepOutput = publishButtonGroupOutputs(contextVariables, fieldLabel, decision, [outputVariableNameOf(field, fieldLabel)]);
					stepDetails = { ...decision };
					field.lastExecutionLog = `>>> ${fieldLabel}: '${decision.label}' chosen by ${decision.by} at ${decision.at}`;
					field.lastExecutionOutput = decision;
					break;
				}
				case 'git': {
					// Git component (CI-24): same outputs as a ticket run
					const gitConfig = pickGitConfig(field);
					if (isGitReferenceOnly(gitConfig)) {
						stepOutput = this._interpolateVariables(String(gitConfig.gitRemoteUrl ?? ''), contextVariables);
						contextVariables[fieldLabel] = stepOutput;
						contextVariables[this._cleanKey(fieldLabel)] = stepOutput;
						stepDetails = { referenceOnly: true, gitRemoteUrl: stepOutput };
						field.lastExecutionLog = `>>> Git "${fieldLabel}": no command configured (reference only)`;
						field.lastExecutionOutput = stepOutput;
						break;
					}
					const gitRes = await this.executeGitComponent(gitConfig, { contextVariables, baseDir: workUri.fsPath, token: aiOptions?.token, ai: ai(`Run the Git component "${fieldLabel}"`) });
					field.gitLastResult = buildGitTicketValue(undefined, gitRes).gitLastResult;
					stepOutput = publishGitOutputs(contextVariables, fieldLabel, gitRes, [outputVariableNameOf(field, fieldLabel)]);
					// CI-63: an older commit node with "add all first" now only commits; the node log says so
					const gitNotice = gitLegacyAddAllNotice(gitConfig);
					stepDetails = gitNotice ? { ...gitRes, notice: gitNotice } : { ...gitRes };
					field.lastExecutionLog = `${gitNotice ? `Note: ${gitNotice}\n` : ''}>>> ${gitRes.command || `git ${gitRes.gitCommand}`}  (exit ${gitRes.exitCode}, ${gitRes.durationMs}ms${gitRes.branch ? `, branch ${gitRes.branch}` : ''})\n${gitMainOutput(gitRes)}`;
					field.lastExecutionOutput = stepOutput;
					field.lastExecutionExitCode = gitRes.exitCode;
					if (!gitRes.ok) {
						throw new Error(gitRes.error || `git failed with exit code ${gitRes.exitCode}`);
					}
					break;
				}
				case 'shell': {
					// Shell component (CI-55): same outputs as a ticket run
					const shellConfig = pickShellConfig(field);
					const nodeName = humanDecisionContext?.workflowNodeLabel;
					const nodeWhere = nodeName ? `the workflow node '${nodeName}' (component '${fieldLabel}')` : `the workflow node with the component '${fieldLabel}'`;
					// CI-203 (ANYAG-0879, B5): a run an AI started (AI Agent card, Agent Central) asks a person to confirm the script
					const nodeAsk = callChain?.askShellConfirm;
					const shellRes = await this.executeShellComponent(shellConfig, {
						contextVariables,
						token: aiOptions?.token,
						ai: ai(`Run the Shell script "${fieldLabel}"`),
						// CI-155: with a run folder the script starts inside it
						baseDir: (runFolderUri ?? workUri).fsPath,
						confirmationMarkers: [field.shellConfirmedHash],
						approvedByAi: aiOptions?.aiApprovedShell === true || callChain?.aiApprovedShell === true,
						confirmWhere: nodeWhere,
						...(nodeAsk ? {
							askConfirm: () => nodeAsk({ shell: shellTypeOf(shellConfig), script: String(shellConfig.shellScript ?? ''), cwd: String(shellConfig.shellCwd ?? '').trim() || undefined, cardLabel: fieldLabel, where: nodeWhere }),
							// stored like the node card's Confirm: on the card in the workflow definition
							onConfirmed: (marker: string) => {
								field.shellConfirmedHash = marker;
								const nodeId = humanDecisionContext?.workflowNodeId;
								if (nodeId) {
									void this._patchNodeComponent(wsUri, nodeId, field.id || fieldLabel, { shellConfirmedHash: marker });
								}
							}
						} : {})
					});
					field.shellLastResult = buildShellTicketValue(undefined, shellRes).shellLastResult;
					stepOutput = publishShellOutputs(contextVariables, fieldLabel, shellRes, [outputVariableNameOf(field, fieldLabel)]);
					stepDetails = { ...shellRes };
					field.lastExecutionLog = `>>> ${shellRes.shell} -c (cwd ${shellRes.cwd || '?'}; exit ${shellRes.exitCode}, ${shellRes.durationMs}ms)\n${shellMainOutput(shellRes)}`;
					field.lastExecutionOutput = stepOutput;
					field.lastExecutionExitCode = shellRes.exitCode;
					if (!shellRes.ok) {
						throw new Error(shellRes.error || `${shellRes.shell} exited with code ${shellRes.exitCode}`);
					}
					break;
				}
				case 'schedule': {
					// CI-179: in a node run the Schedule card only publishes its rule as a sentence (the scheduler starts runs)
					stepOutput = scheduleMainOutput(pickScheduleConfig(field));
					contextVariables[fieldLabel] = stepOutput;
					contextVariables[this._cleanKey(fieldLabel)] = stepOutput;
					stepDetails = { schedule: stepOutput, paused: field.schedulePaused === true };
					field.lastExecutionLog = `>>> Schedule "${fieldLabel}": ${stepOutput}`;
					field.lastExecutionOutput = stepOutput;
					break;
				}
				case 'check': {
					// CI-81: a Check in a workflow node judges like in a ticket (CI-71 / CI-72): it resolves its {variable},
					// evaluates the criteria, outputs true / false, and an unmet condition fails the node (and so the run)
					const { result: checkRes, output: checkOutput, details: checkDetails } = runCheckCard(pickCheckConfig(field), text => this._interpolateVariables(text, contextVariables));
					field.checkLastResult = buildCheckTicketValue(undefined, checkRes).checkLastResult;
					stepOutput = checkOutput;
					contextVariables[fieldLabel] = stepOutput;
					contextVariables[this._cleanKey(fieldLabel)] = stepOutput;
					stepDetails = checkDetails;
					field.lastExecutionLog = checkRes.passed
						? `>>> Check "${fieldLabel}": passed (${checkRes.expected})\nValue: ${checkRes.actual.slice(0, 2000)}`
						: `>>> Check "${fieldLabel}": not passed\n${checkRes.error || 'Check failed'}`;
					field.lastExecutionOutput = stepOutput;
					if (!checkRes.passed) {
						throw new Error(checkRes.error || 'Check failed');
					}
					break;
				}
				case 'http_request': {
					const httpRes = await this.executeHttpRequest(field, contextVariables, aiOptions?.token);
					field.httpResponseStatus = httpRes.status;
					field.httpResponseStatusText = httpRes.statusText;
					field.httpResponseHeaders = httpRes.headers;
					field.httpResponseBody = httpRes.rawText;
					field.httpResponseData = httpRes.data;
					field.defaultContent = typeof httpRes.data === 'object' ? JSON.stringify(httpRes.data, null, 2) : (httpRes.rawText || '');
					field.httpLastExecutionTime = new Date().toISOString();
					field.httpLastDurationMs = httpRes.durationMs;

					// Pure business output: ONLY the response payload, NEVER transport/HTTP metadata!
					const cleanHttpData = (httpRes.data !== undefined && httpRes.data !== null)
						? httpRes.data
						: (httpRes.body !== undefined && httpRes.body !== null ? httpRes.body : (httpRes.rawText || ''));
					stepOutput = cleanHttpData;

					// Register convenience sub-variables into context
					contextVariables[`${fieldLabel}_status`] = httpRes.status;
					contextVariables[`${this._cleanKey(fieldLabel)}_status`] = httpRes.status;
					contextVariables[`${fieldLabel}_ok`] = httpRes.ok;
					contextVariables[`${this._cleanKey(fieldLabel)}_ok`] = httpRes.ok;
					if (httpRes.data !== null && httpRes.data !== undefined) {
						contextVariables[`${fieldLabel}_data`] = httpRes.data;
						contextVariables[`${this._cleanKey(fieldLabel)}_data`] = httpRes.data;
					}
					contextVariables[`${fieldLabel}_body`] = httpRes.body;
					contextVariables[`${this._cleanKey(fieldLabel)}_body`] = httpRes.body;
					contextVariables[`${fieldLabel}_raw`] = httpRes.rawText;
					contextVariables[`${this._cleanKey(fieldLabel)}_raw`] = httpRes.rawText;

					contextVariables[fieldLabel] = cleanHttpData;
					contextVariables[this._cleanKey(fieldLabel)] = cleanHttpData;
					if (field.outputVariableName) {
						contextVariables[field.outputVariableName] = cleanHttpData;
						contextVariables[this._cleanKey(field.outputVariableName)] = cleanHttpData;
					}
					if (field.id) {
						contextVariables[field.id] = cleanHttpData;
					}

					field.lastExecutionLog = `>>> HTTP Request [${httpRes.method} ${httpRes.url}]\nStatus: ${httpRes.status} ${httpRes.statusText} (${httpRes.durationMs}ms)\n${httpRes.error ? `Error: ${httpRes.error}\n` : ''}Response Body:\n${httpRes.rawText || '(empty response)'}`;
					field.lastExecutionOutput = cleanHttpData;

					stepDetails = {
						method: httpRes.method,
						url: httpRes.url,
						status: httpRes.status,
						statusText: httpRes.statusText,
						ok: httpRes.ok,
						durationMs: httpRes.durationMs,
						headers: httpRes.headers,
						error: httpRes.error
					};

					if (!httpRes.ok) {
						const errMsg = httpRes.error || `HTTP Request failed with status ${httpRes.status} (${httpRes.statusText || 'Error'})`;
						stepDetails.error = errMsg;
						throw new Error(errMsg);
					}
					break;
				}
				case 'create_tickets': {
					const tType = this._interpolateVariables(field.wfTicketType || '', contextVariables).trim();
					if (!tType) {
						throw new Error(`Create Tickets card "${fieldLabel}" has no Ticket Type. Choose one in the card's settings; no ticket was created.`);
					}
					const tTitle = this._interpolateVariables(field.wfTicketTitle || `Ticket ${fieldLabel}`, contextVariables).trim();
					const tPath = this._interpolateVariables(field.wfTicketPath || '.', contextVariables).trim();
					const resolvedParams: Record<string, unknown> = {};
					if (isWorkflowRecord(field.wfTicketParams)) {
						for (const [pk, pv] of Object.entries(field.wfTicketParams)) {
							if (pv === undefined || pv === '') { continue; }
							const singleVar = String(pv).trim().match(/^\{([^{}]+)\}$/);
							resolvedParams[pk] = (singleVar && contextVariables[singleVar[1].trim()] !== undefined)
								? contextVariables[singleVar[1].trim()]
								: this._interpolateVariables(String(pv), contextVariables);
						}
					}
					const inputsFromRun = await this._fillNewTicketInputsFromRun(runFolderUri ?? wsUri, tType, resolvedParams, contextVariables);
					const createdTicketRes = await this.createTicket({
						// CI-155: the Ticket Path is relative to the run folder when the run has one ("." = the run folder)
						workspaceUri: runFolderUri ?? wsUri,
						targetPath: tPath,
						ticketType: tType,
						title: tTitle,
						parameters: resolvedParams
					});
					stepOutput = createdTicketRes;
					contextVariables[fieldLabel] = createdTicketRes;
					contextVariables[this._cleanKey(fieldLabel)] = createdTicketRes;
					stepDetails = { ticketType: tType, title: tTitle, path: tPath, parameters: resolvedParams, ...(inputsFromRun.length ? { inputsFromRun } : {}), createdTicket: createdTicketRes };
					field.lastExecutionLog = `>>> CREATE_TICKETS -> ${fieldLabel}\nTicket Type: ${tType}\nTitle: ${tTitle}\nResult:\n${JSON.stringify(createdTicketRes, null, 2)}`;
					field.lastExecutionOutput = createdTicketRes;
					if (!createdTicketRes || !createdTicketRes.success) {
						const errMsg = createdTicketRes?.error || `Failed to create ticket '${tTitle}'`;
						stepDetails.error = errMsg;
						throw new Error(errMsg);
					}
					break;
				}
				case 'run_tickets': {
					const rawTarget = (field.wfTicketTarget || '').trim();
					const singleVar = rawTarget.match(/^\{([^{}]+)\}$/);
					let resolvedTarget: unknown = (singleVar && contextVariables[singleVar[1].trim()] !== undefined)
						? contextVariables[singleVar[1].trim()]
						: this._interpolateVariables(rawTarget, contextVariables).trim();
					if (isWorkflowRecord(resolvedTarget)) {
						resolvedTarget = resolvedTarget.ticketId || resolvedTarget.entityUri || resolvedTarget.ticketName || '';
					}
					const resolvedParams: Record<string, unknown> = {};
					if (isWorkflowRecord(field.wfTicketParams)) {
						for (const [pk, pv] of Object.entries(field.wfTicketParams)) {
							if (pv === undefined || pv === '') { continue; }
							const pVar = String(pv).trim().match(/^\{([^{}]+)\}$/);
							resolvedParams[pk] = (pVar && contextVariables[pVar[1].trim()] !== undefined)
								? contextVariables[pVar[1].trim()]
								: this._interpolateVariables(String(pv), contextVariables);
						}
					}
					// a workflow node's component (only workflows run node components)
					const runTicketRes = await this.runTicket({
						workspaceUri: wsUri,
						ticketIdOrPath: String(resolvedTarget || ''),
						inputParams: resolvedParams,
						// CI-276 / CI-278: the ticket keeps the limit and the call of the AI that started this run
						...(aiOnlyCallChain(callChain) ? { callChain: aiOnlyCallChain(callChain) } : callChain ? { together: runsTogetherOf(callChain) } : {}),
						// CI-278: a button in that ticket shows on this node, like for the other ways a node runs a ticket
						...(humanDecisionContext ? { humanDecisionContext } : {}),
						runBy: 'Workflow'
					});
					stepOutput = runTicketRes;
					contextVariables[fieldLabel] = runTicketRes;
					contextVariables[this._cleanKey(fieldLabel)] = runTicketRes;
					stepDetails = { targetTicket: resolvedTarget, parameters: resolvedParams, result: runTicketRes };
					field.lastExecutionLog = `>>> RUN_TICKETS (${resolvedTarget})\nResult:\n${JSON.stringify(runTicketRes, null, 2)}`;
					field.lastExecutionOutput = runTicketRes;
					if (!runTicketRes || !runTicketRes.success || runTicketRes.status === 'failed') {
						const errMsg = runTicketRes?.error || `Run tickets failed for target '${resolvedTarget}'`;
						stepDetails.error = errMsg;
						throw new Error(errMsg);
					}
					break;
				}
				case 'get_outputs': {
					const rawTarget = (field.wfTicketTarget || '').trim();
					const singleVar = rawTarget.match(/^\{([^{}]+)\}$/);
					const resolvedTarget: unknown = (singleVar && contextVariables[singleVar[1].trim()] !== undefined)
						? contextVariables[singleVar[1].trim()]
						: this._interpolateVariables(rawTarget, contextVariables).trim();
					const targetField = (field.wfTicketField || '').trim() || undefined;
					stepOutput = await this.getOutputs(wsUri, resolvedTarget, targetField);
					contextVariables[fieldLabel] = stepOutput;
					contextVariables[this._cleanKey(fieldLabel)] = stepOutput;
					stepDetails = { targetTicket: resolvedTarget, field: targetField, outputs: stepOutput };
					field.lastExecutionLog = `>>> GET_OUTPUTS (${typeof resolvedTarget === 'object' ? JSON.stringify(resolvedTarget) : resolvedTarget}${targetField ? `, field="${targetField}"` : ''}) -> ${fieldLabel}\n${JSON.stringify(stepOutput, null, 2)}`;
					field.lastExecutionOutput = stepOutput;
					break;
				}
				case 'get_ticket': {
					const targetId = field.wfTicketId ? this._interpolateVariables(field.wfTicketId, contextVariables).trim() : '';
					const targetVar = field.wfTicketVariable ? this._interpolateVariables(field.wfTicketVariable, contextVariables).trim() : '';
					const rawTarget = (field.wfTicketTarget ? this._interpolateVariables(field.wfTicketTarget, contextVariables).trim() : '') || targetId || targetVar;
					const singleVar = rawTarget.match(/^\{([^{}]+)\}$/);
					const resolvedTarget: unknown = (singleVar && contextVariables[singleVar[1].trim()] !== undefined)
						? contextVariables[singleVar[1].trim()]
						: (contextVariables[rawTarget] !== undefined ? contextVariables[rawTarget] : rawTarget);
					const fieldName = field.wfTicketField ? this._interpolateVariables(field.wfTicketField, contextVariables).trim() : undefined;
					stepOutput = await this.getTicket(wsUri, resolvedTarget, fieldName);
					contextVariables[fieldLabel] = stepOutput;
					contextVariables[this._cleanKey(fieldLabel)] = stepOutput;
					if (field.outputVariableName) {
						contextVariables[field.outputVariableName] = stepOutput;
					}
					stepDetails = { target: resolvedTarget, field: fieldName, result: stepOutput };
					field.lastExecutionLog = `>>> get_ticket(${JSON.stringify(resolvedTarget)}${fieldName ? `, field="${fieldName}"` : ''}) -> ${field.outputVariableName || fieldLabel}\n${JSON.stringify(stepOutput, null, 2)}`;
					field.lastExecutionOutput = stepOutput;
					break;
				}
				case 'get_tickets': {
					const query = this._buildGetTicketsQuery(field, contextVariables);
					stepOutput = await this.getTickets(wsUri, query);
					contextVariables[fieldLabel] = stepOutput;
					contextVariables[this._cleanKey(fieldLabel)] = stepOutput;
					if (field.outputVariableName) {
						contextVariables[field.outputVariableName] = stepOutput;
					}
					stepDetails = { query, count: Array.isArray(stepOutput) ? stepOutput.length : 0, result: stepOutput };
					field.lastExecutionLog = `>>> GET_TICKETS(${JSON.stringify(query)}) -> ${field.outputVariableName || fieldLabel} [${Array.isArray(stepOutput) ? stepOutput.length : 0} ticket(s)]\n${JSON.stringify(stepOutput, null, 2)}`;
					field.lastExecutionOutput = stepOutput;
					break;
				}
				case 'display': {
					const rawDisp = (field.wfDisplayValue || '').trim();
					stepOutput = await this._evaluateDisplayExpression(wsUri, workUri, rawDisp, contextVariables, ai(`Work out the display component "${fieldLabel}"`));
					stepDetails = { displayExpr: rawDisp, value: stepOutput };
					const desc = describeRuntimeValue(stepOutput);
					field.lastExecutionLog = `>>> DISPLAY (${rawDisp}) [Type: ${desc.typeTag}]\n${desc.preview}`;
					field.lastExecutionOutput = stepOutput;
					break;
				}
				case 'output': {
					const outMap: Record<string, unknown> = {};
					const enabledSpecs = (field.outputSpecs || []).filter(s => s && s.enabled !== false);
					const traceLines: string[] = [
						`>>> Executing Component [OUTPUT]: "${fieldLabel}" (${enabledSpecs.length} exported field(s))`,
						`Timestamp: ${executedAt}`
					];
					for (const spec of enabledSpecs) {
						const k = (spec.label || spec.varName || spec.fieldKey || '').trim();
						if (!k) {
							continue;
						}
						const val = this._resolveOutputSpecValue(spec, contextVariables);
						outMap[k] = val;
						contextVariables[k] = val;
						contextVariables[this._cleanKey(k)] = val;
						if (spec.varName && spec.varName.trim()) {
							contextVariables[spec.varName.trim()] = val;
						}
						const desc = describeRuntimeValue(val);
						const varTag = spec.varName ? ` [var: ${spec.varName}]` : '';
						const srcTag = spec.sourceExpression ? ` <- ${spec.sourceExpression}` : '';
						traceLines.push(`\n• ${k}${varTag}${srcTag} [Type: ${desc.typeTag}]`);
						traceLines.push(desc.preview);
					}
					stepOutput = outMap;
					contextVariables[fieldLabel] = outMap;
					contextVariables['OUTPUT'] = outMap;
					// CI-48: also output, the name a ticket run uses (both work in tickets and nodes)
					contextVariables['output'] = outMap;
					stepDetails = { outputs: outMap };
					field.lastExecutionLog = traceLines.join('\n');
					field.lastExecutionOutput = outMap;
					break;
				}
				case 'dynamic_list': {
					// A node has no stored ticket value: the list items come from the component's default content (CI-44)
					const items = this._resolveDynamicListItems(field, fieldLabel, field.defaultContent ?? field.defaultValue);
					stepOutput = items;
					this._publishDynamicListContext(contextVariables, field, fieldLabel, items);
					stepDetails = { itemCount: items.length, value: items };
					const desc = describeRuntimeValue(items);
					field.lastExecutionLog = `>>> Component [${fieldType}] "${fieldLabel}" [Type: ${desc.typeTag}]\n${desc.preview}`;
					field.lastExecutionOutput = items;
					break;
				}
				default: {
					const rawVal = field.defaultContent || '';
					// CI-72: the same output shape as in a ticket run
					stepOutput = dataComponentOutput(fieldType, this._interpolateVariables(rawVal, contextVariables));
					contextVariables[fieldLabel] = stepOutput;
					contextVariables[this._cleanKey(fieldLabel)] = stepOutput;
					stepDetails = { value: stepOutput };
					const desc = describeRuntimeValue(stepOutput);
					field.lastExecutionLog = `>>> Component [${fieldType}] "${fieldLabel}" [Type: ${desc.typeTag}]\n${desc.preview}`;
					field.lastExecutionOutput = stepOutput;
					break;
				}
			}

			if (stepOutput !== undefined) {
				const sanitizedStepOut = this.validateAndSanitizeComponentOutput(fieldType, field, stepOutput);
				stepOutput = sanitizedStepOut;
				const outVarName = (field.outputVariableName || '').trim() || generateSmartPythonVarName(fieldLabel, fieldType);
				if (outVarName && fieldType !== 'parameters' && fieldType !== 'output' && fieldType !== 'display') {
					contextVariables[outVarName] = sanitizedStepOut;
					contextVariables[this._cleanKey(outVarName)] = sanitizedStepOut;
					// Sub-fields / suffixed outputs published under the label also go under the variable (UI-27)
					publishOutputVariableAliases(contextVariables, fieldType, fieldLabel, outVarName);
				}
				if (field.id) {
					contextVariables[field.id] = sanitizedStepOut;
				}
				const prevLabels = getPreviousLabels(field);
				for (const pl of prevLabels) {
					if (pl && typeof pl === 'string') {
						contextVariables[pl] = sanitizedStepOut;
						contextVariables[this._cleanKey(pl)] = sanitizedStepOut;
					}
				}
			}

			const durationMs = Date.now() - stepStart;
			field.lastExecutionStatus = 'success';
			field.lastExecutionDurationMs = durationMs;
			field.lastExecutedAt = new Date().toISOString();

			return {
				fieldId: field.id,
				fieldLabel,
				fieldType,
				output: stepOutput,
				status: 'success',
				durationMs,
				details: stepDetails
			};
		} catch (err) {
			const durationMs = Date.now() - stepStart;
			const errMsg = err?.message || String(err);
			// CI-71: "Ignore error" on a reported error result: the node goes on, its variable holds the error output
			const cancelledNow = /cancelled by Stop request/i.test(errMsg);
			const failure = cancelledNow ? stepFailureOutcome(undefined, errMsg) : stepFailureOutcome(field, errMsg, stepOutput, classifyStepFailure(fieldType, stepDetails));
			if (failure.continueRun) {
				const ignoredOutput = failure.output;
				contextVariables[fieldLabel] = ignoredOutput;
				contextVariables[this._cleanKey(fieldLabel)] = ignoredOutput;
				const ignoredVarName = outputVariableNameOf(field, fieldLabel);
				if (ignoredVarName && fieldType !== 'parameters' && fieldType !== 'output' && fieldType !== 'display') {
					contextVariables[ignoredVarName] = ignoredOutput;
					contextVariables[this._cleanKey(ignoredVarName)] = ignoredOutput;
					publishOutputVariableAliases(contextVariables, fieldType, fieldLabel, ignoredVarName);
				}
				if (field.id) {
					contextVariables[field.id] = ignoredOutput;
				}
				field.lastExecutionStatus = 'success';
				field.lastExecutionDurationMs = durationMs;
				field.lastExecutedAt = new Date().toISOString();
				const ignoredAgentLog = fieldType === 'ai_agent' && typeof field.lastExecutionLog === 'string' && field.lastExecutionLog.startsWith('>>> AI Agent ') ? field.lastExecutionLog : '';
				field.lastExecutionLog = `[Failed (ignored)]: ${errMsg}${ignoredAgentLog ? `\n${ignoredAgentLog}` : ''}`;
				return { fieldId: field.id, fieldLabel, fieldType, output: ignoredOutput, status: 'success', failureIgnored: true, error: errMsg, durationMs, details: stepDetails };
			}
			field.lastExecutionStatus = 'failed';
			field.lastExecutionDurationMs = durationMs;
			field.lastExecutedAt = new Date().toISOString();
			// CI-168: an AI Agent keeps its step log below the error
			const agentLog = fieldType === 'ai_agent' && typeof field.lastExecutionLog === 'string' && field.lastExecutionLog.startsWith('>>> AI Agent ') ? field.lastExecutionLog : '';
			field.lastExecutionLog = `[Execution Error]: ${errMsg}${agentLog ? `\n${agentLog}` : ''}`;
			if (fieldType === 'python') {
				field.pythonOutput = `[Execution Error]: ${errMsg}`;
			}
			return {
				fieldId: field.id,
				fieldLabel,
				fieldType,
				status: 'failed',
				error: errMsg,
				...(failure.ignoreRefused ? { ignoreRefused: NOT_IGNORED_NOTE } : {}),
				durationMs,
				details: stepDetails
			};
		}
	}

	private _normalizeDisplayPythonExpr(rawVal: string): string {
		const trimmed = (rawVal || '').trim();
		if (!trimmed) {
			return '';
		}
		const exactVar = trimmed.match(/^\{([a-zA-Z_][a-zA-Z0-9_]*)\}$/);
		if (exactVar) {
			return exactVar[1];
		}
		let out = '';
		let inQuote: string | null = null;
		let i = 0;
		while (i < trimmed.length) {
			const ch = trimmed[i];
			if (inQuote) {
				out += ch;
				if (ch === '\\' && i + 1 < trimmed.length) {
					out += trimmed[i + 1];
					i += 2;
					continue;
				}
				if (ch === inQuote) {
					inQuote = null;
				}
				i++;
				continue;
			}
			if (ch === '"' || ch === '\'') {
				inQuote = ch;
				out += ch;
				i++;
				continue;
			}
			if (ch === '{') {
				const m = trimmed.slice(i).match(/^\{([a-zA-Z_][a-zA-Z0-9_]*)\}/);
				if (m) {
					out += m[1];
					i += m[0].length;
					continue;
				}
			}
			out += ch;
			i++;
		}
		return out;
	}

	/**
	 * Evaluate a DISPLAY expression preserving its exact native data type (number, boolean, array, object, string, null).
	 * Never auto-wraps expressions in quotes or forces string coercion.
	 */
	private async _evaluateDisplayExpression(
		workspaceUri: URI,
		workingDirUri: URI,
		rawDisp: string,
		contextVariables: Record<string, unknown>,
		ai?: ILimitedStart
	): Promise<unknown> {
		const pyExpr = this._normalizeDisplayPythonExpr(rawDisp);
		if (!pyExpr) {
			return null;
		}
		// Fast path 1: exact variable name present in contextVariables (preserves exact native type)
		if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(pyExpr) && Object.prototype.hasOwnProperty.call(contextVariables, pyExpr) && contextVariables[pyExpr] !== undefined) {
			return contextVariables[pyExpr];
		}
		// Fast path 2: exact Python/JSON primitive literals (number, boolean, null)
		if (pyExpr === 'None' || pyExpr === 'null') {
			return null;
		}
		if (pyExpr === 'True' || pyExpr === 'true') {
			return true;
		}
		if (pyExpr === 'False' || pyExpr === 'false') {
			return false;
		}
		if (/^-?\d+(\.\d+)?$/.test(pyExpr)) {
			return Number(pyExpr);
		}
		// Fast path 3: plain double-quoted JSON string literal (not f-string)
		if (pyExpr.startsWith('"') && pyExpr.endsWith('"') && pyExpr.length >= 2) {
			try {
				const parsed = JSON.parse(pyExpr);
				if (typeof parsed === 'string') {
					return parsed;
				}
			} catch { }
		}
		// Expression path: evaluate via Python runtime so len(...), indexing, arithmetic, f-strings, dicts, lists, etc.
		// produce their exact native data type.
		const pyCode = `OUTPUT = (${pyExpr})\n`;
		const pyRes = await this.executePythonScript(workspaceUri, workingDirUri, 'python3', pyCode, contextVariables, undefined, undefined, { ai });
		if (!pyRes.success || pyRes.exitCode !== 0) {
			const errDetail = (pyRes.error || pyRes.output || 'Failed to evaluate display expression').trim();
			throw new Error(errDetail);
		}
		return pyRes.result !== undefined ? pyRes.result : null;
	}

	/**
	 * 4. getPrimitivesCatalog:
	 * Returns full catalog of Base Primitives and Reusable Classes with execution capabilities.
	 */
	async getPrimitivesCatalog(workspaceUri?: string | URI): Promise<IPrimitiveCatalogItem[]> {
		// Base components are generated from the component registry (CI-30)
		const baseCatalog: IPrimitiveCatalogItem[] = buildPrimitivesCatalog();

		// Include Reusable Classes (Composite Components) if available
		try {
			const wsUri = workspaceUri ? this._toUri(workspaceUri) : undefined;
			const classes = await this.customModulesService.getCompositeComponents(wsUri);
			for (const c of classes) {
				baseCatalog.push({
					type: `class_${c.id}`,
					label: c.name,
					icon: 'extensions',
					category: 'composite',
					description: `Reusable Class component: encapsulates ${c.fields?.length || 0} subfields.`,
					executionBehavior: 'Resolves all encapsulated subfields and exposes them as a nested object namespace.',
					supportedOutputs: ['object with subfield properties']
				});
			}
		} catch {
			// ignore class lookup errors
		}

		return baseCatalog;
	}

	async createTickets(options: ITicketCreateOptions): Promise<ITicketCreateResult> {
		return this.createTicket(options);
	}

	async CREATE_TICKETS(options: ITicketCreateOptions): Promise<ITicketCreateResult> {
		return this.createTicket(options);
	}

	async GET_TICKET(workspaceUri: string | URI, ticketIdOrPath: unknown): Promise<ITicketGetResult>;
	async GET_TICKET(workspaceUri: string | URI, ticketIdOrPath: unknown, field: string | undefined): Promise<unknown>;
	async GET_TICKET(workspaceUri: string | URI, ticketIdOrPath: unknown, field?: string): Promise<unknown> {
		return this.getTicket(workspaceUri, ticketIdOrPath, field);
	}

	async getTicketForPython(workspaceUri: string | URI, target: unknown, field?: unknown): Promise<unknown> {
		if (isMissingTicketArgument(target)) {
			throw new Error('GET_TICKET: give the ticket: its ID, name or path, e.g. GET_TICKET("DEMO-0003").');
		}
		const res = await this.getTicket(workspaceUri, target);
		if (!res.success) {
			throw new Error(res.error || `Ticket '${String(target)}' not found.`);
		}
		const fieldName = field === undefined || field === null ? '' : String(field).trim();
		if (!fieldName) {
			return res;
		}
		const picked = pickTicketField(res as unknown as Record<string, unknown>, fieldName);
		if (!picked.found) {
			throw new Error(unknownTicketFieldError(res.ticketId, fieldName, picked.available));
		}
		return picked.value ?? null;
	}

	async getTicketsForPython(workspaceUri: string | URI, query: Record<string, unknown>): Promise<unknown[]> {
		const text = (v: unknown) => v === undefined || v === null ? '' : String(v).trim();
		const filters: Record<string, unknown> = {};
		const ticketType = text(query.ticket_type ?? query.ticketType);
		if (ticketType) { filters.ticket_type = ticketType; }
		for (const k of ['status', 'title', 'path'] as const) {
			if (text(query[k])) { filters[k] = text(query[k]); }
		}
		if (Object.keys(filters).length === 0) {
			throw new Error(`GET_TICKETS: ${GET_TICKETS_NO_FILTER_ERROR}`);
		}
		if (query.limit !== undefined && query.limit !== null && query.limit !== '') {
			const limit = Number(query.limit);
			if (!Number.isFinite(limit) || limit < 1) {
				throw new Error(`GET_TICKETS: 'limit' must be a number of 1 or more, got '${String(query.limit)}'.`);
			}
			filters.limit = Math.floor(limit);
		}
		const res = await this.getTickets(workspaceUri, filters);
		const list = (Array.isArray(res) ? res : []) as Record<string, unknown>[];
		const fieldName = text(query.field);
		return fieldName ? list.map(t => ticketFieldItem(t, fieldName)) : list;
	}

	async getOutputsForPython(workspaceUri: string | URI, target: unknown, field?: unknown): Promise<unknown> {
		if (isMissingTicketArgument(target)) {
			throw new Error('GET_OUTPUTS: give the ticket: its ID, name or path, e.g. GET_OUTPUTS("DEMO-0003").');
		}
		const fieldName = field === undefined || field === null ? undefined : (String(field).trim() || undefined);
		const res = await this.getTicket(workspaceUri, target);
		if (res.success) {
			return this.getOutputs(workspaceUri, res.entityUri, fieldName);
		}
		// a ticket object that was never saved as a folder: its own values
		if (isWorkflowRecord(target) && (target.customMetadata || target.fields)) {
			return this.getOutputs(workspaceUri, target, fieldName);
		}
		throw new Error(res.error || `Ticket '${String(target)}' not found.`);
	}

	async createTicketForPython(options: ITicketCreateOptions): Promise<ITicketCreateResult> {
		const missing = [!String(options.ticketType ?? '').trim() ? 'ticket_type' : '', !String(options.title ?? '').trim() ? 'title' : ''].filter(Boolean);
		if (missing.length > 0) {
			throw new Error(`CREATE_TICKETS: ${missing.map(m => `'${m}'`).join(' and ')} ${missing.length > 1 ? 'are' : 'is'} required, e.g. CREATE_TICKETS("task", "Prepare test data"). Nothing was created.`);
		}
		const res = await this.createTicket(options);
		if (!res.success) {
			throw new Error(res.error || `Could not create ticket '${options.title}'.`);
		}
		return res;
	}

	async getTickets(workspaceUri: string | URI, querySpecOrTarget: unknown, field?: string): Promise<unknown> {
		if (typeof querySpecOrTarget === 'string') {
			return this.getTicket(workspaceUri, querySpecOrTarget, field);
		}
		// Non-object targets carry no query fields (their property reads were all `undefined`)
		const spec: Record<string, unknown> = isWorkflowRecord(querySpecOrTarget) ? querySpecOrTarget : {};
		const hasQueryFilters = spec.ticket_type !== undefined || spec.ticketType !== undefined ||
			spec.status !== undefined || spec.title !== undefined || spec.field !== undefined ||
			spec.path !== undefined || spec.limit !== undefined ||
			spec.wfTicketType !== undefined || spec.wfTicketStatus !== undefined || spec.wfTicketTitle !== undefined || spec.wfTicketPath !== undefined;
		if (!hasQueryFilters && (spec.ticketId || spec.ticket_id || spec.id || spec.ticketName || spec.ticket_name)) {
			return this.getTicket(workspaceUri, spec, field || spec.field as string | undefined);
		}

		const targetType = String(spec.ticket_type || spec.ticketType || spec.wfTicketType || '').trim().toLowerCase();
		const targetStatus = String(spec.status || spec.wfTicketStatus || '').trim().toLowerCase();
		const targetTitle = String(spec.title || spec.wfTicketTitle || '').trim().toLowerCase();
		const targetField = String(field || spec.field || spec.wfTicketField || '').trim();
		const rawPath = String(spec.path || spec.wfTicketPath || '').trim();
		let pathRoot: string | undefined;
		if (rawPath && rawPath !== '.') {
			const wsRoot = typeof workspaceUri === 'string' ? (workspaceUri.includes('://') ? URI.parse(workspaceUri) : URI.file(workspaceUri)) : workspaceUri;
			pathRoot = (rawPath.startsWith('/') ? URI.file(rawPath) : URI.joinPath(wsRoot, rawPath)).path.replace(/\/+$/, '');
		}
		const limitNum = Number(spec.limit);
		const limit = Number.isFinite(limitNum) && limitNum > 0 ? Math.floor(limitNum) : undefined;

		const allSnapshots = this.entityPersistenceService.getAllSnapshots();
		const matchedSnapshots = allSnapshots.filter(s => {
			if (pathRoot) {
				let sPath = '';
				try { sPath = URI.parse(s.entityUri).path; } catch { sPath = String(s.entityUri || ''); }
				if (sPath !== pathRoot && !sPath.startsWith(pathRoot + '/')) { return false; }
			}
			if (targetType) {
				const sType = String(s.entityType || '').trim().toLowerCase();
				// "sub_workflow", "Sub-Workflow" and "subworkflow" all mean the Sub-Workflow ticket type
				const typeMatches = isSubWorkflowTicketType(targetType) ? isSubWorkflowTicketType(sType) : sType === targetType;
				if (!typeMatches) { return false; }
			}
			if (targetStatus) {
				const sStatus = String(s.status || '').trim().toLowerCase();
				if (sStatus !== targetStatus) { return false; }
			}
			if (targetTitle) {
				const sTitle = String(s.title || '').trim().toLowerCase();
				const sName = String(s.entityName || '').trim().toLowerCase();
				if (!sTitle.includes(targetTitle) && !sName.includes(targetTitle)) { return false; }
			}
			return true;
		});

		// CI-136: the snapshot cache only holds the tickets the app has already loaded (opened, run, ...). Every other
		// ticket of the open workspaces comes from the workspace ticket index (the one "Go to Ticket" uses), read from its
		// files, so a search finds every ticket GET_TICKET can find.
		const folderKey = (u: string) => u.replace(/\/(\.agents\/)?(ticket|README)\.md$/i, '').replace(/\/+$/, '').toLowerCase();
		const knownFolders = new Set(allSnapshots.map(s => folderKey(String(s.entityUri || ''))));
		try {
			const index = limit && matchedSnapshots.length >= limit ? { entries: [] } : await this.workspacesExplorerService.getTicketSearchIndex();
			for (const e of index.entries) {
				const uriStr = e.resource.toString();
				if (knownFolders.has(folderKey(uriStr))) { continue; }
				knownFolders.add(folderKey(uriStr));
				if (pathRoot) {
					const ePath = e.resource.path.replace(/\/+$/, '');
					if (ePath !== pathRoot && !ePath.startsWith(pathRoot + '/')) { continue; }
				}
				// the index's own values first (cheap); a value it does not have is read from the ticket's files below
				if (targetStatus && e.status !== undefined && String(e.status).trim().toLowerCase() !== targetStatus) { continue; }
				if (targetType && e.type !== undefined && !(isSubWorkflowTicketType(targetType) ? isSubWorkflowTicketType(String(e.type)) : String(e.type).trim().toLowerCase() === targetType)) { continue; }
				const titleHit = (t: string | undefined) => String(t || '').toLowerCase().includes(targetTitle) || resourceBasename(e.resource).toLowerCase().includes(targetTitle);
				if (targetTitle && e.title && !titleHit(e.title)) { continue; }
				const full = await this.getTicket(workspaceUri, uriStr);
				if (!full.success) { continue; }
				if (targetStatus && String(full.status || '').trim().toLowerCase() !== targetStatus) { continue; }
				if (targetTitle && !titleHit(full.title)) { continue; }
				if (targetType) {
					const sType = String(full.ticketType || '').trim().toLowerCase();
					if (!(isSubWorkflowTicketType(targetType) ? isSubWorkflowTicketType(sType) : sType === targetType)) { continue; }
				}
				const fromIndex: Pick<IBaseEntitySnapshot, 'entityUri' | 'entityName' | 'ticketId' | 'title' | 'status' | 'priority' | 'customMetadata'> & { entityType: string } = {
					entityUri: full.entityUri, entityName: full.ticketName, ticketId: full.ticketId, entityType: full.ticketType,
					title: full.title, status: full.status, priority: full.priority, customMetadata: full.customMetadata
				};
				matchedSnapshots.push(fromIndex as IBaseEntitySnapshot);
				if (limit && matchedSnapshots.length >= limit) { break; }
			}
		} catch (err) {
			this.logService.warn('[TicketWorkflowRuntime] GET_TICKETS could not read the workspace ticket index:', err);
		}

		const results: unknown[] = [];
		for (const s of (limit ? matchedSnapshots.slice(0, limit) : matchedSnapshots)) {
			const itemCustomMetadata = s.customMetadata || {};
			const item: Record<string, unknown> = {
				success: true,
				ticketId: s.ticketId || s.entityCode || s.entityName,
				ticketName: s.entityName,
				ticketType: s.entityType,
				title: s.title || '',
				status: s.status || '',
				priority: s.priority || '',
				entityUri: s.entityUri,
				customMetadata: itemCustomMetadata
			};
			if (isSubWorkflowTicketType(s.entityType)) {
				// Short inputs / outputs summary; GET_TICKET(id) returns the full contract
				const summary = await this._getSubWorkflowTicketSummary(s.entityUri, s.ticketId || s.entityName, itemCustomMetadata);
				if (summary) {
					item.subWorkflow = summary;
				}
			}
			if (targetField) {
				if (hasWorkflowProperty(item, targetField)) {
					results.push(item[targetField]);
				} else if (itemCustomMetadata && hasWorkflowProperty(itemCustomMetadata, targetField)) {
					results.push(itemCustomMetadata[targetField]);
				} else {
					const lowerField = targetField.toLowerCase();
					let foundVal: unknown = undefined;
					for (const [k, v] of Object.entries(itemCustomMetadata || {})) {
						if (k.toLowerCase() === lowerField) {
							foundVal = v;
							break;
						}
					}
					results.push(foundVal);
				}
			} else {
				results.push(item);
			}
		}
		return results;
	}

	/**
	 * CREATE_TICKETS / create_tickets / Python with ticket_type "sub_workflow": the same creation path as encapsulation
	 * (createResourceUnderWorkspace). The target must be inside a workflow folder; the optional definition comes from
	 * params.definition (object or JSON), or from params with nodes / links / inputs / outputs keys.
	 */
	private async _createSubWorkflowTicket(options: ITicketCreateOptions, parentFolderUri: URI, title: string): Promise<ITicketCreateResult> {
		const params: Record<string, unknown> = { ...(options.parameters || {}), ...(options.fieldValues || {}) };
		const definition = params.definition !== undefined
			? params.definition
			: ((params.nodes !== undefined || params.links !== undefined || params.inputs !== undefined || params.outputs !== undefined) ? params : undefined);
		const result = await this.workspacesExplorerService.createResourceUnderWorkspace({
			type: SUB_WORKFLOW_TICKET_TYPE,
			targetParentUri: parentFolderUri,
			name: (options.folderName || options.name || '').trim(),
			title: options.title?.trim() || undefined,
			description: options.description,
			status: options.status,
			priority: options.priority,
			subWorkflowDefinition: definition,
			createdBy: options.createdBy ?? 'Workflow'
		});
		if (result.alreadyExists) {
			throw new Error(`Ticket folder ${result.uri.fsPath} already exists. Cannot create duplicate ticket with the same name.`);
		}
		const ticketId = this.entityPersistenceService.getSnapshot(result.uri)?.ticketId || result.uri.path.split('/').filter(Boolean).pop() || '';
		const def = await this._readSubWorkflowDefinition(result.uri, ticketId);
		return {
			success: true,
			ticketId: def?.id || ticketId,
			ticketName: result.uri.path.split('/').filter(Boolean).pop() || ticketId,
			ticketType: SUB_WORKFLOW_TICKET_TYPE,
			title: def?.name || title,
			status: options.status || 'Todo',
			entityUri: result.uri.toString(),
			targetFolder: result.uri.fsPath,
			parameters: params,
			fields: def ? buildSubWorkflowTicketMetadata(def) : {},
			isHandle: true
		};
	}

	/** Reads the definition file of a Sub-Workflow ticket; `undefined` when it is missing or invalid. */
	private async _readSubWorkflowDefinition(ticketUri: URI, ticketId: string): Promise<ISubWorkflowDefinition | undefined> {
		try {
			const fileUri = getSubWorkflowDefinitionUri(ticketUri);
			if (!await this.fileService.exists(fileUri)) {
				return undefined;
			}
			return parseSubWorkflowDefinition((await this.fileService.readFile(fileUri)).value.toString(), ticketId);
		} catch {
			return undefined;
		}
	}

	/** The GET_TICKETS summary of a Sub-Workflow ticket: from its definition file, else from its ticket metadata. */
	private async _getSubWorkflowTicketSummary(entityUri: string, ticketId: string, metadata: Record<string, string>): Promise<ISubWorkflowTicketSummary | undefined> {
		let def: ISubWorkflowDefinition | undefined;
		try {
			def = await this._readSubWorkflowDefinition(URI.parse(entityUri), ticketId);
		} catch {
			def = undefined;
		}
		return def ? buildSubWorkflowTicketSummary(def) : subWorkflowSummaryFromMetadata(metadata);
	}

	/** Builds the GET_TICKETS filter object from a `get_tickets` component, interpolating `{var}` placeholders. */
	private _buildGetTicketsQuery(field: ICustomField, contextVariables: Record<string, unknown>): Record<string, string> {
		const query: Record<string, string> = {};
		const put = (key: string, raw: string | undefined) => {
			const v = raw ? this._interpolateVariables(raw, contextVariables).trim() : '';
			if (v) { query[key] = v; }
		};
		put('ticket_type', field.wfTicketType);
		put('status', field.wfTicketStatus);
		put('title', field.wfTicketTitle);
		put('path', field.wfTicketPath);
		put('field', field.wfTicketField);
		return query;
	}

	async GET_TICKETS(workspaceUri: string | URI, querySpecOrTarget: unknown, field?: string): Promise<unknown> {
		return this.getTickets(workspaceUri, querySpecOrTarget, field);
	}

	async runTickets(options: ITicketRunOptions): Promise<ITicketRunResult> {
		return this.runTicket(options);
	}

	async RUN_TICKETS(options: ITicketRunOptions): Promise<ITicketRunResult> {
		return this.runTicket(options);
	}

	async GET_PRIMITIVES_CATALOG(workspaceUri?: string | URI): Promise<IPrimitiveCatalogItem[]> {
		return this.getPrimitivesCatalog(workspaceUri);
	}

	// -------------------------------------------------------------
	// Private Helper Functions
	// -------------------------------------------------------------


	private _toUri(u: string | URI): URI {
		if (typeof u === 'string') {
			return u.startsWith('file://') ? URI.parse(u) : URI.file(u);
		}
		return u;
	}

	/**
	 * Subtitles of an MP3 / MP4 Player with subtitles enabled, for a ticket run (CI-46). The saved subtitles are used
	 * when they belong to the current file (name / path and size, see `matchSubtitleDocument`); otherwise they are
	 * extracted now with the component's settings (same pipeline, limits and messages as the card) and saved as the
	 * ticket's `attachments/subtitles_<field>.json`. Extraction runs in this renderer (Web Audio decode). Throws a
	 * user-facing error when the extraction fails or is refused; `doc` is undefined when no media file is set.
	 */
	private async _ensureMediaSubtitles(
		ticketUri: URI,
		fieldLabel: string,
		field: ICustomField,
		mediaPath: string,
		mediaName: string,
		storedValue: Record<string, unknown> | undefined,
		isCancelled: () => boolean,
		onMessage: (message: string) => void
	): Promise<{ doc?: ISubtitleDocument; subtitlesFile?: string; extracted: boolean; log: string }> {
		const prefix = `MP3 / MP4 Player '${fieldLabel}'`;
		const mediaUri = resolveMediaUri(mediaPath, ticketUri);
		if (!mediaUri) {
			return { extracted: false, log: 'Subtitles: no media file is set, nothing to extract.' };
		}
		const name = mediaName || mediaUri.path.split('/').pop() || 'media';
		let sizeBytes: number | undefined;
		try {
			sizeBytes = (await this.fileService.stat(mediaUri)).size;
		} catch {
			// a missing file is reported by the extraction below when it is needed
		}
		const storedRel = typeof storedValue?.subtitlesFile === 'string' ? storedValue.subtitlesFile : '';
		let stored: ISubtitleDocument | undefined;
		try {
			stored = await readMediaSubtitleDocument(this.fileService, ticketUri, storedRel);
		} catch {
			stored = undefined;
		}
		let why = 'no subtitles were saved for this file';
		if (stored && stored.segments.length > 0) {
			const match = matchSubtitleDocument(stored, { name, path: mediaUri.fsPath, sizeBytes });
			if (match === 'current') {
				return { doc: stored, subtitlesFile: storedRel, extracted: false, log: `Subtitles: using the saved ${storedRel} (${stored.segments.length} lines, ${stored.model || stored.provider}); no model call.` };
			}
			why = match === 'changed' ? `"${name}" changed since its subtitles were extracted` : `the saved subtitles belong to "${stored.mediaName}"`;
		}

		const voiceModelService = this.instantiationService.invokeFunction(accessor => {
			try { return accessor.get(IVoiceModelService); } catch { return undefined; }
		});
		if (!voiceModelService) {
			throw new Error(`${prefix}: cannot extract subtitles, the voice model service is unavailable.`);
		}
		const config = resolveMediaSubtitlesConfig(field);
		const cts = new CancellationTokenSource();
		const controller = new AbortController();
		controller.signal.addEventListener('abort', () => cts.cancel(), { once: true });
		this._activeAbortControllers.add(controller);
		this.logService.info(`[TicketWorkflowRuntime] ${prefix}: extracting subtitles of "${name}" (${why}).`);
		onMessage(`Extracting subtitles of "${name}"...`);
		try {
			const doc = await extractMediaSubtitleDocument(voiceModelService, this.fileService, { name, path: mediaUri.toString() }, config, ticketUri, (pct, message) => {
				if (isCancelled()) {
					cts.cancel();
				}
				onMessage(`Subtitles ${Math.round(pct)}%: ${message}`);
			}, cts.token);
			// Saved even when Stop was pressed meanwhile: it is a paid result
			const rel = await writeMediaSubtitleDocument(this.fileService, ticketUri, fieldLabel, doc);
			return { doc, subtitlesFile: rel, extracted: true, log: `Subtitles: extracted ${doc.segments.length} lines from "${name}" with ${doc.model || doc.provider} (${why}); saved as ${rel}.` };
		} catch (err) {
			if (isCancellationError(err) || cts.token.isCancellationRequested || isCancelled()) {
				throw new Error('Ticket execution cancelled by Stop request');
			}
			throw new Error(`${prefix}: subtitle extraction failed. ${(err as Error)?.message || String(err)}`);
		} finally {
			this._activeAbortControllers.delete(controller);
			cts.dispose();
		}
	}

	private _cleanKey(k: string): string {
		return k.replace(/[^a-zA-Z0-9_]/g, '_').toLowerCase();
	}

	/** The items a Dynamic List publishes; a stored value that is not a JSON array of items fails the step. */
	private _resolveDynamicListItems(field: ICustomField, fieldLabel: string, rawValue: unknown): unknown[] {
		const res = buildDynamicListContextValue(rawValue, field.itemFields);
		if (!res.ok) {
			throw new Error(`Dynamic List '${fieldLabel}': ${res.error}.`);
		}
		return res.items;
	}

	/**
	 * Publishes a Dynamic List's items like a Data Table publishes its rows: the array under the label (and its
	 * clean key) plus `<name>.json` with the JSON text. The caller's common output step adds the array under the
	 * variable name and the field id.
	 */
	private _publishDynamicListContext(contextVariables: Record<string, unknown>, field: ICustomField, fieldLabel: string, items: unknown[]): void {
		const json = JSON.stringify(items);
		const outVarName = (field.outputVariableName || '').trim() || generateSmartPythonVarName(fieldLabel, field.type);
		contextVariables[fieldLabel] = items;
		contextVariables[this._cleanKey(fieldLabel)] = items;
		for (const name of new Set([fieldLabel, this._cleanKey(fieldLabel), outVarName])) {
			if (name) {
				contextVariables[`${name}.json`] = json;
			}
		}
	}

	/**
	 * CI-159: a Create Tickets card fills the new ticket's Inputs from this run's own variables of the same names: only
	 * the Inputs the new ticket's template declares WITHOUT a default (a template default is an intended value, never
	 * replaced), only those the card's params do not give (see inputsFromRunContext).
	 * Adds them to `params` (the creation then writes them into the Inputs card like any param); returns their names.
	 */
	private async _fillNewTicketInputsFromRun(workspace: URI, ticketType: string, params: Record<string, unknown>, contextVariables: Record<string, unknown>): Promise<string[]> {
		try {
			const template = this._findMatchingCustomModule(await this.customModulesService.getCustomModules(workspace), ticketType);
			const fromRun = inputsFromRunContext(inputNamesOf(template?.fields, { withoutDefault: true }), params, contextVariables);
			Object.assign(params, fromRun);
			const names = Object.keys(fromRun);
			if (names.length) {
				this.logService.info(`[TicketWorkflowRuntime] Create Tickets: Inputs of the new '${ticketType}' ticket filled from this run's variables: ${names.join(', ')}`);
			}
			return names;
		} catch (err) {
			this.logService.warn('[TicketWorkflowRuntime] could not read the new ticket\'s Inputs', err);
			return [];
		}
	}

	private _findMatchingCustomModule(modules: ICustomModule[], typeStr: string): ICustomModule | undefined {
		const raw = (typeStr || '').trim();
		if (!raw || !Array.isArray(modules) || modules.length === 0) {
			return undefined;
		}
		const lower = raw.toLowerCase();
		const exact = modules.find(m =>
			(m.id || '').toLowerCase() === lower ||
			(m.name || '').toLowerCase() === lower
		);
		if (exact) {
			return exact;
		}
		const norm = lower.replace(/[-_\s]+/g, '_');
		return modules.find(m =>
			(m.id || '').trim().toLowerCase().replace(/[-_\s]+/g, '_') === norm ||
			(m.name || '').trim().toLowerCase().replace(/[-_\s]+/g, '_') === norm
		);
	}

	private _formatTablePayloadAsMarkdown(columns: ITableColumnDefinition[] | undefined, rows: Record<string, unknown>[]): string {
		const colNames = (Array.isArray(columns) && columns.length > 0)
			? columns.map(c => c.name || c.id)
			: (rows.length > 0 && isWorkflowRecord(rows[0]) ? Object.keys(rows[0]) : []);
		if (colNames.length === 0) {
			return JSON.stringify(rows, null, 2);
		}
		const headerLine = `| ${colNames.join(' | ')} |`;
		const dividerLine = `| ${colNames.map(() => '---').join(' | ')} |`;
		const bodyLines = rows.map(row => {
			const cells = colNames.map(col => {
				const val = isWorkflowRecord(row) ? row[col] : '';
				return val === undefined || val === null ? '' : String(val).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
			});
			return `| ${cells.join(' | ')} |`;
		});
		return [headerLine, dividerLine, ...bodyLines].join('\n');
	}

	private _getCleanPrimitiveContent(rawVal: unknown): string {
		if (rawVal === undefined || rawVal === null) { return ''; }
		if (typeof rawVal === 'boolean' || typeof rawVal === 'number') { return String(rawVal); }
		if (Array.isArray(rawVal)) {
			if (rawVal.length > 0) {
				return JSON.stringify(rawVal, null, 2);
			}
			const arraySqlOutput: unknown = Reflect.get(rawVal, 'sqlOutput');
			if (arraySqlOutput && typeof arraySqlOutput === 'string' && arraySqlOutput.trim() !== '') {
				return arraySqlOutput.trim();
			}
			return JSON.stringify(rawVal, null, 2);
		}
		if (typeof rawVal === 'string') {
			const trimmed = rawVal.trim();
			if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
				try {
					const parsed = JSON.parse(trimmed);
					if (Array.isArray(parsed.rows) || typeof parsed.sqlOutput === 'string') {
						if (Array.isArray(parsed.rows) && parsed.rows.length > 0) {
							return JSON.stringify(parsed.rows, null, 2);
						}
						if (typeof parsed.sqlOutput === 'string' && parsed.sqlOutput.trim() !== '') {
							return parsed.sqlOutput.trim();
						}
						return this._formatTablePayloadAsMarkdown(parsed.columns, parsed.rows || []);
					}
					// CI-140: an AI Agent value: its last answer
					if (typeof parsed.stopReason === 'string' && Array.isArray(parsed.trace)) {
						return parsed.output !== null && typeof parsed.output === 'object' ? JSON.stringify(parsed.output) : String(parsed.output ?? '');
					}
					if (parsed.content !== undefined && String(parsed.content).trim() !== '') { return String(parsed.content); }
					if (parsed.result !== undefined && parsed.result !== null && (typeof parsed.result !== 'string' || parsed.result.trim() !== '')) {
						return typeof parsed.result === 'object' ? JSON.stringify(parsed.result) : String(parsed.result).trim();
					}
					if (isHttpTicketValue(parsed)) {
						return httpTicketValueOutputText(parsed);
					}
					if (isSshTicketValue(parsed)) {
						return sshTicketValueOutputText(parsed);
					}
					if (isGitTicketValue(parsed)) {
						return gitTicketValueOutputText(parsed);
					}
					if (isShellTicketValue(parsed)) {
						return shellTicketValueOutputText(parsed);
					}
					if (parsed.output !== undefined && !Array.isArray(parsed.output)) { return String(parsed.output); }
					if (parsed.url !== undefined && parsed.content === undefined) { return String(parsed.url); }
				} catch { }
			}
			return rawVal;
		}
		if (isWorkflowRecord(rawVal)) { // (null was handled above)
			if (Array.isArray(rawVal.rows) || typeof rawVal.sqlOutput === 'string') {
				if (Array.isArray(rawVal.rows) && rawVal.rows.length > 0) {
					return JSON.stringify(rawVal.rows, null, 2);
				}
				if (typeof rawVal.sqlOutput === 'string' && rawVal.sqlOutput.trim() !== '') {
					return rawVal.sqlOutput.trim();
				}
				return this._formatTablePayloadAsMarkdown(rawVal.columns as ITableColumnDefinition[] | undefined, (rawVal.rows || []) as Record<string, unknown>[]);
			}
			if (rawVal.content !== undefined && String(rawVal.content).trim() !== '') { return String(rawVal.content); }
			if (rawVal.result !== undefined && rawVal.result !== null && (typeof rawVal.result !== 'string' || rawVal.result.trim() !== '')) {
				return typeof rawVal.result === 'object' ? JSON.stringify(rawVal.result) : String(rawVal.result).trim();
			}
			if (isHttpTicketValue(rawVal)) {
				return httpTicketValueOutputText(rawVal);
			}
			if (isSshTicketValue(rawVal)) {
				return sshTicketValueOutputText(rawVal);
			}
			if (isGitTicketValue(rawVal)) {
				return gitTicketValueOutputText(rawVal);
			}
			if (isShellTicketValue(rawVal)) {
				return shellTicketValueOutputText(rawVal);
			}
			if (rawVal.output !== undefined && !Array.isArray(rawVal.output)) { return String(rawVal.output); }
			return JSON.stringify(rawVal, null, 2);
		}
		return String(rawVal);
	}

	private _resolveSshCommandsForExecution(rawCommands: ReadonlyArray<string>, context: Record<string, unknown>): string[] {
		const resolvedList: string[] = [];
		const lookupContextRaw = (key: string): unknown => {
			const trimmed = key.trim();
			if (context[trimmed] !== undefined) { return context[trimmed]; }
			const clean = this._cleanKey(trimmed);
			if (context[clean] !== undefined) { return context[clean]; }
			const lower = trimmed.toLowerCase();
			for (const [ck, cv] of Object.entries(context)) {
				if (ck.toLowerCase() === lower && cv !== undefined) {
					return cv;
				}
			}
			return undefined;
		};

		for (const rawEntry of (rawCommands || [])) {
			const rawStr = String(rawEntry ?? '').trim();
			if (!rawStr) {
				continue;
			}
			const pureVarMatch = rawStr.match(/^@?\{\{?([^{}]+)\}?\}/);
			if (pureVarMatch && pureVarMatch[0] === rawStr) {
				const rawVal = lookupContextRaw(pureVarMatch[1]);
				if (Array.isArray(rawVal)) {
					for (const item of rawVal) {
						const cleaned = cleanInterpolatedSshCommand(this._interpolateVariables(String(item ?? ''), context));
						if (cleaned) {
							resolvedList.push(cleaned);
						}
					}
					continue;
				}
				if (typeof rawVal === 'string' && rawVal.trim().startsWith('[') && rawVal.trim().endsWith(']')) {
					try {
						const parsedArr = JSON.parse(rawVal.trim());
						if (Array.isArray(parsedArr)) {
							for (const item of parsedArr) {
								const cleaned = cleanInterpolatedSshCommand(this._interpolateVariables(String(item ?? ''), context));
								if (cleaned) {
									resolvedList.push(cleaned);
								}
							}
							continue;
						}
					} catch { }
				}
			}
			const interpolated = cleanInterpolatedSshCommand(this._interpolateVariables(rawStr, context));
			if (interpolated) {
				resolvedList.push(interpolated);
			}
		}
		return resolvedList;
	}

	/** Refuses to send an AI prompt that still contains unresolved `{variable}` placeholders. */
	private _assertPromptVariablesResolved(promptLabel: string, rawPrompt: string, interpolatedPrompt: string): void {
		const missing = findUnresolvedTemplateVariables(rawPrompt, interpolatedPrompt);
		if (missing.length > 0) {
			throw new Error(`AI Prompt '${promptLabel}' was not sent: no value found for ${missing.map(v => `{${v}}`).join(', ')}. Run the upstream node that produces ${missing.length > 1 ? 'these variables' : 'this variable'} first, or fix the variable name.`);
		}
	}

	/** CI-298: the user's Speech Model, for a card or step without a model of its own. */
	private speechModel(): ISpeechModelReference | undefined {
		return this.instantiationService.invokeFunction(accessor => {
			try { return accessor.get(IAgentCredentialService).getSpeechModel(); } catch { return undefined; }
		});
	}

	/**
	 * Fills {variables} into `text`. CI-209 (only the AI Agent card's goal / rules): `options.forAi` changes each value
	 * filled in (secrets masked, long values cut), and a name with characters other than A-Z / 0-9 / _ (a card title
	 * with non-English letters, e.g. Chinese) is only matched by the same name (case and runs of white space ignored), never by
	 * its `_cleanKey` (which turns every such character into _ and so mixes up titles of the same length).
	 */
	private _interpolateVariables(text: string, context: Record<string, unknown>, options?: { readonly forAi?: (value: string) => string }): string {
		if (!text) { return ''; }
		const forAi = options?.forAi;

		// A large-variable reference that was never loaded back is not the variable's value: treat it as missing
		// so the placeholder stays visible (and is reported) instead of sending the reference JSON as content.
		const usable = (v: unknown): unknown => (isWorkflowRecord(v) && v.__anyagentVarRef__ === true) ? undefined : v;
		const titleKey = (k: string) => k.trim().replace(/\s+/g, ' ').toLowerCase();
		const findInContext = (k: string): unknown => {
			if (!k) { return undefined; }
			const tk = k.trim();
			if (usable(context[tk]) !== undefined) { return context[tk]; }
			if (forAi && /[^\x00-\x7f]/.test(tk)) {
				const want = titleKey(tk);
				for (const [ck, cv] of Object.entries(context)) {
					if (titleKey(ck) === want && usable(cv) !== undefined) { return cv; }
				}
				return undefined;
			}
			const clean = this._cleanKey(tk);
			if (usable(context[clean]) !== undefined) { return context[clean]; }
			const lower = tk.toLowerCase();
			for (const [ck, cv] of Object.entries(context)) {
				if (ck.toLowerCase() === lower || this._cleanKey(ck) === clean) {
					if (usable(cv) !== undefined) { return cv; }
				}
			}
			if (forAi) {
				const want = titleKey(tk);
				for (const [ck, cv] of Object.entries(context)) {
					if (titleKey(ck) === want && usable(cv) !== undefined) { return cv; }
				}
			}
			return undefined;
		};

		const resolveVal = (key: string): string | undefined => {
			const trimmedKey = key.trim();
			if (!trimmedKey) { return undefined; }

			// 1. Direct match on full key (e.g. {job_id} or {Title})
			const directVal = findInContext(trimmedKey);
			if (directVal !== undefined) {
				return this._getCleanPrimitiveContent(directVal);
			}

			// 2. Property / Bracket / Dot access (e.g. api_json["job_id"], API/JSON["job_id"], api_json.job_id, api_json['job_id'], api_json.data["job_id"], etc.)
			const normalizedKey = trimmedKey.replace(/\\"/g, '"').replace(/\\'/g, '\'');
			const hasBracket = normalizedKey.includes('[');
			const hasDot = normalizedKey.includes('.');

			if (hasBracket || hasDot) {
				let rootCandidate = '';
				const segments: string[] = [];

				if (hasBracket) {
					const firstBracketIdx = normalizedKey.indexOf('[');
					rootCandidate = normalizedKey.substring(0, firstBracketIdx).trim();
					const accessorPart = normalizedKey.substring(firstBracketIdx);

					const accessorRegex = /\[\s*(?:"([^"]*)"|'([^']*)'|([a-zA-Z0-9_\-]+))\s*\]|\.\s*([a-zA-Z0-9_\-]+)/g;
					let m: RegExpExecArray | null;
					while ((m = accessorRegex.exec(accessorPart)) !== null) {
						const seg = m[1] ?? m[2] ?? m[3] ?? m[4];
						if (seg !== undefined) {
							segments.push(seg);
						}
					}
				} else {
					const dotParts = normalizedKey.split('.');
					let matchedRoot = '';
					let matchedIndex = -1;
					for (let i = dotParts.length - 1; i >= 1; i--) {
						const candidate = dotParts.slice(0, i).join('.').trim();
						if (findInContext(candidate) !== undefined) {
							matchedRoot = candidate;
							matchedIndex = i;
							break;
						}
					}
					if (matchedIndex > 0) {
						rootCandidate = matchedRoot;
						for (let i = matchedIndex; i < dotParts.length; i++) {
							segments.push(dotParts[i].trim());
						}
					} else {
						rootCandidate = dotParts[0].trim();
						for (let i = 1; i < dotParts.length; i++) {
							segments.push(dotParts[i].trim());
						}
					}
				}

				let rootObj = findInContext(rootCandidate);

				if (rootObj === undefined && rootCandidate.includes('.')) {
					const parts = rootCandidate.split('.');
					rootObj = findInContext(parts[0].trim());
					if (rootObj !== undefined) {
						const extraSegs = parts.slice(1).map(p => p.trim());
						segments.unshift(...extraSegs);
					}
				}

				if (rootObj !== undefined && segments.length > 0) {
					let cur: unknown = rootObj;
					for (const seg of segments) {
						if (cur === undefined || cur === null) { break; }

						// If cur is a string (e.g. JSON string output from AI prompt, python or http), try parsing as JSON
						if (typeof cur === 'string') {
							let s = cur.trim();
							if (s.startsWith('```')) {
								s = s.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
							}
							if ((s.startsWith('{') && s.endsWith('}')) || (s.startsWith('[') && s.endsWith(']'))) {
								try {
									cur = JSON.parse(s);
								} catch { }
							}
						}

						// (`cur` is never null here: null is handled at the top of the loop and JSON.parse only ran on '{...}' / '[...]')
						if (!isWorkflowRecord(cur)) {
							cur = undefined;
							break;
						}

						if (Array.isArray(cur)) {
							const idx = parseInt(seg, 10);
							if (!isNaN(idx) && idx >= 0 && idx < cur.length) {
								cur = cur[idx];
							} else {
								cur = undefined;
								break;
							}
						} else {
							if (hasWorkflowProperty(cur, seg)) {
								cur = cur[seg];
							} else if (hasWorkflowProperty(cur, this._cleanKey(seg))) {
								cur = cur[this._cleanKey(seg)];
							} else {
								const lowerSeg = seg.toLowerCase();
								let found = false;
								for (const [k, v] of Object.entries(cur)) {
									if (k.toLowerCase() === lowerSeg || this._cleanKey(k) === this._cleanKey(seg)) {
										cur = v;
										found = true;
										break;
									}
								}
								if (!found) {
									cur = undefined;
									break;
								}
							}
						}
					}

					if (cur !== undefined) {
						return this._getCleanPrimitiveContent(cur);
					}
				}
			}

			return undefined;
		};

		// 1. Replace {{...}}, {...}, @{...}
		let result = text.replace(/@?\{\{?([^{}]+)\}?\}/g, (match, rawKey) => {
			const resolved = resolveVal(rawKey);
			return resolved !== undefined ? (forAi ? forAi(resolved) : resolved) : match;
		});

		// 2. Replace @Field_Name or @FieldName when matching existing context keys
		for (const k of Object.keys(context)) {
			if (!k || k.length < 2) { continue; }
			const escaped = k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
			const atPattern = new RegExp(`@${escaped}\\b`, 'g');
			if (atPattern.test(result)) {
				const cleanVal = this._getCleanPrimitiveContent(context[k]);
				result = result.replace(atPattern, () => forAi ? forAi(cleanVal) : cleanVal);
			}
		}

		return result;
	}

	/**
	 * Fetches `targetUrl` with retries. `targetUrl` and `headers` may contain credential values: `maskText` hides them in
	 * every error, retry log and error content that is returned (the fetched page itself is returned as is).
	 */
	private async _extractWebContentWithRetry(
		targetUrl: string,
		options?: {
			maxRetries?: number;
			retryDelayMs?: number;
			label?: string;
			onRetryLog?: (msg: string) => void;
			checkCancelled?: () => void;
			maskText?: (text: string) => string;
			/** Credential request headers (secret values, never logged). */
			headers?: Readonly<Record<string, string>>;
		}
	): Promise<{ title: string; content: string; attempts: number; retryLogs: string[]; lastError?: string }> {
		const mask = options?.maskText ?? ((text: string) => text);
		const maxRetries = typeof options?.maxRetries === 'number' && Number.isFinite(options.maxRetries)
			? Math.max(0, Math.min(10, Math.floor(options.maxRetries)))
			: 3;
		const retryDelayMs = typeof options?.retryDelayMs === 'number' && Number.isFinite(options.retryDelayMs)
			? Math.max(0, Math.min(60000, Math.floor(options.retryDelayMs)))
			: 1000;
		const label = options?.label || 'Browser';
		const retryLogs: string[] = [];
		let lastResult: { title: string; content: string } = { title: '', content: '' };
		let lastError: string | undefined;

		for (let attempt = 0; attempt <= maxRetries; attempt++) {
			options?.checkCancelled?.();
			try {
				const extracted = await this._extractWebContent(targetUrl, mask, options?.headers);
				lastResult = extracted;
				const content = extracted?.content || '';
				const isErrorContent = !content || content.startsWith('[Fetch Failed') || content.startsWith('HTTP Error');
				if (!isErrorContent) {
					if (attempt > 0) {
						const okMsg = `[Browser Retry ${attempt}/${maxRetries}] '${label}' succeeded on retry #${attempt} (${content.length} chars).`;
						retryLogs.push(okMsg);
						options?.onRetryLog?.(okMsg);
					}
					return {
						title: mask(extracted.title || ''),
						content,
						attempts: attempt + 1,
						retryLogs
					};
				}
				lastError = mask(content || '[Fetch Failed: Empty response]');
				lastResult = { title: mask(extracted.title || ''), content: lastError };
			} catch (err) {
				lastError = mask(err?.message || String(err));
				lastResult = { title: '', content: `[Fetch Failed: ${lastError}]` };
			}

			if (attempt < maxRetries) {
				const retryMsg = `[Browser Retry ${attempt + 1}/${maxRetries}] '${label}' failed (${lastError}). Waiting ${retryDelayMs}ms before retry #${attempt + 1}...`;
				retryLogs.push(retryMsg);
				options?.onRetryLog?.(retryMsg);
				if (retryDelayMs > 0) {
					await new Promise(resolve => setTimeout(resolve, retryDelayMs));
				}
				options?.checkCancelled?.();
			} else {
				const haltMsg = `[Browser Failed] '${label}' exhausted all ${maxRetries} retry attempt(s). Final error: ${lastError}`;
				retryLogs.push(haltMsg);
				options?.onRetryLog?.(haltMsg);
			}
		}

		return {
			title: lastResult.title || '',
			content: lastResult.content || (lastError ? `[Fetch Failed: ${lastError}]` : ''),
			attempts: maxRetries + 1,
			retryLogs,
			lastError
		};
	}

	/**
	 * Extracts the readable text of `targetUrl`. `credentialHeaders` are sent with the request: the built-in extractor
	 * (IWebContentExtractorService) cannot send request headers, so when there are any it is skipped and the request
	 * goes through the main-process request service (no CORS preflight, unlike the renderer `fetch`).
	 */
	private async _extractWebContent(targetUrl: string, maskText: (text: string) => string = text => text, credentialHeaders?: Readonly<Record<string, string>>): Promise<{ title: string; content: string }> {
		const startEpoch = this._cancelEpoch;
		const controller = new AbortController();
		this._activeAbortControllers.add(controller);
		const abortPromise = new Promise<never>((_, reject) => {
			if (controller.signal.aborted) {
				reject(new Error('Web extraction cancelled by Stop request'));
				return;
			}
			controller.signal.addEventListener('abort', () => {
				reject(new Error('Web extraction cancelled by Stop request'));
			}, { once: true });
		});

		try {
			// UI-76: a URL that carries a secret ({api_key} replaced) is never fetched through the extractor (its browser
			// session keeps a disk cache) and never cached: the main-process request with the cache disabled
			const hasCredentialHeaders = (!!credentialHeaders && Object.keys(credentialHeaders).length > 0) || maskText(targetUrl) !== targetUrl;
			// 1. Try IWebContentExtractorService first (it takes no request headers: skipped when credentials need them)
			try {
				const extractorService = hasCredentialHeaders ? undefined : this.instantiationService.invokeFunction(accessor => {
					try { return accessor.get(IWebContentExtractorService); } catch { return undefined; }
				});
				if (extractorService) {
					const uri = URI.parse(targetUrl);
					const results: WebContentExtractResult[] = await Promise.race([
						extractorService.extract([uri], { followRedirects: true, bypassCache: true }),
						abortPromise,
						new Promise<WebContentExtractResult[]>((_, reject) => setTimeout(() => reject(new Error('Extraction timed out')), 20000))
					]);
					if (results && results.length > 0 && results[0].status === 'ok') {
						const r = results[0];
						return {
							title: r.title || targetUrl,
							content: r.result || ''
						};
					}
				}
			} catch (e) {
				if (this._cancelEpoch !== startEpoch || controller.signal.aborted) {
					throw new Error('Web extraction cancelled by Stop request');
				}
				this.logService.warn(`[TicketWorkflowRuntime] IWebContentExtractorService failed, falling back to HTTP fetch: ${maskText(e instanceof Error ? e.message : String(e))}`);
			}

			// 2. Fallback HTTP fetch
			try {
				// Credentials not referenced in the URL are sent as headers named after them (values are never logged)
				const headers = mergeBrowserRequestHeaders({
					'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
				}, credentialHeaders);

				let html: string;
				if (hasCredentialHeaders) {
					const response = await this._requestWithHeaders(targetUrl, headers, controller);
					if (response.statusCode < 200 || response.statusCode >= 300) {
						return { title: targetUrl, content: `HTTP Error: ${response.statusCode}` };
					}
					html = response.body;
				} else {
					const resp = await fetch(targetUrl, { headers, signal: controller.signal });
					if (!resp.ok) {
						return { title: targetUrl, content: `HTTP Error: ${resp.status} ${resp.statusText}` };
					}
					html = await resp.text();
				}
				const cleanText = html
					.replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
					.replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, '')
					.replace(/<[^>]+>/g, ' ')
					.replace(/\s+/g, ' ')
					.trim();

				return {
					title: targetUrl,
					content: cleanText.substring(0, 50000)
				};
			} catch (err) {
				if (this._cancelEpoch !== startEpoch || controller.signal.aborted) {
					throw new Error('Web extraction cancelled by Stop request');
				}
				return {
					title: targetUrl,
					content: `[Fetch Failed: ${maskText(err.message || String(err))}]`
				};
			}
		} finally {
			this._activeAbortControllers.delete(controller);
		}
	}

	/**
	 * GET with request headers through the main-process request service (the same path as the ticket card fetch), so
	 * custom headers such as Authorization do not trigger a CORS preflight. Falls back to the renderer request service
	 * where there is no main process (web). Aborting `controller` cancels the request; it times out after 20 s.
	 */
	private async _requestWithHeaders(targetUrl: string, headers: Record<string, string>, controller: AbortController): Promise<{ statusCode: number; body: string }> {
		const reqService = this.instantiationService.invokeFunction(accessor => {
			try {
				return new RequestChannelClient(accessor.get(IMainProcessService).getChannel('request'));
			} catch {
				return accessor.get(IRequestService);
			}
		});
		const cts = new CancellationTokenSource();
		const onAbort = () => cts.cancel();
		controller.signal.addEventListener('abort', onAbort, { once: true });
		try {
			const context = await reqService.request({ type: 'GET', url: targetUrl, headers, timeout: 20000, disableCache: true, callSite: 'ticketWorkflowRuntime.browser' }, cts.token);
			const body = await asText(context);
			return { statusCode: context.res.statusCode ?? 200, body: body || '' };
		} finally {
			controller.signal.removeEventListener('abort', onAbort);
			cts.dispose();
		}
	}

	/**
	 * CI-189: an HTTP request of the HTTP Request card through the main-process request service (no CORS), for servers the
	 * page's fetch refuses. Returns what the card's code reads of a fetch Response. Aborting `controller` cancels it.
	 */
	private async _httpThroughMainProcess(url: string, method: string, headers: Record<string, string>, body: string | undefined, timeoutMs: number, controller: AbortController) {
		const reqService = this.instantiationService.invokeFunction(accessor => {
			try {
				return new RequestChannelClient(accessor.get(IMainProcessService).getChannel('request'));
			} catch {
				return accessor.get(IRequestService);
			}
		});
		const cts = new CancellationTokenSource();
		const onAbort = () => cts.cancel();
		controller.signal.addEventListener('abort', onAbort, { once: true });
		try {
			const context = await reqService.request({ type: method, url, headers, ...(body !== undefined ? { data: body } : {}), timeout: timeoutMs, disableCache: true, callSite: 'ticketWorkflowRuntime.httpRequest' }, cts.token);
			const text = (await asText(context)) ?? '';
			const status = context.res.statusCode ?? 0;
			const resHeaders = context.res.headers ?? {};
			return {
				status,
				statusText: '',
				ok: status >= 200 && status < 300,
				text: async () => text,
				headers: { forEach: (cb: (value: string, key: string) => void) => { for (const [k, v] of Object.entries(resHeaders)) { cb(Array.isArray(v) ? v.join(', ') : String(v ?? ''), k); } } }
			};
		} finally {
			controller.signal.removeEventListener('abort', onAbort);
			cts.dispose();
		}
	}

	/** CI-140: tests replace the model transport (a scripted fake); otherwise the main-process request service. */
	aiAgentTransportForTests: ILlmTransport | undefined;

	/** CI-208: reads a ticket's field / card setting / attachment for an AI Agent card's {"copy": ...} value. */
	private _copyReader: Promise<{ read(source: TicketCopySource): Promise<CopyRead> }> | undefined;
	private _copySourceReader(): Promise<{ read(source: TicketCopySource): Promise<CopyRead> }> {
		this._copyReader ??= (async () => {
			const [{ TicketDataEngine }, { TicketCopySourceReader }] = await Promise.all([import('../../workspacesExplorer/browser/tools/ticketDataEngine.js'), import('../../workspacesExplorer/browser/tools/copySourceReader.js')]);
			return new TicketCopySourceReader(this.instantiationService.createInstance(TicketDataEngine), this.fileService);
		})();
		return this._copyReader;
	}

	private _aiAgentTransport(): ILlmTransport {
		if (this.aiAgentTransportForTests) {
			return this.aiAgentTransportForTests;
		}
		return this.instantiationService.invokeFunction(accessor => {
			try {
				return modelTransport(accessor.get(IMainProcessService).getChannel('request'), otherWindows());
			} catch {
				return accessor.get(IRequestService);
			}
		});
	}

	/**
	 * CI-140: one run of an AI Agent card, the same for a ticket run (also "only this card") and a workflow node: the
	 * ticket's own settings over the template, {variables} filled into goal and rules, the shared agent loop with only
	 * the allowed tools (aiAgentCardRunner.ts). Returns the answer, the run record and the new ticket value; `error` is
	 * set when the card failed (limit, error, Stop): the caller stores the value first, then fails the step.
	 */
	private async _runAiAgentField(field: IRuntimeCustomField, fieldLabel: string, storedValue: unknown, contextVariables: Record<string, unknown>, where: {
		/** `currentFolder` (CI-243): where the ticket is now (moved during the run), undefined when it is gone. */
		readonly ticket?: { readonly id: string; readonly title?: string; readonly folder: URI; readonly currentFolder?: () => Promise<URI | undefined> };
		readonly workspaceUri?: URI;
		readonly callChain?: ISubWorkflowCallChain;
		readonly cardKey: string;
		/** Stored values of the ticket (cards the agent is shown that have not run in this run). */
		readonly storedValues?: Readonly<Record<string, unknown>>;
		/** CI-209: the titles of the ticket's cards ({card title} in the goal / rules that is not filled in stops the run). */
		readonly cardTitles?: readonly string[];
		/** CI-191: go on from the progress saved in `storedValue` (the card's Continue). */
		readonly continueRun?: boolean;
		/** CI-203: a card in a workflow node: where its settings live (the workflow definition). */
		readonly node?: { readonly workflowUri: URI; readonly nodeId: string; readonly field: IRuntimeCustomField };
		/** CI-236: a card of a Freestyle ticket: its settings live in the ticket's structure (one set, see freestyleAiAgentSettings). */
		readonly freestyle?: boolean;
		/** CI-236: what the card's settings panel showed when Run / Continue was pressed (see ITicketRunOptions.aiAgentShown). */
		readonly shown?: IAiAgentRunSettings;
		/** CI-248: saves the progress of a ticket's card while it runs (the caller removes the file once the result is saved). */
		readonly saver?: AiAgentProgressSaver;
		/** CI-248: the card's run that was interrupted (AnyAgent closed or stopped working), newer than the saved result. */
		readonly interrupted?: IAiAgentRunInProgress;
	}, isCancelled: () => boolean, onMessage?: (message: string) => void): Promise<{ output: unknown; record: IAiAgentRunRecord; ticketValue: Record<string, unknown>; error?: string }> {
		// CI-236 (ANYAG-0995): a Freestyle card has one set of settings, its structure's: a copy of a setting left in the ticket
		// value never wins over it (only settings the structure does not have still come from the value, and only those are
		// written back with the run). A template ticket's value wins over the template's card, as before.
		const freestyleCard = !!where.freestyle && !!where.ticket;
		const split = freestyleCard ? freestyleAiAgentSettings(pickAiAgentConfig(field), pickAiAgentConfig(parseAiAgentTicketValue(storedValue))) : undefined;
		const ticketConfig: IAiAgentConfig = split ? { ...split.fromValue } : pickAiAgentConfig(parseAiAgentTicketValue(storedValue));
		// CI-238 (F7): what the run started from; the write-back changes only what the run itself changes (aiAgentValueAfterRun)
		const ticketConfigAtStart: IAiAgentConfig = JSON.parse(JSON.stringify(ticketConfig));
		const valueAfterRun = (record: IAiAgentRunRecord) => aiAgentValueAfterRun(storedValue, ticketConfigAtStart, ticketConfig, record, freestyleCard);
		const templateConfig = split ? split.config : pickAiAgentConfig(field);
		// CI-284: "Always allow" clicked after the card's last run ended
		this._aiAgentGrantsAfterRun.get(where.cardKey)?.forEach(apply => apply(ticketConfig, effectiveAiAgentConfig(templateConfig, ticketConfig)));
		this._aiAgentGrantsAfterRun.delete(where.cardKey);
		const resolved = effectiveAiAgentConfig(templateConfig, ticketConfig);
		// CI-171: in a workflow node (no ticket of its own) a card works on the whole workspace, so its default permissions
		// (create and run tickets) can work. CI-203 (ANYAG-0879, B3): also when it names "this ticket" / "and its children"
		// (there is no ticket in a node, so they would allow nothing); anything beyond the workspace asks the user
		const config = !where.ticket && resolved.agentScope !== 'workspace' ? { ...resolved, agentScope: 'workspace' as const } : resolved;
		// CI-152: a run that cannot start is stored like any failed run, so the card shows why (not "No answer yet")
		const notStarted = (message: string, keepProgress = false) => {
			// CI-236: a run stopped by the settings check keeps the saved progress, so Continue still works once fixed
			const before = keepProgress ? pickAiAgentRunRecord(storedValue) : undefined;
			// CI-248: the progress of an interrupted run moves into the value (its file goes once the value is saved)
			const kept = where.interrupted ? { progress: where.interrupted.progress, round: where.interrupted.progress.rounds } : before?.progress ? { progress: before.progress, round: before.round } : {};
			const failed: IAiAgentRunRecord = { ...failedAiAgentRunRecord(message, config.targetModel, config.targetProvider), ...kept };
			aiAgentLiveRuns.ended(where.cardKey, failed);
			return { output: failed.output, record: failed, ticketValue: valueAfterRun(failed), error: message };
		};
		// CI-191: Continue goes on from the saved progress of the card's stopped run
		const resume = where.continueRun ? where.interrupted?.progress ?? pickAiAgentRunRecord(storedValue)?.progress : undefined;
		if (where.continueRun && !resume) {
			return notStarted(`AI Agent '${fieldLabel}' has no saved progress to continue. Press Run to start it.`);
		}
		// CI-236 (ANYAG-0995): the safety net: a card on a ticket runs only with what its settings panel shows (the panel the
		// user pressed Run on, else the panel's own reading of the card); never a silent switch to another model or limit
		if (where.ticket) {
			const shown = where.shown ?? aiAgentRunSettingsOf(effectiveAiAgentConfig(cardAiAgentConfig(pickAiAgentConfig(field), pickAiAgentConfig(parseAiAgentTicketValue(storedValue)), freestyleCard), {}));
			const mismatch = aiAgentRunSettingsMismatch(fieldLabel, shown, aiAgentRunSettingsOf(config));
			if (mismatch) {
				return notStarted(mismatch, true);
			}
		}
		if (hasCredentialReference(config.agentGoal) || hasCredentialReference(config.agentInstructions)) {
			return notStarted(`AI Agent '${fieldLabel}' was not started: an AI Agent cannot receive credentials. Remove the {{credential:...}} reference from its goal or rules.`);
		}
		// CI-209: a card value given through {card title} gets the protection of the old "Cards the agent can read":
		// secrets masked, a long value cut with a note
		const interpolation = { forAi: aiAgentValueForGoal };
		// CI-321: a goal the program wrote from an issue is text (a {name} in it is part of the issue)
		const isText = config.agentGoalBy === 'program';
		const goal = isText ? config.agentGoal : this._interpolateVariables(config.agentGoal, contextVariables, interpolation);
		const instructions = isText ? config.agentInstructions : this._interpolateVariables(config.agentInstructions, contextVariables, interpolation);
		const missing = isText ? [] : [...findUnresolvedTemplateVariables(config.agentGoal, goal), ...findUnresolvedTemplateVariables(config.agentInstructions, instructions),
		// CI-209: a {card title} with spaces or other languages that is still there: that card has no value yet
		...unresolvedCardTitles([config.agentGoal, config.agentInstructions], [goal, instructions], where.cardTitles ?? [])];
		if (missing.length > 0) {
			return notStarted(`AI Agent '${fieldLabel}' was not started: no value found for ${[...new Set(missing)].map(v => `{${v}}`).join(', ')}. Run the card that produces ${missing.length > 1 ? 'these variables' : 'this variable'} first, or fix the variable name.`);
		}

		// CI-210: a card runs with all of its skills or not at all
		let skills: ISkillSet | undefined;
		if (config.agentSkills.length) {
			let service: ISkillsService | undefined;
			try {
				service = this.instantiationService.invokeFunction(accessor => accessor.get(ISkillsService));
			} catch {
				service = undefined;
			}
			const cardId = String(field.id || fieldLabel);
			const place = where.ticket ? skillPlaceOfCard(where.workspaceUri?.fsPath, where.ticket.folder.fsPath, cardId) : where.node ? skillPlaceOfNode(where.node.workflowUri, where.node.nodeId, cardId) : undefined;
			const ready = await service?.prepare(config.agentSkills, goal, { where: 'card', key: place }, async rest => {
				// (the user took a skill off when asked before the run)
				const patch = { agentSkills: [...rest] };
				if (where.node && !where.ticket) {
					Object.assign(where.node.field, patch);
					await this._patchNodeComponent(where.node.workflowUri, where.node.nodeId, cardId, patch);
				} else if (freestyleCard && where.ticket) {
					delete ticketConfig.agentSkills;
					Object.assign(field, patch);
					const folder = where.ticket.currentFolder ? await where.ticket.currentFolder() : where.ticket.folder;
					if (folder) {
						await this._patchFreestyleComponent(folder, cardId, patch);
					}
				} else {
					ticketConfig.agentSkills = patch.agentSkills;
				}
			}) ?? 'skills can only be used in the desktop app.';
			if (typeof ready === 'string') {
				return notStarted(`AI Agent '${fieldLabel}' was not started: ${ready}`, true);
			}
			skills = ready;
		}

		const wsUri = where.workspaceUri;
		const wsFolder = wsUri?.fsPath;
		const ticketFolder = where.ticket?.folder;
		const ticketPath = wsUri && ticketFolder ? relativePath(wsUri, ticketFolder) : undefined;
		const services = this.instantiationService.invokeFunction(accessor => ({
			credentials: accessor.get(IAgentCredentialService),
			tools: accessor.get(ILanguageModelToolsService)
		}));
		// CI-196: the saved price table (helper models stay cheaper than the picked model); none in a host without storage
		let priceOf: ((model: string) => number | undefined) | undefined;
		try {
			priceOf = inputPriceReader(this.instantiationService.invokeFunction(accessor => accessor.get(IStorageService)));
		} catch {
			priceOf = undefined;
		}
		const cts = new CancellationTokenSource();
		const startEpoch = this._cancelEpoch;
		const poll = mainWindow.setInterval(() => {
			if (isCancelled() || this._cancelEpoch !== startEpoch) {
				cts.cancel();
			}
		}, 250);
		const frames = where.callChain?.frames ?? [];
		// CI-141: the runs this agent starts carry the chain with the agent on it (recursion / nesting guard)
		let agentChain = extendSubWorkflowCallChain(where.callChain ?? createSubWorkflowCallChain(), {
			kind: 'ai_agent',
			key: where.cardKey,
			label: `AI Agent '${fieldLabel}'${where.ticket ? ` of ${where.ticket.id}` : ''}`
		});
		const host = getAiAgentRunToolHost();
		const runTools = (chain: ISubWorkflowCallChain) => host ? createAiAgentRunToolInvoker({ runtime: this, executionService: host.executionService, resolver: host.resolver, runWithChildren: host.runWithChildren, waits: host.waits }, chain, config.agentTools.includes('commands.run')) : undefined;
		// CI-167: the workspace code also for a workflow node (no ticket): the agent stays in its own workspace
		let wsCode = where.ticket ? where.ticket.id.replace(/-\d+$/, '') : undefined;
		if (!wsCode && wsUri) {
			try {
				const ws = (await this.workspacesExplorerService.getWorkspaces()).find(w => w.uri.toString() === wsUri.toString() || w.uri.fsPath === wsUri.fsPath);
				wsCode = ws?.code ? ws.code.replace(/-0000$/i, '') : undefined;
			} catch {
				wsCode = undefined;
			}
		}
		// CI-188: the file and command tools with the card's "Folders the agent may use"; CI-189: and the component tools
		let coding: IAiAgentCardDeps['coding'];
		let persistGrant: IAiAgentCardDeps['persistGrant'];
		let runEnded = false;
		let logProtection: RunLogProtection | undefined;
		try {
			const codingService = this.instantiationService.invokeFunction(accessor => accessor.get(ICodingToolsService));
			let context: ICodingToolContext = {
				allowedFolders: aiAgentAllowedFolders(config, wsFolder),
				...(config.agentReadOnlyFolders.length ? { readOnlyFolders: config.agentReadOnlyFolders } : {}),
				// CI-253: the workspace of the ticket (or the node) can always be read
				readFolders: aiAgentReadFolders(config, wsFolder),
				...(skills ? { skillFolders: skills.folders } : {}),
				protectedFolders: await codingService.protectedFolders(),
				permissions: config.agentTools,
				keepEnvNames: config.agentKeepEnv,
				// CI-217: "Run commands" ticked on the card is the user's consent for every command (protected locations still ask)
				commandsConsent: true,
				// CI-217: the workspace of the ticket (workspace grants on protected locations count) and the visible wait setting
				...(wsCode ? { workspaceCode: wsCode } : {}),
				protectedWaitMs: protectedWaitMsOf(this.instantiationService.invokeFunction(a => a.get(IConfigurationService)).getValue<unknown>(PROTECTED_WAIT_SETTING)),
				who: 'this AI Agent',
				whereToAdd: CARD_FOLDERS_WHERE,
				// CI-190: a refusal says where the user adds the folder / permission, and the agent stops (never grants itself)
				whereToAddPermission: () => CARD_PERMISSIONS_WHERE,
				refusalAdvice: CARD_REFUSAL_ADVICE,
				workspaceFolder: wsFolder,
				// CI-257: what the commands of this run leave running is closed when it ends
				commandRunId: generateUuid()
			};
			// CI-276: the programs of the run (also of the tickets it runs) change files only in the folders it may change
			let askLimit: ((request: IPermissionRequest, stopped?: () => boolean) => Promise<IPermissionAnswer>) | undefined;
			const limit = await codingService.createRunLimit({
				asker: 'card', key: where.cardKey, who: `AI Agent "${fieldLabel || 'AI Agent'}"`,
				folders: () => ({ allowed: context.allowedFolders, ...(context.readOnlyFolders ? { readOnly: context.readOnlyFolders } : {}) }),
				...(where.callChain?.aiLimit ? { outer: where.callChain.aiLimit } : {}),
				ask: async (request, stopped) => askLimit ? askLimit(request, stopped) : { answer: 'timeout', waitedSec: 0 },
				persist: async request => { await persistGrant?.(request); }
			}, () => context);
			context = { ...context, limit };
			agentChain = withAiRunLimit(agentChain, limit);
			const allowFolders = (request: IPermissionRequest) => {
				const added = requestFolders(request);
				if (request.looks) {
					// CI-281: only looking was allowed: "Read only", also for the programs of the run
					const f = foldersAfterAlways({ agentFolders: [...context.allowedFolders], agentReadOnlyFolders: [...context.readOnlyFolders ?? []] }, added, true);
					context = { ...context, allowedFolders: f.agentFolders ?? [], ...(f.agentReadOnlyFolders ? { readOnlyFolders: f.agentReadOnlyFolders } : {}) };
					return;
				}
				context = {
					...context, allowedFolders: [...new Set([...context.allowedFolders, ...added])],
					...(context.readOnlyFolders ? { readOnlyFolders: foldersAfterAlways({ agentReadOnlyFolders: [...context.readOnlyFolders] }, added).agentReadOnlyFolders } : {})
				};
				limit.allow(added);
			};
			// CI-254: what the log of the run never shows
			const permissions = this.instantiationService.invokeFunction(a => a.get(IAgentPermissionsService));
			logProtection = new RunLogProtection({ permissions, fileService: this.fileService, context: () => context, mayShowProtected: (toolId, args, ctx) => codingService.mayShowProtected(toolId, args, ctx) });
			coding = {
				endCommands: () => codingService.endCommandRun(context.commandRunId!),
				get context() { return context; },
				setLimitAsker: ask => { askLimit = ask; },
				run: (toolId, args, token, ctx) => codingService.run(toolId, args, ctx ?? context, token),
				overview: () => codingService.projectOverview(context),
				// CI-259: restore points of the files the card changes
				restorePoints: (key, id) => codingService.restorePoints(key, id, () => context),
				// AI-07: the agent engine tests the work with commands only where the card may run some
				mayRunCommands: () => mayRunCommands(context, permissions),
				suggestFolder: folder => codingService.suggestFolder(folder),
				// CI-201: the paths and names of the final answer and the documents it wrote are looked up (no model call)
				checkReferences: query => codingService.checkReferences(context, query),
				// CI-204: files to attach only from the card's folders (checked against the folders at that moment)
				checkAttachments: (toolId, args, ctx) => codingService.checkAttachments(toolId, args, ctx),
				// CI-216: grants per project (shared with Agent Central) and protected locations (identity check first)
				applySharedAnswer: (request, answer) => codingService.applySharedAnswer(request, answer),
				confirmAnswer: (request, answer, who) => codingService.confirmAnswer(request, answer, who),
				// CI-284: the repositories of the folders this card may change
				ownPush: codingService.ownPushCheck(() => context.allowedFolders.filter(f => !context.readOnlyFolders?.includes(f))),
				ownApi: codingService.ownApiCheck(() => context.workspaceFolder)
			};
			// CI-202 (ANYAG-0873): "Always allow" ticks the permission / adds the folder on the card (saved with the run's value)
			persistGrant = async request => {
				if (request.kind === 'scope') {
					// CI-203: "Always allow: whole workspace" sets the card's change scope (it was ticked as a permission before)
					if (runEnded) {
						this._aiAgentGrantsAfterRun.set(where.cardKey, [...this._aiAgentGrantsAfterRun.get(where.cardKey) ?? [], c => { c.agentScope = 'workspace'; }]);
					}
					ticketConfig.agentScope = 'workspace';
					return;
				}
				if (request.kind === 'once' || request.kind === 'confirm') {
					return; // one call only: nothing is stored
				}
				if (!where.ticket && where.node) {
					// CI-203: a card in a workflow node keeps its settings in the workflow definition: Always allow is saved there
					// (shown on the card afterwards); the run goes on with it right away
					const f = where.node.field as IRuntimeCustomField & { agentFolders?: string[]; agentTools?: AiAgentPermissionId[]; agentToolsVersion?: number };
					const patch: Record<string, unknown> = request.kind === 'folder'
						? { ...foldersAfterAlways({ agentFolders: Array.isArray(f.agentFolders) ? f.agentFolders : [...config.agentFolders ?? []], agentReadOnlyFolders: [...context.readOnlyFolders ?? []] }, requestFolders(request), request.looks) }
						: { agentTools: [...new Set([...(Array.isArray(f.agentTools) ? f.agentTools : config.agentTools), request.missing as AiAgentPermissionId])], agentToolsVersion: AI_AGENT_TOOLS_VERSION };
					Object.assign(f, patch);
					if (request.kind === 'folder') {
						allowFolders(request);
					} else {
						context = { ...context, permissions: [...new Set([...context.permissions, request.missing])] };
					}
					await this._patchNodeComponent(where.node.workflowUri, where.node.nodeId, String(f.id || fieldLabel), patch);
					return;
				}
				if (freestyleCard && where.ticket) {
					// CI-236: a Freestyle card keeps Always allow in its structure (its one set of settings), not in the value
					const patch: IAiAgentConfig = request.kind === 'folder'
						? foldersAfterAlways({ agentFolders: [...pickAiAgentConfig(field).agentFolders ?? config.agentFolders ?? []], agentReadOnlyFolders: [...context.readOnlyFolders ?? []] }, requestFolders(request), request.looks)
						: { agentTools: [...new Set([...config.agentTools, request.missing as AiAgentPermissionId])], agentToolsVersion: AI_AGENT_TOOLS_VERSION };
					if (request.kind === 'folder') {
						allowFolders(request);
					} else {
						context = { ...context, permissions: [...new Set([...context.permissions, request.missing])] };
					}
					const drop: (keyof IAiAgentConfig)[] = request.kind === 'folder' ? ['agentFolders', 'agentReadOnlyFolders'] : ['agentTools', 'agentToolsVersion', 'useWorkspaceMemory', 'agentToolsGrantedBy'];
					drop.forEach(k => delete ticketConfig[k]);
					Object.assign(field, patch);
					// CI-243: into the ticket where it is now (never a copy at the place the run started in)
					const structureFolder = where.ticket.currentFolder ? await where.ticket.currentFolder() : where.ticket.folder;
					if (structureFolder) {
						await this._patchFreestyleComponent(structureFolder, String(field.id || fieldLabel), patch as Record<string, unknown>);
					}
					return;
				}
				const add = (c: IAiAgentConfig, now: ReturnType<typeof effectiveAiAgentConfig>, readOnly: readonly string[]) => {
					if (request.kind === 'folder') {
						Object.assign(c, foldersAfterAlways({ agentFolders: [...c.agentFolders ?? now.agentFolders ?? []], agentReadOnlyFolders: [...readOnly] }, requestFolders(request), request.looks));
					} else {
						c.agentTools = [...new Set([...(c.agentTools ?? now.agentTools), request.missing as AiAgentPermissionId])];
						c.agentToolsVersion = AI_AGENT_TOOLS_VERSION;
					}
				};
				if (runEnded) {
					// CI-284: the ticket's value is written already: the next run (or Continue) starts with it and saves it
					this._aiAgentGrantsAfterRun.set(where.cardKey, [...this._aiAgentGrantsAfterRun.get(where.cardKey) ?? [], (c, now) => add(c, now, now.agentReadOnlyFolders)]);
					return;
				}
				add(ticketConfig, config, context.readOnlyFolders ?? []);
				if (request.kind === 'folder') {
					allowFolders(request);
				} else {
					context = { ...context, permissions: [...new Set([...context.permissions, request.missing])] };
				}
			};
		} catch (err) {
			this.logService.warn(`[TicketWorkflowRuntime] AI Agent '${fieldLabel}': the file, command and component tools are not available: ${err instanceof Error ? err.message : String(err)}`);
		}
		// CI-310: the tools of the MCP servers the user added (none in a host without them)
		let mcp: IMcpToolsService | undefined;
		try {
			mcp = this.instantiationService.invokeFunction(a => a.get(IMcpToolsService));
		} catch {
			mcp = undefined;
		}
		// CI-322: web pages in AnyAgent (none in a host without its browser)
		let web: IWebPagesService | undefined;
		try {
			web = this.instantiationService.invokeFunction(a => a.get(IWebPagesService));
		} catch {
			web = undefined;
		}
		// CI-196: the permission hint of the card is judged by meaning when it runs (cached by the text; never blocks the run)
		void checkPermissionHint({ credentials: services.credentials, transport: this._aiAgentTransport(), priceOf }, {
			goal: config.agentGoal, rules: config.agentInstructions, tools: config.agentTools,
			credentialId: config.targetCredentialId, providerId: config.targetProvider, modelId: config.targetModel, auto: config.agentAutoModel
		}, cts.token);
		// CI-321: the tickets of new issues get a card that can repair them, and are repaired when this run is over
		const settingsNow = (): readonly [IAiAgentConfig, IAiAgentConfig] => [pickAiAgentConfig(where.node?.field ?? field), where.ticket ? ticketConfig : { ...ticketConfig, agentScope: config.agentScope }];
		const repairPlace = async (): Promise<IRepairPlace | undefined> => {
			const folder = await logPlace?.folder();
			return wsUri && folder ? { workspace: wsUri, folder, ticket: resourceBasename(folder), card: String(field.id || fieldLabel) } : undefined;
		};
		const repairs = {
			found: [] as IFoundIssue[], cameBack: [] as string[],
			card: (p: IOtherProblem, f: IProblemFinder) => repairCardSettings(...settingsNow(), instructions, repairGoal(p, f, { goal, isRepair: isText })),
			series: async () => {
				const place = await repairPlace();
				return place && await issueRepairs()?.seriesOf(place, where.callChain) || [];
			}
		};
		// CI-254: every step goes into a log file next to the ticket (or the workflow) while the card runs
		const logPlace = this._aiAgentRunLogPlace(field.id || fieldLabel, where);
		const runLog = logPlace && !aiAgentLiveRuns.isRunning(where.cardKey) ? new AiAgentRunLogWriter(logPlace.base, logPlace.folder, !!resume, this.fileService, this.logService, logProtection) : undefined;
		let record: IAiAgentRunRecord;
		let stopped = false;
		const leave: (() => void)[] = [];
		try {
			// CI-321: never beside a repair that changes files in the same folders (Stop while it waits: the run ends as stopped)
			if (!aiAgentLiveRuns.isRunning(where.cardKey)) {
				const isCancelled = () => cts.token.isCancellationRequested;
				const onWait = (text: string | undefined) => {
					aiAgentLiveRuns.startWaits(where.cardKey, text ? { text, cancel: () => cts.cancel() } : undefined);
					if (text) {
						onMessage?.(text);
					}
				};
				leave.push(await issueRepairs()?.enterCard({
					chain: where.callChain, by: where.ticket?.id ?? `"${fieldLabel}"`, folders: foldersCardChanges(config, wsFolder), isCancelled, onWait
				}) ?? (() => { }));
				// CI-359: nor beside another card that changes the same project (after the repairs: who waits for one holds no project)
				leave.push(await (this._projectTurns ??= new ProjectTurns(this.fileService)).enter({
					key: where.cardKey, chain: agentChain, title: where.ticket ? `${where.ticket.id}${where.ticket.title ? ` "${where.ticket.title}"` : ''}` : `"${fieldLabel || 'AI Agent'}"`,
					folders: foldersCardChanges({ ...config, agentUseWorkspaceFolder: false }, undefined), isCancelled, onWait
				}));
			}
			record = await runAiAgentCard({
				credentials: services.credentials,
				tools: services.tools,
				coding,
				// CI-202: a refused call asks the user (on the card and as a notification) and waits
				// CI-202: loaded on first use, so the runtime still loads without a window (headless ticket runs)
				askPermission: async (request, token) => (await import('../../aiAgent/browser/permissionRequests.js')).askCardPermission(this.instantiationService.invokeFunction(a => a.get(INotificationService)), request, token, undefined, this.instantiationService.invokeFunction(a => a.get(IHostService))),
				persistGrant,
				allowSkills: async changes => { await this.instantiationService.invokeFunction(a => a.get(ISkillsService)).allow(changes); },
				...(mcp ? { mcp } : {}),
				...(web ? { web } : {}),
				// CI-313: tickets for the problems that are not the task
				...(wsUri && config.agentOtherProblems !== OTHER_PROBLEMS_OFF ? {
					otherProblems: this._otherProblemsHost(config.agentOtherProblems, { id: String(field.id || fieldLabel), title: fieldLabel || 'AI Agent' }, wsUri, logPlace?.folder, async folder => {
						// (as it is written, and where a link on the way to it leads: a protected location is stored as its real place)
						const real = await this.fileService.realpath(URI.file(folder)).then(r => r?.fsPath, () => undefined);
						const permissions = this.instantiationService.invokeFunction(a => a.get(IAgentPermissionsService));
						for (const place of new Set([folder, real ?? folder])) {
							if (await permissions.protectedHit(place, coding?.context.allowedFolders ?? [], `AI Agent "${fieldLabel || 'AI Agent'}"`, undefined, 'change', wsFolder)) {
								return true;
							}
						}
						return false;
					}, repairs)
				} : {}),
				// CI-208: the ticket sources of {"copy": ...} values (loaded on first use: the engine imports this runtime)
				copySources: { read: async source => (await this._copySourceReader()).read(source) },
				// CI-196: the final answer is checked by meaning; helper models stay cheaper than the picked model
				checkCompletion: true,
				priceOf,
				transport: this._aiAgentTransport(),
				invokeWithCallChain: runTools(agentChain),
				ticketExists: host ? id => this._aiAgentTicketExists(host.resolver, id) : undefined,
				// CI-143: templates.create vs templates.change: does the template exist for this workspace?
				templateExists: async moduleId => {
					try {
						const modules = await this.customModulesService.getCustomModules(wsUri, { preferGlobal: true });
						// the same id cleaning as anyagent_generate_custom_module
						const clean = moduleId.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
						return modules.some(m => m.id.toLowerCase() === clean);
					} catch {
						return undefined;
					}
				},
				// CI-281: a folder in the own workspace given as the workspace; another workspace in words for the user
				realpath: async path => {
					try {
						return (await this.fileService.realpath(URI.file(path)))?.fsPath;
					} catch {
						return undefined;
					}
				},
				workspaceWords: async ref => {
					const w = await this._workspaceOf(ref);
					return w && `the workspace ${w.name} (${w.uri.fsPath})`;
				},
				// CI-282: a protected location stays closed, also as (or in) another workspace
				workspaceFolderOf: async code => (await this._workspaceOf(code))?.uri.fsPath,
				protectedPlace: async (path, access) => !!await this.instantiationService.invokeFunction(a => a.get(IAgentPermissionsService)).protectedHit(path, coding?.context.allowedFolders ?? [], `AI Agent "${fieldLabel || 'AI Agent'}"`, undefined, access, wsFolder),
				resolveTicketFolder: async ref => {
					if (!wsUri) {
						return undefined;
					}
					try {
						const t = await this.getTicket(wsUri, ref);
						if (!t.success || !t.entityUri) {
							return undefined;
						}
						const uri = URI.parse(t.entityUri);
						return (uri.path.endsWith('.md') ? ticketFolderOfFile(uri) : uri).fsPath;
					} catch {
						return undefined;
					}
				}
			}, {
				config,
				cardLabel: fieldLabel,
				cardKey: where.cardKey,
				...(where.node ? { workflow: runLogFolderOfWorkflow(where.node.workflowUri).toString() } : {}),
				ticket: where.ticket ? { id: where.ticket.id, title: where.ticket.title, path: ticketPath ? `/${ticketPath}` : undefined, folder: where.ticket.folder.fsPath } : undefined,
				workspace: { folder: wsFolder, code: wsCode },
				goal,
				instructions,
				// CI-283: (a card an AI set up can have a goal the AI wrote)
				userWords: [templateConfig, ticketConfig].some(c => c.agentToolsGrantedBy?.length || c.limitsSetBy) ? [] : [isText ? '' : config.agentGoal ?? '', config.agentInstructions ?? ''],
				// CI-209: card values come in through {card title} in the goal (effectiveAiAgentConfig turns an old list into those)
				contextCards: [],
				// CI-197: "Read memory" ticked: the memory list of the user and the workspace (the Agent Central block)
				memoryBlock: aiAgentReadsMemory(config.agentTools) ? await this._aiAgentMemoryBlock(config.agentTools, wsCode, wsUri) : undefined,
				// CI-199: the instruction.md of the workspace and of the ticket
				instructionFiles: instructionFilesBlock(await readInstructionFiles(async p => (await this.fileService.readFile(URI.file(p))).value.toString(), wsFolder, where.ticket?.folder.fsPath)),
				...(skills ? { skills } : {}),
				chainTicketIds: callChainTicketIds(frames),
				agentFramesOnChain: callChainAiAgentKeys(frames),
				token: cts.token,
				...(resume ? { resume } : {}),
				// CI-212: the limits the card holds (with a key on the user's own server, the others are No limit)
				limitsSetByCard: aiAgentLimitsSetByCard(templateConfig, ticketConfig),
				onProgress: onMessage,
				// CI-264: what came from protected locations is not saved with the card
				...(logProtection ? { protection: logProtection } : {}),
				...(where.saver ? { onStepDone: make => where.saver!.stepDone(make) } : {}),
				// AI-07: Continue goes on with the tasks of the round before (they are in the log of the run)
				...(logPlace ? { jobOf: async ref => { const folder = await logPlace.folder(); return folder && (await savedJobOfRun(this.fileService, folder, ref))?.events; } } : {}),
				...(runLog ? {
					runLog: { add: raw => runLog.add(raw), setSecret: apiKey => { runLog.protection.secret = apiKey; }, name: () => runLog.file, flush: () => runLog.flush() },
					onLogProblem: err => this.logService.warn(`[TicketWorkflowRuntime] The log of AI Agent '${fieldLabel}' misses an entry: ${err instanceof Error ? err.message : String(err)}`)
				} : {})
			});
			stopped = record.stopReason === 'cancelled';
		} finally {
			mainWindow.clearInterval(poll);
			leave.forEach(l => l());
			// (Stop on the card ends the run itself: what goes on beside it, like the check above, ends with it)
			cts.dispose(stopped);
			// CI-257: also when the run failed before its end (nothing to do after a normal end)
			await coding?.endCommands?.();
			await runLog?.end();
			await where.saver?.end();
		}
		this.logService.info(`[TicketWorkflowRuntime] AI Agent '${fieldLabel}': ${summarizeAiAgentRun(record)}`);
		runEnded = true;
		const ticketValue = valueAfterRun(record);
		const place = issueRepairs() && await repairPlace();
		if (place) {
			await issueRepairs()?.cardEnded(place, { chain: where.callChain, record, isOn: effectiveAiAgentConfig(...settingsNow()).agentFixNewIssues, made: repairs.found, cameBack: repairs.cameBack })
				.catch(err => this.logService.warn(`[TicketWorkflowRuntime] The new issues of AI Agent '${fieldLabel}' are not repaired: ${err instanceof Error ? err.message : String(err)}`));
		}
		const failed = record.stopReason !== 'done';
		return { output: record.output, record, ticketValue, ...(failed ? { error: `AI Agent '${fieldLabel}': ${record.error || record.stopReason}` } : {}) };
	}

	/** The open workspace with this code, or the one a folder lies in (CI-282: by its real place too). */
	private async _workspaceOf(ref: string): Promise<{ readonly name: string; readonly uri: URI } | undefined> {
		const isPath = ref.startsWith('/') || /^[A-Za-z]:/.test(ref);
		const all = await this.workspacesExplorerService.getWorkspaces();
		const named = all.find(w => isPath ? isEqualOrParent(URI.file(ref), w.uri) : (w.code ?? '').replace(/-0000$/i, '').toLowerCase() === ref.toLowerCase());
		for (const w of named || !isPath ? [] : all) {
			const real = await this.fileService.realpath(w.uri).catch(() => undefined);
			if (real && isEqualOrParent(URI.file(ref), real)) {
				return w;
			}
		}
		return named;
	}

	/** CI-284: what the user always allowed after the last run of a card ended, by its key. */
	/** CI-359 */
	private _projectTurns: ProjectTurns | undefined;
	private readonly _aiAgentGrantsAfterRun = new Map<string, ((ticketConfig: IAiAgentConfig, now: ReturnType<typeof effectiveAiAgentConfig>) => void)[]>();

	/** CI-313: `folder`: the ticket of the card, or of the workflow of its node, where it is now. */
	private _otherProblemsHost(place: string, card: { readonly id: string; readonly title: string }, workspace: URI, folder: (() => Promise<URI | undefined>) | undefined, isProtected: (folder: string) => Promise<boolean>, repairs?: IProblemRepairs & { readonly found: IFoundIssue[]; readonly cameBack: string[] }): IOtherProblemsHost {
		const at = localTimeText(new Date());
		let made: Promise<OtherProblemTickets> | undefined;
		// (the ticket engine imports this runtime: loaded on first use)
		const tickets = () => made ??= (async () => {
			const { TicketDataEngine } = await import('../../workspacesExplorer/browser/tools/ticketDataEngine.js');
			const store = new WorkspaceProblemTickets(workspace, this.instantiationService.createInstance(TicketDataEngine), this.workspacesExplorerService, this.fileService, isProtected);
			return new OtherProblemTickets(store, place, card, async () => {
				const now = await folder?.();
				const path = now && relativePath(workspace, now);
				return path ? store.find(path) : undefined;
			}, at, repairs);
		})();
		return {
			known: async () => (await tickets()).known(),
			save: async (problems, language) => {
				const host = await tickets(), record = await host.save(problems, language);
				repairs?.found.push(...host.made.splice(0));
				repairs?.cameBack.push(...host.cameBack.splice(0));
				return record;
			}
		};
	}

	/** CI-254: where the log of an AI Agent card's run goes: below its ticket, or below the workflow of its node. */
	private _aiAgentRunLogPlace(cardId: string, where: { readonly ticket?: { readonly folder: URI; readonly currentFolder?: () => Promise<URI | undefined> }; readonly node?: { readonly workflowUri: URI; readonly nodeId: string } }): { base: string; folder: () => Promise<URI | undefined> } | undefined {
		if (where.ticket) {
			const { folder, currentFolder } = where.ticket;
			return { base: runLogBase(cardId), folder: currentFolder ?? (async () => folder) };
		}
		if (where.node?.workflowUri.scheme === 'file') {
			const folder = runLogFolderOfWorkflow(where.node.workflowUri);
			return { base: runLogBase(cardId, where.node.nodeId), folder: async () => folder };
		}
		return undefined;
	}

	/**
	 * UI-173: writes the full record of an AI Agent node's run to `<workflow ticket>/.agents/ai_agent_runs/<node>-<card>.json`
	 * (the last run only, replaced each run) and returns where, for the node record; undefined when it cannot be written.
	 */
	private async _writeNodeFullAiAgentRun(workflowUri: URI, nodeId: string | undefined, cardId: string, record: IAiAgentRunRecord): Promise<{ file: string; id: string } | undefined> {
		if (!nodeId || workflowUri.scheme !== 'file') {
			return undefined;
		}
		try {
			let folder = /\.(json|workflow)$/i.test(workflowUri.path) ? URI.joinPath(workflowUri, '..') : workflowUri;
			if (!folder.path.endsWith('/.agents')) {
				folder = URI.joinPath(folder, '.agents');
			}
			const file = URI.joinPath(folder, AI_AGENT_NODE_RUNS_DIR, nodeFullRunFileName(nodeId, cardId));
			const id = generateUuid();
			await this.fileService.writeFile(file, VSBuffer.fromString(nodeFullRunFileText(record, id)));
			return { file: file.fsPath, id };
		} catch (err) {
			this.logService.warn(`[TicketWorkflowRuntime] Could not keep the full AI Agent run of node ${nodeId}: ${err instanceof Error ? err.message : String(err)}`);
			return undefined;
		}
	}

	/**
	 * CI-197: the memory block of an AI Agent card with "Read memory" ticked: the block Agent Central gets (the indexes of
	 * the User memory and of the card's workspace), read only unless "Change memory" is ticked too. Undefined when it
	 * cannot be built (the card runs without it).
	 */
	private async _aiAgentMemoryBlock(tools: readonly string[], wsCode: string | undefined, wsUri: URI | undefined): Promise<string | undefined> {
		try {
			const memory = this.instantiationService.invokeFunction(a => a.get(IAgentMemoryService));
			const block = await memory.buildPromptBlock(wsCode || wsUri?.fsPath, { canChange: tools.includes('memory.change') });
			this.logService.info(`[TicketWorkflowRuntime] Read memory: the AI Agent card gets the memory list of ${wsCode || wsUri?.fsPath || 'the current workspace'}.`);
			return block;
		} catch (err) {
			this.logService.warn(`[TicketWorkflowRuntime] Could not build the memory list of an AI Agent card: ${err instanceof Error ? err.message : String(err)}`);
			return undefined;
		}
	}

	/**
	 * CI-197: the AI Prompt card's "Use memory": the full text of the user's memories and those of the workspace that
	 * contains `near` (a ticket folder or the workspace), capped, with the note the card shows.
	 */
	private async _promptCardMemory(near: URI | undefined): Promise<ICardMemoryText | undefined> {
		try {
			let root: URI | undefined;
			if (near) {
				try {
					root = await this.workspacesExplorerService.findWorkspaceRootUri(near);
				} catch {
					root = near;
				}
			}
			const folder = root && /\.code-workspace$/i.test(root.path) ? URI.joinPath(root, '..') : root;
			const memory = this.instantiationService.invokeFunction(a => a.get(IAgentMemoryService));
			const text = buildCardMemoryText(await memory.loadPromptScopes(folder?.fsPath));
			this.logService.info(`[TicketWorkflowRuntime] Use memory: the AI Prompt card gets ${text.full} memories in full${text.listed ? ` and ${text.listed} as names only` : ''}.`);
			return text;
		} catch (err) {
			return { note: `Memory was not sent: it could not be read. Original error: ${err instanceof Error ? err.message : String(err)}`, full: 0, listed: 0 };
		}
	}

	/**
	 * CI-141: whether a ticket ID exists in the managed workspace whose code is the ID's prefix (undefined: no workspace
	 * has that code, so it cannot tell; e.g. "ISO-8601" in an answer is not reported).
	 */
	private async _aiAgentTicketExists(resolver: { resolveTicketPaths(workspaceUri: URI, ticketIdOrPath: string): Promise<unknown> }, id: string): Promise<boolean | undefined> {
		const code = id.replace(/-\d+$/, '').toLowerCase();
		let workspaces: { uri: URI; code?: string }[] = [];
		try {
			workspaces = await this.workspacesExplorerService.getWorkspaces();
		} catch {
			return undefined;
		}
		const ws = workspaces.find(w => (w.code || '').replace(/-0000$/i, '').toLowerCase() === code);
		if (!ws) {
			return undefined;
		}
		try {
			return !!(await resolver.resolveTicketPaths(ws.uri, id));
		} catch {
			return undefined;
		}
	}

	/**
	 * CI-220: a Quiz card in a ticket run. With quizGenerateOnRun on and no questions yet, it reads the ticked material
	 * and makes the questions with AI (saved as the ticket's own value); then it publishes the last submitted result.
	 */
	private async _runQuizCard(field: IRuntimeCustomField, fieldLabel: string, customMetadata: Record<string, string>, fields: readonly IRuntimeCustomField[], ticketFolder: URI): Promise<{ output: Record<string, unknown>; details: Record<string, unknown> }> {
		const own = normalizeQuizTicketValue(customMetadata[fieldLabel] ?? customMetadata[field.id]) ?? {};
		const template = pickQuizConfig(field);
		let config = effectiveQuizConfig(template, own);
		const details: Record<string, unknown> = {};
		if (config.quizGenerateOnRun === true && !(config.quizQuestions ?? []).length) {
			const env: IQuizEnv = this.instantiationService.invokeFunction(accessor => ({
				fileService: this.fileService,
				credentialService: (() => { try { return accessor.get(IAgentCredentialService); } catch { return undefined; } })(),
				voiceModelService: (() => { try { return accessor.get(IVoiceModelService); } catch { return undefined; } })(),
				ticketFolder,
				mediaRoot: URI.joinPath(ticketFolder, 'attachments'),
				otherCards: fields.filter(f => f !== field && f.id !== 'title' && f.id !== 'description').map(f => ({ label: f.label || f.id, type: String(f.type || ''), value: String(customMetadata[f.label || f.id] ?? customMetadata[f.id] ?? ''), field: f as unknown as Record<string, unknown> }))
			}));
			const { docs, errors } = await readChosenMaterials(env, config);
			if (!docs.length) {
				throw new Error(`Quiz '${fieldLabel}': no material to make questions from.${errors.length ? ` ${errors.join(' ')}` : ' Paste text into the card or attach a file to the ticket.'}`);
			}
			const res = await generateQuizQuestions(env, config, docs, []);
			config = { ...config, quizQuestions: res.questions };
			customMetadata[fieldLabel] = JSON.stringify(quizOwnSettings(template, config, own));
			details.generated = res.questions.length;
			details.model = `${res.model.providerId ? `${res.model.providerId} / ` : ''}${res.model.modelId}`;
			if (res.problems.length || errors.length) {
				details.problems = [...errors, ...res.problems];
			}
			if (res.notes.length) {
				details.aiNotes = res.notes; // CI-229: where the AI followed the card's instructions over its settings
			}
			this.logService.info(`[TicketWorkflowRuntime] Quiz '${fieldLabel}': made ${res.questions.length} question(s) with ${details.model} (${res.calls} call(s))${res.notes.length ? `; note from the AI: ${res.notes.join(' ')}` : ''}`);
		}
		const output = quizMainOutput(config, own);
		return { output, details: { ...details, summary: output.summary } };
	}

	/**
	 * CI-221: after an AI Prompt card's first answer (a ticket or a node run): the template's follow-up prompts in order,
	 * then the answer check, with up to "Fix attempts on failure" fix requests. Undefined when the card has neither.
	 */
	private async _promptConversationAfterFirstAnswer(field: ICustomField, fieldLabel: string, first: IPromptTurn, contextVariables: Record<string, unknown>, model: { modelId: string; providerId?: string; credentialId?: string; thinking?: AgentEffort }, python: { workspaceUri: URI; ticketUri: URI; runOrigin?: ITicketRunOrigin; token?: CancellationToken; ai?: ILimitedStart }): Promise<IPromptConversationResult | undefined> {
		const followUps = promptFollowUpsOf(field).map(f => {
			const text = this._interpolateVariables(f, contextVariables);
			this._assertPromptVariablesResolved(fieldLabel, f, text);
			return text;
		});
		const check = promptCheckOf(field);
		if (!followUps.length && !check) {
			return undefined;
		}
		const startEpoch = this._cancelEpoch;
		return continuePromptConversation([first], followUps, check, promptFixAttemptsOf(field), {
			send: async (history, message) => {
				const answer = await this._executePrompt(model.modelId, message, model.providerId, model.credentialId, history, model.thinking);
				if (!answer || answer.startsWith('[AI Execution Error') || answer.startsWith('[AI Service Error') || answer.startsWith('[AI Execution Notice')) {
					throw new Error(answer || 'The model sent no answer.');
				}
				return answer;
			},
			runPython: async (script, timeLimitSec) => this.executePythonScript(python.workspaceUri, python.ticketUri, '', script, {}, undefined, python.runOrigin, { timeLimitSec, ...(python.token ? { token: python.token } : {}), ai: python.ai }),
			isCancelled: () => this._cancelEpoch !== startEpoch
		});
	}

	private async _executePrompt(modelId: string, promptText: string, targetProviderId?: string, credentialId?: string, history?: readonly IPromptHistoryMessage[], thinking?: AgentEffort): Promise<string> {
		const startEpoch = this._cancelEpoch;
		const controller = new AbortController();
		this._activeAbortControllers.add(controller);
		const abortPromise = new Promise<never>((_, reject) => {
			if (controller.signal.aborted) {
				reject(new Error('AI Prompt execution cancelled by Stop request'));
				return;
			}
			controller.signal.addEventListener('abort', () => {
				reject(new Error('AI Prompt execution cancelled by Stop request'));
			}, { once: true });
		});

		try {
			const credService = this.instantiationService.invokeFunction(accessor => {
				try { return accessor.get(IAgentCredentialService); } catch { return undefined; }
			});

			if (credService && credService.executePrompt) {
				const res = await Promise.race([
					credService.executePrompt(modelId, promptText, undefined, targetProviderId, credentialId || undefined, history, thinking),
					abortPromise
				]);
				if (res.success && res.text) {
					return res.text;
				} else if (res.error) {
					this.logService.warn(`[TicketWorkflowRuntime] AI Prompt execution warning: ${res.error}`);
					return `${res.noAnswer ? AI_NO_ANSWER : '[AI Execution Error: '}${res.error}]`;
				}
			}
		} catch (e) {
			if (this._cancelEpoch !== startEpoch || controller.signal.aborted) {
				throw new Error('AI Prompt execution cancelled by Stop request');
			}
			this.logService.warn(`[TicketWorkflowRuntime] IAgentCredentialService error:`, e);
			return `[AI Service Error: ${e.message || String(e)}]`;
		} finally {
			this._activeAbortControllers.delete(controller);
		}

		return `[AI Execution Notice: Credential not configured for ${modelId}]`;
	}

	private _parseJsonOrPythonListField(val: unknown): unknown[] {
		if (Array.isArray(val)) { return val; }
		if (val === null || val === undefined) { return []; }
		const s = String(val).trim();
		if (!s || s === '[]' || s.toLowerCase() === 'null' || s.toLowerCase() === 'none') { return []; }
		try {
			const parsed = JSON.parse(s);
			if (Array.isArray(parsed)) { return parsed; }
		} catch { }
		if (s.startsWith('[') && s.endsWith(']')) {
			const inner = s.slice(1, -1).trim();
			if (!inner) { return []; }
			const items: string[] = [];
			let i = 0;
			while (i < inner.length) {
				while (i < inner.length && (inner[i] === ' ' || inner[i] === '\t' || inner[i] === '\n' || inner[i] === '\r' || inner[i] === ',')) {
					i++;
				}
				if (i >= inner.length) { break; }
				const quote = inner[i];
				if (quote === '\'' || quote === '"') {
					i++;
					let buf = '';
					while (i < inner.length) {
						if (inner[i] === '\\' && i + 1 < inner.length) {
							const nextCh = inner[i + 1];
							if (nextCh === 'n') { buf += '\n'; }
							else if (nextCh === 't') { buf += '\t'; }
							else if (nextCh === 'r') { buf += '\r'; }
							else { buf += nextCh; }
							i += 2;
						} else if (inner[i] === quote) {
							i++;
							break;
						} else {
							buf += inner[i];
							i++;
						}
					}
					items.push(buf);
				} else {
					let end = i;
					while (end < inner.length && inner[end] !== ',') { end++; }
					const token = inner.slice(i, end).trim();
					if (token) { items.push(token); }
					i = end + 1;
				}
			}
			return items;
		}
		return [s];
	}

	/**
	 * CI-196 (ANYAG-0856): an AI Prompt card that refers to a table / query result and only asks for its rows as a JSON
	 * array gets them copied exactly with no model call. Whether the prompt asks only that is judged by meaning
	 * (tableCopyRunner.ts, cached by the prompt text); undefined: the card asks its model as usual. The note goes on the
	 * card's result.
	 */
	private async _aiPromptTableCopy(rawPrompt: string, contextVariables: Record<string, unknown>, customMetadata: Record<string, string> | undefined, card: { credentialId?: string; providerId?: string; modelId?: string }): Promise<{ json: string; note: string } | undefined> {
		const found: { ref?: string; rows?: number; columns?: string[] } = {};
		const json = this._tryExtractJsonRecordsFromTablePrompt(rawPrompt, contextVariables, customMetadata, true, found);
		if (json === undefined || !found.ref) {
			return undefined;
		}
		const judged = await this.instantiationService.invokeFunction(accessor => {
			let storage: IStorageService | undefined;
			try { storage = accessor.get(IStorageService); } catch { storage = undefined; }
			return judgeTableCopy({ credentials: accessor.get(IAgentCredentialService), transport: this._aiAgentTransport(), priceOf: inputPriceReader(storage), store: storageJudgeStore(storage), auto: storage ? isAutoModelOn(storage) : true }, { prompt: rawPrompt, table: found.ref!, columns: found.columns ?? [], ...card });
		}).catch(() => undefined);
		if (!judged?.copy) {
			return undefined;
		}
		return { json, note: tableCopyNote(found.ref, found.rows ?? 0, judged.model, judged.reason) };
	}

	private _tryExtractJsonRecordsFromTablePrompt(
		rawPrompt: string,
		contextVariables: Record<string, unknown>,
		customMetadata?: Record<string, string>,
		forceFallback: boolean = false,
		found?: { ref?: string; rows?: number; columns?: string[] }
	): string | undefined {
		if (!rawPrompt) { return undefined; }
		// CI-196 (ANYAG-0856): the prompt's words never decide to skip the model (the word patterns were removed): the
		// copy is made when the model's error / cut answer needs it (forceFallback), or when the table copy check judged
		// by meaning that the prompt only asks for the rows (_aiPromptTableCopy)
		if (!forceFallback) {
			return undefined;
		}

		const tokenRegex = /@?\{\{?([^{}]+)\}?\}/g;
		let match: RegExpExecArray | null;
		let foundTableRows: unknown[] | undefined;
		let foundTableSuccess = true;
		let foundTableRef = false;

		while ((match = tokenRegex.exec(rawPrompt)) !== null) {
			const rawKey = match[1].trim();
			const cleanK = this._cleanKey(rawKey);
			let candidate = contextVariables[rawKey] ?? contextVariables[cleanK];
			if (candidate === undefined && customMetadata) {
				candidate = customMetadata[rawKey] ?? customMetadata[cleanK];
			}
			if (candidate === undefined) {
				const lowerKey = rawKey.toLowerCase();
				for (const [ck, cv] of Object.entries(contextVariables)) {
					if (ck.toLowerCase() === lowerKey && cv !== undefined) {
						candidate = cv;
						break;
					}
				}
			}
			if (candidate === undefined) { continue; }

			let parsedCand = candidate;
			if (typeof candidate === 'string') {
				const trimmed = candidate.trim();
				if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
					try { parsedCand = JSON.parse(trimmed); } catch { }
				}
			}

			if (found) {
				found.ref = rawKey;
			}
			if (Array.isArray(parsedCand)) {
				foundTableRef = true;
				foundTableRows = parsedCand;
				foundTableSuccess = true;
				break;
			} else if (isWorkflowRecord(parsedCand) && (Reflect.has(parsedCand, 'rows') || Reflect.has(parsedCand, 'sqlOutput') || Reflect.has(parsedCand, 'dbEngine'))) {
				foundTableRef = true;
				const sqlOut = String(parsedCand.sqlOutput || parsedCand.output || '').trim();
				foundTableSuccess = !/^Status:\s*FAILED\b/i.test(sqlOut);
				if (Array.isArray(parsedCand.rows) && parsedCand.rows.length > 0) {
					foundTableRows = parsedCand.rows;
				} else {
					const rowsKey = `${cleanK}_rows`;
					if (Array.isArray(contextVariables[rowsKey]) && contextVariables[rowsKey].length > 0) {
						foundTableRows = contextVariables[rowsKey];
					} else {
						foundTableRows = [];
					}
				}
				break;
			}
		}

		if (!foundTableRef) { return undefined; }
		if (found) {
			found.rows = foundTableSuccess && Array.isArray(foundTableRows) ? foundTableRows.length : 0;
			found.columns = Array.isArray(foundTableRows) && isWorkflowRecord(foundTableRows[0]) ? Object.keys(foundTableRows[0]) : [];
		}
		if (!foundTableSuccess || !Array.isArray(foundTableRows) || foundTableRows.length === 0) {
			return '[]';
		}

		let templateObj: Record<string, unknown> | undefined;
		const structMatch = rawPrompt.match(/\[\s*(\{\s*"[^"]+"\s*:[\s\S]*?\})\s*\]/);
		if (structMatch && structMatch[1]) {
			try {
				const parsed = JSON.parse(structMatch[1]);
				if (isWorkflowRecord(parsed) && !Array.isArray(parsed)) {
					templateObj = parsed;
				}
			} catch { }
		}

		const arrayFields = new Set<string>(['what_to_do', 'require_base', 'require_bonus', 'keywords']);
		if (templateObj) {
			for (const [tk, tv] of Object.entries(templateObj)) {
				if (Array.isArray(tv)) {
					arrayFields.add(tk);
				}
			}
		}
		const ruleMatches = rawPrompt.matchAll(/`([a-zA-Z0-9_]+)`/g);
		if (/from\s+json\s+strings\s+into\s+arrays/i.test(rawPrompt)) {
			for (const rm of ruleMatches) {
				if (rm[1] && templateObj && Array.isArray(templateObj[rm[1]])) {
					arrayFields.add(rm[1]);
				}
			}
		}

		const sampleRow = isWorkflowRecord(foundTableRows[0]) ? foundTableRows[0] : {};
		const templateKeys = templateObj ? Object.keys(templateObj) : [];
		const matchingTemplateKeys = templateKeys.filter(k => hasWorkflowProperty(sampleRow, k));
		const useTemplateKeys = templateKeys.length >= 2 && matchingTemplateKeys.length >= 2;

		const normalizedRows = foundTableRows.map(row => {
			if (!isWorkflowRecord(row)) { return row; }
			const outRow: Record<string, unknown> = {};
			const keysToCopy = useTemplateKeys ? templateKeys : Object.keys(row).filter(k => !(k === 'id' && row.id === null));
			for (const k of keysToCopy) {
				const rawV = row[k];
				if (arrayFields.has(k)) {
					outRow[k] = this._parseJsonOrPythonListField(rawV);
				} else {
					outRow[k] = (rawV !== undefined && rawV !== null) ? rawV : null;
				}
			}
			return outRow;
		});

		return JSON.stringify(normalizedRows, null, 2);
	}

	/**
	 * Strictly sanitizes and validates component business output against the Template Schema contract.
	 * Strips away transport and diagnostic envelopes (status, statusText, ok, headers, durationMs, exitCode)
	 * so that only pure business payload is returned as output and passed downstream.
	 */
	public validateAndSanitizeComponentOutput(fieldType: CustomFieldType | string | undefined, field: ICustomField | undefined, rawVal: unknown): unknown {
		if (rawVal === undefined || rawVal === null) {
			return rawVal;
		}

		// 1. HTTP Request Component:
		// Ensure output NEVER contains the transport metadata envelope { status: 200, ok: true, headers, ... }
		const isHttpEnvelope = isWorkflowRecord(rawVal) && !Array.isArray(rawVal) &&
			((Reflect.has(rawVal, 'status') || Reflect.has(rawVal, 'statusText') || Reflect.has(rawVal, 'ok')) && (Reflect.has(rawVal, 'data') || Reflect.has(rawVal, 'body') || Reflect.has(rawVal, 'rawText') || Reflect.has(rawVal, 'headers')));

		if (fieldType === 'http_request' || isHttpEnvelope) {
			if (isWorkflowRecord(rawVal) && !Array.isArray(rawVal)) {
				if (rawVal.data !== undefined && rawVal.data !== null) {
					return rawVal.data;
				}
				if (rawVal.body !== undefined && rawVal.body !== null) {
					return rawVal.body;
				}
				if (rawVal.rawText !== undefined && rawVal.rawText !== null) {
					return rawVal.rawText;
				}
				if (rawVal.httpResponseData !== undefined && rawVal.httpResponseData !== null) {
					return rawVal.httpResponseData;
				}
				if (rawVal.httpResponseBody !== undefined && rawVal.httpResponseBody !== null) {
					return rawVal.httpResponseBody;
				}
			}
			return rawVal;
		}

		// 2. Python Script Component:
		if ((fieldType === 'python' || !fieldType) && isWorkflowRecord(rawVal) && !Array.isArray(rawVal)) {
			if (Reflect.has(rawVal, 'result') && (Reflect.has(rawVal, 'pythonCode') || Reflect.has(rawVal, 'code') || Reflect.has(rawVal, 'exitCode') || Reflect.has(rawVal, 'output') || Reflect.has(rawVal, 'externalScripts'))) {
				return rawVal.result !== undefined ? rawVal.result : (rawVal.output || '');
			}
		}

		// 3. Table / SQL Component:
		if ((fieldType === 'table' || !fieldType) && isWorkflowRecord(rawVal) && !Array.isArray(rawVal)) {
			if (Array.isArray(rawVal.rows) && (Reflect.has(rawVal, 'columns') || Reflect.has(rawVal, 'dbEngine') || Reflect.has(rawVal, 'sqlOutput'))) {
				return rawVal.rows;
			}
		}

		// 4. Browser Component:
		if ((fieldType === 'browser' || !fieldType) && isWorkflowRecord(rawVal) && !Array.isArray(rawVal)) {
			if (Reflect.has(rawVal, 'content') && (Reflect.has(rawVal, 'url') || Reflect.has(rawVal, 'defaultUrl'))) {
				return rawVal.content;
			}
		}

		// 5. Prompt Component:
		if ((fieldType === 'prompt' || !fieldType) && isWorkflowRecord(rawVal) && !Array.isArray(rawVal)) {
			if (Reflect.has(rawVal, 'output') && (Reflect.has(rawVal, 'prompt') || Reflect.has(rawVal, 'preInjectedPrompt') || Reflect.has(rawVal, 'userPrompt') || Reflect.has(rawVal, 'userPrompts'))) {
				return rawVal.output;
			}
		}

		// 6. SSH Component:
		if ((fieldType === 'ssh' || !fieldType) && isWorkflowRecord(rawVal) && !Array.isArray(rawVal)) {
			if (Reflect.has(rawVal, 'jsonOutput') && (Reflect.has(rawVal, 'host') || Reflect.has(rawVal, 'commands') || Reflect.has(rawVal, 'resolvedCommands'))) {
				return rawVal.jsonOutput;
			}
		}

		return rawVal;
	}

	private _formatOutputValue(rawVal: unknown, format: string): unknown {
		if (rawVal === undefined || rawVal === null) { return ''; }
		const sanitizedVal = this.validateAndSanitizeComponentOutput(undefined, undefined, rawVal);
		if (isWorkflowRecord(sanitizedVal)) {
			if (!Array.isArray(sanitizedVal) && (Reflect.has(sanitizedVal, 'sqlOutput') || (Reflect.has(sanitizedVal, 'columns') && Reflect.has(sanitizedVal, 'rows')) || Reflect.has(sanitizedVal, 'dbEngine'))) {
				const sqlOutStr = typeof sanitizedVal.sqlOutput === 'string' ? sanitizedVal.sqlOutput.trim() : '';
				if (Array.isArray(sanitizedVal.rows) && sanitizedVal.rows.length > 0) {
					return sanitizedVal.rows;
				}
				if (sqlOutStr !== '') {
					return sqlOutStr;
				}
				if (Array.isArray(sanitizedVal.rows)) {
					return sanitizedVal.rows;
				}
				if (typeof sanitizedVal.output === 'string' && sanitizedVal.output.trim() !== '' && !sanitizedVal.output.trim().startsWith('{"columns":')) {
					return sanitizedVal.output.trim();
				}
				return '';
			}
			return sanitizedVal;
		}

		const str = String(sanitizedVal).trim();
		if (/^Status:\s*(SUCCESS|FAILED)\b/i.test(str) || str.includes('--- [Resolved SQL Statement] ---')) {
			return str;
		}
		if (format === 'json' || format === 'table') {
			try {
				return JSON.parse(str);
			} catch {
				const match = str.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
				if (match && match[1]) {
					try {
						return JSON.parse(match[1].trim());
					} catch { }
				}
				const firstBrace = str.indexOf('{');
				const lastBrace = str.lastIndexOf('}');
				if (firstBrace !== -1 && lastBrace > firstBrace) {
					try {
						return JSON.parse(str.substring(firstBrace, lastBrace + 1));
					} catch { }
				}
				const firstBracket = str.indexOf('[');
				const lastBracket = str.lastIndexOf(']');
				if (firstBracket !== -1 && lastBracket > firstBracket) {
					try {
						return JSON.parse(str.substring(firstBracket, lastBracket + 1));
					} catch { }
				}
			}
		}
		return str;
	}

	private _parseOutputFieldValue(rawVal: unknown): unknown {
		if (rawVal === undefined || rawVal === null) { return null; }
		if (typeof rawVal === 'object') { return rawVal; }
		const str = String(rawVal).trim();
		if (!str || str.startsWith('(Pending AI Execution') || str === '(Python script ready)') {
			return null;
		}
		if (/^Status:\s*(SUCCESS|FAILED)\b/i.test(str) || str.includes('--- [Resolved SQL Statement] ---')) {
			return str;
		}
		if ((str.startsWith('{') && str.endsWith('}')) || (str.startsWith('[') && str.endsWith(']'))) {
			try {
				return JSON.parse(str);
			} catch { }
		}
		const fenceMatch = str.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i) || str.match(/```json\s*([\s\S]*?)\s*```/i);
		if (fenceMatch && fenceMatch[1]) {
			const inner = fenceMatch[1].trim();
			if ((inner.startsWith('{') && inner.endsWith('}')) || (inner.startsWith('[') && inner.endsWith(']'))) {
				try {
					return JSON.parse(inner);
				} catch { }
			}
		}
		return str;
	}

	private _extractCleanRealizedValueFromMeta(rawMeta: unknown): unknown {
		if (rawMeta === undefined || rawMeta === null) { return null; }
		if (isWorkflowRecord(rawMeta)) { // (null was handled above)
			if (Array.isArray(rawMeta)) { return rawMeta; }
			if (Array.isArray(rawMeta.rows) || Reflect.has(rawMeta, 'sqlOutput') || (Reflect.has(rawMeta, 'columns') && Reflect.has(rawMeta, 'dbEngine'))) {
				const sqlOutStr = typeof rawMeta.sqlOutput === 'string' ? rawMeta.sqlOutput.trim() : '';
				if (Array.isArray(rawMeta.rows) && rawMeta.rows.length > 0) {
					return rawMeta.rows;
				}
				if (sqlOutStr !== '') {
					return sqlOutStr;
				}
				return Array.isArray(rawMeta.rows) ? rawMeta.rows : null;
			}
			if (rawMeta.prompt !== undefined || rawMeta.preInjectedPrompt !== undefined || rawMeta.userPrompt !== undefined || rawMeta.userPrompts !== undefined) {
				const out = rawMeta.output !== undefined ? String(rawMeta.output).trim() : '';
				return out ? this._parseOutputFieldValue(out) : null;
			}
			if (rawMeta.pythonCode !== undefined || rawMeta.code !== undefined || rawMeta.pythonPath !== undefined) {
				if (rawMeta.result !== undefined && rawMeta.result !== null && (typeof rawMeta.result !== 'string' || rawMeta.result.trim() !== '')) {
					return this._parseOutputFieldValue(rawMeta.result);
				}
				const out = rawMeta.output !== undefined ? String(rawMeta.output).trim() : '';
				return out ? this._parseOutputFieldValue(out) : null;
			}
			if (rawMeta.url !== undefined && rawMeta.content !== undefined) {
				const c = String(rawMeta.content).trim();
				return c ? this._parseOutputFieldValue(c) : null;
			}
			if (isHttpTicketValue(rawMeta)) {
				const httpVal = normalizeHttpTicketValue(rawMeta) ?? {};
				const httpPayload = httpVal.httpResponseData !== undefined && httpVal.httpResponseData !== null ? httpVal.httpResponseData : httpVal.httpResponseBody;
				return httpPayload !== undefined && httpPayload !== null ? this._parseOutputFieldValue(httpPayload) : null;
			}
			if (isSshTicketValue(rawMeta)) {
				const sshVal = normalizeSshTicketValue(rawMeta) ?? {};
				const maxLines = Number(sshVal.sshOutputLines) > 0 ? Number(sshVal.sshOutputLines) : 50;
				if (Array.isArray(sshVal.sshLastRawEntries) && sshVal.sshLastRawEntries.length > 0) {
					return buildSshCommandsJsonObject(sshVal.sshLastRawEntries, maxLines);
				}
				const sliced = sshTicketValueOutputText(sshVal);
				return sliced ? this._parseOutputFieldValue(sliced) : {};
			}
			if (isGitTicketValue(rawMeta)) {
				return gitTicketValueOutputText(rawMeta);
			}
			if (isShellTicketValue(rawMeta)) {
				return shellTicketValueOutputText(rawMeta);
			}
			if (rawMeta.text !== undefined) {
				const t = String(rawMeta.text).trim();
				return t ? this._parseOutputFieldValue(t) : null;
			}
			if (rawMeta.output !== undefined) {
				const o = String(rawMeta.output).trim();
				return o ? this._parseOutputFieldValue(o) : null;
			}
			if (rawMeta.result !== undefined) {
				return this._parseOutputFieldValue(rawMeta.result);
			}
			return rawMeta;
		}
		if (typeof rawMeta === 'string') {
			const trimmed = rawMeta.trim();
			if (!trimmed) { return null; }
			if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
				try {
					const parsed = JSON.parse(trimmed);
					return this._extractCleanRealizedValueFromMeta(parsed);
				} catch { }
			}
			return this._parseOutputFieldValue(trimmed);
		}
		return rawMeta;
	}

	/** Whether an output expression is just this card: {report}, {{report}}, @report, report. */
	private _isReferenceTo(expression: string, card: IRuntimeCustomField): boolean {
		const m = /^(?:\{\{\s*([^{}]+?)\s*\}\}|\{\s*([^{}]+?)\s*\}|@?([a-zA-Z_][a-zA-Z0-9_]*))$/.exec(expression);
		const ref = m?.[1] ?? m?.[2] ?? m?.[3];
		const label = card.label || card.id;
		return !!ref && [card.id, label, card.outputVariableName, generateSmartPythonVarName(label, card.type), ...getPreviousLabels(card)].some(n => !!n && (n === ref || this._cleanKey(n) === ref));
	}

	/** The value a ticket has for a card, under its title, its id or an earlier title; never one that belongs to another card. */
	private _storedCardValue(metadata: Record<string, string>, card: IRuntimeCustomField, cards: readonly IRuntimeCustomField[]): string | undefined {
		const norm = (n: string) => n.replace(/_/g, ' ').toLowerCase();
		const names = [card.label, card.id, card.id.replace(/_/g, ' '), ...getPreviousLabels(card)].filter(n => !!n);
		const ofOthers = new Set(cards.filter(c => c !== card).map(c => c.label || c.id));
		const has = (k: string) => (k === card.label || !ofOthers.has(k)) && metadata[k] !== undefined && String(metadata[k]).trim() !== '';
		const key = names.find(has) ?? Object.keys(metadata).find(k => has(k) && names.some(n => norm(n) === norm(k)));
		return key === undefined ? undefined : metadata[key];
	}

	/**
	 * Strictly extracts the OUTPUT component's fields if and only if the ticket template (or metadata) defines an OUTPUT component.
	 * - Returns null (None) if the ticket's template has NO 'output' component.
	 * - Returns a dictionary mapping each output field label to its value (or null/None if that field's value is missing/empty).
	 */
	private _extractStrictOutputsComponent(metadata: Record<string, string>, schema?: ICustomModule): Record<string, unknown> | null {
		const outputFields = schema?.fields?.filter(f => f.type === 'output') || [];

		// Collect any saved Output JSON maps in customMetadata (e.g. "Output", "Output 1", "output_1")
		const savedOutputRecords: Record<string, unknown> = {};
		const candidateOutKeys = new Set<string>(['Output', 'Output 1', 'output', 'output_1', 'Result', 'result']);
		for (const ofield of outputFields) {
			if (ofield.label) { candidateOutKeys.add(ofield.label); }
			if (ofield.id) {
				candidateOutKeys.add(ofield.id);
				candidateOutKeys.add(ofield.id.replace(/_/g, ' '));
			}
		}
		for (const [mk, mv] of Object.entries(metadata || {})) {
			const isOutKey = candidateOutKeys.has(mk) || /^output(\s+\d+|_\d+)?$/i.test(mk.trim());
			if (isOutKey && typeof mv === 'string' && mv.trim().startsWith('{')) {
				try {
					const parsed = JSON.parse(mv.trim());
					if (isWorkflowRecord(parsed) && !Array.isArray(parsed)) {
						for (const [k, v] of Object.entries(parsed)) {
							if (k === 'outputSpecs' || k === 'output_specs') { continue; }
							savedOutputRecords[k] = v;
						}
					}
				} catch { }
			}
		}

		// If schema has NO output/result component:
		if (outputFields.length === 0) {
			// 1. If ticket saved an Output record in metadata, return it
			if (Object.keys(savedOutputRecords).length > 0) {
				return savedOutputRecords;
			}
			// 2. Otherwise return all non-system metadata fields of the ticket as the outputs dictionary
			if (isWorkflowRecord(metadata) && Object.keys(metadata).length > 0) {
				const fallbackRes: Record<string, unknown> = {};
				for (const [k, v] of Object.entries(metadata)) {
					if (k && !k.startsWith('__') && k !== 'outputSpecs' && k !== 'output_specs') {
						fallbackRes[k] = this._extractCleanRealizedValueFromMeta(v);
					}
				}
				if (Object.keys(fallbackRes).length > 0) {
					return fallbackRes;
				}
			}
			return null;
		}

		const result: Record<string, unknown> = {};
		const lookupFieldMeta = (fieldKey: string, label: string): string | undefined => {
			const candidates: string[] = [];
			const pushCand = (c?: string) => {
				const t = (c || '').trim();
				if (t && !candidates.includes(t)) { candidates.push(t); }
			};
			pushCand(label);
			pushCand(fieldKey);

			if (schema?.fields) {
				const matchedField = schema.fields.find(f => {
					if (f.type === 'output') { return false; }
					const prevs: string[] = getPreviousLabels(f);
					return (
						f.label === label ||
						f.label === fieldKey ||
						f.id === fieldKey ||
						f.id === label ||
						prevs.includes(label) ||
						prevs.includes(fieldKey) ||
						f.id.replace(/_/g, ' ').toLowerCase() === fieldKey.replace(/_/g, ' ').toLowerCase() ||
						f.id.replace(/_/g, ' ').toLowerCase() === label.replace(/_/g, ' ').toLowerCase()
					);
				});
				if (matchedField) {
					pushCand(matchedField.label);
					pushCand(matchedField.id);
					pushCand(matchedField.id.replace(/_/g, ' '));
					const prevs: string[] = getPreviousLabels(matchedField);
					for (const pl of prevs) {
						pushCand(pl);
					}
				}
			}

			for (const c of candidates) {
				if (metadata[c] !== undefined && String(metadata[c]).trim() !== '') {
					return metadata[c];
				}
			}
			const lowerSet = new Set(candidates.map(c => c.toLowerCase()));
			const normSet = new Set(candidates.map(c => c.replace(/_/g, ' ').toLowerCase()));
			for (const [mk, mv] of Object.entries(metadata)) {
				if (mv !== undefined && String(mv).trim() !== '') {
					const ml = mk.toLowerCase();
					const mn = mk.replace(/_/g, ' ').toLowerCase();
					if (lowerSet.has(ml) || normSet.has(mn)) {
						return mv;
					}
				}
			}
			return undefined;
		};

		const lookupSavedRecord = (fieldKey: string, label: string, ofOthers: ReadonlySet<string>): unknown => {
			const candidates = [label, fieldKey];
			if (schema?.fields) {
				const mf = schema.fields.find(f =>
					f.type !== 'output' && (
						f.label === label || f.label === fieldKey || f.id === fieldKey || f.id === label
					)
				);
				if (mf) {
					if (mf.label) { candidates.push(mf.label); }
					if (mf.id) {
						candidates.push(mf.id);
						candidates.push(mf.id.replace(/_/g, ' '));
					}
				}
			}
			for (const c of candidates) {
				if (c && !ofOthers.has(c) && savedOutputRecords[c] !== undefined) { return savedOutputRecords[c]; }
			}
			const lowerSet = new Set(candidates.filter(Boolean).map(c => c.toLowerCase()));
			for (const [sk, sv] of Object.entries(savedOutputRecords)) {
				if (ofOthers.has(sk)) { continue; }
				if (lowerSet.has(sk.toLowerCase()) || lowerSet.has(sk.replace(/_/g, ' ').toLowerCase())) {
					return sv;
				}
			}
			return undefined;
		};

		// Collect all enabled outputSpecs across output fields
		const specsToProcess: IOutputSpec[] = [];
		for (const ofield of outputFields) {
			if (Array.isArray(ofield.outputSpecs) && ofield.outputSpecs.length > 0) {
				for (const s of ofield.outputSpecs) {
					if (s.enabled !== false) {
						specsToProcess.push(s);
					}
				}
			} else if (schema?.fields) {
				// Default when outputSpecs was not explicitly customized: include all non-output fields in schema
				for (const f of schema.fields) {
					if (f.type !== 'output') {
						specsToProcess.push({
							fieldKey: f.label || f.id,
							label: f.label || f.id,
							enabled: true,
							defaultFormat: 'table'
						});
					}
				}
			}
		}

		if (specsToProcess.length > 0) {
			const fieldAliases: Record<string, string> = {};
			// CI-173: each item also under its own name, the one a run saves it under ("document" of the card "Report")
			const ownNameOf = (s: IOutputSpec) => (s.label || s.varName || s.fieldKey || '').trim();
			const ownNames = specsToProcess.map(ownNameOf);
			const byOwnName: Record<string, unknown> = {};
			const cards = (schema?.fields ?? []).filter(f => f.type !== 'output');
			const cardNamed = (name: string) => cards.find(f => f.label === name) ?? cards.find(f => f.id === name) ?? cards.find(f => getPreviousLabels(f).includes(name));
			for (const spec of specsToProcess) {
				let outKey = spec.label || spec.fieldKey;
				const ownName = ownNameOf(spec);
				// (the card the item takes its value from comes before a card that only has the name of the item)
				const matchedField = (spec.fieldKey ? cardNamed(spec.fieldKey) : undefined) ?? cardNamed(outKey);
				if (matchedField) {
					const canonicalLabel = matchedField.label || outKey;
					if (outKey !== canonicalLabel) {
						fieldAliases[outKey] = canonicalLabel;
					}
					if (spec.fieldKey && spec.fieldKey !== canonicalLabel) {
						fieldAliases[spec.fieldKey] = canonicalLabel;
					}
					if (matchedField.id && matchedField.id !== canonicalLabel) {
						fieldAliases[matchedField.id] = canonicalLabel;
					}
					if (matchedField.outputVariableName && matchedField.outputVariableName !== canonicalLabel) {
						fieldAliases[matchedField.outputVariableName] = canonicalLabel;
					}
					const prevs: string[] = getPreviousLabels(matchedField);
					for (const pl of prevs) {
						if (pl && pl !== canonicalLabel) {
							fieldAliases[pl] = canonicalLabel;
						}
					}
					outKey = canonicalLabel;
				}
				let resolvedVal: unknown = null;

				// 1. Check live primitive field metadata first so manual runs in the ticket UI are always reflected
				// (an item with an expression has the value of a card only when the expression is that card)
				const expression = (spec.sourceExpression || '').trim();
				const card = !expression || (matchedField && this._isReferenceTo(expression, matchedField)) ? matchedField : undefined;
				const rawMeta = card ? this._storedCardValue(metadata, card, cards) : expression ? undefined : lookupFieldMeta(spec.fieldKey, outKey);
				if (rawMeta !== undefined) {
					resolvedVal = this._extractCleanRealizedValueFromMeta(rawMeta);
				}

				// 2. Fallback to saved Output record if live field metadata was empty
				if (resolvedVal === null || resolvedVal === undefined || resolvedVal === '') {
					const savedRec = Object.hasOwn(savedOutputRecords, ownName) ? savedOutputRecords[ownName]
						: lookupSavedRecord(spec.fieldKey, outKey, new Set(ownNames.filter(n => n !== ownName)));
					if (savedRec !== undefined && savedRec !== null) {
						resolvedVal = this._extractCleanRealizedValueFromMeta(savedRec);
					}
				}

				const sanitizedVal = (resolvedVal !== undefined && resolvedVal !== '') ? this.validateAndSanitizeComponentOutput(card?.type, card, resolvedVal) : null;
				if (ownName) {
					byOwnName[ownName] = sanitizedVal;
					result[ownName] = sanitizedVal;
				}
				result[outKey] = sanitizedVal;
				if (spec.fieldKey && spec.fieldKey !== outKey) {
					result[spec.fieldKey] = sanitizedVal;
				}
				if (matchedField?.outputVariableName && matchedField.outputVariableName !== outKey) {
					result[matchedField.outputVariableName] = sanitizedVal;
				}
			}
			// (the name of an item can be the title of the card of another item)
			Object.assign(result, byOwnName);
			if (Object.keys(fieldAliases).length > 0) {
				result['__field_aliases__'] = fieldAliases;
			}
			return result;
		}

		// Fallback if schema wasn't available but savedOutputRecords exists
		if (Object.keys(savedOutputRecords).length > 0) {
			for (const [k, v] of Object.entries(savedOutputRecords)) {
				const resolved = this._extractCleanRealizedValueFromMeta(v);
				result[k] = (resolved !== undefined && resolved !== '') ? this.validateAndSanitizeComponentOutput(undefined, undefined, resolved) : null;
			}
			return result;
		}

		return null;
	}

	private _extractTicketOutputs(metadata: Record<string, string>, schema?: ICustomModule): Record<string, unknown> {
		const strict = this._extractStrictOutputsComponent(metadata, schema);
		if (strict !== null) {
			return strict;
		}

		const outputs: Record<string, unknown> = {};

		// Fallback: extract output from any browser, prompt, or output fields in metadata
		for (const [k, v] of Object.entries(metadata)) {
			if (k.toLowerCase().startsWith('param') || k === 'parameters') { continue; }
			const extracted = this._extractPrimitiveCleanValue(v);
			if (extracted !== undefined) {
				outputs[k] = extracted;
			}
		}

		return outputs;
	}

	private _extractPrimitiveCleanValue(rawMeta: unknown, defaultFormat?: string): unknown {
		if (rawMeta === undefined || rawMeta === null) { return undefined; }
		if (typeof rawMeta === 'object') {
			return this._extractCleanRealizedValueFromMeta(rawMeta);
		}
		if (typeof rawMeta === 'string') {
			const trimmed = rawMeta.trim();
			if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
				try {
					const parsed = JSON.parse(trimmed);
					// Data Table primitive
					if (Array.isArray(parsed.rows) || Reflect.has(parsed, 'sqlOutput') || (Reflect.has(parsed, 'columns') && Reflect.has(parsed, 'dbEngine'))) {
						if (Array.isArray(parsed.rows) && (parsed.rows.length > 0 || !/^Status:\s*FAILED\b/i.test(String(parsed.sqlOutput || '').trim()))) {
							return parsed.rows;
						}
						return parsed.sqlOutput || parsed.rows || [];
					}
					// Python primitive
					if (parsed.pythonCode !== undefined || parsed.code !== undefined || parsed.pythonPath !== undefined) {
						if (parsed.result !== undefined) {
							return parsed.result;
						}
						return parsed.output && parsed.output.trim()
							? parsed.output
							: (parsed.code || '(Python script ready)');
					}
					// Browser primitive
					if (parsed.content !== undefined) {
						return parsed.content;
					}
					// HTTP Request primitive
					if (isHttpTicketValue(parsed)) {
						return httpTicketValueOutputText(parsed);
					}
					// SSH Terminal primitive
					if (isSshTicketValue(parsed)) {
						return sshTicketValueOutputText(parsed) || '{}';
					}
					// Git primitive (CI-24)
					if (isGitTicketValue(parsed)) {
						return gitTicketValueOutputText(parsed);
					}
					// Shell primitive (CI-55)
					if (isShellTicketValue(parsed)) {
						return shellTicketValueOutputText(parsed);
					}
					// Prompt primitive
					if (parsed.prompt !== undefined || parsed.output !== undefined) {
						return parsed.output && parsed.output.trim()
							? parsed.output
							: '(Pending AI Execution - Run ticket to generate output)';
					}
					// TTS primitive
					if (parsed.ttsFormat !== undefined || parsed.audioRelativePath !== undefined) {
						return parsed.audioRelativePath || parsed.text || '';
					}
					// HTTP Request primitive
					if ((Reflect.has(parsed, 'status') && (Reflect.has(parsed, 'data') || Reflect.has(parsed, 'body') || Reflect.has(parsed, 'headers') || Reflect.has(parsed, 'statusText') || Reflect.has(parsed, 'ok') || Reflect.has(parsed, 'rawText'))) ||
						(parsed.url !== undefined && (parsed.data !== undefined || parsed.body !== undefined || parsed.rawText !== undefined || parsed.status !== undefined)) ||
						Reflect.has(parsed, 'httpResponseData') || Reflect.has(parsed, 'httpResponseBody')) {
						const httpPayload = parsed.data !== undefined ? parsed.data : (parsed.body !== undefined ? parsed.body : (parsed.rawText !== undefined ? parsed.rawText : (parsed.httpResponseData !== undefined ? parsed.httpResponseData : parsed.httpResponseBody)));
						return (httpPayload !== undefined && httpPayload !== null) ? httpPayload : parsed;
					}
					// Output / Result primitive
					if (parsed.result !== undefined) {
						return parsed.result;
					}
					return parsed;
				} catch { }
			}
		}
		return rawMeta;
	}

	private async _readTicketFiles(ticketUri: URI, snapshot?: IBaseEntitySnapshot): Promise<{
		ticketId: string;
		entityName: string;
		ticketType: string;
		title: string;
		description: string;
		status: string;
		priority: string;
		customMetadata: Record<string, string>;
	}> {
		const customMetadata: Record<string, string> = { ...(snapshot?.customMetadata || {}) };
		let title = snapshot?.title || '';
		let description = snapshot?.description || '';
		let status = snapshot?.status || 'Todo';
		let priority = snapshot?.priority || 'Medium';
		let ticketId = snapshot?.ticketId || snapshot?.entityCode || '';
		let ticketType = snapshot?.entityType || '';

		// Read .agents/ticket.md or ticket.md if it exists
		const candidateTicketMd = [
			ticketUri.path.endsWith('.md') ? ticketUri : undefined,
			URI.joinPath(ticketUri, '.agents', 'ticket.md'),
			URI.joinPath(ticketUri, 'ticket.md'),
			ticketUri
		].filter(Boolean) as URI[];

		for (const uri of candidateTicketMd) {
			if (await this.fileService.exists(uri)) {
				try {
					// CI-106: the file as stored (a field value kept in `.agents/fields/` is a one line reference there) and
					// each Self Defined Data value resolved on its own: a multi-line value (Markdown with `##` headings)
					// resolved into the text would be cut to its first line and end the section
					const content = (await this.fileService.readFile(uri)).value.toString();
					const valueFolder = ticketFolderOfFile(uri);
					let inSelfDefined = false;
					for (const line of content.split(/\r?\n/)) {
						if (line.startsWith('### Self Defined Data')) {
							inSelfDefined = true;
							continue;
						}
						if (line.startsWith('### ') || (line.startsWith('## ') && !line.startsWith('## Overview'))) {
							inSelfDefined = false;
						}
						const match = line.match(/^\s*-\s*\*\*([^*]+)\*\*:\s*(.*)$/);
						if (match) {
							const key = match[1].trim();
							const val = match[2].trim().replace(/^[`'"]+|[`'"]+$/g, '');
							if (inSelfDefined && line.startsWith('  -')) {
								customMetadata[key] = await resolveTicketFieldValue(this.fileService, valueFolder, val);
							} else if (key === 'Ticket ID') {
								if (val) { ticketId = val; }
							} else if (key === 'Ticket Type') {
								if (val) { ticketType = val; }
							} else if (key === 'Title') {
								if (val) { title = val; }
							} else if (key === 'Description') {
								if (val) { description = decodeTicketDescription(val); }
							} else if (key === 'Status') {
								if (val) { status = val; }
							} else if (key === 'Priority') {
								if (val) { priority = val; }
							}
						}
					}
				} catch {
					// ignore
				}
				break;
			}
		}

		// Read README.md for Title / Description / Ticket Type / Status fallback
		const candidateReadme = [
			URI.joinPath(ticketUri, '.agents', 'README.md'),
			URI.joinPath(ticketUri, 'README.md')
		];
		for (const uri of candidateReadme) {
			if (await this.fileService.exists(uri)) {
				try {
					const content = await readTicketFileResolved(this.fileService, uri);
					for (const line of content.split(/\r?\n/)) {
						const tMatch = line.match(/^\s*-\s*\*\*Title\*\*:\s*(.*)$/i);
						if (tMatch && tMatch[1].trim()) { title = tMatch[1].trim(); }
						const dMatch = line.match(/^\s*-\s*\*\*Description\*\*:\s*(.*)$/i);
						// UI-46: the stored Description has `<br>` for its line breaks
						if (dMatch && dMatch[1].trim()) { description = decodeTicketDescription(dMatch[1].trim()); }
						const idMatch = line.match(/^\s*-\s*\*\*Ticket ID\*\*:\s*(.*)$/i);
						if (idMatch && idMatch[1].trim() && !ticketId) { ticketId = idMatch[1].trim(); }
						const typeMatch = line.match(/^\s*-\s*\*\*Ticket Type\*\*:\s*(.*)$/i);
						if (typeMatch && typeMatch[1].trim() && !ticketType) { ticketType = typeMatch[1].trim(); }
					}
				} catch {
					// ignore
				}
				break;
			}
		}

		if (!title && customMetadata['Title']) {
			title = customMetadata['Title'];
		}
		if (!description && customMetadata['Description']) {
			description = decodeTicketDescription(customMetadata['Description']);
		}

		const folderName = ticketUri.path.split('/').filter(Boolean).pop() || 'ticket';

		return {
			ticketId: ticketId || folderName,
			entityName: folderName,
			ticketType: ticketType || 'task',
			title: title || snapshot?.entityName || folderName,
			description: description,
			status: status || 'Todo',
			priority: priority || 'Medium',
			customMetadata: customMetadata
		};
	}

	/**
	 * Last resort for a ticket with no structure at all (no template, no template snapshot, no Freestyle structure):
	 * component types are guessed from the stored keys / values (UI-58: the only place a run still guesses a type from a
	 * name). The guess is logged as a warning and each such card's step details carry `typeGuessed`.
	 */
	private _synthesizeFieldsFromMetadata(meta: Record<string, string>): ICustomField[] {
		const fields: ICustomField[] = [];
		for (const [k, v] of Object.entries(meta)) {
			const type = guessComponentTypeFromName(k, v) as CustomFieldType;
			fields.push({
				id: this._cleanKey(k),
				label: k,
				type: type,
				defaultContent: v
			});
		}
		return fields;
	}

	/**
	 * Saves a ticket run's values and work log entry. `newStatus` is the status after the run (CI-58: a Button Group
	 * target status or the "on successful / failed run" setting); undefined leaves the ticket's status unchanged.
	 */
	/** CI-110: the ticket file whose values a run reads and writes back (`.agents/ticket.md`, else the given .md). */
	private _valuesTicketMdUri(ticketUri: URI): URI {
		return ticketUri.path.endsWith('.md') ? ticketUri : URI.joinPath(ticketUri, '.agents', 'ticket.md');
	}

	/** CI-110: the file's values (parsed like the ticket page) and the run's own values when the run starts. */
	private async _readRunWriteBackBase(ticketUri: URI, runValues: Record<string, string>): Promise<IRunWriteBackBase | undefined> {
		try {
			const uri = this._valuesTicketMdUri(ticketUri);
			if (!await this.fileService.exists(uri)) {
				return undefined;
			}
			// CI-158: exact values (the run's own values are exact too), so a merge never compares a value with its one line form
			return { fileAtStart: parseTicketMdValues(await readTicketFileResolved(this.fileService, uri, { form: 'exact' })).custom, runAtStart: { ...runValues } };
		} catch (err) {
			this.logService.warn('[TicketWorkflowRuntime] could not read the ticket values at the run start (the run writes all its values back)', err);
			return undefined;
		}
	}

	/**
	 * CI-110: the values the run writes back: only what it changed goes over the file as it is NOW (page edits saved
	 * during the run are kept; see mergeRunWriteBack). Without a start snapshot: the run's values as they are.
	 */
	private async _mergeRunWriteBack(ticketUri: URI, ticket: ITicketGetResult, runValues: Record<string, string>, base: IRunWriteBackBase | undefined): Promise<Record<string, string>> {
		if (!base) {
			return runValues;
		}
		try {
			const fileNow = parseTicketMdValues(await readTicketFileResolved(this.fileService, this._valuesTicketMdUri(ticketUri), { form: 'exact' })).custom;
			const merge = mergeRunWriteBack(base.fileAtStart, base.runAtStart, runValues, fileNow);
			if (merge.external.length || merge.reapplied.length || merge.conflicts.length) {
				this.logService.info(`[TicketWorkflowRuntime] Write-back of '${ticket.ticketId}' merged with edits made during the run: kept ${JSON.stringify(merge.external)}, merged ${JSON.stringify(merge.reapplied)}, run's value won / stayed removed ${JSON.stringify(merge.conflicts)}`);
			}
			return merge.values;
		} catch (err) {
			this.logService.warn('[TicketWorkflowRuntime] could not merge the write-back with the ticket file (the run writes all its values back)', err);
			return runValues;
		}
	}

	/** `ticketAt` (CI-243): where the ticket is now; asked before each write, so a move during the writes is followed too. */
	private async _persistExecutionState(ticketAt: URI | (() => URI), ticket: ITicketGetResult, runValues: Record<string, string>, finalOutput: unknown, executionStatus: string = 'Completed', actor: ITicketChangeActor = { kind: 'Workflow' }, newStatus?: string, templateHasOutput = false, writeBack?: IRunWriteBackBase): Promise<void> {
		const ticketStatus = newStatus;
		const where = typeof ticketAt === 'function' ? ticketAt : () => ticketAt;
		let ticketUri = where();
		try {
			// An Output component of the template that did not store its value (e.g. skipped) gets the run's output.
			// CI-106: never without one: the run's output falls back to the last card's value (e.g. a textarea), which
			// then appeared as a new `Output` value holding that card's text
			if (templateHasOutput && finalOutput !== undefined && runValues['Output'] === undefined && runValues['output'] === undefined) {
				const outPayload = (isWorkflowRecord(finalOutput) && !Array.isArray(finalOutput))
					? { ...finalOutput, lastUpdated: new Date().toISOString() }
					: finalOutput;
				runValues['Output'] = typeof outPayload === 'object' ? JSON.stringify(outPayload) : String(outPayload);
			}
			// CI-110: merged with the file now (page edits made during the run are kept)
			const customMetadata = await this._mergeRunWriteBack(where(), ticket, runValues, writeBack);
			ticketUri = where();

			// 1. Update in-memory snapshot
			const snapshot = this.entityPersistenceService.getSnapshot(ticketUri) || {
				entityUri: ticketUri.toString(),
				entityName: ticket.ticketName,
				title: ticket.title,
				ticketId: ticket.ticketId,
				entityCode: ticket.ticketId,
				entityType: ticket.ticketType,
				status: ticketStatus ?? ticket.status,
				description: ticket.description
			};
			snapshot.customMetadata = customMetadata;
			if (ticketStatus) {
				snapshot.status = ticketStatus;
			}
			await this.entityPersistenceService.saveSnapshot(snapshot);
			ticketUri = where();

			// 2. Persist updated customMetadata & Status directly to .agents/ticket.md (and root ticket.md if present)
			const ticketMdCandidates = [
				ticketUri.path.endsWith('.md') ? ticketUri : undefined,
				URI.joinPath(ticketUri, '.agents', 'ticket.md'),
				URI.joinPath(ticketUri, 'ticket.md')
			].filter(Boolean) as URI[];
			const selfDefinedLines = Object.entries(customMetadata)
				.filter(([k]) => k !== 'outputSpecs' && k !== 'output_specs')
				.map(([k, v]) => {
					// CI-158: a multi-line value in its exact one line form (kept exactly in its field file by the write;
					// replacing the line breaks by spaces lost them when a run changed a Markdown value)
					const lineVal = ticketFieldValueForFile('ticket.md', typeof v === 'string' ? v : JSON.stringify(v));
					return `  - **${k}**: ${lineVal}`;
				});

			for (const tMdUri of ticketMdCandidates) {
				try {
					if (await this.fileService.exists(tMdUri)) {
						// CI-106: the file as stored: its references are one line each, so the line based rewrite below
						// cannot cut a multi-line value (the Self Defined Data block is rebuilt from `customMetadata`, whose
						// values the write keeps in / moves to `.agents/fields/`)
						const mdText = (await this.fileService.readFile(tMdUri)).value.toString();
						const lines = mdText.split(/\r?\n/);
						const newLines: string[] = [];
						let inSelfDefined = false;
						let replacedSelfDefined = false;
						let savedStructureLine: string | null = null;

						for (let i = 0; i < lines.length; i++) {
							const line = lines[i];
							if (ticketStatus && /^\s*-\s+\*\*Status\*\*:/i.test(line) && !inSelfDefined) {
								newLines.push(line.replace(/(^\s*-\s+\*\*Status\*\*:\s*)([^\r\n]*)/i, (_, p1) => `${p1}${ticketStatus}`));
								continue;
							}
							if (line.startsWith('### Self Defined Data')) {
								inSelfDefined = true;
								newLines.push(line);
								// Scan ahead inside Self Defined Data to preserve Structure line if present, and skip old custom value lines
								while (i + 1 < lines.length) {
									const nextLine = lines[i + 1];
									if (nextLine.startsWith('- **Self Defined Data Structure**:')) {
										savedStructureLine = nextLine;
										i++;
										continue;
									}
									if (nextLine.startsWith('- **Self Defined Data Value**:')) {
										i++;
										continue;
									}
									if (
										nextLine.startsWith('#') ||
										nextLine.startsWith('---') ||
										(nextLine.startsWith('- **') && !nextLine.startsWith('- **Self Defined Data'))
									) {
										break;
									}
									i++;
								}
								if (savedStructureLine) {
									newLines.push(savedStructureLine);
								}
								if (selfDefinedLines.length > 0) {
									newLines.push('- **Self Defined Data Value**:');
									for (const sl of selfDefinedLines) {
										newLines.push(sl);
									}
								} else {
									newLines.push('- **Self Defined Data Value**: None');
								}
								newLines.push('');
								inSelfDefined = false;
								replacedSelfDefined = true;
								continue;
							}
							newLines.push(line);
						}

						let updatedMd = newLines.join('\n');
						if (!replacedSelfDefined && selfDefinedLines.length > 0) {
							updatedMd = updatedMd.trimEnd() + `\n\n### Self Defined Data (If any)\n- **Self Defined Data Value**:\n${selfDefinedLines.join('\n')}\n`;
						}
						await writeTicketFile(this.fileService, tMdUri, updatedMd, actor);
					}
				} catch (mdErr) {
					this.logService.warn(`[TicketWorkflowRuntime] Failed to update ${tMdUri.fsPath}:`, mdErr);
				}
			}

			// 3. Save execution record using TicketWorklogStorage (independent log files under .agents/Worklogs, auto-split if oversized, lightweight worklog.md)
			try {
				const storage = new TicketWorklogStorage(this.fileService);
				const rawOutSummary = typeof finalOutput === 'object' ? JSON.stringify(finalOutput) : String(finalOutput);
				// CI-243: the work log goes into the ticket where it is now; never a new folder at a place the ticket left
				ticketUri = where();
				const logFolder = ticketUri.path.endsWith('.md') ? ticketFolderOfFile(ticketUri) : ticketUri;
				if (!await this.fileService.exists(URI.joinPath(logFolder, '.agents', 'ticket.md'))) {
					throw new Error(`the ticket is no longer at ${logFolder.toString()}`);
				}
				await storage.saveWorklog(ticketUri, {
					execution_status: executionStatus,
					output_summary: rawOutSummary,
					update_by: 'Workflow Execution'
				});
			} catch (logErr) {
				this.logService.warn(`[TicketWorkflowRuntime] Failed to persist execution state to TicketWorklogStorage:`, logErr);
			}
		} catch (err) {
			this.logService.warn(`[TicketWorkflowRuntime] Failed to persist execution state to worklog:`, err);
		}
	}

	localPrograms(): ILocalGitService {
		return this.instantiationService.invokeFunction(a => a.get(ILocalGitService));
	}

	async runComponentForAi(request: IComponentRunRequest): Promise<IComponentRunResult> {
		const field: IRuntimeCustomField = Object.assign({}, request.config, { id: 'run_component', label: request.label, type: request.type as IRuntimeCustomField['type'] });
		const workDir = URI.file(request.workDir || request.workspaceFolder || '/');
		const ws = request.workspaceFolder ? URI.file(request.workspaceFolder) : workDir;
		const contextVariables: Record<string, unknown> = { ...request.inputs };
		// CI-278: a ticket the component runs (Run Tickets, Python RUN_TICKETS) may stop at a button only a person presses
		const callId = generateUuid();
		const waits = this._getHumanDecisionService();
		const startedAt = Date.now();
		const running = this.executeNodeComponent(ws, workDir, field, contextVariables, undefined, { ...withAiCall(withAiRunLimit(createSubWorkflowCallChain(), request.limit), callId), isBelowAnyCard: true }, undefined, { aiApprovedShell: true, token: request.token });
		const first = waits ? await endedOrWaiting(running, waits, () => waitsOfAiCall(waits, callId)) : { ended: await running };
		if (hasKey(first, { waiting: true })) {
			const waitingFor = first.waiting.map(describeRunWait);
			return { status: 'success', output: { finished: false, message: runWaitMessage(`the ticket run of '${request.label}'`, waitingFor), waitingFor }, durationMs: Date.now() - startedAt };
		}
		const res = first.ended;
		const details = res.details ? { ...res.details } : undefined;
		const log = typeof field.lastExecutionLog === 'string' ? field.lastExecutionLog : (typeof details?.logs === 'string' ? details.logs : (typeof details?.commandLogs === 'string' ? details.commandLogs : undefined));
		return { status: res.status, output: res.output, error: res.error, durationMs: res.durationMs, ...(log ? { log } : {}), ...(details ? { details } : {}) };
	}

	async executeGitComponent(
		config: IGitComponentConfig,
		options: { contextVariables?: Record<string, unknown>; resolve?: (text: string) => string; baseDir?: string; token?: CancellationToken; ai?: ILimitedStart }
	): Promise<IGitRunResult> {
		const command = gitCommandOf(config);
		const resolve = options.resolve ?? ((text: string) => this._interpolateVariables(text, options.contextVariables ?? {}));
		let homeDir: string | undefined;
		try {
			const pathService = this.instantiationService.invokeFunction(accessor => accessor.get(IPathService));
			homeDir = (await pathService.userHome({ preferLocal: true })).fsPath;
		} catch {
			homeDir = processEnv['HOME'] || processEnv['USERPROFILE'] || undefined;
		}
		const legacyNotice = gitLegacyAddAllNotice(config);
		if (legacyNotice) {
			this.logService.warn(`[TicketWorkflowRuntime] git commit (CI-63): ${legacyNotice} Only git commit runs.`);
		}
		const built = buildGitPlan(config, { resolve, baseDir: options.baseDir, homeDir });
		if (!built.ok) {
			return gitFailureResult(command, built.error);
		}
		let gitService: ILocalGitService | undefined;
		try {
			gitService = this.instantiationService.invokeFunction(accessor => accessor.get(ILocalGitService));
		} catch {
			gitService = undefined;
		}
		if (!gitService) {
			return gitFailureResult(command, 'Git commands can only run in the desktop app (the git service is not available).', built.plan.repoPath);
		}
		const service = gitService;
		// PATH of the user's shell (resolved by the workbench), so git finds its helpers (credential managers, git-lfs, ...)
		const execEnv: Record<string, string> = {};
		if (processEnv['PATH']) {
			execEnv['PATH'] = processEnv['PATH'];
		}
		const controller = new AbortController();
		this._activeAbortControllers.add(controller);
		const startEpoch = this._cancelEpoch;
		// CI-189: Stop of the agent that started it (anyagent_run_component) stops only this git command
		const tokenListener = options.token?.onCancellationRequested(() => controller.abort(new Error('Stopped by the user')));
		const limitNotes = new Set<string>();
		try {
			const res = await runGitPlan(built.plan, async (args, cwd, timeoutMs) => {
				if (controller.signal.aborted || this._cancelEpoch !== startEpoch) {
					return { exitCode: 130, stdout: '', stderr: '', durationMs: 0, cancelled: true, error: 'Cancelled by Stop request' };
				}
				const opId = generateUuid();
				const onAbort = () => { service.cancel(opId).catch(() => undefined); };
				controller.signal.addEventListener('abort', onAbort);
				try {
					const start = (limit?: IWriteLimit) => service.exec(opId, args, { cwd, timeoutMs, env: execEnv, ...(limit ? { limit } : {}) });
					if (!options.ai) {
						return await start();
					}
					// CI-276: inside the limit of the AI that started the run
					const ended = await options.ai.limit.run({ action: `${options.ai.action}: git ${args.join(' ')}`, text: `git ${args.join(' ')}`, cwd, approved: options.ai.approved, stopped: () => controller.signal.aborted || this._cancelEpoch !== startEpoch }, start);
					if (ended.note && (ended.denied || ended.result.exitCode !== 0)) {
						limitNotes.add(ended.note);
					}
					return ended.result;
				} finally {
					controller.signal.removeEventListener('abort', onAbort);
				}
			}, GIT_COMPONENT_TIMEOUT_MS);
			return withStepLimitNote(res, [...limitNotes].join('\n'));
		} catch (err) {
			return gitFailureResult(command, `git could not run: ${err?.message || String(err)}`, built.plan.repoPath);
		} finally {
			this._activeAbortControllers.delete(controller);
			tokenListener?.dispose();
		}
	}

	/**
	 * CI-203 (ANYAG-0879): writes settings of one card of a workflow node into the workflow definition (the canvas file
	 * of a workflow, or a Sub-Workflow's definition), the way the node card's own settings are saved: the user's Confirm of
	 * a Shell script, or "Always allow" on an AI Agent card in a node. A locked canvas is not changed ('locked').
	 */
	/** CI-236: saves `patch` into a component of a Freestyle ticket's structure (`.agents/freestyle_schema.json`). */
	private async _patchFreestyleComponent(ticketFolder: URI, componentId: string, patch: Record<string, unknown>): Promise<void> {
		try {
			const schema = await readFreestyleSchema(this.fileService, ticketFolder);
			const f = schema?.fields?.find(x => (x.id || '').toLowerCase() === componentId.toLowerCase() || x.label === componentId);
			if (!schema || !f) {
				return;
			}
			Object.assign(f, patch);
			await writeFreestyleSchema(this.fileService, ticketFolder, schema);
		} catch (err) {
			this.logService.warn(`[TicketWorkflowRuntime] Could not save ${Object.keys(patch).join(', ')} of '${componentId}' into the ticket structure: ${err instanceof Error ? err.message : String(err)}`);
		}
	}

	async _patchNodeComponent(workflowUri: URI, nodeId: string, componentId: string, patch: Record<string, unknown>): Promise<'saved' | 'locked' | 'not_found'> {
		const isFile = /\.json$|\.workflow$/.test(workflowUri.path);
		const dir = isFile ? (workflowUri.path.endsWith('/.agents/workflow_flowchart.json') || workflowUri.path.endsWith('/.agents/sub_workflow.json') ? URI.joinPath(workflowUri, '..', '..') : URI.joinPath(workflowUri, '..')) : workflowUri;
		for (const file of [URI.joinPath(dir, '.agents', 'workflow_flowchart.json'), URI.joinPath(dir, '.agents', 'sub_workflow.json')]) {
			try {
				if (!(await this.fileService.exists(file))) {
					continue;
				}
				const text = (await this.fileService.readFile(file)).value.toString();
				const parsed = JSON.parse(text) as { nodes?: { id?: string; pipeline?: { id?: string; component?: Record<string, unknown> }[] }[]; locked?: boolean };
				const node = parsed?.nodes?.find(n => n?.id === nodeId);
				const step = node?.pipeline?.find(st => st?.component?.id === componentId || st?.id === componentId || st?.component?.label === componentId);
				if (!step?.component) {
					continue;
				}
				if (readCanvasLock(parsed).locked) {
					this.logService.warn(`[TicketWorkflowRuntime] The workflow is locked: ${Object.keys(patch).join(', ')} of '${componentId}' was kept for this run only.`);
					return 'locked';
				}
				Object.assign(step.component, patch);
				const subWorkflow = file.path.endsWith('/sub_workflow.json');
				await this.fileService.writeFile(file, VSBuffer.fromString(subWorkflow ? JSON.stringify(parsed, null, '\t') + '\n' : JSON.stringify(parsed, null, 2)));
				return 'saved';
			} catch (err) {
				this.logService.warn(`[TicketWorkflowRuntime] Could not save ${Object.keys(patch).join(', ')} of '${componentId}' into the workflow: ${err instanceof Error ? err.message : String(err)}`);
				return 'not_found';
			}
		}
		return 'not_found';
	}

	async executeShellComponent(
		config: IShellComponentConfig,
		options: {
			contextVariables?: Record<string, unknown>; resolve?: (text: string) => string; baseDir?: string; confirmationMarkers: readonly (string | undefined)[]; confirmWhere: string; approvedByAi?: boolean; token?: CancellationToken; ai?: ILimitedStart;
			/** CI-203 (B5): ask a person to confirm an unconfirmed script (the AI that runs it waits for the answer). */
			askConfirm?: () => Promise<IPermissionAnswer>;
			/** CI-203: the person confirmed it: the marker to store (like the card's Confirm button). */
			onConfirmed?: (marker: string) => void;
		}
	): Promise<IShellRunResult> {
		// 1. A script written / changed by AI runs only after a person confirmed it (CI-55). CI-189: unless an AI that the
		// user allowed to run commands ("Run commands" on its card, Agent Central "Files and Commands": full) runs it
		try {
			if (options.approvedByAi) {
				this.logService.info('[TicketWorkflowRuntime] Shell script runs without a person\'s confirmation: the AI that runs it may run commands.');
			} else {
				const storage = this.instantiationService.invokeFunction(accessor => accessor.get(IStorageService));
				const confirmed = await isShellConfigConfirmed(getShellConfirmationKey(storage), config, options.confirmationMarkers);
				if (!confirmed && options.askConfirm) {
					// CI-203 (ANYAG-0879, B5): the person answers the Confirm request (the script is shown in it)
					// a Stop of the run (or of the AI that started it) ends the wait: the step does not run
					const startEpoch = this._cancelEpoch;
					let stop: (a: IPermissionAnswer) => void = () => { };
					const stopped = new Promise<IPermissionAnswer>(resolve => { stop = resolve; });
					const poll = mainWindow.setInterval(() => {
						if (this._cancelEpoch !== startEpoch || options.token?.isCancellationRequested) {
							stop({ answer: 'cancelled' });
						}
					}, 500);
					const answer = await Promise.race([options.askConfirm(), stopped]).finally(() => mainWindow.clearInterval(poll));
					if (answer.answer === 'once' || answer.answer === 'always' || answer.answer === 'all') {
						this.logService.info('[TicketWorkflowRuntime] Shell script confirmed by a person in the Confirm request.');
						options.onConfirmed?.(await computeShellConfirmationHash(getShellConfirmationKey(storage), config));
					} else {
						return shellFailureResult(config, answer.answer === 'timeout'
							? `Not run: nobody answered within ${answer.waitedSec ?? 0} s whether the Shell script may run (${options.confirmWhere}). The user did not say no. Go on without it; do not run the script another way.`
							: answer.answer === 'deny'
								? `Not run: the user did not confirm the Shell script (${options.confirmWhere}), so this step did not run. Go on without it; do not run the script another way.`
								: `Not run: the run stopped while it waited for a person to confirm the Shell script (${options.confirmWhere}).`, { needsConfirmation: true });
					}
				} else if (!confirmed) {
					return shellFailureResult(config, shellNeedsConfirmationMessage(options.confirmWhere), { needsConfirmation: true });
				}
			}
		} catch (err) {
			return shellFailureResult(config, `The shell script could not be checked for confirmation: ${err?.message || String(err)}`, { needsConfirmation: true });
		}

		// CI-107: {{credential:Title/item}} in environment values / the script, read from secret storage only here; a
		// missing one stops the step before anything runs; every resolved value is masked in the result
		const credentials = this._createCredentialResolver();
		const credentialValues = new Map<string, string>();
		try {
			for (const ref of shellCredentialRefs(config)) {
				const key = shellCredentialKey(ref);
				if (!credentialValues.has(key)) {
					credentialValues.set(key, await credentials.resolveText(ref.raw));
				}
			}
		} catch (err) {
			return shellFailureResult(config, err instanceof Error ? err.message : String(err));
		}
		const masked = (result: IShellRunResult): IShellRunResult => credentials.secrets.length ? credentials.maskDeep(result) : result;

		// 2. Build: variables become environment variables
		const resolve = options.resolve ?? ((text: string) => this._interpolateVariables(text, options.contextVariables ?? {}));
		let homeDir: string | undefined;
		try {
			const pathService = this.instantiationService.invokeFunction(accessor => accessor.get(IPathService));
			homeDir = (await pathService.userHome({ preferLocal: true })).fsPath;
		} catch {
			homeDir = processEnv['HOME'] || processEnv['USERPROFILE'] || undefined;
		}
		const built: ShellPlanResult = buildShellPlan(config, { resolve, baseDir: options.baseDir, homeDir, credentialValues });
		if (!built.ok) {
			return shellFailureResult(config, built.error);
		}
		let localService: ILocalGitService | undefined;
		try {
			localService = this.instantiationService.invokeFunction(accessor => accessor.get(ILocalGitService));
		} catch {
			localService = undefined;
		}
		if (!localService) {
			return shellFailureResult(config, 'Shell scripts can only run in the desktop app (the local process service is not available).', { cwd: built.plan.cwd, shell: built.plan.shell, command: built.plan.script });
		}
		const service = localService;
		// PATH of the user's shell (resolved by the workbench), so the script finds the user's tools
		const baseEnv: Record<string, string> = {};
		if (processEnv['PATH']) {
			baseEnv['PATH'] = processEnv['PATH'];
		}

		// 3. Run in the shared process; Stop (cancelAllActiveOperations) kills the process group
		const controller = new AbortController();
		this._activeAbortControllers.add(controller);
		const startEpoch = this._cancelEpoch;
		// CI-189: Stop of the agent that started it (anyagent_run_component) kills only this script's process group
		const tokenListener = options.token?.onCancellationRequested(() => controller.abort(new Error('Stopped by the user')));
		let limitNote: string | undefined;
		try {
			const res = await runShellPlan(built.plan, async plan => {
				if (controller.signal.aborted || this._cancelEpoch !== startEpoch) {
					return { exitCode: 130, stdout: '', stderr: '', durationMs: 0, cancelled: true, error: 'Cancelled by Stop request' };
				}
				const opId = generateUuid();
				const onAbort = () => { service.cancel(opId).catch(() => undefined); };
				controller.signal.addEventListener('abort', onAbort);
				try {
					const start = (limit?: IWriteLimit) => service.execShell(opId, { shell: plan.shell, script: plan.script, cwd: plan.cwd, env: { ...baseEnv, ...plan.env }, timeoutMs: plan.timeoutMs, maxOutputBytes: SHELL_MAX_OUTPUT_BYTES, ...(limit ? { limit } : {}) });
					let res: IGitExecResult;
					if (options.ai) {
						// CI-276: inside the limit of the AI that started the run
						const ended = await options.ai.limit.run({ action: options.ai.action, text: String(config.shellScript ?? ''), cwd: plan.cwd, approved: options.ai.approved, stopped: () => controller.signal.aborted || this._cancelEpoch !== startEpoch }, start);
						res = ended.result;
						limitNote = ended.denied || res.exitCode !== 0 ? ended.note : undefined;
					} else {
						res = await start();
					}
					return controller.signal.aborted ? { ...res, cancelled: true, error: res.error || 'Cancelled by Stop request' } : res;
				} finally {
					controller.signal.removeEventListener('abort', onAbort);
				}
			});
			return masked(withStepLimitNote(res, limitNote));
		} catch (err) {
			return masked(shellFailureResult(config, `The shell script could not run: ${err?.message || String(err)}`, { cwd: built.plan.cwd, shell: built.plan.shell, command: built.plan.script }));
		} finally {
			this._activeAbortControllers.delete(controller);
			tokenListener?.dispose();
		}
	}

	async executePythonScript(
		workspaceUri: string | URI,
		ticketUri: string | URI,
		pythonPath: string,
		code: string,
		contextVariables?: Record<string, unknown>,
		externalScripts?: string[],
		runOrigin?: ITicketRunOrigin,
		options?: IPythonScriptRunOptions
	): Promise<IPythonExecutionResult> {
		const startTime = Date.now();
		const startEpoch = this._cancelEpoch;
		const wsUri = this._toUri(workspaceUri);
		const tUri = this._toUri(ticketUri);

		const timestamp = Date.now();
		const randSuffix = Math.random().toString(36).substring(2, 7);
		const tmpDirPath = tempFolderUri().fsPath;
		const scriptUri = URI.file(`${tmpDirPath}/.anyagent_py_${timestamp}_${randSuffix}.py`);
		const logUri = URI.file(`${tmpDirPath}/.anyagent_py_${timestamp}_${randSuffix}.log`);
		const resultUri = URI.file(`${tmpDirPath}/.anyagent_py_${timestamp}_${randSuffix}.result.json`);
		const rpcReqUri = URI.file(`${tmpDirPath}/.anyagent_py_${timestamp}_${randSuffix}.rpc_req.json`);
		const rpcResUri = URI.file(`${tmpDirPath}/.anyagent_py_${timestamp}_${randSuffix}.rpc_res.json`);
		const needsHostRpc = pythonScriptNeedsHostRpc(code);
		// CI-77: the card's visible "Time limit" (empty: 120 s, 600 s for scripts calling the app; 0: no limit)
		const timeLimit = resolvePythonTimeLimit(options?.timeLimitSec, undefined, needsHostRpc);
		if (timeLimit.error) {
			return { success: false, output: '', exitCode: 2, durationMs: 0, pythonPath, error: timeLimit.error };
		}

		try {
			if (this._cancelEpoch !== startEpoch) {
				return {
					success: false,
					output: '[Cancelled]',
					exitCode: 130,
					durationMs: 0,
					pythonPath,
					error: 'Python script execution cancelled by Stop request'
				};
			}

			// 2. Prepare script with injected context variables, return value capture, and TICKET_CONTEXT dictionary
			// Pre-resolve only ticket IDs explicitly referenced in code
			const preResolvedOutputs: Record<string, unknown> = {};
			const preResolvedTickets: Record<string, unknown> = {};
			try {
				const candidateTicketIds = new Set<string>();
				const idMatches = (code || '').matchAll(/["']([A-Za-z0-9_]+-\d+)["']/g);
				for (const m of idMatches) {
					if (m[1]) { candidateTicketIds.add(m[1].trim()); }
				}
				const fnCallMatches = (code || '').matchAll(/\b(?:GET_OUTPUTS|get_outputs|GET_TICKETS|get_tickets|GET_TICKET|get_ticket)\s*\(\s*(?:(?:ticket_id|ticket|tickets|ticket_name)\s*=\s*)?["']([^"']+)["']/g);
				for (const m of fnCallMatches) {
					if (m[1]) { candidateTicketIds.add(m[1].trim()); }
				}
				// ONLY check contextVariables if the code actually invokes ticket getter primitives and names that variable
				const hasTicketCall = /\b(?:GET_OUTPUTS|get_outputs|GET_TICKETS|get_tickets|GET_TICKET|get_ticket)\b/.test(code || '');
				if (hasTicketCall && isWorkflowRecord(contextVariables)) {
					for (const [k, val] of Object.entries(contextVariables)) {
						if (!(code || '').includes(k)) {
							continue;
						}
						if (isWorkflowRecord(val)) {
							const tid = val.ticketId || val.entityUri || val.ticketName;
							if (tid) {
								candidateTicketIds.add(String(tid).trim());
							}
						} else if (typeof val === 'string' && val.trim().length > 0 && val.trim().length < 512) {
							candidateTicketIds.add(val.trim());
						}
					}
				}
				for (const tid of candidateTicketIds) {
					if (!tid) { continue; }
					const tRes = await this.getTicket(wsUri, tid);
					if (tRes.success) {
						const outDict = await this.getOutputs(wsUri, tRes);
						preResolvedOutputs[tid] = outDict;
						if (tRes.ticketId) {
							preResolvedOutputs[tRes.ticketId] = outDict;
						}
						if (tRes.entityUri) {
							preResolvedOutputs[tRes.entityUri] = outDict;
						}
						if (tRes.ticketName) {
							preResolvedOutputs[tRes.ticketName] = outDict;
						}
						// Store only a lean descriptor, never the multi-megabyte customMetadata
						const cleanTicket = {
							success: true,
							ticketId: tRes.ticketId,
							ticketName: tRes.ticketName,
							ticketType: tRes.ticketType,
							entityUri: tRes.entityUri,
							title: tRes.title,
							status: tRes.status,
							outputs: outDict
						};
						preResolvedTickets[tid] = cleanTicket;
						if (tRes.ticketId && tRes.ticketId !== tid) {
							preResolvedTickets[tRes.ticketId] = cleanTicket;
						}
					}
				}
			} catch { }

			// Strip nested contextVariables / stepResults, duplicate @-prefixed keys, and stale historical ticket dot-notation keys
			const sanitizedCtx: Record<string, unknown> = {};
			if (isWorkflowRecord(contextVariables)) {
				for (const [k, v] of Object.entries(contextVariables)) {
					if (k === 'contextVariables' || k === 'stepResults') { continue; }
					// If k is a ticket dot-notation key (e.g. 'FINDJ-2754.Job Info Page' or 'Job Info https:...'), only include if code explicitly references it
					if ((k.includes('.') || k.startsWith('FINDJ-') || k.startsWith('Job Info')) && !(code || '').includes(k)) {
						continue;
					}
					if (isWorkflowRecord(v) && !Array.isArray(v) && (Reflect.has(v, 'contextVariables') || Reflect.has(v, 'stepResults'))) {
						const { contextVariables: _cv, stepResults: _sr, ...rest } = v;
						sanitizedCtx[k] = rest;
					} else {
						sanitizedCtx[k] = v;
					}
				}
			}
			const ctxJson = JSON.stringify(sanitizedCtx);
			const preOutputsJson = JSON.stringify(preResolvedOutputs);
			const preTicketsJson = JSON.stringify(preResolvedTickets);
			const wsPathStr = wsUri.fsPath.replace(/\\/g, '\\\\');
			const ticketPathStr = tUri.fsPath.replace(/\\/g, '\\\\');
			const resultFilePathStr = resultUri.fsPath.replace(/\\/g, '\\\\');
			const header = `# -*- coding: utf-8 -*-
import os, sys, json, re, atexit

_ANYAGENT_RESULT_FILE = "${resultFilePathStr}"
_ANYAGENT_WS_DIR = "${wsPathStr}"
_ANYAGENT_TICKET_DIR = "${ticketPathStr}"
_ANYAGENT_GLOBAL_ENTITY_TYPE_DIR = ${JSON.stringify(this.customModulesService.getGlobalEntityTypeDir().fsPath)}
_ANYAGENT_HAS_EXPLICIT_OUTPUT = False

def set_output(val):
    global _ANYAGENT_HAS_EXPLICIT_OUTPUT
    _ANYAGENT_HAS_EXPLICIT_OUTPUT = True
    try:
        with open(_ANYAGENT_RESULT_FILE, "w", encoding="utf-8") as _f:
            json.dump({"hasOutput": True, "value": val}, _f, ensure_ascii=False, default=str)
    except Exception:
        pass

def return_output(val):
    set_output(val)

try:
    _raw_context = json.loads(${JSON.stringify(ctxJson)})
except Exception:
    _raw_context = {}

try:
    _pre_resolved_outputs = json.loads(${JSON.stringify(preOutputsJson)})
except Exception:
    _pre_resolved_outputs = {}

try:
    _pre_resolved_tickets = json.loads(${JSON.stringify(preTicketsJson)})
except Exception:
    _pre_resolved_tickets = {}

def _anyagent_smart_parse(v):
    if isinstance(v, str):
        s = v.strip()
        if (s.startswith('{') and s.endswith('}')) or (s.startswith('[') and s.endswith(']')):
            try:
                return json.loads(s)
            except Exception:
                pass
        if '\`\`\`json' in s:
            try:
                part = s.split('\`\`\`json', 1)[1].split('\`\`\`', 1)[0].strip()
                return json.loads(part)
            except Exception:
                pass
        elif '\`\`\`' in s:
            try:
                part = s.split('\`\`\`', 1)[1].split('\`\`\`', 1)[0].strip()
                return json.loads(part)
            except Exception:
                pass
        return v
    elif isinstance(v, dict):
        return {k: _anyagent_smart_parse(sub_v) for k, sub_v in v.items()}
    elif isinstance(v, list):
        return [_anyagent_smart_parse(sub_v) for sub_v in v]
    return v

def _anyagent_find_ticket_dir(ticket_id_or_obj):
    if isinstance(ticket_id_or_obj, dict):
        for k in ('targetFolder', 'entityUri', 'path'):
            p = ticket_id_or_obj.get(k)
            if isinstance(p, str) and p.strip():
                clean_p = p.replace('file://', '')
                if os.path.isdir(clean_p):
                    return clean_p
        tid = ticket_id_or_obj.get('ticketId') or ticket_id_or_obj.get('ticket_id') or ticket_id_or_obj.get('ticketName') or ticket_id_or_obj.get('id')
    else:
        tid = str(ticket_id_or_obj or '').strip()
    if not tid:
        return None
    if os.path.isdir(tid):
        return tid
    roots = []
    for base in (_ANYAGENT_WS_DIR, _ANYAGENT_TICKET_DIR):
        cur = base
        for _ in range(4):
            if cur and cur not in roots and os.path.isdir(cur):
                roots.append(cur)
            parent = os.path.dirname(cur) if cur else ''
            if not parent or parent == cur:
                break
            cur = parent
    for r in roots:
        cand = os.path.join(r, tid)
        if os.path.isdir(cand) and (os.path.exists(os.path.join(cand, '.agents', 'ticket.md')) or os.path.exists(os.path.join(cand, 'ticket.md'))):
            return cand
    return None

def _anyagent_extract_clean_meta_val(raw_val):
    if raw_val is None:
        return None
    if isinstance(raw_val, (list, dict)):
        if isinstance(raw_val, list):
            return raw_val
        if 'rows' in raw_val and isinstance(raw_val['rows'], list):
            sql_out = str(raw_val.get('sqlOutput') or '').strip()
            if len(raw_val['rows']) > 0 or (sql_out and not sql_out.startswith('Status: FAILED')):
                return raw_val['rows']
            if sql_out:
                return sql_out
            return raw_val['rows']
        if any(k in raw_val for k in ('prompt', 'preInjectedPrompt', 'userPrompt', 'userPrompts')):
            out = str(raw_val.get('output') or '').strip()
            return _anyagent_smart_parse(out) if out else None
        if any(k in raw_val for k in ('pythonCode', 'code', 'pythonPath')):
            res = raw_val.get('result')
            if res is not None and str(res).strip() != '':
                return _anyagent_smart_parse(res)
            out = str(raw_val.get('output') or '').strip()
            return _anyagent_smart_parse(out) if out else None
        if 'url' in raw_val and 'content' in raw_val:
            c = str(raw_val.get('content') or '').strip()
            return _anyagent_smart_parse(c) if c else None
        if ('httpUrl' in raw_val or 'httpResponseStatus' in raw_val or 'httpResponseData' in raw_val or 'httpResponseBody' in raw_val):
            # http_request ticket value (same names as the template config)
            http_data = raw_val.get('httpResponseData') if raw_val.get('httpResponseData') is not None else raw_val.get('httpResponseBody')
            if http_data is None:
                return None
            return _anyagent_smart_parse(http_data) if isinstance(http_data, str) else http_data
        if (('status' in raw_val and any(k in raw_val for k in ('data', 'body', 'headers', 'statusText', 'ok', 'rawText'))) or
            ('url' in raw_val and any(k in raw_val for k in ('data', 'body', 'rawText', 'status', 'headers')))):
            # older tickets: post-run record with short names
            http_data = raw_val.get('data') if raw_val.get('data') is not None else (raw_val.get('body') if raw_val.get('body') is not None else raw_val.get('rawText'))
            if http_data is not None:
                return _anyagent_smart_parse(http_data) if isinstance(http_data, str) else http_data
        if any(k in raw_val for k in ('sshLastRawEntries', 'sshLastOutput', 'lastRawEntries', 'lastNOutput', 'sshHost', 'sshCommands')) or ('host' in raw_val and ('outputLines' in raw_val or 'sshOutputLines' in raw_val)):
            # ssh ticket value: template config names (sshLastRawEntries, ...); short names are from older tickets
            raw_entries = raw_val.get('sshLastRawEntries') if raw_val.get('sshLastRawEntries') is not None else raw_val.get('lastRawEntries')
            max_l = int(raw_val.get('sshOutputLines') or raw_val.get('outputLines') or 50)
            if isinstance(raw_entries, list) and len(raw_entries) > 0:
                ssh_obj = {}
                for ent in raw_entries:
                    if isinstance(ent, dict):
                        c_key = str(ent.get('command') or '').strip()
                        if c_key:
                            r_out = str(ent.get('rawOutput') or '').replace('\\r\\n', '\\n').replace('\\r', '\\n')
                            r_lines = r_out.split('\\n') if r_out else []
                            while len(r_lines) > 0 and r_lines[-1] == '':
                                r_lines.pop()
                            ssh_obj[c_key] = r_lines[-max_l:] if max_l > 0 and len(r_lines) > max_l else r_lines
                return ssh_obj
            last_n = str(raw_val.get('sshLastOutput') or raw_val.get('lastNOutput') or '').strip()
            if last_n:
                return _anyagent_smart_parse(last_n)
            out = str(raw_val.get('sshOutput') or raw_val.get('output') or '').strip()
            return _anyagent_smart_parse(out) if out else {}
        if 'text' in raw_val:
            t = str(raw_val.get('text') or '').strip()
            return _anyagent_smart_parse(t) if t else None
        if 'output' in raw_val:
            o = str(raw_val.get('output') or '').strip()
            return _anyagent_smart_parse(o) if o else None
        if 'result' in raw_val:
            return _anyagent_smart_parse(raw_val.get('result'))
        return raw_val
    if isinstance(raw_val, str):
        s = raw_val.strip()
        if not s or s.startswith('(Pending AI Execution') or s == '(Python script ready)':
            return None
        if (s.startswith('{') and s.endswith('}')) or (s.startswith('[') and s.endswith(']')):
            try:
                parsed = json.loads(s)
                return _anyagent_extract_clean_meta_val(parsed)
            except Exception:
                pass
        return _anyagent_smart_parse(s)
    return raw_val

def get_outputs(ticket=None, *, ticket_id=None, ticket_name=None, tickets=None, field=None, **kwargs):
    target = ticket if ticket is not None else (ticket_id if ticket_id is not None else (ticket_name if ticket_name is not None else tickets))
    if target is None:
        return None
    lookup_key = None
    if isinstance(target, str):
        lookup_key = target.strip()
    elif isinstance(target, dict):
        lookup_key = str(target.get('ticketId') or target.get('ticket_id') or target.get('ticketName') or target.get('id') or '').strip()
    res = None
    if lookup_key:
        if lookup_key in _pre_resolved_outputs:
            res = _pre_resolved_outputs[lookup_key]
        elif lookup_key.lower() in _pre_resolved_outputs:
            res = _pre_resolved_outputs[lookup_key.lower()]
    if res is None and isinstance(target, dict) and 'outputs' in target and isinstance(target['outputs'], dict):
        res = _anyagent_smart_parse(target['outputs'])
    if res is None:
        t_dir = _anyagent_find_ticket_dir(target)
        if not t_dir:
            return None
        md_path = os.path.join(t_dir, '.agents', 'ticket.md')
        if not os.path.exists(md_path):
            md_path = os.path.join(t_dir, 'ticket.md')
        if not os.path.exists(md_path):
            return None
    custom_meta = {}
    ticket_type = ''
    in_self = False
    try:
        with open(md_path, 'r', encoding='utf-8') as f:
            for line in f:
                rline = line.rstrip('\\r\\n')
                if rline.startswith('### Self Defined Data'):
                    in_self = True
                    continue
                if rline.startswith('### ') or (rline.startswith('## ') and not rline.startswith('## Overview')):
                    in_self = False
                m = re.match(r'^\\s*-\\s*\\*\\*([^*]+)\\*\\*:\\s*(.*)$', rline)
                if m:
                    k = m.group(1).strip()
                    v = m.group(2).strip()
                    if in_self and rline.startswith('  -'):
                        custom_meta[k] = v
                    elif k == 'Ticket Type' and v:
                        ticket_type = v
    except Exception:
        return None
    # CI-51: long values live in .agents/fields/<key>.txt; ticket.md keeps only a reference
    for _ck, _cv in list(custom_meta.items()):
        _rm = re.match(r'^@file\\((\\.agents/fields/[a-z0-9_-]+\\.txt)\\) sha256:[0-9a-f]{64} chars:\\d+$', str(_cv).strip())
        if _rm:
            try:
                with open(os.path.join(t_dir, *_rm.group(1).split('/')), 'r', encoding='utf-8') as _ff:
                    custom_meta[_ck] = _ff.read()
            except Exception:
                pass
    # Locate schema yaml to check for output component and outputSpecs
    schema_paths = []
    if ticket_type:
        slug_variants = []
        for cand_slug in [
            ticket_type.strip(),
            ticket_type.strip().lower(),
            re.sub(r'[-_\\s]+', '-', ticket_type.strip().lower()),
            re.sub(r'[-_\\s]+', '_', ticket_type.strip().lower()),
        ]:
            if cand_slug and cand_slug not in slug_variants:
                slug_variants.append(cand_slug)
        cur = t_dir
        for _ in range(4):
            for sv in slug_variants:
                schema_paths.append(os.path.join(cur, '.agents', 'entity_type', f'{sv}.yaml'))
                schema_paths.append(os.path.join(cur, '.agents', 'entity_type', f'{sv}.yml'))
            parent = os.path.dirname(cur)
            if not parent or parent == cur:
                break
            cur = parent
        for sv in slug_variants:
            schema_paths.append(os.path.join(_ANYAGENT_GLOBAL_ENTITY_TYPE_DIR, f'{sv}.yaml'))
            schema_paths.append(os.path.join(_ANYAGENT_GLOBAL_ENTITY_TYPE_DIR, f'{sv}.yml'))
    has_output_comp = False
    output_specs = []
    # CI-83: a ticket with a template snapshot uses its own structure, not the live template
    _snap_path = os.path.join(t_dir, '.agents', 'template_snapshot.json')
    if os.path.exists(_snap_path):
        try:
            with open(_snap_path, 'r', encoding='utf-8') as _sf:
                _snap = json.load(_sf)
            for _f in (_snap.get('fields') or []):
                if isinstance(_f, dict) and _f.get('type') in ('output', 'result'):
                    has_output_comp = True
                    for _sp in (_f.get('outputSpecs') or []):
                        if isinstance(_sp, dict) and _sp.get('fieldKey') and _sp.get('enabled', True) is not False:
                            output_specs.append({'fieldKey': _sp.get('fieldKey'), 'label': _sp.get('label') or _sp.get('fieldKey'), 'enabled': True})
            schema_paths = []
        except Exception:
            pass
    for sp in schema_paths:
        if os.path.exists(sp):
            try:
                with open(sp, 'r', encoding='utf-8') as sf:
                    ytext = sf.read()
                if re.search(r'^\\s*type:\\s*(output|result)\\s*$', ytext, re.MULTILINE):
                    has_output_comp = True
                    in_specs = False
                    cur_spec = {}
                    for yline in ytext.splitlines():
                        if re.match(r'^\\s*outputSpecs:\\s*$', yline):
                            in_specs = True
                            continue
                        if in_specs:
                            if re.match(r'^\\s*-\\s+fieldKey:\\s*(.+)$', yline):
                                if cur_spec.get('fieldKey') and cur_spec.get('enabled', True) is not False:
                                    output_specs.append(cur_spec)
                                fk = re.match(r'^\\s*-\\s+fieldKey:\\s*(.+)$', yline).group(1).strip().strip('"').strip("'")
                                cur_spec = {'fieldKey': fk, 'label': fk, 'enabled': True}
                            elif re.match(r'^\\s+label:\\s*(.+)$', yline) and cur_spec:
                                cur_spec['label'] = re.match(r'^\\s+label:\\s*(.+)$', yline).group(1).strip().strip('"').strip("'")
                            elif re.match(r'^\\s+enabled:\\s*(.+)$', yline) and cur_spec:
                                cur_spec['enabled'] = re.match(r'^\\s+enabled:\\s*(.+)$', yline).group(1).strip().lower() != 'false'
                            elif re.match(r'^\\s{0,4}[a-zA-Z_-]+:', yline) and not yline.strip().startswith('-'):
                                in_specs = False
                    if cur_spec.get('fieldKey') and cur_spec.get('enabled', True) is not False:
                        output_specs.append(cur_spec)
                break
            except Exception:
                pass
    saved_outputs = {}
    for mk, mv in custom_meta.items():
        if re.match(r'^output(\\s+\\d+|_\\d+)?$', mk.strip(), re.IGNORECASE) and mv.startswith('{'):
            try:
                parsed_out = json.loads(mv)
                if isinstance(parsed_out, dict):
                    for ok, ov in parsed_out.items():
                        if ok not in ('outputSpecs', 'output_specs'):
                            saved_outputs[ok] = ov
            except Exception:
                pass
    if not has_output_comp and not saved_outputs:
        res = None
    elif output_specs:
        out_dict = {}
        for spec in output_specs:
            lbl = spec.get('label') or spec.get('fieldKey')
            fk = spec.get('fieldKey') or lbl
            val = None
            raw_m = custom_meta.get(lbl) or custom_meta.get(fk)
            if raw_m is not None:
                val = _anyagent_extract_clean_meta_val(raw_m)
            if val is None or val == '':
                if lbl in saved_outputs:
                    val = _anyagent_extract_clean_meta_val(saved_outputs[lbl])
                elif fk in saved_outputs:
                    val = _anyagent_extract_clean_meta_val(saved_outputs[fk])
            out_dict[lbl] = val
        res = out_dict
    elif saved_outputs:
        out_dict = {}
        for ok, ov in saved_outputs.items():
            out_dict[ok] = _anyagent_extract_clean_meta_val(ov)
        res = out_dict if out_dict else None
    else:
        res = None
    if field and isinstance(res, dict):
        f = str(field).strip()
        if f in res:
            return res[f]
        for k, v in res.items():
            if str(k).strip().lower() == f.lower():
                return v
        norm_f = re.sub(r'[^a-zA-Z0-9]', '', f).lower()
        for k, v in res.items():
            if re.sub(r'[^a-zA-Z0-9]', '', str(k)).lower() == norm_f:
                return v
        for k, v in res.items():
            norm_k = re.sub(r'[^a-zA-Z0-9]', '', str(k)).lower()
            if (norm_f and norm_f in norm_k) or (norm_k and norm_k in norm_f):
                return v
        return res.get(f)
    return res

GET_OUTPUTS = get_outputs

def get_ticket(ticket=None, *, ticket_id=None, ticket_name=None, field=None, ticket_type=None, **kwargs):
    target = ticket if ticket is not None else (ticket_id if ticket_id is not None else ticket_name)
    res = None
    if isinstance(target, dict):
        res = target
    elif isinstance(target, str) and target.strip() in _pre_resolved_tickets:
        res = _pre_resolved_tickets[target.strip()]
    elif isinstance(target, str) and target.strip().lower() in _pre_resolved_tickets:
        res = _pre_resolved_tickets[target.strip().lower()]
    else:
        res = target
    if field and isinstance(res, dict):
        f = str(field).strip()
        if f in res:
            return res[f]
        outputs = res.get('outputs')
        if isinstance(outputs, dict) and f in outputs:
            return outputs[f]
        custom_metadata = res.get('customMetadata') or res.get('custom_metadata')
        if isinstance(custom_metadata, dict) and f in custom_metadata:
            return custom_metadata[f]
        lower_f = f.lower()
        for k, v in res.items():
            if str(k).lower() == lower_f:
                return v
        if isinstance(outputs, dict):
            for k, v in outputs.items():
                if str(k).lower() == lower_f:
                    return v
        if isinstance(custom_metadata, dict):
            for k, v in custom_metadata.items():
                if str(k).lower() == lower_f:
                    return v
    return res

GET_TICKET = get_ticket

def get_tickets(ticket=None, *, ticket_id=None, ticket_name=None, tickets=None, ticket_type=None, status=None, title=None, field=None, **kwargs):
    if ticket is not None or ticket_id is not None or ticket_name is not None or tickets is not None:
        target = ticket if ticket is not None else (ticket_id if ticket_id is not None else (ticket_name if ticket_name is not None else tickets))
        return get_ticket(target, field=field)
    res_list = []
    for t in _pre_resolved_tickets.values():
        if not isinstance(t, dict):
            continue
        if ticket_type and str(t.get('ticketType', '')).lower() != str(ticket_type).lower():
            continue
        if status and str(t.get('status', '')).lower() != str(status).lower():
            continue
        if title and str(title).lower() not in str(t.get('title', '')).lower():
            continue
        if field:
            f = str(field).strip()
            val = t.get(f)
            if val is None and isinstance(t.get('outputs'), dict):
                val = t['outputs'].get(f)
            if val is None and isinstance(t.get('customMetadata'), dict):
                val = t['customMetadata'].get(f)
            res_list.append(val)
        else:
            res_list.append(t)
    return res_list

GET_TICKETS = get_tickets

def _anyagent_extract_sql_preview_rows(text):
    if not isinstance(text, str) or '--- [Query Rows Preview' not in text:
        return None
    try:
        after_hdr = text.split('--- [Query Rows Preview', 1)[1]
        nl_idx = after_hdr.find('\\n')
        if nl_idx != -1:
            json_part = after_hdr[nl_idx + 1:].strip()
            if json_part.startswith('[') and json_part.endswith(']'):
                return json.loads(json_part)
    except Exception:
        pass
    return None

def _anyagent_unwrap_primitive_val(k, v):
    if k in ('Parameters', 'parameters'):
        if isinstance(v, str) and v.strip().startswith('{'):
            try:
                return json.loads(v.strip())
            except Exception:
                pass
        return v if isinstance(v, dict) else _anyagent_smart_parse(v)
    if isinstance(v, str):
        s = v.strip()
        if not str(k).endswith('.sqlOutput') and not str(k).endswith('_output'):
            preview_rows = _anyagent_extract_sql_preview_rows(s)
            if preview_rows is not None:
                return preview_rows
        if s.startswith('{') and s.endswith('}'):
            try:
                parsed = json.loads(s)
                if isinstance(parsed, dict):
                    return _anyagent_unwrap_primitive_val(k, parsed)
            except Exception:
                pass
        return _anyagent_smart_parse(v)
    if isinstance(v, dict):
        if any(pk in v for pk in ('preInjectedPrompt', 'userPrompts', 'targetModel')):
            out = str(v.get('output') or '').strip()
            return _anyagent_smart_parse(out) if out else {}
        if any(pk in v for pk in ('pythonCode', 'pythonPath', 'pythonEnvMode', 'externalScripts')):
            res = v.get('result')
            if res is not None and str(res).strip() != '':
                return _anyagent_smart_parse(res)
            out = str(v.get('output') or '').strip()
            return _anyagent_smart_parse(out) if out else {}
        if 'url' in v and 'content' in v and ('credentials' in v or 'lastFetched' in v):
            c = str(v.get('content') or '').strip()
            return _anyagent_smart_parse(c) if c else ''
        if (('status' in v and any(pk in v for pk in ('data', 'body', 'headers', 'statusText', 'ok', 'rawText'))) or
            ('url' in v and any(pk in v for pk in ('data', 'body', 'rawText', 'status', 'headers'))) or
            ('httpResponseData' in v or 'httpResponseBody' in v)):
            http_payload = v.get('data') if v.get('data') is not None else (v.get('body') if v.get('body') is not None else (v.get('rawText') if v.get('rawText') is not None else (v.get('httpResponseData') if v.get('httpResponseData') is not None else v.get('httpResponseBody'))))
            if http_payload is not None:
                return _anyagent_smart_parse(http_payload)
        if 'rows' in v and isinstance(v['rows'], list) and ('columns' in v or 'dbEngine' in v or 'sqlOutput' in v):
            if len(v['rows']) > 0:
                return v['rows']
            sql_out = str(v.get('sqlOutput') or '').strip()
            preview_rows = _anyagent_extract_sql_preview_rows(sql_out)
            if preview_rows is not None:
                return preview_rows
            return v['rows']
        return {sub_k: _anyagent_smart_parse(sub_v) for sub_k, sub_v in v.items()}
    return _anyagent_smart_parse(v)

TICKET_CONTEXT = {k: _anyagent_unwrap_primitive_val(k, v) for k, v in _raw_context.items()}
if 'Parameters' in TICKET_CONTEXT and 'Inputs' not in TICKET_CONTEXT:
    TICKET_CONTEXT['Inputs'] = TICKET_CONTEXT['Parameters']
elif 'Inputs' in TICKET_CONTEXT and 'Parameters' not in TICKET_CONTEXT:
    TICKET_CONTEXT['Parameters'] = TICKET_CONTEXT['Inputs']
ticket_context = TICKET_CONTEXT
context = TICKET_CONTEXT

# Expose valid Python identifiers from TICKET_CONTEXT and TICKET_CONTEXT['Parameters'] directly into globals()
import builtins as _py_builtins, keyword as _py_keyword, time as _py_time, uuid as _py_uuid
_ANYAGENT_RPC_REQ_FILE = ${JSON.stringify(rpcReqUri.fsPath)}
_ANYAGENT_RPC_RES_FILE = ${JSON.stringify(rpcResUri.fsPath)}
_ANYAGENT_RPC_ENABLED = ${needsHostRpc ? 'True' : 'False'}

def _anyagent_host_rpc(fn_name, payload, timeout_sec=600.0):
    if not _ANYAGENT_RPC_ENABLED:
        raise RuntimeError(f"{fn_name} cannot reach AnyAgent from this card: write the call as {fn_name}(...) in the card code so the card connects to AnyAgent.")
    req_id = _py_uuid.uuid4().hex
    try:
        if os.path.exists(_ANYAGENT_RPC_RES_FILE):
            os.remove(_ANYAGENT_RPC_RES_FILE)
    except Exception:
        pass
    tmp_req = _ANYAGENT_RPC_REQ_FILE + ".tmp"
    with open(tmp_req, "w", encoding="utf-8") as _rf:
        json.dump({"id": req_id, "fn": fn_name, "payload": payload}, _rf, ensure_ascii=False, default=str)
    os.replace(tmp_req, _ANYAGENT_RPC_REQ_FILE)
    deadline = _py_time.time() + timeout_sec
    while _py_time.time() < deadline:
        if os.path.exists(_ANYAGENT_RPC_RES_FILE):
            try:
                with open(_ANYAGENT_RPC_RES_FILE, "r", encoding="utf-8") as _sf:
                    _resp = json.load(_sf)
                if isinstance(_resp, dict) and _resp.get("id") == req_id:
                    try:
                        os.remove(_ANYAGENT_RPC_RES_FILE)
                    except Exception:
                        pass
                    if not _resp.get("ok", False):
                        raise RuntimeError(_resp.get("error") or f"{fn_name} failed")
                    return _resp.get("result")
            except json.JSONDecodeError:
                pass
        _py_time.sleep(0.04)
    raise TimeoutError(f"{fn_name} timed out waiting for AnyAgent host response")

def CREATE_TICKETS(ticket_type=None, title=None, path=None, parameters=None, params=None, target_path=None, target_folder=None, folder=None, folder_name=None, auto_run=False, description=None, field_values=None, **kwargs):
    merged_params = {}
    raw_p = parameters if isinstance(parameters, dict) else (params if isinstance(params, dict) else {})
    merged_params.update(raw_p)
    for _k, _v in kwargs.items():
        if _k not in ('type', 'name', 'fieldValues', 'autoRun', 'folderName'):
            merged_params[_k] = _v
    _fv = field_values if isinstance(field_values, dict) else kwargs.get('fieldValues')
    res = _anyagent_host_rpc("CREATE_TICKETS", {
        "ticketType": ticket_type or kwargs.get("type") or "",
        "title": title or kwargs.get("name") or "",
        "targetPath": path or target_path or target_folder or folder or ".",
        "folderName": folder_name or kwargs.get("folderName"),
        "description": description,
        "parameters": merged_params,
        "fieldValues": _fv if isinstance(_fv, dict) else None,
        "autoRun": bool(auto_run or kwargs.get("autoRun", False))
    })
    return res
create_tickets = CREATE_TICKETS

def RUN_TICKETS(ticket=None, ticket_id=None, tickets=None, ticket_name=None, parameters=None, params=None, input_params=None, **kwargs):
    target = ticket if ticket is not None else (ticket_id if ticket_id is not None else (tickets if tickets is not None else ticket_name))
    merged_params = {}
    raw_p = parameters if isinstance(parameters, dict) else (params if isinstance(params, dict) else (input_params if isinstance(input_params, dict) else {}))
    merged_params.update(raw_p)
    for _k, _v in kwargs.items():
        if _k not in ('fieldValues',):
            merged_params[_k] = _v
    res = _anyagent_host_rpc("RUN_TICKETS", {
        "target": target,
        "parameters": merged_params
    })
    return res
run_tickets = RUN_TICKETS

_orig_get_outputs = get_outputs
def get_outputs(ticket=None, field=None, *, ticket_id=None, tickets=None, ticket_name=None, ticket_id_or_path=None, **kwargs):
    target = next((_t for _t in (ticket, ticket_id, ticket_id_or_path, tickets, ticket_name) if _t is not None), None)
    if target is None or (isinstance(target, str) and not target.strip()):
        raise ValueError('GET_OUTPUTS: give the ticket: its ID, name or path, e.g. GET_OUTPUTS("DEMO-0003").')
    res = _orig_get_outputs(ticket=target, field=field)
    if res is not None:
        return res
    return _anyagent_host_rpc("GET_OUTPUTS", {"target": target, "field": field})
GET_OUTPUTS = get_outputs

def get_ticket(ticket=None, field=None, *, ticket_id=None, ticket_name=None, ticket_id_or_path=None, **kwargs):
    target = next((_t for _t in (ticket, ticket_id, ticket_id_or_path, ticket_name) if _t is not None), None)
    if target is None or (isinstance(target, str) and not target.strip()):
        raise ValueError('GET_TICKET: give the ticket: its ID, name or path, e.g. GET_TICKET("DEMO-0003").')
    return _anyagent_host_rpc("GET_TICKET", {"target": target, "field": field})
GET_TICKET = get_ticket

def get_tickets(ticket=None, *, ticket_id=None, ticket_name=None, tickets=None, ticket_type=None, status=None, title=None, field=None, path=None, limit=None, **kwargs):
    target = next((_t for _t in (ticket, ticket_id, ticket_name, tickets) if _t is not None), None)
    if target is not None:
        return get_ticket(target, field=field)
    return _anyagent_host_rpc("GET_TICKETS", {"ticket_type": ticket_type if ticket_type is not None else kwargs.get("type"), "status": status, "title": title, "path": path, "limit": limit, "field": field})
GET_TICKETS = get_tickets

def GET_PRIMITIVES_CATALOG(*args, **kwargs):
    return _anyagent_host_rpc("GET_PRIMITIVES_CATALOG", {})
get_primitives_catalog = GET_PRIMITIVES_CATALOG

def DISPLAY(*args, **kwargs):
    for _d_arg in args:
        if isinstance(_d_arg, (dict, list)):
            try:
                print(json.dumps(_d_arg, ensure_ascii=False, indent=2, default=str))
            except Exception:
                print(_d_arg)
        else:
            print(_d_arg)
    return args[0] if len(args) == 1 else (args if args else None)
display = DISPLAY
_py_reserved = set(dir(_py_builtins)) | set(_py_keyword.kwlist) | {'TICKET_CONTEXT', 'ticket_context', 'context', 'OUTPUT', 'RESULT', 'CREATE_TICKETS', 'create_tickets', 'RUN_TICKETS', 'run_tickets', 'GET_OUTPUTS', 'get_outputs', 'GET_TICKETS', 'get_tickets', 'GET_TICKET', 'get_ticket', 'GET_PRIMITIVES_CATALOG', 'get_primitives_catalog', 'DISPLAY', 'display', 'set_output', 'return_output'}
for _ctx_k, _ctx_v in list(TICKET_CONTEXT.items()):
    if isinstance(_ctx_k, str) and _ctx_k.isidentifier() and _ctx_k not in _py_reserved and _ctx_k not in globals():
        globals()[_ctx_k] = _ctx_v
_params_dict = TICKET_CONTEXT.get('Parameters')
if isinstance(_params_dict, dict):
    for _pk, _pv in list(_params_dict.items()):
        if isinstance(_pk, str) and _pk.isidentifier() and _pk not in _py_reserved:
            globals()[_pk] = _pv
            if _pk not in TICKET_CONTEXT:
                TICKET_CONTEXT[_pk] = _pv

try:
    os.environ['ANY_AGENT_CONTEXT'] = json.dumps(_raw_context)
except Exception:
    pass

def _anyagent_capture_exit_output():
    if _ANYAGENT_HAS_EXPLICIT_OUTPUT or os.path.exists(_ANYAGENT_RESULT_FILE):
        return
    gl = globals()
    for candidate in ['OUTPUT', 'RESULT', 'output', 'RETURN_VALUE', 'return_value']:
        if candidate in gl and gl[candidate] is not None:
            try:
                with open(_ANYAGENT_RESULT_FILE, "w", encoding="utf-8") as _f:
                    json.dump({"hasOutput": True, "value": gl[candidate]}, _f, ensure_ascii=False, default=str)
                break
            except Exception:
                pass

atexit.register(_anyagent_capture_exit_output)

`;
			await this.fileService.writeFile(scriptUri, VSBuffer.fromString(header + code));
			try {
				await this.fileService.writeFile(logUri, VSBuffer.fromString(''));
			} catch { }

			// 3. Resolve Python interpreter and virtualenv environment variables
			let cleanPyPath = '';
			// Callers may (despite the signature) pass an interpreter descriptor object instead of a path string
			const pythonPathArg: unknown = pythonPath;
			if (typeof pythonPathArg === 'string') {
				cleanPyPath = pythonPathArg.trim();
			} else if (isWorkflowRecord(pythonPathArg)) {
				cleanPyPath = String(pythonPathArg.interpreterPath || pythonPathArg.pythonPath || '').trim();
			}
			if (cleanPyPath === '[object Object]' || cleanPyPath === 'undefined' || cleanPyPath === 'null') {
				cleanPyPath = '';
			}

			const envDetection = await this.detectPythonEnvironment(wsUri, cleanPyPath);
			const resolvedPython = envDetection.interpreterPath || 'python3';
			const venvRoot = envDetection.venvRoot;

			const isWin = typeof process !== 'undefined' && process.platform === 'win32';
			let venvPrefix = '';
			if (venvRoot) {
				const binDir = isWin
					? URI.joinPath(URI.file(venvRoot), 'Scripts').fsPath
					: URI.joinPath(URI.file(venvRoot), 'bin').fsPath;
				if (isWin) {
					venvPrefix = `set "VIRTUAL_ENV=${venvRoot}" && set "PATH=${binDir};%PATH%" && set "PYTHONHOME=" && `;
				} else {
					venvPrefix = `export VIRTUAL_ENV="${venvRoot}"; export PATH="${binDir}:$PATH"; unset PYTHONHOME; `;
				}
			}

			// 4. Run via background terminal
			const sentinel = `___ANY_AGENT_PY_${timestamp}___`;
			// CI-155: a workflow run with a run folder starts the script inside it
			const terminal = await this._createRunTerminal({ name: 'AnyAgent Python Runner', cwd: options?.runFolderUri ?? wsUri }, options?.ai && {
				...options.ai, sentinel, text: [...(Array.isArray(externalScripts) ? externalScripts : []), code].join('\n'), log: logUri,
				own: [logUri, resultUri, rpcReqUri, URI.file(`${rpcReqUri.fsPath}.tmp`), rpcResUri],
				again: async () => {
					await this.fileService.writeFile(logUri, VSBuffer.fromString(''));
					await this._deleteFiles([resultUri, rpcReqUri, rpcResUri]);
				}
			});

			const escapedPy = resolvedPython.includes(' ') ? `"${resolvedPython}"` : resolvedPython;
			const escapedScript = `"${scriptUri.fsPath}"`;
			const escapedLog = `"${logUri.fsPath}"`;

			// Pipeline: Execute external scripts in order first, then inline script
			const commands: string[] = [];
			const validExtScripts = (Array.isArray(externalScripts) ? externalScripts : []).map(s => (typeof s === 'string' ? s.trim() : '')).filter(Boolean);
			const hasInlineCode = Boolean(code && code.trim().length > 0);
			const totalSteps = validExtScripts.length + (hasInlineCode ? 1 : 0);
			let stepIdx = 0;

			for (let i = 0; i < validExtScripts.length; i++) {
				stepIdx++;
				const rawScript = validExtScripts[i];
				let targetPath = rawScript;
				if (!rawScript.startsWith('/') && !/^[a-zA-Z]:[/\\]/.test(rawScript)) {
					targetPath = URI.joinPath(wsUri, rawScript).fsPath;
				}
				const escExt = `"${targetPath}"`;
				const banner = `>>> [Pipeline Step ${stepIdx}/${totalSteps}] External Script: ${rawScript}`;
				commands.push(`echo ${JSON.stringify(banner)} >> ${escapedLog}`);
				commands.push(`${escapedPy} -u ${escExt} >> ${escapedLog} 2>&1`);
				commands.push(`echo "[✓ Step ${stepIdx} finished with exit code 0]\n" >> ${escapedLog}`);
			}

			if (hasInlineCode || commands.length === 0) {
				stepIdx++;
				const banner = totalSteps > 1
					? `>>> [Pipeline Step ${stepIdx}/${totalSteps}] Inline Python Code`
					: `>>> Running Python Script`;
				commands.push(`echo ${JSON.stringify(banner)} >> ${escapedLog}`);
				commands.push(`${escapedPy} -u ${escapedScript} >> ${escapedLog} 2>&1`);
				commands.push(`echo "[✓ Step ${stepIdx} finished with exit code 0]" >> ${escapedLog}`);
			}

			const chained = commands.join(' && ');
			const runCmd = `${venvPrefix}${chained}; echo "${sentinel}:$?"`;

			let exitCode = 0;
			let finished = false;
			// the time limit: the run is stopped (terminal disposed below) and reported as failed
			let timedOut = false;
			// undefined: "No limit" (no timer; the run ends by itself or with Stop, which aborts it via _activeTerminals)
			const timeLimitMs = pythonTimeLimitMs(timeLimit);
			let limitTimer: ReturnType<typeof setTimeout> | undefined;
			let activeEntry: { terminal: IRunTerminal; abort: () => void; label: string } | undefined;

			let rpcPollTimer: number | null = null;
			let rpcInFlight = false;
			// CI-276: tickets the script runs keep the limit of the AI that started it
			const aiCallChain = aiOnlyCallChain({ ...options?.startedBy, aiLimit: options?.ai?.limit });
			const aiChain = aiCallChain ? { callChain: aiCallChain } : {};
			if (needsHostRpc) {
				rpcPollTimer = mainWindow.setInterval(async () => {
					if (rpcInFlight || finished) {
						return;
					}
					rpcInFlight = true;
					try {
						if (!(await this.fileService.exists(rpcReqUri))) {
							return;
						}
						const rawReq = (await this.fileService.readFile(rpcReqUri)).value.toString();
						try {
							await this.fileService.del(rpcReqUri);
						} catch { }
						const req = JSON.parse(rawReq);
						const reqId = req?.id;
						const fn = String(req?.fn || '').toUpperCase();
						const payload = req?.payload || {};
						let rpcResult: unknown = null;
						let rpcError: string | undefined;
						try {
							if (fn === 'CREATE_TICKETS') {
								// CI-136: ticket_type and title are required (no silent "Task" / "New Ticket");
								// description and field_values are passed on like the tool does
								const createdTicketRes = await this.createTicketForPython({
									// CI-155: relative to the run folder when the workflow run has one
									workspaceUri: options?.runFolderUri ?? wsUri,
									targetPath: payload.targetPath || '.',
									ticketType: typeof payload.ticketType === 'string' ? payload.ticketType : '',
									title: typeof payload.title === 'string' ? payload.title : '',
									folderName: payload.folderName || undefined,
									description: typeof payload.description === 'string' && payload.description.trim() ? payload.description : undefined,
									parameters: isWorkflowRecord(payload.parameters) ? payload.parameters : {},
									fieldValues: isWorkflowRecord(payload.fieldValues) ? payload.fieldValues : undefined
								});
								rpcResult = createdTicketRes;
								if (createdTicketRes?.success && payload.autoRun) {
									await this.runTicket({
										workspaceUri: wsUri,
										ticketIdOrPath: createdTicketRes.entityUri || createdTicketRes.ticketId || createdTicketRes.ticketName || '',
										inputParams: isWorkflowRecord(payload.parameters) ? payload.parameters : {},
										...aiChain,
										runBy: runOrigin?.by,
										runByName: runOrigin?.name
									});
								}
							} else if (fn === 'RUN_TICKETS') {
								let target = payload.target;
								if (isWorkflowRecord(target)) {
									target = target.entityUri || target.ticketId || target.ticketName || '';
								}
								rpcResult = await this.runTicket({
									workspaceUri: wsUri,
									ticketIdOrPath: String(target || ''),
									inputParams: isWorkflowRecord(payload.parameters) ? payload.parameters : {},
									...aiChain,
									runBy: runOrigin?.by,
									runByName: runOrigin?.name
								});
							} else if (fn === 'GET_OUTPUTS') {
								rpcResult = await this.getOutputsForPython(wsUri, payload.target, payload.field);
							} else if (fn === 'GET_TICKET') {
								rpcResult = await this.getTicketForPython(wsUri, payload.target, payload.field);
							} else if (fn === 'GET_TICKETS') {
								rpcResult = await this.getTicketsForPython(options?.runFolderUri ?? wsUri, isWorkflowRecord(payload) ? payload : {});
							} else if (fn === 'GET_PRIMITIVES_CATALOG') {
								// CI-136: available in ticket Python cards too (it used to exist only in workflow Python)
								rpcResult = await this.getPrimitivesCatalog(wsUri);
							} else {
								rpcError = `Unknown host RPC function: ${fn}`;
							}
						} catch (callErr) {
							rpcError = callErr?.message || String(callErr);
						}
						const respPayload = rpcError
							? { id: reqId, ok: false, error: rpcError }
							: { id: reqId, ok: true, result: rpcResult };
						await this.fileService.writeFile(rpcResUri, VSBuffer.fromString(JSON.stringify(respPayload)));
					} catch {
						// Ignore transient partial read
					} finally {
						rpcInFlight = false;
					}
				}, 80);
			}

			const waitPromise = new Promise<void>((resolve) => {
				// Assigned below, once the listeners are registered (finishOnce may run before that)
				const terminalListeners: { data?: { dispose(): void }; exit?: { dispose(): void }; token?: { dispose(): void } } = {};
				const finishOnce = (codeOverride?: number) => {
					if (!finished) {
						if (typeof codeOverride === 'number') {
							exitCode = codeOverride;
						}
						finished = true;
						if (rpcPollTimer) {
							mainWindow.clearInterval(rpcPollTimer);
							rpcPollTimer = null;
						}
						if (limitTimer !== undefined) {
							clearTimeout(limitTimer);
							limitTimer = undefined;
						}
						terminalListeners.data?.dispose();
						terminalListeners.exit?.dispose();
						terminalListeners.token?.dispose();
						resolve();
					}
				};
				activeEntry = {
					terminal,
					abort: () => finishOnce(130),
					label: 'AnyAgent Python Runner'
				};
				this._activeTerminals.add(activeEntry);
				// CI-189: Stop of the agent that started it (anyagent_run_component) stops only this script
				const pyEntry = activeEntry;
				const pyTokenListener = options?.token?.onCancellationRequested(() => {
					try { terminal.sendText?.('\x03', false); } catch { }
					try { pyEntry.abort(); } catch { }
					this._activeTerminals.delete(pyEntry);
					try { terminal.dispose?.(); } catch { }
				});
				if (pyTokenListener) {
					terminalListeners.token = pyTokenListener;
				}

				const regex = new RegExp(`${sentinel}:(\\d+)`);
				terminalListeners.data = terminal.onData(data => {
					const match = regex.exec(data);
					if (match) {
						finishOnce(parseInt(match[1], 10));
					}
				});

				terminalListeners.exit = terminal.onExit(code => {
					finishOnce(typeof code === 'number' ? code : exitCode);
				});

				if (timeLimitMs !== undefined) {
					// re-armed in steps: one setTimeout cannot wait longer than ~24.8 days (there is no upper bound)
					const end = Date.now() + timeLimitMs;
					// CI-276: while the user is asked the time does not run
					const deadline = () => end + (terminal.waitedMs ?? 0);
					const armLimit = () => {
						limitTimer = setTimeout(() => {
							if (finished) {
								return;
							}
							if (Date.now() < deadline()) {
								armLimit();
								return;
							}
							timedOut = true;
							finishOnce();
						}, Math.min(Math.max(deadline() - Date.now(), terminal.waitedMs ? 200 : 0), 2_000_000_000));
					};
					armLimit();
				}
			});

			try {
				if (this._cancelEpoch !== startEpoch) {
					activeEntry?.abort();
				} else {
					await terminal.sendText(runCmd, true);
					await waitPromise;
				}
			} finally {
				if (rpcPollTimer) {
					mainWindow.clearInterval(rpcPollTimer);
					rpcPollTimer = null;
				}
				try { await this.fileService.del(rpcReqUri); } catch { }
				try { await this.fileService.del(rpcResUri); } catch { }
				if (activeEntry) {
					this._activeTerminals.delete(activeEntry);
				}
			}

			// 5. Read output log and result JSON
			let output = '';
			if (await this.fileService.exists(logUri)) {
				try {
					output = (await this.fileService.readFile(logUri)).value.toString();
				} catch { }
			}

			let scriptResult: unknown = undefined;
			if (await this.fileService.exists(resultUri)) {
				try {
					const resultRaw = (await this.fileService.readFile(resultUri)).value.toString();
					const parsed = JSON.parse(resultRaw);
					if (parsed && parsed.hasOutput) {
						scriptResult = parsed.value;
					}
				} catch { }
			}

			// CI-72: the result is only what the script sets (OUTPUT / RESULT / set_output); printed text is console output

			try {
				terminal.dispose();
			} catch { }
			for (const tmpUri of [scriptUri, logUri, resultUri]) {
				try {
					if (await this.fileService.exists(tmpUri)) {
						await this.fileService.del(tmpUri);
					}
				} catch { }
			}

			if (this._cancelEpoch !== startEpoch) {
				return {
					success: false,
					output: output.trim() || '[Terminated by Stop]',
					result: undefined,
					exitCode: 130,
					durationMs: Date.now() - startTime,
					pythonPath: resolvedPython,
					error: 'Python script execution cancelled by Stop request'
				};
			}

			const judged = judgePythonScriptEnd(exitCode, timedOut, timeLimitMs ?? 0);
			const end = { ...judged, error: judged.success ? undefined : withLimitNote(judged.error, terminal.limitNote) };
			if (judged.success && terminal.limitNote) {
				output = `${output.trim()}\n[${terminal.limitNote}]`;
			}
			if (!end.success && end.error) {
				this.logService.warn(`[TicketWorkflowRuntime] ${end.error}`);
			}
			return {
				success: end.success,
				output: output.trim(),
				result: end.keepResult ? scriptResult : undefined,
				exitCode: end.exitCode,
				durationMs: Date.now() - startTime,
				pythonPath: resolvedPython,
				...(end.error ? { error: end.error } : {})
			};
		} catch (err) {
			for (const tmpUri of [scriptUri, logUri, resultUri]) {
				try {
					if (await this.fileService.exists(tmpUri)) {
						await this.fileService.del(tmpUri);
					}
				} catch { }
			}
			this.logService.error('[TicketWorkflowRuntime] executePythonScript error:', err);
			return {
				success: false,
				output: '',
				exitCode: 1,
				durationMs: Date.now() - startTime,
				pythonPath,
				error: err.message || String(err)
			};
		}
	}

	/**
	 * The hidden terminal of a component's program. CI-276: when an AI started the run the same script runs inside the limit
	 * of that AI instead (macOS).
	 */
	private async _createRunTerminal(o: { readonly name: string; readonly cwd: URI; readonly isTransient?: boolean; readonly env?: Record<string, string> }, ai: undefined | (Omit<ILimitedStart, 'limit'> & {
		readonly limit: Pick<IAiRunLimit, 'run'>; readonly sentinel: string; readonly text: string; readonly log?: URI; readonly own: readonly URI[]; readonly approved?: readonly string[]; readonly again?: () => Promise<void>;
	})): Promise<IRunTerminal> {
		if (ai && isMacintosh) {
			return new LimitedTerminal(this.localPrograms(), ai.limit, {
				action: ai.action, text: ai.text, cwd: o.cwd.fsPath, own: ai.own.map(u => u.fsPath), ...(ai.approved?.length ? { approved: ai.approved } : {}), ...(ai.again ? { again: ai.again } : {})
			}, { cwd: o.cwd.fsPath, end: new RegExp(`${ai.sentinel}:(\\d+)`), ...(ai.log ? { log: ai.log.fsPath } : {}), ...(o.env ? { env: o.env } : {}) });
		}
		return this.terminalService.createTerminal({ config: { name: o.name, cwd: o.cwd, hideFromUser: true, ...(o.isTransient ? { isTransient: true } : {}), ...(o.env ? { env: o.env } : {}) } });
	}

	/** Ends the wait for a program after `ms`, without the time the user was asked (CI-276). */
	private _finishAfter(terminal: IRunTerminal, ms: number, finished: () => boolean, finish: () => void): void {
		const from = Date.now();
		const look = () => {
			const left = from + ms + (terminal.waitedMs ?? 0) - Date.now();
			if (!finished()) {
				if (left <= 0) {
					finish();
				} else {
					setTimeout(look, Math.max(left, 200));
				}
			}
		};
		setTimeout(look, ms);
	}

	private async _deleteFiles(files: readonly URI[]): Promise<void> {
		for (const file of files) {
			try {
				await this.fileService.del(file);
			} catch { /* not there */ }
		}
	}

	async createVirtualEnv(workspaceUri: string | URI, venvName: string = '.venv'): Promise<IVirtualEnvResult> {
		const wsUri = this._toUri(workspaceUri);
		const rawName = (venvName || '.venv').trim();
		let targetVenvUri: URI;
		if (rawName.startsWith('/') || /^[a-zA-Z]:[/\\]/.test(rawName)) {
			targetVenvUri = URI.file(rawName);
		} else {
			targetVenvUri = URI.joinPath(wsUri, rawName);
		}

		const isWin = typeof process !== 'undefined' && process.platform === 'win32';
		const targetPythonUri = isWin
			? URI.joinPath(targetVenvUri, 'Scripts', 'python.exe')
			: URI.joinPath(targetVenvUri, 'bin', 'python');
		const timestamp = Date.now();
		const logUri = URI.joinPath(wsUri, `.venv_create_${timestamp}.log`);

		try {
			const terminal = await this.terminalService.createTerminal({
				config: {
					name: 'AnyAgent Venv Creator',
					cwd: wsUri,
					hideFromUser: true
				}
			});

			const sentinel = `___VENV_CREATE_${timestamp}___`;
			const cmd = `python3 -m venv "${targetVenvUri.fsPath}" > "${logUri.fsPath}" 2>&1; echo "${sentinel}:$?"`;

			let exitCode = 0;
			let finished = false;

			const waitPromise = new Promise<void>((resolve) => {
				// Assigned below, once the listeners are registered (finishOnce may run before that)
				const terminalListeners: { data?: { dispose(): void }; exit?: { dispose(): void } } = {};
				const finishOnce = (codeOverride?: number) => {
					if (!finished) {
						if (typeof codeOverride === 'number') { exitCode = codeOverride; }
						finished = true;
						terminalListeners.data?.dispose();
						terminalListeners.exit?.dispose();
						resolve();
					}
				};
				const regex = new RegExp(`${sentinel}:(\\d+)`);
				terminalListeners.data = terminal.onData(data => {
					const match = regex.exec(data);
					if (match) {
						finishOnce(parseInt(match[1], 10));
					}
				});

				terminalListeners.exit = terminal.onExit(code => {
					finishOnce(typeof code === 'number' ? code : undefined);
				});

				setTimeout(() => {
					finishOnce();
				}, 60000);
			});

			await terminal.sendText(cmd, true);
			await waitPromise;

			let logOutput = '';
			if (await this.fileService.exists(logUri)) {
				try {
					logOutput = (await this.fileService.readFile(logUri)).value.toString();
					await this.fileService.del(logUri);
				} catch { }
			}

			terminal.dispose();

			const pyRelPath = targetPythonUri.fsPath;
			const exists = await this.fileService.exists(targetPythonUri);
			if (exists || exitCode === 0) {
				return {
					success: true,
					venvPath: targetVenvUri.fsPath,
					pythonPath: pyRelPath,
					output: `Virtual environment created successfully at ${targetVenvUri.fsPath}. Interpreter: ${pyRelPath}`
				};
			} else {
				return {
					success: false,
					venvPath: targetVenvUri.fsPath,
					pythonPath: '',
					output: logOutput,
					error: `Virtual environment creation exited with code ${exitCode}. ${logOutput}`
				};
			}
		} catch (err) {
			return {
				success: false,
				venvPath: targetVenvUri.fsPath,
				pythonPath: '',
				output: '',
				error: err.message || String(err)
			};
		}
	}

	async testPythonInterpreter(workspaceUri: string | URI, pythonPath: string): Promise<IPythonTestResult> {
		const wsUri = this._toUri(workspaceUri);
		const envDetection = await this.detectPythonEnvironment(wsUri, pythonPath);
		if (!envDetection.isValid && envDetection.error) {
			return {
				success: false,
				version: '',
				error: envDetection.error
			};
		}

		const resolved = envDetection.interpreterPath || 'python3';
		const venvRoot = envDetection.venvRoot;
		const isWin = typeof process !== 'undefined' && process.platform === 'win32';
		let venvPrefix = '';
		if (venvRoot) {
			const binDir = isWin
				? URI.joinPath(URI.file(venvRoot), 'Scripts').fsPath
				: URI.joinPath(URI.file(venvRoot), 'bin').fsPath;
			if (isWin) {
				venvPrefix = `set "VIRTUAL_ENV=${venvRoot}" && set "PATH=${binDir};%PATH%" && set "PYTHONHOME=" && `;
			} else {
				venvPrefix = `export VIRTUAL_ENV="${venvRoot}"; export PATH="${binDir}:$PATH"; unset PYTHONHOME; `;
			}
		}

		const timestamp = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
		const tmpDirUri = tempFolderUri();
		const logUri = URI.joinPath(tmpDirUri, `.anyagent_py_test_${timestamp}.log`);

		try {
			const terminal = await this.terminalService.createTerminal({
				config: {
					name: 'AnyAgent Python Tester',
					cwd: wsUri,
					hideFromUser: true
				}
			});

			const sentinel = `___PY_TEST_${timestamp}___`;
			const escaped = resolved.includes(' ') ? `"${resolved}"` : resolved;
			const cmd = `${venvPrefix}${escaped} --version > "${logUri.fsPath}" 2>&1; echo "${sentinel}:$?"`;

			let exitCode = 0;
			let finished = false;

			const waitPromise = new Promise<void>((resolve) => {
				// Assigned below, once the listeners are registered (finishOnce may run before that)
				const terminalListeners: { data?: { dispose(): void }; exit?: { dispose(): void } } = {};
				const finishOnce = (codeOverride?: number) => {
					if (!finished) {
						if (typeof codeOverride === 'number') { exitCode = codeOverride; }
						finished = true;
						terminalListeners.data?.dispose();
						terminalListeners.exit?.dispose();
						resolve();
					}
				};
				const regex = new RegExp(`${sentinel}:(\\d+)`);
				terminalListeners.data = terminal.onData(data => {
					const match = regex.exec(data);
					if (match) {
						finishOnce(parseInt(match[1], 10));
					}
				});

				terminalListeners.exit = terminal.onExit(code => {
					finishOnce(typeof code === 'number' ? code : undefined);
				});

				setTimeout(() => {
					finishOnce();
				}, 15000);
			});

			await terminal.sendText(cmd, true);
			await waitPromise;

			let output = '';
			if (await this.fileService.exists(logUri)) {
				try {
					output = (await this.fileService.readFile(logUri)).value.toString().trim();
					await this.fileService.del(logUri);
				} catch { }
			}

			terminal.dispose();

			if (exitCode === 0 && output) {
				const venvSuffix = envDetection.isVenv ? ` (venv: ${venvRoot})` : '';
				return { success: true, version: `${output}${venvSuffix}` };
			} else {
				return { success: false, version: '', error: output || `Interpreter test exited with code ${exitCode}` };
			}
		} catch (err) {
			return { success: false, version: '', error: err.message || String(err) };
		}
	}

	async analyzeWorkflowPythonNodesWithAst(
		workspaceUri: string | URI,
		pythonPath: string | undefined,
		nodes: Array<{ nodeId: string; title: string; code: string; codeStartLine: number }>
	): Promise<{
		invoked: boolean;
		spansByNodeId: Map<string, Array<{ lineno: number; end_lineno: number }>>;
		syntaxErrors: Array<{ nodeId: string; title: string; line: number; message: string }>;
	}> {
		const spansByNodeId = new Map<string, Array<{ lineno: number; end_lineno: number }>>();
		const syntaxErrors: Array<{ nodeId: string; title: string; line: number; message: string }> = [];
		const nonEmptyNodes = nodes.filter(n => n.code && n.code.trim().length > 0);
		if (nonEmptyNodes.length === 0) {
			return { invoked: true, spansByNodeId, syntaxErrors };
		}

		const wsUri = this._toUri(workspaceUri);
		const envDetection = await this.detectPythonEnvironment(wsUri, pythonPath);
		const resolved = (envDetection.isValid && envDetection.interpreterPath) ? envDetection.interpreterPath : 'python3';
		const timestamp = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
		const tmpDir = tempFolderUri();
		const inputUri = URI.joinPath(tmpDir, `.anyagent_wf_ast_in_${timestamp}.json`);
		const scriptUri = URI.joinPath(tmpDir, `.anyagent_wf_ast_parse_${timestamp}.py`);
		const outUri = URI.joinPath(tmpDir, `.anyagent_wf_ast_out_${timestamp}.json`);

		const pyScript = [
			'import ast, json, sys',
			'in_path, out_path = sys.argv[1], sys.argv[2]',
			'with open(in_path, "r", encoding="utf-8") as f:',
			'    items = json.load(f)',
			'res = {"spans": {}, "errors": []}',
			'for item in items:',
			'    nid = item.get("nodeId", "")',
			'    title = item.get("title", "")',
			'    code = item.get("code", "")',
			'    base_line = int(item.get("codeStartLine", 1))',
			'    try:',
			'        tree = ast.parse(code)',
			'        spans = []',
			'        for stmt in tree.body:',
			'            decs = getattr(stmt, "decorator_list", []) or []',
			'            start_ln = min([stmt.lineno] + [d.lineno for d in decs if hasattr(d, "lineno")])',
			'            end_ln = getattr(stmt, "end_lineno", stmt.lineno) or stmt.lineno',
			'            spans.append({"lineno": start_ln, "end_lineno": end_ln})',
			'        res["spans"][nid] = spans',
			'    except SyntaxError as e:',
			'        err_ln = base_line + ((e.lineno or 1) - 1)',
			'        res["errors"].append({"nodeId": nid, "title": title, "line": err_ln, "message": f"{type(e).__name__}: {e.msg}"})',
			'with open(out_path, "w", encoding="utf-8") as f:',
			'    json.dump(res, f, ensure_ascii=False)',
		].join('\n');

		try {
			await this.fileService.writeFile(inputUri, VSBuffer.fromString(JSON.stringify(nonEmptyNodes)));
			await this.fileService.writeFile(scriptUri, VSBuffer.fromString(pyScript));

			const sentinel = `___PY_AST_${timestamp}___`;
			// CI-276: an AI may have changed the project's Python, and its tools start this: it may write its result only
			const terminal = await this._createRunTerminal({ name: 'AnyAgent Python AST Parser', cwd: wsUri }, { limit: ONLY_OWN_FILES, action: '', text: '', sentinel, own: [outUri] });
			const escapedPy = resolved.includes(' ') ? `"${resolved}"` : resolved;
			const cmd = `${escapedPy} "${scriptUri.fsPath}" "${inputUri.fsPath}" "${outUri.fsPath}"; echo "${sentinel}:$?"`;

			let finished = false;
			const waitPromise = new Promise<void>((resolve) => {
				// Assigned below, once the listeners are registered (finishOnce may run before that)
				const terminalListeners: { data?: { dispose(): void }; exit?: { dispose(): void } } = {};
				const finishOnce = () => {
					if (!finished) {
						finished = true;
						terminalListeners.data?.dispose();
						terminalListeners.exit?.dispose();
						resolve();
					}
				};
				const regex = new RegExp(`${sentinel}:(\\d+)`);
				terminalListeners.data = terminal.onData(data => {
					if (regex.test(data)) {
						finishOnce();
					}
				});
				terminalListeners.exit = terminal.onExit(() => {
					finishOnce();
				});
				setTimeout(() => {
					finishOnce();
				}, 4000);
			});

			await terminal.sendText(cmd, true);
			await waitPromise;
			terminal.dispose();

			let invoked = false;
			if (await this.fileService.exists(outUri)) {
				const rawOut = (await this.fileService.readFile(outUri)).value.toString();
				const parsedOut = JSON.parse(rawOut);
				invoked = true;
				if (parsedOut && typeof parsedOut.spans === 'object') {
					for (const [nid, spArr] of Object.entries(parsedOut.spans)) {
						if (Array.isArray(spArr)) {
							spansByNodeId.set(nid, spArr as Array<{ lineno: number; end_lineno: number }>);
						}
					}
				}
				if (parsedOut && Array.isArray(parsedOut.errors)) {
					for (const e of parsedOut.errors) {
						syntaxErrors.push(e);
					}
				}
			}

			try { await this.fileService.del(inputUri); } catch { }
			try { await this.fileService.del(scriptUri); } catch { }
			try { await this.fileService.del(outUri); } catch { }

			return { invoked, spansByNodeId, syntaxErrors };
		} catch {
			try { await this.fileService.del(inputUri); } catch { }
			try { await this.fileService.del(scriptUri); } catch { }
			try { await this.fileService.del(outUri); } catch { }
			return { invoked: false, spansByNodeId, syntaxErrors };
		}
	}

	async detectPythonEnvironment(workspaceUri: string | URI, candidatePath?: string | unknown): Promise<IPythonEnvironmentDetectionResult> {
		const wsUri = this._toUri(workspaceUri);
		let rawPath = '';
		if (typeof candidatePath === 'string') {
			rawPath = candidatePath.trim();
		} else if (isWorkflowRecord(candidatePath)) {
			rawPath = String(candidatePath.interpreterPath || candidatePath.pythonPath || '').trim();
		}
		if (rawPath === '[object Object]' || rawPath === 'undefined' || rawPath === 'null') {
			rawPath = '';
		}
		const isWin = typeof process !== 'undefined' && process.platform === 'win32';

		// Case 1: Empty candidate -> Check for standard .venv in workspace, else fallback to python3
		if (!rawPath) {
			const venvPy = isWin
				? URI.joinPath(wsUri, '.venv', 'Scripts', 'python.exe')
				: URI.joinPath(wsUri, '.venv', 'bin', 'python');
			if (await this.fileService.exists(venvPy)) {
				return {
					isValid: true,
					isVenv: true,
					interpreterPath: venvPy.fsPath,
					venvRoot: URI.joinPath(wsUri, '.venv').fsPath
				};
			}
			return {
				isValid: true,
				isVenv: false,
				interpreterPath: 'python3'
			};
		}

		// Case 2: Named system command without slashes (e.g. 'python3', 'python')
		if (!rawPath.includes('/') && !rawPath.includes('\\')) {
			return {
				isValid: true,
				isVenv: false,
				interpreterPath: rawPath
			};
		}

		// Case 3: Path provided (relative or absolute)
		let targetUri: URI;
		if (rawPath.startsWith('.')) {
			targetUri = URI.joinPath(wsUri, rawPath);
		} else if (rawPath.startsWith('/') || /^[a-zA-Z]:[/\\]/.test(rawPath)) {
			targetUri = URI.file(rawPath);
		} else {
			targetUri = URI.joinPath(wsUri, rawPath);
		}

		const exists = await this.fileService.exists(targetUri);
		if (!exists) {
			return {
				isValid: false,
				isVenv: false,
				interpreterPath: '',
				error: `Path '${rawPath}' does not exist.`
			};
		}

		// Check if it is a directory containing a virtual environment
		const candidateVenvPy = isWin
			? URI.joinPath(targetUri, 'Scripts', 'python.exe')
			: URI.joinPath(targetUri, 'bin', 'python');
		const candidateVenvPyAlt = isWin
			? URI.joinPath(targetUri, 'Scripts', 'python')
			: URI.joinPath(targetUri, 'bin', 'python3');

		if (await this.fileService.exists(candidateVenvPy)) {
			return {
				isValid: true,
				isVenv: true,
				interpreterPath: candidateVenvPy.fsPath,
				venvRoot: targetUri.fsPath
			};
		}
		if (await this.fileService.exists(candidateVenvPyAlt)) {
			return {
				isValid: true,
				isVenv: true,
				interpreterPath: candidateVenvPyAlt.fsPath,
				venvRoot: targetUri.fsPath
			};
		}

		// Check if targetUri itself is the python executable file
		const baseName = targetUri.path.split('/').pop()?.toLowerCase() || '';
		if (baseName === 'python' || baseName === 'python.exe' || baseName.startsWith('python3')) {
			const parentDir = URI.joinPath(targetUri, '..');
			const parentName = parentDir.path.split('/').pop()?.toLowerCase() || '';
			if (parentName === 'bin' || parentName === 'scripts') {
				const venvRootDir = URI.joinPath(parentDir, '..');
				return {
					isValid: true,
					isVenv: true,
					interpreterPath: targetUri.fsPath,
					venvRoot: venvRootDir.fsPath
				};
			}
			return {
				isValid: true,
				isVenv: false,
				interpreterPath: targetUri.fsPath
			};
		}

		// Target exists, but has no python in bin/ or Scripts/
		return {
			isValid: false,
			isVenv: false,
			interpreterPath: '',
			venvRoot: targetUri.fsPath,
			error: `Folder '${rawPath}' is not a valid Python virtual environment (missing bin/python or Scripts/python.exe).`
		};
	}

	async executeSqliteTableOperation(options: ISqliteTableOperationOptions): Promise<ISqliteTableOperationResult> {
		let runOptions = options;
		let beforeColumns: readonly ISqlTableColumn[] | undefined = options.sqlLog?.beforeColumns;
		if (options.action === 'update_header' && !options.ddlStatements) {
			// CI-54: plan the exact DDL from the table as it is now
			const inspect = await this._runSqliteTableOperation({ ...options, action: 'inspect_schema', sqlLog: undefined });
			if (!inspect.success) {
				return { ...inspect, action: 'update_header' };
			}
			if (inspect.tableKind === 'view') {
				return { success: false, dbPath: inspect.dbPath, tableName: options.tableName, action: 'update_header', error: `'${inspect.tableName}' is a view, so its columns can not be changed here.` };
			}
			beforeColumns = inspect.tableExists && Array.isArray(inspect.columns) ? inspect.columns : [];
			let after: ITableColumnDefinition[] = Array.isArray(options.columns) ? options.columns : [];
			if (!effectiveTableColumns(after).length && !inspect.tableExists) {
				// as before CI-54: no columns -> from the first row, else id / name
				const firstRow = Array.isArray(options.rows) ? options.rows.find(r => r && typeof r === 'object') : undefined;
				after = firstRow && Object.keys(firstRow).length
					? Object.keys(firstRow).map((k, i) => ({ id: `col_${i + 1}`, name: k, label: k, dataType: 'TEXT' as TableColumnDataType, primaryKey: false, nullable: true }))
					: [{ id: 'col_1', name: 'id', label: 'id', dataType: 'INTEGER', primaryKey: true, nullable: false }, { id: 'col_2', name: 'name', label: 'name', dataType: 'TEXT', primaryKey: false, nullable: true }];
			}
			const plan = planTableHeaderUpdate(inspect.tableExists ? (inspect.tableName || options.tableName) : options.tableName, beforeColumns, after, options.columnRenames, serverKindOf(options.dbPath));
			if (plan.error) {
				return { success: false, dbPath: inspect.dbPath, tableName: options.tableName, action: 'update_header', error: plan.error };
			}
			runOptions = { ...options, ddlStatements: plan.statements };
		}
		if (options.action === 'edit_rows') {
			// CI-133: only row INSERT / UPDATE / DELETE statements of a hand edit
			const bad = (options.rowStatements ?? []).find(st => !isRowEditStatement(st.sql));
			if (!options.rowStatements?.length || bad) {
				return { success: false, dbPath: options.dbPath || '', tableName: options.tableName, action: 'edit_rows', error: bad ? `Not a row change: ${bad.sql}` : 'There are no row changes to save.' };
			}
		}
		const at = new Date();
		let result = await this._runSqliteTableOperation(runOptions);
		if (options.action === 'edit_rows' && !result.success && !result.statements?.length) {
			// CI-133: the change set failed before any statement ran: log it as a failed attempt all the same
			result = { ...result, statements: rowEditFailureRecords(options.rowStatements ?? [], result.error || 'The database could not be opened.') };
		}
		// CI-134: the one place every database change passes: a statement that changes the database is always logged,
		// whether or not the caller said where (read-only statements are not)
		const server = serverKindOf(options.dbPath);
		if (hasWritingSqlStatements(result.statements, server)) {
			const log: ISqliteSqlLogOptions = options.sqlLog ?? {
				ticketUri: options.ticketUri ?? options.workingDirUri,
				actor: 'User',
				action: `${server ? databaseLabel(server) : 'SQLite'} ${options.action}`
			};
			if (!options.sqlLog) {
				this.logService.warn(`[CI-134] SQLite '${options.action}' changed the database without log details from its caller; logged as "SQLite ${options.action}".`);
			}
			const loggedTo = await this._logTableSqlStatements(log, result, at, options.action === 'update_header' ? { before: beforeColumns ?? [], after: result.columns ?? [] } : undefined);
			if (loggedTo) {
				result = { ...result, sqlLoggedTo: loggedTo };
			}
		}
		return result;
	}

	getSqlChangeLogUri(): URI | undefined {
		try {
			return this.instantiationService.invokeFunction(accessor => {
				const storage = accessor.get(IStorageService);
				const home = accessor.get(IPathService).userHome({ preferLocal: true });
				return URI.joinPath(getAnyAgentGlobalFolders(storage, home).root, SQL_CHANGE_LOG_FOLDER, SQL_CHANGE_LOG_FILE);
			});
		} catch {
			return undefined;
		}
	}

	private _sqlChangeLogQueue: Promise<unknown> = Promise.resolve();

	/** CI-134: appends one entry to the SQL Change Log (entries are written one after the other). */
	private _appendSqlChangeLog(record: ITableSqlWorkLogRecord, reason: string | undefined): Promise<URI | undefined> {
		const run = async (): Promise<URI | undefined> => {
			const uri = this.getSqlChangeLogUri();
			if (!uri) {
				return undefined;
			}
			let text = SQL_CHANGE_LOG_HEADER;
			if (await this.fileService.exists(uri)) {
				text = (await this.fileService.readFile(uri)).value.toString();
			}
			await this.fileService.writeFile(uri, VSBuffer.fromString(text.replace(/\s*$/, '\n') + formatSqlChangeLogEntry(record, reason)));
			return uri;
		};
		const next = this._sqlChangeLogQueue.then(run, run);
		this._sqlChangeLogQueue = next.catch(() => undefined);
		return next;
	}

	/** CI-134: the ticket folder of a log target: a ticket folder, its `.agents` folder or a workflow file in it. */
	private async _resolveSqlLogTicket(target: string | URI | undefined): Promise<URI | undefined> {
		if (!target) {
			return undefined;
		}
		let uri = this._toUri(target);
		if (/\.(json|workflow)$/i.test(uri.path)) {
			uri = uri.with({ path: URI.parse(workflowTicketFolder(uri.toString())).path });
		} else if (/\/\.agents\/?$/.test(uri.path)) {
			uri = URI.joinPath(uri, '..');
		}
		return await this.fileService.exists(URI.joinPath(uri, '.agents', 'ticket.md')) ? uri : undefined;
	}

	/**
	 * CI-54: one work-log entry with the statements of one Data Table operation (nothing for read-only ones). CI-134:
	 * into the ticket's work log, else into the SQL Change Log; returns where.
	 */
	private async _logTableSqlStatements(log: ISqliteSqlLogOptions, result: ISqliteTableOperationResult, at: Date, columns?: { before: readonly ISqlTableColumn[]; after: readonly ISqlTableColumn[] }): Promise<ISqlLogDestination | undefined> {
		try {
			const record = buildTableSqlWorkLog(result.statements, {
				actor: log.actor,
				actorName: log.actorName,
				component: log.component,
				action: log.action,
				dbPath: result.dbPath,
				table: result.tableName,
				at,
				success: result.success,
				error: result.error,
				rolledBack: result.rolledBack,
				beforeColumns: columns?.before,
				afterColumns: columns ? (result.success ? columns.after : columns.before) : undefined,
				secrets: log.secrets,
				source: log.source
			});
			if (!record) {
				return undefined;
			}
			const ticket = await this._resolveSqlLogTicket(log.ticketUri);
			if (ticket) {
				await new TicketWorklogStorage(this.fileService).saveWorklog(ticket, record, { customDate: at });
				return { kind: 'ticket', uri: ticket };
			}
			const reason = log.ticketUri ? 'the change was not made for a ticket (its folder has no ticket)' : 'the change was not made for a ticket';
			const file = await this._appendSqlChangeLog(record, reason);
			return file ? { kind: 'sql_change_log', uri: file } : undefined;
		} catch (err) {
			console.error('[CI-54] Could not write the SQL statements into the work log:', err);
			return undefined;
		}
	}

	/** CI-316: one Data Table operation on a database server; Stop closes its connection. */
	private async _runServerTableOperation(options: ISqliteTableOperationOptions): Promise<ISqliteTableOperationResult> {
		const connections = this.instantiationService.invokeFunction(accessor => {
			try { return accessor.get(IDatabaseConnectionsService); } catch { return undefined; }
		});
		if (!connections) {
			return { success: false, dbPath: '', tableName: options.tableName, action: options.action, error: 'Database servers can not be reached from here.' };
		}
		const controller = new AbortController();
		const source = new CancellationTokenSource();
		controller.signal.addEventListener('abort', () => source.cancel());
		this._activeAbortControllers.add(controller);
		try {
			return await runServerTableOperation(options, tasks => connections.run(options.dbPath || '', tasks, source.token));
		} finally {
			this._activeAbortControllers.delete(controller);
			source.dispose();
		}
	}

	private async _runSqliteTableOperation(options: ISqliteTableOperationOptions): Promise<ISqliteTableOperationResult> {
		const rawDbPath = (options.dbPath || '').trim();
		const rawTableName = (options.tableName || 'ticket_table').trim() || 'ticket_table';
		const action = options.action || 'save';

		if (isServerDatabase(rawDbPath)) {
			return this._runServerTableOperation(options);
		}
		if (isNetworkAddress(rawDbPath)) {
			// CI-316: an address is never a file name: no file or folder is made for it
			return { success: false, dbPath: '', tableName: rawTableName, action, error: 'This is the address of a server AnyAgent can not connect to, not a SQLite file. Choose a database type in the connection settings of the card.' };
		}
		if (!rawDbPath && action !== 'query') {
			return {
				success: false,
				dbPath: '',
				tableName: rawTableName,
				action,
				error: 'SQLite database path is empty. Please specify or create a .sqlite / .db file first.'
			};
		}

		let baseUri: URI;
		if (options.ticketUri) {
			baseUri = this._toUri(options.ticketUri);
		} else if (options.workingDirUri) {
			baseUri = this._toUri(options.workingDirUri);
		} else if (options.workspaceUri) {
			baseUri = this._toUri(options.workspaceUri);
		} else {
			baseUri = tempFolderUri();
		}

		let resolvedDbPath = ':memory:';
		let workDirUri = baseUri;
		if (rawDbPath && rawDbPath !== ':memory:') {
			let resolvedDbUri: URI;
			if (rawDbPath.startsWith('file://')) {
				resolvedDbUri = URI.parse(rawDbPath);
			} else if (rawDbPath.startsWith('/') || /^[a-zA-Z]:[/\\]/.test(rawDbPath)) {
				resolvedDbUri = URI.file(rawDbPath);
			} else {
				resolvedDbUri = URI.joinPath(baseUri, rawDbPath);
			}
			resolvedDbPath = resolvedDbUri.fsPath;
			workDirUri = (await this.fileService.exists(baseUri)) ? baseUri : URI.joinPath(resolvedDbUri, '..');
		} else if (!(await this.fileService.exists(workDirUri))) {
			workDirUri = tempFolderUri();
		}
		if (!(await this.fileService.exists(workDirUri))) {
			try {
				await this.fileService.createFolder(workDirUri);
			} catch { }
		}

		const timestamp = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
		const tmpDirUri = tempFolderUri();
		const inJsonUri = URI.joinPath(tmpDirUri, `.anyagent_sqlite_op_in_${timestamp}.json`);
		const outJsonUri = URI.joinPath(tmpDirUri, `.anyagent_sqlite_op_out_${timestamp}.json`);
		const runnerPyUri = URI.joinPath(tmpDirUri, `.anyagent_sqlite_op_runner_${timestamp}.py`);
		const logUri = URI.joinPath(tmpDirUri, `.anyagent_sqlite_op_log_${timestamp}.log`);

		const payload = {
			dbPath: resolvedDbPath,
			tableName: rawTableName,
			action,
			columns: Array.isArray(options.columns) ? options.columns : [],
			rows: Array.isArray(options.rows) ? options.rows : [],
			whereClause: options.whereClause || '',
			sqlQuery: options.sqlQuery || '',
			ddlStatements: Array.isArray(options.ddlStatements) ? options.ddlStatements : [],
			rowStatements: Array.isArray(options.rowStatements) ? options.rowStatements : [],
			limit: typeof options.limit === 'number' && options.limit > 0 ? options.limit : 1000,
			offset: typeof options.offset === 'number' && options.offset >= 0 ? options.offset : 0
		};

		const pythonRunner = [
			'import sys, os, json, sqlite3, re',
			'',
			`IN_PATH = ${JSON.stringify(inJsonUri.fsPath)}`,
			`OUT_PATH = ${JSON.stringify(outJsonUri.fsPath)}`,
			'',
			'def quote_ident(name):',
			'    s = str(name or "").strip()',
			'    if not s:',
			'        s = "col"',
			'    return \'"\' + s.replace(\'"\', \'""\') + \'"\'',
			'',
			'def normalize_sql_type(dt):',
			'    u = str(dt or "TEXT").strip().upper()',
			'    valid = ["TEXT", "VARCHAR(255)", "INTEGER", "REAL", "NUMERIC", "BOOLEAN", "DATE", "DATETIME", "JSON", "BLOB"]',
			'    if u in valid:',
			'        return u',
			'    if "INT" in u:',
			'        return "INTEGER"',
			'    if "CHAR" in u or "CLOB" in u or "TEXT" in u:',
			'        return "TEXT"',
			'    if "BLOB" in u:',
			'        return "BLOB"',
			'    if "REAL" in u or "FLOA" in u or "DOUB" in u:',
			'        return "REAL"',
			'    if "BOOL" in u:',
			'        return "BOOLEAN"',
			'    if "DATE" in u or "TIME" in u:',
			'        return "DATETIME"',
			'    if "JSON" in u:',
			'        return "JSON"',
			'    return "NUMERIC"',
			'',
			'def coerce_cell_value(val, dt):',
			'    if val is None:',
			'        return None',
			'    u = normalize_sql_type(dt)',
			'    if isinstance(val, (dict, list)):',
			'        return json.dumps(val, ensure_ascii=False)',
			'    s = str(val)',
			'    if s == "" and u in ("INTEGER", "REAL", "NUMERIC", "BOOLEAN"):',
			'        return None',
			'    if u == "INTEGER":',
			'        try:',
			'            return int(float(s)) if "." in s else int(s)',
			'        except Exception:',
			'            return s',
			'    if u in ("REAL", "NUMERIC"):',
			'        try:',
			'            return float(s)',
			'        except Exception:',
			'            return s',
			'    if u == "BOOLEAN":',
			'        if isinstance(val, bool):',
			'            return 1 if val else 0',
			'        low = s.strip().lower()',
			'        if low in ("1", "true", "yes", "on"):',
			'            return 1',
			'        if low in ("0", "false", "no", "off"):',
			'            return 0',
			'        return s',
			'    return s',
			'',
			...SQLITE_SCRIPT_PYTHON,
			'def main():',
			'    with open(IN_PATH, "r", encoding="utf-8") as f:',
			'        req = json.load(f)',
			'    db_path = req.get("dbPath", "")',
			'    table_name = req.get("tableName", "ticket_table") or "ticket_table"',
			'    action = req.get("action", "save")',
			'    columns = req.get("columns") or []',
			'    rows = req.get("rows") or []',
			'    where_clause = req.get("whereClause") or ""',
			'    sql_query = req.get("sqlQuery") or ""',
			'    limit_val = int(req.get("limit") or 1000)',
			'    offset_val = int(req.get("offset") or 0)',
			'',
			'    res = {',
			'        "success": False,',
			'        "dbPath": db_path,',
			'        "tableName": table_name,',
			'        "action": action,',
			'        "columns": columns,',
			'        "rows": rows,',
			'        "rowCount": 0,',
			'        "affectedRows": 0,',
			'        "tables": [],',
			'        "statements": [],',
			'        "message": ""',
			'    }',
			'',
			'    # CI-54: every statement run against the database is reported back (for the ticket work log)',
			'    def run_sql(cur_, sql, params=None, many=False, param_names=None):',
			'        entry = {"sql": sql}',
			'        res["statements"].append(entry)',
			'        if param_names:',
			'            entry["paramNames"] = list(param_names)',
			'        try:',
			'            if many:',
			'                plist = list(params or [])',
			'                entry["paramRowCount"] = len(plist)',
			'                entry["paramRows"] = [list(p) for p in plist[:3]]',
			'                cur_.executemany(sql, plist)',
			'            elif params is not None:',
			'                entry["params"] = list(params)',
			'                cur_.execute(sql, params)',
			'            else:',
			'                cur_.execute(sql)',
			'            rc = cur_.rowcount',
			'            if rc is not None and rc >= 0:',
			'                entry["rowCount"] = rc',
			'        except Exception as ex:',
			'            entry["error"] = str(ex)',
			'            raise',
			'        return entry',
			'',
			'    try:',
			'        if db_path != ":memory:":',
			'            parent_dir = os.path.dirname(os.path.abspath(db_path))',
			'            if parent_dir and not os.path.exists(parent_dir):',
			'                os.makedirs(parent_dir, exist_ok=True)',
			'',
			'        if action in ("load", "load_schema", "list_tables", "inspect_schema") and (db_path == ":memory:" or not os.path.exists(db_path)):',
			'            res["error"] = f"SQLite file does not exist yet: {db_path}"',
			'            with open(OUT_PATH, "w", encoding="utf-8") as out_f:',
			'                json.dump(res, out_f, ensure_ascii=False)',
			'            return',
			'',
			'        conn = sqlite3.connect(db_path)',
			'        conn.row_factory = sqlite3.Row',
			'        cur = conn.cursor()',
			'',
			'        def list_user_tables():',
			'            cur.execute("SELECT name FROM sqlite_master WHERE type=\'table\' AND name NOT LIKE \'sqlite_%\' ORDER BY name")',
			'            return [r[0] for r in cur.fetchall()]',
			'',
			'        def inspect_table_columns(tbl):',
			'            cur.execute(f"PRAGMA table_info({quote_ident(tbl)})")',
			'            info = cur.fetchall()',
			'            out_cols = []',
			'            for idx, r in enumerate(info):',
			'                cname = r[1]',
			'                ctype = normalize_sql_type(r[2] or "TEXT")',
			'                notnull = bool(r[3])',
			'                dflt = r[4]',
			'                pk = bool(r[5])',
			'                out_cols.append({',
			'                    "id": f"col_{idx + 1}",',
			'                    "name": cname,',
			'                    "label": cname,',
			'                    "dataType": ctype,',
			'                    "primaryKey": pk,',
			'                    "nullable": not notnull,',
			'                    "defaultValue": str(dflt) if dflt is not None else ""',
			'                })',
			'            return out_cols',
			'',
			'        # CI-133: how a row is told apart: its primary key, else its row id; views and tables without either stay read-only',
			'        def row_key_info(tbl):',
			'            cur.execute("SELECT type, sql FROM sqlite_master WHERE name = ? COLLATE NOCASE AND type IN (\'table\', \'view\')", (tbl,))',
			'            m = cur.fetchone()',
			'            if m is None:',
			'                return {"kind": "none", "columns": [], "reason": f"The table \'{tbl}\' was not found in the database."}',
			'            if m[0] == "view":',
			'                return {"kind": "none", "columns": [], "reason": f"\'{tbl}\' is a view (a saved query), not a table, so its rows can not be changed here."}',
			'            cur.execute(f"PRAGMA table_info({quote_ident(tbl)})")',
			'            info = cur.fetchall()',
			'            pk = [r[1] for r in sorted([r for r in info if r[5]], key=lambda r: r[5])]',
			'            if pk:',
			'                return {"kind": "primary_key", "columns": pk}',
			'            if re.search(r"WITHOUT\\s+ROWID", m[1] or "", re.IGNORECASE):',
			'                return {"kind": "none", "columns": [], "reason": f"The table \'{tbl}\' has no primary key and no row id, so one row can not be told apart from another safely."}',
			'            used = {str(r[1]).lower() for r in info}',
			'            for alias in ("rowid", "_rowid_", "oid"):',
			'                if alias not in used:',
			'                    return {"kind": "rowid", "columns": [], "rowidName": alias}',
			'            return {"kind": "none", "columns": [], "reason": f"The table \'{tbl}\' has no primary key and its columns hide the row id (rowid, _rowid_ and oid are all column names), so rows can not be told apart safely."}',
			'',
			'        def fetch_rows_page(tbl, key):',
			'            if key.get("kind") == "rowid":',
			'                cur.execute(f"SELECT {key[\'rowidName\']}, * FROM {quote_ident(tbl)} LIMIT {max(1, limit_val)} OFFSET {max(0, offset_val)}")',
			'                names = [d[0] for d in cur.description][1:]',
			'                out_rows = []',
			'                out_ids = []',
			'                for r in cur.fetchall():',
			'                    out_ids.append(r[0])',
			'                    out_rows.append({names[i]: r[i + 1] for i in range(len(names))})',
			'                return out_rows, out_ids',
			'            cur.execute(f"SELECT * FROM {quote_ident(tbl)} LIMIT {max(1, limit_val)} OFFSET {max(0, offset_val)}")',
			'            return [dict(r) for r in cur.fetchall()], None',
			'',
			'        def normalize_col_defs(col_defs, sample_rows=None):',
			'            effective_cols = []',
			'            seen = set()',
			'            for idx, c in enumerate(col_defs or []):',
			'                cname = str(c.get("name") or c.get("label") or c.get("id") or f"col_{idx+1}").strip()',
			'                if not cname or cname.lower() in seen:',
			'                    continue',
			'                seen.add(cname.lower())',
			'                effective_cols.append({',
			'                    "id": c.get("id") or f"col_{idx+1}",',
			'                    "name": cname,',
			'                    "label": c.get("label") or cname,',
			'                    "dataType": normalize_sql_type(c.get("dataType") or "TEXT"),',
			'                    "primaryKey": bool(c.get("primaryKey")),',
			'                    "nullable": c.get("nullable", True) is not False,',
			'                    "defaultValue": c.get("defaultValue")',
			'                })',
			'            if not effective_cols and sample_rows and isinstance(sample_rows[0], dict):',
			'                for idx, k in enumerate(sample_rows[0].keys()):',
			'                    cname = str(k).strip()',
			'                    if not cname or cname.lower() in seen:',
			'                        continue',
			'                    seen.add(cname.lower())',
			'                    effective_cols.append({',
			'                        "id": f"col_{idx+1}",',
			'                        "name": cname,',
			'                        "label": cname,',
			'                        "dataType": "TEXT",',
			'                        "primaryKey": False,',
			'                        "nullable": True',
			'                    })',
			'            if not effective_cols:',
			'                effective_cols = [',
			'                    {"id": "col_1", "name": "id", "label": "id", "dataType": "INTEGER", "primaryKey": True, "nullable": False},',
			'                    {"id": "col_2", "name": "name", "label": "name", "dataType": "TEXT", "primaryKey": False, "nullable": True}',
			'                ]',
			'            return effective_cols',
			'',
			'        def build_create_table_sql(tbl, effective_cols, if_not_exists=True):',
			'            pk_cols = [c["name"] for c in effective_cols if c.get("primaryKey")]',
			'            col_sql_parts = []',
			'            for c in effective_cols:',
			'                part = f"{quote_ident(c[\'name\'])} {c[\'dataType\']}"',
			'                if len(pk_cols) == 1 and c.get("primaryKey"):',
			'                    part += " PRIMARY KEY"',
			'                col_sql_parts.append(part)',
			'            if len(pk_cols) > 1:',
			'                pk_expr = ", ".join(quote_ident(pk) for pk in pk_cols)',
			'                col_sql_parts.append(f"PRIMARY KEY ({pk_expr})")',
			'            ine = "IF NOT EXISTS " if if_not_exists else ""',
			'            return f"CREATE TABLE {ine}{quote_ident(tbl)} ({\', \'.join(col_sql_parts)})"',
			'',
			'        def ensure_table_and_columns(tbl, col_defs, sample_rows):',
			'            effective_cols = normalize_col_defs(col_defs, sample_rows)',
			'            pk_cols = [c["name"] for c in effective_cols if c.get("primaryKey")]',
			'            if tbl.lower() not in {t.lower() for t in list_user_tables()}:',
			'                run_sql(cur, build_create_table_sql(tbl, effective_cols, True))',
			'            existing_cols = inspect_table_columns(tbl)',
			'            existing_names_lower = {ec["name"].lower(): ec for ec in existing_cols}',
			'            for c in effective_cols:',
			'                if c["name"].lower() not in existing_names_lower:',
			'                    alter_sql = f"ALTER TABLE {quote_ident(tbl)} ADD COLUMN {quote_ident(c[\'name\'])} {c[\'dataType\']}"',
			'                    run_sql(cur, alter_sql)',
			'            existing_cols = inspect_table_columns(tbl)',
			'            existing_pks = [ec["name"].lower() for ec in existing_cols if ec.get("primaryKey")]',
			'            if existing_pks:',
			'                existing_pk_set = set(existing_pks)',
			'                for c in effective_cols:',
			'                    if c["name"].lower() in existing_pk_set:',
			'                        c["primaryKey"] = True',
			'            return effective_cols',
			'',
			'        if action == "init_db":',
			'            conn.commit()',
			'            tbls = list_user_tables()',
			'            res["success"] = True',
			'            res["tables"] = tbls',
			'            res["message"] = f"Initialized SQLite database file \'{os.path.basename(db_path)}\' ({len(tbls)} existing table(s))."',
			'        elif action == "list_tables":',
			'            tbls = list_user_tables()',
			'            cur.execute("SELECT name, type FROM sqlite_master WHERE type IN (\'table\', \'view\') AND name NOT LIKE \'sqlite_%\' ORDER BY name")',
			'            res["tableList"] = [{"name": r[0], "kind": r[1]} for r in cur.fetchall()]',
			'            res["success"] = True',
			'            res["tables"] = tbls',
			'            res["message"] = f"Found {len(tbls)} table(s) in {os.path.basename(db_path)}."',
			'        elif action == "inspect_schema":',
			'            tbls = list_user_tables()',
			'            res["tables"] = tbls',
			'            lower_map = {t.lower(): t for t in tbls}',
			'            if table_name in tbls or table_name.lower() in lower_map:',
			'                actual_tbl = table_name if table_name in tbls else lower_map[table_name.lower()]',
			'                res["tableName"] = actual_tbl',
			'                res["tableExists"] = True',
			'                db_cols = inspect_table_columns(actual_tbl)',
			'                cur.execute(f"SELECT COUNT(*) FROM {quote_ident(actual_tbl)}")',
			'                total_cnt = cur.fetchone()[0]',
			'                res["columns"] = db_cols',
			'                res["rowCount"] = total_cnt',
			'                res["success"] = True',
			'                res["message"] = f"Table \'{actual_tbl}\' exists with {len(db_cols)} column(s) and {total_cnt} row(s)."',
			'            else:',
			'                res["tableExists"] = False',
			'                res["columns"] = []',
			'                res["rowCount"] = 0',
			'                res["success"] = True',
			'                res["message"] = f"Table \'{table_name}\' does not exist yet in {os.path.basename(db_path)}."',
			'        elif action == "update_header":',
			'            # CI-54: the exact DDL statements are planned by the caller (planTableHeaderUpdate) and run in one transaction',
			'            ddl = [str(x) for x in (req.get("ddlStatements") or []) if str(x).strip()]',
			'            before_tbls = list_user_tables()',
			'            before_lower = {t.lower(): t for t in before_tbls}',
			'            existed = table_name.lower() in before_lower',
			'            old_names = [c["name"] for c in inspect_table_columns(before_lower[table_name.lower()])] if existed else []',
			'            if ddl:',
			'                conn.isolation_level = None',
			'                cur.execute("BEGIN")',
			'                try:',
			'                    for st in ddl:',
			'                        run_sql(cur, st)',
			'                    cur.execute("COMMIT")',
			'                except Exception:',
			'                    try:',
			'                        cur.execute("ROLLBACK")',
			'                        res["rolledBack"] = True',
			'                    except Exception:',
			'                        pass',
			'                    raise',
			'            tbls = list_user_tables()',
			'            lower_map = {t.lower(): t for t in tbls}',
			'            res["tables"] = tbls',
			'            if table_name.lower() in lower_map:',
			'                actual_tbl = lower_map[table_name.lower()]',
			'                res["tableName"] = actual_tbl',
			'                updated_cols = inspect_table_columns(actual_tbl)',
			'                new_lower = {c["name"].lower() for c in updated_cols}',
			'                old_lower = {n.lower() for n in old_names}',
			'                cur.execute(f"SELECT COUNT(*) FROM {quote_ident(actual_tbl)}")',
			'                total_cnt = cur.fetchone()[0]',
			'                cur.execute(f"SELECT * FROM {quote_ident(actual_tbl)} LIMIT {max(1, limit_val)} OFFSET {max(0, offset_val)}")',
			'                res["rows"] = [dict(r) for r in cur.fetchall()]',
			'                res["columns"] = updated_cols',
			'                res["rowCount"] = total_cnt',
			'                res["addedColumns"] = [c["name"] for c in updated_cols if c["name"].lower() not in old_lower]',
			'                res["removedColumns"] = [n for n in old_names if n.lower() not in new_lower]',
			'                res["tableExists"] = existed',
			'                res["success"] = True',
			'                if not ddl:',
			'                    res["message"] = f"Table \'{actual_tbl}\' already has these columns; nothing to change."',
			'                elif not existed:',
			'                    res["message"] = f"Created table \'{actual_tbl}\' in {os.path.basename(db_path)} with {len(updated_cols)} column(s): {\', \'.join(c[\'name\'] for c in updated_cols)}."',
			'                else:',
			'                    res["message"] = f"Applied {len(ddl)} statement(s) to table \'{actual_tbl}\' in {os.path.basename(db_path)} ({len(updated_cols)} column(s), {total_cnt} row(s))."',
			'            else:',
			'                res["tableExists"] = False',
			'                res["columns"] = []',
			'                res["rows"] = []',
			'                if ddl:',
			'                    res["error"] = f"Table \'{table_name}\' does not exist after applying the statements."',
			'                else:',
			'                    res["error"] = f"Table \'{table_name}\' does not exist and there are no columns to create it with."',
			'        elif action in ("load", "load_schema"):',
			'            tbls = list_user_tables()',
			'            res["tables"] = tbls',
			'            # CI-133: a view is shown too (read-only)',
			'            cur.execute("SELECT name FROM sqlite_master WHERE type = \'view\' AND name = ? COLLATE NOCASE", (table_name,))',
			'            view_row = cur.fetchone()',
			'            if table_name not in tbls and table_name.lower() not in {t.lower() for t in tbls} and view_row is not None:',
			'                table_name = view_row[0]',
			'                res["tableName"] = table_name',
			'            elif table_name not in tbls:',
			'                lower_map = {t.lower(): t for t in tbls}',
			'                if table_name.lower() in lower_map:',
			'                    table_name = lower_map[table_name.lower()]',
			'                    res["tableName"] = table_name',
			'                elif tbls:',
			'                    res["tableExists"] = False',
			'                    res["columns"] = []',
			'                    res["error"] = f"Table \'{table_name}\' not found in database. Available tables: {\', \'.join(tbls)}"',
			'                    conn.close()',
			'                    with open(OUT_PATH, "w", encoding="utf-8") as out_f:',
			'                        json.dump(res, out_f, ensure_ascii=False)',
			'                    return',
			'                else:',
			'                    res["tableExists"] = False',
			'                    res["columns"] = []',
			'                    res["error"] = f"No tables found in database {os.path.basename(db_path)}."',
			'                    conn.close()',
			'                    with open(OUT_PATH, "w", encoding="utf-8") as out_f:',
			'                        json.dump(res, out_f, ensure_ascii=False)',
			'                    return',
			'            loaded_cols = inspect_table_columns(table_name)',
			'            cur.execute(f"SELECT COUNT(*) FROM {quote_ident(table_name)}")',
			'            total_cnt = cur.fetchone()[0]',
			'            res["success"] = True',
			'            res["tableExists"] = True',
			'            res["columns"] = loaded_cols',
			'            res["rowCount"] = total_cnt',
			'            if action == "load_schema":',
			'                res["message"] = f"Queried {len(loaded_cols)} column header(s) from table \'{table_name}\' ({total_cnt} total row(s) in DB)."',
			'            else:',
			'                row_key = row_key_info(table_name)',
			'                res["rowKey"] = row_key',
			'                fetched, fetched_ids = fetch_rows_page(table_name, row_key)',
			'                res["rows"] = fetched',
			'                if fetched_ids is not None:',
			'                    res["rowIds"] = fetched_ids',
			'                res["message"] = f"Loaded {len(fetched)} row(s) (offset {offset_val}, total {total_cnt}) and {len(loaded_cols)} column(s) from table \'{table_name}\'."',
			'        elif action in ("save", "update", "insert"):',
			'            effective_cols = ensure_table_and_columns(table_name, columns, rows)',
			'            col_names = [c["name"] for c in effective_cols]',
			'            col_types = {c["name"]: c["dataType"] for c in effective_cols}',
			'            db_cols_now = inspect_table_columns(table_name)',
			'            has_pk = any(c.get("primaryKey") for c in effective_cols) or any(ec.get("primaryKey") for ec in db_cols_now)',
			'            if action == "update" and not has_pk:',
			'                res["success"] = False',
			'                res["tableExists"] = True',
			'                res["columns"] = db_cols_now or effective_cols',
			'                res["error"] = f"Cannot perform \'update\' on table \'{table_name}\' because no primary key column is defined to identify target rows. Please define a primary key column or execute an explicit INSERT / UPDATE ... WHERE SQL statement."',
			'                conn.close()',
			'                with open(OUT_PATH, "w", encoding="utf-8") as out_f:',
			'                    json.dump(res, out_f, ensure_ascii=False)',
			'                return',
			'            replace_all = bool(req.get("replaceAll", False))',
			'            if action == "save" and replace_all:',
			'                run_sql(cur, f"DELETE FROM {quote_ident(table_name)}")',
			'            affected = 0',
			'            if rows and col_names:',
			'                quoted_cols = ", ".join(quote_ident(cn) for cn in col_names)',
			'                placeholders = ", ".join("?" for _ in col_names)',
			'                verb = "INSERT OR REPLACE" if (action in ("save", "update") and has_pk) else "INSERT"',
			'                insert_sql = f"{verb} INTO {quote_ident(table_name)} ({quoted_cols}) VALUES ({placeholders})"',
			'                existing_row_tuples = set()',
			'                if action == "save" and not has_pk and not replace_all:',
			'                    cur.execute(f"SELECT {quoted_cols} FROM {quote_ident(table_name)}")',
			'                    for erow in cur.fetchall():',
			'                        existing_row_tuples.add(tuple(erow[cn] for cn in col_names))',
			'                batch_vals = []',
			'                for r in rows:',
			'                    if not isinstance(r, dict):',
			'                        continue',
			'                    row_tuple = tuple(coerce_cell_value(r.get(cn), col_types.get(cn, "TEXT")) for cn in col_names)',
			'                    if existing_row_tuples and row_tuple in existing_row_tuples:',
			'                        continue',
			'                    batch_vals.append(row_tuple)',
			'                if batch_vals:',
			'                    run_sql(cur, insert_sql, batch_vals, many=True, param_names=col_names)',
			'                    affected = len(batch_vals)',
			'            conn.commit()',
			'            cur.execute(f"SELECT * FROM {quote_ident(table_name)} LIMIT 1000")',
			'            stored_rows = [dict(r) for r in cur.fetchall()]',
			'            cur.execute(f"SELECT COUNT(*) FROM {quote_ident(table_name)}")',
			'            total_cnt = cur.fetchone()[0]',
			'            res["success"] = True',
			'            res["columns"] = effective_cols',
			'            res["rows"] = stored_rows',
			'            res["rowCount"] = total_cnt',
			'            res["affectedRows"] = affected',
			'            res["tables"] = list_user_tables()',
			'            verb_label = "Saved" if action == "save" else ("Inserted into" if action == "insert" else "Updated")',
			'            res["message"] = f"{verb_label} table \'{table_name}\' in {os.path.basename(db_path)} ({total_cnt} row(s), {len(effective_cols)} column(s))."',
			'        elif action == "edit_rows":',
			'            # CI-133: the row changes made by hand on the card, in one transaction; each must change exactly the rows it expects',
			'            row_stmts = [x for x in (req.get("rowStatements") or []) if isinstance(x, dict) and str(x.get("sql") or "").strip()]',
			'            tbls = list_user_tables()',
			'            lower_map = {t.lower(): t for t in tbls}',
			'            if table_name.lower() not in lower_map:',
			'                raise Exception(f"Table \'{table_name}\' was not found in the database.")',
			'            actual_tbl = lower_map[table_name.lower()]',
			'            res["tableName"] = actual_tbl',
			'            conn.isolation_level = None',
			'            cur.execute("BEGIN")',
			'            try:',
			'                for st in row_stmts:',
			'                    entry = run_sql(cur, str(st["sql"]), list(st.get("params") or []), param_names=st.get("paramNames") or None)',
			'                    expect = st.get("expectRows")',
			'                    changed = cur.rowcount',
			'                    if isinstance(expect, int) and changed != expect:',
			'                        msg = f"{st.get(\'label\') or \'A row\'}: the statement changed {changed} row(s) instead of {expect} (the row may have been changed or removed since it was loaded)."',
			'                        entry["error"] = msg',
			'                        raise Exception(msg)',
			'                cur.execute("COMMIT")',
			'            except Exception:',
			'                try:',
			'                    cur.execute("ROLLBACK")',
			'                    res["rolledBack"] = True',
			'                except Exception:',
			'                    pass',
			'                raise',
			'            row_key = row_key_info(actual_tbl)',
			'            res["rowKey"] = row_key',
			'            fetched, fetched_ids = fetch_rows_page(actual_tbl, row_key)',
			'            if fetched_ids is not None:',
			'                res["rowIds"] = fetched_ids',
			'            cur.execute(f"SELECT COUNT(*) FROM {quote_ident(actual_tbl)}")',
			'            res["rowCount"] = cur.fetchone()[0]',
			'            res["rows"] = fetched',
			'            res["columns"] = inspect_table_columns(actual_tbl)',
			'            res["tableExists"] = True',
			'            res["tables"] = tbls',
			'            res["affectedRows"] = sum(int(e.get("rowCount") or 0) for e in res["statements"])',
			'            res["success"] = True',
			'            res["message"] = f"Saved {len(row_stmts)} change(s) to table \'{actual_tbl}\' in {os.path.basename(db_path)} ({res[\'rowCount\']} row(s) now)."',
			'        elif action == "delete_data":',
			'            tbls = list_user_tables()',
			'            if table_name in tbls:',
			'                if where_clause.strip():',
			'                    run_sql(cur, f"DELETE FROM {quote_ident(table_name)} WHERE {where_clause}")',
			'                else:',
			'                    run_sql(cur, f"DELETE FROM {quote_ident(table_name)}")',
			'                deleted_cnt = cur.rowcount if cur.rowcount is not None and cur.rowcount >= 0 else 0',
			'                conn.commit()',
			'                cur.execute(f"SELECT COUNT(*) FROM {quote_ident(table_name)}")',
			'                rem_cnt = cur.fetchone()[0]',
			'                cur.execute(f"SELECT * FROM {quote_ident(table_name)} LIMIT 1000")',
			'                rem_rows = [dict(r) for r in cur.fetchall()]',
			'                res["success"] = True',
			'                res["rows"] = rem_rows',
			'                res["rowCount"] = rem_cnt',
			'                res["affectedRows"] = deleted_cnt',
			'                res["tables"] = tbls',
			'                res["message"] = f"Deleted {deleted_cnt} row(s) from table \'{table_name}\' in {os.path.basename(db_path)}."',
			'            else:',
			'                res["success"] = True',
			'                res["rows"] = []',
			'                res["rowCount"] = 0',
			'                res["affectedRows"] = 0',
			'                res["tables"] = tbls',
			'                res["message"] = f"Table \'{table_name}\' did not exist in {os.path.basename(db_path)}; nothing to delete."',
			'        elif action == "drop_table":',
			'            run_sql(cur, f"DROP TABLE IF EXISTS {quote_ident(table_name)}")',
			'            conn.commit()',
			'            res["success"] = True',
			'            res["rows"] = []',
			'            res["rowCount"] = 0',
			'            res["tables"] = list_user_tables()',
			'            res["message"] = f"Dropped table \'{table_name}\' from {os.path.basename(db_path)}."',
			'        elif action == "query":',
			'            cleaned_sql = sql_query.strip()',
			'            fence_match = re.match(r"^```(?:sql|sqlite|sqlite3)?\\s*\\n([\\s\\S]*?)\\n```\\s*$", cleaned_sql, re.IGNORECASE)',
			'            if fence_match:',
			'                cleaned_sql = fence_match.group(1).strip()',
			'            else:',
			'                cleaned_sql = re.sub(r"^```(?:sql|sqlite|sqlite3)?\\s*", "", cleaned_sql, flags=re.IGNORECASE)',
			'                cleaned_sql = re.sub(r"\\s*```\\s*$", "", cleaned_sql).strip()',
			'            if not cleaned_sql:',
			'                res["error"] = "sqlQuery is required when action is \'query\'."',
			'            else:',
			'                # Only seed in-memory database when no external SQLite file is bound',
			'                if db_path == ":memory:":',
			'                    effective_cols = ensure_table_and_columns(table_name, columns, rows)',
			'                    if rows and effective_cols:',
			'                        cur.execute(f"DELETE FROM {quote_ident(table_name)}")',
			'                        col_names_seed = [c["name"] for c in effective_cols]',
			'                        col_types_seed = {c["name"]: c["dataType"] for c in effective_cols}',
			'                        q_cols_seed = ", ".join(quote_ident(cn) for cn in col_names_seed)',
			'                        ph_seed = ", ".join("?" for _ in col_names_seed)',
			'                        has_pk_seed = any(c.get("primaryKey") for c in effective_cols)',
			'                        verb_seed = "INSERT OR REPLACE" if has_pk_seed else "INSERT"',
			'                        seed_sql = f"{verb_seed} INTO {quote_ident(table_name)} ({q_cols_seed}) VALUES ({ph_seed})"',
			'                        seed_vals = [tuple(coerce_cell_value(r.get(cn), col_types_seed.get(cn, "TEXT")) for cn in col_names_seed) for r in rows if isinstance(r, dict)]',
			'                        if seed_vals:',
			'                            cur.executemany(seed_sql, seed_vals)',
			'                            conn.commit()',
			'',
			'                # Split into complete SQL statements so multi-statement scripts and single statements both work',
			'                stmts = []',
			'                buf = ""',
			'                for line in cleaned_sql.splitlines(True):',
			'                    buf += line',
			'                    if sqlite3.complete_statement(buf):',
			'                        if buf.strip():',
			'                            stmts.append(buf.strip())',
			'                        buf = ""',
			'                if buf.strip():',
			'                    stmts.append(buf.strip())',
			'                if not stmts:',
			'                    stmts = [cleaned_sql]',
			'                # CI-319: several statements run in order and are saved together or not at all',
			'                script = SqliteScript(conn, cleaned_sql, res)',
			'                if script.several:',
			'                    stmts = script.statements',
			'',
			'                def run_and_fetch(st):',
			'                    entry = run_sql(cur, st)',
			'                    return entry, ([dict(r) for r in cur.fetchall()] if cur.description else None)',
			'',
			'                last_desc = None',
			'                last_fetched = []',
			'                last_stmt_was_pragma = False',
			'                total_affected = 0',
			'                for i, st in enumerate(stmts):',
			'                    st_entry, fetched = script.run(i, lambda: run_and_fetch(st))',
			'                    if fetched is not None:',
			'                        last_desc = cur.description',
			'                        last_fetched = fetched',
			'                        st_entry["resultRows"] = len(last_fetched)',
			'                        st_entry.pop("rowCount", None)',
			'                        st_clean = re.sub(r"^(?:--[^\\n]*\\n|/\\*[\\s\\S]*?\\*/|\\s)+", "", st, flags=re.MULTILINE).strip()',
			'                        last_stmt_was_pragma = bool(re.match(r"^PRAGMA\\b", st_clean, re.IGNORECASE))',
			'                    else:',
			'                        last_desc = None',
			'                        last_stmt_was_pragma = False',
			'                        if cur.rowcount is not None and cur.rowcount > 0:',
			'                            total_affected += cur.rowcount',
			'                conn.commit()',
			'',
			'                updated_tbls = list_user_tables()',
			'                res["tables"] = updated_tbls',
			'                lower_updated = {t.lower(): t for t in updated_tbls}',
			'                if table_name in updated_tbls or table_name.lower() in lower_updated:',
			'                    actual_tbl = table_name if table_name in updated_tbls else lower_updated[table_name.lower()]',
			'                    tbl_cols = inspect_table_columns(actual_tbl)',
			'                    cur.execute(f"SELECT * FROM {quote_ident(actual_tbl)} LIMIT 1000")',
			'                    tbl_rows = [dict(r) for r in cur.fetchall()]',
			'                    cur.execute(f"SELECT COUNT(*) FROM {quote_ident(actual_tbl)}")',
			'                    tbl_cnt = cur.fetchone()[0]',
			'                    res["tableExists"] = True',
			'                    res["tableName"] = actual_tbl',
			'                    res["columns"] = tbl_cols',
			'                    res["rows"] = tbl_rows',
			'                    res["rowCount"] = tbl_cnt',
			'                else:',
			'                    res["tableExists"] = False',
			'                    res["columns"] = []',
			'                    res["rows"] = []',
			'                    res["rowCount"] = 0',
			'',
			'                if last_desc is not None:',
			'                    q_cols = [{"id": f"col_{i+1}", "name": d[0], "label": d[0], "dataType": "TEXT"} for i, d in enumerate(last_desc)]',
			'                    res["isSelectQuery"] = True',
			'                    res["isPragmaQuery"] = last_stmt_was_pragma',
			'                    res["queryColumns"] = q_cols',
			'                    res["queryRows"] = last_fetched',
			'                    res["affectedRows"] = total_affected',
			'                    res["message"] = f"Query returned {len(last_fetched)} row(s)."',
			'                else:',
			'                    res["isSelectQuery"] = False',
			'                    res["isPragmaQuery"] = False',
			'                    res["affectedRows"] = total_affected',
			'                    if res.get("tableExists"):',
			'                        res["message"] = f"SQL statement executed ({total_affected} row(s) affected, table \'{res.get(\'tableName\', table_name)}\' now has {res.get(\'rowCount\', len(res.get(\'rows\', [])))} row(s))."',
			'                    else:',
			'                        res["message"] = f"SQL statement executed ({total_affected} row(s) affected; table \'{table_name}\' does not exist in DB)."',
			'                res["success"] = True',
			'        else:',
			'            res["error"] = f"Unsupported SQLite table action: {action}"',
			'',
			'        conn.close()',
			'    except Exception as e:',
			'        res["success"] = False',
			'        res["error"] = str(e)',
			'',
			'    with open(OUT_PATH, "w", encoding="utf-8") as out_f:',
			'        json.dump(res, out_f, ensure_ascii=False)',
			'',
			'if __name__ == "__main__":',
			'    main()',
			''
		].join('\n');

		try {
			await this.fileService.writeFile(inJsonUri, VSBuffer.fromString(JSON.stringify(payload, null, 2)));
			await this.fileService.writeFile(runnerPyUri, VSBuffer.fromString(pythonRunner));

			const envDetection = await this.detectPythonEnvironment(workDirUri);
			const pythonCmd = envDetection.interpreterPath || 'python3';
			const escapedPython = pythonCmd.includes(' ') ? `"${pythonCmd}"` : pythonCmd;

			const sentinel = `___SQLITE_OP_${timestamp}___`;
			const dbFiles = resolvedDbPath === ':memory:' ? [] : ['', '-journal', '-wal', '-shm'].map(x => `${resolvedDbPath}${x}`);
			// CI-276: the rows of a table in the workspace are data of its ticket, like its other values: not a file the AI may only read
			const wsFolder = options.workspaceUri ? this._toUri(options.workspaceUri).fsPath : undefined;
			const terminal = await this._createRunTerminal({ name: 'AnyAgent SQLite Engine', cwd: workDirUri }, options.ai && {
				...options.ai, sentinel, text: options.sqlQuery || `${action} ${rawTableName} in ${resolvedDbPath}`, log: logUri, own: [outJsonUri, logUri],
				approved: [...options.ai.approved ?? [], ...(wsFolder && isInOrAt(resolvedDbPath, wsFolder) ? dbFiles : [])],
				again: () => this._deleteFiles([outJsonUri])
			});

			const cmd = `${escapedPython} "${runnerPyUri.fsPath}" > "${logUri.fsPath}" 2>&1; echo "${sentinel}:$?"`;

			let finished = false;
			let activeEntry: { terminal: IRunTerminal; abort: () => void; label: string } | undefined;
			const waitPromise = new Promise<void>((resolve) => {
				// Assigned below, once the listeners are registered (finishOnce may run before that)
				const terminalListeners: { data?: { dispose(): void }; exit?: { dispose(): void } } = {};
				const finishOnce = () => {
					if (!finished) {
						finished = true;
						terminalListeners.data?.dispose();
						terminalListeners.exit?.dispose();
						resolve();
					}
				};
				activeEntry = {
					terminal,
					abort: finishOnce,
					label: 'AnyAgent SQLite Engine'
				};
				this._activeTerminals.add(activeEntry);
				const regex = new RegExp(`${sentinel}:(\\d+)`);
				terminalListeners.data = terminal.onData(data => {
					const match = regex.exec(data);
					if (match) {
						finishOnce();
					}
				});
				terminalListeners.exit = terminal.onExit(() => {
					finishOnce();
				});
				this._finishAfter(terminal, 25000, () => finished, finishOnce);
			});

			try {
				await terminal.sendText(cmd, true);
				await waitPromise;
			} finally {
				if (activeEntry) {
					this._activeTerminals.delete(activeEntry);
				}
			}

			let resultObj: ISqliteTableOperationResult | undefined;
			if (await this.fileService.exists(outJsonUri)) {
				try {
					const rawOut = (await this.fileService.readFile(outJsonUri)).value.toString();
					resultObj = JSON.parse(rawOut);
				} catch { }
			}
			if (resultObj && !resultObj.success && terminal.limitNote) {
				resultObj.error = withLimitNote(resultObj.error, terminal.limitNote);
			}

			let logText = '';
			if (await this.fileService.exists(logUri)) {
				try {
					logText = (await this.fileService.readFile(logUri)).value.toString().trim();
				} catch { }
			}

			// Cleanup temp files
			for (const tmpUri of [inJsonUri, outJsonUri, runnerPyUri, logUri]) {
				try {
					if (await this.fileService.exists(tmpUri)) {
						await this.fileService.del(tmpUri);
					}
				} catch { }
			}
			terminal.dispose();

			if (resultObj) {
				return resultObj;
			}
			return {
				success: false,
				dbPath: resolvedDbPath,
				tableName: rawTableName,
				action,
				error: withLimitNote(logText || 'SQLite operation failed to produce an output payload.', terminal.limitNote)
			};
		} catch (err) {
			for (const tmpUri of [inJsonUri, outJsonUri, runnerPyUri, logUri]) {
				try {
					if (await this.fileService.exists(tmpUri)) {
						await this.fileService.del(tmpUri);
					}
				} catch { }
			}
			return {
				success: false,
				dbPath: resolvedDbPath,
				tableName: rawTableName,
				action,
				error: err.message || String(err)
			};
		}
	}

	/**
	 * CI-34: a resolver of `{{credential:Title/item}}` references for one component run (Settings → Credentials, read
	 * through secret storage only here, at execution time). It remembers the secret values it handed out for masking.
	 */
	private _createCredentialResolver(): CredentialRunResolver {
		let vault: ICredentialVaultService | undefined;
		try {
			vault = this.instantiationService.invokeFunction(accessor => accessor.get(ICredentialVaultService));
		} catch {
			vault = undefined;
		}
		return new CredentialRunResolver(vault ? (title, item) => vault.resolveValue(title, item) : undefined);
	}

	async executeHttpRequest(
		field: IRuntimeCustomField,
		contextVariables: Record<string, unknown>,
		token?: CancellationToken
	): Promise<IHttpRequestExecutionResult> {
		// CI-34: credential references are resolved here only; every resolved secret is masked in the result
		const credentials = this._createCredentialResolver();
		const result = await this._executeHttpRequestWithCredentials(field, contextVariables, credentials, token);
		return credentials.secrets.length ? credentials.maskDeep(result) : result;
	}

	private async _executeHttpRequestWithCredentials(
		field: IRuntimeCustomField,
		contextVariables: Record<string, unknown>,
		credentials: CredentialRunResolver,
		token?: CancellationToken
	): Promise<IHttpRequestExecutionResult> {
		const start = Date.now();
		const startEpoch = this._cancelEpoch;

		// 1. Method
		const rawMethod = (field.httpMethod || 'GET').trim().toUpperCase();
		const method = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'].includes(rawMethod) ? rawMethod : 'GET';

		// 2. URL and Variable Interpolation
		let rawUrl = (field.httpUrl || '').trim();
		if (!rawUrl && field.defaultUrl) {
			rawUrl = field.defaultUrl.trim();
		}
		const interp = (text: string) => credentials.resolveText(text, t => this._interpolateVariables(t, contextVariables));
		let interpolatedUrl = rawUrl;
		const activeParams: Array<{ key: string; value: string }> = [];
		const reqHeaders: Record<string, string> = {};
		const authType = (field.httpAuthType || 'none').toLowerCase();
		try {
			interpolatedUrl = (await interp(rawUrl)).trim();

			// 3. Query Parameters
			const paramsList = Array.isArray(field.httpParams) ? field.httpParams : [];
			for (const p of paramsList) {
				if (p && p.enabled !== false && p.key) {
					const interKey = (await interp(p.key)).trim();
					const interVal = await interp(p.value ?? '');
					if (interKey) {
						activeParams.push({ key: interKey, value: interVal });
					}
				}
			}

			// 4. Authentication & Headers
			if (authType === 'bearer') {
				const token = (await interp(field.httpAuthToken || '')).trim();
				if (token) {
					reqHeaders['Authorization'] = `Bearer ${token}`;
				}
			} else if (authType === 'api_key') {
				const keyName = (await interp(field.httpApiKeyName || 'X-API-Key')).trim() || 'X-API-Key';
				const keyVal = (await interp(field.httpApiKeyValue || '')).trim();
				const keyLoc = (field.httpApiKeyLocation || 'header').toLowerCase();
				if (keyVal) {
					if (keyLoc === 'query') {
						activeParams.push({ key: keyName, value: keyVal });
					} else {
						reqHeaders[keyName] = keyVal;
					}
				}
			} else if (authType === 'basic') {
				const u = await interp(field.httpAuthUsername || '');
				const p = await interp(field.httpAuthPassword || '');
				const b64 = typeof btoa === 'function' ? btoa(`${u}:${p}`) : Buffer.from(`${u}:${p}`).toString('base64');
				if (credentials.secrets.length) {
					credentials.addSecret(b64);
				}
				reqHeaders['Authorization'] = `Basic ${b64}`;
			}

			// 5. Custom Headers
			const headersList = Array.isArray(field.httpHeaders) ? field.httpHeaders : [];
			for (const h of headersList) {
				if (h && h.enabled !== false && h.key) {
					const hk = (await interp(h.key)).trim();
					const hv = await interp(h.value ?? '');
					if (hk) {
						reqHeaders[hk] = hv;
					}
				}
			}
		} catch (err) {
			// a missing credential (or any resolution failure) fails the request before anything is sent
			return {
				status: 0,
				statusText: 'Credential Error',
				ok: false,
				headers: {},
				body: null,
				data: null,
				rawText: '',
				url: rawUrl,
				method,
				durationMs: Date.now() - start,
				error: err instanceof Error ? err.message : String(err)
			};
		}

		// Append activeParams to URL query string
		if (activeParams.length > 0 && interpolatedUrl) {
			const urlHasQuery = interpolatedUrl.includes('?');
			const qs = activeParams.map(ap => `${encodeURIComponent(ap.key)}=${encodeURIComponent(ap.value)}`).join('&');
			interpolatedUrl = urlHasQuery ? `${interpolatedUrl}&${qs}` : `${interpolatedUrl}?${qs}`;
		}

		// 6. Request Body
		let bodyData: string | undefined = undefined;
		const bodyType = (field.httpBodyType || 'none').toLowerCase();
		if (method !== 'GET' && method !== 'HEAD' && bodyType !== 'none') {
			const rawBodyContent = field.httpBodyContent || '';
			let interpolatedBody: string;
			try {
				interpolatedBody = await interp(rawBodyContent);
			} catch (err) {
				return { status: 0, statusText: 'Credential Error', ok: false, headers: {}, body: null, data: null, rawText: '', url: credentials.mask(interpolatedUrl), method, durationMs: Date.now() - start, error: err instanceof Error ? err.message : String(err) };
			}

			if (bodyType === 'json') {
				const hasContentType = Object.keys(reqHeaders).some(k => k.toLowerCase() === 'content-type');
				if (!hasContentType) {
					reqHeaders['Content-Type'] = 'application/json; charset=utf-8';
				}
				bodyData = interpolatedBody;
			} else if (bodyType === 'x-www-form-urlencoded') {
				const hasContentType = Object.keys(reqHeaders).some(k => k.toLowerCase() === 'content-type');
				if (!hasContentType) {
					reqHeaders['Content-Type'] = 'application/x-www-form-urlencoded; charset=utf-8';
				}
				bodyData = interpolatedBody;
			} else {
				// raw / text
				bodyData = interpolatedBody;
			}
		}

		// Default Accept header if not explicitly overridden
		if (!Object.keys(reqHeaders).some(k => k.toLowerCase() === 'accept')) {
			reqHeaders['Accept'] = 'application/json, text/plain, */*';
		}

		// 7. Timeout & AbortController
		const timeoutMs = typeof field.httpTimeoutMs === 'number' && field.httpTimeoutMs > 0 ? field.httpTimeoutMs : 30000;
		const controller = new AbortController();
		this._activeAbortControllers.add(controller);
		// CI-189: Stop of the agent that started it (anyagent_run_component) aborts only this request
		const tokenListener = token?.onCancellationRequested(() => controller.abort(new Error('Stopped by the user')));

		const timeoutId = setTimeout(() => {
			controller.abort(new Error(`Request timed out after ${timeoutMs}ms`));
		}, timeoutMs);

		try {
			if (this._cancelEpoch !== startEpoch) {
				throw new Error('HTTP Request cancelled by Stop request');
			}
			if (!interpolatedUrl || !/^https?:\/\//i.test(interpolatedUrl)) {
				throw new Error(`Invalid or empty HTTP Request URL: "${interpolatedUrl}"`);
			}

			const fetchOptions: RequestInit = {
				method,
				headers: reqHeaders,
				signal: controller.signal,
				// CI-34: a request that carries a credential is never written to the browser's HTTP disk cache (a response
				// that echoes the secret would otherwise end up on disk unmasked)
				...(credentials.secrets.length ? { cache: 'no-store' as RequestCache } : {})
			};
			if (bodyData !== undefined) {
				fetchOptions.body = bodyData;
			}

			let resp: Pick<Response, 'status' | 'statusText' | 'ok' | 'text'> & { headers: { forEach(cb: (value: string, key: string) => void): void } };
			try {
				resp = await fetch(interpolatedUrl, fetchOptions);
			} catch (fetchErr) {
				// CI-189: the page's fetch refuses servers that send no CORS headers (most APIs and local servers) with a bare
				// "Failed to fetch": send the same request through the main process (no CORS), like the card fetch of tickets
				if (controller.signal.aborted || !(fetchErr instanceof TypeError)) {
					throw fetchErr;
				}
				resp = await this._httpThroughMainProcess(interpolatedUrl, method, reqHeaders, typeof bodyData === 'string' ? bodyData : undefined, timeoutMs, controller);
			}
			clearTimeout(timeoutId);
			this._activeAbortControllers.delete(controller);
			tokenListener?.dispose();

			const durationMs = Date.now() - start;

			// Extract response headers
			const respHeaders: Record<string, string> = {};
			try {
				resp.headers.forEach((v, k) => {
					respHeaders[k.toLowerCase()] = v;
				});
			} catch { }

			// Read response text
			const rawText = await resp.text();

			// Attempt JSON parse
			let parsedJson: unknown = undefined;
			if (rawText && (rawText.trim().startsWith('{') || rawText.trim().startsWith('['))) {
				try {
					parsedJson = JSON.parse(rawText.trim());
				} catch { }
			}

			return {
				status: resp.status,
				statusText: resp.statusText,
				ok: resp.ok,
				headers: respHeaders,
				body: parsedJson !== undefined ? parsedJson : rawText,
				data: parsedJson !== undefined ? parsedJson : null,
				rawText,
				url: interpolatedUrl,
				method,
				durationMs,
				error: !resp.ok ? (() => {
					const statusHead = `HTTP ${resp.status}${resp.statusText ? ' ' + resp.statusText : ''}`;
					let detail = '';
					if (isWorkflowRecord(parsedJson)) {
						const msg = parsedJson.message || parsedJson.detail || parsedJson.error;
						if (typeof msg === 'string' && msg.trim()) {
							detail = msg.trim();
						} else if (msg !== undefined) {
							try { detail = JSON.stringify(msg); } catch { detail = String(msg); }
						}
					}
					if (!detail && rawText && rawText.trim()) {
						detail = rawText.trim();
					}
					if (detail.length > 500) {
						detail = detail.slice(0, 500) + '...';
					}
					return detail ? `${statusHead}: ${detail}` : statusHead;
				})() : undefined
			};
		} catch (err) {
			clearTimeout(timeoutId);
			this._activeAbortControllers.delete(controller);
			const durationMs = Date.now() - start;
			const isAbort = controller.signal.aborted || err?.name === 'AbortError';
			const errMsg = isAbort ? (controller.signal.reason?.message || 'Request timed out') : (err?.message || String(err));
			return {
				status: 0,
				statusText: 'Network / Client Error',
				ok: false,
				headers: {},
				body: null,
				data: null,
				rawText: '',
				url: interpolatedUrl,
				method,
				durationMs,
				error: errMsg
			};
		}
	}

	async executeSshBatchCommands(options: ISshBatchExecutionOptions): Promise<ISshBatchExecutionResult> {
		// CI-34: Username / Password may reference a credential; resolved here only, and masked in the result
		const credentials = this._createCredentialResolver();
		const ctx = options.contextVariables;
		const interpolate = ctx ? (t: string) => this._interpolateVariables(t, ctx) : undefined;
		let user: string;
		let password: string;
		try {
			user = (await credentials.resolveText(String(options.user || 'root'), interpolate)).trim() || 'root';
			password = await credentials.resolveText(String(options.password ?? ''), interpolate);
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			return {
				success: false, connectionFailed: true, host: String(options.host || ''), port: Number(options.port) || 22, user: String(options.user || 'root'),
				cwd: String(options.cwd || ''), resolvedCommands: [], rawEntries: [], jsonOutput: '{}',
				terminalTranscript: options.existingTerminalLog || '', exitCode: 1, durationMs: 0, error: message
			};
		}
		const result = await this._executeSshBatchCommands(options, user, password);
		return credentials.secrets.length ? credentials.maskDeep(result) : result;
	}

	private async _executeSshBatchCommands(options: ISshBatchExecutionOptions, resolvedUser: string, resolvedPassword: string): Promise<ISshBatchExecutionResult> {
		const ctx = options.contextVariables;
		const interp = (val: string) => ctx ? this._interpolateVariables(val, ctx) : val;

		const resolvedHost = interp(String(options.host || '')).trim();
		const resolvedPort = Number(interp(String(options.port || 22)).trim()) || 22;
		let currentCwd = interp(String(options.cwd || '')).trim();
		const validOutputLines = typeof options.outputLines === 'number' && !isNaN(options.outputLines) && options.outputLines > 0
			? Math.floor(options.outputLines)
			: 50;

		const resolvedCommands = ctx
			? this._resolveSshCommandsForExecution(options.commands || [], ctx)
			: (options.commands || []).map(c => cleanInterpolatedSshCommand(String(c ?? ''))).filter(c => c.length > 0);

		let terminalTranscript = options.existingTerminalLog || '';
		const appendTranscript = (headerLine: string, bodyText: string) => {
			terminalTranscript = terminalTranscript
				? `${terminalTranscript.trimEnd()}\n\n${headerLine}\n${bodyText}`
				: `${headerLine}\n${bodyText}`;
			if (terminalTranscript.length > 48000) {
				terminalTranscript = '...(earlier terminal history truncated)...\n' + terminalTranscript.slice(terminalTranscript.length - 44000);
			}
		};

		if (!resolvedHost) {
			return {
				success: false,
				connectionFailed: true,
				host: '',
				port: resolvedPort,
				user: resolvedUser,
				cwd: currentCwd,
				resolvedCommands,
				rawEntries: [],
				jsonOutput: '{}',
				terminalTranscript,
				exitCode: 1,
				durationMs: 0,
				error: 'SSH Connection Error: Server IP / Host is required.'
			};
		}

		const rawEntries: ISshRawCommandEntry[] = [];
		let totalDurationMs = 0;
		let lastExitCode = 0;

		if (resolvedCommands.length === 0) {
			const connRes = await this.executeSshCommand({
				ai: options.ai,
				workspaceUri: options.workspaceUri,
				host: resolvedHost,
				port: resolvedPort,
				user: resolvedUser,
				password: resolvedPassword,
				cwd: currentCwd,
				command: '',
				action: 'connect'
			});
			totalDurationMs += connRes.durationMs || 0;
			lastExitCode = connRes.exitCode;
			if (connRes.cwd) {
				currentCwd = connRes.cwd;
			}
			const rawConnOut = connRes.output || (connRes.error ? `[SSH Connection Error] ${connRes.error}` : '');
			appendTranscript(`${resolvedUser}@${resolvedHost}:${currentCwd || '~'}$ [SSH Login Check]`, rawConnOut || '(Connected)');

			if (connRes.connectionFailed || !connRes.success) {
				return {
					success: false,
					connectionFailed: true,
					host: resolvedHost,
					port: resolvedPort,
					user: resolvedUser,
					cwd: currentCwd,
					resolvedCommands: [],
					rawEntries: [],
					jsonOutput: '{}',
					terminalTranscript,
					exitCode: lastExitCode || 1,
					durationMs: totalDurationMs,
					error: connRes.error || `SSH Connection Failed (${resolvedUser}@${resolvedHost}:${resolvedPort})`
				};
			}
			return {
				success: true,
				connectionFailed: false,
				host: resolvedHost,
				port: resolvedPort,
				user: resolvedUser,
				cwd: currentCwd,
				resolvedCommands: [],
				rawEntries: [],
				jsonOutput: '{}',
				terminalTranscript,
				exitCode: 0,
				durationMs: totalDurationMs
			};
		}

		for (let idx = 0; idx < resolvedCommands.length; idx++) {
			if (options.isCancelled?.()) {
				return {
					success: false,
					connectionFailed: false,
					host: resolvedHost,
					port: resolvedPort,
					user: resolvedUser,
					cwd: currentCwd,
					resolvedCommands,
					rawEntries,
					jsonOutput: formatSshCommandsJsonOutput(rawEntries, validOutputLines),
					terminalTranscript,
					exitCode: 130,
					durationMs: totalDurationMs,
					error: 'SSH execution cancelled by Stop request',
					failedCommandIndex: idx,
					failedCommand: resolvedCommands[idx]
				};
			}

			const cmd = resolvedCommands[idx];
			options.onCommandProgress?.({
				index: idx,
				total: resolvedCommands.length,
				command: cmd,
				phase: 'start',
				cwd: currentCwd
			});

			const sshRes = await this.executeSshCommand({
				ai: options.ai,
				workspaceUri: options.workspaceUri,
				host: resolvedHost,
				port: resolvedPort,
				user: resolvedUser,
				password: resolvedPassword,
				cwd: currentCwd,
				command: cmd,
				action: 'exec'
			});
			totalDurationMs += sshRes.durationMs || 0;
			lastExitCode = sshRes.exitCode;

			if (sshRes.connectionFailed) {
				const connErrMsg = sshRes.error || `SSH Connection Failed (${resolvedUser}@${resolvedHost}:${resolvedPort})`;
				appendTranscript(`${resolvedUser}@${resolvedHost}:${currentCwd || '~'}$ ${cmd}`, `[SSH Connection Error] ${connErrMsg}`);
				const partialJson = formatSshCommandsJsonOutput(rawEntries, validOutputLines);
				return {
					success: false,
					connectionFailed: true,
					host: resolvedHost,
					port: resolvedPort,
					user: resolvedUser,
					cwd: currentCwd,
					resolvedCommands,
					rawEntries,
					jsonOutput: partialJson,
					terminalTranscript,
					exitCode: sshRes.exitCode || 255,
					durationMs: totalDurationMs,
					error: connErrMsg,
					failedCommandIndex: idx,
					failedCommand: cmd
				};
			}

			if (sshRes.cwd) {
				currentCwd = sshRes.cwd;
			}
			const rawOut = sshRes.output || (sshRes.error ? sshRes.error : '');
			rawEntries.push({
				command: cmd,
				rawOutput: rawOut
			});
			appendTranscript(`${resolvedUser}@${resolvedHost}:${currentCwd || '~'}$ ${cmd}`, rawOut || '(Command completed with no stdout)');

			const currentJson = formatSshCommandsJsonOutput(rawEntries, validOutputLines);
			options.onCommandProgress?.({
				index: idx,
				total: resolvedCommands.length,
				command: cmd,
				phase: 'done',
				cwd: currentCwd,
				rawOutput: rawOut,
				jsonOutput: currentJson,
				result: sshRes
			});
		}

		const finalJson = formatSshCommandsJsonOutput(rawEntries, validOutputLines);
		return {
			success: true,
			connectionFailed: false,
			host: resolvedHost,
			port: resolvedPort,
			user: resolvedUser,
			cwd: currentCwd,
			resolvedCommands,
			rawEntries,
			jsonOutput: finalJson,
			terminalTranscript,
			exitCode: lastExitCode,
			durationMs: totalDurationMs
		};
	}

	async executeSshCommand(options: ISshCommandOptions): Promise<ISshCommandResult> {
		// CI-34: credential references in Username / Password (already resolved when called from a batch)
		const credentials = this._createCredentialResolver();
		let resolved: ISshCommandOptions;
		try {
			resolved = { ...options, user: await credentials.resolveText(options.user ?? ''), password: await credentials.resolveText(options.password ?? '') };
		} catch (err) {
			return {
				success: false, connectionFailed: true, host: (options.host || '').trim(), port: Number(options.port) || 22, user: (options.user || 'root').trim(),
				cwd: (options.cwd || '').trim(), command: options.command || '', output: '', exitCode: 1, durationMs: 0,
				error: err instanceof Error ? err.message : String(err)
			};
		}
		const result = await this._executeSshCommand(resolved);
		return credentials.secrets.length ? credentials.maskDeep(result) : result;
	}

	private async _executeSshCommand(options: ISshCommandOptions): Promise<ISshCommandResult> {
		const startTime = Date.now();
		const host = (options.host || '').trim();
		const port = Number(options.port) || 22;
		const user = (options.user || 'root').trim() || 'root';
		const password = options.password ?? '';
		const cwd = (options.cwd || '').trim();
		const action = options.action || 'exec';
		const rawCommand = (options.command || '').trim();
		const command = rawCommand || (action === 'connect' ? 'echo "Connected to $(hostname) ($(uname -sr 2>/dev/null || uname -a))" && uptime 2>/dev/null || true' : 'pwd');
		const timeoutSec = typeof options.timeoutSec === 'number' && options.timeoutSec > 0 ? options.timeoutSec : 30;

		if (!host) {
			return {
				success: false,
				connectionFailed: true,
				host: '',
				port,
				user,
				cwd,
				command,
				output: '',
				exitCode: 1,
				durationMs: 0,
				error: 'SSH Host / IP is required.'
			};
		}

		const timestamp = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
		const tmpDirUri = tempFolderUri();
		const inJsonUri = URI.joinPath(tmpDirUri, `.anyagent_ssh_in_${timestamp}.json`);
		const outJsonUri = URI.joinPath(tmpDirUri, `.anyagent_ssh_out_${timestamp}.json`);
		const runnerPyUri = URI.joinPath(tmpDirUri, `.anyagent_ssh_runner_${timestamp}.py`);
		const logUri = URI.joinPath(tmpDirUri, `.anyagent_ssh_log_${timestamp}.log`);

		// CI-108: the password never goes into a file: the runner gets it through its process environment
		// (ANYAGENT_SSH_PASSWORD of a transient, hidden terminal) and removes it before starting ssh
		const payload = {
			host,
			port,
			user,
			command,
			cwd,
			action,
			timeoutSec
		};

		const pythonRunner = [
			'import sys, os, json, time, pty, select, re, signal',
			'',
			`IN_PATH = ${JSON.stringify(inJsonUri.fsPath)}`,
			`OUT_PATH = ${JSON.stringify(outJsonUri.fsPath)}`,
			'',
			'def main():',
			'    t0 = time.time()',
			'    with open(IN_PATH, "r", encoding="utf-8") as f:',
			'        req = json.load(f)',
			'    host = str(req.get("host") or "").strip()',
			'    port = int(req.get("port") or 22)',
			'    user = str(req.get("user") or "root").strip() or "root"',
			'    password = os.environ.pop("ANYAGENT_SSH_PASSWORD", "")',
			'    cmd = str(req.get("command") or "pwd")',
			'    cwd = str(req.get("cwd") or "").strip()',
			'    timeout_sec = float(req.get("timeoutSec") or 30.0)',
			'',
			'    res = {',
			'        "success": False,',
			'        "connectionFailed": False,',
			'        "host": host,',
			'        "port": port,',
			'        "user": user,',
			'        "cwd": cwd,',
			'        "command": cmd,',
			'        "output": "",',
			'        "exitCode": 1,',
			'        "durationMs": 0',
			'    }',
			'',
			'    safe_cwd = cwd.replace("\'", "\'\\"\'\\"\'") if cwd else ""',
			'    cd_prefix = f"if [ -n \'{safe_cwd}\' ] && [ -d \'{safe_cwd}\' ]; then cd \'{safe_cwd}\' 2>/dev/null; fi\\n" if safe_cwd else ""',
			'    remote_script = (',
			'        f"printf \'\\\\n___ANYAGENT_SSH_CONNECTED___\\\\n\'\\n"',
			'        f"{cd_prefix}"',
			'        f"{cmd}\\n"',
			'        f"__aa_ec=$?\\n"',
			'        f"printf \'\\\\n___ANYAGENT_SSH_META___:%s:%s___\\\\n\' \\"$(pwd)\\" \\"$__aa_ec\\"\\n"',
			'        f"exit $__aa_ec"',
			'    )',
			'',
			'    ssh_args = [',
			'        "ssh",',
			'        "-p", str(port),',
			'        "-o", "StrictHostKeyChecking=no",',
			'        "-o", "UserKnownHostsFile=/dev/null",',
			'        "-o", "LogLevel=ERROR",',
			'        "-o", "ConnectTimeout=10",',
			'        "-o", "NumberOfPasswordPrompts=1",',
			'        "-o", "PreferredAuthentications=password,keyboard-interactive,publickey",',
			'        f"{user}@{host}",',
			'        remote_script',
			'    ]',
			'',
			'    try:',
			'        pid, master_fd = pty.fork()',
			'        if pid == 0:',
			'            os.environ["LC_ALL"] = "C"',
			'            os.environ["TERM"] = "xterm-256color"',
			'            os.execvp("ssh", ssh_args)',
			'            os._exit(127)',
			'',
			'        raw_buf = b""',
			'        output_buf = b""',
			'        password_sent = False',
			'        yes_sent = False',
			'        deadline = time.time() + timeout_sec',
			'        exit_code = None',
			'',
			'        while time.time() < deadline:',
			'            rlist, _, _ = select.select([master_fd], [], [], 0.15)',
			'            if master_fd in rlist:',
			'                try:',
			'                    chunk = os.read(master_fd, 8192)',
			'                except OSError:',
			'                    chunk = b""',
			'                if not chunk:',
			'                    break',
			'                raw_buf += chunk',
			'                output_buf += chunk',
			'                lower_tail = raw_buf[-512:].decode("utf-8", errors="ignore").lower()',
			'                if (not yes_sent) and ("continue connecting" in lower_tail and "yes/no" in lower_tail):',
			'                    try:',
			'                        os.write(master_fd, b"yes\\n")',
			'                        yes_sent = True',
			'                        output_buf = b""',
			'                    except OSError:',
			'                        pass',
			'                elif (not password_sent) and ("password:" in lower_tail or "passphrase" in lower_tail or "verification code" in lower_tail):',
			'                    try:',
			'                        os.write(master_fd, (password + "\\n").encode("utf-8"))',
			'                        password_sent = True',
			'                        output_buf = b""',
			'                    except OSError:',
			'                        pass',
			'            try:',
			'                wpid, wstatus = os.waitpid(pid, os.WNOHANG)',
			'                if wpid == pid:',
			'                    exit_code = os.waitstatus_to_exitcode(wstatus) if hasattr(os, "waitstatus_to_exitcode") else (wstatus >> 8)',
			'                    while True:',
			'                        r2, _, _ = select.select([master_fd], [], [], 0.05)',
			'                        if not r2:',
			'                            break',
			'                        try:',
			'                            c2 = os.read(master_fd, 8192)',
			'                            if not c2:',
			'                                break',
			'                            output_buf += c2',
			'                        except OSError:',
			'                            break',
			'                    break',
			'            except ChildProcessError:',
			'                break',
			'',
			'        if exit_code is None:',
			'            try:',
			'                os.kill(pid, signal.SIGTERM)',
			'            except Exception:',
			'                pass',
			'            try:',
			'                wpid, wstatus = os.waitpid(pid, 0)',
			'                exit_code = os.waitstatus_to_exitcode(wstatus) if hasattr(os, "waitstatus_to_exitcode") else (wstatus >> 8)',
			'            except Exception:',
			'                exit_code = 124',
			'',
			'        try:',
			'            os.close(master_fd)',
			'        except Exception:',
			'            pass',
			'',
			'        text = output_buf.decode("utf-8", errors="replace").replace("\\r\\n", "\\n").replace("\\r", "\\n")',
			'        if password_sent and text.startswith("\\n"):',
			'            text = text[1:]',
			'',
			'        connected_ok = "___ANYAGENT_SSH_CONNECTED___" in text',
			'        if connected_ok:',
			'            text = re.sub(r"\\n?___ANYAGENT_SSH_CONNECTED___\\n?", "", text, count=1)',
			'',
			'        meta_match = re.search(r"\\n?___ANYAGENT_SSH_META___:(.*?):(-?\\d+)___\\n?", text)',
			'        if meta_match:',
			'            detected_cwd = meta_match.group(1).strip()',
			'            detected_ec = int(meta_match.group(2))',
			'            if detected_cwd:',
			'                res["cwd"] = detected_cwd',
			'            exit_code = detected_ec',
			'            text = text[:meta_match.start()] + text[meta_match.end():]',
			'',
			'        clean_text = text.strip("\\n")',
			'        res["output"] = clean_text',
			'        res["exitCode"] = int(exit_code if exit_code is not None else 0)',
			'        if not connected_ok:',
			'            res["connectionFailed"] = True',
			'            res["success"] = False',
			'            err_detail = clean_text or ("exit code " + str(res["exitCode"]))',
			'            res["error"] = f"SSH Connection Failed ({user}@{host}:{port}): {err_detail}"',
			'        else:',
			'            res["success"] = (res["exitCode"] == 0)',
			'            if not res["success"] and not res.get("error"):',
			'                res["error"] = clean_text or f"SSH exited with code {res[\'exitCode\']}"',
			'    except Exception as e:',
			'        res["connectionFailed"] = True',
			'        res["success"] = False',
			'        res["error"] = str(e)',
			'',
			'    res["durationMs"] = int((time.time() - t0) * 1000)',
			'    with open(OUT_PATH, "w", encoding="utf-8") as out_f:',
			'        json.dump(res, out_f, ensure_ascii=False)',
			'',
			'if __name__ == "__main__":',
			'    main()',
			''
		].join('\n');

		try {
			await this.fileService.writeFile(inJsonUri, VSBuffer.fromString(JSON.stringify(payload, null, 2)));
			await this.fileService.writeFile(runnerPyUri, VSBuffer.fromString(pythonRunner));

			const workDirUri = options.workspaceUri ? this._toUri(options.workspaceUri) : tmpDirUri;
			const envDetection = await this.detectPythonEnvironment(workDirUri);
			const pythonCmd = envDetection.interpreterPath || 'python3';
			const escapedPython = pythonCmd.includes(' ') ? `"${pythonCmd}"` : pythonCmd;

			const sentinel = `___SSH_OP_${timestamp}___`;
			// never revived / persisted (its environment holds the password)
			const terminal = await this._createRunTerminal({ name: 'AnyAgent SSH Runner', cwd: tmpDirUri, isTransient: true, env: { ANYAGENT_SSH_PASSWORD: password } }, options.ai && {
				...options.ai, sentinel, text: `ssh -p ${port} ${user}@${host} ${command}`, log: logUri, own: [outJsonUri, logUri], again: () => this._deleteFiles([outJsonUri])
			});

			const cmd = `${escapedPython} "${runnerPyUri.fsPath}" > "${logUri.fsPath}" 2>&1; echo "${sentinel}:$?"`;

			let finished = false;
			let activeEntry: { terminal: IRunTerminal; abort: () => void; label: string } | undefined;
			const waitPromise = new Promise<void>((resolve) => {
				// Assigned below, once the listeners are registered (finishOnce may run before that)
				const terminalListeners: { data?: { dispose(): void }; exit?: { dispose(): void } } = {};
				const finishOnce = () => {
					if (!finished) {
						finished = true;
						terminalListeners.data?.dispose();
						terminalListeners.exit?.dispose();
						resolve();
					}
				};
				activeEntry = {
					terminal,
					abort: finishOnce,
					label: 'AnyAgent SSH Runner'
				};
				this._activeTerminals.add(activeEntry);
				const regex = new RegExp(`${sentinel}:(\\d+)`);
				terminalListeners.data = terminal.onData(data => {
					if (regex.test(data)) {
						finishOnce();
					}
				});
				terminalListeners.exit = terminal.onExit(() => {
					finishOnce();
				});
				this._finishAfter(terminal, (timeoutSec + 5) * 1000, () => finished, finishOnce);
			});

			try {
				await terminal.sendText(cmd, true);
				await waitPromise;
			} finally {
				if (activeEntry) {
					this._activeTerminals.delete(activeEntry);
				}
			}

			let resultObj: ISshCommandResult | undefined;
			if (await this.fileService.exists(outJsonUri)) {
				try {
					const rawOut = (await this.fileService.readFile(outJsonUri)).value.toString();
					resultObj = JSON.parse(rawOut);
				} catch { }
			}
			if (resultObj && !resultObj.success && terminal.limitNote) {
				resultObj.error = withLimitNote(resultObj.error, terminal.limitNote);
			}

			let logText = '';
			if (await this.fileService.exists(logUri)) {
				try {
					logText = (await this.fileService.readFile(logUri)).value.toString().trim();
				} catch { }
			}

			for (const tmpUri of [inJsonUri, outJsonUri, runnerPyUri, logUri]) {
				try {
					if (await this.fileService.exists(tmpUri)) {
						await this.fileService.del(tmpUri);
					}
				} catch { }
			}
			terminal.dispose();

			if (resultObj) {
				return resultObj;
			}
			return {
				success: false,
				connectionFailed: true,
				host,
				port,
				user,
				cwd,
				command,
				output: logText,
				exitCode: 1,
				durationMs: Date.now() - startTime,
				error: withLimitNote(logText || 'SSH runner failed to produce a response.', terminal.limitNote)
			};
		} catch (err) {
			for (const tmpUri of [inJsonUri, outJsonUri, runnerPyUri, logUri]) {
				try {
					if (await this.fileService.exists(tmpUri)) {
						await this.fileService.del(tmpUri);
					}
				} catch { }
			}
			return {
				success: false,
				connectionFailed: true,
				host,
				port,
				user,
				cwd,
				command,
				output: '',
				exitCode: 1,
				durationMs: Date.now() - startTime,
				error: err.message || String(err)
			};
		}
	}

	private _resolveOutputSpecValue(spec: IOutputSpec, contextVariables: Record<string, unknown>): unknown {
		const rawExpr = (spec.sourceExpression || '').trim();
		const outputLabel = spec.label || spec.varName || spec.fieldKey || 'Output';
		const formatAvailableVars = (): string => {
			const keys = Object.keys(contextVariables || {})
				.filter(k => k && !k.startsWith('@') && !k.startsWith('__') && !k.startsWith('comp_'))
				.slice(0, 20);
			return keys.length > 0 ? ` Available variables: ${keys.join(', ')}` : '';
		};
		if (rawExpr) {
			// Exact Python/JSON primitive literals (never treat as undefined variable)
			if (rawExpr === 'None' || rawExpr === 'null') { return null; }
			if (rawExpr === 'True' || rawExpr === 'true') { return true; }
			if (rawExpr === 'False' || rawExpr === 'false') { return false; }
			if (/^-?\d+(\.\d+)?$/.test(rawExpr)) { return Number(rawExpr); }

			// Direct single-variable reference: {var}, {{var}}, @var, or bare identifier var
			const directMatch = rawExpr.match(/^(?:\{\{\s*([^{}]+?)\s*\}\}|\{\s*([^{}]+?)\s*\}|@?([a-zA-Z_][a-zA-Z0-9_]*))$/);
			if (directMatch) {
				const refKey = (directMatch[1] || directMatch[2] || directMatch[3] || '').trim();
				if (refKey) {
					if (Object.prototype.hasOwnProperty.call(contextVariables, refKey) && contextVariables[refKey] !== undefined) {
						return contextVariables[refKey];
					}
					const cleanRef = this._cleanKey(refKey);
					if (Object.prototype.hasOwnProperty.call(contextVariables, cleanRef) && contextVariables[cleanRef] !== undefined) {
						return contextVariables[cleanRef];
					}
					throw new Error(`Output '${outputLabel}' references undefined variable '${rawExpr}'.${formatAvailableVars()}`);
				}
			}
			// Interpolated expression: ensure no {var} / {{var}} placeholder is left unresolved
			const unresolvedRefs: string[] = [];
			const refScanRe = /\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}\}|\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}/g;
			let m: RegExpExecArray | null;
			while ((m = refScanRe.exec(rawExpr)) !== null) {
				const rk = (m[1] || m[2] || '').trim();
				if (!rk) { continue; }
				const cleanRk = this._cleanKey(rk);
				const found = (Object.prototype.hasOwnProperty.call(contextVariables, rk) && contextVariables[rk] !== undefined)
					|| (Object.prototype.hasOwnProperty.call(contextVariables, cleanRk) && contextVariables[cleanRk] !== undefined);
				if (!found && !unresolvedRefs.includes(rk)) {
					unresolvedRefs.push(rk);
				}
			}
			if (unresolvedRefs.length > 0) {
				throw new Error(`Output '${outputLabel}' references undefined variable(s): ${unresolvedRefs.map(r => `{${r}}`).join(', ')}.${formatAvailableVars()}`);
			}
			return this._interpolateVariables(rawExpr, contextVariables);
		}
		const k = spec.label || spec.fieldKey;
		return contextVariables[k]
			?? contextVariables[spec.fieldKey]
			?? (spec.varName ? contextVariables[spec.varName] : undefined)
			?? contextVariables[this._cleanKey(k)]
			?? (spec.fieldKey ? contextVariables[this._cleanKey(spec.fieldKey)] : undefined);
	}

	private async _playVoiceNoteClipsSequentially(
		clips: ReadonlyArray<{ audioDataUrl?: string; audioFile?: string; mimeType?: string }>,
		playbackRate: number,
		baseFolder?: URI
	): Promise<number> {
		let playedCount = 0;
		for (const clip of clips) {
			// CI-92: a recording stored as a file (relative to the ticket folder) is read only now, for this playback
			const dataUrl = clip?.audioDataUrl || (baseFolder && clip?.audioFile ? await readVoiceNoteAudioDataUrl(this.fileService, baseFolder, clip.audioFile, clip.mimeType) : undefined);
			if (!dataUrl) {
				continue;
			}
			let blobUrl: string | undefined;
			let audioSrc = dataUrl;
			try {
				if (dataUrl.startsWith('data:')) {
					const commaIdx = dataUrl.indexOf(',');
					if (commaIdx !== -1) {
						const header = dataUrl.substring(0, commaIdx);
						const b64 = dataUrl.substring(commaIdx + 1);
						const mimeMatch = header.match(/data:([^;]+)/i);
						const mime = (mimeMatch ? mimeMatch[1] : '') || clip.mimeType || 'audio/webm';
						const bstr = atob(b64);
						const u8arr = new Uint8Array(bstr.length);
						for (let i = 0; i < bstr.length; i++) {
							u8arr[i] = bstr.charCodeAt(i);
						}
						blobUrl = URL.createObjectURL(new Blob([u8arr], { type: mime }));
						audioSrc = blobUrl;
					}
				}
				await new Promise<void>(resolve => {
					const audio = new Audio(audioSrc);
					audio.playbackRate = playbackRate;
					const finish = () => {
						audio.onended = null;
						audio.onerror = null;
						resolve();
					};
					audio.onended = () => {
						playedCount++;
						finish();
					};
					audio.onerror = () => finish();
					void audio.play().catch(() => finish());
				});
			} finally {
				if (blobUrl) {
					try {
						URL.revokeObjectURL(blobUrl);
					} catch { }
				}
			}
		}
		return playedCount;
	}

	async openInteractiveSshTerminal(options: ISshCommandOptions): Promise<void> {
		const host = (options.host || '').trim();
		const port = Number(options.port) || 22;
		// CI-34: a missing credential throws "Credential '...' not found — open Settings → Credentials"
		const credentials = this._createCredentialResolver();
		const user = (await credentials.resolveText(options.user || 'root')).trim() || 'root';
		const password = await credentials.resolveText(options.password ?? '');
		if (!host) {
			return;
		}

		if (!password) {
			const plainTerminal = await this.terminalService.createTerminal({
				config: {
					name: `SSH: ${user}@${host}:${port}`
				}
			});
			this.terminalService.setActiveInstance(plainTerminal);
			await this.terminalService.revealActiveTerminal();
			await plainTerminal.sendText(`ssh -p ${port} -o StrictHostKeyChecking=no ${user}@${host}`, true);
			return;
		}

		// CI-108: no file holds the password: the terminal's own process is the python helper below (not a shell), and it
		// gets the password through its environment (transient terminal: never revived / persisted)
		const timestamp = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
		const tmpDirUri = tempFolderUri();
		const scriptUri = URI.joinPath(tmpDirUri, `.anyagent_ssh_interactive_${timestamp}.py`);

		const pyInteractive = [
			'import os, sys, pty',
			'try:',
			'    os.remove(__file__)',
			'except Exception:',
			'    pass',
			'host = os.environ.pop("ANYAGENT_SSH_HOST", "")',
			'port = os.environ.pop("ANYAGENT_SSH_PORT", "22")',
			'user = os.environ.pop("ANYAGENT_SSH_USER", "root")',
			'password = os.environ.pop("ANYAGENT_SSH_PASSWORD", "")',
			'pw_sent = [False]',
			'buf = [b""]',
			'def master_read(fd):',
			'    data = os.read(fd, 4096)',
			'    if data and not pw_sent[0]:',
			'        buf[0] = (buf[0] + data)[-512:]',
			'        low = buf[0].decode("utf-8", errors="ignore").lower()',
			'        if "password:" in low or "passphrase" in low:',
			'            os.write(fd, (password + "\\n").encode("utf-8"))',
			'            pw_sent[0] = True',
			'    return data',
			'pty.spawn(["ssh", "-p", port, "-o", "StrictHostKeyChecking=no", "-o", "UserKnownHostsFile=/dev/null", f"{user}@{host}"], master_read)',
		].join('\n');

		await this.fileService.writeFile(scriptUri, VSBuffer.fromString(pyInteractive));
		const terminal = await this.terminalService.createTerminal({
			config: {
				name: `SSH: ${user}@${host}:${port}`,
				executable: 'python3',
				args: [scriptUri.fsPath],
				isTransient: true,
				env: { ANYAGENT_SSH_HOST: host, ANYAGENT_SSH_PORT: String(port), ANYAGENT_SSH_USER: user, ANYAGENT_SSH_PASSWORD: password }
			}
		});
		this.terminalService.setActiveInstance(terminal);
		await this.terminalService.revealActiveTerminal();
	}
}
