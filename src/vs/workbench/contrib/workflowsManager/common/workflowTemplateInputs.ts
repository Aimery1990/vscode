/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { ICustomField, IParameterDefinition } from '../../entityPersistence/common/entityPersistence.js';
import { addVariablesToInputs, ambiguousVariablesSentence, definedVariableKeys, findUndefinedCardVariables, inputCandidateNames, setInCodeSentences, TICKET_BUILT_IN_VARIABLES, usedByMap, variableKey } from '../../customModules/common/selfContainedInputs.js';
import { findTicketTypeTemplate, isVariableTicketType } from '../../customModules/common/ticketTypeChoice.js';
import { assignedNamesInCode } from './workflowNodeVariables.js';
import { isWorkflowTicketType } from './workflowTicketRun.js';
import { isSubWorkflowTicketType } from '../../customModules/common/subWorkflowType.js';

/*
 * CI-164 (ANYAG-0728): when the AI saves a workflow (anyagent_edit_workflow), the tickets it creates must be able to run
 * on their own (CI-159). For every template a Create Tickets step of the workflow names, the {variables} its runnable
 * cards use that no Input or card of the template defines are added to the template's Inputs card (same rules as the
 * AI template tool: addVariablesToInputs; `{x.y}` of an undefined `x` is not guessed). The workflow's own cards are
 * checked too: {variables} with no source anywhere in the workflow are listed (not changed: a value cannot be guessed).
 */

type Json = Record<string, unknown>;

/**
 * CI-164: the parameter an AI Agent card's runner adds to every anyagent_edit_workflow call: true when the card has the
 * "Change templates" permission (templates.change). `false` = the tool must not change templates (it lists them in
 * templates_not_updated instead). Agent Central does not add it (full permissions). The runner always sets it, so a
 * value the model writes itself is replaced.
 */
export const AI_MAY_CHANGE_TEMPLATES_PARAM = '_ai_may_change_templates';

/** The parameters an AI Agent card sends to a tool: for anyagent_edit_workflow, with {@link AI_MAY_CHANGE_TEMPLATES_PARAM}. */
export function withAiAgentTemplatePermission(toolId: string, parameters: Readonly<Record<string, unknown>>, mayChangeTemplates: boolean): Record<string, unknown> {
	return toolId === 'anyagent_edit_workflow' ? { ...parameters, [AI_MAY_CHANGE_TEMPLATES_PARAM]: mayChangeTemplates } : { ...parameters };
}

/** The reason a template is not changed when the calling AI Agent card may not change templates. */
export function noTemplatePermissionReason(templateName: string, names: readonly string[]): string {
	return `Template "${templateName}" needs Inputs for ${joinNames(names)}, but this AI Agent card may not change templates, so it was not changed. Tick "Change templates" on the card, or add the Inputs to the template yourself; until then the new tickets cannot use these values when run on their own.`;
}

function isRecord(v: unknown): v is Json {
	return !!v && typeof v === 'object' && !Array.isArray(v);
}

function str(v: unknown): string {
	return typeof v === 'string' ? v.trim() : '';
}

function nodesOf(data: unknown): Json[] {
	const nodes = isRecord(data) ? data.nodes : undefined;
	return Array.isArray(nodes) ? nodes.filter(isRecord) : [];
}

function linksOf(data: unknown): Json[] {
	const links = isRecord(data) ? data.links : undefined;
	return Array.isArray(links) ? links.filter(isRecord) : [];
}

function stepsOf(node: Json): Json[] {
	return Array.isArray(node.pipeline) ? node.pipeline.filter(isRecord) : [];
}

function nodeTitle(node: Json): string {
	return str(node.label) || str(node.id);
}

/** The enabled card of a pipeline step (undefined: no card, or the step / card is turned off). */
function enabledCard(step: Json): ICustomField | undefined {
	if (step.disabled === true || !isRecord(step.component) || step.component.disabled === true) {
		return undefined;
	}
	return step.component as unknown as ICustomField;
}

function cardTitle(card: ICustomField): string {
	return card.label || card.id;
}

// ---------------------------------------------------------------------------------------------------------------------
// Which templates a workflow creates tickets from
// ---------------------------------------------------------------------------------------------------------------------

