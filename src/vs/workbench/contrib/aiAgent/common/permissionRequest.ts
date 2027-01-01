/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { IAccessRefusal, outermostFolders } from './aiAgentAccessRefusal.js';
import { permissionById } from './aiAgentToolGroups.js';
import { COPY_LINES_TOOL, isTrue } from './codingTools.js';
import { componentReadsFilesOnly, RUN_COMPONENT_TOOL } from './componentTools.js';
import { IToolApprovalNeed } from './toolApproval.js';
import { ICommandPath, RISK_KIND_WORDS, RiskKind } from './commandKind.js';
import { protectedPlaceWords } from './agentProtection.js';
import { toolActionText } from './requestActions.js';
import { INotRun, noAnswerWords } from './notRun.js';
import { READ_SKILL_TOOL, skillChoiceLabel } from '../../skills/common/skillText.js';
import type { ISkillQuestion, SkillChoice, SkillChoices } from '../../skills/common/skillsService.js';
import type { ILimitRequest } from './aiRunLimit.js';
import { allowedAlone } from './unanswered.js';
import type { IWebFacts } from './webPages.js';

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
	readonly kind: 'folder' | 'permission' | 'scope' | 'once' | 'confirm' | 'project' | 'risk' | 'protected' | 'wait' | 'private';
	/** permission: its ID (files.read ...); folder: the folder to add (the nearest sensible one). */
	readonly missing: string;
	/** CI-253 folder: every folder the call needs, when it needs more than one: each answer is for all of them. */
	readonly folders?: readonly string[];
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
	/** CI-216: the title of the request (default "Permission needed"): "Outside this project", "High-risk command" ... */
	readonly heading?: string;
	/** CI-216: the reason the AI gave for this call (its step_why), shown as "The AI's reason: ...". */
	readonly why?: string;
	/** CI-216: a folder request for a READ outside the project (shown as "Outside this project"; listed in the summary). */
	readonly outside?: boolean;
	/** CI-281 folder: the call only looks at files there (or copies them out): "Always allow" adds the folder as "Read only". */
	readonly looks?: boolean;
	/** CI-216 project / risk: the project folder the grant is for. */
	readonly project?: string;
	/** CI-216 project / risk: the exact command line (Allow once allows only this line, in this call). */
	readonly command?: string;
	/** CI-216 risk: a git push (it has "Always allow git push in this project"). */
	readonly push?: boolean;
	/** CI-217 risk: the high-risk kinds of the command (Always allow grants each of them in the project). */
	readonly risks?: readonly RiskKind[];
	/** CI-310 once: a tool of an MCP server; `choice`: what "Always allow" is stored under (mcpTools.ts), `place`: its web address or command; `reads`: it only reads, asked only because the card lacks the permission. */
	/** CI-210 once: the skills it asks about, one answer each. */
	readonly skills?: readonly ISkillQuestion[];
	readonly mcp?: { readonly server: string; readonly tool: string; readonly place: string; readonly choice: string; readonly destructive?: boolean; readonly reads?: boolean };
	/** CI-322: about a web page the AI works on (webPages.ts). */
	readonly web?: IWebFacts;
	/** CI-322: instead of the first button one button for each of these (the answer's `choice`); the first is what "once" without a choice means. */
	readonly choices?: readonly { readonly id: string; readonly label: string; readonly title: string }[];
	/** CI-322: it asks a person who is there, so it has no countdown. */
	readonly waitsForUser?: boolean;
	/** CI-216 protected: what was hit (the window keeps it; never sent to the model). */
	readonly hit?: { readonly entry: string; readonly path: string; readonly project?: string; readonly builtIn?: string; readonly holds?: boolean; readonly access?: 'read' | 'change'; readonly readOnly?: boolean };
	/** UI-210: where the call runs, and the programs it would close (for the plain words of the request; never sent to the model). */
	readonly place?: IRequestPlace;
	/** CI-276 folder: the folder is set to "Read only". */
	readonly readOnly?: boolean;
	/** CI-276: a program of the run was stopped (or names a place) outside the folders the run may change. */
	readonly limit?: ILimitRequest;
	/** CI-217 protected: the level the user chose (set with the answer, for the same call). */
	readonly level?: 'read' | 'change';
	/** CI-284: the place is private (private memories): nobody but the user allows it, also not for reading. */
	readonly closed?: boolean;
	/** CI-284: another workspace whose folder is known and holds nothing protected at the place of the call. */
	readonly knownPlace?: boolean;
	/** CI-284 risk: this git push goes only where the repository was set up to push before the run (ownPushCheck.ts). */
	readonly ownPush?: boolean;
	/** CI-284 permission: this web request is a card of the run's own workspace that is older than the run (ownApiCard.ts). */
	readonly ownApi?: boolean;
	/**
	 * The countdown (ms). CI-217 wait: then "Run now". CI-246 protected: then not run (0: at once, without a card).
	 * CI-284: every other request too, set by withCountdown: allowed once or not allowed (unanswered.ts). Undefined: it
	 * waits for the user.
	 */
	readonly autoAnswerMs?: number;
	/** CI-217 wait: the protected entries (ids) the call would leave out. */
	readonly waitEntries?: readonly string[];
	/** CI-217 protected / wait: the workspace of the run (the "This workspace" scope of "Allow access…"). */
	readonly workspace?: string;
	/** CI-217 protected / wait: the entries the user allowed for this call (set with the answer). */
	readonly marks?: readonly string[];
	/**
	 * CI-216 protected: the words the chat, the steps and the model get instead of the real ones: the same as for any path
	 * outside the folders, so nothing tells that the location is protected.
	 */
	readonly neutral?: { readonly action: string; readonly needs: string };
}

