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
