/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CanonicalStatusCategory } from './workspacesExplorer.js';
import { inferStatusCategory, STATUS_CATEGORIES, STATUS_CATEGORY_COLORS } from './workspaceLifecycle.js';
import { DEFAULT_STATUS_DEFINITIONS } from '../../entityPersistence/common/entityPersistence.js';

/**
 * Manual Status / Priority editing (UI-18): the options of the ticket page dropdowns and of the Workspaces tree
 * "Set Status" / "Set Priority" submenus.
 *
 * - The effective lifecycle of a ticket is its template's `statuses` when the template defines any, else the system
 *   default (CI-95: workspaces have no status list of their own any more).
 * - Status options are grouped by the canonical categories (in canonical order, empty groups dropped; CI-88 added Archived).
 * - Priorities are the app's 5 levels (`Very High` .. `Very Low`).
 */

/** A template status definition (subset of `IStatusDefinition`). */
export interface ITemplateStatusLike {
	readonly id?: string;
	readonly label?: string;
	readonly category?: string;
	readonly color?: string;
	/** UI-61: kept for the tickets already in it, not offered (see IStatusDefinition.hidden). */
	readonly hidden?: boolean;
}

/** A status lifecycle: a ticket's (`ITicketStatusInfo`, CI-95) or the union of the templates'. */
export interface IStatusLifecycleLike {
	readonly statuses: readonly string[];
	getCategory(status?: string): CanonicalStatusCategory;
}

export interface IStatusOption {
	readonly status: string;
	readonly category: CanonicalStatusCategory;
	/** The template's color of the status, when it has one. */
	readonly color?: string;
}

export interface IEffectiveStatusLifecycle {
	/** `template`: the template's own statuses; `default`: the template has none, the system default is borrowed. */
	readonly source: 'template' | 'default';
	readonly options: readonly IStatusOption[];
	/** The status definitions in effect (the template's or the system default). */
	readonly definitions: readonly ITemplateStatusLike[];
	/** The category of a status that is not an option (guessed from its name). */
	categoryOfUnknown(status: string): CanonicalStatusCategory;
}

export interface IStatusOptionItem extends IStatusOption {
	readonly isCurrent: boolean;
	/** The ticket's current status, not part of the effective lifecycle (shown so it can be seen as checked). */
	readonly isOutsideLifecycle: boolean;
}

export interface IStatusOptionGroup {
	readonly category: CanonicalStatusCategory;
	readonly color: string;
	readonly items: readonly IStatusOptionItem[];
}

function sameText(a: string, b: string): boolean {
	return a.trim().toLowerCase() === b.trim().toLowerCase();
}

function asCategory(raw: string | undefined): CanonicalStatusCategory | undefined {
	if (!raw) {
		return undefined;
	}
	return STATUS_CATEGORIES.find(c => sameText(c, raw));
}

function optionsOf(definitions: readonly ITemplateStatusLike[]): IStatusOption[] {
	const options: IStatusOption[] = [];
	for (const def of definitions) {
		if (!def) {
			continue;
		}
		const name = (def.label || def.id || '').trim();
		if (name && !options.some(o => sameText(o.status, name))) {
			options.push({ status: name, category: asCategory(def.category) ?? inferStatusCategory(name), ...(def.color ? { color: def.color } : {}) });
		}
	}
	return options;
}

/**
 * The statuses a ticket can take: its template's statuses if it defines any, else the system default (CI-95: the
 * borrowed default; there is no workspace status list any more).
 */
export function resolveEffectiveStatusOptions(templateStatuses: readonly ITemplateStatusLike[] | undefined): IEffectiveStatusLifecycle {
	const own = optionsOf(templateStatuses ?? []);
	if (own.length > 0) {
		return { source: 'template', options: own, definitions: templateStatuses ?? [], categoryOfUnknown: inferStatusCategory };
	}
	return { source: 'default', options: optionsOf(DEFAULT_STATUS_DEFINITIONS), definitions: DEFAULT_STATUS_DEFINITIONS, categoryOfUnknown: inferStatusCategory };
}

/**
 * Groups the options by canonical category (canonical order, empty groups dropped) and marks the current status.
 * A current status that is not part of the options is added to its category (`currentCategory`, else Todo).
 */
export function groupStatusOptions(options: readonly IStatusOption[], current: string | undefined, currentCategory?: CanonicalStatusCategory): IStatusOptionGroup[] {
	const cur = (current ?? '').trim();
	const items: IStatusOptionItem[] = options.map(o => ({ ...o, isCurrent: !!cur && sameText(o.status, cur), isOutsideLifecycle: false }));
	if (cur && !items.some(i => i.isCurrent)) {
		items.push({ status: cur, category: currentCategory ?? 'Todo', isCurrent: true, isOutsideLifecycle: true });
	}
	const groups: IStatusOptionGroup[] = [];
	for (const category of STATUS_CATEGORIES) {
		const inGroup = items.filter(i => i.category === category);
		if (inGroup.length > 0) {
			groups.push({ category, color: STATUS_CATEGORY_COLORS[category].text, items: inGroup });
		}
	}
	return groups;
}

