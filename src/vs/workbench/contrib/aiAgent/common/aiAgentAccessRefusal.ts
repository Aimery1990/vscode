/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * CI-190 (ANYAG-0841): a tool call refused because the agent lacks ACCESS: the path is outside the folders it may use
 * (or it has none), or a permission is not ticked. The tool result says it in a structured way (what is missing, where
 * the user adds it, and that the model must stop instead of working around it), the same for the AI Agent card and
 * Agent Central (the shared tools since CI-189). The AI Agent card ends the run when such refusals repeat
 * (AccessRefusalTracker); Agent Central is a chat, so the result telling the model to stop and ask the user is enough.
 * Secret-file refusals are NOT access refusals (adding a folder never makes them readable).
 * The AI never grants itself folders or permissions: nothing here changes settings, it only reports.
 */

/** The `refused` value of an access refusal in a tool result. */
export const ACCESS_REFUSED = 'access';

/** The AI Agent card ends the run when access was refused in this many model steps of one run. */
export const AI_AGENT_ACCESS_REFUSAL_LIMIT = 3;

/** ... or when the model makes this many more tool calls after the first access refusal (it was told to stop). */
export const AI_AGENT_CALLS_AFTER_REFUSAL_LIMIT = 3;

/** Where the AI Agent card's folders / permissions are added (for messages). */
export const CARD_FOLDERS_WHERE = '"Folders the agent may use" in the AI Agent settings';
export const CARD_PERMISSIONS_WHERE = '"Tools the agent may use" in the AI Agent settings';

/** What the AI Agent card's model is told to do after an access refusal. */
export const CARD_REFUSAL_ADVICE = 'Stop here. Do not try to reach the goal another way (other tools, commands, components or tickets) and never add folders or permissions yourself: call report_goal_not_reached with what is missing and where the user adds it.';

/** What Agent Central's model is told to do after an access refusal. */
export const CENTRAL_REFUSAL_ADVICE = 'Do not try to reach this another way (other tools, Shell, Python, components or tickets) and never change settings yourself. In the chat AnyAgent asks the user for it when you make the call; if it was not asked, say in one sentence what was not allowed.';

export interface IAccessRefusal {
	/** folder: a path outside the allowed folders (or no folders at all); permission: a permission that is not ticked. */
	readonly kind: 'folder' | 'permission';
	/** folder: the folder the user would add; permission: the permission ID (files.read ...). */
	readonly missing: string;
	/** CI-253 folder: every folder the call needs, when it needs more than one (`missing` is the first). */
	readonly folders?: readonly string[];
	/** permission: its label ("Read files"). */
	readonly label?: string;
	/** Where the user adds it. */
	readonly whereToAdd: string;
	/** The refusal message as the tool gave it. */
	readonly error: string;
}

/** CI-253: the folders without repeats and without the ones inside another of them. */
export function outermostFolders(folders: readonly string[]): string[] {
	const key = (f: string) => f.replace(/[\\/]+$/, '');
	const unique = folders.filter((f, i) => folders.findIndex(x => key(x) === key(f)) === i);
	return unique.filter(f => !unique.some(o => o !== f && (key(f).startsWith(`${key(o)}/`) || key(f).startsWith(`${key(o)}\\`))));
}

/** CI-253: one refusal for the folder refusals of one call: it names every folder the call needs. */
export function oneFolderRefusal(refusals: readonly IAccessRefusal[]): IAccessRefusal {
	const folders = outermostFolders(refusals.flatMap(r => r.folders ?? [r.missing]));
	const first = refusals.find(r => r.missing === folders[0]) ?? refusals[0];
	return folders.length < 2 ? first : { ...first, folders, error: [...new Set(refusals.map(r => r.error))].join('\n') };
}

/** The fields an access refusal adds to a tool's `{ success: false, error }` result. */
export function accessRefusalFields(r: IAccessRefusal, advice: string): Record<string, unknown> {
	return {
		refused: ACCESS_REFUSED,
		...(r.kind === 'folder' ? { missing_folder: r.missing, ...(r.folders && r.folders.length > 1 ? { missing_folders: r.folders } : {}) } : { missing_permission: r.missing, ...(r.label ? { missing_permission_label: r.label } : {}) }),
		where_to_add: r.whereToAdd,
		what_to_do: advice
	};
}

/** The whole tool result text of an access refusal (`extra`: more fields, e.g. allowed_folders). */
export function accessRefusalResultText(r: IAccessRefusal, advice: string, extra?: Record<string, unknown>): string {
	return JSON.stringify({ success: false, error: r.error, ...accessRefusalFields(r, advice), ...(extra ?? {}) }, undefined, 2);
}

/** The access refusal in a tool result text, or undefined (other errors, secret-file refusals, successes). */
export function parseAccessRefusal(text: string | undefined): IAccessRefusal | undefined {
	const t = String(text ?? '').trim();
	if (!t.startsWith('{') || !t.includes(`"refused"`)) {
		return undefined;
	}
	let o: Record<string, unknown>;
	try {
		const parsed = JSON.parse(t);
		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
			return undefined;
		}
		o = parsed as Record<string, unknown>;
	} catch {
		return undefined;
	}
	if (o.refused !== ACCESS_REFUSED) {
		return undefined;
	}
	const s = (v: unknown) => typeof v === 'string' ? v : '';
	const error = s(o.error);
	const whereToAdd = s(o.where_to_add);
	if (s(o.missing_folder)) {
		const folders = Array.isArray(o.missing_folders) ? o.missing_folders.filter((f): f is string => typeof f === 'string' && !!f) : [];
		return { kind: 'folder', missing: s(o.missing_folder), ...(folders.length > 1 ? { folders } : {}), whereToAdd, error };
	}
	if (s(o.missing_permission)) {
		return { kind: 'permission', missing: s(o.missing_permission), ...(s(o.missing_permission_label) ? { label: s(o.missing_permission_label) } : {}), whereToAdd, error };
	}
	return undefined;
}

