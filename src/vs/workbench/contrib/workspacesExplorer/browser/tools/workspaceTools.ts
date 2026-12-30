/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { basename } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { IPathService } from '../../../../services/path/common/pathService.js';
import { IViewsService } from '../../../../services/views/common/viewsService.js';
import { CountTokensCallback, IPreparedToolInvocation, IToolData, IToolImpl, IToolInvocation, IToolInvocationPreparationContext, IToolResult, ToolDataSource, ToolProgress } from '../../../chat/common/tools/languageModelToolsService.js';
import { expandHomePath } from '../../../customModules/common/anyagentGlobalPaths.js';
import { DEFAULT_TICKET_STATUS_INFO } from '../../common/templateStatuses.js';
import { parseWorkspaceFolderFacts, WORKSPACE_MARKER_FILES } from '../../common/workspaceAddExisting.js';
import { toWorkspaceRequestOutcome } from '../../common/workspaceRequests.js';
import { IWorkspacesExplorerService } from '../../common/workspacesExplorer.js';
import { revealWorkspaceInPane } from '../workspaceRevealInPane.js';

// CI-113: the AI creates a workspace or adds an existing one, and it shows up in the Workspaces pane right away.

export const ListWorkspacesToolId = 'anyagent_list_workspaces';
export const CreateWorkspaceToolId = 'anyagent_create_workspace';
export const AddExistingWorkspaceToolId = 'anyagent_add_existing_workspace';

/** The services the workspace tools use (the real ones in the app; small fakes in unit tests). */
export interface IWorkspaceToolServices {
	readonly workspacesExplorerService: Pick<IWorkspacesExplorerService, 'getWorkspaces' | 'createWorkspace' | 'addExistingWorkspace' | 'readWorkspaceCodeFromFiles' | 'getActiveUserEmail'>;
	readonly fileService: Pick<IFileService, 'stat' | 'exists' | 'readFile'>;
	readonly pathService: Pick<IPathService, 'userHome'>;
	/** Shows the workspace card in the Workspaces pane (opens the view); undefined in tests. */
	readonly viewsService?: IViewsService;
}

function toolResult(data: unknown, message?: string): IToolResult {
	return {
		content: [{ kind: 'text', value: typeof data === 'string' ? data : JSON.stringify(data, undefined, 2) }],
		toolResultMessage: message
	};
}

function toolError(errorMessage: string, data?: object): IToolResult {
	return {
		content: [{ kind: 'text', value: JSON.stringify({ error: errorMessage, ...data }, undefined, 2) }],
		toolResultError: errorMessage,
		toolResultMessage: `Error: ${errorMessage}`
	};
}

function errorText(err: unknown): string {
	const message = (err as { message?: unknown } | undefined)?.message;
	return message ? String(message) : String(err);
}

/** An absolute folder path (or `~/...`, `file://...`) as a file URI; undefined for a relative path. */
export function resolveToolFolderPath(raw: unknown, homePath: string): URI | undefined {
	if (typeof raw !== 'string' || !raw.trim()) {
		return undefined;
	}
	const value = raw.trim();
	if (value.startsWith('file://')) {
		return URI.parse(value);
	}
	const expanded = expandHomePath(value, homePath);
	if (expanded.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(expanded)) {
		return URI.file(expanded);
	}
	return undefined;
}

/** The code the Create Workspace dialog pre-fills from the name: letters / digits upper-cased, first 5 (when there are 3 or more). */
export function defaultWorkspaceCode(name: string): string | undefined {
	const clean = name.toUpperCase().replace(/[^A-Z0-9]/g, '');
	return clean.length >= 3 ? clean.slice(0, 5) : undefined;
}

async function isWorkspaceFolder(services: IWorkspaceToolServices, folder: URI): Promise<boolean> {
	for (const segments of WORKSPACE_MARKER_FILES) {
		try {
			const text = (await services.fileService.readFile(URI.joinPath(folder, ...segments))).value.toString();
			if (parseWorkspaceFolderFacts(text).isWorkspace) {
				return true;
			}
		} catch {
			// missing: next marker file
		}
	}
	return false;
}

