/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { AI_AGENT_DEFAULTS, concurrentTasksOf } from '../../aiAgent/common/aiAgentConfig.js';
import { AGENT_CENTRAL_MAX_STEPS } from './agentCentralTools.js';

/*
 * The limit of one Agent Central answer. CI-212 (ANYAG-0904): none for a model on the user's own server (no per-token
 * cost, agentsManager/common/ownServer.ts). AI-18 (ANYAG-1125): no time limit there either (it was 60 minutes), and one
 * number for every other model, whatever the answer does (it was 40, 60 while building, 200 with "Run commands").
 * CI-223 (ANYAG-0960): the same for a chat sent from AnyAgent Web, which runs on the computer.
 *
 * Near the limit the UI-185 wrap-up comes (the tools are turned off for the last steps); an answer that stopped with
 * nothing written gets the conclusion call, and "continue" goes on from there.
 */

/** Dev builds only (automated tests): the number in place of AGENT_CENTRAL_MAX_STEPS, so that a test reaches it. */
export const ANYAGENT_AUTOTEST_CENTRAL_MAX_STEPS_ENV = 'ANYAGENT_AUTOTEST_CENTRAL_MAX_STEPS';

/** The model calls one answer may take (Infinity: no limit). `forTests`: the value of the env variable, in a dev build. */
export function agentCentralMaxSteps(ownServer: boolean, forTests?: string): number {
	const test = Number(forTests);
	return ownServer ? Number.POSITIVE_INFINITY : Number.isInteger(test) && test > 0 ? test : AGENT_CENTRAL_MAX_STEPS;
}

/** AI-07: how many tasks of one answer are worked on at the same time ("Concurrent tasks", as for an AI Agent card). */
export const CENTRAL_CONCURRENT_TASKS_SETTING = 'anyagent.agentCentral.concurrentTasks';

/** The number for a value of the setting (the default when it is none). */
export function centralWorkers(value: unknown): number {
	return concurrentTasksOf(value) ?? AI_AGENT_DEFAULTS.agentConcurrentTasks;
}
