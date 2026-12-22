/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import './media/accountSettings.css';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { IPathService } from '../../../services/path/common/pathService.js';
import { getAnyAgentGlobalFolders } from '../../customModules/common/anyagentGlobalPaths.js';
import { CREDENTIAL_KIND_LABELS, CREDENTIAL_KINDS, CredentialItemKind, formatCredentialRef, ICredentialEntry, ICredentialItemInput, ICredentialVaultService, isSecretKind, validateCredentialItems, validateCredentialTitle } from '../../customModules/common/credentialVault.js';
import { findCredentialUsages } from '../../customModules/browser/credentialUsage.js';
import { accSelectWrap } from '../../customModules/browser/componentCardStyles.js';
import { IWorkspacesExplorerService } from '../../workspacesExplorer/common/workspacesExplorer.js';
import { IAgentPermissionsService } from '../../aiAgent/browser/agentPermissionsService.js';
import { renderIdentityCheck } from '../../aiAgent/browser/identityCheckView.js';

const MASK = '\u2022'.repeat(8);

/** UI-202: one identity check lets this page show saved values for this long; then they are hidden again. */
export const CREDENTIAL_SHOW_FOR_MS = 20_000;
/** UI-202: what the identity check is for (shown to the user and by Touch ID). */
const SHOW_REASON = 'show saved passwords';

/** UI-89: buttons of the shared acc- layer ('danger' is the Settings red-tinted outlined variant). */
type ButtonKind = 'primary' | 'secondary' | 'danger';
const BUTTON_CLASSES: Record<ButtonKind, string> = {
	primary: 'acc-btn acc-btn-primary acc-btn-small',
	secondary: 'acc-btn acc-btn-secondary acc-btn-small',
	danger: 'acc-btn acc-btn-secondary acc-btn-small aas-btn-danger'
};

/*
 * UI-74: the item rows of a card share one fixed column template (Name | Kind | Value | Show slot | Reference); the
 * styles (theme tokens only, UI-89) live in media/accountSettings.css under .anyagent-credentials-tab.
 */

interface IDraftItem {
	id?: string;
	name: string;
	kind: CredentialItemKind;
	secret: boolean;
	/** undefined: keep the stored value (an existing secret that was not retyped). */
	value?: string;
	/** An existing secret item: an empty value field keeps the stored value. */
	hasStoredSecret: boolean;
	/** UI-202: the value field shows plain text (after the identity check). */
	shown?: boolean;
	/** UI-202: the stored value put into the field by Show (taken out again when it is hidden unchanged). */
	loaded?: string;
}

/**
 * Settings → Credentials (CI-34): list, add, edit (rename), delete entries and their items. Secret values are shown
 * masked; the "Show" toggle reads one value from secret storage for this page only.
 * UI-202: Show (in the list and in the edit form) needs the identity check first: the PIN or Touch ID of the protected
 * locations (CI-216/217). Without a PIN nothing is shown: "Set a PIN first" with Set PIN. One check lets this page
 * show values for 20 seconds; then, or when the page is left, every value is hidden again.
 */
export class CredentialsSettingsTab extends Disposable {

	private readonly renderDisposables = this._register(new DisposableStore());
	/** Entry being edited: an entry id, 'new', or undefined. */
	private editing: string | undefined;
	private draftTitle = '';
	private draftNote = '';
	private draftItems: IDraftItem[] = [];
	private draftError = '';
	/** Item ids whose value is currently shown. */
	private readonly revealed = new Map<string, string>();
	private container: HTMLElement | undefined;
	private doc: Document | undefined;
	/** UI-202: values may be shown until this time (epoch ms; 0: the identity check is needed). */
	private unlockedUntil = 0;
	private hideTimer: ReturnType<typeof setTimeout> | undefined;
	/** UI-202: an identity check is on screen. */
	private checking = false;

