/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * CI-273: one thinking-strength scale (Quick / Standard / Deep, stored as low / medium / high) for every model, mapped to
 * the levels the model has itself. Pure functions: the mapping rule, the table of our server (checked and looked up),
 * the levels in a provider's model list, and the levels a server names when it refuses one. A model that is in neither
 * the table nor the provider's list is unknown: nothing is guessed, sent or tried.
 */

/** The level names the providers use, from low to high. */
export const MODEL_LEVEL_ORDER: readonly string[] = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];

/** The three strengths as they are stored. */
export type ThinkingStrength = 'low' | 'medium' | 'high';
export const THINKING_STRENGTHS: readonly ThinkingStrength[] = ['low', 'medium', 'high'];

/** The names in the user interface. */
export const THINKING_STRENGTH_LABELS: Readonly<Record<ThinkingStrength | 'default', string>> = { default: 'Model default', low: 'Quick', medium: 'Standard', high: 'Deep' };

const STRENGTH_ALIASES: ReadonlyMap<string, ThinkingStrength | 'default'> = new Map<string, ThinkingStrength | 'default'>([
	['low', 'low'], ['medium', 'medium'], ['high', 'high'], ['quick', 'low'], ['standard', 'medium'], ['deep', 'high'], ['default', 'default'], ['model default', 'default']
]);

/** The stored value for a written strength: quick / standard / deep or low / medium / high (any case); else undefined. */
export function parseThinkingStrength(value: unknown): ThinkingStrength | 'default' | undefined {
	return typeof value === 'string' ? STRENGTH_ALIASES.get(value.trim().toLowerCase()) : undefined;
}

/**
 * CI-292: the mode of an AI Agent card that is a way of working, not only a strength: the work is split into tasks, each
 * one is checked, and the whole is checked at the end. It thinks as long as Deep. AI Prompt cards do not have it.
 */
export const THOROUGH = 'thorough';
/**
 * AI-66: another way of working, offered beside the others to try it out: one AI does the whole job in one conversation,
 * and another one tries the result once at the end. It thinks as long as Standard.
 */
export const ONE_AI_MODE = 'one';
export type CardMode = typeof THOROUGH | typeof ONE_AI_MODE;
/** In the order of the card. */
export const CARD_MODES: readonly CardMode[] = [THOROUGH, ONE_AI_MODE];
const MODES: Readonly<Record<CardMode, { readonly label: string; readonly strength: ThinkingStrength }>> = {
	[THOROUGH]: { label: 'Thorough', strength: 'high' },
	[ONE_AI_MODE]: { label: 'One AI (Beta)', strength: 'medium' }
};
export type CardEffort = ThinkingStrength | 'default' | CardMode;

/** A way of working that a card has beside the three strengths. */
export const isCardMode = (value: CardEffort): value is CardMode => value === THOROUGH || value === ONE_AI_MODE;

/** The stored value of an AI Agent card for a written one: a mode by its value or its name, or as {@link parseThinkingStrength}. */
export function parseCardEffort(value: unknown): CardEffort | undefined {
	const written = typeof value === 'string' ? value.trim().toLowerCase() : '';
	return CARD_MODES.find(m => written === m || written === MODES[m].label.toLowerCase()) ?? parseThinkingStrength(value);
}

/** How long the model thinks in a mode. */
export function strengthOf(effort: CardEffort): ThinkingStrength | 'default' {
	return isCardMode(effort) ? MODES[effort].strength : effort;
}

export function cardEffortLabel(effort: CardEffort): string {
	return isCardMode(effort) ? MODES[effort].label : THINKING_STRENGTH_LABELS[effort];
}

/** A model's own levels from low to high. */
export interface IModelLevels {
	readonly levels: readonly string[];
	readonly defaultLevel?: string;
	/** A level named for a strength (it wins over the calculated one). */
	readonly explicit?: Readonly<Partial<Record<ThinkingStrength, string>>>;
	/** Older models: no levels but a number of thinking tokens for Quick, Standard and Deep. */
	readonly budgets?: readonly [number, number, number];
}

/** Known level names in their order (unknown names are left out), each one once. */
export function sortLevels(levels: readonly string[]): string[] {
	const has = new Set(levels.map(l => l.toLowerCase()));
	return MODEL_LEVEL_ORDER.filter(l => has.has(l));
}

