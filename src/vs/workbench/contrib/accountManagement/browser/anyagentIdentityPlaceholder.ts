/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, append } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize } from '../../../../nls.js';
import { fadeIn } from './anyagentEditorAccessGate.js';

/**
 * UI-182 (ANYAG-0898): the one look of "who is signed in" placeholders in the panels that list a person's data (the
 * Managed Workspaces view, Agent Central): a spinner and "Signing in…" while the account is being confirmed, a green
 * check and "Signed in as <email>" for a moment once it is (UI-42), "Not signed in" with a Sign In button when nobody
 * is, or a spinner with the panel's own loading text (UI-54).
 */
export type AnyAgentIdentityPlaceholderKind = 'resolving' | 'signedIn' | 'signedOut' | 'loading';

export interface IAnyAgentIdentityPlaceholderOptions {
	/** The placeholder element's selector (e.g. `div.anyagent-workspaces-identity-placeholder`). */
	readonly selector: string;
	/** Extra inline style of the placeholder element (position, background); added after the common style. */
	readonly style?: string;
	/** 'signedIn': the e-mail shown. */
	readonly email?: string;
	/** 'loading': the text shown. */
	readonly loadingText?: string;
	/** 'signedOut': the Sign In button's selector, tooltip and click. */
	readonly signInSelector?: string;
	readonly signInTooltip?: string;
	readonly onSignIn?: () => void;
}

/** The text of a placeholder (for tests and for the panels). */
export function identityPlaceholderText(kind: AnyAgentIdentityPlaceholderKind, email?: string, loadingText?: string): string {
	switch (kind) {
		case 'resolving': return localize('anyagent.identity.signingIn', "Signing in…");
		case 'signedIn': return localize('anyagent.identity.signedIn', "Signed in as {0}", email ?? '');
		case 'loading': return loadingText ?? '';
		default: return localize('anyagent.identity.notSignedIn', "Not signed in");
	}
}

/** Adds the placeholder to `parent` and returns it. */
export function renderAnyAgentIdentityPlaceholder(parent: HTMLElement, kind: AnyAgentIdentityPlaceholderKind, o: IAnyAgentIdentityPlaceholderOptions): HTMLElement {
	const el = append(parent, $(o.selector));
	el.setAttribute('role', 'status');
	el.setAttribute('data-identity-state', kind);
	el.style.cssText = 'display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px; padding: 16px; box-sizing: border-box; text-align: center; color: var(--vscode-descriptionForeground); font-size: 12px;' + (o.style ?? '');
	const icon = append(el, $('span'));
	icon.className = ThemeIcon.asClassName(kind === 'signedOut' ? Codicon.account : kind === 'signedIn' ? Codicon.passFilled : ThemeIcon.modify(Codicon.loading, 'spin'));
	icon.style.fontSize = '20px';
	const message = append(el, $('div.anyagent-identity-placeholder-message', undefined, identityPlaceholderText(kind, o.email, o.loadingText)));
	if (kind === 'signedIn') {
		// UI-42: green check in the spinner's spot, faded in
		icon.style.color = 'var(--vscode-testing-iconPassed, #73c991)';
		message.style.color = 'var(--vscode-foreground)';
		fadeIn(icon, message);
	}
	if (kind === 'signedOut' && o.onSignIn) {
		const button = append(el, $(o.signInSelector ?? 'button.anyagent-identity-signin'));
		if (o.signInTooltip) {
			button.title = o.signInTooltip;
			button.setAttribute('aria-label', o.signInTooltip);
		}
		button.style.cssText = 'display: inline-flex; align-items: center; gap: 6px; padding: 4px 12px; border: 1px solid var(--vscode-button-border, transparent); border-radius: 4px; cursor: pointer; background: var(--vscode-button-background); color: var(--vscode-button-foreground); font-size: 12px;';
		const buttonIcon = append(button, $('span'));
		buttonIcon.className = ThemeIcon.asClassName(Codicon.signIn);
		append(button, $('span', undefined, localize('anyagent.identity.signIn', "Sign In")));
		const onSignIn = o.onSignIn;
		button.addEventListener('click', () => onSignIn());
	}
	return el;
}
