/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { ICommandSegment } from './commandKind.js';
import { CODING_LIMITS } from './codingTools.js';

/*
 * CI-260 (ANYAG-1041): slow commands of a run: how long similar ones took (so a time limit that is likely too short is
 * said before the time is lost), the words around a command in the background, and what is new in its output. Pure.
 * CI-275 (ANYAG-1086): "sleep 230" to wait for one of them.
 * AI-60: a command that may hang: nothing new for a while, and its programs use almost no CPU. Nobody waits for it in vain.
 */

/** Programs that take no time worth counting. */
const QUICK = new Set(['cd', 'echo', 'printf', 'true', 'false', 'test', '[', 'cat', 'head', 'tail', 'grep', 'egrep', 'rg', 'sed', 'awk', 'sort', 'uniq', 'tee', 'wc', 'cut', 'tr', 'ls', 'pwd', 'mkdir', 'export', 'set', 'cp', 'mv', 'rm', 'touch', 'date', 'exit']);
const PACKAGE_MANAGERS = new Set(['npm', 'pnpm', 'yarn', 'bun']);

/** What a command line runs that may take time: "npm run compile", "node harness.mjs" (flags and later arguments left out). */
export function slowParts(segments: readonly Pick<ICommandSegment, 'name' | 'words'>[]): string[] {
	const parts = segments.map(s => {
		const name = s.name.split(/[\\/]/).pop() ?? s.name;
		const args = s.words.slice(1).map(w => w.v).filter(v => v && !v.startsWith('-'));
		return QUICK.has(name) ? '' : [name, ...args.slice(0, PACKAGE_MANAGERS.has(name) && args[0] === 'run' ? 2 : 1).map(a => a.split(/[\\/]/).pop() ?? a)].join(' ');
	});
	return [...new Set(parts.filter(Boolean))].sort();
}

interface ITook {
	readonly parts: readonly string[];
	readonly ms: number;
	/** It was stopped at its time limit: it takes longer than `ms`. */
	readonly stopped: boolean;
}

/** How long the commands of one run took. */
export class CommandTimes {
	private readonly took = new Map<string, ITook>();

	add(parts: readonly string[], ms: number, how: 'passed' | 'failed' | 'stopped'): void {
		if (!parts.length) {
			return;
		}
		const key = parts.join('|');
		const had = this.took.get(key);
		// a command that failed early says nothing about how long it takes; one that passed does
		if (how === 'passed' || !had || ms > had.ms) {
			this.took.set(key, { parts, ms, stopped: how === 'stopped' });
		}
	}

	/** What a command of these parts likely takes: the similar commands it is made of. */
	estimate(parts: readonly string[]): { readonly ms: number; readonly from: readonly ITook[] } | undefined {
		const left = new Set(parts);
		const from: ITook[] = [];
		for (const t of [...this.took.values()].sort((a, b) => b.parts.length - a.parts.length || b.ms - a.ms)) {
			if (t.parts.every(p => left.has(p))) {
				t.parts.forEach(p => left.delete(p));
				from.push(t);
			}
		}
		return from.length ? { ms: from.reduce((n, t) => n + t.ms, 0), from } : undefined;
	}

	/** The words when `limitSec` is likely too short for a command of these parts; undefined: it is fine, or not known. */
	tooShort(parts: readonly string[], limitSec: number): string | undefined {
		const e = this.estimate(parts);
		if (!e || e.ms < 10_000 || e.ms < limitSec * 950) {
			return undefined;
		}
		const sec = (ms: number) => `${Math.round(ms / 1000)} s`;
		const longer = Math.min(CODING_LIMITS.commandMaxTimeoutSec, Math.ceil(e.ms * 1.5 / 60_000) * 60);
		const took = e.from.map(t => `${t.parts.join(' + ')}: ${t.stopped ? `more than ${sec(t.ms)} (it was stopped at its limit)` : sec(t.ms)}`).join('; ');
		return `Not started: the time limit of ${limitSec} s is likely too short. In this run ${took}. Use ${longer > limitSec ? `timeout_sec ${longer}, ` : ''}background: true, or split it. (The same call sent again is run as it is.)`;
	}
}

