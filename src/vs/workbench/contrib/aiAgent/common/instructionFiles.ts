/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { join } from '../../../../base/common/path.js';
import { maskSecretsInTextForWeb } from '../../workspacesExplorer/common/aiSecretMask.js';

/*
 * CI-199 (ANYAG-0865): every workspace and every ticket has `.agents/instruction.md`, written by AnyAgent for the AI (the
 * ticket type's prompt, the ticket's prompt, its place). The AI Agent card gives its model the instruction.md of its
 * workspace and of its ticket; Agent Central the one of the workspace it is focused on (and of the ticket, when it works
 * on one). Read as they are (never written here), the workspace first (it changes least: stable bytes for prompt
 * caching), each shortened to INSTRUCTION_FILE_LIMIT characters and both to INSTRUCTION_TOTAL_LIMIT, secrets masked.
 */

export const INSTRUCTION_FILE_NAME = 'instruction.md';
/** The most characters of one instruction.md given to the model. */
export const INSTRUCTION_FILE_LIMIT = 6000;
/** The most characters of all instruction.md files of one prompt. */
export const INSTRUCTION_TOTAL_LIMIT = 10000;
export const INSTRUCTION_FILES_HEADING = '=== INSTRUCTION FILES (written by AnyAgent for the AI: the workspace\'s and the ticket\'s .agents/instruction.md) ===';

export interface IInstructionFile {
	readonly kind: 'workspace' | 'ticket';
	/** The file (absolute path). */
	readonly path: string;
	readonly text: string;
}

function clean(folder: string | undefined): string | undefined {
	const f = (folder ?? '').trim().replace(/[/\\]+$/, '');
	return f || undefined;
}

/**
 * The instruction.md files of a workspace folder and a ticket folder (native paths; either may be missing). A ticket that
 * is the workspace itself is read once. `read` gives a file's text, undefined when it is missing.
 */
export async function readInstructionFiles(read: (path: string) => Promise<string | undefined>, workspaceFolder?: string, ticketFolder?: string): Promise<IInstructionFile[]> {
	const out: IInstructionFile[] = [];
	const ws = clean(workspaceFolder);
	const ticket = clean(ticketFolder);
	for (const [kind, folder] of [['workspace', ws], ['ticket', ticket && ticket !== ws ? ticket : undefined]] as const) {
		if (!folder) {
			continue;
		}
		const path = join(folder, '.agents', INSTRUCTION_FILE_NAME);
		let text: string | undefined;
		try {
			text = await read(path);
		} catch {
			text = undefined;
		}
		if (text?.trim()) {
			out.push({ kind, path, text });
		}
	}
	return out;
}

/** The block of a system prompt (empty without files): each file with its path, shortened to the limits. */
export function instructionFilesBlock(files: readonly IInstructionFile[], perFile = INSTRUCTION_FILE_LIMIT, total = INSTRUCTION_TOTAL_LIMIT): string {
	if (files.length === 0) {
		return '';
	}
	const parts: string[] = [INSTRUCTION_FILES_HEADING, 'Follow them unless the goal, the card or the user says otherwise.'];
	let left = total;
	for (const f of files) {
		const body = maskSecretsInTextForWeb(f.text.replace(/\r\n/g, '\n').trim());
		const room = Math.max(0, Math.min(perFile, left));
		const shown = body.length > room ? `${body.slice(0, room)}\n[... ${body.length - room} more characters not shown]` : body;
		left -= Math.min(body.length, room);
		parts.push(`--- ${f.kind === 'workspace' ? 'Workspace' : 'Ticket'} instruction (${f.path}) ---\n${shown}`);
	}
	return parts.join('\n');
}
