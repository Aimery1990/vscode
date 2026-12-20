/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { IAccessRefusal } from './aiAgentAccessRefusal.js';
import { permissionById } from './aiAgentToolGroups.js';
import { componentReadsFilesOnly, RUN_COMPONENT_TOOL } from './componentTools.js';
import { IToolApprovalNeed } from './toolApproval.js';

/*
 * CI-202 (ANYAG-0873): ask and go on. A tool call refused because a permission or a folder is missing does not end the
 * run: the run waits and the user is shown one permission request (what the agent wants to do, what that needs, the
 * exact call) with the buttons Allow once / Always allow / Don't allow (and, in Agent Central, Allow all). On Allow the
 * SAME call runs and the run goes on; on Don't allow the model is told the user said no and goes on without it.
 * Only the user's click grants anything: the model can never answer a request or change a setting itself.
 * This file holds the pure parts (the request, its texts, what each answer grants); the registry and the view are in
 * browser/permissionRequests.ts.
 */

/** Who asks: Agent Central (its settings) or an AI Agent card (its ticks and folders). */
export type PermissionAsker = 'central' | 'card';

export interface IPermissionRequest {
	readonly id: string;
	/** The chat (Agent Central: its session id) or the card (aiAgentLiveRuns key) that waits. */
	readonly key: string;
	readonly asker: PermissionAsker;
	/** "Agent Central" or "AI Agent "<card>"". */
	readonly who: string;
	/** What it wants to do, in plain words: "Read /a/b/notes.md". */
	readonly action: string;
	/**
	 * folder: a folder to add; permission: a permission to turn on; scope: an AI Agent card's change scope "Whole
	 * workspace"; once (CI-203): one call the user allows or not (another workspace, a workflow run someone else started,
	 * unlocking a canvas, high-risk card permissions, deleting a ticket the user did not ask to delete); confirm (CI-203):
	 * an AI-written Shell script a person confirms before it runs.
	 */
	readonly kind: 'folder' | 'permission' | 'scope' | 'once' | 'confirm';
	/** permission: its ID (files.read ...); folder: the folder to add (the nearest sensible one). */
	readonly missing: string;
	/** permission: its label ("Read files"). */
	readonly label?: string;
	/** The plain sentence: "Agent Central wants to read /a/b/notes.md. This needs the permission "Read files"." */
	readonly sentence: string;
	/** The exact call: the tool and its parameters (JSON). */
	readonly tool: string;
	readonly args: string;
	/** The text of the Always allow button ("Always allow reading files", "Always allow: add folder /a/b"). */
	readonly alwaysLabel: string;
	/** What Always allow does, for its tooltip. */
	readonly alwaysTitle: string;
	/** Agent Central: offers "Allow all for Agent Central" (sets files and commands to full; SSH / web only when ticked). */
	readonly offerAll: boolean;
	/** CI-203: the text of the first button (default "Allow once"). */
	readonly onceLabel?: string;
	/** CI-203: the text of the No button (default "Don't allow"). */
	readonly denyLabel?: string;
	/** CI-203: the box under the sentence (default: "The call: <tool>" with the parameters, folded). */
	readonly details?: { readonly summary: string; readonly text: string; readonly open?: boolean };
}

export type PermissionAnswerKind = 'once' | 'always' | 'all' | 'deny' | 'cancelled';

export interface IPermissionAnswer {
	readonly answer: PermissionAnswerKind;
	/** "all": also SSH components / web requests that send data (ticked in the request). */
	readonly ssh?: boolean;
	readonly web?: boolean;
}

/** The words of an answer for the chat / the steps ("Allowed once by you"). */
export function permissionAnswerWords(a: IPermissionAnswer): string {
	switch (a.answer) {
		case 'once': return 'Allowed once by you';
		case 'always': return 'Always allowed by you';
		case 'all': return `Allowed all for Agent Central by you${a.ssh || a.web ? ` (also ${[a.ssh ? 'SSH components' : '', a.web ? 'web requests that send data' : ''].filter(Boolean).join(' and ')})` : ''}`;
		case 'deny': return 'Not allowed by you';
		case 'cancelled': return 'Not answered (the run stopped)';
	}
}

