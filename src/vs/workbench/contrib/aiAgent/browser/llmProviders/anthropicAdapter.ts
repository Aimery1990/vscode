/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { IRequestContext } from '../../../../../base/parts/request/common/request.js';
import { conversationTurns, IAgentImage, IAgentLoopTool, IAgentToolCall, IAgentToolOutcome, IMAGES_NOT_SUPPORTED_NOTICE, isImageRejection } from '../../common/agentLoop.js';
import { ThinkingSession } from '../../common/agentEffort.js';
import { IShrinkableText, IShrinkReport } from '../../common/toolResultFit.js';
import { CACHE_CONTROL, toolLabel } from '../../common/agentLongRun.js';
import { fitRequestBody, ILlmAdapter, ILlmAdapterOptions, IModelTurn, ITurnContext, IWatchedContext, LlmHttpError, newCallId, notePaid, postJson, readBody, RefusedError, SseParser, toolCallFromText, ToolPictures, ToolResultCompaction, untilItGoesRound, withRoomForAnswer } from './llmHttp.js';

/*
 * CI-140: Anthropic Messages API (streamed). The model's content blocks are kept exactly as they came, thinking and
 * redacted_thinking blocks included (with their signatures), and sent back unchanged in the next request: newer models
 * always think, and a tool turn without its thinking blocks is rejected.
 */

export const ANTHROPIC_MESSAGES_URL = 'https://api.anthropic.com/v1/messages';
export const ANTHROPIC_VERSION = '2023-06-01';
const DEFAULT_MAX_TOKENS = 16384;

/*
 * CI-301: the newer models bind a thinking block to all that stood before it (tools, system prompt, messages). A long run
 * shortens old tool results and changes its tools, and then the next request was refused (400). With this setting the
 * server leaves such a block out instead. https://platform.claude.com/docs/en/build-with-claude/preserved-thinking/prefix-checks
 */
const BINDING_BETA = 'thinking-binding-controls-2026-08-01';
const BINDING = { prefix_mismatch_behavior: 'drop_block' };

/** The models that check it: Opus, Sonnet and Haiku from 5.5, Fable and Mythos from 5.1. All of them think adaptively. */
export function bindsThinking(model: string): boolean {
	const [, name, major, minor] = /claude-(opus|sonnet|haiku|fable|mythos)-(\d+)(?:-(\d{1,2}))?(?!\d)/.exec(model.toLowerCase()) ?? [];
	return !!name && Number(major) * 100 + Number(minor ?? 0) >= (name === 'fable' || name === 'mythos' ? 501 : 505);
}

const isOfOtherConversation = (e: LlmHttpError) => e.status === 400 && /bound to a different conversation/i.test(e.message);
const isBindingRefused = (e: LlmHttpError) => e.status === 400 && /block_binding|thinking-binding-controls/i.test(e.message);

/**
 * AI-81: Claude refused (the status is 200, the stop reason "refusal"). What came before it is incomplete, and its calls
 * must not run. Which model answers is for the user to decide: so the run ends here, with the reason.
 * https://platform.claude.com/docs/en/build-with-claude/refusals-and-fallback
 *
 * The tokens are always told. Paid for are they when something was written already, else only in some categories (.../pricing).
 */
function refusedError(model: string, end: { readonly stop_reason: string; readonly stop_details: { readonly explanation?: unknown; readonly category?: unknown } | null }, usage: IModelTurn['usage'], hadBegun: boolean): RefusedError {
	const { explanation: why, category } = end.stop_details ?? {};
	const error = new RefusedError(200, `The model "${model}" refused to answer this request${typeof why === 'string' && why.trim() ? `: ${why.trim()}` : '.'}\n\nOriginal error: ${JSON.stringify(end)}`);
	return hadBegun || PAID_WHEN_REFUSED.includes(String(category)) ? notePaid(error, usage) : error;
}
const PAID_WHEN_REFUSED = ['bio', 'frontier_llm', 'reasoning_extraction'];

interface IBlock { type: string;[key: string]: unknown }

