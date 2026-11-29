/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { ICustomField } from '../../entityPersistence/common/entityPersistence.js';
import { getOutputVariableInfo, replaceOutputVariableInText } from './outputVariable.js';
import { isTitleComponent } from './componentSchemaEdits.js';

/**
 * CI-82: a component's name is an index. Ticket values are stored under the component's label (`- **<Label>**: value`
 * in ticket.md), Python reads `TICKET_CONTEXT["<Label>"]` and other cards / workflows use its `{var}`. So:
 *
 * - The AI never renames an EXISTING component ({@link keepExistingComponentNames}); new components are named freely.
 * - A person may rename one where they own the structure (template designer, Freestyle ticket, workflow node), after a
 *   confirmation that lists the references in the same ticket / template / workflow ({@link describeRenameReferences}).
 *   Other tickets and workspaces are never scanned.
 *
 * Which saved component a component of a new structure is ({@link matchSavedComponents}):
 * 1. the saved component with the same id (ids ignore case);
 * 2. a saved component stored without an id (legacy) is identified by its label: it matches a component whose id is
 *    the id the template loader derives from that label ({@link legacyComponentId}) or whose label is the same;
 * 3. a component sent without an id matches the saved component with the same label;
 * 4. a component with an unknown id but the label of a saved component that nothing else matched is that component
 *    (its name does not change, so nothing is renamed);
 * 5. anything else is a NEW component.
 * Ids are present on every loaded component: the template loader gives an id-less component the id derived from its
 * label, a Freestyle structure one derived from its type and position, so a legacy structure keeps the same ids.
 */

/** What the AI is told when it tried to rename an existing component. */
export function keptNameNote(oldLabel: string): string {
	return `Component "${oldLabel}" kept its name: names of existing components can't be changed.`;
}

/** What the AI is told when it tried to change the variable of an existing component. */
export function keptVariableNote(label: string, variable: string): string {
	return `Component "${label}" kept its variable {${variable}}: names of existing components can't be changed.`;
}

/** What the AI is told when a new component would take the name of another one (values are stored by name). */
export function duplicateNameNote(label: string): string {
	return `Component "${label}" was not added: another component is already named "${label}".`;
}

/** Shown under every rename confirmation: the scan never leaves the current ticket / template / workflow. */
export const OTHER_TICKETS_NOT_CHECKED = 'Other tickets that use this name are not checked.';

function normalizeLabel(label: string | undefined): string {
	return (label || '').toLowerCase().replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
}

function normalizeId(id: string | undefined): string {
	return (id || '').trim().toLowerCase();
}

/** The id the template loader gives a component stored without one (derived from its label). */
export function legacyComponentId(label: string): string {
	return label.toLowerCase().replace(/[^a-z0-9_-]/g, '_').replace(/^_+|_+$/g, '');
}

/** For every component of `next`, the saved component it is (see the rules above), or `undefined` for a new one. */
export function matchSavedComponents<T extends Pick<ICustomField, 'id' | 'label'>>(saved: readonly T[], next: readonly T[]): Map<T, T | undefined> {
	const result = new Map<T, T | undefined>();
	const claimed = new Set<T>();
	const savedList = saved.filter(f => !!f);
	const claim = (candidate: T, found: T | undefined): boolean => {
		if (found && !claimed.has(found)) {
			claimed.add(found);
			result.set(candidate, found);
			return true;
		}
		return false;
	};
	const pending: T[] = [];
	// 1. same id
	for (const candidate of next) {
		if (!candidate) {
			continue;
		}
		const id = normalizeId(candidate.id);
		if (!(id && claim(candidate, savedList.find(s => normalizeId(s.id) === id)))) {
			pending.push(candidate);
		}
	}
	// 2. legacy saved components without an id: by the derived id or by label; 3. candidates without an id: by label
	const rest: T[] = [];
	for (const candidate of pending) {
		const id = normalizeId(candidate.id);
		const label = normalizeLabel(candidate.label);
		const legacy = savedList.find(s => !claimed.has(s) && !normalizeId(s.id) && (
			(!!id && legacyComponentId(s.label || '') === id) || (!!label && normalizeLabel(s.label) === label)));
		if (claim(candidate, legacy)) {
			continue;
		}
		if (!id && label && claim(candidate, savedList.find(s => !claimed.has(s) && normalizeLabel(s.label) === label))) {
			continue;
		}
		rest.push(candidate);
	}
	// 4. unknown id, same label as an unmatched saved component; 5. new
	for (const candidate of rest) {
		const label = normalizeLabel(candidate.label);
		if (!(label && claim(candidate, savedList.find(s => !claimed.has(s) && normalizeLabel(s.label) === label)))) {
			result.set(candidate, undefined);
		}
	}
	return result;
}

export interface IKeepExistingNamesResult {
	/** The components to save: existing ones with their saved names, new ones as sent (duplicates left out). */
	readonly fields: ICustomField[];
	/** One note per name that was kept or component that was left out (for the AI). */
	readonly notes: string[];
}

