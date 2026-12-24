/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { IRunningProgram } from '../../../../platform/git/common/localGitService.js';
import { classifyCommand, ICommandSegment } from './commandKind.js';

/*
 * CI-265 (ANYAG-1046): programs are closed by their number, never by a name: a pattern such as "Any Agent Helper" also hits
 * the user's own programs, and a new match can start between a check and the command. So:
 * 1. pkill, killall, taskkill /IM, `ps | grep | xargs kill`, `kill $(pgrep ...)` ... are never run as written. What they match
 *    is worked out here, AnyAgent closes the ones this run started, by number, and the rest of the line runs without them.
 * 2. `kill <pid>` runs as it is for programs of this run; for others the user is asked; for AnyAgent itself never.
 * 3. What cannot be worked out is not run; the agent is told to use numbers.
 *
 * This file reads the line: kill, pkill, killall, taskkill, fuser -k, kill-port and
 * osascript "quit", also in longer lines, behind sudo / xargs / sh -c, in loops, with a pid from a variable of the line or
 * from $(...). The line is only read here; what `$(pgrep ...)` or `ps | grep | awk` print is asked by the caller, when that
 * part is read only (`lister`). Pure.
 * Not seen: what a program closes in its own code, make / other build files, an alias of the user's shell. Shell scripts and
 * package.json scripts the line runs are looked into by the caller (scriptsOf, closesByName).
 */

export type KillPlatform = 'mac' | 'linux' | 'windows';

export type KillTarget =
	| { readonly how: 'pids'; readonly pids: readonly number[] }
	| { readonly how: 'group'; readonly pgid: number }
	| { readonly how: 'match'; readonly test: (p: IRunningProgram) => boolean }
	/** A read-only command whose output are the pids. */
	| { readonly how: 'lister'; readonly script: string }
	/** Everything this user may close, or the program above the command: AnyAgent. */
	| { readonly how: 'anyagent' }
	| { readonly how: 'unknown' };

export interface IKill {
	/** The part of the line ("pkill -f server", "ps aux | grep x | xargs kill"). */
	readonly text: string;
	readonly target: KillTarget;
	/** "SIGTERM"; '': one that is not known here. */
	readonly signal: string;
	/**
	 * AnyAgent can do this part itself before the rest of the line runs: a plain part of the line, and nothing before it
	 * starts or builds anything.
	 */
	readonly first: boolean;
}

const UNKNOWN: KillTarget = { how: 'unknown' };
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish']);
const INTERPRETERS = /^(?:node|python[\d.]*|perl|ruby|php|deno|bun|powershell|pwsh)$/;
const RESERVED = new Set(['{', '}', '!', 'time', 'then', 'do', 'else', 'elif', 'if', 'while', 'until', 'done', 'fi']);
const KILLER_IN_CODE = /\b(?:pkill|killall|taskkill|Stop-Process)\b/i;
const KILL_WORD = /\b(?:kill|pkill|killall|taskkill|fuser|kill-port)\b/;
const MAX_DEPTH = 5;
/** Programs that only list, in a part that is run early to see the pids. */
const LISTERS = new Set(['pgrep', 'pidof', 'netstat', 'ss', 'jobs']);

type Word = ICommandSegment['words'][number];

/** A value of a variable or an argument. own: something this very line starts (`$!`, `%1`, `$$`). */
type Value = { readonly own?: true; readonly text?: string; readonly script?: string; readonly parent?: true } | undefined;

interface IScope {
	readonly platform: KillPlatform;
	readonly vars: Map<string, Value[]>;
	readonly kills: IKill[];
	/** The whole line. */
	readonly line: string;
	/** Inside $(...), sh -c, trap, a loop ...: such a part cannot be done apart. */
	nested: boolean;
	/** Something before this part starts or builds something. */
	busy: boolean;
}

const base = (name: string) => name.replace(/^.*[\\/]/, '').replace(/\.exe$/i, '');

/** The texts of $(...) and `...` in a word. */
function substitutions(v: string): string[] {
	const out: string[] = [];
	for (let i = 0; i < v.length; i++) {
		if (v[i] === '$' && v[i + 1] === '(' && v[i + 2] !== '(' || (v[i] === '<' && v[i + 1] === '(')) {
			let depth = 1;
			let j = i + 2;
			for (; j < v.length && depth; j++) {
				depth += v[j] === '(' ? 1 : v[j] === ')' ? -1 : 0;
			}
			out.push(v.slice(i + 2, j - 1));
			i = j - 1;
		} else if (v[i] === '`') {
			const end = v.indexOf('`', i + 1);
			if (end < 0) {
				break;
			}
			out.push(v.slice(i + 1, end));
			i = end;
		}
	}
	return out;
}

