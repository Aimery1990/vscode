/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { BroadcastDataChannel } from '../../../../../base/browser/broadcast.js';
import { markAsSingleton } from '../../../../../base/common/lifecycle.js';
import { IOtherWindows } from './modelTransport.js';

let channel: BroadcastDataChannel<string> | undefined;

/** AI-37: the other windows of the program on this computer (one line for the whole window, for as long as it is open). */
export function otherWindows(): IOtherWindows {
	return channel ??= markAsSingleton(new BroadcastDataChannel<string>('anyagent.modelWrites'));
}
