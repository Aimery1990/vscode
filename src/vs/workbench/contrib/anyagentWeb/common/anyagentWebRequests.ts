/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * ANYAG-0573 (UI-108): what this computer does for a request from AnyAgent Web. ONLY these methods are answered; each
 * passes only its known parameters on (anything else in `params` is dropped), so a web request can never change a
 * ticket or call another tool. ANYAG-0590 (UI-113): the one exception is `runTicket`, which runs one ticket exactly like
 * its Run button (recorded as run by User, named "AnyAgent Web"); `getBoard` and `getRunState` only read.
 * ANYAG-0610 (UI-116): `getWorkflow` reads a workflow ticket's canvas (read only).
 * UI-159 (ANYAG-0785): `getWorkflowNode` reads ONE node of that canvas complete (its last run with the whole error, each
 * card's last output and log, the node's run log lines) for the web's node panel and its Copy buttons (read only).
 * CI-162: `memory.list` reads the long-term memories (User + current workspace) and `memory.delete` deletes one of
 * them (the user's own notes, like the desktop Memory panel's Delete; never a ticket or template); `memory.undo` undoes a
 * memory change the AI made in a web chat answer (the chat's "Memory updated" line, like its Undo on the desktop).
 * UI-156: `chat.list` lists the Agent Central chats of this computer and `chat.open` reads one (read only); `chat.send`
 * with a `session_id` continues that chat. CI-223: `chat.stop` stops the chat's running answer (like Stop on the computer).
 * UI-168 (ANYAG-0806): `schedule.get` reads the Schedule cards of one ticket and `schedule.set` changes the six Schedule
 * settings of ONE of them (checked with the desktop card's rules, recorded in the ticket history like a desktop edit,
 * by `User (AnyAgent Web)`); nothing else of the ticket can be changed (see anyagentWebSchedule.ts).
 * UI-171 (ANYAG-0813): `tts.audio` reads one piece of the sound file an Audio / TTS card made, only from the ticket's
 * own attachments folder, only sound files, at most 25 MB (see anyagentWebAudio.ts). Read only.
 * UI-193 (ANYAG-0938): `chat.send` may carry images and files (checked in agentCentralWebAttachments.ts); `chat.image`
 * reads one image kept with a chat (a plain file name of that chat's image folder; read only).
 * UI-194 (ANYAG-0939): `permission.answer` answers a permission request an Agent Central answer of that chat waits on
 * (the request's own buttons only); `permission.access` checks the PIN on this computer (never on the server) and then
 * gives the access panel; `permission.grant` applies the panel's choice (see agentCentralWebPermission.ts).
 * UI-195 (ANYAG-0940): the other Run controls: `runCard` runs one card of a ticket like its own Run button (an AI
 * Agent card's Continue with `continue: true`), `stopRun` stops a run the web may stop (an AI Agent card, a workflow
 * run, a ticket run started from the web) and `resumeWorkflow` goes on with a paused workflow run. They change no
 * setting or value of a ticket; workflow tickets can now be run with `runTicket` too (they run their flowchart).
 * CI-222 (ANYAG-0944): `memory.list` / `memory.delete` name the chat (`session_id`) and the group ("chat", "shared",
 * "workspace:<CODE>"); `memory.chat` changes ONE chat's memory: its base location (This chat or a folder on this
 * computer, checked there), Disconnect / Reconnect a place or one memory, delete this chat's memories (first the exact
 * files, then with confirm), Private on / off; `folders.list`
 * lists the folders of one folder for "Choose folder…" (read only, folders only, never protected ones).
 * UI-209 (ANYAG-1032): the permission methods also answer the request of an AI Agent card (a ticket's, or a workflow node's)
 * when `workspace_id` and `ticket_id` name it instead of `session_id`; `permission.waiting` lists what waits (read only).
 * UI-197 (ANYAG-0949): `answerDecision` answers a waiting Action Buttons (human decision) step with one of its own
 * options, or stops that run ("Stop this run"), like its buttons on the computer (see anyagentWebDecision.ts).
 * UI-208 (ANYAG-1026): `agent.steps` reads the steps of one chat answer or one AI Agent card (read only).
 * UI-236 (ANYAG-1184): `agent.graph` reads the graph of the tasks of one AI Agent card, or the inside of one task (read only).
 * UI-211 (ANYAG-1057): `agent.runs` lists the runs of an AI Agent card (a ticket's, or a workflow node's) and `agent.runLog`
 * reads the record of one of them in parts, by its ID in that list (read only).
 * UI-214 (ANYAG-1069): the `quiz.*` methods take a ticket's Quiz card: its questions (without the answers before Submit),
 * its password (CI-302: `quiz.unlock`, only compared, never logged), submit, play counts, try again, media and the AI's
 * score of a written answer; no question or setting can be changed (see anyagentWebQuiz.ts).
 */
import { AgentCentralThinking, parseThinking } from '../../centeredChat/common/agentCentralThinking.js';
import { IWebGraphRequest, readWebGraphRequest } from '../../aiAgent/common/webGraph.js';
import { IWebStepsRequest } from '../../aiAgent/common/webSteps.js';
import { IWebAgentCardRef, IWebRunLogRequest } from './anyagentWebRunLog.js';
import { URI } from '../../../../base/common/uri.js';
import { orderByPins, parseWorkspacePins } from '../../workspacesExplorer/common/workspacePins.js';
import { ITicketSubtreeFolder, ITicketSubtreeNode } from '../../workspacesExplorer/common/ticketSubtreeCount.js';
import { describeRunFolder } from '../../workflowsManager/common/workflowRunFolder.js';
import { checkWebScheduleSettings } from './anyagentWebSchedule.js';
import { parseWebMediaRequest, WebMediaRequest } from './anyagentWebMedia.js';
import { parseWebQuizRequest, WebQuizRequest } from './anyagentWebQuiz.js';
import { parseWebVoiceRequest, WebVoiceRequest } from './anyagentWebVoice.js';
import { isWebChatImageFile, IWebChatAttachment, parseWebChatAttachments } from '../../centeredChat/common/agentCentralWebAttachments.js';
import { IPendingChatMemory, parsePendingChatMemory } from '../../centeredChat/common/agentMemoryLocation.js';
import { checkWebAudioOffset, checkWebAudioPath, IWebAudioPath } from './anyagentWebAudio.js';
import { IScheduleComponentConfig } from '../../customModules/common/scheduleComponent.js';
import { describeRunRecordBy, describeRunRecordChecks, describeRunRecordOutcome, ITicketRunRecord } from '../../workflowsManager/common/ticketRunHistory.js';

export const ANYAGENT_WEB_METHODS: readonly string[] = ['listWorkspaces', 'getTree', 'getTicket', 'getHistory', 'chat.send', 'chat.poll', 'chat.list', 'chat.open', 'getBoard', 'runTicket', 'getRunState', 'getWorkflow', 'getWorkflowNode', 'memory.list', 'memory.delete', 'memory.undo', 'schedule.get', 'schedule.set', 'tts.audio', 'chat.image', 'permission.answer', 'permission.access', 'permission.grant', 'permission.waiting', 'runCard', 'stopRun', 'resumeWorkflow', 'memory.chat', 'folders.list', 'answerDecision', 'chat.transcribe', 'chat.models', 'chat.settings', 'chat.stop', 'agent.steps', 'agent.graph', 'agent.runs', 'agent.runLog', 'quiz.get', 'quiz.unlock', 'quiz.submit', 'quiz.play', 'quiz.again', 'quiz.media', 'quiz.score', 'media.info', 'media.piece', 'media.dictation'];

/** UI-113: the only method that changes something (it runs a ticket, like its Run button). */
export const ANYAGENT_WEB_RUN_METHOD = 'runTicket';

/** UI-113: the "Run By" name of a run started from AnyAgent Web (recorded as `User (AnyAgent Web)`). */
export const ANYAGENT_WEB_RUN_BY_NAME = 'AnyAgent Web';

export const NOT_ALLOWED_FROM_WEB = 'Not allowed from the web';

/** UI-201: a chat's model ({ credential_id, model_id }) and workspace (a code, '' / null for None), passed on as sent. */
export interface IWebChatSettingsParams {
	readonly model?: { readonly credential_id: string; readonly model_id: string };
	readonly workspace?: string;
}

/** UI-201: the model / workspace params of a request (undefined: none sent); their values are checked by the chat. */
export function webChatSettingsParams(p: Record<string, unknown>): IWebChatSettingsParams | undefined {
	const m = p.model && typeof p.model === 'object' && !Array.isArray(p.model) ? p.model as Record<string, unknown> : undefined;
	const model = m && typeof m.credential_id === 'string' && typeof m.model_id === 'string' ? { credential_id: m.credential_id.slice(0, 200), model_id: m.model_id.slice(0, 200) } : undefined;
	const workspace = p.workspace === null ? '' : typeof p.workspace === 'string' ? p.workspace.slice(0, 60) : undefined;
	return model || workspace !== undefined ? { ...(model ? { model } : {}), ...(workspace !== undefined ? { workspace } : {}) } : undefined;
}

/** UI-194: what "Allow access…" is for: a waiting request, or the left-out call of a step. */
export type IWebPermissionTarget = { readonly type: 'request'; readonly id: string } | { readonly type: 'leftOut'; readonly id: string };

/** UI-194: the chat, or (UI-209) the ticket whose AI Agent card or workflow run, a permission request belongs to. */
export type WebPermissionOwner = { readonly sessionId: string } | { readonly workspaceId: string; readonly ticketId: string };

const PLAIN_ID = /^[A-Za-z0-9_-]{1,120}$/;
/** CI-222: a group of the Memory list: "chat", "shared", "workspace:<CODE>". */
const MEMORY_GROUP = /^(?:chat|shared|workspace:[A-Za-z0-9_-]{1,40})$/;

/** UI-198 (ANYAG-0952): `chat.transcribe` sends a voice recording in parts; this computer transcribes it (anyagentWebVoice.ts). */
export type AnyAgentWebPlan =
	| { readonly kind: 'tool'; readonly toolId: string; readonly parameters: Record<string, unknown> }
	/** UI-193: `attachments` only when the message has some */
	| { readonly kind: 'chatSend'; readonly text: string; readonly sessionId?: string; readonly attachments?: readonly IWebChatAttachment[]; readonly thinking?: AgentCentralThinking; readonly memory?: IPendingChatMemory; readonly settings?: IWebChatSettingsParams }
	/** UI-201: the model list of a chat (read only), and a new model / workspace for a chat with messages */
	| { readonly kind: 'chatModels'; readonly sessionId?: string }
	/** CI-223: stop the running answer of a chat (its Stop on the website) */
	| { readonly kind: 'chatStop'; readonly sessionId: string }
	| { readonly kind: 'chatTryAgain'; readonly sessionId: string; readonly messageId: string }
	| { readonly kind: 'chatSettings'; readonly sessionId: string; readonly settings: IWebChatSettingsParams }
	/** UI-194 / UI-209: a permission request of a chat or of a ticket (or a step's left-out call): answer / PIN / grant */
	| ({ readonly kind: 'permissionAnswer'; readonly requestId: string; readonly action: string } & WebPermissionOwner)
	| ({ readonly kind: 'permissionAccess'; readonly target: IWebPermissionTarget; readonly pin?: string; readonly cancel?: boolean } & WebPermissionOwner)
	| ({ readonly kind: 'permissionGrant'; readonly target: IWebPermissionTarget; readonly choice: unknown } & WebPermissionOwner)
	/** UI-209: the requests waiting now, of every chat and card (read only; no path of a protected location) */
	| { readonly kind: 'permissionWaiting' }
	/** UI-198: a voice recording of the web chat (in parts), its transcription state, or dropping it */
	| { readonly kind: 'voice'; readonly request: WebVoiceRequest }
	/** UI-193: one image kept with a chat (read only) */
	| { readonly kind: 'chatImage'; readonly sessionId: string; readonly file: string }
	| { readonly kind: 'chatPoll'; readonly sessionId: string; readonly after?: string }
	/** UI-156: the chats of this computer, and the messages of one (the newest `limit` before the message `before`) */
	| { readonly kind: 'chatList' }
	| { readonly kind: 'chatOpen'; readonly sessionId: string; readonly before?: string; readonly limit?: number }
	| { readonly kind: 'memoryList'; readonly sessionId?: string }
	| { readonly kind: 'memoryDelete'; readonly sessionId?: string; readonly group: string; readonly name: string }
	| { readonly kind: 'memoryChat'; readonly sessionId: string; readonly action: string; readonly args: Record<string, unknown>; readonly draftId?: string }
	| { readonly kind: 'foldersList'; readonly path?: string }
	| { readonly kind: 'memoryUndo'; readonly sessionId: string; readonly messageId: string; readonly index: number }
	/** UI-113: the board (child tickets by status) of a ticket, the run of a ticket, and its run state / history */
	| { readonly kind: 'board' | 'run' | 'runState' | 'workflow'; readonly workspaceId: string; readonly ticketId: string }
	/** UI-159: one node of a workflow canvas, complete (read only) */
	| { readonly kind: 'workflowNode'; readonly workspaceId: string; readonly ticketId: string; readonly nodeId: string }
	/** UI-168: the Schedule cards of a ticket (read), and new settings for one of them (checked already) */
	| { readonly kind: 'scheduleGet'; readonly workspaceId: string; readonly ticketId: string }
	| { readonly kind: 'scheduleSet'; readonly workspaceId: string; readonly ticketId: string; readonly cardId: string; readonly config: IScheduleComponentConfig }
	/** UI-171: one piece of a TTS card's sound file (the path is checked already: attachments/<sound file>) */
	| { readonly kind: 'ttsAudio'; readonly workspaceId: string; readonly ticketId: string; readonly audio: IWebAudioPath; readonly offset: number }
	/** CI-336: the sound the template's card was saved with */
	| { readonly kind: 'ttsTemplateAudio'; readonly workspaceId: string; readonly ticketId: string; readonly cardId: string; readonly offset: number }
	/** CI-332: the file of an MP3 / MP4 Player card (read only) */
	| { readonly kind: 'media'; readonly request: WebMediaRequest }
	/** UI-195: run one card (Continue: an AI Agent card goes on from its stopped run), stop a run, resume a workflow run */
	| { readonly kind: 'runCard'; readonly workspaceId: string; readonly ticketId: string; readonly cardId: string; readonly continueRun: boolean }
	| { readonly kind: 'stopRun'; readonly workspaceId: string; readonly ticketId: string; readonly cardId?: string }
	| { readonly kind: 'resumeWorkflow'; readonly workspaceId: string; readonly ticketId: string }
	/** UI-197: answer a waiting human decision (one of its buttons), or "Stop this run" (stop: true) */
	| { readonly kind: 'answerDecision'; readonly workspaceId: string; readonly ticketId: string; readonly decisionId: string; readonly buttonId?: string; readonly stop: boolean }
	/** UI-208: the steps of a chat answer or of an AI Agent card (read only) */
	| { readonly kind: 'agentSteps'; readonly of: { readonly sessionId: string; readonly messageId: string } | { readonly workspaceId: string; readonly ticketId: string; readonly cardId: string }; readonly request: IWebStepsRequest }
	/** UI-211: the runs of an AI Agent card, and a part of the record of one of them (read only) */
	| { readonly kind: 'agentRuns'; readonly of: IWebAgentCardRef }
	| { readonly kind: 'agentGraph'; readonly of: IWebAgentCardRef; readonly request: IWebGraphRequest }
	| { readonly kind: 'agentRunLog'; readonly of: IWebAgentCardRef; readonly request: IWebRunLogRequest }
	/** UI-214: a Quiz card: read, submit, plays, try again, media, the AI's score of a written answer */
	| { readonly kind: 'quiz'; readonly request: WebQuizRequest }
	| { readonly kind: 'error'; readonly error: string };

function str(v: unknown): string | undefined {
	if (typeof v === 'string') {
		const t = v.trim();
		return t ? t : undefined;
	}
	if (typeof v === 'number' && Number.isFinite(v)) {
		return String(v);
	}
	return undefined;
}

function num(v: unknown): number | undefined {
	const n = typeof v === 'number' ? v : (typeof v === 'string' && v.trim() ? Number(v) : NaN);
	return Number.isFinite(n) ? n : undefined;
}

/** Only the given keys whose value is set. */
function pick(entries: Record<string, unknown>): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const [k, v] of Object.entries(entries)) {
		if (v !== undefined) {
			out[k] = v;
		}
	}
	return out;
}

