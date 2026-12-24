/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { bufferToStream, VSBuffer } from '../../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { IRequestContext, IRequestOptions } from '../../../../../base/parts/request/common/request.js';
import { ILlmTransport } from '../../browser/llmProviders/llmHttp.js';
import { PLAN_SYSTEM_PROMPT, REPLAN_SYSTEM_PROMPT } from '../../common/intentPlan.js';
import { STEP_CHECK_SYSTEM_PROMPT } from '../../common/stepCheck.js';
import { REQUEST_WORDS_SYSTEM_PROMPT } from '../../common/requestWords.js';

/*
 * CI-140: a scripted model for unit tests (no network, no key). Each request gets the next scripted answer, in the
 * wire format of the provider: OpenAI chat SSE, Anthropic SSE, Gemini SSE or a Responses JSON body. Every request
 * (URL, headers, parsed body) is recorded for assertions.
 */

export interface IRecordedRequest {
	readonly url: string;
	readonly headers: Record<string, string>;
	readonly body: Record<string, unknown>;
}

export type ScriptedReply =
	| { readonly status: number; readonly error: string }
	| { readonly text?: string; readonly tools?: readonly { readonly name: string; readonly args: Record<string, unknown>; readonly id?: string; readonly signature?: string; /** CI-175: the argument text exactly as sent (instead of JSON of `args`) */ readonly rawArgs?: string }[]; readonly thinking?: string; readonly signature?: string; readonly usage?: { input: number; output: number; /** CI-191: cached part of input */ cached?: number }; readonly delayMs?: number; /** CI-175: the output was cut off at the output limit */ readonly cutOff?: boolean };

const argText = (t: { readonly args: Record<string, unknown>; readonly rawArgs?: string }) => t.rawArgs ?? JSON.stringify(t.args);

function isError(r: ScriptedReply): r is { readonly status: number; readonly error: string } {
	return typeof (r as { status?: unknown }).status === 'number';
}

function response(status: number, body: string): IRequestContext {
	return { res: { statusCode: status, headers: {} }, stream: bufferToStream(VSBuffer.fromString(body)) };
}

const sse = (events: readonly object[]) => events.map(e => `data: ${JSON.stringify(e)}\n\n`).join('') + 'data: [DONE]\n\n';

export function openAiChatBody(r: Exclude<ScriptedReply, { status: number }>): string {
	const events: object[] = [];
	if (r.thinking) {
		events.push({ choices: [{ index: 0, delta: { reasoning_content: r.thinking } }] });
	}
	if (r.text) {
		events.push({ choices: [{ index: 0, delta: { role: 'assistant', content: r.text } }] });
	}
	(r.tools ?? []).forEach((t, i) => events.push({ choices: [{ index: 0, delta: { tool_calls: [{ index: i, id: t.id ?? `call_${i}`, type: 'function', function: { name: t.name, arguments: argText(t) } }] } }] }));
	if (r.cutOff) {
		events.push({ choices: [{ index: 0, delta: {}, finish_reason: 'length' }] });
	}
	if (r.usage) {
		events.push({ choices: [], usage: { prompt_tokens: r.usage.input, completion_tokens: r.usage.output, ...(r.usage.cached ? { prompt_tokens_details: { cached_tokens: r.usage.cached } } : {}) } });
	}
	return sse(events);
}

export function anthropicBody(r: Exclude<ScriptedReply, { status: number }>): string {
	// CI-191: Anthropic reports cache reads apart from input_tokens
	const events: object[] = [{ type: 'message_start', message: { usage: { input_tokens: (r.usage?.input ?? 10) - (r.usage?.cached ?? 0), output_tokens: 1, ...(r.usage?.cached ? { cache_read_input_tokens: r.usage.cached } : {}) } } }];
	let i = 0;
	if (r.thinking !== undefined) {
		events.push({ type: 'content_block_start', index: i, content_block: { type: 'thinking', thinking: '' } });
		events.push({ type: 'content_block_delta', index: i, delta: { type: 'thinking_delta', thinking: r.thinking } });
		events.push({ type: 'content_block_delta', index: i, delta: { type: 'signature_delta', signature: r.signature ?? 'sig' } });
		events.push({ type: 'content_block_stop', index: i++ });
	}
	if (r.text) {
		events.push({ type: 'content_block_start', index: i, content_block: { type: 'text', text: '' } });
		events.push({ type: 'content_block_delta', index: i, delta: { type: 'text_delta', text: r.text } });
		events.push({ type: 'content_block_stop', index: i++ });
	}
	for (const t of r.tools ?? []) {
		events.push({ type: 'content_block_start', index: i, content_block: { type: 'tool_use', id: t.id ?? `toolu_${i}`, name: t.name, input: {} } });
		events.push({ type: 'content_block_delta', index: i, delta: { type: 'input_json_delta', partial_json: argText(t) } });
		events.push({ type: 'content_block_stop', index: i++ });
	}
	events.push({ type: 'message_delta', delta: { stop_reason: r.cutOff ? 'max_tokens' : r.tools?.length ? 'tool_use' : 'end_turn' }, usage: { output_tokens: r.usage?.output ?? 5 } });
	events.push({ type: 'message_stop' });
	return sse(events);
}

