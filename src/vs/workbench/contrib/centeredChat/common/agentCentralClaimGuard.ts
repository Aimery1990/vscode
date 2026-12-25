/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { isWindows } from '../../../../base/common/platform.js';
import { DID_MAX_CHARS, falseClaimSentence, unsureClaimSentence } from '../../aiAgent/common/completionCheck.js';
import { effectText, IChangeCalls, ICommitMade, RunEvidence } from '../../aiAgent/common/runEvidence.js';
import { isAgentCentralReadTool } from './agentCentralRepeatReads.js';

/*
 * CI-172 (ANYAG-0763): Agent Central must never say it changed something when it called no tool.
 *
 * Real case: in a long chat the model (qwen3.7-flash) answered "I cleared the old nodes, created 8 phases and linked
 * them" with the line "[I used these tools: anyagent_edit_workflow]" typed into its text, and made ZERO tool calls.
 * It had copied the line the history used to put into its earlier answers (agentCentralHistory.ts, before CI-172).
 *
 * The guard of one answer (one instance per answer). CI-196 (ANYAG-0856): only STRUCTURAL now: a final reply with a
 * fake tool record (a line in the app's own formats: "[I used these tools: ...]", "AI Invoking Tool", "Tool Completed
 * Successfully", "Tool Failed:", "(AnyAgent note ...") naming a tool this answer did not call successfully (or naming
 * none while this answer made no successful call) is sent back once with FAKE_CLAIM_NUDGE; a second one ends the answer
 * with FAKE_CLAIM_WARNING. Whether the answer claims work it did not do is judged BY MEANING by the completion check
 * (agentCentralCompletionCheck.ts); the word lists of CI-172 that guessed "claims" from sentences were removed.
 * Fake "[I used these tools: ...]" / "(AnyAgent note" lines are always removed from the shown answer; "AI Invoking
 * Tool" style lines only when the answer made no tool call at all.
 */

/** What the model is told after its first reply with a fake record or an empty change claim. */
export const FAKE_CLAIM_NUDGE = 'You typed a tool record into your text, but a tool is used only by calling it: that line did nothing. Call the tools now, or say plainly what you did not do.';

/** Shown in the answer where the model was told FAKE_CLAIM_NUDGE. */
export const FAKE_CLAIM_NUDGE_SHOWN = '*(AnyAgent: the AI typed a tool record instead of calling the tool, so it was asked to do the work with tools.)*';

/** Shown under an answer that still claimed changes without a tool call after the nudge. */
export const FAKE_CLAIM_WARNING = 'The AI typed tool records instead of calling the tools: those lines did nothing. Ask again, or say "do it now".';

/** UI-186: the start of the line under an answer that claimed a change that failed or was never made. */
export const ANSWER_CORRECTION_START = 'Correction from AnyAgent:';

/** The short reason of a failed tool result: its "error" (JSON) or its first line, at most 200 characters. */
function failureReason(text: string): string {
	const t = String(text ?? '').trim();
	let reason = t.split('\n')[0];
	if (t.startsWith('{')) {
		try {
			const parsed = JSON.parse(t);
			if (parsed && typeof parsed.error === 'string') {
				reason = parsed.error;
			}
		} catch { /* the first line */ }
	}
	reason = reason.replace(/\s+/g, ' ').trim();
	return reason.length > 200 ? `${reason.slice(0, 197)}...` : reason;
}

/**
 * UI-186 (ANYAG-0905): only the newest user message is the task. Real case: a chat summary listed an earlier request
 * (add a second AI Agent card) as the user's goal; asked for a summary, the model tried to add the card again (twice,
 * both failed) and said it was done.
 */
export const AGENT_CENTRAL_LATEST_MESSAGE_RULE = `ONLY THE NEWEST MESSAGE IS THE TASK:
Only the user's newest message is the task. Earlier requests (in the chat or its summary) are history: never redo them unless the newest message asks for it. When the newest message asks for no change (a question, a summary, an explanation), change nothing; if a change seems useful, suggest it in your answer instead.`;

/** CI-172: the rule of the Agent Central system prompt. */
export const AGENT_CENTRAL_REAL_TOOLS_RULE = `REAL WORK ONLY THROUGH TOOL CALLS:
Do real work only by calling tools. Never write tool records into your text (such as "[I used these tools: ...]", "AI Invoking Tool" or "Tool Completed Successfully"), and never say that you created, changed, built, linked or deleted something unless a tool call in THIS answer did it and succeeded. Notes in the conversation that start with "(AnyAgent note" are written by the app, not by you: never copy them. If you did not change anything, say so plainly.`;

