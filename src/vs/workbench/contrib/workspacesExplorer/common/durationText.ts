/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/** UI-247: how long something took, for people, never in milliseconds: "0.4 s", "12 s", "45 min 57 s", "1 h 2 min". */
export function durationText(ms: number | undefined): string {
	if (ms === undefined || !Number.isFinite(ms) || ms < 0) {
		return '';
	}
	if (ms < 50) {
		return '0 s';
	}
	if (ms < 9950) {
		return `${Math.round(ms / 100) / 10} s`;
	}
	const s = Math.round(ms / 1000);
	if (s < 60) {
		return `${s} s`;
	}
	const min = Math.floor(s / 60);
	if (min < 60) {
		return s % 60 ? `${min} min ${s % 60} s` : `${min} min`;
	}
	return min % 60 ? `${Math.floor(min / 60)} h ${min % 60} min` : `${Math.floor(min / 60)} h`;
}
