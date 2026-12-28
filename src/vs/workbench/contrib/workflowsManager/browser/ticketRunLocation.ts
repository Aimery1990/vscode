/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { FileOperation, IFileService } from '../../../../platform/files/common/files.js';
import { ticketFolderOfFile } from '../../workspacesExplorer/browser/ticketFieldFiles.js';
import { ticketRunKey } from '../common/ticketRunActivity.js';
import { movedTicketPath } from '../common/ticketRunHistory.js';
import { findTicketFolderById } from './ticketRunActivityService.js';

/**
 * CI-243: where the ticket of a run in progress is NOW. A run reads its ticket at the start; the ticket may be moved
 * or renamed while it runs (the Workspaces tree, an AI tool, Finder, `mv`). Every file the run writes into the ticket
 * (ticket.md, card values in `.agents/fields`, last_run.json, the work log, attachments, the Freestyle structure)
 * goes to the place {@link resolve} gives, never to the place the run started in: a write there would create an empty
 * copy of the old folder and the results would be missing from the moved ticket.
 * - moves made in the app (any file service move) are followed at once (the same events CI-243's run records follow);
 * - a move made outside the app is found by the ticket's Ticket ID in its workspace when the ticket is not where it was;
 * - a ticket that is gone (deleted, or moved out of its workspace) gives undefined: the run writes nothing.
 */
export class TicketRunLocation extends Disposable {
	private _entity: URI;

	constructor(
		private readonly _fileService: IFileService,
		entity: URI,
		private readonly _ticketId: string,
		private readonly _workspace: URI | undefined,
		/** Told the ticket's new place (the same kind of URI the run started with: the folder, or its ticket.md). */
		private readonly _onMove?: (moved: URI) => void
	) {
		super();
		this._entity = entity;
		// (a test double of the file service may have no operation events: then only resolve() finds a moved ticket)
		if (typeof _fileService.onDidRunOperation === 'function') {
			this._register(_fileService.onDidRunOperation(e => {
				if (e.isOperation(FileOperation.MOVE)) {
					this._moved(ticketRunKey(e.resource), ticketRunKey(e.target.resource));
				}
			}));
		}
	}

	/** The ticket as the run knows it now (folder or ticket.md, like the URI it started with). */
	get current(): URI {
		return this._entity;
	}

	/** The ticket folder now. */
	get folder(): URI {
		return folderOf(this._entity);
	}

	/**
	 * The ticket's current place, checked on disk: where it was last known when its ticket.md is there, else the folder
	 * of its workspace whose ticket.md has its Ticket ID (moved outside the app); undefined when it is gone.
	 */
	async resolve(): Promise<URI | undefined> {
		const folder = this.folder;
		if (await this._fileService.exists(URI.joinPath(folder, '.agents', 'ticket.md'))) {
			return this._entity;
		}
		if (!this._workspace || !this._ticketId) {
			return undefined;
		}
		const found = await findTicketFolderById(this._fileService, this._workspace, this._ticketId, { requireRuns: false });
		if (!found) {
			return undefined;
		}
		this._moved(ticketRunKey(folder), found);
		return this._entity;
	}

	/** The folder `from` is now `to` (both ticketRunKey strings): the ticket follows when it is that folder or inside it. */
	private _moved(from: string, to: string): void {
		if (!from || from === to) {
			return;
		}
		const moved = movedTicketPath(this._entity.toString(), from, to);
		if (moved) {
			this._entity = URI.parse(moved);
			this._onMove?.(this._entity);
		}
	}
}

function folderOf(entity: URI): URI {
	return entity.path.endsWith('.md') ? ticketFolderOfFile(entity) : entity;
}
