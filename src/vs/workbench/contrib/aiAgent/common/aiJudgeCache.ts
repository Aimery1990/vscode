/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * CI-196 (ANYAG-0856): the cache of small "judge by meaning" calls (the permission hint, the AI Prompt table copy
 * check), by a hash of the text they judged, so the same text is never asked twice. Kept in memory and, when the host
 * gives a store (the app's account storage, see browser/aiJudgeStore.ts), saved there too. Only verdicts are kept (no
 * prompt text, no secrets).
 */

/** Where verdicts are saved (undefined: memory only). */
export interface IAiJudgeStore {
	read(): Record<string, string>;
	write(all: Record<string, string>): void;
}

/** Most verdicts kept (the oldest go first). */
export const AI_JUDGE_CACHE_MAX = 300;

const memory = new Map<string, string>();

export function readJudgeVerdict(kind: string, key: string, store?: IAiJudgeStore): string | undefined {
	const id = `${kind}:${key}`;
	const hit = memory.get(id);
	if (hit !== undefined) {
		return hit;
	}
	let saved: string | undefined;
	try {
		saved = store?.read()[id];
	} catch {
		saved = undefined;
	}
	if (saved !== undefined) {
		memory.set(id, saved);
	}
	return saved;
}

export function writeJudgeVerdict(kind: string, key: string, value: string, store?: IAiJudgeStore): void {
	const id = `${kind}:${key}`;
	memory.delete(id);
	memory.set(id, value);
	while (memory.size > AI_JUDGE_CACHE_MAX) {
		memory.delete(memory.keys().next().value!);
	}
	if (store) {
		try {
			const all = { ...store.read() };
			delete all[id];
			all[id] = value;
			const ids = Object.keys(all);
			for (const old of ids.slice(0, Math.max(0, ids.length - AI_JUDGE_CACHE_MAX))) {
				delete all[old];
			}
			store.write(all);
		} catch {
			// saving is a convenience: the memory copy still works
		}
	}
}

/** Tests only. */
export function clearJudgeMemory(): void {
	memory.clear();
}
