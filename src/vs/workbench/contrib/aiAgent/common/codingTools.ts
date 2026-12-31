/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import type { VSBuffer } from '../../../../base/common/buffer.js';
import { LcsDiff } from '../../../../base/common/diff/diff.js';
import { IPath } from '../../../../base/common/path.js';
import { IAccessRefusal } from './aiAgentAccessRefusal.js';
import { projectMapEnabled, projectMapGuidance } from './projectMapTools.js';
import type { IAiRunLimit } from './aiRunLimit.js';
import { editLoosely } from './looseMatch.js';
import type { IRestoreWatch } from './restorePoints.js';

/*
 * CI-188 (ANYAG-0829): the file and command tools an AI can write code with. ONE implementation, shared by the
 * AI Agent card (its "Files" / "Commands" permissions) and Agent Central (its "Files and commands" setting); both
 * give the same allowed folders and get the same results (browser/codingToolsService.ts runs them). This file holds the
 * pure parts: the tool definitions, the path guard (inside an allowed folder after realpath, never a likely-secret
 * file), the edit matching, the output shortening and the diff of a changed file.
 */

export const LIST_FILES_TOOL = 'anyagent_list_files';
export const READ_FILE_TOOL = 'anyagent_read_file';
export const SEARCH_FILES_TOOL = 'anyagent_search_files';
/** AI-35: a picture file as the model sees it. */
export const LOOK_AT_IMAGE_TOOL = 'anyagent_look_at_image';
export const WRITE_FILE_TOOL = 'anyagent_write_file';
export const EDIT_FILE_TOOL = 'anyagent_edit_file';
export const DELETE_FILE_TOOL = 'anyagent_delete_file';
/** CI-297: lines copied or moved by their numbers. */
export const COPY_LINES_TOOL = 'anyagent_copy_lines';
export const RUN_COMMAND_TOOL = 'anyagent_run_command';
/** AI-07: among the commands that ran beside one (ICodingToolRun.beside): one of another card or chat. */
export const ANOTHER_RUN = 'another run';
/** The number a command call got that goes on in the background (AI-60: also one that was not started there). */
export const backgroundIdOf = (args: Readonly<Record<string, unknown>> | undefined, result: string) => typeof args?.command === 'string' && !args.background_id ? /"background_id": "([^"]+)"/.exec(result)?.[1] : undefined;

export type CodingPermission = 'files.read' | 'files.create' | 'files.change' | 'files.delete' | 'commands.run';

/** One coding tool: what the model reads (description, schema) and the line of the system prompts. */
export interface ICodingToolDef {
	readonly id: string;
	readonly displayName: string;
	/** The permission of the AI Agent card that gives it (write_file and copy_lines need files.create or files.change: see writePermissionFor). */
	readonly permissions: readonly CodingPermission[];
	/** Plain words on what the code does (the model's tool description; keep it short). */
	readonly description: string;
	/** One line for the tool list of a system prompt. */
	readonly use: string;
	readonly inputSchema: object;
	/** The tool changes files or runs something. */
	readonly changes: boolean;
}

/** Limits of the tools (the results stay below the agent loop's tool result cap, so nothing is cut there). */
export const CODING_LIMITS = {
	listMaxEntries: 400,
	listDefaultDepth: 3,
	listMaxDepth: 12,
	readMaxLines: 2000,
	readMaxChars: 16000,
	/**
	 * ... and as JSON, where a quote, a tab and a line break take two characters: with the path and the notes less than a card
	 * gives the model of one result (AI_AGENT_TOOL_RESULT_LIMIT), so that it gets every line it is told of.
	 */
	readMaxJsonChars: 18500,
	/** A file larger than this is never read whole (start_line / end_line still work on it up to readHardMaxBytes). */
	readHardMaxBytes: 20 * 1024 * 1024,
	/** A picture as it is sent, in base64. */
	pictureMaxBase64: 5_000_000,
	searchMaxMatches: 150,
	searchLineChars: 240,
	searchMaxFiles: 20000,
	writeMaxChars: 2 * 1024 * 1024,
	commandDefaultTimeoutSec: 120,
	commandMaxTimeoutSec: 1800,
	/** Characters of a command's output the model gets: stdout and stderr, each its start and its end. */
	commandStdoutChars: 12000,
	commandStderrChars: 4000,
	/** Bytes the runner keeps per stream (start and end). */
	commandKeepBytes: 2 * 1024 * 1024,
	/** Characters of a file's diff kept for the card. */
	diffMaxChars: 30000
} as const;

/** Folders list_files and search_files skip unless asked (include_hidden_build_folders). */
export const DEFAULT_SKIPPED_FOLDERS: readonly string[] = ['.git', 'node_modules', 'out'];

const PATH_DESC = 'Absolute path, or a path relative to the first allowed folder.';

