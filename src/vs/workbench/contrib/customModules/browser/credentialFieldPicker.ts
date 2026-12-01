/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { CREDENTIAL_KIND_LABELS, credentialRefLabel, findCredentialItem, formatCredentialRef, ICredentialEntry, ICredentialVaultService, isPlaintextSecretValue, parseSingleCredentialRef } from '../common/credentialVault.js';

/** Command that opens Settings → Credentials (registered by accountManagement). */
export const OPEN_CREDENTIALS_SETTINGS_COMMAND = 'anyagent.openCredentialsSettings';

/** Text of the warning under a secret setting that holds typed text. */
export const PLAINTEXT_SECRET_WARNING = 'Stored as plain text — use a credential instead';

/** UI-73: the one CSS class of every credential field (the input-style box). */
export const CREDENTIAL_FIELD_CLASS = 'anyagent-credential-field';
/** UI-73: the one height of every credential field. */
export const CREDENTIAL_FIELD_HEIGHT = '28px';

export interface ICredentialFieldPickerOptions {
	/**
	 * The existing text input of the setting. It is moved into the credential field box (same place in the page); the
	 * chosen reference is written into it and `input` + `change` are fired.
	 */
	readonly input: HTMLInputElement;
	/** A secret setting (password, token, API key): typed text shows the plain-text warning. */
	readonly secret: boolean;
	/** Name of the setting, used in tooltips / aria labels (e.g. "Bearer token"). */
	readonly fieldLabel: string;
	/** Typing a value (or a {variable}) is allowed besides choosing a credential (default true). */
	readonly allowTyping?: boolean;
	/** Small buttons shown inside the box before the picker button (e.g. show / hide of a password). */
	readonly extraButtons?: readonly HTMLElement[];
}

const SELECT = 'font-size: 11px; padding: 2px 6px; border-radius: 4px; border: 1px solid var(--vscode-dropdown-border, rgba(128, 128, 128, 0.35)); background: var(--vscode-dropdown-background, transparent); color: var(--vscode-dropdown-foreground, inherit); max-width: 220px; min-width: 0;';
const ICON_BTN = 'display: inline-flex; align-items: center; justify-content: center; flex: 0 0 auto; width: 22px; height: 22px; padding: 0; margin: 0; border: none; border-radius: 3px; background: transparent; color: inherit; opacity: 0.75; cursor: pointer;';
const TEXT_BTN = 'cursor: pointer; font-size: 11px; padding: 2px 8px; border-radius: 4px; border: 1px solid var(--vscode-button-border, rgba(128, 128, 128, 0.35)); background: var(--vscode-button-secondaryBackground, rgba(128, 128, 128, 0.15)); color: var(--vscode-button-secondaryForeground, inherit); white-space: nowrap;';

/**
 * UI-73: the small text link "Manage Credentials" (Settings → Credentials). One per section, at its top-right; never
 * per field.
 */
export function createManageCredentialsLink(doc: Document, commandService: ICommandService): HTMLButtonElement {
	const link = doc.createElement('button');
	link.type = 'button';
	link.className = 'credential-manage-link';
	link.textContent = 'Manage Credentials';
	link.title = 'Open Settings → Credentials to view, add or edit credentials';
	link.style.cssText = 'margin-left: auto; padding: 0; border: none; background: transparent; color: var(--vscode-textLink-foreground, #3794ff); font-size: 11px; cursor: pointer; white-space: nowrap; flex: 0 0 auto;';
	link.onclick = e => {
		e.preventDefault();
		e.stopPropagation();
		commandService.executeCommand(OPEN_CREDENTIALS_SETTINGS_COMMAND).catch(() => { });
	};
	return link;
}

/**
 * UI-73 credential field, the same control wherever a credential can be chosen (HTTP auth / headers / parameters,
 * SSH user / password, Browser login, Shell environment, and the designer equivalents):
 * - empty: an input-style box (typing allowed where plain text is) with a key icon button inside its right edge that
 *   opens the Title → item selection;
 * - chosen: the box shows the chip "[lock] Title > item" with a close icon to clear; clicking the chip changes it.
 * The setting holds only `{{credential:Title/item}}` (never the value). The lists refresh when credentials change, so
 * an entry created in Settings → Credentials can be picked right away. Typed text in a secret field shows a warning.
 */
export class CredentialFieldPicker extends Disposable {

	readonly element: HTMLElement;
	readonly box: HTMLElement;
	private readonly chip: HTMLElement;
	private readonly chipText: HTMLElement;
	private readonly pickRow: HTMLElement;
	private readonly titleSelect: HTMLSelectElement;
	private readonly itemSelect: HTMLSelectElement;
	private readonly pickBtn: HTMLButtonElement;
	private readonly warning: HTMLElement;
	private entries: readonly ICredentialEntry[] = [];
	private picking = false;
	/** The credential list was read at least once (before that, an unknown reference is not flagged). */
	private loaded = false;

