/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { mutualLinkIssueMessage } from './ticketWaitGraph.js';

/*
 * Ticket paths and ticket relations (CI-118): pure logic shared by the AI ticket tools and the Workspaces UI.
 *
 * Parent / child relations are natural from the folder path: a ticket's parent is the ticket folder that contains it.
 * Nothing records the children of a ticket (no `Sub Tickets` list, no `Parent Path` bookkeeping). Every ticket records
 * its own place instead: `- **Ticket Path**: ANYAG-0001/ANYAG-0328/ANYAG-0329` (folder path relative to the workspace
 * root, `/` for the workspace root ticket itself) in the Overview of `.agents/ticket.md`, next to the Ticket ID.
 * The folder always wins: a Ticket Path that does not match the folder is a stale record (see the relation check).
 *
 * The managed relations are stored as ticket IDs: Link To / Linked By (two sides of one link) and Depends On (one side).
 */

export const TICKET_PATH_FIELD_KEY = 'Ticket Path';
/** The Ticket Path of the workspace root ticket. */
export const ROOT_TICKET_PATH = '/';

function trimSlashes(p: string): string {
	return p.replace(/\\/g, '/').replace(/\/{2,}/g, '/').replace(/^\/+|\/+$/g, '');
}

/**
 * The Ticket Path of the folder `ticketFolderPath` in the workspace `workspaceRootPath` (both `/`-separated paths, e.g.
 * `URI.path`): the relative segments joined by `/`, `/` for the root itself; undefined when the folder is not inside.
 */
export function computeTicketPath(workspaceRootPath: string, ticketFolderPath: string): string | undefined {
	const root = trimSlashes(workspaceRootPath);
	const folder = trimSlashes(ticketFolderPath);
	if (folder === root) {
		return ROOT_TICKET_PATH;
	}
	if (root === '') {
		return folder;
	}
	if (folder.startsWith(root + '/')) {
		return folder.slice(root.length + 1);
	}
	return undefined;
}

/** A Ticket Path as written by a person or an AI (`/A/B/`, `A\B`, empty) in its stored form (`A/B`, `/` for the root). */
export function normalizeTicketPath(value: string | undefined): string {
	const t = trimSlashes((value || '').trim());
	return t === '' || t === '.' ? ROOT_TICKET_PATH : t;
}

/** The Ticket Path of the parent ticket (`/` for a top-level ticket), undefined for the workspace root. */
export function parentTicketPathOf(ticketPath: string): string | undefined {
	const p = normalizeTicketPath(ticketPath);
	if (p === ROOT_TICKET_PATH) {
		return undefined;
	}
	const idx = p.lastIndexOf('/');
	return idx === -1 ? ROOT_TICKET_PATH : p.slice(0, idx);
}

/**
 * CI-126: `parent_path` is no longer a lookup parameter of the ticket tools. A ticket is identified by its ID or its
 * Ticket Path (e.g. `DEMO-0001/DEMO-0003`); its parent is simply the folder that contains it.
 */
export const REMOVED_PARENT_PATH_MESSAGE = 'parent_path was removed: pass the Ticket Path as ticket_id, e.g. \'DEMO-0001/DEMO-0003\' (a ticket\'s parent is the folder that contains it).';

/** CI-126: the error for tool parameters that still carry the removed `parent_path`, undefined otherwise. */
export function removedParentPathError(parameters: unknown): string | undefined {
	if (!parameters || typeof parameters !== 'object') {
		return undefined;
	}
	const value = (parameters as { parent_path?: unknown }).parent_path;
	return value === undefined || value === null ? undefined : REMOVED_PARENT_PATH_MESSAGE;
}

/** Throws {@link REMOVED_PARENT_PATH_MESSAGE} when the parameters still carry `parent_path`. */
export function assertNoParentPath(parameters: unknown): void {
	const error = removedParentPathError(parameters);
	if (error) {
		throw new Error(error);
	}
}

/**
 * CI-131: Depends On no longer changes a ticket's status, so the manageLinks parameter `update_status_from_dependencies`
 * is gone. Passing it is an error and nothing is changed.
 */
export const REMOVED_UPDATE_STATUS_FROM_DEPENDENCIES_MESSAGE = 'update_status_from_dependencies was removed: Depends On no longer changes a ticket\'s status; nothing was changed.';

