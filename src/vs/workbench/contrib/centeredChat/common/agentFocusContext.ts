/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../../base/common/event.js';
import { URI } from '../../../../base/common/uri.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';

/**
 * CI-147 (ANYAG-0637): what the user is looking at, for Agent Central in the side bar.
 *
 * - The current tab: the ticket of the active editor (its folder), and which view of it is shown (Workflow, Details or
 *   Board). The chat shows it as a chip above the input; it follows tab switches unless the user pins it.
 * - The selection in that tab: nodes / links on a workflow canvas, the component card picked on a ticket's Details
 *   page, or a ticket card on a Board. The editors publish it to {@link IAgentFocusService}, keyed by the ticket folder.
 *
 * Both are sent with each message as structured context, and the system prompt says to act only on the selection.
 */

export type AgentFocusView = 'workflow' | 'details' | 'board';

export const AGENT_FOCUS_VIEW_LABELS: { readonly [view in AgentFocusView]: string } = { workflow: 'Workflow', details: 'Details', board: 'Board' };

/** A node of a workflow canvas selection. */
export interface IAgentFocusNode {
	readonly id: string;
	readonly title: string;
	/** start / end / step / decision */
	readonly shape?: string;
	readonly width?: number;
	readonly height?: number;
	/** The titles of its cards, in run order. */
	readonly cards?: readonly string[];
}

/** A link of a workflow canvas selection. */
export interface IAgentFocusLink {
	readonly id: string;
	readonly from: string;
	readonly to: string;
	readonly fromTitle: string;
	readonly toTitle: string;
	readonly condition?: string;
}

/** The component card picked on a ticket's Details page. */
export interface IAgentFocusCard {
	/** The card's field id in the ticket's template / Freestyle structure. */
	readonly fieldId: string;
	readonly title: string;
	/** The component type (prompt, python, table, ...). */
	readonly type?: string;
}

/** A ticket picked on a Board. */
export interface IAgentFocusTicketRef {
	readonly id: string;
	readonly title?: string;
}

export interface IAgentFocusSelection {
	readonly kind: 'canvas' | 'card' | 'board';
	readonly nodes?: readonly IAgentFocusNode[];
	readonly links?: readonly IAgentFocusLink[];
	readonly card?: IAgentFocusCard;
	readonly tickets?: readonly IAgentFocusTicketRef[];
}

/** The current tab of the chat: one ticket and the view of it. */
export interface IAgentTabFocus {
	/** The ticket folder (URI string); the key of the published view and selection. */
	readonly folder: string;
	readonly ticketId: string;
	readonly title?: string;
	readonly workspaceId?: string;
	/** Workspace-relative folder path, e.g. `/DEMOW-0001/DEMOW-0012`. */
	readonly ticketPath?: string;
	readonly view: AgentFocusView;
}

export const IAgentFocusService = createDecorator<IAgentFocusService>('anyAgentFocusService');

/**
 * The view and the selection each ticket editor shows, by ticket folder. The workflow editor publishes its canvas
 * selection, the ticket page its picked card, the board its focused ticket; Agent Central in the side bar reads them.
 */
export interface IAgentFocusService {
	readonly _serviceBrand: undefined;
	/** Fires with the folder key whose view or selection changed. */
	readonly onDidChange: Event<string>;
	setView(folder: URI, view: AgentFocusView): void;
	getView(folderKey: string): AgentFocusView | undefined;
	/** `undefined` (or an empty selection) clears it. */
	setSelection(folder: URI, selection: IAgentFocusSelection | undefined): void;
	getSelection(folderKey: string): IAgentFocusSelection | undefined;
}

/** The key of a ticket folder (a folder URI with or without a trailing slash is the same folder). */
export function agentFocusKey(folder: URI | string): string {
	return (typeof folder === 'string' ? folder : folder.toString()).replace(/\/+$/, '');
}

export function isEmptySelection(sel: IAgentFocusSelection | undefined): boolean {
	return !sel || (!sel.nodes?.length && !sel.links?.length && !sel.card && !sel.tickets?.length);
}

/** Same selection (the same elements, titles and sizes), to skip re-publishing on every canvas redraw. */
export function selectionSignature(sel: IAgentFocusSelection | undefined): string {
	return isEmptySelection(sel) ? '' : JSON.stringify(sel);
}

const MAX_NAMES = 3;

function quoted(title: string): string {
	const t = title.trim() || '(untitled)';
	return `"${t.length > 40 ? `${t.slice(0, 39)}…` : t}"`;
}

function names(titles: readonly string[]): string {
	const shown = titles.slice(0, MAX_NAMES).map(quoted).join(', ');
	return titles.length > MAX_NAMES ? `${shown} and ${titles.length - MAX_NAMES} more` : shown;
}

/** The text of the current tab chip: `DEMOW-0012 · Order check · Workflow`. */
export function describeTabChip(tab: IAgentTabFocus): string {
	const title = (tab.title || '').trim();
	return [tab.ticketId, title && title !== tab.ticketId ? title : '', AGENT_FOCUS_VIEW_LABELS[tab.view]].filter(Boolean).join(' · ');
}

