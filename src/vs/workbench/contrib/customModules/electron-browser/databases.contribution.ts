/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { registerSharedProcessRemoteService } from '../../../../platform/ipc/electron-browser/services.js';
import { DATABASES_CHANNEL, IDatabasesNodeService } from '../../../../platform/databases/common/databases.js';

// CI-316 (ANYAG-1287): connections of a Data Table card to a database server are made in the shared process
registerSharedProcessRemoteService(IDatabasesNodeService, DATABASES_CHANNEL);
