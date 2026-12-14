/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * CI-157: a loop whose condition can never change stops with a plain error instead of running until the step limit
 * (100000 steps, hours at the normal pace).
 *
 * Each time the node that closes a loop (a node with a link back to an earlier node) finishes, the engine checks the
 * variables its outgoing conditions read. A round is stalled when none of them was assigned during it (by a card
 * output, a Python assignment or a node operation; the same value counts as assigned) and none changed. After
 * LOOP_STALL_LIMIT stalled rounds in a row nothing inside the loop touches what the loop checks, so it would never end.
 * A polling loop whose card writes the same status every round keeps running. Conditions that call a function
 * (e.g. `CHECK_STATUS() == 'done'`) can change without any variable changing, so they are never judged.
 */

export const LOOP_STALL_LIMIT = 200;

const PY_WORDS = new Set([
	'and', 'or', 'not', 'in', 'is', 'if', 'else', 'True', 'False', 'None', 'true', 'false', 'null', 'none', 'lambda', 'for'
]);
const KEYWORD_LABELS = new Set(['true', 'yes', 'success', 'pass', 'continue', 'ok', 'always', 'false', 'no', 'fail', 'reject', 'default', 'else']);

/**
 * The variable names the conditions read (root names: `a.b[0]` reads `a`). Undefined when the guard cannot judge them:
 * a condition calls a function, or the conditions read no variable at all.
 */
export function loopConditionVariables(labels: readonly (string | undefined)[]): string[] | undefined {
	const names: string[] = [];
	for (const raw of labels) {
		const label = (raw || '').trim();
		if (!label || KEYWORD_LABELS.has(label.toLowerCase())) {
			continue;
		}
		const code = label.replace(/(["'])(?:\\.|(?!\1).)*\1/g, ' ');
		if (/[a-zA-Z_][a-zA-Z0-9_]*\s*\(/.test(code)) {
			return undefined;
		}
		for (const m of code.matchAll(/(^|[^a-zA-Z0-9_.@])@?([a-zA-Z_][a-zA-Z0-9_]*)/g)) {
			const n = m[2];
			if (!PY_WORDS.has(n) && !names.includes(n)) {
				names.push(n);
			}
		}
	}
	return names.length > 0 ? names : undefined;
}

/** A comparable snapshot of the variables (unserializable values fall back to their string form). */
export function loopConditionFingerprint(names: readonly string[], vars: Readonly<Record<string, unknown>>): string {
	return names.map(n => {
		const v = vars[n];
		let s: string;
		try {
			s = JSON.stringify(v) ?? String(v);
		} catch {
			s = String(v);
		}
		return `${n}=${s}`;
	}).join('\u0001');
}

/**
 * Counts, per loop-closing node, how many finishes in a row were "stalled": NONE of the condition variables was
 * assigned during the round (by a card output, a Python assignment or a node operation, even to the same value) and
 * their values did not change. A polling loop whose card writes the same status every round is never stalled.
 */
export class LoopStallTracker {
	private readonly _versions = new Map<string, number>();
	private readonly _last = new Map<string, { fp: string; versions: string; same: number }>();

	constructor(readonly limit: number = LOOP_STALL_LIMIT) { }

	/** Something in the run assigned these variables (the value may be the same as before). */
	noteAssigned(names: Iterable<string>): void {
		for (const raw of names) {
			const n = (raw || '').replace(/^@/, '').trim();
			if (n) {
				this._versions.set(n, (this._versions.get(n) ?? 0) + 1);
			}
		}
	}

	/**
	 * Records one finish of `nodeId` whose conditions read `names` (current values: `fingerprint`); returns how many
	 * stalled finishes in a row there were (0 = this round assigned or changed a condition variable).
	 */
	record(nodeId: string, names: readonly string[], fingerprint: string): number {
		const versions = names.map(n => this._versions.get(n) ?? 0).join(',');
		const prev = this._last.get(nodeId);
		const same = prev && prev.fp === fingerprint && prev.versions === versions ? prev.same + 1 : 0;
		this._last.set(nodeId, { fp: fingerprint, versions, same });
		return same;
	}

	/** True once `limit` stalled finishes in a row were seen (the loop cannot end on its own). */
	isStalled(nodeId: string): boolean {
		return (this._last.get(nodeId)?.same ?? 0) >= this.limit;
	}
}

export function loopStalledMessage(nodeLabel: string, names: readonly string[], times: number): string {
	const list = names.join(', ');
	return `The loop at '${nodeLabel}' ran ${times} times without ${names.length === 1 ? 'its condition variable' : 'any of its condition variables'} (${list}) changing, so it would never end. The run was stopped. Make a card or a node variable operation change ${list} inside the loop.`;
}
