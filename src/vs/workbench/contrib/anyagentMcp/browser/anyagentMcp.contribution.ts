/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { localize, localize2 } from '../../../../nls.js';
import { MCP_LINK_AUTHORITY, parseMcpLink } from '../../../../platform/anyagentMcp/common/anyagentMcpLink.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService, Severity } from '../../../../platform/notification/common/notification.js';
import { IURLHandler, IURLService } from '../../../../platform/url/common/url.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { AccountManagementDialog } from '../../accountManagement/browser/accountManagementDialog.js';
import { IAnyAgentMcpResult, IAnyAgentMcpService, OPEN_MCP_SETTINGS_COMMAND } from '../common/anyagentMcpService.js';
import { AnyAgentMcpService } from './anyagentMcpServiceImpl.js';

registerSingleton(IAnyAgentMcpService, AnyAgentMcpService, InstantiationType.Delayed);

registerAction2(class OpenMcpSettingsAction extends Action2 {
	constructor() {
		super({
			id: OPEN_MCP_SETTINGS_COMMAND,
			title: localize2('openMcpSettings', "Open MCP Servers Settings"),
			category: localize2('accounts', "Accounts"),
			f1: true
		});
	}

	override run(accessor: ServicesAccessor): void {
		accessor.get(IInstantiationService).createInstance(AccountManagementDialog).show('McpServers');
	}
});

/**
 * CI-310: `anyagent mcp login|logout|enable|disable <name>` in a terminal reaches the running app as a link. Any web
 * page can open such a link too, so it can only name a server that is already saved, and nothing happens before the
 * user agrees here in the app.
 */
class AnyAgentMcpLinkHandler extends Disposable implements IWorkbenchContribution, IURLHandler {
	static readonly ID = 'workbench.contrib.anyagentMcpLinks';

	constructor(
		@IURLService urlService: IURLService,
		@IAnyAgentMcpService private readonly _mcp: IAnyAgentMcpService,
		@IDialogService private readonly _dialogs: IDialogService,
		@INotificationService private readonly _notifications: INotificationService,
	) {
		super();
		this._register(urlService.registerHandler(this));
	}

	async handleURL(uri: URI): Promise<boolean> {
		if (uri.authority !== MCP_LINK_AUTHORITY) {
			return false;
		}
		const link = parseMcpLink(uri);
		if (!link) {
			return true; // ours, but not something we do
		}
		const server = this._mcp.get(link.name);
		if (!server) {
			await this._dialogs.info(localize('anyagentMcp.linkUnknown', "There is no MCP server named \"{0}\".", link.name));
			return true;
		}
		const { message, button, run } = this._question(link.action, server.id, server.name);
		const { confirmed } = await this._dialogs.confirm({
			message,
			detail: localize('anyagentMcp.linkDetail', "A terminal command or a link asked for this. Continue only if it was you.\n\n{0}", server.target),
			primaryButton: button,
		});
		if (confirmed) {
			const result = await run();
			this._notifications.notify({
				severity: result.ok ? Severity.Info : Severity.Warning,
				message: result.message + (result.originalError ? ` ${localize('anyagentMcp.linkOriginalError', "Original error: {0}", result.originalError)}` : ''),
			});
		}
		return true;
	}

	private _question(action: NonNullable<ReturnType<typeof parseMcpLink>>['action'], id: string, name: string): { message: string; button: string; run: () => Promise<IAnyAgentMcpResult> } {
		switch (action) {
			case 'login': return { message: localize('anyagentMcp.askLogin', "Sign in to the MCP server \"{0}\"?", name), button: localize('anyagentMcp.signIn', "Sign in"), run: () => this._mcp.signIn(id) };
			case 'logout': return { message: localize('anyagentMcp.askLogout', "Sign out of the MCP server \"{0}\"?", name), button: localize('anyagentMcp.signOut', "Sign out"), run: () => this._mcp.signOut(id) };
			case 'enable': return { message: localize('anyagentMcp.askEnable', "Turn on the MCP server \"{0}\"?", name), button: localize('anyagentMcp.turnOn', "Turn on"), run: () => this._mcp.start(id) };
			case 'disable': return { message: localize('anyagentMcp.askDisable', "Turn off the MCP server \"{0}\"?", name), button: localize('anyagentMcp.turnOff', "Turn off"), run: () => this._mcp.disable(id) };
		}
	}
}

registerWorkbenchContribution2(AnyAgentMcpLinkHandler.ID, AnyAgentMcpLinkHandler, WorkbenchPhase.AfterRestored);
