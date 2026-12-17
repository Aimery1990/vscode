/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { CountTokensCallback, ILanguageModelToolsService, IPreparedToolInvocation, IToolImpl, IToolInvocation, IToolInvocationPreparationContext, IToolResult, ToolDataSource, ToolProgress } from '../../chat/common/tools/languageModelToolsService.js';
import { CODING_TOOL_DEFS, ICodingToolDef } from '../common/codingTools.js';
import { CENTRAL_CODING_FOLDERS_SETTING, CENTRAL_CODING_SETTING, CodingToolsService, ICodingToolsService } from './codingToolsService.js';

/*
 * CI-188 (ANYAG-0829): the seven file and command tools are registered once as AnyAgent tools (Agent Central gives every
 * anyagent_* tool to its model; the AI Agent card gives them by its Files / Commands permissions and runs them with its
 * own allowed folders). Called here (not from a card), a tool uses Agent Central's setting and folders.
 */

registerSingleton(ICodingToolsService, CodingToolsService, InstantiationType.Delayed);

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
			default: 'off',
			scope: ConfigurationScope.APPLICATION,
			description: localize('anyagentAgentCentralCoding.mode', "What Agent Central may do with files and commands. Its folders: the open workspace folders, the workspace of the ticket it is focused on, and the folders under \"Agent Central: Coding Folders\". Files that likely hold secrets (.env, keys) are never used.")
		},
		[CENTRAL_CODING_FOLDERS_SETTING]: {
			type: 'array',
			items: { type: 'string' },
			default: [],
			scope: ConfigurationScope.APPLICATION,
			description: localize('anyagentAgentCentralCoding.folders', "More folders (full paths) Agent Central may use with files and commands.")
		}
	}
});

class CodingTool implements IToolImpl {
	constructor(private readonly def: ICodingToolDef, private readonly service: ICodingToolsService) { }

	async prepareToolInvocation(context: IToolInvocationPreparationContext, _token: CancellationToken): Promise<IPreparedToolInvocation> {
		const p = context.parameters as Record<string, unknown> | undefined;
		const what = String(p?.path ?? p?.command ?? p?.query ?? p?.folder ?? '');
		return { invocationMessage: `${this.def.displayName}: ${what}`, pastTenseMessage: `${this.def.displayName}: ${what}` };
	}

	async invoke(invocation: IToolInvocation, _countTokens: CountTokensCallback, _progress: ToolProgress, token: CancellationToken): Promise<IToolResult> {
		const ctx = await this.service.centralContext();
		const result = ctx
			? await this.service.run(this.def.id, (invocation.parameters ?? {}) as Record<string, unknown>, ctx, token)
			: { text: JSON.stringify({ success: false, error: `Not run: files and commands are off for Agent Central. Turn on "Agent Central: Files and Commands" in Settings.` }), isError: true };
		return { content: [{ kind: 'text', value: result.text }], ...(result.isError ? { toolResultError: JSON.parse(result.text).error ?? 'The tool failed.' } : {}) };
	}
}

export class CodingToolsContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.anyagentCodingTools';

	constructor(
		@ILanguageModelToolsService toolsService: ILanguageModelToolsService,
		@ICodingToolsService service: ICodingToolsService
	) {
		super();
		for (const def of CODING_TOOL_DEFS) {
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
				icon: def.id === 'anyagent_run_command' ? Codicon.terminal : Codicon.file,
				inputSchema: def.inputSchema
			}, new CodingTool(def, service)));
		}
	}
}

registerWorkbenchContribution2(CodingToolsContribution.ID, CodingToolsContribution, WorkbenchPhase.BlockRestore);
