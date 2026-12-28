/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { posix } from '../../../../base/common/path.js';
import { URI } from '../../../../base/common/uri.js';

/*
 * CI-282 (ANYAG-1128): where the tickets and folders a tool call names really are. The tools find a ticket by its ID, its
 * title or the end of its path in every open workspace, and join a relative path to the workspace folder, so the text of
 * an argument does not tell: the place it leads to counts, with `..` and links resolved.
 */

type Args = Readonly<Record<string, unknown>>;

export interface IPlaceHost {
	/** The workspace folder the call works in. */
	readonly root: string;
	/** The real path of something that exists, or undefined. */
	realpath?(path: string): Promise<string | undefined>;
	/** The folder of the ticket an ID, a title, a path or a ticket object names (looked up like GET_TICKET does), or undefined. */
	findTicket(ref: string): Promise<string | undefined>;
}

/** A place outside of the workspace that a call names. */
export interface IOutsidePlace {
	readonly named: string;
	readonly folder: string;
	/** Named as a ticket (its ID, title or Ticket Path), not as a folder. */
	readonly isTicket: boolean;
}

/** Arguments that name tickets by ID, title or path (of the workspace the call works in). */
export const TICKET_REF_ARGS = ['ticket_id', 'ticket_ids', 'source_ticket_ids', 'target_ticket_ids', 'parent_ticket', 'parent_ticket_id', 'target_parent_id', 'subWorkflowId', 'ticket_id_or_path', 'ticket'];
/** Arguments that are folder paths or file URIs. */
export const FOLDER_ARGS = ['workflow_uri', 'target_path', 'path', 'folder', 'entity_uri'];
/** The tools that look for a ticket in every open workspace (the others only in the one they work in). */
const FINDS_EVERYWHERE = new Set(['GET_TICKET', 'GET_OUTPUTS']);
const DOTS = /(^|[/\\])\.{1,2}([/\\]|$)/;

/** The file system path of an absolute path or a file:// address (read like the tools read it), or undefined. */
export function plainPath(raw: string): string | undefined {
	let p = raw.trim();
	if (/^file:\/\//i.test(p)) {
		try { p = URI.parse(p).path; } catch { return undefined; }
	} else {
		try { p = decodeURIComponent(p); } catch { /* keep */ }
	}
	p = p.replace(/[/\\]+$/, '');
	return p.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(p) ? p : undefined;
}

export function isInside(folder: string, root: string): boolean {
	const f = folder.replace(/[/\\]+$/, '');
	const r = root.replace(/[/\\]+$/, '');
	return f === r || f.startsWith(`${r}/`) || f.startsWith(`${r}\\`);
}

/** The real place of a path, there or not: links of the part that exists are resolved, `..` always. */
export async function realPlace(host: Pick<IPlaceHost, 'realpath'>, path: string): Promise<string> {
	const p = path.includes('\\') ? path : posix.normalize(path).replace(/(.)\/+$/, '$1');
	if (!host.realpath || p.includes('\\')) {
		return p;
	}
	const rest: string[] = [];
	for (let cur = p; ; cur = posix.dirname(cur)) {
		const real = await host.realpath(cur);
		if (real !== undefined) {
			return posix.join(real, ...rest);
		}
		if (posix.dirname(cur) === cur) {
			return p;
		}
		rest.unshift(posix.basename(cur));
	}
}

/** Whether `path` really lies in `root`. */
export async function isReallyInside(host: Pick<IPlaceHost, 'realpath'>, path: string, root: string): Promise<boolean> {
	return isInside(await realPlace(host, path), await realPlace(host, root));
}

/** Where `path` lies in the workspace ("DEMO-0001/DEMO-0003", "" for the workspace itself); undefined: not in it. */
export async function placeInside(host: Pick<IPlaceHost, 'realpath' | 'root'>, path: string): Promise<string | undefined> {
	const real = await realPlace(host, path);
	const root = await realPlace(host, host.root);
	return isInside(real, root) ? real.slice(root.length + 1) : undefined;
}

/** A path below the workspace folder as the ticket tools read it: a "/" in front is the workspace. */
function below(root: string, ref: string): string {
	return posix.normalize(`${root}/${ref.replace(/\\/g, '/').replace(/^\/+/, '')}`).replace(/(.)\/+$/, '$1');
}