/** Decides what to do for `method` with `params`; never throws. */
export function planAnyAgentWebRequest(method: string, params: unknown): AnyAgentWebPlan {
	if (!ANYAGENT_WEB_METHODS.includes(method)) {
		return { kind: 'error', error: NOT_ALLOWED_FROM_WEB };
	}
	const p = (params && typeof params === 'object' && !Array.isArray(params)) ? params as Record<string, unknown> : {};
	switch (method) {
		case 'listWorkspaces':
			return { kind: 'tool', toolId: 'anyagent_list_workspaces', parameters: {} };
		case 'getTree': {
			const workspaceId = str(p.workspace_id);
			if (!workspaceId) {
				return { kind: 'error', error: 'workspace_id is missing.' };
			}
			const depth = num(p.depth);
			if (depth !== undefined && (!Number.isInteger(depth) || depth < 1 || depth > 10)) {
				return { kind: 'error', error: 'depth must be a whole number from 1 to 10.' };
			}
			return { kind: 'tool', toolId: 'anyagent_query_workspace_tree', parameters: pick({ workspace_id: workspaceId, parent_ticket_id: str(p.ticket_id), max_depth: depth, query: str(p.query) }) };
		}
		case 'getTicket': {
			const ticketId = str(p.ticket_id);
			if (!ticketId) {
				return { kind: 'error', error: 'ticket_id is missing.' };
			}
			return { kind: 'tool', toolId: 'anyagent_get_ticket_data', parameters: pick({ workspace_id: str(p.workspace_id), ticket_id: ticketId }) };
		}
		case 'getHistory': {
			const ticketId = str(p.ticket_id);
			if (!ticketId) {
				return { kind: 'error', error: 'ticket_id is missing.' };
			}
			const limit = num(p.limit);
			return { kind: 'tool', toolId: 'anyagent_get_ticket_history', parameters: pick({ workspace_id: str(p.workspace_id), ticket_id: ticketId, since: str(p.since), field: str(p.field), limit: limit !== undefined ? Math.max(1, Math.min(500, Math.floor(limit))) : undefined }) };
		}
		case 'chat.send': {
			// UI-212: no new message: the last answer once more (the computer checks that it may)
			if (p.try_again !== undefined) {
				const [sessionId, messageId] = [str(p.session_id), str(p.try_again)];
				return sessionId && messageId ? { kind: 'chatTryAgain', sessionId, messageId } : { kind: 'error', error: 'session_id or try_again is missing.' };
			}
			const text = typeof p.text === 'string' ? p.text.trim() : '';
			// UI-193: images and files sent with the message (a message may be only files)
			const files = parseWebChatAttachments(p.attachments);
			if (!files.ok) {
				return { kind: 'error', error: files.error };
			}
			if (!text && !files.attachments.length) {
				return { kind: 'error', error: 'The message is empty.' };
			}
			// UI-196: the chat's Thinking level, chosen on the website (quick / standard / deep)
			const thinking = parseThinking(p.thinking);
			if (p.thinking !== undefined && !thinking) {
				return { kind: 'error', error: 'thinking must be quick, standard or deep.' };
			}
			const level = thinking ? { thinking } : {};
			// UI-200: what a new chat chose for its memory before this first message (applied when the chat is made)
			const pending = !str(p.session_id) ? parsePendingChatMemory(p.memory) : undefined;
			// UI-201: the chat's model and workspace (checked on this computer against its keys and workspaces)
			const settings = webChatSettingsParams(p);
			const extra = { ...level, ...(pending ? { memory: pending } : {}), ...(settings ? { settings } : {}) };
			return files.attachments.length ? { kind: 'chatSend', text, sessionId: str(p.session_id), attachments: files.attachments, ...extra } : { kind: 'chatSend', text, sessionId: str(p.session_id), ...extra };
		}
		case 'chat.stop': {
			const sessionId = str(p.session_id);
			return sessionId ? { kind: 'chatStop', sessionId } : { kind: 'error', error: 'session_id is missing.' };
		}
		case 'chat.models':
			return { kind: 'chatModels', ...(str(p.session_id) ? { sessionId: str(p.session_id) } : {}) };
		case 'chat.settings': {
			const sessionId = str(p.session_id);
			const settings = webChatSettingsParams(p);
			if (!sessionId) {
				return { kind: 'error', error: 'session_id is missing.' };
			}
			if (!settings) {
				return { kind: 'error', error: 'Nothing to change: send model and / or workspace.' };
			}
			return { kind: 'chatSettings', sessionId, settings };
		}
		case 'permission.waiting':
			return { kind: 'permissionWaiting' };
		case 'permission.answer':
		case 'permission.access':
		case 'permission.grant': {
			const sessionId = str(p.session_id);
			const requestId = str(p.request_id);
			const leftOutKey = str(p.left_out_key);
			const workspaceId = str(p.workspace_id);
			const ticketId = str(p.ticket_id);
			const owner: WebPermissionOwner | undefined = sessionId && PLAIN_ID.test(sessionId) ? { sessionId } : !sessionId && workspaceId && ticketId ? { workspaceId, ticketId } : undefined;
			if (!owner) {
				return { kind: 'error', error: 'session_id is missing.' };
			}
			if (method === 'permission.answer') {
				if (!requestId || !PLAIN_ID.test(requestId)) {
					return { kind: 'error', error: 'request_id is missing.' };
				}
				return { kind: 'permissionAnswer', ...owner, requestId, action: str(p.action) ?? '' };
			}
			const target: IWebPermissionTarget | undefined = requestId && PLAIN_ID.test(requestId) ? { type: 'request', id: requestId } : leftOutKey && PLAIN_ID.test(leftOutKey) ? { type: 'leftOut', id: leftOutKey } : undefined;
			if (!target) {
				return { kind: 'error', error: 'request_id or left_out_key is missing.' };
			}
			if (method === 'permission.grant') {
				return { kind: 'permissionGrant', ...owner, target, choice: p.choice };
			}
			// the PIN is passed on as typed (only digits); it is checked on this computer
			const pin = typeof p.pin === 'string' ? p.pin : undefined;
			return { kind: 'permissionAccess', ...owner, target, ...(pin !== undefined ? { pin } : {}), ...(p.cancel === true ? { cancel: true } : {}) };
		}
		case 'chat.transcribe': {
			const v = parseWebVoiceRequest(p);
			return v.ok ? { kind: 'voice', request: v.request } : { kind: 'error', error: v.error };
		}
		case 'chat.image': {
			const sessionId = str(p.session_id);
			if (!sessionId) {
				return { kind: 'error', error: 'session_id is missing.' };
			}
			if (!isWebChatImageFile(p.file)) {
				return { kind: 'error', error: 'file must be the name of an image kept with the chat.' };
			}
			return { kind: 'chatImage', sessionId, file: p.file };
		}
		case 'chat.poll': {
			const sessionId = str(p.session_id);
			if (!sessionId) {
				return { kind: 'error', error: 'session_id is missing.' };
			}
			return { kind: 'chatPoll', sessionId, after: str(p.after) };
		}
		case 'chat.list':
			return { kind: 'chatList' };
		case 'chat.open': {
			const sessionId = str(p.session_id);
			if (!sessionId) {
				return { kind: 'error', error: 'session_id is missing.' };
			}
			const limit = num(p.limit);
			if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 100)) {
				return { kind: 'error', error: 'limit must be a whole number from 1 to 100.' };
			}
			return { kind: 'chatOpen', sessionId, before: str(p.before), limit };
		}
		case 'memory.list': {
			const sessionId = str(p.session_id);
			return sessionId && PLAIN_ID.test(sessionId) ? { kind: 'memoryList', sessionId } : { kind: 'memoryList' };
		}
		case 'memory.delete': {
			const scope = str(p.scope);
			// CI-222: the group of the list ("chat", "shared", "workspace:<CODE>"); the old "user" scope is Shared
			const group = str(p.group) ?? (scope === 'user' ? 'shared' : scope === 'workspace' ? 'chat' : undefined);
			const name = str(p.name);
			const sessionId = str(p.session_id);
			if (!group || !MEMORY_GROUP.test(group)) {
				return { kind: 'error', error: 'group must be "chat", "shared" or "workspace:<CODE>".' };
			}
			if (!name) {
				return { kind: 'error', error: 'name is missing.' };
			}
			return { kind: 'memoryDelete', group, name, ...(sessionId && PLAIN_ID.test(sessionId) ? { sessionId } : {}) };
		}
		case 'memory.chat': {
			const draftId = str(p.draft_id);
			const sessionIdRaw = str(p.session_id);
			const action = str(p.action);
			// UI-200: a new chat (no message yet) names itself by its draft id: only its location can be looked at or picked
			if (!sessionIdRaw && draftId && PLAIN_ID.test(draftId) && (action === 'preview' || action === 'location')) {
				if (action === 'preview') {
					return { kind: 'memoryChat', sessionId: '', draftId, action, args: {} };
				}
				const kind = str(p.kind);
				if (kind !== 'chat' && kind !== 'folder') {
					return { kind: 'error', error: 'kind must be chat or folder.' };
				}
				const path = typeof p.path === 'string' ? p.path.slice(0, 1000) : '';
				if (kind === 'folder' && !path) {
					return { kind: 'error', error: 'path is missing.' };
				}
				return { kind: 'memoryChat', sessionId: '', draftId, action, args: kind === 'folder' ? { kind, path, ...(typeof p.new_folder === 'string' ? { new_folder: p.new_folder.slice(0, 200) } : {}), create: p.create === true } : { kind } };
			}
			const sessionId = sessionIdRaw;
			if (!sessionId || !PLAIN_ID.test(sessionId)) {
				return { kind: 'error', error: 'session_id is missing.' };
			}
			// only the known parameters of each action are passed on
			switch (action) {
				case 'location': {
					const kind = str(p.kind);
					if (kind !== 'chat' && kind !== 'folder') {
						return { kind: 'error', error: 'kind must be chat or folder.' };
					}
					const args: Record<string, unknown> = { kind };
					if (kind === 'folder') {
						const path = typeof p.path === 'string' ? p.path.slice(0, 1000) : '';
						if (!path) {
							return { kind: 'error', error: 'path is missing.' };
						}
						args.path = path;
						if (typeof p.new_folder === 'string') {
							args.new_folder = p.new_folder.slice(0, 200);
						}
						args.create = p.create === true;
					}
					return { kind: 'memoryChat', sessionId, action, args };
				}
				case 'disconnect':
				case 'reconnect': {
					const group = str(p.group);
					const name = str(p.name);
					if (!group || !MEMORY_GROUP.test(group)) {
						return { kind: 'error', error: 'group must be "chat", "shared" or "workspace:<CODE>".' };
					}
					return { kind: 'memoryChat', sessionId, action, args: name ? { group, name } : { group } };
				}
				case 'deleteAll': {
					const group = str(p.group);
					if (group && !MEMORY_GROUP.test(group)) {
						return { kind: 'error', error: 'group must be "chat", "shared" or "workspace:<CODE>".' };
					}
					return { kind: 'memoryChat', sessionId, action, args: { ...(group ? { group } : {}), confirm: p.confirm === true } };
				}
				case 'private': {
					const group = str(p.group);
					const name = str(p.name);
					if (!group || !MEMORY_GROUP.test(group) || !name) {
						return { kind: 'error', error: 'group and name are needed.' };
					}
					return { kind: 'memoryChat', sessionId, action, args: { group, name, private: p.private === true } };
				}
				default:
					return { kind: 'error', error: 'action must be location, disconnect, reconnect, deleteAll or private.' };
			}
		}
		case 'folders.list': {
			const path = typeof p.path === 'string' && p.path.trim() ? p.path.slice(0, 1000) : undefined;
			return path ? { kind: 'foldersList', path } : { kind: 'foldersList' };
		}
		case 'memory.undo': {
			const sessionId = str(p.session_id);
			const messageId = str(p.message_id);
			const index = num(p.index);
			if (!sessionId || !messageId) {
				return { kind: 'error', error: 'session_id and message_id are needed.' };
			}
			if (index === undefined || !Number.isInteger(index) || index < 0 || index > 100) {
				return { kind: 'error', error: 'index must be a whole number from 0.' };
			}
			return { kind: 'memoryUndo', sessionId, messageId, index };
		}
		case 'agent.steps': {
			const sessionId = str(p.session_id), messageId = str(p.message_id), workspaceId = str(p.workspace_id), ticketId = str(p.ticket_id), cardId = str(p.card_id);
			const of = sessionId && messageId ? { sessionId, messageId } : workspaceId && ticketId && cardId ? { workspaceId, ticketId, cardId } : undefined;
			if (!of) {
				return { kind: 'error', error: 'session_id and message_id, or workspace_id, ticket_id and card_id, are missing.' };
			}
			const from = num(p.from), step = num(p.step);
			if ([from, step].some(n => n !== undefined && (!Number.isInteger(n) || n < 0))) {
				return { kind: 'error', error: 'from and step must be whole numbers.' };
			}
			return { kind: 'agentSteps', of, request: { ...(from !== undefined ? { from } : {}), ...(step !== undefined ? { step } : {}), ...(p.full === true ? { full: true } : {}), ...(p.now === true ? { now: true } : {}) } };
		}
		case 'agent.graph': {
			const workspaceId = str(p.workspace_id), ticketId = str(p.ticket_id), cardId = str(p.card_id);
			if (!workspaceId || !ticketId || !cardId) {
				return { kind: 'error', error: 'workspace_id, ticket_id and card_id are needed.' };
			}
			const request = readWebGraphRequest(p);
			return request ? { kind: 'agentGraph', of: { workspaceId, ticketId, cardId }, request } : { kind: 'error', error: 'task, open, width or known is not valid.' };
		}
		case 'agent.runs':
		case 'agent.runLog': {
			const workspaceId = str(p.workspace_id), ticketId = str(p.ticket_id), cardId = str(p.card_id), nodeId = str(p.node_id);
			if (!workspaceId || !ticketId || !cardId) {
				return { kind: 'error', error: 'workspace_id, ticket_id and card_id are needed.' };
			}
			const of: IWebAgentCardRef = { workspaceId, ticketId, cardId, ...(nodeId ? { nodeId } : {}) };
			if (method === 'agent.runs') {
				return { kind: 'agentRuns', of };
			}
			const runId = str(p.run_id), copy = str(p.copy), from = num(p.from), to = num(p.to);
			if (!runId) {
				return { kind: 'error', error: 'run_id is missing.' };
			}
			if ([from, to].some(n => n !== undefined && (!Number.isInteger(n) || n < 0))) {
				return { kind: 'error', error: 'from and to must be whole numbers.' };
			}
			return { kind: 'agentRunLog', of, request: { runId, ...(copy ? { copy } : {}), ...(from !== undefined ? { from } : {}), ...(to !== undefined ? { to } : {}) } };
		}
		case 'getBoard':
		case 'runTicket':
		case 'getRunState':
		case 'getWorkflow': {
			const workspaceId = str(p.workspace_id);
			const ticketId = str(p.ticket_id);
			if (!workspaceId) {
				return { kind: 'error', error: 'workspace_id is missing.' };
			}
			if (!ticketId) {
				return { kind: 'error', error: 'ticket_id is missing.' };
			}
			return { kind: method === 'getBoard' ? 'board' : method === 'runTicket' ? 'run' : method === 'getWorkflow' ? 'workflow' : 'runState', workspaceId, ticketId };
		}
		case 'getWorkflowNode': {
			const workspaceId = str(p.workspace_id);
			const ticketId = str(p.ticket_id);
			const nodeId = str(p.node_id);
			if (!workspaceId) {
				return { kind: 'error', error: 'workspace_id is missing.' };
			}
			if (!ticketId) {
				return { kind: 'error', error: 'ticket_id is missing.' };
			}
			if (!nodeId) {
				return { kind: 'error', error: 'node_id is missing.' };
			}
			return { kind: 'workflowNode', workspaceId, ticketId, nodeId };
		}
		case 'schedule.get':
		case 'schedule.set': {
			const workspaceId = str(p.workspace_id);
			const ticketId = str(p.ticket_id);
			if (!workspaceId) {
				return { kind: 'error', error: 'workspace_id is missing.' };
			}
			if (!ticketId) {
				return { kind: 'error', error: 'ticket_id is missing.' };
			}
			if (method === 'schedule.get') {
				return { kind: 'scheduleGet', workspaceId, ticketId };
			}
			const cardId = typeof p.card_id === 'string' ? p.card_id.trim() : '';
			if (!cardId) {
				return { kind: 'error', error: 'card_id is missing (the id of the Schedule card).' };
			}
			const checked = checkWebScheduleSettings(p.settings);
			if (!checked.ok) {
				return { kind: 'error', error: checked.error };
			}
			return { kind: 'scheduleSet', workspaceId, ticketId, cardId, config: checked.config };
		}
		case 'tts.audio': {
			const workspaceId = str(p.workspace_id);
			const ticketId = str(p.ticket_id);
			if (!workspaceId) {
				return { kind: 'error', error: 'workspace_id is missing.' };
			}
			if (!ticketId) {
				return { kind: 'error', error: 'ticket_id is missing.' };
			}
			const cardId = p.path === undefined ? str(p.card_id) : undefined;
			if (cardId) {
				const at = checkWebAudioOffset(p.offset);
				return at.ok ? { kind: 'ttsTemplateAudio', workspaceId, ticketId, cardId, offset: at.value } : { kind: 'error', error: at.error };
			}
			const audio = checkWebAudioPath(p.path);
			if (!audio.ok) {
				return { kind: 'error', error: audio.error };
			}
			const offset = checkWebAudioOffset(p.offset);
			if (!offset.ok) {
				return { kind: 'error', error: offset.error };
			}
			return { kind: 'ttsAudio', workspaceId, ticketId, audio: audio.value, offset: offset.value };
		}
		case 'media.info':
		case 'media.piece':
		case 'media.dictation': {
			const m = parseWebMediaRequest(method, p);
			return m.ok ? { kind: 'media', request: m.request } : { kind: 'error', error: m.error };
		}
		case 'quiz.get':
		case 'quiz.unlock':
		case 'quiz.submit':
		case 'quiz.play':
		case 'quiz.again':
		case 'quiz.media':
		case 'quiz.score': {
			const q = parseWebQuizRequest(method, p);
			return q.ok ? { kind: 'quiz', request: q.request } : { kind: 'error', error: q.error };
		}
		case 'answerDecision': {
			const workspaceId = str(p.workspace_id);
			const ticketId = str(p.ticket_id);
			const decisionId = typeof p.decision_id === 'string' ? p.decision_id.trim() : '';
			const buttonId = typeof p.button_id === 'string' ? p.button_id.trim() : '';
			if (!workspaceId) {
				return { kind: 'error', error: 'workspace_id is missing.' };
			}
			if (!ticketId) {
				return { kind: 'error', error: 'ticket_id is missing.' };
			}
			if (!decisionId) {
				return { kind: 'error', error: 'decision_id is missing (the waiting decision to answer).' };
			}
			if (p.stop !== undefined && typeof p.stop !== 'boolean') {
				return { kind: 'error', error: 'stop must be true or false.' };
			}
			if (p.stop === true) {
				return buttonId ? { kind: 'error', error: 'Give either button_id or stop: true, not both.' } : { kind: 'answerDecision', workspaceId, ticketId, decisionId, stop: true };
			}
			if (!buttonId) {
				return { kind: 'error', error: 'button_id is missing (the id of the option to choose).' };
			}
			return { kind: 'answerDecision', workspaceId, ticketId, decisionId, buttonId, stop: false };
		}
		case 'runCard':
		case 'stopRun':
		case 'resumeWorkflow': {
			const workspaceId = str(p.workspace_id);
			const ticketId = str(p.ticket_id);
			if (!workspaceId) {
				return { kind: 'error', error: 'workspace_id is missing.' };
			}
			if (!ticketId) {
				return { kind: 'error', error: 'ticket_id is missing.' };
			}
			const cardId = typeof p.card_id === 'string' && p.card_id.trim() ? p.card_id.trim() : undefined;
			if (method === 'resumeWorkflow') {
				return { kind: 'resumeWorkflow', workspaceId, ticketId };
			}
			if (method === 'stopRun') {
				return cardId ? { kind: 'stopRun', workspaceId, ticketId, cardId } : { kind: 'stopRun', workspaceId, ticketId };
			}
			if (!cardId) {
				return { kind: 'error', error: 'card_id is missing (the id or title of the card to run).' };
			}
			if (p.continue !== undefined && typeof p.continue !== 'boolean') {
				return { kind: 'error', error: 'continue must be true or false.' };
			}
			return { kind: 'runCard', workspaceId, ticketId, cardId, continueRun: p.continue === true };
		}
	}
	return { kind: 'error', error: NOT_ALLOWED_FROM_WEB };
}

