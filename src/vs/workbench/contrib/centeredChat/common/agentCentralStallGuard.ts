/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * CI-173 (ANYAG-0764): an Agent Central answer that stops right after saying what it will do.
 *
 * Benchmark (qwen3.7-flash, building a V-model workflow from the workspace root): 3 of 11 answers ended with a reply
 * that only announced the next step and called no tool ("I will now design the whole V-model flow ...", "now I go on
 * creating the other templates ...", in Chinese), or only two characters ("let me") after a long think. Nothing was
 * built and nothing was claimed, so the CI-172 claim guard (which looks for false claims) lets it through.
 *
 * A final reply (no tool call) is STALLED when its visible text is (almost) empty, or when its last line announces work
 * the AI is about to do (ZH_ANNOUNCE / EN_ANNOUNCE: "let me", "I'll", "now I ...") and is not a question. The
 * first stalled reply of an answer is sent back once with STALLED_ANSWER_NUDGE (the model goes on with its tools or asks
 * one clear question); a second one is accepted as it is.
 */

/** What the model is told after a reply that only announced the next step. */
export const STALLED_ANSWER_NUDGE = 'You said what you would do next, but you stopped without doing it. Go on now: call the tools for that step. If the user must decide something first, ask one clear question instead.';

// allow-any-unicode-next-line
const ZH_ANNOUNCE = /(?:我来|我先|我将|我会|我现在|让我|现在(?:我|开始|继续|来)|继续(?:创建|添加|搭建|构建|完成|设计)|下面(?:我|开始)|接下来我)/;
const EN_ANNOUNCE = /\b(?:I'll|I will|let me|I'm going to|I am going to|now I|next,? I|continuing)\b/i;
// allow-any-unicode-next-line
const QUESTION = /[?？]|吗[。！!]?\s*$/;

/** Whether a final reply (no tool call) only announced the next step, or is (almost) empty. */
export function isStalledAnswer(text: string): boolean {
	const prose = String(text ?? '').replace(/```[\s\S]*?```/g, ' ');
	if (prose.replace(/\s+/g, '').length < 8) {
		return true;
	}
	const lines = prose.split('\n').map(l => l.replace(/^[\s>*#\-\d.]+/, '').trim()).filter(Boolean);
	const last = lines[lines.length - 1] ?? '';
	if (QUESTION.test(last)) {
		return false;
	}
	return ZH_ANNOUNCE.test(last) || EN_ANNOUNCE.test(last);
}

/** The stall check of one Agent Central answer (one instance per answer). */
export class AgentCentralStallGuard {
	private nudged = false;

	/** A final reply of the model: STALLED_ANSWER_NUDGE the first time it only announced the next step, else undefined. */
	onAnswer(text: string): string | undefined {
		if (this.nudged || !isStalledAnswer(text)) {
			return undefined;
		}
		this.nudged = true;
		return STALLED_ANSWER_NUDGE;
	}

	/** Whether this answer was sent back once for stopping early. */
	get wasNudged(): boolean {
		return this.nudged;
	}
}
