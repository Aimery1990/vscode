/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { ThemeIcon } from '../../../../base/common/themables.js';
import { ComponentType, getAllComponentSpecs, IComponentSpec } from '../../customModules/common/componentRegistry.js';
import { COMPONENT_CATEGORY_LABELS, COMPONENT_USAGE_LABELS, componentInputs, componentOutputs, IComponentDetailInput, IComponentDetailOutput } from '../../customModules/common/componentDetail.js';
import { sortByComponentLabel } from '../../customModules/common/componentSort.js';
import { getComponentUserGuide } from '../../customModules/common/componentUserGuide.js';
import { DEFAULT_INSTALLED_COMPONENTS, MarketInstalledState, MarketItemKind } from './marketInstalled.js';

/*
 * UI-53: the data behind the "Market" channel. The Components section is generated from the component registry
 * (componentRegistry.ts, the ONLY place where component types are described): every registered type is one entry,
 * marked Built-in. Nothing here is hand-typed, so a new component type shows up in the Market by itself.
 */

/** The sections of the Market view, in display order. */
export type MarketSectionId = 'components' | 'templates' | 'workflows';

export interface IMarketSection {
	readonly id: MarketSectionId;
	readonly label: string;
	/** Shown while the section has no content of its own yet. */
	readonly comingSoon?: string;
}

export const MARKET_SECTIONS: readonly IMarketSection[] = [
	{ id: 'components', label: 'Components' },
	{ id: 'templates', label: 'Templates', comingSoon: 'Coming soon: share and download ticket templates (Custom Modules and data types) made by the AnyAgent team and the community.' },
	{ id: 'workflows', label: 'Workflows', comingSoon: 'Coming soon: share and download ready-made workflows (flowcharts with their nodes and sub-workflows).' }
];

export const MARKET_BROWSE_ONLINE_MESSAGE = 'Coming soon: connect to the official AnyAgent Market to download new components.';

export type IMarketComponentInput = IComponentDetailInput;
export type IMarketComponentOutput = IComponentDetailOutput;

/**
 * UI-153: Market tags (one word, no slashes). A tag says what an App is used for; an App can have several. Tags are
 * found by the search box and shown on the details page.
 */
export const MARKET_TAGS = ['AI', 'Tickets', 'Files', 'Web', 'Data', 'DevOps', 'Notifications', 'Testing', 'Documents', 'Input'] as const;
export type MarketTag = typeof MARKET_TAGS[number];

/** UI-153: the tags of every component (componentRegistry type -> tags). marketCatalog.test.ts checks every type has some. */
export const COMPONENT_TAGS: { readonly [T in ComponentType]: readonly MarketTag[] } = {
	parameters: ['Input', 'Data'],
	prompt: ['AI', 'Documents'],
	ai_agent: ['AI', 'Tickets'],
	tts: ['AI', 'Files'],
	media_player: ['Files'],
	voice_note: ['Input', 'AI', 'Files'],
	browser: ['Web', 'Testing'],
	git: ['DevOps', 'Files'],
	shell: ['DevOps'],
	check: ['Testing'],
	schedule: ['DevOps', 'Tickets'],
	quiz: ['Documents', 'Input', 'AI'],
	python: ['Data', 'DevOps'],
	http_request: ['Web', 'Data', 'Notifications'],
	table: ['Data'],
	output: ['Data', 'Documents'],
	create_tickets: ['Tickets'],
	run_tickets: ['Tickets', 'Testing'],
	get_outputs: ['Tickets', 'Data'],
	get_ticket: ['Tickets'],
	get_tickets: ['Tickets'],
	display: ['Documents', 'Data'],
	text: ['Input'],
	textarea: ['Input', 'Documents'],
	number: ['Input'],
	select: ['Input'],
	multiselect: ['Input'],
	switch: ['Input'],
	date: ['Input'],
	time: ['Input'],
	datetime: ['Input'],
	date_range: ['Input'],
	time_range: ['Input'],
	datetime_range: ['Input'],
	dynamic_list: ['Input', 'Data'],
	attachment: ['Input', 'Files'],
	reader: ['Documents', 'Input', 'Files'],
	button_group: ['Input', 'Notifications'],
	ssh: ['DevOps'],
	sub_workflow: ['Tickets']
};

