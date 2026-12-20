/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * ANYAG-0882: long texts are not retyped by the model. A setting value of anyagent_edit_components (or a value of
 * anyagent_update_ticket) may be {"from_file": "<path>", "from_heading": "## Goal", "to_heading": "## Rules"}: the text
 * is copied verbatim from that file (one section of it when headings are given). The file is read by the caller with
 * its own read rules (Read files, allowed folders, the permission request when they are missing).
 */

/** The tools whose arguments may hold from_file values. */
export const FROM_FILE_TOOLS: readonly string[] = ['anyagent_edit_components', 'anyagent_update_ticket'];

export interface IFromFileRef {
	readonly from_file: string;
	readonly from_heading?: string;
	readonly to_heading?: string;
}

function isRecord(v: unknown): v is Record<string, unknown> {
	return !!v && typeof v === 'object' && !Array.isArray(v);
}

/** True for the error side of a result ({ error }). */
export function isFromFileError<T>(r: T | { readonly error: string }): r is { readonly error: string } {
	return typeof (r as { error?: unknown }).error === 'string';
}

export function isFromFileRef(v: unknown): v is IFromFileRef {
	return isRecord(v) && typeof v.from_file === 'string' && Object.keys(v).every(k => k === 'from_file' || k === 'from_heading' || k === 'to_heading');
}

/** Every from_file value in the arguments (any depth; also inside a JSON text value). */
export function fromFileRefs(args: unknown): IFromFileRef[] {
	const out: IFromFileRef[] = [];
	const walk = (v: unknown) => {
		if (isFromFileRef(v)) {
			out.push(v);
		} else if (Array.isArray(v)) {
			v.forEach(walk);
		} else if (isRecord(v)) {
			Object.values(v).forEach(walk);
		} else if (typeof v === 'string' && v.includes('"from_file"') && /^\s*[{[]/.test(v)) {
			try { walk(JSON.parse(v)); } catch { /* not JSON */ }
		}
	};
	walk(args);
	return out;
}

const headingLevel = (line: string) => /^(#{1,6})\s/.exec(line.trim())?.[1].length;
const sameHeading = (line: string, heading: string) => line.trim().replace(/\s+/g, ' ').toLowerCase() === heading.trim().replace(/\s+/g, ' ').toLowerCase();

/**
 * The section of `text` below the line `from` (the heading line itself is not included) up to the line `to` (not
 * included); without `to`: up to the next heading of the same or a higher level; without `from`: the whole text.
 * Blank lines at both ends and a closing rule line (---) are dropped; nothing else is changed.
 */
export function textSection(text: string, from?: string, to?: string): { text: string } | { error: string } {
	const lines = text.split(/\r?\n/);
	let start = 0;
	let level: number | undefined;
	if (from?.trim()) {
		const i = lines.findIndex(l => sameHeading(l, from));
		if (i < 0) {
			const heads = lines.filter(l => headingLevel(l) !== undefined).map(l => l.trim()).slice(0, 40);
			return { error: `the heading "${from}" is not in the file. Its headings: ${heads.join(' | ') || '(none)'}` };
		}
		start = i + 1;
		level = headingLevel(lines[i]);
	}
	let end = lines.length;
	if (to?.trim()) {
		const j = lines.findIndex((l, k) => k >= start && sameHeading(l, to));
		if (j < 0) {
			return { error: `the heading "${to}" is not in the file after ${from ? `"${from}"` : 'its start'}` };
		}
		end = j;
	} else if (level !== undefined) {
		const j = lines.findIndex((l, k) => k >= start && (headingLevel(l) ?? 99) <= level!);
		end = j < 0 ? lines.length : j;
	}
	const part = lines.slice(start, end);
	while (part.length && !part[0].trim()) {
		part.shift();
	}
	// blank lines and a closing rule ("---", "***", "___" before the next heading) are not part of the section
	while (part.length && (!part[part.length - 1].trim() || /^\s*([-*_])\s*\1\s*\1[\s\-*_]*$/.test(part[part.length - 1]))) {
		part.pop();
	}
	return { text: part.join('\n') };
}

/**
 * The arguments with every from_file value replaced by its text. `read` reads a whole file (its own rules) and returns
 * its text or an error (the call is then not run: the error says why). JSON text values are rewritten as JSON text.
 */
export async function resolveFromFileArgs(args: Record<string, unknown>, read: (path: string) => Promise<{ text: string } | { error: string }>): Promise<{ args: Record<string, unknown>; files: string[] } | { error: string }> {
	const refs = fromFileRefs(args);
	if (!refs.length) {
		return { args, files: [] };
	}
	const files = new Map<string, { text: string } | { error: string }>();
	for (const r of refs) {
		if (!files.has(r.from_file)) {
			files.set(r.from_file, await read(r.from_file));
		}
	}
	let problem: string | undefined;
	const map = (v: unknown): unknown => {
		if (problem) {
			return v;
		}
		if (isFromFileRef(v)) {
			const f = files.get(v.from_file)!;
			if (isFromFileError(f)) {
				problem = `Not run: from_file "${v.from_file}" could not be read: ${f.error}`;
				return v;
			}
			const s = textSection(f.text, v.from_heading, v.to_heading);
			if (isFromFileError(s)) {
				problem = `Not run: from_file "${v.from_file}": ${s.error}.`;
				return v;
			}
			return s.text;
		}
		if (Array.isArray(v)) {
			return v.map(map);
		}
		if (isRecord(v)) {
			return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, map(x)]));
		}
		if (typeof v === 'string' && v.includes('"from_file"') && /^\s*[{[]/.test(v)) {
			try { return JSON.stringify(map(JSON.parse(v))); } catch { return v; }
		}
		return v;
	};
	const out = map(args) as Record<string, unknown>;
	return problem ? { error: problem } : { args: out, files: [...files.keys()] };
}
