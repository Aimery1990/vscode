/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { getDefaultBaseUrl, IAgentCredential, IAgentCredentialService, isOpenAICompatibleProvider, resolveDefaultModelId } from '../../agentsManager/common/agentsManager.js';
import { IAgentLoopProvider } from '../common/agentLoop.js';
import { OPENAI_DEFAULT_BASE_URL } from './llmProviders/openaiAdapter.js';

/*
 * CI-140: which credential, provider and model a loop uses. The credential ID of the card wins (it used to be ignored:
 * the first credential of the provider was taken); then the Default Model's credential when the provider matches; then
 * the first enabled credential of the provider. The key is read here and only goes into request headers.
 */

export interface IResolvedAgentModel {
	readonly provider: IAgentLoopProvider;
	readonly credential: IAgentCredential;
}

/** Fallback model per provider when nothing is chosen and there is no Default Model for it. */
export function fallbackModelFor(providerId: string): string {
	switch (providerId) {
		case 'anthropic': return 'claude-3-5-sonnet-20241022';
		case 'gemini': return 'gemini-2.5-flash';
		default: return 'gpt-4o';
	}
}

/** The endpoint of a credential (OpenAI-compatible providers); undefined for Anthropic / Gemini (fixed endpoints). */
export function baseUrlOf(cred: IAgentCredential): string | undefined {
	if (cred.providerId === 'anthropic' || cred.providerId === 'gemini') {
		return undefined;
	}
	if (cred.customUrl) {
		return cred.customUrl;
	}
	return isOpenAICompatibleProvider(cred.providerId) ? getDefaultBaseUrl(cred.providerId) : OPENAI_DEFAULT_BASE_URL;
}

/** Throws a plain-words error when no usable credential / key is found. */
export async function resolveAgentModel(credentials: IAgentCredentialService, want: { credentialId?: string; providerId?: string; modelId?: string }): Promise<IResolvedAgentModel> {
	const all = await credentials.getCredentials();
	const enabled = all.filter(c => c.isEnabled !== false);
	const defaultModel = credentials.getDefaultModel();
	let cred: IAgentCredential | undefined;
	if (want.credentialId) {
		cred = all.find(c => c.id === want.credentialId);
		if (!cred) {
			throw new Error(`The credential chosen for this AI Agent (${want.credentialId}) no longer exists. Pick a model again.`);
		}
		if (cred.isEnabled === false) {
			throw new Error(`The credential chosen for this AI Agent (${cred.name}) is turned off.`);
		}
	}
	const providerId = cred?.providerId || want.providerId || defaultModel?.providerId;
	if (!cred && providerId) {
		if (defaultModel?.credentialId && defaultModel.providerId === providerId) {
			cred = enabled.find(c => c.id === defaultModel.credentialId);
		}
		cred ??= enabled.find(c => c.providerId === providerId);
	}
	if (!cred && !providerId) {
		cred = enabled[0];
	}
	if (!cred) {
		throw new Error(`No AI credential found${providerId ? ` for provider '${providerId}'` : ''}. Add an API key in Settings > AI LLM Providers.`);
	}
	const apiKey = (await credentials.getApiKey(cred.id)) || '';
	if (!apiKey && cred.providerId !== 'custom-openai') {
		throw new Error(`The credential '${cred.name}' has no API key. Enter it again in Settings > AI LLM Providers.`);
	}
	let model = (want.modelId || '').replace(/[\u2013\u2014\u2015\u2212\uFF0D]/g, '-').trim();
	if (!model) {
		const defaultFits = defaultModel && defaultModel.providerId === cred.providerId && (!defaultModel.credentialId || defaultModel.credentialId === cred.id);
		model = defaultFits ? defaultModel!.modelId : (cred.cachedModels?.[0] || resolveDefaultModelId(cred.providerId, fallbackModelFor(cred.providerId)));
	}
	return { credential: cred, provider: { providerId: cred.providerId, model, apiKey, baseUrl: baseUrlOf(cred) } };
}
