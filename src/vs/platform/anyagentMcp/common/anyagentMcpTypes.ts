/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { IMcpServerVariable } from '../../mcp/common/mcpPlatformTypes.js';

/** Who a server is saved for: only the user (the user's MCP file) or everyone who opens the folder (`.mcp.json`). */
export type AnyAgentMcpScope = 'user' | 'project';

/** One server as typed, pasted or imported, before it is saved. Values may still be secrets: never log or print it. */
export interface IMcpServerSpec {
	readonly name: string;
	readonly transport: 'stdio' | 'http';
	readonly command?: string;
	readonly args?: readonly string[];
	readonly env?: Readonly<Record<string, string>>;
	readonly cwd?: string;
	readonly url?: string;
	readonly headers?: Readonly<Record<string, string>>;
	/** A client id the provider gave the user, for providers that do not register apps by themselves. Not a secret. */
	readonly clientId?: string;
	/** Values the pasted text itself asks for (VS Code format). */
	readonly inputs?: readonly IMcpServerVariable[];
}

/** The states a server can be in, as the user sees them. */
export const enum AnyAgentMcpState {
	Connected = 'connected',
	Starting = 'starting',
	NeedsSignIn = 'needsSignIn',
	NeedsValue = 'needsValue',
	NeedsTrust = 'needsTrust',
	Off = 'off',
	Failed = 'failed',
	NotStarted = 'notStarted',
}

export interface IAnyAgentMcpTool {
	readonly name: string;
	readonly description: string;
}

export interface IAnyAgentMcpServerInfo {
	/** Unique id. Two servers may share a name when one is the user's and one is the folder's. */
	readonly id: string;
	readonly name: string;
	/** `other`: brought by an extension or another place this app reads; it cannot be removed here. */
	readonly scope: AnyAgentMcpScope | 'other';
	/** Where it is saved, in plain words. */
	readonly source: string;
	readonly transport: 'stdio' | 'http';
	/** The web address or the command line, with anything secret masked. */
	readonly target: string;
	/** Names only, never the values. */
	readonly headerNames: readonly string[];
	/** Names only, never the values. */
	readonly envNames: readonly string[];
	readonly state: AnyAgentMcpState;
	/** The server did not register this app: a client ID typed by hand may still work. */
	readonly isRegistrationFailed?: boolean;
	/** One plain sentence when something is wrong or missing. */
	readonly problem?: string;
	/** The raw error of the server or the network, with secrets masked. */
	readonly originalError?: string;
	readonly tools: readonly IAnyAgentMcpTool[];
	/** The account the server is signed in with, if any. */
	readonly account?: string;
}
