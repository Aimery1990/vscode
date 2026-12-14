/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * CI-155: "Put each run's results in its own folder". A workflow with the setting on gives every run a folder directly
 * under the workflow ticket, named `run-003_2026-12-14_0157` (the run number of this workflow, zero-padded, then the local
 * start time). Everything the run makes goes there: tickets created by Create Tickets cards / CREATE_TICKETS (Ticket Path
 * "." is the run folder itself, "sub/dir" is inside it), the files Python and Shell cards write (they start inside the
 * folder), Text to Speech audio, and a `run-log.txt` written when the run ends.
 *
 * The setting is the canvas field `runFolders` of `workflow_flowchart.json`: `true` = on. A workflow created from now on
 * (create dialog, template, the AI tools) gets `runFolders: true` written into its first canvas; a canvas without the
 * field (every workflow made before) is off and runs exactly as before. Nothing is written on load.
 */

/** The canvas field (workflow_flowchart.json) holding the setting; only `true` turns it on. */
export const RUN_FOLDERS_SETTING_KEY = 'runFolders';
/** The plain label of the setting (canvas settings popover). */
export const RUN_FOLDERS_SETTING_LABEL = 'Put each run\'s results in its own folder';
/** The help text under the setting. */
export const RUN_FOLDERS_SETTING_HELP = 'Each run gets a new folder under this workflow ticket, such as run-003_2026-12-14_0157. Tickets the run creates go there (Ticket Path "." means the run folder, "sub/dir" a folder inside it), Python and Shell cards start inside it, so the files they write land there too, and a run-log.txt is written when the run ends. Use ../ to reach files of the workflow folder. Off: everything goes where it went before.';
/** The AI tools' name for the setting (anyagent_get_workflow / anyagent_edit_workflow). */
export const RUN_FOLDERS_AI_SETTING = 'run_folders';
/** The per-run log written into the run folder when the run ends. */
export const RUN_FOLDER_LOG_FILE_NAME = 'run-log.txt';

/** `run-003_2026-12-14_0157`: number (3+ digits), local date, local hour and minute. */
const RUN_FOLDER_NAME_RE = /^run-(\d{3,})_(\d{4})-(\d{2})-(\d{2})_(\d{2})(\d{2})$/;

/** Whether a canvas (parsed workflow_flowchart.json) has the setting on. Missing, false or anything else: off. */
export function isRunFoldersOn(canvas: unknown): boolean {
	return !!canvas && typeof canvas === 'object' && !Array.isArray(canvas) && (canvas as Record<string, unknown>)[RUN_FOLDERS_SETTING_KEY] === true;
}

/** The folder name of run `runNumber` started at `startedAt` (local time). */
export function formatRunFolderName(runNumber: number, startedAt: Date): string {
	const pad = (n: number, w = 2) => String(n).padStart(w, '0');
	const num = Math.max(1, Math.floor(runNumber));
	return `run-${pad(num, 3)}_${startedAt.getFullYear()}-${pad(startedAt.getMonth() + 1)}-${pad(startedAt.getDate())}_${pad(startedAt.getHours())}${pad(startedAt.getMinutes())}`;
}

export interface IParsedRunFolderName {
	readonly runNumber: number;
	/** `2026-12-14 01:57` */
	readonly startedText: string;
}

/** The run number and start time of a run folder name, or undefined when the name is not a run folder's. */
export function parseRunFolderName(name: string): IParsedRunFolderName | undefined {
	const m = RUN_FOLDER_NAME_RE.exec(name);
	if (!m) {
		return undefined;
	}
	return { runNumber: parseInt(m[1], 10), startedText: `${m[2]}-${m[3]}-${m[4]} ${m[5]}:${m[6]}` };
}

export function isRunFolderName(name: string): boolean {
	return RUN_FOLDER_NAME_RE.test(name);
}

/** The next run number of a workflow: one more than the highest run folder already in its folder (1 for the first). */
export function nextRunFolderNumber(existingNames: readonly string[]): number {
	let max = 0;
	for (const name of existingNames) {
		const parsed = parseRunFolderName(name);
		if (parsed && parsed.runNumber > max) {
			max = parsed.runNumber;
		}
	}
	return max + 1;
}

/** A plain description of a run folder for labels and tooltips: `Run 3, started 2026-12-14 01:57`. */
export function describeRunFolder(name: string): string | undefined {
	const parsed = parseRunFolderName(name);
	return parsed ? `Run ${parsed.runNumber}, started ${parsed.startedText}` : undefined;
}

/** The last path segment of a folder URI string (the run folder name). */
export function runFolderNameOf(folderUri: string): string {
	return folderUri.replace(/\/+$/, '').split('/').pop() || folderUri;
}

/** Which run folder a run uses (see `chooseRunFolder`). */
export type RunFolderChoice =
	| { readonly kind: 'off' }
	| { readonly kind: 'new' }
	| { readonly kind: 'reuse'; readonly folderUri: string };

/**
 * The folder rule of a run (CI-155):
 * - setting off: no run folder (everything as before);
 * - a Sub-Workflow run: the folder of the run that called it (handled by the caller, not here);
 * - a run from Start (fresh run): a new folder;
 * - "Run from here" / selected nodes (a partial run that continues an earlier run): the folder of the run it continues
 *   when that run had one, so its products stay together; else a new folder.
 */
export function chooseRunFolder(settingOn: boolean, isPartialRun: boolean, continuedRunFolderUri: string | undefined): RunFolderChoice {
	if (!settingOn) {
		return { kind: 'off' };
	}
	if (isPartialRun && continuedRunFolderUri) {
		return { kind: 'reuse', folderUri: continuedRunFolderUri };
	}
	return { kind: 'new' };
}

/** The text of `run-log.txt`: a header with the run's facts, then one line per log entry. */
export function formatRunFolderLog(run: {
	readonly runNumber?: number;
	readonly workflowName: string;
	readonly status: string;
	readonly startedAt: number;
	readonly completedAt?: number;
	readonly error?: string;
	readonly logs: readonly { readonly timestamp: number; readonly level: string; readonly message: string; readonly nodeLabel?: string }[];
}, folderName: string): string {
	const time = (ms: number) => {
		const d = new Date(ms);
		const pad = (n: number) => String(n).padStart(2, '0');
		return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
	};
	const lines = [
		`Workflow: ${run.workflowName}`,
		`Run folder: ${folderName}`,
		`Status: ${run.status}`,
		`Started: ${time(run.startedAt)}`,
		...(run.completedAt ? [`Ended: ${time(run.completedAt)}`] : []),
		...(run.error ? [`Error: ${run.error}`] : []),
		'',
		...run.logs.map(l => `${time(l.timestamp)} [${l.level.toUpperCase()}]${l.nodeLabel ? ` ${l.nodeLabel}:` : ''} ${l.message}`)
	];
	return lines.join('\n') + '\n';
}
