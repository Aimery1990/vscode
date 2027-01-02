/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { hasKey } from '../../../../base/common/types.js';
import { timeout } from '../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { Disposable, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import {
	ANYAGENT_WEB_CHANNEL, effectiveAnyAgentWebServerUrl, IAnyAgentWebRequest, IAnyAgentWebResponse, IAnyAgentWebService, IAnyAgentWebStatus,
	parseAnyAgentWebServerUrl
} from '../../../../platform/anyagentWeb/common/anyagentWeb.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { createDecorator, IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { registerMainProcessRemoteService } from '../../../../platform/ipc/electron-browser/services.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INativeHostService } from '../../../../platform/native/common/native.js';
import { INotificationHandle, INotificationService, Severity } from '../../../../platform/notification/common/notification.js';
import { IProductService } from '../../../../platform/product/common/productService.js';
import { anyAgentVersion } from '../../../../platform/anyagentInstallation/common/installation.js';
import { IQuickInputService, IQuickPickItem } from '../../../../platform/quickinput/common/quickInput.js';
import { ISecretStorageService } from '../../../../platform/secrets/common/secrets.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IStatusbarEntryAccessor, IStatusbarService, StatusbarAlignment } from '../../../services/statusbar/browser/statusbar.js';
import { AGENT_CENTRAL_WEB_CHAT_TRY_AGAIN_COMMAND_ID, AGENT_CENTRAL_WEB_CHAT_STOP_COMMAND_ID, AGENT_CENTRAL_WEB_CHAT_MODELS_COMMAND_ID, AGENT_CENTRAL_WEB_CHAT_SETTINGS_COMMAND_ID, AGENT_CENTRAL_WEB_PERMISSION_ACCESS_COMMAND_ID, AGENT_CENTRAL_WEB_PERMISSION_ANSWER_COMMAND_ID, AGENT_CENTRAL_WEB_PERMISSION_GRANT_COMMAND_ID, AGENT_CENTRAL_WEB_CHAT_IMAGE_COMMAND_ID, AGENT_CENTRAL_WEB_CHAT_STEPS_COMMAND_ID, AGENT_CENTRAL_WEB_CHAT_LIST_COMMAND_ID, AGENT_CENTRAL_WEB_CHAT_OPEN_COMMAND_ID, AGENT_CENTRAL_WEB_CHAT_POLL_COMMAND_ID, AGENT_CENTRAL_WEB_CHAT_SEND_COMMAND_ID, AGENT_CENTRAL_WEB_MEMORY_DELETE_COMMAND_ID, AGENT_CENTRAL_WEB_MEMORY_LIST_COMMAND_ID, AGENT_CENTRAL_WEB_MEMORY_UNDO_COMMAND_ID, AGENT_CENTRAL_WEB_MEMORY_CHAT_COMMAND_ID, AGENT_CENTRAL_WEB_FOLDERS_LIST_COMMAND_ID } from '../../centeredChat/common/agentCentralWebChat.js';
import { ILanguageModelToolsService } from '../../chat/common/tools/languageModelToolsService.js';
import { planAnyAgentWebRequest, toolTextToResult, treeResultForWeb, workspacesResultForWeb } from '../common/anyagentWebRequests.js';
import { WORKSPACE_PINS_STORAGE_KEY } from '../../workspacesExplorer/common/workspacePins.js';
import { AnyAgentWebActions } from './anyagentWebActions.js';
import { IWebVoiceStatus, WebVoiceUploads, webVoiceResult } from '../common/anyagentWebVoice.js';
import { IVoiceModelService } from '../../voiceModels/common/voiceModel.js';
import { decodeBase64 } from '../../../../base/common/buffer.js';
import { AnyAgentWebDetails } from './anyagentWebDetails.js';
import { AnyAgentWebMedia } from './anyagentWebMediaActions.js';
import { AnyAgentWebQuiz } from './anyagentWebQuizActions.js';
import { IOldRunProtection } from '../../aiAgent/browser/oldRunProtection.js';
import { AnyAgentWebRunLogs } from './anyagentWebRunLogActions.js';
import { stripQuizSecrets } from '../common/anyagentWebQuiz.js';
import { accountSecretKey, accountStorageKey, deriveAccountKey, getCurrentAnyAgentAccountKey, hasCurrentAnyAgentAccount } from '../../customModules/common/anyagentAccountData.js';
import { IAnyAgentIdentityService } from '../../accountManagement/common/anyagentIdentity.js';

registerMainProcessRemoteService(IAnyAgentWebService, ANYAGENT_WEB_CHANNEL);

/** The device token lives only in the app's secret storage; CI-186: one per signed-in account ({@link accountSecretKey}). */
const TOKEN_SECRET_KEY = 'anyagentWeb.deviceToken';
/** The website address; not asked for any more (ANYAG-0580). Only a stored value (local testing) overrides the default. */
const SERVER_URL_KEY = 'anyagentWeb.serverUrl';
const DEVICE_NAME_KEY = 'anyagentWeb.deviceName';

const CONNECT_COMMAND_ID = 'workbench.action.anyagentWeb.connect';
const DISCONNECT_COMMAND_ID = 'workbench.action.anyagentWeb.disconnect';
const SHOW_STATUS_COMMAND_ID = 'workbench.action.anyagentWeb.showStatus';
/** The status bar item's menu (connected / offline / waiting). */
const MENU_COMMAND_ID = 'workbench.action.anyagentWeb.menu';
const STATUS_ENTRY_ID = 'status.anyagentWeb';