/**
 * The AI's new structure `next` with the names of the components already in `saved` (the structure on disk before
 * this edit) kept (CI-82): label, id, `outputVariableName` and `outputVariableManual` come from the saved component.
 * New components keep the names the AI gave them, unless the label is already taken (then they are left out, since
 * ticket values are stored by name). The Title is not touched. `next` is not modified.
 */
export function keepExistingComponentNames(saved: readonly ICustomField[], next: readonly ICustomField[]): IKeepExistingNamesResult {
	const fields: ICustomField[] = [];
	const notes: string[] = [];
	const matches = matchSavedComponents(saved, next);
	const taken = new Set<string>();
	// Names of the existing components first: a new component may not take one of them
	for (const candidate of next) {
		const match = matches.get(candidate);
		if (match) {
			taken.add(normalizeLabel(match.label || match.id));
		}
	}
	for (const candidate of next) {
		if (!candidate) {
			continue;
		}
		const match = matches.get(candidate);
		const field: ICustomField = JSON.parse(JSON.stringify(candidate));
		if (!match) {
			const label = normalizeLabel(field.label || field.id);
			if (!isTitleComponent(field) && taken.has(label)) {
				notes.push(duplicateNameNote((field.label || field.id).trim()));
				continue;
			}
			taken.add(label);
			fields.push(field);
			continue;
		}
		if (isTitleComponent(match)) {
			fields.push(field);
			continue;
		}
		const savedLabel = match.label || match.id;
		const renamed = (field.label || '').trim() !== savedLabel.trim();
		if (renamed) {
			notes.push(keptNameNote(savedLabel));
			field.label = savedLabel;
		}
		if (match.id) {
			field.id = match.id;
		}
		const savedVar = getOutputVariableInfo(match, saved)?.name;
		const nextVar = (field.outputVariableName || '').trim();
		if (!renamed && savedVar && nextVar && nextVar.toLowerCase() !== savedVar.toLowerCase()) {
			notes.push(keptVariableNote(savedLabel, savedVar));
		}
		if (match.outputVariableName === undefined) {
			delete field.outputVariableName;
		} else {
			field.outputVariableName = match.outputVariableName;
		}
		if (match.outputVariableManual === undefined) {
			delete field.outputVariableManual;
		} else {
			field.outputVariableManual = match.outputVariableManual;
		}
		fields.push(field);
	}
	return { fields, notes };
}

// ---------------------------------------------------------------------------------------------------------------------
// References of a component that is about to be renamed (human rename confirmation)
// ---------------------------------------------------------------------------------------------------------------------

export interface IComponentNameReference {
	/** Where: the other card, e.g. `Result Is Pass (Check)`, or `Node 2 > Notes`, or `Line Start → End (condition)`. */
	readonly place: string;
	readonly count: number;
}

/** The names a component is referenced by: its label and its current output variable (when it has one). */
export interface IComponentNames {
	readonly label: string;
	readonly variable?: string;
}

function kindOf(field: ICustomField, paths: readonly string[]): string | undefined {
	const type = (field.type || '').toLowerCase();
	if (type === 'check') {
		return 'Check';
	}
	if (type === 'python' || paths.some(p => /(^|\.)pythonCode$/.test(p))) {
		return 'python';
	}
	if (type === 'prompt') {
		return 'prompt';
	}
	return undefined;
}

/** Number of references to `names` in one text (`{Label}`, `["Label"]`, `{var}`, and the plain `var` in Python). */
export function countNameReferencesInText(text: string, names: IComponentNames, isPythonCode: boolean): number {
	if (!text) {
		return 0;
	}
	let count = 0;
	const label = names.label.trim();
	if (label) {
		count += replaceOutputVariableInText(text, label, label, false).count;
	}
	const variable = (names.variable || '').trim();
	if (variable && variable !== label) {
		count += replaceOutputVariableInText(text, variable, variable, isPythonCode).count;
	}
	return count;
}

const SKIPPED_KEYS = new Set(['id', 'type', 'label', 'outputVariableName', 'outputVariableManual', 'previousLabels', 'componentRef',
	'pythonOutput', 'pythonResult', 'pythonStructuredData', 'structuredData', 'sshOutput', 'sshLastOutput', 'sshLastRawOutput', 'sshLastRawEntries']);

/** References to `names` in one component (identity, run results and logs are skipped), with the paths that hold them. */
function referencesInComponent(field: ICustomField, names: IComponentNames): { count: number; paths: string[] } {
	const isPython = (field.type || '').toLowerCase() === 'python';
	let count = 0;
	const paths: string[] = [];
	const walk = (value: unknown, path: string, key: string, depth: number) => {
		if (depth > 8 || value === null || value === undefined) {
			return;
		}
		if (typeof value === 'string') {
			const n = countNameReferencesInText(value, names, key === 'pythonCode' || (isPython && key === 'defaultContent'));
			if (n > 0) {
				count += n;
				paths.push(path);
			}
			return;
		}
		if (Array.isArray(value)) {
			value.forEach((v, i) => walk(v, `${path}.${i}`, key, depth + 1));
			return;
		}
		if (typeof value === 'object') {
			for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
				if (!SKIPPED_KEYS.has(k) && !k.startsWith('last') && !k.startsWith('debug')) {
					walk(v, path ? `${path}.${k}` : k, k, depth + 1);
				}
			}
		}
	};
	walk(field, '', '', 0);
	return { count, paths };
}

