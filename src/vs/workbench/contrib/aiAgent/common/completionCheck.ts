/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { IAiAgentChange } from './aiAgentChanges.js';

/*
 * CI-196 (ANYAG-0856): the completion check. When an agent gives its final answer, one short model call judges BY
 * MEANING whether the goal (with its rules and phase instructions) is done, from the goal, the answer and a short list of
 * what the run really did. Not done: the agent is told what is missing and goes on (at most COMPLETION_RECHECKS times).
 * The check never fails a run: an error of the check is skipped with a notice. No word lists: the model judges.
 */

/** The trace / step label of the check (a sub-step labelled with its model). */
export const COMPLETION_CHECK = 'completion_check';

/** How many times a run may be sent back to work after a "not done" verdict; then the answer is accepted with a notice. */
export const COMPLETION_RECHECKS = 2;

export const COMPLETION_CHECK_SYSTEM_PROMPT = [
	'You check whether an AI agent finished its task. Judge by meaning, not by words.',
	'Required now: only what the goal and rules ask the agent itself to do in this run. Not required: features or later phases the goal only describes, or that it says to wait for (e.g. "stop after phase 1 and wait").',
	'Use "What the run did" as the facts: a file or ticket counts only when it is listed there.',
	// UI-186 (ANYAG-0905): an answer that says a change was made when its call failed or was never made
	// UI-187 (ANYAG-0915): the claim is quoted word for word (the app checks the quote is really in the answer)
	'If the final answer says something was created, changed, added, deleted or run, but "What the run did" does not show that change succeeding, copy that sentence of the answer word for word into "false_claim" (never your own words) and set done to false. Saying nothing was changed is no false claim.',
	'If ANSWER LANGUAGE is given and the answer is mostly in another language, set "wrong_language" to true.',
	'Reply with JSON only: {"done": true|false, "missing": "what is still missing, empty when done", "reason": "one short sentence", "false_claim": "the exact sentence, or empty", "wrong_language": true|false}'
].join('\n');

export interface ICompletionVerdict {
	readonly done: boolean;
	readonly missing: string;
	readonly reason: string;
	/** UI-186: a change the answer claims that the run did not make (empty: none). */
	readonly falseClaim?: string;
	/** UI-187: the answer is mostly in another language than the one asked for. */
	readonly wrongLanguage?: boolean;
}

const LIMITS = { goal: 6000, rules: 3000, answer: 4000, did: 3000 };

function cut(text: string, max: number): string {
	const t = (text || '').trim();
	return t.length > max ? `${t.slice(0, max)}\n... [cut, ${t.length - max} more characters]` : t;
}

const OTHER_KIND: Readonly<Record<string, string>> = { created: 'Created ticket', changed: 'Changed ticket', removed: 'Removed ticket', template: 'Template', ran: 'Ran ticket or workflow', workspace: 'Added workspace' };

/**
 * What the run really did, from its changes and tool calls (numbered, one per line). UI-186: `failedCalls`: the calls
 * that failed or were not run ("anyagent_edit_components: a card titled ... already exists"), so a claim of a change that
 * failed can be seen.
 */
export function runActivityList(changes: readonly IAiAgentChange[], toolsUsed: readonly string[], failedCalls: readonly string[] = []): string {
	const lines: string[] = [];
	for (const c of changes) {
		switch (c.kind) {
			case 'file_created': lines.push(`Created file ${c.title || c.id}`); break;
			case 'file_changed': lines.push(`Changed file ${c.title || c.id}`); break;
			case 'file_deleted': lines.push(`Deleted file ${c.title || c.id}`); break;
			case 'command': lines.push(`Ran command: ${c.title}${c.exitCode !== undefined ? ` (exit code ${c.exitCode})` : c.what ? ` (${c.what})` : ''}`); break;
			case 'component': lines.push(`Ran component ${c.title}${c.what ? ` (${c.what})` : ''}`); break;
			default: lines.push(`${OTHER_KIND[c.kind] ?? c.kind}: ${c.id}${c.title && c.title !== c.id ? ` "${c.title}"` : ''}${c.what ? ` (${c.what})` : ''}`);
		}
	}
	if (toolsUsed.length) {
		lines.push(`Tools called: ${toolsUsed.join(', ')}`);
	}
	for (const f of failedCalls) {
		lines.push(`FAILED (nothing changed): ${f}`);
	}
	return lines.length ? lines.map((l, i) => `${i + 1}. ${l}`).join('\n') : 'Nothing: no tool was called and nothing was changed.';
}