/** How often the computer asks whether it was allowed in the browser. */
const POLL_INTERVAL_MS = 2000;

const category = localize2('anyagentWebCategory', "AnyAgent Web");

function hostOf(serverUrl: string | undefined): string {
	if (!serverUrl) {
		return '';
	}
	const address = parseAnyAgentWebServerUrl(serverUrl);
	return !address.ok ? serverUrl : address.host;
}

/** A connect request waiting for the user to click Allow in the browser. */
interface IWaitingRequest {
	readonly requestId: string;
	readonly userCode: string;
	readonly approveUrl: string;
	readonly host: string;
	readonly cancel: CancellationTokenSource;
	notification?: INotificationHandle;
}

const IAnyAgentWebWindowService = createDecorator<IAnyAgentWebWindowService>('anyagentWebWindowService');

/** This window's side of AnyAgent Web (status bar item, one-click connect, answering requests). */
interface IAnyAgentWebWindowService {
	readonly _serviceBrand: undefined;
	/** One click: asks the server, opens the allow page in the browser, waits for Allow. Never asks for input. */
	connect(): Promise<void>;
	disconnect(): Promise<void>;
	showStatus(): Promise<void>;
	showMenu(): Promise<void>;
}

/**
 * ANYAG-0573 (UI-108) / ANYAG-0580 (UI-109): this window's side of AnyAgent Web. Connects at startup when the computer
 * is paired, always shows the status bar item ("Connect to Web" when not paired), runs the one-click connect (like
 * `gh auth login`: the server gives a code, the browser opens the allow page, the computer polls until it is allowed),
 * and answers the website's requests that the main-process connection hands to this window: only the read tools, the
 * board, Agent Central chat, (UI-113) running one ticket like its Run button, (UI-168) a ticket's Schedule card
 * settings, (UI-171) the sound file of a ticket's Audio / TTS card and (UI-214) taking a ticket's Quiz card
 * (see planAnyAgentWebRequest).
 */
class AnyAgentWebWindowService extends Disposable implements IAnyAgentWebWindowService {
	declare readonly _serviceBrand: undefined;

	private readonly statusEntry = this._register(new MutableDisposable<IStatusbarEntryAccessor>());
	private status: IAnyAgentWebStatus = { state: 'off' };
	private paired = false;
	private waiting: IWaitingRequest | undefined;
	private details: AnyAgentWebDetails | undefined;
	private webActions: AnyAgentWebActions | undefined;
	private webQuiz: AnyAgentWebQuiz | undefined;
	private webMedia: AnyAgentWebMedia | undefined;
	private webRunLogs: AnyAgentWebRunLogs | undefined;
	/** UI-198: the web chat's voice recordings being received / transcribed (in memory only, never stored) */
	private readonly voiceUploads = new WebVoiceUploads((audio, mimeType, onProgress) => this.transcribeWebVoice(audio, mimeType, onProgress));

	constructor(
		@IAnyAgentWebService private readonly webService: IAnyAgentWebService,
		@INativeHostService private readonly nativeHostService: INativeHostService,
		@ISecretStorageService private readonly secretStorageService: ISecretStorageService,
		@IStorageService private readonly storageService: IStorageService,
		@IProductService private readonly productService: IProductService,
		@IStatusbarService private readonly statusbarService: IStatusbarService,
		@ILanguageModelToolsService private readonly toolsService: ILanguageModelToolsService,
		@ICommandService private readonly commandService: ICommandService,
		@INotificationService private readonly notificationService: INotificationService,
		@IQuickInputService private readonly quickInputService: IQuickInputService,
		@ILogService private readonly logService: ILogService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IAnyAgentIdentityService private readonly identityService: IAnyAgentIdentityService
	) {
		super();
		// CI-187: the signed-in account changed and this window still holds the previous account's data (it reloads for
		// the new one): the web connection is closed first, so the website never gets data of the wrong account
		this._register(this.identityService.onDidChangeIdentity(e => {
			if (e.state !== 'resolving' && this.switchingAccount() && this.status.state !== 'off') {
				this.logService.info('[AnyAgentWeb] the signed-in account changed: closing the connection of the previous account');
				void this.webService.disconnect();
			}
		}));
		this._register(this.webService.onDidChangeStatus(status => {
			this.status = status;
			this.updateStatusEntry();
		}));
		this._register(this.webService.onRequest(request => {
			if (request.windowId === this.nativeHostService.windowId) {
				if (this.switchingAccount()) {
					this.logService.info('[AnyAgentWeb] a request arrived while the window switches accounts: not answered');
					return;
				}
				this.answer(request);
			}
		}));
		this._register(this.secretStorageService.onDidChangeSecret(key => {
			if (key === this.tokenKey()) {
				this.refreshPaired();
			}
		}));
		this._register({ dispose: () => this.stopWaiting() });
		this.updateStatusEntry();
		this.start();
	}

