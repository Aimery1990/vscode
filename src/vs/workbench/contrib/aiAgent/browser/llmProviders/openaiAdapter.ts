/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { IRequestContext } from '../../../../../base/parts/request/common/request.js';
import { conversationTurns, IAgentImage, IAgentLoopTool, IAgentToolCall, IAgentToolOutcome, imageDataUrl, IMAGES_NOT_SUPPORTED_NOTICE, isImageRejection } from '../../common/agentLoop.js';
import { ThinkingSession } from '../../common/agentEffort.js';
import { isToolConflictText } from '../../common/thinkingLevels.js';
import { IShrinkableText, IShrinkReport, sentLength } from '../../common/toolResultFit.js';
import { aliyunExplicitCacheModel, CACHE_CONTROL, toolLabel } from '../../common/agentLongRun.js';
import { ReplyEnd } from '../../common/replyEnd.js';
import { errorInReply, errorMessageFromBody, fitRequestBody, ILlmAdapter, ILlmAdapterOptions, IModelTurn, isHttpOk, ITurnContext, IWatchedContext, LlmHttpError, newCallId, notePaid, readBody, RefusedError, SseParser, toolCallFromText, thoughtsOver, ToolPictures, ToolResultCompaction, untilItGoesRound, withRoomForAnswer } from './llmHttp.js';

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
	/** AI-105: what the model thought before this reply, under the name its server gave it. */
	reasoning_content?: string;
	reasoning?: string;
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

/** CI-191: a message with a cache marker on its last content block (undefined: it has no text to mark). */
function markedMessage(m: IChatMessage): IChatMessage | undefined {
	if (typeof m.content === 'string') {
		return m.content ? { ...m, content: [{ type: 'text', text: m.content, cache_control: CACHE_CONTROL }] } : undefined;
	}
	if (Array.isArray(m.content) && m.content.length > 0) {
		const parts = [...m.content];
		parts[parts.length - 1] = { ...parts[parts.length - 1], cache_control: CACHE_CONTROL };
		return { ...m, content: parts };
	}
	return undefined;
}

/**
 * CI-191: Alibaba Cloud explicit cache: markers on the system message, on the end of the previous request (its cache
 * is read) and on the end of this one (cached for the next step). At most 4 markers count; each one looks back over
 * the 20 content blocks before it. The stored messages stay unchanged (only the request copy is marked).
 */
export function withCacheMarkers(messages: readonly IChatMessage[], previousEnd: number): IChatMessage[] {
	const out = [...messages];
	const markAtOrBefore = (index: number, floor: number) => {
		for (let i = Math.min(index, out.length - 1); i > floor; i--) {
			const marked = markedMessage(out[i]);
			if (marked) {
				out[i] = marked;
				return i;
			}
		}
		return -1;
	};
	let floor = -1;
	if (out[0]?.role === 'system') {
		const marked = markedMessage(out[0]);
		if (marked) {
			out[0] = marked;
		}
		floor = 0;
	}
	const last = markAtOrBefore(out.length - 1, floor);
	if (previousEnd > floor && previousEnd < last) {
		markAtOrBefore(previousEnd, floor);
	}
	return out;
}

export class OpenAiResponsesAdapter implements ILlmAdapter {
	private readonly input: Record<string, unknown>[];
	/** CI-148: the earlier turns at the start of `input` (the current user message follows them). */
	private readonly historyCount: number;
	private disableTools = false;
	/** UI-185: the model may only write text now (setToolsOff) */
	private toolsOff = false;
	private readonly thinking: ThinkingSession;

	/** UI-145: the images of the current user message (emptied when the model refuses them). */
	private images: readonly IAgentImage[];
	private readonly current: Record<string, unknown>;
	private readonly currentText: string;
	/** AI-35: the pictures tools gave, and the turn that holds the newest of them. */
	private readonly pictures = new ToolPictures(text => ({ type: 'input_text', text }), i => ({ type: 'input_image', image_url: imageDataUrl(i) }));
	private pictureTurn: { role: 'user'; content: object[] } | undefined;

