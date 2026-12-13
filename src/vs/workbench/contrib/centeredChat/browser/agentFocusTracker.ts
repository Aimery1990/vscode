/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Emitter } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { EditorInput } from '../../../common/editor/editorInput.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { readFileRange } from '../../workspacesExplorer/common/ticketMdRead.js';
import { AgentFocusView, agentFocusKey, IAgentFocusSelection, IAgentFocusService, IAgentTabFocus, isEmptySelection, selectionSignature } from '../common/agentFocusContext.js';

/** The ticket folder an editor input shows (a workflow canvas, a Sub-Workflow canvas or a ticket page). */
interface ITicketEditorInputLike {
	readonly workflowUri?: unknown;
	readonly entityUri?: unknown;
	readonly previewModule?: unknown;
	readonly isPureDiagram?: unknown;
	readonly diagramUri?: unknown;
}

/** The ticket folder and the default view of an editor input; undefined for other editors (files, settings, previews). */
export function ticketFolderOfInput(input: EditorInput | undefined): { folder: URI; view: AgentFocusView } | undefined {
	if (!input) {
		return undefined;
	}
	const like = input as unknown as ITicketEditorInputLike;
	if (like.isPureDiagram || like.diagramUri) {
		return undefined;
	}
	if (URI.isUri(like.workflowUri)) {
		return { folder: like.workflowUri, view: 'workflow' };
	}
	if (URI.isUri(like.entityUri) && !like.previewModule) {
		return { folder: like.entityUri, view: 'details' };
	}
	return undefined;
}

function mdLine(text: string, key: string): string | undefined {
	const m = text.match(new RegExp(`^-\\s*\\*\\*${key}\\*\\*:\\s*(.+)$`, 'm'));
	const v = m?.[1]?.trim();
	return v && v !== 'None' ? v : undefined;
}

/**
 * CI-147: the chips of Agent Central in the side bar: the current tab (follows the active editor unless pinned; the user
 * can remove it until the next tab switch) and the selection in it (from {@link IAgentFocusService}; the user can remove
 * it until it changes).
 */
export class AgentFocusTracker extends Disposable {
	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;

	private _active: IAgentTabFocus | undefined;
	private _pinned: IAgentTabFocus | undefined;
	private _removedTabKey: string | undefined;
	private _removedSelection: string | undefined;
	private readonly _infoCache = new Map<string, { ticketId: string; title?: string; workspaceId?: string }>();
	private _seq = 0;

	constructor(
		@IEditorService private readonly _editorService: IEditorService,
		@IFileService private readonly _fileService: IFileService,
		@IAgentFocusService private readonly _focusService: IAgentFocusService
	) {
		super();
		this._register(this._editorService.onDidActiveEditorChange(() => this._followActiveEditor()));
		this._register(this._focusService.onDidChange(key => {
			const tab = this._pinned ?? this._active;
			if (tab && tab.folder === key) {
				this._onDidChange.fire();
			}
		}));
		this._followActiveEditor();
	}

	/** The tab chip: the pinned tab, else the active editor's ticket (unless the user removed it). */
	get tab(): IAgentTabFocus | undefined {
		const tab = this._pinned ?? (this._active && this._active.folder !== this._removedTabKey ? this._active : undefined);
		if (!tab) {
			return undefined;
		}
		const view = this._focusService.getView(tab.folder) ?? tab.view;
		return view === tab.view ? tab : { ...tab, view };
	}

	get pinned(): boolean {
		return !!this._pinned;
	}

	/** The selection chip: the selection of the tab's ticket (unless the user removed it). */
	get selection(): IAgentFocusSelection | undefined {
		const tab = this.tab;
		const sel = tab ? this._focusService.getSelection(tab.folder) : undefined;
		return !sel || isEmptySelection(sel) || selectionSignature(sel) === this._removedSelection ? undefined : sel;
	}

	setPinned(pinned: boolean): void {
		if (pinned) {
			this._pinned = this.tab;
		} else {
			this._pinned = undefined;
		}
		this._onDidChange.fire();
	}

	/** "x" on the tab chip: no tab (and no selection) is sent until the user switches tabs. */
	removeTab(): void {
		const tab = this.tab;
		this._pinned = undefined;
		this._removedTabKey = tab?.folder ?? this._active?.folder;
		this._onDidChange.fire();
	}

	/** "x" on the selection chip: this selection is not sent; a new selection shows again. */
	removeSelection(): void {
		this._removedSelection = selectionSignature(this.selection);
		this._onDidChange.fire();
	}

	/** A Build with AI / ticket AI button opened the chat on this ticket: it is the tab chip again. */
	restoreTab(): void {
		this._removedTabKey = undefined;
		this._onDidChange.fire();
	}

	private async _followActiveEditor(): Promise<void> {
		const seq = ++this._seq;
		const found = ticketFolderOfInput(this._editorService.activeEditor);
		if (!found) {
			if (this._active) {
				this._active = undefined;
				this._removedTabKey = undefined;
				this._onDidChange.fire();
			}
			return;
		}
		const key = agentFocusKey(found.folder);
		const info = await this._readInfo(found.folder, key);
		if (seq !== this._seq) {
			return;
		}
		if (this._active?.folder !== key) {
			this._removedTabKey = undefined;
		}
		this._active = { folder: key, ticketId: info.ticketId, ...(info.title ? { title: info.title } : {}), ...(info.workspaceId ? { workspaceId: info.workspaceId } : {}), view: found.view };
		this._onDidChange.fire();
	}

	private async _readInfo(folder: URI, key: string): Promise<{ ticketId: string; title?: string; workspaceId?: string }> {
		const cached = this._infoCache.get(key);
		if (cached) {
			return cached;
		}
		const fallback = folder.path.split('/').filter(Boolean).pop() || key;
		let ticketId = fallback;
		let workspaceId: string | undefined;
		let title: string | undefined;
		try {
			const text = (await readFileRange(this._fileService, URI.joinPath(folder, '.agents', 'ticket.md'), { length: 8192 })).value.toString();
			ticketId = mdLine(text, 'Ticket ID') ?? fallback;
			workspaceId = mdLine(text, 'Workspace ID');
		} catch { /* not a ticket folder: its name */ }
		try {
			const text = (await readFileRange(this._fileService, URI.joinPath(folder, '.agents', 'README.md'), { length: 8192 })).value.toString();
			title = mdLine(text, 'Title');
		} catch { /* no title */ }
		const info = { ticketId, ...(title ? { title } : {}), ...(workspaceId ? { workspaceId } : {}) };
		this._infoCache.set(key, info);
		return info;
	}

	/** The title may have changed (the user renamed the ticket): read it again next time. */
	refreshInfo(): void {
		this._infoCache.clear();
		void this._followActiveEditor();
	}
}
