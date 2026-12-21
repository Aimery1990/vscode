/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { registerSharedProcessRemoteService } from '../../../../platform/ipc/electron-browser/services.js';
import { IProjectMapNodeService, PROJECT_MAP_CHANNEL } from '../../../../platform/projectMap/common/projectMapService.js';
import { INativeHostService } from '../../../../platform/native/common/native.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { registerPlatformIdentity } from '../browser/agentPermissionsService.js';

// CI-192 (ANYAG-0848): the project maps are built in the shared process (Node file access, no window is held up)
registerSharedProcessRemoteService(IProjectMapNodeService, PROJECT_MAP_CHANNEL);

// CI-216 (ANYAG-0927): Touch ID as the system identity check of protected locations (the PIN always works too)
class TouchIdIdentityContribution implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.anyagentTouchIdIdentity';
	constructor(@INativeHostService native: INativeHostService) {
		registerPlatformIdentity({
			label: 'Touch ID',
			available: () => native.canPromptTouchID(),
			verify: reason => native.promptTouchID(reason)
		});
	}
}
registerWorkbenchContribution2(TouchIdIdentityContribution.ID, TouchIdIdentityContribution, WorkbenchPhase.Eventually);
