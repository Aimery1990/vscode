/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CardEffort, cardEffortLabel, parseCardEffort } from './thinkingLevels.js';
import { IIntentTimeline, readIntentTimeline } from './intentPlan.js';
import { IOtherProblemsRecord, OTHER_PROBLEMS_HERE, otherProblemsPlaceOf, pickOtherProblems } from './otherProblems.js';
import { AgentStopReason, describeStopReason, IAgentUsage } from './agentLoop.js';
import { IAiAgentChange } from './aiAgentChanges.js';
import { INotRun } from './notRun.js';
import { IAiAgentProgress, IAiAgentRoundTotals, IJobRecord, pickAiAgentProgress, pickJobRecord, pickTotals, progressOfRecord } from './aiAgentProgress.js';
import { AI_AGENT_PERMISSION_IDS, AiAgentPermissionId, DEFAULT_AI_AGENT_PERMISSIONS, hasCodingPermission, normalizePermissions, PERMISSION_IDS_FOR_AI } from './aiAgentToolGroups.js';
import { durationText } from '../../workspacesExplorer/common/durationText.js';
import { isWrittenCallsError, withoutBlock } from './writtenCalls.js';

/*
 * CI-140: settings, defaults, limits and the stored result of the AI Agent card (`ai_agent`). The template keeps the
 * settings as flat ICustomField properties; a ticket keeps its own settings and the last result as one JSON object
 * (customMetadata["<card title>"]); a ticket setting that is set wins over the template.
 */

export type AiAgentScope = 'ticket' | 'children' | 'workspace';
export type AiAgentAnswerFormat = 'text' | 'json';

export const AI_AGENT_SCOPES: readonly AiAgentScope[] = ['ticket', 'children', 'workspace'];
/** The words of each "Tickets the agent may change" choice (the card panel, the problem texts and AnyAgent Web). */
export const AI_AGENT_SCOPE_LABELS: Readonly<Record<AiAgentScope, string>> = { ticket: 'This ticket', children: 'This ticket and its children', workspace: 'Whole workspace' };
export const AI_AGENT_ANSWER_FORMATS: readonly AiAgentAnswerFormat[] = ['text', 'json'];

export const AI_AGENT_DEFAULTS = {
	agentEffort: 'medium' as CardEffort,
	agentTools: DEFAULT_AI_AGENT_PERMISSIONS,
	agentScope: 'children' as AiAgentScope,
	// CI-170 (ANYAG-0752): 20 / 600 s / 400000 -> 40 / 1200 s / 800000 (cards that store their own values keep them).
	// CI-191 (ANYAG-0842): every limit is the user's choice; 0 = No limit. Steps and tokens: No limit by default (a card
	// that never set them now has none).
	// AI-18 (ANYAG-1125): the time limit of a card that sets none is 2 hours on a paid model (it was 1200 s: a run ended
	// before it had a result), and none on the user's own server (withOwnServerLimits). A new card stores no number.
	agentMaxSteps: 0,
	agentTimeLimitSec: 7200,
	agentMaxTokens: 0,
	agentAnswerFormat: 'text' as AiAgentAnswerFormat,
	agentConcurrentTasks: 2 as number,
	/** AI-98: 0: Default (DEFAULT_FOLD_AT_TOKENS), the same for every model. */
	agentContextTokens: 0 as number,
	// CI-313: under the ticket of the card
	agentOtherProblems: OTHER_PROBLEMS_HERE as string,
	// CI-321
	agentFixNewIssues: true as boolean
} as const;

/** AI-07: "Concurrent tasks": how many tasks of a run may be worked on at the same time. A whole number from 1, as large as the user likes; undefined: it is none. */
export function concurrentTasksOf(value: unknown): number | undefined {
	const n = num(value);
	return n !== undefined && n >= 1 ? Math.round(n) : undefined;
}

/** AI-98: "Context size" is at least so many tokens: about 17,000 are in every request, and with little room beside them a run folds all the time. */
export const CONTEXT_TOKENS_MIN = 50_000;

/** AI-98: "Context size": the tokens at which the earlier steps are folded into notes, as large as the user likes; 0: Default; undefined: it is none. */
export function contextTokensOf(value: unknown): number | undefined {
	const n = num(value);
	return n === undefined || n < 0 ? undefined : n && Math.max(CONTEXT_TOKENS_MIN, Math.round(n));
}

/** CI-191: the value of a limit that is set to "No limit". */
export const AI_AGENT_NO_LIMIT = 0;

/** CI-191: "no upper bound" of a limit's range (steps and tokens: the number the user typed is used as it is). */
export const AI_AGENT_NO_MAX = Number.MAX_SAFE_INTEGER;

/**
 * CI-191: the ranges of a limit that is set to a number (0 = No limit is always allowed). Limits are the user's own
 * choice: steps and tokens have only a minimum, the time limit is at most 24 hours. The same with any permissions.
 */
export const AI_AGENT_LIMITS = {
	agentMaxSteps: { min: 1, max: AI_AGENT_NO_MAX },
	agentTimeLimitSec: { min: 10, max: 86400 },
	agentMaxTokens: { min: 10000, max: AI_AGENT_NO_MAX }
} as const;

/** CI-188: the limits of a card that may use files or commands; CI-191: the same as every card's now. */
export const AI_AGENT_CODING_LIMITS = AI_AGENT_LIMITS;

export type AiAgentLimitRanges = { readonly [K in 'agentMaxSteps' | 'agentTimeLimitSec' | 'agentMaxTokens']: { readonly min: number; readonly max: number } };

/** CI-188: the limit ranges of a card with these permissions (higher with Files or Commands ticked). */
export function aiAgentLimitsFor(permissions: readonly string[]): AiAgentLimitRanges {
	return hasCodingPermission(permissions) ? AI_AGENT_CODING_LIMITS : AI_AGENT_LIMITS;
}

/** A tool result longer than this is cut before the model reads it. */
export const AI_AGENT_TOOL_RESULT_LIMIT = 20000;
/** A tool result kept in the trace is cut to this (UI-173: once the run's trace is over AI_AGENT_TRACE_BUDGET). */
export const AI_AGENT_TRACE_RESULT_LIMIT = 2000;
/**
 * UI-173 (ANYAG-0840): the characters of step texts (results, arguments, thinking, said) a run's trace keeps in full.
 * Up to it, each text is kept as the model saw it (at most AI_AGENT_TOOL_RESULT_LIMIT), so Copy on a step copies it
 * whole; after it, texts are cut to AI_AGENT_TRACE_RESULT_LIMIT, so the ticket value stays small.
 */
export const AI_AGENT_TRACE_BUDGET = 120000;

/** UI-173: the length a new step text is kept at, with `usedChars` already kept in the run's trace. */
export function traceTextLimit(usedChars: number): number {
	// the model's text may end with the note of how much was cut for it: room for that note too
	return usedChars < AI_AGENT_TRACE_BUDGET ? AI_AGENT_TOOL_RESULT_LIMIT + AI_AGENT_TRACE_RESULT_LIMIT : AI_AGENT_TRACE_RESULT_LIMIT;
}

/** The settings keys (the same names on the template and in the ticket value). */
export const AI_AGENT_CONFIG_KEYS = [
	// CI-209: 'agentContextCards' (the old "Cards the agent can read") is no longer a setting: a card's value is given
	// to the agent by writing {card title} in the goal; an old list is turned into such references (migrateAiAgentContextCards)
	'agentGoal', 'agentInstructions', 'targetProvider', 'targetModel', 'targetCredentialId',
	'agentEffort', 'agentTools', 'agentScope', 'agentMaxSteps', 'agentTimeLimitSec', 'agentMaxTokens', 'agentAnswerFormat', 'agentAnswerSchema',
	// CI-163 / CI-194: the old "Use workspace memory" switch. CI-197: no longer shown or written; a card that has it keeps
	// it (read only) until its ticks are changed, and effectiveAiAgentConfig turns it into the "Read memory" tick
	'useWorkspaceMemory',
	// CI-197: 2 = the ticks were saved after CI-197 ("Read memory" is the one memory control; the old switch is not read)
	'agentToolsVersion',
	// CI-169: which permissions the AI that built the workflow ticked, and why (shown under "Tools the agent may use")
	'agentToolsGrantedBy',
	// CI-170: the limits the AI that built the workflow set, and why (shown under "Limits")
	'limitsSetBy',
	// CI-188: "Folders the agent may use" (the workspace folder unless turned off, plus these) and the environment
	// variables passed to its commands although their names look like secrets
	// CI-276: those of the folders that may only be read (the others can be changed)
	'agentFolders', 'agentReadOnlyFolders', 'agentUseWorkspaceFolder', 'agentKeepEnv',
	// CI-193: "Choose the model automatically by task" (default on)
	'agentAutoModel',
	// AI-07: "Concurrent tasks"
	'agentConcurrentTasks',
	// AI-98: "Context size"
	'agentContextTokens',
	// CI-313: "Create tickets for other problems under"
	'agentOtherProblems',
	// CI-321: "Fix new issues automatically"
	'agentFixNewIssues',
	// CI-210: "Skills"
	'agentSkills',
	// CI-321: 'program': the goal was written by the program from an issue a card found: it is not the user's words
	'agentGoalBy'
] as const;
export type AiAgentConfigKey = typeof AI_AGENT_CONFIG_KEYS[number];

/** The keys a run writes into the ticket value. */
export const AI_AGENT_RUN_KEYS = ['output', 'trace', 'usage', 'stopReason', 'notices', 'lastExecuted', 'error', 'steps', 'toolCalls', 'durationMs', 'model', 'provider', 'changes'] as const;
/**
 * AI-07: the other keys of its record. An AI that writes a value back as it read it has them too; they are not described
 * to it. (A key of the record that is in neither list is a compile error.)
 */
export const AI_AGENT_OTHER_RUN_KEYS: readonly string[] = Object.keys({
	usedSettings: true, goalNotReached: true, fullRun: true, trimmed: true, progress: true, round: true, allRounds: true, whatWasDone: true, wrappedUp: true, intent: true, job: true, protectedLeftOut: true, otherProblems: true, startedAt: true
} satisfies Record<Exclude<keyof IAiAgentRunRecord, typeof AI_AGENT_RUN_KEYS[number]>, true>);

