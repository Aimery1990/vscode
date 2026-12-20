/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { ICustomField } from '../../entityPersistence/common/entityPersistence.js';
import { validateComponentConfig } from './componentConfigSchema.js';
import { getComponentSpec } from './componentRegistry.js';

/*
 * CI-31 (ANYAG-0882): add, change or remove ONE component (card) of a template or of a Freestyle ticket, without sending
 * the whole card list (anyagent_edit_components). Pure part: the operations applied to a card list, all or nothing; the
 * settings are checked like every card an AI writes (validateComponentConfig). The Title and Description cards stay.
 */

export type ComponentEditAction = 'add' | 'update' | 'remove';

export interface IComponentEditOp {
	readonly action: ComponentEditAction;
	/** update / remove: the card's id or title (case-insensitive). */
	readonly card?: string;
	/** add: the component type. */
	readonly type?: string;
	/** add: the card's title (default: the component's name). */
	readonly title?: string;
	/** add / update: the component's settings (update: only these change). */
	readonly settings?: Readonly<Record<string, unknown>>;
	/** add / update: the card's Variable Name (what later cards use as {name}). */
	readonly variable_name?: string;
	/** add: the position among the cards after Title (0 = first); default: last. */
	readonly index?: number;
	/** add: put the new card right after / before this card (id or title). */
	readonly after?: string;
	readonly before?: string;
	/** The user's own words that allow high-risk settings (AI Agent permissions, lower limits); not stored. */
	readonly user_said?: string;
}

export interface IComponentEditResult {
	readonly fields: ICustomField[];
	/** "Label (id, type)" of each card. */
	readonly added: string[];
	readonly changed: string[];
	readonly removed: string[];
	/** id -> the settings an update sent (for a template: what is passed on). */
	readonly updates: ReadonlyMap<string, Readonly<Record<string, unknown>>>;
	readonly addedIds: ReadonlySet<string>;
}

/** The cards that are never changed or removed here. */
const FIXED_CARD_IDS = new Set(['title']);
const ACTIONS: readonly ComponentEditAction[] = ['add', 'update', 'remove'];

function isFixedCard(f: ICustomField): boolean {
	return FIXED_CARD_IDS.has((f.id || '').toLowerCase()) || (f.label || '').trim().toLowerCase() === 'title';
}

function describe(f: ICustomField): string {
	return `${f.label} (${f.id}, ${f.type})`;
}

/** The card an operation names (id or title), or why not. */
export function findCardOf(fields: readonly ICustomField[], ref: string): ICustomField | string {
	return findCard(fields, ref);
}

function findCard(fields: readonly ICustomField[], ref: string): ICustomField | string {
	const key = ref.trim().toLowerCase();
	const byId = fields.filter(f => (f.id || '').toLowerCase() === key);
	const hits = byId.length ? byId : fields.filter(f => (f.label || '').toLowerCase() === key);
	if (hits.length === 1) {
		return hits[0];
	}
	const list = fields.map(describe).join(', ');
	return hits.length > 1 ? `'${ref}' names ${hits.length} cards (use the id): ${list}` : `no card '${ref}'. Its cards: ${list || '(none)'}`;
}

function validVariable(name: unknown): string | undefined {
	return typeof name === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(name.trim()) ? name.trim() : undefined;
}