/** The levels that count: without none / off, and without `minimal` ("hardly thinks") while two others remain. */
export function usableLevels(levels: readonly string[]): string[] {
	const on = levels.filter(l => l !== 'none' && l !== 'off');
	const rest = on.filter(l => l !== 'minimal');
	return rest.length >= 2 ? rest : on;
}

/**
 * Quick = the lowest usable level, Deep = the highest, Standard = the middle one. Two middle levels: the model's default
 * when it is one of them, else the lower one. One level: the same for all three. Undefined: no level to use.
 */
export function mapThinkingLevels(model: IModelLevels): Record<ThinkingStrength, string> | undefined {
	const levels = usableLevels(model.levels);
	if (!levels.length) {
		return undefined;
	}
	const n = levels.length;
	const lower = levels[Math.floor((n - 1) / 2)];
	const upper = levels[Math.floor(n / 2)];
	const own = (s: ThinkingStrength, calculated: string) => {
		const named = model.explicit?.[s];
		return named && model.levels.includes(named) ? named : calculated;
	};
	return { low: own('low', levels[0]), medium: own('medium', model.defaultLevel === upper ? upper : lower), high: own('high', levels[n - 1]) };
}

// ---------------- the table of our server ----------------

export type ThinkingApi = 'chat' | 'responses';

export const MODEL_LEVEL_TABLE_SCHEMA = 1;
export const MODEL_LEVEL_TABLE_MAX_CHARS = 256 * 1024;
const MODEL_LEVEL_TABLE_MAX_ROWS = 2000;

interface IModelLevelRow extends IModelLevels {
	readonly provider: string;
	readonly name: string;
	/** The name is the start of the names of one series. */
	readonly prefix: boolean;
	readonly apis?: Readonly<Partial<Record<ThinkingApi, readonly string[]>>>;
}

/** A checked table. It can only name levels: every other field of a row is ignored. */
export interface IModelLevelTable {
	readonly version: string;
	readonly rows: readonly IModelLevelRow[];
}

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);

function levelNames(v: unknown): string[] | undefined {
	if (!Array.isArray(v) || v.length < 1 || v.length > 10 || new Set(v).size !== v.length || !v.every(l => typeof l === 'string' && /^[a-z]{2,16}$/.test(l) && l !== 'none' && l !== 'off')) {
		return undefined;
	}
	const known = v.map(l => MODEL_LEVEL_ORDER.indexOf(l)).filter(i => i >= 0);
	return known.some((n, i) => i > 0 && n < known[i - 1]) ? undefined : v as string[];
}

function tokenBudgets(v: unknown): [number, number, number] | undefined {
	return Array.isArray(v) && v.length === 3 && v.every((n, i) => Number.isInteger(n) && n >= 1 && n <= 65536 && (i === 0 || n >= v[i - 1])) ? [v[0], v[1], v[2]] : undefined;
}

function parseRow(row: unknown): IModelLevelRow | undefined {
	if (!isObject(row) || (row.model === undefined) === (row.prefix === undefined)) {
		return undefined;
	}
	const name = row.model ?? row.prefix;
	if (typeof row.provider !== 'string' || !/^[a-z][a-z0-9-]{1,30}$/.test(row.provider) || typeof name !== 'string' || !/^[a-z0-9][a-z0-9._:/-]{0,99}$/.test(name)) {
		return undefined;
	}
	const base = { provider: row.provider, name, prefix: row.prefix !== undefined };
	if (row.budgets !== undefined) {
		const budgets = tokenBudgets(row.budgets);
		return budgets && row.levels === undefined ? { ...base, levels: [], budgets } : undefined;
	}
	const levels = levelNames(row.levels);
	if (!levels || [row.default, row.quick, row.standard, row.deep].some(l => l !== undefined && !levels.includes(String(l)))) {
		return undefined;
	}
	const apis: Partial<Record<ThinkingApi, readonly string[]>> = {};
	if (row.apis !== undefined) {
		if (!isObject(row.apis)) {
			return undefined;
		}
		for (const api of ['chat', 'responses'] as const) {
			const limit = row.apis[api];
			const own = isObject(limit) ? levelNames(limit.levels) : undefined;
			if (limit !== undefined && (!own || own.some(l => !levels.includes(l)))) {
				return undefined;
			}
			if (own) {
				apis[api] = own;
			}
		}
	}
	const explicit = {
		...(row.quick !== undefined ? { low: String(row.quick) } : {}),
		...(row.standard !== undefined ? { medium: String(row.standard) } : {}),
		...(row.deep !== undefined ? { high: String(row.deep) } : {})
	};
	return { ...base, levels, explicit, apis, ...(row.default !== undefined ? { defaultLevel: String(row.default) } : {}) };
}