	constructor(private options: ILlmAdapterOptions, images?: readonly IAgentImage[]) {
		this.input = conversationTurns(options.history, options.userMessage).map(t => ({ role: t.role, content: t.text }));
		this.historyCount = this.input.length - 1;
		this.images = images ?? options.userImages ?? [];
		this.current = this.input[this.input.length - 1];
		this.currentText = String(this.current.content ?? '');
		this.current.content = responsesContent(this.currentText, this.images);
		this.thinking = new ThinkingSession(options.provider, options.effort, 'responses');
	}

	holds(text: string): boolean {
		return this.input.some(i => [i.output, i.content].some(t => typeof t === 'string' && t.includes(text)));
	}

	fitInput(maxChars: number, compact?: ToolResultCompaction): IShrinkReport {
		const lastCall = this.input.reduce((last, item, i) => item.type === 'function_call' ? i : last, -1);
		// CI-191: the tool and arguments of each result (for the stub of an older result)
		const labels = new Map(this.input.filter(item => item.type === 'function_call').map(item => [String(item.call_id), toolLabel(String(item.name ?? ''), item.arguments)]));
		const parts: IShrinkableText[] = [];
		this.input.forEach((item, i) => {
			if (i < this.historyCount && typeof item.content === 'string') {
				parts.push({ kind: 'history', get: () => String(item.content), set: t => { item.content = t; } });
			} else if (item.type === 'function_call_output') {
				parts.push({ kind: 'tool_result', latest: i > lastCall, label: labels.get(String(item.call_id)), get: () => String(item.output ?? ''), set: t => { item.output = t; } });
			}
		});
		return fitRequestBody(JSON.stringify(this.body()).length, parts, maxChars, [...this.images, ...this.pictures.shown], compact);
	}

	private body(): object {
		const tools = this.options.tools.map(t => ({ type: 'function', name: t.name, description: t.description, parameters: t.inputSchema }));
		return {
			model: this.options.provider.model,
			...(this.options.systemPrompt ? { instructions: this.options.systemPrompt } : {}),
			input: this.input,
			tools: (!this.disableTools && !this.toolsOff && tools.length > 0) ? tools : undefined,
			...(this.thinking.params.responses ? { reasoning: this.thinking.params.responses } : {})
		};
	}

	setTools(tools: readonly IAgentLoopTool[]): void {
		this.options = { ...this.options, tools };
	}

	setToolsOff(off: boolean): void {
		this.toolsOff = off;
	}

	async runTurn(ctx: ITurnContext): Promise<IModelTurn> {
		return withRoomForAnswer(() => untilItGoesRound(ctx, this.options.transport, c => this.runOnce(c)), () => this.thinking.lower(), t => ctx.onNotice(t));
	}

