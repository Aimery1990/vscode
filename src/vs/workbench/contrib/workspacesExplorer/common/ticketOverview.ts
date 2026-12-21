/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * UI-185 (ANYAG-0902): reading a whole very large ticket (DEMOW-0116: 1.98M characters, cut to its first 40k) gave the
 * AI the start of one card and nothing about the rest, so it then read 15 card settings one at a time. A whole-ticket
 * read longer than TICKET_OVERVIEW_AT_CHARS now returns an overview: the ticket's basics, its summary, and every
 * readable field with its size and the field_path that reads it (a card's whole value in one call: '/Custom/<card>').
 */

/** A whole-ticket read longer than this (characters of its JSON) is returned as an overview. */
export const TICKET_OVERVIEW_AT_CHARS = 30000;

/** Basics up to this many characters each (a longer text is cut, with its field_path to read it whole). */
const BASIC_TEXT_CHARS = 1500;
/** Children / summaries listed at most. */
const MAX_LISTED = 40;

type Obj = Record<string, unknown>;

function sizeOf(v: unknown): number {
	if (v === undefined) {
		return 0;
	}
	return typeof v === 'string' ? v.length : (JSON.stringify(v) ?? '').length;
}

function kindOf(v: unknown): string {
	if (Array.isArray(v)) {
		return `list of ${v.length}`;
	}
	if (v === null) {
		return 'empty';
	}
	return typeof v === 'object' ? 'object' : typeof v;
}

function cutText(v: unknown, max: number): unknown {
	return typeof v === 'string' && v.length > max ? `${v.slice(0, max)}... [${v.length - max} more characters]` : v;
}

function cutSummary(s: unknown): unknown {
	if (!s || typeof s !== 'object' || Array.isArray(s)) {
		return s;
	}
	const o = s as Obj;
	const entries = Array.isArray(o.entries_after_summary_shown) ? o.entries_after_summary_shown as unknown[] : undefined;
	return {
		...o,
		summary: cutText(o.summary, 4000),
		...(entries ? {
			entries_after_summary_shown: entries.slice(-5).map(e => e && typeof e === 'object' ? { ...(e as Obj), text: cutText((e as Obj).text, 400) } : e),
			...(entries.length > 5 ? { entries_left_out: `${entries.length - 5} older entries are left out here` } : {})
		} : {})
	};
}

/** One readable field of the overview. */
export interface ITicketOverviewField {
	readonly field_path: string;
	readonly characters: number;
	readonly kind: string;
	/** An object value: its keys (they come together when the field_path is read). */
	readonly keys?: readonly string[];
}

/**
 * The overview of a whole-ticket read (`data`: what anyagent_get_ticket_data returns without field_path, `chars`: its
 * JSON length).
 */
export function ticketOverviewForAi(data: Obj, chars: number): Obj {
	const custom = (data.self_defined_data && typeof data.self_defined_data === 'object' ? data.self_defined_data : {}) as Obj;
	const fields: ITicketOverviewField[] = Object.entries(custom).map(([key, v]) => ({
		field_path: `/Custom/${key}`,
		characters: sizeOf(v),
		kind: kindOf(v),
		...(v && typeof v === 'object' && !Array.isArray(v) ? { keys: Object.keys(v as Obj).slice(0, 30) } : {})
	}));
	const description = String(data.description ?? '');
	const children = Array.isArray(data.children) ? data.children as unknown[] : [];
	const related = Array.isArray(data.related_ticket_summaries) ? data.related_ticket_summaries as unknown[] : [];
	const leftOut = ['profile_data', 'attachments', 'prompts', 'status_flow', 'workspace_labels', 'schema_definition']
		.filter(k => data[k] !== undefined)
		.map(k => `${k} (${sizeOf(data[k]).toLocaleString('en-US')} characters)`);
	return {
		overview: true,
		note: `This ticket is too large to return whole (${chars.toLocaleString('en-US')} characters), so this is an overview: its basics, its summary, and its fields with their sizes. Read one field with field_path (e.g. '${fields[0]?.field_path ?? '/Description'}'): a card's whole value (all its settings) comes in one call; do not read its parts one by one. Read only what the question needs.`,
		ticket_id: data.ticket_id,
		ticket_path: data.ticket_path,
		workspace_id: data.workspace_id,
		ticket_type: data.ticket_type,
		title: data.title,
		status: data.status,
		priority: data.priority,
		labels: data.labels,
		parent_ticket_path: data.parent_ticket_path,
		parent_ticket_id: data.parent_ticket_id,
		description: cutText(description, BASIC_TEXT_CHARS),
		...(description.length > BASIC_TEXT_CHARS ? { description_field_path: '/Description' } : {}),
		links: data.links,
		run_after_children: data.run_after_children,
		children: children.slice(0, MAX_LISTED).map(c => c && typeof c === 'object' ? { ticket_id: (c as Obj).ticket_id, title: (c as Obj).title, status: (c as Obj).status, full_path: (c as Obj).full_path } : c),
		...(children.length > MAX_LISTED ? { children_left_out: children.length - MAX_LISTED } : {}),
		...(data.ticket_summary !== undefined ? { ticket_summary: cutSummary(data.ticket_summary) } : {}),
		...(related.length ? { related_ticket_summaries: related.slice(0, MAX_LISTED).map(r => r && typeof r === 'object' ? { ...(r as Obj), summary: cutText((r as Obj).summary, 600) } : r) } : {}),
		fields: [
			{ field_path: '/Description', characters: description.length, kind: 'string' },
			...fields
		],
		left_out_of_overview: leftOut,
		...(data.resolved_note ? { resolved_note: data.resolved_note } : {}),
		...(data.summary_refresh ? { summary_refresh: data.summary_refresh } : {}),
		...(data.omitted_for_ai ? { omitted_for_ai: data.omitted_for_ai } : {})
	};
}

/** The whole-ticket read as the AI gets it: unchanged up to TICKET_OVERVIEW_AT_CHARS, else the overview. */
export function ticketReadForAi(data: Obj, limit = TICKET_OVERVIEW_AT_CHARS): Obj {
	const chars = sizeOf(data);
	return chars > limit ? ticketOverviewForAi(data, chars) : data;
}