/** Whether `status` is one of the options (case-insensitive). */
export function hasStatusOption(options: readonly IStatusOption[], status: string): boolean {
	return options.some(o => sameText(o.status, status));
}

/** The spelling of `status` used by the options (case-insensitive match), or undefined. */
export function findStatusOption(options: readonly IStatusOption[], status: string): IStatusOption | undefined {
	return options.find(o => sameText(o.status, status));
}

/**
 * The template (custom module) of a ticket type, matched like the ticket page does: by id or name, case-insensitive,
 * with `-`, `_` and spaces treated alike. Built-in container types (workspace, folder, file) have none.
 */
export function findTemplateForType<T extends { readonly id?: string; readonly name?: string }>(templates: readonly T[], type: string | undefined): T | undefined {
	const norm = (s: string | undefined) => (s ?? '').trim().toLowerCase().replace(/[-_\s]+/g, '_');
	const target = norm(type);
	if (!target || target === 'workspace' || target === 'folder' || target === 'file') {
		return undefined;
	}
	return templates.find(t => norm(t.id) === target) ?? templates.find(t => norm(t.name) === target);
}

// ---------------------------------------------------------------------------------------------------------------
// Priority
// ---------------------------------------------------------------------------------------------------------------

export interface IPriorityLevel {
	readonly level: string;
	readonly color: string;
}

/** The app's priority levels, highest first (create dialog, AI tools, ticket page colors). */
export const TICKET_PRIORITIES: readonly IPriorityLevel[] = [
	{ level: 'Very High', color: '#f43f5e' },
	{ level: 'High', color: '#fb923c' },
	{ level: 'Medium', color: '#38bdf8' },
	{ level: 'Low', color: '#34d399' },
	{ level: 'Very Low', color: '#2dd4bf' }
];

export const DEFAULT_TICKET_PRIORITY = 'Medium';

/** Color of a priority level that is not one of {@link TICKET_PRIORITIES}. */
export const NEUTRAL_PRIORITY_COLOR = '#94a3b8';

/** The canonical spelling of a priority level (case-insensitive), or undefined for an unknown value. */
export function normalizePriority(raw: string | undefined): string | undefined {
	const text = (raw ?? '').trim();
	return TICKET_PRIORITIES.find(p => sameText(p.level, text))?.level;
}

export function getPriorityColor(priority: string | undefined): string {
	const level = normalizePriority(priority || DEFAULT_TICKET_PRIORITY);
	return TICKET_PRIORITIES.find(p => p.level === level)?.color ?? NEUTRAL_PRIORITY_COLOR;
}

export interface IPriorityOptionItem extends IPriorityLevel {
	readonly isCurrent: boolean;
	readonly isOutsideLevels: boolean;
}

/** The priority options with the current one marked (an unknown current value is appended so it shows checked). */
export function buildPriorityOptions(current: string | undefined): IPriorityOptionItem[] {
	const cur = (current ?? '').trim();
	const items: IPriorityOptionItem[] = TICKET_PRIORITIES.map(p => ({ ...p, isCurrent: !!cur && sameText(p.level, cur), isOutsideLevels: false }));
	if (cur && cur.toLowerCase() !== 'none' && !items.some(i => i.isCurrent)) {
		items.push({ level: cur, color: NEUTRAL_PRIORITY_COLOR, isCurrent: true, isOutsideLevels: true });
	}
	return items;
}

/**
 * Writes the ticket's priority into its ticket.md: replaces the top-level `- **Priority**:` line (indented custom
 * fields are not touched), or adds one after `- **Status**:` (else at the end).
 */
export function setTicketPriorityLine(text: string, priority: string): string {
	const eol = text.includes('\r\n') ? '\r\n' : '\n';
	const lines = text.split(/\r?\n/);
	const newLine = `- **Priority**: ${priority}`;
	const existing = lines.findIndex(l => /^-\s*\*\*Priority\*\*:/i.test(l));
	if (existing !== -1) {
		lines[existing] = newLine;
		return lines.join(eol);
	}
	const anchor = lines.findIndex(l => /^-\s*\*\*Status\*\*:/i.test(l));
	if (anchor !== -1) {
		lines.splice(anchor + 1, 0, newLine);
	} else {
		while (lines.length > 0 && lines[lines.length - 1].trim() === '') {
			lines.pop();
		}
		lines.push(newLine, '');
	}
	return lines.join(eol);
}
