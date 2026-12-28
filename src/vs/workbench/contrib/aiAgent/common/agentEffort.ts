/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { AgentRequestEffort } from './agentLoop.js';
import { isAboutThinkingSetting, isToolConflictText, mapThinkingLevels, parseAllowedLevels, THINKING_STRENGTH_LABELS, THINKING_STRENGTHS, ThinkingApi, ThinkingStrength } from './thinkingLevels.js';
import { IThinkingTarget, tableProvider, thinkingMemory, ThinkingMemory } from './thinkingMemory.js';

/*
 * CI-140 / CI-273: how the thinking strength (Quick / Standard / Deep, stored as low / medium / high) is sent to each
 * provider. Which level a strength means for a model comes from thinkingMemory (the table of our server, the provider's
 * model list, what a refusal taught); a model that is not known there gets no thinking parameter at all.
 * - Anthropic: `thinking: {type: "adaptive"}` plus `output_config: {effort}`; Claude 4.5: `thinking: {type: "enabled",
 *   budget_tokens}`. https://platform.claude.com/docs/en/build-with-claude/effort
 * - OpenAI and OpenAI-compatible endpoints: Chat Completions `reasoning_effort`; Responses `reasoning: {effort}`.
 * - Gemini: `generationConfig.thinkingConfig.thinkingLevel`; 2.5: `thinkingBudget`. Never both.
 * - Alibaba Cloud Model Studio: `reasoning_effort`, or for older models `enable_thinking` with `thinking_budget`.
 *   Never both (an error).
 */

/** The request parts of one reasoning strength for one provider and model (nothing set: nothing is sent). */
export interface IEffortParams {
	/** Anthropic: merged into the request body. */
	readonly anthropic?: { readonly thinking: object; readonly output_config?: object; readonly minMaxTokens?: number };
	/** OpenAI Chat Completions style body fields (openai, custom-openai, aliyun). */
	readonly chat?: Readonly<Record<string, unknown>>;
	/** OpenAI Responses `reasoning` object. */
	readonly responses?: Readonly<Record<string, unknown>>;
	/** Gemini `generationConfig.thinkingConfig`. */
	readonly geminiThinkingConfig?: Readonly<Record<string, unknown>>;
}

/** Room for thinking and the answer: the output limit counts both (Anthropic: 64k or more from `high` on). */
const HIGH_EFFORT_MAX_TOKENS = 64_000;

function levelParams(providerId: string, level: string): IEffortParams {
	switch (providerId) {
		case 'anthropic':
			return { anthropic: { thinking: { type: 'adaptive' }, output_config: { effort: level }, ...(['high', 'xhigh', 'max', 'ultra'].includes(level) ? { minMaxTokens: HIGH_EFFORT_MAX_TOKENS } : {}) } };
		case 'gemini':
			return { geminiThinkingConfig: { thinkingLevel: level.toUpperCase() } };
		default:
			return { chat: { reasoning_effort: level }, responses: { effort: level } };
	}
}

function budgetParams(providerId: string, tokens: number): IEffortParams {
	switch (providerId) {
		case 'anthropic':
			return { anthropic: { thinking: { type: 'enabled', budget_tokens: tokens }, minMaxTokens: tokens + 8192 } };
		case 'gemini':
			return { geminiThinkingConfig: { thinkingBudget: tokens } };
		case 'aliyun':
			return { chat: { enable_thinking: true, thinking_budget: tokens } };
		default:
			return {};
	}
}

/** What a strength means for a model: its level or its number of thinking tokens. Undefined: unknown model. */
export function resolveThinking(target: IThinkingTarget, strength: ThinkingStrength, api: ThinkingApi, memory: ThinkingMemory = thinkingMemory): { readonly level?: string; readonly tokens?: number } | undefined {
	const known = memory.known(target, api);
	if (known?.budgets) {
		return { tokens: known.budgets[THINKING_STRENGTHS.indexOf(strength)] };
	}
	const level = known && mapThinkingLevels(known)?.[strength];
	return level ? { level } : undefined;
}

/** The request parts for `effort`. `default` and an unknown model: nothing is sent. */
export function effortParamsFor(target: IThinkingTarget, effort: AgentRequestEffort, api: ThinkingApi = 'chat', memory: ThinkingMemory = thinkingMemory): IEffortParams {
	if (effort === 'default') {
		return {};
	}
	if (effort === 'off') {
		return offParamsFor(target, api, memory);
	}
	const plan = resolveThinking(target, effort, api, memory);
	return plan?.level ? levelParams(target.providerId, plan.level) : plan?.tokens ? budgetParams(target.providerId, plan.tokens) : {};
}

/**
 * UI-196 (the app's own small helper calls): thinking off where the provider has a switch (Alibaba Cloud
 * `enable_thinking: false`; Anthropic: no thinking parameter), the lowest strength where thinking cannot be turned off
 * (OpenAI, Gemini), else nothing (own endpoints and unknown models).
 */
function offParamsFor(target: IThinkingTarget, api: ThinkingApi, memory: ThinkingMemory): IEffortParams {
	switch (target.providerId) {
		case 'aliyun':
			return /^(qwen3|qwen4|qwen-plus|qwen-flash|qwen-turbo|qwq|qvq)/.test(target.model.toLowerCase()) ? { chat: { enable_thinking: false } } : {};
		case 'openai':
		case 'gemini':
			return effortParamsFor(target, 'low', api, memory);
		default:
			return {};
	}
}

