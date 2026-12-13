/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { AGENT_EFFORTS, AgentEffort, AgentStopReason, IAgentUsage } from './agentLoop.js';
import { IAiAgentChange } from './aiAgentChanges.js';
import { AI_AGENT_TOOL_GROUPS, AiAgentToolGroupId, DEFAULT_AI_AGENT_TOOL_GROUPS, normalizeToolGroups } from './aiAgentToolGroups.js';

/*
 * CI-140: settings, defaults, limits and the stored result of the AI Agent card (`ai_agent`). The template keeps the
 * settings as flat ICustomField properties; a ticket keeps its own settings and the last result as one JSON object
 * (customMetadata["<card title>"]); a ticket setting that is set wins over the template.
 */

export type AiAgentScope = 'ticket' | 'children' | 'workspace';
export type AiAgentAnswerFormat = 'text' | 'json';

export const AI_AGENT_SCOPES: readonly AiAgentScope[] = ['ticket', 'children', 'workspace'];
export const AI_AGENT_ANSWER_FORMATS: readonly AiAgentAnswerFormat[] = ['text', 'json'];

export const AI_AGENT_DEFAULTS = {
	agentEffort: 'medium' as AgentEffort,
	agentTools: DEFAULT_AI_AGENT_TOOL_GROUPS,
	agentScope: 'children' as AiAgentScope,
	agentMaxSteps: 20,
	agentTimeLimitSec: 600,
	agentMaxTokens: 400000,
	agentAnswerFormat: 'text' as AiAgentAnswerFormat
} as const;

export const AI_AGENT_LIMITS = {
	agentMaxSteps: { min: 1, max: 50 },
	agentTimeLimitSec: { min: 10, max: 1800 },
	agentMaxTokens: { min: 10000, max: 2000000 }
} as const;

/** A tool result longer than this is cut before the model reads it. */
export const AI_AGENT_TOOL_RESULT_LIMIT = 20000;
/** A tool result kept in the trace is cut to this. */
export const AI_AGENT_TRACE_RESULT_LIMIT = 2000;

/** The settings keys (the same names on the template and in the ticket value). */
export const AI_AGENT_CONFIG_KEYS = [
	'agentGoal', 'agentInstructions', 'agentContextCards', 'targetProvider', 'targetModel', 'targetCredentialId',
	'agentEffort', 'agentTools', 'agentScope', 'agentMaxSteps', 'agentTimeLimitSec', 'agentMaxTokens', 'agentAnswerFormat', 'agentAnswerSchema'
] as const;
export type AiAgentConfigKey = typeof AI_AGENT_CONFIG_KEYS[number];

/** The keys a run writes into the ticket value. */
export const AI_AGENT_RUN_KEYS = ['output', 'trace', 'usage', 'stopReason', 'notices', 'lastExecuted', 'error', 'steps', 'toolCalls', 'durationMs', 'model', 'provider', 'changes'] as const;

export interface IAiAgentConfig {
	agentGoal?: string;
	agentInstructions?: string;
	agentContextCards?: string[];
	targetProvider?: string;
	targetModel?: string;
	targetCredentialId?: string;
	agentEffort?: AgentEffort;
	agentTools?: AiAgentToolGroupId[];
	agentScope?: AiAgentScope;
	agentMaxSteps?: number;
	agentTimeLimitSec?: number;
	agentMaxTokens?: number;
	agentAnswerFormat?: AiAgentAnswerFormat;
	agentAnswerSchema?: string;
}

/** The settings a run uses: every setting has a value. */
export interface IResolvedAiAgentConfig {
	readonly agentGoal: string;
	readonly agentInstructions: string;
	readonly agentContextCards: readonly string[];
	readonly targetProvider?: string;
	readonly targetModel?: string;
	readonly targetCredentialId?: string;
	readonly agentEffort: AgentEffort;
	readonly agentTools: readonly AiAgentToolGroupId[];
	readonly agentScope: AiAgentScope;
	readonly agentMaxSteps: number;
	readonly agentTimeLimitSec: number;
	readonly agentMaxTokens: number;
	readonly agentAnswerFormat: AiAgentAnswerFormat;
	readonly agentAnswerSchema: string;
}

