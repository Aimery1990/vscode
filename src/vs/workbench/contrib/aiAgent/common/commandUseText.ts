/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { IComputerStop, IGitExecResult, IProgramNews, IProgramUse } from '../../../../platform/git/common/localGitService.js';

/*
 * CI-263 (ANYAG-1044): the words for the memory and CPU a command's programs used, when that stands out, for a stop to
 * protect this computer and for a crash. Only what was measured; a cause is only hinted at. Pure. `label`: the masked short
 * name of a program.
 */

type Label = (p: IProgramUse) => string;
type Result = Pick<IGitExecResult, 'exitCode' | 'timedOut' | 'cancelled' | 'signal' | 'use' | 'stoppedFor'>;

const GB = 1024 ** 3;
const MB = 1024 ** 2;
/** Memory is worth a word from a tenth of the computer's memory on (at most 4 GB). */
const notable = (total: number) => Math.min(total / 10, 4 * GB);
const GROWING = 10 * MB;
/** Percent of one core. A loop on a busy computer does not get a whole core. */
const BUSY = 50;

const size = (bytes: number) => bytes >= GB ? `${(bytes / GB).toFixed(1)} GB` : `${Math.round(bytes / MB)} MB`;
const cores = (percent: number) => `${Math.round(percent)}% CPU (${(percent / 100).toFixed(1)} cores)`;
const isGrowing = (p: IProgramUse) => (p.growthPerSec ?? 0) >= GROWING;

/** `total`: the memory of the computer; undefined: memory is named without its share. */
function facts(p: IProgramUse, total: number | undefined, label: Label): string {
	const parts: string[] = [];
	if (total === undefined) {
		parts.push(`${size(p.peakBytes)} of memory`);
	} else if (p.peakBytes >= notable(total)) {
		parts.push(`${size(p.peakBytes)} of memory (${Math.round(p.peakBytes * 100 / total)}% of this computer's ${size(total)})`);
	}
	if (isGrowing(p)) {
		parts.push(`growing by about ${size(p.growthPerSec!)} per second`);
	}
	if ((p.busySeconds ?? 0) >= 10) {
		parts.push(`${cores(p.busyPercent!)} for ${p.busySeconds} s without a break`);
	} else if (p.cpuPercent >= BUSY) {
		parts.push(cores(p.cpuPercent));
	}
	if (p.gone) {
		parts.push(`it ended after ${p.seconds} s while the command went on`);
	}
	return `pid ${p.pid} (${label(p)}): ${parts.join(', ')}`;
}

const HINT = 'Memory that only grows, or cores that stay busy, are often an endless loop: look for one before you run it again.';
const hintFor = (programs: readonly IProgramUse[]) => programs.some(p => isGrowing(p) || (p.busySeconds ?? 0) >= 10) ? ` ${HINT}` : '';

function stopWords(s: IComputerStop, label: Label): string {
	const biggest = s.programs.filter(p => p.peakBytes >= s.usedBytes / 5 || p.heavy).map(p => facts(p, undefined, label));
	if (s.why === 'disk') {
		return `Free disk space fell from ${size(s.diskBefore ?? 0)} to ${size(s.diskFree ?? 0)} while the command ran, so AnyAgent stopped it (another program may have written too). Find out what it writes, and delete what is not needed.`;
	}
	const programs = biggest.length ? ` Most: ${biggest.join('; ')}.` : '';
	return `This computer was running out of memory (${size(s.availableBytes)} of ${size(s.computerBytes)} left), and these programs held ${size(s.usedBytes)}${(s.growthPerSec ?? 0) >= GROWING ? `, growing by about ${size(s.growthPerSec!)} per second` : ''}, so AnyAgent stopped them.${programs}${(s.growthPerSec ?? 0) >= GROWING ? ` ${HINT}` : ''}`;
}

const CRASH: Readonly<Record<string, string>> = {
	SIGSEGV: 'a crash: it used memory that is not its own', SIGBUS: 'a crash: it used memory that is not its own', SIGABRT: 'it gave up because of an error inside it',
	SIGILL: 'a crash: an instruction the processor does not know', SIGTRAP: 'a crash', SIGFPE: 'a crash: a calculation error', SIGKILL: 'it was ended by force'
};

function crashWords(r: Result, mac: boolean): string | undefined {
	const names: Readonly<Record<number, string>> = { 4: 'SIGILL', 5: 'SIGTRAP', 6: 'SIGABRT', 8: 'SIGFPE', 9: 'SIGKILL', 11: 'SIGSEGV', [mac ? 10 : 7]: 'SIGBUS' };
	if (r.signal) {
		return `The program was ended by the signal ${r.signal}${CRASH[r.signal] ? ` (${CRASH[r.signal]})` : ''}; AnyAgent did not send it.`;
	}
	const name = r.exitCode > 128 ? names[r.exitCode - 128] : undefined;
	return name ? `Exit code ${r.exitCode} usually means that a program was ended by the signal ${name} (${CRASH[name]}).` : undefined;
}

/** Of a command that was stopped because its time was over. */
export const THEY_WAITED = 'At the end its programs used almost no CPU: they were waiting for something.';

/** What a command's result says about its programs; empty: nothing stands out. */
export function commandUseFields(r: Result, label: Label, mac: boolean): { readonly success?: false; readonly status?: string; readonly resources?: string } {
	if (r.stoppedFor) {
		return { success: false, status: `stopped by AnyAgent: this computer's ${r.stoppedFor.why === 'memory' ? 'memory' : 'disk space'} was nearly used up`, resources: stopWords(r.stoppedFor, label) };
	}
	const total = r.use?.computerBytes ?? 0;
	const programs = r.use?.programs ?? [];
	const failed = r.timedOut || r.exitCode !== 0;
	const big = (p: IProgramUse) => p.peakBytes >= notable(total);
	const named = programs.filter(p => p.heavy || (r.cancelled ? false : r.timedOut ? big(p) || p.cpuPercent >= BUSY : failed ? big(p) : big(p) && p.gone && isGrowing(p)));
	const parts: string[] = [];
	const crash = r.timedOut || r.cancelled ? undefined : crashWords(r, mac);
	if (crash) {
		parts.push(crash);
	}
	if (named.length) {
		parts.push(`What its programs used: ${named.map(p => facts(p, total, label)).join('; ')}.${failed || named.some(p => p.gone) ? hintFor(named) : ''}`);
	} else if (r.timedOut && programs.length && programs.every(p => p.cpuPercent < 3 && p.seconds >= 5)) {
		parts.push(THEY_WAITED);
	}
	return parts.length ? { resources: parts.join(' ') } : {};
}

/** What the next result says about programs of the run that no command waits for. */
export function programNewsText(news: IProgramNews, label: Label): string {
	return [
		...news.stopped.map(s => `Programs an earlier command left running were stopped: ${stopWords(s, label)}`),
		news.heavy.length ? `Programs of this run in the background use very much: ${news.heavy.map(p => facts(p, news.computerBytes, label)).join('; ')}.${hintFor(news.heavy)} They go on until you stop them.` : ''
	].filter(Boolean).join(' ');
}