function str(v: unknown): string {
	return typeof v === 'string' ? v.trim() : '';
}

function cut(t: string, n: number): string {
	const one = t.replace(/\s+/g, ' ').trim();
	return one.length > n ? `${one.slice(0, n - 3)}...` : one;
}

/** What a tool call wants to do, in plain words ("Read /a/b.md", "Run the command: npm test"). */
export function permissionActionText(tool: string, args: Readonly<Record<string, unknown>>): string {
	const path = str(args.path) || str(args.folder);
	switch (tool) {
		case 'anyagent_read_file': return `Read ${path || 'a file'}`;
		case 'anyagent_list_files': return `List the files in ${path || 'a folder'}`;
		case 'anyagent_search_files': return `Search files for "${cut(str(args.query), 80)}"${path ? ` in ${path}` : ''}`;
		case 'anyagent_write_file': return `Write the file ${path || '(no path)'}`;
		case 'anyagent_edit_file': return `Change the file ${path || '(no path)'}`;
		case 'anyagent_delete_file': return `Delete ${path || '(no path)'}`;
		case 'anyagent_run_command': return `Run the command: ${cut(str(args.command), 160)}`;
		case 'anyagent_run_component': {
			const type = str(args.type) || 'a';
			const config = args.config && typeof args.config === 'object' ? args.config as Record<string, unknown> : {};
			const script = str(config.shellScript) || str(config.pythonCode) || str(config.sshCommand) || str(config.httpUrl);
			return `Run the ${type} component${script ? `: ${cut(script, 160)}` : ''}`;
		}
		// CI-203 / CI-204: the ticket and workflow tools that can ask, in plain words
		case 'anyagent_create_ticket': {
			const files = Array.isArray(args.attachments) ? args.attachments.filter((f): f is string => typeof f === 'string') : [];
			const where = str(args.workspace_id) ? ` in the workspace ${str(args.workspace_id)}` : '';
			return `Create the ticket "${cut(str(args.title), 80) || '(no title)'}"${where}${files.length ? ` with the file${files.length > 1 ? 's' : ''} ${files.map(f => cut(f, 160)).join(', ')}` : ''}`;
		}
		case 'anyagent_manage_attachments':
			return str(args.action).toLowerCase() === 'add' ? `Copy the file ${cut(str(args.source_path), 200)} into the ticket ${str(args.ticket_id)}` : `Change the attachments of the ticket ${str(args.ticket_id)}`;
		case 'anyagent_update_ticket': return `Change the ticket ${str(args.ticket_id)}${str(args.workspace_id) ? ` in the workspace ${str(args.workspace_id)}` : ''}`;
		case 'anyagent_delete_ticket': return `Delete the ticket ${str(args.ticket_id)}`;
		case 'anyagent_run_ticket': return `Run the ticket ${str(args.ticket_id)}`;
		case 'anyagent_edit_workflow': return `Change the workflow ${str(args.ticket_id)}`;
		default: return `Use ${tool}${path ? ` on ${path}` : ''}`;
	}
}

/** Plain words of a permission for the Always button ("reading files"). */
const ALWAYS_WORDS: Readonly<Record<string, string>> = {
	'files.read': 'reading files', 'files.create': 'creating files', 'files.change': 'changing files', 'files.delete': 'deleting files',
	'commands.run': 'running commands', 'ssh.run': 'SSH components', 'web.request': 'web requests that send data', 'components.run': 'running components'
};

/**
 * CI-202: the request for an access refusal of a tool call. `folder`: the folder to offer for a folder refusal (the
 * nearest sensible one, see nearestProjectFolder; default the refusal's own folder).
 */
