/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { posix } from '../../../../base/common/path.js';
import { AiAgentScope } from './aiAgentConfig.js';
import { worksOnAllowedFolders } from './agentToolRegistry.js';
import { EDIT_COMPONENTS_TOOL } from './componentTools.js';
import { IOutsidePlace, IPlaceHost, isInside, isReallyInside, isTicketHere, placeInside, placesOutside, plainPath, realPlace, TICKET_REF_ARGS, withPlainPlaces } from './realPlaces.js';
import { allowedToolIds, AiAgentPermissionId, notAllowedToolText, permissionsOfTool, TEMPLATE_WRITE_TOOL } from './aiAgentToolGroups.js';

/*
 * CI-140: the runtime check of every tool call of an AI Agent card (the model only sees the allowed tools; each call is
 * checked again here before it runs):
 * 1. never: changing this card's own value (/Custom/<card>), running (or deleting) this ticket or a ticket on the call
 *    chain, running a workflow on the call chain;
 * 2. the tool must be in a ticked permission (CI-143: anyagent_generate_custom_module needs templates.change for a
 *    template that exists and templates.create for a new one);
 * 3. a tool of a `scoped` permission must stay inside the change scope (this ticket / this ticket and its children / the
 *    whole workspace; always this workspace only). CI-141: delete and run tools are scoped like the edit tools;
 *    continuing / stopping a workflow run is allowed only for runs the agent started itself in this run. Template
 *    tools are not scoped (templates are not tickets) but only for its own workspace; workspace tools are not limited.
 */

/** Where the card runs. */
export interface IAiAgentGuardContext {
	/** CI-143: the ticked permissions (agentTools). */
	readonly permissions: readonly AiAgentPermissionId[];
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
	/** CI-141: the workflow run IDs this agent started in this run (it may continue / stop only these). */
	readonly startedWorkflowRunIds?: ReadonlySet<string>;
	/** The folder (file system path) of a ticket named by ID or Ticket Path, or undefined when it does not exist. */
	resolveTicketFolder(ref: string): Promise<string | undefined>;
	/** CI-143: whether a template (module ID) exists for this workspace (undefined: cannot tell). */
	templateExists?(moduleId: string): Promise<boolean | undefined>;
	/** CI-203: the user allowed this call to work in another workspace (a permission request answer, one call). */
	readonly otherWorkspaceAllowed?: boolean;
	/** CI-203: the user allowed this call to continue / stop a workflow run the agent did not start (one call). */
	readonly otherRunAllowed?: boolean;
	/** CI-281: the real path (links resolved) of something that exists, or undefined. */
	realpath?(path: string): Promise<string | undefined>;
	/** CI-282: the folder of another workspace named by its code, or undefined. */
	workspaceFolderOf?(code: string): Promise<string | undefined>;
	/** CI-282: whether a place (real path) is a protected location the user has not opened. */
	protectedPlace?(path: string, access: 'read' | 'change'): Promise<boolean>;
}

/**
 * CI-203 (ANYAG-0879, B3): a card in a workflow node has no ticket of its own, so "this ticket" / "this ticket and its
 * children" would allow no change at all: there it works on the whole workspace (like a ticket card on its ticket);
 * anything beyond (another workspace ...) asks.
 */
export function effectiveGuardScope(ctx: Pick<IAiAgentGuardContext, 'scope' | 'ticketFolder'>): AiAgentScope {
	return ctx.ticketFolder ? ctx.scope : 'workspace';
}

