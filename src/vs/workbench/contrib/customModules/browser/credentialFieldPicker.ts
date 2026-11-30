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

export interface ICredentialFieldPickerOptions {
	/** The existing text input of the setting. The picker writes the reference into it and fires `input` + `change`. */
	readonly input: HTMLInputElement;
	/** Element hidden while the value is a reference (default: the input). */
	readonly inputHost?: HTMLElement;
	/** More elements hidden while the value is a reference (e.g. a show / hide button of the input). */
	readonly extraHidden?: readonly HTMLElement[];
	/** Where the picker controls go (default: right after `inputHost`, as a sibling). */
	readonly container?: HTMLElement;
	/** A secret setting (password, token, API key): typed text shows the plain-text warning. */
	readonly secret: boolean;
	/** Name of the setting, used in tooltips / aria labels (e.g. "Bearer token"). */
	readonly fieldLabel: string;
	/** Text of the pick button while no credential is set (default "Use Credential"). */
	readonly pickLabel?: string;
	/**
	 * CI-108: one compact inline control: a "(lock) Use credential" button next to the input, and once chosen the chip
	 * "(lock) Title > item" (click: change) with a small x to clear. No per-field Manage Credentials button (the section
	 * shows a single one).
	 */
	readonly compact?: boolean;
}

const BTN = 'cursor: pointer; font-size: 11px; padding: 2px 8px; border-radius: 4px; border: 1px solid var(--vscode-button-border, rgba(128, 128, 128, 0.35)); background: var(--vscode-button-secondaryBackground, rgba(128, 128, 128, 0.15)); color: var(--vscode-button-secondaryForeground, inherit); white-space: nowrap;';
const SELECT = 'font-size: 11px; padding: 2px 6px; border-radius: 4px; border: 1px solid var(--vscode-dropdown-border, rgba(128, 128, 128, 0.35)); background: var(--vscode-dropdown-background, transparent); color: var(--vscode-dropdown-foreground, inherit); max-width: 220px;';

/**
 * CI-34 credential picker for a component setting that takes a secret or a login: choose a credential Title, then an
 * item; the setting then holds only `{{credential:Title/item}}` and shows "(lock) Title > item" (never the value).
 * "Manage Credentials" opens Settings → Credentials; the lists refresh when credentials change, so an entry created
 * there can be picked right away. Typed text still works (older templates) but shows a subtle warning.
 */
export class CredentialFieldPicker extends Disposable {

	readonly element: HTMLElement;
	private readonly chip: HTMLElement;
	private readonly chipText: HTMLElement;
	private readonly pickRow: HTMLElement;
	private readonly titleSelect: HTMLSelectElement;
	private readonly itemSelect: HTMLSelectElement;
	private readonly useBtn: HTMLButtonElement;
	private readonly clearBtn: HTMLButtonElement;
	private readonly warning: HTMLElement;
	private entries: readonly ICredentialEntry[] = [];
	private picking = false;
	private readonly compactClear: HTMLButtonElement;
	/** The credential list was read at least once (before that, an unknown reference is not flagged). */
	private loaded = false;
	/** Inline `display` of the elements hidden while a reference is set (restored when it is cleared). */
	private readonly shownDisplay = new Map<HTMLElement, string>();

	constructor(
		private readonly options: ICredentialFieldPickerOptions,
		@ICredentialVaultService private readonly vault: ICredentialVaultService,
		@ICommandService private readonly commandService: ICommandService
	) {
		super();
		const doc = options.input.ownerDocument;
		const make = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, css: string, text?: string): HTMLElementTagNameMap[K] => {
			const e = doc.createElement(tag);
			if (cls) { e.className = cls; }
			e.style.cssText = css;
			if (text !== undefined) { e.textContent = text; }
			return e;
		};
		this.element = make('div', 'anyagent-credential-picker', 'display: flex; flex-direction: column; gap: 4px; width: 100%; min-width: 0;');
		this.element.setAttribute('data-field', options.fieldLabel);

		const bar = make('div', 'credential-picker-bar', 'display: flex; align-items: center; gap: 6px; flex-wrap: wrap; min-width: 0;');
		this.chip = make('span', 'credential-ref-chip', 'display: none; align-items: center; gap: 4px; font-size: 11px; padding: 2px 8px; border-radius: 10px; border: 1px solid var(--vscode-focusBorder, #3b82f6); background: var(--vscode-badge-background, rgba(59, 130, 246, 0.15)); color: var(--vscode-badge-foreground, inherit); max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;');
		this.chipText = make('span', 'credential-ref-chip-text', 'overflow: hidden; text-overflow: ellipsis;');
		this.chip.appendChild(this.chipText);