export interface IAiAgentConfig {
	agentGoal?: string;
	agentInstructions?: string;
	/**
	 * CI-209: only read from cards saved before CI-209 (the old "Cards the agent can read"); never shown or written.
	 * migrateAiAgentContextCards turns it into visible {card title} references in the goal.
	 */
	agentContextCards?: string[];
	targetProvider?: string;
	targetModel?: string;
	targetCredentialId?: string;
	agentEffort?: CardEffort;
	agentTools?: AiAgentPermissionId[];
	agentScope?: AiAgentScope;
	agentMaxSteps?: number;
	agentTimeLimitSec?: number;
	agentMaxTokens?: number;
	agentAnswerFormat?: AiAgentAnswerFormat;
	agentAnswerSchema?: string;
	/**
	 * CI-163 / CI-194: the old "Use workspace memory" switch (only read; CI-197: never written for AI Agent cards).
	 * effectiveAiAgentConfig turns it into the "Read memory" tick of a card saved before CI-197.
	 */
	useWorkspaceMemory?: boolean;
	/** CI-197: AI_AGENT_TOOLS_VERSION when agentTools was saved after CI-197 (then the old switch is not read). */
	agentToolsVersion?: number;
	/** CI-169: the permissions the AI that built the workflow ticked, and why (a record for people; never a permission itself). */
	agentToolsGrantedBy?: IAiAgentToolGrant[];
	/** CI-170: the limits the AI that built the workflow set, and why (a record for people). */
	limitsSetBy?: ILimitsRecord;
	/** CI-188: folders (file system paths) the file and command tools may use besides the workspace folder. */
	agentFolders?: string[];
	/** CI-276: the folders of agentFolders set to "Read only" (one that is not here can be changed, also in cards saved before). */
	agentReadOnlyFolders?: string[];
	/** CI-188: the workspace folder of the ticket is a folder the agent may use (default true). CI-253: false: it may still read it. */
	agentUseWorkspaceFolder?: boolean;
	/** CI-188: environment variables passed on to its commands although their names look like secrets. */
	agentKeepEnv?: string[];
	/** CI-193: "Choose the model automatically by task" (default true): look-ups and summaries use the key's Fast model. */
	agentAutoModel?: boolean;
	/** AI-07: "Concurrent tasks" (default 2). */
	agentConcurrentTasks?: number;
	/** AI-98: "Context size" in tokens (0: Default). */
	agentContextTokens?: number;
	/** CI-313: "Create tickets for other problems under": 'this', 'none', or the ID or Ticket Path of a ticket. */
	agentOtherProblems?: string;
	/** CI-321: "Fix new issues automatically" (missing: on). */
	agentFixNewIssues?: boolean;
	/** CI-210: the picked skills, each as "name (where it is from)" (skillRef in contrib/skills). */
	agentSkills?: string[];
	/** CI-321: the goal was written by the program from an issue: nothing is filled into it, and it allows nothing. */
	agentGoalBy?: 'program';
}

/**
 * CI-170 (ANYAG-0752): the limits (steps, time, tokens; timeouts of other cards) an AI set on a card while building the
 * workflow, with why. Shown on the AI Agent card while the values are still the ones it set.
 */
export interface ILimitsRecord {
	readonly by: string;
	readonly because: string;
	readonly at: string;
	/** The setting names and the values the AI set, e.g. {"agentMaxSteps": 60}. */
	readonly values: Readonly<Record<string, number>>;
	/** CI-176: the AI asked for less than the default without the user asking; the default was kept (values hold it). */
	readonly adjusted?: readonly { readonly field: string; readonly asked: number; readonly now: number }[];
}

export function normalizeLimitsRecord(value: unknown): ILimitsRecord | undefined {
	if (!isRecord(value) || !isRecord(value.values)) {
		return undefined;
	}
	const values: Record<string, number> = {};
	for (const [k, v] of Object.entries(value.values)) {
		if (typeof v === 'number' && Number.isFinite(v)) {
			values[k] = v;
		}
	}
	const adjusted = Array.isArray(value.adjusted)
		? value.adjusted.filter((a): a is { field: string; asked: number; now: number } => isRecord(a) && typeof a.field === 'string' && typeof a.asked === 'number' && typeof a.now === 'number')
			.map(a => ({ field: a.field, asked: a.asked, now: a.now }))
		: [];
	return Object.keys(values).length === 0 ? undefined : {
		by: typeof value.by === 'string' && value.by ? value.by : 'AI', because: typeof value.because === 'string' ? value.because : '', at: typeof value.at === 'string' ? value.at : '', values,
		...(adjusted.length ? { adjusted } : {})
	};
}

/** CI-176 (ANYAG-0781): the AI Agent limits; an AI may set them only when the user asked (floorAiSetAgentLimits). */
export const AI_AGENT_LIMIT_KEYS = ['agentMaxSteps', 'agentTimeLimitSec', 'agentMaxTokens'] as const;
export type AiAgentLimitKey = typeof AI_AGENT_LIMIT_KEYS[number];

/** CI-176: the reason recorded when the AI set limits without saying why. */
export const NO_LIMITS_REASON = 'no reason given';

/** CI-176: one limit an AI asked for and the user did not: it is not used. `now`: what counts instead. */
export interface IAiLimitAdjustment {
	readonly field: string;
	readonly asked: number;
	readonly now: number;
	readonly why: string;
}

function limitNumber(value: unknown): number | undefined {
	const n = typeof value === 'number' ? value : typeof value === 'string' && /^\s*\d+(\.\d+)?\s*$/.test(value) ? Number(value) : NaN;
	return Number.isFinite(n) ? n : undefined;
}

/**
 * CI-176: whether the user's words (user_said) ask for this lower limit: they hold the number, for the time also as
 * minutes ("4 minutes", "4 min", or the Chinese for minutes), for tokens also as thousands ("300k", "300 thousand", or Chinese units).
 */
export function userAskedForLimit(userSaid: string | undefined, key: string, value: number): boolean {
	const text = (userSaid ?? '').toLowerCase().replace(/(\d),(?=\d{3}\b)/g, '$1');
	if (!text.trim()) {
		return false;
	}
	if (value === AI_AGENT_NO_LIMIT) {
		// CI-191 / CI-196: the calling AI judged that the user's quoted words ask for no limit (no word list here)
		return true;
	}
	const num = (n: number, unit = '') => new RegExp(`(^|[^\\d.])${String(n).replace('.', '\\.')}${unit ? `\\s*(${unit})` : '(?![\\d.])'}`).test(text);
	if (num(value)) {
		return true;
	}
	if (key === 'agentTimeLimitSec' && value % 60 === 0 && num(value / 60, 'min|minute|\\u5206\\u949f|\\u5206')) {
		return true;
	}
	if (key === 'agentMaxTokens' && value % 1000 === 0 && num(value / 1000, 'k|thousand|\\u5343')) {
		return true;
	}
	return key === 'agentMaxTokens' && value % 10000 === 0 && num(value / 10000, '\\u4e07');
}

/**
 * CI-176 (ANYAG-0781): the AI Agent limits an AI writes. A limit is the user's choice (CI-191; AI-18: the time too): each
 * of `keys` that is an AI Agent limit and not the value it had before (`before`; re-sending a person's own value sets
 * nothing) is only kept when `userSaid` quotes the user asking for it. Else steps and tokens have no limit, and the time
 * is what it was before; a card that had none stores none, so that the built-in rule counts (AI_AGENT_DEFAULTS, and no
 * limit on the user's own server). Changes `target` in place; returns what was not used, which values the user asked
 * for, and the keys that hold nothing the AI set (`leftOut`).
 */
export function floorAiSetAgentLimits(target: Record<string, unknown>, keys: readonly string[], options: { userSaid?: string; before?: Record<string, unknown>; howToKeep?: string } = {}): { adjusted: IAiLimitAdjustment[]; userAsked: string[]; leftOut: string[] } {
	const adjusted: IAiLimitAdjustment[] = [];
	const userAsked: string[] = [];
	const leftOut: string[] = [];
	for (const key of keys) {
		if (!(AI_AGENT_LIMIT_KEYS as readonly string[]).includes(key)) {
			continue;
		}
		const asked = limitNumber(target[key]);
		// UI-183: a negative number is no limit at all: it is left for the value check, which refuses it with the allowed values
		if (asked === undefined || asked < 0 || (options.before && limitNumber(options.before[key]) === asked)) {
			continue;
		}
		const keep = options.howToKeep ?? 'give user_said quoting the user';
		if (key !== 'agentTimeLimitSec' && asked === AI_AGENT_NO_LIMIT) {
			continue;
		}
		if (userAskedForLimit(options.userSaid, key, asked)) {
			userAsked.push(key);
			continue;
		}
		if (key === 'agentTimeLimitSec') {
			const before = limitNumber(options.before?.[key]);
			if (before === undefined) {
				delete target[key];
			} else {
				target[key] = before;
			}
			leftOut.push(key);
			adjusted.push({
				field: key, asked, now: before ?? AI_AGENT_DEFAULTS.agentTimeLimitSec,
				why: `the time limit is the user's choice, and the user did not ask for ${asked === AI_AGENT_NO_LIMIT ? 'no limit' : 'one'}: ${before === undefined ? 'none is stored, so a run has none on the user\'s own server and 2 hours on a paid model' : 'the card keeps the one it had'} (to set it, ${keep})`
			});
			continue;
		}
		target[key] = AI_AGENT_NO_LIMIT;
		adjusted.push({ field: key, asked, now: AI_AGENT_NO_LIMIT, why: `steps and tokens have no limit unless the user asks for one (to keep ${asked}, ${keep})` });
	}
	return { adjusted, userAsked, leftOut };
}

/**
 * CI-176: an AI Agent card value an AI tool writes on a ticket (anyagent_create_ticket custom_values /
 * anyagent_update_ticket /Custom/<card>: a JSON object or its text). Takes out `user_said` / `limits_reason` (not
 * stored), applies floorAiSetAgentLimits against the ticket's `stored` value, and records the limits on the value
 * (limitsSetBy, shown on the card). Returns the value in the form it came (object or JSON text) and what was raised.
 */
export function floorAiAgentCardValue(value: unknown, stored: unknown): { value: unknown; adjusted: IAiLimitAdjustment[] } {
	const parse = (v: unknown): Record<string, unknown> | undefined => {
		if (isRecord(v)) {
			return { ...v };
		}
		if (typeof v === 'string' && v.trim().startsWith('{')) {
			try {
				const o = JSON.parse(v);
				return isRecord(o) ? o : undefined;
			} catch {
				return undefined;
			}
		}
		return undefined;
	};
	const obj = parse(value);
	if (!obj) {
		return { value, adjusted: [] };
	}
	const text = (k: string) => obj[k] === undefined || obj[k] === null ? '' : String(obj[k]).replace(/\s+/g, ' ').trim();
	const userSaid = text('user_said');
	const reason = text('limits_reason');
	const hadExtra = Object.prototype.hasOwnProperty.call(obj, 'user_said') || Object.prototype.hasOwnProperty.call(obj, 'limits_reason');
	delete obj.user_said;
	delete obj.limits_reason;
	const before = parse(stored) ?? {};
	const given = AI_AGENT_LIMIT_KEYS.filter(k => limitNumber(obj[k]) !== undefined && limitNumber(obj[k]) !== limitNumber(before[k]));
	const floor = floorAiSetAgentLimits(obj, given, { userSaid, before, howToKeep: 'add "user_said" with the user\'s words to the card value' });
	const set = given.filter(k => !floor.leftOut.includes(k));
	if (set.length > 0) {
		const values: Record<string, number> = {};
		for (const k of set) {
			values[k] = limitNumber(obj[k])!;
		}
		const adjusted = floor.adjusted.filter(a => set.some(k => k === a.field)).map(a => ({ field: a.field, asked: a.asked, now: a.now }));
		obj.limitsSetBy = { by: 'AI', because: reason || (floor.userAsked.length ? `the user said "${userSaid}"` : NO_LIMITS_REASON), at: new Date().toISOString(), values, ...(adjusted.length ? { adjusted } : {}) };
	}
	if (given.length === 0 && !hadExtra) {
		return { value, adjusted: [] };
	}
	return { value: typeof value === 'string' ? JSON.stringify(obj) : obj, adjusted: floor.adjusted };
}

