/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * ANYAG-0375 / ANYAG-0376 / CI-136: how GET_TICKET and GET_TICKETS pick one field of a ticket. Shared by the chat tools
 * and the Python built-ins (ticket Python cards and workflow Python), so both give the same answer.
 */

/** The top-level fields of a GET_TICKET result that `field` can name. */
export const GET_TICKET_TOP_LEVEL_FIELDS = ['ticketId', 'ticketName', 'ticketType', 'entityUri', 'title', 'description', 'status', 'priority', 'customMetadata', 'outputs', 'subWorkflow'] as const;

/**
 * One field of a ticket: a top-level field (see GET_TICKET_TOP_LEVEL_FIELDS), else an Output item (`outputs`), else a
 * card value by its label (`customMetadata`); exact name first, then any case.
 */
export function pickTicketField(ticket: Record<string, unknown>, field: string): { readonly found: true; readonly key: string; readonly value: unknown } | { readonly found: false; readonly available: string[] } {
	const asRecord = (v: unknown): Record<string, unknown> => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};
	const sources: Record<string, unknown>[] = [
		Object.fromEntries(GET_TICKET_TOP_LEVEL_FIELDS.filter(k => ticket[k] !== undefined).map(k => [k, ticket[k]])),
		asRecord(ticket.outputs),
		asRecord(ticket.customMetadata)
	];
	const name = field.trim();
	for (const source of sources) {
		if (Object.prototype.hasOwnProperty.call(source, name)) {
			return { found: true, key: name, value: source[name] };
		}
	}
	const lower = name.toLowerCase();
	for (const source of sources) {
		const key = Object.keys(source).find(k => k.toLowerCase() === lower);
		if (key !== undefined) {
			return { found: true, key, value: source[key] };
		}
	}
	return { found: false, available: [...new Set(sources.flatMap(source => Object.keys(source)))] };
}

/** The GET_TICKETS item for one ticket when `field` is given: the value with the ticket's identity. */
export function ticketFieldItem(ticket: Record<string, unknown>, field: string): { ticketId: unknown; entityUri: unknown; field: string; value: unknown; found: boolean } {
	const picked = pickTicketField(ticket, field);
	return { ticketId: ticket.ticketId, entityUri: ticket.entityUri, field: picked.found ? picked.key : field.trim(), value: picked.found ? (picked.value ?? null) : null, found: picked.found };
}

/** The error text of GET_TICKET when the ticket has no such field. */
export function unknownTicketFieldError(ticketId: unknown, field: string, available: readonly string[]): string {
	return `Ticket '${String(ticketId ?? '')}' has no field '${field.trim()}'. Its fields: ${available.join(', ')}.`;
}

/** The error text of GET_TICKETS when no filter is given. */
export const GET_TICKETS_NO_FILTER_ERROR = 'Give at least one filter (ticket_type, status, title, or path); limit and field alone are not filters.';