	constructor(
		@ICredentialVaultService private readonly vault: ICredentialVaultService,
		@IDialogService private readonly dialogService: IDialogService,
		@IClipboardService private readonly clipboardService: IClipboardService,
		@INotificationService private readonly notificationService: INotificationService,
		@IFileService private readonly fileService: IFileService,
		@IStorageService private readonly storageService: IStorageService,
		@IPathService private readonly pathService: IPathService,
		@IWorkspacesExplorerService private readonly workspacesExplorerService: IWorkspacesExplorerService,
		@IAgentPermissionsService private readonly permissions: IAgentPermissionsService
	) {
		super();
		// UI-202: leaving the page forgets every shown value
		this._register({ dispose: () => this.lock() });
		this._register(this.vault.onDidChange(() => {
			// UI-202: not while an identity check is on screen (it would be drawn away)
			if (this.container?.isConnected && !this.editing && !this.checking) {
				this.render(this.container, this.doc!).catch(() => { });
			}
		}));
	}

	async render(container: HTMLElement, doc: Document): Promise<void> {
		this.container = container;
		this.doc = doc;
		this.renderDisposables.clear();
		const entries = [...await this.vault.getEntries()].sort((a, b) => a.title.localeCompare(b.title));
		container.textContent = '';
		const root = this.el('div', 'anyagent-credentials-tab', '');
		container.appendChild(root);

		const head = this.el('div', 'aas-page-header', '');
		const headText = this.el('div', 'aas-page-heading', '');
		const h2 = this.el('h2', 'aas-page-title', '');
		h2.textContent = 'Credentials';
		const p = this.el('p', 'aas-page-subtitle', '');
		p.textContent = 'Passwords, tokens and API keys used by components (HTTP Request, SSH, Browser). Secret values are kept in the system\'s secure storage, never in templates or tickets: a component stores only a visible reference such as {{credential:Title/item}}.';
		headText.append(h2, p);
		head.appendChild(headText);
		const addBtn = this.button('Add Credential', 'primary', () => this.startEdit(undefined));
		addBtn.classList.remove('acc-btn-small');
		addBtn.setAttribute('aria-label', 'Add Credential');
		addBtn.disabled = !!this.editing;
		head.appendChild(addBtn);
		root.appendChild(head);

		if (this.editing === 'new') {
			root.appendChild(this.renderEditor(undefined));
		}
		if (!entries.length && this.editing !== 'new') {
			const empty = this.el('div', 'credentials-empty', '');
			empty.textContent = 'No credentials yet. Click "Add Credential" to add one (for example "example.com API" with a Username and a Token).';
			root.appendChild(empty);
		}
		for (const entry of entries) {
			root.appendChild(this.editing === entry.id ? this.renderEditor(entry) : this.renderEntry(entry));
		}
	}

	// ------------------------------------------------------------------ view

