/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CARD_MODES, parseCardEffort } from './thinkingLevels.js';
import { AGENT_EFFORTS } from './agentLoop.js';
import { AI_AGENT_ANSWER_FORMATS, AI_AGENT_NO_LIMIT, AI_AGENT_SCOPES, concurrentTasksOf, CONTEXT_TOKENS_MIN, contextTokensOf } from './aiAgentConfig.js';
import { otherProblemsPlaceOf } from './otherProblems.js';
import { AI_AGENT_PERMISSIONS, PERMISSION_IDS_FOR_AI } from './aiAgentToolGroups.js';

/*
 * ANYAG-0882: the settings of an AI Agent card as an AI gives them to anyagent_edit_components, in plain names (goal,
 * rules, tools, folders, read_only_folders (those of the folders it may only read), model, thinking, auto_model, max_steps, max_tokens, time_limit_sec, concurrent_tasks, answer_format) or in the
 * stored names (agentGoal ...). Turned into the stored names; "No limit" (or 0 / null / "none") is 0. Every name the
 * card does not know is an error (nothing is changed), so a typo never silently drops a setting.
 */

const ALIASES: Readonly<Record<string, string>> = {
	goal: 'agentGoal', rules: 'agentInstructions', instructions: 'agentInstructions',
	tools: 'agentTools', permissions: 'agentTools',
	folders: 'agentFolders', read_only_folders: 'agentReadOnlyFolders', use_workspace_folder: 'agentUseWorkspaceFolder',
	model: 'targetModel', provider: 'targetProvider', credential_id: 'targetCredentialId',
	thinking: 'agentEffort', effort: 'agentEffort', thinking_strength: 'agentEffort',
	auto_model: 'agentAutoModel', choose_model_automatically: 'agentAutoModel',
	max_steps: 'agentMaxSteps', max_tokens: 'agentMaxTokens', token_limit: 'agentMaxTokens',
	time_limit_sec: 'agentTimeLimitSec', time_limit: 'agentTimeLimitSec',
	concurrent_tasks: 'agentConcurrentTasks', concurrency: 'agentConcurrentTasks', parallel: 'agentConcurrentTasks', tasks_at_the_same_time: 'agentConcurrentTasks',
	context_size: 'agentContextTokens', context_tokens: 'agentContextTokens',
	other_problems: 'agentOtherProblems', create_tickets_for_other_problems_under: 'agentOtherProblems',
	fix_new_issues: 'agentFixNewIssues', fix_new_issues_automatically: 'agentFixNewIssues',
	skills: 'agentSkills',
	answer_format: 'agentAnswerFormat', answer_schema: 'agentAnswerSchema',
	// CI-209: context_cards is no longer offered; one still sent is turned into {card title} references in the goal by
	// anyagent_edit_components (componentEditTool.ts mapAgentOps), which says so in its result
	scope: 'agentScope', context_cards: 'agentContextCards'
};

const KNOWN = new Set(['agentGoal', 'agentInstructions', 'agentContextCards', 'targetProvider', 'targetModel', 'targetCredentialId', 'agentEffort', 'agentTools', 'agentScope', 'agentMaxSteps', 'agentTimeLimitSec', 'agentMaxTokens', 'agentAnswerFormat', 'agentAnswerSchema', 'agentFolders', 'agentReadOnlyFolders', 'agentUseWorkspaceFolder', 'agentKeepEnv', 'agentAutoModel', 'agentConcurrentTasks', 'agentContextTokens', 'agentFixNewIssues', 'agentSkills', 'agentOtherProblems', 'outputVariableName', 'disabled', 'ignoreError']);
/** The settings that are one of a few words. */
const CHOICES: Readonly<Record<string, readonly string[]>> = { agentAnswerFormat: AI_AGENT_ANSWER_FORMATS, agentScope: AI_AGENT_SCOPES };
const LIMITS = new Set(['agentMaxSteps', 'agentMaxTokens', 'agentTimeLimitSec']);

/** CI-208: the stored name of an AI Agent setting named in plain words ("goal" -> agentGoal); unknown names unchanged. */
export function aiAgentStoredSettingName(name: string): string {
	const n = name.trim();
	return ALIASES[n.toLowerCase().replace(/[\s-]+/g, '_')] ?? n;
}

/** The plain names an AI may use (for the tool description). */
export const AI_AGENT_SETTING_NAMES = 'goal, rules, tools (permission IDs or their labels, e.g. "Read files"), folders, model, provider, thinking (quick / standard / deep / thorough: slow, in tasks with checks / one: one AI does all of it, a Beta; also low / medium / high / default), auto_model, max_steps, max_tokens, time_limit_sec ("No limit" or 0 = no limit), concurrent_tasks (how many tasks it may work on at the same time: 1 or more, default 2), context_size ("Default" = 200000 tokens, or a number from 50000; only when the user asks), other_problems (with thinking = one: under which ticket the program creates a ticket for each problem the agent finds that is not its task: "this" = this ticket, the default; "none" = do not create; or a ticket ID of the same workspace), skills (names of installed skills; only when the user asks for a skill by name), answer_format (text / json), scope';

