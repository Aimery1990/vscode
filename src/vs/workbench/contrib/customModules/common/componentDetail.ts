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

/** Inline code span that survives backticks in the text. */
function mdCode(text: string): string {
	const ticks = (text.match(/`+/g) ?? []).reduce((max, run) => Math.max(max, run.length), 0);
	const fence = '`'.repeat(ticks + 1);
	const pad = text.startsWith('`') || text.endsWith('`') ? ' ' : '';
	return `${fence}${pad}${text}${pad}${fence}`;
}

/**
 * UI-78: the whole component detail page as readable Markdown (the "Copy all information" button), in the order of
 * the page: title, chips, purpose, overview, facts, inputs, outputs, how it runs, designer configuration, reference
 * syntax, tips and notes.
 */
export function componentDetailToMarkdown(d: IComponentDetail): string {
	const out: string[] = [];
	const blank = () => { if (out.length && out[out.length - 1] !== '') { out.push(''); } };
	out.push(`# ${d.name}`);
	blank();
	const chips = [d.category, d.group, d.builtIn ? 'Built-in' : ''].filter(c => !!c);
	if (chips.length) {
		out.push(chips.join(' | '));
		blank();
	}
	if (d.purpose && d.purpose !== d.summary) {
		out.push(d.purpose);
		blank();
	}

	out.push('## Overview');
	blank();
	out.push(d.summary);
	if (d.description) {
		blank();
		out.push(d.description);
	}
	blank();
	out.push(`- **Type**: ${mdCode(d.type)}`);
	out.push(`- **Category**: ${d.group && d.category ? `${d.category} (${d.group})` : (d.category || d.group)}`);
	out.push(`- **Use in**: ${d.usableIn.join(', ')}`);
	out.push(`- **Source**: ${d.source}`);
	blank();

	out.push(`## Inputs (${d.inputs.length})`);
	blank();
	if (!d.inputs.length) {
		out.push('No settings besides the title.');
	}
	for (const i of d.inputs) {
		const extra = [i.required ? 'required' : '', i.defaultValue !== undefined && i.defaultValue !== '' ? `default: ${i.defaultValue}` : ''].filter(x => !!x);
		out.push(`- ${mdCode(i.name)} (${i.kind}${extra.length ? `, ${extra.join(', ')}` : ''}): ${i.description}`);
		if (i.allowed?.length) {
			out.push(`  - Allowed values: ${i.allowed.join(', ')}`);
		}
	}
	blank();

	out.push(`## Outputs (published variables) (${d.outputs.length})`);
	blank();
	if (!d.outputs.length) {
		out.push('Publishes no variable.');
	}
	for (const o of d.outputs) {
		const head = o.type ? `${mdCode(o.name)} (${o.type})` : mdCode(o.name);
		out.push(`- ${head}${o.description ? `: ${o.description}` : ''}`);
		if (o.example) {
			out.push(`  - Example: ${mdCode(o.example)}`);
		}
	}
	blank();

	out.push('## How it runs');
	blank();
	out.push(`**${d.pipeline.headline}**`);
	blank();
	for (const st of d.pipeline.steps) {
		out.push(`- **${st.step}**: ${st.detail}`);
	}
	if (d.pipeline.downstreamPassing) {
		blank();
		out.push(`**Downstream workflow propagation**: ${d.pipeline.downstreamPassing}`);
	}
	blank();

	if (d.configuration.length) {
		out.push(`## Designer configuration (${d.configuration.length})`);
		blank();
		for (const row of d.configuration) {
			out.push(`- **${row.name}**: ${row.desc}`);
		}
		blank();
	}

	out.push('## Variable reference syntax');
	blank();
	for (const ex of d.syntaxExamples) {
		if (ex.includes('\n')) {
			const fence = ex.includes('```') ? '~~~~' : '```';
			out.push(fence, ex, fence);
		} else {
			out.push(`- ${mdCode(ex)}`);
		}
	}
	if (d.variableResolution) {
		blank();
		out.push(d.variableResolution);
	}
	blank();

	if (d.tips.length || d.notes.length) {
		out.push('## Tips and notes');
		blank();
		for (const t of d.tips) {
			out.push(`- Tip: ${t}`);
		}
		for (const n of d.notes) {
			out.push(`- Note: ${n}`);
		}
		blank();
	}
	while (out.length && out[out.length - 1] === '') {
		out.pop();
	}
	return out.join('\n') + '\n';
}
