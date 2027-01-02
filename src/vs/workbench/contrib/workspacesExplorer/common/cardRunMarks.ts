/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { ICardRunTimes } from '../../customModules/common/cardRunTimes.js';
import { durationText } from './durationText.js';

/**
 * CI-66: the run mark of a component card on the ticket page (green / red / amber border and the "Done (N ms)",
 * "Failed (N ms)", "Failed (ignored)", "Skipped" badge in its title) shows the card's LATEST run, also after the
 * ticket is reopened or the app restarted.
 *
 * Before, the marks came only from the step results of a run started on the open page (kept in memory), so reopening
 * the ticket lost them while the card's own result (e.g. a git card's output) was still shown. Now they are rebuilt on
 * every load from what is saved:
 * - the steps of the ticket's last run (`last_run.json` names the run; its steps come from the page's own run, or
 *   from the run history record of that run);
 * - the card's own saved last result (Python exit code (CI-68), git / shell / SSH / Check / HTTP last result), which
 *   wins when it is newer than that run (the card was run alone afterwards) or when the run has no step for it.
 * CI-243: `last_run.json` keeps each card's latest result (`cards`, a card run alone replaces its entry): those are the
 * steps, each with its own time; the saved result only wins when it is newer still (a run the record did not see).
 */

export type CardRunStatus = 'success' | 'failed' | 'skipped';

/** A card's own saved last run. */
export interface ISavedCardRun {
	readonly ok: boolean;
	/** Epoch ms of the run, when known. */
	readonly at?: number;
	readonly durationMs?: number;
	readonly error?: string;
}

/** The part of a run step needed to place it on a card. */
export interface IRunStepLike {
	readonly fieldId?: string;
	readonly fieldLabel?: string;
	readonly label?: string;
	/** CI-243: epoch ms of this step's own result (a card of `last_run.json` run alone later than the ticket run). */
	readonly at?: number;
}

export interface ICardForRunMark {
	readonly id?: string;
	readonly label: string;
	readonly type: string;
	/** The card's stored ticket value (JSON text or object). */
	readonly value: unknown;
}

/** Where a card's mark comes from: a step of the last ticket run, or the card's own newer saved result. */
export interface ICardRunMarkSource<T> {
	readonly card: ICardForRunMark;
	readonly step?: T;
	readonly saved?: ISavedCardRun;
}

const SAVED_NEWER_SLACK_MS = 1000;

function obj(value: unknown): Record<string, unknown> | undefined {
	if (value && typeof value === 'object' && !Array.isArray(value)) {
		return value as Record<string, unknown>;
	}
	if (typeof value === 'string') {
		const t = value.trim();
		if (t.startsWith('{')) {
			try {
				const v = JSON.parse(t);
				return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : undefined;
			} catch {
				return undefined;
			}
		}
	}
	return undefined;
}

const num = (v: unknown): number | undefined => {
	if (v === undefined || v === null || v === '') {
		return undefined;
	}
	const n = Number(v);
	return Number.isFinite(n) ? n : undefined;
};
const time = (v: unknown): number | undefined => {
	if (typeof v !== 'string' || !v) {
		return undefined;
	}
	const t = Date.parse(v);
	return Number.isFinite(t) ? t : undefined;
};
const str = (v: unknown): string | undefined => typeof v === 'string' && v ? v : undefined;

/** The card's own saved last run, by component type; undefined when the card has none (or its type keeps none). */
export function savedCardRun(type: string, value: unknown): ISavedCardRun | undefined {
	const o = obj(value);
	if (!o) {
		return undefined;
	}
	switch ((type || '').toLowerCase()) {
		case 'python': {
			// CI-68: the card's run record
			const exitCode = num(o.exitCode);
			const at = time(o.lastExecuted);
			return exitCode === undefined || at === undefined ? undefined : { ok: exitCode === 0, at, durationMs: num(o.durationMs), ...(exitCode !== 0 ? { error: `Exit code ${exitCode}` } : {}) };
		}
		case 'git':
		case 'shell': {
			const r = obj(type.toLowerCase() === 'git' ? o.gitLastResult : o.shellLastResult);
			if (!r || typeof r.ok !== 'boolean') {
				return undefined;
			}
			return { ok: r.ok, at: time(r.executedAt), durationMs: num(r.durationMs), error: str(r.error) };
		}
		case 'ssh': {
			const at = time(o.sshLastExecuted);
			const exitCode = num(o.exitCode);
			const error = str(o.sshLastError);
			if (at === undefined || (exitCode === undefined && !error)) {
				return undefined;
			}
			return { ok: !error && exitCode === 0, at, durationMs: num(o.durationMs), error: error ?? (exitCode !== 0 ? `Exit code ${exitCode}` : undefined) };
		}
		case 'check': {
			const r = obj(o.checkLastResult);
			if (!r || typeof r.passed !== 'boolean') {
				return undefined;
			}
			return { ok: r.passed, at: time(r.at), durationMs: num(r.durationMs), error: str(r.error) };
		}
		case 'http_request': {
			const status = num(o.httpResponseStatus);
			const at = time(o.httpLastExecutionTime);
			if (!status || at === undefined) {
				return undefined;
			}
			return { ok: status >= 200 && status < 400, at, durationMs: num(o.httpLastDurationMs), ...(status >= 400 ? { error: `HTTP ${status}` } : {}) };
		}
		default:
			return undefined;
	}
}

