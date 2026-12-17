/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Sequencer } from '../../../../base/common/async.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationService, Severity } from '../../../../platform/notification/common/notification.js';
import { ISecretStorageService } from '../../../../platform/secrets/common/secrets.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { EditorsOrder } from '../../../common/editor.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IHostService } from '../../../services/host/browser/host.js';
import { IPathService } from '../../../services/path/common/pathService.js';
import { IUserDataProfileService } from '../../../services/userDataProfile/common/userDataProfile.js';
import { URI } from '../../../../base/common/uri.js';
import { CHAT_IMAGES_FOLDER_NAME } from '../../centeredChat/common/agentCentralChatImages.js';
import { ANYAGENT_ACCOUNT_CURRENT_STORAGE_KEY, deriveAccountKey, getCurrentAnyAgentAccountKey, setCurrentAnyAgentAccount } from '../../customModules/common/anyagentAccountData.js';
import { getAnyAgentBaseFolder } from '../../customModules/common/anyagentGlobalPaths.js';
import { AnyAgentIdentityState, IAnyAgentIdentityService, IResolvedIdentity } from '../common/anyagentIdentity.js';
import { accountFolder, claimLegacyData, decideAccountStart, inspectLegacyData, isAccountDecided, legacyQuestionText, migrateOwnPerEmailData, startAccountEmpty } from '../common/anyagentAccountMigration.js';

export const LEGACY_QUESTION_YES = 'Yes, it\'s mine';
export const LEGACY_QUESTION_NO = 'No, start empty';
/** APPLICATION storage: the "data copied" message, shown once by the window that reloads after Yes. */
const CLAIM_NOTICE_STORAGE_KEY = 'anyagent.account.claimNotice';
/** `anyagent.account.perEmailCopied:<accountKey>` = '1' once the old per-e-mail values were copied for that account (copy runs once). */
const PER_EMAIL_COPIED_STORAGE_KEY = 'anyagent.account.perEmailCopied';
/** `<accountKey>|<epoch ms>` of the last reload this contribution asked for; guards against a reload loop. */
const LAST_SWITCH_RELOAD_STORAGE_KEY = 'anyagent.account.lastSwitchReload';
/** A second reload for the same account within this time is refused (and logged) instead of looping. */
const RELOAD_LOOP_GUARD_MS = 60_000;

/**
 * CI-186: the signed-in account decides which AnyAgent data the window shows.
 *
 * The account of a window is fixed for its life (stores read keys and folders through anyagentAccountData.ts). When the
 * confirmed account differs from the one the window started with (sign out, sign in as another account), the open
 * editors are closed and the WINDOW RELOADS, so every view, cache and background service starts again with the new
 * account's data only. (Chosen over refreshing each view: one reliable path, nothing can keep showing the old data.)
 *
 * At a sign-in it also: copies the values the old app kept for this e-mail to the account (silently, they are its own);
 * and, the first time an account starts while data from before accounts were separated exists and nobody claimed it,
 * asks whether that data is the user's (Yes: copied in; No: start empty).
 */
export class AnyAgentAccountSwitchContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.anyagentAccountSwitch';

	private readonly _sequencer = new Sequencer();
	private _reloading = false;

	constructor(
		@IAnyAgentIdentityService private readonly _identityService: IAnyAgentIdentityService,
		@IStorageService private readonly _storageService: IStorageService,
		@IFileService private readonly _fileService: IFileService,
		@IPathService private readonly _pathService: IPathService,
		@IDialogService private readonly _dialogService: IDialogService,
		@INotificationService private readonly _notificationService: INotificationService,
		@IHostService private readonly _hostService: IHostService,
		@ISecretStorageService private readonly _secretStorageService: ISecretStorageService,
		@IEditorService private readonly _editorService: IEditorService,
		@IUserDataProfileService private readonly _userDataProfileService: IUserDataProfileService,
		@ILogService private readonly _logService: ILogService
	) {
		super();
		const notice = this._storageService.get(CLAIM_NOTICE_STORAGE_KEY, StorageScope.APPLICATION);
		if (notice) {
			this._storageService.remove(CLAIM_NOTICE_STORAGE_KEY, StorageScope.APPLICATION);
			this._notificationService.info(notice);
		}
		this._register(this._identityService.onDidChangeIdentity(e => this._queue(e.state, e.identity)));
		this._queue(this._identityService.identityState, this._identityService.identity);
	}

	private _queue(state: AnyAgentIdentityState, identity: IResolvedIdentity | undefined): void {
		void this._sequencer.queue(() => this._handle(state, identity)).catch(err => this._logService.error('[AnyAgentAccount] account switch failed', err));
	}

	private async _handle(state: AnyAgentIdentityState, identity: IResolvedIdentity | undefined): Promise<void> {
		if (state === 'resolving' || this._reloading || this._store.isDisposed) {
			return;
		}
		const target = state === 'signedIn' && identity ? deriveAccountKey(identity.email) : undefined;
		const windowAccount = getCurrentAnyAgentAccountKey(this._storageService);
		let reload = target !== windowAccount;
		if (target && identity) {
			const base = getAnyAgentBaseFolder(this._storageService, this._pathService.userHome({ preferLocal: true }));
			// Once per account: a service may later rewrite or drop a copied value (e.g. ticket snapshots), and copying again
			// on every start would reload the window on every start (endless reload loop, 2026-12-17).
			const copiedKey = `${PER_EMAIL_COPIED_STORAGE_KEY}:${target}`;
			if (!this._storageService.get(copiedKey, StorageScope.APPLICATION)) {
				const migrated = await migrateOwnPerEmailData(this._storageService, this._secretStorageService, identity.email, target);
				this._storageService.store(copiedKey, '1', StorageScope.APPLICATION, StorageTarget.MACHINE);
				if (migrated > 0) {
					this._logService.info(`[AnyAgentAccount] account ${target}: copied ${migrated} value(s) the old app kept for this account`);
					reload = true;
				}
			}
			if (!await isAccountDecided(this._fileService, base, target)) {
				const legacy = await inspectLegacyData(this._fileService, this._storageService, base);
				const decision = decideAccountStart(false, legacy);
				if (decision === 'ask') {
					const { result } = await this._dialogService.prompt<'yes' | 'no' | undefined>({
						type: Severity.Info,
						message: 'AnyAgent data from before accounts were separated',
						detail: legacyQuestionText(legacy),
						buttons: [
							{ label: LEGACY_QUESTION_YES, run: () => 'yes' },
							{ label: LEGACY_QUESTION_NO, run: () => 'no' }
						]
					});
					if (result === 'yes') {
						const chatImages = URI.joinPath(this._userDataProfileService.currentProfile.globalStorageHome, CHAT_IMAGES_FOLDER_NAME);
						const claim = await claimLegacyData(this._fileService, this._storageService, this._secretStorageService, base, target, new Date(), chatImages);
						this._logService.info(`[AnyAgentAccount] account ${target} took the earlier data: ${claim.copiedFolders.length} folder(s), ${claim.copiedKeys} value(s), ${claim.copiedSecrets} secret(s) copied`);
						// shown by the reloaded window (see the constructor)
						this._storageService.store(CLAIM_NOTICE_STORAGE_KEY, `The earlier AnyAgent data was copied into your account (${accountFolder(base, target).fsPath}). The original files stay in ${base.fsPath} as a backup; AnyAgent no longer uses them.`, StorageScope.APPLICATION, StorageTarget.MACHINE);
						reload = true;
					} else if (result === 'no') {
						await startAccountEmpty(this._fileService, base, target, 'declined');
						this._logService.info(`[AnyAgentAccount] account ${target} starts empty (the earlier data is not theirs)`);
					} else {
						this._logService.info(`[AnyAgentAccount] account ${target}: question closed without an answer; it is asked again next time`);
					}
				} else {
					await startAccountEmpty(this._fileService, base, target, 'none');
				}
			}
		}
		this._storageService.store(ANYAGENT_ACCOUNT_CURRENT_STORAGE_KEY, target ?? '', StorageScope.APPLICATION, StorageTarget.MACHINE);
		if (!reload) {
			return;
		}
		const last = this._storageService.get(LAST_SWITCH_RELOAD_STORAGE_KEY, StorageScope.APPLICATION)?.split('|');
		const now = Date.now();
		if (last && last[0] === (target ?? '') && now - Number(last[1]) >= 0 && now - Number(last[1]) < RELOAD_LOOP_GUARD_MS) {
			this._logService.error(`[AnyAgentAccount] not reloading the window again for account ${target ?? 'signed out'}: it was reloaded for the same account less than ${RELOAD_LOOP_GUARD_MS / 1000} s ago (reload loop guard)`);
			return;
		}
		this._storageService.store(LAST_SWITCH_RELOAD_STORAGE_KEY, `${target ?? ''}|${now}`, StorageScope.APPLICATION, StorageTarget.MACHINE);
		this._reloading = true;
		this._logService.info(`[AnyAgentAccount] the account of this window changed (${windowAccount ?? 'signed out'} -> ${target ?? 'signed out'}): reloading the window`);
		await this._storageService.flush();
		if (windowAccount) {
			// the old account's editors must not come back in the new account's window
			try {
				await this._editorService.closeEditors(this._editorService.getEditors(EditorsOrder.SEQUENTIAL));
			} catch (err) {
				this._logService.warn('[AnyAgentAccount] could not close the editors before the reload', err);
			}
		}
		setCurrentAnyAgentAccount(target);
		await this._hostService.reload();
	}
}

registerWorkbenchContribution2(AnyAgentAccountSwitchContribution.ID, AnyAgentAccountSwitchContribution, WorkbenchPhase.AfterRestored);
