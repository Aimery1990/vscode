/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $ } from '../../base/browser/dom.js';
import { Codicon } from '../../base/common/codicons.js';
import { ThemeIcon } from '../../base/common/themables.js';
import './media/copyIconButton.css';

/**
 * UI-175 / UI-177 / UI-178: every copy button of AnyAgent is the copy icon only (no "Copy" / "Copied" words): a tooltip
 * and an aria-label say what it copies; after a copy the icon is a check for {@link COPY_FEEDBACK_MS} (an error icon
 * when the copy failed), then the copy icon again. What it copies is up to the caller (always the full original).
 * Shared by Agent Central, the workflow editor and the component cards (one implementation).
 */
export const COPY_FEEDBACK_MS = 2000;

const ICON_CLASS = 'copy-icon';
const ADDED_ICON_CLASS = 'copy-icon-added';
const timers = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>();

/** A copy icon button: `<button class="{className} copy-icon-btn" title=tooltip aria-label=tooltip>`. */
export function copyIconButton(className: string, tooltip: string): HTMLButtonElement {
	const classes = className.split(/\s+/).filter(Boolean).map(c => `.${c}`).join('');
	const btn = $<HTMLButtonElement>(`button${classes}.copy-icon-btn`, { type: 'button', title: tooltip, 'aria-label': tooltip });
	btn.appendChild($(`span.${ICON_CLASS}${ThemeIcon.asCSSSelector(Codicon.copy)}`, { 'aria-hidden': 'true' }));
	return btn;
}

export interface IShowCopiedOptions {
	/** The tooltip while the check icon shows (default "Copied" / "Copy failed"). */
	readonly tooltip?: string;
}

/**
 * After a copy: the check icon (or the error icon) and a "Copied" tooltip for 2 s, then back. A button made by
 * {@link copyIconButton} swaps its copy icon; any other element (e.g. a name chip that copies on click) gets a small
 * check icon added at its end for the 2 s, its own content unchanged.
 */
export function showCopied(el: HTMLElement, ok = true, options?: IShowCopiedOptions): void {
	const existing = Array.from(el.children).find(c => c.classList.contains(ICON_CLASS)) as HTMLElement | undefined;
	const icon = existing ?? el.appendChild($(`span.${ICON_CLASS}.${ADDED_ICON_CLASS}`, { 'aria-hidden': 'true' }));
	const added = icon.classList.contains(ADDED_ICON_CLASS);
	const tooltip = el.getAttribute('data-copy-tooltip') ?? el.title;
	el.setAttribute('data-copy-tooltip', tooltip);
	icon.className = `${ICON_CLASS}${added ? ` ${ADDED_ICON_CLASS}` : ''} ${ThemeIcon.asClassName(ok ? Codicon.check : Codicon.error)}`;
	el.title = options?.tooltip ?? (ok ? 'Copied' : 'Copy failed');
	el.classList.add('copied');
	const old = timers.get(el);
	if (old) {
		clearTimeout(old);
	}
	timers.set(el, setTimeout(() => {
		if (added) {
			icon.remove();
		} else {
			icon.className = `${ICON_CLASS} ${ThemeIcon.asClassName(Codicon.copy)}`;
		}
		el.title = tooltip;
		el.removeAttribute('data-copy-tooltip');
		el.classList.remove('copied');
		timers.delete(el);
	}, COPY_FEEDBACK_MS));
}