	private renderEntry(entry: ICredentialEntry): HTMLElement {
		const card = this.el('div', 'credential-entry-card', '');
		card.setAttribute('data-title', entry.title);
		const top = this.el('div', 'credential-entry-head', '');
		const title = this.el('div', 'credential-entry-title', '');
		// UI-73: a lock codicon, no emoji
		const lock = this.el('span', 'codicon codicon-lock', '');
		const titleText = this.el('span', 'credential-entry-title-text', '');
		titleText.textContent = entry.title;
		titleText.title = entry.title;
		title.append(lock, titleText);
		top.appendChild(title);
		const editBtn = this.button('Edit', 'secondary', () => this.startEdit(entry));
		editBtn.setAttribute('aria-label', `Edit ${entry.title}`);
		const delBtn = this.button('Delete', 'danger', () => this.deleteEntry(entry));
		delBtn.setAttribute('aria-label', `Delete ${entry.title}`);
		top.append(editBtn, delBtn);
		card.appendChild(top);
		if (entry.note) {
			const note = this.el('div', 'credential-entry-note', '');
			note.textContent = entry.note;
			card.appendChild(note);
		}
		for (const item of entry.items) {
			// UI-74: one fixed column template for every row (see media/accountSettings.css)
			const row = this.el('div', 'credential-item-row', '');
			row.setAttribute('data-item', item.name);
			const name = this.el('span', 'credential-item-name', '');
			name.textContent = item.name;
			name.title = item.name;
			const kind = this.el('span', 'credential-item-kind', '');
			kind.textContent = item.kind === 'custom' ? `Custom${item.secret ? ' (secret)' : ''}` : CREDENTIAL_KIND_LABELS[item.kind];
			const value = this.el('span', 'credential-item-value', '');
			const shown = this.revealed.get(item.id);
			value.textContent = item.secret ? (shown ?? MASK) : (item.value || '(empty)');
			// the Show slot is reserved in every row, so values and references line up
			const toggleCell = this.el('span', 'credential-item-show', '');
			if (item.secret) {
				const toggle = this.button(shown !== undefined ? 'Hide' : 'Show', 'secondary', async () => {
					if (this.revealed.has(item.id)) {
						this.revealed.delete(item.id);
					} else {
						// UI-202: the identity check first (drawn under this row)
						if (!await this.unlock(row)) {
							return;
						}
						this.revealed.set(item.id, await this.vault.revealValue(entry.id, item.id) ?? '');
					}
					await this.rerender();
				});
				toggle.setAttribute('aria-label', `${shown !== undefined ? 'Hide' : 'Show'} ${item.name}`);
				toggle.title = shown !== undefined ? 'Hide the value' : `Show the value for ${CREDENTIAL_SHOW_FOR_MS / 1000} seconds (needs your PIN or Touch ID)`;
				toggle.classList.add('credential-item-show-btn');
				toggleCell.appendChild(toggle);
			}
			const refText = formatCredentialRef(entry.title, item.name);
			const refCell = this.el('span', 'credential-item-ref-cell', '');
			const ref = this.el('code', 'credential-item-ref', '');
			ref.textContent = refText;
			ref.title = refText;
			// copies the reference (what a component stores), never the value
			const copy = this.el('button', 'credential-ref-copy', '');
			copy.type = 'button';
			copy.title = 'Copy reference';
			copy.setAttribute('aria-label', `Copy reference ${refText}`);
			copy.appendChild(this.el('span', 'codicon codicon-copy', ''));
			copy.onclick = e => {
				e.preventDefault();
				e.stopPropagation();
				this.clipboardService.writeText(refText).then(() => {
					const icon = copy.firstElementChild;
					if (icon) {
						icon.className = 'codicon codicon-check';
						setTimeout(() => { icon.className = 'codicon codicon-copy'; }, 1200);
					}
				}, err => this.notificationService.error(err instanceof Error ? err.message : String(err)));
			};
			refCell.append(ref, copy);
			row.append(name, kind, value, toggleCell, refCell);
			card.appendChild(row);
		}
		return card;
	}

	// ------------------------------------------------------------------ edit

	private startEdit(entry: ICredentialEntry | undefined): void {
		this.editing = entry ? entry.id : 'new';
		this.draftError = '';
		this.draftTitle = entry?.title ?? '';
		this.draftNote = entry?.note ?? '';
		this.draftItems = entry
			? entry.items.map(i => ({ id: i.id, name: i.name, kind: i.kind, secret: i.secret, value: i.secret ? undefined : (i.value ?? ''), hasStoredSecret: i.secret }))
			: [{ name: 'username', kind: 'username', secret: false, value: '', hasStoredSecret: false }, { name: 'password', kind: 'password', secret: true, value: '', hasStoredSecret: false }];
		this.rerender().catch(() => { });
	}

