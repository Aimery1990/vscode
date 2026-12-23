/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * CI-242: which card a ticket.md value belongs to.
 *
 * A card's value is the `  - **<card title>**: value` line of "Self Defined Data Value". The line keeps the card title
 * because people (and the many line readers of the app) read it; the card itself is identified by its id in the
 * ticket's structure (template snapshot, template or `freestyle_schema.json`), which also remembers the titles the card
 * had before (`previousLabels`). One function decides the owner of every line: a line titled with a card's current
 * title is that card's; a line titled with a card's id or one of its old titles (and no current title) is the value of
 * that card, written before a rename. Such a line is moved to the card's current title: on rename
 * ({@link renameCardValueKeysInTicketMd}, called when a structure is saved) and on read (the ticket page repairs a ticket
 * whose structure was renamed elsewhere). So a rename never leaves the value behind under the old title.
 */

/** The identity of a card as the structure stores it. */
export interface ICardIdentity {
	readonly id?: string;
	readonly label?: string;
	readonly previousLabels?: unknown;
}

/** One line to move: the value under `from` belongs to the card now titled `to` (`cardId`). */
export interface ICardValueKeyMove {
	readonly from: string;
	readonly to: string;
	readonly cardId: string;
}

function previousLabelsOf(card: ICardIdentity): string[] {
	return Array.isArray(card.previousLabels) ? card.previousLabels.filter((l): l is string => typeof l === 'string' && !!l.trim()) : [];
}

const norm = (s: string) => s.trim().toLowerCase();

/**
 * The moves that give every value its card's current title: a key that is no card's current title but is a card's id
 * or old title moves to that card's title. A key claimed by two cards (two cards had the same old title) is left as it
 * is: the owner is not known. Keys of no card (workspace settings, Sub-Workflow metadata, removed cards) stay.
 */
export function planCardValueKeyMoves(keys: readonly string[], cards: readonly ICardIdentity[]): ICardValueKeyMove[] {
	const current = new Set<string>();
	for (const c of cards) {
		if (c.label?.trim()) {
			current.add(norm(c.label));
		}
	}
	const owners = new Map<string, { to: string; cardId: string }[]>();
	const claim = (name: string | undefined, card: ICardIdentity) => {
		if (!name?.trim() || !card.label?.trim() || current.has(norm(name))) {
			return;
		}
		const list = owners.get(norm(name)) ?? [];
		if (!list.some(o => o.cardId === (card.id || card.label))) {
			list.push({ to: card.label, cardId: card.id || card.label });
		}
		owners.set(norm(name), list);
	};
	for (const c of cards) {
		claim(c.id, c);
		for (const p of previousLabelsOf(c)) {
			claim(p, c);
		}
	}
	const moves: ICardValueKeyMove[] = [];
	for (const key of keys) {
		if (current.has(norm(key))) {
			continue;
		}
		const list = owners.get(norm(key));
		if (list?.length === 1) {
			moves.push({ from: key, to: list[0].to, cardId: list[0].cardId });
		}
	}
	return moves;
}

/** The renames of a structure save: cards (by id) whose title changed. */
export function cardTitleRenames(before: readonly ICardIdentity[], after: readonly ICardIdentity[]): { cardId: string; from: string; to: string }[] {
	const old = new Map(before.filter(c => c.id && c.label).map(c => [c.id!, c.label!]));
	const result: { cardId: string; from: string; to: string }[] = [];
	for (const c of after) {
		const was = c.id ? old.get(c.id) : undefined;
		if (was && c.label && was !== c.label) {
			result.push({ cardId: c.id!, from: was, to: c.label });
		}
	}
	return result;
}

/**
 * Remembers each renamed card's old title in its `previousLabels` (so the old title keeps resolving: workflows, values
 * written before). Mutates `after`; returns whether something was added.
 */
export function rememberPreviousCardTitles(before: readonly ICardIdentity[], after: ICardIdentity[]): boolean {
	let changed = false;
	for (const r of cardTitleRenames(before, after)) {
		const card = after.find(c => c.id === r.cardId) as { previousLabels?: unknown } | undefined;
		if (!card) {
			continue;
		}
		const list = Array.isArray(card.previousLabels) ? card.previousLabels as unknown[] : [];
		if (!list.includes(r.from)) {
			card.previousLabels = [...list, r.from];
			changed = true;
		}
	}
	return changed;
}

function asObject(text: string | undefined): Record<string, unknown> | undefined {
	const t = text?.trim();
	if (!t?.startsWith('{')) {
		return undefined;
	}
	try {
		const v = JSON.parse(t);
		return v && typeof v === 'object' && !Array.isArray(v) ? v : undefined;
	} catch {
		return undefined;
	}
}