/** One line of a run's step list. */
export interface IAiAgentTraceEntry {
	readonly step: number;
	readonly kind: 'tool' | 'blocked' | 'thinking' | 'notice' | 'text';
	/** tool / blocked: the tool ID. */
	readonly tool?: string;
	/** tool / blocked: the arguments (masked, cut). */
	readonly args?: string;
	/** tool: the result; blocked: why it was not run; thinking / notice / text: the text. Cut to 2 KB. */
	readonly text?: string;
	readonly isError?: boolean;
	readonly durationMs?: number;
}

export interface IAiAgentUsageRecord extends IAgentUsage {
	readonly total: number;
}

/** What a run stores (and the card shows). */
export interface IAiAgentRunRecord {
	readonly output: unknown;
	readonly trace: readonly IAiAgentTraceEntry[];
	readonly usage: IAiAgentUsageRecord;
	readonly stopReason: AgentStopReason;
	readonly notices: readonly string[];
	readonly lastExecuted: string;
	readonly steps: number;
	readonly toolCalls: number;
	readonly durationMs: number;
	readonly model?: string;
	readonly provider?: string;
	readonly error?: string;
	/** CI-141: what the run really changed (from successful tool results only, see aiAgentChanges.ts). */
	readonly changes?: readonly IAiAgentChange[];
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
	const effort = enumOf(source.agentEffort, AGENT_EFFORTS);
	if (effort) { out.agentEffort = effort; }
	if (source.agentTools !== undefined && source.agentTools !== null) { out.agentTools = normalizeToolGroups(source.agentTools); }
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
	return out;
}

function clamp(value: number | undefined, fallback: number, range: { min: number; max: number }): number {
	const v = value === undefined ? fallback : Math.round(value);
	return Math.min(range.max, Math.max(range.min, v));
}

/** The settings a run uses: the ticket's own settings win over the template's; then the defaults. */
export function effectiveAiAgentConfig(template: IAiAgentConfig, ticket: IAiAgentConfig): IResolvedAiAgentConfig {
	const pick = <K extends keyof IAiAgentConfig>(key: K): IAiAgentConfig[K] => {
		const own = ticket[key];
		const isEmpty = own === undefined || (typeof own === 'string' && own.trim() === '');
		return isEmpty ? template[key] : own;
	};
	// a ticket that chose another model keeps its own provider / model / credential together
	const ownModel = !!(ticket.targetModel || ticket.targetProvider || ticket.targetCredentialId);
	return {
		agentGoal: pick('agentGoal') ?? '',
		agentInstructions: pick('agentInstructions') ?? '',
		agentContextCards: pick('agentContextCards') ?? [],
		targetProvider: ownModel ? ticket.targetProvider : template.targetProvider,
		targetModel: ownModel ? ticket.targetModel : template.targetModel,
		targetCredentialId: ownModel ? ticket.targetCredentialId : template.targetCredentialId,
		agentEffort: pick('agentEffort') ?? AI_AGENT_DEFAULTS.agentEffort,
		agentTools: pick('agentTools') ?? [...AI_AGENT_DEFAULTS.agentTools],
		agentScope: pick('agentScope') ?? AI_AGENT_DEFAULTS.agentScope,
		agentMaxSteps: clamp(pick('agentMaxSteps'), AI_AGENT_DEFAULTS.agentMaxSteps, AI_AGENT_LIMITS.agentMaxSteps),
		agentTimeLimitSec: clamp(pick('agentTimeLimitSec'), AI_AGENT_DEFAULTS.agentTimeLimitSec, AI_AGENT_LIMITS.agentTimeLimitSec),
		agentMaxTokens: clamp(pick('agentMaxTokens'), AI_AGENT_DEFAULTS.agentMaxTokens, AI_AGENT_LIMITS.agentMaxTokens),
		agentAnswerFormat: pick('agentAnswerFormat') ?? AI_AGENT_DEFAULTS.agentAnswerFormat,
		agentAnswerSchema: pick('agentAnswerSchema') ?? ''
	};
}

