/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * CI-144 (ANYAG-0628): the pure part of the AI canvas tools (anyagent_get_workflow, anyagent_edit_workflow).
 *
 * - `describeWorkflowForAi`: the canvas file of a workflow / Sub-Workflow ticket as the AI reads it: nodes (title, shape,
 *   description, position, cards with their key settings and output variable, node variables), links (from, to,
 *   condition), the Start node, the lock, and the problems of the graph.
 * - `applyWorkflowEdits`: a list of operations applied to a copy, all or nothing (the first bad operation stops
 *   everything and nothing is written). New nodes may carry the AI's own ids so one call can add nodes and link them.
 *   New nodes without a position are placed top to bottom under the node that links to them, never on another node.
 * - `checkWorkflowGraph`: the warnings after an edit (no Start, unreachable nodes, dead ends, loops without an exit,
 *   links to missing nodes, titles that make a run wait for a person, CI-167: AI Agent cards missing a permission, cards missing a required setting).
 *
 * Everything the AI writes is a field the canvas shows and lets people edit: the node title, its `description` (shown
 * under the title, editable with "Edit Description..."), its cards (the node's pipeline), its variables and the link
 * conditions. Nothing here reads or writes files.
 */

import { isMarkerNode } from './workflowFlowShape.js';
import { getComponentSpec, getAiConfigProps, IComponentConfigProp } from '../../customModules/common/componentRegistry.js';
import { coerceComponentConfigValue, validateComponentConfig } from '../../customModules/common/componentConfigSchema.js';
import { pythonLocalNames, variableKey } from '../../customModules/common/selfContainedInputs.js';
import { isSubWorkflowTicketType } from '../../customModules/common/subWorkflowType.js';
import { canonicalTicketType, findTicketTypeTemplate, isVariableTicketType, ITicketTypeTemplate } from '../../customModules/common/ticketTypeChoice.js';
import { generateSmartPythonVarName, normalizeLegacyFieldTypes } from '../../entityPersistence/common/entityPersistence.js';
import { maskCardValueObjectForAi } from '../../workspacesExplorer/common/aiSecretMask.js';
import { aiAgentPermissionProblem, grantAiAgentPermissions, IAiAgentGrantItem, personTickByAi } from '../../aiAgent/common/aiAgentNeeds.js';
import { DEFAULT_AI_AGENT_PERMISSIONS, normalizePermissions } from '../../aiAgent/common/aiAgentToolGroups.js';
import { AI_AGENT_LIMIT_KEYS, aiAgentTicks, floorAiSetAgentLimits, IAiLimitAdjustment, NO_LIMITS_REASON, pickAiAgentConfig, settleAiAgentMemoryTicks } from '../../aiAgent/common/aiAgentConfig.js';
import { readCanvasLock } from './workflowCanvasLock.js';
import { IIoContractCanvas, ioContractBlocksRun, resolveWorkflowIoContract } from './workflowIoContract.js';
import { ILinkLabelPlacementLink, isManualLabelPosition, placeLinkLabels, WfPort } from './workflowLinkLabels.js';
import { routeLinks } from './workflowLinkRouting.js';
import { parseJsonValueText } from '../../aiAgent/common/toolArgs.js';
import { ALWAYS_LINK_CONDITIONS, checkLinkCondition, FAILED_LINK_CONDITIONS, linkConditionErrorSentence } from './workflowLinkCondition.js';
import { workflowVariableKeys } from './workflowTemplateInputs.js';
import { isRunFoldersOn, RUN_FOLDERS_AI_SETTING, RUN_FOLDERS_SETTING_KEY } from './workflowRunFolder.js';

type Json = Record<string, unknown>;

function isRecord(v: unknown): v is Json {
	return !!v && typeof v === 'object' && !Array.isArray(v);
}

function str(v: unknown): string | undefined {
	return typeof v === 'string' ? v : undefined;
}

function cut(text: string, max: number): string {
	return text.length > max ? `${text.slice(0, max)}… [${text.length - max} more characters]` : text;
}

// ---------------------------------------------------------------------------------------------------------------------
// Shapes, titles and the rules of the run engine the AI must know
// ---------------------------------------------------------------------------------------------------------------------

export type WorkflowNodeShape = 'circle' | 'round-rect' | 'rect' | 'diamond';

/** The plain names the AI may use for a node's shape, and the canvas shape each one is. */
export const AI_NODE_SHAPES: Readonly<Record<string, WorkflowNodeShape>> = {
	start: 'circle', end: 'circle', circle: 'circle',
	step: 'round-rect', 'round-rect': 'round-rect', rect: 'rect',
	decision: 'diamond', diamond: 'diamond'
};

/** Link conditions that always pass / pass only when the node before failed or was rejected (`_evaluateCondition`). */
export const ALWAYS_CONDITIONS: readonly string[] = ALWAYS_LINK_CONDITIONS;
export const FAILED_CONDITIONS: readonly string[] = FAILED_LINK_CONDITIONS;

/** CI-167: a link that a failed node follows (its error branch) instead of failing the run: the condition "fail" (any case). */
export function isFailLinkLabel(label: unknown): boolean {
	return typeof label === 'string' && label.trim().toLowerCase() === 'fail';
}

/** Titles that make a node added WITHOUT a shape a circle (a drawing default only; runs never read titles, CI-117). */
const END_TITLES = new Set(['end', 'stop', 'exit', 'finish', 'quit']);

type ShapeLink = { readonly from?: unknown; readonly to?: unknown };
const isMarkerCircle = (n: { type?: unknown; pipeline?: unknown; imports?: unknown }): boolean =>
	isMarkerNode({ id: '', type: String(n.type ?? ''), pipeline: Array.isArray(n.pipeline) ? n.pipeline : undefined, imports: Array.isArray(n.imports) ? n.imports : undefined });

/**
 * CI-117: the Start node by shape only (its title is not read): a circle with no cards that nothing links to and that
 * links on (or is the only node).
 */
export function isStartNode(n: { id?: unknown; type?: unknown; pipeline?: unknown; imports?: unknown }, links: readonly ShapeLink[], nodeCount = 2): boolean {
	if (!isMarkerCircle(n)) {
		return false;
	}
	const id = String(n.id);
	return !links.some(l => String(l.to) === id) && (nodeCount === 1 || links.some(l => String(l.from) === id));
}

/** CI-117: an End node by shape only: a circle with no cards and no outgoing link (its title is not read). */
export function isEndNode(n: { id?: unknown; type?: unknown; pipeline?: unknown; imports?: unknown }, links: readonly ShapeLink[]): boolean {
	return isMarkerCircle(n) && !links.some(l => String(l.from) === String(n.id));
}

/** CI-145: whether a node holds an enabled Action Buttons card (the only thing that makes a run wait for a person). */
function hasButtonCard(n: Json): boolean {
	return (Array.isArray(n.pipeline) ? n.pipeline : []).some(step => isRecord(step) && step.disabled !== true && isRecord(step.component) && step.component.disabled !== true && String(step.component.type || '') === 'button_group');
}

/** The plain shape name the AI reads (start / end / step / decision / rect / circle). */
function aiShapeName(n: Json, links: readonly ShapeLink[], nodeCount: number): string {
	switch (n.type) {
		case 'circle': return isStartNode(n, links, nodeCount) ? 'start' : isEndNode(n, links) ? 'end' : 'circle';
		case 'diamond': return 'decision';
		case 'rect': return 'rect';
		default: return 'step';
	}
}

/** Card types the AI may put into a node: the components usable in workflow nodes (component registry). */
export function aiWorkflowCardTypes(): string[] {
	return NODE_CARD_TYPES.filter(t => !!getComponentSpec(t));
}

const NODE_CARD_TYPES = [
	'parameters', 'output', 'python', 'shell', 'http_request', 'prompt', 'ai_agent', 'browser', 'git', 'ssh', 'button_group',
	'sub_workflow', 'table', 'tts', 'display', 'run_tickets', 'create_tickets', 'get_outputs', 'get_ticket', 'get_tickets', 'schedule'
];

/** AI-17: what a Data Table card is in a node, and what to take instead. */
const TABLE_CARD_IN_NODE = 'In a workflow node it reads a SQLite file, and only the user chooses the file, in the card on the canvas. To show a fixed list, use a Display card. For rows people work with, create a ticket whose template has a Data Table.';

/**
 * The tables an SQL text of a Data Table card without a database file reads although nothing makes them: the card then has
 * only its own list (`own`), and what the text itself builds. Strings and comments are no SQL, and "json_each(...)" is a
 * function; a {variable} is not known yet.
 */
function tablesNotThere(sql: string, own: string): string[] {
	const text = sql.replace(/'(?:[^']|'')*'/g, `''`).replace(/--[^\n]*|\/\*[^]*?\*\//g, ' ');
	const name = '(?:\\w+\\s*\\.\\s*)?("[^"]+"|`[^`]+`|\\[[^\\]]+\\]|[\\p{L}\\p{N}_]+(?![\\p{L}\\p{N}_]))';
	const names = (before: string, after: string) => [...text.matchAll(new RegExp(`${before}\\s*${name}${after}`, 'giu'))].map(m => m[1].replace(/^["`[]|["`\]]$/g, ''));
	const key = (table: string) => table.replace(/[^\p{L}\p{N}]+/gu, '').toLowerCase();
	const made = new Set([own, ...names('(?:\\bwith(?:\\s+recursive)?\\b|,)', '\\s*(?:\\([^)]*\\)\\s*)?as\\s*(?:(?:not\\s+)?materialized\\s*)?\\('), ...names('\\bcreate\\s+(?:temp(?:orary)?\\s+)?(?:table|view)\\s+(?:if\\s+not\\s+exists\\b)?', '')].map(key));
	return [...new Set(names('(?<!\\bdistinct\\s+)\\b(?:from|join|into)\\b', '(?!\\s*\\()'))].filter(t => !made.has(key(t)) && !/^(?:sqlite_|select$|values$)/i.test(t));
}

/** Cards that run as a built-in Python call (their step carries the call; see the canvas' `_syncComponentStepMetadata`). */
const BUILTIN_CALL_TYPES = new Set(['create_tickets', 'run_tickets', 'get_outputs', 'get_ticket', 'get_tickets', 'display']);
/** Cards with no output variable of their own. */
const NO_VARIABLE_TYPES = new Set(['parameters', 'output', 'display']);

// ---------------------------------------------------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------------------------------------------------

/** Card settings the AI reads: the settings it may write plus the structured ones it needs to understand a card. */
const STRUCTURED_SETTINGS = ['parameters', 'outputSpecs', 'buttons'];
const SETTING_TEXT_MAX = 600;

function cardSettingsForAi(comp: Json): Json {
	const type = String(comp.type || '');
	const names = new Set<string>([...getAiConfigProps(type).map(p => p.name), ...STRUCTURED_SETTINGS]);
	['outputVariableName', 'disabled', 'ignoreError', 'required'].forEach(n => names.delete(n));
	const masked = maskCardValueObjectForAi(comp) as Json;
	const out: Json = {};
	for (const name of names) {
		const v = masked[name];
		if (v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0) || (isRecord(v) && Object.keys(v).length === 0)) {
			continue;
		}
		if (typeof v === 'string') {
			out[name] = cut(v, SETTING_TEXT_MAX);
		} else {
			const text = JSON.stringify(v);
			out[name] = text.length > SETTING_TEXT_MAX * 2 ? cut(text, SETTING_TEXT_MAX * 2) : v;
		}
	}
	return out;
}

export interface IAiWorkflowCard {
	readonly id: string;
	readonly title: string;
	readonly type: string;
	readonly variable?: string;
	readonly disabled?: boolean;
	readonly ignore_error?: boolean;
	readonly settings: Json;
}

export interface IAiWorkflowNode {
	readonly id: string;
	readonly title: string;
	readonly shape: string;
	readonly description?: string;
	readonly position: { readonly x: number; readonly y: number };
	readonly size: { readonly width: number; readonly height: number };
	readonly cards: IAiWorkflowCard[];
	/** Pipeline steps that are not cards (older Python lines / variable steps), shown as the canvas shows them. */
	readonly other_steps?: { readonly id: string; readonly kind: string; readonly text: string; readonly disabled?: boolean }[];
	readonly variables?: { readonly name: string; readonly initial_value?: string; readonly expression?: string }[];
	readonly imported_tickets?: { readonly type: string; readonly name: string }[];
	/** CI-145: the node has an Action Buttons card: a run waits there until a person clicks one of its buttons. */
	readonly waits_for_person?: true;
}

export interface IAiWorkflowLink {
	readonly id: string;
	readonly from: string;
	readonly to: string;
	readonly condition?: string;
}

export interface IAiWorkflowWarning {
	readonly problem: 'no_start' | 'several_starts' | 'unreachable' | 'dead_end' | 'loop_without_exit' | 'loop_without_condition' | 'dangling_link' | 'person_step_without_buttons' | 'decision_without_conditions' | 'missing_setting' | 'duplicate_variable' | 'empty_step' | 'multiple_outputs' | 'unclear_input' | 'sub_workflow_cycle' | 'agent_missing_permission' | 'bad_condition' | 'unknown_variable';
	readonly message: string;
	readonly node?: string;
	readonly link?: string;
	/** CI-167: the card id (agent_missing_permission). */
	readonly card?: string;
	/** CI-167: the settings that fix it (agent_missing_permission: {agentTools, agentScope?}), for update_card. */
	readonly fix?: Readonly<Record<string, unknown>>;
}

/** A node of the canvas file as the canvas loads it (same defaults as `_loadFlowchartData`). */
function normalizeNode(n: Json, idx: number): Json {
	const t = n.type;
	const circle = t === 'circle' || t === 'start';
	const diamond = t === 'diamond' || t === 'decision';
	const pos = isRecord(n.position) ? n.position : {};
	return {
		...n,
		id: String(n.id || `node-${idx}`),
		type: circle ? 'circle' : diamond ? 'diamond' : t === 'rect' ? 'rect' : 'round-rect',
		x: typeof n.x === 'number' ? n.x : typeof pos.x === 'number' ? pos.x : 80 + idx * 150,
		y: typeof n.y === 'number' ? n.y : typeof pos.y === 'number' ? pos.y : 150,
		width: typeof n.width === 'number' ? n.width : circle ? 64 : diamond ? 120 : 180,
		height: typeof n.height === 'number' ? n.height : circle ? 64 : diamond ? 120 : 80,
		label: String(n.label ?? n.name ?? n.id ?? 'Node')
	};
}

function normalizeLink(l: Json, idx: number): Json {
	const label = str(l.label) ?? str(l.condition);
	const out: Json = {
		...l,
		id: String(l.id || `link-${idx}`),
		from: String(l.from || l.fromNodeId || l.source || ''),
		to: String(l.to || l.toNodeId || l.target || ''),
		style: (l.style === 'arrow-double' || l.style === 'arrow-none' || l.style === 'dashed') ? l.style : 'arrow-single'
	};
	delete out.fromNodeId; delete out.toNodeId; delete out.source; delete out.target;
	if (label !== undefined && label !== '') {
		out.label = label;
		out.condition = label;
	} else {
		delete out.label;
		delete out.condition;
	}
	return out;
}

/** The canvas file normalized the way the canvas loads it (`links` / `connections` / `edges`), other keys kept. */
export function normalizeCanvasFile(raw: unknown): Json & { nodes: Json[]; links: Json[] } {
	const parsed: Json = isRecord(raw) ? JSON.parse(JSON.stringify(raw)) : {};
	normalizeLegacyFieldTypes(parsed);
	const rawNodes = Array.isArray(parsed.nodes) ? parsed.nodes.filter(isRecord) : [];
	const rawLinks = (Array.isArray(parsed.links) ? parsed.links : Array.isArray(parsed.connections) ? parsed.connections : Array.isArray(parsed.edges) ? parsed.edges : []).filter(isRecord);
	delete parsed.connections;
	delete parsed.edges;
	return { ...parsed, nodes: rawNodes.map(normalizeNode), links: rawLinks.map(normalizeLink) };
}

function cardOfStep(step: Json): IAiWorkflowCard | undefined {
	const comp = isRecord(step.component) ? step.component : undefined;
	if (!comp) {
		return undefined;
	}
	const type = String(comp.type || '');
	const variable = NO_VARIABLE_TYPES.has(type) ? undefined : (str(comp.outputVariableName) || generateSmartPythonVarName(String(comp.label || comp.id || ''), type));
	return {
		id: String(comp.id || step.id || ''),
		title: String(comp.label || step.label || ''),
		type,
		...(variable ? { variable } : {}),
		...((step.disabled === true || comp.disabled === true) ? { disabled: true } : {}),
		...(comp.ignoreError === true ? { ignore_error: true } : {}),
		settings: cardSettingsForAi(comp)
	};
}

/** The canvas as the AI reads it. `kind`: which file it came from. */
export function describeWorkflowForAi(raw: unknown, kind: 'workflow' | 'sub_workflow'): Json {
	const data = normalizeCanvasFile(raw);
	const lock = readCanvasLock(raw);
	const nodes: IAiWorkflowNode[] = data.nodes.map(n => {
		const pipeline = Array.isArray(n.pipeline) ? n.pipeline.filter(isRecord) : [];
		const cards: IAiWorkflowCard[] = [];
		const other: { id: string; kind: string; text: string; disabled?: boolean }[] = [];
		for (const step of pipeline) {
			const card = cardOfStep(step);
			if (card) {
				cards.push(card);
			} else {
				const text = step.type === 'run_ticket' ? `run ticket ${String(step.ticketName || '')}${step.parameters ? ` (${String(step.parameters)})` : ''}` : String(step.expression || step.label || step.functionName || '');
				other.push({ id: String(step.id || ''), kind: String(step.type || 'step'), text: cut(text, SETTING_TEXT_MAX), ...(step.disabled === true ? { disabled: true } : {}) });
			}
		}
		const vars = (Array.isArray(n.outputVariables) ? n.outputVariables : isRecord(n.outputVariable) ? [n.outputVariable] : []).filter(isRecord);
		const imports = (Array.isArray(n.imports) ? n.imports : []).filter(isRecord);
		const title = String(n.label);
		const pause = hasButtonCard(n);
		return {
			id: String(n.id),
			title,
			shape: aiShapeName(n, data.links, data.nodes.length),
			...(str(n.description)?.trim() ? { description: str(n.description) } : {}),
			position: { x: Math.round(Number(n.x)), y: Math.round(Number(n.y)) },
			size: { width: Math.round(Number(n.width)), height: Math.round(Number(n.height)) },
			cards,
			...(other.length ? { other_steps: other } : {}),
			...(vars.length ? { variables: vars.map(v => ({ name: String(v.name || '').replace(/^@/, ''), ...(str(v.initialValue) ? { initial_value: str(v.initialValue) } : {}), ...(str(v.expression) ? { expression: str(v.expression) } : {}) })) } : {}),
			...(imports.length ? { imported_tickets: imports.map(i => ({ type: String(i.type || 'ticket'), name: String(i.name || '') })) } : {}),
			...(pause ? { waits_for_person: true as const } : {})
		};
	});
	const links: IAiWorkflowLink[] = data.links.map(l => ({ id: String(l.id), from: String(l.from), to: String(l.to), ...(str(l.label) ? { condition: str(l.label) } : {}) }));
	const start = data.nodes.find(n => isStartNode(n, data.links, data.nodes.length));
	return {
		kind,
		locked: lock.locked,
		...(lock.locked && lock.lockedBy ? { locked_by: lock.lockedBy } : {}),
		...(lock.locked && lock.lockedAt ? { locked_at: lock.lockedAt } : {}),
		start_node: start ? String(start.id) : null,
		// CI-155: workflow settings (a Sub-Workflow runs in the run folder of the workflow that calls it)
		...(kind === 'workflow' ? { settings: { [RUN_FOLDERS_AI_SETTING]: isRunFoldersOn(raw) } } : {}),
		node_count: nodes.length,
		link_count: links.length,
		nodes,
		links,
		warnings: checkWorkflowGraph(data)
	};
}

// ---------------------------------------------------------------------------------------------------------------------
// Graph check
// ---------------------------------------------------------------------------------------------------------------------

/** Strongly connected components (Tarjan) of the node graph; only the ones that are loops (2+ nodes, or a self link). */
function loopsOf(ids: readonly string[], out: ReadonlyMap<string, readonly string[]>): string[][] {
	let index = 0;
	const idx = new Map<string, number>();
	const low = new Map<string, number>();
	const stack: string[] = [];
	const on = new Set<string>();
	const result: string[][] = [];
	const visit = (v: string) => {
		idx.set(v, index);
		low.set(v, index);
		index++;
		stack.push(v);
		on.add(v);
		for (const w of out.get(v) ?? []) {
			if (!idx.has(w)) {
				visit(w);
				low.set(v, Math.min(low.get(v)!, low.get(w)!));
			} else if (on.has(w)) {
				low.set(v, Math.min(low.get(v)!, idx.get(w)!));
			}
		}
		if (low.get(v) === idx.get(v)) {
			const comp: string[] = [];
			let w: string;
			do {
				w = stack.pop()!;
				on.delete(w);
				comp.push(w);
			} while (w !== v);
			if (comp.length > 1 || (out.get(v) ?? []).includes(v)) {
				result.push(comp.reverse());
			}
		}
	};
	for (const id of ids) {
		if (!idx.has(id)) {
			visit(id);
		}
	}
	return result;
}

/** The problems of a canvas a person should know about (none of them stops a save). */
export function checkWorkflowGraph(raw: unknown): IAiWorkflowWarning[] {
	const data = normalizeCanvasFile(raw);
	const warnings: IAiWorkflowWarning[] = [];
	const byId = new Map(data.nodes.map(n => [String(n.id), n]));
	const title = (id: string) => `'${String(byId.get(id)?.label ?? id)}' (${id})`;
	const out = new Map<string, string[]>();
	const incoming = new Map<string, number>();
	for (const l of data.links) {
		const from = String(l.from);
		const to = String(l.to);
		if (!byId.has(from) || !byId.has(to)) {
			warnings.push({ problem: 'dangling_link', link: String(l.id), message: `Link ${String(l.id)} connects ${from || '(nothing)'} -> ${to || '(nothing)'}, but ${!byId.has(from) ? from || 'its start' : to || 'its end'} is not a node of this canvas; remove it.` });
			continue;
		}
		out.set(from, [...(out.get(from) ?? []), to]);
		incoming.set(to, (incoming.get(to) ?? 0) + 1);
	}
	if (data.nodes.length === 0) {
		return warnings;
	}
	const starts = data.nodes.filter(n => isStartNode(n, data.links, data.nodes.length));
	if (starts.length === 0) {
		warnings.push({ problem: 'no_start', message: 'There is no Start node (a circle with no cards that links to the first step; its title does not matter). A run then starts at the nodes no link points to. Add one and link it to the first step.' });
	} else if (starts.length > 1) {
		warnings.push({ problem: 'several_starts', message: `There are ${starts.length} Start nodes (${starts.map(s => String(s.id)).join(', ')}); a run uses only one of them. Keep one.` });
	}
	// reachable from the Start node (or, without one, from the nodes no link points to)
	const roots = starts.length > 0 ? [String(starts[0].id)] : data.nodes.filter(n => !incoming.get(String(n.id))).map(n => String(n.id));
	const seen = new Set<string>(roots);
	const queue = [...roots];
	while (queue.length) {
		const v = queue.shift()!;
		for (const w of out.get(v) ?? []) {
			if (!seen.has(w)) {
				seen.add(w);
				queue.push(w);
			}
		}
	}
	for (const n of data.nodes) {
		const id = String(n.id);
		if (!seen.has(id) && !isStartNode(n, data.links, data.nodes.length)) {
			warnings.push({ problem: 'unreachable', node: id, message: `Node ${title(id)} can never run: no path from Start leads to it. Link a node to it, or remove it.` });
		}
	}
	for (const n of data.nodes) {
		const id = String(n.id);
		if (!(out.get(id)?.length) && !isEndNode(n, data.links) && data.nodes.length !== 1) {
			warnings.push({ problem: 'dead_end', node: id, message: `Node ${title(id)} has no outgoing link, so the run stops there. Link it to the next step or to an End node.` });
		}
	}
	// loops: every loop needs a way out, and the way out needs a condition (otherwise the loop and the exit both run)
	const linkLabel = new Map<string, string[]>();
	for (const l of data.links) {
		const key = `${String(l.from)}\u0000${String(l.to)}`;
		linkLabel.set(key, [...(linkLabel.get(key) ?? []), String(l.label ?? '').trim()]);
	}
	for (const loop of loopsOf(data.nodes.map(n => String(n.id)), out)) {
		const inLoop = new Set(loop);
		const names = loop.map(id => String(byId.get(id)?.label ?? id)).join(' -> ');
		const exits = loop.flatMap(v => (out.get(v) ?? []).filter(w => !inLoop.has(w)).map(w => ({ v, w })));
		if (exits.length === 0) {
			warnings.push({ problem: 'loop_without_exit', node: loop[0], message: `The loop ${names} -> ${String(byId.get(loop[0])?.label ?? loop[0])} has no way out: no link leaves it, so it runs until the step limit. Add a link out of it with an exit condition (e.g. "i >= 3").` });
			continue;
		}
		const conditioned = loop.some(v => (out.get(v) ?? []).some(w => (linkLabel.get(`${v}\u0000${w}`) ?? []).some(lbl => lbl && !ALWAYS_CONDITIONS.includes(lbl.toLowerCase()))));
		if (!conditioned) {
			warnings.push({ problem: 'loop_without_condition', node: loop[0], message: `The loop ${names} has no condition on its links: the way back and the way out both run every time, so it never stops. Put a condition on the link back (e.g. "i < 3") and the opposite one on the way out (e.g. "i >= 3").` });
		}
	}
	for (const n of data.nodes) {
		const id = String(n.id);
		const outs = data.links.filter(l => String(l.from) === id && byId.has(String(l.to)));
		if (n.type === 'diamond' && outs.length >= 2 && outs.every(l => !String(l.label ?? '').trim())) {
			warnings.push({ problem: 'decision_without_conditions', node: id, message: `Decision ${title(id)} has ${outs.length} outgoing links without conditions: all of them run at the same time. Write a condition on each link.` });
		}
		// CI-196 (ANYAG-0856): the CI-146 "a person should act here" warning that read phrases of titles and descriptions
		// was removed (word lists); the build guide tells the AI that only an Action Buttons card makes a run wait
	}
	// cards: required settings, one output variable per name in the whole workflow
	const varOwner = new Map<string, string>();
	for (const n of data.nodes) {
		const id = String(n.id);
		for (const step of (Array.isArray(n.pipeline) ? n.pipeline : []).filter(isRecord)) {
			const comp = isRecord(step.component) ? step.component : undefined;
			if (!comp || step.disabled === true || comp.disabled === true) {
				continue;
			}
			const type = String(comp.type || '');
			const settings: Json = {};
			for (const p of getAiConfigProps(type)) {
				if (comp[p.name] !== undefined) {
					settings[p.name] = comp[p.name];
				}
			}
			const missing = validateComponentConfig(type, settings, { writableRoles: ['config'], checkRequired: true }).filter(e => e.code === 'required');
			for (const m of missing) {
				warnings.push({ problem: 'missing_setting', node: id, message: `Card '${String(comp.label || '')}' in node ${title(id)} has no ${m.prop} yet; it fails when it runs. Fill it in (update_card) or leave the node as a plan for now.` });
			}
			if (type === 'table' && !String(comp.tableDbPath ?? '').trim()) {
				// AI-17: without a file a run stops at this card, unless its query needs none
				const sql = String(comp.tableSqlQuery ?? '').trim();
				const notThere = tablesNotThere(sql, String(comp.tableDbTableName || comp.label || ''));
				if (!sql || notThere.length) {
					warnings.push({ problem: 'missing_setting', node: id, message: `Card '${String(comp.label || '')}' in node ${title(id)} has no database file${notThere.length ? `, so there is no table ${notThere.map(t => `"${t}"`).join(', ')} its query could read` : ''}; it fails when it runs. ${TABLE_CARD_IN_NODE} Take the card out (remove_card), or tell the user to choose the file.` });
				}
			}
			if (type === 'ai_agent') {
				// CI-167: a goal that needs permissions the card does not have fails when it runs: say so with the fix
				const problem = aiAgentPermissionProblem(comp, true, String(comp.label || 'AI Agent'), id);
				if (problem) {
					warnings.push({ problem: 'agent_missing_permission', node: id, card: String(comp.id || comp.label || ''), message: `Node ${title(id)}: ${problem.message}`, fix: problem.fixSettings });
				}
			}
			const card = cardOfStep(step);
			if (card?.variable) {
				const other = varOwner.get(card.variable);
				if (other && other !== `${id}#${card.id}`) {
					warnings.push({ problem: 'duplicate_variable', node: id, message: `Two cards publish the variable {${card.variable}} (one of them in node ${title(id)}); the later one overwrites the other. Give one of them another variable.` });
				} else {
					varOwner.set(card.variable, `${id}#${card.id}`);
				}
			}
		}
	}
	// CI-174: a condition a run cannot work out stops the run there (NameError / SyntaxError)
	const known = workflowVariableKeys(data);
	// AI-24: a Display card is Python too: a name nothing sets stops the run there (NameError). All Python of a run shares
	// its names: functions, imports and loop names of a Python card count, and so do the names every run starts with.
	const python = new Set(['context', 'ticket_context', 'any_agent_context']);
	for (const step of data.nodes.flatMap(n => Array.isArray(n.pipeline) ? n.pipeline : []).filter(isRecord)) {
		const code = isRecord(step.component) && step.component.type === 'python' ? String(step.component.pythonCode ?? step.component.defaultContent ?? '') : '';
		pythonLocalNames(`${String(step.expression ?? '')}\n${code}`).forEach(name => python.add(name));
	}
	for (const n of data.nodes) {
		const cards = (Array.isArray(n.pipeline) ? n.pipeline : []).filter(isRecord).filter(s => s.disabled !== true && isRecord(s.component) && s.component.disabled !== true);
		for (const step of cards) {
			const comp = step.component as Json;
			const wrong = String(comp.type) === 'display' ? displayVariables(String(comp.wfDisplayValue ?? '')).filter(v => !known.has(variableKey(v)) && !python.has(variableKey(v))) : [];
			if (wrong.length) {
				const here = cards.filter(s => s !== step).map(s => cardOfStep(s)?.variable).filter(v => !!v).map(v => `{${v}}`);
				warnings.push({ problem: 'unknown_variable', node: String(n.id), message: `Card '${String(comp.label || '')}' in node ${title(String(n.id))} shows ${wrong.map(v => `{${v}}`).join(', ')}, but nothing in this workflow sets ${wrong.length > 1 ? 'them' : 'it'}: a run stops at this card. Correct the name (update_card, wfDisplayValue).${here.length ? ` The cards of this node set ${here.join(', ')}.` : ''}` });
			}
		}
	}
	for (const l of data.links) {
		const cond = String(l.label ?? '').trim();
		const bad = cond && byId.has(String(l.from)) ? checkLinkCondition(cond, known) : undefined;
		if (bad) {
			warnings.push({ problem: 'bad_condition', link: String(l.id), message: `Link ${String(l.id)} (${title(String(l.from))} -> ${title(String(l.to))}): ${linkConditionErrorSentence(cond)} (${bad.reason}.)` });
		}
	}
	warnings.push(...runBlockingContractWarnings(data));
	return warnings;
}

