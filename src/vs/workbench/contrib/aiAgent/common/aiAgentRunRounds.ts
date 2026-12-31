/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import type { IRunLogLine } from './aiAgentRunLog.js';

/*
 * UI-211 (ANYAG-1057): the rounds of one run log. A log file holds one run: Run starts a file, each Continue adds a round
 * to the same file (`continue` line). Only a log over 30 MB, or a run from before there were logs, goes on in a new file:
 * its first line is a `run_start` with the number of that round, and the `continue` line follows. The `run_end` line keeps
 * the list of the rounds, so the end of a file is enough to list it. Pure.
 */

export type RunResult = 'running' | 'done' | 'failed' | 'stopped' | 'interrupted';
export const RUN_RESULT_LABELS: Readonly<Record<RunResult, string>> = { running: 'Running', done: 'Done', failed: 'Failed', stopped: 'Stopped', interrupted: 'Interrupted' };

const ENDS: readonly unknown[] = ['done', 'failed', 'stopped', 'interrupted'];

/** What a run that ended with this reason (AgentStopReason) is called in the list. */
export function runResultOf(reason: string): RunResult {
	return reason === 'done' ? 'done' : reason === 'error' ? 'failed' : 'stopped';
}

export interface IRunLogRound {
	/** 1: started with Run; 2 and up: Continue. */
	readonly n: number;
	readonly at: string;
	/** The time of its last line. */
	last: string;
	/** Undefined: it has not ended (it goes on, or AnyAgent was closed). */
	state?: Exclude<RunResult, 'running'>;
	/** UI-216: it ended by itself with work left: the words of the card (runShortfall). */
	open?: string;
	/** CI-320: how many problems it found besides its task. */
	issues?: number;
	/** The steps as the card counts them (turns of the model). */
	steps?: number;
	ms?: number;
}

/** What a log knows of the rounds that are not in it. */
export interface IEarlierRounds {
	readonly rounds: number;
	readonly steps?: number;
	readonly ms?: number;
	readonly savedAt?: string;
}

/** The list a `run_end` line keeps is left out when it is longer than this (the whole file is read then). */
const MAX_SUMMARY_CHARS = 6000;

const str = (v: unknown) => typeof v === 'string' ? v : undefined;
const num = (v: unknown) => typeof v === 'number' && isFinite(v) ? v : undefined;
/** Only the words of the card, whatever a log says (a log from before UI-229 has the older ones). */
const openWork = (v: unknown) => v === 'Finished, not all checked' ? 'Done conditionally' : v === 'Finished, not all done' || v === 'Done conditionally' || v === 'Goal not reached' ? v : undefined;
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Reads the lines of a log one after the other; a scan gives only the fields it needs. */
export class RunLogRounds {
	rounds: IRunLogRound[] = [];
	/** The log file the earlier rounds are in. */
	continuedFrom: string | undefined;
	earlier: IEarlierRounds | undefined;
	/** The log holds a short record of the earlier rounds. */
	kept = false;

	add(l: IRunLogLine): void {
		const now = this.rounds[this.rounds.length - 1];
		switch (l.t) {
			case 'run_start':
				this.continuedFrom = str(l.continued_from);
				if (!((num(l.round) ?? 1) > 1)) {
					this.rounds.push({ n: 1, at: l.at, last: l.at });
				}
				return;
			case 'continue': {
				if (now && !now.state) {
					now.state = 'interrupted';
				}
				const e = isRecord(l.earlier) ? l.earlier : undefined;
				if (!now && e) {
					this.earlier = readEarlier(e);
				}
				this.rounds.push({ n: num(l.round) ?? (now?.n ?? 0) + 1, at: l.at, last: l.at });
				return;
			}
			case 'earlier_rounds':
				this.kept = true;
				return;
			case 'interrupted':
				if (now && !now.state) {
					now.state = 'interrupted';
				}
				return;
		}
		if (!now || now.state) {
			return;
		}
		now.last = l.at || now.last;
		if (l.t === 'run_end') {
			const totals = isRecord(l.totals) ? l.totals : {};
			const state = runResultOf(str(l.reason) ?? '');
			now.state = state === 'running' ? 'stopped' : state;
			now.steps = num(totals.model_turns) ?? now.steps;
			now.ms = num(totals.duration_ms);
			now.open = now.state === 'done' ? openWork(l.open_work) : undefined;
			now.issues = Array.isArray(l.issues) && l.issues.length ? l.issues.length : undefined;
		} else {
			const turn = num(l.turn);
			if (turn !== undefined) {
				now.steps = Math.max(now.steps ?? 0, turn);
			}
		}
	}