	private renderEditor(entry: ICredentialEntry | undefined): HTMLElement {
		const card = this.el('div', 'credential-entry-editor', '');
		const label = (text: string) => {
			const l = this.el('div', 'credential-field-label', '');
			l.textContent = text;
			return l;
		};
		const titleIn = this.input(this.draftTitle, 'e.g. example.com API', 'Title');
		titleIn.oninput = () => { this.draftTitle = titleIn.value; };
		const noteIn = this.input(this.draftNote, 'Optional note, e.g. what it is for', 'Note');
		noteIn.oninput = () => { this.draftNote = noteIn.value; };
		card.append(label('Title'), titleIn, label('Note'), noteIn);
		if (entry && entry.title) {
			const hint = this.el('div', 'credential-editor-hint', '');
			hint.textContent = 'Renaming is safe: components that reference the old title or item name keep working.';
			card.appendChild(hint);
		}
		card.appendChild(label('Items'));
		const list = this.el('div', 'credential-draft-list', '');
		// UI-74: column headers on the same grid as the item rows
		const colHead = this.el('div', 'credential-draft-head', '');
		for (const [cls, text] of [['cd-name', 'Name'], ['cd-kind', 'Kind'], ['cd-secret', ''], ['cd-value', 'Value'], ['cd-show', ''], ['cd-remove', '']]) {
			const h = this.el('span', cls, '');
			h.textContent = text;
			colHead.appendChild(h);
		}
		list.appendChild(colHead);
		this.draftItems.forEach((item, idx) => list.appendChild(this.renderDraftItem(item, idx)));
		card.appendChild(list);
		const addItem = this.button('Add Item', 'secondary', async () => {
			this.draftItems.push({ name: '', kind: 'token', secret: true, value: '', hasStoredSecret: false });
			await this.rerender();
		});
		addItem.setAttribute('aria-label', 'Add Item');
		addItem.style.alignSelf = 'flex-start';
		card.appendChild(addItem);
		if (this.draftError) {
			const err = this.el('div', 'credential-editor-error', '');
			err.textContent = this.draftError;
			card.appendChild(err);
		}
		const actions = this.el('div', 'credential-editor-actions', '');
		const cancel = this.button('Cancel', 'secondary', async () => {
			this.editing = undefined;
			await this.rerender();
		});
		const save = this.button('Save', 'primary', () => this.saveDraft(entry));
		save.setAttribute('aria-label', 'Save Credential');
		actions.append(cancel, save);
		card.appendChild(actions);
		setTimeout(() => (entry ? undefined : titleIn.focus()), 0);
		return card;
	}

	private renderDraftItem(item: IDraftItem, idx: number): HTMLElement {
		const row = this.el('div', 'credential-draft-item', '');
		const nameIn = this.input(item.name, 'name, e.g. token', 'Item name');
		nameIn.classList.add('cd-name');
		nameIn.oninput = () => { item.name = nameIn.value; };
		const kindSel = this.doc!.createElement('select');
		kindSel.setAttribute('aria-label', 'Item kind');
		for (const k of CREDENTIAL_KINDS) {
			const opt = this.doc!.createElement('option');
			opt.value = k;
			opt.textContent = CREDENTIAL_KIND_LABELS[k];
			opt.selected = k === item.kind;
			kindSel.appendChild(opt);
		}
		kindSel.onchange = async () => {
			item.kind = kindSel.value as CredentialItemKind;
			item.secret = isSecretKind(item.kind, item.kind === 'custom' ? item.secret : undefined);
			await this.rerender();
		};
		const secretCell = this.el('label', 'cd-secret credential-draft-secret', '');
		if (item.kind === 'custom') {
			const cb = this.doc!.createElement('input');
			cb.type = 'checkbox';
			cb.checked = item.secret;
			cb.setAttribute('aria-label', 'Secret');
			cb.onchange = () => { item.secret = cb.checked; };
			const t = this.el('span', '', '');
			t.textContent = 'Secret';
			secretCell.append(cb, t);
		}
		const valueIn = this.input(item.value ?? '', item.hasStoredSecret ? `${MASK} (unchanged)` : (isSecretKind(item.kind, item.secret) ? 'secret value' : 'value'), 'Item value');
		valueIn.classList.add('cd-value');
		const secretField = isSecretKind(item.kind, item.secret);
		valueIn.type = secretField && !(item.shown && this.isUnlocked()) ? 'password' : 'text';
		valueIn.autocomplete = 'off';
		valueIn.oninput = () => { item.value = valueIn.value; };
		// UI-202: Show needs the identity check (it may put the stored value into the field); typing needs none
		const showBtn = this.button(valueIn.type === 'text' && secretField ? 'Hide' : 'Show', 'secondary', async () => {
			if (valueIn.type === 'text') {
				this.hideDraftItem(item);
				await this.rerender();
				return;
			}
			if (!await this.unlock(row)) {
				return;
			}
			if (item.hasStoredSecret && !item.value && item.id && this.editing && this.editing !== 'new') {
				const stored = await this.vault.revealValue(this.editing, item.id);
				if (stored !== undefined) {
					item.value = item.loaded = stored;
				}
			}
			item.shown = true;
			await this.rerender();
		});
		showBtn.title = valueIn.type === 'text' && secretField ? 'Hide the value' : `Show the value for ${CREDENTIAL_SHOW_FOR_MS / 1000} seconds (needs your PIN or Touch ID)`;
		showBtn.classList.add('cd-show');
		showBtn.style.visibility = isSecretKind(item.kind, item.secret) ? 'visible' : 'hidden';
		const removeBtn = this.button('Remove', 'danger', async () => {
			this.draftItems.splice(idx, 1);
			await this.rerender();
		});
		removeBtn.classList.add('cd-remove');
		removeBtn.setAttribute('aria-label', 'Remove Item');
		const kindWrap = accSelectWrap(kindSel);
		kindWrap.classList.add('cd-kind');
		row.append(nameIn, kindWrap, secretCell, valueIn, showBtn, removeBtn);
		return row;
	}

