/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { isMacintosh } from '../../../../base/common/platform.js';
import { CHROME_LINK_CHANNEL, CHROME_STEPS_CHANNEL, IChromeLinkService, IChromeStepsService } from '../../../../platform/chromeLink/common/chromeLink.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { registerMainProcessRemoteService, registerSharedProcessRemoteService } from '../../../../platform/ipc/electron-browser/services.js';

registerMainProcessRemoteService(IChromeLinkService, CHROME_LINK_CHANNEL);
registerSharedProcessRemoteService(IChromeStepsService, CHROME_STEPS_CHANNEL);

// CI-355: the same as the button in Settings > Web Browser. Not in the command palette.
if (isMacintosh) {
	CommandsRegistry.registerCommand('_anyagent.chrome.state', accessor => accessor.get(IChromeLinkService).getState());
	CommandsRegistry.registerCommand('_anyagent.chrome.connect', accessor => accessor.get(IChromeLinkService).connect());
	CommandsRegistry.registerCommand('_anyagent.chrome.disconnect', accessor => accessor.get(IChromeLinkService).disconnect());
}
