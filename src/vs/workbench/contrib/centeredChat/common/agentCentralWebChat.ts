/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { PROTECTED_NOT_RECORDED } from '../../aiAgent/common/protectedRecord.js';
import { maskSecretsInTextForWeb } from '../../workspacesExplorer/common/aiSecretMask.js';
import { expandFullTexts, IChatFullText } from './agentCentralFullText.js';
import type { IWebChatProgress } from './agentCentralProgress.js';
import { chatDisplayName, IAgentCentralSessionUse, lastUsedAt, sessionsByRecentUse } from './agentCentralSessions.js';
import { splitAnswerAndSteps } from './agentCentralConclusion.js';
import type { IWebChatAttachmentShown } from './agentCentralWebAttachments.js';
import type { IWebNotAllowed, IWebPermissionAnswered, IWebPermissionRequest } from './agentCentralWebPermission.js';
import type { MemoryScope } from './agentMemory.js';

/**
 * ANYAG-0573 (UI-108): Agent Central conversations that come from AnyAgent Web (the user's phone browser) are answered
 * by Agent Central on this computer. CI-223 (ANYAG-0960): such an answer runs exactly like a desktop answer: the same
 * tools and tool groups, Thinking levels, limits and permission rules (Agent Central's settings, the CI-216 / CI-217
 * grants, protected locations, the PIN). A request for permission shows on the website (UI-194) and on the computer;
 * the first answer wins. Before CI-223 a web conversation had only read tools and refused every change.
 */

/** Internal commands (not in the Command Palette) that the AnyAgent Web connector uses to chat through Agent Central. */
export const AGENT_CENTRAL_WEB_CHAT_SEND_COMMAND_ID = '_anyagent.agentCentral.webChat.send';
export const AGENT_CENTRAL_WEB_CHAT_POLL_COMMAND_ID = '_anyagent.agentCentral.webChat.poll';
/** CI-223: Stop of a chat's running answer from the website (like the Stop of Agent Central on the computer). */
export const AGENT_CENTRAL_WEB_CHAT_STOP_COMMAND_ID = '_anyagent.agentCentral.webChat.stop';
/** UI-212: Try again on the last answer (its model could not be reached). */
export const AGENT_CENTRAL_WEB_CHAT_TRY_AGAIN_COMMAND_ID = '_anyagent.agentCentral.webChat.tryAgain';
/** UI-156: the list of this computer's chats, and one chat's messages, for the website (read only). */
export const AGENT_CENTRAL_WEB_CHAT_LIST_COMMAND_ID = '_anyagent.agentCentral.webChat.list';
export const AGENT_CENTRAL_WEB_CHAT_OPEN_COMMAND_ID = '_anyagent.agentCentral.webChat.open';
/** UI-193: one image kept with a chat, for the website (read only). */
export const AGENT_CENTRAL_WEB_CHAT_IMAGE_COMMAND_ID = '_anyagent.agentCentral.webChat.image';
/** UI-208: the steps of one answer. */
export const AGENT_CENTRAL_WEB_CHAT_STEPS_COMMAND_ID = '_anyagent.agentCentral.webChat.steps';
/** UI-201: the model list of a chat, and a new model / workspace for a chat. */
export const AGENT_CENTRAL_WEB_CHAT_MODELS_COMMAND_ID = '_anyagent.agentCentral.webChat.models';
export const AGENT_CENTRAL_WEB_CHAT_SETTINGS_COMMAND_ID = '_anyagent.agentCentral.webChat.settings';
/** UI-194: a permission request of a chat answered from the website; its "Allow access…" (PIN, then the panel). */
export const AGENT_CENTRAL_WEB_PERMISSION_ANSWER_COMMAND_ID = '_anyagent.agentCentral.webPermission.answer';
export const AGENT_CENTRAL_WEB_PERMISSION_ACCESS_COMMAND_ID = '_anyagent.agentCentral.webPermission.access';
export const AGENT_CENTRAL_WEB_PERMISSION_GRANT_COMMAND_ID = '_anyagent.agentCentral.webPermission.grant';
/** CI-162: the Memory list of AnyAgent Web (read + delete only, like the desktop Memory panel without editing). */
export const AGENT_CENTRAL_WEB_MEMORY_LIST_COMMAND_ID = '_anyagent.agentCentral.webMemory.list';
export const AGENT_CENTRAL_WEB_MEMORY_DELETE_COMMAND_ID = '_anyagent.agentCentral.webMemory.delete';
/** CI-162: Undo of a memory change shown under a web chat answer ("Memory updated: <name>"). */
export const AGENT_CENTRAL_WEB_MEMORY_UNDO_COMMAND_ID = '_anyagent.agentCentral.webMemory.undo';
/** CI-222: a web chat's memory: where it goes, the answer of a "now goes to" line, delete all, Private. */
export const AGENT_CENTRAL_WEB_MEMORY_CHAT_COMMAND_ID = '_anyagent.agentCentral.webMemory.chat';
/** CI-222: the folder browser of "Choose folder…" on the web (folders only, read only). */
export const AGENT_CENTRAL_WEB_FOLDERS_LIST_COMMAND_ID = '_anyagent.agentCentral.webFolders.list';

