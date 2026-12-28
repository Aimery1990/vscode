/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CanonicalStatusCategory } from './workspacesExplorer.js';
import { STATUS_CATEGORY_COLORS } from './workspaceLifecycle.js';
import { findStatusOption, IStatusLifecycleLike, IStatusOption, ITemplateStatusLike, resolveEffectiveStatusOptions } from './ticketStatusPicker.js';

/**
 * CI-95: a ticket's statuses come from its template only.
 *
 * - The status options of a ticket and the category of each status are its template's `statuses` (the workspace copy
 *   of the template when there is one, else the global template; a Freestyle ticket's own structure). A template
 *   without statuses borrows the system default (Todo, In Progress, Done, Blocked, Error, Removed, Archived).
 * - Workspaces have no status list of their own any more (the UI-14 `Ticket Statuses` / `Status Mapping` /
 *   `Removed Status` lines of the workspace ticket.md are not read).
 * - A ticket whose current status is not one of its template's statuses keeps it; its category is guessed from the
 *   name ({@link inferStatusCategory}), as before.
 * - The status filter of the Managed Workspaces tree lists the union of every template's statuses
 *   ({@link buildTemplateStatusUnion}).
 */

/** The category order of the status filter's options (CI-95). */
export const STATUS_FILTER_CATEGORY_ORDER: readonly CanonicalStatusCategory[] = ['Todo', 'In Progress', 'Done', 'Blocked', 'Error', 'Removed', 'Archived'];

