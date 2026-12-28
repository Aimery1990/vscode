/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { AgentLoopEvent } from '../agentLoop.js';

/** So much of it stands in the list of the calls; the run log has all of it. */
const MOST = 1000;

/** UI-244: as it is kept with the call that followed it: its words, or, when it said nothing, what it thought. */
export function saidWith(text: string | undefined, thought: string | undefined): string | undefined {
	const all = text?.trim() || thought?.trim();
	return !all ? undefined : all.length > MOST ? `${all.slice(0, MOST).trimEnd()}...` : all;
}

/** What an AI says in its turn that goes on, until its first call. */
export class SaidNow {
	private text = '';
	private thought = '';

	event(e: AgentLoopEvent): void {
		switch (e.kind) {
			case 'step_start': this.text = this.thought = ''; break;
			case 'text_delta': this.text += e.text; break;
			case 'thinking': this.thought += e.text; break;
			case 'reply_dropped': this.text = e.kept ?? ''; this.thought = ''; break;
		}
	}

	/** For the first call after it; the other calls of the same turn have none. */
	take(mask: (text: string) => string): { readonly said?: string } {
		const said = saidWith(mask(this.text), mask(this.thought));
		this.text = this.thought = '';
		return said ? { said } : {};
	}
}
