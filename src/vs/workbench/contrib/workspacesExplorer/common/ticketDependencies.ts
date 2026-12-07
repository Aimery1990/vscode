/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { readTopLevelMetadata } from './workspaceLifecycle.js';
import { ITicketRelationEntry, parseRelationEntry } from './ticketRelations.js';

/**
 * Depends On (CI-59): a ticket can declare the tickets it depends on (`- **Depends On**: ANYAG-0120, ANYAG-0122` in
 * ticket.md, next to Link To / Linked By). CI-131: it is a record only: it never changes the ticket's status (the old
 * "Update Status From Dependencies" switch is gone; a leftover line in an old ticket.md is ignored; so is an old
 * `.agents/dependency_outcome.json`). "Run Ticket and Its
 * Children" still runs a dependency before the ticket that depends on it. CI-132: with Run After Dependencies on, the
 * ticket runs once its dependencies passed (ticketAutoRun.ts).
 *
 * This module is the pure part: the ticket.md lines.
 */

export const DEPENDS_ON_FIELD_KEY = 'Depends On';

const TICKET_ID_RE = /[A-Za-z][A-Za-z0-9]*-\d+/g;

/**
 * The ticket IDs of a Depends On value ("ANYAG-0120, ANYAG-0122", "None", ...): upper case, unique, in order.
 * CI-130: entries marked `(Invalid)` (a deleted / removed dependency) are no dependency: they are left out (e.g. of
 * the run order of "Run Ticket and Its Children"; see {@link parseDependsOnEntries} for the whole list).
 */
export function parseDependsOn(value: string | undefined): string[] {
	return parseDependsOnEntries(value).filter(e => !e.invalid).map(e => e.id);
}

/** CI-130: every entry of a Depends On value, valid and invalid, upper case, unique, in order (valid wins over invalid). */
export function parseDependsOnEntries(value: string | undefined): ITicketRelationEntry[] {
	if (!value || /^\s*none\s*$/i.test(value)) {
		return [];
	}
	const out: ITicketRelationEntry[] = [];
	for (const raw of value.split(/[,;\n]+/)) {
		const entry = parseRelationEntry(raw);
		if (!entry) {
			continue;
		}
		for (const m of entry.id.match(TICKET_ID_RE) ?? []) {
			const id = m.toUpperCase();
			const at = out.findIndex(o => o.id === id);
			if (at === -1) {
				out.push({ id, invalid: entry.invalid });
			} else if (out[at].invalid && !entry.invalid) {
				out[at] = { id, invalid: false };
			}
		}
	}
	return out;
}

/** The Depends On IDs of a ticket.md text. */
export function readDependsOn(ticketMd: string): string[] {
	return parseDependsOn(readTopLevelMetadata(ticketMd, DEPENDS_ON_FIELD_KEY));
}

/**
 * Sets a top-level `- **Key**: value` line of ticket.md: replaces the first one, else inserts it after the Depends On
 * line (else Linked By, else Link To, else at the end).
 */
export function setTicketLinkSectionLine(ticketMd: string, key: string, value: string, anchorKeys: readonly string[] = ['Depends On', 'Linked By', 'Link To']): string {
	const eol = ticketMd.includes('\r\n') ? '\r\n' : '\n';
	const lines = ticketMd.split(/\r?\n/);
	const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	const re = new RegExp(`^-\\s*\\*\\*${escaped}\\*\\*:`);
	const line = `- **${key}**: ${value}`;
	const idx = lines.findIndex(l => re.test(l));
	if (idx !== -1) {
		lines[idx] = line;
		return lines.join(eol);
	}
	const anchorIdx = anchorKeys.map(k => new RegExp(`^-\\s*\\*\\*${k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\*\\*:`)).map(r => lines.findIndex(l => r.test(l))).find(i => i !== -1);
	if (anchorIdx !== undefined) {
		lines.splice(anchorIdx + 1, 0, line);
		return lines.join(eol);
	}
	const trimmedEnd = ticketMd.replace(/\s+$/, '');
	return `${trimmedEnd}${eol}${line}${eol}`;
}

/** Removes every top-level `- **Key**:` line of ticket.md (unchanged when there is none). */
export function removeTicketLinkSectionLine(ticketMd: string, key: string): string {
	const eol = ticketMd.includes('\r\n') ? '\r\n' : '\n';
	const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	const re = new RegExp(`^-\\s*\\*\\*${escaped}\\*\\*:`);
	const lines = ticketMd.split(/\r?\n/);
	const kept = lines.filter(l => !re.test(l));
	return kept.length === lines.length ? ticketMd : kept.join(eol);
}

/** Writes the Depends On list ("None" when empty). */
export function setDependsOnLine(ticketMd: string, ids: readonly string[]): string {
	return setTicketLinkSectionLine(ticketMd, DEPENDS_ON_FIELD_KEY, ids.length > 0 ? ids.join(', ') : 'None');
}
