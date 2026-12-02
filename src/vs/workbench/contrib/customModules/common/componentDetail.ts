/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { ThemeIcon } from '../../../../base/common/themables.js';
import { ComponentCategory, ComponentUsage, documentedOutputName, documentedOutputs, getComponentSpec, getPrimitiveGuide, IComponentSpec } from './componentRegistry.js';

/*
 * UI-77: everything known about one component type, in one model, for the component detail editor tab. It merges the
 * catalog facts (type, category, inputs, outputs: what the Market list used to expand inline) with the help guide
 * (runtime pipeline, configuration rows, reference syntax, tips: what the old "Full Guide" modal showed). Generated
 * from the component registry only; nothing is hand-typed here.
 */

export const COMPONENT_CATEGORY_LABELS: { readonly [c in ComponentCategory]: string } = {
	input: 'Input',
	processing: 'Processing',
	output: 'Output',
	data: 'Data',
	composite: 'Composite'
};

export const COMPONENT_USAGE_LABELS: { readonly [u in ComponentUsage]: string } = {
	ticket: 'Tickets',
	node: 'Workflow nodes'
};

export interface IComponentDetailInput {
	readonly name: string;
	readonly kind: string;
	readonly required: boolean;
	readonly description: string;
	/** Value the runtime falls back to, as text. */
	readonly defaultValue?: string;
	/** Allowed values. */
	readonly allowed?: readonly string[];
}

export interface IComponentDetailOutput {
	/** As written for users, e.g. `{var} (in Python also the plain variable var)`. */
	readonly name: string;
	readonly type: string;
	readonly description: string;
	readonly example?: string;
}

export interface IComponentDetail {
	/** Component type id (`reusable_class` for a class instance). */
	readonly type: string;
	readonly name: string;
	readonly icon: ThemeIcon;
	/** Category label (Input / Processing ...), empty when unknown. */
	readonly category: string;
	/** Finer group (the help badge), e.g. "Testing & Assertions". */
	readonly group: string;
	readonly builtIn: boolean;
	readonly source: string;
	/** One line: what it is for. */
	readonly purpose: string;
	/** The help summary. */
	readonly summary: string;
	/** Full registry description, when it says more than the summary. */
	readonly description?: string;
	readonly usableIn: readonly string[];
	readonly inputs: readonly IComponentDetailInput[];
	readonly outputs: readonly IComponentDetailOutput[];
	readonly pipeline: {
		readonly headline: string;
		readonly steps: readonly { readonly step: string; readonly detail: string }[];
		readonly downstreamPassing: string;
	};
	readonly configuration: readonly { readonly name: string; readonly desc: string }[];
	readonly syntaxExamples: readonly string[];
	readonly variableResolution: string;
	readonly tips: readonly string[];
	/** Limits, caveats and rules of the registry. */
	readonly notes: readonly string[];
}

/** Settings of a component type (state written by a run is not an input). */
export function componentInputs(spec: IComponentSpec): IComponentDetailInput[] {
	return spec.props.filter(p => (p.role ?? 'config') !== 'state').map(p => ({
		name: String(p.name),
		kind: p.kind,
		required: !!p.required,
		description: p.description,
		defaultValue: p.default === undefined ? undefined : Array.isArray(p.default) ? p.default.join(', ') : String(p.default),
		allowed: p.enum ? [...p.enum] : undefined
	}));
}

/** Documented published variables of a component type. */
export function componentOutputs(spec: IComponentSpec): IComponentDetailOutput[] {
	return documentedOutputs(spec.outputs).map(o => ({ name: documentedOutputName(o.name), type: o.type, description: o.description, example: o.example }));
}

/**
 * The detail of a component type. `componentRef` (or the type `reusable_class`) gives the Reusable Class detail, then
 * `label` is the class name. Unknown types get a generic detail.
 */
export function getComponentDetail(type: string, label?: string, componentRef?: string): IComponentDetail {
	const isClass = !!componentRef || (type || '').trim().toLowerCase() === 'reusable_class';
	const spec = isClass ? undefined : getComponentSpec(type);
	const guide = getPrimitiveGuide(type, isClass ? label : undefined, componentRef);
	const outputs: IComponentDetailOutput[] = spec ? componentOutputs(spec) : guide.outputs.map(line => ({ name: line, type: '', description: '' }));
	if (isClass) {
		const dl = getComponentSpec('dynamic_list');
		if (dl) {
			outputs.splice(0, outputs.length, ...componentOutputs(dl));
		}
	}
	return {
		type: spec?.type ?? guide.type,
		name: spec?.displayName ?? (label || guide.title),
		icon: spec?.icon ?? guide.icon,
		category: spec ? (COMPONENT_CATEGORY_LABELS[spec.category] ?? spec.category) : (isClass ? COMPONENT_CATEGORY_LABELS.composite : ''),
		group: guide.category,
		builtIn: !!spec,
		source: spec ? 'Built-in (ships with AnyAgent)' : isClass ? 'Reusable class (defined in Custom Modules)' : 'Custom field type',
		purpose: spec?.purpose ?? guide.summary,
		summary: guide.summary,
		description: spec && spec.description.trim() !== guide.summary.trim() ? spec.description : undefined,
		usableIn: spec ? spec.usableIn.map(u => COMPONENT_USAGE_LABELS[u] ?? u) : [COMPONENT_USAGE_LABELS.ticket],
		inputs: spec ? componentInputs(spec) : [],
		outputs,
		pipeline: { headline: guide.runTicketsFlow.headline, steps: guide.runTicketsFlow.steps, downstreamPassing: guide.runTicketsFlow.downstreamPassing },
		configuration: guide.designerConfig,
		syntaxExamples: guide.syntaxExamples,
		variableResolution: guide.runTicketsFlow.variableResolution,
		tips: guide.tips,
		notes: spec ? [...spec.notes] : []
	};
}
