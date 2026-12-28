/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { DeferredPromise, raceCancellation } from '../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { getOrSet } from '../../../../../base/common/map.js';
import { isLinux, isWindows } from '../../../../../base/common/platform.js';
import { normalizeLocation, pathFlavor } from '../../common/agentProtection.js';
import { classifyCommand } from '../../common/commandKind.js';
import { INotRun } from '../../common/notRun.js';
import { ANOTHER_RUN, backgroundIdOf, RUN_COMMAND_TOOL } from '../../common/codingTools.js';
import { RUN_COMPONENT_TOOL } from '../../common/componentTools.js';

/*
 * AI-07: several workers in the same folders. Their file tools change a file one after the other, nobody replaces or
 * deletes a file as it was before another worker changed it, and a command does not claim the files others wrote while
 * it ran. With one worker nothing waits and nothing is refused.
 */

const CHANGED_SINCE = 'This file was changed by another task since you read it. Read it again, then change it.';
const NEVER_READ = 'Another task wrote this file and you have not read it. Read it, then change it.';
const STOPPED = 'Not run: the run was stopped.';

/** Why a call that SharedFiles.change refused was not run, for its step. */
export function notRunOfRefused(refused: string): INotRun {
	return { by: refused === STOPPED ? 'rule' : 'read_first' };
}

interface IChangeCall {
	readonly worker: string;
	readonly files: ReadonlySet<string>;
	readonly over: DeferredPromise<void>;
	/** It has its files and works on them. */
	running: boolean;
}

/** A command that runs now. */
interface ICommand {
	readonly worker: string;
	/** What commands of others that ended meanwhile have as their change: it may be the work of this one as well. */
	readonly shared: Set<string>;
	/** The other workers whose commands ran at any time while this one did. */
	readonly met: Set<string>;
}

/** Which of the files that changed since a command began are its own (SharedFiles.start). */
export interface IOwnFiles {
	/** Not written by another worker. Of a file two commands may have written, each has it: nobody knows whose it is. */
	own(paths: readonly string[]): string[];
	/** Its own for sure: no command of another worker runs that may have written them. */
	sure(paths: readonly string[]): string[];
	/** The other workers whose commands run now, or worked on in the background meanwhile (`ids`: ICodingToolRun.beside). ANOTHER_RUN: another card or chat. */
	others(ids?: readonly string[]): string[];
	/** The same, with every command that ran at any time while this one did: each of them may have written what changed. */
	met(ids?: readonly string[]): string[];
	/** The command is over, and what it changed is noted. */
	end(): void;
}

export class SharedFiles {
	/** Counts the changes. (Two of them can have the same time of day.) */
	private count = 0;
	/** File -> worker -> its last change. */
	private readonly changed = new Map<string, Map<string, number>>();
	/** File -> worker -> up to which change it knows what is in the file: it read it, or wrote all of it. */
	private readonly known = new Map<string, Map<string, number>>();
	/** The calls that change files now or wait for one, in the order they came. */
	private calls: IChangeCall[] = [];
	private readonly commands = new Set<ICommand>();
	/** The commands in the background (background_id), and whose they are. */
	private readonly background = new Map<string, string>();

	/** `folder`: where a relative path begins, as for the file tools: the first folder of the run. */
	constructor(
		private readonly folder: () => string | undefined,
		// (~ stays as it is: the file tools do not know it either)
		private readonly flavor = pathFlavor(isWindows ? 'windows' : isLinux ? 'linux' : 'mac', '~')
	) { }

	/** The changes so far, see `noteRead`. */
	get now(): number {
		return this.count;
	}

	/**
	 * Runs a call that changes files, one after the other per path. `whole`: it replaces or deletes them; that is refused
	 * for a file somebody else changed after this worker read it (an edit by old and new text fails by itself when the
	 * text is gone). What `run` changed is noted here, unless its result is an error. Stop: a call that still waits is not
	 * run.
	 */
	async change<T>(worker: string, paths: readonly string[], whole: boolean, run: () => Promise<T>, token = CancellationToken.None): Promise<T | { readonly refused: string }> {
		const files = new Set(paths.map(p => this.key(p)));
		const call: IChangeCall = { worker, files, over: new DeferredPromise<void>(), running: false };
		// it takes its place for all its files at once and waits only for calls that came before: no two wait for each other
		const before = this.calls.filter(c => c.worker !== worker && [...files].some(f => c.files.has(f)));
		this.calls.push(call);
		try {
			if (before.length) {
				await raceCancellation(Promise.all(before.map(c => c.over.p)), token);
			}
			if (token.isCancellationRequested) {
				return { refused: STOPPED };
			}
			const refused = whole ? this.outdated(worker, paths) : undefined;
			if (refused) {
				return { refused };
			}
			call.running = true;
			const result = await run().catch(err => {
				// nobody knows how far it came
				this.note(worker, files, false);
				throw err;
			});
			if (!didNothing(result)) {
				this.note(worker, files, whole);
			}
			return result;
		} finally {
			this.calls = this.calls.filter(c => c !== call);
			void call.over.complete();
		}
	}

