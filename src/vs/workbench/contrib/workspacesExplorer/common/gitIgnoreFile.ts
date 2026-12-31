/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/** Files AnyAgent makes for itself and can make again. */
export const OWN_TEMPORARY_FILES = ['/.anyagent/index/', '**/.agents/cache/', '**/.agents/**/*.tmp', '**/.agents/ai_agent_runs/*.progress.json'];
export const TEMPORARY_FILES_TITLE = '# AnyAgent: caches and temporary files';

/** The run logs of AI Agent cards (not the work logs of a ticket: `.agents/worklog.md`, `.agents/Worklogs/`). */
const RUN_LOGS_LINE = '**/.agents/ai_agent_runs/';
const RUN_LOGS_TITLE = '# AnyAgent: run logs of AI Agent cards';

/** CI-326: the `.gitignore` for a repository that has none. */
export const NEW_IGNORE_FILE = [TEMPORARY_FILES_TITLE, ...OWN_TEMPORARY_FILES, '', '# Files of macOS', '.DS_Store', '', '# Passwords and keys', '.env', ''].join('\n');

export const isRunLog = (path: string) => /(^|\/)\.agents\/ai_agent_runs\//.test(path);

export const leavesOutRunLogs = (ignoreFile: string) => ignoreFile.split(/\r?\n/).includes(RUN_LOGS_LINE);

/** `ignoreFile` with the line for the run logs at its end; everything else in it is unchanged. */
export function withRunLogsLeftOut(ignoreFile: string): string {
	if (leavesOutRunLogs(ignoreFile)) {
		return ignoreFile;
	}
	const eol = ignoreFile.includes('\r\n') ? '\r\n' : '\n';
	return `${ignoreFile}${!ignoreFile || ignoreFile.endsWith('\n') ? '' : eol}${ignoreFile ? eol : ''}${RUN_LOGS_TITLE}${eol}${RUN_LOGS_LINE}${eol}`;
}
