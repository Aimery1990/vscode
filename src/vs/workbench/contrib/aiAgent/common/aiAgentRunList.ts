/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { NOT_CHECKED } from './deliveryState.js';
import { IAiAgentRunRecord } from './aiAgentConfig.js';
import { aiAgentOpenWork } from './aiAgentOutput.js';
import { whatWasDone } from './aiAgentProgress.js';
import { IAiAgentRunInProgress } from './aiAgentRunInProgress.js';
import { runLogDuration, runLogTime } from './aiAgentRunLog.js';
import { IEarlierRounds, IRunLogRound, RUN_RESULT_LABELS, RunLogRounds, RunResult, runResultOf } from './aiAgentRunRounds.js';
import { issuesIn } from './otherProblems.js';
import { PROTECTED_IN_TEXT } from './protectedRecord.js';

/*
 * UI-211 (ANYAG-1057): the runs of an AI Agent card, newest first: one entry per press of Run, with its rounds (Continue).
 * They come from the logs of the card; a run (or the first rounds of one) that has no log is there with what was saved of
 * it: the card's saved run, or the progress file of an interrupted run. A time, a result or a number of steps that was not
 * recorded is left out. Pure: the files are read in browser/aiAgentRunHistory.ts.
 */

export const SHORT_RECORD_ONLY = 'Short record only';

/** The times, result, steps and duration of a run or a round; what was not recorded is not there. */
export interface IRunListFacts {
	/** ISO time. */
	readonly started?: string;
	/** The start was not recorded: it was before this time. */
	readonly before?: string;
	readonly state?: RunResult;
	/** UI-216: a run that is done but left work: the words of its card, instead of "Done". */
	readonly open?: string;
	/** CI-320: how many problems it found besides its task. */
	readonly issues?: number;
	readonly steps?: number;
	readonly ms?: number;
	/** There is no full log of it. */
	readonly short?: boolean;
}

export interface IRunListRound extends IRunListFacts {
	readonly id: string;
	readonly label: string;
}

export interface IRunListEntry extends IRunListFacts {
	readonly id: string;
	/** Newest first; none when the run has one round only. */
	readonly rounds: readonly IRunListRound[];
}

/** What opens for an id of the list. */
export type RunListPlace =
	| { readonly stem: string; readonly round?: { readonly index: number; readonly of: number } | 'earlier' }
	| { readonly saved: number };

export interface IRunList {
	readonly runs: readonly IRunListEntry[];
	readonly places: ReadonlyMap<string, RunListPlace>;
}

export interface IRunLogFacts {
	/** The name of the log without its ending (parseRunLogName), and its place in time among the logs of the card. */
	readonly stem: string;
	readonly order: string;
	readonly rounds: RunLogRounds;
	/** A window writes to it now. */
	readonly running: boolean;
}

/** A run as it was saved without a log: in the card's value, or in the progress file. */
export interface ISavedRun {
	readonly state?: RunResult;
	readonly open?: string;
	readonly issues?: number;
	readonly started?: string;
	/** ISO time; '' when it was not recorded. */
	readonly ended: string;
	readonly round: number;
	readonly steps?: number;
	readonly ms?: number;
	/** All rounds up to this one together. */
	readonly all: { readonly steps?: number; readonly ms?: number };
	readonly text: string;
}

const iso = (ms: number) => isFinite(ms) ? new Date(ms).toISOString() : undefined;

/** The card's saved run (undefined: none, or it ended before its first step). */
export function savedRunOfRecord(r: IAiAgentRunRecord | undefined): ISavedRun | undefined {
	const ended = Date.parse(r?.lastExecuted ?? '');
	if (!r || (!r.steps && !r.toolCalls)) {
		return undefined;
	}
	const done = r.whatWasDone ?? (r.trace.length ? whatWasDone(r.trace, r.changes ?? []) : '');
	const open = aiAgentOpenWork(r);
	const issues = issuesIn(r.otherProblems);
	return {
		state: runResultOf(r.stopReason), ...(open ? { open } : {}), ...(issues ? { issues } : {}), ended: isFinite(ended) ? r.lastExecuted : '', round: r.round ?? 1, steps: r.steps, all: { steps: r.allRounds?.steps ?? r.steps, ms: r.allRounds?.durationMs ?? r.durationMs },
		...(r.durationMs > 0 ? { ms: r.durationMs, ...(isFinite(ended) ? { started: iso(ended - r.durationMs) } : {}) } : {}),
		text: r.progress?.text ?? (done ? `=== WHAT WAS DONE IN ROUND ${r.round ?? 1} ===\n${done}` : '')
	};
}