/** CI-176: "30 steps", "240 s", "100000 tokens": a limit value in words for people. */
export function describeAgentLimit(key: string, value: number): string {
	if (value === AI_AGENT_NO_LIMIT && (AI_AGENT_LIMIT_KEYS as readonly string[]).includes(key)) {
		return key === 'agentMaxSteps' ? 'no step limit' : key === 'agentTimeLimitSec' ? 'no time limit' : 'no token limit';
	}
	return key === 'agentMaxSteps' ? `${value} steps` : key === 'agentTimeLimitSec' ? `${value} s` : key === 'agentMaxTokens' ? `${value} tokens` : `${key} ${value}`;
}

/**
 * CI-176: the card's "Limits set by ..." line: what the AI set (with why) and what it asked for below the defaults
 * that was not used. Only values still on the card count (`current`). Empty when nothing applies.
 */
export function describeLimitsRecord(rec: ILimitsRecord | undefined, current: (key: string) => number | undefined): string {
	if (!rec) {
		return '';
	}
	const who = /workflow builder/i.test(rec.by) ? 'the AI that built this workflow' : 'an AI';
	const adjusted = (rec.adjusted ?? []).filter(a => current(a.field) === a.now);
	const set = Object.entries(rec.values).filter(([k, v]) => current(k) === v && !adjusted.some(a => a.field === k));
	const parts: string[] = [];
	if (set.length) {
		parts.push(`Limits set by ${who}: ${set.map(([k, v]) => describeAgentLimit(k, v)).join(', ')} - ${rec.because || NO_LIMITS_REASON}.`);
	}
	if (adjusted.length) {
		parts.push(`${set.length ? 'It' : `${who.charAt(0).toUpperCase()}${who.slice(1)}`} asked for less (${adjusted.map(a => describeAgentLimit(a.field, a.asked)).join(', ')}) without the user asking for it, so the defaults were kept: ${adjusted.map(a => describeAgentLimit(a.field, a.now)).join(', ')}.`);
	}
	return parts.join(' ');
}

/**
 * CI-169 (ANYAG-0751): one permission an AI ticked on the card while building the workflow (anyagent_edit_workflow).
 * Shown on the card ("Ticked by the AI that built this workflow: Create tickets - the goal says ..."). The record of a
 * permission goes away when it is unticked. Only a record: what the agent may do is always agentTools.
 */
export interface IAiAgentToolGrant {
	readonly permission: AiAgentPermissionId;
	/** Who ticked it, e.g. "AI (workflow builder)". */
	readonly by: string;
	/** Why, in plain words: 'the goal says "create a ticket"' or 'you said "..."'. */
	readonly because: string;
	/** When (ISO time). */
	readonly at: string;
}

/** CI-169: the grant records of `value` that are well formed (others are dropped). */
export function normalizeToolGrants(value: unknown): IAiAgentToolGrant[] {
	if (!Array.isArray(value)) {
		return [];
	}
	const out: IAiAgentToolGrant[] = [];
	for (const g of value) {
		if (!isRecord(g)) {
			continue;
		}
		const permission = normalizePermissions([g.permission])[0];
		if (!permission || out.some(o => o.permission === permission)) {
			continue;
		}
		out.push({ permission, by: typeof g.by === 'string' && g.by.trim() ? g.by : 'AI', because: typeof g.because === 'string' ? g.because : '', at: typeof g.at === 'string' ? g.at : '' });
	}
	return out;
}

/** The settings a run uses: every setting has a value. */
export interface IResolvedAiAgentConfig {
	readonly agentGoal: string;
	readonly agentInstructions: string;
	readonly targetProvider?: string;
	readonly targetModel?: string;
	readonly targetCredentialId?: string;
	readonly agentEffort: CardEffort;
	readonly agentTools: readonly AiAgentPermissionId[];
	readonly agentScope: AiAgentScope;
	/** CI-191: undefined = No limit (the same for the time and the token limit). */
	readonly agentMaxSteps?: number;
	readonly agentTimeLimitSec?: number;
	readonly agentMaxTokens?: number;
	readonly agentAnswerFormat: AiAgentAnswerFormat;
	readonly agentAnswerSchema: string;
	readonly agentFolders: readonly string[];
	readonly agentReadOnlyFolders: readonly string[];
	readonly agentUseWorkspaceFolder: boolean;
	readonly agentKeepEnv: readonly string[];
	/** CI-193 */
	readonly agentAutoModel: boolean;
	readonly agentConcurrentTasks: number;
	readonly agentContextTokens: number;
	readonly agentOtherProblems: string;
	readonly agentFixNewIssues: boolean;
	readonly agentSkills: readonly string[];
	readonly agentGoalBy?: 'program';
}

/** CI-188: the folders a run may use: the workspace folder (unless turned off) and the added folders, without repeats. */
export function aiAgentAllowedFolders(config: Pick<IResolvedAiAgentConfig, 'agentFolders' | 'agentUseWorkspaceFolder'>, workspaceFolder: string | undefined): string[] {
	const out: string[] = [];
	for (const f of [...(config.agentUseWorkspaceFolder && workspaceFolder ? [workspaceFolder] : []), ...config.agentFolders]) {
		const t = f.trim().replace(/[/\\]+$/, '') || f.trim();
		if (t && !out.includes(t)) {
			out.push(t);
		}
	}
	return out;
}

/**
 * CI-253: the folders a run may read beyond those: the workspace of its ticket (or of its workflow node), always. Empty
 * when it is one of the allowed folders already, or no workspace is known.
 */
export function aiAgentReadFolders(config: Pick<IResolvedAiAgentConfig, 'agentFolders' | 'agentUseWorkspaceFolder'>, workspaceFolder: string | undefined): string[] {
	const ws = workspaceFolder?.trim().replace(/[/\\]+$/, '');
	return !ws || aiAgentAllowedFolders(config, workspaceFolder).includes(ws) ? [] : [ws];
}

/** One line of a run's step list. */
export interface IAiAgentTraceEntry {
	readonly step: number;
	readonly kind: 'tool' | 'blocked' | 'thinking' | 'notice' | 'text';
	/** tool / blocked: the tool ID. */
	readonly tool?: string;
	/** tool / blocked: the arguments (masked, cut). */
	readonly args?: string;
	/** tool: the result; blocked: why it was not run; thinking / notice / text: the text. UI-173: kept as the model saw it while the trace is under AI_AGENT_TRACE_BUDGET, then cut to 2 KB. */
	readonly text?: string;
	readonly isError?: boolean;
	readonly durationMs?: number;
	/** CI-246 blocked: who or what stopped the call (steps saved before CI-246 have none: see notRunOf). */
	readonly notRun?: INotRun;
	/**
	 * CI-193: a step of a sub-task (anyagent_explore) of the step `step`: the tool that ran the sub-task, the model that
	 * made this step and the sub-task's own step number. The entries of one call follow that call's own entry.
	 */
	readonly sub?: { readonly tool: string; readonly model: string; readonly step: number };
}

export interface IAiAgentUsageRecord extends IAgentUsage {
	/** CI-193: the tokens per model name (the selected model, the Fast model of look-ups and notes). */
	readonly byModel?: Readonly<Record<string, IAgentUsage>>;
	readonly total: number;
	/** CI-191: the tokens that counted toward the token limit (cached input counts as one fifth). */
	readonly towardLimit?: number;
}

/** What a run stores (and the card shows). */
export interface IAiAgentRunRecord {
	readonly output: unknown;
	readonly trace: readonly IAiAgentTraceEntry[];
	readonly usage: IAiAgentUsageRecord;
	readonly stopReason: AgentStopReason;
	readonly notices: readonly string[];
	readonly lastExecuted: string;
	/** CI-357: when this run began (`lastExecuted`: when it ended). Missing in older records: see runStartAndEnd. */
	readonly startedAt?: string;
	readonly steps: number;
	readonly toolCalls: number;
	readonly durationMs: number;
	readonly model?: string;
	readonly provider?: string;
	/** CI-236: the line the card shows: the provider / model, key, thinking and limits the run really used. */
	readonly usedSettings?: string;
	readonly error?: string;
	/** CI-141: what the run really changed (from successful tool results only, see aiAgentChanges.ts). */
	readonly changes?: readonly IAiAgentChange[];
	/**
	 * CI-167: the run ended but did not reach its goal (the agent said so, or a needed change did not happen): the card
	 * failed with a reported error result, which "Ignore error" may ignore (unlike a provider error or a limit).
	 */
	readonly goalNotReached?: boolean;
	/**
	 * UI-173: a workflow node's record only (compactAiAgentRecordForNode): where the full record of the same run is kept
	 * (`<workflow ticket>/.agents/ai_agent_runs/<node>-<card>.json`) and its run id, so Copy copies the full steps.
	 */
	readonly fullRun?: { readonly file: string; readonly id: string };
	/** UI-173: a workflow node's record only: some step texts were shortened to keep the canvas file small. */
	readonly trimmed?: boolean;
	/**
	 * CI-191: the run stopped before it finished (limit, Stop, error): what "Continue" goes on from. Undefined: nothing
	 * to continue (the run finished, or it was a workflow node).
	 */
	readonly progress?: IAiAgentProgress;
	/** CI-191: the round of this run (1: started with Run; 2 and up: Continue). */
	readonly round?: number;
	/** CI-191: the totals of all rounds up to this one (only when round > 1). */
	readonly allRounds?: IAiAgentRoundTotals;
	/** CI-191: a stopped run: what it did, written from its steps (numbered lines). */
	readonly whatWasDone?: string;
	/** CI-191: the limit the run was close to when the AI was told to finish. */
	readonly wrappedUp?: string;
	/** UI-188: how the agent worked on its Goal: the items it understood, their order and the steps per item. */
	readonly intent?: IIntentTimeline;
	/** AI-07: the job of the run; all of it is in the run log (browser/orchestration/savedJob.ts). Undefined: a run from before the agent engine. */
	readonly job?: IJobRecord;
	/** CI-272: what came from protected locations was left out when this was saved (results from before CI-264 have no such mark). */
	readonly protectedLeftOut?: boolean;
	/** CI-313: the tickets made for problems that were not the task. */
	readonly otherProblems?: IOtherProblemsRecord;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === 'object' && !Array.isArray(value);
}

