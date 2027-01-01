/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * ANYAG-0590 (UI-113): the board, the run and the run state of a ticket for AnyAgent Web.
 * - getBoard: the ticket page's Board mode data (the same loader, so the columns and cards are the desktop's).
 * - runTicket: runs ONE ticket the way the tree's "Run Ticket" item does (TicketWorkflowRuntime.runTicket, recorded as
 *   run by `User (AnyAgent Web)`). The call returns as soon as the run started; the website then asks getRunState.
 *   This is the only thing the website can change.
 * - getRunState: the live run (running / waiting for a person), how the last run started from the web ended, and the
 *   ticket's run history (the Records view's data, newest first).
 * - getWorkflow (ANYAG-0610 / UI-116): the canvas of a workflow (or Sub-Workflow) ticket, read from the same file and
 *   with the same current / last run the Workflow Editor shows (see anyagentWebWorkflow.ts). Read only.
 * - getWorkflowNode (UI-159 / ANYAG-0785): one node of that canvas, complete (whole error, card outputs, run log lines).
 * - schedule.get / schedule.set (UI-168 / ANYAG-0806): the Schedule cards of a ticket, and new settings for one of them
 *   (already checked by planAnyAgentWebRequest), written to ticket.md like a desktop edit (the change recorder notes it
 *   in the ticket history as `User (AnyAgent Web)`). Workflow node Schedule cards are not changed from the web.
 * - tts.audio (UI-171 / ANYAG-0813): one piece (2 MB at most) of the sound file an Audio / TTS card made, read only
 *   from the ticket's own attachments folder (no links, sound files only, at most 25 MB; see anyagentWebAudio.ts).
 * - runCard / stopRun / resumeWorkflow (UI-195 / ANYAG-0940): one card's Run (and an AI Agent card's Continue), Stop
 *   and a paused workflow's Resume, through the same code as those buttons on the computer (see anyagentWebCardRun.ts).
 *   runTicket now runs workflow tickets too (their flowchart, like the ticket page's Run on the computer).
 * - permission.answer / .access / .grant of an AI Agent card and permission.waiting (UI-209 / ANYAG-1032): the request a
 *   card of the ticket, or of its workflow's run, waits on, through the code the chats use (webPermissionAnswers.ts).
 * Free text is masked with maskSecretsInTextForWeb; no local paths are sent here.
 */

import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationService, Severity } from '../../../../platform/notification/common/notification.js';
import { isSubWorkflowTicketType } from '../../customModules/common/subWorkflowType.js';
import { getSubWorkflowDefinitionUri } from '../../workflowsManager/common/subWorkflowTicket.js';
import { IWorkflowExecutionService } from '../../workflowsManager/common/workflowExecutionService.js';
import { ITicketWorkflowRuntimeService } from '../../workflowsManager/browser/ticketWorkflowRuntime.js';
import { describeTicketRunForTool, summarizeTicketRunForTool } from '../../workflowsManager/browser/tools/workflowTools.js';
import { ITicketRunActivityService, liveRunChipInput, ticketRunKey } from '../../workflowsManager/common/ticketRunActivity.js';
import { isRunInterrupted } from '../../workflowsManager/common/ticketRunHistory.js';
import { loadTicketBoardData } from '../../workspacesExplorer/browser/ticketBoardView.js';
import { maskSecretsInTextForWeb } from '../../workspacesExplorer/common/aiSecretMask.js';
import { ITicketSubtreeFolder, ITicketSubtreeNode } from '../../workspacesExplorer/common/ticketSubtreeCount.js';
import { IWorkspacesExplorerService } from '../../workspacesExplorer/common/workspacesExplorer.js';
import { ANYAGENT_WEB_RUN_BY_NAME, boardForWeb, runHistoryForWeb, webRunRefusal } from '../common/anyagentWebRequests.js';
import { normalizeWorkflowFlowchart, stripLocalPaths, workflowForWeb, workflowNodeForWeb } from '../common/anyagentWebWorkflow.js';
import { AnyAgentWebDetails } from './anyagentWebDetails.js';
import { joinPath } from '../../../../base/common/resources.js';
import { IScheduleComponentConfig, parseScheduleStateFile, SCHEDULE_STATE_FILE_NAME } from '../../customModules/common/scheduleComponent.js';
import { isWorkflowTicketType } from '../../workflowsManager/common/workflowTicketRun.js';
import { applyFieldPatch, splitFreestyleCardValue, winningValueCopies } from '../../customModules/common/freestyleCardSettings.js';
import { isFreestyleTicketType, readFreestyleSchema, writeFreestyleSchema } from '../../customModules/common/freestyleTicket.js';
import { recordTicketFieldChanges, touchTicketLastUpdated, writeTicketFile } from '../../workspacesExplorer/browser/ticketChangeRecorder.js';
import { readTicketFileResolved } from '../../workspacesExplorer/browser/ticketFieldFiles.js';
import { parseTicketMdValues } from '../../workspacesExplorer/common/ticketCustomValues.js';
import { decodeBase64, encodeBase64, VSBuffer } from '../../../../base/common/buffer.js';
import { IWebAudioPath, looksLikeAudio, parseTemplateSound, ttsFieldsOf, WEB_AUDIO_FOLDER, webAudioFileRefusal, webAudioPiece } from '../common/anyagentWebAudio.js';
import { findScheduleField, scheduleCardsForWeb, scheduleValueForTicket, scheduleValueKey, setTicketMdCustomValue, webScheduleRefusal } from '../common/anyagentWebSchedule.js';
import { readInterruptedRun } from '../../aiAgent/browser/aiAgentProgressSaver.js';
import { IAiAgentRunRecord, pickAiAgentRunRecord } from '../../aiAgent/common/aiAgentConfig.js';
import { RUN_LOG_FOLDER, runLogBase, runLogFiles } from '../../aiAgent/common/aiAgentRunLog.js';
import { keptCallTexts, liveGraphForWeb, liveStepsForWeb } from '../../aiAgent/browser/liveStepsForWeb.js';
import { IWebJob, webStepsOfJob } from '../../aiAgent/common/orchestration/jobWebSteps.js';
import { callOfSteps, formatAiAgentStep } from '../../aiAgent/common/aiAgentOutput.js';
import { readIntentTimeline } from '../../aiAgent/common/intentPlan.js';
import { IWebSteps, IWebStepsRequest, webStepsOf } from '../../aiAgent/common/webSteps.js';
import { IWebGraph, IWebGraphRequest } from '../../aiAgent/common/webGraph.js';
import { webGraphOfJob } from '../../aiAgent/browser/orchestration/jobForWeb.js';
import { runInProgressPath } from '../../aiAgent/common/aiAgentRunInProgress.js';
import { aiAgentLiveRuns, IAiAgentLiveRun } from '../../aiAgent/browser/aiAgentLiveRuns.js';
import { runLogWriterOf } from '../../aiAgent/browser/aiAgentRunLogWriter.js';
import { ISavedJob, savedJobOfFile, savedJobOfRun } from '../../aiAgent/browser/orchestration/savedJob.js';
import { IOldRunProtection } from '../../aiAgent/browser/oldRunProtection.js';
import { permissionRequests } from '../../aiAgent/browser/permissionRequests.js';
import { WebAccessTarget, webPermissionAnswers } from '../../aiAgent/browser/webPermissionAnswers.js';
import { AGENT_CENTRAL_WEB_CHAT_LIST_COMMAND_ID, IWebChatListResult, webSafeText } from '../../centeredChat/common/agentCentralWebChat.js';
import { webPermissionRequest } from '../../centeredChat/common/agentCentralWebPermission.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IPathService } from '../../../services/path/common/pathService.js';
import { IHumanDecisionService, ticketFolderPathOf, ticketKeyOf } from '../../workflowsManager/common/humanDecision.js';
import { decisionAnswerRefusal, decisionBelongsTo, decisionEndForWeb, decisionForWeb, IDecisionOwner, WEB_DECISION_BY, WEB_DECISION_END_KEPT_MS } from '../common/anyagentWebDecision.js';
import { agentCardStateForWeb, cardPermissionForWeb, findWebCard, IWebCardRunState, IWebNodePermission, IWebRunnableCard, IWebWaitingPermission, parsePermissionKey, webCardRunMessage, webCardRunRefusal, webRunEndState, webRunTooSoon, workflowRunForWeb } from '../common/anyagentWebCardRun.js';

