/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { ICustomField, normalizeNumberFieldValue } from '../../../entityPersistence/common/entityPersistence.js';
import { URI } from '../../../../../base/common/uri.js';
import { basename, dirname, isEqual, relativePath } from '../../../../../base/common/resources.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { IWorkspaceChildItem, IWorkspacesExplorerService } from '../../common/workspacesExplorer.js';
import { IAgentCredentialService, IAgentsManagerService, isNonChatModelId } from '../../../agentsManager/common/agentsManager.js';
import { AGENT_SYSTEM_PROMPT_KEY, AgentProfileField, agentProfileFieldOfPath, applyAgentProfileUpdate, IAgentModelPick, IAgentProfileUpdateResult } from '../../common/agentProfile.js';
import { agentModelChoices, isAgentTicketContent, syncAgentRegistry } from '../agentProfileOps.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { ISqliteTableOperationOptions, ISqliteTableOperationResult, ITicketWorkflowRuntimeService } from '../../../workflowsManager/browser/ticketWorkflowRuntime.js';
import { createPendingTableDbWrite, decideTableDbWrite, effectiveTableAutoWriteDb, IPendingTableDbWrite, isExplicitTableDbOperation, parsePendingTableDbWrites, pendingTableDbWriteMessage, planOperateTableDbWrite, rowsAfterConfirmedWrite, TableDbWriteState } from '../../../customModules/common/tableDbWrite.js';
import { findTemplateField, getTemplateFields, parseTemplateYaml } from '../../../customModules/common/templateYaml.js';
import { isSnapshotTicketType, moduleFromSnapshot, readTemplateSnapshot } from '../../../customModules/common/templateSnapshot.js';
import { deletedTemplateStatus, listAvailableTemplateLabels } from '../../../customModules/common/deletedTemplates.js';
import { getProgrammaticTicketTypeError, isFreestyleTicketType, readFreestyleSchema } from '../../../customModules/common/freestyleTicket.js';
import { isBuiltInTemplate } from '../../../customModules/common/builtInTemplates.js';
import { DEFAULT_TICKET_STATUS_INFO, ITicketStatusInfo } from '../../common/templateStatuses.js';
import { findStatusOption } from '../../common/ticketStatusPicker.js';
import { isSubWorkflowTicketType } from '../../../customModules/common/subWorkflowType.js';
import { escapeRegExpCharacters } from '../../../../../base/common/strings.js';
import { hasKey } from '../../../../../base/common/types.js';
import { TicketWorklogStorage } from '../ticketWorklogStorage.js';
import { readTicketFieldVersion, writeTicketFile } from '../ticketChangeRecorder.js';
import { readTicketFileResolved } from '../ticketFieldFiles.js';
import { ITicketChangeRecord, parseTicketChangeRecords, ticketChangeRecordMatchesField } from '../../common/ticketChangeLog.js';
import { IPathService } from '../../../../services/path/common/pathService.js';
import { coerceTicketLabelsInput, hasTicketLabel, isDefinedLabel, ITicketLabelDefinition } from '../../common/ticketLabels.js';
import { readTicketLabels, readTicketStatus, readTopLevelMetadata, setCurrentAiAgentLine, setTicketLabelsLine, setTicketStatusLine } from '../../common/workspaceLifecycle.js';
import { IParsedTicketMd, parseTicketMdForTools } from '../../common/ticketMdToolParse.js';
import { isIndependentValue, setIndependentFromParentLine } from '../../common/ticketFollowChildren.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { expandHomePath, getAnyAgentGlobalFolders, getRetiredGlobalWorkspaceCode, getRetiredGlobalWorkspaceMessage } from '../../../customModules/common/anyagentGlobalPaths.js';
import { decodeTicketDescription, readTicketBlockValue, readTicketReadmeDescription, replaceTicketBlockValue, replaceTicketReadmeDescription } from '../../common/ticketDescription.js';
import { normalizeItemLinesValue } from '../../common/textItems.js';
import { checkRunnableCardValue, isRunnableCardValueType } from '../../../customModules/common/ticketCardValues.js';
import { guardCanvasWrite } from '../../../workflowsManager/browser/workflowCanvasLockGuard.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { assertNoParentPath, assertNoUpdateStatusFromDependencies, computeTicketPath, parseTicketIdList, readInvalidRelationIds, ROOT_TICKET_PATH, TICKET_RELATION_FIELDS, TicketRelationField } from '../../common/ticketRelations.js';
import { TicketRelationOps } from '../ticketRelationOps.js';
import { readDependsOn } from '../../common/ticketDependencies.js';
import { coerceRunAfterInput, readRunAfterChildren, readRunAfterDependencies, setRunAfterChildrenLine, setRunAfterDependenciesLine } from '../../common/ticketAutoRun.js';
import { parseMultiselectValue, splitRangeValue, toNativeDateValue } from '../../../customModules/common/inputComponentDisplay.js';

/** Loosely-typed JSON object (tool parameters, parsed ticket values). */
type IJsonObject = { [key: string]: unknown };

/** Parsed `ticket.md` sections. */
/** `item.name || item.key || item.title` of a tool-provided JSON object. */
/** CI-64: an Independent from Parent input (boolean, or a Yes / No / On / Off / true / false string). */
/**
 * CI-130: `invalid_relations` of getTicketData's links: per field, the entries marked `(Invalid)` (their ticket was
 * deleted or removed). Only fields with such entries; nothing when there are none. They are never valid IDs.
 */
function invalidRelationsOf(ticketMd: string): { invalid_relations?: Partial<Record<TicketRelationField, string[]>> } {
	const out: Partial<Record<TicketRelationField, string[]>> = {};
	for (const field of TICKET_RELATION_FIELDS) {
		const ids = readInvalidRelationIds(ticketMd, field);
		if (ids.length > 0) {
			out[field] = ids;
		}
	}
	return Object.keys(out).length > 0 ? { invalid_relations: out } : {};
}

/** CI-132: the update paths of the run switches. */
const RUN_AFTER_DEPENDENCIES_PATHS = ['/Run After Dependencies', 'Run After Dependencies', '/Attributes/Run After Dependencies'];
const RUN_AFTER_CHILDREN_PATHS = ['/Run After Children', 'Run After Children', '/Attributes/Run After Children'];

function coerceIndependentInput(value: unknown): boolean {
	return typeof value === 'boolean' ? value : isIndependentValue(value === null || value === undefined ? '' : String(value));
}

function itemIdentity(item: object): unknown {
	const obj = item as IJsonObject;
	return obj.name || obj.key || obj.title;
}

/** Whether a tool-provided object looks like a file/attachment reference (has `name`, `file` or `uri`, own or inherited). */
function isAttachmentLike(obj: object): obj is { name?: unknown; file?: unknown; uri?: unknown } {
	return 'name' in obj || 'file' in obj || 'uri' in obj;
}

export interface IWorklogRecord {
	user_request: string;
	update_summary: string;
	update_details: string;
	update_conclusion: string;
	commit?: {
		repo?: string;
		branch?: string;
		commit_id?: string;
		comment?: string;
		committed_by?: string;
	} | null;
}

export interface ICreateTicketToolOptions {
	workspace_id: string;
	/** CI-126: the ID or Ticket Path of the ticket to create under; `/` for the workspace root (was `parent_path`). */
	parent_ticket: string;
	ticket_type: string;
	title: string;
	description?: string;
	status?: string;
	priority?: string;
	/** Label names (workspace labels; unknown names are kept and shown neutral). */
	labels?: string[];
	ticket_prompt?: string;
	assigned_agent?: string;
	link_to?: string;
	attachments?: string[];
	custom_values?: Record<string, unknown>;
	/** ticket_type "sub_workflow" only: optional definition (object or JSON text: name, nodes, links, inputs, outputs). */
	sub_workflow_definition?: unknown;
	worklog_record: IWorklogRecord;
}

/** How the engine treats a create / update call (not tool parameters). */
export interface ITicketWriteMode {
	/**
	 * CI-121: the input comes from an AI tool: its prose (Description, prompts, text / textarea card values) gets one list
	 * item per line ({@link normalizeItemLinesValue}); the result lists the normalized inputs in `text_normalized`.
	 */
	readonly normalizeAiText?: boolean;
}

export interface IDeleteTicketToolOptions {
	workspace_id: string;
	/** Ticket ID or Ticket Path (CI-126: no parent_path). */
	ticket_id: string;
	move_to_trash?: boolean;
	worklog_record: IWorklogRecord;
}

/** The AI tool name shown in lock warnings (CI-100). */
const DELETE_TICKET_TOOL_NAME = 'anyagent_delete_ticket';

export interface IUpdateTicketToolOptions {
	workspace_id: string;
	/** Ticket ID or Ticket Path (CI-126: no parent_path). */
	ticket_id: string;
	updates?: Record<string, unknown>;
	/** Replaces the ticket's labels (array of label names; [] clears them). */
	labels?: string[];
	/** CI-64: Independent from Parent (true: the ticket does not count toward its parent's completion). */
	independent_from_parent?: boolean;
	/** CI-132: Run After Dependencies (true: run this ticket after the tickets it depends on pass). */
	run_after_dependencies?: boolean;
	/** CI-132: Run After Children (true: run this ticket after its counted children pass). */
	run_after_children?: boolean;
	worklog_record: IWorklogRecord;
}

export interface IManageLinksToolOptions {
	workspace_id: string;
	source_ticket_ids: string[];
	action: 'add_links' | 'remove_links' | 'set_links';
	target_ticket_ids: string[];
	worklog_record: IWorklogRecord;
	/** `link` (default): Link To / Linked By. `depends_on` (CI-59): the sources' Depends On lists. */
	link_type?: 'link' | 'depends_on';
	/** CI-132: link_type depends_on only: sets the sources' Run After Dependencies switch. */
	run_after_dependencies?: boolean;
}

export interface IMoveTicketToolOptions {
	workspace_id: string;
	/** Ticket ID or Ticket Path of the ticket to move. */
	ticket_id: string;
	/** Ticket ID / Ticket Path of the new parent, or `/` for the workspace root. */
	target_parent_id: string;
	worklog_record?: IWorklogRecord;
}

export interface IGetTicketHistoryToolOptions {
	workspace_id: string;
	/** Ticket ID or Ticket Path (CI-126: no parent_path). */
	ticket_id: string;
	/** Only changes at or after this time (ISO date / date time). */
	since?: string;
	/** Only changes of this field (id such as `status` / `custom:Notes`, or label such as `Status` / `Notes`). */
	field?: string;
	/** Maximum number of change records (newest first). Default 50, max 500. */
	limit?: number;
	/** Also return the full old / new texts of large values (read from the field versions; requires `field`). */
	include_full_text?: boolean;
}

export interface ITicketHistoryChange extends ITicketChangeRecord {
	log_file: string;
	old_full_text?: string;
	new_full_text?: string;
}

export interface IQueryWorkspaceTreeToolOptions {
	workspace_id: string;
	parent_ticket_id?: string;
	query?: string;
	/** Only tickets carrying this label (case-insensitive). */
	label?: string;
	max_depth?: number;
}

/** The operations of anyagent_operate_ticket_table; any other value is an error. */
export const OPERATE_TICKET_TABLE_OPERATIONS = [
	'get_table',
	'define_columns',
	'insert_rows',
	'update_rows',
	'set_rows',
	'delete_rows',
	'clear_rows',
	'bind_sqlite',
	'save_to_sqlite',
	'update_in_sqlite',
	'load_from_sqlite',
	'delete_from_sqlite',
	'sql_query'
] as const;

export interface IOperateTicketTableToolOptions {
	workspace_id: string;
	/** Ticket ID or Ticket Path (CI-126: no parent_path). */
	ticket_id: string;
	table_field: string;
	operation: typeof OPERATE_TICKET_TABLE_OPERATIONS[number];
	columns?: Array<{
		name: string;
		dataType?: string;
		primaryKey?: boolean;
		nullable?: boolean;
		defaultValue?: string;
	}>;
	rows?: Array<Record<string, unknown>>;
	match_column?: string;
	match_value?: unknown;
	row_indices?: number[];
	db_path?: string;
	db_table_name?: string;
	auto_sync_db?: boolean;
	sync_sqlite?: boolean;
	sql_query?: string;
	worklog_record?: IWorklogRecord;
}

export interface ITicketResolvedPaths {
	folderUri: URI;
	ticketMdUri: URI;
	readmeMdUri: URI;
	instructionMdUri: URI;
	worklogMdUri: URI;
	ticketId: string;
	workspaceId: string;
	ticketType: string;
}

/**
 * CI-53: whether a ticket reference (an id or the last segment of a path) is an exact ticket ID such as `ANYAG-0003`
 * or `FNDJ1-0001`. An exact ID is never swapped for another ticket by title / sequence guessing.
 */
export function isExactTicketIdRef(ref: string): boolean {
	const segs = (ref || '').trim().split(/[/\\]/).filter(Boolean);
	const last = segs.length > 0 ? segs[segs.length - 1] : '';
	return /^[A-Za-z][A-Za-z0-9]*(?:[_-][A-Za-z0-9]+)*-\d{2,}$/.test(last);
}

/** The ticket ID a reference names (`/ANYAG-0001/ANYAG-0003` -> `ANYAG-0003`). */
function ticketIdOfRef(ref: string): string {
	const segs = (ref || '').trim().split(/[/\\]/).filter(Boolean);
	return segs.length > 0 ? segs[segs.length - 1] : (ref || '').trim();
}

/** The update paths anyagent_update_ticket writes (besides `/Custom/...`). CI-53: any other path is an error, not a silent no-op. */
const STANDARD_UPDATE_PATHS = [
	'/Title', 'Title', '/README/Title',
	'/Description', 'Description', '/README/Description',
	'/Status', '/Attributes/Status', 'Status',
	'/Priority', '/Attributes/Priority', 'Priority',
	'/Current AI Agent', '/Attributes/Current AI Agent',
	'/Instructions/Ticket Prompt', '/Ticket Prompt',
	'/Instructions/Ticket Type Prompt', '/Ticket Type Prompt',
	'/Instructions/Instruction Notes', '/Instruction Notes', '/Instructions'
];

/** CI-121: the standard update paths whose value is prose (AI input gets one list item per line). */
const PROSE_UPDATE_PATHS: ReadonlySet<string> = new Set([
	'/Description', 'Description', '/README/Description',
	'/Instructions/Ticket Prompt', '/Ticket Prompt',
	'/Instructions/Ticket Type Prompt', '/Ticket Type Prompt',
	'/Instructions/Instruction Notes', '/Instruction Notes', '/Instructions'
]);

/** The supported spelling of an update path (exact first, then case-insensitive), or undefined for an unknown path. */
/**
 * CI-126: an update path naming the ticket's place (Ticket Path) or a parent / child record (Parent Path, Sub Tickets,
 * Parent Ticket ...): never written by updateTicket (the folder is the truth; moveTicket moves a ticket).
 */
export function isTicketPlaceUpdatePath(rawPath: string): boolean {
	return /^\/?(attributes\/)?(ticket[\s_-]*path|parent[\s_-]*(path|ticket([\s_-]*(id|path))?)|sub[\s_-]*tickets?|children)\/?$/i.test(rawPath.trim());
}

/** CI-126: createTicket's `parent_path` was renamed (an error, not a hidden alias). */
export const PARENT_PATH_RENAMED_MESSAGE = 'parent_path was renamed: pass parent_ticket, the ID or Ticket Path of the ticket to create under (e.g. \'DEMO-0001\' or \'DEMO-0001/DEMO-0003\'), or \'/\' for the workspace root.';

/** CI-126: `/Parent Path` (any spelling) is no longer a readable field: the parent is the containing folder. */
function isRemovedParentPathField(fieldPath: string): boolean {
	return /^\/?(attributes\/)?parent[\s_-]*path\/?$/i.test(fieldPath.trim());
}

