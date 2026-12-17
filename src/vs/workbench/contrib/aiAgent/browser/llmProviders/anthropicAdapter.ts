/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { conversationTurns, IAgentImage, IAgentToolCall, IAgentToolOutcome, IMAGES_NOT_SUPPORTED_NOTICE, isImageRejection } from '../../common/agentLoop.js';
import { EFFORT_NOT_SUPPORTED_NOTICE, effortParamsFor, IEffortParams, isEffortRejection } from '../../common/agentEffort.js';
import { ICompactOlderToolResults, IShrinkableText, IShrinkReport } from '../../common/toolResultFit.js';
import { fitRequestBody, ILlmAdapter, ILlmAdapterOptions, IModelTurn, ITurnContext, LlmHttpError, newCallId, postJson, readBody, SseParser, toolCallFromText } from './llmHttp.js';

/*
 * CI-140: Anthropic Messages API (streamed). The model's content blocks are kept exactly as they came, thinking and
 * redacted_thinking blocks included (with their signatures), and sent back unchanged in the next request: newer models
 * always think, and a tool turn without its thinking blocks is rejected.
 */

export const ANTHROPIC_MESSAGES_URL = 'https://api.anthropic.com/v1/messages';
export const ANTHROPIC_VERSION = '2023-06-01';
const DEFAULT_MAX_TOKENS = 16384;

interface IBlock { type: string;[key: string]: unknown }

export class AnthropicAdapter implements ILlmAdapter {
	private readonly messages: { role: 'user' | 'assistant'; content: string | IBlock[] }[];
	/** CI-148: the earlier turns at the start of `messages` (the current user message follows them). */
	private readonly historyCount: number;
	private effort: IEffortParams;
	private noticeSent = false;
	/** UI-145: the images of the current user message (emptied when the model refuses them). */
	private images: readonly IAgentImage[];
	private readonly current: { role: 'user' | 'assistant'; content: string | IBlock[] };
	private readonly currentText: string;

	constructor(private readonly options: ILlmAdapterOptions) {
		this.messages = conversationTurns(options.history, options.userMessage).map(t => ({ role: t.role, content: t.text }));
		this.historyCount = this.messages.length - 1;
		this.images = options.userImages ?? [];
		this.current = this.messages[this.messages.length - 1];
		this.currentText = String(this.current.content);
		if (this.images.length) {
			this.current.content = [...this.images.map(i => ({ type: 'image', source: { type: 'base64', media_type: i.mimeType, data: i.base64 } })), { type: 'text', text: this.currentText }];
		}
		this.effort = effortParamsFor('anthropic', options.provider.model, options.effort);
	}

	fitInput(maxChars: number, compact?: ICompactOlderToolResults): IShrinkReport {
		const lastAssistant = this.messages.reduce((last, m, i) => m.role === 'assistant' && i >= this.historyCount ? i : last, -1);
		const parts: IShrinkableText[] = [];
		this.messages.forEach((m, i) => {
			if (i < this.historyCount) {
				parts.push({ kind: 'history', get: () => String(m.content), set: t => { m.content = t; } });
			} else if (Array.isArray(m.content)) {
				for (const block of m.content) {
					if (block.type === 'tool_result' && typeof block.content === 'string') {
						parts.push({ kind: 'tool_result', latest: i > lastAssistant, get: () => String(block.content), set: t => { block.content = t; } });
					}
				}
			}
		});
		return fitRequestBody(JSON.stringify(this.body()).length, parts, maxChars, this.images, compact);
	}

	private body(): object {
		const thinking = this.effort.anthropic;
		return {
			model: this.options.provider.model,
			max_tokens: Math.max(DEFAULT_MAX_TOKENS, thinking?.minMaxTokens ?? 0),
			stream: true,
			system: this.options.systemPrompt,
			messages: this.messages,
			...(this.options.tools.length > 0 ? { tools: this.options.tools.map(t => ({ name: t.name, description: t.description, input_schema: t.inputSchema })) } : {}),
			...(thinking ? { thinking: thinking.thinking } : {}),
			...(thinking?.output_config ? { output_config: thinking.output_config } : {})
		};
	}

