/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { addDisposableListener, getWindow, isAncestor } from '../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../base/browser/keyboardEvent.js';
import { KeyCode } from '../../../../base/common/keyCodes.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IContextViewService } from '../../../../platform/contextview/browser/contextView.js';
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
	/**
	 * UI-75: how typed text in a secret field is flagged: `warning` (default) a warning line under the field;
	 * `hint` only a subtle info icon inside the field ("Consider storing this in a credential"), e.g. environment
	 * variables, where plain text is normal.
	 */
	readonly plainTextNotice?: 'warning' | 'hint';
}

/** UI-75: tooltip of the subtle hint icon of a secret-looking field holding plain text. */
export const PLAINTEXT_CREDENTIAL_HINT = 'Consider storing this in a credential';

const ICON_BTN = 'display: inline-flex; align-items: center; justify-content: center; flex: 0 0 auto; width: 22px; height: 22px; padding: 0; margin: 0; border: none; border-radius: 3px; background: transparent; color: inherit; opacity: 0.75; cursor: pointer;';
const OPTION = 'display: flex; align-items: center; gap: 6px; width: 100%; box-sizing: border-box; min-height: 24px; padding: 3px 8px; margin: 0; border: none; border-radius: 3px; background: transparent; color: inherit; font-size: 12px; font-family: inherit; text-align: left; cursor: pointer; outline: none;';

/**
 * UI-73: the small text link "Manage credentials" (Settings → Credentials; UI-80: sentence case, like all component UI). One per section, at its top-right; never
 * per field.
 */
