/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, clearNode, getWindow } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { ChatMemoryChoice, chatMemoryChipText, chatMemoryChipTooltip } from '../common/agentMemoryLocation.js';

/*
 * CI-222 (ANYAG-0944): the "Memory: <where>" chip in the line under Agent Central's input (side bar and floating panel).
 * It always shows where the memories of this chat go: its base location and its connected workspaces (full paths in its
 * tooltip). A click opens a small menu:
 *   Open folder (Finder) · Manage memories · Save to: This chat / Choose folder… · Copy path
 * "Choose folder…" shows a box with the full path (typed, or filled by Browse… with the computer's folder picker) and
 * "Use this folder"; a folder that does not exist yet is made only after the user confirms it.
 */

/** What the chip shows. */
export interface IMemoryChipState {
	/** The base location: "This chat" or "~/Notes/ai". */
	readonly label: string;
	readonly folder: string;
	readonly kind: 'chat' | 'folder';
	/** The chat's workspaces (a memory about one goes there). */
	readonly places: readonly { readonly code: string; readonly label: string; readonly folder: string; readonly disconnected?: boolean }[];
}

export interface IMemoryChipHost {
	/** Where the chat's memory goes now (an error sentence when it cannot be resolved). */
	state(): Promise<IMemoryChipState | { readonly error: string; readonly kind?: undefined }>;
	openFolder(folder: string): Promise<void>;
	showMemories(): void;
	/** Saves the choice; an error sentence when it was not saved. */
	saveTo(choice: ChatMemoryChoice): Promise<string | undefined>;
	/** Checks a typed folder: its clean path and whether it exists, or the problem. */
	checkFolder(raw: string): Promise<{ readonly ok: true; readonly path: string; readonly exists: boolean } | { readonly ok: false; readonly error: string }>;
	/** Makes the folder (after the user confirmed it). */
	createFolder(path: string): Promise<void>;
	/** The computer's folder picker (undefined: cancelled). */
	browse(): Promise<string | undefined>;
	copy(text: string): Promise<boolean>;
}

/** UI-200: the short hint under each item of the menu. */
const HINTS: Record<string, string> = {
	'agent-central-memory-open': 'Show the folder in Finder',
	'agent-central-memory-show': 'Places, Disconnect and Delete',
	'agent-central-memory-save-chat': 'This chat\'s own folder',
	'agent-central-memory-choose': 'A folder on this computer',
	'agent-central-memory-copy-path': 'The full path of the folder',
};

export class AgentMemoryChip extends Disposable {

	readonly element: HTMLElement;
	private readonly chip: HTMLButtonElement;
	private readonly menu: HTMLElement;
	private readonly menuDisposables = this._register(new DisposableStore());
	private current: IMemoryChipState | undefined;
	private renderToken = 0;
	private messageEl: HTMLElement | undefined;
	private folderForm: HTMLElement | undefined;

