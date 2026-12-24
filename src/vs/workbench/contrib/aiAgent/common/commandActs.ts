/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * UI-210 (ANYAG-1055): what the parts of a command line really do, for the plain words of a permission request (see
 * plainRequest.ts). Decided from the command names and options the classifier (commandKind.ts) read; what is not known
 * for certain is `run`: a program that may do anything. Pure.
 */

export type CommandEffect = 'look' | 'change' | 'delete' | 'download' | 'send' | 'push' | 'publish' | 'remote' | 'close' | 'admin' | 'system' | 'rights' | 'undo' | 'history' | 'run';

export interface ICommandAct {
	readonly effect: CommandEffect;
	/** The program, for the effects that are about one ("npm test"). */
	readonly program?: string;
	/** The folder it runs in is what it works on: the cd targets before it (like ICommandPath.base). */
	readonly here?: readonly string[];
	/** The web address or computer it talks to. */
	readonly address?: string;
	/** A file whose contents are sent, as written. */
	readonly sends?: string;
	/** Its files are not known here (behind sudo, a variable, a loop). */
	readonly blind?: true;
}

const PACKAGES = new Set(['npm', 'pnpm', 'yarn', 'bun', 'cargo', 'gem', 'pip', 'pip3', 'brew', 'apt', 'apt-get', 'poetry', 'uv', 'composer', 'go']);
const INSTALLS = new Set(['install', 'i', 'ci', 'add', 'update', 'upgrade', 'get', 'sync', 'fetch']);
const WRITES = new Set(['cp', 'mv', 'mkdir', 'touch', 'ln', 'tee', 'install', 'truncate', 'sed', 'sort', 'uniq', 'xxd', 'tree', 'file', 'date', 'hostname', 'find', 'fd', 'zip', 'unzip', 'tar', 'gzip', 'gunzip', 'ditto', 'rsync']);
const GIT_UNDOES = new Set(['reset', 'restore']);
const GIT_CHANGES = new Set(['add', 'commit', 'checkout', 'switch', 'reset', 'branch', 'tag', 'stash', 'merge', 'rebase', 'cherry-pick', 'revert', 'mv', 'init', 'config', 'remote', 'notes', 'worktree', 'apply', 'am', 'reflog', 'gc', 'prune']);

/** The words of a program for people: "npm test", "python3 build.py". */
function programWords(words: readonly string[]): string {
	const t = words.slice(0, 3).join(' ').replace(/\s+/g, ' ').trim();
	return t.length > 60 ? `${t.slice(0, 57)}...` : t;
}

const isWeb = (w: string) => /^(?:https?|ftp|wss?):\/\//i.test(w);

function gitActs(args: readonly string[], kind: string, base: readonly string[]): ICommandAct[] {
	let i = 0;
	while (i < args.length && args[i].startsWith('-')) {
		if (args[i] === '-c' || args[i].startsWith('--exec-path') || args[i].startsWith('--config-env')) {
			return [{ effect: 'run', program: 'git', here: base }];
		}
		i += ['-C', '--git-dir', '--work-tree', '--namespace', '--super-prefix'].includes(args[i]) ? 2 : 1;
	}
	const sub = args[i] ?? '';
	const rest = args.slice(i + 1);
	const free = rest.filter(a => !a.startsWith('-'));
	switch (sub) {
		case 'push': return [{ effect: 'push', here: base, address: free[0] && !/^HEAD$/.test(free[0]) ? free[0] : 'origin' }];
		case 'clone': case 'fetch': case 'pull': case 'submodule': case 'ls-remote':
			return kind === 'read' && sub !== 'ls-remote' ? [{ effect: 'look', here: base }] : [{ effect: 'download', here: base, ...(free.find(isWeb) ? { address: free.find(isWeb) } : {}) }, ...(sub === 'ls-remote' ? [] : [{ effect: 'change' as const, here: base }])];
		case 'clean': return [{ effect: kind === 'read' ? 'look' : 'delete', here: base }];
		case 'filter-branch': case 'filter-repo': return [{ effect: 'history', here: base }];
	}
	if (kind === 'read') {
		return [{ effect: 'look', here: base }];
	}
	if (kind === 'high' || GIT_UNDOES.has(sub) && sub !== 'reset' || (sub === 'checkout' && (rest.includes('--') || rest.includes('.') || rest.includes('-f'))) || (sub === 'stash' && ['drop', 'clear'].includes(free[0]))) {
		return [{ effect: 'undo', here: base }];
	}
	return [{ effect: GIT_CHANGES.has(sub) ? 'change' : 'run', program: programWords(['git', sub]), here: base }];
}

