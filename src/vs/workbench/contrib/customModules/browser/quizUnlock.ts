/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * CI-302: which Quiz passwords were given in this window, and the wrong tries per card (the desktop card and AnyAgent Web
 * count together). In memory only: after a restart the password is asked again. An unlock belongs to one password, so a
 * changed password ends every unlock.
 */

import { URI } from '../../../../base/common/uri.js';
import { IQuizPassword, isQuizPassword, quizPasswordName, QuizPasswordTries } from '../common/quizAccess.js';

const unlocked = new Set<string>();
const tries = new QuizPasswordTries();

/** The name of a ticket's Quiz card, the same for the desktop card and AnyAgent Web. */
export function quizCardKey(ticketFolder: URI, cardId: string): string {
	return `${ticketFolder.toString()}|${cardId}`;
}

export function isQuizUnlockedHere(password: IQuizPassword | null | undefined): boolean {
	return !!password && unlocked.has(quizPasswordName(password));
}

/** The password was given (or has just been set) in this window. */
export function unlockQuizHere(password: IQuizPassword): void {
	unlocked.add(quizPasswordName(password));
}

/** One try. `waitMs` > 0: too many wrong tries, wait that long. */
export async function tryQuizPassword(cardKey: string, password: IQuizPassword, typed: string, now: () => number = Date.now): Promise<{ readonly ok: boolean; readonly waitMs: number }> {
	const waitMs = tries.begin(cardKey, now());
	if (waitMs > 0) {
		return { ok: false, waitMs };
	}
	if (await isQuizPassword(password, typed)) {
		tries.right(cardKey);
		return { ok: true, waitMs: 0 };
	}
	return { ok: false, waitMs: tries.waitMs(cardKey, now()) };
}
