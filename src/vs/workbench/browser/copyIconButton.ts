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

/**
 * A copy button that is drawn again while its feedback shows (e.g. a running AI Agent card redraws each second) keeps
 * the check icon: `scope` is what lives across the redraws (the card element), `key` names the button within it.
 */
export interface ICopyFeedbackKey {
	readonly scope: object;
	readonly key: string;
}

export interface ICopyIconButtonOptions {
	/** The aria-label when it should differ from the tooltip (default: the tooltip). */
	readonly ariaLabel?: string;
	/** Keep the check icon across redraws (see {@link ICopyFeedbackKey}). */
	readonly persist?: ICopyFeedbackKey;
	/** Extra attributes of the button. */
	readonly attrs?: Record<string, string>;
}

const persistOf = new WeakMap<HTMLElement, ICopyFeedbackKey>();
const copiedUntil = new WeakMap<object, Map<string, { until: number; ok: boolean }>>();

/** A copy icon button: `<button class="{className} copy-icon-btn" title=tooltip aria-label=tooltip>`. */
export function copyIconButton(className: string, tooltip: string, options?: ICopyIconButtonOptions): HTMLButtonElement {
	const classes = className.split(/\s+/).filter(Boolean).map(c => `.${c}`).join('');
	const btn = $<HTMLButtonElement>(`button${classes}.copy-icon-btn`, { type: 'button', title: tooltip, 'aria-label': options?.ariaLabel ?? tooltip, ...options?.attrs });
	btn.appendChild($(`span.${ICON_CLASS}${ThemeIcon.asCSSSelector(Codicon.copy)}`, { 'aria-hidden': 'true' }));
	if (options?.persist) {
		persistOf.set(btn, options.persist);
		const left = copiedUntil.get(options.persist.scope)?.get(options.persist.key);
		if (left && left.until > Date.now()) {
			applyFeedback(btn, left.ok, undefined, left.until - Date.now());
		}
	}
	return btn;
}

export interface IShowCopiedOptions {
	/** The tooltip while the check icon shows (default "Copied" / "Copy failed"). */
	readonly tooltip?: string;
}

/**
 * After a copy: the check icon (or the error icon) and a "Copied" tooltip for 2 s, then back. A button made by
 * {@link copyIconButton} swaps its copy icon; any other element (e.g. a name chip that copies on click) gets a small
 * check icon added at its end for the 2 s, its own content unchanged. A button made with `persist` keeps the check
 * when it is drawn again within the 2 s.
 */
export function showCopied(el: HTMLElement, ok = true, options?: IShowCopiedOptions): void {
	const persist = persistOf.get(el);
	if (persist) {
		let m = copiedUntil.get(persist.scope);
		if (!m) {
			m = new Map();
			copiedUntil.set(persist.scope, m);
		}
		m.set(persist.key, { until: Date.now() + COPY_FEEDBACK_MS, ok });
	}
	applyFeedback(el, ok, options?.tooltip, COPY_FEEDBACK_MS);
}

function applyFeedback(el: HTMLElement, ok: boolean, copiedTooltip: string | undefined, ms: number): void {
	const existing = Array.from(el.children).find(c => c.classList.contains(ICON_CLASS)) as HTMLElement | undefined;
	const icon = existing ?? el.appendChild($(`span.${ICON_CLASS}.${ADDED_ICON_CLASS}`, { 'aria-hidden': 'true' }));
	const added = icon.classList.contains(ADDED_ICON_CLASS);
	const tooltip = el.getAttribute('data-copy-tooltip') ?? el.title;
	el.setAttribute('data-copy-tooltip', tooltip);
	icon.className = `${ICON_CLASS}${added ? ` ${ADDED_ICON_CLASS}` : ''} ${ThemeIcon.asClassName(ok ? Codicon.check : Codicon.error)}`;
	el.title = copiedTooltip ?? (ok ? 'Copied' : 'Copy failed');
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
	}, ms));
}
