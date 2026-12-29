/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { VSBuffer } from '../../../../../base/common/buffer.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { listenStream } from '../../../../../base/common/stream.js';
import { IRequestContext, IRequestOptions } from '../../../../../base/parts/request/common/request.js';
import { AgentRequestEffort, IAgentHistoryMessage, IAgentImage, IAgentLoopProvider, IAgentLoopTool, IAgentToolCall, IAgentToolOutcome, imagesChars } from '../../common/agentLoop.js';
import { EndlessReply, IRepeats, ReplyPart } from '../../common/endlessReply.js';
import { SilentModelError } from '../../common/modelReach.js';
import { mostPictures, PICTURE_REFUSED_NOTICE, pictureGone, pictureNotTaken, pictureRefused, PICTURES_IN_TALK } from '../../common/pictures.js';
import { parseToolArguments } from '../../common/toolArgs.js';
import { ICompactOlderToolResults, IShrinkableText, IShrinkReport, sentLength, shrinkToFit } from '../../common/toolResultFit.js';
import { IStubOlderToolResults, stubOlderToolResults } from '../../common/agentLongRun.js';

/*
 * CI-140: what the provider adapters share: the HTTP transport (the same request service Agent Central uses, so a test
 * can pass a scripted fake), reading a streamed body, SSE `data:` lines and error texts. Error texts never contain the
 * request headers (the API key is only sent there).
 */

/** The part of IRequestService the loop uses. */
export interface ILlmTransport {
	/**
	 * AI-37: it hands on each piece of a reply while the model writes it, and the end of a request reaches the server. The
	 * request service of the window does not: the main process gathers the whole reply first. There nothing is won by ending
	 * a reply that goes round: it is written already, and what is useful in it would be lost.
	 */
	readonly live?: boolean;
	request(options: IRequestOptions, token: CancellationToken): Promise<IRequestContext>;
}

/** An HTTP error of a provider (status and the provider's message). */
export class LlmHttpError extends Error {
	constructor(readonly status: number | undefined, message: string) {
		super(message);
	}
}

/** AI-81: the model refused to answer. The same request is usually refused again. */
export class RefusedError extends LlmHttpError { }

/** What a refused reply of Claude says about it. */
export interface IRefusedEnd { readonly stop_reason: string; readonly stop_details: { readonly explanation?: unknown; readonly category?: unknown } | null }

/** The message of a refusal: a plain sentence with the model's reason, then the original error. */
export function refusedMessage(model: string, end: IRefusedEnd): string {
	const why = end.stop_details?.explanation;
	return `The model "${model}" refused to answer this request${typeof why === 'string' && why.trim() ? `: ${why.trim()}` : '.'}\n\nOriginal error: ${JSON.stringify(end)}`;
}

/** AI-81: what is paid for a call that came to nothing (a refusal in the middle of a reply, a first try without an answer): it stays with its error. */
const paid = new WeakMap<Error, NonNullable<IModelTurn['usage']>>();
export const paidFor = (err: unknown): IModelTurn['usage'] => err instanceof Error ? paid.get(err) : undefined;
export function notePaid<T>(err: T, usage: IModelTurn['usage']): T {
	if (err instanceof Error && usage) {
		paid.set(err, bothUsed(usage, paid.get(err)) ?? usage);
	}
	return err;
}

function bothUsed(a: IModelTurn['usage'], b: IModelTurn['usage']): IModelTurn['usage'] {
	const cached = (a?.cached ?? 0) + (b?.cached ?? 0);
	return a && b ? { input: a.input + b.input, output: a.output + b.output, ...(cached ? { cached } : {}) } : undefined;
}

/** Reads a whole response body; `onChunk` gets each piece as it arrives. Resolves (with what came) when cancelled. */
export function readBody(response: IRequestContext, token: CancellationToken, onChunk?: (text: string) => void): Promise<string> {
	return new Promise<string>((resolve, reject) => {
		let body = '';
		// (a letter can be cut between two pieces)
		const decoder = new TextDecoder();
		const store = new DisposableStore();
		store.add(token.onCancellationRequested(() => { store.dispose(); resolve(body); }));
		listenStream(response.stream, {
			onData: (chunk: VSBuffer) => {
				const text = decoder.decode(chunk.buffer, { stream: true });
				body += text;
				try { onChunk?.(text); } catch { /* a listener problem never breaks the read */ }
			},
			onError: err => { store.dispose(); reject(err); },
			onEnd: () => { store.dispose(); resolve(body); }
		}, token);
	});
}

