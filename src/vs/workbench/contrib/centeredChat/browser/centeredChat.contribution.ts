/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { URI } from '../../../../base/common/uri.js';
import { KeyMod, KeyCode } from '../../../../base/common/keyCodes.js';
import { KeybindingWeight } from '../../../../platform/keybinding/common/keybindingsRegistry.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { registerIcon } from '../../../../platform/theme/common/iconRegistry.js';
import { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { CenteredChatWidget, ICenteredChatOpenContext } from './centeredChatWidget.js';
import './agentCentralToolsDev.contribution.js';
import './agentFocusService.js';
import { AGENT_CENTRAL_SIDE_VIEW_ID, openAgentCentralSideView } from './agentCentralSideView.js';
import './builtInChatSwitch.js';
import './agentMemoryService.js';
import './agentMemoryTools.js';
import './agentChatHistorySearchTool.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IWorkbenchEnvironmentService } from '../../../services/environment/common/environmentService.js';
import { BaseActionViewItem, IBaseActionViewItemOptions } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { getDefaultHoverDelegate } from '../../../../base/browser/ui/hover/hoverDelegateFactory.js';
import { IAction } from '../../../../base/common/actions.js';
import { $, append } from '../../../../base/browser/dom.js';
import { IActionViewItemService } from '../../../../platform/actions/browser/actionViewItemService.js';
import { IViewsService } from '../../../services/views/common/viewsService.js';
import { AGENT_CENTRAL_WEB_CHAT_TRY_AGAIN_COMMAND_ID, AGENT_CENTRAL_WEB_CHAT_STOP_COMMAND_ID, AGENT_CENTRAL_WEB_CHAT_MODELS_COMMAND_ID, AGENT_CENTRAL_WEB_CHAT_SETTINGS_COMMAND_ID, AGENT_CENTRAL_WEB_PERMISSION_ACCESS_COMMAND_ID, AGENT_CENTRAL_WEB_PERMISSION_ANSWER_COMMAND_ID, AGENT_CENTRAL_WEB_PERMISSION_GRANT_COMMAND_ID, AGENT_CENTRAL_WEB_CHAT_IMAGE_COMMAND_ID, AGENT_CENTRAL_WEB_CHAT_STEPS_COMMAND_ID, AGENT_CENTRAL_WEB_CHAT_LIST_COMMAND_ID, AGENT_CENTRAL_WEB_CHAT_OPEN_COMMAND_ID, AGENT_CENTRAL_WEB_CHAT_POLL_COMMAND_ID, AGENT_CENTRAL_WEB_CHAT_SEND_COMMAND_ID, AGENT_CENTRAL_WEB_MEMORY_UNDO_COMMAND_ID, AGENT_CENTRAL_WEB_MEMORY_LIST_COMMAND_ID, AGENT_CENTRAL_WEB_MEMORY_DELETE_COMMAND_ID, AGENT_CENTRAL_WEB_MEMORY_CHAT_COMMAND_ID, AGENT_CENTRAL_WEB_FOLDERS_LIST_COMMAND_ID, IWebChatImageResult, IWebChatListResult, IWebChatOpenResult, IWebChatPollResult, IWebChatSendResult } from '../common/agentCentralWebChat.js';
import { IWebChatAttachment } from '../common/agentCentralWebAttachments.js';
import { IWebSteps, IWebStepsRequest } from '../../aiAgent/common/webSteps.js';
import { IPathService } from '../../../services/path/common/pathService.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { AI_AGENT_DEFAULTS } from '../../aiAgent/common/aiAgentConfig.js';
import { CENTRAL_CONCURRENT_TASKS_SETTING } from '../common/agentCentralLimits.js';

const chatIcon = registerIcon('centered-chat-icon', Codicon.sparkleFilled, localize('chatIcon', 'Icon for centered AI chat central.'));
const TOGGLE_CENTERED_CHAT_COMMAND_ID = 'workbench.action.chat.toggleCenteredChatPopup';
const OPEN_DEFAULT_BROWSER_TAB_COMMAND_ID = 'workbench.action.browser.openDefaultTab';

/** CI-161: dev command that returns (and logs) the Agent Central system prompt. */
export const DEV_SHOW_AGENT_CENTRAL_SYSTEM_PROMPT_COMMAND_ID = 'workbench.action.anyagent.dev.showAgentCentralSystemPrompt';

// AI-07: a message that asks for several things is worked on as several tasks
Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	id: 'anyagentAgentCentralTasks',
	title: localize('anyagentAgentCentralTasks.title', "Agent Central: Tasks"),
	type: 'object',
	properties: {
		[CENTRAL_CONCURRENT_TASKS_SETTING]: {
			type: 'integer',
			minimum: 1,
			default: AI_AGENT_DEFAULTS.agentConcurrentTasks,
			scope: ConfigurationScope.APPLICATION,
			description: localize('anyagentAgentCentralTasks.concurrent', "When you ask Agent Central for several things in one message, how many of them it works on at the same time, at most. 1: one after the other. Things that need each other are always done one after the other. A larger number is only faster when the model server answers that many requests at once.")
		}
	}
});