	private async saveDraft(entry: ICredentialEntry | undefined): Promise<void> {
		const others = (await this.vault.getEntries()).filter(e => e.id !== entry?.id).map(e => e.title);
		const items: ICredentialItemInput[] = this.draftItems.map(i => ({
			id: i.id,
			name: i.name.trim(),
			kind: i.kind,
			secret: i.secret,
			// an existing secret with an empty field keeps its stored value
			value: i.hasStoredSecret && !i.value ? undefined : (i.value ?? '')
		}));
		const error = validateCredentialTitle(this.draftTitle, others) || validateCredentialItems(items);
		if (error) {
			this.draftError = error;
			await this.rerender();
			return;
		}
		try {
			const input = { title: this.draftTitle.trim(), note: this.draftNote.trim(), items };
			if (entry) {
				await this.vault.updateEntry(entry.id, input);
			} else {
				await this.vault.createEntry(input);
			}
			this.editing = undefined;
			this.draftError = '';
			this.revealed.clear();
			this.notificationService.status(`Credential '${input.title}' saved.`, { hideAfter: 3000 });
		} catch (err) {
			this.draftError = err instanceof Error ? err.message : String(err);
		}
		await this.rerender();
	}

	private async deleteEntry(entry: ICredentialEntry): Promise<void> {
		const usage = await findCredentialUsages(this.fileService, await this.usageRoots(), [entry.title, ...(entry.previousTitles ?? [])]);
		const detail = usage.count > 0
			? `Used by ${usage.count} component${usage.count === 1 ? '' : 's'} (${usage.files.length} file${usage.files.length === 1 ? '' : 's'}). They will fail with "Credential '${entry.title}/…' not found" until you pick another credential.`
			: 'Not used by any component.';
		// the Settings overlay sits above every workbench layer: hide it while the (in-window) confirm dialog is open
		const overlay = this.container?.closest<HTMLElement>('.anyagent-account-modal-overlay');
		const display = overlay?.style.display ?? '';
		if (overlay) {
			overlay.style.display = 'none';
		}
		let confirmed = false;
		try {
			confirmed = (await this.dialogService.confirm({
				type: usage.count > 0 ? 'warning' : 'question',
				message: `Delete credential '${entry.title}'?`,
				detail: `${detail}\nThe secret values are removed from secure storage. This cannot be undone.`,
				primaryButton: 'Delete'
			})).confirmed;
		} finally {
			if (overlay) {
				overlay.style.display = display;
			}
		}
		if (!confirmed) {
			return;
		}
		await this.vault.deleteEntry(entry.id);
		this.notificationService.status(`Credential '${entry.title}' deleted.`, { hideAfter: 3000 });
		await this.rerender();
	}

	/** Template folder, global workflows and every managed workspace (read-only reference scan). */
	private async usageRoots(): Promise<URI[]> {
		const roots: URI[] = [];
		try {
			const folders = getAnyAgentGlobalFolders(this.storageService, await this.pathService.userHome({ preferLocal: true }));
			roots.push(folders.entityType, folders.entityComponent, folders.workflows);
		} catch {
			// no global folder
		}
		try {
			for (const ws of await this.workspacesExplorerService.getWorkspaces()) {
				if (!ws.isMissing) {
					roots.push(ws.uri);
				}
			}
		} catch {
			// no workspaces
		}
		return roots;
	}

	// ------------------------------------------------------------------ identity check (UI-202)