/** A ticket of a managed workspace, found by its ID. */
export interface IFoundTicket {
	readonly workspaceUri: URI;
	readonly folder: URI;
	readonly ticketId: string;
	readonly isWorkspace: boolean;
	readonly node?: ITicketSubtreeNode;
}

/** How the last run started from the web ended (kept in memory while this window is open). */
interface IWebRun {
	readonly startedAt: number;
	state: 'running' | 'succeeded' | 'failed' | 'waiting' | 'stopped';
	endedAt?: number;
	message?: string;
	/** UI-195: Stop was pressed on the web; the run starts no further card (isCancelled) */
	stopRequested?: boolean;
	/** UI-195: the card's AI Agent was stopped (its run ends normally and saves its progress; shown as stopped) */
	agentStopped?: boolean;
}

export class AnyAgentWebActions {
	private readonly webRuns = new Map<string, IWebRun>();
	/** UI-195: the runs of single cards started from the web (key: ticket run key + '#' + card id) */
	private readonly webCardRuns = new Map<string, IWebRun & { readonly cardId: string }>();
	/** UI-195: when a ticket or card was last started from the web (a second tap within WEB_RUN_REPEAT_MS is refused) */
	private readonly lastStarts = new Map<string, number>();
	/** UI-209: where the website shows each waiting request (by request ID, while it waits) */
	private readonly permissionPlaces = new Map<string, Pick<IWebWaitingPermission, 'where' | 'open'>>();

	constructor(
		private readonly details: AnyAgentWebDetails,
		@IWorkspacesExplorerService private readonly workspacesService: IWorkspacesExplorerService,
		@IFileService private readonly fileService: IFileService,
		@ITicketRunActivityService private readonly runActivity: ITicketRunActivityService,
		@ITicketWorkflowRuntimeService private readonly runtime: ITicketWorkflowRuntimeService,
		@INotificationService private readonly notificationService: INotificationService,
		@ILogService private readonly logService: ILogService,
		@IWorkflowExecutionService private readonly workflowExecution: IWorkflowExecutionService,
		@IHumanDecisionService private readonly decisions: IHumanDecisionService,
		@ICommandService private readonly commandService: ICommandService,
		@IPathService private readonly pathService: IPathService,
		@IOldRunProtection private readonly oldRuns: IOldRunProtection
	) { }

	/** The ticket of a call (UI-214: also for the Quiz calls). */
	async find(workspaceId: string, ticketId: string): Promise<IFoundTicket> {
		const wsUri = await this.details.workspaceUriOf(workspaceId);
		if (!wsUri) {
			throw new Error('This workspace is not open in AnyAgent on the computer.');
		}
		const want = ticketId.trim().toLowerCase();
		if (want === workspaceId.trim().toLowerCase()) {
			return { workspaceUri: wsUri, folder: wsUri, ticketId, isWorkspace: true };
		}
		const summary = await this.workspacesService.getTicketSubtreeSummary(wsUri);
		const inFolders = (folders: readonly ITicketSubtreeFolder[] | undefined): ITicketSubtreeNode | undefined => {
			for (const f of folders ?? []) {
				const hit = walk(f.children) ?? inFolders(f.folders);
				if (hit) {
					return hit;
				}
			}
			return undefined;
		};
		const walk = (nodes: readonly ITicketSubtreeNode[]): ITicketSubtreeNode | undefined => {
			for (const n of nodes) {
				if (n.resource && (n.ticketId || '').toLowerCase() === want) {
					return n;
				}
				const hit = walk(n.children) ?? inFolders(n.folders);
				if (hit) {
					return hit;
				}
			}
			return undefined;
		};
		const node = walk(summary.children) ?? inFolders(summary.folders);
		if (!node?.resource) {
			throw new Error(`Ticket ${ticketId} was not found on the computer.`);
		}
		return { workspaceUri: wsUri, folder: node.resource, ticketId: node.ticketId || ticketId, isWorkspace: false, node };
	}

	/** getBoard: the Board mode of the ticket page for `ticketId` (a ticket or the workspace itself). */
	async board(workspaceId: string, ticketId: string): Promise<unknown> {
		const t = await this.find(workspaceId, ticketId);
		const data = await loadTicketBoardData(this.workspacesService, this.fileService, t.folder);
		return {
			workspace_id: workspaceId,
			ticket_id: t.ticketId,
			...(boardForWeb({
				statuses: data.statuses,
				labelDefs: data.labelDefs,
				parent: data.parent,
				cards: data.cards.map(c => {
					const run = this.runActivity.getLiveRun(c.uri);
					return { ...c, live: run ? liveRunChipInput(run) : undefined };
				})
			}, maskSecretsInTextForWeb) as Record<string, unknown>)
		};
	}

	refusal(t: IFoundTicket): string | undefined {
		return webRunRefusal({ type: t.node?.type, removed: t.node?.removed, category: t.node?.category, isWorkspace: t.isWorkspace, isSubWorkflow: isSubWorkflowTicketType(t.node?.type) });
	}

	/** runTicket: starts the run and returns at once (the website polls getRunState). */
	async run(workspaceId: string, ticketId: string): Promise<unknown> {
		const t = await this.find(workspaceId, ticketId);
		const refused = this.refusal(t);
		if (refused) {
			throw new Error(refused);
		}
		const key = ticketRunKey(t.folder);
		this.refuseBusyOrRepeat(t, key, undefined);
		const webRun: IWebRun = { startedAt: Date.now(), state: 'running' };
		this.webRuns.set(key, webRun);
		this.lastStarts.set(key, webRun.startedAt);
		this.logService.info('[AnyAgentWeb] runTicket: a run was started from the website');
		this.notificationService.info(`Running Ticket '${t.ticketId}' (started from AnyAgent Web)...`);
		this.runtime.runTicket({ workspaceUri: t.workspaceUri, ticketIdOrPath: t.folder.toString(), runBy: 'User', runByName: ANYAGENT_WEB_RUN_BY_NAME, isCancelled: () => !!webRun.stopRequested }).then(result => {
			const summary = summarizeTicketRunForTool({ ...result, ticketId: result.ticketId || t.ticketId }, `User (${ANYAGENT_WEB_RUN_BY_NAME})`);
			const message = describeTicketRunForTool(summary);
			webRun.state = webRunEndState(result, !!webRun.stopRequested);
			webRun.endedAt = Date.now();
			webRun.message = maskSecretsInTextForWeb(webRun.state === 'stopped' ? `The run was stopped from AnyAgent Web. ${message}` : message);
			this.notificationService.notify({ severity: result.success || result.status === 'waiting' ? Severity.Info : Severity.Warning, message: `${message} (started from AnyAgent Web)` });
		}, err => {
			webRun.state = webRun.stopRequested ? 'stopped' : 'failed';
			webRun.endedAt = Date.now();
			webRun.message = maskSecretsInTextForWeb(`The run failed: ${err instanceof Error ? err.message : String(err)}`);
			this.notificationService.warn(`Ticket '${t.ticketId}' (started from AnyAgent Web): ${err instanceof Error ? err.message : String(err)}`);
		});
		return { started: true, ticket_id: t.ticketId, started_at: new Date(webRun.startedAt).toISOString() };
	}

