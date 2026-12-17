/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { AiAgentScope, IAiAgentToolGrant, normalizeToolGrants } from './aiAgentConfig.js';
import { AI_AGENT_PERMISSIONS, AiAgentPermissionId, DEFAULT_AI_AGENT_PERMISSIONS, normalizePermissions, permissionById, TEMPLATE_WRITE_TOOL } from './aiAgentToolGroups.js';

/*
 * CI-167 (ANYAG-0744): what an AI Agent card's goal and rules ask it to do, compared with what its ticked permissions
 * (agentTools) and its change scope (agentScope) allow. Used by
 * - anyagent_edit_workflow / anyagent_get_workflow (a warning per card, with the exact fix),
 * - the card's settings form (the same warning on the card),
 * - the card run (a goal that asks to create / change / delete / run something and no such call succeeded = the card
 *   FAILED, see goalChangeNotDone).
 *
 * How the text is read (a documented heuristic, kept deliberately narrow so that a warning is rarely wrong):
 * 1. a tool name in the text (e.g. CREATE_TICKETS, anyagent_create_ticket) needs the permission that holds the tool;
 * 2. a verb followed, within at most 5 words and without a preposition in between, by "ticket(s)" / "template(s)" /
 *    "workflow(s)" (English), or a Chinese verb followed within 12 characters by the Chinese word for ticket /
 *    template / workflow (VERBS_ZH, SUBJECT_ZH): create (create, make (not "make sure"), add, generate, write,
 *    produce ...), change (update, change, edit, modify, fill in, rename, move, link, close ...), delete (delete,
 *    remove ...) and run (run, execute, start, trigger ...). "add a comment to the ticket" is not "create a ticket" (a
 *    preposition is in between);
 * 3. a match right after a negation (not, never, don't, without, no, and the Chinese ones) does not count;
 * 4. card type names written as if they were tools (create_tickets, run_tickets / RUN_TICKETS, http_request,
 *    sub_workflow, button_group, ...) are reported: an AI Agent cannot use cards.
 * A conditional sentence ("if needed, create a ticket") still needs the permission (warning), but does not fail a run
 * that did not do it (goalChangeNotDone).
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

const SUBJECT = {
	tickets: String.raw`(?:tickets?|issues?)`,
	templates: String.raw`(?:templates?)`,
	workflows: String.raw`(?:workflows?|sub-workflows?)`
};
const SUBJECT_ZH = {
	tickets: '(?:\u5de5\u5355)',
	templates: '(?:\u6a21\u677f)',
	workflows: '(?:\u5de5\u4f5c\u6d41|\u6d41\u7a0b)'
};
const VERBS = {
	create: String.raw`(?:create|creates|creating|(?:make|makes|making)(?!\s+sure)|add|adds|adding|generate|generates|generating|write|writes|writing|produce|produces)`,
	change: String.raw`(?:update|updates|updating|change|changes|changing|edit|edits|editing|modify|modifies|modifying|fill in|fill out|rename|renames|move|moves|link|links|close|closes|mark|marks|set the status of)`,
	delete: String.raw`(?:delete|deletes|deleting|remove|removes|removing|archive|archives)`,
	run: String.raw`(?:run|runs|running|execute|executes|executing|start|starts|starting|trigger|triggers|launch|launches)`
};
const VERBS_ZH = {
	create: '(?:\u521b\u5efa|\u65b0\u5efa|\u751f\u6210|\u5efa\u7acb|\u65b0\u589e|\u5efa\u4e00\u4e2a|\u5efa\u4e2a|\u5f00\u4e00\u4e2a|\u5199\u4e00\u4e2a|\u5199\u4e00\u4efd)',
	change: '(?:\u4fee\u6539|\u66f4\u65b0|\u7f16\u8f91|\u586b\u5199|\u6539\u52a8|\u79fb\u52a8|\u5173\u95ed)',
	delete: '(?:\u5220\u9664|\u79fb\u9664|\u5220\u6389)',
	run: '(?:\u8fd0\u884c|\u6267\u884c|\u542f\u52a8|\u89e6\u53d1)'
};
/** Up to 5 words between the verb and the noun, none of them a preposition ("add a comment TO the ticket" is a change). */
const GAP = String.raw`(?:(?!(?:to|on|in|into|of|for|from|under|about|with|by|at|inside|onto|per)\b)[^\s.;:!?\u3002\uff0c,\uff1b\uff1a]+\s+){0,5}?`;
const NEGATION = /(?:\bnot|\bnever|\bdon't|\bdo not|\bdoesn't|\bwithout|\bno|\bnor|\u4e0d\u8981|\u4e0d\u7528|\u4e0d|\u522b|\u7981\u6b62|\u65e0\u9700)\s*(?:\S+\s+){0,2}$/i;
const CONDITIONAL = /\b(?:if|when|whenever|unless|in case|only if|as needed|if needed|if necessary)\b|\u5982\u679c|\u82e5|\u5047\u5982|\u5fc5\u8981\u65f6|\u9700\u8981\u65f6/i;