/**
 * Added to the system prompt of a web conversation. CI-223: only where the user is (nothing is refused because of it);
 * permission requests reach the phone, so the AI asks like on the computer.
 */
export const AGENT_CENTRAL_WEB_PROMPT = `=== THIS CONVERSATION COMES FROM ANYAGENT WEB ===
The user is writing from AnyAgent Web (a phone or browser away from the computer). You run on the computer with all your usual tools and rules: do what the user asks here exactly as you would on the computer. A permission request you need is shown to the user on the phone and on the computer. The user does not see this computer's screen: say what you changed (ticket IDs, card names). Keep answers short (a phone screen).`;

export interface IWebChatMessage {
	readonly id: string;
	readonly role: 'user' | 'assistant';
	readonly text: string;
	/**
	 * UI-160 (ANYAG-0789): the complete message, what the website's Copy copies (an answer as the computer's Copy copies
	 * it: every tool block with its whole parameters and result). Only when `text` shows less (tool blocks as one line,
	 * a long message cut) and only for a finished message.
	 */
	readonly copy_text?: string;
	/** false while the computer is still writing this reply */
	readonly done: boolean;
	/** CI-162: the memory writes of this answer (the "Memory updated: <name>" lines; Undo goes through memory.undo) */
	readonly memory_changes?: readonly IWebMemoryChangeLine[];
	/**
	 * UI-154: the steps of this answer: while it is written the status line (step, what happens now, seconds, tokens)
	 * and the finished rows; when it is done the summary line ("8 steps · 12 tool calls · 46 s · 31k tokens").
	 */
	readonly progress?: IWebChatProgress;
	/** UI-208: how many steps the answer has so far (agent.steps gives them) */
	readonly step_count?: number;
	/** UI-156: the time the computer shows under the message ("14:02") */
	readonly time?: string;
	/** UI-156: the tag above a user message on the computer (e.g. "AnyAgent Web", or the ticket it was about) */
	readonly tag?: string;
	/** UI-193: the images and files sent with a user message (the text then has no "Attached files:" part) */
	readonly attachments?: readonly IWebChatAttachmentShown[];
	/** UI-212: the model could not be reached: the website offers Try again (chat.send with `try_again`) */
	readonly try_again?: true;
}

/** CI-162: one "Memory updated" line of a web chat answer (no file text is sent; the computer keeps it for Undo). */
export interface IWebMemoryChangeLine {
	/** Its place in the answer's list (memory.undo names it by message id + index). */
	readonly index: number;
	readonly name: string;
	readonly scope: MemoryScope;
	readonly done: 'added' | 'updated' | 'deleted';
	/** "added to Shared memory", "updated in Workspace DEMOW", ... (the desktop line's words) */
	readonly detail: string;
	readonly undone: boolean;
}