/** Splits SSE text into the JSON of its `data:` lines (`[DONE]` and lines that are not JSON are skipped). */
export class SseParser {
	private buffer = '';
	constructor(private readonly onJson: (json: Record<string, unknown>) => void) { }

	push(text: string): void {
		this.buffer += text;
		const lines = this.buffer.split('\n');
		this.buffer = lines.pop() || '';
		for (const line of lines) {
			this.line(line);
		}
	}

	end(): void {
		if (this.buffer) {
			this.line(this.buffer);
			this.buffer = '';
		}
	}

	private line(line: string): void {
		const trimmed = line.trim();
		if (!trimmed.startsWith('data:')) {
			return;
		}
		const data = trimmed.slice(5).trim();
		if (!data || data === '[DONE]') {
			return;
		}
		try {
			const json = JSON.parse(data);
			if (json && typeof json === 'object') {
				this.onJson(json);
			}
		} catch { /* not JSON */ }
	}
}

/** The provider's error message of a failed response body. */
export function errorMessageFromBody(status: number | undefined, body: string, providerName: string): string {
	let detailed = '';
	if (body) {
		try {
			const json = JSON.parse(body);
			if (json?.error?.message) {
				detailed = json.error.message;
			} else if (typeof json?.error === 'string') {
				detailed = json.error;
			} else if (json?.message) {
				detailed = json.message;
			}
		} catch {
			detailed = body.slice(0, 300);
		}
	}
	return detailed ? `HTTP ${status} Error from ${providerName}: ${detailed}` : `HTTP ${status} Error from ${providerName}.`;
}

/** The words of an error that says the request is wrong or is refused: asked again it gets the same answer. */
const REFUSED = /invalid_request|bad_?request|context_length|inspection|content_(?:filter|policy)|insufficient_quota|authentication|permission|not_found/i;

/**
 * AI-37: an error inside a reply that had begun: the rest of it does not come. It is asked for again, but for a request that
 * is wrong or refused. Undefined: it says nothing (some servers send the field with every piece, empty).
 */
export function errorInReply(error: unknown, providerName: string): Error | undefined {
	const e: Record<string, unknown> = error && typeof error === 'object' ? error as Record<string, unknown> : { message: error };
	if (!Object.values(e).some(v => typeof v === 'string' ? v.trim() : v)) {
		return undefined;
	}
	const status = Number(e.code || undefined);
	const text = typeof e.message === 'string' && e.message.trim() ? e.message : JSON.stringify(error);
	if (status >= 400 && status < 500) {
		return new LlmHttpError(status, `HTTP ${status} Error from ${providerName}: ${text}`);
	}
	return Number.isNaN(status) && REFUSED.test(`${e.code} ${e.type}`) ? new LlmHttpError(undefined, `Error from ${providerName}: ${text}`) : new SilentModelError(`The reply broke off: ${text}`);
}

export function isHttpOk(response: IRequestContext): boolean {
	const s = response.res.statusCode;
	return !s || (s >= 200 && s < 300);
}

/** POST JSON; a non-2xx answer becomes an {@link LlmHttpError} with the provider's message. */
export async function postJson(transport: ILlmTransport, url: string, headers: Record<string, string>, body: object, token: CancellationToken, providerName: string, callSite: string): Promise<IRequestContext> {
	const response = await transport.request({ type: 'POST', url, headers, data: JSON.stringify(body), callSite }, token);
	if (!isHttpOk(response)) {
		const text = await readBody(response, token);
		throw new LlmHttpError(response.res.statusCode, errorMessageFromBody(response.res.statusCode, text, providerName));
	}
	return response;
}