/** Which permission a verb + subject needs. */
function permissionFor(subject: 'tickets' | 'templates' | 'workflows', action: 'create' | 'change' | 'delete' | 'run'): AiAgentPermissionId | undefined {
	if (subject === 'workflows') {
		// a workflow is a ticket: running it is tickets.run, changing its canvas is tickets.change, a new one tickets.create
		return action === 'run' ? 'tickets.run' : action === 'create' ? 'tickets.create' : action === 'change' ? 'tickets.change' : 'tickets.delete';
	}
	if (subject === 'templates') {
		return action === 'run' ? undefined : `templates.${action}` as AiAgentPermissionId;
	}
	return `tickets.${action}` as AiAgentPermissionId;
}

/** The sentence of `text` around `index` (for "because" and the conditional check). */
function sentenceAt(text: string, index: number): string {
	const before = text.slice(0, index);
	const start = Math.max(before.lastIndexOf('.'), before.lastIndexOf('\n'), before.lastIndexOf('\u3002'), before.lastIndexOf(';'), before.lastIndexOf('\uff1b')) + 1;
	const rest = text.slice(index);
	const endRel = rest.search(/[.\n\u3002;\uff1b](\s|$)/);
	return text.slice(start, endRel < 0 ? text.length : index + endRel).trim();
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
	'memory.read': 'read memory', 'memory.change': 'change memory', 'components.run': 'run components', 'ssh.run': 'run commands on remote computers (SSH)', 'web.request': 'send web requests'
};

