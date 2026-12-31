/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../base/common/event.js';
import { createDecorator } from '../../instantiation/common/instantiation.js';

/*
 * CI-210 (ANYAG-1302): Skills: folders with a SKILL.md (agentskills.io) from a public GitHub repository or a folder of
 * this computer. The shared process downloads and stores them; nothing of a skill is ever run by adding it.
 */

export const ISkillsNodeService = createDecorator<ISkillsNodeService>('anyagentSkillsNodeService');
export const SKILLS_CHANNEL = 'anyagentSkills';

/** The folder in the AnyAgent folder that holds one folder per skill, and the list of them. */
export const SKILLS_FOLDER = 'skills';
export const SKILLS_LIST_FILE = 'skills.json';

export const SKILL_LIMITS = {
	/** Bytes of one download. */
	download: 200 * 1024 * 1024,
	/** Bytes of all skills of one download, unpacked. */
	unpacked: 300 * 1024 * 1024,
	/** Of one skill. */
	skillBytes: 50 * 1024 * 1024,
	skillFiles: 2000,
	/** Bytes of a SKILL.md. */
	skillText: 1024 * 1024
} as const;

/** What the user gave: where to look for skills. */
export type SkillAddress =
	| { readonly kind: 'github'; readonly owner: string; readonly repo: string; /** `<branch, tag or commit>[/<folder>]`, not split yet: a branch can hold slashes. */ readonly tree?: string; /** A folder of the main branch. */ readonly folder?: string; /** Only the skill of this name. */ readonly skill?: string }
	| { readonly kind: 'folder'; readonly path: string };

/** Where an installed skill came from. */
export type SkillSource =
	| { readonly kind: 'github'; readonly owner: string; readonly repo: string; /** The branch or tag; undefined: a fixed commit. */ readonly ref?: string; readonly commit: string; /** Its folder in the repository; '' is the repository itself. */ readonly path: string }
	| { readonly kind: 'folder'; readonly path: string };

export interface ISkillFile {
	/** Relative to the skill's folder, with '/'. */
	readonly path: string;
	readonly size: number;
	readonly script?: boolean;
}

/** One skill of a download, not installed yet. */
export interface IFoundSkill {
	/** Its folder in the download, with '/'; '' is the whole of it. */
	readonly path: string;
	/** The full path of the downloaded copy. */
	readonly folder: string;
	/** Its SKILL.md. */
	readonly text: string;
	/** Its `agents/openai.yaml`. */
	readonly openai?: string;
	/** The beginning of its own licence file. */
	readonly license?: string;
	readonly files: readonly ISkillFile[];
	readonly source: SkillSource;
}

export interface ISkillsFound {
	/** The name of the download, for `install` and `drop`. */
	readonly stage: string;
	readonly skills: readonly IFoundSkill[];
	/** What was left out, in words for the user. */
	readonly leftOut: readonly string[];
	/** The beginning of the licence file of the repository. */
	readonly license?: string;
}

/** What AnyAgent keeps about an installed skill (skills.json). */
export interface ISkillRecord {
	/** The name of its folder. */
	readonly id: string;
	readonly name: string;
	/** What the user reads, when it is not the name. */
	readonly title?: string;
	readonly description: string;
	readonly license?: string;
	readonly source: SkillSource;
	/** ISO time. */
	readonly addedAt: string;
	readonly files: number;
	readonly scripts: number;
	/** What AnyAgent does not do of it, in words for the user. */
	readonly notes?: readonly string[];
	readonly compatibility?: string;
	readonly metadata?: Readonly<Record<string, string>>;
	/** Where the user allowed the AI to read it. Only on this computer, never in a ticket or a template; gone with the skill. */
	readonly allowed?: { readonly always?: boolean; /** Chats and cards (`ISkillPlace.key`). */ readonly places?: readonly string[] };
}

/** One change of `ISkillRecord.allowed`. */
export interface ISkillAllowance {
	readonly id: string;
	/** The chat or the card; undefined: everywhere. */
	readonly place?: string;
	/** False without a place: nothing is allowed any more. */
	readonly allow: boolean;
}

