/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { AgentRequestEffort } from './agentLoop.js';

/*
 * CI-140: how the reasoning strength (Model default / Low / Medium / High) is sent to each provider. Checked against
 * the providers' official docs on 2026-12-12:
 * - Anthropic: models 4.6 and later (and Fable / Mythos, Haiku 5.5): `thinking: {type: "adaptive"}` plus the top-level
 *   `output_config: {effort}` (low / medium / high; no beta header). Older thinking models (3.7, 4, 4.1, 4.5): the
 *   older `thinking: {type: "enabled", budget_tokens}` (at least 1024, less than max_tokens). Older models: no setting.
 *   https://platform.claude.com/docs/en/build-with-claude/effort , .../extended-thinking
 * - OpenAI: Chat Completions `reasoning_effort`; Responses `reasoning: {effort}`; reasoning models only (o-series,
 *   gpt-5 and later). https://developers.openai.com/api/docs/guides/reasoning
 * - Gemini: 2.5 models `generationConfig.thinkingConfig.thinkingBudget`; Gemini 3 and later `thinkingLevel` (LOW /
 *   MEDIUM / HIGH; gemini-3-pro-preview has no MEDIUM). Never both (400).
 *   https://aistudio.google.com/docs/thinking.md
 * - Alibaba Cloud Model Studio (OpenAI-compatible): top-level `enable_thinking` and `thinking_budget`.
 *   https://www.alibabacloud.com/help/en/model-studio/deep-thinking
 * - Custom OpenAI-compatible endpoints: OpenAI's `reasoning_effort`.
 * A model that is not known to have no setting gets the parameter; when the server rejects it, the loop sends the
 * request again once without it and records a notice (see isEffortRejection).
 */

export type EffortSupport = 'yes' | 'no' | 'unknown';

/** The request parts of one reasoning strength for one provider and model. */
export interface IEffortParams {
	readonly support: EffortSupport;
	/** Anthropic: merged into the request body. */
	readonly anthropic?: { readonly thinking: object; readonly output_config?: object; readonly minMaxTokens?: number };
	/** OpenAI Chat Completions style body fields (openai, custom-openai, aliyun). */
	readonly chat?: Readonly<Record<string, unknown>>;
	/** OpenAI Responses `reasoning` object. */
	readonly responses?: Readonly<Record<string, unknown>>;
	/** Gemini `generationConfig.thinkingConfig`. */
	readonly geminiThinkingConfig?: Readonly<Record<string, unknown>>;
}

const BUDGETS: Readonly<Record<'low' | 'medium' | 'high', number>> = { low: 1024, medium: 8192, high: 24576 };

/** The notice shown when a model has no reasoning setting (or rejected it). */
export const EFFORT_NOT_SUPPORTED_NOTICE = 'This model has no thinking setting, so the run used the model\'s default.';

type AnthropicThinking = 'adaptive' | 'budget' | 'none' | 'unknown';

/** Which thinking request an Anthropic model takes, from its model ID. */
export function anthropicThinkingKind(model: string): AnthropicThinking {
	const m = (model || '').toLowerCase();
	if (/(^|[-/.])(fable|mythos)/.test(m)) {
		return 'adaptive';
	}
	// claude-opus-4-6, claude-sonnet-4-5-20250929, claude-haiku-5-5, claude-3-7-sonnet-..., claude-3-5-haiku-...
	let major: number | undefined;
	let minor = 0;
	const familyFirst = m.match(/claude-(?:opus|sonnet|haiku)-(\d+)(?:[-.](\d{1,2}))?(?:\b|-|$)/);
	const versionFirst = m.match(/claude-(\d+)(?:[-.](\d{1,2}))?-(?:opus|sonnet|haiku)/);
	const hit = familyFirst || versionFirst;
	if (hit) {
		major = Number(hit[1]);
		minor = hit[2] !== undefined && hit[2].length <= 2 ? Number(hit[2]) : 0;
	}
	if (major === undefined) {
		return 'unknown';
	}
	const v = major + minor / 10;
	if (v >= 4.6) {
		return 'adaptive';
	}
	if (v >= 3.7) {
		return 'budget';
	}
	return 'none';
}

