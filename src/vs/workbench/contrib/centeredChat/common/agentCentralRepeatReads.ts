/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { AI_AGENT_PERMISSIONS } from '../../aiAgent/common/aiAgentToolGroups.js';

/*
 * CI-167 (ANYAG-0744): one Agent Central answer has a step limit (AGENT_CENTRAL_MAX_STEPS). Building a workflow used up
 * the steps by reading the same things again (anyagent_list_custom_modules 8 times) and stopped half-built. So:
 * - a READ call with exactly the same arguments as an earlier one of the same answer, with no change call in between,
 *   is not run again: the model is told to use the earlier result (a third identical call runs, in case it really needs it);
 * - once the answer is building (anyagent_edit_workflow / anyagent_generate_custom_module was called), the step limit
 *   is AGENT_CENTRAL_BUILD_MAX_STEPS, and the limit message says what was saved and to say "continue".
 */

/** CI-167: the step limit of an Agent Central answer that is building a workflow or template. */
export const AGENT_CENTRAL_BUILD_MAX_STEPS = 60; // CI-170: was 30

/** The tools that build: a call to one of them raises the step limit of the answer. */
export const AGENT_CENTRAL_BUILD_TOOLS: readonly string[] = ['anyagent_edit_workflow', 'anyagent_generate_custom_module'];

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
	private readonly seen = new Map<string, { step: number; blocked: number }>();
	private building = false;
	/** UI-185: the current run of reads of the same ticket and field path start (key and length) */
	private fieldRun = { key: '', count: 0, reminded: false };
	/** UI-185: the current run of folder listings each inside the one before */
	private folderRun = { last: '', count: 0, reminded: false };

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
				return READ_LOOP_REMINDER;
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
				return READ_LOOP_REMINDER;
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
		if (!isAgentCentralReadTool(toolId)) {
			return undefined;
		}
		const key = `${toolId} ${canonical(args ?? {})}`;
		const prev = this.seen.get(key);
		if (prev && prev.blocked === 0) {
			prev.blocked++;
			return `Not run again: you already called ${toolId} with the same arguments at step ${prev.step} of this answer, and nothing was changed since, so the result is the same. Use that result and go on with the next step (one anyagent_edit_workflow call can add many nodes with their cards).`;
		}
		if (!prev) {
			this.seen.set(key, { step, blocked: 0 });
		}
		return undefined;
	}

	/** After a call ran: a change call makes every earlier read stale; a build call raises the step limit. */
	done(toolId: string): void {
		if (!isAgentCentralReadTool(toolId)) {
			this.seen.clear();
		}
		if (AGENT_CENTRAL_BUILD_TOOLS.includes(toolId)) {
			this.building = true;
		}
	}

	/** Whether this answer is building a workflow or template (it called a build tool). */
	get isBuilding(): boolean {
		return this.building;
	}

	/** The step limit now: `base`, or AGENT_CENTRAL_BUILD_MAX_STEPS while building. */
	stepLimit(base: number): number {
		return this.building ? Math.max(base, AGENT_CENTRAL_BUILD_MAX_STEPS) : base;
	}
}