/** UI-210: what the window knows about where a call runs: relative paths and ~ become whole paths with it. */
export interface IRequestPlace {
	readonly cwd?: string;
	readonly home?: string;
	/** The programs of others the command would close ("node server.js (number 300)"). */
	readonly programs?: readonly string[];
	/** CI-281: the paths of the command (commandPathKey) that are allowed already: they are not what the user is asked for. */
	readonly free?: readonly string[];
}

/** CI-281: one path of a command, by its words and the folders it is taken from. */
export function commandPathKey(p: Pick<ICommandPath, 'path' | 'base'>): string {
	return [...p.base, p.path].join('\n');
}

/** CI-216: '15m' / '1h' / 'today': a protected location allowed for that long ('always' there: always in this project). */
export type PermissionAnswerKind = 'once' | 'always' | 'all' | 'deny' | 'cancelled' | 'timeout' | '15m' | '1h' | 'today';

export interface IPermissionAnswer {
	readonly answer: PermissionAnswerKind;
	/** CI-210: the answer of each skill (without it `answer` is for all of them: skillChoicesOf). */
	readonly skills?: SkillChoices;
	/** CI-322: which of the request's `choices`. */
	readonly choice?: string;
	/** CI-217: a protected location: "Read" or "Read and change". */
	readonly level?: 'read' | 'change';
	/** CI-217 wait: the entries allowed for this call from "Allow access…" (ids, `<id>:change` for changes). */
	readonly marks?: readonly string[];
	/** CI-217 wait: "Don't ask again in this chat". */
	readonly noWaitAgain?: boolean;
	/** CI-246 / CI-284: nobody answered: how long the request waited (seconds; 0: the setting says not to wait). */
	readonly waitedSec?: number;
	/** CI-284 once: AnyAgent allowed it when nobody answered (unanswered.ts). */
	readonly alone?: boolean;
	/** "all": also SSH components / web requests that send data (ticked in the request). */
	readonly ssh?: boolean;
	readonly web?: boolean;
}

function lowerFirst(t: string): string {
	return t.charAt(0).toLowerCase() + t.slice(1);
}

/** The words of an answer for the chat / the steps ("Allowed once by you"). */
export function permissionAnswerWords(a: IPermissionAnswer): string {
	switch (a.answer) {
		case 'once': return a.alone ? `Allowed once without you (${lowerFirst(noAnswerWords(a.waitedSec))})` : 'Allowed once by you';
		case 'always': return 'Always allowed by you';
		case 'all': return `Allowed all for Agent Central by you${a.ssh || a.web ? ` (also ${[a.ssh ? 'SSH components' : '', a.web ? 'web requests that send data' : ''].filter(Boolean).join(' and ')})` : ''}`;
		case 'deny': return 'Not allowed by you';
		case 'cancelled': return 'Not answered (the run stopped)';
		case 'timeout': return `${noAnswerWords(a.waitedSec)}, so it was not run`;
		case '15m': return 'Allowed for 15 minutes by you';
		case '1h': return 'Allowed for 1 hour by you';
		case 'today': return 'Allowed for today by you';
	}
}

/** CI-216: true when the answer allows the call (once, always, for a while). */
export function isAllowAnswer(a: IPermissionAnswer): boolean {
	return a.answer !== 'deny' && a.answer !== 'cancelled' && a.answer !== 'timeout';
}

/**
 * CI-216: the line the chat / the card's steps show for an answered request. A protected location is told like a path
 * outside the folders ("needs the folder ..."; any allow is "Allowed once by you"), since the chat goes back to the model.
 */
export function permissionNoteText(r: IPermissionRequest, a: IPermissionAnswer): string {
	if (r.kind === 'private') {
		// CI-222: private memories: allowed once, or for this chat ("always" of this request)
		return `${r.action}: ${a.answer === 'always' ? 'Allowed for this chat by you' : permissionAnswerWords(a)}.`;
	}
	if (r.kind === 'protected' && r.neutral) {
		const words = isAllowAnswer(a) ? permissionAnswerWords({ answer: 'once' }) : permissionAnswerWords(a);
		return `${r.neutral.action} (needs ${r.neutral.needs}): ${words}.`;
	}
	const chosen = r.skills && skillChoicesOf(r.skills, a);
	if (chosen) {
		return `Skills: ${r.skills!.map(s => `${s.name}: ${skillChoiceLabel(chosen[s.id], r.asker === 'card' ? 'card' : 'chat')}`).join('; ')}.`;
	}
	return `${r.action} (needs ${needsWords(r)}): ${permissionAnswerWords(a)}.`;
}

function str(v: unknown): string {
	return typeof v === 'string' ? v.trim() : '';
}

function cut(t: string, n: number): string {
	const one = t.replace(/\s+/g, ' ').trim();
	return one.length > n ? `${one.slice(0, n - 3)}...` : one;
}

/**
 * What a tool call wants to do, in plain words ("Read /a/b.md", "Run the command: npm test"). CI-281: `where`: the
 * workspace in words ("the workspace Shop (/w/shop)"), when it is not the own one.
 */
