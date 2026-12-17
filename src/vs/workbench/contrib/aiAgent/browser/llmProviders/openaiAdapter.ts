/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { IRequestContext } from '../../../../../base/parts/request/common/request.js';
import { conversationTurns, IAgentImage, IAgentToolCall, IAgentToolOutcome, imageDataUrl, IMAGES_NOT_SUPPORTED_NOTICE, isImageRejection } from '../../common/agentLoop.js';
import { EFFORT_NOT_SUPPORTED_NOTICE, effortParamsFor, IEffortParams, isEffortRejection } from '../../common/agentEffort.js';
import { ICompactOlderToolResults, IShrinkableText, IShrinkReport } from '../../common/toolResultFit.js';
import { errorMessageFromBody, fitRequestBody, ILlmAdapter, ILlmAdapterOptions, IModelTurn, isHttpOk, ITurnContext, LlmHttpError, newCallId, readBody, toolCallFromText, SseParser } from './llmHttp.js';

/*
 * CI-140: OpenAI-protocol providers: openai, aliyun (Alibaba Cloud Model Studio), custom-openai and any other
 * OpenAI-compatible endpoint. Chat Completions (streamed) with the fallbacks Agent Central learned in real use (moved
 * here unchanged): a model that wants `reasoning_effort: "none"` with tools, a model that rejects the system role, a
 * model that only works on /v1/responses, and a model without tool calling. The Responses API path keeps the model's
 * reasoning items and sends them back with the tool results.
 */

export const OPENAI_DEFAULT_BASE_URL = 'https://api.openai.com/v1';

/** The base URL without a trailing /chat/completions, /responses or /completions. */
export function cleanOpenAiBase(baseUrl: string | undefined): string {
	return (baseUrl || OPENAI_DEFAULT_BASE_URL).replace(/\/chat\/completions\/?$/, '').replace(/\/responses\/?$/, '').replace(/\/completions\/?$/, '').replace(/\/$/, '');
}

interface IChatMessage {
	role: 'system' | 'user' | 'assistant' | 'tool';
	/** UI-145: the current user message with images is a list of parts (text + image_url). */
	content: string | object[];
	tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string } }[];
	tool_call_id?: string;
}

/** UI-145: Chat Completions content of a user message with images. */
function chatContent(text: string, images: readonly IAgentImage[]): string | object[] {
	return images.length ? [{ type: 'text', text }, ...images.map(i => ({ type: 'image_url', image_url: { url: imageDataUrl(i) } }))] : text;
}

/** UI-145: Responses API content of a user message with images. */
function responsesContent(text: string, images: readonly IAgentImage[]): string | object[] {
	return images.length ? [{ type: 'input_text', text }, ...images.map(i => ({ type: 'input_image', image_url: imageDataUrl(i) }))] : text;
}

function providerLabel(providerId: string): string {
	return providerId === 'aliyun' ? 'ALIBABA CLOUD MODEL STUDIO' : 'OPENAI API';
}

export class OpenAiResponsesAdapter implements ILlmAdapter {
	private readonly input: Record<string, unknown>[];
	/** CI-148: the earlier turns at the start of `input` (the current user message follows them). */
	private readonly historyCount: number;
	private disableTools = false;
	private effort: IEffortParams;
	private noticeSent = false;

	/** UI-145: the images of the current user message (emptied when the model refuses them). */
	private images: readonly IAgentImage[];
	private readonly current: Record<string, unknown>;
	private readonly currentText: string;

	constructor(private readonly options: ILlmAdapterOptions, effort?: IEffortParams, images?: readonly IAgentImage[]) {
		this.input = conversationTurns(options.history, options.userMessage).map(t => ({ role: t.role, content: t.text }));
		this.historyCount = this.input.length - 1;
		this.images = images ?? options.userImages ?? [];
		this.current = this.input[this.input.length - 1];
		this.currentText = String(this.current.content ?? '');
		this.current.content = responsesContent(this.currentText, this.images);
		this.effort = effort ?? effortParamsFor(options.provider.providerId, options.provider.model, options.effort);
	}