/** Undefined: the call may run. Otherwise the text the model gets (the call is not run). */
export async function checkAiAgentToolCall(ctx: IAiAgentGuardContext, toolId: string, args: Record<string, unknown>): Promise<string | undefined> {
	if (effectiveGuardScope(ctx) !== ctx.scope) {
		ctx = { ...ctx, scope: effectiveGuardScope(ctx) };
	}
	args = await withRealWorkspace(ctx, toolId, args);
	const recursion = await recursionProblem(ctx, toolId, args);
	if (recursion) {
		return recursion;
	}
	const own = ownCardWriteProblem(ctx, toolId, args) ?? await ownTicketDeleteProblem(ctx, toolId, args);
	if (own) {
		return own;
	}
	if (!allowedToolIds(ctx.permissions).has(toolId)) {
		return notAllowedToolText(toolId);
	}
	if (worksOnAllowedFolders(toolId)) {
		// CI-188 / CI-200: file, command, project map, look-up and component tools work on "Folders the agent may use"
		// and check their paths against those folders themselves (the same check as anyagent_read_file); the
		// own-workspace rule below is for tickets, workflows and templates only
		return undefined;
	}
	const changes = permissionsOfTool(toolId).some(p => p.changes);
	// CI-282: no answer about workspaces opens a protected location
	for (const place of ctx.protectedPlace ? await outsideFolders(ctx, toolId, args) : []) {
		if (await ctx.protectedPlace!(place, changes ? 'change' : 'read')) {
			return PROTECTED_PLACE_TEXT;
		}
	}
	// CI-167: reading stays in its own workspace too (change tools keep their own workspace check below)
	const other = changes ? undefined : await otherWorkspaceProblem(ctx, toolId, args);
	if (other) {
		return other;
	}
	const template = await templateWriteProblem(ctx, toolId, args);
	if (template) {
		return template;
	}
	if (toolId === EDIT_COMPONENTS_TOOL) {
		// CI-31: a template's cards need "Change templates" (its own workspace only); a Freestyle ticket's need "Change
		// tickets" inside the change scope
		if (texts(args.template_id).length) {
			return ctx.permissions.includes('templates.change') ? workspaceArgProblem(ctx, args, 'templates') : 'Not run: changing a template\'s cards needs "Change templates", which is not ticked on the card.';
		}
		if (!ctx.permissions.includes('tickets.change')) {
			return 'Not run: changing a ticket\'s cards needs "Change tickets", which is not ticked on the card.';
		}
		return await ownCardEditProblem(ctx, args) ?? scopeProblem(ctx, toolId, args);
	}
	const perm = permissionsOfTool(toolId)[0];
	if (!perm?.changes) {
		return undefined;
	}
	if (!perm.scoped) {
		// templates: only its own workspace (a missing workspace_id is filled in by the runner); workspaces: not limited
		return perm.subject === 'templates' ? workspaceArgProblem(ctx, args, 'templates') : undefined;
	}
	return scopeProblem(ctx, toolId, args);
}

/** CI-167: the tools that do not act inside one workspace (creating / adding a workspace is its own permission). */
const NOT_IN_A_WORKSPACE_TOOLS = new Set(['anyagent_create_workspace', 'anyagent_add_existing_workspace', 'anyagent_list_workspaces']);
/** CI-282: what the model reads for a place outside its workspace that is protected. */
export const PROTECTED_PLACE_TEXT = 'Not run: this place is protected. It stays closed, whatever else is allowed. Go on without it.';

function ownCode(ctx: IAiAgentGuardContext): string {
	return (ctx.workspaceCode || '').replace(/-0000$/i, '').toLowerCase();
}

/** The workspace code of a ticket ID ("DEMOW-0049" -> "demow"), or undefined when it is no ticket ID. */
function codeOfTicketId(segment: string): string | undefined {
	const m = /^([A-Za-z][A-Za-z0-9]*)-\d{3,}$/.exec(segment.trim());
	return m ? m[1].toLowerCase() : undefined;
}

/** Where the places a call names are looked up; undefined: its workspace folder is not known. */
function placeHost(ctx: IAiAgentGuardContext): IPlaceHost | undefined {
	const root = ctx.workspaceFolder?.replace(/[/\\]+$/, '');
	return root ? { root, ...(ctx.realpath ? { realpath: p => ctx.realpath!(p) } : {}), findTicket: ref => ctx.resolveTicketFolder(ref) } : undefined;
}

/** CI-282: the places outside its workspace that a call names in a ticket or folder argument. */
async function outsidePlaces(ctx: IAiAgentGuardContext, toolId: string, args: Record<string, unknown>): Promise<IOutsidePlace[]> {
	const host = placeHost(ctx);
	return host ? placesOutside(host, toolId, args) : [];
}

/** The ticket of another workspace a call names by its ID; undefined: none (a ticket in its own workspace is its own, whatever its ID). */
async function otherTicketId(ctx: IAiAgentGuardContext, toolId: string, args: Record<string, unknown>): Promise<{ readonly ref: string; readonly code: string } | undefined> {
	const code = ownCode(ctx);
	const host = placeHost(ctx);
	for (const ref of code ? TICKET_REF_ARGS.flatMap(k => texts(args[k])).flatMap(t => toolId === 'anyagent_manage_links' ? texts(t.split(',')) : [t]) : []) {
		if (ref.startsWith('/') && plainPath(ref)) {
			continue; // a folder path or a Ticket Path: by its place
		}
		const other = ref.split(/[/\\]/).filter(Boolean).map(codeOfTicketId).find(c => c && c !== code);
		if (other && !(host && await isTicketHere(host, ref))) {
			return { ref, code: other };
		}
	}
	return undefined;
}

