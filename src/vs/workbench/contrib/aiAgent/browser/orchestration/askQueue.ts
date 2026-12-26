/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { disposableTimeout } from '../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { equals } from '../../../../../base/common/arrays.js';
import { RUN_COMPONENT_TOOL } from '../../common/componentTools.js';
import { countdownAnswer, countsDown, IPermissionAnswer, IPermissionRequest, requestFolders } from '../../common/permissionRequest.js';

/*
 * AI-07: several tasks need the user's permission at the same time. The questions are shown one at a time, in the order
 * they came. An answer also counts for the questions that wait at that moment and ask for the same thing:
 *
 * | Kind of request            | "Don't allow" counts for            | "Always allow" counts for                   |
 * |----------------------------|-------------------------------------|---------------------------------------------|
 * | folder                     | the same folders for the same use   | the same folders (it allows reading and     |
 * |                            | (reading or changing)               | changing)                                   |
 * | permission                 | the same call                       | every call that needs this permission; not  |
 * |                            |                                     | for a script that gets "Run commands" with  |
 * |                            |                                     | it (grantFor): the user has to see it       |
 * | scope (whole workspace)    | the same call                       | every call                                  |
 * | project                    | the same call                       | every change in the same project            |
 * | once, confirm              | the same call                       | (they have no "Always allow")               |
 * | risk, protected, private   | nothing                             | nothing                                     |
 * | wait (the 10 s card)       | (it has no "Don't allow")           | "Don't ask again in this run" counts for    |
 * |                            |                                     | all: they run without the protected items   |
 *
 * The same call: the same tool with the same parameters and the same question. "Allow once", an allowance for some time,
 * no answer and Stop count for the one call only. An answer is given on without its details (the level and the entries
 * the user picked).
 *
 * Nothing is remembered for questions that come later: the user can take a permission back, so only the settings say
 * what is allowed then. CI-284: only what nobody answered in time is not asked twice in a run: the same call gets the
 * same "not allowed" at once.
 */

interface IWaitingAsk {
	readonly request: IPermissionRequest;
	/** Its turn (nothing given), or an answer without being shown. */
	go(answer?: IPermissionAnswer): void;
}

export class AskQueue {
	/** The questions that wait for their turn, the oldest first. */
	private waiting: IWaitingAsk[] = [];
	private busy = false;
	/** CI-284: the questions nobody answered in this run (a queue belongs to one run or one answer of a chat). */
	private readonly unanswered: { readonly request: IPermissionRequest; readonly answer: IPermissionAnswer }[] = [];

	/**
	 * Waits for the turn of the request, then asks with `show`. The next one is asked when `show` is over, so the card
	 * never holds two. `show` ends by itself on Stop; it can answer without asking when the settings allow the call by
	 * now. It is not called for a request that got its answer while it waited.
	 */
	async ask(request: IPermissionRequest, token: CancellationToken, show: () => Promise<IPermissionAnswer>): Promise<IPermissionAnswer> {
		if (token.isCancellationRequested) {
			return { answer: 'cancelled' };
		}
		const known = this.unanswered.find(u => sameQuestion(u.request, request));
		if (known) {
			return known.answer;
		}
		const early = this.busy ? await this.turn(request, token) : undefined;
		if (early) {
			return early;
		}
		this.busy = true;
		try {
			const answer = await show();
			if (answer.answer === 'timeout') {
				this.unanswered.push({ request, answer });
			}
			for (const w of this.waiting) {
				const same = answerFor(w.request, request, answer);
				if (same) {
					w.go(same);
				}
			}
			return answer;
		} finally {
			// straight to the next one: nobody who comes now can be asked first
			if (this.waiting.length) {
				this.waiting[0].go();
			} else {
				this.busy = false;
			}
		}
	}

	/** Undefined: it is its turn. */
	private turn(request: IPermissionRequest, token: CancellationToken): Promise<IPermissionAnswer | undefined> {
		return new Promise(resolve => {
			const store = new DisposableStore();
			const me: IWaitingAsk = {
				request,
				go: answer => {
					store.dispose();
					this.waiting = this.waiting.filter(w => w !== me);
					resolve(answer);
				}
			};
			store.add(token.onCancellationRequested(() => me.go({ answer: 'cancelled' })));
			if (countsDown(request) && (request.kind === 'wait' || !request.autoAnswerMs)) {
				// the 10 s card goes on without the user, and with 0 the user is not asked at all: such a call is not held up
				// by a question nobody answers
				store.add(disposableTimeout(() => me.go(countdownAnswer(request)), request.autoAnswerMs));
			}
			this.waiting.push(me);
		});
	}
}

/** What the answer to `asked` says about `next`, which waited meanwhile. Undefined: the user has to be asked. */
function answerFor(next: IPermissionRequest, asked: IPermissionRequest, { answer, noWaitAgain, waitedSec }: IPermissionAnswer): IPermissionAnswer | undefined {
	if (next.kind !== asked.kind || next.asker !== asked.asker || next.key !== asked.key) {
		return undefined;
	}
	if (answer === 'timeout') {
		return sameQuestion(next, asked) ? { answer, ...(waitedSec !== undefined ? { waitedSec } : {}) } : undefined;
	}
	if (next.kind === 'wait') {
		return noWaitAgain ? countdownAnswer(next) : undefined;
	}
	const counts = answer === 'deny' ? sameDenied(next, asked) : answer === 'always' && sameAllowed(next, asked);
	return counts ? { answer } : undefined;
}

/** CI-284: the same call with the same question. */
function sameQuestion(a: IPermissionRequest, b: IPermissionRequest): boolean {
	return a.kind === b.kind && a.asker === b.asker && a.key === b.key && a.tool === b.tool && a.args === b.args && a.missing === b.missing && sameFolders(a, b)
		&& equals([...a.limit?.paths ?? []], [...b.limit?.paths ?? []]) && question(a) === question(b);
}

function sameDenied(next: IPermissionRequest, asked: IPermissionRequest): boolean {
	switch (next.kind) {
		case 'folder': return sameFolders(next, asked) && !next.outside === !asked.outside;
		case 'permission': case 'scope': case 'project': case 'once': case 'confirm':
			return next.tool === asked.tool && next.args === asked.args && next.missing === asked.missing && question(next) === question(asked);
		default: return false;
	}
}

/** One call can need two things, so its question counts too, but not who asks it: that can be the name of a task. */
function question(r: IPermissionRequest): string {
	return r.sentence.replace(r.who, '');
}

/** Each call stores what it was allowed itself, so `next` must not ask for more than the user has just seen. */
function sameAllowed(next: IPermissionRequest, asked: IPermissionRequest): boolean {
	switch (next.kind) {
		// (CI-281: "Always allow" for looking says nothing about changing)
		case 'folder': return sameFolders(next, asked) && (!asked.looks || !!next.looks);
		case 'permission': return next.missing === asked.missing && !(next.missing === 'files.read' && next.tool === RUN_COMPONENT_TOOL);
		case 'scope': return true;
		case 'project': return !!next.project && next.project === asked.project;
		default: return false;
	}
}

function sameFolders(a: IPermissionRequest, b: IPermissionRequest): boolean {
	return equals([...requestFolders(a)].sort(), [...requestFolders(b)].sort());
}
