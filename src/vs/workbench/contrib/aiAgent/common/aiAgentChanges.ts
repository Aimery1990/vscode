/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * CI-141: "What the agent changed" of an AI Agent run. Built ONLY from the results of tool calls that really ran and
 * succeeded (never from the model's text): tickets created / changed / removed, templates changed, tickets and
 * workflows run (with their result), workspaces added. Stored in the card value as `changes` (read with
 * anyagent_get_ticket_data); the card's output variable stays the answer only.
 * Also: the ticket IDs the answer names that this run never touched and that do not exist (a visible warning).
 */

export type AiAgentChangeKind = 'created' | 'changed' | 'removed' | 'template' | 'ran' | 'workspace'
	// CI-188: files of the allowed folders and commands
	| 'file_created' | 'file_changed' | 'file_deleted' | 'command'
	// CI-189: components run directly (anyagent_run_component)
	| 'component';

/** What a change item opens. */
export type AiAgentChangeTarget = 'ticket' | 'template' | 'workflow' | 'workspace' | 'file' | 'command';

export interface IAiAgentChange {
	readonly kind: AiAgentChangeKind;
	/** Ticket ID, template ID, workflow run ID or workspace ID (e.g. `DEMO-0000`). */
	readonly id: string;
	/** Ticket title, template name, workflow name or workspace name, when the tool said. */
	readonly title?: string;
	readonly open: AiAgentChangeTarget;
	/**
	 * What opens it: ticket -> its Ticket Path or ID; template -> its ID; workflow -> the workflow URI; workspace -> its
	 * folder (file system path).
	 */
	readonly target: string;
	/** Plain words, e.g. "created", "status Done", "turned off", "succeeded", "failed: Check 'x'", "started". */
	readonly what?: string;
	/** The tool that made the change (the last one, when merged). */
	readonly tool: string;
	/** CI-188: a file: the unified diff from before the run to now (cut to 30k characters). */
	readonly diff?: string;
	/** CI-188: a file: lines added / removed by the run. */
	readonly added?: number;
	readonly removed?: number;
	/** CI-188: a command: its exit code. */
	readonly exitCode?: number;
	/** CI-251: a command: what it changed ("changed a.ts; commit 1a2b3c4 "Fix it""), or that all it can do is read. */
	readonly effect?: string;
	readonly reads?: true;
}

/** The headings of the card's "What the agent changed" section, in order. */
export const AI_AGENT_CHANGE_GROUPS: readonly { readonly kind: AiAgentChangeKind; readonly label: string }[] = [
	{ kind: 'created', label: 'Created tickets' },
	{ kind: 'changed', label: 'Changed tickets' },
	{ kind: 'removed', label: 'Removed tickets' },
	{ kind: 'template', label: 'Templates changed' },
	{ kind: 'ran', label: 'Tickets and workflows run' },
	{ kind: 'workspace', label: 'Workspaces added' },
	{ kind: 'file_created', label: 'Files created' },
	{ kind: 'file_changed', label: 'Files changed' },
	{ kind: 'file_deleted', label: 'Files deleted' },
	{ kind: 'command', label: 'Commands run' },
	{ kind: 'component', label: 'Components run' }
];

export function isFileChange(kind: AiAgentChangeKind): boolean {
	return kind === 'file_created' || kind === 'file_changed' || kind === 'file_deleted';
}

/**
 * CI-188: the change item of one file from its content before the run (undefined: it did not exist) and now
 * (undefined: deleted). Undefined when the run left it as it was (or created and deleted it again).
 */
export function fileChangeItem(path: string, before: string | undefined, after: string | undefined, tool: string, diff: { diff: string; added: number; removed: number }, shown?: string): IAiAgentChange | undefined {
	if (before === after) {
		return undefined;
	}
	const kind: AiAgentChangeKind = before === undefined ? 'file_created' : after === undefined ? 'file_deleted' : 'file_changed';
	// the card shows the path inside the agent's first folder (the full path is the target)
	const name = shown || (path.split(/[/\\]/).filter(Boolean).pop() ?? path);
	const what = kind === 'file_deleted' ? `deleted (${diff.removed} lines)` : `+${diff.added} -${diff.removed}`;
	return { kind, id: path, title: name, open: 'file', target: path, tool, what, diff: diff.diff, added: diff.added, removed: diff.removed };
}

/** CI-188: the list with the item of `path` replaced by `item` (removed when undefined), in first-touched order. */
export function setFileChange(list: readonly IAiAgentChange[], path: string, item: IAiAgentChange | undefined): IAiAgentChange[] {
	const i = list.findIndex(c => isFileChange(c.kind) && c.id === path);
	const out = [...list];
	if (i >= 0) {
		if (item) {
			out[i] = item;
		} else {
			out.splice(i, 1);
		}
	} else if (item) {
		out.push(item);
	}
	return out;
}

/** CI-189: the item of a component the run ran directly (one per call, numbered). */
export function componentChangeItem(n: number, type: string, label: string, status: string, durationMs: number): IAiAgentChange {
	return { kind: 'component', id: `component-${n}`, title: `${label} (${type})`, open: 'command', target: '', tool: 'anyagent_run_component', what: `${status === 'success' ? 'succeeded' : status}, ${durationMs} ms` };
}

/** CI-188: the item of a command the run ran (one per call, numbered). */
export function commandChangeItem(n: number, command: string, cwd: string, exitCode: number, status: string, effect = '', reads = false): IAiAgentChange {
	return { kind: 'command', id: `command-${n}`, title: command.length > 300 ? `${command.slice(0, 297)}...` : command, open: 'command', target: cwd, tool: 'anyagent_run_command', what: status, exitCode, ...(effect ? { effect } : {}), ...(reads ? { reads: true } : {}) };
}

function isRecord(v: unknown): v is Record<string, unknown> {
	return !!v && typeof v === 'object' && !Array.isArray(v);
}

function str(v: unknown): string | undefined {
	return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

function strs(v: unknown): string[] {
	const list = Array.isArray(v) ? v : [v];
	return list.map(x => isRecord(x) ? (str(x.ticket_id) ?? str(x.id) ?? str(x.ticketId)) : str(x)).filter((x): x is string => !!x);
}

function lastSegment(ref: string): string {
	const segs = ref.split(/[/\\]/).filter(Boolean);
	return segs.length > 0 ? segs[segs.length - 1] : ref;
}

function parse(text: string): Record<string, unknown> {
	try {
		const v = JSON.parse(text);
		return isRecord(v) ? v : {};
	} catch {
		return {};
	}
}

function ticket(kind: 'created' | 'changed' | 'removed', ref: string, tool: string, title?: string, what?: string, path?: string): IAiAgentChange {
	const id = lastSegment(ref);
	return { kind, id, open: 'ticket', target: path || ref, tool, ...(title ? { title } : {}), ...(what ? { what } : {}) };
}

/**
 * The changes one SUCCESSFUL tool call made (the caller passes only calls that ran and did not fail), from the tool's
 * result (its JSON text) and, where the result does not say, from the arguments.
 */
export function changesFromToolResult(tool: string, args: Readonly<Record<string, unknown>>, resultText: string): IAiAgentChange[] {
	const r = parse(resultText);
	switch (tool) {
		case 'anyagent_create_ticket': {
			const id = str(r.ticket_id);
			return id ? [ticket('created', id, tool, str(r.title) ?? str(args.title), 'created')] : [];
		}
		case 'CREATE_TICKETS': {
			const id = str(r.ticketId);
			return id ? [ticket('created', id, tool, str(r.title) ?? str(args.title) ?? str(r.ticketName), 'created')] : [];
		}
		case 'anyagent_update_ticket': {
			const id = str(r.ticket_id) ?? str(args.ticket_id);
			if (!id) {
				return [];
			}
			const status = isRecord(r.status_change) ? str(r.status_change.to) : undefined;
			const keys = isRecord(args.updates) ? Object.keys(args.updates).map(k => k.replace(/^\/+/, '')) : [];
			const what = status ? `Status ${status}` : (keys.length ? keys.slice(0, 3).join(', ') + (keys.length > 3 ? ', ...' : '') : 'changed');
			return [ticket('changed', id, tool, undefined, what, str(r.ticket_path))];
		}
		case 'anyagent_edit_workflow': {
			// CI-144: the workflow canvas of a ticket
			const id = str(r.ticket_id) ?? str(args.ticket_id);
			const n = Array.isArray(r.done) ? r.done.length : 0;
			// CI-164: the templates its Create Tickets steps use that got the Inputs their cards need
			const templates: IAiAgentChange[] = (Array.isArray(r.templates_updated) ? r.templates_updated.filter(isRecord) : []).flatMap(t => {
				const tid = str(t.template);
				const added = Array.isArray(t.inputs_added) ? t.inputs_added.filter(isRecord).map(a => str(a.name)).filter((x): x is string => !!x) : [];
				return tid ? [{ kind: 'template' as const, id: tid, open: 'template' as const, target: tid, tool, ...(str(t.name) ? { title: str(t.name) } : {}), what: `Inputs added: ${added.join(', ')}` }] : [];
			});
			return [...(id ? [ticket('changed', id, tool, undefined, `workflow canvas (${n} change${n === 1 ? '' : 's'})`)] : []), ...templates];
		}
		case 'anyagent_manage_attachments':
		case 'anyagent_operate_ticket_table': {
			const id = str(r.ticket_id) ?? str(args.ticket_id);
			return id ? [ticket('changed', id, tool, undefined, tool === 'anyagent_manage_attachments' ? 'attachments' : 'table rows')] : [];
		}
		case 'anyagent_move_ticket': {
			const id = str(r.ticket_id) ?? str(args.ticket_id);
			return id ? [ticket('changed', id, tool, undefined, `moved${str(r.to) ? ` to ${str(r.to)}` : ''}`)] : [];
		}
		case 'anyagent_manage_links': {
			const changes = Array.isArray(r.changes) ? r.changes.filter(isRecord) : [];
			const ids = changes.length > 0 ? changes.map(c => str(c.ticket) ?? str(c.ticket_id)).filter((x): x is string => !!x) : strs(args.source_ticket_ids);
			return [...new Set(ids)].map(id => ticket('changed', id, tool, undefined, 'links'));
		}
		case 'anyagent_delete_ticket': {
			const id = str(r.ticket_id) ?? str(args.ticket_id);
			if (!id) {
				return [];
			}
			const what = r.moved_to_os_trash === true ? 'moved to the Trash' : `removed${str(r.status_set_to) ? ` (${str(r.status_set_to)})` : ''}`;
			const children = strs(r.cascaded_child_tickets).map(c => ticket('removed', c, tool, undefined, `${what}, with ${lastSegment(id)}`));
			return [ticket('removed', id, tool, undefined, what), ...children];
		}
		case 'anyagent_generate_custom_module': {
			const mod = isRecord(r.module) ? r.module : {};
			const id = str(mod.id) ?? str(args.module_id);
			return id ? [{ kind: 'template', id, open: 'template', target: id, tool, ...(str(mod.name) ? { title: str(mod.name) } : {}), what: str(r.action) ?? 'changed' }] : [];
		}
		case 'anyagent_edit_components': {
			// CI-31: cards of a template or of a Freestyle ticket
			const n = [r.added, r.changed, r.removed].reduce<number>((a, l) => a + (Array.isArray(l) ? l.length : 0), 0);
			const what = `cards (${n} change${n === 1 ? '' : 's'})`;
			const tpl = str(r.template_id) ?? str(args.template_id);
			if (tpl) {
				return [{ kind: 'template', id: tpl, open: 'template', target: tpl, tool, what }];
			}
			const id = str(r.ticket_id) ?? str(args.ticket_id);
			return id ? [ticket('changed', id, tool, undefined, what)] : [];
		}
		case 'anyagent_toggle_custom_module_status': {
			const id = str(r.module_id) ?? str(args.module_id);
			const action = String(args.action ?? '').toLowerCase();
			return id ? [{ kind: 'template', id, open: 'template', target: id, tool, ...(str(r.module_name) ? { title: str(r.module_name) } : {}), what: action === 'disable' ? 'turned off' : 'turned on' }] : [];
		}
		case 'anyagent_delete_custom_module': {
			const id = str(r.deleted_module_id) ?? str(args.module_id);
			return id ? [{ kind: 'template', id, open: 'template', target: id, tool, what: 'deleted' }] : [];
		}
		case 'anyagent_run_ticket': {
			if (Array.isArray(r.items) || Array.isArray(r.succeeded)) {
				// "and its children": one item per ticket, by its last run
				const out: IAiAgentChange[] = [];
				for (const [list, what] of [[r.succeeded, 'succeeded'], [r.failed, 'failed'], [r.waiting, 'waiting for a person']] as const) {
					for (const id of strs(list)) {
						out.push({ kind: 'ran', id, open: 'ticket', target: id, tool, what });
					}
				}
				return out;
			}
			const id = str(r.ticketId) ?? str(args.ticket_id);
			if (!id) {
				return [];
			}
			const failed = isRecord(r.failedStep) ? str(r.failedStep.label) : undefined;
			const outcome = str(r.outcome);
			const what = r.success === true ? (outcome === 'waiting' ? 'waiting for a person' : 'succeeded') : `failed${failed ? ` at '${failed}'` : ''}`;
			return [{ kind: 'ran', id: lastSegment(id), open: 'ticket', target: id, tool, ...(str(r.title) ? { title: str(r.title) } : {}), what: str(args.only_card) ? `${what} (only card '${str(args.only_card)}')` : what }];
		}
		case 'anyagent_execute_workflow': {
			const runId = str(r.runId);
			const uri = str(r.workflowUri) ?? str(args.workflow_uri);
			return runId && uri ? [{ kind: 'ran', id: runId, open: 'workflow', target: uri, tool, ...(str(r.workflowName) ? { title: str(r.workflowName) } : {}), what: r.startedNewRun === false ? `already running (${str(r.status) ?? 'running'})` : `started (${str(r.status) ?? 'running'})` }] : [];
		}
		case 'anyagent_resume_workflow_step':
		case 'anyagent_stop_workflow': {
			const runId = str(r.runId) ?? str(args.run_id);
			return runId ? [{ kind: 'ran', id: runId, open: 'workflow', target: '', tool, what: tool === 'anyagent_stop_workflow' ? 'stopped' : 'continued' }] : [];
		}
		case 'anyagent_create_workspace':
		case 'anyagent_add_existing_workspace': {
			const ws = isRecord(r.workspace) ? r.workspace : {};
			const path = str(ws.path);
			const id = str(ws.workspace_id) ?? str(ws.code) ?? path;
			return id && path ? [{ kind: 'workspace', id, open: 'workspace', target: path, tool, ...(str(ws.name) ? { title: str(ws.name) } : {}), what: tool === 'anyagent_create_workspace' ? 'created' : 'added' }] : [];
		}
		default:
			return [];
	}
}

/**
 * Adds `next` to the list: one item per ticket / template / run / workspace. A ticket created in this run stays
 * "created" when it is changed later; a removed ticket is listed only as removed. A workflow run continued or stopped
 * later keeps its workflow (what changes).
 */
export function mergeAiAgentChanges(list: readonly IAiAgentChange[], next: readonly IAiAgentChange[]): IAiAgentChange[] {
	const out = [...list];
	const isTicket = (k: AiAgentChangeKind) => k === 'created' || k === 'changed' || k === 'removed';
	for (const c of next) {
		const same = (o: IAiAgentChange) => o.id.toLowerCase() === c.id.toLowerCase() && (isTicket(c.kind) ? isTicket(o.kind) : o.kind === c.kind);
		const i = out.findIndex(same);
		if (i < 0) {
			out.push(c);
			continue;
		}
		const old = out[i];
		if (isTicket(c.kind)) {
			if (c.kind === 'removed') {
				out[i] = { ...c, ...(old.title && !c.title ? { title: old.title } : {}) };
			} else if (old.kind === 'changed' && c.kind === 'changed') {
				const what = [...new Set([...(old.what ?? '').split(', '), ...(c.what ?? '').split(', ')].filter(w => w && w !== 'changed'))].join(', ');
				out[i] = { ...old, what: what || 'changed', tool: c.tool };
			}
			// created stays created; removed stays removed
			continue;
		}
		out[i] = { ...old, ...c, target: c.target || old.target, title: c.title ?? old.title };
	}
	return out;
}

/** Ticket IDs (e.g. DEMO-0012) named in a text, in order, without repeats. */
export function ticketIdsInText(text: string): string[] {
	const out: string[] = [];
	for (const m of String(text ?? '').matchAll(/\b([A-Z][A-Z0-9]{1,15})-(\d{4,6})\b/g)) {
		if (!out.includes(m[0])) {
			out.push(m[0]);
		}
	}
	return out;
}

/** The warning of a run whose answer names tickets that the run never touched and that do not exist (or undefined). */
export function answerIdWarning(missing: readonly string[]): string | undefined {
	if (missing.length === 0) {
		return undefined;
	}
	const names = missing.join(', ');
	return `Check the answer: the answer names ${names}, but no tool in this run touched ${missing.length === 1 ? 'that ticket' : 'these tickets'}, and ${missing.length === 1 ? 'that ticket does' : 'these tickets do'} not exist.`;
}

/**
 * The IDs of `answer` that are suspicious: not in `touched` (IDs seen in this run's tool calls and results) and, by
 * `exists`, not an existing ticket (`undefined` from `exists` = cannot tell, e.g. no workspace has that code: not
 * reported).
 */
export async function findUntouchedMissingIds(answer: string, touched: ReadonlySet<string>, exists: (id: string) => Promise<boolean | undefined>): Promise<string[]> {
	const out: string[] = [];
	for (const id of ticketIdsInText(answer)) {
		if (touched.has(id.toUpperCase())) {
			continue;
		}
		let found: boolean | undefined;
		try {
			found = await exists(id);
		} catch {
			found = undefined;
		}
		if (found === false) {
			out.push(id);
		}
	}
	return out;
}