/** CI-282: the folders of other workspaces a call works in, also when it may (for the protected locations). */
async function outsideFolders(ctx: IAiAgentGuardContext, toolId: string, args: Record<string, unknown>): Promise<string[]> {
	if (NOT_IN_A_WORKSPACE_TOOLS.has(toolId)) {
		return [];
	}
	const out = (await outsidePlaces(ctx, toolId, args)).map(p => p.folder);
	if (workspaceArgProblem({ ...ctx, otherWorkspaceAllowed: false }, args)) {
		const raw = texts(args.workspace_id)[0] ?? texts(args.workspace_uri)[0];
		const folder = plainPath(raw) ?? await ctx.workspaceFolderOf?.(raw.replace(/-0000$/i, ''));
		if (folder) {
			out.push(await realPlace(ctx, folder));
		}
	}
	const other = await otherTicketId(ctx, toolId, args);
	const folder = other && (await ctx.resolveTicketFolder(other.ref) ?? await ctx.workspaceFolderOf?.(other.code));
	if (folder) {
		out.push(await realPlace(ctx, folder));
	}
	return [...new Set(out)];
}

/**
 * CI-167: without "Use other workspaces" an AI Agent stays in its own workspace (reading included). Undefined: fine (or
 * its workspace is not known, then nothing is limited here).
 */
export async function otherWorkspaceProblem(ctx: IAiAgentGuardContext, toolId: string, args: Record<string, unknown>): Promise<string | undefined> {
	if (ctx.permissions.includes('workspaces.read') || ctx.otherWorkspaceAllowed || NOT_IN_A_WORKSPACE_TOOLS.has(toolId) || (!ctx.workspaceCode && !ctx.workspaceFolder)) {
		return undefined;
	}
	const refuse = (what: string) => `Not run: this AI Agent works only in its own workspace${ctx.workspaceCode ? ` (${ctx.workspaceCode.replace(/-0000$/i, '')})` : ''}, and ${what} is in another workspace. Leave workspace_id out (your own workspace is used); another workspace needs "Use other workspaces".`;
	const ws = workspaceArgProblem(ctx, args, 'tickets');
	if (ws) {
		return refuse(`'${texts(args.workspace_id)[0] ?? texts(args.workspace_uri)[0]}'`);
	}
	const other = await otherTicketId(ctx, toolId, args);
	if (other) {
		return refuse(`the ticket '${other.ref}'`);
	}
	// CI-282: the place counts, not how it is written
	const place = (await outsidePlaces(ctx, toolId, args))[0];
	return place && refuse(`the ${place.isTicket ? 'ticket' : 'folder'} '${place.named}'`);
}

/** CI-281: the other workspace a call names, by its code or a folder in it; undefined: none. */
export async function otherWorkspaceNamed(ctx: IAiAgentGuardContext, toolId: string, args: Record<string, unknown>): Promise<string | undefined> {
	if (workspaceArgProblem({ ...ctx, otherWorkspaceAllowed: false }, args)) {
		const raw = texts(args.workspace_id)[0] ?? texts(args.workspace_uri)[0];
		return plainPath(raw) ?? raw.replace(/-0000$/i, '');
	}
	return (await outsidePlaces(ctx, toolId, args))[0]?.folder ?? (await otherTicketId(ctx, toolId, args))?.code.toUpperCase();
}

/**
 * CI-167: the arguments with the agent's own workspace filled in (without "Use other workspaces"): a tool that takes a
 * workspace_id gets its own workspace code when the model left it out (else the tool would use the window's current
 * workspace); GET_TICKETS (which searches every open workspace) gets its own folder as workspace_uri and path.
 */
export function withOwnWorkspace(ctx: Pick<IAiAgentGuardContext, 'permissions' | 'workspaceCode' | 'workspaceFolder'>, toolId: string, args: Record<string, unknown>, schemaProps: readonly string[]): Record<string, unknown> {
	if (ctx.permissions.includes('workspaces.read') || NOT_IN_A_WORKSPACE_TOOLS.has(toolId)) {
		return args;
	}
	const out = { ...args };
	const code = (ctx.workspaceCode || '').replace(/-0000$/i, '');
	// (CI-282: "current" is the workspace of the agent, not the one the window shows)
	const own = (v: unknown) => v === undefined || v === null || (typeof v === 'string' && ['', '/', 'current'].includes(v.trim().toLowerCase()));
	if (code && schemaProps.includes('workspace_id') && own(out.workspace_id)) {
		out.workspace_id = code;
	}
	if (ctx.workspaceFolder && schemaProps.includes('workspace_uri') && own(out.workspace_uri)) {
		out.workspace_uri = ctx.workspaceFolder;
	}
	// (CI-282: "." and "/" too, they would search every open workspace)
	if (toolId === 'GET_TICKETS' && ctx.workspaceFolder && (own(out.path) || (typeof out.path === 'string' && /^[./]+$/.test(out.path.trim()) && !out.path.includes('..')))) {
		out.path = ctx.workspaceFolder;
	}
	return out;
}