/** The operations as given by the model, or the error. */
export function parseComponentEditOps(raw: unknown): IComponentEditOp[] | { readonly error: string } {
	if (typeof raw === 'string' && /^\s*[[{]/.test(raw)) {
		// the list sent as JSON text (small models do this): read it
		try {
			const v = JSON.parse(raw);
			raw = Array.isArray(v) ? v : [v];
		} catch (e) {
			return { error: `'operations' is text that is not valid JSON (${e instanceof Error ? e.message : String(e)}); send it as a list, not as text.` };
		}
	}
	if (!Array.isArray(raw) || raw.length === 0) {
		return { error: '\'operations\' must be a non-empty list, e.g. [{"action": "add", "type": "shell", "title": "Count", "settings": {"shellScript": "wc -l a.txt"}}].' };
	}
	const ops: IComponentEditOp[] = [];
	for (const [i, item] of raw.entries()) {
		const o = item && typeof item === 'object' && !Array.isArray(item) ? item as Record<string, unknown> : undefined;
		const action = typeof o?.action === 'string' ? o.action.trim().toLowerCase() as ComponentEditAction : undefined;
		if (!o || !action || !ACTIONS.includes(action)) {
			return { error: `operation ${i + 1}: 'action' must be one of ${ACTIONS.join(', ')}.` };
		}
		if (o.settings !== undefined && (typeof o.settings !== 'object' || o.settings === null || Array.isArray(o.settings))) {
			return { error: `operation ${i + 1}: 'settings' must be an object of the component's settings.` };
		}
		ops.push({
			action,
			...(typeof o.card === 'string' ? { card: o.card } : {}),
			...(typeof o.type === 'string' ? { type: o.type.trim().toLowerCase() } : {}),
			...(typeof o.title === 'string' ? { title: o.title } : {}),
			...(o.settings ? { settings: o.settings as Record<string, unknown> } : {}),
			...(typeof o.variable_name === 'string' ? { variable_name: o.variable_name } : {}),
			...(typeof o.index === 'number' ? { index: o.index } : {}),
			...(typeof o.after === 'string' && o.after.trim() ? { after: o.after } : {}),
			...(typeof o.before === 'string' && o.before.trim() ? { before: o.before } : {}),
			...(typeof o.user_said === 'string' && o.user_said.trim() ? { user_said: o.user_said } : {})
		});
	}
	return ops;
}

/** Applies the operations to a card list (a copy); the first problem is the error and nothing is applied. */
export function applyComponentEdits(fields: readonly ICustomField[], ops: readonly IComponentEditOp[]): IComponentEditResult | { readonly error: string } {
	let out: ICustomField[] = fields.map(f => ({ ...f }));
	const added: string[] = [];
	const changed: string[] = [];
	const removed: string[] = [];
	const updates = new Map<string, Record<string, unknown>>();
	const addedIds = new Set<string>();
	for (const [i, op] of ops.entries()) {
		const n = `operation ${i + 1} (${op.action})`;
		if (op.action === 'add') {
			const spec = getComponentSpec(op.type ?? '');
			if (!spec || spec.ai !== 'exposed') {
				return { error: `${n}: unknown component type '${op.type ?? ''}' (anyagent_list_components lists them).` };
			}
			const title = op.title?.trim() || spec.displayName.replace(/\s*\(.*\)$/, '');
			if (out.some(f => (f.label || '').toLowerCase() === title.toLowerCase())) {
				return { error: `${n}: a card titled '${title}' already exists (a card's title is the key of its value): give another title.` };
			}
			const settings = { ...(op.settings ?? {}) };
			const errors = validateComponentConfig(spec.type, settings, { writableRoles: ['config'], checkRequired: false, aiWrite: true, label: title });
			if (errors.length) {
				return { error: `${n} '${title}': ${errors.map(e => e.message).join('; ')} (anyagent_get_component_spec lists the settings).` };
			}
			let id = title.toLowerCase().replace(/[^a-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || spec.type;
			for (let k = 2; out.some(f => f.id === id); k++) {
				id = `${id.replace(/_\d+$/, '')}_${k}`;
			}
			const variable = op.variable_name !== undefined ? validVariable(op.variable_name) : undefined;
			if (op.variable_name !== undefined && !variable) {
				return { error: `${n}: variable_name '${op.variable_name}' must be letters, digits and _ (not starting with a digit).` };
			}
			const field: ICustomField = Object.assign({}, settings, { id, label: title, type: spec.type }, variable ? { outputVariableName: variable, outputVariableManual: true } : {});
			// the position among the cards after Title
			const firstFree = out.findIndex(f => !isFixedCard(f));
			const base = firstFree < 0 ? out.length : firstFree;
			let at = op.index === undefined ? out.length : Math.max(base, Math.min(out.length, base + Math.floor(op.index)));
			const near = op.after ?? op.before;
			if (near) {
				const ref = findCard(out, near);
				if (typeof ref === 'string') {
					return { error: `${n}: ${op.after ? 'after' : 'before'}: ${ref}.` };
				}
				at = Math.max(base, out.indexOf(ref) + (op.after ? 1 : 0));
			}
			out = [...out.slice(0, at), field, ...out.slice(at)];
			added.push(describe(field));
			addedIds.add(id);
			updates.set(id, { ...settings, ...(variable ? { outputVariableName: variable } : {}) });
			continue;
		}
		if (!op.card?.trim()) {
			return { error: `${n}: 'card' (the card's id or title) is required.` };
		}
		const hit = findCard(out, op.card);
		if (typeof hit === 'string') {
			return { error: `${n}: ${hit}.` };
		}
		if (isFixedCard(hit)) {
			return { error: `${n}: the Title card cannot be changed or removed.` };
		}
		if (op.action === 'remove') {
			out = out.filter(f => f !== hit);
			removed.push(describe(hit));
			addedIds.delete(hit.id);
			updates.delete(hit.id);
			continue;
		}
		const settings = { ...(op.settings ?? {}) };
		if (!Object.keys(settings).length && op.variable_name === undefined) {
			return { error: `${n}: nothing to change: give 'settings' (and / or 'variable_name').` };
		}
		const errors = validateComponentConfig(hit.type, settings, { writableRoles: ['config'], checkRequired: false, aiWrite: true, label: hit.label });
		if (errors.length) {
			return { error: `${n} '${hit.label}': ${errors.map(e => e.message).join('; ')} (anyagent_get_component_spec lists the settings).` };
		}
		const variable = op.variable_name !== undefined ? validVariable(op.variable_name) : undefined;
		if (op.variable_name !== undefined && !variable) {
			return { error: `${n}: variable_name '${op.variable_name}' must be letters, digits and _ (not starting with a digit).` };
		}
		const next: ICustomField = Object.assign({}, hit, settings, variable ? { outputVariableName: variable, outputVariableManual: true } : {});
		out = out.map(f => f === hit ? next : f);
		const sent = { ...(updates.get(hit.id) ?? {}), ...settings, ...(variable ? { outputVariableName: variable } : {}) };
		updates.set(hit.id, sent);
		if (!addedIds.has(hit.id) && !changed.includes(describe(next))) {
			changed.push(describe(next));
		}
	}
	return { fields: out, added, changed, removed, updates, addedIds };
}

export function isComponentEditError<T>(r: T | { readonly error: string }): r is { readonly error: string } {
	return typeof (r as { error?: unknown }).error === 'string';
}