/** An interrupted run, from its progress file. */
export function savedRunOfProgress(p: IAiAgentRunInProgress | undefined): ISavedRun | undefined {
	if (!p) {
		return undefined;
	}
	const start = Date.parse(p.startedAt);
	const ms = Date.parse(p.savedAt) - start;
	return {
		state: 'interrupted', ended: p.savedAt, round: p.progress.rounds, steps: p.steps, all: { steps: p.progress.totals.steps, ms: p.progress.totals.durationMs },
		...(isFinite(start) ? { started: p.startedAt } : {}), ...(ms >= 0 ? { ms } : {}), text: p.progress.text
	};
}

/** The saved run is written a moment after the log's last line. */
const SAVE_DELAY_MS = 60_000;

const minus = (all: number | undefined, part: number | undefined) => all !== undefined && part !== undefined && all >= part ? all - part : undefined;
const sum = (values: readonly (number | undefined)[]) => values.every((v): v is number => v !== undefined) ? values.reduce((a, b) => a + b, 0) : undefined;
const roundsLabel = (last: number) => last > 1 ? `Rounds 1 to ${last}` : 'Round 1';

/** `saved`: newest first (the interrupted run, the card's saved run); their index is their place (`RunListPlace.saved`). */
export function buildRunList(logs: readonly IRunLogFacts[], saved: readonly (ISavedRun | undefined)[], nowMs: number): IRunList {
	const places = new Map<string, RunListPlace>();
	const runs: (IRunListEntry & { readonly time: number })[] = [];
	const used = new Set<number>();
	const order = logs.filter(l => l.rounds.rounds.length).sort((a, b) => a.order < b.order ? -1 : a.order > b.order ? 1 : 0);
	const factsOf = (l: IRunLogFacts, r: IRunLogRound, last: boolean): IRunListFacts & { from: number; to: number } => {
		const from = Date.parse(r.at);
		const state: RunResult = r.state ?? (last && l.running ? 'running' : 'interrupted');
		const to = state === 'running' ? nowMs : Date.parse(r.last);
		const ms = r.ms ?? (to >= from ? to - from : undefined);
		return { started: r.at, state, ...(r.open && state === 'done' ? { open: r.open } : {}), ...(r.issues ? { issues: r.issues } : {}), from, to, ...(r.steps !== undefined ? { steps: r.steps } : {}), ...(ms !== undefined ? { ms } : {}) };
	};
	// a log that went on in a new file is one run
	const chains: IRunLogFacts[][] = [];
	for (const l of order) {
		const before = l.rounds.continuedFrom ? chains.find(c => `${c[c.length - 1].stem}.log.jsonl` === l.rounds.continuedFrom) : undefined;
		if (before) {
			before.push(l);
		} else {
			chains.push([l]);
		}
	}
	const drawn = chains.map(chain => ({ chain, rows: chain.flatMap(l => l.rounds.rounds.map((r, index) => ({ l, r, index, f: factsOf(l, r, index === l.rounds.rounds.length - 1) }))) }));
	// the saved run that is a round of a log
	const inLog = saved.map(s => s && drawn.map(d => ({ d, at: d.rows.findIndex(x => Date.parse(s.ended) >= x.f.from && Date.parse(s.ended) <= x.f.to + SAVE_DELAY_MS) })).find(x => x.at >= 0));
	inLog.forEach((x, i) => {
		if (x) {
			used.add(i);
			// (a log from before UI-216 does not say it; the card's saved run does)
			const f = x.d.rows[x.at].f;
			if (saved[i]!.open && f.state === 'done' && f.open !== NOT_CHECKED) {
				x.d.rows[x.at].f = { ...f, open: saved[i]!.open };
			}
		}
	});
	drawn.forEach(({ chain, rows }, c) => {
		const newest = chain[chain.length - 1];
		const first = rows[0];
		const rounds: IRunListRound[] = rows.map(x => {
			const id = `${x.l.stem}:${x.index}`;
			places.set(id, { stem: x.l.stem, round: { index: x.index, of: x.l.rounds.rounds.length } });
			const { from: _f, to: _t, ...facts } = x.f;
			return { id, label: `Round ${x.r.n}`, ...facts };
		});
		if (first.r.n > 1) {
			// the rounds before this log have none
			const nextStart = c + 1 < drawn.length ? drawn[c + 1].rows[0].f.from : Infinity;
			const previous = saved.findIndex((s, i) => !!s && !used.has(i) && s.round === first.r.n - 1 && Date.parse(s.ended) <= first.f.from && first.f.from < nextStart && !drawn.slice(0, c).some(d => d.rows[0].f.from > Date.parse(s.ended)));
			const same = inLog.findIndex(x => x?.d === drawn[c]);
			let e: IEarlierRounds | undefined = chain[0].rounds.earlier;
			const p = previous >= 0 ? saved[previous] : undefined;
			if (p) {
				used.add(previous);
				e = { rounds: p.round, savedAt: p.ended, ...p.all, ...(e?.steps !== undefined ? { steps: e.steps } : {}) };
			} else if (!e && same >= 0) {
				const upTo = rows.slice(0, inLog[same]!.at + 1);
				e = { rounds: first.r.n - 1, steps: minus(saved[same]!.all.steps, sum(upTo.map(x => x.f.steps))), ms: minus(saved[same]!.all.ms, sum(upTo.map(x => x.f.ms))) };
			}
			const id = `${chain[0].stem}:earlier`;
			const from = previous >= 0 ? previous : same;
			places.set(id, chain[0].rounds.kept || from < 0 ? { stem: chain[0].stem, round: 'earlier' } : { saved: from });
			const started = first.r.n === 2 && e?.savedAt && e.ms !== undefined ? iso(Date.parse(e.savedAt) - e.ms) : undefined;
			rounds.unshift({
				id, label: roundsLabel(first.r.n - 1), short: true, ...(started ? { started } : { before: first.r.at }), ...(p?.state && first.r.n === 2 ? { state: p.state, ...(p.open ? { open: p.open } : {}), ...(p.issues ? { issues: p.issues } : {}) } : {}),
				...(e?.steps !== undefined ? { steps: e.steps } : {}), ...(e?.ms !== undefined ? { ms: e.ms } : {})
			});
		}
		places.set(newest.stem, { stem: newest.stem });
		runs.push({ ...runOf(newest.stem, rounds), time: first.f.from });
	});
	saved.forEach((s, i) => {
		// (a saved run whose Continue was interrupted is the first part of that one)
		// (and one without a time can be any of the logs)
		if (!s || used.has(i) || (!s.ended && runs.length) || saved.slice(0, i).some((n, j) => n && !used.has(j) && n.round === s.round + 1)) {
			return;
		}
		const id = `saved${i}`;
		const facts = { short: true, ...(s.state ? { state: s.state } : {}), ...(s.open ? { open: s.open } : {}), ...(s.issues ? { issues: s.issues } : {}), ...(s.steps !== undefined ? { steps: s.steps } : {}), ...(s.ms !== undefined ? { ms: s.ms } : {}) };
		const rounds: IRunListRound[] = [{ id: `${id}:${s.round}`, label: `Round ${s.round}`, ...timeOf(s), ...facts }];
		if (s.round > 1) {
			const steps = minus(s.all.steps, s.steps);
			const ms = minus(s.all.ms, s.ms);
			rounds.unshift({ id: `${id}:earlier`, label: roundsLabel(s.round - 1), short: true, ...(s.started || s.ended ? { before: s.started ?? s.ended } : {}), ...(steps !== undefined ? { steps } : {}), ...(ms !== undefined ? { ms } : {}) });
		}
		[id, ...rounds.map(r => r.id)].forEach(x => places.set(x, { saved: i }));
		runs.push({ ...runOf(id, rounds), time: Date.parse(s.started ?? s.ended) || 0 });
	});
	return { runs: runs.sort((a, b) => b.time - a.time).map(({ time: _t, ...r }) => r), places };
}

