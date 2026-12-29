/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * CI-307: the desktop card and AnyAgent Web count the attempts of a Quiz card together. What reads the count and writes it
 * back takes its turn per ticket, so two that are submitted at the same moment are counted one after the other. The attempts
 * begun with "Try again" are remembered here (in memory only): one that began while it was allowed may still be submitted
 * after the limit was made smaller.
 */

import { SequencerByKey } from '../../../../base/common/async.js';
import { URI } from '../../../../base/common/uri.js';
import { ticketRunKey } from '../../workflowsManager/common/ticketRunActivity.js';

const turns = new SequencerByKey<string>();
/** By card (see quizCardKey): the quizAttemptName it was begun after. */
const begun = new Map<string, string>();
const BEGUN_KEPT = 500;

/** Runs `task` when every earlier task on the quizzes of this ticket is done. */
export function inQuizTurn<T>(ticketFolder: URI | undefined, task: () => Promise<T>): Promise<T> {
	return turns.queue(ticketFolder ? ticketRunKey(ticketFolder) : '', task);
}

export function noteQuizBegun(cardKey: string, attemptName: string): void {
	begun.delete(cardKey);
	begun.set(cardKey, attemptName);
	if (begun.size > BEGUN_KEPT) {
		begun.delete(begun.keys().next().value!);
	}
}

export function quizBegunAfter(cardKey: string): string | undefined {
	return begun.get(cardKey);
}