	/** UI-195: refuses a start while the ticket (or the card) runs, and a second tap right after a start. */
	private refuseBusyOrRepeat(t: IFoundTicket, key: string, card: { readonly id: string; readonly name: string } | undefined): void {
		const ticketBusy = !!this.runActivity.getLiveRun(t.folder) || this.webRuns.get(key)?.state === 'running' || [...this.webCardRuns.entries()].some(([k, r]) => k.startsWith(`${key}#`) && r.state === 'running');
		if (ticketBusy) {
			throw new Error(card ? `${t.ticketId} is already running on the computer; run the card '${card.name}' when it has finished.` : `${t.ticketId} is already running on the computer.`);
		}
		const agentKey = card && aiAgentLiveRuns.cardKey(t.folder.fsPath, card.id);
		if (card && agentKey && (aiAgentLiveRuns.isRunning(agentKey) || aiAgentLiveRuns.isStarting(agentKey))) {
			throw new Error(`The card '${card.name}' is already running on the computer.`);
		}
		const startKey = card ? `${key}#${card.id}` : key;
		if (webRunTooSoon(this.lastStarts.get(startKey), Date.now()) || (card && webRunTooSoon(this.lastStarts.get(key), Date.now()))) {
			throw new Error(card ? `The card '${card.name}' was just started; it runs once.` : `${t.ticketId} was just started; it runs once.`);
		}
	}

	/** UI-195: the ticket's cards (its structure), for a card run and the cards' run state. */
	async cardsOf(t: IFoundTicket): Promise<IWebRunnableCard[]> {
		if (t.isWorkspace) {
			return [];
		}
		const ticket = await this.runtime.getTicket(t.workspaceUri, t.folder.toString());
		if (!ticket.success) {
			throw new Error(`Ticket ${t.ticketId} could not be read on the computer. Original error: ${ticket.error || 'unknown'}`);
		}
		const fields = (ticket.schema?.fields ?? []) as unknown[];
		return fields.filter((f): f is IWebRunnableCard => !!f && typeof f === 'object').filter(f => f.id !== 'title' && f.id !== 'description');
	}

	/**
	 * runCard (UI-195): runs one card of a ticket the way its Run button on the computer does: the runtime's
	 * `runTicket({ onlyFieldId })` (the AI Agent card's Run, and Continue with `aiAgentContinue`), recorded as run by
	 * `User (AnyAgent Web)`. Returns as soon as it started; the website then asks getRunState.
	 */
	async runCard(workspaceId: string, ticketId: string, cardId: string, continueRun: boolean): Promise<unknown> {
		const t = await this.find(workspaceId, ticketId);
		const refused = this.refusal(t);
		if (refused) {
			throw new Error(refused);
		}
		if (isWorkflowTicketType(t.node?.type)) {
			throw new Error(`${t.ticketId} is a workflow: its cards run as nodes of the flowchart. Run the workflow instead.`);
		}
		const card = findWebCard(await this.cardsOf(t), cardId);
		const id = card ? (card.id || card.label || cardId) : cardId;
		const name = card ? (card.label || card.id || cardId) : cardId;
		const agentKey = aiAgentLiveRuns.cardKey(t.folder.fsPath, id);
		const why = webCardRunRefusal(card, cardId, t.ticketId, continueRun, !!aiAgentLiveRuns.get(agentKey)?.result?.progress || !!(continueRun && await this.storedAgentProgress(t, card)));
		if (why) {
			throw new Error(why);
		}
		const key = ticketRunKey(t.folder);
		this.refuseBusyOrRepeat(t, key, { id, name });
		const run: IWebRun & { readonly cardId: string } = { cardId: id, startedAt: Date.now(), state: 'running' };
		const runKey = `${key}#${id}`;
		this.webCardRuns.set(runKey, run);
		this.lastStarts.set(runKey, run.startedAt);
		this.logService.info('[AnyAgentWeb] runCard: a card run was started from the website');
		this.notificationService.info(`Running card '${name}' of Ticket '${t.ticketId}' (started from AnyAgent Web)...`);
		this.runtime.runTicket({ workspaceUri: t.workspaceUri, ticketIdOrPath: t.folder.toString(), onlyFieldId: id, runBy: 'User', runByName: ANYAGENT_WEB_RUN_BY_NAME, isCancelled: () => !!run.stopRequested, ...(continueRun ? { aiAgentContinue: true } : {}) }).then(result => {
			const step = result.stepResults.find(r => r.fieldId === id || r.fieldLabel === name) ?? result.stepResults[0];
			run.state = webRunEndState(result, !!run.stopRequested || !!run.agentStopped);
			run.endedAt = Date.now();
			const error = step?.error || result.error;
			run.message = maskSecretsInTextForWeb(webCardRunMessage(name, run.state, error));
			this.notificationService.notify({ severity: run.state === 'failed' ? Severity.Warning : Severity.Info, message: `${webCardRunMessage(name, run.state, error)} (started from AnyAgent Web)` });
		}, err => {
			run.state = 'failed';
			run.endedAt = Date.now();
			run.message = maskSecretsInTextForWeb(webCardRunMessage(name, 'failed', err instanceof Error ? err.message : String(err)));
			this.notificationService.warn(`Card '${name}' of Ticket '${t.ticketId}' (started from AnyAgent Web): ${err instanceof Error ? err.message : String(err)}`);
		});
		return { started: true, ticket_id: t.ticketId, card_id: id, continue: continueRun, started_at: new Date(run.startedAt).toISOString() };
	}

	/** agent.steps (UI-208): the steps of an AI Agent card's run: the one going on, else the last one. Read only. */
	async agentSteps(workspaceId: string, ticketId: string, cardId: string, request: IWebStepsRequest): Promise<IWebSteps> {
		const t = await this.find(workspaceId, ticketId);
		const card = findWebCard(await this.cardsOf(t), cardId);
		if (!card || (card.type || '').toLowerCase() !== 'ai_agent') {
			throw new Error(`Ticket ${t.ticketId} has no AI Agent card '${cardId}'.`);
		}
		const id = card.id || card.label || '';
		const live = aiAgentLiveRuns.get(aiAgentLiveRuns.cardKey(t.folder.fsPath, id));
		const running = !!live && !live.result;
		if (running) {
			// CI-264: a running card's steps still hold what came from protected locations: it never leaves this computer
			return liveStepsForWeb(live, request, this.liveCallText(live, t.folder, runLogBase(id)), maskSecretsInTextForWeb);
		}
		const record = live?.result ?? await this.oldRuns.answer(await this.storedAgentRecord(t, card), undefined, t.folder);
		// UI-223: a run with a job: every call of it, as on the computer (its log is gone: the short timeline)
		const job = await this.savedJob(record, t.folder);
		if (job) {
			return webStepsOfJob(job, request, maskSecretsInTextForWeb);
		}
		const timeline = readIntentTimeline(record?.intent);
		const trace = record?.trace ?? [];
		const calls = timeline ? callOfSteps(timeline, trace) : undefined;
		return webStepsOf(timeline, i => { const at = calls?.get(i); return at === undefined || at < 0 ? undefined : formatAiAgentStep(trace[at]); }, false, request, maskSecretsInTextForWeb, !!record?.job);
	}

	/** agent.graph (UI-236): the graph of the tasks of an AI Agent card's run (the one going on, else the last one), or the inside of one task. Read only. */
	async agentGraph(workspaceId: string, ticketId: string, cardId: string, request: IWebGraphRequest): Promise<IWebGraph> {
		const t = await this.find(workspaceId, ticketId);
		const card = findWebCard(await this.cardsOf(t), cardId);
		if (!card || (card.type || '').toLowerCase() !== 'ai_agent') {
			throw new Error(`Ticket ${t.ticketId} has no AI Agent card '${cardId}'.`);
		}
		const id = card.id || card.label || '';
		const live = aiAgentLiveRuns.get(aiAgentLiveRuns.cardKey(t.folder.fsPath, id));
		if (live && !live.result) {
			return liveGraphForWeb(live, request, this.liveCallText(live, t.folder, runLogBase(id)), maskSecretsInTextForWeb);
		}
		const job = await this.savedJob(live?.result ?? await this.oldRuns.answer(await this.storedAgentRecord(t, card), undefined, t.folder), t.folder);
		return job ? webGraphOfJob(job, request, maskSecretsInTextForWeb) : { at: Date.now(), v: 'none', running: false, none: 'This run has no graph: its work was not divided into tasks, or its run log is not there any more.' };
	}

