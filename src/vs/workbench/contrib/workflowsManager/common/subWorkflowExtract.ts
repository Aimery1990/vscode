/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { isMarkerNode } from './workflowFlowShape.js';
import { ICustomField, generateSmartPythonVarName } from '../../entityPersistence/common/entityPersistence.js';
import { IComponentNames, IWorkflowForReferences, findWorkflowNameReferences } from '../../customModules/common/componentNames.js';
import { getComponentSpec } from '../../customModules/common/componentRegistry.js';
import { getOutputVariableInfo, replaceOutputVariableInText, replaceOutputVariableReferences } from '../../customModules/common/outputVariable.js';

/**
 * Encapsulation as an "extract" refactor (CI-23): the selected nodes move into a new Sub-Workflow ticket (its own
 * canvas) and the parent canvas gets ONE node in their place, holding a Call Sub-Workflow step that references the new
 * ticket ID. Links crossing the selection border are rewired to that node, so the parent keeps its flow and no node
 * exists twice. This file is the pure graph rewrite; the editor creates the ticket and applies the result.
 */

export interface IExtractNodeLike {
	id: string;
	x: number;
	y: number;
	width: number;
	height: number;
	label?: string;
	pipeline?: unknown[];
}

export interface IExtractLinkLike {
	id: string;
	from: string;
	to: string;
	fromPort?: string;
	toPort?: string;
	label?: string;
	condition?: string;
	waypoints?: { x: number; y: number }[];
}

export interface IExtractFrame {
	x: number;
	y: number;
	width: number;
	height: number;
}

export interface ISubWorkflowExtraction<N extends IExtractNodeLike, L extends IExtractLinkLike> {
	readonly error?: undefined;
	/** Copies of the moved nodes, shifted so the sub-workflow canvas starts near its top-left corner. */
	readonly subNodes: N[];
	/** Copies of the links between moved nodes (same shift applied to their waypoints). */
	readonly subLinks: L[];
	/** The parent canvas after the rewrite: moved nodes removed, the call node at the place of the first moved one. */
	readonly parentNodes: N[];
	/** The parent links after the rewrite: internal links removed, border links rewired to the call node. */
	readonly parentLinks: L[];
	readonly callNode: N;
	/** Number of links that entered / left the selection (now ending / starting at the call node). */
	readonly incomingLinkCount: number;
	readonly outgoingLinkCount: number;
	/** Things the user should check after the rewrite (several entry points, branch conditions on exits). */
	readonly warnings: string[];
}

export interface ISubWorkflowExtractionError {
	readonly error: string;
}

/** Default size of the call node that replaces the selection. */
export const SUB_WORKFLOW_CALL_NODE_WIDTH = 220;
export const SUB_WORKFLOW_CALL_NODE_HEIGHT = 90;
/** Where the moved nodes start on the sub-workflow's own canvas. */
export const SUB_WORKFLOW_CANVAS_ORIGIN = { x: 80, y: 80 } as const;

function isRecord(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === 'object' && !Array.isArray(value);
}

function clone<T>(value: T): T {
	return JSON.parse(JSON.stringify(value));
}