/** Problems of settings written by the AI or a person (empty list: fine). Used by the ticket value check. */
export function aiAgentConfigProblems(value: Readonly<Record<string, unknown>>): string[] {
	const problems: string[] = [];
	const range = (key: keyof typeof AI_AGENT_LIMITS) => {
		const raw = value[key];
		if (raw === undefined || raw === null || raw === '') {
			return;
		}
		const n = num(raw);
		const r = AI_AGENT_LIMITS[key];
		if (n === undefined || n < r.min || n > r.max) {
			problems.push(`'${key}' must be a number from ${r.min} to ${r.max} (got ${JSON.stringify(raw)})`);
		}
	};
	range('agentMaxSteps');
	range('agentTimeLimitSec');
	range('agentMaxTokens');
	if (value.agentTools !== undefined && value.agentTools !== null) {
		if (!Array.isArray(value.agentTools)) {
			problems.push(`'agentTools' must be a list of tool group IDs (${AI_AGENT_TOOL_GROUPS.filter(g => g.available).map(g => g.id).join(', ')})`);
		} else {
			for (const raw of value.agentTools) {
				const group = AI_AGENT_TOOL_GROUPS.find(g => g.id === String(raw ?? '').trim().toLowerCase());
				if (!group) {
					problems.push(`'agentTools' has an unknown tool group ${JSON.stringify(raw)} (groups: ${AI_AGENT_TOOL_GROUPS.filter(g => g.available).map(g => g.id).join(', ')})`);
				} else if (!group.available) {
					problems.push(`'agentTools': the tool group '${group.id}' is not available for AI Agent cards yet (groups: ${AI_AGENT_TOOL_GROUPS.filter(g => g.available).map(g => g.id).join(', ')})`);
				}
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
	return {
		output: obj.output,
		trace: Array.isArray(obj.trace) ? obj.trace as IAiAgentTraceEntry[] : [],
		usage: isRecord(obj.usage) ? obj.usage as unknown as IAiAgentUsageRecord : { input: 0, output: 0, total: 0 },
		stopReason: obj.stopReason as AgentStopReason,
		notices: Array.isArray(obj.notices) ? obj.notices.map(String) : [],
		lastExecuted: String(obj.lastExecuted ?? ''),
		steps: num(obj.steps) ?? 0,
		toolCalls: num(obj.toolCalls) ?? 0,
		durationMs: num(obj.durationMs) ?? 0,
		model: str(obj.model),
		provider: str(obj.provider),
		error: str(obj.error),
		changes: Array.isArray(obj.changes) ? (obj.changes as unknown[]).filter((c): c is IAiAgentChange => isRecord(c) && typeof c.kind === 'string' && typeof c.id === 'string') : []
	};
}

/** "12.3k" style token count. */
export function formatTokens(n: number): string {
	return n >= 1000 ? `${(n / 1000).toFixed(n >= 100000 ? 0 : 1)}k` : String(n);
}

/** The card's status line, e.g. "Step 3 of 10 · 4 tool calls · 41 s · 12.3k tokens". */
export function formatRunStatusLine(info: { step: number; maxSteps: number; toolCalls: number; durationMs: number; tokens: number }): string {
	return `Step ${info.step} of ${info.maxSteps} · ${info.toolCalls} tool call${info.toolCalls === 1 ? '' : 's'} · ${Math.round(info.durationMs / 1000)} s · ${formatTokens(info.tokens)} tokens`;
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