/**
 * CI-281: a workspace argument that names a folder in the agent's own workspace (the folder of a ticket) or one of its
 * tickets means its own workspace: the arguments with the real one. What the folder said about the place inside the
 * workspace goes where it belongs (the parent of a new ticket, the folder tickets are looked up in). `..` and links are
 * resolved first; a folder outside, or a link that leads outside, is left as it is (it is asked for).
 */
export async function withRealWorkspace(ctx: Pick<IAiAgentGuardContext, 'workspaceCode' | 'workspaceFolder' | 'realpath'>, toolId: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
	const root = ctx.workspaceFolder?.replace(/[/\\]+$/, '');
	const code = (ctx.workspaceCode || '').replace(/-0000$/i, '');
	if (!root) {
		return args;
	}
	let out = args;
	for (const key of ['workspace_id', 'workspace_uri']) {
		const raw = texts(args[key])[0];
		if (!raw || typeof args[key] !== 'string') {
			continue;
		}
		const own = key === 'workspace_id' && code ? code : root;
		if (code && codeOfTicketId(raw) === code.toLowerCase() && !/-0000$/.test(raw)) {
			out = { ...out, [key]: own };
			continue;
		}
		const inner = await innerFolder(ctx, raw, root);
		if (!inner) {
			continue;
		}
		out = { ...out, [key]: own };
		const isTicket = !!code && codeOfTicketId(lastSegment(inner)) === code.toLowerCase();
		const text = (k: string) => typeof out[k] === 'string' ? (out[k] as string).trim() : '';
		if (toolId === 'CREATE_TICKETS') {
			// (the tool takes it from the workspace, also with a "/" in front)
			const target = posix.normalize(`${inner}/${text('target_path').replace(/^[/\\]+/, '')}`).replace(/\/+$/, '');
			out = { ...out, target_path: target };
		} else if (toolId === 'GET_TICKETS' && !plainPath(text('path'))) {
			const folder = posix.normalize(`${root}/${inner}/${text('path')}`).replace(/\/+$/, '');
			if (!isInside(folder, root)) {
				return args;
			}
			out = { ...out, path: folder };
		} else if (toolId === 'anyagent_create_ticket' && isTicket && ['', '/'].includes(text('parent_ticket'))) {
			out = { ...out, parent_ticket: inner };
		} else if (toolId === 'anyagent_query_workspace_tree' && isTicket && ['', '/', '.', 'root'].includes(text('parent_ticket_id'))) {
			out = { ...out, parent_ticket_id: inner };
		}
	}
	// CI-282: the places it names in its own workspace, `..` resolved (another workspace: its paths are not touched)
	const ws = texts(out.workspace_id)[0] ?? texts(out.workspace_uri)[0];
	const isOwn = !ws || ws === '/' || ws.toLowerCase() === 'current' || plainPath(ws) === root || (!!code && ws.replace(/-0000$/i, '').toLowerCase() === code.toLowerCase());
	return isOwn && !worksOnAllowedFolders(toolId) && !NOT_IN_A_WORKSPACE_TOOLS.has(toolId) ? withPlainPlaces({ root, ...(ctx.realpath ? { realpath: (p: string) => ctx.realpath!(p) } : {}) }, toolId, out) : out;
}

/** Where a folder lies in the workspace ("DEMO-0001/DEMO-0003"), with `..` and links resolved; undefined: not in it, or the workspace itself. */
async function innerFolder(ctx: Pick<IAiAgentGuardContext, 'realpath'>, raw: string, root: string): Promise<string | undefined> {
	const plain = plainPath(raw);
	const p = plain && !plain.includes('\\') ? posix.normalize(plain).replace(/\/+$/, '') : undefined;
	if (!p || !ctx.realpath || plain === root) {
		return undefined;
	}
	const inner = await placeInside({ root, realpath: x => ctx.realpath!(x) }, p);
	return inner === '' ? '.' : inner;
}

