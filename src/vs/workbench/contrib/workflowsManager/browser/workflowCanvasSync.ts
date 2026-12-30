/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * CI-100: an open workflow / Sub-Workflow canvas and its file on disk.
 *
 * Part 1 (auto-refresh): the canvas watches its file. When the file changes from somewhere else (AI tools, extract,
 * migration, scripts, another window), the canvas reloads it, silently with an "Updated from outside" note when it has
 * no unsaved edits; with unsaved edits it asks "Reload (discard my edits)" / "Keep mine (overwrite)" and saves nothing
 * until the user chooses. Its own writes are recognised (by content) and ignored.
 *
 * Part 2 (lock): the "Lock" / "Unlock" button, the "Locked" badge and the read-only canvas (no drag, no edit, no
 * delete) while it is locked. The lock itself is stored in the file (see workflowCanvasLock.ts).
 */

import { $, addDisposableListener, append, isHTMLElement, isSVGElement } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { DisposableStore, IDisposable } from '../../../../base/common/lifecycle.js';
import { dirname, isEqual } from '../../../../base/common/resources.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { URI } from '../../../../base/common/uri.js';
import { FileChangeType, IFileService } from '../../../../platform/files/common/files.js';
import { INotificationService, Severity } from '../../../../platform/notification/common/notification.js';
import { ICanvasLock, applyCanvasLock, canonicalCanvas, decideExternalCanvasChange, readCanvasLock } from '../common/workflowCanvasLock.js';
import { sameContent } from '../common/canvasHistory.js';
import { canvasTicketFolderOf, readCanvasTicketId, setCanvasLockFile } from './workflowCanvasLockGuard.js';

/** What the canvas editor gives the controller. */
export interface ICanvasSyncHost {
	readonly fileService: IFileService;
	readonly notificationService: INotificationService;
	/** The canvas file (`workflow_flowchart.json` / `sub_workflow.json`); `undefined` for none (pure diagrams have no lock). */
	fileUri(): URI | undefined;
	/** A Sub-Workflow canvas saves only nodes and links (no workflow settings). */
	isSubWorkflow(): boolean;
	/** The in-memory canvas (the object that is saved). */
	data(): object;
	/** An edit not written yet (an auto-save is scheduled, or was held back). */
	hasPendingSave(): boolean;
	/** The user is typing in an inline node editor. */
	hasActiveInlineEditor(): boolean;
	/** UI-265: the nodes the inline editors belong to (`undefined`: not known). */
	inlineEditedNodeIds?(): readonly string[] | undefined;
	/** Re-reads the file and redraws the canvas (local edits are dropped). */
	reloadFromDisk(): Promise<void>;
	/** Writes the in-memory canvas now (skipping the outside-change check once when `force`). */
	saveNow(force: boolean): Promise<void>;
	cancelPendingSave(): void;
	/** Before the lock changes: everything written (a Sub-Workflow: its queued writes done). */
	settleWrites(): Promise<void>;
	/** After the lock changed on disk (e.g. refresh the Sub-Workflow cache) and to redraw the toolbar / canvas. */
	onLockChanged(): Promise<void> | void;
	/** The signed-in account for `lockedBy`. */
	currentUser(): string;
}

interface ISharedFileState {
	/** Canonical content of the file as last loaded or written by an open canvas. */
	disk: string;
	/** Canonical content of the in-memory canvas when it last matched the file. */
	mem: string;
	/** Recent contents written by open canvases (their own writes, recognised when the change event comes in). */
	own: string[];
}

/** Elements that stay usable on a locked canvas (running, logs, zoom, approvals, playback, the lock controls). */
const LOCKED_ALLOWED_SELECTOR = [
	'[data-wf-lock-allow]', '.execution-section', '.workflow-log-drawer', '.workflow-display-inspector-panel', '.floating-zoom-btn',
	'.workflow-toolbar-header', '.workflow-inspector-collapse-btn', '.workflow-inspector-toggle-pill', '.node-human-approval-card',
	'.node-voice-speaker-btn', '.wf-subworkflow-floating-widget', '.wf-canvas-sync-banner', '.wf-canvas-lock-badge',
	// the ticket page shown in the canvas (Ticket Fields view): its fields are not the canvas, and it has Unlock too
	'.workflow-fields-view-container', '.entity-detail-editor'
].join(', ');

