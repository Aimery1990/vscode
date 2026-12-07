/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * CI-135: which tickets wait for which (the "wait graph"), so a relation change never makes tickets wait for each other.
 *
 * A ticket waits for:
 * - every ticket its valid Depends On entries name (invalid entries are no edges);
 * - each of its counted children (not Independent from Parent, not Removed / Archived) when it runs after its children
 *   (Follow Children and Run After Children on, see `ticketAutoRun.ts`).
 * A loop in this graph (A waits for B, B waits for A, or longer, also across workspaces) means none of these tickets can
 * ever run after the others. This module is the pure part: the search, the cycle list and the messages.
 */

/** One "waits for" edge: `to` is the key of the ticket waited for; `viaChildren`: the waiting ticket runs after its children and `to` is one of them. */
export interface IWaitEdge {
	readonly to: string;
	readonly viaChildren: boolean;
}

/** A path through the wait graph: `keys[0]` waits for `keys[1]` ... ; `viaChildren[i]` belongs to the edge keys[i] -> keys[i + 1]. */
export interface IWaitPath {
	readonly keys: readonly string[];
	readonly viaChildren: readonly boolean[];
}

/**
 * The shortest path from `from` to `to` following "waits for" edges (breadth first), or undefined when `to` cannot be
 * reached. `edgesOf` is called at most once per ticket key; the search stops at `to`.
 */
export async function findWaitPath(from: string, to: string, edgesOf: (key: string) => Promise<readonly IWaitEdge[]>): Promise<IWaitPath | undefined> {
	if (from === to) {
		return { keys: [from], viaChildren: [] };
	}
	const prev = new Map<string, { from: string; viaChildren: boolean }>();
	const seen = new Set<string>([from]);
	let frontier = [from];
	while (frontier.length > 0) {
		// one level at a time: the edges of a level are read at the same time
		const levels = await Promise.all(frontier.map(async k => ({ k, edges: await edgesOf(k) })));
		const next: string[] = [];
		for (const { k, edges } of levels) {
			for (const e of edges) {
				if (seen.has(e.to)) {
					continue;
				}
				seen.add(e.to);
				prev.set(e.to, { from: k, viaChildren: e.viaChildren });
				if (e.to === to) {
					const keys = [to];
					const via: boolean[] = [];
					for (let at = to; at !== from;) {
						const p = prev.get(at)!;
						keys.unshift(p.from);
						via.unshift(p.viaChildren);
						at = p.from;
					}
					return { keys, viaChildren: via };
				}
				next.push(e.to);
			}
		}
		frontier = next;
	}
	return undefined;
}

/**
 * The loops of a wait graph, each once (as a closed path: first key = last key), found by a depth-first walk (every
 * group of tickets that wait for each other yields at least one loop). A ticket waiting for itself is a loop of one.
 */
export function findWaitCycles(keys: readonly string[], edgesOf: (key: string) => readonly IWaitEdge[]): IWaitPath[] {
	const state = new Map<string, 1 | 2>(); // 1: on the current path, 2: done
	const out: IWaitPath[] = [];
	const seenCycles = new Set<string>();
	for (const start of keys) {
		if (state.has(start)) {
			continue;
		}
		// iterative walk: the stack holds the path and the next edge index of each ticket on it
		const stack: { key: string; edges: readonly IWaitEdge[]; next: number }[] = [{ key: start, edges: edgesOf(start), next: 0 }];
		state.set(start, 1);
		while (stack.length > 0) {
			const top = stack[stack.length - 1];
			if (top.next >= top.edges.length) {
				state.set(top.key, 2);
				stack.pop();
				continue;
			}
			const e = top.edges[top.next++];
			const s = state.get(e.to);
			if (s === undefined) {
				state.set(e.to, 1);
				stack.push({ key: e.to, edges: edgesOf(e.to), next: 0 });
			} else if (s === 1) {
				// a loop: from e.to along the path back to top, then the edge to e.to
				const at = stack.findIndex(x => x.key === e.to);
				const path = stack.slice(at);
				const loopKeys = [...path.map(p => p.key), e.to];
				const via = [...path.slice(0, -1).map(p => p.edges[p.next - 1].viaChildren), e.viaChildren];
				const id = canonicalLoop(loopKeys.slice(0, -1));
				if (!seenCycles.has(id)) {
					seenCycles.add(id);
					out.push({ keys: loopKeys, viaChildren: via });
				}
			}
		}
	}
	return out;
}

