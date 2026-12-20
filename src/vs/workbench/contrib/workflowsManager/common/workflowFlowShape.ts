/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * CI-117: how a run finds where it starts, which nodes only mark a place and where a branch ends, from the shape of
 * the flow alone. Node titles are never read: a node titled "Start", "End", "Stop", "Debug", "Review" or "Approval"
 * behaves exactly like any other node with the same cards and links. (A run waits for a person only at an Action
 * Buttons card, see humanDecision.ts.)
 */

export interface IFlowShapeNode {
	readonly id: string;
	readonly type?: string;
	readonly label?: string;
	readonly pipeline?: readonly unknown[];
	readonly imports?: readonly unknown[];
	readonly _lastClickTime?: number;
}

export interface IFlowShapeLink {
	readonly from: string;
	readonly to: string;
}

/** A circle with no cards and nothing imported: it only marks a place (a start or end marker) and passes on at once. */
export function isMarkerNode(node: IFlowShapeNode): boolean {
	return node.type === 'circle' && !(node.pipeline && node.pipeline.length > 0) && !(node.imports && node.imports.length > 0);
}

/** A branch ends at a node with no outgoing link (whatever its title says). */
export function hasOutgoingLink(node: IFlowShapeNode, links: readonly IFlowShapeLink[]): boolean {
	return links.some(l => l.from === node.id);
}

/**
 * The node a full run starts at:
 * 1. the node asked for (a selective run, or a start node the caller names);
 * 2. else the nodes with no incoming link (not a decision diamond); several: drop the ones with no outgoing link
 *    (a lone marker), then the one the user clicked last, then the only marker circle, then the first;
 * 3. else (every node has an incoming link) the first marker circle, then the first node.
 */
export function pickEntryNode<N extends IFlowShapeNode>(nodes: readonly N[], links: readonly IFlowShapeLink[], entryNodeId?: string): N | undefined {
	if (entryNodeId) {
		const node = nodes.find(n => n.id === entryNodeId);
		if (node) {
			return node;
		}
	}
	const targetIds = new Set(links.map(l => l.to));
	let candidates = nodes.filter(n => !targetIds.has(n.id) && n.type !== 'diamond');
	if (candidates.length > 1) {
		const leading = candidates.filter(n => hasOutgoingLink(n, links));
		if (leading.length > 0) {
			candidates = leading;
		}
	}
	if (candidates.length === 1) {
		return candidates[0];
	}
	if (candidates.length > 1) {
		const byClickTime = candidates
			.filter(n => typeof n._lastClickTime === 'number' && n._lastClickTime > 0)
			.sort((a, b) => (b._lastClickTime || 0) - (a._lastClickTime || 0));
		if (byClickTime.length > 0) {
			return byClickTime[0];
		}
		const markers = candidates.filter(isMarkerNode);
		if (markers.length === 1) {
			return markers[0];
		}
		return candidates[0];
	}
	return nodes.find(isMarkerNode) ?? nodes[0];
}
