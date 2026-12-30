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
import { FOLDER_ARGS, placeOutsideAll, plainPath, realPlace, TICKET_REF_ARGS } from '../../aiAgent/common/realPlaces.js';
import { runToolHelp, TOOL_HELP_TOOL } from '../../aiAgent/common/toolSlim.js';
import { ILanguageModelToolsService } from '../../chat/common/tools/languageModelToolsService.js';
import { TicketDataEngine } from '../../workspacesExplorer/browser/tools/ticketDataEngine.js';
import { IWorkspacesExplorerService } from '../../workspacesExplorer/common/workspacesExplorer.js';
import { IWorkflowExecutionService } from '../../workflowsManager/common/workflowExecutionService.js';
import { IHiddenPlace, TICKET_ID, withoutHiddenPlaces } from '../common/hiddenPlaces.js';
import { checkedArgs, mayUse, McpServerAccess, toMcpTools, toolPool } from '../common/mcpServerTools.js';

const WHO = 'Another AI app';
const NOT_OPEN = 'Not run: this place is outside of the workspaces the user has in AnyAgent. Use a ticket or folder of one of them (anyagent_list_workspaces).';
const LIST_UNREADABLE = 'Not run: Any Agent cannot read its list of protected locations, so nothing of the workspaces is given out. Tell the user: restart Any Agent; if that does not help, remove the locations in Settings > Workspace Permissions and add them again.';
/** Tools that work in no workspace. */
const NO_PLACE = new Set(['anyagent_list_workspaces', 'anyagent_list_components', 'anyagent_get_component_spec']);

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
		// (the list of workspaces shows names and paths: it needs the protected locations too)
		if ((tool === 'anyagent_list_workspaces' || !NO_PLACE.has(tool)) && !await this._permissions.protectedListReadable()) {
			return refused(LIST_UNREADABLE);
		}
		const open = await this._open();
		const place = await this._place(tool, checked.args, open);
		if (hasKey(place, { refused: true })) {
			return refused(place.refused);
		}
		const hidden = await this._hidden(open);
		if (token.isCancellationRequested) {
			return refused('Cancelled before it ran.');
		}
		const result = await this._tools.invokeTool({ callId: generateUuid(), toolId: tool, parameters: place.args, context: undefined }, async text => Math.ceil(text.length / 4), token);
		const text = result.content?.map(c => c.kind === 'text' ? c.value : '').join('\n') ?? '';
		const error = result.toolResultError ? (typeof result.toolResultError === 'string' ? result.toolResultError : 'The tool failed.') : undefined;
		return {
			text: maskToolText(withoutHiddenPlaces(await this._oldRuns.answer(text || `Error: ${error ?? 'the tool gave no answer.'}`, place.args), hidden)),
			isError: !!error || /^\s*\{\s*"success"\s*:\s*false\b/.test(text)
		};
	}

	private _pool(access: McpServerAccess) {
		return toolPool(access, id => this._tools.getTool(id));
	}

	/** Only places in the user's open workspaces, and none that is protected: not the workspace, not the ticket or folder. */
	private async _place(tool: string, args: Record<string, unknown>, open: readonly string[]): Promise<{ readonly args: Record<string, unknown> } | { readonly refused: string }> {
		if (NO_PLACE.has(tool)) {
			return { args };
		}
		const text = (v: unknown) => typeof v === 'string' ? v : undefined;
		const engine = this._engine ??= this._instantiation.createInstance(TicketDataEngine);
		// A run is told by its number only: the workflow it belongs to is the place.
		const run = tool === 'anyagent_get_workflow_state' && text(args.run_id) ? this._instantiation.invokeFunction(a => a.get(IWorkflowExecutionService)).getRun(text(args.run_id)!.trim()) : undefined;
		const named = run ? { ...args, workflow_uri: args.workflow_uri ?? run.workflowUri } : args;
		const root = (await engine.findWorkspaceUri(text(args.workspace_id) ?? text(args.workspace_uri), text(args.ticket_id)).catch(() => undefined))?.fsPath;
		if (!root) {
			return { refused: NOT_OPEN };
		}
		const realpath = (p: string) => this._realpath(p);
		const findTicket = async (ref: string) => (await engine.resolveTicketPaths(URI.file(root), ref).catch(() => undefined))?.folderUri.fsPath;
		const place = await placeOutsideAll({ root, realpath, findTicket }, tool, named, open);
		if (place.folder) {
			return { refused: NOT_OPEN };
		}
		const used = [root];
		for (const key of TICKET_REF_ARGS) {
			for (const ref of [place.args[key]].flat()) {
				if (typeof ref !== 'string' || !ref.trim()) {
					continue;
				}
				const found = await findTicket(ref.trim());
				if (found) {
					used.push(found);
				}
				// (a path is checked as it is written too, also when no ticket is there: full, or below the workspace)
				if (ref.includes('/')) {
					const full = plainPath(ref);
					used.push(URI.joinPath(URI.file(root), ref.trim()).fsPath, ...(full ? [full] : []));
				}
			}
		}
		for (const key of FOLDER_ARGS) {
			const value = text(place.args[key]);
			if (value) {
				used.push(plainPath(value) ?? URI.joinPath(URI.file(root), value).fsPath);
			}
		}
		const change = !mayUse(tool, 'read');
		for (const path of used) {
			for (const p of new Set([path, await realPlace({ realpath }, path)])) {
				if (await this._permissions.protectedHit(p, [], WHO, undefined, change ? 'change' : 'read', undefined, true)) {
					return { refused: PROTECTED_PLACE_TEXT };
				}
			}
		}
		return { args: run ? args : place.args };
	}

	private async _realpath(path: string): Promise<string | undefined> {
		try {
			return (await this._files.realpath(URI.file(path)))?.fsPath;
		} catch {
			return undefined;
		}
	}

	private async _open(): Promise<string[]> {
		return ((await this._workspaces.getWorkspaces()) ?? []).filter(w => w.uri?.scheme === 'file').map(w => w.uri.fsPath);
	}

	/** The places the user protected in the open workspaces, and protected workspaces themselves. */
	private async _hidden(open: readonly string[]): Promise<IHiddenPlace[]> {
		if (this._permissions.hasNoEntries()) {
			return [];
		}
		const hidden: IHiddenPlace[] = [];
		for (const path of open) {
			const real = await this._realpath(path) ?? path;
			if (await this._permissions.protectedHit(real, [], WHO, undefined, 'read', undefined, true)) {
				hidden.push({ root: path, paths: [path, real] });
				continue;
			}
			for (const hit of await this._permissions.protectedEntriesInside(real, [], true, undefined, undefined, true)) {
				if (!hit.builtIn) {
					const inner = hit.path.toLowerCase().startsWith(real.toLowerCase() + '/') ? hit.path.slice(real.length) : undefined;
					hidden.push({ root: path, paths: [hit.path, ...(inner ? [path + inner, real + inner] : [])], tickets: await this._ticketsIn(URI.file(hit.path)) });
				}
			}
		}
		return hidden;
	}

	/** The IDs of the tickets inside a folder (a ticket's folder has its ID as name). */
	private async _ticketsIn(folder: URI): Promise<string[]> {
		const children = (await this._files.resolve(folder).catch(() => undefined))?.children ?? [];
		const found = await Promise.all(children.filter(c => c.isDirectory && !c.isSymbolicLink && TICKET_ID.test(c.name)).map(async c => [c.name, ...await this._ticketsIn(c.resource)]));
		return found.flat();
	}
}
