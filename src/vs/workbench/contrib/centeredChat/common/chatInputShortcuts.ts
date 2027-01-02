/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2027 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { GO_TO_TICKET_COMMAND_ID } from '../../workspacesExplorer/common/ticketSearch.js';
import { WORKSPACES_EXPLORER_VIEWLET_ID } from '../../workspacesExplorer/common/workspacesExplorer.js';

export const OPEN_DEFAULT_BROWSER_TAB_COMMAND_ID = 'workbench.action.browser.openDefaultTab';

/** AnyAgent's own commands whose ID does not begin with "anyagent."; the Command Palette opens from the input as well. */
const OWN_COMMANDS: ReadonlySet<string> = new Set([
	GO_TO_TICKET_COMMAND_ID,
	OPEN_DEFAULT_BROWSER_TAB_COMMAND_ID,
	WORKSPACES_EXPLORER_VIEWLET_ID,
	'workbench.view.workflowsManager',
	'workbench.action.showCommands'
]);

/**
 * UI-282: the chat input keeps the keys for itself, so that no shortcut of the program disturbs the typing. The shortcuts
 * of AnyAgent still work there. What a key does is asked from the key bindings, so a shortcut the user changed counts too;
 * copy, paste, undo, select all and moving the cursor belong to other commands and stay with the input.
 */
export function leavesChatInput(key: { readonly metaKey: boolean; readonly ctrlKey: boolean }, commandOf: () => string | undefined): boolean {
	if (!key.metaKey && !key.ctrlKey) {
		return false;
	}
	const command = commandOf();
	return !!command && (command.startsWith('anyagent.') || OWN_COMMANDS.has(command));
}
