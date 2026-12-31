/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { mainWindow } from '../../../../base/browser/window.js';
import { raceCancellation, raceTimeout, timeout } from '../../../../base/common/async.js';
import { encodeBase64, VSBuffer } from '../../../../base/common/buffer.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import * as glob from '../../../../base/common/glob.js';
import { hashAsync } from '../../../../base/common/hash.js';
import { IDisposable } from '../../../../base/common/lifecycle.js';
import { getOrSet } from '../../../../base/common/map.js';
import { IPath, posix, win32 } from '../../../../base/common/path.js';
import { isLinux, isMacintosh, isWindows } from '../../../../base/common/platform.js';
import { env as processEnv } from '../../../../base/common/process.js';
import { commonPrefixLength, escapeRegExpCharacters, startsWithUTF8BOM, UTF8_BOM_CHARACTER } from '../../../../base/common/strings.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IEnvironmentService } from '../../../../platform/environment/common/environment.js';
import { FileOperation, FileOperationResult, IFileService, IFileStat, toFileOperationResult } from '../../../../platform/files/common/files.js';
import { ISyntaxCheckResult, ISyntaxCheckService, syntaxLanguageOf } from '../../../../platform/syntaxCheck/common/syntaxCheck.js';
import { ICommandOutputSoFar, IGitExecResult, ILocalGitService, IProgramNews, IRunningProgram, IStartedProcess } from '../../../../platform/git/common/localGitService.js';
import { createDecorator, IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { IPathService } from '../../../services/path/common/pathService.js';
import { escapeGlobPattern } from '../../../services/search/common/queryBuilder.js';
import { ISearchService, QueryType, resultIsMatch } from '../../../services/search/common/search.js';
import { maskSecretsInTextForWeb } from '../../workspacesExplorer/common/aiSecretMask.js';
import { AI_AGENT_PERMISSION_IDS, CODING_PERMISSIONS, permissionById } from '../common/aiAgentToolGroups.js';
import { CENTRAL_REFUSAL_ADVICE, IAccessRefusal, oneFolderRefusal, parseAccessRefusal, permissionRefusal, refusalResultFor } from '../common/aiAgentAccessRefusal.js';
import { filesOfCommand } from '../common/commandFiles.js';
import { classifyCommand, CommandKind, ICommandClass, ICommandPath, RiskKind } from '../common/commandKind.js';
import { tellingWhereItFails } from '../common/failedCommand.js';
import { emptiedPath, emptiedPathText, IPathWithValue, pathsWithValues, ShellValues, withOldPwd } from '../common/shellValues.js';
import { IFileBeforeAfter } from '../common/fileProgress.js';
import { INotRun } from '../common/notRun.js';
import { IAgentImage } from '../common/agentLoop.js';
import { openedOnScreen, openShowsTheUser, isPictureName, PICTURE_MAX_BYTES, PICTURE_MAX_SIDE, pictureArea, pictureTypeOf } from '../common/pictures.js';
import { openPicture } from './modelImage.js';
import { GIT_HEAD_LOG_ARGS, GIT_STATE_ARGS, ICommitMade, IGitState, newCommits, parseGitState } from '../common/runEvidence.js';
import { bytesInCommit, entriesInCommit, filesOfNewCommits, formsInFolder, GitRead, IAsInFolder, ignoredByRules, InCommit, LARGE_FILE_TEXT, NO_FILE_TEXT, NOT_KNOWN_BEFORE, notCommittedFiles, ShellRead, sizesInIndex, textInCommit } from '../common/repoEvidence.js';
import { endInterruptedTries, IBroughtBack, IRestoreHost, RestorePointRun } from './restorePointRun.js';
import { RESTORE_LIMITS, RESTORE_POINTS_TOOL, someNames } from '../common/restorePoints.js';
import { PROTECTED_NOT_RECORDED } from '../common/protectedRecord.js';
import { RunLogProtection } from './runLogProtection.js';
import { filterProtectedOutput, ProtectedPathTest } from '../common/commandOutputFilter.js';
import { globMeantBy, globsOfName, goesOverLines, matchesIn, matchesOver, patternsMeantBy } from '../common/searchedText.js';
import { CommandTimes, leadingSleep, mayHang, newOutput, outputFileText, SILENT, silentAdvice, slowParts, stillRunsAlready, timeLimitAdvice, wholeLines, withoutLeadingSleep } from '../common/slowCommands.js';
import { changeFeedback } from '../common/changeFeedback.js';
import { closedByNumberNote, closesByName, IKillByNumber, judgeKills, closedPrograms, killReason, KillPlatform, killsOf, notRunBecauseOfKill, scriptsOf, withoutKills } from '../common/killTargets.js';
import { commandUseFields, programNewsText } from '../common/commandUseText.js';
import { commandProcessesNote, runProcessesNote, shortProcessLabel } from '../common/startedProcessesText.js';
import { allowedOnce, builtInNameGlobs, builtInNameRules, CLOSED_TO_PROGRAMS, closedToPrograms, isInsideLocation, normalizeLocation, skillReadMark } from '../common/agentProtection.js';
import { injectExcludes, isContentSource } from '../common/commandInjection.js';
import { commandShape, ICommandShape, shapeShowsName, shapeShowsText } from '../common/leftOutCheck.js';
import { IAgentPermissionsService, IProtectedLookup } from './agentPermissionsService.js';
import { AiRunLimit, IAiRunLimitHost, ILimitMemory } from './aiRunLimit.js';
import { changeWords, IAiRunLimit, ILimitedRun, ILimitGrants, NO_GRANTS, ownSandboxHint, writeRulesOf } from '../common/aiRunLimit.js';
import { isInOrAt, IWriteLimit, mayWrite } from '../../../../platform/git/common/writeLimit.js';
import { isComponentTool, RUN_COMPONENT_TOOL } from '../common/componentTools.js';
import { foldersAfterAlways } from '../common/aiAgentConfig.js';
import { IMissingPlace, likelyPlaces, missingText, onlyLooksAt } from '../common/missingPlace.js';
import { attachmentPathsOf, commandPathKey, permissionActionText, buildPermissionRequest, buildProjectRequest, buildProtectedRequest, buildWaitRequest, buildRiskRequest, centralSettingForPermission, foldersToOffer, IPermissionAnswer, IPermissionRequest, IRequestPlace, nearestProjectFolder, PermissionAsker, PROJECT_CHANGE_PERMISSIONS, requestFolders } from '../common/permissionRequest.js';
import { parseMemoryFile, WORKSPACE_MEMORY_SUBPATH } from '../../centeredChat/common/agentMemory.js';
import { runComponentToolById } from './componentToolsRun.js';
import { IWriteTarget, OwnWrites, writeTargetsOf } from './ownWrites.js';
import { IFileNow, ILinesRead, KnownFiles } from './knownFiles.js';
import { copyLines, LinePlace } from '../common/copyLines.js';
import { OwnApiCheck } from '../common/ownApiCard.js';
import { OwnPushCheck } from '../common/ownPushCheck.js';
import { CENTRAL_ALSO_ALLOWED_SETTING, CENTRAL_CODING_FOLDERS_SETTING, CENTRAL_CODING_SETTING, CENTRAL_READ_ONLY_FOLDERS_SETTING, CENTRAL_SSH_SETTING, CENTRAL_WEB_SETTING, centralAlsoAllowedOf, CentralCodingMode, centralCodingPermissionsOf, centralModeOf } from '../common/agentCentralSettings.js';
import { formatOutline, outlineOf } from '../../../../platform/projectMap/common/projectOutline.js';
import { symbolsNamed } from '../../../../platform/projectMap/common/projectMapIndex.js';
import { FILE_OUTLINE_TOOL, isProjectMapTool, projectMapEnabled, SAVE_PROJECT_NOTE_TOOL } from '../common/projectMapTools.js';
import { IProjectMapService } from './projectMapService.js';
import { IPathRefAnswer, IReferenceAnswer, IReferenceQuery } from '../../../../platform/projectMap/common/projectReferences.js';
import {
	ANOTHER_RUN, applyExactEdit, closedPathOf, CODING_LIMITS, codingToolDef, commandNamesNeverReadable, commandTimeoutSec, commandTokens, COPY_LINES_TOOL, DEFAULT_SKIPPED_FOLDERS, DELETE_FILE_TOOL, EDIT_FILE_TOOL, formatCommandResult,
	ICodingToolContext, IPathRefusal, IProtectedPathHit, IResolvedPath, isInsideFolder, isLikelySecretPath, isTrue, jsonChars, LIST_FILES_TOOL, LOOK_AT_IMAGE_TOOL, looksBinary, numberedLines, READ_FILE_TOOL, resolveAllowedPath, RUN_COMMAND_TOOL, SEARCH_FILES_TOOL, WRITE_FILE_TOOL,
	withoutMapLines, writePermissionFor, isProjectMapIndexPath, PROJECT_MAP_WRITE_REFUSED
} from '../common/codingTools.js';

/*
 * CI-188 (ANYAG-0829): runs the file and command tools (common/codingTools.ts) for the AI Agent card and Agent
 * Central alike. Files go through the file service; commands through the same shared-process runner the Shell card
 * uses (ILocalGitService.execShell: its own process group, killed on timeout and on Stop). Every path is checked
 * against the caller's allowed folders first.
 */

export const ICodingToolsService = createDecorator<ICodingToolsService>('anyagentCodingToolsService');

/** What one tool call did (the caller records the file / command change). */
export interface ICodingToolRun {
	/** The JSON text the model reads ({"success": ...}). */
	readonly text: string;
	readonly isError: boolean;
	/** A file the call created / changed / deleted: its content before and after (undefined: did not exist / deleted). */
	readonly file?: IFileBeforeAfter;
	/** CI-297: the other file a move changed: the one the lines were taken out of. */
	readonly movedFrom?: IFileBeforeAfter;
	readonly command?: { readonly command: string; readonly cwd: string; readonly exitCode: number; readonly status: string };
	/** CI-247: the files a command changed, of the ones it names and ICodingToolContext.watchedFiles. */
	readonly commandFiles?: readonly IFileBeforeAfter[];
	/** AI-07: the commands that ran at the same time and may have changed `commandFiles`: those of the run in the background (background_id), and ANOTHER_RUN. */
	readonly beside?: readonly string[];
	/** AI-07: files that changed while a test ran `beside` those commands (withItsOwnFiles). */
	readonly besideFiles?: readonly string[];
	/** AI-49: files and folders that git ignored and that are gone since the command: nobody has a copy. (Not a folder that is made again.) */
	readonly gone?: readonly string[];
	/** CI-259: the files a restore put back, and the line for the timeline. */
	readonly restored?: { readonly files: readonly IFileBeforeAfter[]; readonly line: string };
	/** CI-251: the commits a command made. */
	readonly commits?: readonly ICommitMade[];
	/** CI-189: a component the call ran directly. */
	readonly component?: { readonly type: string; readonly label: string; readonly status: string; readonly durationMs: number };
	/** AI-35: the pictures the model gets beside the text. */
	readonly images?: readonly IAgentImage[];
	/** CI-216: what the window should ask the user before the call can run (never part of `text`). */
	readonly ask?: ICodingAsk;
	/** AI-07: why the call was not run, for its step (the user's own answers are added by runAskingPermission). */
	readonly notRun?: INotRun;
	/** CI-216: a short note for the step ("Read-only command, allowed automatically"); not part of `text`. */
	readonly note?: string;
	/**
	 * CI-217: protected locations (entry ids, never paths) that were left out of this result (listings, searches,
	 * excludes, output filtering): the step row offers the user "Allow access…"; never part of `text`.
	 */
	readonly leftOut?: readonly string[];
	/** UI-210: where the call would run, for its permission request; never part of `text`. */
	readonly place?: IRequestPlace;
}

/** The files a file tool wrote or deleted in this call. */
export function writtenBy(r: Pick<ICodingToolRun, 'file' | 'movedFrom'>): IFileBeforeAfter[] {
	return [r.file, r.movedFrom].filter(f => f !== undefined);
}

/**
 * CI-216 (ANYAG-0927): what a refused call needs from the user, for the window only:
 * change: a change in a project its settings do not allow yet (a command, or creating / changing / deleting a file);
 * high: a high-risk command (every time; git push can be always allowed in a project);
 * outside: a read-only command that reads outside the project (the folder request is in the text, like a file read);
 * protected: a protected location (the text is the same as for a path outside the folders).
 */
export type ICodingAsk =
	| { readonly kind: 'change'; readonly project: string; readonly permission: string; readonly command?: string; readonly reason?: string }
	| { readonly kind: 'high'; readonly project: string; readonly command: string; readonly risks: readonly RiskKind[]; readonly reason: string; readonly programs?: readonly string[] }
	/** `closed` (CI-284): private files in it: the user has to allow it. */
	| { readonly kind: 'outside'; readonly closed?: boolean }
	/** CI-276: a file in a folder that may only be read. */
	| { readonly kind: 'readOnly'; readonly folder: string }
	| { readonly kind: 'protected'; readonly hit: IProtectedPathHit; readonly neutralFolder: string; readonly workspace?: string }
	/** CI-217: the 10 s card: protection would change this result and no grant applies (never seen by the model). */
	| { readonly kind: 'wait'; readonly entries: readonly string[]; readonly project?: string; readonly workspace?: string; readonly waitMs: number; readonly level: 'read' | 'change' };

/** CI-216: the note of an auto-allowed read-only command. */
export const READ_ONLY_AUTO_NOTE = 'Read-only command, allowed automatically';

export interface ICodingToolsService {
	readonly _serviceBrand: undefined;
	run(toolId: string, args: Record<string, unknown>, ctx: ICodingToolContext, token: CancellationToken): Promise<ICodingToolRun>;
	/**
	 * CI-257: the run `runId` (ICodingToolContext.commandRunId) is over: closes what its commands left running. What was
	 * closed or left open, in one sentence for the run's log; undefined: nothing was left.
	 */
	endCommandRun(runId: string): Promise<string | undefined>;
	/** CI-257: the window closes or reloads: ends the runs that are still going. Undefined: there are none. */
	endAllCommandRuns(): Promise<void> | undefined;
	/** Folders of AnyAgent's own data (accounts, the app's user data): never used by the tools. */
	protectedFolders(): Promise<string[]>;
	/** Agent Central's mode (its setting). */
	centralMode(): CentralCodingMode;
	/** CI-189: the card permissions Agent Central has now (all but what its settings turn off). */
	centralPermissions(): string[];
	/** Agent Central's context: the open workspace folders, `extraFolders` (e.g. the focused workspace) and its added folders, with centralPermissions(). */
	centralContext(extraFolders?: readonly string[], workspaceFolder?: string): Promise<ICodingToolContext>;
	/** CI-192: the PROJECT OVERVIEW block of a system prompt for the folders of `ctx` ('' when there is none). */
	projectOverview(ctx: Pick<ICodingToolContext, 'allowedFolders' | 'permissions' | 'workspaceFolder'>): Promise<string>;
	/** CI-201: the reference check of an AI's paths and names in the folders of `ctx` (undefined: no map, e.g. no Read files). */
	checkReferences(ctx: ICodingToolContext, query: IReferenceQuery): Promise<IReferenceAnswer[] | undefined>;
	/** CI-276: what an AI run may change (aiRunLimit.ts); it goes into the context of the run and the call chain of what it runs. */
	createRunLimit(host: Omit<IAiRunLimitHost, 'memory'>, ctx: () => Pick<ICodingToolContext, 'allowedFolders' | 'readFolders' | 'who' | 'workspaceCode' | 'protectedWaitMs'>): Promise<IAiRunLimit>;
	/** CI-284: judges a git push nobody answers; `folders`: what the run may change now. One for a run (or a chat). */
	ownPushCheck(folders: () => readonly string[] | Promise<readonly string[]>): OwnPushCheck;
	/** CI-284: judges a web request nobody answers; `folder`: the run's own workspace. Made when the run (or the chat) starts. */
	ownApiCheck(folder: () => string | undefined | Promise<string | undefined>): OwnApiCheck;
	/** CI-276: a new answer of a chat: what the user did not allow before can be asked for again. */
	newLimitAnswer(key: string): void;
	/** CI-276: Agent Central's folders now, from the settings and the open folders. */
	centralFolders(extraFolders?: readonly string[]): { readonly allowed: string[]; readonly readOnly: string[] };
	/** CI-202: the folder to offer for a refused path's folder: its git project root, else the folder itself. */
	suggestFolder(folder: string): Promise<string>;
	/** CI-202: stores Agent Central's "Always allow" / "Allow all" of a permission request (the user's click only). */
	applyCentralAnswer(request: IPermissionRequest, answer: IPermissionAnswer): Promise<void>;
	/**
	 * CI-204 (ANYAG-0880): the files a call copies into a ticket (anyagent_create_ticket attachments,
	 * anyagent_manage_attachments add source_path) must be inside `ctx`'s folders (checked against the folders now) and not
	 * likely secret files. Undefined: all fine; else the refusal (a folder refusal the host asks the user about).
	 */
	checkAttachments(toolId: string, args: Record<string, unknown>, ctx: ICodingToolContext): Promise<ICodingToolRun | undefined>;
	/**
	 * CI-216: stores what Agent Central and the cards share: "Always allow changing files and running commands in this
	 * project" and "Always allow git push in this project". True when the request was one of those.
	 */
	applySharedAnswer(request: IPermissionRequest, answer: IPermissionAnswer): Promise<boolean>;
	/** CI-259: the restore points of a card's run (`id`: of the run Continue goes on with). */
	restorePoints(key: string, id: string | undefined, ctx: () => ICodingToolContext): Promise<RestorePointRun>;
	/** AI-07: files that were as before a test only for a moment when AnyAgent ended: they come back. `tell`: what the user has to know, card by card. */
	endInterruptedTries(tell: (back: IBroughtBack) => void): Promise<void>;
	/** CI-216: an Allow of a protected location: false when the identity check was not passed (then nothing is allowed). */
	confirmAnswer(request: IPermissionRequest, answer: IPermissionAnswer, who: string): Promise<boolean>;
	/**
	 * CI-254: whether a file or command call reads (or its output may show) a protected location, allowed or not. For the
	 * run log, which never holds such content; a result that names the files it shows is checked by those names instead.
	 */
	mayShowProtected(toolId: string, args: Record<string, unknown>, ctx: ICodingToolContext): Promise<boolean>;
}

/**
 * CI-216: the permission request of a refused call that says itself what to ask (ICodingToolRun.ask): a change in a
 * project, a high-risk command, a protected location, or a read-only command reading outside the project (its folder
 * request, shown as "Outside this project"). Undefined: the host asks from the refusal text as before. CI-246:
 * `protectedWaitMs`: how long a protected location's request waits before the call is not run (the wait setting).
 */
export function requestForAsk(result: { readonly ask?: ICodingAsk; readonly text: string }, o: { readonly id: string; readonly key: string; readonly asker: PermissionAsker; readonly who: string; readonly tool: string; readonly args: Readonly<Record<string, unknown>>; readonly why?: string; readonly folder?: (missing: string) => Promise<string | undefined>; readonly protectedWaitMs?: number }): Promise<IPermissionRequest | undefined> | IPermissionRequest | undefined {
	const a = result.ask;
	switch (a?.kind) {
		case 'change':
			return buildProjectRequest({ ...o, project: a.project, permission: a.permission, command: a.command, reason: a.reason });
		case 'high':
			return buildRiskRequest({ ...o, project: a.project, command: a.command, reason: a.reason, risks: a.risks });
		case 'protected':
			return buildProtectedRequest({ ...o, hit: a.hit, neutralFolder: a.neutralFolder, ...(a.workspace ? { workspace: a.workspace } : {}), ...(o.protectedWaitMs !== undefined ? { waitMs: o.protectedWaitMs } : {}) });
		case 'wait':
			return buildWaitRequest({ ...o, entries: a.entries, waitMs: a.waitMs, level: a.level, ...(a.project ? { project: a.project } : {}), ...(a.workspace ? { workspace: a.workspace } : {}) });
		case 'readOnly': {
			const refusal = parseAccessRefusal(result.text);
			if (refusal?.kind !== 'folder') {
				return undefined;
			}
			const r = buildPermissionRequest({ id: o.id, key: o.key, asker: o.asker, who: o.who, tool: o.tool, args: o.args, ...(o.why ? { why: o.why } : {}), refusal, folders: [a.folder], outside: false });
			return {
				...r, readOnly: true, heading: 'Read only folder', sentence: `${o.who} wants to ${r.action.charAt(0).toLowerCase()}${r.action.slice(1)}. It may only read ${a.folder}.`,
				alwaysLabel: `Always allow changes in ${a.folder}`, alwaysTitle: `Set ${a.folder} to "Can change" in the folder list`
			};
		}
		case 'outside': {
			const refusal = parseAccessRefusal(result.text);
			if (refusal?.kind !== 'folder') {
				return undefined;
			}
			const { folder, ...rest } = o;
			return (async () => ({ ...buildPermissionRequest({ ...rest, refusal, outside: true, folders: await foldersToOffer(refusal, folder) }), ...(a.closed ? { closed: true } : {}) }))();
		}
		default:
			return undefined;
	}
}

/** CI-202: Agent Central asks for a missing folder / permission in the chat (no Settings to open by hand). */
export const CENTRAL_WHERE_TO_ADD = 'the permission request Agent Central shows in the chat ("Always allow")';

/** CI-190: where Agent Central gets a permission (its settings; the others it always has). */
export function centralWhereToAddPermission(permission: string): string {
	// CI-202: the request in the chat; the user's click is the approval
	return `the permission request Agent Central shows in the chat ("Allow once" or "Always allow" for "${permissionById(permission)?.label ?? permission}")`;
}

function ok(data: Record<string, unknown>): ICodingToolRun {
	return { text: JSON.stringify({ success: true, ...data }, undefined, 2), isError: false };
}

function fail(error: string, extra?: Record<string, unknown>): ICodingToolRun {
	return { text: JSON.stringify({ success: false, error, ...(extra ?? {}) }, undefined, 2), isError: true };
}

/** CI-190: a permission that is not ticked: what is missing, where to add it and to stop (aiAgentAccessRefusal.ts). */
function refusePermission(ctx: ICodingToolContext, permission: string, error: string): ICodingToolRun {
	return { text: refusalResultFor(ctx, permissionRefusal(ctx, permission, permissionById(permission)?.label, error)), isError: true };
}

function errText(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

function str(v: unknown): string | undefined {
	return typeof v === 'string' ? v : undefined;
}

/** CI-276: AnyAgent's own looks at a repository are inside the limit too: git runs programs that a repository names. */
function insideLimit(ctx: ICodingToolContext): { readonly limit?: IWriteLimit } {
	return ctx.limit ? { limit: ctx.limit.writeLimit() } : {};
}

/** A guard result that is already the tool's answer (an error). */
function isRun(v: IResolvedPath | ICodingToolRun): v is ICodingToolRun {
	return typeof (v as ICodingToolRun).text === 'string';
}

function isError<T extends object>(v: T | { readonly error: string }): v is { readonly error: string } {
	return typeof (v as { error?: unknown }).error === 'string';
}

/** CI-276: files outside were allowed (else it is the result of the call). */
function isApproved<T extends object>(v: T | { readonly approved: readonly string[] }): v is { readonly approved: readonly string[] } {
	return Array.isArray((v as { approved?: unknown }).approved);
}

/** CI-216: `rel` is a protected location of the list or inside one (compared without case where the file system ignores it). */
function isHiddenRel(rel: string, hidden: readonly string[]): boolean {
	if (hidden.length === 0) {
		return false;
	}
	const r = (isMacintosh || isWindows ? rel.toLowerCase() : rel).replace(/\\/g, '/');
	return hidden.some(h => r === h || r.startsWith(`${h}/`));
}

const CODING_PERMISSION_IDS: readonly string[] = CODING_PERMISSIONS;

/** CI-253: the "protected entry" that stands for ICodingToolContext.closedPaths in the checks (never shown or granted). */
const CLOSED_ENTRY = 'closed:private';

/** CI-253: the tools that only read (a command is judged by its kind). */
const READING_TOOLS: readonly string[] = [LIST_FILES_TOOL, READ_FILE_TOOL, SEARCH_FILES_TOOL, LOOK_AT_IMAGE_TOOL];

const MAX_DIFF_SOURCE_BYTES = 2 * 1024 * 1024;
/** CI-251: at most this many files of a repository are compared around a command. */
const MAX_COMPARED_REPO_FILES = 200;
/** Of so many files that git ignores it is looked whether a command changed them. */
const MAX_IGNORED_FILES = 300;
/** AI-49: folders and files that are made again: nobody misses what is in them, and nobody has to hear that such a file changed. (The agent hears that the folder is gone.) */
const MADE_AGAIN = '(?:^|/)(?:node_modules|dist|build|out|target|coverage|htmlcov|test-results|playwright-report|vendor|venv|__pycache__|\\.(?!env)[^/]+)/';
const [IS_MADE_AGAIN, IN_MADE_AGAIN] = [new RegExp(`${MADE_AGAIN}$`, 'i'), new RegExp(`${MADE_AGAIN}.|(?:^|/)(?:[^/]+\\.(?:pyc|tsbuildinfo)|\\.(?:coverage[^/]*|eslintcache|DS_Store))$`, 'i')];
/** So long the files in the folders git ignores may be looked for: one with very many takes seconds. */
const MAX_IGNORED_WALK_MS = 500;
/** AI-36: so many pictures (and other files that are no plain text) a command changed are read from git, each with programs of its own. */
const MAX_BYTES_BEFORE = 20;
/** AI-07: at most this many files a command names are compared around it. */
const MAX_NAMED_FILES = 20;
/** CI-251: a repository that takes longer to ask for its state is not asked again. */
const SLOW_GIT_STATE_MS = 2000;
/** CI-252: the texts kept of the files that were changed before a command, together (characters). */
const MAX_TEXTS_BEFORE = 8 * 1024 * 1024;
/** CI-258: a syntax check that takes longer is left out of the result. */
const SYNTAX_CHECK_WAIT_MS = 2000;
/** AI-39: a list of files is stopped after this time, and says so. */
const LIST_WAIT_MS = 10_000;
/** CI-289: the order of a list: in each folder first its folders, then its files, by name. */
function compareListed(a: string, b: string): number {
	const [x, y] = [a.split('/'), b.split('/')];
	let i = 0;
	while (i < x.length - 1 && i < y.length - 1 && x[i] === y[i]) {
		i++;
	}
	return Number(i === x.length - 1) - Number(i === y.length - 1) || x[i].localeCompare(y[i]);
}
/** Stands for a text that is not read: a file that may hold secrets. */
const NOT_READ = '(not shown: it may hold secrets)';

/** CI-251: a repository before a command: its state and when each changed file was last written. */
interface IRepoBefore {
	readonly root: string;
	readonly state: IGitState;
	readonly stamps: ReadonlyMap<string, string>;
	/** CI-252: the text of those files (not of protected ones, nor beyond MAX_TEXTS_BEFORE). */
	readonly texts: ReadonlyMap<string, string | undefined>;
	/** AI-49: what git ignores there, with the stamps of the first MAX_IGNORED_FILES files (a folder ends with "/"). */
	readonly ignored: ReadonlyMap<string, string | undefined>;
	readonly at: number;
}

/** AI-107: a command of the engine that still runs, printed nothing new for minutes and uses almost no CPU. */
export interface ISilentCommand {
	readonly ms: number;
	readonly why: string;
	readonly stdout: string;
	readonly stderr: string;
	/** The end of the files its output goes to. */
	readonly files?: Readonly<Record<string, string>>;
	/** Going on, it is said again after so long without anything new. */
	readonly nextMs: number;
}

/** AI-107: the engine says with its call (ICodingToolContext.byProgram) who decides then. True: it goes on; false: it is stopped. */
export interface IToldWhenSilent {
	whenSilent(so: ISilentCommand): Promise<boolean>;
}

/** CI-260: a command in the background, or one that is waited for (no id; AI-60: it gets one when it may hang and goes on in the background). */
interface ICommandJob {
	id: string;
	readonly opId: string;
	readonly svc: ILocalGitService;
	readonly run: IRunState;
	readonly command: string;
	readonly cwd: string;
	/** The folder whose protected locations its output is checked with. */
	readonly project: string;
	readonly timeoutSec: number;
	readonly startedAt: number;
	readonly ctx: ICodingToolContext;
	readonly checked: { readonly cwd: string; readonly repo?: string; readonly folders?: readonly string[] };
	readonly closed: readonly { readonly path: string }[];
	readonly listing: boolean;
	readonly leftBefore: readonly string[];
	/** CI-267: the files its output goes to instead of to the agent (>, tee). */
	readonly redirects: readonly string[];
	/** AI-60: the files it writes its output into, also through "tee"; `hidden`: what it prints may not be seen before its end. */
	readonly grows: readonly string[];
	readonly hidden?: boolean;
	readonly compared: ReadonlyMap<string, string | undefined> | undefined;
	readonly repos: readonly IRepoBefore[];
	/** The output the agent already got. */
	shown: { readonly stdout: string; readonly stderr: string };
	/** What the agent's other calls changed while it ran. */
	readonly ownFiles: Map<string, string | undefined>;
	/** AI-07: what this window wrote itself while it ran (undefined: it changes nothing). */
	readonly written?: WrittenMeanwhile;
	/** AI-07: a command of another card or of the chat ran in the same folder at the same time. */
	metAnother?: boolean;
	/** See ICodingToolRun.beside. */
	beside?: readonly string[];
	readonly ownCommits: Set<string>;
	readonly edited: Set<string>;
	/** `gone`, `ignored`: files (and folders, with "/" at their end) git ignores that are gone, or not the same as before. */
	changed: { readonly files: readonly IFileBeforeAfter[]; readonly commits: readonly ICommitMade[]; readonly gone: readonly string[]; readonly ignored: readonly string[] };
	/** CI-265: which programs AnyAgent closed for it, by number. */
	closedNote?: string;
	/** CI-275: how long its "sleep" was, and what ended. */
	readonly waited?: string;
	/** Resolves when it ended (never rejects). */
	finished: Promise<void>;
	/** CI-276: what the user allowed it outside its folders, and what the agent is told about that. */
	grants: ILimitGrants;
	limitNote?: string;
	readonly limited?: ILimitedRun;
	/** Runs it (again). */
	start?: () => Promise<void>;
	result?: IGitExecResult;
	file?: string;
	/** CI-264: its output holds something protected: it is in no file. */
	protectedOutput?: boolean;
	/** AI-60: it may hang: when that was found, how long it was silent then, and the silence at which it is said again. */
	silent?: { readonly at: number; readonly ms: number; readonly next: number };
	/** What takes time in it (slowParts). */
	readonly parts: readonly string[];
	/** What it printed was shown while it ran. */
	lookedAt?: boolean;
	/** It was waited for, and goes on in the background since then. */
	moved?: number;
	/** The agent wants it stopped: nobody is asked for it any more. */
	stopping?: boolean;
	/** The agent got its result / was told that it ended. */
	told?: boolean;
	announced?: boolean;
}

interface IRunState {
	readonly jobs: Map<string, ICommandJob>;
	lastJob: number;
	/** Where the output of its commands is kept. */
	folder?: Promise<string>;
	readonly files: string[];
	lastFile: number;
	readonly times: CommandTimes;
	/** Calls that were told that their time limit is likely too short. */
	readonly warned: Set<string>;
	/** AI-49: files that git ignores, of which a conversation was told that they changed. */
	readonly toldIgnored: Set<string>;
}

/** The key of what Agent Central's commands of this window share (it has no runs). */
const CENTRAL_RUN = '';

/** AI-07: the files this window writes itself while a command runs: the user saves one, or another card or the chat works. */
class WrittenMeanwhile {
	private readonly files = new Set<string>();
	/** Moved, copied or deleted: with all that is in them. */
	private readonly folders = new Set<string>();
	private listener: IDisposable | undefined;

	constructor(private readonly fileService: Pick<IFileService, 'onDidRunOperation'>) {
		this.start();
	}

	/** (once more for a command that runs again) */
	start(): void {
		this.listener ??= this.fileService.onDidRunOperation(e => {
			const to = e.operation === FileOperation.CREATE || e.operation === FileOperation.WRITE ? this.files : this.folders;
			[e.resource, ...(e.target ? [e.target.resource] : [])].forEach(u => to.add(u.fsPath));
		});
	}

	stop(): void {
		this.listener?.dispose();
		this.listener = undefined;
	}

	/** (one that was written and is gone: somebody else took it away) */
	has(p: IPath, path: string, isGone: boolean): boolean {
		return (!isGone && this.files.has(path)) || [...this.folders].some(f => isInsideFolder(p, path, f));
	}
}
const MAX_BACKGROUND_COMMANDS = 5;
/** Ended ones (with their output) that can still be looked at. */
const MAX_ENDED_JOBS = 5;
const BACKGROUND_FIRST_LOOK_MS = 1500;
const DEFAULT_LOOK_WAIT_SEC = 20;
const STOP_WAIT_MS = 12_000;
/** CI-275: how often it is looked whether a program the run started with "&" still runs. */
const OWN_PROGRAMS_LOOK_MS = 2000;
/** Shorter output is in the result (also when older results are shortened), so no file is written. */
const OUTPUT_FILE_MIN_CHARS = 1000;
const MAX_OUTPUT_FILES = 50;
/** CI-267: so much of the end of a file that takes a command's output is shown. */
const REDIRECT_END_BYTES = 6000;
/** CI-267: the runs and chats whose own files are remembered. */
const MAX_RUNS_WRITES = 60;
/** AI-07: of how many conversations it is kept what they know of the files. */
const MAX_READERS = 300;

/** CI-192: a large file read without a range: its outline (at most this much) and a first part of this size. */
const BIG_FILE_OUTLINE_LINES = 150;
const BIG_FILE_OUTLINE_CHARS = 5000;
const BIG_FILE_FIRST_PART_CHARS = 9000;
/** ... and as JSON (CODING_LIMITS.readMaxJsonChars). */
const BIG_FILE_FIRST_PART_JSON_CHARS = 12000;

export class CodingToolsService implements ICodingToolsService {
	declare readonly _serviceBrand: undefined;

	private readonly path: IPath = isWindows ? win32 : posix;

	/** CI-253: whether a memory file is private, by path (as long as the file is unchanged). */
	private readonly privateFiles = new Map<string, { readonly stamp: string; readonly isPrivate: boolean }>();

	constructor(
		@IFileService private readonly fileService: IFileService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IWorkspaceContextService private readonly workspaceContextService: IWorkspaceContextService,
		@IEnvironmentService private readonly environmentService: IEnvironmentService,
		@IAgentPermissionsService private readonly permissionsService: IAgentPermissionsService
	) { }

	/** CI-257: the runs that ran a command: the labels of the processes their commands left (by pid and start). */
	private readonly commandRuns = new Map<string, Map<string, string>>();

	async endCommandRun(runId: string): Promise<string | undefined> {
		const stopped = await this.endJobs(runId);
		const left = await this.endLeftProcesses(runId);
		return stopped && left ? `${stopped} ${left}` : stopped ?? left;
	}

	private async endLeftProcesses(runId: string): Promise<string | undefined> {
		const labels = this.commandRuns.get(runId);
		if (!labels) {
			return undefined;
		}
		this.commandRuns.delete(runId);
		try {
			const end = await this.instantiationService.invokeFunction(a => a.get(ILocalGitService)).endCommandRun(runId);
			// not checked against the protected locations here: the program's name only
			const left = runProcessesNote(end, p => labels.get(`${p.pid}|${p.startedAt}`) ?? shortProcessLabel(p, false));
			// CI-263: stopped to protect this computer, and no later step could say it
			const stopped = end.news?.stopped.length ? programNewsText({ ...end.news, heavy: [] }, p => p.name) : undefined;
			return [stopped, left].filter(Boolean).join(' ') || undefined;
		} catch (err) {
			return `Could not check what the commands of this run left running. Original error: ${errText(err)}`;
		}
	}

	endAllCommandRuns(): Promise<void> | undefined {
		const central = [...this.runStates.get(CENTRAL_RUN)?.jobs.values() ?? []].some(j => !j.result);
		return this.commandRuns.size || central ? Promise.all([...[...this.commandRuns.keys()].map(id => this.endCommandRun(id)), this.endJobs(CENTRAL_RUN)]).then(() => undefined) : undefined;
	}

	/** What the user allowed for this call, and (CI-210) the skills they allowed reading in this run. */
	private allowedNow(ctx: ICodingToolContext): readonly string[] | undefined {
		return ctx.skillMarks ? [...ctx.approvedProtected ?? [], ...ctx.skillMarks] : ctx.approvedProtected;
	}

	/** CI-216: the context with the protected-location check of this device (kept when the caller set its own). */
	private protect(ctx: ICodingToolContext): ICodingToolContext {
		if (ctx.protectedCheck) {
			return ctx;
		}
		const perms = this.permissionsService;
		return { ...ctx, protectedCheck: (real, access) => perms.protectedHit(real, ctx.allowedFolders, ctx.who, this.allowedNow(ctx), access, ctx.workspaceCode, ctx.ignoreProtectedGrants) };
	}

	/** CI-216: a refused path (a protected hit asks the user; the model reads the same text as for any outside path). */
	private refusedPath(ctx: ICodingToolContext, r: IPathRefusal): ICodingToolRun {
		const run: ICodingToolRun = r.refusal ? { text: refusalResultFor(ctx, r.refusal, { allowed_folders: ctx.allowedFolders }), isError: true } : fail(r.error, { allowed_folders: ctx.allowedFolders });
		return r.protectedHit ? { ...run, ask: { kind: 'protected', hit: r.protectedHit, neutralFolder: r.refusal?.missing ?? '' } } : r.closed ? { ...run, ask: { kind: 'outside', closed: true } } : run;
	}

	/** CI-253: the refusal of a call that needs folders outside the allowed ones: one request names them all. */
	private refusedFolders(ctx: ICodingToolContext, refusals: readonly IAccessRefusal[]): ICodingToolRun {
		return { text: refusalResultFor(ctx, oneFolderRefusal(refusals), { allowed_folders: ctx.allowedFolders }), isError: true };
	}

	/** CI-267: what the runs (and Agent Central's chats) wrote themselves; kept after a run for its Continue. */
	private readonly ownWrites = new Map<string, OwnWrites>();
	/** CI-267: the same by the ID of the run's restore points, which Continue goes on with. */
	private readonly ownWritesOfPoints = new Map<string, OwnWrites>();

	private static runKey(ctx: ICodingToolContext): string {
		return ctx.commandRunId ?? `chat:${ctx.chatId ?? CENTRAL_RUN}`;
	}

	private ownWritesOf(ctx: ICodingToolContext): OwnWrites {
		const key = CodingToolsService.runKey(ctx);
		let own = this.ownWrites.get(key);
		if (!own) {
			own = new OwnWrites(this.fileService, this.path, p => this.realpath(p));
			this.ownWrites.set(key, own);
			if (this.ownWrites.size > MAX_RUNS_WRITES) {
				this.ownWrites.delete(this.ownWrites.keys().next().value!);
			}
		}
		return own;
	}

	/** AI-07: what the conversations of the runs and chats know of the files (ICodingToolContext.reader), the last used at the end. */
	private readonly knownFiles = new Map<string, KnownFiles>();

	private knownFilesOf(ctx: ICodingToolContext): KnownFiles | undefined {
		if (ctx.reader === undefined) {
			return undefined;
		}
		const key = `${CodingToolsService.runKey(ctx)}|${ctx.reader}`;
		const known = this.knownFiles.get(key) ?? new KnownFiles();
		this.knownFiles.delete(key);
		this.knownFiles.set(key, known);
		if (this.knownFiles.size > MAX_READERS) {
			this.knownFiles.delete(this.knownFiles.keys().next().value!);
		}
		return known;
	}

	/** AI-07: files went back to a restore point of this run: the conversations that knew them so go on with them. */
	private async filesWentBack(ctx: ICodingToolContext, files: readonly { readonly path: string; readonly bytes?: VSBuffer }[]): Promise<void> {
		const run = [...this.knownFiles].filter(([key]) => key.startsWith(`${CodingToolsService.runKey(ctx)}|`));
		for (const { path, bytes } of run.length ? files : []) {
			const stamp = bytes && await hashAsync(bytes);
			run.forEach(([, known]) => known.wentBack(path, stamp));
		}
	}

	/** What is in a file now; undefined: there is no such file. */
	private async fileNow(path: string): Promise<IFileNow | undefined> {
		const uri = URI.file(path);
		if (!(await this.fileService.exists(uri))) {
			return undefined;
		}
		const stat = await this.fileService.resolve(uri, { resolveMetadata: true });
		if (stat.size > CODING_LIMITS.readHardMaxBytes) {
			return { stamp: `${stat.size} ${stat.mtime}`, empty: false, huge: true };
		}
		const { value } = await this.fileService.readFile(uri);
		return { stamp: await hashAsync(value), empty: value.byteLength === 0, ...(value.byteLength > MAX_DIFF_SOURCE_BYTES || looksBinary(value.buffer) ? { huge: true } : {}) };
	}

	/** AI-07: a file is not replaced or deleted as it was before somebody changed it (knownFiles.ts). `content`: the new text; undefined: it is deleted. */
	private async readFirst(ctx: ICodingToolContext, path: string, name: string, content?: string): Promise<ICodingToolRun | undefined> {
		const known = this.knownFilesOf(ctx);
		const now = known && await this.fileNow(path).catch(() => 'closed' as const);
		if (!known || now === 'closed') {
			return undefined; // (nobody can read it)
		}
		// (a file with secrets that the user allowed to write is not read for it; an agent that may not read cannot)
		const mayBeBlind = !ctx.permissions.includes('files.read') || isLikelySecretPath(path) || !!ctx.approvedProtected?.length;
		const why = known.readFirst(path, name, now, content === undefined ? undefined : await hashAsync(VSBuffer.fromString(content)), mayBeBlind);
		return why === undefined ? undefined : { ...fail(why), notRun: { by: 'read_first' } };
	}

	/** CI-267: `ctx` with what the run wrote itself readable. */
	private withOwnWrites(ctx: ICodingToolContext): ICodingToolContext {
		const own = this.ownWrites.get(CodingToolsService.runKey(ctx));
		return own ? { ...ctx, ownWrites: real => own.covers(real) } : ctx;
	}

	/** CI-267: whether a path the call names is one the run wrote itself (it may read that also without "Read files"). */
	private async isOwn(raw: unknown, ctx: ICodingToolContext): Promise<boolean> {
		const r = ctx.ownWrites && typeof raw === 'string' && raw.trim() ? await resolveAllowedPath(this.path, ctx, raw, p => this.realpath(p)) : undefined;
		return !!r && !isError(r) && !!await ctx.ownWrites!(r.real);
	}

	/** CI-267: a path with $TMPDIR and $HOME put in; undefined: only the shell knows it, or it is a pattern. */
	private static knownPath(raw: string): string | undefined {
		const t = raw.replace(/^\$(?:\{(TMPDIR|HOME)\}|(TMPDIR|HOME)\b)/, (m, a, b) => processEnv[a ?? b]?.replace(/[\\/]+$/, '') || m);
		return /[$`*?{}[\]]/.test(t) ? undefined : t;
	}

	/** CI-253: the context of a call that only reads: the folders of `readFolders` count as allowed ones for it. */
	private async contextFor(toolId: string, args: Record<string, unknown>, ctxIn: ICodingToolContext): Promise<ICodingToolContext> {
		// CI-267: also what it wrote itself (a command that changes things may only run there)
		let ctx = [...READING_TOOLS, RUN_COMMAND_TOOL, RUN_COMPONENT_TOOL].includes(toolId) ? this.withOwnWrites(ctxIn) : ctxIn;
		if (ctx.skillFolders?.length) {
			// CI-210: the user allowed reading them for this run
			const real = await Promise.all(ctx.skillFolders.map(async f => await this.realpath(f) ?? f));
			ctx = { ...ctx, readFolders: [...ctx.readFolders ?? [], ...ctx.skillFolders], skillMarks: [...new Set([...ctx.skillFolders, ...real].map(skillReadMark))] };
		}
		const outputs = await this.runStates.get(ctx.commandRunId ?? CENTRAL_RUN)?.folder?.catch(() => undefined);
		const namesOutputs = !!outputs && Object.values(args).some(v => typeof v === 'string' && v.includes(this.path.basename(outputs)));
		if (!ctx.readFolders?.length && !namesOutputs) {
			return ctx;
		}
		if (READING_TOOLS.includes(toolId) || (toolId === RUN_COMMAND_TOOL && classifyCommand((str(args.command) ?? '').trim(), isWindows).kind === 'read')) {
			if (namesOutputs) {
				// CI-260: the output files of its own commands
				ctx = { ...ctx, allowedFolders: [...ctx.allowedFolders, outputs] };
			}
			return this.withReadFolders(ctx);
		}
		if (isProjectMapTool(toolId) && toolId !== SAVE_PROJECT_NOTE_TOOL && (str(args.folder)?.trim() || str(args.path)?.trim())) {
			// an index names the private memories too: it is asked for as before then (the outline reads one file only)
			const wide = await this.withReadFolders(ctx);
			return wide.closedPaths?.length && toolId !== FILE_OUTLINE_TOOL ? ctx : wide;
		}
		return ctx;
	}

	private async withReadFolders(ctx: ICodingToolContext): Promise<ICodingToolContext> {
		const flavor = this.permissionsService.flavor();
		const inside = (f: string) => { const n = normalizeLocation(f, flavor); return !!n && ctx.allowedFolders.some(a => { const an = normalizeLocation(a, flavor); return !!an && isInsideLocation(n, an, flavor); }); };
		const extra = (ctx.readFolders ?? []).filter(f => f.trim() && !inside(f));
		if (!extra.length) {
			return ctx;
		}
		const closed: { path: string; folder: string }[] = [];
		for (const f of extra) {
			closed.push(...(await this.closedIn((await this.realpath(f)) ?? f)).filter(c => !inside(c.path)));
		}
		return { ...ctx, allowedFolders: [...ctx.allowedFolders, ...extra], ...(closed.length ? { closedPaths: closed } : {}) };
	}

	/**
	 * CI-253: what stays closed in a workspace that may be read without asking: its private memories (`private: true`; one
	 * that cannot be read counts), and with them the indexes of its files, which name them.
	 */
	private async closedIn(workspace: string): Promise<{ path: string; folder: string }[]> {
		const memory = this.path.join(workspace, ...WORKSPACE_MEMORY_SUBPATH);
		const out: { path: string; folder: string }[] = [];
		const walk = async (dir: string, depth: number): Promise<void> => {
			let children: readonly IFileStat[];
			try {
				children = (await this.fileService.resolve(URI.file(dir), { resolveMetadata: true })).children ?? [];
			} catch {
				return;
			}
			for (const c of children) {
				const path = c.resource.fsPath;
				if (c.isDirectory) {
					if (depth < 4) {
						await walk(path, depth + 1);
					}
				} else if (await this.isPrivateMemory(path, `${c.mtime}:${c.size}`)) {
					out.push({ path, folder: memory });
				}
			}
		};
		await walk(memory, 0);
		if (out.length) {
			const index = this.path.join(workspace, '.anyagent');
			out.push({ path: index, folder: index });
			const cache = this.path.join(workspace, '.agents', 'cache');
			try {
				for (const c of (await this.fileService.resolve(URI.file(cache))).children ?? []) {
					if (c.name.startsWith('code_map_')) {
						out.push({ path: c.resource.fsPath, folder: cache });
					}
				}
			} catch { /* no older index */ }
		}
		return out;
	}

	private async isPrivateMemory(path: string, stamp: string): Promise<boolean> {
		const known = this.privateFiles.get(path);
		if (known?.stamp === stamp) {
			return known.isPrivate;
		}
		let isPrivate = true;
		try {
			isPrivate = !!parseMemoryFile((await this.fileService.readFile(URI.file(path))).value.toString()).private;
		} catch { /* not readable: closed */ }
		this.privateFiles.set(path, { stamp, isPrivate });
		return isPrivate;
	}

	/** CI-253: a request for a closed path is the folder request of any path the run may not use (no PIN). */
	private closedAsFolder(ctx: ICodingToolContext, r: ICodingToolRun): ICodingToolRun {
		if (r.ask?.kind !== 'protected' || r.ask.hit.entry !== CLOSED_ENTRY) {
			return r;
		}
		const folder = r.ask.hit.path;
		const error = `Not run: this would read private files in "${folder}", so ${ctx.who} may do it only after the user allows it.`;
		return { ...this.refusedFolders(ctx, [{ kind: 'folder', missing: folder, whereToAdd: ctx.whereToAdd, error }]), ask: { kind: 'outside', closed: true } };
	}

	/** CI-216: the project grant "changing files and running commands" adds its permissions for a call in that project. */
	private withProjectGrant(ctx: ICodingToolContext, rawPath: unknown): ICodingToolContext {
		const base = ctx.allowedFolders[0];
		const text = typeof rawPath === 'string' && rawPath.trim() ? rawPath.trim() : base;
		const norm = text ? normalizeLocation(text, this.permissionsService.flavor(), base) : undefined;
		const project = this.permissionsService.projectOf(norm, ctx.allowedFolders);
		if (!project || !this.permissionsService.hasProjectGrant(project, 'change')) {
			return ctx;
		}
		return { ...ctx, permissions: [...new Set([...ctx.permissions, ...PROJECT_CHANGE_PERMISSIONS])] };
	}

	/** CI-216: a refusal for a change permission asks in the project (the grant is shared by Agent Central and the cards). */
	private withChangeAsk(run: ICodingToolRun, ctx: ICodingToolContext, rawPath: unknown): ICodingToolRun {
		if (!run.isError || run.ask) {
			return run;
		}
		const refusal = parseAccessRefusal(run.text);
		if (refusal?.kind !== 'permission' || !PROJECT_CHANGE_PERMISSIONS.includes(refusal.missing)) {
			return run;
		}
		const base = ctx.allowedFolders[0];
		const text = typeof rawPath === 'string' && rawPath.trim() ? rawPath.trim() : base;
		const project = this.permissionsService.projectOf(text ? normalizeLocation(text, this.permissionsService.flavor(), base) : undefined, ctx.allowedFolders);
		return project ? { ...run, ask: { kind: 'change', project, permission: refusal.missing } } : run;
	}

	centralMode(): CentralCodingMode {
		// CI-202 (ANYAG-0873): reading files is the default (only an explicit "off" turns it off)
		return centralModeOf(this.configurationService.getValue<unknown>(CENTRAL_CODING_SETTING));
	}

	centralPermissions(): string[] {
		// CI-239: the same rule as Settings > Workspace Permissions shows (agentCentralSettings.ts)
		const coding = centralCodingPermissionsOf(this.centralMode(), centralAlsoAllowedOf(this.configurationService.getValue<unknown>(CENTRAL_ALSO_ALLOWED_SETTING)));
		const ssh = this.configurationService.getValue<boolean>(CENTRAL_SSH_SETTING) === true;
		const web = this.configurationService.getValue<boolean>(CENTRAL_WEB_SETTING) === true;
		return AI_AGENT_PERMISSION_IDS.filter(id => CODING_PERMISSION_IDS.includes(id) ? coding.includes(id) : id === 'ssh.run' ? ssh : id === 'web.request' ? web : true);
	}

	/** CI-276: what the runs and chats remember about their limit (what the user did not allow), by key; the newest. */
	private readonly limitMemory = new Map<string, ILimitMemory>();

	async createRunLimit(host: Omit<IAiRunLimitHost, 'memory'>, ctx: () => Pick<ICodingToolContext, 'allowedFolders' | 'readFolders' | 'who' | 'workspaceCode' | 'protectedWaitMs'>): Promise<IAiRunLimit> {
		let memory: ILimitMemory = { always: [], denied: [] };
		if (host.asker === 'central') {
			// (a card has one object for its run; Agent Central one for each call of an answer)
			memory = this.limitMemory.get(host.key) ?? memory;
			this.limitMemory.set(host.key, memory);
			if (this.limitMemory.size > MAX_RUNS_WRITES) {
				this.limitMemory.delete(this.limitMemory.keys().next().value!);
			}
		}
		const waitMs = ctx().protectedWaitMs;
		const home = await this.userHome();
		return new AiRunLimit({ ...host, memory }, {
			readable: () => ctx().readFolders ?? [],
			closedReads: () => {
				const c = ctx();
				const project = this.permissionsService.projectOf(normalizeLocation(c.allowedFolders[0] ?? '', this.permissionsService.flavor()), c.allowedFolders);
				return closedToPrograms(this.permissionsService.ungrantedBuiltIns(project, undefined, c.workspaceCode), home);
			},
			home, ignoreCase: isMacintosh || isWindows, enforced: isMacintosh, never: await this.protectedFolders(),
			...(waitMs !== undefined ? { protectedWaitMs: waitMs } : {}),
			realpath: p => this.realpath(p),
			suggestFolder: f => this.suggestFolder(f),
			protectedHit: p => { const c = ctx(); return this.permissionsService.protectedHit(p, c.allowedFolders, c.who, undefined, 'change', c.workspaceCode); },
			confirm: (r, a) => this.confirmAnswer(r, a, host.who)
		});
	}

	ownPushCheck(folders: () => readonly string[] | Promise<readonly string[]>): OwnPushCheck {
		return new OwnPushCheck({
			git: async (args, cwd) => {
				try {
					const r = await this.instantiationService.invokeFunction(a => a.get(ILocalGitService)).exec(generateUuid(), args, { cwd, timeoutMs: 5000, maxOutputBytes: 1024 * 1024 });
					return r.exitCode === 0 && !r.stdoutTruncated ? r.stdout : undefined;
				} catch {
					return undefined;
				}
			},
			realpath: p => this.realpath(p),
			text: async p => {
				try {
					return (await this.fileService.readFile(URI.file(p))).value.toString();
				} catch (err) {
					return toFileOperationResult(err) === FileOperationResult.FILE_NOT_FOUND ? '' : undefined;
				}
			},
			foldersIn: async p => {
				try {
					return ((await this.fileService.resolve(URI.file(p))).children ?? []).filter(c => c.isDirectory && !c.isSymbolicLink).map(c => c.name);
				} catch {
					return [];
				}
			}
		}, folders, this.path);
	}

	ownApiCheck(folder: () => string | undefined | Promise<string | undefined>): OwnApiCheck {
		return new OwnApiCheck({
			list: async p => {
				try {
					return ((await this.fileService.resolve(URI.file(p), { resolveMetadata: true })).children ?? []).filter(c => !c.isSymbolicLink).map(c => ({ name: c.name, folder: c.isDirectory, mtime: c.mtime, size: c.size }));
				} catch {
					return [];
				}
			},
			text: async p => {
				try {
					const f = await this.fileService.readFile(URI.file(p));
					return { text: f.value.toString(), mtime: f.mtime };
				} catch {
					return undefined;
				}
			}
		}, folder, Date.now(), this.path);
	}

	newLimitAnswer(key: string): void {
		this.limitMemory.delete(key);
	}

	private async userHome(): Promise<string | undefined> {
		try {
			return (await this.instantiationService.invokeFunction(a => a.get(IPathService)).userHome({ preferLocal: true })).fsPath;
		} catch {
			return processEnv['HOME'] || processEnv['USERPROFILE'];
		}
	}

	centralFolders(extraFolders: readonly string[] = []): { readonly allowed: string[]; readonly readOnly: string[] } {
		const added = this.configurationService.getValue<unknown>(CENTRAL_CODING_FOLDERS_SETTING);
		const folders: string[] = [];
		const add = (f: string | undefined) => {
			const t = (f ?? '').trim();
			if (t && !folders.includes(t)) {
				folders.push(t);
			}
		};
		for (const f of this.workspaceContextService.getWorkspace().folders) {
			if (f.uri.scheme === 'file') {
				add(f.uri.fsPath);
			}
		}
		extraFolders.forEach(add);
		(Array.isArray(added) ? added : []).forEach(f => add(String(f ?? '')));
		const readOnly = this.configurationService.getValue<unknown>(CENTRAL_READ_ONLY_FOLDERS_SETTING);
		return { allowed: folders, readOnly: (Array.isArray(readOnly) ? readOnly : []).map(f => String(f ?? '').trim()).filter(f => folders.includes(f)) };
	}

	async centralContext(extraFolders: readonly string[] = [], workspaceFolder?: string): Promise<ICodingToolContext> {
		const { allowed: folders, readOnly } = this.centralFolders(extraFolders);
		return { allowedFolders: folders, ...(readOnly.length ? { readOnlyFolders: readOnly } : {}), protectedFolders: await this.protectedFolders(), permissions: this.centralPermissions(), who: 'Agent Central', whereToAdd: CENTRAL_WHERE_TO_ADD, whereToAddPermission: centralWhereToAddPermission, refusalAdvice: CENTRAL_REFUSAL_ADVICE, workspaceFolder: workspaceFolder ?? extraFolders[0] ?? folders[0] };
	}

	async suggestFolder(folder: string): Promise<string> {
		const home = await this.userHome();
		return nearestProjectFolder(folder, dir => this.fileService.exists(URI.file(this.path.join(dir, '.git'))), home, this.path.sep);
	}

	async applyCentralAnswer(request: IPermissionRequest, answer: IPermissionAnswer): Promise<void> {
		const set = (key: string, value: unknown) => this.configurationService.updateValue(key, value, ConfigurationTarget.USER);
		if (answer.answer === 'all') {
			await set(CENTRAL_CODING_SETTING, 'full');
			// CI-239: Allow all covers the single actions; no second copy is kept (Turn off then leaves nothing behind)
			await set(CENTRAL_ALSO_ALLOWED_SETTING, undefined);
			if (answer.ssh) {
				await set(CENTRAL_SSH_SETTING, true);
			}
			if (answer.web) {
				await set(CENTRAL_WEB_SETTING, true);
			}
		}
		if (answer.answer !== 'always' && answer.answer !== 'all') {
			return;
		}
		if (request.kind === 'folder') {
			await (request.looks ? this.addCentralLooks(requestFolders(request)) : this.openCentralFolders(requestFolders(request)));
			return;
		}
		if (answer.answer === 'always') {
			const s = centralSettingForPermission(request.missing);
			if (s?.key === 'filesAndCommands') {
				// never lower: "full" stays full when reading is allowed
				if (this.centralMode() === 'off') {
					await set(CENTRAL_CODING_SETTING, s.value);
				}
			} else if (s?.key === 'alsoAllowed') {
				const had = this.configurationService.getValue<unknown>(CENTRAL_ALSO_ALLOWED_SETTING);
				const list = (Array.isArray(had) ? had : []).filter((p): p is string => typeof p === 'string');
				if (!list.includes(s.value)) {
					await set(CENTRAL_ALSO_ALLOWED_SETTING, [...list, s.value]);
				}
			} else if (s) {
				await set(s.key === 'sshComponents' ? CENTRAL_SSH_SETTING : CENTRAL_WEB_SETTING, true);
			}
		}
	}

	/** CI-281: new folders are in Agent Central's list as "Read only"; those on the list stay as they are. */
	private async addCentralLooks(folders: readonly string[]): Promise<void> {
		const list = (key: string) => { const had = this.configurationService.getValue<unknown>(key); return (Array.isArray(had) ? had : []).map(f => String(f ?? '')).filter(Boolean); };
		const before = { agentFolders: list(CENTRAL_CODING_FOLDERS_SETTING), agentReadOnlyFolders: list(CENTRAL_READ_ONLY_FOLDERS_SETTING) };
		const after = foldersAfterAlways(before, folders, true);
		if (after.agentFolders!.length > before.agentFolders.length) {
			// ("Read only" first: it is never open for a change in between)
			await this.configurationService.updateValue(CENTRAL_READ_ONLY_FOLDERS_SETTING, after.agentReadOnlyFolders, ConfigurationTarget.USER);
			await this.configurationService.updateValue(CENTRAL_CODING_FOLDERS_SETTING, after.agentFolders, ConfigurationTarget.USER);
		}
	}

	/** These folders are in Agent Central's list as "Can change". */
	private async openCentralFolders(folders: readonly string[]): Promise<void> {
		const had = this.configurationService.getValue<unknown>(CENTRAL_CODING_FOLDERS_SETTING);
		const list = (Array.isArray(had) ? had : []).map(f => String(f ?? '')).filter(Boolean);
		const add = folders.filter(f => !list.includes(f));
		if (add.length) {
			await this.configurationService.updateValue(CENTRAL_CODING_FOLDERS_SETTING, [...list, ...add], ConfigurationTarget.USER);
		}
		const closed = this.configurationService.getValue<unknown>(CENTRAL_READ_ONLY_FOLDERS_SETTING);
		if (Array.isArray(closed) && closed.some(f => folders.includes(String(f)))) {
			await this.configurationService.updateValue(CENTRAL_READ_ONLY_FOLDERS_SETTING, closed.filter(f => !folders.includes(String(f))), ConfigurationTarget.USER);
		}
	}

	async applySharedAnswer(request: IPermissionRequest, answer: IPermissionAnswer): Promise<boolean> {
		if (request.kind !== 'project' && request.kind !== 'risk') {
			return false;
		}
		if (answer.answer === 'always' && request.project) {
			if (request.kind === 'project') {
				await this.permissionsService.addProjectGrant(request.project, 'change');
				// CI-276: "Always allow" for a project in a "Read only" folder of Agent Central: it can be changed from now on
				if (request.asker === 'central' && this.centralFolders().readOnly.some(f => isInOrAt(request.project!, f))) {
					await this.openCentralFolders([request.project]);
				}
			} else {
				// CI-217: each high-risk kind of the command on its own
				for (const r of request.risks ?? []) {
					await this.permissionsService.addProjectGrant(request.project, `risk:${r}`);
				}
			}
		}
		return true;
	}

	async confirmAnswer(request: IPermissionRequest, answer: IPermissionAnswer, who: string): Promise<boolean> {
		if (request.kind !== 'protected' || !request.hit) {
			return true;
		}
		if (answer.marks?.length) {
			return true; // the "Allow access…" panel checked the identity and stored the grants itself
		}
		const length = answer.answer === 'always' ? 'project' : answer.answer === '15m' || answer.answer === '1h' || answer.answer === 'today' ? answer.answer : 'once';
		return this.permissionsService.allowProtected(request.hit, length, who, answer.level ?? (request.hit.access === 'change' ? 'change' : 'read'));
	}

	async checkAttachments(toolId: string, args: Record<string, unknown>, ctx: ICodingToolContext): Promise<ICodingToolRun | undefined> {
		const paths = attachmentPathsOf(toolId, args);
		if (paths.length === 0) {
			return undefined;
		}
		let home: string | undefined;
		// CI-253: a file of the workspace the card may read can be attached; one request for every other folder
		// CI-267: and one the run wrote itself
		const readable = this.withOwnWrites(ctx.permissions.includes('files.read') ? await this.withReadFolders(ctx) : ctx);
		const outside: IAccessRefusal[] = [];
		const missing: IMissingPlace[] = [];
		for (const raw of paths) {
			let p = raw.replace(/^file:\/\//, '');
			try { p = decodeURIComponent(p); } catch { /* keep */ }
			if (p === '~' || p.startsWith('~/') || p.startsWith('~\\')) {
				if (home === undefined) {
					try {
						home = (await this.instantiationService.invokeFunction(a => a.get(IPathService)).userHome({ preferLocal: true })).fsPath;
					} catch {
						home = processEnv['HOME'] || processEnv['USERPROFILE'] || '';
					}
				}
				p = this.path.join(home || '/', p.slice(1));
			}
			if (!this.path.isAbsolute(p)) {
				continue; // the tool itself refuses a path that is not absolute
			}
			const r = await resolveAllowedPath(this.path, this.protect(readable), p, x => this.realpath(x), 'path');
			if (isError(r)) {
				const gone = await this.missingPlace(this.protect(readable), r, p);
				if (gone) {
					missing.push(gone);
					continue;
				}
				if (paths.length > 1 && r.refusal && !r.protectedHit) {
					outside.push(r.refusal);
					continue;
				}
				const run = r.refusal ? { text: refusalResultFor(ctx, r.refusal, { allowed_folders: ctx.allowedFolders, attachment: raw }), isError: true } : fail(r.error, { allowed_folders: ctx.allowedFolders, attachment: raw });
				return r.protectedHit ? { ...run, ask: { kind: 'protected', hit: r.protectedHit, neutralFolder: r.refusal?.missing ?? '' } } : run;
			}
		}
		return missing.length ? this.missingRun(ctx, missing) : outside.length ? this.refusedFolders(ctx, outside) : undefined;
	}

	async projectOverview(ctx: Pick<ICodingToolContext, 'allowedFolders' | 'permissions' | 'workspaceFolder'>): Promise<string> {
		try {
			return await this.instantiationService.invokeFunction(a => a.get(IProjectMapService)).overview(ctx);
		} catch {
			return '';
		}
	}

	async checkReferences(ctx: ICodingToolContext, query: IReferenceQuery): Promise<IReferenceAnswer[] | undefined> {
		try {
			const maps = this.instantiationService.invokeFunction(a => a.get(IProjectMapService));
			// CI-253: a path that is not in the allowed folders may be a file of the workspace the run could read
			const inReadFolders = async () => {
				const wide = await this.withReadFolders(ctx);
				const extra = wide.allowedFolders.slice(ctx.allowedFolders.length);
				return !extra.length || wide.closedPaths?.length ? undefined : maps.checkReferences({ ...ctx, allowedFolders: extra }, { ...query, names: [] });
			};
			// AI-39: both at the same time: nobody waits for one map after the other
			const beside = query.paths.length ? inReadFolders().catch(() => undefined) : undefined;
			const answers = await maps.checkReferences(ctx, query);
			const open = new Set(query.paths.map(q => q.path).filter(path => !answers?.some(a => a.paths.some(p => p.path === path && p.state === 'found'))));
			const more = answers && open.size ? await beside : undefined;
			if (!answers || !more) {
				return answers;
			}
			const there = more.map(a => ({ ...a, paths: a.paths.filter(p => p.state === 'found' && open.has(p.path)), names: [] }));
			// (the map of the workspace is not ready, or not up to date: what is missing in the others can be there)
			const isOpen = more.some(a => a.knows) ? open : new Set<string>();
			return [...answers.map(a => ({ ...a, paths: a.paths.map((p): IPathRefAnswer => p.state === 'missing' && isOpen.has(p.path) && !this.path.isAbsolute(p.path) ? { ...p, state: 'unchecked' } : p) })), ...there];
		} catch {
			return undefined;
		}
	}

	async protectedFolders(): Promise<string[]> {
		const out: string[] = [];
		try {
			out.push(this.path.dirname(this.environmentService.userRoamingDataHome.fsPath));
		} catch { /* no user data folder */ }
		const home = await this.userHome();
		if (home) {
			out.push(this.path.join(home, '.anyagent', 'accounts'));
		}
		return out;
	}

	private async realpath(p: string): Promise<string | undefined> {
		try {
			const uri = URI.file(p);
			if (!(await this.fileService.exists(uri))) {
				return undefined;
			}
			const real = await this.fileService.realpath(uri);
			return (real ?? uri).fsPath;
		} catch {
			return undefined;
		}
	}

	/** CI-281: whether nothing is at `path`, for certain: any doubt (no right to look, a broken link) counts as "maybe". */
	private async isMissing(path: string): Promise<boolean> {
		const p = this.path;
		for (let at = path; ; at = p.dirname(at)) {
			try {
				const stat = await this.fileService.stat(URI.file(at));
				return at !== path && stat.isDirectory;
			} catch (err) {
				if (toFileOperationResult(err) !== FileOperationResult.FILE_NOT_FOUND || p.dirname(at) === at) {
					return false;
				}
			}
		}
	}

	/**
	 * CI-281: a refused path that does not exist, with the likely right one. Only for a path that is refused for lying
	 * outside the folders and nothing else: a protected or private place asks the user as always, there or not.
	 */
	private async missingPlace(ctx: ICodingToolContext, r: IPathRefusal, named: string): Promise<IMissingPlace | undefined> {
		if (!r.outsidePath || /[$`]/.test(r.outsidePath) || !(await this.isMissing(r.outsidePath))) {
			return undefined;
		}
		for (const instead of likelyPlaces(this.path, named, ctx.allowedFolders).slice(0, 10)) {
			const there = await resolveAllowedPath(this.path, ctx, instead, x => this.realpath(x));
			if (!isError(there) && await this.realpath(there.real)) {
				return { path: named, instead };
			}
		}
		return { path: named };
	}

	private missingRun(ctx: ICodingToolContext, missing: readonly IMissingPlace[]): ICodingToolRun {
		// (of a folder and what is in it: the folder)
		const most = missing.filter((m, i) => !missing.some((o, j) => o.path === m.path ? j < i : isInsideFolder(this.path, m.path, o.path)));
		return fail(missingText(most), { allowed_folders: ctx.allowedFolders });
	}

	private async guard(ctx: ICodingToolContext, raw: unknown, what: string, access: 'read' | 'change' = 'read', onlyLooks = false): Promise<IResolvedPath | ICodingToolRun> {
		const r = await resolveAllowedPath(this.path, ctx, raw === undefined || raw === null || raw === '' ? (what === 'folder' || what === 'cwd' ? ctx.allowedFolders[0] : raw) : raw, p => this.realpath(p), what, access);
		if (!isError(r)) {
			// CI-234: the project map index is read like any project file; only AnyAgent writes it
			if (access !== 'change' || onlyLooks) {
				return r;
			}
			return isProjectMapIndexPath(r.real) ? fail(PROJECT_MAP_WRITE_REFUSED) : await this.readOnlyRefusal(ctx, r.real, String(raw)) ?? r;
		}
		const missing = access === 'read' ? await this.missingPlace(ctx, r, this.namedPath(ctx, raw)) : undefined;
		if (missing) {
			return this.missingRun(ctx, [missing]);
		}
		// CI-190: a path outside the allowed folders says what is missing, where to add it and to stop
		return this.refusedPath(ctx, r);
	}

	/** The whole path of what a tool was given, as resolveAllowedPath reads it. */
	private namedPath(ctx: ICodingToolContext, raw: unknown): string {
		const text = String(raw ?? '').trim().replace(/^file:\/\//, '');
		return this.path.isAbsolute(text) ? this.path.normalize(text) : this.path.join(ctx.allowedFolders[0] ?? this.path.sep, text);
	}

	/** CI-276: the refusal of a change in a folder that may only be read ("Read only", or the AI that started the run may not change it). */
	private async readOnlyRefusal(ctx: ICodingToolContext, real: string, named: string): Promise<ICodingToolRun | undefined> {
		const fold = (p: string) => isMacintosh || isWindows ? p.replace(/\\/g, '/').toLowerCase() : p;
		const rules = await Promise.all(writeRulesOf(ctx.allowedFolders, ctx.readOnlyFolders).map(async r => ({ ...r, listed: r.path, path: fold((await this.realpath(r.path)) ?? r.path) })));
		const once = await Promise.all((ctx.changeOnce ?? []).map(async f => ({ path: fold((await this.realpath(f)) ?? f), write: true })));
		if (ctx.limit ? await ctx.limit.plus(ctx.changeOnce).mayChange(real) : mayWrite([...rules.filter(r => !once.some(o => o.path === r.path)), ...once], fold(real))) {
			return undefined;
		}
		const of = rules.filter(r => mayWrite([{ path: r.path, write: true }], fold(real))).sort((a, b) => b.path.length - a.path.length)[0];
		const folder = of?.listed ?? this.path.dirname(real);
		const error = `Refused: "${named}" is in ${folder}, which ${ctx.who} may only read.`;
		return { ...this.refusedFolders(ctx, [{ kind: 'folder', missing: folder, whereToAdd: ctx.whereToAdd, error }]), ask: { kind: 'readOnly', folder } };
	}

	async run(toolId: string, args: Record<string, unknown>, ctxIn: ICodingToolContext, token: CancellationToken): Promise<ICodingToolRun> {
		// CI-253: reading may also use the workspace of the run
		const ctx = await this.contextFor(toolId, args, ctxIn);
		const r = await this.withProgramNews(ctx, this.withEndedJobs(ctx, this.closedAsFolder(ctx, await this.runWithCleanMaps(toolId, args, ctx, token))));
		for (const f of writtenBy(r)) {
			this.noteOwnChange(ctx, f);
			if (f.after !== undefined) {
				await this.ownWritesOf(ctx).wrote(f.path);
			}
		}
		// AI-07: (what one of its own commands deleted is no surprise)
		[...(r.commandFiles ?? []).filter(f => f.after === undefined).map(f => f.path), ...r.gone ?? []].forEach(p => this.knownFilesOf(ctx)?.gone(p));
		// CI-217: the request of a protected location knows the run's workspace (the "This workspace" scope)
		const asked = r.ask?.kind === 'protected' && ctxIn.workspaceCode ? { ...r, ask: { ...r.ask, workspace: ctxIn.workspaceCode } } : r;
		return r.isError ? { ...asked, place: await this.placeOf(toolId, args, ctx, r.ask) } : asked;
	}

	/** UI-210: the folder a refused call would run in, for the whole paths of its permission request. */
	private async placeOf(toolId: string, args: Record<string, unknown>, ctx: ICodingToolContext, ask: ICodingAsk | undefined): Promise<IRequestPlace> {
		let home: string | undefined;
		try {
			home = (await this.instantiationService.invokeFunction(a => a.get(IPathService)).userHome({ preferLocal: true })).fsPath;
		} catch {
			home = undefined;
		}
		const first = ctx.allowedFolders[0];
		const cwd = str(args.cwd)?.trim().replace(/^~(?=$|[\\/])/, m => home ?? m);
		const at = cwd && first ? this.path.resolve(first, cwd) : cwd || first;
		const free = toolId === RUN_COMMAND_TOOL && at ? await this.freePaths(str(args.command) ?? '', at, ctx) : [];
		return { ...(at ? { cwd: at } : {}), ...(home ? { home } : {}), ...(free.length ? { free } : {}), ...(ask?.kind === 'high' && ask.programs ? { programs: ask.programs } : {}) };
	}

	/** CI-281: the paths of a refused command that the run may look at anyway. */
	private async freePaths(command: string, cwd: string, ctxIn: ICodingToolContext): Promise<string[]> {
		const ctx = this.protect(ctxIn);
		const out = new Set<string>();
		for (const item of classifyCommand(command.trim(), isWindows).paths.filter(x => x.role !== 'repo')) {
			const full = this.commandPath(item.base.reduce((d, b) => this.commandPath(d, b), cwd), item.path);
			if (!/[$`]/.test(full) && !isError(await resolveAllowedPath(this.path, ctx, full, x => this.realpath(x)))) {
				out.add(commandPathKey(item));
			}
		}
		return [...out];
	}

	/**
	 * CI-250 (ANYAG-1019): a project map made before a location was protected still names its files. The maps a call may
	 * read are cleaned before it runs; a map that could not be cleaned (or found: a huge folder) is left out of the call.
	 */
	private async runWithCleanMaps(toolId: string, args: Record<string, unknown>, ctx: ICodingToolContext, token: CancellationToken): Promise<ICodingToolRun> {
		let maps: IProjectMapService | undefined;
		try {
			maps = this.instantiationService.invokeFunction(a => a.get(IProjectMapService));
		} catch {
			maps = undefined;
		}
		if (!maps || toolId === WRITE_FILE_TOOL || toolId === EDIT_FILE_TOOL || toolId === COPY_LINES_TOOL || toolId === DELETE_FILE_TOOL) {
			return this.runInner(toolId, args, ctx, token);
		}
		const reads = READING_TOOLS.includes(toolId) || toolId === FILE_OUTLINE_TOOL;
		for (let i = 0; ; i++) {
			const sig = maps.protectionSig();
			const { folders, namesMap } = await this.foldersRead(args, ctx);
			const checked = await maps.checkMaps(folders);
			if (!checked.clean && namesMap) {
				return fail('Not run: the project map (.anyagent/index) is being brought up to date. Use anyagent_project_map, or try again in a moment.');
			}
			const r = await this.runInner(toolId, args, ctx, token);
			const changed = maps.protectionSig() !== sig;
			if (changed && reads && i < 2) {
				continue;
			}
			return changed || !checked.clean || !checked.complete ? { ...r, text: withoutMapLines(r.text) } : r;
		}
	}

	/** The folders whose maps a call may read: the allowed ones and the ones its arguments name. */
	private async foldersRead(args: Record<string, unknown>, ctx: ICodingToolContext): Promise<{ readonly folders: string[]; readonly namesMap: boolean }> {
		const texts: string[] = [];
		const collect = (v: unknown, depth: number): void => {
			if (typeof v === 'string') {
				texts.push(v.slice(0, 20_000));
			} else if (v && typeof v === 'object' && depth < 5) {
				Object.values(v).forEach(x => collect(x, depth + 1));
			}
		};
		collect(args, 0);
		const folders = new Set(ctx.allowedFolders);
		const home = processEnv['HOME'] || processEnv['USERPROFILE'] || '';
		const tokens = new Set(texts.flatMap(t => [t.trim(), ...commandTokens(t)]).filter(t => t.length < 1000 && !t.includes('\n') && /^(?:~|\.\.|\/|[A-Za-z]:[\\/])|\.anyagent|code_(?:map_|index)/.test(t)));
		for (const raw of [...tokens].slice(0, 40)) {
			const p = /^~(?:[\\/]|$)/.test(raw) ? home + raw.slice(1) : raw;
			const real = await this.realpath(this.path.isAbsolute(p) ? p : this.path.join(ctx.allowedFolders[0] ?? home, p));
			if (!real || real === this.path.sep) {
				continue;
			}
			const map = /^(.*?)[\\/]\.(?:anyagent|agents)(?:[\\/]|$)/.exec(real);
			if (map) {
				folders.add(map[1] || this.path.sep);
			} else {
				try {
					if ((await this.fileService.stat(URI.file(real))).isDirectory) {
						folders.add(real);
					}
				} catch {
					// gone meanwhile
				}
			}
		}
		return { folders: [...folders], namesMap: texts.some(t => /\.anyagent|code_index|code_map_|\.agents[\\/]+cache/i.test(t)) };
	}

	/** CI-217: true when the 10 s card may be shown for this call (a host that can show it, not shown yet). */
	private waits(ctx: ICodingToolContext): boolean {
		return (ctx.protectedWaitMs ?? 0) > 0 && !ctx.protectedWaitDone;
	}

	/** CI-217: the 10 s card instead of the result (the call runs again after it, with or without access). */
	private waitAsk(ctx: ICodingToolContext, entries: Iterable<string>, folder: string, level: 'read' | 'change'): ICodingToolRun {
		const project = this.permissionsService.projectOf(folder, ctx.allowedFolders) ?? folder;
		return { ...fail('Not run yet: waiting a moment for the user.'), ask: { kind: 'wait', entries: [...new Set(entries)].filter(Boolean), project, ...(ctx.workspaceCode ? { workspace: ctx.workspaceCode } : {}), waitMs: ctx.protectedWaitMs ?? 0, level } };
	}

	private async runInner(toolId: string, args: Record<string, unknown>, ctxIn: ICodingToolContext, token: CancellationToken): Promise<ICodingToolRun> {
		// CI-216: protected locations of this device are checked on every path the tools resolve
		let ctx = this.protect(ctxIn);
		if (isComponentTool(toolId) || isProjectMapTool(toolId)) {
			// CI-216: a protected hit of a path they resolve asks the user (the model reads the outside-folder words)
			let hit: IPathRefusal | undefined;
			const resolve = async (raw: unknown, what?: string) => {
				const r = await resolveAllowedPath(this.path, ctx, raw, p => this.realpath(p), what);
				if (isError(r) && r.protectedHit) {
					hit = r;
				}
				const gone = isError(r) && isProjectMapTool(toolId) ? await this.missingPlace(ctx, r, this.namedPath(ctx, raw)) : undefined;
				return gone ? { error: missingText([gone]) } : r;
			};
			const withHit = (r: ICodingToolRun): ICodingToolRun => hit?.protectedHit && r.isError && !r.ask ? { ...r, ask: { kind: 'protected', hit: hit.protectedHit, neutralFolder: hit.refusal?.missing ?? '' } } : r;
			if (isComponentTool(toolId)) {
				// CI-189: components as tools (the same folder guard). CI-216: a high-risk Shell script asks every time
				const risky = await this.componentKills(args, ctx) ?? this.componentRisk(args, ctx);
				if (risky) {
					return risky;
				}
				const closedSkill = toolId === RUN_COMPONENT_TOOL ? await this.closedSkillIn(JSON.stringify(args.config ?? {}).replace(/\\[nrt"]/g, ' '), ctx.allowedFolders[0] ?? '', ctx) : undefined;
				if (closedSkill) {
					return closedSkill;
				}
				try {
					const own = toolId === RUN_COMPONENT_TOOL ? this.ownWritesOf(ctx) : undefined;
					const watch = await own?.begin(this.componentWrites(args, ctx));
					const r = await runComponentToolById(toolId, args, ctx, resolve, token);
					if (own && watch) {
						await own.end(watch, !!r.ran);
					}
					return withHit({ text: maskSecretsInTextForWeb(r.text), isError: r.isError, ...(r.ran ? { component: r.ran } : {}) });
				} catch (err) {
					return fail(`${toolId} failed. Original error: ${maskSecretsInTextForWeb(errText(err))}`);
				}
			}
			// CI-192: the project map tools (the same folder guard)
			try {
				const map = this.instantiationService.invokeFunction(a => a.get(IProjectMapService));
				return withHit(await map.runTool(toolId, args, ctx, resolve));
			} catch (err) {
				return fail(`${toolId} failed. Original error: ${maskSecretsInTextForWeb(errText(err))}`);
			}
		}
		if (toolId === RESTORE_POINTS_TOOL) {
			return this.runRestorePoints(args, this.withProjectGrant(ctx, args.path));
		}
		const def = codingToolDef(toolId);
		if (!def) {
			return fail(`${toolId} is not a file or command tool.`);
		}
		// CI-216: a project with "Always allow changing files and running commands" gives its permissions to the call
		const target = toolId === RUN_COMMAND_TOOL ? args.cwd : toolId === LIST_FILES_TOOL || toolId === SEARCH_FILES_TOOL ? args.folder : toolId === COPY_LINES_TOOL ? args.to_path : args.path;
		const own = ctx;
		ctx = this.withProjectGrant(ctx, target);
		// write_file and copy_lines need Create or Change (decided below); run_command by its kind (CI-216); the others their own permission
		if (toolId !== WRITE_FILE_TOOL && toolId !== COPY_LINES_TOOL && toolId !== RUN_COMMAND_TOOL && !def.permissions.some(p => ctx.permissions.includes(p)) && !(READING_TOOLS.includes(toolId) && await this.isOwn(target, ctx))) {
			return this.withChangeAsk(refusePermission(ctx, def.permissions[0], `Not run: ${ctx.who} may not use ${toolId} (it needs "${def.permissions.map(p => permissionById(p)?.label ?? p).join('" or "')}").`), ctx, target);
		}
		try {
			let result: ICodingToolRun;
			switch (toolId) {
				case LIST_FILES_TOOL: result = await this.listFiles(args, ctx, token); break;
				case READ_FILE_TOOL: result = await this.readFile(args, ctx); break;
				case LOOK_AT_IMAGE_TOOL: result = await this.lookAtImage(args, ctx); break;
				case SEARCH_FILES_TOOL: result = await this.searchFiles(args, ctx, token); break;
				case WRITE_FILE_TOOL: result = this.withChangeAsk(await this.writeFile(args, ctx), ctx, target); break;
				case EDIT_FILE_TOOL: result = await this.editFile(args, ctx); break;
				case COPY_LINES_TOOL: result = await this.copyLines(args, own); break;
				case DELETE_FILE_TOOL: result = await this.deleteFile(args, ctx); break;
				case RUN_COMMAND_TOOL: result = await this.runCommand(args, ctx, token); break;
				default: return fail(`${toolId} is not a file or command tool.`);
			}
			// CI-217: a listing / search that left protected items out shows the 10 s card first (they only read)
			if (result.leftOut) {
				// (CI-253: closed files are not offered for "Allow access…")
				const { leftOut, ...rest } = result;
				const shown = leftOut.filter(e => e !== CLOSED_ENTRY);
				result = shown.length ? { ...rest, leftOut: shown } : rest;
			}
			if ((toolId === LIST_FILES_TOOL || toolId === SEARCH_FILES_TOOL) && result.leftOut?.length && !result.isError && this.waits(ctx)) {
				return this.waitAsk(ctx, result.leftOut, String(args.folder ?? ctx.allowedFolders[0] ?? ''), 'read');
			}
			// secrets that a file or an output shows are masked before any model reads them
			return { ...result, text: maskSecretsInTextForWeb(result.text) };
		} catch (err) {
			return fail(`${toolId} failed. Original error: ${maskSecretsInTextForWeb(errText(err))}`);
		}
	}

	/** CI-267: the paths the settings of a component name: what it makes there is the run's own. */
	private componentWrites(args: Record<string, unknown>, ctx: ICodingToolContext): IWriteTarget[] {
		const config = args.config && typeof args.config === 'object' ? args.config as Record<string, unknown> : {};
		const cwd = str(config.shellCwd)?.trim() || ctx.allowedFolders[0] || '';
		return Object.values(config).flatMap(v => typeof v === 'string' ? writeTargetsOf(v, v === config.shellScript ? classifyCommand(v, isWindows) : undefined, (base, p) => this.commandPath(base.reduce((d, b) => this.commandPath(d, b), cwd), p), CodingToolsService.knownPath) : []);
	}

	/** CI-216: a Shell component whose script is high risk asks every time (also with "Run commands"). */
	private componentRisk(args: Record<string, unknown>, ctx: ICodingToolContext): ICodingToolRun | undefined {
		const type = String(args.type ?? '').trim().toLowerCase();
		const config = args.config && typeof args.config === 'object' ? args.config as Record<string, unknown> : {};
		const script = typeof config.shellScript === 'string' ? config.shellScript.trim() : '';
		// CI-217: "Run commands" ticked on an AI Agent card is consent for every command
		if (type !== 'shell' || !script || ctx.approvedCommands?.includes(script) || (ctx.commandsConsent && ctx.permissions.includes('commands.run'))) {
			return undefined;
		}
		const kind = classifyCommand(script, isWindows);
		if (kind.kind !== 'high') {
			return undefined;
		}
		const project = this.permissionsService.projectOf(typeof config.shellCwd === 'string' && config.shellCwd ? config.shellCwd : undefined, ctx.allowedFolders) ?? ctx.allowedFolders[0] ?? '';
		if (kind.risks.every(r => this.permissionsService.hasProjectGrant(project, `risk:${r}`))) {
			return undefined;
		}
		return { ...fail(`Not run: this Shell script needs the user's OK (it ${kind.reason}).`), ask: { kind: 'high', project, command: script, risks: kind.risks, reason: kind.reason } };
	}

	/** CI-265: this window's Agent Central for the programs its commands start (an AI Agent card has a run of its own). */
	private readonly centralCommands = generateUuid();
	/** CI-265: commands that were not run because of what they close, by run: told to the agent first, then the user is asked. */
	private readonly killsTold = new Map<string, 'told' | 'asked'>();

	private async componentKills(args: Record<string, unknown>, ctx: ICodingToolContext): Promise<ICodingToolRun | undefined> {
		const config = args.config && typeof args.config === 'object' ? args.config as Record<string, unknown> : {};
		const script = String(args.type ?? '').trim().toLowerCase() === 'shell' && typeof config.shellScript === 'string' ? config.shellScript.trim() : '';
		const cwd = typeof config.shellCwd === 'string' && this.path.isAbsolute(config.shellCwd) ? config.shellCwd : ctx.allowedFolders[0];
		if (!script || !cwd) {
			return undefined;
		}
		// (a component runs its script as it is: closing by name needs anyagent_run_command)
		const r = await this.killCheck(script, cwd, ctx);
		return r.refused ?? (r.byNumber.length ? fail(`Not run: ${r.byNumber[0].text}. Programs are closed by their number only, never by name. Use anyagent_run_command for it: it closes just the ones this run started.`) : undefined);
	}

	/**
	 * CI-265 (ANYAG-1046): what a command closes. By name: AnyAgent closes only the programs of this run, by number
	 * (`byNumber`, done by closeByNumber() right before the rest of the line). `kill <pid>`: of this run: as it is; of
	 * others: the agent is told, sent again the user is asked; AnyAgent itself: never.
	 */
	private async killCheck(command: string, cwd: string, ctx: ICodingToolContext, look?: IProtectedLookup): Promise<{ readonly refused?: ICodingToolRun; readonly byNumber: readonly IKillByNumber[] }> {
		const platform: KillPlatform = isWindows ? 'windows' : isLinux ? 'linux' : 'mac';
		const kills = killsOf(command, platform);
		const approved = !!ctx.approvedCommands?.includes(command);
		if (!approved && !ctx.permissions.includes('files.read') && !ctx.permissions.includes('commands.run')) {
			return { byNumber: [] }; // (without a permission it is not run anyway; after "Allow once" it comes here again)
		}
		const inScript = await this.scriptThatCloses(command, cwd, platform);
		if (inScript) {
			return { byNumber: [], refused: fail(`Not run: ${inScript.where} closes programs by their name (${inScript.text}), which can hit programs of the user. Programs are closed by their number only: change the script (for example keep the pid with $! when it starts the program), or do its steps with your own commands.`) };
		}
		if (!kills.length) {
			return { byNumber: [] };
		}
		let programs: readonly IRunningProgram[] | undefined;
		const listed = new Map<string, readonly number[]>();
		try {
			const svc = this.instantiationService.invokeFunction(a => a.get(ILocalGitService));
			for (const { target } of kills) {
				if (target.how === 'lister' && !listed.has(target.script)) {
					// a part of the command that only reads ($(pgrep ...), ps | grep | awk): run now to see the numbers
					const r = await svc.execShell(generateUuid(), { shell: isMacintosh ? 'zsh' : 'bash', platformShell: true, script: target.script, cwd, ...(processEnv['PATH'] ? { env: { PATH: processEnv['PATH'] } } : {}), timeoutMs: 10000, maxOutputBytes: 1024 * 1024, removeSecretEnv: { keep: [] }, ...insideLimit(ctx) });
					if (!r.timedOut && r.exitCode !== -1) {
						listed.set(target.script, [...r.stdout.matchAll(/(?:^|\s)(\d+)(?=\s|$)/g)].map(m => Number(m[1])));
					}
				}
			}
			programs = await svc.runningPrograms(ctx.commandRunId ?? this.centralCommands);
		} catch {
			programs = undefined;
		}
		const verdict = judgeKills(kills, programs, script => listed.get(script));
		if (!verdict.anyagent.length && !verdict.foreign.length && !verdict.refused.length) {
			return { byNumber: verdict.byNumber };
		}
		const label = this.programLabel(look);
		const key = `${ctx.commandRunId ?? this.centralCommands}|${command}`;
		const before = this.killsTold.get(key);
		if (verdict.anyagent.length || verdict.refused.length || !before) {
			this.killsTold.set(key, before ?? 'told');
			return { byNumber: [], refused: fail(notRunBecauseOfKill(verdict, programs ?? [], label)) };
		}
		if (before === 'asked' && approved) {
			return { byNumber: verdict.byNumber };
		}
		this.killsTold.set(key, 'asked');
		const cls = classifyCommand(command, isWindows);
		const reason = `${cls.kind === 'high' ? `${cls.reason}, and it ` : ''}${killReason(verdict.foreign, label)}`;
		const project = this.permissionsService.projectOf(cwd, ctx.allowedFolders) ?? ctx.allowedFolders[0] ?? cwd;
		return { byNumber: [], refused: { ...fail('Not run: this command needs the user\'s OK (it closes programs this run did not start).'), ask: { kind: 'high', project, command, risks: ['programs'], reason, programs: closedPrograms(verdict.foreign, label) } } };
	}

	/** CI-265: closes the programs of this run that a part of the line meant, each by its number; what the result says. */
	private async closeByNumber(svc: ILocalGitService, parts: readonly IKillByNumber[], ctx: ICodingToolContext, look: IProtectedLookup): Promise<string> {
		const closed = new Set<number>();
		for (const part of parts.filter(p => p.own.length)) {
			(await svc.closePrograms(ctx.commandRunId ?? this.centralCommands, part.own.map(p => ({ pid: p.pid, start: p.start })), part.signal)).forEach(pid => closed.add(pid));
		}
		return closedByNumberNote(parts, closed, this.programLabel(look));
	}

	/** The short command line of a program, masked. */
	private programLabel(look: IProtectedLookup | undefined): (p: IRunningProgram) => string {
		return p => {
			const masked = maskSecretsInTextForWeb(p.command);
			const hidden = masked.split(/[\s=:]+/).some(w => w && (isLikelySecretPath(w) || !!commandNamesNeverReadable(w) || (this.path.isAbsolute(w) && !!look?.isProtected(w))));
			return shortProcessLabel({ name: p.name, command: masked }, !hidden);
		};
	}

	/** CI-265: a shell script or package.json script the line runs that closes programs by name. */
	private async scriptThatCloses(command: string, cwd: string, platform: KillPlatform): Promise<{ readonly where: string; readonly text: string } | undefined> {
		for (const ref of scriptsOf(command, isWindows).slice(0, 5)) {
			try {
				const path = ref.npm !== undefined ? this.path.join(cwd, 'package.json') : this.path.resolve(cwd, ref.file ?? '');
				const uri = URI.file(path);
				if ((await this.fileService.stat(uri)).size > 256 * 1024) {
					continue;
				}
				const content = (await this.fileService.readFile(uri)).value.toString();
				const script = ref.npm !== undefined ? JSON.parse(content).scripts?.[ref.npm] : content;
				const text = typeof script === 'string' && (ref.npm !== undefined || /^#!.*\b(?:ba|z|da|k)?sh\b/.test(script) || !script.startsWith('#!') && !script.includes('\0')) ? closesByName(script, platform) : undefined;
				if (text) {
					return { where: ref.npm !== undefined ? `the script "${ref.npm}" of package.json` : `the script ${this.path.basename(path)}`, text: text.length > 80 ? `${text.slice(0, 79)}…` : text };
				}
			} catch { /* no such file, or not one to look into */ }
		}
		return undefined;
	}

	/** CI-217: the protected locations near `folder`, for this one call (dropped with it). */
	private async lookupFor(folder: string, ctx: ICodingToolContext): Promise<IProtectedLookup> {
		const look = await this.permissionsService.lookup(folder, ctx.allowedFolders, this.allowedNow(ctx), ctx.workspaceCode, ctx.ignoreProtectedGrants);
		const closed = ctx.closedPaths;
		if (!closed?.length) {
			return look;
		}
		// CI-253: closed files are left out like protected ones
		const hit = (c: { readonly folder: string }) => ({ entry: CLOSED_ENTRY, path: c.folder });
		const within = (dir: string) => closed.filter(c => c.path.toLowerCase() !== dir.toLowerCase() && closedPathOf(this.path, [{ path: dir }], c.path));
		const lower = (t: string) => isMacintosh || isWindows ? t.toLowerCase() : t;
		return {
			entryCount: look.entryCount + closed.length,
			isProtected: path => look.isProtected(path) ?? closed.filter(c => closedPathOf(this.path, [c], path)).map(hit)[0],
			inside: dir => look.inside(dir) ?? within(dir).map(hit)[0],
			insideAll: dir => [...look.insideAll(dir), ...within(dir).map(hit)],
			hiddenInside: dir => [...new Set([...look.hiddenInside(dir), ...within(dir).map(c => lower(this.rel(dir, c.path)))])],
			hiddenInsideExact: dir => [...new Set([...look.hiddenInsideExact(dir), ...within(dir).map(c => this.rel(dir, c.path))])]
		};
	}

	async mayShowProtected(toolId: string, args: Record<string, unknown>, ctx0: ICodingToolContext): Promise<boolean> {
		const ctx = await this.contextFor(toolId, args, this.protect({ ...ctx0, protectedCheck: undefined, approvedProtected: undefined, ignoreProtectedGrants: true }));
		if (toolId !== RUN_COMMAND_TOOL) {
			for (const path of toolId === COPY_LINES_TOOL ? [args.from_path, args.to_path] : [args.path ?? args.folder]) {
				const g = await this.guard(ctx, path, 'path');
				if (isRun(g) && g.ask?.kind === 'protected') {
					return true;
				}
			}
			return false;
		}
		const command = (str(args.command) ?? '').trim();
		const g = await this.guard(ctx, args.cwd, 'cwd');
		if (isRun(g)) {
			return g.ask?.kind === 'protected';
		}
		const cls = classifyCommand(command, isWindows);
		const checked = await this.checkCommandPaths(command, cls, g.real, ctx);
		if (checked.run) {
			return checked.run.ask?.kind === 'protected';
		}
		// (git diff / show / log name each file they print: the caller sees those names in the output, unless a pipe drops them)
		const named = cls.segments.length === 1 && ['diff', 'show', 'log', 'whatchanged'].includes(cls.segments[0].gitSub ?? '');
		const git = named ? [] : cls.segments.filter(s => s.gitContent);
		if (git.length) {
			// CI-270: git itself says which files the same command shows, not whether the repository holds a protected one
			const repo = checked.repo ?? checked.cwd;
			if (ctx.closedPaths?.some(c => closedPathOf(this.path, [{ path: repo }], c.path))) {
				return true;
			}
			const look = await this.lookupFor(checked.cwd, ctx);
			for (const seg of git) {
				if ((await this.gitLeftOut(seg, checked, look, ctx)).length) {
					return true;
				}
			}
		}
		return (await this.wouldLeaveOut({ ...cls, segments: cls.segments.filter(s => !s.gitContent) }, checked, ctx, false)).length > 0;
	}

	/** CI-217: a protected location anywhere inside a folder; CI-253: or a closed path. */
	private async insideDeep(folder: string, ctx: ICodingToolContext): Promise<IProtectedPathHit | undefined> {
		const hit = await this.permissionsService.protectedInsideDeep(folder, ctx.allowedFolders, this.allowedNow(ctx), ctx.workspaceCode, ctx.ignoreProtectedGrants);
		const closed = hit ? undefined : ctx.closedPaths?.find(c => closedPathOf(this.path, [{ path: folder }], c.path));
		return hit ?? (closed ? { entry: CLOSED_ENTRY, path: closed.folder } : undefined);
	}

	private rel(base: string, p: string): string {
		const r = this.path.relative(base, p);
		return (r || '.').split(this.path.sep).join('/');
	}

	// ----- list_files -----

	private async listFiles(args: Record<string, unknown>, ctx: ICodingToolContext, token: CancellationToken): Promise<ICodingToolRun> {
		const g = await this.guard(ctx, args.folder, 'folder');
		if (isRun(g)) {
			return g;
		}
		const depthRaw = Number(args.depth);
		const givenDepth = Number.isFinite(depthRaw) && depthRaw >= 1 ? Math.min(CODING_LIMITS.listMaxDepth, Math.floor(depthRaw)) : undefined;
		const pattern = str(args.glob)?.trim();
		// CI-289: a name is looked for at any depth ("*.ts" can match only in the folder itself)
		const onlyTop = !!pattern && !pattern.includes('/') && !pattern.includes('**');
		const depth = givenDepth ?? (onlyTop ? 1 : pattern ? Infinity : CODING_LIMITS.listDefaultDepth);
		const includeSkipped = args.include_skipped === true || args.include_skipped === 'true';
		// AI-39: with a large depth a very large folder takes minutes, and nobody waits that long for a list of a few hundred entries
		const until = Date.now() + LIST_WAIT_MS;
		const open = (folder: URI) => raceTimeout(this.fileService.resolve(folder, { resolveMetadata: true }), Math.max(0, until - Date.now()));
		let root: IFileStat | undefined;
		try {
			root = await open(URI.file(g.real));
		} catch (err) {
			return fail(`Could not open the folder "${String(args.folder ?? g.real)}". Original error: ${errText(err)}`);
		}
		if (!root) {
			return fail(`The folder "${String(args.folder ?? g.real)}" could not be opened within ${LIST_WAIT_MS / 1000} seconds: it holds very many files, or its disk does not answer.`);
		}
		if (!root.isDirectory) {
			return fail(`"${String(args.folder)}" is a file, not a folder. Read it with anyagent_read_file.`);
		}
		/** The folders nobody had time to open. */
		const closed: string[] = [];
		/** CI-289: the folders not opened because of the depth. */
		let deeper = 0;
		const entries: string[] = [];
		let more = 0;
		const skipped = new Set<string>();
		// CI-216: protected locations are left out without a word (the listing looks as if they were not there)
		const look = await this.lookupFor(g.real, ctx);
		const hidden = look.hiddenInside(g.real);
		const leftOut = new Set<string>();
		const walk = async (stat: IFileStat, level: number): Promise<void> => {
			const children = [...(stat.children ?? [])].sort((a, b) => (a.isDirectory === b.isDirectory ? a.name.localeCompare(b.name) : a.isDirectory ? -1 : 1));
			for (const child of children) {
				if (token.isCancellationRequested) {
					return;
				}
				const rel = this.rel(g.real, child.resource.fsPath);
				// CI-217: also files protected by name (.env, keys ...) unless allowed
				const hidHit = look.isProtected(child.resource.fsPath);
				if (hidHit || isHiddenRel(rel, hidden)) {
					// CI-234: noted only when it would have been listed (a glob that does not match it leaves nothing out)
					if (hidHit && (!pattern || child.isDirectory || glob.match(pattern, rel))) {
						leftOut.add(hidHit.entry);
					}
					continue;
				}
				if (child.isDirectory) {
					if (!includeSkipped && DEFAULT_SKIPPED_FOLDERS.includes(child.name)) {
						skipped.add(child.name);
						continue;
					}
					if (!pattern) {
						if (entries.length < CODING_LIMITS.listMaxEntries) { entries.push(`${rel}/`); } else { more++; }
					}
					if (pattern && child.isSymbolicLink) {
						continue; // (as ripgrep does: a link can lead out of the folder, or in a circle)
					}
					if (level >= depth) {
						deeper++;
					} else {
						let full: IFileStat | undefined;
						try {
							full = Date.now() < until ? await open(child.resource) : undefined;
							if (!full) {
								closed.push(rel);
							}
						} catch {
							full = undefined;
						}
						if (full) {
							await walk(full, level + 1);
						}
					}
				} else {
					if (pattern && !glob.match(pattern, rel)) {
						continue;
					}
					const size = (child as { size?: number }).size;
					const line = `${rel}${size !== undefined ? ` (${size} bytes)` : ''}`;
					if (entries.length < CODING_LIMITS.listMaxEntries) { entries.push(line); } else { more++; }
				}
			}
		};
		const byName = pattern ? await this.findByName(g.real, pattern, onlyTop ? 1 : givenDepth, includeSkipped, look.hiddenInsideExact(g.real), until, token) : undefined;
		if (byName && pattern) {
			if (!includeSkipped) {
				DEFAULT_SKIPPED_FOLDERS.forEach(f => skipped.add(f));
			}
			// (the files of the folder itself are known: also its links, which ripgrep leaves out)
			const top = (root.children ?? []).filter(c => !c.isDirectory && glob.match(pattern, c.name)).map(c => c.name);
			const shown: string[] = [];
			for (const rel of [...new Set([...top, ...byName.files])].sort(compareListed)) {
				const hit = look.isProtected(this.path.join(g.real, rel));
				if (hit) {
					leftOut.add(hit.entry);
				} else if (isHiddenRel(rel, hidden)) {
					continue;
				} else if (shown.length < CODING_LIMITS.listMaxEntries) {
					shown.push(rel);
				} else {
					more++;
				}
			}
			const stat = (path: string) => raceTimeout(this.fileService.stat(URI.file(path)), Math.max(1000, until - Date.now())).catch(() => undefined);
			entries.push(...await Promise.all(shown.map(async rel => {
				const size = (await stat(this.path.join(g.real, rel)))?.size;
				return `${rel}${size !== undefined ? ` (${size} bytes)` : ''}`;
			})));
			// protected places were not searched: noted when they are there, as in a list
			for (const hit of look.insideAll(g.real)) {
				const rel = this.rel(g.real, hit.path);
				const parts = rel.split('/');
				if (parts.length <= depth && (includeSkipped || !parts.some(p => DEFAULT_SKIPPED_FOLDERS.includes(p)))) {
					const there = await stat(hit.path);
					if (there && (there.isDirectory || glob.match(pattern, rel))) {
						leftOut.add(hit.entry);
					}
				}
			}
		} else {
			await walk(root, 1);
		}
		const mayExist = 'A file that is not listed here may still exist.';
		const notAll = byName?.stopped === 'time' ? `The search was stopped after ${LIST_WAIT_MS / 1000} seconds, before it was finished. ${mayExist} Search in a subfolder, or give a depth.`
			: byName?.stopped === 'limit' ? `The search was stopped at ${CODING_LIMITS.searchMaxFiles} files. ${mayExist} Use a narrower glob or a subfolder.`
				: closed.length ? `The list was stopped after ${LIST_WAIT_MS / 1000} seconds. ${closed.length} folder${closed.length === 1 ? ' was' : 's were'} not opened, so what is in there is missing here: ${closed.slice(0, 10).join(', ')}${closed.length > 10 ? ', ...' : ''}. ${pattern ? `${mayExist} ` : ''}List one of them, or use a smaller depth.` : undefined;
		const notDeeper = pattern ? (givenDepth && !onlyTop ? `Searched only ${depth} level${depth === 1 ? '' : 's'} down: a file may be deeper. Leave depth out to search them all.` : undefined)
			: deeper ? `${deeper} folder${deeper === 1 ? ' was' : 's were'} not opened (depth ${depth}). Use a larger depth, list one of them, or find a file by its name with glob.` : undefined;
		const note = more > 0 ? (pattern ? `${notAll ? 'At least ' : ''}${more} more matching files not shown. Use a narrower glob or a subfolder.` : `${notAll ? 'At least ' : ''}${more} more entries not shown. List a subfolder, use a glob, or a smaller depth.`)
			: pattern && !entries.length && !notAll ? (onlyTop ? `No matching file in the folder itself. To search the folders below too, use the glob "**/${pattern}".` : 'No matching file found. Links to other folders are not followed.') : undefined;
		const listed = ok({
			folder: g.real,
			entries,
			...(notAll ? { not_all: notAll } : {}),
			...(notDeeper ? { not_deeper: notDeeper } : {}),
			...(note ? { note } : {}),
			...(skipped.size > 0 ? { skipped_folders: `Not listed: ${[...skipped].join(', ')} (set include_skipped to true to list them).` } : {})
		});
		return leftOut.size ? { ...listed, leftOut: [...leftOut] } : listed;
	}

	/**
	 * CI-289: the files (relative to the folder) whose path matches the glob, found by ripgrep: also hidden ones and ones git
	 * ignores. undefined: there is no search service, or it failed.
	 */
	private async findByName(folder: string, pattern: string, depth: number | undefined, includeSkipped: boolean, hidden: readonly string[], until: number, token: CancellationToken): Promise<{ readonly files: readonly string[]; readonly stopped?: 'time' | 'limit' } | undefined> {
		const exclude: glob.IExpression = {};
		// (what is in these folders: a file can have such a name, like .git in a worktree)
		(includeSkipped ? [] : DEFAULT_SKIPPED_FOLDERS).forEach(f => exclude[`**/${f}/**`] = true);
		// (a name with glob characters is not excluded here: the caller leaves out what is in it)
		hidden.filter(h => !/[*?{}[\]]/.test(h)).forEach(h => exclude[h] = true);
		if (depth) {
			exclude[Array(depth + 1).fill('*').join('/')] = true;
		}
		// (for ripgrep "?" and "[...]" are one byte, here one character: it gets the wider pattern, and the exact one decides below)
		const one = '(?:\\[[^\\]]*\\]|\\?)';
		const wider = pattern.replace(new RegExp(`\\**${one}(?:${one}|\\*)*`, 'g'), '*');
		const source = new CancellationTokenSource(token);
		try {
			const search = this.instantiationService.invokeFunction(a => a.get(ISearchService));
			const complete = await raceTimeout(search.fileSearch({
				type: QueryType.File,
				folderQueries: [{ folder: URI.file(folder), disregardIgnoreFiles: true, ignoreSymlinks: true }],
				includePattern: { [wider]: true },
				excludePattern: exclude,
				maxResults: CODING_LIMITS.searchMaxFiles
			}, source.token), Math.max(0, until - Date.now()), () => source.cancel());
			return complete ? { files: complete.results.map(r => this.rel(folder, r.resource.fsPath)).filter(f => glob.match(pattern, f)), ...(complete.limitHit ? { stopped: 'limit' } : {}) } : { files: [], stopped: 'time' };
		} catch {
			return undefined;
		} finally {
			source.dispose();
		}
	}

	// ----- read_file -----

	private async readText(path: string): Promise<{ text: string; bytes: VSBuffer } | { error: string; binary?: boolean }> {
		const uri = URI.file(path);
		const stat = await this.fileService.resolve(uri, { resolveMetadata: true });
		if (stat.isDirectory) {
			return { error: 'It is a folder, not a file. List it with anyagent_list_files.' };
		}
		if (stat.size > CODING_LIMITS.readHardMaxBytes) {
			return { error: `The file is too large to read (${stat.size} bytes; at most ${CODING_LIMITS.readHardMaxBytes}). Search it with anyagent_search_files or run a command (e.g. head / tail).` };
		}
		return this.textIn((await this.fileService.readFile(uri)).value);
	}

	private textIn(bytes: VSBuffer): { text: string; bytes: VSBuffer } | { error: string; binary: boolean } {
		if (looksBinary(bytes.buffer) || pictureTypeOf(bytes.buffer)) {
			return { error: pictureTypeOf(bytes.buffer) ? `It is a picture, not text. To see it, call ${LOOK_AT_IMAGE_TOOL} with this path.` : `It is a binary file (${bytes.byteLength} bytes), not text, so it cannot be read as lines.`, binary: true };
		}
		return { text: bytes.toString(), bytes };
	}

	private async readFile(args: Record<string, unknown>, ctx: ICodingToolContext): Promise<ICodingToolRun> {
		const g = await this.guard(ctx, args.path, 'path');
		if (isRun(g)) {
			return g;
		}
		const { given } = ctx;
		// (what a test wrote there is not what is in the file now)
		const known = given ? undefined : this.knownFilesOf(ctx);
		if (!given && !(await this.fileService.exists(URI.file(g.real)))) {
			known?.gone(g.real);
			return fail(`The file "${String(args.path)}" does not exist.`);
		}
		const r = given ? this.textIn(given) : await this.readText(g.real);
		if (isError(r)) {
			// (it cannot learn more about this file)
			const now = known && await this.fileNow(g.real).catch(() => undefined);
			if (now?.huge) {
				known!.read(g.real, now, { from: 1, to: 1, total: 1 });
			}
			return fail(`Not read: "${String(args.path)}": ${r.error}`);
		}
		const seen = async (lines: ILinesRead) => known?.read(g.real, { stamp: await hashAsync(r.bytes), empty: false, huge: r.bytes.byteLength > MAX_DIFF_SOURCE_BYTES }, lines);
		if (args.whole_text === true) {
			// ANYAG-0882: a {"from_file": ...} value of another tool: the whole text, verbatim (the same read rules)
			return ok({ path: g.real, text: r.text });
		}
		const mapOn = projectMapEnabled();
		const symbol = mapOn ? str(args.symbol)?.trim() : undefined;
		if (symbol) {
			// CI-192: one whole function / class / method by name
			const outline = outlineOf(g.real, r.text);
			const found = symbolsNamed(outline, symbol);
			if (found.length === 0) {
				return fail(`Not read: no function, class or method named "${symbol}" is in the outline of "${String(args.path)}". Pick a name from "outline", or read by start_line / end_line.`, { outline: formatOutline(outline).slice(0, 200).join('\n') || '(this file has no outline)' });
			}
			const s = found[0];
			const part = numberedLines(r.text, s[2], s[3]);
			await seen(part);
			return ok({
				path: g.real, symbol: `${s[1]} ${s[5] && s[1] !== 'impl' ? `${s[5]}.` : ''}${s[0]}`, lines: `${part.from}-${part.to} of ${part.total}`, content: part.text,
				...(part.note ? { note: part.note } : {}),
				...(found.length > 1 ? { other_matches: found.slice(1, 10).map(o => `${o[1]} ${o[5] ? `${o[5]}.` : ''}${o[0]} ${o[2]}-${o[3]}`) } : {})
			});
		}
		const n = numberedLines(r.text, args.start_line as number | undefined, args.end_line as number | undefined);
		if (mapOn && args.start_line === undefined && args.end_line === undefined && n.note && n.to < n.total) {
			// CI-192: a large file read without a range: its outline comes with the first part, so the next read is exact
			const lines = formatOutline(outlineOf(g.real, r.text));
			if (lines.length > 0) {
				// the outline and a shorter first part together stay below the tool result cap (so the model gets all of both)
				const shown: string[] = [];
				let outlineChars = 0;
				for (const line of lines) {
					if (shown.length >= BIG_FILE_OUTLINE_LINES || outlineChars + line.length + 1 > BIG_FILE_OUTLINE_CHARS) {
						break;
					}
					shown.push(line);
					outlineChars += line.length + 1;
				}
				const kept: string[] = [];
				let chars = 0;
				let size = 0;
				for (const line of n.text.split('\n')) {
					chars += line.length + 1;
					size += jsonChars(line);
					if (chars > BIG_FILE_FIRST_PART_CHARS || size > BIG_FILE_FIRST_PART_JSON_CHARS) {
						break;
					}
					kept.push(line);
				}
				if (kept.length) { // (else its first line needs the room of the outline)
					const to = n.from + kept.length - 1;
					await seen({ from: n.from, to, total: n.total });
					return ok({
						path: g.real, lines: `${n.from}-${to} of ${n.total}`,
						outline: `${shown.join('\n')}${lines.length > shown.length ? `\n(${lines.length - shown.length} more: ${FILE_OUTLINE_TOOL} lists all)` : ''}`,
						note: `Showing lines ${n.from}-${to} of ${n.total}. Read the rest with start_line ${to + 1}. The file is large: "outline" lists what it holds (kind name first-last line). Read a whole function or class with symbol: "<name>", or a part with start_line / end_line, instead of going through it page by page.`,
						content: kept.join('\n')
					});
				}
			}
		}
		await seen(n);
		return ok({ path: g.real, lines: `${n.from}-${n.to} of ${n.total}`, content: n.text, ...(n.note ? { note: n.note } : {}) });
	}

	// ----- look_at_image -----

	/** AI-35: the picture goes to the model beside the text of the result (ICodingToolRun.images). */
	private async lookAtImage(args: Record<string, unknown>, ctx: ICodingToolContext): Promise<ICodingToolRun> {
		const g = await this.guard(ctx, args.path, 'path');
		if (isRun(g)) {
			return g;
		}
		const file = `"${String(args.path)}"`;
		const uri = URI.file(g.real);
		let [value, changed] = [ctx.given, Date.now()];
		if (!value) {
			if (!(await this.fileService.exists(uri))) {
				return fail(`The file ${file} does not exist.`);
			}
			const stat = await this.fileService.resolve(uri, { resolveMetadata: true });
			if (stat.isDirectory) {
				return fail(`${file} is a folder, not a picture. List it with ${LIST_FILES_TOOL}.`);
			}
			if (stat.size > PICTURE_MAX_BYTES) {
				return fail(`${file} is too large to look at (${stat.size} bytes; at most ${PICTURE_MAX_BYTES}). Make a smaller copy with a command and look at that.`);
			}
			[value, changed] = [(await this.fileService.readFile(uri)).value, stat.mtime];
		}
		const type = pictureTypeOf(value.buffer);
		if (!type) {
			return fail(`${file} is not a picture that can be shown (png, jpg, gif, webp). ${looksBinary(value.buffer) ? 'Make a PNG of it with a command and look at that.' : `It is text: read it with ${READ_FILE_TOOL}.`}`);
		}
		const picture = await openPicture(String(args.path), type, encodeBase64(value));
		if (!picture.width) {
			return fail(`${file} is damaged: it cannot be drawn as a picture.`);
		}
		const area = pictureArea(args.area, picture);
		if (typeof area === 'string') {
			return fail(`Not shown: ${area}`);
		}
		const sent = picture.forModel({ maxSide: PICTURE_MAX_SIDE, maxBase64: CODING_LIMITS.pictureMaxBase64, area, readable: true });
		if (!sent) {
			return fail(`${file} is too large to be shown. Look at a part of it with "area".`);
		}
		const smaller = !area && sent.width < picture.width ? ` It is shown at ${Math.round(100 * sent.width / picture.width)} % of its size: for small text look at a part of it with "area".` : '';
		return {
			...ok({ path: String(args.path), size: `${picture.width} x ${picture.height}`, changed: new Date(changed).toISOString(), ...(area ? { area } : {}), note: `The picture follows.${smaller}` }),
			images: [{ ...sent.image, path: g.real, name: area ? `${String(args.path)} (the part ${area.width} x ${area.height} at ${area.x},${area.y})` : String(args.path) }]
		};
	}

	// ----- search_files -----

	private async searchFiles(args: Record<string, unknown>, ctx: ICodingToolContext, token: CancellationToken): Promise<ICodingToolRun> {
		const query = str(args.query) ?? '';
		if (!query) {
			return fail('No query was given.');
		}
		const g = await this.guard(ctx, args.folder, 'folder');
		if (isRun(g)) {
			return g;
		}
		const isRegex = args.is_regex === true || args.is_regex === 'true';
		const caseSensitive = args.case_sensitive === true || args.case_sensitive === 'true';
		const asRegExp = (pattern: string) => new RegExp(pattern, caseSensitive ? '' : 'i');
		if (isRegex) {
			try {
				asRegExp(query);
			} catch (err) {
				return fail(`The regular expression is not valid. Original error: ${errText(err)}`);
			}
		}
		// AI-56: what is given as the folder may be one file: then that file is searched
		let file: string | undefined;
		try {
			file = (await this.fileService.stat(URI.file(g.real))).isFile ? g.real : undefined;
		} catch (err) {
			if (toFileOperationResult(err) === FileOperationResult.FILE_NOT_FOUND) {
				return fail(`The folder "${String(args.folder ?? g.real)}" does not exist.`);
			}
		}
		const root = file ? this.path.dirname(file) : g.real;
		const given = file ? undefined : str(args.glob)?.trim() || undefined;
		const pattern = given && globMeantBy(given);
		const patterns = file ? globsOfName(this.path.basename(file)) : pattern ? [pattern] : [];
		const isMultiline = goesOverLines(query, isRegex);
		let isLimited = false;
		let matches: string[] = [];
		let total = 0;
		let engine = 'ripgrep';
		// CI-216: matches in protected locations are left out without a word
		const look = await this.lookupFor(root, ctx);
		const hidden = look.hiddenInside(root);
		// CI-217 / CI-234: what the excludes really leave out: protected files whose text matches (filled below)
		const leftOut = new Set<string>();
		let isUnseen = false;
		const push = (path: string, line: number, text: string) => {
			if (file && path.normalize().toLowerCase() !== file.normalize().toLowerCase()) {
				return;
			}
			const hit = look.isProtected(path);
			if (hit || isHiddenRel(this.rel(root, path), hidden)) {
				if (hit) {
					leftOut.add(hit.entry);
				}
				isUnseen = true;
				return;
			}
			total++;
			if (matches.length < CODING_LIMITS.searchMaxMatches) {
				const t = text.replace(/\r?\n$/, '');
				matches.push(`${this.rel(root, path)}:${line}: ${t.length > CODING_LIMITS.searchLineChars ? `${t.slice(0, CODING_LIMITS.searchLineChars)}...` : t}`);
			}
		};
		const searchFor = async (text: string, isRegExp: boolean, isGuess = false): Promise<RegExp | undefined> => {
			const rx = asRegExp(isRegExp ? text : escapeRegExpCharacters(text));
			[matches, total, isLimited, isUnseen] = [[], 0, false, false];
			try {
				const search = this.instantiationService.invokeFunction(a => a.get(ISearchService));
				const exclude: glob.IExpression = {};
				if (file) {
					// (not what is in the folders beside it: that may be a whole disk)
					exclude['*/**'] = true;
				} else {
					DEFAULT_SKIPPED_FOLDERS.forEach(f => exclude[`**/${f}`] = true);
				}
				// (ripgrep tells large letters from small ones, also where the disk does not)
				[...hidden, ...look.hiddenInsideExact(root)].map(escapeGlobPattern).forEach(h => { exclude[h] = true; exclude[`${h}/**`] = true; });
				// CI-217: files protected by name, unless allowed in this project
				builtInNameGlobs(this.permissionsService.ungrantedBuiltIns(this.permissionsService.projectOf(root, ctx.allowedFolders), ctx.approvedProtected, ctx.workspaceCode)).forEach(x => exclude[x] = true);
				const complete = await search.textSearch({
					type: QueryType.Text,
					contentPattern: { pattern: text, isRegExp, isCaseSensitive: caseSensitive, isMultiline },
					// (a link can lead out of the folder, to a place that this run may not read)
					folderQueries: [{ folder: URI.file(root), ignoreSymlinks: true, ...(file ? { disregardIgnoreFiles: true, disregardParentIgnoreFiles: true, disregardGlobalIgnoreFiles: true, ignoreGlobCase: true } : { disregardIgnoreFiles: false }) }],
					excludePattern: exclude,
					...(patterns.length ? { includePattern: Object.fromEntries(patterns.map(p => [p, true])) } : {}),
					maxResults: CODING_LIMITS.searchMaxMatches * 4,
					previewOptions: { matchLines: 1, charsPerLine: CODING_LIMITS.searchLineChars + 40 }
				}, token);
				for (const fm of complete.results) {
					for (const r of fm.results ?? []) {
						if (resultIsMatch(r)) {
							matchesIn(r).forEach(m => push(fm.resource.fsPath, m.line, m.text));
						}
					}
				}
				// (that there is more is not said when it may be in a protected location)
				isLimited = !!complete.limitHit && !isUnseen;
				return rx;
			} catch {
				[matches, total] = [[], 0];
				if (isGuess && engine === 'ripgrep') {
					// (ripgrep reads "App\Models" as no pattern: then it was meant as a text)
					return undefined;
				}
			}
			// no search service (or it failed): read the files one by one
			engine = 'file walk';
			let files = 0;
			const inFile = async (resource: URI) => {
				try {
					const c = await this.fileService.readFile(resource);
					if (looksBinary(c.value.buffer)) {
						return;
					}
					const all = c.value.toString().replace(/\r\n/g, '\n');
					if (isMultiline) {
						matchesOver(all, new RegExp(rx.source, `${rx.flags}gm`)).forEach(m => push(resource.fsPath, m.line, m.text));
						return;
					}
					all.split('\n').forEach((l, i) => { if (rx.test(l)) { push(resource.fsPath, i + 1, l); } });
				} catch {
					// unreadable: skipped
				}
			};
			const walk = async (dir: URI): Promise<void> => {
				let stat: IFileStat;
				try {
					stat = await this.fileService.resolve(dir, { resolveMetadata: true });
				} catch {
					return;
				}
				for (const child of stat.children ?? []) {
					if (token.isCancellationRequested || files > CODING_LIMITS.searchMaxFiles) {
						return;
					}
					if (child.isSymbolicLink) {
						continue;
					}
					if (child.isDirectory) {
						if (!DEFAULT_SKIPPED_FOLDERS.includes(child.name) && !isHiddenRel(this.rel(root, child.resource.fsPath), hidden)) {
							await walk(child.resource);
						}
						continue;
					}
					const rel = this.rel(root, child.resource.fsPath);
					if ((pattern && !glob.match(pattern, rel)) || ((child as { size?: number }).size ?? 0) > 1024 * 1024 || look.isProtected(child.resource.fsPath)) {
						continue;
					}
					files++;
					await inFile(child.resource);
				}
			};
			await (file ? inFile(URI.file(file)) : walk(URI.file(root)));
			return rx;
		};
		let rxAll = (await searchFor(query, isRegex))!;
		// AI-56: "open|close" that is nowhere as it is written was meant as a pattern
		let asPattern = false;
		for (const text of isRegex || total > 0 ? [] : patternsMeantBy(query)) {
			const rx = total === 0 && !token.isCancellationRequested ? await searchFor(text, true, true) : undefined;
			asPattern ||= !!rx;
			rxAll = rx ?? rxAll;
		}
		if (!file) {
			const byName = given && !given.includes('/') ? given : undefined;
			const shape: ICommandShape = { roots: ['.'], deep: true, hidden: true, listsFolders: false, content: rxAll, unsure: !!pattern && !byName, ...(byName ? { name: (n: string) => glob.match(byName, n, { ignoreCase: isMacintosh || isWindows }) } : {}) };
			for (const id of (await this.shapeHits(shape, root, look, ctx)).keys()) {
				leftOut.add(id);
			}
		}
		const isBinary = !!file && total === 0 && await this.fileService.readFile(URI.file(file), { length: 4096 }).then(c => looksBinary(c.value.buffer), () => false);
		const ignored = engine !== 'ripgrep' ? 'Links' : pattern ? 'What git ignores (unless the glob fits its name) and links' : 'What git ignores and links';
		const notes = isBinary ? ['Nothing was searched: this is a binary file, not text.'] : total === 0 && !isLimited
			? [`No matches. Searched for ${isRegex ? 'this regular expression' : asPattern ? 'this text, and for it as a regular expression' : 'this text'} in ${file ? 'this one file' : `the files ${pattern ? `that fit "${pattern}" ` : ''}in this folder and below. ${ignored} are left out`}.`]
			: [
				...(asPattern ? ['This text was not found as it is written. These are the matches for it as a regular expression (is_regex: true).'] : []),
				...(isLimited ? [`The search stopped at its limit${total ? `: at least ${total} lines match, maybe more` : ' before the end'}. Narrow the query, the folder or the glob.`]
					: total > matches.length ? [`${total - matches.length} more matches not shown. Narrow the query, the folder or the glob.`] : [])
			];
		const found = ok({
			folder: root,
			...(file ? { file } : {}),
			matches,
			total_matches: total,
			...(notes.length ? { note: notes.join(' ') } : {}),
			engine
		});
		return leftOut.size ? { ...found, leftOut: [...leftOut] } : found;
	}

	// ----- restore points (CI-259) -----

	/** The parts of the host that need no run. */
	private get pointsHost(): Pick<IRestoreHost, 'files' | 'root' | 'hold'> {
		return {
			files: this.fileService,
			root: URI.joinPath(this.environmentService.userRoamingDataHome, 'anyagent', 'restorePoints'),
			// (all windows see such a lock, and a window that is gone holds none)
			hold: id => new Promise(resolve => {
				const none = () => resolve(() => { });
				const { locks } = mainWindow.navigator;
				locks ? locks.request(`anyagent-restore-points:${id}`, () => new Promise<void>(over => resolve(over))).catch(none) : none();
			})
		};
	}

	endInterruptedTries(tell: (back: IBroughtBack) => void): Promise<void> {
		return endInterruptedTries({
			...this.pointsHost,
			isProtected: async path => !!(await this.permissionsService.lookup(this.path.dirname(path), [], undefined, undefined, true)).isProtected(path),
			shown: path => path,
			// (AnyAgent took the content away itself a moment before it ended, and only a file that is still like that gets it back)
			mayChange: async () => true,
			notCommitted: async () => [],
			makeProgram: async () => false
		}, tell);
	}

	async restorePoints(key: string, id: string | undefined, ctx: () => ICodingToolContext): Promise<RestorePointRun> {
		const p = this.path;
		const git = (cwd: string): GitRead => async args => {
			try {
				return await this.instantiationService.invokeFunction(a => a.get(ILocalGitService)).exec(generateUuid(), args, { cwd, timeoutMs: 5000, maxOutputBytes: 1024 * 1024, ...insideLimit(ctx()) });
			} catch {
				return undefined;
			}
		};
		// (the paths of the files are real paths; the folder may be reached through a link)
		const first = ctx().allowedFolders[0];
		const base = first ? await this.realpath(first) ?? first : '';
		const points = await RestorePointRun.open({
			...this.pointsHost,
			isProtected: async path => !!(await this.permissionsService.lookup(p.dirname(path), ctx().allowedFolders, undefined, undefined, true)).isProtected(path),
			shown: path => {
				const rel = base ? p.relative(base, path) : '';
				return rel && !rel.startsWith('..') && !p.isAbsolute(rel) ? rel : path;
			},
			notCommitted: async paths => {
				const byFolder = new Map<string, string[]>();
				for (const path of paths) {
					let dir = p.dirname(path);
					while (dir !== p.dirname(dir) && !(await this.fileService.exists(URI.file(dir)))) {
						dir = p.dirname(dir);
					}
					byFolder.set(dir, [...(byFolder.get(dir) ?? []), path]);
				}
				const out: string[] = [];
				for (const [dir, list] of byFolder) {
					out.push(...await notCommittedFiles(git(dir), list, (root, rel) => p.join(root, rel)) ?? []);
				}
				return out;
			},
			// (what the user allowed for one call is not in the context of the run)
			mayChange: async path => !isRun(await this.guard(ctx(), path, 'path', 'change')),
			wentBack: files => this.filesWentBack(ctx(), files),
			makeProgram: async path => {
				try {
					const r = await this.instantiationService.invokeFunction(a => a.get(ILocalGitService)).execShell(generateUuid(), { shell: 'sh', script: `chmod +x '${path.replace(/'/g, `'\\''`)}'`, timeoutMs: 5000, ...insideLimit(ctx()) });
					return r.exitCode === 0;
				} catch {
					return false;
				}
			}
		}, key, id);
		// CI-267: Continue of the same card (in this window) goes on with what the run wrote itself
		const before = id ? this.ownWritesOfPoints.get(`${key}|${id}`) : undefined;
		if (before) {
			this.ownWrites.set(CodingToolsService.runKey(ctx()), before);
		}
		this.ownWritesOfPoints.set(`${key}|${points.id}`, this.ownWritesOf(ctx()));
		if (this.ownWritesOfPoints.size > MAX_RUNS_WRITES) {
			this.ownWritesOfPoints.delete(this.ownWritesOfPoints.keys().next().value!);
		}
		return points;
	}

	private async runRestorePoints(args: Record<string, unknown>, ctx: ICodingToolContext): Promise<ICodingToolRun> {
		if (!ctx.restore) {
			return fail(`${RESTORE_POINTS_TOOL} only works inside an AI Agent card run.`);
		}
		const [permission, access] = args.action === 'restore' ? ['files.change', 'change'] as const : ['files.read', 'read'] as const;
		if (args.action !== 'list' && !ctx.permissions.includes(permission)) {
			return this.withChangeAsk(refusePermission(ctx, permission, `Not run: ${ctx.who} may not ${access} files ("${permissionById(permission)?.label ?? permission}" is not allowed).`), ctx, args.path);
		}
		try {
			const r = await ctx.restore.runTool<ICodingToolRun>(args, async path => {
				const g = await this.guard(ctx, path, 'path', access);
				return isRun(g) ? { refused: g } : { real: g.real };
			});
			if (r.data === undefined) {
				return r.refused;
			}
			return { text: maskSecretsInTextForWeb(JSON.stringify(r.data, undefined, 2)), isError: !!r.error, ...(r.files && r.wentBack ? { restored: { files: r.files, line: r.wentBack } } : {}) };
		} catch (err) {
			return fail(`${RESTORE_POINTS_TOOL} failed. Original error: ${maskSecretsInTextForWeb(errText(err))}`);
		}
	}

	// ----- write / edit / delete -----

	/** The text content of a file for the diff (undefined: does not exist; a binary / huge file: a placeholder; a folder: `ofFolder`). */
	private async contentForDiff(path: string, ctx?: ICodingToolContext, ofFolder?: string): Promise<string | undefined> {
		const uri = URI.file(path);
		try {
			const stat = await this.fileService.resolve(uri, { resolveMetadata: true });
			if (stat.isDirectory) {
				return ofFolder;
			}
			if (stat.isSymbolicLink) {
				// (what it leads to is another file)
				return NOT_KNOWN_BEFORE;
			}
			if (stat.size > MAX_DIFF_SOURCE_BYTES) {
				// (another state of a database can have just as many bytes)
				return `${LARGE_FILE_TEXT}, ${stat.size} bytes, of ${new Date(stat.mtime).toISOString()}]`;
			}
			const c = await this.fileService.readFile(uri);
			ctx?.restore?.hold(path, c.value.buffer, stat.executable);
			// (another picture can have just as many bytes)
			return looksBinary(c.value.buffer) ? `[binary file, ${stat.size} bytes, sha1 ${(await hashAsync(c.value)).slice(0, 10)}]` : c.value.toString();
		} catch {
			return undefined;
		}
	}

	/** CI-247: the contents of files the tools may change here (others are left out), by real path. A folder: NO_FILE_TEXT. */
	private async contentsOf(paths: readonly string[], ctx: ICodingToolContext): Promise<Map<string, string | undefined>> {
		const out = new Map<string, string | undefined>();
		for (const path of new Set(paths)) {
			// (rm -rf lib/)
			const g = await this.guard(ctx, path.replace(/(?<=[^\\/:])[\\/]+$/, ''), 'path', 'change', true);
			if (!isRun(g) && !out.has(g.real)) {
				out.set(g.real, await this.contentForDiff(g.real, ctx, NO_FILE_TEXT));
			}
		}
		return out;
	}

	/** CI-258: what the result says about a change that was just written (changeFeedback.ts); a file that likely holds secrets: nothing. */
	private async feedbackOn(path: string, before: string | undefined, after: string, rewrite: boolean, ctx: ICodingToolContext): Promise<Record<string, unknown>> {
		if (isLikelySecretPath(path) || (rewrite && (before === undefined || /^\[(?:large|binary) file, \d+ bytes(?:, (?:sha1|of) [\w:.-]+)?\]$/.test(before)))) {
			return {};
		}
		let syntax: ISyntaxCheckResult | undefined;
		try {
			syntax = syntaxLanguageOf(path) ? await raceTimeout(this.instantiationService.invokeFunction(a => a.get(ISyntaxCheckService)).check({ path, after, ...(before !== undefined ? { before } : {}) }), SYNTAX_CHECK_WAIT_MS) : undefined;
		} catch {
			syntax = undefined; // not available here (or not in time): nothing is said about it
		}
		try {
			return changeFeedback({ path, before, after, rewrite, canRead: ctx.permissions.includes('files.read'), ...(syntax ? { syntax } : {}) });
		} catch {
			return {};
		}
	}

	private async writeFile(args: Record<string, unknown>, ctx: ICodingToolContext): Promise<ICodingToolRun> {
		const g = await this.guard(ctx, args.path, 'path', 'change', true);
		if (isRun(g)) {
			return g;
		}
		if (typeof args.content !== 'string') {
			// CI-249: seen with a real model: the same call again and again without its text
			return fail(args.content === undefined
				? 'Nothing was written: this call has no "content". Send it again with "content" = the whole new text of the file. Is the file long? Write a short first version, then add the rest with anyagent_edit_file.'
				: '"content" must be the whole new text of the file.');
		}
		if (args.content.length > CODING_LIMITS.writeMaxChars) {
			return fail(`The content is too long (${args.content.length} characters; at most ${CODING_LIMITS.writeMaxChars}).`);
		}
		const uri = URI.file(g.real);
		const exists = await this.fileService.exists(uri);
		if (exists && (await this.fileService.resolve(uri)).isDirectory) {
			return fail(`"${String(args.path)}" is a folder.`);
		}
		// (before the user is asked for a permission: the call would come again)
		const readFirst = await this.readFirst(ctx, g.real, String(args.path), args.content);
		if (readFirst) {
			return readFirst;
		}
		const need = writePermissionFor(exists);
		if (!ctx.permissions.includes(need)) {
			return refusePermission(ctx, need, exists
				? `Not run: "${String(args.path)}" exists, and ${ctx.who} may not change files ("Change files" is not allowed).`
				: `Not run: "${String(args.path)}" does not exist, and ${ctx.who} may not create files ("Create files" is not allowed).`);
		}
		// CI-276: after the permission: a yes for the project also answers for its "Read only" folder (one question)
		const closed = await this.guard(ctx, args.path, 'path', 'change');
		if (isRun(closed)) {
			return closed;
		}
		const before = exists ? await this.contentForDiff(g.real, ctx) : undefined;
		if (!exists) {
			ctx.restore?.hold(g.real, undefined);
		}
		await ctx.restore?.aboutToChange(g.real);
		const bytes = VSBuffer.fromString(args.content);
		await this.fileService.writeFile(uri, bytes);
		this.knownFilesOf(ctx)?.wrote(g.real, await hashAsync(bytes));
		const feedback = await this.feedbackOn(g.real, before, args.content, exists, ctx);
		return { ...ok({ path: g.real, action: exists ? 'replaced' : 'created', characters: args.content.length, lines: args.content === '' ? 0 : args.content.split('\n').length, ...feedback }), file: { path: g.real, before, after: args.content } };
	}

	private async editFile(args: Record<string, unknown>, ctx: ICodingToolContext): Promise<ICodingToolRun> {
		const g = await this.guard(ctx, args.path, 'path', 'change');
		if (isRun(g)) {
			return g;
		}
		const uri = URI.file(g.real);
		if (!(await this.fileService.exists(uri))) {
			return fail(`The file "${String(args.path)}" does not exist. Create it with anyagent_write_file.`);
		}
		const r = await this.readText(g.real);
		if (isError(r)) {
			return fail(`Not changed: "${String(args.path)}": ${r.error}`);
		}
		if (typeof args.old_text !== 'string' || typeof args.new_text !== 'string') {
			return fail('"old_text" and "new_text" must be text.');
		}
		const edit = applyExactEdit(r.text, args.old_text, args.new_text, args.replace_all === true || args.replace_all === 'true');
		if (isError(edit)) {
			return fail(`Not changed: ${edit.error}`, { matches: edit.matches });
		}
		if (ctx.restore) {
			await this.contentForDiff(g.real, ctx);
			await ctx.restore.aboutToChange(g.real);
		}
		const bytes = VSBuffer.fromString(edit.content);
		await this.fileService.writeFile(uri, bytes);
		const same = commonPrefixLength(r.text, edit.content);
		this.knownFilesOf(ctx)?.edited(g.real, await hashAsync(r.bytes), await hashAsync(bytes), r.text.slice(0, same).split('\n').length - 1, numberedLines(edit.content).total, r.text.split('\n').length !== edit.content.split('\n').length);
		const inexact = edit.notExact && { not_exact: edit.notExact.lines && ctx.permissions.includes('files.read') && !isLikelySecretPath(g.real) ? `${edit.notExact.note} ${edit.notExact.lines}` : edit.notExact.note };
		return { ...ok({ path: g.real, replaced: edit.replaced, ...inexact, ...await this.feedbackOn(g.real, r.text, edit.content, false, ctx) }), file: { path: g.real, before: r.text, after: edit.content } };
	}

	/** CI-297: whole lines copied or moved by their numbers (common/copyLines.ts). `base`: without the grant of a project, for the two files may be in two projects. */
	private async copyLines(args: Record<string, unknown>, base: ICodingToolContext): Promise<ICodingToolRun> {
		const move = isTrue(args.move);
		const numbers = ['from_line', 'to_line', 'after_line', 'replace_from', 'replace_to'].map(k => args[k] === undefined || args[k] === null || args[k] === '' ? undefined : Number(args[k]));
		const [from, to, after, replaceFrom, replaceTo] = numbers;
		if (from === undefined || to === undefined || numbers.some(n => n !== undefined && !Number.isInteger(n))) {
			return fail('Not run: "from_line" and "to_line" must be the numbers of the first and the last line to copy, and every other line a whole number.');
		}
		if ((replaceFrom === undefined) !== (replaceTo === undefined) || after !== undefined && replaceFrom !== undefined) {
			return fail('Not run: say where the lines go with "after_line" alone, or with "replace_from" and "replace_to" together.');
		}
		const [fromName, toName] = [String(args.from_path), String(args.to_path)];
		const intoCtx = this.withProjectGrant(base, args.to_path);
		const sourceCtx = this.withProjectGrant(base, args.from_path);
		const mayRead = base.permissions.includes('files.read');

		// ----- every check, before anything is written
		const into = await this.guard(intoCtx, args.to_path, 'path', 'change', true);
		if (isRun(into)) {
			return into;
		}
		const intoUri = URI.file(into.real);
		const exists = await this.fileService.exists(intoUri);
		const need = writePermissionFor(exists);
		if (!intoCtx.permissions.includes(need)) {
			return this.withChangeAsk(refusePermission(intoCtx, need, `Not run: "${toName}" ${exists ? `exists, and ${base.who} may not change files ("Change files" is not allowed).` : `does not exist, and ${base.who} may not create files ("Create files" is not allowed).`}`), intoCtx, args.to_path);
		}
		if (move && !sourceCtx.permissions.includes('files.change')) {
			return this.withChangeAsk(refusePermission(sourceCtx, 'files.change', `Not run: ${base.who} may not take lines out of "${fromName}" ("Change files" is not allowed). Without "move" they are only copied.`), sourceCtx, args.from_path);
		}
		const intoClosed = await this.guard(intoCtx, args.to_path, 'path', 'change');
		if (isRun(intoClosed)) {
			return intoClosed;
		}
		// (a copy may come from where the run may only read)
		const out = move ? await this.guard(sourceCtx, args.from_path, 'path', 'change') : await this.guard(mayRead ? await this.withReadFolders(this.withOwnWrites(sourceCtx)) : this.withOwnWrites(sourceCtx), args.from_path, 'path');
		if (isRun(out)) {
			return out;
		}
		if (!(await this.fileService.exists(URI.file(out.real)))) {
			return fail(`Not run: the file "${fromName}" does not exist.`);
		}
		const same = out.real === into.real;
		const source = await this.wholeText(out.real);
		if (isError(source)) {
			return fail(`Not run: "${fromName}": ${source.error}`);
		}
		const target = same ? source : exists ? await this.wholeText(into.real) : undefined;
		if (target && isError(target)) {
			return fail(`Not run: "${toName}": ${target.error}`);
		}
		if (after === undefined && replaceFrom === undefined && target?.text) {
			return fail(`Not run: "${toName}" exists. Say where the lines go: "after_line" (0: at the start), or "replace_from" and "replace_to".`);
		}
		const place: LinePlace = replaceFrom !== undefined ? { from: replaceFrom, to: replaceTo! } : { after: target?.text ? after ?? 0 : 0 };
		if (!target?.text && (after || replaceFrom !== undefined)) {
			return fail(`Not run: "${toName}" ${target ? 'is empty' : 'does not exist'}, so it has no such line. Leave out "after_line", "replace_from" and "replace_to".`);
		}
		const edit = copyLines({ source: source.text, from, to, target: target?.text, same, place, move, mask: text => maskSecretsInTextForWeb(text) });
		if (isError(edit)) {
			return fail(`Not run: ${edit.error}`);
		}
		const known = this.knownFilesOf(base);
		const named = [
			{ real: out.real, name: fromName, bytes: source.bytes, text: source.text, from, to },
			...(target && (place.from !== undefined || place.after > 0) ? [{ real: into.real, name: toName, bytes: target.bytes, text: target.text, from: place.from ?? place.after, to: place.from !== undefined ? place.to : place.after }] : [])
		];
		const notSeen: typeof named = [];
		for (const n of named) {
			if (!known?.knowsLines(n.real, await hashAsync(n.bytes), n.from, n.to)) {
				notSeen.push(n);
			}
		}
		if (notSeen.length) {
			return this.showLinesFirst(notSeen, known, mayRead);
		}
		const readFirst = target ? undefined : await this.readFirst(base, into.real, toName, edit.target);
		if (readFirst) {
			return readFirst;
		}

		// ----- the restore point, then the new place, then the old one
		const changes = [
			{ name: toName, path: into.real, before: target?.bytes, after: VSBuffer.fromString(edit.target) },
			...(edit.source !== undefined ? [{ name: fromName, path: out.real, before: source.bytes, after: VSBuffer.fromString(edit.source) }] : [])
		];
		for (const c of base.restore ? changes : []) {
			if (c.before) {
				await this.contentForDiff(c.path, base);
			} else {
				base.restore!.hold(c.path, undefined);
			}
		}
		for (const c of changes) {
			await base.restore?.aboutToChange(c.path);
		}
		const problem = await this.writeAll(changes);
		if (problem) {
			const left = problem.left.map((f): IFileBeforeAfter => ({ path: f.path, before: f.before?.toString(), after: f.now?.toString() }));
			return { ...fail(problem.error), ...(left.length ? { file: left[0] } : {}), ...(left.length > 1 ? { movedFrom: left[1] } : {}) };
		}
		const files: IFileBeforeAfter[] = [{ path: into.real, before: target?.text, after: edit.target }, ...(edit.source !== undefined ? [{ path: out.real, before: source.text, after: edit.source }] : [])];
		for (const [i, c] of changes.entries()) {
			const [before, now] = [files[i].before, files[i].after!];
			if (before === undefined) {
				known?.wrote(c.path, await hashAsync(c.after));
			} else {
				const count = (text: string) => text.split('\n').length;
				known?.edited(c.path, await hashAsync(c.before!), await hashAsync(c.after), count(before.slice(0, commonPrefixLength(before, now))) - 1, numberedLines(now).total, move || count(before) !== count(now));
			}
		}
		return {
			...ok({
				path: into.real, action: `${move ? 'moved' : 'copied'} ${to - from + 1} line${to === from ? '' : 's'}`, lines: `${edit.at}-${edit.at + to - from}`,
				...(edit.masked ? { note: 'Secret-looking values (keys, tokens, passwords) in these lines were pasted as •••• (an AI never copies secrets).' } : {}),
				...await this.feedbackOn(into.real, target?.text, edit.target, false, base),
				...(files[1] ? { taken_out_of: { path: out.real, ...await this.feedbackOn(out.real, source.text, files[1].after!, false, base) } } : {})
			}),
			file: files[0], ...(files[1] ? { movedFrom: files[1] } : {})
		};
	}

	/** The text of a file that is written again from it: refused when it would not be the same bytes. */
	private async wholeText(path: string): Promise<{ readonly text: string; readonly bytes: VSBuffer } | { readonly error: string }> {
		const r = await this.readText(path);
		if (isError(r)) {
			return r;
		}
		// (the mark at the start of some files is lost where the text is read)
		const mark = r.bytes.byteLength > 2 && r.bytes.readUInt8(0) === 0xEF && r.bytes.readUInt8(1) === 0xBB && r.bytes.readUInt8(2) === 0xBF && !startsWithUTF8BOM(r.text) ? UTF8_BOM_CHARACTER : '';
		const text = mark + r.text;
		return VSBuffer.fromString(text).equals(r.bytes) ? { text, bytes: r.bytes } : { error: 'It is not UTF-8 text, so some of its characters would be lost.' };
	}

	/** Its numbers may be those of before a change: it sees what stands there now, and decides again. */
	private async showLinesFirst(places: readonly { readonly real: string; readonly name: string; readonly bytes: VSBuffer; readonly text: string; readonly from: number; readonly to: number }[], known: KnownFiles | undefined, mayRead: boolean): Promise<ICodingToolRun> {
		const now: Record<string, string>[] = [];
		let size = 0;
		for (const p of places) {
			const part = known && mayRead && !isLikelySecretPath(p.real) ? numberedLines(p.text, Math.max(1, p.from - 3), p.to + 3) : undefined;
			size += part ? jsonChars(part.text) : 0;
			// (together not more than the AI gets of one result)
			if (part && part.to >= Math.min(p.to, part.total) && size <= CODING_LIMITS.readMaxJsonChars) {
				known!.read(p.real, { stamp: await hashAsync(p.bytes), empty: false, huge: p.bytes.byteLength > MAX_DIFF_SOURCE_BYTES }, part);
				now.push({ path: p.name, lines: `${part.from}-${part.to} of ${part.total}`, content: part.text });
			}
		}
		const lines = places.map(p => `lines ${p.from} to ${p.to} of "${p.name}"`).join(' and ');
		const next = !mayRead ? 'You may not read files, so their line numbers are not known.'
			: now.length === places.length ? 'They stand in "now". Send the call again with the numbers that are right.' : `Read them with ${READ_FILE_TOOL} first${now.length ? ' (what fits here stands in "now")' : ''}.`;
		return { ...fail(`Nothing was changed: you have not seen ${lines} with the numbers they have now (a change moved them, or you did not read them). ${next}`, now.length ? { now } : {}), notRun: { by: 'read_first' } };
	}

	/**
	 * CI-297: writes these files one after the other, each only when it is still as it was, and reads it back. When one
	 * fails, all are put back, the last one first: a file keeps the new lines as long as the old place does not have them.
	 * `left`: the files that are not as before.
	 */
	private async writeAll(changes: readonly { readonly name: string; readonly path: string; readonly before: VSBuffer | undefined; readonly after: VSBuffer }[]): Promise<{ readonly error: string; readonly left: readonly { readonly path: string; readonly before?: VSBuffer; readonly now?: VSBuffer }[] } | undefined> {
		const read = async (path: string) => await this.fileService.exists(URI.file(path)) ? (await this.fileService.readFile(URI.file(path))).value : undefined;
		const isSame = (a: VSBuffer | undefined, b: VSBuffer | undefined) => a && b ? a.equals(b) : a === b;
		const begun: { readonly change: typeof changes[number]; written: boolean }[] = [];
		let why: string;
		const UNKNOWN = 'unknown';
		const look = (path: string) => read(path).catch(() => UNKNOWN as typeof UNKNOWN);
		const isAsBefore = async (change: typeof changes[number]) => {
			if (!isSame(await read(change.path), change.before)) {
				throw new Error(`"${change.name}" was changed by somebody else at the same time`);
			}
		};
		try {
			for (const change of changes) {
				await isAsBefore(change);
			}
			for (const change of changes) {
				await isAsBefore(change);
				const step = { change, written: false };
				begun.push(step);
				await this.fileService.writeFile(URI.file(change.path), change.after);
				step.written = true;
				if (!isSame(await read(change.path), change.after)) {
					throw new Error(`"${change.name}" does not hold what was written to it`);
				}
			}
			return undefined;
		} catch (err) {
			why = errText(err);
		}
		const left: { path: string; before?: VSBuffer; now?: VSBuffer }[] = [];
		const said: string[] = [];
		for (const { change: c, written } of begun.reverse()) {
			let now = await look(c.path);
			if (now !== UNKNOWN && isSame(now, c.before)) {
				continue;
			}
			// (a beginning of the new text is a write that was cut off)
			const isOurs = !written || !!now && now !== UNKNOWN && now.equals(c.after.slice(0, now.byteLength));
			if (left.length) {
				// (the old place is not as it was: these lines may be nowhere else)
				said.push(`"${c.name}" keeps the lines, since they may be missing in the other file.`);
			} else if (written && now === UNKNOWN) {
				said.push(`"${c.name}" could not be read again, so it was left as it is.`);
			} else if (!isOurs) {
				said.push(`"${c.name}" was changed by somebody else meanwhile, so it was left as it is.`);
			} else {
				let problem = '';
				try {
					await (c.before ? this.fileService.writeFile(URI.file(c.path), c.before) : this.fileService.del(URI.file(c.path), { recursive: false, useTrash: false }));
				} catch (err) {
					problem = ` (${errText(err)})`;
				}
				now = await look(c.path);
				if (now !== UNKNOWN && isSame(now, c.before)) {
					continue;
				}
				said.push(`"${c.name}" could not be put back${problem}.`);
			}
			left.push({ path: c.path, ...(c.before ? { before: c.before } : {}), ...(now && now !== UNKNOWN ? { now } : {}) });
		}
		return { error: `${left.length ? `Not done, and not everything is as before: ${said.join(' ')} Read the files before you go on.` : 'Not done. Every file is as it was before.'} Original error: ${maskSecretsInTextForWeb(why)}`, left };
	}

	private async deleteFile(args: Record<string, unknown>, ctx: ICodingToolContext): Promise<ICodingToolRun> {
		const g = await this.guard(ctx, args.path, 'path', 'change');
		if (isRun(g)) {
			return g;
		}
		if (ctx.allowedFolders.some(f => this.path.normalize(f) === g.real) || g.real === g.folder) {
			return fail('Not deleted: an allowed folder itself is never deleted.');
		}
		const uri = URI.file(g.real);
		if (!(await this.fileService.exists(uri))) {
			return fail(`"${String(args.path)}" does not exist.`);
		}
		const stat = await this.fileService.resolve(uri);
		if (stat.isDirectory) {
			if ((stat.children ?? []).length > 0) {
				return fail(`Not deleted: the folder "${String(args.path)}" is not empty (${stat.children!.length} entries). Delete its files first; only empty folders are deleted.`);
			}
			await this.fileService.del(uri, { recursive: false, useTrash: false });
			return ok({ path: g.real, action: 'deleted the empty folder' });
		}
		const readFirst = await this.readFirst(ctx, g.real, String(args.path));
		if (readFirst) {
			return readFirst;
		}
		const before = await this.contentForDiff(g.real, ctx);
		await ctx.restore?.aboutToChange(g.real);
		await this.fileService.del(uri, { recursive: false, useTrash: false });
		this.knownFilesOf(ctx)?.gone(g.real);
		return { ...ok({ path: g.real, action: 'deleted' }), file: { path: g.real, before, after: undefined } };
	}

	// ----- run_command -----

	/** The absolute path of a path a command names, for a command that runs in `dir`. */
	private commandPath(dir: string, raw: string): string {
		const p = this.path;
		const home = this.permissionsService.flavor().home;
		let t = raw;
		if (home && (t === '~' || t.startsWith('~/') || t.startsWith('~\\'))) {
			t = p.join(home, t.slice(1));
		}
		// a glob: only the folders before it are known
		const segs = t.split(/[\\/]/);
		const k = segs.findIndex(x => /[*?[\]{}]/.test(x));
		if (k >= 0) {
			t = segs.slice(0, k).join(p.sep) || (p.isAbsolute(t) ? p.sep : '.');
		}
		return p.isAbsolute(t) ? p.normalize(t) : p.join(dir, t);
	}

	/** AI-122: the values the variables of a command line have when it begins in `cwd`. */
	private shellValues(command: string, cls: ICommandClass, cwd: string, home: string): ShellValues {
		return new ShellValues(command, cls.segments, name => name === 'PWD' || name === 'OLDPWD' ? cwd : name === 'HOME' ? home : processEnv[name]);
	}

	/** AI-122: a copy, move or delete of the whole disk, or of the home folder only because a variable is empty: why it is not run. */
	private async emptiedPathOf(command: string, cls: ICommandClass, cwd: string): Promise<string | undefined> {
		const home = isWindows ? undefined : await this.userHome();
		if (!home) {
			return undefined;
		}
		const places = { home, cwd, at: (dir: string, path: string) => this.commandPath(dir, path), isIn: (inner: string, outer: string) => isInsideFolder(this.path, inner, outer) };
		const hit = emptiedPath(command, cls, this.shellValues(command, cls, cwd, home), places);
		return hit && emptiedPathText(hit, home);
	}

	/**
	 * CI-276: the files a command writes, by the line itself, that the run may not change. Only where a limit holds the programs (macOS), or in a folder that
	 * is set to "Read only".
	 */
	private async namedOutside(cls: ICommandClass, cwd: string, ctx: ICodingToolContext, limit: IAiRunLimit): Promise<string[]> {
		const out = new Set<string>();
		const temp = await this.tempFolders();
		const p = this.path;
		for (const item of cls.paths.filter(x => x.role === 'write' && x.does !== 'look')) {
			const known = CodingToolsService.knownPath(item.path) ?? item.path;
			const full = this.commandPath(item.base.reduce((d, b) => this.commandPath(d, b), cwd), known);
			if (/[$`]/.test(full) || full.startsWith('/dev/') || temp.some(t => isInsideFolder(p, full, t))) {
				continue;
			}
			let near = full;
			let real = await this.realpath(near);
			while (real === undefined && p.dirname(near) !== near) {
				near = p.dirname(near);
				real = await this.realpath(near);
			}
			const target = real === undefined ? full : p.join(real, p.relative(near, full));
			if (temp.some(t => isInsideFolder(p, target, t)) || await limit.mayChange(target) || (!isMacintosh && !(await this.readOnlyRefusal(ctx, target, target)))) {
				continue;
			}
			out.add(target);
		}
		return [...out];
	}

	/** CI-281: a refused path of a command that does not exist and that the command only looks at. */
	private async missingInCommand(command: string, cls: ICommandClass, item: ICommandPath, full: string, r: IPathRefusal, cwd: string, ctx: ICodingToolContext): Promise<IMissingPlace | undefined> {
		const written = cls.paths.filter(x => x.role === 'write' && x.does !== 'look').map(x => this.commandPath(x.base.reduce((d, b) => this.commandPath(d, b), cwd), x.path));
		return item.path.startsWith('~') && full.includes('~') || !onlyLooksAt(cls, item, full, written, command) ? undefined : this.missingPlace(ctx, r, full);
	}

	/** CI-253: the folder refusals of the paths a command names, for a command whose own folder is refused as well. */
	private async outsidePaths(command: string, cls: ICommandClass, cwd: string, ctx: ICodingToolContext): Promise<{ readonly refusals: IAccessRefusal[]; readonly missing: IMissingPlace[]; readonly closed: boolean }> {
		const out: IAccessRefusal[] = [];
		const missing: IMissingPlace[] = [];
		let closed = false;
		for (const item of cls.paths.filter(x => x.role !== 'repo')) {
			const dir = item.base.reduce((d, b) => this.commandPath(d, b), cwd);
			const full = this.commandPath(dir, item.path);
			const r = await resolveAllowedPath(this.path, ctx, full, x => this.realpath(x), item.role === 'read' || item.role === 'write' ? 'path' : 'folder', cls.kind === 'read' ? 'read' : 'change');
			if (isError(r) && r.refusal && !r.protectedHit) {
				const gone = await this.missingInCommand(command, cls, item, full, r, cwd, ctx);
				if (gone) {
					missing.push(gone);
				} else {
					out.push(r.refusal);
					closed ||= !!r.closed;
				}
			}
		}
		return { refusals: out, missing, closed };
	}

	/** CI-210: the question for the first path in a command or script that is in the skills folder, but not in a skill allowed for this run. */
	private async closedSkillIn(text: string, dir: string, ctx: ICodingToolContext): Promise<ICodingToolRun | undefined> {
		const home = this.permissionsService.flavor().home;
		for (const tok of commandTokens(text).filter(t => /\.anyagent[\\/]+skills/i.test(t)).slice(0, 20)) {
			const full = this.commandPath(dir, tok.replace(/^\$\{?HOME\}?(?=[\\/])/, m => home || m));
			const r = await this.isInSkill(ctx, full) ? undefined : await resolveAllowedPath(this.path, ctx, full, x => this.realpath(x));
			if (r && isError(r) && r.protectedHit) {
				return this.refusedPath(ctx, r);
			}
		}
		return undefined;
	}

	/** CI-210: whether a path really is in the folder of a picked skill. */
	private async isInSkill(ctx: ICodingToolContext, path: string): Promise<boolean> {
		const real = await this.realpath(path);
		for (const f of real ? ctx.skillFolders ?? [] : []) {
			if (isInsideFolder(this.path, real!, (await this.realpath(f)) ?? f)) {
				return true;
			}
		}
		return false;
	}

	/**
	 * CI-216: the paths a command names (cd targets, files it reads or writes, folders it lists), resolved from its
	 * working folder: a protected location (or a listing of a folder that holds one) asks the user; a read-only command
	 * that reads outside the project asks like a file read ("Outside this project"); a changing command that touches
	 * anything outside the project becomes high risk (`outside`).
	 */
	private async checkCommandPaths(command: string, cls: ICommandClass, cwd: string, ctx: ICodingToolContext): Promise<{ readonly run?: ICodingToolRun; readonly outside: boolean; readonly cwd: string; readonly repo?: string; readonly files?: readonly string[]; readonly folders?: readonly string[] }> {
		const p = this.path;
		const files: string[] = [];
		/** CI-253: the folders it lists, searches or reads (the closed files in them are left out) */
		const folders: string[] = [];
		const isGlob = (t: string) => /[*?[\]{}]/.test(t);
		const abs = (dir: string, raw: string) => this.commandPath(dir, raw);
		// AI-122: a path in a variable is checked like the same path written out
		const home = isWindows ? undefined : await this.userHome();
		const paths: readonly IPathWithValue[] = home ? pathsWithValues(cls, this.shellValues(command, cls, cwd, home)) : cls.paths;
		// the folder the last part runs in (after the cd's of the line)
		let effCwd = cwd;
		for (const item of paths.filter(x => x.role === 'cd')) {
			let dir = cwd;
			for (const b of item.base) {
				dir = abs(dir, b);
			}
			effCwd = abs(dir, item.path);
		}
		const repo = await this.gitRootOf(effCwd, ctx);
		// CI-217: a command that changes things needs "Read and change" on a protected location it names
		const access: 'read' | 'change' = cls.kind === 'read' ? 'read' : 'change';
		/** CI-217: "Reads a folder that holds a protected location": asked like any protected location */
		const holds = (hit: IProtectedPathHit): ICodingToolRun => ({ ...fail('Not run: this command needs the user\'s OK.'), ask: { kind: 'protected', hit: { ...hit, holds: true }, neutralFolder: '' } });
		// CI-217: a file that likely holds secrets named anywhere in the line (also inside a script) is a protected location
		for (const tok of commandTokens(command).filter(t => isLikelySecretPath(t) && !isGlob(t)).slice(0, 20)) {
			const r = await resolveAllowedPath(p, ctx, abs(effCwd, tok), x => this.realpath(x), 'path', access);
			if (isError(r) && r.protectedHit) {
				return { run: this.refusedPath(ctx, r), outside: false, cwd: effCwd, repo };
			}
		}
		// CI-210: a skill the user did not allow for this run, named anywhere in the line, also as the script it runs
		const closedSkill = await this.closedSkillIn(command, effCwd, ctx);
		if (closedSkill) {
			return { run: closedSkill, outside: false, cwd: effCwd, repo };
		}
		let outside = false;
		/** CI-253: the reads outside the project: one request names all of their folders */
		const reads: IAccessRefusal[] = [];
		let closedRead = false;
		const missing: IMissingPlace[] = [];
		for (const item of paths) {
			let dir = cwd;
			for (const b of item.base) {
				dir = abs(dir, b);
			}
			const full = item.role === 'repo' ? p.join(repo ?? dir, item.path) : abs(dir, item.path);
			if (item.role !== 'write' && ctx.skillFolders?.length && await this.isInSkill(ctx, full)) {
				// CI-210: a script of a picked skill is run (or a file of it read): that changes nothing outside the project
				continue;
			}
			const r = await resolveAllowedPath(p, ctx, full, x => this.realpath(x), item.role === 'read' || item.role === 'write' || item.role === 'repo' ? 'path' : 'folder', access);
			if (isError(r)) {
				if (r.protectedHit || !r.refusal) {
					// a protected location (asks; the model reads the outside-folder words), a secret file or AnyAgent's own data
					return { run: this.refusedPath(ctx, r), outside, cwd: effCwd, repo };
				}
				// (AI-122: one from a variable may be made or asked about by the line itself)
				const gone = item.role === 'repo' || item.fromValue ? undefined : await this.missingInCommand(command, cls, item, full, r, cwd, ctx);
				if (gone) {
					missing.push(gone);
					continue;
				}
				if (cls.kind === 'read') {
					reads.push(r.refusal);
					closedRead ||= !!r.closed;
					continue;
				}
				if (item.whole && r.outsidePath && !await ctx.ownWrites?.(r.outsidePath)) {
					// AI-122: a folder outside the project that is copied whole: like one in it
					const inside = await this.insideDeep(r.outsidePath, ctx);
					if (inside) {
						return { run: holds(inside), outside: true, cwd: effCwd, repo };
					}
				}
				outside = true;
				continue;
			}
			if (item.role === 'read' || item.role === 'write' || item.role === 'repo') {
				files.push(r.real);
			} else {
				folders.push(r.real);
			}
			// CI-234: nothing under the project map index is written, deleted or moved by commands (AnyAgent rebuilds it)
			if (item.role === 'write' && isProjectMapIndexPath(r.real)) {
				return { run: fail(PROJECT_MAP_WRITE_REFUSED), outside, cwd: effCwd, repo };
			}
			// CI-253: a folder read as a whole (diff -r) that holds closed files
			const closed = item.role === 'read' ? ctx.closedPaths?.find(c => closedPathOf(p, [{ path: r.real }], c.path)) : undefined;
			if (closed && !isGlob(item.path)) {
				return { run: holds({ entry: CLOSED_ENTRY, path: closed.folder }), outside, cwd: effCwd, repo };
			}
			// CI-217: a copy / pack / encoding of a folder: everything in it comes out and cannot be filtered: asked first
			if (item.role === 'archive') {
				const inside = await this.insideDeep(r.real, ctx);
				if (inside) {
					return { run: holds(inside), outside, cwd: effCwd, repo };
				}
			}
			// CI-217: a glob is expanded here: it asks only when it matches a protected entry (`cat .*`, `cat *.pem`)
			if (isGlob(item.path)) {
				const hit = await this.globHit(dir, item.path, ctx);
				if (hit) {
					return { run: hit.holds ? holds(hit) : { ...fail('Not run: this command needs the user\'s OK.'), ask: { kind: 'protected', hit, neutralFolder: '' } }, outside, cwd: effCwd, repo };
				}
			}
		}
		if (missing.length) {
			// CI-281: (after the loop: a protected location in the line asks first)
			return { run: this.missingRun(ctx, missing), outside, cwd: effCwd, repo };
		}
		if (reads.length) {
			// a read outside the project: the folder request, shown as "Outside this project"
			return { run: { ...this.refusedFolders(ctx, reads), ask: { kind: 'outside', ...(closedRead ? { closed: true } : {}) } }, outside, cwd: effCwd, repo };
		}
		// CI-217: contents in a $(...), or packed / copied by git (archive, bundle ...): the output cannot be filtered or
		// given excludes, so a protected location in the repository asks first
		if (cls.subContent || (cls.unfilterable && /^git /.test(cls.unfilterable))) {
			const inside = await this.insideDeep(repo ?? effCwd, ctx);
			if (inside) {
				return { run: holds(inside), outside, cwd: effCwd, repo };
			}
		}
		return { outside, cwd: effCwd, repo, files, folders };
	}

	/**
	 * CI-217: the protected entry a glob matches (the shell would expand it the same way: `*` and `?` do not match a
	 * leading dot), or undefined. A glob over several folders (`*\/x`, `**`): the folder before it is checked whole.
	 */
	private async globHit(dir: string, raw: string, ctx: ICodingToolContext): Promise<(IProtectedPathHit & { holds?: boolean }) | undefined> {
		const p = this.path;
		const home = this.permissionsService.flavor().home;
		let t = raw;
		if (home && (t === '~' || t.startsWith('~/'))) {
			t = p.join(home, t.slice(1));
		}
		const full = p.isAbsolute(t) ? t : p.join(dir, t);
		const segs = full.split(/[\\/]/);
		const k = segs.findIndex(x => /[*?[\]{}]/.test(x));
		const folder = segs.slice(0, k).join(p.sep) || p.sep;
		if (k !== segs.length - 1) {
			const inside = await this.insideDeep(folder, ctx);
			return inside ? { ...inside, holds: true } : undefined;
		}
		const pattern = segs[k];
		let children: IFileStat[];
		try {
			children = (await this.fileService.resolve(URI.file(folder))).children ?? [];
		} catch {
			return undefined;
		}
		const look = await this.lookupFor(folder, ctx);
		for (const c of children) {
			if (c.name.startsWith('.') && !pattern.startsWith('.')) {
				continue;
			}
			if (glob.match(pattern, c.name, { ignoreCase: isMacintosh || isWindows })) {
				const hit = look.isProtected(c.resource.fsPath);
				if (hit) {
					return hit;
				}
				if (c.isDirectory) {
					const inside = look.inside(c.resource.fsPath);
					if (inside) {
						return { ...inside, holds: true };
					}
				}
			}
		}
		return undefined;
	}

	/** CI-217: the top folder of the git repository `dir` is in (inside the allowed folders), or undefined. */
	private async gitRootOf(dir: string, ctx: ICodingToolContext): Promise<string | undefined> {
		let cur = dir;
		for (let i = 0; i < 40; i++) {
			try {
				if (await this.fileService.exists(URI.file(this.path.join(cur, '.git')))) {
					return cur;
				}
			} catch { /* not readable: go on up */ }
			const up = this.path.dirname(cur);
			if (!up || up === cur || !ctx.allowedFolders.some(f => { const rel = this.path.relative(f, up); return rel === '' || (!rel.startsWith('..') && !this.path.isAbsolute(rel)); })) {
				return undefined;
			}
			cur = up;
		}
		return undefined;
	}

	/** CI-217: how a printed path is checked against the protected locations (relative to the folder it ran in or the repository). */
	private outputTest(look: IProtectedLookup, cwd: string, repo: string | undefined, hits?: Set<string>): ProtectedPathTest {
		const rels = repo ? look.hiddenInside(repo) : [];
		const test: ProtectedPathTest = (token, from, suffix) => {
			const t = token.replace(/^\.\//, '');
			if (!t || t.length > 1000) {
				return false;
			}
			if (suffix) {
				const low = t.toLowerCase();
				return rels.some(r => r === low || r.endsWith(`/${low}`) || low.endsWith(`/${r}`) || low.startsWith(`${r}/`) || r.endsWith(low)) || !!look.isProtected(this.path.join(repo ?? cwd, t));
			}
			const base = from === 'repo' ? repo ?? cwd : cwd;
			return !!look.isProtected(this.path.isAbsolute(t) ? t : this.path.join(base, t));
		};
		return (token, from, suffix) => {
			if (!test(token, from, suffix)) {
				return false;
			}
			// CI-217: which entry was left out (the user may open access from the step)
			const t = token.replace(/^\.\//, '');
			const hit = suffix ? undefined : look.isProtected(this.path.isAbsolute(t) ? t : this.path.join(from === 'repo' ? repo ?? cwd : cwd, t));
			hits?.add(hit?.entry ?? look.insideAll(repo ?? cwd)[0]?.entry ?? '');
			return true;
		};
	}

	/**
	 * CI-217 / CI-234: the protected entries a command would really leave out (asked about by the 10 s card, and named by
	 * the step note "Some protected items were left out of this result"): for each command that reads folders, the
	 * protected items its own words would show (commandShape: the folders it names, ".names" only with -a, the files
	 * whose text matches a grep pattern, the names a find test matches); for git commands that print contents, the
	 * protected files the same command names (`--name-only`). Nothing near that it would not show counts.
	 */
	private async wouldLeaveOut(cls: ICommandClass, checked: { cwd: string; repo?: string }, ctx: ICodingToolContext, _injected: boolean): Promise<string[]> {
		const ids = new Set<string>();
		const look = await this.lookupFor(checked.cwd, ctx);
		for (const seg of cls.segments) {
			if (!isContentSource(seg)) {
				continue;
			}
			if (seg.gitContent) {
				(await this.gitLeftOut(seg, checked, look, ctx)).forEach(id => ids.add(id));
				continue;
			}
			const shape = commandShape(seg);
			if (shape) {
				for (const id of (await this.shapeHits(shape, checked.cwd, look, ctx)).keys()) {
					ids.add(id);
				}
			} else {
				(await this.permissionsService.protectedEntriesInside(checked.cwd, ctx.allowedFolders, true, ctx.approvedProtected, ctx.workspaceCode, ctx.ignoreProtectedGrants)).forEach(h => ids.add(h.entry));
			}
		}
		return [...ids].filter(id => id !== CLOSED_ENTRY);
	}

	/**
	 * CI-234: the protected items (by entry) a command of this shape would show or read: a walk of the folders it names
	 * (at most 4000 entries; protected folders are looked into for files that match). A walk cut short counts every
	 * protected location left inside (the safe side).
	 */
	private async shapeHits(shape: ICommandShape, cwd: string, look: IProtectedLookup, ctx: ICodingToolContext): Promise<Map<string, IProtectedPathHit>> {
		const p = this.path;
		const home = this.permissionsService.flavor().home;
		const found = new Map<string, IProtectedPathHit>();
		let seen = 0;
		const add = (h: IProtectedPathHit) => { if (!found.has(h.entry)) { found.set(h.entry, h); } };
		const children = async (dir: string): Promise<IFileStat[]> => {
			try {
				return (await this.fileService.resolve(URI.file(dir))).children ?? [];
			} catch {
				return [];
			}
		};
		const readable = async (file: string): Promise<boolean> => {
			if (!shape.content || shape.unsure) {
				return true;
			}
			try {
				const st = await this.fileService.stat(URI.file(file));
				if ((st.size ?? 0) > 1024 * 1024) {
					return true;
				}
				const c = await this.fileService.readFile(URI.file(file));
				return shapeShowsText(shape, c.value.toString());
			} catch {
				return false;
			}
		};
		// inside a protected folder: does any of its files (or names) show?
		const insideShows = async (dir: string, rel: string, budget: { n: number }): Promise<boolean> => {
			for (const c of await children(dir)) {
				if (--budget.n < 0) {
					return true;
				}
				const r = `${rel}/${c.name}`;
				if (c.isDirectory) {
					if (shapeShowsName(shape, r, true) || (shape.deep && (shape.hidden || !c.name.startsWith('.')) && await insideShows(c.resource.fsPath, r, budget))) {
						return true;
					}
				} else if (shapeShowsName(shape, r, false) && await readable(c.resource.fsPath)) {
					return true;
				}
			}
			return false;
		};
		const walk = async (dir: string, rel: string): Promise<boolean> => {
			for (const c of await children(dir)) {
				if (++seen > 4000) {
					return false;
				}
				if (c.isDirectory && (c.name === 'node_modules' || c.name === '.git')) {
					continue;
				}
				const r = rel ? `${rel}/${c.name}` : c.name;
				if (!shape.hidden && c.name.startsWith('.')) {
					continue;
				}
				const hit = look.isProtected(c.resource.fsPath);
				if (hit) {
					if (found.has(hit.entry)) {
						continue;
					}
					if (c.isDirectory) {
						if (shapeShowsName(shape, r, true) || (shape.deep && await insideShows(c.resource.fsPath, r, { n: 300 }))) {
							add(hit);
						}
					} else if (shapeShowsName(shape, r, false) && await readable(c.resource.fsPath)) {
						add(hit);
					}
					continue;
				}
				if (c.isDirectory && shape.deep && !(await walk(c.resource.fsPath, r))) {
					return false;
				}
			}
			return true;
		};
		for (const raw of shape.roots) {
			let t = raw;
			if (home && (t === '~' || t.startsWith('~/'))) {
				t = p.join(home, t.slice(1));
			}
			if (/[*?[\]{}]/.test(t)) {
				// a glob was checked by itself before (globHit)
				continue;
			}
			const dir = p.isAbsolute(t) ? p.normalize(t) : p.join(cwd, t);
			try {
				if (!(await this.fileService.stat(URI.file(dir))).isDirectory) {
					continue;
				}
			} catch {
				continue;
			}
			if (!(await walk(dir, ''))) {
				look.insideAll(dir).forEach(add);
			}
		}
		return found;
	}

	/**
	 * CI-234: the protected entries a git command that prints contents (diff / show / log / whatchanged) would really
	 * print: the same command with `--name-only`, run once without excludes (its names stay here; at most 5 s). git grep,
	 * a word only known when the shell runs, or no answer: every protected entry in the repository counts.
	 */
	private async gitLeftOut(seg: ICommandClass['segments'][number], checked: { cwd: string; repo?: string }, look: IProtectedLookup, ctx: ICodingToolContext): Promise<string[]> {
		const repo = checked.repo ?? checked.cwd;
		const all = await this.permissionsService.protectedEntriesInside(repo, ctx.allowedFolders, true, ctx.approvedProtected, ctx.workspaceCode, ctx.ignoreProtectedGrants);
		if (all.length === 0) {
			return [];
		}
		const fallback = all.map(h => h.entry);
		const sub = seg.gitSub ?? '';
		if (!['diff', 'show', 'log', 'whatchanged'].includes(sub) || seg.words.some(w => w.dyn)) {
			return fallback;
		}
		let service: ILocalGitService | undefined;
		try {
			service = this.instantiationService.invokeFunction(a => a.get(ILocalGitService));
		} catch {
			service = undefined;
		}
		if (!service) {
			return fallback;
		}
		const q = (v: string) => /^[A-Za-z0-9_./:=@^~+-]+$/.test(v) ? v : `'${v.replace(/'/g, `'\\''`)}'`;
		const words = seg.words.map(w => w.v).filter(v => !/^(?:-p|--patch|-u|--stat|--numstat|--shortstat|--name-status|--raw|--patch-with-stat|--oneline)$/.test(v));
		const extra = sub === 'diff' ? ['--name-only'] : ['--name-only', '--format='];
		// (right after the git command: behind a path git refuses it, which counted every protected location of the repository)
		const at = words.indexOf(sub) + 1;
		const line = [...words.slice(0, at), ...extra, ...words.slice(at)];
		try {
			const r = await service.execShell(generateUuid(), { shell: isMacintosh ? 'zsh' : 'bash', platformShell: true, script: `${line.map(q).join(' ')} 2>/dev/null`, cwd: checked.cwd, ...(processEnv['PATH'] ? { env: { PATH: processEnv['PATH'] } } : {}), timeoutMs: 5000, maxOutputBytes: 2 * 1024 * 1024, removeSecretEnv: { keep: [] }, ...insideLimit(ctx) });
			if (r.timedOut || r.cancelled || r.exitCode !== 0) {
				return fallback;
			}
			const ids = new Set<string>();
			for (const name of r.stdout.split(/\r?\n/).map(x => x.trim()).filter(Boolean)) {
				const hit = look.isProtected(this.path.join(repo, name));
				if (hit) {
					ids.add(hit.entry);
				}
			}
			return [...ids];
		} catch {
			return fallback;
		}
	}

	/** CI-251: what git and the files say before a command that may change things, for each repository it works in. */
	private async reposBefore(svc: ILocalGitService, cls: ICommandClass, checked: { readonly cwd: string; readonly repo?: string }, look: IProtectedLookup, ctx: ICodingToolContext): Promise<IRepoBefore[]> {
		const roots = new Set<string>(checked.repo ? [checked.repo] : []);
		for (const item of cls.paths.filter(x => x.role === 'cd' && this.path.isAbsolute(x.path))) {
			const g = await this.guard(ctx, item.path, 'path', 'change', true);
			const root = isRun(g) ? undefined : await this.gitRootOf(g.real, ctx);
			if (root) {
				roots.add(root);
			}
		}
		const out: IRepoBefore[] = [];
		for (const root of [...roots].slice(0, 3)) {
			if (this.slowRepos.has(root)) {
				continue;
			}
			const started = Date.now();
			const [state, ignored] = await Promise.all([this.gitState(svc, root, ctx).then(state => {
				if (Date.now() - started > SLOW_GIT_STATE_MS) {
					this.slowRepos.add(root);
				}
				return state;
			}), this.ignoredIn(svc, root, ctx)]);
			if (state) {
				const stamps = new Map<string, string>();
				const texts = new Map<string, string | undefined>();
				const isProtected = this.outputTest(look, checked.cwd, root);
				let left = MAX_TEXTS_BEFORE;
				for (const rel of [...state.files.keys()].slice(0, MAX_COMPARED_REPO_FILES)) {
					const path = this.path.join(root, rel);
					stamps.set(rel, (await this.fileStamp(path)).stamp);
					if (left > 0 && !isLikelySecretPath(rel) && !isProtected(rel, 'repo')) {
						const text = await this.contentForDiff(path, ctx);
						texts.set(rel, text);
						left -= text?.length ?? 0;
					}
				}
				const files = (ignored ?? []).filter(rel => !rel.endsWith('/')).slice(0, MAX_IGNORED_FILES);
				const looks = new Map(await Promise.all(files.map(async rel => [rel, (await this.fileStamp(this.path.join(root, rel))).stamp] as const)));
				out.push({ root, state, stamps, texts, ignored: new Map((ignored ?? []).map(rel => [rel, looks.get(rel)])), at: Date.now() });
			}
		}
		return out;
	}

	/** Repositories whose state takes too long to ask for around every command. */
	private readonly slowRepos = new Set<string>();
	/** AI-49: those with so many files in the folders git ignores that only the folders are looked at. */
	private readonly slowWalks = new Set<string>();

	private async gitState(svc: ILocalGitService, root: string, ctx: ICodingToolContext): Promise<IGitState | undefined> {
		try {
			const r = await svc.exec(generateUuid(), GIT_STATE_ARGS, { cwd: root, timeoutMs: 5000, maxOutputBytes: 1024 * 1024, ...insideLimit(ctx) });
			return r.exitCode === 0 && !r.stdoutTruncated ? parseGitState(r.stdout) : undefined;
		} catch {
			return undefined;
		}
	}

	/**
	 * AI-49: the files and folders git ignores: it says nothing of them, whatever a command does to them. (In a folder of
	 * which it ignores all, an own one of the user has its files listed too. Not what is in another repository inside.) undefined: not known.
	 */
	private async ignoredIn(svc: ILocalGitService, root: string, ctx: ICodingToolContext): Promise<string[] | undefined> {
		const list = async (timeoutMs: number, ...args: string[]) => {
			try {
				const r = await svc.exec(generateUuid(), ['--no-optional-locks', '-c', 'core.fsmonitor=false', '--literal-pathspecs', 'ls-files', '-z', '--others', '--ignored', '--exclude-standard', ...args], { cwd: root, timeoutMs, maxOutputBytes: 1024 * 1024, ...insideLimit(ctx) });
				return r.exitCode === 0 && !r.stdoutTruncated ? r.stdout.split('\0').filter(rel => rel && !IN_MADE_AGAIN.test(rel)) : undefined;
			} catch {
				return undefined;
			}
		};
		const all = await list(5000, '--directory');
		const open = this.slowWalks.has(root) ? [] : all?.filter(rel => rel.endsWith('/') && !IS_MADE_AGAIN.test(rel)).slice(0, 50) ?? [];
		const inside = open.length ? await list(MAX_IGNORED_WALK_MS, '--', ...open) : [];
		if (!inside) {
			this.slowWalks.add(root);
		}
		return all && [...all, ...inside ?? []];
	}

	/** AI-49: which of the files and folders that git ignored before the command are gone, and which files it changed (without `known`). */
	private async ignoredSince(svc: ILocalGitService, before: IRepoBefore, isProtected: ProtectedPathTest, known: ReadonlySet<string>, ctx: ICodingToolContext): Promise<{ readonly gone: readonly string[]; readonly changed: readonly string[] }> {
		const gone: string[] = [];
		const changed: string[] = [];
		const now = before.ignored.size ? await this.ignoredIn(svc, before.root, ctx) : undefined;
		const still = new Set(now);
		for (const [rel, stamp] of now ? before.ignored : []) {
			const isFolder = rel.endsWith('/');
			const path = this.path.join(before.root, isFolder ? rel.slice(0, -1) : rel);
			// (git may only list it no more: its rules changed, or it was added)
			if (known.has(path) || (still.has(rel) && !stamp) || isProtected(rel, 'repo') || isProjectMapIndexPath(path)) {
				continue;
			}
			const s = (await this.fileStamp(path)).stamp;
			if (s && stamp && s !== stamp) {
				changed.push(path);
			} else if (!s && !gone.some(f => f.endsWith('/') && path.startsWith(f))) {
				gone.push(isFolder ? `${path}/` : path);
			}
		}
		return { gone, changed };
	}

	private async fileStamp(path: string): Promise<{ readonly stamp: string; readonly mtime: number }> {
		try {
			const s = await this.fileService.stat(URI.file(path));
			return { stamp: `${s.mtime}|${s.size}`, mtime: s.mtime };
		} catch {
			return { stamp: '', mtime: 0 };
		}
	}

	/** CI-251: the files a command changed in a repository (without `known`, compared by their contents) and its commits. `listed`: the files git had to say something of. */
	private async changedInRepo(svc: ILocalGitService, before: IRepoBefore, isProtected: ProtectedPathTest, known: ReadonlySet<string>, ctx: ICodingToolContext): Promise<{ files: IFileBeforeAfter[]; commits: readonly ICommitMade[]; listed: readonly string[] }> {
		const now = await this.gitState(svc, before.root, ctx);
		if (!now) {
			return { files: [], commits: [], listed: [] };
		}
		const git: GitRead = async args => {
			try {
				return await svc.exec(generateUuid(), args, { cwd: before.root, timeoutMs: 5000, maxOutputBytes: MAX_DIFF_SOURCE_BYTES, ...insideLimit(ctx) });
			} catch {
				return undefined;
			}
		};
		const shell: ShellRead = async script => {
			try {
				return await svc.execShell(generateUuid(), { shell: 'sh', script, cwd: before.root, timeoutMs: 5000, maxOutputBytes: 2 * RESTORE_LIMITS.fileBytes, ...insideLimit(ctx) });
			} catch {
				return undefined;
			}
		};
		let read = 0;
		const moved = now.head !== before.state.head;
		const log = moved ? await git(GIT_HEAD_LOG_ARGS) : undefined;
		const commits = log?.exitCode === 0 ? newCommits(log.stdout, before.state.head) : [];
		// "edit and commit" in one command: git lists such a file in the commit only
		const committed = new Set(await filesOfNewCommits(git, commits, before.at));
		const files: IFileBeforeAfter[] = [];
		const all = new Set([...before.stamps.keys(), ...now.files.keys(), ...committed]);
		// what git did not list before the command: nothing was there, or it was as in the commit
		const unlisted = [...all].filter(rel => !before.stamps.has(rel) && !before.state.files.has(rel));
		const had = unlisted.length && /^[0-9a-f]{40,64}$/i.test(before.state.head) ? await entriesInCommit(git, before.state.head, unlisted) : new Map<string, InCommit>();
		const clean = unlisted.filter(rel => had.get(rel) === 'file' || had.get(rel) === 'program');
		const { other, lines } = clean.length && !await this.attributesChanged(git, before, now, all) ? await formsInFolder(git, clean) : { other: new Set(clean), lines: new Map<string, 'all' | 'texts'>() };
		const { index, exclude } = unlisted.length ? await this.whenGitWrote(git, before.root) : { index: 0, exclude: 0 };
		// (undefined: the command wrote the list of git itself, by a checkout or an "add")
		const sizes = clean.length && index > 0 && index < before.at ? await sizesInIndex(git, clean) : undefined;
		const asBefore = (rel: string): IAsInFolder => ({ size: sizes?.get(rel), lines: lines.get(rel) });
		// new for git, or ignored before: the user can have had it all the time
		const fresh = unlisted.filter(rel => !had.has(rel));
		const maybeThere = !fresh.length ? new Set<string>() : exclude >= before.at || await this.ignoresLess(git, before, now, all) ? new Set(fresh) : await ignoredByRules(git, fresh);
		const spelled = new Map([...clean, ...before.state.files.keys()].map(rel => [rel.toLowerCase(), rel]));
		const byLink = this.linkTest(before.root);
		for (const rel of all) {
			if (files.length >= MAX_COMPARED_REPO_FILES) {
				break;
			}
			const path = this.path.join(before.root, rel);
			const stamp = before.stamps.get(rel);
			if (known.has(path) || (stamp === undefined && before.state.files.has(rel))) {
				continue;
			}
			// (a link took the place of its folder: what is there is another file)
			const s = await byLink(rel) ? { stamp: '', mtime: 0 } : await this.fileStamp(path);
			// a file listed only now: changed, unless only the commit it is compared with moved
			const changed = stamp !== undefined ? s.stamp !== stamp : !moved || !s.stamp || committed.has(rel) || s.mtime >= before.at - 1000;
			if (!changed || isProtected(rel, 'repo') || isProjectMapIndexPath(path)) {
				continue;
			}
			const entry = had.get(rel);
			const twin = stamp === undefined && !entry ? spelled.get(rel.toLowerCase()) : undefined;
			if ((entry === 'repository' && s.stamp) || (twin !== undefined && s.stamp && (await this.fileStamp(this.path.join(before.root, twin))).stamp === s.stamp)) {
				// (a repository of its own. Or only the spelling of a name changed, and the disk does not tell the two apart: it is one
				// file, and git still lists the old name)
				continue;
			}
			const secret = isLikelySecretPath(rel);
			const old = stamp === '' || (stamp === undefined && (!entry || entry === 'folder') && !maybeThere.has(rel)) ? undefined
				: secret ? NOT_READ
					: stamp !== undefined ? before.texts.has(rel) ? before.texts.get(rel) ?? NO_FILE_TEXT : NOT_KNOWN_BEFORE
						// (of a link the commit only has where it leads)
						: (entry !== 'file' && entry !== 'program') || other.has(rel) ? NOT_KNOWN_BEFORE : await textInCommit(git, before.state.head, rel, asBefore(rel));
			if (ctx.restore && stamp === undefined && old !== undefined && old !== NOT_KNOWN_BEFORE && !secret && (isPictureName(rel) || (old.includes('\uFFFD') && !old.includes('\0'))) && read++ < MAX_BYTES_BEFORE) {
				// AI-36: this is not its text, and a restore point has to know what it was
				const bytes = await bytesInCommit(git, shell, before.state.head, rel, asBefore(rel));
				if (bytes) {
					ctx.restore.hold(path, bytes.buffer);
				}
			}
			const text = !s.stamp ? undefined : secret ? `${NOT_READ} (changed)` : await this.contentForDiff(path) ?? NO_FILE_TEXT;
			// (two texts nobody knows are not the same: git says that the link leads to another file)
			if (old === NOT_KNOWN_BEFORE || old !== text) {
				files.push({ path, ...(old !== undefined ? { before: old } : {}), after: text, ...(!s.stamp && (entry ?? now.files.get(rel)?.was) === 'program' ? { program: true } : {}) });
			}
		}
		return { files, commits, listed: [...all].filter(rel => !rel.endsWith('/')).map(rel => this.path.join(before.root, rel)) };
	}

	/** AI-36: the command changed what git does with files between a commit and the folder: how a file lay there before it nobody can say then. */
	private async attributesChanged(git: GitRead, before: IRepoBefore, now: IGitState, all: ReadonlySet<string>): Promise<boolean> {
		for (const rel of all) {
			if (this.path.basename(rel) === '.gitattributes' && (await this.fileStamp(this.path.join(before.root, rel))).stamp !== before.stamps.get(rel)) {
				return true;
			}
		}
		// (another branch or commit can have others, and git lists none of them)
		const moved = now.head !== before.state.head ? await git(['diff', '--name-only', '-z', before.state.head, now.head, '--', ':(glob)**/.gitattributes']) : undefined;
		return now.head !== before.state.head && (moved?.exitCode !== 0 || !!moved.stdout);
	}

	/** AI-36: when git wrote its list of files, and when somebody wrote the rules only this copy of the repository has (0: not known, or there are none). */
	private async whenGitWrote(git: GitRead, root: string): Promise<{ readonly index: number; readonly exclude: number }> {
		const r = await git(['rev-parse', '--git-path', 'index', '--git-path', 'info/exclude']);
		const [index, exclude] = await Promise.all((r?.exitCode === 0 ? r.stdout.split(/\r?\n/) : []).slice(0, 2).map(p => this.fileStamp(this.path.resolve(root, p))));
		return { index: index?.mtime ?? 0, exclude: exclude?.mtime ?? 0 };
	}

	/** AI-36: the command took a line out of a .gitignore: git lists files now that it said nothing of before, and nobody can tell them from new ones. */
	private async ignoresLess(git: GitRead, before: IRepoBefore, now: IGitState, all: ReadonlySet<string>): Promise<boolean> {
		const { head } = before.state;
		const moved = now.head !== head && head ? await git(['diff', '--name-only', '--diff-filter=a', '-z', head, now.head, '--', ':(glob)**/.gitignore']) : undefined;
		const names = new Set([...[...all].filter(rel => this.path.basename(rel) === '.gitignore'), ...(moved?.exitCode === 0 ? moved.stdout.split('\0').filter(Boolean) : [])]);
		for (const rel of names) {
			const stamp = before.stamps.get(rel);
			const old = stamp ? before.texts.get(rel) ?? NOT_KNOWN_BEFORE : stamp === undefined && head ? await textInCommit(git, head, rel) : undefined;
			const lines = new Set((await this.contentForDiff(this.path.join(before.root, rel)) ?? '').split(/\r?\n/));
			if (old?.split(/\r?\n/).some(l => l && !l.startsWith('#') && !lines.has(l))) {
				return true;
			}
		}
		return !!moved && moved.exitCode !== 0;
	}

	/** AI-36: whether a folder above a file of the repository is a link: what is read there lies somewhere else, perhaps in a protected folder. */
	private linkTest(root: string): (rel: string) => Promise<boolean> {
		const known = new Map<string, Promise<boolean>>();
		const key = (p: string) => (isLinux ? p : p.toLowerCase()).normalize('NFC');
		const real = this.realpath(root).then(r => r ?? root);
		const isLink = async (folder: string) => {
			const at = await this.realpath(this.path.join(root, folder));
			return at !== undefined && key(at) !== key(this.path.join(await real, folder));
		};
		return async rel => {
			const folder = this.path.dirname(rel);
			return folder !== '.' && getOrSet(known, folder, isLink(folder));
		};
	}

	private async runCommand(args: Record<string, unknown>, ctx: ICodingToolContext, token: CancellationToken): Promise<ICodingToolRun> {
		if (args.background_id !== undefined && args.background_id !== null && args.background_id !== '') {
			return this.lookAtJob(args, ctx, token);
		}
		const command = (str(args.command) ?? '').trim();
		if (!command) {
			return fail('No command was given.');
		}
		// CI-216 (ANYAG-0927): the kind of the command line decides what it needs (commandKind.ts)
		const cls = classifyCommand(command, isWindows);
		const opened = openedOnScreen(command, isWindows);
		const said = `opens ${ctx.chatId ?? ''} ${ctx.reader ?? ''} ${command}`;
		if (opened.files.length && !ctx.approvedCommands?.includes(command) && !this.runStateOf(ctx).warned.has(said)) {
			// AI-35: said once to each conversation, and nobody is asked; sent again it is meant for the user
			this.runStateOf(ctx).warned.add(said);
			return { ...fail(openShowsTheUser(opened)), notRun: { by: 'rule' } };
		}
		const g = await this.guard(ctx, args.cwd, 'cwd');
		if (isRun(g)) {
			const refusal = g.ask ? undefined : parseAccessRefusal(g.text);
			if (refusal?.kind !== 'folder') {
				return g;
			}
			// CI-253: the same request names the other folders the command needs
			const more = await this.outsidePaths(command, cls, this.commandPath(ctx.allowedFolders[0] ?? refusal.missing, (str(args.cwd) ?? '').trim() || '.'), ctx);
			if (more.missing.length) {
				return this.missingRun(ctx, more.missing);
			}
			const run = this.refusedFolders(ctx, [refusal, ...more.refusals]);
			return cls.kind === 'read' ? { ...run, ask: { kind: 'outside', ...(more.closed ? { closed: true } : {}) } } : run;
		}
		try {
			if (!(await this.fileService.resolve(URI.file(g.real))).isDirectory) {
				return fail(`cwd "${String(args.cwd)}" is a file, not a folder.`);
			}
		} catch {
			return fail(`cwd "${String(args.cwd ?? g.real)}" does not exist.`);
		}
		// CI-217: the keychains and AnyAgent's own accounts are never used; other secret files are protected locations
		const never = commandNamesNeverReadable(command);
		if (never) {
			return fail(`Refused: the command names "${never}", which looks like a file that holds secrets (passwords, keys, tokens). ${ctx.who} never reads or copies such files.`);
		}
		const emptied = await this.emptiedPathOf(command, cls, g.real);
		if (emptied) {
			return { ...fail(emptied), notRun: { by: 'rule' } };
		}
		const checked = await this.checkCommandPaths(command, cls, g.real, ctx);
		if (checked.run) {
			return checked.run;
		}
		// CI-217: excludes for every command that walks folders, so protected entries never enter its output or a pipe;
		// the plain paths near this project are decrypted for this one command and dropped with it
		const project0 = this.permissionsService.projectOf(g.real, ctx.allowedFolders);
		const look = await this.lookupFor(project0 ?? g.real, ctx);
		const rules = builtInNameRules(this.permissionsService.ungrantedBuiltIns(project0, ctx.approvedProtected, ctx.workspaceCode));
		// CI-253: closed files in the folders it names, wherever it runs
		const closed = (ctx.closedPaths ?? []).filter(c => [checked.cwd, ...(checked.folders ?? [])].some(f => closedPathOf(this.path, [{ path: f }], c.path)));
		if (closed.length && cls.segments.some(s => ['ack', 'findstr'].includes(s.name))) {
			// (these take no excludes, and can print matches without the file's name)
			return { ...fail('Not run: this command needs the user\'s OK.'), ask: { kind: 'protected', hit: { entry: CLOSED_ENTRY, path: closed[0].folder }, neutralFolder: '' } };
		}
		const closedRels = closed.map(c => c.path.split(this.path.sep).slice(-3).join('/'));
		const excludes = { cwdRels: [...new Set([...look.hiddenInsideExact(checked.cwd), ...closedRels])], repoRels: checked.repo ? look.hiddenInsideExact(checked.repo) : [], fileNames: rules.files, folderNames: rules.folders };
		const injection = injectExcludes(command, cls, excludes);
		for (const seg of injection.uncovered) {
			// its output goes on and cannot be given excludes (ls into a pipe ...): asked only when it would really show a
			// protected entry (CI-234: the folders it names, not the folder it runs in; ls without -a shows no ".name")
			const shape = commandShape(seg);
			let inside: IProtectedPathHit | undefined;
			if (shape) {
				inside = (await this.shapeHits(shape, checked.cwd, look, ctx)).values().next().value;
			} else {
				const folder = seg.gitContent ? checked.repo ?? checked.cwd : checked.cwd;
				inside = await this.insideDeep(folder, ctx);
			}
			if (inside) {
				return { ...fail('Not run: this command needs the user\'s OK.'), ask: { kind: 'protected', hit: { ...inside, holds: true }, neutralFolder: '' } };
			}
		}
		const listing = cls.paths.some(x => x.role === 'list') || cls.segments.some(x => ['ls', 'tree', 'du', 'find'].includes(x.name));
		const project = this.permissionsService.projectOf(g.real, ctx.allowedFolders) ?? g.folder;
		// CI-267: a folder the run made itself is no project: changes in it count like any outside the project
		const outside = checked.outside || !!g.own;
		const kind: CommandKind = outside && cls.kind !== 'read' ? 'high' : cls.kind;
		const reason = outside && cls.kind !== 'read' ? `${cls.kind === 'high' ? `${cls.reason}, and it ` : ''}changes things outside this project` : cls.reason;
		// CI-217: each high-risk kind needs its own grant
		const risks: RiskKind[] = kind === 'high' ? [...new Set<RiskKind>([...(cls.kind === 'high' ? cls.risks : []), ...(outside ? ['outside' as const] : [])])] : [];
		const approved = !!ctx.approvedCommands?.includes(command);
		// CI-217: "Run commands" ticked on an AI Agent card is consent for every command (protected locations still ask)
		const consent = !!ctx.commandsConsent && ctx.permissions.includes('commands.run');
		const closes = await this.killCheck(command, g.real, ctx, look);
		if (closes.refused) {
			return closes.refused;
		}
		let note: string | undefined;
		if (kind === 'read') {
			// read-only: runs in the project with "Read files" (or "Run commands"), no request
			if (!ctx.permissions.includes('files.read') && !ctx.permissions.includes('commands.run')) {
				return refusePermission(ctx, 'files.read', `Not run: ${ctx.who} may not read files ("Read files" is not allowed), and this read-only command reads files.`);
			}
			note = READ_ONLY_AUTO_NOTE;
		} else if (kind === 'change') {
			// a change: "Run commands" (ticked by the user) or the project grant (merged into the permissions), else ask
			if (!approved && !ctx.permissions.includes('commands.run')) {
				return { ...refusePermission(ctx, 'commands.run', `Not run: ${ctx.who} may not run commands that change things in this project yet (${reason}).`), ask: { kind: 'change', project, permission: 'commands.run', command, reason } };
			}
		} else if (!approved && !consent && !risks.every(r => this.permissionsService.hasProjectGrant(project, `risk:${r}`))) {
			// high risk: asked unless every kind of it is always allowed in this project
			return { ...fail(`Not run: this command needs the user's OK (it ${reason}).`), ask: { kind: 'high', project, command, risks, reason } };
		}
		if (this.waits(ctx) && (injection.script !== command || listing)) {
			// CI-217: the 10 s card only when protection would change this result (a protected item is really there)
			const entries = await this.wouldLeaveOut(cls, checked, ctx, injection.script !== command);
			if (entries.length) {
				return this.waitAsk(ctx, entries, g.real, cls.kind === 'read' ? 'read' : 'change');
			}
		}
		// CI-217: git commands that print contents leave the protected locations out by themselves (pathspec excludes)
		// CI-265: without the parts that close programs by name (done by number below)
		const rest = closes.byNumber.length ? withoutKills(command, closes.byNumber) : command;
		const script = rest === command ? injection.script : rest !== undefined ? injectExcludes(rest, classifyCommand(rest, isWindows), excludes).script : undefined;
		if (script === undefined) {
			return fail(`Not run: ${closes.byNumber.map(k => k.text).join('; ')}. Programs are closed by their number only, never by name. Send this part as a command of its own.`);
		}
		let service: ILocalGitService | undefined;
		try {
			service = this.instantiationService.invokeFunction(a => a.get(ILocalGitService));
		} catch {
			service = undefined;
		}
		if (!service) {
			return fail('Commands can only run in the desktop app (the local process service is not available here).');
		}
		const background = args.background === true || args.background === 'true';
		const timeoutSec = background && args.timeout_sec === undefined ? CODING_LIMITS.commandMaxTimeoutSec : commandTimeoutSec(args.timeout_sec);
		const run = this.runStateOf(ctx);
		const parts = slowParts(cls.segments);
		if (!background) {
			// CI-260: said once, before the time is lost
			const tooShort = run.warned.has(`${timeoutSec} ${command}`) ? undefined : run.times.tooShort(parts, timeoutSec);
			if (tooShort) {
				run.warned.add(`${timeoutSec} ${command}`);
				return fail(tooShort);
			}
		} else if ([...run.jobs.values()].filter(j => !j.result).length >= MAX_BACKGROUND_COMMANDS) {
			return fail(`Not started: ${MAX_BACKGROUND_COMMANDS} commands already run in the background. Stop or wait for one of them first.`);
		}
		// AI-60: two windows or servers of the same kind would be in each other's way (said once)
		const same = ctx.byProgram || !parts.length || run.warned.has(`again ${command}`) ? undefined : [...run.jobs.values()].find(j => !j.result && j.silent && j.parts.join('|') === parts.join('|'));
		if (same && await this.stillSilent(same)) {
			run.warned.add(`again ${command}`);
			return fail(stillRunsAlready(same.id, maskSecretsInTextForWeb(same.command).replace(/\s+/g, ' ')));
		}
		const svc = service;
		const waited = background ? undefined : await this.waitForOwn(command, run, svc, ctx, timeoutSec, look, token);
		const env: Record<string, string> = {};
		if (processEnv['PATH']) {
			env['PATH'] = processEnv['PATH'];
		}
		if (ctx.skillFolders?.length) {
			// CI-210: Python writes its cache next to the script, and the folder of a skill cannot be changed
			env['PYTHONDONTWRITEBYTECODE'] = '1';
		}
		// CI-276: the places outside its folders that it names: allowed with the command, else asked for now (once, not after it ran)
		const limit = ctx.limit?.plus(ctx.changeOnce);
		let limited: ILimitedRun | undefined;
		const begun: { job?: ICommandJob } = {};
		if (limit) {
			const home = await this.userHome();
			limited = { action: permissionActionText(RUN_COMMAND_TOOL, { command }), text: command, cwd: g.real, tool: RUN_COMMAND_TOOL, args, mayRead: [...ctx.allowedFolders, ...ctx.readFolders ?? [], ...closedToPrograms(CLOSED_TO_PROGRAMS.filter(id => allowedOnce(ctx.approvedProtected, id)), home)], stopped: () => token.isCancellationRequested || !!begun.job?.stopping };
			const named = kind === 'read' ? [] : await this.namedOutside(cls, g.real, ctx, limit);
			if (named.length) {
				// (a protected location the user allowed for this call, after the identity check, is not asked for again)
				const opened = await Promise.all(named.map(async f => !!await this.permissionsService.protectedHit(f, ctx.allowedFolders, ctx.who, undefined, 'change', ctx.workspaceCode, true) && !await ctx.protectedCheck?.(f, 'change')));
				const ask = outside && (approved || risks.every(r => this.permissionsService.hasProjectGrant(project, `risk:${r}`))) ? [] : named.filter((_f, i) => !opened[i]);
				const first = ask.length ? await limit.askFirst(limited, ask) : { approved: [] };
				if (isApproved(first)) {
					limited = { ...limited, approved: [...first.approved, ...named.filter(f => !ask.includes(f))] };
				} else {
					return first;
				}
			}
		}
		// CI-217 / CI-234: what the excludes or the listing filter really leave out (checked before it runs)
		const leftBefore = injection.script !== command || listing ? await this.wouldLeaveOut(cls, checked, ctx, injection.script !== command) : [];
		const written = kind === 'read' ? undefined : new WrittenMeanwhile(this.fileService);
		const filesNow = async () => {
			// AI-07: also what the command names (node gen.js made.txt): outside a repository nothing else shows a new file
			const inIt = commandTokens(command).filter(t => /[^\\/.]\.\w+$/.test(t) && !/[$`*?{}~]|:\/\//.test(t)).slice(0, MAX_NAMED_FILES).map(t => this.commandPath(checked.cwd, t));
			const compared = ctx.watchedFiles && written ? await this.contentsOf([...(checked.files ?? []), ...ctx.watchedFiles, ...inIt], ctx) : undefined;
			return { compared, repos: compared ? await this.reposBefore(svc, cls, checked, look, ctx) : [] };
		};
		const { compared, repos } = await filesNow().catch(err => {
			written?.stop();
			throw err;
		});
		if (token.isCancellationRequested) {
			written?.stop();
			return fail('Stopped before it ran.');
		}
		if (ctx.commandRunId && !this.commandRuns.has(ctx.commandRunId)) {
			this.commandRuns.set(ctx.commandRunId, new Map());
		}
		const inFiles = (paths: typeof cls.paths) => paths.filter(x => !!CodingToolsService.knownPath(x.path)).map(x => this.commandPath(x.base.reduce((d, b) => this.commandPath(d, b), g.real), CodingToolsService.knownPath(x.path)!));
		const goes = cls.paths.filter(x => x.redirect || x.role === 'write');
		const job: ICommandJob = begun.job = {
			parts, redirects: inFiles(cls.paths.filter(x => x.redirect)), grows: inFiles(goes), ...(goes.some(x => !CodingToolsService.knownPath(x.path)) || cls.segments?.some(x => x.toPipe) ? { hidden: true } : {}),
			id: background ? `bg${++run.lastJob}` : '', opId: generateUuid(), svc, run, command, cwd: g.real, project: project0 ?? g.real, timeoutSec, startedAt: Date.now(), ctx, checked, closed, listing, leftBefore, compared, repos,
			shown: { stdout: '', stderr: '' }, ownFiles: new Map(), ownCommits: new Set(), edited: new Set(), changed: { files: [], commits: [], gone: [], ignored: [] }, finished: Promise.resolve(), grants: NO_GRANTS, ...(written ? { written } : {}), ...(limited ? { limited } : {}), ...(waited ? { waited } : {})
		};
		const own = this.ownWritesOf(ctx);
		const watch = kind === 'read' ? undefined : await own.begin(writeTargetsOf(command, cls, (base, p) => this.commandPath(base.reduce((d, b) => this.commandPath(d, b), g.real), p), CodingToolsService.knownPath));
		// AI-07 / AI-43: its own changes are the files it names. Somebody else may save any other file while it runs.
		const named = filesOfCommand(command, cls);
		ctx.restore?.names(path => named(path) || !!watch?.targets.some(t => t.writes && t.path === path));
		const runIt = async (): Promise<void> => {
			let r: IGitExecResult;
			const beside = [...run.jobs.values()].filter(j => !j.result);
			try {
				// CI-265: right before the rest of the line runs
				job.closedNote = closes.byNumber.length ? await this.closeByNumber(svc, closes.byNumber, ctx, look) : undefined;
				const shell = ctx.shell ?? (isMacintosh ? 'zsh' : 'bash');
				const told = ctx.shell === 'bash' && !isWindows ? tellingWhereItFails(script) : waited ? withoutLeadingSleep(script) : script;
				const run1 = (limit?: IWriteLimit) => svc.execShell(job.opId, {
					shell,
					platformShell: true,
					// AI-07: (a test: when it fails, its shell says at which command)
					script: shell === 'bash' && !isWindows ? withOldPwd(told) : told,
					cwd: g.real,
					env,
					timeoutMs: timeoutSec * 1000,
					maxOutputBytes: CODING_LIMITS.commandKeepBytes,
					keepTail: true,
					follow: ctx.commandRunId ? { runId: ctx.commandRunId } : { keepId: this.centralCommands },
					removeSecretEnv: { keep: ctx.keepEnvNames ?? [] },
					...(limit ? { limit } : {})
				});
				if (!limit || !limited) {
					r = await run1();
				} else if (background) {
					// (what it was stopped at is asked when it is looked at: askForJob)
					r = await run1(await limit.limitFor(limited, job.grants));
				} else {
					const end = await limit.run(limited, run1);
					r = end.result;
					job.limitNote = end.note;
				}
			} catch (err) {
				if (!job.id) {
					if (watch) {
						await own.end(watch, false);
					}
					throw err;
				}
				r = { exitCode: -1, stdout: '', stderr: '', durationMs: Date.now() - job.startedAt, timedOut: false, error: errText(err) };
			}
			if (!r.cancelled && r.exitCode !== -1) {
				run.times.add(parts, r.durationMs, r.timedOut || r.stoppedFor ? 'stopped' : r.exitCode === 0 ? 'passed' : 'failed');
			}
			if (watch) {
				await own.end(watch, r.exitCode !== -1, /\bmktemp\b/.test(command) ? await this.tempPathsIn(r.stdout) : []);
			}
			job.changed = await this.changedByCommand(job);
			job.beside = [...run.jobs.values()].filter(j => j !== job && (beside.includes(j) || j.startedAt >= job.startedAt || (j.moved ?? 0) >= job.startedAt)).map(j => j.id).concat(job.metAnother ? [ANOTHER_RUN] : []);
			for (const other of run.jobs.values()) {
				// what this command did is not what a command in the background did (a test: what changed beside it is left to that one)
				if (other !== job && !other.result && !ctx.byProgram) {
					job.changed.files.forEach(f => other.ownFiles.set(f.path, f.after));
					job.changed.commits.forEach(c => other.ownCommits.add(c.id));
				}
			}
			job.result = r;
		};
		const start = async (): Promise<void> => {
			if (written) {
				written.start();
				[...this.changing].filter(j => j.run !== run && this.inSameFolder(j, job)).forEach(j => { j.metAnother = job.metAnother = true; });
				this.changing.add(job);
			}
			try {
				await runIt();
			} finally {
				written?.stop();
				this.changing.delete(job);
			}
		};
		job.start = start;
		const finished = start();
		if (background) {
			job.finished = finished.catch(() => undefined);
			this.keepJob(job);
			// (a command that fails at once is seen right away)
			await raceTimeout(job.finished, BACKGROUND_FIRST_LOOK_MS);
			return { ...await this.jobResult(job), ...(note ? { note } : {}) };
		}
		const listener = token.onCancellationRequested(() => { svc.cancel(job.opId).catch(() => undefined); });
		job.finished = finished.catch(() => undefined);
		try {
			// (a test of the engine has its time limit: nobody is there who could decide, unless it says who. AI-107)
			const { whenSilent } = ctx as ICodingToolContext & Partial<IToldWhenSilent>;
			while ((!ctx.byProgram || whenSilent) && await this.waitForEnd(job, Infinity, token, whenSilent && SILENT.ms * 2)) {
				if (whenSilent) {
					const goesOn = await raceCancellation(Promise.race([whenSilent(await this.silentSoFar(job)), job.finished.then(() => true)]), token, true);
					if (!goesOn) {
						await svc.cancel(job.opId);
						break;
					}
					continue;
				}
				if ([...run.jobs.values()].filter(j => !j.result).length < MAX_BACKGROUND_COMMANDS) {
					job.id = `bg${++run.lastJob}`;
					job.moved = Date.now();
					this.keepJob(job);
					return { ...await this.jobResult(job), ...(note ? { note } : {}) };
				}
			}
			await finished;
			return { ...await this.commandResult(job, token.isCancellationRequested), ...(note ? { note } : {}) };
		} finally {
			listener.dispose();
		}
	}

	private keepJob(job: ICommandJob): void {
		const { jobs } = job.run;
		jobs.set(job.id, job);
		for (const old of [...jobs.values()].filter(j => j.told).slice(0, -MAX_ENDED_JOBS)) {
			jobs.delete(old.id);
		}
	}

	/** AI-07: the commands of this window that run now and may change files. */
	private readonly changing = new Set<ICommandJob>();

	/** Whether two commands look at the same files for what they changed: the same repository, or one folder in the other. */
	private inSameFolder(a: ICommandJob, b: ICommandJob): boolean {
		const roots = (j: ICommandJob) => j.repos.length ? j.repos.map(r => r.root) : [j.cwd];
		return roots(a).some(x => roots(b).some(y => isInsideFolder(this.path, x, y) || isInsideFolder(this.path, y, x)));
	}

	/** CI-267: the paths in the system's temporary folders that an output names. */
	private async tempPathsIn(output: string): Promise<string[]> {
		const roots = await this.tempFolders();
		return [...new Set(output.split(/[\s'"`:,;()]+/))].filter(t => this.path.isAbsolute(t) && roots.some(r => t.startsWith(r + this.path.sep) && t.length > r.length + 1)).slice(0, 20);
	}

	private async tempFolders(): Promise<string[]> {
		const named = [processEnv['TMPDIR'], processEnv['TEMP'], processEnv['TMP'], ...(isWindows ? [] : ['/tmp', '/var/tmp'])].filter(f => !!f).map(f => this.path.normalize(f!).replace(/[\\/]+$/, ''));
		return [...new Set([...named, ...(await Promise.all(named.map(f => this.realpath(f)))).filter(f => !!f).map(f => f!)])];
	}

	/** CI-267: the end of the files the output of a command goes to: nothing else shows what it did when it was stopped or still runs. */
	private async redirectedOutput(job: ICommandJob, most = 3): Promise<Record<string, string> | undefined> {
		const ctx = this.withOwnWrites(this.protect(job.ctx));
		const out: Record<string, string> = {};
		for (const file of [...new Set(job.redirects)].slice(0, most)) {
			try {
				const r = await resolveAllowedPath(this.path, ctx, file, p => this.realpath(p));
				if (isError(r) || isLikelySecretPath(r.real)) {
					continue;
				}
				const uri = URI.file(r.real);
				const { size, mtime } = await this.fileService.stat(uri);
				if (mtime < job.startedAt - 1500 || !size) {
					continue;
				}
				const position = Math.max(0, size - REDIRECT_END_BYTES);
				const text = (await this.fileService.readFile(uri, { position, length: REDIRECT_END_BYTES })).value.toString();
				// (a first line that is cut could not be checked)
				const clean = await this.cleanOutput(job, { stdout: position ? text.slice(text.indexOf('\n') + 1) : text, stderr: '' });
				out[file] = `${position ? '… [only its end] …\n' : ''}${clean.stdout}`;
			} catch { /* not written yet, or not readable */ }
		}
		return Object.keys(out).length ? out : undefined;
	}

	/** CI-276: what the AI is told about the limit; CI-285: also about a crash its output or the end of the files it wrote to tells of. */
	private async limitNoteOf(job: ICommandJob, output: string): Promise<{ readonly folder_limit?: string }> {
		const files = job.limited && job.redirects.length ? Object.values(await this.redirectedOutput(job, 8) ?? {}) : [];
		const hint = job.limited ? ownSandboxHint([output, ...files].join('\n'), job.result?.exitCode ?? 0) : undefined;
		const note = [job.limitNote, hint && !job.limitNote?.includes(hint) ? hint : undefined].filter(Boolean).join(' ');
		return note ? { folder_limit: note } : {};
	}

	/** CI-267: said once per run: writing the output to a temporary file is not needed. */
	private async redirectTip(job: ICommandJob): Promise<string | undefined> {
		if (!job.redirects.length || job.run.warned.has('redirect')) {
			return undefined;
		}
		const roots = await this.tempFolders();
		if (!job.redirects.some(f => roots.some(r => f.startsWith(r + this.path.sep)))) {
			return undefined;
		}
		job.run.warned.add('redirect');
		return 'No need to send output to a temporary file: without "> file" it is in this result, and all of a long output is in output_file.';
	}

	/**
	 * CI-247 / CI-251: the files and commits a command made, without what the agent itself changed while it ran (CI-260),
	 * and what the user saved or another card wrote meanwhile (AI-07: it would be put back with the work of the command).
	 */
	private async changedByCommand(job: ICommandJob): Promise<ICommandJob['changed']> {
		const files: IFileBeforeAfter[] = [];
		const gone: string[] = [];
		const ignored: string[] = [];
		const commits: ICommitMade[] = [];
		const listed: string[] = [];
		try {
			for (const [path, before] of job.compared ?? []) {
				const now = await this.contentForDiff(path, undefined, NO_FILE_TEXT);
				// (a folder that was there and is gone is told, also one git says nothing of. One that is new is told by its files)
				const after = now === NO_FILE_TEXT && before !== now ? undefined : now;
				if (after !== before) {
					files.push({ path, before, after });
				}
			}
			const look = job.repos.length ? await this.lookupFor(job.project, job.ctx) : undefined;
			for (const repo of job.repos) {
				const isProtected = this.outputTest(look!, job.checked.cwd, repo.root);
				const known = new Set(job.compared?.keys());
				const found = await this.changedInRepo(job.svc, repo, isProtected, known, job.ctx);
				const unlisted = await this.ignoredSince(job.svc, repo, isProtected, known, job.ctx);
				gone.push(...unlisted.gone);
				ignored.push(...unlisted.changed);
				files.push(...found.files);
				commits.push(...found.commits);
				listed.push(...found.listed);
			}
		} catch (err) {
			if (!job.id) {
				throw err;
			}
		}
		// (a folder of which git told the files: only what is in its place now is left to tell)
		const told = files.flatMap(f => f.before !== NO_FILE_TEXT || !listed.some(p => p !== f.path && isInsideFolder(this.path, p, f.path)) ? [f] : f.after === undefined ? [] : [{ path: f.path, before: undefined, after: f.after }]);
		const isOwn = (path: string, isGone: boolean) => job.ownFiles.has(path) || !!job.written?.has(this.path, path, isGone);
		return { gone: gone.filter(p => !isOwn(p.replace(/\/$/, ''), true)), ignored: ignored.filter(p => !isOwn(p, false)), files: told.filter(f => job.ownFiles.has(f.path) ? job.ownFiles.get(f.path) !== f.after : !job.written?.has(this.path, f.path, f.after === undefined)), commits: commits.filter(c => !job.ownCommits.has(c.id)) };
	}

	/** The output of a command without what comes from protected locations (CI-217, asked anew for every look) and with secrets masked. */
	private async cleanOutput(job: ICommandJob, r: Pick<IGitExecResult, 'stdout' | 'stderr'>): Promise<{ readonly stdout: string; readonly stderr: string; readonly leftOut: Set<string>; readonly isProtected: ProtectedPathTest }> {
		const { checked, closed, listing } = job;
		const look = await this.lookupFor(job.project, job.ctx);
		const leftOut = new Set<string>(job.leftBefore);
		const isProtected = this.outputTest(look, checked.cwd, checked.repo, leftOut);
		// CI-253: ls prints the names of the folder it was given
		const test: ProtectedPathTest = (t, from, suffix) => isProtected(t, from, suffix) || (!suffix && closed.some(c => (checked.folders ?? []).some(f => closedPathOf(this.path, [c], this.path.resolve(f, t)))));
		const clean = (text: string) => maskSecretsInTextForWeb(filterProtectedOutput(text, test, { listing }).text);
		return { stdout: clean(r.stdout), stderr: clean(r.stderr), leftOut, isProtected };
	}

	/** The result of a command that ended. */
	private async commandResult(job: ICommandJob, stopped: boolean): Promise<ICodingToolRun> {
		const { ctx, command } = job;
		const r = job.result!;
		const cancelled = r.cancelled || stopped;
		const { stdout, stderr, leftOut, isProtected } = await this.cleanOutput(job, r);
		// CI-257: what the command left running; its command line is masked like the output
		const label = (p: IStartedProcess): string => {
			const masked = maskSecretsInTextForWeb(p.command);
			const names = masked.split(/[\s=:]+/).some(w => w && (isLikelySecretPath(w) || !!commandNamesNeverReadable(w) || !!filterProtectedOutput(w, isProtected).dropped));
			const text = shortProcessLabel({ name: p.name, command: masked }, !names);
			this.commandRuns.get(ctx.commandRunId ?? '')?.set(`${p.pid}|${p.startedAt}`, text);
			return text;
		};
		const processes = commandProcessesNote(r, label, !!ctx.commandRunId);
		const all = formatCommandResult({ ...r, stdout, stderr, cancelled }, command, job.cwd, job.timeoutSec);
		const file = await this.saveOutput(job, stdout, stderr, r.stoppedFor ? 'stopped by AnyAgent' : String(all.status));
		const fresh = job.id ? this.freshOutput(job, stdout, stderr) : undefined;
		const redirected = r.timedOut || cancelled || r.stoppedFor ? await this.redirectedOutput(job) : undefined;
		const tip = await this.redirectTip(job);
		const data: Record<string, unknown> = {
			...formatCommandResult({ ...r, stdout, stderr, cancelled }, command, job.cwd, job.timeoutSec, file),
			...(fresh ?? {}),
			...(job.protectedOutput ? { output_file: PROTECTED_NOT_RECORDED } : {}),
			...(job.id ? { background_id: job.id, ...(cancelled ? { status: 'stopped as you asked' } : {}) } : {}),
			...(redirected ? { output_in_files: redirected } : {}),
			...(tip ? { tip } : {}),
			...(r.timedOut ? { advice: timeLimitAdvice(r, !!redirected) } : {}),
			...(job.edited.size ? { changed_meanwhile: `While it ran you changed ${[...job.edited].slice(-5).join(', ')}: it may have used the older version.` } : {}),
			...(job.waited ? { waited: job.waited } : {}),
			...await this.limitNoteOf(job, `${stdout}\n${stderr}`),
			...(job.closedNote ? { closed_programs: job.closedNote } : {}),
			...(processes ? { processes } : {}),
			// CI-263: memory and CPU of its programs when they stand out, a crash, a stop to protect this computer
			...commandUseFields({ ...r, cancelled }, p => label({ ...p, startedAt: 0 }), isMacintosh)
		};
		leftOut.delete('');
		leftOut.delete(CLOSED_ENTRY);
		// (a command in the background is looked at more than once: what it changed is told once)
		const { files, commits, gone, ignored } = job.told ? { files: [], commits: [], gone: [], ignored: [] } : job.changed;
		// AI-49 (nobody has a copy of these. That one changed is said once in a conversation, for a log changes with every command; a test has no reader)
		const reader = `${CodingToolsService.runKey(job.ctx)}|${job.ctx.reader ?? ''}|`;
		const fresher = job.ctx.byProgram ? [] : ignored.filter(p => !job.run.toldIgnored.has(reader + p));
		fresher.forEach(p => job.run.toldIgnored.add(reader + p));
		const them = (list: readonly string[]) => list.length > 1 ? 'them' : 'it';
		if (gone.length || fresher.length) {
			data.ignored_by_git = [
				gone.length ? `Gone since this command began: ${someNames(gone, 5)}. Git ignores ${them(gone)}, so nobody has a copy.` : '',
				fresher.length ? `Changed while this ran: ${someNames(fresher, 5)}, by this command or by somebody else (nobody can tell). Git ignores ${them(fresher)}, so there is no copy of how ${fresher.length > 1 ? 'they were' : 'it was'}.` : ''
			].filter(Boolean).join(' ');
		}
		const missed = gone.filter(p => !IS_MADE_AGAIN.test(p)).map(p => p.replace(/\/$/, ''));
		const told = job.told;
		job.told = true;
		return { text: JSON.stringify(data, undefined, 2), isError: false, ...(told ? {} : { command: { command, cwd: job.cwd, exitCode: r.exitCode, status: String(data.status) } }), ...(files.length ? { commandFiles: files } : {}), ...(missed.length ? { gone: missed } : {}), ...(files.length && job.beside?.length ? { beside: job.beside } : {}), ...(commits.length ? { commits } : {}), ...(leftOut.size ? { leftOut: [...leftOut] } : {}) };
	}

	// ----- CI-260: commands in the background -----

	/** What the runs keep about their commands: by run, and one for Agent Central's chats of this window. */
	private readonly runStates = new Map<string, IRunState>();

	private runStateOf(ctx: ICodingToolContext): IRunState {
		const key = ctx.commandRunId ?? CENTRAL_RUN;
		let run = this.runStates.get(key);
		if (!run) {
			run = { jobs: new Map(), lastJob: 0, files: [], lastFile: 0, times: new CommandTimes(), warned: new Set(), toldIgnored: new Set() };
			this.runStates.set(key, run);
		}
		return run;
	}

	/** CI-264: whether the output of a command holds something protected, also when the user allowed it: then it is in no file. */
	private async showsProtected(job: ICommandJob, output: string): Promise<boolean> {
		return job.protectedOutput ||= !!job.ctx.approvedProtected?.length || await new RunLogProtection({
			permissions: this.permissionsService, fileService: this.fileService, context: () => job.ctx, mayShowProtected: (tool, args, ctx) => this.mayShowProtected(tool, args, ctx)
		}).judge({ tool: RUN_COMMAND_TOOL, args: { command: job.command, cwd: job.cwd }, result: output });
	}

	/** Keeps the whole (filtered, masked) output in a file of the run; undefined: short enough to be in the result, or not kept. */
	private async saveOutput(job: ICommandJob, stdout: string, stderr: string, status: string): Promise<string | undefined> {
		if (!job.id && stdout.length + stderr.length < OUTPUT_FILE_MIN_CHARS) {
			return undefined;
		}
		const run = job.run;
		try {
			if (await this.showsProtected(job, `${stdout}\n${stderr}`)) {
				if (job.file) {
					// (an earlier look at it showed nothing protected yet)
					const old = job.file;
					job.file = undefined;
					run.files.splice(run.files.indexOf(old), 1);
					await this.fileService.del(URI.file(old));
				}
				return undefined;
			}
			const folder = await (run.folder ??= job.svc.createCommandOutputFolder());
			job.file ??= this.path.join(folder, `${++run.lastFile}.log`);
			await this.fileService.writeFile(URI.file(job.file), VSBuffer.fromString(outputFileText(maskSecretsInTextForWeb(job.command), job.cwd, status, stdout, stderr)));
			if (!run.files.includes(job.file)) {
				run.files.push(job.file);
				if (run.files.length > MAX_OUTPUT_FILES) {
					await this.fileService.del(URI.file(run.files.shift()!));
				}
			}
			return job.file;
		} catch {
			return undefined; // the result has the start and the end of it
		}
	}

	private freshOutput(job: ICommandJob, stdout: string, stderr: string): { readonly stdout: string; readonly stderr: string } {
		const fresh = { stdout: newOutput(job.shown.stdout, stdout, CODING_LIMITS.commandStdoutChars).text, stderr: newOutput(job.shown.stderr, stderr, CODING_LIMITS.commandStderrChars).text };
		job.shown = { stdout, stderr };
		return fresh;
	}

	/** CI-276: a command in the background that was stopped outside the folders of the run: asked for now; allowed, it runs again under its number. Nobody is asked for one that is to be stopped. */
	private async askForJob(job: ICommandJob, stop: boolean): Promise<void> {
		const limit = job.ctx.limit?.plus(job.ctx.changeOnce);
		// (one that was waited for first is asked for by itself, but not when it was stopped: IAiRunLimit.run)
		if (!limit || !job.limited || !job.start || !job.result || (job.moved && !job.stopping)) {
			return;
		}
		stop ||= !!job.stopping;
		const end = await limit.settle(job.limited, job.result, job.grants, stop);
		const blocked = stop ? [...new Set(job.result.blocked?.flatMap(b => b.path ? [b.path] : []))] : [];
		job.limitNote = [blocked.length ? `It wanted to ${changeWords(blocked)}, and that is outside the folders this run may change. The user was not asked, for it was to be stopped.` : '', end.note].filter(Boolean).join(' ') || undefined;
		if (end.again) {
			job.grants = end.again;
			job.result = undefined;
			job.shown = { stdout: '', stderr: '' };
			job.limitNote = 'The user allowed it, so this one command runs again. Work that was done before stays.';
			job.finished = job.start().catch(() => undefined);
			await raceTimeout(job.finished, BACKGROUND_FIRST_LOOK_MS);
		}
	}

	/** A look at a command in the background: its result when it ended, else what it printed since the last look. */
	private async jobResult(job: ICommandJob, stop = false): Promise<ICodingToolRun> {
		if (job.result && !job.told) {
			await this.askForJob(job, stop);
		}
		if (job.result) {
			return this.commandResult(job, false);
		}
		const r = await job.svc.commandOutput(job.opId).catch(() => undefined) ?? { stdout: '', stderr: '', durationMs: Date.now() - job.startedAt };
		const { stdout, stderr, leftOut } = await this.cleanOutput(job, { stdout: wholeLines(r.stdout), stderr: wholeLines(r.stderr) });
		const status = 'running in the background';
		const file = await this.saveOutput(job, stdout, stderr, status);
		leftOut.delete('');
		leftOut.delete(CLOSED_ENTRY);
		const redirected = await this.redirectedOutput(job);
		const last = await this.lastNews(job, r);
		const silent = job.silent && r.idle && last <= job.silent.at ? { idle: r.idle, next: job.silent.next, label: this.programLabel(await this.lookupFor(job.project, job.ctx)) } : undefined;
		const run = ok({
			background_id: job.id, command: job.command, status,
			running_for_sec: Math.round(r.durationMs / 1000), time_limit_sec: job.timeoutSec,
			...(r.lastOutputMs !== undefined ? { last_output_sec_ago: Math.round((r.durationMs - r.lastOutputMs) / 1000) } : {}),
			...(file || job.protectedOutput ? { output_file: file ?? PROTECTED_NOT_RECORDED } : {}),
			...this.freshOutput(job, stdout, stderr),
			...(redirected ? { output_in_files: redirected } : {}),
			...await this.limitNoteOf(job, `${stdout}\n${stderr}`),
			...(silent ? { may_hang: mayHang(Date.now() - last, silent.idle.map(p => `pid ${p.pid} (${silent.label({ ...p, ppid: 0, pgid: 0, start: '', of: 'run' })})`), job.hidden) } : {}),
			next: silent ? silentAdvice(job.id, !!job.moved && !job.lookedAt, silent.next) : `Go on with other work. Later: background_id "${job.id}" with wait_sec waits for its end, with stop: true stops it. ${job.ctx.commandRunId ? 'It is stopped when this run ends.' : 'It is stopped at its time limit or when this window closes.'}`
		});
		job.lookedAt = true;
		return leftOut.size ? { ...run, leftOut: [...leftOut] } : run;
	}

	/**
	 * AI-60: waits until the command ended, `ms` are over or Stop came. True: earlier, for it may hang: it was silent for a
	 * minute (`first`; then for 2, 4, 8 ...), and its programs use almost no CPU. Where the CPU is not known it is never said.
	 */
	private async waitForEnd(job: ICommandJob, ms: number, token: CancellationToken, first = SILENT.ms): Promise<boolean> {
		const until = Date.now() + ms;
		let ended = false;
		const end = job.finished.then(() => { ended = true; });
		for (let next = Math.max(0, first - (Date.now() - job.startedAt)); ;) {
			await raceCancellation(raceTimeout(end, Math.min(next, until - Date.now())), token);
			if (ended || job.result || token.isCancellationRequested || Date.now() >= until) {
				return false;
			}
			const so = await job.svc.commandOutput(job.opId).catch(() => undefined);
			const last = so ? await this.lastNews(job, so) : Date.now();
			const now = Date.now();
			if (job.silent && last > job.silent.at) {
				job.silent = undefined;
			}
			const wanted = job.silent?.next ?? first;
			// (after something new it is a minute again)
			next = now - last < wanted ? Math.min(wanted - (now - last), SILENT.ms) : SILENT.lookMs;
			if (now - last >= wanted && so?.idle && !ended) {
				let again = wanted * 2;
				while (again <= now - last) {
					again *= 2;
				}
				job.silent = { at: now, ms: now - last, next: again };
				return true;
			}
		}
	}

	/** AI-107: what a command that is silent printed so far. (Nothing of it counts as shown: its result has all of it.) */
	private async silentSoFar(job: ICommandJob): Promise<ISilentCommand> {
		const r: ICommandOutputSoFar = await job.svc.commandOutput(job.opId).catch(() => undefined) ?? { stdout: '', stderr: '', durationMs: Date.now() - job.startedAt };
		const { stdout, stderr } = await this.cleanOutput(job, { stdout: wholeLines(r.stdout), stderr: wholeLines(r.stderr) });
		const label = this.programLabel(await this.lookupFor(job.project, job.ctx));
		return {
			stdout, stderr, files: await this.redirectedOutput(job), ms: Date.now() - job.startedAt, nextMs: job.silent?.next ?? SILENT.ms * 2,
			why: mayHang(Date.now() - await this.lastNews(job, r), (r.idle ?? []).map(p => `pid ${p.pid} (${label({ ...p, ppid: 0, pgid: 0, start: '', of: 'run' })})`), job.hidden)
		};
	}

	/** When a running command printed something last, or wrote into a file its output goes to (of the file only the time is looked at). */
	private async lastNews(job: ICommandJob, so: ICommandOutputSoFar): Promise<number> {
		const printed = Date.now() - so.durationMs + (so.lastOutputMs ?? 0);
		return Math.max(printed, ...await Promise.all([...new Set(job.grows)].slice(0, 8).map(f => this.fileService.stat(URI.file(f)).then(s => s.mtime, () => 0))));
	}

	/** Whether a command that was found silent still is: it may work again, and nobody looked since. */
	private async stillSilent(job: ICommandJob): Promise<boolean> {
		const so = await job.svc.commandOutput(job.opId).catch(() => undefined);
		if (job.result || !job.silent || !so?.idle || await this.lastNews(job, so) > job.silent.at) {
			job.silent = undefined;
		}
		return !!job.silent;
	}

	/** anyagent_run_command with background_id: look, wait or stop. The command itself was checked when it started. */
	private async lookAtJob(args: Record<string, unknown>, ctx: ICodingToolContext, token: CancellationToken): Promise<ICodingToolRun> {
		const jobs = this.runStates.get(ctx.commandRunId ?? CENTRAL_RUN)?.jobs;
		const job = jobs?.get(String(args.background_id).trim());
		if (!job) {
			return fail(`No command "${String(args.background_id)}" runs in the background. ${jobs?.size ? `Known: ${[...jobs.keys()].join(', ')}.` : 'Start one with command and background: true.'}`);
		}
		const stop = args.stop === true || args.stop === 'true';
		if (!job.result) {
			if (stop) {
				job.stopping = true;
				await job.svc.cancel(job.opId);
				await raceTimeout(job.finished, STOP_WAIT_MS);
			} else {
				const wait = args.wait_sec === undefined ? DEFAULT_LOOK_WAIT_SEC : Math.min(CODING_LIMITS.commandMaxTimeoutSec, Math.max(0, Number(args.wait_sec) || 0));
				await this.waitForEnd(job, wait * 1000, token);
			}
		}
		return this.jobResult(job, stop);
	}

	/**
	 * CI-275: "sleep 230; tail out.txt" while something of this run works in the background: waited here, and only until one
	 * of them ends (not at all when one ended and the agent does not know yet). The words for the result; undefined: nothing
	 * of this run is in the background, or it is no such wait: the shell sleeps.
	 */
	private async waitForOwn(command: string, run: IRunState, svc: ILocalGitService, ctx: ICodingToolContext, limitSec: number, look: IProtectedLookup, token: CancellationToken): Promise<string | undefined> {
		const asked = leadingSleep(command);
		if (asked === undefined) {
			return undefined;
		}
		const started = Date.now();
		const words = (ended: string) => `${Math.round((Date.now() - started) / 1000)} s instead of ${asked} s: ${ended}. A wait with background_id and wait_sec ends with the command too.`;
		const jobs = [...run.jobs.values()];
		const endOf = (j: ICommandJob) => `${j.id} ${j.result!.timedOut ? 'was stopped at its time limit' : `ended with exit code ${j.result!.exitCode}`}`;
		const known = jobs.filter(j => j.result && !j.told && !j.announced);
		if (known.length) {
			return words(`${known.map(endOf).join(', ')} before this call`);
		}
		const going = jobs.filter(j => !j.result);
		const own = async () => {
			try {
				return (await svc.runningPrograms(ctx.commandRunId ?? this.centralCommands))?.filter(p => p.of === 'run') ?? [];
			} catch {
				return [];
			}
		};
		// (without the programs below another one of them: a test starts and closes many while it runs)
		const all = going.length ? [] : await own();
		const programs = all.filter(p => !all.some(o => o.pid === p.ppid));
		if (!going.length && !programs.length) {
			return undefined;
		}
		const until = started + Math.min(asked, limitSec) * 1000;
		let gone: readonly IRunningProgram[] = [];
		const oneEnded = async () => {
			if (going.length) {
				await Promise.race(going.map(j => j.finished));
				return;
			}
			while (!token.isCancellationRequested && Date.now() < until && !gone.length) {
				await timeout(Math.min(OWN_PROGRAMS_LOOK_MS, Math.max(0, until - Date.now())));
				const now = new Set((await own()).map(p => `${p.pid}|${p.start}`));
				gone = programs.filter(p => !now.has(`${p.pid}|${p.start}`));
			}
		};
		await raceCancellation(raceTimeout(oneEnded(), Math.max(0, until - Date.now())), token);
		const ended = going.filter(j => j.result);
		if (ended.length) {
			return words(ended.map(endOf).join(', '));
		}
		if (gone.length) {
			const label = this.programLabel(look);
			return words(`${gone.map(p => `pid ${p.pid} (${label(p)})`).join(', ')} ended`);
		}
		return `${Math.round((Date.now() - started) / 1000)} s: ${going.length ? `${going.map(j => j.id).join(', ')} still ${going.length === 1 ? 'runs' : 'run'}` : `pid ${programs.map(p => p.pid).join(', ')} still ${programs.length === 1 ? 'runs' : 'run'}`}.`;
	}

	/** Changes the agent makes while a command runs in the background are not the command's. */
	private noteOwnChange(ctx: ICodingToolContext, file: IFileBeforeAfter): void {
		for (const job of this.runStates.get(ctx.commandRunId ?? CENTRAL_RUN)?.jobs.values() ?? []) {
			if (!job.result) {
				job.ownFiles.set(file.path, file.after);
				job.edited.add(this.rel(job.project, file.path));
			}
		}
	}

	/** The commands in the background that ended since: said once with the result of another call. */
	private withEndedJobs(ctx: ICodingToolContext, r: ICodingToolRun): ICodingToolRun {
		const ended = [...this.runStates.get(ctx.commandRunId ?? CENTRAL_RUN)?.jobs.values() ?? []].filter(j => j.result && !j.told && !j.announced);
		if (!ended.length || r.ask || ctx.byProgram) {
			return r;
		}
		try {
			const data = JSON.parse(r.text);
			ended.forEach(j => j.announced = true);
			return { ...r, text: JSON.stringify({ ...data, background_ended: `${ended.map(j => `${j.id} (${j.result!.timedOut ? 'stopped at its time limit' : `exit code ${j.result!.exitCode}`})`).join(', ')}: see it with background_id.` }, undefined, 2) };
		} catch {
			return r;
		}
	}

	/** CI-263: programs of this run in the background that use very much, or were stopped to protect this computer: said once. */
	private async withProgramNews(ctx: ICodingToolContext, r: ICodingToolRun): Promise<ICodingToolRun> {
		if (r.ask || ctx.byProgram || !(ctx.commandRunId ? this.commandRuns.has(ctx.commandRunId) : this.runStates.has(CENTRAL_RUN))) {
			return r;
		}
		try {
			const data = JSON.parse(r.text);
			const news = await this.instantiationService.invokeFunction(a => a.get(ILocalGitService)).programNews(ctx.commandRunId ?? this.centralCommands);
			return news ? { ...r, text: JSON.stringify({ ...data, background_programs: await this.newsText(news, ctx) }, undefined, 2) } : r;
		} catch {
			return r;
		}
	}

	private async newsText(news: IProgramNews, ctx: ICodingToolContext): Promise<string> {
		const label = this.programLabel(await this.lookupFor(ctx.allowedFolders[0] ?? '', ctx));
		return programNewsText(news, p => label({ ...p, ppid: 0, pgid: 0, start: '', of: 'run' }));
	}

	/** Stops what a run still has in the background; the sentence for its log. */
	private async endJobs(key: string): Promise<string | undefined> {
		const running = [...this.runStates.get(key)?.jobs.values() ?? []].filter(j => !j.result);
		this.runStates.delete(key);
		// (nobody is asked for one that is stopped here)
		running.forEach(j => { j.stopping = true; });
		await Promise.all(running.map(j => j.svc.cancel(j.opId).catch(() => undefined)));
		return running.length ? `Stopped ${running.length} command${running.length === 1 ? '' : 's'} still running in the background: ${running.map(j => { const c = maskSecretsInTextForWeb(j.command).replace(/\s+/g, ' '); return c.length > 80 ? `${c.slice(0, 80)}...` : c; }).join('; ')}.` : undefined;
	}
}