/** "a", "a and b", "a, b and c". */
function listWords(items: readonly string[]): string {
	return items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

const ALL_TOOL_NAMES: readonly { readonly tool: string; readonly permissions: readonly AiAgentPermissionId[] }[] = (() => {
	const map = new Map<string, AiAgentPermissionId[]>();
	for (const p of AI_AGENT_PERMISSIONS) {
		for (const t of p.tools) {
			map.set(t, [...(map.get(t) ?? []), p.id]);
		}
	}
	return [...map.entries()].map(([tool, permissions]) => ({ tool, permissions }));
})();

/** CI-167: what the goal and rules of an AI Agent card ask it to do (see the file comment for how the text is read). */
export function aiAgentNeededPermissions(goal: string | undefined, instructions?: string): IAiAgentNeed[] {
	const text = `${goal ?? ''}\n${instructions ?? ''}`;
	const found = new Map<AiAgentPermissionId, IAiAgentNeed>();
	const add = (permission: AiAgentPermissionId, index: number, words: string) => {
		const sentence = sentenceAt(text, index);
		const conditional = CONDITIONAL.test(sentence);
		const prev = found.get(permission);
		if (!prev || (prev.conditional && !conditional)) {
			found.set(permission, { permission, because: shorten(words), ...(conditional ? { conditional: true } : {}) });
		}
	};
	// 1. tool names
	for (const { tool, permissions } of ALL_TOOL_NAMES) {
		const re = new RegExp(`(^|[^A-Za-z0-9_])${tool}(?![A-Za-z0-9_])`, 'g');
		let m: RegExpExecArray | null;
		while ((m = re.exec(text))) {
			const at = m.index + m[1].length;
			if (NEGATION.test(text.slice(Math.max(0, at - 30), at))) {
				continue;
			}
			// anyagent_generate_custom_module creates or changes: either permission is enough (checked in the caller)
			const perm = tool === TEMPLATE_WRITE_TOOL ? 'templates.create' : permissions[0];
			add(perm, at, sentenceAt(text, at));
		}
	}
	// 2. verb + subject
	for (const [action, verb] of Object.entries(VERBS) as ['create' | 'change' | 'delete' | 'run', string][]) {
		for (const [subject, noun] of Object.entries(SUBJECT) as ['tickets' | 'templates' | 'workflows', string][]) {
			const perm = permissionFor(subject, action);
			if (!perm) {
				continue;
			}
			const re = new RegExp(String.raw`\b${verb}\s+${GAP}(?:[\w'"\-./]+\s+)?${noun}\b`, 'gi');
			let m: RegExpExecArray | null;
			while ((m = re.exec(text))) {
				if (NEGATION.test(text.slice(Math.max(0, m.index - 30), m.index))) {
					continue;
				}
				// "create a ticket from the template": the template is read, not created
				if (subject === 'templates' && /\b(?:ticket|tickets)\b/i.test(m[0])) {
					continue;
				}
				add(perm, m.index, m[0]);
			}
		}
	}
	for (const [action, verb] of Object.entries(VERBS_ZH) as ['create' | 'change' | 'delete' | 'run', string][]) {
		for (const [subject, noun] of Object.entries(SUBJECT_ZH) as ['tickets' | 'templates' | 'workflows', string][]) {
			const perm = permissionFor(subject, action);
			if (!perm) {
				continue;
			}
			// the noun is the object: within 12 characters, ("use the template to create a ticket" is a ticket)
			const re = new RegExp(`${verb}[^\u3002\uff0c,\uff1b;.!?\uff01\uff1f\\n]{0,12}?${noun}`, 'g');
			let m: RegExpExecArray | null;
			while ((m = re.exec(text))) {
				if (NEGATION.test(text.slice(Math.max(0, m.index - 6), m.index))) {
					continue;
				}
				if (subject === 'templates' && /\u5de5\u5355/.test(text.slice(m.index + m[0].length, m.index + m[0].length + 4))) {
					continue; // "template ticket": a ticket, not a template
				}
				add(perm, m.index, m[0]);
			}
		}
	}
	// CI-169: a ticket field changed without the word "ticket" ("then change its status", "mark it as done",
	// "(Chinese) change its status to ...") is a ticket change too
	for (const re of [STATUS_CHANGE, STATUS_CHANGE_ZH]) {
		const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
		let m: RegExpExecArray | null;
		while ((m = g.exec(text))) {
			if (NEGATION.test(text.slice(Math.max(0, m.index - 30), m.index))) {
				continue;
			}
			add('tickets.change', m.index, m[0]);
		}
	}
	const order = AI_AGENT_PERMISSIONS.map(p => p.id);
	return [...found.values()].sort((a, b) => order.indexOf(a.permission) - order.indexOf(b.permission));
}

/** CI-169: changing a ticket's status / priority / labels / fields named without the word "ticket". */
const STATUS_CHANGE = /\b(?:change|changes|changing|update|updates|updating|set|sets|setting|move|moves)\s+(?:its|their|the|this|that|the new|each)\s+(?:status|state|priority|labels?|fields?)\b|\bmark(?:s|ing)?\s+(?:it|them|the new one)\s+(?:as\s+)?(?:done|in progress|closed|complete|completed)\b/i;
const STATUS_CHANGE_ZH = /(?:\u4fee\u6539|\u66f4\u65b0|\u8bbe\u7f6e|\u6539\u4e3a|\u6539\u6210|\u6539)[^\u3002\uff0c,\uff1b;.!?\uff01\uff1f\n]{0,8}?\u72b6\u6001|\u72b6\u6001(?:\u6539\u4e3a|\u6539\u6210|\u8bbe\u4e3a|\u8bbe\u7f6e\u4e3a|\u66f4\u65b0\u4e3a)/;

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
export function aiAgentPermissionProblem(card: IAiAgentPermissionInput, inWorkflowNode: boolean, cardTitle = 'AI Agent', nodeId?: string): IAiAgentPermissionProblem | undefined {
	const goal = typeof card.agentGoal === 'string' ? card.agentGoal : '';
	const rules = typeof card.agentInstructions === 'string' ? card.agentInstructions : '';
	if (!goal.trim() && !rules.trim()) {
		return undefined;
	}
	const tools = ticked(card.agentTools);
	// CI-171: in a workflow node a card without agentScope works on the whole workspace (ticketWorkflowRuntime.ts)
	const scope = (typeof card.agentScope === 'string' && ['ticket', 'children', 'workspace'].includes(card.agentScope) ? card.agentScope : inWorkflowNode ? 'workspace' : 'children') as AiAgentScope;
	const needs = aiAgentNeededPermissions(goal, rules);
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
			return `"${permissionById(id)?.label ?? id}"${need ? ` (the text says "${need.because}")` : ''}`;
		});
		parts.push(`AI Agent card '${cardTitle}' is asked to do something it is not allowed to do: it needs ${why.join(', ')}, which ${missing.length === 1 ? 'is' : 'are'} not ticked, so the agent does not get those tools and the card fails when it runs.`);
	}
	for (const c of cardNames) {
		parts.push(`'${cardTitle}' names ${c.name} as if it were a tool: ${c.instead}.`);
	}
	if (scopeFix) {
		parts.push(`In a workflow node the agent has no ticket of its own, so "Tickets the agent may change" must be "Whole workspace" (agentScope "workspace"); now it is "${scope}", which allows no ticket changes.`);
	}
	const fixSettings = { agentTools: fixTools, ...(scopeFix ? { agentScope: scopeFix } : {}) };
	const ui = permissionWarningText(goal, rules, missing, cardNames, scopeFix, scope);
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