/** What the loop asks an adapter to do in one step. */
export interface ITurnContext {
	readonly token: CancellationToken;
	onText(text: string): void;
	onThinking(text: string): void;
	onNotice(text: string): void;
	/** AI-37: a piece of the reply came, also what is not shown (the arguments of a call); `chars`: of the reply so far. */
	onWriting?(part: ReplyPart, chars: number): void;
}

/** AI-37: what an adapter gets for one request: its reply is watched while it is written. */
export interface IWatchedContext extends ITurnContext {
	/** A piece of a part that onText and onThinking do not get. */
	watch(part: ReplyPart, text: string): void;
	/** To be called when the reply is read to its end, before it goes into the conversation: throws when it was ended because it goes round. */
	whole(): void;
}

/** One model answer. */
export interface IModelTurn {
	readonly text: string;
	readonly toolCalls: readonly IAgentToolCall[];
	/**
	 * Reported by the provider; undefined when it did not report it. CI-191: `cached` is the part of `input` the provider
	 * read from its prompt cache (input includes it).
	 */
	readonly usage?: { readonly input: number; readonly output: number; readonly cached?: number };
	/** CI-273: the output limit was reached before the answer was finished (thinking counts too). */
	readonly cutOff?: boolean;
	/** AI-37: the reply went round and round and was ended, and about how many tokens it had. Nothing of it is in the conversation. */
	readonly endless?: IRepeats & { readonly tokens: number };
}

/** AI-37: the reply was ended while it was written. */
class EndlessReplyError extends Error { }

/**
 * AI-37: one request. Over a live transport a reply that goes round and round is ended (see endlessReply.ts): what comes back
 * is a turn that says nothing, and the conversation is as it was before the request. Over any other its pieces are only told.
 */
export async function untilItGoesRound(ctx: ITurnContext, transport: Pick<ILlmTransport, 'live'>, run: (ctx: IWatchedContext) => Promise<IModelTurn>): Promise<IModelTurn> {
	const stop = new CancellationTokenSource();
	// (let go of at the cancel, not only at the end: a request that never answers and does not hear the cancel has no end)
	const end = () => { stop.cancel(); asked.dispose(); };
	const asked = ctx.token.onCancellationRequested(end);
	if (ctx.token.isCancellationRequested) {
		end();
	}
	const reply = transport.live ? new EndlessReply() : undefined;
	let chars = 0;
	const watch = (part: ReplyPart, text: string) => {
		chars += text.length;
		if (reply?.push(part, text)) {
			end();
		}
		ctx.onWriting?.(part, chars);
	};
	// (also when the user stops it at that moment: nobody wants to read those words as the answer)
	const ended = () => reply?.repeats !== undefined;
	try {
		return await run({
			token: stop.token,
			onText: text => { watch('text', text); ctx.onText(text); },
			onThinking: text => { watch('thinking', text); ctx.onThinking(text); },
			onNotice: text => ctx.onNotice(text),
			watch,
			whole: () => {
				if (ended()) {
					throw new EndlessReplyError();
				}
			}
		});
	} catch (err) {
		// (a transport may also throw when its request is ended)
		if (!ended()) {
			throw err;
		}
		return { text: '', toolCalls: [], endless: { ...reply!.repeats!, tokens: Math.ceil(chars / 4) } };
	} finally {
		asked.dispose();
		stop.dispose();
	}
}

/** CI-273: the notice of a step that was asked again with less thinking. */
export const THINKING_USED_LIMIT_NOTICE = 'Thinking used up the whole output limit before the answer began, so this step was asked again with the lowest thinking strength.';

/**
 * CI-273: a deep strength must not end in an empty answer: an answer without text or tool calls that was cut off at
 * the output limit is asked for once more with the lowest strength. `lower` changes the strength (false: not possible).
 */
export async function withRoomForAnswer(run: () => Promise<IModelTurn>, lower: () => boolean, onNotice: (text: string) => void): Promise<IModelTurn> {
	const turn = await run();
	if (!turn.cutOff || turn.text.trim() || turn.toolCalls.length || !lower()) {
		return turn;
	}
	onNotice(THINKING_USED_LIMIT_NOTICE);
	try {
		const again = await run();
		return { ...again, usage: bothUsed(turn.usage, again.usage) ?? again.usage };
	} catch (err) {
		throw notePaid(err, turn.usage);
	}
}

