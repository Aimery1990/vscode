/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { IAgentUsage } from './agentLoop.js';

/*
 * CI-193 (ANYAG-0849): automatic model choice by task difficulty ("model routing"). Pure code, unit tested.
 *
 * Every AI provider key has two models: a FAST one (looking things up, reading, summarizing) and a STRONG one (design,
 * writing code, hard decisions). Both are visible and editable per key in Settings > AI LLM Providers; when the user
 * did not choose them they are derived from the key's own model list by the rules below (never a model that is not in
 * the list). {@link pickModelForTask} is the ONE place that decides which model a task gets; every automatic model call
 * of the app goes through it (see docs/ci193_model_routing_audit.md for the list of call sites).
 *
 * The switch "Choose the model automatically by task" (default on) exists per AI Agent card and once for the app (shown
 * in Settings > AI LLM Providers and in Agent Central's model area). Off: everything uses the one selected model.
 */

/** The label of the switch (the same words everywhere). */
export const AUTO_MODEL_LABEL = 'Choose the model automatically by task';

/** Help of the switch. */
export const AUTO_MODEL_HELP = 'The model you pick is the strongest one used. Simple helper work may use a cheaper model of the same provider. Off: everything uses the one selected model.';

export const FAST_MODEL_LABEL = 'Fast model';
export const STRONG_MODEL_LABEL = 'Strong model';
export const FAST_MODEL_HELP = 'Fast model: used for simple helper work (looking things up, summarizing), only when it is cheaper than the model you picked.';
export const STRONG_MODEL_HELP = 'Strong model: used for design, writing code and hard decisions.';

/** The rules of the defaults, as the settings page shows them (numbered, one per line). */
export const TIER_DEFAULT_RULES: readonly string[] = [
	'1. Strong model: the Default Model when it belongs to this key and is not a small model (flash, haiku, mini, turbo, nano, lite, small); otherwise the newest model whose name has max, opus, pro, sonnet or plus (in this order); otherwise the first model of the key that is not small.',
	'2. Fast model: the newest model of the same family as the Strong model whose name has flash, haiku, mini, turbo, nano, lite or small (in this order); otherwise such a model of another family.',
	'3. Only models in this key\'s own list are used. Preview and dated versions come after stable ones.',
	'4. A key with one model, or with no cheaper model, has nothing to choose: every task uses the selected model.',
	'5. The model you pick is the strongest one used. Simple helper work may use the Fast model only when it is cheaper (by the estimated prices; without prices, when its name is a smaller size, e.g. flash under plus, never max). Otherwise everything uses the model you picked.'
];

/** The app-wide switch (storage, application scope). Default: on. */
export const AUTO_MODEL_STORAGE_KEY = 'anyagent.modelRouting.auto';

/** The AI Agent card setting of the switch (default true). */
export const AUTO_MODEL_CARD_SETTING = 'agentAutoModel';

export type ModelTier = 'fast' | 'strong' | 'selected';

const FAST_WORDS = ['flash', 'haiku', 'mini', 'turbo', 'nano', 'lite', 'small'] as const;
const STRONG_WORDS = ['max', 'opus', 'pro', 'sonnet', 'plus'] as const;

/** Models that are not general chat models (speech, images, embeddings, translation ...): never a tier default. */
function isSpecialModel(id: string): boolean {
	return /(^|[-_.])(tts|asr|whisper|transcribe|embedding|embed|image|dall-e|moderation|realtime|audio|rerank|paraformer|sambert|cosyvoice|wanx|wan[0-9]|lyria|veo|imagen|music|video|t2i|t2v|ocr|mt|vl|omni|livetranslate|s2s|character|coder|code|math|guard|search|deep-research|computer-use)([-_.]|$)/i.test(id)
		|| /^(tts-|whisper|dall-e|text-embedding|omni-moderation|sora|gpt-image|computer-use|lyria|veo|imagen|aqa)/i.test(id);
}

function hasWord(id: string, word: string): boolean {
	return new RegExp(`(^|[-_.:/0-9])${word}([-_.:/0-9]|$)`, 'i').test(id);
}

/** The family of a model: its leading letters ("qwen3.7-flash" -> "qwen", "claude-haiku-4-5" -> "claude", "gpt-5-mini" -> "gpt"). */
export function modelFamily(id: string): string {
	const base = id.includes('/') ? id.slice(id.lastIndexOf('/') + 1) : id;
	return (/^[a-z]+/i.exec(base)?.[0] ?? '').toLowerCase();
}