	async runTurn(ctx: ITurnContext): Promise<IModelTurn> {
		if (this.effort.support === 'no' && !this.noticeSent) {
			this.noticeSent = true;
			ctx.onNotice(EFFORT_NOT_SUPPORTED_NOTICE);
		}
		const headers = { 'Content-Type': 'application/json', 'x-api-key': this.options.provider.apiKey, 'anthropic-version': ANTHROPIC_VERSION };
		let response;
		try {
			response = await postJson(this.options.transport, ANTHROPIC_MESSAGES_URL, headers, this.body(), ctx.token, 'ANTHROPIC API', 'aiAgent.anthropic');
		} catch (err) {
			if (err instanceof LlmHttpError && this.images.length && isImageRejection(err.status, err.message)) {
				// UI-145: the model takes no images: the message once more without them, with a visible notice
				this.images = [];
				this.current.content = this.currentText;
				ctx.onNotice(IMAGES_NOT_SUPPORTED_NOTICE);
				response = await postJson(this.options.transport, ANTHROPIC_MESSAGES_URL, headers, this.body(), ctx.token, 'ANTHROPIC API', 'aiAgent.anthropic.noImages');
			} else if (err instanceof LlmHttpError && this.effort.anthropic && isEffortRejection(err.status, err.message)) {
				this.effort = { support: 'no' };
				this.noticeSent = true;
				ctx.onNotice(EFFORT_NOT_SUPPORTED_NOTICE);
				response = await postJson(this.options.transport, ANTHROPIC_MESSAGES_URL, headers, this.body(), ctx.token, 'ANTHROPIC API', 'aiAgent.anthropic.noThinking');
			} else {
				throw err;
			}
		}

		const blocks: IBlock[] = [];
		let current: IBlock | undefined;
		let partialJson = '';
		let text = '';
		let input = 0;
		let output = 0;
		let streamError: string | undefined;
		// CI-175: the argument text of each tool_use block (parsed after the stream, when the stop reason is known)
		const partialJsonOf = new Map<IBlock, string>();
		let cutOff = false;
		const parser = new SseParser(json => {
			const type = json.type;
			if (type === 'message_start') {
				const usage = (json.message as { usage?: { input_tokens?: number; output_tokens?: number } } | undefined)?.usage;
				input = usage?.input_tokens ?? input;
				output = usage?.output_tokens ?? output;
			} else if (type === 'content_block_start') {
				const block = { ...(json.content_block as IBlock) };
				if (block.type === 'tool_use') {
					block.input = {};
					partialJson = '';
				} else if (block.type === 'text') {
					block.text = String(block.text ?? '');
				} else if (block.type === 'thinking') {
					block.thinking = String(block.thinking ?? '');
					block.signature = String(block.signature ?? '');
				}
				current = block;
			} else if (type === 'content_block_delta' && current) {
				const delta = json.delta as { type?: string; text?: string; partial_json?: string; thinking?: string; signature?: string } | undefined;
				if (delta?.type === 'text_delta' && delta.text) {
					current.text = String(current.text ?? '') + delta.text;
					text += delta.text;
					ctx.onText(delta.text);
				} else if (delta?.type === 'input_json_delta' && delta.partial_json) {
					partialJson += delta.partial_json;
				} else if (delta?.type === 'thinking_delta' && delta.thinking) {
					current.thinking = String(current.thinking ?? '') + delta.thinking;
					ctx.onThinking(delta.thinking);
				} else if (delta?.type === 'signature_delta' && delta.signature) {
					current.signature = String(current.signature ?? '') + delta.signature;
				}
			} else if (type === 'content_block_stop' && current) {
				if (current.type === 'tool_use') {
					partialJsonOf.set(current, partialJson);
					current.input = {};
				}
				blocks.push(current);
				current = undefined;
			} else if (type === 'message_delta') {
				if ((json.delta as { stop_reason?: string } | undefined)?.stop_reason === 'max_tokens') {
					cutOff = true;
				}
				const usage = json.usage as { output_tokens?: number; input_tokens?: number } | undefined;
				output = usage?.output_tokens ?? output;
				if (usage?.input_tokens) {
					input = usage.input_tokens;
				}
			} else if (type === 'error') {
				const e = json.error as { message?: string } | undefined;
				streamError = e?.message || 'stream error';
			}
		});
		await readBody(response, ctx.token, chunk => parser.push(chunk));
		parser.end();
		if (streamError) {
			throw new LlmHttpError(undefined, `Error from ANTHROPIC API: ${streamError}`);
		}
		// CI-175: arguments that are not valid JSON are kept in the call (not run); the block is replayed with {}
		const toolCalls: IAgentToolCall[] = blocks.filter(b => b.type === 'tool_use').map(b => {
			const { call } = toolCallFromText(String(b.id || newCallId('toolu')), String(b.name || ''), partialJsonOf.get(b), cutOff);
			b.input = call.args;
			return call;
		});
		if (blocks.length > 0) {
			// every block exactly as the model sent it (thinking / redacted_thinking with their signatures)
			this.messages.push({ role: 'assistant', content: blocks });
		}
		return { text, toolCalls, usage: input || output ? { input, output } : undefined };
	}

	addToolResults(results: readonly { readonly call: IAgentToolCall; readonly outcome: IAgentToolOutcome }[]): void {
		this.messages.push({
			role: 'user',
			content: results.map(r => ({ type: 'tool_result', tool_use_id: r.call.id, content: r.outcome.text, ...(r.outcome.isError || r.outcome.blocked ? { is_error: true } : {}) }))
		});
	}

	addUserMessage(text: string): void {
		// CI-165: after tool results with no assistant reply in between (an empty reply), the text joins that user turn
		const last = this.messages[this.messages.length - 1];
		if (last && last.role === 'user' && Array.isArray(last.content)) {
			last.content = [...last.content, { type: 'text', text }];
			return;
		}
		this.messages.push({ role: 'user', content: text });
	}
}
