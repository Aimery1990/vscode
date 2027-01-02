/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { toAction } from '../../../../base/common/actions.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { INotificationService, Severity } from '../../../../platform/notification/common/notification.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { CountTokensCallback, ILanguageModelToolsService, IPreparedToolInvocation, IToolImpl, IToolInvocation, IToolInvocationPreparationContext, IToolResult, ToolDataSource, ToolProgress } from '../../chat/common/tools/languageModelToolsService.js';
import { CODING_TOOL_DEFS } from '../common/codingTools.js';
import { COMPONENT_TOOL_DEFS } from '../common/componentTools.js';
import { PROJECT_MAP_TOOL_DEFS, projectMapEnabled } from '../common/projectMapTools.js';
import { whenAnyAgentWriteAllowed } from '../../accountManagement/common/anyagentIdentity.js';
import { whenAnyAgentAccountFolderReady } from '../../customModules/common/anyagentAccountData.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { ILifecycleService } from '../../../services/lifecycle/common/lifecycle.js';
import { IProjectMapService, ProjectMapService } from './projectMapService.js';
import { AgentPermissionsService, IAgentPermissionsService } from './agentPermissionsService.js';
import { PROTECTED_WAIT_DEFAULT_SECONDS, PROTECTED_WAIT_SETTING } from '../common/agentProtection.js';
import { SHOW_REQUEST_COMMAND, showWaitingRequest } from './permissionRequests.js';
import { setRequestCopy } from './plainRequestView.js';
import { CodingToolsService, ICodingToolsService } from './codingToolsService.js';
import { IOldRunProtection } from './oldRunProtection.js';
import { IMcpToolsService, McpToolsService } from './mcpToolsService.js';
import { WEB_BROWSER_SETTING } from '../common/webPages.js';
import { IWebPagesService, WebPagesService } from './webPagesService.js';
import { IWebRulesService, WebRulesService } from './webRulesService.js';
import { setTicketChangeGuard } from '../../workspacesExplorer/browser/ticketChangeRecorder.js';
import { CENTRAL_ALSO_ALLOWED_IDS, CENTRAL_ALSO_ALLOWED_SETTING, CENTRAL_CODING_FOLDERS_SETTING, CENTRAL_CODING_SETTING, CENTRAL_READ_ONLY_FOLDERS_SETTING, CENTRAL_SSH_SETTING, CENTRAL_WEB_SETTING } from '../common/agentCentralSettings.js';

/*
 * CI-188 (ANYAG-0829): the seven file and command tools are registered once as AnyAgent tools (Agent Central gives every
 * anyagent_* tool to its model; the AI Agent card gives them by its Files / Commands permissions and runs them with its
 * own allowed folders). Called here (not from a card), a tool uses Agent Central's setting and folders.
 */