function str(value: unknown): string | undefined {
	return typeof value === 'string' ? value : undefined;
}

function num(value: unknown): number | undefined {
	if (typeof value === 'number' && Number.isFinite(value)) {
		return value;
	}
	if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value.trim()))) {
		return Number(value.trim());
	}
	return undefined;
}

function enumOf<T extends string>(value: unknown, allowed: readonly T[]): T | undefined {
	const v = typeof value === 'string' ? value.trim().toLowerCase() : '';
	return allowed.find(a => a === v);
}

/** The settings found in `source` (a template field or a ticket value); keys that are not set stay undefined. */
export function pickAiAgentConfig(source: unknown): IAiAgentConfig {
	if (!isRecord(source)) {
		return {};
	}
	const out: IAiAgentConfig = {};
	if (str(source.agentGoal) !== undefined) { out.agentGoal = str(source.agentGoal); }
	if (str(source.agentInstructions) !== undefined) { out.agentInstructions = str(source.agentInstructions); }
	if (Array.isArray(source.agentContextCards)) { out.agentContextCards = source.agentContextCards.filter((v): v is string => typeof v === 'string' && !!v.trim()); }
	if (str(source.targetProvider)) { out.targetProvider = str(source.targetProvider); }
	if (str(source.targetModel)) { out.targetModel = str(source.targetModel); }
	if (str(source.targetCredentialId)) { out.targetCredentialId = str(source.targetCredentialId); }
	const effort = parseCardEffort(source.agentEffort);
	if (effort) { out.agentEffort = effort; }
	if (source.agentTools !== undefined && source.agentTools !== null) { out.agentTools = normalizePermissions(source.agentTools); }
	const scope = enumOf(source.agentScope, AI_AGENT_SCOPES);
	if (scope) { out.agentScope = scope; }
	const steps = num(source.agentMaxSteps);
	if (steps !== undefined) { out.agentMaxSteps = steps; }
	const time = num(source.agentTimeLimitSec);
	if (time !== undefined) { out.agentTimeLimitSec = time; }
	const tokens = num(source.agentMaxTokens);
	if (tokens !== undefined) { out.agentMaxTokens = tokens; }
	const format = enumOf(source.agentAnswerFormat, AI_AGENT_ANSWER_FORMATS);
	if (format) { out.agentAnswerFormat = format; }
	if (str(source.agentAnswerSchema) !== undefined) { out.agentAnswerSchema = str(source.agentAnswerSchema); }
	if (typeof source.useWorkspaceMemory === 'boolean' || source.useWorkspaceMemory === 'true' || source.useWorkspaceMemory === 'false') { out.useWorkspaceMemory = source.useWorkspaceMemory === true || source.useWorkspaceMemory === 'true'; }
	const version = num(source.agentToolsVersion);
	if (version !== undefined) { out.agentToolsVersion = version; }
	const grants = normalizeToolGrants(source.agentToolsGrantedBy);
	if (grants.length > 0) { out.agentToolsGrantedBy = grants; }
	const limits = normalizeLimitsRecord(source.limitsSetBy);
	if (limits) { out.limitsSetBy = limits; }
	const list = (v: unknown) => (Array.isArray(v) ? v : typeof v === 'string' && v.trim() ? v.split(/\n|,/) : []).map(x => String(x ?? '').trim()).filter(Boolean);
	if (source.agentFolders !== undefined && source.agentFolders !== null) { out.agentFolders = list(source.agentFolders); }
	if (source.agentReadOnlyFolders !== undefined && source.agentReadOnlyFolders !== null) { out.agentReadOnlyFolders = list(source.agentReadOnlyFolders); }
	if (typeof source.agentUseWorkspaceFolder === 'boolean' || source.agentUseWorkspaceFolder === 'true' || source.agentUseWorkspaceFolder === 'false') { out.agentUseWorkspaceFolder = source.agentUseWorkspaceFolder === true || source.agentUseWorkspaceFolder === 'true'; }
	if (source.agentKeepEnv !== undefined && source.agentKeepEnv !== null) { out.agentKeepEnv = list(source.agentKeepEnv); }
	if (typeof source.agentAutoModel === 'boolean' || source.agentAutoModel === 'true' || source.agentAutoModel === 'false') { out.agentAutoModel = source.agentAutoModel === true || source.agentAutoModel === 'true'; }
	const tasks = concurrentTasksOf(source.agentConcurrentTasks);
	if (tasks !== undefined) { out.agentConcurrentTasks = tasks; }
	const context = contextTokensOf(source.agentContextTokens);
	if (context !== undefined) { out.agentContextTokens = context; }
	const otherProblems = otherProblemsPlaceOf(source.agentOtherProblems);
	if (otherProblems) { out.agentOtherProblems = otherProblems; }
	if (typeof source.agentFixNewIssues === 'boolean' || source.agentFixNewIssues === 'true' || source.agentFixNewIssues === 'false') { out.agentFixNewIssues = source.agentFixNewIssues === true || source.agentFixNewIssues === 'true'; }
	if (source.agentSkills !== undefined && source.agentSkills !== null) { out.agentSkills = list(source.agentSkills); }
	if (source.agentGoalBy === 'program') { out.agentGoalBy = 'program'; }
	return out;
}

/** CI-191: a limit as a run uses it: 0 (or less) = No limit = undefined; a number is kept within its range. */
function clampLimit(value: number | undefined, fallback: number, range: { min: number; max: number }): number | undefined {
	const v = value === undefined ? fallback : Math.round(value);
	return v <= AI_AGENT_NO_LIMIT ? undefined : Math.min(range.max, Math.max(range.min, v));
}

/** CI-197: the version of agentTools saved after "Read memory" became the one memory control. */
export const AI_AGENT_TOOLS_VERSION = 2;

function withMemoryRead(tools: readonly AiAgentPermissionId[], on: boolean): AiAgentPermissionId[] {
	const set = new Set<AiAgentPermissionId>(tools);
	if (on) { set.add('memory.read'); } else { set.delete('memory.read'); }
	return AI_AGENT_PERMISSION_IDS.filter(id => set.has(id));
}

/**
 * CI-197: one settings source's own permission list: a list saved after CI-197 as it is; a list saved before it gets
 * "Read memory" unless the old "Use workspace memory" switch was explicitly off (the switch was on by default, CI-194).
 * Undefined: the source has no list.
 */
function ownTicks(c: IAiAgentConfig): AiAgentPermissionId[] | undefined {
	if (!c.agentTools) {
		return undefined;
	}
	if ((c.agentToolsVersion ?? 0) >= AI_AGENT_TOOLS_VERSION || c.useWorkspaceMemory === false) {
		return [...c.agentTools];
	}
	return withMemoryRead(c.agentTools, true);
}

/**
 * CI-197: the permissions a card has (the ticks shown and used): the ticket's own list, else the template's, else the
 * defaults (with Read memory). An old switch of the ticket (no list of its own) or of the template (no list) still turns
 * Read memory on or off, as the switch did before.
 */
export function aiAgentTicks(template: IAiAgentConfig, ticket: IAiAgentConfig): AiAgentPermissionId[] {
	const own = ownTicks(ticket);
	if (own) {
		return own;
	}
	const fromTemplate = ownTicks(template);
	let tools = fromTemplate ?? [...AI_AGENT_DEFAULTS.agentTools];
	if (!fromTemplate && template.useWorkspaceMemory !== undefined) {
		tools = withMemoryRead(tools, template.useWorkspaceMemory);
	}
	if (ticket.useWorkspaceMemory !== undefined) {
		tools = withMemoryRead(tools, ticket.useWorkspaceMemory);
	}
	return tools;
}

/**
 * CI-197: after an AI wrote AI Agent card settings (`card`, the stored card with `patch` applied; anyagent_edit_workflow,
 * anyagent_generate_custom_module, a ticket value): the old switch is turned into the Read memory tick and removed, and a
 * list is saved as a CI-197 list. A list the patch gives is kept as given (the patch's switch, if any, still sets Read);
 * a list stored before CI-197 is first given its Read tick from the old switch. `card` is changed in place.
 */
export function settleAiAgentMemoryTicks(card: Record<string, unknown>, patch: Readonly<Record<string, unknown>> = card): void {
	const patchSwitch = pickAiAgentConfig({ useWorkspaceMemory: patch.useWorkspaceMemory }).useWorkspaceMemory;
	const stored = pickAiAgentConfig(card);
	let tools: AiAgentPermissionId[] | undefined;
	if (patch.agentTools !== undefined && patch.agentTools !== null) {
		tools = normalizePermissions(card.agentTools);
	} else if (stored.agentTools !== undefined || stored.useWorkspaceMemory !== undefined) {
		tools = aiAgentTicks(stored, {});
	}
	if (patchSwitch !== undefined) {
		tools = withMemoryRead(tools ?? [...AI_AGENT_DEFAULTS.agentTools], patchSwitch);
	}
	delete card.useWorkspaceMemory;
	if (tools) {
		card.agentTools = tools;
		card.agentToolsVersion = AI_AGENT_TOOLS_VERSION;
	}
}

/**
 * CI-197: a ticket value an AI writes to an AI Agent card (JSON object or its text): with its own agentTools, the old
 * switch is turned into the Read memory tick and the list is saved as a CI-197 list. Without agentTools it is returned
 * as it is (an old switch there still turns Read memory on or off over the template's ticks, see aiAgentTicks).
 */
export function settleAiAgentMemoryInValue(value: unknown): unknown {
	let obj: Record<string, unknown> | undefined;
	if (isRecord(value)) {
		obj = { ...value };
	} else if (typeof value === 'string' && value.trim().startsWith('{')) {
		try {
			const parsed = JSON.parse(value);
			obj = isRecord(parsed) ? parsed : undefined;
		} catch {
			obj = undefined;
		}
	}
	if (!obj || obj.agentTools === undefined || obj.agentTools === null || !Array.isArray(obj.agentTools)) {
		return value;
	}
	settleAiAgentMemoryTicks(obj);
	return typeof value === 'string' ? JSON.stringify(obj) : obj;
}

/** CI-209: a name as {name} references are matched (case and runs of white space ignored). */
function refKey(name: string): string {
	return name.trim().replace(/\s+/g, ' ').toLowerCase();
}

/** CI-209: the names written as {name} (or {{name}} / @{name}) in a text. */
export function referencedNamesOf(text: string): string[] {
	const out: string[] = [];
	const re = /@?\{\{?([^{}]+)\}?\}/g;
	let m: RegExpExecArray | null;
	while ((m = re.exec(text)) !== null) {
		out.push(m[1].trim());
	}
	return out;
}

