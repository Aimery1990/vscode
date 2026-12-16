/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { isAgentCentralReadTool } from './agentCentralRepeatReads.js';

/*
 * CI-172 (ANYAG-0763): Agent Central must never say it changed something when it called no tool.
 *
 * Real case: in a long chat the model (qwen3.7-flash) answered "I cleared the old nodes, created 8 phases and linked
 * them" with the line "[I used these tools: anyagent_edit_workflow]" typed into its text, and made ZERO tool calls.
 * It had copied the line the history used to put into its earlier answers (agentCentralHistory.ts, before CI-172).
 *
 * The guard of one answer (one instance per answer):
 * 1. A final reply (no tool call) is FLAGGED when
 *    a. it contains a fake tool record (a line like "[I used these tools: ...]", "AI Invoking Tool", "Tool Completed
 *       Successfully", "Tool Failed:", a copy of the app's "(AnyAgent note ..." line) naming a tool this answer did not
 *       call successfully (or naming none while this answer made no successful call); or
 *    b. it claims a change (a sentence with a past-tense change verb, English or Chinese: created, changed, updated,
 *       built, drew, linked, cleared ...; in Chinese the same verbs after "already" or with the completed-action
 *       particle, see ZH_CLAIM) while this answer made no successful change-type call. Change-type = every Agent
 *       Central tool that is not a read tool (isAgentCentralReadTool, taken from the AI Agent permission grid: only
 *       the "Read" permissions are read tools).
 *    Not a claim (no false alarms): sentences that are plans or offers ("I will", "I'll", "let me"), questions ("?"),
 *    negations ("not", "didn't", "nothing") and sentences about earlier answers ("earlier", "previously", "last
 *    time"), and the same in Chinese (ZH_SKIP). After a successful change-type call, claims are never flagged.
 * 2. The first flagged reply is not accepted: the model gets FAKE_CLAIM_NUDGE (the shared loop sends it as a user
 *    message, CI-141 onAnswer) and the chat shows FAKE_CLAIM_NUDGE_SHOWN.
 * 3. A second flagged reply ends the answer: the shown answer loses its fake record lines and gets FAKE_CLAIM_WARNING
 *    under it. The AI's other text is kept as written.
 * Fake "[I used these tools: ...]" / "(AnyAgent note" lines are always removed from the shown answer (the app never
 * writes them into an answer); "AI Invoking Tool" style lines only when the answer made no tool call at all (then the
 * chat has no real tool block to confuse them with).
 */

/** What the model is told after its first reply with a fake record or an empty change claim. */
export const FAKE_CLAIM_NUDGE = 'You wrote that you changed things, but you called no tool. Nothing was changed. Call the tools now, or say plainly that you did not change anything. Never type tool records such as "[I used these tools: ...]" into your text: a tool is used only by calling it.';

/** Shown in the answer where the model was told FAKE_CLAIM_NUDGE. */
export const FAKE_CLAIM_NUDGE_SHOWN = '*(AnyAgent: the AI wrote that it changed things but called no tool, so it was asked to do the work with tools.)*';

/** Shown under an answer that still claimed changes without a tool call after the nudge. */
export const FAKE_CLAIM_WARNING = 'The AI said it changed things, but it called no tool: nothing was changed. Ask again, or say "do it now".';

/** CI-172: the rule of the Agent Central system prompt. */
export const AGENT_CENTRAL_REAL_TOOLS_RULE = `REAL WORK ONLY THROUGH TOOL CALLS:
Do real work only by calling tools. Never write tool records into your text (such as "[I used these tools: ...]", "AI Invoking Tool" or "Tool Completed Successfully"), and never say that you created, changed, built, linked or deleted something unless a tool call in THIS answer did it and succeeded. Notes in the conversation that start with "(AnyAgent note" are written by the app, not by you: never copy them. If you did not change anything, say so plainly.`;

