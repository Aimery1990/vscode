/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import './media/accountSignInModal.css';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Event } from '../../../../base/common/event.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { createTrustedTypesPolicy } from '../../../../base/browser/trustedTypes.js';
import { SIGNED_IN_DATA_NOTE } from '../../../../platform/anyagentInstallation/common/installation.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { IAuthenticationService } from '../../../services/authentication/common/authentication.js';
import { runSignInAttempt } from '../common/signInAttempt.js';
import { anyAgentLogoSvg } from './anyagentLogo.js';

const ttPolicy = createTrustedTypesPolicy('accountSignInModal', { createHTML: value => value });

/** The overlay of the most recently opened sign-in modal, per document (shared across instances so only one is shown). */
const activeSignInModalOverlays = new WeakMap<Document, HTMLElement>();

interface ISignInProvider {
	readonly id: string;
	readonly label: string;
	/** The command that starts the sign-in; none: this provider cannot sign in yet, so its button is not shown (UI-283). */
	readonly command?: string;
	readonly iconSvg: string;
	readonly primary?: boolean;
}

const PROVIDERS: readonly ISignInProvider[] = [
	{
		id: 'google', label: 'Google', command: 'anyagent.google.login', primary: true, iconSvg: `
			<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
				<path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"/>
				<path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/>
				<path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z"/>
				<path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z"/>
			</svg>`
	},
	{
		id: 'github', label: 'GitHub', iconSvg: `
			<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
				<path fill-rule="evenodd" clip-rule="evenodd" d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0112 6.844c.85.004 1.705.115 2.504.337 1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.019 10.019 0 0022 12.017C22 6.484 17.522 2 12 2z"/>
			</svg>`
	},
	{
		id: 'microsoft', label: 'Microsoft', iconSvg: `
			<svg width="18" height="18" viewBox="0 0 23 23" aria-hidden="true">
				<path fill="#f35325" d="M1 1h10v10H1z"/>
				<path fill="#81bc06" d="M12 1h10v10H12z"/>
				<path fill="#05a6f0" d="M1 12h10v10H1z"/>
				<path fill="#ffba08" d="M12 12h10v10H12z"/>
			</svg>`
	},
	{
		id: 'apple', label: 'Apple', iconSvg: `
			<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
				<path d="M18.71 19.5c-.83 1.24-1.71 2.45-3.05 2.47-1.34.03-1.77-.79-3.29-.79-1.53 0-2 .77-3.27.82-1.31.05-2.3-1.32-3.14-2.53C4.25 17 2.94 12.45 4.7 9.39c.87-1.52 2.43-2.48 4.12-2.51 1.28-.02 2.5.87 3.29.87.78 0 2.26-1.07 3.81-.91.65.03 2.47.26 3.64 1.98-.09.06-2.17 1.28-2.15 3.81.03 3.02 2.65 4.03 2.68 4.04-.03.07-.42 1.44-1.38 2.83M15.97 6.32c.67-.82 1.13-1.97.99-3.12-1 .04-2.19.67-2.88 1.47-.61.71-1.15 1.88-.99 3.01 1.11.08 2.22-.54 2.88-1.36z"/>
			</svg>`
	}
];

/** The command that signs in with this provider; undefined: it cannot sign in yet, and nothing offers it (UI-283, UI-286). */
export function signInCommandOf(providerId: string): string | undefined {
	return PROVIDERS.find(p => p.id === providerId)?.command;
}

/** UI-283: the pages the sign-in window links to. */
export const TERMS_URL = 'https://urbay.ai/terms/';
export const PRIVACY_URL = 'https://urbay.ai/privacy/';

/**
 * The "Sign in to use Any Agent" modal. Forced (`show(true)`): no close button, the backdrop does not close it.
 * CI-116: it follows the color theme, and a "Continue with X" click never closes it by itself: it waits until the
 * provider really has a session (then closes), and on failure or cancel it stays with a short message.
 */
export class AccountSignInModal extends Disposable {
	private container: HTMLElement | undefined;
	private buttons: HTMLButtonElement[] = [];
	private status: HTMLElement | undefined;
	private attempt: CancellationTokenSource | undefined;

	constructor(
		@ICommandService private readonly commandService: ICommandService,
		@IAuthenticationService private readonly authenticationService: IAuthenticationService,
		@ILayoutService private readonly layoutService: ILayoutService,
		@IOpenerService private readonly openerService: IOpenerService
	) {
		super();
	}

	public close(): void {
		this.attempt?.dispose(true);
		this.attempt = undefined;
		if (this.container) {
			this.container.remove();
			this.container = undefined;
		}
		this.buttons = [];
		this.status = undefined;
	}

	public override dispose(): void {
		this.close();
		super.dispose();
	}

	public async show(isForce = false): Promise<void> {
		this.createModal(isForce);
	}

	private setElementHTML(element: HTMLElement, html: string): void {
		if (ttPolicy) {
			element.innerHTML = ttPolicy.createHTML(html) as unknown as string;
		} else {
			element.innerHTML = html;
		}
	}

