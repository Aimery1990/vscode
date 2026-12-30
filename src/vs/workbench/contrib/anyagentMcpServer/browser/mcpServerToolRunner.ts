/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { hasKey } from '../../../../base/common/types.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IMcpServerTool, IMcpServerToolResult } from '../../../../platform/anyagentMcpServer/common/anyagentMcpServer.js';
import { IAgentPermissionsService } from '../../aiAgent/browser/agentPermissionsService.js';
import { IOldRunProtection } from '../../aiAgent/browser/oldRunProtection.js';
import { maskToolText } from '../../aiAgent/browser/runLogProtection.js';
import { PROTECTED_PLACE_TEXT } from '../../aiAgent/common/aiAgentGuard.js';
import { placeOutsideAll } from '../../aiAgent/common/realPlaces.js';
import { runToolHelp, TOOL_HELP_TOOL } from '../../aiAgent/common/toolSlim.js';
import { ILanguageModelToolsService } from '../../chat/common/tools/languageModelToolsService.js';
import { TicketDataEngine } from '../../workspacesExplorer/browser/tools/ticketDataEngine.js';
import { IWorkspacesExplorerService } from '../../workspacesExplorer/common/workspacesExplorer.js';
import { checkedArgs, mayUse, McpServerAccess, toMcpTools, toolPool } from '../common/mcpServerTools.js';

const refused = (text: string): IMcpServerToolResult => ({ text, isError: true });

/**
 * CI-312: runs the tools for AI apps outside AnyAgent. The same tools as Agent Central, with its checks (only open
 * workspaces, protected locations, secrets), but stricter: nobody is asked here and nothing the user allowed Agent
 * Central counts, so what would need a question is not done.
 */
export class McpServerToolRunner extends Disposable {
	private _engine: TicketDataEngine | undefined;

	constructor(
		@ILanguageModelToolsService private readonly _tools: ILanguageModelToolsService,
		@IWorkspacesExplorerService private readonly _workspaces: IWorkspacesExplorerService,
		@IFileService private readonly _files: IFileService,
		@IAgentPermissionsService private readonly _permissions: IAgentPermissionsService,
		@IOldRunProtection private readonly _oldRuns: IOldRunProtection,
		@IInstantiationService private readonly _instantiation: IInstantiationService,
	) {
		super();
	}

	list(access: McpServerAccess): IMcpServerTool[] {
		return toMcpTools(this._pool(access));
	}

	async run(access: McpServerAccess, tool: string, given: Record<string, unknown>, app: string, token: CancellationToken): Promise<IMcpServerToolResult> {
		if (access === 'off') {
			return refused('Not run: the user turned off "Let other AI apps use Any Agent" in Settings > MCP Servers.');
		}
		if (tool === TOOL_HELP_TOOL) {
			return runToolHelp(given, this._pool(access), new Set());
		}
		if (!mayUse(tool, access)) {
			return refused(mayUse(tool, 'create')
				? 'Not run: the user allows other AI apps only to read. The user can change it in Settings > MCP Servers > "Let other AI apps use Any Agent".'
				: `There is no tool "${tool.slice(0, 80)}" here.`);
		}
		const data = this._tools.getTool(tool);
		if (!data) {
			return refused('AnyAgent is still starting. Try again in a moment.');
		}
		const checked = checkedArgs(tool, given);
		if (hasKey(checked, { refused: true })) {
			return refused(checked.refused);
		}
		const place = await this._place(tool, checked.args);
		if (hasKey(place, { refused: true })) {
			return refused(place.refused);
		}
		if (token.isCancellationRequested) {
			return refused('Cancelled before it ran.');
		}
		const result = await this._tools.invokeTool({ callId: generateUuid(), toolId: tool, parameters: place.args, context: undefined }, async text => Math.ceil(text.length / 4), token);
		const text = result.content?.map(c => c.kind === 'text' ? c.value : '').join('\n') ?? '';
		const error = result.toolResultError ? (typeof result.toolResultError === 'string' ? result.toolResultError : 'The tool failed.') : undefined;
		return {
			text: maskToolText(await this._oldRuns.answer(text || `Error: ${error ?? 'the tool gave no answer.'}`, place.args)),
			isError: !!error || /^\s*\{\s*"success"\s*:\s*false\b/.test(text)
		};
	}

	private _pool(access: McpServerAccess) {
		return toolPool(access, id => this._tools.getTool(id));
	}

	/** Only places in the user's open workspaces, and none that is protected. */
	private async _place(tool: string, args: Record<string, unknown>): Promise<{ readonly args: Record<string, unknown> } | { readonly refused: string }> {
		this._engine ??= this._instantiation.createInstance(TicketDataEngine);
		const text = (v: unknown) => typeof v === 'string' ? v : undefined;
		const root = (await this._engine.findWorkspaceUri(text(args.workspace_id) ?? text(args.workspace_uri), text(args.ticket_id)).catch(() => undefined))?.fsPath;
		if (!root) {
			return { args };
		}
		const open = ((await this._workspaces.getWorkspaces()) ?? []).filter(w => w.uri?.scheme === 'file').map(w => w.uri.fsPath);
		const realpath = async (p: string) => { try { return (await this._files.realpath(URI.file(p)))?.fsPath; } catch { return undefined; } };
		const place = await placeOutsideAll({ root, realpath, findTicket: async () => undefined }, tool, args, open);
		if (place.folder) {
			return { refused: 'Not run: this place is outside of the workspaces the user has in AnyAgent. Use a ticket or folder of one of them (anyagent_list_workspaces).' };
		}
		const hit = await this._permissions.protectedHit(await realpath(root) ?? root, [], 'Another AI app', undefined, mayUse(tool, 'read') ? 'read' : 'change', undefined, true);
		return hit ? { refused: PROTECTED_PLACE_TEXT } : { args: place.args };
	}
}