/** CI-143: anyagent_generate_custom_module creates a new template (templates.create) or changes one (templates.change). */
async function templateWriteProblem(ctx: IAiAgentGuardContext, toolId: string, args: Record<string, unknown>): Promise<string | undefined> {
	if (toolId !== TEMPLATE_WRITE_TOOL) {
		return undefined;
	}
	const canCreate = ctx.permissions.includes('templates.create');
	const canChange = ctx.permissions.includes('templates.change');
	if (canCreate && canChange) {
		return undefined;
	}
	const moduleId = texts(args.module_id)[0];
	if (!moduleId) {
		return undefined; // the tool itself reports the missing module_id
	}
	const exists = ctx.templateExists ? await ctx.templateExists(moduleId) : undefined;
	if (exists === undefined) {
		return `Not run: could not tell whether the template '${moduleId}' exists, and this AI Agent may only ${canCreate ? 'create new templates ("Create templates")' : 'change existing templates ("Change templates")'}.`;
	}
	if (exists && !canChange) {
		return `Not run: the template '${moduleId}' exists, and this AI Agent may not change templates ("Change templates" is not ticked on the card).`;
	}
	if (!exists && !canCreate) {
		return `Not run: the template '${moduleId}' does not exist, and this AI Agent may not create templates ("Create templates" is not ticked on the card).`;
	}
	return undefined;
}

/** The ticket IDs of the call chain ending with this ticket (once). */
function callChainWithOwn(ctx: IAiAgentGuardContext): string[] {
	const chain = [...ctx.chainTicketIds];
	if (ctx.ticketId && chain[chain.length - 1]?.toLowerCase() !== ctx.ticketId.toLowerCase()) {
		chain.push(ctx.ticketId);
	}
	return chain;
}