/**
 * CI-146: the checks that stop a run before it starts, from the run engine's own code (workflowIoContract.ts, the same
 * check as the canvas' WORKFLOW I/O CONTRACT panel): with an Inputs or Output card in the workflow, a full run needs
 * ONE Input node and ONE final Output node.
 */
function runBlockingContractWarnings(data: { nodes: Json[]; links: Json[] }): IAiWorkflowWarning[] {
	const canvas = data as unknown as IIoContractCanvas;
	const contract = resolveWorkflowIoContract(canvas);
	if (!ioContractBlocksRun(canvas, contract)) {
		return [];
	}
	const out: IAiWorkflowWarning[] = [];
	if (contract.outputError) {
		out.push({ problem: 'multiple_outputs', message: `A run will NOT start: ${contract.outputError} (the canvas' WORKFLOW I/O CONTRACT shows ERROR). Keep the Output card in ONE final step: let the branches meet in one last step that holds the Output card, and report errors in the other branch without an Output card (e.g. a Display or Python card).` });
	}
	if (contract.inputError) {
		out.push({ problem: 'unclear_input', message: `A run will NOT start: ${contract.inputError} (the canvas' WORKFLOW I/O CONTRACT shows ERROR). Link Start to ONE first step and put the Inputs card there.` });
	}
	return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// Editing
// ---------------------------------------------------------------------------------------------------------------------

/** CI-147: the operations that work on a selection (several nodes / a link / cards), see {@link SELECTION_OPS}. */
export type WorkflowSelectionOpName = 'split_node' | 'merge_nodes' | 'insert_node' | 'duplicate_nodes' | 'align_nodes' | 'distribute_nodes' | 'layout_nodes' | 'move_card' | 'copy_card' | 'update_link' | 'add_loop' | 'add_branch';
export type WorkflowEditOpName = 'add_node' | 'update_node' | 'remove_node' | 'add_link' | 'remove_link' | 'set_link_condition' | 'add_card' | 'update_card' | 'remove_card' | 'set_workflow_settings' | WorkflowSelectionOpName;
export const WORKFLOW_EDIT_OPS: readonly WorkflowEditOpName[] = ['add_node', 'update_node', 'remove_node', 'add_link', 'remove_link', 'set_link_condition', 'add_card', 'update_card', 'remove_card', 'split_node', 'merge_nodes', 'insert_node', 'duplicate_nodes', 'align_nodes', 'distribute_nodes', 'layout_nodes', 'move_card', 'copy_card', 'update_link', 'add_loop', 'add_branch', 'set_workflow_settings'];

export interface IWorkflowEditResult {
	readonly ok: boolean;
	/** The first problem (with the operation number); nothing was changed. */
	readonly error?: string;
	/** The new canvas content (ok only). */
	readonly data?: Json & { nodes: Json[]; links: Json[] };
	/** What each operation did, in order. */
	readonly done: string[];
	/** The ids the new nodes / links / cards got (the AI's own id for a node when it gave one). */
	readonly created: { readonly nodes: Record<string, string>; readonly links: string[]; readonly cards: { readonly node: string; readonly card: string; readonly title: string; readonly variable?: string; readonly model?: string }[] };
	/** Node ids placed automatically (no position given). */
	readonly placed: string[];
	/** CI-146: node ids moved down so that no two nodes overlap (a node grew when cards were added, ...). */
	readonly moved: string[];
	/** CI-169: permissions ticked on AI Agent cards by this call (low-risk needs of the goal, or the AI's own with the user's words). */
	readonly granted?: IWorkflowPermissionGrant[];
	/** CI-169: high-risk permissions an AI Agent card needs (or the AI ticked) that were NOT ticked: a person decides. */
	readonly notGranted?: IWorkflowPermissionGrant[];
	/** CI-174: conditions this call wrote that only said "go on" (Proceed, Next ...), stored as "always". */
	readonly conditionsFixed?: { readonly link: string; readonly was: string; readonly now: string }[];
	/** CI-170: limits / timeouts the AI set on cards in this call, with its reason (recorded on the card). */
	readonly limitsSet?: { readonly node: string; readonly card: string; readonly values: Record<string, number>; readonly because: string }[];
	/** CI-176: AI Agent limits the AI asked for below the defaults without the user asking: the defaults were kept. */
	readonly limitsAdjusted?: IWorkflowLimitAdjustment[];
}

/** CI-176: one AI Agent limit the AI set and the user did not ask for: it is not used (see floorAiSetAgentLimits). */
export interface IWorkflowLimitAdjustment extends IAiLimitAdjustment {
	readonly node: string;
	readonly card: string;
}

/** CI-169: one permission ticked (or not) on an AI Agent card by anyagent_edit_workflow. */
export interface IWorkflowPermissionGrant extends IAiAgentGrantItem {
	readonly node: string;
	readonly card: string;
	/** notGranted: why not, and what to tell the user. */
	readonly reason?: string;
	/** granted: "Tickets the agent may change" was set to this as well. */
	readonly agentScope?: string;
	/** CI-171: notGranted "Use other workspaces" / "Add workspaces": stop and ask the user in the chat first. */
	readonly askUserNow?: boolean;
}

export interface IWorkflowEditOptions {
	/** Unique id generator (tests pass a counter). */
	readonly newId?: (prefix: string) => string;
	/**
	 * CI-154: the templates of the workspace (global + its own). Given, a card's Ticket Type (`wfTicketType`) is stored
	 * as the template id whatever form the AI gave (id, name, other spelling), the form the card settings read; a type
	 * no template has is refused for Create Tickets / Get Tickets. Left out, the type is stored as given.
	 */
	readonly ticketTypes?: readonly ITicketTypeTemplate[];
	/** CI-203 (ANYAG-0879, D5): the user allowed the high-risk AI Agent permissions of this edit in a permission request. */
	readonly approvedByUser?: boolean;
}

/** The templates of the running applyWorkflowEdits call (it is synchronous); see IWorkflowEditOptions.ticketTypes. */
let currentTicketTypes: readonly ITicketTypeTemplate[] | undefined;
/** CI-169: the permission grants of the running applyWorkflowEdits call. */
/** CI-203: the user allowed the high-risk AI Agent permissions of this edit in a permission request (IWorkflowEditOptions.approvedByUser). */
let currentApprovedByUser = false;
let currentGrants: { granted: IWorkflowPermissionGrant[]; notGranted: IWorkflowPermissionGrant[]; limitsSet: { node: string; card: string; values: Record<string, number>; because: string }[]; limitsAdjusted: IWorkflowLimitAdjustment[] } | undefined;

/** CI-170: the settings that limit how long / how much a card may run; the AI sets them per task (limits_reason). */
export const CARD_LIMIT_SETTINGS = ['agentMaxSteps', 'agentTimeLimitSec', 'agentMaxTokens', 'shellTimeoutSec', 'httpTimeoutMs', 'pythonTimeoutSec'];

/**
 * CI-170: the AI gave limits in `settings` (and its reason in op.limits_reason): record them on the card (limitsSetBy,
 * shown on the AI Agent card while the values stay) and list them in the result. CI-176: on an AI Agent card a limit is
 * only kept when op.user_said quotes the user asking for it (floorAiSetAgentLimits); `before` holds the card's values
 * before this operation (a value sent again unchanged is not set by the AI).
 */
function recordCardLimits(node: Json, comp: Json, op: Json, before: Record<string, unknown> = {}): void {
	const given = isRecord(op.settings) ? Object.keys(op.settings).filter(k => CARD_LIMIT_SETTINGS.includes(k)) : [];
	const reason = op.limits_reason === undefined || op.limits_reason === null ? '' : String(op.limits_reason).replace(/\s+/g, ' ').trim();
	if (given.length === 0) {
		if (reason) {
			throw new EditError('"limits_reason" goes with the limit settings it explains (e.g. settings {"agentMaxSteps": 60}); none were given.');
		}
		return;
	}
	const userSaid = op.user_said === undefined || op.user_said === null ? '' : String(op.user_said).replace(/\s+/g, ' ').trim();
	const floor = String(comp.type) === 'ai_agent' ? floorAiSetAgentLimits(comp, given, { userSaid, before }) : { adjusted: [], userAsked: [], leftOut: [] };
	const where = { node: String(node.id), card: String(comp.label || comp.id) };
	for (const a of floor.adjusted) {
		currentGrants?.limitsAdjusted.push({ ...where, ...a });
	}
	const values: Record<string, number> = {};
	for (const k of given) {
		if (!floor.leftOut.includes(k) && typeof comp[k] === 'number' && Number.isFinite(comp[k])) {
			values[k] = comp[k] as number;
		}
	}
	if (Object.keys(values).length === 0) {
		return;
	}
	const oldRec = isRecord(comp.limitsSetBy) ? comp.limitsSetBy : {};
	const old = isRecord(oldRec.values) ? oldRec.values as Record<string, number> : {};
	const oldAdjusted = Array.isArray(oldRec.adjusted) ? (oldRec.adjusted as Json[]).filter(a => isRecord(a) && !given.includes(String(a.field))) : [];
	const adjusted = [...oldAdjusted, ...floor.adjusted.filter(a => values[a.field] !== undefined).map(a => ({ field: a.field, asked: a.asked, now: a.now }))];
	const because = reason || (floor.userAsked.length ? `the user said "${userSaid}"` : NO_LIMITS_REASON);
	comp.limitsSetBy = { by: 'AI (workflow builder)', because, at: new Date().toISOString(), values: { ...old, ...values }, ...(adjusted.length ? { adjusted } : {}) };
	currentGrants?.limitsSet.push({ ...where, values, because });
}

/** CI-176: the AI Agent limits a card has now (before an update_card changes them). */
function agentLimitsOf(comp: Json): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const k of AI_AGENT_LIMIT_KEYS) {
		out[k] = comp[k];
	}
	return out;
}

