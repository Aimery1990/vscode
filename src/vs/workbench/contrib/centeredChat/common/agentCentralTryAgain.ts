/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { IAgentImage, IAgentToolCall, IAgentToolExchange } from '../../aiAgent/common/agentLoop.js';
import { isChangeTool } from '../../aiAgent/common/intentPlan.js';
import { ModelUnreachableError } from '../../aiAgent/common/modelReach.js';

/*
 * UI-212 (ANYAG-1060): "Try again" under an Agent Central answer that ended because its model could not be reached: the
 * same question once more, without writing it again. An answer that did nothing yet is replaced by the new one. An
 * answer whose tools already ran stays, and the new one goes on from their results: the model gets those calls with
 * their results, and an action it asks for once more is not done a second time.
 */

/** On the saved answer: `1` nothing was done before the model was lost; `2` tools ran (Try again needs their results). */
export type TryAgainMark = 1 | 2;

/** What Try again needs of an answer, kept while the app runs (after a restart: the saved question). */
export interface ITryAgain {
	/** The question as the model got it (with the context added to it) and the user's own words. */
	readonly prompt: string;
	readonly userWords?: string;
	readonly images?: readonly IAgentImage[];
	/** The calls that ran, with their results. */
	readonly done: readonly IAgentToolExchange[];
}

interface ITryAgainMessage {
	readonly id?: string;
	readonly role: 'user' | 'assistant';
	readonly tryAgain?: TryAgainMark;
}

/** The place of the question that Try again on message `id` asks once more; undefined: it is not offered (any more). */
export function tryAgainQuestion(messages: readonly ITryAgainMessage[], id: string | undefined, kept: boolean): number | undefined {
	const last = messages[messages.length - 1];
	if (!last?.id || last.id !== id || last.role !== 'assistant' || !(last.tryAgain === 1 || last.tryAgain === 2 && kept)) {
		return undefined;
	}
	for (let i = messages.length - 2; i >= 0; i--) {
		if (messages[i].role === 'user') {
			return i;
		}
	}
	return undefined;
}

/** The error under an answer: one plain sentence, then the original error as it came (in a block, so nothing in it is drawn). */
export function chatErrorText(err: unknown): string {
	if (err instanceof ModelUnreachableError) {
		const fence = '`'.repeat(Math.max(3, ...[...err.original.matchAll(/`+/g)].map(m => m[0].length + 1)));
		// the address is text to read, not a link to open
		const sentence = err.sentence.replace(/\((https?:\/\/[^\s()`]+)\)/, '(`$1`)');
		return `\n\n**Error:** ${sentence}\n\nOriginal error:\n\n${fence}\n${err.original}\n${fence}`;
	}
	return `\n\n**Error:** ${(err as Error | undefined)?.message || String(err)}`;
}

const DOES_SOMETHING = /(^|_)(run|execute|start|stop|resume|send|submit|publish)(_|$)/;

/** The actions of an answer that was cut off: the first time the new answer asks for one again it gets the old result. */
export class DoneActions {
	private readonly left: IAgentToolExchange[];

	constructor(done: readonly IAgentToolExchange[]) {
		// a read may be done again (it changes nothing, and what it reads may have changed)
		this.left = done.filter(d => !d.isError && (isChangeTool(d.name) || DOES_SOMETHING.test(d.name.replace(/^anyagent_/, ''))));
	}

	/** The text for the model when `call` was already done; undefined: it runs. */
	take(call: Pick<IAgentToolCall, 'name' | 'args'>): string | undefined {
		const args = JSON.stringify(call.args);
		const at = this.left.findIndex(d => d.name === call.name && JSON.stringify(d.args) === args);
		return at < 0 ? undefined : `This was already done before the connection to the model broke, so it was not done again. Its result was:\n\n${this.left.splice(at, 1)[0].text}`;
	}
}