// allow-any-unicode-next-line
const FAKE_RECORD = /\[\s*I used these tools\b|AI Invoking Tool|Tool Completed Successfully|\bTool Failed:|\(AnyAgent (?:note|record)\b|我(?:使用|调用)了(?:这些|以下)工具[:：]/i;
/** Lines the app never writes into an answer (always removed from a shown answer). */
// allow-any-unicode-next-line
const NEVER_APP_LINE = /\[\s*I used these tools\b|^\s*\(AnyAgent (?:note|record)\b|我(?:使用|调用)了(?:这些|以下)工具[:：]/i;
const TOOL_NAME = /\b(anyagent_[a-z0-9_]+|CREATE_TICKETS|GET_TICKETS?|GET_OUTPUTS|GET_PRIMITIVES_CATALOG)\b/g;

/** The fake tool record lines of a text (lines the model typed that look like tool records). */
export function findFakeRecordLines(text: string): string[] {
	return String(text ?? '').split('\n').filter(l => FAKE_RECORD.test(l));
}

/** The shown answer without its fake record lines (see the header); `anyToolCalls`: the answer made a tool call. */
export function stripFakeRecordLines(text: string, anyToolCalls: boolean): string {
	const lines = String(text ?? '').split('\n');
	const kept = lines.filter(l => !(NEVER_APP_LINE.test(l) || (!anyToolCalls && FAKE_RECORD.test(l))));
	return kept.length === lines.length ? text : kept.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** Whether a tool result says the call failed or was not run. */
export function toolResultFailed(text: string): boolean {
	const t = String(text ?? '').trim();
	if (/^(?:Tool execution error|Error:|Not run\b)/i.test(t)) {
		return true;
	}
	if (t.startsWith('{')) {
		try {
			const parsed = JSON.parse(t);
			return !!parsed && typeof parsed === 'object' && (parsed.success === false || (typeof parsed.error === 'string' && parsed.success !== true));
		} catch {
			return false;
		}
	}
	return false;
}

export type ClaimGuardState = 'clean' | 'nudged' | 'fixed' | 'failed';

/** AI-07: the tool calls of one conversation, or of the whole answer: what they really did. */
export class AgentCentralCallRecord {
	protected readonly ok = new Map<string, number>();
	protected calls = 0;
	private readonly log: string[] = [];
	/** CI-251: what the calls really changed, and the failures that were not done again */
	private readonly evidence = new RunEvidence(isWindows);

	/** After every tool call of the answer (blocked: not run). CI-251: `ran`: its arguments and what it changed. */
	recordCall(toolId: string, resultText: string, blocked = false, ran: { readonly args?: Readonly<Record<string, unknown>>; readonly files?: readonly string[]; readonly commits?: readonly ICommitMade[] } = {}): void {
		this.calls++;
		const ok = !blocked && !toolResultFailed(resultText);
		if (ok) {
			this.ok.set(toolId, (this.ok.get(toolId) ?? 0) + 1);
		}
		const read = isAgentCentralReadTool(toolId);
		this.evidence.record({ tool: toolId, args: ran.args ?? {}, text: resultText, failed: !ok, readOnly: read, files: ran.files, commits: ran.commits });
		// UI-186: a failed change says so with its error (the completion check sees a claimed change that failed)
		const why = ok ? '' : failureReason(resultText);
		const effect = ok ? effectText((ran.files ?? []).map(f => f.split(/[\\/]/).pop() ?? f), ran.commits ?? []) : '';
		this.log.push(`${read ? 'Read with' : 'Called'} ${toolId}: ${ok ? 'succeeded' : blocked ? 'not run' : 'failed'}${!ok && !read ? ' (nothing changed)' : ''}${effect ? ` (${effect})` : ''}${why ? `: ${why}` : ''}`);
	}

	/** CI-251: the calls of this answer that changed something, and the failed ones that were not done again. */
	changeCalls(): IChangeCalls {
		return this.evidence.calls();
	}

	/** CI-196: the tool calls of this answer, numbered (what the completion check is told the answer did). */
	didList(): string {
		if (!this.log.length) {
			return 'Nothing: no tool was called in this answer.';
		}
		const number = (lines: readonly string[]) => lines.map((l, i) => `${i + 1}. ${l}`).join('\n');
		if (number(this.log).length <= DID_MAX_CHARS) {
			return number(this.log);
		}
		// CI-251: a long answer: the newest first and without its reads, so the last changes are never cut off
		return `${number(this.log.filter(l => !l.startsWith('Read with')).reverse())}`;
	}
}

/** The fake-claim guard of one Agent Central answer (see the header), with the calls of all its conversations. */
export class AgentCentralClaimGuard extends AgentCentralCallRecord {
	private _state: ClaimGuardState = 'clean';
	private readonly corrections: string[] = [];
	/** UI-187: the answer rewritten into the user's language (the original text and its rewrite) */
	private rewrite: { readonly from: string; readonly to: string; readonly line: string } | undefined;
	/** CI-214: answers sent back by the reference check, as shown (with their "sent back" line) */
	private readonly sentBack: string[] = [];

	get state(): ClaimGuardState {
		return this._state;
	}

	/** The answer still claimed changes without a tool call after the nudge: the warning is added. */
	get failed(): boolean {
		return this._state === 'failed';
	}

	/** UI-186: the completion check found an untrue claim in the answer: a correction line goes under it. */
	addCorrection(claim: string, unsure = false): void {
		const line = unsure ? unsureClaimSentence(claim) : falseClaimSentence(claim);
		if (!this.corrections.includes(line)) {
			this.corrections.push(line);
		}
	}

	/**
	 * UI-187: the answer `from` was rewritten into the user's language (`to`): the shown answer has `to` in its place and
	 * `line` under it.
	 */
	setRewrite(from: string, to: string, line: string): void {
		this.rewrite = { from, to, line };
	}

	/**
	 * CI-214 (ANYAG-0920): the reference check sent this answer back (`shown`: its text as shown, with the line that says
	 * so): the shown answer drops it when a corrected answer came after it, so the user sees one answer, not the first one
	 * plus a second summary (the check's step rows keep what happened).
	 */
	replaceSentBack(shown: string): void {
		if (shown.trim()) {
			this.sentBack.push(shown);
		}
	}

	/** Why a final reply is flagged (fake tool records), or undefined. */
	check(text: string): { fakeRecords: string[] } | undefined {
		const fake = findFakeRecordLines(text);
		const fakeRecords = fake.filter(line => {
			const names = [...line.matchAll(TOOL_NAME)].map(m => m[1]);
			return names.length ? names.some(n => !this.ok.has(n)) : this.ok.size === 0;
		});
		return fakeRecords.length ? { fakeRecords } : undefined;
	}

	/**
	 * A final reply of the model (the loop's onAnswer): FAKE_CLAIM_NUDGE when it is flagged for the first time (the run
	 * goes on), else undefined (accepted; a second flagged reply marks the answer failed).
	 */
	onAnswer(text: string): string | undefined {
		const flagged = this.check(text);
		if (!flagged) {
			// (an answer that is written once more can be right after two that were not)
			if (this._state !== 'clean') {
				this._state = 'fixed';
			}
			return undefined;
		}
		if (this._state === 'clean') {
			this._state = 'nudged';
			return FAKE_CLAIM_NUDGE;
		}
		this._state = 'failed';
		return undefined;
	}

	/** The answer as shown and saved: fake record lines removed, FAKE_CLAIM_WARNING under it when it failed. */
	finishAnswer(text: string): string {
		let kept = text;
		// the last one first: an earlier one is followed by it (kept when nothing came after it)
		for (const sent of [...this.sentBack].reverse()) {
			const at = kept.lastIndexOf(sent);
			// only when an answer came after it (else the sent-back answer is all there is and stays)
			if (at >= 0 && kept.slice(at + sent.length).trim()) {
				kept = `${kept.slice(0, at)}${kept.slice(at + sent.length).replace(/^\s+/, '')}`;
			}
		}
		let stripped = stripFakeRecordLines(kept, this.calls > 0);
		if (this.rewrite) {
			// UI-187: the answer in the user's language in place of the one in another language (its last place)
			const at = stripped.lastIndexOf(this.rewrite.from);
			stripped = at >= 0 && this.rewrite.from
				? `${stripped.slice(0, at)}${this.rewrite.to}${stripped.slice(at + this.rewrite.from.length)}\n\n${this.rewrite.line}`
				: `${stripped}\n\n${this.rewrite.to}\n\n${this.rewrite.line}`;
		}
		// UI-186: the corrections of untrue claims, in the same bold warning line as FAKE_CLAIM_WARNING
		const lines = [...(this.failed ? [FAKE_CLAIM_WARNING] : []), ...this.corrections.map(c => `${ANSWER_CORRECTION_START} ${c}`)];
		return lines.length ? `${stripped}\n\n${lines.map(l => `**${l}**`).join('\n\n')}` : stripped;
	}
}