/** CI-141: the folder (file system path) a workflow_uri names (file:// URI or path; its flowchart file -> its folder). */
export function workflowFolderOf(raw: unknown): string | undefined {
	const text = typeof raw === 'string' ? raw.trim() : '';
	if (!text) {
		return undefined;
	}
	let p = text.replace(/^file:\/\//, '');
	try { p = decodeURIComponent(p); } catch { /* keep */ }
	p = p.replace(/[/\\]+$/, '').replace(/[/\\]\.agents[/\\]workflow_flowchart\.json$/, '');
	return p.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(p) ? p : undefined;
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

async function recursionProblem(ctx: IAiAgentGuardContext, toolId: string, args: Record<string, unknown>): Promise<string | undefined> {
	const chain = callChainWithOwn(ctx);
	const loop = (target: string) => `Not run: an AI Agent cannot run the ticket it runs in, or a ticket that is running it (that would never end). Call chain: ${[...chain, target].join(' -> ')}.`;
	if (toolId === 'anyagent_execute_workflow') {
		// CI-141: a workflow ticket on the call chain (or this ticket) would start this agent again
		const folder = workflowFolderOf(args.workflow_uri);
		const id = folder ? lastSegment(folder) : '';
		if (id && (chain.some(t => t.toLowerCase() === id.toLowerCase()) || (ctx.ticketFolder && folder === ctx.ticketFolder.replace(/[/\\]+$/, '')))) {
			return loop(id);
		}
		return undefined;
	}
	if (toolId !== 'anyagent_run_ticket') {
		return undefined;
	}
	const target = texts(args.ticket_id)[0];
	if (!target) {
		return undefined;
	}
	const id = lastSegment(target).toLowerCase();
	if (chain.some(t => t.toLowerCase() === id)) {
		return loop(lastSegment(target));
	}
	// CI-141: "and its children" of a ticket above this one would run this ticket again
	if ((args.include_children === true || args.include_children === 'true') && ctx.ticketFolder) {
		const folder = await ctx.resolveTicketFolder(target);
		if (folder && isInside(ctx.ticketFolder, folder)) {
			return `Not run: running ${lastSegment(target)} with its children would run this AI Agent's own ticket ${ctx.ticketId ?? ''} again (that would never end).`;
		}
	}
	return undefined;
}

/** CI-141: an AI Agent never deletes its own ticket, a ticket above it, or a ticket on the call chain. */
async function ownTicketDeleteProblem(ctx: IAiAgentGuardContext, toolId: string, args: Record<string, unknown>): Promise<string | undefined> {
	if (toolId !== 'anyagent_delete_ticket') {
		return undefined;
	}
	const target = texts(args.ticket_id)[0];
	if (!target) {
		return undefined;
	}
	const id = lastSegment(target).toLowerCase();
	const chain = callChainWithOwn(ctx);
	const folder = ctx.ticketFolder ? await ctx.resolveTicketFolder(target) : undefined;
	if (chain.some(t => t.toLowerCase() === id) || (folder && ctx.ticketFolder && isInside(ctx.ticketFolder, folder))) {
		return `Not run: an AI Agent cannot delete the ticket it runs in, a ticket above it, or a ticket that is running it (${lastSegment(target)}).`;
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

/** CI-31: an AI Agent never changes or removes its own card through anyagent_edit_components. */
async function ownCardEditProblem(ctx: IAiAgentGuardContext, args: Record<string, unknown>): Promise<string | undefined> {
	const target = texts(args.ticket_id)[0];
	if (!target || !ctx.ticketFolder) {
		return undefined;
	}
	const folder = await ctx.resolveTicketFolder(target);
	if (!folder || folder.replace(/[/\\]+$/, '') !== ctx.ticketFolder.replace(/[/\\]+$/, '')) {
		return undefined;
	}
	const label = ctx.cardLabel.trim().toLowerCase();
	const ops = Array.isArray(args.operations) ? args.operations : [];
	const hit = ops.some(o => o && typeof o === 'object' && typeof (o as { card?: unknown }).card === 'string' && ((o as { card: string }).card.trim().toLowerCase() === label));
	return hit ? `Not run: an AI Agent cannot change or remove its own card ("${ctx.cardLabel}").` : undefined;
}

function workspaceArgProblem(ctx: IAiAgentGuardContext, args: Record<string, unknown>, what = 'tickets'): string | undefined {
	const raw = texts(args.workspace_id)[0] ?? texts(args.workspace_uri)[0];
	if (!raw || raw === '/' || raw.toLowerCase() === 'current' || ctx.otherWorkspaceAllowed || (!ctx.workspaceCode && !ctx.workspaceFolder)) {
		return undefined;
	}
	const v = raw.replace(/^file:\/\//, '').replace(/[/\\]+$/, '');
	let decoded = v;
	try { decoded = decodeURIComponent(v); } catch { /* keep */ }
	const code = (ctx.workspaceCode || '').toLowerCase();
	const ok = (code && (decoded.toLowerCase() === code || decoded.toLowerCase() === `${code}-0000`))
		|| (ctx.workspaceFolder && decoded === ctx.workspaceFolder.replace(/[/\\]+$/, ''));
	return ok ? undefined : `Not run: this AI Agent may only change ${what} of its own workspace${ctx.workspaceCode ? ` (${ctx.workspaceCode})` : ''}, not '${raw}'.`;
}

async function scopeProblem(ctx: IAiAgentGuardContext, toolId: string, args: Record<string, unknown>): Promise<string | undefined> {
	const outside = (what: string) => `Not run: ${what} is outside this AI Agent's change scope (${SCOPE_WORDS[ctx.scope]}).`;
	if (toolId === 'anyagent_resume_workflow_step' || toolId === 'anyagent_stop_workflow') {
		// CI-141: a workflow run is no ticket: only the runs this agent started itself
		const runId = texts(args.run_id)[0] ?? '';
		return ctx.startedWorkflowRunIds?.has(runId) || ctx.otherRunAllowed ? undefined : `Not run: this AI Agent may only continue or stop workflow runs it started itself in this run${runId ? ` (run '${runId}' was not started by it)` : ''}.`;
	}
	const wsProblem = workspaceArgProblem(ctx, args);
	if (wsProblem) {
		return wsProblem;
	}
	if (!ctx.otherWorkspaceAllowed) {
		// CI-282: also when another ID, a title, a link or `..` leads there (a link of tickets is written in both)
		const other = (await outsidePlaces(ctx, toolId, args))[0]?.named ?? (toolId === 'anyagent_manage_links' ? (await otherTicketId(ctx, toolId, args))?.ref : undefined);
		if (other !== undefined) {
			return `Not run: this AI Agent may only change tickets of its own workspace${ctx.workspaceCode ? ` (${ctx.workspaceCode})` : ''}, not '${other}'.`;
		}
	}
	if (ctx.scope !== 'workspace' && !ctx.ticketFolder) {
		return `Not run: this AI Agent runs in a workflow node, which has no ticket, so "${SCOPE_WORDS[ctx.scope]}" allows no changes (changing tickets here needs "Tickets the agent may change" set to "Whole workspace").`;
	}
	/** Tickets the call changes (by ID / path) and tickets it creates children under. */
	const changed: string[] = [];
	const parents: string[] = [];
	switch (toolId) {
		case 'anyagent_update_ticket':
		case 'anyagent_edit_workflow':
		case 'anyagent_manage_attachments':
		case 'anyagent_operate_ticket_table':
		case EDIT_COMPONENTS_TOOL:
		case 'anyagent_delete_ticket':
		case 'anyagent_run_ticket':
			changed.push(...texts(args.ticket_id));
			break;
		case 'anyagent_execute_workflow': {
			const folder = workflowFolderOf(args.workflow_uri);
			if (!folder) {
				return undefined; // the tool itself reports a bad workflow_uri
			}
			if (ctx.scope === 'workspace' && ctx.otherWorkspaceAllowed && ctx.workspaceFolder && !(await isReallyInside(ctx, folder, ctx.workspaceFolder))) {
				return undefined; // CI-282: the user allowed this one call
			}
			const root = ctx.scope === 'workspace' ? ctx.workspaceFolder : (ctx.scope === 'children' ? ctx.ticketFolder : undefined);
			if (ctx.scope === 'workspace' && !root) {
				return undefined;
			}
			return root && await isReallyInside(ctx, folder, root) ? undefined : outside(`running the workflow '${lastSegment(folder)}'`);
		}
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
			const target = texts(args.target_path)[0] || '';
			if (ctx.scope === 'workspace') {
				return undefined;
			}
			const folder = target.startsWith('/') ? target : (ctx.workspaceFolder ? `${ctx.workspaceFolder.replace(/[/\\]+$/, '')}/${target}` : target);
			if (ctx.scope === 'ticket' || !ctx.ticketFolder || !(await isReallyInside(ctx, folder, ctx.ticketFolder))) {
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
		const ok = await isReallyInside(ctx, folder, own) && (ctx.scope !== 'ticket' || await isReallyInside(ctx, own, folder));
		if (!ok) {
			return outside(`${toolId === 'anyagent_run_ticket' ? 'running' : toolId === 'anyagent_delete_ticket' ? 'deleting' : 'changing'} ${lastSegment(ref)}`);
		}
	}
	for (const ref of parents) {
		if (ctx.scope === 'ticket') {
			return outside(toolId === 'anyagent_move_ticket' ? `moving a ticket under ${lastSegment(ref) || 'the workspace root'}` : 'creating a new ticket');
		}
		const folder = ref === '/' ? undefined : await ctx.resolveTicketFolder(ref);
		if (ref === '/' || (folder && !(await isReallyInside(ctx, folder, own)))) {
			return outside(ref === '/' ? 'the workspace root' : `putting a ticket under ${lastSegment(ref)}`);
		}
	}
	return undefined;
}

/** A card key for people: "<ticket folder>#<card>" -> "<ticket ID>#<card>". */
export function shortCardKey(key: string): string {
	const i = key.indexOf('#');
	if (i < 0) {
		return key;
	}
	const head = key.slice(0, i);
	return `${head.split(/[/\\]/).filter(Boolean).pop() ?? head}${key.slice(i)}`;
}

/** CI-140: at most this many AI Agent cards may run inside each other (an agent's ticket may run one more agent). */
export const MAX_AI_AGENT_NESTING = 2;

/**
 * The error that stops an AI Agent card from starting: the same card already running, or more than
 * {@link MAX_AI_AGENT_NESTING} AI Agent cards inside each other. `running` = keys of the cards running now.
 */
export function aiAgentStartProblem(cardKey: string, running: ReadonlySet<string>, agentFramesOnChain: readonly string[]): string | undefined {
	if (agentFramesOnChain.includes(cardKey)) {
		// CI-141: a ticket or workflow it started (directly or further down) would start this same card again
		return `This AI Agent would start itself again (it is already on the call chain): ${[...agentFramesOnChain, cardKey].map(shortCardKey).join(' -> ')}. The run was stopped.`;
	}
	if (running.has(cardKey)) {
		return 'This AI Agent card is already running. Wait for it to finish (or stop it) before starting it again.';
	}
	if (agentFramesOnChain.length >= MAX_AI_AGENT_NESTING) {
		return `AI Agent cards nest too deep (more than ${MAX_AI_AGENT_NESTING} inside each other): ${[...agentFramesOnChain, cardKey].map(shortCardKey).join(' -> ')}. The run was stopped.`;
	}
	return undefined;
}

/** CI-202 (ANYAG-0873): what one refused call needs to run: a permission, or the change scope "Whole workspace". */
export type GuardGrant = { readonly kind: 'permission'; readonly permission: AiAgentPermissionId } | { readonly kind: 'scope' }
	/** CI-203: this one call may work in another workspace / continue or stop a workflow run the agent did not start. */
	| { readonly kind: 'otherWorkspace' } | { readonly kind: 'otherRun' };

/**
 * CI-202: the smallest single grant that lets a call the guard refused run (the permission the call itself needs, judged
 * with its arguments, e.g. "Change templates" for an existing template), or undefined when none does (running itself
 * again, deleting its own ticket ...: never asked for).
 */
export async function smallestGuardGrant(ctx: IAiAgentGuardContext, toolId: string, args: Record<string, unknown>): Promise<GuardGrant | undefined> {
	const candidates: AiAgentPermissionId[] = [];
	for (const id of [...permissionsOfTool(toolId).map(p => p.id), 'workspaces.read', 'templates.create', 'templates.change'] as AiAgentPermissionId[]) {
		if (!ctx.permissions.includes(id) && !candidates.includes(id)) {
			candidates.push(id);
		}
	}
	for (const permission of candidates) {
		if (!(await checkAiAgentToolCall({ ...ctx, permissions: [...ctx.permissions, permission] }, toolId, args))) {
			return { kind: 'permission', permission };
		}
	}
	if (ctx.scope !== 'workspace' && !(await checkAiAgentToolCall({ ...ctx, scope: 'workspace' }, toolId, args))) {
		return { kind: 'scope' };
	}
	return undefined;
}

/** CI-202: the context with a grant (for one call, or for the rest of the run after Always allow). */
export function withGuardGrant<T extends IAiAgentGuardContext>(ctx: T, g: GuardGrant): T {
	switch (g.kind) {
		case 'scope': return { ...ctx, scope: 'workspace' };
		case 'otherWorkspace': return { ...ctx, otherWorkspaceAllowed: true };
		case 'otherRun': return { ...ctx, otherRunAllowed: true };
		default: return { ...ctx, permissions: [...new Set([...ctx.permissions, g.permission])] };
	}
}

/**
 * CI-203 (ANYAG-0879, B4): the grants (at most 3, the fewest that do) that let a refused call run, each asked one by
 * one: a permission, the change scope "Whole workspace", this call in another workspace, this call on a workflow run
 * the agent did not start. Undefined when nothing does (running itself again, deleting its own ticket ...: never asked).
 */
export async function guardGrantsNeeded(ctx: IAiAgentGuardContext, toolId: string, args: Record<string, unknown>): Promise<GuardGrant[] | undefined> {
	ctx = remembering(ctx);
	const candidates: GuardGrant[] = [];
	for (const id of [...permissionsOfTool(toolId).map(p => p.id), 'workspaces.read', 'templates.create', 'templates.change'] as AiAgentPermissionId[]) {
		if (!ctx.permissions.includes(id) && !candidates.some(c => c.kind === 'permission' && c.permission === id)) {
			candidates.push({ kind: 'permission', permission: id });
		}
	}
	if (effectiveGuardScope(ctx) !== 'workspace') {
		candidates.push({ kind: 'scope' });
	}
	if (!ctx.otherWorkspaceAllowed) {
		candidates.push({ kind: 'otherWorkspace' });
	}
	if (!ctx.otherRunAllowed && (toolId === 'anyagent_resume_workflow_step' || toolId === 'anyagent_stop_workflow')) {
		candidates.push({ kind: 'otherRun' });
	}
	const passes = async (set: GuardGrant[]) => !(await checkAiAgentToolCall(set.reduce((c, g) => withGuardGrant(c, g), ctx), toolId, args));
	for (const c of candidates) {
		if (await passes([c])) {
			return [c];
		}
	}
	for (let i = 0; i < candidates.length; i++) {
		for (let j = i + 1; j < candidates.length; j++) {
			if (await passes([candidates[i], candidates[j]])) {
				return [candidates[i], candidates[j]];
			}
		}
	}
	for (let i = 0; i < candidates.length; i++) {
		for (let j = i + 1; j < candidates.length; j++) {
			for (let k = j + 1; k < candidates.length; k++) {
				if (await passes([candidates[i], candidates[j], candidates[k]])) {
					return [candidates[i], candidates[j], candidates[k]];
				}
			}
		}
	}
	return undefined;
}

/** The same context, each look-up made once (one call is judged many times with other grants). */
function remembering(ctx: IAiAgentGuardContext): IAiAgentGuardContext {
	const once = <T>(f: (...a: string[]) => Promise<T>) => {
		const known = new Map<string, Promise<T>>();
		return (...a: string[]) => { const k = a.join('\u0000'); const v = known.get(k) ?? f(...a); known.set(k, v); return v; };
	};
	return {
		...ctx, resolveTicketFolder: once(ref => ctx.resolveTicketFolder(ref)),
		...(ctx.realpath ? { realpath: once(p => ctx.realpath!(p)) } : {}),
		...(ctx.protectedPlace ? { protectedPlace: once((p, access) => ctx.protectedPlace!(p, access as 'read' | 'change')) } : {}),
		...(ctx.workspaceFolderOf ? { workspaceFolderOf: once(c => ctx.workspaceFolderOf!(c)) } : {})
	};
}