/** Throws {@link REMOVED_UPDATE_STATUS_FROM_DEPENDENCIES_MESSAGE} when the parameters still carry `update_status_from_dependencies`. */
export function assertNoUpdateStatusFromDependencies(parameters: unknown): void {
	if (parameters && typeof parameters === 'object') {
		const value = (parameters as { update_status_from_dependencies?: unknown }).update_status_from_dependencies;
		if (value !== undefined && value !== null) {
			throw new Error(REMOVED_UPDATE_STATUS_FROM_DEPENDENCIES_MESSAGE);
		}
	}
}

/** Whether the ticket at `candidate` is `ancestor` itself or lies below it (Ticket Paths). */
export function isSameOrDescendantTicketPath(candidate: string, ancestor: string): boolean {
	const c = normalizeTicketPath(candidate);
	const a = normalizeTicketPath(ancestor);
	if (a === ROOT_TICKET_PATH) {
		return true;
	}
	return c === a || c.startsWith(a + '/');
}

const TICKET_PATH_LINE_RE = /^-\s*\*\*Ticket Path\*\*:\s?(.*)$/;

/** The recorded Ticket Path of a ticket.md (first top-level line), undefined when there is none. */
export function readTicketPath(ticketMd: string): string | undefined {
	for (const line of (ticketMd || '').split(/\r?\n/)) {
		const m = line.match(TICKET_PATH_LINE_RE);
		if (m) {
			return m[1].trim();
		}
	}
	return undefined;
}

/**
 * Writes the Ticket Path line: replaces the existing line, else inserts it right after the Ticket ID line (else the
 * Workspace ID line, else the `## Overview` heading, else after the title line).
 */
