/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { AgentLoopEvent, IReplyWriting } from '../agentLoop.js';
import { IJob, JobRole } from './jobModel.js';

/*
 * UI-234, AI-37: which conversations of a job wait for a reply of their model now, and how far that reply is. Only for the
 * screen while the run goes on: it is no event of the job, and nothing of it is saved.
 */

/** Where a conversation is (IJobPlace has more). */
export interface IReplyPlace {
	readonly role: JobRole;
	readonly task?: string;
	readonly step?: string;
}

export interface IReplyNow {
	readonly place: IReplyPlace;
	/** Undefined: nothing of it has come yet. */
	readonly part?: IReplyWriting['part'];
	readonly chars: number;
	/** Since when it is so (ms): since it was asked for, or since its first piece came. */
	readonly since: number;
	/** AI-37: the connection was lost while it came, and the same is asked for again: since when. */
	readonly again?: number;
}

export class RepliesNow {
	/** By conversation: several go on at the same time. */
	private readonly replies = new Map<object, IReplyNow>();
	private changes = 0;

	/** Grows with every change. */
	get version(): number { return this.changes; }

	event(of: object, e: AgentLoopEvent, place: IReplyPlace, now = Date.now()): void {
		const had = this.replies.get(of);
		if (e.kind === 'step_start') {
			this.set(of, { place, chars: 0, since: now });
		} else if ((e.kind === 'text_delta' || e.kind === 'thinking') && had && !had.part) {
			this.set(of, { ...had, place, part: e.kind === 'thinking' ? 'thinking' : 'text', chars: 0, since: now });
		} else if (e.kind === 'reply_dropped' && !e.because) {
			this.set(of, { place, chars: 0, since: now, again: now });
		} else if (e.kind === 'tool_call' || e.kind === 'usage' && !e.failed || e.kind === 'reply_dropped') {
			this.over(of);
		}
	}

	writing(of: object, r: IReplyWriting, place: IReplyPlace, now = Date.now()): void {
		if (r.chars) {
			const had = this.replies.get(of);
			// (`r.since` is the first piece of the first try)
			const again = had?.again !== undefined && r.since < had.again ? had.again : undefined;
			this.set(of, { place, part: r.part, chars: r.chars, since: again === undefined ? r.since : had?.part ? had.since : now, ...(again === undefined ? {} : { again }) });
		} else {
			this.over(of);
		}
	}

	/** The reply is there, or the conversation is over. */
	over(of: object): void {
		if (this.replies.delete(of)) {
			this.changes++;
		}
	}

	/** The reply this role waits for in a step (the oldest, when there are several). */
	of(role: JobRole, step: string): IReplyNow | undefined {
		return [...this.replies.values()].find(r => r.place.role === role && r.place.step === step);
	}

	private set(of: object, r: IReplyNow): void {
		this.replies.set(of, r);
		this.changes++;
	}
}

const byJob = new WeakMap<IJob, RepliesNow>();

/** UI-236: a copy of a job knows the replies of the job it was made of. */
export function shareReplies(copy: IJob, of: IJob): void {
	byJob.set(copy, repliesOf(of));
}

export function repliesOf(job: IJob): RepliesNow {
	let r = byJob.get(job);
	if (!r) {
		byJob.set(job, r = new RepliesNow());
	}
	return r;
}