	private isUnlocked(): boolean {
		return this.unlockedUntil > Date.now();
	}

	/**
	 * True when values may be shown now: within the window of an earlier check, or after a new identity check drawn
	 * under `after`. Without a PIN: "Set a PIN first to show saved passwords" with Set PIN (setting it counts as the check).
	 */
	private async unlock(after: HTMLElement): Promise<boolean> {
		if (this.isUnlocked()) {
			return true;
		}
		if (this.checking) {
			return false;
		}
		this.checking = true;
		const host = this.el('div', 'credential-verify-host', '');
		after.after(host);
		try {
			const status = await this.permissions.identityStatus();
			if (!status.hasPin && !await this.askToSetPin(host)) {
				return false;
			}
			if (status.hasPin && !await renderIdentityCheck(host, this.permissions, SHOW_REASON)) {
				return false;
			}
			// the check (or the new PIN) is used up here; this page may show values for a short time
			if (!this.permissions.takeVerification()) {
				return false;
			}
			this.unlockedUntil = Date.now() + CREDENTIAL_SHOW_FOR_MS;
			clearTimeout(this.hideTimer);
			this.hideTimer = setTimeout(() => {
				this.lock();
				this.rerender().catch(() => { });
			}, CREDENTIAL_SHOW_FOR_MS);
			return true;
		} finally {
			this.checking = false;
			host.remove();
		}
	}

	/** No PIN yet: a plain message and Set PIN (the set-PIN form of the identity check). False: Cancel. */
	private askToSetPin(host: HTMLElement): Promise<boolean> {
		const box = this.el('div', 'credential-no-pin', '');
		box.setAttribute('role', 'alert');
		const text = this.el('div', 'credential-no-pin-text', '');
		text.textContent = 'Set a PIN first to show saved passwords. The 6-digit PIN keeps your saved passwords and protected locations safe on this computer.';
		const actions = this.el('div', 'credential-no-pin-actions', '');
		box.append(text, actions);
		host.appendChild(box);
		return new Promise<boolean>(resolve => {
			const set = this.button('Set PIN', 'primary', async () => {
				box.remove();
				resolve(await renderIdentityCheck(host, this.permissions, SHOW_REASON));
			});
			set.classList.add('credential-set-pin');
			const cancel = this.button('Cancel', 'secondary', () => { box.remove(); resolve(false); });
			cancel.classList.add('credential-no-pin-cancel');
			actions.append(set, cancel);
		});
	}

	/** Hides every shown value (the window ended, or the page is left). */
	private lock(): void {
		clearTimeout(this.hideTimer);
		this.hideTimer = undefined;
		this.unlockedUntil = 0;
		this.revealed.clear();
		this.draftItems.forEach(i => this.hideDraftItem(i));
	}

	private hideDraftItem(item: IDraftItem): void {
		item.shown = false;
		// a stored value that was only shown (not changed) leaves the field: the stored value is kept on Save
		if (item.loaded !== undefined && item.value === item.loaded) {
			item.value = undefined;
		}
		item.loaded = undefined;
	}

	// ------------------------------------------------------------------ helpers

	private async rerender(): Promise<void> {
		if (this.container?.isConnected && this.doc) {
			await this.render(this.container, this.doc);
		}
	}

	private el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, css: string): HTMLElementTagNameMap[K] {
		const e = this.doc!.createElement(tag);
		if (className) {
			e.className = className;
		}
		if (css) {
			e.style.cssText = css;
		}
		return e;
	}

	private button(text: string, kind: ButtonKind, onClick: () => unknown): HTMLButtonElement {
		const b = this.el('button', BUTTON_CLASSES[kind], '');
		b.type = 'button';
		b.textContent = text;
		b.onclick = e => {
			e.preventDefault();
			e.stopPropagation();
			Promise.resolve(onClick()).catch(err => this.notificationService.error(err instanceof Error ? err.message : String(err)));
		};
		return b;
	}

	private input(value: string, placeholder: string, aria: string): HTMLInputElement {
		const i = this.el('input', 'acc-input', '');
		i.value = value;
		i.placeholder = placeholder;
		i.setAttribute('aria-label', aria);
		i.spellcheck = false;
		return i;
	}
}
