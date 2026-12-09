/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Disposable, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import {
	ANYAGENT_WEB_CHANNEL, DEFAULT_ANYAGENT_WEB_SERVER_URL, IAnyAgentWebRequest, IAnyAgentWebResponse, IAnyAgentWebService, IAnyAgentWebStatus, normalizePairingCode,
	parseAnyAgentWebServerUrl
} from '../../../../platform/anyagentWeb/common/anyagentWeb.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { registerMainProcessRemoteService } from '../../../../platform/ipc/electron-browser/services.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INativeHostService } from '../../../../platform/native/common/native.js';
import { INotificationService, Severity } from '../../../../platform/notification/common/notification.js';
import { IProductService } from '../../../../platform/product/common/productService.js';
import { IProgressService, ProgressLocation } from '../../../../platform/progress/common/progress.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { ISecretStorageService } from '../../../../platform/secrets/common/secrets.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IStatusbarEntryAccessor, IStatusbarService, StatusbarAlignment } from '../../../services/statusbar/browser/statusbar.js';
import { AGENT_CENTRAL_WEB_CHAT_POLL_COMMAND_ID, AGENT_CENTRAL_WEB_CHAT_SEND_COMMAND_ID } from '../../centeredChat/common/agentCentralWebChat.js';
import { ILanguageModelToolsService } from '../../chat/common/tools/languageModelToolsService.js';
import { planAnyAgentWebRequest, toolTextToResult, treeResultForWeb } from '../common/anyagentWebRequests.js';

registerMainProcessRemoteService(IAnyAgentWebService, ANYAGENT_WEB_CHANNEL);

/** The device token lives only in the app's secret storage. */
const TOKEN_SECRET_KEY = 'anyagentWeb.deviceToken';
const SERVER_URL_KEY = 'anyagentWeb.serverUrl';
const DEVICE_NAME_KEY = 'anyagentWeb.deviceName';

const CONNECT_COMMAND_ID = 'workbench.action.anyagentWeb.connect';
const DISCONNECT_COMMAND_ID = 'workbench.action.anyagentWeb.disconnect';
const SHOW_STATUS_COMMAND_ID = 'workbench.action.anyagentWeb.showStatus';
const STATUS_ENTRY_ID = 'status.anyagentWeb';

const category = localize2('anyagentWebCategory', "AnyAgent Web");

function hostOf(serverUrl: string | undefined): string {
	if (!serverUrl) {
		return '';
	}
	const address = parseAnyAgentWebServerUrl(serverUrl);
	return !address.ok ? serverUrl : address.host;
}

/**
 * ANYAG-0573 (UI-108): this window's side of AnyAgent Web. Connects at startup when the computer is paired, shows the
 * status bar item, and answers the website's requests that the main-process connection hands to this window: only the
 * read tools and Agent Central chat (see planAnyAgentWebRequest).
 */
class AnyAgentWebContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.anyagentWeb';

	private readonly statusEntry = this._register(new MutableDisposable<IStatusbarEntryAccessor>());
	private status: IAnyAgentWebStatus = { state: 'off' };
	private paired = false;

	constructor(
		@IAnyAgentWebService private readonly webService: IAnyAgentWebService,
		@INativeHostService private readonly nativeHostService: INativeHostService,
		@ISecretStorageService private readonly secretStorageService: ISecretStorageService,
		@IStorageService private readonly storageService: IStorageService,
		@IProductService private readonly productService: IProductService,
		@IStatusbarService private readonly statusbarService: IStatusbarService,
		@ILanguageModelToolsService private readonly toolsService: ILanguageModelToolsService,
		@ICommandService private readonly commandService: ICommandService,
		@ILogService private readonly logService: ILogService
	) {
		super();
		this._register(this.webService.onDidChangeStatus(status => {
			this.status = status;
			this.updateStatusEntry();
		}));
		this._register(this.webService.onRequest(request => {
			if (request.windowId === this.nativeHostService.windowId) {
				this.answer(request);
			}
		}));
		this._register(this.secretStorageService.onDidChangeSecret(key => {
			if (key === TOKEN_SECRET_KEY) {
				this.refreshPaired();
			}
		}));
		this.start();
	}

	private async start(): Promise<void> {
		this.status = await this.webService.getStatus();
		const token = await this.secretStorageService.get(TOKEN_SECRET_KEY);
		this.paired = !!token;
		this.updateStatusEntry();
		if (token) {
			this.status = await this.webService.connect(this.nativeHostService.windowId, {
				serverUrl: this.storageService.get(SERVER_URL_KEY, StorageScope.APPLICATION, DEFAULT_ANYAGENT_WEB_SERVER_URL),
				deviceToken: token,
				deviceName: this.storageService.get(DEVICE_NAME_KEY, StorageScope.APPLICATION, '') || await this.webService.getDefaultDeviceName(),
				appVersion: this.productService.version
			});
			this.updateStatusEntry();
		}
	}

	private async refreshPaired(): Promise<void> {
		this.paired = !!(await this.secretStorageService.get(TOKEN_SECRET_KEY));
		this.updateStatusEntry();
	}

	private updateStatusEntry(): void {
		if (!this.paired) {
			this.statusEntry.clear();
			return;
		}
		const host = hostOf(this.status.serverUrl);
		let text: string;
		let tooltip: string;
		switch (this.status.state) {
			case 'connected':
				text = localize('anyagentWeb.status.connected', "Web: Connected");
				tooltip = localize('anyagentWeb.status.connectedTip', "AnyAgent Web: this computer is connected to {0}. Click for details.", host);
				break;
			case 'unpaired':
				text = localize('anyagentWeb.status.unpaired', "Web: Not paired");
				tooltip = localize('anyagentWeb.status.unpairedTip', "AnyAgent Web: the website does not know this computer any more. Click for details.");
				break;
			default:
				text = localize('anyagentWeb.status.offline', "Web: Offline");
				tooltip = this.status.state === 'connecting'
					? localize('anyagentWeb.status.connectingTip', "AnyAgent Web: connecting to {0}...", host)
					: localize('anyagentWeb.status.offlineTip', "AnyAgent Web: not connected. Click for details.");
				break;
		}
		const entry = { name: localize('anyagentWeb.status.name', "AnyAgent Web"), text: `$(globe) ${text}`, ariaLabel: text, tooltip, command: SHOW_STATUS_COMMAND_ID };
		if (this.statusEntry.value) {
			this.statusEntry.value.update(entry);
		} else {
			this.statusEntry.value = this.statusbarService.addEntry(entry, STATUS_ENTRY_ID, StatusbarAlignment.RIGHT, 100);
		}
	}

	private async answer(request: IAnyAgentWebRequest): Promise<void> {
		let response: IAnyAgentWebResponse;
		try {
			response = await this.handle(request.method, request.params);
		} catch (err) {
			response = { ok: false, error: err instanceof Error ? err.message : String(err) };
		}
		// only the method and the outcome are logged (never parameters or results)
		this.logService.info(`[AnyAgentWeb] ${request.method}: ${response.ok ? 'answered' : 'refused or failed'}`);
		await this.webService.respond(request.id, response);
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
				return { ok: true, result: method === 'getTree' ? treeResultForWeb(data) : data };
			}
			case 'chatSend':
				return { ok: true, result: await this.commandService.executeCommand(AGENT_CENTRAL_WEB_CHAT_SEND_COMMAND_ID, { text: plan.text, session_id: plan.sessionId }) };
			case 'chatPoll':
				return { ok: true, result: await this.commandService.executeCommand(AGENT_CENTRAL_WEB_CHAT_POLL_COMMAND_ID, { session_id: plan.sessionId, after: plan.after }) };
		}
	}
}

registerWorkbenchContribution2(AnyAgentWebContribution.ID, AnyAgentWebContribution, WorkbenchPhase.Eventually);

// ---------------------------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------------------------

registerAction2(class ConnectAnyAgentWebAction extends Action2 {
	constructor() {
		super({ id: CONNECT_COMMAND_ID, title: localize2('anyagentWeb.connect', "Connect This Computer"), category, f1: true });
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const quickInputService = accessor.get(IQuickInputService);
		const webService = accessor.get(IAnyAgentWebService);
		const storageService = accessor.get(IStorageService);
		const secretStorageService = accessor.get(ISecretStorageService);
		const notificationService = accessor.get(INotificationService);
		const progressService = accessor.get(IProgressService);
		const nativeHostService = accessor.get(INativeHostService);
		const productService = accessor.get(IProductService);

		const serverInput = await quickInputService.input({
			title: localize('anyagentWeb.connect.serverTitle', "Connect This Computer to AnyAgent Web (1/3)"),
			prompt: localize('anyagentWeb.connect.serverPrompt', "The address of the AnyAgent Web website"),
			value: storageService.get(SERVER_URL_KEY, StorageScope.APPLICATION, DEFAULT_ANYAGENT_WEB_SERVER_URL),
			ignoreFocusLost: true,
			validateInput: async value => {
				const address = parseAnyAgentWebServerUrl(value);
				return !address.ok ? address.error : undefined;
			}
		});
		if (serverInput === undefined) {
			return;
		}
		const address = parseAnyAgentWebServerUrl(serverInput);
		if (!address.ok) {
			return;
		}
		const codeInput = await quickInputService.input({
			title: localize('anyagentWeb.connect.codeTitle', "Connect This Computer to AnyAgent Web (2/3)"),
			prompt: localize('anyagentWeb.connect.codePrompt', "The 8-character pairing code shown on the website (Connect a computer)"),
			placeHolder: 'ABCD1234',
			ignoreFocusLost: true,
			validateInput: async value => normalizePairingCode(value) ? undefined : localize('anyagentWeb.connect.codeInvalid', "The pairing code has 8 letters or digits.")
		});
		if (codeInput === undefined) {
			return;
		}
		const nameInput = await quickInputService.input({
			title: localize('anyagentWeb.connect.nameTitle', "Connect This Computer to AnyAgent Web (3/3)"),
			prompt: localize('anyagentWeb.connect.namePrompt', "The name the website shows for this computer"),
			value: storageService.get(DEVICE_NAME_KEY, StorageScope.APPLICATION, '') || await webService.getDefaultDeviceName(),
			ignoreFocusLost: true,
			validateInput: async value => value.trim() ? undefined : localize('anyagentWeb.connect.nameEmpty', "Type a name for this computer.")
		});
		if (nameInput === undefined) {
			return;
		}
		const deviceName = nameInput.trim();
		const result = await progressService.withProgress(
			{ location: ProgressLocation.Notification, title: localize('anyagentWeb.connect.pairing', "Pairing this computer with {0}...", address.host) },
			() => webService.pair(address.serverUrl, codeInput, deviceName)
		);
		if (!result.ok || !result.deviceToken) {
			notificationService.error(localize('anyagentWeb.connect.failed', "AnyAgent Web: this computer was not connected. {0}", result.error || ''));
			return;
		}
		storageService.store(SERVER_URL_KEY, address.serverUrl, StorageScope.APPLICATION, StorageTarget.MACHINE);
		storageService.store(DEVICE_NAME_KEY, deviceName, StorageScope.APPLICATION, StorageTarget.MACHINE);
		await secretStorageService.set(TOKEN_SECRET_KEY, result.deviceToken);
		await webService.connect(nativeHostService.windowId, { serverUrl: address.serverUrl, deviceToken: result.deviceToken, deviceName, appVersion: productService.version });
		notificationService.info(localize('anyagentWeb.connect.done', "AnyAgent Web: this computer is paired with {0} as \"{1}\". You can now open the website on your phone.", address.host, deviceName));
	}
});

