/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { JobEvent } from './jobModel.js';

/**
 * CI-300: whether the work was finished without the requests nobody answered (`at`: when that was decided). It was, when a
 * check of the work began after each of them and none of them came from a check: what was not allowed there may be the very
 * thing that could not be judged.
 */
export function finishedWithout(events: readonly JobEvent[], at: readonly string[]): boolean {
	return at.every(time => {
		const checked = new Set<string>();
		for (const ev of events) {
			if (ev.at > time) {
				break;
			}
			if (ev.e === 'checking') {
				checked.add(ev.on);
			} else if (ev.e === 'attempt') {
				checked.delete(ev.on);
			} else if (ev.e === 'step_state' && ev.state !== 'checking') {
				checked.delete(ev.id);
			}
		}
		return !checked.size && events.some(ev => ev.e === 'checking' && ev.at >= time);
	});
}
