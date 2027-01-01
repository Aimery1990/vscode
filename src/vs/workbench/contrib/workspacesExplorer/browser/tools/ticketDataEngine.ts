/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { databaseKindOf, isNetworkAddress, isServerDatabase, safeDatabaseTarget } from '../../../../../platform/databases/common/databaseAddress.js';
import { ICustomField, ICustomModule, normalizeNumberFieldValue, parseTableDbRelations, storedTableColumns } from '../../../entityPersistence/common/entityPersistence.js';
import { URI } from '../../../../../base/common/uri.js';
import { basename, dirname, isEqual, relativePath } from '../../../../../base/common/resources.js';
import { IFileService, IFileStat } from '../../../../../platform/files/common/files.js';
import { IWorkspaceChildItem, IWorkspacesExplorerService } from '../../common/workspacesExplorer.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { ISqliteTableOperationOptions, ISqliteTableOperationResult, ITicketWorkflowRuntimeService } from '../../../workflowsManager/browser/ticketWorkflowRuntime.js';
import { createPendingTableDbWrite, decideTableDbWrite, effectiveTableAutoWriteDb, IPendingTableDbWrite, isExplicitTableDbOperation, parsePendingTableDbWrites, pendingTableDbWriteMessage, planOperateTableDbWrite, rowsAfterConfirmedWrite, TableDbWriteState } from '../../../customModules/common/tableDbWrite.js';
import { findTemplateField, getTemplateFields, parseTemplateYaml } from '../../../customModules/common/templateYaml.js';
import { isSnapshotTicketType, moduleFromSnapshot, readTemplateSnapshot } from '../../../customModules/common/templateSnapshot.js';
import { deletedTemplateStatus, listAvailableTemplateLabels, listAvailableTemplates } from '../../../customModules/common/deletedTemplates.js';
import { findTicketTypeTemplate, ticketTypeNotFoundError, withBuiltInTicketTypes } from '../../../customModules/common/ticketTypeChoice.js';
import { createDefaultFreestyleSchema, FREESTYLE_TICKET_TYPE, getProgrammaticTicketTypeError, isFreestyleTicketType, readFreestyleSchema, writeFreestyleSchema } from '../../../customModules/common/freestyleTicket.js';
import { buildFreestyleCards, isFreestyleCardsError } from '../../../customModules/common/freestyleCards.js';
import { isBuiltInTemplate } from '../../../customModules/common/builtInTemplates.js';
import { DEFAULT_TICKET_STATUS_INFO, ITicketStatusInfo } from '../../common/templateStatuses.js';
import { findStatusOption } from '../../common/ticketStatusPicker.js';
import { isSubWorkflowTicketType } from '../../../customModules/common/subWorkflowType.js';
import { escapeRegExpCharacters } from '../../../../../base/common/strings.js';
import { TicketWorklogStorage } from '../ticketWorklogStorage.js';
import { personTickByAi } from '../../../aiAgent/common/aiAgentNeeds.js';
import { IAiRunLimit, limitedStart } from '../../../aiAgent/common/aiRunLimit.js';
import { IOldRunProtection } from '../../../aiAgent/browser/oldRunProtection.js';
import { isChangeOfRun, mayHoldRunRecord } from '../../../aiAgent/common/oldRunRecords.js';
import { readTicketFieldVersion, writeTicketFile } from '../ticketChangeRecorder.js';
import { readTicketFileResolved } from '../ticketFieldFiles.js';
import { readTicketMdForFields } from '../../common/ticketMdRead.js';
import { ticketFieldValueForFile } from '../../common/ticketFieldReferences.js';
import { ITicketChangeRecord, parseTicketChangeRecords, ticketChangeRecordMatchesField } from '../../common/ticketChangeLog.js';
import { IPathService } from '../../../../services/path/common/pathService.js';
import { coerceTicketLabelsInput, hasTicketLabel, isDefinedLabel, ITicketLabelDefinition } from '../../common/ticketLabels.js';
import { readTicketLabels, readTicketStatus, readTopLevelMetadata, setTicketLabelsLine, setTicketStatusLine } from '../../common/workspaceLifecycle.js';
import { IParsedTicketMd, parseTicketMdForTools } from '../../common/ticketMdToolParse.js';
import { isIndependentValue, setIndependentFromParentLine } from '../../common/ticketFollowChildren.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { expandHomePath, getAnyAgentGlobalFolders, getRetiredGlobalWorkspaceCode, getRetiredGlobalWorkspaceMessage } from '../../../customModules/common/anyagentGlobalPaths.js';
import { decodeTicketDescription, readTicketBlockValue, readTicketReadmeDescription, replaceTicketBlockValue, replaceTicketReadmeDescription } from '../../common/ticketDescription.js';
import { normalizeItemLinesValue } from '../../common/textItems.js';
import { checkRunnableCardValue, isRunnableCardValueType } from '../../../customModules/common/ticketCardValues.js';
import { aiWrittenCardValue, applyFieldPatch, cardValueObject, freestyleCardSettings, winningValueCopies } from '../../../customModules/common/freestyleCardSettings.js';
import { quizValueWrittenByTool } from '../../../customModules/common/quizComponent.js';
import { aiAgentValueWithoutSettings, floorAiAgentCardValue, freestyleSettingsAfterValueWrite, IAiLimitAdjustment, parseAiAgentTicketValue, pickAiAgentConfig, setAiAgentSettingsOnField, settleAiAgentMemoryInValue } from '../../../aiAgent/common/aiAgentConfig.js';
import { guardCanvasWrite } from '../../../workflowsManager/browser/workflowCanvasLockGuard.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { assertNoParentPath, assertNoUpdateStatusFromDependencies, computeTicketPath, parseTicketIdList, readInvalidRelationIds, ROOT_TICKET_PATH, TICKET_RELATION_FIELDS, TicketRelationField } from '../../common/ticketRelations.js';
import { TicketRelationOps } from '../ticketRelationOps.js';
import { editTicketTypePrompt, resolveTicketTypePrompt } from '../../common/ticketTypePrompt.js';
import { readDependsOn } from '../../common/ticketDependencies.js';
import { coerceRunAfterInput, readRunAfterChildren, readRunAfterDependencies, setRunAfterChildrenLine, setRunAfterDependenciesLine } from '../../common/ticketAutoRun.js';
import { parseMultiselectValue, splitRangeValue, toNativeDateValue } from '../../../customModules/common/inputComponentDisplay.js';
import { isPlainAttachmentName } from '../../common/ticketAttachmentOpen.js';
import { addAttachmentEntries, removeAttachmentEntry } from '../../common/attachmentFieldEdit.js';
import { withTicketAttachmentChange } from '../ticketAttachmentIntegrity.js';
import { hideSecretValuesForAi } from '../../../customModules/browser/tools/customModuleTools.js';
import { maskCardValuesForAi, maskJsonTextForAi, maskSecretsInTextForWeb } from '../../common/aiSecretMask.js';
import { ITicketSummaryService, TicketSummaryRefreshResult } from '../../common/ticketSummary.js';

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

/** CI-242: the prompt of a ticket's template (a Freestyle structure has none to follow). */
function templatePromptOf(schema: object | null): string | undefined {
	const prompt = schema ? (schema as { prompt?: unknown; id?: unknown }).prompt : undefined;
	return typeof prompt === 'string' && (schema as { id?: unknown }).id !== 'freestyle' ? prompt : undefined;
}

/** CI-136: the `/Custom/...` updates of an updateTicket call, checked before anything is written. */
interface ICheckedCustomUpdates {
	/** Keys stored without a card (ticket without template / built-in type). */
	readonly newKeys: string[];
	/** Per update path: the path in ticket.md (card title + rest) and the card. */
	readonly resolved: Map<string, { readonly storagePath: string; readonly field?: ICustomField }>;
	/** Attachment card items whose file is not in attachments/ (left out of the value). */
	readonly missingAttachments: string[];
	/** File names that get an Attachments Links line ... */
	readonly linkAdd: string[];
	/** ... and names that lose it (unless another Attachment card still lists them). */
	readonly linkRemove: string[];
	/** CI-176: AI Agent limits asked below the defaults without the user's words: raised to the defaults. */
	readonly limitsAdjusted: ITicketLimitAdjustment[];
	/** CI-236: a Freestyle ticket's structure with AI Agent card settings an AI wrote into a card value (saved before the values). */
	freestyleSchema?: ICustomModule;
}

/** CI-176: one AI Agent card limit an AI tool asked below the default (the default was kept). */
export interface ITicketLimitAdjustment extends IAiLimitAdjustment {
	readonly card: string;
}

/** CI-136: the largest file an AI tool copies into a ticket's attachments/ folder (100 MB). */
export const MAX_ATTACHMENT_BYTES = 100 * 1024 * 1024;

/** CI-136: a checked local file to copy into a ticket (its name in attachments/ and its size). */
export interface ILocalSourceFile {
	readonly uri: URI;
	readonly name: string;
	readonly size: number;
}

function formatBytes(n: number): string {
	return n >= 1024 * 1024 ? `${(n / (1024 * 1024)).toFixed(1).replace(/\.0$/, '')} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} bytes`;
}

/** One item of an Attachment card value: a file directly in the ticket's attachments/ folder. */
export interface IAttachmentItem {
	readonly name: string;
	readonly size?: number;
}

/**
 * CI-136: the items of an Attachment card value given by an AI tool: a list (or one item) of {name, size?} objects or
 * plain file names, or that as JSON text. A name must be a plain file name (no folder part); anything else is an error.
 */
