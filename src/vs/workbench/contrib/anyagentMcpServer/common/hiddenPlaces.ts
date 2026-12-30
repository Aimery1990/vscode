/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { escapeRegExpCharacters } from '../../../../base/common/strings.js';

/*
 * CI-312: a protected location inside a workspace (a ticket's folder, for example) is not only refused when it is named:
 * lists, trees, histories and error messages do not tell another AI app that it is there.
 */

/** A protected folder or file: its full paths, and the workspace folder it lies in. */
export interface IHiddenPlace {
	readonly paths: readonly string[];
	readonly root: string;
	/** The names of the ticket folders inside of it (their IDs). */
	readonly tickets?: readonly string[];
}

const HIDDEN = '(protected)';
/** The fields that say which ticket or folder an object is about. */
const PLACE_KEY = /(^id$|ticket_?id|path|uri|folder)/i;
export const TICKET_ID = /^[A-Za-z][\w]*-\d{2,}$/;

function patternOf(places: readonly IHiddenPlace[]): RegExp | undefined {
	const names = new Set<string>();
	for (const { paths, root, tickets } of places) {
		tickets?.forEach(t => names.add(t));
		for (const path of paths) {
			names.add(path);
			names.add(encodeURI(path));
			const inner = path.toLowerCase().startsWith(root.toLowerCase() + '/') ? path.slice(root.length + 1) : '';
			if (inner.includes('/')) {
				names.add(inner);
			}
			const name = path.slice(path.lastIndexOf('/') + 1);
			if (TICKET_ID.test(name)) {
				names.add(name);
			}
		}
	}
	names.delete('');
	if (!names.size) {
		return undefined;
	}
	// (the longest first; with what follows inside of it; never the start of a longer name)
	const list = [...names].sort((a, b) => b.length - a.length).map(escapeRegExpCharacters).join('|');
	return new RegExp(`(?<![\\w-])(?:file://)?(?:${list})(?![\\w-])(?:/[^\\s"'\`,;)\\]]*)?`, 'gi');
}

/** The answer of a tool without the protected places: entries about one are left out, any other mention is masked. */
export function withoutHiddenPlaces(text: string, places: readonly IHiddenPlace[]): string {
	const pattern = patternOf(places);
	if (!pattern) {
		return text;
	}
	const names = (s: string) => { pattern.lastIndex = 0; return pattern.test(s); };
	// (a text of several lines, like a drawn tree, loses the lines about it: a line can hold a title too)
	const mask = (s: string) => s.includes('\n') ? s.split('\n').filter(line => !names(line)).join('\n') : s.replace(pattern, HIDDEN);
	const isAbout = (v: unknown): boolean => typeof v === 'string' ? names(v)
		: !!v && typeof v === 'object' && !Array.isArray(v) && Object.entries(v).some(([k, x]) => PLACE_KEY.test(k) && typeof x === 'string' && names(x));
	const clean = (v: unknown): unknown => {
		if (typeof v === 'string') {
			return mask(v);
		}
		if (Array.isArray(v)) {
			return v.filter(x => !isAbout(x)).map(clean);
		}
		if (v && typeof v === 'object') {
			return Object.fromEntries(Object.entries(v).filter(([k, x]) => !names(k) && !(typeof x === 'object' && isAbout(x))).map(([k, x]) => [k, clean(x)]));
		}
		return v;
	};
	let data: unknown;
	try {
		data = JSON.parse(text);
	} catch {
		return mask(text) || HIDDEN;
	}
	return typeof data === 'object' ? JSON.stringify(clean(data), undefined, text.includes('\n') ? 2 : undefined) : mask(text);
}
