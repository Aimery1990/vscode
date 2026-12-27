/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { normalize } from '../../../../../base/common/path.js';
import { classifyCommand } from '../commandKind.js';

/*
 * AI-45: what a test can see, as far as its command and the scripts it runs say it. Everything in the repository it runs in
 * counts anyway (testMemory.ts), so what matters here is what lies outside of it, and what is no file at all.
 */

/** Files whose text names other files. */
export const isScript = (path: string) => /\.(?:[cm]?[jt]s|[jt]sx|py|sh|bash|zsh|rb|php|pl|lua)$|(?:^|\/)Makefile$/i.test(path);
/** They belong to the computer, not to the work. */
const OF_THE_SYSTEM = /^\/(?:dev|usr|bin|sbin|opt|etc|System|Library|Applications|proc)(?:\/|$)/;
/** They load files nobody names in a command: which ones is not known. */
const LOADS_BY_ITSELF = /\b(?:jest|vitest|mocha|ava|tape|playwright|cypress|karma|pytest|unittest|tox|nox|rspec|phpunit|gradlew?|mvnw?|(?:node|npm|pnpm|yarn|bun|deno|go|cargo|dotnet|swift|mix|make)\s+(?:run\s+)?(?:--?)?test)\b/i;

const plain = (path: string) => normalize(path).replace(/^\/private(?=\/(?:tmp|var)\/)/, '').replace(/(?<=.)\/$/, '');

/** To the folder of before, or to the one of the user. */
const GOES_BACK = /(?:^|[\s;&|(])(?:cd(?:\s+-)?(?=\s*(?:$|[;&|)\n]))|pushd|popd)/;

/** The folders a command runs in; undefined: it does not say it in plain words. `from`: where it starts. */
export function foldersOfCommand(command: string, from: string | undefined): readonly string[] | undefined {
	const out: string[] = from === undefined ? [] : [from];
	if (GOES_BACK.test(command)) {
		return undefined;
	}
	for (const { path } of classifyCommand(command).paths.filter(p => p.role === 'cd')) {
		if (/[$`*?~]|^-$/.test(path) || (!path.startsWith('/') && !out.length)) {
			return undefined;
		}
		out.push(plain(path.startsWith('/') ? path : `${out[out.length - 1]}/${path}`));
	}
	// (one that goes to its folder first does nothing in the other one)
	return out.length ? [...new Set(from !== undefined && out.length > 1 && /^\s*cd\s/.test(command) ? out.slice(1) : out)] : undefined;
}

/** The scripts of package.json a command starts by name. */
export const scriptsStarted = (command: string) => [...command.matchAll(/\b(?:npm|pnpm|yarn|bun)\s+(?:(?:run|run-script)\s+)?(?:--?[\w-]+\s+)*([\w:.-]+)/g)].map(m => m[1]);

/** Names in a command that may be a file or a folder ("*" and "?" stay). */
export function namesInCommand(command: string): string[] {
	const out = new Set<string>();
	const take = (word: string, inQuotes = false) => {
		const w = word.replace(/^[\w-]+=(?=[./~])/, '').replace(/[,:;]+$/, '');
		if ((/^(?:\.{0,2}\/|~\/|[\w@.-]+\/)[^$]+$|^[\w@.-]+\.\w{1,5}$/.test(w) || (inQuotes && /^[\w@. -]+\/[^$]+$/.test(w))) && !/:\/\/|[\n\[\]{}<>|]/.test(w)) {
			out.add(w);
		}
	};
	for (const [, double, single, bare] of command.matchAll(/"([^"\n]*)"|'([^'\n]*)'|((?:[^\s"'`;|&()<>\\]|\\.)+)/g)) {
		const quoted = double ?? single;
		if (quoted !== undefined) {
			take(quoted, true);
		}
		(quoted ?? bare).split(/[\s"'`;|&()<>]+/).forEach(w => take(w));
	}
	return [...out];
}

/** Names in the text of a script: whole paths, and what is seen from the folder of the script. */
export function namesInScript(text: string): string[] {
	const out = new Set<string>();
	const isPath = (w: string) => /^(?:\/[^/]|\.{1,2}\/|~\/)/.test(w) && !/[*?$\[\]{}<>|\n]/.test(w) && w.length < 300;
	for (const [, , quoted] of text.matchAll(/(["'`])((?:(?!\1)[^\n\\]){2,300})\1/g)) {
		const w = quoted.replace(/^file:\/\//, '');
		if (isPath(w)) {
			out.add(w);
		}
	}
	for (const [w] of text.matchAll(/(?<![\w.:/~$})*\\-])(?:\.{1,2}|~)?\/[\w@+][\w.@+-]*(?:\/[\w.@+-]+)+/g)) {
		out.add(w);
	}
	return [...out];
}

/** The whole path of a name; undefined: nobody can say it, or it belongs to the system. `home`: the folder "~" stands for. */
export function wholePath(name: string, folder: string, home: string | undefined): string | undefined {
	const path = name.startsWith('~/') ? home && `${home}${name.slice(1)}` : name.startsWith('/') ? name : `${folder}/${name}`;
	const whole = path && plain(path);
	return !whole || OF_THE_SYSTEM.test(whole) || whole === '/' ? undefined : whole;
}

export const loadsByItself = (text: string) => LOADS_BY_ITSELF.test(text);
/** It asks git, or a program that does (gh): what is committed, what the branch is called. */
export const asksGit = (text: string) => /(?:^|[\s;&|(`"'$])(?:git|gh|hg|svn)(?=$|[\s"'`])/m.test(text);

/**
 * What a command changes that no file shows, or that git does not show: programs that run (a server, a container), a
 * database, installed packages, something sent to a server. (No such list is complete. A command that is not in it and
 * changes such a thing is as before a change of a file nobody sees: the test runs again the next time a file changes.)
 */
const NO_FILE = /(?:^|[\s;&|(`"'])(?:kill|pkill|killall|nohup|docker(?:-compose)?|podman|kubectl|launchctl|systemctl|service|supervisorctl|pm2|forever|redis-cli|psql|pg_ctl|mysql(?:admin)?|mariadb|mongo(?:sh)?|sqlite3|createdb|dropdb|prisma|knex|sequelize|typeorm|alembic|flyway|liquibase|defaults|crontab|ssh|scp|rsync)(?=$|[\s;&|)"'])|\b(?:npm|pnpm|yarn|bun|pip3?|pipx|uv|poetry|conda|brew|gem|bundle|composer|cargo|go|apt(?:-get)?)\s+(?:i|install|ci|add|remove|rm|uninstall|update|upgrade|sync|link|unlink|rebuild|get|prune|tap)\b|\bcurl\b[^\n;|&]*\s(?:-X(?!\s*GET)|--request(?!\s+GET)|-d\b|--data|-F\b|--form|-T\b)|\b(?:migrate|db:\w+|seed)\b|[^&>|]&\s*(?:$|\n|[a-z(])/i;
export const changesNoFile = (command: string) => NO_FILE.test(command.replace(/\d?>&\d|&>/g, ''));
