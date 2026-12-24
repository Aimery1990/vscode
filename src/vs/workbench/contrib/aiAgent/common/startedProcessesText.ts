/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { IClosedProcess, IStartedProcess } from '../../../../platform/git/common/localGitService.js';

/*
 * CI-257 (ANYAG-1038): the words for what a command left running: in the command's result (for the model) and at the
 * end of a run (for the user). Pure. `label`: the masked short name of a process.
 */

type Label = (p: IStartedProcess) => string;

const MAX_LISTED = 5;
const MAX_LABEL = 60;

/** "node server.mjs --port 3000": the program and its arguments, folders left out, cut to 60 characters. */
export function shortProcessLabel(p: { readonly name: string; readonly command: string }, args = true): string {
	// after the program's own path ("/x/My App.app/Contents/MacOS/My App --port 1")
	const at = ` ${p.command} `.replace(/^ /, '/').indexOf(`/${p.name} `);
	const rest = !args ? '' : (at >= 0 ? p.command.slice(at + p.name.length) : p.command.replace(/^\S+/, '')).trim().replace(/•+/g, '…');
	const text = `${p.name} ${rest.split(/\s+/).map(a => a.replace(/^((?:--?[\w-]+=)?)\/(?:[^/]+\/)*([^/]+)\/?$/, '$1$2')).join(' ')}`.trim();
	return text.length > MAX_LABEL ? `${text.slice(0, MAX_LABEL - 1)}…` : text;
}

function clock(ms: number): string {
	const d = new Date(ms);
	return [d.getHours(), d.getMinutes(), d.getSeconds()].map(n => String(n).padStart(2, '0')).join(':');
}

function listOf(list: readonly IStartedProcess[], label: Label, since: boolean): string {
	const shown = list.slice(0, MAX_LISTED).map(p => `pid ${p.pid} (${label(p)}${p.children ? `, +${p.children} child process${p.children === 1 ? '' : 'es'}` : ''})${since ? ` since ${clock(p.startedAt)}` : ''}`);
	return `${shown.join('; ')}${list.length > MAX_LISTED ? `; and ${list.length - MAX_LISTED} more` : ''}`;
}

const count = (n: number) => `${n} process${n === 1 ? '' : 'es'}`;

/** What a command's result says about the processes it started; undefined: nothing to say. */
export function commandProcessesNote(r: { readonly stillRunning?: readonly IStartedProcess[]; readonly closedProcesses?: readonly IClosedProcess[] }, label: Label, closedAtEnd: boolean): string | undefined {
	const parts: string[] = [];
	const closed = r.closedProcesses ?? [];
	if (closed.length) {
		parts.push(`Closed with the command: ${listOf(closed, label, false)}.`);
	}
	const open = (r.stillRunning ?? []).filter(p => !p.kept);
	if (open.length) {
		parts.push(`This command left ${count(open.length)} running: ${listOf(open, label, true)}. Stop with: kill ${open.slice(0, MAX_LISTED).map(p => p.pid).join(' ')}. ${closedAtEnd ? 'Keep it only if a later step needs it; what still runs is closed when this run ends.' : 'It stays open until it is stopped.'}`);
	}
	const kept = (r.stillRunning ?? []).filter(p => p.kept);
	if (kept.length) {
		parts.push(`Left open, never closed by AnyAgent (an app or a shared background program): ${listOf(kept, label, false)}.`);
	}
	return parts.length ? parts.join(' ') : undefined;
}

/** What the run's log says when its commands' leftovers were closed; undefined: there were none. */
export function runProcessesNote(end: { readonly closed: readonly IClosedProcess[]; readonly stillRunning: readonly IStartedProcess[] }, label: Label): string | undefined {
	const parts: string[] = [];
	if (end.closed.length) {
		const forced = end.closed.filter(p => p.forced).length;
		parts.push(`Closed ${count(end.closed.length)} the commands of this run left running: ${listOf(end.closed, label, false)}${forced ? ` (${forced} by force)` : ''}.`);
	}
	const kept = end.stillRunning.filter(p => p.kept);
	if (kept.length) {
		parts.push(`Left open, because it may be yours (an app or a shared background program): ${listOf(kept, label, false)}.`);
	}
	const stuck = end.stillRunning.filter(p => !p.kept);
	if (stuck.length) {
		parts.push(`Could not close: ${listOf(stuck, label, false)}.`);
	}
	return parts.length ? parts.join(' ') : undefined;
}