export class WorkflowCanvasSyncController implements IDisposable {
	/** One state per canvas file, shared by every open canvas of it (they share one in-memory canvas too). */
	private static readonly _shared = new Map<string, ISharedFileState>();

	private readonly _watch = new DisposableStore();
	private readonly _disposables = new DisposableStore();
	private readonly _bannerStore = new DisposableStore();
	private readonly _lockButtonStore = new DisposableStore();
	private _changeTimer: ReturnType<typeof setTimeout> | undefined;
	private _conflictPending = false;
	private _overlay: { badge: HTMLElement; note: HTMLElement; banner: HTMLElement } | undefined;
	private _noteTimer: ReturnType<typeof setTimeout> | undefined;
	private _lockBusy = false;
	/** CI-147: the Lock / Unlock button rendered last (re-rendered while busy, it must be enabled again afterwards). */
	private _lockButton: HTMLButtonElement | undefined;

	constructor(private readonly _host: ICanvasSyncHost) { }

	dispose(): void {
		this.stopWatching();
		this._disposables.dispose();
		this._bannerStore.dispose();
		this._lockButtonStore.dispose();
		if (this._noteTimer) {
			clearTimeout(this._noteTimer);
		}
	}

	// ------------------------------------------------------------------ state

	private _key(): string | undefined {
		return this._host.fileUri()?.toString();
	}

	private _canonical(raw: unknown): string {
		return canonicalCanvas(raw, { withSettings: !this._host.isSubWorkflow() });
	}

	private _state(): ISharedFileState | undefined {
		const key = this._key();
		return key ? WorkflowCanvasSyncController._shared.get(key) : undefined;
	}

	/** The canvas was loaded from the file: `diskParsed` as read, the in-memory canvas built from it. */
	recordLoaded(diskParsed: unknown): void {
		const key = this._key();
		if (!key) {
			return;
		}
		const disk = this._canonical(diskParsed);
		const prev = WorkflowCanvasSyncController._shared.get(key);
		WorkflowCanvasSyncController._shared.set(key, { disk, mem: this._canonical(this._host.data()), own: prev ? [...prev.own] : [] });
	}

	/** By file: the own write that is under way, and how many there were (UI-265). */
	private static readonly _writing = new Map<string, Promise<void>>();
	private static readonly _writes = new Map<string, number>();

	/** Writes the in-memory canvas to its file with `write`, known as an own write from the start. */
	async writeOwn(write: () => Promise<unknown>): Promise<void> {
		const key = this._key();
		if (!key) {
			await write();
			return;
		}
		const all = WorkflowCanvasSyncController._writing;
		// what goes into the file: the person can edit on while it is written
		const content = this._canonical(this._host.data());
		const done = write().then(() => this.recordOwnWrite(content, key));
		const settled = done.catch(() => { });
		all.set(key, settled);
		WorkflowCanvasSyncController._writes.set(key, (WorkflowCanvasSyncController._writes.get(key) ?? 0) + 1);
		try {
			await done;
		} finally {
			if (all.get(key) === settled) {
				all.delete(key);
			}
		}
	}

	/** The canvas wrote its in-memory content to the file (its own write). */
	recordOwnWrite(content = this._canonical(this._host.data()), key = this._key()): void {
		if (!key) {
			return;
		}
		const prev = WorkflowCanvasSyncController._shared.get(key);
		const own = [...(prev?.own ?? []).filter(c => c !== content), content].slice(-8);
		WorkflowCanvasSyncController._shared.set(key, { disk: content, mem: content, own });
	}

	/**
	 * Unsaved local edits: an edit not written yet (the canvas auto-saves every edit shortly after it is made) or an open
	 * inline editor. (Comparing the content is not used: drawing the canvas adjusts it, e.g. node sizes, without an edit.)
	 */
	hasLocalEdits(): boolean {
		return this._host.hasPendingSave() || this._host.hasActiveInlineEditor();
	}