export const CODING_TOOL_DEFS: readonly ICodingToolDef[] = [
	{
		id: LIST_FILES_TOOL, displayName: 'List Files', permissions: ['files.read'], changes: false,
		description: `Lists the files and folders under a folder (one you may read), depth-first, as "path/" for folders and "path (size)" for files. To find a file by its name at any depth, use glob. Skips ${DEFAULT_SKIPPED_FOLDERS.join(', ')} unless include_skipped is true. At most ${CODING_LIMITS.listMaxEntries} entries; then it says how many more there are.`,
		use: 'List files and folders under a folder, or find files by name at any depth (glob).',
		inputSchema: {
			type: 'object',
			properties: {
				folder: { type: 'string', description: `The folder. ${PATH_DESC} Default: the first allowed folder.` },
				glob: { type: 'string', description: 'Only files whose path (relative to folder) matches this glob, e.g. "**/name.ts" (at any depth) or "src/**".' },
				depth: { type: 'number', description: `How many folder levels to go down (1 = only the folder itself). Default ${CODING_LIMITS.listDefaultDepth} (with glob: all), at most ${CODING_LIMITS.listMaxDepth}.` },
				include_skipped: { type: 'boolean', description: `true: also go into ${DEFAULT_SKIPPED_FOLDERS.join(', ')}.` }
			}
		}
	},
	{
		id: READ_FILE_TOOL, displayName: 'Read File', permissions: ['files.read'], changes: false,
		description: `Reads a text file and returns its lines numbered "N: text". Optional start_line / end_line (1-based, inclusive), or symbol: the name of a function / class / method of the file, to read exactly that. Returns at most ${CODING_LIMITS.readMaxLines} lines or ${CODING_LIMITS.readMaxChars} characters; then it says which start_line reads the rest, and for a large file read without a range it adds the file's outline. Binary files and likely-secret files (.env, keys, ...) are refused.`,
		use: 'Read a text file with numbered lines (optional line range).',
		inputSchema: {
			type: 'object',
			properties: {
				path: { type: 'string', description: `The file. ${PATH_DESC}` },
				start_line: { type: 'number', description: 'First line to return (1-based). Default 1.' },
				end_line: { type: 'number', description: 'Last line to return (inclusive). Default: as many as fit.' },
				symbol: { type: 'string', description: 'Read one whole function, class or method by its name (e.g. "parseOrder" or "OrderService.submit") instead of a line range.' }
			},
			required: ['path']
		}
	},
	{
		id: SEARCH_FILES_TOOL, displayName: 'Search Files', permissions: ['files.read'], changes: false,
		description: `Searches the text of the files under a folder and returns "path:line: text" for each matching line (at most ${CODING_LIMITS.searchMaxMatches}). query is plain text unless is_regex is true. Uses ripgrep when available. Skips ${DEFAULT_SKIPPED_FOLDERS.join(', ')}, binary files and likely-secret files.`,
		use: 'Search file contents for text or a regex; returns path:line: text.',
		inputSchema: {
			type: 'object',
			properties: {
				query: { type: 'string', description: 'The text (or regular expression with is_regex) to find.' },
				is_regex: { type: 'boolean', description: 'true: query is a regular expression.' },
				case_sensitive: { type: 'boolean', description: 'true: match upper / lower case exactly. Default false.' },
				folder: { type: 'string', description: `The folder to search, or one file. ${PATH_DESC} Default: the first allowed folder.` },
				glob: { type: 'string', description: 'Only files that match this glob: a name ("*.py", at any depth) or a path relative to folder ("src/**/*.py").' }
			},
			required: ['query']
		}
	},
	{
		id: LOOK_AT_IMAGE_TOOL, displayName: 'Look at Image', permissions: ['files.read'], changes: false,
		description: 'Shows you a picture file (png, jpg, gif, webp): a screenshot, a drawing, a photo. You see it right after the result, made smaller when it is large. area: only this part, larger, for small text and details. This is the only way to see a picture: opening it with a command shows it to the user, not to you. Say what you see only after you looked.',
		use: 'See a picture file yourself (a screenshot, a drawing), or a part of it larger.',
		inputSchema: {
			type: 'object',
			properties: {
				path: { type: 'string', description: `The picture. ${PATH_DESC}` },
				area: {
					type: 'object', description: 'Only this part of it, in pixels of the picture (its size is in the result).',
					properties: { x: { type: 'number' }, y: { type: 'number' }, width: { type: 'number' }, height: { type: 'number' } }
				}
			},
			required: ['path']
		}
	},
	{
		id: WRITE_FILE_TOOL, displayName: 'Write File', permissions: ['files.create', 'files.change'], changes: true,
		description: 'Writes the whole content of a file: creates it (and its missing parent folders) or replaces an existing file completely (read all of it first: a file you have not read as it is now is not replaced). A new file needs the "Create files" permission, replacing one "Change files". To change part of a file use anyagent_edit_file. Names new syntax errors. Text that already exists elsewhere (another file, a section of one, a ticket field, a chat message): content {"copy": {...}} pastes it verbatim (see the COPY rule).',
		use: 'Create a file or replace a file\'s whole content (creates parent folders).',
		inputSchema: {
			type: 'object',
			properties: {
				path: { type: 'string', description: `The file. ${PATH_DESC}` },
				content: { type: 'string', description: 'The complete new content of the file.' }
			},
			required: ['path', 'content']
		}
	},
	{
		id: EDIT_FILE_TOOL, displayName: 'Edit File', permissions: ['files.change'], changes: true,
		description: 'Replaces old_text with new_text in an existing file. Copy old_text exactly from the file (spaces and line breaks too); it must occur exactly once, unless replace_all is true. With a small slip the only place that fits is changed and not_exact says so; otherwise nothing is changed and the error says why. Read the file first. The result shows the lines around the change, new syntax errors and functions that are gone. A long new_text that exists elsewhere: {"copy": {...}} (see the COPY rule).',
		use: 'Replace an exact, unique piece of text in a file (or every match with replace_all).',
		inputSchema: {
			type: 'object',
			properties: {
				path: { type: 'string', description: `The file. ${PATH_DESC}` },
				old_text: { type: 'string', description: 'The exact text to replace (include enough lines around it to make it unique).' },
				new_text: { type: 'string', description: 'The text to put in its place.' },
				replace_all: { type: 'boolean', description: 'true: replace every match of old_text.' }
			},
			required: ['path', 'old_text', 'new_text']
		}
	},
	{
		id: COPY_LINES_TOOL, displayName: 'Copy Lines', permissions: ['files.change', 'files.create'], changes: true,
		description: 'Copies whole lines by their numbers to another place, in the same file or another one, without writing them again; move: true takes them out of the old place. The source of a copy is not changed. Read the lines first: the numbers must be the ones they have now. Example: lines 10 to 25 of a.ts after line 3 of b.ts: {"from_path": "a.ts", "from_line": 10, "to_line": 25, "to_path": "b.ts", "after_line": 3}.',
		use: 'Copy or move whole lines by their numbers, within a file or to another file.',
		inputSchema: {
			type: 'object',
			properties: {
				from_path: { type: 'string', description: `The file with the lines. ${PATH_DESC}` },
				from_line: { type: 'integer', description: 'The first line to copy.' },
				to_line: { type: 'integer', description: 'The last line to copy (this one too).' },
				to_path: { type: 'string', description: 'The file they go to (the same one, another one, or a new one).' },
				after_line: { type: 'integer', description: 'Put them after this line of to_path (0: at the start). Not needed for a new file.' },
				replace_from: { type: 'integer', description: 'Instead of after_line: put them in place of the lines replace_from to replace_to.' },
				replace_to: { type: 'integer', description: 'The last line that is replaced (this one too).' },
				move: { type: 'boolean', description: 'true: move them, not copy. Default false.' }
			},
			required: ['from_path', 'from_line', 'to_line', 'to_path']
		}
	},
	{
		id: DELETE_FILE_TOOL, displayName: 'Delete File', permissions: ['files.delete'], changes: true,
		description: 'Deletes one file, or one empty folder. A folder that is not empty is refused.',
		use: 'Delete a file or an empty folder.',
		inputSchema: {
			type: 'object',
			properties: { path: { type: 'string', description: `The file or empty folder. ${PATH_DESC}` } },
			required: ['path']
		}
	},
	{
		id: RUN_COMMAND_TOOL, displayName: 'Run Command', permissions: ['commands.run'], changes: true,
		description: `Runs a command line with this computer's shell (zsh / bash on macOS and Linux, cmd.exe on Windows) in cwd (an allowed folder; for a read-only command any folder you may read), with the user's own permissions, no input and no terminal. Returns exit_code, stdout and stderr (long output: its start and its end; all of it is in output_file, which you can read and search: no need for head / tail, a second run or a file of your own like "> /tmp/x"). Programs are closed by number (kill <pid>); pkill / killall close only what this run started. Stops it and its child processes after timeout_sec (default ${CODING_LIMITS.commandDefaultTimeoutSec}, at most ${CODING_LIMITS.commandMaxTimeoutSec}). With background: true it goes on while you work: the answer has a background_id to look at it, wait for it or stop it later. To keep a server running for later calls, end the line with "> server.log 2>&1 &"; the result names what still runs. Variables whose names look like secrets are not passed on.`,
		use: 'Run a shell command in an allowed folder (build, tests, git ...); returns exit code and output. Slow ones: background: true, then look, wait or stop with background_id.',
		inputSchema: {
			type: 'object',
			properties: {
				command: { type: 'string', description: 'The command line, e.g. "npm test" or "python -m pytest -q".' },
				cwd: { type: 'string', description: `The folder to run in. ${PATH_DESC} Default: the first allowed folder.` },
				timeout_sec: { type: 'number', description: `Seconds before it is stopped. Default ${CODING_LIMITS.commandDefaultTimeoutSec}, at most ${CODING_LIMITS.commandMaxTimeoutSec} (also the default in the background).` },
				background: { type: 'boolean', description: 'true: do not wait for its end.' },
				background_id: { type: 'string', description: 'Instead of command: the background command to look at (its new output, or its result).' },
				wait_sec: { type: 'number', description: 'With background_id: wait up to this long for its end (default 20).' },
				stop: { type: 'boolean', description: 'With background_id: stop it.' }
			}
		}
	}
];