export function buildPermissionRequest(o: { readonly id: string; readonly key: string; readonly asker: PermissionAsker; readonly who: string; readonly refusal: IAccessRefusal; readonly tool: string; readonly args: Readonly<Record<string, unknown>>; readonly folder?: string }): IPermissionRequest {
	const action = permissionActionText(o.tool, o.args);
	const lower = action.charAt(0).toLowerCase() + action.slice(1);
	const central = o.asker === 'central';
	let argsText: string;
	try {
		argsText = JSON.stringify(o.args, undefined, 2);
	} catch {
		argsText = String(o.args);
	}
	if (o.refusal.kind === 'folder') {
		const folder = o.folder || o.refusal.missing;
		return {
			id: o.id, key: o.key, asker: o.asker, who: o.who, action, kind: 'folder', missing: folder,
			sentence: `${o.who} wants to ${lower}. This is outside the folders it may use, so it needs the folder ${folder}.`,
			tool: o.tool, args: argsText,
			alwaysLabel: `Always allow: add folder ${folder}`,
			alwaysTitle: central ? `Add ${folder} to "Agent Central: Coding Folders" in Settings` : `Add ${folder} to "Folders the agent may use" on this card`,
			offerAll: central
		};
	}
	const label = o.refusal.label || permissionById(o.refusal.missing)?.label || o.refusal.missing;
	const words = ALWAYS_WORDS[o.refusal.missing] ?? `"${label}"`;
	return {
		id: o.id, key: o.key, asker: o.asker, who: o.who, action, kind: 'permission', missing: o.refusal.missing, label,
		sentence: `${o.who} wants to ${lower}. This needs the permission "${label}".`,
		tool: o.tool, args: argsText,
		alwaysLabel: `Always allow ${words}`,
		alwaysTitle: central ? centralAlwaysTitle(o.refusal.missing) : `Tick "${label}" on this card`,
		offerAll: central
	};
}

/** CI-202: the request of an AI Agent card call that is outside its change scope (needs "Whole workspace"). */
export function buildScopeRequest(o: { readonly id: string; readonly key: string; readonly who: string; readonly tool: string; readonly args: Readonly<Record<string, unknown>>; readonly error: string }): IPermissionRequest {
	const action = permissionActionText(o.tool, o.args);
	let argsText: string;
	try {
		argsText = JSON.stringify(o.args, undefined, 2);
	} catch {
		argsText = String(o.args);
	}
	return {
		id: o.id, key: o.key, asker: 'card', who: o.who, action, kind: 'scope', missing: 'workspace', label: 'Tickets the agent may change: Whole workspace',
		sentence: `${o.who} wants to ${action.charAt(0).toLowerCase()}${action.slice(1)}. This is outside the tickets it may change, so it needs "Tickets the agent may change" set to "Whole workspace". (${o.error})`,
		tool: o.tool, args: argsText,
		alwaysLabel: 'Always allow: whole workspace',
		alwaysTitle: 'Set "Tickets the agent may change" to "Whole workspace" on this card',
		offerAll: false
	};
}

/** CI-202: what Always allow sets for Agent Central (its setting), for the tooltip. */
function centralAlwaysTitle(permission: string): string {
	switch (permission) {
		case 'files.read': return 'Set "Agent Central: Files and Commands" to read';
		case 'ssh.run': return 'Turn on "Agent Central: SSH Components"';
		case 'web.request': return 'Turn on "Agent Central: Web Requests"';
		default: return `Add "${permissionById(permission)?.label ?? permission}" to "Agent Central: Also Allowed" in Settings (only this; nothing else is turned on)`;
	}
}

/** CI-202: the settings Always allow changes for Agent Central's permission (undefined: nothing to set). */
export function centralSettingForPermission(permission: string): { readonly key: 'filesAndCommands'; readonly value: 'read' } | { readonly key: 'alsoAllowed'; readonly value: string } | { readonly key: 'sshComponents' | 'webRequests'; readonly value: true } | undefined {
	switch (permission) {
		case 'files.read': return { key: 'filesAndCommands', value: 'read' };
		// CI-202 (C1): one action at a time (writing a file does not turn on commands)
		case 'files.create': case 'files.change': case 'files.delete': case 'commands.run': return { key: 'alsoAllowed', value: permission };
		case 'ssh.run': return { key: 'sshComponents', value: true };
		case 'web.request': return { key: 'webRequests', value: true };
		default: return undefined;
	}
}

/** CI-202: what a request needs, in words ("the folder /a/b", "\"Read files\""). */
export function needsWords(r: Pick<IPermissionRequest, 'kind' | 'missing' | 'label'>): string {
	if (r.kind === 'once' || r.kind === 'confirm') {
		return r.label ?? 'your OK';
	}
	return r.kind === 'folder' ? `the folder ${r.missing}` : `"${r.label ?? r.missing}"`;
}

