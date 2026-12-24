/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * UI-211 (ANYAG-1057): the record of a run for AnyAgent Web, sent in parts. The first answer begins where the opened round
 * begins; the page asks for what is before it (`to`) and after it (`from`). Pure.
 */

import { QUIZ_HIDDEN_TEXT, stripQuizSecrets } from './anyagentWebQuiz.js';

/** An AI Agent card of a ticket, or of a workflow node. */
export interface IWebAgentCardRef {
	readonly workspaceId: string;
	readonly ticketId: string;
	readonly cardId: string;
	readonly nodeId?: string;
}

export interface IWebRunLogRequest {
	/** An ID of the card's list (agent.runs). */
	readonly runId: string;
	/** The copy the first answer was read from: the places stay the same while the run goes on. */
	readonly copy?: string;
	readonly from?: number;
	readonly to?: number;
}

export interface IWebRunLogPart {
	readonly text: string;
	readonly from: number;
	readonly to: number;
	readonly total: number;
}

export const WEB_RUN_LOG_PART_CHARS = 80_000;

/** The place after the last empty line (else line end) in `text` within [least, most]; `most` when there is none. */
function cutAt(text: string, least: number, most: number): number {
	if (most >= text.length) {
		return text.length;
	}
	for (const end of ['\n\n', '\n']) {
		const at = text.lastIndexOf(end, most - end.length);
		if (at >= least) {
			return at + end.length;
		}
	}
	return most;
}

/** The part from `from`, or the one that ends at `to`. */
export function webRunLogPart(text: string, place: { readonly from?: number; readonly to?: number }, max = WEB_RUN_LOG_PART_CHARS): IWebRunLogPart {
	const total = text.length;
	if (place.to !== undefined) {
		const to = Math.min(place.to, total);
		const least = Math.max(0, to - max);
		const from = least ? Math.min(cutAt(text, least, Math.min(least + max / 2, to)), to) : 0;
		return { text: text.slice(from, to), from, to, total };
	}
	const from = Math.min(place.from ?? 0, total);
	const to = cutAt(text, from + max / 2, from + max);
	return { text: text.slice(from, to), from, to, total };
}

const STEP_START = /\n(?=\*\*Step \d+\*\*)/;

/** The steps that hold the questions and answers of a Quiz card keep their first line only (UI-214). */
export function withoutQuizSteps(text: string): string {
	return text.split(STEP_START).map(part => {
		const safe = stripQuizSecrets(part, true);
		return safe === part ? part : `${part.startsWith('**Step ') ? `${part.split('\n', 1)[0]}\n\n` : ''}${QUIZ_HIDDEN_TEXT}\n`;
	}).join('\n');
}