/**
 * CI-209: `goal` with a `{title}` reference for each of `titles` it does not reference yet: after a blank line, one per
 * line (the way an old "Cards the agent can read" list is shown in the goal).
 */
export function goalWithCardReferences(goal: string, titles: readonly string[]): string {
	const have = new Set(referencedNamesOf(goal).map(refKey));
	const add: string[] = [];
	for (const t of titles) {
		const k = refKey(t);
		if (k && !have.has(k)) {
			have.add(k);
			add.push(`{${t.trim()}}`);
		}
	}
	if (!add.length) {
		return goal;
	}
	const base = goal.replace(/\s+$/, '');
	return base ? `${base}\n\n${add.join('\n')}` : add.join('\n');
}

/**
 * CI-209: the goal after "Use a card's result": `{title}` put in at the cursor (`selection`, the selected text
 * replaced), or, when the goal never had the cursor (undefined), on a new line at the end. `caret` is where the cursor
 * goes (after the reference).
 */
export function insertCardReference(goal: string, title: string, selection: { readonly start: number; readonly end: number } | undefined): { value: string; caret: number } {
	const ref = `{${title.trim()}}`;
	if (selection) {
		const start = Math.max(0, Math.min(goal.length, selection.start));
		const end = Math.max(start, Math.min(goal.length, selection.end));
		// a space on a side where the reference would touch a letter (e.g. "Summarize {Build log}the build")
		const before = start > 0 && !/\s/.test(goal[start - 1]) ? ' ' : '';
		// allow-any-unicode-next-line
		const after = end < goal.length && !/[\s.,;:!?)\]}，。；：！？）]/.test(goal[end]) ? ' ' : '';
		const piece = before + ref + after;
		return { value: goal.slice(0, start) + piece + goal.slice(end), caret: start + before.length + ref.length };
	}
	const base = goal.replace(/\s+$/, '');
	const value = base ? `${base}\n${ref}` : ref;
	return { value, caret: value.length };
}

/**
 * CI-209: takes the old card list an AI may still send (context_cards / agentContextCards, on the card or in its
 * `config`) out of `card` and returns the titles; undefined when none was sent.
 */
export function takeOldContextCards(card: Record<string, unknown>): string[] | undefined {
	let found: string[] | undefined;
	const take = (o: Record<string, unknown>) => {
		for (const k of ['agentContextCards', 'context_cards', 'contextCards']) {
			if (o[k] !== undefined) {
				const v = o[k];
				const list = (Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[,\n]/) : []).map(x => String(x ?? '').trim()).filter(Boolean);
				found = [...(found ?? []), ...list];
				delete o[k];
			}
		}
	};
	take(card);
	if (isRecord(card.config)) {
		take(card.config);
	}
	return found;
}

/**
 * CI-209: the old "Cards the agent can read" list (agentContextCards) as visible {card title} references in the goal,
 * giving the agent the same card values as before (the ticket's list won over the template's, even an empty one; a
 * ticket without its own goal used the template's). The returned configs have no agentContextCards; a ticket gets
 * its own goal only when its list differs from the template's.
 */
export function migrateAiAgentContextCards(template: IAiAgentConfig, ticket: IAiAgentConfig): { template: IAiAgentConfig; ticket: IAiAgentConfig } {
	if (template.agentContextCards === undefined && ticket.agentContextCards === undefined) {
		return { template, ticket };
	}
	const tplCards = template.agentContextCards ?? [];
	const tpl: IAiAgentConfig = { ...template };
	delete tpl.agentContextCards;
	if (tplCards.length) {
		tpl.agentGoal = goalWithCardReferences(template.agentGoal ?? '', tplCards);
	}
	const ownCards = ticket.agentContextCards;
	const own: IAiAgentConfig = { ...ticket };
	delete own.agentContextCards;
	const cards = ownCards ?? tplCards;
	const ownGoal = typeof ticket.agentGoal === 'string' && ticket.agentGoal.trim() !== '';
	if (ownGoal) {
		own.agentGoal = goalWithCardReferences(ticket.agentGoal!, cards);
	} else if (ownCards !== undefined) {
		const goal = goalWithCardReferences(template.agentGoal ?? '', cards);
		if (goal !== (tpl.agentGoal ?? '')) {
			own.agentGoal = goal;
		}
	}
	return { template: tpl, ticket: own };
}

/**
 * CI-209: what a ticket value saves as agentContextCards: an empty list (= "none of the template's") while the template
 * still has an old list and the ticket has its own goal, which already holds those references (migrateAiAgentContextCards
 * put them there), so they are not added again; otherwise nothing (the list is dropped).
 */
export function ticketContextCardsMarker(template: IAiAgentConfig, ticketGoal: unknown): string[] | undefined {
	return (template.agentContextCards?.length ?? 0) > 0 && typeof ticketGoal === 'string' && ticketGoal.trim() !== '' ? [] : undefined;
}

/** The settings a run uses: the ticket's own settings win over the template's; then the defaults. */
/**
 * CI-206: the settings a card's settings panel shows: the card's own (template / Freestyle structure) with each setting
 * the ticket value sets (not empty) on top, the same rule a run uses (effectiveAiAgentConfig), so the panel never shows
 * less than the run uses. The model, provider and key go together (a ticket that chose a model keeps its own).
 */
export function shownAiAgentConfig(template0: IAiAgentConfig, ticket0: IAiAgentConfig): IAiAgentConfig {
	const { template, ticket } = migrateAiAgentContextCards(template0, ticket0);
	const out: IAiAgentConfig = { ...template };
	for (const [k, v] of Object.entries(ticket)) {
		if (v !== undefined && !(typeof v === 'string' && v.trim() === '')) {
			Reflect.set(out, k, v);
		}
	}
	if (ticket.targetModel || ticket.targetProvider || ticket.targetCredentialId) {
		out.targetModel = ticket.targetModel;
		out.targetProvider = ticket.targetProvider;
		out.targetCredentialId = ticket.targetCredentialId;
	}
	return out;
}

/**
 * CI-236: settings that belong together: when the card's own settings set any of `decide`, all of `members` come from
 * the card (a model with its provider and key; the ticks with their version, old memory switch and who ticked them).
 */
const FREESTYLE_SETTING_GROUPS: readonly { readonly decide: readonly (keyof IAiAgentConfig)[]; readonly members: readonly (keyof IAiAgentConfig)[] }[] = [
	{ decide: ['targetProvider', 'targetModel', 'targetCredentialId'], members: ['targetProvider', 'targetModel', 'targetCredentialId'] },
	{ decide: ['agentTools', 'useWorkspaceMemory'], members: ['agentTools', 'agentToolsVersion', 'useWorkspaceMemory', 'agentToolsGrantedBy'] }
];

/** CI-236: every key of an AI Agent card's settings (with the old card list, read only). */
const ALL_AI_AGENT_SETTING_KEYS: readonly (keyof IAiAgentConfig)[] = [...AI_AGENT_CONFIG_KEYS, 'agentContextCards'];

function isSetValue(v: unknown): boolean {
	return v !== undefined && v !== null && !(typeof v === 'string' && v.trim() === '');
}

/**
 * CI-236 (ANYAG-0995): a Freestyle ticket's AI Agent card has one set of settings: its own (the structure,
 * freestyle_schema.json, set in its Component settings dialog and its panel). Settings an older version (or an AI tool
 * before CI-206) copied into the card's ticket value never win over them: a value setting is used only where the
 * structure has none (nothing it set is lost). `fromValue` is that part: what the value still adds.
 */
export function freestyleAiAgentSettings(structure: IAiAgentConfig, value: IAiAgentConfig): { config: IAiAgentConfig; fromValue: IAiAgentConfig } {
	const config: IAiAgentConfig = { ...structure };
	const fromValue: IAiAgentConfig = {};
	const take = (k: keyof IAiAgentConfig) => {
		if (isSetValue(value[k])) {
			Reflect.set(config, k, value[k]);
			Reflect.set(fromValue, k, value[k]);
		}
	};
	const grouped = new Set<keyof IAiAgentConfig>();
	for (const g of FREESTYLE_SETTING_GROUPS) {
		g.members.forEach(k => grouped.add(k));
		if (!g.decide.some(k => isSetValue(structure[k]))) {
			g.members.forEach(take);
		}
	}
	for (const k of ALL_AI_AGENT_SETTING_KEYS) {
		if (!grouped.has(k) && k !== 'limitsSetBy' && !isSetValue(structure[k])) {
			take(k);
		}
	}
	// who set the limits: the structure's record; else the value's, only for the limits the value still sets
	if (!structure.limitsSetBy && value.limitsSetBy) {
		const values = Object.fromEntries(Object.entries(value.limitsSetBy.values).filter(([k]) => !isSetValue(Reflect.get(structure, k))));
		if (Object.keys(values).length) {
			config.limitsSetBy = { ...value.limitsSetBy, values };
			fromValue.limitsSetBy = config.limitsSetBy;
		}
	}
	return { config, fromValue };
}

/**
 * CI-236: the settings a card's panel shows and a run uses: a Freestyle ticket's card (`freestyle`) with its one set of
 * settings ({@link freestyleAiAgentSettings}), a template ticket's card with the ticket value over the template.
 */
export function cardAiAgentConfig(field: IAiAgentConfig, value: IAiAgentConfig, freestyle: boolean): IAiAgentConfig {
	return freestyle ? shownAiAgentConfig(freestyleAiAgentSettings(field, value).config, {}) : shownAiAgentConfig(field, value);
}

/**
 * CI-236: a card's ticket value without its settings (only the run's output, steps, progress ... stay), for a Freestyle
 * card whose settings are saved in the structure. `keep`: settings that stay in the value.
 */
export function aiAgentValueWithoutSettings(value: Readonly<Record<string, unknown>>, keep: IAiAgentConfig = {}): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	const keys = new Set<string>(ALL_AI_AGENT_SETTING_KEYS);
	for (const [k, v] of Object.entries(value)) {
		if (!keys.has(k)) {
			out[k] = v;
		}
	}
	for (const [k, v] of Object.entries(keep)) {
		if (isSetValue(v)) {
			out[k] = v;
		}
	}
	return out;
}

/**
 * CI-236: writes `config` as the card's own settings into a structure field (`field`, changed in place): every setting
 * key is replaced, an unset one removed; the other keys of the field (id, label, type, Enabled ...) stay.
 */
export function setAiAgentSettingsOnField(field: object, config: IAiAgentConfig): void {
	for (const k of ALL_AI_AGENT_SETTING_KEYS) {
		const v = config[k];
		if (isSetValue(v)) {
			Reflect.set(field, k, v);
		} else {
			Reflect.deleteProperty(field, k);
		}
	}
}

/**
 * CI-236: a Freestyle card's settings after an AI wrote a new ticket value for it (anyagent_update_ticket): the card's
 * current settings (structure, with what the old value still adds) with the settings the new value gives on top (a
 * model, provider or key given replaces all three; ticks given replace the ticks with their version and record).
 * The caller saves them in the structure and keeps only the run's keys in the value.
 */
