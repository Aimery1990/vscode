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