/** The AI Agent settings whose change makes anyagent_edit_workflow look at the card's permissions again (CI-169). */
const AGENT_PERMISSION_INPUTS = ['agentGoal', 'agentInstructions', 'agentTools', 'agentScope', 'useWorkspaceMemory'];

/**
 * CI-169: after an AI Agent card was added or changed: tick the low-risk permissions its goal needs, keep the AI's own
 * high-risk ticks only with the user's words (op.user_said), set "Whole workspace" in a node; collect what was done.
 */
function grantCardPermissions(node: Json, comp: Json, op: Json, before: readonly string[]): void {
	const userSaid = op.user_said === undefined || op.user_said === null ? undefined : String(op.user_said);
	if (String(comp.type) !== 'ai_agent') {
		if (userSaid !== undefined) {
			throw new EditError('"user_said" is only for AI Agent cards (type ai_agent): the user\'s words that allow a permission you tick.');
		}
		return;
	}
	// CI-197: a list stored before CI-197 first gets its Read memory tick from the old switch
	settleAiAgentMemoryTicks(comp, {});
	const mcpTick = personTickByAi(comp, { agentTools: before });
	if (mcpTick) {
		throw new EditError(`Card '${String(comp.label || comp.id)}': ${mcpTick}`);
	}
	const r = grantAiAgentPermissions(comp, { inWorkflowNode: true, before: normalizePermissions(before), userSaid, approvedByUser: currentApprovedByUser });
	const where = { node: String(node.id), card: String(comp.label || comp.id) };
	for (const g of r.granted) {
		currentGrants?.granted.push({ ...where, ...g, ...(r.scopeSet ? { agentScope: r.scopeSet } : {}) });
	}
	for (const g of r.notGranted) {
		currentGrants?.notGranted.push({ ...where, ...g });
	}
}

/** CI-154: the Ticket Type a card stores: the template id (see IWorkflowEditOptions.ticketTypes). */
function normalizeCardTicketType(comp: Json, type: string): void {
	const templates = currentTicketTypes;
	const raw = typeof comp.wfTicketType === 'string' ? comp.wfTicketType.trim() : '';
	if (!templates || !raw || isVariableTicketType(raw)) {
		return;
	}
	const canonical = canonicalTicketType(templates, raw);
	if (findTicketTypeTemplate(templates, raw) || isSubWorkflowTicketType(raw)) {
		comp.wfTicketType = canonical;
		return;
	}
	if (type === 'create_tickets' || type === 'get_tickets') {
		throw new EditError(`wfTicketType '${raw}': no template has this id or name. Use a template id: ${templates.filter(t => t && t.id).map(t => t.id).join(', ') || '(none)'}; or create the template first.`);
	}
}

class EditError extends Error { }

const ID_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/;
const PY_IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Node sizes the AI's nodes get (the canvas grows a node only when people resize it). */
const STEP_WIDTH = 240;
const DESCRIPTION_CHARS_PER_LINE = 38;

function stepHeight(n: Json): number {
	const desc = str(n.description)?.trim() ?? '';
	const descLines = desc ? Math.min(5, desc.split(/\n/).reduce((s, line) => s + Math.max(1, Math.ceil(line.length / DESCRIPTION_CHARS_PER_LINE)), 0)) : 0;
	const cards = Array.isArray(n.pipeline) ? n.pipeline.length : 0;
	return Math.max(80, 44 + descLines * 15 + cards * 28 + (cards ? 26 : 0));
}

function sizeFor(n: Json): { width: number; height: number } {
	switch (n.type) {
		case 'circle': return { width: 64, height: 64 };
		case 'diamond': return { width: 140, height: 140 };
		default: return { width: STEP_WIDTH, height: stepHeight(n) };
	}
}

function shapeOf(raw: unknown, title: string): WorkflowNodeShape {
	const key = String(raw ?? '').trim().toLowerCase();
	if (!key) {
		const t = title.trim().toLowerCase();
		return t === 'start' || END_TITLES.has(t) ? 'circle' : 'round-rect';
	}
	const shape = AI_NODE_SHAPES[key];
	if (!shape) {
		throw new EditError(`shape '${String(raw)}' is not one of: ${Object.keys(AI_NODE_SHAPES).join(', ')}.`);
	}
	return shape;
}

function variablesOf(raw: unknown): Json[] {
	if (!Array.isArray(raw)) {
		throw new EditError('"variables" must be a list of {name, initial_value, expression}.');
	}
	return raw.map((v, i) => {
		if (!isRecord(v) || typeof v.name !== 'string' || !PY_IDENT.test(v.name.replace(/^@/, '').trim())) {
			throw new EditError(`variables[${i}] needs a "name" that is a Python name (letters, digits, _), e.g. "attempt".`);
		}
		const initial = v.initial_value ?? v.initialValue;
		return {
			name: v.name.replace(/^@/, '').trim(),
			initialValue: initial === undefined || initial === null ? 'None' : String(initial),
			...(v.expression !== undefined && String(v.expression).trim() ? { expression: String(v.expression).trim() } : {})
		};
	});
}

function positionOf(raw: unknown): { x: number; y: number } | undefined {
	if (raw === undefined || raw === null) {
		return undefined;
	}
	if (!isRecord(raw) || typeof raw.x !== 'number' || typeof raw.y !== 'number' || !Number.isFinite(raw.x) || !Number.isFinite(raw.y)) {
		throw new EditError('"position" must be {x: number, y: number} (canvas pixels).');
	}
	return { x: Math.round(raw.x), y: Math.round(raw.y) };
}

function formatPythonArg(raw: string): string {
	const t = (raw || '').trim();
	if (!t) {
		return '""';
	}
	const single = t.match(/^\{([a-zA-Z_][a-zA-Z0-9_]*)\}$/);
	if (single) {
		return single[1];
	}
	if (/^-?\d+(\.\d+)?$/.test(t) || t === 'True' || t === 'False' || t === 'None') {
		return t;
	}
	return JSON.stringify(t);
}

function paramsArg(raw: unknown): string {
	const entries = isRecord(raw) ? Object.entries(raw).filter(([k, v]) => k.trim() && v !== undefined && v !== '') : [];
	return `{${entries.map(([k, v]) => `${JSON.stringify(k)}: ${formatPythonArg(String(v))}`).join(', ')}}`;
}

/** The Python call a built-in card's step carries (the same text the canvas writes, `_buildBuiltinComponentPythonExpression`). */
export function builtinCardExpression(comp: Json, variable: string | undefined): string {
	const v = variable || 'res';
	switch (comp.type) {
		case 'create_tickets': return `${v} = CREATE_TICKETS(\n    ticket_type=${JSON.stringify(String(comp.wfTicketType || ''))},\n    title=${JSON.stringify(String(comp.wfTicketTitle || ''))},\n    path=${JSON.stringify(String(comp.wfTicketPath || '.'))},\n    params=${paramsArg(comp.wfTicketParams)}\n)`;
		case 'run_tickets': return `${v} = RUN_TICKETS(ticket=${formatPythonArg(String(comp.wfTicketTarget || ''))}, params=${paramsArg(comp.wfTicketParams)})`;
		case 'get_outputs':
		case 'get_ticket': {
			const args = [`ticket=${formatPythonArg(String(comp.wfTicketTarget || ''))}`];
			if (String(comp.wfTicketField || '').trim()) {
				args.push(`field=${formatPythonArg(String(comp.wfTicketField))}`);
			}
			return `${v} = ${comp.type === 'get_outputs' ? 'GET_OUTPUTS' : 'GET_TICKET'}(${args.join(', ')})`;
		}
		case 'get_tickets': {
			const args: string[] = [];
			for (const [key, prop] of [['ticket_type', 'wfTicketType'], ['status', 'wfTicketStatus'], ['title', 'wfTicketTitle'], ['path', 'wfTicketPath']] as const) {
				if (comp[prop]) {
					args.push(`${key}=${JSON.stringify(String(comp[prop]))}`);
				}
			}
			return `${v} = GET_TICKETS(${args.join(', ')})`;
		}
		case 'display': {
			return `DISPLAY(${displayExpression(String(comp.wfDisplayValue || ''))})`;
		}
		default: return '';
	}
}

const PY_WORDS = new Set(['and', 'or', 'not', 'in', 'is', 'if', 'else', 'for', 'lambda', 'None', 'True', 'False']);

/**
 * CI-173: the Python expression of a Display card. wfDisplayValue is a Python expression ({x} stands for x), but a
 * builder often writes plain text with {variables} ("Created {spec_ticket} for {project}"), which is not Python and
 * failed the step with a SyntaxError. Text like that (two plain words side by side) is shown as an f-string instead.
 */
export function displayExpression(value: string): string {
	const raw = value.trim();
	if (/^[rbfu]?["']/i.test(raw)) {
		return raw.replace(/\{([a-zA-Z_][a-zA-Z0-9_]*)\}/g, (m, n) => /^f/i.test(raw) ? m : n);
	}
	const bare = raw.replace(/\{([a-zA-Z_][a-zA-Z0-9_]*)\}/g, '$1');
	const words = /([A-Za-z_][A-Za-z0-9_]*|[0-9)\]])\s+([A-Za-z_][A-Za-z0-9_]*)/g;
	let m: RegExpExecArray | null;
	let text = /[\u0080-\uffff]/.test(bare) || /[:;!?]\s|\s-\s/.test(bare);
	while (!text && (m = words.exec(bare))) {
		if (!PY_WORDS.has(m[1]) && !PY_WORDS.has(m[2])) {
			text = true;
		}
		words.lastIndex = m.index + m[1].length;
	}
	return text ? `f${JSON.stringify(raw)}` : bare;
}

/**
 * AI-24: the variables a Display card reads for certain: {x}, {x.y}, {x[0]}, {x:.2f} in its text, or a name alone. What is
 * worked out in another way (a call, a comprehension with names of its own) is left to the run.
 */
