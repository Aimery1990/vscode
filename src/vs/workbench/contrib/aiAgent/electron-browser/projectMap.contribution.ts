/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { registerSharedProcessRemoteService } from '../../../../platform/ipc/electron-browser/services.js';
import { IProjectMapNodeService, PROJECT_MAP_CHANNEL } from '../../../../platform/projectMap/common/projectMapService.js';

// CI-192 (ANYAG-0848): the project maps are built in the shared process (Node file access, no window is held up)
registerSharedProcessRemoteService(IProjectMapNodeService, PROJECT_MAP_CHANNEL);
