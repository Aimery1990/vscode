/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

// CI-217: the calls whose result left protected items out (kept here, in common/, so the run code that records them
// does not load the browser views of permissionRequests.ts).

/** CI-217: a call whose result left protected items out; the user may open access and run it again. */
export interface ILeftOutCall {
	/** The protected entries (ids, never paths) it left out. */
	readonly entries: readonly string[];
	/** The project the access is for. */
	readonly project?: string;
	/** The workspace of the run (the "This workspace" scope). */
	readonly workspace?: string;
	/** The level the call needed ("change": a command that changes things). */
	readonly level?: 'read' | 'change';
	readonly who: string;
	/** Runs the same call again with these entries allowed once (and any grant just made); the sentence to show. */
	readonly rerun: (once: readonly string[]) => Promise<string>;
}

const leftOutCalls = new Map<string, ILeftOutCall>();

/** CI-217: keeps a call that left protected items out (the step shows "Allow access…"); returns its key. */
export function registerLeftOut(call: ILeftOutCall): string {
	const key = `leftout-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
	leftOutCalls.set(key, call);
	while (leftOutCalls.size > 200) {
		leftOutCalls.delete(leftOutCalls.keys().next().value!);
	}
	return key;
}

/** CI-217: the call kept under this key, if still kept. */
export function leftOutCallOf(key: string): ILeftOutCall | undefined {
	return leftOutCalls.get(key);
}