	/** The calls of a run that goes on, from its log: what is written by now, without what is protected. */
	private liveCallText(live: IAiAgentLiveRun, folder: URI, base: string): (no: number) => Promise<string | undefined> {
		let saved: Promise<ISavedJob | undefined> | undefined;
		const read = async () => {
			const writer = await runLogWriterOf(folder, base);
			await writer?.flush();
			return writer?.file ? savedJobOfFile(this.fileService, URI.joinPath(folder, ...RUN_LOG_FOLDER, runLogFiles(writer.file).log), live.job?.job.id) : undefined;
		};
		return keptCallTexts(live, async no => (await (saved ??= read()))?.callText(no));
	}

	private async savedJob(record: IAiAgentRunRecord | undefined, folder: URI): Promise<IWebJob | undefined> {
		const saved = record?.job && await savedJobOfRun(this.fileService, folder, record.job);
		return saved && { ...saved, running: false };
	}

	async storedAgentRecord(t: IFoundTicket, card: IWebRunnableCard): Promise<IAiAgentRunRecord | undefined> {
		const content = await readTicketFileResolved(this.fileService, joinPath(t.folder, '.agents', 'ticket.md'), { form: 'exact' });
		const values = parseTicketMdValues(content).custom;
		const raw = values[card.label || ''] ?? values[card.id || ''];
		return raw ? pickAiAgentRunRecord(raw) : undefined;
	}

	/** CI-191: whether the AI Agent card's saved value holds the progress of a stopped run (what Continue goes on from). */
	private async storedAgentProgress(t: IFoundTicket, card: IWebRunnableCard | undefined): Promise<boolean> {
		if (!card || (card.type || '').toLowerCase() !== 'ai_agent') {
			return false;
		}
		try {
			const record = await this.storedAgentRecord(t, card);
			const id = card.id || card.label || '';
			// CI-248: also the progress of a run that was interrupted
			return !!record?.progress || !!(await readInterruptedRun(this.fileService, aiAgentLiveRuns.cardKey(t.folder.fsPath, id), t.folder, id, record?.lastExecuted));
		} catch {
			return false;
		}
	}

	/**
	 * stopRun (UI-195): with `cardId`: stops that AI Agent card like its Stop button. Without: stops the workflow run of
	 * a workflow ticket like the Workflow Editor's Stop, else a ticket run started from the web (the card running now
	 * ends, no later card starts; a running AI Agent card of the ticket is stopped too).
	 */
	async stopRun(workspaceId: string, ticketId: string, cardId: string | undefined): Promise<unknown> {
		const t = await this.find(workspaceId, ticketId);
		const key = ticketRunKey(t.folder);
		if (cardId) {
			const card = findWebCard(await this.cardsOf(t), cardId);
			const id = card ? (card.id || card.label || cardId) : cardId;
			const name = card ? (card.label || card.id || cardId) : cardId;
			// like the card's Stop on the computer: only the agent is cancelled; its run ends normally and saves its
			// progress (what Continue goes on from)
			const stopped = aiAgentLiveRuns.stop(aiAgentLiveRuns.cardKey(t.folder.fsPath, id));
			const webCard = this.webCardRuns.get(`${key}#${id}`);
			if (stopped && webCard?.state === 'running') {
				webCard.agentStopped = true;
			}
			if (!stopped) {
				throw new Error(`The card '${name}' is not running, so there is nothing to stop.`);
			}
			// a Continue right after this Stop is meant, not a double tap
			this.lastStarts.delete(`${key}#${id}`);
			this.lastStarts.delete(key);
			this.logService.info('[AnyAgentWeb] stopRun: a card was stopped from the website');
			this.notificationService.info(`Card '${name}' of Ticket '${t.ticketId}' was stopped from AnyAgent Web.`);
			return { stopping: true, ticket_id: t.ticketId, card_id: id };
		}
		if (isWorkflowTicketType(t.node?.type)) {
			const active = await this.activeWorkflowRun(t);
			const wf = workflowRunForWeb(active);
			if (active && wf?.can_stop) {
				const webRun = this.webRuns.get(key);
				if (webRun?.state === 'running') {
					webRun.stopRequested = true;
				}
				const out = await this.workflowExecution.stopWorkflow(active.runId);
				if (!out.stopped) {
					throw new Error(out.error);
				}
				this.notificationService.info(`Workflow '${t.ticketId}' was stopped from AnyAgent Web.`);
				return { stopping: true, ticket_id: t.ticketId };
			}
		}
		const webRun = this.webRuns.get(key);
		if (webRun?.state !== 'running') {
			throw new Error(this.runActivity.getLiveRun(t.folder)
				? `This run of ${t.ticketId} was started on the computer, so it can only be stopped there.`
				: `${t.ticketId} is not running, so there is nothing to stop.`);
		}
		webRun.stopRequested = true;
		this.lastStarts.delete(key);
		const prefix = `${t.folder.fsPath.replace(/[/\\]+$/, '')}#`;
		for (const k of aiAgentLiveRuns.running()) {
			if (k.startsWith(prefix)) {
				aiAgentLiveRuns.stop(k);
			}
		}
		this.logService.info('[AnyAgentWeb] stopRun: a ticket run was stopped from the website');
		this.notificationService.info(`Ticket '${t.ticketId}' is being stopped from AnyAgent Web: no further card starts.`);
		return { stopping: true, ticket_id: t.ticketId };
	}

	/** resumeWorkflow (UI-195): goes on with the paused workflow run of a workflow ticket, like the editor's Resume. */
	async resumeWorkflow(workspaceId: string, ticketId: string): Promise<unknown> {
		const t = await this.find(workspaceId, ticketId);
		if (!isWorkflowTicketType(t.node?.type)) {
			throw new Error(`${t.ticketId} is not a workflow ticket, so it has no workflow run to resume.`);
		}
		const active = await this.activeWorkflowRun(t);
		if (!active || !workflowRunForWeb(active)?.can_resume) {
			throw new Error(`The workflow ${t.ticketId} is not paused, so there is nothing to resume.`);
		}
		const out = await this.workflowExecution.resumeWorkflow(active.runId);
		if (!out.resumed) {
			throw new Error(out.error);
		}
		this.notificationService.info(`Workflow '${t.ticketId}' was resumed from AnyAgent Web.`);
		return { resumed: true, ticket_id: t.ticketId };
	}

	/** UI-197: what a waiting decision must belong to: this ticket, or the workflow run its canvas shows. */
	private async decisionOwner(t: IFoundTicket): Promise<IDecisionOwner> {
		const run = isWorkflowTicketType(t.node?.type) ? await this.activeWorkflowRun(t) : undefined;
		return { ticketUri: t.folder.toString(), ticketId: t.ticketId, ...(run ? { workflowRunId: run.runId } : {}) };
	}

