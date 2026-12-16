/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { maskSecretsInTextForWeb } from '../../workspacesExplorer/common/aiSecretMask.js';
import type { IWebChatProgress } from './agentCentralProgress.js';
import { chatDisplayName, IAgentCentralSessionUse, lastUsedAt, sessionsByRecentUse } from './agentCentralSessions.js';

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
	// CI-178 (ANYAG-0784): the runs and run logs of a ticket (read only)
	'anyagent_read_run_log',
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
/** UI-156: the list of this computer's chats, and one chat's messages, for the website (read only). */
export const AGENT_CENTRAL_WEB_CHAT_LIST_COMMAND_ID = '_anyagent.agentCentral.webChat.list';
export const AGENT_CENTRAL_WEB_CHAT_OPEN_COMMAND_ID = '_anyagent.agentCentral.webChat.open';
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
	/** UI-156: the time the computer shows under the message ("14:02") */
	readonly time?: string;
	/** UI-156: the tag above a user message on the computer (e.g. "AnyAgent Web", or the ticket it was about) */
	readonly tag?: string;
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

// ---------------------------------------------------------------------------------------------------------------------
// UI-156 (ANYAG-0768): the website lists the Agent Central chats of this computer, opens one and continues it
// ---------------------------------------------------------------------------------------------------------------------

/** One chat in the website's list (only chats with messages, the one used last first, like History). */
export interface IWebChatListItem {
	readonly id: string;
	/** The name History shows (the user's name for it, else the title from the first message). */
	readonly title: string;
	/** When it was last used (ms since 1970). */
	readonly updated_at: number;
	readonly message_count: number;
	/** 'web' when it was started from AnyAgent Web, else 'computer'. */
	readonly started_on: 'web' | 'computer';
}

export interface IWebChatListResult {
	/** How many chats the computer has (the list may show fewer, see {@link WEB_CHAT_LIST_MAX}). */
	readonly total: number;
	readonly chats: readonly IWebChatListItem[];
}

/** The most chats sent in one list. */
export const WEB_CHAT_LIST_MAX = 200;

/** The chats for the website's list. `home` is the home folder (shown as `~`). */
export function webChatList<T extends IAgentCentralSessionUse & { readonly title?: string; readonly source?: string }>(sessions: readonly T[], home: string | undefined): IWebChatListResult {
	const listed = sessionsByRecentUse(sessions);
	return {
		total: listed.length,
		chats: listed.slice(0, WEB_CHAT_LIST_MAX).map(s => ({
			id: s.id,
			title: webSafeText(chatDisplayName(s), home),
			updated_at: lastUsedAt(s),
			message_count: s.messages?.length ?? 0,
			started_on: s.source === 'web' ? 'web' : 'computer'
		}))
	};
}

/** A message text longer than this is cut in the middle on the website (the whole text stays on the computer). */
export const WEB_CHAT_TEXT_MAX = 8000;
/** The messages chat.open sends at first; "Show earlier messages" asks for the ones before. */
export const WEB_CHAT_OPEN_LIMIT = 30;
/** The most characters of message text one chat.open sends (older messages are left for "Show earlier messages"). */
export const WEB_CHAT_OPEN_MAX_CHARS = 120_000;

