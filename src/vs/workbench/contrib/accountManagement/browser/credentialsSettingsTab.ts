/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { IPathService } from '../../../services/path/common/pathService.js';
import { getAnyAgentGlobalFolders } from '../../customModules/common/anyagentGlobalPaths.js';
import { CREDENTIAL_KIND_LABELS, CREDENTIAL_KINDS, CredentialItemKind, formatCredentialRef, ICredentialEntry, ICredentialItemInput, ICredentialVaultService, isSecretKind, validateCredentialItems, validateCredentialTitle } from '../../customModules/common/credentialVault.js';
import { findCredentialUsages } from '../../customModules/browser/credentialUsage.js';
import { IWorkspacesExplorerService } from '../../workspacesExplorer/common/workspacesExplorer.js';

const BTN = 'background: #262626; color: #e5e5e5; border: 1px solid #3a3a3a; padding: 5px 12px; border-radius: 5px; font-size: 12px; cursor: pointer;';
const BTN_PRIMARY = 'background: #2563eb; color: #ffffff; border: 1px solid #2563eb; padding: 5px 14px; border-radius: 5px; font-size: 12px; font-weight: 600; cursor: pointer;';
const BTN_DANGER = 'background: transparent; color: #f87171; border: 1px solid rgba(248, 113, 113, 0.45); padding: 5px 12px; border-radius: 5px; font-size: 12px; cursor: pointer;';
const INPUT = 'padding: 6px 9px; font-size: 12px; background: #121212; border: 1px solid #333333; border-radius: 5px; color: #ffffff; outline: none; box-sizing: border-box;';
const MASK = '••••••••';

interface IDraftItem {
	id?: string;
	name: string;
	kind: CredentialItemKind;
	secret: boolean;
	/** undefined: keep the stored value (an existing secret that was not retyped). */
	value?: string;
	/** An existing secret item: an empty value field keeps the stored value. */
	hasStoredSecret: boolean;
}