	/**
	 * answerDecision (UI-197 / ANYAG-0949): answers a decision this ticket (or its workflow's run) waits on with one of its
	 * own options, the way its buttons on the computer do: a workflow run's decision through resumeWorkflow (the canvas
	 * buttons), a ticket's through HumanDecisionService.resolve (the card's buttons); `stop` is "Stop this run". Recorded
	 * as `User (AnyAgent Web)`. The first answer wins: a decision that no longer waits is answered with who answered it.
	 */
	async answerDecision(workspaceId: string, ticketId: string, decisionId: string, buttonId: string | undefined, stop: boolean): Promise<unknown> {
		const t = await this.find(workspaceId, ticketId);
		const owner = await this.decisionOwner(t);
		const pending = this.decisions.getPending().find(p => p.id === decisionId);
		if (!pending) {
			const ended = this.decisions.getEnded(decisionId);
			if (ended && decisionBelongsTo(ended.entry, owner)) {
				return { answered: false, ticket_id: t.ticketId, decision_id: decisionId, ended: decisionEndForWeb(ended, maskSecretsInTextForWeb) };
			}
			throw new Error(`${t.ticketId} has no waiting decision '${decisionId}'. Refresh the page: the run may have moved on.`);
		}
		if (!decisionBelongsTo(pending, owner)) {
			throw new Error(`The decision '${decisionId}' does not belong to ${t.ticketId}. Nothing was answered.`);
		}
		if (stop) {
			this.decisions.stopRun(pending.id);
			this.logService.info('[AnyAgentWeb] answerDecision: a run was stopped at a decision from the website');
			this.notificationService.info(`'${pending.fieldLabel}' of ${t.ticketId}: the run was stopped from AnyAgent Web.`);
			return { answered: true, stopped: true, ticket_id: t.ticketId, decision_id: decisionId };
		}
		const refused = decisionAnswerRefusal(pending, buttonId ?? '');
		if (refused) {
			throw new Error(refused);
		}
		const button = pending.buttons.find(b => b.id === buttonId)!;
		if (pending.workflowRunId) {
			const out = await this.workflowExecution.resumeWorkflow(pending.workflowRunId, { buttonId: button.id, label: button.label, by: WEB_DECISION_BY });
			if (!out.resumed) {
				const ended = this.decisions.getEnded(decisionId);
				if (ended) {
					return { answered: false, ticket_id: t.ticketId, decision_id: decisionId, ended: decisionEndForWeb(ended, maskSecretsInTextForWeb) };
				}
				throw new Error(out.error);
			}
		} else if (!this.decisions.resolve(pending.id, { buttonId: button.id }, WEB_DECISION_BY)) {
			const ended = this.decisions.getEnded(decisionId);
			if (ended) {
				return { answered: false, ticket_id: t.ticketId, decision_id: decisionId, ended: decisionEndForWeb(ended, maskSecretsInTextForWeb) };
			}
			throw new Error(`'${pending.fieldLabel}' could not be answered. Refresh the page.`);
		}
		this.logService.info('[AnyAgentWeb] answerDecision: a decision was answered from the website');
		this.notificationService.info(`'${button.label}' chosen for ${pending.fieldLabel} (${t.ticketId}) from AnyAgent Web; the run continues.`);
		const ended = this.decisions.getEnded(decisionId);
		return { answered: true, ticket_id: t.ticketId, decision_id: decisionId, label: maskSecretsInTextForWeb(button.label), ...(ended ? { ended: decisionEndForWeb(ended, maskSecretsInTextForWeb) } : {}) };
	}

	private home(): string | undefined {
		try {
			return this.pathService.userHome({ preferLocal: true }).fsPath;
		} catch {
			return undefined;
		}
	}

	/** UI-209: the ticket folders (keys) of a workflow run: its own workflow, then those of the runs that called it. */
	private workflowFoldersOf(runId: string): string[] {
		const out: string[] = [];
		for (let run = this.workflowExecution.getRun(runId), n = 0; run && n < 20; run = run.parentRunId ? this.workflowExecution.getRun(run.parentRunId) : undefined, n++) {
			const folder = ticketFolderPathOf(run.workflowUri);
			if (folder && !out.includes(folder)) {
				out.push(folder);
			}
		}
		return out;
	}

	/** UI-209: whether a permission key is one of a card of this ticket or of a node its workflow runs. */
	private ownsPermissionKey(t: IFoundTicket, key: string): boolean {
		const k = parsePermissionKey(key);
		if (k?.kind === 'node') {
			return this.workflowFoldersOf(k.runId).some(f => ticketKeyOf(f) === ticketKeyOf(t.folder.toString()));
		}
		return k?.kind === 'card' && key === aiAgentLiveRuns.cardKey(t.folder.fsPath, k.cardId);
	}

	/** UI-209: the AI Agent cards in nodes of this workflow's run that wait for a permission or had one answered. */
	private async nodePermissions(t: IFoundTicket): Promise<IWebNodePermission[]> {
		const home = this.home();
		const out: IWebNodePermission[] = [];
		for (const key of webPermissionAnswers.keys()) {
			const k = parsePermissionKey(key);
			if (k?.kind === 'node' && this.ownsPermissionKey(t, key)) {
				const live = aiAgentLiveRuns.get(key);
				out.push({ node_id: k.nodeId, node_label: this.nodeLabel(k.runId, k.nodeId), card_id: k.cardId, ...await webPermissionAnswers.stateOf(key, home, live?.result ? undefined : live?.protection) });
			}
		}
		return out;
	}

	private nodeLabel(runId: string, nodeId: string): string {
		return maskSecretsInTextForWeb(this.workflowExecution.getRun(runId)?.nodeStates?.[nodeId]?.nodeLabel || nodeId);
	}

	/** UI-209: the key of a request (or a left-out call) of this ticket; refused when it is not this ticket's. */
	private async permissionKey(workspaceId: string, ticketId: string, target: WebAccessTarget): Promise<string> {
		const t = await this.find(workspaceId, ticketId);
		const key = webPermissionAnswers.keyOf(target);
		if (!key) {
			throw new Error('This request is not waiting any more.');
		}
		if (!this.ownsPermissionKey(t, key)) {
			throw new Error(`This request does not belong to ${t.ticketId}. Nothing was answered.`);
		}
		return key;
	}

	/** permission.answer (UI-209): a button of the request a card of this ticket waits on. The first answer wins. */
	async permissionAnswer(workspaceId: string, ticketId: string, requestId: string, action: string): Promise<unknown> {
		return webPermissionAnswers.answer(await this.permissionKey(workspaceId, ticketId, { type: 'request', id: requestId }), requestId, action);
	}

	/** permission.access (UI-209): "Allow access…" of a card's request or left-out call; the PIN is checked here. */
	async permissionAccess(workspaceId: string, ticketId: string, target: WebAccessTarget, pin: string | undefined, cancel: boolean): Promise<unknown> {
		return webPermissionAnswers.access(await this.permissionKey(workspaceId, ticketId, target), target, pin, cancel, this.home());
	}

	/** permission.grant (UI-209): the access panel's choice for a card's request or left-out call. */
	async permissionGrant(workspaceId: string, ticketId: string, target: WebAccessTarget, choice: unknown): Promise<unknown> {
		return webPermissionAnswers.grant(await this.permissionKey(workspaceId, ticketId, target), target, choice);
	}

	/** permission.waiting (UI-209): every request waiting now, oldest first, and where the website shows it. */
	async permissionsWaiting(): Promise<{ waiting: IWebWaitingPermission[] }> {
		const all = permissionRequests.all();
		const home = this.home();
		const safe = (text: string) => webSafeText(text, home);
		for (const id of [...this.permissionPlaces.keys()].filter(x => !all.some(r => r.id === x))) {
			this.permissionPlaces.delete(id);
		}
		const waiting: IWebWaitingPermission[] = [];
		for (const r of all) {
			let place = this.permissionPlaces.get(r.id);
			if (!place) {
				place = await this.permissionPlace(r.key, safe).catch(() => ({ where: 'On your computer' }));
				this.permissionPlaces.set(r.id, place);
			}
			// answered while its place was looked up: not waiting any more
			if (permissionRequests.isWaiting(r.id)) {
				const w = webPermissionRequest(r, undefined, 0, safe);
				waiting.push({ id: r.id, heading: w.plain?.title ?? w.heading, icon: w.icon, who: safe(r.who), ...place });
			}
		}
		return { waiting };
	}

