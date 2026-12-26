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
 * The card is offered by the shared tables too: `customModules/common/accStyledComponents.ts`
 * styles it, `selfContainedInputs.ts` lists its file inputs, `ignoreError.ts` allows its
 * Ignore error switch and `ticketCardValues.ts` stores its value (T9).
 */
registerSingleton(IReaderContextMenuService, ReaderContextMenu, InstantiationType.Delayed);