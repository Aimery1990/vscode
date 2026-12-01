/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../base/common/uri.js';
import { IFileService, IFileStatWithMetadata } from '../../../../platform/files/common/files.js';

/**
 * CI-109: which file changes the ticket page made itself.
 *
 * The page used to ignore EVERY file change for a few seconds after one of its own saves, so a run from another
 * process (CLI, a second window) that wrote the ticket in that window was never shown. Now the page's writes go
 * through {@link OwnFileWrites.wrap}, which records the etag (mtime + size) each write left; a changed file whose
 * current etag is one of them is the page's own write, any other state of the file is someone else's change.
 */

const DELETED = '<deleted>';

export class OwnFileWrites {
	private readonly _written = new Map<string, { etags: string[]; at: number }>();
	private _inFlight = 0;
	private _idleWaiters: Array<() => void> = [];

	constructor(private readonly _ttlMs = 10 * 60 * 1000, private readonly _now: () => number = () => Date.now(), private readonly _maxPerFile = 16) { }

	/** Records that the page's write left `resource` in the state `etag` (undefined: the page deleted it). */
	note(resource: URI, etag: string | undefined): void {
		const key = resource.toString();
		const entry = this._written.get(key) ?? { etags: [], at: 0 };
		entry.etags.push(etag ?? DELETED);
		if (entry.etags.length > this._maxPerFile) {
			entry.etags.splice(0, entry.etags.length - this._maxPerFile);
		}
		entry.at = this._now();
		this._written.set(key, entry);
	}

	/** Whether the current state of `resource` (its etag; undefined: missing) is one the page's own writes left. */
	isOwn(resource: URI, etag: string | undefined): boolean {
		const key = resource.toString();
		const entry = this._written.get(key);
		if (!entry) {
			return false;
		}
		if (this._now() - entry.at > this._ttlMs) {
			this._written.delete(key);
			return false;
		}
		return entry.etags.includes(etag ?? DELETED);
	}

	/** True while a write through {@link wrap} is in progress. */
	get busy(): boolean {
		return this._inFlight > 0;
	}

	/** Resolves when no write through {@link wrap} is in progress. */
	whenIdle(): Promise<void> {
		return this._inFlight === 0 ? Promise.resolve() : new Promise(resolve => this._idleWaiters.push(resolve));
	}

	/** Runs a write and records the state it left. */
	async track<T>(resource: URI, write: () => Promise<T>, etagOf: (result: T) => string | undefined): Promise<T> {
		this._inFlight++;
		try {
			const result = await write();
			this.note(resource, etagOf(result));
			return result;
		} finally {
			this._inFlight--;
			if (this._inFlight === 0) {
				const waiters = this._idleWaiters;
				this._idleWaiters = [];
				waiters.forEach(w => w());
			}
		}
	}

	/** The file service for the page's own writes: writeFile / createFile / del are recorded, everything else passes through. */
	wrap(fileService: IFileService): IFileService {
		const writeFile: IFileService['writeFile'] = (resource, bufferOrReadableOrStream, options) =>
			this.track(resource, () => fileService.writeFile(resource, bufferOrReadableOrStream, options), (s: IFileStatWithMetadata) => s.etag);
		const createFile: IFileService['createFile'] = (resource, bufferOrReadableOrStream, options) =>
			this.track(resource, () => fileService.createFile(resource, bufferOrReadableOrStream, options), (s: IFileStatWithMetadata) => s.etag);
		const del: IFileService['del'] = (resource, options) =>
			this.track(resource, () => fileService.del(resource, options), () => undefined);
		const overrides: Partial<Record<keyof IFileService, unknown>> = { writeFile, createFile, del };
		return new Proxy(fileService, {
			get: (target, prop) => {
				const own = typeof prop === 'string' ? Reflect.get(overrides, prop) : undefined;
				if (own) {
					return own;
				}
				const value = Reflect.get(target, prop);
				return typeof value === 'function' ? value.bind(target) : value;
			}
		});
	}
}
