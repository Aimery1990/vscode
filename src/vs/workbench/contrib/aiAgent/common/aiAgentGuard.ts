/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { AiAgentScope } from './aiAgentConfig.js';
import { allowedToolIds, AiAgentToolGroupId, notAllowedToolText, toolGroupOf } from './aiAgentToolGroups.js';

/*
 * CI-140: the runtime check of every tool call of an AI Agent card (the model only sees the allowed tools; each call is
 * checked again here before it runs):
 * 1. never: changing this card's own value (/Custom/<card>), and running this ticket or a ticket on the call chain;
 * 2. the tool must be in a ticked tool group;
 * 3. a tool that changes things must stay inside the change scope (this ticket / this ticket and its children / the
 *    whole workspace; always this workspace only).
 */

/** Where the card runs. */
export interface IAiAgentGuardContext {
	readonly groups: readonly AiAgentToolGroupId[];
	readonly scope: AiAgentScope;
	/** The card's title (its ticket value key). */
	readonly cardLabel: string;
	/** Ticket run: the ticket's ID and folder (file system path); a workflow node has none. */
	readonly ticketId?: string;
	readonly ticketFolder?: string;
	/** The workspace folder (file system path) and code, when known. */
	readonly workspaceFolder?: string;
	readonly workspaceCode?: string;
	/** Ticket IDs on the call chain (the tickets running this one, outermost first). */
	readonly chainTicketIds: readonly string[];
	/** The folder (file system path) of a ticket named by ID or Ticket Path, or undefined when it does not exist. */
	resolveTicketFolder(ref: string): Promise<string | undefined>;
}

/** Undefined: the call may run. Otherwise the text the model gets (the call is not run). */
export async function checkAiAgentToolCall(ctx: IAiAgentGuardContext, toolId: string, args: Record<string, unknown>): Promise<string | undefined> {
	const recursion = recursionProblem(ctx, toolId, args);
	if (recursion) {
		return recursion;
	}
	const own = ownCardWriteProblem(ctx, toolId, args);
	if (own) {
		return own;
	}
	if (!allowedToolIds(ctx.groups).has(toolId)) {
		return notAllowedToolText(toolId);
	}
	if (!toolGroupOf(toolId)?.changes) {
		return undefined;
	}
	return scopeProblem(ctx, toolId, args);
}

const SCOPE_WORDS: Readonly<Record<AiAgentScope, string>> = {
	ticket: 'this ticket only',
	children: 'this ticket and its children',
	workspace: 'the whole workspace'
};

function lastSegment(ref: string): string {
	const segs = ref.trim().split(/[/\\]/).filter(Boolean);
	return segs.length > 0 ? segs[segs.length - 1] : ref.trim();
}

function texts(value: unknown): string[] {
	const list = Array.isArray(value) ? value : [value];
	return list.filter((v): v is string => typeof v === 'string' && !!v.trim()).map(v => v.trim());
}

function recursionProblem(ctx: IAiAgentGuardContext, toolId: string, args: Record<string, unknown>): string | undefined {
	if (toolId !== 'anyagent_run_ticket') {
		return undefined;
	}
	const target = texts(args.ticket_id)[0];
	if (!target) {
		return undefined;
	}
	const id = lastSegment(target).toLowerCase();
	const chain = [...ctx.chainTicketIds, ...(ctx.ticketId ? [ctx.ticketId] : [])];
	if (chain.some(t => t.toLowerCase() === id)) {
		return `Not run: an AI Agent cannot run the ticket it runs in, or a ticket that is running it (that would never end). Call chain: ${[...chain, lastSegment(target)].join(' -> ')}.`;
	}
	return undefined;
}

function ownCardWriteProblem(ctx: IAiAgentGuardContext, toolId: string, args: Record<string, unknown>): string | undefined {
	if (toolId !== 'anyagent_update_ticket' || !ctx.ticketId) {
		return undefined;
	}
	const target = texts(args.ticket_id)[0];
	if (!target || lastSegment(target).toLowerCase() !== ctx.ticketId.toLowerCase()) {
		return undefined;
	}
	const updates = args.updates && typeof args.updates === 'object' && !Array.isArray(args.updates) ? Object.keys(args.updates as object) : [];
	const label = ctx.cardLabel.trim().toLowerCase();
	const hit = updates.find(k => k.replace(/^\/+/, '').toLowerCase() === `custom/${label}`);
	return hit ? `Not run: an AI Agent cannot change its own card ("${ctx.cardLabel}"); its result is written when the run ends.` : undefined;
}

function isInside(folder: string, root: string): boolean {
	const f = folder.replace(/[/\\]+$/, '');
	const r = root.replace(/[/\\]+$/, '');
	return f === r || f.startsWith(`${r}/`) || f.startsWith(`${r}\\`);
}

