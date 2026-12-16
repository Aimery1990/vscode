/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { ThemeIcon } from '../../../../base/common/themables.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { CustomFieldType, ICustomField, ICustomModule } from '../../entityPersistence/common/entityPersistence.js';
import { createComponentField, findPaletteItem } from './componentPalette.js';
import { ComponentCategory, ComponentUsage, documentedOutputName, documentedOutputs, getComponentSpec, getPrimitiveGuide, IComponentSpec } from './componentRegistry.js';
import { getComponentUserGuide, REUSABLE_CLASS_USER_GUIDE } from './componentUserGuide.js';

/*
 * UI-77 / UI-164 / UI-165: the model of a component's detail tab (Market details). Users see plain text only: what it
 * is, how to use it and what it can do (componentUserGuide.ts), plus a read-only preview of the real card. The settings
 * and outputs (componentInputs / componentOutputs) stay available as data for the Market catalog.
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

/** What a detail page is about (UI-165: every Market item type gets the same page). */
export type ComponentDetailKind = 'component' | 'class' | 'template';

/** A small template used for the read-only card preview: the real ticket page renders it. */
export interface IComponentDetailPreview {
	readonly id: string;
	readonly name: string;
	readonly fields: readonly ICustomField[];
	readonly statuses?: ICustomModule['statuses'];
	/** Show only the cards (a component), or the whole new ticket (a template). */
	readonly cardsOnly: boolean;
	/** UI-166: a template's look in the template editor ("Set up" view). */
	readonly icon?: string;
	readonly color?: string;
	readonly description?: string;
}

/**
 * UI-166: the two views of the preview. "Set up": how the item looks while it is being set up (a component's settings
 * in a template or a Freestyle ticket; a template in the template editor). "Use": how it looks on a ticket.
 */
export type ComponentPreviewView = 'setup' | 'use';

/**
 * UI-164 / UI-165: the user-facing detail of a Market item: what it is, how to use it, what it can do, and a preview.
 * Only plain user text (componentUserGuide.ts); the technical AI texts of the registry are never part of it.
 */