	clone(): RunLogRounds {
		const c = new RunLogRounds();
		c.rounds = this.rounds.map(r => ({ ...r }));
		c.continuedFrom = this.continuedFrom;
		c.earlier = this.earlier;
		c.kept = this.kept;
		return c;
	}

	/** The fields a `run_end` line gets. */
	summary(): Record<string, unknown> {
		const s = {
			rounds: this.rounds.map(r => ({ n: r.n, at: r.at, last: r.last, state: r.state, open: r.open, issues: r.issues, steps: r.steps, ms: r.ms })),
			...(this.continuedFrom ? { continued_from: this.continuedFrom } : {}), ...(this.earlier ? { earlier: { rounds: this.earlier.rounds, steps: this.earlier.steps, duration_ms: this.earlier.ms, saved_at: this.earlier.savedAt } } : {}), ...(this.kept ? { earlier_kept: true } : {})
		};
		return JSON.stringify(s).length > MAX_SUMMARY_CHARS ? {} : s;
	}

	/** The rounds of a log whose last line is `l`; undefined when that line does not have them. */
	static ofEnd(l: IRunLogLine | undefined): RunLogRounds | undefined {
		if (l?.t !== 'run_end' || !Array.isArray(l.rounds) || !l.rounds.length) {
			return undefined;
		}
		const out = new RunLogRounds();
		for (const r of l.rounds as unknown[]) {
			if (!isRecord(r) || num(r.n) === undefined || str(r.at) === undefined || !ENDS.includes(r.state)) {
				return undefined;
			}
			out.rounds.push({ n: num(r.n)!, at: str(r.at)!, last: str(r.last) ?? str(r.at)!, state: r.state as IRunLogRound['state'], ...(openWork(r.open) ? { open: openWork(r.open) } : {}), ...(num(r.issues) ? { issues: num(r.issues) } : {}), steps: num(r.steps), ms: num(r.ms) });
		}
		out.continuedFrom = str(l.continued_from);
		out.earlier = isRecord(l.earlier) ? readEarlier(l.earlier) : undefined;
		out.kept = l.earlier_kept === true;
		return out;
	}
}

function readEarlier(e: Record<string, unknown>): IEarlierRounds {
	return { rounds: num(e.rounds) ?? 1, steps: num(e.steps), ms: num(e.duration_ms), savedAt: str(e.saved_at) };
}

const HEAD = /^\{"t":"([a-z_]+)","at":"([^"\\]*)"(?:,"(?:step|after_step)":\d+)?(?:,"turn":(\d+))?/;
/** Lines that are read whole; of any other only its time and turn. */
const WHOLE: ReadonlySet<string> = new Set(['run_start', 'continue', 'run_end', 'interrupted']);

/** Adds whole lines of a log file to `rounds` without reading what the steps say (a log can have many MB). */
export function scanRunLog(text: string, rounds: RunLogRounds): void {
	for (let at = 0; at < text.length;) {
		const nl = text.indexOf('\n', at);
		const end = nl < 0 ? text.length : nl;
		const head = HEAD.exec(text.slice(at, Math.min(end, at + 200)));
		if (head) {
			if (WHOLE.has(head[1])) {
				try {
					rounds.add(JSON.parse(text.slice(at, end)));
				} catch { /* a torn line */ }
			} else {
				rounds.add({ t: head[1], at: head[2], ...(head[3] ? { turn: Number(head[3]) } : {}) });
			}
		}
		at = end + 1;
	}
}