export function geminiBody(r: Exclude<ScriptedReply, { status: number }>): string {
	const parts: object[] = [];
	if (r.thinking) {
		parts.push({ text: r.thinking, thought: true });
	}
	if (r.text) {
		parts.push({ text: r.text });
	}
	(r.tools ?? []).forEach((t, i) => parts.push({ functionCall: { name: t.name, args: t.args }, ...(i === 0 && t.signature ? { thoughtSignature: t.signature } : {}) }));
	return sse([{ candidates: [{ content: { role: 'model', parts } }], usageMetadata: { promptTokenCount: r.usage?.input ?? 10, candidatesTokenCount: r.usage?.output ?? 5 } }]);
}

export function responsesBody(r: Exclude<ScriptedReply, { status: number }>): string {
	const output: object[] = [];
	if (r.thinking) {
		output.push({ type: 'reasoning', id: 'rs_1', summary: [{ type: 'summary_text', text: r.thinking }] });
	}
	if (r.text) {
		output.push({ type: 'message', content: [{ type: 'output_text', text: r.text }] });
	}
	(r.tools ?? []).forEach((t, i) => output.push({ type: 'function_call', call_id: t.id ?? `fc_${i}`, name: t.name, arguments: argText(t) }));
	return JSON.stringify({ output, ...(r.cutOff ? { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } } : {}), usage: { input_tokens: r.usage?.input ?? 10, output_tokens: r.usage?.output ?? 5 } });
}

/** UI-188: whether a request is the plan call / the re-plan call of the agent loop (its system prompt). */
export function isPlanRequest(req: IRecordedRequest): boolean {
	return JSON.stringify(req.body).includes(JSON.stringify(PLAN_SYSTEM_PROMPT.split('\n')[0]).slice(1, -1));
}
export function isReplanRequest(req: IRecordedRequest): boolean {
	return JSON.stringify(req.body).includes(JSON.stringify(REPLAN_SYSTEM_PROMPT.split('\n')[0]).slice(1, -1));
}
/** CI-256: whether a request is the comparison of steps with what they expected. */
export function isStepCheckRequest(req: IRecordedRequest): boolean {
	return JSON.stringify(req.body).includes(JSON.stringify(STEP_CHECK_SYSTEM_PROMPT.split('\n')[0]).slice(1, -1));
}

/** UI-210: whether a request asks for the AI's sentence of a permission request. */
export function isRequestWordsRequest(req: IRecordedRequest): boolean {
	return JSON.stringify(req.body).includes(JSON.stringify(REQUEST_WORDS_SYSTEM_PROMPT.split('\n')[0]).slice(1, -1));
}

/**
 * UI-188: the default answers of the plan and re-plan calls (one item; a new approach). They report 100 + 10 tokens (older tests count them in their totals; a test of the plan's own tokens scripts its reply with `plan`).
 */
export const DEFAULT_PLAN_REPLY: ScriptedReply = { text: '{"items":[{"title":"The request","done_when":"it is answered"}]}', usage: { input: 100, output: 10 } };
export const DEFAULT_REPLAN_REPLY: ScriptedReply = { text: '{"decision":"new_approach","approach":"Try another way.","why":"The last steps brought nothing new."}', usage: { input: 100, output: 10 } };

export interface IFakeLlmOptions {
	/**
	 * UI-188: the replies of the plan / re-plan calls. Default: they are answered with DEFAULT_PLAN_REPLY /
	 * DEFAULT_REPLAN_REPLY and recorded in `planRequests` only (so the script and `requests` of older tests stay as they
	 * were). `script`: they go to `replies` and `requests` like any other request.
	 */
	readonly plan?: 'default' | 'script' | ((req: IRecordedRequest, n: number) => ScriptedReply);
	/**
	 * UI-190: the step parts the gate requires (step_why, step_expect, last_result, last_progress, last_decision). 'fill'
	 * (the default when `plan` is not given: the older tests): a scripted call that lacks them gets them when the request's
	 * tools carry them (the check is "not" when the last tool result looks failed, else "met"), so older scripts run as
	 * before. 'as-is': the calls are sent exactly as scripted (the UI-188 / UI-190 tests).
	 */
	readonly stepFields?: 'fill' | 'as-is';
	/** CI-256: the replies of the step checks (recorded in `checkRequests`, never part of the script). Default: nothing to correct, and the last step brought the goal nearer. */
	readonly check?: (req: IRecordedRequest, n: number) => ScriptedReply;
	/** UI-210: the replies of the calls for a request's words (recorded in `wordsRequests`, never part of the script). Default: no words. */
	readonly words?: (req: IRecordedRequest, n: number) => ScriptedReply;
	/** CI-247: the entries of the server's model list (GET <base>/models). Default: the server has no such list (404). */
	readonly models?: readonly Record<string, unknown>[];
}