export function permissionActionText(tool: string, args: Readonly<Record<string, unknown>>, where?: string): string {
	const path = str(args.path) || str(args.folder);
	const there = where ? ` in ${where}` : '';
	const at = there || (str(args.workspace_id) ? ` in the workspace ${str(args.workspace_id)}` : '');
	switch (tool) {
		case 'anyagent_read_file': return `Read ${path || 'a file'}`;
		case 'anyagent_look_at_image': return `Look at the picture ${path || '(no path)'}`;
		case 'anyagent_list_files': return `List the files in ${path || 'a folder'}`;
		case 'anyagent_search_files': return `Search files for "${cut(str(args.query), 80)}"${path ? ` in ${path}` : ''}`;
		case 'anyagent_write_file': return `Write the file ${path || '(no path)'}`;
		case 'anyagent_edit_file': return `Change the file ${path || '(no path)'}`;
		case COPY_LINES_TOOL: return `${isTrue(args.move) ? 'Move' : 'Copy'} lines ${Number(args.from_line)} to ${Number(args.to_line)} of the file ${str(args.from_path) || '(no path)'} into ${args.from_path === args.to_path ? 'the same file' : `the file ${str(args.to_path) || '(no path)'}`}`;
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
			return `Create the ticket "${cut(str(args.title), 80) || '(no title)'}"${at}${files.length ? ` with the file${files.length > 1 ? 's' : ''} ${files.map(f => cut(f, 160)).join(', ')}` : ''}`;
		}
		case 'anyagent_manage_attachments':
			return str(args.action).toLowerCase() === 'add' ? `Copy the file ${cut(str(args.source_path), 200)} into the ticket ${str(args.ticket_id)}${there}` : `Change the attachments of the ticket ${str(args.ticket_id)}${there}`;
		case 'anyagent_update_ticket': return `Change the ticket ${str(args.ticket_id)}${at}`;
		case 'anyagent_delete_ticket': return `Delete the ticket ${str(args.ticket_id)}${there}`;
		case 'anyagent_run_ticket': return `Run the ticket ${str(args.ticket_id)}${there}`;
		case 'anyagent_edit_workflow': return `Change the workflow ${str(args.ticket_id)}${there}`;
		default: return toolActionText(tool, args, where) ?? `Use the tool "${tool.replace(/^anyagent_/, '').replace(/_/g, ' ').toLowerCase()}"${path ? ` on ${path}` : ''}`;
	}
}

/** Plain words of a permission for the Always button ("reading files"). */
const ALWAYS_WORDS: Readonly<Record<string, string>> = {
	'files.read': 'reading files', 'files.create': 'creating files', 'files.change': 'changing files', 'files.delete': 'deleting files',
	'commands.run': 'running commands', 'ssh.run': 'SSH components', 'web.request': 'web requests that send data', 'components.run': 'running components', 'mcp.use': 'MCP tools', 'web.use': 'web pages'
};

/** CI-216: the tools that only read (a folder request of theirs is a read outside the project). */
export const READ_TOOLS: readonly string[] = ['anyagent_read_file', 'anyagent_look_at_image', 'anyagent_list_files', 'anyagent_search_files', 'anyagent_project_map', 'anyagent_find_symbol', 'anyagent_file_outline'];

/** CI-216: the permissions a project grant covers ("changing files and running commands"). */
export const PROJECT_CHANGE_PERMISSIONS: readonly string[] = ['files.create', 'files.change', 'files.delete', 'commands.run'];

/** CI-216: the text of the project grant's button. */
export const ALWAYS_IN_PROJECT_LABEL = 'Always allow changing files and running commands in this project';
export const ALWAYS_PUSH_IN_PROJECT_LABEL = 'Always allow git push in this project';

/** CI-253: the folders a folder request is about. */
export function requestFolders(r: Pick<IPermissionRequest, 'missing' | 'folders'>): readonly string[] {
	return r.folders ?? [r.missing];
}

/** CI-253: the folders to offer for a folder refusal (`suggest`: the nearest sensible one of each, see nearestProjectFolder). */
export async function foldersToOffer(refusal: IAccessRefusal, suggest?: (folder: string) => Promise<string | undefined>): Promise<string[] | undefined> {
	if (refusal.kind !== 'folder') {
		return undefined;
	}
	const all: string[] = [];
	for (const f of refusal.folders ?? [refusal.missing]) {
		all.push((await suggest?.(f)) || f);
	}
	return outermostFolders(all);
}

/**
 * CI-202: the request for an access refusal of a tool call. `folder`: the folder to offer for a folder refusal (the
 * nearest sensible one, see nearestProjectFolder; default the refusal's own folder). CI-253: `folders`: every folder the
 * call needs (see foldersToOffer); one request names them all. CI-281: Always
 * allow of a call that only looks adds the folders as "Read only". CI-216: `outside` marks a read
 * outside the project ("Outside this project"; the read tools are always that); `why` is the AI's reason. "Allow all for
 * Agent Central" is in Settings now (Workspace Permissions), not on the request.
 */