export function isSkillAllowed(record: Pick<ISkillRecord, 'allowed'>, place: string | undefined): boolean {
	return !!record.allowed?.always || (!!place && !!record.allowed?.places?.includes(place));
}

export interface ISkillPick {
	/** `path` of the found skill. */
	readonly path: string;
	readonly record: Omit<ISkillRecord, 'id' | 'source' | 'addedAt' | 'files' | 'scripts' | 'allowed'>;
	/** The installed skill it takes the place of. */
	readonly replaces?: string;
}

export interface ISkillFileChange {
	readonly path: string;
	readonly change: 'added' | 'changed' | 'removed';
}

export interface ISkillsNodeService {
	readonly _serviceBrand: undefined;
	/** The installed skills changed (from any window). */
	readonly onDidChange: Event<void>;
	/** The installed skills by name. One whose folder is gone is not in it. */
	list(root: string): Promise<ISkillRecord[]>;
	/** Downloads (or copies) what is at an address into a folder of its own and finds its skills. Rejects with a sentence for the user. */
	look(root: string, address: SkillAddress): Promise<ISkillsFound>;
	/** The commit a branch or tag stands at now. */
	commitOf(owner: string, repo: string, ref: string): Promise<string>;
	/** Installs skills of a download. */
	install(root: string, stage: string, picks: readonly ISkillPick[]): Promise<ISkillRecord[]>;
	/** What is different between an installed skill and a found one. */
	changes(root: string, id: string, folder: string): Promise<ISkillFileChange[]>;
	/** The files of an installed skill. */
	files(root: string, id: string): Promise<ISkillFile[]>;
	/** Deletes a download that is no longer needed. */
	drop(root: string, stage: string): Promise<void>;
	remove(root: string, id: string): Promise<void>;
	/** Stores what the user allowed, or took back. */
	allow(root: string, changes: readonly ISkillAllowance[]): Promise<void>;
}

const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const REPO = /^[A-Za-z0-9._-]{1,100}$/;

/**
 * Reads what the user typed: an address of a repository or of a folder in it, `owner/repo`, a pasted
 * `npx skills add ...` (only its address is taken) or a folder of this computer. A string: what is wrong, for the user.
 */
