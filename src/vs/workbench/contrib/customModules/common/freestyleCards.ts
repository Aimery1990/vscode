/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { ICustomField } from '../../entityPersistence/common/entityPersistence.js';
import { validateComponentConfig } from './componentConfigSchema.js';
import { getComponentSpec } from './componentRegistry.js';

/*
 * CI-189 (ANYAG-0837): the cards an AI gives a new Freestyle ticket (anyagent_create_ticket ticket_type "freestyle",
 * `cards`): [{type, title, settings, variable_name}] in run order. Each becomes a component of the ticket's own
 * structure (freestyle_schema.json) with its settings, checked like a template card written by the AI.
 */

export interface IFreestyleCardsResult {
	readonly fields: ICustomField[];
}

/** The cards as structure components, or the error (nothing is created then). */
export function buildFreestyleCards(raw: unknown): IFreestyleCardsResult | { readonly error: string } {
	if (raw === undefined || raw === null) {
		return { fields: [] };
	}
	if (!Array.isArray(raw)) {
		return { error: '\'cards\' must be a list of cards [{"type": ..., "title": ..., "settings": {...}}].' };
	}
	const fields: ICustomField[] = [];
	const used = new Set(['title', 'description']);
	const problems: string[] = [];
	raw.forEach((card, i) => {
		const c = card && typeof card === 'object' && !Array.isArray(card) ? card as Record<string, unknown> : undefined;
		const type = typeof c?.type === 'string' ? c.type.trim() : '';
		const spec = getComponentSpec(type);
		if (!c || !spec || spec.ai !== 'exposed') {
			problems.push(`card ${i + 1}: unknown component type '${type}' (anyagent_list_components lists them)`);
			return;
		}
		const title = typeof c.title === 'string' && c.title.trim() ? c.title.trim() : spec.displayName.replace(/\s*\(.*\)$/, '');
		let id = title.toLowerCase().replace(/[^a-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || spec.type;
		for (let n = 2; used.has(id); n++) {
			id = `${id.replace(/_\d+$/, '')}_${n}`;
		}
		used.add(id);
		const settings = c.settings && typeof c.settings === 'object' && !Array.isArray(c.settings) ? c.settings as Record<string, unknown> : {};
		const errors = validateComponentConfig(spec.type, settings, { writableRoles: ['config'], checkRequired: false, aiWrite: true, label: title });
		if (errors.length) {
			problems.push(`card ${i + 1} '${title}': ${errors.map(e => e.message).join('; ')}`);
			return;
		}
		const variable = typeof c.variable_name === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(c.variable_name.trim()) ? c.variable_name.trim() : undefined;
		const field: ICustomField = Object.assign({}, settings, { id, label: title, type: spec.type }, variable ? { outputVariableName: variable, outputVariableManual: true } : {});
		fields.push(field);
	});
	if (problems.length) {
		return { error: `the cards are not valid: ${problems.join(' | ')}` };
	}
	return { fields };
}

export function isFreestyleCardsError(r: IFreestyleCardsResult | { readonly error: string } | undefined): r is { readonly error: string } {
	return !!r && typeof (r as { error?: unknown }).error === 'string';
}
