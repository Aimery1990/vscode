/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { isWindows } from '../../../../base/common/platform.js';
import { onlyReads } from './requestActions.js';
import { classifyCommand } from './commandKind.js';
import type { IPermissionRequest } from './permissionRequest.js';

/*
 * CI-284: what happens to a permission request nobody answers in time. AnyAgent decides it from the call itself, never
 * from what the AI says about it, and only for this one call:
 *
 * | Request                                                                    | Nobody answers      |
 * |----------------------------------------------------------------------------|---------------------|
 * | only reads (files, tickets, a read-only command) in another place          | allowed once        |
 * | git push of the branch it is on, from its own code to a known remote       | allowed once        |
 * | (ownPush.ts)                                                               |                     |
 * | a web request of an HTTP Request card of its own workspace, older than the | allowed once        |
 * | run (ownApiCard.ts)                                                        |                     |
 * | everything else: changes, deleting, sending, protected or private places,  | not allowed         |
 * | sudo, a person's Confirm, a missing permission, and all that is not clear  |                     |
 */

const RUN_COMMAND = 'anyagent_run_command';
const RUN_COMPONENT = 'anyagent_run_component';
/** The tools that read files (READ_TOOLS of permissionRequest.ts, which imports this file). */
const READS_FILES: readonly string[] = ['anyagent_read_file', 'anyagent_list_files', 'anyagent_search_files', 'anyagent_project_map', 'anyagent_find_symbol', 'anyagent_file_outline', 'anyagent_look_at_image'];

/** Whether a call certainly changes nothing: by its tool, a command by every part of its line. */
export function onlyReadsCall(tool: string, args: Readonly<Record<string, unknown>>, windows = isWindows): boolean {
	if (tool !== RUN_COMMAND) {
		return READS_FILES.includes(tool) || onlyReads(tool);
	}
	const line = typeof args.command === 'string' ? args.command : '';
	const c = classifyCommand(line, windows);
	return !!line.trim() && c.kind === 'read' && !c.redirected && !c.subContent && c.acts.every(a => a.effect === 'look' && !a.blind)
		// (a place that is only known when it runs)
		&& c.segments.length > 0 && c.segments.every(s => s.words.every(w => !w.dyn)) && !/[`]|\$\(|[<>]\(/.test(line);
}

/** Whether AnyAgent allows this request once when nobody answers it. Whatever is not certain is not allowed. */
export function allowedAlone(r: IPermissionRequest, windows = isWindows): boolean {
	if (r.kind === 'risk') {
		return r.ownPush === true && r.push === true && r.tool === RUN_COMMAND;
	}
	if (r.limit || r.readOnly || r.closed || r.hit || r.web) {
		return false;
	}
	if (r.ownApi === true) {
		return r.kind === 'permission' && r.missing === 'web.request' && r.tool === RUN_COMPONENT;
	}
	let args: Record<string, unknown>;
	try {
		args = JSON.parse(r.args);
	} catch {
		return false;
	}
	if (!args || typeof args !== 'object' || !onlyReadsCall(r.tool, args, windows)) {
		return false;
	}
	switch (r.kind) {
		case 'folder': {
			const folders = r.folders ?? [r.missing];
			return folders.length > 0 && folders.every(f => /^(?:\/.|[A-Za-z]:[\\/])/.test(f) && !/[$`*?]/.test(f));
		}
		// a ticket or template of another workspace
		case 'permission': return r.missing === 'workspaces.read' && !!r.knownPlace;
		case 'once': return !!r.knownPlace;
		default: return false;
	}
}
