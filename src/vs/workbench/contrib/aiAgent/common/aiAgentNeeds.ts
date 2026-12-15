/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { AiAgentScope } from './aiAgentConfig.js';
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
	'templates.delete': 'delete templates', 'workspaces.read': 'use other workspaces', 'workspaces.add': 'add workspaces'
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
	const order = AI_AGENT_PERMISSIONS.map(p => p.id);
	return [...found.values()].sort((a, b) => order.indexOf(a.permission) - order.indexOf(b.permission));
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
	const scope = (typeof card.agentScope === 'string' && ['ticket', 'children', 'workspace'].includes(card.agentScope) ? card.agentScope : 'children') as AiAgentScope;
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
	const how = nodeId !== undefined
		? `Fix: anyagent_edit_workflow update_card ${JSON.stringify({ node: nodeId, card: cardTitle, settings: fixSettings })}`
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