/** The tool's text answer as data (JSON when it is JSON). */
export function toolTextToResult(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return { text };
	}
}

/** One ticket of the tree the website shows. */
export interface IAnyAgentWebTreeNode {
	ticket_id: string;
	title: string;
	ticket_type: string;
	status: string;
	ticket_path: string;
	/** how many child tickets it has; `children` is empty when they were not read (deeper than the asked depth) */
	child_count: number;
	children: IAnyAgentWebTreeNode[];
	// UI-111 (ANYAG-0586): the tree look, added by the app when it knows the workspace (older apps send none of these)
	/** the status category from the ticket's template (colours the status chip) */
	status_category?: string;
	/** hidden in the tree unless "show removed items" is on */
	removed?: boolean;
	labels?: string[];
	/** the count pill (All Levels): `text`, plus `problems` / `total` when tickets below fail or are blocked */
	count_pill?: IAnyAgentWebCountPill;
	/** tooltip of the red failure marker */
	failure?: string;
	/** last run result of a ticket with Check cards */
	check_run?: { state: 'passed' | 'failed' | 'notRun'; tooltip: string };
	/** UI-197: how many decisions a run waits on here (the ticket's own Action Buttons, or its workflow's run) */
	waiting_decisions?: number;
	/**
	 * UI-138 (ANYAG-0694): `'folder'` for a plain folder row (no ticket.md), e.g. a workflow's CI-155 run folder holding
	 * the tickets one run made. `ticket_id` is then its Ticket Path (unique), `title` its folder name.
	 */
	node_kind?: 'folder';
	/** UI-138: set on a CI-155 run folder: "Run 3, started 2026-12-14 01:57" (the desktop row's RUN badge and tooltip). */
	run_folder?: string;
}