function sameText(a: string, b: string): boolean {
	return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/** The status lifecycle of one ticket (its template's statuses, or the borrowed system default). */
export interface ITicketStatusInfo extends IStatusLifecycleLike {
	/** `template`: the template defines statuses; `default`: the template has none (or there is no template). */
	readonly source: 'template' | 'default';
	readonly statuses: readonly string[];
	readonly options: readonly IStatusOption[];
	/** The status definitions in effect (the template's, else the system default), for the helpers that take them. */
	readonly templateStatuses: readonly ITemplateStatusLike[];
	/** First Todo-category status (else the first status): a new ticket starts in it. */
	readonly initialStatus: string;
	/** First Removed-category status ("Mark as Removed"). */
	readonly removedStatus: string;
	/** The category of a status: the template's, else guessed from the name. Undefined / empty: Todo. */
	getCategory(status?: string): CanonicalStatusCategory;
	/** The color of a status: the template's, else its category's. */
	getColor(status?: string): string;
	/** Whether the status is one of the template's statuses, hidden ones included (case-insensitive). */
	hasStatus(status: string): boolean;
}

function colorOf(option: IStatusOption | undefined, category: CanonicalStatusCategory): string {
	return option?.color?.trim() || STATUS_CATEGORY_COLORS[category].text;
}

/** Builds a ticket's status lifecycle from its template's statuses (none: the system default). */
export function buildTicketStatusInfo(templateStatuses: readonly ITemplateStatusLike[] | undefined): ITicketStatusInfo {
	const effective = resolveEffectiveStatusOptions(templateStatuses);
	// UI-61: a hidden status keeps its category / color for the tickets in it, but is not offered
	const hiddenNames = new Set((templateStatuses ?? []).filter(s => s.hidden).map(s => (s.label || s.id || '').trim().toLowerCase()));
	const allOptions = effective.options;
	const options = hiddenNames.size ? allOptions.filter(o => !hiddenNames.has(o.status.trim().toLowerCase())) : allOptions;
	const statuses = options.map(o => o.status);
	const getCategory = (status?: string): CanonicalStatusCategory => {
		const name = (status ?? '').trim();
		if (!name) {
			return 'Todo';
		}
		return findStatusOption(allOptions, name)?.category ?? effective.categoryOfUnknown(name);
	};
	return {
		source: effective.source,
		statuses,
		options,
		templateStatuses: effective.definitions,
		initialStatus: options.find(o => o.category === 'Todo')?.status ?? statuses[0] ?? 'Todo',
		removedStatus: options.find(o => o.category === 'Removed')?.status ?? 'Removed',
		getCategory,
		getColor: (status?: string) => {
			const category = getCategory(status);
			return colorOf(status ? findStatusOption(allOptions, status) : undefined, category);
		},
		hasStatus: (status: string) => !!findStatusOption(allOptions, status)
	};
}

/**
 * CI-293: a workspace keeps the version of a template it uses, so a status added to the global template later was not
 * offered there. The statuses of the workspace's version plus the ones only the global template has. A status the
 * workspace's version knows (same id or name, hidden ones included) stays as it is, a hidden global status is not
 * added, and nothing is removed. A version without statuses keeps borrowing the system default.
 */
export function withAddedGlobalStatuses<T extends ITemplateStatusLike>(own: readonly T[] | undefined, global: readonly T[] | undefined): readonly T[] | undefined {
	if (!own?.length || !global?.length || own === global) {
		return own;
	}
	const keysOf = (s: ITemplateStatusLike) => [s.id, s.label].map(k => (k ?? '').trim().toLowerCase().replace(/[-_\s]+/g, '_')).filter(k => !!k);
	const known = new Set(own.flatMap(keysOf));
	const added = global.filter(s => !s.hidden && keysOf(s).length > 0 && !keysOf(s).some(k => known.has(k)));
	return added.length > 0 ? [...own, ...added] : own;
}

/** UI-65: what the status chip of a ticket row shows. */
export interface ITicketStatusChipModel {
	/** The status, or "No status". */
	readonly text: string;
	/** The status's category (undefined: no status). */
	readonly category?: CanonicalStatusCategory;
	readonly tooltip: string;
}

/** UI-65: the text of the chip of a ticket whose ticket.md has no Status line. */
export const NO_STATUS_CHIP_TEXT = 'No status';

/**
 * UI-65: the status chip of a ticket row. Every ticket row has one: a ticket without a Status line shows an explicit
 * "No status" chip instead of none.
 */
export function resolveTicketStatusChip(status: string | undefined, info: Pick<ITicketStatusInfo, 'getCategory'>): ITicketStatusChipModel {
	const name = (status ?? '').trim();
	if (!name) {
		return { text: NO_STATUS_CHIP_TEXT, tooltip: 'Status: none (ticket.md has no Status line)' };
	}
	const category = info.getCategory(name);
	return { text: name, category, tooltip: `Status: ${name} (${category})` };
}

/** The system default lifecycle (a template without statuses, a folder that is not a ticket). */
export const DEFAULT_TICKET_STATUS_INFO: ITicketStatusInfo = buildTicketStatusInfo(undefined);

// ---------------------------------------------------------------------------------------------------------------
// Union of all templates (the status filter)
// ---------------------------------------------------------------------------------------------------------------

/** One template that takes part in the union. */
export interface ITemplateStatusSource {
	/** Shown in conflict reports, e.g. "Task (global)" or "Task (Any-Agent-Development)". */
	readonly name: string;
	readonly statuses?: readonly ITemplateStatusLike[];
}

/** A status name that templates put into different categories. */
export interface IStatusCategoryConflict {
	readonly status: string;
	/** Every category the name has, most common first, with the templates that use it. */
	readonly categories: readonly { readonly category: CanonicalStatusCategory; readonly templates: readonly string[] }[];
	/** The category used for grouping (the most common one). */
	readonly chosen: CanonicalStatusCategory;
}

export interface ITemplateStatusUnion extends IStatusLifecycleLike {
	/** Deduplicated by name (case-insensitive), ordered by {@link STATUS_FILTER_CATEGORY_ORDER}. */
	readonly options: readonly IStatusOption[];
	readonly statuses: readonly string[];
	readonly conflicts: readonly IStatusCategoryConflict[];
	getCategory(status?: string): CanonicalStatusCategory;
	getColor(status?: string): string;
	hasStatus(status: string): boolean;
}

/**
 * The union of the templates' statuses, deduplicated by name (first spelling wins). A template without statuses
 * counts as the system default. A name with several categories is grouped under its most common category (a tie:
 * the category seen first) and reported in `conflicts`. Inside a category the system default statuses come first
 * (default order), then the others in the order they are first seen.
 */
export function buildTemplateStatusUnion(sources: readonly ITemplateStatusSource[]): ITemplateStatusUnion {
	interface IEntry { status: string; color?: string; order: number; byCategory: Map<CanonicalStatusCategory, string[]> }
	const entries = new Map<string, IEntry>();
	const defaultOrder = DEFAULT_TICKET_STATUS_INFO.statuses.map(s => s.toLowerCase());
	let seen = 0;
	for (const source of sources) {
		for (const option of buildTicketStatusInfo(source.statuses).options) {
			const key = option.status.toLowerCase();
			let entry = entries.get(key);
			if (!entry) {
				const defaultIndex = defaultOrder.indexOf(key);
				entry = { status: option.status, color: option.color, order: defaultIndex >= 0 ? defaultIndex : defaultOrder.length + seen, byCategory: new Map() };
				seen++;
				entries.set(key, entry);
			}
			const templates = entry.byCategory.get(option.category) ?? [];
			if (!templates.includes(source.name)) {
				templates.push(source.name);
			}
			entry.byCategory.set(option.category, templates);
		}
	}

	const options: IStatusOption[] = [];
	const conflicts: IStatusCategoryConflict[] = [];
	const chosenOf = new Map<IEntry, CanonicalStatusCategory>();
	for (const entry of entries.values()) {
		// Map keeps insertion order, so a stable sort leaves ties in the order first seen
		const ranked = Array.from(entry.byCategory.entries()).sort((a, b) => b[1].length - a[1].length);
		const chosen = ranked[0][0];
		chosenOf.set(entry, chosen);
		if (ranked.length > 1) {
			conflicts.push({ status: entry.status, categories: ranked.map(([category, templates]) => ({ category, templates })), chosen });
		}
	}
	const sorted = Array.from(entries.values()).sort((a, b) => a.order - b.order);
	for (const category of STATUS_FILTER_CATEGORY_ORDER) {
		for (const entry of sorted) {
			if (chosenOf.get(entry) === category) {
				options.push({ status: entry.status, category, color: entry.color });
			}
		}
	}

	const getCategory = (status?: string): CanonicalStatusCategory => {
		const name = (status ?? '').trim();
		return name ? findStatusOption(options, name)?.category ?? DEFAULT_TICKET_STATUS_INFO.getCategory(name) : 'Todo';
	};
	return {
		options,
		statuses: options.map(o => o.status),
		conflicts,
		getCategory,
		getColor: (status?: string) => colorOf(status ? findStatusOption(options, status) : undefined, getCategory(status)),
		hasStatus: (status: string) => options.some(o => sameText(o.status, status))
	};
}

/** One line per conflict, for logs and tooltips: `Review: In Progress (Task, Bug) / Done (Note) → In Progress`. */
export function describeStatusCategoryConflicts(conflicts: readonly IStatusCategoryConflict[]): string[] {
	return conflicts.map(c => `${c.status}: ${c.categories.map(x => `${x.category} (${x.templates.join(', ')})`).join(' / ')} → ${c.chosen}`);
}
