/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { IRequestContext } from '../../../../../base/parts/request/common/request.js';
import { conversationTurns, IAgentImage, IAgentLoopTool, IAgentToolCall, IAgentToolOutcome, IMAGES_NOT_SUPPORTED_NOTICE, isImageRejection } from '../../common/agentLoop.js';
import { ThinkingSession } from '../../common/agentEffort.js';
import { IShrinkableText, IShrinkReport } from '../../common/toolResultFit.js';
import { ReplyEnd } from '../../common/replyEnd.js';
import { errorInReply, fitRequestBody, ILlmAdapter, ILlmAdapterOptions, IModelTurn, ITurnContext, IWatchedContext, LlmHttpError, newCallId, notePaid, postJson, readBody, RefusedError, SseParser, ToolPictures, ToolResultCompaction, untilItGoesRound, withRoomForAnswer } from './llmHttp.js';

/*
 * CI-140: Gemini generateContent (streamed, SSE). The API key goes in the `x-goog-api-key` header, never in the URL
 * (URLs end up in error texts and logs). The model's parts are kept as they came: a part with a `thoughtSignature`
 * (always the first function call of a step on Gemini 3 and later) is sent back unchanged and never merged with
 * another part; only plain text parts without a signature are joined.
 */

export const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

interface IPart { [key: string]: unknown }

const imagePart = (i: IAgentImage): IPart => ({ inline_data: { mime_type: i.mimeType, data: i.base64 } });

export function geminiStreamUrl(model: string): string {
	return `${GEMINI_API_BASE}/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`;
}

/** A tool result as Gemini wants it: an object (a JSON object as it is, any other text wrapped). */
function functionResponseOf(text: string): object {
	let response: unknown;
	try { response = JSON.parse(text); } catch { response = undefined; }
	return response && typeof response === 'object' && !Array.isArray(response) ? response : { response: text };
}

export class GeminiAdapter implements ILlmAdapter {
	private readonly contents: { role: 'user' | 'model'; parts: IPart[] }[];
	/** CI-148: the earlier turns at the start of `contents` (the current user message follows them). */
	private readonly historyCount: number;
	private readonly thinking: ThinkingSession;
	/** UI-145: the images of the current user message (emptied when the model refuses them). */
	private images: readonly IAgentImage[];
	/** AI-35: the pictures tools gave. */
	private readonly pictures = new ToolPictures(text => ({ text }), imagePart);

	constructor(private options: ILlmAdapterOptions) {
		this.contents = conversationTurns(options.history, options.userMessage).map(t => ({ role: t.role === 'assistant' ? 'model' as const : 'user' as const, parts: [{ text: t.text }] }));
		this.historyCount = this.contents.length - 1;
		this.images = options.userImages ?? [];
		this.contents[this.contents.length - 1].parts.push(...this.images.map(imagePart));
		this.thinking = new ThinkingSession({ ...options.provider, providerId: 'gemini' }, options.effort, 'chat');
	}

	holds(text: string): boolean {
		// a JSON result is kept as an object, so it is compared as JSON (the notes after a result make it a text)
		const json = JSON.stringify(functionResponseOf(text));
		const inside = JSON.stringify(text).slice(1, -1);
		return this.contents.some(c => c.parts.some(p => {
			if (typeof p.text === 'string') {
				return p.text.includes(text);
			}
			const response = (p.functionResponse as { response?: unknown } | undefined)?.response;
			const sent = response === undefined ? '' : JSON.stringify(response);
			return !!sent && (sent === json || sent.includes(inside));
		}));
	}

	fitInput(maxChars: number, compact?: ToolResultCompaction): IShrinkReport {
		const lastModel = this.contents.reduce((last, c, i) => c.role === 'model' && i >= this.historyCount ? i : last, -1);
		const parts: IShrinkableText[] = [];
		this.contents.forEach((c, i) => {
			if (i < this.historyCount && c.parts.length === 1 && typeof c.parts[0].text === 'string') {
				const part = c.parts[0];
				parts.push({ kind: 'history', get: () => String(part.text), set: t => { part.text = t; } });
				return;
			}
			for (const part of c.parts) {
				const fr = part.functionResponse as { response?: unknown; name?: string } | undefined;
				if (fr && typeof fr === 'object') {
					parts.push({ kind: 'tool_result', latest: i > lastModel, label: fr.name, get: () => JSON.stringify(fr.response ?? null), set: t => { fr.response = { response: t }; } });
				}
			}
		});
		return fitRequestBody(JSON.stringify(this.body()).length, parts, maxChars, [...this.images, ...this.pictures.shown], compact);
	}