/** CI-202: the tool result the model gets when the user said no: go on without it, never another way. */
export function deniedResultText(r: IPermissionRequest): string {
	return JSON.stringify({
		success: false,
		error: `Not run: the user did not allow this (${r.action}; it needs ${needsWords(r)}).`,
		user_answer: 'not allowed',
		what_to_do: 'Go on with the rest of the task without it. Do not try it another way (other tools, Shell, Python or other components) and do not ask for it again in this run. At the end, say what you could not do because of it.'
	}, undefined, 2);
}

/** CI-202: the tool result when the run stopped while the request waited (Stop, time limit). */
export function unansweredResultText(r: IPermissionRequest): string {
	return JSON.stringify({ success: false, error: `Not run: the run stopped while it waited for the user's permission (${r.action}).` }, undefined, 2);
}

/** CI-202: the text the model reads in the tool description / guidance about permissions. */
export const ASK_PERMISSION_GUIDANCE = 'When a call needs a permission or a folder you do not have, just make the call: AnyAgent shows the user a permission request and waits for the answer; the call then runs, or its result says the user did not allow it. Never ask the user to change settings yourself and never work around a missing permission (reading a file needs "Read files" and anyagent_read_file, never Shell or Python).';

/**
 * CI-202: the folder to offer for a file outside the allowed folders: the git project root it lies in (the folder that
 * holds `.git`), else its own folder. Never the home folder or a root (too wide).
 */
export async function nearestProjectFolder(folder: string, hasGit: (dir: string) => Promise<boolean>, home?: string, sep = '/'): Promise<string> {
	const norm = folder.replace(/[/\\]+$/, '') || folder;
	const tooWide = (d: string) => !d || d === sep || /^[A-Za-z]:\\?$/.test(d) || (!!home && d.replace(/[/\\]+$/, '') === home.replace(/[/\\]+$/, '')) || d.split(/[/\\]/).filter(Boolean).length < 2;
	let dir = norm;
	for (let i = 0; i < 12 && !tooWide(dir); i++) {
		try {
			if (await hasGit(dir)) {
				return dir;
			}
		} catch { /* not readable: go on up */ }
		const up = dir.replace(/[/\\][^/\\]*$/, '');
		if (!up || up === dir) {
			break;
		}
		dir = up;
	}
	return norm;
}

/**
 * CI-202: the permissions / folders of a run with the request granted for one call ("Allow once"). A Shell / Python
 * component that only reads files (it was refused for "Read files") runs as the user saw it, so it also gets "Run
 * commands" for that one call.
 */
export function grantFor<T extends { readonly permissions: readonly string[]; readonly allowedFolders: readonly string[] }>(ctx: T, r: Pick<IPermissionRequest, 'kind' | 'missing' | 'tool'>, args: Readonly<Record<string, unknown>>): T {
	if (r.kind === 'scope' || r.kind === 'once' || r.kind === 'confirm') {
		return ctx;
	}
	if (r.kind === 'folder') {
		return ctx.allowedFolders.includes(r.missing) ? ctx : { ...ctx, allowedFolders: [...ctx.allowedFolders, r.missing] };
	}
	const add = [r.missing];
	if (r.missing === 'files.read' && r.tool === RUN_COMPONENT_TOOL) {
		const config = args.config && typeof args.config === 'object' ? args.config as Record<string, unknown> : {};
		if (componentReadsFilesOnly(String(args.type ?? ''), config)) {
			add.push('commands.run');
		}
	}
	return { ...ctx, permissions: [...new Set([...ctx.permissions, ...add])] };
}

/** CI-202: one tool run (the coding tools service's result: the JSON text the model reads). */
export interface IAskingRun {
	readonly text: string;
	readonly isError: boolean;
}

/**
 * CI-202: runs a tool call; when it is refused for a missing permission or folder, asks the user (`ask` waits for the
 * click) and, on Allow, runs the SAME call again with it granted (once: only for this call; always / all: `persist`
 * stores it first). A call can need more than one thing (a permission, then a folder): at most 3 requests per call.
 * Don't allow: the model reads deniedResultText; the run stopped while waiting: unansweredResultText.
 */
