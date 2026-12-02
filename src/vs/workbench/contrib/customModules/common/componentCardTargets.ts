/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { normalizeHttpTicketValue } from '../../entityPersistence/common/entityPersistence.js';
import { GIT_COMMAND_INFO, effectiveGitConfig, gitCommandOf, normalizeGitTicketValue, pickGitConfig } from './gitComponent.js';
import { effectiveShellConfig, normalizeShellTicketValue, pickShellConfig, shellTypeOf } from './shellComponent.js';

/**
 * UI-80: the target line of the component cards in the shared card style (the text under the card title, like
 * "Aliyun / qwen3.7-flash" of the AI Prompt card): what the card runs and where. The ticket's own value wins over the
 * template / Freestyle structure, as on the card.
 */

/** "git status · ~/repo" (the repository: the workspace folder when none is set). */
export function gitCardTarget(storedTicketValue: string, field: object | undefined): string {
	const config = effectiveGitConfig(pickGitConfig(field), normalizeGitTicketValue(storedTicketValue) ?? {});
	const command = gitCommandOf(config);
	const repo = String(config.gitRepoPath ?? '').trim();
	return `git ${GIT_COMMAND_INFO[command]?.label ?? command} · ${repo || 'workspace folder'}`;
}

/** "zsh · ~/project" (the working directory: the workspace folder when none is set). */
export function shellCardTarget(storedTicketValue: string, field: object | undefined): string {
	const config = effectiveShellConfig(pickShellConfig(field), normalizeShellTicketValue(storedTicketValue) ?? {});
	const cwd = String(config.shellCwd ?? '').trim();
	return `${shellTypeOf(config)} · ${cwd || 'workspace folder'}`;
}

/** "GET https://api.example.com/items" (no URL yet: "GET (no URL)"). */
export function httpCardTarget(storedTicketValue: string, field: object | undefined): string {
	let stored: Record<string, unknown> = {};
	try {
		stored = { ...(normalizeHttpTicketValue(JSON.parse(storedTicketValue || '{}')) ?? {}) };
	} catch {
		stored = {};
	}
	const own = (field ?? {}) as { httpMethod?: unknown; httpUrl?: unknown };
	const method = String(stored.httpMethod ?? own.httpMethod ?? 'GET').toUpperCase();
	const url = String(stored.httpUrl ?? own.httpUrl ?? '').trim();
	return `${method} ${url || '(no URL)'}`;
}

/** "Python · .venv/bin/python" (no interpreter set: auto-detect). */
export function pythonCardTarget(interpreter: string | undefined): string {
	const path = String(interpreter ?? '').trim();
	return `Python · ${path || 'auto-detect (.venv or python3)'}`;
}