	constructor(parent: HTMLElement, private readonly host: IMemoryChipHost) {
		super();
		this.element = append(parent, $('.agent-central-memory-line'));
		this.chip = append(this.element, $<HTMLButtonElement>('button.agent-central-focus-chip.agent-central-memory-chip', { type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': 'false' }));
		this.menu = append(this.element, $('.agent-central-memory-menu', { role: 'menu', 'aria-label': 'Memory of this chat' }));
		this.menu.style.display = 'none';
		this._register(addDisposableListener(this.chip, 'click', e => {
			e.stopPropagation();
			if (this.menu.style.display === 'none') {
				void this.openMenu();
			} else {
				this.closeMenu();
			}
		}));
		this._register(addDisposableListener(this.menu, 'click', e => e.stopPropagation()));
		this._register(addDisposableListener(getWindow(parent).document, 'click', () => this.closeMenu()));
		void this.refresh();
	}

	get state(): IMemoryChipState | undefined {
		return this.current;
	}

	/** Reads where the memory goes and draws the chip again. */
	async refresh(): Promise<void> {
		const token = ++this.renderToken;
		const s: IMemoryChipState | { readonly error: string; readonly kind?: undefined } = await this.host.state().catch(err => ({ error: `Could not tell where the memory goes. Original error: ${(err as Error)?.message || err}` }));
		if (token !== this.renderToken) {
			return;
		}
		clearNode(this.chip);
		append(this.chip, $('span' + ThemeIcon.asCSSSelector(Codicon.book)));
		append(this.chip, $('span.agent-central-focus-chip-label', undefined, 'Memory'));
		const text = append(this.chip, $('span.agent-central-focus-chip-text'));
		append(this.chip, $('span.agent-central-memory-chip-chevron' + ThemeIcon.asCSSSelector(Codicon.chevronDown)));
		if (!s.kind) {
			this.current = undefined;
			text.textContent = 'Not available';
			this.chip.title = s.error;
			this.chip.classList.add('has-error');
			this.chip.setAttribute('aria-label', `Memory: not available. ${s.error}`);
			return;
		}
		this.current = s;
		this.chip.classList.remove('has-error');
		const connected = s.places.filter(p => !p.disconnected).map(p => p.code);
		text.textContent = chatMemoryChipText(s.label, connected).slice('Memory: '.length);
		this.chip.title = chatMemoryChipTooltip(s.label, s.folder, s.places);
		this.chip.setAttribute('aria-label', chatMemoryChipText(s.label, connected));
		this.chip.setAttribute('data-kind', s.kind);
		this.chip.setAttribute('data-folder', s.folder);
	}

	closeMenu(): void {
		if (this.menu.style.display === 'none') {
			return;
		}
		this.menu.style.display = 'none';
		this.chip.setAttribute('aria-expanded', 'false');
		this.menuDisposables.clear();
	}

	private item(parent: HTMLElement, icon: ThemeIcon, text: string, title: string, run: () => void, cls = '', checked?: boolean): HTMLButtonElement {
		const b = append(parent, $<HTMLButtonElement>(`button.agent-central-memory-menu-item${cls ? `.${cls}` : ''}`, { type: 'button', role: checked === undefined ? 'menuitem' : 'menuitemradio', title }));
		if (checked !== undefined) {
			b.setAttribute('aria-checked', String(checked));
		}
		append(b, $('span' + ThemeIcon.asCSSSelector(checked ? Codicon.check : icon)));
		// UI-200: the item's words, and its hint under them in muted text
		const words = append(b, $('span.agent-central-memory-menu-words'));
		append(words, $('span.agent-central-memory-menu-text', undefined, text));
		const hint = HINTS[cls];
		if (hint) {
			append(words, $('span.agent-central-memory-menu-hint', undefined, hint));
		}
		this.menuDisposables.add(addDisposableListener(b, 'click', e => { e.stopPropagation(); run(); }));
		return b;
	}

	private message(text: string, error = false): void {
		this.messageEl?.remove();
		this.messageEl = append(this.menu, $(`.agent-central-memory-menu-message${error ? '.error' : ''}`, { role: error ? 'alert' : 'status' }, text));
	}

	async openMenu(): Promise<void> {
		await this.refresh();
		this.menuDisposables.clear();
		clearNode(this.menu);
		this.messageEl = this.folderForm = undefined;
		this.menu.style.display = 'flex';
		this.chip.setAttribute('aria-expanded', 'true');
		const s = this.current;
		const head = append(this.menu, $('.agent-central-memory-menu-head'));
		append(head, $('span.agent-central-memory-menu-title', undefined, s ? `Memory of this chat: ${s.label}` : 'Memory of this chat'));
		if (s) {
			append(head, $('span.agent-central-memory-menu-path', { title: s.folder }, s.folder));
			for (const p of s.places) {
				append(head, $('span.agent-central-memory-menu-place', { title: p.folder, 'data-workspace': p.code }, `${p.label}${p.disconnected ? ' (disconnected)' : ''}: ${p.folder}`));
			}
		}
		if (s) {
			this.item(this.menu, Codicon.folderOpened, 'Open folder', `Show ${s.folder} in Finder`, () => { void this.host.openFolder(s.folder); this.closeMenu(); }, 'agent-central-memory-open');
		}
		this.item(this.menu, Codicon.book, 'Manage memories', 'Open the Memory panel: this chat\'s places (base, Shared, workspaces) with Disconnect and Delete', () => { this.closeMenu(); this.host.showMemories(); }, 'agent-central-memory-show');
		append(this.menu, $('.agent-central-memory-menu-sep', { role: 'separator' }));
		append(this.menu, $('.agent-central-memory-menu-label', undefined, 'Save to'));
		const choose = async (choice: ChatMemoryChoice) => {
			const error = await this.host.saveTo(choice);
			if (error) {
				this.message(error, true);
				return;
			}
			this.closeMenu();
			await this.refresh();
		};
		this.item(this.menu, Codicon.commentDiscussion, 'This chat', 'Keep this chat\'s memories in its own folder (a memory about a workspace still goes to that workspace)', () => void choose({ kind: 'chat' }), 'agent-central-memory-save-chat', s?.kind === 'chat');
		this.item(this.menu, Codicon.folder, 'Choose folder…', 'Pick a folder on this computer for this chat\'s memories (a memory about a workspace still goes to that workspace)', () => this.showFolderForm(), 'agent-central-memory-choose', s?.kind === 'folder');
		append(this.menu, $('.agent-central-memory-menu-sep', { role: 'separator' }));
		if (s) {
			this.item(this.menu, Codicon.copy, 'Copy path', `Copy ${s.folder}`, async () => {
				const done = await this.host.copy(s.folder);
				this.message(done ? 'Copied the path.' : 'Could not copy the path.', !done);
			}, 'agent-central-memory-copy-path');
		}
	}

	/** "Choose folder…": the full path (typed or from Browse…), then "Use this folder" (a new folder is made after a confirm). */
	private showFolderForm(): void {
		this.folderForm?.remove();
		const form = this.folderForm = append(this.menu, $('.agent-central-memory-folder-form'));
		append(form, $('label.agent-central-memory-folder-label', undefined, 'Folder for this chat\'s memories (full path)'));
		const input = append(form, $<HTMLInputElement>('input.agent-central-memory-folder-input', { type: 'text', placeholder: '~/Notes/ai', 'aria-label': 'Folder path', spellcheck: 'false' }));
		input.value = this.current?.kind === 'folder' ? this.current.folder : '';
		const row = append(form, $('.agent-central-memory-folder-buttons'));
		const btn = (cls: string, icon: ThemeIcon | undefined, text: string, title: string) => {
			const b = append(row, $<HTMLButtonElement>(`button.centered-chat-header-btn.${cls}`, { type: 'button', title }));
			if (icon) {
				append(b, $('span' + ThemeIcon.asCSSSelector(icon)));
			}
			append(b, $('span.centered-chat-header-btn-label', undefined, text));
			return b;
		};
		const browse = btn('agent-central-memory-browse', Codicon.folderOpened, 'Browse…', 'Pick the folder with the computer\'s folder picker');
		const use = btn('agent-central-memory-use-folder', Codicon.check, 'Use this folder', 'Save this chat\'s memories in this folder');
		const status = append(form, $('.agent-central-memory-folder-status', { role: 'status' }));
		this.menuDisposables.add(addDisposableListener(input, 'keydown', e => {
			e.stopPropagation();
			if (e.key === 'Enter') {
				e.preventDefault();
				use.click();
			}
		}));
		this.menuDisposables.add(addDisposableListener(browse, 'click', async e => {
			e.stopPropagation();
			const picked = await this.host.browse();
			if (picked) {
				input.value = picked;
			}
		}));
		this.menuDisposables.add(addDisposableListener(use, 'click', async e => {
			e.stopPropagation();
			status.textContent = '';
			status.classList.remove('error');
			const checked = await this.host.checkFolder(input.value);
			if (!checked.ok) {
				status.textContent = checked.error;
				status.classList.add('error');
				return;
			}
			const apply = async () => {
				const error = await this.host.saveTo({ kind: 'folder', path: checked.path });
				if (error) {
					status.textContent = error;
					status.classList.add('error');
					return;
				}
				this.closeMenu();
				await this.refresh();
			};
			if (checked.exists) {
				await apply();
				return;
			}
			// the folder is made only after the user confirms it
			clearNode(status);
			append(status, $('span.agent-central-memory-folder-confirm-text', undefined, `${checked.path} does not exist. Make this folder?`));
			const yes = append(status, $<HTMLButtonElement>('button.centered-chat-header-btn.agent-central-memory-make-folder', { type: 'button' }));
			append(yes, $('span' + ThemeIcon.asCSSSelector(Codicon.newFolder)));
			append(yes, $('span.centered-chat-header-btn-label', undefined, 'Make folder'));
			const no = append(status, $<HTMLButtonElement>('button.centered-chat-header-btn.agent-central-memory-make-cancel', { type: 'button' }));
			append(no, $('span.centered-chat-header-btn-label', undefined, 'Cancel'));
			this.menuDisposables.add(addDisposableListener(no, 'click', ev => { ev.stopPropagation(); clearNode(status); }));
			this.menuDisposables.add(addDisposableListener(yes, 'click', async ev => {
				ev.stopPropagation();
				try {
					await this.host.createFolder(checked.path);
				} catch (err) {
					clearNode(status);
					status.textContent = `Could not make ${checked.path}. Original error: ${(err as Error)?.message || err}`;
					status.classList.add('error');
					return;
				}
				await apply();
			}));
		}));
		input.focus();
	}
}
