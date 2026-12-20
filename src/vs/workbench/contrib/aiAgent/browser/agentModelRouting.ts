/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IAgentCredential, IAgentCredentialService, IAgentModelReference } from '../../agentsManager/common/agentsManager.js';
import { IAgentLoopProvider } from '../common/agentLoop.js';
import { lookupModelPrice, readCachedModelPriceCatalog } from '../../agentsManager/browser/modelPricing.js';
import { AUTO_MODEL_STORAGE_KEY, IModelPick, IModelPickContext, ITierModels, ModelTaskKind, pickModelForTask, routingNoOpReason, tierModelsOf } from '../common/modelRouting.js';

/*
 * CI-193 (ANYAG-0849): model routing for the running app: reads the key's Fast / Strong model and the switch, and gives
 * each task its model through the one helper pickModelForTask (common/modelRouting.ts). Used by the AI Agent card
 * runner, Agent Central and the one-shot features (ticket summaries, Quick Notes).
 */

/** The app-wide switch "Choose the model automatically by task" (default on). */
export function isAutoModelOn(storage: IStorageService): boolean {
	return storage.getBoolean(AUTO_MODEL_STORAGE_KEY, StorageScope.APPLICATION, true);
}

export function setAutoModelOn(storage: IStorageService, on: boolean): void {
	storage.store(AUTO_MODEL_STORAGE_KEY, on, StorageScope.APPLICATION, StorageTarget.USER);
}

/** CI-196: the estimated input price of a model (USD per 1M tokens) from the saved price table; undefined when unknown. */
export function inputPriceReader(storage: IStorageService | undefined): ((model: string) => number | undefined) | undefined {
	if (!storage) {
		return undefined;
	}
	const catalog = readCachedModelPriceCatalog(storage);
	return catalog ? model => lookupModelPrice(catalog, model)?.input : undefined;
}

/** The Default Model's ID when it belongs to this key. */
export function defaultModelIdOf(cred: Pick<IAgentCredential, 'id' | 'providerId'>, defaultModel: IAgentModelReference | undefined): string | undefined {
	return defaultModel && defaultModel.providerId === cred.providerId && (!defaultModel.credentialId || defaultModel.credentialId === cred.id) ? defaultModel.modelId : undefined;
}

/** What pickModelForTask needs for one key and its selected model. */
export function pickContextFor(cred: IAgentCredential, selectedModel: string, auto: boolean, defaultModel: IAgentModelReference | undefined, priceOf?: (model: string) => number | undefined): IModelPickContext {
	const tiers: ITierModels = tierModelsOf(cred, defaultModelIdOf(cred, defaultModel));
	return { auto, selectedModel, tiers: { fast: tiers.fast, strong: tiers.strong }, models: cred.cachedModels ?? [], ...(priceOf ? { priceOf } : {}) };
}

/** The routing of one run: the main model stays `main`; light work goes to `fast` when there is one. */
export interface IAgentRouting {
	/** True: tasks of the fast tier go to another model than the selected one. */
	readonly active: boolean;
	/** Why it is not active, in plain words (undefined when active). */
	readonly noOp?: string;
	readonly context: IModelPickContext;
	/** The provider (same key and endpoint) with the model of a task. */
	providerFor(kind: ModelTaskKind): IAgentLoopProvider;
	pick(kind: ModelTaskKind): IModelPick;
}

export function agentRoutingFor(main: IAgentLoopProvider, cred: IAgentCredential, auto: boolean, defaultModel: IAgentModelReference | undefined, priceOf?: (model: string) => number | undefined): IAgentRouting {
	const context = pickContextFor(cred, main.model, auto, defaultModel, priceOf);
	const noOp = routingNoOpReason(context);
	return {
		active: !noOp,
		...(noOp ? { noOp } : {}),
		context,
		pick: kind => pickModelForTask(kind, context),
		providerFor: kind => {
			const model = pickModelForTask(kind, context).model;
			return model && model !== main.model ? { ...main, model } : main;
		}
	};
}

/**
 * The model of a one-shot task of a feature that uses the Default Model (ticket summaries, Quick Notes): the Fast model
 * of the Default Model's key when the app-wide switch is on. The key is the one executePrompt would use.
 */
export async function modelForDefaultModelTask(kind: ModelTaskKind, credentials: IAgentCredentialService, storage: IStorageService, model: IAgentModelReference): Promise<IModelPick> {
	let cred: IAgentCredential | undefined;
	try {
		const all = (await credentials.getCredentials()).filter(c => c.isEnabled !== false);
		cred = (model.credentialId ? all.find(c => c.id === model.credentialId) : undefined) ?? all.find(c => c.providerId === model.providerId);
	} catch {
		// the keys cannot be read: the model as it is (a summary never fails because of routing)
	}
	if (!cred) {
		return { model: model.modelId, tier: 'selected', routed: false, why: 'The key of this model was not found, so the model is used as it is.' };
	}
	return pickModelForTask(kind, pickContextFor(cred, model.modelId, isAutoModelOn(storage), credentials.getDefaultModel(), inputPriceReader(storage)));
}