const WEB_TOOL_BLOCK_START = /^> \*\*AI Invoking Tool:\*\* `([^`]+)`/;

/**
 * An answer as the website shows it: each run of tool blocks (the quoted "AI Invoking Tool" blocks with parameters and
 * result, see _runChatToolCall) becomes one line naming the tools, e.g. `[Tools used: anyagent_get_ticket_data,
 * anyagent_query_workspace_tree x2 (failed)]`. The step rows (UI-154) say what each tool did.
 */
export function webShortenToolBlocks(text: string): string {
	const lines = String(text ?? '').split('\n');
	const out: string[] = [];
	let i = 0;
	while (i < lines.length) {
		if (!WEB_TOOL_BLOCK_START.test(lines[i])) {
			out.push(lines[i]);
			i++;
			continue;
		}
		const tools: { name: string; failed: boolean }[] = [];
		while (i < lines.length && (lines[i].startsWith('>') || (lines[i].trim() === '' && WEB_TOOL_BLOCK_START.test(lines.slice(i + 1).find(l => l.trim() !== '') ?? '')))) {
			const m = WEB_TOOL_BLOCK_START.exec(lines[i]);
			if (m) {
				tools.push({ name: m[1], failed: false });
			} else if (/^> \*\*(Tool Failed|Tool Error|Not run):?\*\*/.test(lines[i]) && tools.length) {
				tools[tools.length - 1].failed = true;
			}
			i++;
		}
		const names: { label: string; count: number }[] = [];
		for (const t of tools) {
			const label = t.failed ? `${t.name} (failed)` : t.name;
			const last = names[names.length - 1];
			if (last && last.label === label) {
				last.count++;
			} else {
				names.push({ label, count: 1 });
			}
		}
		out.push(`[Tools used: ${names.map(n => n.count > 1 ? `${n.label} x${n.count}` : n.label).join(', ')}]`);
	}
	return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** Pictures in a text: a Markdown image becomes `[Image: <alt>]`, a bare data URL `[Image]` (never the picture's bytes). */
export function webImagePlaceholders(text: string): string {
	return String(text ?? '')
		.replace(/!\[([^\]]*)\]\(([^)\s]*)(?:\s+"[^"]*")?\)/g, (_m, alt: string) => alt.trim() ? `[Image: ${alt.trim()}]` : '[Image]')
		.replace(/data:image\/[A-Za-z0-9.+-]+;base64,[A-Za-z0-9+/=]{16,}/g, '[Image]');
}

/** The home folder in a text shown as `~` (the website never gets the user's account name or full local paths). */
export function webHideHomeFolder(text: string, home: string | undefined): string {
	const h = (home || '').replace(/[\\/]+$/, '');
	if (!h || h.length < 2 || !text) {
		return text;
	}
	return text.split(h).join('~');
}

/** Any text of a chat as the website may see it: the home folder as `~`, key / token shapes masked. */
export function webSafeText(text: string, home: string | undefined): string {
	return maskSecretsInTextForWeb(webHideHomeFolder(String(text ?? ''), home));
}

/** A long message cut in the middle, with a note (the whole message stays on the computer). */
export function webCutLongText(text: string, max = WEB_CHAT_TEXT_MAX): string {
	if (text.length <= max) {
		return text;
	}
	const head = Math.floor(max * 0.6);
	const tail = max - head;
	return `${text.slice(0, head)}\n\n[... ${text.length - max} characters not shown here; the whole message is in Agent Central on the computer ...]\n\n${text.slice(text.length - tail)}`;
}

/** A message text for the website: tool blocks shortened (answers), pictures as placeholders, home as `~`, secrets masked, long text cut. */
export function webChatText(role: 'user' | 'assistant', text: string, home: string | undefined): string {
	let t = String(text ?? '');
	if (role === 'assistant') {
		t = webShortenToolBlocks(t);
	}
	return webCutLongText(webSafeText(webImagePlaceholders(t), home));
}

/** The id of a saved message for the website: its own id (web messages have one), else its place in the chat. */
export function webMessageId(message: { readonly id?: string }, index: number): string {
	return message.id || `m${index}`;
}

export interface IWebChatOpenResult {
	readonly session_id: string;
	readonly title: string;
	readonly started_on: 'web' | 'computer';
	/** true while the computer is still writing a reply in this chat */
	readonly busy: boolean;
	readonly messages: IWebChatMessage[];
	/** How many earlier messages are not sent ("Show earlier messages" asks for them with `before`). */
	readonly earlier_count: number;
	readonly summary?: IWebChatSummary;
}

/**
 * The part of a chat's messages chat.open sends: the newest `limit` messages before the message `before` (all when it is
 * empty or unknown), fewer when their text passes `maxChars` (at least one is always sent).
 */
export function webChatWindow(messages: readonly IWebChatMessage[], before: string | undefined, limit = WEB_CHAT_OPEN_LIMIT, maxChars = WEB_CHAT_OPEN_MAX_CHARS): { messages: IWebChatMessage[]; earlier_count: number } {
	let end = messages.length;
	if (before) {
		const i = messages.findIndex(m => m.id === before);
		if (i !== -1) {
			end = i;
		}
	}
	let start = end;
	let chars = 0;
	while (start > 0 && end - start < limit) {
		const size = messages[start - 1].text.length;
		if (start < end && chars + size > maxChars) {
			break;
		}
		chars += size;
		start--;
	}
	return { messages: messages.slice(start, end), earlier_count: start };
}
