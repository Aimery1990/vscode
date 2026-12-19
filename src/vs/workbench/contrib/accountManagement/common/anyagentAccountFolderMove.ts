/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { ANYAGENT_ACCOUNTS_SUBFOLDER, NOT_SIGNED_IN_FOLDER, OLD_SIGNED_OUT_FOLDER } from '../../customModules/common/anyagentAccountData.js';

/*
 * CI-199 (ANYAG-0865): account folders are named by the e-mail (`accounts/someone@example.com/`, before:
 * `accounts/<16 hex characters>/`); the account's folder of chat images too (`agentCentralChatImages/<e-mail>/`, before:
 * `acct-<16 hex>`); the signed-out folder is `accounts/not_signed_in/` (before: `accounts/signed-out/`).
 *
 * The account switch runs this when a sign-in is confirmed. One rename per folder (same disk: a rename is atomic, the
 * data never exists half here and half there). Safe to run again: an old folder that is gone means it was done.
 * Half-done (both the old and the new folder exist, e.g. another window wrote into the old one after the rename): each
 * file of the old folder that the new one lacks is moved over; a file the new one has with the same bytes is dropped
 * from the old one; a file that differs is NEVER overwritten: it stays in the old folder, the old folder stays, and the
 * result names it (logged). Empty old folders are removed.
 */

export interface IFolderMoveResult {
	/** none: nothing to move; renamed: the old folder got the new name; merged: both existed, the old one is empty now and gone; conflict: files differ, the old folder stays. */
	readonly action: 'none' | 'renamed' | 'merged' | 'conflict';
	readonly from: URI;
	readonly to: URI;
	/** Files moved one by one (merge). */
	readonly moved: number;
	/** Files of the old folder that differ from the new one's (paths relative to the old folder); left where they are. */
	readonly conflicts: readonly string[];
}

async function sameBytes(fileService: IFileService, a: URI, b: URI): Promise<boolean> {
	try {
		const [x, y] = await Promise.all([fileService.readFile(a), fileService.readFile(b)]);
		return x.value.byteLength === y.value.byteLength && x.value.toString() === y.value.toString();
	} catch {
		return false;
	}
}

async function mergeInto(fileService: IFileService, from: URI, to: URI, rel: string, out: { moved: number; conflicts: string[] }): Promise<void> {
	const stat = await fileService.resolve(from);
	if (!stat.isDirectory) {
		if (!(await fileService.exists(to))) {
			await fileService.move(from, to, false);
			out.moved++;
		} else if (await sameBytes(fileService, from, to)) {
			await fileService.del(from);
		} else {
			out.conflicts.push(rel);
		}
		return;
	}
	for (const child of stat.children ?? []) {
		await mergeInto(fileService, child.resource, URI.joinPath(to, child.name), rel ? `${rel}/${child.name}` : child.name, out);
	}
	if (((await fileService.resolve(from)).children ?? []).length === 0) {
		await fileService.del(from, { recursive: true });
	}
}

/** Renames `from` to `to` (or merges a half-done move; see above). */
export async function moveFolderSafely(fileService: IFileService, from: URI, to: URI): Promise<IFolderMoveResult> {
	if (from.toString() === to.toString() || !(await fileService.exists(from))) {
		return { action: 'none', from, to, moved: 0, conflicts: [] };
	}
	if (!(await fileService.exists(to))) {
		await fileService.move(from, to, false);
		return { action: 'renamed', from, to, moved: 0, conflicts: [] };
	}
	const out = { moved: 0, conflicts: [] as string[] };
	await mergeInto(fileService, from, to, '', out);
	return { action: out.conflicts.length ? 'conflict' : 'merged', from, to, moved: out.moved, conflicts: out.conflicts };
}

export interface IAccountFolderMove {
	readonly account: IFolderMoveResult;
	readonly chatImages?: IFolderMoveResult;
	readonly signedOut: IFolderMoveResult;
}

/**
 * CI-199: `accounts/<accountKey>` -> `accounts/<folder>`, `<chatImagesRoot>/acct-<accountKey>` -> `<chatImagesRoot>/<folder>`,
 * `accounts/signed-out` -> `accounts/not_signed_in`. `base` is the AnyAgent folder (default ~/.anyagent).
 */
export async function moveAccountFolders(fileService: IFileService, base: URI, accountKey: string, folder: string, chatImagesRoot?: URI): Promise<IAccountFolderMove> {
	const accounts = URI.joinPath(base, ANYAGENT_ACCOUNTS_SUBFOLDER);
	const account = await moveFolderSafely(fileService, URI.joinPath(accounts, accountKey), URI.joinPath(accounts, folder));
	const chatImages = chatImagesRoot ? await moveFolderSafely(fileService, URI.joinPath(chatImagesRoot, `acct-${accountKey}`), URI.joinPath(chatImagesRoot, folder)) : undefined;
	const signedOut = await moveFolderSafely(fileService, URI.joinPath(accounts, OLD_SIGNED_OUT_FOLDER), URI.joinPath(accounts, NOT_SIGNED_IN_FOLDER));
	return { account, ...(chatImages ? { chatImages } : {}), signedOut };
}

/** One line per folder that changed (for the log; folder paths only, never file contents). */
export function describeAccountFolderMove(m: IAccountFolderMove): string[] {
	const lines: string[] = [];
	for (const r of [m.account, m.chatImages, m.signedOut]) {
		if (!r || r.action === 'none') {
			continue;
		}
		lines.push(r.action === 'renamed' ? `renamed ${r.from.fsPath} to ${r.to.fsPath}`
			: r.action === 'merged' ? `moved ${r.moved} file(s) from ${r.from.fsPath} into ${r.to.fsPath} (both existed); the old folder is gone`
				: `moved ${r.moved} file(s) from ${r.from.fsPath} into ${r.to.fsPath}; ${r.conflicts.length} file(s) differ and stay in the old folder (nothing was overwritten): ${r.conflicts.slice(0, 10).join(', ')}`);
	}
	return lines;
}
