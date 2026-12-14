/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * UI-136: the progress line and the end message of a bulk action on the selected rows of the Workspaces tree (Delete,
 * Remove from Workspace, Move, Set Status / Priority). One plain sentence first (what was done, which ones were not),
 * then the original error text of each failure ("Original error: ..."). A bulk action never ends silently.
 */

/** One row of a bulk action that failed: its label (ticket ID or name) and the original error text. */
export interface IBulkFailure {
	readonly label: string;
	readonly error: string;
}

export interface IBulkResultInput {
	/** How many rows the action was run on. */
	readonly total: number;
	/** Past tense for the rows done, e.g. `Deleted`, `Marked as Removed`: "Deleted 12 tickets." */
	readonly doneVerb: string;
	/** Participle for the rows not done, e.g. `deleted`: "2 of 12 tickets were not deleted: ...". */
	readonly notDoneVerb: string;
	/** Singular noun of the rows, e.g. `ticket`, `item`. */
	readonly noun: string;
	/** Rows NOT done (nothing changed for them, or the main step failed). */
	readonly failed: readonly IBulkFailure[];
	/** Rows done, but a side step failed (e.g. a relation entry not marked Invalid). */
	readonly incomplete?: readonly IBulkFailure[];
	/** A sentence appended after the done sentence (e.g. "3 relation entries marked Invalid."). */
	readonly extra?: string;
}

export interface IBulkResultMessage {
	readonly severity: 'info' | 'warning' | 'error';
	readonly message: string;
}

/** `12 tickets`, `1 ticket`. */
export function countNoun(n: number, noun: string): string {
	return `${n} ${n === 1 ? noun : `${noun}s`}`;
}

/** The progress line while row `index` (0-based) of `total` runs: `Deleting 5 of 12...`. */
export function formatBulkProgress(verbing: string, index: number, total: number): string {
	return `${verbing} ${Math.min(index + 1, total)} of ${total}...`;
}

function originalErrors(failures: readonly IBulkFailure[]): string {
	if (failures.length === 1) {
		return `Original error (${failures[0].label}): ${failures[0].error}`;
	}
	return `Original errors: ${failures.map(f => `${f.label}: ${f.error}`).join(' | ')}`;
}

/** The end message of a bulk action (see the file comment). */
export function formatBulkResult(input: IBulkResultInput): IBulkResultMessage {
	const failed = input.failed;
	const incomplete = input.incomplete ?? [];
	const done = Math.max(0, input.total - failed.length);
	const extra = input.extra ? ` ${input.extra}` : '';
	if (failed.length > 0) {
		const labels = failed.map(f => f.label).join(', ');
		const lead = input.total === 1
			? `${failed[0].label} was not ${input.notDoneVerb}.`
			: `${failed.length} of ${countNoun(input.total, input.noun)} ${failed.length === 1 ? 'was' : 'were'} not ${input.notDoneVerb}: ${labels}.`;
		const rest = input.total === 1 ? '' : done > 0 ? ` ${input.doneVerb} ${countNoun(done, input.noun)}.` : ` Nothing was ${input.notDoneVerb}.`;
		const more = incomplete.length > 0 ? ` Not every step finished for ${incomplete.map(f => f.label).join(', ')}.` : '';
		return { severity: 'error', message: `${lead}${rest}${done > 0 ? extra : ''}${more} ${originalErrors([...failed, ...incomplete])}` };
	}
	if (incomplete.length > 0) {
		return { severity: 'warning', message: `${input.doneVerb} ${countNoun(done, input.noun)}, but not every step finished for ${incomplete.map(f => f.label).join(', ')}.${extra} ${originalErrors(incomplete)}` };
	}
	return { severity: 'info', message: `${input.doneVerb} ${countNoun(done, input.noun)}.${extra}` };
}
