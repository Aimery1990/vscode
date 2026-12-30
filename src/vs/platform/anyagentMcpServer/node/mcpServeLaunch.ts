/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { join } from '../../../base/common/path.js';
import { IMcpServerLaunch } from '../common/anyagentMcpServer.js';

/** The program and arguments that start `anyagent mcp serve` for this app (scripts/code-cli.sh, bin/anyagent). */
export function mcpServeLaunch(appRoot: string, userDataPath: string): IMcpServerLaunch {
	const isDev = !!process.env['VSCODE_DEV'];
	return {
		command: process.execPath,
		args: [join(appRoot, 'out', 'cli.js'), ...(isDev ? [appRoot] : []), '--user-data-dir', userDataPath, 'mcp', 'serve'],
		env: { ELECTRON_RUN_AS_NODE: '1', ...(isDev ? { VSCODE_DEV: '1' } : {}) },
	};
}