const imageBlock = (i: IAgentImage): IBlock => ({ type: 'image', source: { type: 'base64', media_type: i.mimeType, data: i.base64 } });

/**
 * CI-191: cache breakpoints on the last block of the end of the previous request and of this one (user turns: text or
 * tool results; thinking blocks cannot carry one). The stored messages stay unchanged.
 */
export function withAnthropicCacheMarkers(messages: readonly { role: 'user' | 'assistant'; content: string | IBlock[] }[], previousEnd: number): { role: 'user' | 'assistant'; content: string | IBlock[] }[] {
	const out = [...messages];
	const mark = (i: number) => {
		const m = out[i];
		if (!m || m.role !== 'user') {
			return;
		}
		if (typeof m.content === 'string') {
			if (m.content) {
				out[i] = { ...m, content: [{ type: 'text', text: m.content, cache_control: CACHE_CONTROL }] };
			}
			return;
		}
		if (m.content.length > 0) {
			const blocks = [...m.content];
			blocks[blocks.length - 1] = { ...blocks[blocks.length - 1], cache_control: CACHE_CONTROL };
			out[i] = { ...m, content: blocks };
		}
	};
	mark(out.length - 1);
	if (previousEnd >= 0 && previousEnd < out.length - 1) {
		mark(previousEnd);
	}
	return out;
}

export class AnthropicAdapter implements ILlmAdapter {
	private readonly messages: { role: 'user' | 'assistant'; content: string | IBlock[] }[];
	/** CI-148: the earlier turns at the start of `messages` (the current user message follows them). */
	private readonly historyCount: number;
	private readonly thinking: ThinkingSession;
	/** CI-273: a model with a smaller output limit than a high strength asks for */
	private smallLimit = false;
	/** CI-301: the setting for changed conversations is sent. */
	private binding: boolean;
	/** UI-145: the images of the current user message (emptied when the model refuses them). */
	private images: readonly IAgentImage[];
	private readonly current: { role: 'user' | 'assistant'; content: string | IBlock[] };
	private readonly currentText: string;
	/** AI-35: the pictures tools gave. */
	private readonly pictures = new ToolPictures(text => ({ type: 'text', text }), imageBlock);
	/** CI-191: the index of the last message of the previous request (its cache breakpoint is sent again). */
	private previousEnd = -1;

	constructor(private options: ILlmAdapterOptions) {
		this.messages = conversationTurns(options.history, options.userMessage).map(t => ({ role: t.role, content: t.text }));
		this.historyCount = this.messages.length - 1;
		this.images = options.userImages ?? [];
		this.current = this.messages[this.messages.length - 1];
		this.currentText = String(this.current.content);
		if (this.images.length) {
			this.current.content = [...this.images.map(imageBlock), { type: 'text', text: this.currentText }];
		}
		this.binding = bindsThinking(options.provider.model);
		this.thinking = new ThinkingSession({ ...options.provider, providerId: 'anthropic' }, options.effort, 'chat');
	}

	holds(text: string): boolean {
		return this.messages.some(m => typeof m.content === 'string' ? m.content.includes(text) : m.content.some(b => [b.content, b.text].some(t => typeof t === 'string' && t.includes(text))));
	}

	fitInput(maxChars: number, compact?: ToolResultCompaction): IShrinkReport {
		const lastAssistant = this.messages.reduce((last, m, i) => m.role === 'assistant' && i >= this.historyCount ? i : last, -1);
		// CI-191: the tool and arguments of each result (for the stub of an older result)
		const labels = new Map<string, string>();
		for (const m of this.messages) {
			for (const b of Array.isArray(m.content) ? m.content : []) {
				if (b.type === 'tool_use') {
					labels.set(String(b.id), toolLabel(String(b.name ?? ''), b.input));
				}
			}
		}
		const parts: IShrinkableText[] = [];
		this.messages.forEach((m, i) => {
			if (i < this.historyCount) {
				parts.push({ kind: 'history', get: () => String(m.content), set: t => { m.content = t; } });
			} else if (Array.isArray(m.content)) {
				for (const block of m.content) {
					if (block.type === 'tool_result' && typeof block.content === 'string') {
						parts.push({ kind: 'tool_result', latest: i > lastAssistant, label: labels.get(String(block.tool_use_id)), get: () => String(block.content), set: t => { block.content = t; } });
					}
				}
			}
		});
		return fitRequestBody(JSON.stringify(this.body()).length, parts, maxChars, [...this.images, ...this.pictures.shown], compact);
	}