export interface IComponentDetail {
	readonly kind: ComponentDetailKind;
	/** Component type id (`reusable_class` for a class instance, the template id for a template). */
	readonly type: string;
	readonly name: string;
	readonly icon: ThemeIcon;
	/** Category label (Input / Processing ...), empty when unknown. */
	readonly category: string;
	/** Finer group, e.g. "Testing & Assertions". */
	readonly group: string;
	readonly builtIn: boolean;
	/** Who made it ("AnyAgent", or "You" for your own templates and classes). */
	readonly publisher: string;
	readonly source: string;
	/** One sentence under the name. */
	readonly tagline: string;
	/** What it is. */
	readonly about: string;
	/** How to use it, in order. */
	readonly howToUse: readonly string[];
	/** What it can do. */
	readonly features: readonly string[];
	readonly usableIn: readonly string[];
	/** The read-only card preview. */
	readonly preview?: IComponentDetailPreview;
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

/** The card shown in the preview: a new card of the type, as the toolbox creates it, with the guide's sample values. */
export function componentPreviewField(type: string, label?: string, sample?: Partial<ICustomField>): ICustomField {
	const item = findPaletteItem(type);
	const base: ICustomField = item
		? createComponentField(item, [], { defaultModel: { providerId: '', modelId: '' }, defaultTicketType: '' })
		: { id: `${type}_1`, label: `${label || getComponentSpec(type)?.templatePalette?.defaultName || getComponentSpec(type)?.displayName || 'Field'} 1`, type: type as CustomFieldType };
	return { ...base, ...(sample ?? {}), id: base.id, label: base.label, type: base.type };
}

/**
 * The detail of a component type. `componentRef` (or the type `reusable_class`) gives the Reusable Class detail, then
 * `label` is the class name. Unknown types get a generic detail.
 */
export function getComponentDetail(type: string, label?: string, componentRef?: string): IComponentDetail {
	const isClass = !!componentRef || (type || '').trim().toLowerCase() === 'reusable_class';
	const spec = isClass ? undefined : getComponentSpec(type);
	const guide = getPrimitiveGuide(type, isClass ? label : undefined, componentRef);
	const user = isClass ? REUSABLE_CLASS_USER_GUIDE : getComponentUserGuide(type, spec?.purpose);
	const name = spec?.displayName ?? (label || guide.title);
	const previewType = isClass ? 'dynamic_list' : (spec?.type ?? 'text');
	return {
		kind: isClass ? 'class' : 'component',
		type: spec?.type ?? guide.type,
		name,
		icon: spec?.icon ?? guide.icon,
		category: spec ? (COMPONENT_CATEGORY_LABELS[spec.category] ?? spec.category) : (isClass ? COMPONENT_CATEGORY_LABELS.composite : ''),
		group: guide.category,
		builtIn: !!spec,
		publisher: spec ? 'AnyAgent' : 'You',
		source: spec ? 'Built-in (ships with AnyAgent)' : isClass ? 'Reusable class (defined in Custom Modules)' : 'Custom field type',
		tagline: spec?.purpose ?? user.about,
		about: user.about,
		howToUse: [...user.howToUse],
		features: [...user.features],
		usableIn: spec ? spec.usableIn.map(u => COMPONENT_USAGE_LABELS[u] ?? u) : [COMPONENT_USAGE_LABELS.ticket],
		preview: isClass && !componentRef ? undefined : {
			id: `market_preview_${previewType}`,
			name,
			cardsOnly: true,
			fields: [isClass ? { id: 'class_1', label: label || name, type: 'dynamic_list', componentRef } : componentPreviewField(previewType, undefined, user.sample)]
		}
	};
}

/** Cards of a template, in order, without the built-in Title / Description fields. */
function templateCards(mod: ICustomModule): ICustomField[] {
	return (mod.fields ?? []).filter(f => f && (f.id || '').toLowerCase() !== 'title' && (f.id || '').toLowerCase() !== 'description');
}

/** UI-165: the detail page of a ticket template (Market > Templates): a preview of a ticket made from it. */
export function getTemplateDetail(mod: ICustomModule): IComponentDetail {
	const cards = templateCards(mod);
	const names = cards.map(f => `${f.label || f.id} (${getComponentSpec(f.type)?.displayName ?? f.type})`);
	return {
		kind: 'template',
		type: mod.id,
		name: mod.name || mod.id,
		icon: mod.icon ? ThemeIcon.fromId(mod.icon) : Codicon.layout,
		category: mod.category || '',
		group: mod.category || '',
		builtIn: false,
		publisher: mod.storageScope === 'workspace' ? 'This workspace' : 'You',
		source: mod.storageScope === 'workspace' ? 'Template of this workspace' : 'Global template on this computer',
		tagline: mod.description?.trim() || `A ticket template with ${cards.length} card${cards.length === 1 ? '' : 's'}.`,
		about: mod.description?.trim() || 'A ticket template: every ticket made from it starts with the cards shown below.',
		howToUse: [
			`In a workspace, click New Ticket and pick "${mod.name || mod.id}".`,
			'Fill in the cards of the new ticket.',
			'Click Run to run its cards from top to bottom.'
		],
		features: names.length ? [`${names.length} card${names.length === 1 ? '' : 's'}: ${names.join(', ')}.`] : ['No cards yet.'],
		usableIn: [COMPONENT_USAGE_LABELS.ticket],
		preview: { id: mod.id, name: mod.name || mod.id, fields: [...(mod.fields ?? [])], statuses: mod.statuses, cardsOnly: false, icon: mod.icon, color: mod.color, description: mod.description }
	};
}

/**
 * UI-78 / UI-164: the page as readable Markdown (the "Copy all information" button): title, tagline, what it is, how to
 * use it and what it can do. Only the user text, like the page.
 */
export function componentDetailToMarkdown(d: IComponentDetail): string {
	const out: string[] = [`# ${d.name}`, ''];
	const chips = [d.group, d.builtIn ? 'Built-in' : '', d.publisher ? `By ${d.publisher}` : ''].filter(c => !!c);
	if (chips.length) {
		out.push(chips.join(' | '), '');
	}
	if (d.tagline && d.tagline !== d.about) {
		out.push(d.tagline, '');
	}
	out.push('## What it is', '', d.about, '');
	if (d.howToUse.length) {
		out.push('## How to use', '');
		d.howToUse.forEach((step, i) => out.push(`${i + 1}. ${step}`));
		out.push('');
	}
	if (d.features.length) {
		out.push('## Features', '');
		for (const f of d.features) {
			out.push(`- ${f}`);
		}
		out.push('');
	}
	out.push(`Use in: ${d.usableIn.join(', ')}`);
	return out.join('\n') + '\n';
}