export const CODING_TOOL_IDS: readonly string[] = CODING_TOOL_DEFS.map(t => t.id);

export function isCodingTool(id: string): boolean {
	return CODING_TOOL_IDS.includes(id);
}

export function codingToolDef(id: string): ICodingToolDef | undefined {
	return CODING_TOOL_DEFS.find(t => t.id === id);
}

/** The tools of `permissions` (write_file with Create or Change files). */
export function codingToolsFor(permissions: readonly string[]): string[] {
	return CODING_TOOL_DEFS.filter(t => t.permissions.some(p => permissions.includes(p))).map(t => t.id);
}

/** CI-297: the files a call of a file tool changes, as it names them; undefined: another tool, or it names none. */
export function filesChangedBy(toolId: string, args: Readonly<Record<string, unknown>>): string[] | undefined {
	const named = toolId === COPY_LINES_TOOL ? [args.to_path, ...(isTrue(args.move) ? [args.from_path] : [])] : [WRITE_FILE_TOOL, EDIT_FILE_TOOL, DELETE_FILE_TOOL].includes(toolId) ? [args.path] : [];
	const paths = named.filter((p): p is string => typeof p === 'string');
	return paths.length ? [...new Set(paths)] : undefined;
}

/** Whether a file tool replaces or deletes the whole file (the others change a part of what is there now). */
export function changesWholeFile(toolId: string): boolean {
	return toolId === WRITE_FILE_TOOL || toolId === DELETE_FILE_TOOL;
}

export function isTrue(v: unknown): boolean {
	return v === true || v === 'true';
}

/** Which permission a write_file call needs: create (the file does not exist) or change. */
export function writePermissionFor(exists: boolean): CodingPermission {
	return exists ? 'files.change' : 'files.create';
}

// ---------------------------------------------------------------------------------------------------------------------
// Allowed folders and the path guard
// ---------------------------------------------------------------------------------------------------------------------

/** What the tools of one run may use. */
export interface ICodingToolContext {
	/** Folders the tools may use (file system paths); the first one is the default folder. */
	readonly allowedFolders: readonly string[];
	/** UI-218: only while the many calls of one ended run are checked: the real paths of these folders, looked up once. */
	readonly realFolders?: Map<string, Promise<string | undefined>>;
	/** CI-276: those of allowedFolders that may only be read ("Read only" in the folder list). */
	readonly readOnlyFolders?: readonly string[];
	/** CI-276: folders the user allowed to change for this one call. */
	readonly changeOnce?: readonly string[];
	/** CI-276: what the run may change: the programs of its commands and components are held to it. */
	readonly limit?: IAiRunLimit;
	/**
	 * CI-253: folders the run may read (list, read, search, read-only commands) but not change: the workspace of an AI
	 * Agent card. The coding tools service adds them to `allowedFolders` for the calls that only read.
	 */
	readonly readFolders?: readonly string[];
	/** CI-210: the folders of the skills picked for the run that the user allowed reading (it asks at its start): it may read them and run their scripts, never change them. */
	readonly skillFolders?: readonly string[];
	/** CI-210: their marks for the protected-location check (skillReadMark; the coding tools service sets them). */
	readonly skillMarks?: readonly string[];
	/**
	 * CI-253: what stays closed inside them (set by the service with the folders above): private memories and the indexes
	 * that name them. `folder`: the folder the user is asked for instead.
	 */
	readonly closedPaths?: readonly { readonly path: string; readonly folder: string }[];
	/** Folders never used (AnyAgent's accounts, the app's user data ...). */
	readonly protectedFolders?: readonly string[];
	/** The permissions the run has (the card's ticked ones; Agent Central: by its settings). CI-189: all of them, not only files / commands. */
	readonly permissions: readonly string[];
	/** CI-189: the workspace the agent works for (components that make or read tickets). */
	readonly workspaceFolder?: string;
	/** Environment variable names the user listed: passed on to commands even when they look like secrets. */
	readonly keepEnvNames?: readonly string[];
	/** Who runs the tools, for messages ("this AI Agent", "Agent Central"). */
	readonly who: string;
	/** Where the allowed folders are set, for messages. */
	readonly whereToAdd: string;
	/** CI-190: where a permission that is not ticked is turned on (permission ID: place), for messages. Undefined: whereToAdd. */
	readonly whereToAddPermission?: (permission: string) => string;
	/** CI-190: what the model is told to do after an access refusal (aiAgentAccessRefusal.ts: card / Agent Central advice). */
	readonly refusalAdvice?: string;
	/**
	 * CI-217: "Run commands" ticked by the user on an AI Agent card is consent for every command, high risk included
	 * (only protected locations still ask). Agent Central's "Allow all" is not: high-risk commands still ask there.
	 */
	readonly commandsConsent?: boolean;
	/** CI-217: the AnyAgent workspace the run works for (its code, e.g. "DEMOW"): workspace grants on protected locations count. */
	readonly workspaceCode?: string;
	/** CI-217: how long to wait (ms) before running with protected items left out (0: no wait; undefined: nobody can be asked). */
	readonly protectedWaitMs?: number;
	/** CI-217: the user chose for this call: run with protected items left out now (Run now, or the wait ran out). */
	readonly protectedWaitDone?: boolean;
	/** CI-247: files to compare before and after a command that changes things (undefined: nothing is compared). */
	readonly watchedFiles?: readonly string[];
	/**
	 * AI-36: for one call of read_file or look_at_image: what the file it names was when a test had just run. The tool shows
	 * that instead of what is in it now. Whether the file may be read is decided for its path, as always.
	 */
	readonly given?: VSBuffer;
	/** CI-259: keeps the contents of the files the run changes (undefined: Agent Central, or a call outside a run). */
	readonly restore?: IRestoreWatch;
	/** CI-257: the run the commands belong to: what they leave running is closed when it ends. Undefined: it stays open. */
	readonly commandRunId?: string;
	/** CI-267: Agent Central: the chat the call belongs to (what it wrote counts for this chat only). */
	readonly chatId?: string;
	/**
	 * AI-07: the conversation the call belongs to, unique in its run or chat. It replaces a whole file only when it has read
	 * what is in it now, so that nobody's change is lost (browser/knownFiles.ts). Undefined: nothing is checked.
	 */
	readonly reader?: string;
	/**
	 * CI-267: the file or folder this run wrote itself that a real path is (in), set by the coding tools service: it may
	 * be read like the allowed folders.
	 */
	readonly ownWrites?: (realPath: string) => Promise<string | undefined>;
	/** CI-216: command lines the user allowed for this one call (Allow once). */
	readonly approvedCommands?: readonly string[];
	/** CI-216: protected locations the user allowed for this one call (Allow once). */
	readonly approvedProtected?: readonly string[];
	/** CI-254: every protected location counts, allowed or not (ICodingToolsService.mayShowProtected). */
	readonly ignoreProtectedGrants?: boolean;
	/**
	 * CI-216: the protected location a real path is in (no grant covers it), set by the coding tools service. A hit is
	 * refused with exactly the words of a path outside the folders; only the window learns it was protected.
	 */
	readonly protectedCheck?: (realPath: string, access?: 'read' | 'change') => Promise<IProtectedPathHit | undefined>;
	/**
	 * AI-07: a call of the program itself (a test of the engine, a file it reads for a plan). No agent reads its result, so
	 * what is said only once (a command in the background has ended) waits for the next call of the agent.
	 */
	readonly byProgram?: true;
	/** AI-07: macOS and Linux: the shell of a command when it is not the usual one (tests are written for bash). */
	readonly shell?: 'bash';
}