/** Plain words for a component type id (`prompt` -> `AI Prompt`). */
const CARD_TYPE_LABELS: Readonly<Record<string, string>> = {
	prompt: 'AI Prompt', ai_agent: 'AI Agent', python: 'Python', shell: 'Shell', http_request: 'HTTP Request', git: 'Git', table: 'Data Table',
	check: 'Check', button_group: 'Action Buttons', parameters: 'Inputs', output: 'Output', text: 'Text', textarea: 'Text', attachment: 'Attachment',
	ssh: 'SSH', tts: 'Text to Speech', media_player: 'Media', dynamic_list: 'List', select: 'Choice', number: 'Number', sub_workflow: 'Sub-Workflow'
};

export function cardTypeLabel(type: string | undefined): string {
	const t = (type || '').trim();
	return CARD_TYPE_LABELS[t.toLowerCase()] ?? t;
}

/**
 * The text of the selection chip: `Box "Fetch data"`, `3 boxes: "A", "B", "C"`, `Link "A" → "B"`,
 * `DEMOW-0003 · Card: Summary (AI Prompt)`, `Ticket DEMOW-0004 "Write report"`.
 */
export function describeSelectionChip(sel: IAgentFocusSelection, ticketId: string): string {
	if (sel.kind === 'card' && sel.card) {
		const type = cardTypeLabel(sel.card.type);
		return `${ticketId} · Card: ${sel.card.title || sel.card.fieldId}${type ? ` (${type})` : ''}`;
	}
	if (sel.kind === 'board' && sel.tickets?.length) {
		const t = sel.tickets;
		return t.length === 1 ? `Ticket ${t[0].id}${t[0].title ? ` ${quoted(t[0].title)}` : ''}` : `${t.length} tickets: ${t.map(x => x.id).join(', ')}`;
	}
	const parts: string[] = [];
	const nodes = sel.nodes ?? [];
	const links = sel.links ?? [];
	if (nodes.length === 1) {
		parts.push(`Box ${quoted(nodes[0].title)}`);
	} else if (nodes.length > 1) {
		parts.push(`${nodes.length} boxes: ${names(nodes.map(n => n.title))}`);
	}
	if (links.length === 1) {
		parts.push(`Link ${quoted(links[0].fromTitle)} → ${quoted(links[0].toTitle)}`);
	} else if (links.length > 1) {
		parts.push(`${links.length} links`);
	}
	return parts.join(' + ');
}

const FOCUS_CONTEXT_HEAD = '[Focus context: what the user is looking at (the chips above the input)]';

/**
 * The structured context sent with a message (after the user's words): the tab and the selection as JSON. Undefined
 * when there is neither.
 */
export function buildFocusContextBlock(tab: IAgentTabFocus | undefined, sel: IAgentFocusSelection | undefined): string | undefined {
	if (!tab && isEmptySelection(sel)) {
		return undefined;
	}
	const ctx: Record<string, unknown> = {};
	if (tab) {
		ctx.ticket_id = tab.ticketId;
		if (tab.ticketPath) {
			ctx.ticket_path = tab.ticketPath;
		}
		if (tab.workspaceId) {
			ctx.workspace_id = tab.workspaceId;
		}
		if (tab.title) {
			ctx.title = tab.title;
		}
		ctx.view = tab.view;
	}
	if (sel && !isEmptySelection(sel)) {
		if (sel.kind === 'canvas') {
			ctx.selection = {
				kind: 'canvas',
				...(sel.nodes?.length ? { nodes: sel.nodes.map(n => ({ id: n.id, title: n.title, ...(n.shape ? { shape: n.shape } : {}), ...(n.width && n.height ? { size: { width: n.width, height: n.height } } : {}), ...(n.cards?.length ? { cards: n.cards } : {}) })) } : {}),
				...(sel.links?.length ? { links: sel.links.map(l => ({ id: l.id, from: l.from, to: l.to, from_title: l.fromTitle, to_title: l.toTitle, ...(l.condition ? { condition: l.condition } : {}) })) } : {})
			};
		} else if (sel.kind === 'card' && sel.card) {
			ctx.selection = { kind: 'card', card_field_id: sel.card.fieldId, card_title: sel.card.title, ...(sel.card.type ? { card_type: sel.card.type } : {}) };
		} else if (sel.kind === 'board' && sel.tickets?.length) {
			ctx.selection = { kind: 'board', tickets: sel.tickets.map(t => ({ ticket_id: t.id, ...(t.title ? { title: t.title } : {}) })) };
		}
	}
	return `${FOCUS_CONTEXT_HEAD}\n${JSON.stringify(ctx)}`;
}

/** UI-232: a message as the user wrote it: without the block above, which is for the AI only (the chips say it in words). */
export function withoutFocusContext(content: string): string {
	const at = content.lastIndexOf(`${FOCUS_CONTEXT_HEAD}\n{"`);
	if (at < 0) {
		return content;
	}
	// (its JSON is one line; what follows it is kept)
	const end = content.indexOf('\n', at + FOCUS_CONTEXT_HEAD.length + 1);
	return content.slice(0, at).trimEnd() + (end < 0 ? '' : content.slice(end));
}

