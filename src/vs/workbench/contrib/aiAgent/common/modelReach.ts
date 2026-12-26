/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { IAgentLoopProvider } from './agentLoop.js';

/*
 * UI-212 (ANYAG-1060): a model that cannot be reached (its service is off, restarting, the network is gone). The user
 * used to see only "net::ERR_CONNECTION_RESET". Now the same model call is tried again a few times while the answer or
 * card says so, and when that does not help the error is one plain sentence (which model, where) followed by the
 * original error, unchanged.
 *
 * Only the model call that failed is made again: the tools run after a whole answer, so no tool action is ever repeated.
 * AI-37: also when its answer had begun: what came of it is dropped (AgentLoopEvent `reply_dropped`). (Thoughts are no
 * answer: those of a try that was cut off stay, and the next ones begin after an empty line.)
 */

/** How long a run keeps trying a model it cannot reach. */
export interface IReachPolicy {
	/** The pause before the 2nd, 3rd, ... try. */
	readonly waitsMs: readonly number[];
	/** After those: a try every so often (undefined: no more tries). */
	readonly thenEveryMs?: number;
	/** No new try after this long without an answer. */
	readonly maxMs: number;
}

/** Agent Central: somebody waits for the answer, and it has a Try again button. */
export const CHAT_REACH: IReachPolicy = { waitsMs: [1000, 2000, 4000, 8000, 15000], maxMs: 2 * 60 * 1000 };
/** The AI Agent card: long enough for a big model to load again (its Stop and its time limit still end the run). */
export const CARD_REACH: IReachPolicy = { waitsMs: [2000, 4000, 8000, 15000], thenEveryMs: 30000, maxMs: 15 * 60 * 1000 };

/** The pause before the next try, after `failed` failed tries in `elapsedMs`; undefined: give up. */
export function nextReachWait(policy: IReachPolicy | undefined, failed: number, elapsedMs: number): number | undefined {
	const wait = policy?.waitsMs[failed - 1] ?? policy?.thenEveryMs;
	return policy && wait !== undefined && elapsedMs + wait <= policy.maxMs ? wait : undefined;
}

/** What a run says about a model it cannot reach (AgentLoopEvent `reach`). */
export interface IReachState {
	/** `waiting`: the next try is at `nextAt`; `trying`: it runs now; `reached`: the model answered again; `gave_up`. */
	readonly state: 'waiting' | 'trying' | 'reached' | 'gave_up';
	/** Which model and where: "Could not reach the model "x" (http://...)". */
	readonly what: string;
	/** The original error of the last failed try (never with the API key). */
	readonly error: string;
	/** Failed tries so far. */
	readonly failed: number;
	/** When the first try failed / when the next one starts, `trying`: when it started (epoch ms). */
	readonly since: number;
	readonly nextAt?: number;
}

const NOT_REACHED = new RegExp([
	'net::ERR_(?:CONNECTION_\\w+|ADDRESS_\\w+|NAME_\\w+|INTERNET_DISCONNECTED|NETWORK_\\w+|TIMED_OUT|EMPTY_RESPONSE|INCOMPLETE_CHUNKED_ENCODING|CONTENT_LENGTH_MISMATCH|SOCKET_NOT_CONNECTED|PROXY_CONNECTION_FAILED|TUNNEL_CONNECTION_FAILED|HTTP2_\\w+|QUIC_\\w+)\\b',
	'\\b(?:ECONNREFUSED|ECONNRESET|ECONNABORTED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|EHOSTDOWN|ENETUNREACH|ENETDOWN|EPIPE)\\b',
	'\\bFailed to fetch\\b', '\\bfetch failed\\b', '\\bfetch timeout\\b', '\\bnetwork ?error\\b', '\\bsocket hang up\\b', '^Offline$'
].join('|'), 'i');

/** HTTP answers of a proxy or a server whose model is not ready (restarting, still loading, too many requests at the moment). */
const NOT_READY_STATUS: readonly (number | undefined)[] = [429, 502, 503, 504];

