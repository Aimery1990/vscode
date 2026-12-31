/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import type { IPermissionRequest } from './permissionRequest.js';
import { plainRequest } from './plainRequest.js';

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
	/** CI-284: what to say instead of "Some protected items were left out of this result." */
	readonly note?: string;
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

/** CI-284: a request nobody answered in time, which was not allowed: the user may allow it now for later calls. */
export interface INotAllowedCall {
	readonly request: IPermissionRequest;
	/** Stores what "Always allow" of the request stores; what to say then. */
	readonly allow: () => Promise<string>;
	/** What the website shows of it (undefined: only the computer shows it). */
	web?: { readonly text: string; readonly covers: string };
	/** Set when the user allowed it. */
	done?: string;
	/** UI-233: draws the lines of it on this computer again: it can be allowed in another place, or on the website. */
	views?: readonly (() => void)[];
}

/** `draw` is called when the user allowed the request, wherever that was (the newest ten: a line is drawn anew now and then). */
export function whenAllowed(call: INotAllowedCall, draw: () => void): void {
	call.views = [...(call.views ?? []), draw].slice(-10);
}

const notAllowedCalls = new Map<string, INotAllowedCall>();

/** Keeps such a request; returns its key. Undefined: it has no "Always allow" (it can only be allowed when it asks). */
export function registerNotAllowed(call: INotAllowedCall): string | undefined {
	if (!call.request.alwaysLabel || call.request.kind === 'protected' || call.request.kind === 'private') {
		return undefined;
	}
	const key = `notallowed-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
	notAllowedCalls.set(key, call);
	while (notAllowedCalls.size > 200) {
		notAllowedCalls.delete(notAllowedCalls.keys().next().value!);
	}
	return key;
}

export function notAllowedCallOf(key: string): INotAllowedCall | undefined {
	return notAllowedCalls.get(key);
}

/** What "Always allow" allows when the request is over. (CI-210: one button for all its skills then, not one for each.) */
export function coveredLater(r: IPermissionRequest): string {
	const covers = plainRequest(r).covers;
	return r.skills && r.skills.length > 1 ? covers.replace('each skill you choose it for', `all ${r.skills.length} skills`) : covers;
}

/** Lets the website show it too, unless it names a protected location (`run`: what the run knows of these). */
export async function notAllowedForWeb(key: string, run: { masker(): Promise<(text: string) => string>; isNamedIn(r: IPermissionRequest): Promise<boolean> }): Promise<void> {
	const call = notAllowedCalls.get(key);
	if (call && !await run.isNamedIn(call.request).catch(() => true)) {
		const mask = await run.masker();
		call.web = { text: mask(call.request.action), covers: mask(coveredLater(call.request)) };
	}
}

/** The ones of a chat or card the website may show and the user has not allowed yet (the latest five). */
export function notAllowedOnWeb(requestKey: string): { readonly key: string; readonly text: string; readonly label: string; readonly covers: string }[] {
	return [...notAllowedCalls].filter(([, c]) => c.request.key === requestKey && c.web !== undefined && !c.done)
		.slice(-5).map(([key, c]) => ({ key, text: c.web!.text, label: c.request.alwaysLabel, covers: c.web!.covers }));
}

/** The user's click on "Always allow" of such a request. */
export async function allowNotAllowed(key: string): Promise<string> {
	const call = notAllowedCalls.get(key);
	if (!call) {
		return 'This can no longer be allowed here. Run it again: it asks then.';
	}
	if (call.done === undefined) {
		const done = await call.allow();
		call.done ??= done;
		call.views?.forEach(draw => draw());
		call.views = undefined;
	}
	return call.done;
}
