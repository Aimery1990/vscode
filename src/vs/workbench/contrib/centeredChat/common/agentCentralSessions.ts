/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * UI-127 (ANYAG-0669): a conversation of Agent Central is kept only once the user has sent a message.
 *
 * - New Chat (and opening Agent Central) makes a conversation in memory only. It is saved when its first message is
 *   added, with a title from that message.
 * - A conversation without any message is never saved, never read back and never shown in History, including the
 *   empty ones saved by older versions. So the count in "Chat History (n)" is the number of rows below it.
 */

/** Where the conversations are saved (profile storage); CI-162: the chat history search reads the same key. */
export const AGENT_CENTRAL_SESSIONS_STORAGE_KEY = 'anyagent.centeredChat.sessions.v1';

/** The part of a saved conversation these helpers look at. */
export interface IAgentCentralSessionLike {
	readonly messages?: readonly unknown[];
}

/** True when the conversation has at least one message (from the user or the assistant). */
export function hasChatMessages(session: IAgentCentralSessionLike | undefined | null): boolean {
	return !!session && Array.isArray(session.messages) && session.messages.length > 0;
}

/** The conversations that have messages, in the same order. These are the ones saved and listed in History. */
export function sessionsWithMessages<T extends IAgentCentralSessionLike>(sessions: readonly T[]): T[] {
	return sessions.filter(hasChatMessages);
}

/**
 * Reads the saved conversations: anything that is not a list gives an empty list, and conversations without messages
 * (saved by older versions) are left out.
 */
export function parseSavedSessions<T extends IAgentCentralSessionLike>(raw: string | undefined): T[] {
	try {
		const parsed = JSON.parse(raw || '[]');
		return Array.isArray(parsed) ? sessionsWithMessages(parsed.filter(s => !!s && typeof s === 'object') as T[]) : [];
	} catch {
		return [];
	}
}

/** The text saved for the conversations: only the ones with messages. */
export function serializeSessions(sessions: readonly IAgentCentralSessionLike[]): string {
	return JSON.stringify(sessionsWithMessages(sessions));
}

/*
 * UI-131 (ANYAG-0682): Agent Central opens on the chat used last, and History lists the chats by last use.
 */

/** The part of a conversation the ordering and picking helpers look at. */
export interface IAgentCentralSessionUse extends IAgentCentralSessionLike {
	readonly id: string;
	readonly createdAt?: number;
	readonly updatedAt?: number;
	/** UI-132: the name the user gave the chat (kept apart from the automatic title). */
	readonly customTitle?: string;
}

/** When the conversation was last used: its last message (`updatedAt`), else when it was made. */
export function lastUsedAt(session: IAgentCentralSessionUse): number {
	const n = (v: unknown) => typeof v === 'number' && isFinite(v) ? v : 0;
	return Math.max(n(session.updatedAt), n(session.createdAt));
}

/** The conversations with messages, the one used last first (History's order). Equal times keep their order. */
export function sessionsByRecentUse<T extends IAgentCentralSessionUse>(sessions: readonly T[]): T[] {
	return sessionsWithMessages(sessions)
		.map((s, i) => ({ s, i, t: lastUsedAt(s) }))
		.sort((a, b) => b.t - a.t || a.i - b.i)
		.map(x => x.s);
}

/**
 * The conversation Agent Central shows when it opens:
 * 1. the active one (the chat the user had on screen last, saved in storage), when it still exists with messages;
 * 2. else the new, unsent chat still in memory, when the user already gave it a name (UI-132);
 * 3. else the chat used last;
 * 4. else none (the caller starts a new, empty chat).
 */
export function pickSessionToOpen<T extends IAgentCentralSessionUse>(sessions: readonly T[], activeId: string | undefined, currentId?: string): T | undefined {
	const active = activeId ? sessions.find(s => s.id === activeId && hasChatMessages(s)) : undefined;
	if (active) {
		return active;
	}
	const namedDraft = currentId ? sessions.find(s => s.id === currentId && !hasChatMessages(s) && !!s.customTitle?.trim()) : undefined;
	return namedDraft ?? sessionsByRecentUse(sessions)[0];
}

/*
 * UI-132 (ANYAG-0683): the user can name a chat; the name is shown in the header and in History.
 */

/** The name a new chat shows until its first message. */
export const NEW_CHAT_NAME = 'New chat';

/** The name shown for a conversation: the user's name, else the title made from the first message. */
export function chatDisplayName(session: IAgentCentralSessionUse & { readonly title?: string }): string {
	const custom = session.customTitle?.trim();
	if (custom) {
		return custom;
	}
	if (!hasChatMessages(session)) {
		return NEW_CHAT_NAME;
	}
	return session.title?.trim() || 'Untitled chat';
}

/** The longest chat name kept. */
export const CHAT_NAME_MAX = 120;

/**
 * The name to keep after the user edits it: the text on one line, trimmed and cut to {@link CHAT_NAME_MAX}.
 * Returns undefined when nothing changes (empty text keeps the old name, the same name is no change).
 */
export function normalizeChatName(input: string, current: string): string | undefined {
	const name = (input || '').replace(/\s+/g, ' ').trim().slice(0, CHAT_NAME_MAX).trim();
	if (!name || name === current) {
		return undefined;
	}
	return name;
}
