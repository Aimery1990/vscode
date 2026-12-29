/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { AgentStopReason, IAgentUsage } from '../../common/agentLoop.js';
import { tokensTowardLimit } from '../../common/agentLongRun.js';
import { IJobLimits } from './jobHost.js';

/*
 * AI-07: the limits the user set for a job (model turns, tokens, time), shared by all its loops. A loop counts its own
 * turns and tokens from 0 and compares them with a limit. So it does not get the job's limit, but that limit minus what
 * the others used; it asks before every turn (IAgentLoopCallbacks.stepLimit, tokenLimit), because the others go on.
 *
 * `worker` is the name of one LOOP. A second conversation of the same task counts from 0 again and needs a name of its
 * own ("T1#2"). With a name used twice, or tokens without a name, a loop is told too much when it asks what is left;
 * but the job never goes past its limit: once that is used up, every loop gets 0.
 */

interface ICount {
	turns: number;
	input: number;
	output: number;
	cached: number;
}

const NOTHING: Readonly<ICount> = { turns: 0, input: 0, output: 0, cached: 0 };
const NO_NAME = '';

export class JobBudget {
	private readonly startedAt = Date.now();
	private readonly all: ICount = { ...NOTHING };
	private readonly own = new Map<string, ICount>();
	private readonly byModel: Record<string, ICount> = {};

	constructor(private readonly limits: IJobLimits) { }

	/** A model turn of a loop begins (its event `step_start`). `turns`: those a tool call made itself (IAgentToolOutcome.subSteps) count too. */
	addTurn(worker: string, turns = 1): void {
		this.all.turns += turns;
		this.ownOf(worker).turns += turns;
	}

	/**
	 * Tokens of a model call (the event `usage` of a loop). `worker`: the loop that made it. A call outside the workers
	 * (RoleCalls) has a name of its own. Without a name they may be anybody's: they only count for the whole job.
	 */
	addTokens(use: IAgentUsage, worker = NO_NAME, model?: string): void {
		for (const c of [this.all, this.ownOf(worker), ...(model ? [this.byModel[model] ??= { ...NOTHING }] : [])]) {
			c.input += use.input;
			c.output += use.output;
			c.cached += use.cached ?? 0;
		}
	}

	/** Everything the job used, for its result. */
	total(): { readonly turns: number; readonly usage: IAgentUsage; readonly byModel: Readonly<Record<string, IAgentUsage>> } {
		return { turns: this.all.turns, usage: usageOf(this.all), byModel: Object.fromEntries(Object.entries(this.byModel).map(([m, c]) => [m, usageOf(c)])) };
	}

	/** For runAgentLoop: the step limit of this loop now (Infinity: none). */
	stepLimitFor(worker: string): number {
		const max = this.limits.maxSteps;
		return this.all.turns >= max ? 0 : max - this.all.turns + (this.own.get(worker) ?? NOTHING).turns;
	}

	/** For runAgentLoop: the token limit of this loop now (undefined: none). */
	tokenLimitFor(worker: string): number | undefined {
		const max = this.maxTokens;
		if (!Number.isFinite(max)) {
			return undefined;
		}
		const used = tokensTowardLimit(this.all);
		return used >= max ? 0 : max - used + tokensTowardLimit(this.own.get(worker) ?? NOTHING) + tokensTowardLimit(this.own.get(NO_NAME) ?? NOTHING);
	}

	/** The time a loop that starts now may take (undefined: no limit). Never 0: runAgentLoop reads 0 as "no limit". */
	timeLeftMs(): number | undefined {
		return Number.isFinite(this.maxMs) ? Math.max(1, this.maxMs - this.elapsedMs) : undefined;
	}

	/**
	 * The limit that is used up: no loop may start a turn any more. A turn that runs was counted when it began and ends
	 * normally. `max_steps` comes last: with it, the work of the last turns may still be checked (role calls are no turns).
	 */
	reached(): AgentStopReason | undefined {
		return tokensTowardLimit(this.all) >= this.maxTokens ? 'token_budget'
			: this.elapsedMs >= this.maxMs ? 'timeout'
				: this.all.turns >= this.limits.maxSteps ? 'max_steps' : undefined;
	}

	/** Half of a limit is used: what the job can do without does not begin any more, so that enough is left for the rest. */
	get isShort(): boolean {
		return this.all.turns >= this.limits.maxSteps / 2 || tokensTowardLimit(this.all) >= this.maxTokens / 2 || this.elapsedMs >= this.maxMs / 2;
	}

	// Infinity: this limit is not set

	private get maxTokens(): number {
		return this.limits.maxTotalTokens ?? Infinity;
	}

	private get maxMs(): number {
		// 0: none, as runAgentLoop reads it
		return this.limits.timeLimitMs || Infinity;
	}

	private get elapsedMs(): number {
		return Date.now() - this.startedAt;
	}

	private ownOf(worker: string): ICount {
		let c = this.own.get(worker);
		if (!c) {
			this.own.set(worker, c = { ...NOTHING });
		}
		return c;
	}
}

function usageOf(c: ICount): IAgentUsage {
	return { input: c.input, output: c.output, ...(c.cached ? { cached: c.cached } : {}) };
}