/** CI-216: a protected location a path hit (kept in the window; never in the model's text). */
export interface IProtectedPathHit {
	readonly entry: string;
	readonly path: string;
	readonly project?: string;
	readonly builtIn?: string;
	/** CI-217: the command reads a folder that holds this location (it is not named itself). */
	readonly holds?: boolean;
	/** CI-217: what the call does there; readOnly: it is allowed for reading only and this call changes it. */
	readonly access?: 'read' | 'change';
	readonly readOnly?: boolean;
}

/** Path segments / names of files that likely hold secrets: never read, written, listed in search results or deleted. */
const SECRET_FILE_NAME = /^(?:\.env(?:\..*)?|.*\.(?:pem|key|p12|pfx|jks|keystore|keychain|keychain-db|ppk|asc|gpg)|id_(?:rsa|dsa|ecdsa|ed25519)(?:\..*)?|\.netrc|_netrc|\.git-credentials|\.npmrc|\.pypirc|\.pgpass|credentials(?:\.json)?|\.htpasswd)$/i;
const SECRET_FOLDER = /^(?:\.ssh|\.gnupg|\.aws|\.azure|\.kube|\.docker|keychains)$/i;

/** CI-192: the two rules as text (case-insensitive), for the project map built in the shared process: it never reads these files. */
export const SECRET_PATH_PATTERNS: { readonly file: string; readonly folder: string } = { file: SECRET_FILE_NAME.source, folder: SECRET_FOLDER.source };

/** True when a path names a file (or lies in a folder) that likely holds secrets. */
export function isLikelySecretPath(path: string): boolean {
	const segs = path.split(/[/\\]+/).filter(Boolean);
	if (segs.length === 0) {
		return false;
	}
	if (SECRET_FILE_NAME.test(segs[segs.length - 1])) {
		return true;
	}
	if (segs.some(s => SECRET_FOLDER.test(s))) {
		return true;
	}
	const joined = segs.join('/').toLowerCase();
	// AnyAgent's own accounts and key stores of the system
	return /(^|\/)\.anyagent\/accounts(\/|$)/.test(joined) || /(^|\/)library\/keychains(\/|$)/.test(joined) || /(^|\/)\.config\/gcloud(\/|$)/.test(joined);
}

/**
 * CI-217: the paths the AI never uses, whatever the user allows: the system keychains and AnyAgent's own accounts
 * (its secret storage). Everything else that likely holds secrets (.ssh, .env, keys ...) is a built-in protected
 * location the user can allow (agentProtection.ts).
 */
export function isNeverReadablePath(path: string): boolean {
	const segs = path.split(/[/\\]+/).filter(Boolean);
	if (segs.length === 0) {
		return false;
	}
	if (/\.(?:keychain|keychain-db)$/i.test(segs[segs.length - 1]) || segs.some(s => /^keychains$/i.test(s))) {
		return true;
	}
	const joined = segs.join('/').toLowerCase();
	return /(^|\/)\.anyagent\/accounts(\/|$)/.test(joined) || /(^|\/)library\/keychains(\/|$)/.test(joined);
}

/**
 * CI-234 (ANYAG-0987): the project map index (`<project>/.anyagent/index`, and the `.anyagent` folder that holds it).
 * The AI may read it like any file of the project; only AnyAgent's map builder writes it.
 */
export function isProjectMapIndexPath(path: string): boolean {
	return /(^|[\\/])\.anyagent(?:[\\/]+index(?:[\\/]|$)|[\\/]*$)/i.test(path);
}

/**
 * CI-250: a tool's result (JSON) without the lines that come from (or name) a project map file: used when a map could not
 * be checked against the protection list. A result that is not JSON is filtered line by line.
 */
export function withoutMapLines(text: string): string {
	const isMap = (line: string) => /^(?:[A-Za-z]:[\\/])?[^:]*(?:code_index\.json|[\\/]?code_map_[^\\/:]*\.json)/.test(line);
	const lines = (s: string) => s.split('\n').filter(l => !isMap(l)).join('\n');
	const walk = (v: unknown): unknown => {
		if (typeof v === 'string') {
			return lines(v);
		}
		if (Array.isArray(v)) {
			return v.filter(x => typeof x !== 'string' || !isMap(x)).map(walk);
		}
		return v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)])) : v;
	};
	try {
		return JSON.stringify(walk(JSON.parse(text)), undefined, 2);
	} catch {
		return lines(text);
	}
}