/** A provider conversation: sends it, remembers the model's answers (with what the provider needs replayed). */
export interface ILlmAdapter {
	runTurn(ctx: ITurnContext): Promise<IModelTurn>;
	addToolResults(results: readonly { readonly call: IAgentToolCall; readonly outcome: IAgentToolOutcome }[]): void;
	/** CI-141: a user message after the model's last answer (e.g. "the answer does not match the schema"). */
	addUserMessage(text: string): void;
	/** CI-217: a tool call and its result added by the host (a call the user ran again), as the provider wants them. */
	addToolExchange(call: IAgentToolCall, outcome: IAgentToolOutcome): void;
	/**
	 * UI-185: true: the next requests let the model only write text (no tool call): OpenAI-compatible requests leave
	 * the tools out, Anthropic and Gemini keep them (the conversation has tool calls) with tool choice "none".
	 */
	setToolsOff(off: boolean): void;
	/** CI-218: the tools of the next requests (a tool group the model asked for is added during the run). */
	setTools(tools: readonly IAgentLoopTool[]): void;
	/**
	 * CI-148: shortens the conversation so the next request has at most `maxChars` characters (older tool results
	 * first, then earlier turns, then the newest tool results; see shrinkToFit). Returns what it did.
	 */
	fitInput(maxChars: number, compact?: ToolResultCompaction): IShrinkReport;
	/** CI-247: whether `text` (a tool result) is whole in the conversation (not shortened, cut or folded away). */
	holds(text: string): boolean;
}

/**
 * How older tool results are made shorter before every request: CI-188 cuts long ones to their start (Agent Central);
 * CI-191 turns them into stubs in batches (AI Agent card, see agentLongRun.ts).
 */
export type ToolResultCompaction = ICompactOlderToolResults | IStubOlderToolResults;

function isStubCompaction(c: ToolResultCompaction): c is IStubOlderToolResults {
	return typeof (c as IStubOlderToolResults).batch === 'number';
}

/**
 * CI-148: {@link shrinkToFit} over a request body: `bodyChars` is the length of the whole JSON body, `parts` the texts
 * in it that may be shortened; the rest (system prompt, tools, framing) is the fixed overhead.
 */
export function fitRequestBody(bodyChars: number, parts: readonly IShrinkableText[], maxChars: number, images?: readonly IAgentImage[], compact?: ToolResultCompaction): IShrinkReport {
	// UI-145: image data does not count as text (it never gets shortened, and the model counts it by pixels)
	bodyChars = Math.max(0, bodyChars - imagesChars(images));
	const partChars = parts.reduce((n, p) => n + sentLength(p.get()), 0);
	if (compact && isStubCompaction(compact)) {
		// CI-191: older results become stubs first (the overhead is measured before, so it stays the same), only once
		// the request is long (minRequestChars)
		const stubbed = bodyChars > (compact.minRequestChars ?? 0) ? stubOlderToolResults(parts, compact) : 0;
		const report = shrinkToFit(parts, Math.max(0, bodyChars - partChars), maxChars);
		return stubbed ? { ...report, olderCompacted: stubbed } : report;
	}
	return shrinkToFit(parts, Math.max(0, bodyChars - partChars), maxChars, compact);
}

type Part = Record<string, unknown>;

/**
 * AI-35: the pictures that tools gave to a conversation. No provider takes them everywhere inside a tool result, so they
 * go after the results of the step, as the user's turn. A picture that leaves the conversation becomes a text in the same
 * place: an older one, or one the model does not take.
 */
export class ToolPictures {
	private slots: { readonly part: Part; readonly image: IAgentImage; readonly step: number }[] = [];
	private step = 0;
	/** How many the model takes at most, once it said so. */
	private most: number | undefined;
	private refused = false;
	/** The model took pictures before. */
	private took = false;