/** The tickets an argument names: texts, the numbers and the ticket objects of the Python-like tools, "A, B" of the link tool. */
function refsOf(value: unknown, toolId: string): unknown[] {
	return (Array.isArray(value) ? value : [value]).flatMap((v): unknown[] => {
		if (typeof v === 'number') {
			return [String(v)];
		}
		if (typeof v === 'string') {
			return (toolId === 'anyagent_manage_links' ? v.split(',') : [v]).map(x => x.trim()).filter(Boolean);
		}
		return v && typeof v === 'object' ? [v] : [];
	});
}

/** What names the ticket of a reference, the first that is there counts (a ticket object: its folder, then its ID). */
export function refNames(ref: unknown): string[] {
	if (ref && typeof ref === 'object') {
		const o = ref as Record<string, unknown>;
		return [o.entityUri, o.targetFolder, o.path, o.ticketId, o.ticketName, o.ticket_id, o.ticket_name, o.id, o.title].filter((x): x is string => typeof x === 'string' && !!x.trim()).map(x => x.trim());
	}
	return typeof ref === 'string' && ref.trim() ? [ref.trim()] : [];
}

/** The folder of the ticket a reference names. */
async function findRef(host: IPlaceHost, ref: unknown): Promise<string | undefined> {
	for (const name of refNames(ref)) {
		const found = await host.findTicket(name);
		if (found) {
			return found;
		}
	}
	return undefined;
}

/** Whether a ticket reference is a ticket of the workspace, whatever its ID looks like. */
export async function isTicketHere(host: IPlaceHost, ref: string): Promise<boolean> {
	const found = await host.findTicket(ref);
	return !!found && isReallyInside(host, found, host.root);
}

/** The place a ticket reference leads to when it is not in the workspace; undefined: in it, or it leads nowhere. */
async function ticketOutside(host: IPlaceHost, toolId: string, ref: unknown): Promise<string | undefined> {
	const outside = async (p: string) => { const real = await realPlace(host, p); return isInside(real, await realPlace(host, host.root)) ? undefined : real; };
	const text = typeof ref === 'string' ? ref : '';
	if (FINDS_EVERYWHERE.has(toolId)) {
		const found = await findRef(host, ref);
		const abs = plainPath(refNames(ref)[0] ?? '');
		return found ? outside(found) : abs ? outside(abs) : DOTS.test(text) ? outside(below(host.root, text)) : undefined;
	}
	if (!text || text === '/' || text.toLowerCase() === 'root') {
		return undefined;
	}
	if (/[/\\]/.test(text) || DOTS.test(text)) {
		const joined = below(host.root, text);
		const abs = plainPath(text);
		if (abs && !(await host.realpath?.(joined))) {
			// (no Ticket Path of this workspace: a folder)
			return outside(abs);
		}
		return outside(joined);
	}
	if (await host.realpath?.(below(host.root, text))) {
		return outside(below(host.root, text));
	}
	const found = await host.findTicket(text);
	// (these tools look only in the workspace: a ticket elsewhere is not found by them)
	return found && isInside(found, host.root) ? outside(found) : undefined;
}

/** CI-282: every place outside of its workspace that a call names in a ticket or folder argument. */
export async function placesOutside(host: IPlaceHost, toolId: string, args: Args): Promise<IOutsidePlace[]> {
	const out: IOutsidePlace[] = [];
	for (const key of TICKET_REF_ARGS) {
		for (const ref of refsOf(args[key], toolId)) {
			const folder = await ticketOutside(host, toolId, ref);
			if (folder) {
				const named = refNames(ref)[0] ?? '';
				out.push({ named, folder, isTicket: !plainPath(named) });
			}
		}
	}
	for (const key of FOLDER_ARGS) {
		for (const ref of refsOf(args[key], toolId)) {
			if (typeof ref !== 'string') {
				continue;
			}
			// (a relative workflow_uri is no path for the tools)
			const p = plainPath(ref) ?? (key === 'workflow_uri' ? undefined : below(host.root, ref));
			if (p && !(await isReallyInside(host, p, host.root))) {
				out.push({ named: ref, folder: await realPlace(host, p), isTicket: false });
			}
		}
	}
	return out;
}

