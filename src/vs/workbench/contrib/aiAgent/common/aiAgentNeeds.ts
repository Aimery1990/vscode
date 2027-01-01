/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { userAllowsPermission } from './userSaid.js';
import { AI_AGENT_SCOPE_LABELS, AiAgentScope, IAiAgentToolGrant, normalizeToolGrants } from './aiAgentConfig.js';
import { AI_AGENT_PERMISSIONS, AiAgentPermissionId, DEFAULT_AI_AGENT_PERMISSIONS, normalizePermissions, permissionById, PERSON_ONLY_PERMISSIONS } from './aiAgentToolGroups.js';

/*
 * CI-167 (ANYAG-0744): what an AI Agent card's goal and rules ask it to do, compared with what its ticked permissions
 * (agentTools) and its change scope (agentScope) allow. Used by
 * - anyagent_edit_workflow / anyagent_get_workflow (a warning per card, with the exact fix),
 * - the card's settings form (the same warning on the card, as a hint: CI-195, the text may only describe a feature).
 * CI-195 (ANYAG-0855): a run is never failed from this reading of the text (a goal that described a feature with "make
 * a ticket" in it failed a correct run); the run fails only when the agent calls report_goal_not_reached, a limit or
 * error stops it, or its JSON answer does not match.
 *
 * CI-196 (ANYAG-0856): the permissions the goal needs are judged BY MEANING (permissionHint.ts: one short model call,
 * cached by the text); the word lists that guessed them from goal words were removed. What is still read from the text
 * is structural only: card type names written as if they were tools (create_tickets, RUN_TICKETS, http_request ...).
 */

export interface IAiAgentNeed {
	readonly permission: AiAgentPermissionId;
	/** The words of the goal / rules that ask for it (shortened). */
	readonly because: string;
	/** The sentence is conditional (if / when / unless ...): it may be right not to do it. */
	readonly conditional?: boolean;
}

export interface IAiAgentCardNameUse {
	/** The name as written, e.g. "RUN_TICKETS". */
	readonly name: string;
	/** What to use instead, in plain words. */
	readonly instead: string;
	/** The permission of the tool that does it, when an AI Agent can do it with a tool. */
	readonly permission?: AiAgentPermissionId;
}

export interface IAiAgentPermissionProblem {
	/** Permissions the goal / rules need that are not ticked, in grid order. */
	readonly missing: readonly AiAgentPermissionId[];
	readonly needs: readonly IAiAgentNeed[];
	readonly cardNames: readonly IAiAgentCardNameUse[];
	/** The change scope it needs (a workflow node has no ticket: only "workspace" allows ticket changes). */
	readonly scopeFix?: AiAgentScope;
	/** The full agentTools list to set (ticked + missing). */
	readonly fixTools: readonly AiAgentPermissionId[];
	/** One plain paragraph (English) for the AI (tool results): names, the exact JSON fix. Not shown on the card. */
	readonly message: string;
	/** UI-150: the same problem for people (the warning on the card): no JSON, no tool names. */
	readonly ui: IAiAgentPermissionWarningText;
	/** The settings to give update_card ({agentTools, agentScope?}). */
	readonly fixSettings: { readonly agentTools: readonly AiAgentPermissionId[]; readonly agentScope?: AiAgentScope };
}

/**
 * UI-150 (ANYAG-0746): the warning on the AI Agent card, for people: a short title, what is wrong (one sentence per
 * line), the numbered steps to fix it, an optional tip and the label of the one-click fix button. Plain English, no JSON,
 * no tool names.
 */
export interface IAiAgentPermissionWarningText {
	readonly title: string;
	/** What is wrong, one sentence per item. */
	readonly problems: readonly string[];
	/** "How to fix:" steps, in order. */
	readonly steps: readonly string[];
	readonly tip?: string;
	/** The one-click fix ("Tick the missing permissions" ...); undefined when only the text must change. */
	readonly fixButton?: string;
}

function shorten(text: string, max = 90): string {
	const t = text.replace(/\s+/g, ' ').trim();
	return t.length > max ? `${t.slice(0, max - 3)}...` : t;
}