export function normalizeTicketUpdatePath(rawPath: string): string | undefined {
	const path = rawPath.trim();
	if (path.startsWith('/Custom/') || path.startsWith('Custom/')) {
		return path;
	}
	if (/^\/?custom\//i.test(path)) {
		return path.replace(/^\/?custom\//i, '/Custom/');
	}
	if (STANDARD_UPDATE_PATHS.includes(path)) {
		return path;
	}
	const lower = path.toLowerCase();
	return STANDARD_UPDATE_PATHS.find(p => p.toLowerCase() === lower);
}

export class TicketDataEngine {

	constructor(
		@IFileService private readonly fileService: IFileService,
		@IWorkspacesExplorerService private readonly workspacesExplorerService: IWorkspacesExplorerService,
		@IAgentsManagerService private readonly agentsManagerService: IAgentsManagerService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IPathService private readonly pathService: IPathService,
		@IStorageService private readonly storageService: IStorageService
	) {
		this.relationOps = new TicketRelationOps(fileService, workspacesExplorerService);
	}

	/** CI-118: the relation logic shared with the Workspaces UI (delete, links, move, check). */
	readonly relationOps: TicketRelationOps;

	/** A workspace given directly as a path: `file://...`, an absolute path, or `~/...` (expanded with the real user home). */
	private _resolveDirectWorkspacePath(workspaceId?: string): URI | undefined {
		const trimmedId = (workspaceId || '').trim();
		if (trimmedId.startsWith('file://')) {
			try {
				return URI.parse(trimmedId);
			} catch { }
		}
		if (trimmedId.startsWith('/') && trimmedId.length > 1) {
			return URI.file(trimmedId);
		}
		if (trimmedId.startsWith('~/')) {
			return URI.file(expandHomePath(trimmedId, this.pathService.userHome({ preferLocal: true }).fsPath));
		}
		return undefined;
	}

	/**
	 * Find the workspace root URI from workspace_id or active workspaces with smart matching
	 */
	public async findWorkspaceUri(workspaceId?: string, ticketId?: string): Promise<URI | undefined> {
		// 0. A direct path (absolute, file:// or ~/) first
		const directUri = this._resolveDirectWorkspacePath(workspaceId);
		if (directUri) {
			if (await this.fileService.exists(directUri)) {
				return directUri;
			}
		}

		const workspaces = (await this.workspacesExplorerService.getWorkspaces()) || [];

		// Ensure workspaces have their code populated if missing
		for (const w of workspaces) {
			if (!w.code) {
				try {
					w.code = await this.workspacesExplorerService.resolveEntityCode(w.uri);
				} catch { }
			}
		}

		// 0.5 The global GFLOW / GAGENT / GLOBAL workspaces were removed (CI-26). Old references to them fail with a
		// clear "not found" error, unless the user opened such a folder as a normal workspace with that code.
		for (const ref of [workspaceId, ticketId]) {
			const retiredCode = getRetiredGlobalWorkspaceCode(ref);
			if (ref && retiredCode && !workspaces.some(w => (w.code || '').replace(/-0000$/i, '').toUpperCase() === retiredCode)) {
				throw new Error(getRetiredGlobalWorkspaceMessage(ref, retiredCode));
			}
		}

		const trimmedId = (workspaceId || '').trim();

		// 1. If workspaceId is empty, default, or active-keyword, resolve to ticketId prefix or active/current workspace
		if (!trimmedId || trimmedId === 'current' || trimmedId === 'active' || trimmedId === 'default' || trimmedId === '/' || trimmedId === '.') {
			if (ticketId) {
				const ticketPrefixMatch = ticketId.trim().match(/^([A-Za-z0-9_-]+?)-\d+/);
				if (ticketPrefixMatch) {
					const prefix = ticketPrefixMatch[1].toLowerCase();
					const matchByPrefix = workspaces.find(w => (w.code || '').toLowerCase() === prefix);
					if (matchByPrefix) { return matchByPrefix.uri; }
				}
			}
			const current = workspaces.find(w => w.isCurrent) || workspaces[0];
			return current?.uri;
		}

		const lowerId = trimmedId.toLowerCase();
		const normId = lowerId.replace(/[\s_\-]+/g, '');
		const cleanCodeFromWsId = lowerId.replace(/-0000$/i, '').replace(/[\s_\-]+/g, '');

		// 2. Exact match (case-insensitive)
		let target = workspaces.find(w => {
			const wCode = (w.code || '').toLowerCase();
			const wId = (w.id || '').toLowerCase();
			const wName = (w.name || '').toLowerCase();
			return wCode === lowerId ||
				wId === lowerId ||
				wName === lowerId ||
				`${wCode}-0000` === lowerId ||
				wCode === cleanCodeFromWsId ||
				w.uri.fsPath.toLowerCase() === lowerId;
		});

		if (target) { return target.uri; }

		// 3. Normalized match (ignoring whitespace, underscores, hyphens)
		target = workspaces.find(w => {
			const normCode = (w.code || '').toLowerCase().replace(/[\s_\-]+/g, '');
			const normName = (w.name || '').toLowerCase().replace(/[\s_\-]+/g, '');
			const normIdStr = (w.id || '').toLowerCase().replace(/[\s_\-]+/g, '');
			return normCode === normId ||
				normName === normId ||
				normIdStr === normId ||
				`${normCode}0000` === normId ||
				normCode === cleanCodeFromWsId;
		});

		if (target) { return target.uri; }

		// 4. Substring / Prefix match
		target = workspaces.find(w => {
			const normCode = (w.code || '').toLowerCase().replace(/[\s_\-]+/g, '');
			const normName = (w.name || '').toLowerCase().replace(/[\s_\-]+/g, '');
			return (normId.length >= 3 && normName.includes(normId)) ||
				(normName.length >= 3 && normId.includes(normName)) ||
				(normCode.length >= 2 && normId.startsWith(normCode)) ||
				(normCode.length >= 2 && cleanCodeFromWsId.startsWith(normCode));
		});

		if (target) { return target.uri; }

		// 5. If ticketId is provided, try matching by ticket prefix (e.g. NEOWO-0006 -> NEOWO)
		if (ticketId) {
			const ticketPrefixMatch = ticketId.trim().match(/^([A-Za-z0-9_-]+?)-\d+/);
			if (ticketPrefixMatch) {
				const prefix = ticketPrefixMatch[1].toLowerCase().replace(/[\s_\-]+/g, '');
				target = workspaces.find(w => {
					const c = (w.code || '').toLowerCase().replace(/[\s_\-]+/g, '');
					const n = (w.name || '').toLowerCase().replace(/[\s_\-]+/g, '');
					return c === prefix || n.startsWith(prefix) || (prefix.length >= 3 && n.startsWith(prefix.slice(0, 3))) || (n.length >= 3 && prefix.startsWith(n.slice(0, 3)));
				});
				if (target) { return target.uri; }
			}
		}

		if (cleanCodeFromWsId && cleanCodeFromWsId.length >= 3) {
			target = workspaces.find(w => {
				const n = (w.name || '').toLowerCase().replace(/[\s_\-]+/g, '');
				return n.startsWith(cleanCodeFromWsId) || (cleanCodeFromWsId.length >= 3 && n.startsWith(cleanCodeFromWsId.slice(0, 3))) || (n.length >= 3 && cleanCodeFromWsId.startsWith(n.slice(0, 3)));
			});
			if (target) { return target.uri; }
		}

		// 5. STT Acoustic / Phonetic matching (handles speech-to-text confusions like "new" <-> "neo")
		const phoneticVariants = [
			normId.replace(/^new/, 'neo'),
			normId.replace(/newworkspace$/, 'neoworkspace'),
			normId.replace(/new/, 'neo')
		];

		for (const variant of phoneticVariants) {
			target = workspaces.find(w => {
				const normName = (w.name || '').toLowerCase().replace(/[\s_\-]+/g, '');
				const normCode = (w.code || '').toLowerCase().replace(/[\s_\-]+/g, '');
				return normName === variant || normCode === variant;
			});
			if (target) { return target.uri; }
		}

		// 6. Fuzzy Levenshtein Distance match (for acoustic / typo tolerance)
		const levenshtein = (a: string, b: string): number => {
			const matrix: number[][] = [];
			for (let i = 0; i <= b.length; i++) { matrix[i] = [i]; }
			for (let j = 0; j <= a.length; j++) { matrix[0][j] = j; }
			for (let i = 1; i <= b.length; i++) {
				for (let j = 1; j <= a.length; j++) {
					if (b.charAt(i - 1) === a.charAt(j - 1)) {
						matrix[i][j] = matrix[i - 1][j - 1];
					} else {
						matrix[i][j] = Math.min(matrix[i - 1][j - 1] + 1, matrix[i][j - 1] + 1, matrix[i - 1][j] + 1);
					}
				}
			}
			return matrix[b.length][a.length];
		};

		let bestMatch: typeof workspaces[0] | undefined = undefined;
		let minDistance = 999;
		for (const w of workspaces) {
			const normName = (w.name || '').toLowerCase().replace(/[\s_\-]+/g, '');
			const dist = levenshtein(normId, normName);
			if (dist <= 2 && dist < minDistance && normName.length >= 3) {
				minDistance = dist;
				bestMatch = w;
			}
		}

		if (bestMatch && minDistance <= 2) {
			return bestMatch.uri;
		}

		// 6.5 If ticketId is provided, scan all workspaces to see which one physically contains this ticket
		if (ticketId) {
			for (const w of workspaces) {
				try {
					const found = await this.resolveTicketPaths(w.uri, ticketId);
					if (found) {
						return w.uri;
					}
				} catch { }
			}
		}

		// 7. SAFETY: DO NOT silently fall back to workspaces[0]!
		// Throw an informative error listing all available workspaces so AI and user know exactly what exists
		const availableList = workspaces.map(w => `"${w.name}" (Code: ${w.code || 'N/A'})${w.isCurrent ? ' [Active]' : ''}`).join(', ');
		throw new Error(`Workspace '${workspaceId}' was not found. Currently available workspaces in AnyAgent are: [${availableList}]. Please specify one of these valid workspace names, or ask the user to clarify if unsure.`);
	}

	/**
	 * Find ticket folder by ticket ID or Ticket Path under workspace (CI-126: no parent path; a Ticket Path such as
	 * 'A-0001/A-0003' names the exact folder)
	 */
	public async resolveTicketPaths(workspaceUri: URI, ticketIdOrPath: string): Promise<ITicketResolvedPaths | undefined> {
		if (!ticketIdOrPath) {
			return undefined;
		}

		// 2. If ticketIdOrPath contains slashes (e.g. '/FNDJ1-0006/FNDJ1-0001' or 'FNDJ1-0006/FNDJ1-0001')
		if (ticketIdOrPath.includes('/')) {
			const cleanPath = ticketIdOrPath.startsWith('/') ? ticketIdOrPath.slice(1) : ticketIdOrPath;
			const directPathUri = URI.joinPath(workspaceUri, cleanPath);
			if (await this.fileService.exists(directPathUri)) {
				const paths = await this._checkFolderForTicketPaths(directPathUri);
				if (paths) { return paths; }
			}
		}

		// 3. Check if target is workspace root itself
		const wsTicketPaths = await this._checkFolderForTicketPaths(workspaceUri);
		if (wsTicketPaths && (wsTicketPaths.ticketId === ticketIdOrPath || ticketIdOrPath === 'root' || ticketIdOrPath === '/' || wsTicketPaths.workspaceId === ticketIdOrPath)) {
			return wsTicketPaths;
		}

		// 5. Direct folder check at root
		const directUri = URI.joinPath(workspaceUri, ticketIdOrPath);
		if (await this.fileService.exists(directUri)) {
			const paths = await this._checkFolderForTicketPaths(directUri);
			if (paths) { return paths; }
		}

		// 6. Recursive deep search across nested folders
		const deepUri = await this._findTicketFolderDeep(workspaceUri, ticketIdOrPath);
		if (deepUri) {
			const paths = await this._checkFolderForTicketPaths(deepUri);
			if (paths) { return paths; }
		}

		// 7. Fallback to explorer children scan
		const children = await this.workspacesExplorerService.scanWorkspaceChildren(workspaceUri, true);
		const found = this._findChildRecursively(children, ticketIdOrPath);
		if (found) {
			const paths = await this._checkFolderForTicketPaths(found.uri);
			if (paths) { return paths; }
		}

		// 8. Direct agents manager check if target matches a registered agent
		if (this.agentsManagerService) {
			try {
				const agents = await this.agentsManagerService.getAgents();
				const matchedAgent = agents.find(a => {
					const fName = a.folderPath ? a.folderPath.split(/[/\\]/).filter(Boolean).pop() : '';
					return (fName && fName === ticketIdOrPath) ||
						(a.id && a.id === ticketIdOrPath) ||
						(a.name && (a.name === ticketIdOrPath || a.name.toLowerCase() === ticketIdOrPath.toLowerCase()));
				});
				if (matchedAgent && matchedAgent.folderPath) {
					const agentFolderUri = URI.file(matchedAgent.folderPath);
					const paths = await this._checkFolderForTicketPaths(agentFolderUri);
					if (paths) { return paths; }
				}
			} catch { }
		}

		// 9. Intelligent Sequence / Type / Fuzzy matching (e.g. "job 0001", "job 1", "0001", "job-0001", "#1", title match).
		// CI-53: an exact ticket ID (e.g. ANYAG-0003) only matches that ID, never another ticket by title.
		const fuzzyMatched = await this._resolveTicketFuzzyOrSequence(workspaceUri, ticketIdOrPath, isExactTicketIdRef(ticketIdOrPath));
		if (fuzzyMatched) {
			return fuzzyMatched;
		}

		return undefined;
	}

	private async _collectAllWorkspaceTickets(workspaceUri: URI): Promise<Array<{
		paths: ITicketResolvedPaths;
		ticketId: string;
		ticketType: string;
		title: string;
		seqNumber?: number;
		code?: string;
	}>> {
		const results: Array<{
			paths: ITicketResolvedPaths;
			ticketId: string;
			ticketType: string;
			title: string;
			seqNumber?: number;
			code?: string;
		}> = [];
		const visitedFolders = new Set<string>();

		const scanDir = async (dirUri: URI, depth: number) => {
			if (depth > 6) { return; }
			const fsPath = dirUri.fsPath;
			if (visitedFolders.has(fsPath)) { return; }
			visitedFolders.add(fsPath);

			try {
				const stat = await this.fileService.resolve(dirUri);
				if (!stat.children) { return; }

				for (const child of stat.children) {
					if (!child.isDirectory || child.name.startsWith('.') || child.name.startsWith('~') || child.name === 'node_modules') {
						continue;
					}
					const paths = await this._checkFolderForTicketPaths(child.resource);
					if (paths) {
						let title = child.name;
						try {
							const readme = await this._safeRead(paths.readmeMdUri);
							const parsed = this._parseReadmeMd(readme);
							if (parsed.title) { title = parsed.title; }
						} catch { }

						let seqNumber: number | undefined;
						let code: string | undefined;
						const match = paths.ticketId.match(/^([A-Za-z0-9]+)[_\-]0*(\d+)$/);
						if (match) {
							code = match[1];
							seqNumber = parseInt(match[2], 10);
						}

						results.push({
							paths,
							ticketId: paths.ticketId,
							ticketType: paths.ticketType || '',
							title,
							seqNumber,
							code
						});
					}
					await scanDir(child.resource, depth + 1);
				}
			} catch { }
		};

		await scanDir(workspaceUri, 0);
		return results;
	}

	private async _resolveTicketFuzzyOrSequence(workspaceUri: URI, ticketIdOrPath: string, exactIdOnly = false): Promise<ITicketResolvedPaths | undefined> {
		const cleanInput = ticketIdOrPath.trim().replace(/^[/\\]+/, '');
		if (!cleanInput) { return undefined; }

		const allTickets = await this._collectAllWorkspaceTickets(workspaceUri);
		if (allTickets.length === 0) { return undefined; }

		const normInput = cleanInput.toLowerCase().replace(/[\s_\-]+/g, '');

		// Case 1: Type + Sequence Number (e.g. "job 0001", "job-0001", "job 1", "task 0002", "job0001")
		const typeSeqMatch = cleanInput.match(/^(job|task|note|workflow|project|case|agent|issue|analysis)[\s_\-]*0*(\d+)$/i);
		if (typeSeqMatch) {
			const targetType = typeSeqMatch[1].toLowerCase();
			const targetSeq = parseInt(typeSeqMatch[2], 10);
			const matched = allTickets.find(t =>
				t.ticketType.toLowerCase() === targetType && t.seqNumber === targetSeq
			);
			if (matched) { return matched.paths; }

			// Fallback: If type doesn't strictly match but seqNumber matches and there's only one
			const seqMatches = allTickets.filter(t => t.seqNumber === targetSeq);
			if (seqMatches.length === 1) { return seqMatches[0].paths; }
		}

		// Case 2: Pure sequence number (e.g. "0001", "1", "-0001", "#1")
		const pureSeqMatch = cleanInput.match(/^#?[_\-]?0*(\d+)$/);
		if (pureSeqMatch) {
			const targetSeq = parseInt(pureSeqMatch[1], 10);
			const seqMatches = allTickets.filter(t => t.seqNumber === targetSeq);
			if (seqMatches.length === 1) { return seqMatches[0].paths; }
			if (seqMatches.length > 1) {
				// Prefer top-level or job type
				const jobMatch = seqMatches.find(t => t.ticketType.toLowerCase() === 'job');
				if (jobMatch) { return jobMatch.paths; }
				return seqMatches[0].paths;
			}
		}

		// Case 3: Normalized ticket ID (e.g. "neowo0001", "neowo-1")
		const idMatch = allTickets.find(t => {
			const normTid = t.ticketId.toLowerCase().replace(/[\s_\-]+/g, '');
			return normTid === normInput;
		});
		if (idMatch) { return idMatch.paths; }
		if (exactIdOnly) { return undefined; }

		// Case 4: Title match (exact or substring)
		const titleMatch = allTickets.find(t =>
			t.title.toLowerCase() === cleanInput.toLowerCase() ||
			(cleanInput.length >= 4 && t.title.toLowerCase().includes(cleanInput.toLowerCase()))
		);
		if (titleMatch) { return titleMatch.paths; }

		return undefined;
	}

	private async _findTicketFolderDeep(baseUri: URI, ticketId: string, currentDepth: number = 0, maxDepth: number = 6): Promise<URI | undefined> {
		if (currentDepth >= maxDepth) { return undefined; }
		try {
			const stat = await this.fileService.resolve(baseUri);
			if (!stat.children) { return undefined; }

			// Check direct subdirectories at this level first
			for (const child of stat.children) {
				if (!child.isDirectory || child.name.startsWith('.') || child.name.startsWith('~') || child.name === 'node_modules') {
					continue;
				}
				if (child.name === ticketId) {
					return child.resource;
				}
				const paths = await this._checkFolderForTicketPaths(child.resource);
				if (paths && paths.ticketId === ticketId) {
					return child.resource;
				}
			}

			// Then recursively check deeper
			for (const child of stat.children) {
				if (!child.isDirectory || child.name.startsWith('.') || child.name.startsWith('~') || child.name === 'node_modules') {
					continue;
				}
				const found = await this._findTicketFolderDeep(child.resource, ticketId, currentDepth + 1, maxDepth);
				if (found) { return found; }
			}
		} catch { }
		return undefined;
	}

	private _findChildRecursively(children: IWorkspaceChildItem[], ticketId: string): IWorkspaceChildItem | undefined {
		for (const child of children) {
			if (child.id === ticketId || child.name === ticketId || child.code === ticketId) {
				return child;
			}
			if (child.children && child.children.length > 0) {
				const nested = this._findChildRecursively(child.children, ticketId);
				if (nested) { return nested; }
			}
		}
		return undefined;
	}

	private async _discoverChildren(folderUri: URI, workspaceUri: URI): Promise<Array<{
		ticket_id: string;
		title: string;
		ticket_type: string;
		status: string;
		priority: string;
		labels: string[];
		created_at?: string;
		relative_path: string;
		full_path: string;
	}>> {
		const results: Array<{
			ticket_id: string;
			title: string;
			ticket_type: string;
			status: string;
			priority: string;
			labels: string[];
			created_at?: string;
			relative_path: string;
			full_path: string;
		}> = [];

		try {
			const stat = await this.fileService.resolve(folderUri);
			if (!stat.children) { return results; }

			const wsFsPath = workspaceUri.fsPath;
			const folderFsPath = folderUri.fsPath;
			const parentRelPath = folderFsPath.startsWith(wsFsPath)
				? folderFsPath.slice(wsFsPath.length).replace(/^[/\\]+/, '')
				: '';

			for (const child of stat.children) {
				if (!child.isDirectory || child.name.startsWith('.') || child.name.startsWith('~') || child.name === 'node_modules') {
					continue;
				}
				const childPaths = await this._checkFolderForTicketPaths(child.resource);
				if (childPaths) {
					const childTicketContent = await this._safeRead(childPaths.ticketMdUri);
					const childReadmeContent = await this._safeRead(childPaths.readmeMdUri);
					const childParsedTicket = this._parseTicketMd(childTicketContent);
					const childParsedReadme = this._parseReadmeMd(childReadmeContent);

					const fullPath = parentRelPath ? `/${parentRelPath}/${child.name}` : `/${child.name}`;

					results.push({
						ticket_id: childPaths.ticketId,
						title: childParsedReadme.title || childPaths.ticketId,
						ticket_type: childPaths.ticketType,
						status: childParsedTicket.status || 'Todo',
						priority: childParsedTicket.priority || 'Medium',
						labels: childParsedTicket.labels,
						created_at: childParsedTicket.profileData?.['Created At'] || '',
						relative_path: child.name,
						full_path: fullPath
					});
				}
			}
		} catch { }

		return results;
	}

	private async _checkFolderForTicketPaths(folderUri: URI): Promise<ITicketResolvedPaths | undefined> {
		const agentsDir = URI.joinPath(folderUri, '.agents');
		const altCandidates = ['ticket.md', 'agent.md', 'job.md', 'task.md', 'note.md', 'workspace.md'];
		let ticketMdUri: URI | undefined;

		for (const alt of altCandidates) {
			const inAgents = URI.joinPath(agentsDir, alt);
			if (await this.fileService.exists(inAgents)) {
				ticketMdUri = inAgents;
				break;
			}
		}
		if (!ticketMdUri) {
			for (const alt of altCandidates) {
				const inRoot = URI.joinPath(folderUri, alt);
				if (await this.fileService.exists(inRoot)) {
					ticketMdUri = inRoot;
					break;
				}
			}
		}
		if (!ticketMdUri) {
			return undefined;
		}

		const isAgents = ticketMdUri.path.includes('/.agents/');
		const baseConfigDir = isAgents ? agentsDir : folderUri;

		const readmeMdUri = URI.joinPath(baseConfigDir, 'README.md');
		const instructionMdUri = URI.joinPath(baseConfigDir, 'instruction.md');
		let worklogMdUri = URI.joinPath(baseConfigDir, 'worklog.md');
		if (!await this.fileService.exists(worklogMdUri)) {
			const altWorklog = URI.joinPath(baseConfigDir, 'work_log.md');
			if (await this.fileService.exists(altWorklog)) {
				worklogMdUri = altWorklog;
			}
		}

		// Parse overview to get ticket ID and workspace ID
		const content = (await this.fileService.readFile(ticketMdUri)).value.toString();
		let wsMatch = content.match(/^-\s*\*\*Workspace ID\*\*:\s*(.+)$/m);
		let idMatch = content.match(/^-\s*\*\*Ticket ID\*\*:\s*(.+)$/m);
		const typeMatch = content.match(/^-\s*\*\*(?:Ticket Type|Entity Type)\*\*:\s*(.+)$/m);

		// Fallback to instruction.md or README.md if not in ticket.md
		if ((!wsMatch || !idMatch) && await this.fileService.exists(instructionMdUri)) {
			const instContent = (await this.fileService.readFile(instructionMdUri)).value.toString();
			if (!wsMatch) { wsMatch = instContent.match(/^-\s*\*\*Workspace ID\*\*:\s*(.+)$/m); }
			if (!idMatch) { idMatch = instContent.match(/^-\s*\*\*Ticket ID\*\*:\s*(.+)$/m); }
		}

		const folderName = folderUri.path.split('/').filter(Boolean).pop() || '';

		return {
			folderUri,
			ticketMdUri,
			readmeMdUri,
			instructionMdUri,
			worklogMdUri,
			ticketId: idMatch ? idMatch[1].trim() : folderName,
			workspaceId: wsMatch ? wsMatch[1].trim() : 'None',
			ticketType: typeMatch ? typeMatch[1].trim() : 'task'
		};
	}

	/**
	 * Builds an ultra-compact, token-dense ASCII skeleton tree of the workspace tickets.
	 * Compresses hierarchical information by 95% compared to raw JSON.
	 */
	/**
	 * `strictDepth` (ANYAG-0366, queryWorkspaceTree): exactly `maxDepth` levels are listed; a ticket on the last level
	 * that has children shows `(N sub-items)` instead. Without it, small branches are expanded up to two levels deeper.
	 */
	public async buildCompactWorkspaceTree(workspaceUri: URI, activeTicketId?: string, maxDepth: number = 2, strictDepth = false): Promise<string> {
		// UI-73: a short text tag instead of an emoji (this text is shown in the chat)
		const typeEmoji = (type: string): string => `[${(type || 'ticket').toLowerCase()}]`;

		const getDirectSubTickets = async (folderUri: URI): Promise<Array<{ paths: ITicketResolvedPaths; title: string; status: string }>> => {
			const items: Array<{ paths: ITicketResolvedPaths; title: string; status: string }> = [];
			try {
				const stat = await this.fileService.resolve(folderUri);
				if (!stat.children) { return items; }
				for (const child of stat.children) {
					if (!child.isDirectory || child.name.startsWith('.') || child.name.startsWith('~') || child.name === 'node_modules') {
						continue;
					}
					const paths = await this._checkFolderForTicketPaths(child.resource);
					if (paths) {
						let title = child.name;
						let status = 'Todo';
						try {
							const readme = await this._safeRead(paths.readmeMdUri);
							const parsedR = this._parseReadmeMd(readme);
							if (parsedR.title) { title = parsedR.title; }
						} catch { }
						try {
							const ticket = await this._safeRead(paths.ticketMdUri);
							const parsedT = this._parseTicketMd(ticket);
							if (parsedT.status) { status = parsedT.status; }
						} catch { }

						items.push({ paths, title, status });
					}
				}
			} catch { }
			return items;
		};

		const renderBranch = async (dirUri: URI, prefix: string, depth: number): Promise<string[]> => {
			const lines: string[] = [];
			const subTickets = await getDirectSubTickets(dirUri);
			if (subTickets.length === 0) { return lines; }

			for (let i = 0; i < subTickets.length; i++) {
				const item = subTickets[i];
				const isLast = (i === subTickets.length - 1);
				const pointer = isLast ? '└\u2500\u2500 ' : '├\u2500\u2500 ';
				const nextPrefix = prefix + (isLast ? '    ' : '\u2502   ');

				const emoji = typeEmoji(item.paths.ticketType);
				const isFocus = !!(activeTicketId && (item.paths.ticketId === activeTicketId || item.paths.ticketId.toLowerCase() === activeTicketId.toLowerCase()));
				const focusBadge = isFocus ? ' [CURRENT FOCUS]' : '';

				const grandChildren = await getDirectSubTickets(item.paths.folderUri);
				const shouldExpand = strictDepth ? depth < maxDepth : ((depth < maxDepth) || isFocus || (grandChildren.length <= 5 && depth <= maxDepth + 1));

				if (grandChildren.length > 0 && !shouldExpand) {
					lines.push(`${prefix}${pointer}${emoji} ${item.paths.ticketId} [${item.paths.ticketType}] ${item.title} (Status: ${item.status}, ${grandChildren.length} sub-items)${focusBadge}`);
				} else {
					lines.push(`${prefix}${pointer}${emoji} ${item.paths.ticketId} [${item.paths.ticketType}] ${item.title} (Status: ${item.status})${focusBadge}`);
					if (grandChildren.length > 0) {
						const childLines = await renderBranch(item.paths.folderUri, nextPrefix, depth + 1);
						lines.push(...childLines);
					}
				}
			}
			return lines;
		};

		const treeLines = await renderBranch(workspaceUri, '  ', 1);
		if (treeLines.length === 0) {
			return '  (Empty workspace - no tickets created yet)';
		}
		return treeLines.join('\n');
	}

	/**
	 * Query workspace tree on-demand
	 */
	public async queryWorkspaceTree(options: IQueryWorkspaceTreeToolOptions) {
		// ANYAG-0366: max_depth is a whole number from 1 to QUERY_TREE_MAX_DEPTH (default 3); anything else is an error
		const maxDepth = checkQueryTreeMaxDepth(options.max_depth);
		const wsUri = await this.findWorkspaceUri(options.workspace_id, options.parent_ticket_id);
		if (!wsUri) { throw new Error(`Workspace '${options.workspace_id}' not found.`); }

		let baseUri = wsUri;
		const targetParentId = (options.parent_ticket_id || '').trim();
		if (targetParentId && targetParentId !== '/' && targetParentId !== 'root' && targetParentId !== '.') {
			// ANYAG-0366: a bare ticket ID used by more than one folder is ambiguous: the error lists their Ticket Paths
			if (!/[/\\]/.test(targetParentId)) {
				const same = (await this.relationOps.scanWorkspaceTickets(wsUri)).filter(t => t.id.trim().toLowerCase() === targetParentId.toLowerCase());
				if (same.length > 1) {
					throw new Error(`Parent ticket '${targetParentId}' is ambiguous: ${same.length} folders of workspace '${options.workspace_id}' use this ticket ID (${same.map(t => `'${t.ticketPath}'`).join(', ')}). Pass the Ticket Path as parent_ticket_id, e.g. '${same[0].ticketPath}'.`);
				}
			}
			const resolved = await this.resolveTicketPaths(wsUri, targetParentId);
			if (resolved) {
				baseUri = resolved.folderUri;
			} else {
				throw new Error(`Parent ticket '${targetParentId}' not found in workspace '${options.workspace_id}'.`);
			}
		}

		const query = (options.query || '').trim().toLowerCase();

		const allTickets = await this._collectAllWorkspaceTickets(baseUri);
		let matches = allTickets;
		const labelFilter = (options.label || '').trim();
		const labelsByTicket = new Map<string, string[]>();
		if (labelFilter) {
			const withLabels = await Promise.all(matches.map(async t => {
				const labels = readTicketLabels(await this._safeRead(t.paths.ticketMdUri));
				labelsByTicket.set(t.paths.ticketMdUri.toString(), labels);
				return { t, ok: hasTicketLabel(labels, labelFilter) };
			}));
			matches = withLabels.filter(x => x.ok).map(x => x.t);
		}
		if (query) {
			// ANYAG-0342: query and label together narrow the matches (AND)
			matches = matches.filter(t =>
				t.ticketId.toLowerCase().includes(query) ||
				t.ticketType.toLowerCase().includes(query) ||
				t.title.toLowerCase().includes(query) ||
				(t.seqNumber !== undefined && String(t.seqNumber) === query)
			);
		}

		const treeView = await this.buildCompactWorkspaceTree(baseUri, undefined, maxDepth, true);

		return {
			workspace_id: options.workspace_id,
			base_ticket_or_folder: targetParentId || '/',
			// ANYAG-0366: the exact folder the tree starts at, and the depth used
			base_ticket_path: this._ticketPathOf(wsUri, baseUri),
			max_depth: maxDepth,
			...(labelFilter ? { label_filter: labelFilter } : {}),
			total_matching: matches.length,
			matching_tickets: matches.slice(0, 30).map(t => ({
				ticket_id: t.ticketId,
				ticket_type: t.ticketType,
				title: t.title,
				ticket_path: this._ticketPathOf(wsUri, t.paths.folderUri),
				...(labelFilter ? { labels: labelsByTicket.get(t.paths.ticketMdUri.toString()) || [] } : {}),
				folder_path: t.paths.folderUri.fsPath
			})),
			tree_view: treeView
		};
	}

	/**
	 * 1. anyagent_get_ticket_data
	 */
	public async getTicketData(workspaceId: string, ticketId: string, fieldPath?: string): Promise<unknown> {
		const fullData = await this._getFullTicketData(workspaceId, ticketId);

		if (!fieldPath || fieldPath === '/' || fieldPath === '') {
			return fullData;
		}

		// Field-specific query
		return this._extractExistingField(fullData, fieldPath);
	}

	/**
	 * What anyagent_get_ticket_data returns (CI-53): the whole ticket, or for a field_path the value together with the
	 * exact ticket it was read from ({ ticket_id, ticket_path, field_path, value }), so the reader always sees which
	 * ticket answered. A field that does not exist is an error, not an empty result.
	 */
	public async getTicketDataForTool(workspaceId: string, ticketId: string, fieldPath?: string): Promise<IJsonObject> {
		if (fieldPath && isRemovedParentPathField(fieldPath)) {
			throw new Error(`Field '${fieldPath}' was removed: a ticket's parent is the folder that contains it. Read '/Ticket Path' (the ticket's own folder path) or '/Parent Ticket Path' / '/Parent Ticket ID' (derived from the folder).`);
		}
		const fullData = await this._getFullTicketData(workspaceId, ticketId);
		const resolvedNote = this._resolvedTicketNote(ticketId, fullData.ticket_id, fullData.ticket_path);
		if (!fieldPath || fieldPath === '/' || fieldPath === '') {
			return resolvedNote ? { ...fullData, resolved_note: resolvedNote } : fullData;
		}
		return {
			ticket_id: fullData.ticket_id,
			ticket_path: fullData.ticket_path,
			field_path: fieldPath,
			value: this._extractExistingField(fullData, fieldPath),
			...(resolvedNote ? { resolved_note: resolvedNote } : {})
		};
	}

	/** A note when the ticket a reference resolved to is not the ticket ID the caller named (CI-53). */
	private _resolvedTicketNote(requested: string, resolvedId: string, resolvedPath: string): string | undefined {
		const want = ticketIdOfRef(requested);
		if (!want || want.toLowerCase() === resolvedId.toLowerCase() || want.toLowerCase() === ticketIdOfRef(resolvedPath).toLowerCase()) {
			return undefined;
		}
		if (['root', '/', '.'].includes(want.toLowerCase())) {
			return undefined;
		}
		return `'${requested}' resolved to ticket ${resolvedId} (${resolvedPath}).`;
	}

	/** `_extractFieldByPath`, but a missing field is an error naming the ticket and the readable fields. */
	private _extractExistingField(fullData: IJsonObject, fieldPath: string): unknown {
		const value = this._extractFieldByPath(fullData, fieldPath);
		if (value === undefined) {
			const custom = Object.keys((fullData.self_defined_data as IJsonObject | undefined) || {});
			throw new Error(`Field '${fieldPath}' does not exist on ticket ${fullData.ticket_id} (${fullData.ticket_path}). Readable fields: /Status, /Priority, /Title, /Description, /Labels, /Current AI Agent, /Ticket Path, /Parent Ticket Path, /Parent Ticket ID, /Link To, /Linked By, /Depends On, /Run After Dependencies, /Run After Children${custom.length > 0 ? `, ${custom.map(k => `/Custom/${k}`).join(', ')}` : ''}. Omit field_path to read the whole ticket.`);
		}
		return value;
	}

	/** Workspace-relative folder path of a ticket, e.g. `/ANYAG-0001/ANYAG-0003` (`/` for the workspace root). */
	private _ticketPathOf(wsUri: URI, folderUri: URI): string {
		const rel = relativePath(wsUri, folderUri);
		return rel === undefined ? folderUri.fsPath : (rel ? `/${rel}` : '/');
	}

	private async _getFullTicketData(workspaceId: string, ticketId: string) {
		const wsUri = await this.findWorkspaceUri(workspaceId, ticketId);
		if (!wsUri) { throw new Error(`Workspace '${workspaceId}' not found.`); }

		const paths = await this.resolveTicketPaths(wsUri, ticketId);
		if (!paths) { throw new Error(`Ticket '${ticketId}' not found in workspace '${workspaceId}'.`); }

		// Read files
		const ticketContent = await readTicketFileResolved(this.fileService, paths.ticketMdUri);
		const readmeContent = await this._safeRead(paths.readmeMdUri);
		const instructionContent = await this._safeRead(paths.instructionMdUri);

		// CI-95: the ticket's statuses come from its template (none: the system default); labels from its workspace
		const statusInfo = await this.workspacesExplorerService.getStatusInfoForTicket(paths.folderUri, paths.ticketType);
		const workspaceLabels = await this.workspacesExplorerService.getWorkspaceLabels(paths.folderUri);

		// Dynamically discover children under this ticket's directory (no static file modification)
		const discoveredChildren = await this._discoverChildren(paths.folderUri, wsUri);

		// CI-126: the parent is the ticket folder that contains this one (never a stored `Parent Path` line): its Ticket
		// Path (`/` for a top-level ticket) and ticket ID; both null for the workspace root ticket
		const isWorkspaceRoot = (computeTicketPath(wsUri.path, paths.folderUri.path) ?? ROOT_TICKET_PATH) === ROOT_TICKET_PATH;
		const parentFolderUri = isWorkspaceRoot ? undefined : dirname(paths.folderUri);
		const parentTicketPath = parentFolderUri ? this._ticketPathOf(wsUri, parentFolderUri) : null;
		const parentTicketId = parentFolderUri ? (await this._checkFolderForTicketPaths(parentFolderUri))?.ticketId ?? null : null;

		// Parse metadata
		const parsedTicket = this._parseTicketMd(ticketContent);
		const parsedReadme = this._parseReadmeMd(readmeContent);
		const parsedInstruction = this._parseInstructionMd(instructionContent);

		// Load the ticket's template (type) definition, if any, as a plain object
		const schemaDefinition = await this._readTicketSchema(paths.folderUri, wsUri, paths.ticketType);

		// Also merge customMetadata from .agents/entity_snapshot.json if present (e.g. Workflows)
		const mergedSelfDefinedData: Record<string, unknown> = { ...parsedTicket.selfDefinedData };
		const snapshotUri = URI.joinPath(paths.folderUri, '.agents', 'entity_snapshot.json');
		if (await this.fileService.exists(snapshotUri)) {
			try {
				const snapRaw = (await this.fileService.readFile(snapshotUri)).value.toString();
				const snapObj = JSON.parse(snapRaw);
				if (snapObj && snapObj.customMetadata && typeof snapObj.customMetadata === 'object') {
					for (const [k, v] of Object.entries(snapObj.customMetadata)) {
						if (mergedSelfDefinedData[k] === undefined) {
							mergedSelfDefinedData[k] = v;
						}
					}
				}
			} catch { }
		}

		const fullData = {
			workspace_id: paths.workspaceId,
			ticket_id: paths.ticketId,
			// CI-53: the exact folder of this ticket (a nested ticket is never confused with its parent)
			ticket_path: this._ticketPathOf(wsUri, paths.folderUri),
			ticket_type: paths.ticketType,
			title: parsedReadme.title || paths.ticketId,
			description: parsedReadme.description || '',
			status: parsedTicket.status || 'Todo',
			priority: parsedTicket.priority || 'Medium',
			labels: parsedTicket.labels,
			current_ai_agent: parsedTicket.currentAiAgent || 'None',
			parent_ticket_path: parentTicketPath,
			parent_ticket_id: parentTicketId,
			children: discoveredChildren,
			profile_data: parsedTicket.profileData,
			self_defined_data: mergedSelfDefinedData,
			links: {
				// CI-130: valid IDs only; entries marked (Invalid) by a delete are listed apart in invalid_relations
				link_to: parseTicketIdList(parsedTicket.linkTo).join(', ') || 'None',
				linked_by: parseTicketIdList(parsedTicket.linkedBy).join(', ') || 'None',
				// ANYAG-0365: the tickets this one depends on (CI-131: a record only, it never changes the status)
				depends_on: readDependsOn(ticketContent).join(', ') || 'None',
				// CI-132: whether this ticket runs after the tickets it depends on pass (effective: false without valid entries)
				run_after_dependencies: readRunAfterDependencies(ticketContent),
				...invalidRelationsOf(ticketContent)
			},
			// CI-132: whether this ticket runs after its counted children pass (effective: false when Follow Children is off)
			run_after_children: readRunAfterChildren(ticketContent),
			attachments: parsedTicket.attachments,
			prompts: {
				ticket_type_prompt: parsedInstruction.typePrompt || '',
				ticket_prompt: parsedInstruction.ticketPrompt || ''
			},
			status_flow: {
				source: statusInfo.source === 'template' ? 'ticket template' : 'system default (the template defines no statuses)',
				statuses: statusInfo.statuses,
				mapping: Object.fromEntries(statusInfo.options.map(o => [o.status, o.category])),
				initial_status: statusInfo.initialStatus,
				removed_status: statusInfo.removedStatus
			},
			workspace_labels: workspaceLabels.map(l => ({ name: l.name, color: l.color })),
			schema_definition: schemaDefinition
		};
		return fullData;
	}

	/**
	 * 2. anyagent_create_ticket
	 */
	public async createTicket(options: ICreateTicketToolOptions, mode: ITicketWriteMode = {}) {
		// CI-121: AI prose with one list item per line (literal <br> / inline numbered lists repaired)
		const textNormalized: string[] = [];
		if (mode.normalizeAiText) {
			options = {
				...options,
				description: normalizeItemLinesValue(options.description, 'description', textNormalized),
				ticket_prompt: normalizeItemLinesValue(options.ticket_prompt, 'ticket_prompt', textNormalized)
			};
		}
		// CI-126: parent_path was renamed to parent_ticket (no hidden alias)
		if ((options as { parent_path?: unknown }).parent_path !== undefined && (options as { parent_path?: unknown }).parent_path !== null) {
			throw new Error(PARENT_PATH_RENAMED_MESSAGE);
		}
		if (typeof options.parent_ticket !== 'string' || !options.parent_ticket.trim()) {
			throw new Error('\'parent_ticket\' is required: the ID or Ticket Path of the ticket to create under (e.g. \'DEMO-0001\' or \'DEMO-0001/DEMO-0003\'), or \'/\' for the workspace root.');
		}
		// Freestyle tickets can only be created manually in the UI (create dialog), never by AI tools
		const reservedTypeError = getProgrammaticTicketTypeError(options.ticket_type);
		if (reservedTypeError) {
			throw new Error(reservedTypeError);
		}
		const wsUri = await this.findWorkspaceUri(options.workspace_id);
		if (!wsUri) { throw new Error(`Workspace '${options.workspace_id}' not found.`); }

		// 1. Determine parent folder URI (CI-126: parent_ticket, the ticket folder the new ticket is created in)
		let parentFolderUri = wsUri;
		const parentTicket = options.parent_ticket.trim();
		if (parentTicket !== '/' && parentTicket !== 'root' && parentTicket !== '.') {
			// a bare ticket ID used by more than one folder is ambiguous: the error lists their Ticket Paths
			if (!/[/\\]/.test(parentTicket)) {
				const same = (await this.relationOps.scanWorkspaceTickets(wsUri)).filter(t => t.id.trim().toLowerCase() === parentTicket.toLowerCase());
				if (same.length > 1) {
					throw new Error(`Nothing was created: parent_ticket '${parentTicket}' is ambiguous: ${same.length} folders of workspace '${options.workspace_id}' use this ticket ID (${same.map(t => `'${t.ticketPath}'`).join(', ')}). Pass the Ticket Path as parent_ticket, e.g. '${same[0].ticketPath}'.`);
				}
			}
			const resolvedParent = await this.resolveTicketPaths(wsUri, parentTicket);
			if (resolvedParent) {
				parentFolderUri = resolvedParent.folderUri;
			} else {
				// SAFETY: DO NOT create an arbitrary folder on disk!
				const allTickets = await this._collectAllWorkspaceTickets(wsUri);
				const ticketSummary = allTickets.map(t => `${t.ticketId} (Type: ${t.ticketType}, Title: "${t.title}")`).join(', ');
				throw new Error(`Parent ticket '${parentTicket}' was not found in workspace '${options.workspace_id}'. Existing tickets in this workspace are: [${ticketSummary || 'none'}]. Pass an existing ticket ID or Ticket Path (such as 'NEOWO-0001' or 'NEOWO-0001/NEOWO-0004') as parent_ticket, or '/' for the workspace root.`);
			}
		}

		// CI-124-T: a template deleted from the global templates. This workspace still has its own copy: created from the
		// copy, with a template_warning. No copy either (deleted): refused, nothing created.
		let templateWarning: string | undefined;
		if (!isFreestyleTicketType(options.ticket_type)) {
			const globalDir = getAnyAgentGlobalFolders(this.storageService, this.pathService.userHome({ preferLocal: true })).entityType;
			const deleted = await deletedTemplateStatus(this.fileService, globalDir, parentFolderUri, options.ticket_type);
			if (deleted?.kind === 'deleted') {
				const label = deleted.entry.name && deleted.entry.name !== deleted.entry.id ? `'${deleted.entry.name}' (id '${deleted.entry.id}')` : `'${deleted.entry.id}'`;
				const available = await listAvailableTemplateLabels(this.fileService, globalDir, parentFolderUri);
				throw new Error(`Nothing was created: template ${label} was deleted from the global templates (${deleted.entry.deletedAt}) and workspace '${options.workspace_id}' has no copy of it. Available templates: ${available.length ? available.join(', ') : 'none'}.`);
			}
			if (deleted?.kind === 'globalDeleted') {
				templateWarning = `Template '${deleted.entry.name || deleted.entry.id}' was deleted from the global templates (${deleted.entry.deletedAt}); this ticket was created from this workspace's copy (${deleted.workspaceCopy?.fsPath}).`;
			}
		}

		// ANYAG-0367: custom_values keys must name cards of the new ticket's template; values are checked like updateTicket's
		// (before anything is created or a ticket number is taken)
		const isSubWorkflow = isSubWorkflowTicketType(options.ticket_type);
		const { metadata: customMetadata, newKeys: newCustomFields } = await this._prepareCreateCustomValues(options, parentFolderUri, wsUri, isSubWorkflow, mode.normalizeAiText ? textNormalized : undefined);

		// 2. Generate sequential name & code
		const { name, code } = await this.workspacesExplorerService.generateNextSequentialName(parentFolderUri, options.ticket_type);

		// 3. CI-95: the statuses of the new ticket's template (none / Freestyle: the system default)
		const statusInfo = isFreestyleTicketType(options.ticket_type) ? DEFAULT_TICKET_STATUS_INFO : await this.workspacesExplorerService.getStatusInfoForTicket(parentFolderUri, options.ticket_type);
		const statusCheck = options.status ? checkTicketStatus(statusInfo, options.status) : undefined;
		const initialStatus = statusCheck?.status || statusInfo.initialStatus;
		const workspaceLabels = await this.workspacesExplorerService.getWorkspaceLabels(wsUri);
		const labels = coerceTicketLabelsInput(options.labels);

		// CI-118: Link To targets must exist (and not be Removed) before anything is created
		const linkTargets = (options.link_to && options.link_to !== 'None') ? options.link_to.split(',').map(s => s.trim()).filter(Boolean) : [];
		if (linkTargets.length > 0) {
			const all = await this.relationOps.scanWorkspaceTickets(wsUri);
			const bad = linkTargets.filter(id => { const t = this.relationOps.findTicket(all, id); return !t || t.removed || t.isWorkspaceRoot; });
			if (bad.length > 0) {
				throw new Error(`Nothing was created: link_to names ticket(s) that are missing or Removed in workspace '${options.workspace_id}': ${bad.join(', ')}.`);
			}
		}

		// 4. Create resource (a sub_workflow ticket must be inside a workflow folder; its definition is validated there)
		const result = await this.workspacesExplorerService.createResourceUnderWorkspace({
			workspaceUri: wsUri,
			targetParentUri: parentFolderUri,
			type: options.ticket_type,
			name: name,
			title: options.title,
			description: options.description || '',
			status: initialStatus,
			priority: options.priority || 'Medium',
			labels,
			assignedAgentName: options.assigned_agent || 'None',
			linkTo: 'None',
			ticketPrompt: options.ticket_prompt,
			customMetadata,
			subWorkflowDefinition: isSubWorkflow ? (options.sub_workflow_definition ?? options.custom_values?.definition) : undefined
		});

		// 5. Append initial worklog record
		const newPaths = await this._checkFolderForTicketPaths(result.uri);
		if (newPaths && options.worklog_record) {
			await this.appendWorklog(newPaths.worklogMdUri, options.worklog_record);
		}

		// 6. Link To through the shared logic: both sides written (the targets get the new ticket in Linked By)
		let linkWarning: string | undefined;
		if (linkTargets.length > 0) {
			try {
				const linked = await this.relationOps.manageLinks(wsUri, [this._ticketPathOf(wsUri, result.uri)], linkTargets, 'add_links', 'link', 'AI Agent');
				if (!linked.success) {
					linkWarning = `Ticket created, but some links were not written: ${linked.failed.map(f => `${f.ticket_id} (${f.error})`).join('; ')}`;
				}
			} catch (err) {
				linkWarning = `Ticket created, but its links were not written: ${(err as Error)?.message || err}`;
			}
		}

		return {
			success: true,
			ticket_id: name,
			ticket_code: code,
			folder_path: result.uri.fsPath,
			title: options.title,
			status: initialStatus,
			labels,
			...(statusCheck?.warning ? { status_warning: statusCheck.warning } : {}),
			...(linkWarning ? { link_warning: linkWarning } : {}),
			...(templateWarning ? { template_warning: templateWarning } : {}),
			...(newCustomFields.length > 0 ? { new_custom_fields: newCustomFields, new_custom_fields_note: `Stored under key(s) its template does not define (no template found for type '${options.ticket_type}', or a built-in type): ${newCustomFields.map(k => `'${k}'`).join(', ')}.` } : {}),
			...(textNormalized.length > 0 ? { text_normalized: textNormalized } : {}),
			...this._undefinedLabelsWarning(labels, workspaceLabels)
		};
	}

	/**
	 * ANYAG-0367: the custom_values of a new ticket, checked before anything is created. Each key must be the title or id
	 * of a card of the ticket type's template (stored under the card title); input card values are checked and
	 * normalized like anyagent_update_ticket's; objects / arrays are stored as one-line JSON text. A type without a
	 * template stores the keys as given. For 'sub_workflow' only `definition` is read (prefer sub_workflow_definition).
	 * CI-121: with `textNormalized`, text / textarea card values get one list item per line (the keys are pushed to it).
	 */
	private async _prepareCreateCustomValues(options: ICreateTicketToolOptions, parentFolderUri: URI, wsUri: URI, isSubWorkflow: boolean, textNormalized?: string[]): Promise<{ metadata?: Record<string, string>; newKeys: string[] }> {
		const raw = options.custom_values;
		const newKeys: string[] = [];
		if (raw === undefined || raw === null) {
			return { newKeys };
		}
		if (typeof raw !== 'object' || Array.isArray(raw)) {
			throw new Error(`Nothing was created: custom_values must be an object { "<card title or id>": value, ... }, got ${Array.isArray(raw) ? 'a list' : typeof raw}.`);
		}
		if (isSubWorkflow) {
			const other = Object.keys(raw).filter(k => k !== 'definition');
			if (other.length > 0) {
				throw new Error(`Nothing was created: a 'sub_workflow' ticket takes no custom_values (${other.map(k => `'${k}'`).join(', ')}); pass its definition in sub_workflow_definition.`);
			}
			return { newKeys };
		}
		const schema = await this._readTicketSchema(parentFolderUri, wsUri, options.ticket_type, false);
		const fields = getTemplateFields(schema);
		const out: Record<string, unknown> = {};
		if (!schema) {
			Object.assign(out, raw);
		} else {
			const unknown: string[] = [];
			const problems: string[] = [];
			for (const [key, value] of Object.entries(raw)) {
				const fieldDef = findTemplateField(fields, key) ?? findTemplateField(fields, key, { ignoreCase: true });
				if (!fieldDef) {
					if (isBuiltInTemplate(schema as { id?: string })) {
						// CI-112: a built-in type's ticket page shows values its template does not define as extra cards
						out[key] = value;
						newKeys.push(key);
					} else {
						unknown.push(key);
					}
					continue;
				}
				try {
					const storeKey = typeof fieldDef.label === 'string' && fieldDef.label.trim() ? fieldDef.label : key;
					const checked = checkCustomFieldValue(fieldDef, value);
					out[storeKey] = textNormalized && isProseCardType(fieldDef.type) ? normalizeItemLinesValue(checked, `custom_values.${key}`, textNormalized) : checked;
				} catch (err) {
					problems.push(`'${key}': ${errorMessageOf(err)}`);
				}
			}
			if (unknown.length > 0) {
				throw new Error(`Nothing was created: custom_values ${unknown.map(u => `'${u}'`).join(', ')} ${unknown.length === 1 ? 'names no card' : 'name no cards'} of template '${options.ticket_type}'. Its cards: ${describeTemplateCards(fields)}. Use a card title or id as the key.`);
			}
			if (problems.length > 0) {
				throw new Error(`Nothing was created: ${problems.join(' ')}`);
			}
		}
		for (const k of Object.keys(out)) {
			if (out[k] === null || out[k] === undefined) {
				delete out[k];
			}
		}
		if (!schema) {
			newKeys.push(...Object.keys(out));
		}
		return { metadata: Object.keys(out).length > 0 ? this._flattenCustomValues(out) : undefined, newKeys };
	}

	/** A note for labels the workspace does not define (they are still stored and shown with a neutral color). */
	private _undefinedLabelsWarning(labels: readonly string[], defs: readonly ITicketLabelDefinition[] | undefined): { label_warning?: string } {
		const unknown = labels.filter(l => !isDefinedLabel(defs, l));
		if (unknown.length === 0) {
			return {};
		}
		const known = (defs || []).map(d => d.name);
		return { label_warning: `Label(s) not defined in the workspace (stored anyway, shown in a neutral color): ${unknown.join(', ')}. Workspace labels: ${known.length > 0 ? known.join(', ') : 'none defined'}.` };
	}

	/**
	 * 3. anyagent_delete_ticket
	 */
	/** CI-100: refuses (throws `WorkflowLockedError`) when the ticket folder holds a locked workflow or Sub-Workflow canvas. */
	private async _guardLockedCanvases(folderUri: URI, source: string, change: string): Promise<void> {
		let notificationService: INotificationService | undefined;
		try {
			notificationService = this.instantiationService.invokeFunction(accessor => accessor.get(INotificationService));
		} catch {
			notificationService = undefined;
		}
		for (const name of ['workflow_flowchart.json', 'sub_workflow.json']) {
			await guardCanvasWrite(this.fileService, URI.joinPath(folderUri, '.agents', name), undefined, { source, change, notificationService });
		}
	}

	/**
	 * CI-118: removes (marks Removed) or trashes a ticket with all its child tickets through the shared relation logic:
	 * the references to each of them in Link To / Linked By / Depends On of every other ticket of the workspace are
	 * marked `(Invalid)` (CI-130: kept, not removed) and the deletion is recorded on each of them before anything is trashed. `ticket_id` may be a path.
	 */
	public async deleteTicket(options: IDeleteTicketToolOptions) {
		assertNoParentPath(options);
		const wsUri = await this.findWorkspaceUri(options.workspace_id, options.ticket_id);
		if (!wsUri) { throw new Error(`Workspace '${options.workspace_id}' not found.`); }

		const paths = await this.resolveTicketPaths(wsUri, options.ticket_id);
		if (!paths) { throw new Error(`Ticket '${options.ticket_id}' not found in workspace '${options.workspace_id}'.`); }
		if (isEqual(paths.folderUri, wsUri)) {
			throw new Error(`'${options.ticket_id}' is the workspace root ticket; it cannot be deleted with ${DELETE_TICKET_TOOL_NAME}.`);
		}

		// CI-100: a locked workflow / Sub-Workflow is not removed (its canvas is the definition): the error tells the AI to
		// unlock it first; the attempt is logged in the ticket's work log and notified
		await this._guardLockedCanvases(paths.folderUri, `AI tool ${DELETE_TICKET_TOOL_NAME}`, options.move_to_trash ? 'move the ticket to the Trash' : 'delete the ticket (mark it Removed)');

		// the AI's work log record first (a trashed folder takes its work log along)
		const worklogErrors: string[] = [];
		if (options.worklog_record) {
			try {
				await this.appendWorklog(paths.worklogMdUri, options.worklog_record);
			} catch (err) {
				worklogErrors.push(`Could not append the work log record: ${(err as Error)?.message || err}`);
			}
		}

		const res = await this.relationOps.deleteTicketTree(paths.folderUri, {
			mode: options.move_to_trash ? 'trash' : 'remove',
			actor: 'AI Agent',
			source: `AI tool ${DELETE_TICKET_TOOL_NAME}`,
			workspaceRoot: wsUri
		});
		if (worklogErrors.length > 0) {
			res.errors.push(...worklogErrors);
			res.partial = true;
			res.success = false;
		}
		return res;
	}

	/**
	 * 4. anyagent_update_ticket
	 */
	/**
	 * Reads the ticket's template (type) YAML: ticket folder, then workspace, then the global template folder.
	 * A Freestyle ticket has no template: its own structure (`.agents/freestyle_schema.json`) is returned instead.
	 */
	private async _readTicketSchema(folderUri: URI, wsUri: URI | undefined, ticketType: string, useSnapshot = true): Promise<object | null> {
		if (isFreestyleTicketType(ticketType)) {
			return await readFreestyleSchema(this.fileService, folderUri) ?? null;
		}
		const typeYamlCandidates = [
			URI.joinPath(folderUri, '.agents', 'entity_type', `${ticketType}.yaml`),
			...(wsUri ? [URI.joinPath(wsUri, '.agents', 'entity_type', `${ticketType}.yaml`)] : []),
			URI.joinPath(getAnyAgentGlobalFolders(this.storageService, this.pathService.userHome({ preferLocal: true })).entityType, `${ticketType}.yaml`)
		];
		let live: object | null = null;
		for (const typeYamlUri of typeYamlCandidates) {
			if (await this.fileService.exists(typeYamlUri)) {
				try {
					const schema = parseTemplateYaml((await this.fileService.readFile(typeYamlUri)).value.toString());
					if (schema && typeof schema === 'object' && !Array.isArray(schema)) {
						live = schema;
						break;
					}
				} catch { }
			}
		}
		// CI-83: a ticket with a template snapshot is described by ITS structure
		const templateSnapshot = useSnapshot && isSnapshotTicketType(ticketType) ? await readTemplateSnapshot(this.fileService, folderUri) : undefined;
		return templateSnapshot ? moduleFromSnapshot(templateSnapshot, live) : live;
	}

	public async updateTicket(options: IUpdateTicketToolOptions, mode: ITicketWriteMode = {}) {
		assertNoParentPath(options);
		// CI-126: the place of a ticket (Ticket Path) and its parent / children are its folder: not writable here
		const placePaths = Object.keys(options.updates || {}).filter(isTicketPlaceUpdatePath);
		if (placePaths.length > 0) {
			throw new Error(`Nothing was changed: ${placePaths.map(p => `'${p}'`).join(', ')} cannot be written. A ticket's parent is the folder that contains it and its children are the ticket folders inside it; to give a ticket a new parent (which rewrites its Ticket Path), use anyagent_move_ticket (moveTicket) with target_parent_id.`);
		}
		const wsUri = await this.findWorkspaceUri(options.workspace_id, options.ticket_id);
		let paths = wsUri ? await this.resolveTicketPaths(wsUri, options.ticket_id) : undefined;

		if (!paths && this.agentsManagerService) {
			try {
				const agents = await this.agentsManagerService.getAgents();
				const matchedAgent = agents.find(a => {
					const fName = a.folderPath ? a.folderPath.split(/[/\\]/).filter(Boolean).pop() : '';
					return (fName && fName === options.ticket_id) ||
						(a.id && a.id === options.ticket_id) ||
						(a.name && (a.name === options.ticket_id || a.name.toLowerCase() === options.ticket_id.toLowerCase()));
				});
				if (matchedAgent && matchedAgent.folderPath) {
					paths = await this._checkFolderForTicketPaths(URI.file(matchedAgent.folderPath));
				}
			} catch { }
		}

		if (!paths) {
			if (!wsUri) { throw new Error(`Workspace '${options.workspace_id}' not found.`); }
			throw new Error(`Ticket '${options.ticket_id}' not found.`);
		}

		// CI-53: every update path must be one this tool writes; an unknown path (e.g. '/Ticket/Status') used to be
		// skipped silently while the call still reported success. Checked before anything is written.
		const updates: Record<string, unknown> = {};
		const unknownPaths: string[] = [];
		// UI-100: an agent's AI Model / Agent Role / System Prompt (the same writer as the agent page's hand editors)
		const agentProfileUpdates: [AgentProfileField, unknown][] = [];
		for (const [rawPath, rawVal] of Object.entries(options.updates || {})) {
			const agentField = normalizeTicketUpdatePath(rawPath) === undefined ? agentProfileFieldOfPath(rawPath) : undefined;
			if (agentField) {
				agentProfileUpdates.push([agentField, rawVal]);
				continue;
			}
			const special = ['/Labels', 'Labels', '/Attributes/Labels', '/Independent from Parent', 'Independent from Parent', '/Attributes/Independent from Parent', ...RUN_AFTER_DEPENDENCIES_PATHS, ...RUN_AFTER_CHILDREN_PATHS].find(k => k.toLowerCase() === rawPath.trim().toLowerCase());
			const known = special ?? normalizeTicketUpdatePath(rawPath);
			if (known === undefined) {
				unknownPaths.push(rawPath);
			} else {
				updates[known] = rawVal;
			}
		}
		if (unknownPaths.length > 0) {
			throw new Error(`Nothing was changed on ticket ${paths.ticketId}: unknown field path(s) ${unknownPaths.map(u => `'${u}'`).join(', ')}. Use /Title, /Description, /Status, /Priority, /Current AI Agent, /Labels, /Instructions/Ticket Prompt, /Instructions/Ticket Type Prompt, /Instructions/Instruction Notes or /Custom/<field> (an agent also has /Attributes/AI Model, /Attributes/Agent Role and /Instructions/System Prompt).`);
		}
		const ticketPath = wsUri ? this._ticketPathOf(wsUri, paths.folderUri) : paths.folderUri.fsPath;

		// CI-121: AI prose (Description, prompts, text / textarea cards) with one list item per line
		const textNormalized: string[] | undefined = mode.normalizeAiText ? [] : undefined;
		if (textNormalized) {
			for (const p of Object.keys(updates)) {
				if (PROSE_UPDATE_PATHS.has(p)) {
					updates[p] = normalizeItemLinesValue(updates[p], p, textNormalized);
				}
			}
		}

		let ticketContent = await readTicketFileResolved(this.fileService, paths.ticketMdUri);
		let readmeContent = await this._safeRead(paths.readmeMdUri);
		let instructionContent = await this._safeRead(paths.instructionMdUri);

		// ANYAG-0368: every /Custom/ path is checked before anything is written: its card must exist, input card values
		// must be valid for the card, and a list / entry path must find what it changes
		const newCustomFields = await this._checkCustomUpdates(paths, wsUri, ticketContent, updates, textNormalized);

		let ticketModified = false;
		let readmeModified = false;
		let instructionModified = false;
		let schemaFields: ICustomField[] | undefined = undefined;
		let statusChange: { from: string; to: string } | undefined;
		let newLabels: string[] | undefined;
		let statusWarning: string | undefined;
		for (const labelsPath of ['/Labels', 'Labels', '/Attributes/Labels']) {
			if (Object.keys(updates).includes(labelsPath)) {
				newLabels = coerceTicketLabelsInput(updates[labelsPath]);
				delete updates[labelsPath];
			}
		}
		if (options.labels !== undefined) {
			newLabels = coerceTicketLabelsInput(options.labels);
		}
		let independent: boolean | undefined;
		for (const independentPath of ['/Independent from Parent', 'Independent from Parent', '/Attributes/Independent from Parent']) {
			if (Object.keys(updates).includes(independentPath)) {
				independent = coerceIndependentInput(updates[independentPath]);
				delete updates[independentPath];
			}
		}
		if (options.independent_from_parent !== undefined) {
			independent = coerceIndependentInput(options.independent_from_parent);
		}
		// CI-132: the run switches (a path in `updates`, or the boolean parameter, which wins)
		let runAfterDependencies: boolean | undefined;
		let runAfterChildren: boolean | undefined;
		for (const p of RUN_AFTER_DEPENDENCIES_PATHS) {
			if (Object.keys(updates).includes(p)) {
				runAfterDependencies = coerceRunAfterInput(updates[p]);
				delete updates[p];
			}
		}
		for (const p of RUN_AFTER_CHILDREN_PATHS) {
			if (Object.keys(updates).includes(p)) {
				runAfterChildren = coerceRunAfterInput(updates[p]);
				delete updates[p];
			}
		}
		if (options.run_after_dependencies !== undefined) {
			runAfterDependencies = coerceRunAfterInput(options.run_after_dependencies);
		}
		if (options.run_after_children !== undefined) {
			runAfterChildren = coerceRunAfterInput(options.run_after_children);
		}
		let agentRegistry: IAgentProfileUpdateResult['registry'] | undefined;
		if (agentProfileUpdates.length > 0) {
			if (!isAgentTicketContent(ticketContent)) {
				throw new Error(`Nothing was changed on ticket ${paths.ticketId}: ${agentProfileUpdates.map(([f]) => `'${f}'`).join(', ')} belong(s) to an agent and ${paths.ticketId} is not an agent.`);
			}
			let credentials: IAgentCredentialService | undefined;
			try {
				credentials = this.instantiationService?.invokeFunction?.(accessor => accessor.get(IAgentCredentialService));
			} catch {
				credentials = undefined; // no credential service: typed model ids are still accepted
			}
			const choices = await agentModelChoices(credentials);
			let nextTicket = ticketContent;
			let nextInstruction = instructionContent;
			const registry: { model?: IAgentModelPick; role?: string; systemPrompt?: string } = {};
			for (const [field, rawVal] of agentProfileUpdates) {
				// CI-121: the System Prompt is prose (one list item per line)
				const value = field === AGENT_SYSTEM_PROMPT_KEY && textNormalized ? normalizeItemLinesValue(rawVal, '/Instructions/System Prompt', textNormalized) : rawVal;
				let r: IAgentProfileUpdateResult;
				try {
					r = applyAgentProfileUpdate({ ticketMd: nextTicket, instructionMd: nextInstruction, field, value, choices, isNonChatModelId });
				} catch (err) {
					throw new Error(`Nothing was changed on ticket ${paths.ticketId}: ${(err as Error).message}`);
				}
				nextTicket = r.ticketMd;
				nextInstruction = r.instructionMd;
				Object.assign(registry, r.registry);
			}
			ticketModified ||= nextTicket !== ticketContent;
			instructionModified ||= nextInstruction !== instructionContent;
			ticketContent = nextTicket;
			instructionContent = nextInstruction;
			agentRegistry = registry;
		}
		if (Object.keys(updates).length === 0 && newLabels === undefined && independent === undefined && runAfterDependencies === undefined && runAfterChildren === undefined && agentProfileUpdates.length === 0) {
			throw new Error('Nothing to update: pass `updates` (path -> value), `labels`, `independent_from_parent`, `run_after_dependencies` and / or `run_after_children`.');
		}
		if (runAfterDependencies !== undefined || runAfterChildren !== undefined) {
			const type = (readTopLevelMetadata(ticketContent, 'Ticket Type') || readTopLevelMetadata(ticketContent, 'Type') || '').trim().toLowerCase();
			if (type === 'workspace') {
				throw new Error('Run After Dependencies / Run After Children do not apply to a workspace root ticket (it never runs automatically).');
			}
			let next = ticketContent;
			if (runAfterDependencies !== undefined) {
				next = setRunAfterDependenciesLine(next, runAfterDependencies);
			}
			if (runAfterChildren !== undefined) {
				next = setRunAfterChildrenLine(next, runAfterChildren);
			}
			if (next !== ticketContent) {
				ticketContent = next;
				ticketModified = true;
			}
		}
		if (newLabels !== undefined) {
			ticketContent = setTicketLabelsLine(ticketContent, newLabels);
			ticketModified = true;
		}
		if (independent !== undefined) {
			const type = (readTopLevelMetadata(ticketContent, 'Ticket Type') || readTopLevelMetadata(ticketContent, 'Type') || '').trim().toLowerCase();
			if (type === 'workspace') {
				throw new Error('Independent from Parent does not apply to a workspace root ticket (it has no parent).');
			}
			const next = setIndependentFromParentLine(ticketContent, independent);
			if (next !== ticketContent) {
				ticketContent = next;
				ticketModified = true;
			}
		}

		for (const [rawPath, rawVal] of Object.entries(updates)) {
			const path = rawPath.trim();

			// 1. Title
			if (path === '/Title' || path === 'Title' || path === '/README/Title') {
				if (rawVal) {
					readmeContent = readmeContent.replace(/^-\s*\*\*Title\*\*:\s*.*$/m, () => `- **Title**: ${rawVal}`);
					readmeModified = true;
				}
			}
			// 2. Description
			else if (path === '/Description' || path === 'Description' || path === '/README/Description') {
				// UI-46: the tool takes real line breaks; the file keeps the value on one line (`<br>` per break)
				const descVal = (rawVal === undefined || rawVal === null) ? '' : (typeof rawVal === 'string' ? rawVal : String(rawVal));
				readmeContent = replaceTicketReadmeDescription(readmeContent, descVal).content;
				readmeModified = true;
			}
			// 3. Status
			else if (path === '/Status' || path === '/Attributes/Status' || path === 'Status') {
				if (rawVal) {
					// CI-95: checked against the ticket's template statuses (spelling normalized; an unknown one is kept with a warning)
					const checked = checkTicketStatus(await this.workspacesExplorerService.getStatusInfoForTicket(paths.folderUri, paths.ticketType), String(rawVal));
					statusWarning = checked.warning;
					statusChange = { from: readTicketStatus(ticketContent) || '', to: checked.status };
					// CI-53: the ticket's own top-level Status line (an indented custom field named Status is never touched)
					const withStatus = setTicketStatusLine(ticketContent, checked.status);
					ticketContent = withStatus ?? `${ticketContent.replace(/\s*$/, '')}\n- **Status**: ${checked.status}\n`;
					ticketModified = true;
					// Synchronize through explorer service as well
					await this.workspacesExplorerService.setEntityStatus(paths.folderUri, checked.status, 'AI Agent');
				}
			}
			// 4. Priority
			else if (path === '/Priority' || path === '/Attributes/Priority' || path === 'Priority') {
				if (rawVal) {
					ticketContent = ticketContent.replace(/^-\s*\*\*Priority\*\*:\s*.*$/m, () => `- **Priority**: ${rawVal}`);
					ticketModified = true;
				}
			}
			// 5. Current AI Agent
			else if (path === '/Current AI Agent' || path === '/Attributes/Current AI Agent') {
				const agentVal = rawVal || 'None';
				// UI-98: the same line edit as the ticket page's Current AI Agent picker (adds the line when missing)
				ticketContent = setCurrentAiAgentLine(ticketContent, String(agentVal));
				ticketModified = true;
			}
			// 6. Prompts in instruction.md
			else if (path === '/Instructions/Ticket Prompt' || path === '/Ticket Prompt') {
				// CI-121: a multi-line prompt is kept as continuation lines (the old ones are replaced, not left behind)
				instructionContent = replaceTicketBlockValue(instructionContent, 'Ticket Prompt', String(rawVal || 'None')).content;
				instructionModified = true;
			}
			else if (path === '/Instructions/Ticket Type Prompt' || path === '/Ticket Type Prompt') {
				instructionContent = replaceTicketBlockValue(instructionContent, 'Ticket Type Prompt', String(rawVal || 'None')).content;
				instructionModified = true;
			}
			else if (path === '/Instructions/Instruction Notes' || path === '/Instruction Notes' || path === '/Instructions') {
				const notes = String(rawVal ?? '');
				const lines = instructionContent.split(/\r?\n/);
				const sepIdx = lines.findIndex(l => l.startsWith('---'));
				if (sepIdx !== -1) {
					lines.splice(sepIdx + 1, lines.length - (sepIdx + 1), '', notes);
				} else {
					lines.push('', '---', '', notes);
				}
				instructionContent = lines.join('\n');
				instructionModified = true;
			}
			// 7. Dynamic Custom Cards & Attributes (/Custom/...)
			else if (path.startsWith('/Custom/') || path.startsWith('Custom/')) {
				let cleanPath = path.replace(/^\/?Custom\//, '');
				const customVal = rawVal;
				if (!cleanPath.includes('/')) {
					schemaFields ??= getTemplateFields(await this._readTicketSchema(paths.folderUri, wsUri, paths.ticketType));
					const fieldDef = findTemplateField(schemaFields, cleanPath);
					if (fieldDef) {
						// Ticket values are stored under the component's label (what the ticket UI reads), also when addressed by id.
						// (A label containing '/' cannot be written as a flat key by _applyCustomUpdate, so keep the given key then.)
						if (typeof fieldDef.label === 'string' && fieldDef.label.trim() && !fieldDef.label.includes('/')) {
							cleanPath = fieldDef.label;
						}
					}
				}
				ticketContent = this._applyCustomUpdate(ticketContent, cleanPath, customVal);
				ticketModified = true;
			}
		}

		// 8. Auto-sync physical attachment files if any attachment fields or file objects were updated
		const filesToSync: string[] = [];
		for (const [k, v] of Object.entries(updates)) {
			if (k.toLowerCase().includes('attachment') || Array.isArray(v) || (typeof v === 'object' && v && hasKey(v, { name: true }))) {
				const items = Array.isArray(v) ? v : [v];
				for (const item of items) {
					if (item && typeof item === 'object' && (item as IJsonObject).name && typeof (item as IJsonObject).name === 'string') {
						filesToSync.push((item as IJsonObject).name as string);
					} else if (typeof item === 'string' && /\.[a-zA-Z0-9]{2,5}$/.test(item)) {
						filesToSync.push(item);
					}
				}
			}
		}

		const missingAttachments: string[] = [];
		if (filesToSync.length > 0) {
			const attachmentsDir = URI.joinPath(paths.folderUri, 'attachments');
			if (!(await this.fileService.exists(attachmentsDir))) {
				await this.fileService.createFolder(attachmentsDir);
			}
			for (const fileName of filesToSync) {
				const destUri = URI.joinPath(attachmentsDir, fileName);
				// No guessing (CI-26): the file must already be in the ticket's attachments/ folder. A missing file is
				// reported back instead of being searched for in Desktop / Downloads / Documents.
				if (!(await this.fileService.exists(destUri))) {
					missingAttachments.push(fileName);
					continue;
				}

				// Also ensure ### Attachments Links in ticket.md reflects this file
				const fileLinkPattern = new RegExp(`\\[${fileName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\]`, 'i');
				if (!fileLinkPattern.test(ticketContent)) {
					const encodedName = encodeURIComponent(fileName);
					const linkLine = `- [${fileName}](attachments/${encodedName})`;
					if (/^### Attachments Links\n-\s*None/m.test(ticketContent)) {
						ticketContent = ticketContent.replace(/^### Attachments Links\n-\s*None/m, `### Attachments Links\n${linkLine}`);
					} else if (/^### Attachments Links/m.test(ticketContent)) {
						ticketContent = ticketContent.replace(/(^### Attachments Links\n)/m, `$1${linkLine}\n`);
					} else {
						ticketContent += `\n### Attachments Links\n${linkLine}\n`;
					}
					ticketModified = true;
				}
			}
		}

		// Update Last Updated At / By in ticket.md
		const nowFormatted = this._getFormattedDateTime();
		ticketContent = ticketContent.replace(/^-\s*\*\*Last Updated At\*\*:\s*.*$/m, `- **Last Updated At**: ${nowFormatted}`);
		ticketContent = ticketContent.replace(/^-\s*\*\*Last Updated By\*\*:\s*.*$/m, `- **Last Updated By**: AI Agent`);
		ticketModified = true;

		// Save files
		if (ticketModified) {
			await writeTicketFile(this.fileService, paths.ticketMdUri, ticketContent, 'AI Agent');
		}
		if (readmeModified) {
			await writeTicketFile(this.fileService, paths.readmeMdUri, readmeContent, 'AI Agent');
		}
		if (instructionModified) {
			await writeTicketFile(this.fileService, paths.instructionMdUri, instructionContent, 'AI Agent');
		}
		if (agentRegistry) {
			await syncAgentRegistry(this.agentsManagerService, paths.folderUri, agentRegistry);
		}

		// Sync .agents/entity_snapshot.json if present (e.g. Workflows or snapshots)
		const snapshotUri = URI.joinPath(paths.folderUri, '.agents', 'entity_snapshot.json');
		if (await this.fileService.exists(snapshotUri)) {
			try {
				const snapRaw = (await this.fileService.readFile(snapshotUri)).value.toString();
				const snapObj = JSON.parse(snapRaw);
				if (snapObj && typeof snapObj === 'object') {
					let snapModified = false;
					if (!snapObj.customMetadata || typeof snapObj.customMetadata !== 'object') {
						snapObj.customMetadata = {};
					}
					for (const [rawPath, rawVal] of Object.entries(updates)) {
						const p = rawPath.trim();
						if (p === '/Title' || p === 'Title' || p === '/README/Title') {
							if (rawVal) { snapObj.title = String(rawVal); snapModified = true; }
						} else if (p === '/Description' || p === 'Description' || p === '/README/Description') {
							snapObj.description = String(rawVal || ''); snapModified = true;
						} else if (p === '/Status' || p === '/Attributes/Status' || p === 'Status') {
							if (rawVal) { snapObj.status = String(rawVal); snapModified = true; }
						} else if (p === '/Priority' || p === '/Attributes/Priority' || p === 'Priority') {
							if (rawVal) { snapObj.priority = String(rawVal); snapModified = true; }
						} else if (p.startsWith('/Custom/') || p.startsWith('Custom/')) {
							const cleanKey = p.replace(/^\/?Custom\//, '').split('/')[0];
							if (cleanKey) {
								snapObj.customMetadata[cleanKey] = (typeof rawVal === 'object' && rawVal !== null) ? JSON.stringify(rawVal) : String(rawVal ?? '');
								snapModified = true;
							}
						}
					}
					if (snapModified) {
						snapObj.updatedAt = new Date().toISOString();
						await this.fileService.writeFile(snapshotUri, VSBuffer.fromString(JSON.stringify(snapObj, null, 2)));
					}
				}
			} catch { }
		}

		// CI-53: a status change must really be in the file; otherwise report the failure instead of success
		if (statusChange) {
			const written = readTicketStatus(await readTicketFileResolved(this.fileService, paths.ticketMdUri)) || '';
			if (written !== statusChange.to) {
				throw new Error(`The status of ticket ${paths.ticketId} (${ticketPath}) was not changed: ticket.md has '${written}' instead of '${statusChange.to}'.`);
			}
		}

		// Append worklog
		if (options.worklog_record) {
			await this.appendWorklog(paths.worklogMdUri, options.worklog_record);
		}

		const resolvedNote = this._resolvedTicketNote(options.ticket_id, paths.ticketId, ticketPath);
		return {
			success: true,
			// CI-53: the ticket that was actually changed (id and exact folder), not just the id the caller passed
			ticket_id: paths.ticketId,
			ticket_path: ticketPath,
			...(resolvedNote ? { requested_ticket_id: options.ticket_id, resolved_note: resolvedNote } : {}),
			...(statusChange ? { status_change: statusChange } : {}),
			modified_files: [
				ticketModified ? 'ticket.md' : null,
				readmeModified ? 'README.md' : null,
				instructionModified ? 'instruction.md' : null,
				'worklog.md'
			].filter(Boolean),
			applied_updates: updates,
			...(agentRegistry ? { agent_profile: { ...(agentRegistry.model ? { ai_model: agentRegistry.model.modelId, ai_provider: agentRegistry.model.providerId } : {}), ...(agentRegistry.role !== undefined ? { agent_role: agentRegistry.role } : {}), ...(agentRegistry.systemPrompt !== undefined ? { system_prompt: agentRegistry.systemPrompt } : {}) } } : {}),
			...(newCustomFields.length > 0 ? {
				new_custom_fields: newCustomFields,
				new_custom_fields_note: `Value(s) stored under new key(s) ${newCustomFields.map(k => `'${k}'`).join(', ')}: this ticket's template does not define such a card${paths.ticketType ? ` (type '${paths.ticketType}')` : ''}. They are shown as extra cards only on a ticket without a template or of a built-in type; runs see them as {key}.`
			} : {}),
			...(independent !== undefined ? { independent_from_parent: independent } : {}),
			// CI-132: the effective values after the update (false without valid Depends On entries / with Follow Children off)
			...(runAfterDependencies !== undefined ? { run_after_dependencies: readRunAfterDependencies(ticketContent) } : {}),
			...(runAfterChildren !== undefined ? { run_after_children: readRunAfterChildren(ticketContent) } : {}),
			...(textNormalized && textNormalized.length > 0 ? { text_normalized: textNormalized } : {}),
			...(statusWarning ? { status_warning: statusWarning } : {}),
			...(newLabels !== undefined ? { labels: newLabels, ...this._undefinedLabelsWarning(newLabels, await this.workspacesExplorerService.getWorkspaceLabels(paths.folderUri)) } : {}),
			...(missingAttachments.length > 0 ? {
				missing_attachments: missingAttachments,
				warning: `Attachment file(s) not found in the ticket's attachments/ folder and NOT linked: ${missingAttachments.join(', ')}. Ask the user to add the file(s) to the ticket (e.g. by uploading them in the ticket view); do not guess other locations.`
			} : {})
		};
	}

	/**
	 * ANYAG-0368: checks the `/Custom/...` paths of an update before anything is written (normalizing input card values
	 * in `updates`). A path whose card the ticket does not have is an error listing the ticket's cards (title, id,
	 * type), except on a ticket without a template (or of a built-in type, whose page shows extra values as cards):
	 * there the value is stored under the new key and the key is returned. A list / entry path that finds nothing to
	 * change is an error too. Throws; nothing has been written then. CI-121: with `textNormalized`, a whole text /
	 * textarea card value gets one list item per line (its path is pushed to it).
	 */
	private async _checkCustomUpdates(paths: ITicketResolvedPaths, wsUri: URI | undefined, ticketContent: string, updates: Record<string, unknown>, textNormalized?: string[]): Promise<string[]> {
		const customPaths = Object.keys(updates).filter(p => /^\/?Custom\//.test(p.trim()));
		if (customPaths.length === 0) {
			return [];
		}
		const schema = await this._readTicketSchema(paths.folderUri, wsUri, paths.ticketType);
		const fields = getTemplateFields(schema);
		const stored = this._parseTicketMd(ticketContent).selfDefinedData;
		const storedKeys = Object.keys(stored);
		const freestyle = isFreestyleTicketType(paths.ticketType);
		const extraKeysAllowed = !schema || (!freestyle && isBuiltInTemplate(schema as { id?: string }));
		const unknown: string[] = [];
		const problems: string[] = [];
		const newKeys: string[] = [];
		let probe = ticketContent;
		for (const rawPath of customPaths) {
			const rest = rawPath.trim().replace(/^\/?Custom\//, '');
			const whole = fields.length > 0 ? findTemplateField(fields, rest) : undefined;
			const segs = whole ? [rest] : rest.split('/').filter(Boolean);
			const key = segs[0];
			if (!key) {
				unknown.push(rawPath);
				continue;
			}
			const fieldDef = whole ?? (fields.length > 0 ? findTemplateField(fields, key) : undefined);
			const storedKey = storedKeys.find(k => k === key) ?? storedKeys.find(k => k.toLowerCase() === key.toLowerCase());
			if (!fieldDef && storedKey === undefined) {
				if (!extraKeysAllowed) {
					unknown.push(rawPath);
					continue;
				}
				if (!newKeys.includes(key)) {
					newKeys.push(key);
				}
			}
			if (segs.length === 1 && fieldDef) {
				try {
					const checked = checkCustomFieldValue(fieldDef, updates[rawPath]);
					updates[rawPath] = textNormalized && isProseCardType(fieldDef.type) ? normalizeItemLinesValue(checked, rawPath, textNormalized) : checked;
				} catch (err) {
					problems.push(`'${rawPath}': ${errorMessageOf(err)}`);
				}
			}
			if (segs.length > 1) {
				const storageKey = fieldDef && typeof fieldDef.label === 'string' && fieldDef.label.trim() && !fieldDef.label.includes('/') ? fieldDef.label : (storedKey ?? key);
				const report: { problem?: string } = {};
				probe = this._applyCustomUpdate(probe, [storageKey, ...segs.slice(1)].join('/'), updates[rawPath], report);
				if (report.problem) {
					problems.push(`'${rawPath}': ${report.problem}`);
				}
			}
		}
		if (unknown.length > 0) {
			const where = freestyle
				? 'This Freestyle ticket\'s cards are defined in its own structure; no AI tool adds a card to it (the user adds cards on the ticket page).'
				: `Add the card to the template '${paths.ticketType}' first (anyagent_generate_custom_module), or use one of the cards above.`;
			throw new Error(`Nothing was changed on ticket ${paths.ticketId}: ${unknown.map(u => `'${u}'`).join(', ')} ${unknown.length === 1 ? 'names no card' : 'name no cards'} of this ticket. Its cards: ${describeTemplateCards(fields)}${storedKeys.length > 0 ? `; stored values: ${storedKeys.map(k => `'${k}'`).join(', ')}` : ''}. Address a card by its title or id. ${where}`);
		}
		if (problems.length > 0) {
			throw new Error(`Nothing was changed on ticket ${paths.ticketId}: ${problems.join(' ')}`);
		}
		return newKeys;
	}

	/**
	 * 5. anyagent_manage_links (CI-118): validated first (nothing is written when a source / target is missing or a
	 * target is Removed), both sides of a link written, each ticket's change recorded as AI Agent.
	 */
	public async manageLinks(options: IManageLinksToolOptions) {
		assertNoUpdateStatusFromDependencies(options);
		const wsUri = await this.findWorkspaceUri(options.workspace_id);
		if (!wsUri) { throw new Error(`Workspace '${options.workspace_id}' not found.`); }
		const asList = (v: unknown): string[] => Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : (typeof v === 'string' && v.trim() ? v.split(',').map(x => x.trim()) : []);
		const linkType = options.link_type === 'depends_on' ? 'depends_on' : 'link';
		const runAfter = options.run_after_dependencies;
		if (runAfter !== undefined && runAfter !== null && linkType !== 'depends_on') {
			throw new Error('Nothing was changed: run_after_dependencies applies to link_type \'depends_on\' only.');
		}
		const res = await this.relationOps.manageLinks(wsUri, asList(options.source_ticket_ids), asList(options.target_ticket_ids), options.action, linkType, 'AI Agent',
			runAfter !== undefined && runAfter !== null ? { runAfterDependencies: coerceRunAfterInput(runAfter) } : undefined);

		// the AI's work log record on every ticket that changed
		const worklogFailed: string[] = [];
		if (options.worklog_record) {
			// ANYAG-0369: by Ticket Path (exact folder), so a ticket ID used twice never gets the record on the wrong ticket
			// UI-102: a changed ticket of another workspace by its Ticket Path in that workspace
			const places = new Map<string, { workspaceId?: string; ticketPath: string }>();
			for (const place of [...res.source_paths.map((ticketPath): { workspaceId?: string; ticketPath: string } => ({ ticketPath })), ...res.changes.map(c => ({ workspaceId: c.workspace_id, ticketPath: c.ticket_path }))]) {
				places.set(`${place.workspaceId ?? ''}\u0000${place.ticketPath}`, place);
			}
			for (const { workspaceId, ticketPath } of places.values()) {
				const root = workspaceId ? await this.findWorkspaceUri(workspaceId) : wsUri;
				if (!root) { continue; }
				const p = await this._checkFolderForTicketPaths(ticketPath === '/' ? root : URI.joinPath(root, ticketPath));
				if (!p) { continue; }
				try {
					await this.appendWorklog(p.worklogMdUri, options.worklog_record);
				} catch (err) {
					worklogFailed.push(`${workspaceId ? `${workspaceId}:` : ''}${ticketPath}: ${(err as Error)?.message || err}`);
				}
			}
		}
		const changedTickets = new Set(res.changes.map(c => c.ticket_id));
		return {
			...res,
			...(worklogFailed.length > 0 ? { worklog_failed: worklogFailed } : {}),
			synchronized_tickets_count: changedTickets.size
		};
	}

	/**
	 * anyagent_move_ticket (CI-118): moves a ticket (with its child tickets) under another ticket of the same workspace or
	 * to the workspace root. The ticket ID stays; Ticket Paths are rewritten; a move record goes on the moved ticket.
	 */
	public async moveTicket(options: IMoveTicketToolOptions) {
		const wsUri = await this.findWorkspaceUri(options.workspace_id, options.ticket_id);
		if (!wsUri) { throw new Error(`Workspace '${options.workspace_id}' not found.`); }
		const paths = await this.resolveTicketPaths(wsUri, options.ticket_id);
		if (!paths) { throw new Error(`Ticket '${options.ticket_id}' not found in workspace '${options.workspace_id}'.`); }
		const targetRef = (options.target_parent_id ?? '').trim();
		if (!targetRef) { throw new Error(`target_parent_id is required: a ticket ID / Ticket Path of workspace '${options.workspace_id}', or '/' for the workspace root.`); }
		let targetUri: URI;
		if (targetRef === '/' || targetRef.toLowerCase() === 'root') {
			targetUri = wsUri;
		} else {
			const all = await this.relationOps.scanWorkspaceTickets(wsUri);
			const target = this.relationOps.findTicket(all, targetRef);
			if (!target) {
				throw new Error(`Target '${targetRef}' is not a ticket of workspace '${options.workspace_id}' (missing, or in another workspace: tickets only move inside their own workspace).`);
			}
			targetUri = target.folderUri;
		}
		const res = await this.relationOps.moveTicket(paths.folderUri, targetUri, 'AI Agent', wsUri);
		if (options.worklog_record) {
			const moved = await this._checkFolderForTicketPaths(URI.joinPath(targetUri, basename(paths.folderUri)));
			if (moved) {
				try {
					await this.appendWorklog(moved.worklogMdUri, options.worklog_record);
				} catch (err) {
					res.failed.push({ ticket_id: res.ticket_id, ticket_path: res.to, error: `work log record not written: ${(err as Error)?.message || err}` });
					res.success = false;
				}
			}
		}
		return res;
	}

	/** anyagent_check_ticket_relations (CI-118): the read-only relation check of a workspace. */
	public async checkTicketRelations(options: { workspace_id: string }) {
		const wsUri = await this.findWorkspaceUri(options.workspace_id);
		if (!wsUri) { throw new Error(`Workspace '${options.workspace_id}' not found.`); }
		return this.relationOps.checkRelations(wsUri);
	}

	/**
	 * anyagent_get_ticket_history: the field change records (CI-50) of a ticket, newest first, parsed from its work log.
	 */
	public async getTicketHistory(options: IGetTicketHistoryToolOptions) {
		assertNoParentPath(options);
		const wsUri = await this.findWorkspaceUri(options.workspace_id, options.ticket_id);
		if (!wsUri) { throw new Error(`Workspace '${options.workspace_id}' not found.`); }
		const paths = await this.resolveTicketPaths(wsUri, options.ticket_id);
		if (!paths) { throw new Error(`Ticket '${options.ticket_id}' not found.`); }

		const limit = Math.max(1, Math.min(500, Math.floor(Number(options.limit) || 50)));
		let sinceMs: number | undefined;
		if (options.since) {
			sinceMs = Date.parse(options.since);
			if (isNaN(sinceMs)) {
				throw new Error(`Invalid 'since' value '${options.since}': use an ISO date or date time (e.g. 2026-11-27 or 2026-11-27T10:00:00).`);
			}
		}
		const includeFullText = options.include_full_text === true && !!options.field;

		const storage = new TicketWorklogStorage(this.fileService);
		const metas = await storage.listWorklogMetas(paths.folderUri);
		const changes: ITicketHistoryChange[] = [];
		let scannedEntries = 0;
		for (const meta of metas) {
			if (changes.length >= limit) {
				break;
			}
			const entry = await storage.readWorklogEntry(paths.folderUri, meta);
			const records = parseTicketChangeRecords(entry.fullContent);
			if (records.length === 0) {
				continue;
			}
			scannedEntries++;
			// newest first inside an entry too
			const sorted = [...records].sort((a, b) => (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0));
			for (const r of sorted) {
				if (changes.length >= limit) {
					break;
				}
				if (sinceMs !== undefined && (Date.parse(r.at) || 0) < sinceMs) {
					continue;
				}
				if (options.field && !ticketChangeRecordMatchesField(r, options.field)) {
					continue;
				}
				const change: ITicketHistoryChange = { ...r, log_file: meta.partFiles[0] };
				if (includeFullText) {
					if (r.oldPath) {
						change.old_full_text = await readTicketFieldVersion(this.fileService, paths.folderUri, r.oldPath);
					}
					if (r.newPath) {
						change.new_full_text = await readTicketFieldVersion(this.fileService, paths.folderUri, r.newPath);
					}
				}
				if (r.field === 'description') {
					// UI-46: the change log keeps the stored form (`<br>`); the AI sees real line breaks
					decodeHistoryDescription(change);
				}
				changes.push(change);
			}
		}

		return {
			ticket_id: paths.ticketId,
			// CI-126: the exact ticket that answered (a ticket ID may exist in more than one folder)
			ticket_path: this._ticketPathOf(wsUri, paths.folderUri),
			workspace_id: paths.workspaceId,
			returned: changes.length,
			limit,
			change_entries_scanned: scannedEntries,
			changes,
			notes: 'Newest first. kind: inline = full old/new values; diff = large text (stats + truncated line diff); blob = large text from / to empty (preview); list = dynamic list / table item changes; binary = media (type, size, sha1 only). oldHash / newHash are the SHA-256 of the full texts, stored (gzip) at oldPath / newPath = .agents/fields/<field_key>.versions/<YYYYMMDD-HHMMSS>_<sha12>.txt.gz relative to the ticket folder; pass field + include_full_text: true to get them.'
		};
	}

	/**
	 * Append standard worklog record into independent Worklogs storage and update worklog.md summary
	 */
	public async appendWorklog(worklogUri: URI, record: IWorklogRecord): Promise<void> {
		try {
			const storage = new TicketWorklogStorage(this.fileService);
			await storage.saveWorklog(dirname(worklogUri), {
				user_request: record.user_request,
				update_summary: record.update_summary,
				update_details: record.update_details,
				update_conclusion: record.update_conclusion,
				commit: record.commit,
				update_by: 'AI Agent'
			});
		} catch (err) {
			console.error('Failed to append worklog via TicketWorklogStorage:', err);
		}
	}

	private _getFormattedDateTime(): string {
		const now = new Date();
		const pad = (n: number) => n.toString().padStart(2, '0');
		return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
	}

	private _getFormattedDateTimeWithSecondsAndTz(): string {
		const now = new Date();
		const pad = (n: number) => n.toString().padStart(2, '0');
		const tzOffset = -now.getTimezoneOffset();
		const sign = tzOffset >= 0 ? '+' : '-';
		const tzHours = pad(Math.floor(Math.abs(tzOffset) / 60));
		const tzMinutes = pad(Math.abs(tzOffset) % 60);
		return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())} ${sign}${tzHours}:${tzMinutes}`;
	}

	// ---------------- Helper Methods ----------------

	/** Reads a ticket file (field references resolved, CI-51), or '' when it does not exist. */
	private async _safeRead(uri: URI): Promise<string> {
		if (await this.fileService.exists(uri)) {
			return readTicketFileResolved(this.fileService, uri);
		}
		return '';
	}

	private _parseTicketMd(content: string): IParsedTicketMd {
		return parseTicketMdForTools(content);
	}

	private _parseReadmeMd(content: string): { title?: string; description?: string } {
		const titleMatch = content.match(/^-\s*\*\*Title\*\*:\s*(.+)$/m);
		// UI-46: decoded to real line breaks (stored with `<br>`)
		const description = readTicketReadmeDescription(content)?.trim();
		return {
			title: titleMatch ? titleMatch[1].trim() : undefined,
			description: description || undefined
		};
	}

	private _parseInstructionMd(content: string): { typePrompt?: string; ticketPrompt?: string } {
		// CI-121: a prompt may have continuation lines (one list item per line)
		const typePrompt = readTicketBlockValue(content, 'Ticket Type Prompt');
		const ticketPrompt = readTicketBlockValue(content, 'Ticket Prompt');
		return {
			typePrompt: typePrompt || undefined,
			ticketPrompt: ticketPrompt || undefined
		};
	}

	/**
	 * Applies one `/Custom/...` update to ticket.md text. ANYAG-0368: `report.problem` is set when a list / card path
	 * found nothing to change (an entry, sub-field or item that does not exist, or a path form this tool does not write),
	 * so the caller can fail instead of reporting a success that changed nothing.
	 */
	private _applyCustomUpdate(content: string, path: string, val: unknown, report?: { problem?: string }): string {
		const parts = path.split('/').filter(Boolean);
		if (parts.length === 0) { return content; }

		// 1. /Custom/<key>/add -> Add items to list, table, or dynamic card
		if (parts.length === 2 && parts[1] === 'add' && val !== undefined && val !== null) {
			const listKey = parts[0];
			const propRegex = new RegExp(`^(\\s*-\\s*\\*\\*${escapeRegExpCharacters(listKey)}\\*\\*:)(.*)$`, 'm');
			const propMatch = content.match(propRegex);

			// Check if listKey is a Data Table JSON object ({ columns, rows, ... })
			if (propMatch && propMatch[2].trim().startsWith('{')) {
				try {
					const parsedObj = JSON.parse(propMatch[2].trim());
					if (parsedObj && typeof parsedObj === 'object' && Array.isArray(parsedObj.rows)) {
						const rowsToAdd = Array.isArray(val) ? val : [val];
						parsedObj.rows.push(...rowsToAdd);
						content = content.replace(propRegex, () => `  - **${listKey}**: ${JSON.stringify(parsedObj)}`);
						return content;
					}
				} catch { }
			}

			// Check if listKey is stored as a JSON array / flat line
			const isArrayOrAttachment = Array.isArray(val) || (typeof val === 'object' && isAttachmentLike(val)) || (propMatch && propMatch[2].trim().startsWith('['));

			if (isArrayOrAttachment) {
				let existingArr: unknown[] = [];
				if (propMatch && propMatch[2].trim().startsWith('[')) {
					try { existingArr = JSON.parse(propMatch[2].trim()); } catch { }
					if (!Array.isArray(existingArr)) { existingArr = []; }
				} else if (propMatch && propMatch[2].trim()) {
					existingArr = [{ name: propMatch[2].trim() }];
				}

				const itemsToAdd = Array.isArray(val) ? val : [val];
				for (const item of itemsToAdd) {
					const itemName = typeof item === 'object' && item ? (itemIdentity(item) || JSON.stringify(item)) : String(item);
					const exists = existingArr.some(e => {
						const eName = typeof e === 'object' && e ? (itemIdentity(e) || JSON.stringify(e)) : String(e);
						return eName === itemName;
					});
					if (!exists) {
						existingArr.push(item);
					}
				}

				const updatedJson = JSON.stringify(existingArr);
				if (propMatch) {
					content = content.replace(propRegex, () => `  - **${listKey}**: ${updatedJson}`);
				} else {
					if (/^-\s*\*\*Self Defined Data Value\*\*:/m.test(content)) {
						content = content.replace(/(^-\s*\*\*Self Defined Data Value\**:)/m, (_m, p1) => `${p1}\n  - **${listKey}**: ${updatedJson}`);
					} else if (/### Self Defined Data Value/m.test(content)) {
						content = content.replace(/(### Self Defined Data Value:?\n)/m, (_m, p1) => `${p1}  - **${listKey}**: ${updatedJson}\n`);
					} else {
						content += `\n  - **${listKey}**: ${updatedJson}\n`;
					}
				}
				return content;
			}

			// Otherwise, handle as markdown sub-card block
			const valObj = val as IJsonObject;
			const cardKey = valObj.key || valObj.name || valObj.title || `Item ${Date.now()}`;
			let newCardBlock = `  - **${cardKey}**:\n`;
			for (const [subK, subV] of Object.entries(val)) {
				if (subK === 'key') { continue; }
				newCardBlock += `    - **${subK}**: ${subV}\n`;
			}

			// Find listKey in Self Defined Data Value
			const listRegex = new RegExp(`(  - \\*\\*${escapeRegExpCharacters(listKey)}\\*\\*:\\n?)([\\s\\S]*?)(?=(\\n  - \\*\\*|\\n\\n|\\n###|$))`);
			if (listRegex.test(content)) {
				content = content.replace(listRegex, (_m, p1, p2) => `${p1}${p2}${newCardBlock}`);
			} else {
				if (/^-\s*\*\*Self Defined Data Value\*\*:/m.test(content)) {
					content = content.replace(/(^-\s*\*\*Self Defined Data Value\**:)/m, (_m, p1) => `${p1}\n  - **${listKey}**: ${newCardBlock}`);
				} else if (/### Self Defined Data Value/m.test(content)) {
					content = content.replace(/(### Self Defined Data Value:?\n)/m, (_m, p1) => `${p1}  - **${listKey}**: ${newCardBlock}`);
				} else if (report) {
					report.problem = `ticket.md has no Self Defined Data Value section to add '${listKey}' to`;
				}
			}
			return content;
		}

		// 2. /Custom/<key>/remove or /delete
		if (parts.length === 2 && (parts[1] === 'remove' || parts[1] === 'delete')) {
			const listKey = parts[0];
			const propRegex = new RegExp(`^(\\s*-\\s*\\*\\*${escapeRegExpCharacters(listKey)}\\*\\*:)(.*)$`, 'm');
			const propMatch = content.match(propRegex);
			let removed = false;
			if (propMatch && propMatch[2].trim().startsWith('[')) {
				try {
					let arr = JSON.parse(propMatch[2].trim());
					if (Array.isArray(arr)) {
						const targetName = typeof val === 'object' && val ? itemIdentity(val) : String(val);
						const before = arr.length;
						arr = arr.filter(item => {
							const itemName = typeof item === 'object' && item ? (item.name || item.key || item.title) : String(item);
							return itemName !== targetName;
						});
						removed = arr.length !== before;
						content = content.replace(propRegex, () => `  - **${listKey}**: ${JSON.stringify(arr)}`);
					}
				} catch { }
			}
			if (!removed && report) {
				report.problem = `'${listKey}' has no item named ${JSON.stringify(typeof val === 'object' && val ? itemIdentity(val) : val)} (remove works on a JSON list value, matching an item's name / key / title)`;
			}
			return content;
		}

		// 3. /Custom/<key>/<cardKey>/<attr> -> Update specific attribute of card
		if (parts.length === 3) {
			const [, cardKey, attr] = parts;
			const attrRegex = new RegExp(`(  - \\*\\*${escapeRegExpCharacters(cardKey)}\\*\\*:[\\s\\S]*?    - \\*\\*${escapeRegExpCharacters(attr)}\\*\\*:).*$`, 'm');
			if (attrRegex.test(content)) {
				content = content.replace(attrRegex, (_m, p1) => `${p1} ${val}`);
			} else if (report) {
				report.problem = `no entry '${cardKey}' with a sub-field '${attr}' in '${parts[0]}' (this path only edits an entry stored as an indented Markdown block; a Container stored as a JSON list must be written whole: '/Custom/${parts[0]}': [ ...all entries... ])`;
			}
			return content;
		}

		// 4. /Custom/<key>/<cardKey>: null -> Delete card
		if (parts.length === 2 && (val === null || val === undefined)) {
			const [, cardKey] = parts;
			const cardRegex = new RegExp(`\\n?    - \\*\\*${escapeRegExpCharacters(cardKey)}\\*\\*:[\\s\\S]*?(?=(\\n    - \\*\\*|\\n  - \\*\\*|\\n###|$))`, 'g');
			const next = content.replace(cardRegex, '');
			if (next === content && report) {
				report.problem = `no entry '${cardKey}' in '${parts[0]}' (this path only deletes an entry stored as an indented Markdown block; a Container stored as a JSON list must be written whole: '/Custom/${parts[0]}': [ ...remaining entries... ])`;
			}
			return next;
		}

		// 5. /Custom/<key>: val -> Flat custom property or full array update
		if (parts.length === 1) {
			const key = parts[0];
			const propRegex = new RegExp(`^\\s*-\\s*\\*\\*${escapeRegExpCharacters(key)}\\*\\*:.*$`, 'm');
			const valStr = (typeof val === 'object' && val !== null) ? JSON.stringify(val) : String(val ?? '');
			if (val === null || val === undefined) {
				content = content.replace(propRegex, '');
			} else if (propRegex.test(content)) {
				content = content.replace(propRegex, () => `  - **${key}**: ${valStr}`);
			} else {
				if (/^-\s*\*\*Self Defined Data Value\*\*:/m.test(content)) {
					content = content.replace(/(^-\s*\*\*Self Defined Data Value\**:)/m, (_m, p1) => `${p1}\n  - **${key}**: ${valStr}`);
				} else if (/### Self Defined Data Value/m.test(content)) {
					content = content.replace(/(### Self Defined Data Value:?\n)/m, (_m, p1) => `${p1}  - **${key}**: ${valStr}\n`);
				} else {
					content += `\n  - **${key}**: ${valStr}\n`;
				}
			}
			return content;
		}

		if (report) {
			report.problem = `'/Custom/${path}' is not a path form this tool writes. Use '/Custom/<card>' (whole value), '/Custom/<list>/add', '/Custom/<list>/remove', '/Custom/<list>/<entry>' with null, or '/Custom/<list>/<entry>/<sub-field>'`;
		}
		return content;
	}

	private _extractFieldByPath(data: unknown, path: string): unknown {
		// CI-53: field names match case-insensitively and with spaces as underscores ('/Attributes/Status' -> status,
		// '/Current AI Agent' -> current_ai_agent); '/Attributes/Status' returned nothing before.
		const norm = (k: string): string => k.trim().toLowerCase().replace(/[\s-]+/g, '_');
		const prop = (obj: unknown, key: string): unknown => {
			if (!obj || typeof obj !== 'object') { return undefined; }
			const o = obj as IJsonObject;
			if (o[key] !== undefined) { return o[key]; }
			const want = norm(key);
			const hit = Object.keys(o).find(k => norm(k) === want);
			if (hit !== undefined) { return o[hit]; }
			const links = o['links'];
			if ((want === 'link_to' || want === 'linked_by' || want === 'depends_on' || want === 'run_after_dependencies' || want === 'invalid_relations') && links && typeof links === 'object') {
				return (links as IJsonObject)[want];
			}
			return undefined;
		};
		let clean = path.startsWith('/') ? path.slice(1) : path;
		let curr = data;

		const lowerClean = clean.toLowerCase();
		for (const section of ['Custom/', 'Attributes/', 'Profile/', 'Instructions/']) {
			if (lowerClean.startsWith(section.toLowerCase())) {
				clean = section + clean.slice(section.length);
			}
		}
		if (clean.startsWith('Custom/')) {
			clean = clean.slice('Custom/'.length);
			if (curr && prop(curr, 'self_defined_data') !== undefined) {
				curr = prop(curr, 'self_defined_data');
			}
		} else if (clean.startsWith('Attributes/')) {
			clean = clean.slice('Attributes/'.length);
		} else if (clean.startsWith('Profile/')) {
			clean = clean.slice('Profile/'.length);
			if (curr && prop(curr, 'profile_data') !== undefined) {
				curr = prop(curr, 'profile_data');
			}
		} else if (clean.startsWith('Instructions/')) {
			clean = clean.slice('Instructions/'.length);
			if (curr && prop(curr, 'prompts') !== undefined) {
				curr = prop(curr, 'prompts');
			}
		}

		if (!clean) { return curr; }

		const parts = clean.split('/');
		for (const p of parts) {
			if (curr === undefined || curr === null) { return undefined; }
			if (typeof curr === 'string' && (curr.trim().startsWith('[') || curr.trim().startsWith('{'))) {
				try { curr = JSON.parse(curr); } catch { }
			}
			if (Array.isArray(curr) && /^\d+$/.test(p)) {
				const idx = parseInt(p, 10);
				curr = curr.find(item => item && (item._index === idx || item.id === p)) || curr[idx - 1] || curr[idx];
			} else if (prop(curr, p) !== undefined) {
				curr = prop(curr, p);
			} else if (prop(curr, 'self_defined_data') && prop(prop(curr, 'self_defined_data'), p) !== undefined) {
				curr = prop(prop(curr, 'self_defined_data'), p);
			} else if (prop(curr, 'profile_data') && prop(prop(curr, 'profile_data'), p) !== undefined) {
				curr = prop(prop(curr, 'profile_data'), p);
			} else {
				return undefined;
			}
		}
		return curr;
	}

	private _flattenCustomValues(obj: Record<string, unknown>): Record<string, string> {
		const out: Record<string, string> = {};
		for (const [k, v] of Object.entries(obj)) {
			out[k] = typeof v === 'object' ? JSON.stringify(v) : String(v);
		}
		return out;
	}

	/**
	 * 6. anyagent_operate_ticket_table
	 * Structured AI interface for Data Table primitives & SQLite persistence
	 */
	public async operateTicketTable(options: IOperateTicketTableToolOptions) {
		assertNoParentPath(options);
		const wsUri = await this.findWorkspaceUri(options.workspace_id, options.ticket_id);
		if (!wsUri) {
			throw new Error(`Workspace '${options.workspace_id}' not found.`);
		}

		const paths = await this.resolveTicketPaths(wsUri, options.ticket_id);
		if (!paths) {
			throw new Error(`Ticket '${options.ticket_id}' not found in workspace '${options.workspace_id}'.`);
		}

		let ticketContent = await readTicketFileResolved(this.fileService, paths.ticketMdUri);
		const parsedTicket = this._parseTicketMd(ticketContent);

		const schema = await this._readTicketSchema(paths.folderUri, wsUri, paths.ticketType);

		const requestedField = (options.table_field || '').trim();
		if (!requestedField) {
			throw new Error(`'table_field' is required.`);
		}
		// CI-119: an unknown or missing operation fails before anything is read or written
		if (!(OPERATE_TICKET_TABLE_OPERATIONS as readonly unknown[]).includes(options.operation)) {
			throw new Error(`${options.operation ? `Unknown operation '${options.operation}'` : `'operation' is required`}. Valid operations: ${OPERATE_TICKET_TABLE_OPERATIONS.map(o => `'${o}'`).join(', ')}.`);
		}

		// CI-119: table_field must name one of the ticket's real Data Table cards (by card title or id, case-insensitively);
		// an unknown or ambiguous name fails here, before anything is read or written
		const resolvedTable = resolveTicketTableField(getTemplateFields(schema), schema ? undefined : parsedTicket.selfDefinedData, requestedField, paths.ticketId);
		const matchedSchemaField = resolvedTable.field;
		// a template table's value is stored under its label
		const matchedLabel = matchedSchemaField?.label && !matchedSchemaField.label.includes('/') ? matchedSchemaField.label : undefined;
		const canonicalKey = matchedLabel || resolvedTable.storedKey || requestedField;

		let existingRaw: unknown = parsedTicket.selfDefinedData?.[canonicalKey] ?? parsedTicket.selfDefinedData?.[requestedField];
		if (typeof existingRaw === 'string' && existingRaw.trim().startsWith('{')) {
			try {
				existingRaw = JSON.parse(existingRaw.trim());
			} catch { }
		}

		let columns: Array<{
			id: string;
			name: string;
			label?: string;
			dataType: string;
			primaryKey?: boolean;
			nullable?: boolean;
			defaultValue?: string;
		}> = [];
		let rows: Record<string, unknown>[] = [];
		let dbEngine: 'sqlite' | 'none' = matchedSchemaField?.tableDbEngine === 'none' ? 'none' : 'sqlite';
		let dbPath = '';
		let tableName = canonicalKey.toLowerCase().replace(/[^a-z0-9_]/g, '_') || 'ticket_table';
		let autoSyncDb = Boolean(matchedSchemaField?.tableAutoSyncDb);
		let lastSynced = '';
		// CI-123: "Write changes to the database automatically" (the ticket's own value wins over the template's) and the
		// writes that wait on the card for the user
		let ticketAutoWriteDb: boolean | undefined;
		let pendingDbWrites: IPendingTableDbWrite[] = [];
		const keptTableValue: IJsonObject = {};

		if (existingRaw && typeof existingRaw === 'object' && !Array.isArray(existingRaw)) {
			const existingObj = existingRaw as IJsonObject;
			if (Array.isArray(existingObj.columns)) { columns = existingObj.columns; }
			if (Array.isArray(existingObj.rows)) { rows = existingObj.rows; }
			if (existingObj.dbEngine) { dbEngine = existingObj.dbEngine === 'none' ? 'none' : 'sqlite'; }
			if (existingObj.dbPath !== undefined) { dbPath = String(existingObj.dbPath); }
			if (existingObj.tableName !== undefined) { tableName = String(existingObj.tableName); }
			if (existingObj.autoSyncDb !== undefined) { autoSyncDb = Boolean(existingObj.autoSyncDb); }
			if (existingObj.lastSynced) { lastSynced = String(existingObj.lastSynced); }
			if (typeof existingObj.autoWriteDb === 'boolean') { ticketAutoWriteDb = existingObj.autoWriteDb; }
			pendingDbWrites = parsePendingTableDbWrites(existingObj.pendingDbWrites);
			// kept as they are: the SQL statement, the page size, the ticket's own option and the last database choice
			for (const key of ['sqlQuery', 'pageSize', 'autoWriteDb', 'lastDbWrite']) {
				if (existingObj[key] !== undefined) { keptTableValue[key] = existingObj[key]; }
			}
		} else if (Array.isArray(existingRaw)) {
			rows = existingRaw;
		}

		if (columns.length === 0 && Array.isArray(matchedSchemaField?.tableColumns) && matchedSchemaField.tableColumns.length > 0) {
			columns = JSON.parse(JSON.stringify(matchedSchemaField.tableColumns));
		}
		if (!dbPath && matchedSchemaField?.tableDbPath) {
			dbPath = String(matchedSchemaField.tableDbPath);
		}
		if (rows.length === 0 && !dbPath && Array.isArray(matchedSchemaField?.tableRows) && matchedSchemaField.tableRows.length > 0 && !existingRaw) {
			rows = JSON.parse(JSON.stringify(matchedSchemaField.tableRows));
		}
		if (matchedSchemaField?.tableDbTableName && (!existingRaw || !(existingRaw as IJsonObject).tableName)) {
			tableName = String(matchedSchemaField.tableDbTableName);
		}
		if (columns.length === 0) {
			columns = [
				{ id: 'col_1', name: 'id', label: 'id', dataType: 'INTEGER', primaryKey: true, nullable: false },
				{ id: 'col_2', name: 'name', label: 'name', dataType: 'TEXT', primaryKey: false, nullable: true }
			];
		}

		if (options.db_path !== undefined) {
			dbPath = String(options.db_path).trim();
		}
		if (options.db_table_name !== undefined && String(options.db_table_name).trim()) {
			tableName = String(options.db_table_name).trim().replace(/[^a-zA-Z0-9_]/g, '_');
		}
		if (options.auto_sync_db !== undefined) {
			autoSyncDb = Boolean(options.auto_sync_db);
		}

		const autoWriteDb = effectiveTableAutoWriteDb(matchedSchemaField?.tableAutoWriteDb, ticketAutoWriteDb);
		const op = options.operation;
		if (op === 'get_table') {
			return {
				ticket_id: paths.ticketId,
				table_field: canonicalKey,
				columns,
				rows,
				row_count: rows.length,
				db_engine: dbEngine,
				db_path: dbPath,
				db_table_name: tableName,
				auto_sync_db: autoSyncDb,
				auto_write_db: autoWriteDb,
				pending_database_writes: pendingDbWrites.length,
				pending_database_write_list: pendingDbWrites.map(p => ({ summary: p.summary, at: p.at, by: p.by, statements: p.statements })),
				last_synced: lastSynced
			};
		}

		const ensureColumnsForRow = (rowObj: Record<string, unknown>) => {
			if (!rowObj || typeof rowObj !== 'object') { return; }
			for (const k of Object.keys(rowObj)) {
				if (!columns.some(c => c.name.toLowerCase() === k.toLowerCase())) {
					columns.push({
						id: `col_${Date.now()}_${columns.length + 1}`,
						name: k,
						label: k,
						dataType: 'TEXT',
						primaryKey: false,
						nullable: true
					});
				}
			}
		};

		let operationSummary = '';
		let sqliteResult: ISqliteTableOperationResult | undefined = undefined;
		const insertedRows: Record<string, unknown>[] = [];
		let deletedRows: Record<string, unknown>[] = [];

		if (op === 'define_columns') {
			if (!Array.isArray(options.columns) || options.columns.length === 0) {
				throw new Error(`'columns' array is required for operation 'define_columns'.`);
			}
			columns = options.columns.map((c, idx) => ({
				id: `col_${Date.now()}_${idx + 1}`,
				name: String(c.name || `col_${idx + 1}`).trim(),
				label: String(c.name || `col_${idx + 1}`).trim(),
				dataType: String(c.dataType || 'TEXT').trim().toUpperCase(),
				primaryKey: Boolean(c.primaryKey),
				nullable: c.nullable !== false,
				defaultValue: c.defaultValue !== undefined ? String(c.defaultValue) : undefined
			}));
			operationSummary = `Defined ${columns.length} column(s) for table '${canonicalKey}'.`;
		} else if (op === 'insert_rows') {
			const toInsert = Array.isArray(options.rows) ? options.rows : [];
			toInsert.forEach(r => {
				if (r && typeof r === 'object') {
					ensureColumnsForRow(r);
					rows.push({ ...r });
					insertedRows.push({ ...r });
				}
			});
			operationSummary = `Inserted ${toInsert.length} row(s) into table '${canonicalKey}' (total: ${rows.length}).`;
		} else if (op === 'set_rows') {
			const nextRows = Array.isArray(options.rows) ? options.rows : [];
			if (Array.isArray(options.columns) && options.columns.length > 0) {
				columns = options.columns.map((c, idx) => ({
					id: `col_${Date.now()}_${idx + 1}`,
					name: String(c.name || `col_${idx + 1}`).trim(),
					label: String(c.name || `col_${idx + 1}`).trim(),
					dataType: String(c.dataType || 'TEXT').trim().toUpperCase(),
					primaryKey: Boolean(c.primaryKey),
					nullable: c.nullable !== false,
					defaultValue: c.defaultValue !== undefined ? String(c.defaultValue) : undefined
				}));
			}
			nextRows.forEach(r => ensureColumnsForRow(r));
			rows = nextRows.map(r => ({ ...r }));
			operationSummary = `Set ${rows.length} row(s) in table '${canonicalKey}'.`;
		} else if (op === 'update_rows' || op === 'delete_rows') {
			// ANYAG-0370: one way to pick rows per call: row_indices, or match_column + match_value; update_rows without
			// either matches by the primary key column(s) (upsert). Conflicting, incomplete or out-of-range selectors and
			// selectors that match no row are errors; nothing is written then.
			const sel = selectTableRows(options, columns, rows, canonicalKey);
			if (op === 'update_rows') {
				const incoming = Array.isArray(options.rows) ? options.rows.filter(r => r && typeof r === 'object') : [];
				if (incoming.length === 0) {
					throw new Error(`'rows' is required for 'update_rows': the new cell values, e.g. [{ "status": "Applied" }].`);
				}
				let updatedCount = 0;
				let insertedCount = 0;
				if (sel.kind === 'match') {
					if (incoming.length !== 1) {
						throw new Error(`With match_column + match_value, 'update_rows' takes exactly one object in 'rows' (the cells to set on every matching row); got ${incoming.length}.`);
					}
					ensureColumnsForRow(incoming[0]);
					for (const idx of sel.indices) {
						rows[idx] = { ...rows[idx], ...incoming[0] };
						updatedCount++;
					}
				} else if (sel.kind === 'indices') {
					if (incoming.length !== 1 && incoming.length !== sel.indices.length) {
						throw new Error(`With row_indices, 'rows' must hold one object (applied to every listed row) or one object per index (${sel.indices.length}); got ${incoming.length}.`);
					}
					sel.indices.forEach((rIdx, i) => {
						const patch = incoming.length === 1 ? incoming[0] : incoming[i];
						ensureColumnsForRow(patch);
						rows[rIdx] = { ...rows[rIdx], ...patch };
						updatedCount++;
					});
				} else {
					const pkCols = columns.filter(c => c.primaryKey).map(c => c.name);
					if (pkCols.length === 0) {
						throw new Error(`'update_rows' on table '${canonicalKey}' needs row_indices, or match_column + match_value: the table has no primary key column to match rows by (columns: ${columns.map(c => c.name).join(', ')}).`);
					}
					for (const item of incoming) {
						ensureColumnsForRow(item);
						const hasAllPkValues = pkCols.every(pk => item[pk] !== undefined && item[pk] !== null && item[pk] !== '');
						const existingIdx = hasAllPkValues ? rows.findIndex(r => r && pkCols.every(pk => String(r[pk]) === String(item[pk]))) : -1;
						if (existingIdx >= 0) {
							rows[existingIdx] = { ...rows[existingIdx], ...item };
							updatedCount++;
						} else {
							rows.push({ ...item });
							insertedCount++;
						}
					}
				}
				operationSummary = `Updated ${updatedCount} row(s)${insertedCount > 0 ? ` and inserted ${insertedCount} new row(s) (primary key not found)` : ''} in table '${canonicalKey}'.`;
			} else {
				if (sel.kind === 'primary_key') {
					throw new Error(`'delete_rows' needs row_indices (zero-based, e.g. [0, 2]) or match_column + match_value; to remove every row use 'clear_rows'.`);
				}
				const drop = new Set(sel.indices);
				deletedRows = rows.filter((_, idx) => drop.has(idx));
				rows = rows.filter((_, idx) => !drop.has(idx));
				operationSummary = `Deleted ${drop.size} row(s) from table '${canonicalKey}' (remaining: ${rows.length}).`;
			}
		} else if (op === 'clear_rows') {
			deletedRows = rows;
			rows = [];
			operationSummary = `Cleared all rows from table '${canonicalKey}'.`;
		} else if (op === 'bind_sqlite') {
			// CI-119: binding needs a SQLite file (db_path, or one the table already has); nothing is written without it
			if (!dbPath.trim()) {
				throw new Error(`'db_path' is required for operation 'bind_sqlite': table '${canonicalKey}' has no SQLite file yet.`);
			}
			dbEngine = 'sqlite';
			operationSummary = `Bound table '${canonicalKey}' to SQLite file '${dbPath}' (table: '${tableName}').`;
		}

		// CI-123: what the operation means for the bound database. Reads run as before. A change (rows, columns, SQL that
		// changes data, the explicit SQLite operations) is written at once when "Write changes to the database
		// automatically" is on; when it is off, only the ticket's table changes and the write waits on the card for the
		// user (Write to Database / Don't Write). delete_rows and clear_rows are written too (they never were before).
		const isExplicitSqliteOp = isExplicitTableDbOperation(op);
		const isBoundSqlite = dbEngine === 'sqlite' && Boolean(dbPath.trim());
		const dbPlan = planOperateTableDbWrite({ op, columns, rows, insertedRows, deletedRows, sqlQuery: options.sql_query, tableName, dbPath });
		const dbDecision = decideTableDbWrite({ op, plan: dbPlan, autoWriteDb, bound: isBoundSqlite, syncDisabled: options.sync_sqlite === false });
		let databaseWrite: TableDbWriteState = dbDecision.state;
		let databaseWriteMessage = '';
		let databaseWriteStatements: string[] | undefined;
		if (dbDecision.mode === 'pending' && dbPlan) {
			// the exact statements the user confirms: inspect the table (read-only) so a missing table is created and
			// column changes are the real ALTER / CREATE statements
			let databaseColumns: ISqliteTableOperationResult['columns'] | undefined;
			const inspectRuntime = this.instantiationService.invokeFunction(accessor => {
				try { return accessor.get(ITicketWorkflowRuntimeService); } catch { return undefined; }
			});
			if (inspectRuntime) {
				const inspect = await inspectRuntime.executeSqliteTableOperation({ workspaceUri: wsUri, workingDirUri: paths.folderUri, dbPath, tableName, action: 'inspect_schema' });
				if (inspect.success) {
					databaseColumns = inspect.tableExists && Array.isArray(inspect.columns) ? inspect.columns : [];
				}
			}
			const pendingPlan = databaseColumns ? planOperateTableDbWrite({ op, columns, rows, insertedRows, deletedRows, sqlQuery: options.sql_query, tableName, dbPath, databaseColumns }) : dbPlan;
			if (pendingPlan && pendingPlan.statements.length > 0) {
				pendingDbWrites = [...pendingDbWrites, createPendingTableDbWrite(pendingPlan, { by: 'AI Agent', dbPath, tableName })];
				databaseWriteStatements = pendingPlan.statements;
				databaseWriteMessage = pendingTableDbWriteMessage(canonicalKey, pendingPlan.summary, pendingPlan.statements.length);
			} else {
				databaseWrite = 'not_needed';
			}
		}
		const runBindInspect = op === 'bind_sqlite' && options.sync_sqlite !== false && isBoundSqlite;
		const runSqliteNow = dbDecision.mode === 'write' && (isExplicitSqliteOp || Boolean(dbPlan) || runBindInspect);

		if (runSqliteNow) {
			const runtime = this.instantiationService.invokeFunction(accessor => {
				try { return accessor.get(ITicketWorkflowRuntimeService); } catch { return undefined; }
			});
			if (!runtime) {
				if (isExplicitSqliteOp) {
					throw new Error('TicketWorkflowRuntimeService is unavailable for SQLite execution.');
				}
				databaseWrite = 'failed';
				databaseWriteMessage = 'The SQLite runner is not available; the database was not written.';
			} else {
				const sqliteAction: ISqliteTableOperationOptions['action'] = dbPlan
					? dbPlan.action
					: (op === 'load_from_sqlite' ? 'load' : op === 'bind_sqlite' ? 'inspect_schema' : 'query');

				const sqRes = await runtime.executeSqliteTableOperation({
					workspaceUri: wsUri,
					workingDirUri: paths.folderUri,
					dbPath,
					tableName,
					action: sqliteAction,
					columns,
					rows: dbPlan?.rows ?? rows,
					whereClause: dbPlan?.whereClause,
					sqlQuery: options.sql_query,
					// CI-54: the statements go into the ticket's work log
					sqlLog: { ticketUri: paths.folderUri, actor: 'AI Agent', component: canonicalKey, action: `AI tool anyagent_operate_ticket_table (${op})` }
				});
				sqliteResult = sqRes;

				if (!sqRes.success && isExplicitSqliteOp) {
					throw new Error(sqRes.error || `SQLite operation '${op}' failed.`);
				}
				if (!sqRes.success) {
					if (dbPlan) {
						databaseWrite = 'failed';
						databaseWriteMessage = sqRes.error || 'Writing to the database failed.';
					}
				} else {
					if (op === 'load_from_sqlite') {
						if (Array.isArray(sqRes.columns) && sqRes.columns.length > 0) {
							columns = sqRes.columns;
						}
						if (Array.isArray(sqRes.rows)) {
							rows = sqRes.rows;
						}
					} else {
						rows = rowsAfterConfirmedWrite(op, rows, sqRes.rows);
					}
					lastSynced = new Date().toISOString();
					if (!operationSummary) {
						operationSummary = sqRes.message || `Executed SQLite operation '${op}' on '${tableName}'.`;
					}
				}
			}
		}
		if (dbDecision.mode === 'pending' && !operationSummary) {
			operationSummary = `Database write of '${op}' waits for the user's confirmation on table '${canonicalKey}'.`;
		}

		// CI-123: the SQL statement, page size, the ticket's own option and the last database choice are kept
		const updatedTablePayload: IJsonObject = {
			...keptTableValue,
			columns,
			rows,
			dbEngine,
			dbPath,
			tableName,
			autoSyncDb,
			lastSynced,
			pendingDbWrites: pendingDbWrites.length > 0 ? pendingDbWrites : undefined
		};

		ticketContent = this._applyCustomUpdate(ticketContent, canonicalKey, updatedTablePayload);
		await writeTicketFile(this.fileService, paths.ticketMdUri, ticketContent, 'AI Agent');

		if (options.worklog_record) {
			await this.appendWorklog(paths.worklogMdUri, options.worklog_record);
		}

		return {
			success: true,
			ticket_id: paths.ticketId,
			table_field: canonicalKey,
			operation: op,
			summary: operationSummary,
			columns,
			rows,
			row_count: rows.length,
			db_engine: dbEngine,
			db_path: dbPath,
			db_table_name: tableName,
			auto_write_db: autoWriteDb,
			database_write: databaseWrite,
			database_write_message: databaseWriteMessage || undefined,
			database_write_statements: databaseWriteStatements,
			pending_database_writes: pendingDbWrites.length,
			sqlite_result: sqliteResult
		};
	}
}

interface IResolvedTicketTable {
	/** The template (or Freestyle structure) Data Table component, when the ticket has one. */
	readonly field?: ICustomField;
	/** For a ticket without a template: the key its stored table value is saved under. */
	readonly storedKey?: string;
}

/** A stored Self Defined Data value that is a Data Table (`{ columns, rows, ... }` JSON). */
function isStoredTableValue(raw: string | undefined): boolean {
	const text = (raw || '').trim();
	if (!text.startsWith('{')) {
		return false;
	}
	try {
		const parsed = JSON.parse(text);
		return !!parsed && typeof parsed === 'object' && !Array.isArray(parsed) && (Array.isArray(parsed.rows) || Array.isArray(parsed.columns));
	} catch {
		return false;
	}
}

/**
 * CI-119: finds the Data Table card `requested` names among the ticket's real Data Table cards: the `table` components of
 * its template / Freestyle structure, or (a ticket without any structure) the table values stored in it. Matches the card
 * title (label), then the card id, case-insensitively; an exact-case match wins over others that differ only in case.
 * Throws when nothing matches (listing the available tables) or when several cards match.
 */
export function resolveTicketTableField(templateFields: readonly ICustomField[], storedValues: Record<string, string> | undefined, requested: string, ticketId: string): IResolvedTicketTable {
	const wanted = requested.trim();
	const lower = wanted.toLowerCase();
	const pick = <T>(items: readonly T[], key: (item: T) => string | undefined): T[] => {
		const hits = items.filter(item => key(item)?.trim().toLowerCase() === lower);
		const exact = hits.filter(item => key(item)?.trim() === wanted);
		return exact.length === 1 ? exact : hits;
	};
	const tableFields = templateFields.filter(f => f.type === 'table');
	if (tableFields.length > 0) {
		const describe = (f: ICustomField) => `'${f.label || f.id}' (id ${f.id})`;
		let hits = pick(tableFields, f => f.label);
		if (hits.length === 0) {
			hits = pick(tableFields, f => f.id);
		}
		if (hits.length === 1) {
			return { field: hits[0] };
		}
		if (hits.length > 1) {
			throw new Error(`Data Table '${wanted}' is ambiguous in ticket ${ticketId}: ${hits.map(describe).join(', ')} match. Pass the card id as 'table_field'.`);
		}
		throw new Error(`Data Table '${wanted}' not found in ticket ${ticketId}. Available Data Tables: ${tableFields.map(describe).join(', ')}.`);
	}
	const storedKeys = Object.keys(storedValues || {}).filter(k => isStoredTableValue(storedValues?.[k]));
	if (storedKeys.length > 0) {
		const hits = pick(storedKeys, k => k);
		if (hits.length === 1) {
			return { storedKey: hits[0] };
		}
		if (hits.length > 1) {
			throw new Error(`Data Table '${wanted}' is ambiguous in ticket ${ticketId}: ${hits.map(k => `'${k}'`).join(', ')} match. Pass the exact card title as 'table_field'.`);
		}
		throw new Error(`Data Table '${wanted}' not found in ticket ${ticketId}. Available Data Tables: ${storedKeys.map(k => `'${k}'`).join(', ')}.`);
	}
	throw new Error(`Data Table '${wanted}' not found: ticket ${ticketId} has no Data Table card.`);
}

/** UI-46: the Description values of a history record with real line breaks instead of the stored `<br>` tokens. */
function decodeHistoryDescription(change: ITicketHistoryChange): void {
	if (change.old !== undefined) {
		change.old = decodeTicketDescription(change.old);
	}
	if (change.new !== undefined) {
		change.new = decodeTicketDescription(change.new);
	}
	if (change.old_full_text !== undefined) {
		change.old_full_text = decodeTicketDescription(change.old_full_text);
	}
	if (change.new_full_text !== undefined) {
		change.new_full_text = decodeTicketDescription(change.new_full_text);
	}
}

/**
 * CI-95: a status given by an AI tool, checked against the ticket's template statuses: a known one gets the template's
 * spelling; an unknown one is kept (existing workflows may use it) with a warning naming the valid statuses.
 */
export function checkTicketStatus(info: ITicketStatusInfo, status: string): { readonly status: string; readonly warning?: string } {
	const wanted = status.trim();
	const match = findStatusOption(info.options, wanted);
	if (match) {
		return { status: match.status };
	}
	return {
		status: wanted,
		warning: `'${wanted}' is not a status of this ticket's ${info.source === 'template' ? 'template' : 'lifecycle (the system default; its template defines no statuses)'}. It was set anyway; valid statuses: ${info.statuses.join(', ')}.`
	};
}

/** ANYAG-0366: the largest max_depth anyagent_query_workspace_tree accepts. */
export const QUERY_TREE_MAX_DEPTH = 10;

/** ANYAG-0366: max_depth of anyagent_query_workspace_tree: omitted -> 3; a whole number 1..10, anything else an error. */
export function checkQueryTreeMaxDepth(value: unknown): number {
	if (value === undefined || value === null) {
		return 3;
	}
	const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
	if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > QUERY_TREE_MAX_DEPTH) {
		throw new Error(`Invalid max_depth ${JSON.stringify(value)}: use a whole number from 1 to ${QUERY_TREE_MAX_DEPTH} (default 3). 1 lists only the direct children of the base ticket.`);
	}
	return n;
}

/** A select / multiselect option's stored value (`{ value, label }` options store `value ?? label`). */
function optionValueOf(opt: unknown): string {
	if (opt && typeof opt === 'object') {
		const o = opt as { value?: unknown; label?: unknown };
		return String(o.value ?? o.label ?? '');
	}
	return String(opt ?? '');
}

const DATE_FORMS: Record<'date' | 'time' | 'datetime', string> = { date: 'YYYY-MM-DD (e.g. 2026-12-05)', time: 'HH:MM or HH:MM:SS, 24-hour (e.g. 09:30)', datetime: 'YYYY-MM-DDTHH:MM or YYYY-MM-DD HH:MM (e.g. 2026-12-05T09:30)' };

/** CI-121: card types whose value is prose the user reads in a text box (AI input gets one list item per line). */
export function isProseCardType(type: unknown): boolean {
	return type === 'text' || type === 'textarea';
}

/**
 * ANYAG-0367 / ANYAG-0368: checks (and normalizes) a value an AI tool writes to an input card, so the card can show it:
 * number (range / precision), switch ('true' / 'false'), select (one option), multiselect (options, stored as a JSON
 * list), date / time / datetime and their ranges ('start ~ end'). Throws with the accepted form. ANYAG-0384: a runnable card's JSON
 * (prompt, python, shell, http_request, browser, check, git, ssh, tts, media_player, voice_note) is checked by
 * checkRunnableCardValue. Other card types are returned unchanged. Empty values (clearing) and `{variable}` placeholders are accepted as they are.
 */
export function checkCustomFieldValue(field: Pick<ICustomField, 'label' | 'id' | 'type' | 'options' | 'min' | 'max' | 'precision'>, value: unknown): unknown {
	if (value === null || value === undefined) {
		return value;
	}
	const name = `Card '${field.label || field.id}' (${field.type})`;
	// ANYAG-0384: a runnable card's JSON (unknown keys / wrong types used to be stored and ignored)
	if (isRunnableCardValueType(field.type)) {
		return checkRunnableCardValue(String(field.type), value, name);
	}
	const isText = typeof value === 'string';
	const text = isText ? value.trim() : '';
	if (isText && (text === '' || /\{[^{}]+\}/.test(text))) {
		return value;
	}
	const options = (field.options || []).map(optionValueOf).filter(o => o !== '');
	const type = String(field.type);
	switch (type) {
		case 'number': {
			const numCheck = normalizeNumberFieldValue({ label: field.label, min: field.min, max: field.max, precision: field.precision }, value);
			if (!numCheck.ok) {
				throw new Error(numCheck.error);
			}
			return numCheck.value;
		}
		case 'switch':
		case 'boolean': {
			if (typeof value === 'boolean') {
				return value ? 'true' : 'false';
			}
			if (isText && /^(true|false)$/i.test(text)) {
				return text.toLowerCase();
			}
			throw new Error(`${name} takes true or false (a boolean or the text 'true' / 'false'), got ${JSON.stringify(value)}.`);
		}
		case 'select':
		case 'single_select': {
			if (!isText && typeof value !== 'number') {
				throw new Error(`${name} takes one option as text. Options: ${options.map(o => `'${o}'`).join(', ') || '(none defined)'}.`);
			}
			const wanted = String(value).trim();
			if (options.length === 0) {
				return value;
			}
			const hit = options.find(o => o === wanted) ?? options.find(o => o.toLowerCase() === wanted.toLowerCase());
			if (hit === undefined) {
				throw new Error(`${name}: '${wanted}' is not one of its options: ${options.map(o => `'${o}'`).join(', ')}.`);
			}
			return hit;
		}
		case 'multiselect':
		case 'tags': {
			let list: string[];
			if (Array.isArray(value)) {
				list = value.map(v => String(v).trim());
			} else if (isText) {
				list = parseMultiselectValue(text);
			} else {
				throw new Error(`${name} takes a list of options, e.g. ["A", "B"].`);
			}
			if (options.length > 0) {
				const bad = list.filter(v => !options.includes(v) && !options.some(o => o.toLowerCase() === v.toLowerCase()));
				if (bad.length > 0) {
					throw new Error(`${name}: ${bad.map(b => `'${b}'`).join(', ')} ${bad.length === 1 ? 'is not an option' : 'are not options'}. Options: ${options.map(o => `'${o}'`).join(', ')}.`);
				}
				list = list.map(v => options.find(o => o === v) ?? options.find(o => o.toLowerCase() === v.toLowerCase()) ?? v);
			}
			return list;
		}
		case 'date':
		case 'time':
		case 'datetime': {
			const kind = type as 'date' | 'time' | 'datetime';
			if (!isText || toNativeDateValue(kind, text) === undefined) {
				throw new Error(`${name} takes ${DATE_FORMS[kind]}, got ${JSON.stringify(value)}.`);
			}
			return text;
		}
		case 'date_range':
		case 'time_range':
		case 'datetime_range': {
			const kind = type === 'date_range' ? 'date' : type === 'time_range' ? 'time' : 'datetime';
			const form = `one text 'start ~ end' where start and end are ${DATE_FORMS[kind]}, e.g. ${kind === 'date' ? `'2026-12-01 ~ 2026-12-05'` : kind === 'time' ? `'09:00 ~ 18:00'` : `'2026-12-01T09:00 ~ 2026-12-01T18:00'`}`;
			if (!isText || !text.includes('~')) {
				throw new Error(`${name} takes ${form}; got ${JSON.stringify(value)}.`);
			}
			const [start, end] = splitRangeValue(text);
			if ([start, end].some(part => part !== '' && toNativeDateValue(kind, part) === undefined)) {
				throw new Error(`${name} takes ${form}; got ${JSON.stringify(value)}.`);
			}
			return text;
		}
		default:
			return value;
	}
}

/** `'Label' (id x, type t)` for the cards of a template, for error messages. */
export function describeTemplateCards(fields: readonly ICustomField[]): string {
	return fields.length > 0 ? fields.map(f => `'${f.label || f.id}' (id ${f.id}, ${f.type})`).join(', ') : '(none)';
}

function errorMessageOf(err: unknown): string {
	return (err as { message?: unknown } | undefined)?.message ? String((err as Error).message) : String(err);
}

/**
 * ANYAG-0370: the rows an update_rows / delete_rows call picks. Exactly one selector per call: `row_indices`
 * (zero-based, each 0..rows-1) or `match_column` + `match_value` (an existing column; the cell compared as text with
 * the value; at least one row must match); none: `primary_key` (update_rows matches by the primary key columns).
 * Throws on a conflict, an incomplete pair, an unknown column, an index out of range or no matching row.
 */
export function selectTableRows(options: Pick<IOperateTicketTableToolOptions, 'row_indices' | 'match_column' | 'match_value'>, columns: readonly { name: string }[], rows: readonly Record<string, unknown>[], table: string): { kind: 'indices' | 'match'; indices: number[] } | { kind: 'primary_key'; indices: [] } {
	const hasIndices = Array.isArray(options.row_indices) && options.row_indices.length > 0;
	const column = typeof options.match_column === 'string' ? options.match_column.trim() : '';
	const hasValue = options.match_value !== undefined && options.match_value !== null;
	if (column && !hasValue) {
		throw new Error(`match_column '${column}' needs match_value (the cell value to find).`);
	}
	if (!column && hasValue) {
		throw new Error(`match_value needs match_column (the column to compare it with).`);
	}
	if (hasIndices && column) {
		throw new Error(`Pass either row_indices or match_column + match_value, not both: they could pick different rows.`);
	}
	if (hasIndices) {
		const bad = options.row_indices!.filter(i => typeof i !== 'number' || !Number.isInteger(i) || i < 0 || i >= rows.length);
		if (bad.length > 0) {
			throw new Error(`row_indices ${JSON.stringify(bad)} ${rows.length === 0 ? `do not exist: table '${table}' has no rows` : `out of range: table '${table}' has ${rows.length} row(s), indices 0 to ${rows.length - 1} (zero-based)`}.`);
		}
		return { kind: 'indices', indices: [...new Set(options.row_indices!)] };
	}
	if (column) {
		const known = columns.map(c => c.name);
		const actual = known.find(n => n === column) ?? known.find(n => n.toLowerCase() === column.toLowerCase());
		if (actual === undefined) {
			throw new Error(`match_column '${column}' is not a column of table '${table}'. Columns: ${known.join(', ') || '(none)'}.`);
		}
		const wanted = String(options.match_value);
		const indices = rows.map((r, i) => (r && String(r[actual]) === wanted ? i : -1)).filter(i => i >= 0);
		if (indices.length === 0) {
			throw new Error(`No row of table '${table}' has ${actual} = ${JSON.stringify(options.match_value)} (compared as text); nothing was changed.`);
		}
		return { kind: 'match', indices };
	}
	return { kind: 'primary_key', indices: [] };
}
