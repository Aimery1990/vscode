/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { IAgentLoopProvider } from '../common/agentLoop.js';
import { ILlmTransport, isHttpOk, readBody } from './llmProviders/llmHttp.js';
import { cleanOpenAiBase } from './llmProviders/openaiAdapter.js';

/*
 * CI-247: how much a model on the user's own server can read. Its model list says it (vLLM and SGLang: max_model_len;
 * LM Studio: loaded_context_length / max_context_length; llama.cpp: meta.n_ctx; others: context_length or
 * context_window). A server that does not say it (Ollama, which silently drops what does not fit) is unknown, and the
 * run keeps the limits every model has.
 */

const TIMEOUT_MS = 5000;

function positive(v: unknown): number | undefined {
	return typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : undefined;
}

/** The context size (tokens) of `model` in the reply of GET <base>/models; undefined when it is not in it. */
export function contextTokensIn(body: string, model: string): number | undefined {
	let list: unknown;
	try {
		list = (JSON.parse(body) as { data?: unknown } | null)?.data;
	} catch {
		return undefined;
	}
	const entry = Array.isArray(list) ? (list as (Record<string, unknown> | null)[]).find(m => m?.id === model) : undefined;
	if (!entry) {
		return undefined;
	}
	// what the server was started with comes before what the model could do
	const meta = entry.meta && typeof entry.meta === 'object' ? entry.meta as Record<string, unknown> : {};
	return positive(entry.max_model_len) ?? positive(entry.loaded_context_length) ?? positive(meta.n_ctx) ?? positive(entry.context_length) ?? positive(entry.context_window) ?? positive(entry.max_context_length);
}

/** Asks an OpenAI-compatible server for the context size of the run's model. Never throws; undefined: unknown. */
export async function serverContextTokens(transport: ILlmTransport, provider: IAgentLoopProvider, token: CancellationToken): Promise<number | undefined> {
	if (!provider.baseUrl || provider.providerId === 'anthropic' || provider.providerId === 'gemini') {
		return undefined;
	}
	const cts = new CancellationTokenSource(token);
	const timer = setTimeout(() => cts.cancel(), TIMEOUT_MS);
	try {
		const response = await transport.request({ type: 'GET', url: `${cleanOpenAiBase(provider.baseUrl)}/models`, headers: { 'Authorization': `Bearer ${provider.apiKey}` }, timeout: TIMEOUT_MS, callSite: 'aiAgent.modelContext' }, cts.token);
		return isHttpOk(response) ? contextTokensIn(await readBody(response, cts.token), provider.model) : undefined;
	} catch {
		return undefined;
	} finally {
		clearTimeout(timer);
		cts.dispose();
	}
}
