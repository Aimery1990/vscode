/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { findSecretInMemory, IMemoryRecord, isMemoryType, MEMORY_INDEX_MAX_LINES, MemoryType, normalizeMemoryName } from './agentMemory.js';

/*
 * CI-162: "Check memories" of the Memory panel (memory phase P3, design 4.6).
 * 1. Memories that mention a ticket ID or a template that no longer exists are flagged ("Mentions ANYAG-0123, which no
 *    longer exists."); the user decides what to do.
 * 2. When a scope's index has more than MEMORY_INDEX_MAX_LINES lines, or two memories have nearly the same name, the
 *    chat model is asked for a clean-up suggestion (merge duplicates, delete outdated ones). The suggestion is a list the
 *    user confirms item by item (Apply / Skip). Nothing changes without the user's click.
 */

export type MemoryMentionKind = 'ticket' | 'template';

export interface IMemoryMentions {
	readonly tickets: readonly string[];
	readonly templates: readonly string[];
}

/** A ticket ID: a code of 2-12 capital letters / digits, a dash, 4 or more digits (ANYAG-0123, DEMO-0000). */
const TICKET_ID = /\b([A-Z][A-Z0-9]{1,11}-\d{4,})\b/g;
/** A template named in the text: `template "Name"`, `"Name" template`, also with ' or ` quotes. */
const TEMPLATE_NAMES: readonly RegExp[] = [
	/\btemplate\s+["'`\u201c]([^"'`\u201d\n]{2,80})["'`\u201d]/gi,
	/["'`\u201c]([^"'`\u201d\n]{2,80})["'`\u201d]\s+(?:ticket\s+)?template\b/gi
];

/** The ticket IDs and template names a memory's text mentions (each once, in order). */
export function findMemoryMentions(text: string): IMemoryMentions {
	const tickets: string[] = [];
	const templates: string[] = [];
	for (const m of String(text ?? '').matchAll(TICKET_ID)) {
		if (!tickets.includes(m[1])) {
			tickets.push(m[1]);
		}
	}
	for (const re of TEMPLATE_NAMES) {
		for (const m of String(text ?? '').matchAll(re)) {
			const name = m[1].trim();
			if (name && !templates.some(t => t.toLowerCase() === name.toLowerCase())) {
				templates.push(name);
			}
		}
	}
	return { tickets, templates };
}

export interface IMemoryMentionProblem {
	readonly scope: IMemoryRecord['scope'];
	readonly name: string;
	readonly kind: MemoryMentionKind;
	readonly mention: string;
	/** The plain sentence the panel shows. */
	readonly text: string;
}

export interface IMentionLookup {
	/**
	 * Whether `code` is the code of a managed workspace (ANYAG, FINDJ, ...). Only `CODE-1234` with a known code counts as
	 * a ticket ID, so ISO-8601 or UTF-8000 are never flagged.
	 */
	isWorkspaceCode(code: string): boolean;
	ticketExists(id: string): boolean;
	templateExists(name: string): boolean;
	/** False when the ticket search did not reach every ticket (a ticket not found may still exist). */
	readonly ticketsComplete: boolean;
}

/** The mentions of ticket IDs and templates that no longer exist, one problem per memory and mention. */
export function findStaleMentions(memories: readonly Pick<IMemoryRecord, 'scope' | 'name' | 'description' | 'body'>[], lookup: IMentionLookup): IMemoryMentionProblem[] {
	const out: IMemoryMentionProblem[] = [];
	for (const m of memories) {
		const found = findMemoryMentions(`${m.description}\n${m.body}`);
		for (const id of found.tickets) {
			if (!lookup.isWorkspaceCode(id.replace(/-\d+$/, '')) || lookup.ticketExists(id)) {
				continue;
			}
			out.push({
				scope: m.scope, name: m.name, kind: 'ticket', mention: id,
				text: lookup.ticketsComplete ? `Mentions ${id}, which no longer exists.` : `Mentions ${id}, which was not found (not every ticket could be searched).`
			});
		}
		for (const t of found.templates) {
			if (!lookup.templateExists(t)) {
				out.push({ scope: m.scope, name: m.name, kind: 'template', mention: t, text: `Mentions the template "${t}", which no longer exists.` });
			}
		}
	}
	return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Near-duplicate names
// ---------------------------------------------------------------------------------------------------------------

function editDistance(a: string, b: string): number {
	const dp = Array.from({ length: b.length + 1 }, (_, j) => j);
	for (let i = 1; i <= a.length; i++) {
		let prev = dp[0];
		dp[0] = i;
		for (let j = 1; j <= b.length; j++) {
			const tmp = dp[j];
			dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
			prev = tmp;
		}
	}
	return dp[b.length];
}

const NAME_FILLER = new Set(['the', 'a', 'an', 'of', 'to', 'in', 'on', 'for', 'and', 'use', 'always', 'user', 'prefers']);

/** Whether two memory names say nearly the same thing ("reply-in-english" / "reply-english", "answers-short" / "short-answers"). */
export function namesNearlySame(a: string, b: string): boolean {
	const x = normalizeMemoryName(a);
	const y = normalizeMemoryName(b);
	if (!x || !y || x === y) {
		return !!x && x === y;
	}
	const wx = x.split('-').filter(w => w && !NAME_FILLER.has(w));
	const wy = y.split('-').filter(w => w && !NAME_FILLER.has(w));
	const sx = new Set(wx);
	const sy = new Set(wy);
	if (sx.size && sx.size === sy.size && [...sx].every(w => sy.has(w))) {
		return true; // the same words in another order or with filler words
	}
	const shorter = Math.min(x.length, y.length);
	if (shorter >= 6 && editDistance(x, y) <= (shorter >= 12 ? 2 : 1)) {
		return true;
	}
	const shared = [...sx].filter(w => sy.has(w)).length;
	const union = new Set([...sx, ...sy]).size;
	return shared >= 2 && shared / union >= 0.6;
}

/** Groups of memories (2 or more names) whose names are nearly the same, each group sorted by name. */
export function findNearDuplicateNames(names: readonly string[]): string[][] {
	const list = [...new Set(names)].sort();
	const parent = list.map((_, i) => i);
	const find = (i: number): number => parent[i] === i ? i : (parent[i] = find(parent[i]));
	for (let i = 0; i < list.length; i++) {
		for (let j = i + 1; j < list.length; j++) {
			if (namesNearlySame(list[i], list[j])) {
				parent[find(j)] = find(i);
			}
		}
	}
	const groups = new Map<number, string[]>();
	list.forEach((n, i) => {
		const r = find(i);
		groups.set(r, [...(groups.get(r) ?? []), n]);
	});
	return [...groups.values()].filter(g => g.length > 1);
}

/** Whether a scope needs a clean-up suggestion: its index is longer than the system prompt takes, or it has near-duplicates. */
export function needsCleanupSuggestion(memoryCount: number, duplicateGroups: readonly (readonly string[])[], maxLines = MEMORY_INDEX_MAX_LINES): { readonly needed: boolean; readonly reason: string } {
	if (memoryCount > maxLines) {
		return { needed: true, reason: `The index has ${memoryCount} lines (more than ${maxLines}, so the AI does not see all of them).` };
	}
	if (duplicateGroups.length) {
		return { needed: true, reason: `Some memories have nearly the same name: ${duplicateGroups.map(g => g.join(' / ')).join('; ')}.` };
	}
	return { needed: false, reason: '' };
}

// ---------------------------------------------------------------------------------------------------------------
// The model's clean-up suggestion
// ---------------------------------------------------------------------------------------------------------------

export const MEMORY_CLEANUP_SYSTEM_PROMPT = `You tidy up the long-term memory of AnyAgent's assistant: short notes about the user and their workspace, one note per file. Suggest how to make the list shorter and clearer:
1. Merge memories that say the same thing (or nearly) into one.
2. Delete memories that are outdated or contradicted by a newer one.
Only suggest changes that are clearly right; keep everything that still matters. Never put passwords, keys or tokens in a memory.
Reply with a JSON array only (no other text). Each item is one of:
{"action": "merge", "names": ["name-a", "name-b"], "into": "kept-name", "description": "one line", "type": "preference|correction|decision|fact|project", "body": "the merged text", "reason": "why, in plain words"}
{"action": "delete", "name": "name-c", "reason": "why, in plain words"}
"names" and "name" must be names from the list. "into" may be one of "names" or a new short name (lower case words joined by -). Reply [] when nothing should change.`;

/** The model's request: the scope and its memories (text cut to 600 characters each), and why it is asked. */
export function buildCleanupRequest(scopeLabel: string, memories: readonly Pick<IMemoryRecord, 'name' | 'description' | 'type' | 'updated' | 'body'>[], reason: string): string {
	const lines = [`=== ${scopeLabel} (${memories.length} memories) ===`, `Why a suggestion is asked: ${reason}`, ''];
	for (const m of memories) {
		const body = m.body.length > 600 ? `${m.body.slice(0, 600)} [...]` : m.body;
		lines.push(`- name: ${m.name}`, `  type: ${m.type}; updated: ${m.updated}`, `  description: ${m.description}`, `  text: ${body.replace(/\n/g, '\n    ')}`, '');
	}
	lines.push('Write the JSON array now.');
	return lines.join('\n');
}

export type MemoryCleanupSuggestion =
	| { readonly id: number; readonly action: 'merge'; readonly names: readonly string[]; readonly into: string; readonly description: string; readonly type: MemoryType; readonly body: string; readonly reason: string }
	| { readonly id: number; readonly action: 'delete'; readonly name: string; readonly reason: string };

/** The JSON array in a model reply (a ```json block, or the first [...] of the text). */
function jsonArrayOf(reply: string): unknown[] | undefined {
	const text = String(reply ?? '').replace(/<think>[\s\S]*?<\/think>/g, '');
	const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
	const candidates = [fenced?.[1], text.slice(text.indexOf('['), text.lastIndexOf(']') + 1)].filter((x): x is string => !!x && x.trim().startsWith('['));
	for (const c of candidates) {
		try {
			const v = JSON.parse(c);
			if (Array.isArray(v)) {
				return v;
			}
		} catch { /* next */ }
	}
	return undefined;
}

/**
 * The usable items of the model's suggestion: merges of 2+ existing names with a text, deletes of an existing name.
 * Items naming unknown memories, empty merges and texts that look like a secret are dropped. Throws when the reply has
 * no JSON array (the panel shows the reply as the original error).
 */
export function parseCleanupSuggestions(reply: string, knownNames: readonly string[]): MemoryCleanupSuggestion[] {
	const arr = jsonArrayOf(reply);
	if (!arr) {
		throw new Error(`The AI model did not reply with a list. Its reply: ${String(reply ?? '').slice(0, 500)}`);
	}
	const known = new Set(knownNames);
	const used = new Set<string>();
	const out: MemoryCleanupSuggestion[] = [];
	for (const raw of arr) {
		if (!raw || typeof raw !== 'object') {
			continue;
		}
		const r = raw as Record<string, unknown>;
		const reason = String(r.reason ?? '').replace(/\s+/g, ' ').trim();
		if (r.action === 'merge') {
			const names = [...new Set((Array.isArray(r.names) ? r.names : []).map(n => normalizeMemoryName(n)).filter(n => known.has(n) && !used.has(n)))];
			const into = normalizeMemoryName(r.into) || names[0];
			const body = String(r.body ?? '').trim();
			const description = String(r.description ?? '').replace(/\s+/g, ' ').trim();
			if (names.length < 2 || !into || !body || findSecretInMemory(`${into}\n${description}\n${body}`)) {
				continue;
			}
			if (known.has(into) && !names.includes(into)) {
				continue; // would overwrite a memory that is not part of the merge
			}
			names.forEach(n => used.add(n));
			out.push({ id: out.length + 1, action: 'merge', names, into, description: description || body.split('\n')[0].slice(0, 120), type: isMemoryType(r.type) ? r.type : 'fact', body, reason });
		} else if (r.action === 'delete') {
			const name = normalizeMemoryName(r.name);
			if (!known.has(name) || used.has(name)) {
				continue;
			}
			used.add(name);
			out.push({ id: out.length + 1, action: 'delete', name, reason });
		}
	}
	return out;
}

/** The plain words of a suggestion item for the panel. */
export function describeCleanupSuggestion(s: MemoryCleanupSuggestion): string {
	return s.action === 'merge'
		? `Merge ${s.names.join(', ')} into "${s.into}"${s.reason ? `: ${s.reason}` : '.'}`
		: `Delete ${s.name}${s.reason ? `: ${s.reason}` : '.'}`;
}
