/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../base/common/event.js';
import { createDecorator } from '../../instantiation/common/instantiation.js';

/*
 * CI-312: AnyAgent as an MCP server. An AI app of the user (Claude Code, Codex, ...) starts `anyagent mcp serve`, which
 * speaks MCP with it and passes the calls over a local socket to the running AnyAgent. The main process owns the socket;
 * a window decides which tools there are and runs them.
 */

export const ANYAGENT_MCP_SERVER_CHANNEL = 'anyagentMcpServer';

/** In the user data folder: where the running app listens and the secret to get in. Only there while the server is on. */
export const MCP_SERVER_LINK_FILE = 'anyagent-mcp-server.json';
/** In the user data folder: the last tool list, for an AI app that starts before AnyAgent. */
export const MCP_SERVER_TOOLS_FILE = 'anyagent-mcp-tools.json';

export interface IMcpServerLink {
	readonly socket: string;
	readonly secret: string;
}

export interface IMcpServerTool {
	readonly name: string;
	readonly description: string;
	readonly inputSchema: object;
	readonly annotations: { readonly title?: string; readonly readOnlyHint: boolean; readonly destructiveHint: boolean };
}

export interface IMcpServerToolResult {
	readonly text: string;
	readonly isError: boolean;
}

/** One line of JSON each, from `anyagent mcp serve` to the app. The first one is the hello. */
export type McpServerLine =
	| { readonly hello: string; readonly app: string }
	| { readonly id: number; readonly list: true }
	| { readonly id: number; readonly call: string; readonly args: Record<string, unknown> }
	| { readonly cancel: number };

/** One line of JSON each, from the app. */
export type McpServerAnswerLine =
	| { readonly ready: true }
	| { readonly toolsChanged: true }
	| { readonly id: number; readonly tools: readonly IMcpServerTool[] }
	| { readonly id: number; readonly result: IMcpServerToolResult }
	| { readonly id: number; readonly error: string };

/** What the window `windowId` is asked to do. */
export interface IMcpServerRequest {
	readonly windowId: number;
	readonly id: string;
	/** The AI app's own name, as it told us. Never trusted, only shown. */
	readonly app: string;
	/** Without it: the tool list. */
	readonly tool?: string;
	readonly args?: Record<string, unknown>;
}

export interface IMcpServerLaunch {
	readonly command: string;
	readonly args: readonly string[];
	readonly env: Readonly<Record<string, string>>;
}

export type McpServerResponse = { readonly tools: readonly IMcpServerTool[] } | { readonly result: IMcpServerToolResult };

export const IAnyAgentMcpServerService = createDecorator<IAnyAgentMcpServerService>('anyagentMcpServerService');

/** The main-process side, used by every window over IPC. */
export interface IAnyAgentMcpServerService {
	readonly _serviceBrand: undefined;

	readonly onRequest: Event<IMcpServerRequest>;
	/** The AI app gave up on the request with this id. */
	readonly onCancel: Event<string>;

	/** The window can answer (the latest one does). Opens the socket when it is not open yet. `isNew`: it was just loaded. */
	attach(windowId: number, isNew: boolean): Promise<void>;
	/** Closes the socket and every connection. */
	stop(): Promise<void>;
	respond(id: string, response: McpServerResponse): Promise<void>;
	/** The access was changed: connected AI apps ask for the tool list again. */
	toolsChanged(): Promise<void>;
	/** How an AI app starts `anyagent mcp serve` of this AnyAgent. */
	getLaunch(): Promise<IMcpServerLaunch>;
}
