/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { callOfSteps, formatAiAgentStep } from '../common/aiAgentOutput.js';
import { readIntentTimeline } from '../common/intentPlan.js';
import { GETTING_READY } from '../common/orchestration/atWork.js';
import { IWebJob, webStepsOfJob } from '../common/orchestration/jobWebSteps.js';
import { mapRecordTexts } from '../common/protectedRecord.js';
import { IWebSteps, IWebStepsRequest, webStepsOf } from '../common/webSteps.js';
import { IWebGraph, IWebGraphRequest } from '../common/webGraph.js';
import { IAiAgentLiveRun } from './aiAgentLiveRuns.js';
import { webGraphOfJob } from './orchestration/jobForWeb.js';

/**
 * The calls of an AI Agent card that runs now, for the website and the phone. Nothing of a protected place leaves this
 * computer, also while its call waits for the user, works, or has just ended: a call is only judged with its result, so
 * the open ones are looked at here, and every text goes through the mask of all protected paths (as in the run log).
 * `callText`: what a call was made with and gave, from the log. `secrets`: for every text that leaves.
 */
export async function liveStepsForWeb(live: IAiAgentLiveRun, request: IWebStepsRequest, callText: (no: number) => Promise<string | undefined>, secrets: (text: string) => string): Promise<IWebSteps> {
	const { job, named, hide, safe, shown, trace } = await guarded(live, callText, secrets);
	if (job) {
		return webStepsOfJob(job, request, safe);
	}
	const isOpen = (tool: string) => named.some(c => c.tool === tool);
	const timeline = shown && mapRecordTexts({ ...shown, entries: shown.entries.map(e => e.k === 'step' && e.state === 'running' && isOpen(e.tool) ? { ...e, why: undefined, protected: true as const } : e) }, hide);
	const calls = timeline ? callOfSteps(timeline, trace) : undefined;
	const steps = webStepsOf(timeline, i => { const at = calls?.get(i); return at === undefined || at < 0 ? undefined : formatAiAgentStep(trace[at]); }, true, request, safe);
	// (UI-235: always an answer to what goes on now: without one the page takes this computer for an older one)
	return request.full || request.step !== undefined ? steps : { ...steps, now: steps.total ? [] : [{ text: GETTING_READY, ms: Math.max(0, Date.now() - live.startedAt) }] };
}

/** UI-236: the graph of the tasks of a run that goes on, with the same protection. */
export async function liveGraphForWeb(live: IAiAgentLiveRun, request: IWebGraphRequest, callText: (no: number) => Promise<string | undefined>, secrets: (text: string) => string): Promise<IWebGraph> {
	const { job, safe } = await guarded(live, callText, secrets);
	return job ? webGraphOfJob(job, request, safe) : {
		at: Date.now(), v: 'getting-ready', running: true, none: 'The graph appears here as soon as the work is planned.',
		head: [{ c: 'job-now', n: [{ c: 'job-now-line', n: [{ t: 'span', c: 'job-now-text', n: [GETTING_READY] }, { t: 'span', c: 'job-clock', since: live.startedAt }] }] }]
	};
}

/** What a run that goes on is made of at this moment, and the mask for its texts. */
async function guarded(live: IAiAgentLiveRun, callText: (no: number) => Promise<string | undefined>, secrets: (text: string) => string) {
	const { protection, job } = live;
	// (one moment of the run: what begins or ends while we look is in the next answer)
	const open = [...live.openCalls?.values() ?? []];
	const events = [...job?.events ?? []];
	const judged = [...live.protectedCalls ?? []];
	const intent = readIntentTimeline(live.intent);
	const shown = intent && { ...intent, entries: [...intent.entries] };
	const trace = [...live.trace];

	const named = protection ? (await Promise.all(open.map(async c => await protection.isNamedIn({ tool: c.tool, args: JSON.stringify(c.args) }) ? [c] : []))).flat() : [];
	const [mask, paths] = protection ? await Promise.all([protection.masker(), protection.pathMasker()]) : [];
	const hide = (t: string) => mask && paths ? mask(paths(t)) : t;
	const safe = (t: string) => secrets(hide(t));
	const noReason = new Set(named.flatMap(c => c.no ?? []));
	const web: IWebJob | undefined = job && { job: job.job, events, running: true, startedAt: live.startedAt, protectedCalls: new Set([...judged, ...noReason]), noReason, callText };
	return { job: web, named, hide, safe, shown, trace };
}
