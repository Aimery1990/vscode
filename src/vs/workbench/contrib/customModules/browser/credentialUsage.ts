/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { parseCredentialRefs } from '../common/credentialVault.js';

/** Where a credential is referenced: one count per reference (one component setting). */
export interface ICredentialUsage {
	readonly count: number;
	readonly files: readonly string[];
}

/** Counts the references to `titles` (current and earlier titles of one entry, case ignored) in a text. */
export function countCredentialRefsInText(text: string, titles: readonly string[]): number {
	const wanted = new Set(titles.map(t => t.trim().toLowerCase()));
	return parseCredentialRefs(text).filter(r => wanted.has(r.title.toLowerCase())).length;
}

const SKIPPED_DIRS = new Set(['node_modules', '.git', 'attachments', 'backups', 'entity_type_history', 'workflow_history', '__pycache__', '.venv', 'venv']);
const SCANNED_FILE = /\.(ya?ml|json|md)$/i;
const MAX_FILES = 8000;
const MAX_FILE_BYTES = 4 * 1024 * 1024;
const MAX_DEPTH = 10;

/**
 * Read-only scan of template / ticket / workflow files under `roots` for references to a credential (the
 * "used by N components" warning before a delete). Bounded (file count, depth, size); never reads secret storage.
 */
export async function findCredentialUsages(fileService: IFileService, roots: readonly URI[], titles: readonly string[]): Promise<ICredentialUsage> {
	let count = 0;
	let scanned = 0;
	const files: string[] = [];
	const seen = new Set<string>();
	const visit = async (dir: URI, depth: number): Promise<void> => {
		if (depth > MAX_DEPTH || scanned >= MAX_FILES || seen.has(dir.toString())) {
			return;
		}
		seen.add(dir.toString());
		let stat;
		try {
			stat = await fileService.resolve(dir);
		} catch {
			return;
		}
		if (!stat.isDirectory) {
			return;
		}
		for (const child of stat.children ?? []) {
			if (scanned >= MAX_FILES) {
				return;
			}
			if (child.isDirectory) {
				if (!SKIPPED_DIRS.has(child.name) && !child.name.startsWith('backups_')) {
					await visit(child.resource, depth + 1);
				}
				continue;
			}
			if (!SCANNED_FILE.test(child.name) || (child.size ?? 0) > MAX_FILE_BYTES) {
				continue;
			}
			scanned++;
			try {
				const text = (await fileService.readFile(child.resource)).value.toString();
				if (!text.includes('credential:')) {
					continue;
				}
				const n = countCredentialRefsInText(text, titles);
				if (n > 0) {
					count += n;
					files.push(child.resource.fsPath);
				}
			} catch {
				// unreadable file: skip
			}
		}
	};
	for (const root of roots) {
		await visit(root, 0);
	}
	return { count, files };
}
