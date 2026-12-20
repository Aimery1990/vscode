/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { IAgentCredentialService } from '../../agentsManager/common/agentsManager.js';
import { AI_AGENT_PERMISSION_IDS, AiAgentPermissionId, normalizePermissions, DEFAULT_AI_AGENT_PERMISSIONS } from '../common/aiAgentToolGroups.js';
import { cachedPermissionHint, IPermissionHint, parsePermissionHint, PERMISSION_HINT_SYSTEM_PROMPT, permissionHintKey, permissionHintRequest, storePermissionHint } from '../common/permissionHint.js';
import { createLlmAdapter } from './agentLoopEngine.js';
import { IAiJudgeStore } from '../common/aiJudgeCache.js';
import { storageJudgeStore } from './aiJudgeStore.js';
import { agentRoutingFor, inputPriceReader } from './agentModelRouting.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IMainProcessService } from '../../../../platform/ipc/common/mainProcessService.js';
import { IRequestService } from '../../../../platform/request/common/request.js';
import { RequestChannelClient } from '../../../../platform/request/common/requestIpc.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { resolveAgentModel } from './aiAgentModel.js';
import { ILlmTransport } from './llmProviders/llmHttp.js';

/*
 * CI-196 (ANYAG-0856): runs the permission hint check of an AI Agent card (one short call, no tools) on a model of the
 * card's key that is never stronger than the card's model (model routing, task "agent.permissionHint"). Cached by the
 * text; a failed check gives no hint (it never blocks anything).
 */

export interface IPermissionHintCard {
	readonly goal: string;
	readonly rules: string;
	/** agentTools as stored (undefined: the default permissions). */
	readonly tools: unknown;
	readonly credentialId?: string;
	readonly providerId?: string;
	readonly modelId?: string;
	/** The card's "Choose the model automatically by task" switch. */
	readonly auto: boolean;
}

export interface IPermissionHintDeps {
	readonly credentials: IAgentCredentialService;
	readonly transport: ILlmTransport;
	readonly priceOf?: (model: string) => number | undefined;
	/** CI-196: where verdicts are saved (the account storage); undefined: memory only. */
	readonly store?: IAiJudgeStore;
}

/** The permissions a card does not have (what the check may name). */
export function untickedPermissions(tools: unknown): AiAgentPermissionId[] {
	const ticked = tools === undefined || tools === null ? [...DEFAULT_AI_AGENT_PERMISSIONS] : normalizePermissions(tools);
	return AI_AGENT_PERMISSION_IDS.filter(id => !ticked.includes(id) && !(id === 'templates.create' && ticked.includes('templates.change')));
}

/** The cached hint of a card (undefined: not checked yet for this text). */
export function cachedHintFor(card: Pick<IPermissionHintCard, 'goal' | 'rules' | 'tools'>, store?: IAiJudgeStore): IPermissionHint | undefined {
	return card.goal.trim() ? cachedPermissionHint(permissionHintKey(card.goal, card.rules, untickedPermissions(card.tools)), store) : undefined;
}

const inflight = new Map<string, Promise<IPermissionHint | undefined>>();

/** Checks a card (or gives the cached result). Never throws; undefined when there is nothing to check or the check failed. */
export function checkPermissionHint(deps: IPermissionHintDeps, card: IPermissionHintCard, token: CancellationToken = CancellationToken.None): Promise<IPermissionHint | undefined> {
	const unticked = untickedPermissions(card.tools);
	if (!card.goal.trim() || unticked.length === 0) {
		return Promise.resolve(undefined);
	}
	const key = permissionHintKey(card.goal, card.rules, unticked);
	const hit = cachedPermissionHint(key, deps.store);
	if (hit) {
		return Promise.resolve(hit);
	}
	const running = inflight.get(key);
	if (running) {
		return running;
	}
	const p = (async (): Promise<IPermissionHint | undefined> => {
		try {
			const model = await resolveAgentModel(deps.credentials, { credentialId: card.credentialId, providerId: card.providerId, modelId: card.modelId });
			const provider = agentRoutingFor(model.provider, model.credential, card.auto, deps.credentials.getDefaultModel(), deps.priceOf).providerFor('agent.permissionHint');
			const adapter = createLlmAdapter({ transport: deps.transport, provider, systemPrompt: PERMISSION_HINT_SYSTEM_PROMPT, userMessage: permissionHintRequest(card.goal, card.rules, unticked), tools: [], effort: 'default' });
			const turn = await adapter.runTurn({ token, onText: () => { }, onThinking: () => { }, onNotice: () => { } });
			const parsed = parsePermissionHint(turn.text, unticked);
			if (typeof parsed === 'string') {
				// a reply that is not the JSON hint: no hint this time (it never blocks anything)
				return undefined;
			}
			const hint: IPermissionHint = { needs: parsed.needs, reason: parsed.reason, model: provider.model };
			storePermissionHint(key, hint, deps.store);
			return hint;
		} catch {
			// the check failed (no key, network ...): no hint this time
			return undefined;
		} finally {
			inflight.delete(key);
		}
	})();
	inflight.set(key, p);
	return p;
}

/** CI-196: the form host of the permission hint (Settings of an AI Agent card on a ticket, in a template or a node). */
export function permissionHintHost(instantiationService: IInstantiationService): { cached(card: IPermissionHintCard): IPermissionHint | undefined; check(card: IPermissionHintCard): Promise<IPermissionHint | undefined> } {
	const deps = instantiationService.invokeFunction((accessor): IPermissionHintDeps => {
		let transport: ILlmTransport;
		try {
			transport = new RequestChannelClient(accessor.get(IMainProcessService).getChannel('request'));
		} catch {
			transport = accessor.get(IRequestService);
		}
		const storage = accessor.get(IStorageService);
		return { credentials: accessor.get(IAgentCredentialService), transport, priceOf: inputPriceReader(storage), store: storageJudgeStore(storage) };
	});
	return { cached: card => cachedHintFor(card, deps.store), check: card => checkPermissionHint(deps, card) };
}
