/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { normalize } from '../../../../../base/common/path.js';
import { classifyCommand } from '../commandKind.js';
import { buildsProgram, isTemporary } from './builtProgram.js';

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
		if ((/^(?:\.{0,2}\/|~\/|[\w@.-]+\/)[^$]+$|^[\w@.-]+\.\w{1,5}$|^\.(?:env[\w.-]*|\w+rc(?:\.\w+)?)$/.test(w) || (inQuotes && /^[\w@. -]+\/[^$]+$/.test(w))) && !/:\/\/|[\n\[\]{}<>|]/.test(w)) {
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
	// (what it loads without the ending of the file)
	for (const [, , w] of text.matchAll(/\b(?:from|import|require\()\s*\(?\s*(["'])(\.{1,2}\/[^"'\n*?$]*[^"'\n*?$/])\1/g)) {
		if (!/\.\w+$/.test(w)) {
			out.add(`${w}.*`);
		}
	}
	for (const [, from, all] of text.matchAll(/^(?!.*["'])[ \t]*(?:from[ \t]+([\w.]+)[ \t]+import\b|import[ \t]+([\w., \t]+))/gm)) {
		(from ?? all).split(',').map(n => n.trim().split(/\s/)[0].replace(/^\.+/, '')).forEach(n => n && out.add(`./${n.replaceAll('.', '/')}.py`));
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

// ----- commands that leave everything as it was -----

const LOOKS = new Set(('cd echo printf cat ls head tail grep egrep fgrep rg sed awk cut sort uniq wc tr jq diff cmp stat file find nl column test [ [[ true false sleep date which pwd'
	+ ' set export for done fi esac exit break continue read wait ps pgrep lsof cksum shasum md5 basename dirname realpath').split(' '));
/** ... but not with this: "sed -i", "find -delete", a program or a file of awk. */
const BUT_NOT = /^-(?:exec|execdir|ok|okdir|delete|fprint\w*|i|i\..*|-in-place.*)$|system\(|\bprintf?\b[^;}]*[>|]|getline/;
/** ... and these programs not with this: a file they write, or a program of its own that nobody has read. */
const NOT_WITH: Readonly<Record<string, RegExp>> = { sort: /^(?:-\w*o|--output)/, awk: /^(?:-f|--file)/, rg: /^--pre(?:=|$)/ };
/** Git writes these into its own records only. */
const RECORDS = new Set(['add', 'commit', 'push', 'fetch', 'tag', 'notes']);
/** They change the files they name, and these are compared. */
const FILE_COMMANDS = new Set(['mkdir', 'rm', 'cp', 'mv', 'touch', 'tee']);
const CHECK_SCRIPT = /(?:^|[\\/_.-])(?:tests?|specs?|checks?|e2e)[\\/_.-](?:.*\.)?(?:[cm]?[jt]s|py|sh)$/i;

/** Code in a command ("node -e", "python3 -c") that only reads files and prints: it loads nothing else, and none of the words for writing is in it. */
function onlyReads(code: string): boolean {
	const loaded = [...code.matchAll(/\brequire\(\s*(["'])([^"']+)\1\s*\)/g)].map(m => m[2]);
	const imported = [...code.matchAll(/(?:^|[;\n])\s*(?:import\s+([\w., ]+)|from\s+([\w.]+)\s+import\b)/g)].flatMap(m => (m[1] ?? m[2]).split(',')).map(n => n.trim());
	return loaded.length === [...code.matchAll(/\brequire\b/g)].length && loaded.every(n => /^(?:node:)?(?:fs|path|util)$|\.json$/.test(n)) && imported.every(n => /^(?:json|re|sys|collections|datetime|os\.path)$/.test(n))
		&& !/(?<!stdout\.)writ|append|unlink|\brm|mkdir|renam|copy|\bcp|truncat|chmod|chown|link|utimes|\b(?:fetch|eval|exec|Function|WebSocket|__import__|import|getattr)\s*\(|\bprocess\.(?!argv|env|cwd|stdout|exit)|openSync|\bopen\([^)]*,\s*(?:mode\s*=\s*)?["'][^"']*[wax+]/i.test(code);
}

/** The programs a command starts: the words of each, without what stands before it ("then", "X=1", "env"). Undefined: it is not known in full. */
function programsIn(command: string, depth = 0): readonly (readonly string[])[] | undefined {
	const out: (readonly string[])[] = [];
	let rest = command.replace(/<<-?\s*(["'])(\w+)\1([^\n]*)\n(?:[^]*?\n)?\s*\2(?=\n|$)/g, '$3');
	for (let inner = /\$\(([^()]*)\)/.exec(rest); inner; inner = /\$\(([^()]*)\)/.exec(rest)) {
		const its = depth < 4 ? programsIn(inner[1], depth + 1) : undefined;
		if (!its) {
			return undefined;
		}
		out.push(...its);
		rest = `${rest.slice(0, inner.index)}x${rest.slice(inner.index + inner[0].length)}`;
	}
	if (/`|\$\(|<<|[<>]\(/.test(rest.replace(/'[^']*'/g, ''))) {
		return undefined;
	}
	for (const segment of classifyCommand(rest).segments) {
		let words = segment.words.map(w => w.v);
		while (words.length && /^(?:do|then|else|elif|if|while|until|time|env|nice|command|[!{(]|\w+=.*)$/s.test(words[0])) {
			words = words.slice(1);
		}
		if (words.length && !/^[)}]$/.test(words[0])) {
			out.push(words);
		}
	}
	return out;
}

const asText = (words: readonly string[]) => words.join(' ');
/** The programs that ran as tests of the job. */
export const programsOfTests = (commands: Iterable<string>): ReadonlySet<string> => new Set([...commands].flatMap(c => programsIn(c) ?? []).map(asText));

/**
 * Whether a command surely left all as it was that no file of git and no named file shows: servers, databases, installed
 * packages, files git ignores. Such a command only reads, works on the records of git, builds (the same code gives the same
 * program), or is a test itself: `tests` are those of the job. One that is not known here may have changed something. (The
 * other way round, a list of what changes such a thing, let "node scripts/import.js" pass. In four real runs this one still
 * leaves out four fifths of what that list did.)
 */
export function leavesAllElse(command: string, tests: ReadonlySet<string>): boolean {
	return !!programsIn(command)?.every(words => {
		const name = words[0].split('/').pop()!;
		const args = words.slice(1);
		const text = asText(words);
		if (LOOKS.has(name)) {
			return isLook(name, args);
		}
		if (name === 'git') {
			const at = args.findIndex((a, i) => !a.startsWith('-') && !/^-[Cc]$/.test(args[i - 1] ?? ''));
			return RECORDS.has(args[at]) || (args[at] === 'reset' && !args.some(a => /^--(?:hard|merge|keep)$/.test(a))) || (args[at] === 'rm' && args.includes('--cached')) || classifyCommand(text).kind === 'read';
		}
		if (FILE_COMMANDS.has(name)) {
			return args.every(a => a.startsWith('-') || (!/[*?$]/.test(a) && (isTemporary(a) || /[^\\/]\.\w+$/.test(a))));
		}
		return tests.has(text) || buildsProgram(text) || loadsByItself(text) || (name === 'node' && args[0] === '--check') || words.slice(0, 4).some(w => CHECK_SCRIPT.test(w)) || isLook(name, args);
	});
}

/** A program that only looks at things and prints: one that is known for that, or code in the command that only reads. */
const isLook = (name: string, args: readonly string[]) => LOOKS.has(name) ? !args.some(a => BUT_NOT.test(a) || NOT_WITH[name]?.test(a))
	: /^(?:node|python3?)$/.test(name) && /^-[ecp]$/.test(args[0]) && args.length === 2 && onlyReads(args[1]);

/** AI-51: a command that surely only looks (and may keep what it prints in a file). */
export const onlyLooks = (command: string): boolean => !!programsIn(command)?.every(words => isLook(words[0].split('/').pop()!, words.slice(1)));
