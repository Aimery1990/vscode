/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../../base/common/lifecycle.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../common/contributions.js';
import { ILanguageModelToolsService } from '../../../chat/common/tools/languageModelToolsService.js';
import { ICustomModulesService } from '../../common/customModules.js';
import { IWorkspacesExplorerService } from '../../../workspacesExplorer/common/workspacesExplorer.js';
import { DeleteCustomModuleTool, GenerateCustomModuleTool, ListCustomModulesTool, ToggleCustomModuleStatusTool } from './customModuleTools.js';
import { IWorkflowExecutionService } from '../../../workflowsManager/common/workflowExecutionService.js';
import { prepareTemplateSubWorkflowCards } from '../subWorkflowTemplateCard.js';
import { ICredentialVaultService } from '../../common/credentialVault.js';
import { ListCredentialsTool } from './credentialTools.js';

export class CustomModuleToolsContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.customModuleTools';

	constructor(
		@ILanguageModelToolsService toolsService: ILanguageModelToolsService,
		@ICustomModulesService customModulesService: ICustomModulesService,
		@IWorkspacesExplorerService workspacesExplorerService: IWorkspacesExplorerService,
		@IWorkflowExecutionService workflowExecutionService: IWorkflowExecutionService,
		@ICredentialVaultService credentialVaultService: ICredentialVaultService,
	) {
		super();

		const listTool = new ListCustomModulesTool(customModulesService, workspacesExplorerService);
		const genTool = new GenerateCustomModuleTool(customModulesService, workspacesExplorerService,
			(module, workspaceUri) => prepareTemplateSubWorkflowCards(workflowExecutionService, module, workspaceUri));
		const toggleTool = new ToggleCustomModuleStatusTool(customModulesService, workspacesExplorerService);
		const deleteTool = new DeleteCustomModuleTool(customModulesService, workspacesExplorerService);

		this._register(toolsService.registerTool(listTool.getToolData(), listTool));
		this._register(toolsService.registerTool(genTool.getToolData(), genTool));
		this._register(toolsService.registerTool(toggleTool.getToolData(), toggleTool));
		this._register(toolsService.registerTool(deleteTool.getToolData(), deleteTool));
		// CI-34: credential titles / item names only (AI tools can reference credentials but never read values)
		const credentialsTool = new ListCredentialsTool(credentialVaultService);
		this._register(toolsService.registerTool(credentialsTool.getToolData(), credentialsTool));
	}
}

registerWorkbenchContribution2(CustomModuleToolsContribution.ID, CustomModuleToolsContribution, WorkbenchPhase.Eventually);
