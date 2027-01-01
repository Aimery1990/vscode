/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/** CI-332 (ANYAG-1329): dictation answers AnyAgent Web saved in a ticket, for the player card that is open here. */

import { IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { IDictationAnswer, mergeDictation } from './dictation.js';

type Answers = Readonly<Record<string, IDictationAnswer>>;

const saved = new Map<string, Answers>();
type Listener = (answers: Answers, stored: string) => void;
const listeners = new Map<string, Set<Listener>>();
/** Cards remembered while this window is open. */
const SAVED_KEPT = 200;

const keyOf = (ticketFolder: URI, fieldKey: string) => `${ticketFolder.toString()}|${fieldKey.toLowerCase().replace(/_/g, ' ').trim()}`;

/** `answers`: all answers of the card as they are in the ticket now; `stored`: the card's whole value there. */
export function noteDictationSavedElsewhere(ticketFolder: URI, fieldKey: string, answers: Answers, stored: string): void {
	const key = keyOf(ticketFolder, fieldKey);
	const all = mergeDictation(saved.get(key) ?? {}, answers);
	saved.delete(key);
	saved.set(key, all);
	if (saved.size > SAVED_KEPT) {
		saved.delete(saved.keys().next().value!);
	}
	listeners.get(key)?.forEach(l => l(answers, stored));
}

export function dictationSavedElsewhere(ticketFolder: URI, fieldKey: string): Answers {
	return saved.get(keyOf(ticketFolder, fieldKey)) ?? {};
}

export function onDictationSavedElsewhere(ticketFolder: URI, fieldKey: string, listener: Listener): IDisposable {
	const key = keyOf(ticketFolder, fieldKey);
	const of = listeners.get(key) ?? new Set();
	listeners.set(key, of.add(listener));
	return toDisposable(() => {
		of.delete(listener);
		if (!of.size && listeners.get(key) === of) {
			listeners.delete(key);
		}
	});
}
