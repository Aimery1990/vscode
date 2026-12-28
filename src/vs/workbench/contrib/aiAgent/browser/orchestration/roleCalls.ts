/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { describeStopReason, IAgentImage, IAgentLoopResult, IAgentLoopTool, IAgentToolCall, IMAGES_NOT_SUPPORTED_NOTICE, endlessReplyNotice } from '../../common/agentLoop.js';
import { errorAsReason, isWrittenCallsError } from '../../common/writtenCalls.js';
import { LOOK_AT_IMAGE_TOOL } from '../../common/codingTools.js';
import { pathOfPicture, PICTURE_REFUSED_NOTICE, pictureRefused } from '../../common/pictures.js';
import { currentAttempt, JobRole, JobStore, stepOf, stepOfId, ROLE_STOPPED } from '../../common/orchestration/jobModel.js';
import { roleJsonIn } from '../../common/orchestration/roleJson.js';
import { cutMiddle } from '../../common/orchestration/textParts.js';
import { runAgentLoop } from '../agentLoopEngine.js';
import { ILlmTransport } from '../llmProviders/llmHttp.js';
import { JobBudget } from './jobBudget.js';
import { IJobHost, IJobPlace } from './jobHost.js';
import { TestFiles } from './testFiles.js';

/*
 * AI-07: the calls of the roles beside the Executor (Planner, Verifier, Judge), each a conversation of its own whose
 * answer is one JSON object. They run in the same loop as the work, so a model that cannot be reached, the user's images,
 * Stop, the limits and the log behave as they do there. They count tokens, not turns: the user's step limit is for the work.
 */

export interface IRoleAsk<T> {
	readonly role: JobRole;
	/** What the call is for, in a few words (the `use` event). */
	readonly what: string;
	readonly task?: string;
	/** The step or case it is about. */
	readonly on?: string;
	/** How hard the model thinks; undefined: as it does by itself. */
	readonly effort?: 'low';
	/** Several calls of the role share this at the same time: the number of this one, from the second on. */
	readonly beside?: number;
	/** How many answers that cannot be used end it (2 when not given). */
	readonly answers?: number;
	readonly system: string;
	readonly user: string;
	/** AI-35: pictures that go with it, after those of the user. */
	readonly pictures?: readonly IAgentImage[];
	/** AI-36: what the tests wrote and is gone again: the read tools show it. */
	readonly left?: TestFiles;
	/** Turns the JSON into the value. A text: what is wrong with it; the model reads exactly that and answers once more. */
	read(json: Record<string, unknown>, text: string): T | string;
}

export interface IRoleReply<T> {
	readonly value?: T;
	/** Why there is no value: 'stopped' (by the user), or a sentence. */
	readonly error?: string;
	/** The last answer as the model wrote it (empty: it gave none). */
	readonly text: string;
	/** look(): what its tool calls gave, as the model read it (a quote is checked against it). */
	readonly seen?: readonly string[];
	/** AI-35: the pictures the model really got, with the request or from its tool: the path it was asked for with, and where the file lies. */
	readonly pictures?: readonly string[];
	/** The call itself failed (no connection, an error of the server): the model did not answer, which is no wrong answer. */
	readonly failed?: boolean;
	/** The model could not be reached: no other call will get an answer now (IAgentLoopResult.unreachable). */
	readonly unreachable?: boolean;
}

const NOT_A_READ_TOOL = 'Not run: only the read tools can be used here.';
const NO_PICTURES: readonly string[] = [IMAGES_NOT_SUPPORTED_NOTICE, PICTURE_REFUSED_NOTICE];
const pathsOf = (images: readonly IAgentImage[] = []) => images.flatMap(i => [pathOfPicture(i.name), ...(i.path ? [i.path] : [])]);

const JSON_ONLY = 'Reply with the JSON only, as described at the start.';
/** How much the log keeps of a reply that could not be used. */
const SAID_CHARS = 6000;

export class RoleCalls {
	private made = 0;
	private readonly callIds = new Set<string>();
	/** The model refused pictures (of the user, of a check, of a tool): it would refuse them with every call. */
	private noImages = false;

	/** AI-35: it is known that the model takes no pictures. */
	get blind(): boolean {
		return this.noImages;
	}

	/** AI-35: the pictures of the user that go with every request. */
	get userPictures(): number {
		return this.noImages ? 0 : this.host.loop.userImages?.length ?? 0;
	}

	/** `transport`: the model access of the job, with a place for every request (SlottedTransport). */
	constructor(private readonly host: IJobHost, private readonly store: JobStore, private readonly budget: JobBudget, private readonly transport: ILlmTransport = host.transport) { }