/** The bounding box of the given nodes; `undefined` for none. */
export function getNodesFrame(nodes: readonly IExtractNodeLike[]): IExtractFrame | undefined {
	if (nodes.length === 0) {
		return undefined;
	}
	let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
	for (const n of nodes) {
		minX = Math.min(minX, n.x);
		minY = Math.min(minY, n.y);
		maxX = Math.max(maxX, n.x + (n.width || 0));
		maxY = Math.max(maxY, n.y + (n.height || 0));
	}
	return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

/** The frame of the call node: default size, centered on the selection's bounding box. */
export function getCallNodeFrame(selectionFrame: IExtractFrame): IExtractFrame {
	const width = SUB_WORKFLOW_CALL_NODE_WIDTH;
	const height = SUB_WORKFLOW_CALL_NODE_HEIGHT;
	return {
		x: Math.max(0, Math.round(selectionFrame.x + selectionFrame.width / 2 - width / 2)),
		y: Math.max(0, Math.round(selectionFrame.y + selectionFrame.height / 2 - height / 2)),
		width,
		height
	};
}

function withoutKeys<T extends object>(value: T, keys: readonly string[]): T {
	const copy = clone(value);
	for (const key of keys) {
		Reflect.deleteProperty(copy, key);
	}
	return copy;
}

function linkKey(link: IExtractLinkLike): string {
	return JSON.stringify([link.from, link.to, link.label ?? '', link.condition ?? '']);
}

/**
 * Rewrites the canvas for "extract into a Sub-Workflow". `makeCallNode` builds the replacement node for the given frame
 * (centered on the selection). Border links keep their id, style, label and condition; the end that touched the
 * selection now touches the call node (its port and waypoints are dropped, the editor routes them again). Duplicates
 * that would only differ by the removed geometry are merged. Returns an error for an empty or unknown selection.
 */
export function extractSubWorkflowFromCanvas<N extends IExtractNodeLike, L extends IExtractLinkLike>(
	nodes: readonly N[],
	links: readonly L[],
	selectedIds: Iterable<string>,
	makeCallNode: (frame: IExtractFrame) => N
): ISubWorkflowExtraction<N, L> | ISubWorkflowExtractionError {
	const wanted = new Set(selectedIds);
	const moved = nodes.filter(n => wanted.has(n.id));
	if (moved.length === 0) {
		return { error: 'Select at least one node to encapsulate as a Sub-Workflow.' };
	}
	const movedIds = new Set(moved.map(n => n.id));
	const frame = getNodesFrame(moved)!;
	const callNode = makeCallNode(getCallNodeFrame(frame));
	if (nodes.some(n => n.id === callNode.id)) {
		return { error: `The call node id '${callNode.id}' is already used on the canvas.` };
	}

	// Sub-workflow canvas: moved nodes and their internal links, shifted to the origin
	const dx = SUB_WORKFLOW_CANVAS_ORIGIN.x - frame.x;
	const dy = SUB_WORKFLOW_CANVAS_ORIGIN.y - frame.y;
	const subNodes = moved.map(n => {
		const copy = clone(n);
		copy.x = Math.round(n.x + dx);
		copy.y = Math.round(n.y + dy);
		return copy;
	});
	const subLinks: L[] = [];
	const parentLinks: L[] = [];
	const seenParentLinks = new Set<string>();
	const entryTargets = new Set<string>();
	const exitSources = new Set<string>();
	let incomingLinkCount = 0;
	let outgoingLinkCount = 0;
	let conditionalExits = 0;
	const pushParent = (link: L) => {
		const key = linkKey(link);
		if (!seenParentLinks.has(key)) {
			seenParentLinks.add(key);
			parentLinks.push(link);
		}
	};
	for (const link of links) {
		const fromInside = movedIds.has(link.from);
		const toInside = movedIds.has(link.to);
		if (fromInside && toInside) {
			const copy = clone(link);
			if (Array.isArray(copy.waypoints)) {
				copy.waypoints = copy.waypoints.map(p => ({ x: Math.round(p.x + dx), y: Math.round(p.y + dy) }));
			}
			subLinks.push(copy);
		} else if (toInside) {
			incomingLinkCount++;
			entryTargets.add(link.to);
			const rewired = withoutKeys(link, ['toPort', 'waypoints']);
			rewired.to = callNode.id;
			pushParent(rewired);
		} else if (fromInside) {
			outgoingLinkCount++;
			exitSources.add(link.from);
			if ((link.label || '').trim() || (link.condition || '').trim()) {
				conditionalExits++;
			}
			const rewired = withoutKeys(link, ['fromPort', 'waypoints']);
			rewired.from = callNode.id;
			pushParent(rewired);
		} else {
			pushParent(link);
		}
	}

	// Parent canvas: the call node takes the place (in z-order) of the first moved node
	const parentNodes: N[] = [];
	let placed = false;
	for (const n of nodes) {
		if (!movedIds.has(n.id)) {
			parentNodes.push(n);
		} else if (!placed) {
			parentNodes.push(callNode);
			placed = true;
		}
	}

	const warnings: string[] = [];
	if (entryTargets.size > 1) {
		warnings.push(`Links entered ${entryTargets.size} different selected nodes; they now all enter the call node, and the Sub-Workflow runs from its single start node.`);
	}
	if (conditionalExits > 0) {
		warnings.push(`${conditionalExits} outgoing link(s) had a label / condition; they now leave the call node and are evaluated after the Sub-Workflow returns.`);
	} else if (exitSources.size > 1) {
		warnings.push(`Links left ${exitSources.size} different selected nodes; they now all leave the call node.`);
	}
	return { subNodes, subLinks, parentNodes, parentLinks, callNode, incomingLinkCount, outgoingLinkCount, warnings };
}

/** Variable names a node may set: Inputs parameters, step targets, component output variables, node variables. */
function collectNodeVariableNames(node: unknown, into: Set<string>, includeInputs: boolean): void {
	if (!isRecord(node)) {
		return;
	}
	const add = (v: unknown) => {
		if (typeof v === 'string') {
			const name = v.trim().replace(/^@/, '');
			if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
				into.add(name);
			}
		}
	};
	if (isRecord(node.outputVariable)) {
		add(node.outputVariable.name);
	}
	for (const v of Array.isArray(node.outputVariables) ? node.outputVariables : []) {
		if (isRecord(v)) {
			add(v.name);
		}
	}
	for (const step of Array.isArray(node.pipeline) ? node.pipeline : []) {
		if (!isRecord(step)) {
			continue;
		}
		const comp = isRecord(step.component) ? step.component : undefined;
		if (comp?.type === 'parameters') {
			if (includeInputs) {
				for (const p of Array.isArray(comp.parameters) ? comp.parameters : []) {
					if (isRecord(p)) {
						add(p.name);
					}
				}
			}
			continue;
		}
		add(step.targetVariable);
		if (comp) {
			add(comp.outputVariableName);
		}
	}
}