	constructor(
		private readonly options: ICredentialFieldPickerOptions,
		@ICredentialVaultService private readonly vault: ICredentialVaultService
	) {
		super();
		const input = options.input;
		const doc = input.ownerDocument;
		const make = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, css: string, text?: string): HTMLElementTagNameMap[K] => {
			const e = doc.createElement(tag);
			if (cls) { e.className = cls; }
			e.style.cssText = css;
			if (text !== undefined) { e.textContent = text; }
			return e;
		};
		const icon = (name: string, css = 'font-size: 13px;') => make('span', `codicon codicon-${name}`, css);

		this.element = make('div', 'anyagent-credential-picker', 'display: flex; flex-direction: column; gap: 4px; min-width: 0; flex: 1 1 auto; width: 100%;');
		this.element.setAttribute('data-field', options.fieldLabel);
		this.box = make('div', CREDENTIAL_FIELD_CLASS, `display: flex; align-items: center; gap: 2px; box-sizing: border-box; height: ${CREDENTIAL_FIELD_HEIGHT}; min-width: 0; width: 100%; padding: 0 3px 0 0; border: 1px solid var(--vscode-input-border, rgba(128, 128, 128, 0.35)); border-radius: 4px; background: var(--vscode-input-background, rgba(0, 0, 0, 0.2)); color: var(--vscode-input-foreground, inherit); font-size: 12px; overflow: hidden;`);

		// the input moves into the box, at its place in the page
		input.replaceWith(this.element);
		this.element.appendChild(this.box);
		input.style.cssText = 'flex: 1 1 auto; min-width: 0; width: 100%; height: 100%; box-sizing: border-box; margin: 0; padding: 0 8px; border: none; outline: none; background: transparent; color: inherit; font-size: 12px; font-family: var(--vscode-editor-font-family, monospace); box-shadow: none;';
		if (options.allowTyping === false) {
			input.readOnly = true;
			input.placeholder = 'Choose credential…';
			input.style.cursor = 'pointer';
			input.addEventListener('click', () => this.startPicking());
		} else if (!input.placeholder) {
			input.placeholder = 'Choose credential…';
		}
		this.box.appendChild(input);

		this.chip = make('span', 'credential-ref-chip', 'display: none; align-items: center; gap: 4px; flex: 0 1 auto; min-width: 0; max-width: calc(100% - 30px); height: 20px; margin-left: 4px; padding: 0 2px 0 6px; border-radius: 3px; background: var(--vscode-badge-background, rgba(59, 130, 246, 0.18)); color: var(--vscode-badge-foreground, inherit); font-size: 11px; cursor: pointer; white-space: nowrap;');
		this.chip.appendChild(icon('lock', 'font-size: 12px; flex: 0 0 auto;'));
		this.chipText = make('span', 'credential-ref-chip-text', 'overflow: hidden; text-overflow: ellipsis; min-width: 0;');
		this.chip.appendChild(this.chipText);
		const chipClear = make('button', 'credential-chip-clear', `${ICON_BTN} width: 16px; height: 16px;`);
		chipClear.type = 'button';
		chipClear.title = 'Clear the credential';
		chipClear.setAttribute('aria-label', `Clear credential for ${options.fieldLabel}`);
		chipClear.appendChild(icon('close', 'font-size: 12px;'));
		this.chip.appendChild(chipClear);
		this.box.insertBefore(this.chip, input);

		for (const extra of options.extraButtons ?? []) {
			extra.style.position = 'static';
			this.box.appendChild(extra);
		}
		this.pickBtn = make('button', 'credential-use-btn', ICON_BTN);
		this.pickBtn.type = 'button';
		this.pickBtn.title = `Choose a credential (Title, then item) for ${options.fieldLabel}; only a reference is stored`;
		this.pickBtn.setAttribute('aria-label', `Choose credential for ${options.fieldLabel}`);
		this.pickBtn.appendChild(icon('key'));
		this.box.appendChild(this.pickBtn);

		this.pickRow = make('div', 'credential-pick-row', 'display: none; align-items: center; gap: 6px; flex-wrap: wrap; min-width: 0;');
		this.titleSelect = make('select', 'credential-title-select', SELECT);
		this.titleSelect.setAttribute('aria-label', 'Credential title');
		this.itemSelect = make('select', 'credential-item-select', SELECT);
		this.itemSelect.setAttribute('aria-label', 'Credential item');
		const cancelBtn = make('button', 'credential-cancel-btn', TEXT_BTN, 'Cancel');
		cancelBtn.type = 'button';
		this.pickRow.append(this.titleSelect, make('span', '', 'opacity: 0.6; font-size: 11px;', '\u203A'), this.itemSelect, cancelBtn);

