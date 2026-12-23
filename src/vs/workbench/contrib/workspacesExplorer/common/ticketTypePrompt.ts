/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { readTicketBlockValue, replaceTicketBlockValue } from './ticketDescription.js';

/*
 * CI-242: a ticket's Ticket Type Prompt is its template's prompt unless the ticket changed it.
 *
 * instruction.md says which, next to the text, in a line a person and the AI can read:
 *
 *     - **Ticket Type Prompt**: <text>
 *     - **Ticket Type Prompt Source**: Template        (or: This ticket)
 *
 * - `Template`: the prompt is the template's; the text in instruction.md is a copy for people (and AI agents reading the
 *   file). It is never read back while the template has a prompt: a changed template prompt is the ticket's new prompt,
 *   and the copy is refreshed (see {@link syncTicketTypePromptCopy}).
 * - `This ticket`: the ticket changed the prompt; the text in instruction.md is the prompt (the template's is not used).
 *   Editing the prompt back to the template's text (or to empty) makes it `Template` again.
 * - A ticket without the Source line (written before CI-242): `Template` when its text is empty or the template's,
 *   else `This ticket` (a text that differs is never dropped: it may be the user's own edit).
 * A ticket without a template prompt (Freestyle, a deleted template) has only its own text.
 */

export const TICKET_TYPE_PROMPT_KEY = 'Ticket Type Prompt';
export const TICKET_TYPE_PROMPT_SOURCE_KEY = 'Ticket Type Prompt Source';
/** The Source line values (shown as they are). */
export const TYPE_PROMPT_SOURCE_TEMPLATE = 'Template';
export const TYPE_PROMPT_SOURCE_TICKET = 'This ticket';

export type TicketTypePromptSource = 'template' | 'ticket';

export interface IResolvedTicketTypePrompt {
	/** The prompt in effect. */
	readonly text: string;
	/** Where it comes from. */
	readonly source: TicketTypePromptSource;
	/** The template's prompt (undefined: the ticket has none to follow). */
	readonly templatePrompt: string | undefined;
}

function clean(v: string | undefined): string {
	const t = (v ?? '').trim();
	return t === 'None' ? '' : t;
}

const sameText = (a: string, b: string) => a.replace(/\s+/g, ' ').trim() === b.replace(/\s+/g, ' ').trim();

/** The Source line value (`Template` / `This ticket`), or undefined without one. */
export function readTicketTypePromptSource(instructionMd: string): TicketTypePromptSource | undefined {
	const v = readTicketBlockValue(instructionMd, TICKET_TYPE_PROMPT_SOURCE_KEY)?.trim().toLowerCase();
	return v === TYPE_PROMPT_SOURCE_TEMPLATE.toLowerCase() ? 'template' : v === TYPE_PROMPT_SOURCE_TICKET.toLowerCase() ? 'ticket' : undefined;
}

/** The ticket's Ticket Type Prompt in effect and where it comes from (see the file comment). */
export function resolveTicketTypePrompt(instructionMd: string, templatePrompt: string | undefined): IResolvedTicketTypePrompt {
	const own = clean(readTicketBlockValue(instructionMd, TICKET_TYPE_PROMPT_KEY));
	const template = templatePrompt === undefined ? undefined : clean(templatePrompt);
	if (!template) {
		return { text: own, source: 'ticket', templatePrompt: template };
	}
	const stated = readTicketTypePromptSource(instructionMd);
	const source = stated ?? (!own || sameText(own, template) ? 'template' : 'ticket');
	return { text: source === 'template' ? template : own, source, templatePrompt: template };
}

/** instruction.md with the prompt text and its Source line set (the Source line follows the prompt; added when missing). */
export function setTicketTypePromptLines(instructionMd: string, text: string, source: TicketTypePromptSource): string {
	const eol = instructionMd.includes('\r\n') ? '\r\n' : '\n';
	const value = text.trim() ? text : 'None';
	let next = replaceTicketBlockValue(instructionMd, TICKET_TYPE_PROMPT_KEY, value);
	if (!next.found) {
		return instructionMd;
	}
	const sourceText = source === 'template' ? TYPE_PROMPT_SOURCE_TEMPLATE : TYPE_PROMPT_SOURCE_TICKET;
	const withSource = replaceTicketBlockValue(next.content, TICKET_TYPE_PROMPT_SOURCE_KEY, sourceText);
	if (withSource.found) {
		return withSource.content;
	}
	// add the Source line right after the prompt (and its continuation lines)
	const lines = next.content.split(/\r?\n/);
	const at = lines.findIndex(l => new RegExp(`^\\s*-\\s*\\*\\*${TICKET_TYPE_PROMPT_KEY}\\*\\*:`, 'i').test(l));
	let end = at + 1;
	while (end < lines.length && !/^\s*-\s*\*\*[^*]+\*\*:/.test(lines[end]) && !/^#{1,6}\s/.test(lines[end]) && !lines[end].startsWith('---') && lines[end].trim() !== '') {
		end++;
	}
	lines.splice(end, 0, `- **${TICKET_TYPE_PROMPT_SOURCE_KEY}**: ${sourceText}`);
	next = { content: lines.join(eol), found: true };
	return next.content;
}

/**
 * instruction.md after an edit of the Ticket Type Prompt on the ticket: `This ticket` with the new text, or `Template`
 * when the text is empty or the template's (the ticket follows its template again).
 */
export function editTicketTypePrompt(instructionMd: string, newText: string, templatePrompt: string | undefined): string {
	const template = clean(templatePrompt);
	const text = clean(newText);
	if (!template && sameText(text, clean(readTicketBlockValue(instructionMd, TICKET_TYPE_PROMPT_KEY)))) {
		return instructionMd; // the template is not known here and the text did not change: no edit (the source stays)
	}
	if (template && (!text || sameText(text, template))) {
		return setTicketTypePromptLines(instructionMd, template, 'template');
	}
	return setTicketTypePromptLines(instructionMd, text, 'ticket');
}

/**
 * The instruction.md whose copy of the template prompt is current and whose Source line is written, or undefined when
 * nothing changes (a ticket without a template prompt, or already current).
 */
export function syncTicketTypePromptCopy(instructionMd: string, templatePrompt: string | undefined): string | undefined {
	if (!clean(templatePrompt) || readTicketBlockValue(instructionMd, TICKET_TYPE_PROMPT_KEY) === undefined) {
		return undefined;
	}
	const resolved = resolveTicketTypePrompt(instructionMd, templatePrompt);
	const next = setTicketTypePromptLines(instructionMd, resolved.source === 'template' ? resolved.text : clean(readTicketBlockValue(instructionMd, TICKET_TYPE_PROMPT_KEY)), resolved.source);
	return next === instructionMd ? undefined : next;
}
