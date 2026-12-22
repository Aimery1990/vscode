/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { isSubWorkflowTicketType, SUB_WORKFLOW_TICKET_TYPE } from './subWorkflowType.js';
import { clashesWithBuiltInTicketType } from './templateNameClash.js';
import { BUILT_IN_TEMPLATE_IDS, createBuiltInTemplate, isRetiredTemplateId, retiredTicketTypeCreateError } from './builtInTemplates.js';

/**
 * CI-154 (ANYAG-0662): the Ticket Type of the ticket cards (Create Tickets, Run Tickets, Get Outputs, ...).
 *
 * One stored form: the template id (`vmodel-spec`), which is what a ticket's own `Ticket Type` is, what Get Tickets
 * filters on and what the AI tools write. Older cards keep the template name (`V-Model Spec Document`) or another
 * spelling (`Vmodel Spec`); they are read as the same template (id, name, or either with `-`, `_` and spaces treated
 * alike, the run engine's own matching) and are never rewritten on load. A type no template has is shown as
 * "(not found)" and a run refuses it.
 */

export interface ITicketTypeTemplate {
	readonly id: string;
	readonly name?: string;
}

function lower(value: string | undefined | null): string {
	return (value || '').trim().toLowerCase();
}

function slug(value: string | undefined | null): string {
	return lower(value).replace(/[-_\s]+/g, '_');
}

/**
 * Built-in ticket types that can be created even when their template file is missing (a fresh profile writes the
 * built-in templates only when the template list is first read): Job, Task, Project, Case, Issue, Note and
 * Workflow (CI-228: Analysis was retired). Sub-Workflow is handled on its own (it never has a template).
 */
export const BUILT_IN_TICKET_TYPES: readonly ITicketTypeTemplate[] = [
	...BUILT_IN_TEMPLATE_IDS.map(id => ({ id, name: createBuiltInTemplate(id).name })),
	{ id: 'workflow', name: 'Workflow' }
];

/** The templates plus the built-in ticket types that have no template file (see BUILT_IN_TICKET_TYPES). */
export function withBuiltInTicketTypes<T extends ITicketTypeTemplate>(templates: readonly T[]): (T | ITicketTypeTemplate)[] {
	const list: (T | ITicketTypeTemplate)[] = [...(templates || [])];
	for (const b of BUILT_IN_TICKET_TYPES) {
		if (!list.some(t => lower(t.id) === b.id)) {
			list.push(b);
		}
	}
	return list;
}

/** True when the type is filled in when the workflow runs (`{some_var}`). */
export function isVariableTicketType(value: string | undefined | null): boolean {
	return /\{[^{}]+\}/.test(value || '');
}

/** The template a stored Ticket Type names: by id or name, exactly first, then with `-`, `_` and spaces treated alike. */
export function findTicketTypeTemplate<T extends ITicketTypeTemplate>(templates: readonly T[], value: string | undefined | null): T | undefined {
	const raw = lower(value);
	if (!raw || !Array.isArray(templates)) {
		return undefined;
	}
	const exact = templates.find(t => lower(t.id) === raw || lower(t.name) === raw);
	if (exact) {
		return exact;
	}
	const norm = slug(raw);
	return templates.find(t => slug(t.id) === norm || slug(t.name) === norm);
}

/** The form a Ticket Type is stored in: the template id when a template matches, else the value as given. */
export function canonicalTicketType(templates: readonly ITicketTypeTemplate[], value: string | undefined | null): string {
	const trimmed = (value || '').trim();
	if (!trimmed || isVariableTicketType(trimmed)) {
		return trimmed;
	}
	if (isSubWorkflowTicketType(trimmed)) {
		return SUB_WORKFLOW_TICKET_TYPE;
	}
	return findTicketTypeTemplate(templates, trimmed)?.id ?? trimmed;
}

/** How a template is listed: its name, with the id when the two differ (`V-Model Spec Document (vmodel-spec)`). */
export function ticketTypeLabel(template: ITicketTypeTemplate): string {
	const name = (template.name || '').trim();
	if (!name) {
		return template.id;
	}
	return slug(name) === slug(template.id) ? name : `${name} (${template.id})`;
}

export interface ITicketTypeOption {
	readonly value: string;
	readonly label: string;
	readonly selected: boolean;
}

export interface ITicketTypeChoice {
	readonly options: ITicketTypeOption[];
	/** The stored type no template has (shown as "(not found)"). */
	readonly missing?: string;
	/** A plain sentence shown under the dropdown when the stored type has no template. */
	readonly warning?: string;
}

export interface ITicketTypeChoiceOptions {
	/** The first, empty option (e.g. "-- Select Ticket Type --"). */
	readonly placeholder: string;
	/** Offer the built-in Sub-Workflow type (only shown when stored; Create Tickets can create it). */
	readonly allowSubWorkflow?: boolean;
	/** What fails when the type has no template, for the warning (e.g. "Running this card will fail"). */
	readonly consequence: string;
}

/**
 * The options of a Ticket Type dropdown: one per template (value = template id), with the stored type selected
 * whatever form it was stored in. A stored type no template has gets its own "(not found)" option, selected, plus a
 * warning, instead of the placeholder. Templates whose name clashes with a built-in ticket type are not offered.
 */
export function buildTicketTypeChoice(templates: readonly ITicketTypeTemplate[], stored: string | undefined | null, opts: ITicketTypeChoiceOptions): ITicketTypeChoice {
	const value = (stored || '').trim();
	const offered = withBuiltInTicketTypes(templates).filter(t => t && t.id && !clashesWithBuiltInTicketType(t));
	const matched = value ? findTicketTypeTemplate(offered, value) : undefined;
	const options: ITicketTypeOption[] = [{ value: '', label: opts.placeholder, selected: !value }];
	if (value && !matched) {
		if (isVariableTicketType(value)) {
			options.push({ value, label: `${value} (set when the workflow runs)`, selected: true });
		} else if (opts.allowSubWorkflow && isSubWorkflowTicketType(value)) {
			options.push({ value, label: `Sub-Workflow (${SUB_WORKFLOW_TICKET_TYPE})`, selected: true });
		} else {
			options.push({ value, label: `${value} (not found)`, selected: true });
			for (const t of offered) {
				options.push({ value: t.id, label: ticketTypeLabel(t), selected: false });
			}
			return {
				options,
				missing: value,
				warning: `No template has the Ticket Type "${value}" (not in this workspace and not in the global templates). ${opts.consequence} Choose a Ticket Type from the list, or create a template with this id.`
			};
		}
	}
	for (const t of offered) {
		options.push({ value: t.id, label: ticketTypeLabel(t), selected: !!matched && t === matched });
	}
	return { options };
}

/** The plain sentence a run gives when a ticket would be created with a type no template has. Nothing is created. */
export function ticketTypeNotFoundError(value: string, templates: readonly ITicketTypeTemplate[]): string {
	// CI-151 / CI-228: a retired type (AI Agent, Analysis) gets its own plain message
	if (isRetiredTemplateId(value)) {
		return retiredTicketTypeCreateError(value);
	}
	const ids = withBuiltInTicketTypes(templates).filter(t => t && t.id && !clashesWithBuiltInTicketType(t)).map(t => t.id);
	const shown = ids.slice(0, 20).join(', ') + (ids.length > 20 ? `, and ${ids.length - 20} more` : '');
	return `Ticket type "${value}" was not found: no template in this workspace or in the global templates has this id or name, so no ticket was created. Choose an existing Ticket Type${ids.length ? ` (${shown})` : ''} or create a template with this id first.`;
}