/** The version numbers of a model name, without dates ("qwen3.7-flash" -> [3, 7]; "claude-haiku-4-5-20251001" -> [4, 5]). */
export function modelVersion(id: string): number[] {
	return (id.match(/\d+/g) ?? []).filter(n => n.length < 6).map(Number);
}

function compareVersions(a: number[], b: number[]): number {
	for (let i = 0; i < Math.max(a.length, b.length); i++) {
		const d = (a[i] ?? -1) - (b[i] ?? -1);
		if (d) {
			return d;
		}
	}
	return 0;
}

/** Preview / experimental / dated names come after stable ones. */
function isUnstable(id: string): boolean {
	return /preview|exp(erimental)?([-_.]|$)|beta|latest|\d{4}-\d{2}-\d{2}|\d{8}/i.test(id);
}

/** The best candidate: the first word of `words` that any model has; of those, stable before unstable, then the newest, then the shortest name. */
function newestWith(models: readonly string[], words: readonly string[]): string | undefined {
	for (const word of words) {
		const hits = models.filter(m => hasWord(m, word));
		if (hits.length) {
			return [...hits].sort((a, b) => Number(isUnstable(a)) - Number(isUnstable(b)) || compareVersions(modelVersion(b), modelVersion(a)) || a.length - b.length || a.localeCompare(b))[0];
		}
	}
	return undefined;
}

/** Whether a model's name says it is a small, cheap one. */
export function isFastFamilyModel(id: string): boolean {
	return FAST_WORDS.some(w => hasWord(id, w));
}

export interface ITierModels {
	/** Undefined: the key has no cheaper model than the strong one. */
	readonly fast?: string;
	readonly strong?: string;
}

/**
 * The default Fast and Strong model of a key, from its own model list (TIER_DEFAULT_RULES). `defaultModelId`: the
 * user's Default Model when it belongs to this key. CI-195 (ANYAG-0855): a small Default Model (qwen3.7-flash ...) is not
 * the Strong model when the key has a bigger one, else design work ran on the fast model (Fast = Strong).
 */
export function defaultTierModels(models: readonly string[], defaultModelId?: string): ITierModels {
	const all = [...new Set(models.map(m => String(m ?? '').trim()).filter(Boolean))];
	const chat = all.filter(m => !isSpecialModel(m));
	const list = chat.length ? chat : all;
	if (list.length === 0) {
		return {};
	}
	const ownDefault = defaultModelId && all.includes(defaultModelId) ? defaultModelId : undefined;
	const big = list.filter(m => !isFastFamilyModel(m));
	const strong = (ownDefault && !isFastFamilyModel(ownDefault) ? ownDefault : undefined)
		?? newestWith(big, STRONG_WORDS)
		?? big[0]
		?? ownDefault
		?? list[0];
	const others = list.filter(m => m !== strong && isFastFamilyModel(m));
	const family = modelFamily(strong);
	const fast = newestWith(others.filter(m => modelFamily(m) === family), FAST_WORDS) ?? newestWith(others, FAST_WORDS);
	return { strong, ...(fast ? { fast } : {}) };
}

/** What a key stores: the user's own choice of each tier (undefined: the default by rule). */
export interface ITierChoice {
	readonly fastModel?: string;
	readonly strongModel?: string;
	readonly cachedModels?: readonly string[];
}

/** The Fast and Strong model of a key as used: the user's choice when set, else the default by rule. */
export function tierModelsOf(key: ITierChoice, defaultModelId?: string): ITierModels & { readonly fastIsDefault: boolean; readonly strongIsDefault: boolean; readonly defaults: ITierModels } {
	const defaults = defaultTierModels(key.cachedModels ?? [], defaultModelId);
	const fast = key.fastModel?.trim() || defaults.fast;
	const strong = key.strongModel?.trim() || defaults.strong;
	return { ...(fast ? { fast } : {}), ...(strong ? { strong } : {}), fastIsDefault: !key.fastModel?.trim(), strongIsDefault: !key.strongModel?.trim(), defaults };
}

/**
 * Every kind of automatic model call of the app with its tier (the unit test and the audit document list the same
 * table). `selected`: the model the user picked for that very card or feature is used as it is.
 */