/**
 * The value of a card that has a value under its current title AND one under an old title: settings objects are
 * merged (the current value wins every property it has, the old one fills the properties it lacks, e.g. a setting the
 * user changed just before the rename); any other value keeps the current one (the old one stays in the work log).
 */
export function mergeMovedCardValue(current: string | undefined, old: string): string {
	if (current === undefined || current.trim() === '') {
		return old;
	}
	const c = asObject(current), o = asObject(old);
	if (c && o) {
		const merged = { ...o, ...c };
		return JSON.stringify(merged) === JSON.stringify(c) ? current : JSON.stringify(merged);
	}
	return current;
}

/** Applies moves to parsed values (`custom` of `parseTicketMdValues`), in place order kept. Returns a new record. */
export function applyCardValueKeyMoves(values: Readonly<Record<string, string>>, moves: readonly ICardValueKeyMove[]): Record<string, string> {
	if (moves.length === 0) {
		return { ...values };
	}
	const from = new Map(moves.map(m => [m.from, m]));
	const out: Record<string, string> = {};
	for (const [k, v] of Object.entries(values)) {
		const m = from.get(k);
		if (!m) {
			out[k] = out[k] === undefined ? v : mergeMovedCardValue(v, out[k]);
			continue;
		}
		out[m.to] = mergeMovedCardValue(out[m.to] ?? values[m.to], v);
	}
	return out;
}

const ENTRY_RE = /^( {1,3}-\s*\*\*)([^*]+)(\*\*:\s?)(.*)$/;

/**
 * The ticket.md text with the moved values under their card's current title. `values` are the full (resolved) values
 * by key, used only when both titles have a value (merged, see {@link mergeMovedCardValue}); a moved line without a
 * value under the new title keeps its text exactly (a `@file(...)` reference keeps its field file). `format` turns a
 * merged value into its line text. Lines outside "Self Defined Data" are never touched.
 */
export function renameCardValueKeysInTicketMd(content: string, moves: readonly ICardValueKeyMove[], values: Readonly<Record<string, string>>, format: (value: string) => string): string {
	if (moves.length === 0) {
		return content;
	}
	const eol = content.includes('\r\n') ? '\r\n' : '\n';
	const lines = content.split(/\r?\n/);
	// entries of the Self Defined Data block: start line, end line (exclusive), key
	const entries: { key: string; start: number; end: number }[] = [];
	let inBlock = false;
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		if (/^###\s+Self Defined Data/.test(line)) {
			inBlock = true;
			continue;
		}
		if (!inBlock) {
			continue;
		}
		if (/^#{1,3}\s/.test(line) || /^---/.test(line) || (/^-\s*\*\*([^*]+)\*\*:/.test(line) && !/^-\s*\*\*Self Defined Data (?:Structure|Value)\*\*:/.test(line))) {
			inBlock = false;
			continue;
		}
		const m = line.match(ENTRY_RE);
		if (m) {
			entries.push({ key: m[2].trim(), start: i, end: i + 1 });
		} else if (entries.length && line.trim() !== '' && !/^-\s*\*\*/.test(line)) {
			entries[entries.length - 1].end = i + 1; // continuation line of a legacy multi-line value
		}
	}
	const byKey = new Map(entries.map(e => [e.key, e]));
	const remove = new Set<number>();
	const replace = new Map<number, string>();
	const merged = applyCardValueKeyMoves(values, moves);
	for (const m of moves) {
		const old = byKey.get(m.from);
		if (!old) {
			continue;
		}
		const target = byKey.get(m.to);
		if (!target || remove.has(target.start)) {
			const mm = lines[old.start].match(ENTRY_RE)!;
			replace.set(old.start, `${mm[1]}${m.to}${mm[3]}${mm[4]}`);
			byKey.set(m.to, old);
			continue;
		}
		const next = merged[m.to];
		if (next !== undefined && next !== values[m.to]) {
			const tm = lines[target.start].match(ENTRY_RE)!;
			replace.set(target.start, `${tm[1]}${tm[2]}${tm[3]}${format(next)}`);
			for (let i = target.start + 1; i < target.end; i++) {
				remove.add(i);
			}
		}
		for (let i = old.start; i < old.end; i++) {
			remove.add(i);
		}
	}
	const out: string[] = [];
	lines.forEach((l, i) => {
		if (!remove.has(i)) {
			out.push(replace.get(i) ?? l);
		}
	});
	return out.join(eol);
}