/**
 * For each card: the step of the ticket's last run (`run.steps`, the run that ended at `run.at`), or the card's own
 * saved result when that is newer than the run (or the run has no step for the card). Cards with neither get no mark.
 */
export function restoreCardRunMarks<T extends IRunStepLike>(cards: readonly ICardForRunMark[], run: { readonly at?: number; readonly steps?: readonly T[] }): ICardRunMarkSource<T>[] {
	const out: ICardRunMarkSource<T>[] = [];
	for (const card of cards) {
		const id = (card.id || '').toLowerCase();
		const label = card.label.toLowerCase();
		const step = run.steps?.find(s => (!!s.fieldId && !!id && s.fieldId.toLowerCase() === id) || (s.fieldLabel ?? s.label ?? '').toLowerCase() === label);
		const saved = savedCardRun(card.type, card.value);
		const stepAt = step?.at ?? run.at;
		const savedIsNewer = !!saved && (!step || stepAt === undefined || (saved.at !== undefined && saved.at > stepAt + SAVED_NEWER_SLACK_MS));
		if (saved && savedIsNewer) {
			out.push({ card, saved });
		} else if (step) {
			out.push({ card, step });
		}
	}
	return out;
}

/**
 * CI-109: the status badge of an SSH card from its latest run (saved `exitCode`, `sshLastError`, `durationMs`), the
 * same live, after a ticket run and after a reopen: "Exit code: 0 (N ms)" (green), "Exit code: 2 (N ms)" or
 * "Failed (N ms)" when the run could not connect / threw (red). An older value without an exit code keeps "N ms".
 */
export function sshRunStatus(run: { readonly exitCode?: number; readonly error?: string; readonly durationMs?: number }): { readonly text: string; readonly ok: boolean } | undefined {
	const ms = run.durationMs !== undefined && Number.isFinite(run.durationMs) ? ` (${durationText(run.durationMs)})` : '';
	if (run.error) {
		return { text: `Failed${ms}`, ok: false };
	}
	if (run.exitCode === undefined) {
		return run.durationMs !== undefined && Number.isFinite(run.durationMs) ? { text: durationText(run.durationMs), ok: true } : undefined;
	}
	return { text: `Exit code: ${run.exitCode}${ms}`, ok: run.exitCode === 0 };
}

/** CI-357: what the ticket page's own run of an AI Prompt, Browser or Data Table card keeps in the card's value. */
export const OWN_RUN_TIME_KEYS = ['runStartedAt', 'runFinishedAt'] as const;

/**
 * CI-357: when the run a card shows started and finished: its step of a run, or what the card's own value says when that run
 * was later. Of an older step only the end of the whole ticket run is known: that is not the card's end, so it is not used.
 */
export function cardRunTimesOf(step: ICardRunTimes | undefined, type: string, value: unknown): ICardRunTimes | undefined {
	const saved = savedCardTimes(type, value);
	return !step?.endedAt ? saved : saved?.endedAt && Date.parse(saved.endedAt) > Date.parse(step.endedAt) + SAVED_NEWER_SLACK_MS ? saved : step;
}

function savedCardTimes(type: string, value: unknown): ICardRunTimes | undefined {
	const o = obj(value);
	const own = time(o?.runFinishedAt);
	const run = savedCardRun(type, value);
	if (own !== undefined && !(run?.at !== undefined && run.at > own)) {
		return { startedAt: str(o?.runStartedAt), endedAt: str(o?.runFinishedAt) };
	}
	return run?.at === undefined ? undefined : { endedAt: new Date(run.at).toISOString(), durationMs: run.durationMs };
}
