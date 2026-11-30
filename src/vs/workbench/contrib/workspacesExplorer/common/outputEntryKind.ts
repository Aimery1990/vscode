/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * UI-55: how the ticket page's Output card reads and shows one entry depends on the component the entry comes from
 * (an AI Prompt keeps its `output` / `text`, a Python card its `result`, a Table its rows, ...). The kind is decided by
 * that component's type only, never by the entry's name: "Linkedin Job Info Summary" from a Python card is a Python
 * value, not an AI prompt; "Rapid Table Check" from a Text card is plain text, not an HTTP request or a table.
 * An entry with no matching component (a custom / expression entry) is 'other' and shows its stored value as is.
 */

export type OutputEntryKind = 'prompt' | 'browser' | 'python' | 'parameters' | 'table' | 'ssh' | 'http_request' | 'other';

/** The part of a template component the Output card needs to find an entry's source. */
export interface IOutputEntrySource {
	readonly id?: string;
	readonly label?: string;
	readonly type?: string;
}

const KIND_BY_TYPE: Readonly<Record<string, OutputEntryKind>> = {
	prompt: 'prompt',
	browser: 'browser',
	python: 'python',
	parameters: 'parameters',
	table: 'table',
	ssh: 'ssh',
	http_request: 'http_request'
};

/** The kind of an Output entry, from its source component's type ('other' when there is no source component). */
export function outputEntryKind(source: { readonly type?: string } | undefined): OutputEntryKind {
	const type = source?.type;
	return (type && Object.prototype.hasOwnProperty.call(KIND_BY_TYPE, type)) ? KIND_BY_TYPE[type] : 'other';
}

const norm = (s: string) => s.trim().toLowerCase().replace(/_/g, ' ');

/**
 * The component an Output entry comes from: the first component (not an Output) whose label or id equals one of the
 * entry's names (its field key, its label), ignoring case and treating `_` as a space. Names are tried in order.
 */
export function findOutputEntrySource<T extends IOutputEntrySource>(components: readonly T[] | undefined, names: readonly (string | undefined)[]): T | undefined {
	if (!components?.length) {
		return undefined;
	}
	for (const name of names) {
		if (!name || !name.trim()) {
			continue;
		}
		const n = norm(name);
		const found = components.find(c => c.type !== 'output' && ((!!c.label && norm(c.label) === n) || (!!c.id && norm(c.id) === n)));
		if (found) {
			return found;
		}
	}
	return undefined;
}
