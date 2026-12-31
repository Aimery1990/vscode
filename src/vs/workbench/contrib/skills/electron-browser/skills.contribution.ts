/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { registerSharedProcessRemoteService } from '../../../../platform/ipc/electron-browser/services.js';
import { ISkillsNodeService, SKILLS_CHANNEL } from '../../../../platform/skills/common/skills.js';

// CI-210 (ANYAG-1302): skills are downloaded and stored by the shared process
registerSharedProcessRemoteService(ISkillsNodeService, SKILLS_CHANNEL);
