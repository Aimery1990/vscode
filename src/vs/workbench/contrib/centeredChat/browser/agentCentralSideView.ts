/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, append } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { registerIcon } from '../../../../platform/theme/common/iconRegistry.js';
import { IViewPaneOptions, ViewPane } from '../../../browser/parts/views/viewPane.js';
import { ViewPaneContainer } from '../../../browser/parts/views/viewPaneContainer.js';
import { Extensions as ViewExtensions, IViewContainersRegistry, IViewDescriptor, IViewDescriptorService, IViewsRegistry, ViewContainer, ViewContainerLocation } from '../../../common/views.js';
import { IViewsService } from '../../../services/views/common/viewsService.js';
import { CenteredChatWidget, ICenteredChatOpenContext } from './centeredChatWidget.js';

/**
 * CI-147 (ANYAG-0637): Agent Central as a view of the secondary side bar ("AnyAgent", a tab next to CHAT). It is the
 * same Agent Central as the centered window (the same conversations and history, step limit and tools), docked:
 * above its input it shows the current tab (ticket and view) and the selection in it, which go with each message.
 * The canvas "Build with AI" button and the ticket page's AI buttons open it with their ticket.
 */

export const AGENT_CENTRAL_SIDE_CONTAINER_ID = 'workbench.view.anyagent.agentCentral';
export const AGENT_CENTRAL_SIDE_VIEW_ID = 'workbench.view.anyagent.agentCentral.chat';
export const OPEN_AGENT_CENTRAL_SIDE_COMMAND_ID = 'anyagent.agentCentral.openInSideBar';

const agentCentralSideIcon = registerIcon('anyagent-agent-central-side-icon', Codicon.sparkleFilled, localize('agentCentralSideIcon', 'View icon of Agent Central in the side bar.'));

export class AgentCentralSideViewPane extends ViewPane {
	private _widget: CenteredChatWidget | undefined;
	private _host: HTMLElement | undefined;
	private _laidOutHeight = 0;

	constructor(
		options: IViewPaneOptions,
		@IKeybindingService keybindingService: IKeybindingService,
		@IContextMenuService contextMenuService: IContextMenuService,
		@IConfigurationService configurationService: IConfigurationService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IViewDescriptorService viewDescriptorService: IViewDescriptorService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IOpenerService openerService: IOpenerService,
		@IThemeService themeService: IThemeService,
		@IHoverService hoverService: IHoverService
	) {
		super(options, keybindingService, contextMenuService, configurationService, contextKeyService, viewDescriptorService, instantiationService, openerService, themeService, hoverService);
	}

	protected override renderBody(container: HTMLElement): void {
		super.renderBody(container);
		const host = append(container, $('.agent-central-side-host'));
		host.style.height = '100%';
		host.style.width = '100%';
		host.style.display = 'flex';
		host.style.flexDirection = 'column';
		const widget = this._register(this.instantiationService.createInstance(CenteredChatWidget));
		widget.attachDocked(host);
		widget.show();
		this._widget = widget;
		this._host = host;
		// UI-131: the view was hidden (another tab of the side bar, the side bar closed): it keeps its chat, and shows
		// where it was or the latest message (a hidden view loses its scroll position)
		this._register(this.onDidChangeBodyVisibility(visible => {
			if (visible) {
				this._widget?.revealLatest();
			} else {
				// CI-339: nobody sees any more that the microphone is on
				this._widget?.endTalk();
			}
		}));
	}

	protected override layoutBody(height: number, width: number): void {
		super.layoutBody(height, width);
		if (this._host) {
			this._host.style.height = `${height}px`;
		}
		// UI-131: first laid out with a height (it was made while hidden): show the latest message
		if (height > 0 && this._laidOutHeight <= 0) {
			this._widget?.revealLatest();
		}
		this._laidOutHeight = height;
	}

	/** Opens it with a ticket / field context (Build with AI, a ticket's AI button). */
	open(context: ICenteredChatOpenContext | undefined): void {
		if (!this._widget) {
			return;
		}
		if (context?.ticketId || context?.entityUri) {
			this._widget.restoreFocusTab();
		}
		if (context && !context.field) {
			// a ticket only (Build with AI): the current tab chip names it; no field box, the input gets the focus
			this._widget.clearPrefilledContextTag();
			this._widget.show(context.prompt ? { prompt: context.prompt } : undefined);
			return;
		}
		this._widget.show(context);
	}

	override dispose(): void {
		this._widget?.hide();
		super.dispose();
	}
}

const container: ViewContainer = Registry.as<IViewContainersRegistry>(ViewExtensions.ViewContainersRegistry).registerViewContainer({
	id: AGENT_CENTRAL_SIDE_CONTAINER_ID,
	title: localize2('agentCentralSide.container', "AnyAgent"),
	icon: agentCentralSideIcon,
	ctorDescriptor: new SyncDescriptor(ViewPaneContainer, [AGENT_CENTRAL_SIDE_CONTAINER_ID, { mergeViewWithContainerWhenSingleView: true }]),
	storageId: AGENT_CENTRAL_SIDE_CONTAINER_ID,
	order: 2
}, ViewContainerLocation.AuxiliaryBar, { doNotRegisterOpenCommand: true });

const viewDescriptor: IViewDescriptor = {
	id: AGENT_CENTRAL_SIDE_VIEW_ID,
	name: localize2('agentCentralSide.view', "Agent Central"),
	containerIcon: agentCentralSideIcon,
	ctorDescriptor: new SyncDescriptor(AgentCentralSideViewPane),
	canToggleVisibility: false,
	canMoveView: true
};
Registry.as<IViewsRegistry>(ViewExtensions.ViewsRegistry).registerViews([viewDescriptor], container);

/** Opens Agent Central in the side bar (optionally on a ticket / field, like the centered window's context). */
export async function openAgentCentralSideView(viewsService: IViewsService, context?: ICenteredChatOpenContext): Promise<void> {
	const pane = await viewsService.openView<AgentCentralSideViewPane>(AGENT_CENTRAL_SIDE_VIEW_ID, true);
	pane?.open(context);
}

registerAction2(class OpenAgentCentralSideAction extends Action2 {
	constructor() {
		super({
			id: OPEN_AGENT_CENTRAL_SIDE_COMMAND_ID,
			title: localize2('agentCentralSide.open', "Open Agent Central in the Side Bar"),
			icon: agentCentralSideIcon,
			f1: true
		});
	}

	async run(accessor: ServicesAccessor, context?: ICenteredChatOpenContext): Promise<void> {
		await openAgentCentralSideView(accessor.get(IViewsService), context);
	}
});