async function reveal(services: IWorkspaceToolServices, uri: URI): Promise<boolean> {
	if (!services.viewsService) {
		return false;
	}
	try {
		return await revealWorkspaceInPane(services.viewsService, uri, true);
	} catch {
		return false;
	}
}

function workspaceEntry(name: string, code: string | undefined, uri: URI) {
	return { name, code: code ?? null, workspace_id: code ? `${code}-0000` : null, path: uri.fsPath };
}

// -------------------------------------------------------------
// anyagent_list_workspaces
// -------------------------------------------------------------
export class ListWorkspacesTool implements IToolImpl {

	constructor(private readonly services: IWorkspaceToolServices) { }

	getToolData(): IToolData {
		return {
			id: ListWorkspacesToolId,
			toolReferenceName: 'listWorkspaces',
			displayName: localize('workspace.tool.list.displayName', "List Workspaces"),
			userDescription: localize('workspace.tool.list.userDescription', "List the workspaces in the Workspaces pane"),
			modelDescription: 'List the workspaces shown in the user\'s Workspaces pane (Managed Workspaces), each with its name, code (the ticket ID prefix, e.g. STOCK), workspace_id (code-0000, what the ticket tools take as workspace_id) and absolute folder path. Use it to check whether a workspace is already listed before creating or adding one, and to find the workspace_id for anyagent_create_ticket. A workspace whose folder no longer exists on disk is listed with missing: true and missing_reason (the Workspaces pane no longer shows it).',
			source: ToolDataSource.Internal,
			canBeReferencedInPrompt: true,
			icon: Codicon.listFlat,
			inputSchema: { type: 'object', properties: {} }
		};
	}

	async prepareToolInvocation(_context: IToolInvocationPreparationContext, _token: CancellationToken): Promise<IPreparedToolInvocation> {
		return {
			invocationMessage: localize('workspace.tool.list.invoking', "Listing workspaces..."),
			pastTenseMessage: localize('workspace.tool.list.done', "Listed workspaces")
		};
	}

	async invoke(_invocation: IToolInvocation, _countTokens: CountTokensCallback, _progress: ToolProgress, _token: CancellationToken): Promise<IToolResult> {
		try {
			// CI-136: also the workspaces whose folder was found gone (missing: true)
			const items = await this.services.workspacesExplorerService.getWorkspaces({ includeMissing: true });
			const workspaces = items.map(w => ({
				...workspaceEntry(w.name, w.code ? w.code.toUpperCase() : undefined, w.uri),
				...(w.isMissing ? { missing: true, missing_reason: w.missingReason ?? null } : {})
			}));
			return toolResult({ count: workspaces.length, workspaces }, `${workspaces.length} workspace(s) in the Workspaces pane`);
		} catch (err) {
			return toolError(errorText(err));
		}
	}
}

// -------------------------------------------------------------
// anyagent_create_workspace
// -------------------------------------------------------------
export class CreateWorkspaceTool implements IToolImpl {

	constructor(private readonly services: IWorkspaceToolServices) { }

	getToolData(): IToolData {
		return {
			id: CreateWorkspaceToolId,
			toolReferenceName: 'createWorkspace',
			displayName: localize('workspace.tool.create.displayName', "Create Workspace"),
			userDescription: localize('workspace.tool.create.userDescription', "Create a new workspace and show it in the Workspaces pane"),
			modelDescription: 'Create a NEW AnyAgent workspace exactly like the Create Workspace dialog: a folder named after the workspace (characters other than letters, digits, _ and - become -) is created inside parent_folder with the standard .agents files (ticket.md, README.md, instruction.md, worklog.md), and the workspace is added to the user\'s Workspaces pane and shown there right away. If that folder already is a workspace, it is only added to the list (its files are not changed). The code is the ticket ID prefix of the workspace (default: the first 5 letters / digits of the name, upper case); it must not be the code of a workspace already in the list. Returns name, code, workspace_id (code-0000) and path; then create its tickets with anyagent_create_ticket using that workspace_id. To add a workspace folder that already exists elsewhere, use anyagent_add_existing_workspace instead.',
			source: ToolDataSource.Internal,
			canBeReferencedInPrompt: true,
			icon: Codicon.newFolder,
			inputSchema: {
				type: 'object',
				properties: {
					name: {
						type: 'string',
						description: 'Workspace name and title, e.g. \'Stock Research\' (folder \'Stock-Research\').'
					},
					parent_folder: {
						type: 'string',
						description: 'Absolute path of an EXISTING folder the workspace folder is created in, e.g. \'/Users/you/Documents\' (\'~/Documents\' also works).'
					},
					code: {
						type: 'string',
						description: 'Optional workspace code (letters and digits, upper case), the prefix of its ticket IDs, e.g. \'STOCK\'. Default: from the name.'
					},
					description: {
						type: 'string',
						description: 'Optional description of the workspace.'
					}
				},
				required: ['name', 'parent_folder']
			}
		};
	}

