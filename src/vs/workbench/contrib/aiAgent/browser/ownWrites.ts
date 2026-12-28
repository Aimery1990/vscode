/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { IPath } from '../../../../base/common/path.js';
import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { commandTokens } from '../common/codingTools.js';
import { ICommandClass } from '../common/commandKind.js';

/*
 * CI-267 (ANYAG-1054): the files and folders a run wrote itself, wherever they are. A run that was allowed to write
 * something may read it again without a request. That it wrote it needs proof: the path is named in a command (or file
 * tool call) of this run that ran, and
 * - it was not there before the command and is there after it (a folder then counts with everything in it), or
 * - the command writes it (a redirection, cp, sed -i ...) and its time says it was written while the command ran.
 * Paths are kept with links resolved: a link is never "written", and one inside an own folder that leads elsewhere is
 * not in it any more. A file that was replaced since (another creation time) does not count. The rules of protected
 * locations and secret files come first (resolveAllowedPath).
 */

export interface IWriteTarget {
	readonly path: string;
	/** The command writes it (false: it only names it, so it counts only when the command made it). */
	readonly writes: boolean;
}

interface IWatched extends IWriteTarget {
	/** What was made: the path, or the first folder on the way to it that was not there (mkdir -p a/b/c). */
	readonly made: string;
	readonly existed: boolean;
}

export interface IWriteWatch {
	readonly start: number;
	readonly targets: readonly IWatched[];
}

interface IOwn {
	readonly real: string;
	readonly created: number;
	readonly folder: boolean;
}

const MAX_TARGETS = 40;
const MAX_KEPT = 2000;
/** File systems that keep whole seconds. */
const CLOCK_SLACK_MS = 1500;

/** Commands whose paths are not written: another name for a file that was there, or only its times and rights. */
const NOT_WRITING = new Set(['touch', 'chmod', 'chown', 'chgrp', 'rm', 'rmdir', 'unlink']);

/**
 * The paths a command line may write. `resolve`: the absolute path of one that runs after the cd's `base`; `known`: puts
 * in $TMPDIR and $HOME (undefined: a path only the shell knows).
 */
export function writeTargetsOf(command: string, cls: ICommandClass | undefined, resolve: (base: readonly string[], path: string) => string, known: (path: string) => string | undefined): IWriteTarget[] {
	const out = new Map<string, IWriteTarget>();
	const wordsOf = (names: (n: string) => boolean) => new Set((cls?.segments ?? []).filter(s => names(s.name.replace(/^.*[\\/]/, ''))).flatMap(s => s.words.map(w => w.v)));
	const linked = wordsOf(n => n === 'ln');
	const notWritten = wordsOf(n => NOT_WRITING.has(n));
	const add = (base: readonly string[], raw: string, writes: boolean) => {
		const path = linked.has(raw) ? undefined : known(raw);
		if (path && out.size < MAX_TARGETS) {
			const full = resolve(base, path);
			out.set(full, { path: full, writes: writes || !!out.get(full)?.writes });
		}
	};
	const reads = new Map<string, number>();
	for (const p of cls?.paths ?? []) {
		if (p.role === 'write') {
			add(p.base, p.path, p.redirect || !notWritten.has(p.path));
		} else {
			reads.set(p.path, (reads.get(p.path) ?? 0) + 1);
		}
	}
	// what other programs are told to write (node gen.js --out=/tmp/x); a path the line only reads is not one
	const last = (cls?.paths ?? []).filter(p => p.role === 'cd').map(p => p.path);
	for (const t of commandTokens(command)) {
		const left = reads.get(t) ?? 0;
		if (left > 0) {
			reads.set(t, left - 1);
		} else if (/^(?:~?[\\/]|\.\.?[\\/]|[A-Za-z]:[\\/]|\$\{?(?:TMPDIR|HOME)\b)/.test(t) && !/^\/dev\//.test(t)) {
			add(last, t, false);
		}
	}
	return [...out.values()];
}

export class OwnWrites {
	private own: IOwn[] = [];
	private readonly running = new Set<IWriteWatch>();

	constructor(private readonly files: IFileService, private readonly path: IPath, private readonly realpath: (p: string) => Promise<string | undefined>) { }

	/** Before a call that may write `targets`. */
	async begin(targets: readonly IWriteTarget[]): Promise<IWriteWatch> {
		const start = Date.now();
		const watched: IWatched[] = [];
		for (const t of targets) {
			const there = await this.exists(t.path);
			if (there && !t.writes) {
				continue;
			}
			let made = t.path;
			for (let up = this.path.dirname(made); !there && up !== made && !(await this.exists(up)); up = this.path.dirname(made)) {
				made = up;
			}
			watched.push({ ...t, made, existed: there });
		}
		const watch = { start, targets: watched };
		this.running.add(watch);
		return watch;
	}

	/** After it. `ran` false: it did not start. `printed`: temporary files whose names its output says (mktemp). */
	async end(watch: IWriteWatch, ran: boolean, printed: readonly string[] = []): Promise<void> {
		this.running.delete(watch);
		if (!ran) {
			return;
		}
		for (const t of watch.targets) {
			this.keep(await this.written(t, watch.start));
		}
		for (const p of printed) {
			this.keep(await this.written({ path: p, writes: false, made: p, existed: false }, watch.start, true));
		}
	}

	/** A file one of the file tools wrote. */
	async wrote(path: string): Promise<void> {
		this.keep(await this.written({ path, writes: true, made: path, existed: false }, 0));
	}

	/** The own file or folder that `real` (links resolved) is or is in; undefined: this run did not write it. */
	async covers(real: string): Promise<string | undefined> {
		const inside = (o: IOwn) => {
			const rel = this.path.relative(o.real, real);
			return rel === '' || (o.folder && !/^\.\.(?:[\\/]|$)/.test(rel) && !this.path.isAbsolute(rel));
		};
		for (const o of this.own.filter(inside)) {
			if ((await this.stat(o.real))?.ctime === o.created) {
				return o.real;
			}
		}
		// what a command that still runs has written so far
		for (const w of this.running) {
			for (const t of w.targets) {
				const o = await this.written(t, w.start);
				if (o && inside(o)) {
					return o.real;
				}
			}
		}
		return undefined;
	}

	private async written(t: IWatched, start: number, isNew = false): Promise<IOwn | undefined> {
		const s = await this.stat(t.made);
		if (!s || ((t.existed ? s.mtime : isNew ? s.ctime : Infinity) < start - CLOCK_SLACK_MS) || (t.existed && s.isDirectory)) {
			return undefined;
		}
		const real = await this.realpath(t.made);
		return real ? { real, created: s.ctime, folder: s.isDirectory } : undefined;
	}

	private keep(o: IOwn | undefined): void {
		if (o) {
			this.own = [...this.own.filter(x => x.real !== o.real), o].slice(-MAX_KEPT);
		}
	}

	private async exists(p: string): Promise<boolean> {
		return this.files.exists(URI.file(p)).catch(() => true);
	}

	/** Undefined: not there, or a link. */
	private async stat(p: string) {
		try {
			const s = await this.files.stat(URI.file(p));
			return s.isSymbolicLink ? undefined : s;
		} catch {
			return undefined;
		}
	}
}
