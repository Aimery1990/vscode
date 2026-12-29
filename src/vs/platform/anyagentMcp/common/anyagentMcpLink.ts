/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../base/common/uri.js';
import { isUsableName } from './anyagentMcpFormats.js';

/** `<app>://anyagent-mcp/<action>?name=<server>`: how the terminal hands a command over to the running app. */
export const MCP_LINK_AUTHORITY = 'anyagent-mcp';

/** Only actions on a server that is already saved. Adding or removing one is not possible with a link. */
const LINK_ACTIONS = ['login', 'logout', 'enable', 'disable'] as const;
export type McpLinkAction = typeof LINK_ACTIONS[number];

export function createMcpLink(scheme: string, action: McpLinkAction, name: string): string {
	return `${scheme}://${MCP_LINK_AUTHORITY}/${action}?name=${encodeURIComponent(name)}`;
}

export function parseMcpLink(uri: URI): { readonly action: McpLinkAction; readonly name: string } | undefined {
	const action = LINK_ACTIONS.find(a => uri.path === `/${a}`);
	const name = /^name=(.*)$/.exec(uri.query)?.[1];
	if (uri.authority !== MCP_LINK_AUTHORITY || !action || name === undefined) {
		return undefined;
	}
	return isUsableName(name) ? { action, name } : undefined;
}