/** UI-111: the child count pill of a tree row, as the Workspaces tree shows it. */
export interface IAnyAgentWebCountPill {
	text: string;
	problems?: string;
	total?: string;
	tooltip: string;
	/**
	 * UI-170 (ANYAG-0811): the problem tickets below (failing or Blocked / Error category), in tree order, for the list a
	 * click on the red number opens; at most 50 (PROBLEM_LIST_CAP). `ancestors`: the ticket IDs from the workspace
	 * down to the ticket's parent, so the website can load and expand the path.
	 */
	problem_list?: IAnyAgentWebProblemTicket[];
}

export interface IAnyAgentWebProblemTicket {
	ticket_id: string;
	title: string;
	reason: string;
	kind: 'failing' | 'blocked';
	status?: string;
	status_category?: string;
	ancestors: string[];
}

const TREE_LINE = /^(\s*(?:[\u2502 ]   )*)[\u251c\u2514]\u2500\u2500 \[[^\]]*\] (\S+) \[([^\]]*)\] (.*) \(Status: (.*?)(?:, (\d+) sub-items)?\)(?: \[CURRENT FOCUS\])?$/;

/**
 * The text tree of queryWorkspaceTree (`tree_view`) as nested nodes. `basePath` is the Ticket Path the tree starts at
 * (`/` for the workspace). A line that does not look like a ticket is skipped.
 */