export function displayVariables(value: string): string[] {
	const expression = displayExpression(value);
	if (/^[A-Za-z_]\w*$/.test(expression)) {
		return PY_WORDS.has(expression) ? [] : [expression];
	}
	if (!/^f/i.test(expression) && /^\w?["']/.test(expression)) {
		// a plain text: nothing is filled in
		return [];
	}
	const text = (/^f["']/i.test(expression) ? expression : value).replace(/\{\{|\}\}/g, '');
	return [...new Set([...text.matchAll(/\{\s*([A-Za-z_]\w*)\s*(?:[.[:!][^{}]*)?\}/g)].map(m => m[1]))];
}

/** The step fields the canvas derives from its card (`_syncComponentStepMetadata`). */
function syncStep(step: Json): void {
	const comp = step.component as Json;
	const type = String(comp.type);
	const variable = NO_VARIABLE_TYPES.has(type) ? undefined : String(comp.outputVariableName || generateSmartPythonVarName(String(comp.label || comp.id), type));
	if (variable && !comp.outputVariableName) {
		comp.outputVariableName = variable;
	}
	step.label = comp.label;
	step.functionName = type.toUpperCase();
	if (variable) {
		step.targetVariable = variable;
	} else {
		delete step.targetVariable;
	}
	if (BUILTIN_CALL_TYPES.has(type)) {
		step.type = 'call_function';
		step.expression = builtinCardExpression(comp, variable);
	} else {
		step.type = 'component';
		step.expression = variable ? `${variable} = ${String(comp.label)} (${getComponentSpec(type)?.displayName ?? type})` : `${String(comp.label)} (${getComponentSpec(type)?.displayName ?? type})`;
	}
	if (comp.disabled === true) {
		step.disabled = true;
	} else {
		delete step.disabled;
	}
}

/** CI-219: the step of a card brought in line with its component (label, function, variable, Python call). */
export function syncWorkflowCardStep(step: Json): void {
	syncStep(step);
}

/** Defaults a new card of a type starts with (as the canvas' "Node Components" palette adds it). */
function cardDefaults(type: string, newId: (p: string) => string): Json {
	switch (type) {
		case 'python': return { pythonCode: '# Write Python automation script here\nOUTPUT = None\n' };
		case 'prompt': return { promptThinking: 'medium' }; // CI-273: Standard on a new card
		case 'shell': return { shellScript: '', shellTimeoutSec: 120 };
		case 'http_request': return { httpUrl: '', httpMethod: 'GET', httpAuthType: 'none', httpBodyType: 'none', httpBodyContent: '', httpHeaders: [{ key: 'Accept', value: 'application/json', enabled: true }], httpParams: [], httpTimeoutMs: 30000 };
		case 'git': return { gitCommand: 'status', gitRepoPath: '' };
		case 'button_group': return { buttons: [{ id: newId('btn'), label: 'Approve', color: '#10b981' }, { id: newId('btn'), label: 'Reject', color: '#ef4444' }] };
		case 'parameters': return { parameters: [] };
		case 'output': return { outputSpecs: [] };
		case 'table': return { tableColumns: [{ id: newId('col'), name: 'id', label: 'id', dataType: 'INTEGER', primaryKey: true, nullable: false }, { id: newId('col'), name: 'name', label: 'name', dataType: 'TEXT', primaryKey: false, nullable: true }], tableRows: [], tableDbEngine: 'sqlite', tableAutoSyncDb: false, tableAutoWriteDb: false };
		case 'ssh': return { sshHost: '', sshPort: 22, sshUser: 'root', sshCwd: '~', sshCommands: ['pwd'], sshOutputLines: 50 };
		case 'create_tickets': return { wfTicketType: '', wfTicketTitle: 'New Ticket', wfTicketPath: '.', wfTicketParams: {} };
		case 'run_tickets': case 'get_outputs': case 'get_ticket': return { wfTicketTarget: '', wfTicketParams: {} };
		case 'display': return { wfDisplayValue: '' };
		case 'schedule': return { scheduleTimes: ['09:00'], scheduleRepeat: 'daily', scheduleWeekdays: [], scheduleMonthDays: [], schedulePaused: false };
		default: return {};
	}
}

/** What of a Data Table card only the user sets, in the card on the canvas. */
const TABLE_CARD_BY_USER: readonly string[] = ['tableColumns', 'tableRows', 'tableDbPath', 'tableDbTableName'];

/**
 * Applies the card `settings` the AI gave: the writable settings of the type (validated like the template tool: secrets
 * only as {{credential:...}} or {variables}) plus the structured lists `parameters` (Inputs), `outputSpecs` (Output) and
 * `buttons` (Action Buttons) in plain form.
 */
function applySettings(comp: Json, type: string, settings: unknown, newId: (p: string) => string): void {
	if (settings === undefined || settings === null) {
		return;
	}
	if (!isRecord(settings)) {
		throw new EditError('"settings" must be an object of card settings, e.g. {"pythonCode": "OUTPUT = 1"}.');
	}
	const plain: Json = {};
	for (const [k, v] of Object.entries(settings)) {
		if (k === 'allowAiPress') {
			// CI-145: only a person decides whether the AI may press the buttons
			throw new EditError('"allowAiPress" ("Let the AI press these buttons") can only be set by a person in the card\'s settings; the AI cannot set it. Leave it out (default off) and tell the user they can turn it on.');
		}
		if (type === 'table' && TABLE_CARD_BY_USER.includes(k)) {
			throw new EditError(`"${k}" of a Data Table card cannot be set with this tool. ${TABLE_CARD_IN_NODE}`);
		}
		if (k === 'parameters' && type === 'parameters') {
			if (!Array.isArray(v)) {
				throw new EditError('Inputs "parameters" must be a list of {name, default_value, description}.');
			}
			comp.parameters = v.map((p, i) => {
				if (!isRecord(p) || typeof p.name !== 'string' || !PY_IDENT.test(p.name.trim())) {
					throw new EditError(`parameters[${i}] needs a "name" that is a Python name.`);
				}
				const def = p.default_value ?? p.defaultValue;
				return { id: newId('param'), name: p.name.trim(), defaultValue: def === undefined || def === null ? '' : String(def), description: String(p.description ?? '') };
			});
		} else if (k === 'outputSpecs' && type === 'output') {
			if (!Array.isArray(v)) {
				throw new EditError('Output "outputSpecs" must be a list of {name, value}, e.g. {"name": "summary", "value": "{summary_text}"}.');
			}
			comp.outputSpecs = v.map((s, i) => {
				const name = isRecord(s) ? String(s.name ?? s.varName ?? s.fieldKey ?? s.label ?? '').trim() : '';
				if (!PY_IDENT.test(name)) {
					throw new EditError(`outputSpecs[${i}] needs a "name" that is a Python name.`);
				}
				const value = isRecord(s) ? String(s.value ?? s.sourceExpression ?? `{${name}}`) : '';
				return { fieldKey: name, label: name, varName: name, enabled: true, isCustom: true, defaultFormat: 'text', sourceExpression: value };
			});
		} else if (k === 'buttons' && type === 'button_group') {
			if (!Array.isArray(v) || v.length === 0) {
				throw new EditError('Action Buttons "buttons" must be a list of {label, color}.');
			}
			comp.buttons = v.map((b, i) => {
				const label = isRecord(b) ? String(b.label ?? '').trim() : String(b ?? '').trim();
				if (!label) {
					throw new EditError(`buttons[${i}] needs a "label".`);
				}
				return { id: newId('btn'), label, ...(isRecord(b) && typeof b.color === 'string' ? { color: b.color } : {}) };
			});
		} else {
			plain[k] = v;
		}
	}
	const errors = validateComponentConfig(type, plain, { writableRoles: ['config'], checkRequired: false, aiWrite: true, label: String(comp.label || type) });
	if (errors.length > 0) {
		throw new EditError(errors.map(e => e.message).join(' '));
	}
	const props = new Map<string, IComponentConfigProp>(getAiConfigProps(type).map(p => [p.name, p]));
	for (const [k, v] of Object.entries(plain)) {
		const prop = props.get(k);
		if (prop && v !== undefined && v !== null) {
			comp[k] = coerceComponentConfigValue(prop, v);
		}
	}
	if (plain.wfTicketType !== undefined) {
		normalizeCardTicketType(comp, type);
	}
	if (type === 'ai_agent') {
		// CI-197: an old "useWorkspaceMemory" becomes the Read memory tick; a list given here is saved as it is
		settleAiAgentMemoryTicks(comp, plain);
	}
}

/** Top to bottom placement of new nodes: under the node that links to them, beside its other new children, on no other node. */
const GAP_Y = 60;
const GAP_X = 50;
const MARGIN = 24;

function overlaps(a: Json, b: Json): boolean {
	const ax = Number(a.x), ay = Number(a.y), aw = Number(a.width), ah = Number(a.height);
	const bx = Number(b.x), by = Number(b.y), bw = Number(b.width), bh = Number(b.height);
	return ax < bx + bw + MARGIN && bx < ax + aw + MARGIN && ay < by + bh + MARGIN && by < ay + ah + MARGIN;
}

function placeNewNodes(data: { nodes: Json[]; links: Json[] }, pending: Set<string>): string[] {
	const placed: string[] = [];
	const byId = new Map(data.nodes.map(n => [String(n.id), n]));
	const fixed = data.nodes.filter(n => !pending.has(String(n.id)));
	// new nodes in the order a run reaches them (breadth first from the placed nodes), then the rest in list order
	const order: string[] = [];
	const seen = new Set<string>();
	const frontier = fixed.map(n => String(n.id));
	while (frontier.length) {
		const v = frontier.shift()!;
		for (const l of data.links.filter(x => String(x.from) === v)) {
			const w = String(l.to);
			if (pending.has(w) && !seen.has(w)) {
				seen.add(w);
				order.push(w);
				frontier.push(w);
			}
		}
	}
	data.nodes.forEach(n => { const id = String(n.id); if (pending.has(id) && !seen.has(id)) { seen.add(id); order.push(id); } });
	const done: Json[] = [...fixed];
	const childCount = new Map<string, number>();
	for (const id of order) {
		const node = byId.get(id)!;
		const parentLink = data.links.find(l => String(l.to) === id && done.includes(byId.get(String(l.from))!));
		const parent = parentLink ? byId.get(String(parentLink.from)) : undefined;
		let x: number;
		let y: number;
		if (parent) {
			const k = childCount.get(String(parent.id)) ?? 0;
			childCount.set(String(parent.id), k + 1);
			const pcx = Number(parent.x) + Number(parent.width) / 2;
			x = Math.round(pcx - Number(node.width) / 2 + k * (STEP_WIDTH + GAP_X));
			y = Math.round(Number(parent.y) + Number(parent.height) + GAP_Y);
		} else {
			const bottom = done.length ? Math.max(...done.map(n => Number(n.y) + Number(n.height))) : 40;
			x = 120;
			y = Math.round(done.length ? bottom + GAP_Y : 60);
		}
		node.x = x;
		node.y = y;
		let guard = 0;
		while (done.some(n => overlaps(n, node)) && guard++ < 200) {
			node.x = Number(node.x) + STEP_WIDTH + GAP_X;
		}
		done.push(node);
		placed.push(id);
	}
	return placed;
}

/** Space between a node and the node pushed down under it. */
const PUSH_GAP = 40;

/**
 * CI-146: after an edit no node may overlap another one that this edit created, resized or moved. Nodes grow when
 * cards are added (stepHeight: the same size rule as the canvas' description editor) but keep their place, so the node
 * under a grown one could end up under it. Going top to bottom, a node that overlaps one above it (and one of the two
 * was touched by this edit) is pushed straight down below it; nothing moves sideways and nodes that overlap nothing
 * stay where people put them. A pushed node counts as touched, so the nodes under it move down in turn.
 */
export function separateOverlappingNodes(data: { nodes: Json[] }, touched: Set<string>): string[] {
	const moved: string[] = [];
	const order = [...data.nodes].sort((a, b) => Number(a.y) - Number(b.y) || Number(a.x) - Number(b.x));
	const settled: Json[] = [];
	for (const node of order) {
		const id = String(node.id);
		let guard = 0;
		for (; ;) {
			const hit = settled.find(o => overlaps(o, node) && (touched.has(id) || touched.has(String(o.id))));
			if (!hit || guard++ > 500) {
				break;
			}
			node.y = Math.round(Number(hit.y) + Number(hit.height) + PUSH_GAP);
			touched.add(id);
			if (!moved.includes(id)) {
				moved.push(id);
			}
		}
		settled.push(node);
	}
	return moved;
}

/**
 * CI-146 / UI-118: the conditions of the links this edit labelled are placed the way the canvas draws them
 * (`placeLinkLabels`: off nodes and off other labels, the middle of the line when free). The place along the line is
 * saved as `labelPosition` with `labelPositionAuto` (so it is not taken for a place a person chose); a place a person
 * chose is kept. A link whose condition was removed loses an automatic place.
 */
export function placeEditedLinkLabels(data: { nodes: Json[]; links: Json[]; routingMode?: unknown }, labelled: Set<string>): void {
	if (!labelled.size) {
		return;
	}
	const nodes = data.nodes.map(n => ({ id: String(n.id), x: Number(n.x) || 0, y: Number(n.y) || 0, width: Number(n.width) || 0, height: Number(n.height) || 0 }));
	const links: ILinkLabelPlacementLink[] = data.links.map(l => ({
		id: String(l.id),
		from: String(l.from),
		to: String(l.to),
		fromPort: PORT_NAMES.has(String(l.fromPort)) ? l.fromPort as WfPort : undefined,
		toPort: PORT_NAMES.has(String(l.toPort)) ? l.toPort as WfPort : undefined,
		routing: l.routing === 'curved' || l.routing === 'orthogonal' ? l.routing : undefined,
		waypoints: Array.isArray(l.waypoints) ? (l.waypoints as Json[]).filter(p => isRecord(p) && typeof p.x === 'number' && typeof p.y === 'number').map(p => ({ x: p.x as number, y: p.y as number })) : undefined,
		style: typeof l.style === 'string' ? l.style : undefined,
		label: str(l.label),
		labelPosition: typeof l.labelPosition === 'number' ? l.labelPosition : undefined,
		labelPositionAuto: l.labelPositionAuto === true || undefined,
		labelWidth: typeof l.labelWidth === 'number' ? l.labelWidth : undefined,
		labelHeight: typeof l.labelHeight === 'number' ? l.labelHeight : undefined
	}));
	const canvasRouting = data.routingMode === 'curved' ? 'curved' : 'orthogonal';
	const routing = (l: ILinkLabelPlacementLink) => l.routing || canvasRouting;
	// UI-119: a label belongs on the line as the canvas draws it (routed around nodes)
	const places = placeLinkLabels(nodes, links, { routing, routes: routeLinks(nodes, links, { routing }) });
	for (const l of data.links) {
		if (!labelled.has(String(l.id)) || isManualLabelPosition(l)) {
			continue;
		}
		const place = places.get(String(l.id));
		if (place) {
			l.labelPosition = place.t;
			l.labelPositionAuto = true;
		} else {
			delete l.labelPosition;
			delete l.labelPositionAuto;
		}
	}
}

const PORT_NAMES = new Set(['top', 'right', 'bottom', 'left']);

function findNode(data: { nodes: Json[] }, ref: unknown, what = 'node'): Json {
	const key = String(ref ?? '').trim();
	if (!key) {
		throw new EditError(`"${what}" is missing (a node id from anyagent_get_workflow, or the id you gave a new node).`);
	}
	const byId = data.nodes.find(n => String(n.id) === key);
	if (byId) {
		return byId;
	}
	const byTitle = data.nodes.filter(n => String(n.label).trim().toLowerCase() === key.toLowerCase());
	if (byTitle.length === 1) {
		return byTitle[0];
	}
	if (byTitle.length > 1) {
		throw new EditError(`${byTitle.length} nodes are titled '${key}' (${byTitle.map(n => String(n.id)).join(', ')}); name the node by its id.`);
	}
	throw new EditError(`no node '${key}'. Nodes: ${data.nodes.map(n => `${String(n.id)} '${String(n.label)}'`).join(', ') || '(none)'}.`);
}

function findLink(data: { links: Json[]; nodes: Json[] }, op: Json): Json {
	if (op.link !== undefined) {
		const l = data.links.find(x => String(x.id) === String(op.link));
		if (!l) {
			throw new EditError(`no link '${String(op.link)}'. Links: ${data.links.map(x => `${String(x.id)} (${String(x.from)} -> ${String(x.to)})`).join(', ') || '(none)'}.`);
		}
		return l;
	}
	const from = String(findNode(data, op.from, 'from').id);
	const to = String(findNode(data, op.to, 'to').id);
	const found = data.links.filter(x => String(x.from) === from && String(x.to) === to);
	if (found.length === 0) {
		throw new EditError(`no link from ${from} to ${to}.`);
	}
	if (found.length > 1) {
		throw new EditError(`${found.length} links go from ${from} to ${to} (${found.map(x => String(x.id)).join(', ')}); name one with "link".`);
	}
	return found[0];
}

function findCard(node: Json, ref: unknown): { step: Json; comp: Json; index: number } {
	const key = String(ref ?? '').trim();
	const pipeline = (Array.isArray(node.pipeline) ? node.pipeline : []).filter(isRecord);
	if (!key) {
		throw new EditError(`"card" is missing (the card id or title in node ${String(node.id)}).`);
	}
	const cards = pipeline.map((step, index) => ({ step, comp: step.component as Json, index })).filter(c => isRecord(c.comp));
	const hit = cards.find(c => String(c.comp.id) === key || String(c.step.id) === key) ?? (() => {
		const byTitle = cards.filter(c => String(c.comp.label ?? '').trim().toLowerCase() === key.toLowerCase());
		if (byTitle.length > 1) {
			throw new EditError(`${byTitle.length} cards in node ${String(node.id)} are titled '${key}'; name the card by its id.`);
		}
		return byTitle[0];
	})();
	if (!hit) {
		throw new EditError(`node ${String(node.id)} has no card '${key}'. Its cards: ${cards.map(c => `${String(c.comp.id)} '${String(c.comp.label)}' (${String(c.comp.type)})`).join(', ') || '(none)'}.`);
	}
	return hit;
}

function cardTitleTaken(node: Json, title: string, exceptId?: string): boolean {
	return (Array.isArray(node.pipeline) ? node.pipeline : []).filter(isRecord).some(s => isRecord(s.component) && String(s.component.id) !== exceptId && String(s.component.label ?? '').trim().toLowerCase() === title.trim().toLowerCase());
}

function setVariable(comp: Json, raw: unknown): void {
	if (raw === undefined) {
		return;
	}
	const v = String(raw ?? '').trim().replace(/^\{|\}$/g, '');
	if (NO_VARIABLE_TYPES.has(String(comp.type))) {
		throw new EditError(`a ${String(comp.type)} card has no Variable Name.`);
	}
	if (!PY_IDENT.test(v)) {
		throw new EditError(`variable '${String(raw)}' must be a Python name (letters, digits, _; not starting with a digit), e.g. "job_list".`);
	}
	comp.outputVariableName = v;
	comp.outputVariableManual = true;
}

/** CI-173: set by {@link cardOpAliases} when it dropped a model the AI chose itself. */
const MODEL_LEFT_OUT = '__modelLeftOut';

/** Whether the user's quoted words name the provider or model the AI set. */
function userNamedModel(userSaid: unknown, settings: Json): boolean {
	const said = typeof userSaid === 'string' ? userSaid.toLowerCase() : '';
	return !!said && [settings.targetProvider, settings.targetModel].some(v => typeof v === 'string' && v.trim() && said.includes(v.trim().toLowerCase()));
}

/**
 * CI-173: a card written the way anyagent_generate_custom_module takes it (`label`, `config`) means `title`, `settings`
 * here; the builder mixes the two up and the settings were silently dropped (an AI Prompt card without its text).
 */
export function cardOpAliases(op: Json): Json {
	const out: Json = { ...op };
	if (out.settings === undefined && isRecord(out.config)) {
		out.settings = out.config;
	}
	if (out.title === undefined && typeof out.label === 'string') {
		out.title = out.label;
	}
	// ANYAG-0882: the card type under another name the model used ("card_type", "component_type", {component: {type}})
	if (out.type === undefined || out.type === '') {
		const alias = out.card_type ?? out.component_type ?? out.componentType ?? (isRecord(out.component) ? out.component.type : undefined);
		if (typeof alias === 'string' && alias.trim()) {
			out.type = alias;
		}
	}
	// the builder often filled in a model of its own (targetProvider "openai", targetModel "gpt-4o") that the user has
	// no credential for, and the run failed; the card keeps the user's own model unless the user named one (user_said)
	if (isRecord(out.settings) && (out.settings.targetProvider !== undefined || out.settings.targetModel !== undefined) && !userNamedModel(out.user_said, out.settings)) {
		const { targetProvider: _p, targetModel: _m, ...rest } = out.settings;
		out.settings = rest;
		out[MODEL_LEFT_OUT] = true;
	}
	return out;
}


function addCard(node: Json, opIn: Json, newId: (p: string) => string, i: number): { card: string; title: string; variable?: string; model?: string } {
	const op = cardOpAliases(opIn);
	if (node.type === 'circle') {
		throw new EditError(`node ${String(node.id)} is a circle node; put cards into a step node.`);
	}
	const type = String(op.type ?? '').trim().toLowerCase();
	if (!aiWorkflowCardTypes().includes(type)) {
		// ANYAG-0882: a card without a type says which keys it had (the model put the type under another name)
		const given = op.type === undefined || op.type === '' ? ` (this card has no 'type'; it gave: ${Object.keys(opIn).filter(k => k !== 'op').join(', ') || 'nothing'})` : '';
		throw new EditError(`card type '${String(op.type ?? '')}' cannot go into a workflow node${given}. Each card is {type, title, settings}; use one of: ${aiWorkflowCardTypes().join(', ')}.`);
	}
	const title = String(op.title ?? '').trim() || (getComponentSpec(type)?.displayName ?? type);
	if (cardTitleTaken(node, title)) {
		throw new EditError(`node ${String(node.id)} already has a card titled '${title}'; card titles of a node must differ.`);
	}
	const comp: Json = { id: newId('comp'), label: title, type, required: false, ...cardDefaults(type, newId) };
	applySettings(comp, type, op.settings, newId);
	setVariable(comp, op.variable);
	if (op.ignore_error !== undefined) {
		comp.ignoreError = op.ignore_error === true;
	}
	if (op.disabled !== undefined) {
		comp.disabled = op.disabled === true;
	}
	grantCardPermissions(node, comp, op, DEFAULT_AI_AGENT_PERMISSIONS);
	recordCardLimits(node, comp, op);
	const step: Json = { id: newId('step'), type: 'component', label: title, component: comp };
	syncStep(step);
	const pipeline = Array.isArray(node.pipeline) ? node.pipeline : (node.pipeline = []) as unknown[];
	const at = op.index;
	if (typeof at === 'number' && Number.isInteger(at) && at >= 0 && at <= pipeline.length) {
		pipeline.splice(at, 0, step);
	} else if (at !== undefined) {
		throw new EditError(`operation ${i + 1}: "index" must be a whole number from 0 to ${pipeline.length}.`);
	} else {
		pipeline.push(step);
	}
	return { card: String(comp.id), title, ...(comp.outputVariableName ? { variable: String(comp.outputVariableName) } : {}), ...(op[MODEL_LEFT_OUT] ? { model: 'the user\'s own model (targetProvider / targetModel left out: kept only when user_said quotes the user naming it)' } : {}) };
}

const HEX_COLOR = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
/** CI-147: the size a node may get (canvas pixels). */
export const NODE_SIZE_MIN = 40;
export const NODE_SIZE_MAX = 1600;

function colorOf(raw: unknown, what: string): string {
	const c = String(raw ?? '').trim();
	if (!HEX_COLOR.test(c)) {
		throw new EditError(`"${what}" must be a hex colour like "#10b981".`);
	}
	return c.toLowerCase();
}

function sizeNumber(raw: unknown, what: string): number {
	if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < NODE_SIZE_MIN || raw > NODE_SIZE_MAX) {
		throw new EditError(`"${what}" must be a number of canvas pixels from ${NODE_SIZE_MIN} to ${NODE_SIZE_MAX}.`);
	}
	return Math.round(raw);
}

/**
 * CI-147: the new size of update_node {width?, height?, scale?} (scale multiplies the current size, e.g. 1.5 = half
 * again as big); undefined when none is given. A circle stays round.
 */
function sizeChangeOf(node: Json, op: Json): { width: number; height: number } | undefined {
	if (op.width === undefined && op.height === undefined && op.scale === undefined) {
		return undefined;
	}
	let width = Number(node.width) || sizeFor(node).width;
	let height = Number(node.height) || sizeFor(node).height;
	if (op.scale !== undefined) {
		if (op.width !== undefined || op.height !== undefined) {
			throw new EditError('give either "scale" or "width" / "height", not both.');
		}
		if (typeof op.scale !== 'number' || !Number.isFinite(op.scale) || op.scale < 0.25 || op.scale > 4) {
			throw new EditError('"scale" must be a number from 0.25 to 4 (1.5 = half again as big).');
		}
		width = Math.min(NODE_SIZE_MAX, Math.max(NODE_SIZE_MIN, Math.round(width * op.scale)));
		height = Math.min(NODE_SIZE_MAX, Math.max(NODE_SIZE_MIN, Math.round(height * op.scale)));
	} else {
		if (op.width !== undefined) {
			width = sizeNumber(op.width, 'width');
		}
		if (op.height !== undefined) {
			height = sizeNumber(op.height, 'height');
		}
	}
	if (node.type === 'circle') {
		const side = op.height !== undefined && op.width === undefined ? height : width;
		return { width: side, height: side };
	}
	return { width, height };
}

/**
 * CI-147: the cards split_node moves to the new node: `move_cards` lists card ids / titles, or `move_cards_from` is the
 * index of the first card to move (that card and all after it; 0 = all). Neither given moves none. The moved steps are
 * removed from `node`.
 */
function takeCards(node: Json, list: unknown, from: unknown): Json[] {
	const pipeline = Array.isArray(node.pipeline) ? node.pipeline as Json[] : [];
	if (list !== undefined && from !== undefined) {
		throw new EditError('give either "move_cards" or "move_cards_from", not both.');
	}
	if (from !== undefined) {
		if (typeof from !== 'number' || !Number.isInteger(from) || from < 0 || from > pipeline.length) {
			throw new EditError(`"move_cards_from" must be a card index from 0 to ${pipeline.length} (node ${String(node.id)} has ${pipeline.length} card(s)).`);
		}
		return pipeline.splice(from);
	}
	if (list === undefined) {
		return [];
	}
	if (!Array.isArray(list)) {
		throw new EditError('"move_cards" must be a list of card ids / titles.');
	}
	const picked = new Set(list.map(ref => findCard(node, ref).step));
	node.pipeline = pipeline.filter(s => !picked.has(s));
	return pipeline.filter(s => picked.has(s));
}

// ---------------------------------------------------------------------------------------------------------------------
// CI-147: operations on a selection (several nodes, a link, cards): split / merge / insert / duplicate, align /
// distribute / lay out, move / copy cards, change a link, add a loop or a branch. Same all-or-nothing rules: a problem
// throws an EditError and the caller changes nothing.
// ---------------------------------------------------------------------------------------------------------------------

interface ISelectionOpContext {
	readonly data: { nodes: Json[]; links: Json[] };
	readonly newId: (prefix: string) => string;
	/** Nodes moved / grown / added (overlaps with them are resolved by pushing down). */
	readonly touched: Set<string>;
	/** Links whose condition label needs a place. */
	readonly labelled: Set<string>;
	readonly created: { readonly nodes: Record<string, string>; readonly links: string[]; readonly cards: { node: string; card: string; title: string; variable?: string }[] };
	readonly done: string[];
	readonly opIndex: number;
}

const LINK_STYLES = ['arrow-single', 'arrow-double', 'arrow-none', 'dashed'];
const ALIGN_VALUES = ['left', 'center', 'right', 'top', 'middle', 'bottom'];
const NODE_GAP = 60;

function applyTextStyle(node: Json, raw: unknown): string {
	if (!isRecord(raw)) {
		throw new EditError('"text_style" must be {bold?, italic?, underline?, strikethrough? (true / false), align? (left / center / right), vertical_align? (top / center / bottom)}.');
	}
	const changed: string[] = [];
	const flags: [string, string][] = [['bold', 'isBold'], ['italic', 'isItalic'], ['underline', 'isUnderline'], ['strikethrough', 'isStrikethrough']];
	for (const [key, field] of flags) {
		if (raw[key] !== undefined) {
			if (typeof raw[key] !== 'boolean') {
				throw new EditError(`text_style.${key} must be true or false.`);
			}
			node[field] = raw[key];
			changed.push(`${key} ${raw[key] ? 'on' : 'off'}`);
		}
	}
	if (raw.align !== undefined) {
		if (!['left', 'center', 'right'].includes(String(raw.align))) {
			throw new EditError('text_style.align must be left, center or right.');
		}
		node.textAlign = String(raw.align);
		changed.push(`align ${String(raw.align)}`);
	}
	if (raw.vertical_align !== undefined) {
		const v = String(raw.vertical_align) === 'middle' ? 'center' : String(raw.vertical_align);
		if (!['top', 'center', 'bottom'].includes(v)) {
			throw new EditError('text_style.vertical_align must be top, center or bottom.');
		}
		node.verticalAlign = v;
		changed.push(`vertical align ${v}`);
	}
	if (!changed.length) {
		throw new EditError('"text_style" changes nothing.');
	}
	return changed.join(', ');
}

function linkKey(l: Json): string {
	return `${String(l.from)}\u0000${String(l.to)}\u0000${String(l.label ?? '').trim()}`;
}

function newLink(data: { links: Json[] }, from: string, to: string, cond: string, newId: (p: string) => string, createdLinks: string[], labelled: Set<string>): Json | undefined {
	if (from === to || data.links.some(l => linkKey(l) === `${from}\u0000${to}\u0000${cond}`)) {
		return undefined;
	}
	const link: Json = { id: newId('link'), from, to, style: 'arrow-single' };
	if (cond) {
		link.label = cond;
		link.condition = cond;
		labelled.add(String(link.id));
	}
	data.links.push(link);
	createdLinks.push(String(link.id));
	return link;
}

/** remove_node keep_flow: links every node before `id` to every node after it (the condition of the incoming link wins). */
function bridgeAround(data: { links: Json[] }, id: string, newId: (p: string) => string, createdLinks: string[], labelled: Set<string>): number {
	const incoming = data.links.filter(l => String(l.to) === id && String(l.from) !== id);
	const outgoing = data.links.filter(l => String(l.from) === id && String(l.to) !== id);
	let n = 0;
	for (const a of incoming) {
		for (const b of outgoing) {
			const cond = String(a.label ?? '').trim() || String(b.label ?? '').trim();
			if (newLink(data, String(a.from), String(b.to), cond, newId, createdLinks, labelled)) {
				n++;
			}
		}
	}
	return n;
}

/** The nodes of `raw` (a list of ids / titles), at least `min`, no repeats. */
function findNodes(data: { nodes: Json[] }, raw: unknown, min: number, what = 'nodes'): Json[] {
	if (!Array.isArray(raw) || raw.length < min) {
		throw new EditError(`"${what}" must be a list of at least ${min} node ids (or unique titles).`);
	}
	const nodes = raw.map(r => findNode(data, r));
	if (new Set(nodes).size !== nodes.length) {
		throw new EditError(`"${what}" names a node twice.`);
	}
	return nodes;
}

/** The order a run reaches the nodes (breadth first from Start / the nodes without incoming links), then by place. */
function flowOrder(data: { nodes: Json[]; links: Json[] }, nodes: readonly Json[]): Json[] {
	const rank = new Map<string, number>();
	// from Start (a node nothing links to, e.g. a fresh copy, is not "first"); without a Start: the nodes nothing links to
	const starts = data.nodes.filter(n => isStartNode(n, data.links, data.nodes.length));
	const roots = starts.length ? starts : data.nodes.filter(n => !data.links.some(l => String(l.to) === String(n.id)));
	const queue = roots.map(n => String(n.id));
	queue.forEach((id, k) => rank.set(id, k));
	let next = queue.length;
	while (queue.length) {
		const v = queue.shift()!;
		for (const l of data.links.filter(x => String(x.from) === v)) {
			const w = String(l.to);
			if (!rank.has(w)) {
				rank.set(w, next++);
				queue.push(w);
			}
		}
	}
	return [...nodes].sort((a, b) => (rank.get(String(a.id)) ?? 1e9) - (rank.get(String(b.id)) ?? 1e9) || Number(a.y) - Number(b.y) || Number(a.x) - Number(b.x));
}

function steps(node: Json): Json[] {
	return Array.isArray(node.pipeline) ? (node.pipeline as Json[]) : [];
}

function allCardVariables(data: { nodes: Json[] }): Set<string> {
	const out = new Set<string>();
	for (const n of data.nodes) {
		for (const st of steps(n)) {
			if (isRecord(st.component) && st.component.outputVariableName) {
				out.add(String(st.component.outputVariableName));
			}
		}
	}
	return out;
}

/** A copy of a card step with new ids and (when it has one) a new output variable, unique on the canvas. */
function cloneStep(step: Json, newId: (p: string) => string, vars: Set<string>): Json {
	const copy = JSON.parse(JSON.stringify(step)) as Json;
	copy.id = newId('step');
	if (isRecord(copy.component)) {
		const comp = copy.component;
		comp.id = newId('comp');
		if (comp.outputVariableName) {
			const base = String(comp.outputVariableName).replace(/_\d+$/, '');
			let k = 2;
			while (vars.has(`${base}_${k}`)) {
				k++;
			}
			comp.outputVariableName = `${base}_${k}`;
			comp.outputVariableManual = true;
			vars.add(String(comp.outputVariableName));
		}
		syncStep(copy);
	}
	return copy;
}

/** A card title that is free in `node` (`Fetch`, else `Fetch (2)`, ...). */
function freeCardTitle(node: Json, title: string, exceptId?: string): string {
	let t = title;
	for (let k = 2; cardTitleTaken(node, t, exceptId); k++) {
		t = `${title} (${k})`;
	}
	return t;
}

function putStep(node: Json, step: Json, index: unknown): void {
	if (node.type === 'circle') {
		throw new EditError(`node ${String(node.id)} is a Start / End node; cards go into a step node.`);
	}
	const pipeline = Array.isArray(node.pipeline) ? node.pipeline as Json[] : (node.pipeline = []) as Json[];
	if (isRecord(step.component)) {
		const title = freeCardTitle(node, String(step.component.label ?? ''), String(step.component.id));
		if (title !== step.component.label) {
			step.component.label = title;
			syncStep(step);
		}
	}
	if (index === undefined) {
		pipeline.push(step);
	} else if (typeof index === 'number' && Number.isInteger(index) && index >= 0 && index <= pipeline.length) {
		pipeline.splice(index, 0, step);
	} else {
		throw new EditError(`"index" must be a whole number from 0 to ${pipeline.length}.`);
	}
}

function growToFit(node: Json): void {
	if (node.type !== 'circle' && node.type !== 'diamond') {
		node.height = Math.max(Number(node.height) || 0, stepHeight(node));
	}
}

function newNodeId(data: { nodes: Json[] }, raw: unknown, newId: (p: string) => string, taken: Set<string> = new Set()): string {
	if (raw === undefined) {
		return newId('node');
	}
	const id = String(raw).trim();
	if (!ID_PATTERN.test(id) || data.nodes.some(n => String(n.id) === id) || taken.has(id)) {
		throw new EditError(`node id '${String(raw)}' is not valid or already used; give the new node another id.`);
	}
	return id;
}

function conditionOf(raw: unknown): string {
	return String(raw ?? '').trim();
}

function splitNode(ctx: ISelectionOpContext, op: Json): void {
	const { data, newId } = ctx;
	const node = findNode(data, op.node);
	const nodeId = String(node.id);
	if (node.type === 'circle' || node.type === 'diamond') {
		throw new EditError(`node ${nodeId} is a ${node.type === 'circle' ? 'Start / End' : 'decision'} node; only a step can be split.`);
	}
	// the parts after the first (the node itself): their title, description, id and cards
	let rest: { title: string; description?: string; id?: unknown; cards: Json[] }[];
	if (op.parts !== undefined) {
		if (op.title !== undefined || op.move_cards !== undefined || op.move_cards_from !== undefined || op.id !== undefined) {
			throw new EditError('give either "parts" or title / id / move_cards, not both.');
		}
		if (!Array.isArray(op.parts) || op.parts.length < 2 || !op.parts.every(isRecord)) {
			throw new EditError('"parts" must be a list of at least 2 parts {title, id?, description?, cards?}; the first part is the node itself.');
		}
		const parts = op.parts as Json[];
		const pickedSteps = parts.map((p, k) => (k === 0 || p.cards === undefined) ? [] : takeCards(node, p.cards, undefined));
		if (parts[0].title !== undefined) {
			const t = String(parts[0].title).trim();
			if (!t) {
				throw new EditError('parts[0].title cannot be empty.');
			}
			node.label = t;
		}
		if (parts[0].description !== undefined) {
			const d = String(parts[0].description ?? '').trim();
			if (d) { node.description = d; } else { delete node.description; }
		}
		rest = parts.slice(1).map((p, k) => {
			const title = String(p.title ?? '').trim();
			if (!title) {
				throw new EditError(`parts[${k + 1}] needs a "title".`);
			}
			return { title, description: p.description !== undefined ? String(p.description).trim() : undefined, id: p.id, cards: pickedSteps[k + 1] };
		});
	} else {
		const title = String(op.title ?? '').trim();
		if (!title) {
			throw new EditError('split_node needs a "title" for the second node (or "parts").');
		}
		if (op.first_title !== undefined) {
			const t = String(op.first_title).trim();
			if (!t) {
				throw new EditError('"first_title" cannot be empty.');
			}
			node.label = t;
		}
		if (op.first_description !== undefined) {
			const d = String(op.first_description ?? '').trim();
			if (d) { node.description = d; } else { delete node.description; }
		}
		rest = [{ title, description: op.description !== undefined ? String(op.description).trim() : undefined, id: op.id, cards: takeCards(node, op.move_cards, op.move_cards_from) }];
	}
	if (Array.isArray(node.pipeline) && !node.pipeline.length) {
		delete node.pipeline;
	}
	const movedCards = rest.reduce((sum, p) => sum + p.cards.length, 0);
	if (movedCards) {
		node.height = stepHeight(node);
	}
	const taken = new Set<string>();
	let prev = node;
	const ids: string[] = [];
	for (const p of rest) {
		const id = newNodeId(data, p.id, newId, taken);
		taken.add(id);
		const part: Json = { id, type: node.type, label: p.title, x: Number(node.x), y: 0, width: 0, height: 0 };
		for (const key of ['color', 'textColor', 'textAlign', 'verticalAlign', 'isBold', 'isItalic', 'isUnderline', 'isStrikethrough']) {
			if (node[key] !== undefined) {
				part[key] = node[key];
			}
		}
		if (p.description) {
			part.description = p.description;
		}
		if (p.cards.length) {
			part.pipeline = p.cards;
		}
		Object.assign(part, sizeFor(part));
		part.width = Math.max(Number(part.width), Number(node.width) || 0);
		part.y = Math.round(Number(prev.y) + Number(prev.height) + PUSH_GAP);
		data.nodes.splice(data.nodes.indexOf(prev) + 1, 0, part);
		ctx.created.nodes[p.id !== undefined ? String(p.id) : id] = id;
		ctx.touched.add(id);
		ids.push(id);
		prev = part;
	}
	const last = ids[ids.length - 1];
	let relinked = 0;
	for (const l of data.links) {
		if (String(l.from) === nodeId) {
			l.from = last;
			delete l.fromPort;
			delete l.waypoints;
			relinked++;
		}
	}
	const chain = [nodeId, ...ids];
	for (let k = 0; k + 1 < chain.length; k++) {
		newLink(data, chain[k], chain[k + 1], k === 0 ? conditionOf(op.condition) : '', newId, ctx.created.links, ctx.labelled);
	}
	ctx.touched.add(nodeId);
	ctx.done.push(`split node ${nodeId} '${String(node.label)}' into ${chain.join(', ')} (${rest.map(p => `'${p.title}'`).join(', ')}; ${movedCards} card(s) and ${relinked} outgoing link(s) moved; linked ${chain.join(' -> ')})`);
}

function mergeNodes(ctx: ISelectionOpContext, op: Json): void {
	const { data } = ctx;
	const picked = findNodes(data, op.nodes, 2);
	if (picked.some(n => n.type === 'circle')) {
		throw new EditError('Start / End nodes cannot be merged; merge step or decision nodes.');
	}
	const ordered = flowOrder(data, picked);
	const keep = ordered[0];
	const keepId = String(keep.id);
	const others = ordered.slice(1);
	const ids = new Set(picked.map(n => String(n.id)));
	const pipeline: Json[] = [];
	for (const n of ordered) {
		pipeline.push(...steps(n));
	}
	keep.pipeline = [];
	for (const st of pipeline) {
		putStep(keep, st, undefined);
	}
	if (!(keep.pipeline as Json[]).length) {
		delete keep.pipeline;
	}
	const vars = ordered.flatMap(n => (Array.isArray(n.outputVariables) ? n.outputVariables : []).filter(isRecord));
	if (vars.length) {
		const seen = new Set<string>();
		keep.outputVariables = vars.filter(v => !seen.has(String(v.name)) && !!seen.add(String(v.name)));
	}
	if (op.title !== undefined) {
		const t = String(op.title).trim();
		if (!t) {
			throw new EditError('"title" cannot be empty.');
		}
		keep.label = t;
	}
	if (op.description !== undefined) {
		const d = String(op.description).trim();
		if (d) { keep.description = d; } else { delete keep.description; }
	} else {
		const descs = ordered.map(n => str(n.description)?.trim()).filter((d): d is string => !!d);
		if (descs.length > 1) {
			keep.description = descs.join('\n');
		}
	}
	keep.width = Math.max(...ordered.map(n => Number(n.width) || 0));
	growToFit(keep);
	const before = data.links.length;
	for (const l of data.links) {
		if (ids.has(String(l.from)) && !ids.has(String(l.to))) {
			if (String(l.from) !== keepId) { delete l.fromPort; delete l.waypoints; }
			l.from = keepId;
		} else if (ids.has(String(l.to)) && !ids.has(String(l.from))) {
			if (String(l.to) !== keepId) { delete l.toPort; delete l.waypoints; }
			l.to = keepId;
		}
	}
	const seen = new Set<string>();
	data.links = data.links.filter(l => {
		if (ids.has(String(l.from)) && ids.has(String(l.to))) {
			return false;
		}
		const k = linkKey(l);
		if (seen.has(k)) {
			return false;
		}
		seen.add(k);
		return true;
	});
	data.nodes = data.nodes.filter(n => !others.includes(n));
	ctx.touched.add(keepId);
	ctx.done.push(`merged ${ordered.map(n => String(n.id)).join(', ')} into ${keepId} '${String(keep.label)}' (${pipeline.length} card(s) in flow order; ${before - data.links.length} link(s) inside or duplicated removed)`);
}

function insertNode(ctx: ISelectionOpContext, op: Json): void {
	const { data, newId } = ctx;
	const link = findLink(data, op);
	const from = findNode(data, link.from, 'from');
	const to = findNode(data, link.to, 'to');
	const title = String(op.title ?? '').trim();
	if (!title) {
		throw new EditError('insert_node needs a "title".');
	}
	const id = newNodeId(data, op.id, newId);
	const node: Json = { id, type: shapeOf(op.shape, title), label: title, x: 0, y: 0, width: 0, height: 0, pipeline: [] };
	if (op.description !== undefined && String(op.description).trim()) {
		node.description = String(op.description).trim();
	}
	data.nodes.splice(data.nodes.indexOf(from) + 1, 0, node);
	if (op.cards !== undefined) {
		if (!Array.isArray(op.cards)) {
			throw new EditError('"cards" must be a list of cards ({type, title, variable, settings}).');
		}
		op.cards.forEach((c, k) => {
			if (!isRecord(c)) {
				throw new EditError(`cards[${k}] must be an object {type, title, variable, settings}.`);
			}
			ctx.created.cards.push({ node: id, ...addCard(node, { ...c, op: 'add_card' }, newId, ctx.opIndex) });
		});
	}
	if (!(node.pipeline as unknown[]).length) {
		delete node.pipeline;
	}
	Object.assign(node, sizeFor(node));
	node.x = Math.round(Number(from.x) + Number(from.width) / 2 - Number(node.width) / 2);
	node.y = Math.round(Number(from.y) + Number(from.height) + PUSH_GAP);
	const oldTo = String(link.to);
	link.to = id;
	delete link.toPort;
	delete link.waypoints;
	newLink(data, id, oldTo, '', newId, ctx.created.links, ctx.labelled);
	ctx.created.nodes[op.id !== undefined ? String(op.id) : id] = id;
	ctx.touched.add(id);
	if (Number(to.y) < Number(node.y) + Number(node.height) + PUSH_GAP && Number(to.y) >= Number(from.y)) {
		to.y = Math.round(Number(node.y) + Number(node.height) + PUSH_GAP);
		ctx.touched.add(String(to.id));
	}
	ctx.done.push(`inserted node ${id} '${title}' between ${String(from.id)} and ${oldTo} (${String(from.id)} -> ${id} -> ${oldTo})`);
}

function duplicateNodes(ctx: ISelectionOpContext, op: Json): void {
	const { data, newId } = ctx;
	const picked = findNodes(data, op.nodes, 1);
	if (picked.some(n => isStartNode(n, data.links, data.nodes.length))) {
		throw new EditError('the Start node cannot be duplicated (a workflow has one Start).');
	}
	let dx: number;
	let dy: number;
	if (op.offset !== undefined) {
		if (!isRecord(op.offset) || typeof op.offset.x !== 'number' || typeof op.offset.y !== 'number') {
			throw new EditError('"offset" must be {x: number, y: number} (how far the copies sit from the originals).');
		}
		dx = Math.round(op.offset.x);
		dy = Math.round(op.offset.y);
	} else {
		const left = Math.min(...picked.map(n => Number(n.x)));
		const right = Math.max(...picked.map(n => Number(n.x) + Number(n.width)));
		dx = right - left + NODE_GAP;
		dy = 0;
	}
	const vars = allCardVariables(data);
	const map = new Map<string, string>();
	for (const n of picked) {
		const copy = JSON.parse(JSON.stringify(n)) as Json;
		const id = newId('node');
		copy.id = id;
		copy.x = Math.max(0, Number(n.x) + dx);
		copy.y = Math.max(0, Number(n.y) + dy);
		if (Array.isArray(copy.pipeline)) {
			copy.pipeline = steps(n).map(st => cloneStep(st, newId, vars));
		}
		data.nodes.push(copy);
		map.set(String(n.id), id);
		ctx.created.nodes[String(n.id)] = id;
		ctx.touched.add(id);
	}
	const internal = data.links.filter(l => map.has(String(l.from)) && map.has(String(l.to)));
	for (const l of internal) {
		const copy: Json = { ...JSON.parse(JSON.stringify(l)) as Json, id: newId('link'), from: map.get(String(l.from)), to: map.get(String(l.to)) };
		delete copy.waypoints;
		data.links.push(copy);
		ctx.created.links.push(String(copy.id));
	}
	ctx.done.push(`duplicated ${[...map].map(([a, b]) => `${a} -> ${b}`).join(', ')} (with their cards, new card variables; ${internal.length} link(s) between them copied)`);
}

function alignNodes(ctx: ISelectionOpContext, op: Json): void {
	const picked = findNodes(ctx.data, op.nodes, 2);
	const align = String(op.align ?? '');
	if (!ALIGN_VALUES.includes(align)) {
		throw new EditError(`"align" must be one of: ${ALIGN_VALUES.join(', ')}.`);
	}
	const xs = picked.map(n => Number(n.x));
	const rights = picked.map(n => Number(n.x) + Number(n.width));
	const ys = picked.map(n => Number(n.y));
	const bottoms = picked.map(n => Number(n.y) + Number(n.height));
	for (const n of picked) {
		switch (align) {
			case 'left': n.x = Math.min(...xs); break;
			case 'right': n.x = Math.max(...rights) - Number(n.width); break;
			case 'center': n.x = Math.round((Math.min(...xs) + Math.max(...rights)) / 2 - Number(n.width) / 2); break;
			case 'top': n.y = Math.min(...ys); break;
			case 'bottom': n.y = Math.max(...bottoms) - Number(n.height); break;
			case 'middle': n.y = Math.round((Math.min(...ys) + Math.max(...bottoms)) / 2 - Number(n.height) / 2); break;
		}
		ctx.touched.add(String(n.id));
	}
	ctx.done.push(`aligned ${picked.map(n => String(n.id)).join(', ')} (${align})`);
}

function directionOf(raw: unknown): 'vertical' | 'horizontal' {
	const d = String(raw ?? 'vertical');
	if (d !== 'vertical' && d !== 'horizontal') {
		throw new EditError('"direction" must be vertical (top to bottom) or horizontal (left to right).');
	}
	return d;
}

function gapOf(raw: unknown): number | undefined {
	if (raw === undefined) {
		return undefined;
	}
	if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0 || raw > 1000) {
		throw new EditError('"gap" must be a number of canvas pixels from 0 to 1000.');
	}
	return Math.round(raw);
}

function distributeNodes(ctx: ISelectionOpContext, op: Json): void {
	const picked = findNodes(ctx.data, op.nodes, 3);
	const dir = directionOf(op.direction);
	const pos = dir === 'vertical' ? 'y' : 'x';
	const size = dir === 'vertical' ? 'height' : 'width';
	const sorted = [...picked].sort((a, b) => Number(a[pos]) - Number(b[pos]));
	const first = sorted[0];
	const last = sorted[sorted.length - 1];
	let gap = gapOf(op.gap);
	if (gap === undefined) {
		const span = Number(last[pos]) + Number(last[size]) - Number(first[pos]);
		const total = sorted.reduce((sum, n) => sum + Number(n[size]), 0);
		gap = Math.max(20, Math.round((span - total) / (sorted.length - 1)));
	}
	let at = Number(first[pos]);
	for (const n of sorted) {
		n[pos] = at;
		at += Number(n[size]) + gap;
		ctx.touched.add(String(n.id));
	}
	ctx.done.push(`spaced ${sorted.map(n => String(n.id)).join(', ')} evenly (${dir}, gap ${gap})`);
}

function layoutNodes(ctx: ISelectionOpContext, op: Json): void {
	const picked = findNodes(ctx.data, op.nodes, 2);
	const dir = directionOf(op.direction);
	const gap = gapOf(op.gap) ?? NODE_GAP;
	const ordered = flowOrder(ctx.data, picked);
	const left = Math.min(...picked.map(n => Number(n.x)));
	const top = Math.min(...picked.map(n => Number(n.y)));
	if (dir === 'vertical') {
		const cx = left + Math.max(...picked.map(n => Number(n.width))) / 2;
		let y = top;
		for (const n of ordered) {
			n.x = Math.round(cx - Number(n.width) / 2);
			n.y = y;
			y += Number(n.height) + gap;
		}
	} else {
		const cy = top + Math.max(...picked.map(n => Number(n.height))) / 2;
		let x = left;
		for (const n of ordered) {
			n.y = Math.round(cy - Number(n.height) / 2);
			n.x = x;
			x += Number(n.width) + gap;
		}
	}
	for (const n of ordered) {
		ctx.touched.add(String(n.id));
	}
	ctx.done.push(`laid out ${ordered.map(n => String(n.id)).join(' -> ')} in flow order (${dir})`);
}

function moveOrCopyCard(ctx: ISelectionOpContext, op: Json, copy: boolean): void {
	const { data, newId } = ctx;
	const node = findNode(data, op.node);
	const { step, comp, index } = findCard(node, op.card);
	const target = op.to_node !== undefined ? findNode(data, op.to_node, 'to_node') : node;
	if (copy) {
		const clone = cloneStep(step, newId, allCardVariables(data));
		putStep(target, clone, op.index);
		const c = clone.component as Json;
		ctx.created.cards.push({ node: String(target.id), card: String(c.id), title: String(c.label), ...(c.outputVariableName ? { variable: String(c.outputVariableName) } : {}) });
		ctx.done.push(`copied card '${String(comp.label)}' from ${String(node.id)} to ${String(target.id)} as '${String(c.label)}'${c.outputVariableName ? ` (variable ${String(c.outputVariableName)})` : ''}`);
	} else {
		(node.pipeline as Json[]).splice(index, 1);
		putStep(target, step, op.index);
		if (!(node.pipeline as Json[]).length) {
			delete node.pipeline;
		}
		ctx.done.push(target === node ? `moved card '${String(comp.label)}' to place ${op.index === undefined ? 'last' : String(op.index)} in ${String(node.id)}` : `moved card '${String(comp.label)}' from ${String(node.id)} to ${String(target.id)}`);
	}
	growToFit(target);
	ctx.touched.add(String(target.id));
}

function updateLink(ctx: ISelectionOpContext, op: Json): void {
	const { data } = ctx;
	const link = findLink(data, op);
	const changed: string[] = [];
	if (op.new_from !== undefined) {
		link.from = String(findNode(data, op.new_from, 'new_from').id);
		delete link.fromPort;
		changed.push(`from ${String(link.from)}`);
	}
	if (op.new_to !== undefined) {
		link.to = String(findNode(data, op.new_to, 'new_to').id);
		delete link.toPort;
		changed.push(`to ${String(link.to)}`);
	}
	if (op.reverse === true) {
		const f = link.from;
		link.from = link.to;
		link.to = f;
		delete link.fromPort;
		delete link.toPort;
		changed.push('reversed');
	}
	if (changed.length) {
		delete link.waypoints;
		if (String(link.from) === String(link.to)) {
			throw new EditError('a link cannot go from a node to itself.');
		}
		ctx.labelled.add(String(link.id));
	}
	if (op.condition !== undefined) {
		const cond = conditionOf(op.condition);
		if (cond) { link.label = cond; link.condition = cond; } else { delete link.label; delete link.condition; }
		ctx.labelled.add(String(link.id));
		changed.push(cond ? `condition '${cond}'` : 'no condition');
	}
	if (op.style !== undefined) {
		if (!LINK_STYLES.includes(String(op.style))) {
			throw new EditError(`"style" must be one of: ${LINK_STYLES.join(', ')}.`);
		}
		link.style = String(op.style);
		changed.push(`style ${String(op.style)}`);
	}
	if (op.color !== undefined) {
		link.color = colorOf(op.color, 'color');
		changed.push('color');
	}
	if (!changed.length) {
		throw new EditError('update_link changes nothing: give new_from, new_to, reverse, condition, style or color.');
	}
	if (data.links.some(l => l !== link && linkKey(l) === linkKey(link))) {
		throw new EditError(`a link from ${String(link.from)} to ${String(link.to)} with that condition already exists.`);
	}
	ctx.done.push(`changed link ${String(link.id)} (${String(link.from)} -> ${String(link.to)}): ${changed.join(', ')}`);
}

function addLoop(ctx: ISelectionOpContext, op: Json): void {
	const { data, newId } = ctx;
	const start = findNode(data, op.start, 'start');
	const end = findNode(data, op.end, 'end');
	if (isStartNode(start, data.links, data.nodes.length) || end.type === 'circle') {
		throw new EditError('a loop goes from a step back to an earlier step (not the Start / End node).');
	}
	const v = String(op.variable ?? 'attempt').replace(/^@/, '').trim();
	if (!PY_IDENT.test(v)) {
		throw new EditError('"variable" must be a Python name, e.g. "attempt".');
	}
	const max = op.max ?? 3;
	if (typeof max !== 'number' || !Number.isInteger(max) || max < 1 || max > 1000) {
		throw new EditError('"max" must be a whole number from 1 to 1000 (how many times the loop may run).');
	}
	const until = conditionOf(op.until);
	const back = until ? `not (${until}) and ${v} < ${max}` : `${v} < ${max}`;
	const exit = until ? `(${until}) or ${v} >= ${max}` : `${v} >= ${max}`;
	const vars = (Array.isArray(start.outputVariables) ? start.outputVariables : []).filter(isRecord);
	if (!vars.some(x => String(x.name) === v)) {
		start.outputVariables = [...vars, { name: v, initialValue: '0', expression: '+= 1' }];
	}
	const startId = String(start.id);
	const endId = String(end.id);
	let exits = 0;
	if (op.exit_to !== undefined) {
		const exitTo = findNode(data, op.exit_to, 'exit_to');
		if (newLink(data, endId, String(exitTo.id), exit, newId, ctx.created.links, ctx.labelled)) {
			exits++;
		}
	} else {
		for (const l of data.links.filter(x => String(x.from) === endId && String(x.to) !== startId)) {
			if (!String(l.label ?? '').trim()) {
				l.label = exit;
				l.condition = exit;
				ctx.labelled.add(String(l.id));
				exits++;
			}
		}
		if (!exits && !data.links.some(x => String(x.from) === endId && String(x.to) !== startId)) {
			throw new EditError(`node ${endId} has no link out of the loop; give "exit_to" (where the flow goes when the loop ends).`);
		}
	}
	const existing = data.links.find(x => String(x.from) === endId && String(x.to) === startId);
	if (existing) {
		existing.label = back;
		existing.condition = back;
		ctx.labelled.add(String(existing.id));
	} else {
		newLink(data, endId, startId, back, newId, ctx.created.links, ctx.labelled);
	}
	ctx.done.push(`added a loop ${endId} -> ${startId} while '${back}' (counter ${v} on ${startId}, += 1 each run); exit when '${exit}' (${exits} exit link(s))`);
}

function addBranch(ctx: ISelectionOpContext, op: Json): void {
	const { data, newId } = ctx;
	const from = findNode(data, op.from, 'from');
	const cond = conditionOf(op.condition);
	if (!cond) {
		throw new EditError('add_branch needs a "condition" (when the flow takes the new branch), e.g. "fail" or "total > 1000".');
	}
	const title = String(op.title ?? '').trim();
	if (!title) {
		throw new EditError('add_branch needs a "title" for the new step.');
	}
	const id = newNodeId(data, op.id, newId);
	const node: Json = { id, type: shapeOf(op.shape, title), label: title, x: 0, y: 0, width: 0, height: 0 };
	if (op.description !== undefined && String(op.description).trim()) {
		node.description = String(op.description).trim();
	}
	Object.assign(node, sizeFor(node));
	node.x = Math.round(Number(from.x) + Number(from.width) + NODE_GAP);
	node.y = Math.round(Number(from.y) + Number(from.height) + PUSH_GAP);
	const elseCond = conditionOf(op.else_condition);
	let elsed = 0;
	if (elseCond) {
		for (const l of data.links.filter(x => String(x.from) === String(from.id) && !String(x.label ?? '').trim())) {
			l.label = elseCond;
			l.condition = elseCond;
			ctx.labelled.add(String(l.id));
			elsed++;
		}
	}
	data.nodes.push(node);
	newLink(data, String(from.id), id, cond, newId, ctx.created.links, ctx.labelled);
	if (op.rejoin !== undefined) {
		newLink(data, id, String(findNode(data, op.rejoin, 'rejoin').id), '', newId, ctx.created.links, ctx.labelled);
	}
	ctx.created.nodes[op.id !== undefined ? String(op.id) : id] = id;
	ctx.touched.add(id);
	ctx.done.push(`added branch ${String(from.id)} -> ${id} '${title}' when '${cond}'${elsed ? `; the other way(s) now run when '${elseCond}'` : ''}${op.rejoin !== undefined ? `; ${id} goes on to ${String(op.rejoin)}` : ''}`);
}

const SELECTION_OPS: Readonly<Record<WorkflowSelectionOpName, (ctx: ISelectionOpContext, op: Json) => void>> = {
	split_node: splitNode,
	merge_nodes: mergeNodes,
	insert_node: insertNode,
	duplicate_nodes: duplicateNodes,
	align_nodes: alignNodes,
	distribute_nodes: distributeNodes,
	layout_nodes: layoutNodes,
	move_card: (ctx, op) => moveOrCopyCard(ctx, op, false),
	copy_card: (ctx, op) => moveOrCopyCard(ctx, op, true),
	update_link: updateLink,
	add_loop: addLoop,
	add_branch: addBranch
};

const KNOWN_KEYS: Readonly<Record<WorkflowEditOpName, readonly string[]>> = {
	add_node: ['op', 'id', 'title', 'shape', 'description', 'position', 'variables', 'cards'],
	update_node: ['op', 'node', 'title', 'shape', 'description', 'position', 'variables', 'width', 'height', 'scale', 'color', 'text_color', 'move_by', 'text_style'],
	remove_node: ['op', 'node', 'keep_flow'],
	split_node: ['op', 'node', 'id', 'title', 'description', 'first_title', 'first_description', 'move_cards', 'move_cards_from', 'condition', 'parts'],
	merge_nodes: ['op', 'nodes', 'title', 'description'],
	insert_node: ['op', 'link', 'from', 'to', 'id', 'title', 'shape', 'description', 'cards'],
	duplicate_nodes: ['op', 'nodes', 'offset'],
	align_nodes: ['op', 'nodes', 'align'],
	distribute_nodes: ['op', 'nodes', 'direction', 'gap'],
	layout_nodes: ['op', 'nodes', 'direction', 'gap'],
	move_card: ['op', 'node', 'card', 'to_node', 'index'],
	copy_card: ['op', 'node', 'card', 'to_node', 'index'],
	update_link: ['op', 'link', 'from', 'to', 'new_from', 'new_to', 'reverse', 'condition', 'style', 'color'],
	add_loop: ['op', 'start', 'end', 'variable', 'max', 'until', 'exit_to'],
	add_branch: ['op', 'from', 'id', 'title', 'shape', 'description', 'condition', 'else_condition', 'rejoin'],
	add_link: ['op', 'id', 'from', 'to', 'condition'],
	remove_link: ['op', 'link', 'from', 'to'],
	set_link_condition: ['op', 'link', 'from', 'to', 'condition'],
	add_card: ['op', 'node', 'type', 'title', 'variable', 'settings', 'ignore_error', 'disabled', 'index', 'user_said', 'limits_reason'],
	update_card: ['op', 'node', 'card', 'title', 'variable', 'settings', 'ignore_error', 'disabled', 'user_said', 'limits_reason'],
	remove_card: ['op', 'node', 'card'],
	set_workflow_settings: ['op', RUN_FOLDERS_AI_SETTING]
};

/**
 * Applies `operations` to a copy of the canvas `raw`. All or nothing: every operation is checked while it is applied to
 * the copy; the first problem returns `{ok: false, error}` naming the operation, and the caller writes nothing.
 */
export function applyWorkflowEdits(raw: unknown, operations: unknown, options: IWorkflowEditOptions = {}): IWorkflowEditResult {
	const previousTicketTypes = currentTicketTypes;
	const previousGrants = currentGrants;
	const previousApproved = currentApprovedByUser;
	currentTicketTypes = options.ticketTypes;
	currentApprovedByUser = options.approvedByUser === true;
	const grants: NonNullable<typeof currentGrants> = currentGrants = { granted: [], notGranted: [], limitsSet: [], limitsAdjusted: [] };
	try {
		const result = applyWorkflowEditsWith(raw, operations, options);
		return result.ok ? { ...result, ...(grants.granted.length ? { granted: grants.granted } : {}), ...(grants.notGranted.length ? { notGranted: grants.notGranted } : {}), ...(grants.limitsSet.length ? { limitsSet: grants.limitsSet } : {}), ...(grants.limitsAdjusted.length ? { limitsAdjusted: grants.limitsAdjusted } : {}) } : result;
	} finally {
		currentTicketTypes = previousTicketTypes;
		currentGrants = previousGrants;
		currentApprovedByUser = previousApproved;
	}
}

/** CI-196: the error of "operations" sent as text that is not valid JSON (where it breaks, one short example). */
export function operationsTextError(read: { readonly error: string; readonly at?: number; readonly near?: string }): string {
	return `Nothing was changed: "operations" is not valid JSON (${read.error}${read.near ? `; near: ${read.near}` : ''}). Send "operations" as a JSON list, not a string; every value must be plain JSON (no + between strings). Example: [{"op": "add_node", "id": "spec", "title": "Write Spec"}, {"op": "add_link", "from": "start", "to": "spec"}]`;
}

function applyWorkflowEditsWith(raw: unknown, operations: unknown, options: IWorkflowEditOptions): IWorkflowEditResult {
	let counter = 0;
	const stamp = Date.now().toString(36);
	const newId = options.newId ?? ((p: string) => `${p}_${stamp}_${(++counter).toString(36)}`);
	const createdNodes: Record<string, string> = {};
	const createdLinks: string[] = [];
	const createdCards: { node: string; card: string; title: string; variable?: string }[] = [];
	const created = { nodes: createdNodes, links: createdLinks, cards: createdCards };
	const done: string[] = [];
	if (typeof operations === 'string') {
		// CI-196 (ANYAG-0856): "operations" sent as JSON text (also double-escaped) is read as the list; text that is not
		// valid JSON says where it breaks, with one short correct example
		const read = parseJsonValueText(operations);
		if (!read.ok) {
			return { ok: false, error: operationsTextError(read), done, created, placed: [], moved: [] };
		}
		operations = read.value;
	}
	if (!Array.isArray(operations) || operations.length === 0) {
		return { ok: false, error: '"operations" must be a non-empty list, e.g. [{"op": "add_node", "id": "fetch", "title": "Fetch data"}].', done, created, placed: [], moved: [] };
	}
	const data = normalizeCanvasFile(raw);
	const pending = new Set<string>();
	// CI-146: nodes this call created, resized or moved (overlaps with them are resolved) and links it labelled
	const touched = new Set<string>();
	const labelled = new Set<string>();
	for (let i = 0; i < operations.length; i++) {
		const op = operations[i];
		try {
			if (!isRecord(op) || typeof op.op !== 'string' || !(WORKFLOW_EDIT_OPS as readonly string[]).includes(op.op)) {
				throw new EditError(`"op" must be one of: ${WORKFLOW_EDIT_OPS.join(', ')}.`);
			}
			const name = op.op as WorkflowEditOpName;
			const unknown = Object.keys(op).filter(k => !KNOWN_KEYS[name].includes(k));
			if (unknown.length > 0) {
				throw new EditError(`${name} does not take ${unknown.map(k => `"${k}"`).join(', ')}. It takes: ${KNOWN_KEYS[name].filter(k => k !== 'op').join(', ')}.`);
			}
			switch (name) {
				case 'add_node': {
					const title = String(op.title ?? '').trim();
					if (!title) {
						throw new EditError('add_node needs a "title".');
					}
					let id: string;
					if (op.id !== undefined) {
						id = String(op.id).trim();
						if (!ID_PATTERN.test(id)) {
							throw new EditError(`node id '${String(op.id)}' may only use letters, digits, _, - and . (at most 64).`);
						}
						if (data.nodes.some(n => String(n.id) === id)) {
							throw new EditError(`a node with id '${id}' already exists; give the new node another id.`);
						}
					} else {
						id = newId('node');
					}
					const type = shapeOf(op.shape, title);
					const node: Json = { id, type, label: title, x: 0, y: 0, width: 0, height: 0, pipeline: [] };
					if (op.description !== undefined && String(op.description).trim()) {
						node.description = String(op.description).trim();
					}
					if (op.variables !== undefined) {
						node.outputVariables = variablesOf(op.variables);
					}
					data.nodes.push(node);
					if (op.cards !== undefined) {
						if (!Array.isArray(op.cards)) {
							throw new EditError('"cards" must be a list of cards ({type, title, variable, settings}).');
						}
						op.cards.forEach((c, k) => {
							if (!isRecord(c)) {
								throw new EditError(`cards[${k}] must be an object {type, title, variable, settings}.`);
							}
							const r = addCard(node, { ...c, op: 'add_card' }, newId, i);
							created.cards.push({ node: id, ...r });
						});
					}
					if (!(node.pipeline as unknown[]).length) {
						delete node.pipeline;
					}
					Object.assign(node, sizeFor(node));
					const pos = positionOf(op.position);
					if (pos) {
						node.x = pos.x;
						node.y = pos.y;
					} else {
						pending.add(id);
					}
					touched.add(id);
					created.nodes[op.id !== undefined ? String(op.id) : id] = id;
					done.push(`added node ${id} '${title}'`);
					break;
				}
				case 'update_node': {
					const node = findNode(data, op.node);
					const changed: string[] = [];
					if (op.title !== undefined) {
						const t = String(op.title).trim();
						if (!t) {
							throw new EditError('"title" cannot be empty.');
						}
						node.label = t;
						changed.push('title');
					}
					if (op.shape !== undefined) {
						node.type = shapeOf(op.shape, String(node.label));
						if (node.type === 'circle' && Array.isArray(node.pipeline) && node.pipeline.length > 0) {
							throw new EditError(`node ${String(node.id)} has cards; a circle (Start / End) node cannot hold cards.`);
						}
						changed.push('shape');
					}
					if (op.description !== undefined) {
						const d = String(op.description ?? '').trim();
						if (d) {
							node.description = d;
						} else {
							delete node.description;
						}
						changed.push(d ? 'description' : 'description (cleared)');
					}
					if (op.variables !== undefined) {
						node.outputVariables = variablesOf(op.variables);
						delete node.outputVariable;
						changed.push('variables');
					}
					const pos = positionOf(op.position);
					if (pos) {
						node.x = pos.x;
						node.y = pos.y;
						changed.push('position');
					}
					if (op.move_by !== undefined) {
						if (!isRecord(op.move_by) || typeof op.move_by.dx !== 'number' || typeof op.move_by.dy !== 'number' || !Number.isFinite(op.move_by.dx) || !Number.isFinite(op.move_by.dy)) {
							throw new EditError('"move_by" must be {dx: number, dy: number} (canvas pixels; dy > 0 is down).');
						}
						node.x = Math.max(0, Math.round(Number(node.x) + op.move_by.dx));
						node.y = Math.max(0, Math.round(Number(node.y) + op.move_by.dy));
						changed.push('position');
					}
					if (op.text_style !== undefined) {
						changed.push(`text style ${applyTextStyle(node, op.text_style)}`);
					}
					if (op.color !== undefined) {
						node.color = colorOf(op.color, 'color');
						changed.push('color');
					}
					if (op.text_color !== undefined) {
						node.textColor = colorOf(op.text_color, 'text_color');
						changed.push('text color');
					}
					// CI-147: the size the user asked for ("make this box bigger"); it wins over the automatic size below
					const size = sizeChangeOf(node, op);
					if (changed.length === 0 && !size) {
						throw new EditError('update_node changes nothing: give title, shape, description, position, move_by, variables, width, height, scale, color, text_color or text_style.');
					}
					if (op.shape !== undefined) {
						Object.assign(node, sizeFor(node));
					} else if (op.description !== undefined && node.type !== 'circle' && node.type !== 'diamond') {
						node.height = Math.max(Number(node.height), stepHeight(node));
					}
					if (size) {
						node.width = size.width;
						node.height = size.height;
						changed.push(`size ${size.width}x${size.height}`);
					}
					touched.add(String(node.id));
					done.push(`changed node ${String(node.id)}: ${changed.join(', ')}`);
					break;
				}
				case 'remove_node': {
					const node = findNode(data, op.node);
					const id = String(node.id);
					if (op.keep_flow === true) {
						// CI-147: "remove this step but keep the flow connected": every node before it links to every node after it
						const bridged = bridgeAround(data, id, newId, created.links, labelled);
						done.push(`bridged ${bridged} link(s) around node ${id}`);
					}
					const before = data.links.length;
					data.links = data.links.filter(l => String(l.from) !== id && String(l.to) !== id);
					data.nodes = data.nodes.filter(n => n !== node);
					pending.delete(id);
					done.push(`removed node ${id} '${String(node.label)}' and its ${before - data.links.length} link(s)`);
					break;
				}
				case 'split_node':
				case 'merge_nodes':
				case 'insert_node':
				case 'duplicate_nodes':
				case 'align_nodes':
				case 'distribute_nodes':
				case 'layout_nodes':
				case 'move_card':
				case 'copy_card':
				case 'update_link':
				case 'add_loop':
				case 'add_branch':
					SELECTION_OPS[name]({ data, newId, touched, labelled, created, done, opIndex: i }, op);
					break;
				case 'add_link': {
					const from = findNode(data, op.from, 'from');
					const to = findNode(data, op.to, 'to');
					let id: string;
					if (op.id !== undefined) {
						id = String(op.id).trim();
						if (!ID_PATTERN.test(id) || data.links.some(l => String(l.id) === id)) {
							throw new EditError(`link id '${String(op.id)}' is not valid or already used.`);
						}
					} else {
						id = newId('link');
					}
					const cond = String(op.condition ?? '').trim();
					if (data.links.some(l => String(l.from) === String(from.id) && String(l.to) === String(to.id) && String(l.label ?? '').trim() === cond)) {
						throw new EditError(`a link from ${String(from.id)} to ${String(to.id)}${cond ? ` with condition '${cond}'` : ''} already exists.`);
					}
					const link: Json = { id, from: String(from.id), to: String(to.id), style: 'arrow-single' };
					if (cond) {
						link.label = cond;
						link.condition = cond;
					}
					data.links.push(link);
					created.links.push(id);
					labelled.add(id);
					done.push(`linked ${String(from.id)} -> ${String(to.id)}${cond ? ` when '${cond}'` : ''}`);
					break;
				}
				case 'remove_link': {
					const link = findLink(data, op);
					data.links = data.links.filter(l => l !== link);
					done.push(`removed link ${String(link.id)} (${String(link.from)} -> ${String(link.to)})`);
					break;
				}
				case 'set_link_condition': {
					const link = findLink(data, op);
					if (op.condition === undefined) {
						throw new EditError('set_link_condition needs "condition" ("" removes it).');
					}
					const cond = String(op.condition ?? '').trim();
					if (cond) {
						link.label = cond;
						link.condition = cond;
					} else {
						delete link.label;
						delete link.condition;
					}
					labelled.add(String(link.id));
					done.push(cond ? `link ${String(link.id)} runs when '${cond}'` : `link ${String(link.id)} has no condition now`);
					break;
				}
				case 'add_card': {
					const node = findNode(data, op.node);
					const r = addCard(node, op, newId, i);
					created.cards.push({ node: String(node.id), ...r });
					if (!pending.has(String(node.id))) {
						node.height = Math.max(Number(node.height), sizeFor(node).height);
					} else {
						Object.assign(node, sizeFor(node));
					}
					touched.add(String(node.id));
					done.push(`added card '${r.title}' (${String(op.type)}) to node ${String(node.id)}`);
					break;
				}
				case 'update_card': {
					const node = findNode(data, op.node);
					const { step, comp } = findCard(node, op.card);
					Object.assign(op, cardOpAliases(op));
					const type = String(comp.type);
					const changed: string[] = [];
					const limitsBefore = agentLimitsOf(comp);
					// CI-197: as the card shows them (a card saved before CI-197 gets Read memory from its old switch)
					const toolsBefore = aiAgentTicks(pickAiAgentConfig(comp), {});
					if (op.title !== undefined) {
						const t = String(op.title).trim();
						if (!t) {
							throw new EditError('"title" cannot be empty.');
						}
						if (cardTitleTaken(node, t, String(comp.id))) {
							throw new EditError(`node ${String(node.id)} already has a card titled '${t}'.`);
						}
						comp.label = t;
						if (!comp.outputVariableManual && op.variable === undefined && !NO_VARIABLE_TYPES.has(type)) {
							comp.outputVariableName = generateSmartPythonVarName(t, type);
						}
						changed.push('title');
					}
					if (op.settings !== undefined) {
						applySettings(comp, type, op.settings, newId);
						changed.push(`settings ${Object.keys(isRecord(op.settings) ? op.settings : {}).join(', ')}`);
					}
					if (op.variable !== undefined) {
						setVariable(comp, op.variable);
						changed.push('variable');
					}
					if (op.ignore_error !== undefined) {
						comp.ignoreError = op.ignore_error === true;
						changed.push('ignore_error');
					}
					if (op.disabled !== undefined) {
						comp.disabled = op.disabled === true;
						changed.push(op.disabled === true ? 'turned off' : 'turned on');
					}
					if (changed.length === 0) {
						throw new EditError('update_card changes nothing: give title, variable, settings, ignore_error or disabled.');
					}
					// CI-169: the goal / rules / permissions changed (or the AI gave the user's words): check the permissions again
					if (op.user_said !== undefined || (isRecord(op.settings) && Object.keys(op.settings).some(k => AGENT_PERMISSION_INPUTS.includes(k)))) {
						grantCardPermissions(node, comp, op, toolsBefore);
					}
					recordCardLimits(node, comp, op, limitsBefore);
					syncStep(step);
					done.push(`changed card '${String(comp.label)}' in node ${String(node.id)}: ${changed.join(', ')}`);
					break;
				}
				case 'remove_card': {
					const node = findNode(data, op.node);
					const { comp, index } = findCard(node, op.card);
					(node.pipeline as unknown[]).splice(index, 1);
					if (!(node.pipeline as unknown[]).length) {
						delete node.pipeline;
					}
					done.push(`removed card '${String(comp.label)}' from node ${String(node.id)}`);
					break;
				}
				case 'set_workflow_settings': {
					// CI-155: "Put each run's results in its own folder"
					const value = op[RUN_FOLDERS_AI_SETTING];
					if (value === undefined) {
						throw new EditError(`set_workflow_settings needs "${RUN_FOLDERS_AI_SETTING}": true or false.`);
					}
					if (typeof value !== 'boolean') {
						throw new EditError(`"${RUN_FOLDERS_AI_SETTING}" must be true or false.`);
					}
					data[RUN_FOLDERS_SETTING_KEY] = value;
					done.push(`set "Put each run's results in its own folder" ${value ? 'on' : 'off'}`);
					break;
				}
			}
		} catch (err) {
			const msg = err instanceof EditError ? err.message : (err instanceof Error ? err.message : String(err));
			return { ok: false, error: `Operation ${i + 1} (${isRecord(op) ? String(op.op ?? '?') : '?'}): ${msg} Nothing was changed.`, done: [], created: { nodes: {}, links: [], cards: [] }, placed: [], moved: [] };
		}
	}
	// CI-196: a condition the run cannot work out is never rewritten from its words; the bad_condition warning sends it
	// back to the AI, which fixes it by what it meant
	const conditionsFixed: { link: string; was: string; now: string }[] = [];
	const placed = placeNewNodes(data, pending);
	const moved = separateOverlappingNodes(data, touched);
	placeEditedLinkLabels(data, labelled);
	return { ok: true, data, done, created, placed, moved, ...(conditionsFixed.length ? { conditionsFixed } : {}) };
}

/** A new canvas for a workflow ticket that has no canvas file yet: a Start node only. */
export function emptyWorkflowCanvas(): Json & { nodes: Json[]; links: Json[] } {
	// CI-155: a new workflow puts each run's results in its own folder
	return { nodes: [{ id: 'start', type: 'circle', x: 200, y: 40, width: 64, height: 64, label: 'Start' }], links: [], routingMode: 'orthogonal', [RUN_FOLDERS_SETTING_KEY]: true };
}

/**
 * CI-177: the model (AI Prompt / AI Agent card) only where a step needs it: always sent (in {@link WORKFLOW_BUILD_GUIDANCE}
 * rule 5), kept to one sentence; the examples are in {@link WORKFLOW_BUILD_GUIDE} (MODEL ONLY WHERE NEEDED).
 */
export const PREFER_FIXED_CARDS_RULE = 'Use the model (AI Prompt / AI Agent) only where a step needs written language or open judgement; when a fixed card (Python, Shell, Display, Create Tickets, Run Tickets, a link condition) can do it, use that: fewer tokens, less cost and risk.';

/** CI-177: the same for the cards of a template (the CUSTOM MODULES section of Agent Central's system prompt). */
export const PREFER_FIXED_CARDS_TEMPLATE_RULE = 'Template cards too: an AI card only for written language or open judgement; formatting, counting, checking or creating tickets is a fixed card (Python, Shell, Display, Check, Create Tickets).';

/** CI-177: the examples of {@link PREFER_FIXED_CARDS_RULE}, in the on-demand build_guide (workflows and templates). */
export const PREFER_FIXED_CARDS_GUIDE = 'MODEL ONLY WHERE NEEDED (workflow steps and template cards alike): an AI Prompt or AI Agent card costs tokens and can be wrong, so use one only for writing text a person reads or for open judgement. Examples: formatting or joining values into a text -> Python (OUTPUT = f"...") or Display with {variables}, not AI Prompt; checking that a file exists or tests pass -> Shell, then a link condition (in a template: Shell + Check), not AI Agent; creating one ticket per item of a list -> Create Tickets (or Python CREATE_TICKETS), not AI Agent; counting, filtering or sorting data -> Python. An AI Agent card that does run: give it a goal one tool call or script can reach.';

/** CI-146: the heading the answer must use word for word (the user keeps or removes each item under it). */
export const WHAT_I_ADDED_HEADING = 'What I added that you didn\'t mention';

/**
 * How the AI builds a workflow from a description: the SHORT rules that are always in Agent Central's system prompt
 * and the AI Agent card's (when they have anyagent_edit_workflow). CI-173: the details (tickets first, permissions,
 * limits, what to cover) are in {@link WORKFLOW_BUILD_GUIDE}, which anyagent_get_workflow_context returns as
 * build_guide when the AI starts building; the always-sent text stays short so a small model keeps to it.
 */
export const WORKFLOW_BUILD_GUIDANCE = [
	'BUILDING A WORKFLOW FROM A DESCRIPTION (read it with anyagent_get_workflow_context and anyagent_get_workflow; build or change its nodes, links, conditions and cards ONLY with anyagent_edit_workflow, never with anyagent_edit_components, which is for template and Freestyle ticket cards):',
	'1. Where: on the workflow canvas the user is looking at. When no workflow is open (e.g. the focus is the workspace root or a ticket that is not a workflow), or the open one already holds a different flow, first create a workflow ticket (anyagent_create_ticket, ticket_type "workflow"), then build in it.',
	'2. Gather once: anyagent_get_workflow_context (its build_guide has the full building rules: follow them), anyagent_get_workflow, and anyagent_list_custom_modules for the templates. Do not read the same thing again. A locked canvas: tell the user to unlock it.',
	'3. Plan the steps, the decisions (a condition on each link), loops (a counter and an exit), the inputs (an Inputs card in the first step) and the result (ONE Output card, in ONE last step where the branches meet).',
	'4. Build RUNNABLE steps (each with the cards that do its work) in a few large anyagent_edit_workflow calls: one call can add all nodes with their cards and links. Only when the user asks for just the outline, frame or logic: a SKELETON (nodes and links, no cards).',
	'5. Prefer tickets and concrete cards: the document or result of a step is a ticket made by a Create Tickets card from a template (an AI Prompt card before it writes the content); when no template fits, create one first (anyagent_generate_custom_module) and then use it in that step\'s Create Tickets card (wfTicketType = its id). An AI Agent card only for open-ended multi-step work. ' + PREFER_FIXED_CARDS_RULE,
	'6. A run waits for a person ONLY at an Action Buttons card (type button_group); a title or description never makes it wait.',
	`7. Fix the warnings of the result ("A run will NOT start" must be fixed). Then answer with a short summary, followed by a line with exactly this heading, word for word: ${WHAT_I_ADDED_HEADING}`,
	'   (do not reword it: not "Things I added"). Under it, a numbered list, one item per line (what and why), including each AI Prompt / AI Agent card you used and why a fixed card could not do it, each permission ticked on an AI Agent card and each limit you set.'
].join('\n');

/**
 * CI-173: the full rules for building a workflow, given when they are needed: anyagent_get_workflow_context returns it
 * as `build_guide` (it is called first when the AI starts to build). Holds what CI-146 .. CI-171 added to the always-sent
 * prompt and tool texts, in one place.
 */
export const WORKFLOW_BUILD_GUIDE = [
	'WHAT GOES INTO A STEP: for each step judge whether it is better done as a TICKET (a Create Tickets card that creates a ticket from a template, or a Run Tickets card that runs one) or as cards directly in the node (AI Prompt to write text, Python, HTTP Request, Shell, Get Tickets ...). When neither is clearly better, prefer tickets: a ticket leaves a trace and holds its result after the run.',
	'DOCUMENTS FROM A TEMPLATE: an AI Prompt card writes the text ({"type": "prompt", "title": "Write Spec", "variable": "spec_text", "settings": {"defaultContent": "Write the requirement spec of {project}"}}), then a Create Tickets card in the same step creates the ticket: {"type": "create_tickets", "title": "Create Spec Ticket", "settings": {"wfTicketType": "<template id>", "wfTicketTitle": "...", "wfTicketParams": {"<template input>": "{spec_text}"}}}. When no existing template fits, create one first with anyagent_generate_custom_module (with an Inputs card for the values a ticket needs and an Output card for its result), then use its id. A ticket made this way must run on its own: after each save, the {variables} its template\'s runnable cards use but do not define are added to that template\'s Inputs (templates_updated / tell_the_user say so); give their values in wfTicketParams or as workflow variables of the same name.',
	PREFER_FIXED_CARDS_GUIDE,
	'AI AGENT CARDS (type ai_agent): only for steps that need open-ended multi-step judgement, or when the user asks for one. It gets only the tools of its permissions: settings agentTools (a new card has ["tickets.read", "tickets.create", "tickets.run", "templates.read", "memory.read"]; memory.read gives it the saved memories list and the tools to read them, leave it out for a card that must not use memory) and agentScope (in a workflow node, without agentScope it works on the whole workspace). Decide what each card must read, create, change, delete or run and set agentTools in the same add_card / add_node / update_card. When the user\'s message asks for or allows an action ("create templates or tickets as needed", "delete ..."), tick that permission and give "user_said" with their words quoted. Low-risk needs (tickets.change, templates.create, templates.change) are ticked for you with the reason (permissions_granted). Deleting tickets or templates without the user\'s words: not ticked (permissions_not_granted): ask the user. Other workspaces or adding workspaces without the user\'s words: STOP and ask the user before you go on (stop_and_ask_the_user). A card that writes code needs files.read, files.create, files.change (files.delete) and commands.run (high-risk: only with user_said) and agentFolders = the project folder (a folder it only looks things up in also goes into agentReadOnlyFolders); running components directly needs components.run (+ commands.run / ssh.run / web.request by type).',
	'LIMITS: on AI Agent cards leave agentTimeLimitSec, agentMaxSteps and agentMaxTokens out: a limit only stops the run before it is done, and AnyAgent has its own rule for the time (none on the user\'s own server, 2 hours on a paid model). Set one only with user_said quoting the user. On other cards set shellTimeoutSec, pythonTimeoutSec, httpTimeoutMs, with "limits_reason" on that card: your estimate (e.g. "the test run takes about 15 min, so 1800 s"). The aim is a usable result, not a run that ends with nothing produced.',
	'CARD SETTINGS TO GET RIGHT: Inputs (parameters) {"parameters": [{"name": "project", "default_value": "My Site"}]}; Output (output) {"outputSpecs": [{"name": "summary", "value": "{summary_text}"}]}; Display (display) wfDisplayValue is a Python expression: show text with an f-string, e.g. f"Created {spec_ticket}", never plain words. A later node reads a card\'s result as {variable}. AI Prompt and AI Agent cards: leave targetProvider / targetModel out (the card then uses the user\'s own model); on an AI Agent card they are kept only when user_said quotes the user naming that model (a person can pick another model on the card).',
	'COVER WHAT THE USER DID NOT SAY, where it fits: a failure branch (a link with condition "fail" to a step that reports the error), a check for empty input, retries with a limit (counter + "attempt < 3" back / "attempt >= 3" out), an exit for every loop, a person approving risky or irreversible steps (an Action Buttons card: {"buttons": [{"label": "Approve"}, {"label": "Reject"}], "waitingPrompt": "..."} and links @review == \'Approve\'), timeouts on long steps, telling the user the result at the end, and steps that are safe to run again. Whether the AI may press Action Buttons is the user\'s setting on the card ("Let the AI press these buttons", default off); you cannot turn it on.',
	`IN THE ANSWER, under "${WHAT_I_ADDED_HEADING}": every AI Prompt / AI Agent card you used and why a fixed card could not do it, every permission ticked on an AI Agent card (permissions_granted: card, permission, why) and every limit you set (limits_set, with why); permissions_not_granted go in a separate sentence that asks the user.`
].join('\n');
