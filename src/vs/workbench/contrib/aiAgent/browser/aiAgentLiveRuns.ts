/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { IAiAgentChange } from '../common/aiAgentChanges.js';
import { IAiAgentRunRecord, IAiAgentTraceEntry } from '../common/aiAgentConfig.js';
import { IPermissionRequest } from '../common/permissionRequest.js';
import { IReachState } from '../common/modelReach.js';
import { IIntentTimeline } from '../common/intentPlan.js';
import { JobStore } from '../common/orchestration/jobModel.js';

/*
 * CI-140: the AI Agent cards running in this window, whatever started them (the card's Run, a ticket run, a workflow
 * node, an AI tool). The card shows the live steps from here (the ticket page may be re-rendered while a run goes on),
 * its Stop button cancels the run here, and a card that is already running cannot be started again.
 */

/** What a run knows of protected locations (RunLogProtection). */
export interface IRunWithProtection {
	masker(): Promise<(text: string) => string>;
	isNamedIn(r: Pick<IPermissionRequest, 'tool' | 'args'>): Promise<boolean>;
	pathMasker(): Promise<(text: string) => string>;
}

export interface IAiAgentLiveRun {
	readonly key: string;
	readonly startedAt: number;
	/** CI-212: set again once the model is known (no step limit with a key on the user's own server). */
	maxSteps: number;
	step: number;
	toolCalls: number;
	tokens: number;
	/** CI-191: the cached part of the input tokens so far (undefined: none reported). */
	cached?: number;
	/** CI-191: the round of this run (2 and up: Continue). */
	round?: number;
	/** UI-211: the steps of the rounds before this one. */
	earlierSteps?: number;
	/** The answer text of the current step, as it streams. */
	text: string;
	/** CI-236: the model, key, thinking and limits this run really uses (aiAgentRunStartLine). */
	usedSettings?: string;
	readonly trace: IAiAgentTraceEntry[];
	readonly notices: string[];
	/** CI-141: what the run changed so far (successful tool results only). */
	changes: readonly IAiAgentChange[];
	/** CI-202: the permission request the run waits on (shown on the card with its buttons). */
	permissionRequest?: IPermissionRequest;
	/** CI-217: calls whose result left protected items out (keys of registerLeftOut; the card offers "Allow access…"). */
	leftOut?: string[];
	/** CI-284: the requests nobody answered that were not allowed (keys of registerNotAllowed; the card offers "Always allow"). */
	notAllowed?: string[];
	/** UI-212: the model cannot be reached now; the run waits and tries the same call again. */
	reach?: IReachState;
	/** UI-188: the plan of the run and its timeline so far. */
	intent?: IIntentTimeline;
	/** AI-07: the job of the run: its tasks, steps, tests and decisions as they happen (`intent` is made from it). */
	job?: JobStore;
	/** UI-223: the numbers of its calls that touched a protected place (for whoever sends the calls of `job`). */
	protectedCalls?: ReadonlySet<number>;
	/** The calls that have not ended, with what they were made: nobody has judged yet whether they touch a protected place. `no`: the number in the job. */
	openCalls?: ReadonlyMap<string, { readonly no?: number; readonly tool: string; readonly args: Readonly<Record<string, unknown>> }>;
	/** UI-218: a card of a workflow node: the folder of its workflow (node ids repeat in other workflows). */
	workflow?: string;
	/** CI-264: its masker takes out what came from protected locations in the texts above, for whoever sends or saves them (`result` has none). */
	protection?: IRunWithProtection;
	/** Set when the run ended (kept until the next run of the card starts). */
	result?: IAiAgentRunRecord;
	readonly cts: CancellationTokenSource;
}

/** UI-218: a card whose Run / Continue was pressed and whose run has not started yet, or could not be started. */
export interface IAiAgentStart {
	readonly at: number;
	/** Why it could not be started (as it came). Kept until the card starts again. */
	readonly error?: string;
	/** CI-321: what it waits for before it starts, e.g. "Waits for the repair of ABC-0012". `cancel`: Stop. */
	readonly waits?: { readonly text: string; readonly cancel: () => void };
}

class AiAgentLiveRuns {
	private readonly runs = new Map<string, IAiAgentLiveRun>();
	private readonly starts = new Map<string, IAiAgentStart>();
	private readonly _onDidChange = new Emitter<string>();
	/** Fires with the card key whenever a run of that card changes. */
	readonly onDidChange: Event<string> = this._onDidChange.event;

