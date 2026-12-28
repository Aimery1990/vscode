/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import * as cp from 'child_process';
import { promises as fs } from 'fs';

/*
 * CI-257 (ANYAG-1038): the processes of this computer at one moment, for startedProcesses.ts.
 * macOS: /bin/ps. The environment of a process can be read for the user's own programs (node, Electron, python ...), but
 * not for the programs of macOS itself (/bin/sh, /bin/sleep ...) and protected apps (Chrome): `env` is undefined then.
 * Linux: /proc (environ is readable for the user's own processes). Other systems: no reader.
 */

export interface IProcessInfo {
	readonly pid: number;
	readonly ppid: number;
	readonly pgid: number;
	/** The session (Linux only; ps of macOS does not tell it). */
	readonly sid?: number;
	readonly uid: number;
	/** The start time as the system gives it: with the pid it identifies a process (a reused pid has another one). */
	readonly start: string;
	/** The start time in ms since 1970. */
	readonly startedAt: number;
	/** Path (or name) of the program. */
	readonly exe: string;
	/** CI-263: memory in RAM (bytes) and the CPU time it used so far (ms). */
	readonly rss?: number;
	readonly cpuMs?: number;
}

export interface IProcessDetails {
	/** The command line. */
	readonly command: string;
	/** The environment ("A=1 B=2", or NUL separated); undefined: it cannot be read. */
	readonly env?: string;
}

export interface IProcessReader {
	/** All processes (without ended ones that only wait for their parent). Rejects when they cannot be read. */
	list(): Promise<IProcessInfo[]>;
	details(pids: readonly number[]): Promise<Map<number, IProcessDetails>>;
}

function ps(args: string[]): Promise<string> {
	return new Promise((resolve, reject) => {
		cp.execFile('/bin/ps', args, { env: { LC_ALL: 'C', TZ: 'UTC' }, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 5000 }, (err, stdout) => {
			// ps ends with 1 when one of the asked pids is gone: what it printed counts
			if (err && !(stdout && err.code === 1)) {
				if (err.code === 1) {
					resolve('');
				} else {
					reject(err);
				}
				return;
			}
			resolve(stdout);
		});
	});
}

/** CI-263: "1:02.50" / "3:01:02.50" / "1-03:01:02" in ms. */
function cpuTime(text: string): number {
	const [days, rest] = text.includes('-') ? text.split('-') : ['0', text];
	return Math.round((rest.split(':').reduce((sum, part) => sum * 60 + Number(part), 0) + Number(days) * 86400) * 1000);
}

/** Parses `ps -axo pid=,ppid=,pgid=,uid=,state=,rss=,time=,lstart=,comm=` (C locale, UTC). */
export function parsePsList(text: string): IProcessInfo[] {
	const out: IProcessInfo[] = [];
	for (const line of text.split('\n')) {
		const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\d+)\s+([\d:.-]+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]{8}\s+\d{4})\s+(.*)$/.exec(line);
		if (!m || m[5].startsWith('Z')) {
			continue;
		}
		const start = m[8].replace(/\s+/g, ' ');
		out.push({ pid: Number(m[1]), ppid: Number(m[2]), pgid: Number(m[3]), uid: Number(m[4]), start, startedAt: Date.parse(`${start} UTC`), exe: m[9].trim(), rss: Number(m[6]) * 1024, cpuMs: cpuTime(m[7]) });
	}
	return out;
}

class PsReader implements IProcessReader {
	async list(): Promise<IProcessInfo[]> {
		const list = parsePsList(await ps(['-axo', 'pid=,ppid=,pgid=,uid=,state=,rss=,time=,lstart=,comm=']));
		if (!list.length) {
			throw new Error('ps listed no processes');
		}
		return list;
	}

	async details(pids: readonly number[]): Promise<Map<number, IProcessDetails>> {
		const out = new Map<number, IProcessDetails>();
		if (!pids.length) {
			return out;
		}
		const parse = (text: string) => new Map(text.split('\n').map(l => /^\s*(\d+) (.*)$/.exec(l)).filter(m => !!m).map(m => [Number(m[1]), m[2].trimEnd()]));
		const list = pids.join(',');
		const [plain, withEnv] = (await Promise.all([ps(['-wwo', 'pid=,command=', '-p', list]), ps(['-Ewwo', 'pid=,command=', '-p', list])])).map(parse);
		for (const [pid, command] of plain) {
			const all = withEnv.get(pid);
			// -E prints the environment after the command line: only that part counts, never an argument
			out.set(pid, { command, ...(all && all.length > command.length && all.startsWith(command) ? { env: all.slice(command.length + 1) } : {}) });
		}
		return out;
	}
}

