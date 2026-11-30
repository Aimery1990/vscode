/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CanonicalStatusCategory } from './workspacesExplorer.js';
import { STATUS_CATEGORIES } from './workspaceLifecycle.js';

/**
 * Status filter of the Workspaces tree (UI-15, multi-select since UI-16; CI-95: by status name too, see {@link StatusFilter}).
 *
 * The set of hidden canonical categories is stored as a JSON array under {@link HIDDEN_STATUS_CATEGORIES_STORAGE_KEY}
 * (profile scope, user target); default: nothing hidden. Tickets whose status maps to a hidden category are hidden
 * together with their sub-tree (custom statuses go by their mapped category). Plain folders, files and tickets
 * without a status are never hidden.
 *
 * The UI-15 boolean "Hide Done & Removed tickets" ({@link LEGACY_HIDE_FINISHED_TICKETS_STORAGE_KEY}) is migrated once:
 * when it was on, the filter starts with Done + Removed hidden.
 */

export const HIDDEN_STATUS_CATEGORIES_STORAGE_KEY = 'anyagent.workspacesExplorer.hiddenStatusCategories';
export const LEGACY_HIDE_FINISHED_TICKETS_STORAGE_KEY = 'anyagent.workspacesExplorer.hideFinishedTickets';

/** CI-95: the status names hidden one by one (JSON array of names), next to the hidden categories. */
export const HIDDEN_STATUS_NAMES_STORAGE_KEY = 'anyagent.workspacesExplorer.hiddenStatusNames';

/**
 * What the status filter hides (CI-95). A ticket is hidden when its category (from its template) is hidden, or its status
 * name is (names compare case-insensitively, so one name hides it in every template). A plain set of categories is a
 * filter too (no names).
 */
export interface IStatusFilter {
	/** Number of hidden categories plus hidden names (0: nothing hidden). */
	readonly size: number;
	/** Whether the category is hidden as a whole. */
	has(category: CanonicalStatusCategory): boolean;
	/** Whether the status name is hidden by itself. */
	hasStatus?(status: string): boolean;
}

function statusKey(status: string): string {
	return status.trim().toLowerCase();
}

/** The status filter of the tree: hidden categories (the presets) and hidden status names (CI-95). */
export class StatusFilter implements IStatusFilter {
	static readonly EMPTY = new StatusFilter([], []);

	readonly categories: ReadonlySet<CanonicalStatusCategory>;
	/** The hidden names as stored (first spelling); compared case-insensitively. */
	readonly statuses: readonly string[];
	private readonly _keys: ReadonlySet<string>;

	constructor(categories: Iterable<CanonicalStatusCategory>, statuses: Iterable<string>) {
		this.categories = new Set(categories);
		const names: string[] = [];
		for (const raw of statuses) {
			const name = raw.trim();
			if (name && !names.some(n => statusKey(n) === statusKey(name))) {
				names.push(name);
			}
		}
		this.statuses = names;
		this._keys = new Set(names.map(statusKey));
	}

	get size(): number {
		return this.categories.size + this.statuses.length;
	}

	has(category: CanonicalStatusCategory): boolean {
		return this.categories.has(category);
	}

	hasStatus(status: string): boolean {
		return this._keys.has(statusKey(status));
	}

	/** A stable key of the filter (render caches). */
	get signature(): string {
		return `${serializeHiddenCategories(this.categories)}|${this.statuses.map(statusKey).sort().join(',')}`;
	}
}

/** Whether a ticket with this status (and the category its template gives it) is hidden by the filter. */
export function isHiddenByStatusFilter(filter: IStatusFilter, status: string | undefined, category: CanonicalStatusCategory | undefined): boolean {
	if (filter.size === 0) {
		return false;
	}
	return (!!category && filter.has(category)) || (!!status?.trim() && !!filter.hasStatus?.(status));
}

/** Parses the stored JSON array of hidden status names; malformed input → none. */
export function parseHiddenStatusNames(raw: string | undefined): string[] {
	if (!raw) {
		return [];
	}
	try {
		const parsed: unknown = JSON.parse(raw);
		return Array.isArray(parsed) ? parsed.filter((n): n is string => typeof n === 'string' && !!n.trim()).map(n => n.trim()) : [];
	} catch {
		return [];
	}
}

/** One option of the filter menu: a status of the templates' union with the category it is grouped under. */
export interface IStatusFilterOption {
	readonly status: string;
	readonly category: CanonicalStatusCategory;
}

/** Whether every status of `category` (among `options`) is hidden: the category is hidden, or all its names are. */
export function isCategoryHidden(filter: StatusFilter, category: CanonicalStatusCategory, options: readonly IStatusFilterOption[]): boolean {
	if (filter.has(category)) {
		return true;
	}
	const inCategory = options.filter(o => o.category === category);
	return inCategory.length > 0 && inCategory.every(o => filter.hasStatus(o.status));
}

/** Toggles a whole category: hidden → shown (its names too), else hidden (its names folded into the category). */
export function toggleStatusFilterCategory(filter: StatusFilter, category: CanonicalStatusCategory, options: readonly IStatusFilterOption[]): StatusFilter {
	const names = new Set(options.filter(o => o.category === category).map(o => statusKey(o.status)));
	const otherNames = filter.statuses.filter(s => !names.has(statusKey(s)));
	const categories = new Set(filter.categories);
	if (isCategoryHidden(filter, category, options)) {
		categories.delete(category);
	} else {
		categories.add(category);
	}
	return new StatusFilter(categories, otherNames);
}

