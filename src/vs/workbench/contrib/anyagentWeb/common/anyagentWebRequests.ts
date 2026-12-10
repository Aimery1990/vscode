/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * ANYAG-0573 (UI-108): what this computer does for a request from AnyAgent Web. ONLY these methods are answered; each
 * passes only its known parameters on (anything else in `params` is dropped), so a web request can never change a
 * ticket, run anything or call another tool.
 */
import { orderByPins, parseWorkspacePins } from '../../workspacesExplorer/common/workspacePins.js';

export const ANYAGENT_WEB_METHODS: readonly string[] = ['listWorkspaces', 'getTree', 'getTicket', 'getHistory', 'chat.send', 'chat.poll'];

export const NOT_ALLOWED_FROM_WEB = 'Not allowed from the web';

export type AnyAgentWebPlan =
	| { readonly kind: 'tool'; readonly toolId: string; readonly parameters: Record<string, unknown> }
	| { readonly kind: 'chatSend'; readonly text: string; readonly sessionId?: string }
	| { readonly kind: 'chatPoll'; readonly sessionId: string; readonly after?: string }
	| { readonly kind: 'error'; readonly error: string };

function str(v: unknown): string | undefined {
	if (typeof v === 'string') {
		const t = v.trim();
		return t ? t : undefined;
	}
	if (typeof v === 'number' && Number.isFinite(v)) {
		return String(v);
	}
	return undefined;
}

function num(v: unknown): number | undefined {
	const n = typeof v === 'number' ? v : (typeof v === 'string' && v.trim() ? Number(v) : NaN);
	return Number.isFinite(n) ? n : undefined;
}

/** Only the given keys whose value is set. */
function pick(entries: Record<string, unknown>): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const [k, v] of Object.entries(entries)) {
		if (v !== undefined) {
			out[k] = v;
		}
	}
	return out;
}

/** Decides what to do for `method` with `params`; never throws. */
export function planAnyAgentWebRequest(method: string, params: unknown): AnyAgentWebPlan {
	if (!ANYAGENT_WEB_METHODS.includes(method)) {
		return { kind: 'error', error: NOT_ALLOWED_FROM_WEB };
	}
	const p = (params && typeof params === 'object' && !Array.isArray(params)) ? params as Record<string, unknown> : {};
	switch (method) {
		case 'listWorkspaces':
			return { kind: 'tool', toolId: 'anyagent_list_workspaces', parameters: {} };
		case 'getTree': {
			const workspaceId = str(p.workspace_id);
			if (!workspaceId) {
				return { kind: 'error', error: 'workspace_id is missing.' };
			}
			const depth = num(p.depth);
			if (depth !== undefined && (!Number.isInteger(depth) || depth < 1 || depth > 10)) {
				return { kind: 'error', error: 'depth must be a whole number from 1 to 10.' };
			}
			return { kind: 'tool', toolId: 'anyagent_query_workspace_tree', parameters: pick({ workspace_id: workspaceId, parent_ticket_id: str(p.ticket_id), max_depth: depth, query: str(p.query) }) };
		}
		case 'getTicket': {
			const ticketId = str(p.ticket_id);
			if (!ticketId) {
				return { kind: 'error', error: 'ticket_id is missing.' };
			}
			return { kind: 'tool', toolId: 'anyagent_get_ticket_data', parameters: pick({ workspace_id: str(p.workspace_id), ticket_id: ticketId }) };
		}
		case 'getHistory': {
			const ticketId = str(p.ticket_id);
			if (!ticketId) {
				return { kind: 'error', error: 'ticket_id is missing.' };
			}
			const limit = num(p.limit);
			return { kind: 'tool', toolId: 'anyagent_get_ticket_history', parameters: pick({ workspace_id: str(p.workspace_id), ticket_id: ticketId, since: str(p.since), field: str(p.field), limit: limit !== undefined ? Math.max(1, Math.min(500, Math.floor(limit))) : undefined }) };
		}
		case 'chat.send': {
			const text = typeof p.text === 'string' ? p.text.trim() : '';
			if (!text) {
				return { kind: 'error', error: 'The message is empty.' };
			}
			return { kind: 'chatSend', text, sessionId: str(p.session_id) };
		}
		case 'chat.poll': {
			const sessionId = str(p.session_id);
			if (!sessionId) {
				return { kind: 'error', error: 'session_id is missing.' };
			}
			return { kind: 'chatPoll', sessionId, after: str(p.after) };
		}
	}
	return { kind: 'error', error: NOT_ALLOWED_FROM_WEB };
}

/** The tool's text answer as data (JSON when it is JSON). */
export function toolTextToResult(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return { text };
	}
}