const SCOPE_WORDS: Readonly<Record<AiAgentScope, string>> = { ticket: 'This ticket', children: 'This ticket and its children', workspace: 'Whole workspace' };

/** UI-150: the people-facing text of the warning (see IAiAgentPermissionWarningText). */
function permissionWarningText(goal: string, rules: string, missing: readonly AiAgentPermissionId[], cardNames: readonly IAiAgentCardNameUse[], scopeFix: AiAgentScope | undefined, scope: AiAgentScope): IAiAgentPermissionWarningText {
	const problems: string[] = [];
	const steps: string[] = [];
	if (missing.length > 0) {
		// which text asks for it: the goal (or both), else the rules
		const inGoal = new Set<AiAgentPermissionId>([...aiAgentNeededPermissions(goal).map(n => n.permission), ...aiAgentCardNameUses(goal).flatMap(c => c.permission ? [c.permission] : [])]);
		const fromGoal = missing.filter(id => inGoal.has(id));
		const fromRules = missing.filter(id => !inGoal.has(id));
		for (const [who, ids] of [['The goal', fromGoal], ['The rules', fromRules]] as const) {
			if (ids.length === 0) {
				continue;
			}
			const labels = ids.map(id => `"${permissionById(id)?.label ?? id}"`);
			problems.push(`${who} ${who === 'The goal' ? 'asks' : 'ask'} it to ${listWords(ids.map(id => PERMISSION_VERBS[id] ?? id))}, but ${listWords(labels)} ${ids.length === 1 ? 'is' : 'are'} not ticked.`);
		}
		const labels = missing.map(id => `"${permissionById(id)?.label ?? id}"`);
		steps.push(`Under "Tools the agent may use", tick ${listWords(labels)}.`);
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
	const title = missing.length > 1 ? 'This agent is missing permissions'
		: missing.length === 1 ? 'This agent is missing a permission'
			: scopeFix ? 'This agent cannot change tickets here'
				: 'The goal names a card as if it were a tool';
	const fixButton = missing.length > 0 && scopeFix ? 'Tick the missing permissions and set Whole workspace'
		: missing.length > 0 ? 'Tick the missing permissions'
			: scopeFix ? 'Set Whole workspace' : undefined;
	const tip = missing.includes('tickets.create') ? 'Tip: to make a document ticket from a template, a Create Tickets card is simpler than an AI Agent. An AI Prompt card before it can write the text.' : undefined;
	return { title, problems, steps, ...(tip ? { tip } : {}), ...(fixButton ? { fixButton } : {}) };
}

/**
 * CI-167: after a run, whether the goal asked to create / change / delete / run something and no call of that kind
 * succeeded. Returns the plain sentence of the failure, or undefined. Conditional sentences ("if needed ...") do not count.
 * `succeeded`: the tool IDs of the calls that ran and succeeded in this run.
 */
export function goalChangeNotDone(goal: string, instructions: string, succeeded: readonly string[]): string | undefined {
	const needs = aiAgentNeededPermissions(goal, instructions).filter(n => !n.conditional && permissionById(n.permission)?.changes);
	if (needs.length === 0) {
		return undefined;
	}
	const done = (id: AiAgentPermissionId) => {
		const tools = id === 'templates.create' || id === 'templates.change'
			? [TEMPLATE_WRITE_TOOL, ...(permissionById(id)?.tools ?? [])]
			: permissionById(id)?.tools ?? [];
		return succeeded.some(t => tools.includes(t));
	};
	const notDone = needs.filter(n => !done(n.permission));
	if (notDone.length === 0) {
		return undefined;
	}
	const words: Record<string, string> = {
		'tickets.create': 'create a ticket', 'tickets.change': 'change a ticket', 'tickets.delete': 'delete a ticket', 'tickets.run': 'run a ticket or workflow',
		'templates.create': 'create a template', 'templates.change': 'change a template', 'templates.delete': 'delete a template', 'workspaces.add': 'add a workspace'
	};
	return `The AI Agent did not reach its goal: the goal asks it to ${notDone.map(n => words[n.permission] ?? n.permission).join(' and ')} ("${notDone[0].because}"), but no tool call of this run did that.`;
}

// ---------------------------------------------------------------------------------------------------------------------
// CI-169 (ANYAG-0751): the AI that builds a workflow ticks the low-risk permissions a card needs itself
// ---------------------------------------------------------------------------------------------------------------------

/**
 * Low-risk permissions: reading, creating, changing and (CI-171, a default now) running tickets; reading, creating and
 * changing templates. anyagent_edit_workflow ticks them on an AI Agent card when its goal / rules need them (and sets
 * "Whole workspace" in a workflow node). The others (deleting tickets or templates, other workspaces, adding
 * workspaces) are high-risk: ticked only with the user's own words from the chat (user_said).
 */
export const LOW_RISK_AI_AGENT_PERMISSIONS: readonly AiAgentPermissionId[] = ['tickets.read', 'tickets.create', 'tickets.change', 'tickets.run', 'templates.read', 'templates.create', 'templates.change'];

/** CI-171: without the user's words the builder STOPS and asks the user in the chat before it goes on. */
export const ASK_USER_FIRST_PERMISSIONS: readonly AiAgentPermissionId[] = ['workspaces.read', 'workspaces.add'];

export function isLowRiskPermission(id: AiAgentPermissionId): boolean {
	return LOW_RISK_AI_AGENT_PERMISSIONS.includes(id);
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
	/** The user's own words in the chat that allow what the calling AI ticked (needed for high-risk permissions). */
	readonly userSaid?: string;
	readonly by?: string;
	/** ISO time of the record (tests). */
	readonly now?: string;
}

/** Why a high-risk permission was not ticked, and what the calling AI does now (CI-171). */
function highRiskReason(id: AiAgentPermissionId): string {
	const label = permissionById(id)?.label ?? id;
	return ASK_USER_FIRST_PERMISSIONS.includes(id)
		? `"${label}" is high-risk and the user has not allowed it in this chat: STOP and ask the user in the chat whether this card may ${PERMISSION_VERBS[id]}. When they confirm, go on right away: update_card with this permission and "user_said" (their words).`
		: `"${label}" is high-risk: the AI ticks it only when the user allowed it in this chat (then give their words in "user_said"). Otherwise explain to the user why the card needs it and ask them to press the button on the card, or to allow it in the chat (then call update_card again with "user_said").`;
}

/** What the goal ("the goal says ...") or the rules ask for this permission, as the "because" of a grant. */
function needReason(goal: string, needs: readonly IAiAgentNeed[], permission: AiAgentPermissionId): string | undefined {
	const need = needs.find(n => n.permission === permission);
	if (!need) {
		return undefined;
	}
	const inGoal = aiAgentNeededPermissions(goal).some(n => n.permission === permission);
	return `the ${inGoal ? 'goal says' : 'rules say'} "${need.because}"`;
}

/**
 * CI-169: called by anyagent_edit_workflow after an AI Agent card was added or its goal / rules / permissions changed
 * (`card` is the stored card and is changed in place):
 * 1. low-risk permissions its goal / rules need that are not ticked are ticked;
 * 2. high-risk permissions the calling AI ticked in this change stay only with `userSaid` (the user's words), else they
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
	const needs = aiAgentNeededPermissions(goal, rules);
	const cardNameNeeds = aiAgentCardNameUses(goal, rules).filter(c => c.permission);
	const reasonFor = (id: AiAgentPermissionId) => needReason(goal, needs, id)
		?? (cardNameNeeds.find(c => c.permission === id) ? `the text names ${cardNameNeeds.find(c => c.permission === id)!.name}` : undefined);
	const label = (id: AiAgentPermissionId) => permissionById(id)?.label ?? id;
	const notGranted: (IAiAgentGrantItem & { reason: string; askUserNow?: boolean })[] = [];
	// 2. high-risk ticked by the calling AI in this change
	for (const id of [...tools]) {
		if (!before.has(id) && !isLowRiskPermission(id) && !youSaid) {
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
		if (isLowRiskPermission(id)) {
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
		const because = (isLowRiskPermission(id) ? reasonFor(id) : undefined) ?? (youSaid || reasonFor(id) || 'the AI that built this workflow ticked it (it gave no reason)');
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

/** CI-169: the grant records still in force (their permission is ticked), for the card. */
export function activeToolGrants(grants: unknown, tools: readonly AiAgentPermissionId[]): IAiAgentToolGrant[] {
	return normalizeToolGrants(grants).filter(g => tools.includes(g.permission));
}