/** Whether a strength can be chosen for a model (else the control is greyed out and shows "Model default"). */
export function isThinkingKnown(target: IThinkingTarget | undefined, api: ThinkingApi = 'chat', memory: ThinkingMemory = thinkingMemory): boolean {
	return !!target?.providerId && !!resolveThinking(target, 'medium', api, memory);
}

/** The API a run uses: OpenAI's own models take a strength together with tools only on the Responses API. */
export function thinkingApiOf(providerId: string | undefined, withTools: boolean): ThinkingApi {
	return providerId === 'openai' && withTools ? 'responses' : 'chat';
}

/** What a strength uses, for a tooltip: `Deep uses this model's "xhigh".` Undefined: unknown model. */
export function thinkingHint(target: IThinkingTarget | undefined, strength: ThinkingStrength, api: ThinkingApi = 'chat', memory: ThinkingMemory = thinkingMemory): string | undefined {
	const of = (s: ThinkingStrength) => target?.providerId ? resolveThinking(target, s, api, memory) : undefined;
	const plan = of(strength);
	const name = THINKING_STRENGTH_LABELS[strength];
	if (!plan) {
		return undefined;
	}
	if (plan.tokens) {
		return `${name} lets this model think for up to ${plan.tokens.toLocaleString('en-US')} tokens.`;
	}
	const same = THINKING_STRENGTHS.filter(s => s !== strength && of(s)?.level === plan.level).map(s => THINKING_STRENGTH_LABELS[s]);
	return `${name} uses this model's "${plan.level}"${same.length ? `, the same as ${same.join(' and ')}` : ''}.`;
}

/** The hints of all three strengths, one per line (undefined: unknown model). */
export function thinkingHints(target: IThinkingTarget | undefined, api: ThinkingApi = 'chat', memory: ThinkingMemory = thinkingMemory): string | undefined {
	const lines = THINKING_STRENGTHS.map(s => thinkingHint(target, s, api, memory)).filter((l): l is string => !!l);
	return lines.length ? lines.join('\n') : undefined;
}

/** A server error (HTTP 400 / 422) that is about the reasoning parameter. */
export function isEffortRejection(status: number | undefined, errorText: string): boolean {
	if (status !== undefined && status !== 400 && status !== 422) {
		return false;
	}
	return /reasoning|thinking|effort|enable_thinking|budget_tokens|thinking_budget|output_config/i.test(errorText || '');
}

/** How often one conversation changes its thinking parameter after refusals before it goes without. */
const MAX_CORRECTIONS = 2;

/**
 * CI-273: the thinking parameter of one conversation. When the model refuses the level, `refused` corrects it (from the
 * levels the server named, else it leaves the parameter out) and the adapter sends the same request again; `accepted`
 * remembers what was learned once the corrected request worked. The user never sees an error for this.
 */
export class ThinkingSession {
	params: IEffortParams;
	private level: string | undefined;
	private corrections = 0;
	private pending: { readonly levels: readonly string[] | undefined } | undefined;

	constructor(private readonly target: IThinkingTarget, private readonly effort: AgentRequestEffort, private readonly api: ThinkingApi, private readonly memory: ThinkingMemory = thinkingMemory) {
		this.params = effortParamsFor(target, effort, api, memory);
		this.level = this.levelOf(effort === 'off' ? 'low' : effort);
	}

	private levelOf(strength: ThinkingStrength | 'default'): string | undefined {
		return strength === 'default' ? undefined : resolveThinking(this.target, strength, this.api, this.memory)?.level;
	}

	/** Something is sent. */
	get active(): boolean {
		return !!(this.params.chat || this.params.responses || this.params.anthropic || this.params.geminiThinkingConfig);
	}

	/**
	 * The server refused the request: true when the parameter was changed and the request should be sent again.
	 * `withTools`: a refusal of tools together with a strength is left to the caller (the Responses API takes both).
	 */
	refused(status: number | undefined, text: string, withTools = false): boolean {
		if (!this.active || !isEffortRejection(status, text) || (withTools && isToolConflictText(text))) {
			return false;
		}
		const strength = this.effort === 'off' ? 'low' : this.effort;
		const allowed = this.level && strength !== 'default' ? parseAllowedLevels(text, this.level) : undefined;
		if (allowed?.length && strength !== 'default' && this.corrections++ < MAX_CORRECTIONS) {
			const def = this.memory.known(this.target, this.api)?.defaultLevel;
			this.level = mapThinkingLevels({ levels: allowed, ...(def ? { defaultLevel: def } : {}) })![strength];
			this.params = levelParams(tableProvider(this.target.providerId) === 'custom' ? 'custom' : this.target.providerId, this.level);
			this.pending = { levels: allowed };
			return true;
		}
		// no level to use: without the parameter; another reason (e.g. an earlier thinking block) teaches nothing
		this.params = {};
		this.level = undefined;
		this.pending = this.effort !== 'off' && isAboutThinkingSetting(text) ? { levels: undefined } : undefined;
		return true;
	}

	/** The request worked. */
	accepted(): void {
		if (this.pending) {
			const { levels } = this.pending;
			this.pending = undefined;
			this.memory.learn(this.target, this.api, levels);
		}
	}

	/** Thinking used up the whole output limit: the lowest strength from now on (false: it was the lowest already). */
	lower(): boolean {
		if (!this.active || this.effort === 'low' || this.effort === 'off') {
			return false;
		}
		const before = JSON.stringify(this.params);
		this.params = effortParamsFor(this.target, 'low', this.api, this.memory);
		this.level = this.levelOf('low');
		return this.active && JSON.stringify(this.params) !== before;
	}
}