export async function runAskingPermission<C extends { readonly permissions: readonly string[]; readonly allowedFolders: readonly string[] }, R extends IAskingRun>(o: {
	readonly tool: string;
	readonly args: Readonly<Record<string, unknown>>;
	/** The run's context now (read again after Always allow). */
	readonly context: () => Promise<C> | C;
	readonly run: (ctx: C) => Promise<R>;
	/** The request of a refusal (undefined: this refusal cannot be asked for). */
	readonly request: (refusal: IAccessRefusal) => Promise<IPermissionRequest | undefined>;
	readonly ask: (r: IPermissionRequest) => Promise<IPermissionAnswer>;
	readonly persist: (r: IPermissionRequest, a: IPermissionAnswer) => Promise<void>;
	readonly parse: (text: string) => IAccessRefusal | undefined;
	readonly onAnswer?: (r: IPermissionRequest, a: IPermissionAnswer) => void;
}): Promise<R | IAskingRun> {
	let ctx = await o.context();
	let result: R | IAskingRun = await o.run(ctx);
	const once: Pick<IPermissionRequest, 'kind' | 'missing' | 'tool'>[] = [];
	for (let i = 0; i < 3 && result.isError; i++) {
		const refusal = o.parse(result.text);
		const r = refusal ? await o.request(refusal) : undefined;
		if (!r) {
			break;
		}
		const a = await o.ask(r);
		o.onAnswer?.(r, a);
		if (a.answer === 'deny') {
			return { text: deniedResultText(r), isError: true };
		}
		if (a.answer === 'cancelled') {
			return { text: unansweredResultText(r), isError: true };
		}
		if (a.answer === 'always' || a.answer === 'all') {
			await o.persist(r, a);
		}
		// the same call again: with what was granted for it so far (Allow once is kept for this call only)
		once.push(r);
		ctx = once.reduce((c, g) => grantFor(c, g, o.args), await o.context());
		result = await o.run(ctx);
	}
	return result;
}

function argsJson(args: Readonly<Record<string, unknown>>): string {
	try {
		return JSON.stringify(args, undefined, 2);
	} catch {
		return String(args);
	}
}

/**
 * CI-203 (ANYAG-0879): a request for one call that no setting allows (another workspace, a workflow run someone else
 * started, unlocking a canvas, high-risk card permissions, deleting a ticket the user did not ask to delete): the user
 * answers Allow once or Don't allow (no Always button unless `always` is given). `needs`: what it needs in a few words
 * ("your OK to change another workspace").
 */
export function buildOnceRequest(o: {
	readonly id: string; readonly key: string; readonly asker: PermissionAsker; readonly who: string; readonly tool: string;
	readonly args: Readonly<Record<string, unknown>>; readonly action?: string; readonly why: string; readonly needs: string;
	readonly onceLabel?: string; readonly always?: { readonly label: string; readonly title: string }; readonly details?: IPermissionRequest['details'];
}): IPermissionRequest {
	const action = o.action ?? permissionActionText(o.tool, o.args);
	return {
		id: o.id, key: o.key, asker: o.asker, who: o.who, action, kind: 'once', missing: o.needs, label: o.needs,
		sentence: `${o.who} wants to ${action.charAt(0).toLowerCase()}${action.slice(1)}. ${o.why}`,
		tool: o.tool, args: argsJson(o.args),
		alwaysLabel: o.always?.label ?? '', alwaysTitle: o.always?.title ?? '',
		offerAll: false,
		...(o.onceLabel ? { onceLabel: o.onceLabel } : {}),
		...(o.details ? { details: o.details } : {})
	};
}

/** CI-203: what an AI-written Shell script of a ticket the AI runs is, for the Confirm request. */
export interface IShellConfirmAsk {
	/** bash, zsh, sh, pwsh ... */
	readonly shell: string;
	/** The script as written (unresolved). */
	readonly script: string;
	readonly cwd?: string;
	/** The card's title. */
	readonly cardLabel: string;
	/** Where the card is ("ticket 'Build report'"). */
	readonly where: string;
}

