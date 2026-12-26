/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../../base/common/lifecycle.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../common/contributions.js';
import { ILanguageModelToolsService, IToolData, IToolImpl } from '../../../chat/common/tools/languageModelToolsService.js';
import { IWorkflowExecutionService } from '../../common/workflowExecutionService.js';
import { IHumanDecisionService } from '../../common/humanDecision.js';
import { ITicketWorkflowRuntimeService } from '../ticketWorkflowRuntime.js';
import { TicketDataEngine } from '../../../workspacesExplorer/browser/tools/ticketDataEngine.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { ICustomModulesService } from '../../../customModules/common/customModules.js';
import { withBuiltInTicketTypes } from '../../../customModules/common/ticketTypeChoice.js';
import { IWorkspacesExplorerService } from '../../../workspacesExplorer/common/workspacesExplorer.js';
import { runTicketWithChildren } from '../runTicketWithChildren.js';
import { setAiAgentRunToolHost } from '../aiAgentRunTools.js';
import { setComponentRunHost } from '../../../aiAgent/browser/componentToolsRun.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { ICredentialVaultService } from '../../../customModules/common/credentialVault.js';
import { EditWorkflowTool, GetWorkflowContextTool, GetWorkflowTool, IWorkflowCanvasToolDeps } from './workflowCanvasTools.js';
import { ReadRunLogTool } from './readRunLogTool.js';
import { WorkflowCodeTool } from './workflowCodeTool.js';
import { ITicketRunActivityService } from '../../common/ticketRunActivity.js';
import {
	ExecuteWorkflowTool,
	GetWorkflowStateTool,
	ResumeWorkflowStepTool,
	StopWorkflowTool,
	CreateTicketTool,
	GetTicketTool,
	GetOutputsTool,
	RunTicketTool,
	GetPrimitivesCatalogTool,
	GetTicketsTool
} from './workflowTools.js';