export function attachmentItemsOf(value: unknown): IAttachmentItem[] {
	let v = value;
	if (typeof v === 'string' && /^\s*[\[{]/.test(v)) {
		try { v = JSON.parse(v); } catch { }
	}
	const list = Array.isArray(v) ? v : [v];
	const items: IAttachmentItem[] = [];
	for (const raw of list) {
		const name = typeof raw === 'string' ? raw : raw && typeof raw === 'object' ? (raw as IJsonObject).name : undefined;
		if (typeof name !== 'string' || !name.trim()) {
			throw new Error(`an Attachment item is {"name": "<file name>", "size": <bytes>} or a file name; got ${JSON.stringify(raw)}`);
		}
		if (!isPlainAttachmentName(name.trim())) {
			throw new Error(`'${name}' is not a plain file name: an Attachment item names a file directly in the ticket's attachments/ folder (no folder part)`);
		}
		if (!items.some(i => i.name === name.trim())) {
			items.push({ name: name.trim() });
		}
	}
	return items;
}

/** The key an Attachment (any) card's value is stored under in ticket.md: its title, else its id. */
function attachmentCardKey(field: ICustomField): string {
	return typeof field.label === 'string' && field.label.trim() && !field.label.includes('/') ? field.label : field.id;
}

/** The file names an Attachment card's stored value lists (JSON list of {name} / names; anything else: none). */
export function readAttachmentNames(stored: unknown): string[] {
	let v = stored;
	if (typeof v === 'string') {
		if (!v.trim().startsWith('[')) {
			return [];
		}
		try { v = JSON.parse(v); } catch { return []; }
	}
	if (!Array.isArray(v)) {
		return [];
	}
	return v.map(i => typeof i === 'string' ? i : i && typeof i === 'object' ? (i as IJsonObject).name : undefined).filter((n): n is string => typeof n === 'string' && !!n);
}

/** ticket.md with an `### Attachments Links` line for `name` (added when missing). */
export function addAttachmentLinkLine(content: string, name: string): string {
	if (attachmentLinkLineRegExp(name).test(content)) {
		return content;
	}
	const linkLine = `- [${name}](attachments/${encodeURIComponent(name)})`;
	if (/^### Attachments Links\r?\n-\s*None\s*$/m.test(content)) {
		return content.replace(/^### Attachments Links\r?\n-\s*None\s*$/m, `### Attachments Links\n${linkLine}`);
	}
	if (/^### Attachments Links/m.test(content)) {
		return content.replace(/(^### Attachments Links\r?\n)/m, `$1${linkLine}\n`);
	}
	return `${content.replace(/\s*$/, '')}\n\n### Attachments Links\n${linkLine}\n`;
}

/** ticket.md without the `### Attachments Links` line of `name` (the heading goes too when no line is left). */
export function removeAttachmentLinkLine(content: string, name: string): string {
	const next = content.replace(attachmentLinkLineRegExp(name), '');
	return next.replace(/^### Attachments Links\r?\n(?!- \[)(-\s*None[ \t]*(\r?\n|$))?(\r?\n)*/m, '');
}

function attachmentLinkLineRegExp(name: string): RegExp {
	return new RegExp(`^- \\[${escapeRegExpCharacters(name)}\\]\\(.*\\)[ \\t]*(\\r?\\n|$)`, 'm');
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
	link_to?: string;
	/** CI-136: absolute paths of local files copied into the new ticket's attachments/ folder (and put on its Attachment card). */
	attachments?: string[];
	/** CI-136: the Attachment card (title or id) the `attachments` go on; needed when the template has several. */
	attachment_card?: string;
	custom_values?: Record<string, unknown>;
	/** ticket_type "sub_workflow" only: optional definition (object or JSON text: name, nodes, links, inputs, outputs). */
	sub_workflow_definition?: unknown;
	/** CI-189: ticket_type 'freestyle' only: its cards [{type, title, settings, variable_name}] in run order. */
	cards?: unknown;
	worklog_record: IWorklogRecord;
}

/** How the engine treats a create / update call (not tool parameters). */
export interface ITicketWriteMode {
	/**
	 * CI-121: the input comes from an AI tool: its prose (Description, prompts, text / textarea card values) gets one list
	 * item per line ({@link normalizeItemLinesValue}); the result lists the normalized inputs in `text_normalized`.
	 */
	readonly normalizeAiText?: boolean;
	/** CI-321: ticket_type 'freestyle' only: cards the program itself made (not checked like the `cards` of an AI). */
	readonly programCards?: readonly ICustomField[];
	/** UI-177: who made the change, for the work log's "Update By" and a new ticket's "Created By" (CI-314) (default `AI Agent`); `User` for a user's own action. */
	readonly updateBy?: 'User' | 'AI Agent';
	/** CI-330: setting copies the value of a Freestyle Schedule card still has were put into its structure already. */
	readonly settingsAreInStructure?: boolean;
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

/** CI-136: anyagent_manage_attachments. */
export interface IManageAttachmentsToolOptions {
	workspace_id?: string;
	/** Ticket ID or Ticket Path. */
	ticket_id: string;
	action: 'list' | 'add' | 'remove';
	/** The Attachment card (title or id, case-insensitive); optional when the ticket has exactly one. */
	card?: string;
	/** add: absolute path of the local file to copy in. */
	source_path?: string;
	/** add: the name in attachments/ (default: the source's name). remove: the item to take off the card. */
	file_name?: string;
	/** add: replace a file of the same name (default false: an error). */
	overwrite?: boolean;
	/** remove: also delete the file from attachments/ (default false). */
	delete_file?: boolean;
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

/** UI-148: how many bytes of a ticket.md are read first to find its Workspace ID, Ticket ID and Ticket Type. */
const TICKET_ID_HEAD_BYTES = 64 * 1024;

/** UI-148: how many file system calls one ticket scan runs at the same time. */
export const TICKET_SCAN_CONCURRENCY = 24;

/**
 * UI-148: the shared state of one walk over a workspace's folders. Every folder is listed once (one `resolve`), every
 * folder is checked for its ticket files once, however many parts of the walk need it; at most
 * {@link TICKET_SCAN_CONCURRENCY} file system calls run at the same time. File contents are not kept (a ticket.md can
 * be many MB).
 */
interface ITicketScan {
	io<T>(fn: () => Promise<T>): Promise<T>;
	readonly dirs: Map<string, Promise<IFileStat | undefined>>;
	readonly checks: Map<string, Promise<ITicketResolvedPaths | undefined>>;
}

/** One ticket found by `_collectAllWorkspaceTickets`. */
interface ICollectedTicket {
	paths: ITicketResolvedPaths;
	ticketId: string;
	ticketType: string;
	title: string;
	seqNumber?: number;
	code?: string;
}

function newTicketScan(): ITicketScan {
	let running = 0;
	const waiting: Array<() => void> = [];
	return {
		async io<T>(fn: () => Promise<T>): Promise<T> {
			if (running >= TICKET_SCAN_CONCURRENCY) {
				await new Promise<void>(resolve => waiting.push(resolve));
			} else {
				running++;
			}
			try {
				return await fn();
			} finally {
				const next = waiting.shift();
				if (next) { next(); } else { running--; }
			}
		},
		dirs: new Map(), checks: new Map()
	};
}

/** The folders a ticket scan looks into (hidden folders, `~` folders and node_modules are skipped). */
function isScannedTicketFolder(child: IFileStat): boolean {
	return child.isDirectory && !child.name.startsWith('.') && !child.name.startsWith('~') && child.name !== 'node_modules';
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

		// 9. Intelligent Sequence / Type / Fuzzy matching (e.g. "job 0001", "job 1", "0001", "job-0001", "#1", title match).
		// CI-53: an exact ticket ID (e.g. ANYAG-0003) only matches that ID, never another ticket by title.
		const fuzzyMatched = await this._resolveTicketFuzzyOrSequence(workspaceUri, ticketIdOrPath, isExactTicketIdRef(ticketIdOrPath));
		if (fuzzyMatched) {
			return fuzzyMatched;
		}

		return undefined;
	}

	/**
	 * Every ticket folder below `workspaceUri` (6 levels deep), parent before its children in folder order.
	 * UI-148: sibling folders are scanned at the same time and each folder is listed only once (see {@link ITicketScan});
	 * a folder whose ticket file cannot be read is skipped (before, it stopped the scan of its remaining siblings).
	 */
	private async _collectAllWorkspaceTickets(workspaceUri: URI, scan: ITicketScan = newTicketScan()): Promise<ICollectedTicket[]> {
		const visitedFolders = new Set<string>();

		const scanDir = async (dirUri: URI, depth: number): Promise<ICollectedTicket[]> => {
			if (depth > 6) { return []; }
			const fsPath = dirUri.fsPath;
			if (visitedFolders.has(fsPath)) { return []; }
			visitedFolders.add(fsPath);

			const stat = await this._listFolder(scan, dirUri);
			if (!stat?.children) { return []; }
			const perChild = await Promise.all(stat.children.filter(isScannedTicketFolder).map(async child => {
				const found: ICollectedTicket[] = [];
				try {
					const paths = await this._checkFolderForTicketPaths(child.resource, scan);
					if (paths) {
						let title = child.name;
						try {
							const readme = await this._scanRead(scan, paths.readmeMdUri);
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

						found.push({
							paths,
							ticketId: paths.ticketId,
							ticketType: paths.ticketType || '',
							title,
							seqNumber,
							code
						});
					}
				} catch {
					return found;
				}
				found.push(...await scanDir(child.resource, depth + 1));
				return found;
			}));
			return perChild.flat();
		};

		return scanDir(workspaceUri, 0);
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

	/**
	 * The ticket files of a folder, or undefined when it is not a ticket folder. The ticket file is the first of
	 * ticket.md / agent.md / job.md / task.md / note.md / workspace.md found in `.agents`, else in the folder itself.
	 * UI-148: decided from one listing of the folder (and of its `.agents`) instead of up to 14 separate checks; a
	 * name that differs only in upper / lower case is still asked of the file system (case-insensitive disks).
	 */
	private _checkFolderForTicketPaths(folderUri: URI, scan: ITicketScan = newTicketScan()): Promise<ITicketResolvedPaths | undefined> {
		const key = folderUri.toString();
		let pending = scan.checks.get(key);
		if (!pending) {
			pending = this._doCheckFolderForTicketPaths(folderUri, scan);
			scan.checks.set(key, pending);
		}
		return pending;
	}

	private async _doCheckFolderForTicketPaths(folderUri: URI, scan: ITicketScan): Promise<ITicketResolvedPaths | undefined> {
		const agentsDir = URI.joinPath(folderUri, '.agents');
		const altCandidates = ['ticket.md', 'agent.md', 'job.md', 'task.md', 'note.md', 'workspace.md'];
		let ticketMdUri: URI | undefined;

		const folder = await this._listFolder(scan, folderUri);
		if (!folder?.children) {
			return undefined;
		}
		const agents = await this._hasFolderEntry(scan, folder, agentsDir) ? await this._listFolder(scan, agentsDir) : undefined;
		for (const alt of altCandidates) {
			const inAgents = URI.joinPath(agentsDir, alt);
			if (await this._hasFolderEntry(scan, agents, inAgents)) {
				ticketMdUri = inAgents;
				break;
			}
		}
		if (!ticketMdUri) {
			for (const alt of altCandidates) {
				const inRoot = URI.joinPath(folderUri, alt);
				if (await this._hasFolderEntry(scan, folder, inRoot)) {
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
		const baseListing = isAgents ? agents : folder;

		const readmeMdUri = URI.joinPath(baseConfigDir, 'README.md');
		const instructionMdUri = URI.joinPath(baseConfigDir, 'instruction.md');
		let worklogMdUri = URI.joinPath(baseConfigDir, 'worklog.md');
		if (!await this._hasFolderEntry(scan, baseListing, worklogMdUri)) {
			const altWorklog = URI.joinPath(baseConfigDir, 'work_log.md');
			if (await this._hasFolderEntry(scan, baseListing, altWorklog)) {
				worklogMdUri = altWorklog;
			}
		}

		// Parse overview to get ticket ID and workspace ID.
		// UI-148: only the first TICKET_ID_HEAD_BYTES are read (a ticket.md can be many MB; the IDs are at the top). The
		// head is cut to whole lines, so a line found there is the same first match as in the whole file; when one of
		// the three lines is not in the head, the whole file is read.
		const ticketFile = ticketMdUri;
		const head = (await scan.io(() => this.fileService.readFile(ticketFile, { length: TICKET_ID_HEAD_BYTES }))).value;
		const cut = head.byteLength >= TICKET_ID_HEAD_BYTES;
		let content = head.toString();
		if (cut) { content = content.slice(0, content.lastIndexOf('\n') + 1); }
		const matchIds = (text: string) => [
			text.match(/^-\s*\*\*Workspace ID\*\*:\s*(.+)$/m),
			text.match(/^-\s*\*\*Ticket ID\*\*:\s*(.+)$/m),
			text.match(/^-\s*\*\*(?:Ticket Type|Entity Type)\*\*:\s*(.+)$/m)
		] as const;
		let [wsMatch, idMatch, typeMatch] = matchIds(content);
		if (cut && (!wsMatch || !idMatch || !typeMatch)) {
			content = (await scan.io(() => this.fileService.readFile(ticketFile))).value.toString();
			[wsMatch, idMatch, typeMatch] = matchIds(content);
		}

		// Fallback to instruction.md or README.md if not in ticket.md
		if ((!wsMatch || !idMatch) && await this._hasFolderEntry(scan, baseListing, instructionMdUri)) {
			const instContent = (await scan.io(() => this.fileService.readFile(instructionMdUri))).value.toString();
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

	/** UI-148: the folder with its direct children, listed once per scan; undefined when it cannot be listed. */
	private _listFolder(scan: ITicketScan, folderUri: URI): Promise<IFileStat | undefined> {
		const key = folderUri.toString();
		let pending = scan.dirs.get(key);
		if (!pending) {
			pending = scan.io(() => this.fileService.resolve(folderUri)).then(stat => stat, () => undefined);
			scan.dirs.set(key, pending);
		}
		return pending;
	}

	/**
	 * UI-148: whether `uri` (a direct child of the listed folder `folder`) exists, from the listing. Only a name that
	 * differs in upper / lower case is asked of the file system, so a case-insensitive disk answers as before.
	 */
	private async _hasFolderEntry(scan: ITicketScan, folder: IFileStat | undefined, uri: URI): Promise<boolean> {
		if (!folder?.children) {
			return false;
		}
		const name = basename(uri);
		if (folder.children.some(c => c.name === name)) {
			return true;
		}
		const lower = name.toLowerCase();
		if (!folder.children.some(c => c.name.toLowerCase() === lower)) {
			return false;
		}
		return scan.io(() => this.fileService.exists(uri));
	}

	/** UI-148: {@link _safeRead}, using the scan's folder listing instead of an `exists` call. */
	private async _scanRead(scan: ITicketScan, uri: URI): Promise<string> {
		const folder = await this._listFolder(scan, dirname(uri));
		if (!await this._hasFolderEntry(scan, folder, uri)) {
			return '';
		}
		return scan.io(() => readTicketFileResolved(this.fileService, uri));
	}

	/**
	 * UI-148: the text of a ticket.md with its top-level `field` line, read like the Workspaces tree reads it (the top of
	 * the file, then its trailing section, see `readTicketMdForFields`) instead of the whole file (a ticket.md can be
	 * many MB); '' when there is no such file.
	 */
	private async _scanReadFields(scan: ITicketScan, uri: URI, field: string): Promise<string> {
		const folder = await this._listFolder(scan, dirname(uri));
		if (!await this._hasFolderEntry(scan, folder, uri)) {
			return '';
		}
		return (await scan.io(() => readTicketMdForFields(this.fileService, uri, [field]))).text;
	}

	/**
	 * Builds an ultra-compact, token-dense ASCII skeleton tree of the workspace tickets.
	 * Compresses hierarchical information by 95% compared to raw JSON.
	 */
	/**
	 * `strictDepth` (ANYAG-0366, queryWorkspaceTree): exactly `maxDepth` levels are listed; a ticket on the last level
	 * that has children shows `(N sub-items)` instead. Without it, small branches are expanded up to two levels deeper.
	 */
	public buildCompactWorkspaceTree(workspaceUri: URI, activeTicketId?: string, maxDepth: number = 2, strictDepth = false): Promise<string> {
		return this._buildCompactWorkspaceTree(workspaceUri, activeTicketId, maxDepth, strictDepth, newTicketScan());
	}

	/**
	 * UI-148: the sub-tickets of each folder are found once (the "sub-items" count and the expanded branch share them),
	 * title and status are read only for the printed lines, and sibling branches are built at the same time; the text is
	 * the same as building them one by one.
	 */
	private async _buildCompactWorkspaceTree(workspaceUri: URI, activeTicketId: string | undefined, maxDepth: number, strictDepth: boolean, scan: ITicketScan): Promise<string> {
		// UI-73: a short text tag instead of an emoji (this text is shown in the chat)
		const typeEmoji = (type: string): string => `[${(type || 'ticket').toLowerCase()}]`;

		// the sub-ticket folders of a folder (found once per folder); title and status are read only for printed lines
		const subTicketsByFolder = new Map<string, Promise<Array<{ paths: ITicketResolvedPaths; name: string }>>>();
		const getDirectSubTickets = (folderUri: URI): Promise<Array<{ paths: ITicketResolvedPaths; name: string }>> => {
			const key = folderUri.toString();
			let pending = subTicketsByFolder.get(key);
			if (!pending) {
				pending = (async () => {
					const stat = await this._listFolder(scan, folderUri);
					if (!stat?.children) { return []; }
					const items = await Promise.all(stat.children.filter(isScannedTicketFolder).map(async child => {
						try {
							const paths = await this._checkFolderForTicketPaths(child.resource, scan);
							return paths ? { paths, name: child.name } : undefined;
						} catch {
							return undefined;
						}
					}));
					return items.filter((item): item is { paths: ITicketResolvedPaths; name: string } => !!item);
				})();
				subTicketsByFolder.set(key, pending);
			}
			return pending;
		};
		const describe = async (item: { paths: ITicketResolvedPaths; name: string }): Promise<{ title: string; status: string }> => {
			let title = item.name;
			let status = 'Todo';
			try {
				const readme = await this._scanRead(scan, item.paths.readmeMdUri);
				const parsedR = this._parseReadmeMd(readme);
				if (parsedR.title) { title = parsedR.title; }
			} catch { }
			try {
				const ticket = await this._scanReadFields(scan, item.paths.ticketMdUri, 'Status');
				const parsedT = this._parseTicketMd(ticket);
				if (parsedT.status) { status = parsedT.status; }
			} catch { }
			return { title, status };
		};

		const renderBranch = async (dirUri: URI, prefix: string, depth: number): Promise<string[]> => {
			const subTickets = await getDirectSubTickets(dirUri);
			if (subTickets.length === 0) { return []; }

			const blocks = await Promise.all(subTickets.map(async (sub, i): Promise<string[]> => {
				const isLast = (i === subTickets.length - 1);
				const pointer = isLast ? '└\u2500\u2500 ' : '├\u2500\u2500 ';
				const nextPrefix = prefix + (isLast ? '    ' : '\u2502   ');

				const emoji = typeEmoji(sub.paths.ticketType);
				const isFocus = !!(activeTicketId && (sub.paths.ticketId === activeTicketId || sub.paths.ticketId.toLowerCase() === activeTicketId.toLowerCase()));
				const focusBadge = isFocus ? ' [CURRENT FOCUS]' : '';

				const [item, grandChildren] = await Promise.all([describe(sub), getDirectSubTickets(sub.paths.folderUri)]);
				const shouldExpand = strictDepth ? depth < maxDepth : ((depth < maxDepth) || isFocus || (grandChildren.length <= 5 && depth <= maxDepth + 1));

				if (grandChildren.length > 0 && !shouldExpand) {
					return [`${prefix}${pointer}${emoji} ${sub.paths.ticketId} [${sub.paths.ticketType}] ${item.title} (Status: ${item.status}, ${grandChildren.length} sub-items)${focusBadge}`];
				}
				const lines = [`${prefix}${pointer}${emoji} ${sub.paths.ticketId} [${sub.paths.ticketType}] ${item.title} (Status: ${item.status})${focusBadge}`];
				if (grandChildren.length > 0) {
					lines.push(...await renderBranch(sub.paths.folderUri, nextPrefix, depth + 1));
				}
				return lines;
			}));
			return blocks.flat();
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
		assertNoParentPath(options);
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

		// UI-148: the list of all tickets and the tree are built at the same time from one shared scan (each folder is
		// listed and checked once), so a workspace with thousands of folders answers in seconds
		const scan = newTicketScan();
		const [allTickets, treeView] = await Promise.all([
			this._collectAllWorkspaceTickets(baseUri, scan),
			this._buildCompactWorkspaceTree(baseUri, undefined, maxDepth, true, scan)
		]);
		let matches = allTickets;
		const labelFilter = (options.label || '').trim();
		const labelsByTicket = new Map<string, string[]>();
		if (labelFilter) {
			const withLabels = await Promise.all(matches.map(async t => {
				const labels = readTicketLabels(await this._scanReadFields(scan, t.paths.ticketMdUri, 'Labels'));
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
		// CI-136: plain secrets in card values and card settings come back as •••• (the files are not changed)
		let fullData = maskTicketDataSecretsForAi(await this._getFullTicketData(workspaceId, ticketId));
		if (mayHoldRunRecord(JSON.stringify(fullData.self_defined_data ?? ''))) {
			// CI-272: an AI Agent result from before CI-264 that holds what came from a protected location
			const wsUri = await this.findWorkspaceUri(workspaceId, ticketId);
			const folder = wsUri && (await this.resolveTicketPaths(wsUri, ticketId))?.folderUri;
			fullData = await this._oldRuns().answer(fullData, undefined, folder);
		}
		const resolvedNote = this._resolvedTicketNote(ticketId, fullData.ticket_id, fullData.ticket_path);
		if (!fieldPath || fieldPath === '/' || fieldPath === '') {
			// CI-163: the ticket summary with the work log entries after it; related tickets: their summary only
			const summaries = await this._summariesForAi(workspaceId, ticketId, fullData);
			return { ...fullData, ...summaries, ...(resolvedNote ? { resolved_note: resolvedNote } : {}) };
		}
		return {
			ticket_id: fullData.ticket_id,
			ticket_path: fullData.ticket_path,
			field_path: fieldPath,
			value: this._extractExistingField(fullData, fieldPath),
			...(resolvedNote ? { resolved_note: resolvedNote } : {})
		};
	}

	private _summaryService(): ITicketSummaryService | undefined {
		try {
			return this.instantiationService.invokeFunction(accessor => accessor.get(ITicketSummaryService));
		} catch {
			return undefined;
		}
	}

	private _oldRuns(): IOldRunProtection {
		return this.instantiationService.invokeFunction(accessor => accessor.get(IOldRunProtection));
	}

	/**
	 * CI-163: `ticket_summary` (the summary of the ticket and the work log entries written after it) and
	 * `related_ticket_summaries` (parent, children and linked tickets of the same workspace that have a summary: the
	 * summary only). Reading them never fails the ticket read.
	 */
	private async _summariesForAi(workspaceId: string, ticketId: string, fullData: { ticket_id: string; children: readonly { ticket_id: string; full_path: string }[]; links: { link_to: string; linked_by: string; depends_on: string } }): Promise<IJsonObject> {
		const service = this._summaryService();
		if (!service) {
			return {};
		}
		try {
			const wsUri = await this.findWorkspaceUri(workspaceId, ticketId);
			const paths = wsUri ? await this.resolveTicketPaths(wsUri, ticketId) : undefined;
			if (!wsUri || !paths) {
				return {};
			}
			const own = await service.readForAi(paths.folderUri);
			const ticketSummary = {
				...own,
				summary: own.summary === null ? null : maskSecretsInTextForWeb(own.summary),
				entries_after_summary_shown: own.entries_after_summary_shown.map(e => ({ ...e, text: maskSecretsInTextForWeb(e.text) }))
			};
			const related: { folder: URI; ticket_id: string; relation: string }[] = [];
			const seen = new Set<string>([paths.folderUri.toString()]);
			const add = (folder: URI | undefined, id: string, relation: string) => {
				if (folder && !seen.has(folder.toString()) && related.length < 30) {
					seen.add(folder.toString());
					related.push({ folder, ticket_id: id, relation });
				}
			};
			const isRoot = (computeTicketPath(wsUri.path, paths.folderUri.path) ?? ROOT_TICKET_PATH) === ROOT_TICKET_PATH;
			if (!isRoot) {
				const parent = dirname(paths.folderUri);
				add(parent, (await this._checkFolderForTicketPaths(parent))?.ticketId ?? '', 'parent');
			}
			for (const child of fullData.children) {
				add(child.full_path ? URI.joinPath(wsUri, ...child.full_path.split('/').filter(Boolean)) : undefined, child.ticket_id, 'child');
			}
			for (const [field, relation] of [['link_to', 'link_to'], ['linked_by', 'linked_by'], ['depends_on', 'depends_on']] as const) {
				for (const id of parseTicketIdList(fullData.links[field])) {
					if (related.length >= 30) {
						break;
					}
					try {
						const p = await this.resolveTicketPaths(wsUri, id);
						add(p?.folderUri, id, relation);
					} catch {
						// a ticket of another workspace or a missing one: no summary
					}
				}
			}
			const relatedSummaries: IJsonObject[] = [];
			for (const r of related) {
				const s = await service.read(r.folder);
				if (s?.body) {
					relatedSummaries.push({ ticket_id: r.ticket_id || s.ticket, relation: r.relation, summary: maskSecretsInTextForWeb(await this._oldRuns().workLog(r.folder, s.body)), covers_until: s.coversUntil || null, updated: s.updated || null });
				}
			}
			return { ticket_summary: ticketSummary, related_ticket_summaries: relatedSummaries };
		} catch (err) {
			return { ticket_summary_error: `The ticket summary could not be read: ${err instanceof Error ? err.message : String(err)}` };
		}
	}

	/**
	 * CI-208: the cards of a ticket as its page shows them (a Freestyle ticket's own structure, else its template or its
	 * template snapshot) and its folder, for a copy of a card's setting or an attachment.
	 */
	public async readTicketCards(workspaceId: string | undefined, ticketId: string): Promise<{ fields: ICustomField[]; folderUri: URI; ticketId: string; workspaceId: string; ticketType: string }> {
		const wsUri = await this.findWorkspaceUri(workspaceId, ticketId);
		if (!wsUri) {
			throw new Error(`Workspace '${workspaceId ?? ''}' not found.`);
		}
		const paths = await this.resolveTicketPaths(wsUri, ticketId);
		if (!paths) {
			throw new Error(`Ticket '${ticketId}' not found in workspace '${workspaceId || basename(wsUri)}'.`);
		}
		const fields = getTemplateFields(await this._readTicketSchema(paths.folderUri, wsUri, paths.ticketType));
		return { fields, folderUri: paths.folderUri, ticketId: paths.ticketId, workspaceId: paths.workspaceId, ticketType: paths.ticketType };
	}

	/** CI-163: makes the ticket's summary now (anyagent_get_ticket_data refresh_summary: true). */
	public async refreshTicketSummary(workspaceId: string, ticketId: string): Promise<TicketSummaryRefreshResult> {
		const service = this._summaryService();
		if (!service) {
			return { status: 'failed', message: 'The summary could not be made: the ticket summary service is not available.', error: 'ITicketSummaryService not registered' };
		}
		const wsUri = await this.findWorkspaceUri(workspaceId, ticketId);
		if (!wsUri) { throw new Error(`Workspace '${workspaceId}' not found.`); }
		const paths = await this.resolveTicketPaths(wsUri, ticketId);
		if (!paths) { throw new Error(`Ticket '${ticketId}' not found in workspace '${workspaceId}'.`); }
		return service.refresh(paths.folderUri, 'ai');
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
			throw new Error(`Field '${fieldPath}' does not exist on ticket ${fullData.ticket_id} (${fullData.ticket_path}). Readable fields: /Status, /Priority, /Title, /Description, /Labels, /Ticket Path, /Parent Ticket Path, /Parent Ticket ID, /Link To, /Linked By, /Depends On, /Run After Dependencies, /Run After Children${custom.length > 0 ? `, ${custom.map(k => `/Custom/${k}`).join(', ')}` : ''}. Omit field_path to read the whole ticket.`);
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

		// CI-242: the two sides of this ticket's links are repaired first (Link To is the source of Linked By)
		try {
			await this.relationOps.repairLinkPairs(paths.folderUri, 'System');
		} catch (err) {
			console.warn('[TicketDataEngine] Link repair failed:', err);
		}
		// Read files (CI-158: component values exact, so a multi-line value is returned in full, not joined by spaces)
		const ticketContent = await readTicketFileResolved(this.fileService, paths.ticketMdUri, { form: 'exact' });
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
		const typePrompt = resolveTicketTypePrompt(instructionContent, templatePromptOf(schemaDefinition));

		// CI-242: ticket.md is the only source of the values (a legacy .agents/entity_snapshot.json is no fallback)
		const mergedSelfDefinedData: Record<string, unknown> = { ...parsedTicket.selfDefinedData };
		if (isFreestyleTicketType(paths.ticketType)) {
			// CI-330: a Schedule card reads as the page shows it and the scheduler starts it
			for (const f of getTemplateFields(schemaDefinition).filter(f => f.type === 'schedule')) {
				const key = [f.label, f.id].find(k => !!k && mergedSelfDefinedData[k] !== undefined) ?? (f.label || f.id);
				mergedSelfDefinedData[key] = JSON.stringify({ ...cardValueObject(mergedSelfDefinedData[key]), ...freestyleCardSettings(f.type, f, mergedSelfDefinedData[key]) });
			}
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
				// CI-242: the template's prompt unless the ticket changed it (the source says which)
				ticket_type_prompt: typePrompt.text,
				ticket_type_prompt_source: typePrompt.source === 'template' ? 'Template' : 'This ticket',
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
		// CI-189: an AI may create a Freestyle ticket with its own cards (`cards`); other programmatic paths still may not
		const freestyleCards = isFreestyleTicketType(options.ticket_type) ? (mode.programCards ? { fields: [...mode.programCards] } : buildFreestyleCards(options.cards)) : undefined;
		if (isFreestyleCardsError(freestyleCards)) {
			throw new Error(`Nothing was created: ${freestyleCards.error}`);
		}
		if (!freestyleCards && options.cards !== undefined && options.cards !== null) {
			throw new Error(`Nothing was created: 'cards' is only for ticket_type 'freestyle' (a template ticket has its template's cards).`);
		}
		const reservedTypeError = freestyleCards ? undefined : getProgrammaticTicketTypeError(options.ticket_type);
		if (reservedTypeError) {
			throw new Error(reservedTypeError);
		}
		if (freestyleCards) {
			options = { ...options, ticket_type: FREESTYLE_TICKET_TYPE };
		}
		// CI-136: an empty workspace_id is found from the parent ticket's ID prefix, else the current workspace (doc 2.1)
		const wsUri = await this.findWorkspaceUri(options.workspace_id, options.parent_ticket.trim());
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
				throw new Error(`Nothing was created: template ${label} was deleted (${deleted.entry.deletedAt}) and workspace '${options.workspace_id}' has no saved version of it. Available templates: ${available.length ? available.join(', ') : 'none'}.`);
			}
			if (deleted?.kind === 'globalDeleted') {
				templateWarning = `Template '${deleted.entry.name || deleted.entry.id}' was deleted (${deleted.entry.deletedAt}); this ticket was created from the version this workspace still has (${deleted.workspaceCopy?.fsPath}).`;
			}
			// CI-154: a type no template has (id, name or spelling) is refused; a name or other spelling is stored as the
			// template id. Built-in types (Task, Workflow, ...) are known even without their template file.
			if (!isSubWorkflowTicketType(options.ticket_type)) {
				const templates = withBuiltInTicketTypes(await listAvailableTemplates(this.fileService, globalDir, parentFolderUri));
				const matched = findTicketTypeTemplate(templates, options.ticket_type);
				if (!matched) {
					throw new Error(ticketTypeNotFoundError(String(options.ticket_type ?? ''), templates));
				}
				if (matched.id !== options.ticket_type) {
					options = { ...options, ticket_type: matched.id };
				}
			}
		}

		// ANYAG-0367: custom_values keys must name cards of the new ticket's template; values are checked like updateTicket's
		// (before anything is created or a ticket number is taken)
		const isSubWorkflow = isSubWorkflowTicketType(options.ticket_type);
		// CI-136: the files of `attachments` must be local regular files (checked before anything is created)
		const incomingFiles = await this._checkCreateAttachments(options);
		const limitsAdjusted: ITicketLimitAdjustment[] = [];
		const { metadata: customMetadata, newKeys: newCustomFields, missingAttachments, attachmentCard } = await this._prepareCreateCustomValues(options, parentFolderUri, wsUri, isSubWorkflow, mode.normalizeAiText ? textNormalized : undefined, incomingFiles, limitsAdjusted);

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
			linkTo: 'None',
			createdBy: mode.updateBy ?? 'AI Agent',
			ticketPrompt: options.ticket_prompt,
			customMetadata,
			subWorkflowDefinition: isSubWorkflow ? (options.sub_workflow_definition ?? options.custom_values?.definition) : undefined,
			...(freestyleCards ? { allowFreestyle: true } : {}),
			...(incomingFiles.length > 0 ? { attachments: incomingFiles.map(f => f.uri) } : {})
		});

		// CI-189: the Freestyle ticket's own structure: Title, Description, then the given cards
		if (freestyleCards) {
			const schema = createDefaultFreestyleSchema();
			await writeFreestyleSchema(this.fileService, result.uri, { ...schema, fields: [...(schema.fields ?? []), ...freestyleCards.fields] });
		}

		// CI-136: the files copied into attachments/ (a copy that failed is reported, the ticket stays created)
		const attachmentsAdded: { name: string; size: number; card: string | null }[] = [];
		const notCopied: string[] = [];
		for (const f of incomingFiles) {
			if (await this._attachmentFileStat(result.uri, f.name)) {
				attachmentsAdded.push({ name: f.name, size: f.size, card: attachmentCard });
			} else {
				notCopied.push(f.name);
			}
		}

		// 5. Append initial worklog record
		const newPaths = await this._checkFolderForTicketPaths(result.uri);
		if (newPaths && options.worklog_record) {
			await this.appendWorklog(newPaths.worklogMdUri, options.worklog_record, mode.updateBy);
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
			...(freestyleCards ? { cards: freestyleCards.fields.map(f => ({ title: f.label, type: f.type, variable: f.outputVariableName })) } : {}),
			...(incomingFiles.length > 0 ? {
				attachments_added: attachmentsAdded,
				...(attachmentCard === null ? { attachments_note: 'The template has no Attachment card: the files were copied into the ticket\'s attachments/ folder only.' } : {})
			} : {}),
			...(notCopied.length > 0 ? { attachment_warning: `Ticket created, but these files were not copied into its attachments/ folder: ${notCopied.join(', ')}.` } : {}),
			// CI-176: AI Agent limits below the defaults that were raised to them
			...(limitsAdjusted.length > 0 ? { limits_adjusted: limitsAdjusted } : {}),
			...(missingAttachments.length > 0 ? {
				missing_attachments: missingAttachments,
				warning: `Attachment card item(s) of custom_values not put on the card: no such file in the new ticket's attachments/ folder (${missingAttachments.join(', ')}). Pass the files in 'attachments' to copy them in.`
			} : {}),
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
	private async _prepareCreateCustomValues(options: ICreateTicketToolOptions, parentFolderUri: URI, wsUri: URI, isSubWorkflow: boolean, textNormalized?: string[], incomingFiles: readonly ILocalSourceFile[] = [], limitsAdjusted: ITicketLimitAdjustment[] = []): Promise<{ metadata?: Record<string, string>; newKeys: string[]; missingAttachments: string[]; attachmentCard: string | null }> {
		const raw = options.custom_values;
		const newKeys: string[] = [];
		const missingAttachments: string[] = [];
		const cardParam = typeof options.attachment_card === 'string' && options.attachment_card.trim() ? options.attachment_card.trim() : undefined;
		if (raw !== undefined && raw !== null && (typeof raw !== 'object' || Array.isArray(raw))) {
			throw new Error(`Nothing was created: custom_values must be an object { "<card title or id>": value, ... }, got ${Array.isArray(raw) ? 'a list' : typeof raw}.`);
		}
		if (isSubWorkflow) {
			const other = Object.keys(raw || {}).filter(k => k !== 'definition');
			if (other.length > 0) {
				throw new Error(`Nothing was created: a 'sub_workflow' ticket takes no custom_values (${other.map(k => `'${k}'`).join(', ')}); pass its definition in sub_workflow_definition.`);
			}
			if (cardParam) {
				throw new Error(`Nothing was created: attachment_card '${cardParam}' names no card: a 'sub_workflow' ticket has no Attachment card.`);
			}
			return { newKeys, missingAttachments, attachmentCard: null };
		}
		if ((raw === undefined || raw === null) && incomingFiles.length === 0) {
			return { newKeys, missingAttachments, attachmentCard: null };
		}
		const schema = await this._readTicketSchema(parentFolderUri, wsUri, options.ticket_type, false);
		const fields = getTemplateFields(schema);
		// CI-136: the Attachment card the files of `attachments` go on (exactly one, or the one attachment_card names)
		const attachmentCards = fields.filter(f => f.type === 'attachment');
		let targetCard: ICustomField | undefined;
		if (cardParam || incomingFiles.length > 0) {
			const cardList = attachmentCards.length > 0 ? attachmentCards.map(f => `'${f.label || f.id}' (id ${f.id})`).join(', ') : 'none';
			if (cardParam) {
				targetCard = findTemplateField(attachmentCards, cardParam) ?? findTemplateField(attachmentCards, cardParam, { ignoreCase: true });
				if (!targetCard) {
					throw new Error(`Nothing was created: attachment_card '${cardParam}' is not an Attachment card of template '${options.ticket_type}'. Its Attachment cards: ${cardList}.`);
				}
				if (incomingFiles.length === 0) {
					throw new Error(`Nothing was created: attachment_card is used only together with 'attachments' (the files to copy in).`);
				}
			} else if (attachmentCards.length === 1) {
				targetCard = attachmentCards[0];
			} else if (attachmentCards.length > 1) {
				throw new Error(`Nothing was created: template '${options.ticket_type}' has ${attachmentCards.length} Attachment cards (${cardList}); pass attachment_card to say which one gets the files.`);
			}
		}
		const incomingByName = new Map(incomingFiles.map(f => [f.name, f]));
		const out: Record<string, unknown> = {};
		if (!schema) {
			Object.assign(out, raw || {});
		} else {
			const unknown: string[] = [];
			const problems: string[] = [];
			for (const [key, value] of Object.entries(raw || {})) {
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
					if (fieldDef.type === 'attachment') {
						// CI-136: like updateTicket: only files that will be in the new ticket's attachments/ folder (the
						// files of `attachments`) go on the card; the others are listed in missing_attachments
						if (value === null || value === undefined || value === '') {
							continue;
						}
						const kept: IAttachmentItem[] = [];
						for (const item of attachmentItemsOf(value)) {
							const file = incomingByName.get(item.name);
							if (file) {
								kept.push({ name: file.name, size: file.size });
							} else if (!missingAttachments.includes(item.name)) {
								missingAttachments.push(item.name);
							}
						}
						out[storeKey] = kept;
						continue;
					}
					const checked = checkCustomFieldValue(fieldDef, value, { adjusted: limitsAdjusted });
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
		if (targetCard) {
			const key = typeof targetCard.label === 'string' && targetCard.label.trim() ? targetCard.label : targetCard.id;
			const list = Array.isArray(out[key]) ? out[key] as IAttachmentItem[] : [];
			for (const f of incomingFiles) {
				if (!list.some(i => i.name === f.name)) {
					list.push({ name: f.name, size: f.size });
				}
			}
			out[key] = list;
		}
		for (const k of Object.keys(out)) {
			if (out[k] === null || out[k] === undefined) {
				delete out[k];
			}
		}
		if (!schema) {
			newKeys.push(...Object.keys(out));
		}
		const attachmentCard = targetCard ? (typeof targetCard.label === 'string' && targetCard.label.trim() ? targetCard.label : targetCard.id) : null;
		return { metadata: Object.keys(out).length > 0 ? this._flattenCustomValues(out) : undefined, newKeys, missingAttachments, attachmentCard };
	}

	/**
	 * CI-136: the `attachments` of createTicket, checked before anything is created: a list of absolute paths (or
	 * file:// URIs, or ~/...) of local regular files of at most {@link MAX_ATTACHMENT_BYTES}; two files with the same
	 * name are an error.
	 */
	private async _checkCreateAttachments(options: ICreateTicketToolOptions): Promise<ILocalSourceFile[]> {
		const list = options.attachments as unknown;
		if (list === undefined || list === null) {
			return [];
		}
		if (!Array.isArray(list)) {
			throw new Error('Nothing was created: attachments must be a list of absolute paths of local files, e.g. ["/Users/me/Documents/cv.pdf"].');
		}
		const files: ILocalSourceFile[] = [];
		for (const item of list) {
			try {
				const f = await this.checkLocalSourceFile(item);
				if (files.some(x => x.name === f.name)) {
					throw new Error(`two files are named '${f.name}'; the ticket's attachments/ folder can hold only one of them`);
				}
				files.push(f);
			} catch (err) {
				throw new Error(`Nothing was created: attachments ${JSON.stringify(item)}: ${errorMessageOf(err)}.`);
			}
		}
		return files;
	}

	/**
	 * CI-136: a local file an AI tool copies into a ticket: an absolute path (or a file:// URI, or ~/...) of an existing
	 * regular file (not a folder, not a symbolic link) of at most {@link MAX_ATTACHMENT_BYTES}. Web addresses are refused
	 * (nothing is downloaded). Throws the reason.
	 */
	public async checkLocalSourceFile(raw: unknown, fileName?: string): Promise<ILocalSourceFile> {
		const text = typeof raw === 'string' ? raw.trim() : '';
		if (!text) {
			throw new Error('give the absolute path of a local file, e.g. "/Users/me/Documents/cv.pdf"');
		}
		let uri: URI;
		if (/^file:\/\//i.test(text)) {
			uri = URI.parse(text);
		} else if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
			throw new Error('web addresses are not downloaded: give the absolute path of a file on this computer');
		} else if (text.startsWith('~/')) {
			uri = URI.file(expandHomePath(text, this.pathService.userHome({ preferLocal: true }).fsPath));
		} else if (text.startsWith('/')) {
			uri = URI.file(text);
		} else {
			throw new Error('the path must be absolute (start with /), e.g. "/Users/me/Documents/cv.pdf"');
		}
		let stat;
		try {
			stat = await this.fileService.resolve(uri, { resolveMetadata: true });
		} catch {
			throw new Error('no such file');
		}
		if (stat.isSymbolicLink) {
			throw new Error('it is a symbolic link; give the path of the file itself');
		}
		if (stat.isDirectory || !stat.isFile) {
			throw new Error('it is a folder, not a file');
		}
		if (stat.size > MAX_ATTACHMENT_BYTES) {
			throw new Error(`the file is ${formatBytes(stat.size)}; the limit is ${formatBytes(MAX_ATTACHMENT_BYTES)}`);
		}
		const name = (fileName ?? basename(uri)).trim();
		if (!isPlainAttachmentName(name)) {
			throw new Error(`'${name}' is not a plain file name (no folder part)`);
		}
		return { uri, name, size: stat.size };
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
		// unlock it first; the attempt is logged in the ticket's work log and notified. CI-142: the warning always says
		// "delete the ticket" (both modes), then how (CI-118 had dropped it for the Trash mode)
		await this._guardLockedCanvases(paths.folderUri, `AI tool ${DELETE_TICKET_TOOL_NAME}`, options.move_to_trash ? 'delete the ticket (move it to the Trash)' : 'delete the ticket (mark it Removed)');

		// the AI's work log record first (a trashed folder takes its work log along)
		const worklogErrors: string[] = [];
		if (options.worklog_record) {
			try {
				await this.appendWorklogStrict(paths.worklogMdUri, options.worklog_record);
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
		assertRequiredParams(options, ['ticket_id']);
		// CI-126: the place of a ticket (Ticket Path) and its parent / children are its folder: not writable here
		const placePaths = Object.keys(options.updates || {}).filter(isTicketPlaceUpdatePath);
		if (placePaths.length > 0) {
			throw new Error(`Nothing was changed: ${placePaths.map(p => `'${p}'`).join(', ')} cannot be written. A ticket's parent is the folder that contains it and its children are the ticket folders inside it; to give a ticket a new parent (which rewrites its Ticket Path), use anyagent_move_ticket (moveTicket) with target_parent_id.`);
		}
		const wsUri = await this.findWorkspaceUri(options.workspace_id, options.ticket_id);
		const paths = wsUri ? await this.resolveTicketPaths(wsUri, options.ticket_id) : undefined;

		if (!paths) {
			if (!wsUri) { throw new Error(`Workspace '${options.workspace_id}' not found.`); }
			throw new Error(`Ticket '${options.ticket_id}' not found.`);
		}

		// CI-53: every update path must be one this tool writes; an unknown path (e.g. '/Ticket/Status') used to be
		// skipped silently while the call still reported success. Checked before anything is written.
		const updates: Record<string, unknown> = {};
		const unknownPaths: string[] = [];
		for (const [rawPath, rawVal] of Object.entries(options.updates || {})) {
			const special = ['/Labels', 'Labels', '/Attributes/Labels', '/Independent from Parent', 'Independent from Parent', '/Attributes/Independent from Parent', ...RUN_AFTER_DEPENDENCIES_PATHS, ...RUN_AFTER_CHILDREN_PATHS].find(k => k.toLowerCase() === rawPath.trim().toLowerCase());
			const known = special ?? normalizeTicketUpdatePath(rawPath);
			if (known === undefined) {
				unknownPaths.push(rawPath);
			} else {
				updates[known] = rawVal;
			}
		}
		if (unknownPaths.length > 0) {
			throw new Error(`Nothing was changed on ticket ${paths.ticketId}: unknown field path(s) ${unknownPaths.map(u => `'${u}'`).join(', ')}. Use /Title, /Description, /Status, /Priority, /Labels, /Instructions/Ticket Prompt, /Instructions/Ticket Type Prompt, /Instructions/Instruction Notes or /Custom/<field>.`);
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
		const asBefore = [ticketContent, readmeContent, instructionContent];

		// ANYAG-0368: every /Custom/ path is checked before anything is written: its card must exist, input card values
		// must be valid for the card, and a list / entry path must find what it changes
		const checkedCustom = await this._checkCustomUpdates(paths, wsUri, ticketContent, updates, textNormalized, mode.settingsAreInStructure);
		if (checkedCustom.freestyleSchema) {
			await writeFreestyleSchema(this.fileService, paths.folderUri, checkedCustom.freestyleSchema);
		}
		const newCustomFields = checkedCustom.newKeys;

		let ticketModified = false;
		let readmeModified = false;
		let instructionModified = false;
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
		if (Object.keys(updates).length === 0 && newLabels === undefined && independent === undefined && runAfterDependencies === undefined && runAfterChildren === undefined) {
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
			// 6. Prompts in instruction.md
			else if (path === '/Instructions/Ticket Prompt' || path === '/Ticket Prompt') {
				// CI-121: a multi-line prompt is kept as continuation lines (the old ones are replaced, not left behind)
				instructionContent = replaceTicketBlockValue(instructionContent, 'Ticket Prompt', String(rawVal || 'None')).content;
				instructionModified = true;
			}
			else if (path === '/Instructions/Ticket Type Prompt' || path === '/Ticket Type Prompt') {
				// CI-242: the ticket's own prompt ("This ticket"), or its template's again when set to the template text / empty
				const templatePrompt = templatePromptOf(await this._readTicketSchema(paths.folderUri, wsUri, paths.ticketType));
				instructionContent = editTicketTypePrompt(instructionContent, String(rawVal ?? ''), templatePrompt);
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
				// CI-136: the path as checked (card title in any case or id -> the stored title) and the card (its type
				// decides what '/add' writes on an empty card)
				const resolved = checkedCustom.resolved.get(rawPath);
				const cleanPath = resolved?.storagePath ?? path.replace(/^\/?Custom\//, '');
				ticketContent = this._applyCustomUpdate(ticketContent, cleanPath, rawVal, undefined, resolved?.field);
				ticketModified = true;
			}
		}

		// 8. CI-136: Attachment cards only: a file put on a card gets its `### Attachments Links` line; a file taken off a
		// card loses it unless another Attachment card still lists it. No folder is created here; a missing file was left
		// out of the card value (missing_attachments).
		const missingAttachments = checkedCustom.missingAttachments;
		if (checkedCustom.linkAdd.length > 0 || checkedCustom.linkRemove.length > 0) {
			const next = await this._syncAttachmentLinks(paths, wsUri, ticketContent, checkedCustom.linkAdd, checkedCustom.linkRemove);
			if (next !== ticketContent) {
				ticketContent = next;
				ticketModified = true;
			}
		}

		// CI-249: every value was already there (an AI run then does not count it as a change)
		const nothingChanged = !checkedCustom.freestyleSchema && [ticketContent, readmeContent, instructionContent].every((c, i) => c === asBefore[i]);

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
			...(nothingChanged ? { nothing_changed: true } : {}),
			modified_files: [
				ticketModified ? 'ticket.md' : null,
				readmeModified ? 'README.md' : null,
				instructionModified ? 'instruction.md' : null,
				'worklog.md'
			].filter(Boolean),
			applied_updates: updates,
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
			// CI-176: AI Agent limits below the defaults that were raised to them
			...(checkedCustom.limitsAdjusted.length > 0 ? { limits_adjusted: checkedCustom.limitsAdjusted } : {}),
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
	private async _checkCustomUpdates(paths: ITicketResolvedPaths, wsUri: URI | undefined, ticketContent: string, updates: Record<string, unknown>, textNormalized?: string[], settingsAreInStructure = false): Promise<ICheckedCustomUpdates> {
		const out: ICheckedCustomUpdates = { newKeys: [], resolved: new Map(), missingAttachments: [], linkAdd: [], linkRemove: [], limitsAdjusted: [] };
		const customPaths = Object.keys(updates).filter(p => /^\/?Custom\//i.test(p.trim()));
		if (customPaths.length === 0) {
			return out;
		}
		const schema = await this._readTicketSchema(paths.folderUri, wsUri, paths.ticketType);
		const fields = getTemplateFields(schema);
		// CI-136: a card title or id matches case-insensitively (an exact-case match wins)
		const findField = (k: string) => fields.length > 0 ? (findTemplateField(fields, k) ?? findTemplateField(fields, k, { ignoreCase: true })) : undefined;
		const stored = this._parseTicketMd(ticketContent).selfDefinedData;
		const storedKeys = Object.keys(stored);
		const freestyle = isFreestyleTicketType(paths.ticketType);
		const extraKeysAllowed = !schema || (!freestyle && isBuiltInTemplate(schema as { id?: string }));
		const unknown: string[] = [];
		const problems: string[] = [];
		const newKeys = out.newKeys;
		let probe = ticketContent;
		for (const rawPath of customPaths) {
			const rest = rawPath.trim().replace(/^\/?Custom\//i, '');
			const whole = findField(rest);
			const segs = whole ? [rest] : rest.split('/').filter(Boolean);
			const key = segs[0];
			if (!key) {
				unknown.push(rawPath);
				continue;
			}
			const fieldDef = whole ?? findField(key);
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
			// Ticket values are stored under the card's title (what the ticket page reads), also when addressed by id or in
			// another case. (A title containing '/' cannot be written as a flat key, so the given key is kept then.)
			const labelKey = fieldDef && typeof fieldDef.label === 'string' && fieldDef.label.trim() && !fieldDef.label.includes('/') ? fieldDef.label : undefined;
			const storageKey = labelKey ?? (whole ? rest : (storedKey ?? key));
			const storagePath = segs.length === 1 ? storageKey : [storageKey, ...segs.slice(1)].join('/');
			out.resolved.set(rawPath, { storagePath, field: fieldDef });
			if (fieldDef?.type === 'attachment') {
				// CI-136: an attachment card lists files of the ticket's attachments/ folder: a missing file is reported
				// in missing_attachments and not put on the card (nothing is created or copied here)
				try {
					await this._checkAttachmentCardUpdate(paths.folderUri, rawPath, segs, updates, readAttachmentNames(stored[storageKey]), out);
				} catch (err) {
					problems.push(`'${rawPath}': ${errorMessageOf(err)}`);
					continue;
				}
			} else if (segs.length === 1 && fieldDef) {
				try {
					const checked = checkCustomFieldValue(fieldDef, updates[rawPath], { stored: stored[storageKey], adjusted: out.limitsAdjusted });
					updates[rawPath] = textNormalized && isProseCardType(fieldDef.type) ? normalizeItemLinesValue(checked, rawPath, textNormalized) : checked;
					// CI-236 (ANYAG-0995): a Freestyle card has one set of settings, in its structure: settings written into its
					// value go there (a copy in the value would never be used and would differ from the panel)
					const written = freestyle && fieldDef.type === 'ai_agent' ? parseAiAgentTicketValue(updates[rawPath]) : undefined;
					if (written && schema && Object.keys(pickAiAgentConfig(written)).length > 0) {
						out.freestyleSchema ??= JSON.parse(JSON.stringify(schema)) as ICustomModule;
						const target = out.freestyleSchema.fields?.find(f => f.id === fieldDef.id);
						if (target) {
							setAiAgentSettingsOnField(target, freestyleSettingsAfterValueWrite(pickAiAgentConfig(target), pickAiAgentConfig(parseAiAgentTicketValue(stored[storageKey])), pickAiAgentConfig(written)));
							const kept = aiAgentValueWithoutSettings(written);
							updates[rawPath] = typeof updates[rawPath] === 'string' ? JSON.stringify(kept) : kept;
						}
					}
					// CI-238 (ANYAG-0998): the other card types follow their one rule too: on a Freestyle ticket the settings
					// written go into the structure; on a template ticket an AI Prompt / TTS setting written is the ticket's own
					const writtenObj = fieldDef.type !== 'ai_agent' ? cardValueObject(updates[rawPath]) : undefined;
					if (writtenObj) {
						// (CI-307: a Quiz keeps its attempts, and its limits when the tool left them out)
						const adjusted = aiWrittenCardValue(fieldDef.type, fieldDef.type === 'quiz' ? quizValueWrittenByTool(stored[storageKey], writtenObj, freestyle) : writtenObj, freestyle);
						// CI-330: what the value still had of a Schedule goes into the structure with it (the other settings stay as they run)
						const copies = freestyle && !settingsAreInStructure ? winningValueCopies(fieldDef.type, stored[storageKey]) : undefined;
						if ((adjusted.structurePatch || copies) && schema) {
							out.freestyleSchema ??= JSON.parse(JSON.stringify(schema)) as ICustomModule;
							const target = out.freestyleSchema.fields?.find(f => f.id === fieldDef.id);
							if (target) {
								applyFieldPatch(target, { ...copies?.structurePatch, ...adjusted.structurePatch });
							}
						}
						if (JSON.stringify(adjusted.value) !== JSON.stringify(writtenObj)) {
							updates[rawPath] = typeof updates[rawPath] === 'string' ? JSON.stringify(adjusted.value) : adjusted.value;
						}
					}
				} catch (err) {
					problems.push(`'${rawPath}': ${errorMessageOf(err)}`);
				}
			}
			if (segs.length > 1) {
				const report: { problem?: string } = {};
				probe = this._applyCustomUpdate(probe, storagePath, updates[rawPath], report, fieldDef);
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
		return out;
	}

	/**
	 * CI-136: an update of an Attachment card (`/Custom/<card>`, `/add`, `/remove`). The items are file names of the
	 * ticket's attachments/ folder ({name, size} objects or plain names). A file that is not there is left out of the
	 * value and listed in missing_attachments; the size is taken from the file. A name with a path is an error.
	 * Records which names get or lose their Attachments Links line.
	 */
	private async _checkAttachmentCardUpdate(folderUri: URI, rawPath: string, segs: readonly string[], updates: Record<string, unknown>, before: readonly string[], out: ICheckedCustomUpdates): Promise<void> {
		const op = segs.length === 1 ? 'set' : segs.length === 2 && segs[1] === 'add' ? 'add' : segs.length === 2 && (segs[1] === 'remove' || segs[1] === 'delete') ? 'remove' : undefined;
		if (!op) {
			throw new Error(`an Attachment card is written whole ('/Custom/<card>'), or one item at a time with '/Custom/<card>/add' and '/Custom/<card>/remove'`);
		}
		const value = updates[rawPath];
		if (op === 'remove') {
			const name = typeof value === 'object' && value ? itemIdentity(value) : value;
			if (typeof name !== 'string' || !name.trim()) {
				throw new Error(`'/remove' takes the file name to take off the card, e.g. "cv.pdf"`);
			}
			out.linkRemove.push(name.trim());
			return;
		}
		if (op === 'set' && (value === null || value === undefined || value === '')) {
			out.linkRemove.push(...before);
			return;
		}
		const items = attachmentItemsOf(value);
		const kept: IAttachmentItem[] = [];
		for (const item of items) {
			const stat = await this._attachmentFileStat(folderUri, item.name);
			if (!stat) {
				if (!out.missingAttachments.includes(item.name)) {
					out.missingAttachments.push(item.name);
				}
				continue;
			}
			kept.push({ name: item.name, size: stat.size });
			out.linkAdd.push(item.name);
		}
		updates[rawPath] = op === 'add' && Array.isArray(value) === false && kept.length === 1 ? kept[0] : kept;
		if (op === 'set') {
			out.linkRemove.push(...before.filter(n => !kept.some(k => k.name === n)));
		}
	}

	/**
	 * CI-136: ticket.md with an `### Attachments Links` line for each name of `add` whose file exists, and without the
	 * line of each name of `remove` that no Attachment card of the ticket lists any more.
	 */
	private async _syncAttachmentLinks(paths: ITicketResolvedPaths, wsUri: URI | undefined, content: string, add: readonly string[], remove: readonly string[]): Promise<string> {
		let next = content;
		for (const name of new Set(add)) {
			next = addAttachmentLinkLine(next, name);
		}
		if (remove.length > 0) {
			const listed = new Set(await this._attachmentCardNames(paths, wsUri, next));
			for (const name of new Set(remove)) {
				if (!listed.has(name)) {
					next = removeAttachmentLinkLine(next, name);
				}
			}
		}
		return next;
	}

	/** Every file name the Attachment cards of a ticket list (ticket.md text `content`). */
	private async _attachmentCardNames(paths: ITicketResolvedPaths, wsUri: URI | undefined, content: string): Promise<string[]> {
		const cards = getTemplateFields(await this._readTicketSchema(paths.folderUri, wsUri, paths.ticketType)).filter(f => f.type === 'attachment');
		const stored = this._parseTicketMd(content).selfDefinedData;
		return cards.flatMap(f => readAttachmentNames(stored[attachmentCardKey(f)]));
	}

	/** The size of a regular file directly in the ticket's attachments/ folder, or undefined when there is none. */
	private async _attachmentFileStat(folderUri: URI, name: string): Promise<{ size: number } | undefined> {
		try {
			const stat = await this.fileService.resolve(URI.joinPath(folderUri, 'attachments', name), { resolveMetadata: true });
			return stat.isFile ? { size: stat.size } : undefined;
		} catch {
			return undefined;
		}
	}

	/**
	 * 5. anyagent_manage_links (CI-118): validated first (nothing is written when a source / target is missing or a
	 * target is Removed), both sides of a link written, each ticket's change recorded as AI Agent.
	 */
	public async manageLinks(options: IManageLinksToolOptions) {
		assertNoParentPath(options);
		assertNoUpdateStatusFromDependencies(options);
		const firstSource = Array.isArray(options.source_ticket_ids) ? options.source_ticket_ids[0] : typeof options.source_ticket_ids === 'string' ? String(options.source_ticket_ids).split(',')[0] : undefined;
		const wsUri = await this.findWorkspaceUri(options.workspace_id, typeof firstSource === 'string' ? firstSource.trim() : undefined);
		if (!wsUri) { throw new Error(`Workspace '${options.workspace_id}' not found.`); }
		const asList = (v: unknown): string[] => Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : (typeof v === 'string' && v.trim() ? v.split(',').map(x => x.trim()) : []);
		const linkType = options.link_type === 'depends_on' ? 'depends_on' : 'link';
		const runAfter = options.run_after_dependencies;
		if (runAfter !== undefined && runAfter !== null && linkType !== 'depends_on') {
			throw new Error('Nothing was changed: run_after_dependencies applies to link_type \'depends_on\' only.');
		}
		const res = await this.relationOps.manageLinks(wsUri, asList(options.source_ticket_ids), asList(options.target_ticket_ids), options.action, linkType, 'AI Agent',
			runAfter !== undefined && runAfter !== null ? { runAfterDependencies: coerceRunAfterInput(runAfter) } : undefined);

		// the AI's work log record on every ticket that changed (CI-136: only those; a source whose lists and switch
		// stayed as they were gets none)
		const worklogFailed: string[] = [];
		if (options.worklog_record) {
			// ANYAG-0369: by Ticket Path (exact folder), so a ticket ID used twice never gets the record on the wrong ticket
			// UI-102: a changed ticket of another workspace by its Ticket Path in that workspace
			const places = new Map<string, { workspaceId?: string; ticketPath: string }>();
			const switched = new Set(res.run_after_dependencies_changed ?? []);
			const switchedSources = res.source_paths.filter((_, i) => switched.has(res.sources[i]));
			for (const place of [...res.changes.map(c => ({ workspaceId: c.workspace_id, ticketPath: c.ticket_path })), ...switchedSources.map((ticketPath): { workspaceId?: string; ticketPath: string } => ({ ticketPath }))]) {
				places.set(`${place.workspaceId ?? ''}\u0000${place.ticketPath}`, place);
			}
			for (const { workspaceId, ticketPath } of places.values()) {
				const where = `${workspaceId ? `${workspaceId}:` : ''}${ticketPath}`;
				try {
					const root = workspaceId ? await this.findWorkspaceUri(workspaceId) : wsUri;
					const p = root ? await this._checkFolderForTicketPaths(ticketPath === '/' ? root : URI.joinPath(root, ticketPath)) : undefined;
					if (!p) {
						throw new Error('ticket folder not found');
					}
					await this.appendWorklogStrict(p.worklogMdUri, options.worklog_record);
				} catch (err) {
					worklogFailed.push(`${where}: ${(err as Error)?.message || err}`);
				}
			}
		}
		const changedTickets = new Set(res.changes.map(c => c.ticket_id));
		return {
			...res,
			// CI-136: the links were written but a work log record was not: reported as a failure, never a plain success
			...(worklogFailed.length > 0 ? { success: false, worklog_failed: worklogFailed } : {}),
			synchronized_tickets_count: changedTickets.size
		};
	}

	/**
	 * anyagent_move_ticket (CI-118): moves a ticket (with its child tickets) under another ticket of the same workspace or
	 * to the workspace root. The ticket ID stays; Ticket Paths are rewritten; a move record goes on the moved ticket.
	 */
	public async moveTicket(options: IMoveTicketToolOptions) {
		assertNoParentPath(options);
		assertRequiredParams(options, ['ticket_id', 'target_parent_id'], 'target_parent_id: a ticket ID / Ticket Path, or \'/\' for the workspace root.');
		const wsUri = await this.findWorkspaceUri(options.workspace_id, options.ticket_id);
		if (!wsUri) { throw new Error(`Workspace '${options.workspace_id}' not found.`); }
		const targetRef = (options.target_parent_id ?? '').trim();
		if (!targetRef) { throw new Error(`target_parent_id is required: a ticket ID / Ticket Path of workspace '${options.workspace_id}', or '/' for the workspace root.`); }
		// CI-136: a bare ticket ID used by more than one folder is ambiguous (the ticket and the target): the error lists their Ticket Paths
		const all = await this.relationOps.scanWorkspaceTickets(wsUri);
		this._assertOneFolder(all, options.ticket_id, 'ticket_id', options.workspace_id, 'Nothing was moved');
		const paths = await this.resolveTicketPaths(wsUri, options.ticket_id);
		if (!paths) { throw new Error(`Ticket '${options.ticket_id}' not found in workspace '${options.workspace_id}'.`); }
		let targetUri: URI;
		if (targetRef === '/' || targetRef.toLowerCase() === 'root') {
			targetUri = wsUri;
		} else {
			this._assertOneFolder(all, targetRef, 'target_parent_id', options.workspace_id, 'Nothing was moved');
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
					await this.appendWorklogStrict(moved.worklogMdUri, options.worklog_record);
				} catch (err) {
					res.failed.push({ ticket_id: res.ticket_id, ticket_path: res.to, error: `work log record not written: ${(err as Error)?.message || err}` });
					res.success = false;
				}
			}
		}
		return res;
	}

	/**
	 * CI-136: anyagent_manage_attachments: list the files of a ticket's Attachment cards, copy a local file into the
	 * ticket's attachments/ folder and put it on a card, or take a file off a card (optionally deleting the file). add and
	 * remove are checked first (nothing is changed on an error), write the card value (change history), the Attachments
	 * Links line, the attachment change record and the worklog_record.
	 */
	public async manageAttachments(options: IManageAttachmentsToolOptions) {
		assertNoParentPath(options);
		const action = options.action;
		if (action !== 'list' && action !== 'add' && action !== 'remove') {
			throw new Error(`${action ? `Unknown action '${action}'` : `'action' is required`}: use 'list', 'add' or 'remove'.`);
		}
		const ticketRef = typeof options.ticket_id === 'string' ? options.ticket_id.trim() : '';
		if (!ticketRef) {
			throw new Error('\'ticket_id\' is required: the ticket ID (e.g. \'DEMO-0003\') or Ticket Path (e.g. \'DEMO-0001/DEMO-0003\').');
		}
		if (action !== 'list' && !options.worklog_record) {
			throw new Error(`Nothing was changed: worklog_record is required for '${action}' (user_request, update_summary, update_details, update_conclusion).`);
		}
		const wsUri = await this.findWorkspaceUri(options.workspace_id, ticketRef);
		if (!wsUri) { throw new Error(`Workspace '${options.workspace_id ?? ''}' not found.`); }
		const wsLabel = options.workspace_id || basename(wsUri);
		this._assertOneFolder(await this.relationOps.scanWorkspaceTickets(wsUri), ticketRef, 'ticket_id', wsLabel, action === 'list' ? 'Nothing was read' : 'Nothing was changed');
		const paths = await this.resolveTicketPaths(wsUri, ticketRef);
		if (!paths) { throw new Error(`Ticket '${ticketRef}' not found in workspace '${wsLabel}'.`); }
		const ticketPath = this._ticketPathOf(wsUri, paths.folderUri);
		const cards = getTemplateFields(await this._readTicketSchema(paths.folderUri, wsUri, paths.ticketType)).filter(f => f.type === 'attachment');
		const cardText = cards.length > 0 ? cards.map(f => `'${f.label || f.id}' (id ${f.id})`).join(', ') : 'none';
		let ticketContent = await readTicketFileResolved(this.fileService, paths.ticketMdUri);
		const stored = this._parseTicketMd(ticketContent).selfDefinedData;
		const listOf = (f: ICustomField): IAttachmentItem[] => {
			const raw = stored[attachmentCardKey(f)];
			let v: unknown = raw;
			try { v = typeof raw === 'string' && raw.trim().startsWith('[') ? JSON.parse(raw) : raw; } catch { v = undefined; }
			if (!Array.isArray(v)) { return []; }
			return v.map(i => typeof i === 'string' ? { name: i } : i && typeof i === 'object' && typeof (i as IJsonObject).name === 'string' ? { name: (i as IJsonObject).name as string, ...(typeof (i as IJsonObject).size === 'number' ? { size: (i as IJsonObject).size as number } : {}) } : undefined).filter((i): i is IAttachmentItem => !!i);
		};

		// the card: by title or id (case-insensitive); may be left out when the ticket has exactly one Attachment card
		const cardRef = typeof options.card === 'string' && options.card.trim() ? options.card.trim() : undefined;
		let card: ICustomField | undefined;
		if (cardRef) {
			card = findTemplateField(cards, cardRef) ?? findTemplateField(cards, cardRef, { ignoreCase: true });
			if (!card) {
				throw new Error(`${action === 'list' ? 'Nothing was read' : 'Nothing was changed'}: card '${cardRef}' is not an Attachment card of ticket ${paths.ticketId}. Its Attachment cards: ${cardText}.`);
			}
		} else if (action !== 'list') {
			if (cards.length === 0) {
				throw new Error(`Nothing was changed: ticket ${paths.ticketId} has no Attachment card. Add an Attachment card to its template '${paths.ticketType}' first (anyagent_generate_custom_module).`);
			}
			if (cards.length > 1) {
				throw new Error(`Nothing was changed: ticket ${paths.ticketId} has ${cards.length} Attachment cards (${cardText}); pass 'card' to say which one.`);
			}
			card = cards[0];
		}

		// the files of attachments/
		const folderFiles: { name: string; size: number }[] = [];
		try {
			const dir = await this.fileService.resolve(URI.joinPath(paths.folderUri, 'attachments'), { resolveMetadata: true });
			for (const c of dir.children ?? []) {
				if (c.isFile) {
					folderFiles.push({ name: c.name, size: c.size });
				}
			}
		} catch { }
		const describeItems = (f: ICustomField) => listOf(f).map(i => {
			const file = folderFiles.find(x => x.name === i.name);
			return { name: i.name, size: file ? file.size : (i.size ?? null), card: attachmentCardKey(f), file_exists: !!file };
		});

		if (action === 'list') {
			const shown = card ? [card] : cards;
			const onCards = new Set(cards.flatMap(f => listOf(f).map(i => i.name)));
			return {
				success: true,
				ticket_id: paths.ticketId,
				ticket_path: ticketPath,
				action,
				cards: cards.map(attachmentCardKey),
				items: shown.flatMap(describeItems),
				files_not_on_any_card: folderFiles.filter(f => !onCards.has(f.name))
			};
		}
		const cardKey = attachmentCardKey(card!);
		const before = listOf(card!);
		const attachmentsDir = URI.joinPath(paths.folderUri, 'attachments');
		let item: IAttachmentItem;
		let overwritten = false;
		let fileDeleted = false;
		let after: IAttachmentItem[];
		if (action === 'add') {
			let src: ILocalSourceFile;
			try {
				const wanted = typeof options.file_name === 'string' && options.file_name.trim() ? options.file_name.trim() : undefined;
				src = await this.checkLocalSourceFile(options.source_path, wanted);
			} catch (err) {
				throw new Error(`Nothing was changed: source_path ${JSON.stringify(options.source_path ?? null)}: ${errorMessageOf(err)}.`);
			}
			const dest = URI.joinPath(attachmentsDir, src.name);
			if (isEqual(src.uri, dest)) {
				throw new Error(`Nothing was changed: '${src.name}' is already this ticket's file (source_path is inside its attachments/ folder).`);
			}
			const exists = await this.fileService.exists(dest);
			if (exists && options.overwrite !== true) {
				throw new Error(`Nothing was changed: attachments/ of ticket ${paths.ticketId} already has a file named '${src.name}'. Pass overwrite: true to replace it, or file_name to give the new file another name.`);
			}
			await withTicketAttachmentChange(this.fileService, paths.folderUri, 'AI Agent', () => this.fileService.copy(src.uri, dest, true));
			overwritten = exists;
			item = { name: src.name, size: src.size };
			after = addAttachmentEntries(before, [item]);
		} else {
			const name = typeof options.file_name === 'string' ? options.file_name.trim() : '';
			if (!name) {
				throw new Error(`Nothing was changed: 'remove' needs file_name, the item to take off card '${cardKey}'. Its items: ${before.map(i => `'${i.name}'`).join(', ') || 'none'}.`);
			}
			const found = before.find(i => i.name === name);
			if (!found) {
				throw new Error(`Nothing was changed: card '${cardKey}' of ticket ${paths.ticketId} has no item '${name}'. Its items: ${before.map(i => `'${i.name}'`).join(', ') || 'none'}.`);
			}
			if (options.delete_file === true) {
				const others = cards.filter(f => f !== card && listOf(f).some(i => i.name === name)).map(attachmentCardKey);
				if (others.length > 0) {
					throw new Error(`Nothing was changed: '${name}' is also on card ${others.map(o => `'${o}'`).join(', ')}; deleting the file would break that card. Take it off there first, or leave delete_file off.`);
				}
			}
			item = found;
			after = removeAttachmentEntry(before, name);
			if (options.delete_file === true) {
				const fileUri = URI.joinPath(attachmentsDir, name);
				if (await this.fileService.exists(fileUri)) {
					await withTicketAttachmentChange(this.fileService, paths.folderUri, 'AI Agent', () => this.fileService.del(fileUri));
					fileDeleted = true;
				}
			}
		}

		// the card value (recorded in the change history) and the Attachments Links line
		ticketContent = this._applyCustomUpdate(ticketContent, cardKey, after.length > 0 ? after : [], undefined, card);
		ticketContent = await this._syncAttachmentLinks(paths, wsUri, ticketContent, action === 'add' ? [item.name] : [], action === 'remove' ? [item.name] : []);
		ticketContent = ticketContent.replace(/^-\s*\*\*Last Updated At\*\*:\s*.*$/m, `- **Last Updated At**: ${this._getFormattedDateTime()}`);
		ticketContent = ticketContent.replace(/^-\s*\*\*Last Updated By\*\*:\s*.*$/m, `- **Last Updated By**: AI Agent`);
		await writeTicketFile(this.fileService, paths.ticketMdUri, ticketContent, 'AI Agent');

		let worklogError: string | undefined;
		try {
			await this.appendWorklogStrict(paths.worklogMdUri, options.worklog_record!);
		} catch (err) {
			worklogError = errorMessageOf(err);
		}
		return {
			success: worklogError === undefined,
			ticket_id: paths.ticketId,
			ticket_path: ticketPath,
			action,
			card: cardKey,
			item: { name: item.name, size: item.size ?? null },
			...(action === 'add' ? { overwritten } : { file_deleted: fileDeleted }),
			items: after.map(i => ({ name: i.name, size: i.size ?? null })),
			...(worklogError !== undefined ? { worklog_failed: worklogError } : {})
		};
	}

	/**
	 * CI-136: a bare ticket ID (no '/') that more than one folder of the workspace uses names no single ticket: an error
	 * listing their Ticket Paths, so the caller passes the path.
	 */
	private _assertOneFolder(all: readonly { id: string; ticketPath: string }[], ref: string, param: string, workspaceLabel: string, nothingDone: string): void {
		const r = (ref || '').trim();
		if (!r || /[/\\]/.test(r)) {
			return;
		}
		const same = all.filter(t => t.id.trim().toLowerCase() === r.toLowerCase());
		if (same.length > 1) {
			throw new Error(`${nothingDone}: ${param} '${r}' is ambiguous: ${same.length} folders of workspace '${workspaceLabel}' use this ticket ID (${same.map(t => `'${t.ticketPath}'`).join(', ')}). Pass the Ticket Path instead, e.g. '${same[0].ticketPath}'.`);
		}
	}

	/** anyagent_check_ticket_relations (CI-118): the read-only relation check of a workspace. */
	public async checkTicketRelations(options: { workspace_id: string }) {
		assertNoParentPath(options);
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
				// CI-272: an old AI Agent result in a change is shown without what came from a protected location
				const change: ITicketHistoryChange = { ...(isChangeOfRun(r) ? await this._oldRuns().record(paths.folderUri, r) : r), log_file: meta.partFiles[0] };
				if (includeFullText) {
					const full = async (path: string) => {
						const text = await readTicketFieldVersion(this.fileService, paths.folderUri, path);
						return text === undefined || !mayHoldRunRecord(text) ? text : this._oldRuns().value(paths.folderUri, text);
					};
					if (r.oldPath) {
						change.old_full_text = await full(r.oldPath);
					}
					if (r.newPath) {
						change.new_full_text = await full(r.newPath);
					}
				}
				if (r.field === 'description') {
					// UI-46: the change log keeps the stored form (`<br>`); the AI sees real line breaks
					decodeHistoryDescription(change);
				}
				// CI-136: a card's JSON value with a plain secret (an older ticket) is shown with •••• like getTicketData
				change.old = maskJsonTextForAi(change.old);
				change.new = maskJsonTextForAi(change.new);
				change.old_full_text = maskJsonTextForAi(change.old_full_text);
				change.new_full_text = maskJsonTextForAi(change.new_full_text);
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
	public async appendWorklog(worklogUri: URI, record: IWorklogRecord, updateBy?: 'User' | 'AI Agent'): Promise<void> {
		try {
			await this.appendWorklogStrict(worklogUri, record, updateBy);
		} catch (err) {
			console.error('Failed to append worklog via TicketWorklogStorage:', err);
		}
	}

	/** CI-136: {@link appendWorklog} that throws when the record could not be written (the caller reports it). */
	public async appendWorklogStrict(worklogUri: URI, record: IWorklogRecord, updateBy: 'User' | 'AI Agent' = 'AI Agent'): Promise<void> {
		const storage = new TicketWorklogStorage(this.fileService);
		await storage.saveWorklog(dirname(worklogUri), {
			user_request: record.user_request,
			update_summary: record.update_summary,
			update_details: record.update_details,
			update_conclusion: record.update_conclusion,
			commit: record.commit ?? undefined,
			update_by: updateBy
		});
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

	/** CI-330: the card values as ticket.md keeps them. */
	public async readStoredCardValues(ticketMdUri: URI): Promise<Record<string, unknown>> {
		return { ...this._parseTicketMd(await readTicketFileResolved(this.fileService, ticketMdUri)).selfDefinedData };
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
	private _applyCustomUpdate(content: string, path: string, val: unknown, report?: { problem?: string }, field?: ICustomField): string {
		const parts = path.split('/').filter(Boolean);
		if (parts.length === 0) { return content; }

		// 1. /Custom/<key>/add -> Add items to list, table, or dynamic card
		if (parts.length === 2 && parts[1] === 'add' && val !== undefined && val !== null) {
			const listKey = parts[0];
			const propRegex = new RegExp(`^(\\s*-\\s*\\*\\*${escapeRegExpCharacters(listKey)}\\*\\*:)(.*)$`, 'm');
			const propMatch = content.match(propRegex);

			// CI-136: a Data Table card with no rows stored yet: '/add' writes its JSON value {columns, rows} (the
			// template's columns and rows, plus a TEXT column for each new key), never a Markdown block
			if (field?.type === 'table' && !(propMatch && propMatch[2].trim().startsWith('{'))) {
				const rowsToAdd = (Array.isArray(val) ? val : [val]).filter((r): r is IJsonObject => !!r && typeof r === 'object' && !Array.isArray(r));
				if (rowsToAdd.length === 0) {
					if (report) {
						report.problem = `a Data Table row is an object keyed by column name, e.g. {"id": 1, "name": "Acme"}`;
					}
					return content;
				}
				const columns: { id: string; name: string; label?: string; dataType?: string; primaryKey?: boolean; nullable?: boolean }[] = Array.isArray(field.tableColumns) ? JSON.parse(JSON.stringify(field.tableColumns)) : [];
				for (const row of rowsToAdd) {
					for (const k of Object.keys(row)) {
						if (!columns.some(c => String(c.name).toLowerCase() === k.toLowerCase())) {
							columns.push({ id: `col_${columns.length + 1}`, name: k, label: k, dataType: 'TEXT', primaryKey: false, nullable: true });
						}
					}
				}
				// CI-150: the rows the ticket shows until it has its own are its template's (the copy in its snapshot): the new
				// rows go after them (a table bound to a SQLite file keeps its rows in that file, as before)
				const boundToFile = field.tableDbEngine !== 'none' && !!String(field.tableDbPath ?? '').trim();
				const defaultRows: IJsonObject[] = !boundToFile && Array.isArray(field.tableRows) ? JSON.parse(JSON.stringify(field.tableRows)) : [];
				return this._writeCustomLine(content, listKey, JSON.stringify({ columns, rows: [...defaultRows, ...rowsToAdd] }), propRegex, !!propMatch);
			}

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

			// Check if listKey is stored as a JSON array / flat line (CI-136: a Container or Attachment card is always a
			// JSON list, also when it is still empty)
			const isListCard = field?.type === 'dynamic_list' || field?.type === 'attachment';
			const isArrayOrAttachment = isListCard || Array.isArray(val) || (typeof val === 'object' && isAttachmentLike(val)) || (propMatch && propMatch[2].trim().startsWith('['));

			if (isArrayOrAttachment) {
				let existingArr: unknown[] = [];
				if (propMatch && propMatch[2].trim().startsWith('[')) {
					try { existingArr = JSON.parse(propMatch[2].trim()); } catch { }
					if (!Array.isArray(existingArr)) { existingArr = []; }
				} else if (propMatch && propMatch[2].trim() && !isListCard) {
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
						content = content.replace(/(^-\s*\*\*Self Defined Data Value\**:)(?:[ \t]*None[ \t]*$)?/m, (_m, p1) => `${p1}\n  - **${listKey}**: ${updatedJson}`);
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
					content = content.replace(/(^-\s*\*\*Self Defined Data Value\**:)(?:[ \t]*None[ \t]*$)?/m, (_m, p1) => `${p1}\n  - **${listKey}**: ${newCardBlock}`);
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
			// CI-158: a multi-line value in its exact one line form (kept exactly in its field file by the write); raw
			// lines were cut at the first `---` / heading of the value and the rest became sections of ticket.md
			const valStr = ticketFieldValueForFile('ticket.md', (typeof val === 'object' && val !== null) ? JSON.stringify(val) : String(val ?? ''));
			if (val === null || val === undefined) {
				content = content.replace(propRegex, '');
			} else if (propRegex.test(content)) {
				content = content.replace(propRegex, () => `  - **${key}**: ${valStr}`);
			} else {
				if (/^-\s*\*\*Self Defined Data Value\*\*:/m.test(content)) {
					content = content.replace(/(^-\s*\*\*Self Defined Data Value\**:)(?:[ \t]*None[ \t]*$)?/m, (_m, p1) => `${p1}\n  - **${key}**: ${valStr}`);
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

	/** `- **key**: value` in the Self Defined Data Value section: the line replaced when it exists, else added. */
	private _writeCustomLine(content: string, key: string, valueTextIn: string, propRegex: RegExp, exists: boolean): string {
		// CI-158: never raw lines in ticket.md
		const valueText = ticketFieldValueForFile('ticket.md', valueTextIn);
		if (exists) {
			return content.replace(propRegex, () => `  - **${key}**: ${valueText}`);
		}
		if (/^-\s*\*\*Self Defined Data Value\*\*:/m.test(content)) {
			return content.replace(/(^-\s*\*\*Self Defined Data Value\**:)(?:[ \t]*None[ \t]*$)?/m, (_m, p1) => `${p1}\n  - **${key}**: ${valueText}`);
		}
		if (/### Self Defined Data Value/m.test(content)) {
			return content.replace(/(### Self Defined Data Value:?\n)/m, (_m, p1) => `${p1}  - **${key}**: ${valueText}\n`);
		}
		return `${content}\n  - **${key}**: ${valueText}\n`;
	}

	private _extractFieldByPath(data: unknown, path: string): unknown {
		// CI-53: field names match case-insensitively and with spaces as underscores ('/Attributes/Status' -> status,
		// '/Ticket Path' -> ticket_path); '/Attributes/Status' returned nothing before.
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
	public async operateTicketTable(options: IOperateTicketTableToolOptions, aiLimit?: IAiRunLimit) {
		assertNoParentPath(options);
		// CI-136: a missing required parameter is named (it used to say "Ticket 'undefined' not found")
		// (a missing operation alone keeps its own error listing the operations, below)
		assertRequiredParams(options, ['ticket_id', 'table_field'], '', ['operation']);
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
		// CI-136: the operations that need rows or SQL fail before anything is written (set_rows without rows used to
		// empty the whole table, also in the bound SQLite file)
		checkTableOperationInput(options);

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
		let dbEngine: string = matchedSchemaField?.tableDbEngine || 'sqlite';
		let dbTables = matchedSchemaField?.tableDbTables;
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
			if (existingObj.dbEngine) { dbEngine = String(existingObj.dbEngine); }
			dbTables = parseTableDbRelations(existingObj.dbTables) ?? dbTables;
			if (existingObj.dbPath !== undefined) { dbPath = String(existingObj.dbPath); }
			if (existingObj.tableName !== undefined) { tableName = String(existingObj.tableName); }
			if (existingObj.autoSyncDb !== undefined) { autoSyncDb = Boolean(existingObj.autoSyncDb); }
			if (existingObj.lastSynced) { lastSynced = String(existingObj.lastSynced); }
			if (typeof existingObj.autoWriteDb === 'boolean') { ticketAutoWriteDb = existingObj.autoWriteDb; }
			pendingDbWrites = parsePendingTableDbWrites(existingObj.pendingDbWrites);
			// kept as they are: the SQL statement, the page size, the ticket's own option and the last database choice
			for (const key of ['dbTables', 'dbDrafts', 'sqlQuery', 'pageSize', 'autoWriteDb', 'lastDbWrite']) {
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
		if (columns.length === 0 && !isServerDatabase(dbPath)) {
			columns = [
				{ id: 'col_1', name: 'id', label: 'id', dataType: 'INTEGER', primaryKey: true, nullable: false },
				{ id: 'col_2', name: 'name', label: 'name', dataType: 'TEXT', primaryKey: false, nullable: true }
			];
		}

		const op = options.operation;
		dbPath = safeDatabaseTarget(dbPath);
		if (options.db_path !== undefined) {
			// CI-316: an AI uses the server the user connected this card to; it never points the card at another one
			const wanted = safeDatabaseTarget(String(options.db_path).trim());
			if (isNetworkAddress(wanted) && wanted !== dbPath) {
				throw new Error(`'db_path' can not be another database server. Only the user connects a Data Table to a server, in the connection settings of the card.${isServerDatabase(dbPath) ? ` Leave db_path out to use the connected one (${dbPath}).` : ''}`);
			}
			if (isServerDatabase(dbPath) && wanted !== dbPath) {
				throw new Error(`Table '${canonicalKey}' is connected to a database server (${dbPath}). Only the user changes that, in the connection settings of the card; leave db_path out.`);
			}
			dbPath = wanted;
		}
		const onServer = isServerDatabase(dbPath);
		const cardTables = dbTables ?? [];
		if (cardTables.length > 0 && !options.db_table_name) {
			tableName = cardTables[0].name;
		}
		if (options.db_table_name !== undefined && String(options.db_table_name).trim()) {
			const wanted = String(options.db_table_name).trim();
			tableName = onServer || cardTables.some(t => t.name === wanted) ? wanted : wanted.replace(/[^a-zA-Z0-9_]/g, '_');
		}
		if (tableName !== (cardTables[0]?.name ?? tableName) && op !== 'load_from_sqlite' && op !== 'sql_query' && op !== 'get_table' && op !== 'bind_sqlite') {
			// the rows and columns of the ticket's table belong to the first table of the card
			throw new Error(`Rows and columns can be changed by this tool only in the card's first table '${cardTables[0].name}'. For '${tableName}' use operation 'sql_query' with an INSERT / UPDATE / DELETE statement.`);
		}
		if (options.auto_sync_db !== undefined) {
			autoSyncDb = Boolean(options.auto_sync_db);
		}

		const autoWriteDb = effectiveTableAutoWriteDb(matchedSchemaField?.tableAutoWriteDb, ticketAutoWriteDb);
		if (op === 'get_table') {
			return {
				success: true,
				ticket_id: paths.ticketId,
				table_field: canonicalKey,
				columns,
				rows,
				row_count: rows.length,
				db_engine: dbEngine,
				db_path: dbPath,
				db_table_name: tableName,
				...(cardTables.length > 0 ? { db_tables: cardTables } : {}),
				auto_sync_db: autoSyncDb,
				auto_write_db: autoWriteDb,
				pending_database_writes: pendingDbWrites.length,
				pending_database_write_list: pendingDbWrites.map(p => ({ summary: p.summary, at: p.at, by: p.by, statements: p.statements })),
				last_synced: lastSynced,
				...(onServer || cardTables.length > 1 ? { note: `These are the rows saved in the ticket, not a fresh reading. To read the database now, use operation 'sql_query' with a SELECT; it can join the tables in db_tables.` } : {})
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
		const updatedRows: Record<string, unknown>[] = [];

		if (op === 'define_columns') {
			if (!Array.isArray(options.columns) || options.columns.length === 0) {
				throw new Error(`'columns' array is required for operation 'define_columns'.`);
			}
			columns = options.columns.map((c, idx) => ({
				id: `col_${Date.now()}_${idx + 1}`,
				name: String(c.name || `col_${idx + 1}`).trim(),
				label: String(c.name || `col_${idx + 1}`).trim(),
				dataType: onServer ? String(c.dataType || 'TEXT').trim() : String(c.dataType || 'TEXT').trim().toUpperCase(),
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
					dataType: onServer ? String(c.dataType || 'TEXT').trim() : String(c.dataType || 'TEXT').trim().toUpperCase(),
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
						updatedRows.push(rows[idx]);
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
						updatedRows.push(rows[rIdx]);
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
							updatedRows.push(rows[existingIdx]);
							updatedCount++;
						} else {
							rows.push({ ...item });
							updatedRows.push({ ...item });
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
			dbEngine = databaseKindOf(dbPath);
			operationSummary = `Bound table '${canonicalKey}' to ${onServer ? 'the database' : 'SQLite file'} '${dbPath}' (table: '${tableName}').`;
		}

		// CI-123: what the operation means for the bound database. Reads run as before. A change (rows, columns, SQL that
		// changes data, the explicit SQLite operations) is written at once when "Write changes to the database
		// automatically" is on; when it is off, only the ticket's table changes and the write waits on the card for the
		// user (Write to Database / Don't Write). delete_rows and clear_rows are written too (they never were before).
		const isExplicitSqliteOp = isExplicitTableDbOperation(op);
		const isBoundSqlite = dbEngine !== 'none' && Boolean(dbPath.trim());
		const inspectColumns = async (): Promise<ISqliteTableOperationResult['columns'] | undefined> => {
			const inspectRuntime = this.instantiationService.invokeFunction(accessor => {
				try { return accessor.get(ITicketWorkflowRuntimeService); } catch { return undefined; }
			});
			const inspect = await inspectRuntime?.executeSqliteTableOperation({ ai: limitedStart(aiLimit, `Read the database of the table "${canonicalKey}"`), workspaceUri: wsUri, workingDirUri: paths.folderUri, dbPath, tableName, action: 'inspect_schema' });
			if (onServer && inspect && !inspect.success) {
				throw new Error(inspect.error || 'The database could not be read.');
			}
			if (inspect?.tableKind === 'view') {
				throw new Error(`'${tableName}' is a view: its rows and columns can not be changed.`);
			}
			return inspect?.success ? (inspect.tableExists && Array.isArray(inspect.columns) ? inspect.columns : []) : undefined;
		};
		// CI-316: on a server the plan needs the real columns (key, types) from the start
		let databaseColumns = onServer && isBoundSqlite && op !== 'bind_sqlite' && op !== 'load_from_sqlite' && op !== 'sql_query' ? await inspectColumns() : undefined;
		const dbPlan = planOperateTableDbWrite({ op, columns, rows, insertedRows, deletedRows, updatedRows, sqlQuery: options.sql_query, tableName, dbPath, databaseColumns });
		const dbDecision = decideTableDbWrite({ op, plan: dbPlan, autoWriteDb, bound: isBoundSqlite, syncDisabled: options.sync_sqlite === false });
		let databaseWrite: TableDbWriteState = dbDecision.state;
		let databaseWriteMessage = '';
		let databaseWriteStatements: string[] | undefined;
		if (dbDecision.mode === 'pending' && dbPlan) {
			// the exact statements the user confirms: inspect the table (read-only) so a missing table is created and
			// column changes are the real ALTER / CREATE statements
			databaseColumns ??= await inspectColumns();
			const pendingPlan = databaseColumns ? planOperateTableDbWrite({ op, columns, rows, insertedRows, deletedRows, updatedRows, sqlQuery: options.sql_query, tableName, dbPath, databaseColumns }) : dbPlan;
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
					ai: limitedStart(aiLimit, `Change the database of the table "${canonicalKey}"`),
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
					if (op === 'load_from_sqlite' && tableName !== (cardTables[0]?.name ?? tableName)) {
						operationSummary = `Read ${sqRes.rows?.length ?? 0} row(s) of '${tableName}' (in sqlite_result.rows; the ticket's table still shows '${cardTables[0].name}').`;
					} else if (op === 'load_from_sqlite') {
						if (Array.isArray(sqRes.columns) && sqRes.columns.length > 0) {
							columns = onServer ? storedTableColumns(sqRes.columns) : sqRes.columns;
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
			tableName: cardTables[0]?.name ?? tableName,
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

/**
 * CI-136: the whole ticket as anyagent_get_ticket_data returns it: plain secrets in the card values (`self_defined_data`)
 * and in the template's card settings (`schema_definition.fields`) replaced with ••••; credential references and
 * {variables} are kept.
 */
function maskTicketDataSecretsForAi<T extends { self_defined_data: Record<string, unknown>; schema_definition: object | null }>(data: T): T {
	const schema = data.schema_definition;
	const fields = getTemplateFields(schema);
	return {
		...data,
		self_defined_data: maskCardValuesForAi(data.self_defined_data),
		schema_definition: schema && fields.length > 0 ? { ...schema, fields: hideSecretValuesForAi(fields) } : schema
	};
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

/**
 * CI-136: the input an operateTicketTable operation needs, checked before anything is read or written: insert_rows and
 * set_rows need a non-empty `rows` list of objects (to remove every row use clear_rows); sql_query needs the SQL text.
 */
export function checkTableOperationInput(options: Pick<IOperateTicketTableToolOptions, 'operation' | 'rows' | 'sql_query'>): void {
	const op = options.operation;
	if (op === 'insert_rows' || op === 'set_rows') {
		const rows = options.rows as unknown;
		if (!Array.isArray(rows) || rows.length === 0) {
			throw new Error(`Nothing was changed: '${op}' needs 'rows', a non-empty list of row objects keyed by column name, e.g. [{ "id": 1, "name": "Acme" }]${op === 'set_rows' ? '. To remove every row use \'clear_rows\'' : ''}.`);
		}
		const bad = rows.map((r, i) => (r && typeof r === 'object' && !Array.isArray(r) ? -1 : i)).filter(i => i >= 0);
		if (bad.length > 0) {
			throw new Error(`Nothing was changed: every item of 'rows' must be an object keyed by column name; item(s) ${bad.join(', ')} (zero-based) are not.`);
		}
	}
	if (op === 'sql_query' && (typeof options.sql_query !== 'string' || !options.sql_query.trim())) {
		throw new Error(`Nothing was run: operation 'sql_query' needs 'sql_query', the SQL text to run (e.g. "SELECT * FROM jobs").`);
	}
}

/**
 * CI-136: throws an error naming every required parameter that is missing or empty (nothing is read or written), e.g.
 * "Missing required parameter(s): ticket_id, operation. ..." instead of a later "Ticket 'undefined' not found".
 */
export function assertRequiredParams(options: unknown, names: readonly string[], hint = '', alsoName: readonly string[] = []): void {
	const o = (options && typeof options === 'object' ? options : {}) as Record<string, unknown>;
	const isMissing = (n: string) => o[n] === undefined || o[n] === null || (typeof o[n] === 'string' && !(o[n] as string).trim());
	const missing = names.filter(isMissing);
	if (missing.length > 0) {
		// `alsoName`: required parameters that are named too when the error is raised anyway
		missing.push(...alsoName.filter(isMissing));
		throw new Error(`Nothing was changed: missing required parameter(s): ${missing.join(', ')}.${hint ? ` ${hint}` : ''}`);
	}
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
export function checkCustomFieldValue(field: Pick<ICustomField, 'label' | 'id' | 'type' | 'options' | 'min' | 'max' | 'precision' | 'parameters'>, value: unknown, limits?: { readonly stored?: unknown; readonly adjusted: ITicketLimitAdjustment[] }): unknown {
	if (value === null || value === undefined) {
		return value;
	}
	const name = `Card '${field.label || field.id}' (${field.type})`;
	// CI-176: AI Agent limits an AI writes below the defaults are raised to them unless the user asked (user_said)
	if (field.type === 'ai_agent') {
		const mcpTick = personTickByAi(value, limits?.stored);
		if (mcpTick) {
			throw new Error(`${name}: ${mcpTick}`);
		}
		const floored = floorAiAgentCardValue(value, limits?.stored);
		limits?.adjusted.push(...floored.adjusted.map(a => ({ card: String(field.label || field.id), ...a })));
		// CI-197: agentTools written by the AI are saved as a CI-197 list (an old useWorkspaceMemory becomes the Read tick)
		return settleAiAgentMemoryInValue(checkRunnableCardValue(String(field.type), floored.value, name));
	}
	// ANYAG-0384: a runnable card's JSON (unknown keys / wrong types used to be stored and ignored)
	if (isRunnableCardValueType(field.type)) {
		return checkRunnableCardValue(String(field.type), value, name);
	}
	// CI-136: Inputs (parameters): an object keyed by the card's parameter names (checked before the {variable} rule:
	// the object's own JSON text may contain {variables})
	if (field.type === 'parameters') {
		return checkInputsCardValue(field, value, name);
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

/**
 * CI-136: the value of an Inputs (parameters) card: an object (or its JSON text) keyed by parameter names. When the card
 * declares parameters, every key must be one of them (case-insensitive; stored in the declared spelling). An empty
 * text clears the value. Returned as the object.
 */
function checkInputsCardValue(field: Pick<ICustomField, 'parameters'>, value: unknown, name: string): unknown {
	let v = value;
	if (typeof v === 'string') {
		if (!v.trim()) {
			return value;
		}
		try {
			v = JSON.parse(v);
		} catch {
			v = undefined;
		}
	}
	const declared = (field.parameters || []).map(p => p?.name).filter((n): n is string => typeof n === 'string' && !!n.trim());
	const declaredText = declared.length > 0 ? declared.map(n => `'${n}'`).join(', ') : '(none declared)';
	if (!v || typeof v !== 'object' || Array.isArray(v)) {
		throw new Error(`${name} takes an object keyed by parameter name, e.g. {"${declared[0] ?? 'city'}": "Boston"}. Parameters: ${declaredText}.`);
	}
	if (declared.length === 0) {
		return v;
	}
	const out: Record<string, unknown> = {};
	const unknown: string[] = [];
	for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
		const hit = declared.find(n => n === k) ?? declared.find(n => n.toLowerCase() === k.toLowerCase());
		if (hit === undefined) {
			unknown.push(k);
		} else {
			out[hit] = val;
		}
	}
	if (unknown.length > 0) {
		throw new Error(`${name}: ${unknown.map(u => `'${u}'`).join(', ')} ${unknown.length === 1 ? 'is not a parameter' : 'are not parameters'} of this card. Parameters: ${declaredText}.`);
	}
	return out;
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