	/** One call without tools. An answer that cannot be used is asked for once more, with what is wrong. Never throws. */
	ask<T>(o: IRoleAsk<T>, token: CancellationToken): Promise<IRoleReply<T>> {
		return this.run(o, [], 1, token);
	}

	/** The same with the host's read tools. `maxTurns`: model turns until the answer (the last one is without tools). */
	look<T>(o: IRoleAsk<T> & { readonly maxTurns: number }, token: CancellationToken): Promise<IRoleReply<T>> {
		// (AI-35: a picture it opens would only be refused once more)
		return this.run(o, this.noImages ? this.host.readTools.filter(t => t.name !== LOOK_AT_IMAGE_TOOL) : this.host.readTools, o.maxTurns, token);
	}

	private async run<T>(o: IRoleAsk<T>, tools: readonly IAgentLoopTool[], maxTurns: number, token: CancellationToken): Promise<IRoleReply<T>> {
		if (token.isCancellationRequested) {
			return { error: ROLE_STOPPED, text: '' };
		}
		const limit = this.budget.reached();
		if (limit === 'token_budget' || limit === 'timeout') {
			return { error: describeStopReason(limit), text: '' };
		}
		const { role, what, task, on } = o;
		this.store.add({ e: 'asks', role, what, task, on });
		try {
			return await this.converse(o, tools, maxTurns, token);
		} catch (err) {
			// the loop never throws: something of the host failed
			const error = errorText(err);
			this.store.add({ e: 'use', role, what, task, on, calls: 0, input: 0, output: 0, ms: 0, error: this.host.mask(error) });
			return { error, text: '' };
		}
	}

	private async converse<T>(o: IRoleAsk<T>, tools: readonly IAgentLoopTool[], maxTurns: number, token: CancellationToken): Promise<IRoleReply<T>> {
		const { host, budget, store } = this;
		const { loop, provider } = host;
		const step = o.on !== undefined ? stepOf(store.job, stepOfId(o.on)) : undefined;
		const place: IJobPlace = { role: o.role, task: o.task, step: step?.id, attempt: currentAttempt(step)?.n };
		const name = `${o.task ?? 'job'}-${o.role === 'verifier' ? 'check' : o.role}${o.beside ? `-${o.beside}` : ''}`;
		const inBudget = `${name}#${++this.made}`;
		const startedAt = Date.now();

		const seen: string[] = [];
		const pictures = pathsOf([...(loop.userImages ?? []), ...(o.pictures ?? [])]);
		let value: T | undefined;
		let text = '';
		let problem: string | undefined;
		/** Answers that could not be used, and how many end it. */
		let refused = 0;
		let most = 2;
		/** AI-37: a reply that went round without end gets one turn more, once. */
		let more = 0;

		// the ids of a provider are only unique in one answer of one conversation
		const inJob = new Map<IAgentToolCall, IAgentToolCall>();
		const callInJob = (call: IAgentToolCall): IAgentToolCall => {
			let c = inJob.get(call);
			if (!c) {
				inJob.set(call, c = { ...call, id: this.newCallId(name, call.id) });
			}
			return c;
		};

		const screen = host.worker(name, o.role);
		let r: IAgentLoopResult;
		try {
			r = await runAgentLoop(this.transport, {
				provider, systemPrompt: o.system, userMessage: o.user, tools, effort: o.effort ?? 'default', reach: loop.reach,
				userImages: this.noImages ? undefined : [...(loop.userImages ?? []), ...(o.pictures ?? [])],
				maxSteps: maxTurns, timeLimitMs: budget.timeLeftMs(),
				maxInputChars: loop.maxInputChars, toolResultLimit: loop.toolResultLimit,
				longRun: { contextTokens: loop.longRun?.contextTokens, ...(tools.length ? { wrapUp: { fraction: 0.85, reserveSteps: 1, toolsOffAtStepsLeft: 1 } } : {}) },
				// what the loop says itself (close to the limit, tools off) asks for a "final answer"
				languageRule: JSON_ONLY
			}, {
				// one more turn for the corrected answer (two when it was no JSON: that is only a slip of the pen); then it is over
				stepLimit: back => refused < most ? maxTurns + refused + more + back : 0,
				tokenLimit: () => budget.tokenLimitFor(inBudget),
				invokeTool: async (call, tk) => {
					if (!tools.some(t => t.name === call.name)) {
						return { text: NOT_A_READ_TOOL, isError: true, blocked: NOT_A_READ_TOOL };
					}
					const made = o.left?.of(callInJob(call));
					if (made?.which) {
						return { text: JSON.stringify({ success: false, error: made.which }), isError: true };
					}
					const got = await host.read(made?.call ?? callInJob(call), tk, made?.given);
					if (got.images && this.noImages) {
						return { text: JSON.stringify({ success: false, error: pictureRefused(got.images.map(i => i.name).join(', ')) }), isError: true };
					}
					pictures.push(...pathsOf(got.images));
					return got;
				},
				onEvent: e => {
					if (e.kind === 'usage') {
						budget.addTokens(e.usage, inBudget, e.model);
					} else if (e.kind === 'tool_result') {
						seen.push(e.outcome.text);
					} else if (e.kind === 'notice' && NO_PICTURES.includes(e.text)) {
						this.noImages = true;
					} else if (e.kind === 'notice' && e.text === endlessReplyNotice(false)) {
						more = 1;
					}
					screen.onEvent(e.kind === 'tool_call' || e.kind === 'tool_result' ? { ...e, call: callInJob(e.call) } : e, place);
				},
				onWriting: reply => screen.onWriting?.(reply, place),
				onAnswer: (answer, left) => {
					text = answer;
					const got = readReply(o, answer);
					value = got.value;
					problem = got.problem;
					if (problem === undefined) {
						return undefined;
					}
					refused++;
					most = answer.trim() && !roleJsonIn(answer) ? 3 : o.answers ?? 2;
					return left.tokensLeft !== 0 ? `Your reply could not be used: ${problem}\n\nReply again with the whole corrected JSON only.` : undefined;
				}
			}, token);
		} finally {
			screen.dispose();
		}
		this.noImages ||= NO_PICTURES.some(n => r.notices.includes(n));

		const error = token.isCancellationRequested ? ROLE_STOPPED : value !== undefined ? undefined : this.host.mask(errorAsReason(whyNoValue(r, problem)));
		store.add({ e: 'use', role: o.role, what: o.what, task: o.task, on: o.on, model: provider.model, calls: r.steps, input: r.usage.input, output: r.usage.output, ms: Date.now() - startedAt, ...(error !== undefined ? { error, ...(problem !== undefined && text ? { said: cutMiddle(host.mask(text), SAID_CHARS) } : {}) } : {}) });
		return { ...(error !== undefined ? { error } : { value }), text, ...(seen.length ? { seen } : {}), ...(pictures.length && !this.noImages ? { pictures } : {}), ...(error !== undefined && r.stopReason === 'error' && !isWrittenCallsError(r.error) ? { failed: true } : {}), ...(r.unreachable ? { unreachable: true } : {}) };
	}