export function freestyleSettingsAfterValueWrite(structure: IAiAgentConfig, oldValue: IAiAgentConfig, written: IAiAgentConfig): IAiAgentConfig {
	const out: IAiAgentConfig = { ...freestyleAiAgentSettings(structure, oldValue).config };
	for (const g of FREESTYLE_SETTING_GROUPS) {
		if (g.decide.some(k => isSetValue(written[k]))) {
			g.members.forEach(k => Reflect.deleteProperty(out, k));
		}
	}
	for (const [k, v] of Object.entries(written)) {
		if (isSetValue(v)) {
			Reflect.set(out, k, v);
		}
	}
	return out;
}

/** CI-236: the settings of a card run that decide what it costs and how long it may go (model, thinking, limits). */
export interface IAiAgentRunSettings {
	readonly provider?: string;
	readonly model?: string;
	readonly credentialId?: string;
	readonly effort: string;
	/** undefined: No limit. */
	readonly maxSteps?: number;
	readonly timeLimitSec?: number;
	readonly maxTokens?: number;
}

export function aiAgentRunSettingsOf(c: Pick<IResolvedAiAgentConfig, 'targetProvider' | 'targetModel' | 'targetCredentialId' | 'agentEffort' | 'agentMaxSteps' | 'agentTimeLimitSec' | 'agentMaxTokens'>): IAiAgentRunSettings {
	return {
		provider: c.targetProvider || undefined, model: c.targetModel || undefined, credentialId: c.targetCredentialId || undefined, effort: c.agentEffort,
		maxSteps: c.agentMaxSteps, timeLimitSec: c.agentTimeLimitSec, maxTokens: c.agentMaxTokens
	};
}

/** CI-236: the limits in plain words ("no step limit, 600 s, no token limit"). */
function limitsWords(s: Pick<IAiAgentRunSettings, 'maxSteps' | 'timeLimitSec' | 'maxTokens'>): string {
	const one = (key: AiAgentLimitKey, v: number | undefined) => describeAgentLimit(key, v ?? AI_AGENT_NO_LIMIT);
	return [one('agentMaxSteps', s.maxSteps), one('agentTimeLimitSec', s.timeLimitSec), one('agentMaxTokens', s.maxTokens)].join(', ');
}

/** CI-273: a stored strength as the card shows it ("Quick", "Standard", "Deep", "Thorough", "One AI (Beta)", "Model default"). */
function thinkingWord(effort: string): string {
	const known = parseCardEffort(effort);
	return known ? cardEffortLabel(known) : effort;
}

/** CI-236: the settings of a run in plain words: "custom-openai / gpu-llm, thinking Deep, no step limit, ...". */
export function describeAiAgentRunSettings(s: IAiAgentRunSettings): string {
	const model = s.model || s.provider ? `${s.provider || 'the key\'s provider'} / ${s.model || 'the key\'s first model'}` : 'the default model';
	return `${model}, thinking ${thinkingWord(s.effort)}, ${limitsWords(s)}`;
}

/**
 * CI-236 (ANYAG-0995): the safety net of a card run: what the run would use against what the card's settings panel
 * shows. Different: the run must not start (never a silent switch to another model); the error names both. Undefined:
 * the same.
 */
export function aiAgentRunSettingsMismatch(cardTitle: string, shown: IAiAgentRunSettings, run: IAiAgentRunSettings): string | undefined {
	const keys: (keyof IAiAgentRunSettings)[] = ['provider', 'model', 'credentialId', 'effort', 'maxSteps', 'timeLimitSec', 'maxTokens'];
	const differs = keys.filter(k => (shown[k] ?? undefined) !== (run[k] ?? undefined));
	if (!differs.length) {
		return undefined;
	}
	return `AI Agent '${cardTitle}' was not started: it would run with ${describeAiAgentRunSettings(run)}, but its settings show ${describeAiAgentRunSettings(shown)}. Open the card's settings, check them and save, then run it again.`;
}

/**
 * CI-236: the line a card shows when its run starts: the provider and model it really uses (after the key and the
 * automatic choice are resolved), the key, the thinking strength (CI-273: "Model default" for a model whose levels are not
 * known: nothing is sent) and the limits.
 */
export function aiAgentRunStartLine(used: { readonly provider: string; readonly model: string; readonly keyName?: string; readonly thinkingKnown?: boolean }, c: Pick<IResolvedAiAgentConfig, 'agentEffort' | 'agentMaxSteps' | 'agentTimeLimitSec' | 'agentMaxTokens'>): string {
	return `This run uses ${used.provider} / ${used.model}${used.keyName ? ` (key ${used.keyName})` : ''}, thinking ${thinkingWord(used.thinkingKnown === false ? 'default' : c.agentEffort)}, limits: ${limitsWords({ maxSteps: c.agentMaxSteps, timeLimitSec: c.agentTimeLimitSec, maxTokens: c.agentMaxTokens })}.`;
}

export function effectiveAiAgentConfig(template0: IAiAgentConfig, ticket0: IAiAgentConfig): IResolvedAiAgentConfig {
	// CI-209: an old "Cards the agent can read" list is a {card title} reference in the goal (the panel shows the same)
	const { template, ticket } = migrateAiAgentContextCards(template0, ticket0);
	const pick = <K extends keyof IAiAgentConfig>(key: K): IAiAgentConfig[K] => {
		const own = ticket[key];
		const isEmpty = own === undefined || (typeof own === 'string' && own.trim() === '');
		return isEmpty ? template[key] : own;
	};
	// CI-197: "Read memory" is the one memory control; a card saved before it gets the tick from the old switch
	const tools = aiAgentTicks(template, ticket);
	// CI-188: Files / Commands ticked: higher limits are allowed
	const ranges = aiAgentLimitsFor(tools);
	// a ticket that chose another model keeps its own provider / model / credential together
	const ownModel = !!(ticket.targetModel || ticket.targetProvider || ticket.targetCredentialId);
	return {
		agentGoal: pick('agentGoal') ?? '',
		agentInstructions: pick('agentInstructions') ?? '',
		targetProvider: ownModel ? ticket.targetProvider : template.targetProvider,
		targetModel: ownModel ? ticket.targetModel : template.targetModel,
		targetCredentialId: ownModel ? ticket.targetCredentialId : template.targetCredentialId,
		agentEffort: pick('agentEffort') ?? AI_AGENT_DEFAULTS.agentEffort,
		agentTools: tools,
		agentScope: pick('agentScope') ?? AI_AGENT_DEFAULTS.agentScope,
		agentMaxSteps: clampLimit(pick('agentMaxSteps'), AI_AGENT_DEFAULTS.agentMaxSteps, ranges.agentMaxSteps),
		agentTimeLimitSec: clampLimit(pick('agentTimeLimitSec'), AI_AGENT_DEFAULTS.agentTimeLimitSec, ranges.agentTimeLimitSec),
		agentMaxTokens: clampLimit(pick('agentMaxTokens'), AI_AGENT_DEFAULTS.agentMaxTokens, ranges.agentMaxTokens),
		agentAnswerFormat: pick('agentAnswerFormat') ?? AI_AGENT_DEFAULTS.agentAnswerFormat,
		agentAnswerSchema: pick('agentAnswerSchema') ?? '',
		// CI-188: a ticket that lists its own folders uses them (not added to the template's)
		agentFolders: pick('agentFolders') ?? [],
		agentReadOnlyFolders: pick('agentReadOnlyFolders') ?? [],
		agentUseWorkspaceFolder: pick('agentUseWorkspaceFolder') ?? true,
		agentKeepEnv: pick('agentKeepEnv') ?? [],
		// CI-193: on unless the card (or its template) turned it off
		agentAutoModel: pick('agentAutoModel') ?? true,
		agentConcurrentTasks: pick('agentConcurrentTasks') ?? AI_AGENT_DEFAULTS.agentConcurrentTasks,
		agentContextTokens: pick('agentContextTokens') ?? AI_AGENT_DEFAULTS.agentContextTokens,
		agentOtherProblems: pick('agentOtherProblems') ?? AI_AGENT_DEFAULTS.agentOtherProblems,
		agentFixNewIssues: pick('agentFixNewIssues') ?? AI_AGENT_DEFAULTS.agentFixNewIssues,
		agentSkills: pick('agentSkills') ?? [],
		...(pick('agentGoalBy') ? { agentGoalBy: 'program' as const } : {})
	};
}

/**
 * CI-245 (ANYAG-1005): the step limit a card's run view shows ("Step x of N"): the limit its run uses, from the card's
 * own setting, its template's and then AI_AGENT_DEFAULTS, with the same range rule. 0: No limit (no "of N").
 */
export function shownAiAgentMaxSteps(template: IAiAgentConfig, ticket: IAiAgentConfig = {}): number {
	return effectiveAiAgentConfig(template, ticket).agentMaxSteps ?? AI_AGENT_NO_LIMIT;
}

/** CI-212: the limits a card (or its template) holds as numbers (undefined: none set; 0: "No limit"). */
export type IAiAgentLimitsSetByCard = Pick<IResolvedAiAgentConfig, AiAgentLimitKey>;

/** CI-212: see {@link IAiAgentLimitsSetByCard}. The ticket's own value wins over the template's, as in {@link effectiveAiAgentConfig}. */
export function aiAgentLimitsSetByCard(template: IAiAgentConfig, ticket: IAiAgentConfig): IAiAgentLimitsSetByCard {
	const pick = (key: AiAgentLimitKey) => {
		const v = ticket[key] ?? template[key];
		return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
	};
	return { agentMaxSteps: pick('agentMaxSteps'), agentTimeLimitSec: pick('agentTimeLimitSec'), agentMaxTokens: pick('agentMaxTokens') };
}

/**
 * CI-212 (ANYAG-0904): the limits of a card run whose model runs on the user's own server (no per-token cost): a limit
 * the card did not set is No limit (undefined), whatever the default; a number the user typed stays. AI-18: the time
 * limit too.
 */
export function withOwnServerLimits<T extends IAiAgentLimitsSetByCard>(config: T, setByCard: IAiAgentLimitsSetByCard | undefined, ownServer: boolean): T {
	if (!ownServer) {
		return config;
	}
	return {
		...config,
		agentMaxSteps: setByCard?.agentMaxSteps === undefined ? undefined : config.agentMaxSteps,
		agentTimeLimitSec: setByCard?.agentTimeLimitSec === undefined ? undefined : config.agentTimeLimitSec,
		agentMaxTokens: setByCard?.agentMaxTokens === undefined ? undefined : config.agentMaxTokens
	};
}

