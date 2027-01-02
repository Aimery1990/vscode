/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { isMacintosh } from '../../../../base/common/platform.js';
import { INativeHostService } from '../../../../platform/native/common/native.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { registerScreenshotEntry } from '../browser/screenshotEntry.js';

/** CI-358 (ANYAG-1359): the screenshot button of the Agent Central input uses the Mac's own screenshot tool. */
class ScreenshotContribution implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.anyagentScreenshot';
	constructor(@INativeHostService native: INativeHostService) {
		if (isMacintosh) {
			registerScreenshotEntry({
				take: () => native.takeScreenshot(),
				openSettings: () => { void native.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture'); }
			});
		}
	}
}
registerWorkbenchContribution2(ScreenshotContribution.ID, ScreenshotContribution, WorkbenchPhase.BlockRestore);
