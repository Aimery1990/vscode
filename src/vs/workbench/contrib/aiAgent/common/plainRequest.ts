/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { posix, win32 } from '../../../../base/common/path.js';
import { COPY_LINES_TOOL, filesChangedBy } from './codingTools.js';
import { CommandEffect, ICommandAct } from './commandActs.js';
import { classifyCommand, ICommandClass, RiskKind } from './commandKind.js';
import { commandPathKey, IPermissionRequest, READ_TOOLS, requestFolders } from './permissionRequest.js';
import { onlyReads, ticketOfCall, workspaceOfCall } from './requestActions.js';
import { protectedPlaceWords } from './agentProtection.js';
import { ILimitRequest, runsAgainWords } from './aiRunLimit.js';
import { READ_SKILL_TOOL } from '../../skills/common/skillText.js';
import type { IWebFacts } from './webPages.js';
import { WEB_RISKS } from './webRisk.js';

/*
 * UI-210 (ANYAG-1055): a permission request in plain words, the same everywhere (the card, the notification, the chat,
 * the workflow node, AnyAgent Web). In this order:
 * 1. what the AI wants and what for, in its own words (requestWords.ts; `title` while there are none);
 * 2. what it really does, and to what: decided here from the call itself, never by the AI;
 * 3. the buttons, and what "Always allow" covers;
 * 4. the call itself, only in Details.
 * Pure. A protected location is named here with its path (this computer only); see webPlainRequest for the website.
 */

export type PlaceVerb = 'Look at' | 'Change' | 'Delete' | 'Delete in' | 'Send' | 'Send to' | 'Get from' | 'Work on' | 'Close' | 'Run' | 'Run in' | 'Make' | 'With';

/** One thing the call touches: a file, a folder, a ticket, a program, a web address. */
export interface IPlainPlace {
	readonly verb: PlaceVerb;
	/** a codicon */
	readonly icon: string;
	/** The whole text (absolute path, ticket, address). */
	readonly text: string;
}

/** safe: it only looks; care: it changes something or runs a program; danger: it deletes, sends, closes ... */
export type PlainLevel = 'safe' | 'care' | 'danger';

/** One text of Details; `part`: the AI's note / the longer sentence of the request. */
export interface IPlainDetail {
	readonly label: string;
	readonly text: string;
	readonly part?: 'why' | 'sentence';
}

export interface IPlainRequest {
	/** 'AI Agent "Reader" asks for your permission' */
	readonly asks: string;
	/** What it wants, in AnyAgent's words, when the AI gave none: "Wants to look at a file outside this project". */
	readonly title: string;
	/** What it does, the worst first: "Only looks. Nothing is changed." */
	readonly does: readonly string[];
	readonly level: PlainLevel;
	readonly places: readonly IPlainPlace[];
	/** Said when the files are not (all) known. */
	readonly unclear?: string;
	/** The programs it runs, as named in `does` ("npm test"). */
	readonly programs: readonly string[];
	/** What "Always allow" covers: what, where, until when; or that it is asked every time. */
	readonly covers: string;
	/** Details: the complete call. */
	readonly details: readonly IPlainDetail[];
}

export const UNCLEAR_FILES = 'AnyAgent cannot tell which files this command uses.';
const UNCLEAR_MORE = 'AnyAgent cannot tell which other files this command uses.';
/** Shown with what it does whenever it does more than look. */
export const FACTS_COUNT = 'AnyAgent checked this itself. It counts, whatever the AI says.';
export const ONLY_LOOKS = 'Only looks. Nothing is changed.';

const VERB_ICONS: Readonly<Record<PlaceVerb, string>> = {
	'Look at': 'eye', 'Change': 'edit', 'Delete': 'trash', 'Delete in': 'trash', 'Send': 'cloud-upload', 'Send to': 'cloud-upload', 'Get from': 'cloud-download', 'Work on': 'remote', 'Close': 'close', 'Run': 'play', 'Run in': 'play', 'Make': 'add', 'With': 'symbol-parameter'
};
const place = (verb: PlaceVerb, text: string): IPlainPlace => ({ verb, icon: VERB_ICONS[verb], text });