	private async permissionPlace(key: string, safe: (text: string) => string): Promise<Pick<IWebWaitingPermission, 'where' | 'open'>> {
		const k = parsePermissionKey(key);
		if (k?.kind === 'chat') {
			const list = await this.commandService.executeCommand<IWebChatListResult>(AGENT_CENTRAL_WEB_CHAT_LIST_COMMAND_ID);
			return { where: list?.chats.find(c => c.id === k.sessionId)?.title || 'Chat', open: { session_id: k.sessionId } };
		}
		if (k?.kind === 'node') {
			const node = this.nodeLabel(k.runId, k.nodeId);
			for (const folder of this.workflowFoldersOf(k.runId)) {
				const t = await this.ticketOfFolder(URI.parse(folder));
				if (t) {
					return { where: `${safe(t.name)} · ${node}`, open: { workspace_id: t.workspaceId, ticket_id: t.ticketId, node_id: k.nodeId, card_id: k.cardId } };
				}
			}
			return { where: node };
		}
		const t = k ? await this.ticketOfFolder(URI.file(k.folder)) : undefined;
		return t && k ? { where: safe(t.name), open: { workspace_id: t.workspaceId, ticket_id: t.ticketId, card_id: k.cardId } } : { where: 'On your computer' };
	}

	/** The ticket kept in `folder`, when a managed workspace has it (so the website can open it). */
	private async ticketOfFolder(folder: URI): Promise<{ workspaceId: string; ticketId: string; name: string } | undefined> {
		const root = await this.workspacesService.findWorkspaceRootUri(folder);
		const code = root ? await this.workspacesService.resolveWorkspaceCode(root) : undefined;
		if (!root || !code) {
			return undefined;
		}
		const want = ticketKeyOf(folder.toString());
		const walk = (nodes: readonly ITicketSubtreeNode[], folders: readonly ITicketSubtreeFolder[] | undefined): ITicketSubtreeNode | undefined => {
			for (const n of nodes) {
				const hit = n.resource && ticketKeyOf(n.resource.toString()) === want ? n : walk(n.children, n.folders);
				if (hit) {
					return hit;
				}
			}
			for (const f of folders ?? []) {
				const hit = walk(f.children, f.folders);
				if (hit) {
					return hit;
				}
			}
			return undefined;
		};
		const summary = await this.workspacesService.getTicketSubtreeSummary(root);
		const node = walk(summary.children, summary.folders);
		return node?.ticketId ? { workspaceId: `${code}-0000`, ticketId: node.ticketId, name: node.title ? `${node.ticketId} ${node.title}` : node.ticketId } : undefined;
	}

	/** The workflow run the Workflow Editor's toolbar acts on (the active run of the workflow folder). */
	private async activeWorkflowRun(t: IFoundTicket) {
		try {
			await this.workflowExecution.loadRunsForWorkflow(t.folder);
		} catch { /* no runs */ }
		return this.workflowExecution.getActiveRun(t.folder);
	}

	/** UI-195: the run state of each card that has one now (AI Agent cards: their live run; cards run from the web). */
	private async cardsRunState(t: IFoundTicket, key: string): Promise<Record<string, IWebCardRunState>> {
		const out: Record<string, IWebCardRunState> = {};
		let cards: IWebRunnableCard[] = [];
		try {
			cards = await this.cardsOf(t);
		} catch {
			cards = [];
		}
		for (const card of cards) {
			const id = card.id || card.label || '';
			if (!id) {
				continue;
			}
			const web = this.webCardRuns.get(`${key}#${id}`);
			const live = (card.type || '').toLowerCase() === 'ai_agent' ? aiAgentLiveRuns.get(aiAgentLiveRuns.cardKey(t.folder.fsPath, id)) : undefined;
			const protection = live?.result ? undefined : live?.protection;
			const mask = await protection?.masker();
			const permission = live ? cardPermissionForWeb(await webPermissionAnswers.stateOf(live.key, this.home(), protection)) : {};
			const agent = live ? { ...agentCardStateForWeb(live, text => maskSecretsInTextForWeb(mask ? mask(text) : text)), ...permission } : undefined;
			if (!web && !agent) {
				if ((card.type || '').toLowerCase() === 'ai_agent' && await this.fileService.exists(joinPath(t.folder, ...runInProgressPath(id))) && await this.storedAgentProgress(t, card)) {
					// CI-248: its last run was interrupted (AnyAgent closed or stopped working): Continue goes on from it
					out[id] = { state: 'stopped', can_continue: true };
				}
				continue;
			}
			const webState: IWebCardRunState | undefined = web ? {
				state: web.state,
				from_web: true,
				started_at: new Date(web.startedAt).toISOString(),
				...(web.endedAt ? { ended_at: new Date(web.endedAt).toISOString() } : {}),
				...(web.message ? { message: web.message } : {})
			} : undefined;
			// a live AI Agent run wins while it runs; after it, the web run's end words (with Continue from the card)
			if (agent && (agent.state === 'running' || agent.state === 'waiting')) {
				out[id] = { ...agent, ...(web?.state === 'running' ? { from_web: true } : {}) };
			} else if (webState) {
				out[id] = { ...webState, ...(agent?.can_continue ? { can_continue: true } : {}), ...permission };
			} else if (agent) {
				out[id] = agent;
			}
		}
		return out;
	}

	/** getRunState: live run, the web run's end, the run history and whether the web may run the ticket. */
	async runState(workspaceId: string, ticketId: string): Promise<unknown> {
		const t = await this.find(workspaceId, ticketId);
		const key = ticketRunKey(t.folder);
		const live = this.runActivity.getLiveRun(t.folder);
		const history = await this.runActivity.getHistory().catch(() => []);
		const now = Date.now();
		const refused = this.refusal(t);
		const webRun = this.webRuns.get(key);
		// UI-195: what the web may stop or resume, and each card's run
		const workflowRun = isWorkflowTicketType(t.node?.type) ? workflowRunForWeb(await this.activeWorkflowRun(t)) : undefined;
		const cards = await this.cardsRunState(t, key);
		const nodePermissions = await this.nodePermissions(t);
		// UI-197: the decisions this ticket (or its workflow's run) waits on, and the ones that ended lately
		const owner = await this.decisionOwner(t);
		const decisions = this.decisions.getPending().filter(p => decisionBelongsTo(p, owner)).map(p => decisionForWeb(p, maskSecretsInTextForWeb));
		const decisionsEnded = this.decisions.listEnded().filter(e => now - e.endedAt < WEB_DECISION_END_KEPT_MS && decisionBelongsTo(e.entry, owner)).slice(-5).map(e => decisionEndForWeb(e, maskSecretsInTextForWeb));
		return {
			workspace_id: workspaceId,
			ticket_id: t.ticketId,
			status: t.node?.status,
			can_run: !refused,
			...(refused ? { cannot_run_reason: refused } : {}),
			can_stop: webRun?.state === 'running' || !!workflowRun?.can_stop,
			...(workflowRun ? { workflow_run: workflowRun } : {}),
			cards,
			...(nodePermissions.length ? { node_permissions: nodePermissions } : {}),
			decisions,
			decisions_ended: decisionsEnded,
			live: live ? {
				state: live.state,
				tooltip: maskSecretsInTextForWeb(liveRunChipInput(live).tooltip),
				text: maskSecretsInTextForWeb(liveRunChipInput(live).text),
				step: live.step ? { index: live.step.index, total: live.step.total, label: live.step.label !== undefined ? maskSecretsInTextForWeb(live.step.label) : undefined } : undefined,
				waiting_at: live.waitingAt !== undefined ? maskSecretsInTextForWeb(live.waitingAt) : undefined,
				started_at: new Date(live.startedAt).toISOString(),
				run_by: maskSecretsInTextForWeb(live.runByName ? `${live.runBy ?? 'User'} (${live.runByName})` : (live.runBy ?? ''))
			} : null,
			web_run: webRun ? { state: webRun.state, started_at: new Date(webRun.startedAt).toISOString(), ended_at: webRun.endedAt ? new Date(webRun.endedAt).toISOString() : undefined, message: webRun.message } : null,
			runs: runHistoryForWeb(history, key, maskSecretsInTextForWeb, r => isRunInterrupted(r, rec => this.runActivity.isLive(rec.id), now))
		};
	}