/** Tags of a component type ([] for an unknown type). */
export function componentTags(type: string): readonly MarketTag[] {
	return (COMPONENT_TAGS as Readonly<Record<string, readonly MarketTag[]>>)[type] ?? [];
}

/**
 * UI-279: what a component is for. Every component is in exactly one group; the Market list shows the groups in this
 * order (Education first: the base of the education edition), and the buttons above the list show one group only.
 */
export const MARKET_GROUPS = ['Education', 'Basic', 'Tickets', 'AI', 'IT Tools'] as const;
export type MarketGroup = typeof MARKET_GROUPS[number];

/** UI-279: the group of every component; a new component type does not compile without one. */
export const COMPONENT_GROUPS: { readonly [T in ComponentType]: MarketGroup } = {
	reader: 'Education',
	quiz: 'Education',
	media_player: 'Education',
	tts: 'Education',
	voice_note: 'Education',
	parameters: 'Basic',
	output: 'Basic',
	display: 'Basic',
	text: 'Basic',
	textarea: 'Basic',
	number: 'Basic',
	select: 'Basic',
	multiselect: 'Basic',
	switch: 'Basic',
	date: 'Basic',
	time: 'Basic',
	datetime: 'Basic',
	date_range: 'Basic',
	time_range: 'Basic',
	datetime_range: 'Basic',
	dynamic_list: 'Basic',
	attachment: 'Basic',
	button_group: 'Basic',
	create_tickets: 'Tickets',
	run_tickets: 'Tickets',
	get_outputs: 'Tickets',
	get_ticket: 'Tickets',
	get_tickets: 'Tickets',
	sub_workflow: 'Tickets',
	prompt: 'AI',
	ai_agent: 'AI',
	browser: 'IT Tools',
	git: 'IT Tools',
	shell: 'IT Tools',
	python: 'IT Tools',
	http_request: 'IT Tools',
	ssh: 'IT Tools',
	table: 'IT Tools',
	schedule: 'IT Tools',
	check: 'IT Tools'
};

/** Who publishes an App. Phase 1: everything is AnyAgent's own (organizations come in phase 3). */
export const MARKET_PUBLISHER_ANYAGENT = 'AnyAgent';

/** UI-153: the switch at the top of the Market list. Organizations come later (phase 3). */
export type MarketScope = 'all' | 'anyagent' | 'installed';
export const MARKET_SCOPES: readonly { readonly id: MarketScope; readonly label: string; readonly title: string }[] = [
	{ id: 'all', label: 'All', title: 'Every App in the Market' },
	{ id: 'anyagent', label: 'AnyAgent', title: 'Apps made by AnyAgent' },
	{ id: 'installed', label: 'Installed', title: 'Apps installed on this computer' }
];

/** One entry of the Components section: one App of kind `component`. */
export interface IMarketComponentEntry {
	/** App id (for a component: its type id, e.g. `shell`). */
	readonly id: string;
	readonly kind: MarketItemKind;
	/** Component type id, e.g. `shell`. */
	readonly type: string;
	readonly name: string;
	readonly icon: ThemeIcon;
	/** One line: what it is for. */
	readonly description: string;
	/** UI-164: what it is, in plain user words (componentUserGuide.ts; never the technical AI text). */
	readonly details: string;
	readonly category: string;
	/** The help badge of the component (finer grouping, e.g. "Testing & Assertions"). */
	readonly group: string;
	readonly usableIn: readonly string[];
	/** Every component of this release ships with the app (Get needs no download). */
	readonly builtIn: true;
	/** Publisher (phase 1: always AnyAgent). */
	readonly publisher: string;
	readonly tags: readonly MarketTag[];
	/** UI-279: the heading it stands under in the Market list. */
	readonly marketGroup: MarketGroup;
	/** Installed on a new install (design_market.md section 3). */
	readonly isDefault: boolean;
	readonly inputs: readonly IMarketComponentInput[];
	readonly outputs: readonly IMarketComponentOutput[];
}

