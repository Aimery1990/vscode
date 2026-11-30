/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { ThemeIcon } from '../../../../base/common/themables.js';
import { ComponentCategory, ComponentUsage, documentedOutputs, getAllComponentSpecs, IComponentSpec } from '../../customModules/common/componentRegistry.js';
import { sortByComponentLabel } from '../../customModules/common/componentSort.js';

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

const CATEGORY_LABELS: { readonly [c in ComponentCategory]: string } = {
	input: 'Input',
	processing: 'Processing',
	output: 'Output',
	data: 'Data',
	composite: 'Composite'
};

const USAGE_LABELS: { readonly [u in ComponentUsage]: string } = {
	ticket: 'Tickets',
	node: 'Workflow nodes'
};

export interface IMarketComponentInput {
	readonly name: string;
	readonly kind: string;
	readonly required: boolean;
	readonly description: string;
}

export interface IMarketComponentOutput {
	readonly name: string;
	readonly type: string;
	readonly description: string;
}

/** One entry of the Components section. */
export interface IMarketComponentEntry {
	/** Component type id, e.g. `shell`. */
	readonly type: string;
	readonly name: string;
	readonly icon: ThemeIcon;
	/** One line: what it is for. */
	readonly description: string;
	/** Full description from the registry. */
	readonly details: string;
	readonly category: string;
	/** The help badge of the component (finer grouping, e.g. "Testing & Assertions"). */
	readonly group: string;
	readonly usableIn: readonly string[];
	/** Every component of this release ships with the app. */
	readonly builtIn: true;
	readonly inputs: readonly IMarketComponentInput[];
	readonly outputs: readonly IMarketComponentOutput[];
}

function toEntry(spec: IComponentSpec): IMarketComponentEntry {
	return {
		type: spec.type,
		name: spec.displayName,
		icon: spec.icon,
		description: spec.purpose,
		details: spec.description,
		category: CATEGORY_LABELS[spec.category] ?? spec.category,
		group: spec.help.badge,
		usableIn: spec.usableIn.map(u => USAGE_LABELS[u] ?? u),
		builtIn: true,
		// settings of the template / node (state written by a run is not an input)
		inputs: spec.props.filter(p => (p.role ?? 'config') !== 'state').map(p => ({ name: String(p.name), kind: p.kind, required: !!p.required, description: p.description })),
		outputs: documentedOutputs(spec.outputs).map(o => ({ name: o.name, type: o.type, description: o.description }))
	};
}

/** Every component type of the registry, alphabetical by name (UI-72). */
export function getMarketComponents(): IMarketComponentEntry[] {
	return sortByComponentLabel(getAllComponentSpecs().map(toEntry), e => e.name);
}

/**
 * Entries matching a search text (case-insensitive; every word must match the name, type id, description, category
 * or group). An empty query keeps everything.
 */
export function filterMarketComponents(entries: readonly IMarketComponentEntry[], query: string): IMarketComponentEntry[] {
	const words = query.trim().toLowerCase().split(/\s+/).filter(w => !!w);
	if (!words.length) {
		return [...entries];
	}
	return entries.filter(e => {
		const hay = `${e.name} ${e.type} ${e.description} ${e.category} ${e.group}`.toLowerCase();
		return words.every(w => hay.includes(w));
	});
}