/** Every variable name the given nodes may set (including the names of their Inputs parameters). */
export function collectCanvasVariableNames(nodes: readonly unknown[]): Set<string> {
	const names = new Set<string>();
	for (const n of nodes) {
		collectNodeVariableNames(n, names, true);
	}
	return names;
}

/**
 * Input bindings of the call step: each Sub-Workflow input is bound to the parent variable of the same name (`{name}`)
 * when the remaining parent canvas sets one; otherwise it stays empty and the Sub-Workflow default is used.
 */
export function buildExtractInputBindings(inputs: readonly { name: string }[], parentVariables: ReadonlySet<string>): Record<string, string> {
	const bindings: Record<string, string> = {};
	for (const input of inputs) {
		bindings[input.name] = parentVariables.has(input.name) ? `{${input.name}}` : '';
	}
	return bindings;
}

/**
 * Variables set inside the moved nodes (not their Inputs) that the remaining parent nodes still mention. After the
 * extract they only exist inside the Sub-Workflow, so the parent gets them through the call step's result instead.
 */
export function findVariablesUsedOutsideSelection(movedNodes: readonly unknown[], remainingNodes: readonly unknown[]): string[] {
	const produced = new Set<string>();
	for (const n of movedNodes) {
		collectNodeVariableNames(n, produced, false);
	}
	if (produced.size === 0) {
		return [];
	}
	const remainingSet = new Set<string>();
	for (const n of remainingNodes) {
		collectNodeVariableNames(n, remainingSet, true);
	}
	const text = remainingNodes.map(n => isRecord(n) ? JSON.stringify(n.pipeline ?? []) : '').join('\n');
	const used: string[] = [];
	for (const name of produced) {
		if (name.length < 3 || remainingSet.has(name)) {
			continue;
		}
		if (new RegExp(`(?<![A-Za-z0-9_])${name}(?![A-Za-z0-9_])`).test(text)) {
			used.push(name);
		}
	}
	return used.sort();
}

