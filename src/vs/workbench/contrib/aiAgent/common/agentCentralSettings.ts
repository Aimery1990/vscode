/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CODING_PERMISSIONS } from './aiAgentToolGroups.js';

/*
 * CI-239 (ANYAG-0999): the Agent Central permission settings in one place. The setting keys are written once here
 * (C17), and the rule "what Agent Central may do with files and commands" is one function (C2) used both by the tools
 * (codingToolsService.centralPermissions) and by Settings > Workspace Permissions, so the page shows exactly what
 * applies.
 */

/** Agent Central: "Files and commands" (CI-202: default read; off: no file access; full: also changes and commands). */
export const CENTRAL_CODING_SETTING = 'anyagent.agentCentral.filesAndCommands';
/** CI-202 (C1): Agent Central: single actions the user always allowed (create / change / delete files, run commands). */
export const CENTRAL_ALSO_ALLOWED_SETTING = 'anyagent.agentCentral.alsoAllowed';
export const CENTRAL_ALSO_ALLOWED_IDS: readonly string[] = ['files.create', 'files.change', 'files.delete', 'commands.run'];
/** Agent Central: folders it may use besides the open workspace folders. */
export const CENTRAL_CODING_FOLDERS_SETTING = 'anyagent.agentCentral.codingFolders';
/** CI-276: those of the coding folders that Agent Central may only read. */
export const CENTRAL_READ_ONLY_FOLDERS_SETTING = 'anyagent.agentCentral.readOnlyFolders';
/** CI-189: Agent Central may run SSH components (commands on other computers). Default off. */
export const CENTRAL_SSH_SETTING = 'anyagent.agentCentral.sshComponents';
/** CI-189: Agent Central may run Browser components and HTTP requests that send data. Default off. */
export const CENTRAL_WEB_SETTING = 'anyagent.agentCentral.webRequests';
export type CentralCodingMode = 'off' | 'read' | 'full';

/** CI-202: the mode of a setting value: "off" and "full" as set; anything else (not set, unknown) is the default "read". */
export function centralModeOf(v: unknown): CentralCodingMode {
	return v === 'off' || v === 'full' ? v : 'read';
}

/** CI-239: the single actions of the "Also allowed" setting that apply (known ids only, each once, in a fixed order). */
export function centralAlsoAllowedOf(v: unknown): string[] {
	const list = Array.isArray(v) ? v : [];
	return CENTRAL_ALSO_ALLOWED_IDS.filter(id => list.includes(id));
}

/** CI-239: the file and command permissions Agent Central has (the mode plus the single actions always allowed). */
export function centralCodingPermissionsOf(mode: CentralCodingMode, also: readonly string[]): string[] {
	if (mode === 'full') {
		return [...CODING_PERMISSIONS];
	}
	return CODING_PERMISSIONS.filter(id => (id === 'files.read' && mode === 'read') || also.includes(id));
}

/** CI-239: a single action always allowed, in plain words for Settings (name and what it means). */
export function centralAlsoAllowedWords(id: string): { readonly name: string; readonly desc: string } {
	switch (id) {
		case 'files.create': return { name: 'Create files without asking', desc: 'Agent Central creates new files in its folders without asking you.' };
		case 'files.change': return { name: 'Change files without asking', desc: 'Agent Central changes existing files in its folders without asking you.' };
		case 'files.delete': return { name: 'Delete files without asking', desc: 'Agent Central deletes files in its folders without asking you.' };
		case 'commands.run': return { name: 'Run commands without asking', desc: 'Agent Central runs change commands in its folders without asking you (high-risk commands still ask).' };
		default: return { name: id, desc: '' };
	}
}
