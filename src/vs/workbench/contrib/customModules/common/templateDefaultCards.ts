/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { ICustomField, IOutputSpec } from '../../entityPersistence/common/entityPersistence.js';
import { isDescriptionComponent, isTitleComponent } from './componentSchemaEdits.js';
import { outputVariableNameOf, resolveOutputVariableNames } from './outputVariable.js';
import { usesVariablesWhenRun } from './selfContainedInputs.js';

/*
 * CI-166 (ANYAG-0735): a template is like a function: its Inputs card (type parameters, "Inputs (Runtime Variables)")
 * is its parameter list and its Output card (type output) its return value. A NEW template an AI creates gets both by
 * default; one is left out only when the AI gives the reason (no_inputs_reason / no_output_reason), which is shown in
 * the result. Weak models forget the cards, so a missing card is ADDED (not refused) and the AI is told. Editing an
 * existing template never forces them in: the result only says which is missing.
 */

export type DefaultTemplateCard = 'Inputs' | 'Output';

export interface IDefaultCardsReasons {
	/** Why the template needs no Inputs card (blank = no reason). */
	readonly noInputsReason?: unknown;
	/** Why the template needs no Output card (blank = no reason). */
	readonly noOutputReason?: unknown;
}

export interface IDefaultCardAdded {
	readonly card: DefaultTemplateCard;
	readonly id: string;
	/** Output: the items of the new card ("label <- source"). */
	readonly items?: string[];
}

export interface IDefaultCardsResult {
	readonly fields: ICustomField[];
	readonly added: IDefaultCardAdded[];
	/** The cards left out with the AI's reason. */
	readonly leftOut: { readonly card: DefaultTemplateCard; readonly reason: string }[];
	/** A reason given for a card the template has anyway (the reason is not used). */
	readonly reasonsNotUsed: string[];
	/** Plain sentences for the user (empty when nothing was added or left out). */
	readonly message: string;
}

function reasonText(v: unknown): string {
	return typeof v === 'string' ? v.trim() : '';
}

function typeOf(f: ICustomField | undefined): string {
	return (f?.type || '').toLowerCase();
}

/** Whether the template has an Inputs card / an Output card. */
export function hasInputsCard(fields: readonly ICustomField[]): boolean {
	return fields.some(f => typeOf(f) === 'parameters');
}

export function hasOutputCard(fields: readonly ICustomField[]): boolean {
	return fields.some(f => typeOf(f) === 'output' || typeOf(f) === 'result');
}

/** The default cards a template lacks (for an update: reported, never added). */
export function missingDefaultCards(fields: readonly ICustomField[]): DefaultTemplateCard[] {
	const out: DefaultTemplateCard[] = [];
	if (!hasInputsCard(fields)) {
		out.push('Inputs');
	}
	if (!hasOutputCard(fields)) {
		out.push('Output');
	}
	return out;
}

/** The sentence for an existing template that lacks default cards (an update does not add them). */
export function missingDefaultCardsSentence(missing: readonly DefaultTemplateCard[]): string | undefined {
	if (!missing.length) {
		return undefined;
	}
	const what = missing.length === 2 ? 'an Inputs card or an Output card' : missing[0] === 'Inputs' ? 'an Inputs card' : 'an Output card';
	return `This template has no ${missing.length === 2 ? 'Inputs card and no Output card' : `${missing[0]} card`}. Changing a template does not add ${missing.length === 2 ? 'them' : 'it'}; add ${what} (type ${missing.length === 2 ? 'parameters / output' : missing[0] === 'Inputs' ? 'parameters' : 'output'}) when the template should take values in or give a result back.`;
}

function uniqueId(base: string, fields: readonly ICustomField[]): string {
	const ids = new Set(fields.map(f => (f?.id || '').toLowerCase()));
	if (!ids.has(base)) {
		return base;
	}
	let n = 2;
	while (ids.has(`${base}_${n}`)) {
		n++;
	}
	return `${base}_${n}`;
}

/** Cards that are not the template's product: Title, Description, Inputs, Output and person-only controls. */
function isProductCandidate(f: ICustomField): boolean {
	const t = typeOf(f);
	return !!f && !isTitleComponent(f) && !isDescriptionComponent(f) && t !== 'parameters' && t !== 'output' && t !== 'result' && t !== 'button_group' && !f.disabled;
}

