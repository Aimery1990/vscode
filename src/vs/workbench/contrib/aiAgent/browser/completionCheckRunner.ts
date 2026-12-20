/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { IAgentLoopProvider, IAgentUsage, redactSecret } from '../common/agentLoop.js';
import { COMPLETION_CHECK_SYSTEM_PROMPT, completionCheckRequest, ICompletionVerdict, parseCompletionVerdict } from '../common/completionCheck.js';
import { createLlmAdapter } from './agentLoopEngine.js';
import { ILlmTransport } from './llmProviders/llmHttp.js';

/*
 * CI-196 (ANYAG-0856): one completion check call (no tools). Never throws: a failed call or a reply that is not the JSON
 * verdict comes back as `error` (the caller skips the check with a notice).
 */

export interface ICompletionCheckRun {
	readonly verdict?: ICompletionVerdict;
	readonly error?: string;
	readonly model: string;
	readonly usage?: IAgentUsage;
	readonly durationMs: number;
	/** The request text sent (for the step's Copy). */
	readonly request: string;
}

export async function runCompletionCheck(transport: ILlmTransport, provider: IAgentLoopProvider, input: { readonly goal: string; readonly rules?: string; readonly answer: string; readonly did: string }, token: CancellationToken): Promise<ICompletionCheckRun> {
	const started = Date.now();
	const request = completionCheckRequest(input);
	const model = provider.model;
	try {
		const adapter = createLlmAdapter({ transport, provider, systemPrompt: COMPLETION_CHECK_SYSTEM_PROMPT, userMessage: request, tools: [], effort: 'default' });
		const turn = await adapter.runTurn({ token, onText: () => { }, onThinking: () => { }, onNotice: () => { } });
		const usage: IAgentUsage = turn.usage
			? { input: turn.usage.input, output: turn.usage.output, ...(turn.usage.cached ? { cached: turn.usage.cached } : {}) }
			: { input: Math.ceil((COMPLETION_CHECK_SYSTEM_PROMPT.length + request.length) / 4), output: Math.ceil((turn.text || '').length / 4), estimated: true };
		const parsed = parseCompletionVerdict(turn.text);
		if (typeof parsed === 'string') {
			return { error: `The check's reply could not be read: ${parsed}. Reply: ${(turn.text || '').slice(0, 300)}`, model, usage, durationMs: Date.now() - started, request };
		}
		return { verdict: parsed, model, usage, durationMs: Date.now() - started, request };
	} catch (err) {
		return { error: redactSecret(err instanceof Error ? err.message : String(err), provider.apiKey), model, durationMs: Date.now() - started, request };
	}
}