function limitValue(key: string, v: unknown): number | undefined {
	if (v === null || v === undefined) {
		return AI_AGENT_NO_LIMIT;
	}
	if (typeof v === 'number' && Number.isFinite(v)) {
		return Math.max(0, Math.round(v));
	}
	if (typeof v !== 'string') {
		return undefined;
	}
	const t = v.trim().toLowerCase().replace(/,/g, '');
	if (!t || /^(no ?limit|none|unlimited|off)$/.test(t)) {
		return AI_AGENT_NO_LIMIT;
	}
	const m = /^(\d+(?:\.\d+)?)\s*([a-z]*)$/.exec(t);
	if (!m) {
		return undefined;
	}
	const n = Number(m[1]);
	const u = m[2];
	if (!u) {
		return Math.round(n);
	}
	if (key === 'agentTimeLimitSec') {
		return /^(s|sec|secs|seconds?)$/.test(u) ? Math.round(n) : /^(m|min|mins|minutes?)$/.test(u) ? Math.round(n * 60) : /^(h|hr|hours?)$/.test(u) ? Math.round(n * 3600) : undefined;
	}
	return u === 'k' ? Math.round(n * 1000) : u === 'm' ? Math.round(n * 1000000) : undefined;
}

/** The AI's settings of an AI Agent card in stored names, or the problems (nothing is changed then). */
export function aiAgentSettingsFromAi(raw: Readonly<Record<string, unknown>>): { settings: Record<string, unknown> } | { error: string } {
	const out: Record<string, unknown> = {};
	const problems: string[] = [];
	for (const [k0, v] of Object.entries(raw)) {
		const k = ALIASES[k0] ?? ALIASES[k0.toLowerCase()] ?? k0;
		if (!KNOWN.has(k)) {
			problems.push(`'${k0}' is not a setting of an AI Agent card (use: ${AI_AGENT_SETTING_NAMES})`);
			continue;
		}
		if (LIMITS.has(k)) {
			const n = limitValue(k, v);
			if (n === undefined) {
				problems.push(`'${k0}' must be a number or "No limit", not ${JSON.stringify(v)}`);
			} else {
				out[k] = n;
			}
			continue;
		}
		if (k === 'agentConcurrentTasks') {
			const n = concurrentTasksOf(v);
			if (n === undefined) {
				problems.push(`'${k0}' must be a whole number, 1 or more, not ${JSON.stringify(v)}`);
			} else {
				out[k] = n;
			}
			continue;
		}
		if (k === 'agentContextTokens') {
			const n = typeof v === 'string' && /^\s*(?:default)?\s*$/i.test(v) ? 0 : limitValue(k, v);
			if (n === undefined || contextTokensOf(n) !== n) {
				problems.push(`'${k0}' must be "Default" or a number of tokens, at least ${CONTEXT_TOKENS_MIN}, not ${JSON.stringify(v)}`);
			} else {
				out[k] = n;
			}
			continue;
		}
		if (k === 'agentOtherProblems') {
			const place = otherProblemsPlaceOf(v);
			if (!place) {
				problems.push(`'${k0}' must be "this", "none" or a ticket ID, not ${JSON.stringify(v)}`);
			} else {
				out[k] = place;
			}
			continue;
		}
		if (k === 'agentTools') {
			const list = Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[,\n]/) : [];
			const ids: string[] = [];
			for (const item of list.map(x => String(x).trim()).filter(Boolean)) {
				const p = AI_AGENT_PERMISSIONS.find(x => x.id === item || x.label.toLowerCase() === item.toLowerCase());
				if (p) {
					if (!ids.includes(p.id)) {
						ids.push(p.id);
					}
				} else {
					problems.push(`'${item}' is not a permission (use: ${PERMISSION_IDS_FOR_AI.join(', ')})`);
				}
			}
			out[k] = ids;
			continue;
		}
		if (k === 'agentEffort') {
			const e = parseCardEffort(v);
			if (!e) {
				problems.push(`thinking must be one of quick, standard, deep, ${CARD_MODES.join(', ')} (or ${AGENT_EFFORTS.join(', ')}), not ${JSON.stringify(v)}`);
			} else {
				out[k] = e;
			}
			continue;
		}
		if (Object.hasOwn(CHOICES, k)) {
			const e = String(v ?? '').trim().toLowerCase();
			if (!CHOICES[k].includes(e)) {
				problems.push(`'${k0}' must be one of ${CHOICES[k].join(', ')}`);
			} else {
				out[k] = e;
			}
			continue;
		}
		if (k === 'agentFolders' || k === 'agentReadOnlyFolders' || k === 'agentContextCards' || k === 'agentKeepEnv' || k === 'agentSkills') {
			out[k] = (Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[,\n]/) : []).map(x => String(x).trim()).filter(Boolean);
			continue;
		}
		if (k === 'agentAutoModel' || k === 'agentFixNewIssues' || k === 'agentUseWorkspaceFolder' || k === 'disabled' || k === 'ignoreError') {
			out[k] = v === true || (typeof v === 'string' && /^(true|on|yes)$/i.test(v.trim()));
			continue;
		}
		out[k] = typeof v === 'string' ? v : v === undefined || v === null ? '' : String(v);
	}
	// a model chosen by name: no automatic choice unless the AI also said so
	if (out.targetModel && out.agentAutoModel === undefined) {
		out.agentAutoModel = false;
	}
	return problems.length ? { error: `the AI Agent settings are not valid: ${problems.join('; ')}` } : { settings: out };
}