/**
 * The plain sentence of an AI Agent run that was refused access: what is missing and where to add it, e.g.
 * 'The AI Agent may not use the folder "/data/in". Add it under "Folders the agent may use" in the AI Agent settings,
 * then run the card again.' Empty for no refusals.
 */
export function accessRefusalSentence(refusals: readonly IAccessRefusal[]): string {
	const folders = [...new Set(refusals.filter(r => r.kind === 'folder').flatMap(r => r.folders ?? [r.missing]))];
	const perms = new Map<string, string>();
	for (const r of refusals) {
		if (r.kind === 'permission' && !perms.has(r.missing)) {
			perms.set(r.missing, r.label ? `"${r.label}" (${r.missing})` : `"${r.missing}"`);
		}
	}
	const join = (items: readonly string[]) => items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
	const parts: string[] = [];
	if (folders.length) {
		const where = refusals.find(r => r.kind === 'folder')!.whereToAdd || CARD_FOLDERS_WHERE;
		const shown = folders.slice(0, 3);
		parts.push(`may not use the folder${shown.length === 1 ? '' : 's'} ${join(shown.map(f => `"${f}"`))}${folders.length > shown.length ? ` (and ${folders.length - shown.length} more)` : ''}: add ${shown.length === 1 ? 'it' : 'them'} under ${where}`);
	}
	if (perms.size) {
		const where = refusals.find(r => r.kind === 'permission')!.whereToAdd || CARD_PERMISSIONS_WHERE;
		const names = [...perms.values()];
		parts.push(`does not have the permission${names.length === 1 ? '' : 's'} ${join(names)}: tick ${names.length === 1 ? 'it' : 'them'} under ${where}`);
	}
	if (!parts.length) {
		return '';
	}
	return `The AI Agent ${parts.join(', and it ')}, then run the card again.`;
}

/** The error of a run ended by access refusals: the plain sentence, then the original refusal messages (no repeats). */
export function accessRefusalError(refusals: readonly IAccessRefusal[], agentReason?: string): string {
	const raw = [...new Set(refusals.map(r => r.error.trim()).filter(Boolean))];
	const reason = agentReason?.trim();
	const original = [...(reason ? [`The agent said: ${reason}`] : []), ...raw].join('\n');
	const sentence = accessRefusalSentence(refusals);
	return original ? `${sentence}\n\nOriginal error: ${original}` : sentence;
}

/**
 * Counts the access refusals of one AI Agent card run. `record` is called with every tool result and the model step it
 * belongs to (`refusal` undefined for a call that was not an access refusal); it returns true when the run must end
 * now: refusals in AI_AGENT_ACCESS_REFUSAL_LIMIT different steps (the model was told to stop and tried again), or
 * AI_AGENT_CALLS_AFTER_REFUSAL_LIMIT more calls in the steps after the first refusal (it went on another way). Calls
 * of the same step were sent before the model read any refusal, so they count as one.
 */
export class AccessRefusalTracker {
	private readonly _refusals: IAccessRefusal[] = [];
	private readonly _refusedSteps = new Set<number>();
	private _firstRefusedStep: number | undefined;
	private _callsAfter = 0;

	constructor(private readonly limit = AI_AGENT_ACCESS_REFUSAL_LIMIT, private readonly callsAfterLimit = AI_AGENT_CALLS_AFTER_REFUSAL_LIMIT) { }

	get refusals(): readonly IAccessRefusal[] {
		return this._refusals;
	}

	/** The model steps that had an access refusal. */
	get refusedSteps(): number {
		return this._refusedSteps.size;
	}

	get callsAfterRefusal(): number {
		return this._callsAfter;
	}

	record(step: number, refusal: IAccessRefusal | undefined): boolean {
		if (refusal) {
			this._refusals.push(refusal);
			this._refusedSteps.add(step);
			this._firstRefusedStep ??= step;
		} else if (this._firstRefusedStep !== undefined && step > this._firstRefusedStep) {
			this._callsAfter++;
		}
		return this.shouldStop();
	}

	shouldStop(): boolean {
		return this._refusedSteps.size >= this.limit || this._callsAfter >= this.callsAfterLimit;
	}
}

/** The parts of a tool context (codingTools.ts ICodingToolContext) the refusal messages use. */
export interface IRefusalPlaces {
	readonly whereToAdd: string;
	readonly whereToAddPermission?: (permission: string) => string;
	readonly refusalAdvice?: string;
}

/** A permission refusal of a run with these places. */
export function permissionRefusal(places: IRefusalPlaces, permission: string, label: string | undefined, error: string): IAccessRefusal {
	return { kind: 'permission', missing: permission, ...(label ? { label } : {}), whereToAdd: places.whereToAddPermission?.(permission) ?? places.whereToAdd, error };
}

/** The tool result text of a refusal with these places (the advice: the card's, else Agent Central's). */
export function refusalResultFor(places: IRefusalPlaces, r: IAccessRefusal, extra?: Record<string, unknown>): string {
	return accessRefusalResultText(r, places.refusalAdvice ?? CENTRAL_REFUSAL_ADVICE, extra);
}