	fitInput(maxChars: number, compact?: ICompactOlderToolResults): IShrinkReport {
		const lastCall = this.input.reduce((last, item, i) => item.type === 'function_call' ? i : last, -1);
		const parts: IShrinkableText[] = [];
		this.input.forEach((item, i) => {
			if (i < this.historyCount && typeof item.content === 'string') {
				parts.push({ kind: 'history', get: () => String(item.content), set: t => { item.content = t; } });
			} else if (item.type === 'function_call_output') {
				parts.push({ kind: 'tool_result', latest: i > lastCall, get: () => String(item.output ?? ''), set: t => { item.output = t; } });
			}
		});
		return fitRequestBody(JSON.stringify(this.body()).length, parts, maxChars, this.images, compact);
	}

	private body(): object {
		const tools = this.options.tools.map(t => ({ type: 'function', name: t.name, description: t.description, parameters: t.inputSchema }));
		return {
			model: this.options.provider.model,
			...(this.options.systemPrompt ? { instructions: this.options.systemPrompt } : {}),
			input: this.input,
			tools: (!this.disableTools && tools.length > 0) ? tools : undefined,
			...(this.effort.responses ? { reasoning: this.effort.responses } : {})
		};
	}

	async runTurn(ctx: ITurnContext): Promise<IModelTurn> {
		const url = `${cleanOpenAiBase(this.options.provider.baseUrl)}/responses`;
		const headers = { 'Content-Type': 'application/json', 'Authorization': `Bearer ${this.options.provider.apiKey}` };
		const name = providerLabel(this.options.provider.providerId);
		const send = (callSite: string) => this.options.transport.request({ type: 'POST', url, headers, data: JSON.stringify(this.body()), callSite }, ctx.token);
		let resp = await send('aiAgent.openai.responses');
		for (let attempt = 0; attempt < 3 && !isHttpOk(resp); attempt++) {
			const err = errorMessageFromBody(resp.res.statusCode, await readBody(resp, ctx.token), name);
			const lower = err.toLowerCase();
			if (this.images.length && isImageRejection(resp.res.statusCode, err)) {
				// UI-145: the model takes no images: the message once more without them, with a visible notice
				this.images = [];
				this.current.content = this.currentText;
				ctx.onNotice(IMAGES_NOT_SUPPORTED_NOTICE);
				resp = await send('aiAgent.openai.responses.noImages');
			} else if (this.effort.responses && isEffortRejection(resp.res.statusCode, err)) {
				this.effort = { support: 'no' };
				this.noticeSent = true;
				ctx.onNotice(EFFORT_NOT_SUPPORTED_NOTICE);
				resp = await send('aiAgent.openai.responses.noEffort');
			} else if (!this.disableTools && (lower.includes('tool') || lower.includes('function'))) {
				this.disableTools = true;
				resp = await send('aiAgent.openai.responsesRetry');
			} else {
				throw new LlmHttpError(resp.res.statusCode, err);
			}
		}
		if (!isHttpOk(resp)) {
			throw new LlmHttpError(resp.res.statusCode, errorMessageFromBody(resp.res.statusCode, await readBody(resp, ctx.token), name));
		}
		if (this.effort.support === 'no' && this.options.effort !== 'default' && !this.noticeSent) {
			this.noticeSent = true;
			ctx.onNotice(EFFORT_NOT_SUPPORTED_NOTICE);
		}
		const raw = await readBody(resp, ctx.token);
		let parsed: { output?: Record<string, unknown>[]; output_text?: string; status?: string; incomplete_details?: { reason?: string }; usage?: { input_tokens?: number; output_tokens?: number } } | undefined;
		try {
			parsed = JSON.parse(raw);
		} catch {
			if (raw.trim()) {
				ctx.onText(raw);
			}
			return { text: raw, toolCalls: [] };
		}
		let text = '';
		const calls: IAgentToolCall[] = [];
		// CI-175: the reply was cut off at the output limit (tool arguments may end early)
		const cutOff = parsed?.status === 'incomplete' && parsed.incomplete_details?.reason === 'max_output_tokens';
		for (const item of Array.isArray(parsed?.output) ? parsed!.output! : []) {
			if (item.type === 'message' && Array.isArray(item.content)) {
				for (const c of item.content as { text?: string }[]) {
					if (typeof c.text === 'string' && c.text) {
						text += c.text;
						ctx.onText(c.text);
					}
				}
				this.input.push(item);
			} else if (item.type === 'reasoning') {
				for (const s of Array.isArray(item.summary) ? item.summary as { text?: string }[] : []) {
					if (s.text) {
						ctx.onThinking(s.text);
					}
				}
				// reasoning items go back with the tool results (stateless use of the Responses API)
				this.input.push(item);
			} else if (item.type === 'function_call') {
				const callId = String(item.call_id || item.id || newCallId());
				const { call, replay } = toolCallFromText(callId, String(item.name || ''), typeof item.arguments === 'string' ? item.arguments : '', cutOff);
				this.input.push({ type: 'function_call', call_id: callId, name: call.name, arguments: replay });
				calls.push(call);
			}
		}
		if (!text && typeof parsed?.output_text === 'string' && parsed.output_text) {
			text = parsed.output_text;
			ctx.onText(parsed.output_text);
		}
		const usage = parsed?.usage;
		return { text, toolCalls: calls, usage: usage ? { input: usage.input_tokens ?? 0, output: usage.output_tokens ?? 0 } : undefined };
	}