/** AI-37: a request was ended because no sign of life came: its server is not there any more, or its reply stopped in the middle. */
export class SilentModelError extends Error { }

/** Whether the model could not be reached (`status`: the HTTP answer, when there was one). */
export function isModelUnreachable(message: string, status?: number): boolean {
	return status !== undefined ? NOT_READY_STATUS.includes(status) : NOT_REACHED.test(message);
}

/** Where a model is, as the user wrote it in its key, without a user name, password or query. */
export function modelAddress(provider: Pick<IAgentLoopProvider, 'providerId' | 'baseUrl'>): string {
	const url = provider.baseUrl || (provider.providerId === 'anthropic' ? 'https://api.anthropic.com' : provider.providerId === 'gemini' ? 'https://generativelanguage.googleapis.com' : 'https://api.openai.com/v1');
	return url.trim().replace(/^(\w+:\/\/)[^/?#]*@/, '$1').replace(/[?#].*$/, '').replace(/\/+$/, '');
}

/** "Could not reach the model "x" (http://...)"; with a status (0: it fell silent): "No answer from ..." */
export function unreachableWhat(provider: Pick<IAgentLoopProvider, 'providerId' | 'baseUrl' | 'model'>, status?: number): string {
	return `${status !== undefined ? 'No answer from' : 'Could not reach'} the model "${provider.model}" (${modelAddress(provider)})`;
}

/** The one plain sentence of an error that stays after every try. */
export function unreachableSentence(what: string, status?: number): string {
	return `${what}: its service may be off${status !== undefined ? ', busy' : ''} or restarting.`;
}

const ORIGINAL = '\n\nOriginal error: ';

/** The run ends because the model cannot be reached: the plain sentence, then the original error as it came. */
export class ModelUnreachableError extends Error {
	constructor(readonly sentence: string, readonly original: string) {
		super(`${sentence}${ORIGINAL}${original}`);
	}
}

/** The error of a finished loop run again as a {@link ModelUnreachableError}; undefined: it ended for another reason. */
export function unreachableFrom(result: { readonly unreachable?: boolean; readonly error?: string }): ModelUnreachableError | undefined {
	const at = result.unreachable && result.error ? result.error.indexOf(ORIGINAL) : -1;
	return at < 0 ? undefined : new ModelUnreachableError(result.error!.slice(0, at), result.error!.slice(at + ORIGINAL.length));
}

/** AI-37: said in a chat after the words of an answer that broke off; the answer that is written again follows. */
export const REPLY_BROKE_OFF = 'The connection to the model was lost here. The answer begins again below.';

const TAKEN_AFTER_MS = 5000;
const pauseWords = (ms: number) => `${Math.max(1, Math.ceil(ms / 1000))} s`;

/** The status line while a run tries again ("Could not reach the model "x" (...). Trying again in 4 s."). */
export function reachStatusText(r: IReachState, now: number): string {
	if (r.state === 'waiting' && r.nextAt !== undefined && r.nextAt > now) {
		return `${r.what}. Trying again in ${pauseWords(r.nextAt - now)}.`;
	}
	// a try that goes on this long was taken by the model: it works on its answer
	return r.state === 'trying' && r.nextAt !== undefined && now - r.nextAt > TAKEN_AFTER_MS
		? 'Tried again. Waiting for the model to answer.'
		: `${r.what}. Trying again now.`;
}

/** The step of the run about it, once it is over (or, `waiting` / `trying`, while it goes on). */
export function reachStepText(r: IReachState, now: number): string {
	const secs = Math.max(1, Math.round((now - r.since) / 1000));
	const tries = `${r.failed} ${r.failed === 1 ? 'try' : 'tries'}, ${secs < 120 ? `${secs} s` : `${Math.round(secs / 60)} min`}`;
	return r.state === 'reached' ? `${r.what} at first. It answers again (after ${tries}).` : r.state === 'gave_up' ? `${r.what} (${tries}).` : `${r.what}, trying again`;
}