	private body(): object {
		const thinking = this.thinking.params.anthropic;
		return {
			model: this.options.provider.model,
			max_tokens: this.smallLimit ? DEFAULT_MAX_TOKENS : Math.max(DEFAULT_MAX_TOKENS, thinking?.minMaxTokens ?? 0),
			stream: true,
			// CI-191: prompt caching: the system prompt (with the tools before it) and the end of the conversation are
			// cache breakpoints, so each step reads the earlier steps from the cache
			system: this.options.systemPrompt ? [{ type: 'text', text: this.options.systemPrompt, cache_control: CACHE_CONTROL }] : undefined,
			messages: withAnthropicCacheMarkers(this.messages, this.previousEnd),
			...(this.options.tools.length > 0 ? { tools: this.options.tools.map(t => ({ name: t.name, description: t.description, input_schema: t.inputSchema })) } : {}),
			// UI-185: text only (the tools stay defined: the conversation has tool calls)
			...(this.toolsOff && this.options.tools.length > 0 ? { tool_choice: { type: 'none' } } : {}),
			...(this.binding ? { thinking: { ...(thinking?.thinking ?? { type: 'adaptive' }), block_binding: BINDING } } : thinking ? { thinking: thinking.thinking } : {}),
			...(thinking?.output_config ? { output_config: thinking.output_config } : {})
		};
	}

	/** CI-301: the thinking of all earlier turns is left out (all or none: the server checks them together). False: there was none. */
	private leaveOutThinking(): boolean {
		let any = false;
		for (const m of this.messages) {
			if (m.role === 'assistant' && Array.isArray(m.content)) {
				const rest = m.content.filter(b => b.type !== 'thinking' && b.type !== 'redacted_thinking');
				any ||= rest.length < m.content.length;
				// (a turn that was only thinking has nothing left, and an empty one is refused)
				m.content = rest.length ? rest : [{ type: 'text', text: '(no text)' }];
			}
		}
		return any;
	}

	/** UI-185: the model may only write text now */
	private toolsOff = false;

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
		const headers = () => ({ 'Content-Type': 'application/json', 'x-api-key': this.options.provider.apiKey, 'anthropic-version': ANTHROPIC_VERSION, ...(this.binding ? { 'anthropic-beta': BINDING_BETA } : {}) });
		const send = (callSite: string) => postJson(this.options.transport, ANTHROPIC_MESSAGES_URL, headers(), this.body(), ctx.token, 'ANTHROPIC API', callSite);
		let response: IRequestContext | undefined;
		for (let callSite = 'aiAgent.anthropic'; !response;) {
			try {
				response = await send(callSite);
			} catch (err) {
				if (!(err instanceof LlmHttpError)) {
					throw err;
				}
				if (isOfOtherConversation(err) && this.leaveOutThinking()) {
					callSite = 'aiAgent.anthropic.withoutOldThinking';
				} else if (this.binding && isBindingRefused(err)) {
					this.binding = false;
					callSite = 'aiAgent.anthropic.noBinding';
				} else if (isImageRejection(err.status, err.message) && this.pictures.refuse(err.message, this.images.length, t => ctx.onNotice(t))) {
					callSite = 'aiAgent.anthropic.fewerPictures';
				} else if (this.images.length && isImageRejection(err.status, err.message)) {
					// UI-145: the model takes no images: the message once more without them, with a visible notice
					this.images = [];
					this.current.content = this.currentText;
					ctx.onNotice(IMAGES_NOT_SUPPORTED_NOTICE);
					callSite = 'aiAgent.anthropic.noImages';
				} else if (!this.smallLimit && (this.thinking.params.anthropic?.minMaxTokens ?? 0) > DEFAULT_MAX_TOKENS && err.status === 400 && /max_tokens: \d+ >|maximum allowed number of output tokens/i.test(err.message)) {
					this.smallLimit = true;
					callSite = 'aiAgent.anthropic.smallLimit';
				} else if (this.thinking.refused(err.status, err.message)) {
					// CI-273: another level of this model, or without the setting; bounded by the session
					callSite = 'aiAgent.anthropic.otherThinking';
				} else {
					throw err;
				}
			}
		}
		this.thinking.accepted();
		this.pictures.accepted();

