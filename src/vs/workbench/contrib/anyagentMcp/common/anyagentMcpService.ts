/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { IObservable } from '../../../../base/common/observable.js';
import { IMcpImportSource } from '../../../../platform/anyagentMcp/common/anyagentMcpFormats.js';
import { AnyAgentMcpScope, IAnyAgentMcpServerInfo, IMcpServerSpec } from '../../../../platform/anyagentMcp/common/anyagentMcpTypes.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';

export const IAnyAgentMcpService = createDecorator<IAnyAgentMcpService>('anyagentMcpService');

/** The settings page of the MCP servers. */
export const OPEN_MCP_SETTINGS_COMMAND = 'anyagent.openMcpSettings';

export interface IAnyAgentMcpResult {
	readonly ok: boolean;
	/** Plain sentences for the user. Never contains a secret. */
	readonly message: string;
	/** The raw error, with secrets masked. */
	readonly originalError?: string;
}

/**
 * MCP servers as the user sees them, on top of the bundled MCP client. Nothing here starts a server that the user did
 * not add or approve: quiet starts never ask and never trust by themselves.
 */
export interface IAnyAgentMcpService {
	readonly _serviceBrand: undefined;

	/** All servers with their real state and tools, sorted by name. */
	readonly servers: IObservable<readonly IAnyAgentMcpServerInfo[]>;

	/** Finds a server by id or by name. With one name in two places, the one of the folder is used first. */
	get(nameOrId: string, scope?: AnyAgentMcpScope): IAnyAgentMcpServerInfo | undefined;

	/** Saves servers the user typed, pasted or picked, and connects to them. Keys go to secure storage. */
	add(servers: readonly IMcpServerSpec[], scope: AnyAgentMcpScope): Promise<IAnyAgentMcpResult>;
	/** Removes a server with its saved keys and its sign-in. */
	remove(id: string): Promise<IAnyAgentMcpResult>;

	enable(id: string): Promise<IAnyAgentMcpResult>;
	disable(id: string): Promise<IAnyAgentMcpResult>;
	/** The user asked for it: may ask for trust, a key or a sign-in. */
	start(id: string): Promise<IAnyAgentMcpResult>;
	stop(id: string): Promise<IAnyAgentMcpResult>;
	/** Opens the sign-in page of the service in the browser and waits until the user is done. */
	signIn(id: string): Promise<IAnyAgentMcpResult>;
	/** For a server that did not register this app: asks for the client ID its provider gave the user, saves it and signs in. */
	enterClientId(id: string): Promise<IAnyAgentMcpResult>;
	signOut(id: string): Promise<IAnyAgentMcpResult>;

	/** Connects to every server that is on, approved and not running yet. Never asks the user anything. */
	startEnabled(token?: CancellationToken): Promise<void>;

	/** The servers of Claude Desktop, Claude Code and Codex on this computer. Reads only. */
	findImports(): Promise<readonly IMcpImportSource[]>;

	/**
	 * Runs a command the user typed, such as `/mcp list` or `claude mcp add ...`, and returns plain text.
	 * Give it only text that the user typed: it can add and remove servers.
	 */
	runMcpCommand(text: string): Promise<string>;
}
