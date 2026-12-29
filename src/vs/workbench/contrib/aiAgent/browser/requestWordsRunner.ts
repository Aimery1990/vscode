/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { IDisposable } from '../../../../base/common/lifecycle.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { IAgentLoopProvider, IAgentUsage } from '../common/agentLoop.js';
import { cleanRequestWords, IRequestWordsInput, REQUEST_WORDS_SYSTEM_PROMPT, REQUEST_WORDS_TIMEOUT_MS, requestWordsMessage, wordsNameTheList } from '../common/requestWords.js';
import { countsDown } from '../common/permissionRequest.js';
import { createLlmAdapter } from './agentLoopEngine.js';
import { ILlmTransport, paidFor } from './llmProviders/llmHttp.js';
import { permissionRequests } from './permissionRequests.js';

/*
 * UI-210: asks the run's key for the AI's sentence of a waiting request (common/requestWords.ts) and puts it into every
 * view of it. The request waits for nothing here: no answer in time, an error or an unfit sentence leave AnyAgent's own
 * title. Ends when the request is answered.
 */

export interface IRequestWordsRun {
	/** The provider with the model for it (routing: 'agent.requestWords'). */
	readonly provider: IAgentLoopProvider;
	readonly usage: IAgentUsage;
}

export async function fillRequestWords(transport: ILlmTransport, provider: IAgentLoopProvider, input: IRequestWordsInput, token: CancellationToken, timeoutMs = REQUEST_WORDS_TIMEOUT_MS): Promise<IRequestWordsRun | undefined> {
	const id = input.request.id;
	if (countsDown(input.request) && !input.request.autoAnswerMs) {
		return undefined; // (never shown)
	}
	const cts = new CancellationTokenSource(token);
	const timer = mainWindow.setTimeout(() => cts.cancel(), timeoutMs);
	const answered = permissionRequests.onDidChange(r => { if (r.id === id && !permissionRequests.isWaiting(id)) { cts.cancel(); } });
	let over: IDisposable | undefined;
	const userMessage = requestWordsMessage(input);
	try {
		const adapter = createLlmAdapter({ transport, provider, systemPrompt: REQUEST_WORDS_SYSTEM_PROMPT, userMessage, tools: [], effort: 'off' });
		const late = new Promise<undefined>(resolve => { over = cts.token.onCancellationRequested(() => resolve(undefined)); });
		const turn = await Promise.race([adapter.runTurn({ token: cts.token, onText: () => { }, onThinking: () => { }, onNotice: () => { } }), late]);
		const sent = Math.ceil((REQUEST_WORDS_SYSTEM_PROMPT.length + userMessage.length) / 4);
		if (!turn) {
			// (it was sent: its input counts)
			return { provider, usage: { input: sent, output: 0, estimated: true } };
		}
		const words = cleanRequestWords(turn.text);
		// (a sentence that names nothing of the list below it leaves AnyAgent's own title)
		if (words && wordsNameTheList(words, input.request)) {
			permissionRequests.setAiWords(id, words);
		}
		return {
			provider, usage: turn.usage
				? { input: turn.usage.input, output: turn.usage.output, ...(turn.usage.cached ? { cached: turn.usage.cached } : {}) }
				: { input: sent, output: Math.ceil((turn.text || '').length / 4), estimated: true }
		};
	} catch (err) {
		const usage = paidFor(err);
		return usage ? { provider, usage } : undefined;
	} finally {
		mainWindow.clearTimeout(timer);
		answered.dispose();
		over?.dispose();
		cts.dispose();
	}
}
