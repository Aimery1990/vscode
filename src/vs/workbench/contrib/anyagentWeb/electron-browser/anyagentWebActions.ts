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
import { writeTicketFile } from '../../workspacesExplorer/browser/ticketChangeRecorder.js';
import { readTicketFileResolved } from '../../workspacesExplorer/browser/ticketFieldFiles.js';
import { parseTicketMdValues } from '../../workspacesExplorer/common/ticketCustomValues.js';
import { encodeBase64, VSBuffer } from '../../../../base/common/buffer.js';
import { IWebAudioPath, looksLikeAudio, WEB_AUDIO_FOLDER, webAudioFileRefusal, webAudioPiece } from '../common/anyagentWebAudio.js';
import { findScheduleField, scheduleCardsForWeb, scheduleValueForTicket, scheduleValueKey, setTicketMdCustomValue, webScheduleRefusal } from '../common/anyagentWebSchedule.js';

/** A ticket of a managed workspace, found by its ID. */
interface IFoundTicket {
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
}

export class AnyAgentWebActions {
	private readonly webRuns = new Map<string, IWebRun>();

	constructor(
		private readonly details: AnyAgentWebDetails,
		@IWorkspacesExplorerService private readonly workspacesService: IWorkspacesExplorerService,
		@IFileService private readonly fileService: IFileService,
		@ITicketRunActivityService private readonly runActivity: ITicketRunActivityService,
		@ITicketWorkflowRuntimeService private readonly runtime: ITicketWorkflowRuntimeService,
		@INotificationService private readonly notificationService: INotificationService,
		@ILogService private readonly logService: ILogService,
		@IWorkflowExecutionService private readonly workflowExecution: IWorkflowExecutionService
	) { }

	private async find(workspaceId: string, ticketId: string): Promise<IFoundTicket> {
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

	private refusal(t: IFoundTicket): string | undefined {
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
		if (this.runActivity.getLiveRun(t.folder) || this.webRuns.get(key)?.state === 'running') {
			throw new Error(`${t.ticketId} is already running on the computer.`);
		}
		const webRun: IWebRun = { startedAt: Date.now(), state: 'running' };
		this.webRuns.set(key, webRun);
		this.logService.info('[AnyAgentWeb] runTicket: a run was started from the website');
		this.notificationService.info(`Running Ticket '${t.ticketId}' (started from AnyAgent Web)...`);
		this.runtime.runTicket({ workspaceUri: t.workspaceUri, ticketIdOrPath: t.folder.toString(), runBy: 'User', runByName: ANYAGENT_WEB_RUN_BY_NAME }).then(result => {
			const summary = summarizeTicketRunForTool({ ...result, ticketId: result.ticketId || t.ticketId }, `User (${ANYAGENT_WEB_RUN_BY_NAME})`);
			const message = describeTicketRunForTool(summary);
			webRun.state = result.status === 'waiting' ? 'waiting' : result.status === 'stopped' ? 'stopped' : result.success ? 'succeeded' : 'failed';
			webRun.endedAt = Date.now();
			webRun.message = maskSecretsInTextForWeb(message);
			this.notificationService.notify({ severity: result.success || result.status === 'waiting' ? Severity.Info : Severity.Warning, message: `${message} (started from AnyAgent Web)` });
		}, err => {
			webRun.state = 'failed';
			webRun.endedAt = Date.now();
			webRun.message = maskSecretsInTextForWeb(`The run failed: ${err instanceof Error ? err.message : String(err)}`);
			this.notificationService.warn(`Ticket '${t.ticketId}' (started from AnyAgent Web): ${err instanceof Error ? err.message : String(err)}`);
		});
		return { started: true, ticket_id: t.ticketId, started_at: new Date(webRun.startedAt).toISOString() };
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
		return {
			workspace_id: workspaceId,
			ticket_id: t.ticketId,
			status: t.node?.status,
			can_run: !refused,
			...(refused ? { cannot_run_reason: refused } : {}),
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
			...workflowForWeb(w.data, w.run, w.mask)
		};
	}

	/**
	 * getWorkflowNode (UI-159 / ANYAG-0785): one node of the canvas getWorkflow shows, complete: its last run with the
	 * whole error, each card's last output and run log, and the node's lines of the run log (see workflowNodeForWeb).
	 */
	async workflowNode(workspaceId: string, ticketId: string, nodeId: string): Promise<unknown> {
		const w = await this.loadWorkflow(workspaceId, ticketId);
		const node = workflowNodeForWeb(w.data, w.run, nodeId, w.mask);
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
	 * value in ticket.md changes, through the shared ticket write path (recorded as `User (AnyAgent Web)`).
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
		const piece = webAudioPiece(fileStat.size, offset);
		if (!piece.ok) {
			throw new Error(piece.error);
		}
		const head = await this.fileService.readFile(file, { position: 0, length: 16 });
		if (!looksLikeAudio(head.value.buffer)) {
			throw new Error(`"${audio.name}" is not a sound file (its content is not MP3, WAV, Ogg / Opus, FLAC, AAC, M4A or WebM), so it is not sent to the web.`);
		}
		const content = await this.fileService.readFile(file, { position: piece.value.offset, length: piece.value.length });
		const bytes: VSBuffer = content.value;
		return {
			workspace_id: workspaceId,
			ticket_id: t.ticketId,
			path: audio.path,
			name: audio.name,
			mime: audio.mime,
			size: fileStat.size,
			offset: piece.value.offset,
			length: bytes.byteLength,
			done: piece.value.offset + bytes.byteLength >= fileStat.size,
			data: encodeBase64(bytes)
		};
	}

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
	private async loadWorkflow(workspaceId: string, ticketId: string) {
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
		return { ticketId: t.ticketId, title: t.node?.title !== undefined ? mask(t.node.title) : undefined, kind: isSub ? 'sub_workflow' : 'workflow', missing, data, run, mask };
	}
}
