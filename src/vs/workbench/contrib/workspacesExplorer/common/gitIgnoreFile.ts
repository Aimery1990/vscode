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

/** A name for a repository, as GitHub allows it: `URBAY-0001 Urbay Store` is `URBAY-0001-Urbay-Store`. */
export function repositoryName(text: string): string {
	return text.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/-{2,}/g, '-').replace(/^[-.]+/, '').slice(0, 100).replace(/\.git$/i, '').replace(/[-.]+$/, '') || 'repository';
}

export const isRepositoryName = (text: string) => repositoryName(text) === text;

/** {@link NEW_IGNORE_FILE} for a folder of another repository: what that one leaves out here (`leftOut`) stays left out. */
export function newIgnoreFile(leftOut: readonly string[]): string {
	const known = (path: string) => isRunLog(path) || /(^|\/)(\.DS_Store|\.env)$|(^|\/)\.agents\/(cache\/|.*\.tmp$)|^\.anyagent\/index\//.test(path);
	const lines = leftOut.filter(path => !known(path)).map(path => `/${path.replace(/[\\[\]*?!#]/g, '\\$&').replace(/ $/, '\\ ')}`);
	return lines.length ? `${NEW_IGNORE_FILE}\n# Left out by the upper repository\n${lines.join('\n')}\n` : NEW_IGNORE_FILE;
}

/** `ignoreFile` with the line for the run logs at its end; everything else in it is unchanged. */
export function withRunLogsLeftOut(ignoreFile: string): string {
	if (leavesOutRunLogs(ignoreFile)) {
		return ignoreFile;
	}
	const eol = ignoreFile.includes('\r\n') ? '\r\n' : '\n';
	return `${ignoreFile}${!ignoreFile || ignoreFile.endsWith('\n') ? '' : eol}${ignoreFile ? eol : ''}${RUN_LOGS_TITLE}${eol}${RUN_LOGS_LINE}${eol}`;
}
