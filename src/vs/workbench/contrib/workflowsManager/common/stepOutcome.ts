/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * CI-78: the outcome of one card (step) of a ticket run, and the step counts every summary shows.
 *
 * A card that did not run is `skipped` with a reason (`disabled`): it is neither a success nor a failure, it never
 * fails the run, and it is never shown or reported as "Done" / "success".
 */

/** The reason of a card skipped because it is disabled. */
export const SKIP_REASON_DISABLED = 'disabled';

/** The badge of a disabled card after a run (ticket page). */
export const SKIPPED_DISABLED_BADGE = 'Skipped (disabled)';

/** The part of a step result these helpers read. */
export interface IStepOutcomeLike {
	readonly fieldId?: string;
	readonly status?: string;
	readonly failureIgnored?: boolean;
	readonly skipReason?: string;
	readonly details?: { readonly [key: string]: unknown };
}

/** Why a skipped step did not run (`disabled`, …); undefined for a step that ran. */
export function stepSkipReason(step: IStepOutcomeLike): string | undefined {
	if (step.status !== 'skipped') {
		return undefined;
	}
	if (step.skipReason) {
		return step.skipReason;
	}
	return step.details?.disabled === true ? SKIP_REASON_DISABLED : 'not run';
}

/** "Skipped (disabled)" / "Skipped (<reason>)". */
export function skippedBadgeText(reason: string | undefined): string {
	return reason === SKIP_REASON_DISABLED || !reason ? SKIPPED_DISABLED_BADGE : `Skipped (${reason})`;
}

export interface IStepCounts {
	readonly total: number;
	/** Ran and succeeded (a failure with "Ignore error" on is not counted here). */
	readonly succeeded: number;
	readonly failed: number;
	/** Failed with "Ignore error" on (CI-71): the run went on. */
	readonly ignored: number;
	/** Did not run, by reason (e.g. { disabled: 2 }). */
	readonly skipped: { readonly [reason: string]: number };
	readonly skippedTotal: number;
}

/** The ticket's Title / Description, recorded as steps of a run (not cards): not counted. */
const ROOT_FIELD_IDS: readonly string[] = ['title', 'description'];

/** Counts the cards of a run (the Title / Description entries are left out). */
export function countStepOutcomes(steps: readonly IStepOutcomeLike[] | undefined): IStepCounts {
	const cards = (steps ?? []).filter(s => !s.fieldId || !ROOT_FIELD_IDS.includes(s.fieldId));
	let succeeded = 0;
	let failed = 0;
	let ignored = 0;
	let skippedTotal = 0;
	const skipped: { [reason: string]: number } = {};
	for (const s of cards) {
		if (s.status === 'skipped') {
			const reason = stepSkipReason(s) ?? 'not run';
			skipped[reason] = (skipped[reason] ?? 0) + 1;
			skippedTotal++;
		} else if (s.failureIgnored) {
			ignored++;
		} else if (s.status === 'failed') {
			failed++;
		} else {
			succeeded++;
		}
	}
	return { total: cards.length, succeeded, failed, ignored, skipped, skippedTotal };
}

/** "2 skipped (disabled)" (several reasons: "2 skipped (disabled), 1 skipped (…)"); '' when nothing was skipped. */
export function describeSkippedSteps(c: IStepCounts): string {
	return Object.entries(c.skipped).map(([reason, n]) => `${n} skipped (${reason})`).join(', ');
}

/** "7 steps: 5 succeeded, 2 skipped (disabled)"; failed and "failed (ignored)" are named when there are any. */
export function describeStepCounts(c: IStepCounts): string {
	const parts = [`${c.succeeded} succeeded`];
	if (c.failed > 0) {
		parts.push(`${c.failed} failed`);
	}
	if (c.ignored > 0) {
		parts.push(`${c.ignored} failed (ignored)`);
	}
	const skipped = describeSkippedSteps(c);
	if (skipped) {
		parts.push(skipped);
	}
	return `${c.total} step${c.total === 1 ? '' : 's'}: ${parts.join(', ')}`;
}