	/** UI-265: somebody is typing in a node, and the change from outside is somewhere else: it is shown around the typing. */
	private _editedNodesUntouched(before: string, after: string): boolean {
		const ids = this._host.inlineEditedNodeIds?.();
		const nodeOf = (canvas: string, id: string) => (JSON.parse(canvas).nodes as { id?: string }[]).find(n => n.id === id);
		return !!ids?.length && ids.every(id => {
			const now = nodeOf(after, id);
			return !!now && sameContent(nodeOf(before, id), now);
		});
	}

	isLocked(): boolean {
		return !!this._host.fileUri() && readCanvasLock(this._host.data()).locked;
	}

	lock(): ICanvasLock {
		return readCanvasLock(this._host.data());
	}

	/** Waiting for the user's choice (Reload / Keep mine): nothing is saved meanwhile. */
	isConflictPending(): boolean {
		return this._conflictPending;
	}

	// ------------------------------------------------------------------ watching

	startWatching(): void {
		this.stopWatching();
		const fileUri = this._host.fileUri();
		if (!fileUri) {
			return;
		}
		// The folder is watched (an atomic write replaces the file, which a watcher on the file itself would lose)
		try {
			const watcher = this._watch.add(this._host.fileService.createWatcher(dirname(fileUri), { recursive: false, excludes: [] }));
			this._watch.add(watcher.onDidChange(e => {
				if (e.contains(fileUri, FileChangeType.UPDATED, FileChangeType.ADDED)) {
					this._scheduleCheck();
				}
			}));
		} catch { /* no watcher: changes are still found before the next save */ }
		// UI-265: what this window itself writes (an AI tool, a run) is known at once; the watcher can take seconds
		this._watch.add(this._host.fileService.onDidRunOperation(e => {
			if (isEqual(e.resource, fileUri) || isEqual(e.target?.resource, fileUri)) {
				this._scheduleCheck();
			}
		}));
		this._watch.add(this._host.fileService.onDidFilesChange(e => {
			if (e.contains(fileUri, FileChangeType.UPDATED, FileChangeType.ADDED)) {
				this._scheduleCheck();
			}
		}));
	}

	stopWatching(): void {
		this._watch.clear();
		if (this._changeTimer) {
			clearTimeout(this._changeTimer);
			this._changeTimer = undefined;
		}
	}

	private _scheduleCheck(): void {
		if (this._changeTimer) {
			clearTimeout(this._changeTimer);
		}
		this._changeTimer = setTimeout(() => {
			this._changeTimer = undefined;
			void this.checkDisk();
		}, 120);
	}

	private async _readDisk(): Promise<{ parsed: unknown } | undefined> {
		const fileUri = this._host.fileUri();
		if (!fileUri) {
			return undefined;
		}
		try {
			const text = (await this._host.fileService.readFile(fileUri)).value.toString();
			return { parsed: JSON.parse(text) };
		} catch {
			// missing, or caught in the middle of a write (the next change event comes)
			return undefined;
		}
	}

