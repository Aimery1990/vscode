/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { AI_AGENT_PERMISSIONS } from '../../aiAgent/common/aiAgentToolGroups.js';
import { LOOK_AT_IMAGE_TOOL } from '../../aiAgent/common/codingTools.js';
import { FILE_READ_TOOLS, FileReadCheck, IShortenedResults, NO_PROGRESS_NOTE, NO_PROGRESS_REMINDER, NoProgressAction, NoProgressTracker, RepeatedFileReads } from '../../aiAgent/common/repeatFileReads.js';

/*
 * CI-167 (ANYAG-0744): one Agent Central answer has a step limit (AGENT_CENTRAL_MAX_STEPS). Building a workflow used up
 * the steps by reading the same things again (anyagent_list_custom_modules 8 times) and stopped half-built. So:
 * - a READ call with exactly the same arguments as an earlier one of the same answer, with no change call in between,
 *   is not run again: the model is told to use the earlier result (a third identical call runs, in case it really needs it);
 * - once the answer is building (anyagent_edit_workflow / anyagent_generate_custom_module was called), the limit message
 *   says what was saved and to say "continue".
 */

/** The tools that build. */
export const AGENT_CENTRAL_BUILD_TOOLS: readonly string[] = ['anyagent_edit_workflow', 'anyagent_generate_custom_module', 'anyagent_workflow_code'];

const READ_TOOLS = new Set<string>([
	...AI_AGENT_PERMISSIONS.filter(p => !p.changes).flatMap(p => p.tools),
	'anyagent_memory_list', 'anyagent_memory_read', 'anyagent_search_chat_history'
]);

/** Whether a tool only reads (its repeat with the same arguments gives the same result while nothing changes). */
export function isAgentCentralReadTool(toolId: string): boolean {
	return READ_TOOLS.has(toolId);
}