/**
 * CI-203 (ANYAG-0879, B5): the Confirm request of an AI-written Shell script in a ticket the AI runs: the script is
 * shown open; "Confirm and run" confirms it like the card's Confirm button (it runs now and later runs do not ask again
 * until the script changes); "Don't run" fails that step (the agent is told and goes on).
 */
export function buildShellConfirmRequest(o: { readonly id: string; readonly key: string; readonly asker: PermissionAsker; readonly who: string; readonly tool: string; readonly shell: IShellConfirmAsk }): IPermissionRequest {
	const s = o.shell;
	return {
		id: o.id, key: o.key, asker: o.asker, who: o.who,
		action: `Run the Shell script "${s.cardLabel}" of ${s.where}`,
		kind: 'confirm', missing: 'shell.confirm', label: 'a person\'s Confirm of the script',
		sentence: `${o.who} runs ${s.where}. Its Shell card "${s.cardLabel}" has a script written or changed by AI that no person has confirmed yet. Check the script below: confirm it to run this step and go on.`,
		tool: o.tool, args: s.script,
		onceLabel: 'Confirm and run',
		alwaysLabel: '', alwaysTitle: '',
		denyLabel: 'Don\'t run',
		offerAll: false,
		details: { summary: `The script (${s.shell}${s.cwd ? `, in ${s.cwd}` : ''})`, text: s.script, open: true }
	};
}

/** CI-203 (D3 / D5): the request of a tool that needs the user's OK in the middle of its work (toolApproval.ts). */
export function toolApprovalRequest(need: IToolApprovalNeed, o: { readonly id: string; readonly key: string; readonly asker: PermissionAsker; readonly who: string; readonly tool: string; readonly args: Readonly<Record<string, unknown>> }): IPermissionRequest {
	return buildOnceRequest({ ...o, action: need.action, why: need.why, needs: need.needs, onceLabel: need.allowLabel });
}

/** CI-204 (ANYAG-0880): the tools that copy a file of this computer into a ticket. */
export const ATTACHMENT_TOOLS: readonly string[] = ['anyagent_create_ticket', 'anyagent_manage_attachments'];

/**
 * CI-204: the local file paths a call copies into a ticket (anyagent_create_ticket attachments, anyagent_manage_attachments
 * add source_path), as given; ~ and file:// are left for the check to expand.
 */
export function attachmentPathsOf(tool: string, args: Readonly<Record<string, unknown>>): string[] {
	const text = (v: unknown) => typeof v === 'string' && v.trim() ? [v.trim()] : [];
	if (tool === 'anyagent_create_ticket') {
		const list = Array.isArray(args.attachments) ? args.attachments : text(args.attachments);
		return list.flatMap(item => text(item && typeof item === 'object' ? (item as Record<string, unknown>).path ?? (item as Record<string, unknown>).source_path : item));
	}
	if (tool === 'anyagent_manage_attachments' && String(args.action ?? '').trim().toLowerCase() === 'add') {
		return text(args.source_path);
	}
	return [];
}

/**
 * CI-203: the short sentence of a request for a notification (no full paths: a long one pushes the buttons off the
 * screen): absolute paths become "<name> in folder <its folder's name>"; the full request stays in "Details".
 * E.g. 'AI Agent "Node Reader" wants to read n.md in folder outsidenode (outside its folders).'
 */
export function shortRequestSentence(r: Pick<IPermissionRequest, 'who' | 'action' | 'kind' | 'label'>): string {
	const shorten = (t: string) => t.replace(/(^|[\s:])((?:[A-Za-z]:)?[\\/][^\s"'(),;]+)/g, (_m, pre: string, p: string) => {
		const parts = p.split(/[\\/]+/).filter(Boolean);
		return parts.length < 2 ? `${pre}${p}` : `${pre}${parts[parts.length - 1]} in folder ${parts[parts.length - 2]}`;
	});
	const action = shorten(r.action.charAt(0).toLowerCase() + r.action.slice(1));
	const why = r.kind === 'folder' ? 'outside its folders'
		: r.kind === 'permission' ? `needs "${r.label ?? 'a permission'}"`
			: r.kind === 'scope' ? 'outside the tickets it may change'
				: r.kind === 'confirm' ? 'a person must confirm the script'
					: 'needs your OK';
	return `${r.who} wants to ${cut(action, 140)} (${why}).`;
}