	private serverUrl(): string {
		const stored = this.storageService.get(SERVER_URL_KEY, StorageScope.APPLICATION);
		const url = effectiveAnyAgentWebServerUrl(stored);
		// CI-184: a remembered old default (https://aimery.link/anyagent) moves to the new default; custom addresses stay.
		if (stored !== undefined && stored !== url) {
			this.storageService.store(SERVER_URL_KEY, url, StorageScope.APPLICATION, StorageTarget.MACHINE);
		}
		return url;
	}

	private async deviceName(): Promise<string> {
		return this.storageService.get(DEVICE_NAME_KEY, StorageScope.APPLICATION, '') || await this.webService.getDefaultDeviceName();
	}

	/** CI-187: true while the confirmed account differs from the account whose data this window holds. */
	private switchingAccount(): boolean {
		const state = this.identityService.identityState;
		if (state === 'resolving') {
			return false;
		}
		const confirmed = state === 'signedIn' ? deriveAccountKey(this.identityService.identity?.email) : undefined;
		return confirmed !== getCurrentAnyAgentAccountKey(this.storageService);
	}

	/** CI-186: the device token of the signed-in account of this window (another account is not paired). */
	private tokenKey(): string {
		return accountSecretKey(TOKEN_SECRET_KEY, this.storageService);
	}

	private async start(): Promise<void> {
		this.status = await this.webService.getStatus();
		const token = hasCurrentAnyAgentAccount(this.storageService) ? await this.secretStorageService.get(this.tokenKey()) : undefined;
		this.paired = !!token;
		this.updateStatusEntry();
		if (!token && this.status.state !== 'off') {
			// CI-186: the connection of the account signed in before (same window, reloaded) must not answer for this one
			this.logService.info('[AnyAgentWeb] this account is not connected to AnyAgent Web: closing the earlier connection');
			await this.webService.disconnect();
			this.status = await this.webService.getStatus();
			this.updateStatusEntry();
		}
		if (token) {
			this.status = await this.webService.connect(this.nativeHostService.windowId, {
				serverUrl: this.serverUrl(),
				deviceToken: token,
				deviceName: await this.deviceName(),
				appVersion: anyAgentVersion(this.productService)
			});
			this.updateStatusEntry();
		}
	}

	private async refreshPaired(): Promise<void> {
		this.paired = !!(await this.secretStorageService.get(this.tokenKey()));
		this.updateStatusEntry();
	}