export function treeViewToNodes(treeView: string, basePath: string): IAnyAgentWebTreeNode[] {
	const roots: IAnyAgentWebTreeNode[] = [];
	const stack: { depth: number; node: IAnyAgentWebTreeNode }[] = [];
	const base = basePath && basePath !== '/' ? basePath.replace(/\/+$/, '') : '';
	for (const line of (treeView || '').split('\n')) {
		const m = TREE_LINE.exec(line);
		if (!m) {
			continue;
		}
		const depth = Math.max(0, Math.round((m[1].length - 2) / 4));
		while (stack.length > 0 && stack[stack.length - 1].depth >= depth) {
			stack.pop();
		}
		const parent = stack[stack.length - 1]?.node;
		const node: IAnyAgentWebTreeNode = {
			ticket_id: m[2],
			title: m[4],
			ticket_type: m[3],
			status: m[5],
			ticket_path: `${parent ? parent.ticket_path : base}/${m[2]}`,
			child_count: m[6] ? Number(m[6]) : 0,
			children: []
		};
		if (parent) {
			parent.children.push(node);
			parent.child_count = parent.children.length;
		} else {
			roots.push(node);
		}
		stack.push({ depth, node });
	}
	return roots;
}

/**
 * UI-138 (ANYAG-0694): the plain folders of the tree (UI-62 folders and CI-155 run folders, from the sub-tree summary)
 * as web tree nodes, with the tickets and folders inside them (all levels the summary has). The text tree of
 * queryWorkspaceTree lists ticket folders only, so without these a workflow whose run put its tickets into a run folder
 * showed no children on the web while the desktop tree showed the run folder with them. `pathOf` gives the Ticket Path
 * (`/A/B`) of a folder, undefined for one outside the workspace (skipped).
 */
