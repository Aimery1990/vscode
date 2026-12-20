/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../../base/common/lifecycle.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../common/contributions.js';
import { ILanguageModelToolsService } from '../../../chat/common/tools/languageModelToolsService.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { IPathService } from '../../../../services/path/common/pathService.js';
import { IViewsService } from '../../../../services/views/common/viewsService.js';
import { IWorkspacesExplorerService } from '../../common/workspacesExplorer.js';
import { TicketDataEngine } from './ticketDataEngine.js';
import { EditComponentsTool } from './componentEditTool.js';
import { ICustomModulesService } from '../../../customModules/common/customModules.js';
import { IAgentCredentialService } from '../../../agentsManager/common/agentsManager.js';
import { AddExistingWorkspaceTool, CreateWorkspaceTool, IWorkspaceToolServices, ListWorkspacesTool } from './workspaceTools.js';
import { CheckTicketRelationsTool, CreateTicketTool, DeleteTicketTool, GetTicketDataTool, GetTicketHistoryTool, ManageAttachmentsTool, ManageLinksTool, MoveTicketTool, OperateTicketTableTool, QueryWorkspaceTreeTool, UpdateTicketTool } from './ticketTools.js';

export class TicketToolsContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.ticketTools';

	constructor(
		@ILanguageModelToolsService toolsService: ILanguageModelToolsService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IWorkspacesExplorerService workspacesExplorerService: IWorkspacesExplorerService,
		@IFileService fileService: IFileService,
		@IPathService pathService: IPathService,
		@IViewsService viewsService: IViewsService,
		@ICustomModulesService customModulesService: ICustomModulesService,
		@IAgentCredentialService credentialService: IAgentCredentialService,
	) {
		super();

		const engine = instantiationService.createInstance(TicketDataEngine);

		const getTool = new GetTicketDataTool(engine);
		const createTool = new CreateTicketTool(engine);
		const deleteTool = new DeleteTicketTool(engine);
		const updateTool = new UpdateTicketTool(engine);
		const linkTool = new ManageLinksTool(engine);
		const queryTreeTool = new QueryWorkspaceTreeTool(engine);
		const operateTableTool = new OperateTicketTableTool(engine);
		const historyTool = new GetTicketHistoryTool(engine);
		const moveTool = new MoveTicketTool(engine);
		const checkRelationsTool = new CheckTicketRelationsTool(engine);
		// CI-136: put files into a ticket's Attachment card, list or remove them
		const attachmentsTool = new ManageAttachmentsTool(engine);

		this._register(toolsService.registerTool(getTool.getToolData(), getTool));
		this._register(toolsService.registerTool(createTool.getToolData(), createTool));
		this._register(toolsService.registerTool(deleteTool.getToolData(), deleteTool));
		this._register(toolsService.registerTool(updateTool.getToolData(), updateTool));
		this._register(toolsService.registerTool(linkTool.getToolData(), linkTool));
		this._register(toolsService.registerTool(queryTreeTool.getToolData(), queryTreeTool));
		this._register(toolsService.registerTool(operateTableTool.getToolData(), operateTableTool));
		this._register(toolsService.registerTool(historyTool.getToolData(), historyTool));
		this._register(toolsService.registerTool(moveTool.getToolData(), moveTool));
		this._register(toolsService.registerTool(checkRelationsTool.getToolData(), checkRelationsTool));
		this._register(toolsService.registerTool(attachmentsTool.getToolData(), attachmentsTool));
		// CI-31: add / change / remove one card of a template or a Freestyle ticket
		const editComponentsTool = new EditComponentsTool(engine, fileService, customModulesService, toolsService, async (model, provider) => {
			const creds = await credentialService.getCredentials();
			const ofProvider = provider ? creds.find(c => c.providerId === provider) : undefined;
			if (ofProvider) {
				return { providerId: ofProvider.providerId, credentialId: ofProvider.id };
			}
			const has = creds.find(c => (c.cachedModels ?? []).includes(model) || c.fastModel === model);
			if (has) {
				return { providerId: has.providerId, credentialId: has.id };
			}
			const d = credentialService.getDefaultModel();
			if (d) {
				return { providerId: d.providerId, ...(d.credentialId ? { credentialId: d.credentialId } : {}) };
			}
			// no Default Model: the only key there is
			return creds.length === 1 ? { providerId: creds[0].providerId, credentialId: creds[0].id } : undefined;
		});
		this._register(toolsService.registerTool(editComponentsTool.getToolData(), editComponentsTool));

		// CI-113: create a workspace / add an existing one; it shows up in the Workspaces pane right away
		const workspaceServices: IWorkspaceToolServices = { workspacesExplorerService, fileService, pathService, viewsService };
		for (const tool of [new ListWorkspacesTool(workspaceServices), new CreateWorkspaceTool(workspaceServices), new AddExistingWorkspaceTool(workspaceServices)]) {
			this._register(toolsService.registerTool(tool.getToolData(), tool));
		}
	}
}

// Register contribution at Eventually phase (or BlockRestore)
registerWorkbenchContribution2(TicketToolsContribution.ID, TicketToolsContribution, WorkbenchPhase.Eventually);