	private updateStatusEntry(): void {
		const host = hostOf(this.status.serverUrl);
		let text: string;
		let tooltip: string;
		let command = MENU_COMMAND_ID;
		if (this.waiting) {
			text = `$(loading~spin) ${localize('anyagentWeb.status.waiting', "Web: Waiting for approval")}`;
			tooltip = this.waiting.userCode
				? localize('anyagentWeb.status.waitingTip', "AnyAgent Web: allow this computer in your browser. Check that the page shows code {0}. Click to open the page again or cancel.", this.waiting.userCode)
				: localize('anyagentWeb.status.startingTip', "AnyAgent Web: asking {0} to connect this computer...", this.waiting.host);
		} else if (!this.paired) {
			text = `$(plug) ${localize('anyagentWeb.status.connect', "Connect to Web")}`;
			tooltip = localize('anyagentWeb.status.connectTip', "Connect this computer to AnyAgent Web, so you can see your tickets and run them from your phone. Opens your browser to confirm.");
			command = CONNECT_COMMAND_ID;
		} else {
			switch (this.status.state) {
				case 'connected':
					text = `$(globe) ${localize('anyagentWeb.status.connected', "Web: Connected")}`;
					tooltip = localize('anyagentWeb.status.connectedTip', "AnyAgent Web: this computer is connected to {0}. The website can view your tickets and run them. Click for status or to disconnect.", host);
					break;
				case 'unpaired':
					text = `$(globe) ${localize('anyagentWeb.status.unpaired', "Web: Not paired")}`;
					tooltip = localize('anyagentWeb.status.unpairedTip', "AnyAgent Web: this computer was removed on the website. Click to connect it again.");
					command = CONNECT_COMMAND_ID;
					break;
				default:
					text = `$(globe) ${localize('anyagentWeb.status.offline', "Web: Offline")}`;
					tooltip = this.status.state === 'connecting'
						? localize('anyagentWeb.status.connectingTip', "AnyAgent Web: connecting to {0}...", host)
						: localize('anyagentWeb.status.offlineTip', "AnyAgent Web: not connected right now. Click for status or to disconnect.");
					break;
			}
		}
		const label = text.replace(/^\$\([^)]+\)\s*/, '');
		const entry = { name: localize('anyagentWeb.status.name', "AnyAgent Web"), text, ariaLabel: label, tooltip, command };
		if (this.statusEntry.value) {
			this.statusEntry.value.update(entry);
		} else {
			this.statusEntry.value = this.statusbarService.addEntry(entry, STATUS_ENTRY_ID, StatusbarAlignment.RIGHT, 100);
		}
	}

	// ---------------------------------------------------------------------------------------------
	// One-click connect (ANYAG-0580)
	// ---------------------------------------------------------------------------------------------

	async connect(): Promise<void> {
		if (this.waiting) {
			// already waiting: show the page and the code again
			if (!this.waiting.approveUrl) {
				return; // still asking the server
			}
			await this.openApprovePage(this.waiting);
			this.showWaitingNotification(this.waiting);
			return;
		}
		const address = parseAnyAgentWebServerUrl(this.serverUrl());
		if (!address.ok) {
			this.notificationService.error(localize('anyagentWeb.connect.badAddress', "AnyAgent Web: the website address is not valid. {0}", address.error));
			return;
		}
		const cancel = new CancellationTokenSource();
		// show "waiting" at once (the first answer from the server can take a moment)
		const starting: IWaitingRequest = { requestId: '', userCode: '', approveUrl: '', host: address.host, cancel };
		this.waiting = starting;
		this.updateStatusEntry();
		let waiting: IWaitingRequest | undefined;
		try {
			const created = await this.webService.createDeviceRequest(address.serverUrl, await this.deviceName(), anyAgentVersion(this.productService));
			if (cancel.token.isCancellationRequested) {
				if (created.requestId) {
					this.webService.cancelDeviceRequest(created.requestId);
				}
				return;
			}
			if (!created.ok || !created.requestId || !created.userCode || !created.approveUrl) {
				this.notificationService.error(localize('anyagentWeb.connect.startFailed', "AnyAgent Web: this computer could not start connecting. {0}", created.error || ''));
				return;
			}
			waiting = { requestId: created.requestId, userCode: created.userCode, approveUrl: created.approveUrl, host: address.host, cancel };
			this.waiting = waiting;
			this.updateStatusEntry();
			await this.openApprovePage(waiting);
			this.showWaitingNotification(waiting);
			this.logService.info('[AnyAgentWeb] waiting for the user to allow this computer in the browser');

			const deadline = (created.expiresAt ?? Date.now() + 10 * 60 * 1000) + 30_000;
			while (Date.now() < deadline) {
				await timeout(POLL_INTERVAL_MS, cancel.token);
				const answer = await this.webService.pollDeviceRequest(waiting.requestId);
				if (cancel.token.isCancellationRequested) {
					return;
				}
				switch (answer.state) {
					case 'pending':
						continue;
					case 'approved':
						await this.finishConnect(address.serverUrl, address.host, answer.deviceToken!);
						return;
					case 'denied':
						this.notificationService.info(localize('anyagentWeb.connect.denied', "AnyAgent Web: this computer was not connected (Cancel was clicked on the website)."));
						return;
					case 'expired':
						this.notificationService.info(localize('anyagentWeb.connect.expired', "AnyAgent Web: nobody allowed this computer within 10 minutes. Click Connect to Web to try again."));
						return;
					default:
						this.notificationService.error(localize('anyagentWeb.connect.failed', "AnyAgent Web: this computer was not connected. {0}", answer.error || ''));
						return;
				}
			}
			this.notificationService.info(localize('anyagentWeb.connect.expired', "AnyAgent Web: nobody allowed this computer within 10 minutes. Click Connect to Web to try again."));
		} catch (err) {
			if (!isCancellationError(err)) {
				this.notificationService.error(localize('anyagentWeb.connect.failed', "AnyAgent Web: this computer was not connected. {0}", err instanceof Error ? err.message : String(err)));
			}
		} finally {
			if (waiting) {
				this.webService.cancelDeviceRequest(waiting.requestId);
				waiting.notification?.close();
			}
			cancel.dispose();
			if (this.waiting === waiting || this.waiting === starting) {
				this.waiting = undefined;
			}
			this.updateStatusEntry();
		}
	}

	private async finishConnect(serverUrl: string, host: string, deviceToken: string): Promise<void> {
		this.storageService.store(SERVER_URL_KEY, serverUrl, StorageScope.APPLICATION, StorageTarget.MACHINE);
		await this.secretStorageService.set(this.tokenKey(), deviceToken);
		this.paired = true;
		const deviceName = await this.deviceName();
		this.status = await this.webService.connect(this.nativeHostService.windowId, { serverUrl, deviceToken, deviceName, appVersion: anyAgentVersion(this.productService) });
		this.notificationService.info(localize('anyagentWeb.connect.done', "AnyAgent Web: this computer is connected to {0} as \"{1}\". You can now open the website on your phone.", host, deviceName));
	}

	private async openApprovePage(waiting: IWaitingRequest): Promise<void> {
		try {
			await this.nativeHostService.openExternal(waiting.approveUrl);
		} catch (err) {
			this.logService.warn(`[AnyAgentWeb] could not open the browser: ${err instanceof Error ? err.message : String(err)}`);
		}
	}

	private showWaitingNotification(waiting: IWaitingRequest): void {
		waiting.notification?.close();
		waiting.notification = this.notificationService.prompt(Severity.Info,
			localize('anyagentWeb.connect.waiting', "Approve this computer in your browser. Check code {0}.", waiting.userCode),
			[
				{ label: localize('anyagentWeb.connect.openAgain', "Open Browser Again"), run: () => this.openApprovePage(waiting), keepOpen: true },
				{ label: localize('anyagentWeb.connect.cancel', "Cancel"), run: () => this.cancelWaiting() }
			],
			{ sticky: true }
		);
	}

	private cancelWaiting(): void {
		if (this.waiting) {
			this.logService.info('[AnyAgentWeb] connecting cancelled on the computer');
			this.waiting.cancel.cancel();
		}
	}

	private stopWaiting(): void {
		this.waiting?.cancel.cancel();
		this.waiting?.notification?.close();
	}

	async disconnect(): Promise<void> {
		this.cancelWaiting();
		// CI-244 (ANYAG-1004): the server removes this computer from the account too (one record of "connected"), so
		// the website no longer lists it; offline: disconnected here anyway, the sentence says what is left to do
		const token = await this.secretStorageService.get(this.tokenKey());
		const unpaired = token ? await this.webService.unpairDevice(this.serverUrl(), token) : { removed: true };
		await this.webService.disconnect();
		await this.secretStorageService.delete(this.tokenKey());
		this.paired = false;
		this.updateStatusEntry();
		if (unpaired.removed) {
			this.notificationService.info(localize('anyagentWeb.disconnect.done', "AnyAgent Web: this computer is disconnected and removed from your account on the website, and its device token is forgotten. To connect again, click Connect to Web at the bottom right."));
		} else {
			this.notificationService.warn(localize('anyagentWeb.disconnect.notOnServer', "AnyAgent Web: this computer is disconnected and its device token is forgotten, but the website could not be told, so it may still list this computer. Remove it on the website's Computers page. {0}", unpaired.error ?? ''));
		}
	}

	async showMenu(): Promise<void> {
		interface IMenuItem extends IQuickPickItem { run(): unknown }
		const items: IMenuItem[] = [];
		if (this.waiting) {
			const waiting = this.waiting;
			if (!waiting.approveUrl) {
				return; // still asking the server
			}
			items.push(
				{ label: localize('anyagentWeb.menu.openAgain', "Open Browser Again"), description: waiting.userCode, run: () => this.openApprovePage(waiting) },
				{ label: localize('anyagentWeb.menu.cancel', "Cancel Connecting"), run: () => this.cancelWaiting() });
		} else if (!this.paired) {
			return this.connect();
		} else {
			items.push(
				{ label: localize('anyagentWeb.menu.status', "Show Status"), run: () => this.showStatus() },
				{ label: localize('anyagentWeb.menu.disconnect', "Disconnect"), run: () => this.disconnect() });
		}
		const pick = await this.quickInputService.pick(items, { placeHolder: localize('anyagentWeb.menu.title', "AnyAgent Web") });
		await pick?.run();
	}

	async showStatus(): Promise<void> {
		const status = await this.webService.getStatus();
		const paired = !!(await this.secretStorageService.get(this.tokenKey()));
		const host = hostOf(status.serverUrl);
		const name = status.deviceName || '';
		let message: string;
		if (this.waiting) {
			message = localize('anyagentWeb.statusMsg.waiting', "AnyAgent Web: waiting for you to allow this computer in your browser. Check code {0}.", this.waiting.userCode);
		} else if (!paired) {
			message = localize('anyagentWeb.statusMsg.none', "AnyAgent Web: this computer is not connected. Click Connect to Web at the bottom right.");
		} else if (status.state === 'connected') {
			message = localize('anyagentWeb.statusMsg.connected', "AnyAgent Web: connected to {0} as \"{1}\". The website can view your workspaces and tickets, run a ticket (like its Run button), read and continue your Agent Central chats, see or delete its memories, change the times of a ticket's Schedule card, answer the AI's permission requests, play the sound of a ticket's Audio / TTS card, play or download the file of its MP3 / MP4 Player card, and take a ticket's quiz. It cannot otherwise edit or delete tickets or templates.", host, name);
		} else if (status.state === 'unpaired') {
			message = localize('anyagentWeb.statusMsg.unpaired', "AnyAgent Web: {0} does not know this computer any more (it was removed on the website). Click Connect to Web to connect it again.", host);
		} else if (status.state === 'connecting') {
			message = localize('anyagentWeb.statusMsg.connecting', "AnyAgent Web: connecting to {0}...", host);
		} else {
			const wait = status.nextRetryAt ? Math.max(1, Math.round((status.nextRetryAt - Date.now()) / 1000)) : undefined;
			message = wait !== undefined
				? localize('anyagentWeb.statusMsg.offlineRetry', "AnyAgent Web: offline. {0} Trying again in {1} s.", status.message || '', wait)
				: localize('anyagentWeb.statusMsg.offline', "AnyAgent Web: offline. {0}", status.message || '');
		}
		const choices = this.waiting
			? [{ label: localize('anyagentWeb.statusMsg.cancel', "Cancel Connecting"), run: () => this.cancelWaiting() }]
			: paired && status.state !== 'unpaired'
				? [{ label: localize('anyagentWeb.statusMsg.disconnect', "Disconnect"), run: () => this.disconnect() }]
				: [{ label: localize('anyagentWeb.statusMsg.connect', "Connect to Web"), run: () => this.connect() }];
		this.notificationService.prompt(Severity.Info, message, choices);
	}

	// ---------------------------------------------------------------------------------------------
	// Requests from the website
	// ---------------------------------------------------------------------------------------------

	private async answer(request: IAnyAgentWebRequest): Promise<void> {
		let response: IAnyAgentWebResponse;
		try {
			response = await this.handle(request.method, request.params);
		} catch (err) {
			response = { ok: false, error: err instanceof Error ? err.message : String(err) };
		}
		// only the method and the outcome are logged (never parameters or results)
		// (UI-209: an open page asks permission.waiting every few seconds: only a failure is logged)
		if (!response.ok || request.method !== 'permission.waiting') {
			this.logService.info(`[AnyAgentWeb] ${request.method}: ${response.ok ? 'answered' : 'refused or failed'}`);
		}
		await this.webService.respond(request.id, response);
	}

	/**
	 * UI-198: transcribes a recording from the web chat with the user's voice model, the same way as dictation in Agent
	 * Central (a long recording in parts, UI-121). No voice model: the plain sentence of WEB_VOICE_NO_MODEL.
	 */
	private async transcribeWebVoice(audio: Uint8Array, mimeType: string, onProgress: (done: number, total: number) => void): Promise<IWebVoiceStatus> {
		const voice = this.instantiationService.invokeFunction(a => a.get(IVoiceModelService));
		if (!(await voice.getActiveVoiceModel())) {
			return webVoiceResult({ text: '' }, false);
		}
		const result = await voice.transcribeAudio(new Blob([audio as Uint8Array<ArrayBuffer>], { type: mimeType }), { onProgress });
		return webVoiceResult(result, true);
	}

	/** UI-113: board, run and run state (created on first use). */
	private actions(): AnyAgentWebActions {
		this.details ??= this.instantiationService.createInstance(AnyAgentWebDetails);
		this.webActions ??= this.instantiationService.createInstance(AnyAgentWebActions, this.details);
		return this.webActions;
	}

	/** UI-214: the Quiz cards (created on first use). */
	private quiz(): AnyAgentWebQuiz {
		return this.webQuiz ??= this.instantiationService.createInstance(AnyAgentWebQuiz, this.actions());
	}

	/** CI-332: the files of the MP3 / MP4 Player cards (created on first use). */
	private media(): AnyAgentWebMedia {
		return this.webMedia ??= this.instantiationService.createInstance(AnyAgentWebMedia, this.actions());
	}

	/** UI-211: the runs of the AI Agent cards (created on first use). */
	private runLogs(): AnyAgentWebRunLogs {
		return this.webRunLogs ??= this.instantiationService.createInstance(AnyAgentWebRunLogs, this.actions());
	}

	private async handle(method: string, params: unknown): Promise<IAnyAgentWebResponse> {
		const plan = planAnyAgentWebRequest(method, params);
		switch (plan.kind) {
			case 'error':
				return { ok: false, error: plan.error };
			case 'tool': {
				if (!this.toolsService.getTool(plan.toolId)) {
					return { ok: false, error: 'AnyAgent on the computer cannot answer this yet. Try again in a moment.' };
				}
				const result = await this.toolsService.invokeTool({ callId: generateUuid(), toolId: plan.toolId, parameters: plan.parameters, context: undefined }, async t => Math.ceil(t.length / 4), CancellationToken.None);
				const text = result.content?.map(c => c.kind === 'text' ? c.value : '').join('\n') ?? '';
				if (result.toolResultError) {
					return { ok: false, error: typeof result.toolResultError === 'string' ? result.toolResultError : (text || 'The request failed.') };
				}
				const data = toolTextToResult(text);
				// UI-112: the workspaces in the Managed Workspaces panel's order (pinned first, like the panel; read only)
				let answer: unknown = method === 'getTree' ? treeResultForWeb(data)
					: method === 'listWorkspaces' ? workspacesResultForWeb(data, this.storageService.get(accountStorageKey(WORKSPACE_PINS_STORAGE_KEY, this.storageService), StorageScope.PROFILE))
						: data;
				// UI-111: what the website needs to draw the tree and the ticket page like this app (never fails the answer)
				try {
					this.details ??= this.instantiationService.createInstance(AnyAgentWebDetails);
					if (method === 'getTree') {
						await this.details.addTreeDetails(answer as Parameters<AnyAgentWebDetails['addTreeDetails']>[0]);
					} else if (method === 'getTicket' && answer && typeof answer === 'object' && !Array.isArray(answer) && typeof (answer as Record<string, unknown>).ticket_id === 'string') {
						const ticket = answer as Record<string, unknown>;
						answer = await (ticket.overview === true ? this.details.wholeTicket(ticket) : this.details.withNotChecked(ticket));
						await this.details.addTicketDetails(answer as Record<string, unknown>);
					}
				} catch {
					this.logService.warn(`[AnyAgentWeb] ${method}: could not add the page details`);
				}
				// UI-214: the answers of a quiz only come from quiz.get (after Submit)
				// CI-272: old AI Agent results in it, also inside the ticket JSON of the copy button
				const path = (answer as Record<string, unknown> | undefined)?.folder_path;
				const folder = typeof path === 'string' && path ? URI.file(path) : undefined;
				return { ok: true, result: stripQuizSecrets(await this.instantiationService.invokeFunction(a => a.get(IOldRunProtection)).answer(answer, undefined, folder), method === 'getHistory') };
			}
			case 'chatSend':
				return { ok: true, result: await this.commandService.executeCommand(AGENT_CENTRAL_WEB_CHAT_SEND_COMMAND_ID, { text: plan.text, session_id: plan.sessionId, ...(plan.attachments ? { attachments: plan.attachments } : {}), ...(plan.thinking ? { thinking: plan.thinking } : {}), ...(plan.memory ? { memory: plan.memory } : {}), ...(plan.settings ? { settings: plan.settings } : {}) }) };
			// UI-201: the chat's model list, and its model / workspace
			case 'chatModels':
				return { ok: true, result: await this.commandService.executeCommand(AGENT_CENTRAL_WEB_CHAT_MODELS_COMMAND_ID, { session_id: plan.sessionId }) };
			case 'chatSettings':
				return { ok: true, result: await this.commandService.executeCommand(AGENT_CENTRAL_WEB_CHAT_SETTINGS_COMMAND_ID, { session_id: plan.sessionId, settings: plan.settings }) };
			// UI-194: the PIN is passed to the check on this computer only (the request log line names the method only)
			// UI-209: or a request of an AI Agent card (a ticket's, or a workflow node's)
			case 'permissionWaiting':
				return { ok: true, result: await this.actions().permissionsWaiting() };
			case 'permissionAnswer':
				if (!hasKey(plan, { sessionId: true })) {
					return { ok: true, result: await this.actions().permissionAnswer(plan.workspaceId, plan.ticketId, plan.requestId, plan.action) };
				}
				return { ok: true, result: await this.commandService.executeCommand(AGENT_CENTRAL_WEB_PERMISSION_ANSWER_COMMAND_ID, { session_id: plan.sessionId, request_id: plan.requestId, action: plan.action }) };
			case 'permissionAccess':
				if (!hasKey(plan, { sessionId: true })) {
					return { ok: true, result: await this.actions().permissionAccess(plan.workspaceId, plan.ticketId, plan.target, plan.pin, plan.cancel === true) };
				}
				return { ok: true, result: await this.commandService.executeCommand(AGENT_CENTRAL_WEB_PERMISSION_ACCESS_COMMAND_ID, { session_id: plan.sessionId, target: plan.target, pin: plan.pin, cancel: plan.cancel }) };
			case 'permissionGrant':
				if (!hasKey(plan, { sessionId: true })) {
					return { ok: true, result: await this.actions().permissionGrant(plan.workspaceId, plan.ticketId, plan.target, plan.choice) };
				}
				return { ok: true, result: await this.commandService.executeCommand(AGENT_CENTRAL_WEB_PERMISSION_GRANT_COMMAND_ID, { session_id: plan.sessionId, target: plan.target, choice: plan.choice }) };
			// UI-198: a voice recording of the web chat (the audio is never logged, stored or sent to the AI)
			case 'voice': {
				const r = plan.request;
				return { ok: true, result: r.action === 'part' ? this.voiceUploads.part(r, b64 => decodeBase64(b64).buffer) : r.action === 'status' ? this.voiceUploads.status(r.uploadId) : this.voiceUploads.cancel(r.uploadId) };
			}
			case 'chatImage':
				return { ok: true, result: await this.commandService.executeCommand(AGENT_CENTRAL_WEB_CHAT_IMAGE_COMMAND_ID, { session_id: plan.sessionId, file: plan.file }) };
			case 'chatTryAgain':
				// UI-212: the last answer's question once more (its model could not be reached)
				return { ok: true, result: await this.commandService.executeCommand(AGENT_CENTRAL_WEB_CHAT_TRY_AGAIN_COMMAND_ID, { session_id: plan.sessionId, message_id: plan.messageId }) };
			case 'chatStop':
				// CI-223: the website's Stop of a running chat answer
				return { ok: true, result: await this.commandService.executeCommand(AGENT_CENTRAL_WEB_CHAT_STOP_COMMAND_ID, { session_id: plan.sessionId }) };
			case 'chatPoll':
				return { ok: true, result: await this.commandService.executeCommand(AGENT_CENTRAL_WEB_CHAT_POLL_COMMAND_ID, { session_id: plan.sessionId, after: plan.after }) };
			case 'chatList':
				return { ok: true, result: await this.commandService.executeCommand(AGENT_CENTRAL_WEB_CHAT_LIST_COMMAND_ID) };
			case 'chatOpen':
				return { ok: true, result: await this.commandService.executeCommand(AGENT_CENTRAL_WEB_CHAT_OPEN_COMMAND_ID, { session_id: plan.sessionId, before: plan.before, limit: plan.limit }) };
			case 'memoryList':
				return { ok: true, result: await this.commandService.executeCommand(AGENT_CENTRAL_WEB_MEMORY_LIST_COMMAND_ID, { session_id: plan.sessionId }) };
			case 'memoryDelete':
				return { ok: true, result: await this.commandService.executeCommand(AGENT_CENTRAL_WEB_MEMORY_DELETE_COMMAND_ID, { session_id: plan.sessionId, group: plan.group, name: plan.name }) };
			// CI-222: one chat's memory (checked by planAnyAgentWebRequest), and the folder browser of "Choose folder…"
			case 'memoryChat':
				return { ok: true, result: await this.commandService.executeCommand(AGENT_CENTRAL_WEB_MEMORY_CHAT_COMMAND_ID, { ...plan.args, session_id: plan.sessionId, action: plan.action, ...(plan.draftId ? { draft_id: plan.draftId } : {}) }) };
			case 'foldersList':
				return { ok: true, result: await this.commandService.executeCommand(AGENT_CENTRAL_WEB_FOLDERS_LIST_COMMAND_ID, { path: plan.path }) };
			case 'memoryUndo':
				return { ok: true, result: await this.commandService.executeCommand(AGENT_CENTRAL_WEB_MEMORY_UNDO_COMMAND_ID, { session_id: plan.sessionId, message_id: plan.messageId, index: plan.index }) };
			case 'board':
				return { ok: true, result: await this.actions().board(plan.workspaceId, plan.ticketId) };
			case 'run':
				return { ok: true, result: await this.actions().run(plan.workspaceId, plan.ticketId) };
			case 'runState':
				return { ok: true, result: await this.actions().runState(plan.workspaceId, plan.ticketId) };
			case 'workflow':
				return { ok: true, result: stripQuizSecrets(await this.actions().workflow(plan.workspaceId, plan.ticketId)) };
			case 'workflowNode':
				return { ok: true, result: stripQuizSecrets(await this.runLogs().markNode(plan.workspaceId, plan.ticketId, plan.nodeId, await this.actions().workflowNode(plan.workspaceId, plan.ticketId, plan.nodeId))) };
			case 'scheduleGet':
				return { ok: true, result: await this.actions().scheduleGet(plan.workspaceId, plan.ticketId) };
			case 'scheduleSet':
				return { ok: true, result: await this.actions().scheduleSet(plan.workspaceId, plan.ticketId, plan.cardId, plan.config) };
			case 'ttsTemplateAudio':
				return { ok: true, result: await this.actions().ttsTemplateAudio(plan.workspaceId, plan.ticketId, plan.cardId, plan.offset) };
			case 'ttsAudio':
				return { ok: true, result: await this.actions().ttsAudio(plan.workspaceId, plan.ticketId, plan.audio, plan.offset) };
			case 'runCard':
				return { ok: true, result: await this.actions().runCard(plan.workspaceId, plan.ticketId, plan.cardId, plan.continueRun) };
			case 'stopRun':
				return { ok: true, result: await this.actions().stopRun(plan.workspaceId, plan.ticketId, plan.cardId) };
			case 'resumeWorkflow':
				return { ok: true, result: await this.actions().resumeWorkflow(plan.workspaceId, plan.ticketId) };
			case 'agentSteps':
				return { ok: true, result: hasKey(plan.of, { cardId: true }) ? stripQuizSecrets(await this.instantiationService.invokeFunction(a => a.get(IOldRunProtection)).answer(await this.actions().agentSteps(plan.of.workspaceId, plan.of.ticketId, plan.of.cardId, plan.request))) : await this.commandService.executeCommand(AGENT_CENTRAL_WEB_CHAT_STEPS_COMMAND_ID, { session_id: plan.of.sessionId, message_id: plan.of.messageId, request: plan.request }) };
			case 'agentGraph':
				return { ok: true, result: stripQuizSecrets(await this.instantiationService.invokeFunction(a => a.get(IOldRunProtection)).answer(await this.actions().agentGraph(plan.of.workspaceId, plan.of.ticketId, plan.of.cardId, plan.request))) };
			case 'agentRuns':
				return { ok: true, result: await this.runLogs().list(plan.of) };
			case 'agentRunLog':
				return { ok: true, result: await this.runLogs().read(plan.of, plan.request) };
			case 'quiz':
				return { ok: true, result: await this.quiz().handle(plan.request) };
			case 'media':
				return { ok: true, result: await this.media().handle(plan.request) };
			case 'answerDecision':
				return { ok: true, result: await this.actions().answerDecision(plan.workspaceId, plan.ticketId, plan.decisionId, plan.buttonId, plan.stop) };
		}
	}
}