/** One ticket of the tree the website shows. */
export interface IAnyAgentWebTreeNode {
	ticket_id: string;
	title: string;
	ticket_type: string;
	status: string;
	ticket_path: string;
	/** how many child tickets it has; `children` is empty when they were not read (deeper than the asked depth) */
	child_count: number;
	children: IAnyAgentWebTreeNode[];
	// UI-111 (ANYAG-0586): the tree look, added by the app when it knows the workspace (older apps send none of these)
	/** the status category from the ticket's template (colours the status chip) */
	status_category?: string;
	/** hidden in the tree unless "show removed items" is on */
	removed?: boolean;
	labels?: string[];
	/** the count pill (All Levels): `text`, plus `problems` / `total` when tickets below fail or are blocked */
	count_pill?: IAnyAgentWebCountPill;
	/** tooltip of the red failure marker */
	failure?: string;
	/** last run result of a ticket with Check cards */
	check_run?: { state: 'passed' | 'failed' | 'notRun'; tooltip: string };
}

/** UI-111: the child count pill of a tree row, as the Workspaces tree shows it. */
export interface IAnyAgentWebCountPill {
	text: string;
	problems?: string;
	total?: string;
	tooltip: string;
}

const TREE_LINE = /^(\s*(?:[\u2502 ]   )*)[\u251c\u2514]\u2500\u2500 \[[^\]]*\] (\S+) \[([^\]]*)\] (.*) \(Status: (.*?)(?:, (\d+) sub-items)?\)(?: \[CURRENT FOCUS\])?$/;

/**
 * The text tree of queryWorkspaceTree (`tree_view`) as nested nodes. `basePath` is the Ticket Path the tree starts at
 * (`/` for the workspace). A line that does not look like a ticket is skipped.
 */
export function treeViewToNodes(treeView: string, basePath: string): IAnyAgentWebTreeNode[] {
	const roots: IAnyAgentWebTreeNode[] = [];
	const stack: { depth: number; node: IAnyAgentWebTreeNode }[] = [];
	const base = basePath && basePath !== '/' ? basePath.replace(/\/+$/, '') : '';
	for (const line of (treeView || '').split('\n')) {
		const m = TREE_LINE.exec(line);
		if (!m) {
			continue;
		}
		const depth = Math.max(0, Math.round((m[1].length - 2) / 4));
		while (stack.length > 0 && stack[stack.length - 1].depth >= depth) {
			stack.pop();
		}
		const parent = stack[stack.length - 1]?.node;
		const node: IAnyAgentWebTreeNode = {
			ticket_id: m[2],
			title: m[4],
			ticket_type: m[3],
			status: m[5],
			ticket_path: `${parent ? parent.ticket_path : base}/${m[2]}`,
			child_count: m[6] ? Number(m[6]) : 0,
			children: []
		};
		if (parent) {
			parent.children.push(node);
			parent.child_count = parent.children.length;
		} else {
			roots.push(node);
		}
		stack.push({ depth, node });
	}
	return roots;
}

/** What getTree answers: the nodes, plus where the tree starts (no local folder paths). */
export function treeResultForWeb(toolResult: unknown): unknown {
	const r = (toolResult && typeof toolResult === 'object') ? toolResult as Record<string, unknown> : {};
	const basePath = typeof r.base_ticket_path === 'string' ? r.base_ticket_path : '/';
	const treeView = typeof r.tree_view === 'string' ? r.tree_view : '';
	return { workspace_id: r.workspace_id, base_ticket_path: basePath, max_depth: r.max_depth, nodes: treeViewToNodes(treeView, basePath), tree_view: treeView };
}

/** The id the Managed Workspaces panel pins a workspace by (its `getCanonicalId`): the lower-cased folder path. */
function workspacePinId(entry: unknown): string {
	const path = (entry && typeof entry === 'object') ? (entry as Record<string, unknown>).path : undefined;
	return typeof path === 'string' ? path.toLowerCase() : '';
}

/**
 * ANYAG-0588 (UI-112): what listWorkspaces answers, in the order of the desktop's Managed Workspaces panel: the pinned
 * workspaces first (earliest pin on top, marked `pinned: true`), then the others in the panel's order. Workspaces whose
 * folder is gone (`missing`) are not in the panel; they stay last and are never marked pinned. `pinsRaw` is the stored
 * value of WORKSPACE_PINS_STORAGE_KEY. Anything that is not a workspace list is returned as it is.
 */
export function workspacesResultForWeb(toolResult: unknown, pinsRaw: string | undefined): unknown {
	if (!toolResult || typeof toolResult !== 'object' || Array.isArray(toolResult)) {
		return toolResult;
	}
	const r = toolResult as Record<string, unknown>;
	if (!Array.isArray(r.workspaces)) {
		return toolResult;
	}
	const isMissing = (w: unknown) => !!(w && typeof w === 'object' && (w as Record<string, unknown>).missing);
	const shown = r.workspaces.filter(w => !isMissing(w));
	const missing = r.workspaces.filter(w => isMissing(w));
	const pins = parseWorkspacePins(pinsRaw);
	const pinned = new Set(pins.map(p => p.id));
	const ordered = orderByPins(shown, pins, workspacePinId).map(w => {
		if (w && typeof w === 'object' && pinned.has(workspacePinId(w))) {
			return { ...(w as Record<string, unknown>), pinned: true };
		}
		return w;
	});
	return { ...r, workspaces: [...ordered, ...missing] };
}
