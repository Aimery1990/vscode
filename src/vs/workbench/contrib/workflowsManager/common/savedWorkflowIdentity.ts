/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { readTicketReadmeDescription } from '../../workspacesExplorer/common/ticketDescription.js';
import { readFileRange } from '../../workspacesExplorer/common/ticketMdRead.js';

/**
 * CI-241 (ANYAG-1001): the Workflows list keeps, for a workflow that is not in a managed workspace, only its location
 * (`workflowsManager.savedWorkflows` in storage). Its ID, title, description and workspace name are read from the
 * workflow ticket's own files each time the list is built, so renaming the ticket (or its folder) shows at once.
 * Before, the stored copy of the name was shown and never updated.
 */

export interface IWorkflowTicketIdentity {
	readonly ticketId?: string;
	readonly title?: string;
	readonly description?: string;
}

function topLine(text: string, re: RegExp): string | undefined {
	const m = text.match(re);
	const v = m?.[1]?.trim().replace(/^[`'"]+|[`'"]+$/g, '');
	return v && v !== 'None' ? v : undefined;
}

/** The ID, title and description of a ticket, from its ticket.md and README.md texts (README first for the title). */
export function parseWorkflowTicketIdentity(ticketMd: string | undefined, readme: string | undefined): IWorkflowTicketIdentity {
	const idRe = /^-\s+\*\*(?:Ticket|Entity)\s+ID\*\*:\s*([^\r\n]+)/im;
	const titleRe = /^-\s+\*\*Title\*\*:\s*([^\r\n]+)/im;
	const ticketId = topLine(ticketMd || '', idRe) ?? topLine(readme || '', idRe);
	const title = topLine(readme || '', titleRe) ?? topLine(ticketMd || '', titleRe) ?? (readme ? topLine(readme, /^#\s+([^\r\n]+)/m) : undefined);
	const desc = readTicketReadmeDescription(readme);
	return {
		...(ticketId ? { ticketId } : {}),
		...(title ? { title } : {}),
		...(desc && desc !== 'None' ? { description: desc } : {})
	};
}

async function readHead(fileService: IFileService, uris: URI[]): Promise<string | undefined> {
	for (const uri of uris) {
		try {
			return (await readFileRange(fileService, uri, { length: 8192 })).value.toString();
		} catch {
			// not there: try the next place
		}
	}
	return undefined;
}

/** Reads a ticket folder's identity from its files (`.agents/ticket.md`, `.agents/README.md`, or the same at the top). */
export async function readWorkflowTicketIdentity(fileService: IFileService, folder: URI): Promise<IWorkflowTicketIdentity> {
	const agents = URI.joinPath(folder, '.agents');
	const ticketMd = await readHead(fileService, [URI.joinPath(agents, 'ticket.md'), URI.joinPath(folder, 'ticket.md')]);
	const readme = await readHead(fileService, [URI.joinPath(agents, 'README.md'), URI.joinPath(folder, 'README.md')]);
	return parseWorkflowTicketIdentity(ticketMd, readme);
}

/** The name of a folder (its last path part, decoded; a canvas file's name without `.json` / `.workflow`). */
export function folderDisplayName(uri: URI): string {
	const base = uri.path.split('/').filter(Boolean).pop() || '';
	let name = base;
	try {
		name = decodeURIComponent(base);
	} catch { }
	return name.replace(/\.workflow\.json$|\.flowchart\.json$|\.diagram\.json$|\.workflow$|\.json$/, '') || 'Workflow';
}
