/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { IMemoryPromptScopes, IMemoryRecord, memoryIndexLine, sortMemories } from '../../centeredChat/common/agentMemory.js';

/*
 * Memory of the workflow cards.
 *
 * AI Agent card (CI-197 / ANYAG-0860): one control, the "Read memory" tick of "Tools the agent may use" (ticked by
 * default). Ticked: the system prompt gets the memory list of the user and of the workspace (the same block Agent
 * Central gets, built by IAgentMemoryService.buildPromptBlock) and the agent has the tools to read any memory in full.
 * Not ticked: no list and no memory tools. The old "Use workspace memory" switch (CI-163, CI-194) is gone; a card saved
 * with it keeps working (aiAgentConfig.ts effectiveAiAgentConfig turns it into the Read tick).
 *
 * AI Prompt card (one model call, no tools): the "Use memory" switch (off by default). On: the full text of the user's
 * and the workspace's memories (the same memories Agent Central uses) goes before the prompt, at most
 * CARD_MEMORY_TEXT_LIMIT characters; memories that do not fit are sent as name and description only, and the card says so.
 */

/** The AI Prompt card setting (template field property). The AI Agent card reads an old value of it (see above). */
export const CARD_MEMORY_SETTING = 'useWorkspaceMemory';
export const CARD_MEMORY_LABEL = 'Use memory';
/** The label an AI Prompt card with the switch on shows on the ticket page. */
export const CARD_MEMORY_USED_LABEL = 'Uses memory';
export const CARD_MEMORY_HELP = 'Send the full text of your saved memories and this workspace\'s with the prompt (read only; they may be out of date). Off: the card works without memory.';

export const CARD_MEMORY_HEADING = '=== SAVED MEMORIES (read only) ===';
/** The most characters of memory text an AI Prompt card sends. */
export const CARD_MEMORY_TEXT_LIMIT = 20000;

/** The AI Prompt card's switch: only an explicit true / "true" is on (off by default). */
export function isCardMemoryOn(value: unknown): boolean {
	return value === true || (typeof value === 'string' && value.trim().toLowerCase() === 'true');
}

/** CI-197: the AI Agent card reads memory (the list in its prompt and the read tools) when "Read memory" is ticked. */
export function aiAgentReadsMemory(permissions: readonly string[]): boolean {
	return permissions.includes('memory.read');
}

/** What the AI Prompt card sends: the block before the prompt (undefined: nothing) and the note the card shows. */
export interface ICardMemoryText {
	readonly block?: string;
	/** A plain sentence for the card's output area (some memories were not sent in full, or memory is off). */
	readonly note?: string;
	/** Memories sent in full. */
	readonly full: number;
	/** Memories sent as name and description only. */
	readonly listed: number;
}

function memoryEntry(m: Pick<IMemoryRecord, 'name' | 'description' | 'type' | 'updated' | 'body'>): string {
	const meta = [m.type, m.updated ? `updated ${m.updated}` : ''].filter(Boolean).join(', ');
	return `--- ${m.name}${meta ? ` (${meta})` : ''}: ${m.description.trim() || '(no description)'}\n${m.body.trim() || '(no text)'}`;
}

/**
 * CI-197: the AI Prompt card's memory block: each scope's memories (newest first) with their full text while the
 * total stays within `limit` characters; the rest as index lines (name and description). No memories: no block.
 */
export function buildCardMemoryText(loaded: IMemoryPromptScopes, limit = CARD_MEMORY_TEXT_LIMIT): ICardMemoryText {
	if (!loaded.enabled) {
		return { note: 'Memory was not sent: "Use memory" is off in Agent Central (Memory button).', full: 0, listed: 0 };
	}
	let used = 0;
	let full = 0;
	const rest: string[] = [];
	const parts: string[] = [];
	for (const scope of loaded.scopes) {
		const texts: string[] = [];
		for (const m of sortMemories(scope.memories)) {
			const entry = memoryEntry(m);
			if (used + entry.length <= limit) {
				texts.push(entry);
				used += entry.length;
				full++;
			} else {
				rest.push(`${memoryIndexLine(m)} (${scope.scope})`);
			}
		}
		if (texts.length) {
			parts.push(`${scope.label}:\n${texts.join('\n\n')}`);
		}
	}
	if (full === 0 && rest.length === 0) {
		return { full: 0, listed: 0 };
	}
	if (rest.length) {
		parts.push(`Not sent in full (too long), name and description only:\n${rest.join('\n')}`);
	}
	const block = [
		CARD_MEMORY_HEADING,
		'Saved memories: User memory holds the user\'s own preferences, Workspace memory the conventions and decisions of this workspace. They may be outdated: when one disagrees with the prompt, follow the prompt.',
		...parts
	].join('\n\n');
	const total = full + rest.length;
	const note = rest.length
		? `Memory: ${full} of ${total} memories were sent in full; the other ${rest.length} did not fit in ${limit.toLocaleString('en-US')} characters, so only their names and descriptions were sent.`
		: undefined;
	return { block, ...(note ? { note } : {}), full, listed: rest.length };
}

/** The AI Prompt card's prompt with the memory block before it (switch on), or the prompt as it is (off). */
export function withCardMemory(prompt: string, memoryBlock: string | undefined): string {
	return memoryBlock ? `${memoryBlock}\n\n--- [PROMPT] ---\n${prompt}` : prompt;
}
