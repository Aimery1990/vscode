/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { getGlobalDefaultModel } from '../../agentsManager/common/agentsManager.js';
import { IPromptThinkingKey, promptThinkingTarget } from '../../customModules/common/promptCardSettings.js';
import { resolveThinking, thinkingApiOf } from './agentEffort.js';
import { cardEffortLabel, parseCardEffort, parseThinkingStrength, strengthOf, THINKING_STRENGTH_LABELS } from './thinkingLevels.js';

/*
 * CI-273: what the thinking strength saved on an AI Agent / AI Prompt card really does, for the results of AnyAgent's
 * own tools: the model's level, or "Model default" when the model's levels are not known (then nothing is sent).
 */

/** The user's keys (no secrets) the models of the cards are looked up with; set by the credential service. */
let keys: () => readonly IPromptThinkingKey[] = () => [];

export function setCardThinkingKeys(get: () => readonly IPromptThinkingKey[]): void {
	keys = get;
}

export interface ICardThinkingState {
	readonly card: string;
	/** The stored value: low / medium / high, or thorough (AI Agent). */
	readonly saved: string;
	/** What a run uses: `Deep: "xhigh"`, or `Model default`. */
	readonly used: string;
}

/** The state of each AI card that has a strength of its own (others are left out). */
export function cardThinkingStates(cards: readonly object[]): ICardThinkingState[] {
	const out: ICardThinkingState[] = [];
	for (const c of cards as readonly Readonly<Record<string, unknown>>[]) {
		const agent = c.type === 'ai_agent';
		const saved = agent || c.type === 'prompt' ? (agent ? parseCardEffort(c.agentEffort) : parseThinkingStrength(c.promptThinking)) : undefined;
		const strength = saved && strengthOf(saved);
		if (!saved || !strength || strength === 'default') {
			continue;
		}
		const text = (v: unknown) => typeof v === 'string' ? v : '';
		const d = getGlobalDefaultModel();
		const own = { provider: text(c.targetProvider), model: text(c.targetModel), credentialId: text(c.targetCredentialId) };
		const target = promptThinkingTarget(keys(), own.model || !d ? own : { provider: d.providerId, model: d.modelId, credentialId: d.credentialId });
		const plan = target && resolveThinking(target, strength, thinkingApiOf(target.providerId, agent));
		out.push({ card: String(c.label ?? c.id ?? ''), saved, used: plan ? `${cardEffortLabel(saved)}: ${plan.level ? `"${plan.level}"` : `up to ${plan.tokens} thinking tokens`}` : THINKING_STRENGTH_LABELS.default });
	}
	return out;
}

/** The AI cards of a workflow canvas (nodes with their card pipeline); `ids`: only these ("node/card"). */
export function canvasCards(canvas: unknown, ids?: readonly string[]): object[] {
	const nodes = (canvas as { nodes?: { id?: unknown; pipeline?: { component?: { id?: unknown } }[] }[] } | undefined)?.nodes;
	return (Array.isArray(nodes) ? nodes : []).flatMap(n => (Array.isArray(n?.pipeline) ? n.pipeline : []).flatMap(s => s?.component && (!ids || ids.includes(`${String(n.id)}/${String(s.component.id)}`)) ? [s.component] : []));
}