	private async runOnce(ctx: IWatchedContext): Promise<IModelTurn> {
		const url = `${cleanOpenAiBase(this.options.provider.baseUrl)}/responses`;
		const headers = { 'Content-Type': 'application/json', 'Authorization': `Bearer ${this.options.provider.apiKey}` };
		const name = providerLabel(this.options.provider.providerId);
		const send = (callSite: string) => this.options.transport.request({ type: 'POST', url, headers, data: JSON.stringify(this.body()), callSite }, ctx.token);
		let resp = await send('aiAgent.openai.responses');
		for (let attempt = 0; attempt < 6 && !isHttpOk(resp); attempt++) {
			const err = errorMessageFromBody(resp.res.statusCode, await readBody(resp, ctx.token), name);
			const lower = err.toLowerCase();
			if (isImageRejection(resp.res.statusCode, err) && this.pictures.refuse(err, this.images.length, t => ctx.onNotice(t))) {
				resp = await send('aiAgent.openai.responses.fewerPictures');
			} else if (this.images.length && isImageRejection(resp.res.statusCode, err)) {
				// UI-145: the model takes no images: the message once more without them, with a visible notice
				this.images = [];
				this.current.content = this.currentText;
				ctx.onNotice(IMAGES_NOT_SUPPORTED_NOTICE);
				resp = await send('aiAgent.openai.responses.noImages');
			} else if (this.thinking.refused(resp.res.statusCode, err)) {
				// CI-273: another level of this model, or without the setting; bounded by the session
				resp = await send('aiAgent.openai.responses.otherThinking');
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
		this.thinking.accepted();
		this.pictures.accepted();
		const raw = await readBody(resp, ctx.token);
		let parsed: { output?: Record<string, unknown>[]; output_text?: string; status?: string; incomplete_details?: { reason?: string }; usage?: { input_tokens?: number; output_tokens?: number; input_tokens_details?: { cached_tokens?: number } } } | undefined;
		try {
			parsed = JSON.parse(raw);
		} catch {
			if (raw.trim()) {
				ctx.onText(raw);
			}
			return { text: raw, toolCalls: [] };
		}
		const end = new ReplyEnd();
		end.read(parsed);
		let text = '';
		const calls: IAgentToolCall[] = [];
		// CI-175: the reply was cut off at the output limit (tool arguments may end early)
		const cutOff = parsed?.status === 'incomplete' && parsed.incomplete_details?.reason === 'max_output_tokens';
		const before = this.input.length;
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
		if (cutOff && !text.trim() && !calls.length) {
			// CI-273: only thinking came: it cannot be sent back without the answer that belongs to it
			this.input.length = before;
		}
		const used = parsed?.usage;
		// CI-191: OpenAI caches the start of a request by itself; the cached part is reported
		const cached = used?.input_tokens_details?.cached_tokens;
		const usage = used ? { input: used.input_tokens ?? 0, output: used.output_tokens ?? 0, ...(cached ? { cached } : {}) } : undefined;
		const refused = end.refused(this.options.provider.model, !!text.trim() || calls.length > 0);
		if (refused) {
			throw notePaid(new RefusedError(200, refused), usage);
		}
		return { text, toolCalls: calls, ...(cutOff ? { cutOff } : {}), usage };
	}

	addToolResults(results: readonly { readonly call: IAgentToolCall; readonly outcome: IAgentToolOutcome }[]): void {
		for (const r of results) {
			this.input.push({ type: 'function_call_output', call_id: r.call.id, output: r.outcome.text });
		}
		const content = this.pictures.partsFor(results);
		if (content.length) {
			this.pictureTurn = { role: 'user', content };
			this.input.push(this.pictureTurn);
		}
	}

	addToolExchange(call: IAgentToolCall, outcome: IAgentToolOutcome): void {
		this.input.push({ type: 'function_call', call_id: call.id, name: call.name, arguments: JSON.stringify(call.args) });
		this.addToolResults([{ call, outcome }]);
	}

	addUserMessage(text: string): void {
		if (this.pictureTurn && this.input[this.input.length - 1] === this.pictureTurn) {
			this.pictureTurn.content.push({ type: 'input_text', text });
			return;
		}
		this.input.push({ role: 'user', content: text });
	}
}

/** What servers call the part of a reply the model thinks in. */
const THINKING_NAMES = ['reasoning_content', 'reasoning'] as const;

export class OpenAiChatAdapter implements ILlmAdapter {
	private messages: IChatMessage[];
	/** CI-148: the earlier turns after the system message (the current user message follows them). */
	private readonly historyCount: number;
	private readonly thinking: ThinkingSession;
	private useReasoningEffortNone = false;
	private disableTools = false;
	/** UI-185: the model may only write text now (setToolsOff) */
	private toolsOff = false;
	private responses: OpenAiResponsesAdapter | undefined;
	/** CI-191: ask for the usage in the stream (stream_options.include_usage); off when the endpoint refuses it. */
	private streamUsage = true;
	/** CI-191: Alibaba Cloud explicit cache markers (off for other models or when the endpoint refuses them). */
	private cacheMarkers: boolean;
	/** CI-191: the index of the last message of the previous request (its cache marker is sent again). */
	private previousEnd = -1;
	/** UI-145: the images of the current user message (emptied when the model refuses them). */
	private images: readonly IAgentImage[];
	private current: IChatMessage;
	private readonly currentText: string;
	/** AI-35: the pictures tools gave, and the turn that holds the newest of them. */
	private readonly pictures = new ToolPictures(text => ({ type: 'text', text }), i => ({ type: 'image_url', image_url: { url: imageDataUrl(i) } }));
	private pictureTurn: { role: 'user'; content: object[] } | undefined;
	/** AI-105: whether this server takes back what the model thought. Undefined: nobody knows yet. */
	private takesThoughts: boolean | undefined;

	constructor(private options: ILlmAdapterOptions) {
		this.messages = [...(options.systemPrompt ? [{ role: 'system' as const, content: options.systemPrompt }] : []), ...conversationTurns(options.history, options.userMessage).map((t): IChatMessage => ({ role: t.role, content: t.text }))];
		this.historyCount = this.messages.length - (options.systemPrompt ? 2 : 1);
		this.images = options.userImages ?? [];
		this.current = this.messages[this.messages.length - 1];
		this.currentText = String(this.current.content);
		this.current.content = chatContent(this.currentText, this.images);
		this.thinking = new ThinkingSession(options.provider, options.effort, 'chat');
		this.cacheMarkers = options.provider.providerId === 'aliyun' && aliyunExplicitCacheModel(options.provider.model);
	}

	holds(text: string): boolean {
		return this.responses ? this.responses.holds(text) : this.messages.some(m => typeof m.content === 'string' && m.content.includes(text));
	}

	fitInput(maxChars: number, compact?: ToolResultCompaction): IShrinkReport {
		if (this.responses) {
			return this.responses.fitInput(maxChars, compact);
		}
		// AI-105: what it thought goes before what it saw
		let room = this.thoughts().length ? JSON.stringify(this.body()).length : 0;
		while (room > thoughtsOver(maxChars, compact)) {
			const less = this.forgetThoughts();
			room = less ? room - less : 0;
		}
		// fallback B may have removed the system message (and joined it into the first user message)
		const offset = this.messages[0]?.role === 'system' ? 1 : 0;
		const lastAssistant = this.messages.reduce((last, m, i) => m.role === 'assistant' && i >= offset + this.historyCount ? i : last, -1);
		// CI-191: the tool and arguments of each result (for the stub of an older result)
		const labels = new Map(this.messages.flatMap(m => m.tool_calls ?? []).map(c => [c.id, toolLabel(c.function.name, c.function.arguments)]));
		const parts: IShrinkableText[] = [];
		this.messages.forEach((m, i) => {
			if (i >= offset && i < offset + this.historyCount && !(offset === 0 && i === 0)) {
				parts.push({ kind: 'history', get: () => String(m.content), set: t => { m.content = t; } });
			} else if (m.role === 'tool') {
				parts.push({ kind: 'tool_result', latest: i > lastAssistant, label: m.tool_call_id ? labels.get(m.tool_call_id) : undefined, get: () => String(m.content), set: t => { m.content = t; } });
			}
		});
		return fitRequestBody(JSON.stringify(this.body()).length, parts, maxChars, [...this.images, ...this.pictures.shown], compact);
	}

	/** The replies that still have what the model thought before them, the oldest one first. */
	private thoughts(): IChatMessage[] {
		return this.messages.filter(m => THINKING_NAMES.some(n => m[n]));
	}

	/** AI-105: half of them at once: each time the request begins in another way the server has to read it all anew. */
	forgetThoughts(all = false): number {
		const have = this.thoughts();
		return have.slice(0, all ? have.length : Math.ceil(have.length / 2)).reduce((sum, m) => sum + THINKING_NAMES.reduce((n, name) => {
			const size = m[name] ? sentLength(m[name]) : 0;
			delete m[name];
			return n + size;
		}, 0), 0);
	}

	private body(): object {
		const tools = this.options.tools.map(t => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.inputSchema } }));
		return {
			model: this.options.provider.model,
			stream: true,
			// CI-191: the token usage (with the cached part) comes in the last chunk only when asked for
			...(this.streamUsage ? { stream_options: { include_usage: true } } : {}),
			messages: this.cacheMarkers ? withCacheMarkers(this.messages, this.previousEnd) : this.messages,
			tools: (!this.disableTools && !this.toolsOff && tools.length > 0) ? tools : undefined,
			...(this.thinking.params.chat && !this.useReasoningEffortNone ? this.thinking.params.chat : {}),
			...(this.useReasoningEffortNone ? { reasoning_effort: 'none' } : {})
		};
	}

	setTools(tools: readonly IAgentLoopTool[]): void {
		this.options = { ...this.options, tools };
		this.responses?.setTools(tools);
	}

	setToolsOff(off: boolean): void {
		this.toolsOff = off;
		this.responses?.setToolsOff(off);
	}

	async runTurn(ctx: ITurnContext): Promise<IModelTurn> {
		if (this.responses) {
			return this.responses.runTurn(ctx);
		}
		return withRoomForAnswer(() => untilItGoesRound(ctx, this.options.transport, c => this.runOnce(c)), () => this.thinking.lower(), t => ctx.onNotice(t));
	}

	/** Goes on with the Responses API for the rest of the conversation. */
	private useResponses(): OpenAiResponsesAdapter {
		const responses = new OpenAiResponsesAdapter(this.options, this.images);
		responses.setToolsOff(this.toolsOff);
		return responses;
	}

	private async runOnce(ctx: IWatchedContext): Promise<IModelTurn> {
		if (this.responses) {
			return this.responses.runTurn(ctx);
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
			// CI-191: an endpoint that does not take stream_options or cache markers: once more without them
			if (this.streamUsage && /stream_options|include_usage/i.test(errMsg)) {
				this.streamUsage = false;
				await retry('aiAgent.openai.chat.noStreamUsage');
			}
			if (!isHttpOk(response) && this.cacheMarkers && /cache_control|cache control/i.test(errMsg)) {
				this.cacheMarkers = false;
				await retry('aiAgent.openai.chat.noCacheMarkers');
			}
			// AI-105: a server that does not take back what the model thought (each says it in other words): once more without that
			if (!isHttpOk(response) && this.takesThoughts === undefined && (response.res.statusCode === 400 || response.res.statusCode === 422) && this.forgetThoughts(true)) {
				this.takesThoughts = false;
				await retry('aiAgent.openai.chat.noThoughts');
			}
			// AI-35: twice: fewer pictures of the tools, then none
			for (let i = 0; i < 2 && !isHttpOk(response) && isImageRejection(response.res.statusCode, errMsg) && this.pictures.refuse(errMsg, this.images.length, t => ctx.onNotice(t)); i++) {
				await retry('aiAgent.openai.chat.fewerPictures');
			}
			// UI-145: the model takes no images: the message once more without them, with a visible notice
			if (!isHttpOk(response) && this.images.length && isImageRejection(response.res.statusCode, errMsg)) {
				this.images = [];
				this.current.content = this.currentText;
				ctx.onNotice(IMAGES_NOT_SUPPORTED_NOTICE);
				await retry('aiAgent.openai.chat.noImages');
			}
			// CI-273: this level is not accepted: another level of this model, or without the setting (bounded by the session)
			const withTools = this.options.tools.length > 0 && !this.disableTools && !this.toolsOff;
			while (!isHttpOk(response) && this.thinking.refused(response.res.statusCode, errMsg, withTools)) {
				await retry('aiAgent.openai.chat.otherThinking');
			}
			// CI-273: the level is fine but not together with tools here (newer OpenAI models): the Responses API takes both
			if (!isHttpOk(response) && this.options.effort !== 'default' && this.thinking.active && withTools && !this.messages.some(m => m.role === 'tool') && isToolConflictText(errMsg)) {
				const responses = this.useResponses();
				try {
					const turn = await responses.runTurn(ctx);
					this.responses = responses;
					return turn;
				} catch (err) {
					if (!(err instanceof LlmHttpError) || (err.status !== 404 && err.status !== 400 && err.status !== 405)) {
						throw err;
					}
					// this endpoint has no Responses API: the fallbacks below
				}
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
					this.responses = this.useResponses();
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
		this.thinking.accepted();
		this.pictures.accepted();
		this.takesThoughts ??= this.thoughts().length ? true : undefined;

		const toolCallsMap = new Map<number, { id: string; name: string; arguments: string }>();
		let text = '';
		let usage: { input: number; output: number; cached?: number } | undefined;
		this.previousEnd = this.messages.length - 1;
		// CI-175: "length": the reply was cut off at the output limit (tool arguments may end early)
		let cutOff = false;
		let thinkingName: typeof THINKING_NAMES[number] | undefined;
		let thoughts = '';
		/** The server broke off while it wrote, and says so in the reply. */
		let brokeOff: Error | undefined;
		/** The server said that the reply is whole (what goes wrong after it, its count for example, takes nothing away). */
		let isWhole = false;
		const end = new ReplyEnd();
		const parser = new SseParser(json => {
			end.read(json);
			brokeOff ??= isWhole ? undefined : errorInReply(json.error, name);
			const choice = (json.choices as { finish_reason?: string | null; delta?: { content?: string; reasoning_content?: string; reasoning?: string; tool_calls?: { index?: number; id?: string; function?: { name?: string; arguments?: string } }[] } }[] | undefined)?.[0];
			const delta = choice?.delta;
			isWhole ||= !!choice?.finish_reason && choice.finish_reason !== 'error' && !brokeOff;
			if (choice?.finish_reason === 'length') {
				cutOff = true;
			}
			// (AI-37: newer servers call it "reasoning"; one that sends both names says the same twice)
			thinkingName ??= THINKING_NAMES.find(n => delta?.[n] && typeof delta[n] === 'string');
			const thought = thinkingName && delta?.[thinkingName];
			if (thought) {
				thoughts += thought;
				ctx.onThinking(thought);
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
				if (tc.function?.arguments) {
					entry.arguments += tc.function.arguments;
					ctx.watch('arguments', tc.function.arguments);
				}
				toolCallsMap.set(idx, entry);
			}
			// CI-191: the cached part of the input (OpenAI and Alibaba Cloud: prompt_tokens_details.cached_tokens; some
			// Alibaba Cloud regions: usage.cached_tokens)
			const u = json.usage as { prompt_tokens?: number; completion_tokens?: number; cached_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } } | undefined;
			if (u && (u.prompt_tokens || u.completion_tokens)) {
				const cached = u.prompt_tokens_details?.cached_tokens ?? u.cached_tokens;
				usage = { input: u.prompt_tokens ?? 0, output: u.completion_tokens ?? 0, ...(cached ? { cached } : {}) };
			}
		});
		await readBody(response, ctx.token, chunk => parser.push(chunk));
		ctx.whole();
		parser.end();
		if (brokeOff && !ctx.token.isCancellationRequested) {
			throw brokeOff;
		}
		const refused = end.refused(this.options.provider.model, !!text.trim() || toolCallsMap.size > 0);
		if (refused) {
			throw notePaid(new RefusedError(200, refused), usage);
		}

		// CI-175: arguments that are not valid JSON are kept in the call (not run) and replayed as {} (never resent)
		const parsedCalls = Array.from(toolCallsMap.values()).map(tc => toolCallFromText(tc.id || newCallId(), tc.name, tc.arguments, cutOff));
		const toolCalls = parsedCalls.map(({ call, replay }) => ({
			id: call.id,
			type: 'function' as const,
			function: { name: call.name, arguments: replay }
		}));
		const before = this.options.keepsThoughts && this.takesThoughts !== false && thinkingName ? { [thinkingName]: thoughts } : {};
		if (toolCalls.length > 0) {
			this.messages.push({ role: 'assistant', content: text || '', tool_calls: toolCalls, ...before });
		} else if (text) {
			this.messages.push({ role: 'assistant', content: text, ...before });
		}
		return {
			text,
			toolCalls: parsedCalls.map(p => p.call),
			...(cutOff ? { cutOff } : {}),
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
		const content = this.pictures.partsFor(results);
		if (content.length) {
			this.pictureTurn = { role: 'user', content };
			this.messages.push(this.pictureTurn);
		}
	}

	addUserMessage(text: string): void {
		if (this.responses) {
			this.responses.addUserMessage(text);
			return;
		}
		if (this.pictureTurn && this.messages[this.messages.length - 1] === this.pictureTurn) {
			this.pictureTurn.content.push({ type: 'text', text });
			return;
		}
		this.messages.push({ role: 'user', content: text });
	}

	addToolExchange(call: IAgentToolCall, outcome: IAgentToolOutcome): void {
		if (this.responses) {
			this.responses.addToolExchange(call, outcome);
			return;
		}
		this.messages.push({ role: 'assistant', content: '', tool_calls: [{ id: call.id, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.args) } }] });
		this.addToolResults([{ call, outcome }]);
	}
}