	/** `<worker>/<id of the model>`; with a counter when the job had it already. */
	private newCallId(worker: string, id: string): string {
		let own = `${worker}/${id}`;
		for (let n = 2; this.callIds.has(own); n++) {
			own = `${worker}/${id}#${n}`;
		}
		this.callIds.add(own);
		return own;
	}
}

/** The value of an answer, or what is wrong with it. */
function readReply<T>(o: IRoleAsk<T>, text: string): { readonly value?: T; readonly problem?: string } {
	const json = roleJsonIn(text);
	if (!json) {
		return { problem: whyNoJson(text) };
	}
	try {
		const got = o.read(json, text);
		return typeof got === 'string' ? { problem: got } : { value: got };
	} catch (err) {
		// a field of a kind the reader did not expect
		return { problem: `it does not have the fields as described (${errorText(err)}).` };
	}
}

/** What the model must know to write it right: roleJsonIn() only says that there is none. */
function whyNoJson(text: string): string {
	const said = text.replace(/<think>[\s\S]*?<\/think>/gi, '');
	const start = said.indexOf('{');
	if (start < 0) {
		return said.trim() ? 'there is no JSON object in it.' : 'it was empty.';
	}
	try {
		JSON.parse(said.slice(start, said.lastIndexOf('}') + 1));
	} catch (err) {
		return `it is not valid JSON (${errorText(err)}).`;
	}
	return 'it is not one JSON object.';
}

function whyNoValue(r: IAgentLoopResult, problem: string | undefined): string {
	switch (r.stopReason) {
		case 'error': return r.error || describeStopReason('error');
		case 'done':
		case 'max_steps': return problem !== undefined ? `The reply could not be used: ${problem}` : `No reply after ${r.steps} turns.`;
		default: return describeStopReason(r.stopReason);
	}
}

function errorText(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}