export interface ISubWorkflowCallNodeParams {
	nodeId: string;
	stepId: string;
	componentId: string;
	frame: IExtractFrame;
	subWorkflow: {
		id: string;
		name: string;
		sourceWorkflowUri?: string;
		inputs: readonly { name: string; label?: string; defaultValue?: string }[];
		outputs: readonly { label: string; varName: string; defaultFormat?: string }[];
	};
	inputBindings: Record<string, string>;
}

/** The node that replaces the selection: one Call Sub-Workflow step referencing the new ticket ID. */
export function buildSubWorkflowCallNode(params: ISubWorkflowCallNodeParams): IExtractNodeLike & { type: 'round-rect'; pipeline: { id: string; type: 'component'; label: string; component: ICustomField }[] } {
	const sub = params.subWorkflow;
	const component: ICustomField = {
		id: params.componentId,
		label: sub.name,
		type: 'sub_workflow',
		required: false,
		outputVariableName: generateSmartPythonVarName(sub.name, 'sub_workflow'),
		subWorkflowId: sub.id,
		subWorkflowName: sub.name,
		subWorkflowSourceUri: sub.sourceWorkflowUri,
		subWorkflowInputs: { ...params.inputBindings },
		subWorkflowInputDefs: sub.inputs.map(i => ({ name: i.name, label: i.label, defaultValue: i.defaultValue })),
		subWorkflowOutputDefs: sub.outputs.map(o => ({ label: o.label, varName: o.varName, defaultFormat: o.defaultFormat }))
	};
	return {
		id: params.nodeId,
		type: 'round-rect',
		x: params.frame.x,
		y: params.frame.y,
		width: params.frame.width,
		height: params.frame.height,
		label: sub.name,
		pipeline: [{ id: params.stepId, type: 'component', label: sub.name, component }]
	};
}

// ---------------------------------------------------------------------------------------------------------------------
// CI-101: variables crossing the selection border. The selected nodes may use variables set OUTSIDE the selection
// (Inputs of the parent, outputs of earlier nodes): they become inputs of the new Sub-Workflow, wired on the call node.
// References are found with the same scanner as the rename confirmation (componentNames / outputVariable): `{var}`,
// `{{var}}`, `{var.field}`, `TICKET_CONTEXT["var"]`, `.get("var"`, the plain `var` in Python code, in every text
// setting of a component (prompts, URLs, SQL, shell, Check values ...), in plain Python steps / scripts and in the
// conditions of the links between selected nodes.
// ---------------------------------------------------------------------------------------------------------------------

/** Where a variable comes from: an Inputs parameter, a component's output, a step target or a node variable. */
export type ExtractVariableSourceKind = 'input' | 'component' | 'step' | 'node';

export interface IExtractVariableSource {
	/** The variable name (`{name}`). */
	readonly name: string;
	/** The card title the value is also published under (`TICKET_CONTEXT["<Title>"]`), for component outputs. */
	readonly title?: string;
	readonly kind: ExtractVariableSourceKind;
	readonly nodeId: string;
	readonly nodeLabel: string;
	/** The component (or step) that sets it, e.g. `Inputs` or `Job Search`. */
	readonly setBy: string;
	/** Value type from the component registry (`any` when unknown). */
	readonly type: string;
	/** A constant default of the source (Inputs parameter without `{...}`), copied to the new input. */
	readonly defaultValue?: string;
	readonly options?: readonly string[];
}

/** A variable used inside the selection but set outside it: an input of the Sub-Workflow to be. */
export interface IExtractExternalVariable extends IExtractVariableSource {
	/** Places inside the selection that use it (`Node > Card (python)` ...). */
	readonly usedIn: string[];
	/** True when the selection reads it by the card title (`TICKET_CONTEXT["Job Search"]`); those are rewritten to the name. */
	readonly byTitle: boolean;
}