/** OpenAI-protocol models that are reasoning models (take reasoning_effort), not, or not known. */
export function openAiReasoningKind(model: string): EffortSupport {
	const m = (model || '').toLowerCase().replace(/^.*\//, '');
	if (/^(o\d|gpt-5|gpt-6|gpt-7|codex)/.test(m)) {
		return 'yes';
	}
	if (/^(gpt-4|gpt-3|chatgpt-4o|davinci|babbage)/.test(m)) {
		return 'no';
	}
	return 'unknown';
}

/** Alibaba Cloud models that have a thinking switch. */
export function aliyunThinkingKind(model: string): EffortSupport {
	const m = (model || '').toLowerCase();
	if (/^(qwen3|qwen4|qwen-plus|qwen-flash|qwen-turbo|qwq|qvq)/.test(m)) {
		return 'yes';
	}
	if (/^(qwen-max|qwen2|qwen-long|qwen-vl|qwen-mt|qwen-omni|text-embedding)/.test(m)) {
		return 'no';
	}
	return 'unknown';
}

export type GeminiThinking = 'level' | 'budget' | 'none';

export function geminiThinkingKind(model: string): GeminiThinking {
	const m = (model || '').toLowerCase().replace(/^models\//, '');
	const v = m.match(/^gemini-(\d+)(?:\.(\d+))?/);
	if (!v) {
		return 'level';
	}
	const ver = Number(v[1]) + (v[2] ? Number(v[2]) / 10 : 0);
	if (ver >= 3) {
		return 'level';
	}
	if (ver >= 2.5) {
		return 'budget';
	}
	return 'none';
}

/**
 * The request parts for `effort` on `providerId` / `model`. `default` (and a model known to have no setting) gives
 * `support` without parameters: nothing is sent.
 */
export function effortParamsFor(providerId: string, model: string, effort: AgentRequestEffort): IEffortParams {
	if (effort === 'default') {
		return { support: 'yes' };
	}
	if (effort === 'off') {
		return offParamsFor(providerId, model);
	}
	switch (providerId) {
		case 'anthropic': {
			const kind = anthropicThinkingKind(model);
			if (kind === 'none') {
				return { support: 'no' };
			}
			if (kind === 'budget') {
				const budget = BUDGETS[effort];
				return { support: 'yes', anthropic: { thinking: { type: 'enabled', budget_tokens: budget }, minMaxTokens: budget + 8192 } };
			}
			return { support: kind === 'adaptive' ? 'yes' : 'unknown', anthropic: { thinking: { type: 'adaptive' }, output_config: { effort } } };
		}
		case 'gemini': {
			const kind = geminiThinkingKind(model);
			if (kind === 'none') {
				return { support: 'no' };
			}
			if (kind === 'budget') {
				return { support: 'yes', geminiThinkingConfig: { thinkingBudget: BUDGETS[effort] } };
			}
			// gemini-3-pro-preview has LOW and HIGH only
			const noMedium = /^(models\/)?gemini-3-pro/.test((model || '').toLowerCase());
			const level = effort === 'medium' && noMedium ? 'high' : effort;
			return { support: 'yes', geminiThinkingConfig: { thinkingLevel: level.toUpperCase() } };
		}
		case 'aliyun': {
			const kind = aliyunThinkingKind(model);
			if (kind === 'no') {
				return { support: 'no' };
			}
			return { support: kind, chat: { enable_thinking: true, thinking_budget: BUDGETS[effort] } };
		}
		case 'openai': {
			const kind = openAiReasoningKind(model);
			if (kind === 'no') {
				return { support: 'no' };
			}
			return { support: kind, chat: { reasoning_effort: effort }, responses: { effort } };
		}
		default: {
			// custom-openai and any other OpenAI-compatible endpoint: OpenAI's convention
			const kind = openAiReasoningKind(model);
			if (kind === 'no') {
				return { support: 'no' };
			}
			return { support: 'unknown', chat: { reasoning_effort: effort }, responses: { effort } };
		}
	}
}

/**
 * UI-196 (Agent Central's Quick level): thinking off where the provider has a switch (Alibaba Cloud
 * `enable_thinking: false`; Anthropic: no thinking parameter, which is off), the lowest strength where thinking cannot
 * be turned off (OpenAI reasoning models: low; Gemini: LOW / the low budget), else nothing (custom endpoints and models
 * not known to think). Never a notice: nothing asked is nothing refused.
 */
function offParamsFor(providerId: string, model: string): IEffortParams {
	switch (providerId) {
		case 'anthropic':
			return { support: 'yes' };
		case 'aliyun':
			return aliyunThinkingKind(model) === 'yes' ? { support: 'yes', chat: { enable_thinking: false } } : { support: 'yes' };
		case 'openai':
			return openAiReasoningKind(model) === 'yes' ? { support: 'yes', chat: { reasoning_effort: 'low' }, responses: { effort: 'low' } } : { support: 'yes' };
		case 'gemini':
			return geminiThinkingKind(model) === 'none' ? { support: 'yes' } : { ...effortParamsFor('gemini', model, 'low'), support: 'yes' };
		default:
			return { support: 'yes' };
	}
}

/** Whether a model is known to have no reasoning setting (the card greys out the setting). */
export function isEffortKnownUnsupported(providerId: string | undefined, model: string | undefined): boolean {
	if (!providerId || !model) {
		return false;
	}
	return effortParamsFor(providerId, model, 'medium').support === 'no';
}

/**
 * A server error that rejects the reasoning parameter (HTTP 400 / 422 naming it), so the request is sent again once
 * without it.
 */
export function isEffortRejection(status: number | undefined, errorText: string): boolean {
	if (status !== undefined && status !== 400 && status !== 422) {
		return false;
	}
	return /reasoning|thinking|effort|enable_thinking|budget_tokens|thinking_budget|output_config/i.test(errorText || '');
}
