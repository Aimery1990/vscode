/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { parseThinkingStrength, ThinkingStrength } from '../../aiAgent/common/thinkingLevels.js';
import type { IThinkingTarget } from '../../aiAgent/common/thinkingMemory.js';
import { getGlobalDefaultModel } from '../../agentsManager/common/agentsManager.js';

/*
 * CI-238 (ANYAG-0998): the settings of an AI Prompt card (provider, model, key, Pre-injected prompt) have ONE rule,
 * used by the ticket page (what the card shows and its own Run), by a ticket run and by the AI tools:
 *
 * - the card's settings (the template's card, or a Freestyle ticket's structure) are the default;
 * - a template ticket can choose its own provider / model on the card ("Provider and model for this ticket"): saved in
 *   the ticket value with `userCustomizedTarget: true`. Provider, model and key then ALL come from the ticket (never
 *   "this ticket's model + the template's key"); without a key of its own the key is chosen by the provider / model;
 * - a template ticket can edit the Pre-injected prompt on the card: saved with `preInjectedCustomized: true`;
 * - a Freestyle ticket has no template: its structure is the one set of settings (edits on the page are saved there);
 *   a ticket copy is used only where the structure has none (older tickets);
 * - CI-273: a template ticket can choose its own Thinking strength on the card (`promptThinking` in the ticket value);
 * - a run never writes settings into the ticket value (older runs did, every time: `targetModel`, `targetProvider`,
 *   `preInjectedPrompt` without the flags above are such copies and are ignored, as the page always ignored them).
 */

/** Used when neither the card nor the Default Model gives a model. */
export const PROMPT_FALLBACK_MODEL = 'gpt-4o';

/** The card settings a ticket value of an AI Prompt card may hold (only with their flag, see above). */
export const PROMPT_TARGET_VALUE_KEYS = ['targetProvider', 'targetModel', 'targetCredentialId', 'userCustomizedTarget'] as const;
export const PROMPT_PRE_INJECTED_VALUE_KEYS = ['preInjectedPrompt', 'preInjectedCustomized'] as const;

/** What a run writes into the card's value (its result); everything else in the value is kept as it is. */
export const PROMPT_RUN_VALUE_KEYS = ['output', 'note', 'turns', 'check', 'interpolatedPrompt', 'prompt', 'lastExecuted', 'executedAt', 'lastSentPayload', 'runStartedAt', 'runFinishedAt'] as const;

/** The card's settings (a template's card or a Freestyle structure's). */
export interface IPromptCardSource {
	readonly targetProvider?: string;
	readonly targetModel?: string;
	readonly targetCredentialId?: string;
	/** CI-273: the thinking strength (low / medium / high; absent: the model decides). */
	readonly promptThinking?: string;
	/** The Pre-injected prompt. */
	readonly defaultContent?: string;
}

export interface IPromptCardSettings {
	/** undefined: chosen from the model (the key that lists it, else by its name). */
	readonly provider?: string;
	readonly model: string;
	/** undefined: the provider's key. */
	readonly credentialId?: string;
	/** The provider / model are this ticket's own choice (its value). */
	readonly ticketTarget: boolean;
	/** CI-273: the ticket's own strength (its value), else the card's; `default`: nothing is sent, the model decides. */
	readonly thinking: ThinkingStrength | 'default';
	readonly preInjectedPrompt: string;
	/** The Pre-injected prompt is this ticket's own text (its value). */
	readonly ticketPreInjected: boolean;
}

function str(v: unknown): string {
	return typeof v === 'string' ? v.trim() : '';
}

/** The value of an AI Prompt card as an object (a JSON text or an object); undefined: none / plain text. */
export function promptValueObject(value: unknown): Record<string, unknown> | undefined {
	if (value && typeof value === 'object' && !Array.isArray(value)) {
		return value as Record<string, unknown>;
	}
	if (typeof value === 'string') {
		const t = value.trim();
		if (t.startsWith('{') && t.endsWith('}')) {
			try {
				const parsed: unknown = JSON.parse(t);
				return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : undefined;
			} catch {
				return undefined;
			}
		}
	}
	return undefined;
}

/** Whether the ticket value's own provider / model count (see the file comment). */
export function promptValueHasOwnTarget(field: IPromptCardSource, value: Record<string, unknown> | undefined, freestyle: boolean): boolean {
	if (!value || value.userCustomizedTarget !== true || !(str(value.targetModel) || str(value.targetProvider))) {
		return false;
	}
	return !freestyle || !(str(field.targetModel) || str(field.targetProvider));
}

/** Whether the ticket value's own Pre-injected prompt counts (see the file comment). */
export function promptValueHasOwnPreInjected(field: IPromptCardSource, value: Record<string, unknown> | undefined, freestyle: boolean): boolean {
	if (!value || value.preInjectedCustomized !== true || typeof value.preInjectedPrompt !== 'string') {
		return false;
	}
	return !freestyle || !str(field.defaultContent);
}