registerSingleton(ICodingToolsService, CodingToolsService, InstantiationType.Delayed);
// CI-216 (ANYAG-0927): command kinds, project grants and protected locations, shared by Agent Central and the cards
registerSingleton(IAgentPermissionsService, AgentPermissionsService, InstantiationType.Delayed);
// CI-192: the project map (overview, map tools, project notes)
registerSingleton(IProjectMapService, ProjectMapService, InstantiationType.Delayed);
// CI-310: the tools of the MCP servers the user added
registerSingleton(IMcpToolsService, McpToolsService, InstantiationType.Delayed);
// CI-322: work on web pages that are open in AnyAgent
registerSingleton(IWebPagesService, WebPagesService, InstantiationType.Delayed);
// CI-351: what the user allows on which web site without a question
registerSingleton(IWebRulesService, WebRulesService, InstantiationType.Delayed);

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	id: 'anyagentAgentCentralCoding',
	title: localize('anyagentAgentCentralCoding.title', "Agent Central: Files and Commands"),
	type: 'object',
	properties: {
		[CENTRAL_CODING_SETTING]: {
			type: 'string',
			enum: ['off', 'read', 'full'],
			enumDescriptions: [
				localize('anyagentAgentCentralCoding.off', "Agent Central cannot use files or run commands."),
				localize('anyagentAgentCentralCoding.read', "Agent Central can list, read and search files in its folders."),
				localize('anyagentAgentCentralCoding.full', "Agent Central can also create, change and delete files and run commands in its folders, without asking. Commands run with your own permissions on this computer.")
			],
			// CI-202 (ANYAG-0873): reading the user's own files in its folders is on by default; changes and commands stay off
			default: 'read',
			scope: ConfigurationScope.APPLICATION,
			description: localize('anyagentAgentCentralCoding.mode', "What Agent Central may do with files and commands without asking. When it needs more, it asks you in the chat (Allow once, Always allow or Don't allow). Its folders: the open workspace folders, the workspace of the ticket it is focused on, and the folders under \"Agent Central: Coding Folders\". Files that likely hold secrets (.env, keys) are never used.")
		},
		// CI-202 (C1): single actions allowed one by one from a permission request ("Always allow changing files" ...)
		[CENTRAL_ALSO_ALLOWED_SETTING]: {
			type: 'array',
			items: { type: 'string', enum: [...CENTRAL_ALSO_ALLOWED_IDS], enumDescriptions: ['Create files', 'Change files', 'Delete files', 'Run commands'] },
			uniqueItems: true,
			default: [],
			scope: ConfigurationScope.APPLICATION,
			description: localize('anyagentAgentCentralCoding.also', "Actions Agent Central may do in its folders without asking, besides reading: files.create (Create files), files.change (Change files), files.delete (Delete files), commands.run (Run commands). \"Always allow\" in a permission request adds one here.")
		},
		// CI-217 (ANYAG-0931): the wait before a command runs with protected items left out (the card offers Allow access…)
		[PROTECTED_WAIT_SETTING]: {
			type: 'number',
			default: PROTECTED_WAIT_DEFAULT_SECONDS,
			minimum: 0,
			maximum: 120,
			scope: ConfigurationScope.APPLICATION,
			description: localize('anyagentAgentCentralCoding.protectedWait', "Seconds a permission request waits for your answer. Then AnyAgent decides for this one call. Allowed once: reading outside the project where nothing is protected, and a plain git push of the card's own repository to its own branch. Not allowed: everything else (protected locations, changes elsewhere, deleting, sending data, anything unclear); the AI goes on without it. A command that would leave protected items out of its result runs with them left out. A click on the request or its Pause button stops the countdown. 0: other requests wait until you answer, and for protected items there is no request (left out, or not run). Also in Settings > Workspace Permissions.")
		},
		[CENTRAL_CODING_FOLDERS_SETTING]: {
			type: 'array',
			items: { type: 'string' },
			default: [],
			scope: ConfigurationScope.APPLICATION,
			description: localize('anyagentAgentCentralCoding.folders', "More folders (full paths) Agent Central may use with files and commands.")
		},
		[CENTRAL_READ_ONLY_FOLDERS_SETTING]: {
			type: 'array',
			items: { type: 'string' },
			default: [],
			scope: ConfigurationScope.APPLICATION,
			description: localize('anyagentAgentCentralCoding.readOnlyFolders', "Folders (full paths) Agent Central may use, but only read. The other folders it may use can be changed.")
		},
		[CENTRAL_SSH_SETTING]: {
			type: 'boolean',
			default: false,
			scope: ConfigurationScope.APPLICATION,
			description: localize('anyagentAgentCentralCoding.ssh', "Agent Central may run SSH components: commands on other computers, with the logins of the credentials it names (the same as \"Remote computers (SSH)\" on an AI Agent card).")
		},
		[CENTRAL_WEB_SETTING]: {
			type: 'boolean',
			default: false,
			scope: ConfigurationScope.APPLICATION,
			description: localize('anyagentAgentCentralCoding.web', "Agent Central may run Browser components and HTTP requests that send data (POST, PUT, PATCH, DELETE), which can change things on web servers (the same as \"Web requests\" on an AI Agent card). Reading with GET is always allowed.")
		},
		// CI-355: the choice comes into Settings with the page that connects Chrome (stage 4)
		[WEB_BROWSER_SETTING]: {
			type: 'string',
			enum: ['builtIn', 'chrome'],
			default: 'builtIn',
			included: false,
			scope: ConfigurationScope.APPLICATION,
			description: localize('anyagentAgentCentralCoding.webBrowser', "Where the AI works on web pages: in the tabs of AnyAgent, or in your own Chrome.")
		}
	}
});