/** The worst first. */
const ORDER: readonly CommandEffect[] = ['system', 'admin', 'delete', 'undo', 'history', 'publish', 'send', 'push', 'remote', 'close', 'rights', 'run', 'change', 'download', 'look'];
const DANGER: ReadonlySet<CommandEffect> = new Set<CommandEffect>(['system', 'admin', 'delete', 'undo', 'history', 'publish', 'send', 'push', 'remote', 'close']);

const TITLES: Readonly<Record<CommandEffect, string>> = {
	system: 'Wants to change this computer itself', admin: 'Wants full control of this computer (as administrator)', delete: 'Wants to delete files', undo: 'Wants to throw away changes that were not saved in git',
	history: 'Wants to rewrite the history of a project', publish: 'Wants to publish or delete something on the internet', send: 'Wants to send data to the internet', push: 'Wants to send the project\'s saved changes to another computer',
	remote: 'Wants to work on another computer', close: 'Wants to close programs', rights: 'Wants to change who may open files', run: 'Wants to run a program', change: 'Wants to change files', download: 'Wants to get something from the internet', look: 'Wants to look at files'
};

function sentenceOf(effect: CommandEffect, programs: readonly string[], outside: string): string {
	const named = programs.length ? ` (${programs.join(', ')})` : '';
	switch (effect) {
		case 'system': return `Changes this computer itself${named}. This can stop it from working.`;
		case 'admin': return 'Runs with full control of this computer (as administrator).';
		case 'delete': return `Deletes files${outside}. They do not go to the Trash.`;
		case 'undo': return 'Throws away changes that were not saved in git. They cannot be brought back.';
		case 'history': return 'Rewrites the whole history of the project in git.';
		case 'publish': return `Publishes or deletes something on the internet${named}.`;
		case 'send': return 'Sends data to the internet.';
		case 'push': return 'Sends the project\'s saved changes to another computer (git push).';
		case 'remote': return 'Works on another computer.';
		case 'close': return 'Closes programs that are running now. What is not saved in them can be lost.';
		case 'rights': return `Changes who may open files${outside}.`;
		case 'run': return `Runs a program${named}. AnyAgent cannot see what the program does: it can change files or use the internet.`;
		case 'change': return `Changes files${outside}.`;
		case 'download': return 'Gets something from the internet.';
		case 'look': return outside ? `Only looks at files${outside}. Nothing is changed.` : ONLY_LOOKS;
	}
}

interface IFacts {
	readonly effects: ReadonlySet<CommandEffect>;
	readonly programs: readonly string[];
	readonly places: IPlainPlace[];
	/** Files it uses that are not known. */
	readonly blind: boolean;
	/** The command itself or the AnyAgent sentence replaces title / does (tickets, workflows ...). */
	readonly title?: string;
	readonly does?: readonly string[];
	readonly level?: PlainLevel;
}