function toEntry(spec: IComponentSpec): IMarketComponentEntry {
	return {
		id: spec.type,
		kind: 'component',
		type: spec.type,
		name: spec.displayName,
		icon: spec.icon,
		description: spec.purpose,
		details: getComponentUserGuide(spec.type, spec.purpose).about,
		category: COMPONENT_CATEGORY_LABELS[spec.category] ?? spec.category,
		group: spec.help.badge,
		usableIn: spec.usableIn.map(u => COMPONENT_USAGE_LABELS[u] ?? u),
		builtIn: true,
		publisher: MARKET_PUBLISHER_ANYAGENT,
		tags: componentTags(spec.type),
		marketGroup: COMPONENT_GROUPS[spec.type],
		isDefault: (DEFAULT_INSTALLED_COMPONENTS as readonly string[]).includes(spec.type),
		inputs: componentInputs(spec),
		outputs: componentOutputs(spec)
	};
}

/** Every component type of the registry, alphabetical by name (UI-72). */
export function getMarketComponents(): IMarketComponentEntry[] {
	return sortByComponentLabel(getAllComponentSpecs().map(toEntry), e => e.name);
}

/**
 * Entries matching a search text (case-insensitive; every word must match the name, type id, description, category,
 * group, tag or Market group, UI-153 / UI-279). An empty query keeps everything.
 */
export function filterMarketComponents(entries: readonly IMarketComponentEntry[], query: string): IMarketComponentEntry[] {
	const words = query.trim().toLowerCase().split(/\s+/).filter(w => !!w);
	if (!words.length) {
		return [...entries];
	}
	return entries.filter(e => {
		const hay = `${e.name} ${e.type} ${e.description} ${e.category} ${e.group} ${e.tags.join(' ')} ${e.marketGroup}`.toLowerCase();
		return words.every(w => hay.includes(w));
	});
}

/** UI-279: entries of one group; no group keeps everything. */
export function filterMarketByGroup(entries: readonly IMarketComponentEntry[], group: MarketGroup | undefined): IMarketComponentEntry[] {
	return group ? entries.filter(e => e.marketGroup === group) : [...entries];
}

/** UI-279: the entries under their headings, in the order of MARKET_GROUPS; a group without entries is left out. */
export function groupMarketEntries(entries: readonly IMarketComponentEntry[]): { readonly group: MarketGroup; readonly entries: readonly IMarketComponentEntry[] }[] {
	return MARKET_GROUPS.map(group => ({ group, entries: filterMarketByGroup(entries, group) })).filter(g => g.entries.length > 0);
}

/** UI-153: entries of a scope of the top switch (All / AnyAgent / Installed). */
export function filterMarketByScope(entries: readonly IMarketComponentEntry[], scope: MarketScope, state: MarketInstalledState): IMarketComponentEntry[] {
	switch (scope) {
		case 'installed': return entries.filter(e => state.isInstalled(e.kind, e.id));
		case 'anyagent': return entries.filter(e => e.publisher === MARKET_PUBLISHER_ANYAGENT);
		default: return [...entries];
	}
}

/** UI-153: what the Market list shows: scope, then group (UI-279), then search text. */
export function marketListEntries(entries: readonly IMarketComponentEntry[], options: { scope: MarketScope; group?: MarketGroup; query?: string }, state: MarketInstalledState): IMarketComponentEntry[] {
	return filterMarketComponents(filterMarketByGroup(filterMarketByScope(entries, options.scope, state), options.group), options.query ?? '');
}