export interface ICreateTicketsUse {
	/** The Ticket Type as written (a template id or name). */
	readonly ticketType: string;
	readonly nodeId: string;
	readonly nodeTitle: string;
	/** The title of the card that creates the tickets (a Create Tickets card, or a Python card / line calling CREATE_TICKETS). */
	readonly card: string;
	/** The Input values the step gives itself (the Create Tickets card's params; empty for Python calls). */
	readonly givenParams: readonly string[];
	/** The index of the step in its node. */
	readonly stepIndex: number;
}

/** `CREATE_TICKETS(ticket_type="x", ...)` / `CREATE_TICKETS("x", ...)` / `create_tickets(type='x')` in Python code: the literal types. */
export function createTicketsTypesInCode(code: string | undefined): string[] {
	const out: string[] = [];
	const re = /\b(?:CREATE_TICKETS|create_tickets)\s*\(([^)]*)/g;
	let m: RegExpExecArray | null;
	while ((m = re.exec(code || '')) !== null) {
		const args = m[1];
		const named = args.match(/\b(?:ticket_type|type)\s*=\s*(["'])([^"'\n]+)\1/);
		const positional = named ? undefined : args.match(/^\s*(["'])([^"'\n]+)\1/);
		const value = (named?.[2] ?? positional?.[2] ?? '').trim();
		if (value && !out.includes(value)) {
			out.push(value);
		}
	}
	return out;
}

/**
 * Every place the workflow names a template to create tickets from: enabled Create Tickets cards (`wfTicketType`) and
 * literal `CREATE_TICKETS(ticket_type=...)` calls in Python cards and Python lines of node steps. A type written as a
 * `{variable}` is chosen when the run happens, so it is not listed.
 */
export function collectCreateTicketsUses(data: unknown): ICreateTicketsUse[] {
	const out: ICreateTicketsUse[] = [];
	for (const node of nodesOf(data)) {
		const nodeId = str(node.id);
		stepsOf(node).forEach((step, stepIndex) => {
			if (step.disabled === true) {
				return;
			}
			const card = enabledCard(step);
			const push = (ticketType: string, title: string, givenParams: string[]) => {
				if (ticketType && !isVariableTicketType(ticketType)) {
					out.push({ ticketType, nodeId, nodeTitle: nodeTitle(node), card: title, givenParams, stepIndex });
				}
			};
			const type = (card?.type || '').toLowerCase();
			if (card && type === 'create_tickets') {
				const params = Reflect.get(card, 'wfTicketParams');
				push(str(card.wfTicketType), cardTitle(card), isRecord(params) ? Object.keys(params) : []);
			} else if (card && type === 'python') {
				createTicketsTypesInCode(str(Reflect.get(card, 'pythonCode'))).forEach(t => push(t, cardTitle(card), []));
			} else if (!card && !isRecord(step.component) && typeof step.expression === 'string') {
				createTicketsTypesInCode(step.expression).forEach(t => push(t, `step ${stepIndex + 1}`, []));
			}
		});
	}
	return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// The template's missing Inputs
// ---------------------------------------------------------------------------------------------------------------------

export interface ITemplateInputsPlan {
	/** The new card list (undefined: nothing to add). */
	readonly fields?: ICustomField[];
	/** The Inputs added, with the cards that use each. */
	readonly inputsAdded: { readonly name: string; readonly used_by: readonly string[] }[];
	readonly createdInputsCard: boolean;
	/** Set when the template is not changed because a card reads a part (`{x.y}`) of a value nothing defines. */
	readonly refused?: string;
}

/**
 * CI-164: what the template needs so its tickets run on their own: the {variables} its runnable cards use that no Input
 * or card defines, added to its Inputs card (created after Title / Description when absent) with empty defaults (so a
 * workflow's same-named variables fill them, CI-159). Existing Inputs, defaults and every other card are kept as they
 * are. A reference to a part of an undefined value (`{x.y}`) refuses the whole change (same rule as the template tool).
 */
export function planTemplateInputs(fields: readonly ICustomField[] | undefined): ITemplateInputsPlan {
	const list = Array.isArray(fields) ? fields : [];
	const undefinedCards = findUndefinedCardVariables(list);
	const missing = inputCandidateNames(undefinedCards);
	const ambiguous = undefinedCards.filter(c => c.ambiguous.length > 0);
	// CI-165: a name another card sets only inside its code is never made an Input
	const inCode = setInCodeSentences(undefinedCards);
	if (ambiguous.length || inCode.length) {
		return {
			inputsAdded: [], createdInputsCard: false,
			refused: `${[...ambiguous.map(c => ambiguousVariablesSentence(c.fieldLabel, c.ambiguous)), ...inCode].join(' ')}${missing.length ? ` Also used but not defined: ${missing.map(n => `{${n}}`).join(', ')}.` : ''}`
		};
	}
	if (!missing.length) {
		return { inputsAdded: [], createdInputsCard: false };
	}
	const usedBy = usedByMap(undefinedCards);
	const addition = addVariablesToInputs(list, missing, { usedBy });
	if (!addition.added.length) {
		return { inputsAdded: [], createdInputsCard: false };
	}
	return {
		fields: addition.fields,
		inputsAdded: addition.added.map((p: IParameterDefinition) => ({ name: p.name, used_by: usedBy.get(p.name) ?? [] })),
		createdInputsCard: addition.createdCard
	};
}

// ---------------------------------------------------------------------------------------------------------------------
// The workflow's own variables
// ---------------------------------------------------------------------------------------------------------------------

/** Values every workflow run has besides the ones its nodes set (see workflowExecutionService). */
export const WORKFLOW_BUILT_IN_VARIABLES: readonly string[] = [...TICKET_BUILT_IN_VARIABLES, 'WORKFLOW_OUTPUTS'];

/**
 * The run variables one node sets: its node variables, the output variable of each card (and of older Python lines),
 * the names its Python code assigns, the Inputs of its Inputs cards, the tickets it imports.
 */
function runVariablesOfNode(node: Json, uptoStep?: number): string[] {
	const out: string[] = [];
	const add = (n: unknown) => {
		const name = str(n).replace(/^@/, '');
		if (name && !out.includes(name)) {
			out.push(name);
		}
	};
	for (const v of Array.isArray(node.variables) ? node.variables : []) {
		if (isRecord(v)) {
			add(v.name);
		}
	}
	stepsOf(node).forEach((step, i) => {
		if (uptoStep !== undefined && i >= uptoStep) {
			return;
		}
		if (step.disabled === true) {
			return;
		}
		add(step.targetVariable);
		if (typeof step.expression === 'string') {
			assignedNamesInCode(step.expression).forEach(add);
		}
		const card = enabledCard(step);
		if (!card) {
			return;
		}
		add(card.outputVariableName);
		const type = (card.type || '').toLowerCase();
		if (type === 'parameters') {
			for (const p of card.parameters ?? []) {
				add(p?.name);
			}
		} else if (type === 'python') {
			assignedNamesInCode(str(Reflect.get(card, 'pythonCode'))).forEach(add);
		}
	});
	for (const t of Array.isArray(node.importedTickets) ? node.importedTickets : []) {
		if (isRecord(t)) {
			add(t.ticketId);
			add(t.ticketName);
		} else {
			add(t);
		}
	}
	return out;
}

/** The ids of the nodes a run can pass before it reaches `nodeId` (following the links backwards). */
function nodesBefore(data: unknown, nodeId: string): Set<string> {
	const into = new Map<string, string[]>();
	for (const l of linksOf(data)) {
		const to = str(l.to);
		into.set(to, [...(into.get(to) ?? []), str(l.from)]);
	}
	const seen = new Set<string>();
	const queue = [...(into.get(nodeId) ?? [])];
	while (queue.length) {
		const id = queue.shift()!;
		if (seen.has(id)) {
			continue;
		}
		seen.add(id);
		queue.push(...(into.get(id) ?? []));
	}
	return seen;
}

/**
 * The run variables a Create Tickets step can read: the workflow's Inputs (every Inputs card: a run sets them first),
 * the variables of the nodes before it, and those the cards before it in its own node set.
 */
export function runVariablesBefore(data: unknown, nodeId: string, stepIndex: number): string[] {
	const out: string[] = [];
	const add = (names: readonly string[]) => names.forEach(n => { if (!out.some(o => variableKey(o) === variableKey(n))) { out.push(n); } });
	const before = nodesBefore(data, nodeId);
	for (const node of nodesOf(data)) {
		const id = str(node.id);
		if (id === nodeId) {
			add(runVariablesOfNode(node, stepIndex));
		} else if (before.has(id)) {
			add(runVariablesOfNode(node));
		} else {
			for (const step of stepsOf(node)) {
				const card = enabledCard(step);
				if (card && (card.type || '').toLowerCase() === 'parameters') {
					add((card.parameters ?? []).map(p => str(p?.name)).filter(Boolean));
				}
			}
		}
	}
	return out;
}

/**
 * The names (variableKey) a run of this workflow can read: workflow Inputs, node variables, cards (title, id, output
 * variable), names Python assigns, imported tickets, values every run has. CI-174: also used for link conditions.
 */
export function workflowVariableKeys(data: unknown): Set<string> {
	const cards: ICustomField[] = [];
	const extra: string[] = [...WORKFLOW_BUILT_IN_VARIABLES];
	for (const node of nodesOf(data)) {
		extra.push(...runVariablesOfNode(node));
		for (const v of Array.isArray(node.outputVariables) ? node.outputVariables : isRecord(node.outputVariable) ? [node.outputVariable] : []) {
			if (isRecord(v)) {
				extra.push(str(v.name).replace(/^@/, ''));
			}
		}
		for (const step of stepsOf(node)) {
			const card = enabledCard(step);
			if (card) {
				cards.push(card);
			}
		}
	}
	const known = definedVariableKeys(cards);
	extra.filter(Boolean).forEach(n => known.add(variableKey(n)));
	return known;
}

export interface IWorkflowUndefinedVariables {
	readonly node: string;
	readonly node_id: string;
	readonly card: string;
	readonly names: string[];
}

/**
 * CI-164: the {variables} the workflow's own cards use that nothing in the workflow sets: not a workflow Input, not a
 * node variable, not a card (title, id or output variable), not a name a Python card or line assigns, not an imported
 * ticket, not a value every run has. Anywhere in the workflow counts (the order of a run is not checked).
 */
export function findWorkflowUndefinedVariables(data: unknown): IWorkflowUndefinedVariables[] {
	const nodes = nodesOf(data);
	const known = workflowVariableKeys(data);
	// one Inputs card holding every known name stands for "the rest of the workflow" when one card is checked
	const everything: ICustomField = { id: '__ci164_workflow_variables__', label: '__ci164_workflow_variables__', type: 'parameters', parameters: [...known].map((k, i) => ({ id: `v${i}`, name: k })) };
	const out: IWorkflowUndefinedVariables[] = [];
	for (const node of nodes) {
		for (const step of stepsOf(node)) {
			const card = enabledCard(step);
			if (!card) {
				continue;
			}
			for (const hit of findUndefinedCardVariables([everything, card])) {
				const names = [...hit.variables, ...hit.ambiguous];
				if (names.length) {
					out.push({ node: nodeTitle(node), node_id: str(node.id), card: hit.fieldLabel, names });
				}
			}
		}
	}
	return out;
}

/** The suggestion that goes with undefined_variables. */
export const UNDEFINED_WORKFLOW_VARIABLES_SUGGESTION = 'Nothing in this workflow sets these names, so a run fills them in as empty text. Add them as workflow Inputs (an Inputs card on the first step), set them in an earlier step (a card\'s variable or a node variable), or correct the name. Nothing was changed for them.';

// ---------------------------------------------------------------------------------------------------------------------
// The plain sentence about a template update
// ---------------------------------------------------------------------------------------------------------------------

function joinNames(names: readonly string[]): string {
	const list = names.map(n => `{${n}}`);
	return list.length <= 1 ? (list[0] ?? '') : `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;
}

export interface ITemplateFillInfo {
	/** Names a run variable of the same name fills (Create Tickets, CI-159). */
	readonly fromRun: string[];
	/** Names the Create Tickets card's params give. */
	readonly fromParams: string[];
	/** Names nothing gives: the new tickets need values. */
	readonly needValues: string[];
}

/** How each added Input gets a value when the workflow creates tickets (`uses`: the steps that create them). */
export function templateFillInfo(names: readonly string[], uses: readonly { runVariables: readonly string[]; givenParams: readonly string[] }[]): ITemplateFillInfo {
	const info: ITemplateFillInfo = { fromRun: [], fromParams: [], needValues: [] };
	for (const name of names) {
		const key = variableKey(name);
		if (uses.length && uses.every(u => u.givenParams.some(p => variableKey(p) === key))) {
			info.fromParams.push(name);
		} else if (uses.length && uses.every(u => u.givenParams.some(p => variableKey(p) === key) || u.runVariables.some(v => variableKey(v) === key))) {
			info.fromRun.push(name);
		} else {
			info.needValues.push(name);
		}
	}
	return info;
}

/** The plain sentence the AI tells the user about one template that got Inputs. */
export function templateUpdateSentence(templateName: string, names: readonly string[], fill: ITemplateFillInfo, createdCard: boolean, backedUp: boolean): string {
	const parts = [`Template "${templateName}" uses ${joinNames(names)} but had no Input for ${names.length === 1 ? 'it' : 'them'}, so ${names.length === 1 ? 'it was' : 'they were'} added to its Inputs${createdCard ? ' (a new Inputs card)' : ''}${backedUp ? '; the old version is kept in the template\'s Version History' : ''}.`];
	if (fill.fromRun.length) {
		parts.push(`Create Tickets fills ${joinNames(fill.fromRun)} automatically from this workflow's variables with the same name${fill.fromRun.length === 1 ? '' : 's'}.`);
	}
	if (fill.fromParams.length) {
		parts.push(`The Create Tickets step gives ${joinNames(fill.fromParams)} in its params.`);
	}
	if (fill.needValues.length) {
		parts.push(`This workflow has no variable named ${joinNames(fill.needValues)}, so the new tickets will need ${fill.needValues.length === 1 ? 'a value' : 'values'}: add ${fill.needValues.length === 1 ? 'it' : 'them'} to the Create Tickets params, add a workflow Input with the same name, or fill ${fill.needValues.length === 1 ? 'it' : 'them'} in on each new ticket.`);
	}
	return parts.join(' ');
}

// ---------------------------------------------------------------------------------------------------------------------
// CI-165: the templates of the tickets a workflow creates, as anyagent_get_workflow reports them
// ---------------------------------------------------------------------------------------------------------------------

/** A template as the report reads it (ICustomModule). */
export interface IReportTemplate {
	readonly id: string;
	readonly name?: string;
	readonly storageScope?: string;
	readonly fields?: readonly ICustomField[];
	/** CI-165: the file the template was read from: a workspace's own copy wins over the global one (templateSourceOf). */
	readonly copy?: 'workspace' | 'global';
}

export interface IWorkflowTicketTemplate {
	readonly node: string;
	readonly node_id: string;
	/** The card that creates the tickets (a Create Tickets card, or a Python card / line calling CREATE_TICKETS). */
	readonly card: string;
	/** The Ticket Type as the card writes it. */
	readonly ticket_type: string;
	/** The template id (missing when no template has this id or name). */
	readonly template?: string;
	readonly template_name?: string;
	/** Where the template that new tickets use is saved: global, or the workspace's own copy (fix that copy: storage_scope "workspace"). */
	readonly storage?: string;
	/** The {variables} the template's runnable cards use that no Input or card of the template defines. */
	readonly missing_inputs: string[];
	/** For each missing Input: the template cards that use it. */
	readonly missing_inputs_used_by?: Record<string, string[]>;
	/** References to a part of a value nothing defines ({x.y}): these are not added automatically. */
	readonly needs_a_card?: string[];
	/** CI-165: names another card sets only inside its code: never Inputs; that card must publish them (plain sentences). */
	readonly set_only_inside_code?: string[];
	/** Plain words: complete / needs Inputs / template not found. */
	readonly status: 'complete' | 'missing_inputs' | 'template_not_found';
}

/**
 * CI-165: every template a Create Tickets step of the workflow names (collectCreateTicketsUses), with the {variables}
 * its runnable cards use that the template does not define (findUndefinedCardVariables, the CI-159 / CI-164 rules).
 * The AI once read 32 templates (54k characters) and 6 unrelated ones by guessing names to find the two this workflow
 * uses; this names them directly. Workflow and Sub-Workflow ticket types are left out (their tickets carry a canvas).
 */
export function describeWorkflowTicketTemplates(data: unknown, templates: readonly IReportTemplate[]): IWorkflowTicketTemplate[] {
	const out: IWorkflowTicketTemplate[] = [];
	for (const use of collectCreateTicketsUses(data)) {
		const base = { node: use.nodeTitle, node_id: use.nodeId, card: use.card, ticket_type: use.ticketType };
		const mod = findTicketTypeTemplate(templates, use.ticketType);
		if (mod && (isWorkflowTicketType(mod.id) || isSubWorkflowTicketType(mod.id))) {
			continue;
		}
		if (!mod) {
			out.push({ ...base, missing_inputs: [], status: 'template_not_found' });
			continue;
		}
		const cards = findUndefinedCardVariables(Array.isArray(mod.fields) ? mod.fields : []);
		const missing = inputCandidateNames(cards);
		const ambiguous = cards.flatMap(c => c.ambiguous.map(a => `{${a}}`));
		const inCode = setInCodeSentences(cards);
		const usedBy = usedByMap(cards);
		out.push({
			...base,
			template: mod.id,
			template_name: mod.name || mod.id,
			storage: (mod.copy ?? mod.storageScope) === 'workspace' ? 'workspace' : 'global',
			missing_inputs: missing,
			...(missing.length ? { missing_inputs_used_by: Object.fromEntries(missing.map(n => [n, usedBy.get(n) ?? []])) } : {}),
			...(ambiguous.length ? { needs_a_card: ambiguous } : {}),
			...(inCode.length ? { set_only_inside_code: inCode } : {}),
			status: missing.length || ambiguous.length || inCode.length ? 'missing_inputs' : 'complete'
		});
	}
	return out;
}

/**
 * CI-165: the one-line hint that goes with ticket_templates when a template misses Inputs: the exact call that fixes
 * it. anyagent_generate_custom_module with only workspace_id and module_id keeps every card and adds each {variable}
 * that is used but not defined to the template's Inputs card (CI-159).
 */
export function ticketTemplatesHint(report: readonly IWorkflowTicketTemplate[], workspaceId: string | undefined): string | undefined {
	const fixable = report.filter(r => r.status === 'missing_inputs' && r.template && !r.needs_a_card?.length && !r.set_only_inside_code?.length);
	const inCode = [...new Set(report.filter(r => r.set_only_inside_code?.length && r.template).map(r => r.template!))];
	const ids = [...new Set(fixable.map(r => r.template!))];
	const inWorkspace = new Set(fixable.filter(r => r.storage === 'workspace').map(r => r.template!));
	const ambiguous = [...new Set(report.filter(r => r.needs_a_card?.length && r.template).map(r => r.template!))];
	const notFound = [...new Set(report.filter(r => r.status === 'template_not_found').map(r => r.ticket_type))];
	const parts: string[] = [];
	if (ids.length) {
		const ws = workspaceId ? `"workspace_id": ${JSON.stringify(workspaceId)}, ` : '';
		const call = (tid: string) => `{${ws}"module_id": ${JSON.stringify(tid)}${inWorkspace.has(tid) ? ', "storage_scope": "workspace"' : ''}}`;
		parts.push(`To add the missing Inputs, call anyagent_generate_custom_module once per template with only the workspace and the template id, e.g. ${call(ids[0])} (no fields: every card is kept and each missing {variable} is added to the template's Inputs card; the result lists them in changes.inputs_added). Templates to fix: ${ids.join(', ')}. Change only these templates.`);
		if (inWorkspace.size) {
			parts.push(`${[...inWorkspace].join(', ')} ${inWorkspace.size === 1 ? 'is' : 'are'} this workspace's own copy (storage: workspace), which Create Tickets uses: add "storage_scope": "workspace" so that copy is changed, e.g. ${call([...inWorkspace][0])}.`);
		}
	}
	if (ambiguous.length) {
		parts.push(`Template${ambiguous.length === 1 ? '' : 's'} ${ambiguous.join(', ')} read${ambiguous.length === 1 ? 's' : ''} a part of a value nothing defines (needs_a_card): add the card that produces it, or use a plain {name}, with anyagent_generate_custom_module (read the template with anyagent_list_custom_modules module_id first).`);
	}
	if (inCode.length) {
		parts.push(`Template${inCode.length === 1 ? '' : 's'} ${inCode.join(', ')} use${inCode.length === 1 ? 's' : ''} a name another card sets only inside its code (set_only_inside_code): it is not an Input; publish it from that card (its Variable Name) or change the reference, with anyagent_generate_custom_module (read the template with anyagent_list_custom_modules module_id first).`);
	}
	if (notFound.length) {
		parts.push(`No template has the Ticket Type ${notFound.map(t => `"${t}"`).join(', ')}: correct the Create Tickets card or create that template.`);
	}
	return parts.length ? parts.join(' ') : undefined;
}
