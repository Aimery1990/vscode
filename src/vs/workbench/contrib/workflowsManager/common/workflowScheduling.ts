/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * Graph helpers of the parallel (fork / join / loop) workflow scheduler. Pure functions, so the rules that decide
 * when a node may start can be tested without running the engine.
 */

export interface ISchedulingLink {
	readonly id?: string;
	readonly from: string;
	readonly to: string;
}

/** Every node reachable from `startId` along the links (including `startId` itself). */
export function reachableFrom(links: readonly ISchedulingLink[], startId: string): Set<string> {
	const reachable = new Set<string>([startId]);
	const queue = [startId];
	while (queue.length > 0) {
		const curr = queue.shift()!;
		for (const l of links) {
			if (l.from === curr && !reachable.has(l.to)) {
				reachable.add(l.to);
				queue.push(l.to);
			}
		}
	}
	return reachable;
}

function linkKey(l: ISchedulingLink): string {
	return l.id || `${l.from}->${l.to}`;
}

/**
 * The loop-back edges (edges closing a cycle), found by a depth-first search from the entry node and then from every
 * other node reachable from it. Keys are the link id and `from->to`.
 */
export function detectBackEdges(nodeIds: readonly string[], links: readonly ISchedulingLink[], entryId: string): Set<string> {
	const backEdges = new Set<string>();
	const visiting = new Set<string>();
	const visited = new Set<string>();
	const visit = (u: string) => {
		visiting.add(u);
		for (const l of links) {
			if (l.from === u) {
				const v = l.to;
				if (visiting.has(v)) {
					backEdges.add(linkKey(l));
					backEdges.add(`${u}->${v}`);
				} else if (!visited.has(v)) {
					visit(v);
				}
			}
		}
		visiting.delete(u);
		visited.add(u);
	};
	visit(entryId);
	const reachable = reachableFrom(links, entryId);
	for (const id of nodeIds) {
		if (!visited.has(id) && reachable.has(id)) {
			visit(id);
		}
	}
	return backEdges;
}

export function isBackEdge(backEdges: ReadonlySet<string>, l: ISchedulingLink): boolean {
	return backEdges.has(linkKey(l)) || backEdges.has(`${l.from}->${l.to}`);
}

export interface IDrainState {
	readonly links: readonly ISchedulingLink[];
	readonly backEdges: ReadonlySet<string>;
	/** The generation the queued node would run in. */
	readonly generation: number;
	readonly currentDrainedGeneration: number;
	/** Nodes running right now. */
	readonly runningNodeIds: Iterable<string>;
	/** Reachability lookup (defaults to {@link reachableFrom} over `links`). */
	readonly reachable?: (fromId: string) => ReadonlySet<string>;
}

/**
 * Iteration draining barrier (CI-102, CI-105): a queued loop-back target, or a node of a newer generation, starts a new
 * loop iteration. It waits while a running node is related to it in the graph:
 * - an ancestor (the running node can still reach it: a node of the same loop, or one feeding it), or
 * - a descendant (it can reach the running node: the previous round's loop body, including a side branch of the loop
 *   that never returns to the head, or an inner loop's nodes).
 * So two rounds of a loop never run at once (the FINDJ-2517 bug the barrier was made for, e5614a991d7). A running node
 * of an unrelated parallel branch (neither ancestor nor descendant, e.g. a slow branch that only meets the loop at a
 * later join) never holds it back.
 */
export function mustDrainBeforeStart(nodeId: string, state: IDrainState): boolean {
	const isLoopTarget = state.links.some(l => l.to === nodeId && isBackEdge(state.backEdges, l));
	if (!isLoopTarget && state.generation <= state.currentDrainedGeneration) {
		return false;
	}
	const reachable = state.reachable || ((id: string) => reachableFrom(state.links, id));
	const descendants = reachable(nodeId);
	for (const runningId of state.runningNodeIds) {
		if (descendants.has(runningId) || reachable(runningId).has(nodeId)) {
			return true;
		}
	}
	return false;
}