function canonical(value: unknown): string {
	if (Array.isArray(value)) {
		return `[${value.map(canonical).join(',')}]`;
	}
	if (value && typeof value === 'object') {
		return `{${Object.keys(value as object).sort().map(k => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`).join(',')}}`;
	}
	return JSON.stringify(value ?? null);
}

/**
 * UI-185: a read loop: this many reads in a row of the same ticket under the same field_path start ("/Custom/..."),
 * or of folders each inside the one before (a/, a/src, a/src/vs), get {@link READ_LOOP_REMINDER}.
 */
export const READ_LOOP_LENGTH = 4;
export const FOLDER_DIVE_LENGTH = 3;

/** UI-185: what the model reads after a read loop (added to the last result). */
export const READ_LOOP_REMINDER = 'You have enough to answer; answer now. (AnyAgent note: you read these one small piece at a time. Write your answer with what you have; read more only if the answer really needs it, and then read the whole thing in one call, e.g. field_path \'/Custom/<card>\'.)';

/** UI-187: the reminder after several calls in a row that brought nothing new (shared with the AI Agent card). */
export { NO_PROGRESS_REMINDER };

function str(v: unknown): string {
	return typeof v === 'string' ? v.trim() : '';
}

/** "/Custom/Agent 1/agentGoal" -> "/Custom" (the first part of a field path, '' without one). */
function fieldPathStart(path: string): string {
	const parts = path.split('/').filter(Boolean);
	return parts.length ? `/${parts[0]}` : '';
}

function normFolder(path: string): string {
	return path.replace(/\\/g, '/').replace(/\/+$/, '');
}

/** The repeated-read check of one Agent Central answer (create one per answer). */
export class AgentCentralRepeatedReads {
	private readonly seen = new Map<string, { step: number; blocked: number; text?: string }>();
	/** CI-247: whether a tool result is still whole in what the model reads (undefined: not known, taken as whole) */
	private holds: ((resultText: string) => boolean) | undefined;
	private building = false;
	/** UI-185: the current run of reads of the same ticket and field path start (key and length) */
	private fieldRun = { key: '', count: 0, reminded: false };
	/** UI-185: the current run of folder listings each inside the one before */
	private folderRun = { last: '', count: 0, reminded: false };
	/** UI-187: repeated file reads (ranges inside earlier ones) and list / search calls */
	private readonly fileReads: RepeatedFileReads;
	/** UI-187: calls in a row that brought nothing new */
	private readonly noProgress = new NoProgressTracker();
	/** CI-247: the approach of this answer was changed once (the next stall ends it) */
	private changed = false;
	/** AI-07: another conversation changed something while the call ran: its result may be from before the change. */
	private changedMeanwhile = false;

	/**
	 * @param shortened which older tool results the loop shortens (UI-187: a read whose result was shortened may run once more)
	 * @param languageRule UI-187: the sentence every text for the model ends with ("Answer in Chinese (the user's language).")
	 */
	constructor(shortened?: IShortenedResults, private readonly languageRule = '') {
		this.fileReads = new RepeatedFileReads(shortened, languageRule);
	}

	private lang(text: string): string {
		return this.languageRule ? `${text} ${this.languageRule}` : text;
	}

	/** UI-187: the calls only repeat (see NoProgressTracker): the calls that were repeated; undefined: no stall. */
	get repeated(): readonly string[] | undefined {
		return this.noProgress.repeated;
	}

	/** CI-247: `holds` says whether a tool result is still whole in what the model reads. */
	bind(holds: (resultText: string) => boolean): void {
		this.holds = holds;
		this.fileReads.bind(holds);
		this.noProgress.bind(holds);
	}

	/** CI-247: the answer changed its approach: the count starts again and a read that is no longer whole may run again. */
	approachChanged(): void {
		this.changed = true;
		this.noProgress.restart();
		this.fileReads.approachChanged();
	}

	/** UI-187: after each call (blocked or run): whether to give the model a note, or the calls are a stall. */
	afterCall(toolId: string, resultText: string, blocked: boolean, args?: unknown): NoProgressAction {
		return this.noProgress.onResult(toolId, resultText, blocked, args, isAgentCentralReadTool(toolId));
	}

	/** (AI-82: advice about calls that are almost the same leaves it free to go on) */
	private get hasToAnswer(): boolean {
		return this.changed && this.noProgress.note === NO_PROGRESS_NOTE;
	}

	/** The note after calls that brought nothing new, with the answer language: go on; after the change of approach: answer now. */
	get noProgressReminder(): string {
		return this.lang(this.hasToAnswer ? NO_PROGRESS_REMINDER : this.noProgress.note);
	}

	/** CI-247: the row the chat shows for that note. */
	get noProgressRow(): string {
		return this.hasToAnswer ? 'Reminder to the AI: its last calls brought nothing new, answer now' : 'Note to the AI: its last calls repeated what it already has';
	}

	/**
	 * UI-185: after a call ran: {@link READ_LOOP_REMINDER} when it continues a read loop (once per loop), else undefined.
	 * Any other call ends a loop.
	 */
	readLoopReminder(toolId: string, args: Record<string, unknown> | undefined): string | undefined {
		const a = args ?? {};
		if (toolId === 'anyagent_get_ticket_data' && fieldPathStart(str(a.field_path))) {
			const key = `${str(a.workspace_id)}|${str(a.ticket_id)}|${fieldPathStart(str(a.field_path))}`;
			this.fieldRun = key === this.fieldRun.key ? { ...this.fieldRun, count: this.fieldRun.count + 1 } : { key, count: 1, reminded: false };
			this.folderRun = { last: '', count: 0, reminded: false };
			if (this.fieldRun.count >= READ_LOOP_LENGTH && !this.fieldRun.reminded) {
				this.fieldRun.reminded = true;
				return this.lang(READ_LOOP_REMINDER);
			}
			return undefined;
		}
		if (toolId === 'anyagent_list_files') {
			const folder = normFolder(str(a.folder) || '.');
			const inside = !!this.folderRun.last && folder !== this.folderRun.last && folder.startsWith(`${this.folderRun.last}/`);
			this.folderRun = inside ? { last: folder, count: this.folderRun.count + 1, reminded: this.folderRun.reminded } : { last: folder, count: 1, reminded: false };
			this.fieldRun = { key: '', count: 0, reminded: false };
			if (this.folderRun.count >= FOLDER_DIVE_LENGTH && !this.folderRun.reminded) {
				this.folderRun.reminded = true;
				return this.lang(READ_LOOP_REMINDER);
			}
			return undefined;
		}
		this.fieldRun = { key: '', count: 0, reminded: false };
		this.folderRun = { last: '', count: 0, reminded: false };
		return undefined;
	}

	/**
	 * Before a call runs: the text the model gets instead of running it (a repeated read), or undefined (run it).
	 * Call {@link done} after a call ran.
	 */
	check(toolId: string, args: Record<string, unknown> | undefined, step: number): string | undefined {
		const c = this.checkCall(toolId, args, step);
		return c?.kind === 'block' ? c.text : undefined;
	}

	/**
	 * Before a call runs: `block` (not run again; the text the model gets), `reread` (UI-187: runs once more because the
	 * earlier result was shortened; the note goes after its result) or undefined (run it). Call {@link ran} after it ran.
	 */
	checkCall(toolId: string, args: Record<string, unknown> | undefined, step: number): FileReadCheck {
		this.changedMeanwhile = false;
		if (FILE_READ_TOOLS.includes(toolId)) {
			// UI-187: a file range inside one already read, or the same list / search: never a third time
			return this.fileReads.check(toolId, args, step);
		}
		// (AI-35: a picture leaves the conversation while the text of its result stays, so nobody knows whether it is there)
		if (!isAgentCentralReadTool(toolId) || toolId === LOOK_AT_IMAGE_TOOL) {
			return undefined;
		}
		const key = `${toolId} ${canonical(args ?? {})}`;
		const prev = this.seen.get(key);
		if (prev && prev.blocked === 0 && (prev.text === undefined || !this.holds || this.holds(prev.text))) {
			prev.blocked++;
			this.fileReads.noteBlocked();
			return { kind: 'block', text: this.lang(`Not run again: you already called ${toolId} with the same arguments at step ${prev.step} of this answer, and nothing was changed since, so the result is the same. Use that result and go on with the next step (one anyagent_edit_workflow call can add many nodes with their cards).`) };
		}
		if (!prev) {
			this.seen.set(key, { step, blocked: 0 });
		}
		return undefined;
	}

	/** UI-187: after a call ran (not a blocked one): {@link done} and the file reads it covers from now on. */
	ran(toolId: string, args: Record<string, unknown> | undefined, resultText: string, step: number, failed: boolean): void {
		this.done(toolId);
		const seen = this.seen.get(`${toolId} ${canonical(args ?? {})}`);
		if (seen) {
			seen.text = resultText;
		}
		this.fileReads.record(toolId, args, resultText, step, failed, isAgentCentralReadTool(toolId));
		if (this.changedMeanwhile) {
			this.changedElsewhere();
		}
	}

	/** After a call ran: a change call makes every earlier read stale. */
	done(toolId: string): void {
		if (!isAgentCentralReadTool(toolId)) {
			this.seen.clear();
		}
		if (AGENT_CENTRAL_BUILD_TOOLS.includes(toolId)) {
			this.building = true;
		}
	}

	/** AI-07: another conversation of the answer may have changed something: what this one read may be different now. */
	changedElsewhere(): void {
		this.changedMeanwhile = true;
		this.madeChange();
		this.seen.clear();
		this.fileReads.record('', undefined, '', 0, false, false);
	}

	/** AI-82: a call really changed something: what is done again after it is no repeat. */
	madeChange(): void {
		this.noProgress.changed();
	}

	/** Whether this answer is building a workflow or template (it called a build tool). */
	get isBuilding(): boolean {
		return this.building;
	}
}