/** Card type names (and Python helpers) that are not tools of an AI Agent, and what to use instead. */
const CARD_NAMES: readonly { readonly re: RegExp; readonly instead: string; readonly permission?: AiAgentPermissionId }[] = [
	{ re: /\bcreate_tickets\b/, instead: 'create_tickets is the Create Tickets card, not a tool: the AI Agent creates a ticket with the tool anyagent_create_ticket or CREATE_TICKETS ("Create tickets" permission), or put a Create Tickets card in the node instead of the AI Agent', permission: 'tickets.create' },
	{ re: /\b(?:run_tickets|RUN_TICKETS)\b/, instead: 'RUN_TICKETS / run_tickets is the Run Tickets card, not a tool: the AI Agent runs a ticket with the tool anyagent_run_ticket ("Run tickets and workflows" permission), or put a Run Tickets card in the node', permission: 'tickets.run' },
	{ re: /\bget_outputs\b/, instead: 'get_outputs is the Get Outputs card: the AI Agent reads outputs with the tool GET_OUTPUTS ("Read tickets" permission)', permission: 'tickets.read' },
	{ re: /\bhttp_request\b/, instead: 'http_request is the HTTP Request card: an AI Agent cannot call web addresses; put an HTTP Request card in the node' },
	{ re: /\bsub_workflow\b/, instead: 'sub_workflow is the Call Sub-Workflow card: put that card in the node, or let the AI Agent run the workflow with anyagent_execute_workflow ("Run tickets and workflows" permission)', permission: 'tickets.run' },
	{ re: /\bbutton_group\b/, instead: 'button_group is the Action Buttons card: an AI Agent cannot wait for a person; put an Action Buttons card in the node' },
	{ re: /\bDISPLAY\s*\(/, instead: 'DISPLAY is a Python helper of the Python card, not a tool: the AI Agent\'s answer is shown on its card' }
];

/** UI-150: card names in plain words (what the name is, and what to do instead). */
const CARD_NAMES_PLAIN: Readonly<Record<string, { readonly card: string; readonly instead: string }>> = {
	create_tickets: { card: 'the Create Tickets card', instead: 'let the agent create the ticket itself ("Create tickets"), or put a Create Tickets card in the step instead' },
	run_tickets: { card: 'the Run Tickets card', instead: 'let the agent run the ticket itself ("Run tickets and workflows"), or put a Run Tickets card in the step instead' },
	get_outputs: { card: 'the Get Outputs card', instead: 'the agent reads outputs itself with "Read tickets"' },
	http_request: { card: 'the HTTP Request card', instead: 'an agent cannot call web addresses: put an HTTP Request card in the step instead' },
	sub_workflow: { card: 'the Call Sub-Workflow card', instead: 'put a Call Sub-Workflow card in the step, or let the agent run the workflow ("Run tickets and workflows")' },
	button_group: { card: 'the Action Buttons card', instead: 'an agent cannot wait for a person: put an Action Buttons card in the step instead' },
	display: { card: 'a helper of the Python card', instead: 'the agent\'s answer is shown on its card, nothing else is needed' }
};

/** UI-150: what a permission lets the agent do, as words after "asks it to". */
const PERMISSION_VERBS: Readonly<Record<AiAgentPermissionId, string>> = {
	'tickets.read': 'read tickets', 'tickets.create': 'create tickets', 'tickets.change': 'change tickets', 'tickets.delete': 'delete tickets',
	'tickets.run': 'run tickets or workflows', 'templates.read': 'read templates', 'templates.create': 'create templates', 'templates.change': 'change templates',
	'templates.delete': 'delete templates', 'workspaces.read': 'use other workspaces', 'workspaces.add': 'add workspaces',
	// CI-188
	'files.read': 'read files', 'files.create': 'create files', 'files.change': 'change files', 'files.delete': 'delete files', 'commands.run': 'run commands',
	// CI-189
	'memory.read': 'read memory', 'memory.change': 'change memory', 'components.run': 'run components', 'ssh.run': 'run commands on remote computers (SSH)', 'web.request': 'send web requests',
	// CI-310
	'mcp.use': 'use MCP tools',
	// CI-322
	'web.use': 'use web pages'
};

/** "a", "a and b", "a, b and c". */
function listWords(items: readonly string[]): string {
	return items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/** CI-167: card type names (and Python helpers) written in the goal / rules as if the AI Agent could call them. */
export function aiAgentCardNameUses(goal: string | undefined, instructions?: string): IAiAgentCardNameUse[] {
	const text = `${goal ?? ''}\n${instructions ?? ''}`;
	const out: IAiAgentCardNameUse[] = [];
	for (const c of CARD_NAMES) {
		const m = c.re.exec(text);
		if (m) {
			out.push({ name: m[0].replace(/\s*\($/, ''), instead: c.instead, ...(c.permission ? { permission: c.permission } : {}) });
		}
	}
	return out;
}

function ticked(tools: unknown): AiAgentPermissionId[] {
	return tools === undefined || tools === null ? [...DEFAULT_AI_AGENT_PERMISSIONS] : normalizePermissions(tools);
}

function has(tools: readonly AiAgentPermissionId[], need: AiAgentPermissionId): boolean {
	if (need === 'templates.create' || need === 'templates.change') {
		// anyagent_generate_custom_module: either one lets it write templates (the run checks which one a call needs)
		return tools.includes(need) || (need === 'templates.create' && tools.includes('templates.change'));
	}
	return tools.includes(need);
}

/** CI-196: the permissions the goal needs, as judged by meaning (permissionHint.ts), with the model's reason. */
export interface IAiAgentNeedsHint {
	readonly needs: readonly IAiAgentNeed[];
	readonly reason?: string;
	readonly model?: string;
}

export interface IAiAgentPermissionInput {
	readonly agentGoal?: unknown;
	readonly agentInstructions?: unknown;
	readonly agentTools?: unknown;
	readonly agentScope?: unknown;
}

/**
 * CI-167: the problem of an AI Agent card whose goal / rules need permissions it does not have (or card names used as
 * tools), with the exact fix; undefined when there is none. `inWorkflowNode`: the card is in a workflow node (it has no
 * ticket, so a ticket change needs agentScope "workspace").
 */
export function aiAgentPermissionProblem(card: IAiAgentPermissionInput, inWorkflowNode: boolean, cardTitle = 'AI Agent', nodeId?: string, hint?: IAiAgentNeedsHint): IAiAgentPermissionProblem | undefined {
	const goal = typeof card.agentGoal === 'string' ? card.agentGoal : '';
	const rules = typeof card.agentInstructions === 'string' ? card.agentInstructions : '';
	if (!goal.trim() && !rules.trim()) {
		return undefined;
	}
	const tools = ticked(card.agentTools);
	// CI-171: in a workflow node a card without agentScope works on the whole workspace (ticketWorkflowRuntime.ts);
	// CI-203 (B3): in a node it always does (there is no ticket of its own), so no scope warning there
	const scope = (inWorkflowNode ? 'workspace' : typeof card.agentScope === 'string' && ['ticket', 'children', 'workspace'].includes(card.agentScope) ? card.agentScope : 'children') as AiAgentScope;
	// CI-196: what the goal needs comes from the check by meaning (none when it was not checked yet)
	const needs = hint?.needs ?? [];
	const cardNames = aiAgentCardNameUses(goal, rules).filter(c => !c.permission || !has(tools, c.permission));
	const missingSet = new Set<AiAgentPermissionId>(needs.filter(n => !has(tools, n.permission)).map(n => n.permission));
	for (const c of cardNames) {
		if (c.permission && !has(tools, c.permission)) {
			missingSet.add(c.permission);
		}
	}
	const order = AI_AGENT_PERMISSIONS.map(p => p.id);
	const missing = [...missingSet].sort((a, b) => order.indexOf(a) - order.indexOf(b));
	const fixTools = order.filter(id => tools.includes(id) || missingSet.has(id));
	const ticketChange = fixTools.some(id => permissionById(id)?.scoped);
	const scopeFix: AiAgentScope | undefined = inWorkflowNode && ticketChange && scope !== 'workspace' ? 'workspace' : undefined;
	if (missing.length === 0 && cardNames.length === 0 && !scopeFix) {
		return undefined;
	}
	const parts: string[] = [];
	if (missing.length > 0) {
		const why = missing.map(id => {
			const need = needs.find(n => n.permission === id);
			return `"${permissionById(id)?.label ?? id}"${need?.because ? ` (the text says "${need.because}")` : ''}`;
		});
		// CI-195: a guess from the words (the text may only describe a feature): say "may need", never "fails"
		parts.push(`AI Agent card '${cardTitle}' may need ${why.join(', ')}, which ${missing.length === 1 ? 'is' : 'are'} not ticked: if the agent itself must do that, it does not get the tools for it. If the text only describes it, ignore this.`);
	}
	for (const c of cardNames) {
		parts.push(`'${cardTitle}' names ${c.name} as if it were a tool: ${c.instead}.`);
	}
	if (scopeFix) {
		parts.push(`In a workflow node the agent has no ticket of its own, so "Tickets the agent may change" must be "Whole workspace" (agentScope "workspace"); now it is "${scope}", which allows no ticket changes.`);
	}
	const fixSettings = { agentTools: fixTools, ...(scopeFix ? { agentScope: scopeFix } : {}) };
	const ui = permissionWarningText(needs, missing, cardNames, scopeFix, scope, hint);
	const highRisk = missing.filter(id => !isLowRiskPermission(id));
	// CI-169: a high-risk permission is ticked only by a person (the button on the card) or when the user allowed it in the chat
	const askFirst = highRisk.filter(id => ASK_USER_FIRST_PERMISSIONS.includes(id));
	const highRiskNote = highRisk.length > 0
		? ` ${listWords(highRisk.map(id => `"${permissionById(id)?.label ?? id}"`))} ${highRisk.length === 1 ? 'is' : 'are'} high-risk: the AI never ticks ${highRisk.length === 1 ? 'it' : 'them'} on its own.${askFirst.length > 0 ? ` For ${listWords(askFirst.map(id => `"${permissionById(id)?.label ?? id}"`))}: STOP and ask the user in the chat whether the card may do that; when they confirm, go on right away with the update_card below plus "user_said" (their words).` : ''} Otherwise explain to the user why the card needs ${highRisk.length === 1 ? 'it' : 'them'} and ask them to press "${ui.fixButton ?? 'Tick the missing permissions'}" on the card, or to allow it in the chat; only when the user allowed it in this chat, add "user_said" (their words) to the update_card below.`
		: '';
	const how = nodeId !== undefined
		? `${highRiskNote ? `${highRiskNote.trim()} ` : ''}Fix: anyagent_edit_workflow update_card ${JSON.stringify({ node: nodeId, card: cardTitle, settings: fixSettings })}`
		: `Fix: tick ${fixTools.map(id => `"${permissionById(id)?.label ?? id}"`).join(', ')} under "Tools the agent may use"${scopeFix ? ' and set "Tickets the agent may change" to "Whole workspace"' : ''} (settings ${JSON.stringify(fixSettings)})`;
	parts.push(`${how}${missing.includes('tickets.create') ? '. To make a document ticket from a template, a Create Tickets card (type create_tickets: wfTicketType = the template id, wfTicketTitle, wfTicketParams = its Inputs) is simpler and more reliable than an AI Agent; an AI Prompt card before it can write the text' : ''}.`);
	return { missing, needs, cardNames, scopeFix, fixTools, fixSettings, message: parts.join(' '), ui };
}

const SCOPE_WORDS = AI_AGENT_SCOPE_LABELS;

/** UI-150: the people-facing text of the warning (see IAiAgentPermissionWarningText). */
function permissionWarningText(needs: readonly IAiAgentNeed[], missing: readonly AiAgentPermissionId[], cardNames: readonly IAiAgentCardNameUse[], scopeFix: AiAgentScope | undefined, scope: AiAgentScope, hint: IAiAgentNeedsHint | undefined): IAiAgentPermissionWarningText {
	const problems: string[] = [];
	const steps: string[] = [];
	if (missing.length > 0) {
		// CI-196: judged by meaning; the model's reason is shown with the model that judged it
		const labels = missing.map(id => `"${permissionById(id)?.label ?? id}"`);
		const quote = missing.map(id => needs.find(n => n.permission === id)?.because).find(Boolean);
		problems.push(`The goal may need the agent to ${listWords(missing.map(id => PERMISSION_VERBS[id] ?? id))}${quote ? ` ("${quote}")` : ''}, but ${listWords(labels)} ${missing.length === 1 ? 'is' : 'are'} not ticked.`);
		if (hint?.reason) {
			problems.push(`Why${hint.model ? ` (checked by ${hint.model})` : ''}: ${hint.reason}`);
		}
		steps.push(`If the agent itself must do that, tick ${listWords(labels)} under "Tools the agent may use". If the text only describes it, ignore this hint.`);
	}
	if (scopeFix) {
		problems.push(`In a workflow step the agent has no ticket of its own, so it can change tickets only when "Tickets the agent may change" is "${SCOPE_WORDS[scopeFix]}". Now it is "${SCOPE_WORDS[scope]}".`);
		steps.push(`Set "Tickets the agent may change" to "${SCOPE_WORDS[scopeFix]}".`);
	}
	for (const c of cardNames) {
		const plain = CARD_NAMES_PLAIN[c.name.toLowerCase()] ?? { card: 'a card', instead: c.instead };
		problems.push(`The text names ${c.name}, which is ${plain.card}, not something the agent can use.`);
		steps.push(`Change the text that names ${c.name}: ${plain.instead}.`);
	}
	const title = missing.length > 1 ? 'This agent may need more permissions'
		: missing.length === 1 ? 'This agent may need a permission'
			: scopeFix ? 'This agent cannot change tickets here'
				: 'The goal names a card as if it were a tool';
	const fixButton = missing.length > 0 && scopeFix ? 'Tick the missing permissions and set Whole workspace'
		: missing.length > 0 ? 'Tick the missing permissions'
			: scopeFix ? 'Set Whole workspace' : undefined;
	const tip = missing.includes('tickets.create') ? 'Tip: to make a document ticket from a template, a Create Tickets card is simpler than an AI Agent. An AI Prompt card before it can write the text.' : undefined;
	return { title, problems, steps, ...(tip ? { tip } : {}), ...(fixButton ? { fixButton } : {}) };
}

// ---------------------------------------------------------------------------------------------------------------------
// CI-169 (ANYAG-0751): the AI that builds a workflow ticks the low-risk permissions a card needs itself
// ---------------------------------------------------------------------------------------------------------------------

/**
 * Low-risk permissions: reading, creating, changing and (CI-171, a default now) running tickets; reading, creating and
 * changing templates; reading memory (CI-197, a default now); reading files (CI-202, a default now). anyagent_edit_workflow ticks them on an AI Agent card when its goal / rules need them (and sets
 * "Whole workspace" in a workflow node). The others (deleting tickets or templates, other workspaces, adding
 * workspaces) are high-risk: ticked only with the user's own words from the chat (user_said).
 */
export const LOW_RISK_AI_AGENT_PERMISSIONS: readonly AiAgentPermissionId[] = ['tickets.read', 'tickets.create', 'tickets.change', 'tickets.run', 'templates.read', 'templates.create', 'templates.change', 'memory.read', 'files.read'];

/** CI-171: without the user's words the builder STOPS and asks the user in the chat before it goes on. */
export const ASK_USER_FIRST_PERMISSIONS: readonly AiAgentPermissionId[] = ['workspaces.read', 'workspaces.add'];

export function isLowRiskPermission(id: AiAgentPermissionId): boolean {
	return LOW_RISK_AI_AGENT_PERMISSIONS.includes(id);
}

/**
 * CI-310, CI-322: an AI writes the settings of a card (a template, a ticket) without a permission request: "Use MCP
 * tools" and "Use web pages" that were not ticked before are refused. The error for the AI, or undefined.
 */
export function personTickByAi(given: unknown, before: unknown): string | undefined {
	const has = (v: unknown, id: AiAgentPermissionId): boolean => {
		if (typeof v === 'string' && v.trim().startsWith('{')) {
			try { return has(JSON.parse(v), id); } catch { return false; }
		}
		return !!v && typeof v === 'object' && normalizePermissions((v as Record<string, unknown>).agentTools).includes(id);
	};
	if (has(given, 'web.use') && !has(before, 'web.use')) {
		return 'Leave out of agentTools what is for web pages: only the user ticks "Use web pages", on the card. Without it the card asks the user when it needs a web page.';
	}
	return has(given, 'mcp.use') && !has(before, 'mcp.use') ? 'Leave out of agentTools what is for MCP tools: only the user ticks "Use MCP tools", on the card. Without it the card asks the user when it needs an MCP tool.' : undefined;
}

/** Who the grant records name for anyagent_edit_workflow. */
export const AI_WORKFLOW_BUILDER = 'AI (workflow builder)';

export interface IAiAgentGrantItem {
	readonly permission: AiAgentPermissionId;
	/** The permission's label, e.g. "Create tickets". */
	readonly label: string;
	readonly because: string;
}

export interface IAiAgentGrantResult {
	/** Permissions ticked by this change (by the rule or by the calling AI), with why. */
	readonly granted: readonly IAiAgentGrantItem[];
	/** "workspace" when the change scope was set to Whole workspace (a workflow node, ticket changes). */
	readonly scopeSet?: AiAgentScope;
	/** High-risk permissions the card needs or the AI ticked without the user's words: not ticked. */
	readonly notGranted: readonly (IAiAgentGrantItem & { readonly reason: string; readonly askUserNow?: boolean })[];
}

export interface IAiAgentGrantOptions {
	/** The card is in a workflow node (ticket changes need agentScope "workspace"). */
	readonly inWorkflowNode: boolean;
	/** What was ticked before this change (a new card: the default). */
	readonly before: readonly AiAgentPermissionId[];
	/** What the user typed, looked up by the tool (provenUserSaid); a high-risk tick stays when it allows that permission. */
	readonly userSaid?: string;
	/**
	 * CI-203 (ANYAG-0879, D5): the user allowed the high-risk permissions of this change in a permission request (their
	 * click): the AI's high-risk ticks stay and the high-risk ones the card's text needs are ticked too.
	 */
	readonly approvedByUser?: boolean;
	readonly by?: string;
	/** ISO time of the record (tests). */
	readonly now?: string;
}

/** CI-283: what counts as the user's words (userSaid.ts). */
const EXACT_WORDS = 'a sentence the user typed, copied exactly, that allows the permission by its name; AnyAgent looks it up and asks the user when it is not there or not clear';

/** Why a high-risk permission was not ticked, and what the calling AI does now (CI-171). */
function highRiskReason(id: AiAgentPermissionId): string {
	const label = permissionById(id)?.label ?? id;
	if (id === 'mcp.use') {
		return `"${label}" is ticked only by the user, on the card. Without it the card asks the user when it needs an MCP tool.`;
	}
	if (id === 'web.use') {
		return `"${label}" is ticked only by the user, on the card. Without it the card asks the user when it needs a web page.`;
	}
	return ASK_USER_FIRST_PERMISSIONS.includes(id)
		? `"${label}" is high-risk and the user has not allowed it in this chat: STOP and ask the user in the chat whether this card may ${PERMISSION_VERBS[id]}. When they confirm, go on right away: update_card with this permission and "user_said" (${EXACT_WORDS}).`
		: `"${label}" is high-risk: the AI ticks it only when the user allowed it in this chat (then give "user_said": ${EXACT_WORDS}). Otherwise explain to the user why the card needs it and ask them to press the button on the card, or to allow it in the chat (then call update_card again with "user_said").`;
}

/** What the goal ("the goal says ...") or the rules ask for this permission, as the "because" of a grant. */
function needReason(needs: readonly IAiAgentNeed[], permission: AiAgentPermissionId): string | undefined {
	const need = needs.find(n => n.permission === permission);
	return need ? (need.because ? `the goal says "${need.because}"` : 'the goal needs it') : undefined;
}

/**
 * CI-169: called by anyagent_edit_workflow after an AI Agent card was added or its goal / rules / permissions changed
 * (`card` is the stored card and is changed in place):
 * 1. low-risk permissions its goal / rules need that are not ticked are ticked;
 * 2. high-risk permissions the calling AI ticked in this change stay only when `userSaid` (what the user typed) allows them, else they
 *    are unticked again and listed in notGranted; high-risk permissions the text needs are never ticked (notGranted:
 *    the card keeps its warning and the one-click button for a person);
 * 3. in a workflow node, a card that may now change tickets gets agentScope "workspace";
 * 4. every permission ticked by this change (beyond what was ticked before) is recorded in agentToolsGrantedBy with
 *    who and why; records of permissions that are no longer ticked are removed.
 */
export function grantAiAgentPermissions(card: Record<string, unknown>, options: IAiAgentGrantOptions): IAiAgentGrantResult {
	const goal = typeof card.agentGoal === 'string' ? card.agentGoal : '';
	const rules = typeof card.agentInstructions === 'string' ? card.agentInstructions : '';
	const order = AI_AGENT_PERMISSIONS.map(p => p.id);
	const tools = new Set<AiAgentPermissionId>(ticked(card.agentTools));
	const before = new Set<AiAgentPermissionId>(options.before);
	const userSaid = (options.userSaid ?? '').replace(/\s+/g, ' ').trim();
	const youSaid = userSaid ? `you said "${shorten(userSaid, 160)}"` : '';
	// CI-283: the words count only for a permission they allow by its name; the user's click in the request for the rest
	// CI-310, CI-322: these are never ticked by an AI (the tools refuse it before anything is asked: personTickByAi)
	const allowedHow = (id: AiAgentPermissionId) => PERSON_ONLY_PERMISSIONS.includes(id) ? '' : userSaid && userAllowsPermission(userSaid, id) ? youSaid : options.approvedByUser ? 'you allowed it in the permission request' : '';
	// CI-196: no permission is guessed from goal words any more; only card type names written as tools (structural)
	const needs: readonly IAiAgentNeed[] = [];
	const cardNameNeeds = aiAgentCardNameUses(goal, rules).filter(c => c.permission);
	const reasonFor = (id: AiAgentPermissionId) => needReason(needs, id)
		?? (cardNameNeeds.find(c => c.permission === id) ? `the text names ${cardNameNeeds.find(c => c.permission === id)!.name}` : undefined);
	const label = (id: AiAgentPermissionId) => permissionById(id)?.label ?? id;
	const notGranted: (IAiAgentGrantItem & { reason: string; askUserNow?: boolean })[] = [];
	// 2. high-risk ticked by the calling AI in this change
	for (const id of [...tools]) {
		if (!before.has(id) && !isLowRiskPermission(id) && !allowedHow(id)) {
			tools.delete(id);
			notGranted.push({ permission: id, label: label(id), because: reasonFor(id) ?? 'the AI ticked it', reason: highRiskReason(id), ...(ASK_USER_FIRST_PERMISSIONS.includes(id) ? { askUserNow: true } : {}) });
		}
	}
	// 1. low-risk needs
	const auto = new Set<AiAgentPermissionId>();
	for (const id of [...needs.map(n => n.permission), ...cardNameNeeds.map(c => c.permission!)]) {
		if (has([...tools], id)) {
			continue;
		}
		if (isLowRiskPermission(id) || options.approvedByUser) {
			tools.add(id);
			auto.add(id);
		} else if (!notGranted.some(n => n.permission === id)) {
			notGranted.push({ permission: id, label: label(id), because: reasonFor(id) ?? '', reason: highRiskReason(id), ...(ASK_USER_FIRST_PERMISSIONS.includes(id) ? { askUserNow: true } : {}) });
		}
	}
	const now = order.filter(id => tools.has(id));
	const changedTools = now.length !== ticked(card.agentTools).length || now.some(id => !ticked(card.agentTools).includes(id));
	if (changedTools || (card.agentTools === undefined && auto.size > 0)) {
		card.agentTools = now;
	}
	// 3. scope (CI-171: in a node a card without agentScope already works on the whole workspace)
	let scopeSet: AiAgentScope | undefined;
	const scope = typeof card.agentScope === 'string' ? card.agentScope : options.inWorkflowNode ? 'workspace' : 'children';
	if (options.inWorkflowNode && now.some(id => permissionById(id)?.scoped) && scope !== 'workspace') {
		card.agentScope = 'workspace';
		scopeSet = 'workspace';
	}
	// 4. the records
	const at = options.now ?? new Date().toISOString();
	const by = options.by ?? AI_WORKFLOW_BUILDER;
	const granted: IAiAgentGrantItem[] = [];
	const records: IAiAgentToolGrant[] = normalizeToolGrants(card.agentToolsGrantedBy).filter(g => tools.has(g.permission));
	for (const id of now) {
		if (before.has(id)) {
			continue;
		}
		const because = (isLowRiskPermission(id) ? reasonFor(id) : undefined) ?? (allowedHow(id) || (isLowRiskPermission(id) ? youSaid : '') || reasonFor(id) || AI_GAVE_NO_REASON);
		granted.push({ permission: id, label: label(id), because });
		const i = records.findIndex(g => g.permission === id);
		const record: IAiAgentToolGrant = { permission: id, by, because, at };
		if (i >= 0) {
			records[i] = record;
		} else {
			records.push(record);
		}
	}
	records.sort((a, b) => order.indexOf(a.permission) - order.indexOf(b.permission));
	if (records.length > 0) {
		card.agentToolsGrantedBy = records;
	} else {
		delete card.agentToolsGrantedBy;
	}
	return { granted, ...(scopeSet ? { scopeSet } : {}), notGranted };
}

/** UI-183: one line of "where the ticks came from" (the info popup of "Tools the agent may use"). */
export interface IToolSourceLine {
	readonly kind: 'default' | 'ai' | 'card';
	readonly text: string;
	readonly permissions: readonly AiAgentPermissionId[];
	/** Who ticked them and when (an AI's ticks, local time), e.g. "by the AI in Agent Central, Dec 20, 10:00". */
	readonly detail?: string;
}

/** UI-183: who ticked a permission, for people: "AI (Agent Central)" -> "the AI in Agent Central". */
export function toolGrantByText(by: string): string {
	const b = by.trim();
	if (/workflow builder/i.test(b)) {
		return 'the AI that built this workflow';
	}
	const m = /^AI\s*\((.+)\)$/i.exec(b);
	return m ? `the AI in ${m[1].trim()}` : b || 'an AI';
}

/** UI-183: when, in local time like the rest of the UI ("Dec 20, 10:00"); the text as given when it is no time. */
export function toolGrantTimeText(at: string | undefined): string {
	if (!at) {
		return '';
	}
	const d = new Date(at);
	if (isNaN(d.getTime())) {
		return at;
	}
	const p = (n: number) => String(n).padStart(2, '0');
	const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
	return `${months[d.getMonth()]} ${d.getDate()}, ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/**
 * UI-183 (ANYAG-0899): where the ticked permissions came from, one line per source (CI-171's lines, shorter): the
 * defaults; each reason an AI gave, said once, with all the permissions it ticked for that reason ("Ticked by an AI
 * because you said "...": Change tickets, Create files"); then the ones ticked on this card. Only ticked permissions.
 */
export function describeToolSources(ticked: readonly AiAgentPermissionId[], grants: unknown, labelOf: (id: AiAgentPermissionId) => string = id => permissionById(id)?.label ?? id): IToolSourceLine[] {
	const active = activeToolGrants(grants, ticked);
	const lines: IToolSourceLine[] = [];
	const defaults = DEFAULT_AI_AGENT_PERMISSIONS.filter(id => ticked.includes(id) && !active.some(g => g.permission === id));
	if (defaults.length) {
		lines.push({ kind: 'default', text: `Ticked by default: ${defaults.map(labelOf).join(', ')}`, permissions: defaults });
	}
	const groups = new Map<string, { who: string; because: string; ids: AiAgentPermissionId[]; details: Set<string> }>();
	for (const g of active) {
		const who = /workflow builder/i.test(g.by) ? 'the AI that built this workflow' : 'an AI';
		const because = g.because.trim();
		const key = `${who}\u0000${because}`;
		const group = groups.get(key) ?? { who, because, ids: [], details: new Set<string>() };
		group.ids.push(g.permission);
		// who (when the line does not say it already) and when, in local time
		const byText = toolGrantByText(g.by);
		group.details.add([byText === who ? '' : `by ${byText}`, toolGrantTimeText(g.at)].filter(Boolean).join(', '));
		groups.set(key, group);
	}
	for (const g of groups.values()) {
		const detail = [...g.details].filter(Boolean).join('; ');
		// the recorded "the AI ... ticked it (it gave no reason)" reads as "Ticked by the AI ... (it gave no reason)"
		const reason = g.because === AI_GAVE_NO_REASON ? ' (it gave no reason)' : g.because ? ` because ${g.because}` : '';
		lines.push({ kind: 'ai', text: `Ticked by ${g.who}${reason}: ${g.ids.map(labelOf).join(', ')}`, permissions: g.ids, ...(detail ? { detail } : {}) });
	}
	const others = ticked.filter(id => !defaults.includes(id) && !active.some(g => g.permission === id));
	if (others.length) {
		lines.push({ kind: 'card', text: `Ticked on this card: ${others.map(labelOf).join(', ')}`, permissions: others });
	}
	return lines;
}

/** CI-169: the reason recorded for a permission the building AI ticked without the user's words or another reason. */
export const AI_GAVE_NO_REASON = 'the AI that built this workflow ticked it (it gave no reason)';

/** CI-169: the grant records still in force (their permission is ticked), for the card. */
export function activeToolGrants(grants: unknown, tools: readonly AiAgentPermissionId[]): IAiAgentToolGrant[] {
	return normalizeToolGrants(grants).filter(g => tools.includes(g.permission));
}
