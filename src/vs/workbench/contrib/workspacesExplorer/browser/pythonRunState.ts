/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { durationText } from '../common/durationText.js';

/**
 * CI-68: the last run of a Python card on the ticket page, and what the card shows about it.
 *
 * The "Console Logs & Execution:" exit code badge, the status pill and the stored value of the card all come from ONE
 * record of the card's latest run ({@link IPythonRunInfo}). Every way the card runs updates it in place: Run Script on
 * the card, a ticket run (toolbar, tree, workflow, CLI: the page re-renders from the stored value, live step feedback
 * updates it during the run), and reopening the ticket renders it from the stored value. Saving the card without
 * running it (Save Code, editing the code, locking, a flush before a ticket run) keeps the latest run as it is; only
 * Clear removes it.
 *
 * Before CI-68 the badge was drawn once when the page was rendered and never updated by Run Script, so after a
 * successful single-card run it still showed the previous run's "Exit code: 1" (or no badge at all); and a save
 * without a run dropped the stored exit code and stamped the save time as the run time.
 */

/** The latest run of a Python card (absent fields: not known / never run). */
export interface IPythonRunInfo {
	readonly exitCode?: number;
	readonly durationMs?: number;
	/** ISO time the run ended ('' or absent: never run, or cleared). */
	readonly lastExecuted?: string;
}

const toNumber = (v: unknown): number | undefined => {
	if (v === undefined || v === null || v === '') {
		return undefined;
	}
	const n = Number(v);
	return Number.isFinite(n) ? n : undefined;
};

/** The run record kept in a Python card's stored value (`{ exitCode, durationMs, lastExecuted, ... }` or its JSON text). */
export function readPythonRunInfo(stored: unknown): IPythonRunInfo {
	let obj: unknown = stored;
	if (typeof stored === 'string') {
		const t = stored.trim();
		if (!t.startsWith('{')) {
			return {};
		}
		try { obj = JSON.parse(t); } catch { return {}; }
	}
	if (!obj || typeof obj !== 'object') {
		return {};
	}
	const rec = obj as Record<string, unknown>;
	const exitCode = toNumber(rec.exitCode);
	const durationMs = toNumber(rec.durationMs);
	const lastExecuted = typeof rec.lastExecuted === 'string' ? rec.lastExecuted : undefined;
	return {
		...(exitCode !== undefined ? { exitCode } : {}),
		...(durationMs !== undefined ? { durationMs } : {}),
		...(lastExecuted ? { lastExecuted } : {})
	};
}

/**
 * The latest run a save of the card records: a run (its exit code given) is the new latest run; Clear (an empty output
 * and no exit code) removes it; any other save (Save Code, code edits, lock, the flush before a ticket run) keeps
 * `previous` as it is (it never drops the exit code or stamps the save time as a run time).
 */
export function pythonRunForSave(previous: IPythonRunInfo, save: { readonly exitCode?: number; readonly durationMs?: number; readonly output?: string }, now: Date): IPythonRunInfo {
	if (save.exitCode !== undefined) {
		return readPythonRunInfo({ exitCode: save.exitCode, durationMs: save.durationMs, lastExecuted: now.toISOString() });
	}
	return save.output === '' ? {} : previous;
}

/** The exit code badge: "Exit code: N", green for 0, red otherwise; none before the first run. */
export function pythonExitBadge(exitCode: number | undefined): { readonly text: string; readonly ok: boolean } | undefined {
	return exitCode === undefined ? undefined : { text: `Exit code: ${exitCode}`, ok: exitCode === 0 };
}

export type PythonRunTone = 'ok' | 'failed' | 'neutral';

/** The status pill of a rendered card (page render / reopen): the latest run's duration and outcome; `withTime`: also its time. */
export function pythonRunStatus(info: IPythonRunInfo, withTime = true): { readonly text: string; readonly tone: PythonRunTone } {
	if (!info.lastExecuted) {
		return { text: 'Ready to execute', tone: 'neutral' };
	}
	const at = withTime ? `: ${info.lastExecuted.substring(0, 16)}` : '';
	const ms = info.durationMs !== undefined ? durationText(info.durationMs) : '';
	if (info.exitCode === undefined) {
		return { text: `Executed${at} (${ms || 'ok'})`, tone: 'neutral' };
	}
	const detail = [ms, `exit ${info.exitCode}`].filter(Boolean).join(', ');
	return info.exitCode === 0
		? { text: `Executed${at} (${detail})`, tone: 'ok' }
		: { text: `Failed${at} (${detail})`, tone: 'failed' };
}

export const PYTHON_RUN_TONE_COLOR: Readonly<Record<PythonRunTone, string>> = { ok: '#4ade80', failed: '#f87171', neutral: '' };

/** Shows `exitCode` in the badge element (hidden when there is no run). The element is updated in place. */
export function applyPythonExitBadge(badge: HTMLElement, exitCode: number | undefined): void {
	const b = pythonExitBadge(exitCode);
	badge.textContent = b?.text ?? '';
	badge.style.display = b ? '' : 'none';
	badge.style.background = b?.ok ? 'rgba(34,197,94,0.18)' : 'rgba(239,68,68,0.18)';
	badge.style.color = b?.ok ? '#4ade80' : '#f87171';
	badge.classList.toggle('python-exit-badge-ok', !!b?.ok);
	badge.classList.toggle('python-exit-badge-failed', !!b && !b.ok);
	if (b) {
		badge.setAttribute('data-exit-code', String(exitCode));
	} else {
		badge.removeAttribute('data-exit-code');
	}
}