/** A variable set inside the selection and still used by the nodes that stay on the parent canvas. */
export interface IExtractDownstreamUse {
	readonly name: string;
	readonly setBy: string;
	readonly usedIn: string[];
	/** False: after the extract the parent only gets the call result, not this name (see {@link describeDownstreamUse}). */
	readonly resolvesThroughCall: boolean;
}

export interface IExtractVariableReport {
	readonly inputs: IExtractExternalVariable[];
	readonly outputs: IExtractDownstreamUse[];
}

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

function asComponent(value: unknown): ICustomField | undefined {
	return isRecord(value) && typeof value.type === 'string' ? value as unknown as ICustomField : undefined;
}

function nodeLabelOf(node: Record<string, unknown>): string {
	return String(node.label || node.id || '').replace(/\s+/g, ' ').trim();
}

/** The variables one node sets, with their source (Inputs parameters, component outputs, step targets, node variables). */
export function collectNodeVariableSources(node: unknown): IExtractVariableSource[] {
	if (!isRecord(node)) {
		return [];
	}
	const out: IExtractVariableSource[] = [];
	const nodeId = String(node.id || '');
	const nodeLabel = nodeLabelOf(node);
	const push = (source: Omit<IExtractVariableSource, 'nodeId' | 'nodeLabel'>) => {
		const name = source.name.trim().replace(/^@/, '');
		if (IDENTIFIER.test(name)) {
			out.push({ ...source, name, nodeId, nodeLabel });
		}
	};
	for (const step of Array.isArray(node.pipeline) ? node.pipeline : []) {
		if (!isRecord(step) || step.disabled === true) {
			continue;
		}
		const comp = asComponent(step.component);
		if (comp?.type === 'parameters') {
			for (const p of Array.isArray(comp.parameters) ? comp.parameters : []) {
				if (!isRecord(p) || typeof p.name !== 'string') {
					continue;
				}
				const def = typeof p.defaultValue === 'string' ? p.defaultValue : (p.defaultValue === undefined || p.defaultValue === null ? '' : String(p.defaultValue));
				push({
					name: p.name, kind: 'input', setBy: comp.label || 'Inputs', type: 'any',
					defaultValue: def && !def.includes('{') ? def : undefined,
					options: Array.isArray(p.options) && p.options.length > 0 ? p.options.map(String) : undefined
				});
			}
			continue;
		}
		if (comp) {
			const info = getOutputVariableInfo(comp);
			const name = info?.name || (typeof step.targetVariable === 'string' ? step.targetVariable : '');
			if (name) {
				const type = getComponentSpec(comp.type)?.outputs.find(o => o.name === '{var}')?.type || 'any';
				push({ name, title: (comp.label || '').trim() || undefined, kind: 'component', setBy: comp.label || comp.type, type });
			}
			continue;
		}
		if (typeof step.targetVariable === 'string' && step.targetVariable.trim()) {
			push({ name: step.targetVariable, kind: 'step', setBy: String(step.label || step.targetVariable), type: 'any' });
		}
	}
	const nodeVars = [...(isRecord(node.outputVariable) ? [node.outputVariable] : []), ...(Array.isArray(node.outputVariables) ? node.outputVariables : [])];
	for (const v of nodeVars) {
		if (isRecord(v) && typeof v.name === 'string') {
			push({ name: v.name, kind: 'node', setBy: nodeLabel, type: 'any' });
		}
	}
	return out;
}

function referencePlaces(scope: IWorkflowForReferences, names: IComponentNames): string[] {
	const places: string[] = [];
	for (const ref of findWorkflowNameReferences(scope, '\u0000', '\u0000', names)) {
		if (!places.includes(ref.place)) {
			places.push(ref.place);
		}
	}
	return places;
}

/**
 * The variables crossing the border of the selection `selectedIds`:
 * - `inputs`: used inside the selection, set by a node outside it and by no selected node (first source wins);
 * - `outputs`: set inside the selection and still used by a node (or link) that stays on the parent canvas.
 */