class ToggleCenteredChatAction extends Action2 {
	constructor() {
		super({
			id: TOGGLE_CENTERED_CHAT_COMMAND_ID,
			title: localize2('toggleCenteredChatBtn', "Agent Central"),
			icon: chatIcon,
			f1: true,
			menu: {
				id: MenuId.TitleBarAdjacentCenter,
				order: -1001 // Left of Open in Agents (-1000)
			}
		});
	}

	/**
	 * UI-274: always the panel in the right side bar; the window that floats in the middle is not offered for now.
	 * UI-275: when it is on the screen already, the button closes it (not when a page asks for it with a context).
	 */
	async run(accessor: ServicesAccessor, context?: ICenteredChatOpenContext): Promise<void> {
		const viewsService = accessor.get(IViewsService);
		if (!context && viewsService.isViewVisible(AGENT_CENTRAL_SIDE_VIEW_ID)) {
			viewsService.closeView(AGENT_CENTRAL_SIDE_VIEW_ID);
			return;
		}
		await openAgentCentralSideView(viewsService, context);
	}
}

class OpenDefaultBrowserTabAction extends Action2 {
	constructor() {
		super({
			id: OPEN_DEFAULT_BROWSER_TAB_COMMAND_ID,
			title: localize2('openDefaultBrowserTabBtn', "New Tab"),
			icon: Codicon.globe,
			f1: true,
			keybinding: {
				primary: KeyMod.CtrlCmd | KeyMod.Alt | KeyCode.KeyB,
				weight: KeybindingWeight.WorkbenchContrib
			},
			menu: {
				id: MenuId.TitleBarAdjacentCenter,
				order: -1000 // Right next to Agent Central (-1001)
			}
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const commandService = accessor.get(ICommandService);
		const defaultUrl = 'https://www.google.com';
		try {
			await commandService.executeCommand('workbench.action.browser.open', defaultUrl);
		} catch {
			try {
				await commandService.executeCommand('simpleBrowser.api.open', URI.parse(defaultUrl));
			} catch {
				await commandService.executeCommand('simpleBrowser.show', defaultUrl);
			}
		}
	}
}

// Register action statically at module load time
registerAction2(ToggleCenteredChatAction);
registerAction2(OpenDefaultBrowserTabAction);

class CenteredChatTitleBarWidget extends BaseActionViewItem {
	constructor(
		action: IAction,
		options: IBaseActionViewItemOptions | undefined,
		@IHoverService private readonly hoverService: IHoverService,
		@IKeybindingService private readonly keybindingService: IKeybindingService,
	) {
		super(undefined, action, options);
	}

	override render(container: HTMLElement): void {
		super.render(container);

		container.classList.add('centered-chat-titlebar-widget');
		container.setAttribute('role', 'button');

		const label = this.action.label;
		const hoverText = this.keybindingService.appendKeybinding(localize('centeredChatHover', "Agent Central"), TOGGLE_CENTERED_CHAT_COMMAND_ID);
		container.setAttribute('aria-label', hoverText);
		this._register(this.hoverService.setupManagedHover(getDefaultHoverDelegate('element'), container, hoverText));

		const icon = append(container, $('span.centered-chat-titlebar-widget-icon'));
		icon.setAttribute('aria-hidden', 'true');

		const labelEl = append(container, $('span.centered-chat-titlebar-widget-label'));
		labelEl.textContent = label;
	}
}

class NewBrowserTabTitleBarWidget extends BaseActionViewItem {
	constructor(
		action: IAction,
		options: IBaseActionViewItemOptions | undefined,
		@IHoverService private readonly hoverService: IHoverService,
		@IKeybindingService private readonly keybindingService: IKeybindingService,
	) {
		super(undefined, action, options);
	}

	override render(container: HTMLElement): void {
		super.render(container);

		container.classList.add('new-browser-tab-titlebar-widget');
		container.setAttribute('role', 'button');

		const hoverText = this.keybindingService.appendKeybinding(localize('newBrowserTabHover', "New Browser Tab (Google)"), OPEN_DEFAULT_BROWSER_TAB_COMMAND_ID);
		container.setAttribute('aria-label', hoverText);
		this._register(this.hoverService.setupManagedHover(getDefaultHoverDelegate('element'), container, hoverText));

		const icon = append(container, $('span.new-browser-tab-titlebar-widget-icon' + ThemeIcon.asCSSSelector(Codicon.globe)));
		icon.setAttribute('aria-hidden', 'true');

		const labelEl = append(container, $('span.new-browser-tab-titlebar-widget-label'));
		labelEl.textContent = 'New Tab';
	}
}

/** UI-156: the home folder (texts sent to the website show it as `~`); undefined when it cannot be read. */
function webHome(accessor: ServicesAccessor): string | undefined {
	try {
		return accessor.get(IPathService).userHome({ preferLocal: true }).fsPath;
	} catch {
		return undefined;
	}
}

export class CenteredChatContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.centeredChat';

	private readonly widget: CenteredChatWidget;

	constructor(
		@IActionViewItemService actionViewItemService: IActionViewItemService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IWorkbenchEnvironmentService environmentService: IWorkbenchEnvironmentService
	) {
		super();
		this.widget = this.instantiationService.createInstance(CenteredChatWidget);

		// CI-161: "AnyAgent (Dev): Show Agent Central System Prompt" (development builds only): the system prompt the next
		// Agent Central message gets, written to the window log as `[AnyAgentDevTool] Agent Central system prompt: "<JSON>"`
		if (!environmentService.isBuilt) {
			const widget = this.widget;
			this._register(registerAction2(class DevShowAgentCentralSystemPromptAction extends Action2 {
				constructor() {
					super({
						id: DEV_SHOW_AGENT_CENTRAL_SYSTEM_PROMPT_COMMAND_ID,
						title: localize2('devShowAgentCentralSystemPrompt', "Show Agent Central System Prompt"),
						category: localize2('anyAgentDevCategory', "AnyAgent (Dev)"),
						f1: true
					});
				}

				async run(accessor: ServicesAccessor, args?: { web?: boolean }): Promise<string> {
					const logService = accessor.get(ILogService);
					const prompt = await widget.getSystemPromptForDev(!!args?.web);
					logService.info(`[AnyAgentDevTool] Agent Central system prompt: ${JSON.stringify(prompt)}`);
					return prompt;
				}
			}));
		}

		// ANYAG-0573: AnyAgent Web chats through Agent Central (internal commands, not in the Command Palette)
		// UI-193: `attachments` were checked by the web connector (parseWebChatAttachments)
		this._register(CommandsRegistry.registerCommand(AGENT_CENTRAL_WEB_CHAT_SEND_COMMAND_ID, (_accessor, args?: { text?: string; session_id?: string; attachments?: readonly IWebChatAttachment[]; thinking?: string; memory?: unknown; settings?: { model?: unknown; workspace?: unknown } }): Promise<IWebChatSendResult> => {
			// UI-196: `thinking` (quick / standard / deep) sets the chat's Thinking level; UI-201: `settings` its model / workspace
			return this.widget.sendWebMessage(String(args?.text ?? ''), args?.session_id ? String(args.session_id) : undefined, Array.isArray(args?.attachments) ? args.attachments : [], typeof args?.thinking === 'string' ? args.thinking : undefined, args?.memory, args?.settings);
		}));
		this._register(CommandsRegistry.registerCommand(AGENT_CENTRAL_WEB_CHAT_MODELS_COMMAND_ID, (_accessor, args?: { session_id?: string }) => {
			return this.widget.webChatModels(args?.session_id ? String(args.session_id) : undefined);
		}));
		this._register(CommandsRegistry.registerCommand(AGENT_CENTRAL_WEB_CHAT_SETTINGS_COMMAND_ID, (_accessor, args?: { session_id?: string; settings?: { model?: unknown; workspace?: unknown } }) => {
			return this.widget.setWebChatSettings(String(args?.session_id ?? ''), args?.settings ?? {});
		}));
		// UI-194: the website answers a permission request of a chat / opens access with the PIN (checked on this computer)
		this._register(CommandsRegistry.registerCommand(AGENT_CENTRAL_WEB_PERMISSION_ANSWER_COMMAND_ID, (_accessor, args?: { session_id?: string; request_id?: string; action?: string }) => {
			return this.widget.answerWebPermission(String(args?.session_id ?? ''), String(args?.request_id ?? ''), String(args?.action ?? ''));
		}));
		this._register(CommandsRegistry.registerCommand(AGENT_CENTRAL_WEB_PERMISSION_ACCESS_COMMAND_ID, (accessor, args?: { session_id?: string; target?: { type: 'request' | 'leftOut'; id: string }; pin?: string; cancel?: boolean }) => {
			return this.widget.webPermissionAccess(String(args?.session_id ?? ''), args?.target ?? { type: 'request', id: '' }, typeof args?.pin === 'string' ? args.pin : undefined, args?.cancel === true, webHome(accessor));
		}));
		this._register(CommandsRegistry.registerCommand(AGENT_CENTRAL_WEB_PERMISSION_GRANT_COMMAND_ID, (_accessor, args?: { session_id?: string; target?: { type: 'request' | 'leftOut'; id: string }; choice?: unknown }) => {
			return this.widget.webPermissionGrant(String(args?.session_id ?? ''), args?.target ?? { type: 'request', id: '' }, args?.choice);
		}));
		this._register(CommandsRegistry.registerCommand(AGENT_CENTRAL_WEB_CHAT_IMAGE_COMMAND_ID, (_accessor, args?: { session_id?: string; file?: string }): Promise<IWebChatImageResult> => {
			return this.widget.readWebChatImage(String(args?.session_id ?? ''), String(args?.file ?? ''));
		}));
		// UI-208: the steps of one answer for the website
		this._register(CommandsRegistry.registerCommand(AGENT_CENTRAL_WEB_CHAT_STEPS_COMMAND_ID, (accessor, args?: { session_id?: string; message_id?: string; request?: IWebStepsRequest }): Promise<IWebSteps> => {
			return this.widget.webChatSteps(String(args?.session_id ?? ''), String(args?.message_id ?? ''), args?.request ?? {}, webHome(accessor));
		}));
		// CI-223: Stop of a chat's running answer from the website
		this._register(CommandsRegistry.registerCommand(AGENT_CENTRAL_WEB_CHAT_STOP_COMMAND_ID, (_accessor, args?: { session_id?: string }) => {
			return this.widget.stopWebChat(String(args?.session_id ?? ''));
		}));
		this._register(CommandsRegistry.registerCommand(AGENT_CENTRAL_WEB_CHAT_TRY_AGAIN_COMMAND_ID, (_accessor, args?: { session_id?: string; message_id?: string }) => {
			return this.widget.tryAgainFromWeb(String(args?.session_id ?? ''), String(args?.message_id ?? ''));
		}));
		this._register(CommandsRegistry.registerCommand(AGENT_CENTRAL_WEB_CHAT_POLL_COMMAND_ID, async (accessor, args?: { session_id?: string; after?: string }): Promise<IWebChatPollResult> => {
			const home = webHome(accessor);
			const id = String(args?.session_id ?? '');
			// CI-222: with where the chat's memory goes (the chip) and its "now goes to" lines
			const r = await this.widget.pollWebMessages(id, args?.after ? String(args.after) : undefined, home);
			return { ...r, ...(await this.widget.webMemoryState(r.session_id || id, home)) };
		}));
		// UI-156: the website lists this computer's chats and opens one (read only; sending goes through chat.send)
		this._register(CommandsRegistry.registerCommand(AGENT_CENTRAL_WEB_CHAT_LIST_COMMAND_ID, (accessor): IWebChatListResult => {
			return this.widget.listWebChats(webHome(accessor));
		}));
		this._register(CommandsRegistry.registerCommand(AGENT_CENTRAL_WEB_CHAT_OPEN_COMMAND_ID, async (accessor, args?: { session_id?: string; before?: string; limit?: number }): Promise<IWebChatOpenResult> => {
			const home = webHome(accessor);
			const r = await this.widget.openWebChat(String(args?.session_id ?? ''), args?.before ? String(args.before) : undefined, typeof args?.limit === 'number' ? args.limit : undefined, home);
			return { ...r, ...(await this.widget.webMemoryState(r.session_id, home)) };
		}));

		// CI-162 / CI-222: the Memory list of the website (for the chat it was opened from), delete one, the chat's memory
		this._register(CommandsRegistry.registerCommand(AGENT_CENTRAL_WEB_MEMORY_LIST_COMMAND_ID, (accessor, args?: { session_id?: string }) => {
			return this.widget.webMemoryList(args?.session_id ? String(args.session_id) : undefined, webHome(accessor));
		}));
		this._register(CommandsRegistry.registerCommand(AGENT_CENTRAL_WEB_MEMORY_DELETE_COMMAND_ID, (_accessor, args?: { session_id?: string; group?: string; scope?: string; name?: string }) => {
			const group = args?.group ? String(args.group) : args?.scope === 'user' ? 'shared' : args?.scope === 'workspace' ? 'chat' : String(args?.scope ?? '');
			return this.widget.webMemoryDelete(args?.session_id ? String(args.session_id) : undefined, group, String(args?.name ?? ''));
		}));
		this._register(CommandsRegistry.registerCommand(AGENT_CENTRAL_WEB_MEMORY_CHAT_COMMAND_ID, (accessor, args?: { session_id?: string; action?: string } & Record<string, unknown>) => {
			// UI-200: a new web chat (no message yet) asks with its draft id
			if (!args?.session_id && typeof args?.draft_id === 'string') {
				return this.widget.webMemoryDraft(args.draft_id, String(args?.action ?? ''), args, webHome(accessor));
			}
			return this.widget.webMemoryChat(String(args?.session_id ?? ''), String(args?.action ?? ''), args ?? {}, webHome(accessor));
		}));
		this._register(CommandsRegistry.registerCommand(AGENT_CENTRAL_WEB_FOLDERS_LIST_COMMAND_ID, (_accessor, args?: { path?: string }) => {
			return this.widget.webFolders(typeof args?.path === 'string' ? args.path : undefined);
		}));

		// CI-162: Undo of a "Memory updated" line of a web chat answer
		this._register(CommandsRegistry.registerCommand(AGENT_CENTRAL_WEB_MEMORY_UNDO_COMMAND_ID, (_accessor, args?: { session_id?: string; message_id?: string; index?: number }) => {
			return this.widget.undoWebMemoryChange(String(args?.session_id ?? ''), String(args?.message_id ?? ''), Number(args?.index));
		}));

		// Register the view item mapping
		this._register(actionViewItemService.register(MenuId.TitleBarAdjacentCenter, TOGGLE_CENTERED_CHAT_COMMAND_ID, (action, options) => {
			return this.instantiationService.createInstance(CenteredChatTitleBarWidget, action, options);
		}, undefined));

		// Register Browser New Tab view item mapping
		this._register(actionViewItemService.register(MenuId.TitleBarAdjacentCenter, OPEN_DEFAULT_BROWSER_TAB_COMMAND_ID, (action, options) => {
			return this.instantiationService.createInstance(NewBrowserTabTitleBarWidget, action, options);
		}, undefined));
	}

	override dispose(): void {
		this.widget.dispose();
		super.dispose();
	}
}

// Register early in BlockRestore phase
registerWorkbenchContribution2(CenteredChatContribution.ID, CenteredChatContribution, WorkbenchPhase.BlockRestore);
