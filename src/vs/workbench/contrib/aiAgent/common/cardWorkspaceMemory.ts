/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { dirname } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { MEMORY_INDEX_FILE, MEMORY_INDEX_MAX_LINES, WORKSPACE_MEMORY_SUBPATH } from '../../centeredChat/common/agentMemory.js';

/*
 * CI-163 (ANYAG-0704): the "Use workspace memory" switch of the AI Agent and AI Prompt cards. CI-194 (ANYAG-0852): on by
 * default for the AI Agent card (a card that never set it counts as on; an explicit false stays off); the AI Prompt card
 * stays off by default. On: the card's prompt gets the index of its
 * workspace's memory (`<workspace>/.agents/memory/MEMORY.md`, one line per memory) with a line saying it may be outdated.
 * Read only: the cards never get the memory tools.
 */

/** The card setting (template field property; for the AI Agent also a ticket value). */
export const CARD_MEMORY_SETTING = 'useWorkspaceMemory';
export const CARD_MEMORY_LABEL = 'Use workspace memory';
/** The label a card with the switch on shows on the ticket page. */
export const CARD_MEMORY_USED_LABEL = 'Uses workspace memory';
export const CARD_MEMORY_HELP = 'Give the AI this workspace\'s saved memories list (read only; it may be out of date). Off: the card works without memory.';

export const CARD_MEMORY_HEADING = '=== WORKSPACE MEMORY (read only) ===';

/** The card types with the switch: `ai_agent` (on by default, CI-194) and `ai_prompt` (off by default). */
export type CardMemoryCardType = 'ai_agent' | 'ai_prompt';

/** CI-194: what a card that never set the switch gets. */
export function cardMemoryDefault(cardType: CardMemoryCardType): boolean {
	return cardType === 'ai_agent';
}

/**
 * Whether the switch is on. An explicit true / "true" is on and an explicit false / "false" is off; anything else (not
 * set) is the card type's default: on for the AI Agent, off for the AI Prompt.
 */
export function isCardMemoryOn(value: unknown, cardType: CardMemoryCardType = 'ai_prompt'): boolean {
	const text = typeof value === 'string' ? value.trim().toLowerCase() : undefined;
	if (value === true || text === 'true') {
		return true;
	}
	if (value === false || text === 'false') {
		return false;
	}
	return cardMemoryDefault(cardType);
}

/** `<workspace>/.agents/memory/MEMORY.md` (a `.code-workspace` file stands for its folder). */
export function workspaceMemoryIndexUri(workspaceRoot: URI): URI {
	const folder = /\.code-workspace$/i.test(workspaceRoot.path) ? dirname(workspaceRoot) : workspaceRoot;
	return URI.joinPath(folder, ...WORKSPACE_MEMORY_SUBPATH, MEMORY_INDEX_FILE);
}

/**
 * The block added to the card's prompt: the index lines of MEMORY.md (its heading and help lines left out, at most 200
 * memory lines) and a line saying the memories may be outdated. `indexText` undefined: there is no memory file.
 */
export function buildCardMemoryBlock(indexText: string | undefined): string {
	const lines = (indexText ?? '').split(/\r?\n/).map(l => l.trimEnd()).filter(l => /^\s*[-*]\s+/.test(l));
	const shown = lines.length > MEMORY_INDEX_MAX_LINES ? [...lines.slice(0, MEMORY_INDEX_MAX_LINES - 1), `- (${lines.length - MEMORY_INDEX_MAX_LINES + 1} more memories are not listed here.)`] : lines;
	return [
		CARD_MEMORY_HEADING,
		'The saved memories of this workspace (one line each: name and what it says). They may be outdated: when one disagrees with the ticket, the card values or the instructions, follow those. You cannot read, add or change memories here.',
		shown.length > 0 ? shown.join('\n') : '(This workspace has no saved memories.)'
	].join('\n');
}

/** Reads the workspace's memory index and builds the block; a missing file gives the "no saved memories" block. */
export async function loadCardMemoryBlock(readText: (uri: URI) => Promise<string | undefined>, workspaceRoot: URI): Promise<string> {
	let text: string | undefined;
	try {
		text = await readText(workspaceMemoryIndexUri(workspaceRoot));
	} catch {
		text = undefined;
	}
	return buildCardMemoryBlock(text);
}

/** The AI Prompt card's prompt with the memory block before it (switch on), or the prompt as it is (off). */
export function withCardMemory(prompt: string, memoryBlock: string | undefined): string {
	return memoryBlock ? `${memoryBlock}\n\n--- [PROMPT] ---\n${prompt}` : prompt;
}