/** CI-234: the answer to a write, edit, delete or move under the project map index (no PIN: nobody can allow it). */
export const PROJECT_MAP_WRITE_REFUSED = 'Not done: AnyAgent keeps this project map itself (.anyagent/index); it is rebuilt automatically. Do not change or delete files there.';

/** The words of tokens of a command (a best-effort scan for paths it does not name as arguments, e.g. inside a script). */
export function commandTokens(command: string): string[] {
	return command.split(/[\s'"`;|&<>()=,]+/).map(t => t.trim()).filter(t => t && !/^-/.test(t));
}

/** A command that names a likely-secret file (cat .env, cp ~/.ssh/id_rsa ...) (a best-effort check). */
export function commandNamesSecretFile(command: string): string | undefined {
	return commandTokens(command).find(isLikelySecretPath);
}

/** CI-217: a command that names a path the AI never uses (keychains, AnyAgent's accounts): refused. */
export function commandNamesNeverReadable(command: string): string | undefined {
	return commandTokens(command).find(isNeverReadablePath);
}

export function isInsideFolder(p: IPath, path: string, folder: string): boolean {
	const rel = p.relative(folder, path);
	return rel === '' || (!rel.startsWith('..') && !p.isAbsolute(rel));
}

/** CI-253: the closed path `path` is, or is inside of (compared without case: macOS and Windows find it either way). */
export function closedPathOf<T extends { readonly path: string }>(p: IPath, closed: readonly T[] | undefined, path: string): T | undefined {
	return closed?.find(c => isInsideFolder(p, path.toLowerCase(), c.path.toLowerCase()));
}

/** A path the guard refused; `refusal` (CI-190) when adding a folder would allow it (not for secret files / AnyAgent's data). */
export interface IPathRefusal {
	readonly error: string;
	readonly refusal?: IAccessRefusal;
	/** CI-216: the path is in a protected location (the error and refusal are those of a path outside the folders). */
	readonly protectedHit?: IProtectedPathHit;
	/** CI-284: the path is private: only the user opens it. */
	readonly closed?: boolean;
	/** CI-281: the real path, when the only reason is that it lies outside the folders (nothing protected, private or secret). */
	readonly outsidePath?: string;
}

export interface IResolvedPath {
	/** The path with symlinks resolved (what the tool uses). */
	readonly real: string;
	/** The allowed folder it is in (real path). */
	readonly folder: string;
	/** CI-267: not in an allowed folder: the run wrote it itself (for reading only). */
	readonly own?: true;
}

/**
 * The path a tool may use, or a plain error. `raw` is absolute, or relative to the first allowed folder; `..` is
 * resolved, then symlinks (realpath of the path, or of its nearest existing parent for a new file), so a link cannot
 * lead out of the allowed folders. Likely-secret files and protected folders are refused.
 */
export async function resolveAllowedPath(p: IPath, ctx: ICodingToolContext, raw: unknown, realpath: (path: string) => Promise<string | undefined>, what = 'path', access: 'read' | 'change' = 'read'): Promise<IResolvedPath | IPathRefusal> {
	const text = typeof raw === 'string' ? raw.trim().replace(/^file:\/\//, '') : '';
	// CI-190: the folder the user would add (a file's folder; a folder / cwd itself)
	const folderOf = (full: string) => what === 'path' ? p.dirname(full) : full;
	if (ctx.allowedFolders.length === 0) {
		const error = `${ctx.who} has no folders it may use yet, so it cannot use this path.`;
		const missing = text ? (p.isAbsolute(text) ? folderOf(p.normalize(text)) : text) : 'a folder';
		return { error, refusal: { kind: 'folder', missing, whereToAdd: ctx.whereToAdd, error } };
	}
	if (!text) {
		return { error: `No ${what} was given.` };
	}
	const base = ctx.allowedFolders[0];
	const requested = p.isAbsolute(text) ? p.normalize(text) : p.join(base, text);
	const folders: string[] = [];
	for (const f of ctx.allowedFolders) {
		let real = ctx.realFolders?.get(f);
		if (!real) {
			real = realpath(f);
			ctx.realFolders?.set(f, real);
		}
		folders.push((await real) ?? p.normalize(f));
	}
	const named = ctx.allowedFolders.map(f => `"${f}"`).join(', ');
	const outside = (): IPathRefusal => {
		const error = `Refused: "${text}" is outside the folders ${ctx.who} may use (${named}).`;
		return { error, refusal: { kind: 'folder', missing: folderOf(requested), whereToAdd: ctx.whereToAdd, error } };
	};
	// CI-217: keychains and AnyAgent's accounts are never used; other secret files are protected locations (the user is
	// asked) when the window checks them, else refused as before
	if (isNeverReadablePath(requested) || (!ctx.protectedCheck && isLikelySecretPath(requested))) {
		return { error: `Refused: "${text}" looks like a file that holds secrets (passwords, keys, tokens), so ${ctx.who} never reads, writes or deletes it.` };
	}
	// realpath of the path, or of its nearest existing parent (a file that does not exist yet)
	let real: string | undefined;
	let rest: string[] = [];
	let cur = requested;
	for (let i = 0; i < 256; i++) {
		real = await realpath(cur);
		if (real !== undefined) {
			break;
		}
		const parent = p.dirname(cur);
		if (parent === cur) {
			break;
		}
		rest = [p.basename(cur), ...rest];
		cur = parent;
	}
	const final = real !== undefined ? (rest.length ? p.join(real, ...rest) : real) : requested;
	if (isNeverReadablePath(final)) {
		return { error: `Refused: "${text}" leads to a file that likely holds secrets, so ${ctx.who} never reads, writes or deletes it.` };
	}
	for (const prot of ctx.protectedFolders ?? []) {
		if (isInsideFolder(p, final, prot)) {
			return { error: `Refused: "${text}" is in a folder of AnyAgent's own data (${prot}), which ${ctx.who} never uses.` };
		}
	}
	if (ctx.protectedCheck) {
		// CI-216: a protected location answers exactly like a path outside the folders (the window asks the user)
		const hit = await ctx.protectedCheck(final, access);
		if (hit) {
			return { ...outside(), protectedHit: hit };
		}
	}
	const closed = closedPathOf(p, ctx.closedPaths, final);
	if (closed) {
		const error = `Refused: "${text}" is private, so ${ctx.who} may read it only after the user allows it.`;
		return { error, refusal: { kind: 'folder', missing: closed.folder, whereToAdd: ctx.whereToAdd, error }, closed: true };
	}
	const allowed = folders.find(f => isInsideFolder(p, final, f));
	const own = allowed || access !== 'read' ? undefined : await ctx.ownWrites?.(final);
	const folder = allowed ?? own;
	if (!folder) {
		return { ...outside(), outsidePath: final };
	}
	if (!ctx.protectedCheck && isLikelySecretPath(final)) {
		return { error: `Refused: "${text}" leads to a file that likely holds secrets, so ${ctx.who} never reads, writes or deletes it.` };
	}
	return { real: final, folder, ...(own ? { own: true } : {}) };
}

// ---------------------------------------------------------------------------------------------------------------------
// Reading, editing, output
// ---------------------------------------------------------------------------------------------------------------------

/** True when the bytes look like a binary file (a NUL byte in the first 8000 bytes). */
export function looksBinary(bytes: Uint8Array): boolean {
	const n = Math.min(bytes.length, 8000);
	for (let i = 0; i < n; i++) {
		if (bytes[i] === 0) {
			return true;
		}
	}
	return false;
}

/** How many characters a line takes in a result. */
export function jsonChars(line: string): number {
	return JSON.stringify(line).length; // (its two quotes: the line break after it)
}

/** How much of a line one result can hold. */
function shownOfLine(line: string): number {
	let end = Math.min(line.length, CODING_LIMITS.readMaxChars);
	for (let size = jsonChars(line.slice(0, end)); size > CODING_LIMITS.readMaxJsonChars; size = jsonChars(line.slice(0, end))) {
		end = Math.floor(end * CODING_LIMITS.readMaxJsonChars / size);
	}
	return end;
}

/** The lines of a file numbered "N: text", within the limits; `note` says how to read the rest; `cut`: a line is not shown to its end. */
export function numberedLines(content: string, startLine?: number, endLine?: number): { text: string; from: number; to: number; total: number; note?: string; cut?: boolean } {
	const lines = content.split(/\r?\n/);
	if (lines.length > 1 && lines[lines.length - 1] === '' && /\n$/.test(content)) {
		lines.pop();
	}
	const total = lines.length;
	const from = Math.max(1, Math.floor(Number(startLine) || 1));
	const wantedTo = endLine !== undefined && Number.isFinite(Number(endLine)) ? Math.min(total, Math.floor(Number(endLine))) : total;
	const out: string[] = [];
	let chars = 0;
	let size = 0;
	let cut = false;
	let to = from - 1;
	for (let n = from; n <= wantedTo && n - from < CODING_LIMITS.readMaxLines; n++) {
		const line = `${n}: ${lines[n - 1]}`;
		chars += line.length + 1;
		if (out.length > 0 && chars > CODING_LIMITS.readMaxChars) {
			break;
		}
		size += jsonChars(line);
		if (out.length > 0 && size > CODING_LIMITS.readMaxJsonChars) {
			break;
		}
		const shown = shownOfLine(line);
		cut ||= shown < line.length;
		out.push(shown < line.length ? `${line.slice(0, shown)} [line cut: ${line.length - shown} more characters]` : line);
		to = n;
	}
	let note: string | undefined;
	if (from > total) {
		note = `The file has only ${total} lines.`;
	} else if (to < wantedTo) {
		note = `Showing lines ${from}-${to} of ${total}. Read the rest with start_line ${to + 1}.`;
	}
	return { text: out.join('\n'), from, to, total, ...(note ? { note } : {}), ...(cut ? { cut } : {}) };
}

/** How many differing lines an answer names, and how much of each. */
const NEAREST = { lines: 3, chars: 200, least: 0.6 } as const;
const wordsOf = (line: string) => new Set(line.match(/[\p{L}\p{N}_$]+/gu) ?? []);

/** How alike two lines are, by their words: 0 to 1. */
function alike(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
	const both = [...a].filter(w => b.has(w)).length;
	return both ? both / (a.size + b.size - both) : 0;
}

/**
 * CI-295: where a text that is not in the file was probably meant to be, and which of its lines are not as in the file.
 * Without that a model copies the whole text once more, with the same mistake. Nothing is changed by a guess.
 * Undefined: no place is near enough.
 */
export function nearestPlace(content: string, oldText: string): string | undefined {
	const file = content.split(/\r?\n/);
	const old = oldText.split(/\r?\n/);
	while (old.length > 1 && !old[0].trim()) {
		old.shift();
	}
	while (old.length > 1 && !old[old.length - 1].trim()) {
		old.pop();
	}
	// every line that is in the file speaks for the place where all of the text would then begin; a rare line says more than "});"
	const places = new Map<string, number[]>();
	file.forEach((line, i) => {
		const key = line.trim();
		if (key) {
			places.set(key, [...places.get(key) ?? [], i]);
		}
	});
	const votes = new Map<number, number>();
	old.forEach((line, i) => {
		const at = places.get(line.trim()) ?? [];
		for (const n of at.length <= 50 ? at : []) {
			votes.set(n - i, (votes.get(n - i) ?? 0) + 1 / at.length);
		}
	});
	let start = [...votes].reduce<readonly [number, number] | undefined>((a, b) => !a || b[1] > a[1] ? b : a, undefined)?.[0];
	if (start === undefined) {
		// no line is in the file as it is: the line that is most like the longest one
		const longest = old.reduce((a, b, i) => b.trim().length > old[a].trim().length ? i : a, 0);
		const words = wordsOf(old[longest]);
		let best: number = NEAREST.least;
		file.forEach((line, i) => {
			const now = words.size > 2 ? alike(words, wordsOf(line)) : 0;
			if (now > best) {
				best = now;
				start = i - longest;
			}
		});
	}
	if (start === undefined) {
		return undefined;
	}
	const from = start;
	const wrong = notTheSame(file, from, old);
	if (!wrong) {
		return undefined;
	}
	return `The nearest place is line ${Math.max(0, from) + 1}${old.length > 1 ? ` to ${from + old.length}` : ''}. ${wrong}\nIf that is the place, take these lines as the file has them, or give only the few lines you change.`;
}

/** Which lines of `old` are not as in the file from line `from` (0 is the first); undefined: all are. */
function notTheSame(file: readonly string[], from: number, old: readonly string[]): string | undefined {
	const wrong = old.map((line, i) => ({ line, n: from + i })).filter(({ line, n }) => file[n] !== line);
	if (!wrong.length) {
		return undefined;
	}
	const said = wrong.slice(0, NEAREST.lines).map(({ line, n }) => {
		const has = file[n];
		if (has === undefined) {
			return `The file has no line there. You wrote: ${JSON.stringify(line.slice(0, NEAREST.chars))}`;
		}
		// (a long line: the part where they begin to differ)
		const cut = Math.max(has.length, line.length) > NEAREST.chars ? Math.max(0, commonStart(has, line) - 40) : 0;
		const part = (text: string) => `${cut ? '... ' : ''}${JSON.stringify(text.slice(cut, cut + NEAREST.chars))}`;
		return `Line ${n + 1} of the file: ${part(has)}\nYou wrote:${' '.repeat(String(n + 1).length + 9)}${part(line)}`;
	});
	return `${wrong.length} of ${old.length} line${old.length === 1 ? ' is' : 's are'} not the same there${wrong.length > said.length ? `, the first ${said.length}` : ''}:\n${said.join('\n')}`;
}

function commonStart(a: string, b: string): number {
	let i = 0;
	while (i < a.length && a[i] === b[i]) {
		i++;
	}
	return i;
}

/** What an edit gives. `notExact`: old_text was not in the file as it was written, but one place fits (looseMatch.ts); `lines`: which lines were not the same. */
export interface ITextEdit {
	readonly content: string;
	readonly replaced: number;
	readonly notExact?: { readonly note: string; readonly lines?: string };
}

/** Exact, unique replace (or every match with replaceAll); one that is not exact only where one place fits. */
export function applyExactEdit(content: string, oldText: string, newText: string, replaceAll: boolean): ITextEdit | { error: string; matches: number } {
	if (oldText === '') {
		return { error: 'old_text is empty. Give the exact text to replace (to write a whole file use anyagent_write_file).', matches: 0 };
	}
	let matches = 0;
	for (let i = content.indexOf(oldText); i >= 0; i = content.indexOf(oldText, i + oldText.length)) {
		matches++;
	}
	const loose = matches === 0 && !replaceAll ? editLoosely(content, oldText, newText) : undefined;
	if (loose) {
		const place = `line ${loose.line}${loose.old.length > 1 ? ` to ${loose.line + loose.old.length - 1}` : ''}`;
		return {
			content: loose.content, replaced: 1, notExact: loose.how === 'spaces'
				? { note: `old_text was not exactly as in the file: spaces at the start or end of lines, or line breaks, were different. The only place that fits was changed: ${place}.${loose.moved ? ' new_text was moved by the same indent as the file has there.' : ''} Check the lines around it.` }
				: { note: `old_text was not exactly as in the file. The only place that is at least 95% alike was changed: ${place}. The lines that were not the same stayed as the file has them.${loose.moved ? ' new_text was moved by the same indent as the file has there.' : ''} Check that it is the place you meant.`, lines: notTheSame(content.split(/\r?\n/), loose.line - 1, loose.old) }
		};
	}
	if (matches === 0) {
		const hint = content.includes(oldText.trim()) ? ' (it matches when the spaces / line breaks at its start or end are left out: copy the text exactly)' : (content.replace(/\r\n/g, '\n').includes(oldText.replace(/\r\n/g, '\n')) ? ' (the file uses other line breaks: \\r\\n vs \\n)' : '');
		return { error: `old_text was not found in the file (0 matches)${hint}. ${nearestPlace(content, oldText) ?? 'Read the file again and copy the text exactly.'}`, matches: 0 };
	}
	if (matches > 1 && !replaceAll) {
		return { error: `old_text occurs ${matches} times in the file. Add more lines around it so it is unique, or set replace_all to true to replace all ${matches}.`, matches };
	}
	if (oldText === newText) {
		return { error: 'old_text and new_text are the same: nothing would change.', matches };
	}
	const out = replaceAll ? content.split(oldText).join(newText) : content.replace(oldText, () => newText);
	return { content: out, replaced: replaceAll ? matches : 1 };
}

/** The start and the end of a long text with the middle left out (and how much). */
export function headTail(text: string, max: number): { text: string; cut: number } {
	if (text.length <= max) {
		return { text, cut: 0 };
	}
	const head = Math.floor(max * 0.4);
	const tail = max - head;
	const cut = text.length - head - tail;
	return { text: `${text.slice(0, head)}\n… [${cut} characters left out here; the start and the end are shown] …\n${text.slice(text.length - tail)}`, cut };
}

/** The result of a command as the model reads it. */
export function formatCommandResult(r: { exitCode: number; stdout: string; stderr: string; durationMs: number; timedOut: boolean; cancelled?: boolean; error?: string; stdoutBytes?: number; stderrBytes?: number }, command: string, cwd: string, timeoutSec: number, outputFile?: string): Record<string, unknown> {
	const out = headTail(r.stdout ?? '', CODING_LIMITS.commandStdoutChars);
	const err = headTail(r.stderr ?? '', CODING_LIMITS.commandStderrChars);
	const status = r.timedOut ? `stopped after the time limit of ${timeoutSec} s (it and its child processes were killed)` : r.cancelled ? 'stopped by the user (Stop)' : r.exitCode === 0 ? 'succeeded' : r.exitCode === -1 ? 'could not start' : `failed with exit code ${r.exitCode}`;
	return {
		success: !r.timedOut && !r.cancelled && r.exitCode === 0,
		command,
		cwd,
		exit_code: r.exitCode,
		status,
		duration_ms: r.durationMs,
		...(outputFile ? { output_file: outputFile } : {}),
		stdout: out.text,
		stderr: err.text,
		output_size: `stdout ${r.stdoutBytes ?? (r.stdout ?? '').length} bytes, stderr ${r.stderrBytes ?? (r.stderr ?? '').length} bytes${out.cut || err.cut ? ` (the middle of long output is left out above${outputFile ? '; output_file has all of it' : ''})` : ''}`,
		...(r.error && !r.timedOut ? { error: r.error } : {})
	};
}

/** A command's timeout in seconds (default 120, 1 to 1800). */
export function commandTimeoutSec(raw: unknown): number {
	const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() ? Number(raw) : NaN;
	return Number.isFinite(n) && n > 0 ? Math.min(CODING_LIMITS.commandMaxTimeoutSec, Math.max(1, Math.round(n))) : CODING_LIMITS.commandDefaultTimeoutSec;
}

// ---------------------------------------------------------------------------------------------------------------------
// What a run changed: a unified diff per file
// ---------------------------------------------------------------------------------------------------------------------

function splitLines(text: string): string[] {
	return text === '' ? [] : text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
}

/**
 * A unified diff ("--- before", "+++ after", "@@ ... @@" hunks with 3 lines of context) of a file, cut to
 * CODING_LIMITS.diffMaxChars, and the lines added / removed. `before` undefined: a new file; `after` undefined: deleted.
 */
export function unifiedDiff(path: string, before: string | undefined, after: string | undefined): { diff: string; added: number; removed: number } {
	const a = splitLines(before ?? '');
	const b = splitLines(after ?? '');
	const changes = new LcsDiff({ getElements: () => a }, { getElements: () => b }).ComputeDiff(false).changes;
	let added = 0;
	let removed = 0;
	const lines: string[] = [`--- ${before === undefined ? '/dev/null' : `a/${path}`}`, `+++ ${after === undefined ? '/dev/null' : `b/${path}`}`];
	const CONTEXT = 3;
	let i = 0;
	while (i < changes.length) {
		// group changes whose context overlaps into one hunk
		let j = i;
		while (j + 1 < changes.length && changes[j + 1].originalStart - (changes[j].originalStart + changes[j].originalLength) <= CONTEXT * 2) {
			j++;
		}
		const first = changes[i];
		const last = changes[j];
		const aStart = Math.max(0, first.originalStart - CONTEXT);
		const aEnd = Math.min(a.length, last.originalStart + last.originalLength + CONTEXT);
		const bStart = Math.max(0, first.modifiedStart - CONTEXT);
		const bEnd = Math.min(b.length, last.modifiedStart + last.modifiedLength + CONTEXT);
		lines.push(`@@ -${aEnd > aStart ? aStart + 1 : aStart},${aEnd - aStart} +${bEnd > bStart ? bStart + 1 : bStart},${bEnd - bStart} @@`);
		let ai = aStart;
		for (let k = i; k <= j; k++) {
			const c = changes[k];
			for (; ai < c.originalStart; ai++) {
				lines.push(` ${a[ai]}`);
			}
			for (let r = 0; r < c.originalLength; r++) {
				lines.push(`-${a[c.originalStart + r]}`);
				removed++;
			}
			for (let r = 0; r < c.modifiedLength; r++) {
				lines.push(`+${b[c.modifiedStart + r]}`);
				added++;
			}
			ai = c.originalStart + c.originalLength;
		}
		for (; ai < aEnd; ai++) {
			lines.push(` ${a[ai]}`);
		}
		i = j + 1;
	}
	let diff = lines.join('\n');
	if (diff.length > CODING_LIMITS.diffMaxChars) {
		diff = `${diff.slice(0, CODING_LIMITS.diffMaxChars)}\n… [diff cut: ${diff.length - CODING_LIMITS.diffMaxChars} more characters]`;
	}
	return { diff, added, removed };
}

/**
 * CI-188: the part of a system prompt (AI Agent card and Agent Central) that says how to work with the file and command
 * tools, and which folders they may use.
 */
export function codingGuidance(ctx: { readonly allowedFolders: readonly string[]; readonly readOnlyFolders?: readonly string[]; readonly programsLimited?: boolean; readonly permissions: readonly string[]; readonly readFolders?: readonly string[] }): string {
	const can = [
		ctx.permissions.includes('files.read') ? 'list, read and search files' : '',
		ctx.permissions.includes('files.create') ? 'create files' : '',
		ctx.permissions.includes('files.change') ? 'change files' : '',
		ctx.permissions.includes('files.delete') ? 'delete files' : '',
		ctx.permissions.includes('commands.run') ? 'run commands' : ''
	].filter(Boolean);
	// CI-253: the workspace of the card's ticket can always be read
	const canRead = ctx.permissions.includes('files.read');
	const readOnly = canRead || ctx.permissions.includes('commands.run') ? ctx.readFolders ?? [] : [];
	const lines = [
		can.length
			? `FILES AND COMMANDS: you may ${can.join(', ')} only inside these folders (paths outside them are refused):`
			: 'FILES AND COMMANDS: you may not use files or run commands yet (every call needs the user\'s permission). Folders:',
		...(ctx.allowedFolders.length ? ctx.allowedFolders.map((f, i) => `${i + 1}. ${f}${ctx.readOnlyFolders?.includes(f) ? ' (read only)' : ''}`) : ['(none: no folder is allowed yet)']),
		...(readOnly.length ? [`You may also read your ticket's workspace, ${readOnly.join(', ')}: ${canRead ? 'list, read and search its files and run read-only commands there' : 'run read-only commands there'} without asking. Changing anything there needs the user\'s OK. Private memories in it stay closed.`] : []),
		'Relative paths are taken from the first folder. Files that likely hold secrets (.env, keys, credentials) need the user\'s OK each time: do not try to read them another way.',
		'Work like a careful developer: look first (list, search, read the files you will change), make small exact edits with anyagent_edit_file (anyagent_write_file for new files or full rewrites)' + (ctx.permissions.includes('commands.run') ? ', then build and run the tests with anyagent_run_command, read the errors, fix them and run again until they pass. Run the existing tests that cover the files you change too, not only your new ones, and report every failure. Behaviour of a program counts as checked only when you ran the program (or a test that drives it) after your last change.' : '.'),
		'Never claim a file was changed or a test passed unless a tool result in this run shows it.',
		// CI-202 (ANYAG-0873): reading never goes through Shell / Python; a missing permission is asked for, not worked around
		'Read, list and search files only with anyagent_read_file, anyagent_list_files and anyagent_search_files (they need "Read files"); never with Shell, Python or other components.',
		// AI-35
		...(canRead ? [`To see a picture or a screenshot, call ${LOOK_AT_IMAGE_TOOL}. A command that opens a file shows it to the user, not to you.`] : [])
	];
	if (ctx.permissions.includes('files.read') && projectMapEnabled()) {
		// CI-192: start from the project map, not from text searches
		lines.push(projectMapGuidance(ctx.permissions));
	}
	if (ctx.permissions.includes('commands.run')) {
		lines.push('Commands run with the user\'s own permissions on this computer, without input: use non-interactive flags. Do not run commands that delete or change things outside these folders, push, publish or deploy, unless the goal asks for it.');
	}
	if (ctx.programsLimited) {
		// CI-276
		lines.push('Programs you start (commands, scripts, components, the tickets you run) can change files only in the folders above that are not read only, and in the temporary folder. When one is stopped at another place, AnyAgent asks the user and, when allowed, runs that one command again.');
	}
	// CI-216 (ANYAG-0927): the command kinds, decided by AnyAgent from the command line
	lines.push(`anyagent_run_command: read-only commands (cd, ls, cat, grep, find, git log / status / diff ...) run right away inside ${readOnly.length ? 'these folders and that workspace' : 'these folders'}. Commands that change things may need the user\'s OK once per project; high-risk commands (rm -r, sudo, git push, git reset --hard, git clean, sending data with curl) ask the user unless the user allowed them. Run one plain command at a time; do not hide a change inside a read-only command.`);
	return lines.join('\n');
}

/**
 * CI-188: in runs with file and command tools, every tool result but the newest 8 is shortened to its first 1500
 * characters before each model request (toolResultFit.ts compactOlderToolResults): a long coding run does not resend
 * every file it ever read, while the results it works on stay complete.
 */
export const AGENT_CODING_COMPACTION = { keepRecent: 8, maxChars: 1500 } as const;