/** What the check reads. */
export interface ICompletionCheckInput {
	readonly goal: string;
	readonly rules?: string;
	readonly answer: string;
	readonly did: string;
	/** UI-187: the language the answer must be in ("Chinese"); undefined: not checked. */
	readonly language?: string;
}

/** The user message of the check. */
export function completionCheckRequest(input: ICompletionCheckInput): string {
	const parts = [`=== GOAL ===\n${cut(input.goal, LIMITS.goal)}`];
	if (input.rules?.trim()) {
		parts.push(`=== RULES ===\n${cut(input.rules, LIMITS.rules)}`);
	}
	parts.push(`=== WHAT THE RUN DID ===\n${cut(input.did, LIMITS.did)}`);
	if (input.language) {
		parts.push(`=== ANSWER LANGUAGE ===\n${input.language} (the user's language)`);
	}
	parts.push(`=== FINAL ANSWER ===\n${cut(input.answer, LIMITS.answer) || '(empty)'}`);
	parts.push('Is the task done now? JSON only.');
	return parts.join('\n\n');
}

/** Reads the check's reply: strict JSON {done, missing, reason} (a ```json fence is allowed). A text: why it is not valid. */
export function parseCompletionVerdict(text: string): ICompletionVerdict | string {
	let t = (text || '').trim();
	const fence = /^```(?:json)?\s*\n?([\s\S]*?)\n?```\s*$/i.exec(t);
	if (fence) {
		t = fence[1].trim();
	}
	let v: unknown;
	try {
		v = JSON.parse(t);
	} catch (e) {
		return `the reply is not valid JSON (${e instanceof Error ? e.message : String(e)})`;
	}
	if (!v || typeof v !== 'object' || Array.isArray(v)) {
		return 'the reply is not a JSON object';
	}
	const o = v as Record<string, unknown>;
	if (typeof o.done !== 'boolean') {
		return '"done" is not true or false';
	}
	const str = (x: unknown) => typeof x === 'string' ? x.trim() : '';
	const falseClaim = str(o.false_claim);
	// UI-186: an untrue claim is never "done"
	return { done: o.done && !falseClaim, missing: str(o.missing), reason: str(o.reason), ...(falseClaim ? { falseClaim } : {}), ...(o.wrong_language === true ? { wrongLanguage: true } : {}) };
}

/** UI-187: at most this many times per answer the AI is asked to correct an untrue claim. */
export const FALSE_CLAIM_CORRECTIONS = 1;

