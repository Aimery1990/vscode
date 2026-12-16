/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * CI-169: some tool results report things done for the user along the way: permissions ticked on AI Agent cards
 * (permissions_granted), permissions left for the user (permissions_not_granted), components installed from the
 * Market and Inputs / Output added to templates (tell_the_user, already plain sentences for the user). The model is
 * asked to pass them on but does not always do it, so Agent Central shows them itself under the answer.
 * (permissions_tell_the_user is an instruction to the model, not text for the user, so it is not used here.)
 */

function text(v: unknown): string {
	return typeof v === 'string' ? v.trim() : '';
}

function sentences(value: unknown): string[] {
	if (typeof value === 'string') {
		const t = value.trim();
		return t ? [t] : [];
	}
	if (Array.isArray(value)) {
		return value.flatMap(v => sentences(v));
	}
	return [];
}

function records(value: unknown): Record<string, unknown>[] {
	return Array.isArray(value) ? value.filter((v): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)) : [];
}

/** The sentences for the user in one tool result (its full text, usually JSON); none when it is not JSON. */
export function userNotesFromToolResult(resultText: string): string[] {
	let parsed: unknown;
	try {
		parsed = JSON.parse(resultText);
	} catch {
		return [];
	}
	if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
		return [];
	}
	const r = parsed as Record<string, unknown>;
	const out: string[] = [];
	for (const g of records(r.permissions_granted)) {
		const card = text(g.card), label = text(g.label) || text(g.permission), because = text(g.because);
		if (card && label) {
			out.push(`AI Agent card "${card}": permission "${label}" ticked${because ? `, because ${because}` : ''}${g.agentScope === 'workspace' ? ' ("Tickets the agent may change" set to "Whole workspace")' : ''}.`);
		}
	}
	for (const g of records(r.permissions_not_granted)) {
		const card = text(g.card), label = text(g.label) || text(g.permission), because = text(g.because);
		if (card && label) {
			out.push(`AI Agent card "${card}" needs permission "${label}"${because ? ` (${because})` : ''}. It was not ticked: press "Tick the missing permissions" on the card, or say in the chat that it is allowed.`);
		}
	}
	out.push(...sentences(r.tell_the_user));
	return out;
}

/** The note shown under the answer: each sentence once, numbered, one per line; '' when there is nothing. */
export function toolNotesSection(notes: readonly string[]): string {
	const seen = new Set<string>();
	const unique = notes.map(n => n.trim()).filter(n => n && !seen.has(n) && (seen.add(n), true));
	if (unique.length === 0) {
		return '';
	}
	return `**Done for you along the way:**\n${unique.map((n, i) => `${i + 1}. ${n}`).join('\n')}`;
}

/** CI-177: the `model_cards` of a tool result (anyagent_edit_workflow, anyagent_generate_custom_module), as sent. */
export interface IToolModelCards {
	readonly where: string;
	readonly kind: string;
	readonly cards: readonly { readonly id: string; readonly card: string; readonly type: string; readonly step?: string }[];
	readonly removed: readonly string[];
	readonly fixed_cards_added: number;
}

/** The `model_cards` of one tool result (its full text, usually JSON); undefined when it has none. */
export function modelCardsFromToolResult(resultText: string): IToolModelCards | undefined {
	let parsed: unknown;
	try {
		parsed = JSON.parse(resultText);
	} catch {
		return undefined;
	}
	const m = (parsed as { model_cards?: unknown } | null)?.model_cards as Record<string, unknown> | undefined;
	if (!m || typeof m !== 'object' || !text(m.where)) {
		return undefined;
	}
	const cards = records(m.cards).filter(c => text(c.id) && text(c.card)).map(c => ({ id: text(c.id), card: text(c.card), type: text(c.type) || 'AI', ...(text(c.step) ? { step: text(c.step) } : {}) }));
	const removed = Array.isArray(m.removed) ? m.removed.filter((r): r is string => typeof r === 'string') : [];
	const fixed = typeof m.fixed_cards_added === 'number' && m.fixed_cards_added > 0 ? Math.floor(m.fixed_cards_added) : 0;
	return { where: text(m.where), kind: text(m.kind), cards, removed, fixed_cards_added: fixed };
}

/**
 * CI-177: one sentence for the whole answer naming the cards that use the model, so the user sees where tokens are
 * spent (the model is told to say it but a small one does not). The results are merged in call order: the last state of
 * a card wins and a card added then removed is not named. '' when no call touched an AI card or added a fixed card.
 */
export function modelCardsSentence(results: readonly IToolModelCards[]): string {
	const ai = new Map<string, { card: string; type: string; place: string }>();
	let fixed = 0;
	for (const r of results) {
		for (const id of r.removed) {
			ai.delete(`${r.where}|${id}`);
		}
		for (const c of r.cards) {
			ai.set(`${r.where}|${c.id}`, { card: c.card, type: c.type, place: r.kind === 'template' ? `template ${r.where}` : `step ${c.step || r.where}` });
		}
		fixed += r.fixed_cards_added;
	}
	const fixedWords = `${fixed} card${fixed === 1 ? '' : 's'}`;
	if (ai.size === 0) {
		return fixed > 0 ? `Uses no model: the ${fixedWords} added are fixed cards (no AI Prompt or AI Agent card).` : '';
	}
	const list = [...ai.values()].map(c => `"${c.card}" (${c.type}, ${c.place})`).join(', ');
	return `Uses the model in ${ai.size} card${ai.size === 1 ? '' : 's'}: ${list}.${fixed > 0 ? ` The other ${fixedWords} added ${fixed === 1 ? 'is a fixed card' : 'are fixed cards'} (no model).` : ''}`;
}