export function webFolderNodes(folders: readonly ITicketSubtreeFolder[] | undefined, pathOf: (resource: URI) => string | undefined): IAnyAgentWebTreeNode[] {
	const out: IAnyAgentWebTreeNode[] = [];
	for (const f of folders ?? []) {
		const path = pathOf(f.resource);
		if (!path) {
			continue;
		}
		const children = [...webTicketNodes(f.children, pathOf), ...webFolderNodes(f.folders, pathOf)];
		const run = describeRunFolder(f.name);
		out.push({ ticket_id: path, title: f.name, ticket_type: 'folder', status: '', ticket_path: path, child_count: children.length, children, node_kind: 'folder', ...(run ? { run_folder: run } : {}) });
	}
	return out;
}

/** UI-138: the tickets of a sub-tree summary (inside a plain folder) as web tree nodes, their folders included. */
function webTicketNodes(nodes: readonly ITicketSubtreeNode[], pathOf: (resource: URI) => string | undefined): IAnyAgentWebTreeNode[] {
	const out: IAnyAgentWebTreeNode[] = [];
	for (const n of nodes) {
		const path = n.resource ? pathOf(n.resource) : undefined;
		const id = n.ticketId || (path ? path.split('/').pop() : undefined);
		if (!path || !id) {
			continue;
		}
		const children = [...webTicketNodes(n.children, pathOf), ...webFolderNodes(n.folders, pathOf)];
		out.push({ ticket_id: id, title: n.title || id, ticket_type: n.type || 'task', status: n.status || '', ticket_path: path, child_count: children.length, children, ...(n.removed ? { removed: true } : {}) });
	}
	return out;
}