	async prepareToolInvocation(context: IToolInvocationPreparationContext, _token: CancellationToken): Promise<IPreparedToolInvocation> {
		const name = String(context.parameters?.name ?? '');
		return {
			invocationMessage: localize('workspace.tool.create.invoking', "Creating workspace {0}...", name),
			pastTenseMessage: localize('workspace.tool.create.done', "Created workspace {0}", name)
		};
	}

	async invoke(invocation: IToolInvocation, _countTokens: CountTokensCallback, _progress: ToolProgress, _token: CancellationToken): Promise<IToolResult> {
		try {
			const params = (invocation.parameters ?? {}) as { name?: unknown; parent_folder?: unknown; code?: unknown; description?: unknown };
			const name = typeof params.name === 'string' ? params.name.trim() : '';
			if (!name || !/[a-zA-Z0-9]/.test(name)) {
				return toolError('\'name\' is required and must contain letters or digits.');
			}
			const parent = resolveToolFolderPath(params.parent_folder, this.services.pathService.userHome({ preferLocal: true }).fsPath);
			if (!parent) {
				return toolError('\'parent_folder\' must be an absolute folder path, e.g. /Users/you/Documents.');
			}
			try {
				const stat = await this.services.fileService.stat(parent);
				if (!stat.isDirectory) {
					return toolError(`'${parent.fsPath}' is a file, not a folder.`);
				}
			} catch {
				return toolError(`The parent folder '${parent.fsPath}' does not exist. Ask the user where to create the workspace, or pick an existing folder.`);
			}
			const rawCode = typeof params.code === 'string' ? params.code.toUpperCase().replace(/[^A-Z0-9]/g, '') : '';
			if (typeof params.code === 'string' && params.code.trim() && !rawCode) {
				return toolError('\'code\' must contain letters or digits, e.g. \'STOCK\'.');
			}
			const code = rawCode || defaultWorkspaceCode(name);
			const target = URI.joinPath(parent, name.replace(/[^a-zA-Z0-9_-]/g, '-'));
			const targetIsWorkspace = await this.services.fileService.exists(target) && await isWorkspaceFolder(this.services, target);
			if (!targetIsWorkspace && code) {
				// the same check as Add Existing Workspace: two workspaces with one code would give their tickets the same IDs
				const clash = (await this.services.workspacesExplorerService.getWorkspaces()).find(w => !w.isMissing && (w.code ?? '').toUpperCase() === code);
				if (clash) {
					return toolError(`The code ${code} is already used by the workspace '${clash.name}' (${clash.uri.fsPath}). Pass another code.`, { conflicts_with: clash.uri.fsPath });
				}
			}
			const res = await this.services.workspacesExplorerService.createWorkspace({
				name,
				title: name,
				workspaceId: code ? `${code}-0000` : undefined,
				targetParentUri: parent,
				description: typeof params.description === 'string' ? params.description.trim() : '',
				code,
				type: 'workspace',
				status: DEFAULT_TICKET_STATUS_INFO.initialStatus,
				labelDefinitions: [],
				priority: 'Medium',
				createdBy: 'AI Agent'
			});
			const finalCode = (await this.services.workspacesExplorerService.readWorkspaceCodeFromFiles(res.uri)) ?? code;
			const shown = await reveal(this.services, res.uri);
			const status = res.registeredOnly ? 'registered' : 'created';
			const message = res.registeredOnly
				? `'${res.uri.fsPath}' already was a workspace: it was added to the Workspaces pane, its files were not changed.`
				: `Workspace '${name}' was created at '${res.uri.fsPath}' and added to the Workspaces pane.`;
			return toolResult({ status, message, workspace: workspaceEntry(name, finalCode, res.uri), shown_in_pane: shown }, message);
		} catch (err) {
			return toolError(errorText(err));
		}
	}
}