/**
 * The card whose value is the template's main result: the last enabled runnable card (AI Agent, AI Prompt, Python, ...),
 * else the last content card. Undefined when the template has only Title / Description / Inputs.
 */
export function mainResultCard(fields: readonly ICustomField[]): ICustomField | undefined {
	const candidates = fields.filter(isProductCandidate);
	const runnable = candidates.filter(f => usesVariablesWhenRun(f.type));
	return runnable[runnable.length - 1] ?? candidates[candidates.length - 1];
}

/**
 * The default Output card: the main result (exported from the main card by its id, so no {variable} can be undefined)
 * and a success flag (True when the run reached the Output: a failed card stops the run before it). Without a main
 * card: the ticket's title and the success flag.
 */
export function defaultOutputCard(fields: readonly ICustomField[]): ICustomField {
	const main = mainResultCard(fields);
	const specs: IOutputSpec[] = [];
	if (main) {
		const resolved = resolveOutputVariableNames(fields);
		const name = outputVariableNameOf(main, main.label || main.id, resolved) || 'result';
		specs.push({ fieldKey: main.id, label: name, enabled: true, defaultFormat: 'text', isCustom: false });
	} else {
		specs.push({ fieldKey: 'title', label: 'title', enabled: true, defaultFormat: 'text', isCustom: true, sourceExpression: '{title}' });
	}
	specs.push({ fieldKey: 'success', label: 'success', enabled: true, defaultFormat: 'text', isCustom: true, sourceExpression: 'True' });
	return { id: uniqueId('output', fields), label: 'Output', type: 'output', outputSpecs: specs };
}

function specText(s: IOutputSpec, fields: readonly ICustomField[]): string {
	if (s.sourceExpression) {
		return `${s.label} = ${s.sourceExpression}`;
	}
	const card = fields.find(f => f.id === s.fieldKey);
	return `${s.label} = the value of card "${card?.label || s.fieldKey}"`;
}

/**
 * CI-166: a NEW template gets an Inputs card (after Title / Description, empty when nothing is used yet) and an Output
 * card (last) unless the AI gave the reason to leave it out. Never removes or changes a card.
 */
export function addDefaultTemplateCards(fields: readonly ICustomField[], reasons: IDefaultCardsReasons = {}): IDefaultCardsResult {
	let list = [...fields];
	const added: IDefaultCardAdded[] = [];
	const leftOut: { card: DefaultTemplateCard; reason: string }[] = [];
	const reasonsNotUsed: string[] = [];
	const noInputs = reasonText(reasons.noInputsReason);
	const noOutput = reasonText(reasons.noOutputReason);

	if (hasInputsCard(list)) {
		if (noInputs) {
			reasonsNotUsed.push('no_inputs_reason: the template has an Inputs card, so the reason is not used.');
		}
	} else if (noInputs) {
		leftOut.push({ card: 'Inputs', reason: noInputs });
	} else {
		const card: ICustomField = { id: uniqueId('inputs', list), label: 'Inputs', type: 'parameters', parameters: [] };
		let at = 0;
		while (at < list.length && list[at] && (isTitleComponent(list[at]) || isDescriptionComponent(list[at]))) {
			at++;
		}
		list.splice(at, 0, card);
		added.push({ card: 'Inputs', id: card.id });
	}

	if (hasOutputCard(list)) {
		if (noOutput) {
			reasonsNotUsed.push('no_output_reason: the template has an Output card, so the reason is not used.');
		}
	} else if (noOutput) {
		leftOut.push({ card: 'Output', reason: noOutput });
	} else {
		const card = defaultOutputCard(list);
		list = [...list, card];
		added.push({ card: 'Output', id: card.id, items: (card.outputSpecs ?? []).map(s => specText(s, list)) });
	}

	const parts: string[] = [];
	const inputs = added.find(a => a.card === 'Inputs');
	const output = added.find(a => a.card === 'Output');
	if (inputs) {
		parts.push('The new template got an empty Inputs card (its parameters, like a function\'s): add the values a ticket of it needs (each becomes a {variable}), or say why it needs none with no_inputs_reason.');
	}
	if (output) {
		parts.push(`The new template got an Output card (its result, like a function's return value) with: ${output.items!.join('; ')}. Change the items if the result is something else, or say why it needs none with no_output_reason.`);
	}
	for (const l of leftOut) {
		parts.push(`No ${l.card} card, because: ${l.reason}`);
	}
	return { fields: list, added, leftOut, reasonsNotUsed, message: parts.join(' ') };
}