/** UI-190: a scripted reply with the gate's step parts filled in (only the ones it lacks). */
function withStepParts(reply: ScriptedReply, req: IRecordedRequest): ScriptedReply {
	if (isError(reply) || !reply.tools?.length) {
		return reply;
	}
	const body = JSON.stringify(req.body);
	if (!body.includes('"step_expect"')) {
		return reply;
	}
	const failed = /success\\?"\s*:\s*false|error|Not run/i.test(body.slice(-1500));
	const parts: Record<string, string> = { step_why: 'test step', step_expect: 'a result', last_result: failed ? 'not: the call failed' : 'met: as expected', last_progress: failed ? 'none' : 'little', last_decision: 'continue: as planned' };
	return { ...reply, tools: reply.tools.map(t => t.rawArgs !== undefined ? t : { ...t, args: { ...Object.fromEntries(Object.entries(parts).filter(([k]) => t.args[k] === undefined)), ...t.args } }) };
}

/** A scripted transport: `replies[n]` answers request n (in the format of the request's URL). */
export class FakeLlmTransport implements ILlmTransport {
	readonly requests: IRecordedRequest[] = [];
	/** UI-188: the plan and re-plan calls (unless `plan: 'script'`). */
	readonly planRequests: IRecordedRequest[] = [];
	/** CI-256 */
	readonly checkRequests: IRecordedRequest[] = [];
	/** UI-210 */
	readonly wordsRequests: IRecordedRequest[] = [];
	constructor(private readonly replies: ScriptedReply[] | ((req: IRecordedRequest, n: number) => ScriptedReply), private readonly options: IFakeLlmOptions = {}) { }

	async request(options: IRequestOptions, token: CancellationToken): Promise<IRequestContext> {
		if (options.type === 'GET' && options.url?.endsWith('/models')) {
			// CI-247: asked for the context size of a model on the user's own server (not part of the script)
			return this.options.models ? response(200, JSON.stringify({ data: this.options.models })) : response(404, '');
		}
		const req: IRecordedRequest = { url: options.url || '', headers: { ...(options.headers as Record<string, string>) }, body: JSON.parse(options.data || '{}') };
		const plan = this.options.plan ?? 'default';
		let reply: ScriptedReply;
		if (isStepCheckRequest(req)) {
			this.checkRequests.push(req);
			reply = this.options.check?.(req, this.checkRequests.length - 1) ?? { text: `{"steps":[],"nearer":true,"nearer_step":${[...JSON.stringify(req.body).matchAll(/Step (\d+): (?!(?:(?!\\n).)*-> (?:blocked|failed))/g)].at(-1)?.[1] ?? 0}}` };
		} else if (isRequestWordsRequest(req)) {
			this.wordsRequests.push(req);
			reply = this.options.words?.(req, this.wordsRequests.length - 1) ?? { text: '', usage: { input: 0, output: 0 } };
		} else if (plan !== 'script' && (isPlanRequest(req) || isReplanRequest(req))) {
			this.planRequests.push(req);
			reply = typeof plan === 'function' ? plan(req, this.planRequests.length - 1) : isPlanRequest(req) ? DEFAULT_PLAN_REPLY : DEFAULT_REPLAN_REPLY;
		} else {
			this.requests.push(req);
			const n = this.requests.length - 1;
			reply = typeof this.replies === 'function' ? this.replies(req, n) : (this.replies[n] ?? { text: 'END' });
			if ((this.options.stepFields ?? (this.options.plan === undefined ? 'fill' : 'as-is')) === 'fill') {
				reply = withStepParts(reply, req);
			}
		}
		if (isError(reply)) {
			return response(reply.status, JSON.stringify({ error: { message: reply.error } }));
		}
		if (reply.delayMs) {
			await new Promise<void>(resolve => {
				const sub = token.onCancellationRequested(() => { clearTimeout(t); sub.dispose(); resolve(); });
				const t = setTimeout(() => { sub.dispose(); resolve(); }, reply.delayMs);
			});
		}
		const url = req.url;
		const body = url.includes('anthropic.com') ? anthropicBody(reply)
			: url.includes('generativelanguage.googleapis.com') ? geminiBody(reply)
				: url.endsWith('/responses') ? responsesBody(reply)
					: openAiChatBody(reply);
		return response(200, body);
	}
}