export function setTicketPathLine(ticketMd: string, ticketPath: string): string {
	const eol = ticketMd.includes('\r\n') ? '\r\n' : '\n';
	const lines = ticketMd.split(/\r?\n/);
	const line = `- **${TICKET_PATH_FIELD_KEY}**: ${normalizeTicketPath(ticketPath)}`;
	const existing = lines.findIndex(l => TICKET_PATH_LINE_RE.test(l));
	if (existing !== -1) {
		lines[existing] = line;
		return lines.join(eol);
	}
	const anchors = [/^-\s*\*\*Ticket ID\*\*:/, /^-\s*\*\*Workspace ID\*\*:/];
	for (const re of anchors) {
		const idx = lines.findIndex(l => re.test(l));
		if (idx !== -1) {
			lines.splice(idx + 1, 0, line);
			return lines.join(eol);
		}
	}
	const overview = lines.findIndex(l => /^##\s+Overview\s*$/.test(l));
	if (overview !== -1) {
		lines.splice(overview + 1, 0, '', line);
		return lines.join(eol);
	}
	const title = lines.findIndex(l => /^#\s/.test(l));
	lines.splice(title === -1 ? 0 : title + 1, 0, line);
	return lines.join(eol);
}

// ---------------------------------------------------------------------------------------------------------------
// Relations
// ---------------------------------------------------------------------------------------------------------------

export type TicketRelationField = 'Link To' | 'Linked By' | 'Depends On';
export const TICKET_RELATION_FIELDS: readonly TicketRelationField[] = ['Link To', 'Linked By', 'Depends On'];

/** The ticket ID a reference names: the last segment of a path (`/ANYAG-0001/ANYAG-0003` -> `ANYAG-0003`). */
export function ticketIdOfRef(ref: string): string {
	const segs = (ref || '').trim().split(/[/\\]/).filter(Boolean);
	return segs.length > 0 ? segs[segs.length - 1] : (ref || '').trim();
}

export function sameTicketId(a: string, b: string): boolean {
	return a.trim().toLowerCase() === b.trim().toLowerCase();
}

// ---------------------------------------------------------------------------------------------------------------
// Invalid entries (CI-130)
// ---------------------------------------------------------------------------------------------------------------

/**
 * CI-130: deleting or removing a ticket no longer drops its ID from the other tickets' relations: the entry stays and
 * is marked invalid, so a person still sees which ticket was linked and how. Stored as the ID followed by this marker,
 * e.g. `- **Depends On**: ANYAG-0002, ANYAG-0003 (Invalid)`. An invalid entry is no relation: the relation check
 * ignores it, a run with children does not order by it, and only a valid entry is a link a tool or the page follows.
 */
export const INVALID_RELATION_MARKER = '(Invalid)';

/** One entry of a relation line: a ticket ID and whether it is marked {@link INVALID_RELATION_MARKER}. */
export interface ITicketRelationEntry {
	readonly id: string;
	readonly invalid: boolean;
}

const INVALID_SUFFIX_RE = /\s*\(\s*invalid\s*\)\s*$/i;

/** One raw entry (`ANYAG-0003`, `ANYAG-0003 (Invalid)`), undefined for an empty / `None` one. */
export function parseRelationEntry(raw: string): ITicketRelationEntry | undefined {
	const v = (raw || '').trim();
	const invalid = INVALID_SUFFIX_RE.test(v);
	const id = invalid ? v.replace(INVALID_SUFFIX_RE, '').trim() : v;
	if (!id || /^(none|null|undefined|unassigned)$/i.test(id)) {
		return undefined;
	}
	return { id, invalid };
}

/**
 * Every entry of a relation value (`ANYAG-0001, ANYAG-0002 (Invalid)`, `None`, ...), one per ID (case-insensitive), in
 * order. When an ID is listed both valid and invalid, the valid entry wins (in the place of the first one).
 */
export function parseTicketRelationEntries(value: string | undefined): ITicketRelationEntry[] {
	const out: ITicketRelationEntry[] = [];
	for (const raw of (value || '').split(/[,;\n]+/)) {
		const e = parseRelationEntry(raw);
		if (!e) {
			continue;
		}
		const at = out.findIndex(o => sameTicketId(o.id, e.id));
		if (at === -1) {
			out.push(e);
		} else if (out[at].invalid && !e.invalid) {
			out[at] = { id: out[at].id, invalid: false };
		}
	}
	return out;
}

/** The text of one entry: the ID, plus ` (Invalid)` when marked. */
export function formatRelationEntry(entry: ITicketRelationEntry): string {
	return entry.invalid ? `${entry.id} ${INVALID_RELATION_MARKER}` : entry.id;
}

/** The value of a relation line (`None` when empty). */
export function formatRelationEntries(entries: readonly ITicketRelationEntry[]): string {
	return entries.length > 0 ? entries.map(formatRelationEntry).join(', ') : 'None';
}

/** The VALID IDs of a relation value (`ANYAG-0001, ANYAG-0002`, `None`, ...), unique (case-insensitive), in order. Invalid entries are left out. */
export function parseTicketIdList(value: string | undefined): string[] {
	return parseTicketRelationEntries(value).filter(e => !e.invalid).map(e => e.id);
}

function relationLineRe(field: string): RegExp {
	return new RegExp(`^-\\s*\\*\\*${field.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\*\\*:\\s?(.*)$`);
}

function normalizeEntries(field: TicketRelationField, entries: readonly ITicketRelationEntry[]): ITicketRelationEntry[] {
	return field === 'Depends On' ? entries.map(e => ({ id: e.id.toUpperCase(), invalid: e.invalid })) : [...entries];
}

/** Every entry (valid and invalid) of a top-level relation line of ticket.md (empty when the line is missing or `None`). */
export function readRelationEntries(ticketMd: string, field: TicketRelationField): ITicketRelationEntry[] {
	const re = relationLineRe(field);
	for (const line of (ticketMd || '').split(/\r?\n/)) {
		const m = line.match(re);
		if (m) {
			return normalizeEntries(field, parseTicketRelationEntries(m[1]));
		}
	}
	return [];
}

/** The VALID IDs of a top-level relation line of ticket.md (empty when the line is missing or `None`); invalid entries are left out. */
export function readRelationIds(ticketMd: string, field: TicketRelationField): string[] {
	return readRelationEntries(ticketMd, field).filter(e => !e.invalid).map(e => e.id);
}

/** The IDs of the invalid entries of a top-level relation line of ticket.md. */
export function readInvalidRelationIds(ticketMd: string, field: TicketRelationField): string[] {
	return readRelationEntries(ticketMd, field).filter(e => e.invalid).map(e => e.id);
}

/** Whether ticket.md has the top-level relation line at all. */
export function hasRelationLine(ticketMd: string, field: TicketRelationField): boolean {
	const re = relationLineRe(field);
	return (ticketMd || '').split(/\r?\n/).some(l => re.test(l));
}

/**
 * Writes a relation line (`None` when empty). An existing line is replaced; a missing one is added next to the other
 * relation lines (after Depends On / Linked By / Link To), else as a new `### Link` section before the Attachments /
 * Git sections, else at the end. Plain IDs are valid entries; pass entries to keep invalid ones.
 */
export function setRelationLine(ticketMd: string, field: TicketRelationField, ids: readonly (string | ITicketRelationEntry)[]): string {
	const eol = ticketMd.includes('\r\n') ? '\r\n' : '\n';
	const lines = ticketMd.split(/\r?\n/);
	const entries = ids.map(i => typeof i === 'string' ? { id: i, invalid: false } : i);
	const line = `- **${field}**: ${formatRelationEntries(entries)}`;
	const re = relationLineRe(field);
	const idx = lines.findIndex(l => re.test(l));
	if (idx !== -1) {
		lines[idx] = line;
		return lines.join(eol);
	}
	const order: TicketRelationField[] = field === 'Link To' ? ['Linked By', 'Depends On'] : field === 'Linked By' ? ['Link To', 'Depends On'] : ['Linked By', 'Link To'];
	for (const other of order) {
		const at = lines.findIndex(l => relationLineRe(other).test(l));
		if (at !== -1) {
			// Link To goes before Linked By; the others after their anchor
			lines.splice(field === 'Link To' && other === 'Linked By' ? at : at + 1, 0, line);
			return lines.join(eol);
		}
	}
	const linkHeading = lines.findIndex(l => /^###\s+Link\s*$/.test(l));
	if (linkHeading !== -1) {
		lines.splice(linkHeading + 1, 0, line);
		return lines.join(eol);
	}
	const before = lines.findIndex(l => /^###\s+(Git Configuration|Attachments Links)\b/.test(l));
	if (before !== -1) {
		lines.splice(before, 0, '### Link', line, '');
		return lines.join(eol);
	}
	const trimmed = ticketMd.replace(/\s+$/, '');
	return `${trimmed}${eol}${eol}### Link${eol}${line}${eol}`;
}

export interface IRelationEditResult {
	text: string;
	changed: boolean;
	/** Valid IDs before / after. */
	before: string[];
	after: string[];
	/** Invalid entries (IDs) before / after. */
	invalidBefore: string[];
	invalidAfter: string[];
}

/**
 * Adds / removes IDs of one relation line; returns the new text and whether the line changed. `before` / `after` are
 * the valid IDs. CI-130: invalid entries are kept as they are, except that `add` of an ID with an invalid entry makes
 * that entry valid again (in its place), `set` turns a listed invalid ID valid (other invalid entries stay), and
 * `remove` also drops invalid entries of the IDs (unless `keepInvalid`).
 */
export function editRelationIds(ticketMd: string, field: TicketRelationField, edit: { add?: readonly string[]; remove?: readonly string[]; set?: readonly string[]; keepInvalid?: boolean }): IRelationEditResult {
	const beforeEntries = readRelationEntries(ticketMd, field);
	const before = beforeEntries.filter(e => !e.invalid).map(e => e.id);
	const invalidBefore = beforeEntries.filter(e => e.invalid).map(e => e.id);
	let entries: ITicketRelationEntry[];
	if (edit.set) {
		const wanted = parseTicketIdList(edit.set.join(','));
		entries = [];
		// the wanted IDs in their order; the invalid entries not named stay (after them, in their order)
		for (const id of wanted) {
			entries.push({ id, invalid: false });
		}
		for (const e of beforeEntries) {
			if (e.invalid && !wanted.some(w => sameTicketId(w, e.id))) {
				entries.push(e);
			}
		}
	} else {
		entries = [...beforeEntries];
	}
	if (edit.remove && edit.remove.length > 0) {
		entries = entries.filter(e => !(edit.remove!.some(r => sameTicketId(r, e.id)) && (!e.invalid || !edit.keepInvalid)));
	}
	for (const id of edit.add || []) {
		const at = entries.findIndex(e => sameTicketId(e.id, id));
		if (at === -1) {
			entries.push({ id, invalid: false });
		} else if (entries[at].invalid) {
			entries[at] = { id, invalid: false };
		}
	}
	entries = normalizeEntries(field, entries);
	const after = entries.filter(e => !e.invalid).map(e => e.id);
	const invalidAfter = entries.filter(e => e.invalid).map(e => e.id);
	const changed = formatRelationEntries(beforeEntries) !== formatRelationEntries(entries);
	if (!changed && hasRelationLine(ticketMd, field)) {
		return { text: ticketMd, changed: false, before, after, invalidBefore, invalidAfter };
	}
	return { text: setRelationLine(ticketMd, field, entries), changed, before, after, invalidBefore, invalidAfter };
}

/** Removes the IDs `ids` (valid and invalid entries) from every relation line of ticket.md; returns the new text and the fields that changed. */
export function removeIdsFromRelations(ticketMd: string, ids: readonly string[]): { text: string; fields: TicketRelationField[] } {
	let text = ticketMd;
	const fields: TicketRelationField[] = [];
	for (const field of TICKET_RELATION_FIELDS) {
		if (!hasRelationLine(text, field)) {
			continue;
		}
		const r = editRelationIds(text, field, { remove: ids });
		if (r.changed) {
			text = r.text;
			fields.push(field);
		}
	}
	return { text, fields };
}

/** One entry {@link markIdsInvalidInRelations} marked. */
export interface IRelationEntryMark {
	readonly field: TicketRelationField;
	readonly id: string;
}

/**
 * CI-130: marks the valid entries naming one of `ids` (case-insensitive) in every relation line of ticket.md as
 * {@link INVALID_RELATION_MARKER}; the IDs and their order stay. Entries already invalid stay as they are (idempotent).
 * Returns the new text and the entries marked (none: the text is unchanged).
 */
export function markIdsInvalidInRelations(ticketMd: string, ids: readonly string[]): { text: string; marked: IRelationEntryMark[] } {
	let text = ticketMd;
	const marked: IRelationEntryMark[] = [];
	for (const field of TICKET_RELATION_FIELDS) {
		const entries = readRelationEntries(text, field);
		let hit = false;
		const next = entries.map(e => {
			if (!e.invalid && ids.some(id => sameTicketId(id, e.id))) {
				hit = true;
				marked.push({ field, id: e.id });
				return { id: e.id, invalid: true };
			}
			return e;
		});
		if (hit) {
			text = setRelationLine(text, field, next);
		}
	}
	return { text, marked };
}

// ---------------------------------------------------------------------------------------------------------------
// Relation check (CI-118d)
// ---------------------------------------------------------------------------------------------------------------

/** What the relation check knows about one ticket. */
export interface ITicketRelationSnapshot {
	readonly id: string;
	/** From the folder. */
	readonly ticketPath: string;
	/** The `Ticket Path` line of ticket.md (undefined: none). */
	readonly recordedPath: string | undefined;
	readonly removed: boolean;
	readonly isWorkspaceRoot: boolean;
	readonly linkTo: readonly string[];
	readonly linkedBy: readonly string[];
	readonly dependsOn: readonly string[];
	/** UI-102: a key of the ticket's workspace when it is not the checked one (a ticket another workspace names). */
	readonly workspace?: string;
}

export type TicketRelationProblem =
	| 'missing_target'
	| 'removed_target'
	| 'one_sided'
	| 'missing_ticket_path'
	| 'wrong_ticket_path'
	| 'duplicate_ticket_id'
	/** CI-135: tickets that wait for each other (Depends On, or a parent that runs after its children); not fixable automatically. */
	| 'dependency_cycle'
	/** CI-135: two tickets whose Link To name each other; not fixable automatically (a person decides which link goes). */
	| 'mutual_link';

export interface ITicketRelationIssue {
	readonly ticket_id: string;
	readonly ticket_path: string;
	/** UI-102: set when the issue is on a ticket of another workspace (see {@link ITicketRelationSnapshot.workspace}). */
	readonly workspace?: string;
	readonly field: TicketRelationField | 'Ticket Path' | 'Ticket ID';
	readonly value: string;
	readonly problem: TicketRelationProblem;
	readonly message: string;
	/** Whether {@link planRelationFixes} can repair it. */
	readonly fixable: boolean;
}

/**
 * The relation problems of a workspace (read-only): Link To / Linked By / Depends On naming a missing or Removed
 * ticket, one-sided links (A Link To B without B Linked By A, and the reverse), a missing or wrong Ticket Path, and
 * ticket IDs used by more than one folder. Removed tickets are only checked for their Ticket Path.
 * UI-102: `external` are the tickets of the other managed workspaces: an entry naming none of this workspace's tickets
 * names the ticket with that ID there (so it is not missing, and a link to it is checked on both sides). Only the
 * tickets of this workspace are checked.
 */
export function findTicketRelationIssues(tickets: readonly ITicketRelationSnapshot[], external: readonly ITicketRelationSnapshot[] = []): ITicketRelationIssue[] {
	const issues: ITicketRelationIssue[] = [];
	const byId = new Map<string, ITicketRelationSnapshot[]>();
	for (const t of tickets) {
		const key = t.id.toLowerCase();
		byId.set(key, [...(byId.get(key) || []), t]);
	}
	const externalById = new Map<string, ITicketRelationSnapshot[]>();
	for (const t of external) {
		const key = t.id.toLowerCase();
		externalById.set(key, [...(externalById.get(key) || []), t]);
	}
	const find = (id: string) => byId.get(id.toLowerCase())?.[0] ?? externalById.get(id.toLowerCase())?.[0];

	for (const t of tickets) {
		const where = { ticket_id: t.id, ticket_path: t.ticketPath };
		if (t.recordedPath === undefined) {
			issues.push({ ...where, field: 'Ticket Path', value: '(missing)', problem: 'missing_ticket_path', message: `Ticket Path is missing (folder: ${t.ticketPath})`, fixable: true });
		} else if (normalizeTicketPath(t.recordedPath) !== t.ticketPath) {
			issues.push({ ...where, field: 'Ticket Path', value: t.recordedPath, problem: 'wrong_ticket_path', message: `Ticket Path '${t.recordedPath}' does not match the folder (${t.ticketPath})`, fixable: true });
		}
		const same = byId.get(t.id.toLowerCase()) || [];
		if (same.length > 1 && same[0] === t) {
			issues.push({ ...where, field: 'Ticket ID', value: t.id, problem: 'duplicate_ticket_id', message: `Ticket ID ${t.id} is used by ${same.length} folders: ${same.map(s => s.ticketPath).join(', ')}`, fixable: false });
		}
		if (t.removed) {
			continue;
		}
		const check = (field: TicketRelationField, values: readonly string[], back?: { field: 'Link To' | 'Linked By'; of: (o: ITicketRelationSnapshot) => readonly string[] }) => {
			for (const v of values) {
				const other = find(v);
				if (!other) {
					issues.push({ ...where, field, value: v, problem: 'missing_target', message: `${field} names ${v}, which is no ticket of any workspace`, fixable: true });
				} else if (other.removed) {
					issues.push({ ...where, field, value: v, problem: 'removed_target', message: `${field} names ${v}, which is Removed`, fixable: true });
				} else if (back && !back.of(other).some(x => sameTicketId(x, t.id))) {
					issues.push({ ...where, field, value: v, problem: 'one_sided', message: `${field} names ${v}, but the ${back.field} of ${v} does not list ${t.id}`, fixable: true });
				}
			}
		};
		check('Link To', t.linkTo, { field: 'Linked By', of: o => o.linkedBy });
		check('Linked By', t.linkedBy, { field: 'Link To', of: o => o.linkTo });
		check('Depends On', t.dependsOn);
		// CI-135: two tickets linking to each other, reported once (on the first of the two)
		for (const v of t.linkTo) {
			const other = find(v);
			if (other && other !== t && !other.removed && other.linkTo.some(x => sameTicketId(x, t.id))) {
				const at = tickets.indexOf(other);
				if (at === -1 || at > tickets.indexOf(t)) {
					issues.push({ ...where, field: 'Link To', value: v, problem: 'mutual_link', message: mutualLinkIssueMessage(t.id, other.id), fixable: false });
				}
			}
		}
	}
	return issues;
}

/** One ticket's repair: relation IDs to add / remove per field and the Ticket Path to write. */
export interface ITicketRelationFix {
	readonly ticket_id: string;
	readonly ticket_path: string;
	/** UI-102: set when the ticket to repair is in another workspace (its snapshot's `workspace`). */
	readonly workspace?: string;
	readonly add: Partial<Record<TicketRelationField, string[]>>;
	readonly remove: Partial<Record<TicketRelationField, string[]>>;
	ticketPath?: string;
}

/**
 * The repairs for fixable issues, per ticket (keyed by Ticket Path): a missing / Removed target is removed from the
 * field; a one-sided Link To gets its Linked By back on the target; a Linked By entry without the matching Link To is
 * removed (Link To is what a person or an AI set); a missing / wrong Ticket Path is written from the folder.
 * UI-102: `external` as in {@link findTicketRelationIssues}: a one-sided Link To to a ticket of another workspace gets
 * its Linked By back there.
 */
export function planRelationFixes(issues: readonly ITicketRelationIssue[], tickets: readonly ITicketRelationSnapshot[], external: readonly ITicketRelationSnapshot[] = []): ITicketRelationFix[] {
	const fixes = new Map<string, ITicketRelationFix>();
	const fixOf = (t: { id: string; ticketPath: string; workspace?: string }) => {
		const key = `${t.workspace ?? ''}\u0000${t.ticketPath}`;
		let f = fixes.get(key);
		if (!f) {
			f = { ticket_id: t.id, ticket_path: t.ticketPath, ...(t.workspace !== undefined ? { workspace: t.workspace } : {}), add: {}, remove: {} };
			fixes.set(key, f);
		}
		return f;
	};
	const push = (rec: Partial<Record<TicketRelationField, string[]>>, field: TicketRelationField, id: string) => {
		const list = rec[field] ??= [];
		if (!list.some(x => sameTicketId(x, id))) {
			list.push(id);
		}
	};
	for (const issue of issues) {
		if (!issue.fixable) {
			continue;
		}
		const self = tickets.find(t => t.ticketPath === issue.ticket_path);
		if (!self) {
			continue;
		}
		if (issue.problem === 'missing_ticket_path' || issue.problem === 'wrong_ticket_path') {
			fixOf(self).ticketPath = self.ticketPath;
		} else if (issue.field === 'Ticket Path' || issue.field === 'Ticket ID') {
			continue;
		} else if (issue.problem === 'missing_target' || issue.problem === 'removed_target') {
			push(fixOf(self).remove, issue.field, issue.value);
		} else if (issue.problem === 'one_sided' && issue.field === 'Link To') {
			const target = tickets.find(t => sameTicketId(t.id, issue.value)) ?? external.find(t => sameTicketId(t.id, issue.value));
			if (target) {
				push(fixOf(target).add, 'Linked By', self.id);
			}
		} else if (issue.problem === 'one_sided' && issue.field === 'Linked By') {
			push(fixOf(self).remove, 'Linked By', issue.value);
		}
	}
	return [...fixes.values()];
}

/** One line per issue: `ANYAG-0003 | Link To: ANYAG-0009 | Link To names ANYAG-0009, which is Removed`. */
export function formatTicketRelationIssue(issue: ITicketRelationIssue): string {
	return `${issue.ticket_id} | ${issue.field}: ${issue.value} | ${issue.message}`;
}

/** The plain-text report (dialog detail / clipboard), at most `maxLines` issue lines. */
export function formatTicketRelationReport(workspaceName: string, ticketsChecked: number, issues: readonly ITicketRelationIssue[], maxLines = Number.MAX_SAFE_INTEGER): string {
	if (issues.length === 0) {
		return `No relation issues in ${ticketsChecked} ticket(s) of ${workspaceName}.`;
	}
	const lines = issues.slice(0, maxLines).map(formatTicketRelationIssue);
	if (issues.length > maxLines) {
		lines.push(`...and ${issues.length - maxLines} more`);
	}
	return `${issues.length} issue(s) in ${ticketsChecked} ticket(s) of ${workspaceName}:\n${lines.join('\n')}`;
}

// ---------------------------------------------------------------------------------------------------------------
// Batch move (UI-92)
// ---------------------------------------------------------------------------------------------------------------

/** One selected item of a batch move, as found on disk. */
export interface IBatchMoveItem {
	/** What the user selected (folder path or name), used in messages when there is no ticket ID. */
	readonly ref: string;
	readonly ticketId?: string;
	/** Undefined: not a ticket of this workspace (see `problem`). */
	readonly ticketPath?: string;
	/** The folder name (what must be free under the target). */
	readonly folderName: string;
	readonly isWorkspaceRoot?: boolean;
	/** A problem found while reading the item (another workspace, no ticket.md, ...). */
	readonly problem?: string;
}

export interface IBatchMoveProblem {
	/** Ticket ID, else the reference. */
	readonly ticket: string;
	readonly ticket_path: string;
	readonly problem: string;
}

export interface IBatchMovePlan<T extends IBatchMoveItem = IBatchMoveItem> {
	/** The top-most selected tickets, in selection order: the ones actually moved. */
	readonly moves: T[];
	/** Selected tickets inside another selected ticket: they travel with it (`under`: its ticket). */
	readonly carried: { item: T; under: T }[];
	/** Any problem refuses the whole batch. */
	readonly problems: IBatchMoveProblem[];
}

/**
 * UI-92: plans a batch move of the selected tickets under the ticket at `targetPath` (`/` for the workspace root,
 * undefined when the target is missing). Only top-most tickets move (a selected descendant travels with its selected
 * ancestor). Every item is validated: not a ticket / other workspace (`problem` given), the workspace root, the target
 * inside a moved ticket, already directly under the target, a folder name taken under the target (`existingNames`) or
 * shared by two moved tickets (names compared case-insensitively, like the macOS file system).
 */
export function planBatchTicketMove<T extends IBatchMoveItem>(items: readonly T[], targetPath: string | undefined, existingNames: readonly string[], targetLabel = targetPath ?? '(target)'): IBatchMovePlan<T> {
	const problems: IBatchMoveProblem[] = [];
	const label = (i: IBatchMoveItem) => i.ticketId || i.ref;
	const add = (i: IBatchMoveItem, problem: string) => problems.push({ ticket: label(i), ticket_path: i.ticketPath ?? i.ref, problem });
	if (items.length === 0) {
		problems.push({ ticket: '(none)', ticket_path: '', problem: 'no ticket selected' });
	}
	if (targetPath === undefined) {
		problems.push({ ticket: '(target)', ticket_path: targetLabel, problem: 'the target is not a ticket of this workspace (missing or no ticket.md)' });
	}
	const unique: T[] = [];
	for (const item of items) {
		if (item.problem) {
			add(item, item.problem);
		} else if (item.ticketPath === undefined) {
			add(item, 'not a ticket of this workspace');
		} else if (item.isWorkspaceRoot || normalizeTicketPath(item.ticketPath) === ROOT_TICKET_PATH) {
			add(item, 'the workspace root ticket cannot be moved');
		} else if (!unique.some(u => normalizeTicketPath(u.ticketPath) === normalizeTicketPath(item.ticketPath))) {
			unique.push(item);
		}
	}
	const moves: T[] = [];
	const carried: { item: T; under: T }[] = [];
	for (const item of unique) {
		const ancestors = unique.filter(o => o !== item && normalizeTicketPath(o.ticketPath) !== normalizeTicketPath(item.ticketPath) && isSameOrDescendantTicketPath(item.ticketPath!, o.ticketPath!));
		if (ancestors.length > 0) {
			// the top-most selected ancestor carries it
			ancestors.sort((a, b) => normalizeTicketPath(a.ticketPath).length - normalizeTicketPath(b.ticketPath).length);
			carried.push({ item, under: ancestors[0] });
		} else {
			moves.push(item);
		}
	}
	const target = targetPath === undefined ? undefined : normalizeTicketPath(targetPath);
	const taken = new Set(existingNames.map(n => n.toLowerCase()));
	for (const item of moves) {
		const itemPath = normalizeTicketPath(item.ticketPath);
		if (target === undefined) {
			continue;
		}
		if (target !== ROOT_TICKET_PATH && isSameOrDescendantTicketPath(target, itemPath)) {
			add(item, target === itemPath ? 'the target is this ticket itself' : `the target ${targetLabel} is inside this ticket`);
			continue;
		}
		if (parentTicketPathOf(itemPath) === target) {
			add(item, `already directly under ${targetLabel}`);
			continue;
		}
		const name = item.folderName.toLowerCase();
		if (taken.has(name)) {
			add(item, `${targetLabel} already has a folder named '${item.folderName}'`);
			continue;
		}
		const twins = moves.filter(o => o !== item && o.folderName.toLowerCase() === name);
		if (twins.length > 0) {
			add(item, `another selected ticket (${twins.map(label).join(', ')}) has the same folder name '${item.folderName}'`);
		}
	}
	return { moves, carried, problems };
}

/** One line per problem: `ANYAG-0003 (ANYAG-0001/ANYAG-0003): already directly under ANYAG-0001`. */
export function formatBatchMoveProblems(problems: readonly IBatchMoveProblem[]): string {
	return problems.map(p => `${p.ticket}${p.ticket_path && p.ticket_path !== p.ticket ? ` (${p.ticket_path})` : ''}: ${p.problem}`).join('\n');
}
