/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { IReaderContextMenuService } from './readerWidget.js';
import { ReaderContextMenu } from './readerContextMenu.js';

/**
 * UI-178 Reader: registers the Reader selection context menu service (Ask AI / Make note /
 * Read aloud / Make ticket...). The card itself is rendered by `entityDetailEditor.ts` (the
 * `reader` fType branch), which creates a `ReaderWidget` for each Reader card on a ticket.
 */
registerSingleton(IReaderContextMenuService, ReaderContextMenu, InstantiationType.Delayed);