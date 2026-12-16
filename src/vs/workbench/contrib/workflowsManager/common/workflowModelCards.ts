/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { canIgnoreError } from '../../customModules/common/ignoreError.js';

/**
 * CI-177: the cards that use the model (AI Prompt, AI Agent) which one anyagent_edit_workflow /
 * anyagent_generate_custom_module call added or changed, the ones it removed, and how many fixed cards (Python, Shell,
 * Display, Create Tickets ...) it added. The tool result carries it as `model_cards`; Agent Central turns the results of
 * one answer into one sentence for the user (agentCentralToolNotes.ts), since a small model does not name its AI cards.
 */
export interface IModelCardsReport {
	/** The workflow ticket id or the template id. */
	readonly where: string;
	readonly kind: 'workflow' | 'template';
	/** AI cards this call added or changed (their state after the call). */
	readonly cards: readonly { readonly id: string; readonly card: string; readonly type: 'AI Prompt' | 'AI Agent'; readonly step?: string }[];
	/** Ids of AI cards this call removed. */
	readonly removed: readonly string[];
	/** Fixed cards (that run something without the model) this call added. */
	readonly fixed_cards_added: number;
}

const MODEL_TYPES: Readonly<Record<string, 'AI Prompt' | 'AI Agent'>> = { prompt: 'AI Prompt', ai_agent: 'AI Agent' };

/** A card that does work without the model (runs code, a tool, shows a value or waits for a person). */
function isFixedWorkCard(type: string): boolean {
	return !MODEL_TYPES[type] && (canIgnoreError(type) || type === 'display' || type === 'button_group');
}

interface ICardSeen { readonly id: string; readonly card: string; readonly type: string; readonly step?: string; readonly json: string }

/** Two cards with the same id (a hand-edited file) get "#2", "#3" ... so neither hides the other. */
function uniqueIds(cards: readonly ICardSeen[]): ICardSeen[] {
	const count = new Map<string, number>();
	return cards.map(c => {
		const n = (count.get(c.id) ?? 0) + 1;
		count.set(c.id, n);
		return n === 1 ? c : { ...c, id: `${c.id}#${n}` };
	});
}

function diff(where: string, kind: 'workflow' | 'template', beforeCards: readonly ICardSeen[], afterCards: readonly ICardSeen[]): IModelCardsReport | undefined {
	const before = uniqueIds(beforeCards);
	const after = uniqueIds(afterCards);
	const old = new Map(before.map(c => [c.id, c]));
	const now = new Set(after.map(c => c.id));
	const cards: { id: string; card: string; type: 'AI Prompt' | 'AI Agent'; step?: string }[] = [];
	let fixed = 0;
	for (const c of after) {
		const was = old.get(c.id);
		const changed = !was || was.json !== c.json;
		if (MODEL_TYPES[c.type] && changed) {
			cards.push({ id: c.id, card: c.card, type: MODEL_TYPES[c.type], ...(c.step ? { step: c.step } : {}) });
		} else if (!was && isFixedWorkCard(c.type)) {
			fixed++;
		}
	}
	// an AI card removed, or turned into a fixed card
	const removed = before.filter(c => MODEL_TYPES[c.type] && (!now.has(c.id) || !MODEL_TYPES[after.find(a => a.id === c.id)?.type ?? ''])).map(c => c.id);
	if (cards.length === 0 && removed.length === 0 && fixed === 0) {
		return undefined;
	}
	return { where, kind, cards, removed, fixed_cards_added: fixed };
}

type Json = Record<string, unknown>;

function workflowCards(canvas: unknown): ICardSeen[] {
	const nodes = Array.isArray((canvas as { nodes?: unknown })?.nodes) ? (canvas as { nodes: Json[] }).nodes : [];
	const out: ICardSeen[] = [];
	for (const n of nodes) {
		const pipeline = Array.isArray(n?.pipeline) ? n.pipeline as Json[] : [];
		pipeline.forEach((p, i) => {
			const comp = (p?.component ?? {}) as Json;
			const cid = String(comp.id ?? p?.id ?? i);
			out.push({ id: `${String(n.id)}/${cid}`, card: String(comp.label ?? cid), type: String(comp.type ?? '').toLowerCase(), step: String(n.label ?? n.id), json: JSON.stringify(comp) });
		});
	}
	return out;
}

/** What one change of a workflow canvas did to its AI cards (undefined: no AI card touched and no fixed card added). */
export function workflowModelCards(workflowId: string, before: unknown, after: unknown): IModelCardsReport | undefined {
	return diff(workflowId, 'workflow', workflowCards(before), workflowCards(after));
}

/** The same for the cards of a template (before: undefined for a new template). */
export function templateModelCards(templateId: string, before: readonly { id?: string; label?: string; type?: string }[] | undefined, after: readonly { id?: string; label?: string; type?: string }[]): IModelCardsReport | undefined {
	const seen = (fields: readonly { id?: string; label?: string; type?: string }[]) => fields.map((f, i) => ({ id: String(f.id ?? i), card: String(f.label ?? f.id ?? i), type: String(f.type ?? '').toLowerCase(), json: JSON.stringify(f) }));
	return diff(templateId, 'template', seen(before ?? []), seen(after));
}