	/**
	 * getWorkflow (UI-116): the canvas of a workflow ticket for the website. The flowchart file is the one the Workflow
	 * Editor opens (`.agents/workflow_flowchart.json`, or `.agents/sub_workflow.json` of a Sub-Workflow ticket) and the
	 * node states are those of the run the canvas shows (the workflow's active / latest run).
	 */
	async workflow(workspaceId: string, ticketId: string): Promise<unknown> {
		const w = await this.loadWorkflow(workspaceId, ticketId);
		return {
			workspace_id: workspaceId,
			ticket_id: w.ticketId,
			title: w.title,
			kind: w.kind,
			...(w.missing ? { empty_reason: 'This workflow has no canvas yet. Open it on the computer to draw one.' } : {}),
			...workflowForWeb(await this.oldRuns.answer(w.data, undefined, w.folder), w.run, w.mask)
		};
	}

	/**
	 * getWorkflowNode (UI-159 / ANYAG-0785): one node of the canvas getWorkflow shows, complete: its last run with the
	 * whole error, each card's last output and run log, and the node's lines of the run log (see workflowNodeForWeb).
	 */
	async workflowNode(workspaceId: string, ticketId: string, nodeId: string): Promise<unknown> {
		const w = await this.loadWorkflow(workspaceId, ticketId);
		const node = workflowNodeForWeb(await this.oldRuns.answer(w.data, undefined, w.folder), w.run, nodeId, w.mask);
		if (!node) {
			throw new Error(`The workflow ${w.ticketId} has no node with the ID '${nodeId}'. Refresh the page: the canvas may have changed.`);
		}
		return { workspace_id: workspaceId, ticket_id: w.ticketId, title: w.title, ...node };
	}

	/** UI-168: why the web may not change this ticket's Schedule, or undefined. */
	private scheduleRefusal(t: IFoundTicket): string | undefined {
		return webScheduleRefusal({ removed: t.node?.removed, category: t.node?.category, isWorkspace: t.isWorkspace, isWorkflow: isWorkflowTicketType(t.node?.type) || isSubWorkflowTicketType(t.node?.type) });
	}

	/** UI-168: the ticket's structure (Schedule cards), its ticket.md values and the scheduler's notes. */
	private async loadSchedule(t: IFoundTicket) {
		const ticket = await this.runtime.getTicket(t.workspaceUri, t.folder.toString());
		if (!ticket.success) {
			throw new Error(`Ticket ${t.ticketId} could not be read on the computer. Original error: ${ticket.error || 'unknown'}`);
		}
		const ticketMd = joinPath(t.folder, '.agents', 'ticket.md');
		const content = await readTicketFileResolved(this.fileService, ticketMd, { form: 'exact' });
		let stateText: string | undefined;
		try {
			stateText = (await this.fileService.readFile(joinPath(t.folder, '.agents', SCHEDULE_STATE_FILE_NAME))).value.toString();
		} catch {
			stateText = undefined;
		}
		return { fields: (ticket.schema?.fields ?? []) as unknown[], ticketMd, content, values: parseTicketMdValues(content).custom, state: parseScheduleStateFile(stateText) };
	}

	/** schedule.get (UI-168): the Schedule cards of a ticket, with their next run worked out on this computer. */
	async scheduleGet(workspaceId: string, ticketId: string): Promise<unknown> {
		const t = await this.find(workspaceId, ticketId);
		const refused = this.scheduleRefusal(t);
		if (t.isWorkspace) {
			return { workspace_id: workspaceId, ticket_id: t.ticketId, cards: [], can_change: false, cannot_change_reason: refused };
		}
		const s = await this.loadSchedule(t);
		return {
			workspace_id: workspaceId,
			ticket_id: t.ticketId,
			cards: scheduleCardsForWeb(s.fields, s.values, s.state, Date.now(), maskSecretsInTextForWeb),
			can_change: !refused,
			...(refused ? { cannot_change_reason: refused } : {}),
			...this.clockForWeb()
		};
	}

	/**
	 * schedule.set (UI-168): new settings (all six, checked) for the Schedule card `cardId` of a ticket. Only that card's
	 * settings change (a template ticket: its value in ticket.md; a Freestyle ticket: its structure, CI-330), recorded as
	 * `User (AnyAgent Web)`.
	 */
	async scheduleSet(workspaceId: string, ticketId: string, cardId: string, config: IScheduleComponentConfig): Promise<unknown> {
		const t = await this.find(workspaceId, ticketId);
		const refused = this.scheduleRefusal(t);
		if (refused) {
			throw new Error(refused);
		}
		const s = await this.loadSchedule(t);
		const field = findScheduleField(s.fields, cardId);
		if (!field) {
			const names = s.fields.filter(f => f && typeof f === 'object' && String((f as { type?: unknown }).type || '').toLowerCase() === 'schedule').map(f => `'${String((f as { id?: unknown }).id || '')}'`);
			throw new Error(`Ticket ${t.ticketId} has no Schedule card '${cardId}'.${names.length ? ` Its Schedule cards: ${names.join(', ')}.` : ' It has no Schedule card.'} Refresh the page: the ticket may have changed.`);
		}
		const key = scheduleValueKey(field, s.values);
		if (isFreestyleTicketType(t.node?.type)) {
			// CI-330: a Freestyle card has one set of settings, in the ticket's structure
			const now = scheduleCardsForWeb([field], s.values, s.state, Date.now(), maskSecretsInTextForWeb)[0];
			const changed = JSON.stringify(now.config) !== JSON.stringify(config);
			if (changed) {
				await this.saveFreestyleSchedule(t, String(field.id || ''), key, s, now.config, config);
				this.logService.info('[AnyAgentWeb] schedule.set: a Schedule card was changed from the website');
				this.notificationService.info(`The schedule '${field.label || field.id}' of ticket ${t.ticketId} was changed from AnyAgent Web.`);
			}
			const card = scheduleCardsForWeb([{ ...field, ...config }], undefined, s.state, Date.now(), maskSecretsInTextForWeb)[0];
			return { workspace_id: workspaceId, ticket_id: t.ticketId, saved: true, changed, card, ...this.clockForWeb() };
		}
		const value = scheduleValueForTicket(field, config);
		const before = s.values[key];
		const changed = (before ?? '{}').trim() !== value && !(before === undefined && value === '{}');
		if (changed) {
			await writeTicketFile(this.fileService, s.ticketMd, setTicketMdCustomValue(s.content, key, value), { kind: 'User', name: ANYAGENT_WEB_RUN_BY_NAME });
			this.logService.info('[AnyAgentWeb] schedule.set: a Schedule card was changed from the website');
			this.notificationService.info(`The schedule '${field.label || field.id}' of ticket ${t.ticketId} was changed from AnyAgent Web.`);
		}
		const values = { ...s.values, [key]: value };
		const card = scheduleCardsForWeb([field], values, s.state, Date.now(), maskSecretsInTextForWeb)[0];
		return { workspace_id: workspaceId, ticket_id: t.ticketId, saved: true, changed, card, ...this.clockForWeb() };
	}

	/** CI-330: the settings go into the structure, the card's value keeps no copy of them (it would win), the history says who did it. */
	private async saveFreestyleSchedule(t: IFoundTicket, fieldId: string, valueKey: string, s: { readonly ticketMd: URI; readonly content: string; readonly values: Readonly<Record<string, string>> }, before: IScheduleComponentConfig, config: IScheduleComponentConfig): Promise<void> {
		const schema = await readFreestyleSchema(this.fileService, t.folder);
		const field = schema?.fields?.find(f => f.id === fieldId);
		if (!schema || !field) {
			throw new Error(`The cards of ticket ${t.ticketId} could not be read on the computer. Nothing was saved.`);
		}
		const actor = { kind: 'User' as const, name: ANYAGENT_WEB_RUN_BY_NAME };
		applyFieldPatch(field, splitFreestyleCardValue('schedule', { ...config }).structure);
		await writeFreestyleSchema(this.fileService, t.folder, schema);
		const copies = winningValueCopies('schedule', s.values[valueKey]);
		if (copies) {
			await writeTicketFile(this.fileService, s.ticketMd, setTicketMdCustomValue(s.content, valueKey, JSON.stringify(copies.value)), actor);
		}
		const label = field.label || field.id;
		await recordTicketFieldChanges(this.fileService, joinPath(t.folder, '.agents'), [{ field: label, label, source: 'ticket.md', oldValue: JSON.stringify(before), newValue: JSON.stringify(config) }], actor);
		await touchTicketLastUpdated(this.fileService, s.ticketMd, actor);
	}