export function detectExtractVariables(nodes: readonly unknown[], links: readonly IExtractLinkLike[], selectedIds: Iterable<string>): IExtractVariableReport {
	const wanted = new Set(selectedIds);
	const idOf = (n: unknown) => isRecord(n) ? String(n.id || '') : '';
	const inside = nodes.filter(n => wanted.has(idOf(n)));
	const outside = nodes.filter(n => !wanted.has(idOf(n)));
	const insideIds = new Set(inside.map(idOf));
	const scopeOf = (scopeNodes: readonly unknown[], scopeLinks: readonly IExtractLinkLike[]): IWorkflowForReferences => ({
		nodes: scopeNodes.filter(isRecord).map(n => ({ ...n, id: String(n.id || '') })),
		links: scopeLinks
	});
	const insideScope = scopeOf(inside, links.filter(l => insideIds.has(l.from) && insideIds.has(l.to)));
	const outsideScope = scopeOf(outside, links.filter(l => !(insideIds.has(l.from) && insideIds.has(l.to))));

	const insideSources = inside.flatMap(collectNodeVariableSources);
	const producedInside = new Set<string>();
	for (const s of insideSources) {
		producedInside.add(s.name);
		if (s.title) {
			producedInside.add(s.title);
		}
	}

	const inputs: IExtractExternalVariable[] = [];
	const seen = new Set<string>();
	for (const source of outside.flatMap(collectNodeVariableSources)) {
		if (seen.has(source.name) || producedInside.has(source.name)) {
			continue;
		}
		const byName = referencePlaces(insideScope, { label: '', variable: source.name });
		const title = source.title && source.title !== source.name && !producedInside.has(source.title) ? source.title : undefined;
		const byTitle = title ? referencePlaces(insideScope, { label: title }) : [];
		if (byName.length === 0 && byTitle.length === 0) {
			continue;
		}
		seen.add(source.name);
		inputs.push({ ...source, usedIn: [...new Set([...byName, ...byTitle])], byTitle: byTitle.length > 0 });
	}

	const outputs: IExtractDownstreamUse[] = [];
	const seenOut = new Set<string>();
	for (const source of insideSources) {
		if (source.kind === 'input' || seenOut.has(source.name)) {
			continue;
		}
		const places = [...referencePlaces(outsideScope, { label: '', variable: source.name }), ...(source.title && source.title !== source.name ? referencePlaces(outsideScope, { label: source.title }) : [])];
		if (places.length === 0) {
			continue;
		}
		seenOut.add(source.name);
		// The call step publishes ONE value (the Sub-Workflow result) under its own variable / title, never the inner names
		outputs.push({ name: source.name, setBy: source.setBy, usedIn: [...new Set(places)], resolvesThroughCall: false });
	}
	return { inputs, outputs };
}

/** The note shown for a downstream use: where the value is read from after the extract, or a warning. */
export function describeDownstreamUse(use: IExtractDownstreamUse, callResultVariable: string): string {
	return use.resolvesThroughCall
		? `{${use.name}} will be read from the sub-workflow's output.`
		: `Warning: {${use.name}} will no longer exist in this workflow. This workflow only receives the sub-workflow's result as {${callResultVariable}}: read the value from there (export it with an Output node inside the sub-workflow).`;
}

/** Only the detected variables the user kept ticked (all when `chosenNames` is undefined). */
export function selectExtractInputs(detected: readonly IExtractExternalVariable[], chosenNames?: Iterable<string>): IExtractExternalVariable[] {
	if (!chosenNames) {
		return [...detected];
	}
	const chosen = new Set(chosenNames);
	return detected.filter(v => chosen.has(v.name));
}

/** Call-step bindings for the chosen inputs: each input gets the parent's variable of the same name, `{name}`. */
export function buildExternalInputBindings(inputs: readonly IExtractExternalVariable[]): Record<string, string> {
	const bindings: Record<string, string> = {};
	for (const v of inputs) {
		bindings[v.name] = `{${v.name}}`;
	}
	return bindings;
}