export const MODEL_TASKS = {
	/** The main loop of an AI Agent card or an Agent Central answer: decisions, design, edits, the final answer. */
	'agent.main': 'strong',
	/** Building or changing a workflow / template (inside the main loop). */
	'workflow.build': 'strong',
	/** The anyagent_explore sub-task: looking things up in files. */
	'agent.explore': 'fast',
	/** CI-191: folding the older steps of a long run into notes. */
	'agent.notes': 'fast',
	/** CI-196: the completion check of a run's final answer (judged by meaning against the goal). */
	'agent.check': 'fast',
	/** CI-196: whether a card's goal needs permissions that are not ticked (a hint, judged by meaning). */
	'agent.permissionHint': 'fast',
	/** UI-210: one sentence for the user on what the AI wants and why, in a permission request. */
	'agent.requestWords': 'fast',
	/** CI-196: whether an AI Prompt card only asks for a referenced table's rows as JSON (then they are copied, no model call). */
	'prompt.tableCopy': 'fast',
	/** CI-160: the summary of the earlier messages of a long chat. */
	'chat.compaction': 'fast',
	/** CI-162: the Memory panel's clean-up suggestion. */
	'memory.cleanup': 'fast',
	/** CI-163: a ticket's summary made from its Work Log. */
	'ticket.summary': 'fast',
	/** Quick Notes: the suggested ticket title. */
	'quicknote.title': 'fast',
	/** Quick Notes: Polish (tidy the wording of a note). */
	'quicknote.polish': 'fast',
	/** An AI Prompt card: the model picked on that card. */
	'prompt.card': 'selected',
	/** Settings: testing a key with the model being tested. */
	'connection.test': 'selected',
	/** Speech to text, text to speech, subtitles: the voice / speech model picked for it. */
	'voice': 'selected'
} as const satisfies Record<string, ModelTier>;

export type ModelTaskKind = keyof typeof MODEL_TASKS;

/**
 * CI-196 (ANYAG-0856): the size rank of a model name (1 small ... 5 largest). A name with no size word is in the middle
 * (3), so a small model ranks below it and a max model above it.
 */
export function modelSizeRank(id: string): number {
	if (isFastFamilyModel(id)) {
		return 1;
	}
	if (hasWord(id, 'max') || hasWord(id, 'opus') || hasWord(id, 'ultra')) {
		return 5;
	}
	if (hasWord(id, 'pro')) {
		return 4;
	}
	return 3;
}

/**
 * CI-196: whether `helper` may do the light work of a run whose picked model is `picked` (the picked model is the
 * ceiling). With both input prices known: only when the helper is cheaper. Otherwise: only when its name ranks below
 * the picked one. Undefined: allowed; a text: why not.
 */
export function helperNotCheaperReason(helper: string, picked: string, priceOf?: (model: string) => number | undefined): string | undefined {
	if (!helper || helper === picked) {
		return `The selected model (${picked}) is the only model to use, so every task uses it.`;
	}
	const hp = priceOf?.(helper);
	const pp = priceOf?.(picked);
	if (hp !== undefined && pp !== undefined && isFinite(hp) && isFinite(pp)) {
		return hp < pp ? undefined : `The Fast model (${helper}) is not cheaper than the selected model (${picked}) by the estimated prices, so every task uses ${picked}.`;
	}
	return modelSizeRank(helper) < modelSizeRank(picked) ? undefined : `The selected model (${picked}) is already the smallest kind of this key, so every task uses it (a helper is never a stronger model).`;
}

export interface IModelPickContext {
	/** The switch "Choose the model automatically by task" that applies here (the card's, or the app's). */
	readonly auto: boolean;
	/** The model chosen for this card / chat / feature (what everything used before CI-193). */
	readonly selectedModel: string;
	/** The key's Fast and Strong model (tierModelsOf). */
	readonly tiers: ITierModels;
	/** The key's model list (a key with one model has nothing to choose). */
	readonly models?: readonly string[];
	/** CI-196: the estimated input price (USD per 1M tokens) of a model of this key, when known. */
	readonly priceOf?: (model: string) => number | undefined;
}

export interface IModelPick {
	readonly model: string;
	readonly tier: ModelTier;
	/** True when the task goes to another model than the selected one. */
	readonly routed: boolean;
	/** Plain words on why (shown in the UI when routing does nothing, and in the trace). */
	readonly why: string;
}