registerSingleton(IAnyAgentWebWindowService, AnyAgentWebWindowService, InstantiationType.Delayed);

/** Starts the window's AnyAgent Web side (status bar item, connect at startup). */
class AnyAgentWebContribution implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.anyagentWeb';

	constructor(@IAnyAgentWebWindowService _service: IAnyAgentWebWindowService) { }
}

registerWorkbenchContribution2(AnyAgentWebContribution.ID, AnyAgentWebContribution, WorkbenchPhase.Eventually);

// ---------------------------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------------------------

registerAction2(class ConnectAnyAgentWebAction extends Action2 {
	constructor() {
		super({ id: CONNECT_COMMAND_ID, title: localize2('anyagentWeb.connect', "Connect This Computer"), category, f1: true });
	}

	run(accessor: ServicesAccessor): Promise<void> {
		return accessor.get(IAnyAgentWebWindowService).connect();
	}
});

registerAction2(class DisconnectAnyAgentWebAction extends Action2 {
	constructor() {
		super({ id: DISCONNECT_COMMAND_ID, title: localize2('anyagentWeb.disconnect', "Disconnect This Computer"), category, f1: true });
	}

	run(accessor: ServicesAccessor): Promise<void> {
		return accessor.get(IAnyAgentWebWindowService).disconnect();
	}
});

registerAction2(class ShowAnyAgentWebStatusAction extends Action2 {
	constructor() {
		super({ id: SHOW_STATUS_COMMAND_ID, title: localize2('anyagentWeb.showStatus', "Show Connection Status"), category, f1: true });
	}

	run(accessor: ServicesAccessor): Promise<void> {
		return accessor.get(IAnyAgentWebWindowService).showStatus();
	}
});

registerAction2(class AnyAgentWebMenuAction extends Action2 {
	constructor() {
		super({ id: MENU_COMMAND_ID, title: localize2('anyagentWeb.menu', "Status Bar Menu"), category, f1: false });
	}

	run(accessor: ServicesAccessor): Promise<void> {
		return accessor.get(IAnyAgentWebWindowService).showMenu();
	}
});
