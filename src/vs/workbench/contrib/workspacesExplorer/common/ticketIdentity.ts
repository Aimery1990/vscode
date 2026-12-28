/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * CI-242: where each identity value of a ticket is read from. Every value has ONE source; the copies the standard files
 * also show (so a person or an AI reading one file sees them) are written but never read back as a second source:
 * - Title, Description: README.md (`- **Title**:` / `- **Description**:`, top-level lines);
 * - Ticket ID, Workspace ID, Ticket Type: ticket.md (top-level Overview lines); README.md, instruction.md and
 *   worklog.md repeat them for people;
 * - Ticket Path: the folder (see `ticketRelations.ts`); the `Ticket Path` lines are records of it.
 * The in-memory entity snapshot is no source either: a ticket without these lines shows its folder name.
 */

function clean(v: string | undefined): string | undefined {
	const t = v?.trim().replace(/^[`'"]+|[`'"]+$/g, '').trim();
	return t && t.toLowerCase() !== 'none' ? t : undefined;
}

/** The value of the first top-level (not indented) `- **key**: value` line whose key is one of `keys`. */
function topLevel(text: string, keys: readonly string[]): string | undefined {
	const wanted = new Set(keys.map(k => k.toLowerCase()));
	for (const line of (text || '').split(/\r?\n/)) {
		const m = line.match(/^-\s*\*\*([^*]+)\*\*:[ \t]*(.*)$/);
		if (m && wanted.has(m[1].trim().toLowerCase())) {
			return m[2];
		}
	}
	return undefined;
}

/** The ticket's title: README.md's top-level `Title` line (a card titled "Title" in ticket.md is no ticket title). */
export function readTicketTitle(readme: string): string | undefined {
	return clean(topLevel(readme, ['Title']));
}

export interface ITicketMdIdentity {
	readonly ticketId?: string;
	readonly workspaceId?: string;
	readonly ticketType?: string;
}

/** Ticket ID, Workspace ID and Ticket Type of a ticket: ticket.md's top-level lines (legacy `Entity ...` keys too). */
export function readTicketMdIdentity(ticketMd: string): ITicketMdIdentity {
	return {
		ticketId: clean(topLevel(ticketMd, ['Ticket ID', 'Entity ID'])),
		workspaceId: clean(topLevel(ticketMd, ['Workspace ID'])),
		ticketType: clean(topLevel(ticketMd, ['Ticket Type', 'Entity Type']))
	};
}