	addToolResults(results: readonly { readonly call: IAgentToolCall; readonly outcome: IAgentToolOutcome }[]): void {
		for (const r of results) {
			this.input.push({ type: 'function_call_output', call_id: r.call.id, output: r.outcome.text });
		}
	}

	addUserMessage(text: string): void {
		this.input.push({ role: 'user', content: text });
	}
}

export class OpenAiChatAdapter implements ILlmAdapter {
	private messages: IChatMessage[];
	/** CI-148: the earlier turns after the system message (the current user message follows them). */
	private readonly historyCount: number;
	private effort: IEffortParams;
	private noticeSent = false;
	private useReasoningEffortNone = false;
	private disableTools = false;
	private responses: OpenAiResponsesAdapter | undefined;
	/** UI-145: the images of the current user message (emptied when the model refuses them). */
	private images: readonly IAgentImage[];
	private current: IChatMessage;
	private readonly currentText: string;

	constructor(private readonly options: ILlmAdapterOptions) {
		this.messages = [{ role: 'system', content: options.systemPrompt }, ...conversationTurns(options.history, options.userMessage).map((t): IChatMessage => ({ role: t.role, content: t.text }))];
		this.historyCount = this.messages.length - 2;
		this.images = options.userImages ?? [];
		this.current = this.messages[this.messages.length - 1];
		this.currentText = String(this.current.content);
		this.current.content = chatContent(this.currentText, this.images);
		this.effort = effortParamsFor(options.provider.providerId, options.provider.model, options.effort);
	}

	fitInput(maxChars: number, compact?: ICompactOlderToolResults): IShrinkReport {
		if (this.responses) {
			return this.responses.fitInput(maxChars, compact);
		}
		// fallback B may have removed the system message (and joined it into the first user message)
		const offset = this.messages[0]?.role === 'system' ? 1 : 0;
		const lastAssistant = this.messages.reduce((last, m, i) => m.role === 'assistant' && i >= offset + this.historyCount ? i : last, -1);
		const parts: IShrinkableText[] = [];
		this.messages.forEach((m, i) => {
			if (i >= offset && i < offset + this.historyCount && !(offset === 0 && i === 0)) {
				parts.push({ kind: 'history', get: () => String(m.content), set: t => { m.content = t; } });
			} else if (m.role === 'tool') {
				parts.push({ kind: 'tool_result', latest: i > lastAssistant, get: () => String(m.content), set: t => { m.content = t; } });
			}
		});
		return fitRequestBody(JSON.stringify(this.body()).length, parts, maxChars, this.images, compact);
	}

