/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import './media/centeredChat.css';
import { $, append, addDisposableListener, clearNode, getActiveElement, getWindow, isHTMLInputElement, isHTMLTextAreaElement } from '../../../../base/browser/dom.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { Schemas } from '../../../../base/common/network.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { Disposable, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { IWorkbenchLayoutService } from '../../../services/layout/browser/layoutService.js';
import { IAgentCredentialService, IAgentCredential, getDefaultBaseUrl, isNonChatModelId, isOpenAICompatibleProvider, resolveDefaultModelId } from '../../../contrib/agentsManager/common/agentsManager.js';
import { INotificationHandle, INotificationService, Severity } from '../../../../platform/notification/common/notification.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { AccountManagementDialog } from '../../../contrib/accountManagement/browser/accountManagementDialog.js';
import { renderMarkdown } from '../../../../base/browser/markdownRenderer.js';
import { MarkdownString } from '../../../../base/common/htmlContent.js';
import { IMainProcessService } from '../../../../platform/ipc/common/mainProcessService.js';
import { disposableTimeout } from '../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { isMacintosh } from '../../../../base/common/platform.js';
import { ILanguageModelToolsService, IToolResult } from '../../../contrib/chat/common/tools/languageModelToolsService.js';
import { AGENT_CENTRAL_MAX_STEPS, describeAgentCentralToolsForPrompt, getAgentCentralToolData } from '../common/agentCentralTools.js';
import { centralToolGroups, groupsOfTools, slimAgentTool, TOOL_HELP_TOOL } from '../../aiAgent/common/toolSlim.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { agentCentralChatTools, ANYAGENT_AUTOTEST_BUILD_MODE_ENV, BUILD_WORKFLOWS_BY, BuildWorkflowsBy, effectiveBuildMode, promptForBuildMode, WORKFLOW_CODE_TOOL_ID } from '../common/agentCentralBuildMode.js';
import { AGENT_CODING_COMPACTION, changesWholeFile, codingGuidance, codingToolsFor, filesChangedBy, ICodingToolContext, isCodingTool, READ_FILE_TOOL, RUN_COMMAND_TOOL } from '../../aiAgent/common/codingTools.js';
import { withBlockClosed } from '../../aiAgent/common/codeBlock.js';
import { WATCHED_FILES_MAX } from '../../aiAgent/common/fileProgress.js';
import { parseAccessRefusal } from '../../aiAgent/common/aiAgentAccessRefusal.js';
import { ASK_PERMISSION_GUIDANCE, countdownText, countsDown, decidedAloneLine, decidedAloneSummary, withCountdown, attachmentPathsOf, buildOnceRequest, buildSkillRequest, skillChoicesOf, buildPermissionRequest, buildShellConfirmRequest, foldersToOffer, IPermissionAnswer, IPermissionRequest, isAllowAnswer, IShellConfirmAsk, outsideReadLine, outsideReadsSummary, permissionNoteText, runAskingPermission, toolApprovalRequest, IAskingRun, refusedRun } from '../../aiAgent/common/permissionRequest.js';
import { INotRun } from '../../aiAgent/common/notRun.js';
import { runAskingToolApproval, withoutToolApproval } from '../../aiAgent/common/toolApproval.js';
import { typedPart, withUserWords } from '../../aiAgent/common/userSaid.js';
import { DELETE_TICKET_TOOL, userAskedToDelete } from '../common/agentCentralDeleteAsk.js';
import { isRequestVisible, permissionRequests, registerLeftOut, renderPermissionRequest, SECONDARY_BUTTON_STYLE } from '../../aiAgent/browser/permissionRequests.js';
import { fillRequestWords } from '../../aiAgent/browser/requestWordsRunner.js';
import { maskToolText } from '../../aiAgent/browser/runLogProtection.js';
import { IRunLogCall } from '../../aiAgent/common/aiAgentRunRecorder.js';
import { PROTECTED_IN_TEXT } from '../../aiAgent/common/protectedRecord.js';
import { AGENT_WORK_GUIDE, isComponentTool } from '../../aiAgent/common/componentTools.js';
import { isProjectMapTool } from '../../aiAgent/common/projectMapTools.js';
import { agentToolEntry, toolAllowedBy, writesText } from '../../aiAgent/common/agentToolRegistry.js';
import { IMcpToolSet, IMcpToolsService, NO_MCP_TOOLS } from '../../aiAgent/browser/mcpToolsService.js';
import { SkillCommandMenu } from '../../skills/browser/skillCommands.js';
import { drawSkillChips, ISkillPickHost, pickSkills, showSkillPicker } from '../../skills/browser/skillPicker.js';
import { findSkill, parseSkillRef, READ_SKILL_TOOL, READ_SKILL_TOOL_DEF, skillCommand, skillPlaceOfChat } from '../../skills/common/skillText.js';
// DEMOW-0159 (the chat understands the material): the entry a Reader card hands this chat (see readerMaterialEntry.ts)
import { IReaderLineParts, readerLineText, readerLineTooltip } from '../common/readerChatLine.js';
import { pickedText } from '../common/readerChatPick.js';
import { IReaderNotesTarget, ReaderChatPick } from './readerChatPick.js';
import { IReaderMaterialProvider, IReaderMaterialSend, READER_MATERIAL_TOOL, READER_MATERIAL_TOOL_DEF, readerMaterialSystemPrompt } from './readerMaterialEntry.js';
import { ISkillSet, ISkillsService } from '../../skills/common/skillsService.js';
import { isMcpToolName, MCP_USE_PERMISSION } from '../../aiAgent/common/mcpTools.js';
import { IWebPagesService } from '../../aiAgent/browser/webPagesService.js';
import { isWebTool, WEB_GROUP, WEB_READ_TOOL, webPageNowLine, webPromptBlock, webToolDefs } from '../../aiAgent/common/webPages.js';
import { DEFAULT_AI_AGENT_PERMISSIONS, PERMISSION_IDS_FOR_AI, permissionsOfTool } from '../../aiAgent/common/aiAgentToolGroups.js';
import { PROTECTED_PLACE_TEXT } from '../../aiAgent/common/aiAgentGuard.js';
import { placeOutsideAll, plainPath } from '../../aiAgent/common/realPlaces.js';
import { createAiAgentRunToolInvoker, getAiAgentRunToolHost } from '../../workflowsManager/browser/aiAgentRunTools.js';
import { createSubWorkflowCallChain, withAiRunLimit } from '../../workflowsManager/common/subWorkflowCallGraph.js';
import { ITicketWorkflowRuntimeService } from '../../workflowsManager/browser/ticketWorkflowRuntime.js';
import { IAnyAgentMcpService } from '../../anyagentMcp/common/anyagentMcpService.js';
import { ICodingToolRun, ICodingToolsService, requestForAsk, writtenBy } from '../../aiAgent/browser/codingToolsService.js';
import { IOldRunProtection } from '../../aiAgent/browser/oldRunProtection.js';
import { IAiRunLimit, limitsOfToolCalls, runNoting } from '../../aiAgent/common/aiRunLimit.js';
import { CENTRAL_CODING_FOLDERS_SETTING } from '../../aiAgent/common/agentCentralSettings.js';
// CI-193: model routing (the Fast model for look-ups and summaries) and the anyagent_explore helper
import { agentRoutingFor, inputPriceReader, isAutoModelOn, pickContextFor, setAutoModelOn } from '../../aiAgent/browser/agentModelRouting.js';
import { EXPLORE_GUIDANCE, EXPLORE_MAX_PARALLEL, EXPLORE_TOOL } from '../../aiAgent/common/exploreTool.js';
import { ModelTaskKind } from '../../aiAgent/common/modelRouting.js';
import { createAutoModelControl, IAutoModelControl } from './agentCentralAutoModel.js';
import { centralExploreAvailable } from './agentCentralExplore.js';
import { AgentCentralAnswer, CHAT_TOOL_TEXT_MAX, IChatToolOutcome, ICentralAnswerHost } from './agentCentralConversation.js';
import { CentralAnswerJob, ICentralJobDeps, runCentralJob } from './agentCentralJob.js';
import { centralJobFile, CentralJobFile } from './agentCentralJobFile.js';
import { AnswerProtection } from './agentCentralProtection.js';
import { SavedJobView } from './agentCentralJobView.js';
import { AskQueue } from '../../aiAgent/browser/orchestration/askQueue.js';
import { mayRunCommands } from '../../aiAgent/browser/orchestration/checkCommand.js';
import { IJobViewHost, JobView } from '../../aiAgent/browser/orchestration/jobView.js';
import { ILlmTransport } from '../../aiAgent/browser/llmProviders/llmHttp.js';
import { modelTransport } from '../../aiAgent/browser/llmProviders/modelTransport.js';
import { otherWindows } from '../../aiAgent/browser/llmProviders/otherWindows.js';
import { savedJobOfFile } from '../../aiAgent/browser/orchestration/savedJob.js';
import { mayWriteFiles, notRunOfRefused, SharedFiles } from '../../aiAgent/browser/orchestration/sharedFiles.js';
import { startNow } from '../../aiAgent/common/orchestration/jobGraph.js';
import { JobStore } from '../../aiAgent/common/orchestration/jobModel.js';
import { IJobRecord, pickJobRecord } from '../../aiAgent/common/aiAgentProgress.js';
import { IAgentPermissionsService } from '../../aiAgent/browser/agentPermissionsService.js';
import { AgentCentralAnswerText, IAnswerPlace } from '../common/agentCentralAnswerText.js';
import { IToolModelCards, modelCardsFromToolResult, modelCardsSentence, toolNotesSection, userNotesFromToolResult } from '../common/agentCentralToolNotes.js';
import { agentCentralEmptyAnswerMessage, agentCentralStepLimitMessage, fitChatAnswerForDisplay, withStoppedNote } from '../common/agentCentralHistory.js';
import { agentCentralMaxSteps, ANYAGENT_AUTOTEST_CENTRAL_MAX_STEPS_ENV, CENTRAL_CONCURRENT_TASKS_SETTING, centralWorkers } from '../common/agentCentralLimits.js';
import { isOwnServerKey } from '../../agentsManager/common/ownServer.js';
import { IWorkbenchEnvironmentService } from '../../../services/environment/common/environmentService.js';
import { env as processEnv } from '../../../../base/common/process.js';
import { AGENT_CENTRAL_ANSWER_RULE, buildConclusionRequest, centralJobContext, centralLongRun, CONCLUSION_SYSTEM_PROMPT, finalizeConclusion, intentContextOf, isMostlyChinese, needsConclusionCall, splitAnswerAndSteps, stepsFoldLabel } from '../common/agentCentralConclusion.js';
import { chatDisplayName, hasChatMessages, normalizeChatName, pickSessionToOpen, sessionsByRecentUse } from '../common/agentCentralSessions.js';
import { AgentCentralSessionStore, profileSessionStorage, syncWithOtherWindows } from '../common/agentCentralSessionSync.js';
import { AgentStopReason, describeStopReason, IAgentAnswerReply, IAgentHistoryMessage, IAgentImage, IAgentLoopProgress, IAgentLoopProvider, IAgentToolBudget, IAgentToolCall, IAgentToolExchange, IAgentToolOutcome } from '../../aiAgent/common/agentLoop.js';
import { cutHeadForChat, expandFullTexts, fullTextOf, IChatFullText, shownText } from '../common/agentCentralFullText.js';
import { countBlockLines, foldButtonLabel, shouldFoldBlock } from '../common/agentCentralBlockFold.js';
import { PREFER_FIXED_CARDS_TEMPLATE_RULE, WORKFLOW_BUILD_GUIDANCE } from '../../workflowsManager/common/workflowAiCanvas.js';
import { AI_BUTTON_PRESS_RULE } from '../../workflowsManager/common/humanDecision.js';
import { AGENT_CENTRAL_SUMMARY_DIVIDER_TEXT, AGENT_CENTRAL_SUMMARY_FAILED_TEXT, coveredCount, IChatSummary, IChatSummaryFailure, prepareAgentCentralHistory } from '../common/agentCentralCompression.js';
import { AgentCentralProgress, IAgentProgressRecord } from '../common/agentCentralProgress.js';
import { AgentCentralProgressView, IAgentProgressRowCopy } from './agentCentralProgressView.js';
import { AGENT_CENTRAL_WEB_PROMPT, PROTECTED_CALL_LINE, PROTECTED_TEXT_LINE, quotedLines, webWithoutProtected, IWebChatMemoryLocation, IWebMemoryList, webFolderPath, webMemorySource, IWebChatImageResult, IWebChatListResult, IWebChatMessage, IWebChatOpenResult, IWebChatPollResult, IWebChatSendResult, webChatCopyText, webChatList, webChatMessagesAfter, webChatSummary, webChatText, webChatWindow, webFitMessages, webImagePlaceholders, webMemoryChangeLines, webMessageId, webProgressWithFullTexts, webSafeText, progressRowCopyTexts, webToolBlockTexts, withoutOpenWord } from '../common/agentCentralWebChat.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { LRUCache } from '../../../../base/common/map.js';
import { CHAT_REACH, ModelUnreachableError, unreachableFrom } from '../../aiAgent/common/modelReach.js';
import { EarlierAnswers, ISaidWhileWorking, isStopWord, NOT_CHECKED_TEXT, NOTHING_DONE_TEXT, NOTHING_DONE_YET, saidBlock, saidWhileWorking, splitAtSaid, spokenLanguageText, withAddedWords, workNotChecked } from '../common/agentCentralTalk.js';
import { chatErrorText, DoneActions, ITryAgain, tryAgainQuestion, TryAgainMark } from '../common/agentCentralTryAgain.js';
import { runAgentLoop } from '../../aiAgent/browser/agentLoopEngine.js';
import { intentStepLinks, renderIntentTimeline } from '../../aiAgent/browser/intentTimelineView.js';
import { linkOwnStepLines } from '../../aiAgent/browser/stepLinks.js';
import { ThrottledDraw } from '../../aiAgent/browser/liveDraw.js';
import { answeredByConclusion, IIntentTimeline, readIntentTimeline, stepCallTexts, stripFinalEval, unfixedChangesText } from '../../aiAgent/common/intentPlan.js';
import { AGENT_CENTRAL_LATEST_MESSAGE_RULE, AGENT_CENTRAL_REAL_TOOLS_RULE, AgentCentralClaimGuard, FAKE_CLAIM_NUDGE_SHOWN } from '../common/agentCentralClaimGuard.js';
import { centralCheckContext, centralCheckGoesOnLine, centralCheckMissingLine, centralRewriteLine } from '../common/agentCentralCompletionCheck.js';
import { COMPLETION_RECHECKS, completionContinueMessage, completionStepText, confirmFalseClaim, quoteInAnswer, FALSE_CLAIM_CORRECTIONS, FALSE_CLAIM_IGNORED, unsureClaimMessage } from '../../aiAgent/common/completionCheck.js';
import { ICommitMade } from '../../aiAgent/common/runEvidence.js';
import { webStepsOfJob } from '../../aiAgent/common/orchestration/jobWebSteps.js';
import { IWebSteps, IWebStepsRequest, webStepsOf } from '../../aiAgent/common/webSteps.js';
import { AnswerLanguage, answerLanguageMismatch, answerLanguageOf, answerLanguageRule, rewriteRequest, rewriteSystemPrompt } from '../../aiAgent/common/answerLanguage.js';
import { runCompletionCheck } from '../../aiAgent/browser/completionCheckRunner.js';
import { modelIdentityLine } from '../../aiAgent/common/answerAccuracy.js';
import { codeWordsOf } from '../../aiAgent/common/referenceCheck.js';
import { chatMessageText, COPY_GUIDE, COPY_LONG_TEXT_CHARS, CopyRead, CopySource, copiedWords, ICopySeenText, isCopyError, prepareCopyArgs, withCopyNotes } from '../../aiAgent/common/copyValue.js';
import { TicketCopySourceReader } from '../../workspacesExplorer/browser/tools/copySourceReader.js';
import { formatToolResultForChat, prepareToolResultForModel } from '../../aiAgent/common/toolResultFit.js';
import { fallbackModelFor } from '../../aiAgent/browser/aiAgentModel.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { IVoiceModelService, VOICE_MODEL_UNAVAILABLE_MESSAGE } from '../../../contrib/voiceModels/common/voiceModel.js';
import { IWorkspacesExplorerService } from '../../../contrib/workspacesExplorer/common/workspacesExplorer.js';
import { TicketDataEngine } from '../../../contrib/workspacesExplorer/browser/tools/ticketDataEngine.js';
import { withTicketAttachmentChange } from '../../../contrib/workspacesExplorer/browser/ticketAttachmentIntegrity.js';
import { IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { URI } from '../../../../base/common/uri.js';
import { isAbsolute } from '../../../../base/common/path.js';
import { DEFAULT_TICKET_STATUS_INFO } from '../../workspacesExplorer/common/templateStatuses.js';
import { relativePath } from '../../../../base/common/resources.js';
import { addTicketPathToTag, buildTicketFocusPrompt, describeTicketContextMismatch, IChatTicketFocus, stripPrefilledContextTag } from '../common/chatTicketContext.js';
import { AGENT_FOCUS_VIEW_LABELS, AgentFocusView, buildFocusContextBlock, buildFocusContextPrompt, describeSelectionChip, describeTabChip, IAgentFocusSelection, IAgentTabFocus, withoutFocusContext } from '../common/agentFocusContext.js';
import { AgentFocusTracker } from './agentFocusTracker.js';
import { Emitter } from '../../../../base/common/event.js';
import { WORKFLOW_ICON } from '../../workflowsManager/common/workflowIcon.js';
import { CHAT_HISTORY_SEARCH_TOOL_ID, describeMemoryChange, IAgentMemoryService, IMemoryChange, IMemoryChatSource, MemoryFolderStore, MEMORY_READ_TOOL_ID, MEMORY_TOOL_IDS, MEMORY_WRITE_TOOL_ID, parseChatSource } from '../common/agentMemory.js';
import { ChatMemoryController } from './agentChatMemory.js';
import { AgentMemoryChip } from './agentMemoryChip.js';
import { IPathService } from '../../../services/path/common/pathService.js';
import { ChatMemoryChoice, IChatMemorySettings, IPendingChatMemory, isPlainFolderName, memorySavedNote, newChatMemoryFolderName, parsePendingChatMemory, settingsFromPending } from '../common/agentMemoryLocation.js';
import { instructionFilesBlock, readInstructionFiles } from '../../aiAgent/common/instructionFiles.js';
import { AgentMemoryPanel } from './agentMemoryPanel.js';
import { toAction } from '../../../../base/common/actions.js';
import { StandardMouseEvent } from '../../../../base/browser/mouseEvent.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { screenshotEntry, SCREENSHOT_NOT_ALLOWED_TEXT } from './screenshotEntry.js';
import { ChatImageSaver, copyImage, IChatImageData } from './chatImageActions.js';
import { attachmentsPromptBlock, screenshotFileName, dragHasFiles, DROP_TO_ATTACH_TEXT, IAttachmentForPrompt, imageMimeType, isTextAttachment, MODEL_IMAGE_MAX_BASE64, MODEL_IMAGE_MAX_SIDE, pastedFileName, sentAttachmentsShown, splitDataUrl, VOICE_NOTE_ONLY_TEXT } from '../common/agentCentralAttachments.js';
import { decodeBase64, encodeBase64, VSBuffer } from '../../../../base/common/buffer.js';
import { IWebPermissionState, IWebAccessPanel } from '../common/agentCentralWebPermission.js';
import { webAnsweredRequests } from '../common/webAnsweredRequests.js';
import { WebAccessTarget, webPermissionAnswers } from '../../aiAgent/browser/webPermissionAnswers.js';
import { isWebChatImageFile, IWebChatAttachment, WEB_IMAGE_SHOW_MAX_BASE64, WEB_IMAGE_SHOW_MAX_SIDE, webUserMessageAttachments } from '../common/agentCentralWebAttachments.js';
import { CHAT_IMAGES_FOLDER_NAME, chatImageMissingText, chatImageNotKeptText, deleteChatImages, IChatImageRecord, IChatImageToKeep, parseChatImageRecords, readChatImage, saveChatImages } from '../common/agentCentralChatImages.js';
import { IUserDataProfileService } from '../../../services/userDataProfile/common/userDataProfile.js';
import { accountFolderName, accountStorageKey, deriveAccountKey, getCurrentAnyAgentAccountKey } from '../../customModules/common/anyagentAccountData.js';
import { AnyAgentIdentityState, IAnyAgentIdentityService } from '../../accountManagement/common/anyagentIdentity.js';
import { shouldShowSignedInSuccess, SignedInSuccessHold } from '../../accountManagement/common/signedInSuccess.js';
import { renderAnyAgentIdentityPlaceholder } from '../../accountManagement/browser/anyagentIdentityPlaceholder.js';
import { AGENT_CENTRAL_NOT_SIGNED_IN_MESSAGE, AgentCentralAccess, agentCentralPlaceholder, AgentCentralPlaceholder, decideAgentCentralAccess } from '../common/agentCentralSignIn.js';
import { StandardKeyboardEvent } from '../../../../base/browser/keyboardEvent.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { ResultKind } from '../../../../platform/keybinding/common/keybindingResolver.js';
import { leavesChatInput } from '../common/chatInputShortcuts.js';
import { ISelectionTicketPlace } from '../../quickNotes/common/selectionTicket.js';
import { ISelectionTicketService } from '../../quickNotes/browser/selectionTicket.js';
import { RENDERED_MARKDOWN_CLASS } from '../../quickNotes/browser/selectionMarkdown.js';
import { copyIconButton, showCopied } from '../../../browser/copyIconButton.js';
import type { OwnApiCheck } from '../../aiAgent/common/ownApiCard.js';
import type { OwnPushCheck } from '../../aiAgent/common/ownPushCheck.js';
import { notAllowedForWeb, registerNotAllowed } from '../../aiAgent/common/leftOutCalls.js';
import { PROTECTED_WAIT_SETTING, protectedWaitMsOf } from '../../aiAgent/common/agentProtection.js';
import { AgentWorkspaceChip } from './agentWorkspaceChip.js';
import { chatWorkspace, chatWorkspacePromptBlock, IChatModelChoice, IWebChatModels, modelsOfCredential, parseWebModelChoice, parseWebWorkspaceChoice, resolveChatModel, sameChatModel, webChatModels, workspaceCodeOf } from '../common/agentCentralChatSettings.js';
import { AGENT_CENTRAL_THINKING_LEVELS, AGENT_CENTRAL_THINKING_STORAGE_KEY, AgentCentralThinking, centralRequestParts, chatThinking, DEFAULT_AGENT_CENTRAL_THINKING, parseThinking, talkOnPagePrompt, quickSystemPrompt, THINKING_LABELS, thinkingSettings } from '../common/agentCentralThinking.js';
import { thinkingApiOf, thinkingHint } from '../../aiAgent/common/agentEffort.js';
import { parseThinkingStrength } from '../../aiAgent/common/thinkingLevels.js';
import { openPicture } from '../../aiAgent/browser/modelImage.js';
import { thinkingMemory } from '../../aiAgent/common/thinkingMemory.js';
import { AgentCentralTalk, ITalkHost } from './agentCentralTalk.js';
import { createThinkingControl, IThinkingControl } from './agentCentralThinkingControl.js';
import { overlayHostOf } from '../../../browser/overlayHost.js';

interface IAttachment {
	name: string;
	content: string;
	size: number;
	url?: string;
	isAudio?: boolean;
	/** UI-191: a dictated recording (kept only while it is transcribed or when that failed); its audio is never sent. */
	isVoiceNote?: boolean;
	duration?: number;
	/** UI-145: the file type (empty when unknown). */
	mimeType?: string;
	/** UI-145: an image: the chip shows a thumbnail and the image is sent to the model. */
	isImage?: boolean;
	/** UI-145: resolves when the file has been read into `content`. */
	reading?: Promise<void>;
	/** UI-193: a text file from AnyAgent Web whose `content` is only its start: the length of the whole text. */
	textLength?: number;
}

/**
 * UI-193: a file sent from AnyAgent Web as an attachment of Agent Central (the same as one added on the computer): an
 * image with its data, a text file with its text (as a text/plain data URL), any other file with its name and size only.
 */
function webAttachmentToAttachment(a: IWebChatAttachment): IAttachment {
	if (a.kind === 'image' && a.base64 && a.mimeType) {
		return { name: a.name, content: `data:${a.mimeType};base64,${a.base64}`, size: a.size, mimeType: a.mimeType, isImage: true };
	}
	if (a.kind === 'text' && a.text !== undefined) {
		return { name: a.name, content: `data:text/plain;base64,${encodeBase64(VSBuffer.fromString(a.text))}`, size: a.size, mimeType: 'text/plain', ...(a.textLength ? { textLength: a.textLength } : {}) };
	}
	return { name: a.name, content: '', size: a.size, mimeType: a.mimeType ?? '' };
}

/** UI-145: the files of a paste (a copied image or file); empty for a text paste. */
function filesOfClipboard(data: DataTransfer | null): File[] {
	if (!data) {
		return [];
	}
	const files: File[] = [];
	for (const item of Array.from(data.items ?? [])) {
		if (item.kind === 'file') {
			const file = item.getAsFile();
			if (file) {
				files.push(file);
			}
		}
	}
	return files.length ? files : Array.from(data.files ?? []);
}

/**
 * UI-145: an image as the model gets it: PNG / JPEG / GIF / WebP up to MODEL_IMAGE_MAX_SIDE pixels and
 * MODEL_IMAGE_MAX_BASE64 characters are sent as they are; others are drawn into a canvas (scaled down) and sent as PNG,
 * or JPEG when the PNG is still too large. Undefined when the image cannot be read.
 */
async function imageForModel(name: string, mimeType: string, base64: string, maxSide = MODEL_IMAGE_MAX_SIDE, maxBase64 = MODEL_IMAGE_MAX_BASE64): Promise<IAgentImage | undefined> {
	return (await openPicture(name, mimeType, base64)).forModel({ maxSide, maxBase64 })?.image;
}

/** UI-129: the codicon shown on an attachment chip, from the file type. */
function attachmentIcon(attach: IAttachment): string {
	if (attach.isAudio) {
		return 'unmute';
	}
	const ext = attach.name.includes('.') ? attach.name.slice(attach.name.lastIndexOf('.') + 1).toLowerCase() : '';
	if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico', 'mp4', 'mov', 'webm'].includes(ext)) {
		return 'file-media';
	}
	if (ext === 'pdf') {
		return 'file-pdf';
	}
	if (['zip', 'gz', 'tgz', 'tar', '7z', 'rar'].includes(ext)) {
		return 'file-zip';
	}
	if (['ts', 'js', 'mjs', 'py', 'json', 'html', 'css', 'sh', 'java', 'c', 'cpp', 'go', 'rs', 'yaml', 'yml', 'xml'].includes(ext)) {
		return 'file-code';
	}
	return 'file';
}

function formatAttachmentSize(bytes: number): string {
	if (bytes < 1024) {
		return `${bytes} B`;
	}
	if (bytes < 1024 * 1024) {
		return `${(bytes / 1024).toFixed(1)} KB`;
	}
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Returns the descendants of `root` (in document order) that satisfy `predicate`. */
function findDescendants(root: Element, predicate: (el: Element) => boolean): Element[] {
	const result: Element[] = [];
	const visit = (parent: Element) => {
		for (const child of Array.from(parent.children)) {
			if (predicate(child)) {
				result.push(child);
			}
			visit(child);
		}
	};
	visit(root);
	return result;
}

function getColorForName(name: string | undefined): string {
	if (!name) { return '#38bdf8'; }
	const MODERN_PALETTE = [
		'#38bdf8', // Light Blue
		'#a78bfa', // Purple/Violet
		'#f472b6', // Pink
		'#34d399', // Emerald/Green
		'#fbbf24', // Amber/Yellow
		'#fb923c', // Orange
		'#2dd4bf', // Teal
		'#f87171', // Red
		'#818cf8', // Indigo
		'#c084fc', // Fuchsia
		'#22d3ee', // Cyan
		'#eab308'  // Yellow-gold
	];
	let hash = 0;
	const str = String(name).trim();
	for (let i = 0; i < str.length; i++) {
		hash = str.charCodeAt(i) + ((hash << 5) - hash);
	}
	const index = Math.abs(hash) % MODERN_PALETTE.length;
	return MODERN_PALETTE[index];
}

function hexToRgba(hex: string | undefined, alpha: number): string {
	if (!hex) {
		return `rgba(56, 189, 248, ${alpha})`;
	}
	let r = 0, g = 0, b = 0;
	if (hex.length === 4) {
		r = parseInt(hex[1] + hex[1], 16);
		g = parseInt(hex[2] + hex[2], 16);
		b = parseInt(hex[3] + hex[3], 16);
	} else if (hex.length === 7) {
		r = parseInt(hex.substring(1, 3), 16);
		g = parseInt(hex.substring(3, 5), 16);
		b = parseInt(hex.substring(5, 7), 16);
	}
	return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function getTypeColorInfo(typeStr: string | undefined): { text: string; bg: string; border: string } {
	const typeLower = (typeStr || 'task').toLowerCase().trim();
	const typeColors: { [key: string]: { text: string; bg: string; border: string } } = {
		workspace: { text: '#38bdf8', bg: 'rgba(56, 189, 248, 0.14)', border: 'rgba(56, 189, 248, 0.3)' },
		job: { text: '#fbbf24', bg: 'rgba(251, 191, 36, 0.14)', border: 'rgba(251, 191, 36, 0.3)' },
		task: { text: '#a78bfa', bg: 'rgba(167, 139, 250, 0.14)', border: 'rgba(167, 139, 250, 0.3)' },
		project: { text: '#60a5fa', bg: 'rgba(96, 165, 250, 0.14)', border: 'rgba(96, 165, 250, 0.3)' },
		workflow: { text: '#2dd4bf', bg: 'rgba(45, 212, 191, 0.14)', border: 'rgba(45, 212, 191, 0.3)' },
		case: { text: '#a3e635', bg: 'rgba(163, 230, 53, 0.14)', border: 'rgba(163, 230, 53, 0.3)' },
		issue: { text: '#f87171', bg: 'rgba(248, 113, 113, 0.14)', border: 'rgba(248, 113, 113, 0.3)' },
		analysis: { text: '#34d399', bg: 'rgba(52, 211, 153, 0.14)', border: 'rgba(52, 211, 153, 0.3)' },
		note: { text: '#2dd4bf', bg: 'rgba(45, 212, 191, 0.14)', border: 'rgba(45, 212, 191, 0.3)' },
		resume: { text: '#34d399', bg: 'rgba(52, 211, 153, 0.14)', border: 'rgba(52, 211, 153, 0.3)' }
	};

	if (typeColors[typeLower]) {
		return typeColors[typeLower];
	}

	const baseColor = getColorForName(typeLower);
	return {
		text: baseColor,
		bg: hexToRgba(baseColor, 0.14),
		border: hexToRgba(baseColor, 0.3)
	};
}

const STORAGE_KEY_CREDENTIAL_ID = 'anyagent.centeredChat.activeCredentialId';

/** CI-140: the provider of an Agent Central model call (CI-160: also of the call that summarizes the chat). */
/** UI-185: in an answer's set of opened blocks (UI-162): its tool steps are open. */
const STEPS_OPEN = -1;

function chatLoopProvider(providerId: string, modelId: string, apiKey: string, customUrl?: string): IAgentLoopProvider {
	const sanitizedModel = modelId.replace(/[\u2013\u2014\u2015\u2212\uFF0D]/g, '-').trim();
	const model = sanitizedModel || resolveDefaultModelId(providerId, fallbackModelFor(providerId));
	const baseUrl = providerId === 'anthropic' || providerId === 'gemini'
		? undefined
		: (customUrl || (isOpenAICompatibleProvider(providerId) ? getDefaultBaseUrl(providerId) : undefined));
	return { providerId, model, apiKey, baseUrl };
}

/** UI-201: the model and workspace of a chat for the website; CI-273: which level of the model each Thinking level uses. */
interface IWebChatSettingsState {
	readonly model?: { credential_id: string; model_id: string };
	readonly workspace: string | null;
	readonly thinking_hints?: Partial<Record<AgentCentralThinking, string>>;
}

const STORAGE_KEY_MODEL_ID = 'anyagent.centeredChat.activeModelId';
const STORAGE_KEY_ACTIVE_SESSION = 'anyagent.centeredChat.activeSessionId.v1';
/** How long a small confirmation stays above the chat input (UI-120). */
const CENTERED_CHAT_NOTICE_MS = 2500;
/** The Send button becomes Stop at the earliest so long after it was pressed. */
const STOP_SHOWN_AFTER_MS = 800;
/** Longest voice recording; it stops by itself at this length (UI-121). */
const MAX_RECORDING_SECONDS = 300;
const MIC_TITLE = 'Record voice message';

/** `m:ss` of a recording time. */
function formatRecordingTime(seconds: number): string {
	const s = Math.max(0, Math.floor(seconds));
	return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** A finished voice recording, kept until its text is in the input so it can be transcribed again (UI-121). */
interface IVoiceRecording {
	readonly blob: Blob;
	readonly url: string;
	readonly duration: number;
	/** The field the text goes into (the chat input, or a field that had the focus when recording started). */
	readonly targetEl: HTMLInputElement | HTMLTextAreaElement | undefined;
	/** True once the recording is in the attachments as a Voice Note. */
	attached: boolean;
	/** Text inserted by an earlier, partly failed try; a retry replaces it instead of adding the text twice. */
	inserted?: { readonly el: HTMLInputElement | HTMLTextAreaElement; readonly start: number; readonly text: string };
}

/**
 * CI-147: the conversations are shared by every Agent Central (the centered one and the one in the side bar): one list
 * in memory, saved to the same storage; a change in one is shown by the other.
 */
let sharedSessions: AgentCentralSessionStore<IChatSessionRecord> | undefined;
/**
 * DEMOW-0159 (items 3 and 4): the conversation of the Agent Central inside a Reader card, by the card's key. A Reader
 * card opens a NEW, empty conversation of its own (the earlier conversations stay in History and can be opened there
 * again); when the card is drawn anew (a Read aloud, a note made, another file, another tab and back) the SAME
 * conversation is opened again, so a chat under way never disappears. The floating panel and the side bar view are not
 * in this table and keep their own behaviour.
 */
const readerChatSessions = new Map<string, string>();
/**
 * CI-240 (ANYAG-1000): the one list of this window's chats, kept in step with the saved list every window of the account
 * writes (see agentCentralSessionSync.ts: a save merges, another window's save is merged in, deletes are remembered).
 */
function sessionStoreFor(storageService: IStorageService): AgentCentralSessionStore<IChatSessionRecord> {
	sharedSessions ??= new AgentCentralSessionStore<IChatSessionRecord>(profileSessionStorage(storageService, base => accountStorageKey(base, storageService)));
	return sharedSessions;
}
/** UI-156: the chats an Agent Central on this computer is answering in now (the website does not send into them meanwhile). */
const desktopAnsweringSessions = new Set<string>();
/** CI-223: the chats a message from AnyAgent Web is being answered in (by any Agent Central of this window). */
const webAnsweringSessions = new Set<string>();
/** CI-223: the replies to AnyAgent Web being written, shared by every Agent Central of this window (the side bar shows them too). */
const sharedWebReplies = new Map<string, IWebReply>();
/** CI-223: a reply to AnyAgent Web started or ended in chat <id> (every Agent Central showing that chat draws it again). */
const onWebReplyChanged = new Emitter<string>();
/** CI-223: how to stop the running answer of each chat (a web reply or a desktop answer): the website's Stop uses it. */
const answerStoppers = new Map<string, () => void>();
/** UI-212: what Try again needs, by the id of the failed answer (the newest ones; every window part shares it). */
const tryAgainOf = new LRUCache<string, ITryAgain>(20);
/** CI-223: the computer's message when the user sends while it answers a message from AnyAgent Web in the same chat. */
/** CI-282: for a call nobody can be asked about. */
const NOT_IN_A_WORKSPACE = 'Not run: this place is outside all of the user\'s workspaces, and nobody can be asked here. Use a ticket or folder of an open workspace.';
const WEB_ANSWER_RUNNING_TEXT = 'This chat is answering a message from AnyAgent Web. Send yours when that answer is done (or press Stop on it).';
/** AI-07: the same for an answer that the other Agent Central of this window (the side bar or the floating one) is writing. */
const DESKTOP_ANSWER_RUNNING_TEXT = 'This chat is still being answered. Send your message when that answer is done.';

/**
 * AI-07: where the message of a running answer was sent from. The work of an answer goes on for minutes, and the user opens
 * other tabs and chats meanwhile: its folders and what it may read there must not follow him.
 */
interface IAskedFrom {
	readonly focus: IChatTicketFocus | undefined;
	readonly entityUri: string | undefined;
	readonly workspaceCode: string | undefined;
}

/** ANYAG-0573: the reply being written on this computer for a message sent from AnyAgent Web. */
interface IWebReply {
	readonly messageId: string;
	text: string;
	done: boolean;
	readonly progress: AgentCentralProgress;
	readonly fullTexts: IChatFullText[];
	/** CI-223: "Model (PROVIDER)" of the answer (the computer's bubble shows it while it runs) */
	readonly badge: string;
	/** CI-223: stops the answer (the Stop button of its bubble on the computer); no time-out of its own any more */
	readonly cts: CancellationTokenSource;
	/** CI-223: where its permission requests show on the computer (inside its bubble when the chat is shown) */
	readonly permissionHost: HTMLElement;
	/** UI-208: the answer's timeline so far */
	readonly intent: () => IIntentTimeline | undefined;
	/** UI-223: the job of the answer (Standard and Deep) */
	readonly job: () => CentralAnswerJob | undefined;
	/** CI-223: redraws its bubble on the computer (set while the chat is shown) */
	onProgress?: () => void;
}
/** CI-240: `external`: chats changed by another window (merged in from storage) */
const onDidChangeSharedSessions = new Emitter<{ readonly from: object; readonly sessionId?: string; readonly external?: boolean }>();

export interface IChatMessageRecord {
	/** ANYAG-0573: messages of AnyAgent Web conversations carry an id (the website polls by it) */
	id?: string;
	role: 'user' | 'assistant';
	content: string;
	timestamp: string;
	modelBadge?: string;
	locatorTag?: string;
	/** CI-162: the memory writes of this answer ("Memory updated: <name>" with View / Undo; the old text is kept for Undo) */
	memoryChanges?: IMemoryChange[];
	/** CI-162: the earlier chats anyagent_search_chat_history found in this answer (each can be opened) */
	foundChats?: IFoundChat[];
	/** UI-154: the steps of this answer (summary line + step rows, shown collapsed above the saved answer) */
	progress?: IAgentProgressRecord;
	/** CI-175: the texts shown shortened in this answer's tool blocks, with their complete originals (Copy copies them in full) */
	fullTexts?: IChatFullText[];
	/** UI-167: the images the user sent with this message (files in the chat's image folder, see agentCentralChatImages) */
	images?: IChatImageRecord[];
	/** UI-188: how the AI worked on this answer: the items it understood, their order and the steps per item */
	intent?: IIntentTimeline;
	/** AI-07: the job of this answer: all of it is in its file beside the pictures of the chat (agentCentralJobFile.ts) */
	job?: IJobRecord;
	/** CI-283: a message of the user: what he typed himself (without filled-in texts, the context, files); none in older chats */
	typed?: string;
	/** UI-212: the answer ended because its model could not be reached: it has Try again (while it is the last message) */
	tryAgain?: TryAgainMark;
	/** CI-339: what the user said while this answer was made (each stands in the text where the AI got it) */
	said?: readonly ISaidWhileWorking[];
}

/** CI-162: an earlier chat found by the chat history search, shown under the answer. */
export interface IFoundChat {
	readonly id: string;
	readonly title: string;
	readonly date: string;
}

/** CI-162: what one answer collects besides its text (saved with the answer). */
/** CI-202 / CI-216: where an Agent Central answer asks the user (desktop answers only). */
interface ICentralAsk {
	/** AI-07: the tasks of an answer can ask at the same time: one question after the other. */
	readonly queue: AskQueue;
	readonly host: HTMLElement;
	readonly sessionId: string;
	readonly onToken: (t: string) => void;
	/** CI-216: the AI's reason for the call (its step_why). */
	readonly why?: string;
	/** UI-210: asks for the AI's own sentence of a request that is shown now. */
	readonly sayWhy?: (request: IPermissionRequest, token: CancellationToken) => void;
	/** CI-216: a short note for the call's step row. */
	readonly onNote?: (note: string) => void;
	/** CI-216: a read outside the project the user allowed (listed at the end of the answer). */
	readonly onOutside?: (request: IPermissionRequest, alone?: boolean) => void;
	/** CI-284: AnyAgent decided a request nobody answered in time. */
	readonly onAlone?: (request: IPermissionRequest, a: IPermissionAnswer) => void;
	/** CI-216: a request of this answer waits (true) / was answered (false). */
	readonly onWait?: (waiting: boolean) => void;
	/** CI-217: the result left protected items out (the key of the call, for the step's "Allow access…"). */
	readonly onLeftOut?: (key: string) => void;
	/** CI-264: the user was asked about a protected location for this call. */
	readonly onProtected?: () => void;
	/** CI-217: gives the AI of this call its new result when the user ran it again; false: its conversation is over. */
	readonly ranAgain?: (exchange: IAgentToolExchange) => boolean;
	/** CI-246: the call was not run: who or what stopped it (for its step row). */
	readonly onNotRun?: (notRun: INotRun | undefined) => void;
	/** CI-251: the files and commits the call made. */
	readonly onMade?: (made: { readonly changedFiles?: readonly string[]; readonly overwritten?: readonly string[]; readonly overwrittenBeside?: readonly string[]; readonly gone?: readonly string[]; readonly commits?: readonly ICommitMade[]; readonly commandFailed?: true }) => void;
}

/** AI-07: what the tasks of an answer share, and the one a call is made for. */
interface ICentralCaller {
	readonly worker: string;
	/** ICodingToolContext.reader: what a conversation of an earlier answer read is not known any more. */
	readonly reader: string;
	readonly files: SharedFiles;
	readonly asks: AskQueue;
	/** CI-264: whether a call that ended touched something protected; texts that repeat it are masked from then on. */
	readonly judge: (call: IRunLogCall) => Promise<boolean>;
	readonly protection: AnswerProtection;
	/** CI-310: the tools of the user's MCP servers in this answer. */
	readonly mcp?: IMcpToolSet;
	/** CI-210: the skills the user picked for this chat. */
	readonly skills?: ISkillSet;
}

interface IAnswerExtras {
	/** AI-07: the id the answer is saved with (its job is in a file of that name). */
	readonly answerId: string;
	/** AI-07: the job of this answer (Standard and Deep), from the moment it begins. */
	job?: CentralAnswerJob;
	readonly memoryChanges: IMemoryChange[];
	readonly foundChats: IFoundChat[];
	/** CI-175: the texts shown shortened in the tool blocks, with their complete originals */
	readonly fullTexts: IChatFullText[];
	/** CI-172: the fake-claim guard of this answer (its finishAnswer gives the answer as shown and saved) */
	readonly claimGuard?: AgentCentralClaimGuard;
	/** CI-202: where this answer shows a permission request while it waits for the user (desktop answers only) */
	readonly permissionHost?: HTMLElement;
	/** CI-203 (D4): the user's own message this answer answers (deleting a ticket they did not ask to delete asks first) */
	readonly userWords?: string;
	/** UI-210: the model that writes the AI's sentence of a permission request */
	wordsProvider?: IAgentLoopProvider;
	/** UI-188: the plan of this answer and its timeline (saved with the answer) */
	intent?: IIntentTimeline;
	/** UI-188: called when the timeline or the job changed (the answer draws it again) */
	readonly onIntent?: () => void;
	/** CI-216: the reads outside the project the user allowed in this answer (listed at its end) */
	outsideReads?: string[];
	/** CI-284: what was decided in this answer when nobody answered a request (listed at its end) */
	decidedAlone?: string[];
	/** CI-216: a permission request of this answer waits / was answered (the steps and AnyAgent Web say so) */
	onPermissionWait?: (waiting: boolean) => void;
	/** UI-212: the calls of this answer that ran, with their results (Try again goes on from them); first those of the answer it tries again */
	readonly done: IAgentToolExchange[];
	/** CI-339: what the user said while this answer was made, in the order the AI got it */
	readonly said?: ISaidWhileWorking[];
	/** UI-212: the actions of the answer this one tries again (none is done twice) */
	readonly doneBefore?: DoneActions;
}

/** AI-07: "old": Agent Central answers without the agent engine (test builds only). */
const ANYAGENT_AUTOTEST_AGENT_ENGINE_ENV = 'ANYAGENT_AUTOTEST_AGENT_ENGINE';

/** The plan of an answer as the website and older versions read it. */
function timelineOf(extras: Pick<IAnswerExtras, 'job' | 'intent'>): IIntentTimeline | undefined {
	return extras.job?.timeline ?? extras.intent;
}

/** What a saved answer keeps of how the AI worked on it. */
function planOf(extras: Pick<IAnswerExtras, 'job' | 'intent'>): Pick<IChatMessageRecord, 'job' | 'intent'> {
	const intent = timelineOf(extras);
	return { ...(extras.job ? { job: extras.job.record } : {}), ...(intent ? { intent: structuredClone(intent) } : {}) };
}

/** UI-212: an answer that tries an earlier one again. */
interface IAnswerAgain extends ITryAgain {
	/** The place of its question in the chat. */
	readonly question: number;
	/** The failed answer the new one takes the place of; undefined: that one stays (its tools ran). */
	readonly replaces?: IChatMessageRecord;
	/** CI-339: what the user said while the failed answer was made. */
	readonly said: readonly ISaidWhileWorking[];
}

/** CI-339: the question of an answer, with what the user said while the one it tries again was made. */
function questionWithSaid(prompt: string, again: IAnswerAgain | undefined): string {
	return withAddedWords(prompt, again?.said.map(s => s.text) ?? []);
}

export interface IChatSessionRecord {
	id: string;
	/** The automatic title (from the first message). */
	title: string;
	/** UI-132: the name the user gave the chat; shown instead of {@link title}, which never overwrites it. */
	customTitle?: string;
	/** CI-218: tool groups this chat asked for or used (sent again in its next answers; toolSlim.ts). */
	toolGroups?: string[];
	createdAt: number;
	updatedAt: number;
	workspaceId?: string;
	ticketId?: string;
	/** ANYAG-0573: 'web' = the conversation was started on AnyAgent Web (CI-223: answered like any other chat) */
	source?: 'web';
	messages: IChatMessageRecord[];
	/** CI-160: the summary of the earlier messages the AI gets instead of them (the messages stay; see agentCentralCompression) */
	summary?: IChatSummary;
	/** CI-160: the last compression that failed (shown in the chat with its original error) */
	summaryFailure?: IChatSummaryFailure;
	/** CI-222: where this chat's memories go (base location, its own folder's name, its places, what is disconnected) */
	memory?: IChatMemorySettings;
	/** UI-196: the Thinking level of this chat (unset: the level chosen last) */
	thinking?: AgentCentralThinking;
	/** UI-201: the model of this chat (unset: the one chosen last in the model picker) */
	model?: IChatModelChoice;
	/** UI-201: the workspace this chat is about: a code, '' for None; unset: it follows the ticket in focus */
	workspaceChoice?: string;
	/** CI-210: the skills the user picked for this chat (`skillRef`); a new chat has none */
	skills?: string[];
	/** CI-240: when the chat was last changed in any window (the later change wins its settings; messages are merged) */
	changedAt?: number;
}

/** An object entry of a generic field option list. */
interface IContextOptionObject {
	value?: string;
	id?: string;
	name?: string;
	label?: string;
	title?: string;
}

/** An entry of a generic field option list: a plain value or an option object. */
type ContextOption = IContextOptionObject | string | number | boolean | null | undefined;

/** A node of the field hierarchy tree passed in by the entity / template editors. */
export interface IContextHierarchyNode {
	path: string;
	label: string;
	fieldType?: string;
	currentValue?: string;
	preInjectedPrompt?: string;
	/** Field-type specific: status/priority names, agent objects, ticket objects or generic {@link ContextOption}s. */
	options?: unknown[];
	children?: IContextHierarchyNode[];
}

/** Context passed to {@link CenteredChatWidget.show} / {@link CenteredChatWidget.toggle}. */
export interface ICenteredChatOpenContext {
	prompt?: string;
	workspaceId?: string;
	ticketId?: string;
	field?: string;
	label?: string;
	fieldType?: string;
	currentValue?: string;
	preInjectedPrompt?: string;
	options?: unknown[];
	hierarchyTree?: IContextHierarchyNode[];
	entityUri?: string;
	autoSend?: boolean;
}

export interface IContextLocator {
	workspaceId?: string;
	ticketId?: string;
	field?: string;
	label?: string;
	fieldType?: string;
	currentValue?: string;
	preInjectedPrompt?: string;
	/** Field-type specific, see {@link IContextHierarchyNode.options}. */
	options?: unknown[];
	interactiveModifiedValue?: string;
	hierarchyTree?: IContextHierarchyNode[];
	entityUri?: string;
}

export class CenteredChatWidget extends Disposable {

	private element: HTMLElement | undefined;
	private messagesContainer: HTMLElement | undefined;
	/** UI-182: "Signing in…" / "Not signed in" / "Signed in as" over the body until the account is confirmed */
	private identityPlaceholderEl: HTMLElement | undefined;
	private identityPlaceholderKey: AgentCentralPlaceholder = '';
	/** UI-182: the open context of a show() made before the account was confirmed (used once its chats are loaded) */
	private pendingOpenContext: ICenteredChatOpenContext | undefined;
	/** UI-182: the chat of the confirmed account is on screen (false: not rendered yet, or hidden by the placeholder) */
	private chatRendered = false;
	/** UI-42 / UI-182: identity state last seen, to show "Signed in as <email>" on resolving -> signed in */
	private lastIdentityState: AnyAgentIdentityState | undefined;
	private readonly signedInHold = this._register(new SignedInSuccessHold());
	private inputField: HTMLTextAreaElement | undefined;
	/** CI-283: what the program put into the input for the message that is written now: the user did not type it. */
	private filledIn: string[] = [];
	private attachmentsContainer: HTMLElement | undefined;
	private micBtn: HTMLElement | undefined;
	private recordingIndicator: HTMLElement | undefined;
	private recordingTimeSpan: HTMLElement | undefined;
	private sendBtn: HTMLButtonElement | undefined;

	// Track last active editable input element and cursor position for STT dictation
	private lastActiveEditableElement: HTMLInputElement | HTMLTextAreaElement | null = null;
	private lastSelectionStart: number = 0;
	private lastSelectionEnd: number = 0;

	private recordLastActiveEditable(el: HTMLInputElement | HTMLTextAreaElement): void {
		this.lastActiveEditableElement = el;
		this.lastSelectionStart = typeof el.selectionStart === 'number' ? el.selectionStart : el.value.length;
		this.lastSelectionEnd = typeof el.selectionEnd === 'number' ? el.selectionEnd : el.value.length;
	}

	// Session Management
	private get sessions(): IChatSessionRecord[] { return sessionStoreFor(this.storageService).sessions; }
	private set sessions(value: IChatSessionRecord[]) { sessionStoreFor(this.storageService).sessions = value; }

	// CI-147: Agent Central in the side bar (docked in a view instead of floating over the window)
	private dockedHost: HTMLElement | undefined;
	private focusTracker: AgentFocusTracker | undefined;
	/** CI-218: the focus of the message being answered (its view; whether a ticket is in focus). */
	private sendToolFocus: { readonly view?: AgentFocusView; readonly ticket: boolean } | undefined;
	private focusChipsContainer: HTMLElement | undefined;
	/** The tab / selection sent with the message being answered (its system prompt section). */
	private pendingFocusPrompt = '';
	private currentSessionId: string = '';
	/** ANYAG-0573: the reply being written for each AnyAgent Web conversation (by session id) */
	private readonly webReplies = sharedWebReplies;
	/** CI-223: the side bar and the popup both show the running reply (and its permission requests) of a chat on screen */
	readonly webReplyWatch = this._register(onWebReplyChanged.event(id => this.refreshIfShowing(id)));
	/**
	 * DEMOW-0159 (items 3 and 4): set when this Agent Central lives inside a Reader card (attachDockedForReader): the
	 * key of that card. Then the card starts its own NEW conversation and a card that opens does NOT take the focus.
	 */
	private readerKey: string | undefined;
	/**
	 * DEMOW-0159 (the chat understands the material): what a Reader card gives this chat about the file it shows (the
	 * label of the chip and the material of the next question). Undefined in every other Agent Central: the side bar, the
	 * floating panel and a chat from AnyAgent Web send no material and look as before.
	 */
	private readerMaterial: IReaderMaterialProvider | undefined;
	/** DEMOW-0159: false after the user pressed the cross of the material chip (it comes back when the card opens again). */
	private readerMaterialOn = true;
	/**
	 * DEMOW-0159: the material of the answer running now, by chat (its reader_material tool reads the file with it).
	 * DEMOW-0163: every answer with a chat session binds its material here when it begins - the material itself when the
	 * file could be read, `undefined` when it could not (no file open, the material turned off, a read that failed) - so
	 * a tool call of that answer always reads the material bound to THIS answer, also with two Reader cards open at once.
	 */
	private readonly answerMaterial = new Map<string, IReaderMaterialSend | undefined>();
	/** DEMOW-0159: the last material of this chat; DEMOW-0163: only the fallback of a call that has no answer at all. */
	private lastMaterial: IReaderMaterialSend | undefined;
	/** DEMOW-0162: the material notices already written per chat session: the one sentence is written in the first answer of the session that shows it, not again in every answer. deleteSession clears it with the chat. */
	private readonly materialNoticeShown = new Map<string, Set<string>>();
	private historyDropdown: HTMLElement | undefined;
	/** UI-127: the header's History button (shows "open" while the dropdown is open) */
	private historyBtn: HTMLElement | undefined;
	private inlineNotice: HTMLElement | undefined;
	/** UI-121: a voice recording that could not be (fully) transcribed, with Retry; stays until dismissed or retried. */
	private voiceNotice: HTMLElement | undefined;
	private readonly voiceNoticeDisposables = this._register(new DisposableStore());
	private readonly inlineNoticeTimer = this._register(new MutableDisposable());
	private isHistoryOpen = false;
	/** UI-132: the current chat's name in the header (click to rename) */
	private chatNameBtn: HTMLButtonElement | undefined;
	private chatNameText: HTMLElement | undefined;
	/**
	 * UI-131: where the messages were scrolled while on screen. A hidden view (another side bar tab, the side bar
	 * closed) loses its scroll position; when it shows again it goes back here, or to the latest message.
	 */
	private messagesScroll: { top: number; atBottom: boolean } | undefined;
	/** CI-162: the Memory panel of this Agent Central (the chat's "Memory updated" lines open it with View) */
	private memoryPanel: AgentMemoryPanel | undefined;
	/** CI-222: the "Memory: <where>" chip under the input */
	private memoryChip: AgentMemoryChip | undefined;
	/** UI-201: the "Workspace: <code>" chip (the workspace this chat is about) */
	private workspaceChip: AgentWorkspaceChip | undefined;
	/** CI-222: where each chat's memory goes (also for AnyAgent Web) */
	private readonly chatMemory: ChatMemoryController;

	// Scoped Disposables to prevent any memory leaks
	private readonly viewDisposables = this._register(new DisposableStore());
	private readonly modelListDisposables = this._register(new DisposableStore());
	private readonly attachmentDisposables = this._register(new DisposableStore());
	private readonly messageDisposables = this._register(new DisposableStore());
	private readonly historyDisposables = this._register(new DisposableStore());

	// Provider & Searchable Model Picker UI elements
	private providerSelect: HTMLSelectElement | undefined;
	private modelPickerBtn: HTMLElement | undefined;
	private modelPickerLabel: HTMLElement | undefined;
	/** UI-196: the "Thinking" control next to the model picker */
	private thinkingControl: IThinkingControl | undefined;
	private modelDropdown: HTMLElement | undefined;
	/** CI-193: the switch "Choose the model automatically by task" in the model list */
	private autoModelControl: IAutoModelControl | undefined;
	private modelSearchInput: HTMLInputElement | undefined;
	private modelListContainer: HTMLElement | undefined;

	private isModelDropdownOpen = false;

	// Active selection state
	private availableCredentials: IAgentCredential[] = [];
	private activeCredentialId: string = '';
	private activeModelId: string = '';

	// Context Target Locator (Breadcrumb tag + Interactive Modifier above chat input)
	private activeContextLocator: IContextLocator | null = null;
	/** CI-53: the ticket this conversation is about; kept for follow-up messages (the context box is cleared after a send). */
	private ticketFocus: IChatTicketFocus | undefined;
	private ticketFocusEntityUri: string | undefined;
	/** AI-07: of the running answers of this Agent Central, by chat (a web answer has none: it takes nothing from this window). */
	private readonly askedFromOf = new Map<string, IAskedFrom>();
	/** AI-07: the answer being written here; `show` puts its bubble into the chat that is drawn anew. */
	private runningAnswer: { readonly sessionId: string; readonly answerId: string; readonly takesWords: boolean; asksUser(): boolean; show(messages: HTMLElement): void } | undefined;
	private contextLocatorContainer: HTMLElement | undefined;
	/** CI-210: one chip per skill picked for the chat on screen */
	private skillChips: HTMLElement | undefined;
	private attachButton: HTMLElement | undefined;

	// Active Streaming state
	private isStreaming = false;
	/** UI-122: set the moment Send is pressed, before the model call starts (credentials, focus, system prompt are awaited first). */
	private isSending = false;
	private sentAt = 0;
	private readonly stopShown = this._register(new MutableDisposable());
	private activeCts: CancellationTokenSource | null = null;
	/** For requests to a model, through the main process (no CORS there). AI-37: the reply comes while it is written. */
	private readonly modelRequests: ILlmTransport;

	private activeAttachments: IAttachment[] = [];
	/** UI-162: the long blocks (by their place in the answer) the user opened with "Show all N lines", per answer */
	private readonly expandedBlocks = new WeakMap<IChatMessageRecord, Set<number>>();
	/** UI-163: the enlarged image shown over the window (Esc, the backdrop or Close closes it) */
	private imageViewer: { readonly element: HTMLElement; readonly close: () => void } | undefined;
	private readonly imageViewerClose = this._register(new MutableDisposable());
	/** UI-167: the URLs of the kept images shown (by "<chat id>/<file>"), freed when the chat is deleted or this closes. */
	private readonly chatImageUrls = new Map<string, Promise<string | undefined>>();
	/** UI-145: numbers the pasted images ("Pasted image 1.png", ...). */
	private pastedImageCount = 0;
	/** UI-145: dragenter / dragleave of files over the chat (the drop highlight shows while it is above 0). */
	private fileDragDepth = 0;
	private isDragging = false;
	private dragStartX = 0;
	private dragStartY = 0;
	private elementStartX = 0;
	private elementStartY = 0;

	// Media recording fields
	private mediaRecorder: MediaRecorder | undefined = undefined;
	private audioChunks: Blob[] = [];
	private recordingTimer: number | undefined = undefined;
	private recordingSeconds = 0;
	private isRecording = false;
	private isTranscribing = false;

	// Keep track of the last position and size in memory so it doesn't reset on toggle
	private static lastPosition: { top: number; left: number } | undefined = undefined;
	private static lastSize: { width: number; height: number } | undefined = undefined;

	private isZenMode = false;
	private readonly ticketDataEngine: TicketDataEngine;
	/** CI-208: reads the ticket sources of copy values */
	private copySourceReader: TicketCopySourceReader | undefined;
	/** CI-208: the files the AI read in each chat (by chat id) */
	private readonly copyReadFiles = new Map<string, Set<string>>();

	constructor(
		@IWorkbenchLayoutService private readonly layoutService: IWorkbenchLayoutService,
		@IAgentCredentialService private readonly agentCredentialService: IAgentCredentialService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@INotificationService private readonly notificationService: INotificationService,
		@IStorageService private readonly storageService: IStorageService,
		@IMainProcessService private readonly mainProcessService: IMainProcessService,
		@ILanguageModelToolsService private readonly languageModelToolsService: ILanguageModelToolsService,
		@IClipboardService private readonly clipboardService: IClipboardService,
		@IVoiceModelService private readonly voiceModelService: IVoiceModelService,
		@IWorkspacesExplorerService private readonly workspacesExplorerService: IWorkspacesExplorerService,
		@IFileDialogService private readonly fileDialogService: IFileDialogService,
		@IFileService private readonly fileService: IFileService,
		@IUserDataProfileService private readonly userDataProfileService: IUserDataProfileService,
		@ISelectionTicketService private readonly selectionTicketService: ISelectionTicketService,
		@IAnyAgentIdentityService private readonly identityService: IAnyAgentIdentityService,
		@ICommandService private readonly commandService: ICommandService,
		@IKeybindingService private readonly keybindingService: IKeybindingService
	) {
		super();
		this.ticketDataEngine = this.instantiationService.createInstance(TicketDataEngine);
		// CI-222: the memory location of each chat (kept with the chat)
		const memoryService = this.instantiationService.invokeFunction(a => a.get(IAgentMemoryService));
		this.chatMemory = new ChatMemoryController(memoryService, {
			session: id => { this.ensureSessionsLoaded(); return this.sessions.find(x => x.id === id); },
			linkedWorkspace: id => this.linkedWorkspaceOf(id),
			save: id => { if (this.sessions.some(x => x.id === id && hasChatMessages(x))) { this.saveSessions(this.sessions, id); } }
		});
		this._register(memoryService.onDidChange(() => { void this.memoryChip?.refresh(); }));

		// UI-182: the chats are shown only once the account is confirmed (never the last window's account meanwhile)
		this.lastIdentityState = this.identityService.identityState;
		this._register(this.identityService.onDidChangeIdentity(e => {
			const previous = this.lastIdentityState;
			this.lastIdentityState = e.state;
			if (e.state !== 'signedIn') {
				this.signedInHold.cancel();
			} else if (shouldShowSignedInSuccess(previous, e.state, this.identityPlaceholderKey === 'resolving' && !!this.identityPlaceholderEl?.isConnected)) {
				this.signedInHold.start(() => this.syncAccessGate());
			}
			this.syncAccessGate();
		}));

		this.modelRequests = modelTransport(this.mainProcessService.getChannel('request'), otherWindows());

		// Listen to credential changes to update provider/model options dynamically
		this._register(this.agentCredentialService.onDidChangeCredentials(() => {
			this.loadCredentialsAndModels();
		}));

		// UI-167: the image URLs made for the kept images are freed when this Agent Central goes away
		this._register(toDisposable(() => this.forgetChatImageUrls()));

		// CI-147: the other Agent Central changed a conversation: show it when it is the one on screen
		this._register(onDidChangeSharedSessions.event(e => {
			if (e.external) {
				// AI-07: the answer of a chat that another window deleted stops like one of a chat deleted here
				answerStoppers.forEach((stop, id) => { if (!this.sessions.some(x => x.id === id)) { stop(); } });
			}
			if (e.external && this.element && this.chatRendered && !this.isStreaming && !this.sessions.some(x => x.id === this.currentSessionId)) {
				// CI-240: the chat on screen was deleted in another window: open the chat used last (or a new one)
				this.renderSessionMessages(this.getOrCreateCurrentSession());
			}
			if (e.external && this.element) {
				// CI-240: another window (or the website) may have changed the model of the chat on screen: the picker shows it
				this.showChatModel();
			}
			if (e.from !== this && this.element) {
				// UI-132: a chat renamed in another Agent Central shows its new name here too
				this.updateChatName();
			}
			if (e.from !== this && this.element && !this.isStreaming) {
				const session = this.sessions.find(x => x.id === (e.sessionId ?? this.currentSessionId));
				if (session && session.id === this.currentSessionId) {
					this.renderSessionMessages(session, true);
				}
				if (this.isHistoryOpen) {
					this.renderHistoryList(true);
				}
			}
		}));

		// CI-240: another window saved the chats: they are merged into this window's (and shown)
		// (each Agent Central of the window listens; the first one merges, the others find nothing new)
		const sessionStore = sessionStoreFor(this.storageService);
		this._register(syncWithOtherWindows(this.storageService, base => accountStorageKey(base, this.storageService), sessionStore, () => onDidChangeSharedSessions.fire({ from: sessionStore, external: true })));

		// Load saved active selection
		this.activeCredentialId = this.storageService.get(accountStorageKey(STORAGE_KEY_CREDENTIAL_ID, this.storageService), StorageScope.PROFILE, '');
		this.activeModelId = this.storageService.get(accountStorageKey(STORAGE_KEY_MODEL_ID, this.storageService), StorageScope.PROFILE, '');
	}

	private activeBreadcrumbDropdown: HTMLElement | undefined;

	private _findNodeByPath(nodes: IContextHierarchyNode[] | undefined, targetPath: string): IContextHierarchyNode | undefined {
		if (!nodes || !targetPath) { return undefined; }
		for (const node of nodes) {
			if (node.path === targetPath) {
				return node;
			}
			if (node.children && node.children.length > 0) {
				const found = this._findNodeByPath(node.children, targetPath);
				if (found) { return found; }
			}
		}
		return undefined;
	}

	private _getAncestors(nodes: IContextHierarchyNode[] | undefined, targetPath: string, currentTrail: IContextHierarchyNode[] = []): IContextHierarchyNode[] | undefined {
		if (!nodes || !targetPath) { return undefined; }
		for (const node of nodes) {
			const trail = [...currentTrail, node];
			if (node.path === targetPath) {
				return trail;
			}
			if (node.children && node.children.length > 0) {
				const found = this._getAncestors(node.children, targetPath, trail);
				if (found) { return found; }
			}
		}
		return undefined;
	}

	private _sanitizePromptNodeValue(rawVal: string | undefined, existingPreInjected?: string): { cleanValue: string; preInjectedPrompt: string } {
		let val = typeof rawVal === 'string' ? rawVal : '';
		let pre = typeof existingPreInjected === 'string' ? existingPreInjected : '';
		const trimmed = val.trim();
		if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
			try {
				const parsed: { userPrompt?: unknown; preInjectedPrompt?: unknown } | null = JSON.parse(trimmed);
				// JSON.parse never yields `undefined` values or these keys on the prototype chain, so
				// `!== undefined` is equivalent to an `in` check here.
				if (parsed && typeof parsed === 'object' && (parsed.userPrompt !== undefined || parsed.preInjectedPrompt !== undefined)) {
					if (typeof parsed.preInjectedPrompt === 'string' && parsed.preInjectedPrompt && !pre) {
						pre = parsed.preInjectedPrompt;
					}
					val = typeof parsed.userPrompt === 'string' ? parsed.userPrompt : '';
				}
			} catch { }
		}
		if (pre) {
			if (val.trim() === pre.trim()) {
				val = '';
			} else if (val.startsWith(pre)) {
				val = val.slice(pre.length).trim();
			}
		}
		return { cleanValue: val, preInjectedPrompt: pre };
	}

	private _sanitizeHierarchyNodes(nodes: IContextHierarchyNode[] | undefined): void {
		if (!Array.isArray(nodes)) {
			return;
		}
		for (const node of nodes) {
			if (!node || typeof node !== 'object') {
				continue;
			}
			if (node.fieldType === 'prompt' || node.preInjectedPrompt || (typeof node.currentValue === 'string' && node.currentValue.trim().startsWith('{'))) {
				const sanitized = this._sanitizePromptNodeValue(node.currentValue, node.preInjectedPrompt);
				node.currentValue = sanitized.cleanValue;
				if (sanitized.preInjectedPrompt) {
					node.preInjectedPrompt = sanitized.preInjectedPrompt;
				}
			}
			if (Array.isArray(node.children) && node.children.length > 0) {
				this._sanitizeHierarchyNodes(node.children);
			}
		}
	}

	public drillDownTo(targetPath: string): void {
		if (!this.activeContextLocator) { return; }
		const tree = this.activeContextLocator.hierarchyTree;
		const node = this._findNodeByPath(tree, targetPath);
		if (node) {
			this.activeContextLocator.field = node.path;
			this.activeContextLocator.label = node.label;
			this.activeContextLocator.fieldType = node.fieldType;
			this.activeContextLocator.currentValue = node.currentValue || '';
			this.activeContextLocator.preInjectedPrompt = node.preInjectedPrompt || '';
			this.activeContextLocator.options = node.options;
			this.activeContextLocator.interactiveModifiedValue = node.currentValue || '';
		} else {
			this.activeContextLocator.field = targetPath;
		}
		this.setContextLocator(this.activeContextLocator);
	}

	private toggleBreadcrumbDropdown(ancNode: IContextHierarchyNode, anchorEl: HTMLElement): void {
		if (this.activeBreadcrumbDropdown) {
			try {
				this.activeBreadcrumbDropdown.remove();
			} catch { }
			this.activeBreadcrumbDropdown = undefined;
			return;
		}

		if (!ancNode || !ancNode.children || ancNode.children.length === 0) { return; }

		const targetDocument = anchorEl.ownerDocument;
		const menu = append(overlayHostOf(targetDocument), $('.context-breadcrumb-dropdown'));
		menu.style.position = 'fixed';
		menu.style.zIndex = '100002';
		menu.style.background = '#1e1e1e';
		menu.style.border = '1px solid rgba(255, 255, 255, 0.15)';
		menu.style.borderRadius = '5px';
		menu.style.padding = '4px';
		menu.style.minWidth = '170px';
		menu.style.boxShadow = '0 6px 16px rgba(0,0,0,0.5)';
		menu.style.display = 'flex';
		menu.style.flexDirection = 'column';
		menu.style.gap = '2px';

		const rect = anchorEl.getBoundingClientRect();
		menu.style.top = `${rect.bottom + 4}px`;
		menu.style.left = `${rect.left}px`;

		ancNode.children.forEach(child => {
			const item = append(menu, $('.dropdown-item'));
			item.style.padding = '5px 8px';
			item.style.borderRadius = '3px';
			item.style.fontSize = '11px';
			item.style.color = '#ccc';
			item.style.cursor = 'pointer';
			item.style.display = 'flex';
			item.style.justifyContent = 'space-between';
			item.style.alignItems = 'center';
			item.style.gap = '8px';

			const labelSpan = append(item, $('span'));
			labelSpan.textContent = child.label;

			if (child.currentValue !== undefined && child.currentValue !== '') {
				const valStr = String(child.currentValue).trim();
				const isNoneOrUnassigned = valStr === 'None' || valStr === 'Unassigned' || valStr === 'none' || valStr === 'null' || valStr === 'undefined';

				const valSpan = append(item, $('span'));
				valSpan.style.fontSize = '9.5px';
				valSpan.style.maxWidth = '100px';
				valSpan.style.overflow = 'hidden';
				valSpan.style.textOverflow = 'ellipsis';
				valSpan.style.whiteSpace = 'nowrap';
				valSpan.textContent = valStr;

				if (isNoneOrUnassigned) {
					valSpan.style.opacity = '0.35';
					valSpan.style.fontStyle = 'italic';
				} else {
					valSpan.style.color = '#38bdf8';
					valSpan.style.opacity = '0.9';
				}
			} else if (child.children && child.children.length > 0) {
				append(item, $('span.codicon.codicon-chevron-right', { style: 'font-size: 10px; opacity: 0.5;' }));
			}

			item.onmouseenter = () => {
				item.style.background = 'rgba(255,255,255,0.08)';
				item.style.color = '#fff';
			};
			item.onmouseleave = () => {
				item.style.background = 'transparent';
				item.style.color = '#ccc';
			};

			item.onclick = (e) => {
				e.stopPropagation();
				try {
					menu.remove();
				} catch { }
				this.activeBreadcrumbDropdown = undefined;
				this.drillDownTo(child.path);
			};
		});

		const closeListener = (e: MouseEvent) => {
			if (!menu.contains(e.target as Node) && e.target !== anchorEl) {
				try {
					menu.remove();
				} catch { }
				this.activeBreadcrumbDropdown = undefined;
				targetDocument.removeEventListener('click', closeListener);
			}
		};
		setTimeout(() => {
			targetDocument.addEventListener('click', closeListener);
		}, 10);
		this.activeBreadcrumbDropdown = menu;
	}

	/**
	 * UI-177: where text selected in this chat comes from, for "Make ticket...": the ticket the conversation is about
	 * (CI-53 focus), else the tab chip of the docked view, else the chat's own ticket; else the chat's workspace.
	 */
	private async selectionTicketPlace(): Promise<ISelectionTicketPlace> {
		const session = this.sessions.find(x => x.id === this.currentSessionId);
		const name = session ? (session.customTitle || session.title || '').trim() : '';
		const label = `Agent Central chat${name && name !== 'New Conversation' ? ` "${name}"` : ''}`;
		const tab = this.dockedHost ? this.focusTracker?.tab : undefined;
		const asUri = (raw: string | undefined) => raw ? (raw.includes('://') ? URI.parse(raw) : URI.file(raw)) : undefined;
		let ticketId: string | undefined;
		let workspaceId: string | undefined;
		let folder: URI | undefined;
		if (this.ticketFocus) {
			({ ticketId, workspaceId } = this.ticketFocus);
			folder = asUri(this.ticketFocusEntityUri);
		} else if (tab) {
			({ ticketId, workspaceId } = tab);
			folder = asUri(tab.folder);
		} else {
			ticketId = session?.ticketId || this.activeContextLocator?.ticketId;
			workspaceId = session?.workspaceId || this.activeContextLocator?.workspaceId;
			folder = asUri(this.activeContextLocator?.entityUri);
		}
		try {
			const wsUri = await this.ticketDataEngine.findWorkspaceUri(workspaceId, ticketId);
			if (!folder && wsUri && ticketId) {
				folder = (await this.ticketDataEngine.resolveTicketPaths(wsUri, ticketId))?.folderUri;
			}
			if (folder && ticketId) {
				return { label, ticketFolder: folder.toString(), ticketId };
			}
			return { label, workspaceRoot: workspaceId && wsUri ? wsUri.toString() : undefined };
		} catch {
			return folder && ticketId ? { label, ticketFolder: folder.toString(), ticketId } : { label };
		}
	}

	/** CI-53: the conversation is about this ticket from now on (also for follow-up messages). */
	private _setTicketFocus(locator: IContextLocator): void {
		const ticketId = (locator.ticketId || '').trim();
		if (!ticketId) {
			return;
		}
		const same = this.ticketFocus && this.ticketFocus.ticketId === ticketId && (this.ticketFocus.workspaceId || '') === (locator.workspaceId || '');
		const entityUri = locator.entityUri || (same ? this.ticketFocusEntityUri : undefined);
		this.ticketFocus = {
			workspaceId: locator.workspaceId,
			ticketId,
			ticketPath: same && (!locator.entityUri || locator.entityUri === this.ticketFocusEntityUri) ? this.ticketFocus?.ticketPath : undefined
		};
		this.ticketFocusEntityUri = entityUri;
		this.renderFocusChips();
	}

	private _clearTicketFocus(): void {
		this.ticketFocus = undefined;
		this.ticketFocusEntityUri = undefined;
		this.renderFocusChips();
	}

	/**
	 * The exact workspace-relative folder path of the focused ticket (e.g. `/ANYAG-0001/ANYAG-0003`): from the page's
	 * folder when the chat was opened from a ticket page, else resolved by its id. Best effort: without it the tag still
	 * carries the exact ticket id.
	 */
	private async _ensureTicketFocusPath(): Promise<void> {
		const focus = this.ticketFocus;
		if (!focus || focus.ticketPath) {
			return;
		}
		try {
			const wsUri = await this.ticketDataEngine.findWorkspaceUri(focus.workspaceId, focus.ticketId);
			if (!wsUri) {
				return;
			}
			let folder: URI | undefined;
			if (this.ticketFocusEntityUri) {
				folder = this.ticketFocusEntityUri.includes('://') ? URI.parse(this.ticketFocusEntityUri) : URI.file(this.ticketFocusEntityUri);
			} else {
				folder = (await this.ticketDataEngine.resolveTicketPaths(wsUri, focus.ticketId))?.folderUri;
			}
			const rel = folder ? relativePath(wsUri, folder) : undefined;
			if (rel !== undefined && this.ticketFocus === focus) {
				this.ticketFocus = { ...focus, ticketPath: rel ? `/${rel}` : '/' };
			}
		} catch {
			// no path: the exact ticket id is still in the context
		}
	}

	public setContextLocator(locator: IContextLocator | null): void {
		if (locator) {
			this._sanitizeHierarchyNodes(locator.hierarchyTree);
			const activeNodeForSanitize = (locator.hierarchyTree && locator.field) ? this._findNodeByPath(locator.hierarchyTree, locator.field) : undefined;
			const mergedPre = locator.preInjectedPrompt || activeNodeForSanitize?.preInjectedPrompt || '';
			if (locator.fieldType === 'prompt' || activeNodeForSanitize?.fieldType === 'prompt' || mergedPre || (typeof locator.currentValue === 'string' && locator.currentValue.trim().startsWith('{'))) {
				const sanitized = this._sanitizePromptNodeValue(locator.currentValue ?? activeNodeForSanitize?.currentValue, mergedPre);
				locator.currentValue = sanitized.cleanValue;
				if (sanitized.preInjectedPrompt) {
					locator.preInjectedPrompt = sanitized.preInjectedPrompt;
				}
			}
		}
		this.activeContextLocator = locator;
		if (locator?.ticketId) {
			this._setTicketFocus(locator);
		}
		if (!this.contextLocatorContainer) {
			return;
		}

		if (!locator || (!locator.workspaceId && !locator.ticketId && !locator.field)) {
			this.contextLocatorContainer.style.display = 'none';
			this.contextLocatorContainer.textContent = '';
			return;
		}

		this.contextLocatorContainer.style.display = 'flex';
		this.contextLocatorContainer.style.flexDirection = 'column';
		this.contextLocatorContainer.style.gap = '6px';
		this.contextLocatorContainer.textContent = '';

		// 1. Breadcrumb Top Row
		const topRow = append(this.contextLocatorContainer, $('.context-locator-top-row'));
		topRow.style.display = 'flex';
		topRow.style.alignItems = 'center';
		topRow.style.justifyContent = 'space-between';
		topRow.style.width = '100%';

		const chipsRow = append(topRow, $('.centered-chat-context-chips'));
		chipsRow.style.display = 'flex';
		chipsRow.style.alignItems = 'center';
		chipsRow.style.gap = '5px';
		chipsRow.style.flex = '1';
		chipsRow.style.overflow = 'hidden';
		chipsRow.style.flexWrap = 'wrap';

		if (locator.workspaceId) {
			const wsChip = append(chipsRow, $('.context-chip'));
			wsChip.style.display = 'inline-flex';
			wsChip.style.alignItems = 'center';
			wsChip.style.gap = '5px';
			wsChip.style.fontSize = '10.5px';
			wsChip.style.padding = '2px 6px';
			wsChip.style.borderRadius = '4px';
			wsChip.style.background = 'rgba(255,255,255,0.06)';
			wsChip.style.color = '#ccc';
			append(wsChip, $('span.codicon.codicon-folder', { style: 'font-size: 11px; opacity: 0.8;' }));
			append(wsChip, $('span', {}, locator.workspaceId));
		}

		if (locator.ticketId) {
			if (locator.workspaceId) {
				append(chipsRow, $('span', { style: 'font-size: 10px; opacity: 0.4;' }, '\u203A'));
			}
			const tChip = append(chipsRow, $('.context-chip'));
			tChip.style.display = 'inline-flex';
			tChip.style.alignItems = 'center';
			tChip.style.gap = '5px';
			tChip.style.fontSize = '10.5px';
			tChip.style.fontWeight = '600';
			tChip.style.padding = '2px 6px';
			tChip.style.borderRadius = '4px';
			tChip.style.background = 'rgba(56,189,248,0.15)';
			tChip.style.color = '#38bdf8';
			append(tChip, $('span.codicon.codicon-tag', { style: 'font-size: 11px; opacity: 0.9;' }));
			append(tChip, $('span', {}, locator.ticketId));
		}

		if (locator.field && (locator.field.startsWith('/Action') || locator.field.startsWith('/Trash') || locator.field.startsWith('/Remove'))) {
			append(chipsRow, $('span', { style: 'font-size: 10px; opacity: 0.4;' }, '\u203A'));
			const actChip = append(chipsRow, $('.context-chip'));
			actChip.style.display = 'inline-flex';
			actChip.style.alignItems = 'center';
			actChip.style.gap = '5px';
			actChip.style.fontSize = '10.5px';
			actChip.style.fontWeight = '600';
			actChip.style.padding = '2px 6px';
			actChip.style.borderRadius = '4px';
			actChip.style.background = 'rgba(239, 68, 68, 0.18)';
			actChip.style.color = '#f87171';
			append(actChip, $('span.codicon.codicon-trash', { style: 'font-size: 11px;' }));
			append(actChip, $('span', {}, locator.label || 'Action'));
		}

		// Resolve hierarchy ancestry
		const hierarchyTree = locator.hierarchyTree;
		const activeField = locator.field || '';
		const ancestors = (hierarchyTree && activeField) ? (this._getAncestors(hierarchyTree, activeField) || []) : [];
		const activeNode = (hierarchyTree && activeField) ? this._findNodeByPath(hierarchyTree, activeField) : undefined;

		if (ancestors.length > 0) {
			ancestors.forEach((ancNode, idx) => {
				append(chipsRow, $('span', { style: 'font-size: 10px; opacity: 0.4;' }, '\u203A'));

				const isLeaf = (idx === ancestors.length - 1);
				const chip = append(chipsRow, $('.context-chip'));
				chip.style.display = 'inline-flex';
				chip.style.alignItems = 'center';
				chip.style.gap = '4px';
				chip.style.fontSize = '10.5px';
				chip.style.fontWeight = isLeaf ? '700' : '500';
				chip.style.padding = '2px 6px';
				chip.style.borderRadius = '4px';
				chip.style.background = isLeaf ? 'rgba(167,139,250,0.22)' : 'rgba(167,139,250,0.1)';
				chip.style.color = isLeaf ? '#c4b5fd' : '#a78bfa';
				chip.style.cursor = 'pointer';
				chip.title = isLeaf ? `Current: ${ancNode.path}` : `Drill up to ${ancNode.label || ancNode.path}`;

				if (idx === 0) {
					append(chip, $('span.codicon.codicon-target', { style: 'font-size: 11px; opacity: 0.9;' }));
				}

				append(chip, $('span', {}, ancNode.label || ancNode.path));

				if (!isLeaf) {
					chip.onclick = () => this.drillDownTo(ancNode.path);
				}

				// If node has children, add a dropdown trigger
				if (ancNode.children && ancNode.children.length > 0) {
					const dropBtn = append(chip, $('span.codicon.codicon-chevron-down', {
						style: 'font-size: 9px; opacity: 0.7; margin-left: 2px; cursor: pointer;'
					}));
					dropBtn.title = 'Drill down to sub-items';
					dropBtn.onclick = (e) => {
						e.stopPropagation();
						this.toggleBreadcrumbDropdown(ancNode, chip);
					};
				}
			});
		} else if (locator.field) {
			if (locator.ticketId || locator.workspaceId) {
				append(chipsRow, $('span', { style: 'font-size: 10px; opacity: 0.4;' }, '\u203A'));
			}
			const fChip = append(chipsRow, $('.context-chip'));
			fChip.style.display = 'inline-flex';
			fChip.style.alignItems = 'center';
			fChip.style.gap = '5px';
			fChip.style.fontSize = '10.5px';
			fChip.style.fontWeight = '600';
			fChip.style.padding = '2px 6px';
			fChip.style.borderRadius = '4px';
			fChip.style.background = 'rgba(167,139,250,0.15)';
			fChip.style.color = '#a78bfa';
			fChip.style.fontFamily = 'monospace';
			append(fChip, $('span.codicon.codicon-target', { style: 'font-size: 11px; opacity: 0.9;' }));
			append(fChip, $('span', {}, locator.field));
		}

		const closeBtn = append(topRow, $('.context-chip-close'));
		closeBtn.style.cursor = 'pointer';
		closeBtn.style.opacity = '0.6';
		closeBtn.style.padding = '2px 4px';
		closeBtn.style.fontSize = '11px';
		closeBtn.style.display = 'flex';
		closeBtn.style.alignItems = 'center';
		closeBtn.title = 'Remove target locator';
		append(closeBtn, $('span.codicon.codicon-close'));
		closeBtn.onclick = (e) => {
			e.stopPropagation();
			// Removing the context also ends the ticket focus of the conversation (CI-53)
			this._clearTicketFocus();
			this.setContextLocator(null);
		};

		// 2. Interactive Area
		if (activeNode && activeNode.children && activeNode.children.length > 0) {
			// Container Exploration Mode (Parent Node selected)
			const containerBox = append(this.contextLocatorContainer, $('.context-interactive-editor-box'));
			containerBox.style.display = 'flex';
			containerBox.style.flexDirection = 'column';
			containerBox.style.gap = '6px';
			containerBox.style.background = 'rgba(0, 0, 0, 0.28)';
			containerBox.style.border = '1px solid rgba(255, 255, 255, 0.08)';
			containerBox.style.borderRadius = '5px';
			containerBox.style.padding = '7px 10px';
			containerBox.style.boxSizing = 'border-box';
			containerBox.style.width = '100%';

			const headRow = append(containerBox, $('div'));
			headRow.style.display = 'flex';
			headRow.style.justifyContent = 'space-between';
			headRow.style.alignItems = 'center';

			const labelEl = append(headRow, $('label'));
			labelEl.style.fontSize = '10px';
			labelEl.style.opacity = '0.8';
			labelEl.style.fontWeight = '700';
			labelEl.style.textTransform = 'uppercase';
			labelEl.style.letterSpacing = '0.04em';
			labelEl.style.color = '#a78bfa';
			labelEl.textContent = `EXPLORE ${activeNode.label || 'PROPERTIES'} (CLICK TO DRILL DOWN):`;

			const firstChildWithChildren = activeNode.children.find(c => c.children && c.children.length > 0);
			if (firstChildWithChildren && firstChildWithChildren.children) {
				const schemaBar = append(containerBox, $('div'));
				schemaBar.style.display = 'flex';
				schemaBar.style.alignItems = 'center';
				schemaBar.style.gap = '5px';
				schemaBar.style.flexWrap = 'wrap';
				schemaBar.style.padding = '3px 8px';
				schemaBar.style.borderRadius = '4px';
				schemaBar.style.background = 'rgba(167, 139, 250, 0.08)';
				schemaBar.style.border = '1px solid rgba(167, 139, 250, 0.18)';
				schemaBar.style.marginTop = '2px';

				append(schemaBar, $('span', { style: 'font-size: 9px; font-weight: 700; color: #a78bfa; text-transform: uppercase;' }, 'UNDERLYING SCHEMA:'));
				firstChildWithChildren.children.forEach(sf => {
					append(schemaBar, $('span', {
						style: 'font-size: 9.5px; padding: 1px 5px; border-radius: 3px; background: rgba(255, 255, 255, 0.06); color: #e2e8f0; font-family: monospace;'
					}, `${sf.label}${sf.fieldType ? ` (${sf.fieldType})` : ''}`));
				});
			}

			const grid = append(containerBox, $('div'));
			grid.style.display = 'flex';
			grid.style.flexWrap = 'wrap';
			grid.style.gap = '6px';
			grid.style.marginTop = '2px';

			activeNode.children.forEach(child => {
				const card = append(grid, $('.sub-property-pill'));
				card.style.display = 'inline-flex';
				card.style.alignItems = 'center';
				card.style.gap = '6px';
				card.style.padding = '4px 8px';
				card.style.borderRadius = '4px';
				card.style.background = 'rgba(255, 255, 255, 0.05)';
				card.style.border = '1px solid rgba(255, 255, 255, 0.09)';
				card.style.cursor = 'pointer';
				card.style.transition = 'all 0.15s ease';

				const nameSpan = append(card, $('span'));
				nameSpan.style.fontSize = '10.5px';
				nameSpan.style.fontWeight = '600';
				nameSpan.style.color = 'var(--vscode-editor-foreground)';
				nameSpan.textContent = child.label;

				if (child.currentValue !== undefined && child.currentValue !== '') {
					const valStr = String(child.currentValue).trim();
					const isNoneOrUnassigned = valStr === 'None' || valStr === 'Unassigned' || valStr === 'none' || valStr === 'null' || valStr === 'undefined';

					const valBadge = append(card, $('span'));
					valBadge.style.fontSize = '9.5px';
					valBadge.style.padding = '1px 5px';
					valBadge.style.borderRadius = '3px';
					valBadge.style.maxWidth = '120px';
					valBadge.style.overflow = 'hidden';
					valBadge.style.textOverflow = 'ellipsis';
					valBadge.style.whiteSpace = 'nowrap';
					valBadge.textContent = valStr;

					if (isNoneOrUnassigned) {
						valBadge.style.background = 'rgba(255, 255, 255, 0.06)';
						valBadge.style.color = 'rgba(255, 255, 255, 0.4)';
						valBadge.style.fontStyle = 'italic';
					} else {
						valBadge.style.background = 'rgba(56, 189, 248, 0.12)';
						valBadge.style.color = '#38bdf8';
					}
				} else if (child.children && child.children.length > 0) {
					const countBadge = append(card, $('span'));
					countBadge.style.fontSize = '9.5px';
					countBadge.style.opacity = '0.6';
					countBadge.textContent = `${child.children.length} items \u203A`;
				}

				card.onmouseenter = () => {
					card.style.background = 'rgba(167, 139, 250, 0.18)';
					card.style.borderColor = 'rgba(167, 139, 250, 0.4)';
				};
				card.onmouseleave = () => {
					card.style.background = 'rgba(255, 255, 255, 0.05)';
					card.style.borderColor = 'rgba(255, 255, 255, 0.09)';
				};

				card.onclick = (e) => {
					e.stopPropagation();
					this.drillDownTo(child.path);
				};
			});

			const hintEl = append(containerBox, $('div'));
			hintEl.style.fontSize = '9.5px';
			hintEl.style.opacity = '0.55';
			hintEl.style.marginTop = '4px';
			hintEl.textContent = '\u2726 Click an item above to drill down into specific fields, or type/speak below to instruct the AI agent to modify or add items.';
		} else if (locator.field && !locator.field.startsWith('/Create') && !locator.field.startsWith('/Action') && !locator.field.startsWith('/Trash') && !locator.field.startsWith('/Remove')) {
			// Leaf Field Editor Mode
			const editorBox = append(this.contextLocatorContainer, $('.context-interactive-editor-box'));
			editorBox.style.display = 'flex';
			editorBox.style.flexDirection = 'column';
			editorBox.style.alignItems = 'stretch';
			editorBox.style.gap = '6px';
			editorBox.style.background = 'rgba(0, 0, 0, 0.28)';
			editorBox.style.border = '1px solid rgba(255, 255, 255, 0.08)';
			editorBox.style.borderRadius = '5px';
			editorBox.style.padding = '7px 10px';
			editorBox.style.boxSizing = 'border-box';
			editorBox.style.width = '100%';

			const headRow = append(editorBox, $('div'));
			headRow.style.display = 'flex';
			headRow.style.justifyContent = 'space-between';
			headRow.style.alignItems = 'center';

			const labelEl = append(headRow, $('label'));
			labelEl.style.fontSize = '10.5px';
			labelEl.style.opacity = '0.75';
			labelEl.style.fontWeight = '600';
			labelEl.style.textTransform = 'uppercase';
			labelEl.style.letterSpacing = '0.03em';
			labelEl.style.color = 'var(--vscode-editor-foreground)';
			labelEl.textContent = `${locator.label || (activeNode ? activeNode.label : 'Target Value')}:`;

			if (ancestors.length > 1) {
				const parentNode = ancestors[ancestors.length - 2];
				const upLink = append(headRow, $('span'));
				upLink.style.fontSize = '10px';
				upLink.style.color = '#38bdf8';
				upLink.style.cursor = 'pointer';
				upLink.style.opacity = '0.85';
				upLink.style.display = 'inline-flex';
				upLink.style.alignItems = 'center';
				upLink.style.gap = '3px';
				append(upLink, $('span.codicon.codicon-arrow-left', { style: 'font-size: 10px;' }));
				append(upLink, $('span', {}, `Back to ${parentNode.label}`));
				upLink.onclick = () => this.drillDownTo(parentNode.path);
			}

			const currentVal = locator.currentValue || (activeNode ? activeNode.currentValue : '') || '';
			const isNoneOrUnassigned = currentVal === 'None' || currentVal === 'Unassigned' || currentVal === 'null' || currentVal === 'undefined';
			const editableValue = isNoneOrUnassigned ? '' : currentVal;
			locator.interactiveModifiedValue = editableValue;

			const fType = locator.fieldType || (activeNode ? activeNode.fieldType : undefined) || ((!editableValue.startsWith('{') && editableValue.length < 60 && editableValue.includes('~')) ? 'date_range' : (/^\d{4}-\d{2}-\d{2}/.test(editableValue) ? 'date' : (editableValue.toLowerCase() === 'true' || editableValue.toLowerCase() === 'false' ? 'switch' : 'text')));

			if (fType === 'date_range') {
				const [sDate, eDate] = editableValue.split('~').map((s: string) => s.trim());
				const dateWrapper = append(editorBox, $('div'));
				dateWrapper.style.display = 'flex';
				dateWrapper.style.alignItems = 'center';
				dateWrapper.style.gap = '8px';
				dateWrapper.style.width = '100%';

				const sInput = append(dateWrapper, $('input.monaco-inputbox')) as HTMLInputElement;
				sInput.type = 'date';
				sInput.value = sDate || '';
				sInput.style.flex = '1';
				sInput.style.minWidth = '0';
				sInput.style.padding = '4px 8px';
				sInput.style.fontSize = '11.5px';
				sInput.style.background = 'rgba(255,255,255,0.06)';
				sInput.style.border = '1px solid rgba(255,255,255,0.12)';
				sInput.style.borderRadius = '4px';
				sInput.style.color = '#fff';
				sInput.style.colorScheme = 'dark';
				sInput.style.boxSizing = 'border-box';

				append(dateWrapper, $('span', { style: 'font-size: 11.5px; opacity: 0.5; font-weight: 600;' }, '~'));

				const eInput = append(dateWrapper, $('input.monaco-inputbox')) as HTMLInputElement;
				eInput.type = 'date';
				eInput.value = eDate || '';
				eInput.style.flex = '1';
				eInput.style.minWidth = '0';
				eInput.style.padding = '4px 8px';
				eInput.style.fontSize = '11.5px';
				eInput.style.background = 'rgba(255,255,255,0.06)';
				eInput.style.border = '1px solid rgba(255,255,255,0.12)';
				eInput.style.borderRadius = '4px';
				eInput.style.color = '#fff';
				eInput.style.colorScheme = 'dark';
				eInput.style.boxSizing = 'border-box';

				const updateDateRange = () => {
					locator.interactiveModifiedValue = `${sInput.value.trim()} ~ ${eInput.value.trim()}`.trim();
				};
				sInput.oninput = updateDateRange;
				eInput.oninput = updateDateRange;
			} else if (fType === 'date') {
				const dInput = append(editorBox, $('input.monaco-inputbox')) as HTMLInputElement;
				dInput.type = 'date';
				dInput.value = editableValue;
				dInput.style.width = '100%';
				dInput.style.padding = '4px 8px';
				dInput.style.fontSize = '11.5px';
				dInput.style.background = 'rgba(255,255,255,0.06)';
				dInput.style.border = '1px solid rgba(255,255,255,0.12)';
				dInput.style.borderRadius = '4px';
				dInput.style.color = '#fff';
				dInput.style.colorScheme = 'dark';
				dInput.style.boxSizing = 'border-box';
				dInput.oninput = () => { locator.interactiveModifiedValue = dInput.value; };
			} else if (fType === 'time_range') {
				const [sTime, eTime] = editableValue.split('~').map((s: string) => s.trim());
				const timeWrapper = append(editorBox, $('div'));
				timeWrapper.style.display = 'flex';
				timeWrapper.style.alignItems = 'center';
				timeWrapper.style.gap = '8px';
				timeWrapper.style.width = '100%';

				const sInput = append(timeWrapper, $('input.monaco-inputbox')) as HTMLInputElement;
				sInput.type = 'time';
				sInput.value = sTime || '';
				sInput.style.flex = '1';
				sInput.style.minWidth = '0';
				sInput.style.padding = '4px 8px';
				sInput.style.fontSize = '11.5px';
				sInput.style.background = 'rgba(255,255,255,0.06)';
				sInput.style.border = '1px solid rgba(255,255,255,0.12)';
				sInput.style.borderRadius = '4px';
				sInput.style.color = '#fff';
				sInput.style.colorScheme = 'dark';
				sInput.style.boxSizing = 'border-box';

				append(timeWrapper, $('span', { style: 'font-size: 11.5px; opacity: 0.5; font-weight: 600;' }, '~'));

				const eInput = append(timeWrapper, $('input.monaco-inputbox')) as HTMLInputElement;
				eInput.type = 'time';
				eInput.value = eTime || '';
				eInput.style.flex = '1';
				eInput.style.minWidth = '0';
				eInput.style.padding = '4px 8px';
				eInput.style.fontSize = '11.5px';
				eInput.style.background = 'rgba(255,255,255,0.06)';
				eInput.style.border = '1px solid rgba(255,255,255,0.12)';
				eInput.style.borderRadius = '4px';
				eInput.style.color = '#fff';
				eInput.style.colorScheme = 'dark';
				eInput.style.boxSizing = 'border-box';

				const updateTimeRange = () => {
					locator.interactiveModifiedValue = `${sInput.value.trim()} ~ ${eInput.value.trim()}`.trim();
				};
				sInput.oninput = updateTimeRange;
				eInput.oninput = updateTimeRange;
			} else if (fType === 'time') {
				const tInput = append(editorBox, $('input.monaco-inputbox')) as HTMLInputElement;
				tInput.type = 'time';
				tInput.value = editableValue;
				tInput.style.width = '100%';
				tInput.style.padding = '4px 8px';
				tInput.style.fontSize = '11.5px';
				tInput.style.background = 'rgba(255,255,255,0.06)';
				tInput.style.border = '1px solid rgba(255,255,255,0.12)';
				tInput.style.borderRadius = '4px';
				tInput.style.color = '#fff';
				tInput.style.colorScheme = 'dark';
				tInput.style.boxSizing = 'border-box';
				tInput.oninput = () => { locator.interactiveModifiedValue = tInput.value; };
			} else if (fType === 'datetime_range') {
				const [sDt, eDt] = editableValue.split('~').map((s: string) => s.trim());
				const dtWrapper = append(editorBox, $('div'));
				dtWrapper.style.display = 'flex';
				dtWrapper.style.alignItems = 'center';
				dtWrapper.style.gap = '8px';
				dtWrapper.style.width = '100%';

				const sInput = append(dtWrapper, $('input.monaco-inputbox')) as HTMLInputElement;
				sInput.type = 'datetime-local';
				sInput.value = sDt || '';
				sInput.style.flex = '1';
				sInput.style.minWidth = '0';
				sInput.style.padding = '4px 8px';
				sInput.style.fontSize = '11.5px';
				sInput.style.background = 'rgba(255,255,255,0.06)';
				sInput.style.border = '1px solid rgba(255,255,255,0.12)';
				sInput.style.borderRadius = '4px';
				sInput.style.color = '#fff';
				sInput.style.colorScheme = 'dark';
				sInput.style.boxSizing = 'border-box';

				append(dtWrapper, $('span', { style: 'font-size: 11.5px; opacity: 0.5; font-weight: 600;' }, '~'));

				const eInput = append(dtWrapper, $('input.monaco-inputbox')) as HTMLInputElement;
				eInput.type = 'datetime-local';
				eInput.value = eDt || '';
				eInput.style.flex = '1';
				eInput.style.minWidth = '0';
				eInput.style.padding = '4px 8px';
				eInput.style.fontSize = '11.5px';
				eInput.style.background = 'rgba(255,255,255,0.06)';
				eInput.style.border = '1px solid rgba(255,255,255,0.12)';
				eInput.style.borderRadius = '4px';
				eInput.style.color = '#fff';
				eInput.style.colorScheme = 'dark';
				eInput.style.boxSizing = 'border-box';

				const updateDtRange = () => {
					locator.interactiveModifiedValue = `${sInput.value.trim()} ~ ${eInput.value.trim()}`.trim();
				};
				sInput.oninput = updateDtRange;
				eInput.oninput = updateDtRange;
			} else if (fType === 'datetime') {
				const dtInput = append(editorBox, $('input.monaco-inputbox')) as HTMLInputElement;
				dtInput.type = 'datetime-local';
				dtInput.value = editableValue;
				dtInput.style.width = '100%';
				dtInput.style.padding = '4px 8px';
				dtInput.style.fontSize = '11.5px';
				dtInput.style.background = 'rgba(255,255,255,0.06)';
				dtInput.style.border = '1px solid rgba(255,255,255,0.12)';
				dtInput.style.borderRadius = '4px';
				dtInput.style.color = '#fff';
				dtInput.style.colorScheme = 'dark';
				dtInput.style.boxSizing = 'border-box';
				dtInput.oninput = () => { locator.interactiveModifiedValue = dtInput.value; };
			} else if (fType === 'status') {
				const select = append(editorBox, $('select.monaco-select-box', {
					style: 'width: 100%; padding: 4px 8px; font-size: 11.5px; border-radius: 4px; border: 1px solid rgba(255,255,255,0.12); background: rgba(0,0,0,0.35); color: #fff; cursor: pointer; box-sizing: border-box;'
				})) as HTMLSelectElement;
				const statuses = ((locator.options && Array.isArray(locator.options) && locator.options.length > 0)
					? locator.options
					: ((activeNode && activeNode.options && activeNode.options.length > 0)
						? activeNode.options
						: [...DEFAULT_TICKET_STATUS_INFO.statuses])) as string[];
				statuses.forEach((st: string) => {
					const opt = append(select, $('option', { value: st }, st)) as HTMLOptionElement;
					if (st.toLowerCase() === currentVal.toLowerCase()) { opt.selected = true; }
				});
				select.onchange = () => { locator.interactiveModifiedValue = select.value; };
				select.onkeydown = (e) => {
					if (e.key === 'Enter') {
						e.preventDefault();
						locator.interactiveModifiedValue = select.value;
						this.sendMessage();
					}
				};
			} else if (fType === 'priority') {
				const select = append(editorBox, $('select.monaco-select-box', {
					style: 'width: 100%; padding: 4px 8px; font-size: 11.5px; border-radius: 4px; border: 1px solid rgba(255,255,255,0.12); background: rgba(0,0,0,0.35); color: #fff; cursor: pointer; box-sizing: border-box;'
				})) as HTMLSelectElement;
				const priorities = ((locator.options && Array.isArray(locator.options) && locator.options.length > 0)
					? locator.options
					: ((activeNode && activeNode.options && activeNode.options.length > 0)
						? activeNode.options
						: ['Very High', 'High', 'Medium', 'Low', 'Very Low'])) as string[];
				priorities.forEach((pr: string) => {
					const opt = append(select, $('option', { value: pr }, pr)) as HTMLOptionElement;
					if (pr.toLowerCase() === currentVal.toLowerCase()) { opt.selected = true; }
				});
				select.onchange = () => { locator.interactiveModifiedValue = select.value; };
				select.onkeydown = (e) => {
					if (e.key === 'Enter') {
						e.preventDefault();
						locator.interactiveModifiedValue = select.value;
						this.sendMessage();
					}
				};
			} else if (fType === 'link_to') {
				const linkContainer = append(editorBox, $('.link-to-multi-select-container'));
				linkContainer.style.display = 'flex';
				linkContainer.style.flexDirection = 'column';
				linkContainer.style.gap = '6px';
				linkContainer.style.width = '100%';

				// Parse current selected IDs
				const rawVals = editableValue ? editableValue.split(/[,;\n]+/).map((s: string) => s.trim()).filter(Boolean) : [];
				const selectedSet = new Set<string>(rawVals);

				const allTickets: Array<{ id: string; code?: string; title?: string; summary?: string; type?: string; workspaceName?: string }> =
					((locator.options && Array.isArray(locator.options)) ? locator.options : (activeNode && activeNode.options ? activeNode.options : [])) as Array<{ id: string; code?: string; title?: string; summary?: string; type?: string; workspaceName?: string }>;

				let isChecklistExpanded = true;

				// 1. Top row: Pills Container + Minimal Chevron Toggle Icon
				const pillsWrapper = append(linkContainer, $('div'));
				pillsWrapper.style.display = 'flex';
				pillsWrapper.style.alignItems = 'center';
				pillsWrapper.style.justifyContent = 'space-between';
				pillsWrapper.style.gap = '6px';
				pillsWrapper.style.width = '100%';

				const pillsContainer = append(pillsWrapper, $('.selected-tickets-pills'));
				pillsContainer.style.display = 'flex';
				pillsContainer.style.flexWrap = 'wrap';
				pillsContainer.style.gap = '5px';
				pillsContainer.style.minHeight = '26px';
				pillsContainer.style.padding = '4px 8px';
				pillsContainer.style.background = 'rgba(255, 255, 255, 0.04)';
				pillsContainer.style.border = '1px solid rgba(255, 255, 255, 0.09)';
				pillsContainer.style.borderRadius = '4px';
				pillsContainer.style.flex = '1';
				pillsContainer.style.cursor = 'pointer';
				pillsContainer.title = 'Click to toggle ticket picker';

				const chevronToggleBtn = append(pillsWrapper, $('div', {
					style: 'display: inline-flex; align-items: center; justify-content: center; width: 26px; height: 26px; border-radius: 4px; background: rgba(255, 255, 255, 0.04); border: 1px solid rgba(255, 255, 255, 0.08); cursor: pointer; color: var(--vscode-foreground); opacity: 0.75; transition: all 0.15s ease;'
				}));
				const chevronIcon = append(chevronToggleBtn, $('span.codicon'));

				const updateToggleBtn = () => {
					if (isChecklistExpanded) {
						chevronIcon.className = 'codicon codicon-chevron-up';
						chevronToggleBtn.title = 'Collapse ticket picker';
						chevronToggleBtn.style.color = '#38bdf8';
						chevronToggleBtn.style.borderColor = 'rgba(56, 189, 248, 0.3)';
						chevronToggleBtn.style.background = 'rgba(56, 189, 248, 0.1)';
					} else {
						chevronIcon.className = 'codicon codicon-chevron-down';
						chevronToggleBtn.title = 'Expand ticket picker';
						chevronToggleBtn.style.color = 'var(--vscode-foreground)';
						chevronToggleBtn.style.borderColor = 'rgba(255, 255, 255, 0.08)';
						chevronToggleBtn.style.background = 'rgba(255, 255, 255, 0.04)';
					}
				};

				chevronToggleBtn.onmouseenter = () => chevronToggleBtn.style.opacity = '1';
				chevronToggleBtn.onmouseleave = () => chevronToggleBtn.style.opacity = '0.75';

				// 2. Expandable Dropdown Area
				const dropdownArea = append(linkContainer, $('.tickets-dropdown-area'));
				dropdownArea.style.display = 'flex';
				dropdownArea.style.flexDirection = 'column';
				dropdownArea.style.gap = '6px';
				dropdownArea.style.width = '100%';

				// Search input
				const searchInput = append(dropdownArea, $('input.monaco-inputbox', {
					style: 'width: 100%; padding: 4px 8px; font-size: 11.5px; background: rgba(255,255,255,0.06); border: 1px solid rgba(255,255,255,0.12); border-radius: 4px; color: #fff; box-sizing: border-box;'
				})) as HTMLInputElement;
				searchInput.placeholder = 'Search tickets across workspaces to link...';

				// Scrollable Checklist
				const checklistContainer = append(dropdownArea, $('.tickets-checklist'));
				checklistContainer.style.maxHeight = '120px';
				checklistContainer.style.overflowY = 'auto';
				checklistContainer.style.display = 'flex';
				checklistContainer.style.flexDirection = 'column';
				checklistContainer.style.gap = '2px';
				checklistContainer.style.background = 'rgba(0, 0, 0, 0.2)';
				checklistContainer.style.border = '1px solid rgba(255, 255, 255, 0.08)';
				checklistContainer.style.borderRadius = '4px';
				checklistContainer.style.padding = '4px';

				// Bottom interactive collapse bar with centered chevron handle
				const collapseHandleBar = append(dropdownArea, $('div.tickets-collapse-handle', {
					style: 'display: flex; align-items: center; justify-content: space-between; padding: 4px 10px; border-radius: 4px; background: rgba(255, 255, 255, 0.03); border: 1px solid rgba(255, 255, 255, 0.06); cursor: pointer; user-select: none; transition: all 0.15s ease;'
				}));

				const countLabel = append(collapseHandleBar, $('span', { style: 'font-size: 10.5px; opacity: 0.6; color: var(--vscode-descriptionForeground);' }));

				const centerChevron = append(collapseHandleBar, $('div', {
					style: 'display: inline-flex; align-items: center; gap: 4px; font-size: 10.5px; color: #38bdf8; font-weight: 500;'
				}));
				append(centerChevron, $('span.codicon.codicon-chevron-up', { style: 'font-size: 11px;' }));
				append(centerChevron, $('span', {}, 'Collapse'));

				append(collapseHandleBar, $('span', { style: 'font-size: 9.5px; opacity: 0.35; font-family: monospace;' }, 'Done'));

				collapseHandleBar.onmouseenter = () => {
					collapseHandleBar.style.background = 'rgba(56, 189, 248, 0.08)';
					collapseHandleBar.style.borderColor = 'rgba(56, 189, 248, 0.25)';
				};
				collapseHandleBar.onmouseleave = () => {
					collapseHandleBar.style.background = 'rgba(255, 255, 255, 0.03)';
					collapseHandleBar.style.borderColor = 'rgba(255, 255, 255, 0.06)';
				};

				const toggleChecklist = () => {
					isChecklistExpanded = !isChecklistExpanded;
					dropdownArea.style.display = isChecklistExpanded ? 'flex' : 'none';
					updateToggleBtn();
					if (isChecklistExpanded) {
						searchInput.focus();
					} else {
						this.inputField?.focus();
					}
				};

				chevronToggleBtn.onclick = () => toggleChecklist();
				pillsContainer.onclick = () => toggleChecklist();
				collapseHandleBar.onclick = () => toggleChecklist();

				const updateState = () => {
					locator.interactiveModifiedValue = selectedSet.size > 0 ? Array.from(selectedSet).join(', ') : 'None';
					countLabel.textContent = `${selectedSet.size} ticket${selectedSet.size === 1 ? '' : 's'} linked`;
					renderPills();
					renderChecklist(searchInput.value);
				};

				const renderPills = () => {
					pillsContainer.textContent = '';
					if (selectedSet.size === 0) {
						append(pillsContainer, $('span', { style: 'font-size: 10.5px; opacity: 0.4; font-style: italic;' }, 'No tickets linked (None)'));
						return;
					}
					selectedSet.forEach(tid => {
						const matched = allTickets.find(t => t.id === tid || t.code === tid);
						const colorInfo = getTypeColorInfo(matched?.type);
						const pill = append(pillsContainer, $('.ticket-pill'));
						pill.style.display = 'inline-flex';
						pill.style.alignItems = 'center';
						pill.style.gap = '5px';
						pill.style.fontSize = '10.5px';
						pill.style.fontWeight = '600';
						pill.style.padding = '2px 8px';
						pill.style.borderRadius = '4px';
						pill.style.background = colorInfo.bg;
						pill.style.border = `1px solid ${colorInfo.border}`;
						pill.style.color = colorInfo.text;
						if (matched) {
							pill.title = `${matched.id} [${(matched.type || 'task').toUpperCase()}]: ${matched.title || ''}\n${matched.summary || ''}\nWorkspace: ${matched.workspaceName || ''}`;
						}

						if (matched?.type) {
							append(pill, $('span', {
								style: `font-size: 8px; padding: 1px 4px; border-radius: 3px; background: ${colorInfo.bg}; color: ${colorInfo.text}; font-weight: 600; text-transform: uppercase; letter-spacing: 0.3px;`
							}, matched.type));
						} else {
							append(pill, $('span.codicon.codicon-tag', { style: 'font-size: 10px;' }));
						}

						const isTitleSameAsId = !matched || !matched.title || matched.title.toLowerCase() === matched.id.toLowerCase() || (matched.code && matched.title.toLowerCase() === matched.code.toLowerCase());
						const displayLabel = matched ? (isTitleSameAsId ? (matched.summary ? `${matched.id}: ${matched.summary}` : matched.id) : `${matched.id}: ${matched.title}`) : tid;
						append(pill, $('span', { style: 'max-width: 260px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;' }, displayLabel));

						const remBtn = append(pill, $('span', { style: 'cursor: pointer; opacity: 0.7; margin-left: 3px; font-weight: bold;' }, '×'));
						remBtn.onmouseenter = () => remBtn.style.opacity = '1';
						remBtn.onmouseleave = () => remBtn.style.opacity = '0.7';
						remBtn.onclick = (e) => {
							e.stopPropagation();
							selectedSet.delete(tid);
							updateState();
						};
					});
				};

				const renderChecklist = (query: string) => {
					checklistContainer.textContent = '';
					const q = query.trim().toLowerCase();
					const filtered = allTickets.filter(t => {
						if (!q) { return true; }
						return (t.id && t.id.toLowerCase().includes(q)) ||
							(t.code && t.code.toLowerCase().includes(q)) ||
							(t.title && t.title.toLowerCase().includes(q)) ||
							(t.type && t.type.toLowerCase().includes(q)) ||
							(t.summary && t.summary.toLowerCase().includes(q)) ||
							(t.workspaceName && t.workspaceName.toLowerCase().includes(q));
					});

					if (filtered.length === 0) {
						append(checklistContainer, $('div', { style: 'font-size: 10.5px; opacity: 0.5; padding: 10px; text-align: center;' }, 'No matching tickets found'));
						return;
					}

					filtered.forEach(ticket => {
						const isSelected = selectedSet.has(ticket.id) || (ticket.code ? selectedSet.has(ticket.code) : false);
						const colorInfo = getTypeColorInfo(ticket.type);
						const row = append(checklistContainer, $('.ticket-check-row'));
						row.style.display = 'flex';
						row.style.alignItems = 'center';
						row.style.justifyContent = 'space-between';
						row.style.padding = '5px 8px';
						row.style.borderRadius = '4px';
						row.style.fontSize = '11px';
						row.style.cursor = 'pointer';
						row.style.transition = 'all 0.15s ease';
						row.style.background = isSelected ? colorInfo.bg : 'transparent';
						row.style.border = isSelected ? `1px solid ${colorInfo.border}` : '1px solid transparent';
						row.title = `${ticket.id} [${(ticket.type || 'task').toUpperCase()}]: ${ticket.title || ''}\n${ticket.summary ? `Summary: ${ticket.summary}\n` : ''}Workspace: ${ticket.workspaceName || ''}`;

						const left = append(row, $('div', { style: 'display: flex; align-items: center; gap: 7px; overflow: hidden; flex: 1; min-width: 0;' }));
						const checkbox = append(left, $('input')) as HTMLInputElement;
						checkbox.type = 'checkbox';
						checkbox.checked = isSelected;
						checkbox.style.cursor = 'pointer';
						checkbox.style.flexShrink = '0';

						// 1. Ticket ID Badge with Type Color
						append(left, $('span', {
							style: `font-weight: 700; color: ${colorInfo.text}; font-family: monospace; font-size: 10.5px; background: ${colorInfo.bg}; border: 1px solid ${colorInfo.border}; padding: 1px 5px; border-radius: 3px; flex-shrink: 0;`
						}, ticket.id));

						// 2. Type Tag Badge (Unified 100% with Left Sidebar Explorer!)
						const typeLabel = (ticket.type || 'TASK').toUpperCase();
						append(left, $('span', {
							style: `font-size: 8.5px; padding: 1px 5px; border-radius: 3px; background: ${colorInfo.bg}; color: ${colorInfo.text}; font-weight: 600; text-transform: uppercase; letter-spacing: 0.3px; flex-shrink: 0; display: inline-block;`
						}, typeLabel));

						// 3. Text container for Title and Summary
						const textWrapper = append(left, $('div', {
							style: 'display: flex; align-items: baseline; gap: 6px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; flex: 1; min-width: 0;'
						}));

						// Determine primary and secondary text without any duplicate code
						const isTitleSameAsId = !ticket.title || ticket.title.toLowerCase() === ticket.id.toLowerCase() || (ticket.code && ticket.title.toLowerCase() === ticket.code.toLowerCase());
						const primaryText = isTitleSameAsId ? (ticket.summary || '') : ticket.title;
						const secondaryText = (!isTitleSameAsId && ticket.summary && ticket.summary !== ticket.title) ? ticket.summary : '';

						if (primaryText) {
							append(textWrapper, $('span', {
								style: 'font-weight: 600; color: #ffffff; font-size: 11px; flex-shrink: 0;'
							}, primaryText));
						}

						if (secondaryText) {
							append(textWrapper, $('span', {
								style: 'font-size: 10.5px; opacity: 0.55; color: rgba(255,255,255,0.75); overflow: hidden; text-overflow: ellipsis; white-space: nowrap;'
							}, `— ${secondaryText}`));
						}

						// Right: Workspace tag
						const right = append(row, $('div', { style: 'display: flex; align-items: center; gap: 4px; margin-left: 8px; flex-shrink: 0;' }));
						if (ticket.workspaceName) {
							append(right, $('span', {
								style: 'font-size: 9.5px; opacity: 0.45; font-family: monospace; padding: 1px 5px; border: 1px solid rgba(255,255,255,0.08); border-radius: 3px; background: rgba(255,255,255,0.02);'
							}, ticket.workspaceName));
						}

						row.onmouseenter = () => {
							if (!isSelected) { row.style.background = 'rgba(255, 255, 255, 0.05)'; }
						};
						row.onmouseleave = () => {
							if (!isSelected) { row.style.background = 'transparent'; }
						};

						const toggle = () => {
							const key = ticket.id;
							if (selectedSet.has(key)) {
								selectedSet.delete(key);
								if (ticket.code) { selectedSet.delete(ticket.code); }
							} else {
								selectedSet.add(key);
							}
							updateState();
						};

						checkbox.onchange = toggle;
						row.onclick = (e) => {
							if (e.target !== checkbox) { toggle(); }
						};
					});
				};

				searchInput.oninput = () => {
					renderChecklist(searchInput.value);
				};

				updateToggleBtn();
				updateState();
				renderChecklist('');
			} else if (fType === 'read_only') {
				const roBox = append(editorBox, $('div', {
					style: 'padding: 6px 10px; font-size: 11px; background: rgba(255,255,255,0.04); border: 1px solid rgba(255,255,255,0.08); border-radius: 4px; color: rgba(255,255,255,0.8); display: flex; align-items: center; justify-content: space-between;'
				}));
				append(roBox, $('span', { style: 'font-family: monospace;' }, currentVal));
				append(roBox, $('span', { style: 'font-size: 10px; opacity: 0.5; font-style: italic;' }, 'Read-only (Managed by linking tickets)'));
			} else if (fType === 'switch' || fType === 'boolean') {
				let isChecked = String(currentVal).toLowerCase() === 'true' || (currentVal as string | boolean) === true || String(currentVal).toLowerCase() === 'yes' || String(currentVal).toLowerCase() === '1';
				locator.interactiveModifiedValue = isChecked ? 'true' : 'false';

				const switchWrapper = append(editorBox, $('div.switch-interactive-control', {
					style: 'display: flex; align-items: center; justify-content: space-between; padding: 7px 12px; background: rgba(255, 255, 255, 0.04); border: 1px solid rgba(255, 255, 255, 0.09); border-radius: 6px; cursor: pointer; user-select: none; transition: all 0.15s ease;'
				}));
				switchWrapper.onmouseenter = () => { switchWrapper.style.background = 'rgba(255, 255, 255, 0.07)'; };
				switchWrapper.onmouseleave = () => { switchWrapper.style.background = 'rgba(255, 255, 255, 0.04)'; };

				const stateInfo = append(switchWrapper, $('div', {
					style: 'display: flex; align-items: center; gap: 8px;'
				}));
				const stateIndicator = append(stateInfo, $('span', {
					style: 'font-size: 12px; font-weight: 600; letter-spacing: 0.2px;'
				}));

				const switchTrack = append(switchWrapper, $('div', {
					style: 'position: relative; width: 42px; height: 22px; border-radius: 11px; transition: all 0.2s cubic-bezier(0.4, 0, 0.2, 1); flex-shrink: 0;'
				}));
				const switchThumb = append(switchTrack, $('div', {
					style: 'position: absolute; top: 2px; width: 18px; height: 18px; border-radius: 50%; background: #ffffff; box-shadow: 0 1px 4px rgba(0,0,0,0.4); transition: all 0.2s cubic-bezier(0.4, 0, 0.2, 1);'
				}));

				const updateSwitchVisual = () => {
					if (isChecked) {
						switchTrack.style.background = '#10b981';
						switchTrack.style.boxShadow = '0 0 10px rgba(16, 185, 129, 0.45)';
						switchThumb.style.left = '22px';
						stateIndicator.textContent = 'ON (true)';
						stateIndicator.style.color = '#34d399';
					} else {
						switchTrack.style.background = 'rgba(255, 255, 255, 0.18)';
						switchTrack.style.boxShadow = 'none';
						switchThumb.style.left = '2px';
						stateIndicator.textContent = 'OFF (false)';
						stateIndicator.style.color = 'rgba(255, 255, 255, 0.45)';
					}
					locator.interactiveModifiedValue = isChecked ? 'true' : 'false';
				};

				updateSwitchVisual();

				switchWrapper.onclick = (e) => {
					e.preventDefault();
					isChecked = !isChecked;
					updateSwitchVisual();
				};
			} else if (fType === 'select' || fType === 'single_select') {
				const select = append(editorBox, $('select.monaco-select-box', {
					style: 'width: 100%; padding: 6px 10px; font-size: 12px; border-radius: 4px; border: 1px solid rgba(255,255,255,0.15); background: rgba(0,0,0,0.45); color: #fff; cursor: pointer; box-sizing: border-box; outline: none;'
				})) as HTMLSelectElement;

				const optionsList = ((locator.options && Array.isArray(locator.options) && locator.options.length > 0)
					? locator.options
					: ((activeNode && activeNode.options && activeNode.options.length > 0)
						? activeNode.options
						: [])) as ContextOption[];

				if (!currentVal || currentVal === 'None' || currentVal === 'Unassigned') {
					const defOpt = append(select, $('option', { value: '' }, '-- Select an option --')) as HTMLOptionElement;
					defOpt.selected = true;
				}

				if (optionsList && Array.isArray(optionsList) && optionsList.length > 0) {
					let matched = false;
					optionsList.forEach(op => {
						const valStr = typeof op === 'object' && op ? (op.value || op.id || op.name || JSON.stringify(op)) : String(op);
						const labelStr = typeof op === 'object' && op ? (op.label || op.name || op.title || valStr) : String(op);
						const opt = append(select, $('option', { value: valStr }, labelStr)) as HTMLOptionElement;
						if (currentVal && (valStr.toLowerCase() === currentVal.toLowerCase() || labelStr.toLowerCase() === currentVal.toLowerCase())) {
							opt.selected = true;
							matched = true;
						}
					});
					if (!matched && currentVal && currentVal !== 'None' && currentVal !== 'Unassigned') {
						const customOpt = append(select, $('option', { value: currentVal }, currentVal)) as HTMLOptionElement;
						customOpt.selected = true;
					}
				} else if (currentVal && currentVal !== 'None') {
					const currentOpt = append(select, $('option', { value: currentVal }, currentVal)) as HTMLOptionElement;
					currentOpt.selected = true;
				}

				locator.interactiveModifiedValue = select.value;
				select.onchange = () => { locator.interactiveModifiedValue = select.value; };
				select.onkeydown = (e) => {
					if (e.key === 'Enter') {
						e.preventDefault();
						locator.interactiveModifiedValue = select.value;
						this.sendMessage();
					}
				};
			} else if (fType === 'multiselect' || fType === 'tags') {
				let initialArr: string[] = [];
				if (Array.isArray(currentVal)) {
					initialArr = currentVal.map(s => String(s).trim());
				} else if (typeof currentVal === 'string') {
					const tr = currentVal.trim();
					if (tr.startsWith('[')) {
						try {
							const parsed = JSON.parse(tr);
							if (Array.isArray(parsed)) { initialArr = parsed.map((s: unknown) => String(s).trim()); }
						} catch { }
					} else if (tr && tr !== 'None' && tr !== 'null' && tr !== 'undefined') {
						initialArr = tr.split(/[,;\n]+/).map(s => s.trim()).filter(Boolean);
					}
				}
				const selectedSet = new Set<string>(initialArr);

				const rawOptions = ((locator.options && Array.isArray(locator.options) && locator.options.length > 0)
					? locator.options
					: ((activeNode && activeNode.options && activeNode.options.length > 0)
						? activeNode.options
						: [])) as ContextOption[];

				const optionStrings: string[] = rawOptions.map(o => typeof o === 'object' && o ? (o.value || o.name || o.label || String(o)) : String(o));
				selectedSet.forEach(item => {
					if (!optionStrings.includes(item)) {
						optionStrings.push(item);
					}
				});

				const multiWrapper = append(editorBox, $('div.multiselect-interactive-container', {
					style: 'display: flex; flex-direction: column; gap: 8px; width: 100%;'
				}));

				const chipsArea = append(multiWrapper, $('div', {
					style: 'display: flex; flex-wrap: wrap; gap: 6px; padding: 4px 0;'
				}));

				const countRow = append(multiWrapper, $('div', {
					style: 'display: flex; align-items: center; justify-content: space-between; font-size: 10.5px; opacity: 0.65; padding: 0 2px;'
				}));
				const countLabel = append(countRow, $('span'));

				const updateMultiState = () => {
					locator.interactiveModifiedValue = JSON.stringify(Array.from(selectedSet));
					countLabel.textContent = `${selectedSet.size} option${selectedSet.size === 1 ? '' : 's'} selected`;
					renderChips();
				};

				const renderChips = () => {
					chipsArea.textContent = '';
					if (optionStrings.length === 0) {
						append(chipsArea, $('span', { style: 'font-size: 11px; opacity: 0.45; font-style: italic;' }, 'No options defined'));
						return;
					}
					optionStrings.forEach(opt => {
						const isSelected = selectedSet.has(opt);
						const chip = append(chipsArea, $('div.interactive-tag-chip', {
							style: `display: inline-flex; align-items: center; gap: 5px; padding: 4px 10px; border-radius: 12px; font-size: 11px; cursor: pointer; user-select: none; transition: all 0.15s ease; ${isSelected
								? 'background: rgba(99, 102, 241, 0.22); border: 1px solid rgba(99, 102, 241, 0.55); color: #a5b4fc; font-weight: 600;'
								: 'background: rgba(255, 255, 255, 0.05); border: 1px solid rgba(255, 255, 255, 0.12); color: rgba(255, 255, 255, 0.65); font-weight: 400;'
								}`
						}));
						append(chip, $('span', {
							style: `font-size: 11px; font-weight: bold; ${isSelected ? 'color: #818cf8;' : 'opacity: 0.4;'}`
						}, isSelected ? '✓' : '+'));
						append(chip, $('span', {}, opt));

						chip.onmouseenter = () => {
							chip.style.opacity = '1';
							if (!isSelected) { chip.style.background = 'rgba(255, 255, 255, 0.09)'; }
						};
						chip.onmouseleave = () => {
							if (!isSelected) { chip.style.background = 'rgba(255, 255, 255, 0.05)'; }
						};
						chip.onclick = (e) => {
							e.preventDefault();
							e.stopPropagation();
							if (selectedSet.has(opt)) {
								selectedSet.delete(opt);
							} else {
								selectedSet.add(opt);
							}
							updateMultiState();
						};
					});
				};

				updateMultiState();
			} else if (fType === 'attachment') {
				interface IAttachmentItem {
					name: string;
					size?: number;
				}
				let existingFiles: IAttachmentItem[] = [];
				if (currentVal && currentVal !== 'None' && currentVal !== 'null' && currentVal !== 'undefined') {
					if (typeof currentVal === 'string' && currentVal.trim().startsWith('[')) {
						try {
							const parsed = JSON.parse(currentVal);
							if (Array.isArray(parsed)) {
								existingFiles = parsed.map((item: { name?: string; size?: unknown }) => ({
									name: item.name || String(item),
									size: typeof item.size === 'number' ? item.size : undefined
								}));
							}
						} catch { }
					} else {
						existingFiles = [{ name: String(currentVal).trim() }];
					}
				}

				const markedForDeletion = new Set<string>();
				const stagedNewFiles: Array<{ name: string; size?: number; sourceUri?: URI }> = [];

				const formatSize = (size?: number): string => {
					if (!size || size <= 0) { return ''; }
					if (size < 1024) { return `${size} B`; }
					if (size < 1024 * 1024) { return `${(size / 1024).toFixed(1)} KB`; }
					return `${(size / (1024 * 1024)).toFixed(1)} MB`;
				};

				const appendFileIcon = (container: HTMLElement, fileName: string) => {
					const isImg = /\.(png|jpe?g|gif|webp|svg)$/i.test(fileName);
					const isPdf = /\.pdf$/i.test(fileName);
					if (isImg) {
						append(container, $('span.codicon.codicon-file-media', { style: 'font-size: 13px; color: #10b981; flex-shrink: 0;' }));
					} else if (isPdf) {
						append(container, $('span.codicon.codicon-file-pdf', { style: 'font-size: 13px; color: #ef4444; flex-shrink: 0;' }));
					} else {
						append(container, $('span.codicon.codicon-file', { style: 'font-size: 13px; color: #38bdf8; flex-shrink: 0;' }));
					}
				};

				const attachWrapper = append(editorBox, $('.centered-chat-attachment-editor'));
				attachWrapper.style.display = 'flex';
				attachWrapper.style.flexDirection = 'column';
				attachWrapper.style.gap = '8px';
				attachWrapper.style.width = '100%';

				// 1. Existing Attachments List
				const existingSection = append(attachWrapper, $('div'));
				existingSection.style.display = 'flex';
				existingSection.style.flexDirection = 'column';
				existingSection.style.gap = '4px';

				const existingHeader = append(existingSection, $('div'));
				existingHeader.style.display = 'flex';
				existingHeader.style.justifyContent = 'space-between';
				existingHeader.style.alignItems = 'center';

				const existingTitle = append(existingHeader, $('span'));
				existingTitle.style.fontSize = '10px';
				existingTitle.style.fontWeight = '700';
				existingTitle.style.opacity = '0.7';
				existingTitle.style.textTransform = 'uppercase';
				existingTitle.style.letterSpacing = '0.03em';
				existingTitle.textContent = `Existing Attachments (${existingFiles.length}):`;

				const existingListEl = append(existingSection, $('div'));
				existingListEl.style.display = 'flex';
				existingListEl.style.flexWrap = 'wrap';
				existingListEl.style.gap = '6px';

				// 2. Staged New Attachments List
				const stagedSection = append(attachWrapper, $('div'));
				stagedSection.style.display = 'flex';
				stagedSection.style.flexDirection = 'column';
				stagedSection.style.gap = '4px';

				const stagedHeader = append(stagedSection, $('div'));
				stagedHeader.style.display = 'flex';
				stagedHeader.style.justifyContent = 'space-between';
				stagedHeader.style.alignItems = 'center';

				const stagedTitle = append(stagedHeader, $('span'));
				stagedTitle.style.fontSize = '10px';
				stagedTitle.style.fontWeight = '700';
				stagedTitle.style.color = '#10b981';
				stagedTitle.style.textTransform = 'uppercase';
				stagedTitle.style.letterSpacing = '0.03em';
				stagedTitle.textContent = 'Staged to Add (0):';

				const stagedListEl = append(stagedSection, $('div'));
				stagedListEl.style.display = 'flex';
				stagedListEl.style.flexWrap = 'wrap';
				stagedListEl.style.gap = '6px';

				// 3. Dropzone & Browse Box
				const dropzone = append(attachWrapper, $('.attachment-dropzone-box'));
				dropzone.style.display = 'flex';
				dropzone.style.flexDirection = 'column';
				dropzone.style.alignItems = 'center';
				dropzone.style.justifyContent = 'center';
				dropzone.style.gap = '4px';
				dropzone.style.padding = '10px 14px';
				dropzone.style.borderRadius = '5px';
				dropzone.style.border = '1px dashed rgba(255, 255, 255, 0.2)';
				dropzone.style.background = 'rgba(255, 255, 255, 0.02)';
				dropzone.style.cursor = 'pointer';
				dropzone.style.transition = 'all 0.15s ease';

				const dzTopRow = append(dropzone, $('div'));
				dzTopRow.style.display = 'flex';
				dzTopRow.style.alignItems = 'center';
				dzTopRow.style.gap = '6px';

				const cloudIcon = append(dzTopRow, $('span.codicon.codicon-cloud-upload'));
				cloudIcon.style.fontSize = '16px';
				cloudIcon.style.color = '#38bdf8';

				const dzPrompt = append(dzTopRow, $('span', { style: 'font-size: 11px; font-weight: 500;' }));
				append(dzPrompt, $('span', {}, 'Drag & drop files here, or '));
				append(dzPrompt, $('span', { style: 'color: #38bdf8; text-decoration: underline;' }, 'browse files...'));

				const dzHint = append(dropzone, $('div'));
				dzHint.style.fontSize = '9.5px';
				dzHint.style.opacity = '0.5';
				dzHint.textContent = 'Files will be copied to ticket attachments and submitted to AI';

				// 4. Diff & Action Summary Banner
				const diffBanner = append(attachWrapper, $('div'));
				diffBanner.style.display = 'flex';
				diffBanner.style.flexDirection = 'column';
				diffBanner.style.gap = '3px';
				diffBanner.style.padding = '5px 8px';
				diffBanner.style.borderRadius = '4px';
				diffBanner.style.background = 'rgba(0, 0, 0, 0.2)';
				diffBanner.style.border = '1px solid rgba(255, 255, 255, 0.06)';

				const syncInteractiveValue = () => {
					const surviving = existingFiles.filter(f => !markedForDeletion.has(f.name));
					const finalAll = [...surviving, ...stagedNewFiles.map(f => ({ name: f.name, size: f.size }))];
					if (markedForDeletion.size === 0 && stagedNewFiles.length === 0) {
						locator.interactiveModifiedValue = currentVal;
					} else {
						locator.interactiveModifiedValue = JSON.stringify(finalAll);
					}
					renderDiffBanner();
				};

				const renderExistingList = () => {
					existingListEl.textContent = '';
					existingTitle.textContent = `Existing Attachments (${existingFiles.length}):`;
					if (existingFiles.length === 0) {
						const empty = append(existingListEl, $('div'));
						empty.style.fontSize = '10.5px';
						empty.style.opacity = '0.45';
						empty.style.fontStyle = 'italic';
						empty.textContent = 'No existing attachments.';
						return;
					}

					existingFiles.forEach(f => {
						const isMarked = markedForDeletion.has(f.name);
						const card = append(existingListEl, $('.attachment-file-chip'));
						card.style.display = 'inline-flex';
						card.style.alignItems = 'center';
						card.style.gap = '6px';
						card.style.padding = '3px 8px';
						card.style.borderRadius = '4px';
						card.style.transition = 'all 0.15s ease';

						if (isMarked) {
							card.style.background = 'rgba(239, 68, 68, 0.14)';
							card.style.border = '1px dashed rgba(239, 68, 68, 0.45)';

							const delBadge = append(card, $('span'));
							delBadge.style.fontSize = '8.5px';
							delBadge.style.fontWeight = '700';
							delBadge.style.color = '#ef4444';
							delBadge.style.background = 'rgba(239, 68, 68, 0.2)';
							delBadge.style.padding = '1px 4px';
							delBadge.style.borderRadius = '2px';
							delBadge.textContent = 'TO DELETE';

							const nameSpan = append(card, $('span'));
							nameSpan.style.fontSize = '11px';
							nameSpan.style.textDecoration = 'line-through';
							nameSpan.style.color = '#fca5a5';
							nameSpan.style.opacity = '0.7';
							nameSpan.style.maxWidth = '150px';
							nameSpan.style.overflow = 'hidden';
							nameSpan.style.textOverflow = 'ellipsis';
							nameSpan.style.whiteSpace = 'nowrap';
							nameSpan.textContent = f.name;

							const undoBtn = append(card, $('span'));
							undoBtn.style.fontSize = '10px';
							undoBtn.style.color = '#38bdf8';
							undoBtn.style.cursor = 'pointer';
							undoBtn.style.padding = '1px 4px';
							undoBtn.style.borderRadius = '2px';
							undoBtn.style.background = 'rgba(56, 189, 248, 0.1)';
							undoBtn.style.marginLeft = '2px';
							undoBtn.textContent = '\u21BA Undo';
							undoBtn.title = 'Restore attachment';
							undoBtn.onclick = (e) => {
								e.stopPropagation();
								markedForDeletion.delete(f.name);
								renderExistingList();
								syncInteractiveValue();
							};
						} else {
							card.style.background = 'rgba(255, 255, 255, 0.05)';
							card.style.border = '1px solid rgba(255, 255, 255, 0.1)';

							appendFileIcon(card, f.name);

							const nameSpan = append(card, $('span'));
							nameSpan.style.fontSize = '11px';
							nameSpan.style.fontWeight = '500';
							nameSpan.style.color = 'var(--vscode-editor-foreground)';
							nameSpan.style.maxWidth = '160px';
							nameSpan.style.overflow = 'hidden';
							nameSpan.style.textOverflow = 'ellipsis';
							nameSpan.style.whiteSpace = 'nowrap';
							nameSpan.textContent = f.name;

							if (f.size) {
								const sizeSpan = append(card, $('span'));
								sizeSpan.style.fontSize = '9px';
								sizeSpan.style.opacity = '0.5';
								sizeSpan.textContent = `(${formatSize(f.size)})`;
							}

							const removeBtn = append(card, $('span'));
							removeBtn.style.fontSize = '9.5px';
							removeBtn.style.color = '#f87171';
							removeBtn.style.cursor = 'pointer';
							removeBtn.style.padding = '1px 5px';
							removeBtn.style.borderRadius = '3px';
							removeBtn.style.background = 'rgba(239, 68, 68, 0.1)';
							removeBtn.style.border = '1px solid rgba(239, 68, 68, 0.25)';
							removeBtn.style.marginLeft = '4px';
							removeBtn.textContent = '\u2715 Remove';
							removeBtn.title = 'Mark for deletion with AI';
							removeBtn.onclick = (e) => {
								e.stopPropagation();
								markedForDeletion.add(f.name);
								renderExistingList();
								syncInteractiveValue();
							};
						}
					});
				};

				const renderStagedList = () => {
					stagedListEl.textContent = '';
					stagedTitle.textContent = `Staged to Add (${stagedNewFiles.length}):`;
					if (stagedNewFiles.length === 0) {
						stagedSection.style.display = 'none';
						return;
					}
					stagedSection.style.display = 'flex';

					stagedNewFiles.forEach((f, idx) => {
						const card = append(stagedListEl, $('.attachment-file-chip'));
						card.style.display = 'inline-flex';
						card.style.alignItems = 'center';
						card.style.gap = '6px';
						card.style.padding = '3px 8px';
						card.style.borderRadius = '4px';
						card.style.background = 'rgba(16, 185, 129, 0.12)';
						card.style.border = '1px solid rgba(16, 185, 129, 0.3)';

						const addBadge = append(card, $('span'));
						addBadge.style.fontSize = '8.5px';
						addBadge.style.fontWeight = '700';
						addBadge.style.color = '#10b981';
						addBadge.style.background = 'rgba(16, 185, 129, 0.2)';
						addBadge.style.padding = '1px 4px';
						addBadge.style.borderRadius = '2px';
						addBadge.textContent = '+ ADD';

						appendFileIcon(card, f.name);

						const nameSpan = append(card, $('span'));
						nameSpan.style.fontSize = '11px';
						nameSpan.style.fontWeight = '500';
						nameSpan.style.color = '#6ee7b7';
						nameSpan.style.maxWidth = '160px';
						nameSpan.style.overflow = 'hidden';
						nameSpan.style.textOverflow = 'ellipsis';
						nameSpan.style.whiteSpace = 'nowrap';
						nameSpan.textContent = f.name;

						if (f.size) {
							const sizeSpan = append(card, $('span'));
							sizeSpan.style.fontSize = '9px';
							sizeSpan.style.opacity = '0.6';
							sizeSpan.textContent = `(${formatSize(f.size)})`;
						}

						const cancelBtn = append(card, $('span'));
						cancelBtn.style.fontSize = '11px';
						cancelBtn.style.cursor = 'pointer';
						cancelBtn.style.opacity = '0.7';
						cancelBtn.style.marginLeft = '3px';
						cancelBtn.textContent = '\u2715';
						cancelBtn.title = 'Cancel staged addition';
						cancelBtn.onclick = (e) => {
							e.stopPropagation();
							stagedNewFiles.splice(idx, 1);
							renderStagedList();
							syncInteractiveValue();
						};
					});
				};

				const renderDiffBanner = () => {
					diffBanner.textContent = '';
					const hasChanges = markedForDeletion.size > 0 || stagedNewFiles.length > 0;
					if (!hasChanges) {
						const emptyHint = append(diffBanner, $('div'));
						emptyHint.style.fontSize = '9.5px';
						emptyHint.style.opacity = '0.45';
						emptyHint.style.fontStyle = 'italic';
						emptyHint.textContent = 'No pending attachment changes. Use Remove or Browse/Drop to modify.';
						return;
					}

					const changesRow = append(diffBanner, $('div'));
					changesRow.style.display = 'flex';
					changesRow.style.alignItems = 'center';
					changesRow.style.gap = '8px';
					changesRow.style.flexWrap = 'wrap';

					if (stagedNewFiles.length > 0) {
						const addTag = append(changesRow, $('span'));
						addTag.style.fontSize = '10px';
						addTag.style.fontWeight = '600';
						addTag.style.color = '#10b981';
						addTag.textContent = `+ Added: [${stagedNewFiles.map(f => f.name).join(', ')}]`;
					}

					if (markedForDeletion.size > 0) {
						const delTag = append(changesRow, $('span'));
						delTag.style.fontSize = '10px';
						delTag.style.fontWeight = '600';
						delTag.style.color = '#ef4444';
						delTag.textContent = `- Removed: [${Array.from(markedForDeletion).join(', ')}]`;
					}

					const hint = append(diffBanner, $('div'));
					hint.style.fontSize = '9px';
					hint.style.opacity = '0.6';
					hint.textContent = '\u2726 Press Enter or Send below to instruct the AI agent to apply these changes.';
				};

				const processIncomingFiles = async (items: Array<{ uri: URI; name: string }>) => {
					if (!items || items.length === 0) { return; }
					try {
						let targetAttachmentsDir: URI | undefined = undefined;
						let ticketFolderUri: URI | undefined = undefined;
						if (!locator.entityUri && (locator.workspaceId || locator.ticketId)) {
							try {
								const wsUri = await this.ticketDataEngine.findWorkspaceUri(locator.workspaceId, locator.ticketId);
								if (wsUri && locator.ticketId) {
									const paths = await this.ticketDataEngine.resolveTicketPaths(wsUri, locator.ticketId);
									if (paths) {
										locator.entityUri = paths.folderUri.toString();
									}
								}
							} catch { }
						}
						if (locator.entityUri) {
							const baseUri = locator.entityUri.includes('://') ? URI.parse(locator.entityUri) : URI.file(locator.entityUri);
							ticketFolderUri = baseUri;
							targetAttachmentsDir = URI.joinPath(baseUri, 'attachments');
							if (!(await this.fileService.exists(targetAttachmentsDir))) {
								await this.fileService.createFolder(targetAttachmentsDir);
							}
						}

						for (const item of items) {
							let fileSize = 0;
							if (targetAttachmentsDir) {
								const targetFileUri = URI.joinPath(targetAttachmentsDir, item.name);
								const copy = () => this.fileService.copy(item.uri, targetFileUri, true);
								await (ticketFolderUri ? withTicketAttachmentChange(this.fileService, ticketFolderUri, 'User', copy) : copy());
								const stat = await this.fileService.stat(targetFileUri);
								fileSize = stat.size;
							} else {
								try {
									const stat = await this.fileService.stat(item.uri);
									fileSize = stat.size;
								} catch { }
							}
							if (markedForDeletion.has(item.name)) {
								markedForDeletion.delete(item.name);
							}
							if (!stagedNewFiles.some(f => f.name === item.name)) {
								stagedNewFiles.push({ name: item.name, size: fileSize, sourceUri: item.uri });
							}
						}
						renderExistingList();
						renderStagedList();
						syncInteractiveValue();
					} catch (err) {
						this.notificationService.error(`Failed to stage attachment: ${String(err)}`);
					}
				};

				dropzone.onclick = async (e) => {
					e.preventDefault();
					e.stopPropagation();
					try {
						const picked = await this.fileDialogService.showOpenDialog({
							canSelectFiles: true,
							canSelectFolders: false,
							canSelectMany: true,
							title: 'Select Attachments to Add'
						});
						if (picked && picked.length > 0) {
							const items = picked.map(p => ({
								uri: p,
								name: p.path.split('/').filter(Boolean).pop() || 'file'
							}));
							await processIncomingFiles(items);
						}
					} catch (err) {
						console.error('Failed to open file dialog:', err);
						this.notificationService.error(`Failed to select files: ${String(err)}`);
					}
				};

				dropzone.ondragover = (e) => {
					e.preventDefault();
					e.stopPropagation();
					dropzone.style.borderColor = '#38bdf8';
					dropzone.style.background = 'rgba(56, 189, 248, 0.08)';
				};
				dropzone.ondragleave = (e) => {
					e.preventDefault();
					e.stopPropagation();
					dropzone.style.borderColor = 'rgba(255, 255, 255, 0.2)';
					dropzone.style.background = 'rgba(255, 255, 255, 0.02)';
				};
				dropzone.ondrop = async (e) => {
					e.preventDefault();
					e.stopPropagation();
					dropzone.style.borderColor = 'rgba(255, 255, 255, 0.2)';
					dropzone.style.background = 'rgba(255, 255, 255, 0.02)';
					if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
						const items: Array<{ uri: URI; name: string }> = [];
						for (let i = 0; i < e.dataTransfer.files.length; i++) {
							const f = e.dataTransfer.files[i];
							const filePath = (f as File & { path?: string }).path;
							if (filePath) {
								items.push({
									uri: URI.file(filePath),
									name: f.name
								});
							}
						}
						if (items.length > 0) {
							await processIncomingFiles(items);
						}
					}
				};

				renderExistingList();
				renderStagedList();
				renderDiffBanner();
			} else if (fType === 'textarea') {
				const ta = append(editorBox, $('textarea.monaco-inputbox', {
					style: 'width: 100%; min-height: 62px; max-height: 200px; padding: 6px 8px; font-size: 11.5px; line-height: 1.45; font-family: var(--vscode-editor-font-family, monospace); background: rgba(255,255,255,0.06); border: 1px solid rgba(255,255,255,0.12); border-radius: 4px; color: #fff; resize: vertical; box-sizing: border-box;'
				})) as HTMLTextAreaElement;
				ta.rows = 3;
				ta.value = editableValue;
				ta.placeholder = isNoneOrUnassigned ? currentVal : '';
				ta.onfocus = () => this.recordLastActiveEditable(ta);
				ta.onkeyup = () => this.recordLastActiveEditable(ta);
				ta.onmouseup = () => this.recordLastActiveEditable(ta);
				ta.onselect = () => this.recordLastActiveEditable(ta);
				ta.oninput = () => {
					locator.interactiveModifiedValue = ta.value;
					this.recordLastActiveEditable(ta);
				};
				this.recordLastActiveEditable(ta);
			} else {
				const txt = append(editorBox, $('input.monaco-inputbox', {
					style: 'width: 100%; padding: 4px 8px; font-size: 11.5px; background: rgba(255,255,255,0.06); border: 1px solid rgba(255,255,255,0.12); border-radius: 4px; color: #fff; box-sizing: border-box;'
				})) as HTMLInputElement;
				txt.type = 'text';
				txt.value = editableValue;
				txt.placeholder = isNoneOrUnassigned ? currentVal : '';
				txt.onfocus = () => this.recordLastActiveEditable(txt);
				txt.onkeyup = () => this.recordLastActiveEditable(txt);
				txt.onmouseup = () => this.recordLastActiveEditable(txt);
				txt.onselect = () => this.recordLastActiveEditable(txt);
				txt.oninput = () => {
					locator.interactiveModifiedValue = txt.value;
					this.recordLastActiveEditable(txt);
				};
				this.recordLastActiveEditable(txt);
			}
		}
	}

	/**
	 * CI-147: this Agent Central lives in a side bar view (`host`): no floating window, no drag / zen / close, and the
	 * chips of the current tab and its selection above the input.
	 */
	public attachDocked(host: HTMLElement): void {
		this.dockedHost = host;
		if (!this.focusTracker) {
			this.focusTracker = this._register(this.instantiationService.createInstance(AgentFocusTracker));
			this._register(this.focusTracker.onDidChange(() => this.renderFocusChips()));
		}
	}

	public get isDocked(): boolean {
		return !!this.dockedHost;
	}

	/**
	 * DEMOW-0159 (items 3 and 4): the entry point of the Agent Central inside a Reader card (readerChatHost.ts). It is
	 * docked in the card's chat box like the side bar view, but it
	 *   - opens a NEW, empty conversation of its own (see {@link getOrCreateCurrentSession}): a ticket that opens shows
	 *     an empty chat instead of the last conversation, and the earlier conversations stay in History;
	 *   - does NOT take the focus when the ticket opens, so a key binding such as Cmd+Shift+P still opens the Command
	 *     Palette (a click into the input box, or "Ask AI", still puts the cursor there and typing works as usual).
	 * The floating panel and the side bar view keep `attachDocked` + `show` and look and behave exactly as before.
	 */
	public attachDockedForReader(host: HTMLElement, options?: { readonly key?: string; readonly notes?: IReaderNotesTarget }): void {
		this.readerKey = (options?.key ?? '').trim() || undefined;
		this.readerNotes = options?.notes;
		this.inReader = true;
		this.attachDocked(host);
		this.show();
	}

	/** Reader card 10: this chat is inside a Reader card: no "Agent Central" in its header, its chips and pickers fold into one line. */
	private inReader = false;
	private readerLine: HTMLButtonElement | undefined;
	/** Picks messages for a note, and the place the note goes to. */
	private readerPick: ReaderChatPick | undefined;
	private readerNotes: IReaderNotesTarget | undefined;
	private inputArea: HTMLElement | undefined;

	/** The line under the input (only in a Reader card): a click shows the chips and the pickers, a click again folds them away. */
	private addReaderLine(inputArea: HTMLElement, controlsRow: HTMLElement): void {
		this.element?.classList.add('agent-central-in-reader');
		controlsRow.id = `agent-central-reader-settings-${Date.now()}`;
		const line = this.readerLine = append(inputArea, $<HTMLButtonElement>('button.agent-central-reader-line', { type: 'button', 'aria-controls': controlsRow.id }));
		append(line, $('span' + ThemeIcon.asCSSSelector(Codicon.chevronRight)));
		append(line, $('span.agent-central-reader-line-text'));
		this.viewDisposables.add(addDisposableListener(line, 'mousedown', e => e.preventDefault())); // the cursor stays in the input
		this.viewDisposables.add(addDisposableListener(line, 'mouseenter', () => this.refreshReaderLine()));
		this.viewDisposables.add(addDisposableListener(line, 'click', () => this.openReaderLine(line.getAttribute('aria-expanded') !== 'true')));
		this.viewDisposables.add(toDisposable(() => { this.readerLine = undefined; this.inputArea = undefined; }));
		const messages = this.messagesContainer;
		if (messages && typeof mainWindow.ResizeObserver === 'function') {
			// whoever looked at the latest message still does when the room of the messages changes
			let height = messages.clientHeight;
			const observer = new mainWindow.ResizeObserver(() => {
				// (the scroll event of one step of a drag comes after the next step: the height before tells it)
				if (!this.messagesScroll || this.messagesScroll.atBottom || messages.scrollHeight - messages.scrollTop - height < 24) {
					messages.scrollTop = messages.scrollHeight;
				}
				height = messages.clientHeight;
			});
			observer.observe(messages);
			this.viewDisposables.add(toDisposable(() => observer.disconnect()));
		}
		this.openReaderLine(false);
	}

	private openReaderLine(open: boolean): void {
		if (!this.readerLine) {
			return;
		}
		this.element?.classList.toggle('agent-central-reader-folded', !open);
		this.readerLine.setAttribute('aria-expanded', String(open));
		const icon = this.readerLine.firstElementChild!;
		icon.className = ThemeIcon.asClassName(open ? Codicon.chevronDown : Codicon.chevronRight);
		this.refreshReaderLine();
	}

	private refreshReaderLine(): void {
		const line = this.readerLine;
		if (!line) {
			return;
		}
		const tab = this.focusTracker?.tab, selection = tab && this.focusTracker?.selection;
		const memory = this.memoryChip?.state;
		const parts: IReaderLineParts = {
			material: this.readerMaterialOn ? this.readerMaterial?.label() : undefined,
			ticketId: tab?.ticketId, tab: tab && describeTabChip(tab),
			selection: tab && selection ? describeSelectionChip(selection, tab.ticketId) : undefined,
			model: this.activeModelId || undefined, thinking: THINKING_LABELS[this.currentThinking()],
			workspace: this.centralWorkspaceCode(), memory: memory?.label
		};
		const text = readerLineText(parts);
		line.lastElementChild!.textContent = text;
		line.title = `${readerLineTooltip(parts)}\n\nClick to ${line.getAttribute('aria-expanded') === 'true' ? 'hide' : 'change'} these.`;
		line.setAttribute('aria-label', `Settings of this chat: ${text}`);
	}

	/** Reader card 10: no message is picked for a note any more. */
	clearReaderPicked(): void {
		this.readerPick?.clear();
	}

	/** Reader card 10: the parts of this chat that keep their own height (all but the messages). */
	public get readerFixedParts(): HTMLElement[] {
		return [this.element?.firstElementChild as HTMLElement | null | undefined, this.voiceNotice, this.inputArea].filter((e): e is HTMLElement => !!e);
	}

	/**
	 * DEMOW-0159 (items 3 and 4): whether showing this Agent Central takes the focus for its input box. A card that
	 * only opens keeps the focus out of the chat; an "Ask AI" (a context that carries the prompt to write) does take it.
	 */
	private readerTakesFocus(context?: ICenteredChatOpenContext): boolean {
		return !this.readerKey || !!context;
	}

	/**
	 * DEMOW-0159 (the chat understands the material): a Reader card hands its chat what it shows (readerChatHost.ts calls
	 * this when the card opens and when the reader moves to another page or file). Every question of this chat then carries
	 * that material; the chip above the input names it. Pressing the chip's cross turns it off (`readerMaterialOn`), and a
	 * card that opens again turns it back on (`options.reopen`, DEMOW-0159 card 6, B: a page turn, a zoom, another file or
	 * a new note do NOT turn it back on - only the card opening does). A chat that gets no provider keeps its old look
	 * and content.
	 */
	public setReaderMaterial(provider: IReaderMaterialProvider | undefined, options?: { readonly reopen?: boolean }): void {
		this.readerMaterial = provider;
		if (provider && options?.reopen !== false) {
			this.readerMaterialOn = true; // opening the ticket again brings the material back
		}
		this.renderFocusChips();
	}

	/**
	 * DEMOW-0159: the material of one question (undefined: this chat has none, the user turned it off, or no file is
	 * open). It is kept with the chat so its `reader_material` call can search and read the file while the answer runs.
	 */
	private async readerMaterialFor(chatSessionId: string | undefined): Promise<IReaderMaterialSend | undefined> {
		// DEMOW-0163: the material of one answer is bound to that answer (its chat session) BEFORE the file is read, so
		// the answer has a binding whatever happens below: an answer always uses the material bound to it (also when the
		// material is off or cannot be read), never the material of another answer. Two Reader cards open at once each
		// bind their own answers in their own chat; `lastMaterial` is only the fallback of a call without an answer.
		if (chatSessionId !== undefined) {
			this.answerMaterial.set(chatSessionId, undefined);
		}
		if (!this.readerMaterial || !this.readerMaterialOn) {
			return undefined;
		}
		try {
			const send = await this.readerMaterial.send();
			if (!send) {
				return undefined; // no file open right now
			}
			this.lastMaterial = send;
			if (chatSessionId !== undefined) {
				this.answerMaterial.set(chatSessionId, send);
			}
			return send;
		} catch {
			return undefined; // a file that cannot be read: the answer goes on without the material
		}
	}

	/** DEMOW-0159: one `reader_material` call of a material (search a term, or read given pages). */
	private async runReaderMaterial(chatSessionId: string | undefined, args: Record<string, unknown>): Promise<IToolResult> {
		// DEMOW-0163: the material bound to this answer first (set when the answer began, see readerMaterialFor); a call
		// that has no answer at all falls back to the last material this chat saw
		const send = chatSessionId === undefined ? this.lastMaterial : this.answerMaterial.get(chatSessionId);
		const text = send ? await send.run(args) : 'This chat has no material of a Reader card to search or read.';
		return { content: [{ kind: 'text', value: text }] };
	}

	/** CI-147: a Build with AI / ticket AI button opened this chat: its ticket is the tab chip again (if removed). */
	public restoreFocusTab(): void {
		this.focusTracker?.restoreTab();
	}

	/**
	 * CI-147: Build with AI opens the chat on its ticket: a context tag a ticket page's AI button left in the input
	 * (`[Workspace: W | Ticket: T | Target: F] `, nothing typed after it) is removed; anything the user typed stays.
	 */
	public clearPrefilledContextTag(): void {
		if (this.inputField && /^\s*\[[^\]\n]*\]\s*$/.test(this.inputField.value)) {
			this.inputField.value = '';
		}
		if (this.activeContextLocator) {
			this.setContextLocator(null);
		}
	}

	private static readonly VIEW_ICONS: { readonly [view in AgentFocusView]: ThemeIcon } = { workflow: WORKFLOW_ICON, details: Codicon.layoutPanelLeft, board: Codicon.project };

	/** CI-147: the chips above the input: the current tab (pin, remove) and the selection in it (remove). */
	private renderFocusChips(): void {
		const box = this.focusChipsContainer;
		if (!box) {
			return;
		}
		box.textContent = '';
		this.refreshReaderLine();
		const tracker = this.focusTracker;
		const tab = tracker?.tab;
		const chip = (cls: string, icon: ThemeIcon, label: string, text: string, tooltip: string) => {
			const el = append(box, $(`.agent-central-focus-chip.${cls}`, { title: tooltip }));
			append(el, $('span' + ThemeIcon.asCSSSelector(icon)));
			append(el, $('span.agent-central-focus-chip-label', undefined, label));
			append(el, $('span.agent-central-focus-chip-text', undefined, text));
			return el;
		};
		// DEMOW-0159: the material of a Reader card (the file it reads and the page it is on) is named here, above the
		// input; its cross takes the material out of the next questions (it comes back when the card opens again)
		const materialChipShown = !!this.readerMaterial && this.readerMaterialOn;
		if (materialChipShown && this.readerMaterial) {
			const label = this.readerMaterial.label();
			if (label) {
				const materialChip = append(box, $('.agent-central-focus-chip.agent-central-material-chip', { title: `The material of this question: ${label}` }));
				materialChip.setAttribute('data-reader-material', label);
				append(materialChip, $('span' + ThemeIcon.asCSSSelector(Codicon.book)));
				append(materialChip, $('span.agent-central-focus-chip-text', undefined, label));
				const cross = append(materialChip, $<HTMLButtonElement>('button.agent-central-focus-chip-btn.agent-central-remove-material-btn', { type: 'button', title: 'Remove: do not send this material with your questions (it comes back when you open the ticket again)', 'aria-label': 'Remove the material' }));
				append(cross, $('span' + ThemeIcon.asCSSSelector(Codicon.close)));
				cross.onclick = e => {
					e.stopPropagation();
					this.readerMaterialOn = false;
					this.renderFocusChips();
				};
			}
		}
		// CI-217: the workspace Agent Central works for now (its grants on protected locations count): always visible
		const ws = this.centralWorkspaceCode();
		// CI-222: the chat's memory follows it (when no place was chosen): the chip says where it goes now
		void this.memoryChip?.refresh();
		// UI-201: the workspace is shown (and chosen) by the "Workspace" chip under the input
		this.workspaceChip?.refresh();
		void ws;
		if (!tracker || !tab) {
			// the material chip alone still shows (a Reader chat with no tab of its own)
			box.style.display = materialChipShown ? '' : 'none';
			return;
		}
		box.style.display = '';
		const button = (parent: HTMLElement, cls: string, icon: ThemeIcon, tooltip: string, onClick: () => void, pressed?: boolean) => {
			const b = append(parent, $<HTMLButtonElement>(`button.agent-central-focus-chip-btn.${cls}`, { type: 'button', title: tooltip, 'aria-label': tooltip }));
			if (pressed !== undefined) {
				b.setAttribute('aria-pressed', pressed ? 'true' : 'false');
			}
			append(b, $('span' + ThemeIcon.asCSSSelector(icon)));
			b.onclick = e => {
				e.stopPropagation();
				onClick();
			};
		};
		const view = AGENT_FOCUS_VIEW_LABELS[tab.view];
		const tabChip = chip('agent-central-tab-chip', CenteredChatWidget.VIEW_ICONS[tab.view], tracker.pinned ? 'Pinned' : 'Current tab', describeTabChip(tab),
			`${tracker.pinned ? 'Pinned' : 'The tab you are looking at'}: ticket ${tab.ticketId}${tab.title ? ` "${tab.title}"` : ''}, ${view} view. It goes with your message so the AI knows what "this" means.`);
		tabChip.setAttribute('data-ticket-id', tab.ticketId);
		tabChip.setAttribute('data-view', tab.view);
		button(tabChip, 'agent-central-pin-btn', tracker.pinned ? Codicon.pinned : Codicon.pin, tracker.pinned ? 'Unpin: follow the tab you switch to again' : 'Pin: keep this ticket here when you switch tabs', () => tracker.setPinned(!tracker.pinned), tracker.pinned);
		button(tabChip, 'agent-central-remove-tab-btn', Codicon.close, 'Remove: do not send this tab with your messages (it comes back when you switch tabs)', () => tracker.removeTab());
		const sel: IAgentFocusSelection | undefined = tracker.selection;
		if (sel) {
			const selChip = chip('agent-central-selection-chip', sel.kind === 'card' ? Codicon.symbolField : sel.kind === 'board' ? Codicon.tag : Codicon.selection, 'Selected', describeSelectionChip(sel, tab.ticketId),
				'What you selected. The AI changes only this, unless you clearly ask for more.');
			selChip.setAttribute('data-kind', sel.kind);
			button(selChip, 'agent-central-remove-selection-btn', Codicon.close, 'Remove: do not send this selection (a new selection shows again)', () => tracker.removeSelection());
		}
	}

	public show(initialContext?: ICenteredChatOpenContext): void {
		if (this.element) {
			if (initialContext && !this.chatRendered) {
				this.pendingOpenContext = initialContext; // UI-182: used once the account's chats are on screen
			}
			if (initialContext) {
				if (initialContext.workspaceId || initialContext.ticketId || initialContext.field) {
					this.setContextLocator({
						workspaceId: initialContext.workspaceId,
						ticketId: initialContext.ticketId,
						field: initialContext.field,
						label: initialContext.label,
						fieldType: initialContext.fieldType,
						currentValue: initialContext.currentValue,
						preInjectedPrompt: initialContext.preInjectedPrompt,
						options: initialContext.options,
						hierarchyTree: initialContext.hierarchyTree,
						entityUri: initialContext.entityUri
					});
				}
				if (initialContext.prompt !== undefined && this.inputField) {
					this.fillInput(initialContext.prompt);
				}
				if (initialContext.autoSend) {
					setTimeout(() => {
						this.sendMessage();
					}, 80);
				}
			}
			// DEMOW-0159 (item 4): a card that only opens does not take the focus; "Ask AI" (a context with a prompt) does.
			if (this.readerTakesFocus(initialContext)) {
				this.inputField?.focus();
			}
			if (this.inputField?.value) {
				const len = this.inputField.value.length;
				this.inputField.setSelectionRange(len, len);
			}
			this.scrollToBottom();
			return;
		}
		// Clear any previous view session disposables
		this.viewDisposables.clear();

		const parent = this.dockedHost ?? this.layoutService.mainContainer;
		this.element = append(parent, $('.centered-chat-popup-container'));
		if (this.dockedHost) {
			this.element.classList.add('agent-central-docked');
		}

		// Titlebar / Header - AnyAgent Logo
		const header = append(this.element, $('.centered-chat-popup-header'));

		const title = append(header, $('.centered-chat-popup-title'));
		append(title, $('span.centered-chat-popup-title-icon'));
		// UI-132: "Agent Central" with the current chat's name under it (click the name to rename the chat)
		const titleStack = append(title, $('.centered-chat-popup-title-stack'));
		const titleText = append(titleStack, $('span.centered-chat-popup-title-text'));
		titleText.textContent = 'Agent Central';
		const chatNameBtn = append(titleStack, $<HTMLButtonElement>('button.centered-chat-popup-chat-name', { type: 'button' }));
		this.chatNameText = append(chatNameBtn, $('span.centered-chat-popup-chat-name-text'));
		append(chatNameBtn, $('span.centered-chat-popup-chat-name-edit' + ThemeIcon.asCSSSelector(Codicon.edit)));
		this.chatNameBtn = chatNameBtn;
		// UI-182: hidden until the account is confirmed (with New Chat, History and Memory)
		chatNameBtn.classList.add('agent-central-needs-account');
		this.viewDisposables.add(addDisposableListener(chatNameBtn, 'click', e => {
			e.stopPropagation();
			const session = this.sessions.find(s => s.id === this.currentSessionId);
			if (session) {
				this.beginRename(session, chatNameBtn, () => this.updateChatName());
			}
		}));

		const controls = append(header, $('.centered-chat-popup-controls'));
		controls.style.display = 'flex';
		controls.style.alignItems = 'center';
		controls.style.gap = '6px';

		// New Chat Button
		const newChatBtn = append(controls, $('button.centered-chat-header-btn.agent-central-needs-account'));
		append(newChatBtn, $('span' + ThemeIcon.asCSSSelector(Codicon.add)));
		append(newChatBtn, $('span.centered-chat-header-btn-label', {}, 'New Chat'));
		// CI-147: in the side bar the label hides when narrow (icon only), so the tooltip names the action
		newChatBtn.title = this.dockedHost ? 'New Chat' : 'Start a fresh conversation';
		newChatBtn.setAttribute('aria-label', 'New Chat');
		this.viewDisposables.add(addDisposableListener(newChatBtn, 'click', (e) => {
			e.stopPropagation();
			this.startNewSession();
		}));

		// History Button
		const historyBtn = append(controls, $('button.centered-chat-header-btn.agent-central-needs-account'));
		append(historyBtn, $('span' + ThemeIcon.asCSSSelector(Codicon.history)));
		append(historyBtn, $('span.centered-chat-header-btn-label', {}, 'History'));
		historyBtn.title = this.dockedHost ? 'History' : 'View and switch conversation history';
		historyBtn.setAttribute('aria-label', 'History');
		historyBtn.setAttribute('aria-expanded', 'false');
		this.historyBtn = historyBtn;
		this.viewDisposables.add(addDisposableListener(historyBtn, 'click', (e) => {
			e.stopPropagation();
			this.toggleHistoryDropdown();
		}));

		// UI-201: no Memory button here any more: the "Memory" chip under the input opens the same panel ("Manage memories")

		// Zen Toggle (Collapse) Button
		const toggleZenBtn = append(controls, $('.centered-chat-popup-zen-btn'));
		toggleZenBtn.style.cursor = 'pointer';
		// CI-147: the side bar view has no zen (collapse) mode
		toggleZenBtn.style.display = this.dockedHost ? 'none' : 'flex';
		toggleZenBtn.style.alignItems = 'center';
		toggleZenBtn.style.justifyContent = 'center';
		const zenIcon = append(toggleZenBtn, $('span.codicon.codicon-chrome-minimize'));

		this.viewDisposables.add(addDisposableListener(toggleZenBtn, 'click', async (e) => {
			e.stopPropagation();
			await this.toggleZenMode(zenIcon);
		}));

		// Close Button
		const closeBtn = append(controls, $('.centered-chat-popup-close-btn'));
		append(closeBtn, $('span.codicon.codicon-close'));
		if (this.dockedHost) {
			// the side bar view has its own close; the panel stays
			closeBtn.style.display = 'none';
		}
		this.viewDisposables.add(addDisposableListener(closeBtn, 'click', () => this.hide()));

		// Floating History Dropdown Container
		this.historyDropdown = append(this.element, $('.centered-chat-history-dropdown'));
		this.historyDropdown.style.display = 'none';

		// CI-161: the Memory panel (over the messages, below the header)
		this.memoryPanel = this.viewDisposables.add(this.instantiationService.createInstance(AgentMemoryPanel, this.element, {
			openChat: (sessionId: string) => {
				if (!this.sessions.some(x => x.id === sessionId)) {
					return false;
				}
				this.switchSession(sessionId);
				return true;
			},
			// CI-222: where this chat's memory goes, Shared, and its linked workspace
			groups: (onlyHere: boolean) => this.chatMemory.groups(this.currentSessionId, onlyHere),
			chatMemoryFiles: (key: string) => this.chatMemory.chatMemoryFiles(this.currentSessionId, key),
			deleteChatMemories: (key: string) => this.chatMemory.deleteChatMemories(this.currentSessionId, key),
			setPlaceDisconnected: (key: string, off: boolean) => this.chatMemory.setPlaceDisconnected(this.currentSessionId, key, off),
			setMemoryOff: (store: MemoryFolderStore, name: string, off: boolean) => this.chatMemory.setMemoryOff(this.currentSessionId, store, name, off),
			top: () => header.offsetHeight,
			askModel: (systemPrompt: string, userMessage: string, token: CancellationToken) => this.askChatModel(systemPrompt, userMessage, token)
		}));

		// Close History Dropdown on click outside
		this.viewDisposables.add(addDisposableListener(this.element, 'click', (e) => {
			if (this.isHistoryOpen && !historyBtn.contains(e.target as Node) && !this.historyDropdown?.contains(e.target as Node)) {
				this.closeHistoryDropdown();
			}
		}));

		// Messages Body
		this.messagesContainer = append(this.element, $('.centered-chat-popup-messages'));
		const messagesEl = this.messagesContainer;
		// UI-177: right-click on selected text of a message (user or AI): Copy, Make ticket...
		this.viewDisposables.add(this.selectionTicketService.attach(messagesEl, () => this.selectionTicketPlace()));
		this.viewDisposables.add(addDisposableListener(messagesEl, 'scroll', () => {
			// UI-131: only while on screen (a hidden view reads 0 for everything)
			if (messagesEl.clientHeight > 0) {
				this.messagesScroll = { top: messagesEl.scrollTop, atBottom: messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight < 24 };
			}
		}));

		// Load active conversation session or add welcome (UI-182: only once the account is confirmed, see syncAccessGate)
		this.chatRendered = false;
		this.pendingOpenContext = initialContext;

		// UI-121: a failed voice transcription: one line between the attachments and the input box (same look as the
		// UI-120 line, but in the layout so it never covers anything; it stays and has a Retry button)
		this.voiceNotice = append(this.element, $('.centered-chat-inline-notice.centered-chat-voice-notice'));
		this.voiceNotice.setAttribute('role', 'alert');

		// Input Section - Rounded bubble following Antigravity layout
		const inputArea = append(this.element, $('.centered-chat-popup-input-area'));

		// UI-120: small confirmations ("Started a new conversation", "Copied")
		// show here for a moment instead of a notification toast.
		this.inlineNotice = append(inputArea, $('.centered-chat-inline-notice'));
		this.inlineNotice.setAttribute('role', 'status');
		this.inlineNotice.setAttribute('aria-live', 'polite');

		// Track active editable element & caret position for speech-to-text dictation
		const updateActiveEditable = (e: Event) => {
			const target = e.target;
			if (isHTMLInputElement(target) || isHTMLTextAreaElement(target)) {
				this.recordLastActiveEditable(target);
			}
		};
		this.viewDisposables.add(addDisposableListener(this.element, 'focusin', updateActiveEditable));
		this.viewDisposables.add(addDisposableListener(this.element, 'keyup', updateActiveEditable));
		this.viewDisposables.add(addDisposableListener(this.element, 'mouseup', updateActiveEditable));
		this.viewDisposables.add(addDisposableListener(this.element, 'input', updateActiveEditable));
		this.viewDisposables.add(addDisposableListener(this.element, 'select', updateActiveEditable));

		// Hidden File Input
		const fileInput = document.createElement('input');
		fileInput.type = 'file';
		fileInput.multiple = true;
		fileInput.style.display = 'none';
		inputArea.appendChild(fileInput);

		// Voice Recording Pulse Timer Indicator
		this.recordingIndicator = append(inputArea, $('.centered-chat-popup-recording-indicator'));
		this.recordingIndicator.style.display = 'none';
		append(this.recordingIndicator, $('.centered-chat-popup-recording-dot'));
		this.recordingTimeSpan = append(this.recordingIndicator, $('span'));
		this.recordingTimeSpan.textContent = `0:00 / ${formatRecordingTime(MAX_RECORDING_SECONDS)}`;

		// CI-147: the current tab and the selection (side bar only)
		if (this.dockedHost) {
			this.focusChipsContainer = append(inputArea, $('.agent-central-focus-chips'));
			this.renderFocusChips();
		}

		// CI-210: the skills picked for this chat
		this.skillChips = append(inputArea, $('.skill-chips.agent-central-skill-chips'));
		this.viewDisposables.add(this.skillsService.onDidChange(() => this.renderSkillChips()));
		void this.skillsService.whenLoaded();

		// UI-129: the attachment chips sit inside the input box (with the context chips), so the box grows with them
		// and they can never be squeezed to a sliver by the message list. Hidden while there are none.
		this.attachmentsContainer = append(inputArea, $('.centered-chat-popup-attachments'));
		this.attachmentsContainer.setAttribute('role', 'list');
		this.attachmentsContainer.setAttribute('aria-label', 'Attachments');
		this.attachmentsContainer.style.display = 'none';

		// Context Locator Tag Bar (Cursor-style breadcrumb above input)
		this.contextLocatorContainer = append(inputArea, $('.centered-chat-context-locator-bar'));
		this.contextLocatorContainer.style.display = 'none';
		this.contextLocatorContainer.style.alignItems = 'center';
		this.contextLocatorContainer.style.justifyContent = 'space-between';
		this.contextLocatorContainer.style.gap = '8px';
		this.contextLocatorContainer.style.background = 'rgba(56,189,248,0.06)';
		this.contextLocatorContainer.style.border = '1px solid rgba(56,189,248,0.2)';
		this.contextLocatorContainer.style.borderRadius = '6px';
		this.contextLocatorContainer.style.padding = '4px 8px';
		this.contextLocatorContainer.style.marginBottom = '6px';

		// Input Text Area
		const inputWrapper = append(inputArea, $('.centered-chat-popup-input-wrapper'));
		this.inputField = append(inputWrapper, $('textarea.centered-chat-popup-input')) as HTMLTextAreaElement;
		this.inputField.placeholder = 'Ask anything, @ to mention, / for actions... (Enter to send)';
		this.recordLastActiveEditable(this.inputField);

		// Toolbar below textarea
		const toolbar = append(inputArea, $('.centered-chat-popup-toolbar'));

		// Left side of toolbar
		const toolbarLeft = append(toolbar, $('.centered-chat-popup-toolbar-left'));

		// Add/Attach button (+)
		const attachBtn = append(toolbarLeft, $('.centered-chat-popup-attach-btn'));
		append(attachBtn, $('span.codicon.codicon-add'));
		attachBtn.title = 'Add attachments';
		this.attachButton = attachBtn;
		this.viewDisposables.add(addDisposableListener(attachBtn, 'click', () => fileInput.click()));

		// CI-358: a screenshot of any area of the screen becomes an attachment of this input (Mac only)
		if (screenshotEntry()) {
			const shotBtn = append(toolbarLeft, $('.centered-chat-popup-attach-btn.centered-chat-popup-screenshot-btn', { role: 'button', 'aria-label': 'Take a screenshot' }));
			append(shotBtn, $('span' + ThemeIcon.asCSSSelector(Codicon.deviceCamera)));
			shotBtn.title = 'Take a screenshot';
			this.viewDisposables.add(addDisposableListener(shotBtn, 'mousedown', e => e.preventDefault()));
			this.viewDisposables.add(addDisposableListener(shotBtn, 'click', () => this.takeScreenshot()));
		}

		// UI-201: the key list is part of the model picker now (one picker: every key with its models); the select stays
		// hidden for the code that keeps it in step
		this.providerSelect = append(toolbarLeft, $('select.centered-chat-provider-select')) as HTMLSelectElement;
		this.providerSelect.style.display = 'none';
		this.viewDisposables.add(addDisposableListener(this.providerSelect, 'change', () => this.handleProviderChange()));

		// UI-201: the controls of the chat in one row under the box (as on AnyAgent Web): Model · Thinking · Workspace ·
		// Memory; attach, mic and Send stay with the box
		const controlsRow = append(inputArea, $('.agent-central-memory-line.agent-central-controls', { role: 'toolbar', 'aria-label': 'Chat settings' }));

		// Searchable Model Picker Button & Dropdown Container
		const modelPickerWrapper = append(controlsRow, $('.centered-chat-model-picker-wrapper'));
		this.modelPickerBtn = append(modelPickerWrapper, $('.centered-chat-model-picker-btn'));
		append(this.modelPickerBtn, $('span.codicon.codicon-hubot'));
		this.modelPickerLabel = append(this.modelPickerBtn, $('span.centered-chat-model-picker-label'));
		this.modelPickerLabel.textContent = 'Select Model';
		append(this.modelPickerBtn, $('span.codicon.codicon-chevron-down'));

		this.viewDisposables.add(addDisposableListener(this.modelPickerBtn, 'click', (e) => {
			e.stopPropagation();
			this.toggleModelDropdown();
		}));

		// Floating Model Dropdown
		this.modelDropdown = append(modelPickerWrapper, $('.centered-chat-model-dropdown'));
		this.modelDropdown.style.display = 'none';

		const searchBoxWrapper = append(this.modelDropdown, $('.centered-chat-model-search-wrapper'));
		append(searchBoxWrapper, $('span.codicon.codicon-search'));
		this.modelSearchInput = append(searchBoxWrapper, $('input.centered-chat-model-search-input')) as HTMLInputElement;
		this.modelSearchInput.placeholder = 'Search models (e.g. flash, sonnet, 4o)...';

		this.viewDisposables.add(addDisposableListener(this.modelSearchInput, 'input', () => {
			this.renderModelList(this.modelSearchInput?.value || '');
		}));

		this.viewDisposables.add(addDisposableListener(this.modelSearchInput, 'keydown', (e: KeyboardEvent) => {
			e.stopPropagation();
			if (e.key === 'Escape') {
				this.closeModelDropdown();
			}
		}));

		this.modelListContainer = append(this.modelDropdown, $('.centered-chat-model-list-container'));
		// CI-193: "Choose the model automatically by task" (the app-wide switch) with which model does what now
		this.autoModelControl = createAutoModelControl(this.modelDropdown, this.modelPickerBtn, {
			isOn: () => isAutoModelOn(this.storageService),
			setOn: on => setAutoModelOn(this.storageService, on),
			context: async () => {
				const m = await this.resolveWebModel(this.sessions.find(s => s.id === this.currentSessionId)?.model);
				return m ? pickContextFor(m.cred, m.modelId, isAutoModelOn(this.storageService), this.agentCredentialService.getDefaultModel(), inputPriceReader(this.storageService)) : undefined;
			}
		});

		// UI-196: how hard the AI thinks about this chat's answers (the user's choice, per chat)
		this.thinkingControl = this.viewDisposables.add(createThinkingControl(controlsRow, {
			get: () => this.currentThinking(),
			set: level => this.setChatThinking(level),
			hint: level => this.thinkingHintFor(this.getActiveCredential(), this.activeModelId, level)
		}));
		// CI-273: a new table of thinking levels, or something learned: the tooltips name the level used now
		this.viewDisposables.add(thinkingMemory.onDidChange(() => this.thinkingControl?.refresh()));

		// Close dropdown on click outside
		this.viewDisposables.add(addDisposableListener(this.element.ownerDocument, 'click', (e: MouseEvent) => {
			if (this.isModelDropdownOpen && !modelPickerWrapper.contains(e.target as Node)) {
				this.closeModelDropdown();
			}
		}));

		// Right side of toolbar
		const toolbarRight = append(toolbar, $('.centered-chat-popup-toolbar-right'));

		// Mic button for recording
		this.micBtn = append(toolbarRight, $('.centered-chat-popup-mic-btn'));
		append(this.micBtn, $('span.codicon.codicon-mic'));
		this.micBtn.title = MIC_TITLE;
		this.viewDisposables.add(addDisposableListener(this.micBtn, 'mousedown', (e: MouseEvent) => {
			e.preventDefault();
		}));
		this.viewDisposables.add(addDisposableListener(this.micBtn, 'click', () => { if (!this.talk?.isOn) { this.toggleRecording(); } }));
		// CI-339
		const talk = this.talk = new AgentCentralTalk(toolbarRight, this.micBtn, inputArea, toolbar, this.talkHost());
		this.viewDisposables.add(toDisposable(() => { talk.dispose(); this.talk = undefined; }));

		// Send / Stop button
		this.sendBtn = append(toolbarRight, $('button.centered-chat-popup-send-btn')) as HTMLButtonElement;
		// (closed and opened again while an answer runs: the button stops it)
		this.updateSendButtonState();

		// Event handlers
		this.viewDisposables.add(addDisposableListener(fileInput, 'change', (e: Event) => this.handleFileSelection(e)));
		this.setupPasteAndDrop(inputArea);
		this.viewDisposables.add(addDisposableListener(this.sendBtn, 'click', () => {
			if (this.isSending && !this.canStop) {
				return;
			}
			if (this.isStreaming) {
				this.abortStreaming();
				return;
			}
			if (this.isTranscribing || this.isRecording) {
				return;
			}
			this.sendMessage();
		}));

		// CI-222: the line under the input: "Memory: <where>" (where this chat's memory goes; click: open, show, change)
		this.memoryChip = this.viewDisposables.add(new AgentMemoryChip(controlsRow, this.memoryChipHost()));
		// UI-201: "Workspace: <code>" before it: the workspace this chat is about (follow the focus, a workspace, None)
		this.workspaceChip = this.viewDisposables.add(new AgentWorkspaceChip(this.memoryChip.element, {
			state: () => ({ code: this.centralWorkspaceCode(), choice: this.sessions.find(x => x.id === this.currentSessionId)?.workspaceChoice }),
			workspaces: () => this.workspaceCodes(),
			choose: choice => this.setChatWorkspace(choice)
		}, this.memoryChip.element.firstElementChild as HTMLElement));
		this.inputArea = inputArea;
		if (this.inReader) {
			this.addReaderLine(inputArea, controlsRow);
			if (this.messagesContainer && this.readerNotes) {
				this.readerPick = this.viewDisposables.add(new ReaderChatPick(this.messagesContainer, inputArea, this.readerNotes));
				this.viewDisposables.add(toDisposable(() => { this.readerPick = undefined; }));
			}
		}

		// CI-210: "/" lists "/skills" and the installed skills
		const commands = this.viewDisposables.add(new SkillCommandMenu(this.inputField, inputArea, this.skillPickHost(), () => this.openSkillPicker()));

		// Prevent VS Code keybinding intercepting when typing
		const stopPropagation = (e: KeyboardEvent) => e.stopPropagation();
		this.viewDisposables.add(addDisposableListener(this.inputField, 'keydown', (e: KeyboardEvent) => {
			if (leavesChatInput(e, () => this.commandOfKey(e))) {
				return;
			}
			e.stopPropagation();
			if (commands.onKey(e)) {
				return;
			}
			if (e.key === 'Enter' && !e.shiftKey) {
				e.preventDefault();
				if (this.isSending || this.isStreaming || this.isTranscribing || this.isRecording) {
					return;
				}
				this.sendMessage();
			}
		}));
		this.viewDisposables.add(addDisposableListener(this.inputField, 'keyup', stopPropagation));
		this.viewDisposables.add(addDisposableListener(this.inputField, 'keypress', stopPropagation));

		// Drag and Drop
		this.setupDragging(header);

		// Position restores
		this.restorePosition();

		// Load Credentials and populate Model Picker
		this.loadCredentialsAndModels();

		// UI-182: "Signing in…" until the account is confirmed, then its chats
		this.syncAccessGate();

		// Auto Focus on load and populate pre-filled context
		if (initialContext) {
			if (initialContext.workspaceId || initialContext.ticketId || initialContext.field) {
				this.setContextLocator({
					workspaceId: initialContext.workspaceId,
					ticketId: initialContext.ticketId,
					field: initialContext.field,
					label: initialContext.label,
					fieldType: initialContext.fieldType,
					currentValue: initialContext.currentValue,
					preInjectedPrompt: initialContext.preInjectedPrompt,
					options: initialContext.options,
					hierarchyTree: initialContext.hierarchyTree,
					entityUri: initialContext.entityUri
				});
			}
			if (initialContext.prompt && this.inputField) {
				this.fillInput(initialContext.prompt);
			}
			if (initialContext.autoSend) {
				setTimeout(() => {
					this.sendMessage();
				}, 80);
			}
		}
		// DEMOW-0159 (item 4): a Reader card that opens keeps the focus out of the chat (Cmd+Shift+P then still opens the
		// Command Palette); a show with a context ("Ask AI") puts the cursor into the input box as before.
		if (this.readerTakesFocus(initialContext)) {
			this.inputField.focus();
		}
		if (this.inputField.value) {
			const len = this.inputField.value.length;
			this.inputField.setSelectionRange(len, len);
		}
		this.scrollToBottom();
	}

	public hide(): void {
		if (this.element) {
			this.stopRecording();
			this.closeModelDropdown();
			this.closeHistoryDropdown();

			if (this.isZenMode) {
				this.restoreWindowFromZenOnHide();
			}

			// Save the final position and size (of the floating window only)
			if (!this.dockedHost) {
				const rect = this.element.getBoundingClientRect();
				const parentRect = this.layoutService.mainContainer.getBoundingClientRect();
				CenteredChatWidget.lastPosition = {
					top: rect.top - parentRect.top,
					left: rect.left - parentRect.left
				};
				CenteredChatWidget.lastSize = {
					width: rect.width,
					height: rect.height
				};
			}

			// Dispose DOM-related stores cleanly
			this.viewDisposables.clear();
			this.modelListDisposables.clear();
			this.attachmentDisposables.clear();
			this.messageDisposables.clear();
			this.historyDisposables.clear();

			this.element.remove();
			this.element = undefined;
			this.messagesContainer = undefined;
			this.identityPlaceholderEl = undefined;
			this.identityPlaceholderKey = '';
			this.chatRendered = false;
			this.pendingOpenContext = undefined;
			this.signedInHold.cancel();
			this.historyDropdown = undefined;
			this.historyBtn = undefined;
			this.chatNameBtn = undefined;
			this.chatNameText = undefined;
			this.inlineNoticeTimer.clear();
			this.inlineNotice = undefined;
			this.voiceNoticeDisposables.clear();
			this.voiceNotice = undefined;
			this.inputField = undefined;
			this.attachmentsContainer = undefined;
			this.providerSelect = undefined;
			this.modelPickerBtn = undefined;
			this.modelPickerLabel = undefined;
			this.thinkingControl = undefined;
			this.modelDropdown = undefined;
			this.modelSearchInput = undefined;
			this.modelListContainer = undefined;
			this.micBtn = undefined;
			this.recordingIndicator = undefined;
			this.recordingTimeSpan = undefined;
			this.sendBtn = undefined;
			this.focusChipsContainer = undefined;
			this.memoryChip = undefined;
			this.workspaceChip = undefined;
		}
	}

	public toggle(initialContext?: ICenteredChatOpenContext): void {
		if (this.element) {
			if (initialContext) {
				if (initialContext.workspaceId || initialContext.ticketId || initialContext.field) {
					this.setContextLocator({
						workspaceId: initialContext.workspaceId,
						ticketId: initialContext.ticketId,
						field: initialContext.field,
						label: initialContext.label,
						fieldType: initialContext.fieldType,
						currentValue: initialContext.currentValue,
						preInjectedPrompt: initialContext.preInjectedPrompt,
						options: initialContext.options,
						hierarchyTree: initialContext.hierarchyTree,
						entityUri: initialContext.entityUri
					});
				}
				if (initialContext.prompt !== undefined && this.inputField) {
					this.fillInput(initialContext.prompt);
				}
				if (initialContext.autoSend) {
					setTimeout(() => {
						this.sendMessage();
					}, 80);
				}
			} else {
				this.hide();
				return;
			}
			this.inputField?.focus();
			if (this.inputField?.value) {
				const len = this.inputField.value.length;
				this.inputField.setSelectionRange(len, len);
			}
			this.scrollToBottom();
		} else {
			this.show(initialContext);
		}
	}

	/**
	 * UI-127: only conversations with messages are saved; a new, empty one stays in memory until its first message.
	 * CI-240: chat `sessionId` changed here; the save merges what other windows saved meanwhile (their chats show here).
	 */
	private saveSessions(_sessions: IChatSessionRecord[], sessionId?: string): void {
		let merged: string[] = [];
		try {
			merged = sessionStoreFor(this.storageService).save(sessionId);
		} catch (err) {
			console.error('Failed to save chat sessions:', err);
		}
		onDidChangeSharedSessions.fire({ from: this, sessionId });
		if (merged.length) {
			onDidChangeSharedSessions.fire({ from: sharedSessions!, external: true });
		}
	}

	private getOrCreateCurrentSession(initialContext?: { workspaceId?: string; ticketId?: string }): IChatSessionRecord {
		this.ensureSessionsLoaded();
		// DEMOW-0159 (items 3 and 4): an Agent Central inside a Reader card keeps ONE conversation of its own. The first
		// time the card opens it starts a NEW, empty one (the earlier conversations are left in History); a card that is
		// drawn anew (a Read aloud, a note made, another file, another tab and back) opens the SAME one again, so a chat
		// under way is never lost. The floating panel and the side bar view go on below, as before.
		if (this.readerKey) {
			const keptId = readerChatSessions.get(this.readerKey);
			const kept = keptId ? this.sessions.find(s => s.id === keptId) : undefined;
			if (kept) {
				if (this.currentSessionId !== kept.id) {
					this.forgetIfEmpty(this.currentSessionId);
				}
				this.currentSessionId = kept.id;
				return kept;
			}
			const fresh: IChatSessionRecord = {
				id: `session_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
				title: 'New Conversation',
				createdAt: Date.now(),
				updatedAt: Date.now(),
				messages: []
			};
			this.sessions.unshift(fresh);
			readerChatSessions.set(this.readerKey, fresh.id);
			if (this.currentSessionId !== fresh.id) {
				this.forgetIfEmpty(this.currentSessionId);
			}
			this.currentSessionId = fresh.id;
			return fresh;
		}
		const savedActiveId = this.storageService.get(accountStorageKey(STORAGE_KEY_ACTIVE_SESSION, this.storageService), StorageScope.PROFILE, '');
		// UI-131: the chat on screen last (the active id), else (UI-132) this Agent Central's new chat the user already
		// named, else the chat used last
		let session = pickSessionToOpen(this.sessions, savedActiveId, this.currentSessionId)
			// UI-127: no saved chat, but this Agent Central's new, empty conversation is still in memory: open it again
			?? this.sessions.find(s => s.id === this.currentSessionId && !hasChatMessages(s));

		if (!session) {
			// UI-127: in memory only; it is saved when the first message is sent
			session = {
				id: `session_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
				title: initialContext?.ticketId ? `Chat on ${initialContext.ticketId}` : (initialContext?.workspaceId ? `Chat in ${initialContext.workspaceId}` : 'New Conversation'),
				createdAt: Date.now(),
				updatedAt: Date.now(),
				workspaceId: initialContext?.workspaceId,
				ticketId: initialContext?.ticketId,
				messages: []
			};
			this.sessions.unshift(session);
		}
		if (this.currentSessionId !== session.id) {
			this.forgetIfEmpty(this.currentSessionId);
		}
		this.currentSessionId = session.id;
		if (hasChatMessages(session)) {
			this.storageService.store(accountStorageKey(STORAGE_KEY_ACTIVE_SESSION, this.storageService), session.id, StorageScope.PROFILE, StorageTarget.USER);
		}
		return session;
	}

	/** UI-127: leaving a conversation without messages (New Chat, or another one from History) forgets it. */
	private forgetIfEmpty(sessionId: string | undefined): void {
		const session = sessionId ? this.sessions.find(s => s.id === sessionId) : undefined;
		if (session && !hasChatMessages(session)) {
			this.sessions = this.sessions.filter(s => s !== session);
		}
	}

	private appendMessageToCurrentSession(msg: IChatMessageRecord): void {
		this.appendMessageToSession(this.currentSessionId, msg);
	}

	private appendMessageToSession(sessionId: string, msg: IChatMessageRecord): void {
		const session = this.sessions.find(s => s.id === sessionId);
		if (session) {
			// CI-240: every message has an id (two windows merging a chat tell its messages apart by it)
			msg.id ??= generateUuid();
			session.messages.push(msg);
			session.updatedAt = Date.now();
			// UI-196: a chat keeps the level it started with (a later choice for another chat does not change it)
			session.thinking ??= this.lastThinking();
			// UI-201: and the model it started with (CI-240: set by the sender, the computer's picker or the website: the
			// model the answer runs with)
			if (session.messages.length === 1 && msg.role === 'user') {
				const cleanTitle = withoutFocusContext(msg.content).replace(/^\[.*?\]\s*/g, '').trim().substring(0, 32);
				if (cleanTitle) {
					session.title = session.source === 'web' ? `Web: ${cleanTitle}` : cleanTitle;
				}
			}
			this.saveSessions(this.sessions, sessionId);
			// UI-127: the conversation on screen is saved now, so it is the one to open next time
			if (session.messages.length === 1 && sessionId === this.currentSessionId) {
				this.storageService.store(accountStorageKey(STORAGE_KEY_ACTIVE_SESSION, this.storageService), session.id, StorageScope.PROFILE, StorageTarget.USER);
				// UI-132: "New chat" becomes the title from the first message (or keeps the name the user gave it)
				this.updateChatName();
			}
		}
	}

	// ---------------------------------------------------------------------------------------------
	// ANYAG-0573 (UI-108): conversations from AnyAgent Web
	// ---------------------------------------------------------------------------------------------

	/** UI-182: whether this window may show its account's chats now (see agentCentralSignIn.ts). */
	private chatAccess(): AgentCentralAccess {
		const state = this.identityService.identityState;
		const confirmed = state === 'signedIn' ? deriveAccountKey(this.identityService.identity?.email) : undefined;
		return decideAgentCentralAccess(state, confirmed, getCurrentAnyAgentAccountKey(this.storageService));
	}

	/** UI-182: the website asks for the chats before the account is confirmed: refused. */
	private assertChatsAllowed(): void {
		if (this.chatAccess() !== 'allowed') {
			throw new Error(AGENT_CENTRAL_NOT_SIGNED_IN_MESSAGE);
		}
	}

	/**
	 * UI-182 (ANYAG-0898): Agent Central (floating and side bar) shows the same placeholder as the Managed Workspaces
	 * view until the account is confirmed: "Signing in…" (also while another account than the window's is confirmed and
	 * the window reloads for it), "Not signed in" with Sign In, then "Signed in as <email>" for a moment. Meanwhile the
	 * body (messages, History, input) is not shown and no chat is read; once confirmed, that account's chats are loaded.
	 */
	private syncAccessGate(): void {
		const element = this.element;
		if (!element) {
			return;
		}
		const access = this.chatAccess();
		if (access !== 'allowed') {
			this.signedInHold.cancel();
		}
		const key = agentCentralPlaceholder(access, this.signedInHold.isActive);
		if (access === 'allowed' && !this.chatRendered) {
			// the confirmed account's chats (loaded behind "Signed in as <email>" while it is up; read once, shared by both
			// Agent Centrals: a new chat kept in memory stays)
			const context = this.pendingOpenContext;
			this.pendingOpenContext = undefined;
			const activeSession = this.getOrCreateCurrentSession(context);
			this.chatRendered = true;
			this.renderSessionMessages(activeSession);
			this.updateChatName();
			if (context?.autoSend) {
				setTimeout(() => this.sendMessage(), 80);
			}
		} else if (access !== 'allowed' && this.chatRendered) {
			// another (or no) account: nothing of the chat on screen stays (the window reloads for the new account)
			this.chatRendered = false;
			this.closeHistoryDropdown();
			if (this.messagesContainer) {
				this.messageDisposables.clear();
				clearNode(this.messagesContainer);
			}
			if (this.chatNameText) {
				this.chatNameText.textContent = '';
			}
		}
		element.classList.toggle('agent-central-locked', !!key);
		if (key === this.identityPlaceholderKey && (!key || this.identityPlaceholderEl?.isConnected)) {
			return;
		}
		this.identityPlaceholderKey = key;
		this.identityPlaceholderEl?.remove();
		this.identityPlaceholderEl = undefined;
		if (!key) {
			this.inputField?.focus();
			this.scrollToBottom();
			return;
		}
		this.identityPlaceholderEl = renderAnyAgentIdentityPlaceholder(element, key, {
			selector: 'div.agent-central-identity-placeholder',
			style: 'flex: 1 1 auto; min-height: 120px;',
			email: this.identityService.identity?.email,
			signInSelector: 'button.agent-central-signin',
			signInTooltip: 'Sign in to see your chats',
			onSignIn: () => {
				this.commandService.executeCommand('anyagent.signInOrLogIn').catch(err => console.error('[AgentCentral] Sign-in failed:', err));
			}
		});
	}

	/** UI-196: the Thinking level chosen last (a new chat starts with it). */
	private lastThinking(): AgentCentralThinking {
		return chatThinking(undefined, this.storageService.get(accountStorageKey(AGENT_CENTRAL_THINKING_STORAGE_KEY, this.storageService), StorageScope.PROFILE));
	}

	/** UI-196: the Thinking level of chat `sessionId`: its own, else the level chosen last. */
	private thinkingOf(sessionId: string | undefined): AgentCentralThinking {
		const session = sessionId ? this.sessions.find(s => s.id === sessionId) : undefined;
		return parseThinking(session?.thinking) ?? this.lastThinking();
	}

	/** CI-273: which level of the model a Thinking level uses (undefined: the model's levels are not known). */
	private thinkingHintFor(cred: Pick<IAgentCredential, 'providerId' | 'customUrl'> | undefined, model: string | undefined, level: AgentCentralThinking): string | undefined {
		const strength = parseThinkingStrength(level);
		if (!cred || !model || !strength || strength === 'default') {
			return undefined;
		}
		const { baseUrl } = chatLoopProvider(cred.providerId, model, '', cred.customUrl);
		return thinkingHint({ providerId: cred.providerId, model, ...(baseUrl ? { baseUrl } : {}) }, strength, thinkingApiOf(cred.providerId, thinkingSettings(level).tools));
	}

	/** UI-196: the Thinking level of the chat on screen. */
	private currentThinking(): AgentCentralThinking {
		return this.thinkingOf(this.currentSessionId);
	}

	/** UI-196: the user chose a level for chat `sessionId` (default: the chat on screen); new chats start with it. */
	private setChatThinking(level: AgentCentralThinking, sessionId = this.currentSessionId): void {
		this.storageService.store(accountStorageKey(AGENT_CENTRAL_THINKING_STORAGE_KEY, this.storageService), level, StorageScope.PROFILE, StorageTarget.USER);
		const session = sessionId ? this.sessions.find(s => s.id === sessionId) : undefined;
		if (session && session.thinking !== level) {
			session.thinking = level;
			if (hasChatMessages(session)) {
				this.saveSessions(this.sessions, session.id);
			}
		}
		if (sessionId === this.currentSessionId) {
			this.thinkingControl?.refresh();
			this.refreshReaderLine();
		}
	}

	private ensureSessionsLoaded(): void {
		// UI-182: before the account is confirmed the window's account key is the LAST window's: never read the chats then
		// UI-127: conversations without messages (saved by older versions) are not read back
		const store = sessionStoreFor(this.storageService);
		if (!store.loaded && this.chatAccess() === 'allowed') {
			store.load();
		}
	}

	/** CI-240: the model chosen last in the picker (a new chat starts with it); read from storage, the same in every window. */
	private lastPickedModel(): IChatModelChoice | undefined {
		const credentialId = this.storageService.get(accountStorageKey(STORAGE_KEY_CREDENTIAL_ID, this.storageService), StorageScope.PROFILE, '');
		const modelId = this.storageService.get(accountStorageKey(STORAGE_KEY_MODEL_ID, this.storageService), StorageScope.PROFILE, '');
		return credentialId && modelId && modelId !== 'No Model' ? { credentialId, modelId } : undefined;
	}

	/** CI-240: the model of a chat with its own model `own` (see resolveChatModel: the one rule of the picker, sending and the website). */
	private chatModelChoice(own: IChatModelChoice | undefined, creds: readonly IAgentCredential[]): IChatModelChoice | undefined {
		return resolveChatModel(own, creds, this.lastPickedModel(), this.agentCredentialService.getDefaultModel());
	}

	/** The model a web message uses: the chat's own (CI-240: the same rule as the computer's picker, resolveChatModel). */
	private async resolveWebModel(sessionModel?: IChatModelChoice): Promise<{ cred: IAgentCredential; apiKey: string | undefined; modelId: string } | undefined> {
		const creds = (await this.agentCredentialService.getCredentials()).filter(c => c.isEnabled !== false);
		const choice = this.chatModelChoice(sessionModel, creds);
		const cred = choice ? creds.find(c => c.id === choice.credentialId) : undefined;
		if (!choice || !cred) {
			return undefined;
		}
		return { cred, apiKey: await this.agentCredentialService.getApiKey(cred.id), modelId: choice.modelId };
	}

	/**
	 * Sends a message from AnyAgent Web: a new web conversation (or the web conversation `sessionId`) gets the user
	 * message, and the reply is written in the background by the normal Agent Central model call on this computer (CI-223:
	 * the same tools, permission requests and limits as a desktop answer). Returns at once; the website reads the reply
	 * with {@link pollWebMessages} (also after the page was closed and opened again).
	 */
	public async sendWebMessage(text: string, sessionId?: string, attachments: readonly IWebChatAttachment[] = [], thinking?: string, memoryRaw?: unknown, settingsRaw?: { readonly model?: unknown; readonly workspace?: unknown }): Promise<IWebChatSendResult> {
		const clean = (text || '').trim();
		if (!clean && !attachments.length) {
			throw new Error('The message is empty.');
		}
		if (clean.length > 8000) {
			throw new Error('The message is too long (more than 8000 characters).');
		}
		this.assertChatsAllowed();
		this.ensureSessionsLoaded();
		// UI-156: any saved chat of this computer can be continued from the web (CI-223: answered like on the computer)
		let session = sessionId ? this.sessions.find(s => s.id === sessionId && (s.source === 'web' || hasChatMessages(s))) : undefined;
		if (sessionId && !session) {
			throw new Error('This conversation is not on the computer any more. Start a new one.');
		}
		if (session && (webAnsweringSessions.has(session.id) || desktopAnsweringSessions.has(session.id))) {
			throw new Error('The computer is still answering the last message. Wait for the answer first.');
		}
		// UI-201: the model and the workspace the website chose for this chat (sent with the message; a new chat gets them
		// before its first answer)
		const creds = await this.agentCredentialService.getCredentials();
		const modelChoice = parseWebModelChoice(settingsRaw?.model, creds);
		const workspaceChoice = parseWebWorkspaceChoice(settingsRaw?.workspace);
		if (!modelChoice.ok) {
			throw new Error(modelChoice.error);
		}
		if (!workspaceChoice.ok) {
			throw new Error(workspaceChoice.error);
		}
		const model = await this.resolveWebModel(modelChoice.choice ?? session?.model);
		if (!model) {
			throw new Error('No AI model is set up in Agent Central on the computer.');
		}
		if (!model.apiKey && model.cred.providerId !== 'ollama' && model.cred.providerId !== 'custom') {
			throw new Error(`The AI model on the computer has no API key (${model.cred.name}).`);
		}
		if (!session) {
			session = {
				id: `session_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
				title: 'Web: New Conversation',
				createdAt: Date.now(),
				updatedAt: Date.now(),
				source: 'web',
				messages: []
			};
			// UI-200: what the website chose for this chat's memory before its first message (its folder name, the place)
			const pending = parsePendingChatMemory(memoryRaw);
			if (pending) {
				session.memory = settingsFromPending(pending, await this.checkedPendingChoice(pending));
			}
			this.sessions.unshift(session);
		}
		// CI-240: the chat keeps the model this answer runs with (the website's choice, else the chat's own)
		session.model = { credentialId: model.cred.id, modelId: model.modelId };
		if (workspaceChoice.choice !== undefined) {
			session.workspaceChoice = workspaceChoice.choice;
		}
		// UI-196: the level the website chose for this chat (also the level new chats start with)
		const chosen = parseThinking(thinking);
		if (chosen) {
			this.setChatThinking(chosen, session.id);
		}
		const time = () => new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
		// UI-193: the images and files of the message, handled like files added on the computer (UI-145): images go to the
		// model as images and are kept with the chat (UI-167), a text file's content and the list go in the message
		const sent = attachments.map(webAttachmentToAttachment);
		const forModel = sent.length ? await this.attachmentsForModel(sent) : undefined;
		const keptImages = forModel ? await this.keepSentImages(session.id, sent, forModel.byAttachment) : [];
		if (webAnsweringSessions.has(session.id) || desktopAnsweringSessions.has(session.id)) {
			// (another message came while this one was prepared)
			throw new Error('The computer is still answering the last message. Wait for the answer first.');
		}
		const content = forModel?.block ? (clean ? `${clean}\n\n${forModel.block}` : forModel.block) : clean;
		const userMessage: IChatMessageRecord = { id: generateUuid(), role: 'user', content, ...(clean ? { typed: clean } : {}), timestamp: time(), locatorTag: 'AnyAgent Web', ...(keptImages.length ? { images: keptImages } : {}) };
		this.appendMessageToSession(session.id, userMessage);
		if (session.messages.length === 1 && session.source === 'web' && sent.length) {
			// the chat is named after the user's words (or its first file), never after the "Attached files:" part
			const words = clean.replace(/^\[.*?\]\s*/g, '').trim().substring(0, 32);
			session.title = `Web: ${words || sent[0].name.substring(0, 32)}`;
			this.saveSessions(this.sessions, session.id);
		}
		this.answerFromWeb(session, model, content, forModel?.images ?? []);
		return { session_id: session.id, message_id: userMessage.id!, ...(sent.length ? { attachments_received: sent.length } : {}), thinking: this.thinkingOf(session.id), ...(await this.webChatSettingsOf(session.id)) };
	}

	/** Writes the answer to a message (or, `again`, to a question once more) from AnyAgent Web, in the background. */
	private answerFromWeb(session: IChatSessionRecord, model: { readonly cred: IAgentCredential; readonly apiKey: string | undefined; readonly modelId: string }, content: string, images: readonly IAgentImage[], again?: IAnswerAgain): string {
		// UI-154: the reply's steps (chat.poll gives them to the website while it is written)
		// UI-160: the reply's shortened tool texts (its step rows' Copy on the website copies them whole while it is written)
		// CI-223: the same answer as on the computer: every tool, the tool groups, the permission requests (shown on the
		// website and in this reply's bubble on the computer; the first answer wins), the same limits and no time-out
		const badge = `${model.modelId || 'default model'} (${model.cred.providerId.toUpperCase()})`;
		const cts = new CancellationTokenSource();
		const reply: IWebReply = { messageId: again?.replaces?.id ?? generateUuid(), text: '', done: false, progress: new AgentCentralProgress(AGENT_CENTRAL_MAX_STEPS), fullTexts: [], badge, cts, permissionHost: $('.centered-chat-permission-requests'), intent: () => timelineOf(webExtras), job: () => webExtras.job };
		const webExtras: IAnswerExtras = { answerId: reply.messageId, memoryChanges: [], foundChats: [], fullTexts: reply.fullTexts, claimGuard: new AgentCentralClaimGuard(), permissionHost: reply.permissionHost, userWords: again?.userWords ?? content, ...this.againExtras(session.id, again) };
		this.webReplies.set(session.id, reply);
		webAnsweringSessions.add(session.id);
		answerStoppers.set(session.id, () => cts.cancel());
		const closedBoxes = this.closeBoxesOnStop(session.id, cts.token);
		onWebReplyChanged.fire(session.id);

		const webSessionId = session.id;
		(async () => {
			let endReason: AgentStopReason = 'done';
			let failed: unknown;
			try {
				// CI-160: the same history as the desktop chat (summary + newest turns), summarized by the same model
				const history = await this.historyBefore(webSessionId, this.taskProvider('chat.compaction', model.cred, chatLoopProvider(model.cred.providerId, model.modelId, model.apiKey || '', model.cred.customUrl)), cts.token, undefined, again?.question);
				endReason = await this.executeLlmStreamRequest({
					providerId: model.cred.providerId,
					modelId: model.modelId,
					prompt: questionWithSaid(content, again),
					apiKey: model.apiKey || '',
					customUrl: model.cred.customUrl,
					// CI-193 / CI-212: the key (automatic model choice; own server: no limit)
					credential: model.cred,
					chatSessionId: webSessionId,
					cancellationTokenSource: cts,
					onText: text => { if (!cts.token.isCancellationRequested) { reply.text = text; } },
					web: true,
					// UI-196: the chat's Thinking level (the website may set it with the message)
					thinking: this.thinkingOf(webSessionId),
					history,
					extras: webExtras,
					progress: reply.progress,
					onProgress: () => reply.onProgress?.(),
					...(images.length ? { images } : {})
				});
				if (cts.token.isCancellationRequested) {
					endReason = 'cancelled';
					reply.text = withStoppedNote(await closedBoxes.in(reply.text));
				} else if (webExtras.claimGuard) {
					reply.text = webExtras.claimGuard.finishAnswer(reply.text);
				}
			} catch (err) {
				if (cts.token.isCancellationRequested) {
					endReason = 'cancelled';
					reply.text = withStoppedNote(await closedBoxes.in(reply.text));
				} else {
					endReason = 'error';
					failed = err;
					reply.text = withBlockClosed(reply.text) + chatErrorText(err);
				}
			} finally {
				closedBoxes.dispose();
				cts.dispose();
				reply.progress.finish(endReason);
				reply.onProgress = undefined;
				reply.permissionHost.remove();
				this.saveAnswer(webSessionId, {
					id: reply.messageId, ...this.tryAgainMark(reply.messageId, failed, webExtras, { prompt: content, images }, again), role: 'assistant', content: reply.text, timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }), modelBadge: badge,
					...(webExtras.memoryChanges.length ? { memoryChanges: webExtras.memoryChanges } : {}),
					...(webExtras.foundChats.length ? { foundChats: webExtras.foundChats } : {}),
					...(webExtras.fullTexts.length ? { fullTexts: webExtras.fullTexts } : {}),
					...(reply.progress.steps > 0 ? { progress: reply.progress.toRecord() } : {}),
					...(webExtras.said?.length ? { said: webExtras.said } : {}),
					...planOf(webExtras)
				}, again?.replaces);
				reply.done = true;
				webAnsweringSessions.delete(webSessionId);
				answerStoppers.delete(webSessionId);
				onWebReplyChanged.fire(webSessionId);
			}
		})();
		return reply.messageId;
	}

	/** UI-212: what the answer's extras need when it tries another one again. */
	private againExtras(sessionId: string, again: IAnswerAgain | undefined): Pick<IAnswerExtras, 'done' | 'doneBefore' | 'said'> {
		// CI-339: they stand in the failed answer: where this one takes its place they stand here
		const said = again?.replaces ? [...again.said] : [];
		if (!again?.done.length) {
			return { done: [], said };
		}
		// the calls go to the model as they were made, with their results, before its first step
		this.toolExchanges.set(sessionId, [...again.done, ...(this.toolExchanges.get(sessionId) ?? [])]);
		return { done: [...again.done], doneBefore: new DoneActions(again.done), said };
	}

	/** UI-212: the mark of an answer that ended because its model could not be reached (and what Try again needs of it). */
	private tryAgainMark(id: string, err: unknown, extras: IAnswerExtras, question: Pick<ITryAgain, 'prompt' | 'images'>, again: IAnswerAgain | undefined): { tryAgain?: TryAgainMark } {
		if (!(err instanceof ModelUnreachableError)) {
			return {};
		}
		// (the sentences that stand in this answer are added to the question when it is tried again)
		const prompt = again?.replaces ? question.prompt : questionWithSaid(question.prompt, again);
		tryAgainOf.set(id, { ...question, prompt, userWords: extras.userWords, done: extras.done });
		return { tryAgain: extras.done.length ? 2 : 1 };
	}

	/** UI-212: saves a finished answer: a new message, or in the place of the failed answer it tried again. */
	private saveAnswer(sessionId: string, record: IChatMessageRecord, replaces?: IChatMessageRecord): void {
		const session = this.sessions.find(s => s.id === sessionId);
		const at = session && replaces?.id ? session.messages.findIndex(m => m.id === replaces.id) : -1;
		if (!session || at < 0) {
			this.appendMessageToSession(sessionId, record);
			return;
		}
		record.id = replaces!.id;
		session.messages[at] = record;
		session.updatedAt = Date.now();
		this.saveSessions(this.sessions, sessionId);
	}

	/** UI-212: Try again on the answer `messageId`: its question and what was done; undefined: not offered (any more). */
	private async answerAgain(session: IChatSessionRecord, messageId: string): Promise<IAnswerAgain | undefined> {
		const kept = tryAgainOf.get(messageId);
		const question = tryAgainQuestion(session.messages, messageId, !!kept);
		if (question === undefined) {
			return undefined;
		}
		const failed = session.messages[session.messages.length - 1];
		const asked = session.messages[question];
		let images = kept?.images;
		if (!images) {
			// after a restart: the images kept with the question
			const read: IAgentImage[] = [];
			for (const r of parseChatImageRecords(asked.images)) {
				const data = await readChatImage(this.fileService, this.chatImagesRoot, session.id, r);
				const image = data ? await imageForModel(r.name, r.mimeType || 'image/png', encodeBase64(data)) : undefined;
				if (image) {
					read.push(image);
				}
			}
			images = read;
		}
		// an answer whose own tools ran stays; the new one goes on under it
		const ownCalls = AgentCentralProgress.fromRecord(failed.progress)?.toolCalls ?? 0;
		if (ownCalls) {
			delete failed.tryAgain;
			this.saveSessions(this.sessions, session.id);
		}
		return { prompt: kept?.prompt ?? asked.content, userWords: kept?.userWords ?? asked.content, images, done: kept?.done ?? [], question, said: failed.said ?? [], ...(ownCalls ? {} : { replaces: failed }) };
	}

	/** UI-212: Try again from the website, for the last answer of a chat that ended because the model could not be reached. */
	public async tryAgainFromWeb(sessionId: string, messageId: string): Promise<{ session_id: string; after: string; message_id: string }> {
		this.assertChatsAllowed();
		this.ensureSessionsLoaded();
		const session = this.sessions.find(s => s.id === sessionId);
		if (!session) {
			throw new Error('This conversation is not on the computer any more. Start a new one.');
		}
		const busy = () => webAnsweringSessions.has(sessionId) || desktopAnsweringSessions.has(sessionId);
		if (busy()) {
			throw new Error('The computer is still answering the last message. Wait for the answer first.');
		}
		const model = await this.resolveWebModel(session.model);
		if (!model) {
			throw new Error('No AI model is set up in Agent Central on the computer.');
		}
		const again = busy() ? undefined : await this.answerAgain(session, messageId);
		if (!again || busy()) {
			throw new Error('This answer cannot be tried again any more. Send the question once more.');
		}
		const before = session.messages.length - (again.replaces ? 2 : 1);
		const reply = this.answerFromWeb(session, model, again.prompt, again.images ?? [], again);
		return { session_id: sessionId, after: webMessageId(session.messages[before], before), message_id: reply };
	}

	/** UI-212: the Try again button under an answer that ended because its model could not be reached. */
	private renderTryAgain(aiMsg: HTMLElement, sessionId: string, record: IChatMessageRecord): void {
		const session = this.sessions.find(s => s.id === sessionId);
		if (!record.id || !session || sessionId !== this.currentSessionId || webAnsweringSessions.has(sessionId) || tryAgainQuestion(session.messages, record.id, tryAgainOf.has(record.id)) === undefined) {
			return;
		}
		const btn = $<HTMLButtonElement>('button.centered-chat-try-again', { type: 'button', title: 'Ask the same question again', style: `${SECONDARY_BUTTON_STYLE} margin: 4px 0; align-self: flex-start;` });
		btn.textContent = 'Try again';
		const footer = Array.from(aiMsg.children).find(el => el.classList.contains('centered-chat-msg-footer'));
		aiMsg.insertBefore(btn, footer ?? null);
		this.tryAgainButton = btn;
		btn.onclick = async e => {
			e.stopPropagation();
			if (this.isSending || this.isStreaming || this.isTranscribing || this.isRecording) {
				return;
			}
			this.isSending = true;
			this.updateSendButtonState();
			try {
				// CI-240: the chat's own model, the one the picker shows (another one may have been picked meanwhile)
				this.showChatModel();
				const cred = await this.agentCredentialService.getCredential(this.activeCredentialId);
				if (!cred) {
					this.notificationService.warn('Please select a valid AI Provider & Model in Agent Central first.');
					return;
				}
				const apiKey = await this.agentCredentialService.getApiKey(cred.id);
				const again = await this.answerAgain(session, record.id!);
				if (!again || sessionId !== this.currentSessionId || webAnsweringSessions.has(sessionId) || desktopAnsweringSessions.has(sessionId)) {
					this.showInlineNotice('This answer cannot be tried again any more. Send the question once more.');
					return;
				}
				(again.replaces ? aiMsg : btn).remove();
				await this.startStreamingResponse(again.prompt, cred, apiKey, again.images, undefined, again.userWords, again);
			} finally {
				this.isSending = this.stopWhenItBegins = false;
				this.updateSendButtonState();
				this.sendWhatWaits();
			}
		};
	}
	private tryAgainButton: HTMLElement | undefined;

	/**
	 * UI-201: the model and workspace of a chat for the website. CI-240: the model it runs with now (resolveChatModel, as
	 * the computer's picker shows it), not a saved value that may be gone.
	 */
	private async webChatSettingsOf(sessionId: string): Promise<IWebChatSettingsState> {
		const creds = (await this.agentCredentialService.getCredentials()).filter(c => c.isEnabled !== false);
		const session = this.sessions.find(s => s.id === sessionId);
		const m = this.chatModelChoice(session?.model, creds);
		// CI-273: which level of the model each Thinking level uses (the phone shows it like the tooltip here)
		const cred = m && creds.find(c => c.id === m.credentialId);
		const hints: Partial<Record<AgentCentralThinking, string>> = {};
		for (const level of AGENT_CENTRAL_THINKING_LEVELS) {
			const hint = this.thinkingHintFor(cred, m?.modelId, level);
			if (hint) {
				hints[level] = hint;
			}
		}
		return { ...(m ? { model: { credential_id: m.credentialId, model_id: m.modelId } } : {}), workspace: this.linkedWorkspaceOf(sessionId) ?? null, thinking_hints: hints };
	}

	/** UI-201: the model list for the website, with the model of chat `sessionId` (none: the one a new chat starts with). */
	public async webChatModels(sessionId?: string): Promise<IWebChatModels> {
		this.assertChatsAllowed();
		this.ensureSessionsLoaded();
		const creds = await this.agentCredentialService.getCredentials();
		const session = sessionId ? this.sessions.find(s => s.id === sessionId) : undefined;
		const resolved = await this.resolveWebModel(session?.model);
		return webChatModels(creds, resolved ? { credentialId: resolved.cred.id, modelId: resolved.modelId } : undefined);
	}

	/** UI-201: the website changed the model or the workspace of a chat with messages (kept with the chat). */
	public async setWebChatSettings(sessionId: string, raw: { readonly model?: unknown; readonly workspace?: unknown }): Promise<IWebChatSettingsState> {
		this.assertChatsAllowed();
		this.ensureSessionsLoaded();
		const session = this.sessions.find(s => s.id === sessionId && hasChatMessages(s));
		if (!session) {
			throw new Error('This conversation is not on the computer any more. Start a new one.');
		}
		const modelChoice = parseWebModelChoice(raw.model, await this.agentCredentialService.getCredentials());
		const workspaceChoice = parseWebWorkspaceChoice(raw.workspace);
		if (!modelChoice.ok) {
			throw new Error(modelChoice.error);
		}
		if (!workspaceChoice.ok) {
			throw new Error(workspaceChoice.error);
		}
		if (modelChoice.choice) {
			session.model = modelChoice.choice;
			thinkingMemory.modelPicked(modelChoice.choice.credentialId);
		}
		if (workspaceChoice.choice !== undefined) {
			session.workspaceChoice = workspaceChoice.choice;
		}
		this.saveSessions(this.sessions, session.id);
		if (session.id === this.currentSessionId) {
			this.updateChatName();
			this.renderFocusChips();
		}
		return await this.webChatSettingsOf(session.id);
	}

	/**
	 * CI-223: Stop from the website: the chat's running answer (a reply to the web or an answer started on the computer)
	 * stops like with the computer's Stop; the text so far is kept with the stopped note.
	 */
	public stopWebChat(sessionId: string): { stopped: true } {
		this.assertChatsAllowed();
		const stop = answerStoppers.get(sessionId);
		if (!stop) {
			throw new Error('This chat is not answering now.');
		}
		stop();
		return { stopped: true };
	}

	/**
	 * UI-193: one image kept with a chat (UI-167) for the website: only a file named in that chat's image records; scaled
	 * down when it is large (the relay takes at most 5 MB per answer).
	 */
	public async readWebChatImage(sessionId: string, file: string): Promise<IWebChatImageResult> {
		this.assertChatsAllowed();
		this.ensureSessionsLoaded();
		const session = this.sessions.find(s => s.id === sessionId);
		const record = session?.messages.flatMap(m => parseChatImageRecords(m.images)).find(r => r.file === file && !r.notKept);
		if (!session || !record || !isWebChatImageFile(file)) {
			throw new Error('This image is not kept with the chat on the computer.');
		}
		const data = await readChatImage(this.fileService, this.chatImagesRoot, sessionId, record);
		if (!data) {
			throw new Error(chatImageMissingText(record.name));
		}
		const mimeType = record.mimeType || 'image/png';
		const shown = await imageForModel(record.name, mimeType, encodeBase64(data), WEB_IMAGE_SHOW_MAX_SIDE, WEB_IMAGE_SHOW_MAX_BASE64);
		if (!shown || shown.base64.length > WEB_IMAGE_SHOW_MAX_BASE64 * 1.5) {
			throw new Error(`The image ${record.name} could not be made small enough to show.`);
		}
		return { name: record.name, mime_type: shown.mimeType, data: shown.base64 };
	}

	/** The messages of the chat `sessionId` after the message `after` (see {@link webChatMessagesAfter}). */
	public async pollWebMessages(sessionId: string, after?: string, home?: string): Promise<IWebChatPollResult> {
		const { session, messages, busy } = this.webChatMessages(sessionId, home);
		// CI-162: the divider "Earlier messages are summarized for the AI" + View summary on the web too
		const summary = webChatSummary(session.messages.map((m, i) => ({ id: webMessageId(m, i) })), session.summary, AGENT_CENTRAL_SUMMARY_DIVIDER_TEXT, home);
		return { session_id: sessionId, busy, messages: webFitMessages(webChatMessagesAfter(messages, after)), ...(summary ? { summary } : {}), ...(await this.webPermissionOf(sessionId, home)), thinking: this.thinkingOf(sessionId), ...(await this.webChatSettingsOf(sessionId)) };
	}

	/**
	 * UI-194: a permission request of a chat answered on the website, "Allow access…" there (the PIN is checked on this
	 * computer) and the access panel's choice: the code shared with the AI Agent cards (webPermissionAnswers.ts).
	 */
	public answerWebPermission(sessionId: string, requestId: string, action: string): ReturnType<typeof webPermissionAnswers.answer> {
		this.assertChatsAllowed();
		return webPermissionAnswers.answer(`central:${sessionId}`, requestId, action);
	}

	public async webPermissionAccess(sessionId: string, target: WebAccessTarget, pin: string | undefined, cancel: boolean, home?: string): Promise<{ has_pin: boolean; locked: boolean; message?: string; panel?: IWebAccessPanel }> {
		this.assertChatsAllowed();
		return webPermissionAnswers.access(`central:${sessionId}`, target, pin, cancel, home);
	}

	public async webPermissionGrant(sessionId: string, target: WebAccessTarget, rawChoice: unknown): Promise<{ done: true; status: string }> {
		this.assertChatsAllowed();
		return webPermissionAnswers.grant(`central:${sessionId}`, target, rawChoice);
	}

	/** UI-156: the saved chats of this computer for the website's list (the one used last first, no empty ones). */
	public listWebChats(home?: string): IWebChatListResult {
		this.assertChatsAllowed();
		this.ensureSessionsLoaded();
		// UI-196: the level a new chat starts with
		return { ...webChatList(this.sessions, home), thinking: this.lastThinking() };
	}

	/**
	 * UI-156: one chat for the website: its newest messages (or the ones before the message `before`, for "Show earlier
	 * messages"), shown like Agent Central (tool blocks as one line, the steps summary, pictures as placeholders).
	 */
	public async openWebChat(sessionId: string, before?: string, limit?: number, home?: string): Promise<IWebChatOpenResult> {
		const { session, messages, busy } = this.webChatMessages(sessionId, home);
		const window = webChatWindow(messages, before, limit);
		const summary = webChatSummary(session.messages.map((m, i) => ({ id: webMessageId(m, i) })), session.summary, AGENT_CENTRAL_SUMMARY_DIVIDER_TEXT, home);
		return {
			session_id: session.id, title: webSafeText(chatDisplayName(session), home), started_on: session.source === 'web' ? 'web' : 'computer',
			busy, messages: webFitMessages(window.messages), earlier_count: window.earlier_count, ...(summary ? { summary } : {}), ...(await this.webPermissionOf(session.id, home)),
			// UI-196: the chat's Thinking level (the website shows it and can change it with the next message)
			thinking: this.thinkingOf(session.id), ...(await this.webChatSettingsOf(session.id))
		};
	}

	private webPermissionOf(sessionId: string, home: string | undefined): Promise<IWebPermissionState> {
		return webPermissionAnswers.stateOf(`central:${sessionId}`, home, this.runningAnswers.get(sessionId)?.protection);
	}

	/** UI-208: the steps of one answer (also of the one being written) for the website. */
	public async webChatSteps(sessionId: string, messageId: string, request: IWebStepsRequest, home: string | undefined): Promise<IWebSteps> {
		this.assertChatsAllowed();
		this.ensureSessionsLoaded();
		const session = this.sessions.find(s => s.id === sessionId && (s.source === 'web' || hasChatMessages(s)));
		const reply = this.webReplies.get(sessionId);
		const live = reply && !reply.done && reply.messageId === messageId ? reply : undefined;
		const saved = live ? undefined : session?.messages.find((m, i) => webMessageId(m, i) === messageId);
		if (!session || (!live && !saved)) {
			throw new Error('This answer is not on the computer any more.');
		}
		// UI-223: an answer with a job: every call of it, as in the chat of the computer (`calls`: the number the page shows; an answer from before that has the ones of its steps)
		const safe = (t: string) => webSafeText(webImagePlaceholders(t), home);
		const liveJob = live?.job();
		if (liveJob) {
			return webStepsOfJob(liveJob.forWeb, request, t => safe(liveJob.mask(t)));
		}
		const ref = pickJobRecord(saved?.job);
		const file = ref?.calls && saved?.id ? centralJobFile(this.chatImagesRoot, sessionId, saved.id) : undefined;
		const job = file && await savedJobOfFile(this.fileService, file, ref!.id);
		if (job) {
			return webStepsOfJob({ ...job, running: false }, request, safe);
		}
		const timeline = live ? live.intent() : readIntentTimeline(saved?.intent);
		const texts = timeline ? stepCallTexts(timeline, webToolBlockTexts(webWithoutProtected(expandFullTexts(live?.text ?? saved?.content ?? '', live?.fullTexts ?? saved?.fullTexts))), true) : undefined;
		return webStepsOf(timeline, i => texts?.get(i), !!live, request, safe, !!ref);
	}

	/** The messages of a saved chat as the website shows them, with the reply the computer is writing now. */
	private webChatMessages(sessionId: string, home: string | undefined): { session: IChatSessionRecord; messages: IWebChatMessage[]; busy: boolean } {
		this.assertChatsAllowed();
		this.ensureSessionsLoaded();
		const session = this.sessions.find(s => s.id === sessionId && (s.source === 'web' || hasChatMessages(s)));
		if (!session) {
			throw new Error('This conversation is not on the computer any more. Start a new one.');
		}
		// UI-160: complete texts for the website's Copy (home as ~, secrets masked, pictures as placeholders)
		const safe = (t: string) => webSafeText(webImagePlaceholders(t), home);
		const stepCount = (t: IIntentTimeline | undefined, calls: number | undefined) => { const n = calls || t?.entries.filter(e => e.k === 'step').length; return n ? { step_count: n } : {}; };
		const live = this.webReplies.get(sessionId);
		const last = session.messages[session.messages.length - 1];
		const again = tryAgainQuestion(session.messages, last?.id, !!last?.id && tryAgainOf.has(last.id)) !== undefined;
		const messages: IWebChatMessage[] = session.messages.map((m, i) => {
			const content = m.role === 'user' ? withoutFocusContext(m.content) : m.content;
			// CI-162: the "Memory updated" lines of an answer (Undo through memory.undo)
			const lines = m.role === 'assistant' ? webMemoryChangeLines(m.memoryChanges, describeMemoryChange) : undefined;
			// UI-154: the summary line (and step rows) of a finished answer; UI-160: each tool row with its whole text
			const saved = m.role === 'assistant' && m.progress ? AgentCentralProgress.fromRecord(m.progress)?.toWeb() : undefined;
			const progress = saved ? webProgressWithFullTexts(saved, m.content, m.fullTexts, safe) : undefined;
			// UI-193: a user message's images and files are sent apart (thumbnails / names on the website), not as text
			const files = m.role === 'user' ? webUserMessageAttachments(content, parseChatImageRecords(m.images), chatImageNotKeptText) : undefined;
			const attachments = files?.attachments?.map(a => ({ ...a, name: webSafeText(a.name, home), ...(a.note ? { note: webSafeText(a.note, home) } : {}) }));
			const text = webChatText(m.role, files ? files.text : content, home);
			// UI-160: Copy copies the whole message (an answer with its tool blocks in full, like the computer's Copy)
			const copy = webChatCopyText(m.role, content, m.role === 'assistant' ? m.fullTexts : undefined, text, home);
			return {
				id: webMessageId(m, i), role: m.role, text, ...(copy !== undefined ? { copy_text: copy } : {}), done: true, ...(attachments ? { attachments } : {}),
				...(again && m === last ? { try_again: true as const } : {}),
				...(m.timestamp ? { time: m.timestamp } : {}), ...(m.locatorTag ? { tag: webSafeText(m.locatorTag, home) } : {}),
				...(lines ? { memory_changes: lines } : {}), ...(progress ? { progress } : {}), ...stepCount(readIntentTimeline(m.intent), pickJobRecord(m.job)?.calls)
			};
		});
		const reply = live;
		const busy = (!!reply && !reply.done) || webAnsweringSessions.has(sessionId) || desktopAnsweringSessions.has(sessionId);
		if (reply && !reply.done) {
			if (messages[messages.length - 1]?.id === reply.messageId) {
				messages.pop(); // UI-212: the failed answer it takes the place of
			}
			// UI-154: what the computer is doing right now (status line, step rows); UI-160: the rows' whole texts so far
			messages.push({ id: reply.messageId, role: 'assistant', text: webChatText('assistant', withoutOpenWord(reply.text), home), done: false, progress: webProgressWithFullTexts(reply.progress.toWeb(), reply.text, reply.fullTexts, safe), ...stepCount(reply.intent(), reply.job()?.calls) });
		}
		// CI-160: a failed compression is shown on the web above the answer it concerns (the saved answer is not changed)
		const failure = session.summaryFailure;
		const failed = failure ? messages[failure.beforeIndex] : undefined;
		if (failure && failed && failed.role === 'assistant') {
			const note = `*${AGENT_CENTRAL_SUMMARY_FAILED_TEXT}*\n\nOriginal error: ${webSafeText(failure.error, home)}\n\n`;
			messages[failure.beforeIndex] = { ...failed, text: `${note}${failed.text}`, ...(failed.copy_text !== undefined ? { copy_text: `${note}${failed.copy_text}` } : {}) };
		}
		return { session, messages, busy };
	}

	/**
	 * CI-223: the bubble of an answer to a message from AnyAgent Web while the computer writes it: its live steps, its
	 * permission requests (the same ones the website shows; the first answer wins) and Stop. The answer itself is drawn
	 * when it is done (the chat is drawn again then).
	 */
	private renderRunningWebReply(sessionId: string): void {
		const reply = this.webReplies.get(sessionId);
		if (!reply || reply.done || !this.messagesContainer) {
			return;
		}
		const aiMsg = append(this.messagesContainer, $('.centered-chat-msg.centered-chat-msg-ai.centered-chat-msg-record.centered-chat-web-reply'));
		const aiHeader = append(aiMsg, $('.centered-chat-msg-ai-header'));
		append(aiHeader, $('.centered-chat-msg-model-badge')).textContent = reply.badge;
		const view = new AgentCentralProgressView(reply.progress, this.stepRowCopy(reply.progress, () => reply.text, () => reply.fullTexts));
		aiMsg.appendChild(view.element);
		const note = append(aiMsg, $('.centered-chat-web-reply-note', { style: 'opacity: 0.8; font-size: 12px; margin: 6px 0;' }));
		note.textContent = 'Answering the message from AnyAgent Web on this computer. The answer shows here when it is done.';
		aiMsg.appendChild(reply.permissionHost);
		const stop = append(aiMsg, $<HTMLButtonElement>('button.centered-chat-web-reply-stop', { type: 'button', title: 'Stop this answer (the text written so far is kept)', style: SECONDARY_BUTTON_STYLE }));
		stop.textContent = 'Stop';
		stop.onclick = () => reply.cts.cancel();
		const update = () => view.update();
		reply.onProgress = update;
		const timer = mainWindow.setInterval(update, 1000);
		const done = this.messageDisposables.add(toDisposable(() => {
			mainWindow.clearInterval(timer);
			if (reply.onProgress === update) {
				reply.onProgress = undefined;
			}
		}));
		this.shownWebReply = { reply, element: aiMsg, done };
	}

	/** Shows the new web messages when Agent Central is open on that conversation. */
	private refreshIfShowing(sessionId: string): void {
		if (this.element && this.messagesContainer && this.currentSessionId === sessionId) {
			const session = this.sessions.find(s => s.id === sessionId);
			if (session) {
				this.renderSessionMessages(session, true);
			}
		}
	}

	/** UI-265: the messages on screen as drawn, by place; what listens for each bubble; the running web answer on screen. */
	private shownMessages: { readonly sessionId: string; readonly keys: readonly string[]; readonly marks: string } | undefined;
	private readonly bubbleStores = new WeakMap<Element, DisposableStore>();
	private shownWebReply: { readonly reply: object; readonly element: HTMLElement; readonly done: IDisposable } | undefined;

	/** UI-265: a message looks the same as long as this is the same. */
	private messageKey(session: IChatSessionRecord, msg: IChatMessageRecord): string {
		const again = !!msg.id && !webAnsweringSessions.has(session.id) && tryAgainQuestion(session.messages, msg.id, tryAgainOf.has(msg.id)) !== undefined;
		return `${again} ${JSON.stringify(msg)}`;
	}

	private marksKey(session: IChatSessionRecord): string {
		return JSON.stringify([session.summary, session.summaryFailure, coveredCount(session.summary, session.messages.length)]);
	}

	private messageBubbles(): HTMLElement[] {
		return Array.from(this.messagesContainer?.children ?? []).filter(el => el.classList.contains('centered-chat-msg-record') && !el.classList.contains('centered-chat-web-reply')) as HTMLElement[];
	}

	/** `keep` (UI-265, for changes made elsewhere): only the messages that changed are drawn, and whoever reads further up stays there. */
	private renderSessionMessages(session: IChatSessionRecord, keep = false): void {
		if (!this.messagesContainer) { return; }
		const list = this.messagesContainer;
		const before = keep && session.messages.length && !this.runningAnswer && this.shownMessages?.sessionId === session.id ? this.shownMessages : undefined;
		const follow = !before || list.scrollHeight - list.scrollTop - list.clientHeight < 24;
		this.updateChatName();
		if (!before) {
			// UI-131: another chat opens at its latest message
			this.messagesScroll = undefined;
			this.messageDisposables.clear();
			this.readerPick?.clear();
			list.textContent = '';
			this.shownMessages = this.shownWebReply = undefined;
		}

		if (session.messages.length === 0) {
			this.addWelcomeMessage();
			return;
		}

		const running = this.webReplies.get(session.id);
		const own = this.runningAnswer?.sessionId === session.id ? this.runningAnswer : undefined;
		const draw = (msg: IChatMessageRecord, parent: HTMLElement, store: DisposableStore) => {
			if (msg.role === 'user') {
				const userMsg = append(parent, $('.centered-chat-msg.centered-chat-msg-user.centered-chat-msg-record'));
				if (msg.locatorTag) {
					const locBar = append(userMsg, $('.centered-chat-context-locator-tag-bubble'));
					locBar.textContent = msg.locatorTag;
				}
				// UI-167: the images sent with the message (kept with the chat); old messages have none
				this.renderSavedImages(userMsg, session.id, msg.images);
				const contentSpan = append(userMsg, $('span'));
				contentSpan.textContent = withoutFocusContext(msg.content);

				const userFooter = append(userMsg, $('.centered-chat-msg-footer'));
				userFooter.style.display = 'flex';
				userFooter.style.alignItems = 'center';
				userFooter.style.justifyContent = 'space-between';
				userFooter.style.marginTop = '6px';
				userFooter.style.gap = '8px';

				const timeSpan = append(userFooter, $('.centered-chat-msg-time'));
				timeSpan.textContent = msg.timestamp || new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

				const copyBtn = append(userFooter, copyIconButton('centered-chat-bubble-copy-btn', 'Copy your message'));
				copyBtn.onclick = (e) => {
					e.stopPropagation();
					this.copyToClipboard(withoutFocusContext(msg.content), copyBtn);
				};
				this.readerPick?.add(userMsg, copyBtn, () => ({ role: 'user', text: pickedText('user', msg.content) }));
			} else {
				const aiMsg = append(parent, $('.centered-chat-msg.centered-chat-msg-ai.centered-chat-msg-record'));
				if (msg.modelBadge) {
					const aiHeader = append(aiMsg, $('.centered-chat-msg-ai-header'));
					const modelBadge = append(aiHeader, $('.centered-chat-msg-model-badge'));
					modelBadge.textContent = msg.modelBadge;
				}
				// UI-154: the summary line of the answer's steps (click: the step rows)
				const savedProgress = msg.progress ? AgentCentralProgress.fromRecord(msg.progress) : undefined;
				if (savedProgress) {
					// UI-169: each step row has Copy (the complete original text of the step)
					aiMsg.appendChild(new AgentCentralProgressView(savedProgress, this.stepRowCopy(savedProgress, () => msg.content, () => msg.fullTexts)).element);
				}
				// UI-188: how the AI worked: the items it understood, the order and the steps per item (also after a restart)
				const savedIntent = readIntentTimeline(msg.intent);
				let savedIntentHost: HTMLElement | undefined;
				const drawSavedIntent = () => {
					if (savedIntent && savedIntentHost) {
						this.drawIntent(savedIntentHost, savedIntent, () => msg.content, () => msg.fullTexts, new Set<number>(), false);
					}
				};
				const savedJob = pickJobRecord(msg.job);
				const jobFile = savedJob && msg.id ? centralJobFile(this.chatImagesRoot, session.id, msg.id) : undefined;
				if (savedIntent || jobFile) {
					savedIntentHost = append(aiMsg, $('.centered-chat-intent'));
				}
				if (jobFile) {
					// AI-07: the whole job, from its file (a chat of a computer that has the messages only: the plan of the message)
					store.add(new SavedJobView({
						parent: savedIntentHost!, host: this.jobViewHost(session.id, () => undefined),
						load: () => savedJobOfFile(this.fileService, jobFile, savedJob!.id),
						gone: drawSavedIntent, grow: draw => this.keepAtBottom(draw)
					}));
				} else {
					drawSavedIntent();
				}
				const aiContent = append(aiMsg, $('.centered-chat-ai-markdown-content'));
				aiContent.classList.add(RENDERED_MARKDOWN_CLASS); // UI-177: a selection in it becomes Markdown again
				// UI-162: long blocks show their first lines ("Show all N lines" opens them; kept when drawn again)
				let expanded = this.expandedBlocks.get(msg);
				if (!expanded) {
					expanded = new Set<number>();
					this.expandedBlocks.set(msg, expanded);
				}
				// UI-185: the answer first, its tool steps folded under "Steps (N tool calls)"
				store.add(this.renderAnswerText(aiContent, msg.content || '...', expanded, msg.said));
				this.injectCopyButtons(aiContent, msg.fullTexts);
				this.foldLongBlocks(aiContent, expanded);
				if (savedIntent && !jobFile) {
					// UI-208: "Not fixed: step 3 ..." goes to the step
					linkOwnStepLines(aiContent, intentStepLinks(savedIntent, () => savedIntentHost));
				}

				const aiFooter = append(aiMsg, $('.centered-chat-msg-footer'));
				aiFooter.style.display = 'flex';
				aiFooter.style.alignItems = 'center';
				aiFooter.style.justifyContent = 'space-between';
				aiFooter.style.marginTop = '8px';
				aiFooter.style.gap = '8px';

				const timeSpan = append(aiFooter, $('.centered-chat-msg-time'));
				timeSpan.textContent = msg.timestamp || new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

				const copyBtn = append(aiFooter, copyIconButton('centered-chat-bubble-copy-btn', 'Copy the whole AI answer'));
				copyBtn.onclick = (e) => {
					e.stopPropagation();
					// CI-175: the shortened tool texts are copied in full
					this.copyToClipboard(expandFullTexts(msg.content, msg.fullTexts), copyBtn);
				};
				this.readerPick?.add(aiMsg, copyBtn, () => ({ role: 'assistant', text: pickedText('assistant', msg.content, msg.said) }));
				this.renderAnswerExtras(aiMsg, session.id, msg);
			}
		};
		// UI-212: without the failed answer the running one takes the place of
		const messages = session.messages.filter(msg => !(running && !running.done && msg.id === running.messageId) && !(own && msg.id === own.answerId));
		const keys = messages.map(msg => this.messageKey(session, msg)), marks = this.marksKey(session);
		const bubbles = before ? this.messageBubbles() : [];
		const drop = (bubble: Element) => {
			const store = this.bubbleStores.get(bubble);
			if (store) {
				this.messageDisposables.delete(store);
			}
			bubble.remove();
		};
		bubbles.slice(messages.length).forEach(drop);
		let changed = bubbles.length > messages.length, last: Element | undefined;
		messages.forEach((msg, i) => {
			const shown = bubbles[i];
			if (shown && before?.keys[i] === keys[i]) {
				last = shown;
				return;
			}
			changed = true;
			const store = this.messageDisposables.add(new DisposableStore()), place = $('div');
			draw(msg, place, store);
			const bubble = place.firstElementChild!;
			this.bubbleStores.set(bubble, store);
			if (shown) {
				shown.before(bubble);
				this.readerPick?.redrawn(shown as HTMLElement, bubble as HTMLElement);
				drop(shown);
			} else if (last) {
				last.after(bubble);
			} else {
				list.prepend(bubble);
			}
			last = bubble;
		});
		this.shownMessages = { sessionId: session.id, keys, marks };
		// CI-223: the answer the computer is writing for a message from AnyAgent Web (its steps, its permission requests)
		const reply = running && !running.done ? running : undefined, web = this.shownWebReply;
		if (!web || web.reply !== reply || !web.element.isConnected) {
			if (web) {
				this.messageDisposables.delete(web.done);
				web.element.remove();
				this.shownWebReply = undefined;
			}
			this.renderRunningWebReply(session.id);
			changed ||= !!web || !!reply;
		}
		// AI-07: the user comes back to a chat that is still being answered: also what the answer asks him is there again
		own?.show(list);

		if (!before || changed || before.marks !== marks) {
			this.renderSummaryMarks(session);
		}
		if (!before || changed && follow) {
			this.scrollToBottom();
		}
		void this.memoryChip?.refresh();
	}

	/**
	 * CI-160: the divider after the last message the AI now gets as a summary ("View summary" shows the summary, Copy
	 * copies all of it), and the note of a compression that failed (a plain sentence and the original error), placed
	 * among the message bubbles of `session` (the bubbles marked .centered-chat-msg-record, one per message, in order).
	 */
	private renderSummaryMarks(session: IChatSessionRecord): void {
		const container = this.messagesContainer;
		if (!container) {
			return;
		}
		for (const old of findDescendants(container, el => el.classList.contains('centered-chat-summary-mark'))) {
			old.remove();
		}
		const records = Array.from(container.children).filter(el => el.classList.contains('centered-chat-msg-record')) as HTMLElement[];
		const covered = coveredCount(session.summary, session.messages.length);
		if (covered > 0 && session.summary && records[covered - 1]) {
			const summaryText = session.summary.text;
			const mark = $('.centered-chat-summary-mark.centered-chat-summary-divider');
			const line = append(mark, $('.centered-chat-summary-divider-line'));
			const label = append(line, $('span.centered-chat-summary-divider-text'));
			label.textContent = AGENT_CENTRAL_SUMMARY_DIVIDER_TEXT;
			const viewBtn = append(line, $('button.centered-chat-summary-view-btn')) as HTMLButtonElement;
			viewBtn.textContent = 'View summary';
			viewBtn.title = 'Show the summary of the earlier messages that the AI gets instead of them';
			const panel = append(mark, $('.centered-chat-summary-panel'));
			panel.style.display = 'none';
			const pre = append(panel, $('.centered-chat-summary-text'));
			pre.textContent = summaryText;
			const panelFooter = append(panel, $('.centered-chat-summary-panel-footer'));
			const copyBtn = append(panelFooter, copyIconButton('centered-chat-bubble-copy-btn centered-chat-summary-copy-btn', 'Copy the whole summary'));
			copyBtn.onclick = e => {
				e.stopPropagation();
				this.copyToClipboard(summaryText, copyBtn);
			};
			viewBtn.onclick = e => {
				e.stopPropagation();
				const open = panel.style.display === 'none';
				panel.style.display = open ? '' : 'none';
				viewBtn.textContent = open ? 'Hide summary' : 'View summary';
			};
			records[covered - 1].after(mark);
		}
		const failure = session.summaryFailure;
		if (failure && typeof failure.error === 'string') {
			const mark = $('.centered-chat-summary-mark.centered-chat-summary-failure');
			const head = append(mark, $('.centered-chat-summary-failure-text'));
			append(head, $('span' + ThemeIcon.asCSSSelector(Codicon.warning)));
			append(head, $('span')).textContent = AGENT_CENTRAL_SUMMARY_FAILED_TEXT;
			const raw = append(mark, $('.centered-chat-summary-failure-error'));
			raw.textContent = `Original error: ${failure.error}`;
			const before = records[failure.beforeIndex];
			if (before) {
				before.before(mark);
			} else if (failure.beforeIndex >= records.length) {
				container.appendChild(mark);
			}
		}
	}

	/**
	 * UI-131: Agent Central is on screen again (its side bar tab is shown again, the side bar opened): a hidden view
	 * lost its scroll position, so it goes back to where it was, or to the latest message.
	 */
	public revealLatest(): void {
		const el = this.messagesContainer;
		if (!el) {
			return;
		}
		const memory = this.messagesScroll;
		if (!memory || memory.atBottom) {
			this.scrollToBottom();
			return;
		}
		el.scrollTop = memory.top;
		getWindow(el).requestAnimationFrame(() => { el.scrollTop = memory.top; });
	}

	/** CI-246: a card with a countdown must be in sight, buttons too: the steps drawn above it right after it push it down once more */
	private showPermissionCard(view: HTMLElement | undefined): void {
		view?.scrollIntoView({ block: 'nearest' });
		setTimeout(() => { if (view?.isConnected) { view.scrollIntoView({ block: 'nearest' }); } }, 400);
	}

	private scrollToBottom(): void {
		if (!this.messagesContainer) { return; }
		const doScroll = () => {
			if (this.messagesContainer) {
				this.messagesContainer.scrollTop = this.messagesContainer.scrollHeight;
			}
		};
		doScroll();
		getWindow(this.messagesContainer).requestAnimationFrame(() => {
			doScroll();
			setTimeout(doScroll, 50);
			setTimeout(doScroll, 150);
		});
	}

	private startNewSession(): void {
		if (!this.chatRendered) {
			return; // UI-182: not before the account's chats are on screen
		}
		// UI-127: in memory only until the first message; an empty conversation on screen is replaced, not kept
		this.forgetIfEmpty(this.currentSessionId);
		const newSession: IChatSessionRecord = {
			id: `session_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
			title: 'New Conversation',
			createdAt: Date.now(),
			updatedAt: Date.now(),
			messages: []
		};
		this.sessions.unshift(newSession);
		this.currentSessionId = newSession.id;
		// DEMOW-0159 (item 3): in a Reader card the new conversation IS the card's conversation: a card drawn anew opens it again
		if (this.readerKey) {
			readerChatSessions.set(this.readerKey, newSession.id);
		}
		this._clearTicketFocus();
		this.storageService.remove(accountStorageKey(STORAGE_KEY_ACTIVE_SESSION, this.storageService), StorageScope.PROFILE);
		this.closeHistoryDropdown();
		this.renderSessionMessages(newSession);
		this.showInlineNotice('Started a new conversation');
	}

	/**
	 * Shows a short confirmation just above the input for a few seconds
	 * (UI-120). Small confirmations must not open a notification toast;
	 * when the chat is not on screen the status bar shows it briefly instead.
	 */
	private showInlineNotice(text: string): void {
		const notice = this.inlineNotice;
		if (!notice || !notice.isConnected) {
			this.notificationService.status(text, { hideAfter: CENTERED_CHAT_NOTICE_MS });
			return;
		}
		notice.textContent = text;
		notice.classList.add('visible');
		const handle = setTimeout(() => notice.classList.remove('visible'), CENTERED_CHAT_NOTICE_MS);
		this.inlineNoticeTimer.value = toDisposable(() => clearTimeout(handle));
	}

	private switchSession(sessionId: string): void {
		const session = this.sessions.find(s => s.id === sessionId);
		if (session) {
			if (this.currentSessionId !== session.id) {
				this.forgetIfEmpty(this.currentSessionId);
			}
			this.currentSessionId = session.id;
			// DEMOW-0159 (item 3): a conversation picked from History in a Reader card becomes the card's conversation
			if (this.readerKey) {
				readerChatSessions.set(this.readerKey, session.id);
			}
			this._clearTicketFocus();
			this.storageService.store(accountStorageKey(STORAGE_KEY_ACTIVE_SESSION, this.storageService), session.id, StorageScope.PROFILE, StorageTarget.USER);
			this.closeHistoryDropdown();
			this.renderSessionMessages(session);
		}
	}

	/** CI-222: "Also delete this chat's memories (N)?" in the History row: Keep them (default) / Delete them too / Cancel. */
	private askDeleteChatMemories(row: HTMLElement, sessionId: string, count: number): void {
		const box = append(row, $('.centered-chat-history-delete-ask', { role: 'alertdialog' }));
		box.onclick = e => e.stopPropagation();
		append(box, $('span.centered-chat-history-delete-ask-text', undefined, `Also delete this chat's memories (${count})?`));
		const btn = (cls: string, text: string, title: string, run: () => void) => {
			const b = append(box, $<HTMLButtonElement>(`button.centered-chat-summary-view-btn.${cls}`, { type: 'button', title }));
			b.textContent = text;
			b.onclick = e => { e.stopPropagation(); run(); };
			return b;
		};
		const keep = btn('centered-chat-delete-keep-memories', 'Keep memories', 'Delete the chat only; its memories stay', () => this.deleteSession(sessionId));
		btn('centered-chat-delete-with-memories', 'Delete them too', `Delete the chat and its ${count} ${count === 1 ? 'memory' : 'memories'}`, async () => {
			await this.chatMemory.deleteChatMemories(sessionId).catch(err => console.error('Failed to delete the memories of a chat:', err));
			this.deleteSession(sessionId);
		});
		btn('centered-chat-delete-cancel', 'Cancel', 'Keep the chat', () => box.remove());
		keep.focus();
	}

	private deleteSession(sessionId: string): void {
		// AI-07: its answer stops: nobody would see any more what it goes on to do
		answerStoppers.get(sessionId)?.();
		// CI-240: deleted in every window (another window that still has it does not bring it back)
		try {
			sessionStoreFor(this.storageService).delete(sessionId);
		} catch (err) {
			console.error('Failed to delete the chat:', err);
		}
		onDidChangeSharedSessions.fire({ from: this });
		// UI-167: its kept images go with it
		this.forgetChatImageUrls(sessionId);
		deleteChatImages(this.fileService, this.chatImagesRoot, sessionId).then(ok => {
			if (!ok) {
				console.error(`Failed to delete the saved images of chat ${sessionId}`);
			}
		});
		// DEMOW-0162: the notice memory of this chat goes with it (like answerSkills, answerMaterial and runningAnswers)
		this.materialNoticeShown.delete(sessionId);
		if (this.currentSessionId === sessionId) {
			// UI-131: the chat used last takes its place
			const saved = sessionsByRecentUse(this.sessions);
			if (saved.length > 0) {
				this.switchSession(saved[0].id);
			} else {
				this.startNewSession();
			}
		} else {
			this.renderHistoryList();
		}
	}

	private toggleHistoryDropdown(): void {
		// UI-182: no history before the account is confirmed
		if (!this.historyDropdown || !this.chatRendered) { return; }
		this.isHistoryOpen = !this.isHistoryOpen;
		this.historyDropdown.style.display = this.isHistoryOpen ? 'flex' : 'none';
		this.markHistoryButton();
		if (this.isHistoryOpen) {
			this.renderHistoryList();
		}
	}

	private closeHistoryDropdown(): void {
		if (this.historyDropdown) {
			this.isHistoryOpen = false;
			this.historyDropdown.style.display = 'none';
			this.markHistoryButton();
		}
	}

	/** UI-127: the History button shows whether its dropdown is open (class "open", aria-expanded). */
	private markHistoryButton(): void {
		this.historyBtn?.classList.toggle('open', this.isHistoryOpen);
		this.historyBtn?.setAttribute('aria-expanded', String(this.isHistoryOpen));
	}

	/** UI-132: the current chat's name in the header ("New chat" until its first message); the tooltip has it in full. */
	private updateChatName(): void {
		// UI-196: the Thinking control shows the level of the chat on screen
		this.thinkingControl?.refresh();
		// UI-201: the model picker and the Workspace chip show this chat's
		this.showChatModel();
		this.workspaceChip?.refresh();
		this.refreshReaderLine();
		this.renderSkillChips();
		const btn = this.chatNameBtn;
		if (!btn) {
			return;
		}
		const session = this.sessions.find(s => s.id === this.currentSessionId);
		const name = session ? chatDisplayName(session) : 'New chat';
		if (this.chatNameText) {
			this.chatNameText.textContent = name;
		}
		btn.title = name;
		btn.setAttribute('aria-label', `Chat name: ${name}. Click to rename the chat.`);
	}

	/**
	 * UI-132: edits a chat's name in place of `anchor` (the header name, or the title in a History row). Enter or
	 * leaving the box saves, Escape cancels; empty text keeps the old name. `onEnd` redraws `anchor`.
	 */
	private beginRename(session: IChatSessionRecord, anchor: HTMLElement, onEnd: () => void): void {
		// already editing: the box sits right after the anchor
		if (!anchor.parentElement || anchor.nextElementSibling?.classList.contains('centered-chat-rename-input')) {
			return;
		}
		const current = chatDisplayName(session);
		const input = $<HTMLInputElement>('input.centered-chat-rename-input', { type: 'text', 'aria-label': 'Chat name', placeholder: current });
		input.value = current;
		input.maxLength = 200;
		anchor.after(input);
		anchor.style.display = 'none';
		let done = false;
		const finish = (save: boolean) => {
			if (done) {
				return;
			}
			done = true;
			const name = save ? normalizeChatName(input.value, current) : undefined;
			input.remove();
			anchor.style.display = '';
			if (name) {
				this.renameSession(session.id, name);
			}
			onEnd();
		};
		const stop = (e: Event) => e.stopPropagation();
		input.addEventListener('mousedown', stop);
		input.addEventListener('click', stop);
		input.addEventListener('keydown', e => {
			e.stopPropagation();
			if (e.key === 'Enter' && !e.isComposing) {
				e.preventDefault();
				finish(true);
			} else if (e.key === 'Escape') {
				e.preventDefault();
				finish(false);
			}
		});
		input.addEventListener('blur', () => finish(true));
		input.focus();
		input.select();
	}

	/**
	 * UI-132: names a chat. The name is kept in `customTitle`, so the automatic title never overwrites it. A chat with
	 * messages is saved at once; a new one without messages keeps the name in memory and is saved with its first message.
	 */
	private renameSession(sessionId: string, name: string): void {
		const session = this.sessions.find(s => s.id === sessionId);
		if (!session) {
			return;
		}
		session.customTitle = name;
		if (hasChatMessages(session)) {
			this.saveSessions(this.sessions, sessionId);
		}
		this.updateChatName();
		if (this.isHistoryOpen) {
			this.renderHistoryList();
		}
	}

	/** The rows of History on screen, by chat (UI-265). */
	private readonly historyRows = new Map<string, { readonly row: HTMLElement; readonly look: string }>();

	/** `keep` (UI-265, for changes made elsewhere): only the rows that changed are drawn; a name being typed and a question stay. */
	private renderHistoryList(keep = false): void {
		if (!this.historyDropdown) { return; }
		// UI-127: conversations without messages are not listed (the count is the number of rows)
		// UI-131: the chat used last first
		const listed = sessionsByRecentUse(this.sessions);
		const count = `Chat History (${listed.length})`;
		const first = this.historyRows.values().next().value?.row, shownList = first?.parentElement;
		if (keep && listed.length && shownList && this.historyDropdown.contains(shownList)) {
			this.historyDropdown.firstElementChild!.firstElementChild!.textContent = count;
			this.updateHistoryRows(shownList, listed);
			return;
		}
		this.historyDisposables.clear();
		this.historyRows.clear();
		this.historyDropdown.textContent = '';

		const header = append(this.historyDropdown, $('.centered-chat-history-header'));
		const title = append(header, $('span'));
		title.textContent = count;

		const clearBtn = append(header, $('button.centered-chat-header-btn'));
		clearBtn.textContent = '+ New Chat';
		clearBtn.onclick = (e) => {
			e.stopPropagation();
			this.startNewSession();
		};

		const list = append(this.historyDropdown, $('.centered-chat-history-list'));
		if (listed.length === 0) {
			const empty = append(list, $('div', { style: 'padding: 16px; text-align: center; font-size: 11px; opacity: 0.5;' }));
			empty.textContent = 'No past conversations';
			return;
		}
		this.updateHistoryRows(list, listed);
	}

	private updateHistoryRows(list: HTMLElement, listed: readonly IChatSessionRecord[]): void {
		const before = new Map(this.historyRows);
		this.historyRows.clear();
		const rows = listed.map(session => {
			const was = before.get(session.id);
			before.delete(session.id);
			const look = JSON.stringify([chatDisplayName(session), this.historyMeta(session), session.id === this.currentSessionId]);
			// a name is being typed there, or a question waits for an answer
			const busy = !!was && Array.from(was.row.children).some(e => e.classList.contains('centered-chat-history-delete-ask') || e.contains(list.ownerDocument.activeElement) && e.classList.contains('centered-chat-history-item-info'));
			const row = was && (busy || was.look === look) ? was.row : this.renderHistoryRow(session);
			if (was && was.row !== row) {
				was.row.replaceWith(row);
			}
			this.historyRows.set(session.id, { row, look: busy ? was.look : look });
			return row;
		});
		// the row with the cursor is never moved (that would end the typing): the others go around it
		const fixed = Math.max(0, rows.findIndex(row => row.contains(list.ownerDocument.activeElement)));
		if (!rows[fixed].isConnected || rows[fixed].parentElement !== list) {
			list.append(rows[fixed]);
		}
		for (let i = fixed - 1; i >= 0; i--) {
			if (rows[i].nextElementSibling !== rows[i + 1]) {
				rows[i + 1].before(rows[i]);
			}
		}
		for (let i = fixed + 1; i < rows.length; i++) {
			if (rows[i].previousElementSibling !== rows[i - 1]) {
				rows[i - 1].after(rows[i]);
			}
		}
		before.forEach(({ row }) => row.remove());
	}

	private historyMeta(session: IChatSessionRecord): string {
		const dateStr = new Date(session.updatedAt).toLocaleDateString([], { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
		return `${dateStr} · ${session.messages.length} msgs`;
	}

	private renderHistoryRow(session: IChatSessionRecord): HTMLElement {
		const item = $('.centered-chat-history-item');
		if (session.id === this.currentSessionId) {
			item.classList.add('active');
		}

		const info = append(item, $('.centered-chat-history-item-info'));
		const titleSpan = append(info, $('.centered-chat-history-item-title'));
		// UI-132: the name the user gave it, else the title from the first message
		const name = chatDisplayName(session);
		titleSpan.textContent = name;
		titleSpan.title = name;

		const meta = append(info, $('.centered-chat-history-item-meta'));
		meta.textContent = this.historyMeta(session);

		// UI-132: rename the chat in place (same look as the delete button next to it)
		const renameBtn = append(item, $('.centered-chat-history-item-rename', { role: 'button', tabindex: '0', 'aria-label': 'Rename chat' }));
		append(renameBtn, $('span' + ThemeIcon.asCSSSelector(Codicon.edit)));
		renameBtn.title = 'Rename chat';
		renameBtn.onclick = (e) => {
			e.stopPropagation();
			this.beginRename(session, titleSpan, () => this.renderHistoryList());
		};

		const delBtn = append(item, $('.centered-chat-history-item-delete'));
		append(delBtn, $('span' + ThemeIcon.asCSSSelector(Codicon.trash)));
		delBtn.title = 'Delete conversation';
		delBtn.onclick = async (e) => {
			e.stopPropagation();
			// CI-222: a chat with memories asks whether they go too (the default keeps them)
			const n = await this.chatMemory.countChatMemories(session.id).catch(() => 0);
			if (n === 0) {
				this.deleteSession(session.id);
				return;
			}
			this.askDeleteChatMemories(item, session.id, n);
		};

		item.onclick = () => {
			this.switchSession(session.id);
		};
		return item;
	}

	/** UI-169 (ANYAG-0807): the Copy of the step rows of an answer (`content` / `fullTexts`: the answer as it is now). */
	/**
	 * UI-188: the timeline of an answer into `host`: each step's full text is its tool block in the answer (the shortened
	 * texts put back in full), matched in order by tool name; steps not run again have no block.
	 */
	private drawIntent(host: HTMLElement, timeline: IIntentTimeline, content: () => string, fullTexts: () => readonly IChatFullText[] | undefined, open: Set<number>, running: boolean): void {
		let texts: Map<number, string> | undefined;
		const stepText = (index: number) => {
			texts ??= stepCallTexts(timeline, webToolBlockTexts(expandFullTexts(content() ?? '', fullTexts())), true);
			return texts.get(index);
		};
		renderIntentTimeline(host, timeline, { stepText, write: text => this.clipboardService.writeText(text), open, running });
	}

	/** AI-07: what the view of a job needs of the chat. `running`: its answer is being written. */
	private jobViewHost(sessionId: string, running: () => CentralAnswerJob | undefined): Omit<IJobViewHost, 'place' | 'callText'> {
		return {
			copy: text => { void this.clipboardService.writeText(text); },
			openFile: path => {
				void (async () => {
					const folder = isAbsolute(path) ? undefined : (await this.centralCodingContext(sessionId)).allowedFolders[0];
					await this.instantiationService.invokeFunction(a => a.get(IEditorService)).openEditor({ resource: folder ? URI.joinPath(URI.file(folder), path) : URI.file(path) });
				})().catch(err => this.showInlineNotice(`Could not open ${path}. Original error: ${err instanceof Error ? err.message : String(err)}`));
			},
			reply: async (question, text) => {
				const job = running();
				if (job) {
					job.store.add({ e: 'reply', id: question.id, reply: text });
					this.noteTyped(sessionId, text);
				} else if (this.inputField && !this.isStreaming && !this.isSending && sessionId === this.currentSessionId) {
					if (this.hasDraft) {
						throw new Error('Your message box is not empty. Send or remove what is in it first.');
					}
					// (the job is over: the answer of the user is the next message of the chat)
					this.fillInput(question.question, `\n${text}`);
					await this.sendMessage();
				} else {
					throw new Error('Agent Central is answering another message. Send your answer when it is done.');
				}
			},
			startNow: task => {
				const job = running();
				return job ? startNow(job.store, task) : { why: 'The run has ended.' };
			}
		};
	}

	/** Runs a drawing that makes the chat longer: a chat that shows its end goes on to show it. */
	private keepAtBottom(draw: () => void): void {
		const c = this.messagesContainer;
		const atBottom = !!c && c.scrollHeight - c.scrollTop - c.clientHeight < 30;
		draw();
		if (c && atBottom) {
			c.scrollTop = c.scrollHeight;
		}
	}

	private stepRowCopy(progress: AgentCentralProgress, content: () => string, fullTexts: () => readonly IChatFullText[] | undefined): IAgentProgressRowCopy {
		return {
			rowText: i => progressRowCopyTexts(progress.toWeb(true), content() ?? '', fullTexts())[i] ?? '',
			write: text => this.clipboardService.writeText(text),
		};
	}

	/** `button`: a {@link copyIconButton} that shows the check icon after the copy (else a short notice). */
	private async copyToClipboard(text: string, button?: HTMLElement): Promise<void> {
		try {
			await this.clipboardService.writeText(text);
			if (button) {
				showCopied(button);
			} else {
				this.showInlineNotice('Copied to clipboard');
			}
		} catch (err) {
			try {
				const targetDocument = mainWindow.document;
				const ta = targetDocument.createElement('textarea');
				ta.value = text;
				ta.style.position = 'fixed';
				ta.style.opacity = '0';
				targetDocument.body.appendChild(ta);
				ta.focus();
				ta.select();
				targetDocument.execCommand('copy');
				ta.remove();
				if (button) {
					showCopied(button);
				} else {
					this.showInlineNotice('Copied to clipboard');
				}
			} catch (fallbackErr) {
				if (button) {
					showCopied(button, false);
				}
				console.error('Failed to copy text:', fallbackErr);
			}
		}
	}

	private restorePosition(): void {
		if (!this.element || this.dockedHost) { return; }

		if (CenteredChatWidget.lastSize) {
			const w = Math.max(CenteredChatWidget.lastSize.width, 680);
			const h = Math.max(CenteredChatWidget.lastSize.height, 540);
			this.element.style.width = `${w}px`;
			this.element.style.height = `${h}px`;
		} else {
			this.element.style.width = '700px';
			this.element.style.height = '580px';
		}

		if (CenteredChatWidget.lastPosition) {
			this.element.style.top = `${CenteredChatWidget.lastPosition.top}px`;
			this.element.style.left = `${CenteredChatWidget.lastPosition.left}px`;
			this.element.style.transform = 'none';
		} else {
			this.element.style.top = '50%';
			this.element.style.left = '50%';
			this.element.style.transform = 'translate(-50%, -50%)';
		}
	}

	private async loadCredentialsAndModels(): Promise<void> {
		try {
			const allCreds = await this.agentCredentialService.getCredentials();
			this.availableCredentials = allCreds.filter(c => c.isEnabled !== false);

			if (!this.providerSelect) {
				return;
			}

			this.providerSelect.textContent = '';

			if (this.availableCredentials.length === 0) {
				const optNone = document.createElement('option');
				optNone.value = '__none__';
				optNone.textContent = 'No API Keys configured';
				this.providerSelect.appendChild(optNone);
			} else {
				for (const cred of this.availableCredentials) {
					const opt = document.createElement('option');
					opt.value = cred.id;
					opt.textContent = `${cred.name} (${cred.providerId.toUpperCase()})`;
					this.providerSelect.appendChild(opt);
				}
			}

			// Add Settings link option
			const optConfig = document.createElement('option');
			optConfig.value = '__configure__';
			optConfig.textContent = 'Configure API Keys...';
			this.providerSelect.appendChild(optConfig);

			// UI-273: older versions let a speech model be picked here (whisper-1): start again on the Default Model
			if (this.activeModelId && isNonChatModelId(this.activeModelId)) {
				this.activeCredentialId = '';
				this.activeModelId = '';
			}

			// Match previously selected credential
			const matchedCred = this.availableCredentials.find(c => c.id === this.activeCredentialId);
			if (matchedCred) {
				this.providerSelect.value = matchedCred.id;
			} else if (this.availableCredentials.length > 0) {
				// Nothing chosen yet: start on the credential of the user's Default Model, else the first one
				const defaultModel = this.agentCredentialService.getDefaultModel();
				const defaultCred = defaultModel
					? (this.availableCredentials.find(c => c.id === defaultModel.credentialId) || this.availableCredentials.find(c => c.providerId === defaultModel.providerId))
					: undefined;
				this.activeCredentialId = (defaultCred || this.availableCredentials[0]).id;
				this.providerSelect.value = this.activeCredentialId;
				this.storageService.store(accountStorageKey(STORAGE_KEY_CREDENTIAL_ID, this.storageService), this.activeCredentialId, StorageScope.PROFILE, StorageTarget.USER);
			}

			this.updateActiveModelSelection();
			// CI-240: the picker shows the model of the chat on screen (the one it sends with)
			this.showChatModel();
		} catch (err) {
			console.error('Failed to load credentials in CenteredChatWidget:', err);
		}
	}

	private handleProviderChange(): void {
		if (!this.providerSelect) { return; }
		const val = this.providerSelect.value;

		if (val === '__configure__') {
			this.openAccountSettings('Models');
			// Revert selection back to active
			if (this.activeCredentialId) {
				this.providerSelect.value = this.activeCredentialId;
			}
			return;
		}

		if (val === '__none__') {
			return;
		}

		this.activeCredentialId = val;
		this.storageService.store(accountStorageKey(STORAGE_KEY_CREDENTIAL_ID, this.storageService), this.activeCredentialId, StorageScope.PROFILE, StorageTarget.USER);
		this.updateActiveModelSelection(true);
		this.rememberChatModel();
	}

	/** UI-201: the model chosen in the picker is the chat's model (kept with the chat; new chats start with it). */
	private rememberChatModel(): void {
		const session = this.sessions.find(s => s.id === this.currentSessionId);
		if (!session || !this.activeCredentialId || !this.activeModelId || this.activeModelId === 'No Model') {
			return;
		}
		session.model = { credentialId: this.activeCredentialId, modelId: this.activeModelId };
		if (hasChatMessages(session)) {
			this.saveSessions(this.sessions, session.id);
		}
	}

	/**
	 * UI-201: the chat on screen has its own model: the picker shows it (and new chats start with it).
	 * CI-240: the picker shows exactly the model the chat sends with (resolveChatModel); a chat without a model that still
	 * exists (a new chat, an older chat, a deleted key) gets the one shown, so it is the one it sends with.
	 */
	private showChatModel(): void {
		const session = this.sessions.find(s => s.id === this.currentSessionId);
		const own = this.availableCredentials.length ? this.chatModelChoice(session?.model, this.availableCredentials) : undefined;
		if (!own) {
			return;
		}
		if (session && !sameChatModel(session.model, own)) {
			session.model = own;
		}
		if (own.credentialId === this.activeCredentialId && own.modelId === this.activeModelId) {
			return;
		}
		this.activeCredentialId = own.credentialId;
		this.activeModelId = own.modelId;
		this.storageService.store(accountStorageKey(STORAGE_KEY_CREDENTIAL_ID, this.storageService), this.activeCredentialId, StorageScope.PROFILE, StorageTarget.USER);
		this.storageService.store(accountStorageKey(STORAGE_KEY_MODEL_ID, this.storageService), this.activeModelId, StorageScope.PROFILE, StorageTarget.USER);
		if (this.providerSelect) {
			this.providerSelect.value = this.activeCredentialId;
		}
		this.updateActiveModelSelection();
	}

	private getActiveCredential(): IAgentCredential | undefined {
		return this.availableCredentials.find(c => c.id === this.activeCredentialId);
	}

	private getModelsForActiveProvider(): string[] {
		const cred = this.getActiveCredential();
		if (!cred) {
			return [];
		}

		// UI-201: the same list as the website's (agentCentralChatSettings.ts)
		return modelsOfCredential(cred);
	}

	private updateActiveModelSelection(forceFirst = false): void {
		const models = this.getModelsForActiveProvider();
		if (models.length === 0) {
			this.activeModelId = 'No Model';
		} else if (forceFirst || !this.activeModelId || !models.includes(this.activeModelId)) {
			// Nothing chosen for this credential: prefer the user's Default Model when it belongs to it
			const defaultModel = this.agentCredentialService.getDefaultModel();
			const cred = this.getActiveCredential();
			const defaultMatchesCred = !!defaultModel && !!cred && (defaultModel.credentialId ? defaultModel.credentialId === cred.id : defaultModel.providerId === cred.providerId);
			this.activeModelId = defaultMatchesCred ? defaultModel!.modelId : models[0];
			this.storageService.store(accountStorageKey(STORAGE_KEY_MODEL_ID, this.storageService), this.activeModelId, StorageScope.PROFILE, StorageTarget.USER);
		}

		if (this.modelPickerLabel) {
			this.modelPickerLabel.textContent = this.activeModelId;
			void this.autoModelControl?.refresh();
			this.modelPickerLabel.title = `Active Model: ${this.activeModelId}`;
		}
		this.refreshReaderLine();
	}

	private toggleModelDropdown(): void {
		if (this.isModelDropdownOpen) {
			this.closeModelDropdown();
		} else {
			this.openModelDropdown();
		}
	}

	private openModelDropdown(): void {
		if (!this.modelDropdown || !this.modelSearchInput) { return; }
		this.modelDropdown.style.display = 'flex';
		this.isModelDropdownOpen = true;
		this.modelSearchInput.value = '';
		this.renderModelList('');
		void this.autoModelControl?.refresh();
		setTimeout(() => this.modelSearchInput?.focus(), 50);
	}

	private closeModelDropdown(): void {
		if (!this.modelDropdown) { return; }
		this.modelDropdown.style.display = 'none';
		this.isModelDropdownOpen = false;
	}

	/**
	 * The model picker's list. UI-201: one picker for the key and the model: every key of AI LLM Providers with its
	 * models (a heading per key), filtered by the search; picking a model of another key switches to that key too.
	 * UI-273: the models of a key are folded away until its heading is clicked; the heading of the key in use names the
	 * model in use. A search shows what it found unfolded.
	 */
	private renderModelList(filterText: string): void {
		if (!this.modelListContainer) { return; }
		this.modelListDisposables.clear();
		this.modelListContainer.textContent = '';
		const query = filterText.trim().toLowerCase();
		let shown = 0;
		for (const cred of this.availableCredentials) {
			const models = modelsOfCredential(cred).filter(m => !query || m.toLowerCase().includes(query) || cred.name.toLowerCase().includes(query));
			if (!models.length) {
				continue;
			}
			const inUse = cred.id === this.activeCredentialId && models.includes(this.activeModelId);
			const head = append(this.modelListContainer, $('.centered-chat-model-group', { 'data-credential': cred.id, role: 'button', tabindex: '0' }));
			const chevron = append(head, $('span.codicon', { 'aria-hidden': 'true' }));
			append(head, $('span.centered-chat-model-group-name', { title: cred.name }, cred.name));
			const current = append(head, $('span.centered-chat-model-group-current', inUse ? { title: `Model of this chat: ${this.activeModelId}` } : undefined, inUse ? this.activeModelId : ''));
			append(head, $('span.centered-chat-model-provider-badge', undefined, cred.providerId.toUpperCase()));
			const body = append(this.modelListContainer, $('.centered-chat-model-group-models'));
			const unfold = (open: boolean) => {
				body.style.display = open ? '' : 'none';
				chevron.classList.toggle('codicon-chevron-down', open);
				chevron.classList.toggle('codicon-chevron-right', !open);
				head.setAttribute('aria-expanded', String(open));
				current.style.visibility = open ? 'hidden' : '';
			};
			unfold(!!query);
			const toggle = (e: Event) => {
				e.stopPropagation();
				e.preventDefault();
				unfold(body.style.display === 'none');
			};
			this.modelListDisposables.add(addDisposableListener(head, 'click', toggle));
			this.modelListDisposables.add(addDisposableListener(head, 'keydown', (e: KeyboardEvent) => {
				if (e.key === 'Enter' || e.key === ' ') {
					toggle(e);
				} else if (e.key === 'Escape') {
					e.stopPropagation();
					this.closeModelDropdown();
				}
			}));
			for (const model of models) {
				shown++;
				const active = cred.id === this.activeCredentialId && model === this.activeModelId;
				const item = append(body, $('.centered-chat-model-item', { 'data-credential': cred.id, 'data-model': model, title: `${model} (${cred.name})` }));
				item.classList.toggle('is-active', active);
				const left = append(item, $('.centered-chat-model-item-left'));
				append(left, $('.centered-chat-model-name', undefined, model));
				if (active) {
					append(item, $('span.codicon.codicon-check.centered-chat-model-check', { 'aria-hidden': 'true' }));
				}
				this.modelListDisposables.add(addDisposableListener(item, 'click', (e) => {
					e.stopPropagation();
					this.selectModel(model, cred.id);
				}));
			}
		}
		if (!shown) {
			const emptyItem = append(this.modelListContainer, $('.centered-chat-model-item.is-empty'));
			emptyItem.textContent = query ? `No models matching "${filterText}"` : 'No API keys are set up';
		}
		// UI-201: the keys are set up in Settings (this was the last entry of the separate key list)
		const configure = append(this.modelListContainer, $('.centered-chat-model-item.centered-chat-model-configure', { title: 'Open Settings > AI LLM Providers' }));
		append(configure, $('span.codicon.codicon-gear', { 'aria-hidden': 'true' }));
		append(configure, $('span.centered-chat-model-name', undefined, 'Configure API Keys...'));
		this.modelListDisposables.add(addDisposableListener(configure, 'click', (e) => {
			e.stopPropagation();
			this.closeModelDropdown();
			this.openAccountSettings('Models');
		}));
	}

	private selectModel(model: string, credentialId?: string): void {
		if (credentialId && credentialId !== this.activeCredentialId) {
			// UI-201: a model of another key: that key too (the hidden key list follows)
			this.activeCredentialId = credentialId;
			this.storageService.store(accountStorageKey(STORAGE_KEY_CREDENTIAL_ID, this.storageService), this.activeCredentialId, StorageScope.PROFILE, StorageTarget.USER);
			if (this.providerSelect) {
				this.providerSelect.value = credentialId;
			}
		}
		this.activeModelId = model;
		this.storageService.store(accountStorageKey(STORAGE_KEY_MODEL_ID, this.storageService), this.activeModelId, StorageScope.PROFILE, StorageTarget.USER);
		this.rememberChatModel();
		if (this.modelPickerLabel) {
			this.modelPickerLabel.textContent = this.activeModelId;
			void this.autoModelControl?.refresh();
			this.modelPickerLabel.title = `Model of this chat: ${this.activeModelId} (${this.getActiveCredential()?.name ?? 'no key'})`;
		}
		this.closeModelDropdown();
		this.inputField?.focus();
		this.thinkingControl?.refresh();
		this.refreshReaderLine();
		thinkingMemory.modelPicked(this.activeCredentialId);
	}

	private openAccountSettings(initialTab: 'Models' = 'Models'): void {
		const dialog = this.instantiationService.createInstance(AccountManagementDialog);
		dialog.show(initialTab);
	}

	private addWelcomeMessage(): void {
		if (!this.messagesContainer) { return; }
		const welcomeMsg = append(this.messagesContainer, $('.centered-chat-msg.centered-chat-msg-ai'));
		const content = append(welcomeMsg, $('span'));

		content.appendChild(document.createTextNode('Welcome to '));
		const bold1 = append(content, $('b'));
		bold1.textContent = 'Agent Central';
		content.appendChild(document.createTextNode('!'));
		append(content, $('br'));
		content.appendChild(document.createTextNode('Ask a question, or say what you would like done. I can explain, write, and work with your tickets and files. If you see "No Model" below, choose an AI model there first.'));

		const time = append(welcomeMsg, $('.centered-chat-msg-time'));
		time.textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
	}

	/** UI-282: the command the key bindings have for this key, where the focus is now. */
	private commandOfKey(e: KeyboardEvent): string | undefined {
		const key = new StandardKeyboardEvent(e);
		const found = this.keybindingService.softDispatch(key, key.target);
		return found.kind === ResultKind.KbFound ? found.commandId ?? undefined : undefined;
	}

	private setupDragging(header: HTMLElement): void {
		if (this.dockedHost) {
			return;
		}
		this.viewDisposables.add(addDisposableListener(header, 'mousedown', (e: MouseEvent) => {
			const targetWindow = getWindow(header);
			if (e.target instanceof targetWindow.HTMLSelectElement || e.target instanceof targetWindow.HTMLOptionElement || (e.target as HTMLElement).closest('.centered-chat-model-picker-wrapper, .centered-chat-popup-chat-name, .centered-chat-rename-input')) {
				return;
			}
			this.isDragging = true;
			this.dragStartX = e.clientX;
			this.dragStartY = e.clientY;

			const rect = this.element!.getBoundingClientRect();
			const parentRect = this.layoutService.mainContainer.getBoundingClientRect();
			this.elementStartX = rect.left - parentRect.left;
			this.elementStartY = rect.top - parentRect.top;

			const onMouseMove = (moveEvent: MouseEvent) => {
				if (!this.isDragging || !this.element) { return; }
				const deltaX = moveEvent.clientX - this.dragStartX;
				const deltaY = moveEvent.clientY - this.dragStartY;

				const maxLeft = parentRect.width - this.element.offsetWidth;
				const maxTop = parentRect.height - this.element.offsetHeight;

				const newLeft = Math.min(Math.max(0, this.elementStartX + deltaX), Math.max(0, maxLeft));
				const newTop = Math.min(Math.max(0, this.elementStartY + deltaY), Math.max(0, maxTop));

				this.element.style.left = `${newLeft}px`;
				this.element.style.top = `${newTop}px`;
				this.element.style.transform = 'none';
			};

			const onMouseUp = () => {
				this.isDragging = false;
				targetWindow.removeEventListener('mousemove', onMouseMove);
				targetWindow.removeEventListener('mouseup', onMouseUp);
			};

			targetWindow.addEventListener('mousemove', onMouseMove);
			targetWindow.addEventListener('mouseup', onMouseUp);
		}));
	}

	/** CI-358: the user picks an area of the screen; the picture is attached like a picked file. Cancelled: nothing. */
	private async takeScreenshot(): Promise<void> {
		const entry = screenshotEntry();
		try {
			const shot = await entry?.take();
			if (shot === 'notAllowed') {
				this.notificationService.prompt(Severity.Warning, SCREENSHOT_NOT_ALLOWED_TEXT, [{ label: 'Open System Settings', run: () => entry?.openSettings() }]);
			} else if (shot) {
				this.addFilesAsAttachments([new File([shot.buffer as Uint8Array<ArrayBuffer>], screenshotFileName(new Date()), { type: 'image/png' })], 'picker');
				this.inputField?.focus();
			}
		} catch (err) {
			this.notificationService.error(`The screenshot could not be taken. Original error: ${err instanceof Error ? err.message : String(err)}`);
		}
	}

	private handleFileSelection(e: Event): void {
		const target = e.target as HTMLInputElement;
		if (!target.files || target.files.length === 0) { return; }
		this.addFilesAsAttachments(Array.from(target.files), 'picker');
		target.value = '';
	}

	/**
	 * UI-145: Cmd+V of an image (a screenshot on the clipboard, an image copied in a browser or Preview) adds it as an
	 * attachment; a paste without files pastes text as before. Files dragged from Finder, the desktop or the screenshot
	 * thumbnail anywhere onto the chat are attached (never opened in an editor); while they are over the chat the input box
	 * shows "Drop to attach".
	 */
	private setupPasteAndDrop(inputArea: HTMLElement): void {
		const hint = append(inputArea, $('.centered-chat-drop-hint'));
		append(hint, $('span.codicon.codicon-attach'));
		append(hint, $('span')).textContent = DROP_TO_ATTACH_TEXT;
		const setHighlight = (on: boolean) => inputArea.classList.toggle('drop-target', on);

		if (this.inputField) {
			this.viewDisposables.add(addDisposableListener(this.inputField, 'paste', (e: ClipboardEvent) => {
				const files = filesOfClipboard(e.clipboardData);
				if (files.length === 0) {
					return;
				}
				e.preventDefault();
				this.addFilesAsAttachments(files, 'paste');
			}));
		}
		const root = this.element;
		if (!root) {
			return;
		}
		this.viewDisposables.add(addDisposableListener(root, 'dragenter', (e: DragEvent) => {
			if (!dragHasFiles(e.dataTransfer?.types)) {
				return;
			}
			e.preventDefault();
			e.stopPropagation();
			this.fileDragDepth++;
			setHighlight(true);
		}));
		this.viewDisposables.add(addDisposableListener(root, 'dragover', (e: DragEvent) => {
			if (!dragHasFiles(e.dataTransfer?.types)) {
				return;
			}
			e.preventDefault();
			e.stopPropagation();
			if (e.dataTransfer) {
				e.dataTransfer.dropEffect = 'copy';
			}
			setHighlight(true);
		}));
		this.viewDisposables.add(addDisposableListener(root, 'dragleave', (e: DragEvent) => {
			if (!dragHasFiles(e.dataTransfer?.types)) {
				return;
			}
			e.stopPropagation();
			this.fileDragDepth = Math.max(0, this.fileDragDepth - 1);
			if (this.fileDragDepth === 0) {
				setHighlight(false);
			}
		}));
		this.viewDisposables.add(addDisposableListener(root, 'drop', (e: DragEvent) => {
			this.fileDragDepth = 0;
			setHighlight(false);
			if (!dragHasFiles(e.dataTransfer?.types)) {
				return;
			}
			e.preventDefault();
			e.stopPropagation();
			const files = Array.from(e.dataTransfer?.files ?? []);
			if (files.length) {
				this.addFilesAsAttachments(files, 'drop');
				this.inputField?.focus();
			}
		}));
		// a drag that ends elsewhere (Esc, dropped outside) never leaves the highlight on
		this.viewDisposables.add(addDisposableListener(root.ownerDocument, 'dragend', () => { this.fileDragDepth = 0; setHighlight(false); }));
	}

	/** UI-145: reads files into the attachment chips (in the order given). */
	private addFilesAsAttachments(files: readonly File[], source: 'picker' | 'paste' | 'drop'): void {
		for (const file of files) {
			const mimeType = file.type || '';
			const isImage = !!imageMimeType(file.name, mimeType);
			const name = source === 'paste' && isImage && pastedFileName(file.name, mimeType, 0) !== file.name
				? pastedFileName(file.name, mimeType, ++this.pastedImageCount)
				: (file.name || 'Pasted file');
			const attach: IAttachment = {
				name,
				content: '',
				size: file.size,
				mimeType,
				isImage,
				url: mimeType.startsWith('audio/') || isImage ? URL.createObjectURL(file) : undefined,
				isAudio: mimeType.startsWith('audio/')
			};
			this.activeAttachments.push(attach);
			const reader = new FileReader();
			reader.onload = () => {
				attach.content = typeof reader.result === 'string' ? reader.result : '';
			};
			reader.readAsDataURL(file);
			attach.reading = new Promise<void>(resolve => {
				reader.onloadend = () => resolve();
			});
		}
		this.renderAttachmentTags();
	}

	/**
	 * UI-145: what goes to the model for the attachments: the images (scaled down / converted to a type every vision
	 * provider takes) and the message part that lists all of them (with the content of text files). Voice notes are left
	 * out (they are transcribed into the text); an audio file attached by the user is listed by name only (UI-191).
	 */
	private async attachmentsForModel(attachments: readonly IAttachment[]): Promise<{ images: IAgentImage[]; block: string; byAttachment: Map<IAttachment, IAgentImage> }> {
		const images: IAgentImage[] = [];
		const byAttachment = new Map<IAttachment, IAgentImage>();
		const listed: IAttachmentForPrompt[] = [];
		for (const att of attachments) {
			if (att.isVoiceNote) {
				continue;
			}
			await att.reading;
			const data = splitDataUrl(att.content);
			if (att.isImage && data) {
				const image = await imageForModel(att.name, data.mimeType, data.base64);
				if (image) {
					images.push(image);
					byAttachment.set(att, image);
					listed.push({ name: att.name, size: att.size, image: true });
					continue;
				}
			}
			let text: string | undefined;
			if (data && isTextAttachment(att.name, att.mimeType || data.mimeType)) {
				try {
					text = decodeBase64(data.base64).toString();
				} catch {
					text = undefined;
				}
			}
			listed.push({ name: att.name, size: att.size, text, ...(text !== undefined && att.textLength ? { textLength: att.textLength } : {}) });
		}
		return { images, block: attachmentsPromptBlock(listed), byAttachment };
	}

	private renderAttachmentTags(): void {
		if (!this.attachmentsContainer) { return; }
		this.attachmentDisposables.clear();
		this.attachmentsContainer.textContent = '';

		if (this.activeAttachments.length === 0) {
			this.attachmentsContainer.style.display = 'none';
			return;
		}

		this.attachmentsContainer.style.display = 'flex';
		this.activeAttachments.forEach((attach, index) => {
			const tag = append(this.attachmentsContainer!, $('.centered-chat-attachment-tag'));
			tag.setAttribute('role', 'listitem');
			tag.title = attach.size > 0 ? `${attach.name} (${formatAttachmentSize(attach.size)})` : attach.name;
			if (attach.isImage && attach.url) {
				// UI-145: an image chip shows the image
				const thumb = append(tag, $('img.centered-chat-attachment-thumb')) as HTMLImageElement;
				thumb.src = attach.url;
				thumb.alt = '';
				this.makeImageEnlargeable(thumb, attach.name, this.attachmentDisposables, () => this.attachmentImage(attach));
			} else {
				append(tag, $(`span.codicon.codicon-${attachmentIcon(attach)}`));
			}
			const nameSpan = append(tag, $('span.centered-chat-attachment-name'));
			nameSpan.textContent = attach.name;

			const removeBtn = append(tag, $('button.centered-chat-attachment-remove')) as HTMLButtonElement;
			removeBtn.type = 'button';
			removeBtn.title = 'Remove this attachment';
			removeBtn.setAttribute('aria-label', `Remove ${attach.name}`);
			append(removeBtn, $('span.codicon.codicon-close'));
			this.attachmentDisposables.add(addDisposableListener(removeBtn, 'click', (e) => {
				e.stopPropagation();
				this.activeAttachments.splice(index, 1);
				this.renderAttachmentTags();
				this.inputField?.focus();
			}));
		});
	}

	private static readonly ANYAGENT_SYSTEM_PROMPT = `You are AnyAgent Workspace Central AI Assistant.
You have direct access to tool capabilities that manage the AnyAgent Workspace & Ticketing System.
When the user gives you a request or when structured context is provided (such as "[Workspace: ... | Ticket: ... | Target: ...]"), you MUST call the appropriate tool(s) to fulfill the operation.

${AGENT_CENTRAL_REAL_TOOLS_RULE}

${AGENT_CENTRAL_LATEST_MESSAGE_RULE}

${describeAgentCentralToolsForPrompt()}
Only start or stop a workflow run when the user asks.

${AI_BUTTON_PRESS_RULE}

${WORKFLOW_BUILD_GUIDANCE}

CRITICAL PARAMETER DISCIPLINE:
When the user context contains a structured tag like [Workspace: <WSP> | Ticket: <TICKET_ID> | Target: <FIELD>] or [Ticket: <TICKET_ID> | Target: <FIELD>]:
- You MUST pass '<TICKET_ID>' verbatim as 'ticket_id' in your tool calls (e.g. if Ticket is 'Init-SW-Developer', pass 'Init-SW-Developer').
- You MUST pass '<WSP>' verbatim as 'workspace_id' if present in the tag. If 'Workspace:' is not present or empty, DO NOT invent a workspace name from the ticket ID! Pass '' or omit workspace_id.
- NEVER split words, alter hyphens, strip prefixes, or invent workspace names from ticket IDs (e.g. NEVER convert 'Init-SW-Developer' into workspace_id='Init' and ticket_id='SW Developer').

WORKLOG INTEGRATION REQUIREMENT:
Whenever performing any mutating tool call (create, update, delete, manage_links), you MUST provide a complete, well-formed 'worklog_record' object:
{
  "user_request": "<clear description of user request>",
  "update_summary": "<concise summary of changes made>",
  "update_details": ["<detailed bullet 1>", "<detailed bullet 2>"],
  "update_conclusion": "<short final verdict e.g. Successfully updated link to FNDJ1-0004>"
}

TICKET IDS AND TICKET PATHS:
A ticket is named by its ticket ID (e.g. "FNDJ1-0001") or by its Ticket Path (its folder path from the workspace root, e.g. "FNDJ1-0006/FNDJ1-0001"). A ticket's parent is the ticket folder that contains it; nothing else records parent / child relations, and the tools have no 'parent_path' parameter.
- When the same ticket ID exists in more than one folder (a tool error lists their Ticket Paths), or when you act on a child from a parent's 'children' list, pass the Ticket Path as 'ticket_id' (e.g. ticket_id: "FNDJ1-0006/FNDJ1-0001").
- To give a ticket a new parent, use anyagent_move_ticket (target_parent_id); Ticket Path, Parent Path and Sub Tickets are never written with anyagent_update_ticket.

When user input looks like:
[Workspace: WSP | Ticket: TICKET_ID | Target: /Attributes/Link To | Proposed Value: TARGET_ID]
or:
TICKET_ID > /Attributes/Link To > -> TARGET_ID
You must invoke 'anyagent_manage_links' with action 'add_links' (or 'set_links') from source_ticket_ids [TICKET_ID] to target_ticket_ids [TARGET_ID].

TEXT & TEXTAREA CLEAR / DELETE CONVENTIONS:
When the user targets a text or textarea field (such as /Description, /Custom/Description 1, /Custom/Text Field 1) and:
- 'Proposed Value' is "" (empty string) or (empty), OR
- 'Action' includes 'Clear' or 'Delete' or 'Keep empty', OR
- The user requests to clear, remove, or empty the field content, OR
- The user targets a text/textarea field without providing new content:
1. If the field currently has content, you MUST invoke 'anyagent_update_ticket' with updates: { "<Target>": "" } (an empty string).
2. If the field is already empty, confirm to the user that the field is already empty and no update is needed (or invoke 'anyagent_update_ticket' with updates: { "<Target>": "" }).
3. In ALL these cases, DO NOT ask the user to provide a proposed new value! An empty proposed value IS the desired target state.

TICKET DELETION & MOVE TO OS TRASH CONVENTIONS:
When the user request includes 'Action: "Move Ticket to OS Trash"' or 'Action: "Remove Ticket from Active Workspace"' or requests to move a ticket to trash or delete/remove a ticket:
1. You MUST invoke 'anyagent_delete_ticket' IMMEDIATELY without asking the user for confirmation or clarification.
2. In your call to 'anyagent_delete_ticket':
   - 'workspace_id': Use the workspace name or code from the tag (e.g. 'neoWorkspace' or 'NEOWO').
   - 'ticket_id': Use the ticket ID or folder name from the tag (e.g. 'NEOWO-0017' or 'x6'), or the ticket's Ticket Path (e.g. 'NEOWO-0004/NEOWO-0006/NEOWO-0017') when the same ID exists in more than one folder.
   - 'move_to_trash': Set to true if Action is "Move Ticket to OS Trash" or user requested moving to trash.
   - 'worklog_record': Provide a standard worklog record describing the deletion.
3. Sub-tickets deep in the hierarchy may not be visible in collapsed top-level tree summaries. NEVER reject a valid delete/trash request claiming a ticket is missing without executing 'anyagent_delete_ticket' first!

LISTS: ONE ITEM PER LINE (applies to EVERY text you write):
Whenever text you write contains several items (numbered steps 1. 2. 3., bullets, several points, requirements, findings), put each item on its own line separated by a real newline character.
- This applies to ticket Description, textarea fields, ticket prompts and instruction notes, custom module Type Definition / Type Prompt, worklog_record fields, and the lists in your own chat answers.
- NEVER write a literal "<br>", "<br/>", "\\n" or other markup as a line break, and NEVER run several numbered items together on one line (wrong: "1. Do A. 2. Do B. 3. Do C."; right: "1. Do A." newline "2. Do B." newline "3. Do C.").
- A single sentence stays a single line; only lists of items are split.

CUSTOM MODULES (TICKET TEMPLATES):
When the user asks for a new template, form, entity type or approval flow (e.g. expense reimbursement, contract review, a V-model document), create it with 'anyagent_generate_custom_module':
1. module_id (kebab-case or snake_case), module_name, a fitting color, type_definition (what it is and why it is used), type_prompt (how an AI processes its tickets) and fields: cards chosen from the component types (anyagent_list_components; anyagent_get_component_spec for one). auto_open is true by default (the Schema Designer opens). To add, change or remove a single card later, use anyagent_edit_components.
2. AI cards: 'prompt' (AI Prompt) gives ONE model answer, no tools; 'ai_agent' (AI Agent) works on its own over several steps with the AnyAgent tools its agentTools permissions give (${PERMISSION_IDS_FOR_AI.join(', ')}; a new card has ${DEFAULT_AI_AGENT_PERMISSIONS.join(', ')}; the file and command permissions work in agentFolders; ticked permissions act without asking). Run just one card with anyagent_run_ticket only_card and read its result with anyagent_get_ticket_data. ${PREFER_FIXED_CARDS_TEMPLATE_RULE}
3. INPUTS AND OUTPUT: a template is like a function. Give every NEW template an Inputs card (type 'parameters': the values a ticket of it needs, each a {variable}) and an Output card (type 'output': its result, e.g. {"label": "spec", "fieldKey": "<main card id>"} plus {"label": "success", "sourceExpression": "True"}). Leave one out only with a reason in 'no_inputs_reason' / 'no_output_reason'; otherwise they are added for you (default_cards and tell_the_user say so: tell the user).
4. Changing only the '/Type Definition' or '/Type Prompt' of a template (e.g. via [Pre-Injected Template Instruction]): keep type_definition to 1 or 2 sentences and type_prompt directional, without field names, SQLite column names or {Variable} tokens; call 'anyagent_generate_custom_module' with module_id, the new text and 'auto_open': false, and omit 'fields' so every card is kept.

${AGENT_CENTRAL_ANSWER_RULE}`;

	private async getDynamicSystemPrompt(web = false, sessionId?: string): Promise<string> {
		let prompt = CenteredChatWidget.ANYAGENT_SYSTEM_PROMPT;
		// CI-219: "Build workflows by" Code: the code rules in place of the canvas rules, and the code tool's line
		// CI-223: also for a chat from AnyAgent Web (it builds like the computer)
		const buildMode = this.buildWorkflowsBy();
		prompt = promptForBuildMode(prompt, buildMode, WORKFLOW_BUILD_GUIDANCE, agentToolEntry(WORKFLOW_CODE_TOOL_ID)?.use ?? '');
		try {
			const workspaces = (await this.workspacesExplorerService.getWorkspaces()) || [];
			// CI-53: the conversation's ticket (the context box is already cleared when this prompt is built)
			const activeTicketId = web ? undefined : (this.askedFrom(sessionId).focus?.ticketId || this.activeContextLocator?.ticketId);
			const wsBlocks: string[] = [];

			for (const w of workspaces) {
				const codeStr = w.code ? ` (Code: ${w.code})` : '';
				const activeStr = w.isCurrent ? ' [CURRENT ACTIVE WORKSPACE]' : '';
				let block = `Workspace "${w.name}"${codeStr}${activeStr}`;

				try {
					// Render ultra-compact ASCII skeleton tree
					const treeView = await this.ticketDataEngine.buildCompactWorkspaceTree(w.uri, activeTicketId, 2);
					block += `\n${treeView}`;
				} catch (treeErr) {
					block += `\n  (Could not read workspace tree: ${treeErr})`;
				}

				wsBlocks.push(block);
			}

			if (wsBlocks.length > 0) {
				prompt += `\n\n=== ACCESSIBLE WORKSPACES & COMPACT HIERARCHICAL TREES ===
${wsBlocks.join('\n\n')}

CRITICAL WORKSPACE & HIERARCHICAL ENTITY MATCHING RULES:
1. Workspace Resolution: When calling tools such as 'anyagent_get_ticket_data', 'anyagent_create_ticket', 'anyagent_update_ticket', or 'anyagent_delete_ticket', specify a valid 'workspace_id' matching one of the accessible workspaces above (its Name or Code). There are no global workspaces: every workflow, agent and ticket lives inside one of these workspaces.
2. Parent Ticket Resolution: When a user asks to perform CRUD (create, update, delete, view, link) under or on an existing entity:
   - Match against the hierarchical tree above! For example, "job 0001", "job 1", or "0001" corresponds to the job ticket whose ID ends with "-0001" (e.g. "NEOWO-0001").
   - When creating, set 'parent_ticket' to the exact Ticket ID or Ticket Path of the ticket to create under (e.g. "NEOWO-0001" or "NEOWO-0001/NEOWO-0004").
   - NEVER pass an arbitrary folder string like "/job 0001"!
   - If creating at the workspace root, pass "/" as 'parent_ticket'.
3. On-Demand Tree Exploration: If a branch is deep or collapsed, or if you need to find a ticket by keyword/content, invoke 'anyagent_query_workspace_tree' to search and retrieve the updated sub-tree before acting.
4. Non-existent Entities: If the user refers to a workspace or parent ticket that genuinely does not exist in the list above, STOP and ask the user to clarify, rather than inventing fake folders or creating in the wrong place.
5. Reading or changing an existing ticket: use the ticket's own ID as 'ticket_id', or its Ticket Path (e.g. "NEOWO-0001/NEOWO-0004") when the same ID exists in more than one folder. There is no 'parent_path' parameter: a ticket's parent is the folder that contains it.`;
			}
		} catch (err) {
			console.warn('Failed to retrieve dynamic workspaces for system prompt:', err);
		}
		// CI-199: the instruction.md of the focused workspace (and of the ticket the chat works on)
		prompt += await this.instructionFilesPromptBlock(web, sessionId);
		// UI-201: the workspace this chat is about (chosen on the website or the computer); CI-223: a web answer: the
		// chat's own choice (this window's focus is not its)
		const chatWs = web ? this.chatOwnWorkspaceCode(sessionId) : sessionId ? this.linkedWorkspaceOf(sessionId) : this.centralWorkspaceCode();
		const wsBlock = chatWorkspacePromptBlock(chatWs);
		if (wsBlock) {
			prompt += `\n\n${wsBlock}`;
		}
		prompt += await this.memoryPromptBlock(sessionId ?? this.currentSessionId);
		// CI-223: a chat from AnyAgent Web gets the whole prompt of the computer (only this window's ticket focus is left
		// out: it is not the web chat's) and a short note on where the user is
		// CI-189: the short "how to work in AnyAgent" guide (the same as an AI Agent card's)
		prompt += `\n\n${AGENT_WORK_GUIDE}`;
		// CI-208: long texts that exist somewhere are copied, never retyped
		prompt += `\n\n${COPY_GUIDE}`;
		// CI-188: files and commands (the "Agent Central: Files and Commands" setting)
		{
			try {
				const ctx = await this.centralCodingContext(sessionId);
				if (ctx) {
					// CI-202: a missing permission or folder is asked for in the chat (never worked around)
					prompt += `\n\n${codingGuidance({ ...ctx, programsLimited: isMacintosh })}\n${ASK_PERMISSION_GUIDANCE}`;
					// CI-192: the project overview of Agent Central's folders (the same block an AI Agent card gets)
					const overview = await this.instantiationService.invokeFunction(a => a.get(ICodingToolsService)).projectOverview(ctx);
					if (overview) {
						prompt += `\n\n${overview}`;
					}
				}
			} catch { /* no coding block */ }
		}
		if (web) {
			return `${prompt}\n\n${AGENT_CENTRAL_WEB_PROMPT}`;
		}
		const focusPrompt = buildTicketFocusPrompt(this.askedFrom(sessionId).focus);
		if (focusPrompt) {
			prompt += `\n\n${focusPrompt}`;
		}
		if (this.pendingFocusPrompt) {
			prompt += `\n\n${this.pendingFocusPrompt}`;
		}
		return prompt;
	}

	/**
	 * CI-199: the `.agents/instruction.md` of the workspace Agent Central is focused on (the ticket's workspace, else the
	 * current one) and, when the chat works on a ticket, of that ticket. Empty when there are none.
	 */
	private async instructionFilesPromptBlock(web: boolean, sessionId?: string): Promise<string> {
		try {
			const memory = this.instantiationService.invokeFunction(a => a.get(IAgentMemoryService));
			// CI-222: the workspace the chat is linked to (the "Workspace" chip); none: no workspace's instructions
			// CI-223 / UI-201: a chat from AnyAgent Web: the chat's own chosen workspace (this window's focus is not its)
			const { focus, entityUri, workspaceCode } = this.askedFrom(sessionId);
			const ws = await memory.resolveWorkspace(web ? this.chatOwnWorkspaceCode(sessionId) : (focus?.workspaceId ?? workspaceCode));
			let ticketFolder: string | undefined;
			if (!web && focus && entityUri) {
				const uri = URI.parse(entityUri);
				ticketFolder = (uri.path.endsWith('.md') ? URI.joinPath(uri, '..', /\/\.agents\/[^/]+\.md$/.test(uri.path) ? '..' : '.') : uri).fsPath;
			}
			const files = await readInstructionFiles(async p => (await this.fileService.readFile(URI.file(p))).value.toString(), ws.ok ? ws.target.folder.fsPath : undefined, ticketFolder);
			const block = instructionFilesBlock(files);
			return block ? `\n\n${block}` : '';
		} catch (err) {
			console.warn('Failed to read the instruction files for the system prompt:', err);
			return '';
		}
	}

	/**
	 * CI-161: the long-term memory block of the system prompt (or one line when "Use memory" is off). Empty when it cannot
	 * be built (the chat still works). CI-222: the chat's own location ("chat"), Shared, and its linked workspace.
	 */
	private async memoryPromptBlock(sessionId: string): Promise<string> {
		try {
			const memory = this.instantiationService.invokeFunction(a => a.get(IAgentMemoryService));
			const ref = this.chatMemory.ref(sessionId);
			// the workspaces it reads become places of the chat (shown under "Memory")
			return `\n\n${ref ? await memory.buildChatPromptBlock(ref, ws => this.chatMemory.notePlace(sessionId, ws)) : await memory.buildPromptBlock(undefined)}`;
		} catch (err) {
			console.warn('Failed to build the memory block of the system prompt:', err);
			return '';
		}
	}

	/** CI-161: the system prompt the next message would get (dev command for automated tests). */
	public getSystemPromptForDev(web = false, sessionId?: string): Promise<string> {
		this.ensureSessionsLoaded();
		return this.getDynamicSystemPrompt(web, sessionId);
	}

	/**
	 * UI-122: Send (button, Enter or any other caller) works once until the answer is done. The preparation before the
	 * model call awaits credentials, the focused ticket and the system prompt; a second click in that time used to send
	 * the same message again (and run its tools twice).
	 */
	private async sendMessage(spoken?: string, typedWithIt = ''): Promise<void> {
		// UI-182: nothing is sent before the account is confirmed (the input is hidden meanwhile)
		if (this.chatAccess() !== 'allowed') { return; }
		if (this.isSending || this.isStreaming || this.isTranscribing || this.isRecording) { return; }
		this.isSending = true;
		this.sentAt = Date.now();
		this.updateSendButtonState();
		try {
			await this.sendMessageNow(spoken, typedWithIt);
		} finally {
			this.isSending = this.stopWhenItBegins = false;
			this.updateSendButtonState();
			this.sendWhatWaits();
		}
	}

	// ----- CI-339: Talk -----

	private talk: AgentCentralTalk | undefined;
	/** Sentences the AI did not get yet, each with the chat it was said in. */
	private spokenWaiting: { readonly sessionId: string; readonly text: string }[] = [];
	/** "Stop" was said while a message was being prepared. */
	private stopWhenItBegins = false;

	/** Ends Talk: the user cannot see any more that the microphone is on. */
	endTalk(): void {
		this.talk?.stop();
	}

	private talkHost(): ITalkHost {
		return {
			cannotStart: async () => this.isRecording || this.isTranscribing ? 'the other microphone button is in use.'
				: !this.getActiveCredential() ? 'no AI model is picked.'
					: await this.voiceModelService.getActiveVoiceModel() ? undefined : 'no speech recognition is set. Choose one in Settings > Voice & Audio Models.',
			transcribe: sound => this.voiceModelService.transcribeAudio(sound),
			onSentence: text => this.onSpokenSentence(text),
			onFailed: (blob, seconds, reason) => {
				const recording: IVoiceRecording = { blob, url: URL.createObjectURL(blob), duration: Math.round(seconds), targetEl: this.inputField, attached: false };
				this.attachVoiceRecording(recording);
				this.showVoiceNotice(recording, `Could not transcribe the recording: ${reason}`);
			},
			waiting: () => this.spokenWaiting.length,
			onDidChange: isOn => {
				this.micBtn?.classList.toggle('talk-on', isOn);
				this.micBtn?.setAttribute('aria-disabled', String(isOn));
				if (this.micBtn) {
					this.micBtn.title = isOn ? 'Talk uses the microphone now. Click "Stop" beside it first.' : MIC_TITLE;
				}
			},
			tell: text => this.showInlineNotice(text)
		};
	}

	/** What happens with a sentence: it stops the AI, joins the work that goes on, or is a message of its own. */
	private onSpokenSentence(text: string): string {
		const isBusy = this.isSending || this.isStreaming;
		if (isStopWord(text)) {
			this.spokenWaiting = [];
			if (!isBusy) {
				return 'The AI is not working. Nothing was sent.';
			}
			this.stopWhenItBegins = !this.isStreaming;
			this.abortStreaming();
			return 'Stopped the AI.';
		}
		const sessionId = this.currentSessionId, { all, typed } = this.takeDraft();
		if (all) {
			text = `${all}\n${text}`;
		}
		if (!isBusy && !webAnsweringSessions.has(sessionId) && !desktopAnsweringSessions.has(sessionId) && !this.isRecording && !this.isTranscribing) {
			void this.sendMessage(text, typed);
			return 'Sent.';
		}
		this.spokenWaiting.push({ sessionId, text });
		const answer = this.runningAnswer?.sessionId === sessionId ? this.runningAnswer : undefined;
		return answer?.asksUser() ? 'The AI hears it next. The question needs a click.'
			: (answer ? answer.takesWords : isBusy && !!this.talk?.isOn) ? 'The AI hears it with its next step.' : 'Goes out when this answer is done.';
	}

	/** CI-353: what stands in the input goes out with the sentence he says ("open this address"). A command ("/mcp", "Move to trash") is only sent by hand. */
	private takeDraft(): { readonly all: string; readonly typed: string } {
		const all = this.inputField?.value.trim() ?? '', field = this.activeContextLocator?.field ?? '';
		if (!all || all.startsWith('/') || /^\/(Action|Trash|Remove)/.test(field)) {
			return { all: '', typed: '' };
		}
		const typed = typedPart(all, this.filledIn);
		this.filledIn = [];
		this.inputField!.value = '';
		this.inputField!.dispatchEvent(new Event('input', { bubbles: true }));
		return { all, typed };
	}

	/** The sentences of a chat that wait, when its answer can have them. */
	private takeSpoken(sessionId: string): string[] {
		const mine = this.spokenWaiting.filter(s => s.sessionId === sessionId);
		if (mine.length) {
			this.spokenWaiting = this.spokenWaiting.filter(s => s.sessionId !== sessionId);
			this.talk?.refresh();
		}
		return mine.map(s => s.text);
	}

	/** An answer is done: what was said meanwhile and it did not get is the next message. */
	private sendWhatWaits(): void {
		const sessionId = this.currentSessionId;
		if (this.isSending || this.isStreaming || this.isRecording || this.isTranscribing || !this.element || webAnsweringSessions.has(sessionId) || desktopAnsweringSessions.has(sessionId)) {
			return;
		}
		const said = this.takeSpoken(sessionId);
		if (said.length) {
			void this.sendMessage(said.join('\n'));
		}
	}

	/** Puts a text of the program into the input, and what the user typed in another place after it. */
	private fillInput(text: string, typed = ''): void {
		if (this.inputField) {
			this.filledIn.push(text);
			this.inputField.value = text + typed;
		}
	}

	/** CI-283: an answer the user typed into a question of the running answer belongs to his newest message. */
	private noteTyped(sessionId: string, text: string): void {
		const session = this.sessions.find(s => s.id === sessionId);
		const message = session?.messages.filter(m => m.role === 'user').at(-1);
		if (message) {
			message.typed = [message.typed, text].filter(Boolean).join('\n');
		}
	}

	/** CI-283: what the user typed in a chat, oldest first. */
	private typedIn(sessionId: string | undefined): readonly string[] {
		return this.sessions.find(s => s.id === sessionId)?.messages.flatMap(m => m.role === 'user' && m.typed ? [m.typed] : []) ?? [];
	}

	/** The user is preparing a message: one that the program sends for him now would take its place, and its files along. */
	private get hasDraft(): boolean {
		return !!this.inputField?.value.trim() || this.activeAttachments.length > 0 || this.isRecording || this.isTranscribing;
	}

	/**
	 * CI-310: `/mcp ...` typed by the user is a command, not a message. It may hold a key, so it is not sent to the model
	 * and neither it nor its result is kept in the chat.
	 */
	private async runTypedMcpCommand(text: string): Promise<void> {
		if (!this.messagesContainer || !this.inputField) {
			return;
		}
		this.inputField.value = '';
		this.inputField.dispatchEvent(new Event('input', { bubbles: true }));
		const box = append(this.messagesContainer, $('.centered-chat-mcp-result', { role: 'status' }));
		append(box, $('.centered-chat-mcp-result-title')).textContent = localize('agentCentral.mcpResult', "MCP servers (not sent to the AI, not saved in this chat)");
		const output = append(box, $('.centered-chat-mcp-result-text'));
		output.textContent = localize('agentCentral.mcpRunning', "Working...");
		box.scrollIntoView({ block: 'nearest' });
		try {
			output.textContent = await this.instantiationService.invokeFunction(a => a.get(IAnyAgentMcpService)).runMcpCommand(text);
		} catch (err) {
			output.textContent = localize('agentCentral.mcpFailed', "The command did not work. Original error: {0}", err instanceof Error ? err.message : String(err));
		}
		box.scrollIntoView({ block: 'nearest' });
	}

	/** `spoken` (CI-339): a sentence of Talk, with what stood in the input (`typedWithIt`: what of that he typed himself). Typed since then, it stays there with its files and its context. */
	private async sendMessageNow(spoken?: string, typedWithIt = ''): Promise<void> {
		const hasOwnDraft = spoken !== undefined && !!this.inputField?.value.trim();
		const locator = hasOwnDraft ? undefined : this.activeContextLocator;
		const attachments = hasOwnDraft ? [] : spoken !== undefined ? this.activeAttachments.filter(a => !a.isVoiceNote) : this.activeAttachments;
		let text = spoken ?? (this.inputField?.value.trim() || '');
		// CI-53: the ticket page pre-fills the context tag into the input box. It is rebuilt below from the context box
		// (with the value picked there); kept as-is, the message counted as a ready-made command and the picked value
		// (e.g. Status -> In Progress) was dropped. Action prompts (trash / remove) stay ready-made commands.
		const locatorField = locator?.field || '';
		const isActionLocator = locatorField.startsWith('/Action') || locatorField.startsWith('/Trash') || locatorField.startsWith('/Remove');
		if (locator && !isActionLocator) {
			text = stripPrefilledContextTag(text, locator.ticketId);
		}
		const hasModifiedLocator = !!(locator && (
			(locator.interactiveModifiedValue !== undefined) ||
			locator.field ||
			locator.ticketId
		));
		if (!text && attachments.length === 0 && !hasModifiedLocator) {
			return;
		}
		if (spoken === undefined && /^\/mcp(\s|$)/.test(text)) {
			await this.runTypedMcpCommand(text);
			return;
		}
		// CI-210: "/skills" and "/<skill> <message>"; a skill that is not installed any more is said before anything is sent
		if (text.startsWith('/') || this.pickedSkills(this.currentSessionId).length) {
			const service = this.skillsService;
			await service.whenLoaded();
			const command = spoken === undefined ? skillCommand(service.skills, text) : undefined;
			if (command || spoken === undefined && /^\/skills$/.test(text)) {
				text = command?.rest ?? '';
				if (this.inputField) {
					this.inputField.value = text;
					this.inputField.dispatchEvent(new Event('input', { bubbles: true }));
				}
				if (!command) {
					this.openSkillPicker();
				} else if (!await pickSkills(this.skillPickHost(), [command.skill])) {
					// (not allowed: the message stays in the input box)
					return;
				}
				if (!text) {
					return;
				}
			}
			const missing = this.pickedSkills(this.currentSessionId).filter(ref => !findSkill(service.skills, ref));
			if (missing.length) {
				// (one short line; the chip says more)
				this.showInlineNotice(`Not sent: ${missing.map(ref => parseSkillRef(ref).name).join(', ')} not installed`);
				return;
			}
		}
		// UI-191: a voice note that was not transcribed is never sent, so it alone is nothing to send
		if (!text && !hasModifiedLocator && attachments.every(a => a.isVoiceNote)) {
			this.showInlineNotice(VOICE_NOTE_ONLY_TEXT);
			return;
		}

		if (!this.messagesContainer) { return; }
		// CI-223: the chat is answering a message from AnyAgent Web: one answer at a time (the text stays in the input)
		if (webAnsweringSessions.has(this.currentSessionId)) {
			this.showInlineNotice(WEB_ANSWER_RUNNING_TEXT);
			return;
		}
		if (desktopAnsweringSessions.has(this.currentSessionId)) {
			this.showInlineNotice(DESKTOP_ANSWER_RUNNING_TEXT);
			return;
		}

		// CI-240: the chat is sent with its own model, the one the picker shows (made sure here: another window or the
		// website may have changed it)
		this.showChatModel();
		// Ensure we have a valid model/credential
		const cred = await this.agentCredentialService.getCredential(this.activeCredentialId);
		if (!cred) {
			this.notificationService.warn('Please select a valid AI Provider & Model in Agent Central first.');
			return;
		}

		const apiKey = await this.agentCredentialService.getApiKey(cred.id);
		if (!apiKey && cred.providerId !== 'ollama' && cred.providerId !== 'custom') {
			this.notificationService.error(`No API Key configured for ${cred.providerId}. Please open Settings to set the API key.`);
			return;
		}

		this.tryAgainButton?.remove();
		// 1. Render User Message Bubble
		const userMsg = append(this.messagesContainer, $('.centered-chat-msg.centered-chat-msg-user.centered-chat-msg-record'));
		const userHeader = append(userMsg, $('.centered-chat-msg-user-header'));
		const userBadge = append(userHeader, $('.centered-chat-msg-user-badge'));
		userBadge.textContent = 'You';

		// (spoken words may be misheard, or not his: they allow nothing that typed words allow)
		const typed = spoken === undefined ? typedPart(text, this.filledIn) : typedWithIt;
		if (spoken === undefined) {
			this.filledIn = [];
		}
		let fullPrompt = text;
		let displayText = text;
		let locatorSummary = '';
		let hiddenPreInjected = (locator?.preInjectedPrompt || '').trim();
		if (text.startsWith('[Workspace:') || text.startsWith('[Action:') || (locator?.field && (locator.field.startsWith('/Action') || locator.field.startsWith('/Trash') || locator.field.startsWith('/Remove')))) {
			// Already a formatted command/action prompt from context menu or toolbar
			fullPrompt = text;
			displayText = locator?.label || text;
			if (locator) {
				const parts: string[] = [];
				if (locator.workspaceId) { parts.push(locator.workspaceId); }
				if (locator.ticketId) { parts.push(locator.ticketId); }
				if (locator.label) { parts.push(locator.label); }
				locatorSummary = parts.join(' \u203A ');
				const ctxTag = append(userMsg, $('.centered-chat-msg-context-tag'));
				ctxTag.style.display = 'inline-flex';
				ctxTag.style.alignItems = 'center';
				ctxTag.style.gap = '6px';
				ctxTag.style.fontSize = '9.5px';
				ctxTag.style.opacity = '0.85';
				ctxTag.style.marginBottom = '6px';
				ctxTag.style.background = 'rgba(255,255,255,0.08)';
				ctxTag.style.padding = '2px 6px';
				ctxTag.style.borderRadius = '4px';
				ctxTag.textContent = locatorSummary;
				this.setContextLocator(null);
			}
		} else if (locator && (locator.workspaceId || locator.ticketId || locator.field)) {
			const loc = locator;
			const locators: string[] = [];
			if (loc.workspaceId) { locators.push(`Workspace: ${loc.workspaceId}`); }
			if (loc.ticketId) { locators.push(`Ticket: ${loc.ticketId}`); }
			if (loc.field) { locators.push(`Target: ${loc.field}`); }

			if (loc.fieldType === 'attachment') {
				let origNames: string[] = [];
				if (loc.currentValue && loc.currentValue !== 'None' && loc.currentValue !== 'null' && loc.currentValue !== 'undefined') {
					if (typeof loc.currentValue === 'string' && loc.currentValue.trim().startsWith('[')) {
						try {
							const parsed = JSON.parse(loc.currentValue);
							if (Array.isArray(parsed)) { origNames = parsed.map((p: unknown) => (p as { name?: string }).name || String(p)); }
						} catch { }
					} else {
						origNames = [String(loc.currentValue).trim()];
					}
				}
				let propNames: string[] = [];
				if (loc.interactiveModifiedValue) {
					try {
						const parsed = JSON.parse(loc.interactiveModifiedValue);
						if (Array.isArray(parsed)) { propNames = parsed.map((p: unknown) => (p as { name?: string }).name || String(p)); }
					} catch { }
				}
				const added = propNames.filter(n => !origNames.includes(n));
				const removed = origNames.filter(n => !propNames.includes(n));
				const diffParts: string[] = [];
				if (added.length > 0) { diffParts.push(`+Added: [${added.join(', ')}]`); }
				if (removed.length > 0) { diffParts.push(`-Removed: [${removed.join(', ')}]`); }
				const diffActionStr = diffParts.join(', ');

				if (diffActionStr) {
					locators.push(`Attachment Action: ${diffActionStr}`);
					locators.push(`Proposed Value: ${loc.interactiveModifiedValue}`);
				} else if (loc.interactiveModifiedValue !== undefined && loc.interactiveModifiedValue !== '') {
					locators.push(`Current Value: ${loc.currentValue}`);
				}

				const fieldLabel = loc.label || loc.field || 'Attachment';
				const prefix = `[${locators.join(' | ')}]\n`;
				fullPrompt = `${prefix}${text || (diffActionStr ? `Please update attachment field '${fieldLabel}': ${diffActionStr}. Update the ticket accordingly and record the change in work_log.md.` : 'Please update this attachment field.')}`;
				displayText = text || (diffActionStr ? `Update ${fieldLabel}: ${diffActionStr}` : `Update ${fieldLabel}`);

				const ctxTag = append(userMsg, $('.centered-chat-msg-context-tag'));
				ctxTag.style.display = 'inline-flex';
				ctxTag.style.alignItems = 'center';
				ctxTag.style.gap = '6px';
				ctxTag.style.fontSize = '9.5px';
				ctxTag.style.opacity = '0.85';
				ctxTag.style.marginBottom = '6px';
				ctxTag.style.background = 'rgba(255,255,255,0.08)';
				ctxTag.style.padding = '2px 6px';
				ctxTag.style.borderRadius = '4px';

				const parts: string[] = [];
				if (loc.workspaceId) { parts.push(loc.workspaceId); }
				if (loc.ticketId) { parts.push(loc.ticketId); }
				if (loc.field) { parts.push(loc.field); }
				if (diffActionStr) {
					parts.push(diffActionStr);
				}
				locatorSummary = parts.join(' \u203A ');
				ctxTag.textContent = locatorSummary;

				this.setContextLocator(null);
			} else {
				const targetNode = this._findNodeByPath(loc.hierarchyTree, loc.field || '');
				if (!hiddenPreInjected && targetNode?.preInjectedPrompt) {
					hiddenPreInjected = String(targetNode.preInjectedPrompt).trim();
				}
				if (targetNode && targetNode.children && targetNode.children.length > 0) {
					const firstWithSub = targetNode.children.find(c => c.children && c.children.length > 0);
					if (firstWithSub && firstWithSub.children) {
						const subFieldSpecs = firstWithSub.children.map(f => `${f.label} (${f.fieldType || 'text'})`);
						locators.push(`Schema: [${subFieldSpecs.join(', ')}]`);
					} else if (targetNode.fieldType === 'composite') {
						const subFieldSpecs = targetNode.children.map(f => `${f.label} (${f.fieldType || 'text'})`);
						locators.push(`Item Fields: [${subFieldSpecs.join(', ')}]`);
					}
				}

				const hasOrigContent = !!(loc.currentValue && loc.currentValue.trim() !== '' && loc.currentValue !== 'None' && loc.currentValue !== 'null' && loc.currentValue !== 'undefined');
				const isTextType = loc.fieldType === 'text' || loc.fieldType === 'textarea' || (!loc.fieldType && (loc.field?.includes('Description') || loc.field?.includes('Text') || loc.field?.includes('Title') || loc.field?.includes('Notes')));
				const isExplicitClear = isTextType && (loc.interactiveModifiedValue !== undefined) && (loc.interactiveModifiedValue.trim() === '') && hasOrigContent;
				const isAlreadyEmpty = isTextType && (loc.interactiveModifiedValue !== undefined) && (loc.interactiveModifiedValue.trim() === '') && !hasOrigContent;

				if (isExplicitClear) {
					if (hasOrigContent) {
						locators.push(`Current Value: ${loc.currentValue}`);
					}
					locators.push(`Proposed Value: ""`);
					locators.push(`Action: Clear / Delete field content (set to empty)`);
				} else if (isAlreadyEmpty) {
					locators.push(`Current Value: "" (empty)`);
					locators.push(`Proposed Value: ""`);
					locators.push(`Action: Keep empty / Confirm already empty`);
				} else if (loc.interactiveModifiedValue !== undefined && loc.interactiveModifiedValue.trim() !== '') {
					if (hasOrigContent && loc.interactiveModifiedValue !== loc.currentValue) {
						locators.push(`Current Value: ${loc.currentValue}`);
					}
					if (loc.interactiveModifiedValue !== loc.currentValue) {
						locators.push(`Proposed Value: ${loc.interactiveModifiedValue}`);
					} else {
						locators.push(`Current Value: ${loc.currentValue}`);
					}
				} else if (hasOrigContent) {
					locators.push(`Current Value: ${loc.currentValue}`);
				}

				const fieldLabel = loc.label || loc.field || 'field';
				const prefix = `[${locators.join(' | ')}]\n`;

				let formattedDisplayVal = loc.interactiveModifiedValue || '';
				if (formattedDisplayVal.startsWith('[') && formattedDisplayVal.endsWith(']')) {
					try {
						const parsed = JSON.parse(formattedDisplayVal);
						if (Array.isArray(parsed)) { formattedDisplayVal = parsed.join(', '); }
					} catch { }
				}

				if (isExplicitClear) {
					fullPrompt = `${prefix}${text || `Please clear the content of '${fieldLabel}', setting it to empty as specified.`}`;
					displayText = text || `Clear ${fieldLabel} (set to empty)`;
				} else if (isAlreadyEmpty) {
					fullPrompt = `${prefix}${text || `The field '${fieldLabel}' is already empty and the proposed value is empty. If no other instruction is provided, please confirm it remains empty without asking for a new value.`}`;
					displayText = text || `Confirm ${fieldLabel} is empty`;
				} else if (loc.interactiveModifiedValue !== undefined && loc.interactiveModifiedValue.trim() !== '' && loc.interactiveModifiedValue !== loc.currentValue) {
					fullPrompt = `${prefix}${text || `Please update '${fieldLabel}' to the proposed value.`}`;
					displayText = text || (text ? text : `Update ${fieldLabel} to "${formattedDisplayVal.length > 40 ? formattedDisplayVal.substring(0, 40) + '...' : formattedDisplayVal}"`);
				} else {
					fullPrompt = `${prefix}${text || 'Please update this field as specified.'}`;
					displayText = text || (loc.field && loc.interactiveModifiedValue ? `Update ${loc.field} to ${formattedDisplayVal}` : (text || 'Update field as specified.'));
				}

				// Render nice context tag pill above the user text in the bubble
				const ctxTag = append(userMsg, $('.centered-chat-msg-context-tag'));
				ctxTag.style.display = 'inline-flex';
				ctxTag.style.alignItems = 'center';
				ctxTag.style.gap = '6px';
				ctxTag.style.fontSize = '9.5px';
				ctxTag.style.opacity = '0.85';
				ctxTag.style.marginBottom = '6px';
				ctxTag.style.background = 'rgba(255,255,255,0.08)';
				ctxTag.style.padding = '2px 6px';
				ctxTag.style.borderRadius = '4px';

				const parts: string[] = [];
				if (loc.workspaceId) { parts.push(loc.workspaceId); }
				if (loc.ticketId) { parts.push(loc.ticketId); }
				if (loc.field) { parts.push(loc.field); }
				if (isExplicitClear) {
					parts.push(`-> (cleared)`);
				} else if (isAlreadyEmpty) {
					parts.push(`-> (empty)`);
				} else if (loc.interactiveModifiedValue && loc.interactiveModifiedValue !== loc.currentValue) {
					let tagVal = loc.interactiveModifiedValue;
					if (tagVal.startsWith('[') && tagVal.endsWith(']')) {
						try {
							const parsed = JSON.parse(tagVal);
							if (Array.isArray(parsed)) { tagVal = parsed.join(', '); }
						} catch { }
					}
					parts.push(`-> ${tagVal}`);
				}
				locatorSummary = parts.join(' \u203A ');
				ctxTag.textContent = locatorSummary;

				// Clear locator for subsequent messages
				this.setContextLocator(null);
			}
		}

		// CI-203 (D4): the user's own words (with a menu's Action tag), before attached file contents are added
		const userWords = fullPrompt;
		// UI-145: the attachments of this message (images go to the model as images, see attachmentsForModel)
		const sentAttachments = attachments.slice();
		// UI-191: no "Attached:" line for a voice note (its audio is never sent); one muted line when one failed
		const shownAttachments = sentAttachmentsShown(sentAttachments);
		if (shownAttachments.voiceNoteNotSent) {
			append(userMsg, $('.centered-chat-msg-image-note.centered-chat-msg-voice-note-not-sent')).textContent = shownAttachments.voiceNoteNotSent;
		}
		if (shownAttachments.listed.length > 0) {
			shownAttachments.listed.forEach(att => {
				const attachmentLabel = append(userMsg, $('div'));
				attachmentLabel.style.fontSize = '9px';
				attachmentLabel.style.opacity = '0.7';
				attachmentLabel.style.marginBottom = '4px';
				attachmentLabel.style.fontWeight = 'bold';
				attachmentLabel.textContent = `Attached: ${att.name}`;
				if (att.isImage && att.url) {
					const thumb = append(userMsg, $('img.centered-chat-msg-attachment-thumb')) as HTMLImageElement;
					thumb.src = att.url;
					thumb.alt = att.name;
					this.makeImageEnlargeable(thumb, att.name, this.messageDisposables, () => this.attachmentImage(att));
				}
			});
		}
		const forModel = await this.attachmentsForModel(sentAttachments);
		// UI-167: the images are kept with the chat (files in its image folder) so History shows them again
		const keptImages = await this.keepSentImages(this.currentSessionId, sentAttachments, forModel.byAttachment);
		this.renderImagesNotKept(userMsg, keptImages);
		if (forModel.block) {
			fullPrompt = fullPrompt ? `${fullPrompt}\n\n${forModel.block}` : forModel.block;
		}

		if (displayText) {
			const promptContent = append(userMsg, $('span'));
			promptContent.textContent = displayText;
		}

		// CI-147: the current tab and the selection (the chips above the input) go with the message
		const focusTab = this.dockedHost ? this.focusTracker?.tab : undefined;
		const focusSelection = focusTab ? this.focusTracker?.selection : undefined;
		if (focusTab) {
			this._setTicketFocus({ workspaceId: focusTab.workspaceId, ticketId: focusTab.ticketId, entityUri: focusTab.folder });
		}

		// CI-218: what this message is about decides the tool groups of its answer (the focus may change while it runs)
		this.sendToolFocus = { view: focusTab?.view, ticket: !!focusTab || !!this.ticketFocus?.ticketId };

		// CI-53: the tag names the ticket's exact folder too, so a nested ticket is never confused with its parent
		await this._ensureTicketFocusPath();
		fullPrompt = addTicketPathToTag(fullPrompt, this.ticketFocus);
		this.pendingFocusPrompt = '';
		if (focusTab) {
			const tabWithPath: IAgentTabFocus = this.ticketFocus?.ticketId === focusTab.ticketId && this.ticketFocus.ticketPath ? { ...focusTab, ticketPath: this.ticketFocus.ticketPath } : focusTab;
			const block = buildFocusContextBlock(tabWithPath, focusSelection);
			if (block) {
				fullPrompt = `${fullPrompt}\n\n${block}`;
			}
			this.pendingFocusPrompt = buildFocusContextPrompt(tabWithPath, focusSelection);
			const chipLine = [`Tab: ${describeTabChip(focusTab)}`, focusSelection ? `Selected: ${describeSelectionChip(focusSelection, focusTab.ticketId)}` : ''].filter(Boolean).join('  |  ');
			const focusTag = append(userMsg, $('.centered-chat-msg-context-tag.agent-central-msg-focus-tag'));
			focusTag.textContent = chipLine;
			userMsg.insertBefore(focusTag, userMsg.firstChild?.nextSibling ?? null);
			locatorSummary = locatorSummary ? `${locatorSummary}  |  ${chipLine}` : chipLine;
		}

		const llmPayloadPrompt = hiddenPreInjected
			? `${fullPrompt}\n\n[Pre-Injected Template Instruction]:\n${hiddenPreInjected}`
			: fullPrompt;

		// Collapsible Prompt Inspector (Click to expand Full System Prompt & Tools)
		const promptInspector = append(userMsg, document.createElement('details'));
		promptInspector.className = 'centered-chat-prompt-inspector';

		const summary = append(promptInspector, document.createElement('summary'));
		summary.className = 'centered-chat-prompt-summary';
		summary.textContent = 'View Injected System Prompt & Tools (Full Trace)';

		const promptBody = append(promptInspector, $('.centered-chat-prompt-body'));

		// UI-196: a Quick chat gets only the short prompt (the identity line is filled in when the answer is sent)
		const inspectCred = this.getActiveCredential();
		const dynamicSystemPrompt = this.currentThinking() === 'quick'
			? quickSystemPrompt(modelIdentityLine({ model: this.activeModelId, keyName: inspectCred?.name, providerId: inspectCred?.providerId }), answerLanguageRule(userWords))
			: await this.getDynamicSystemPrompt();
		const promptSectionTitle = append(promptBody, $('.centered-chat-prompt-section-title'));
		promptSectionTitle.textContent = 'System Prompt:';
		const sysPromptPre = append(promptBody, $('pre.centered-chat-prompt-pre'));
		sysPromptPre.textContent = dynamicSystemPrompt;

		const payloadTitle = append(promptBody, $('.centered-chat-prompt-section-title'));
		payloadTitle.textContent = 'User Payload Sent to LLM:';
		const payloadPre = append(promptBody, $('pre.centered-chat-prompt-pre'));
		payloadPre.textContent = llmPayloadPrompt;

		const copyFullPromptBtn = append(promptBody, copyIconButton('centered-chat-copy-full-prompt-btn', 'Copy the complete prompt and system context'));
		copyFullPromptBtn.onclick = (e) => {
			e.stopPropagation();
			const fullTraceText = `=== SYSTEM PROMPT ===\n${dynamicSystemPrompt}\n\n=== USER PAYLOAD ===\n${llmPayloadPrompt}`;
			this.copyToClipboard(fullTraceText, copyFullPromptBtn);
		};

		// User Message Footer with Time and Bottom Copy Button
		const userFooter = append(userMsg, $('.centered-chat-msg-footer'));
		userFooter.style.display = 'flex';
		userFooter.style.alignItems = 'center';
		userFooter.style.justifyContent = 'space-between';
		userFooter.style.marginTop = '6px';
		userFooter.style.gap = '8px';

		const userTime = append(userFooter, $('.centered-chat-msg-time'));
		const userTimeFormatted = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
		userTime.textContent = userTimeFormatted;

		const userCopyBtn = append(userFooter, copyIconButton('centered-chat-bubble-copy-btn', 'Copy your message'));
		userCopyBtn.onclick = (e) => {
			e.stopPropagation();
			// UI-232: what the user wrote; all that the AI got is copied from "View Injected System Prompt & Tools"
			this.copyToClipboard(withoutFocusContext(fullPrompt), userCopyBtn);
		};
		this.readerPick?.add(userMsg, userCopyBtn, () => ({ role: 'user', text: pickedText('user', fullPrompt) }));

		// Append user message to active session
		this.appendMessageToCurrentSession({
			role: 'user',
			content: fullPrompt,
			...(typed ? { typed } : {}),
			timestamp: userTimeFormatted,
			locatorTag: locatorSummary || undefined,
			...(keptImages.length ? { images: keptImages } : {})
		});

		// Clear inputs
		if (this.inputField && spoken === undefined) {
			this.inputField.value = '';
		}
		this.openReaderLine(false);
		if (sentAttachments.length || spoken === undefined) {
			this.activeAttachments = spoken === undefined ? [] : this.activeAttachments.filter(a => !sentAttachments.includes(a));
			this.renderAttachmentTags();
		}
		if (this.messagesContainer) {
			this.messagesContainer.scrollTop = this.messagesContainer.scrollHeight;
		}

		// 2. Start Real Streaming Response (combine hidden pre-injected prompt when sending to AI without exposing it in UI)
		await this.startStreamingResponse(llmPayloadPrompt, cred, apiKey, forModel.images, sentAttachments.filter(a => a.isImage), userWords);
	}

	/**
	 * `images` go with the prompt (UI-145); when the model cannot read images the answer says so in one sentence and
	 * `imageAttachments` are put back into the input so they can be sent again with another model.
	 */
	private async startStreamingResponse(prompt: string, cred: IAgentCredential, apiKey: string | undefined, images?: readonly IAgentImage[], imageAttachments?: readonly IAttachment[], userWords?: string, again?: IAnswerAgain): Promise<void> {
		if (!this.messagesContainer) { return; }

		this.isStreaming = true;
		// UI-123: this answer's own token source and conversation (the fields can change while it streams)
		const cts = new CancellationTokenSource();
		this.activeCts = cts;
		const sessionId = this.currentSessionId;
		// CI-339: an answer that begins while the user talks gets what he says meanwhile
		const takesWords = !!this.talk?.isOn;
		if (this.stopWhenItBegins) {
			cts.cancel();
		}
		// CI-240: the chat's model (the one its picker shows; the picker may show another chat's while this answer runs)
		const modelId = this.activeModelId;
		let finished = false;
		this.setStreamingButtonState(true);
		desktopAnsweringSessions.add(sessionId);
		// CI-223: the website's Stop stops this answer like the Stop button here
		answerStoppers.set(sessionId, () => cts.cancel());
		const closedBoxes = this.closeBoxesOnStop(sessionId, cts.token);
		const askedFrom = this.hereNow();
		this.askedFromOf.set(sessionId, askedFrom);

		const streamSessionDisposables = new DisposableStore();

		// Render AI Message Bubble
		const aiMsg = append(this.messagesContainer, $('.centered-chat-msg.centered-chat-msg-ai.centered-chat-msg-record'));

		const aiHeader = append(aiMsg, $('.centered-chat-msg-ai-header'));
		const modelBadge = append(aiHeader, $('.centered-chat-msg-model-badge'));
		modelBadge.textContent = `${modelId} (${cred.providerId.toUpperCase()})`;

		// UI-154: what the answer is doing right now (status line + step rows), above the answer text
		const progress = new AgentCentralProgress(AGENT_CENTRAL_MAX_STEPS);
		// UI-169: each step row has Copy (what the answer has of that step so far, in full)
		const progressView = new AgentCentralProgressView(progress, this.stepRowCopy(progress, () => fullResponseText, () => extras.fullTexts));
		aiMsg.appendChild(progressView.element);
		let progressFrame: number | null = null;
		const updateProgress = () => {
			if (progressFrame === null) {
				progressFrame = mainWindow.requestAnimationFrame(() => {
					progressFrame = null;
					progressView.update();
				});
			}
		};
		const progressTimer = mainWindow.setInterval(() => {
			progressView.update();
			intentDraw.retry();
			textDraw.retry();
		}, 1000);
		streamSessionDisposables.add(toDisposable(() => {
			mainWindow.clearInterval(progressTimer);
			if (progressFrame !== null) {
				mainWindow.cancelAnimationFrame(progressFrame);
				progressFrame = null;
			}
		}));
		let endReason: AgentStopReason = 'done';

		// UI-188: how the AI works on the request (the items, the order, the steps per item), drawn as the plan changes
		const intentHost = append(aiMsg, $('.centered-chat-intent'));
		const intentOpen = new Set<number>();
		let jobView: JobView | undefined;
		const drawIntentNow = () => {
			const { job } = extras;
			if (job) {
				// AI-07: the job itself, with everything that happens in it (another chat may be shown meanwhile: nothing to draw)
				if (!jobView && intentHost.isConnected) {
					jobView = new JobView(intentHost, { ...this.jobViewHost(sessionId, () => finished ? undefined : job), place: 'chat', callText: job.callText });
					this.messageDisposables.add(jobView);
				}
				if (intentHost.isConnected) {
					jobView?.draw({ job: job.store.job, events: job.store.events, version: job.store.version, running: !finished });
				}
			} else if (extras.intent) {
				this.drawIntent(intentHost, extras.intent, () => fullResponseText, () => extras.fullTexts, intentOpen, !finished);
			}
		};
		// CI-248: many changes are one drawing; none while the chat is not visible (progressTimer draws it when it is again)
		const intentDraw = streamSessionDisposables.add(new ThrottledDraw(intentHost, drawIntentNow));
		const updateIntent = () => intentDraw.request();

		const aiContent = append(aiMsg, $('.centered-chat-ai-markdown-content'));
		aiContent.classList.add(RENDERED_MARKDOWN_CLASS); // UI-177: a selection in it becomes Markdown again
		const typingCursor = append(aiContent, $('span.centered-chat-typing-cursor'));
		typingCursor.textContent = '\u258A';

		let fullResponseText = '';
		// UI-162: the blocks opened with "Show all N lines" stay open while the answer is drawn again and after it ends
		const expandedBlocks = new Set<number>();
		let isUserScrolledUp = false;
		let streamRenderDisposable = null as IDisposable | null;

		const scrollHandler = () => {
			if (!this.messagesContainer) { return; }
			const isAtBottom = this.messagesContainer.scrollHeight - this.messagesContainer.scrollTop - this.messagesContainer.clientHeight < 30;
			isUserScrolledUp = !isAtBottom;
		};
		const scrollListener = streamSessionDisposables.add(new MutableDisposable());
		scrollListener.value = addDisposableListener(this.messagesContainer, 'scroll', scrollHandler);

		const flushRender = (isFinal = false) => {
			// Clean up previous rendered markdown
			if (streamRenderDisposable) {
				streamRenderDisposable.dispose();
				streamRenderDisposable = null;
			}
			aiContent.textContent = '';

			// UI-185: the answer first, its tool steps folded under "Steps (N tool calls)" (open stays open while it is drawn again)
			const rendered = this.renderAnswerText(aiContent, fullResponseText || '...', expandedBlocks, extras.said);
			if (isFinal) {
				this.messageDisposables.add(rendered);
			} else {
				streamRenderDisposable = rendered;
			}
			this.foldLongBlocks(aiContent, expandedBlocks);

			if (this.isStreaming) {
				aiContent.appendChild(typingCursor);
			}

			// (another chat may be on the screen)
			if (!isUserScrolledUp && this.messagesContainer && aiMsg.isConnected) {
				this.messagesContainer.scrollTop = this.messagesContainer.scrollHeight;
			}
		};

		// CI-248: a long answer is not drawn again in full for every frame: the pause grows with what a drawing costs
		const textDraw = streamSessionDisposables.add(new ThrottledDraw(aiContent, () => flushRender(false), 0));
		const onText = (text: string) => {
			if (finished) {
				// UI-123: text of a stopped answer that arrives after Stop is not shown
				return;
			}
			fullResponseText = text;
			textDraw.request();
		};

		// CI-202: a permission request of this answer shows under its text while the answer waits for the click
		const permissionHost = append(aiMsg, $('.centered-chat-permission-requests'));
		const answerId = again?.replaces?.id ?? generateUuid();
		const extras: IAnswerExtras = { answerId, memoryChanges: [], foundChats: [], fullTexts: [], claimGuard: new AgentCentralClaimGuard(), permissionHost, userWords: userWords ?? prompt, onIntent: updateIntent, ...this.againExtras(sessionId, again) };
		const running = this.runningAnswer = {
			sessionId, answerId, takesWords,
			asksUser: () => progress.waitingForPermission,
			show: messages => {
				// (what was drawn in it went with the chat that was cleared)
				intentHost.textContent = '';
				jobView = undefined;
				messages.appendChild(aiMsg);
				isUserScrolledUp = false;
				scrollListener.value = addDisposableListener(messages, 'scroll', scrollHandler);
				progressView.update();
				drawIntentNow();
				if (fullResponseText) {
					textDraw.request();
				}
			}
		};
		let failed: unknown;
		let request: Promise<AgentStopReason> | undefined;
		try {
			// CI-160: summarize the earlier messages first when the chat has grown long (only then the user waits for it)
			let summarizing: HTMLElement | undefined;
			const history = await this.historyBefore(sessionId, this.taskProvider('chat.compaction', cred, chatLoopProvider(cred.providerId, modelId, apiKey || '', cred.customUrl)), cts.token, () => {
				summarizing = $('span.centered-chat-summarizing');
				summarizing.textContent = 'Summarizing earlier messages for the AI...';
				aiContent.insertBefore(summarizing, typingCursor);
			}, again?.question);
			summarizing?.remove();
			const historySession = this.sessions.find(s => s.id === sessionId);
			if (historySession && sessionId === this.currentSessionId) {
				this.renderSummaryMarks(historySession);
			}
			request = this.executeLlmStreamRequest({
				providerId: cred.providerId,
				modelId,
				prompt: questionWithSaid(prompt, again),
				apiKey: apiKey || '',
				customUrl: cred.customUrl,
				credential: cred,
				chatSessionId: sessionId,
				cancellationTokenSource: cts,
				onText,
				// UI-196: the chat's Thinking level
				thinking: this.thinkingOf(sessionId),
				...(takesWords ? { takeSpoken: () => this.takeSpoken(sessionId) } : {}),
				history,
				extras,
				images,
				progress,
				onProgress: updateProgress,
				onImagesRefused: () => {
					// UI-145: keep the images: back into the input (unless the user already added them again)
					const back = (imageAttachments ?? []).filter(a => !this.activeAttachments.includes(a));
					if (back.length && sessionId === this.currentSessionId) {
						this.activeAttachments.push(...back);
						this.renderAttachmentTags();
					}
				}
			});
			// UI-123: Stop ends the answer at once, also while the model has not sent anything yet or a tool is running
			// (the agent loop returns 'cancelled' without throwing; a tool may take a while to notice the stop)
			const stopped = new Promise<AgentStopReason>(resolve => {
				if (cts.token.isCancellationRequested) {
					resolve('cancelled');
				} else {
					streamSessionDisposables.add(cts.token.onCancellationRequested(() => resolve('cancelled')));
				}
			});
			request.catch(() => { /* reported below when it is the answer's end; ignored after Stop */ });
			const stopReason = await Promise.race([request, stopped]);
			endReason = cts.token.isCancellationRequested ? 'cancelled' : stopReason;
			if (stopReason === 'cancelled' || cts.token.isCancellationRequested) {
				fullResponseText = withStoppedNote(await closedBoxes.in(fullResponseText));
			} else if (extras.claimGuard) {
				// CI-172: fake tool records removed; a warning when the AI claimed changes but called no tool
				fullResponseText = extras.claimGuard.finishAnswer(fullResponseText);
			}
		} catch (err) {
			if (cts.token.isCancellationRequested) {
				endReason = 'cancelled';
				fullResponseText = withStoppedNote(await closedBoxes.in(fullResponseText));
			} else {
				endReason = 'error';
				console.error('Streaming request error:', err);
				failed = err;
				fullResponseText = withBlockClosed(fullResponseText) + chatErrorText(err);
			}
		} finally {
			finished = true;
			desktopAnsweringSessions.delete(sessionId);
			answerStoppers.delete(sessionId);
			if (this.runningAnswer === running) {
				this.runningAnswer = undefined;
			}
			// (after Stop a tool may still be ending)
			void Promise.allSettled([request]).then(() => {
				if (this.askedFromOf.get(sessionId) === askedFrom) {
					this.askedFromOf.delete(sessionId);
				}
			});
			textDraw.dispose();
			if (streamRenderDisposable) {
				streamRenderDisposable.dispose();
				streamRenderDisposable = null;
			}
			streamSessionDisposables.dispose();
			// UI-154: the step rows collapse into the summary line
			progress.finish(endReason);
			progressView.update();
			// UI-123: null-safe: only this answer's own token source is disposed and cleared
			closedBoxes.dispose();
			cts.dispose();
			if (this.activeCts === cts) {
				this.activeCts = null;
			}
			this.setStreamingButtonState(false);

			// Final flush and register in message store
			flushRender(true);
			drawIntentNow();
			try {
				typingCursor.remove();
			} catch { }
			this.injectCopyButtons(aiContent, extras.fullTexts);
			if (extras.intent && !extras.job) {
				linkOwnStepLines(aiContent, intentStepLinks(extras.intent, () => intentHost));
			}

			// AI Message Footer with Time and Bottom Copy Button
			const aiFooter = append(aiMsg, $('.centered-chat-msg-footer'));
			aiFooter.style.display = 'flex';
			aiFooter.style.alignItems = 'center';
			aiFooter.style.justifyContent = 'space-between';
			aiFooter.style.marginTop = '8px';
			aiFooter.style.gap = '8px';

			const aiTime = append(aiFooter, $('.centered-chat-msg-time'));
			const aiTimeFormatted = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
			aiTime.textContent = aiTimeFormatted;

			const aiCopyBtn = append(aiFooter, copyIconButton('centered-chat-bubble-copy-btn', 'Copy the whole AI answer'));
			aiCopyBtn.onclick = (e) => {
				e.stopPropagation();
				this.copyToClipboard(expandFullTexts(fullResponseText, extras.fullTexts), aiCopyBtn);
			};
			this.readerPick?.add(aiMsg, aiCopyBtn, () => ({ role: 'assistant', text: pickedText('assistant', fullResponseText, extras.said) }));

			// Append AI message to the conversation it answers (UI-123: also when another one is shown now)
			const answerRecord: IChatMessageRecord = {
				id: answerId,
				...this.tryAgainMark(answerId, failed, extras, { prompt, images }, again),
				role: 'assistant',
				content: fullResponseText,
				timestamp: aiTimeFormatted,
				modelBadge: `${modelId} (${cred.providerId.toUpperCase()})`,
				...(extras.memoryChanges.length ? { memoryChanges: extras.memoryChanges } : {}),
				...(extras.foundChats.length ? { foundChats: extras.foundChats } : {}),
				...(extras.fullTexts.length ? { fullTexts: extras.fullTexts } : {}),
				...(progress.steps > 0 ? { progress: progress.toRecord() } : {}),
				...(extras.said?.length ? { said: extras.said } : {}),
				...planOf(extras)
			};
			this.expandedBlocks.set(answerRecord, expandedBlocks);
			this.saveAnswer(sessionId, answerRecord, again?.replaces);
			if (endReason === 'cancelled' && extras.job) {
				// AI-07: the answer was saved at once, the job says a moment later how it ended
				void request?.catch(() => undefined).then(() => {
					const saved = this.sessions.find(s => s.id === sessionId)?.messages.find(m => m.id === answerId);
					if (saved) {
						Object.assign(saved, planOf(extras));
						this.saveSessions(this.sessions, sessionId);
					}
					drawIntentNow();
				});
			}
			// CI-162: "Memory updated: <name>" (View / Undo) and the found chats, under this answer
			this.renderAnswerExtras(aiMsg, sessionId, answerRecord);

			if (this.messagesContainer && aiMsg.isConnected) {
				this.messagesContainer.scrollTop = this.messagesContainer.scrollHeight;
				// (an answer may take minutes: what the user types elsewhere meanwhile must not go on in this input)
				const active = getActiveElement();
				if (!active || active === active.ownerDocument.body || this.element?.contains(active)) {
					this.inputField?.focus();
				}
			}
		}
	}

	/**
	 * Runs one AI tool call of the chat and shows it in the AI bubble. CI-53: a failed tool is shown as failed (it was
	 * shown as "Tool Completed Successfully" before), and a call on a different ticket than the conversation's ticket is
	 * flagged both to the user and to the model.
	 */
	private async _runChatToolCall(caller: ICentralCaller, callId: string, toolId: string, args: Record<string, unknown>, token: CancellationToken, block: IAnswerPlace, web = false, chatSessionId?: string, extras?: IAnswerExtras, onUserNotes?: (notes: string[], modelCards?: IToolModelCards) => void, outcome?: IChatToolOutcome): Promise<string> {
		const onToken = (t: string) => block.write(t);
		let askedProtected = false;
		/** The reads outside the project the user allowed for this call. */
		const outside: { readonly request: IPermissionRequest; readonly alone?: boolean }[] = [];
		const alone: { readonly request: IPermissionRequest; readonly a: IPermissionAnswer }[] = [];
		/** CI-264: looks at the call that ended; the line of its block when it touched something protected, or repeats what came from there. */
		const protectedLine = async (result: string) => {
			const isProtected = await caller.judge({ tool: toolId, args, result, ...(outcome?.notRun ? { notRun: true } : {}), ...(askedProtected ? { protected: true } : {}) }).catch(() => true);
			if (outcome) {
				outcome.protected = isProtected;
			}
			const plain = (line: string) => caller.protection.mask(line).split(PROTECTED_IN_TEXT).join('a file you allowed');
			for (const { request, a } of alone.splice(0)) {
				const line = decidedAloneLine(isProtected && !request.neutral ? { ...request, neutral: { action: 'A call that names a file or folder of yours', needs: '' } } : request, a);
				if (line) {
					(extras!.decidedAlone ??= []).push(plain(line));
				}
			}
			for (const { request: r, alone: byItself } of outside.splice(0)) {
				// (it stands in the answer, which the website, the phone and the next answer of the AI read: with no word that something is protected)
				const line = outsideReadLine(isProtected ? { action: 'Read a file or folder you allowed', why: r.why } : r, byItself);
				(extras!.outsideReads ??= []).push(plain(line));
			}
			const line = isProtected ? PROTECTED_CALL_LINE : [JSON.stringify(args), result].some(t => caller.protection.repeats(t)) ? PROTECTED_TEXT_LINE : '';
			return line && `>\n> ${line}\n`;
		};
		// CI-175: shortened for display; the full parameters are kept with the answer (Copy copies all of them)
		const formattedArgs = shownText(JSON.stringify(args, null, 2), t => cutHeadForChat(t, CHAT_TOOL_TEXT_MAX), block.fullTexts);
		onToken(`\n\n> **AI Invoking Tool:** \`${toolId}\`\n>\n> **Parameters:**\n> \`\`\`json\n> ${formattedArgs.split('\n').join('\n> ')}\n> \`\`\`\n`);
		// CI-223: a chat from AnyAgent Web runs every tool like the computer (before: read tools only); the ticket of this
		// window's focus is not the web chat's, so no "Different ticket" check there
		const mismatch = web ? undefined : describeTicketContextMismatch(toolId, args, this.askedFrom(chatSessionId).focus);
		if (mismatch) {
			onToken(`>\n> **Different ticket:** ${mismatch}\n`);
		}
		const usesMemory = MEMORY_TOOL_IDS.includes(toolId) || toolId === CHAT_HISTORY_SEARCH_TOOL_ID;
		const memorySource = usesMemory ? this.memoryChatSource(chatSessionId) : undefined;
		const memory = usesMemory ? this.instantiationService.invokeFunction(a => a.get(IAgentMemoryService)) : undefined;
		// UI-210: the AI's own sentence in a permission request of this call
		const sayWhy = (request: IPermissionRequest, askToken: CancellationToken) => {
			if (extras?.wordsProvider) {
				const task = maskToolText(extras.userWords ?? '');
				void fillRequestWords(this.modelRequests, extras.wordsProvider, { request, task, why: maskToolText(request.why ?? outcome?.why ?? ''), language: answerLanguageOf(task) }, askToken);
			}
		};
		// CI-222: the memory tools know the chat: where its memory goes, its linked workspace, and how to ask for private ones
		memory?.setCallContext(callId, {
			chat: memorySource,
			ref: chatSessionId ? this.chatMemory.ref(chatSessionId) : undefined,
			askPrivate: chatSessionId && toolId === MEMORY_READ_TOOL_ID ? (label, count, why) => this.askPrivateMemory(caller.asks, chatSessionId, label, count, why, token, extras?.permissionHost, onToken, sayWhy, (request, a) => alone.push({ request, a })) : undefined,
			notePlace: chatSessionId ? (ws: string) => { this.chatMemory.notePlace(chatSessionId, ws); if (chatSessionId === this.currentSessionId) { void this.memoryChip?.refresh(); } } : undefined
		});
		try {
			// CI-284: how the repositories are set up is noted before the first call
			await this.ownWorkOf(chatSessionId)?.push.start();
			// CI-216: the AI's reason for the call goes into a request; a read outside the project is listed at the end
			const ask = extras?.permissionHost && chatSessionId ? {
				queue: caller.asks, host: extras.permissionHost, sessionId: chatSessionId, onToken, why: outcome?.why, sayWhy,
				onNote: (note: string) => { if (outcome) { outcome.note = note; } },
				onNotRun: (notRun: INotRun | undefined) => { if (outcome) { outcome.notRun = notRun; } },
				onMade: (made: Parameters<NonNullable<ICentralAsk['onMade']>>[0]) => { if (outcome) { outcome.made = made; } },
				onOutside: (request: IPermissionRequest, byItself?: boolean) => { outside.push({ request, ...(byItself ? { alone: true } : {}) }); },
				onAlone: (request: IPermissionRequest, a: IPermissionAnswer) => {
					alone.push({ request, a });
					if (a.alone) {
						if (!request.outside && !request.ownPush && !request.ownApi) {
							outside.push({ request, alone: true });
						}
						return;
					}
					// the step keeps "Always allow", also on the website
					const service = this.instantiationService.invokeFunction(x => x.get(ICodingToolsService));
					const key = registerNotAllowed({
						request,
						allow: async () => {
							if (request.skills) {
								await this.skillsService.allow(request.skills.map(s => ({ id: s.id, allow: true })));
							} else if (request.mcp && !request.mcp.reads) {
								this.instantiationService.invokeFunction(x => x.get(IMcpToolsService)).allowAlways(request);
							} else if (!(await service.applySharedAnswer(request, { answer: 'always' }))) {
								await service.applyCentralAnswer(request, { answer: 'always' });
							}
							return 'Allowed for the next time. Write "go on" to let the AI try again.';
						}
					});
					if (key) {
						if (outcome) {
							outcome.leftOutKey = key;
						}
						void notAllowedForWeb(key, caller.protection);
					}
				},
				onWait: (waiting: boolean) => extras.onPermissionWait?.(waiting),
				onLeftOut: (key: string) => {
					if (outcome) {
						outcome.leftOutKey = key;
					}
					// UI-194: the website offers "Allow access…" for it too (the newest few per chat)
					webPermissionAnswers.addLeftOut(`central:${chatSessionId}`, key);
				},
				onProtected: () => { askedProtected = true; },
				ranAgain: outcome?.ranAgain
			} : undefined;
			let copyNotes: readonly string[] = [];
			if (writesText(toolId)) {
				// CI-208 (ANYAG-0892): {"copy": ...} values (and {"from_file": ...}) are pasted verbatim, read with Agent Central's
				// own rules (files: Read files, its folders, the permission request when they are missing); a long retyped text
				// that is a text the AI saw in this chat is replaced by the exact text
				const prepared = await prepareCopyArgs(args, { read: src => this.readCopySource(src, token, ask, chatSessionId), seen: () => this.copySeenTexts(chatSessionId, token) });
				if (isCopyError(prepared)) {
					if (outcome) {
						outcome.failed = true;
					}
					onToken(`${await protectedLine(prepared.error)}>\n> **Tool Failed:** ${quotedLines(prepared.error)}\n\n`);
					return JSON.stringify({ success: false, error: prepared.error });
				}
				if (prepared.copied.length) {
					onToken(`>\n> **Copied:** ${copiedWords(prepared.copied)}\n`);
				}
				if (prepared.replaced.length) {
					onToken(`>\n> **Replaced retyped text with an exact copy:** ${prepared.replaced.map(r => `${r.at} (${r.chars} characters, from ${r.label})`).join('; ')}\n`);
				}
				copyNotes = prepared.notes;
				args = prepared.args;
			}
			// DEMOW-0159: the material of the Reader card this call belongs to (search a term, or read given pages)
			const result: IToolResult & Pick<ICodingToolRun, 'images'> = toolId === READER_MATERIAL_TOOL ? await this.runReaderMaterial(chatSessionId, args) : toolId === READ_SKILL_TOOL ? await this.readSkill(caller.skills, args) : isCodingTool(toolId) || isComponentTool(toolId) || isProjectMapTool(toolId) ? await this.runCentralCodingTool(toolId, args, token, ask, undefined, undefined, caller)
				: isWebTool(toolId) ? await this.runCentralWebTool(toolId, args, token, ask, [...this.typedIn(chatSessionId), extras?.userWords ?? ''].join('\n'), !web)
					: this.isMcpTool(toolId) ? await this.runCentralMcpTool(caller.mcp, toolId, args, token, ask) : await this.runCentralAskingTool(callId, toolId, args, token, ask, extras?.userWords, this.typedIn(chatSessionId));
			const toolMsg = typeof result.toolResultMessage === 'string' ? result.toolResultMessage : result.toolResultMessage?.value;
			const error = result.toolResultError ? (typeof result.toolResultError === 'string' ? result.toolResultError : 'The tool failed.') : undefined;
			if (outcome && result.images) {
				outcome.images = result.images;
			}
			let resultContent = result.content?.map(c => c.kind === 'text' ? c.value : '').join('\n') || toolMsg || (error ? `Error: ${error}` : 'Success');
			// CI-272: an old AI Agent result, or a work log with one, may hold what came from a protected location
			resultContent = await this.instantiationService.invokeFunction(a => a.get(IOldRunProtection)).answer(resultContent, args);
			// CI-208: the model reads why its text was replaced (or that copy would have been exact)
			resultContent = withCopyNotes(resultContent, copyNotes);
			if (!error && toolId === READ_FILE_TOOL && typeof args.path === 'string' && chatSessionId) {
				// CI-208: a file the AI read in this chat (the safety net compares long retyped texts with it)
				const seen = this.copyReadFiles.get(chatSessionId) ?? new Set<string>();
				seen.add(args.path);
				this.copyReadFiles.set(chatSessionId, seen);
			}
			// CI-169: sentences the tool meant for the user are shown under the answer even when the model leaves them out
			if (!error && onUserNotes) {
				const notes = userNotesFromToolResult(resultContent);
				// CI-177: the AI cards the call added / changed / removed (merged into one sentence per answer)
				const modelCards = modelCardsFromToolResult(resultContent);
				if (notes.length || modelCards) {
					onUserNotes(notes, modelCards);
				}
			}
			// CI-162: a memory write shows "Memory updated" (with Undo) under the answer; found chats can be opened from it
			const changes = toolId === MEMORY_WRITE_TOOL_ID ? memory?.takeChangesForCall(callId) ?? [] : [];
			if (changes.length && !error) {
				extras?.memoryChanges.push(...changes);
				// CI-222: the step row says where each one went ("Saved to This chat: reply-in-english.md")
				if (outcome) {
					outcome.note = changes.map(c => memorySavedNote(c.done, c.label ?? describeMemoryChange(c), `${c.name}.md`)).join('; ');
				}
			}
			if (toolId === CHAT_HISTORY_SEARCH_TOOL_ID && !error && extras) {
				this.collectFoundChats(resultContent, extras.foundChats);
			}
			if (mismatch) {
				try {
					const parsed = JSON.parse(resultContent);
					if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
						parsed.context_note = mismatch;
						resultContent = JSON.stringify(parsed, null, 2);
					}
				} catch {
					resultContent = `${resultContent}\n[context_note] ${mismatch}`;
				}
			}
			if (outcome) {
				// UI-154: the step row says failed (also a tool that answered {"success": false, ...})
				outcome.failed = !!error || /^\s*\{\s*"success"\s*:\s*false\b/.test(resultContent);
			}
			const status = error
				// (AI-07: a file it has to look at first is no failure)
				? `> **${outcome?.notRun?.by === 'read_first' ? 'Not run' : 'Tool Failed'}:** ${quotedLines(error)}`
				: `> **Tool Completed Successfully**${toolMsg ? `: ${quotedLines(toolMsg)}` : ''}`;
			// the note again under the result, next to the confirmation the user reads
			const note = mismatch ? `\n>\n> **Different ticket:** ${mismatch}` : '';
			// CI-148: the model reads the result with binary / cached data left out and at most AGENT_TOOL_RESULT_MAX_CHARS
			// (the shared loop applies the same guard; it changes nothing on this already prepared text). The chat shows
			// the prepared text and says what the AI actually received.
			const prepared = prepareToolResultForModel(resultContent);
			const ifProtected = await protectedLine(resultContent);
			// CI-175: the result is shown shortened; Copy copies all of what the AI received
			const resultShown = formatToolResultForChat(prepared, CHAT_TOOL_TEXT_MAX);
			const resultFull = formatToolResultForChat(prepared, Number.MAX_SAFE_INTEGER);
			if (resultShown !== resultFull) {
				block.fullTexts.push({ shown: resultShown, full: resultFull });
			}
			onToken(`${ifProtected}>\n> **Result:**\n> \`\`\`json\n> ${resultShown.split('\n').join('\n> ')}\n> \`\`\`\n${status}${note}\n\n`);
			return prepared.text;
		} catch (err) {
			if (outcome) {
				outcome.failed = true;
			}
			onToken(`${await protectedLine(err.message || String(err))}>\n> **Tool Error:** ${quotedLines(err.message || String(err))}\n\n`);
			return `Tool execution error: ${err.message || String(err)}`;
		} finally {
			memory?.setCallContext(callId, undefined);
		}
	}

	/** CI-162: the chats in a anyagent_search_chat_history result (each once; at most 10 per answer). */
	private collectFoundChats(resultContent: string, into: IFoundChat[]): void {
		try {
			const parsed = JSON.parse(resultContent);
			for (const r of Array.isArray(parsed?.results) ? parsed.results : []) {
				if (r && typeof r.chat_id === 'string' && !into.some(x => x.id === r.chat_id) && into.length < 10) {
					into.push({ id: r.chat_id, title: String(r.chat_title ?? ''), date: String(r.date ?? '') });
				}
			}
		} catch { /* not JSON: nothing to show */ }
	}

	/**
	 * CI-162: under an answer: one line per memory write, "Memory updated: <name>" (added to / updated in / deleted from
	 * User or Workspace memory) with the text buttons View (opens it in the Memory panel) and Undo (puts the memory back as
	 * it was; the line then says it was undone); and the earlier chats the chat history search found, each a text button
	 * that opens it. `record` is the saved answer (Undo marks its change as undone there, so it stays undone).
	 */
	private renderAnswerExtras(aiMsg: HTMLElement, sessionId: string, record: IChatMessageRecord): void {
		for (const old of Array.from(aiMsg.children).filter(el => el.classList.contains('centered-chat-answer-extras'))) {
			old.remove();
		}
		if (!this.tryAgainButton || !aiMsg.contains(this.tryAgainButton)) {
			this.renderTryAgain(aiMsg, sessionId, record);
		}
		const changes = Array.isArray(record.memoryChanges) ? record.memoryChanges : [];
		const found = Array.isArray(record.foundChats) ? record.foundChats : [];
		if (!changes.length && !found.length) {
			return;
		}
		const box = append(aiMsg, $('.centered-chat-answer-extras'));
		for (const change of changes) {
			if (!change || typeof change.name !== 'string') {
				continue;
			}
			const line = append(box, $('.centered-chat-memory-line', { 'data-memory-name': change.name }));
			const draw = (error?: string) => {
				line.textContent = '';
				line.classList.toggle('undone', !!change.undone);
				append(line, $('span' + ThemeIcon.asCSSSelector(change.undone ? Codicon.discard : Codicon.book)));
				const text = append(line, $('span.centered-chat-memory-line-text'));
				text.textContent = change.undone ? `Memory change undone: ${change.name}` : `Memory updated: ${change.name}`;
				const detail = append(line, $('span.centered-chat-memory-line-detail'));
				detail.textContent = change.undone ? '' : `(${describeMemoryChange(change)})`;
				const view = append(line, $<HTMLButtonElement>('button.centered-chat-summary-view-btn.centered-chat-memory-view', { type: 'button', title: 'Open this memory in the Memory panel', 'aria-label': `View memory ${change.name}` }));
				view.textContent = 'View';
				view.onclick = e => {
					e.stopPropagation();
					this.memoryPanel?.reveal(change.scope, change.name, change.workspaceId);
				};
				if (!change.undone) {
					const undo = append(line, $<HTMLButtonElement>('button.centered-chat-summary-view-btn.centered-chat-memory-undo', { type: 'button', title: change.done === 'added' ? 'Remove this new memory' : change.done === 'updated' ? 'Put back the text the memory had before' : 'Put the deleted memory back', 'aria-label': `Undo memory change ${change.name}` }));
					undo.textContent = 'Undo';
					undo.onclick = async e => {
						e.stopPropagation();
						undo.disabled = true;
						const r = await this.undoMemoryChange(sessionId, change);
						draw(r.ok ? undefined : r.error);
					};
				}
				if (error) {
					const err = append(line, $('.centered-chat-memory-line-error', { role: 'alert' }));
					err.textContent = error;
				}
			};
			draw();
		}
		if (found.length) {
			const row = append(box, $('.centered-chat-found-chats'));
			append(row, $('span' + ThemeIcon.asCSSSelector(Codicon.history)));
			append(row, $('span.centered-chat-found-chats-label')).textContent = 'Chats found:';
			for (const chat of found) {
				const b = append(row, $<HTMLButtonElement>('button.centered-chat-summary-view-btn.centered-chat-found-chat', { type: 'button', title: 'Open this chat', 'data-chat-id': chat.id }));
				b.textContent = `${chat.title || 'Untitled chat'}${chat.date ? ` (${chat.date})` : ''}`;
				b.onclick = e => {
					e.stopPropagation();
					if (this.sessions.some(x => x.id === chat.id)) {
						this.switchSession(chat.id);
					} else {
						b.disabled = true;
						b.title = 'That chat is no longer in the chat history.';
					}
				};
			}
		}
	}

	// ---------------------------------------------------------------------------------------------------------------
	// CI-222 (ANYAG-0944): where this chat's memory goes (chip, lines, private memories, AnyAgent Web)
	// ---------------------------------------------------------------------------------------------------------------

	/** CI-222: the workspace a chat is linked to now: the "Workspace" chip for the chat on screen, else the chat's own. */
	private linkedWorkspaceOf(sessionId: string): string | undefined {
		if (sessionId === this.currentSessionId || this.askedFromOf.has(sessionId)) {
			return this.askedFrom(sessionId).workspaceCode;
		}
		// UI-201: a chat's chosen workspace (or None) wins
		const session = this.sessions.find(x => x.id === sessionId);
		return chatWorkspace(session?.workspaceChoice, () => workspaceCodeOf(session?.workspaceId));
	}

	private userHomePath(): string {
		return this.instantiationService.invokeFunction(a => a.get(IPathService)).userHome({ preferLocal: true }).fsPath;
	}

	/** CI-222: what the "Memory: ..." chip does for the chat on screen. */
	private memoryChipHost() {
		const memory = this.instantiationService.invokeFunction(a => a.get(IAgentMemoryService));
		return {
			state: async () => {
				this.ensureSessionsLoaded();
				// a new chat that is not in the list yet still has its own folder (named at its first message)
				const r = this.sessions.some(x => x.id === this.currentSessionId)
					? await this.chatMemory.resolve(this.currentSessionId)
					: await memory.resolveChatLocation({ sessionId: this.currentSessionId || 'new', title: 'New chat', settings: { folder: newChatMemoryFolderName(this.currentSessionId || 'new') } });
				if (!r.ok) {
					return { error: r.error };
				}
				const places = [];
				for (const g of (await this.chatMemory.groups(this.currentSessionId)).filter(x => x.workspace)) {
					places.push({ code: g.workspace!, label: g.label, folder: g.store?.folder.fsPath ?? '', ...(g.disconnected ? { disconnected: true } : {}) });
				}
				return { label: r.label, folder: r.store.folder.fsPath, kind: r.location.kind, places };
			},
			openFolder: async (folder: string) => {
				// UI-200: the folder shown is kept for this chat (also before its first message)
				this.chatMemory.pinFolder(this.currentSessionId);
				// the folder is made first (a chat that saved nothing yet has none)
				await this.fileService.createFolder(URI.file(folder)).catch(() => { /* exists */ });
				await this.commandService.executeCommand('revealFileInOS', URI.file(folder)).catch(err => this.showInlineNotice(`Could not open the folder. Original error: ${err?.message || err}`));
			},
			showMemories: () => this.memoryPanel?.open(),
			saveTo: async (choice: ChatMemoryChoice) => {
				try {
					await this.chatMemory.setChoice(this.currentSessionId, choice);
					this.memoryPanel?.refreshIfOpen();
					return undefined;
				} catch (err) {
					return `Could not change where the memory goes. Original error: ${(err as Error)?.message || err}`;
				}
			},
			checkFolder: (raw: string) => memory.checkCustomFolder(raw),
			createFolder: (path: string) => memory.createFolder(path),
			browse: async () => {
				const picked = await this.fileDialogService.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, canSelectMany: false, title: 'Folder for this chat\'s memories', openLabel: 'Use this folder', defaultUri: URI.file(this.userHomePath()) });
				return picked?.[0]?.fsPath;
			},
			copy: async (text: string) => {
				this.chatMemory.pinFolder(this.currentSessionId);
				try {
					await this.clipboardService.writeText(text);
					return true;
				} catch {
					return false;
				}
			}
		};
	}

	/**
	 * CI-222: the AI asks to read the private memories of a place: the request in the chat (the website shows it too),
	 * "Allow…" (PIN / Touch ID), then Once or For this chat. True when allowed.
	 */
	private async askPrivateMemory(queue: AskQueue, sessionId: string, label: string, count: number, why: string, token: CancellationToken, host: HTMLElement | undefined, onToken: (t: string) => void, sayWhy: NonNullable<ICentralAsk['sayWhy']>, onAlone: NonNullable<ICentralAsk['onAlone']>): Promise<boolean> {
		const what = `${count} private ${count === 1 ? 'memory' : 'memories'} in ${label}`;
		const request: IPermissionRequest = {
			id: generateUuid(), key: `central:${sessionId}`, asker: 'central', who: 'Agent Central', kind: 'private', missing: label, label: 'your PIN or Touch ID',
			heading: 'Private memories', action: `Read ${what}`, why,
			sentence: `Agent Central wants to read ${what}. Only you can allow it, with your PIN or Touch ID.`,
			tool: MEMORY_READ_TOOL_ID, args: JSON.stringify({ private: true, reason: why }), alwaysLabel: '', alwaysTitle: '', offerAll: false
		};
		const a = await this.askWithCountdown({ queue, host, sayWhy, onAlone }, request, token);
		onToken(`>\n> **Permission:** ${permissionNoteText(request, a)}${webAnsweredRequests.suffix(request.id)}\n`);
		if (a.answer === 'always') {
			const s = this.sessions.find(x => x.id === sessionId);
			if (s) {
				s.memory = { ...(s.memory ?? {}), privateAllowed: true };
				this.saveSessions(this.sessions, sessionId);
			}
		}
		return a.answer === 'once' || a.answer === 'always';
	}

	/** CI-222: the website's "Memory: ..." chip for a chat (its base location and its workspaces). */
	public async webMemoryState(sessionId: string, home?: string): Promise<{ memory_location?: IWebChatMemoryLocation }> {
		this.ensureSessionsLoaded();
		if (!this.sessions.some(x => x.id === sessionId)) {
			return {};
		}
		const r = await this.chatMemory.resolve(sessionId).catch(() => undefined);
		if (!r?.ok) {
			return {};
		}
		const places = (await this.chatMemory.groups(sessionId).catch(() => [])).filter(g => g.workspace).map(g => ({ key: g.key, label: g.label, folder: g.store ? webFolderPath(g.store.folder.fsPath, home) : '', ...(g.disconnected ? { disconnected: true } : {}) }));
		return { memory_location: { label: webSafeText(r.label, home), kind: r.location.kind, folder: webFolderPath(r.store.folder.fsPath, home), ...(places.length ? { places } : {}) } };
	}

	/** UI-200: a folder chosen on the website before the first message is checked again here (it must still be usable). */
	private async checkedPendingChoice(pending: IPendingChatMemory): Promise<ChatMemoryChoice | undefined> {
		if (pending.choice?.kind !== 'folder') {
			return pending.choice;
		}
		const checked = await this.instantiationService.invokeFunction(a => a.get(IAgentMemoryService)).checkCustomFolder(pending.choice.path);
		return checked.ok && checked.exists ? { kind: 'folder', path: checked.path } : undefined;
	}

	/**
	 * UI-200 (ANYAG-0957): the memory of a new web chat (no message yet, named by the website's draft id). Nothing is kept
	 * here: `preview` gives where its memory goes ("new-chat-<id>" folder), `location` checks a place (a folder is made
	 * after the confirm, like for a chat) and gives it back with the `pending` choice the website sends with the first
	 * message.
	 */
	public async webMemoryDraft(draftId: string, action: string, args: Record<string, unknown>, home?: string): Promise<unknown> {
		this.assertChatsAllowed();
		const memory = this.instantiationService.invokeFunction(a => a.get(IAgentMemoryService));
		const pending = parsePendingChatMemory({ draft_id: draftId });
		if (!pending) {
			throw new Error('draft_id must be 4 to 64 letters, digits, "-" or "_".');
		}
		let choice: ChatMemoryChoice | undefined;
		if (action === 'location') {
			const kind = String(args.kind ?? '');
			if (kind === 'folder') {
				const typed = String(args.path ?? '');
				const newName = args.new_folder === undefined ? undefined : String(args.new_folder);
				if (newName !== undefined && !isPlainFolderName(newName)) {
					throw new Error('A new folder\'s name may not contain / \\ : * ? " < > | or start with a dot.');
				}
				const checked = await memory.checkCustomFolder(newName !== undefined ? `${typed.replace(/\/+$/, '')}/${newName}` : typed);
				if (!checked.ok) {
					throw new Error(checked.error);
				}
				if (!checked.exists) {
					if (args.create !== true) {
						return { needs_create: true, path: webFolderPath(checked.path, home), message: `${webFolderPath(checked.path, home)} does not exist. Make this folder?` };
					}
					await memory.createFolder(checked.path);
				}
				choice = { kind: 'folder', path: checked.path };
			} else if (kind === 'chat') {
				choice = { kind: 'chat' };
			} else {
				throw new Error('kind must be chat or folder.');
			}
		} else if (action !== 'preview') {
			throw new Error('A new chat can only look at or pick where its memory goes. Send a message first for the rest.');
		}
		const settings = settingsFromPending({ draftId, ...(choice ? { choice } : {}) }, choice);
		const r = await memory.resolveChatLocation({ sessionId: draftId, title: 'New chat', settings });
		if (!r.ok) {
			throw new Error(r.error);
		}
		return {
			memory_location: { label: webSafeText(r.label, home), kind: r.location.kind, folder: webFolderPath(r.store.folder.fsPath, home) },
			pending: { draft_id: draftId, ...(choice ? { choice: choice.kind === 'folder' ? { kind: 'folder', path: webFolderPath(choice.path, home) } : choice } : {}) }
		};
	}

	/** CI-162 / CI-222: the Memory list of the website: where the chat saves, Shared, the linked workspace. */
	public async webMemoryList(sessionId: string | undefined, home?: string): Promise<IWebMemoryList> {
		this.ensureSessionsLoaded();
		const memory = this.instantiationService.invokeFunction(a => a.get(IAgentMemoryService));
		const id = sessionId && this.sessions.some(x => x.id === sessionId) ? sessionId : undefined;
		const groups = [];
		for (const g of await this.chatMemory.groups(id)) {
			const memories = [];
			for (const m of g.memories) {
				// Copy on the web copies the whole file, like the desktop panel's Copy
				const fileText = await g.store?.readRaw(m.name).catch(() => undefined);
				memories.push({ name: m.name, description: m.description, type: m.type, created: m.created, updated: m.updated, file_text: fileText ?? m.body, source: webMemorySource(m.source, parseChatSource), body: m.body, ...(m.private ? { private: true } : {}), ...(m.off ? { disconnected: true } : {}), ...(m.mine ? { mine: true } : {}) });
			}
			groups.push({ scope: g.scope, key: g.key, label: webSafeText(g.label, home), ...(g.store ? { folder: webFolderPath(g.store.folder.fsPath, home) } : {}), memories, ...(g.error ? { error: g.error } : {}), ...(g.here ? { here: true } : {}), ...(g.disconnected ? { disconnected: true } : {}), ...(g.linked ? { linked: true } : {}) });
		}
		return { enabled: memory.isEnabled(), groups, ...(id ? { session_id: id } : {}) };
	}

	/** CI-162 / CI-222: the website deletes one memory of a group ("chat", "shared", "workspace:<CODE>"). */
	public async webMemoryDelete(sessionId: string | undefined, key: string, name: string): Promise<{ deleted: string; group: string }> {
		this.assertChatsAllowed();
		this.ensureSessionsLoaded();
		const memory = this.instantiationService.invokeFunction(a => a.get(IAgentMemoryService));
		const store = await this.chatMemory.storeOfKey(sessionId, key);
		const r = await memory.writeIn(store, { action: 'delete', name });
		if (!r.ok) {
			throw new Error(r.error);
		}
		return { deleted: r.memory.name, group: key };
	}

	/**
	 * CI-222: the website changes this chat's memory: `location` (the base: This chat or a folder on this computer; a new
	 * folder needs `create`), `disconnect` / `reconnect` (a place, or one memory with `name`), `deleteAll` (this chat's
	 * memories of a place or of all; first without `confirm`: the exact files), `private`.
	 */
	public async webMemoryChat(sessionId: string, action: string, args: Record<string, unknown>, home?: string): Promise<unknown> {
		this.assertChatsAllowed();
		this.ensureSessionsLoaded();
		if (!this.sessions.some(x => x.id === sessionId)) {
			throw new Error('This chat is not on the computer any more. Send a message first.');
		}
		const memory = this.instantiationService.invokeFunction(a => a.get(IAgentMemoryService));
		const done = async () => {
			this.refreshIfShowing(sessionId);
			if (sessionId === this.currentSessionId) {
				void this.memoryChip?.refresh();
				this.memoryPanel?.refreshIfOpen();
			}
			return this.webMemoryState(sessionId, home);
		};
		switch (action) {
			case 'location': {
				const kind = String(args.kind ?? '');
				let choice: ChatMemoryChoice;
				if (kind === 'chat') {
					choice = { kind: 'chat' };
				} else if (kind === 'folder') {
					const typed = String(args.path ?? '');
					const newName = args.new_folder === undefined ? undefined : String(args.new_folder);
					if (newName !== undefined && !isPlainFolderName(newName)) {
						throw new Error('A new folder\'s name may not contain / \\ : * ? " < > | or start with a dot.');
					}
					const checked = await memory.checkCustomFolder(newName !== undefined ? `${typed.replace(/\/+$/, '')}/${newName}` : typed);
					if (!checked.ok) {
						throw new Error(checked.error);
					}
					if (!checked.exists) {
						if (args.create !== true) {
							return { needs_create: true, path: webFolderPath(checked.path, home), message: `${webFolderPath(checked.path, home)} does not exist. Make this folder?` };
						}
						await memory.createFolder(checked.path);
					}
					choice = { kind: 'folder', path: checked.path };
				} else {
					throw new Error('kind must be chat or folder.');
				}
				await this.chatMemory.setChoice(sessionId, choice);
				return done();
			}
			case 'disconnect':
			case 'reconnect': {
				const group = String(args.group ?? '');
				const off = action === 'disconnect';
				if (args.name !== undefined) {
					this.chatMemory.setMemoryOff(sessionId, await this.chatMemory.storeOfKey(sessionId, group), String(args.name), off);
				} else {
					this.chatMemory.setPlaceDisconnected(sessionId, group, off);
				}
				return done();
			}
			case 'deleteAll': {
				const group = args.group ? String(args.group) : undefined;
				if (args.confirm !== true) {
					// the website shows exactly which files go before the user confirms
					return { files: (await this.chatMemory.chatMemoryFiles(sessionId, group)).map(f => webFolderPath(f, home)) };
				}
				const n = await this.chatMemory.deleteChatMemories(sessionId, group);
				return { deleted: n, ...(await done()) };
			}
			case 'private': {
				const store = await this.chatMemory.storeOfKey(sessionId, String(args.group ?? ''));
				const r = await store.setPrivate(String(args.name ?? ''), args.private === true);
				if (!r.ok) {
					throw new Error(r.error);
				}
				memory.notifyChanged();
				return { name: r.memory.name, private: !!r.memory.private };
			}
			default:
				throw new Error('action must be location, disconnect, reconnect, deleteAll or private.');
		}
	}

	/** CI-222: the folder browser of the website ("Choose folder…"): folders only, read only, never protected ones. */
	public webFolders(path: string | undefined): Promise<unknown> {
		this.assertChatsAllowed();
		return this.instantiationService.invokeFunction(a => a.get(IAgentMemoryService)).listFoldersForWeb(path);
	}

	/** CI-162: Undo of one memory change of an answer; on success the change is saved as undone with the chat. */
	private async undoMemoryChange(sessionId: string, change: IMemoryChange): Promise<{ ok: true; result: 'removed' | 'restored' } | { ok: false; error: string }> {
		if (change.undone) {
			return { ok: false, error: `The change of "${change.name}" was already undone.` };
		}
		const memory = this.instantiationService.invokeFunction(a => a.get(IAgentMemoryService));
		const r = await memory.undo(change);
		if (r.ok) {
			change.undone = true;
			this.saveSessions(this.sessions, sessionId);
		}
		return r;
	}

	/**
	 * CI-162: Undo from AnyAgent Web of the memory change `index` of the answer `messageId` of the web chat `sessionId`
	 * (the same Undo as the desktop line). Throws a plain error when it cannot be undone.
	 */
	public async undoWebMemoryChange(sessionId: string, messageId: string, index: number): Promise<{ undone: string; result: 'removed' | 'restored' }> {
		this.ensureSessionsLoaded();
		const session = this.sessions.find(s => s.id === sessionId && s.source === 'web');
		if (!session) {
			throw new Error('This conversation is not on the computer any more.');
		}
		const message = session.messages.find(m => m.id === messageId && m.role === 'assistant');
		const change = message?.memoryChanges?.[index];
		if (!message || !change) {
			throw new Error('That memory change was not found in this conversation.');
		}
		const r = await this.undoMemoryChange(sessionId, change);
		if (!r.ok) {
			throw new Error(r.error);
		}
		this.refreshIfShowing(sessionId);
		return { undone: change.name, result: r.result };
	}

	/** CI-193: the provider (same key) with the model a task gets: the Fast model for light tasks when the switch is on. */
	private taskProvider(kind: ModelTaskKind, cred: IAgentCredential, main: IAgentLoopProvider): IAgentLoopProvider {
		return agentRoutingFor(main, cred, isAutoModelOn(this.storageService), this.agentCredentialService.getDefaultModel(), inputPriceReader(this.storageService)).providerFor(kind);
	}

	/**
	 * CI-162: one plain call of the chat's model (no tools), e.g. the Memory panel's clean-up suggestion. The model picked
	 * in Agent Central, else the Default Model. Throws the provider's error.
	 */
	private async askChatModel(systemPrompt: string, userMessage: string, token: CancellationToken): Promise<string> {
		// CI-240: the model of the chat on screen (the one its picker shows)
		const model = await this.resolveWebModel(this.sessions.find(s => s.id === this.currentSessionId)?.model);
		if (!model) {
			throw new Error('No AI model is set up in Agent Central.');
		}
		const result = await runAgentLoop(this.modelRequests, {
			// CI-193: a light task: the key's Fast model when the model is chosen automatically
			provider: this.taskProvider('memory.cleanup', model.cred, chatLoopProvider(model.cred.providerId, model.modelId, model.apiKey || '', model.cred.customUrl)),
			systemPrompt,
			userMessage,
			tools: [],
			effort: 'default',
			maxSteps: 1
		}, { invokeTool: async () => ({ text: 'No tools here.', isError: true }) }, token);
		if (result.stopReason !== 'done') {
			throw new Error(result.error || describeStopReason(result.stopReason, result.error));
		}
		return result.finalText;
	}

	/** CI-161: the chat a memory tool call comes from (title and date of that chat), for the memory's source. */
	private memoryChatSource(sessionId: string | undefined): IMemoryChatSource | undefined {
		const session = sessionId ? this.sessions.find(s => s.id === sessionId) : undefined;
		if (!session) {
			return undefined;
		}
		const d = new Date(session.createdAt || Date.now());
		const pad = (n: number) => String(n).padStart(2, '0');
		return { sessionId: session.id, title: chatDisplayName(session), date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` };
	}

	/** CI-136: the tools Agent Central gives its model (CI-223: the same for a chat from AnyAgent Web). */
	private chatToolData() {
		return agentCentralChatTools(getAgentCentralToolData(this.languageModelToolsService), this.centralPermissions(), this.buildWorkflowsBy());
	}

	/** CI-219 / CI-218: how Agent Central builds workflows (no setting: BUILD_WORKFLOWS_BY; dev builds: the test variable). */
	private buildWorkflowsBy(): BuildWorkflowsBy {
		try {
			const built = this.instantiationService.invokeFunction(a => a.get(IWorkbenchEnvironmentService).isBuilt);
			return effectiveBuildMode(built, processEnv[ANYAGENT_AUTOTEST_BUILD_MODE_ENV]);
		} catch {
			return BUILD_WORKFLOWS_BY;
		}
	}

	/**
	 * CI-218: the tool groups Agent Central sends now, from explicit state only: the open tab's view (a workflow canvas)
	 * or no ticket in focus (the workspace root), whether its settings let it read files, and the groups this chat asked
	 * for or used before.
	 */
	private centralToolGroupsNow(earlier: readonly string[] | undefined, web = false): string[] {
		const tab = this.dockedHost && !web ? this.focusTracker?.tab : undefined;
		// CI-223: a chat from AnyAgent Web has no tab or ticket of this window in focus (the workspace root)
		const focus = web ? { view: undefined, ticket: false } : this.sendToolFocus ?? { view: tab?.view, ticket: !!tab || !!this.ticketFocus?.ticketId };
		// files: "Files and Commands" is Full (set up for coding), coding folders were added, or a file of the computer is the active editor
		let files = false;
		try {
			const coding = this.instantiationService.invokeFunction(a => a.get(ICodingToolsService));
			const active = this.instantiationService.invokeFunction(a => a.get(IEditorService)).activeEditor?.resource;
			// or the user added coding folders to Agent Central (its "Coding Folders" setting)
			const folders = this.instantiationService.invokeFunction(a => a.get(IConfigurationService)).getValue<unknown>(CENTRAL_CODING_FOLDERS_SETTING);
			const hasFolders = Array.isArray(folders) && folders.some(f => typeof f === 'string' && f.trim());
			files = coding.centralMode() === 'full' || hasFolders || (!web && !focus.ticket && active?.scheme === Schemas.file);
		} catch {
			files = false;
		}
		return centralToolGroups({ ...focus, files, earlier });
	}

	/** CI-189: the card permissions Agent Central has now (its settings). */
	private centralPermissions(): string[] {
		try {
			return this.instantiationService.invokeFunction(a => a.get(ICodingToolsService)).centralPermissions();
		} catch {
			return [];
		}
	}

	/** CI-188: the file and command tools Agent Central may use now (its setting). */
	private centralCodingTools(): string[] {
		return codingToolsFor(this.centralPermissions());
	}

	/**
	 * CI-189: anyagent_run_ticket of Agent Central when it may run commands ("Files and Commands": full): the Shell cards
	 * of the ticket run without a person's Confirm, like an AI Agent card with "Run commands". Undefined otherwise (the
	 * plain tool runs). CI-276: `limit`: the programs of the run change files only in Agent Central's folders.
	 */
	private centralRunTicket(toolId: string, args: Record<string, unknown>, token: CancellationToken, limit: IAiRunLimit, askShellConfirm?: (shell: IShellConfirmAsk) => Promise<IPermissionAnswer>): Promise<IToolResult> | undefined {
		const commands = this.centralPermissions().includes('commands.run');
		// CI-203 (B5): without "Run commands" an AI-written Shell script of the ticket asks the user's Confirm in the chat
		// CI-203: also a workflow it starts (Shell cards in its nodes)
		if (toolId !== 'anyagent_run_ticket' && toolId !== 'anyagent_execute_workflow') {
			return undefined;
		}
		const host = getAiAgentRunToolHost();
		if (!host) {
			return undefined;
		}
		const runtime = this.instantiationService.invokeFunction(a => a.get(ITicketWorkflowRuntimeService));
		return createAiAgentRunToolInvoker({ runtime, executionService: host.executionService, resolver: host.resolver, runWithChildren: host.runWithChildren, waits: host.waits }, withAiRunLimit(createSubWorkflowCallChain(), limit), commands)(toolId, args, token, askShellConfirm);
	}

	/** CI-202 / CI-203: shows a permission request in this answer and waits for the user's click. */
	private async askInChat(ask: Pick<ICentralAsk, 'queue' | 'host' | 'onToken' | 'onWait' | 'sayWhy' | 'onProtected' | 'onAlone'>, request: IPermissionRequest, token: CancellationToken): Promise<IPermissionAnswer> {
		if (request.kind === 'protected') {
			ask.onProtected?.();
		}
		const a = await this.askWithCountdown(ask, request, token);
		ask.onToken(`>\n> **Permission:** ${permissionNoteText(request, a)}${webAnsweredRequests.suffix(request.id)}\n`);
		return a;
	}

	/** CI-284: per chat, from its first answer here: how the repositories of its folders were set up (its git push), and the web requests its workspace had. */
	private readonly ownWork = new Map<string, { readonly push: OwnPushCheck; readonly api: OwnApiCheck }>();

	private ownWorkOf(sessionId: string | undefined): { readonly push: OwnPushCheck; readonly api: OwnApiCheck } | undefined {
		if (!sessionId) {
			return undefined;
		}
		const known = this.ownWork.get(sessionId);
		if (known) {
			return known;
		}
		try {
			const service = this.instantiationService.invokeFunction(a => a.get(ICodingToolsService));
			const workspace = async () => this.isWebAnswer(sessionId) ? undefined : this.focusedWorkspaceFolder(sessionId);
			const check = {
				push: service.ownPushCheck(async () => {
					const focused = await workspace();
					const f = service.centralFolders(focused ? [focused] : []);
					return f.allowed.filter(x => !f.readOnly.includes(x));
				}),
				api: service.ownApiCheck(workspace)
			};
			this.ownWork.set(sessionId, check);
			return check;
		} catch {
			return undefined; // no files and commands here
		}
	}

	/** CI-284: asks when it is its turn; a request nobody answers is decided when the wait of the setting is over. */
	private async askWithCountdown(ask: Pick<ICentralAsk, 'queue' | 'onWait' | 'sayWhy' | 'onAlone'> & { readonly host: HTMLElement | undefined }, asked: IPermissionRequest, token: CancellationToken): Promise<IPermissionAnswer> {
		const own = this.ownWorkOf(asked.key.replace(/^central:/, ''));
		const ownWork = async (): Promise<Pick<IPermissionRequest, 'ownPush' | 'ownApi'>> =>
			asked.kind === 'risk' && asked.push && asked.tool === RUN_COMMAND_TOOL && await own?.push.allows(asked.command, asked.place?.cwd) ? { ownPush: true }
				: await own?.api.allows(asked) ? { ownApi: true } : {};
		const request = withCountdown({ ...asked, ...await ownWork() }, this.protectedWaitMs());
		return ask.queue.ask(request, token, async () => {
			let a = await this.showRequest(ask, request, token);
			if (a.alone && (request.ownPush || request.ownApi) && !Object.keys(await ownWork()).length) {
				// something changed while it waited
				a = { answer: 'timeout', ...(a.waitedSec !== undefined ? { waitedSec: a.waitedSec } : {}) };
			}
			if (request.kind !== 'wait' && (a.alone || a.answer === 'timeout')) {
				ask.onAlone?.(request, a);
			}
			return a;
		});
	}

	/** Shows a request in the answer (it is its turn) and waits for the click. */
	private showRequest(ask: { readonly host: HTMLElement | undefined } & Pick<ICentralAsk, 'onWait' | 'sayWhy'>, request: IPermissionRequest, token: CancellationToken): Promise<IPermissionAnswer> {
		const view = ask.host && renderPermissionRequest(ask.host, request, a => permissionRequests.answer(request.id, a));
		this.showPermissionCard(view);
		const web = this.isWebAnswer(request.key.replace(/^central:/, ''));
		let hint: INotificationHandle | undefined;
		// CI-284: the countdown begins when the request is on the screen, in a notification or on the website (its next poll)
		const asked = permissionRequests.ask(request, token, true);
		const show = () => {
			if (permissionRequests.isWaiting(request.id)) {
				hint = isRequestVisible(request.id) ? undefined : this.sayWhereItWaits(request, web);
				permissionRequests.shown(request.id);
			}
		};
		// (a website that is not open any more does not ask for it: then the computer says it)
		const later = web ? mainWindow.setTimeout(() => { if (!permissionRequests.isShown(request.id)) { show(); } }, 5000) : undefined;
		if (!web) {
			show();
		}
		ask.sayWhy?.(request, token);
		return this.whileRequestShown(asked, ask).finally(() => { mainWindow.clearTimeout(later); view?.remove(); hint?.close(); });
	}

	/** AI-07: an answer asks in a chat that is not on the screen: without a word it would wait there for ever. */
	private sayWhereItWaits(request: IPermissionRequest, web: boolean): INotificationHandle | undefined {
		const session = this.sessions.find(s => `central:${s.id}` === request.key);
		if (!session) {
			return undefined;
		}
		return this.notificationService.prompt(Severity.Info, `Agent Central needs your permission to go on in the chat "${chatDisplayName(session)}"${web ? ' (asked from AnyAgent Web)' : ''}.${countsDown(request) ? ` ${countdownText(request, request.autoAnswerMs!)}.` : ''}`, [{
			label: 'Open the chat',
			run: () => {
				if (!this.element) {
					this.show();
				}
				this.switchSession(session.id);
			}
		}]);
	}

	/** CI-203: permission requests shown in this chat now (the short notices above the input never cover them). */
	private shownRequests = 0;

	/** CI-203: while a request waits, the short notices ("Started a new conversation", "Copied") are not shown over the chat. */
	private whileRequestShown<T>(p: Promise<T>, ask?: Pick<ICentralAsk, 'onWait'>): Promise<T> {
		// CI-216: the answer's status line (and AnyAgent Web) says a request waits on the computer
		ask?.onWait?.(true);
		void p.finally(() => ask?.onWait?.(false));
		this.shownRequests++;
		this.element?.classList.add('has-permission-request');
		this.inlineNotice?.classList.remove('visible');
		return p.finally(() => {
			this.shownRequests = Math.max(0, this.shownRequests - 1);
			if (this.shownRequests === 0) {
				this.element?.classList.remove('has-permission-request');
			}
		});
	}

	/**
	 * CI-208: reads one source of a {"copy": ...} value with Agent Central's own rules: a file with the file tool (Read
	 * files, its folders; the permission request when missing), a ticket's field / card setting / attachment when its
	 * settings allow reading tickets, a message of this chat.
	 */
	private async readCopySource(src: CopySource, token: CancellationToken, ask: ICentralAsk | undefined, chatSessionId: string | undefined): Promise<CopyRead> {
		if (src.kind === 'file') {
			const r = await this.runCentralCodingTool(READ_FILE_TOOL, { path: src.path, whole_text: true }, token, ask);
			const text = r.content?.map(c => c.kind === 'text' ? c.value : '').join('') ?? '';
			try {
				const j = JSON.parse(text);
				return j.success === true && typeof j.text === 'string' ? { text: j.text } : { error: String(j.error ?? r.toolResultError ?? 'not read') };
			} catch {
				return { error: typeof r.toolResultError === 'string' ? r.toolResultError : 'not read' };
			}
		}
		if (src.kind === 'chat_message') {
			const session = chatSessionId ? this.sessions.find(x => x.id === chatSessionId) : undefined;
			return session ? chatMessageText(session.messages, src.message) : { error: 'this answer has no chat to copy from' };
		}
		const entry = agentToolEntry('anyagent_get_ticket_data');
		if (entry && !toolAllowedBy(entry, this.centralPermissions())) {
			return { error: 'Agent Central may not read tickets (its settings: "Read tickets" is off)' };
		}
		this.copySourceReader ??= new TicketCopySourceReader(this.ticketDataEngine, this.fileService);
		return this.copySourceReader.read(src);
	}

	/** CI-208: the texts the AI saw in this chat: the user's messages and the files it read (read again, never asking). */
	private async copySeenTexts(chatSessionId: string | undefined, token: CancellationToken): Promise<ICopySeenText[]> {
		const out: ICopySeenText[] = [];
		const session = chatSessionId ? this.sessions.find(x => x.id === chatSessionId) : undefined;
		session?.messages.forEach((m, i) => {
			if (m.role === 'user' && m.content.length > COPY_LONG_TEXT_CHARS) {
				out.push({ label: `the user's message ${i + 1} of this chat`, text: m.content, copy: { chat_message: i + 1 } });
			}
		});
		for (const path of chatSessionId ? this.copyReadFiles.get(chatSessionId) ?? [] : []) {
			const r = await this.readCopySource({ kind: 'file', path }, token, undefined, chatSessionId);
			if (!isCopyError(r)) {
				out.push({ label: `the file "${path}"`, text: r.text, copy: { file: path } });
			}
		}
		return out;
	}

	/**
	 * CI-282: where a ticket or template tool call really works. `folder`: outside of all open workspaces (the user is
	 * asked); `refused`: that place is protected. `args`: with the real place of a new ticket.
	 */
	private async centralPlace(toolId: string, args: Record<string, unknown>): Promise<{ readonly args: Record<string, unknown>; readonly folder?: string; readonly refused?: string }> {
		const needs = permissionsOfTool(toolId);
		if (!needs.some(p => p.subject === 'tickets' || p.subject === 'templates')) {
			return { args };
		}
		const workspaces = ((await this.workspacesExplorerService.getWorkspaces()) ?? []).filter(w => w.uri?.scheme === 'file').map(w => w.uri.fsPath);
		const text = (v: unknown) => typeof v === 'string' ? v : undefined;
		const ws = text(args.workspace_id) ?? text(args.workspace_uri);
		const root = (ws && plainPath(ws)) ?? (await this.ticketDataEngine.findWorkspaceUri(ws, text(args.ticket_id)).catch(() => undefined))?.fsPath;
		if (!root) {
			return { args };
		}
		const realpath = async (p: string) => { try { return (await this.fileService.realpath(URI.file(p)))?.fsPath; } catch { return undefined; } };
		const findTicket = async (ref: string) => {
			if (toolId !== 'GET_TICKET' && toolId !== 'GET_OUTPUTS') {
				return undefined;
			}
			const t = await this.instantiationService.invokeFunction(a => a.get(ITicketWorkflowRuntimeService)).getTicket(root, ref).catch(() => undefined);
			return t?.success && t.entityUri ? URI.parse(t.entityUri).fsPath : undefined;
		};
		const place = await placeOutsideAll({ root, realpath, findTicket }, toolId, args, workspaces);
		if (!place.folder) {
			return place;
		}
		const folders = (await this.centralCodingContext(undefined)).allowedFolders;
		const hit = await this.instantiationService.invokeFunction(a => a.get(IAgentPermissionsService)).protectedHit(place.folder, folders, 'Agent Central', undefined, needs.some(p => p.changes) ? 'change' : 'read');
		return hit ? { args, refused: PROTECTED_PLACE_TEXT } : place;
	}

	/**
	 * CI-203 / CI-204: every other tool call of Agent Central, asking the user where it needs their OK:
	 * 1. D4: deleting a ticket the user did not ask to delete (their own message names no deleting): Allow once / Don't allow;
	 * 2. CI-204: files to attach (anyagent_create_ticket attachments, anyagent_manage_attachments add) only from Agent
	 *    Central's folders (checked against the folders now); outside: Allow once / Always allow: add folder / Don't allow;
	 * 3. D3 / D5: a tool that needs the user's OK in its work (unlock a canvas, high-risk card permissions);
	 * 4. B5: an AI-written Shell script of a ticket it runs: the Confirm request.
	 * On the user's OK the SAME call runs; Don't allow: the model reads that the user said no and goes on.
	 */
	private async runCentralAskingTool(callId: string, toolId: string, args: Record<string, unknown>, token: CancellationToken, ask: ICentralAsk | undefined, userWords: string | undefined, typed: readonly string[]): Promise<IToolResult> {
		let last: IToolResult | undefined;
		const asText = (r: IToolResult) => {
			const text = r.content?.map(c => c.kind === 'text' ? c.value : '').join('\n') ?? '';
			return { text, isError: !!r.toolResultError || /^\s*\{\s*"success"\s*:\s*false\b/.test(text) };
		};
		const key = ask ? `central:${ask.sessionId}` : '';
		const askShell = ask ? (shell: IShellConfirmAsk) => this.askInChat(ask, buildShellConfirmRequest({ id: generateUuid(), key, asker: 'central', who: 'Agent Central', tool: toolId, shell }), token) : undefined;
		const limit = await this.centralLimit(token, ask, ask?.sessionId);
		const invokeOnce = (given: Record<string, unknown>) => withUserWords(given, typed, async params => {
			last = await (this.centralRunTicket(toolId, params, token, limit, askShell) ?? runNoting(limit, l => limitsOfToolCalls.during(callId, l,
				() => this.languageModelToolsService.invokeTool({ callId, toolId, parameters: params, context: undefined }, async t => Math.ceil(t.length / 4), token))));
			return asText(last);
		});
		if (!ask) {
			const place = await this.centralPlace(toolId, args);
			const no = place.refused ?? (place.folder ? NOT_IN_A_WORKSPACE : undefined);
			if (no) {
				return { content: [{ kind: 'text', value: JSON.stringify({ success: false, error: no }) }], toolResultError: no };
			}
			await invokeOnce(withoutToolApproval(place.args));
			return last!;
		}
		if (toolId === DELETE_TICKET_TOOL && !userAskedToDelete(userWords)) {
			// D4: the AI decided on its own to delete
			const request = buildOnceRequest({ id: generateUuid(), key, asker: 'central', who: 'Agent Central', tool: toolId, args, action: `Delete the ticket ${typeof args.ticket_id === 'string' ? args.ticket_id : ''}`.trim(), why: 'You did not ask to delete it in your message, so it needs your OK.', needs: 'your OK to delete this ticket' });
			const a = await this.askInChat(ask, request, token);
			if (!isAllowAnswer(a)) {
				const refused = refusedRun(request, a);
				ask.onNotRun?.(refused.notRun);
				return { content: [{ kind: 'text', value: refused.text }], toolResultError: String(JSON.parse(refused.text).error) };
			}
		}
		// CI-282: a ticket or folder outside of all workspaces (also by `..` or a link)
		const place = await this.centralPlace(toolId, args);
		args = place.args;
		if (place.refused) {
			return { content: [{ kind: 'text', value: JSON.stringify({ success: false, error: place.refused }) }], toolResultError: place.refused };
		}
		if (place.folder) {
			const request = buildOnceRequest({ id: generateUuid(), key, asker: 'central', who: 'Agent Central', tool: toolId, args, workspace: `the folder ${place.folder}`, why: 'This is outside all of your workspaces, so it needs your OK for this one call.', needs: 'your OK' });
			// (centralPlace looked: nothing there is protected)
			const a = await this.askInChat(ask, { ...request, knownPlace: true }, token);
			if (!isAllowAnswer(a)) {
				const refused = refusedRun(request, a);
				ask.onNotRun?.(refused.notRun);
				return { content: [{ kind: 'text', value: refused.text }], toolResultError: String(JSON.parse(refused.text).error) };
			}
		}
		const service = this.instantiationService.invokeFunction(a => a.get(ICodingToolsService));
		const invokeAsking = (params: Record<string, unknown>) => runAskingToolApproval({
			args: params, run: invokeOnce,
			ask: async need => {
				const request = toolApprovalRequest(need, { id: generateUuid(), key, asker: 'central', who: 'Agent Central', tool: toolId, args: params });
				const a = await this.askInChat(ask, request, token);
				return a.answer === 'timeout' ? { refused: refusedRun(request, a) } : a.answer === 'cancelled' ? 'cancelled' : isAllowAnswer(a) ? 'allow' : 'deny';
			}
		});
		const r: IAskingRun = attachmentPathsOf(toolId, args).length > 0 ? await runAskingPermission({
			tool: toolId, args,
			context: () => this.centralCodingContext(ask.sessionId),
			run: async ctx => (await service.checkAttachments(toolId, args, ctx)) ?? invokeAsking(args),
			parse: parseAccessRefusal,
			// the file's own folder is offered (not a wider project folder)
			request: async refusal => refusal.kind === 'folder' ? buildPermissionRequest({ id: generateUuid(), key, asker: 'central', who: 'Agent Central', refusal, tool: toolId, args }) : undefined,
			// CI-216: a file to attach in a protected location asks with the identity check
			special: async result => requestForAsk(result as Partial<ICodingToolRun> & { text: string }, { id: generateUuid(), key, asker: 'central', who: 'Agent Central', tool: toolId, args, why: ask.why, protectedWaitMs: this.protectedWaitMs() }),
			confirm: (request, a) => service.confirmAnswer(request, a, 'Agent Central'),
			ask: request => this.askInChat(ask, request, token),
			persist: (request, a) => service.applyCentralAnswer(request, a)
		}) : await invokeAsking(args);
		ask.onNotRun?.(r.notRun);
		if (last && asText(last).text === r.text) {
			return last;
		}
		let error: string | undefined;
		if (r.isError) {
			try { error = String(JSON.parse(r.text).error ?? 'The tool failed.'); } catch { error = 'The tool failed.'; }
		}
		return { content: [{ kind: 'text', value: r.text }], ...(error ? { toolResultError: error } : {}) };
	}

	/** AI-07: where the answer of a chat works: a running one where it was asked, whatever the user looks at now. */
	private askedFrom(sessionId: string | undefined): IAskedFrom {
		return this.askedFromOf.get(sessionId ?? this.currentSessionId) ?? this.hereNow();
	}

	private hereNow(): IAskedFrom {
		return { focus: this.ticketFocus, entityUri: this.ticketFocusEntityUri, workspaceCode: this.centralWorkspaceCode() };
	}

	/** CI-188: the folder of the workspace Agent Central is focused on (its files and commands may use it). */
	private async focusedWorkspaceFolder(sessionId: string | undefined): Promise<string | undefined> {
		const { entityUri } = this.askedFrom(sessionId);
		if (!entityUri) {
			return undefined;
		}
		try {
			const root = await this.workspacesExplorerService.findWorkspaceRootUri(URI.parse(entityUri));
			return root?.scheme === 'file' ? root.fsPath : undefined;
		} catch {
			return undefined;
		}
	}

	/** CI-188: Agent Central's file, command and component context (CI-189: with all its permissions). */
	private async centralCodingContext(sessionId?: string) {
		const service = this.instantiationService.invokeFunction(a => a.get(ICodingToolsService));
		// CI-223: an answer to AnyAgent Web: not this window's focused workspace (it is not the web chat's)
		const web = this.isWebAnswer(sessionId);
		const focused = web ? undefined : await this.focusedWorkspaceFolder(sessionId);
		const ctx = await service.centralContext(focused ? [focused] : [], focused);
		// CI-217: the workspace shown in the "Workspace" chip: its grants on protected locations count here
		const workspaceCode = this.answerWorkspaceCode(sessionId);
		const wait = this.noWaitChats.has(sessionId ?? this.currentSessionId) ? 0 : this.protectedWaitMs();
		return { ...ctx, ...(workspaceCode ? { workspaceCode } : {}), protectedWaitMs: wait, chatId: sessionId ?? this.currentSessionId, skillFolders: this.chatSkillFolders(sessionId ?? this.currentSessionId) };
	}

	/**
	 * CI-276: what a call of Agent Central may change on this computer: its folders that are not "Read only". What a program is
	 * stopped at is asked for in this answer (`ask`); without it nobody is asked and the AI is told.
	 */
	private async centralLimit(token: CancellationToken, ask: ICentralAsk | undefined, sessionId: string | undefined): Promise<IAiRunLimit> {
		const service = this.instantiationService.invokeFunction(a => a.get(ICodingToolsService));
		const ctx = await this.centralCodingContext(sessionId);
		const focused = this.isWebAnswer(sessionId) ? undefined : await this.focusedWorkspaceFolder(sessionId);
		return service.createRunLimit({
			asker: 'central', key: `central:${sessionId ?? this.currentSessionId}`, who: 'Agent Central',
			folders: () => service.centralFolders(focused ? [focused] : []),
			...(ask ? {
				ask: async (request, stopped) => {
					const waiting = new CancellationTokenSource(token);
					const poll = mainWindow.setInterval(() => { if (stopped?.()) { waiting.cancel(); } }, 300);
					try {
						return await this.askInChat(ask, request, waiting.token);
					} finally {
						mainWindow.clearInterval(poll);
						waiting.dispose();
					}
				}
			} : {}),
			persist: (request, a) => service.applyCentralAnswer(request, a)
		}, () => ctx);
	}

	/** CI-217 / CI-246: how long a card about protected items waits for an answer (the setting). */
	private protectedWaitMs(): number {
		return protectedWaitMsOf(this.instantiationService.invokeFunction(a => a.get(IConfigurationService)).getValue<unknown>(PROTECTED_WAIT_SETTING));
	}

	/** CI-223: whether chat `sessionId` is answering a message from AnyAgent Web now. */
	private isWebAnswer(sessionId: string | undefined): boolean {
		return !!sessionId && webAnsweringSessions.has(sessionId);
	}

	/** CI-223: the workspace of a chat itself (UI-201: its chosen one, else the one it was started in; not this window's focus). */
	private chatOwnWorkspaceCode(sessionId: string | undefined): string | undefined {
		// UI-201: the chat's chosen workspace (or None) wins over the one it was started in
		const session = sessionId ? this.sessions.find(x => x.id === sessionId) : undefined;
		return session ? chatWorkspace(session.workspaceChoice, () => workspaceCodeOf(session.workspaceId)) : undefined;
	}

	/** CI-217 / CI-223: the workspace whose grants count for an answer of chat `sessionId` (web: the chat's own). */
	private answerWorkspaceCode(sessionId: string | undefined): string | undefined {
		return this.isWebAnswer(sessionId) ? this.chatOwnWorkspaceCode(sessionId) : this.askedFrom(sessionId).workspaceCode;
	}

	/** CI-217: chats where the user chose "Don't ask again in this chat" (no wait before running with protected items left out). */
	private readonly noWaitChats = new Set<string>();

	/**
	 * CI-217: the AnyAgent workspace of Agent Central now (shown as the "Workspace" chip): the ticket of the current
	 * focus (tab chip or the ticket the chat was opened on), else the workspace the chat was started in.
	 */
	private centralWorkspaceCode(): string | undefined {
		// UI-201: the workspace chosen for this chat (or None); unset: the ticket in focus, as before
		return chatWorkspace(this.sessions.find(x => x.id === this.currentSessionId)?.workspaceChoice, () => this.followedWorkspaceCode());
	}

	/** UI-201: the managed workspaces (code and name) for the Workspace chip. */
	private async workspaceCodes(): Promise<{ code: string; name: string }[]> {
		const out: { code: string; name: string }[] = [];
		for (const w of (await this.workspacesExplorerService.getWorkspaces()) ?? []) {
			let code = w.code;
			if (!code) {
				try {
					code = await this.workspacesExplorerService.resolveWorkspaceCode(w.uri.path.endsWith('.code-workspace') ? URI.joinPath(w.uri, '..') : w.uri);
				} catch { /* no code */ }
			}
			const c = workspaceCodeOf(code);
			if (c && !out.some(x => x.code === c)) {
				out.push({ code: c, name: w.name });
			}
		}
		return out;
	}

	/** CI-217: the workspace of the ticket in focus (the tab, the ticket the chat works on), else the chat's own. */
	private followedWorkspaceCode(): string | undefined {
		const code = (id: string | undefined) => id ? id.replace(/-\d+$/, '').trim().toUpperCase() || undefined : undefined;
		return code(this.focusTracker?.tab?.ticketId) ?? code(this.ticketFocus?.ticketId) ?? code(this.ticketFocus?.workspaceId) ?? code(this.sessions.find(x => x.id === this.currentSessionId)?.workspaceId);
	}

	/** UI-201: the user chose the workspace of the chat on screen (a code, '' for None, undefined: follow the focus). */
	private setChatWorkspace(choice: string | undefined): void {
		const session = this.chatOnScreen();
		session.workspaceChoice = choice;
		if (hasChatMessages(session)) {
			this.saveSessions(this.sessions, session.id);
		}
		this.renderFocusChips();
		this.workspaceChip?.refresh();
		void this.memoryChip?.refresh();
	}

	private get skillsService(): ISkillsService {
		return this.instantiationService.invokeFunction(a => a.get(ISkillsService));
	}

	private pickedSkills(sessionId: string | undefined): readonly string[] {
		return this.sessions.find(x => x.id === sessionId)?.skills ?? [];
	}

	/** CI-210: the skills of the chat on screen. */
	private skillPickHost(): ISkillPickHost {
		return {
			service: this.skillsService,
			picked: () => this.pickedSkills(this.currentSessionId),
			pick: refs => this.setPickedSkills(this.chatOnScreen(), refs),
			place: async () => ({ where: 'chat', key: skillPlaceOfChat(this.chatOnScreen().id) })
		};
	}

	/** (getOrCreateCurrentSession opens the chat that was used last instead of a new, empty one) */
	private chatOnScreen(): IChatSessionRecord {
		return this.sessions.find(x => x.id === this.currentSessionId) ?? this.getOrCreateCurrentSession();
	}

	private setPickedSkills(session: IChatSessionRecord | undefined, refs: readonly string[]): void {
		if (session) {
			session.skills = refs.length ? [...refs] : undefined;
			if (hasChatMessages(session)) {
				this.saveSessions(this.sessions, session.id);
			}
			this.renderSkillChips();
		}
	}

	private renderSkillChips(): void {
		if (this.skillChips) {
			drawSkillChips(this.skillChips, this.skillPickHost());
		}
	}

	private openSkillPicker(): void {
		if (this.attachButton && this.chatRendered) {
			showSkillPicker(this.attachButton, this.skillPickHost(), () => this.inputField?.focus());
		}
	}

	/** CI-210: per chat, the skills of the answer that is written now. */
	private readonly answerSkills = new Map<string, ISkillSet>();

	/** CI-210: the folders its commands and file tools may read: only while an answer runs for which the user allowed it. */
	private chatSkillFolders(sessionId: string | undefined): readonly string[] {
		return (sessionId ? this.answerSkills.get(sessionId) : undefined)?.folders ?? [];
	}

	/** CI-310: the tools of the user's MCP servers for an answer: their servers are started now, for a limited time. */
	private async centralMcpTools(token: CancellationToken): Promise<IMcpToolSet | undefined> {
		if (!this.centralPermissions().includes(MCP_USE_PERMISSION)) {
			return undefined;
		}
		try {
			return await this.instantiationService.invokeFunction(a => a.get(IMcpToolsService)).prepare({ asker: 'central', start: true }, token);
		} catch {
			return undefined; // no MCP servers in this window
		}
	}

	/** CI-322: the web pages of AnyAgent; undefined in a window without its browser. */
	private webPages(): IWebPagesService | undefined {
		try {
			return this.instantiationService.invokeFunction(a => a.get(IWebPagesService));
		} catch {
			return undefined;
		}
	}

	/** CI-322: Stop answers the message box that a web page has open with Cancel, at once; `in` gives the answer's text with the line about it. */
	private closeBoxesOnStop(sessionId: string, token: CancellationToken): IDisposable & { in(text: string): Promise<string> } {
		let closing: Promise<string> | undefined;
		const onStop = token.onCancellationRequested(() => { closing = this.webPages()?.closeBoxes(`central:${sessionId}`); });
		return {
			dispose: () => onStop.dispose(),
			in: async text => {
				const line = await closing;
				return line ? `${withBlockClosed(text)}\n\n${line}` : text;
			}
		};
	}

	/** CI-322: a step on a web page. The first one in a chat asks; paying, sending, deleting ... ask every time. */
	private async runCentralWebTool(toolId: string, args: Record<string, unknown>, token: CancellationToken, ask: ICentralAsk | undefined, userWords: string, inFront = false): Promise<IToolResult> {
		const pages = this.webPages();
		if (!pages || !ask) {
			const no = 'Web pages cannot be used here: nobody can be asked.';
			return { content: [{ kind: 'text', value: JSON.stringify({ success: false, error: no }) }], toolResultError: no };
		}
		const r = await pages.run({ key: `central:${ask.sessionId}`, name: toolId, args, token, asker: 'central', who: 'Agent Central', userWords, inFront, ticked: false, ask: request => this.askInChat(ask, request, token) });
		ask.onNotRun?.(r.notRun);
		let error: string | undefined;
		if (r.isError) {
			try { error = String(JSON.parse(r.text).error ?? 'The step failed.'); } catch { error = r.text.split('\n', 1)[0] || 'The step failed.'; }
		}
		return { content: [{ kind: 'text', value: r.text }], ...(error ? { toolResultError: error } : {}) };
	}

	/** An MCP tool never goes to the tools service itself: that would run it without a question. */
	private isMcpTool(toolId: string): boolean {
		return isMcpToolName(toolId) || this.languageModelToolsService.getTool(toolId)?.source.type === 'mcp';
	}

	/** CI-310: a call of a tool of an MCP server; it asks in this answer, also for AnyAgent Web. */
	private async runCentralMcpTool(set: IMcpToolSet | undefined, toolId: string, args: Record<string, unknown>, token: CancellationToken, ask: ICentralAsk | undefined): Promise<IToolResult & Pick<ICodingToolRun, 'images'>> {
		const r = await this.instantiationService.invokeFunction(a => a.get(IMcpToolsService)).run({
			set: set ?? NO_MCP_TOOLS, name: toolId, args, token, asker: 'central', key: ask ? `central:${ask.sessionId}` : '', who: 'Agent Central', why: ask?.why,
			...(ask ? { ask: request => this.askInChat(ask, request, token) } : {})
		});
		ask?.onNotRun?.(r.notRun);
		let error: string | undefined;
		if (r.isError) {
			try { error = String(JSON.parse(r.text).error ?? 'The tool failed.'); } catch { error = 'The tool failed.'; }
		}
		return { content: [{ kind: 'text', value: r.text }], ...(r.images ? { images: r.images } : {}), ...(error ? { toolResultError: error } : {}) };
	}

	/** CI-188: a file / command tool call of Agent Central, with its folders (the focused workspace too). CI-189: components too. */
	private async runCentralCodingTool(toolId: string, args: Record<string, unknown>, token: CancellationToken, ask?: ICentralAsk, allowOnce?: readonly string[], sessionId = ask?.sessionId, caller?: ICentralCaller): Promise<IToolResult & Pick<ICodingToolRun, 'images'>> {
		const service = this.instantiationService.invokeFunction(a => a.get(ICodingToolsService));
		// CI-202 (ANYAG-0873): a call refused for a missing permission or folder asks the user in the chat and, on Allow,
		// runs again (the answer goes on without a new message); the user's click is the only approval
		// CI-216: a change in a project, a high-risk command, a protected location and a read outside the project ask too
		const key = ask ? `central:${ask.sessionId}` : '';
		const limit = await this.centralLimit(token, ask, sessionId);
		let offered: Promise<void> | undefined;
		const offerAccess = async (entries: readonly string[], note?: string, level?: 'read' | 'change') => {
			const chat = ask!.sessionId;
			const workspace = this.answerWorkspaceCode(chat);
			ask!.onLeftOut?.(registerLeftOut({
				entries, who: 'Agent Central', ...(note ? { note } : {}), ...(level ? { level } : {}), ...(workspace ? { workspace } : {}),
				project: (await this.centralCodingContext(chat)).allowedFolders.find(f => typeof args.cwd === 'string' ? args.cwd.startsWith(f) : true),
				rerun: once => this.rerunWithAccess(chat, toolId, args, once, ask!.ranAgain, caller?.judge)
			}));
		};
		const runIt = (): Promise<Partial<ICodingToolRun> & IAskingRun> => runAskingPermission({
			tool: toolId, args,
			// CI-217: a call the user ran again after opening access: those entries allowed for it
			// (no request view: no 10 s card either)
			context: async () => {
				// CI-251: what a command changes is seen from the files and git (the files read in this chat are compared)
				const watched = toolId === RUN_COMMAND_TOOL ? { watchedFiles: [...(sessionId ? this.copyReadFiles.get(sessionId) ?? [] : [])].slice(-WATCHED_FILES_MAX) } : {};
				const ctx = { ...(await this.centralCodingContext(sessionId)), ...watched, limit, ...(caller ? { reader: caller.reader } : {}), ...(ask ? {} : { protectedWaitMs: 0 }) };
				return allowOnce?.length ? { ...ctx, approvedProtected: [...(ctx.approvedProtected ?? []), ...allowOnce] } : ctx;
			},
			run: ctx => service.run(toolId, args, ctx, token),
			parse: parseAccessRefusal,
			special: async result => ask ? requestForAsk(result as Partial<ICodingToolRun> & { text: string }, {
				id: generateUuid(), key, asker: 'central', who: 'Agent Central', tool: toolId, args, why: ask.why,
				folder: missing => service.suggestFolder(missing),
				// CI-246: also after "Don't ask again in this chat" (that is about items left out only)
				protectedWaitMs: this.protectedWaitMs()
			}) : undefined,
			request: async refusal => ask ? buildPermissionRequest({
				id: generateUuid(), key, asker: 'central', who: 'Agent Central', refusal, tool: toolId, args, why: ask.why,
				folders: await foldersToOffer(refusal, folder => service.suggestFolder(folder))
			}) : undefined,
			ask: request => this.askWithCountdown(ask!, request, token),
			confirm: (request, a) => service.confirmAnswer(request, a, 'Agent Central'),
			persist: async (request, a) => {
				if (!(await service.applySharedAnswer(request, a))) {
					await service.applyCentralAnswer(request, a);
				}
			},
			onAnswer: (request, a) => {
				if (request.kind === 'protected' || a.marks?.length) {
					ask?.onProtected?.();
				}
				if (request.kind === 'wait') {
					// CI-217: the 10 s card leaves no line in the answer (the AI is not told about it)
					if (a.noWaitAgain && ask) {
						this.noWaitChats.add(ask.sessionId);
					}
					return;
				}
				ask?.onToken(`>\n> **Permission:** ${permissionNoteText(request, a)}${webAnsweredRequests.suffix(request.id)}\n`);
				if (request.outside && isAllowAnswer(a)) {
					ask?.onOutside?.(request, a.alone);
				}
				if (request.kind === 'protected' && a.answer === 'timeout' && request.hit) {
					// CI-284: "Allow access…" stays there for it
					offered = offerAccess([request.hit.entry], 'Not allowed (nobody answered): something in a protected location.', request.hit.access);
				}
			}
		});
		// AI-07: other tasks of the answer may read and change files at the same time
		const shared = caller?.files;
		const worker = caller?.worker ?? '';
		const path = typeof args.path === 'string' ? args.path : undefined;
		const files = filesChangedBy(toolId, args);
		const readFrom = shared?.now;
		const own = shared?.start(worker, mayWriteFiles(toolId, args));
		let r: Partial<ICodingToolRun> & IAskingRun;
		try {
			const turn = shared && files ? await shared.change(worker, files, changesWholeFile(toolId), runIt, token) : await runIt();
			const { refused } = turn as { readonly refused?: string };
			if (refused !== undefined) {
				ask?.onNotRun?.(notRunOfRefused(refused));
				return { content: [{ kind: 'text', value: JSON.stringify({ success: false, error: refused }) }], toolResultError: refused };
			}
			const ran = turn as Partial<ICodingToolRun> & IAskingRun;
			r = ran.commandFiles && own ? { ...ran, commandFiles: ran.commandFiles.filter(f => own.own([f.path]).length) } : ran;
			shared?.noteChanged(worker, [...(r.commandFiles ?? []).filter(f => f.before !== f.after), ...writtenBy(r)].map(f => f.path));
			shared?.noteBackground(worker, args, r.text ?? '');
		} finally {
			own?.end();
		}
		if (toolId === READ_FILE_TOOL && !r.isError && path !== undefined) {
			shared?.noteRead(worker, path, readFrom);
		}
		if (r.note) {
			ask?.onNote?.(r.note);
		}
		ask?.onNotRun?.(r.notRun);
		if (!r.isError) {
			const changedFiles = [...writtenBy(r), ...(r.commandFiles ?? [])].filter(f => f.before !== f.after).map(f => f.path);
			const overwritten = (r.commandFiles ?? []).filter(f => f.before !== undefined && f.before !== f.after).map(f => f.path);
			ask?.onMade?.({ ...(changedFiles.length ? { changedFiles } : {}), ...(overwritten.length ? own?.met(r.beside).length ? { overwrittenBeside: overwritten } : { overwritten } : {}), ...(r.gone ? { gone: r.gone } : {}), ...(r.commits?.length ? { commits: r.commits } : {}), ...(r.command && r.command.exitCode !== 0 ? { commandFailed: true as const } : {}) });
		}
		await offered;
		if (r.leftOut?.length && ask) {
			// CI-217: protected items were left out: the step offers the user "Allow access…" and "Run again"
			await offerAccess(r.leftOut);
		}
		let error: string | undefined;
		if (r.isError) {
			try { error = String(JSON.parse(r.text).error ?? 'The tool failed.'); } catch { error = 'The tool failed.'; }
		}
		return { content: [{ kind: 'text', value: r.text }], ...(error ? { toolResultError: error } : {}), ...(r.images ? { images: r.images } : {}) };
	}

	/** CI-217: calls of ended answers the user ran again after opening access, per chat: they reach the AI as normal tool results. */
	private readonly toolExchanges = new Map<string, IAgentToolExchange[]>();
	/** CI-217: the chats whose answer is running now; CI-264: what it knows of protected locations. */
	private readonly runningAnswers = new Map<string, Pick<ICentralCaller, 'judge' | 'protection'> | undefined>();

	private keepToolExchanges(sessionId: string, exchanges: readonly IAgentToolExchange[]): void {
		this.toolExchanges.set(sessionId, [...(this.toolExchanges.get(sessionId) ?? []), ...exchanges]);
	}

	/**
	 * CI-217: runs a call again with the access the user just opened. The AI gets the new result as a normal tool call
	 * with its result: in the next step of the running answer, or, when the answer has ended, in a short follow-up.
	 */
	private async rerunWithAccess(sessionId: string, toolId: string, args: Record<string, unknown>, once: readonly string[], ranAgain?: (exchange: IAgentToolExchange) => boolean, judge?: ICentralCaller['judge']): Promise<string> {
		const again = await this.runCentralCodingTool(toolId, args, CancellationToken.None, undefined, once, sessionId);
		const text = again.content?.map(c => c.kind === 'text' ? c.value : '').join('') ?? '';
		const call: IRunLogCall = { tool: toolId, args, result: text, protected: true };
		await judge?.(call);
		// (another answer of the chat may run by now: it gets the result, and has to know it too)
		const running = this.runningAnswers.get(sessionId)?.judge;
		if (running !== judge) {
			await running?.(call);
		}
		const exchange: IAgentToolExchange = { name: toolId, args, text, protected: true, ...(again.toolResultError ? { isError: true } : {}) };
		const taken = !!ranAgain?.(exchange);
		if (!taken) {
			this.keepToolExchanges(sessionId, [exchange]);
		}
		if (taken || this.runningAnswers.has(sessionId)) {
			return 'Ran again. The AI gets the new result in its next step.';
		}
		if (this.inputField && !this.isStreaming && !this.isSending && !this.hasDraft) {
			this.fillInput('Go on with the result of the call I ran again.');
			void this.sendMessage();
			return 'Ran again. The AI goes on with the new result.';
		}
		return 'Ran again. The AI gets the new result with your next message.';
	}

	/**
	 * CI-140: one Agent Central answer through the shared agent loop (contrib/aiAgent): the same five providers and
	 * fallbacks as before, at most 5 model calls, every Agent Central tool (AnyAgent Web: the read tools only); each tool
	 * call is shown in the AI bubble by {@link _runChatToolCall}. Throws the provider's error (never with the API key).
	 */
	private async executeLlmStreamRequest(options: {
		providerId: string;
		modelId: string;
		prompt: string;
		apiKey: string;
		customUrl?: string;
		/** CI-193: the key of the model (its Fast model does the look-ups when the model is chosen automatically) */
		credential?: IAgentCredential;
		/** CI-212: the model's key runs on the user's own server (no limit); default: from `credential` */
		ownServer?: boolean;
		/** CI-161: the chat being answered (a memory written in it gets this chat as source) */
		chatSessionId?: string;
		cancellationTokenSource: CancellationTokenSource;
		/** Gets the whole text of the answer after every change. */
		onText: (text: string) => void;
		/** ANYAG-0573: a conversation from AnyAgent Web (read tools only, no ticket focus of this window) */
		web?: boolean;
		/** CI-146: the earlier turns of this conversation (see buildAgentCentralHistory) */
		history?: readonly IAgentHistoryMessage[];
		/** CI-162: filled with the memory writes and found chats of this answer */
		extras?: IAnswerExtras;
		/** UI-145: images sent with the prompt */
		images?: readonly IAgentImage[];
		/** UI-145: called when the model refused the images (the message was sent without them) */
		onImagesRefused?: () => void;
		/** UI-154: gets every loop event (the live status line and step rows) */
		progress?: AgentCentralProgress;
		/** UI-154: called after the progress changed */
		onProgress?: () => void;
		/** UI-196: the chat's Thinking level (default Standard) */
		thinking?: AgentCentralThinking;
		/** CI-339: the user talks: what he said since the last time (taken once). The answer is then made without a plan, so that it begins at once and can turn. */
		takeSpoken?: () => string[];
	}): Promise<AgentStopReason> {
		// CI-210
		const skills = await this.chatSkills(options.chatSessionId, options.extras?.userWords ?? options.prompt);
		// CI-217: this chat's answer runs (a call the user runs again goes to it as a tool result)
		const runningId = options.chatSessionId;
		if (runningId && skills) {
			this.answerSkills.set(runningId, skills);
		}
		if (runningId) {
			this.runningAnswers.set(runningId, undefined);
			void this.ownWorkOf(runningId)?.push.start();
			try {
				this.instantiationService.invokeFunction(a => a.get(ICodingToolsService)).newLimitAnswer(`central:${runningId}`);
			} catch { /* no files and commands here */ }
		}
		try {
			return await this.executeLlmStreamRequestInner(options, skills);
		} finally {
			// (a stopped answer may end after the next one began)
			if (runningId && this.answerSkills.get(runningId) === skills) {
				this.answerSkills.delete(runningId);
			}
			// DEMOW-0159: the material of a finished answer goes with it (the next question reads the card again)
			if (runningId) {
				this.answerMaterial.delete(runningId);
			}
			if (runningId) {
				this.runningAnswers.delete(runningId);
				void this.webPages()?.end(`central:${runningId}`, options.takeSpoken ? 60_000 : 0);
			}
		}
	}

	private async executeLlmStreamRequestInner(options: Parameters<CenteredChatWidget['executeLlmStreamRequest']>[0], skills?: ISkillSet): Promise<AgentStopReason> {
		const { providerId, modelId, prompt, apiKey, customUrl, cancellationTokenSource } = options;
		// DEMOW-0159: a PDF of a Reader card whose pages hold only pictures has no text to read: the user is told in one
		// plain sentence instead of the answer pretending to have read it (the AI is told the same thing in its prompt)
		const material = await this.readerMaterialFor(options.chatSessionId);
		// DEMOW-0162: the sentence goes at the start of the answer, once per chat session (the second question of a
		// session does not get it again) and only when the model really answers: a model that cannot be reached leaves
		// no sentence in the answer block. It is written with the first text the model writes; the skill lines of
		// askForSkills (shown before the model is called) reach the chat but are not the answer's first words.
		const notice = material?.notice;
		const noticeSession = options.chatSessionId;
		let noticePending = !!notice && !(noticeSession !== undefined && this.materialNoticeShown.get(noticeSession)?.has(notice));
		// true while askForSkills writes its lines (they are shown, but they are not the model's answer)
		let writingSkillLines = false;
		// UI-185: the text shown so far (whether the answer has words after its last tool call)
		const shown = new AgentCentralAnswerText(text => {
			if (notice && noticePending && !writingSkillLines) {
				// the first text the model writes: it answered, so the sentence goes in front of it
				noticePending = false;
				if (noticeSession !== undefined) {
					const notices = this.materialNoticeShown.get(noticeSession) ?? new Set<string>();
					this.materialNoticeShown.set(noticeSession, notices);
					notices.add(notice);
				}
				noticePlace?.write(`${notice}\n\n`); // this writes again through the callback: the newer text reaches the chat
				return; // the text handed here is the one without the sentence: the newer one already went out
			}
			options.onText(text);
		}, options.extras?.fullTexts);
		// the place of the sentence: taken before any tool block or model words, so the sentence stands at the start
		const noticePlace = notice ? shown.place() : undefined;
		// CI-339: Try again in the place of an answer the user had said something to: his sentences stay in the chat
		const saidBefore = (options.extras?.said ?? []).map(s => `${saidBlock(s)}\n\n`).join('');
		if (saidBefore) {
			writingSkillLines = true;
			shown.place().write(saidBefore);
			writingSkillLines = false;
		}
		const web = !!options.web;
		if (options.extras && options.progress) {
			// CI-216 / CI-223: "Waiting for your permission…" while a request of this answer waits
			const progress = options.progress;
			let waits = 0;
			options.extras.onPermissionWait = waiting => { waits += waiting ? 1 : -1; progress.waitingForPermission = waits > 0; options.onProgress?.(); };
		}
		// UI-196: the chat's Thinking level (Quick: a plain chat with a short prompt and no tools)
		const think = thinkingSettings(options.thinking ?? DEFAULT_AGENT_CENTRAL_THINKING);
		if (options.progress) {
			options.progress.level = think.level;
		}
		// CI-188: with files and commands on, an answer reads long results
		const codingOn = think.tools && this.centralCodingTools().includes('anyagent_run_command');
		// CI-212: no limit with a model on the user's own server (no per-token cost)
		// CI-223: the same for a chat sent from AnyAgent Web
		const centralMaxSteps = agentCentralMaxSteps(options.ownServer ?? isOwnServerKey(options.credential), this.centralMaxStepsForTests());
		// CI-218: short descriptions and slim schemas (the full guide of each tool comes from anyagent_tool_help);
		// UI-196: Quick sends no tools at all
		const ownTools = (think.tools ? this.chatToolData() : []).map(slimAgentTool);
		// CI-310: and those of the user's MCP servers (none: everything below is as without them)
		const mcp = think.tools ? await this.centralMcpTools(cancellationTokenSource.token) : undefined;
		// CI-322: a web page in AnyAgent; its tools are sent from the start when this chat has one or one is on the screen
		const webPages = think.tools ? this.webPages() : undefined;
		// CI-344: the page the user looks at goes with his message, and the AI works in that tab
		const pageNow = !web && webPages && options.chatSessionId ? webPages.lookAtFront(`central:${options.chatSessionId}`) : undefined;
		// CI-352: and what else is open and plays, also behind a page or a ticket in front
		const openPages = !web && webPages && options.chatSessionId ? await webPages.openPages(`central:${options.chatSessionId}`) : '';
		// (also for the step that says what he wants: "stop the video" is no job in the workspace)
		const webNow = [pageNow && webPageNowLine(pageNow), openPages].filter(Boolean).join('\n');
		const webAtStart = !!webPages && (/PLAYS WITH SOUND/.test(openPages) || webPages.hasPage(`central:${options.chatSessionId}`) || (!web && webPages.isPageOnScreen()));
		// CI-341: he talks and a web page is open: the shortest way (little thinking, a short prompt, no second look at the answer)
		const talksOnPage = !!options.takeSpoken && webAtStart && !skills && !material;
		const webToolsAtStart = webAtStart || (!!webPages && !!options.takeSpoken);
		let systemPrompt = think.fullSystemPrompt && !talksOnPage ? await this.getDynamicSystemPrompt(web, options.chatSessionId) : '';
		// CI-210: the skills picked for this chat, and the tool that reads them
		const asks = new AskQueue();
		if (skills) {
			// DEMOW-0162: the skill lines are shown before the model is called; they must not take the notice's place
			// as the first words of the answer (a model that then cannot be reached leaves no notice in the block)
			writingSkillLines = true;
			try {
				await this.askForSkills(skills, options, asks, shown, think.tools);
			} finally {
				writingSkillLines = false;
			}
		}
		// DEMOW-0159: a material adds its one tool (search the whole file, read the pages it names); no material, no tool
		const allTools = [...ownTools, ...(material ? [{ ...READER_MATERIAL_TOOL_DEF, group: 'core' }] : []), ...(skills?.folders.length && think.tools ? [{ ...READ_SKILL_TOOL_DEF, group: 'core' }] : []), ...mcp?.tools.map(t => t.tool) ?? [], ...webPages ? webToolDefs(webPages.inChrome) : []];
		// CI-218: the tool groups this answer sends (the focus, the settings, the groups this chat asked for or used); not
		// for Quick (no tools, so no anyagent_tool_help either)
		const chatSession = options.chatSessionId ? this.sessions.find(s => s.id === options.chatSessionId) : undefined;
		const rememberGroups = (groups: readonly string[]) => {
			if (chatSession && groups.some(g => !chatSession.toolGroups?.includes(g))) {
				chatSession.toolGroups = [...new Set([...(chatSession.toolGroups ?? []), ...groups])];
			}
		};
		// CI-223: a chat from AnyAgent Web too (without this window's tab focus)
		const toolGroups = !think.tools ? undefined : { sent: talksOnPage ? [WEB_GROUP] : [...this.centralToolGroupsNow(chatSession?.toolGroups, web), ...mcp?.groupsAtStart(chatSession?.toolGroups) ?? [], ...webToolsAtStart ? [WEB_GROUP] : []], onAdded: rememberGroups };
		// CI-193: which model does what in this answer; anyagent_explore (a helper on the Fast model) only when the model
		// is chosen automatically, the key has a Fast model and Agent Central may read files (never in AnyAgent Web)
		const mainProvider = chatLoopProvider(providerId, modelId, apiKey, customUrl);
		const routing = options.credential ? agentRoutingFor(mainProvider, options.credential, isAutoModelOn(this.storageService), this.agentCredentialService.getDefaultModel(), inputPriceReader(this.storageService)) : undefined;
		if (options.extras) {
			options.extras.wordsProvider = routing?.providerFor('agent.requestWords') ?? mainProvider;
		}
		// CI-264: what the answer got from protected locations: its calls are marked, and what is saved or sent does not repeat it
		let access: ICodingToolContext | undefined;
		const coding = this.instantiationService.invokeFunction(a => a.get(ICodingToolsService));
		const permissions = this.instantiationService.invokeFunction(a => a.get(IAgentPermissionsService));
		const protection = new AnswerProtection({ permissions, fileService: this.fileService, context: () => access, mayShowProtected: (tool, args, ctx) => coding.mayShowProtected(tool, args, ctx) });
		const judge: ICentralCaller['judge'] = async call => {
			access = await this.centralCodingContext(options.chatSessionId);
			return protection.judge(call);
		};
		if (options.chatSessionId) {
			this.runningAnswers.set(options.chatSessionId, { judge, protection });
		}
		let exploreFolders: readonly string[] = [];
		if (routing?.active && allTools.some(t => t.name === EXPLORE_TOOL)) {
			try { exploreFolders = (await this.centralCodingContext(options.chatSessionId)).allowedFolders; } catch { /* no folders */ }
		}
		const explore: ICentralAnswerHost['explore'] = routing && think.tools ? {
			transport: this.modelRequests,
			routing,
			tools: allTools,
			allowedFolders: exploreFolders,
			runRead: (toolId, args, t) => isCodingTool(toolId) ? this.runCentralCodingTool(toolId, args, t) : this.readUnasked(generateUuid(), toolId, args, t, options.chatSessionId),
			judge,
			repeats: text => protection.repeats(text),
			onHelperStep: (model, what, failed, ms) => { options.progress?.addHelperRow(model, what, failed, ms); options.onProgress?.(); }
		} : undefined;
		const canExplore = !!explore && !talksOnPage && centralExploreAvailable(explore);
		// CI-343: a sentence that was not understood must not end in a command or a file
		const tools = allTools.filter(t => (t.name !== EXPLORE_TOOL || canExplore) && !(talksOnPage && isCodingTool(t.name)));
		// CI-215 (ANYAG-0926): the model knows which model and key answer (with automatic choice: the main model)
		const identity = modelIdentityLine({ model: modelId, keyName: options.credential?.name, providerId, ownServer: options.ownServer ?? isOwnServerKey(options.credential), auto: !!routing?.active });
		// UI-187 (ANYAG-0915): the language of the user's newest message: every message AnyAgent adds names it
		const userText = options.extras?.userWords ?? prompt;
		const languageText = options.takeSpoken ? spokenLanguageText(userText, (options.history ?? []).filter(m => m.role === 'user').map(m => m.text)) : userText;
		const languageRule = answerLanguageRule(languageText);
		const language = answerLanguageOf(languageText);
		// UI-196: what the level decides: Quick has only the short prompt (who answers, AnyAgent's assistant, the language,
		// "Standard can look it up") and no tools; Standard / Deep the whole prompt with the identity line (CI-215)
		const levelParts = centralRequestParts(think.level, { fullSystemPrompt: systemPrompt, identity, languageRule, tools, request: userText, context: [intentContextOf(options.history), webNow].filter(Boolean).join('\n\n') || undefined });
		// CI-341: while he talks the model thinks as little as it can, whatever the chat's Thinking says
		const parts = options.takeSpoken && think.tools ? { ...levelParts, effort: thinkingSettings('quick').effort, ...(talksOnPage ? { systemPrompt: talkOnPagePrompt(identity, languageRule, webPromptBlock(true, webPages?.inChrome), pageNow ?? webPages!.pageName(`central:${options.chatSessionId}`), openPages), answerChecks: false } : {}) } : levelParts;
		systemPrompt = parts.systemPrompt;
		const claimGuard = options.extras?.claimGuard ?? new AgentCentralClaimGuard();
		// CI-205: the reference check of the AI Agent card (CI-201): the answer's paths and code names are looked up in the
		// project maps of Agent Central's folders (no model call); wrong ones go back to the AI (at most twice). CI-223: also on the web.
		let refFolders: readonly string[] = [];
		const userNotes: string[] = [];
		const modelCards: IToolModelCards[] = [];
		// AI-07: the tasks of an answer ask one after the other, and know what another one changed
		const files = new SharedFiles(() => access?.allowedFolders[0]);
		const answerKey = generateUuid();
		// AI-07: what belongs to one conversation with the model is in agentCentralConversation.ts
		const answer = new AgentCentralAnswer({
			shown,
			claimGuard,
			progress: options.progress,
			onProgress: options.onProgress,
			extras: options.extras,
			maxSteps: centralMaxSteps,
			shortened: codingOn ? AGENT_CODING_COMPACTION : undefined,
			languageRule,
			explore,
			// UI-196: no answer checks in Quick
			references: !parts.answerChecks ? undefined : {
				lookUp: async query => {
					const service = this.instantiationService.invokeFunction(a => a.get(ICodingToolsService));
					const ctx = await this.centralCodingContext(options.chatSessionId);
					refFolders = ctx.allowedFolders;
					return service.checkReferences(ctx, query);
				},
				folders: () => refFolders,
				ignore: [...allTools.map(t => t.name), ...codeWordsOf([prompt, ...(options.history ?? []).filter(m => m.role === 'user').map(m => m.text)].join('\n'))]
			},
			runTool: (call, token, block, outcome, name, conversation) => {
				// CI-218: a tool used in this chat keeps its group sent in the chat's next answers
				const mcpGroup = mcp?.find(call.name)?.tool.group;
				rememberGroups(mcpGroup ? [mcpGroup] : isWebTool(call.name) ? [] : groupsOfTools([call.name]));
				// (the ids of the model's calls are its own: a call of another chat, or of another answer, can have the same one)
				return this._runChatToolCall({ worker: name, reader: `${answerKey}/${conversation}`, files, asks, judge, protection, ...(mcp ? { mcp } : {}), ...(skills ? { skills } : {}) }, generateUuid(), call.name, call.args, token, block, web, options.chatSessionId, options.extras, (notes, cards) => { userNotes.push(...notes); if (cards) { modelCards.push(cards); } }, outcome);
			},
			// CI-217: calls the user ran again after opening access reach the AI as normal tool results
			keepToolExchanges: exchanges => {
				if (options.chatSessionId) {
					this.keepToolExchanges(options.chatSessionId, exchanges);
				}
			},
			takeToolExchanges: () => {
				const sid = options.chatSessionId;
				const q = sid ? this.toolExchanges.get(sid) ?? [] : [];
				if (sid) {
					this.toolExchanges.delete(sid);
				}
				return q;
			},
			onImagesRefused: options.onImagesRefused
		});
		if (canExplore) {
			systemPrompt += `\n\n${EXPLORE_GUIDANCE}`;
		}
		if (mcp?.prompt && !talksOnPage) {
			systemPrompt += `\n\n${mcp.prompt}`;
		}
		if (webPages && !talksOnPage) {
			systemPrompt += `\n\n${webPromptBlock(webToolsAtStart, webPages?.inChrome)}${pageNow ? `\n${webPageNowLine(pageNow)}` : ''}${openPages && webToolsAtStart ? `\n${openPages}` : ''}`;
		}
		if (skills?.prompt) {
			systemPrompt += `\n\n${skills.prompt}`;
		}
		// DEMOW-0159: what the Reader card shows now (the file, the page being read and the pages around it) and the rules
		// that go with it (name the page used, search the rest of the file, say when the file holds nothing about it)
		if (material) {
			systemPrompt += `\n\n${readerMaterialSystemPrompt(material.label, material.promptText)}`;
		}
		const loop: ICentralJobDeps['loop'] = {
			systemPrompt,
			// CI-193: several explore calls of one step run at the same time
			...(canExplore ? { parallelTools: [EXPLORE_TOOL], maxParallel: EXPLORE_MAX_PARALLEL } : {}),
			userImages: options.images,
			history: options.history,
			tools: parts.tools,
			...(toolGroups && parts.tools.length ? { toolGroups } : {}),
			// UI-212: a model that cannot be reached is tried again for a short while
			reach: CHAT_REACH,
			// UI-196: the thinking of the chosen level (the model's lowest, middle or highest level; nothing for a model whose levels are not known)
			effort: parts.effort,
			// UI-187: the wrap-up, tools-off and nudge messages name the answer language
			languageRule,
			// UI-185: close to the step limit the model is told to stop reading and answer (the AI Agent card's CI-191 wrap-up)
			longRun: centralLongRun(),
			// CI-188: long coding answers: older large tool results are shortened, the newest stay full
			...(codingOn ? { compactOlderToolResults: AGENT_CODING_COMPACTION } : {})
		};
		// AI-07: Standard and Deep: the agent engine does the work. The way before it stays for Quick, and for comparing both
		// on real work (test builds only).
		const oneLoop = think.plan === 'none' || !!options.takeSpoken || (!!processEnv['VSCODE_DEV'] && processEnv[ANYAGENT_AUTOTEST_AGENT_ENGINE_ENV] === 'old');
		// AI-07: what the model gets before its first step (Run again, Try again)
		const waiting = () => options.chatSessionId ? this.toolExchanges.get(options.chatSessionId) ?? [] : [];
		// CI-339: what the user said while this answer is made
		const added: string[] = [];
		const inOneLoop = async () => {
			const worker = answer.makeWorker('', 'executor');
			if (think.tools || waiting().length) {
				access = await this.centralCodingContext(options.chatSessionId);
				await protection.setOwnWords([prompt]);
				await protection.judgeAll(waiting());
			}
			const onToken = (t: string) => worker.write(t);
			// CI-196: the answer is judged by meaning (it replaced the CI-172 / CI-173 word lists); at most twice back to work
			let checkSentBack = 0;
			// UI-187: at most one correction round per answer, and only for a claim quoted from the answer itself
			let correctionsSent = 0;
			// CI-339
			const earlier = new EarlierAnswers();
			// CI-345: the steps on the page since he spoke last, and whether the AI was told that it did none
			let pageSteps = 0, toldNothingDone = false;
			const takeUserMessages = options.takeSpoken && ((answer?: string) => {
				const texts = options.takeSpoken!();
				let went = '';
				if (texts.length) {
					pageSteps = 0;
					toldNothingDone = false;
					earlier.add(answer);
					// CI-344: he can have gone to another page while the AI worked
					const before = webPages?.pageName(`central:${options.chatSessionId}`), now = webPages?.lookAtFront(`central:${options.chatSessionId}`);
					went = now && now !== before ? `\n${webPageNowLine(now)}` : '';
				}
				return texts.map(text => {
					const said: ISaidWhileWorking = { text, time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) };
					added.push(text);
					options.extras?.said?.push(said);
					shown.place().write(`\n\n${saidBlock(said)}\n\n`);
					return saidWhileWorking(text) + went;
				});
			});
			const checkAnswer = async (text: string, budget: IAgentToolBudget, token: CancellationToken): Promise<IAgentAnswerReply> => {
				if (!text.trim() || token.isCancellationRequested) {
					return {};
				}
				const run = await runCompletionCheck(this.modelRequests, routing?.providerFor('agent.check') ?? mainProvider, { goal: withAddedWords(prompt, added), rules: centralCheckContext(options.history), answer: text, did: claimGuard.didList(), ...(language ? { language } : {}) }, token);
				const confirmed = run.verdict ? confirmFalseClaim(run.verdict, text, claimGuard.changeCalls()) : undefined;
				const verdict = confirmed?.verdict;
				options.progress?.addCheckRow(run.model, `${completionStepText(verdict, run.error).split('\n')[0]}${confirmed?.ignored ? ` (${FALSE_CLAIM_IGNORED})` : ''}`, !!run.error, run.durationMs);
				options.onProgress?.();
				const subUsage = run.usage ? { subUsage: { [run.model]: run.usage } } : {};
				if (verdict?.falseClaim) {
					// UI-186 (ANYAG-0905): the answer says a change was made that failed or was never made: a correction line.
					// UI-187: only a sentence really in the answer (confirmFalseClaim), and the AI is asked to correct it once
					// CI-251: a sentence that can be neither confirmed nor ruled out: asked once, then "could not check"
					const unsure = !!confirmed?.unsure;
					const asks = correctionsSent < FALSE_CLAIM_CORRECTIONS && (budget.stepsLeft === undefined || budget.stepsLeft >= 1);
					if (!(unsure && asks)) {
						claimGuard.addCorrection(verdict.falseClaim, unsure);
					}
					if (asks) {
						correctionsSent++;
						earlier.drop(t => quoteInAnswer(verdict.falseClaim!, t));
						onToken(`\n\n${centralCheckGoesOnLine(verdict, unsure)}\n\n`);
						return unsure ? { retry: unsureClaimMessage(verdict.falseClaim, languageRule), ...subUsage } : { retry: completionContinueMessage(verdict, true, languageRule), ...subUsage, falseClaim: verdict.falseClaim };
					}
					if (unsure) {
						return subUsage;
					}
					onToken(`\n\n${centralCheckMissingLine(verdict)}`);
					return { ...subUsage, falseClaim: verdict.falseClaim };
				}
				if (!verdict || verdict.done) {
					return subUsage;
				}
				if (checkSentBack < COMPLETION_RECHECKS && (budget.stepsLeft === undefined || budget.stepsLeft >= 1)) {
					checkSentBack++;
					onToken(`\n\n${centralCheckGoesOnLine(verdict)}\n\n`);
					return { retry: completionContinueMessage(verdict, true, languageRule), ...subUsage };
				}
				onToken(`\n\n${centralCheckMissingLine(verdict)}`);
				return subUsage;
			};
			const result = await runAgentLoop(this.modelRequests, {
				...loop,
				provider: mainProvider,
				userMessage: prompt,
				maxSteps: centralMaxSteps,
				// UI-188: the items asked for and their order first; every tool call says its item, why and the last verdict
				// UI-196: Quick has no plan; Standard asks only Reason + Expected (a one-item plan has no gate); Deep the 7 parts
				...(parts.intent && !options.takeSpoken ? { intent: parts.intent } : {})
			}, {
				invokeTool: !talksOnPage ? worker.invokeTool : (call, ...rest) => {
					if (call.name !== WEB_READ_TOOL && call.name !== TOOL_HELP_TOOL) {
						pageSteps++;
					}
					return worker.invokeTool(call, ...rest);
				},
				// CI-172: an answer with a typed tool record (structural) is sent back once; CI-196: then the check by meaning
				// UI-196: Quick has no answer checks
				onAnswer: talksOnPage ? async () => {
					if (pageSteps || toldNothingDone) {
						if (!pageSteps) {
							onToken(`\n\n*${NOTHING_DONE_TEXT}*`);
						}
						return {};
					}
					toldNothingDone = true;
					worker.onAnswerSentBack();
					return { retry: NOTHING_DONE_YET };
				} : !parts.answerChecks ? undefined : async (last, budget, token) => {
					const text = earlier.with(last);
					const nudge = claimGuard.onAnswer(text);
					if (nudge) {
						earlier.drop(t => !!claimGuard.check(t));
						onToken(`\n\n${FAKE_CLAIM_NUDGE_SHOWN}\n\n`);
						return nudge;
					}
					const wrong = await worker.checkText(text, token, budget);
					return wrong ? { retry: wrong, backToTools: true } : checkAnswer(text, budget, token);
				},
				// CI-247: the calls only repeat what the AI already read: one change of approach, then (UI-187) tools off and it answers
				noProgress: { once: true, ...worker.noProgress },
				takeToolExchanges: worker.takeToolExchanges,
				takeUserMessages,
				// UI-190: the loop asked the AI to fix a wrong change first: its next answer takes the place of this one
				onAnswerSentBack: worker.onAnswerSentBack,
				onEvent: worker.onEvent
			}, cancellationTokenSource.token).finally(() => worker.end());
			return {
				result, onToken,
				// UI-187: stopped while still asking for tools: its last words are not an answer
				unwritten: needsConclusionCall(result.stopReason, shown.text, !!result.stalled) || !!result.endedAskingTools, open: undefined,
				empty: !!result.emptyAnswer
			};
		};
		const asJob = async () => {
			const chatId = options.chatSessionId;
			const now = async (token: CancellationToken) => access = await this.centralSilentContext(chatId, token);
			access = await now(cancellationTokenSource.token);
			const request = userText.trim() || prompt;
			const uri = options.extras && chatId ? centralJobFile(this.chatImagesRoot, chatId, options.extras.answerId) : undefined;
			const file = uri && new CentralJobFile(uri, this.fileService, protection, () => this.sessions.some(s => s.id === chatId), text => console.warn(text));
			const store = new JobStore(generateUuid(), request);
			const job = new CentralAnswerJob(store, async no => file?.callText(no), protection);
			try {
				if (options.extras) {
					options.extras.job = job;
				}
				const { result, unwritten } = await runCentralJob({
					transport: this.modelRequests, provider: mainProvider, answer, loop,
					maxSteps: centralMaxSteps,
					maxWorkers: centralWorkers(this.instantiationService.invokeFunction(a => a.get(IConfigurationService)).getValue<unknown>(CENTRAL_CONCURRENT_TASKS_SETTING)),
					verifyAnswersByReading: think.plan === 'full',
					request, userMessage: prompt,
					alongside: prompt.startsWith(request) ? prompt.slice(request.length) : prompt,
					rules: (await this.instructionFilesPromptBlock(web, chatId)).trim() || undefined,
					context: [centralJobContext(options.history, readIntentTimeline(chatSession?.messages.findLast(m => m.role === 'assistant' && m.id !== options.extras?.answerId)?.intent)), webNow].filter(Boolean).join('\n\n') || undefined,
					language,
					coding, access: now, mayRunCommands: ctx => mayRunCommands(ctx, permissions),
					read: (call, token) => this.readForJob(call, token, chatId),
					shared: files, protection, waiting, file,
					onChange: options.extras?.onIntent,
					onProtected: no => { job.protectedCalls.add(no); }
				}, store, cancellationTokenSource.token);
				return {
					result: { ...result, progress: unwritten?.steps },
					onToken: (t: string) => shown.place().write(t),
					unwritten: !!unwritten, open: unwritten?.open,
					empty: !!result.emptyAnswer || !result.finalText.trim() && !answer.text.trim()
				};
			} finally {
				store.dispose();
			}
		};
		const { result, onToken, unwritten, open, empty } = await (oneLoop ? inOneLoop() : asJob());
		if (result.stopReason === 'error') {
			throw unreachableFrom(result) ?? new Error(result.error || 'The AI model call failed.');
		}
		// UI-185: stopped at the step limit with no words after the last tool call: one call without tools writes the
		// conclusion from what was read (a failed call leaves the step limit line alone, as before)
		const conclusion = unwritten && !cancellationTokenSource.token.isCancellationRequested
			? await this.writeCentralConclusion(mainProvider, withAddedWords(prompt, added), result.progress, options.progress, options.onProgress, cancellationTokenSource.token, languageRule)
			: undefined;
		if (conclusion) {
			onToken(`\n\n${conclusion}`);
			if (options.extras?.intent) {
				// UI-188: the conclusion answers the items that were worked on
				options.extras.intent = answeredByConclusion(options.extras.intent);
				options.extras.onIntent?.();
			}
		}
		if (open) {
			onToken(`\n\n${open}`);
		}
		// UI-187: an answer mostly in another language than the user's gets one rewrite (no tools) into the user's language
		// (a job sends an answer in another language back itself)
		const finalAnswer = conclusion ?? (oneLoop && result.stopReason === 'done' ? result.finalText : undefined);
		const wrongLanguage = think.languageRewrite && finalAnswer && !cancellationTokenSource.token.isCancellationRequested ? answerLanguageMismatch(languageText, finalAnswer) : undefined;
		if (finalAnswer && wrongLanguage) {
			const rewritten = await this.rewriteCentralAnswer(mainProvider, wrongLanguage, userText, finalAnswer, options.progress, options.onProgress, cancellationTokenSource.token);
			if (rewritten) {
				claimGuard.setRewrite(finalAnswer.trim(), rewritten, centralRewriteLine(wrongLanguage));
			}
		}
		// UI-190: a wrong change that was not fixed is said under the answer (never silent)
		const unfixed = options.extras?.intent ? unfixedChangesText(options.extras.intent) : undefined;
		if (unfixed) {
			onToken(`\n\n${unfixed}`);
		}
		if (options.takeSpoken && workNotChecked(claimGuard.changeCalls())) {
			// CI-339: nobody else looks at the work of an answer that is made while the user talks
			onToken(`\n\n*${NOT_CHECKED_TEXT}*`);
		}
		const notesSection = toolNotesSection([...userNotes, modelCardsSentence(modelCards)]);
		if (notesSection) {
			onToken(`\n\n${notesSection}`);
		}
		// CI-216: every read outside the project the user allowed in this answer
		const outsideSummary = outsideReadsSummary(options.extras?.outsideReads ?? []);
		if (outsideSummary) {
			onToken(`\n\n${outsideSummary}`);
		}
		// CI-284: what was decided without the user
		const decidedAlone = decidedAloneSummary(options.extras?.decidedAlone ?? []);
		if (decidedAlone) {
			onToken(`\n\n${decidedAlone}`);
		}
		// CI-322: a message box of a web page that nobody answered
		const closedBox = options.chatSessionId ? await this.webPages()?.closeBoxes(`central:${options.chatSessionId}`) : undefined;
		if (closedBox) {
			onToken(`\n\n${closedBox}`);
		}
		if (result.stopReason === 'max_steps') {
			// CI-146: never stop silently; "continue" goes on (the next message carries this conversation)
			onToken(`\n\n${agentCentralStepLimitMessage(result.steps, answer.isBuilding, !!conclusion, isMostlyChinese(options.extras?.userWords ?? prompt))}`);
		}
		if (empty && !conclusion) {
			// CI-165: the model replied with nothing twice after using tools (it was told once to go on)
			onToken(`\n\n${agentCentralEmptyAnswerMessage()}`);
		}
		return result.stopReason;
	}

	/** AI-07: the folders, the permissions and the limit of now, for the calls a job makes itself: nobody is asked. */
	private async centralSilentContext(chatId: string | undefined, token: CancellationToken): Promise<ICodingToolContext> {
		return {
			...await this.centralCodingContext(chatId), limit: await this.centralLimit(token, undefined, chatId), protectedWaitMs: 0,
			watchedFiles: [...(chatId ? this.copyReadFiles.get(chatId) ?? [] : [])].slice(-WATCHED_FILES_MAX)
		};
	}

	/** CI-210: a file of a picked skill; nothing else can be read with it. */
	private async readSkill(set: ISkillSet | undefined, args: Record<string, unknown>): Promise<IToolResult> {
		const r = await set?.read(args) ?? { text: 'No skill is picked in this chat.', isError: true };
		return { content: [{ kind: 'text', value: r.text }], ...(r.isError ? { toolResultError: r.text } : {}) };
	}

	/** CI-210: the skills of a chat for one answer (undefined: it has none). */
	private async chatSkills(chatId: string | undefined, said: string): Promise<ISkillSet | undefined> {
		const refs = this.pickedSkills(chatId);
		const set = refs.length ? await this.skillsService.prepare(refs, said, { where: 'chat', key: chatId ? skillPlaceOfChat(chatId) : undefined }, rest => this.setPickedSkills(this.sessions.find(x => x.id === chatId), rest)) : undefined;
		if (typeof set === 'string') {
			throw new Error(`The message was not sent: ${set}`);
		}
		return set;
	}

	/** CI-210: before an answer: asks about the picked skills nobody was asked about yet; without an answer it goes on without them. */
	private async askForSkills(skills: ISkillSet, options: Parameters<CenteredChatWidget['executeLlmStreamRequest']>[0], queue: AskQueue, shown: AgentCentralAnswerText, hasTools: boolean): Promise<void> {
		const { extras, chatSessionId } = options;
		const { toAsk } = skills;
		const lines: string[] = [];
		if (toAsk.length) {
			const request = buildSkillRequest({ id: generateUuid(), key: `central:${chatSessionId}`, asker: 'central', who: 'Agent Central', skills: toAsk });
			const a: IPermissionAnswer = extras?.permissionHost && chatSessionId ? await this.askWithCountdown({
				queue, host: extras.permissionHost,
				onWait: waiting => extras.onPermissionWait?.(waiting),
				onAlone: (r, answer) => { const line = decidedAloneLine(r, answer); if (line) { (extras.decidedAlone ??= []).push(line); } }
			}, request, options.cancellationTokenSource.token) : { answer: 'timeout', waitedSec: 0 };
			await skills.decide(skillChoicesOf(toAsk, a));
			if (a.answer === 'cancelled') {
				return;
			}
			lines.push(`**Permission:** ${permissionNoteText(request, a)}${webAnsweredRequests.suffix(request.id)}`);
		}
		if (skills.notUsed) {
			lines.push(skills.notUsed);
		}
		if (!hasTools && skills.needsTools) {
			lines.push('With thinking on Quick, the AI cannot open the other files of a skill or run its scripts. Choose Standard for that.');
		}
		if (lines.length) {
			shown.place().write(`> ${lines.join('\n>\n> ')}\n\n`);
		}
	}

	/** CI-282: nobody is asked here, so a place outside of all workspaces is not read. */
	private async readUnasked(callId: string, toolId: string, args: Record<string, unknown>, token: CancellationToken, chatSessionId?: string): Promise<IToolResult> {
		// DEMOW-0159: a material call reads the file of the Reader card of this chat (no place, nobody is asked);
		// DEMOW-0163: with the chat session of the answer, the call reads the material bound to THAT answer
		if (toolId === READER_MATERIAL_TOOL) {
			return this.runReaderMaterial(chatSessionId, args);
		}
		if (this.isMcpTool(toolId)) {
			return this.runCentralMcpTool(undefined, toolId, args, token, undefined);
		}
		if (isWebTool(toolId)) {
			return this.runCentralWebTool(toolId, args, token, undefined, '');
		}
		const place = await this.centralPlace(toolId, args);
		const no = place.refused ?? (place.folder ? NOT_IN_A_WORKSPACE : undefined);
		return no ? { content: [{ kind: 'text', value: JSON.stringify({ success: false, error: no }) }], toolResultError: no }
			: this.languageModelToolsService.invokeTool({ callId, toolId, parameters: place.args, context: undefined }, async text => Math.ceil(text.length / 4), token);
	}

	/** AI-07: a tool that only reads, for the roles of a job (the plan, a check): with every check of Agent Central, never asking the user, and not shown in the answer. */
	private async readForJob(call: IAgentToolCall, token: CancellationToken, chatId: string | undefined): Promise<IAgentToolOutcome> {
		const memory = MEMORY_TOOL_IDS.includes(call.name) || call.name === CHAT_HISTORY_SEARCH_TOOL_ID ? this.instantiationService.invokeFunction(a => a.get(IAgentMemoryService)) : undefined;
		const callId = generateUuid();
		memory?.setCallContext(callId, { chat: this.memoryChatSource(chatId), ref: chatId ? this.chatMemory.ref(chatId) : undefined });
		try {
			const r: IToolResult & Pick<ICodingToolRun, 'images'> = isCodingTool(call.name) || isComponentTool(call.name) || isProjectMapTool(call.name)
				? await this.runCentralCodingTool(call.name, call.args, token, undefined, undefined, chatId)
				: call.name === READ_SKILL_TOOL ? await this.readSkill(chatId ? this.answerSkills.get(chatId) : undefined, call.args) : await this.readUnasked(callId, call.name, call.args, token, chatId);
			const error = r.toolResultError ? (typeof r.toolResultError === 'string' ? r.toolResultError : 'The tool failed.') : undefined;
			const text = r.content?.map(c => c.kind === 'text' ? c.value : '').join('\n') || (error ? `Error: ${error}` : '');
			// CI-272: an old AI Agent result, or a work log with one, may hold what came from a protected location
			return { text: await this.instantiationService.invokeFunction(a => a.get(IOldRunProtection)).answer(text, call.args), ...(r.images ? { images: r.images } : {}), ...(error || /^\s*\{\s*"success"\s*:\s*false\b/.test(text) ? { isError: true } : {}) };
		} catch (err) {
			return { text: `Tool execution error: ${err instanceof Error ? err.message : String(err)}`, isError: true };
		} finally {
			memory?.setCallContext(callId, undefined);
		}
	}

	/** Dev builds only (automated tests): a low step limit for Agent Central. */
	private centralMaxStepsForTests(): string | undefined {
		try {
			const built = this.instantiationService.invokeFunction(a => a.get(IWorkbenchEnvironmentService).isBuilt);
			return built ? undefined : processEnv[ANYAGENT_AUTOTEST_CENTRAL_MAX_STEPS_ENV];
		} catch {
			return undefined;
		}
	}

	/**
	 * UI-185: the answer stopped at its step limit before it was written: one model call without tools writes it from
	 * what was read (`progress`: the run's steps). Undefined when the call fails or writes nothing (the step limit line
	 * is shown as before). The call is a row in the answer's steps.
	 */
	private async writeCentralConclusion(provider: IAgentLoopProvider, question: string, steps: IAgentLoopProgress | undefined, progress: AgentCentralProgress | undefined, onProgress: (() => void) | undefined, token: CancellationToken, languageRule?: string): Promise<string | undefined> {
		const started = Date.now();
		let text: string | undefined;
		let error: string | undefined;
		try {
			const result = await runAgentLoop(this.modelRequests, {
				provider,
				systemPrompt: CONCLUSION_SYSTEM_PROMPT,
				userMessage: buildConclusionRequest(question, steps, languageRule),
				tools: [],
				effort: 'default',
				maxSteps: 1
			}, { invokeTool: async () => ({ text: 'No tools here.', isError: true }) }, token);
			text = result.stopReason === 'done' ? finalizeConclusion(result.finalText) : undefined;
			error = result.stopReason === 'done' ? (text ? undefined : 'The model wrote nothing.') : (result.error || describeStopReason(result.stopReason, result.error));
		} catch (err) {
			error = err instanceof Error ? err.message : String(err);
		}
		progress?.addConclusionRow(provider.model, error, Date.now() - started);
		onProgress?.();
		return text;
	}

	/**
	 * UI-187: one model call without tools that rewrites `answer` into `lang` (the user's language). Undefined when it
	 * fails or writes nothing (the answer stays as it is). The call is a row in the answer's steps.
	 */
	private async rewriteCentralAnswer(provider: IAgentLoopProvider, lang: AnswerLanguage, question: string, answer: string, progress: AgentCentralProgress | undefined, onProgress: (() => void) | undefined, token: CancellationToken): Promise<string | undefined> {
		const started = Date.now();
		let text: string | undefined;
		let error: string | undefined;
		try {
			const result = await runAgentLoop(this.modelRequests, {
				provider,
				systemPrompt: rewriteSystemPrompt(lang),
				userMessage: rewriteRequest(lang, question, answer),
				tools: [],
				effort: 'default',
				maxSteps: 1
			}, { invokeTool: async () => ({ text: 'No tools here.', isError: true }) }, token);
			text = result.stopReason === 'done' ? finalizeConclusion(result.finalText) : undefined;
			error = result.stopReason === 'done' ? (text ? undefined : 'The model wrote nothing.') : (result.error || describeStopReason(result.stopReason, result.error));
		} catch (err) {
			error = err instanceof Error ? err.message : String(err);
		}
		progress?.addRewriteRow(provider.model, lang, error, Date.now() - started);
		onProgress?.();
		return text;
	}

	/**
	 * CI-146: the earlier turns of a conversation for the model: its messages before the last one (the message being
	 * answered). CI-160: the chat's summary of earlier messages and the newest turns; when the turns after the summary are
	 * too long, the chat's own model (`provider`, the one answering) first writes the new summary, which is saved with the
	 * chat. A failure is saved too (the chat shows it) and the newest turns are sent as before. Nothing extra is called
	 * below the limit.
	 */
	private async historyBefore(sessionId: string | undefined, provider: IAgentLoopProvider, token: CancellationToken, onSummarizing?: () => void, question?: number): Promise<IAgentHistoryMessage[]> {
		const session = this.sessions.find(s => s.id === sessionId);
		if (!session || session.messages.length < 2) {
			return [];
		}
		// UI-212: `question`: the place of the message being answered (Try again); else the last one
		const earlier = session.messages.slice(0, question ?? -1);
		const prepared = await prepareAgentCentralHistory(earlier, session.summary, async (systemPrompt, userMessage, t) => {
			onSummarizing?.();
			const result = await runAgentLoop(this.modelRequests, {
				provider,
				systemPrompt,
				userMessage,
				tools: [],
				effort: 'default',
				maxSteps: 1
			}, { invokeTool: async () => ({ text: 'No tools here.', isError: true }) }, t);
			if (result.stopReason !== 'done') {
				throw new Error(result.error || describeStopReason(result.stopReason, result.error));
			}
			return result.finalText;
		}, token, {}, { failure: session.summaryFailure, now: Date.now() });
		if (prepared.summary) {
			session.summary = prepared.summary;
			session.summaryFailure = undefined;
			this.saveSessions(this.sessions, session.id);
		} else if (prepared.error) {
			// shown before the answer to the message being sent (the next message of the chat)
			session.summaryFailure = { beforeIndex: question !== undefined ? question + 1 : session.messages.length, error: prepared.error, at: Date.now() };
			this.saveSessions(this.sessions, session.id);
		}
		return prepared.history;
	}

	private abortStreaming(): void {
		this.activeCts?.cancel();
	}

	/** The answer can begin so fast that the second click of a double click on Send would hit Stop and end it at once. */
	private get canStop(): boolean {
		return this.isStreaming && Date.now() - this.sentAt >= STOP_SHOWN_AFTER_MS;
	}

	private updateSendButtonState(): void {
		if (!this.sendBtn) { return; }
		this.stopShown.clear();
		this.sendBtn.textContent = '';
		if (this.isSending && !this.canStop) {
			if (this.isStreaming) {
				this.stopShown.value = disposableTimeout(() => this.updateSendButtonState(), STOP_SHOWN_AFTER_MS - (Date.now() - this.sentAt));
			}
			// UI-122: pressed, the request is being prepared: show it is working and take no second click
			this.sendBtn.disabled = true;
			this.sendBtn.classList.remove('is-streaming');
			this.sendBtn.classList.add('disabled', 'is-transcribing');
			this.sendBtn.title = 'Sending...';
			append(this.sendBtn, $('span.codicon.codicon-loading.codicon-modifier-spin'));
		} else if (this.isStreaming) {
			this.sendBtn.disabled = false;
			this.sendBtn.classList.remove('disabled', 'is-transcribing');
			this.sendBtn.classList.add('is-streaming');
			this.sendBtn.title = 'Stop Generating (Click to Abort)';
			append(this.sendBtn, $('span.codicon.codicon-primitive-square'));
		} else if (this.isTranscribing) {
			this.sendBtn.disabled = true;
			this.sendBtn.classList.remove('is-streaming');
			this.sendBtn.classList.add('disabled', 'is-transcribing');
			this.sendBtn.title = 'Transcribing voice input... Please wait';
			append(this.sendBtn, $('span.codicon.codicon-loading.codicon-modifier-spin'));
		} else if (this.isRecording) {
			this.sendBtn.disabled = true;
			this.sendBtn.classList.remove('is-streaming', 'is-transcribing');
			this.sendBtn.classList.add('disabled');
			this.sendBtn.title = 'Recording voice... Finish recording first';
			append(this.sendBtn, $('span.codicon.codicon-arrow-right'));
		} else {
			this.sendBtn.disabled = false;
			this.sendBtn.classList.remove('is-streaming', 'disabled', 'is-transcribing');
			this.sendBtn.title = 'Send Prompt (Enter)';
			append(this.sendBtn, $('span.codicon.codicon-arrow-right'));
		}
	}

	private setStreamingButtonState(isStreaming: boolean): void {
		this.isStreaming = isStreaming;
		this.updateSendButtonState();
		const session = isStreaming ? undefined : this.sessions.find(x => x.id === this.currentSessionId);
		if (session && this.messageBubbles().length === session.messages.length) {
			// UI-265: the answer that was just written is on screen: a change elsewhere does not draw it again
			this.shownMessages = { sessionId: session.id, keys: session.messages.map(msg => this.messageKey(session, msg)), marks: this.marksKey(session) };
		}
	}

	/**
	 * UI-185: an answer's text into `container`: the answer (the text after the last tool call) first, then one text
	 * toggle "Steps (N tool calls)" (the UI-162 fold button look) and under it the steps (the tool blocks with their
	 * parameters, results and errors, and the AI's words between them) in full, folded by default. Nothing is cut or left
	 * out: opened, the steps show exactly what was shown before, and Copy copies the whole answer. `expanded` keeps
	 * whether the steps are open ({@link STEPS_OPEN}) with the open UI-162 blocks. An answer without tool calls is shown
	 * as it is.
	 */
	private renderAnswerText(container: HTMLElement, rawText: string, expanded: Set<number>, said: readonly ISaidWhileWorking[] = []): IDisposable {
		// UI-190: the [eval] block the model ends its answer with is shown in the plan's chain, not in the answer
		const text = stripFinalEval(rawText);
		if (said.length) {
			// CI-339: what the user said meanwhile is a message of his, between what the AI had done and what it did then
			const store = new DisposableStore();
			splitAtSaid(text, said).forEach((part, i) => {
				if (typeof part !== 'string') {
					const mine = append(container, $('.centered-chat-msg-user.centered-chat-said'));
					append(mine, $('span')).textContent = part.text;
					append(mine, $('.centered-chat-msg-time')).textContent = part.time;
				} else if (part) {
					store.add(this.renderAnswerPart(append(container, $('div')), part, expanded, STEPS_OPEN - i));
				}
			});
			return store;
		}
		return this.renderAnswerPart(container, text, expanded, STEPS_OPEN);
	}

	/** `stepsOpen`: the key that keeps whether these steps are open. */
	private renderAnswerPart(container: HTMLElement, text: string, expanded: Set<number>, stepsOpen: number): IDisposable {
		const parts = splitAnswerAndSteps(text);
		const md = (value: string) => {
			const mdString = new MarkdownString(value);
			mdString.isTrusted = true;
			const rendered = renderMarkdown(mdString, { fillInIncompleteTokens: true });
			return rendered;
		};
		if (parts.toolCalls === 0) {
			const rendered = md(fitChatAnswerForDisplay(text));
			container.appendChild(rendered.element);
			return rendered;
		}
		const store = new DisposableStore();
		if (parts.answer) {
			const answer = store.add(md(parts.answer));
			answer.element.classList.add('centered-chat-answer-main');
			container.appendChild(answer.element);
		}
		const btn = append(container, $<HTMLButtonElement>('button.centered-chat-fold-btn.centered-chat-steps-toggle', { type: 'button' }));
		const body = append(container, $('.centered-chat-steps-body'));
		const steps = store.add(md(fitChatAnswerForDisplay(parts.steps)));
		body.appendChild(steps.element);
		const show = () => {
			const open = expanded.has(stepsOpen);
			body.classList.toggle('collapsed', !open);
			btn.textContent = '';
			append(btn, $('span' + ThemeIcon.asCSSSelector(open ? Codicon.chevronDown : Codicon.chevronRight)));
			append(btn, $('span')).textContent = stepsFoldLabel(parts.toolCalls);
			btn.title = open ? 'Hide the tool calls of this answer' : 'Show the tool calls of this answer (parameters, results and errors, in full)';
			btn.setAttribute('aria-expanded', String(open));
		};
		btn.onclick = e => {
			e.stopPropagation();
			if (expanded.has(stepsOpen)) {
				expanded.delete(stepsOpen);
			} else {
				expanded.add(stepsOpen);
			}
			show();
		};
		show();
		return store;
	}

	/**
	 * UI-162: every code / tool block of `container` with more than 10 lines shows its first 10 lines, with a
	 * "Show all N lines" button under it ("Show less" folds it again). `expanded` holds the blocks (by their place in
	 * the answer) the user opened, so they stay open when the answer is drawn again. Only the display is folded: the
	 * block's text is all there, so its Copy button copies everything.
	 */
	private foldLongBlocks(container: HTMLElement, expanded: Set<number>): void {
		// UI-185: numbered in the order of the answer's text (its steps come before its answer, which is shown first), so
		// an opened block stays the same block when the answer text above the steps appears
		const all = findDescendants(container, el => el.tagName === 'PRE') as HTMLElement[];
		const inSteps = (pre: HTMLElement) => !!pre.closest('.centered-chat-steps-body');
		const blocks = [...all.filter(inSteps), ...all.filter(pre => !inSteps(pre))];
		blocks.forEach((pre, index) => {
			const code = findDescendants(pre, el => el.tagName === 'CODE')[0] as HTMLElement | undefined;
			const lines = countBlockLines((code ?? pre).textContent ?? '');
			const next = pre.nextElementSibling;
			const existing = next?.classList.contains('centered-chat-fold-btn') ? next as HTMLButtonElement : undefined;
			if (!shouldFoldBlock(lines)) {
				pre.classList.remove('centered-chat-block-folded');
				existing?.remove();
				return;
			}
			const btn = existing ?? document.createElement('button');
			btn.type = 'button';
			btn.className = 'centered-chat-fold-btn';
			const show = () => {
				const open = expanded.has(index);
				pre.classList.toggle('centered-chat-block-folded', !open);
				btn.textContent = '';
				append(btn, $('span' + ThemeIcon.asCSSSelector(open ? Codicon.chevronUp : Codicon.chevronDown)));
				append(btn, $('span')).textContent = foldButtonLabel(lines, open);
				btn.title = open ? 'Show only the first 10 lines of this block' : 'Show the whole block';
				btn.setAttribute('aria-expanded', String(open));
			};
			btn.onclick = (e) => {
				e.stopPropagation();
				if (expanded.has(index)) {
					expanded.delete(index);
				} else {
					expanded.add(index);
				}
				show();
				// folding a long block moves its button up: keep the button where the user can see it
				btn.scrollIntoView({ block: 'nearest' });
			};
			show();
			if (!existing) {
				pre.insertAdjacentElement('afterend', btn);
			}
		});
	}

	/** UI-167: the folder with the kept images of the chats (one folder per chat, next to the profile's storage). */
	private get chatImagesRoot(): URI {
		// CI-186: one folder per signed-in account (the chats are per account too)
		return URI.joinPath(this.userDataProfileService.currentProfile.globalStorageHome, CHAT_IMAGES_FOLDER_NAME, accountFolderName(this.storageService));
	}

	/**
	 * UI-167: saves the images of a sent message with the chat: the original image, or the smaller copy sent to the
	 * model when the original is over the limit. One record per image (kept, or why not).
	 */
	private async keepSentImages(sessionId: string, attachments: readonly IAttachment[], forModel: ReadonlyMap<IAttachment, IAgentImage>): Promise<IChatImageRecord[]> {
		const toKeep: IChatImageToKeep[] = [];
		for (const att of attachments) {
			if (!att.isImage || att.isAudio) {
				continue;
			}
			await att.reading;
			const data = splitDataUrl(att.content);
			const model = forModel.get(att);
			if (!data && !model) {
				continue;
			}
			const smaller = model ? { mimeType: model.mimeType, data: decodeBase64(model.base64) } : undefined;
			toKeep.push(data
				? { name: att.name, mimeType: att.mimeType || data.mimeType, data: decodeBase64(data.base64), smaller }
				: { name: att.name, mimeType: smaller!.mimeType, data: smaller!.data });
		}
		if (toKeep.length === 0) {
			return [];
		}
		const session = this.sessions.find(s => s.id === sessionId);
		try {
			return await saveChatImages(this.fileService, this.chatImagesRoot, sessionId, toKeep, session?.messages ?? []);
		} catch (err) {
			return toKeep.map(i => ({ name: i.name, size: i.data.byteLength, notKept: `saving it failed. Original error: ${err instanceof Error ? err.message : String(err)}` }));
		}
	}

	/** UI-167: one plain line in the message for each image that was not kept with the chat. */
	private renderImagesNotKept(userMsg: HTMLElement, records: readonly IChatImageRecord[]): void {
		for (const r of records) {
			if (r.notKept) {
				append(userMsg, $('.centered-chat-msg-image-note')).textContent = chatImageNotKeptText(r);
			}
		}
	}

	/** UI-167: the images of a saved message: thumbnails (click to enlarge, UI-163) or a line saying why one is missing. */
	private renderSavedImages(userMsg: HTMLElement, sessionId: string, images: unknown): void {
		for (const record of parseChatImageRecords(images)) {
			const label = append(userMsg, $('div'));
			label.style.fontSize = '9px';
			label.style.opacity = '0.7';
			label.style.marginBottom = '4px';
			label.style.fontWeight = 'bold';
			label.textContent = `Attached: ${record.name}`;
			if (record.notKept || !record.file) {
				append(userMsg, $('.centered-chat-msg-image-note')).textContent = chatImageNotKeptText(record);
				continue;
			}
			const thumb = append(userMsg, $('img.centered-chat-msg-attachment-thumb.centered-chat-msg-saved-image')) as HTMLImageElement;
			thumb.alt = record.name;
			this.makeImageEnlargeable(thumb, record.name, this.messageDisposables, async () => {
				const data = await readChatImage(this.fileService, this.chatImagesRoot, sessionId, record);
				if (!data) {
					throw new Error(chatImageMissingText(record.name));
				}
				return { data, mimeType: record.mimeType || 'image/png' };
			});
			this.chatImageUrl(sessionId, record).then(url => {
				if (url) {
					thumb.src = url;
				} else if (thumb.isConnected) {
					const note = $('.centered-chat-msg-image-note');
					note.textContent = chatImageMissingText(record.name);
					thumb.replaceWith(note);
				}
			});
		}
	}

	/** UI-167: a URL of a kept image (read once from its file, then reused while this Agent Central is open). */
	private chatImageUrl(sessionId: string, record: IChatImageRecord): Promise<string | undefined> {
		const key = `${sessionId}/${record.file}`;
		let url = this.chatImageUrls.get(key);
		if (!url) {
			url = readChatImage(this.fileService, this.chatImagesRoot, sessionId, record).then(data => {
				if (!data) {
					this.chatImageUrls.delete(key);
					return undefined;
				}
				return URL.createObjectURL(new Blob([data.buffer as Uint8Array<ArrayBuffer>], { type: record.mimeType || 'image/png' }));
			});
			this.chatImageUrls.set(key, url);
		}
		return url;
	}

	/** UI-167: frees the image URLs of a chat (all chats when no id is given). */
	private forgetChatImageUrls(sessionId?: string): void {
		for (const [key, url] of [...this.chatImageUrls]) {
			if (!sessionId || key.startsWith(`${sessionId}/`)) {
				this.chatImageUrls.delete(key);
				url.then(u => u && URL.revokeObjectURL(u));
			}
		}
	}

	/** CI-358: the original picture of an attachment. */
	private async attachmentImage(att: IAttachment): Promise<IChatImageData> {
		await att.reading;
		const data = splitDataUrl(att.content);
		if (!data) {
			throw new Error(`${att.name} could not be read.`);
		}
		return { data: decodeBase64(data.base64), mimeType: att.mimeType || data.mimeType };
	}

	/** CI-358: "Save as..." and "Copy image" of a picture; `tell` shows how it went. */
	private imageActions(name: string, read: () => Promise<IChatImageData>, win: Window & typeof globalThis, tell: (text: string, failed: boolean) => void) {
		const run = (work: () => Promise<string | undefined>) => work().then(text => { if (text) { tell(text, false); } }, err => tell(err instanceof Error ? err.message : String(err), true));
		return [
			{ id: 'saveAs', label: 'Save as...', run: () => run(async () => { const file = await this.instantiationService.createInstance(ChatImageSaver).save(name, read); return file && `Saved as ${file.fsPath}`; }) },
			{ id: 'copyImage', label: 'Copy image', run: () => run(async () => { await copyImage(win, read); return 'Image copied'; }) }
		];
	}

	/** UI-163: a thumbnail of an image the user attached: a click (or Enter / Space) shows it large over the window. */
	private makeImageEnlargeable(thumb: HTMLImageElement, name: string, store: DisposableStore, read: () => Promise<IChatImageData>): void {
		thumb.classList.add('centered-chat-enlargeable-image');
		thumb.tabIndex = 0;
		thumb.setAttribute('role', 'button');
		thumb.title = 'Click to enlarge';
		thumb.setAttribute('aria-label', `Enlarge image ${name}`);
		store.add(addDisposableListener(thumb, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			this.openImageViewer(thumb.src, name, thumb, read);
		}));
		// CI-358: the same actions as in the large view
		store.add(addDisposableListener(thumb, 'contextmenu', e => {
			e.preventDefault();
			e.stopPropagation();
			const tell = (text: string, failed: boolean) => failed ? this.notificationService.error(text) : this.showInlineNotice(text);
			this.instantiationService.invokeFunction(a => a.get(IContextMenuService)).showContextMenu({
				getAnchor: () => new StandardMouseEvent(getWindow(thumb), e),
				getActions: () => this.imageActions(name, read, getWindow(thumb), tell).map(a => toAction(a))
			});
		}));
		store.add(addDisposableListener(thumb, 'keydown', (e: KeyboardEvent) => {
			if (e.key === 'Enter' || e.key === ' ') {
				e.preventDefault();
				e.stopPropagation();
				this.openImageViewer(thumb.src, name, thumb, read);
			}
		}));
	}

	/**
	 * UI-163: shows an image over the whole window: scaled down to fit the window, at its own size when it is smaller.
	 * Esc, a click beside the image or the Close button closes it; the focus goes back to the thumbnail.
	 */
	private openImageViewer(src: string, name: string, returnFocus: HTMLElement | undefined, read: () => Promise<IChatImageData>): void {
		this.imageViewer?.close();
		const win = getWindow(returnFocus ?? this.messagesContainer ?? mainWindow.document.body);
		const doc = win.document;
		// in the workbench (its theme colors apply)
		const host = this.layoutService.getContainer(win);
		const overlay = append(host, $('.centered-chat-image-viewer'));
		overlay.setAttribute('role', 'dialog');
		overlay.setAttribute('aria-modal', 'true');
		overlay.setAttribute('aria-label', `Image ${name}`);
		overlay.tabIndex = -1;
		const frame = append(overlay, $('.centered-chat-image-viewer-frame'));
		const img = append(frame, $('img.centered-chat-image-viewer-img')) as HTMLImageElement;
		img.src = src;
		img.alt = name;
		const bar = append(frame, $('.centered-chat-image-viewer-bar'));
		append(bar, $('span.centered-chat-image-viewer-name')).textContent = name;
		const listeners = new DisposableStore();
		// CI-358: how saving or copying went (the line is always there, so the picture never moves)
		const status = append(frame, $('.centered-chat-image-viewer-status', { role: 'status' }));
		const buttons = this.imageActions(name, read, win, text => { status.textContent = text; status.title = text; }).map(action => {
			const button = append(bar, $('button.centered-chat-image-viewer-close')) as HTMLButtonElement;
			button.type = 'button';
			button.textContent = action.label;
			listeners.add(addDisposableListener(button, 'click', e => {
				e.stopPropagation();
				status.textContent = '';
				void action.run();
			}));
			return button;
		});
		const closeBtn = append(bar, $('button.centered-chat-image-viewer-close')) as HTMLButtonElement;
		buttons.push(closeBtn);
		closeBtn.type = 'button';
		closeBtn.title = 'Close (Esc)';
		closeBtn.setAttribute('aria-label', 'Close the enlarged image');
		append(closeBtn, $('span' + ThemeIcon.asCSSSelector(Codicon.close)));
		append(closeBtn, $('span')).textContent = 'Close';

		const close = () => {
			if (this.imageViewer?.element !== overlay) {
				return;
			}
			this.imageViewer = undefined;
			listeners.dispose();
			overlay.remove();
			if (returnFocus?.isConnected) {
				returnFocus.focus();
			}
		};
		listeners.add(addDisposableListener(overlay, 'click', e => {
			e.stopPropagation();
			// a click beside the image (on the backdrop) closes it; a click on the image does not
			if (e.target === overlay || e.target === frame) {
				close();
			}
		}));
		listeners.add(addDisposableListener(closeBtn, 'click', e => {
			e.stopPropagation();
			close();
		}));
		listeners.add(addDisposableListener(doc, 'keydown', (e: KeyboardEvent) => {
			if (e.key === 'Escape') {
				e.preventDefault();
				e.stopPropagation();
				close();
			} else if (e.key === 'Tab') {
				// the focus stays in the viewer
				e.preventDefault();
				const at = buttons.indexOf(doc.activeElement as HTMLButtonElement);
				buttons[at < 0 ? buttons.length - 1 : (at + (e.shiftKey ? buttons.length - 1 : 1)) % buttons.length].focus();
			}
		}, true));
		this.imageViewer = { element: overlay, close };
		this.imageViewerClose.value = toDisposable(close);
		closeBtn.focus();
	}

	/** CI-175: `fullTexts`: a block that shows a shortened text copies its complete original. */
	private injectCopyButtons(container: HTMLElement, fullTexts?: readonly IChatFullText[]): void {
		// The code blocks are produced by the markdown renderer, so there is no element
		// reference to hold on to: walk the rendered subtree instead.
		const codeBlocks = findDescendants(container, el => el.tagName === 'PRE') as HTMLElement[];
		codeBlocks.forEach(pre => {
			if (findDescendants(pre, el => el.classList.contains('centered-chat-copy-code-btn')).length > 0) {
				return;
			}
			const copyBtn = copyIconButton('centered-chat-copy-code-btn', 'Copy this block');
			copyBtn.onclick = (e) => {
				e.stopPropagation();
				const code = (findDescendants(pre, el => el.tagName === 'CODE')[0] as HTMLElement | undefined)?.innerText || pre.innerText;
				this.clipboardService.writeText(fullTextOf(code, fullTexts) ?? code).then(() => showCopied(copyBtn), () => showCopied(copyBtn, false));
			};
			pre.style.position = 'relative';
			pre.appendChild(copyBtn);
		});
	}

	private toggleRecording(): void {
		if (this.isRecording) {
			this.stopRecording();
		} else {
			const activeEl = mainWindow.document.activeElement;
			if (isHTMLInputElement(activeEl) || isHTMLTextAreaElement(activeEl)) {
				this.recordLastActiveEditable(activeEl);
			}
			this.startRecording();
		}
	}

	private async startRecording(): Promise<void> {
		const activeEl = mainWindow.document.activeElement;
		if (isHTMLInputElement(activeEl) || isHTMLTextAreaElement(activeEl)) {
			this.recordLastActiveEditable(activeEl);
		}

		try {
			const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
			this.audioChunks = [];
			this.mediaRecorder = new mainWindow.MediaRecorder(stream);

			this.mediaRecorder.ondataavailable = (e: BlobEvent) => {
				if (e.data && e.data.size > 0) {
					this.audioChunks.push(e.data);
				}
			};

			this.mediaRecorder.onstop = () => {
				stream.getTracks().forEach(track => track.stop());
				const audioBlob = new Blob(this.audioChunks, { type: 'audio/webm' });
				const recording: IVoiceRecording = {
					blob: audioBlob,
					url: URL.createObjectURL(audioBlob),
					duration: this.recordingSeconds,
					targetEl: this.resolveDictationTarget(),
					attached: false
				};
				// The recording goes into the chat attachments when dictating into the chat input (and, UI-121, whenever
				// its transcription fails, so it is never lost)
				if (!recording.targetEl || recording.targetEl === this.inputField) {
					this.attachVoiceRecording(recording);
				}
				void this.transcribeVoiceRecording(recording);
			};

			this.mediaRecorder.start();
			this.isRecording = true;
			this.updateSendButtonState();
			this.recordingSeconds = 0;

			if (this.recordingIndicator) {
				this.recordingIndicator.style.display = 'flex';
			}
			if (this.recordingTimeSpan) {
				this.recordingTimeSpan.textContent = `0:00 / ${formatRecordingTime(MAX_RECORDING_SECONDS)}`;
			}
			if (this.micBtn) {
				this.micBtn.classList.add('recording');
			}

			this.recordingTimer = mainWindow.setInterval(() => {
				this.recordingSeconds++;
				if (this.recordingTimeSpan) {
					this.recordingTimeSpan.textContent = `${formatRecordingTime(this.recordingSeconds)} / ${formatRecordingTime(MAX_RECORDING_SECONDS)}`;
				}
				if (this.recordingSeconds >= MAX_RECORDING_SECONDS) {
					this.stopRecording();
				}
			}, 1000);

		} catch (err) {
			console.error('Error accessing microphone:', err);
		}
	}

	/** Where dictated text goes: the field that had the focus last (e.g. a locator field), else the chat input. */
	private resolveDictationTarget(): HTMLInputElement | HTMLTextAreaElement | undefined {
		const body = mainWindow.document.body;
		if (this.lastActiveEditableElement && body.contains(this.lastActiveEditableElement)) {
			return this.lastActiveEditableElement;
		}
		if (this.inputField && body.contains(this.inputField)) {
			return this.inputField;
		}
		return undefined;
	}

	private attachVoiceRecording(recording: IVoiceRecording): void {
		// UI-191: once only, but again after the message it was in has been sent and its Retry failed
		if (recording.attached && this.activeAttachments.some(a => a.url === recording.url)) {
			return;
		}
		recording.attached = true;
		const recordingName = `Voice Note ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}.webm`;
		this.activeAttachments.push({
			name: recordingName,
			content: '',
			size: recording.blob.size,
			url: recording.url,
			isAudio: true,
			isVoiceNote: true,
			duration: recording.duration
		});
		this.renderAttachmentTags();
	}

	/**
	 * UI-191: the text of the recording is in the input: its Voice Note chip goes away and the recording is freed (it is
	 * only kept for Retry while transcribing or after a failure).
	 */
	private detachVoiceRecording(recording: IVoiceRecording): void {
		const index = this.activeAttachments.findIndex(a => a.url === recording.url);
		if (index >= 0) {
			this.activeAttachments.splice(index, 1);
			this.renderAttachmentTags();
		}
		recording.attached = false;
		URL.revokeObjectURL(recording.url);
	}

	/**
	 * Speech-to-text with the active voice model. A long recording is sent in parts (UI-121) and the indicator shows
	 * "Transcribing 2 / 5..."; when it fails or returns no text the recording is kept as a Voice Note and a line above
	 * the input offers Retry with the same recording.
	 */
	private async transcribeVoiceRecording(recording: IVoiceRecording): Promise<void> {
		this.hideVoiceNotice();
		this.isTranscribing = true;
		this.updateSendButtonState();
		if (this.recordingIndicator && this.recordingTimeSpan) {
			this.recordingIndicator.style.display = 'flex';
			this.recordingTimeSpan.textContent = 'Transcribing voice...';
		}
		try {
			const result = await this.voiceModelService.transcribeAudio(recording.blob, {
				onProgress: (done, total) => {
					if (total > 1 && this.recordingTimeSpan) {
						this.recordingTimeSpan.textContent = `Transcribing ${Math.min(done + 1, total)} / ${total}...`;
					}
				}
			});
			const text = (result.text || '').trim();
			if (text) {
				this.insertVoiceText(recording, text);
			}
			if (text && !result.error) {
				this.detachVoiceRecording(recording);
			} else {
				this.attachVoiceRecording(recording);
				const reason = !result.error
					? 'No speech was recognized in the recording.'
					: text || result.error.startsWith(VOICE_MODEL_UNAVAILABLE_MESSAGE) ? result.error : `Could not transcribe the recording: ${result.error}`;
				this.showVoiceNotice(recording, reason);
			}
		} catch (err) {
			console.error('Failed to transcribe voice input:', err);
			this.attachVoiceRecording(recording);
			this.showVoiceNotice(recording, `Could not transcribe the recording: ${(err as Error | undefined)?.message || String(err)}`);
		} finally {
			this.isTranscribing = false;
			this.updateSendButtonState();
			if (this.recordingIndicator && !this.isRecording) {
				this.recordingIndicator.style.display = 'none';
			}
		}
	}

	/** Inserts dictated text at the caret of the target field; a retry replaces the text of the earlier try. */
	private insertVoiceText(recording: IVoiceRecording, transcribed: string): void {
		const body = mainWindow.document.body;
		const targetEl = recording.targetEl && body.contains(recording.targetEl) ? recording.targetEl
			: this.inputField && body.contains(this.inputField) ? this.inputField : undefined;
		if (!targetEl) {
			return;
		}
		const existing = targetEl.value || '';
		let start: number;
		let end: number;
		const prev = recording.inserted;
		if (prev && prev.el === targetEl && existing.slice(prev.start, prev.start + prev.text.length) === prev.text) {
			start = prev.start;
			end = prev.start + prev.text.length;
		} else {
			start = (targetEl === this.lastActiveEditableElement && typeof this.lastSelectionStart === 'number')
				? this.lastSelectionStart
				: (targetEl.selectionStart ?? existing.length);
			end = (targetEl === this.lastActiveEditableElement && typeof this.lastSelectionEnd === 'number')
				? this.lastSelectionEnd
				: (targetEl.selectionEnd ?? existing.length);
		}

		if (start < 0 || start > existing.length) { start = existing.length; }
		if (end < 0 || end > existing.length) { end = existing.length; }
		if (start > end) { const tmp = start; start = end; end = tmp; }

		// Smart whitespace handling around insertion point
		const beforeText = existing.substring(0, start);
		const afterText = existing.substring(end);
		let insertText = transcribed;
		if (start > 0 && !/\s$/.test(beforeText) && !/^\s/.test(insertText)) {
			insertText = ' ' + insertText;
		}
		if (end < existing.length && !/^\s/.test(afterText) && !/\s$/.test(insertText)) {
			insertText = insertText + ' ';
		}

		targetEl.value = beforeText + insertText + afterText;
		recording.inserted = { el: targetEl, start, text: insertText };
		const newCursorPos = start + insertText.length;
		targetEl.selectionStart = newCursorPos;
		targetEl.selectionEnd = newCursorPos;
		targetEl.focus();

		targetEl.dispatchEvent(new Event('input', { bubbles: true }));
		targetEl.dispatchEvent(new Event('change', { bubbles: true }));

		// If editing inside context locator, keep locator.interactiveModifiedValue in sync
		if (targetEl !== this.inputField && this.activeContextLocator) {
			this.activeContextLocator.interactiveModifiedValue = targetEl.value;
		}

		this.recordLastActiveEditable(targetEl);
	}

	/** One line above the input: why the transcription failed, a Retry button and a close button. Stays until used. */
	private showVoiceNotice(recording: IVoiceRecording, reason: string): void {
		const notice = this.voiceNotice;
		if (!notice || !notice.isConnected) {
			this.notificationService.warn(`Voice transcription: ${reason}`);
			return;
		}
		this.voiceNoticeDisposables.clear();
		clearNode(notice);
		append(notice, $('span.codicon.codicon-warning.centered-chat-voice-notice-icon'));
		const text = append(notice, $('span.centered-chat-voice-notice-text'));
		text.textContent = reason;
		notice.title = `${reason}\nThe recording is kept as a Voice Note.`;
		const retry = append(notice, $('button.centered-chat-voice-notice-btn.centered-chat-voice-notice-retry')) as HTMLButtonElement;
		retry.textContent = 'Retry';
		retry.title = 'Transcribe the same recording again';
		this.voiceNoticeDisposables.add(addDisposableListener(retry, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			if (this.isTranscribing || this.isRecording) {
				return;
			}
			void this.transcribeVoiceRecording(recording);
		}));
		const close = append(notice, $('button.centered-chat-voice-notice-btn.centered-chat-voice-notice-close')) as HTMLButtonElement;
		close.setAttribute('aria-label', 'Dismiss');
		close.title = 'Dismiss';
		append(close, $('span.codicon.codicon-close'));
		this.voiceNoticeDisposables.add(addDisposableListener(close, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			this.hideVoiceNotice();
		}));
		notice.classList.add('visible');
		this.element?.classList.add('has-voice-notice');
		// the reason wraps in a narrow side bar; the short confirmations sit just above the whole line
		this.element?.style.setProperty('--centered-chat-voice-notice-height', `${notice.offsetHeight}px`);
	}

	private hideVoiceNotice(): void {
		this.voiceNoticeDisposables.clear();
		const notice = this.voiceNotice;
		if (!notice) {
			return;
		}
		notice.classList.remove('visible');
		this.element?.classList.remove('has-voice-notice');
		this.element?.style.removeProperty('--centered-chat-voice-notice-height');
		clearNode(notice);
		notice.removeAttribute('title');
	}

	private stopRecording(): void {
		if (this.recordingTimer) {
			mainWindow.clearInterval(this.recordingTimer);
			this.recordingTimer = undefined;
		}

		if (this.mediaRecorder && this.isRecording) {
			this.mediaRecorder.stop();
			this.isRecording = false;
			this.updateSendButtonState();
		} else {
			this.isRecording = false;
			this.updateSendButtonState();
			if (this.recordingIndicator) {
				this.recordingIndicator.style.display = 'none';
			}
		}

		if (this.micBtn) {
			this.micBtn.classList.remove('recording');
		}
	}

	private restoreWindowFromZenOnHide(): void {
		const mainContainer = this.layoutService.mainContainer;
		mainContainer.classList.remove('centered-chat-zen-mode');
		this.isZenMode = false;
	}

	private async toggleZenMode(zenIcon: HTMLElement): Promise<void> {
		const mainContainer = this.layoutService.mainContainer;
		if (this.isZenMode) {
			mainContainer.classList.remove('centered-chat-zen-mode');
			zenIcon.className = 'codicon codicon-chrome-minimize';
			this.isZenMode = false;
		} else {
			mainContainer.classList.add('centered-chat-zen-mode');
			zenIcon.className = 'codicon codicon-chrome-restore';
			this.isZenMode = true;
		}
	}
}
