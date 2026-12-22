/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Sequencer } from '../../../../base/common/async.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { ITerminalService } from '../../terminal/browser/terminal.js';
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
import { accountFolderNameOf, ANYAGENT_ACCOUNT_CURRENT_STORAGE_KEY, ANYAGENT_ACCOUNT_FOLDER_STORAGE_KEY, currentAccountFolderPart, deriveAccountKey, getCurrentAnyAgentAccountKey, markAnyAgentAccountFolderReady, PER_ACCOUNT_STORAGE_KEYS, setCurrentAnyAgentAccount, SIGNED_OUT_ACCOUNT, storageKeyForAccount } from '../../customModules/common/anyagentAccountData.js';
import { describeAccountFolderMove, moveAccountFolders } from '../common/anyagentAccountFolderMove.js';
import { getAnyAgentBaseFolder } from '../../customModules/common/anyagentGlobalPaths.js';
import { AnyAgentIdentityState, IAnyAgentIdentityService, IResolvedIdentity } from '../common/anyagentIdentity.js';
import { describeLegacyDecision, migrateOwnPerEmailData, repairLegacyTemplates, startAccount } from '../common/anyagentAccountMigration.js';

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
 * At a sign-in it also, silently (no question is ever asked, CI-187): copies the values the old app kept for this e-mail
 * to the account, and gives the data from before accounts were separated to the account that data names as its owner
 * (anyagentAccountMigration.ts `startAccount`); every other account starts empty.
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
		@IHostService private readonly _hostService: IHostService,
		@ISecretStorageService private readonly _secretStorageService: ISecretStorageService,
		@IEditorService private readonly _editorService: IEditorService,
		@ITerminalService private readonly _terminalService: ITerminalService,
		@IUserDataProfileService private readonly _userDataProfileService: IUserDataProfileService,
		@ILogService private readonly _logService: ILogService
	) {
		super();
		this._register(this._identityService.onDidChangeIdentity(e => this._queue(e.state, e.identity)));
		this._queue(this._identityService.identityState, this._identityService.identity);
	}

	private _queue(state: AnyAgentIdentityState, identity: IResolvedIdentity | undefined): void {
		void this._sequencer.queue(() => this._handle(state, identity)).catch(err => {
			// CI-187: the reload ends this window; work cut off by it is not an error
			if (this._reloading || isCancellationError(err)) {
				this._logService.trace('[AnyAgentAccount] account switch stopped by the window reload');
			} else {
				this._logService.error('[AnyAgentAccount] account switch failed', err);
			}
		});
	}

	private async _handle(state: AnyAgentIdentityState, identity: IResolvedIdentity | undefined): Promise<void> {
		if (state === 'resolving' || this._reloading || this._store.isDisposed) {
			return;
		}
		const target = state === 'signedIn' && identity ? deriveAccountKey(identity.email) : undefined;
		const windowAccount = getCurrentAnyAgentAccountKey(this._storageService);
		const windowFolder = currentAccountFolderPart(this._storageService);
		let reload = target !== windowAccount;
		let folder: string | undefined;
		if (target && identity) {
			const base = getAnyAgentBaseFolder(this._storageService, this._pathService.userHome({ preferLocal: true }));
			// CI-199: the account folder is named by the e-mail; a folder still named by the account key is renamed first
			folder = accountFolderNameOf(identity.email) ?? target;
			const chatImagesRoot = URI.joinPath(this._userDataProfileService.currentProfile.globalStorageHome, CHAT_IMAGES_FOLDER_NAME);
			try {
				const moved = await moveAccountFolders(this._fileService, base, target, folder, chatImagesRoot);
				for (const line of describeAccountFolderMove(moved)) {
					this._logService.info(`[AnyAgentAccount] account folder: ${line}`);
				}
				if (moved.account.action !== 'none' || moved.chatImages?.action === 'renamed' || moved.chatImages?.action === 'merged') {
					reload = true; // this window may have read the old (or the still empty new) folder
				}
			} catch (err) {
				this._logService.error(`[AnyAgentAccount] the account folder could not be renamed to ${folder}; nothing was overwritten`, err);
			}
			this._storageService.store(ANYAGENT_ACCOUNT_FOLDER_STORAGE_KEY, `${target}|${folder}`, StorageScope.APPLICATION, StorageTarget.MACHINE);
			if (windowFolder !== folder) {
				reload = true;
			}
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
			// CI-187: who owns the data from before accounts were separated is decided from that data itself, never asked
			const chatImages = URI.joinPath(this._userDataProfileService.currentProfile.globalStorageHome, CHAT_IMAGES_FOLDER_NAME);
			const result = await startAccount(this._fileService, this._storageService, this._secretStorageService, base, target, new Date(), chatImages, folder);
			if (result.freshDecision && result.decision) {
				this._logService.info(`[AnyAgentAccount] earlier data (from before accounts were separated): ${describeLegacyDecision(result.decision)}`);
			}
			if (result.action === 'claimed' && result.claim) {
				const c = result.claim;
				this._logService.info(`[AnyAgentAccount] account ${target} owns the earlier data: copied ${c.copiedFiles} file(s), ${c.mergedRuns} earlier run(s), ${c.copiedKeys} value(s), ${c.copiedSecrets} secret(s); kept ${c.skippedFiles} file(s) it already had; originals stay in the AnyAgent folder`);
				reload = true;
			}
			// CI-227: once per account: earlier templates the 2026-12-17 copy missed (never over a file, never a deleted one)
			try {
				const repair = await repairLegacyTemplates(this._fileService, base, target, folder);
				if (repair.action === 'repaired') {
					this._logService.info(`[AnyAgentAccount] account ${target}: earlier templates checked once: copied ${repair.copied}, kept ${repair.keptExisting} the account already had, skipped ${repair.skippedDeleted} the account deleted`);
					if (repair.copied > 0) {
						reload = true;
					}
				}
			} catch (err) {
				this._logService.error(`[AnyAgentAccount] account ${target}: the earlier templates could not be checked; nothing was overwritten`, err);
			}
		}
		// CI-187: nothing belongs to "signed out" (the app is sign-in first): drop values a service wrote before the account was known
		if (target) {
			this._dropSignedOutValues();
		}
		this._storageService.store(ANYAGENT_ACCOUNT_CURRENT_STORAGE_KEY, target ?? '', StorageScope.APPLICATION, StorageTarget.MACHINE);
		if (!reload) {
			markAnyAgentAccountFolderReady();
			return;
		}
		const last = this._storageService.get(LAST_SWITCH_RELOAD_STORAGE_KEY, StorageScope.APPLICATION)?.split('|');
		const now = Date.now();
		if (last && last[0] === (target ?? '') && now - Number(last[1]) >= 0 && now - Number(last[1]) < RELOAD_LOOP_GUARD_MS) {
			this._logService.error(`[AnyAgentAccount] not reloading the window again for account ${target ?? 'signed out'}: it was reloaded for the same account less than ${RELOAD_LOOP_GUARD_MS / 1000} s ago (reload loop guard)`);
			if (target === windowAccount) {
				setCurrentAnyAgentAccount(target, folder); // CI-199: paths computed from now on use the account's folder
				markAnyAgentAccountFolderReady();
			}
			return;
		}
		this._storageService.store(LAST_SWITCH_RELOAD_STORAGE_KEY, `${target ?? ''}|${now}`, StorageScope.APPLICATION, StorageTarget.MACHINE);
		this._reloading = true;
		this._logService.info(target === windowAccount
			? `[AnyAgentAccount] the account folder of this window changed (${windowFolder} -> ${folder}): reloading the window`
			: `[AnyAgentAccount] the account of this window changed (${windowAccount ?? 'signed out'} -> ${target ?? 'signed out'}): reloading the window`);
		await this._storageService.flush();
		if (target === windowAccount) {
			// CI-199: the same account, only its folder got its readable name: nothing of another account is open, so the
			// editors and terminals stay (they come back after the reload)
			setCurrentAnyAgentAccount(target, folder);
			await this._hostService.reload();
			return;
		}
		// CI-187: everything of the previous account is closed before the new account loads: its editors (they must not
		// come back in the new window), its terminals (they would be reconnected after the reload). The chat panel, running
		// workflows and schedules live in this window and end with it; while the switch runs, AnyAgent data writes of the
		// old account are refused (anyagentIdentityService.ts); the AnyAgent Web connection is closed by its contribution.
		try {
			await this._editorService.closeEditors(this._editorService.getEditors(EditorsOrder.SEQUENTIAL));
		} catch (err) {
			this._logService.warn('[AnyAgentAccount] could not close the editors before the reload', err);
		}
		for (const terminal of [...this._terminalService.instances]) {
			try {
				terminal.dispose();
			} catch {
				// already gone
			}
		}
		setCurrentAnyAgentAccount(target, folder);
		await this._hostService.reload();
	}

	/** Removes the per-account values stored for "signed out" (a service that wrote before the account was known). */
	private _dropSignedOutValues(): void {
		let dropped = 0;
		for (const def of PER_ACCOUNT_STORAGE_KEYS) {
			if (def.base === 'anyagent.quickNotes.items') {
				continue; // notes typed before signing in are merged into the account by the Quick Notes service
			}
			const key = storageKeyForAccount(def.base, SIGNED_OUT_ACCOUNT);
			if (this._storageService.get(key, def.scope) !== undefined) {
				this._storageService.remove(key, def.scope);
				dropped++;
			}
		}
		if (dropped) {
			this._logService.info(`[AnyAgentAccount] removed ${dropped} value(s) stored before the account was known (nothing belongs to "signed out")`);
		}
	}
}

registerWorkbenchContribution2(AnyAgentAccountSwitchContribution.ID, AnyAgentAccountSwitchContribution, WorkbenchPhase.AfterRestored);
