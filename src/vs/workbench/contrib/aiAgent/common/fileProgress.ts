/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/** A file before and after a call (undefined: it did not exist / it was deleted). */
export interface IFileBeforeAfter {
	readonly path: string;
	readonly before?: string;
	readonly after?: string;
	/** It is gone, and it could be run (macOS, Linux). */
	readonly program?: boolean;
	/** AI-49: it is gone, and git ignored it: there is no copy of it. */
	readonly ignored?: true;
}

const slashes = (p: string) => p.replace(/\\/g, '/').replace(/^\.\//, '');

/** CI-251: whether two paths name the same file; one of them may be relative. */
export function isSameFile(a: string, b: string): boolean {
	const x = slashes(a);
	const y = slashes(b);
	return x === y || x.endsWith(`/${y}`) || y.endsWith(`/${x}`);
}

function canonical(value: unknown): string {
	if (Array.isArray(value)) {
		return `[${value.map(canonical).join(',')}]`;
	}
	if (value && typeof value === 'object') {
		const o = value as Record<string, unknown>;
		return `{${Object.keys(o).sort().map(k => `${JSON.stringify(k)}:${canonical(o[k])}`).join(',')}}`;
	}
	return JSON.stringify(value ?? null);
}

/** Arguments that are not content: the log record says something else each time. */
const NOT_CONTENT = new Set(['worklog_record', 'workspace_id', 'auto_open']);
const TABLE_WRITES = new Set(['define_columns', 'insert_rows', 'update_rows', 'set_rows', 'delete_rows', 'clear_rows', 'bind_sqlite', 'save_to_sqlite', 'update_in_sqlite', 'delete_from_sqlite']);

/**
 * CI-249: the ticket and template changes of one SUCCESSFUL tool call, for {@link FileProgress}: each changed part of a
 * ticket / template is a "file" ("ticket U1-0002", or "ticket U1-0002 /Status" for one field) and what was written is its
 * content, so the same value again, or a value set back and forth, is no new change. `[]`: the tool's result says that
 * nothing changed, or the tool changes no ticket or template.
 */
export function recordChanges(tool: string, args: Readonly<Record<string, unknown>>, resultText: string): IFileBeforeAfter[] {
	let r: Record<string, unknown>;
	try {
		const v = JSON.parse(resultText);
		r = v && typeof v === 'object' && !Array.isArray(v) ? v : {};
	} catch {
		return [];
	}
	if (r.success === false || r.nothing_changed) {
		return [];
	}
	const text = (v: unknown) => typeof v === 'string' && v.trim() ? v.trim() : undefined;
	const last = (id: string) => id.split(/[/\\]/).filter(Boolean).pop() ?? id;
	const ticketId = text(r.ticket_id) ?? text(r.ticketId) ?? text(args.ticket_id);
	const ticket = ticketId ? `ticket ${last(ticketId)}` : undefined;
	const content = canonical(Object.fromEntries(Object.entries(args).filter(([k]) => !NOT_CONTENT.has(k))));
	const one = (path: string | undefined, part: string, after: string | undefined = content, before?: string): IFileBeforeAfter[] => path ? [{ path: part ? `${path} ${part}` : path, before, after }] : [];
	const count = (...lists: unknown[]) => lists.reduce<number>((n, l) => n + (Array.isArray(l) ? l.length : 0), 0);
	switch (tool) {
		case 'anyagent_create_ticket':
		case 'CREATE_TICKETS': return one(ticket, '', 'created');
		case 'anyagent_delete_ticket': return one(ticket, '', 'removed');
		case 'anyagent_move_ticket': return one(ticket, '/Parent', text(r.to) ?? content);
		case 'anyagent_manage_links': return Array.isArray(r.changes) && !r.changes.length ? [] : one(ticket ?? 'ticket links', '/Links');
		case 'anyagent_manage_attachments': return args.action === 'add' || args.action === 'remove' ? one(ticket, '/Attachments') : [];
		case 'anyagent_operate_ticket_table': return TABLE_WRITES.has(String(args.operation)) ? one(ticket, '/Table') : [];
		case 'anyagent_update_ticket': {
			const updates = args.updates && typeof args.updates === 'object' ? Object.entries(args.updates as Record<string, unknown>) : [];
			const from = r.status_change && typeof r.status_change === 'object' ? text((r.status_change as Record<string, unknown>).from) : undefined;
			const other = Object.entries(args).filter(([k]) => k !== 'updates' && k !== 'ticket_id' && !NOT_CONTENT.has(k));
			return [...updates, ...other].flatMap(([k, v]) => one(ticket, k.startsWith('/') ? k : `/${k}`, canonical(v), from !== undefined && /(^|\/)status$/i.test(k) ? canonical(from) : undefined));
		}
		case 'anyagent_edit_components': {
			const template = text(r.template_id) ?? text(args.template_id);
			return count(r.added, r.changed, r.removed) ? one(template ? `template ${template}` : ticket, '/Cards') : [];
		}
		case 'anyagent_edit_workflow': return count(r.done) ? one(ticket, '/Workflow') : [];
		case 'anyagent_workflow_code': return args.action === 'write' ? one(ticket ?? 'workflow', '/Workflow') : [];
		case 'anyagent_generate_custom_module': {
			const module = r.module && typeof r.module === 'object' ? r.module as Record<string, unknown> : {};
			const id = text(module.id) ?? text(args.module_id);
			const changes = r.changes && typeof r.changes === 'object' ? r.changes as Record<string, unknown> : undefined;
			const cards = changes?.cards && typeof changes.cards === 'object' ? changes.cards as Record<string, unknown> : {};
			const same = r.action !== 'created' && !!changes && !count(changes.settings_changed, cards.added, cards.changed, cards.removed);
			return id && !same ? one(`template ${id}`, '') : [];
		}
		case 'anyagent_toggle_custom_module_status': return one(text(r.module_id) ?? text(args.module_id) ? `template ${text(r.module_id) ?? text(args.module_id)}` : undefined, '/On', String(args.action ?? ''));
		case 'anyagent_delete_custom_module': return one(text(r.deleted_module_id) ?? text(args.module_id) ? `template ${text(r.deleted_module_id) ?? text(args.module_id)}` : undefined, '', 'deleted');
		default: return [];
	}
}

/** At most this many files the run read or changed are compared around a command (the newest). */
export const WATCHED_FILES_MAX = 100;

/** Two hashes and the length: the contents themselves are not kept. */
function contentKey(text: string | undefined): string {
	if (text === undefined) {
		return 'none';
	}
	let h1 = 0x811c9dc5;
	let h2 = 0;
	for (let i = 0; i < text.length; i++) {
		const c = text.charCodeAt(i);
		h1 = Math.imul(h1 ^ c, 0x01000193);
		h2 = (Math.imul(h2, 31) + c) | 0;
	}
	return `${text.length}|${h1}|${h2}`;
}

/**
 * CI-247: whether a run really moves, decided from the files only (never from the model's words): a change counts when it
 * gives a file a content it did not have before in this run. The same content written again, or a file changed back and
 * forth between two contents, does not count.
 */
export class FileProgress {
	private readonly had = new Map<string, Set<string>>();

	/** Takes the file changes of one successful call; true when one of them is new. */
	changed(files: readonly IFileBeforeAfter[]): boolean {
		return this.fresh(files).length > 0;
	}

	/** CI-249: the paths of one successful call that got a content they did not have before in this run. */
	fresh(files: readonly IFileBeforeAfter[]): string[] {
		const out: string[] = [];
		for (const f of files) {
			let had = this.had.get(f.path);
			if (!had) {
				this.had.set(f.path, had = new Set());
			}
			had.add(contentKey(f.before));
			const after = contentKey(f.after);
			if (!had.has(after)) {
				out.push(f.path);
			}
			had.add(after);
		}
		return out;
	}
}