	constructor(private readonly textPart: (text: string) => Part, private readonly picturePart: (image: IAgentImage) => Part) { }

	/** The pictures that are in the conversation now. */
	get shown(): readonly IAgentImage[] {
		return this.slots.map(s => s.image);
	}

	/** What follows the results of a step (nothing: none of them has a picture). */
	partsFor(results: readonly { readonly outcome: IAgentToolOutcome }[]): Part[] {
		const images = results.flatMap(r => r.outcome.images ?? []);
		if (this.refused && images.length) {
			return [this.textPart(pictureRefused(images.map(i => i.name).join(', ')))];
		}
		this.step++;
		const parts = images.flatMap(image => {
			const part = this.picturePart(image);
			this.slots.push({ part, image, step: this.step });
			return [this.textPart(`${image.name}:`), part];
		});
		// (what the model has just asked for stays, however many)
		const older = this.slots.filter(s => s.step < this.step).length;
		if (this.most !== undefined) {
			this.leaveOut(this.slots.length - this.most, pictureGone);
		} else if (this.slots.length > PICTURES_IN_TALK.most) {
			this.leaveOut(Math.min(older, this.slots.length - PICTURES_IN_TALK.keep), pictureGone);
		}
		return parts;
	}

	/** The provider refused a request with pictures. True: some of these are left out now. `others`: the user's own ones in the request. */
	refuse(error: string, others: number, onNotice: (text: string) => void): boolean {
		if (!this.slots.length) {
			return false;
		}
		const most = (mostPictures(error) ?? 0) - others;
		if (most > 0 && most < this.slots.length) {
			this.most = most;
			this.leaveOut(this.slots.length - most, pictureGone);
		} else if (this.took && this.slots.some(s => s.step === this.step)) {
			this.leaveOut(this.slots.length, names => pictureNotTaken(names, error), s => s.step === this.step);
		} else {
			this.refused = true;
			this.leaveOut(this.slots.length, pictureRefused);
			onNotice(PICTURE_REFUSED_NOTICE);
		}
		return true;
	}

	/** The provider took the request. */
	accepted(): void {
		this.took ||= this.slots.length > 0;
	}

	/** The oldest `count` of those that `which` names become a text. */
	private leaveOut(count: number, text: (name: string) => string, which: (s: { readonly step: number }) => boolean = () => true): void {
		const out = this.slots.filter(which).slice(0, Math.max(0, count));
		for (const { part, image } of out) {
			Object.keys(part).forEach(k => delete part[k]);
			Object.assign(part, this.textPart(text(image.name)));
		}
		this.slots = this.slots.filter(s => !out.includes(s));
	}
}

export interface ILlmAdapterOptions {
	readonly transport: ILlmTransport;
	readonly provider: IAgentLoopProvider;
	readonly systemPrompt: string;
	readonly userMessage: string;
	/** UI-145: images sent with `userMessage`. */
	readonly userImages?: readonly IAgentImage[];
	/** CI-146: earlier turns of the conversation, sent before `userMessage` (see conversationTurns). */
	readonly history?: readonly IAgentHistoryMessage[];
	readonly tools: readonly IAgentLoopTool[];
	readonly effort: AgentRequestEffort;
}

/**
 * CI-175: a tool call from the argument text the model sent (`cutOff`: the provider said the output was cut off).
 * `replay` is the argument text to keep in the conversation: the text as sent, the repaired JSON after a safe repair,
 * or `{}` when it could not be used (the broken text is never sent back to the model; it stays in `call.argsProblem`).
 */
export function toolCallFromText(id: string, name: string, text: string | undefined, cutOff = false): { readonly call: IAgentToolCall; readonly replay: string } {
	const parsed = parseToolArguments(text, cutOff);
	if (parsed.problem) {
		return { call: { id, name, args: {}, argsProblem: parsed.problem }, replay: '{}' };
	}
	return { call: { id, name, args: parsed.args }, replay: parsed.repairs.length || !(text ?? '').trim() ? JSON.stringify(parsed.args) : text! };
}

export function newCallId(prefix = 'call'): string {
	return `${prefix}_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
}