const timeOf = (s: ISavedRun) => s.started ? { started: s.started } : s.ended ? { before: s.ended } : {};

/** The entry of a run with these rounds (oldest first). */
function runOf(id: string, rounds: readonly IRunListRound[]): IRunListEntry {
	const { started, before } = rounds[0];
	const { state, open, issues } = rounds[rounds.length - 1];
	const steps = sum(rounds.map(r => r.steps));
	const ms = sum(rounds.map(r => r.ms));
	return {
		id, ...(started ? { started } : before ? { before } : {}), ...(state ? { state } : {}), ...(open ? { open } : {}), ...(issues ? { issues } : {}), ...(steps !== undefined ? { steps } : {}), ...(ms !== undefined ? { ms } : {}),
		...(rounds.every(r => r.short) ? { short: true } : {}), rounds: rounds.length > 1 ? [...rounds].reverse() : []
	};
}

/** The words of a row: when, how many steps, how long. */
export function runListWords(f: IRunListFacts): { readonly when: string; readonly steps: string; readonly time: string } {
	return {
		when: f.started ? runLogTime(f.started) : f.before ? `Before ${runLogTime(f.before)}` : '',
		steps: f.steps !== undefined ? `${f.steps.toLocaleString('en-US')} step${f.steps === 1 ? '' : 's'}` : '',
		time: f.ms !== undefined ? runLogDuration(f.ms) : ''
	};
}

