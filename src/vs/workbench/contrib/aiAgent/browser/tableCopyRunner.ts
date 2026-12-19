/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { IAgentCredentialService } from '../../agentsManager/common/agentsManager.js';
import { IAiJudgeStore, readJudgeVerdict, writeJudgeVerdict } from '../common/aiJudgeCache.js';
import { parseTableCopyVerdict, TABLE_COPY_CHECK, TABLE_COPY_SYSTEM_PROMPT, tableCopyKey, tableCopyRequest } from '../common/tableCopyCheck.js';
import { createLlmAdapter } from './agentLoopEngine.js';
import { agentRoutingFor } from './agentModelRouting.js';
import { resolveAgentModel } from './aiAgentModel.js';
import { ILlmTransport } from './llmProviders/llmHttp.js';

/*
 * CI-196 (ANYAG-0856): runs the table copy check of an AI Prompt card (one short call, no tools) on a model of the card's
 * key that is never stronger than the card's model ("prompt.tableCopy", fast tier). Cached by the prompt text (memory and
 * the account storage). Undefined when it could not be judged: the card then asks its model as usual.
 */

export interface ITableCopyDeps {
	readonly credentials: IAgentCredentialService;
	readonly transport: ILlmTransport;
	readonly priceOf?: (model: string) => number | undefined;
	readonly store?: IAiJudgeStore;
	/** The app-wide "Choose the model automatically by task" switch (default on). */
	readonly auto?: boolean;
}

export interface ITableCopyJudged {
	readonly copy: boolean;
	readonly reason: string;
	readonly model: string;
	/** True: the verdict came from the cache (no call now). */
	readonly cached: boolean;
}

export async function judgeTableCopy(deps: ITableCopyDeps, card: { readonly prompt: string; readonly table: string; readonly columns: readonly string[]; readonly credentialId?: string; readonly providerId?: string; readonly modelId?: string }, token: CancellationToken = CancellationToken.None): Promise<ITableCopyJudged | undefined> {
	if (!card.prompt.trim()) {
		return undefined;
	}
	const key = tableCopyKey(card.prompt, card.table);
	const saved = readJudgeVerdict(TABLE_COPY_CHECK, key, deps.store);
	if (saved) {
		try {
			const v = JSON.parse(saved) as { copy: boolean; reason: string; model: string };
			if (typeof v.copy === 'boolean') {
				return { copy: v.copy, reason: String(v.reason ?? ''), model: String(v.model ?? ''), cached: true };
			}
		} catch {
			// judged again below
		}
	}
	try {
		const model = await resolveAgentModel(deps.credentials, { credentialId: card.credentialId, providerId: card.providerId, modelId: card.modelId });
		const provider = agentRoutingFor(model.provider, model.credential, deps.auto ?? true, deps.credentials.getDefaultModel(), deps.priceOf).providerFor('prompt.tableCopy');
		const adapter = createLlmAdapter({ transport: deps.transport, provider, systemPrompt: TABLE_COPY_SYSTEM_PROMPT, userMessage: tableCopyRequest(card.prompt, card.table, card.columns), tools: [], effort: 'default' });
		const turn = await adapter.runTurn({ token, onText: () => { }, onThinking: () => { }, onNotice: () => { } });
		const v = parseTableCopyVerdict(turn.text);
		if (typeof v === 'string') {
			return undefined;
		}
		writeJudgeVerdict(TABLE_COPY_CHECK, key, JSON.stringify({ copy: v.copy, reason: v.reason, model: provider.model }), deps.store);
		return { ...v, model: provider.model, cached: false };
	} catch {
		// no key, network ...: not judged; the card asks its model as usual
		return undefined;
	}
}
