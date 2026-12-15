/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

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
