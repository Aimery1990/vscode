/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { parseTicketMdValues } from '../common/ticketCustomValues.js';

/**
 * UI-263: the state of the ticket's files an open page shows, compared with the disk every few seconds.
 *
 * The page relied on the file watcher alone. On macOS its events come from a system service (fseventsd) that can
 * deliver them 10 to 30 seconds late or not at all, so what another program wrote stayed invisible.
 */

/** How often an open, visible page looks at its files. */
export const TICKET_FILE_CHECK_MS = 2000;

/** The state (etag; undefined: missing) of each file. */
export type TicketFileState = ReadonlyMap<string, string | undefined>;

export async function readTicketFileState(fileService: IFileService, files: readonly (URI | undefined)[]): Promise<Map<string, string | undefined>> {
	const state = new Map<string, string | undefined>();
	await Promise.all(files.map(async uri => {
		if (uri) {
			let etag: string | undefined;
			try { etag = (await fileService.stat(uri)).etag; } catch { etag = undefined; }
			state.set(uri.toString(), etag);
		}
	}));
	return state;
}

/** The files of `shown` that are in another state in `now`. */
export function changedTicketFiles(shown: TicketFileState, now: TicketFileState): URI[] {
	return [...shown].filter(([key, etag]) => now.has(key) && now.get(key) !== etag).map(([key]) => URI.parse(key));
}

/**
 * The attributes of a ticket.md (everything but the component values and the time stamps), to compare two versions.
 * A quiet save of the page keeps what others changed there, but the page does not show it yet.
 */
export function ticketMdAttributes(ticketContent: string): string {
	const skipped = new Set(['Last Updated At', 'Last Updated By', 'Self Defined Data Value', 'Self Defined Data Structure']);
	return JSON.stringify(Object.entries(parseTicketMdValues(ticketContent).metadata).filter(([key]) => !skipped.has(key)).sort(([a], [b]) => a < b ? -1 : 1));
}