		this.warning = make('div', 'credential-plaintext-warning', 'display: none; align-items: center; gap: 4px; font-size: 10.5px; color: var(--vscode-editorWarning-foreground, #d97706);');
		this.warning.append(icon('warning', 'font-size: 11px;'), make('span', '', '', PLAINTEXT_SECRET_WARNING));
		this.element.append(this.pickRow, this.warning);

		const stop = (e: Event) => { e.preventDefault(); e.stopPropagation(); };
		this.pickBtn.onclick = e => { stop(e); this.startPicking(); };
		cancelBtn.onclick = e => { stop(e); this.picking = false; this.update(); };
		chipClear.onclick = e => { stop(e); this.setValue(''); input.focus(); };
		this.chip.onclick = e => { stop(e); this.startPicking(); };
		for (const el of [this.titleSelect, this.itemSelect]) {
			el.onmousedown = e => e.stopPropagation();
			el.onclick = e => e.stopPropagation();
		}
		this.titleSelect.onchange = () => this.refreshItems();
		this.itemSelect.onchange = () => {
			const title = this.titleSelect.value;
			const item = this.itemSelect.value;
			if (title && item) {
				this.picking = false;
				this.setValue(formatCredentialRef(title, item));
			}
		};
		const onInput = () => this.update();
		input.addEventListener('input', onInput);
		this._register({ dispose: () => input.removeEventListener('input', onInput) });
		this._register(this.vault.onDidChange(() => {
			if (!this.element.isConnected) {
				this.dispose();
				return;
			}
			this.load().catch(() => { });
		}));
		this.update();
		this.load().catch(() => { });
	}

	/** Opens the Title / item selection (as the key button does). */
	startPicking(): void {
		this.picking = true;
		this.refreshSelects();
		this.update();
		this.titleSelect.focus();
	}

	private async load(): Promise<void> {
		this.entries = [...await this.vault.getEntries()].sort((a, b) => a.title.localeCompare(b.title));
		this.loaded = true;
		this.refreshSelects();
		this.update();
	}

	private setValue(value: string): void {
		const input = this.options.input;
		input.value = value;
		input.dispatchEvent(new Event('input', { bubbles: false }));
		input.dispatchEvent(new Event('change', { bubbles: false }));
		this.update();
	}

	private refreshSelects(): void {
		const doc = this.titleSelect.ownerDocument;
		const keepTitle = this.titleSelect.value;
		this.titleSelect.textContent = '';
		const ph = doc.createElement('option');
		ph.value = '';
		ph.textContent = this.entries.length ? 'Select credential…' : 'No credentials yet: use Manage Credentials';
		this.titleSelect.appendChild(ph);
		for (const e of this.entries) {
			const o = doc.createElement('option');
			o.value = e.title;
			o.textContent = e.title;
			o.selected = e.title === keepTitle;
			this.titleSelect.appendChild(o);
		}
		this.refreshItems();
	}

	private refreshItems(): void {
		const doc = this.itemSelect.ownerDocument;
		const entry = this.entries.find(e => e.title === this.titleSelect.value);
		this.itemSelect.textContent = '';
		const ph = doc.createElement('option');
		ph.value = '';
		ph.textContent = entry ? 'Select item…' : '(choose a title first)';
		this.itemSelect.appendChild(ph);
		this.itemSelect.disabled = !entry;
		for (const item of entry?.items ?? []) {
			const o = doc.createElement('option');
			o.value = item.name;
			o.textContent = `${item.name} (${CREDENTIAL_KIND_LABELS[item.kind]})`;
			this.itemSelect.appendChild(o);
		}
	}

	private update(): void {
		const input = this.options.input;
		const value = input.value;
		const ref = parseSingleCredentialRef(value);
		input.style.display = ref ? 'none' : '';
		for (const extra of this.options.extraButtons ?? []) {
			extra.style.display = ref ? 'none' : '';
		}
		this.chip.style.display = ref ? 'inline-flex' : 'none';
		if (ref) {
			const hit = findCredentialItem(this.entries, ref.title, ref.item);
			this.chipText.textContent = hit ? credentialRefLabel({ title: hit.entry.title, item: hit.item.name }) : credentialRefLabel(ref);
			this.chip.title = hit ? `Reference stored: ${ref.raw} (click to change)` : `Credential '${ref.title}/${ref.item}' not found — open Settings → Credentials`;
			this.chip.style.outline = hit || !this.loaded ? '' : '1px solid var(--vscode-errorForeground, #f87171)';
		}
		// with a chip, a spacer keeps the key button at the right edge
		this.box.style.justifyContent = ref ? 'space-between' : '';
		this.pickRow.style.display = this.picking ? 'flex' : 'none';
		this.warning.style.display = this.options.secret && !ref && isPlaintextSecretValue(value) ? 'flex' : 'none';
	}
}