function normForQuote(text: string): string {
	return String(text ?? '').replace(/[*_`>#]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
}

/**
 * UI-187 (ANYAG-0915): whether the judge's `quote` is really in the answer (whitespace and markdown marks normalised,
 * case-insensitive; quotes around it and a final full stop do not count). Real case: the judge (the answering model
 * itself) flagged "The agent claimed it implemented or modified code files..." - its own reasoning, not a sentence of
 * the answer - three times, and the answer was regenerated twice.
 */
export function quoteInAnswer(quote: string, answer: string): boolean {
	const q = normForQuote(quote).replace(/^["'\u201c\u2018\u300c]+|["'\u201d\u2019\u300d]+$/g, '').replace(/[.\u3002!\uff01]+$/, '').trim();
	return q.length >= 6 && normForQuote(answer).includes(q);
}

/** What the run did that decides whether a claim of a change can be true. */
export interface IChangeCalls {
	/** Change calls that ran and succeeded. */
	readonly succeeded: number;
	/** Change calls that failed or were not run. */
	readonly failed: number;
}

/**
 * UI-187: the verdict with its `falseClaim` kept only when the claim is real: its quote is in the answer AND it is not
 * backed by a successful change (no change call succeeded, or one failed). Otherwise the flag is dropped and the check
 * counts as done (the judge's complaint was only that claim). `ignored`: a flag was dropped.
 */
export function confirmFalseClaim(v: ICompletionVerdict, answer: string, calls: IChangeCalls): { readonly verdict: ICompletionVerdict; readonly ignored: boolean } {
	if (!v.falseClaim) {
		return { verdict: v, ignored: false };
	}
	const backed = calls.succeeded > 0 && calls.failed === 0;
	if (quoteInAnswer(v.falseClaim, answer) && !backed) {
		return { verdict: v, ignored: false };
	}
	return { verdict: { done: true, missing: '', reason: v.reason, ...(v.wrongLanguage ? { wrongLanguage: true } : {}) }, ignored: true };
}

/** UI-187: the line of the check's step when a false-claim flag was dropped. */
export const FALSE_CLAIM_IGNORED = 'A flag about a claimed change was ignored: its quote is not in the answer, or a change call did succeed.';

/** UI-186: the sentence about an untrue claim of an answer (a notice of the card, the correction line of Agent Central). */
export function falseClaimSentence(claim: string): string {
	const c = claim.replace(/\s+/g, ' ').trim().replace(/[.\u3002]+$/, '');
	return `The answer says "${c.length > 300 ? `${c.slice(0, 297)}...` : c}", but no change for it succeeded in this run, so it was not done.`;
}

/** The message that sends the agent back to work. */
export function completionContinueMessage(v: ICompletionVerdict, chat = false, language?: string): string {
	if (v.falseClaim) {
		// UI-186: correct the answer; the change is done again only when the task asks for it
		return `Your answer says "${v.falseClaim}", but what this ${chat ? 'answer' : 'run'} really did shows that change did not succeed. Correct your final answer: say plainly what was done and what was not. Do not try the change again unless ${chat ? 'the user\'s latest message' : 'the goal'} asks for it.${language ? ` ${language}` : ''}`;
	}
	// ANYAG-0882: Agent Central has no report_goal_not_reached (a card's way to end a run): it says so in its answer
	const cannot = chat ? 'If no tool can do it, say plainly in your answer what is missing and why.' : 'If you cannot do it, call report_goal_not_reached with the reason.';
	return `Not done yet. A check of your answer against the goal found this missing: ${v.missing || v.reason || 'part of the goal'}${v.reason && v.missing ? ` (${v.reason})` : ''}. Do it now with your tools, then give your final answer again. ${cannot}${language ? ` ${language}` : ''}`;
}

/** The notice of an answer accepted although the check still found something missing. */
export function completionMissingNotice(v: ICompletionVerdict): string {
	return `The check thinks this may be missing: ${v.missing || v.reason}`;
}

/** The notice of a check that could not run (the run goes on as if there were no check). */
export function completionSkippedNotice(error: string): string {
	return `The completion check was skipped (it did not work this time).\n\nOriginal error: ${error}`;
}

/** The text of the check's step in the trace. */
export function completionStepText(v: ICompletionVerdict | undefined, error?: string): string {
	if (!v) {
		return `Skipped: ${error ?? 'unknown error'}`;
	}
	const lang = v.wrongLanguage ? '\nThe answer is not in the user\'s language.' : '';
	return v.done ? `Done.${v.reason ? ` ${v.reason}` : ''}${lang}` : `Not done. Missing: ${v.missing || '(not said)'}${v.reason ? `\nReason: ${v.reason}` : ''}${lang}`;
}