/** Linux: clock ticks per second as /proc shows them to programs (always 100). */
const TICKS = 100;

export class ProcReader implements IProcessReader {
	private bootMs: number | undefined;
	private pageBytes: Promise<number> | undefined;

	constructor(private readonly root = '/proc') { }

	/** The size of a memory page: how much RAM this process uses, in kB and in pages (4096 when that cannot be read). */
	private async pageSize(): Promise<number> {
		try {
			const kb = Number(/^VmRSS:\s+(\d+) kB/m.exec(await fs.readFile(`${this.root}/self/status`, 'utf8'))?.[1]);
			const pages = Number((await fs.readFile(`${this.root}/self/statm`, 'utf8')).split(' ')[1]);
			return [4096, 16384, 65536].reduce((best, size) => Math.abs(size * pages - kb * 1024) < Math.abs(best * pages - kb * 1024) ? size : best);
		} catch {
			return 4096;
		}
	}

	async list(): Promise<IProcessInfo[]> {
		const pageBytes = await (this.pageBytes ??= this.pageSize());
		this.bootMs ??= Number(/^btime (\d+)$/m.exec(await fs.readFile(`${this.root}/stat`, 'utf8'))?.[1] ?? 0) * 1000;
		const out: IProcessInfo[] = [];
		await Promise.all((await fs.readdir(this.root)).filter(n => /^\d+$/.test(n)).map(async n => {
			try {
				const [stat, owner] = await Promise.all([fs.readFile(`${this.root}/${n}/stat`, 'utf8'), fs.stat(`${this.root}/${n}`)]);
				// "pid (name) state ppid pgrp session ... starttime(22)": the name may hold spaces and brackets
				const end = stat.lastIndexOf(')');
				const f = stat.slice(end + 2).trim().split(/\s+/);
				if (f[0] === 'Z' || f[0] === 'X') {
					return;
				}
				let exe = stat.slice(stat.indexOf('(') + 1, end);
				try {
					exe = await fs.readlink(`${this.root}/${n}/exe`);
				} catch { /* another user's process: its name only */ }
				out.push({ pid: Number(n), ppid: Number(f[1]), pgid: Number(f[2]), sid: Number(f[3]), uid: owner.uid, start: f[19], startedAt: this.bootMs! + Number(f[19]) * 1000 / TICKS, exe, rss: Number(f[21]) * pageBytes, cpuMs: (Number(f[11]) + Number(f[12])) * 1000 / TICKS });
			} catch { /* ended meanwhile */ }
		}));
		if (!out.length) {
			throw new Error(`no processes in ${this.root}`);
		}
		return out;
	}

	async details(pids: readonly number[]): Promise<Map<number, IProcessDetails>> {
		const out = new Map<number, IProcessDetails>();
		await Promise.all(pids.map(async pid => {
			try {
				const command = (await fs.readFile(`${this.root}/${pid}/cmdline`, 'utf8')).replace(/\0+$/, '').replace(/\0/g, ' ');
				let env: string | undefined;
				try {
					env = await fs.readFile(`${this.root}/${pid}/environ`, 'utf8');
				} catch { /* not readable */ }
				out.set(pid, { command, ...(env ? { env } : {}) });
			} catch { /* ended meanwhile */ }
		}));
		return out;
	}
}

/** The reader of this computer; undefined where started processes are not followed (Windows). */
export function processReader(): IProcessReader | undefined {
	return process.platform === 'darwin' ? new PsReader() : process.platform === 'linux' ? new ProcReader() : undefined;
}

/** The value of a variable in an environment as IProcessDetails gives it. */
export function envValue(env: string | undefined, name: string): string | undefined {
	return env === undefined ? undefined : new RegExp(`(?:^|[\\s\\0])${name}=([^\\s\\0]*)`).exec(env)?.[1];
}