/**
 * Settings → Credentials (CI-34): list, add, edit (rename), delete entries and their items. Secret values are shown
 * masked; the "Show" toggle reads one value from secret storage for this page only.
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

	constructor(
		@ICredentialVaultService private readonly vault: ICredentialVaultService,
		@IDialogService private readonly dialogService: IDialogService,
		@INotificationService private readonly notificationService: INotificationService,
		@IFileService private readonly fileService: IFileService,
		@IStorageService private readonly storageService: IStorageService,
		@IPathService private readonly pathService: IPathService,
		@IWorkspacesExplorerService private readonly workspacesExplorerService: IWorkspacesExplorerService
	) {
		super();
		this._register(this.vault.onDidChange(() => {
			if (this.container?.isConnected && !this.editing) {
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

		const head = this.el('div', '', 'display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; margin-bottom: 18px;');
		const headText = this.el('div', '', 'flex: 1; min-width: 0;');
		const h3 = this.el('h3', '', 'margin: 0 0 8px 0; font-size: 18px; font-weight: 600; color: #ffffff;');
		h3.textContent = 'Credentials';
		const p = this.el('p', '', 'margin: 0; font-size: 13px; color: #888888; line-height: 1.5;');
		p.textContent = 'Passwords, tokens and API keys used by components (HTTP Request, SSH, Browser). Secret values are kept in the system\'s secure storage, never in templates or tickets: a component stores only a visible reference such as {{credential:Title/item}}.';
		headText.append(h3, p);
		head.appendChild(headText);
		const addBtn = this.button('Add Credential', BTN_PRIMARY, () => this.startEdit(undefined));
		addBtn.setAttribute('aria-label', 'Add Credential');
		if (this.editing) {
			addBtn.disabled = true;
			addBtn.style.opacity = '0.5';
		}
		head.appendChild(addBtn);
		root.appendChild(head);

		if (this.editing === 'new') {
			root.appendChild(this.renderEditor(undefined));
		}
		if (!entries.length && this.editing !== 'new') {
			const empty = this.el('div', 'credentials-empty', 'background: #1c1c1c; border: 1px dashed #333333; border-radius: 8px; padding: 22px; font-size: 12.5px; color: #888888; text-align: center;');
			empty.textContent = 'No credentials yet. Click "Add Credential" to add one (for example "aimery.link API" with a Username and a Token).';
			root.appendChild(empty);
		}
		for (const entry of entries) {
			root.appendChild(this.editing === entry.id ? this.renderEditor(entry) : this.renderEntry(entry));
		}
	}

	// ------------------------------------------------------------------ view

	private renderEntry(entry: ICredentialEntry): HTMLElement {
		const card = this.el('div', 'credential-entry-card', 'background: #1c1c1c; border: 1px solid #2a2a2a; border-radius: 8px; padding: 14px 16px; margin-bottom: 12px;');
		card.setAttribute('data-title', entry.title);
		const top = this.el('div', '', 'display: flex; align-items: center; gap: 10px; margin-bottom: 8px;');
		const title = this.el('div', 'credential-entry-title', 'flex: 1; min-width: 0; font-size: 14px; font-weight: 600; color: #ffffff; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;');
		// UI-73: a lock codicon, no emoji
		const lock = this.el('span', 'codicon codicon-lock', 'font-size: 13px; margin-right: 6px; vertical-align: -2px;');
		title.append(lock, this.doc!.createTextNode(entry.title));
		top.appendChild(title);
		const editBtn = this.button('Edit', BTN, () => this.startEdit(entry));
		editBtn.setAttribute('aria-label', `Edit ${entry.title}`);
		const delBtn = this.button('Delete', BTN_DANGER, () => this.deleteEntry(entry));
		delBtn.setAttribute('aria-label', `Delete ${entry.title}`);
		top.append(editBtn, delBtn);
		card.appendChild(top);
		if (entry.note) {
			const note = this.el('div', 'credential-entry-note', 'font-size: 12px; color: #888888; margin-bottom: 8px;');
			note.textContent = entry.note;
			card.appendChild(note);
		}
		for (const item of entry.items) {
			const row = this.el('div', 'credential-item-row', 'display: grid; grid-template-columns: minmax(90px, 1fr) 80px minmax(120px, 1.6fr) auto minmax(0, 2fr); gap: 10px; align-items: center; padding: 6px 0; border-top: 1px solid #262626; font-size: 12px;');
			row.setAttribute('data-item', item.name);
			const name = this.el('span', '', 'color: #e5e5e5; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;');
			name.textContent = item.name;
			const kind = this.el('span', '', 'color: #a3a3a3; font-size: 11px;');
			kind.textContent = item.kind === 'custom' ? `Custom${item.secret ? ' (secret)' : ''}` : CREDENTIAL_KIND_LABELS[item.kind];
			const value = this.el('span', 'credential-item-value', 'font-family: var(--vscode-editor-font-family, monospace); color: #d4d4d4; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;');
			const shown = this.revealed.get(item.id);
			value.textContent = item.secret ? (shown ?? MASK) : (item.value || '(empty)');
			const toggleCell = this.el('span', '', '');
			if (item.secret) {
				const toggle = this.button(shown !== undefined ? 'Hide' : 'Show', BTN, async () => {
					if (this.revealed.has(item.id)) {
						this.revealed.delete(item.id);
					} else {
						this.revealed.set(item.id, await this.vault.revealValue(entry.id, item.id) ?? '');
					}
					await this.rerender();
				});
				toggle.style.padding = '2px 10px';
				toggle.setAttribute('aria-label', `${shown !== undefined ? 'Hide' : 'Show'} ${item.name}`);
				toggleCell.appendChild(toggle);
			}
			const ref = this.el('code', 'credential-item-ref', 'font-size: 11px; color: #7dd3fc; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;');
			ref.textContent = formatCredentialRef(entry.title, item.name);
			ref.title = 'Reference stored in a component setting (no value)';
			row.append(name, kind, value, toggleCell, ref);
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
		const card = this.el('div', 'credential-entry-editor', 'background: #1c1c1c; border: 1px solid #2563eb; border-radius: 8px; padding: 16px; margin-bottom: 12px; display: flex; flex-direction: column; gap: 10px;');
		const label = (text: string) => {
			const l = this.el('div', '', 'font-size: 11px; font-weight: 600; color: #a3a3a3; text-transform: uppercase; letter-spacing: 0.03em;');
			l.textContent = text;
			return l;
		};
		const titleIn = this.input(this.draftTitle, 'e.g. aimery.link API', 'Title');
		titleIn.oninput = () => { this.draftTitle = titleIn.value; };
		const noteIn = this.input(this.draftNote, 'Optional note, e.g. what it is for', 'Note');
		noteIn.oninput = () => { this.draftNote = noteIn.value; };
		card.append(label('Title'), titleIn, label('Note'), noteIn);
		if (entry && entry.title) {
			const hint = this.el('div', '', 'font-size: 11px; color: #777777;');
			hint.textContent = 'Renaming is safe: components that reference the old title or item name keep working.';
			card.appendChild(hint);
		}
		card.appendChild(label('Items'));
		const list = this.el('div', '', 'display: flex; flex-direction: column; gap: 6px;');
		this.draftItems.forEach((item, idx) => list.appendChild(this.renderDraftItem(item, idx)));
		card.appendChild(list);
		const addItem = this.button('Add Item', BTN, async () => {
			this.draftItems.push({ name: '', kind: 'token', secret: true, value: '', hasStoredSecret: false });
			await this.rerender();
		});
		addItem.setAttribute('aria-label', 'Add Item');
		addItem.style.alignSelf = 'flex-start';
		card.appendChild(addItem);
		if (this.draftError) {
			const err = this.el('div', 'credential-editor-error', 'font-size: 12px; color: #f87171;');
			err.textContent = this.draftError;
			card.appendChild(err);
		}
		const actions = this.el('div', '', 'display: flex; gap: 8px; justify-content: flex-end;');
		const cancel = this.button('Cancel', BTN, async () => {
			this.editing = undefined;
			await this.rerender();
		});
		const save = this.button('Save', BTN_PRIMARY, () => this.saveDraft(entry));
		save.setAttribute('aria-label', 'Save Credential');
		actions.append(cancel, save);
		card.appendChild(actions);
		setTimeout(() => (entry ? undefined : titleIn.focus()), 0);
		return card;
	}

	private renderDraftItem(item: IDraftItem, idx: number): HTMLElement {
		const row = this.el('div', 'credential-draft-item', 'display: grid; grid-template-columns: minmax(90px, 1fr) 120px auto minmax(140px, 2fr) auto auto; gap: 8px; align-items: center;');
		const nameIn = this.input(item.name, 'name, e.g. token', 'Item name');
		nameIn.oninput = () => { item.name = nameIn.value; };
		const kindSel = this.doc!.createElement('select');
		kindSel.setAttribute('aria-label', 'Item kind');
		kindSel.style.cssText = INPUT;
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
		const secretCell = this.el('label', '', 'display: inline-flex; align-items: center; gap: 4px; font-size: 11px; color: #a3a3a3; white-space: nowrap;');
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
		valueIn.type = isSecretKind(item.kind, item.secret) ? 'password' : 'text';
		valueIn.autocomplete = 'off';
		valueIn.oninput = () => { item.value = valueIn.value; };
		const showBtn = this.button('Show', BTN, () => {
			const hidden = valueIn.type === 'password';
			valueIn.type = hidden ? 'text' : 'password';
			showBtn.textContent = hidden ? 'Hide' : 'Show';
		});
		showBtn.style.padding = '4px 10px';
		showBtn.style.visibility = isSecretKind(item.kind, item.secret) ? 'visible' : 'hidden';
		const removeBtn = this.button('Remove', BTN_DANGER, async () => {
			this.draftItems.splice(idx, 1);
			await this.rerender();
		});
		removeBtn.style.padding = '4px 10px';
		removeBtn.setAttribute('aria-label', 'Remove Item');
		row.append(nameIn, kindSel, secretCell, valueIn, showBtn, removeBtn);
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
			this.notificationService.info(`Credential '${input.title}' saved.`);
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
		this.notificationService.info(`Credential '${entry.title}' deleted.`);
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

	// ------------------------------------------------------------------ helpers

	private async rerender(): Promise<void> {
		if (this.container && this.doc) {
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

	private button(text: string, css: string, onClick: () => unknown): HTMLButtonElement {
		const b = this.el('button', '', css);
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
		const i = this.el('input', '', INPUT + ' width: 100%;');
		i.value = value;
		i.placeholder = placeholder;
		i.setAttribute('aria-label', aria);
		i.spellcheck = false;
		return i;
	}
}
