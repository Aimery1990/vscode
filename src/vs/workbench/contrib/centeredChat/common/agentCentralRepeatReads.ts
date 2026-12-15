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

/** The repeated-read check of one Agent Central answer (create one per answer). */
export class AgentCentralRepeatedReads {
	private readonly seen = new Map<string, { step: number; blocked: number }>();
	private building = false;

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