/**
 * Toggles one status name. Showing a status of a hidden category un-hides the category and hides its other statuses
 * one by one instead; hiding the last shown status of a category hides the category.
 */
export function toggleStatusFilterName(filter: StatusFilter, option: IStatusFilterOption, options: readonly IStatusFilterOption[]): StatusFilter {
	const key = statusKey(option.status);
	const hidden = filter.hasStatus(option.status) || filter.has(option.category);
	const categories = new Set(filter.categories);
	let names = [...filter.statuses];
	if (hidden) {
		if (categories.has(option.category)) {
			categories.delete(option.category);
			names.push(...options.filter(o => o.category === option.category && statusKey(o.status) !== key).map(o => o.status));
		}
		names = names.filter(n => statusKey(n) !== key);
		return new StatusFilter(categories, names);
	}
	names.push(option.status);
	const next = new StatusFilter(categories, names);
	if (isCategoryHidden(next, option.category, options)) {
		// every status of the category is hidden now: keep it as the category (new statuses of it are hidden too)
		const inCategory = new Set(options.filter(o => o.category === option.category).map(o => statusKey(o.status)));
		return new StatusFilter([...categories, option.category], names.filter(n => !inCategory.has(statusKey(n))));
	}
	return next;
}

/** The "Hide Done, Archived & Removed" preset (CI-88: Archived is hidden together with Done). */
export const FINISHED_CATEGORIES: readonly CanonicalStatusCategory[] = ['Done', 'Archived', 'Removed'];

/** Parses the stored JSON array; unknown / malformed entries are dropped. Undefined or invalid input → nothing hidden. */
export function parseHiddenCategories(raw: string | undefined): Set<CanonicalStatusCategory> {
	const result = new Set<CanonicalStatusCategory>();
	if (!raw) {
		return result;
	}
	try {
		const parsed: unknown = JSON.parse(raw);
		if (Array.isArray(parsed)) {
			for (const entry of parsed) {
				if (typeof entry === 'string' && (STATUS_CATEGORIES as readonly string[]).includes(entry)) {
					result.add(entry as CanonicalStatusCategory);
				}
			}
		}
	} catch {
		// ignore, treat as nothing hidden
	}
	return result;
}

/** Serializes in canonical category order, so equal sets give equal strings. */
export function serializeHiddenCategories(hidden: ReadonlySet<CanonicalStatusCategory>): string {
	return JSON.stringify(STATUS_CATEGORIES.filter(c => hidden.has(c)));
}

/**
 * Initial hidden set: the stored set when present, otherwise derived from the legacy boolean
 * (on → Done + Removed hidden, off / missing → nothing hidden).
 */
export function resolveHiddenCategories(raw: string | undefined, legacyHideFinished: boolean | undefined): Set<CanonicalStatusCategory> {
	if (raw !== undefined) {
		return parseHiddenCategories(raw);
	}
	return new Set(legacyHideFinished ? FINISHED_CATEGORIES : []);
}

/** Returns a new set with `category` toggled. */
export function toggleHiddenCategory(hidden: ReadonlySet<CanonicalStatusCategory>, category: CanonicalStatusCategory): Set<CanonicalStatusCategory> {
	const next = new Set(hidden);
	if (next.has(category)) {
		next.delete(category);
	} else {
		next.add(category);
	}
	return next;
}

export interface IStatusFilterResult<T> {
	readonly visible: T[];
	readonly hiddenCount: number;
}

/**
 * Splits `items` for the filter. `categoryOf` returns the status category of a ticket, or undefined for items that
 * are not tickets / have no status (always visible). With an empty hidden set everything is visible.
 */
export function applyStatusFilter<T>(items: readonly T[], hidden: IStatusFilter, categoryOf: (item: T) => CanonicalStatusCategory | undefined): IStatusFilterResult<T> {
	if (hidden.size === 0) {
		return { visible: items.slice(), hiddenCount: 0 };
	}
	const visible: T[] = [];
	let hiddenCount = 0;
	for (const item of items) {
		const category = categoryOf(item);
		if (category && hidden.has(category)) {
			hiddenCount++;
		} else {
			visible.push(item);
		}
	}
	return { visible, hiddenCount };
}

/** The muted line shown under a parent's children when some were hidden, or undefined when none. */
export function describeHiddenTickets(hiddenCount: number): string | undefined {
	if (hiddenCount <= 0) {
		return undefined;
	}
	return `${hiddenCount} ticket${hiddenCount === 1 ? '' : 's'} hidden by status filter`;
}

/** Tooltip of the filter button. */
export function describeStatusFilter(hidden: IStatusFilter): string {
	const names: string[] = STATUS_CATEGORIES.filter(c => hidden.has(c));
	if (hidden instanceof StatusFilter) {
		names.push(...hidden.statuses);
	}
	return names.length ? `Filter by status (hiding: ${names.join(', ')})` : 'Filter by status';
}
