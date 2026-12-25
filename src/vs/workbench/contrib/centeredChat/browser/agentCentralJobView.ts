/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, append, getWindow } from '../../../../base/browser/dom.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { IJobViewHost, JobView } from '../../aiAgent/browser/orchestration/jobView.js';
import { ISavedJob } from '../../aiAgent/browser/orchestration/savedJob.js';

/*
 * AI-07: the job of a saved answer of Agent Central. It is read from the file of the answer (agentCentralJobFile.ts) when
 * the answer comes near the visible part of the chat: a long chat has many answers, and opening it must not read them all.
 */

/** So far before it can be seen, so that it is there when the user scrolls to it. */
const NEAR = '600px 0px';
const FILE_GONE = 'The full record of the work on this answer is missing or damaged, so its details cannot be shown.';

export interface ISavedJobViewOptions {
	readonly parent: HTMLElement;
	/** Undefined: its file is not there any more. */
	load(): Promise<ISavedJob | undefined>;
	readonly host: Omit<IJobViewHost, 'place' | 'callText'>;
	/** Draws what the message itself keeps, when the job cannot be read. */
	gone(): void;
	/** Runs a drawing that makes the chat longer (a chat at its end stays at its end). */
	grow(draw: () => void): void;
}

export class SavedJobView extends Disposable {
	private shown = false;

	constructor(private readonly o: ISavedJobViewOptions) {
		super();
		const near = new (getWindow(o.parent)).IntersectionObserver(seen => {
			if (seen.some(e => e.isIntersecting)) {
				near.disconnect();
				void this.show();
			}
		}, { rootMargin: NEAR });
		near.observe(o.parent);
		this._register(toDisposable(() => near.disconnect()));
	}

	private async show(): Promise<void> {
		if (this.shown) {
			return;
		}
		this.shown = true;
		const saved = await this.o.load().catch(() => undefined);
		if (this._store.isDisposed) {
			return;
		}
		this.o.grow(() => {
			if (saved) {
				const { job, events } = saved;
				this._register(new JobView(this.o.parent, { ...this.o.host, place: 'chat', callText: no => saved.callText(no) })).draw({ job, events, version: events.length, running: false });
			} else {
				this.o.gone();
				append(this.o.parent, $('.centered-chat-job-gone', undefined, FILE_GONE));
			}
		});
	}
}