// -------------------------------------------------------------
// anyagent_add_existing_workspace
// -------------------------------------------------------------
export class AddExistingWorkspaceTool implements IToolImpl {

	constructor(private readonly services: IWorkspaceToolServices) { }

	getToolData(): IToolData {
		return {
			id: AddExistingWorkspaceToolId,
			toolReferenceName: 'addExistingWorkspace',
			displayName: localize('workspace.tool.addExisting.displayName', "Add Existing Workspace"),
			userDescription: localize('workspace.tool.addExisting.userDescription', "Add a workspace folder that already exists to the Workspaces pane"),
			modelDescription: 'Add a workspace folder that ALREADY EXISTS on disk (its .agents/ticket.md says Ticket Type workspace) to the user\'s Workspaces pane, like "Add Existing Workspace...". No file inside the folder is written; the workspace is shown in the pane right away. Refused (status error, with the reason): a folder that is not a workspace (a workspace one level up or down is named as suggestion_path), a folder inside or around a workspace already in the list, a code already used by a listed workspace. A workspace already in the list is just shown (status ok, outcome alreadyListed). Returns status, outcome, message, and the workspace name, code, workspace_id and path.',
			source: ToolDataSource.Internal,
			canBeReferencedInPrompt: true,
			icon: Codicon.folderLibrary,
			inputSchema: {
				type: 'object',
				properties: {
					folder_path: {
						type: 'string',
						description: 'Absolute path of the workspace folder (the one that contains .agents), e.g. \'/Users/you/Documents/Stock_Research_WSP/Stock-Research\'.'
					}
				},
				required: ['folder_path']
			}
		};
	}

	async prepareToolInvocation(context: IToolInvocationPreparationContext, _token: CancellationToken): Promise<IPreparedToolInvocation> {
		const folder = String(context.parameters?.folder_path ?? '');
		return {
			invocationMessage: localize('workspace.tool.addExisting.invoking', "Adding workspace {0}...", folder),
			pastTenseMessage: localize('workspace.tool.addExisting.done', "Added workspace {0}", folder)
		};
	}

	async invoke(invocation: IToolInvocation, _countTokens: CountTokensCallback, _progress: ToolProgress, _token: CancellationToken): Promise<IToolResult> {
		try {
			const params = (invocation.parameters ?? {}) as { folder_path?: unknown };
			const folder = resolveToolFolderPath(params.folder_path, this.services.pathService.userHome({ preferLocal: true }).fsPath);
			if (!folder) {
				return toolError('\'folder_path\' must be the absolute path of the workspace folder.');
			}
			try {
				const stat = await this.services.fileService.stat(folder);
				if (!stat.isDirectory) {
					return toolError(`'${folder.fsPath}' is a file, not a folder. Give the workspace folder (the one that contains .agents).`);
				}
			} catch {
				return toolError(`The folder '${folder.fsPath}' does not exist.`);
			}
			const res = await this.services.workspacesExplorerService.addExistingWorkspace(folder);
			const { status, outcome } = toWorkspaceRequestOutcome(res.decision);
			const data: Record<string, unknown> = { status, outcome, message: res.message.message };
			if (status === 'ok') {
				const uri = res.workspaceUri ?? folder;
				data.workspace = workspaceEntry(res.title ?? basename(uri), res.code, uri);
				data.shown_in_pane = await reveal(this.services, uri);
				return toolResult(data, res.message.message);
			}
			if (res.workspaceUri) {
				data.conflicts_with = res.workspaceUri.fsPath;
			}
			if (res.suggestion) {
				data.suggestion_path = res.suggestion.uri.fsPath;
			}
			return toolError(res.message.message, data);
		} catch (err) {
			return toolError(errorText(err));
		}
	}
}
