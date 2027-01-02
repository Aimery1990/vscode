/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * UI-79: the shared component card / component settings style layer. The styles live in media/componentCard.css (theme
 * tokens only, so dark and light themes both work); these helpers build the DOM that carries them. Every component
 * card (ticket page) and component settings panel (template designer, a Freestyle ticket's settings dialog) can use
 * them; UI-80 restyles the other components with the same helpers.
 *
 * Card (ticket page)
 *   accCardHeader({ icon, title, typeLabel, actions })  header row: icon, title, type pill, right-aligned actions
 *   accCardSubline(target, varSlot)                     "Provider / model" line with the "-> var" pill on the right
 *   accDivider()                                        full-bleed horizontal rule between card zones
 *   card root: add ACC_CARD_CLASS ('acc-card') to the card element
 * Sections
 *   accSectionHeader(title, { aside, subtitle })        a section title with right-aligned extras (pills, toggles)
 *   accPanel(...children)                               a boxed section of a settings panel
 *   accField(label, control)                            a label above a full-width input / select
 *   accSelectWrap(select)                               a native select drawn like the other fields, with a chevron
 * Small controls
 *   accPill(text, variant?, icon?)                      status pill: 'neutral' | 'accent' | 'warning' | 'error' | 'success' | 'mono'
 *   accChip(text, attrs?) / accChipRow(chips)           "+ {Title}" insert chips and their wrapping row
 *   accFilterPill(text, pressed, attrs?)                a filter choice of a wrapping filter row ('acc-filter-row'; UI-84)
 *   accButton(label, 'primary' | 'secondary', { icon, small, attrs })
 *   accIconButton(icon, title, attrs?)                  icon-only button (copy, clear, menu, lock, trash, mic)
 *   accToggle({ checked, ariaLabel, variant, onChange })  switch (role="switch", aria-checked); returns { element, setChecked }
 *   accToggleRow(label, toggle, variant?)               "Shown in ticket [switch]" / "Enabled [switch]" / "Ignore errors [switch]"
 *   accLink(label, onClick)                             text link ("Manage credentials")
 *   accTextbox(area, { top, bottom })                   a text area / tokenized display with corner icon groups
 *   accOutputBox(placeholder) / accOutputPlaceholder(text)  output area and its italic empty state
 *   accShortenedHint() / setShortenedText(box, full, hint)  CI-153: shortened box text + "Copy gets the full text" hint
 *   accShowMenu(anchor, items)                          small popup menu (the card's "..." menu)
 *   accInfoButton(label, lines)                         UI-183: "i" button next to a title; a click shows the details in a popup
 * Dialog frame
 *   accDialogFrame({ icon, title, headerExtras, body, footerStart, footerEnd })
 * Hidden-but-kept parts use ACC_HIDDEN_CLASS ('acc-hidden').
 */

import './media/componentCard.css';
import { $, addDisposableListener, append, getWindow, reset } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { DISPLAY_MAX_CHARS, FULL_COPY_HINT, shortenForDisplay } from '../common/fullCopyText.js';

export const ACC_CARD_CLASS = 'acc-card';
export const ACC_HIDDEN_CLASS = 'acc-hidden';

type Attrs = Record<string, string | undefined>;

export type AccPillVariant = 'neutral' | 'accent' | 'warning' | 'error' | 'success' | 'mono';

const iconEl = (icon: ThemeIcon) => $(`span${ThemeIcon.asCSSSelector(icon)}`, { 'aria-hidden': 'true' });

/** A status pill ("Ready", "Read-only", "AI PROMPT", "Template only", "-> ai_prompt_1"). */
export function accPill(text: string, variant: AccPillVariant = 'neutral', icon?: ThemeIcon, attrs?: Attrs): HTMLElement {
	const el = $(`span.acc-pill${variant === 'neutral' ? '' : `.acc-pill-${variant}`}`, attrs);
	if (icon) {
		append(el, iconEl(icon));
	}
	append(el, $('span.acc-pill-text', undefined, text));
	return el;
}

/** An insert chip (e.g. `+ {Title}`). Extra classes / data attributes go in `attrs` (e.g. the component's own chip class). */
export function accChip(text: string, attrs?: Attrs, className = ''): HTMLButtonElement {
	return $<HTMLButtonElement>(`button.acc-chip${className ? `.${className.split(' ').filter(Boolean).join('.')}` : ''}`, { type: 'button', ...attrs }, text);
}

/** The wrapping row of insert chips. */
export function accChipRow(chips: readonly Node[], className = ''): HTMLElement {
	return $(`div.acc-chip-row${className ? `.${className}` : ''}`, undefined, ...chips);
}

/**
 * UI-84: one choice of a filter row (e.g. the SSH quick command categories "All", "System", ...). Put them in a
 * `div.acc-filter-row`; the active one has aria-pressed="true".
 */
export function accFilterPill(text: string, pressed: boolean, attrs?: Attrs): HTMLButtonElement {
	return $<HTMLButtonElement>('button.acc-filter-pill', { type: 'button', 'aria-pressed': String(pressed), ...attrs }, text);
}

export interface IAccButtonOptions {
	readonly icon?: ThemeIcon;
	readonly small?: boolean;
	/** Extra classes, dot separated in the selector sense (e.g. 'prompt-run-model-btn'). */
	readonly className?: string;
	readonly attrs?: Attrs;
}

/** A text button: 'primary' (filled, theme button color) or 'secondary' (outlined). */
export function accButton(label: string, variant: 'primary' | 'secondary', options: IAccButtonOptions = {}): HTMLButtonElement {
	const classes = ['acc-btn', `acc-btn-${variant}`, ...(options.small ? ['acc-btn-small'] : []), ...(options.className ? options.className.split(' ').filter(Boolean) : [])];
	const btn = $<HTMLButtonElement>(`button.${classes.join('.')}`, { type: 'button', ...options.attrs });
	if (options.icon) {
		append(btn, iconEl(options.icon));
	}
	append(btn, $('span', undefined, label));
	return btn;
}

/** An icon-only button with a tooltip (copy, clear, "...", lock, trash, mic). */
export function accIconButton(icon: ThemeIcon, title: string, attrs?: Attrs, className = ''): HTMLButtonElement {
	const classes = ['acc-icon-btn', ...className.split(' ').filter(Boolean)];
	return $<HTMLButtonElement>(`button.${classes.join('.')}`, { type: 'button', title, 'aria-label': title, ...attrs }, iconEl(icon));
}

/** A text link button. */
export function accLink(label: string, onClick: () => void, title?: string): HTMLButtonElement {
	const link = $<HTMLButtonElement>('button.acc-link', { type: 'button', title: title ?? label }, label);
	link.onclick = e => {
		e.preventDefault();
		e.stopPropagation();
		onClick();
	};
	return link;
}

export interface IAccToggleOptions {
	readonly checked: boolean;
	readonly ariaLabel: string;
	readonly title?: string;
	/** 'warning' uses the warning color when on (e.g. "Ignore errors"). */
	readonly variant?: 'default' | 'warning';
	readonly disabled?: boolean;
	readonly onChange?: (checked: boolean) => void;
	readonly className?: string;
}

export interface IAccToggle {
	readonly element: HTMLButtonElement;
	isChecked(): boolean;
	setChecked(checked: boolean): void;
}

/** A switch (role="switch", aria-checked). A click flips it and calls `onChange`. */
export function accToggle(options: IAccToggleOptions): IAccToggle {
	const classes = ['acc-toggle', ...(options.variant === 'warning' ? ['acc-toggle-warning'] : []), ...(options.className ? options.className.split(' ').filter(Boolean) : [])];
	const element = $<HTMLButtonElement>(`button.${classes.join('.')}`, { type: 'button', role: 'switch', 'aria-label': options.ariaLabel, title: options.title ?? options.ariaLabel }, $('span.acc-toggle-thumb', { 'aria-hidden': 'true' }));
	let checked = options.checked;
	const sync = () => element.setAttribute('aria-checked', String(checked));
	sync();
	element.disabled = !!options.disabled;
	element.onmousedown = e => e.stopPropagation();
	element.onclick = e => {
		e.preventDefault();
		e.stopPropagation();
		if (element.disabled) {
			return;
		}
		checked = !checked;
		sync();
		options.onChange?.(checked);
	};
	return {
		element,
		isChecked: () => checked,
		setChecked: (value: boolean) => {
			checked = value;
			sync();
		}
	};
}

/** A label next to a switch ("Shown in ticket", "Enabled", "Ignore errors"). */
export function accToggleRow(label: string, toggle: IAccToggle, variant: 'default' | 'success' | 'warning' = 'default', className = ''): HTMLElement {
	const classes = ['acc-toggle-row', ...(variant === 'default' ? [] : [`acc-toggle-row-${variant}`]), ...className.split(' ').filter(Boolean)];
	return $(`span.${classes.join('.')}`, undefined, $('span.acc-toggle-row-label', undefined, label), toggle.element);
}

export interface IAccSectionHeaderOptions {
	/** Right-aligned extras (pills, toggles, counters). */
	readonly aside?: readonly (Node | string)[];
	readonly subtitle?: string;
	/** Extra content next to the title (e.g. a warning pill). */
	readonly titleExtras?: readonly Node[];
	readonly className?: string;
}

/** A section title row (+ optional subtitle line below it). Returns the header row, or a fragment-like wrapper when a subtitle is given. */
export function accSectionHeader(title: string, options: IAccSectionHeaderOptions = {}): HTMLElement[] {
	const header = $(`div.acc-section-header${options.className ? `.${options.className}` : ''}`, undefined,
		$('span.acc-section-title', undefined, $('span.acc-section-title-text', undefined, title), ...(options.titleExtras ?? [])),
		...(options.aside && options.aside.length ? [$('span.acc-section-aside', undefined, ...options.aside)] : [])
	);
	return options.subtitle ? [header, $('div.acc-section-subtitle', undefined, options.subtitle)] : [header];
}

/** A plain section (stack of rows). */
export function accSection(className: string, ...children: (Node | undefined)[]): HTMLElement {
	return $(`div.acc-section${className ? `.${className.split(' ').filter(Boolean).join('.')}` : ''}`, undefined, ...children.filter((c): c is Node => !!c));
}

/** A boxed section of a settings panel. */
export function accPanel(className: string, ...children: (Node | undefined)[]): HTMLElement {
	return $(`div.acc-panel${className ? `.${className.split(' ').filter(Boolean).join('.')}` : ''}`, undefined, ...children.filter((c): c is Node => !!c));
}

/** A label above a full-width control. */
export function accField(label: string, ...controls: Node[]): HTMLElement {
	return $('div.acc-field', undefined, $('label.acc-field-label', undefined, label), ...controls);
}

/** Wraps a native select (class 'acc-select') so it is drawn like the other fields, with a chevron at its right. */
export function accSelectWrap(select: HTMLSelectElement): HTMLElement {
	select.classList.add('acc-select');
	return $('div.acc-select-wrap', undefined, select, $(`span.acc-select-chevron${ThemeIcon.asCSSSelector(Codicon.chevronDown)}`, { 'aria-hidden': 'true' }));
}

/** A full-bleed divider between the zones of a card. */
export function accDivider(): HTMLElement {
	return $('div.acc-divider', { role: 'separator' });
}

export interface IAccCardHeaderOptions {
	readonly icon: ThemeIcon;
	readonly title: string;
	readonly typeLabel: string;
	/** Right-aligned actions (status badges, the "..." button). */
	readonly actions?: readonly Node[];
	/** Extra class names of the header row (e.g. 'section-title' so the ticket page finds it). */
	readonly className?: string;
}

/** The header row of a card: icon, title, type pill, actions. Its first child is the title group. */
export function accCardHeader(options: IAccCardHeaderOptions): HTMLElement {
	const typePill = accPill(options.typeLabel, 'accent');
	typePill.classList.add('acc-card-type-pill');
	return $(`div.acc-card-header${options.className ? `.${options.className.split(' ').filter(Boolean).join('.')}` : ''}`, undefined,
		$('div.acc-card-header-main', undefined,
			$(`span.acc-card-icon${ThemeIcon.asCSSSelector(options.icon)}`, { 'aria-hidden': 'true' }),
			$('span.acc-card-title', undefined, options.title),
			typePill
		),
		$('div.acc-card-header-actions', undefined, ...(options.actions ?? []))
	);
}

/** The line under the header: what the card targets (e.g. "Aliyun / qwen3.7-flash") and the slot of the "-> var" pill. */
export function accCardSubline(target: HTMLElement): { element: HTMLElement; varSlot: HTMLElement } {
	const varSlot = $('span.acc-card-var-slot');
	const element = $('div.acc-card-subline', undefined, target, varSlot);
	return { element, varSlot };
}

/** CI-357: the line "Started: ... · Finished: ..." of a card (on a narrow card two lines). */
export function renderRunTimes(text = ''): HTMLElement {
	const line = $('div.acc-run-times');
	setRunTimes(line, text);
	return line;
}

/** Changes only the words of the line. A time that is not known yet keeps its room (hidden), so nothing moves when it comes. */
export function setRunTimes(line: HTMLElement, text: string): void {
	if (line.firstChild && line.title === text) {
		return;
	}
	const [first, second] = text.split(' · ');
	const hidden = (shown: string | undefined) => ({ style: shown ? '' : 'visibility: hidden;' });
	line.title = text;
	reset(line,
		$('span.acc-run-time', hidden(first), first || 'Started: 0000-00-00 00:00:00', $('span', hidden(second), ' ·')),
		' ',
		$('span.acc-run-time', hidden(second), second || 'Finished: 0000-00-00 00:00:00')
	);
}

export interface IAccTextboxOptions {
	readonly top?: readonly Node[];
	readonly bottom?: readonly Node[];
	readonly className?: string;
}

/** A text area (or tokenized display) with icon groups in its top-right and bottom-right corners. */
export function accTextbox(areas: readonly HTMLElement[], options: IAccTextboxOptions = {}): HTMLElement {
	for (const area of areas) {
		area.classList.add('acc-textbox-area');
	}
	return $(`div.acc-textbox${options.className ? `.${options.className.split(' ').filter(Boolean).join('.')}` : ''}`, undefined,
		...areas,
		...(options.top?.length ? [$('div.acc-textbox-top', undefined, ...options.top)] : []),
		...(options.bottom?.length ? [$('div.acc-textbox-bottom', undefined, ...options.bottom)] : [])
	);
}

/**
 * CI-153: the hint under a box whose text is shortened ("Shown shortened. Copy gets the full text."), hidden until
 * `setShortenedHint(hint, true)`. Info codicon plus plain text.
 */
export function accShortenedHint(shown = false): HTMLElement {
	const hint = $('div.acc-shortened-hint', { role: 'note' }, iconEl(Codicon.info), $('span', undefined, FULL_COPY_HINT));
	setShortenedHint(hint, shown);
	return hint;
}

/** Shows or hides a hint made by accShortenedHint. */
export function setShortenedHint(hint: HTMLElement | undefined | null, shown: boolean): void {
	hint?.classList.toggle(ACC_HIDDEN_CLASS, !shown);
}

/**
 * CI-153: shows `full` in `box` (its first `maxChars` characters plus "…" when longer) and shows / hides `hint`.
 * Returns true when the shown text was shortened. Copy buttons must copy `full`, never `box.textContent`.
 */
export function setShortenedText(box: HTMLElement, full: string, hint?: HTMLElement | null, maxChars = DISPLAY_MAX_CHARS): boolean {
	const shown = shortenForDisplay(full, maxChars);
	box.textContent = shown.text;
	setShortenedHint(hint, shown.shortened);
	return shown.shortened;
}

/** The italic empty state of an output box. */
export function accOutputPlaceholder(text: string): HTMLElement {
	return $('span.acc-output-empty', undefined, text);
}

/** An output box showing `placeholder` until it has content. */
export function accOutputBox(placeholder: string, className = ''): HTMLElement {
	return $(`div.acc-output${className ? `.${className.split(' ').filter(Boolean).join('.')}` : ''}`, undefined, accOutputPlaceholder(placeholder));
}

export interface IAccMenuItem {
	readonly label: string;
	readonly icon?: ThemeIcon;
	readonly id?: string;
	readonly run: () => void;
	/** UI-90: a separator line above this item. */
	readonly separatorBefore?: boolean;
	/** UI-90: a destructive action (error colour), e.g. Delete. */
	readonly danger?: boolean;
	/** UI-227: a small line under the label: what the item does, or why it cannot be chosen now. */
	readonly note?: string;
	/** UI-227: it is shown, grey, and cannot be chosen (`note` says why). */
	readonly disabled?: boolean;
	/** UI-90: a toggle; `true` / `false` shows the item as a checkbox item with a check mark on the right when on. */
	readonly checked?: boolean;
}

/** Shows a small popup menu under `anchor` (closed by a pick, Escape, a click elsewhere or a scroll). */
let openMenuClose: (() => void) | undefined;

/**
 * Puts `popup` (already filled) next to `anchor`: inside the workbench element (UI-81: there the theme color variables
 * are defined), under the anchor (above it when there is no room below), kept inside the window. Closed by Escape, a
 * click elsewhere, a scroll elsewhere or the window losing focus; `close` (returned) closes it too, `place` puts it in
 * place again after its content changed. Shared by the popup menu, the info popup (UI-183) and the runs of an AI Agent
 * card (UI-211, whose anchor can be drawn again: `isAnchor`). `at`: at this point of the window instead (a right-click).
 */
export function showAnchoredPopup(anchor: HTMLElement, popup: HTMLElement, onClose: (byEscape: boolean) => void, alignLeft = false, isAnchor = (target: EventTarget | null) => anchor.contains(target as Node), at?: { readonly x: number; readonly y: number }): { readonly close: () => void; readonly place: () => void } {
	const doc = anchor.ownerDocument;
	const store = new DisposableStore();
	let closed = false;
	const close = (byEscape = false) => {
		if (closed) {
			return;
		}
		closed = true;
		store.dispose();
		popup.remove();
		onClose(byEscape);
	};
	const host = anchor.closest('.monaco-workbench') ?? doc.body;
	host.appendChild(popup);
	const rect = at ? { left: at.x, right: at.x, top: at.y, bottom: at.y } : anchor.getBoundingClientRect();
	const win = getWindow(anchor);
	const place = () => {
		const popupRect = popup.getBoundingClientRect();
		const left = Math.max(4, Math.min(alignLeft ? rect.left : rect.right - popupRect.width, win.innerWidth - popupRect.width - 4));
		const top = rect.bottom + 4 + popupRect.height > win.innerHeight ? Math.max(4, rect.top - popupRect.height - 4) : rect.bottom + 4;
		popup.style.left = `${left}px`;
		popup.style.top = `${top}px`;
	};
	place();
	// registered after this click finished, so the click that opened the popup does not close it
	win.setTimeout(() => {
		if (!popup.isConnected) {
			return;
		}
		store.add(addDisposableListener(doc, 'mousedown', e => {
			if (!popup.contains(e.target as Node) && !isAnchor(e.target)) {
				close();
			}
		}, true));
		store.add(addDisposableListener(doc, 'keydown', e => {
			if (e.key === 'Escape') {
				e.stopPropagation();
				close(true);
			}
		}, true));
		store.add(addDisposableListener(win, 'blur', () => close()));
		store.add(addDisposableListener(doc, 'wheel', e => {
			if (!popup.contains(e.target as Node)) {
				close();
			}
		}, true));
	}, 0);
	return { close: () => close(), place };
}

/** `at`: the point of a right-click; the menu opens there and not under `anchor`. */
export function accShowMenu(anchor: HTMLElement, items: readonly IAccMenuItem[], at?: { readonly x: number; readonly y: number }): void {
	openMenuClose?.();
	if (!items.length) {
		return;
	}
	const menu = $('div.acc-menu', { role: 'menu' });
	let firstItem: HTMLButtonElement | undefined;
	let close = () => { };
	for (const item of items) {
		if (item.separatorBefore && menu.childElementCount > 0) {
			append(menu, $('div.acc-menu-separator', { role: 'separator' }));
		}
		const isToggle = typeof item.checked === 'boolean';
		const btn = append(menu, $<HTMLButtonElement>('button.acc-menu-item', { type: 'button', role: isToggle ? 'menuitemcheckbox' : 'menuitem', 'data-menu-id': item.id ?? item.label },
			item.icon ? iconEl(item.icon) : $('span.codicon', { 'aria-hidden': 'true' }),
			item.note ? $('span.acc-menu-label', undefined, $('span', undefined, item.label), $('span.acc-menu-note', undefined, item.note)) : $('span.acc-menu-label', undefined, item.label)));
		if (item.disabled) {
			btn.setAttribute('aria-disabled', 'true');
		}
		if (isToggle) {
			btn.setAttribute('aria-checked', String(item.checked));
			append(btn, $('span.acc-menu-check' + (item.checked ? ThemeIcon.asCSSSelector(Codicon.check) : '.codicon'), { 'aria-hidden': 'true' }));
		}
		if (item.danger) {
			btn.classList.add('acc-menu-item-danger');
		}
		firstItem ??= btn;
		btn.onclick = e => {
			e.preventDefault();
			e.stopPropagation();
			if (item.disabled) {
				return;
			}
			close();
			item.run();
		};
	}
	({ close } = showAnchoredPopup(anchor, menu, byEscape => {
		if (openMenuClose === close) {
			openMenuClose = undefined;
		}
		if (at && byEscape) {
			anchor.focus();
		}
	}, !!at, at ? () => false : undefined, at));
	openMenuClose = close;
	firstItem?.focus();
}

/** UI-183: one line of an info popup: plain text, or a short heading with its lines. */
export type AccInfoLine = string | { readonly heading: string; readonly lines: readonly string[] };

let openInfoClose: (() => void) | undefined;

/**
 * UI-183: a small "i" button (codicon `info`, aria-label) next to a section title. A click (or Enter / Space) shows the
 * section's details in a small popup in the popup-menu style, one line per item; a second click, Escape or a click
 * elsewhere closes it (Escape gives the focus back to the button). `lines` is asked on every open, so the popup always
 * shows the current state. For explanations that need not be on screen all the time.
 */
export function accInfoButton(ariaLabel: string, lines: () => readonly AccInfoLine[], attrs?: Attrs): HTMLButtonElement {
	const btn = $<HTMLButtonElement>('button.acc-info-btn', { type: 'button', title: ariaLabel, 'aria-label': ariaLabel, 'aria-expanded': 'false', 'aria-haspopup': 'dialog', ...attrs }, iconEl(Codicon.info));
	let close: (() => void) | undefined;
	btn.onmousedown = e => e.stopPropagation();
	btn.onclick = e => {
		e.preventDefault();
		e.stopPropagation();
		if (close) {
			close();
			return;
		}
		openInfoClose?.();
		const popup = $('div.acc-info-popup', { role: 'dialog', 'aria-label': ariaLabel, tabindex: '-1' });
		for (const line of lines()) {
			if (typeof line === 'string') {
				append(popup, $('div.acc-info-line', undefined, line));
			} else {
				const group = append(popup, $('div.acc-info-group'));
				append(group, $('div.acc-info-heading', undefined, line.heading));
				for (const l of line.lines) {
					append(group, $('div.acc-info-line', undefined, l));
				}
			}
		}
		btn.setAttribute('aria-expanded', 'true');
		const { close: thisClose } = showAnchoredPopup(btn, popup, byEscape => {
			btn.setAttribute('aria-expanded', 'false');
			if (byEscape) {
				btn.focus();
			}
			close = undefined;
			if (openInfoClose === thisClose) {
				openInfoClose = undefined;
			}
		}, true);
		close = thisClose;
		openInfoClose = thisClose;
		popup.focus();
	};
	return btn;
}

export interface IAccDialogFrameOptions {
	readonly icon: ThemeIcon;
	readonly title: string;
	readonly headerExtras?: readonly Node[];
	readonly body: HTMLElement;
	readonly footerStart?: readonly Node[];
	readonly footerEnd?: readonly Node[];
	readonly onClose: () => void;
	readonly className?: string;
	readonly ariaLabel?: string;
}

/** A settings dialog: header (icon, title, extras, close), body, footer (start / end groups). */
export function accDialogFrame(options: IAccDialogFrameOptions): { element: HTMLElement; closeButton: HTMLButtonElement } {
	const closeButton = accIconButton(Codicon.close, 'Close (Escape)', undefined, 'acc-dialog-close');
	closeButton.onclick = e => {
		e.preventDefault();
		options.onClose();
	};
	const element = $(`div.acc-dialog${options.className ? `.${options.className.split(' ').filter(Boolean).join('.')}` : ''}`, { role: 'dialog', 'aria-modal': 'true', 'aria-label': options.ariaLabel ?? options.title },
		$('div.acc-dialog-header', undefined,
			$('span.acc-dialog-title', undefined, iconEl(options.icon), $('span.acc-dialog-title-text', undefined, options.title)),
			...(options.headerExtras ?? []),
			closeButton
		),
		options.body,
		$('div.acc-dialog-footer', undefined,
			...(options.footerStart ?? []),
			$('span.acc-spacer'),
			...(options.footerEnd ?? [])
		)
	);
	options.body.classList.add('acc-dialog-body');
	return { element, closeButton };
}
