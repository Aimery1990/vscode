/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { setFreestyleCardRenameHandler } from '../../customModules/common/freestyleTicket.js';
import { TicketChangeActorInput } from '../common/ticketChangeLog.js';
import { ICardIdentity, ICardValueKeyMove, planCardValueKeyMoves, renameCardValueKeysInTicketMd } from '../common/ticketCardValueKeys.js';
import { parseTicketMdValues } from '../common/ticketCustomValues.js';
import { ticketFieldValueForFile } from '../common/ticketFieldReferences.js';
import { writeTicketFile } from './ticketChangeRecorder.js';
import { readTicketFileResolved } from './ticketFieldFiles.js';

/*
 * CI-242: the IO side of `common/ticketCardValueKeys.ts`: moves values written under a card's old title (or its id) to
 * the card's current title in ticket.md, through the shared ticket write path (recorded in the work log).
 */

async function readRaw(fileService: IFileService, uri: URI): Promise<string | undefined> {
	try {
		return (await fileService.readFile(uri)).value.toString();
	} catch {
		return undefined;
	}
}

/** The ticket.md of a ticket folder: `.agents/ticket.md`, else the legacy one in the folder. */
async function ticketMdOf(fileService: IFileService, ticketFolder: URI): Promise<URI | undefined> {
	for (const uri of [URI.joinPath(ticketFolder, '.agents', 'ticket.md'), URI.joinPath(ticketFolder, 'ticket.md')]) {
		if (await fileService.exists(uri)) {
			return uri;
		}
	}
	return undefined;
}

/**
 * Gives every value in `ticketMdUri` the current title of its card (`cards`: the ticket's structure). Returns the moves
 * made (none: the file is not written).
 */
export async function repairTicketCardValueKeys(fileService: IFileService, ticketMdUri: URI, cards: readonly ICardIdentity[], actor: TicketChangeActorInput = 'System'): Promise<ICardValueKeyMove[]> {
	const raw = await readRaw(fileService, ticketMdUri);
	if (raw === undefined) {
		return [];
	}
	const rawKeys = Object.keys(parseTicketMdValues(raw).custom);
	const moves = planCardValueKeyMoves(rawKeys, cards);
	if (moves.length === 0) {
		return [];
	}
	const values = parseTicketMdValues(await readTicketFileResolved(fileService, ticketMdUri, { form: 'exact' })).custom;
	const next = renameCardValueKeysInTicketMd(raw, moves, values, v => ticketFieldValueForFile('ticket.md', v));
	if (next === raw) {
		return [];
	}
	await writeTicketFile(fileService, ticketMdUri, next, actor);
	return moves;
}

/** CI-242: a Freestyle structure save that renamed cards moves their values (see `writeFreestyleSchema`). */
setFreestyleCardRenameHandler(async (fileService, ticketFolder, cards) => {
	const uri = await ticketMdOf(fileService, ticketFolder);
	if (uri) {
		await repairTicketCardValueKeys(fileService, uri, cards, 'System');
	}
});
