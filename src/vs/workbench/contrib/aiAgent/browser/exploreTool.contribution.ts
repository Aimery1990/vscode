/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../base/common/codicons.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { ILanguageModelToolsService, IPreparedToolInvocation, IToolImpl, IToolInvocationPreparationContext, IToolResult, ToolDataSource } from '../../chat/common/tools/languageModelToolsService.js';
import { EXPLORE_TOOL, EXPLORE_TOOL_DEF } from '../common/exploreTool.js';

/*
 * CI-193 (ANYAG-0849): anyagent_explore is registered once as an AnyAgent tool so the one tool list (agentToolRegistry.ts)
 * has it for the AI Agent card and Agent Central alike. It only works inside a run: the card runner and Agent Central
 * run it themselves (browser/exploreRunner.ts) with their own model key, tools and folders. Called anywhere else it
 * says so.
 */

export const EXPLORE_OUTSIDE_RUN_ERROR = `${EXPLORE_TOOL} only works inside an AI Agent card run or an Agent Central answer with "Choose the model automatically by task" on.`;

class ExploreTool implements IToolImpl {
	async prepareToolInvocation(context: IToolInvocationPreparationContext): Promise<IPreparedToolInvocation> {
		const q = String((context.parameters as Record<string, unknown> | undefined)?.question ?? '');
		return { invocationMessage: `${EXPLORE_TOOL_DEF.displayName}: ${q}`, pastTenseMessage: `${EXPLORE_TOOL_DEF.displayName}: ${q}` };
	}

	async invoke(): Promise<IToolResult> {
		return { content: [{ kind: 'text', value: JSON.stringify({ success: false, error: EXPLORE_OUTSIDE_RUN_ERROR }) }], toolResultError: EXPLORE_OUTSIDE_RUN_ERROR };
	}
}

export class ExploreToolContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.anyagentExploreTool';

	constructor(@ILanguageModelToolsService toolsService: ILanguageModelToolsService) {
		super();
		if (!toolsService.getTool(EXPLORE_TOOL)) {
			this._register(toolsService.registerTool({
				id: EXPLORE_TOOL,
				toolReferenceName: EXPLORE_TOOL.replace(/^anyagent_/, ''),
				displayName: EXPLORE_TOOL_DEF.displayName,
				userDescription: EXPLORE_TOOL_DEF.use,
				modelDescription: EXPLORE_TOOL_DEF.description,
				source: ToolDataSource.Internal,
				canBeReferencedInPrompt: false,
				icon: Codicon.search,
				inputSchema: JSON.parse(JSON.stringify(EXPLORE_TOOL_DEF.inputSchema))
			}, new ExploreTool()));
		}
	}
}

registerWorkbenchContribution2(ExploreToolContribution.ID, ExploreToolContribution, WorkbenchPhase.BlockRestore);