registerAction2(class DisconnectAnyAgentWebAction extends Action2 {
	constructor() {
		super({ id: DISCONNECT_COMMAND_ID, title: localize2('anyagentWeb.disconnect', "Disconnect This Computer"), category, f1: true });
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const webService = accessor.get(IAnyAgentWebService);
		const secretStorageService = accessor.get(ISecretStorageService);
		const notificationService = accessor.get(INotificationService);
		await webService.disconnect();
		await secretStorageService.delete(TOKEN_SECRET_KEY);
		notificationService.info(localize('anyagentWeb.disconnect.done', "AnyAgent Web: this computer is disconnected and its device token is forgotten. To connect again, use a new pairing code from the website."));
	}
});

registerAction2(class ShowAnyAgentWebStatusAction extends Action2 {
	constructor() {
		super({ id: SHOW_STATUS_COMMAND_ID, title: localize2('anyagentWeb.showStatus', "Show Connection Status"), category, f1: true });
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const webService = accessor.get(IAnyAgentWebService);
		const secretStorageService = accessor.get(ISecretStorageService);
		const notificationService = accessor.get(INotificationService);
		const commandService = accessor.get(ICommandService);
		const status = await webService.getStatus();
		const paired = !!(await secretStorageService.get(TOKEN_SECRET_KEY));
		const host = hostOf(status.serverUrl);
		const name = status.deviceName || '';
		let message: string;
		if (!paired) {
			message = localize('anyagentWeb.statusMsg.none', "AnyAgent Web: this computer is not connected. Use \"AnyAgent Web: Connect This Computer\" with a pairing code from the website.");
		} else if (status.state === 'connected') {
			message = localize('anyagentWeb.statusMsg.connected', "AnyAgent Web: connected to {0} as \"{1}\". The website can read your workspaces and tickets and chat with Agent Central; it cannot change anything.", host, name);
		} else if (status.state === 'unpaired') {
			message = localize('anyagentWeb.statusMsg.unpaired', "AnyAgent Web: {0} does not know this computer any more (it was removed on the website). Connect it again with a new pairing code.", host);
		} else if (status.state === 'connecting') {
			message = localize('anyagentWeb.statusMsg.connecting', "AnyAgent Web: connecting to {0}...", host);
		} else {
			const wait = status.nextRetryAt ? Math.max(1, Math.round((status.nextRetryAt - Date.now()) / 1000)) : undefined;
			message = wait !== undefined
				? localize('anyagentWeb.statusMsg.offlineRetry', "AnyAgent Web: offline. {0} Trying again in {1} s.", status.message || '', wait)
				: localize('anyagentWeb.statusMsg.offline', "AnyAgent Web: offline. {0}", status.message || '');
		}
		const choices = paired
			? [{ label: localize('anyagentWeb.statusMsg.disconnect', "Disconnect"), run: () => commandService.executeCommand(DISCONNECT_COMMAND_ID) }]
			: [{ label: localize('anyagentWeb.statusMsg.connect', "Connect This Computer"), run: () => commandService.executeCommand(CONNECT_COMMAND_ID) }];
		if (status.state === 'unpaired') {
			choices.unshift({ label: localize('anyagentWeb.statusMsg.reconnect', "Connect Again"), run: () => commandService.executeCommand(CONNECT_COMMAND_ID) });
		}
		notificationService.prompt(Severity.Info, message, choices);
	}
});