/** The same loop gives the same text whatever ticket it starts at. */
function canonicalLoop(keys: readonly string[]): string {
	let best = 0;
	for (let i = 1; i < keys.length; i++) {
		if (keys[i] < keys[best]) {
			best = i;
		}
	}
	return [...keys.slice(best), ...keys.slice(0, best)].join('\u0000');
}

/** `A → B → A`, from the ticket IDs of a path. */
export function formatWaitPath(ids: readonly string[]): string {
	return ids.join(' → ');
}

/** The plain words for the "runs after its children" edges of a path (empty when none): ` (B runs after its children finish, and A is one of them)`. */
export function describeChildrenEdges(ids: readonly string[], viaChildren: readonly boolean[]): string {
	const parts: string[] = [];
	viaChildren.forEach((via, i) => {
		if (via) {
			parts.push(`${ids[i]} runs after its children finish, and ${ids[i + 1]} is one of them`);
		}
	});
	return parts.length > 0 ? ` (${parts.join('; ')})` : '';
}

/**
 * The refusal of a Depends On change that closes a loop: `ids` is the loop from the ticket that would get the new
 * entry back to itself. `DEMO-0003 would depend on itself through DEMO-0003 → DEMO-0001 → DEMO-0003`.
 */
export function waitCycleProblem(ids: readonly string[], viaChildren: readonly boolean[]): string {
	return `${ids[0]} would depend on itself through ${formatWaitPath(ids)}${describeChildrenEdges(ids, viaChildren)}`;
}

/** The refusal of a Link To from `sourceId` to `targetId` when `targetId` already links to `sourceId`. */
export function mutualLinkProblem(sourceId: string, targetId: string, inLinkedBy: boolean): string {
	return `${targetId} already links to ${sourceId}${inLinkedBy ? ` (it is in ${sourceId}'s Linked By)` : ''}; two tickets link only one way`;
}

/** The end of a refusal sentence. */
export const NOTHING_CHANGED_SUFFIX = '; nothing was changed.';

/** The relation check's message for a loop (a closed path of IDs). */
export function waitCycleIssueMessage(ids: readonly string[], viaChildren: readonly boolean[]): string {
	return `These tickets wait for each other: ${formatWaitPath(ids)}${describeChildrenEdges(ids, viaChildren)}. None of them can run after the others; remove one Depends On entry to break the loop`;
}

/** The relation check's message for two tickets that link to each other. */
export function mutualLinkIssueMessage(a: string, b: string): string {
	return `${a} and ${b} link to each other (each is in the other's Link To); two tickets link only one way: remove one of the two links`;
}

/** The ticket page editors' message when the ticket's own ID is typed. */
export const SELF_DEPENDS_ON_MESSAGE = 'A ticket can\'t depend on itself.';
export const SELF_LINK_TO_MESSAGE = 'A ticket can\'t link to itself.';

/** The line under the picker list for the hidden tickets (none when `count` is 0). */
export function hiddenPickTicketsLine(count: number, kind: 'cycle' | 'mutual'): string {
	if (count <= 0) {
		return '';
	}
	const head = count === 1 ? '1 ticket is not shown' : `${count} tickets are not shown`;
	return kind === 'cycle'
		? `${head}: picking ${count === 1 ? 'it' : 'them'} would make tickets wait for each other.`
		: `${head}: ${count === 1 ? 'it already links' : 'they already link'} to this ticket.`;
}