	/**
	 * Compares the file with what this canvas knows and acts (ignore / reload / ask). Returns true when the file holds
	 * content this canvas knows (saving may go on), false when it changed outside (the canvas reloaded or asks).
	 */
	async checkDisk(): Promise<boolean> {
		const key = this._key() ?? '';
		let disk: { parsed: unknown } | undefined, writes: number | undefined;
		do {
			// UI-265: an own write that is under way is not taken for a change from outside
			await WorkflowCanvasSyncController._writing.get(key);
			writes = WorkflowCanvasSyncController._writes.get(key);
			disk = await this._readDisk();
		} while (WorkflowCanvasSyncController._writing.has(key) || WorkflowCanvasSyncController._writes.get(key) !== writes);
		const state = this._state();
		if (!disk || !state) {
			return true;
		}
		let diskCanonical = this._canonical(disk.parsed);
		let own = state.own;
		if (diskCanonical !== state.disk && own.includes(diskCanonical)) {
			// UI-265: a content this canvas wrote earlier. Either its later write is still on the way, or somebody else has brought
			// the canvas back to it (an AI that removes the node it added): then it is a change like any other.
			const known = state.disk;
			await this._host.settleWrites();
			disk = await this._readDisk();
			if (!disk || this._state() !== state || state.disk !== known) {
				return true;
			}
			diskCanonical = this._canonical(disk.parsed);
			own = [];
		}
		const action = decideExternalCanvasChange({
			diskCanonical,
			knownCanonicals: [state.disk, ...own],
			hasLocalEdits: this.hasLocalEdits() && (this._host.hasPendingSave() || !this._editedNodesUntouched(state.disk, diskCanonical)),
			canvasLocked: this.isLocked()
		});
		if (action === 'ignore') {
			if (state.disk !== diskCanonical) {
				state.disk = diskCanonical;
			}
			return true;
		}
		if (action === 'reload') {
			this._conflictPending = false;
			this._host.cancelPendingSave();
			await this._host.reloadFromDisk();
			this._showNote(readCanvasLock(disk.parsed).locked !== readCanvasLock(this._host.data()).locked ? 'Updated from outside (lock changed)' : 'Updated from outside');
			return false;
		}
		// Unsaved local edits: nothing is saved or reloaded until the user chooses
		this._host.cancelPendingSave();
		this._conflictPending = true;
		this._renderBanner();
		return false;
	}

	// ------------------------------------------------------------------ overlay (badge, note, choice)

	/** Adds the "Locked" badge, the "Updated from outside" note and the choice banner to a freshly rendered canvas viewport. */
	attachOverlay(viewport: HTMLElement): void {
		const badge = append(viewport, $('.wf-canvas-lock-badge', { 'data-wf-lock-allow': '', role: 'status' }));
		const note = append(viewport, $('.wf-canvas-external-note', { role: 'status', 'aria-live': 'polite' }));
		const banner = append(viewport, $('.wf-canvas-sync-banner', { 'data-wf-lock-allow': '', role: 'alert' }));
		this._overlay = { badge, note, banner };
		this.refreshLockUi();
		this._renderBanner();
	}

	/** The "Locked" badge on the canvas (UI-133: it shares the canvas's top row with the zoom capsule). */
	get lockBadge(): HTMLElement | undefined {
		return this._overlay?.badge;
	}

	/** Shows / hides the "Locked" badge and the read-only class (after a load or a lock change). */
	refreshLockUi(container?: HTMLElement): void {
		const lock = this.lock();
		const locked = this.isLocked();
		if (this._overlay) {
			const { badge } = this._overlay;
			badge.replaceChildren();
			badge.style.display = locked ? '' : 'none';
			if (locked) {
				append(badge, $('span' + ThemeIcon.asCSSSelector(Codicon.lock)));
				append(badge, $('span.wf-canvas-lock-badge-label', undefined, 'Locked'));
				badge.title = `Locked${lock.lockedBy ? ` by ${lock.lockedBy}` : ''}${lock.lockedAt ? ` at ${new Date(lock.lockedAt).toLocaleString()}` : ''}. The canvas is read-only and AI tools, scripts, migrations and template updates can not change it. Runs still work. Click Unlock in the toolbox to edit it.`;
			}
		}
		container?.classList.toggle('wf-canvas-locked', locked);
	}

	private _showNote(text: string): void {
		if (!this._overlay) {
			return;
		}
		const { note } = this._overlay;
		note.textContent = text;
		note.title = 'The canvas file was changed outside this canvas (another window, an AI tool, a script or a migration); the canvas now shows that version.';
		note.classList.add('visible');
		if (this._noteTimer) {
			clearTimeout(this._noteTimer);
		}
		this._noteTimer = setTimeout(() => note.classList.remove('visible'), 6000);
	}