class CodingTool implements IToolImpl {
	constructor(private readonly def: { readonly id: string; readonly displayName: string }, private readonly service: ICodingToolsService) { }

	async prepareToolInvocation(context: IToolInvocationPreparationContext, _token: CancellationToken): Promise<IPreparedToolInvocation> {
		const p = context.parameters as Record<string, unknown> | undefined;
		const what = String(p?.path ?? p?.command ?? p?.query ?? p?.name ?? p?.title ?? p?.folder ?? '');
		return { invocationMessage: `${this.def.displayName}: ${what}`, pastTenseMessage: `${this.def.displayName}: ${what}` };
	}

	async invoke(invocation: IToolInvocation, _countTokens: CountTokensCallback, _progress: ToolProgress, token: CancellationToken): Promise<IToolResult> {
		const ctx = await this.service.centralContext();
		const result = await this.service.run(this.def.id, (invocation.parameters ?? {}) as Record<string, unknown>, ctx, token);
		return { content: [{ kind: 'text', value: result.text }], ...(result.isError ? { toolResultError: JSON.parse(result.text).error ?? 'The tool failed.' } : {}) };
	}
}

export class CodingToolsContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.anyagentCodingTools';

	constructor(
		@ILanguageModelToolsService toolsService: ILanguageModelToolsService,
		@ICodingToolsService service: ICodingToolsService,
		@ILifecycleService lifecycleService: ILifecycleService,
		@IOldRunProtection oldRuns: IOldRunProtection
	) {
		super();
		// CI-272: old AI Agent results go into the change log without what came from protected locations
		setTicketChangeGuard(oldRuns);
		this._register(toDisposable(() => setTicketChangeGuard(undefined)));
		// CI-257: a run that is still going ends with its window: what its commands started is closed first
		this._register(lifecycleService.onWillShutdown(e => {
			const closing = service.endAllCommandRuns();
			if (closing) {
				e.join(closing, { id: 'join.anyagentCommandRuns', label: localize('anyagent.commandRuns.closing', "Closing what the AI Agent's commands started") });
			}
		}));
		// CI-192: the project map tools run through the same service (and the same folder guard)
		for (const def of [...CODING_TOOL_DEFS, ...COMPONENT_TOOL_DEFS, ...(projectMapEnabled() ? PROJECT_MAP_TOOL_DEFS : [])]) {
			if (toolsService.getTool(def.id)) {
				continue;
			}
			this._register(toolsService.registerTool({
				id: def.id,
				toolReferenceName: def.id.replace(/^anyagent_/, ''),
				displayName: def.displayName,
				userDescription: def.use,
				modelDescription: def.description,
				source: ToolDataSource.Internal,
				canBeReferencedInPrompt: false,
				icon: def.id === 'anyagent_run_command' ? Codicon.terminal : def.id.includes('component') ? Codicon.symbolMisc : def.id.includes('symbol') || def.id.includes('outline') ? Codicon.symbolClass : def.id.includes('project') ? Codicon.listTree : Codicon.file,
				inputSchema: def.inputSchema
			}, new CodingTool(def, service)));
		}
	}
}

registerWorkbenchContribution2(CodingToolsContribution.ID, CodingToolsContribution, WorkbenchPhase.BlockRestore);