// ----- the short record -----

/**
 * Of a saved progress text only the lists "What was done": the other parts hold what tools gave back and what the agent
 * wrote about it. A command or path that shows a marker is left out whole.
 */
export function whatWasDoneOnly(masked: string): string {
	const out: string[] = [];
	let keep = false;
	let left = false;
	for (const line of masked.split('\n')) {
		const heading = /^=== (.+) ===$/.exec(line);
		if (heading) {
			keep = /^WHAT WAS DONE IN ROUND \d+$/.test(heading[1]);
			if (keep) {
				out.push(...(left ? [PROTECTED_IN_TEXT, ''] : []), line);
				left = false;
			}
		} else if (keep) {
			const head = /^\d+\. [^:;]*: /.exec(line)?.[0] ?? '';
			out.push(head + line.slice(head.length).split('; ').map(p => p.includes(PROTECTED_IN_TEXT) ? PROTECTED_IN_TEXT : p).join('; '));
			continue;
		}
		left ||= !keep;
	}
	return [...out, ...(left ? [PROTECTED_IN_TEXT] : [])].join('\n');
}

/** The page that opens for a run without a log. `text`: RunLogProtection.shortRecord. */
export function shortRecordPage(card: string, ticket: string | undefined, s: ISavedRun, text: string): string {
	const facts: [string, string | undefined][] = [
		['Started', s.started ? runLogTime(s.started) : undefined], ['Result', s.open ?? (s.state ? RUN_RESULT_LABELS[s.state] : undefined)], ['Round', s.round > 1 ? String(s.round) : undefined],
		['Steps', s.steps === undefined ? undefined : s.round > 1 && s.all.steps !== undefined ? `${s.steps} in this round, ${s.all.steps} in all rounds` : String(s.steps)], ['Time', s.ms !== undefined ? runLogDuration(s.ms) : undefined]
	];
	const plain = (t: string) => t.replace(/\s+/g, ' ').replace(/[<>*_[\]#`|\\]/g, c => `\\${c}`);
	return [
		`# Short record: ${plain(card)}${ticket ? ` (${plain(ticket)})` : ''}`, '', 'This run has no full log, so its steps cannot be shown one by one. This is what was kept.', '',
		...facts.filter(([, v]) => v !== undefined).map(([k, v]) => `- ${k}: ${v}`), '', '## What was kept', '',
		...(text.trim() || 'Nothing more than the lines above.').split('\n').map(l => `    ${l}`), ''
	].join('\n');
}