	private _renderBanner(): void {
		if (!this._overlay) {
			return;
		}
		const { banner } = this._overlay;
		this._bannerStore.clear();
		banner.replaceChildren();
		banner.classList.toggle('visible', this._conflictPending);
		if (!this._conflictPending) {
			return;
		}
		append(banner, $('span' + ThemeIcon.asCSSSelector(Codicon.warning)));
		append(banner, $('span.wf-canvas-sync-banner-text', undefined, 'This canvas was changed outside (another window, an AI tool or a script) while you have unsaved edits. Nothing is saved until you choose.'));
		const reload = append(banner, $<HTMLButtonElement>('button.wf-canvas-sync-btn.reload', { type: 'button', title: 'Show the version on disk; your unsaved edits on this canvas are discarded' }, 'Reload (discard my edits)'));
		const keep = append(banner, $<HTMLButtonElement>('button.wf-canvas-sync-btn.keep', { type: 'button', title: 'Save your version over the change made outside' }, 'Keep mine (overwrite)'));
		this._bannerStore.add(addDisposableListener(reload, 'click', e => {
			e.stopPropagation();
			void this._resolveConflict('reload');
		}));
		this._bannerStore.add(addDisposableListener(keep, 'click', e => {
			e.stopPropagation();
			void this._resolveConflict('keep');
		}));
	}

	private async _resolveConflict(choice: 'reload' | 'keep'): Promise<void> {
		if (!this._conflictPending) {
			return;
		}
		const disk = await this._readDisk();
		if (choice === 'keep' && disk && readCanvasLock(disk.parsed).locked && !this.isLocked()) {
			// Locked meanwhile (another window, the ticket page): mine can not overwrite it
			const fileUri = this._host.fileUri();
			const folder = fileUri && canvasTicketFolderOf(fileUri);
			const id = folder ? await readCanvasTicketId(this._host.fileService, folder) : 'this workflow';
			this._host.notificationService.notify({ severity: Severity.Warning, message: `Workflow ${id} is locked; unlock it first. The canvas shows the locked version.` });
			choice = 'reload';
		}
		this._conflictPending = false;
		this._renderBanner();
		if (choice === 'reload') {
			await this._host.reloadFromDisk();
			this._showNote('Reloaded the version from outside');
			return;
		}
		// Keep mine: the version on disk becomes known (so this write is not taken as a change from outside) and is overwritten
		const state = this._state();
		if (state && disk) {
			state.disk = this._canonical(disk.parsed);
		}
		await this._host.saveNow(true);
	}

	// ------------------------------------------------------------------ lock button

	/**
	 * The toolbox section with the Lock / Unlock button: a toolbox item like its neighbours (same box, UI-63), icon only
	 * (UI-64): `unlock` in the normal toolbox color, `lock` with an amber tint when locked.
	 */
	renderLockButton(parent: HTMLElement, compact: boolean = false): void {
		this._lockButtonStore.clear();
		if (!this._host.fileUri()) {
			return;
		}
		const locked = this.isLocked();
		const section = append(parent, $('.workflow-toolbar-section.wf-lock-section', { 'data-wf-lock-allow': '' }));
		const grid = append(section, $(`.workflow-shape-grid${compact ? '.compact-1col' : ''}`));
		const btn = append(grid, $<HTMLButtonElement>(`button.workflow-toolbar-item.wf-canvas-lock-btn${compact ? '.compact-item' : ''}${locked ? '.locked' : ''}`, {
			type: 'button',
			'data-role': 'workflow-lock-btn',
			'aria-pressed': String(locked),
			'aria-label': locked ? 'Locked: click to unlock' : 'Lock this workflow',
			title: locked ? 'Locked: click to unlock' : 'Lock this workflow'
		}));
		append(btn, $('span' + ThemeIcon.asCSSSelector(locked ? Codicon.lock : Codicon.unlock)));
		btn.disabled = this._lockBusy;
		this._lockButton = btn;
		this._lockButtonStore.add(addDisposableListener(btn, 'click', e => {
			e.stopPropagation();
			void this.setLocked(!this.isLocked());
		}));
	}