	/**
	 * The worker read the file, or was told that it is not there (it could never write a deleted one again otherwise). A
	 * part counts too. `at`: `now` before the read began, since what another worker changed meanwhile may be missing in it.
	 */
	noteRead(worker: string, path: string, at = this.count): void {
		const file = this.key(path);
		this.setLast(this.known, file, worker, Math.max(at, this.known.get(file)?.get(worker) ?? 0));
	}

	/** Files a worker changed by a command, and the real path of a file it named another way (a link). */
	noteChanged(worker: string, paths: readonly string[]): void {
		this.note(worker, paths.map(p => this.key(p)), false);
	}

	/**
	 * A command runs from now on: which of the files that changed meanwhile are its own. `runs`: it counts as running until
	 * `end`. (Without that, of two commands at the same time the one that is noted first gets a file both report.)
	 */
	start(worker: string, runs = false): IOwnFiles {
		const from = this.count;
		const command: ICommand = { worker, shared: new Set(), met: new Set() };
		const others = () => [...this.commands].filter(c => c !== command && c.worker !== worker);
		if (runs) {
			for (const c of others()) {
				c.met.add(worker);
				command.met.add(c.worker);
			}
			this.commands.add(command);
		}
		// (an id that is not known here is of a command nobody left in the background: it is among `commands`)
		const whose = (ids: readonly string[] = []) => ids.map(id => id === ANOTHER_RUN ? id : this.background.get(id)).filter(w => w !== undefined && w !== worker) as string[];
		const mine = (path: string) => {
			const file = this.key(path);
			// (a call that still runs may have written the file already)
			return !this.changedByOthers(worker, file, from) && !this.calls.some(c => c.running && c.worker !== worker && c.files.has(file));
		};
		return {
			own: paths => {
				const own = paths.filter(p => mine(p) || command.shared.has(this.key(p)));
				others().forEach(c => own.forEach(p => c.shared.add(this.key(p))));
				return own;
			},
			sure: paths => others().length ? [] : paths.filter(mine),
			others: ids => [...new Set([...others().map(c => c.worker), ...whose(ids)])],
			met: ids => [...new Set([...command.met, ...whose(ids)])],
			end: () => { this.commands.delete(command); }
		};
	}

	/** A command of this worker works on in the background: `result` names it (background_id). */
	noteBackground(worker: string, args: Readonly<Record<string, unknown>>, result: string): void {
		const id = backgroundIdOf(args, result);
		if (id) {
			this.background.set(id, worker);
		}
	}

	private note(worker: string, files: Iterable<string>, whole: boolean): void {
		this.count++;
		for (const file of files) {
			this.setLast(this.changed, file, worker, this.count);
			if (whole) {
				this.setLast(this.known, file, worker, this.count);
			}
		}
	}

	private setLast(map: Map<string, Map<string, number>>, file: string, worker: string, at: number): void {
		getOrSet(map, file, new Map<string, number>()).set(worker, at);
	}

	private changedByOthers(worker: string, file: string, since: number): boolean {
		return [...this.changed.get(file) ?? []].some(([w, at]) => w !== worker && at > since);
	}

	/** Why the worker may not replace or delete these files. */
	private outdated(worker: string, paths: readonly string[]): string | undefined {
		const lines = paths.flatMap(p => {
			const known = this.known.get(this.key(p))?.get(worker);
			if (!this.changedByOthers(worker, this.key(p), known ?? 0)) {
				return [];
			}
			const why = known === undefined ? NEVER_READ : CHANGED_SINCE;
			return [paths.length > 1 ? `${p}: ${why}` : why];
		});
		return lines.join('\n') || undefined;
	}

	/** One name for one file, however a call or a result writes its path. */
	private key(path: string): string {
		return (normalizeLocation(path, this.flavor, this.folder()) ?? String(path).trim())
			// macOS: /tmp and /var are links into /private, and a result names the real path
			.replace(/^\/private(?=\/(?:tmp|var)\/)/, '')
			.normalize('NFC');
	}
}

/** Whether a call may write files that it does not tell the file tools of: a component, a command that can do more than read. */
export function mayWriteFiles(tool: string, args: Readonly<Record<string, unknown>>): boolean {
	return tool === RUN_COMPONENT_TOOL || (tool === RUN_COMMAND_TOOL && (typeof args.command !== 'string' || classifyCommand(args.command, isWindows).kind !== 'read'));
}

/** The result of a tool call that failed, was refused or was not run. */
function didNothing(result: unknown): boolean {
	const r = result as { readonly isError?: boolean; readonly blocked?: unknown; readonly notRun?: unknown } | undefined;
	return !!(r?.isError || r?.blocked || r?.notRun);
}
