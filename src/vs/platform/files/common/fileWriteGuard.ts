/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { IDisposable, toDisposable } from '../../../base/common/lifecycle.js';
import { URI } from '../../../base/common/uri.js';

/** The kinds of changes the {@link IFileService} asks the write guards about. */
export type FileWriteOperation = 'write' | 'createFolder' | 'delete' | 'move' | 'copy' | 'clone';

/**
 * A guard asked before every change the file service makes (write, create folder, delete, move / copy / clone target,
 * move source). It throws (or returns a rejected promise) to refuse the change; the error reaches the caller unchanged.
 * Guards must be cheap in the common case: they run for every file service write of the window.
 */
export type FileWriteGuard = (resource: URI, operation: FileWriteOperation) => void | Promise<void>;

const guards = new Set<FileWriteGuard>();

/**
 * Registers a guard for the file service writes of this process (AnyAgent UI-40: no AnyAgent data is changed while
 * the signed-in user is not confirmed). The guard list is process wide because the file service is created before any
 * workbench service; nothing is guarded while no guard is registered (e.g. node test harnesses).
 */
export function registerFileWriteGuard(guard: FileWriteGuard): IDisposable {
	guards.add(guard);
	return toDisposable(() => guards.delete(guard));
}

/**
 * Asks every registered guard about a change. Returns undefined right away when no guard is registered (the file service
 * then does not await anything), otherwise a promise that rejects with the first refusal.
 */
export function checkFileWriteGuards(resource: URI, operation: FileWriteOperation): Promise<void> | undefined {
	if (guards.size === 0) {
		return undefined;
	}
	const pending = Array.from(guards);
	return (async () => {
		for (const guard of pending) {
			await guard(resource, operation);
		}
	})();
}