// allow-any-unicode-next-line
const FAKE_RECORD = /\[\s*I used these tools\b|AI Invoking Tool|Tool Completed Successfully|\bTool Failed:|\(AnyAgent (?:note|record)\b|我(?:使用|调用)了(?:这些|以下)工具[:：]/i;
/** Lines the app never writes into an answer (always removed from a shown answer). */
// allow-any-unicode-next-line
const NEVER_APP_LINE = /\[\s*I used these tools\b|^\s*\(AnyAgent (?:note|record)\b|我(?:使用|调用)了(?:这些|以下)工具[:：]/i;
const TOOL_NAME = /\b(anyagent_[a-z0-9_]+|CREATE_TICKETS|GET_TICKETS?|GET_OUTPUTS|GET_PRIMITIVES_CATALOG)\b/g;

const EN_CLAIM = /\b(?:(?:I|we)(?:'ve| have| just)?|(?:has|have) been|(?:is|are|was|were) now|successfully)\s+(?:\w+\s+){0,3}?(?:created|changed|updated|built|drew|drawn|linked|connected|added|removed|deleted|cleared|set up|made|generated|modified|replaced|wired|designed|rebuilt|redrew|filled|moved|renamed|saved)\b/i;
// allow-any-unicode-next-line
const ZH_VERB = '(?:创建|新建|建立|搭建|构建|重建|修改|更新|调整|替换|清空|清除|删除|移除|添加|增加|加入|连接|链接|关联|连线|生成|绘制|画|设计|填写|填充|配置|设置|保存|完成)';
// allow-any-unicode-next-line
const ZH_CLAIM = new RegExp(`(?:已经?|成功)\\s*${ZH_VERB}|(?:已将|已把)[^。！？\\n]{0,40}?${ZH_VERB}|${ZH_VERB}(?:了|好了|完毕|完成了|起来了)`);
const EN_SKIP = /\b(?:will|I'll|we'll|going to|let me|let's|shall|should I|would you|do you want|can I|could I|plan|next|not|n't|never|nothing|no|earlier|previously|before|last time|in the previous)\b|\?/i;
// allow-any-unicode-next-line
const ZH_SKIP = /我(?:将|会|要|打算|准备|计划|可以)|将会|接下来|下一步|然后再|是否|要不要|需要我|吗|？|没有|没|未|之前|上次|刚才|以前|此前/;

/** The fake tool record lines of a text (lines the model typed that look like tool records). */
export function findFakeRecordLines(text: string): string[] {
	return String(text ?? '').split('\n').filter(l => FAKE_RECORD.test(l));
}

/** The sentences of a text that claim a change was made (see the header for what is not a claim). */
export function findChangeClaims(text: string): string[] {
	const out: string[] = [];
	// code blocks are examples, not claims
	const prose = String(text ?? '').replace(/```[\s\S]*?```/g, ' ');
	// allow-any-unicode-next-line
	for (const raw of prose.split(/(?<=[.!?。！？；;])\s*|\n+/)) {
		const s = raw.trim();
		if (!s) {
			continue;
		}
		if (EN_CLAIM.test(s) && !EN_SKIP.test(s)) {
			out.push(s);
		} else if (ZH_CLAIM.test(s) && !ZH_SKIP.test(s)) {
			out.push(s);
		}
	}
	return out;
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

/** The fake-claim guard of one Agent Central answer (see the header). */
export class AgentCentralClaimGuard {
	private readonly ok = new Map<string, number>();
	private calls = 0;
	private _state: ClaimGuardState = 'clean';

	get state(): ClaimGuardState {
		return this._state;
	}

	/** The answer still claimed changes without a tool call after the nudge: the warning is added. */
	get failed(): boolean {
		return this._state === 'failed';
	}

	/** After every tool call of the answer (blocked: not run). */
	recordCall(toolId: string, resultText: string, blocked = false): void {
		this.calls++;
		if (!blocked && !toolResultFailed(resultText)) {
			this.ok.set(toolId, (this.ok.get(toolId) ?? 0) + 1);
		}
	}

	/** Successful change-type calls of this answer. */
	get successfulChanges(): number {
		let n = 0;
		for (const [id, count] of this.ok) {
			if (!isAgentCentralReadTool(id)) {
				n += count;
			}
		}
		return n;
	}

	/** Why a final reply is flagged, or undefined. */
	check(text: string): { fakeRecords: string[]; claims: string[] } | undefined {
		const fake = findFakeRecordLines(text);
		const fakeRecords = fake.filter(line => {
			const names = [...line.matchAll(TOOL_NAME)].map(m => m[1]);
			return names.length ? names.some(n => !this.ok.has(n)) : this.ok.size === 0;
		});
		const claims = this.successfulChanges > 0 ? [] : findChangeClaims(text);
		return fakeRecords.length || claims.length ? { fakeRecords, claims } : undefined;
	}

	/**
	 * A final reply of the model (the loop's onAnswer): FAKE_CLAIM_NUDGE when it is flagged for the first time (the run
	 * goes on), else undefined (accepted; a second flagged reply marks the answer failed).
	 */
	onAnswer(text: string): string | undefined {
		const flagged = this.check(text);
		if (!flagged) {
			if (this._state === 'nudged') {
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
		const stripped = stripFakeRecordLines(text, this.calls > 0);
		return this.failed ? `${stripped}\n\n**${FAKE_CLAIM_WARNING}**` : stripped;
	}
}