/**
 * UI-138: adds the plain folders of each ticket whose children were read (`children.length === child_count`; a ticket
 * on the last level gets them when the website loads that level) after its child tickets, like the desktop tree lists
 * them. `foldersOf(ticketPath)` gives the summary's folders of a ticket. Folder nodes already added are not walked again.
 */
export function addWebFolderNodes(nodes: IAnyAgentWebTreeNode[], foldersOf: (ticketPath: string) => readonly ITicketSubtreeFolder[] | undefined, pathOf: (resource: URI) => string | undefined): void {
	for (const node of nodes) {
		if (node.node_kind === 'folder') {
			continue;
		}
		addWebFolderNodes(node.children, foldersOf, pathOf);
		if (node.children.length !== node.child_count) {
			continue;
		}
		const folders = webFolderNodes(foldersOf(node.ticket_path), pathOf);
		if (folders.length) {
			node.children.push(...folders);
			node.child_count = node.children.length;
		}
	}
}

/** What getTree answers: the nodes, plus where the tree starts (no local folder paths). */
export function treeResultForWeb(toolResult: unknown): unknown {
	const r = (toolResult && typeof toolResult === 'object') ? toolResult as Record<string, unknown> : {};
	const basePath = typeof r.base_ticket_path === 'string' ? r.base_ticket_path : '/';
	const treeView = typeof r.tree_view === 'string' ? r.tree_view : '';
	return { workspace_id: r.workspace_id, base_ticket_path: basePath, max_depth: r.max_depth, nodes: treeViewToNodes(treeView, basePath), tree_view: treeView };
}

/** The id the Managed Workspaces panel pins a workspace by (its `getCanonicalId`): the lower-cased folder path. */
function workspacePinId(entry: unknown): string {
	const path = (entry && typeof entry === 'object') ? (entry as Record<string, unknown>).path : undefined;
	return typeof path === 'string' ? path.toLowerCase() : '';
}

/**
 * ANYAG-0588 (UI-112): what listWorkspaces answers, in the order of the desktop's Managed Workspaces panel: the pinned
 * workspaces first (earliest pin on top, marked `pinned: true`), then the others in the panel's order. Workspaces whose
 * folder is gone (`missing`) are not in the panel; they stay last and are never marked pinned. `pinsRaw` is the stored
 * value of WORKSPACE_PINS_STORAGE_KEY. Anything that is not a workspace list is returned as it is.
 */
export function workspacesResultForWeb(toolResult: unknown, pinsRaw: string | undefined): unknown {
	if (!toolResult || typeof toolResult !== 'object' || Array.isArray(toolResult)) {
		return toolResult;
	}
	const r = toolResult as Record<string, unknown>;
	if (!Array.isArray(r.workspaces)) {
		return toolResult;
	}
	const isMissing = (w: unknown) => !!(w && typeof w === 'object' && (w as Record<string, unknown>).missing);
	const shown = r.workspaces.filter(w => !isMissing(w));
	const missing = r.workspaces.filter(w => isMissing(w));
	const pins = parseWorkspacePins(pinsRaw);
	const pinned = new Set(pins.map(p => p.id));
	const ordered = orderByPins(shown, pins, workspacePinId).map(w => {
		if (w && typeof w === 'object' && pinned.has(workspacePinId(w))) {
			return { ...(w as Record<string, unknown>), pinned: true };
		}
		return w;
	});
	return { ...r, workspaces: [...ordered, ...missing] };
}

// ---------------------------------------------------------------------------------------------------------------------
// UI-113 (ANYAG-0590): running a ticket from the web
// ---------------------------------------------------------------------------------------------------------------------

/**
 * Whether a ticket may be run from the web: like the tree's "Run Ticket" menu item, not a workspace, a workflow, a
 * Sub-Workflow ticket or a removed ticket. Returns the reason when it may not.
 */
