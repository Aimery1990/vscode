/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { stringHash } from '../../../../base/common/hash.js';
import { clearJudgeMemory, IAiJudgeStore, readJudgeVerdict, writeJudgeVerdict } from './aiJudgeCache.js';
import { IAiAgentNeed } from './aiAgentNeeds.js';
import { AI_AGENT_PERMISSIONS, AiAgentPermissionId } from './aiAgentToolGroups.js';

/*
 * CI-196 (ANYAG-0856): the permission hint of an AI Agent card, judged BY MEANING (it replaced the CI-167 word lists that
 * guessed permissions from goal words). One short model call asks whether the goal requires the agent ITSELF to do
 * things that need permissions that are not ticked. The result is cached by the text (goal, rules, unticked
 * permissions), so it is not asked again on every render. It is a hint only: it never blocks a save or a run.
 */

export const PERMISSION_HINT_CHECK = 'permissionHint';

export const PERMISSION_HINT_SYSTEM_PROMPT = [
	'You check the settings of an AI agent. Judge by meaning, not by words.',
	'Given its goal and rules and the permissions it does NOT have, list only the permissions the agent itself must use to do the goal in its run.',
	'Not needed: things the text only describes (a feature to design or build, a button of an app), things other steps or people do, or later phases.',
	// CI-202 (ANYAG-0873): the smallest permission: reading files is files.read, never commands.run
	'Name the smallest permission: reading, listing or searching files needs only files.read, never commands.run; commands.run only when the agent itself must run programs, builds, tests or scripts.',
	'Reply with JSON only: {"needs": [{"permission": "<id>", "because": "the words of the goal, short"}], "reason": "one short sentence"}'
].join('\n');

export interface IPermissionHint {
	readonly needs: readonly IAiAgentNeed[];
	readonly reason: string;
	/** The model that judged it. */
	readonly model: string;
}

/** The cache key of a hint: the texts and the unticked permissions. */
export function permissionHintKey(goal: string, rules: string, unticked: readonly AiAgentPermissionId[]): string {
	const text = `${goal.trim()}\n\u0000${rules.trim()}\n\u0000${[...unticked].sort().join(',')}`;
	return `${stringHash(text, 0).toString(36)}-${text.length}`;
}

/** The user message of the check. */
export function permissionHintRequest(goal: string, rules: string, unticked: readonly AiAgentPermissionId[]): string {
	const cut = (t: string, n: number) => t.length > n ? `${t.slice(0, n)}\n... [cut]` : t;
	const list = AI_AGENT_PERMISSIONS.filter(p => unticked.includes(p.id)).map(p => `- ${p.id}: ${p.label}. ${p.help}`).join('\n');
	return [`=== GOAL ===\n${cut(goal.trim(), 6000)}`, ...(rules.trim() ? [`=== RULES ===\n${cut(rules.trim(), 3000)}`] : []), `=== PERMISSIONS IT DOES NOT HAVE ===\n${list}`, 'Which of these must the agent itself use? JSON only.'].join('\n\n');
}

/** Reads the reply: only permissions of the unticked list count. A text: why it is not valid. */
export function parsePermissionHint(text: string, unticked: readonly AiAgentPermissionId[]): { needs: IAiAgentNeed[]; reason: string } | string {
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
	const o = v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : undefined;
	if (!o || !Array.isArray(o.needs)) {
		return 'the reply has no "needs" list';
	}
	const needs: IAiAgentNeed[] = [];
	for (const n of o.needs) {
		const id = n && typeof n === 'object' ? (n as Record<string, unknown>).permission : n;
		if (typeof id === 'string' && unticked.includes(id as AiAgentPermissionId) && !needs.some(x => x.permission === id)) {
			const because = n && typeof n === 'object' && typeof (n as Record<string, unknown>).because === 'string' ? String((n as Record<string, unknown>).because).trim() : '';
			needs.push({ permission: id as AiAgentPermissionId, because: because.length > 90 ? `${because.slice(0, 87)}...` : because });
		}
	}
	// CI-202: "Run commands" only to read a file is the wrong (too big) permission: it is "Read files"
	const cmd = needs.findIndex(n => n.permission === 'commands.run');
	if (cmd >= 0 && readingOnly(needs[cmd].because)) {
		const read = needs.findIndex(n => n.permission === 'files.read');
		if (read < 0 && unticked.includes('files.read')) {
			needs[cmd] = { permission: 'files.read', because: needs[cmd].because };
		} else {
			needs.splice(cmd, 1);
		}
	}
	const order = AI_AGENT_PERMISSIONS.map(p => p.id);
	needs.sort((a, b) => order.indexOf(a.permission) - order.indexOf(b.permission));
	return { needs, reason: typeof o.reason === 'string' ? o.reason.trim() : '' };
}

/** CI-202: a reason that is only about reading, listing or searching files (no running of programs). */
export function readingOnly(because: string): boolean {
	const t = because.toLowerCase();
	return /\b(read|reads|reading|open|opens|list|lists|search|searches|look at|load|loads|cat)\b/.test(t) && /\b(file|files|folder|folders|prompt|document|\.md|\.txt|\.json)\b|\.[a-z]{2,4}\b/.test(t)
		&& !/\b(run|runs|running|build|builds|test|tests|execute|executes|install|compile|script|scripts|command|commands|git|npm|python)\b/.test(t.replace(/\b(read|cat)\b/g, ''));
}

/** Hints already judged (by permissionHintKey): memory, and the account storage when the host gives it (aiJudgeCache.ts). */
export function cachedPermissionHint(key: string, store?: IAiJudgeStore): IPermissionHint | undefined {
	const raw = readJudgeVerdict(PERMISSION_HINT_CHECK, key, store);
	if (!raw) {
		return undefined;
	}
	try {
		const v = JSON.parse(raw) as IPermissionHint;
		return Array.isArray(v.needs) ? v : undefined;
	} catch {
		return undefined;
	}
}

export function storePermissionHint(key: string, hint: IPermissionHint, store?: IAiJudgeStore): void {
	writeJudgeVerdict(PERMISSION_HINT_CHECK, key, JSON.stringify(hint), store);
}

/** Tests only. */
export function clearPermissionHintCache(): void {
	clearJudgeMemory();
}
