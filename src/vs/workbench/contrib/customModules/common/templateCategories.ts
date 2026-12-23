/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { isBuiltInTemplateCategory, isBuiltInTemplateId } from './builtInTemplates.js';

/*
 * CI-245 (ANYAG-1005): template categories have one source, the stored list (`customModules.categories`). A template's
 * `category` only points at a listed category. The templates' names are read once, when the list was never stored.
 */

function keep(list: string[], name: unknown): void {
	const n = typeof name === 'string' ? name.trim() : '';
	// CI-112: "Built-in" is not a user category (the pane always shows it for the built-in templates)
	if (n && !isBuiltInTemplateCategory(n) && !list.some(c => c.toLowerCase() === n.toLowerCase())) {
		list.push(n);
	}
}

/** The stored list (JSON text): its names in order, each once (case-insensitive), without "Built-in" or bad entries. */
export function storedCategories(raw: string | undefined): string[] {
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw ?? '[]');
	} catch {
		parsed = [];
	}
	const out: string[] = [];
	for (const c of Array.isArray(parsed) ? parsed : []) {
		keep(out, c);
	}
	return out;
}

/** The categories the user templates name (the first list of a profile that never stored one). */
export function categoriesFromTemplates(modules: readonly { readonly id: string; readonly category?: unknown }[]): string[] {
	const out: string[] = [];
	for (const m of modules) {
		if (!isBuiltInTemplateId(m.id)) {
			keep(out, m.category);
		}
	}
	return out;
}
