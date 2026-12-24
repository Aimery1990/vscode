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

/*
 * CI-140: the AI Agent cards running in this window, whatever started them (the card's Run, a ticket run, a workflow
 * node, an AI tool). The card shows the live steps from here (the ticket page may be re-rendered while a run goes on),
 * its Stop button cancels the run here, and a card that is already running cannot be started again.
 */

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
	/** UI-212: the model cannot be reached now; the run waits and tries the same call again. */
	reach?: IReachState;
	/** UI-188: the plan of the run and its timeline so far. */
	intent?: IIntentTimeline;
	/** CI-264: masks what came from protected locations in the texts above, for whoever sends or saves them (`result` has none). */
	masker?: () => Promise<(text: string) => string>;
	/** Set when the run ended (kept until the next run of the card starts). */
	result?: IAiAgentRunRecord;
	readonly cts: CancellationTokenSource;
}

class AiAgentLiveRuns {
	private readonly runs = new Map<string, IAiAgentLiveRun>();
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

	get(key: string): IAiAgentLiveRun | undefined {
		return this.runs.get(key);
	}

	isRunning(key: string): boolean {
		const run = this.runs.get(key);
		return !!run && !run.result;
	}

	start(key: string, maxSteps: number, cts: CancellationTokenSource): IAiAgentLiveRun {
		const run: IAiAgentLiveRun = { key, startedAt: Date.now(), maxSteps, step: 0, toolCalls: 0, tokens: 0, text: '', trace: [], notices: [], changes: [], cts };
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
		this.runs.set(key, { key, startedAt: Date.now(), maxSteps: 0, step: 0, toolCalls: 0, tokens: 0, text: '', trace: [], notices: [], changes: [], result, cts: new CancellationTokenSource() });
		this._onDidChange.fire(key);
	}

	/** Stops a running card. Returns false when it is not running. */
	stop(key: string): boolean {
		const run = this.runs.get(key);
		if (!run || run.result) {
			return false;
		}
		run.cts.cancel();
		return true;
	}
}

export const aiAgentLiveRuns = new AiAgentLiveRuns();