/** A shorter "sleep" gives a program time to start; it is left as it is. */
const SHORT_SLEEP_SEC = 10;

/** CI-275: the seconds of the wait at the start of a command line: "sleep 230; tail out.txt". */
export function leadingSleep(command: string): number | undefined {
	const m = /^\s*sleep\s+(\d+(?:\.\d+)?)([smh]?)\s*(?:$|;|&&|\n)/.exec(command);
	const sec = m ? Number(m[1]) * (m[2] === 'h' ? 3600 : m[2] === 'm' ? 60 : 1) : 0;
	return sec >= SHORT_SLEEP_SEC ? sec : undefined;
}

/** The same line without that wait. */
export function withoutLeadingSleep(line: string): string {
	return line.replace(/^(\s*sleep\s+)\S+?(?=\s*(?:$|;|&&|\n))/, (_all, before: string) => `${before}0`);
}

/** What a stopped command is told with its output so far. */
export function timeLimitAdvice(r: { readonly durationMs: number; readonly lastOutputMs?: number }, redirected = false): string {
	const quiet = r.lastOutputMs === undefined ? undefined : Math.round((r.durationMs - r.lastOutputMs) / 1000);
	const far = redirected ? 'Its output went to the file in output_in_files.' : quiet === undefined ? 'It printed nothing.' : quiet >= 10 ? `Its last output came ${quiet} s before the end, so it may have been waiting for something.` : 'It was still printing.';
	return `${far} The output so far is kept. Run it in smaller parts, or with background: true and look at it later.`;
}

/** AI-60: silent for so long (and idle) before it is said; how often it is looked again when it is silent but works. (Tests make it shorter.) */
export const SILENT = { ms: 60_000, lookMs: 5_000 };

const time = (ms: number) => ms < 120_000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60_000)} min`;

/** Why a command may hang. `programs`: those that run now, with their numbers. */
export function mayHang(silentMs: number, programs: readonly string[]): string {
	return `Nothing new for ${time(silentMs)}, neither printed nor in a file its output goes to, and its programs use almost no CPU${programs.length ? `: ${programs.join(', ')}` : ''}. It may wait for something that never comes.`;
}

/** What the agent can do then. `moved`: it had waited for the end of this command, and that wait is over now. */
export function silentAdvice(id: string, moved: boolean, nextMs: number): string {
	return `${moved ? 'It is not stopped: it goes on in the background, so you need not wait for it. ' : ''}See what it waits for, or stop it: background_id "${id}" with stop: true. Is it normal that it is silent this long? Then go on with other work, or wait: background_id "${id}" with wait_sec (you are told again after ${time(nextMs)} of silence).`;
}

/** A command like one that still runs and may hang. */
export function stillRunsAlready(id: string, command: string): string {
	return `Not started: ${id} still runs and may hang, and it is a command like this one: ${command.length > 200 ? `${command.slice(0, 200)}...` : command}. Stop it first (background_id "${id}", stop: true), or see what it waits for. (The same call sent again is run as it is.)`;
}

/** The status of a command of a test that was stopped because it may hang. */
export const stoppedAsSilent = (silentMs: number) => `stopped after ${time(silentMs)} without anything new and almost without CPU: it may have waited for something that never comes`;

/** The whole lines of the output of a running command: a line that is not finished yet could not be checked. */
export function wholeLines(text: string): string {
	return text.slice(0, text.lastIndexOf('\n') + 1);
}

/** What `now` has that was not shown yet; `lost`: the middle of a very long output was dropped, so only its end is given. */
export function newOutput(shown: string, now: string, max: number): { readonly text: string; readonly cut: boolean } {
	const rest = now.startsWith(shown) ? now.slice(shown.length) : now;
	return rest.length > max ? { text: `… [${rest.length - max} characters before this are in output_file] …\n${rest.slice(rest.length - max)}`, cut: true } : { text: rest, cut: false };
}

/** The file of a command's output. */
export function outputFileText(command: string, cwd: string, status: string, stdout: string, stderr: string): string {
	return `$ ${command}\n(in ${cwd}; ${status})\n\n--- stdout ---\n${stdout}${stdout && !stdout.endsWith('\n') ? '\n' : ''}--- stderr ---\n${stderr}`;
}