	/** The key of a ticket card: the ticket folder and the card id. */
	cardKey(ticketFolder: string, fieldIdOrLabel: string): string {
		return `${ticketFolder.replace(/[/\\]+$/, '')}#${fieldIdOrLabel}`;
	}

	/** Keys of the cards running now. */
	running(): Set<string> {
		return new Set([...this.runs.values()].filter(r => !r.result).map(r => r.key));
	}

	/** UI-218: Run / Continue was pressed: the card says so until its run starts. False: it starts or runs already. */
	beginStart(key: string): boolean {
		if (this.isRunning(key) || this.isStarting(key)) {
			return false;
		}
		this.starts.set(key, { at: Date.now() });
		this._onDidChange.fire(key);
		return true;
	}

	/** CI-321: the start of a card waits (undefined: it goes on), also of one nobody pressed Run on (a run of its whole ticket). */
	startWaits(key: string, waits: IAiAgentStart['waits']): void {
		const at = this.starts.get(key)?.at ?? Date.now();
		this.starts.set(key, { at, ...(waits ? { waits } : {}) });
		this._onDidChange.fire(key);
	}

	isStarting(key: string): boolean {
		const start = this.starts.get(key);
		return !!start && start.error === undefined;
	}

	/** The start going on, or the last one that failed. */
	startOf(key: string): IAiAgentStart | undefined {
		return this.starts.get(key);
	}

	/** The start is over. `error` counts only when no run came of it (a run shows its own error). True: the start failed. */
	endStart(key: string, error?: string): boolean {
		const start = this.starts.get(key);
		if (!start || start.error !== undefined) {
			return false;
		}
		if (error === undefined) {
			this.starts.delete(key);
		} else {
			this.starts.set(key, { at: start.at, error });
		}
		this._onDidChange.fire(key);
		return error !== undefined;
	}

	get(key: string): IAiAgentLiveRun | undefined {
		return this.runs.get(key);
	}

	/** UI-218: the run of a workflow node's card started last (`suffix`: `#<node>#<card>`). */
	newestOfNode(workflow: string, suffix: string): IAiAgentLiveRun | undefined {
		return [...this.runs.values()].filter(r => r.workflow === workflow && r.key.endsWith(suffix)).sort((a, b) => b.startedAt - a.startedAt)[0];
	}

	isRunning(key: string): boolean {
		const run = this.runs.get(key);
		return !!run && !run.result;
	}

	start(key: string, maxSteps: number, cts: CancellationTokenSource): IAiAgentLiveRun {
		const run: IAiAgentLiveRun = { key, startedAt: Date.now(), maxSteps, step: 0, toolCalls: 0, tokens: 0, text: '', trace: [], notices: [], changes: [], cts };
		this.starts.delete(key);
		this.runs.set(key, run);
		this._onDidChange.fire(key);
		return run;
	}

	changed(key: string): void {
		this._onDidChange.fire(key);
	}

	finish(key: string, result: IAiAgentRunRecord): void {
		const run = this.runs.get(key);
		if (run) {
			run.result = result;
		}
		this._onDidChange.fire(key);
	}

	/**
	 * CI-152: a run that ended before it started (no goal, a {variable} without a value ...): the card shows this result
	 * instead of an older one. Does nothing while the card is running (that run's own result comes with `finish`).
	 */
	ended(key: string, result: IAiAgentRunRecord): void {
		if (this.isRunning(key)) {
			return;
		}
		this.starts.delete(key);
		this.runs.set(key, { key, startedAt: Date.now(), maxSteps: 0, step: 0, toolCalls: 0, tokens: 0, text: '', trace: [], notices: [], changes: [], result, cts: new CancellationTokenSource() });
		this._onDidChange.fire(key);
	}

	/** Stops a running card. Returns false when it is not running. */
	stop(key: string): boolean {
		const run = this.runs.get(key), waits = this.starts.get(key)?.waits;
		if (waits) {
			waits.cancel();
			return true;
		}
		if (!run || run.result) {
			return false;
		}
		run.cts.cancel();
		return true;
	}
}

export const aiAgentLiveRuns = new AiAgentLiveRuns();