export function buildPermissionRequest(o: { readonly id: string; readonly key: string; readonly asker: PermissionAsker; readonly who: string; readonly refusal: IAccessRefusal; readonly tool: string; readonly args: Readonly<Record<string, unknown>>; readonly folder?: string; readonly folders?: readonly string[]; readonly why?: string; readonly outside?: boolean; readonly workspace?: string }): IPermissionRequest {
	const action = permissionActionText(o.tool, o.args, o.workspace);
	const lower = action.charAt(0).toLowerCase() + action.slice(1);
	const central = o.asker === 'central';
	let argsText: string;
	try {
		argsText = JSON.stringify(o.args, undefined, 2);
	} catch {
		argsText = String(o.args);
	}
	const why = o.why?.trim() ? { why: cut(o.why, 400) } : {};
	if (o.refusal.kind === 'folder') {
		const folders = outermostFolders(o.folders?.length ? o.folders : o.folder ? [o.folder] : o.refusal.folders ?? [o.refusal.missing]);
		const folder = folders[0];
		const many = folders.length > 1;
		const outside = o.outside ?? READ_TOOLS.includes(o.tool);
		const looks = outside || ATTACHMENT_TOOLS.includes(o.tool);
		const listed = central ? '"Agent Central: Coding Folders" in Settings' : '"Folders the agent may use" on this card';
		return {
			id: o.id, key: o.key, asker: o.asker, who: o.who, action, kind: 'folder', missing: folder, ...(many ? { folders } : {}),
			sentence: many
				? `${o.who} wants to ${lower}. This is outside the folders it may use, so it needs these ${folders.length} folders:\n${folders.map((f, i) => `${i + 1}. ${f}`).join('\n')}`
				: `${o.who} wants to ${lower}. This is outside the folders it may use, so it needs the folder ${folder}.`,
			tool: o.tool, args: argsText,
			alwaysLabel: looks ? `Always allow looking at files in ${many ? `these ${folders.length} folders` : folder}` : `Always allow: add ${many ? `these ${folders.length} folders` : `folder ${folder}`}`,
			alwaysTitle: looks ? `Add ${folders.join(', ')} to ${listed} as "Read only". ${central ? 'Agent Central' : 'The agent'} can then look at files there, but not change them.` : `Add ${folders.join(', ')} to ${listed}`,
			offerAll: false, ...(looks ? { looks: true } : {}),
			...(outside ? { outside: true, heading: 'Outside this project' } : {}),
			...why
		};
	}
	const label = o.refusal.label || permissionById(o.refusal.missing)?.label || o.refusal.missing;
	const words = ALWAYS_WORDS[o.refusal.missing] ?? `"${label}"`;
	return {
		id: o.id, key: o.key, asker: o.asker, who: o.who, action, kind: 'permission', missing: o.refusal.missing, label,
		sentence: `${o.who} wants to ${lower}. This needs the permission "${label}".`,
		...tellsNoWorkspace(o, o.workspace),
		tool: o.tool, args: argsText,
		alwaysLabel: `Always allow ${words}`,
		alwaysTitle: central ? centralAlwaysTitle(o.refusal.missing) : `Tick "${label}" on this card`,
		offerAll: false,
		...why
	};
}

/**
 * CI-216: a change in a project (a command that changes things, or creating / changing / deleting a file) that its
 * settings do not allow yet: Allow once / Always allow changing files and running commands in this project / Don't
 * allow. The grant is kept per project and shared by Agent Central and every AI Agent card.
 */
export function buildProjectRequest(o: { readonly id: string; readonly key: string; readonly asker: PermissionAsker; readonly who: string; readonly tool: string; readonly args: Readonly<Record<string, unknown>>; readonly project: string; readonly permission: string; readonly command?: string; readonly reason?: string; readonly why?: string }): IPermissionRequest {
	const action = permissionActionText(o.tool, o.args);
	const label = permissionById(o.permission)?.label ?? o.permission;
	return {
		id: o.id, key: o.key, asker: o.asker, who: o.who, action, kind: 'project', missing: o.permission, label: `your OK to change things in ${o.project}`,
		sentence: `${o.who} wants to ${action.charAt(0).toLowerCase()}${action.slice(1)}. ${o.command ? `This command can change things${o.reason ? `: it ${o.reason.startsWith('"') ? `runs ${o.reason}` : o.reason}` : ''}.` : `This needs "${label}".`} It needs your OK in the project ${o.project}.`,
		tool: o.tool, args: argsJson(o.args),
		alwaysLabel: ALWAYS_IN_PROJECT_LABEL,
		alwaysTitle: `From now on Agent Central and every AI Agent card may change files and run commands in ${o.project} without asking. High-risk commands still ask every time. You can revoke it in Settings > Workspace Permissions.`,
		offerAll: false, heading: 'Change in this project', project: o.project,
		...(o.command ? { command: o.command } : {}),
		...(o.why?.trim() ? { why: cut(o.why, 400) } : {})
	};
}

/**
 * CI-216: a high-risk command (rm -r, sudo, git push, git reset --hard ...): it asks every time (Allow once / Don't
 * allow); only git push has "Always allow git push in this project".
 */
export function buildRiskRequest(o: { readonly id: string; readonly key: string; readonly asker: PermissionAsker; readonly who: string; readonly tool: string; readonly args: Readonly<Record<string, unknown>>; readonly project: string; readonly command: string; readonly reason: string; readonly risks: readonly RiskKind[]; readonly why?: string }): IPermissionRequest {
	const action = permissionActionText(o.tool, o.args);
	const push = o.risks.length === 1 && o.risks[0] === 'push';
	// CI-217: every high-risk kind can be always allowed in a project, each on its own
	const words = o.risks.map(r => RISK_KIND_WORDS[r] ?? r);
	// CI-265: closing programs of others is asked every time
	const everyTime = o.risks.includes('programs');
	const joined = words.length <= 1 ? (words[0] ?? 'this') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
	return {
		id: o.id, key: o.key, asker: o.asker, who: o.who, action, kind: 'risk', missing: push ? 'command.push' : 'command.high', label: 'your OK for this high-risk command',
		sentence: `${o.who} wants to ${action.charAt(0).toLowerCase()}${action.slice(1)}. This is a high-risk command: it ${o.reason}. It needs your OK${everyTime ? '' : ` unless you always allow ${joined} in this project`}.`,
		tool: o.tool, args: argsJson(o.args),
		alwaysLabel: everyTime ? '' : push ? ALWAYS_PUSH_IN_PROJECT_LABEL : `Always allow ${joined} in this project`,
		alwaysTitle: everyTime ? '' : `From now on ${joined} runs in ${o.project} without asking (other high-risk kinds still ask). You can revoke it in Settings > Workspace Permissions.`,
		offerAll: false, heading: 'High-risk command', project: o.project, command: o.command, push, risks: o.risks,
		...(o.why?.trim() ? { why: cut(o.why, 400) } : {})
	};
}

/**
 * CI-216: a protected location. Shown only on this computer with the real path and the AI's reason; every choice needs
 * the identity check first. `neutralFolder`: the folder the chat and the model are told about (as for any path outside
 * the folders). CI-246: `waitMs`: with no answer after it, the call is not run (undefined: it waits until answered).
 */
