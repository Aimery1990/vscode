/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import './media/accountSignInModal.css';
import { $, addDisposableListener, append, getWindow } from '../../../../base/browser/dom.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IAgentPermissionsService } from '../../aiAgent/browser/agentPermissionsService.js';
import { renderIdentityCheck } from '../../aiAgent/browser/identityCheckView.js';
import { IAnyAgentIdentityService } from '../common/anyagentIdentity.js';

/*
 * UI-202 (ANYAG-0963): the first thing after signing in, while this account has no PIN on this computer: "Set your
 * 6-digit PIN". It is a required step (no Cancel, no Later): the PIN protects saved passwords (Settings > Credentials)
 * and protected locations. It is the same PIN as the identity check of protected locations (CI-216/217); Touch ID is
 * offered there once a PIN exists. Only when the secure storage cannot save the PIN can the user continue without one
 * (asked again next start). Not shown while signed out (the sign-in screen is shown then) or once a PIN exists.
 */

export const PIN_SETUP_TITLE = 'Set your 6-digit PIN';
export const PIN_SETUP_TEXT = 'Before you start: set a PIN for this computer. It keeps your saved passwords and protected locations safe: they are shown or allowed only after your PIN (or Touch ID, where your computer has it).';

export class PinSetupStepContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.anyagentPinSetupStep';

	private overlay: HTMLElement | undefined;
	/** The secure storage could not save a PIN: not asked again in this window. */
	private skipped = false;
	private seq = 0;

	constructor(
		@IAnyAgentIdentityService private readonly identityService: IAnyAgentIdentityService,
		@IAgentPermissionsService private readonly permissions: IAgentPermissionsService,
		@ILayoutService private readonly layoutService: ILayoutService,
		@ILogService private readonly logService: ILogService
	) {
		super();
		this._register(this.identityService.onDidChangeIdentity(() => this.update()));
		this._register(this.permissions.onDidChange(() => this.update()));
		// a PIN set in another window
		this._register(addDisposableListener(getWindow(this.layoutService.mainContainer), 'focus', () => this.update()));
		this._register(toDisposable(() => this.close()));
		this.update();
	}

	private async update(): Promise<void> {
		const seq = ++this.seq;
		if (this.identityService.identityState !== 'signedIn' || this.skipped) {
			this.close();
			return;
		}
		let hasPin: boolean;
		try {
			hasPin = (await this.permissions.identityStatus()).hasPin;
		} catch {
			hasPin = false;
		}
		if (seq !== this.seq || this._store.isDisposed) {
			return;
		}
		if (hasPin || this.identityService.identityState !== 'signedIn') {
			this.close();
		} else if (!this.overlay) {
			this.show();
		}
	}

	private show(): void {
		this.logService.info('[AccountManagement] No PIN on this computer yet: asking for one first.');
		const host = this.layoutService.mainContainer;
		const overlay = this.overlay = append(host, $('div.anyagent-signin-modal-overlay.anyagent-pin-setup-overlay'));
		const modal = append(overlay, $('div.anyagent-signin-modal.anyagent-pin-setup', { role: 'dialog', 'aria-modal': 'true', 'aria-label': PIN_SETUP_TITLE, style: 'align-items: stretch; width: 500px;' }));
		append(modal, $('h2.anyagent-signin-modal-title', { style: 'margin-bottom: 10px;' }, PIN_SETUP_TITLE));
		append(modal, $('div.anyagent-pin-setup-text', { style: 'font-size: 13px; line-height: 1.5; margin-bottom: 8px;' }, PIN_SETUP_TEXT));
		const checkHost = append(modal, $('div.anyagent-pin-setup-check'));
		void renderIdentityCheck(checkHost, this.permissions, 'show saved passwords', {
			cancel: false,
			noHeading: true,
			setText: 'You enter it to show saved passwords and to allow or show protected locations.'
		}).then(ok => {
			if (ok) {
				// setting the PIN is not a check for anything else
				this.permissions.takeVerification();
			} else {
				this.skipped = true;
			}
			this.close();
		});
	}

	private close(): void {
		this.overlay?.remove();
		this.overlay = undefined;
	}
}

registerWorkbenchContribution2(PinSetupStepContribution.ID, PinSetupStepContribution, WorkbenchPhase.AfterRestored);
