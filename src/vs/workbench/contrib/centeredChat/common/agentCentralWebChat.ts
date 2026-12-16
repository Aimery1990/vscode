/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import type { IWebChatProgress } from './agentCentralProgress.js';

/**
 * ANYAG-0573 (UI-108): Agent Central conversations that come from AnyAgent Web (the user's phone browser). The website
 * can only read, so such a conversation gives the model ONLY these read tools; any other tool the model asks for is not
 * run (Agent Central runs tool calls without asking, so nobody could confirm a change made from the web).
 */
export const AGENT_CENTRAL_WEB_READ_TOOL_IDS: readonly string[] = [
	'anyagent_list_workspaces',
	'anyagent_query_workspace_tree',
	'anyagent_get_ticket_data',
	'anyagent_get_ticket_history',
	// CI-162 (ANYAG-0708): searching the saved chats only reads them
	'anyagent_search_chat_history',
];

/**
 * CI-161: long-term memory works from AnyAgent Web too ("remember ..." / "forget ..." from the phone): it changes only
 * the user's own memory notes, never tickets, templates or workflows.
 */
export const AGENT_CENTRAL_WEB_MEMORY_TOOL_IDS: readonly string[] = [
	'anyagent_memory_list',
	'anyagent_memory_read',
	'anyagent_memory_write',
];

export const AGENT_CENTRAL_WEB_TOOL_IDS: readonly string[] = [...AGENT_CENTRAL_WEB_READ_TOOL_IDS, ...AGENT_CENTRAL_WEB_MEMORY_TOOL_IDS];

/** Internal commands (not in the Command Palette) that the AnyAgent Web connector uses to chat through Agent Central. */
export const AGENT_CENTRAL_WEB_CHAT_SEND_COMMAND_ID = '_anyagent.agentCentral.webChat.send';
export const AGENT_CENTRAL_WEB_CHAT_POLL_COMMAND_ID = '_anyagent.agentCentral.webChat.poll';
/** CI-162: the Memory list of AnyAgent Web (read + delete only, like the desktop Memory panel without editing). */
export const AGENT_CENTRAL_WEB_MEMORY_LIST_COMMAND_ID = '_anyagent.agentCentral.webMemory.list';
export const AGENT_CENTRAL_WEB_MEMORY_DELETE_COMMAND_ID = '_anyagent.agentCentral.webMemory.delete';
/** CI-162: Undo of a memory change shown under a web chat answer ("Memory updated: <name>"). */
export const AGENT_CENTRAL_WEB_MEMORY_UNDO_COMMAND_ID = '_anyagent.agentCentral.webMemory.undo';

export function isAgentCentralWebTool(toolId: string): boolean {
	return AGENT_CENTRAL_WEB_TOOL_IDS.includes(toolId);
}

/** What the model reads (as the tool result) and the user sees when a web conversation asks for a tool that changes things. */
export function webToolRefusal(toolId: string): string {
	return `Not run: ${toolId} is not available in a conversation from AnyAgent Web, which can only read. Tell the user to make this change in AnyAgent on the computer.`;
}

/** Added to the system prompt of a web conversation. */
export const AGENT_CENTRAL_WEB_PROMPT = `=== THIS CONVERSATION COMES FROM ANYAGENT WEB ===
The user is writing from AnyAgent Web (a phone or browser away from the computer). In this conversation you can only READ: ${AGENT_CENTRAL_WEB_READ_TOOL_IDS.join(', ')}. The one exception is long-term memory: ${AGENT_CENTRAL_WEB_MEMORY_TOOL_IDS.join(', ')} work here as usual (remember / forget what the user asks). Do not create, change, delete, move or run anything, even when other instructions above say to do it without asking. When the user asks for a change, say that it has to be done in AnyAgent on the computer. Keep answers short (a phone screen).`;

export interface IWebChatMessage {
	readonly id: string;
	readonly role: 'user' | 'assistant';
	readonly text: string;
	/** false while the computer is still writing this reply */
	readonly done: boolean;
	/** CI-162: the memory writes of this answer (the "Memory updated: <name>" lines; Undo goes through memory.undo) */
	readonly memory_changes?: readonly IWebMemoryChangeLine[];
	/**
	 * UI-154: the steps of this answer: while it is written the status line (step, what happens now, seconds, tokens)
	 * and the finished rows; when it is done the summary line ("8 steps · 12 tool calls · 46 s · 31k tokens").
	 */
	readonly progress?: IWebChatProgress;
}

/** CI-162: one "Memory updated" line of a web chat answer (no file text is sent; the computer keeps it for Undo). */
export interface IWebMemoryChangeLine {
	/** Its place in the answer's list (memory.undo names it by message id + index). */
	readonly index: number;
	readonly name: string;
	readonly scope: 'user' | 'workspace';
	readonly done: 'added' | 'updated' | 'deleted';
	/** "added to User memory", "updated in Workspace memory", ... (the desktop line's words) */
	readonly detail: string;
	readonly undone: boolean;
}