	private body(): object {
		const tools = this.options.tools;
		return {
			contents: this.contents,
			...(this.options.systemPrompt ? { system_instruction: { parts: [{ text: this.options.systemPrompt }] } } : {}),
			...(tools.length > 0 ? { tools: [{ function_declarations: tools.map(t => ({ name: t.name, description: t.description, parameters: t.inputSchema })) }] } : {}),
			// UI-185: text only (the declarations stay: the conversation has function calls)
			...(this.toolsOff && tools.length > 0 ? { tool_config: { function_calling_config: { mode: 'NONE' } } } : {}),
			...(this.thinking.params.geminiThinkingConfig ? { generationConfig: { thinkingConfig: this.thinking.params.geminiThinkingConfig } } : {})
		};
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
		const url = geminiStreamUrl(this.options.provider.model);
		const headers = { 'Content-Type': 'application/json', 'x-goog-api-key': this.options.provider.apiKey };
		let response: IRequestContext | undefined;
		for (let callSite = 'aiAgent.gemini'; !response;) {
			try {
				response = await postJson(this.options.transport, url, headers, this.body(), ctx.token, 'GEMINI API', callSite);
			} catch (err) {
				if (!(err instanceof LlmHttpError)) {
					throw err;
				}
				if (isImageRejection(err.status, err.message) && this.pictures.refuse(err.message, this.images.length, t => ctx.onNotice(t))) {
					callSite = 'aiAgent.gemini.fewerPictures';
				} else if (this.images.length && isImageRejection(err.status, err.message)) {
					// UI-145: the model takes no images: the message once more without them, with a visible notice
					this.images = [];
					const current = this.contents[this.historyCount];
					current.parts = current.parts.filter(part => !part.inline_data);
					ctx.onNotice(IMAGES_NOT_SUPPORTED_NOTICE);
					callSite = 'aiAgent.gemini.noImages';
				} else if (this.thinking.refused(err.status, err.message)) {
					// CI-273: another level of this model, or without the setting; bounded by the session
					callSite = 'aiAgent.gemini.otherThinking';
				} else {
					throw err;
				}
			}
		}
		this.thinking.accepted();
		this.pictures.accepted();

		const parts: IPart[] = [];
		const calls: IAgentToolCall[] = [];
		let text = '';
		let input = 0;
		let output = 0;
		let cached = 0;
		let cutOff = false;
		/** The server broke off while it wrote, and says so in the reply. */
		let brokeOff: Error | undefined;
		const end = new ReplyEnd();
		const parser = new SseParser(json => {
			end.read(json);
			brokeOff ??= errorInReply(json.error, 'GEMINI API');
			const usage = json.usageMetadata as { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number; cachedContentTokenCount?: number } | undefined;
			if (usage) {
				input = usage.promptTokenCount ?? input;
				// CI-191: Gemini caches the start of a request by itself (implicit caching); the cached part is reported
				cached = usage.cachedContentTokenCount ?? cached;
				output = (usage.candidatesTokenCount ?? 0) + (usage.thoughtsTokenCount ?? 0) || output;
			}
			const candidate = (json.candidates as { finishReason?: string; content?: { parts?: IPart[] } }[] | undefined)?.[0];
			cutOff ||= candidate?.finishReason === 'MAX_TOKENS';
			for (const p of candidate?.content?.parts ?? []) {
				if (p.functionCall && typeof p.functionCall === 'object') {
					const fc = p.functionCall as { name?: string; args?: Record<string, unknown>; id?: string };
					parts.push({ ...p });
					calls.push({ id: String(fc.id || newCallId('gemini')), name: String(fc.name || ''), args: fc.args && typeof fc.args === 'object' ? fc.args : {} });
					continue;
				}
				if (typeof p.text === 'string') {
					if (p.thought === true) {
						if (p.text) {
							ctx.onThinking(p.text);
						}
						if (p.thoughtSignature) {
							parts.push({ ...p });
						}
						continue;
					}
					if (p.text) {
						text += p.text;
						ctx.onText(p.text);
					}
					const last = parts[parts.length - 1];
					if (!p.thoughtSignature && last && typeof last.text === 'string' && !last.thoughtSignature && last.thought !== true && !last.functionCall) {
						last.text = `${last.text}${p.text}`;
					} else {
						parts.push({ ...p });
					}
					continue;
				}
				if (p.thoughtSignature) {
					parts.push({ ...p });
				}
			}
		});
		await readBody(response, ctx.token, chunk => parser.push(chunk));
		ctx.whole();
		parser.end();
		if (brokeOff && !ctx.token.isCancellationRequested) {
			throw brokeOff;
		}
		const used = input || output ? { input, output, ...(cached ? { cached } : {}) } : undefined;
		const refused = end.refused(this.options.provider.model, !!text.trim() || calls.length > 0);
		if (refused) {
			throw notePaid(new RefusedError(200, refused), used);
		}
		if (parts.length > 0 && !(cutOff && !text.trim() && !calls.length)) {
			this.contents.push({ role: 'model', parts });
		}
		return { text, toolCalls: calls, ...(cutOff ? { cutOff } : {}), usage: used };
	}

	addToolResults(results: readonly { readonly call: IAgentToolCall; readonly outcome: IAgentToolOutcome }[]): void {
		this.contents.push({
			role: 'user',
			parts: [
				...results.map(r => ({ functionResponse: { name: r.call.name, ...(r.call.id.startsWith('gemini_') ? {} : { id: r.call.id }), response: functionResponseOf(r.outcome.text) } })),
				...this.pictures.partsFor(results)
			]
		});
	}

	addToolExchange(call: IAgentToolCall, outcome: IAgentToolOutcome): void {
		this.contents.push({ role: 'model', parts: [{ functionCall: { name: call.name, args: call.args } }] });
		this.addToolResults([{ call, outcome }]);
	}

	addUserMessage(text: string): void {
		// CI-165: after tool results with no model reply in between (an empty reply), the text joins that user turn
		const last = this.contents[this.contents.length - 1];
		if (last && last.role === 'user' && last.parts.some(p => !!p.functionResponse)) {
			last.parts = [...last.parts, { text }];
			return;
		}
		this.contents.push({ role: 'user', parts: [{ text }] });
	}
}