	private body(): object {
		const tools = this.options.tools.map(t => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.inputSchema } }));
		return {
			model: this.options.provider.model,
			stream: true,
			messages: this.messages,
			tools: (!this.disableTools && tools.length > 0) ? tools : undefined,
			...(this.effort.chat && !this.useReasoningEffortNone ? this.effort.chat : {}),
			...(this.useReasoningEffortNone ? { reasoning_effort: 'none' } : {})
		};
	}

	async runTurn(ctx: ITurnContext): Promise<IModelTurn> {
		if (this.responses) {
			return this.responses.runTurn(ctx);
		}
		if (this.effort.support === 'no' && this.options.effort !== 'default' && !this.noticeSent) {
			this.noticeSent = true;
			ctx.onNotice(EFFORT_NOT_SUPPORTED_NOTICE);
		}
		const url = `${cleanOpenAiBase(this.options.provider.baseUrl)}/chat/completions`;
		const headers = { 'Content-Type': 'application/json', 'Authorization': `Bearer ${this.options.provider.apiKey}` };
		const name = providerLabel(this.options.provider.providerId);
		const send = (callSite: string) => this.options.transport.request({ type: 'POST', url, headers, data: JSON.stringify(this.body()), callSite }, ctx.token);

		let response: IRequestContext = await send('aiAgent.openai.chat');
		if (!isHttpOk(response)) {
			let errMsg = errorMessageFromBody(response.res.statusCode, await readBody(response, ctx.token), name);
			const retry = async (callSite: string) => {
				response = await send(callSite);
				if (!isHttpOk(response)) {
					errMsg = errorMessageFromBody(response.res.statusCode, await readBody(response, ctx.token), name);
				}
			};
			// UI-145: the model takes no images: the message once more without them, with a visible notice
			if (this.images.length && isImageRejection(response.res.statusCode, errMsg)) {
				this.images = [];
				this.current.content = this.currentText;
				ctx.onNotice(IMAGES_NOT_SUPPORTED_NOTICE);
				await retry('aiAgent.openai.chat.noImages');
			}
			// The reasoning strength of this run is not accepted: once more without it, with a visible notice
			if (this.effort.chat && isEffortRejection(response.res.statusCode, errMsg)) {
				this.effort = { support: 'no' };
				this.noticeSent = true;
				ctx.onNotice(EFFORT_NOT_SUPPORTED_NOTICE);
				await retry('aiAgent.openai.chat.noEffort');
			}
			// Fallback A: newer OpenAI reasoning models disallow function tools with the default reasoning_effort in /v1/chat/completions
			if (!isHttpOk(response) && errMsg.toLowerCase().includes('reasoning_effort') && !this.useReasoningEffortNone) {
				this.useReasoningEffortNone = true;
				await retry('aiAgent.openai.chat.reasoningNone');
			}
			// Fallback B: the system role is rejected by some reasoning models (e.g. o1-mini / o1-preview)
			if (!isHttpOk(response)) {
				const lower = errMsg.toLowerCase();
				if ((lower.includes('\'system\'') || (lower.includes('role') && lower.includes('messages[0]'))) && this.messages[0]?.role === 'system') {
					const sysText = String(this.messages[0].content);
					this.messages = this.messages.slice(1);
					const first = this.messages[0];
					if (first?.role === 'user') {
						// UI-145: the first user message may be the current one with images (a list of parts)
						first.content = Array.isArray(first.content)
							? [{ type: 'text', text: `${sysText}\n\n${this.currentText}` }, ...first.content.slice(1)]
							: `${sysText}\n\n${first.content}`;
					}
					await retry('aiAgent.openai.chat.noSystemRole');
				}
			}
			// Fallback C: the model needs the /v1/responses endpoint (e.g. gpt-5-pro, o1-pro, codex)
			if (!isHttpOk(response)) {
				const lower = errMsg.toLowerCase();
				if (lower.includes('/v1/responses') || lower.includes('v1/responses') || lower.includes('responses endpoint')) {
					this.responses = new OpenAiResponsesAdapter(this.options, this.effort, this.images);
					return this.responses.runTurn(ctx);
				}
			}
			// Fallback D: the model has no function calling
			if (!isHttpOk(response)) {
				const lower = errMsg.toLowerCase();
				if (!this.disableTools && (lower.includes('tools is not supported') || lower.includes('does not support tools') || lower.includes('function calling is not supported') || lower.includes('tools are not supported'))) {
					this.disableTools = true;
					await retry('aiAgent.openai.chat.noTools');
				}
			}
			if (!isHttpOk(response)) {
				throw new LlmHttpError(response.res.statusCode, errMsg);
			}
		}

		const toolCallsMap = new Map<number, { id: string; name: string; arguments: string }>();
		let text = '';
		let usage: { input: number; output: number } | undefined;
		// CI-175: "length": the reply was cut off at the output limit (tool arguments may end early)
		let cutOff = false;
		const parser = new SseParser(json => {
			const choice = (json.choices as { finish_reason?: string | null; delta?: { content?: string; reasoning_content?: string; tool_calls?: { index?: number; id?: string; function?: { name?: string; arguments?: string } }[] } }[] | undefined)?.[0];
			const delta = choice?.delta;
			if (choice?.finish_reason === 'length') {
				cutOff = true;
			}
			if (delta?.reasoning_content) {
				ctx.onThinking(delta.reasoning_content);
			}
			if (delta?.content) {
				text += delta.content;
				ctx.onText(delta.content);
			}
			for (const tc of delta?.tool_calls ?? []) {
				const idx = tc.index ?? 0;
				const entry = toolCallsMap.get(idx) || { id: '', name: '', arguments: '' };
				if (tc.id) { entry.id = tc.id; }
				if (tc.function?.name) { entry.name += tc.function.name; }
				if (tc.function?.arguments) { entry.arguments += tc.function.arguments; }
				toolCallsMap.set(idx, entry);
			}
			const u = json.usage as { prompt_tokens?: number; completion_tokens?: number } | undefined;
			if (u && (u.prompt_tokens || u.completion_tokens)) {
				usage = { input: u.prompt_tokens ?? 0, output: u.completion_tokens ?? 0 };
			}
		});
		await readBody(response, ctx.token, chunk => parser.push(chunk));
		parser.end();

		// CI-175: arguments that are not valid JSON are kept in the call (not run) and replayed as {} (never resent)
		const parsedCalls = Array.from(toolCallsMap.values()).map(tc => toolCallFromText(tc.id || newCallId(), tc.name, tc.arguments, cutOff));
		const toolCalls = parsedCalls.map(({ call, replay }) => ({
			id: call.id,
			type: 'function' as const,
			function: { name: call.name, arguments: replay }
		}));
		if (toolCalls.length > 0) {
			this.messages.push({ role: 'assistant', content: text || '', tool_calls: toolCalls });
		} else if (text) {
			this.messages.push({ role: 'assistant', content: text });
		}
		return {
			text,
			toolCalls: parsedCalls.map(p => p.call),
			usage
		};
	}

	addToolResults(results: readonly { readonly call: IAgentToolCall; readonly outcome: IAgentToolOutcome }[]): void {
		if (this.responses) {
			this.responses.addToolResults(results);
			return;
		}
		for (const r of results) {
			this.messages.push({ role: 'tool', tool_call_id: r.call.id, content: r.outcome.text });
		}
	}

	addUserMessage(text: string): void {
		if (this.responses) {
			this.responses.addUserMessage(text);
			return;
		}
		this.messages.push({ role: 'user', content: text });
	}
}