/** CI-162: the memory change lines of an answer for the website (undefined when it has none). */
export function webMemoryChangeLines(changes: readonly { readonly name: string; readonly scope: 'user' | 'workspace'; readonly done: 'added' | 'updated' | 'deleted'; readonly undone?: boolean }[] | undefined, describe: (c: { scope: 'user' | 'workspace'; done: 'added' | 'updated' | 'deleted' }) => string): IWebMemoryChangeLine[] | undefined {
	if (!Array.isArray(changes) || !changes.length) {
		return undefined;
	}
	return changes.filter(c => c && typeof c.name === 'string').map((c, index) => ({ index, name: c.name, scope: c.scope, done: c.done, detail: describe(c), undone: !!c.undone }));
}

export interface IWebChatSendResult {
	readonly session_id: string;
	readonly message_id: string;
}

export interface IWebChatPollResult {
	readonly session_id: string;
	/** true while the computer is still writing a reply */
	readonly busy: boolean;
	readonly messages: IWebChatMessage[];
	/** CI-162: the chat's summary for the AI; the website shows the divider after the message `after_message_id` */
	readonly summary?: IWebChatSummary;
}

/** CI-162: what the website needs to show the CI-160 divider "Earlier messages are summarized for the AI" + View summary. */
export interface IWebChatSummary {
	/** The divider's words (the desktop's AGENT_CENTRAL_SUMMARY_DIVIDER_TEXT). */
	readonly divider_text: string;
	/** The whole summary (View summary shows it, Copy copies all of it). */
	readonly text: string;
	/** The summary covers the first `covered_count` messages. */
	readonly covered_count: number;
	/** The divider goes after this message (the last one the summary covers). */
	readonly after_message_id: string;
	readonly updated_at: number;
}

/**
 * CI-162: the summary info of a web chat for the website: undefined when the chat has no usable summary or the last
 * covered message has no id (the website could not place the divider).
 */
export function webChatSummary(messages: readonly { readonly id?: string }[], summary: { readonly text: string; readonly coveredCount: number; readonly updatedAt: number } | undefined, dividerText: string): IWebChatSummary | undefined {
	if (!summary || typeof summary.text !== 'string' || !summary.text.trim()) {
		return undefined;
	}
	const covered = Math.min(Math.floor(Number(summary.coveredCount)) || 0, messages.length);
	const last = covered > 0 ? messages[covered - 1]?.id : undefined;
	if (!last) {
		return undefined;
	}
	return { divider_text: dividerText, text: summary.text, covered_count: covered, after_message_id: last, updated_at: Number(summary.updatedAt) || 0 };
}

// ---------------------------------------------------------------------------------------------------------------------
// CI-162: the Memory list of AnyAgent Web
// ---------------------------------------------------------------------------------------------------------------------

export interface IWebMemoryItem {
	readonly name: string;
	readonly description: string;
	readonly type: string;
	readonly created: string;
	readonly updated: string;
	/** The whole memory file (front matter and text): what Copy copies, like the desktop panel's Copy. */
	readonly file_text: string;
	/** The source as the desktop panel shows it: `Chat "<title>" <date>` for a chat, else the source text. */
	readonly source: string;
	readonly body: string;
}

export interface IWebMemoryGroup {
	readonly scope: 'user' | 'workspace';
	/** `User` or `Workspace: <name> (<code>)`, the desktop panel's group title */
	readonly label: string;
	/** The folder, with the home folder shown as `~` */
	readonly folder?: string;
	readonly memories: readonly IWebMemoryItem[];
	readonly error?: string;
}

export interface IWebMemoryList {
	/** The desktop's "Use memory" switch (shown read only on the web). */
	readonly enabled: boolean;
	readonly groups: readonly IWebMemoryGroup[];
}

/** A folder for the website: the home folder becomes `~` (the website never gets the user's account name). */
export function webFolderPath(folder: string, home: string | undefined): string {
	const h = (home || '').replace(/[\\/]+$/, '');
	if (h && (folder === h || folder.startsWith(`${h}/`) || folder.startsWith(`${h}\\`))) {
		return `~${folder.slice(h.length)}`;
	}
	return folder;
}

/** The source line of a memory for the website (a chat source shows as the desktop's link text). */
export function webMemorySource(source: string, parseChat: (s: string) => { title: string; date: string } | undefined): string {
	const chat = parseChat(source || '');
	return chat ? `Chat "${chat.title}" ${chat.date}` : (source || 'Unknown');
}

/**
 * The messages after the message `after` (all messages when `after` is empty or unknown). A reply that is still being
 * written is always returned again (its text grows), so the website polls with the id of its last finished message.
 */
export function webChatMessagesAfter(messages: readonly IWebChatMessage[], after: string | undefined): IWebChatMessage[] {
	if (!after) {
		return [...messages];
	}
	const index = messages.findIndex(m => m.id === after);
	if (index === -1) {
		return [...messages];
	}
	const rest = messages.slice(index + 1);
	const current = messages[index];
	return current.done ? rest : [current, ...rest];
}