/**
 * CI-282: the arguments with every place in the workspace named plainly, so that the checks and the tool see the same:
 * `..` is resolved, and a new ticket gets its real parent. A new ticket that would land outside of the workspace gets
 * that folder as its workspace: this is what the user is asked for, and where it is made after a yes.
 */
export async function withPlainPlaces(host: Pick<IPlaceHost, 'root' | 'realpath'>, toolId: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
	let out = args;
	if (toolId === 'CREATE_TICKETS') {
		const target = typeof args.target_path === 'string' ? args.target_path.trim() : '';
		const abs = plainPath(target);
		if (!abs && !DOTS.test(target) && !target.startsWith('/') && !host.realpath) {
			return args;
		}
		const joined = below(host.root, target);
		let folder = joined;
		if (abs && (isInside(abs, host.root) || await placeInside(host, abs) !== undefined)) {
			folder = abs;
		} else if (abs && !(await host.realpath?.(joined)) && (!host.realpath || /^file:/i.test(target) || await host.realpath(`/${abs.split('/')[1]}`) !== undefined)) {
			// a full path of this computer, not a Ticket Path with a "/" in front
			folder = abs;
		}
		const inner = await placeInside(host, folder);
		if (inner === undefined) {
			return { ...args, workspace_uri: await realPlace(host, folder), target_path: '' };
		}
		return abs || target.startsWith('/') || DOTS.test(target) ? { ...args, workspace_uri: host.root, target_path: inner } : args;
	}
	const absolute = FINDS_EVERYWHERE.has(toolId);
	let leads = false;
	for (const key of [...TICKET_REF_ARGS, 'workflow_uri', 'path']) {
		const value = args[key];
		const isFolder = key === 'workflow_uri' || key === 'path';
		const plain = async (ref: unknown): Promise<unknown> => {
			if (typeof ref !== 'string' || !DOTS.test(ref.trim()) || (key === 'path' && ref.trim() === '.')) {
				return ref;
			}
			const abs = plainPath(ref);
			const p = abs && (isFolder || absolute || !(await host.realpath?.(below(host.root, ref)))) ? posix.normalize(abs) : key === 'workflow_uri' ? undefined : below(host.root, ref);
			const inner = p === undefined ? undefined : await placeInside(host, p);
			leads ||= inner === undefined && !isFolder && !absolute;
			return inner === undefined ? (isFolder && p ? p : ref) : isFolder || absolute ? posix.join(host.root, inner) : inner || '/';
		};
		if (typeof value === 'string' || Array.isArray(value)) {
			const now = Array.isArray(value) ? await Promise.all(value.map(plain)) : toolId === 'anyagent_manage_links' && value.includes(',')
				? (await Promise.all(value.split(',').map(plain))).join(',') : await plain(value);
			if (JSON.stringify(now) !== JSON.stringify(value)) {
				out = { ...out, [key]: now };
			}
		}
	}
	// (a path that leads out is meant from this workspace, not from the one the window shows)
	return leads && !out.workspace_id ? { ...out, workspace_id: host.root } : out;
}

/**
 * CI-282: Agent Central works in every open workspace, so only a place outside of all of them is told: the arguments with
 * plain places, and the first such folder a call names (as its workspace, a ticket or a folder). A place that does not
 * exist and is only read is left to the tool, which finds nothing. GET_TICKETS lists tickets of open workspaces only.
 */
export async function placeOutsideAll(host: IPlaceHost, toolId: string, args: Record<string, unknown>, workspaces: readonly string[]): Promise<{ readonly args: Record<string, unknown>; readonly folder?: string }> {
	if (toolId === 'GET_TICKETS') {
		return { args };
	}
	const creates = toolId === 'CREATE_TICKETS';
	const plain = creates ? await withPlainPlaces(host, toolId, args) : args;
	const given = [plain.workspace_id, plain.workspace_uri].filter((v): v is string => typeof v === 'string').map(plainPath).filter((v): v is string => !!v);
	const named = plain === args || !given.length ? (await placesOutside(host, toolId, plain)).map(p => p.folder) : [];
	for (const folder of [...given, ...named]) {
		const inside = (await Promise.all(workspaces.map(w => isReallyInside(host, folder, w)))).some(Boolean);
		if (!inside && (creates || !host.realpath || await host.realpath(folder) !== undefined)) {
			return { args: plain, folder: await realPlace(host, folder) };
		}
	}
	return { args: plain };
}