/** Why routing does nothing for this key and selected model (undefined: it can route). */
export function routingNoOpReason(ctx: IModelPickContext): string | undefined {
	if (!ctx.auto) {
		return `"${AUTO_MODEL_LABEL}" is off: every task uses ${ctx.selectedModel || 'the selected model'}.`;
	}
	const models = new Set((ctx.models ?? []).map(m => m.trim()).filter(Boolean));
	if (models.size === 1) {
		return 'This key has only one model, so every task uses it.';
	}
	if (!ctx.tiers.fast) {
		return 'This key has no cheaper model, so every task uses the selected model.';
	}
	if (ctx.tiers.fast === ctx.selectedModel) {
		return `The selected model (${ctx.selectedModel}) is already the Fast model, so every task uses it.`;
	}
	// CI-196: the selected model is the ceiling: a helper only when it is cheaper (prices) or smaller (names)
	return ctx.selectedModel ? helperNotCheaperReason(ctx.tiers.fast, ctx.selectedModel, ctx.priceOf) : undefined;
}

/**
 * The model one task uses. The selected model always does the strong work (the user picked it for that); the Fast
 * model of the key does the light work, unless the switch is off or there is nothing cheaper to route to.
 */
export function pickModelForTask(kind: ModelTaskKind, ctx: IModelPickContext): IModelPick {
	const tier: ModelTier = MODEL_TASKS[kind];
	const selected = ctx.selectedModel || ctx.tiers.strong || '';
	if (tier === 'selected') {
		return { model: selected, tier, routed: false, why: 'The model picked for this card or feature is used as it is.' };
	}
	const noOp = routingNoOpReason({ ...ctx, selectedModel: selected });
	if (noOp) {
		return { model: selected, tier: 'selected', routed: false, why: noOp };
	}
	if (tier === 'strong') {
		return { model: selected, tier, routed: false, why: 'Design, writing code and hard decisions use the selected model.' };
	}
	return { model: ctx.tiers.fast!, tier, routed: true, why: 'Simple helper work uses the Fast model (cheaper than the selected model).' };
}

/** One line under the switch: which model does what now. */
export function routingStatusLine(ctx: IModelPickContext): string {
	const noOp = routingNoOpReason(ctx);
	if (noOp) {
		return noOp;
	}
	return `Main work: ${ctx.selectedModel || ctx.tiers.strong} (the strongest one used). Simple helper work: ${ctx.tiers.fast}. Change the Fast model in Settings > AI LLM Providers.`;
}

// ---------------------------------------------------------------------------------------------------------------------
// Usage per model
// ---------------------------------------------------------------------------------------------------------------------

/** Tokens per model name. */
export type UsageByModel = Readonly<Record<string, IAgentUsage>>;

export function addUsage(a: IAgentUsage | undefined, b: IAgentUsage): IAgentUsage {
	const cached = (a?.cached ?? 0) + (b.cached ?? 0);
	return { input: (a?.input ?? 0) + b.input, output: (a?.output ?? 0) + b.output, ...(cached ? { cached } : {}), ...(a?.estimated || b.estimated ? { estimated: true } : {}) };
}

/** Adds `usage` of `model` to a per-model table (a new object). */
export function addModelUsage(table: UsageByModel | undefined, model: string, usage: IAgentUsage): UsageByModel {
	return { ...(table ?? {}), [model]: addUsage(table?.[model], usage) };
}

export function mergeModelUsage(a: UsageByModel | undefined, b: UsageByModel | undefined): UsageByModel {
	let out: UsageByModel = { ...(a ?? {}) };
	for (const [model, usage] of Object.entries(b ?? {})) {
		out = addModelUsage(out, model, usage);
	}
	return out;
}

/** "qwen3.8-max: input 12,345 (cached 4,000), output 1,234 · qwen3.7-flash: input 8,000, output 600" ('' when empty). */
export function formatUsageByModel(table: UsageByModel | undefined): string {
	const n = (v: number) => Math.round(v).toLocaleString('en-US');
	return Object.entries(table ?? {})
		.filter(([, u]) => u.input + u.output > 0)
		.map(([model, u]) => `${model}: input ${n(u.input)}${u.cached ? ` (cached ${n(u.cached)})` : ''}, output ${n(u.output)}`)
		.join(' · ');
}