/** The display name of a component in the reference list: its label, with `(Check)` / `(python)` / `(prompt)`. */
function placeOf(field: ICustomField, paths: readonly string[], prefix = ''): string {
	const kind = kindOf(field, paths);
	return `${prefix}${field.label || field.id}${kind ? ` (${kind})` : ''}`;
}

/** Where the OTHER components of one ticket / template / node (`fields`) use the label or variable of component `selfId`. */
export function findComponentNameReferences(fields: readonly ICustomField[], selfId: string, names: IComponentNames, prefix = ''): IComponentNameReference[] {
	const refs: IComponentNameReference[] = [];
	const self = normalizeId(selfId);
	for (const field of fields) {
		if (!field || normalizeId(field.id) === self) {
			continue;
		}
		const { count, paths } = referencesInComponent(field, names);
		if (count > 0) {
			refs.push({ place: placeOf(field, paths, prefix), count });
		}
	}
	return refs;
}

/** The parts of a workflow the reference scan reads (structural, so the editor's private types fit). */
export interface IWorkflowForReferences {
	readonly nodes?: ReadonlyArray<{
		readonly id: string;
		readonly label?: string;
		readonly pythonScript?: string;
		readonly pipeline?: ReadonlyArray<{ readonly label?: string; readonly expression?: string; readonly parameters?: string; readonly component?: ICustomField }>;
	}>;
	readonly links?: ReadonlyArray<{ readonly from: string; readonly to: string; readonly label?: string; readonly condition?: string }>;
}

/**
 * Where the workflow uses the label or variable of component `selfId` of node `nodeId`: the other components of that
 * node and of every other node, the nodes' own Python steps and scripts, and the lines (labels and conditions).
 */
export function findWorkflowNameReferences(workflow: IWorkflowForReferences, nodeId: string, selfId: string, names: IComponentNames): IComponentNameReference[] {
	const refs: IComponentNameReference[] = [];
	const nodes = workflow.nodes ?? [];
	const nodeName = (id: string) => {
		const n = nodes.find(x => x.id === id);
		return (n?.label || id).replace(/\s+/g, ' ').trim();
	};
	for (const node of nodes) {
		const isCurrent = node.id === nodeId;
		const prefix = isCurrent ? '' : `${nodeName(node.id)} > `;
		const components = (node.pipeline ?? []).map(s => s.component).filter((c): c is ICustomField => !!c);
		refs.push(...findComponentNameReferences(components, isCurrent ? selfId : '\u0000', names, prefix));
		for (const step of node.pipeline ?? []) {
			if (step.component) {
				continue;
			}
			const count = countNameReferencesInText(step.expression || '', names, true) + countNameReferencesInText(step.parameters || '', names, true);
			if (count > 0) {
				refs.push({ place: `${prefix}${step.label || 'Python step'} (python)`, count });
			}
		}
		const scriptCount = countNameReferencesInText(node.pythonScript || '', names, true);
		if (scriptCount > 0) {
			refs.push({ place: `${nodeName(node.id)} (python)`, count: scriptCount });
		}
	}
	for (const link of workflow.links ?? []) {
		const count = countNameReferencesInText(link.condition || '', names, true) + countNameReferencesInText(link.label || '', names, true);
		if (count > 0) {
			refs.push({ place: `Line ${nodeName(link.from)} → ${nodeName(link.to)} (condition)`, count });
		}
	}
	return refs;
}

export type RenameScope = 'ticket' | 'template' | 'workflow';

/**
 * The rename confirmation (CI-82): `"Result" is used in 3 places in this ticket: A, B, C. Rename anyway?` with
 * {@link OTHER_TICKETS_NOT_CHECKED} as detail; without references `No references in this ticket.` (`hasReferences`
 * false: the rename goes ahead without asking).
 */
export function describeRenameReferences(oldLabel: string, refs: readonly IComponentNameReference[], scope: RenameScope): { readonly hasReferences: boolean; readonly message: string; readonly detail: string } {
	const places: string[] = [];
	for (const r of refs) {
		if (!places.includes(r.place)) {
			places.push(r.place);
		}
	}
	if (places.length === 0) {
		return { hasReferences: false, message: `No references in this ${scope}.`, detail: OTHER_TICKETS_NOT_CHECKED };
	}
	return {
		hasReferences: true,
		message: `"${oldLabel}" is used in ${places.length} place${places.length === 1 ? '' : 's'} in this ${scope}: ${places.join(', ')}. Rename anyway?`,
		detail: OTHER_TICKETS_NOT_CHECKED
	};
}