function webActs(name: string, args: readonly string[], kind: string, base: readonly string[]): ICommandAct[] {
	const effect = kind === 'high' ? 'send' : 'download';
	const valued = /^(?:-[HXdFoAeubTxCm]|--(?:header|request|data(?:-\w+)?|form(?:-string)?|output|user-agent|user|upload-file|json|max-time|cookie|referer|post-data|post-file|method|body-data|body-file|output-document))$/;
	const addresses: string[] = [];
	const files: string[] = [];
	let saves = false;
	args.forEach((a, i) => {
		const before = args[i - 1] ?? '';
		if (/^-[a-zA-Z]*[oO]$/.test(a) || /^--(?:output|remote-name|output-document)/.test(a)) {
			saves = true;
		}
		if (effect === 'send') {
			const f = /^(?:-T|--upload-file)$/.test(before) ? a : /^(?:-d|--data(?:-binary|-raw|-urlencode)?|--json)$/.test(before) && a.startsWith('@') ? a.slice(1) : /^(?:-F|--form)$/.test(before) ? /=[@<]([^;]+)/.exec(a)?.[1] : /^--(?:post|body)-file=(.+)$/.exec(a)?.[1];
			if (f && f !== '-') {
				files.push(f);
			}
		}
		if (isWeb(a)) {
			addresses.push(a);
		} else if (!a.startsWith('-') && !valued.test(before) && /^[\w-]+(?:\.[\w-]+)+(?::\d+)?(?:\/|$)|^localhost/.test(a)) {
			addresses.push(a);
		}
	});
	const without: ICommandAct = { effect, program: name };
	return [
		...(addresses.length ? addresses.map((address): ICommandAct => ({ effect, address })) : [without]),
		...files.map((sends): ICommandAct => ({ effect, sends })),
		...(saves || name === 'wget' ? [{ effect: 'change' as const, here: base }] : [])
	];
}

/**
 * What one simple command does. `name`: without its folder; `kind`: the classifier's; `base`: the cd targets before it.
 * [] for a command whose real work is its inner command (that one is given on its own).
 */
export function actsOfCommand(name: string, args: readonly string[], kind: 'read' | 'change' | 'high', base: readonly string[]): ICommandAct[] {
	const free = args.filter(a => !a.startsWith('-'));
	switch (name) {
		case 'git': return gitActs(args, kind, base);
		case 'curl': case 'wget': return webActs(name, args, kind, base);
		case 'xargs': return [];
		case 'cd': case 'pushd': return [];
		case 'rm': case 'rmdir': case 'unlink': case 'shred': case 'del': case 'rd': case 'erase': case 'trash':
			return [{ effect: 'delete' }];
		case 'chmod': case 'chown': case 'chgrp': case 'icacls': case 'takeown':
			return [{ effect: 'rights' }];
		case 'kill': case 'pkill': case 'killall': case 'taskkill':
			return [{ effect: 'close' }];
		case 'ssh': case 'scp': case 'sftp': case 'ftp': case 'telnet': case 'mosh': {
			const host = free.find(a => /@/.test(a)) ?? (name === 'scp' ? free.find(a => /^[^/]+:/.test(a)) : free[0]);
			return [{ effect: 'remote', ...(host ? { address: host.replace(/:.*$/, '') } : {}) }];
		}
	}
	if (kind === 'read') {
		return [{ effect: 'look' }];
	}
	if (['dd', 'mkfs', 'fdisk', 'diskutil', 'format', 'shutdown', 'reboot', 'halt', 'poweroff', 'launchctl', 'systemctl', 'crontab'].includes(name)) {
		return [{ effect: 'system', program: programWords([name, ...args]) }];
	}
	if (name === 'rsync' && kind === 'high') {
		const host = free.find(a => /^[^/]*[^/\\]:/.test(a));
		return host ? [{ effect: 'remote', address: host.replace(/:.*$/, '') }] : [{ effect: 'delete' }];
	}
	if (name === 'find' && args.includes('-delete')) {
		return [{ effect: 'delete' }];
	}
	if ((name === 'find' && args.some(a => /^-(?:exec|ok)/.test(a))) || (name === 'fd' && args.some(a => /^(?:-x|-X|--exec)/.test(a)))) {
		return name === 'find' ? [{ effect: 'look' }] : [{ effect: 'run', program: 'fd', here: base }];
	}
	if (WRITES.has(name)) {
		return [{ effect: 'change' }];
	}
	const program = programWords([name, ...args]);
	if (kind === 'high') {
		return [{ effect: 'publish', program, here: base }];
	}
	if (PACKAGES.has(name) && INSTALLS.has(free[0] ?? (name === 'yarn' ? 'install' : ''))) {
		return [{ effect: 'download', program }, { effect: 'run', program, here: base }];
	}
	return [{ effect: 'run', program, here: base }];
}