		this.useBtn = make('button', 'credential-use-btn', BTN, 'Use Credential');
		this.useBtn.type = 'button';
		this.useBtn.title = `Pick a credential (Title, then item) for ${options.fieldLabel}; only a reference is stored`;
		this.useBtn.setAttribute('aria-label', `Use Credential for ${options.fieldLabel}`);
		this.clearBtn = make('button', 'credential-clear-btn', BTN, 'Clear');
		this.clearBtn.type = 'button';
		this.clearBtn.title = 'Remove the credential reference (type a value or a {variable} instead)';
		this.clearBtn.setAttribute('aria-label', `Clear credential for ${options.fieldLabel}`);
		const manageBtn = make('button', 'credential-manage-btn', BTN, 'Manage Credentials');
		manageBtn.type = 'button';
		manageBtn.title = 'Open Settings → Credentials to view, add or edit credentials';
		manageBtn.setAttribute('aria-label', 'Manage Credentials');
		bar.append(this.chip, this.useBtn, this.clearBtn, manageBtn);
		this.compactClear = make('button', 'credential-chip-clear', 'cursor: pointer; border: none; background: transparent; color: inherit; padding: 0 0 0 4px; font-size: 12px; line-height: 1; opacity: 0.75;', '\u00D7');
		this.compactClear.type = 'button';
		this.compactClear.title = 'Clear the credential';
		this.compactClear.setAttribute('aria-label', `Clear credential for ${options.fieldLabel}`);
		if (options.compact) {
			manageBtn.style.display = 'none';
			this.chip.appendChild(this.compactClear);
			this.chip.style.cursor = 'pointer';
			this.element.style.width = 'auto';
			this.element.style.flex = '0 1 auto';
			this.element.style.minWidth = '0';
		}

		this.pickRow = make('div', 'credential-pick-row', 'display: none; align-items: center; gap: 6px; flex-wrap: wrap;');
		this.titleSelect = make('select', 'credential-title-select', SELECT);
		this.titleSelect.setAttribute('aria-label', 'Credential title');
		this.itemSelect = make('select', 'credential-item-select', SELECT);
		this.itemSelect.setAttribute('aria-label', 'Credential item');
		const cancelBtn = make('button', 'credential-cancel-btn', BTN, 'Cancel');
		cancelBtn.type = 'button';
		this.pickRow.append(this.titleSelect, make('span', '', 'opacity: 0.6; font-size: 11px;', '\u203A'), this.itemSelect, cancelBtn);

		this.warning = make('div', 'credential-plaintext-warning', 'display: none; font-size: 10.5px; color: var(--vscode-editorWarning-foreground, #d97706); opacity: 0.85;', `⚠ ${PLAINTEXT_SECRET_WARNING}`);
		this.element.append(bar, this.pickRow, this.warning);

		if (options.container) {
			options.container.appendChild(this.element);
		} else {
			(options.inputHost ?? options.input).insertAdjacentElement('afterend', this.element);
		}

		const stop = (e: Event) => { e.preventDefault(); e.stopPropagation(); };
		this.useBtn.onclick = e => { stop(e); this.picking = true; this.refreshSelects(); this.update(); };
		cancelBtn.onclick = e => { stop(e); this.picking = false; this.update(); };
		this.clearBtn.onclick = e => { stop(e); this.setValue(''); this.options.input.focus(); };
		this.compactClear.onclick = e => { stop(e); this.setValue(''); this.options.input.focus(); };
		this.chip.onclick = e => {
			if (this.options.compact) {
				stop(e);
				this.startPicking();
			}
		};
		manageBtn.onclick = e => { stop(e); this.commandService.executeCommand(OPEN_CREDENTIALS_SETTINGS_COMMAND).catch(() => { }); };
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
		options.input.addEventListener('input', onInput);
		this._register({ dispose: () => options.input.removeEventListener('input', onInput) });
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

	/** Opens the Title / item selection (as the "Use Credential" button does). */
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
		ph.textContent = this.entries.length ? 'Select credential…' : 'No credentials yet — Manage Credentials';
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
		const value = this.options.input.value;
		const ref = parseSingleCredentialRef(value);
		const host = this.options.inputHost ?? this.options.input;
		for (const el of [host, ...(this.options.extraHidden ?? [])]) {
			if (!this.shownDisplay.has(el)) {
				this.shownDisplay.set(el, el.style.display === 'none' ? '' : el.style.display);
			}
			el.style.display = ref ? 'none' : this.shownDisplay.get(el)!;
		}
		this.chip.style.display = ref ? 'inline-flex' : 'none';
		if (ref) {
			const hit = findCredentialItem(this.entries, ref.title, ref.item);
			const label = hit ? credentialRefLabel({ title: hit.entry.title, item: hit.item.name }) : credentialRefLabel(ref);
			this.chipText.textContent = `\u{1F512} ${label}`;
			this.chip.title = hit ? `Reference stored: ${ref.raw}` : `Credential '${ref.title}/${ref.item}' not found — open Settings → Credentials`;
			this.chip.style.borderColor = hit || !this.loaded ? '' : 'var(--vscode-errorForeground, #f87171)';
		}
		if (this.options.compact) {
			// one control: the button while no credential is chosen, the chip (click: change, ×: clear) once it is
			this.useBtn.textContent = this.options.pickLabel ?? '\u{1F512} Use credential';
			this.useBtn.style.display = this.picking || ref ? 'none' : '';
			this.clearBtn.style.display = 'none';
			if (ref) {
				this.chip.title = `${this.chip.title} \u2014 click to change`;
			}
		} else {
			this.useBtn.textContent = ref ? 'Change' : (this.options.pickLabel ?? 'Use Credential');
			this.useBtn.style.display = this.picking ? 'none' : '';
			this.clearBtn.style.display = ref && !this.picking ? '' : 'none';
		}
		this.pickRow.style.display = this.picking ? 'flex' : 'none';
		this.warning.style.display = this.options.secret && !ref && isPlaintextSecretValue(value) ? '' : 'none';
	}
}