	/** Locks / unlocks the canvas file (the Lock / Unlock button). */
	async setLocked(locked: boolean): Promise<void> {
		const fileUri = this._host.fileUri();
		if (!fileUri || this._lockBusy || this._conflictPending) {
			return;
		}
		this._lockBusy = true;
		try {
			if (locked) {
				// Everything edited so far is saved first: the lock covers the canvas as shown
				await this._host.saveNow(false);
				await this._host.settleWrites();
				if (!await this.checkDisk()) {
					return; // changed outside meanwhile: the canvas reloaded or asks first
				}
			}
			const lock = await setCanvasLockFile(this._host.fileService, fileUri, locked, this._host.currentUser());
			if (!lock) {
				this._host.notificationService.warn('The canvas file was not found; save the workflow first.');
				return;
			}
			applyCanvasLock(this._host.data(), lock);
			const disk = await this._readDisk();
			const key = this._key();
			if (key && disk) {
				const content = this._canonical(disk.parsed);
				const prev = WorkflowCanvasSyncController._shared.get(key);
				WorkflowCanvasSyncController._shared.set(key, { disk: content, mem: this._canonical(this._host.data()), own: [...(prev?.own ?? []), content].slice(-8) });
			}
			await this._host.onLockChanged();
		} catch (err) {
			this._host.notificationService.error(`Could not ${locked ? 'lock' : 'unlock'} the workflow: ${err instanceof Error ? err.message : String(err)}`);
		} finally {
			this._lockBusy = false;
			// the toolbox was rendered again (onLockChanged) while busy: its new button was made disabled
			if (this._lockButton?.isConnected) {
				this._lockButton.disabled = false;
			}
		}
	}

	// ------------------------------------------------------------------ read-only canvas

	/** Blocks editing gestures on a locked canvas (capture phase, before the canvas handlers). */
	installReadOnlyGuards(container: HTMLElement, isBackground: (target: HTMLElement) => boolean): void {
		const blocked = (e: Event): boolean => {
			if (!this.isLocked()) {
				return false;
			}
			const target = e.target;
			if (!isHTMLElement(target) && !isSVGElement(target)) {
				return false;
			}
			if (target.closest(LOCKED_ALLOWED_SELECTOR) || (isHTMLElement(target) && isBackground(target))) {
				return false;
			}
			e.preventDefault();
			e.stopPropagation();
			this._flashBadge();
			return true;
		};
		for (const type of ['mousedown', 'pointerdown', 'click', 'dblclick', 'contextmenu', 'dragstart', 'drop', 'paste', 'cut', 'beforeinput']) {
			this._disposables.add(addDisposableListener(container, type, blocked, true));
		}
		this._disposables.add(addDisposableListener(container, 'dragover', (e: DragEvent) => {
			if (this.isLocked() && e.dataTransfer) {
				e.dataTransfer.dropEffect = 'none';
			}
		}, true));
		this._disposables.add(addDisposableListener(container, 'keydown', (e: KeyboardEvent) => {
			if (this.isLocked() && !isLockedCanvasKeyAllowed(e)) {
				const target = e.target;
				if (isHTMLElement(target) && target.closest(LOCKED_ALLOWED_SELECTOR)) {
					return;
				}
				e.preventDefault();
				e.stopPropagation();
				this._flashBadge();
			}
		}, true));
	}

	private _flashBadge(): void {
		const badge = this._overlay?.badge;
		if (!badge) {
			return;
		}
		badge.classList.remove('flash');
		void badge.offsetWidth;
		badge.classList.add('flash');
	}
}

/** Keys that never change a canvas (copy, select all, find, Escape, Tab, modifiers alone). */
export function isLockedCanvasKeyAllowed(e: { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean }): boolean {
	const key = (e.key || '').toLowerCase();
	if (key === 'escape' || key === 'tab' || key === 'shift' || key === 'meta' || key === 'control' || key === 'alt') {
		return true;
	}
	if ((e.metaKey || e.ctrlKey) && (key === 'c' || key === 'a' || key === 'f' || key === '=' || key === '-' || key === '0')) {
		return true;
	}
	return false;
}