/**
 * Inside the moved nodes (copies; mutated), references to an outside card by its title (`TICKET_CONTEXT["Job Search"]`,
 * `{Job Search}`) become references to the input name (`TICKET_CONTEXT["job_search"]`): the Sub-Workflow only receives
 * the value under that name. Returns the number of rewritten references.
 */
export function rewriteTitleReferences(subNodes: readonly unknown[], subLinks: readonly IExtractLinkLike[], inputs: readonly IExtractExternalVariable[]): number {
	let count = 0;
	for (const v of inputs) {
		if (!v.byTitle || !v.title) {
			continue;
		}
		for (const n of subNodes) {
			if (!isRecord(n)) {
				continue;
			}
			const steps = Array.isArray(n.pipeline) ? n.pipeline.filter(isRecord) : [];
			count += replaceOutputVariableReferences(steps.map(s => asComponent(s.component)).filter((c): c is ICustomField => !!c), '\u0000', v.title, v.name);
			for (const s of steps) {
				if (asComponent(s.component)) {
					continue;
				}
				for (const key of ['expression', 'parameters']) {
					if (typeof s[key] === 'string') {
						const r = replaceOutputVariableInText(s[key] as string, v.title, v.name, false);
						s[key] = r.text;
						count += r.count;
					}
				}
			}
			if (typeof n.pythonScript === 'string') {
				const r = replaceOutputVariableInText(n.pythonScript, v.title, v.name, false);
				n.pythonScript = r.text;
				count += r.count;
			}
		}
		for (const l of subLinks) {
			for (const key of ['condition', 'label'] as const) {
				if (typeof l[key] === 'string') {
					const r = replaceOutputVariableInText(l[key]!, v.title, v.name, false);
					l[key] = r.text;
					count += r.count;
				}
			}
		}
	}
	return count;
}

export interface IExtractInputsFactory<N, L> {
	newId(prefix: string): string;
	/** A new node with the given frame, label and pipeline (the Inputs step). */
	node(frame: IExtractFrame, label: string, pipeline: unknown[]): N;
	link(from: string, to: string): L;
}

export interface IExtractInputsResult<N, L> {
	readonly nodes: N[];
	readonly links: L[];
	/** The node holding the inputs (new, or the existing start node with Inputs). */
	readonly inputsNodeId: string;
	readonly created: boolean;
	/** Names added as parameters (existing ones are kept as they are). */
	readonly added: string[];
}

function parameterDefs(inputs: readonly IExtractExternalVariable[], newId: (prefix: string) => string, exclude: ReadonlySet<string>): Record<string, unknown>[] {
	return inputs.filter(v => !exclude.has(v.name.toLowerCase())).map(v => {
		const p: Record<string, unknown> = {
			id: newId('param'),
			name: v.name,
			defaultValue: v.defaultValue ?? '',
			description: `Passed from '${v.setBy}' (${v.nodeLabel}) of the calling workflow${v.type && v.type !== 'any' ? `; ${v.type}` : ''}.`
		};
		if (v.options && v.options.length > 0) {
			p.options = [...v.options];
		}
		return p;
	});
}

/**
 * Gives the Sub-Workflow canvas (`nodes` / `links`: the moved copies) one input per variable, at its START: when its
 * single entry node already holds an Inputs component, the parameters are added there; otherwise a new "Inputs" node is
 * placed before the entry node(s) (after a plain Start circle), linked to them, and the other nodes move aside.
 */