		this.previousEnd = this.messages.length - 1;
		const blocks: IBlock[] = [];
		let current: IBlock | undefined;
		let partialJson = '';
		let text = '';
		let input = 0;
		let output = 0;
		// CI-191: cache reads and writes are not part of input_tokens; input here is all of them, cached the reads
		let cacheRead = 0;
		let cacheWrite = 0;
		let streamError: string | undefined;
		let refused: Parameters<typeof refusedError>[1] | undefined;
		// CI-175: the argument text of each tool_use block (parsed after the stream, when the stop reason is known)
		const partialJsonOf = new Map<IBlock, string>();
		let cutOff = false;
		const parser = new SseParser(json => {
			const type = json.type;
			if (type === 'message_start') {
				const usage = (json.message as { usage?: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number } } | undefined)?.usage;
				input = usage?.input_tokens ?? input;
				output = usage?.output_tokens ?? output;
				cacheRead = usage?.cache_read_input_tokens ?? cacheRead;
				cacheWrite = usage?.cache_creation_input_tokens ?? cacheWrite;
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
					ctx.watch('arguments', delta.partial_json);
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
				const delta = json.delta as { stop_reason?: string; stop_details?: { explanation?: unknown } | null } | undefined;
				if (delta?.stop_reason === 'max_tokens') {
					cutOff = true;
				} else if (delta?.stop_reason === 'refusal') {
					refused = { stop_reason: delta.stop_reason, stop_details: delta.stop_details ?? null };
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
		ctx.whole();
		parser.end();
		if (streamError) {
			throw new LlmHttpError(undefined, `Error from ANTHROPIC API: ${streamError}`);
		}
		const usage = input || output || cacheRead ? { input: input + cacheRead + cacheWrite, output, ...(cacheRead ? { cached: cacheRead } : {}) } : undefined;
		if (refused) {
			throw refusedError(this.options.provider.model, refused, usage, blocks.length > 0 || current !== undefined);
		}
		// CI-175: arguments that are not valid JSON are kept in the call (not run); the block is replayed with {}
		const toolCalls: IAgentToolCall[] = blocks.filter(b => b.type === 'tool_use').map(b => {
			const { call } = toolCallFromText(String(b.id || newCallId('toolu')), String(b.name || ''), partialJsonOf.get(b), cutOff);
			b.input = call.args;
			return call;
		});
		if (blocks.length > 0 && !(cutOff && !text.trim() && !toolCalls.length)) {
			// every block exactly as the model sent it (thinking / redacted_thinking with their signatures)
			this.messages.push({ role: 'assistant', content: blocks });
		}
		return { text, toolCalls, ...(cutOff ? { cutOff } : {}), usage };
	}

	addToolResults(results: readonly { readonly call: IAgentToolCall; readonly outcome: IAgentToolOutcome }[]): void {
		this.messages.push({
			role: 'user',
			content: [...results.map(r => ({ type: 'tool_result', tool_use_id: r.call.id, content: r.outcome.text, ...(r.outcome.isError || r.outcome.blocked ? { is_error: true } : {}) })), ...this.pictures.partsFor(results) as IBlock[]]
		});
	}

	addToolExchange(call: IAgentToolCall, outcome: IAgentToolOutcome): void {
		this.messages.push({ role: 'assistant', content: [{ type: 'tool_use', id: call.id, name: call.name, input: call.args }] });
		this.addToolResults([{ call, outcome }]);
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