/** Problems of settings written by the AI or a person (empty list: fine). Used by the ticket value check. */
export function aiAgentConfigProblems(value: Readonly<Record<string, unknown>>): string[] {
	const problems: string[] = [];
	// CI-188: Files / Commands in agentTools allow higher limits (a value without agentTools: the default permissions)
	const coding = hasCodingPermission(normalizePermissions(value.agentTools ?? DEFAULT_AI_AGENT_PERMISSIONS));
	const range = (key: keyof typeof AI_AGENT_LIMITS) => {
		const raw = value[key];
		if (raw === undefined || raw === null || raw === '') {
			return;
		}
		const n = num(raw);
		const r = coding ? AI_AGENT_CODING_LIMITS[key] : AI_AGENT_LIMITS[key];
		// CI-191: 0 = No limit; steps and tokens have no upper bound
		if (n === undefined || (n !== AI_AGENT_NO_LIMIT && (n < r.min || n > r.max))) {
			problems.push(`'${key}' must be 0 (no limit) or ${r.max === AI_AGENT_NO_MAX ? `at least ${r.min}` : `a number from ${r.min} to ${r.max}`} (got ${JSON.stringify(raw)})`);
		}
	};
	range('agentMaxSteps');
	range('agentTimeLimitSec');
	range('agentMaxTokens');
	const tasks = value.agentConcurrentTasks;
	if (tasks !== undefined && tasks !== null && tasks !== '' && concurrentTasksOf(tasks) === undefined) {
		problems.push(`'agentConcurrentTasks' must be a whole number, 1 or more (got ${JSON.stringify(tasks)})`);
	}
	const context = value.agentContextTokens;
	if (context !== undefined && context !== null && context !== '' && (contextTokensOf(context) ?? Number.NaN) !== num(context)) {
		problems.push(`'agentContextTokens' must be 0 (Default) or a whole number of tokens, at least ${CONTEXT_TOKENS_MIN} (got ${JSON.stringify(context)})`);
	}
	const otherProblems = value.agentOtherProblems;
	if (otherProblems !== undefined && otherProblems !== null && otherProblems !== '' && !otherProblemsPlaceOf(otherProblems)) {
		problems.push(`'agentOtherProblems' must be 'this' (this ticket), 'none' (do not create) or a ticket ID (got ${JSON.stringify(otherProblems)})`);
	}
	if (value.agentTools !== undefined && value.agentTools !== null) {
		// CI-143: the permission IDs of the grid (tickets.read ...); anything else is an error that lists them
		const known = PERMISSION_IDS_FOR_AI.join(', ');
		if (!Array.isArray(value.agentTools)) {
			problems.push(`'agentTools' must be a list of permission IDs (${known})`);
		} else {
			const unknown = value.agentTools.filter(raw => !AI_AGENT_PERMISSION_IDS.includes(String(raw ?? '').trim().toLowerCase() as AiAgentPermissionId));
			if (unknown.length > 0) {
				problems.push(`'agentTools' has unknown permission ID${unknown.length === 1 ? '' : 's'} ${unknown.map(u => JSON.stringify(u)).join(', ')}. Use these IDs: ${known}`);
			}
		}
	}
	for (const key of ['agentGoal', 'agentInstructions'] as const) {
		if (typeof value[key] === 'string' && /\{\{\s*credential:/i.test(value[key] as string)) {
			problems.push(`'${key}' must not contain a credential reference: an AI Agent cannot receive credentials`);
		}
	}
	return problems;
}

/** A goal / rules text that names a credential: never sent to the model. */
export function hasCredentialReference(text: string): boolean {
	return /\{\{\s*credential:/i.test(text || '');
}

/** The stored ticket value: the ticket's settings plus the last run record (when there is one). */
export function buildAiAgentTicketValue(config: IAiAgentConfig, run: IAiAgentRunRecord | undefined): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const key of AI_AGENT_CONFIG_KEYS) {
		const v = config[key];
		if (v !== undefined && !(typeof v === 'string' && v === '')) {
			out[key] = v;
		}
	}
	if (run) {
		Object.assign(out, run);
	}
	return out;
}

/**
 * CI-238 (ANYAG-0998, F7): the value a run of an AI Agent card writes back. It is the card's value as the run found it
 * (`start`), not rebuilt from the settings read at the start: only the settings the run itself changed (`configAtStart`
 * to `configNow`, e.g. Always allow) are applied, the last run's record is replaced by `run`. So a setting the value
 * holds stays exactly as it was, and the write-back (merged with the file, CI-110) keeps an edit saved during the run.
 * `freestyle`: a Freestyle card: the value keeps only the settings the run reads from it (`configNow`, the settings the
 * structure lacks; CI-236), its other setting copies are dropped.
 */
export function aiAgentValueAfterRun(start: unknown, configAtStart: IAiAgentConfig, configNow: IAiAgentConfig, run: IAiAgentRunRecord | undefined, freestyle = false): Record<string, unknown> {
	const before = parseAiAgentTicketValue(start) ?? {};
	const out: Record<string, unknown> = {};
	for (const k of ALL_AI_AGENT_SETTING_KEYS) {
		if (before[k] !== undefined) {
			out[k] = before[k];
		}
	}
	for (const k of AI_AGENT_CONFIG_KEYS) {
		if (JSON.stringify(configAtStart[k]) !== JSON.stringify(configNow[k])) {
			if (isSetValue(configNow[k])) {
				out[k] = configNow[k];
			} else {
				delete out[k];
			}
		}
	}
	if (freestyle) {
		for (const k of ALL_AI_AGENT_SETTING_KEYS) {
			if (!isSetValue(configNow[k])) {
				delete out[k];
			}
		}
	}
	if (run) {
		Object.assign(out, run);
	}
	return out;
}

/**
 * CI-238 (F8): the run record a card on the page shows when a run of it ended in this window (`live`, kept in memory
 * until the next run) and the ticket value holds `stored`. The value (the file) wins unless the live result is newer and
 * the page read the file before that run ended or just after (the run's write-back is still on its way). So a value
 * changed elsewhere afterwards (another window ran the card, an AI cleared it, a git revert) is what the card shows, and
 * the old live result is never saved back over it. `readAt`: when the page read the values (ms).
 */
export function shownAiAgentRecord(stored: IAiAgentRunRecord | undefined, live: IAiAgentRunRecord | undefined, readAt: number, settleMs = 5000): IAiAgentRunRecord | undefined {
	if (!live) {
		return stored;
	}
	const liveAt = Date.parse(live.lastExecuted || '');
	const storedAt = Date.parse(stored?.lastExecuted || '');
	if (stored && Number.isFinite(storedAt) && (!Number.isFinite(liveAt) || storedAt >= liveAt)) {
		return stored;
	}
	if (Number.isFinite(liveAt) && readAt > liveAt + settleMs) {
		return stored; // the page read the file well after that run ended: the file is what is true now
	}
	return live;
}

/** The ticket value as an object (stored as JSON text or an object), or undefined. */
export function parseAiAgentTicketValue(value: unknown): Record<string, unknown> | undefined {
	if (isRecord(value)) {
		return value;
	}
	if (typeof value === 'string' && value.trim().startsWith('{')) {
		try {
			const parsed = JSON.parse(value);
			return isRecord(parsed) ? parsed : undefined;
		} catch {
			return undefined;
		}
	}
	return undefined;
}

/** The last run record of a ticket value, or undefined. */
export function pickAiAgentRunRecord(value: unknown): IAiAgentRunRecord | undefined {
	const obj = parseAiAgentTicketValue(value);
	if (!obj || typeof obj.stopReason !== 'string') {
		return undefined;
	}
	const record: IAiAgentRunRecord = {
		output: obj.output,
		trace: Array.isArray(obj.trace) ? obj.trace as IAiAgentTraceEntry[] : [],
		usage: isRecord(obj.usage) ? obj.usage as unknown as IAiAgentUsageRecord : { input: 0, output: 0, total: 0 },
		stopReason: obj.stopReason as AgentStopReason,
		notices: Array.isArray(obj.notices) ? obj.notices.map(String) : [],
		lastExecuted: String(obj.lastExecuted ?? ''),
		...(typeof obj.startedAt === 'string' && obj.startedAt ? { startedAt: obj.startedAt } : {}),
		steps: num(obj.steps) ?? 0,
		toolCalls: num(obj.toolCalls) ?? 0,
		durationMs: num(obj.durationMs) ?? 0,
		model: str(obj.model),
		provider: str(obj.provider),
		error: str(obj.error),
		changes: Array.isArray(obj.changes) ? (obj.changes as unknown[]).filter((c): c is IAiAgentChange => isRecord(c) && typeof c.kind === 'string' && typeof c.id === 'string') : [],
		// CI-168: the card's Output area says "Goal not reached"
		...(obj.goalNotReached === true ? { goalNotReached: true } : {}),
		...(isRecord(obj.fullRun) && typeof obj.fullRun.file === 'string' && typeof obj.fullRun.id === 'string' ? { fullRun: { file: obj.fullRun.file, id: obj.fullRun.id } } : {}),
		...(obj.trimmed === true ? { trimmed: true } : {}),
		// CI-191: Continue, rounds and the summary of a stopped run
		...(pickAiAgentProgress(obj.progress) ? { progress: pickAiAgentProgress(obj.progress) } : {}),
		...(num(obj.round) && num(obj.round)! > 1 ? { round: Math.floor(num(obj.round)!) } : {}),
		...(pickTotals(obj.allRounds) ? { allRounds: pickTotals(obj.allRounds) } : {}),
		...(typeof obj.whatWasDone === 'string' && obj.whatWasDone ? { whatWasDone: obj.whatWasDone } : {}),
		...(typeof obj.usedSettings === 'string' && obj.usedSettings ? { usedSettings: obj.usedSettings } : {}),
		...(typeof obj.wrappedUp === 'string' && obj.wrappedUp ? { wrappedUp: obj.wrappedUp } : {}),
		// UI-188: how the agent worked on its Goal (the timeline of the run view)
		...(readIntentTimeline(obj.intent) ? { intent: readIntentTimeline(obj.intent) } : {}),
		...(pickJobRecord(obj.job) ? { job: pickJobRecord(obj.job) } : {}),
		...(obj.protectedLeftOut === true ? { protectedLeftOut: true } : {}),
		...(pickOtherProblems(obj.otherProblems) ? { otherProblems: pickOtherProblems(obj.otherProblems) } : {})
	};
	// CI-247: also a run from before that gave up an item can be continued
	const progress = progressOfRecord(record);
	return progress ? { ...record, progress } : record;
}

/** "12.3k" style token count. */
export function formatTokens(n: number): string {
	return n >= 1000 ? `${(n / 1000).toFixed(n >= 100000 ? 0 : 1)}k` : String(n);
}

/** UI-211: after the steps of a continued run: " this round, 690 in earlier rounds, 724 in total" (nothing when there were none). */
export function allRoundsSteps(steps: number, earlier: number | undefined): string {
	return earlier ? ` this round, ${earlier.toLocaleString('en-US')} in earlier rounds, ${(steps + earlier).toLocaleString('en-US')} in total` : '';
}

/** UI-223: after the tool calls of a continued run: they are those of this round only, "All steps" has them all. */
export const thisRoundCalls = (earlier: number | undefined): string => earlier ? ' this round' : '';

/** UI-218: the status line between Run / Continue and the first sign of the run; the seconds show that it goes on. */
export function formatStartingLine(durationMs: number): string {
	const s = Math.floor(durationMs / 1000);
	return s >= 3 ? `Starting... ${s} s` : 'Starting...';
}

/** The card's status line, e.g. "Step 3 of 10 · 4 tool calls · 41 s · 12.3k tokens" (CI-191: "Step 3" with no step limit). */
export function formatRunStatusLine(info: { step: number; maxSteps?: number; toolCalls: number; durationMs: number; tokens: number; earlierSteps?: number }): string {
	// (UI-235: "Step 0 · 0 tool calls" says nothing to anybody)
	const steps = info.step || info.toolCalls || info.earlierSteps ? `Step ${info.step}${info.maxSteps ? ` of ${info.maxSteps}` : ''}${allRoundsSteps(info.step, info.earlierSteps)} · ${info.toolCalls} tool call${info.toolCalls === 1 ? '' : 's'}${thisRoundCalls(info.earlierSteps)} · ` : '';
	return `${steps}${durationText(Math.round(info.durationMs / 1000) * 1000)}${steps || info.tokens ? ` · ${formatTokens(info.tokens)} tokens` : ''}`;
}

/** "2026-12-13 23:40:12" (local time) of an ISO time; the text as it is when it is not a time. */
export function formatRunTime(iso: string): string {
	const d = new Date(iso);
	if (!iso || isNaN(d.getTime())) {
		return iso;
	}
	const p = (n: number) => String(n).padStart(2, '0');
	return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** CI-357: "Started: 2026-12-13 23:40:12 · Finished: 2026-12-13 23:52:03". An older record has only its end and how long it took. */
export function runStartAndEnd(rec: Pick<IAiAgentRunRecord, 'startedAt' | 'lastExecuted' | 'durationMs'>): string {
	const end = Date.parse(rec.lastExecuted);
	const start = rec.startedAt ?? (isNaN(end) || !rec.durationMs ? '' : new Date(end - rec.durationMs).toISOString());
	return [start && `Started: ${formatRunTime(start)}`, rec.lastExecuted && `Finished: ${formatRunTime(rec.lastExecuted)}`].filter(Boolean).join(' · ');
}

/** Text cut to `limit` characters with a note of how much was left out. */
export function cutText(text: string, limit: number): string {
	const t = String(text ?? '');
	return t.length > limit ? `${t.slice(0, limit)}\n… [cut: ${t.length - limit} more characters]` : t;
}

/** The answer of a JSON-format run: the parsed value, or an error. Code fences around the JSON are allowed. */
export function parseJsonAnswer(text: string): { value?: unknown; error?: string } {
	let t = (text || '').trim();
	const fence = t.match(/^```(?:json)?\s*\n?([\s\S]*?)\n?```\s*$/i);
	if (fence) {
		t = fence[1].trim();
	}
	try {
		return { value: JSON.parse(t) };
	} catch (e) {
		return { error: `The answer is not valid JSON (${e instanceof Error ? e.message : String(e)}).` };
	}
}

/*
 * CI-152: the card's "Answer" section (shown like the AI Prompt card's output): the answer of the last run, the empty
 * state, and a failed run's error as one plain sentence first and the original error below it.
 */

/** Empty state of the card's Answer box (a card that never ran). */
export const AI_AGENT_NO_ANSWER_TEXT = 'No answer yet. Run the card to see the answer here.';

/** A run record of a run that failed before the agent started (e.g. a {variable} without a value). */
export function failedAiAgentRunRecord(error: string, model?: string, provider?: string): IAiAgentRunRecord {
	return { output: '', trace: [], usage: { input: 0, output: 0, total: 0 }, stopReason: 'error', notices: [], lastExecuted: new Date().toISOString(), steps: 0, toolCalls: 0, durationMs: 0, model, provider, error, changes: [] };
}

/**
 * The answer as the card shows it: a text answer as it is, any other value (a JSON answer) pretty-printed. The value
 * later cards get from {variable} is the same answer (a JSON answer is passed as the value itself).
 */
export function formatAiAgentAnswer(output: unknown): { readonly text: string; readonly json: boolean } {
	if (output === undefined || output === null) {
		return { text: '', json: false };
	}
	if (typeof output === 'string') {
		return { text: output, json: false };
	}
	try {
		return { text: JSON.stringify(output, null, 2) ?? String(output), json: true };
	} catch {
		return { text: String(output), json: false };
	}
}

const STOP_SENTENCES: Readonly<Record<Exclude<AgentStopReason, 'done' | 'error'>, string>> = {
	max_steps: 'The agent used all its steps before it finished. Raise "Max steps" or make the goal smaller.',
	timeout: 'The run took longer than the time limit. Raise "Time limit" or make the goal smaller.',
	token_budget: 'The run used up its token limit. Raise "Token limit" or make the goal smaller.',
	cancelled: 'The run was stopped before it finished.',
	no_progress: 'The agent tried every change of approach and could not get further.'
};

const httpStatusOf = (raw: string): number => Number(raw.match(/\bHTTP\s+(\d{3})\b/i)?.[1] ?? raw.match(/\bstatus(?:\s+code)?\s*[:=]?\s*(\d{3})\b/i)?.[1] ?? NaN);

/** What is wrong between the program and the model, whatever it was asked: the key, the limits of the account, the model, the server, the network. Undefined: something else. */
export function modelProblemSentence(raw: string): string | undefined {
	const status = httpStatusOf(raw);
	if (status === 401 || status === 403 || /\b(unauthori[sz]ed|invalid[\s_-]*(api[\s_-]*)?key|incorrect api key|api key not valid|authentication)\b/i.test(raw)) {
		return 'The model provider did not accept the API key. Check the credential of this model in Manage credentials.';
	}
	if (status === 429 || /\b(rate[\s_-]*limit|quota|too many requests|insufficient[\s_-]*balance)\b/i.test(raw)) {
		return 'The model provider refused the request because of a rate limit or a used-up quota. Wait a moment and run again, or check the account.';
	}
	if (status === 404 || /\bmodel\b[^\n]*\b(not found|does not exist|not exist)\b/i.test(raw)) {
		return 'The model provider could not find the model or the address. Check the model ID and the credential\'s endpoint.';
	}
	if (status >= 500 && status < 600) {
		return 'The model provider had a problem on its side. Run again later.';
	}
	if (/\b(ECONNREFUSED|ENOTFOUND|ECONNRESET|ETIMEDOUT|EAI_AGAIN|getaddrinfo|socket hang up|network|fetch failed)\b/i.test(raw)) {
		return 'Could not reach the model provider. Check the network connection and the credential\'s endpoint.';
	}
	return undefined;
}

/**
 * A failed (or stopped) run's error for people: one plain sentence, then the original error as it came (never left
 * out; the caller masks secrets before showing it). `original` is undefined when the error already is that sentence.
 */
export function explainAiAgentError(stopReason: AgentStopReason, error: string | undefined): { readonly sentence: string; readonly original?: string } {
	const given = String(error ?? '').trim();
	const raw = isWrittenCallsError(given) ? withoutBlock(given) : given;
	// an error that already has the plain sentence first (e.g. input too long)
	const split = raw.match(/^([\s\S]*?)\n+Original error:\s*([\s\S]+)$/);
	if (split) {
		return { sentence: split[1].trim(), original: split[2].trim() };
	}
	if (stopReason !== 'done' && stopReason !== 'error') {
		const sentence = STOP_SENTENCES[stopReason];
		return { sentence, original: raw && raw !== describeStopReason(stopReason) ? raw : undefined };
	}
	if (!raw) {
		return { sentence: 'The run failed, and no error message was given.' };
	}
	const sentence = modelProblemSentence(raw) ?? (/^4\d\d$/.test(String(httpStatusOf(raw))) ? 'The model provider refused the request. The original error below says why.' : undefined);
	if (sentence) {
		return { sentence, original: raw };
	}
	// errors the app wrote itself are already plain sentences (e.g. "The AI Agent has no goal. ...")
	const plain = raw.length <= 400 && !/[\n{}<>]/.test(raw) && !/\b(Error|Exception)\b:/.test(raw);
	return plain ? { sentence: raw } : { sentence: 'The run failed. The original error below says why.', original: raw };
}

export interface IErrorPoint {
	readonly title: string;
	readonly state: string;
	/** All that was written about it. */
	readonly text: string;
}

const OPEN_STATES = 'is not finished|is not met|is partly met|was not started|waits for';
const OPEN_POINT = `"(?:(?!; ")[^])*?" (?:${OPEN_STATES})\\b`;

/** UI-249: "Not finished: "A" is not met: ...; "B" is partly met: ..." (openPoints in jobText.ts) as its points; undefined: another error, it is shown as it came. */
export function pointsOfError(original: string): readonly IErrorPoint[] | undefined {
	const list = /^Not finished: (?=")([^]+)$/.exec(original)?.[1];
	const points = list?.split(new RegExp(`; (?=${OPEN_POINT})`)).map((text): IErrorPoint | undefined => {
		const [, title, state] = new RegExp(`^"([^]*?)" (${OPEN_STATES})\\b`).exec(text) ?? [];
		const words = state?.replace(/^(?:is|was) | for$/g, '');
		return words ? { title, state: `${words[0].toUpperCase()}${words.slice(1)}`, text } : undefined;
	});
	return points?.every((p): p is IErrorPoint => !!p) ? points : undefined;
}

/**
 * CI-276: the folder settings of a card after "Always allow" for `added`: they can be changed from now on. CI-281: `looks`:
 * the user allowed only looking at files there, so new folders are "Read only"; folders on the list stay as they are.
 */
export function foldersAfterAlways(before: Pick<IAiAgentConfig, 'agentFolders' | 'agentReadOnlyFolders'>, added: readonly string[], looks = false): Pick<IAiAgentConfig, 'agentFolders' | 'agentReadOnlyFolders'> {
	const key = (f: string) => f.trim().replace(/[\\/]+$/, '') || f;
	const had = before.agentFolders ?? [];
	const closed = before.agentReadOnlyFolders ?? [];
	const fresh = [...new Set(added.filter(f => !had.some(h => key(h) === key(f))))];
	if (looks) {
		return { agentFolders: [...had, ...fresh], ...(closed.length || fresh.length ? { agentReadOnlyFolders: [...closed, ...fresh.filter(f => !closed.some(c => key(c) === key(f)))] } : {}) };
	}
	return {
		agentFolders: [...had, ...fresh],
		...(closed.length ? { agentReadOnlyFolders: closed.filter(f => !added.some(x => key(x) === key(f))) } : {})
	};
}