export function parseSkillAddress(typed: string, home?: string): SkillAddress | string {
	const text = typed.trim();
	if (!text) {
		return 'Type an address first.';
	}
	const command = /^(?:\$\s*)?(?:npx|bunx|pnpm\s+dlx|yarn\s+dlx)\s+(?:-y\s+|--yes\s+)?skills(?:@\S+)?\s+(?:add|a|install|i)\s+(.+)$/i.exec(text);
	if (command) {
		const words = command[1].split(/\s+/).map(w => w.replace(/^(['"])(.*)\1$/, '$2'));
		let skill: string | undefined;
		let address: string | undefined;
		for (let i = 0; i < words.length; i++) {
			const option = /^(?:--skill|-s)(?:=(.+))?$/.exec(words[i]);
			if (option) {
				skill ??= option[1] ?? words[++i];
			} else if (/^(?:--agent|-a)$/.test(words[i])) {
				i++;
			} else if (!words[i].startsWith('-')) {
				address ??= words[i];
			}
		}
		const found = address ? parseSkillAddress(address, home) : 'There is no address in this command.';
		return typeof found === 'string' || found.kind === 'folder' || !skill || skill === '*' ? found : { ...found, skill };
	}
	if (/^(?:\/|~(?:\/|$)|[A-Za-z]:[\\/]|file:\/\/)/.test(text)) {
		const path = text.replace(/^file:\/\//, '');
		return path.startsWith('~') && !home ? 'The home folder of this computer is not known here.' : { kind: 'folder', path: path.replace(/^~(?=\/|$)/, home ?? '~').replace(/(.)[\\/]+$/, '$1') };
	}
	const url = /^(?:https?:\/\/)?(?:www\.)?(github\.com|skills\.sh)\/(.+)$/i.exec(text.replace(/^git@github\.com:/i, 'https://github.com/'));
	if (!url && /^[a-z][a-z0-9+.-]*:|@.*:/i.test(text)) {
		return 'Only public repositories on github.com can be added.';
	}
	const parts = (url ? url[2] : text).replace(/[?#].*$/, '').split('/').filter(Boolean).map(decode);
	const [owner, last, kind, ...rest] = parts;
	const at = /^([^@]+)@(.+)$/.exec(last ?? '');
	const repo = (at?.[1] ?? last ?? '').replace(/\.git$/i, '');
	if (!owner || !OWNER.test(owner) || !REPO.test(repo) || /^\.+$/.test(repo)) {
		return 'This is not an address of a skill. Use the address of a GitHub repository, owner/repo, or a folder on this computer.';
	}
	if (url?.[1].toLowerCase() === 'skills.sh') {
		return { kind: 'github', owner, repo, ...(kind ? { skill: kind } : {}) };
	}
	if (kind === 'tree' || kind === 'blob') {
		// (the address of the SKILL.md itself: its folder)
		const tree = kind === 'blob' ? rest.slice(0, -1) : rest;
		return tree.length ? { kind: 'github', owner, repo, tree: tree.join('/') } : { kind: 'github', owner, repo };
	}
	return { kind: 'github', owner, repo, ...(kind ? { folder: [kind, ...rest].join('/') } : {}), ...(at ? { skill: at[2] } : {}) };
}

function decode(part: string): string {
	try {
		return decodeURIComponent(part);
	} catch {
		return part;
	}
}

/** `github.com/owner/repo/folder`, or the path of a folder of this computer. */
export function skillSourceText(source: SkillSource): string {
	return source.kind === 'folder' ? source.path : ['github.com', source.owner, source.repo, ...(source.path ? [source.path] : [])].join('/');
}

/** Whether two sources are the same skill (of any version). */
export function isSameSkillSource(a: SkillSource, b: SkillSource): boolean {
	return a.kind === b.kind && (a.kind === 'folder' ? a.path === skillSourceText(b) : skillSourceText(a).toLowerCase() === skillSourceText(b).toLowerCase());
}

/** The version of a skill in a few characters. */
export function skillVersionText(source: SkillSource, addedAt: string): string {
	return source.kind === 'github' ? source.commit.slice(0, 7) : `copied ${addedAt.slice(0, 10)}`;
}

/** A name as a folder name. */
export function skillFolderName(name: string): string {
	return name.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 64) || 'skill';
}

/** The folder name of a new skill: its name; with the author, then the repository, then a number when that is taken. */
export function newSkillId(name: string, source: SkillSource, taken: (id: string) => boolean): string {
	const base = skillFolderName(name);
	const tries = source.kind === 'github' ? [base, `${base}-${skillFolderName(source.owner)}`, `${base}-${skillFolderName(source.owner)}-${skillFolderName(source.repo)}`] : [base, `${base}-local`];
	let id = tries.find(t => !taken(t));
	for (let n = 2; !id; n++) {
		id = taken(`${tries[tries.length - 1]}-${n}`) ? undefined : `${tries[tries.length - 1]}-${n}`;
	}
	return id;
}

const SCRIPT = /\.(?:py|sh|bash|zsh|js|mjs|cjs|ts|mts|rb|pl|ps1|bat|cmd|php|lua|r)$/i;
export function isSkillScript(path: string, executable: boolean): boolean {
	return SCRIPT.test(path) || (executable && !/\.(?:md|txt|json|ya?ml|png|jpe?g|svg|pdf|html?)$/i.test(path));
}

/** Whether a path of a download stays in its folder on every system. */
export function isSafeSkillPath(path: string): boolean {
	return !!path && !/[\\\0]|^[A-Za-z]:/.test(path) && !path.startsWith('/') && path.split('/').every(s => !!s && s !== '.' && s !== '..');
}