/** The value of a word: a text, a substitution, or a variable of the line. */
function valuesOf(v: string, scope: IScope): Value[] {
	if (v === '$!' || v === '$$' || v === '${!}' || /^%(?:\d+|[%+-])?$/.test(v)) {
		return [{ own: true }];
	}
	if (v === '$PPID' || v === '${PPID}') {
		return [{ parent: true }];
	}
	const name = /^\$(?:([A-Za-z_]\w*)|\{([A-Za-z_]\w*)\})$/.exec(v);
	if (name) {
		return scope.vars.get(name[1] ?? name[2]) ?? [undefined];
	}
	const subs = substitutions(v);
	if (subs.length === 1 && (v === `$(${subs[0]})` || v === `\`${subs[0]}\``)) {
		return [{ script: subs[0] }];
	}
	const text = withLiterals(v, scope);
	return [/[$`]/.test(text) ? undefined : { text }];
}

/** `$NAME` replaced where the line sets it to one plain text. */
function withLiterals(text: string, scope: IScope): string {
	return text.replace(/\$(?:([A-Za-z_]\w*)|\{([A-Za-z_]\w*)\})/g, (all, a, b) => {
		const values = scope.vars.get(a ?? b);
		const v = values?.length === 1 ? values[0] : undefined;
		return v?.text ?? all;
	});
}

/** The command to run early for its pids, when it only reads; else undefined. */
function readOnlyLister(script: string, scope: IScope, folder: string): string | undefined {
	const text = withLiterals(script, scope).trim();
	const windows = scope.platform === 'windows';
	const cls = classifyCommand(text, windows);
	let plain = text;
	for (const s of [...cls.segments].reverse()) {
		const words = s.words;
		const name = base(s.name);
		const awk = /^[gm]?awk$/.test(name) && !words.some(w => /^(?:-f|--file|-i|-E)/.test(w.v) || (w.quoted && /[|>]|system|getline|close|ENVIRON/.test(w.v)));
		if (awk || LISTERS.has(name)) {
			plain = `${plain.slice(0, words[0].s)}${awk ? 'cat' : 'true'}${plain.slice(words[words.length - 1].e)}`;
		} else if (words.some(w => w.dyn && /[$`]/.test(w.v))) {
			return undefined;
		}
		if (LISTERS.has(name) && words.some(w => w.dyn && /[$`]/.test(w.v))) {
			return undefined;
		}
	}
	return cls.segments.length && classifyCommand(plain, windows).kind === 'read' ? `${folder}${text}` : undefined;
}

function targetsOf(values: readonly Value[], group: boolean, scope: IScope, folder: string): KillTarget[] {
	return values.flatMap((v): KillTarget[] => {
		if (!v) {
			return [UNKNOWN];
		}
		if (v.own) {
			return [];
		}
		if (v.parent) {
			return [{ how: 'anyagent' }];
		}
		if (v.script !== undefined) {
			const script = readOnlyLister(v.script, scope, folder);
			return [script && !group ? { how: 'lister', script } : UNKNOWN];
		}
		// (an unquoted variable or $(...) can hold several)
		return (v.text ?? '').trim().split(/\s+/).filter(Boolean).flatMap((t): KillTarget[] => {
			const n = /^(-?)(\d+)$/.exec(t);
			if (!n) {
				return [UNKNOWN];
			}
			const isGroup = group || !!n[1];
			const pid = Number(n[2]);
			// 0: the command's own group; -1: everything
			return pid === 0 ? [] : isGroup && pid === 1 ? [{ how: 'anyagent' }] : isGroup ? [{ how: 'group', pgid: pid }] : [{ how: 'pids', pids: [pid] }];
		});
	});
}

/** An extended regular expression of pkill / pgrep. */
function toRegExp(pattern: string, ignoreCase: boolean, exact: boolean): RegExp | undefined {
	const classes: Readonly<Record<string, string>> = { alpha: 'A-Za-z', digit: '0-9', alnum: 'A-Za-z0-9', space: '\\s', upper: 'A-Z', lower: 'a-z', punct: '!-\\/:-@\\[-`{-~', blank: ' \\t', xdigit: '0-9A-Fa-f' };
	try {
		const p = pattern.replace(/\[:(\w+):\]/g, (all, name) => classes[name] ?? all);
		return new RegExp(exact ? `^(?:${p})$` : p, ignoreCase ? 'i' : '');
	} catch {
		return undefined;
	}
}

/** The names a program is known by (the system cuts them at 15 or 16 characters). */
function namesOf(p: IRunningProgram): string[] {
	const first = /^(\S+)/.exec(p.command)?.[1] ?? '';
	return [...new Set([p.name, p.name.slice(0, 15), p.name.slice(0, 16), base(first)])].filter(Boolean);
}

/** A part the shell replaces (a `$` at the end of a pattern is not one). */
const isComputed = (t: string) => /\$[\w{(@*#?!$-]|`/.test(t);
const isSignal = (v: string) => /^-(?:\d+|(?:SIG)?[A-Z][A-Z0-9]+)$/.test(v);
const SHOWS_ONLY = 'shows only';

const PKILL_LONG: Readonly<Record<string, string>> = { full: 'f', exact: 'x', 'ignore-case': 'i', inverse: 'v', signal: 's', parent: 'P', pidfile: 'F', euid: 'u', uid: 'U', pgroup: 'g', terminal: 't', group: 'G', newest: 'n', oldest: 'o', echo: 'e', count: 'c' };

function pkillTargets(args: readonly Word[], scope: IScope, folder: string): KillTarget[] {
	const patterns: string[] = [];
	const only: ((p: IRunningProgram) => boolean)[] = [];
	let full = false, exact = false, ignoreCase = false, own = false, restricted = false;
	const valued = 'FGPUdgstuO';
	for (let i = 0; i < args.length; i++) {
		const v = args[i].v;
		if (v === '--') {
			patterns.push(...args.slice(i + 1).map(a => a.v));
			break;
		}
		if (!v.startsWith('-') || v === '-') {
			patterns.push(v);
			continue;
		}
		if (i === 0 && isSignal(v)) {
			if (/^-0+$/.test(v)) {
				return []; // only asks whether it runs
			}
			continue;
		}
		const long = /^--([a-z-]+)(?:=(.*))?$/.exec(v);
		let letters = v.slice(1);
		if (long) {
			const short = PKILL_LONG[long[1]];
			if (!short) {
				return [UNKNOWN];
			}
			letters = short + (long[2] ?? '');
		} else if (isSignal(v) && !/^-[A-Z]\d/.test(v)) {
			continue;
		}
		for (let k = 0; k < letters.length; k++) {
			const c = letters[k];
			if (valued.includes(c)) {
				const value = letters.slice(k + 1) || (args[++i]?.v ?? '');
				if (c === 's' && /^(?:SIG)?0$|^0$/.test(value)) {
					return [];
				}
				if (c === 'F') {
					const script = readOnlyLister(`cat ${value}`, scope, folder);
					return [script ? { how: 'lister', script } : UNKNOWN];
				}
				if (c === 'P' || c === 'g') {
					const values = value.split(',').flatMap(x => valuesOf(x, scope));
					if (values.every(x => x?.own || /^\d+$/.test(x?.text ?? ''))) {
						const ids = values.flatMap(x => x?.text !== undefined && x.text !== '0' ? [Number(x.text)] : []);
						own ||= !ids.length;
						only.push(p => ids.includes(c === 'P' ? p.ppid : p.pgid));
					} else {
						return [UNKNOWN];
					}
				}
				restricted ||= 'GUtuPg'.includes(c);
				break;
			}
			full ||= c === 'f';
			exact ||= c === 'x';
			ignoreCase ||= c === 'i' || c === 'I';
			if (c === 'v') {
				return [UNKNOWN];
			}
		}
	}
	if (own) {
		return []; // the children (or the group) of the command's own shell
	}
	const texts = patterns.map(p => withLiterals(p, scope));
	if (texts.some((t, i) => isComputed(t) && args.some(a => a.v === patterns[i] && a.dyn))) {
		return [UNKNOWN];
	}
	const tests = texts.map(t => toRegExp(t, ignoreCase, exact));
	if (tests.some(t => !t)) {
		return [UNKNOWN];
	}
	if (!tests.length) {
		return only.length ? [{ how: 'match', test: p => only.every(o => o(p)) }] : restricted ? [{ how: 'anyagent' }] : [];
	}
	// (other limits, a user or a terminal, are left out: it may name more than it hits, never less)
	return [{ how: 'match', test: p => only.every(o => o(p)) && tests.some(t => (full ? t!.test(p.command) : false) || namesOf(p).some(n => t!.test(n))) }];
}

function killallTargets(args: readonly Word[], scope: IScope): KillTarget[] | typeof SHOWS_ONLY {
	const mac = scope.platform === 'mac';
	const names: string[] = [];
	let regex = false, ignoreCase = false, ofUser = false;
	for (let i = 0; i < args.length; i++) {
		const v = args[i].v;
		if (v === '--' || !v.startsWith('-')) {
			if (v !== '--') {
				names.push(v);
			}
		} else if (/^(?:-l|--list|-help|--help|-V|--version|-0)$/.test(v) || (mac && v === '-s')) {
			return SHOWS_ONLY;
		} else if (v === '-u' || v === '--user' || v === '-t') {
			ofUser = true;
			i++;
		} else if (v === '-c' && mac) {
			names.push(args[++i]?.v ?? '');
		} else if (/^(?:-s|--signal|-o|-y|--older-than|--younger-than|-Z|-n|--ns)$/.test(v)) {
			if (/^(?:-s|--signal)$/.test(v) && args[i + 1]?.v === '0') {
				return SHOWS_ONLY;
			}
			i++;
		} else if (!isSignal(v)) {
			regex ||= v === '-m' && mac || v === '-r' || v === '--regexp';
			ignoreCase ||= v === '-I' && !mac || v === '--ignore-case';
		}
	}
	const texts = names.map(n => withLiterals(n, scope));
	if (texts.some((t, i) => isComputed(t) && args.some(a => a.v === names[i] && a.dyn))) {
		return [UNKNOWN];
	}
	if (!texts.length) {
		return ofUser ? [{ how: 'anyagent' }] : [];
	}
	const tests = regex ? texts.map(t => toRegExp(t, ignoreCase, false)) : [];
	if (tests.some(t => !t)) {
		return [UNKNOWN];
	}
	const same = (a: string, b: string) => ignoreCase ? a.toLowerCase() === b.toLowerCase() : a === b;
	return [{ how: 'match', test: p => namesOf(p).some(n => regex ? tests.some(t => t!.test(n)) : texts.some(t => same(n, base(t)) || same(n, base(t).slice(0, 15)))) }];
}

function killTargets(args: readonly Word[], scope: IScope, folder: string, fromPipe?: string): KillTarget[] {
	let i = 0;
	const first = args[0]?.v ?? '';
	if (/^(?:-l|-L|--list|--table)/.test(first)) {
		return [];
	}
	let signal: string | undefined;
	if (/^(?:-s|-n|--signal)$/.test(first)) {
		signal = args[1]?.v;
		i = 2;
	} else if (isSignal(first) || first.startsWith('--signal=')) {
		signal = first.replace(/^-(?:-signal=)?/, '');
		i = 1;
	}
	if (signal && /^(?:SIG)?0+$/.test(signal)) {
		return []; // only asks whether it runs
	}
	const out: KillTarget[] = [];
	for (const w of args.slice(i)) {
		if (w.v === '--') {
			continue;
		}
		if (fromPipe !== undefined && /^\{\}$|^%$/.test(w.v)) {
			continue;
		}
		const group = /^-(?=[$`])/.test(w.v);
		out.push(...targetsOf(valuesOf(group ? w.v.slice(1) : w.v, scope), group, scope, folder));
	}
	if (fromPipe !== undefined) {
		const script = readOnlyLister(fromPipe, scope, folder);
		out.push(script ? { how: 'lister', script } : UNKNOWN);
	}
	return out;
}

function taskkillTargets(args: readonly Word[]): KillTarget[] {
	const out: KillTarget[] = [];
	for (let i = 0; i < args.length; i++) {
		const option = args[i].v.toLowerCase().replace(/^\/+|^-/, '');
		if (option === 'pid' || option === 'im') {
			const value = args[++i]?.v ?? '';
			if (option === 'pid') {
				out.push(/^\d+$/.test(value) ? { how: 'pids', pids: [Number(value)] } : UNKNOWN);
			} else if (/[%]/.test(value)) {
				out.push(UNKNOWN);
			} else {
				const test = new RegExp(`^${value.replace(/\.exe$/i, '').replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`, 'i');
				out.push({ how: 'match', test: p => test.test(p.name.replace(/\.exe$/i, '')) });
			}
		} else if (option === 'fi') {
			out.push(UNKNOWN);
			i++;
		}
	}
	return out;
}

/** Programs that only run another command, with their options that take a value. */
const WRAPPERS: Readonly<Record<string, readonly string[]>> = {
	sudo: ['-u', '-g', '-p', '-C', '-h', '-U'], doas: ['-u', '-C'], env: ['-u', '-C', '-S', '--unset', '--chdir'], command: [], builtin: [], exec: ['-a'], nohup: [], nice: ['-n'],
	timeout: ['-s', '-k', '--signal', '--kill-after'], gtimeout: ['-s', '-k', '--signal', '--kill-after'], caffeinate: ['-t', '-w'], setsid: [], stdbuf: ['-i', '-o', '-e'], arch: []
};

/** Takes away what only runs another command (sudo, env, nohup, timeout ...). */
function unwrap(words: readonly Word[]): readonly Word[] {
	for (let n = 0; n < 12 && words.length; n++) {
		const v = words[0].v;
		if ((RESERVED.has(v) && !words[0].quoted) || (/^[A-Za-z_]\w*\+?=/.test(v) && words.length > 1)) {
			words = words.slice(1);
			continue;
		}
		const name = base(v);
		const values: readonly string[] | undefined = WRAPPERS[name];
		if (!values) {
			return words;
		}
		let i = 1;
		while (i < words.length && words[i].v.startsWith('-') && words[i].v !== '--') {
			i += values.includes(words[i].v) ? 2 : 1;
		}
		if (words[i]?.v === '--') {
			i++;
		}
		words = words.slice(/timeout$/.test(name) ? i + 1 : i);
	}
	return words;
}

const SIGNALS: Readonly<Record<string, string>> = { 1: 'HUP', 2: 'INT', 3: 'QUIT', 6: 'ABRT', 9: 'KILL', 15: 'TERM' };

function signalOf(args: readonly Word[]): string {
	for (let i = 0; i < args.length; i++) {
		const v = args[i].v;
		const raw = /^(?:-s|--signal)$/.test(v) ? args[i + 1]?.v ?? '' : v.startsWith('--signal=') ? v.slice(9) : isSignal(v) ? v.slice(1) : undefined;
		if (raw !== undefined) {
			const name = SIGNALS[raw] ?? raw.replace(/^SIG/, '');
			return Object.values(SIGNALS).includes(name) ? `SIG${name}` : '';
		}
	}
	return 'SIGTERM';
}

function collectVariables(command: string, scope: IScope, depth: number): void {
	const segments = classifyCommand(command, scope.platform === 'windows').segments;
	const add = (name: string, values: readonly Value[]) => scope.vars.set(name, [...(scope.vars.get(name) ?? []), ...values]);
	segments.forEach((s, i) => {
		let words = s.words;
		while (words.length && ((RESERVED.has(words[0].v) && !words[0].quoted) || ['export', 'local', 'declare', 'readonly', 'typeset'].includes(words[0].v))) {
			words = words.slice(1);
		}
		for (const w of words) {
			const m = /^([A-Za-z_]\w*)=([\s\S]*)$/.exec(w.v);
			if (!m) {
				break;
			}
			add(m[1], valuesOf(m[2], scope));
		}
		if (words[0]?.v === 'for' && words[2]?.v === 'in') {
			add(words[1].v, words.slice(3).flatMap(w => valuesOf(w.v, scope)));
		}
		if (words[0]?.v === 'read') {
			const names = words.slice(1).filter(w => !w.v.startsWith('-'));
			const from = names.length === 1 ? pipeInto(command, segments, i) : undefined;
			names.forEach(n => add(n.v, [from ? { script: from } : undefined]));
		}
		if (depth < MAX_DEPTH) {
			const inner = ['trap', 'eval'].includes(words[0]?.v) ? words.slice(1).map(w => w.v) : [];
			[...s.words.flatMap(w => substitutions(w.v)), ...inner].forEach(t => collectVariables(t, scope, depth + 1));
		}
	});
}

/** The commands before segment `i` whose output goes into it. */
function pipeInto(command: string, segments: readonly ICommandSegment[], i: number): string | undefined {
	let from = i;
	while (from > 0 && segments[from - 1].toPipe) {
		from--;
	}
	if (from === i) {
		return undefined;
	}
	const words = segments[from].words;
	const start = words.find(w => !RESERVED.has(w.v) || w.quoted) ?? words[0];
	return command.slice(start.s, segments[i - 1].end);
}

const KILLERS = new Set(['kill', 'pkill', 'killall', 'taskkill', 'xargs', 'parallel', 'osascript', 'fuser', 'kill-port', 'npx', 'pnpx', 'bunx']);

/** A part that starts and builds nothing, so what comes after it can as well be done before it. */
function isQuick(name: string, words: readonly Word[], text: string, scope: IScope): boolean {
	if (KILLERS.has(name) || words.every(w => /^[A-Za-z_]\w*=/.test(w.v) && substitutions(w.v).every(t => readOnlyLister(t, scope, '') !== undefined))) {
		return true;
	}
	return readOnlyLister(text, scope, '') !== undefined;
}

function collect(command: string, scope: IScope, depth: number, folderBefore: string): void {
	const segments = classifyCommand(command, scope.platform === 'windows').segments;
	const add = (text: string, targets: readonly KillTarget[], signal = 'SIGTERM') => targets.forEach(target => scope.kills.push({ text, target, signal, first: !depth && !scope.nested && !scope.busy }));
	if (!segments.length) {
		if (KILL_WORD.test(command)) {
			add(command, [UNKNOWN]); // it cannot be read with certainty
		}
		return;
	}
	let folder = folderBefore;
	segments.forEach((s, i) => {
		if (depth < MAX_DEPTH) {
			s.words.flatMap(w => substitutions(w.v)).forEach(t => collect(t, scope, depth + 1, folder));
		}
		let words = unwrap(s.words);
		if (!depth && RESERVED.has(s.words[0].v) && !s.words[0].quoted) {
			scope.nested = true; // (if, a loop, a function: from here on)
		}
		if (!words.length) {
			return;
		}
		let text = command.slice((s.words.find(w => w.quoted || !RESERVED.has(w.v)) ?? words[0]).s, s.end);
		let name = base(words[0].v);
		if (!depth && !isQuick(name, words, text, scope)) {
			scope.busy = true; // (what closes programs comes back before this is set: see KILLERS)
		}
		if (name === 'cd' && !words.some(w => w.dyn && /[$`]/.test(w.v))) {
			folder += `${text} && `;
			return;
		}
		let fromPipe: string | undefined;
		if (name === 'xargs' || name === 'parallel') {
			let k = 1;
			while (k < words.length && words[k].v.startsWith('-')) {
				k += ['-I', '-n', '-P', '-L', '-s', '-d', '-E', '-a', '-J', '-R', '-S', '--max-args', '--max-procs', '--delimiter', '--arg-file'].includes(words[k].v) ? 2 : 1;
			}
			words = unwrap(words.slice(k));
			name = base(words[0]?.v ?? '');
			fromPipe = pipeInto(command, segments, i) ?? '';
			text = fromPipe ? command.slice(command.lastIndexOf(fromPipe, words[0]?.s ?? s.end), s.end) : text;
			if (['pkill', 'killall', 'taskkill'].includes(name) || (name !== 'kill' && words.some(w => KILL_WORD.test(w.v)))) {
				add(text, [UNKNOWN]);
				return;
			}
		}
		const args = words.slice(1);
		switch (name) {
			case 'kill': add(text, killTargets(args, scope, folder, fromPipe), signalOf(args)); return;
			case 'pkill': add(text, pkillTargets(args, scope, folder), signalOf(args)); return;
			case 'killall': {
				const t = killallTargets(args, scope);
				add(text, t === SHOWS_ONLY ? [] : t, signalOf(args));
				return;
			}
			case 'taskkill': add(text, taskkillTargets(args)); return;
			case 'trap': case 'eval':
				if (depth < MAX_DEPTH) {
					collect(name === 'trap' ? args[0]?.v ?? '' : args.map(a => a.v).join(' '), scope, depth + 1, folder);
				}
				return;
			case 'osascript': {
				const code = args.map(a => a.v).join('\n');
				const apps = [...code.matchAll(/(?:quit\s+app(?:lication)?\s+"([^"]+)")|(?:tell\s+app(?:lication)?\s+"([^"]+)"[^\n]*\bto\s+quit)/gi)].map(m => m[1] ?? m[2]);
				add(text, apps.length ? apps.map((a): KillTarget => ({ how: 'match', test: p => p.name.toLowerCase() === a.toLowerCase() || p.command.toLowerCase().includes(`/${a.toLowerCase()}.app/contents/`) })) : /\bquit\b|do shell script[^\n]*kill/i.test(code) ? [UNKNOWN] : []);
				return;
			}
			case 'fuser': case 'kill-port': case 'npx': case 'pnpx': case 'bunx': {
				const at = name === 'fuser' || name === 'kill-port' ? 0 : words.findIndex(w => /^kill-port(?:@|$)/.test(w.v));
				if (at < 0 || (name === 'fuser' && !args.some(a => /^-[a-z]*k/.test(a.v) || a.v === '--kill'))) {
					return;
				}
				const ports = words.slice(at + 1).map(w => /^(?:tcp:)?(\d+)(?:\/tcp)?$/.exec(withLiterals(w.v, scope))?.[1]).filter((p): p is string => !!p);
				add(text, ports.length ? [{ how: 'lister', script: `lsof -ti tcp:${ports.join(',')}` }] : [UNKNOWN], 'SIGKILL');
				return;
			}
			case 'find':
				if (words.some((w, k) => /^-(?:exec|execdir|ok)$/.test(w.v) && KILL_WORD.test(words[k + 1]?.v ?? ''))) {
					add(text, [UNKNOWN]);
				}
				return;
		}
		if (SHELLS.has(name) || name === 'cmd') {
			const c = args.findIndex(a => /^(?:-[a-z]*c|\/[cCkK])$/.test(a.v));
			if (c >= 0) {
				if (depth < MAX_DEPTH) {
					collect(name === 'cmd' ? args.slice(c + 1).map(a => a.v).join(' ') : args[c + 1]?.v ?? '', scope, depth + 1, folder);
				} else {
					add(text, [UNKNOWN]);
				}
			} else if (args.every(a => a.v.startsWith('-')) && KILL_WORD.test(scope.line)) {
				add(text, [UNKNOWN]); // the script comes from its input (a pipe, a heredoc)
			}
		} else if (INTERPRETERS.test(name) && (args.some(a => KILLER_IN_CODE.test(a.v) && /\s|\(/.test(a.v)) || (/<</.test(scope.line) && KILLER_IN_CODE.test(scope.line)))) {
			add(text, [UNKNOWN]);
		}
	});
}

/** What the line would close; empty: nothing, or only what the line itself starts. */
export function killsOf(command: string, platform: KillPlatform): IKill[] {
	if (!KILL_WORD.test(command) && !KILLER_IN_CODE.test(command) && !/\bosascript\b/.test(command)) {
		return [];
	}
	const scope: IScope = { platform, vars: new Map(), kills: [], line: command, nested: false, busy: false };
	collectVariables(command, scope, 0);
	collect(command, scope, 0, '');
	return scope.kills;
}

/** A shell script the line runs: a file, or the text of a package.json script (`npm run stop`). */
export interface IScriptRef {
	readonly file?: string;
	readonly npm?: string;
}

export function scriptsOf(command: string, windows: boolean): IScriptRef[] {
	return classifyCommand(command, windows).segments.flatMap((s): IScriptRef[] => {
		const words = unwrap(s.words);
		const name = base(words[0]?.v ?? '');
		const args = words.slice(1).filter(w => !w.v.startsWith('-')).map(w => w.v);
		if (['npm', 'pnpm', 'yarn', 'bun'].includes(name)) {
			const script = args[0] === 'run' || args[0] === 'run-script' ? args[1] : args[0];
			return script ? [{ npm: script }] : [];
		}
		if (SHELLS.has(name) || name === 'source' || name === '.') {
			return args[0] && !words.some(w => /^-[a-z]*c$/.test(w.v)) ? [{ file: args[0] }] : [];
		}
		return /[\\/]/.test(words[0]?.v ?? '') && !/^\/(?:usr\/|opt\/homebrew\/)?s?bin\//.test(words[0].v) ? [{ file: words[0].v }] : [];
	});
}

/** The first part of a script that closes programs by their name (closing by a pid file or a port is not one). */
export function closesByName(script: string, platform: KillPlatform): string | undefined {
	// (a whole script holds more than one line may: each line that names such a program, and the script as one)
	const lines = script.split('\n').filter(l => /\b(?:pkill|killall|taskkill|pgrep|pidof|osascript|xargs)\b/.test(l) && !/^\s*#/.test(l));
	return lines.flatMap(l => killsOf(l.trim(), platform)).find(k => isByName(k))?.text;
}

function isByName({ text, target }: IKill): boolean {
	return target.how === 'match' || (target.how === 'lister' && /\b(?:ps|pgrep|pidof)\b/.test(target.script)) || (target.how === 'unknown' && !/\bpkill\b[^;|&]*\s-[a-z]*P/.test(text) && /\b(?:pkill|killall|taskkill|pgrep|pidof|ps)\b/.test(text));
}

export type Listed = (script: string) => readonly number[] | undefined;

/** A part of the line that AnyAgent does itself, by number. */
export interface IKillByNumber {
	readonly text: string;
	readonly signal: string;
	/** The programs of this run it matches: only these are closed. */
	readonly own: readonly IRunningProgram[];
	/** Others that match: left alone. */
	readonly others: readonly IRunningProgram[];
}

export interface IKillVerdict {
	/** `kill <pid>` of AnyAgent, its helpers and terminals (or of everything): never. */
	readonly anyagent: readonly IRunningProgram[];
	/** `kill <pid>` of programs this run did not start: the user is asked. */
	readonly foreign: readonly IRunningProgram[];
	readonly byNumber: readonly IKillByNumber[];
	/** Parts that cannot be done by number: `own`: what they match of this run now. */
	readonly refused: readonly { readonly text: string; readonly own: readonly IRunningProgram[] }[];
}

/** What each part would close now, and how it is done. `programs` undefined: they cannot be listed here (Windows). */
export function judgeKills(kills: readonly IKill[], programs: readonly IRunningProgram[] | undefined, listed: Listed): IKillVerdict {
	const never = new Set<IRunningProgram>();
	const foreign = new Set<IRunningProgram>();
	const byNumber: IKillByNumber[] = [];
	const refused: { text: string; own: readonly IRunningProgram[] }[] = [];
	for (const text of new Set(kills.map(k => k.text))) {
		const parts = kills.filter(k => k.text === text);
		const hit = new Set<IRunningProgram>();
		let known = true;
		for (const { target } of parts) {
			const pids = target.how === 'pids' ? target.pids : target.how === 'lister' ? listed(target.script) : undefined;
			if (target.how === 'unknown' || (target.how === 'lister' && !pids)) {
				known = false;
				continue;
			}
			(programs ?? []).filter(p => pids ? pids.includes(p.pid)
				: target.how === 'group' ? p.pgid === target.pgid
					: target.how === 'match' ? target.test(p) : target.how === 'anyagent' && p.of === 'anyagent').forEach(p => hit.add(p));
			if (!programs && target.how === 'pids') {
				target.pids.forEach(pid => hit.add({ pid, ppid: 0, pgid: 0, start: '', name: 'not known on this system', command: '', of: 'other' }));
			}
			known &&= !!programs || target.how === 'pids';
		}
		const of = (what: IRunningProgram['of']) => [...hit].filter(p => p.of === what);
		if (parts.every(k => k.target.how === 'pids' || k.target.how === 'group' || k.target.how === 'anyagent') && known) {
			of('anyagent').forEach(p => never.add(p));
			of('other').forEach(p => foreign.add(p));
		} else if (known && parts.every(k => k.first && k.signal)) {
			byNumber.push({ text, signal: parts[0].signal, own: of('run'), others: [...hit].filter(p => p.of !== 'run') });
		} else {
			refused.push({ text, own: of('run') });
		}
	}
	return { anyagent: [...never], foreign: [...foreign], byNumber, refused };
}

/** The line without the parts AnyAgent did itself (each `true`, or `false` when nothing of the run matched, like pkill). */
export function withoutKills(line: string, parts: readonly IKillByNumber[]): string | undefined {
	for (const { text, own } of parts) {
		const at = line.indexOf(text);
		if (at < 0 || line.indexOf(text, at + 1) >= 0) {
			return undefined;
		}
		line = `${line.slice(0, at)}${own.length ? 'true' : 'false'}${line.slice(at + text.length)}`;
	}
	return line;
}

/** Without the helpers of an app that is in the list too. */
function withoutHelpers(list: readonly IRunningProgram[]): IRunningProgram[] {
	const pids = new Set(list.map(p => p.pid));
	return list.filter(p => !p.helper || !pids.has(p.ppid));
}

const MAX_LISTED = 6;
type Label = (p: IRunningProgram) => string;

function listOf(list: readonly IRunningProgram[], label: Label): string {
	return `${list.slice(0, MAX_LISTED).map(p => `pid ${p.pid} (${label(p)})`).join(', ')}${list.length > MAX_LISTED ? ` and ${list.length - MAX_LISTED} more` : ''}`;
}

/** "node (2), Google Chrome (1)" */
function counted(list: readonly IRunningProgram[]): string {
	const names = new Map<string, number>();
	list.forEach(p => names.set(p.name, (names.get(p.name) ?? 0) + 1));
	const all = [...names];
	return `${all.slice(0, MAX_LISTED).map(([name, n]) => `${name} (${n})`).join(', ')}${all.length > MAX_LISTED ? ' ...' : ''}`;
}

const cut = (t: string) => { const one = t.replace(/\s+/g, ' ').trim(); return one.length > 80 ? `${one.slice(0, 79)}…` : one; };

/** What the agent is told instead of running the command; `ownLabel`: with arguments (others are named by their program only). */
export function notRunBecauseOfKill(v: IKillVerdict, programs: readonly IRunningProgram[], ownLabel: Label): string {
	const parts: string[] = [];
	if (v.anyagent.length) {
		parts.push(`Not run: it would close AnyAgent itself, the app you run in (its windows, helpers and terminals): ${listOf(v.anyagent, p => p.name)}. This can never be allowed.`);
	}
	if (v.foreign.length) {
		parts.push(`${v.anyagent.length ? 'It would also' : 'Not run: it would'} close programs this run did not start (maybe the user's): ${listOf(v.foreign, p => p.name)}.`);
	}
	if (v.refused.length) {
		parts.push(`${parts.length ? 'Also not possible' : 'Not run'}: ${v.refused.map(r => cut(r.text)).join('; ')}. Programs are closed by their number only, never by a name or a value AnyAgent cannot see, because that can hit programs of the user.`);
	}
	// the ones it meant first (a helper: its app)
	const meant = new Set(v.refused.flatMap(r => r.own).map(p => p.helper ? p.ppid : p.pid));
	const mine = withoutHelpers(programs.filter(p => p.of === 'run')).sort((a, b) => Number(meant.has(b.pid)) - Number(meant.has(a.pid)));
	const hit = mine.filter(p => meant.has(p.pid));
	parts.push(mine.length
		? `Programs this run started: ${listOf(mine, ownLabel)}. Close ${hit.length && hit.length < mine.length ? 'the ones you meant' : 'them'} with "kill ${(hit.length ? hit : mine).slice(0, 20).map(p => p.pid).join(' ')}" (the helpers of an app end with it).`
		: 'No program this run started is running.');
	if (v.refused.length) {
		parts.push('What a line starts itself: "node server.js & PID=$!; ...; kill $PID".');
	}
	if (v.foreign.length && !v.anyagent.length && !v.refused.length) {
		parts.push('If the task really needs the others closed, send the same command again: the user is then asked.');
	}
	return parts.join(' ');
}

/** The result's sentence about the parts AnyAgent did itself. `closed`: the pids that ended. */
export function closedByNumberNote(parts: readonly IKillByNumber[], closed: ReadonlySet<number>, label: Label): string {
	const unique = (lists: readonly (readonly IRunningProgram[])[]) => [...new Map(lists.flat().map(p => [p.pid, p])).values()];
	const own = unique(parts.map(p => p.own));
	const others = unique(parts.map(p => p.others));
	const ended = own.filter(p => closed.has(p.pid));
	const left = own.filter(p => !closed.has(p.pid));
	return [
		`Programs are closed by their number, never by name, so AnyAgent did this part itself (${parts.map(p => cut(p.text)).join('; ')}).`,
		ended.length ? `Closed: ${listOf(withoutHelpers(ended), label)}.` : own.length ? '' : 'Closed nothing: no program this run started matches.',
		left.length ? `Asked to end, still running: ${listOf(withoutHelpers(left), label)}.` : '',
		others.length ? `Left alone, because this run did not start ${others.length === 1 ? 'it' : 'them'}: ${counted(others)}.${others.some(p => p.of === 'other') ? ' To close one of those, use its number (kill <pid>): the user is then asked.' : ''}` : ''
	].filter(Boolean).join(' ');
}

/** UI-210: the programs a command would close, one per entry ("node server.js --port 8080 (number 300)"). */
export function closedPrograms(foreign: readonly IRunningProgram[], label: Label): string[] {
	return withoutHelpers(foreign).map(p => `${label(p)} (number ${p.pid})`);
}

/** What the user is asked ("it <reason>"). */
export function killReason(foreign: readonly IRunningProgram[], label: Label): string {
	return `closes programs this AI run did not start: ${listOf(withoutHelpers(foreign), label)}`;
}
