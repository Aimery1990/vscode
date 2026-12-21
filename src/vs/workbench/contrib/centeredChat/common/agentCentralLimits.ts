/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { AGENT_CENTRAL_CODING_MAX_STEPS, AGENT_CENTRAL_MAX_STEPS } from './agentCentralTools.js';

/*
 * CI-212 (ANYAG-0904): the limits of one Agent Central answer.
 *
 * Before CI-212 an answer had only a step limit (AGENT_CENTRAL_MAX_STEPS, or AGENT_CENTRAL_CODING_MAX_STEPS with "Run
 * commands"); the desktop had no time limit (only AnyAgent Web stops a reply after AGENT_CENTRAL_WEB_TIMEOUT_MS). With a
 * model on the user's own server (no per-token cost, agentsManager/common/ownServer.ts) there is no step limit but a
 * time limit: the UI-185 wrap-up then comes near the time limit (the tools are turned off for the last steps) and an
 * answer stopped by the time limit with nothing written gets the conclusion call, like one stopped by the step limit.
 */

/** The time limit of an Agent Central answer whose model runs on the user's own server. */
export const AGENT_CENTRAL_OWN_SERVER_TIME_LIMIT_MS = 60 * 60_000;

/** AnyAgent Web: a reply is stopped after this time (the website waits for it). */
export const AGENT_CENTRAL_WEB_TIMEOUT_MS = 5 * 60_000;

/** AnyAgent Web, own server: the answer's own time limit, early enough for the wrap-up and the conclusion call. */
export const AGENT_CENTRAL_WEB_OWN_SERVER_TIME_LIMIT_MS = AGENT_CENTRAL_WEB_TIMEOUT_MS - 60_000;

/**
 * Dev builds only (automated tests): the own-server time limit in seconds, so a test can reach it in a short run.
 * Read by the Agent Central widget; ignored in a built app.
 */
export const ANYAGENT_AUTOTEST_CENTRAL_TIME_LIMIT_ENV = 'ANYAGENT_AUTOTEST_CENTRAL_TIME_LIMIT_SEC';

export interface IAgentCentralLimits {
	/** Model calls of the answer (Infinity: no step limit). */
	readonly maxSteps: number;
	/** The answer's time limit (undefined: none). */
	readonly timeLimitMs?: number;
}

/** The limits of one answer: `ownServer` (the model's key runs on the user's own server), `coding` ("Run commands" on), `web` (AnyAgent Web). */
export function agentCentralLimits(o: { readonly ownServer: boolean; readonly coding: boolean; readonly web?: boolean; readonly testTimeLimitMs?: number }): IAgentCentralLimits {
	if (!o.ownServer) {
		return { maxSteps: o.coding ? AGENT_CENTRAL_CODING_MAX_STEPS : AGENT_CENTRAL_MAX_STEPS };
	}
	const timeLimitMs = o.testTimeLimitMs && o.testTimeLimitMs > 0 ? o.testTimeLimitMs : o.web ? AGENT_CENTRAL_WEB_OWN_SERVER_TIME_LIMIT_MS : AGENT_CENTRAL_OWN_SERVER_TIME_LIMIT_MS;
	return { maxSteps: Number.POSITIVE_INFINITY, timeLimitMs };
}

/** A test time limit from the env value (seconds; undefined when unset or not a positive number). */
export function testTimeLimitMsOf(value: string | undefined): number | undefined {
	const n = Number(value);
	return value && Number.isFinite(n) && n > 0 ? Math.round(n * 1000) : undefined;
}

/** "60 minutes", "45 seconds" */
export function timeLimitWords(ms: number): string {
	const s = Math.round(ms / 1000);
	if (s % 60 === 0) {
		const m = s / 60;
		return `${m} minute${m === 1 ? '' : 's'}`;
	}
	return `${s} second${s === 1 ? '' : 's'}`;
}

/**
 * CI-212: the line Agent Central adds when an answer stopped at its time limit (own server: no step limit). `answered`:
 * the answer above was written (by the model or the conclusion call) from what was read.
 */
export function agentCentralTimeLimitMessage(timeLimitMs: number, answered: boolean, chinese = false): string {
	if (chinese) {
		const sec = Math.round(timeLimitMs / 1000);
		// allow-any-unicode-next-line
		const span = sec % 60 === 0 ? `${sec / 60} 分钟` : `${sec} 秒`;
		return answered
			// allow-any-unicode-next-line
			? `**我在 ${span}的时间上限处停下了**（自己的服务器，不限步数），上面的回答来自目前读到的内容。回复"继续"，我会从这里接着查。`
			// allow-any-unicode-next-line
			: `**我在 ${span}的时间上限处停下了**（自己的服务器，不限步数），还没有做完。回复"继续"，我会从这里接着做。`;
	}
	const words = timeLimitWords(timeLimitMs);
	return answered
		? `**I stopped at the time limit of ${words}** (own server: no step limit), so the answer above is from what I read so far. Say "continue" and I will go on from here.`
		: `**I stopped at the time limit of ${words}** (own server: no step limit) before I finished. Say "continue" and I will go on from here.`;
}