	/** The sound file of a ticket's Audio / TTS card, checked. */
	async ttsSoundFile(t: { readonly folder: URI; readonly ticketId: string }, audio: IWebAudioPath): Promise<{ readonly file: URI; readonly size: number; readonly mtime: number }> {
		const folder = joinPath(t.folder, WEB_AUDIO_FOLDER);
		const file = joinPath(folder, audio.name);
		const notFound = `The sound file "${audio.path}" of ticket ${t.ticketId} was not found on the computer. Make the sound again on the computer.`;
		let folderStat, fileStat;
		try {
			folderStat = await this.fileService.stat(folder);
			fileStat = await this.fileService.stat(file);
		} catch {
			throw new Error(notFound);
		}
		const refused = webAudioFileRefusal(audio.name, {
			folderIsLink: !!folderStat.isSymbolicLink, folderIsDirectory: folderStat.isDirectory,
			isLink: !!fileStat.isSymbolicLink, isFile: fileStat.isFile, size: fileStat.size
		});
		if (refused) {
			throw new Error(refused);
		}
		const head = await this.fileService.readFile(file, { position: 0, length: 16 });
		if (!looksLikeAudio(head.value.buffer)) {
			throw new Error(`"${audio.name}" is not a sound file (its content is not MP3, WAV, Ogg / Opus, FLAC, AAC, M4A or WebM), so it is not sent to the web.`);
		}
		return { file, size: fileStat.size, mtime: fileStat.mtime };
	}

	/**
	 * tts.audio (UI-171): one piece of the sound file `audio` (already checked: attachments/<sound file>) of a ticket.
	 * The attachments folder and the file must not be links; the file must be a sound file (first bytes) of at most
	 * 25 MB. Returns the piece as base64 with the file's size, so the web asks for the next piece until `done`.
	 */
	async ttsAudio(workspaceId: string, ticketId: string, audio: IWebAudioPath, offset: number): Promise<unknown> {
		const t = await this.find(workspaceId, ticketId);
		if (t.isWorkspace) {
			throw new Error('Sound can only be played from a ticket, not from the workspace itself.');
		}
		const { file, size } = await this.ttsSoundFile(t, audio);
		const piece = webAudioPiece(size, offset);
		if (!piece.ok) {
			throw new Error(piece.error);
		}
		const content = await this.fileService.readFile(file, { position: piece.value.offset, length: piece.value.length });
		const bytes: VSBuffer = content.value;
		return {
			workspace_id: workspaceId,
			ticket_id: t.ticketId,
			path: audio.path,
			name: audio.name,
			mime: audio.mime,
			size,
			offset: piece.value.offset,
			length: bytes.byteLength,
			done: piece.value.offset + bytes.byteLength >= size,
			data: encodeBase64(bytes)
		};
	}

	/** CI-336: one piece of the sound the template's Audio / TTS card was saved with (the desktop card plays it when the ticket has none of its own). */
	async ttsTemplateAudio(workspaceId: string, ticketId: string, cardId: string, offset: number): Promise<unknown> {
		const key = [workspaceId, ticketId, cardId].join('\n');
		let sound = offset > 0 && this.templateSound?.key === key ? this.templateSound : undefined;
		if (!sound) {
			const t = await this.find(workspaceId, ticketId);
			const ticket = await this.runtime.getTicket(t.workspaceUri, t.folder.toString());
			if (!ticket.success) {
				throw new Error(`Ticket ${t.ticketId} could not be read on the computer. Original error: ${ticket.error || 'unknown'}`);
			}
			const field = ttsFieldsOf({ schema_definition: ticket.schema }).find(f => String(f.id || f.label || '') === cardId);
			const found = parseTemplateSound(field?.ttsAudioDataUrl);
			if (!found) {
				throw new Error(`The sound of this card was not found on the computer. Make the sound again on the computer.`);
			}
			const bytes = decodeBase64(found.base64);
			const refused = webAudioFileRefusal(found.name, { folderIsLink: false, folderIsDirectory: true, isLink: false, isFile: true, size: bytes.byteLength });
			if (refused || !looksLikeAudio(bytes.buffer.subarray(0, 16))) {
				throw new Error(refused ?? 'The sound saved in the template is not a sound file, so it is not sent to the web.');
			}
			sound = { key, name: found.name, mime: found.mime, bytes };
		}
		const piece = webAudioPiece(sound.bytes.byteLength, offset);
		if (!piece.ok) {
			throw new Error(piece.error);
		}
		// kept only until its last piece is sent
		this.templateSound = piece.value.done ? undefined : sound;
		return {
			workspace_id: workspaceId, ticket_id: ticketId, card_id: cardId, name: sound.name, mime: sound.mime, size: sound.bytes.byteLength,
			offset: piece.value.offset, length: piece.value.length, done: piece.value.done,
			data: encodeBase64(sound.bytes.slice(piece.value.offset, piece.value.offset + piece.value.length))
		};
	}
	private templateSound: { readonly key: string; readonly name: string; readonly mime: string; readonly bytes: VSBuffer } | undefined;

	/** UI-168: this computer's date and time zone (the web's "Today" / "Tomorrow" and the time zone note). */
	private clockForWeb(): { today: string; tomorrow: string; time_zone: string } {
		const pad = (n: number) => (n < 10 ? `0${n}` : String(n));
		const day = (ms: number) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
		let zone = '';
		try {
			zone = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
		} catch {
			zone = '';
		}
		const now = Date.now();
		return { today: day(now), tomorrow: day(now + 86400000), time_zone: zone };
	}

	/** The flowchart file the Workflow Editor opens and the run its canvas shows (active / latest), plus the text mask. */
	async loadWorkflow(workspaceId: string, ticketId: string) {
		const t = await this.find(workspaceId, ticketId);
		const type = (t.node?.type || '').toLowerCase();
		const isSub = isSubWorkflowTicketType(t.node?.type);
		if (t.isWorkspace || (type !== 'workflow' && !isSub)) {
			throw new Error(`${t.ticketId} is not a workflow ticket, so it has no workflow canvas.`);
		}
		const file = isSub ? getSubWorkflowDefinitionUri(t.folder) : joinPath(t.folder, '.agents', 'workflow_flowchart.json');
		let raw: unknown = {};
		let missing = false;
		try {
			raw = JSON.parse((await this.fileService.readFile(file)).value.toString());
		} catch {
			missing = true;
		}
		const data = normalizeWorkflowFlowchart(raw);
		let run;
		if (!isSub) {
			try {
				await this.workflowExecution.loadRunsForWorkflow(t.folder);
			} catch { /* no runs */ }
			run = this.workflowExecution.getActiveRun(t.folder);
		} else {
			const def = await this.workflowExecution.loadSubWorkflowTicket(t.folder).catch(() => undefined);
			run = def ? this.workflowExecution.getActiveSubWorkflowRun(def.id) : undefined;
		}
		const roots = [t.workspaceUri.fsPath, t.workspaceUri.toString(), t.workspaceUri.path];
		const mask = (text: string) => maskSecretsInTextForWeb(stripLocalPaths(text, roots));
		return { folder: t.folder, ticketId: t.ticketId, title: t.node?.title !== undefined ? mask(t.node.title) : undefined, kind: isSub ? 'sub_workflow' : 'workflow', missing, data, run, mask };
	}
}
