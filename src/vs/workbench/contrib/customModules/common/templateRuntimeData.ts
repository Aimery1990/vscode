/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * CI-149 (ANYAG-0646): results of a run belong to the ticket that ran, never to its template.
 *
 * The template designer can run a card (generate a Text to Speech preview, run a table query, send an HTTP request, run
 * Python / SSH / Git / Shell / Check, ...). Older versions saved what came back into the template file: one template
 * carried 3.5 MB of inline audio, two others megabytes of cached query rows. Every template load, every workspace copy,
 * every version kept in the history and every new ticket's snapshot carried them too.
 *
 * {@link TEMPLATE_RUNTIME_ONLY_KEYS} is the one list of component keys that only hold the result of a run. They are
 * removed whenever a template is written (designer saves, AI tools, workspace copies, the version history, restores)
 * and when a ticket is created from a template (its snapshot and the workspace copy made for it). Ticket data is never
 * touched: a ticket keeps its own audio, rows and responses.
 *
 * The cleanup script for files written before this (jobs repo:
 * any_agent_202607/scripts/anyag_clean_template_runtime_data.py) uses the same list; keep both in step.
 *
 * This file has no imports, so every layer (templates, snapshots, AI tool results) can use it.
 */

/** Component keys that only hold the result of a run (never a setting), with what they are. */
export const TEMPLATE_RUNTIME_ONLY_KEYS: ReadonlyMap<string, string> = new Map([
	// Text to Speech
	['ttsAudioDataUrl', 'inline audio of a Text to Speech card'],
	['ttsAudioFile', 'audio file of the last Text to Speech run'],
	// Data Table
	['lastQueryRows', 'cached rows of the last table query'],
	['debugSqlOutput', 'summary of the last SQL run'],
	// AI prompt
	['debugPromptOutput', 'reply of the last prompt run'],
	['lastSentPrompt', 'prompt text sent by the last run'],
	['lastSentPayload', 'request sent by the last run'],
	// Python
	['pythonOutput', 'console output of the last Python run'],
	['pythonResult', 'return value of the last Python run'],
	['pythonStructuredData', 'structured result of the last Python run'],
	['structuredData', 'structured result of the last run'],
	// HTTP Request
	['httpResponseStatus', 'status of the last HTTP response'],
	['httpResponseStatusText', 'status text of the last HTTP response'],
	['httpResponseHeaders', 'headers of the last HTTP response'],
	['httpResponseBody', 'body of the last HTTP response'],
	['httpResponseData', 'parsed body of the last HTTP response'],
	['httpLastExecutionTime', 'time of the last HTTP request'],
	['httpLastDurationMs', 'duration of the last HTTP request'],
	// SSH
	['sshOutput', 'terminal text of the last SSH run'],
	['sshLastOutput', 'output of the last SSH run'],
	['sshLastRawOutput', 'raw output of the last SSH run'],
	['sshLastRawEntries', 'raw output per command of the last SSH run'],
	// Git / Shell / Check / Browser
	['gitLastResult', 'result of the last Git run'],
	['shellLastResult', 'result of the last Shell run'],
	['checkLastResult', 'result of the last Check run'],
	['lastResolvedUrl', 'URL of the last browser run'],
	// any card run
	['debugOutput', 'debug output of the last run'],
	['lastExecutionLog', 'log of the last run'],
	['lastExecutionOutput', 'output of the last run'],
	['lastExecutionStatus', 'status of the last run'],
	['lastExecutionDurationMs', 'duration of the last run'],
	['lastExecutedAt', 'time of the last run'],
	['lastExecutionExitCode', 'exit code of the last run']
]);

/**
 * The runtime keys that are large cached data (megabytes in a file): CI-148 leaves them out of every tool result an AI
 * reads, also of ticket data (the AI reads table rows with the table tool instead).
 */
export const BULKY_RUNTIME_CACHE_KEYS: ReadonlyMap<string, string> = new Map([
	['lastQueryRows', 'cached rows of the last table query (read rows with anyagent_operate_ticket_table)'],
	['ttsAudioDataUrl', 'inline audio of a Text to Speech card']
]);

/**
 * A template key (not a component key) that lists older content hashes of this same content: the hashes the template
 * had while it still carried run results (before CI-149 they counted as content). Bookkeeping only; a workspace copy
 * "based on" one of them is based on this content.
 */
export const TEMPLATE_HASH_ALIASES_KEY = 'contentHashAliases';

export function isTemplateRuntimeKey(key: string): boolean {
	return TEMPLATE_RUNTIME_ONLY_KEYS.has(key);
}

/** The runtime keys a component has (with a value). */
export function runtimeKeysOf(field: unknown): string[] {
	if (!field || typeof field !== 'object' || Array.isArray(field)) {
		return [];
	}
	return Object.keys(field).filter(k => TEMPLATE_RUNTIME_ONLY_KEYS.has(k) && Reflect.get(field, k) !== undefined);
}

/** The template has a component with run results. */
export function hasTemplateRuntimeData(template: unknown): boolean {
	const fields = template && typeof template === 'object' ? Reflect.get(template, 'fields') : undefined;
	return Array.isArray(fields) && fields.some(f => runtimeKeysOf(f).length > 0);
}

/** Removes the runtime keys of one component in place; true when something was removed. */
export function stripFieldRuntimeData(field: object): boolean {
	let removed = false;
	for (const k of runtimeKeysOf(field)) {
		Reflect.deleteProperty(field, k);
		removed = true;
	}
	return removed;
}

/**
 * The template without run results: a copy whose components have no {@link TEMPLATE_RUNTIME_ONLY_KEYS}, everything else
 * (settings, bookkeeping, non-enumerable markers of the input are NOT carried) as it was. A template without run
 * results comes back unchanged (the same object).
 */
export function withoutTemplateRuntimeData<T extends object>(template: T): T {
	if (!hasTemplateRuntimeData(template)) {
		return template;
	}
	const fields = Reflect.get(template, 'fields') as unknown[];
	const copy: T = { ...template };
	Reflect.set(copy, 'fields', fields.map(f => {
		if (runtimeKeysOf(f).length === 0) {
			return f;
		}
		const c = { ...(f as object) };
		stripFieldRuntimeData(c);
		return c;
	}));
	return copy;
}

/** Removes the run results of every component of `template` in place (for a clone about to be written). */
export function stripTemplateRuntimeDataInPlace(template: object): boolean {
	const fields = Reflect.get(template, 'fields');
	let removed = false;
	if (Array.isArray(fields)) {
		for (const f of fields) {
			if (f && typeof f === 'object' && !Array.isArray(f)) {
				removed = stripFieldRuntimeData(f) || removed;
			}
		}
	}
	return removed;
}

/** Quick text test: the YAML / JSON text of a template may hold run results (then parse it to be sure). */
export function mayHaveTemplateRuntimeData(text: string): boolean {
	for (const k of TEMPLATE_RUNTIME_ONLY_KEYS.keys()) {
		if (text.includes(k)) {
			return true;
		}
	}
	return false;
}

/** The stored hash aliases of a template ({@link TEMPLATE_HASH_ALIASES_KEY}). */
export function storedHashAliasesOf(template: unknown): string[] {
	const v = template && typeof template === 'object' ? Reflect.get(template, TEMPLATE_HASH_ALIASES_KEY) : undefined;
	return Array.isArray(v) ? v.filter((h): h is string => typeof h === 'string' && h.length > 0) : [];
}