export class WorkflowToolsContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.workflowTools';

	constructor(
		@ILanguageModelToolsService toolsService: ILanguageModelToolsService,
		@IWorkflowExecutionService executionService: IWorkflowExecutionService,
		@ITicketWorkflowRuntimeService ticketRuntimeService: ITicketWorkflowRuntimeService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IHumanDecisionService humanDecisionService: IHumanDecisionService
	) {
		super();

		const executeTool = new ExecuteWorkflowTool(executionService, humanDecisionService);
		const stateTool = new GetWorkflowStateTool(executionService, humanDecisionService);
		const resumeTool = new ResumeWorkflowStepTool(executionService);
		const stopTool = new StopWorkflowTool(executionService);

		const createTicketTool = new CreateTicketTool(ticketRuntimeService);
		const getTicketTool = new GetTicketTool(ticketRuntimeService);
		const getOutputsTool = new GetOutputsTool(ticketRuntimeService);
		// CI-74: workspace_id / ticket_id (ID or Ticket Path, CI-126) are resolved like the other anyagent_* tools (TicketDataEngine)
		// CI-75: include_children runs the descendants first (post-order), then the ticket, as the AI Agent
		const runTicketTool = new RunTicketTool(ticketRuntimeService, instantiationService.createInstance(TicketDataEngine), args => instantiationService.invokeFunction(accessor => runTicketWithChildren(ticketRuntimeService, {
			fileService: accessor.get(IFileService),
			workspacesExplorerService: accessor.get(IWorkspacesExplorerService),
			customModulesService: accessor.get(ICustomModulesService),
			logService: accessor.get(ILogService)
		}, { workspaceUri: args.workspaceUri, folder: args.folder, runBy: 'AI Agent', runByName: args.runByName, rootInputParams: args.inputParams, isCancelled: args.isCancelled, ...(args.aiCallId ? { ai: { callId: args.aiCallId, waits: humanDecisionService } } : {}) })), humanDecisionService);
		// CI-141: an AI Agent card's run tools: the same tools, with the agent's call chain on every run they start
		const ticketEngine = instantiationService.createInstance(TicketDataEngine);
		this._register(setAiAgentRunToolHost({
			executionService,
			resolver: ticketEngine,
			waits: humanDecisionService,
			runWithChildren: chainedRuntime => args => instantiationService.invokeFunction(accessor => runTicketWithChildren(chainedRuntime, {
				fileService: accessor.get(IFileService),
				workspacesExplorerService: accessor.get(IWorkspacesExplorerService),
				customModulesService: accessor.get(ICustomModulesService),
				logService: accessor.get(ILogService)
			}, { workspaceUri: args.workspaceUri, folder: args.folder, runBy: 'AI Agent', runByName: args.runByName, rootInputParams: args.inputParams, isCancelled: args.isCancelled, ...(args.aiCallId ? { ai: { callId: args.aiCallId, waits: humanDecisionService } } : {}) }))
		}));
		const getCatalogTool = new GetPrimitivesCatalogTool(ticketRuntimeService);
		const getTicketsTool = new GetTicketsTool(ticketRuntimeService);

		const registerSafe = (data: IToolData, impl: IToolImpl) => {
			if (!toolsService.getTool(data.id)) {
				this._register(toolsService.registerTool(data, impl));
			}
		};

		registerSafe(executeTool.getToolData(), executeTool);
		registerSafe(stateTool.getToolData(), stateTool);
		registerSafe(resumeTool.getToolData(), resumeTool);
		registerSafe(stopTool.getToolData(), stopTool);

		// One id per tool (no aliases); ids match the workflow Python built-ins
		registerSafe(createTicketTool.getToolData(), createTicketTool);
		registerSafe(getTicketTool.getToolData(), getTicketTool);
		registerSafe(getTicketsTool.getToolData(), getTicketsTool);
		registerSafe(getOutputsTool.getToolData(), getOutputsTool);
		// anyagent_run_ticket (reference name RUN_TICKETS): offered to the in-app AI (centeredChatWidget)
		registerSafe(runTicketTool.getToolData(), runTicketTool);
		registerSafe(getCatalogTool.getToolData(), getCatalogTool);

		// CI-144: read, build and change a workflow canvas; read what is around it first
		instantiationService.invokeFunction(accessor => {
			const vault = accessor.get(ICredentialVaultService);
			const customModulesService = accessor.get(ICustomModulesService);
			const canvasDeps: IWorkflowCanvasToolDeps = {
				resolver: ticketEngine,
				fileService: accessor.get(IFileService),
				notificationService: accessor.get(INotificationService),
				resolveIOContract: data => executionService.resolveWorkflowIOContract(data),
				listCredentialNames: () => vault.listNames(),
				checkCallCycle: (root, contextUri, workspaceUri) => executionService.checkSubWorkflowCallCycle(root, contextUri, workspaceUri),
				listTicketTypes: async workspaceUri => withBuiltInTicketTypes(await customModulesService.getCustomModules(workspaceUri)),
				// CI-164: the templates Create Tickets reads (a workspace copy wins), saved with an explicit save (Version History)
				templates: {
					list: workspaceUri => customModulesService.getCustomModules(workspaceUri),
					save: (templates, workspaceUri) => customModulesService.saveCustomModules(templates, workspaceUri, { throwOnError: true }),
					location: (template, workspaceUri) => customModulesService.getTemplateSaveLocation(template, workspaceUri)
				}
			};
			// CI-219: anyagent_workflow_code: the whole flow as code (read / write), saved by the edit tool's path
			for (const tool of [new GetWorkflowContextTool(canvasDeps), new GetWorkflowTool(canvasDeps), new EditWorkflowTool(canvasDeps), new WorkflowCodeTool(canvasDeps)]) {
				registerSafe(tool.getToolData(), tool);
			}
			// CI-189: anyagent_run_component runs a component through this runtime (the workflow-node path, no ticket)
			this._register(setComponentRunHost({ runComponent: request => ticketRuntimeService.runComponentForAi(request) }));
			// CI-178: the runs and run logs of a ticket (read-only)
			const readRunLogTool = new ReadRunLogTool({ resolver: ticketEngine, fileService: canvasDeps.fileService, runs: executionService, history: accessor.get(ITicketRunActivityService) });
			registerSafe(readRunLogTool.getToolData(), readRunLogTool);
		});
	}
}


registerWorkbenchContribution2(WorkflowToolsContribution.ID, WorkflowToolsContribution, WorkbenchPhase.Eventually);

