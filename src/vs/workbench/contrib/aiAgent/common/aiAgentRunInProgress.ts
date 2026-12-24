/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { isRunLogFile } from './aiAgentRunLog.js';
import { AI_AGENT_NODE_RUNS_DIR } from './aiAgentOutput.js';
import { IAiAgentProgress, pickAiAgentProgress } from './aiAgentProgress.js';

/*
 * CI-248: the progress of a ticket's AI Agent card while it runs: one file per card,
 * `<ticket>/.agents/ai_agent_runs/<card>.progress.json`, written again after the steps (AiAgentProgressSaver). It is no
 * second home of a result: it holds only a run that has not ended yet. The end of the run is saved in the ticket value
 * and the file goes; a file that is still there with no run going on is a run that was interrupted (AnyAgent froze, was
 * closed or crashed), and Continue goes on from it. A value saved after it always wins.
 */

export interface IAiAgentRunInProgress {
	readonly version: 1;
	readonly startedAt: string;
	readonly savedAt: string;
	readonly steps: number;
	readonly toolCalls: number;
	readonly model?: string;
	readonly provider?: string;
	/** "What was done" in this round so far (numbered lines, secrets masked). */
	readonly whatWasDone: string;
	/** What Continue goes on from (the shape a stopped run saves in the ticket value). */
	readonly progress: IAiAgentProgress;
}

/** The file of a card, below the ticket's `.agents` folder. */
export function runInProgressPath(cardId: string): string[] {
	return ['.agents', AI_AGENT_NODE_RUNS_DIR, `${cardId.replace(/[^A-Za-z0-9_-]+/g, '_').slice(0, 80) || 'x'}.progress.json`];
}

/** Whether a changed file is a progress file or a run log (CI-254), or a temporary copy: nothing on screen depends on it while it is written. */
export function isRunInProgressFile(path: string): boolean {
	return isRunLogFile(path) || path.includes('.progress.json') && /[/\\]\.agents[/\\]ai_agent_runs[/\\][A-Za-z0-9_-]+\.progress\.json[^/\\]*$/.test(path);
}

export function parseRunInProgress(text: string): IAiAgentRunInProgress | undefined {
	let o: Record<string, unknown>;
	try {
		const parsed: unknown = JSON.parse(text);
		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
			return undefined;
		}
		o = parsed as Record<string, unknown>;
	} catch {
		return undefined;
	}
	const progress = pickAiAgentProgress(o.progress);
	const str = (v: unknown) => typeof v === 'string' ? v : '';
	const num = (v: unknown) => typeof v === 'number' && isFinite(v) && v >= 0 ? Math.floor(v) : 0;
	if (o.version !== 1 || !progress || !Number.isFinite(Date.parse(str(o.savedAt)))) {
		return undefined;
	}
	return {
		version: 1, startedAt: str(o.startedAt), savedAt: str(o.savedAt), steps: num(o.steps), toolCalls: num(o.toolCalls),
		...(str(o.model) ? { model: str(o.model) } : {}), ...(str(o.provider) ? { provider: str(o.provider) } : {}),
		whatWasDone: str(o.whatWasDone), progress
	};
}

/** The interrupted run of a card whose ticket value holds a run that ended at `lastExecuted`; undefined when that value is newer. */
export function interruptedRunOf(text: string, lastExecuted: string | undefined): IAiAgentRunInProgress | undefined {
	const run = parseRunInProgress(text);
	const ended = Date.parse(lastExecuted ?? '');
	return run && !(Number.isFinite(ended) && ended >= Date.parse(run.savedAt)) ? run : undefined;
}

/** What the card says about an interrupted run. `hasResult`: the result of an earlier run is shown below it. */
export function interruptedRunText(run: IAiAgentRunInProgress, savedAt: string, hasResult: boolean): string {
	return `The last run was interrupted after step ${run.steps}: AnyAgent was closed or stopped working while it was running. Its progress was saved at ${savedAt}. Press Continue to go on from there, or Run to start over.${hasResult ? ' The answer below is from the run before it.' : ''}`;
}
