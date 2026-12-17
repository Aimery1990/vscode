/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

// UI-141: VS Code's built-in AI chat is hidden; the secondary side bar shows Agent Central.
// The one switch is the setting `anyagent.builtInChat.enabled` (default off). The chat code and
// its services stay; only its UI (view, title-bar button, status-bar entry, commands) is hidden.

import { localize } from '../../../../nls.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { ANYAGENT_BUILTIN_CHAT_ENABLED_SETTING, isAnyAgentBuiltInChatAvailable } from '../../../services/chat/common/chatEntitlementService.js';
import { IWorkbenchLayoutService, Parts } from '../../../services/layout/browser/layoutService.js';
import { IPaneCompositePartService } from '../../../services/panecomposite/browser/panecomposite.js';
import { IViewDescriptorService, ViewContainerLocation } from '../../../common/views.js';
import { AGENT_CENTRAL_SIDE_CONTAINER_ID } from './agentCentralSideView.js';

/** The built-in chat's view container (`ChatViewContainerId` in contrib/chat/browser/chat.ts). */
export const BUILTIN_CHAT_VIEW_CONTAINER_ID = 'workbench.panel.chat';

/** Where the workbench remembers the secondary side bar's active container (`AuxiliaryBarPart.activeViewSettingsKey`). */
export const AUXILIARY_BAR_ACTIVE_CONTAINER_STORAGE_KEY = 'workbench.auxiliarybar.activepanelid';

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	id: 'anyagentBuiltInChat',
	title: localize('anyagentBuiltInChat.title', "AnyAgent Built-in Chat"),
	type: 'object',
	properties: {
		[ANYAGENT_BUILTIN_CHAT_ENABLED_SETTING]: {
			type: 'boolean',
			default: false,
			scope: ConfigurationScope.APPLICATION,
			// CI-183: an app without the built-in Copilot extension has no built-in Chat to show: the setting is not offered
			included: isAnyAgentBuiltInChatAvailable(),
			description: localize('anyagentBuiltInChat.enabled', "Show the editor's built-in Chat (Chat view, title bar chat button, status bar entry and Chat commands). Off by default: AnyAgent's own chat is Agent Central.")
		}
	}
});

/** True when a remembered secondary-side-bar container should be replaced by Agent Central. */
export function shouldReplaceRememberedAuxiliaryContainer(rememberedId: string | undefined, builtInChatEnabled: boolean): boolean {
	return !builtInChatEnabled && rememberedId === BUILTIN_CHAT_VIEW_CONTAINER_ID;
}

/**
 * Existing users whose layout remembers the built-in Chat as the secondary side bar's container
 * get Agent Central instead of an empty side bar: now (if the side bar is shown with the chat
 * container or nothing in it) and on later starts (the remembered id is rewritten).
 */
class BuiltInChatSwitchContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.anyagent.builtInChatSwitch';

	constructor(
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IStorageService private readonly storageService: IStorageService,
		@IWorkbenchLayoutService private readonly layoutService: IWorkbenchLayoutService,
		@IPaneCompositePartService private readonly paneCompositeService: IPaneCompositePartService,
		@IViewDescriptorService private readonly viewDescriptorService: IViewDescriptorService,
	) {
		super();
		this.rewriteRememberedContainer();
		this.showAgentCentralIfSideBarIsEmpty();
		this._register(this.paneCompositeService.onDidPaneCompositeOpen(e => {
			if (e.viewContainerLocation === ViewContainerLocation.AuxiliaryBar && e.composite.getId() === BUILTIN_CHAT_VIEW_CONTAINER_ID && !this.isBuiltInChatEnabled()) {
				this.paneCompositeService.openPaneComposite(AGENT_CENTRAL_SIDE_CONTAINER_ID, ViewContainerLocation.AuxiliaryBar);
			}
		}));
	}

	private isBuiltInChatEnabled(): boolean {
		return isAnyAgentBuiltInChatAvailable() && this.configurationService.getValue<boolean>(ANYAGENT_BUILTIN_CHAT_ENABLED_SETTING) === true;
	}

	private rewriteRememberedContainer(): void {
		const remembered = this.storageService.get(AUXILIARY_BAR_ACTIVE_CONTAINER_STORAGE_KEY, StorageScope.WORKSPACE);
		if (shouldReplaceRememberedAuxiliaryContainer(remembered, this.isBuiltInChatEnabled())) {
			this.storageService.store(AUXILIARY_BAR_ACTIVE_CONTAINER_STORAGE_KEY, AGENT_CENTRAL_SIDE_CONTAINER_ID, StorageScope.WORKSPACE, StorageTarget.MACHINE);
		}
	}

	private showAgentCentralIfSideBarIsEmpty(): void {
		if (this.isBuiltInChatEnabled() || !this.layoutService.isVisible(Parts.AUXILIARYBAR_PART)) {
			return;
		}
		const active = this.paneCompositeService.getActivePaneComposite(ViewContainerLocation.AuxiliaryBar);
		const activeId = active?.getId();
		const activeHasViews = !!activeId && activeId !== BUILTIN_CHAT_VIEW_CONTAINER_ID && this.containerHasViews(activeId);
		if (!activeHasViews) {
			this.paneCompositeService.openPaneComposite(AGENT_CENTRAL_SIDE_CONTAINER_ID, ViewContainerLocation.AuxiliaryBar);
		}
	}

	private containerHasViews(id: string): boolean {
		const container = this.viewDescriptorService.getViewContainerById(id);
		return !!container && this.viewDescriptorService.getViewContainerModel(container).activeViewDescriptors.length > 0;
	}
}

registerWorkbenchContribution2(BuiltInChatSwitchContribution.ID, BuiltInChatSwitchContribution, WorkbenchPhase.AfterRestored);
