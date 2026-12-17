/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IProductService } from '../../../../platform/product/common/productService.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IWorkbenchEnvironmentService } from '../../../services/environment/common/environmentService.js';
import { isAnyAgentSourceBuild } from '../../accountManagement/common/anyagentIdentity.js';
import { ILanguageModelToolsService } from '../../chat/common/tools/languageModelToolsService.js';
import { getAgentCentralToolIds } from '../common/agentCentralTools.js';

/** CI-136: the dev-build command that returns the tool IDs Agent Central gives its model right now. */
export const DEV_LIST_AGENT_CENTRAL_TOOLS_COMMAND_ID = 'workbench.action.anyagent.dev.listAgentCentralTools';

/**
 * CI-136: "AnyAgent (Dev): List Agent Central Tools" - development builds only. Returns the string[] of tool IDs
 * Agent Central would give the model right now (the same list for every provider), shows the count and writes the
 * list to the window log (`[AnyAgentDevTool]`). Used by automated tests; release builds do not have it.
 */
class AgentCentralToolsDevContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.anyagentAgentCentralToolsDev';

	constructor(@IWorkbenchEnvironmentService environmentService: IWorkbenchEnvironmentService, @IProductService productService: IProductService) {
		super();
		if (!isAnyAgentSourceBuild(environmentService, productService)) { // CI-183: never in an installed app
			return;
		}
		this._register(registerAction2(class DevListAgentCentralToolsAction extends Action2 {
			constructor() {
				super({
					id: DEV_LIST_AGENT_CENTRAL_TOOLS_COMMAND_ID,
					title: localize2('devListAgentCentralTools', "List Agent Central Tools"),
					category: localize2('anyAgentDevCategory', "AnyAgent (Dev)"),
					f1: true
				});
			}

			async run(accessor: ServicesAccessor): Promise<string[]> {
				const ids = getAgentCentralToolIds(accessor.get(ILanguageModelToolsService));
				accessor.get(ILogService).info(`[AnyAgentDevTool] Agent Central tools (${ids.length}): ${JSON.stringify(ids)}`);
				accessor.get(INotificationService).info(localize('devListAgentCentralToolsDone', "Agent Central has {0} tools: {1}", ids.length, ids.join(', ')));
				return ids;
			}
		}));
	}
}

registerWorkbenchContribution2(AgentCentralToolsDevContribution.ID, AgentCentralToolsDevContribution, WorkbenchPhase.Eventually);