/**
 * CI-238: the provider, model, key and Pre-injected prompt of an AI Prompt card: what the card shows and what every run
 * of it uses. `value`: the card's ticket value (text or object). `freestyle`: a Freestyle ticket (field = its structure).
 */
export function promptCardSettings(field: IPromptCardSource, value: unknown, freestyle: boolean, defaultModel = getGlobalDefaultModel()): IPromptCardSettings {
	const own = promptValueObject(value);
	const ticketTarget = promptValueHasOwnTarget(field, own, freestyle);
	const source = ticketTarget && own
		? { provider: str(own.targetProvider), model: str(own.targetModel), credentialId: str(own.targetCredentialId) }
		: { provider: str(field.targetProvider), model: str(field.targetModel), credentialId: str(field.targetCredentialId) };
	const model = source.model || (defaultModel && (!source.provider || source.provider === defaultModel.providerId) ? defaultModel.modelId : PROMPT_FALLBACK_MODEL);
	const provider = source.provider || (defaultModel && model === defaultModel.modelId ? defaultModel.providerId : '');
	const ticketPreInjected = promptValueHasOwnPreInjected(field, own, freestyle);
	return {
		...(provider ? { provider } : {}),
		model,
		...(source.credentialId ? { credentialId: source.credentialId } : {}),
		ticketTarget,
		thinking: (freestyle ? parseThinkingStrength(field.promptThinking) ?? parseThinkingStrength(own?.promptThinking) : parseThinkingStrength(own?.promptThinking) ?? parseThinkingStrength(field.promptThinking)) ?? 'default',
		preInjectedPrompt: ticketPreInjected && own ? String(own.preInjectedPrompt).trim() : (field.defaultContent || '').trim(),
		ticketPreInjected
	};
}

/**
 * CI-238: an AI Prompt card's value without the setting copies that do not count (an older run's `targetModel` ...);
 * the user's prompts, locks and the run's result stay.
 */
export function promptValueWithoutStaleSettings(field: IPromptCardSource, value: Record<string, unknown>, freestyle: boolean): Record<string, unknown> {
	const out: Record<string, unknown> = { ...value };
	if (!promptValueHasOwnTarget(field, value, freestyle)) {
		PROMPT_TARGET_VALUE_KEYS.forEach(k => delete out[k]);
	}
	if (!promptValueHasOwnPreInjected(field, value, freestyle)) {
		PROMPT_PRE_INJECTED_VALUE_KEYS.forEach(k => delete out[k]);
	}
	return out;
}

/**
 * CI-238: the value a run of an AI Prompt card writes: the card's value as it is (its user prompts, locks and own
 * settings untouched) with the run's result keys replaced by `result`; setting copies that do not count are dropped.
 * A run never writes settings.
 */
export function promptValueAfterRun(field: IPromptCardSource, current: unknown, result: Readonly<Record<string, unknown>>, freestyle: boolean): Record<string, unknown> {
	const now = promptValueObject(current) ?? (typeof current === 'string' && current.trim() ? { userPrompt: current.trim() } : {});
	const out = promptValueWithoutStaleSettings(field, now, freestyle);
	// an old value whose only prompt is `prompt` (no userPrompt / userPrompts) keeps it: there it is the user's prompt
	const promptIsUsers = typeof now.prompt === 'string' && now.userPrompt === undefined && !Array.isArray(now.userPrompts);
	PROMPT_RUN_VALUE_KEYS.forEach(k => {
		if (k !== 'prompt' || !promptIsUsers) {
			delete out[k];
		}
	});
	for (const [k, v] of Object.entries(result)) {
		if (v !== undefined) {
			out[k] = v;
		}
	}
	return out;
}

/** What is read of a saved key (never the key itself). */
export interface IPromptThinkingKey {
	readonly id: string;
	readonly providerId: string;
	readonly customUrl?: string;
	readonly cachedModels?: readonly string[];
	readonly isEnabled?: boolean;
}

/**
 * CI-273: the endpoint and model an AI Prompt card's request goes to, for its thinking levels: the card's key, else the
 * provider's (the Default Model's first), else the key that lists the model (the order of executePrompt).
 */
export function promptThinkingTarget(
	creds: readonly IPromptThinkingKey[],
	card: { readonly provider?: string; readonly model?: string; readonly credentialId?: string }, defaultModel = getGlobalDefaultModel()
): (IThinkingTarget & { readonly credentialId?: string }) | undefined {
	const model = str(card.model);
	if (!model) {
		return undefined;
	}
	const on = creds.filter(c => c.isEnabled !== false);
	const provider = str(card.provider);
	const own = on.find(c => c.id === card.credentialId && (!provider || c.providerId === provider));
	const cred = own ?? (provider
		? on.find(c => c.providerId === provider && c.id === defaultModel?.credentialId) ?? on.find(c => c.providerId === provider)
		: on.find(c => c.cachedModels?.some(m => m.toLowerCase() === model.toLowerCase())));
	const providerId = cred?.providerId ?? provider;
	return providerId ? { providerId, model, ...(cred?.customUrl ? { baseUrl: cred.customUrl } : {}), ...(cred ? { credentialId: cred.id } : {}) } : undefined;
}