/** CI-162: the memory change lines of an answer for the website (undefined when it has none). */
export function webMemoryChangeLines(changes: readonly { readonly name: string; readonly scope: MemoryScope; readonly done: 'added' | 'updated' | 'deleted'; readonly undone?: boolean; readonly label?: string }[] | undefined, describe: (c: { scope: MemoryScope; done: 'added' | 'updated' | 'deleted'; label?: string }) => string): IWebMemoryChangeLine[] | undefined {
	if (!Array.isArray(changes) || !changes.length) {
		return undefined;
	}
	return changes.filter(c => c && typeof c.name === 'string').map((c, index) => ({ index, name: c.name, scope: c.scope, done: c.done, detail: describe(c), undone: !!c.undone }));
}

export interface IWebChatSendResult {
	readonly session_id: string;
	readonly message_id: string;
	/** UI-193: how many images and files the computer got with the message (older computers send nothing here) */
	readonly attachments_received?: number;
	/** UI-196: the chat's Thinking level now (quick / standard / deep) */
	readonly thinking?: string;
}

/** UI-193: an image kept with a chat, for the website (scaled down when large). */
export interface IWebChatImageResult {
	readonly name: string;
	readonly mime_type: string;
	/** base64 */
	readonly data: string;
}

export interface IWebChatPollResult {
	readonly session_id: string;
	/** true while the computer is still writing a reply */
	readonly busy: boolean;
	readonly messages: IWebChatMessage[];
	/** CI-162: the chat's summary for the AI; the website shows the divider after the message `after_message_id` */
	readonly summary?: IWebChatSummary;
	/** UI-194: the permission request the chat's answer waits on (answered with permission.answer / .access / .grant) */
	readonly permission?: IWebPermissionRequest;
	/** UI-194: who answered the chat's last request ("Answered on <device>") */
	readonly permission_answered?: IWebPermissionAnswered;
	/** UI-194: the left-out calls of the chat's latest answers (the step note's "Allow access…") */
	readonly left_out?: readonly string[];
	readonly not_allowed?: readonly IWebNotAllowed[];
	/** CI-222: where this chat's memories go (the "Memory: ..." chip) */
	readonly memory_location?: IWebChatMemoryLocation;
	/** UI-196: the chat's Thinking level (quick / standard / deep) */
	readonly thinking?: string;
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
 * covered message has no id (the website could not place the divider). UI-161: the summary text is made safe for the
 * website like every other text (pictures as placeholders, home folder `home` as `~`, key / token shapes masked) and
 * kept whole (View summary shows all of it, Copy copies all of it). The AI's own summary is not changed.
 */
export function webChatSummary(messages: readonly { readonly id?: string }[], summary: { readonly text: string; readonly coveredCount: number; readonly updatedAt: number } | undefined, dividerText: string, home: string | undefined): IWebChatSummary | undefined {
	if (!summary || typeof summary.text !== 'string' || !summary.text.trim()) {
		return undefined;
	}
	const covered = Math.min(Math.floor(Number(summary.coveredCount)) || 0, messages.length);
	const last = covered > 0 ? messages[covered - 1]?.id : undefined;
	if (!last) {
		return undefined;
	}
	return { divider_text: dividerText, text: webSafeText(webImagePlaceholders(summary.text), home), covered_count: covered, after_message_id: last, updated_at: Number(summary.updatedAt) || 0 };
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
	/** CI-222: a private memory (the AI reads it only after the user allowed it) */
	readonly private?: boolean;
	/** CI-222: the user disconnected it from this chat (shown with Reconnect) */
	readonly disconnected?: boolean;
	/** CI-222: this chat wrote it */
	readonly mine?: boolean;
}

export interface IWebMemoryGroup {
	readonly scope: MemoryScope;
	/** CI-222: the group as memory.delete / memory.chat name it: "chat" (where the chat saves), "shared", "workspace:<CODE>" */
	readonly key?: string;
	/** CI-222: "This chat", "Shared (all chats)", "Workspace DEMOW", "~/Notes/ai": the desktop panel's group title */
	readonly label: string;
	/** The folder, with the home folder shown as `~` */
	readonly folder?: string;
	readonly memories: readonly IWebMemoryItem[];
	readonly error?: string;
	/** CI-222: the chat's base location (new memories about no workspace go here) */
	readonly here?: boolean;
	/** CI-222: the user disconnected this place from the chat */
	readonly disconnected?: boolean;
	/** CI-222: the workspace the chat is linked to now */
	readonly linked?: boolean;
}

export interface IWebMemoryList {
	/** The desktop's "Use memory" switch (shown read only on the web). */
	readonly enabled: boolean;
	readonly groups: readonly IWebMemoryGroup[];
	/** CI-222: the chat the list is for (its location is the "here" group) */
	readonly session_id?: string;
}

/** CI-222: where a web chat's memories go (the "Memory: ..." chip under the input on the website). */
export interface IWebChatMemoryLocation {
	/** The base location: "This chat" or "~/Notes/ai" */
	readonly label: string;
	/** chat / folder */
	readonly kind: string;
	/** The folder with the home folder as `~` (the chip's tooltip) */
	readonly folder: string;
	/** The workspaces of the chat (a memory about one goes there) */
	readonly places?: readonly { readonly key: string; readonly label: string; readonly folder: string; readonly disconnected?: boolean }[];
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
	/** UI-196: the Thinking level chosen last (a new chat starts with it) */
	readonly thinking?: string;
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
/**
 * UI-160: the most characters one chat.open sends in all (message text plus the complete texts Copy copies: the
 * messages' copy_text and the step rows' full_text); the relay takes at most 5 MB per answer.
 */
export const WEB_CHAT_OPEN_MAX_TOTAL_CHARS = 2_000_000;
/** UI-160: a complete text (Copy) sent to the website is cut only past this (then it says how much was left out). */
export const WEB_CHAT_FULL_TEXT_MAX = 400_000;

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

/**
 * AI-37: a text that is still being written, without the word at its end: half a key is not known as one, and would be shown.
 * (Languages without spaces are not held back: a key has none of their signs.)
 */
export function withoutOpenWord(text: string): string {
	let end = text.length;
	while (end > 0 && text.charCodeAt(end - 1) > 0x20 && text.charCodeAt(end - 1) < 0x7f) {
		end--;
	}
	return text.slice(0, end);
}

/** A long message cut in the middle, with a note (UI-160: the message's copy_text has all of it). */
export function webCutLongText(text: string, max = WEB_CHAT_TEXT_MAX): string {
	if (text.length <= max) {
		return text;
	}
	const head = Math.floor(max * 0.6);
	const tail = max - head;
	return `${text.slice(0, head)}\n\n[... ${text.length - max} characters not shown here; Copy copies all of it ...]\n\n${text.slice(text.length - tail)}`;
}

/** A message text for the website: answer first and tool blocks shortened (answers), pictures as placeholders, home as `~`, secrets masked, long text cut. */
export function webChatText(role: 'user' | 'assistant', text: string, home: string | undefined): string {
	let t = String(text ?? '');
	if (role === 'assistant') {
		// UI-185: the answer (the text after the last tool call) first, then the steps (their tools in one line each; the
		// step rows keep every tool call in full, and Copy copies the answer as it was written)
		const parts = splitAnswerAndSteps(t);
		t = parts.toolCalls && parts.answer ? `${parts.answer}\n\n${webShortenToolBlocks(parts.steps)}` : webShortenToolBlocks(t);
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
	readonly permission?: IWebPermissionRequest;
	readonly permission_answered?: IWebPermissionAnswered;
	readonly left_out?: readonly string[];
	readonly not_allowed?: readonly IWebNotAllowed[];
	readonly memory_location?: IWebChatMemoryLocation;
	/** UI-196: the chat's Thinking level (quick / standard / deep) */
	readonly thinking?: string;
}

/**
 * The part of a chat's messages chat.open sends: the newest `limit` messages before the message `before` (all when it is
 * empty or unknown), fewer when their text passes `maxChars` (at least one is always sent).
 */
export function webChatWindow(messages: readonly IWebChatMessage[], before: string | undefined, limit = WEB_CHAT_OPEN_LIMIT, maxChars = WEB_CHAT_OPEN_MAX_CHARS, maxTotalChars = WEB_CHAT_OPEN_MAX_TOTAL_CHARS): { messages: IWebChatMessage[]; earlier_count: number } {
	let end = messages.length;
	if (before) {
		const i = messages.findIndex(m => m.id === before);
		if (i !== -1) {
			end = i;
		}
	}
	let start = end;
	let chars = 0;
	let total = 0;
	while (start > 0 && end - start < limit) {
		const m = messages[start - 1];
		const size = m.text.length;
		const all = webChatMessageChars(m);
		if (start < end && (chars + size > maxChars || total + all > maxTotalChars)) {
			break;
		}
		chars += size;
		total += all;
		start--;
	}
	return { messages: messages.slice(start, end), earlier_count: start };
}

/** UI-160: the characters a message sends: its text, its copy_text and its step rows' full_text. */
export function webChatMessageChars(m: IWebChatMessage): number {
	let n = m.text.length + (m.copy_text?.length ?? 0);
	for (const r of m.progress?.rows ?? []) {
		n += r.full_text?.length ?? 0;
	}
	return n;
}

// ---------------------------------------------------------------------------------------------------------------------
// UI-160 (ANYAG-0789): the website's Copy copies the complete original, like the computer's Copy
// ---------------------------------------------------------------------------------------------------------------------

/** A complete text for the website, cut only past {@link WEB_CHAT_FULL_TEXT_MAX} (then it says how much was left out). */
export function webFullText(text: string, max = WEB_CHAT_FULL_TEXT_MAX): string {
	return text.length > max ? `${text.slice(0, max)}\n\n[Cut here: ${text.length - max} more characters are on the computer.]` : text;
}

/** AI-07: the most bytes the messages of one answer to the website have: the relay takes 5 MB in all. */
export const WEB_CHAT_MESSAGES_MAX_BYTES = 4 * 1024 * 1024;
const CUT_NOTE = /\n\n\[Cut here: (\d+) more characters are on the computer\.\]$/;

/** {@link webFullText} of a text that may have been cut already: the note counts everything that is missing. */
function webCutFurther(text: string, max: number): string {
	const had = CUT_NOTE.exec(text);
	const own = had ? text.slice(0, had.index) : text;
	return own.length > max ? `${own.slice(0, max)}\n\n[Cut here: ${own.length - max + Number(had?.[1] ?? 0)} more characters are on the computer.]` : text;
}

/**
 * AI-07: the messages as they are, or with their complete texts (what Copy copies) cut so far that the website gets them at
 * all: a long job has some hundred calls, and an answer over 5 MB never arrives. What is shown stays whole.
 */
export function webFitMessages(messages: IWebChatMessage[], maxBytes = WEB_CHAT_MESSAGES_MAX_BYTES): IWebChatMessage[] {
	const encoder = new TextEncoder();
	const bytes = (list: IWebChatMessage[]) => encoder.encode(JSON.stringify(list)).length;
	let out = messages;
	for (let max = WEB_CHAT_FULL_TEXT_MAX / 2; max >= 500 && bytes(out) > maxBytes; max /= 2) {
		out = messages.map(m => ({
			...m,
			...(m.copy_text !== undefined ? { copy_text: webCutFurther(m.copy_text, max) } : {}),
			...(m.progress ? { progress: { ...m.progress, rows: m.progress.rows.map(r => r.full_text ? { ...r, full_text: webCutFurther(r.full_text, max) } : r) } } : {})
		}));
	}
	return out;
}

/** AI-07: in the block of a call that touched a protected location: what it was made with and gave stays on this computer. */
export const PROTECTED_CALL_LINE = '**Protected:** this call used a protected location. The website and the phone do not get its text.';
/** ... and in the block of another call that repeats what came from one (a protected text written into an ordinary file). */
export const PROTECTED_TEXT_LINE = '**Protected text:** this call has text from a protected location. The website and the phone do not get it.';
/** The block of a call whose arguments could not be read. */
const NOT_RUN_LINE = '> **Not run:** ';
/** A block has one of these once its call has ended (a call that still runs, or was stopped, was not looked at yet). */
const WEB_TOOL_BLOCK_END = /^> \*\*(?:Result|Tool Completed Successfully|Tool Failed|Tool Error|Not run):?\*\*/;

/** A text of several lines for a quoted block: every line of it stays in the quote. */
export function quotedLines(text: string): string {
	return text.split(/\r?\n/).join('\n> ');
}

/** An answer as it may leave this computer: of a call that touched a protected location (or has text from one), and of one that has not ended, only which tool it was. */
export function webWithoutProtected(content: string): string {
	const lines = String(content ?? '').split('\n');
	const out: string[] = [];
	for (let i = 0; i < lines.length;) {
		if (!WEB_TOOL_BLOCK_START.test(lines[i])) {
			out.push(lines[i++]);
			continue;
		}
		const block = [lines[i++]];
		// (up to the end of the quote: a result can hold a line that looks like the head of a block)
		while (i < lines.length && lines[i].startsWith('>')) {
			block.push(lines[i++]);
		}
		if (block[2]?.startsWith(NOT_RUN_LINE)) {
			// (nobody could look at what the AI sent, and the original error can quote it)
			out.push(...block.slice(0, 3));
		} else if (block.includes(`> ${PROTECTED_CALL_LINE}`) || block.includes(`> ${PROTECTED_TEXT_LINE}`)) {
			// (what the user answered stays, without what it was about)
			const answers = block.flatMap(l => /^> \*\*Permission:\*\* .*\): (.+)$/.exec(l)?.[1] ?? []).flatMap(words => ['>', `> **Permission:** ${words}`]);
			const failed = block.some(l => /^> \*\*Tool (?:Failed|Error):?\*\*/.test(l));
			out.push(block[0], ...answers, '>', `> ${PROTECTED_NOT_RECORDED}`, ...(failed ? ['>', '> **Tool Failed**'] : []));
		} else {
			out.push(...(block.some(l => WEB_TOOL_BLOCK_END.test(l)) ? block : [block[0]]));
		}
	}
	return out.join('\n');
}

/** One line of a quoted block without its quote mark ("> x" is "x", ">" is ""). */
function unquoteLine(line: string): string {
	return line.startsWith('> ') ? line.slice(2) : line.startsWith('>') ? line.slice(1) : line;
}

/**
 * The tool blocks of an answer (the quoted "AI Invoking Tool" blocks, see _runChatToolCall and toolArgsProblemForChat),
 * in order, each as one text without the quote marks: the tool, the parameters, the result or error. Pass the answer
 * with its shortened texts put back ({@link expandFullTexts}) to get them whole.
 */
export function webToolBlockTexts(content: string): { tool: string; text: string }[] {
	const lines = String(content ?? '').split('\n');
	const out: { tool: string; text: string }[] = [];
	let i = 0;
	while (i < lines.length) {
		const m = WEB_TOOL_BLOCK_START.exec(lines[i]);
		if (!m) {
			i++;
			continue;
		}
		const block = [unquoteLine(lines[i])];
		i++;
		while (i < lines.length && lines[i].startsWith('>') && !WEB_TOOL_BLOCK_START.test(lines[i])) {
			block.push(unquoteLine(lines[i]));
			i++;
		}
		while (block.length > 1 && !block[block.length - 1].trim()) {
			block.pop();
		}
		out.push({ tool: m[1], text: block.join('\n') });
	}
	return out;
}

/**
 * The step rows of an answer with their complete texts for the website: each tool row that ran (or was refused, or
 * whose request was not valid JSON) gets its tool block from the answer, matched in order by tool id, as `full_text`
 * (what the row's Copy copies). A row that was not run again (blocked) has no block; model rows keep their words.
 * `safe` makes a text safe for the website (home as ~, secrets masked, pictures as placeholders).
 */
export function webProgressWithFullTexts(progress: IWebChatProgress, content: string, fullTexts: readonly IChatFullText[] | undefined, safe: (text: string) => string): IWebChatProgress {
	const shown = { ...progress, activity: safe(progress.activity), rows: progress.rows.map(r => ({ ...r, label: safe(r.label) })) };
	return rowsWithFullTexts(shown, webWithoutProtected(expandFullTexts(content, fullTexts)), safe);
}

function rowsWithFullTexts(progress: IWebChatProgress, content: string, safe: (text: string) => string): IWebChatProgress {
	if (!progress.rows.some(r => r.kind === 'tool')) {
		return progress;
	}
	const blocks = webToolBlockTexts(content);
	let next = 0;
	const rows = progress.rows.map(r => {
		if (r.kind !== 'tool' || r.state === 'blocked' || !r.tool) {
			// CI-205: a row with its own whole text (the reference check): made safe like the tool texts
			return r.full_text ? { ...r, full_text: webFullText(safe(r.full_text)) } : r;
		}
		let j = next;
		while (j < blocks.length && blocks[j].tool !== r.tool) {
			j++;
		}
		if (j >= blocks.length) {
			return r;
		}
		next = j + 1;
		const full = webFullText(safe(blocks[j].text));
		return full && full !== r.label ? { ...r, full_text: full } : r;
	});
	return { ...progress, rows };
}

/**
 * The complete message for the website's Copy: a user message as written, an answer as the computer's Copy copies it
 * (every shortened tool text put back in full); pictures as placeholders, home as ~, secrets masked. Undefined when it
 * is the same as the text the website shows.
 */
export function webChatCopyText(role: 'user' | 'assistant', content: string, fullTexts: readonly IChatFullText[] | undefined, shown: string, home: string | undefined): string | undefined {
	const raw = role === 'assistant' ? webWithoutProtected(expandFullTexts(String(content ?? ''), fullTexts)) : String(content ?? '');
	const full = webFullText(webSafeText(webImagePlaceholders(raw), home));
	return full === shown ? undefined : full;
}

/**
 * UI-169 (ANYAG-0807): what a step row's Copy copies (the same as the website's row Copy): its complete original text
 * (a tool row: the whole tool call, its parameters and its result or error), else the row's words with the tool id.
 */
export function stepRowCopyText(row: { readonly label: string; readonly tool?: string; readonly full_text?: string }): string {
	if (row.full_text) {
		return row.full_text;
	}
	return row.tool && !row.label.includes(row.tool) ? `${row.label} (${row.tool})` : row.label;
}

/**
 * UI-169: the Copy text of each step row of an answer on the computer (same order as the rows): the answer's tool
 * blocks with their shortened texts put back in full, matched to the rows like the website's (nothing masked: it stays
 * on this computer). `content` and `fullTexts` are the answer so far (a running answer: what is written yet).
 */
export function progressRowCopyTexts(progress: IWebChatProgress, content: string, fullTexts: readonly IChatFullText[] | undefined): string[] {
	return rowsWithFullTexts(progress, expandFullTexts(content, fullTexts), t => t).rows.map(stepRowCopyText);
}