function workspaceArgProblem(ctx: IAiAgentGuardContext, args: Record<string, unknown>): string | undefined {
	const raw = texts(args.workspace_id)[0] ?? texts(args.workspace_uri)[0];
	if (!raw || raw === '/' || raw.toLowerCase() === 'current' || (!ctx.workspaceCode && !ctx.workspaceFolder)) {
		return undefined;
	}
	const v = raw.replace(/^file:\/\//, '').replace(/[/\\]+$/, '');
	let decoded = v;
	try { decoded = decodeURIComponent(v); } catch { /* keep */ }
	const code = (ctx.workspaceCode || '').toLowerCase();
	const ok = (code && (decoded.toLowerCase() === code || decoded.toLowerCase() === `${code}-0000`))
		|| (ctx.workspaceFolder && decoded === ctx.workspaceFolder.replace(/[/\\]+$/, ''));
	return ok ? undefined : `Not run: this AI Agent may only change tickets of its own workspace${ctx.workspaceCode ? ` (${ctx.workspaceCode})` : ''}, not '${raw}'.`;
}

async function scopeProblem(ctx: IAiAgentGuardContext, toolId: string, args: Record<string, unknown>): Promise<string | undefined> {
	const outside = (what: string) => `Not run: ${what} is outside this AI Agent's change scope (${SCOPE_WORDS[ctx.scope]}).`;
	const wsProblem = workspaceArgProblem(ctx, args);
	if (wsProblem) {
		return wsProblem;
	}
	if (ctx.scope !== 'workspace' && !ctx.ticketFolder) {
		return `Not run: this AI Agent runs in a workflow node, which has no ticket, so "${SCOPE_WORDS[ctx.scope]}" allows no changes. Set the change scope to "Whole workspace" to let it change tickets.`;
	}
	/** Tickets the call changes (by ID / path) and tickets it creates children under. */
	const changed: string[] = [];
	const parents: string[] = [];
	switch (toolId) {
		case 'anyagent_update_ticket':
		case 'anyagent_manage_attachments':
		case 'anyagent_operate_ticket_table':
			changed.push(...texts(args.ticket_id));
			break;
		case 'anyagent_move_ticket':
			changed.push(...texts(args.ticket_id));
			parents.push(...texts(args.target_parent_id));
			break;
		case 'anyagent_manage_links':
			changed.push(...texts(args.source_ticket_ids), ...texts(args.target_ticket_ids));
			break;
		case 'anyagent_create_ticket':
			parents.push(...(texts(args.parent_ticket).length ? texts(args.parent_ticket) : ['/']));
			break;
		case 'CREATE_TICKETS': {
			if (ctx.scope === 'workspace') {
				return undefined;
			}
			const target = texts(args.target_path)[0] || '';
			const folder = target.startsWith('/') ? target : (ctx.workspaceFolder ? `${ctx.workspaceFolder.replace(/[/\\]+$/, '')}/${target}` : target);
			if (ctx.scope === 'ticket' || !ctx.ticketFolder || !isInside(folder, ctx.ticketFolder)) {
				return outside(`creating a ticket at '${target || '/'}'`);
			}
			return undefined;
		}
		default:
			return ctx.scope === 'workspace' ? undefined : outside(`${toolId}`);
	}
	if (ctx.scope === 'workspace') {
		return undefined;
	}
	const own = ctx.ticketFolder!;
	for (const ref of changed) {
		const folder = await ctx.resolveTicketFolder(ref);
		if (!folder) {
			continue; // the tool itself reports a missing ticket
		}
		const ok = ctx.scope === 'ticket' ? isInside(own, folder) && isInside(folder, own) : isInside(folder, own);
		if (!ok) {
			return outside(`changing ${lastSegment(ref)}`);
		}
	}
	for (const ref of parents) {
		if (ctx.scope === 'ticket') {
			return outside(toolId === 'anyagent_move_ticket' ? `moving a ticket under ${lastSegment(ref) || 'the workspace root'}` : 'creating a new ticket');
		}
		const folder = ref === '/' ? undefined : await ctx.resolveTicketFolder(ref);
		if (ref === '/' || (folder && !isInside(folder, own))) {
			return outside(ref === '/' ? 'the workspace root' : `putting a ticket under ${lastSegment(ref)}`);
		}
	}
	return undefined;
}

/** CI-140: at most this many AI Agent cards may run inside each other (an agent's ticket may run one more agent). */
export const MAX_AI_AGENT_NESTING = 2;

/**
 * The error that stops an AI Agent card from starting: the same card already running, or more than
 * {@link MAX_AI_AGENT_NESTING} AI Agent cards inside each other. `running` = keys of the cards running now.
 */
export function aiAgentStartProblem(cardKey: string, running: ReadonlySet<string>, agentFramesOnChain: readonly string[]): string | undefined {
	if (running.has(cardKey)) {
		return 'This AI Agent card is already running. Wait for it to finish (or stop it) before starting it again.';
	}
	if (agentFramesOnChain.length >= MAX_AI_AGENT_NESTING) {
		return `AI Agent cards nest too deep (more than ${MAX_AI_AGENT_NESTING} inside each other): ${[...agentFramesOnChain, cardKey].join(' -> ')}. The run was stopped.`;
	}
	return undefined;
}