export function createManageCredentialsLink(doc: Document, commandService: ICommandService): HTMLButtonElement {
	const link = doc.createElement('button');
	link.type = 'button';
	link.className = 'credential-manage-link';
	link.textContent = 'Manage credentials';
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
 *   opens the Title → item selection (UI-75: a dropdown anchored to the field, never an inline strip);
 * - chosen: the box shows the chip "[lock] Title > item" with a close icon to clear; clicking the chip changes it.
 * The setting holds only `{{credential:Title/item}}` (never the value). The lists refresh when credentials change, so
 * an entry created in Settings → Credentials can be picked right away. Typed text in a secret field shows a warning.
 */
export class CredentialFieldPicker extends Disposable {

	readonly element: HTMLElement;
	readonly box: HTMLElement;
	private readonly chip: HTMLElement;
	private readonly chipText: HTMLElement;
	private readonly pickBtn: HTMLButtonElement;
	private readonly warning: HTMLElement;
	private readonly hint: HTMLElement;
	private entries: readonly ICredentialEntry[] = [];
	/** UI-75: the open selection popup (Title, then item), anchored to the field. */
	private popup: { readonly close: () => void; readonly refresh: () => void } | undefined;
	/** The credential list was read at least once (before that, an unknown reference is not flagged). */
	private loaded = false;
	/** Secret field (typed text is flagged); can change, e.g. when an environment variable is renamed. */
	private secret: boolean;

	constructor(
		private readonly options: ICredentialFieldPickerOptions,
		@ICredentialVaultService private readonly vault: ICredentialVaultService,
		@IContextViewService private readonly contextViewService: IContextViewService,
		@ICommandService private readonly commandService: ICommandService
	) {
		super();
		this.secret = options.secret;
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
		// UI-75: subtle hint (no warning line) for a secret-looking field holding plain text
		this.hint = make('span', 'credential-plaintext-hint codicon codicon-info', 'display: none; flex: 0 0 auto; font-size: 12px; padding: 0 3px; opacity: 0.6; color: var(--vscode-editorInfo-foreground, inherit); cursor: default;');
		this.hint.title = PLAINTEXT_CREDENTIAL_HINT;
		this.hint.setAttribute('aria-label', PLAINTEXT_CREDENTIAL_HINT);
		this.hint.setAttribute('role', 'img');
		this.box.appendChild(this.hint);
		this.pickBtn = make('button', 'credential-use-btn', ICON_BTN);
		this.pickBtn.type = 'button';
		this.pickBtn.title = `Choose a credential (Title, then item) for ${options.fieldLabel}; only a reference is stored`;
		this.pickBtn.setAttribute('aria-label', `Choose credential for ${options.fieldLabel}`);
		this.pickBtn.setAttribute('aria-haspopup', 'listbox');
		this.pickBtn.appendChild(icon('key'));
		this.box.appendChild(this.pickBtn);

		this.warning = make('div', 'credential-plaintext-warning', 'display: none; align-items: center; gap: 4px; font-size: 10.5px; color: var(--vscode-editorWarning-foreground, #d97706);');
		this.warning.append(icon('warning', 'font-size: 11px;'), make('span', '', '', PLAINTEXT_SECRET_WARNING));
		this.element.append(this.warning);

		const stop = (e: Event) => { e.preventDefault(); e.stopPropagation(); };
		this.pickBtn.onclick = e => { stop(e); this.togglePicking(); };
		chipClear.onclick = e => { stop(e); this.closePopup(); this.setValue(''); input.focus(); };
		this.chip.onclick = e => { stop(e); this.togglePicking(); };
		this._register(toDisposable(() => this.closePopup()));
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

	/** UI-75: marks the field as secret or not (e.g. an environment variable renamed to / from a secret-looking name). */
	setSecret(secret: boolean): void {
		if (this.secret !== secret) {
			this.secret = secret;
			this.update();
		}
	}

	/** True while the Title / item selection popup is open. */
	get isPicking(): boolean {
		return !!this.popup;
	}

	/** Opens the Title / item selection (as the key button does): a popup anchored to the field. */
	startPicking(): void {
		if (this.popup || !this.element.isConnected) {
			return;
		}
		// always starts at the titles (the current one is checked)
		this.openPopup(undefined);
	}

	private togglePicking(): void {
		if (this.popup) {
			this.closePopup();
		} else {
			this.startPicking();
		}
	}

	private closePopup(): void {
		this.popup?.close();
	}

	/**
	 * UI-75: the one selection UI of every credential field: a dropdown anchored under the field. Step 1 lists the
	 * credential titles, step 2 the items of the chosen title (Back returns to step 1). Arrow keys move, Enter picks,
	 * Escape (or a click outside) closes it without a change.
	 */
	private openPopup(initialTitle: string | undefined): void {
		const doc = this.box.ownerDocument;
		const store = new DisposableStore();
		let view: HTMLElement | undefined;
		let step: { title: string | undefined } = { title: initialTitle };
		let closed = false;
		const make = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, css: string, text?: string): HTMLElementTagNameMap[K] => {
			const e = doc.createElement(tag);
			if (cls) { e.className = cls; }
			e.style.cssText = css;
			if (text !== undefined) { e.textContent = text; }
			return e;
		};
		let optionEls: HTMLButtonElement[] = [];
		const options = (): HTMLButtonElement[] => optionEls;
		const focusAt = (idx: number) => {
			const list = options();
			if (list.length) {
				list[(idx + list.length) % list.length].focus();
			}
		};
		const render = () => {
			if (!view) {
				return;
			}
			view.textContent = '';
			optionEls = [];
			const entry = step.title !== undefined ? this.entries.find(e => e.title === step.title) : undefined;
			if (step.title !== undefined && !entry) {
				step = { title: undefined };
			}
			const head = make('div', 'credential-popup-head', 'display: flex; align-items: center; gap: 4px; min-height: 22px; padding: 0 4px 4px 4px; margin-bottom: 2px; border-bottom: 1px solid var(--vscode-widget-border, rgba(128, 128, 128, 0.25)); font-size: 11px; font-weight: 600; opacity: 0.85;');
			if (entry) {
				const back = make('button', 'credential-popup-back', `${ICON_BTN} width: 18px; height: 18px;`);
				back.type = 'button';
				back.title = 'Back to the credential titles';
				back.setAttribute('aria-label', 'Back to the credential titles');
				back.appendChild(make('span', 'codicon codicon-chevron-left', 'font-size: 12px;'));
				back.onclick = e => { e.preventDefault(); e.stopPropagation(); step = { title: undefined }; render(); focusAt(0); };
				head.append(back, make('span', '', 'overflow: hidden; text-overflow: ellipsis; white-space: nowrap;', `${entry.title} \u203A choose an item`));
			} else {
				head.append(make('span', '', '', 'Choose a credential'));
			}
			view.appendChild(head);
			const list = make('div', 'credential-popup-list', 'display: flex; flex-direction: column; gap: 1px; max-height: 240px; overflow-y: auto;');
			list.setAttribute('role', 'listbox');
			list.setAttribute('aria-label', entry ? `Items of ${entry.title}` : 'Credential titles');
			view.appendChild(list);
			const addOption = (iconName: string, label: string, detail: string, data: Record<string, string>, onPick: () => void, current: boolean) => {
				const opt = make('button', 'credential-popup-option', OPTION);
				opt.type = 'button';
				opt.setAttribute('role', 'option');
				for (const [k, v] of Object.entries(data)) {
					opt.setAttribute(`data-${k}`, v);
				}
				opt.append(make('span', `codicon codicon-${iconName}`, 'font-size: 13px; flex: 0 0 auto; opacity: 0.8;'), make('span', 'credential-popup-option-label', 'flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;', label));
				if (detail) {
					opt.appendChild(make('span', '', 'flex: 0 0 auto; font-size: 11px; opacity: 0.6;', detail));
				}
				if (current) {
					opt.setAttribute('aria-selected', 'true');
					opt.appendChild(make('span', 'codicon codicon-check', 'font-size: 12px; flex: 0 0 auto;'));
				}
				const hover = (on: boolean) => { opt.style.background = on ? 'var(--vscode-list-hoverBackground, rgba(128, 128, 128, 0.18))' : 'transparent'; };
				opt.onmouseenter = () => hover(true);
				opt.onmouseleave = () => { if (doc.activeElement !== opt) { hover(false); } };
				opt.onfocus = () => { opt.style.background = 'var(--vscode-list-activeSelectionBackground, rgba(59, 130, 246, 0.3))'; opt.style.color = 'var(--vscode-list-activeSelectionForeground, inherit)'; };
				opt.onblur = () => { hover(false); opt.style.color = 'inherit'; };
				opt.onclick = e => { e.preventDefault(); e.stopPropagation(); onPick(); };
				list.appendChild(opt);
				optionEls.push(opt);
			};
			const currentRef = parseSingleCredentialRef(this.options.input.value);
			if (entry) {
				for (const item of entry.items) {
					addOption('key', item.name, CREDENTIAL_KIND_LABELS[item.kind], { title: entry.title, item: item.name }, () => {
						close();
						this.setValue(formatCredentialRef(entry.title, item.name));
					}, currentRef?.title === entry.title && currentRef.item === item.name);
				}
				if (!entry.items.length) {
					list.appendChild(make('div', 'credential-popup-empty', 'padding: 6px 8px; font-size: 11.5px; opacity: 0.7;', 'This credential has no items.'));
				}
			} else {
				for (const e of this.entries) {
					addOption('lock', e.title, e.items.length === 1 ? '1 item' : `${e.items.length} items`, { title: e.title }, () => {
						step = { title: e.title };
						render();
						focusAt(0);
					}, currentRef?.title === e.title);
				}
				if (!this.entries.length) {
					const empty = make('div', 'credential-popup-empty', 'display: flex; flex-direction: column; gap: 6px; padding: 6px 8px; font-size: 11.5px;');
					empty.appendChild(make('span', '', 'opacity: 0.75;', 'No credentials yet.'));
					const manage = createManageCredentialsLink(doc, this.commandService);
					manage.style.marginLeft = '0';
					manage.style.alignSelf = 'flex-start';
					manage.addEventListener('click', () => close());
					empty.appendChild(manage);
					list.appendChild(empty);
				}
			}
		};
		const close = () => {
			if (closed) {
				return;
			}
			closed = true;
			open.close();
		};
		const open = this.contextViewService.showContextView({
			getAnchor: () => this.box,
			render: container => {
				view = make('div', 'anyagent-credential-popup', `box-sizing: border-box; min-width: ${Math.max(220, Math.min(360, this.box.getBoundingClientRect().width))}px; max-width: 420px; padding: 6px 4px 4px 4px; border-radius: 6px; border: 1px solid var(--vscode-widget-border, var(--vscode-editorWidget-border, rgba(128, 128, 128, 0.35))); background: var(--vscode-editorWidget-background, var(--vscode-quickInput-background, #252526)); color: var(--vscode-editorWidget-foreground, var(--vscode-foreground, inherit)); box-shadow: 0 4px 16px var(--vscode-widget-shadow, rgba(0, 0, 0, 0.36)); font-size: 12px;`);
				view.setAttribute('data-field', this.options.fieldLabel);
				container.appendChild(view);
				render();
				store.add(addDisposableListener(view, 'keydown', e => {
					const ev = new StandardKeyboardEvent(e);
					const list = options();
					const idx = list.findIndex(o => o === doc.activeElement);
					if (ev.keyCode === KeyCode.Escape) {
						ev.preventDefault(); ev.stopPropagation();
						close();
						this.pickBtn.focus();
					} else if (ev.keyCode === KeyCode.DownArrow) {
						ev.preventDefault(); ev.stopPropagation();
						focusAt(idx + 1);
					} else if (ev.keyCode === KeyCode.UpArrow) {
						ev.preventDefault(); ev.stopPropagation();
						focusAt(idx < 0 ? -1 : idx - 1);
					} else if ((ev.keyCode === KeyCode.LeftArrow || ev.keyCode === KeyCode.Backspace) && step.title !== undefined) {
						ev.preventDefault(); ev.stopPropagation();
						step = { title: undefined };
						render();
						focusAt(0);
					}
				}));
				// a click / scroll elsewhere closes it (it would no longer sit under its field)
				const win = getWindow(this.box);
				store.add(addDisposableListener(win.document, 'mousedown', e => {
					const t = e.target;
					if (view && !(t instanceof win.Node && (isAncestor(t, view) || isAncestor(t, this.box)))) {
						close();
					}
				}, true));
				store.add(addDisposableListener(win.document, 'scroll', e => {
					const t = e.target;
					if (view && !(t instanceof win.Node && isAncestor(t, view))) {
						close();
					}
				}, true));
				return store;
			},
			focus: () => focusAt(0),
			onHide: () => {
				closed = true;
				store.dispose();
				if (this.popup === handle) {
					this.popup = undefined;
				}
			},
			// click / focus events are handled above
			onDOMEvent: () => { }
		});
		const handle = { close, refresh: render };
		this.popup = handle;
		focusAt(0);
	}

	private async load(): Promise<void> {
		this.entries = [...await this.vault.getEntries()].sort((a, b) => a.title.localeCompare(b.title));
		this.loaded = true;
		this.popup?.refresh();
		this.update();
	}

	private setValue(value: string): void {
		const input = this.options.input;
		input.value = value;
		input.dispatchEvent(new Event('input', { bubbles: false }));
		input.dispatchEvent(new Event('change', { bubbles: false }));
		this.update();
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
		const plain = this.secret && !ref && isPlaintextSecretValue(value);
		const hintMode = this.options.plainTextNotice === 'hint';
		this.warning.style.display = plain && !hintMode ? 'flex' : 'none';
		this.hint.style.display = plain && hintMode ? 'inline-flex' : 'none';
	}
}