	private createModal(isForce: boolean): void {
		// inside the workbench container, where the theme's --vscode-* color variables are defined
		const host = this.layoutService.activeContainer;
		const targetDocument = host.ownerDocument;

		const existing = activeSignInModalOverlays.get(targetDocument);
		if (existing && existing.isConnected) {
			existing.remove();
		}

		const overlay = targetDocument.createElement('div');
		overlay.className = 'anyagent-signin-modal-overlay';

		const modal = targetDocument.createElement('div');
		modal.className = 'anyagent-signin-modal';
		modal.setAttribute('role', 'dialog');
		modal.setAttribute('aria-modal', 'true');
		modal.setAttribute('aria-label', 'Sign in to use Any Agent');

		if (!isForce) {
			const closeBtn = targetDocument.createElement('button');
			closeBtn.className = 'anyagent-signin-modal-close';
			closeBtn.title = 'Close';
			closeBtn.setAttribute('aria-label', 'Close');
			const icon = targetDocument.createElement('span');
			icon.classList.add(...ThemeIcon.asClassNameArray(Codicon.close));
			closeBtn.appendChild(icon);
			closeBtn.onclick = () => this.close();
			modal.appendChild(closeBtn);
		}

		// CI-114: the AnyAgent app logo (vector, the app icon's squircle and "M" mark)
		const logo = targetDocument.createElement('div');
		logo.className = 'anyagent-signin-modal-logo';
		logo.setAttribute('role', 'img');
		logo.setAttribute('aria-label', 'Any Agent');
		this.setElementHTML(logo, anyAgentLogoSvg(64));
		modal.appendChild(logo);

		const title = targetDocument.createElement('h2');
		title.className = 'anyagent-signin-modal-title';
		title.textContent = 'Sign in to use Any Agent';
		modal.appendChild(title);

		const buttonsStack = targetDocument.createElement('div');
		buttonsStack.className = 'anyagent-signin-modal-buttons';
		this.buttons = [];
		for (const provider of PROVIDERS.filter(p => p.command)) {
			const btn = targetDocument.createElement('button');
			btn.className = 'anyagent-signin-modal-button' + (provider.primary ? ' primary' : '');
			btn.dataset.provider = provider.id;
			this.setElementHTML(btn, `${provider.iconSvg}<span>Continue with ${provider.label}</span>`);
			btn.onclick = () => { void this.signIn(provider); };
			buttonsStack.appendChild(btn);
			this.buttons.push(btn);
		}
		modal.appendChild(buttonsStack);

		const status = targetDocument.createElement('div');
		status.className = 'anyagent-signin-modal-status';
		status.setAttribute('role', 'status');
		status.setAttribute('aria-live', 'polite');
		modal.appendChild(status);
		this.status = status;

		const footer = targetDocument.createElement('div');
		footer.className = 'anyagent-signin-modal-footer';
		const link = (text: string, url: string) => {
			const a = targetDocument.createElement('a');
			a.className = 'link';
			a.textContent = text;
			a.href = a.title = url;
			a.onclick = e => {
				e.preventDefault();
				void this.openerService.open(url, { openExternal: true, skipValidation: true });
			};
			return a;
		};
		footer.append('By continuing, you agree to Any Agent\'s ', link('Terms', TERMS_URL), ' and ', link('Privacy Statement', PRIVACY_URL), '.');
		modal.appendChild(footer);

		// CI-360: what the program reports about itself once someone is signed in
		const sent = targetDocument.createElement('div');
		sent.className = 'anyagent-signin-modal-footer';
		sent.textContent = SIGNED_IN_DATA_NOTE;
		modal.appendChild(sent);

		overlay.appendChild(modal);
		if (!isForce) {
			overlay.onclick = e => {
				if (e.target === overlay) {
					this.close();
				}
			};
		}

		host.appendChild(overlay);
		this.container = overlay;
		activeSignInModalOverlays.set(targetDocument, overlay);
	}

	private setStatus(text: string, kind: 'info' | 'error' | 'busy' = 'info', onCancel?: () => void): void {
		const status = this.status;
		if (!status) {
			return;
		}
		status.classList.toggle('error', kind === 'error');
		status.textContent = '';
		const doc = status.ownerDocument;
		if (kind === 'busy') {
			const spinner = doc.createElement('span');
			spinner.classList.add(...ThemeIcon.asClassNameArray(ThemeIcon.modify(Codicon.loading, 'spin')));
			spinner.setAttribute('aria-hidden', 'true');
			status.appendChild(spinner);
		}
		const label = doc.createElement('span');
		label.className = 'anyagent-signin-modal-status-text';
		label.textContent = text;
		status.appendChild(label);
		if (onCancel) {
			const cancel = doc.createElement('button');
			cancel.className = 'anyagent-signin-modal-cancel';
			cancel.textContent = 'Cancel';
			cancel.onclick = onCancel;
			status.appendChild(cancel);
		}
	}

	private setBusy(busy: boolean): void {
		for (const b of this.buttons) {
			b.disabled = busy;
		}
	}

	private async signIn(provider: ISignInProvider): Promise<void> {
		const command = provider.command;
		if (!command) {
			this.setStatus(`Sign-in with ${provider.label} is not available yet.`, 'error');
			return;
		}
		this.attempt?.dispose(true);
		const cts = this.attempt = new CancellationTokenSource();
		this.setBusy(true);
		this.setStatus(`Waiting for ${provider.label} sign-in in your browser...`, 'busy', () => cts.cancel());

		const result = await runSignInAttempt({
			providerLabel: provider.label,
			start: () => this.commandService.executeCommand(command),
			isSignedIn: async () => (await this.authenticationService.getSessions(provider.id)).length > 0,
			onDidChangeSessions: Event.filter(this.authenticationService.onDidChangeSessions, e => e.providerId === provider.id),
			token: cts.token
		});
		if (this.attempt === cts) {
			this.attempt = undefined;
		}
		cts.dispose();
		if (!this.container) {
			return; // closed meanwhile (e.g. the confirmed identity made the gate close it)
		}
		this.setBusy(false);
		switch (result.kind) {
			case 'signedIn':
				this.close();
				break;
			case 'failed':
				this.setStatus(result.message, 'error');
				this.buttons.find(b => b.dataset.provider === provider.id)?.focus();
				break;
			case 'cancelled':
				this.setStatus('Sign-in cancelled.');
				break;
		}
	}
}