/** The table when all of it is good, else undefined (a table with one bad row is not used at all). */
export function parseModelLevelTable(value: unknown): IModelLevelTable | undefined {
	if (!isObject(value) || value.schema !== MODEL_LEVEL_TABLE_SCHEMA || typeof value.version !== 'string' || !/^[\w.:-]{1,64}$/.test(value.version)
		|| !Array.isArray(value.rows) || !value.rows.length || value.rows.length > MODEL_LEVEL_TABLE_MAX_ROWS) {
		return undefined;
	}
	const rows: IModelLevelRow[] = [];
	for (const raw of value.rows as unknown[]) {
		const row = parseRow(raw);
		if (!row) {
			return undefined;
		}
		rows.push(row);
	}
	return { version: value.version, rows };
}

/** {@link parseModelLevelTable} of a downloaded or saved text (too long or not JSON: undefined). */
export function parseModelLevelTableText(text: string): IModelLevelTable | undefined {
	if (text.length > MODEL_LEVEL_TABLE_MAX_CHARS) {
		return undefined;
	}
	try {
		return parseModelLevelTable(JSON.parse(text));
	} catch {
		return undefined;
	}
}

/** The names a model is looked up with: as it is, and without a date or region at the end. */
export function modelNameForms(model: string): string[] {
	const full = (model || '').trim().toLowerCase().replace(/^models\//, '');
	const region = /[-@](?:us|intl|cn|global|latest)$/;
	const plain = full.replace(region, '').replace(/[-@](?:\d{4}-\d{2}-\d{2}|\d{8}|\d{4})$/, '').replace(region, '');
	return [...new Set([full, plain])].filter(s => !!s);
}

/**
 * The row of a model. A provider's own model: an exact name beats a series, a longer series name beats a shorter one.
 * An own endpoint (`custom`): only the exact name counts, a row for own endpoints first, then the row of any provider.
 */
export function lookupModelLevels(table: IModelLevelTable | undefined, provider: string, model: string, api: ThinkingApi): IModelLevels | undefined {
	const rows = table?.rows ?? [];
	const forms = modelNameForms(model);
	let hit: IModelLevelRow | undefined;
	if (provider === 'custom') {
		const same = rows.filter(r => !r.prefix && !r.budgets && r.name === forms[0]);
		hit = same.find(r => r.provider === 'custom') ?? same[0];
	} else {
		const own = rows.filter(r => r.provider === provider);
		for (const form of forms) {
			hit ??= own.find(r => !r.prefix && r.name === form);
		}
		if (!hit) {
			for (const row of own) {
				if (row.prefix && forms[0].startsWith(row.name) && row.name.length > (hit?.name.length ?? 0)) {
					hit = row;
				}
			}
		}
	}
	return hit && {
		levels: hit.apis?.[api] ?? hit.levels,
		...(hit.defaultLevel ? { defaultLevel: hit.defaultLevel } : {}),
		...(hit.explicit && Object.keys(hit.explicit).length ? { explicit: hit.explicit } : {}),
		...(hit.budgets ? { budgets: hit.budgets } : {})
	};
}

// ---------------- the provider's model list ----------------

/**
 * The levels in a provider's model list, by model name (lower case): Anthropic `capabilities.effort`, OpenRouter
 * `reasoning.supported_efforts` / `default_effort`. Models without such an entry are left out (unknown).
 */
export function levelsFromModelList(json: unknown): Record<string, IModelLevels> {
	const out: Record<string, IModelLevels> = {};
	const data = isObject(json) && Array.isArray(json.data) ? json.data as unknown[] : [];
	for (const m of data) {
		if (!isObject(m) || typeof m.id !== 'string' || !m.id) {
			continue;
		}
		const id = m.id.toLowerCase();
		const effort = isObject(m.capabilities) ? m.capabilities.effort : undefined;
		if (isObject(effort)) {
			const levels = sortLevels(Object.keys(effort).filter(l => { const e = effort[l]; return isObject(e) && e.supported === true; }));
			if (levels.length) {
				out[id] = { levels };
			}
		} else if (isObject(m.reasoning) && Array.isArray(m.reasoning.supported_efforts)) {
			const levels = sortLevels(m.reasoning.supported_efforts.filter((l): l is string => typeof l === 'string'));
			const def = m.reasoning.default_effort;
			if (levels.length) {
				out[id] = { levels, ...(typeof def === 'string' && levels.includes(def) ? { defaultLevel: def } : {}) };
			}
		}
	}
	return out;
}

// ---------------- what a refusal says ----------------

const LEVEL_WORD = /(?<![\w-])(?:none|off|minimal|low|medium|high|xhigh|max|ultra)(?![\w-])/gi;
const LIST_GAP = /^(?:[\s"'`\u2018\u2019\u201c\u201d,|/()[\]{}*]|\b(?:or|and|true|false|null)\b)+$/i;
const REFUSED_CUE = /unsupported(?: value)?|not supported|does(?: not|n't) support|invalid(?: value)?|not (?:a )?valid|unknown|unrecognized|unexpected|\bgot\b|received|input_value|provided|cannot be|refused|rejected/gi;
const ALLOWED_CUE = /expected|supported|supports|valid|allowed|permitted|accept(?:s|ed)?|must be|should be|\bone of\b|\bin\b|choose|available|options|\bonly\b|\buse\b/gi;

/**
 * The levels a refusal says are allowed (`rejected` is the level it refused), from low to high without none / off.
 * Undefined: the text has no such list. An empty list: it only allows none / off.
 * E.g. `unsupported Qwen4 reasoning_effort "medium"; expected xhigh, high, low, or off`.
 */
export function parseAllowedLevels(text: string, rejected?: string): string[] | undefined {
	const words = [...(text || '').matchAll(LEVEL_WORD)].map(m => ({ word: m[0].toLowerCase(), start: m.index, end: m.index + m[0].length }));
	const runs: { words: string[]; start: number; end: number }[] = [];
	for (const w of words) {
		const last = runs[runs.length - 1];
		if (last && LIST_GAP.test(text.slice(last.end, w.start))) {
			last.words.push(w.word);
			last.end = w.end;
		} else {
			runs.push({ words: [w.word], start: w.start, end: w.end });
		}
	}
	let best: string[] | undefined;
	runs.forEach((run, i) => {
		const before = text.slice(Math.max(i ? runs[i - 1].end : 0, run.start - 120), run.start);
		const refused = [...before.matchAll(REFUSED_CUE)].map(m => ({ from: m.index, to: m.index + m[0].length }));
		const allowed = [...before.matchAll(ALLOWED_CUE)].map(m => ({ from: m.index, to: m.index + m[0].length })).filter(a => !refused.some(r => a.from < r.to && a.to > r.from));
		const lastRefused = refused.length ? refused[refused.length - 1].to : -1;
		const lastAllowed = allowed.length ? allowed[allowed.length - 1].to : -1;
		const after = text.slice(run.end, run.end + 40);
		if (/^["'`\s)\]]*(?:is|are|was)(?: not|n't| un| in)/i.test(after) || /^["'`\s)\]]*not (?:in|one of|supported|valid|allowed)/i.test(after) || lastRefused > lastAllowed) {
			return;
		}
		const distinct = new Set(run.words);
		// one word is only a list when the text says so right before it
		if (distinct.size < 2 && !(lastAllowed >= 0 && before.length - lastAllowed <= 12 && run.words[0] !== rejected)) {
			return;
		}
		if (!best || distinct.size > best.length) {
			best = [...distinct];
		}
	});
	return best && sortLevels(best.filter(l => l !== rejected));
}

/** The text names the thinking setting itself (not, for example, a thinking block of an earlier answer). */
export function isAboutThinkingSetting(text: string): boolean {
	return /reasoning[_. ]?effort|reasoning\.|output_config|\beffort\b|thinking[_ ]?(?:level|budget|config)|enable_thinking|budget_tokens/i.test(text || '');
}

/** The level is fine but not together with tools on this API (newer OpenAI models: "use /v1/responses instead"). */
export function isToolConflictText(text: string): boolean {
	return /v1\/responses|responses (?:api|endpoint)|\b(?:tools?|function(?: call\w*)?)\b.{0,80}\breasoning_effort|reasoning_effort.{0,80}\b(?:tools?|function)\b/i.test(text || '');
}