/**
 * CI-199 (ANYAG-0865): once per window, after the signed-in account is settled, CI-198's `<workspace>/.agents/projects/`
 * of the account's workspaces is moved into their Workspace memory (the maps are rebuilt in `.agents/cache`).
 */
export class WorkspaceCodeKnowledgeMoveContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.anyagentWorkspaceCodeKnowledgeMove';

	constructor(@IProjectMapService projectMap: IProjectMapService, @ILogService logService: ILogService) {
		super();
		void (async () => {
			await whenAnyAgentWriteAllowed();
			await whenAnyAgentAccountFolderReady();
			await projectMap.migrateWorkspaces();
		})().catch(err => logService.warn('[ProjectMap] moving .agents/projects into memory failed', err));
	}
}

registerWorkbenchContribution2(WorkspaceCodeKnowledgeMoveContribution.ID, WorkspaceCodeKnowledgeMoveContribution, WorkbenchPhase.Eventually);

/** AI-07: AnyAgent ended while a test was tried out, and files somebody may have saved were as before it for that time: they come back when the next window starts. */
export class InterruptedTriesContribution implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.anyagentInterruptedTries';

	constructor(@ICodingToolsService service: ICodingToolsService, @INotificationService notifications: INotificationService, @IEditorService editors: IEditorService, @ILogService logService: ILogService) {
		void (async () => {
			await whenAnyAgentAccountFolderReady();
			await service.endInterruptedTries(({ key, text, files }) => {
				const card = key.startsWith('workflow:') ? localize('anyagent.tries.workflow', "AI Agent in a workflow") : localize('anyagent.tries.card', "AI Agent in {0}", key.replace(/#[^#]*$/, '').split(/[\\/]/).pop());
				notifications.notify({
					severity: Severity.Info, sticky: true, message: `${card}: ${text}`,
					actions: { primary: files.slice(0, 3).map(path => toAction({ id: 'anyagent.tries.open', label: localize('anyagent.tries.open', "Open {0}", path.split(/[\\/]/).pop()), run: () => editors.openEditor({ resource: URI.file(path) }) })) }
				});
			});
		})().catch(err => logService.warn('[RestorePoints] bringing back files after AnyAgent had ended failed', err));
	}
}
registerWorkbenchContribution2(InterruptedTriesContribution.ID, InterruptedTriesContribution, WorkbenchPhase.Eventually);

/** CI-216 (ANYAG-0927): the access rules service starts with the window, so removing a project cleans its data at once. */
export class AgentPermissionsStartContribution implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.anyagentPermissionsStart';
	constructor(@IAgentPermissionsService permissions: IAgentPermissionsService, @IClipboardService clipboard: IClipboardService) {
		void permissions;
		setRequestCopy(text => clipboard.writeText(text));
	}
}
CommandsRegistry.registerCommand(SHOW_REQUEST_COMMAND, (_accessor, id: unknown) => showWaitingRequest(id));
registerWorkbenchContribution2(AgentPermissionsStartContribution.ID, AgentPermissionsStartContribution, WorkbenchPhase.Eventually);

/**
 * CI-250 (ANYAG-1019): the project maps name nothing protected: the maps of the folders AnyAgent knows are checked once
 * after the window started (maps made earlier) and as soon as the protection list changes. Maps elsewhere are checked
 * before a tool may read them (CodingToolsService).
 */
export class ProjectMapProtectionContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.anyagentProjectMapProtection';

	constructor(@IProjectMapService projectMap: IProjectMapService, @IAgentPermissionsService permissions: IAgentPermissionsService, @ILogService logService: ILogService) {
		super();
		// no path in the log (CI-217)
		const check = () => projectMap.checkKnownMaps().catch(() => logService.warn('[ProjectMap] Checking the project maps against the protection list failed.'));
		this._register(permissions.onDidChange(() => void check()));
		void whenAnyAgentAccountFolderReady().then(check, check);
	}
}
registerWorkbenchContribution2(ProjectMapProtectionContribution.ID, ProjectMapProtectionContribution, WorkbenchPhase.Eventually);