export function buildProtectedRequest(o: { readonly id: string; readonly key: string; readonly asker: PermissionAsker; readonly who: string; readonly tool: string; readonly args: Readonly<Record<string, unknown>>; readonly hit: NonNullable<IPermissionRequest['hit']>; readonly neutralFolder: string; readonly why?: string; readonly workspace?: string; readonly waitMs?: number }): IPermissionRequest {
	const action = permissionActionText(o.tool, o.args);
	return {
		id: o.id, key: o.key, asker: o.asker, who: o.who, action, kind: 'protected', missing: 'protected', label: 'your OK for a protected location',
		sentence: `${o.who} wants to ${action.charAt(0).toLowerCase()}${action.slice(1)}. ${o.hit.holds ? `It reads a folder that holds a protected location: ${protectedPlaceWords(o.hit)}.` : `This is a protected location: ${protectedPlaceWords(o.hit)}.`}${o.hit.readOnly ? ' You allowed reading it; this would change it, so it needs "Read and change".' : ''} Only you can allow it, on this computer, after your PIN or Touch ID.`,
		tool: o.tool, args: argsJson(o.args),
		alwaysLabel: 'Always allow in this project', alwaysTitle: 'Allow this location for every AI run in this project until you revoke it in Settings > Workspace Permissions',
		offerAll: false, heading: o.hit.holds ? 'Reads a folder that holds a protected location' : 'Protected location', hit: o.hit,
		neutral: { action, needs: o.neutralFolder ? `the folder ${o.neutralFolder}` : 'your OK' },
		details: { summary: 'The protected path', text: o.hit.path, open: true },
		...(o.waitMs !== undefined ? { autoAnswerMs: Math.max(0, o.waitMs) } : {}),
		...(o.workspace ? { workspace: o.workspace } : {}),
		...(o.why?.trim() ? { why: cut(o.why, 400) } : {})
	};
}

/** CI-281: the name and folder of another workspace are for the user: the model gets back only what it named itself. */
function tellsNoWorkspace(o: { readonly tool: string; readonly args: Readonly<Record<string, unknown>> }, workspace: string | undefined): Pick<IPermissionRequest, 'neutral'> {
	return workspace ? { neutral: { action: permissionActionText(o.tool, o.args), needs: 'your OK' } } : {};
}