export function webRunRefusal(ticket: { readonly type?: string; readonly removed?: boolean; readonly category?: string; readonly isWorkspace?: boolean; readonly isSubWorkflow?: boolean }): string | undefined {
	const type = (ticket.type || '').toLowerCase();
	if (ticket.isWorkspace || type === 'workspace') {
		return 'A workspace cannot be run. Open one of its tickets and run that.';
	}
	// UI-195: a workflow ticket runs its flowchart (like its Run button on the computer); a Sub-Workflow runs when a node calls it
	if (ticket.isSubWorkflow) {
		return 'A Sub-Workflow runs when a workflow node calls it. Run that workflow instead.';
	}
	if (ticket.removed || ticket.category === 'Removed') {
		return 'This ticket is removed, so it cannot be run.';
	}
	return undefined;
}

/** One run of a ticket's run history as the website shows it. */
export interface IAnyAgentWebRunRecord {
	readonly run_number?: number;
	readonly outcome: string;
	/** "Run succeeded", "Run failed at \"<step>\"", "Waiting for a person", "Interrupted" (the Records view's words) */
	readonly outcome_text: string;
	readonly started_at: string;
	readonly ended_at?: string;
	readonly run_by: string;
	readonly checks?: string;
	readonly failed_step?: string;
	/** The error as the run list shows it (at most {@link WEB_RUN_ERROR_SHOWN} characters). */
	readonly error?: string;
	/** UI-160 (ANYAG-0789): the whole error (Copy copies it), only when `error` is shortened. */
	readonly error_full?: string;
	readonly waiting_at?: string;
}

/** The run list on the website shows at most this much of a run's error; Copy copies the whole error (error_full). */
export const WEB_RUN_ERROR_SHOWN = 2000;
/** UI-160: a run's whole error for Copy is cut only past this (then it says how much was left out). */
export const WEB_RUN_ERROR_FULL_MAX = 200_000;

/** At most this many runs (newest first) of a ticket go to the website. */
export const WEB_RUN_HISTORY_MAX = 20;

/**
 * The runs of one ticket (its folder key, see ticketRunKey) for the website: newest first, at most
 * {@link WEB_RUN_HISTORY_MAX}; `mask` hides secrets in the free text (error, step names). No local paths are sent.
 */
export function runHistoryForWeb(records: readonly ITicketRunRecord[], ticketKey: string, mask: (text: string) => string, isInterrupted: (r: ITicketRunRecord) => boolean = () => false): IAnyAgentWebRunRecord[] {
	const key = ticketKey.replace(/\/+$/, '');
	return records
		.filter(r => r.ticketPath.replace(/\/+$/, '') === key)
		.slice()
		.sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))
		.slice(0, WEB_RUN_HISTORY_MAX)
		.map(r => {
			const out: { -readonly [K in keyof IAnyAgentWebRunRecord]?: IAnyAgentWebRunRecord[K] } = {
				run_number: r.runNumber,
				outcome: r.outcome,
				outcome_text: mask(describeRunRecordOutcome(r, isInterrupted(r))),
				started_at: r.startedAt,
				ended_at: r.endedAt,
				run_by: mask(describeRunRecordBy(r))
			};
			const checks = describeRunRecordChecks(r);
			if (checks) {
				out.checks = mask(checks);
			}
			if (r.failedStep) {
				out.failed_step = mask(r.failedStep);
			}
			if (r.error) {
				const e = mask(r.error);
				out.error = e.length > WEB_RUN_ERROR_SHOWN ? `${e.slice(0, WEB_RUN_ERROR_SHOWN)}…` : e;
				if (e.length > WEB_RUN_ERROR_SHOWN) {
					// UI-160: the run list shows the beginning; its Copy copies the whole error
					out.error_full = e.length > WEB_RUN_ERROR_FULL_MAX ? `${e.slice(0, WEB_RUN_ERROR_FULL_MAX)}\n\n[Cut here: ${e.length - WEB_RUN_ERROR_FULL_MAX} more characters are on the computer.]` : e;
				}
			}
			if (r.waitingAt) {
				out.waiting_at = mask(r.waitingAt);
			}
			for (const k of Object.keys(out) as (keyof typeof out)[]) {
				if (out[k] === undefined) {
					delete out[k];
				}
			}
			return out as IAnyAgentWebRunRecord;
		});
}

// ---------------------------------------------------------------------------------------------------------------------
// UI-113 (ANYAG-0590): the board (child tickets by status) for the web
// ---------------------------------------------------------------------------------------------------------------------

/** A board card as the ticket page's Board mode reads it (ITicketBoardCard without its folder). */
export interface IBoardCardInput {
	readonly ticketId: string;
	readonly title?: string;
	readonly type?: string;
	readonly status?: string;
	readonly removed: boolean;
	readonly priority?: string;
	readonly labels: readonly string[];
	readonly subtasks: { readonly done: number; readonly total: number };
	readonly failure?: { readonly reasons: readonly string[] };
	readonly checkRun?: { readonly state: 'passed' | 'failed' | 'notRun'; readonly tooltip: string };
	readonly agent?: string;
	/** UI-50: the Running chip of a child that runs now. */
	readonly live?: { readonly state: 'running' | 'waiting'; readonly text: string; readonly tooltip: string };
}

export interface IBoardInput {
	/** The board's lifecycle (the union of the children's template statuses). */
	readonly statuses: { readonly statuses: readonly string[]; getCategory(status: string): string };
	readonly labelDefs: readonly { readonly name: string; readonly color: string }[];
	readonly cards: readonly IBoardCardInput[];
	readonly parent: { readonly ticketId: string; readonly title: string; readonly status?: string; readonly category?: string; readonly breadcrumb: readonly string[] };
}

/**
 * What getBoard answers: the parent (board header), the lifecycle (status → category, lifecycle order), the label
 * colours and every direct child as a card. The website groups them with the same rules as the desktop board
 * (ticketBoardModel.ts) so its filters work without asking again. `mask` hides secrets in the free text.
 */
export function boardForWeb(input: IBoardInput, mask: (text: string) => string): unknown {
	const p = input.parent;
	return {
		parent: { ticket_id: p.ticketId, title: mask(p.title), status: p.status, category: p.category, breadcrumb: p.breadcrumb.map(mask) },
		lifecycle: input.statuses.statuses.map(status => ({ status, category: input.statuses.getCategory(status) })),
		label_defs: input.labelDefs.map(l => ({ name: mask(l.name), color: l.color })),
		cards: input.cards.map(c => pick({
			ticket_id: c.ticketId,
			title: c.title !== undefined ? mask(c.title) : undefined,
			type: c.type,
			status: c.status,
			removed: c.removed,
			priority: c.priority,
			labels: c.labels.map(mask),
			subtasks: { done: c.subtasks.done, total: c.subtasks.total },
			failure: c.failure ? c.failure.reasons.map(mask) : undefined,
			check_run: c.checkRun ? { state: c.checkRun.state, tooltip: mask(c.checkRun.tooltip) } : undefined,
			agent: c.agent !== undefined ? mask(c.agent) : undefined,
			live: c.live ? { state: c.live.state, text: c.live.text, tooltip: mask(c.live.tooltip) } : undefined
		}))
	};
}
