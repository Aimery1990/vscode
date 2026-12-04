/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../base/common/uri.js';
import { dirname } from '../../../../base/common/resources.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { computeTicketPath } from '../common/ticketRelations.js';

/*
 * Ticket paths and relations on disk (CI-118): the IO side of `common/ticketRelations.ts`, shared by the AI ticket
 * tools (TicketDataEngine) and the Workspaces UI.
 */

const WORKSPACE_TYPE_RE = /^-\s*\*\*(?:Ticket Type|Entity Type)\*\*:\s*workspace\s*$/im;

async function readText(fileService: IFileService, uri: URI): Promise<string | undefined> {
	try {
		return (await fileService.readFile(uri)).value.toString();
	} catch {
		return undefined;
	}
}

/**
 * The workspace root folder of a ticket folder: the nearest folder (the folder itself or an ancestor) whose ticket.md
 * says `Ticket Type: workspace` (or that has a legacy `.agents/workspace.md`); else the highest ancestor with a
 * ticket.md; undefined when no folder on the way has one.
 */
export async function findTicketWorkspaceRoot(fileService: IFileService, folderUri: URI): Promise<URI | undefined> {
	let curr: URI | undefined = folderUri;
	let highest: URI | undefined;
	for (let i = 0; curr && i < 64; i++) {
		const content = await readText(fileService, URI.joinPath(curr, '.agents', 'ticket.md')) ?? await readText(fileService, URI.joinPath(curr, 'ticket.md'));
		if (content !== undefined) {
			if (WORKSPACE_TYPE_RE.test(content)) {
				return curr;
			}
			highest = curr;
		} else if (await fileService.exists(URI.joinPath(curr, '.agents', 'workspace.md'))) {
			return curr;
		}
		const parent = dirname(curr);
		if (parent.path === curr.path) {
			break;
		}
		curr = parent;
	}
	return highest;
}

/**
 * The Ticket Path of a ticket folder (see `computeTicketPath`), relative to `workspaceRoot` when given, else to the
 * workspace root found on disk; undefined when the folder is not inside a workspace.
 */
export async function resolveTicketPath(fileService: IFileService, folderUri: URI, workspaceRoot?: URI): Promise<string | undefined> {
	const root = workspaceRoot ?? await findTicketWorkspaceRoot(fileService, folderUri);
	return root ? computeTicketPath(root.path, folderUri.path) : undefined;
}
