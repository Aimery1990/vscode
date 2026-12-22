/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../base/common/event.js';
import { URI } from '../../../../base/common/uri.js';

/*
 * CI-216 (ANYAG-0927): a workspace was removed from the Workspaces pane ("Remove Entry from Explorer", "Move to Trash").
 * Data kept for it outside its folder (the AI's grants and protected locations of its projects) is removed with it.
 */
const removed = new Emitter<URI>();

/** Fires with the folder of a workspace the user removed (or moved to the Trash). */
export const onDidRemoveAnyAgentWorkspace: Event<URI> = removed.event;

/** The Workspaces service only. */
export function fireAnyAgentWorkspaceRemoved(folder: URI): void {
	removed.fire(folder);
}