/** CI-202: the request of an AI Agent card call that is outside its change scope (needs "Whole workspace"). */
export function buildScopeRequest(o: { readonly id: string; readonly key: string; readonly who: string; readonly tool: string; readonly args: Readonly<Record<string, unknown>>; readonly error: string; readonly workspace?: string }): IPermissionRequest {
	const action = permissionActionText(o.tool, o.args, o.workspace);
	let argsText: string;
	try {
		argsText = JSON.stringify(o.args, undefined, 2);
	} catch {
		argsText = String(o.args);
	}
	return {
		id: o.id, key: o.key, asker: 'card', who: o.who, action, kind: 'scope', missing: 'workspace', label: 'Tickets the agent may change: Whole workspace',
		sentence: `${o.who} wants to ${action.charAt(0).toLowerCase()}${action.slice(1)}. This is outside the tickets it may change, so it needs "Tickets the agent may change" set to "Whole workspace". (${o.error})`,
		...tellsNoWorkspace(o, o.workspace),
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
export function needsWords(r: Pick<IPermissionRequest, 'kind' | 'missing' | 'folders' | 'label' | 'neutral'>): string {
	if (r.kind === 'protected') {
		return r.neutral?.needs ?? 'your OK';
	}
	if (r.kind === 'once' || r.kind === 'confirm' || r.kind === 'project' || r.kind === 'risk' || r.kind === 'private') {
		return r.label ?? 'your OK';
	}
	return r.kind === 'folder' ? (r.folders ? `the folders ${r.folders.join(', ')}` : `the folder ${r.missing}`) : `"${r.label ?? r.missing}"`;
}

/** CI-202: the tool result the model gets when the user said no: go on without it, never another way. */
export function deniedResultText(r: IPermissionRequest): string {
	return JSON.stringify({
		success: false,
		error: `Not run: the user did not allow this (${r.neutral?.action ?? r.action}; it needs ${needsWords(r)}).`,
		user_answer: 'not allowed',
		what_to_do: 'Go on with the rest of the task without it. Do not try it another way (other tools, Shell, Python or other components) and do not ask for it again in this run. At the end, say what you could not do because of it.'
	}, undefined, 2);
}

/** CI-284: what the AI does after a request nobody answered (not a "no" of the user). */
const NO_ANSWER_ADVICE = 'Go on with the task without it, or in another way that you are allowed to use anyway. Do not get around what is not allowed (with other tools, Shell, Python or other components), and do not make this call again in this run. At the end, say what you could not do because nobody answered.';

/**
 * CI-246: the tool result when nobody answered in time (a protected location): not run, and not a "no" of the user. Like
 * every text of such a request it does not say that the location is protected (CI-216).
 */
export function noAnswerResultText(r: IPermissionRequest, a: Pick<IPermissionAnswer, 'waitedSec'>): string {
	const what = `(${r.neutral?.action ?? r.action}; it needs ${needsWords(r)})`;
	return JSON.stringify({
		success: false,
		error: a.waitedSec
			? `Not run: nobody answered the permission request in ${a.waitedSec} s ${what}. The user did not say no; they may be away.`
			: `Not run: this needs the user's permission ${what}, and their settings say not to wait for an answer. The user did not say no.`,
		user_answer: 'no answer',
		what_to_do: r.kind !== 'protected' && r.kind !== 'folder' ? NO_ANSWER_ADVICE : 'Go on with the task another way that does not use this location. Do not try to reach the same location with other tools, Shell, Python or other components, and do not make this call again in this run. At the end, say what you could not do because nobody answered.'
	}, undefined, 2);
}

/** CI-246: the tool result of a request that did not allow the call, and why the call was not run (for its step). */
export function refusedRun(r: IPermissionRequest, a: IPermissionAnswer): IAskingRun {
	switch (a.answer) {
		case 'timeout': return { text: noAnswerResultText(r, a), isError: true, notRun: { by: 'no_answer', sec: a.waitedSec ?? 0 } };
		case 'cancelled': return { text: unansweredResultText(r), isError: true };
		default: return { text: deniedResultText(r), isError: true, notRun: { by: 'user' } };
	}
}

/** CI-202: the tool result when the run stopped while the request waited (Stop, time limit). */
export function unansweredResultText(r: IPermissionRequest): string {
	return JSON.stringify({ success: false, error: `Not run: the run stopped while it waited for the user's permission (${r.neutral?.action ?? r.action}).` }, undefined, 2);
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

/** CI-216: what a run may use beyond its settings for one call (Allow once of a command or a protected location). */
export interface IOnceGrants {
	/** Command lines the user allowed for this call (exact text). */
	readonly approvedCommands?: readonly string[];
	/** Protected entries the user allowed for this call. */
	readonly approvedProtected?: readonly string[];
	/** CI-217: the wait before running with protected items left out is over for this call. */
	readonly protectedWaitDone?: boolean;
	/** CI-276: see ICodingToolContext. */
	readonly readOnlyFolders?: readonly string[];
	readonly changeOnce?: readonly string[];
}

/**
 * CI-202: the permissions / folders of a run with the request granted for one call ("Allow once"). A Shell / Python
 * component that only reads files (it was refused for "Read files") runs as the user saw it, so it also gets "Run
 * commands" for that one call. CI-216: a command (project / risk) is allowed by its exact text; a protected location by
 * its entry; a project request without a command (a file change) gets its permission for the call.
 */
export function grantFor<T extends { readonly permissions: readonly string[]; readonly allowedFolders: readonly string[] } & IOnceGrants>(ctx: T, r: Pick<IPermissionRequest, 'kind' | 'missing' | 'folders' | 'outside' | 'looks' | 'tool' | 'command' | 'hit' | 'level' | 'marks' | 'project'>, args: Readonly<Record<string, unknown>>): T {
	if (r.kind === 'scope' || r.kind === 'once' || r.kind === 'confirm') {
		return ctx;
	}
	if (r.kind === 'wait') {
		// CI-217: run now: with protected items left out, or with the access the user opened for it
		return { ...ctx, protectedWaitDone: true, ...(r.marks?.length ? { approvedProtected: [...(ctx.approvedProtected ?? []), ...r.marks] } : {}) };
	}
	if (r.kind === 'protected') {
		// CI-217: "Read and change" marks the entry for changes too
		// the "Allow access…" panel: the entries the user picked (with their level)
		if (r.marks?.length) {
			return { ...ctx, approvedProtected: [...(ctx.approvedProtected ?? []), ...r.marks] };
		}
		return r.hit ? { ...ctx, approvedProtected: [...(ctx.approvedProtected ?? []), r.level === 'change' ? `${r.hit.entry}:change` : r.hit.entry] } : ctx;
	}
	if ((r.kind === 'project' || r.kind === 'risk') && r.command) {
		// CI-276: the user said yes to this command changing this project: not asked once more because the folder is "Read only"
		return { ...ctx, approvedCommands: [...(ctx.approvedCommands ?? []), r.command], ...(r.project ? { changeOnce: [...(ctx.changeOnce ?? []), r.project] } : {}) };
	}
	if (r.kind === 'risk') {
		return ctx;
	}
	if (r.kind === 'folder') {
		const add = requestFolders(r).filter(f => !ctx.allowedFolders.includes(f));
		// CI-276: a read allows reading; a change also in a folder that is "Read only"
		const change = r.outside || r.looks ? { readOnlyFolders: [...(ctx.readOnlyFolders ?? []), ...add] } : { changeOnce: [...(ctx.changeOnce ?? []), ...requestFolders(r)] };
		return { ...ctx, ...(add.length ? { allowedFolders: [...ctx.allowedFolders, ...add] } : {}), ...change };
	}
	const add = [r.missing];
	if (r.missing === 'files.read' && r.tool === RUN_COMPONENT_TOOL) {
		const config = args.config && typeof args.config === 'object' ? args.config as Record<string, unknown> : {};
		if (componentReadsFilesOnly(String(args.type ?? ''), config)) {
			add.push('commands.run');
		}
	}
	return { ...ctx, permissions: [...new Set([...ctx.permissions, ...add])], ...(r.kind === 'project' && r.project ? { changeOnce: [...(ctx.changeOnce ?? []), r.project] } : {}) };
}

/** CI-202: one tool run (the coding tools service's result: the JSON text the model reads). */
export interface IAskingRun {
	readonly text: string;
	readonly isError: boolean;
	/** CI-246: the call was not run: who or what stopped it (for the step; not part of `text`). */
	readonly notRun?: INotRun;
	/** UI-210: where the call would run (for its permission request; not part of `text`). */
	readonly place?: IRequestPlace;
}

/**
 * CI-202: runs a tool call; when it is refused for a missing permission or folder, asks the user (`ask` waits for the
 * click) and, on Allow, runs the SAME call again with it granted (once: only for this call; always / all: `persist`
 * stores it first). A call can need more than one thing (a permission, then a folder): at most 3 requests per call.
 * Don't allow: the model reads deniedResultText; the run stopped while waiting: unansweredResultText; CI-246: no answer
 * in time: noAnswerResultText (nothing is stored, the call does not run).
 * CI-216: `special` builds the request of a result that says itself what to ask (a command in a project, a high-risk
 * command, a protected location: the coding tools service's `ask`, never seen by the model); `confirm` is called with
 * every Allow and may still refuse it (a protected location: the identity check was not passed).
 */
export async function runAskingPermission<C extends { readonly permissions: readonly string[]; readonly allowedFolders: readonly string[] } & IOnceGrants, R extends IAskingRun>(o: {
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
	readonly special?: (result: R | IAskingRun) => Promise<IPermissionRequest | undefined>;
	readonly confirm?: (r: IPermissionRequest, a: IPermissionAnswer) => Promise<boolean>;
}): Promise<R | IAskingRun> {
	let ctx = await o.context();
	let result: R | IAskingRun = await o.run(ctx);
	const once: Pick<IPermissionRequest, 'kind' | 'missing' | 'folders' | 'outside' | 'looks' | 'tool' | 'command' | 'hit' | 'level' | 'marks'>[] = [];
	for (let i = 0; i < 3 && result.isError; i++) {
		let r = o.special ? await o.special(result) : undefined;
		if (!r) {
			const refusal = o.parse(result.text);
			r = refusal ? await o.request(refusal) : undefined;
		}
		if (!r) {
			break;
		}
		if (result.place) {
			r = { ...r, place: result.place };
		}
		let a = await o.ask(r);
		if (isAllowAnswer(a) && o.confirm && !(await o.confirm(r, a))) {
			a = { answer: 'deny' };
		}
		o.onAnswer?.(r, a);
		if (!isAllowAnswer(a)) {
			return refusedRun(r, a);
		}
		if ((a.answer === 'always' || a.answer === 'all') && r.kind !== 'protected') {
			await o.persist(r, a);
		}
		// the same call again: with what was granted for it so far (Allow once is kept for this call only)
		once.push({ ...r, ...(a.level ? { level: a.level } : {}), ...(a.marks ? { marks: a.marks } : {}) });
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
	readonly args: Readonly<Record<string, unknown>>; readonly action?: string; readonly workspace?: string; readonly why: string; readonly needs: string;
	readonly onceLabel?: string; readonly always?: { readonly label: string; readonly title: string }; readonly details?: IPermissionRequest['details'];
}): IPermissionRequest {
	const action = o.action ?? permissionActionText(o.tool, o.args, o.workspace);
	return {
		id: o.id, key: o.key, asker: o.asker, who: o.who, action, kind: 'once', missing: o.needs, label: o.needs,
		sentence: `${o.who} wants to ${action.charAt(0).toLowerCase()}${action.slice(1)}. ${o.why}`,
		...tellsNoWorkspace(o, o.workspace),
		tool: o.tool, args: argsJson(o.args),
		alwaysLabel: o.always?.label ?? '', alwaysTitle: o.always?.title ?? '',
		offerAll: false,
		...(o.onceLabel ? { onceLabel: o.onceLabel } : {}),
		...(o.details ? { details: o.details } : {})
	};
}

/**
 * CI-210: picked skills the user was not asked about yet (an AI, a template or somebody else picked them, or the user took
 * the OK back), before anything of them goes to the AI. Nobody but the user allows it (allowedAlone never does).
 */
export function buildSkillRequest(o: { readonly id: string; readonly key: string; readonly asker: PermissionAsker; readonly who: string; readonly skills: readonly ISkillQuestion[] }): IPermissionRequest {
	const many = o.skills.length > 1;
	const where = o.asker === 'card' ? 'card' : 'chat';
	return {
		...buildOnceRequest({
			id: o.id, key: o.key, asker: o.asker, who: o.who, tool: READ_SKILL_TOOL, args: { skills: o.skills.map(s => `${s.name} (${s.from})`) },
			action: `Read the skill${many ? 's' : ''} ${o.skills.map(s => `"${s.name}" (from ${s.from})`).join(', ')}`,
			why: `The AI reads ${many ? 'their' : 'its'} instructions and files. Running a script still needs "Run commands".`,
			needs: 'your OK to read an installed skill',
			always: { label: skillChoiceLabel('always', where), title: `Any chat or card may use ${many ? 'these skills' : 'this skill'} without a question` },
			onceLabel: skillChoiceLabel('here', where)
		}),
		denyLabel: skillChoiceLabel('remove', where), skills: o.skills
	};
}

/** What the user chose for each skill of a request; undefined: nobody answered. */
export function skillChoicesOf(skills: readonly ISkillQuestion[], a: IPermissionAnswer): SkillChoices | undefined {
	if (a.answer === 'timeout' || a.answer === 'cancelled') {
		return undefined;
	}
	const forAll: SkillChoice = a.answer === 'deny' ? 'remove' : a.answer === 'always' ? 'always' : 'here';
	return Object.fromEntries(skills.map(s => [s.id, a.skills ? a.skills[s.id] ?? 'remove' : forAll]));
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
export function shortRequestSentence(r: Pick<IPermissionRequest, 'who' | 'action' | 'kind' | 'label' | 'hit'>): string {
	const shorten = (t: string) => t.replace(/(^|[\s:])((?:[A-Za-z]:)?[\\/][^\s"'(),;]+)/g, (_m, pre: string, p: string) => {
		const parts = p.split(/[\\/]+/).filter(Boolean);
		return parts.length < 2 ? `${pre}${p}` : `${pre}${parts[parts.length - 1]} in folder ${parts[parts.length - 2]}`;
	});
	const action = shorten(r.action.charAt(0).toLowerCase() + r.action.slice(1));
	const whyOf: Partial<Record<IPermissionRequest['kind'], string>> = {
		folder: 'outside its folders', project: 'needs your OK in this project', risk: 'a high-risk command', protected: 'a protected location',
		permission: `needs "${r.label ?? 'a permission'}"`, scope: 'outside the tickets it may change', confirm: 'a person must confirm the script'
	};
	if (r.kind === 'protected' && r.hit) {
		// CI-234: which location first (the command text is cut after it, so the name always shows)
		return `${r.who} needs your OK for a protected location, ${protectedPlaceWords(r.hit)}, to ${cut(action, 100)}.`;
	}
	const why = whyOf[r.kind] ?? 'needs your OK';
	return `${r.who} wants to ${cut(action, 140)} (${why}).`;
}

/** CI-216: one line of the "Read outside this project" summary: what was read and the AI's reason. */
export function outsideReadLine(r: Pick<IPermissionRequest, 'action' | 'why'>, alone?: boolean): string {
	return `${r.action}${r.why ? ` (the AI's reason: ${r.why})` : ''}${alone ? ' (allowed once, nobody answered)' : ''}`;
}

/** CI-216: the summary of every read outside the project in a run ('' when there was none). Numbered, one per line. */
export function outsideReadsSummary(lines: readonly string[]): string {
	const unique = [...new Set(lines)];
	return unique.length ? `Read outside this project:\n${unique.map((l, i) => `${i + 1}. ${l}`).join('\n')}` : '';
}

/**
 * CI-217: the card before a call that would leave protected items out (no grant covers them): it runs with them left
 * out after `waitMs` (the countdown), at once with "Run now", or with access the user opens ("Allow access…"). The AI
 * is not told about the wait. No paths are shown.
 */
export function buildWaitRequest(o: { readonly id: string; readonly key: string; readonly asker: PermissionAsker; readonly who: string; readonly tool: string; readonly args: Readonly<Record<string, unknown>>; readonly entries: readonly string[]; readonly project?: string; readonly workspace?: string; readonly waitMs: number; readonly level?: 'read' | 'change' }): IPermissionRequest {
	return {
		id: o.id, key: o.key, asker: o.asker, who: o.who, action: permissionActionText(o.tool, o.args), kind: 'wait', missing: 'wait', label: 'a moment to allow access',
		sentence: `Running in ${Math.round(o.waitMs / 1000)} s with them left out.`,
		tool: o.tool, args: argsJson(o.args), onceLabel: 'Run now', alwaysLabel: '', alwaysTitle: '', offerAll: false,
		heading: 'This may touch protected items', autoAnswerMs: o.waitMs, waitEntries: o.entries, ...(o.project ? { project: o.project } : {}), ...(o.workspace ? { workspace: o.workspace } : {}), ...(o.level ? { level: o.level } : {})
	};
}

// ---------------------------------------------------------------------------------------------------------------------
// CI-246: the countdown of a request (the computer's cards and AnyAgent Web use the same words)
// ---------------------------------------------------------------------------------------------------------------------

export const PAUSED_TEXT = 'Paused. Waiting for your choice.';

/**
 * CI-284: the request with the countdown of the setting (`waitMs`; undefined or 0: it waits for the user, nothing is
 * decided without them). A protected location and the 10 s card bring their own.
 */
export function withCountdown(r: IPermissionRequest, waitMs: number | undefined): IPermissionRequest {
	return r.autoAnswerMs !== undefined || r.waitsForUser || !waitMs || r.kind === 'wait' || r.kind === 'protected' ? r : { ...r, autoAnswerMs: waitMs };
}

/** Whether a request ends by itself when nobody answers. */
export function countsDown(r: Pick<IPermissionRequest, 'autoAnswerMs'>): boolean {
	return r.autoAnswerMs !== undefined;
}

/** The answer a request gets when its countdown ends: AnyAgent's own (unanswered.ts), for this one call. */
export function countdownAnswer(r: IPermissionRequest): IPermissionAnswer {
	if (r.kind === 'wait') {
		return { answer: 'once' };
	}
	const waitedSec = Math.round((r.autoAnswerMs ?? 0) / 1000);
	return allowedAlone(r) ? { answer: 'once', alone: true, waitedSec } : { answer: 'timeout', waitedSec };
}

/** The countdown line of a request; "{s}" stands for the seconds left. */
export function countdownTemplate(r: IPermissionRequest): string {
	return r.kind === 'wait' ? 'Running in {s} s with them left out.' : allowedAlone(r) ? 'Allowed once in {s} s' : 'Not allowed in {s} s';
}

/** The countdown line with the seconds left ("Not allowed in 8 s"). */
export function countdownText(r: IPermissionRequest, leftMs: number): string {
	return countdownTemplate(r).replace('{s}', String(Math.max(0, Math.ceil(leftMs / 1000))));
}

/** What happened to a request that ended by itself, for AnyAgent Web. */
export function endedByItselfText(r: IPermissionRequest): string {
	const words = noAnswerWords(Math.round((r.autoAnswerMs ?? 0) / 1000));
	return r.kind === 'wait' ? `${words}, so it ran with the protected items left out.` : allowedAlone(r) ? `${words}, so it was allowed once.` : `${words}, so it was not run.`;
}

// ---------------------------------------------------------------------------------------------------------------------
// CI-284: what was decided without the user
// ---------------------------------------------------------------------------------------------------------------------

/** One line of the list ("Not allowed: Run the command: npm publish"); a protected location in its neutral words. */
export function decidedAloneLine(r: IPermissionRequest, a: IPermissionAnswer): string | undefined {
	return a.alone ? `Allowed once: ${r.neutral?.action ?? r.action}` : a.answer === 'timeout' ? `Not allowed: ${r.neutral?.action ?? r.action}` : undefined;
}

/** The list at the end of a run ('' when there was nothing). Numbered, one per line. */
export function decidedAloneSummary(lines: readonly string[]): string {
	const unique = [...new Set(lines)];
	return unique.length ? `Decided without you (nobody answered in time):\n${unique.map((l, i) => `${i + 1}. ${l}`).join('\n')}` : '';
}