/**
 * The system prompt section for the tab and the selection: "this box" / "this card" means the selection, and the AI
 * acts only on it unless the user clearly asks otherwise.
 */
export function buildFocusContextPrompt(tab: IAgentTabFocus | undefined, sel: IAgentFocusSelection | undefined): string {
	if (!tab && isEmptySelection(sel)) {
		return '';
	}
	const lines = ['=== CURRENT TAB AND SELECTION ==='];
	const ticketArg = tab ? (tab.ticketPath && tab.ticketPath !== '/' ? tab.ticketPath : tab.ticketId) : '';
	if (tab) {
		lines.push(`The user is looking at ticket ${tab.ticketId}${tab.title ? ` "${tab.title}"` : ''}, ${AGENT_FOCUS_VIEW_LABELS[tab.view]} view. Each message ends with a [Focus context ...] JSON block naming it (ticket_id, ticket_path, view) and the current selection.`);
	}
	if (!sel || isEmptySelection(sel)) {
		lines.push('Nothing is selected: "this ticket", "this workflow" and "this canvas" mean that ticket.');
		return lines.join('\n');
	}
	const scope = '- Act ONLY on the selected elements. Leave every other node, link, card and field exactly as it is, unless the user clearly asks for more (e.g. "all boxes", "the whole flow", or names another element).';
	if (sel.kind === 'canvas') {
		const nodes = sel.nodes ?? [];
		const links = sel.links ?? [];
		if (nodes.length) {
			lines.push(`Selected on the canvas: ${nodes.length === 1 ? 'node' : `${nodes.length} nodes`} ${nodes.map(n => `${n.id} "${n.title}"${n.width && n.height ? ` (${n.width}x${n.height})` : ''}`).join(', ')}.`);
		}
		if (links.length) {
			lines.push(`Selected links: ${links.map(l => `${l.id} (${l.from} "${l.fromTitle}" -> ${l.to} "${l.toTitle}"${l.condition ? `, condition '${l.condition}'` : ''})`).join(', ')}.`);
		}
		lines.push(`- "this box", "this step", "this node", "this one", "it", "these" and "the selection" mean the selected ${nodes.length ? (nodes.length === 1 ? 'node' : 'nodes') : (links.length === 1 ? 'link' : 'links')}.`);
		lines.push(scope);
		lines.push(`- Change the canvas with ONE anyagent_edit_workflow call${ticketArg ? ` (ticket_id '${ticketArg}')` : ''} naming the selected ids. Read it first with anyagent_get_workflow when you need cards or links.`);
		lines.push('- What you can do with a selection: bigger / smaller (update_node scale, e.g. 1.2 = a bit bigger, or width / height), move (move_by / position), colour and text style (color, text_color, text_style), shape (shape); align_nodes, distribute_nodes, layout_nodes (only the selection); split_node (two or more parts, cards divided), merge_nodes, insert_node on a link, remove_node keep_flow (remove but keep the flow connected), duplicate_nodes; move_card / copy_card (also reorder); update_link (reconnect, reverse, condition, style); add_loop / add_branch around the selection. Moving a selection into a new Sub-Workflow is done with the canvas\'s "Extract to Sub-Workflow" button, not by you.');
	} else if (sel.kind === 'card' && sel.card) {
		const c = sel.card;
		lines.push(`Selected on the ticket page: card "${c.title}" (field id ${c.fieldId}${c.type ? `, type ${c.type}` : ''})${tab ? ` of ticket ${tab.ticketId}` : ''}.`);
		lines.push('- "this card", "this component", "this field", "it" and "the selection" mean that card.');
		lines.push(scope);
		lines.push(`- Use the card's own tools and name the card: change its value with anyagent_update_ticket updates {'/Custom/${c.title}': ...}${ticketArg ? ` (ticket_id '${ticketArg}')` : ''}; run only it with anyagent_run_ticket only_card '${c.title}'; a Data Table card with anyagent_operate_ticket_table table_field '${c.title}'; an Attachment card with anyagent_manage_attachments. Read its current value first with anyagent_get_ticket_data field_path '/Custom/${c.title}'.`);
		// ANYAG-0882: the card itself (an AI Agent card's goal, rules, tools, model, limits; its place) and a new card next to it
		lines.push(`- To set up this card (an AI Agent card's goal, rules, tools, folders, model, limits) or add a card after it: anyagent_edit_components${ticketArg ? ` ticket_id '${ticketArg}'` : ''} with card '${c.fieldId}' (update) or after '${c.fieldId}' (add).`);
	} else if (sel.kind === 'board' && sel.tickets?.length) {
		lines.push(`Selected on the Board: ${sel.tickets.map(t => `${t.id}${t.title ? ` "${t.title}"` : ''}`).join(', ')}.`);
		lines.push('- "this ticket", "it" and "the selection" mean the selected ticket(s), not the board\'s own ticket.');
		lines.push(scope);
	}
	return lines.join('\n');
}
