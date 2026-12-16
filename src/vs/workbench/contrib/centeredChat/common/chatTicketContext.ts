/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * CI-53: the ticket an Agent Central conversation is about (the ticket page the AI button was clicked on). It stays
 * for the whole conversation (follow-up messages too), so "this ticket" never falls back to the parent / the first
 * ticket of the workspace.
 */
export interface IChatTicketFocus {
	readonly workspaceId?: string;
	readonly ticketId: string;
	/** Workspace-relative folder path of the ticket, e.g. `/ANYAG-0001/ANYAG-0003` (exact, also for nested tickets). */
	readonly ticketPath?: string;
}

/** The leading `[ ... ]` context tag of a prompt (`[Workspace: W | Ticket: T | Target: F] ...`). */
const LEADING_TAG = /^\s*\[([^\]\n]*)\]\s*/;

function tagHasTicket(tagBody: string, ticketId: string): boolean {
	return tagBody.split('|').some(part => {
		const m = part.trim().match(/^Ticket:\s*(.+)$/i);
		return !!m && m[1].trim() === ticketId;
	});
}

/**
 * The text the user typed, without the context tag the ticket page pre-fills into the input box
 * (`[Workspace: W | Ticket: T | Target: F] `). The chat rebuilds that tag itself from the context (with the proposed
 * value picked in the context box), so a pre-filled copy must not turn the message into a "ready-made command" that
 * drops the picked value. Only a tag naming the context's own ticket is removed.
 */
export function stripPrefilledContextTag(text: string, ticketId: string | undefined): string {
	if (!ticketId) {
		return text;
	}
	const m = text.match(LEADING_TAG);
	if (!m || !tagHasTicket(m[1], ticketId)) {
		return text;
	}
	return text.slice(m[0].length).trim();
}

/**
 * Adds `Ticket Path: <path>` right after `Ticket: <id>` in the leading context tag of a prompt (once). The path is the
 * ticket's exact folder, so a nested ticket (ANYAG-0003 under ANYAG-0001) can never be confused with its parent.
 */
export function addTicketPathToTag(prompt: string, focus: IChatTicketFocus | undefined): string {
	if (!focus?.ticketPath) {
		return prompt;
	}
	const m = prompt.match(LEADING_TAG);
	if (!m || /\|\s*Ticket Path:/i.test(`|${m[1]}`) || !tagHasTicket(m[1], focus.ticketId)) {
		return prompt;
	}
	const parts = m[1].split('|').map(p => p.trim());
	const idx = parts.findIndex(p => /^Ticket:/i.test(p));
	parts.splice(idx + 1, 0, `Ticket Path: ${focus.ticketPath}`);
	const lead = m[0].slice(0, m[0].indexOf('['));
	const trail = m[0].slice(m[0].indexOf(']') + 1);
	return `${lead}[${parts.join(' | ')}]${trail}${prompt.slice(m[0].length)}`;
}

/** System prompt section that pins the conversation to the focused ticket. */
export function buildTicketFocusPrompt(focus: IChatTicketFocus | undefined): string {
	if (!focus?.ticketId) {
		return '';
	}
	const ticketArg = focus.ticketPath && focus.ticketPath !== '/' ? focus.ticketPath : focus.ticketId;
	const parent = focus.ticketPath ? parentTicketOfPath(focus.ticketPath) : undefined;
	const lines = [
		'=== CURRENT TICKET CONTEXT ===',
		`This conversation was opened from ticket ${focus.ticketId}${focus.ticketPath ? ` (folder path ${focus.ticketPath})` : ''}${focus.workspaceId ? ` in workspace ${focus.workspaceId}` : ''}.`,
		`- "this ticket", "it", "the status", "the priority" and every field the user names refer to EXACTLY ticket ${focus.ticketId}, also in follow-up messages without a [Ticket: ...] tag.`,
		`- Call the ticket tools with ticket_id '${ticketArg}'${focus.workspaceId ? ` and workspace_id '${focus.workspaceId}'` : ''}.`,
		parent
			? `- NEVER read or change its parent ${parent} or the workspace root instead. Only act on another ticket when the user names that ticket explicitly.`
			: '- NEVER act on another ticket instead. Only act on another ticket when the user names that ticket explicitly.'
	];
	return lines.join('\n');
}

/** `ANYAG-0001` for `/ANYAG-0001/ANYAG-0003`; undefined for a top-level ticket. */
function parentTicketOfPath(ticketPath: string): string | undefined {
	const segs = ticketPath.split('/').filter(Boolean);
	return segs.length >= 2 ? segs[segs.length - 2] : undefined;
}

/** The last segment of a ticket id or path (`/ANYAG-0001/ANYAG-0003` -> `ANYAG-0003`). */
function ticketIdOf(ref: string): string {
	const segs = ref.trim().split(/[/\\]/).filter(Boolean);
	return segs.length > 0 ? segs[segs.length - 1] : ref.trim();
}

/** The ticket tools whose `ticket_id` names the ticket they read or change. */
const TICKET_ID_TOOLS = new Set([
	'anyagent_get_ticket_data',
	'anyagent_get_ticket_history',
	'anyagent_update_ticket',
	'anyagent_delete_ticket',
	'anyagent_operate_ticket_table',
	'anyagent_run_ticket',
	'anyagent_move_ticket',
	'anyagent_get_workflow',
	'anyagent_get_workflow_context',
	'anyagent_read_run_log',
	'anyagent_edit_workflow'
]);

/**
 * A visible note when an AI tool call targets a different ticket than the one the conversation is about, e.g. it reads
 * or changes the parent ANYAG-0001 while the chat was opened on ANYAG-0003. Undefined when it targets the focused
 * ticket (by id or path), when there is no focus, or for tools that do not target one ticket.
 */
export function describeTicketContextMismatch(toolId: string, params: Record<string, unknown> | undefined, focus: IChatTicketFocus | undefined): string | undefined {
	if (!focus?.ticketId || !params) {
		return undefined;
	}
	let targets: string[] = [];
	if (TICKET_ID_TOOLS.has(toolId)) {
		const raw = params['ticket_id'];
		if (typeof raw === 'string' && raw.trim()) {
			targets = [raw];
		}
	} else if (toolId === 'anyagent_manage_links') {
		const raw = params['source_ticket_ids'];
		targets = (Array.isArray(raw) ? raw : [raw]).filter((v): v is string => typeof v === 'string' && !!v.trim());
	}
	const want = focus.ticketId.toLowerCase();
	const other = targets.filter(t => ticketIdOf(t).toLowerCase() !== want && t.trim().toLowerCase() !== (focus.ticketPath || '').toLowerCase());
	if (other.length === 0) {
		return undefined;
	}
	const ids = other.map(ticketIdOf).join(', ');
	return `This call targets ${ids}, not the ticket in context ${focus.ticketId}${focus.ticketPath ? ` (${focus.ticketPath})` : ''}.`;
}