export function addSubWorkflowInputs<N extends IExtractNodeLike, L extends IExtractLinkLike>(
	nodes: readonly N[],
	links: readonly L[],
	inputs: readonly IExtractExternalVariable[],
	factory: IExtractInputsFactory<N, L>
): IExtractInputsResult<N, L> {
	const outNodes = nodes.map(n => clone(n));
	const outLinks = links.map(l => clone(l));
	if (inputs.length === 0) {
		return { nodes: outNodes, links: outLinks, inputsNodeId: '', created: false, added: [] };
	}
	const targets = new Set(outLinks.map(l => l.to));
	const roots = outNodes.filter(n => !targets.has(n.id) && (n as IExtractNodeLike & { type?: string }).type !== 'diamond');
	const paramsStepOf = (n: N) => (Array.isArray(n.pipeline) ? n.pipeline : []).find(s => isRecord(s) && asComponent(s.component)?.type === 'parameters') as { component: ICustomField } | undefined;

	// 1. a single entry node with Inputs: extend it
	if (roots.length === 1) {
		const step = paramsStepOf(roots[0]);
		if (step) {
			const existing = new Set((step.component.parameters || []).map(p => (p.name || '').trim().toLowerCase()));
			const defs = parameterDefs(inputs, factory.newId, existing);
			step.component.parameters = [...(step.component.parameters || []), ...defs as unknown as NonNullable<ICustomField['parameters']>];
			return { nodes: outNodes, links: outLinks, inputsNodeId: roots[0].id, created: false, added: defs.map(d => String(d.name)) };
		}
	}

	// 2. a new Inputs node before the entry node(s)
	// CI-117: a plain Start circle is a circle with no cards (its title is not read)
	const isStartCircle = (n: N) => isMarkerNode({ id: n.id, type: (n as IExtractNodeLike & { type?: string }).type, pipeline: Array.isArray(n.pipeline) ? n.pipeline : undefined });
	const start = roots.length === 1 && isStartCircle(roots[0]) ? roots[0] : undefined;
	const frame = getNodesFrame(outNodes) ?? { x: SUB_WORKFLOW_CANVAS_ORIGIN.x, y: SUB_WORKFLOW_CANVAS_ORIGIN.y, width: 0, height: 0 };
	const horizontal = frame.width >= frame.height;
	const width = SUB_WORKFLOW_CALL_NODE_WIDTH;
	const height = SUB_WORKFLOW_CALL_NODE_HEIGHT;
	const gap = 80;
	const anchor = start ?? roots[0] ?? outNodes[0];
	const inputsFrame: IExtractFrame = horizontal
		? { x: frame.x, y: anchor ? Math.round(anchor.y + (anchor.height || 0) / 2 - height / 2) : frame.y, width, height }
		: { x: anchor ? Math.round(anchor.x + (anchor.width || 0) / 2 - width / 2) : frame.x, y: frame.y, width, height };
	inputsFrame.x = Math.max(0, inputsFrame.x);
	inputsFrame.y = Math.max(0, inputsFrame.y);
	const shift = { x: horizontal ? width + gap : 0, y: horizontal ? 0 : height + gap };
	for (const n of outNodes) {
		n.x += shift.x;
		n.y += shift.y;
	}
	for (const l of outLinks) {
		if (Array.isArray(l.waypoints)) {
			l.waypoints = l.waypoints.map(p => ({ x: p.x + shift.x, y: p.y + shift.y }));
		}
	}
	const componentId = factory.newId('comp');
	const pipeline = [{
		id: factory.newId('step'),
		type: 'component',
		label: 'Inputs',
		component: { id: componentId, label: 'Inputs', type: 'parameters', required: false, parameters: parameterDefs(inputs, factory.newId, new Set()) }
	}];
	const inputsNode = factory.node(inputsFrame, 'Inputs', pipeline);
	const newLinks: L[] = [];
	if (start) {
		// Start -> Inputs -> what Start led to
		for (const l of outLinks) {
			if (l.from === start.id) {
				l.from = inputsNode.id;
				delete l.fromPort;
				delete l.waypoints;
			}
		}
		newLinks.push(factory.link(start.id, inputsNode.id));
		// the Start circle goes first again
		start.x -= shift.x;
		start.y -= shift.y;
		inputsNode.x += shift.x;
		inputsNode.y += shift.y;
	} else {
		for (const r of roots) {
			newLinks.push(factory.link(inputsNode.id, r.id));
		}
	}
	return { nodes: [inputsNode, ...outNodes], links: [...newLinks, ...outLinks], inputsNodeId: inputsNode.id, created: true, added: inputs.map(v => v.name) };
}
