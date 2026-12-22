/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { localize2 } from '../../../../nls.js';
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IWorkspaceTrustManagementService } from '../../../../platform/workspace/common/workspaceTrust.js';
import { IExtensionService } from '../../../services/extensions/common/extensions.js';

import { AccountManagementDialog } from './accountManagementDialog.js';
import { AccountSignInModal } from './accountSignInModal.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { IAnyAgentIdentityService } from '../common/anyagentIdentity.js';
import { AnyAgentIdentityService } from './anyagentIdentityService.js';
import { decideSignInGate } from '../common/signInGate.js';
// CI-186: the signed-in account decides which AnyAgent data the window shows (reload on account change; CI-187: earlier data goes to its owner by evidence, never asked)
import './anyagentAccountSwitch.contribution.js';
import './pinSetupStep.js';

// UI-40: the signed-in identity (gates AnyAgent data editors and writes); eager so the write guard is in place at startup
registerSingleton(IAnyAgentIdentityService, AnyAgentIdentityService, InstantiationType.Eager);

export class OpenAccountPanelAction extends Action2 {
	constructor() {
		super({
			id: 'workbench.action.anyagent.openAccountPanel',
			title: localize2('openAccountPanel', "Account & Security Preferences..."),
			category: localize2('accounts', "Accounts"),
			f1: true,
			menu: {
				id: MenuId.AccountsContext,
				group: '1_anyagent_auth',
				order: 1
			}
		});
	}

	public override run(accessor: ServicesAccessor): void {
		const instantiationService = accessor.get(IInstantiationService);
		const dialog = instantiationService.createInstance(AccountManagementDialog);
		dialog.show('Account');
	}
}

export class SignInOrLogInAction extends Action2 {
	constructor() {
		super({
			id: 'anyagent.signInOrLogIn',
			title: localize2('signInOrLogIn', "Sign In / Log In..."),
			category: localize2('accounts', "Accounts"),
			f1: true
		});
	}

	public override run(accessor: ServicesAccessor): void {
		const instantiationService = accessor.get(IInstantiationService);
		const modal = instantiationService.createInstance(AccountSignInModal);
		modal.show();
	}
}

export class AccountPreferencesAction extends Action2 {
	constructor() {
		super({
			id: 'anyagent.accountPreferences',
			title: localize2('accountPreferences', "Account & Security Preferences..."),
			category: localize2('accounts', "Accounts"),
			f1: true
		});
	}

	public override run(accessor: ServicesAccessor): void {
		const instantiationService = accessor.get(IInstantiationService);
		const dialog = instantiationService.createInstance(AccountManagementDialog);
		dialog.show('Account');
	}
}

/** CI-34: Settings → Credentials (also the "Manage Credentials" button next to every credential picker). */
export class OpenCredentialsSettingsAction extends Action2 {
	static readonly ID = 'anyagent.openCredentialsSettings';
	constructor() {
		super({
			id: OpenCredentialsSettingsAction.ID,
			title: localize2('openCredentialsSettings', "Open Credentials Settings"),
			category: localize2('accounts', "Accounts"),
			f1: true
		});
	}

	public override run(accessor: ServicesAccessor): void {
		const instantiationService = accessor.get(IInstantiationService);
		const dialog = instantiationService.createInstance(AccountManagementDialog);
		dialog.show('Credentials');
	}
}

/** CI-224: Settings > Voice & Audio Models (the "Open Voice Settings" button of the text box mic). */
export class OpenVoiceModelsSettingsAction extends Action2 {
	static readonly ID = 'anyagent.openVoiceModelsSettings';
	constructor() {
		super({
			id: OpenVoiceModelsSettingsAction.ID,
			title: localize2('openVoiceModelsSettings', "Open Voice & Audio Models Settings"),
			category: localize2('accounts', "Accounts"),
			f1: true
		});
	}

	public override run(accessor: ServicesAccessor): void {
		const instantiationService = accessor.get(IInstantiationService);
		const dialog = instantiationService.createInstance(AccountManagementDialog);
		dialog.show('VoiceModels');
	}
}

// Register actions globally at module load time
registerAction2(OpenAccountPanelAction);
registerAction2(OpenCredentialsSettingsAction);
registerAction2(OpenVoiceModelsSettingsAction);
registerAction2(SignInOrLogInAction);
registerAction2(AccountPreferencesAction);

// In the Agents (sessions) window, which does not load this contribution, the same command ids
// are registered by accountManagementSessionsCommands.ts (imported only from sessions.common.main.ts).

export class AccountManagementContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.accountManagement';

	private activeModal: AccountSignInModal | undefined;
	private extensionsRegistered = false;
	private trustInitialized = false;

	constructor(
		@IAnyAgentIdentityService private readonly identityService: IAnyAgentIdentityService,
		@IExtensionService extensionService: IExtensionService,
		@IWorkspaceTrustManagementService workspaceTrustManagementService: IWorkspaceTrustManagementService,
		@ILogService private readonly logService: ILogService,
		@IInstantiationService private readonly instantiationService: IInstantiationService
	) {
		super();

		// CI-114: the forced modal follows the identity service (one pass at a time, `resolving` until every auth provider
		// answered) and is shown only once "signed out" is certain. It used to ask the providers itself and treat a
		// provider that could not answer yet (e.g. disabled in Restricted Mode right after opening a folder) as "signed
		// out"; a slow, stale check then showed the modal after the account had been found, and nothing closed it.
		this._register(this.identityService.onDidChangeIdentity(() => this.update()));
		extensionService.whenInstalledExtensionsRegistered().finally(() => {
			this.extensionsRegistered = true;
			this.update();
		});
		workspaceTrustManagementService.workspaceTrustInitialized.finally(() => {
			this.trustInitialized = true;
			this.update();
		});
		this._register(toDisposable(() => this.closeModal()));
		this.update();
	}

	private update(): void {
		if (this._store.isDisposed) {
			return;
		}
		const decision = decideSignInGate({
			identityState: this.identityService.identityState,
			extensionsRegistered: this.extensionsRegistered,
			trustInitialized: this.trustInitialized
		});
		if (decision === 'show' && !this.activeModal) {
			this.logService.info('[AccountManagement] No signed-in account: showing the sign-in modal.');
			this.activeModal = this.instantiationService.createInstance(AccountSignInModal);
			this.activeModal.show(true); // force = true
		} else if (decision === 'hide') {
			this.closeModal();
		}
	}

	private closeModal(): void {
		if (this.activeModal) {
			this.activeModal.close();
			this.activeModal.dispose();
			this.activeModal = undefined;
		}
	}
}

registerWorkbenchContribution2(
	AccountManagementContribution.ID,
	AccountManagementContribution,
	WorkbenchPhase.AfterRestored
);
