/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { DeferredPromise } from '../../../../base/common/async.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../base/common/network.js';
import { env as processEnv } from '../../../../base/common/process.js';
import { joinPath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { FileWriteOperation, registerFileWriteGuard } from '../../../../platform/files/common/fileWriteGuard.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { AuthenticationSession, IAuthenticationService } from '../../../services/authentication/common/authentication.js';
import { IWorkbenchEnvironmentService } from '../../../services/environment/common/environmentService.js';
import { IExtensionService } from '../../../services/extensions/common/extensions.js';
import { IPathService } from '../../../services/path/common/pathService.js';
import { accountFolderNameOf, ANYAGENT_ACCOUNTS_SUBFOLDER, deriveAccountKey, getCurrentAnyAgentAccountKey, LEGACY_CLAIMED_FILE, NOT_SIGNED_IN_FOLDER, OLD_SIGNED_OUT_FOLDER, setCurrentAnyAgentAccount, wasAnyAgentAccountReadBeforeSet } from '../../customModules/common/anyagentAccountData.js';
import { LEGACY_OWNER_FILE } from '../common/anyagentAccountMigration.js';
import { getAnyAgentBaseFolder, getAnyAgentGlobalFolders } from '../../customModules/common/anyagentGlobalPaths.js';
import { ANYAGENT_AUTOTEST_IDENTITY_ENV, AnyAgentIdentityState, AnyAgentIdentityStateMachine, IAnyAgentIdentityChange, IAnyAgentIdentityService, IIdentityPassResult, IResolvedIdentity, isAnyAgentDataPath, normalizeAccountIdentifier, NotSignedInError, setAnyAgentWriteGateSource } from '../common/anyagentIdentity.js';

/** The providers the per-user services look at, in their order (first account found wins). */
const KNOWN_PROVIDERS = ['google', 'github', 'microsoft', 'apple'];
/** One provider that does not answer within this time makes the pass inconclusive. */
const PROVIDER_TIMEOUT_MS = 5000;
/** Still resolving after this long: the state settles to signed out (a later pass can still sign in). */
const RESOLVE_TIMEOUT_MS = 30000;

/**
 * UI-40: the one place that decides who is signed in to AnyAgent. Until an account is confirmed (or confirmed absent)
 * the state is `resolving`; AnyAgent data editors wait (see anyagentEditorAccessGate.ts) and the file write guard
 * refuses changes to AnyAgent data (`.agents` folders and the global data folders).
 */
export class AnyAgentIdentityService extends Disposable implements IAnyAgentIdentityService {
	declare readonly _serviceBrand: undefined;

	private readonly _machine = new AnyAgentIdentityStateMachine();
	private readonly _onDidChangeIdentity = this._register(new Emitter<IAnyAgentIdentityChange>());
	readonly onDidChangeIdentity: Event<IAnyAgentIdentityChange> = this._onDidChangeIdentity.event;

	private _extensionsRegistered = false;
	private _passRunning = false;
	private _passRequested = false;
	/** Ends the running pass without a result: what it was asked before is no longer true. */
	private _passOutdated = new DeferredPromise<undefined>();

	constructor(
		@IAuthenticationService private readonly _authenticationService: IAuthenticationService,
		@IExtensionService extensionService: IExtensionService,
		@IWorkbenchEnvironmentService environmentService: IWorkbenchEnvironmentService,
		@IStorageService private readonly _storageService: IStorageService,
		@IPathService private readonly _pathService: IPathService,
		@IFileService private readonly _fileService: IFileService,
		@ILogService private readonly _logService: ILogService
	) {
		super();
		this._register(setAnyAgentWriteGateSource(this));
		this._register(registerFileWriteGuard((resource, operation) => this._guardWrite(resource, operation)));

		// UI test harness: a dev build started with ANYAGENT_AUTOTEST_IDENTITY is signed in as a test identity
		const testIdentity = environmentService.isBuilt ? undefined : processEnv[ANYAGENT_AUTOTEST_IDENTITY_ENV]?.trim();
		if (testIdentity) {
			this._machine.pin({ email: normalizeAccountIdentifier(testIdentity), accountLabel: testIdentity, providerId: 'autotest', isTestIdentity: true });
			// CI-186: the test identity is known right away; when no store has read the account yet, this window uses it
			// without a reload (the account switch contribution saves it as the last account)
			if (!wasAnyAgentAccountReadBeforeSet()) {
				setCurrentAnyAgentAccount(deriveAccountKey(this._machine.identity?.email), accountFolderNameOf(this._machine.identity?.email));
			}
			this._logService.warn(`[AnyAgentIdentity] Signed in as the automated-test identity '${testIdentity}' (${ANYAGENT_AUTOTEST_IDENTITY_ENV}, dev build only).`);
			return;
		}

		this._register(this._authenticationService.onDidChangeSessions(() => {
			// UI-280: someone signed in or out: do not wait for the answers of the pass before it
			this._passOutdated.complete(undefined);
			this._requestPass();
		}));
		this._register(this._authenticationService.onDidRegisterAuthenticationProvider(() => this._requestPass()));
		this._register(this._authenticationService.onDidUnregisterAuthenticationProvider(() => this._requestPass()));
		// CI-114: a provider declared later (its extension enabled when a folder becomes trusted) is asked too
		this._register(this._authenticationService.onDidChangeDeclaredProviders(() => this._requestPass()));

		const timer = setTimeout(() => {
			if (this._machine.settle()) {
				this._logService.warn(`[AnyAgentIdentity] No signed-in account confirmed after ${RESOLVE_TIMEOUT_MS / 1000}s: treated as signed out.`);
				this._fire();
			}
		}, RESOLVE_TIMEOUT_MS);
		this._register(toDisposable(() => clearTimeout(timer)));

		// Declared providers are only known once the extensions are registered: a pass without an account is conclusive after that
		extensionService.whenInstalledExtensionsRegistered().then(() => {
			this._extensionsRegistered = true;
			this._requestPass();
		}, () => {
			this._extensionsRegistered = true;
			this._requestPass();
		});
		this._requestPass();
	}

	get identityState(): AnyAgentIdentityState {
		return this._machine.state;
	}

	get identity(): IResolvedIdentity | undefined {
		return this._machine.identity;
	}

	whenIdentityResolved(): Promise<IResolvedIdentity | undefined> {
		if (this._machine.state !== 'resolving') {
			return Promise.resolve(this._machine.identity);
		}
		return Event.toPromise(Event.filter(this.onDidChangeIdentity, e => e.state !== 'resolving')).then(e => e.identity);
	}

	whenSignedIn(): Promise<IResolvedIdentity> {
		const current = this._machine.identity;
		if (this._machine.state === 'signedIn' && current) {
			return Promise.resolve(current);
		}
		return Event.toPromise(Event.filter(this.onDidChangeIdentity, e => e.state === 'signedIn' && !!e.identity)).then(e => e.identity!);
	}

	private _fire(): void {
		const state = this._machine.state;
		const identity = this._machine.identity;
		// CI-186: never the e-mail in the log; the account key names the account
		this._logService.info(`[AnyAgentIdentity] ${state}${identity ? ` as account ${deriveAccountKey(identity.email) ?? '?'} (${identity.providerId})` : ''}`);
		this._onDidChangeIdentity.fire({ state, identity });
	}

	/** Runs a pass now, or once more after the running one (passes never overlap). */
	private _requestPass(): void {
		if (this._passRunning) {
			this._passRequested = true;
			return;
		}
		this._passRunning = true;
		void (async () => {
			try {
				do {
					this._passRequested = false;
					this._passOutdated = new DeferredPromise();
					let result: IIdentityPassResult | undefined;
					try {
						result = await Promise.race([this._runPass(), this._passOutdated.p]);
					} catch (err) {
						this._logService.warn('[AnyAgentIdentity] Failed to read the auth sessions:', err);
						result = { identity: undefined, conclusive: false };
					}
					if (this._store.isDisposed) {
						return;
					}
					if (result && this._machine.applyPass(result)) {
						this._fire();
					}
				} while (this._passRequested);
			} finally {
				this._passRunning = false;
			}
		})();
	}

	private async _runPass(): Promise<IIdentityPassResult> {
		const declared = this._authenticationService.declaredProviders.map(p => p.id);
		// CI-187: only the providers an AnyAgent account comes from. Other declared providers (e.g. the Microsoft
		// extension's 'microsoft-sovereign-cloud', which never answers unless configured) used to keep every signed-out
		// start "not certain" until the 30 s timeout: no sign-in screen for 30 s after a start or a sign-out.
		const ids = KNOWN_PROVIDERS.filter(id => declared.includes(id) || this._authenticationService.isAuthenticationProviderRegistered(id));
		const allDeclared = this._extensionsRegistered;
		let conclusive = allDeclared;
		const unanswered: string[] = [];
		const answers = ids.map(async providerId => {
			let timeoutId: ReturnType<typeof setTimeout> | undefined;
			try {
				const timeout = new Promise<undefined>(resolve => { timeoutId = setTimeout(() => resolve(undefined), PROVIDER_TIMEOUT_MS); });
				const sessions = await Promise.race([this._authenticationService.getSessions(providerId, undefined, undefined, true), timeout]);
				if (!sessions) {
					conclusive = false;
					unanswered.push(`${providerId} (no answer in ${PROVIDER_TIMEOUT_MS / 1000}s)`);
					return undefined;
				}
				return sessions.length > 0 ? { providerId, session: sessions[0] } : undefined;
			} catch (err) {
				conclusive = false;
				unanswered.push(`${providerId} (${err instanceof Error ? err.message.slice(0, 120) : 'error'})`);
				return undefined;
			} finally {
				clearTimeout(timeoutId);
			}
		});
		// UI-280: the first account in the order of the providers counts, so the ones after it are not waited for
		// (GitHub did not answer, and the user who had signed in with Google stayed "Not signed in" for 5 s)
		let found: { providerId: string; session: AuthenticationSession } | undefined;
		for (const answer of answers) {
			found = await answer;
			if (found) {
				break;
			}
		}
		if (!found && unanswered.length && this._machine.state === 'resolving') {
			// CI-187: why "signed out" is not certain yet (provider ids only); until then no sign-in screen is shown
			this._logService.info(`[AnyAgentIdentity] not certain yet: ${unanswered.join(', ')}`);
		}
		// UI-280: while the extensions load, the providers become known one after another: an account of a later provider
		// (GitHub) is not shown before the earlier ones (Google) could be asked; they ask for another pass
		const first = found?.providerId;
		const tooEarly = !allDeclared && !!first && KNOWN_PROVIDERS.slice(0, KNOWN_PROVIDERS.indexOf(first)).some(id => !ids.includes(id));
		if (!found || tooEarly) {
			return { identity: undefined, conclusive: conclusive && !tooEarly };
		}
		const account: { readonly label: string; readonly email?: string } = found.session.account;
		const label = account.label || account.email || '';
		return { identity: { email: normalizeAccountIdentifier(label), accountLabel: label, providerId: found.providerId }, conclusive: true };
	}

	/** The AnyAgent global data folders (paths), from the current settings. */
	private _globalRoots(): string[] {
		try {
			const home = this._pathService.userHome({ preferLocal: true });
			const folders = getAnyAgentGlobalFolders(this._storageService, home);
			// CI-186: the whole AnyAgent folder (every account's folder and the data from before accounts were separated)
			return [getAnyAgentBaseFolder(this._storageService, home), folders.root, folders.entityType, folders.entityComponent, folders.workflowHistory, folders.workflows].map(u => u.path);
		} catch {
			return [];
		}
	}

	/**
	 * The file write guard: while no account is confirmed, refuses changes to AnyAgent data (inside a `.agents` folder or
	 * a global data folder), and deletes / moves of folders holding a `.agents` folder (a ticket folder).
	 */
	private _guardWrite(resource: URI, operation: FileWriteOperation): void | Promise<void> {
		if (this._machine.state === 'signedIn') {
			return this._guardSignedInWrite(resource, operation);
		}
		if (resource.scheme !== Schemas.file && resource.scheme !== Schemas.vscodeRemote) {
			return;
		}
		if (isAnyAgentDataPath(resource.path, this._globalRoots())) {
			this._refuse(resource, operation);
		}
		if (operation === 'delete' || operation === 'move') {
			return this._fileService.exists(joinPath(resource, '.agents')).then(holdsTicket => {
				if (holdsTicket) {
					this._refuse(resource, operation);
				}
			}, () => undefined);
		}
	}

	/**
	 * CI-187: signed in, but the window still shows another account (the switch is reloading it) or nobody: AnyAgent data
	 * writes are refused, except the new account's own folder (where its data is being set up) and the files that record
	 * the decision about the earlier data. Nothing is ever written for "signed out".
	 */
	private _guardSignedInWrite(resource: URI, operation: FileWriteOperation): void {
		if (resource.scheme !== Schemas.file && resource.scheme !== Schemas.vscodeRemote) {
			return;
		}
		let base: string;
		try {
			base = getAnyAgentBaseFolder(this._storageService, this._pathService.userHome({ preferLocal: true })).path.replace(/\/+$/, '');
		} catch {
			return;
		}
		const path = resource.path;
		const inside = (folder: string) => path === folder || path.startsWith(folder + '/');
		// CI-199: the signed-out folder may be renamed (accounts/signed-out -> accounts/not_signed_in), never written
		if ((inside(`${base}/${ANYAGENT_ACCOUNTS_SUBFOLDER}/${NOT_SIGNED_IN_FOLDER}`) || inside(`${base}/${ANYAGENT_ACCOUNTS_SUBFOLDER}/${OLD_SIGNED_OUT_FOLDER}`)) && operation !== 'move' && operation !== 'delete') {
			this._refuse(resource, operation, 'nothing is stored for "signed out"');
		}
		const mine = deriveAccountKey(this._machine.identity?.email);
		const windowAccount = getCurrentAnyAgentAccountKey(this._storageService);
		if (!mine || mine === windowAccount || !isAnyAgentDataPath(path, [base])) {
			return;
		}
		const mineFolder = accountFolderNameOf(this._machine.identity?.email);
		const allowed = inside(`${base}/${ANYAGENT_ACCOUNTS_SUBFOLDER}/${mine}`)
			|| (!!mineFolder && inside(`${base}/${ANYAGENT_ACCOUNTS_SUBFOLDER}/${mineFolder}`))
			|| path.startsWith(`${base}/${ANYAGENT_ACCOUNTS_SUBFOLDER}/.claim-${mine}-`)
			|| path === `${base}/${LEGACY_CLAIMED_FILE}` || path === `${base}/${LEGACY_OWNER_FILE}`;
		if (!allowed) {
			this._refuse(resource, operation, 'the window is switching to another account');
		}
	}

	private _refuse(resource: URI, operation: FileWriteOperation, why?: string): never {
		this._logService.info(`[AnyAgentIdentity] Refused ${operation} of ${resource.toString()}: ${why ?? (this._machine.state === 'resolving' ? 'the signed-in account is not confirmed yet' : 'not signed in')}.`);
		throw new NotSignedInError();
	}
}
