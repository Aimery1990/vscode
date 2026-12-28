/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { AnthropicAdapter } from './anthropicAdapter.js';
import { GeminiAdapter } from './geminiAdapter.js';
import { ILlmAdapter, ILlmAdapterOptions } from './llmHttp.js';
import { OpenAiChatAdapter } from './openaiAdapter.js';

/** The adapter of a provider (any other endpoint is called with the OpenAI protocol). */
export function createLlmAdapter(options: ILlmAdapterOptions): ILlmAdapter {
	switch (options.provider.providerId) {
		case 'anthropic': return new AnthropicAdapter(options);
		case 'gemini': return new GeminiAdapter(options);
		default: return new OpenAiChatAdapter(options);
	}
}