/** The absolute path of `raw` as the command sees it; undefined: only the shell knows it. */
function absolute(raw: string, base: readonly string[], r: Pick<IPermissionRequest, 'place'>): string | undefined {
	const home = r.place?.home;
	const start = r.place?.cwd;
	const p = /^[A-Za-z]:[\\/]/.test(start ?? home ?? raw) ? win32 : posix;
	let dir = start;
	for (const b of [...base, raw]) {
		const t = home ? b.replace(/^~(?=$|[\\/])/, home).replace(/^\$\{?HOME\}?(?=$|[\\/])/, home) : b;
		if (/[$`]/.test(t) || /^~/.test(t)) {
			return undefined;
		}
		if (p.isAbsolute(t)) {
			dir = p.normalize(t);
		} else if (dir === undefined) {
			dir = t;
		} else {
			dir = p.join(dir, t);
		}
	}
	return dir && dir.length > 1 ? dir.replace(/[\\/]+$/, '') : dir;
}

const VERB_RANK: readonly PlaceVerb[] = ['Delete', 'Delete in', 'Send', 'Change', 'Make', 'Look at', 'Run in'];

/** One line per thing: a file that is read and changed is "Change". */
function unique(places: readonly IPlainPlace[]): IPlainPlace[] {
	const out = new Map<string, IPlainPlace>();
	const rank = (v: PlaceVerb) => { const i = VERB_RANK.indexOf(v); return i < 0 ? -1 : i; };
	for (const p of places) {
		const key = rank(p.verb) < 0 ? `${p.verb} ${p.text}` : p.text;
		const had = out.get(key);
		if (!had || rank(p.verb) < rank(had.verb)) {
			out.set(key, p);
		}
	}
	// the worst first, each kind in the order of the call
	const order: readonly PlaceVerb[] = ['Delete', 'Delete in', 'Close', 'Send', 'Send to', 'Work on', 'Change', 'Make', 'Run', 'Run in', 'Get from', 'Look at', 'With'];
	return [...out.values()].map((p, i) => ({ p, i })).sort((a, b) => order.indexOf(a.p.verb) - order.indexOf(b.p.verb) || a.i - b.i).map(x => x.p);
}

/**
 * CI-281: whether the request is about places only: then what is only looked at and allowed already is left out of its
 * list. Where the whole command is asked for (it sends data, runs a program ...) all it reads stays named.
 */
function aboutPlaces(r: Pick<IPermissionRequest, 'kind' | 'risks' | 'limit'>): boolean {
	return !r.limit && (r.kind === 'folder' || r.kind === 'protected' || (r.kind === 'risk' && !!r.risks?.length && r.risks.every(k => k === 'outside')));
}

function commandFacts(command: string, r: Pick<IPermissionRequest, 'place' | 'kind' | 'missing' | 'folders' | 'risks' | 'limit'>): IFacts {
	const windows = /^[A-Za-z]:[\\/]/.test(r.place?.cwd ?? r.place?.home ?? '');
	const cls: ICommandClass = classifyCommand(command, windows);
	const acts: readonly ICommandAct[] = cls.acts.length ? cls.acts : cls.kind === 'read' ? [{ effect: 'look' }] : [{ effect: 'run' }];
	const effects = new Set(acts.map(a => a.effect));
	const places: IPlainPlace[] = [];
	let blind = acts.some(a => a.blind || a.effect === 'run' || a.effect === 'admin');
	const isUrl = (t: string) => /^[a-z]+:\/\//i.test(t);
	const free = new Set(aboutPlaces(r) ? r.place?.free : []);
	for (const p of cls.paths) {
		if (p.role === 'cd' || p.role === 'repo' || isUrl(p.path)) {
			continue;
		}
		const full = absolute(p.path, p.base, r);
		if (full === undefined) {
			blind = true;
			continue;
		}
		const verb: PlaceVerb = p.does === 'delete' ? (p.role === 'list' ? 'Delete in' : 'Delete') : p.does === 'look' || p.role !== 'write' ? 'Look at' : 'Change';
		if (verb !== 'Look at' || !free.has(commandPathKey(p))) {
			places.push(place(verb, full));
		}
	}
	for (const a of acts) {
		if (a.sends) {
			places.push(place('Send', absolute(a.sends, [], r) ?? a.sends));
		}
		if (a.address) {
			places.push(place(a.effect === 'download' ? 'Get from' : a.effect === 'remote' ? 'Work on' : 'Send to', a.effect === 'push' && !isUrl(a.address) ? `the git server of this project ("${a.address}")` : a.address));
		}
		const here = a.here ? absolute('.', a.here, r) : undefined;
		if (here && a.effect !== 'look' && a.effect !== 'push') {
			places.push(place(a.effect === 'delete' ? 'Delete in' : a.effect === 'change' || a.effect === 'undo' || a.effect === 'history' ? 'Change' : a.effect === 'download' ? 'Change' : 'Run in', here));
		}
	}
	if (r.kind === 'folder' && !r.limit) {
		// (the folder the command runs in, or one it only goes into)
		const bare = requestFolders(r).map(f => f.replace(/[\\/]+$/, '') || f);
		for (const f of bare.filter(f => !places.some(p => p.text === f || p.text.startsWith(`${f}${windows ? '\\' : '/'}`)))) {
			places.push(place(effects.size === 1 && effects.has('look') ? 'Look at' : 'Run in', f));
		}
	}
	const touches = (verbs: readonly PlaceVerb[]) => places.some(p => verbs.includes(p.verb));
	if ((effects.has('delete') && !touches(['Delete', 'Delete in'])) || ((effects.has('change') || effects.has('rights')) && !touches(['Change', 'Delete', 'Delete in']))) {
		blind = true;
	}
	if (places.length === 0 && !blind && effects.has('look')) {
		// (git log, pwd: the folder it runs in)
		const cwd = absolute('.', cls.paths.filter(p => p.role === 'cd').map(p => p.path), r);
		if (cwd && cwd !== '.') {
			places.push(place('Look at', cwd));
		}
	}
	return { effects, programs: [...new Set(acts.filter(a => a.program && ['run', 'publish', 'system'].includes(a.effect)).map(a => a.program!))].slice(0, 3), places, blind };
}

const one = (effect: CommandEffect, verb: PlaceVerb | undefined, texts: readonly string[], blind = false): IFacts => ({ effects: new Set([effect]), programs: [], places: verb ? texts.filter(Boolean).map(t => place(verb, t)) : [], blind });

function str(v: unknown): string {
	return typeof v === 'string' ? v.trim() : '';
}

/** The values of a call, one per line: 'count: 17'. */
function valuesOf(r: Pick<IPermissionRequest, 'args'>): string[] {
	const values = Object.entries(argsOf(r)).map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`);
	return values.length || /^\s*(?:\{\s*\})?\s*$/.test(r.args) ? values : [r.args];
}

function argsOf(r: Pick<IPermissionRequest, 'args'>): Record<string, unknown> {
	try {
		const v = JSON.parse(r.args);
		return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
	} catch {
		return {};
	}
}

function componentFacts(args: Readonly<Record<string, unknown>>, r: IPermissionRequest): IFacts {
	const config = args.config && typeof args.config === 'object' ? args.config as Record<string, unknown> : {};
	const type = str(args.type);
	if (str(config.shellScript)) {
		return commandFacts(str(config.shellScript), r);
	}
	if (str(config.httpUrl)) {
		const sends = !['', 'GET', 'HEAD'].includes(str(config.httpMethod).toUpperCase());
		return one(sends ? 'send' : 'download', sends ? 'Send to' : 'Get from', [str(config.httpUrl)]);
	}
	if (/ssh/.test(type)) {
		return one('remote', 'Work on', [str(config.sshHost)]);
	}
	return { effects: new Set(['run']), programs: [/python/.test(type) ? 'a Python script' : type || 'a component'], places: [], blind: true };
}

/** CI-276: a program of the run was stopped outside the folders the run may change, or names a place there. */
function limitFacts(limit: ILimitRequest, tool: string): IFacts {
	const again = [...(limit.ran ? [runsAgainWords(tool)] : []), ...(limit.locks ? [limit.locks] : [])];
	const change = limit.paths.map(p => place('Change', p));
	const facts = (title: string, does: readonly string[], level: PlainLevel, places: IPlainPlace[]): IFacts => ({ effects: new Set(), programs: [], places, blind: false, title, does: [...does, ...again], level });
	const runs = `${limit.action.charAt(0).toLowerCase()}${limit.action.slice(1)}`;
	switch (limit.what) {
		case 'files': return facts('Wants to change files outside its folders', [`Changes files outside the folders it may change, when it ${runs.replace(/^run /, 'runs ')}.`], 'care', change);
		case 'git': return facts('Wants to change git hooks or settings', ['Changes git hooks or settings of a project. What is written there can start programs later by itself.'], 'danger', change);
		case 'records': return facts(`Wants to ${limit.records?.words} in ${limit.records?.repository}`, limit.records?.about ?? [], 'care', []);
		case 'outside': return facts(`Wants to ${limit.paths.join(' and to ')}`, ['This one program then runs without the folder limit. It can change any of your files.'], 'danger', []);
		case 'failed': return facts('Wants to run without the folder limit', ['AnyAgent could not keep this program to its folders, so it did not run.', 'If you allow it, this one program runs without the limit. It can change any of your files.', ...(limit.error ? [`Original error: ${limit.error}`] : [])], 'danger', []);
	}
}

/** CI-322: a web page the AI works on. */
function webFacts(r: IPermissionRequest, w: IWebFacts): IFacts {
	const facts = (title: string, does: readonly string[], level: PlainLevel): IFacts => ({ effects: new Set(), programs: [], blind: false, title, does: [...does], level, places: w.host && !r.choices ? [place('Work on', w.title ? `${w.title} (${w.host})` : w.host)] : [] });
	const where = r.asker === 'card' ? 'run' : 'chat';
	switch (w.what) {
		case 'use': return facts(r.choices ? 'Wants to work on a web page you have open' : `Wants to work on a web page${w.host ? ` of ${w.host}` : ''}`, [`Reads this page, clicks and types there, until this ${where} is over.`, 'It asks before it pays, sends, publishes, deletes or changes an account. You type passwords and card numbers yourself.'], 'care');
		case 'risk': return facts(`Wants to ${r.action.charAt(0).toLowerCase()}${r.action.slice(1).replace(/ on (?:"|[^"]*$).*$/, '')}`, [WEB_RISKS[w.risk ?? 'send'].says], 'danger');
		case 'request': return facts(`The page wants to send ${r.action.replace(/^Let the page send /, '')}`, ['It wants this because of the AI\'s last step. It has not been sent yet, and without your OK it is not sent.', `Address: ${w.element}`], 'danger');
		case 'secret': return facts(`Needs you to fill in "${w.element}"`, ['Please type it on the page yourself, then press the button here. The AI cannot see what you type there, and it is not kept.'], 'care');
		case 'took_over': return facts('Stopped, because you used the page', ['The AI does nothing on the page until you choose.'], 'safe');
		case 'address': return facts(`Wants to open an address it read on a web page`, ['You did not name this site. An address can carry data to its owner, so check it.', String(argsOf(r).url ?? '')], 'care');
	}
}

function toolFacts(r: IPermissionRequest): IFacts {
	if (r.limit && r.kind !== 'protected') {
		return limitFacts(r.limit, r.tool);
	}
	const args = argsOf(r);
	const at = (p: string) => p ? absolute(p, [], r) ?? p : '';
	const path = at(str(args.path) || str(args.folder));
	const ticket = str(args.ticket_id);
	const workspace = str(args.workspace_id);
	const inWorkspace = workspace ? ` (workspace ${workspace})` : '';
	if (r.mcp) {
		return {
			effects: new Set(), programs: [], blind: false, level: r.mcp.destructive ? 'danger' : 'care',
			// (above the buttons: what the user says yes to are these values)
			places: [...(/^https?:/i.test(r.mcp.place) ? [place('Send to', r.mcp.place)] : []), ...valuesOf(r).map(v => place('With', v))],
			title: `Wants to use the tool "${r.mcp.tool}" of the MCP server "${r.mcp.server}"`,
			does: [
				r.mcp.reads ? 'The server says that this tool only reads, but "Use MCP tools" is not ticked on this card.'
					: 'The server does the work with the values below. AnyAgent cannot see what it does.',
				...r.mcp.reads ? [] : [r.mcp.destructive ? 'The server says that this tool can delete or overwrite things.' : 'The server does not say that this tool only reads, so it may change something.']
			]
		};
	}
	if (r.web) {
		return webFacts(r, r.web);
	}
	const own = (title: string, does: string, level: PlainLevel, places: IPlainPlace[]): IFacts => ({ effects: new Set(), programs: [], places, blind: false, title, does: [does], level });
	if (r.kind === 'private') {
		return own(`Wants to r${r.action.slice(1)}`, 'Only looks at memories you marked as private. Nothing is changed.', 'care', [place('Look at', `private memories in ${r.missing}`)]);
	}
	if (r.kind === 'confirm') {
		const f = commandFacts(r.details?.text ?? r.args, r);
		return { ...f, title: 'Wants to run a script that no person has read yet' };
	}
	if (READ_TOOLS.includes(r.tool)) {
		return one('look', 'Look at', [path || (r.kind === 'folder' ? r.missing : r.place?.cwd ?? '')]);
	}
	switch (r.tool) {
		case READ_SKILL_TOOL: {
			// (the folders are in Details: in a narrow chat they would push the buttons out of sight)
			const f = own(`Wants to r${r.action.slice(1)}`, `Reads the text and the files of the skill${(r.skills?.length ?? 1) > 1 ? 's' : ''}. Nothing is changed.`, 'safe', []);
			return { ...f, does: [...f.does ?? [], 'Running a script still needs "Run commands", like any other command.'] };
		}
		case 'anyagent_run_command': return commandFacts(r.command ?? str(args.command), r);
		case 'anyagent_run_component': return componentFacts(args, r);
		case 'anyagent_write_file': case 'anyagent_edit_file': return one('change', 'Change', [path]);
		case COPY_LINES_TOOL: return one('change', 'Change', (filesChangedBy(r.tool, args) ?? []).map(at));
		case 'anyagent_delete_file': return one('delete', 'Delete', [path]);
		case 'anyagent_create_ticket': {
			const files = Array.isArray(args.attachments) ? args.attachments.filter((f): f is string => typeof f === 'string') : [];
			return own(files.length ? 'Wants to make a new ticket with files from this computer' : `Wants to make a new ticket${r.kind === 'once' ? ' in another workspace' : ''}`, `Makes one new ticket${files.length ? ' and copies files into it' : ''}. Nothing else is changed.`, 'care',
				[place('Make', `ticket "${str(args.title) || 'no title'}"${inWorkspace}`), ...files.map(f => place('Look at', at(f)))]);
		}
		case 'anyagent_manage_attachments': {
			const adds = str(args.action).toLowerCase() === 'add';
			return own(adds ? 'Wants to copy a file into a ticket' : 'Wants to change the files of a ticket', adds ? 'Copies a file into a ticket.' : 'Changes the files attached to a ticket.', 'care', [place('Change', `ticket ${ticket}${inWorkspace}`), ...(adds ? [place('Look at', at(str(args.source_path)))] : [])]);
		}
		case 'anyagent_delete_ticket': return own('Wants to delete a ticket', 'Deletes a ticket.', 'danger', [place('Delete', `ticket ${ticket}${inWorkspace}`)]);
		case 'anyagent_run_ticket': case 'anyagent_execute_workflow': return own('Wants to run a ticket', 'Runs a ticket with all its steps.', 'care', [place('Run', `ticket ${ticket}${inWorkspace}`)]);
	}
	// AnyAgent's own words of the request ("Unlock the canvas of DEMO-0007 and change it")
	const words = `${r.action.charAt(0).toLowerCase()}${r.action.slice(1)}`;
	const about = ticketOfCall(args);
	const from = workspaceOfCall(args);
	if (onlyReads(r.tool)) {
		return own(`Wants to ${words}`, ONLY_LOOKS, 'safe', about ? [place('Look at', `ticket ${about}${from ? ` (workspace ${from})` : ''}`)] : from ? [place('Look at', `workspace ${from}`)] : []);
	}
	return own(`Wants to ${words}`, `${words.charAt(0).toUpperCase()}${words.slice(1)}.`, 'care', ticket ? [place('Change', `ticket ${ticket}${inWorkspace}`)] : []);
}

function coversOf(r: IPermissionRequest, facts: IFacts): string {
	const card = r.asker === 'card';
	const whom = card ? 'this AI Agent card' : 'Agent Central';
	const both = 'Agent Central and every AI Agent card';
	const revoke = 'until you take it back in Settings > Workspace Permissions';
	if (r.kind === 'protected') {
		return 'After your PIN or Touch ID you choose what to allow, where and for how long.';
	}
	if (r.kind === 'private') {
		return 'After your PIN or Touch ID you choose: only once, or for this chat.';
	}
	if (r.kind === 'wait') {
		return '"Allow access…" lets you choose, after your PIN or Touch ID, what to allow and for how long.';
	}
	if (!r.alwaysLabel) {
		if (r.limit) {
			return 'It is only for this one time. AnyAgent asks again next time.';
		}
		if (r.web && r.web.what !== 'risk' && r.web.what !== 'request') {
			return r.web.what === 'use' ? `For this ${r.asker === 'card' ? 'run' : 'chat'} only.` : 'It is only for this one time.';
		}
		return r.kind === 'confirm' ? 'It is asked again only when the script changes.' : 'AnyAgent asks every time for this.';
	}
	switch (r.kind) {
		case 'folder':
			if (r.limit || r.readOnly) {
				return `"Always allow" covers: changing files in ${requestFolders(r).join(', ')}. For ${whom}, until you set the folder to "Read only" or remove it in its settings.`;
			}
			return `"Always allow" covers: ${r.looks || r.outside ? 'looking at files in' : 'using'} ${requestFolders(r).join(', ')}. For ${whom}, until you remove the folder in its settings.`;
		case 'scope':
			return `"Always allow" covers: changing every ticket of the card's own workspace. For ${whom}, until you change it in its settings.`;
		case 'project':
			return `"Always allow" covers: changing files and running commands in ${r.project}. For ${both}, ${revoke}. Dangerous commands still ask.`;
		case 'risk': {
			const what: Partial<Record<RiskKind, string>> = {
				delete: 'deleting folders and many files', push: 'sending saved changes to the git server (git push)', reset: 'throwing away changes not saved in git', clean: 'deleting files git does not know', send: 'sending data to the internet',
				sudo: 'running as administrator', permissions: 'changing who may open files', remote: 'working on other computers', publish: 'publishing', system: 'changing this computer itself', history: 'rewriting git history', outside: 'changing things outside the project'
			};
			return `"Always allow" covers: ${(r.risks ?? []).map(k => what[k] ?? k).join(', and ')}, for work in ${r.project}. For ${both}, ${revoke}.`;
		}
		case 'permission': {
			const what: Readonly<Record<string, string>> = {
				'files.read': 'looking at files', 'files.create': 'making new files', 'files.change': 'changing files', 'files.delete': 'deleting files', 'commands.run': 'running every command', 'ssh.run': 'working on other computers (SSH)', 'web.request': 'sending data to web addresses', 'mcp.use': 'using MCP tools that only read (the others still ask)', 'web.use': 'working on web pages (paying, sending, publishing, deleting and account changes still ask every time)', 'components.run': 'running components', 'workspaces.read': 'looking at the tickets and templates of all your other workspaces'
			};
			const where = r.missing.startsWith('files.') ? ' in the folders it may use' : '';
			return `"Always allow" covers: ${what[r.missing] ?? `"${r.label ?? r.missing}"`}${where}, not only this time. For ${whom}, until you turn it off in its settings.`;
		}
	}
	if (r.skills) {
		return `"Always allow" covers: ${r.skills.length === 1 ? 'this skill' : 'each skill you choose it for'}, in every chat and every card, until you take it back in Skills.`;
	}
	if (r.mcp && !r.mcp.reads) {
		return `"Always allow this tool" covers: every call of "${r.mcp.tool}" of the MCP server "${r.mcp.server}", with any values. For ${both}. It asks again when the address or the command of the server changes.`;
	}
	return `"Always allow" covers: ${facts.places.length ? 'the same for these places' : 'the same call'}. For ${whom}.`;
}

function detailsOf(r: IPermissionRequest): IPlainDetail[] {
	const out: IPlainDetail[] = [];
	const args = argsOf(r);
	if (r.kind === 'confirm') {
		out.push({ label: 'The whole script', text: r.details?.text ?? r.args });
	} else if (r.tool === 'anyagent_run_command' && str(args.command)) {
		out.push({ label: 'The whole command', text: String(args.command) });
		if (r.place?.cwd) {
			out.push({ label: 'It runs in', text: r.place.cwd });
		}
	} else if (r.mcp) {
		out.push({ label: 'The values it sends', text: r.args });
	} else {
		out.push({ label: 'The whole call', text: `${r.tool}\n${r.args}` });
	}
	if (r.details && r.kind !== 'confirm') {
		out.push({ label: r.details.summary, text: r.details.text });
	}
	if (r.why) {
		out.push({ label: 'The AI\'s note for this step', text: r.why, part: 'why' });
	}
	if (r.sentence) {
		out.push({ label: 'More about this request', text: r.sentence, part: 'sentence' });
	}
	return out;
}

const made = new WeakMap<IPermissionRequest, IPlainRequest>();

/** The request in plain words (see the top of this file). */
export function plainRequest(r: IPermissionRequest): IPlainRequest {
	const had = made.get(r);
	if (had) {
		return had;
	}
	const f = toolFacts(r);
	const effects = ORDER.filter(e => f.effects.has(e));
	// what is only read next to a change is in the list of places, not in the sentences
	const told = effects.length > 1 ? effects.filter(e => e !== 'look') : effects;
	const isOutside = !!r.outside || r.kind === 'folder' || !!r.risks?.includes('outside');
	const outside = r.readOnly ? ' in a folder set to "Read only"' : isOutside ? ' outside this project' : '';
	let title = f.title ?? `${TITLES[told[0] ?? 'run']}${told[0] === 'look' || told[0] === 'change' || told[0] === 'delete' ? outside : ''}`;
	const files = f.places.filter(p => p.verb === 'Look at' || p.verb === 'Change' || p.verb === 'Delete');
	if (!f.title && !f.blind && files.length === 1 && /\.[A-Za-z0-9]{1,8}$/.test(files[0].text)) {
		title = title.replace(/ files\b/, ' a file');
	}
	const does = [...(f.does ?? told.map(e => sentenceOf(e, f.programs, outside)))];
	let level: PlainLevel = f.level ?? (told.some(e => DANGER.has(e)) ? 'danger' : told.every(e => e === 'look') ? 'safe' : 'care');
	let places = f.places;
	if (r.risks?.includes('programs')) {
		title = 'Wants to close programs it did not start';
		does[Math.max(0, told.indexOf('close'))] = 'Closes programs that this AI did not start. They may be yours, and what is not saved in them can be lost.';
		places = [...(r.place?.programs ?? []).map(t => place('Close', t)), ...places.filter(p => p.verb !== 'Run in')];
	}
	if (r.kind === 'protected' && r.hit) {
		const where = protectedPlaceWords(r.hit);
		title = level === 'safe' ? 'Wants to look at a protected place' : `${title}, and it uses a protected place`;
		does.push(`${r.hit.holds ? 'Something in there is protected' : 'This place is protected'}: ${where}.${r.hit.readOnly ? ' You allowed looking at it. This would change it.' : ''} Only you can allow it, after your PIN or Touch ID.`);
		places = [{ verb: level === 'safe' ? 'Look at' : 'Change', icon: 'lock', text: r.hit.path }, ...places.filter(p => p.text !== r.hit!.path)];
		level = level === 'safe' ? 'care' : level;
	} else if (r.kind === 'wait') {
		does.push('Some protected things in there are left out, unless you allow access.');
	}
	const listed = unique(places);
	const plain: IPlainRequest = {
		asks: `${r.who} asks for your permission`,
		title, does, level, places: listed, programs: f.programs,
		...(f.blind ? { unclear: listed.length ? UNCLEAR_MORE : UNCLEAR_FILES } : {}),
		covers: coversOf(r, f),
		details: detailsOf(r)
	};
	made.set(r, plain);
	return plain;
}

/** "Look at: /Users/me/a.txt" */
export function placeLine(p: IPlainPlace): string {
	return `${p.verb}: ${p.text}`;
}

/** How many places a view shows before "Show all". */
export const PLACES_IN_CARD = 5;
export const PLACES_IN_NOTE = 2;

export function showAllLabel(n: number): string {
	return `Show all ${n} places`;
}

/** A long path for a line: its start and its last two names ("/Users/me/…/reports/december.txt"). */
export function shortPlace(text: string, max = 70): string {
	if (text.length <= max) {
		return text;
	}
	const sep = /^[A-Za-z]:\\/.test(text) ? '\\' : '/';
	const parts = text.split(sep);
	if (parts.length < 5 || /^[a-z]+:\/\//i.test(text)) {
		return `${text.slice(0, Math.ceil(max * 0.5))}…${text.slice(-Math.floor(max * 0.45))}`;
	}
	const end = parts.slice(-2).join(sep);
	const tail = end.length > max * 0.7 ? parts[parts.length - 1] : end;
	let head = '';
	for (const part of parts) {
		if (head.length + part.length + tail.length + 4 > max && head.length > 1) {
			break;
		}
		head += `${part}${sep}`;
	}
	return `${head}…${sep}${tail}`;
}

/** The whole list for Copy: every place with its full path, one per line. */
export function placesText(p: Pick<IPlainRequest, 'places' | 'unclear'>): string {
	return [...p.places.map(placeLine), ...(p.unclear ? [p.unclear] : [])].join('\n');
}
