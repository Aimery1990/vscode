/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $ } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';

/**
 * UI-175 / UI-177: every copy button of Agent Central is the copy icon only (no "Copy" / "Copied" words): a tooltip
 * and an aria-label say what it copies; after a copy the icon is a check for {@link COPY_FEEDBACK_MS} (an error icon
 * when the copy failed), then the copy icon again. What it copies is up to the caller (always the full original).
 */
export const COPY_FEEDBACK_MS = 2000;

const ICON_CLASS = 'chat-copy-icon';
const timers = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>();

/** A copy icon button: `<button class="{className} chat-copy-icon-btn" title=tooltip aria-label=tooltip>`. */
export function chatCopyButton(className: string, tooltip: string): HTMLButtonElement {
	const btn = $<HTMLButtonElement>(`button.${className.split(/\s+/).filter(Boolean).join('.')}.chat-copy-icon-btn`, { type: 'button', title: tooltip, 'aria-label': tooltip });
	btn.appendChild($(`span.${ICON_CLASS}${ThemeIcon.asCSSSelector(Codicon.copy)}`, { 'aria-hidden': 'true' }));
	return btn;
}

/** After a copy: the check icon (or the error icon) and a "Copied" tooltip for 2 s, then back. */
export function showCopied(btn: HTMLElement, ok = true): void {
	const icon = Array.from(btn.children).find(c => c.classList.contains(ICON_CLASS) || c.classList.contains('codicon')) as HTMLElement | undefined;
	const tooltip = btn.getAttribute('data-copy-tooltip') ?? btn.title;
	btn.setAttribute('data-copy-tooltip', tooltip);
	if (icon) {
		icon.className = `${ICON_CLASS} ${ThemeIcon.asClassName(ok ? Codicon.check : Codicon.error)}`;
	}
	btn.title = ok ? 'Copied' : 'Copy failed';
	btn.classList.add('copied');
	const old = timers.get(btn);
	if (old) {
		clearTimeout(old);
	}
	timers.set(btn, setTimeout(() => {
		if (icon) {
			icon.className = `${ICON_CLASS} ${ThemeIcon.asClassName(Codicon.copy)}`;
		}
		btn.title = tooltip;
		btn.classList.remove('copied');
		timers.delete(btn);
	}, COPY_FEEDBACK_MS));
}
