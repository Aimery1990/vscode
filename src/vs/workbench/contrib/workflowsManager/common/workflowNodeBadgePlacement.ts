/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * UI-157: where a node's run badge goes ("[X] Failed ... [View Log]", "[!] Condition Error [View Log]", the
 * waiting-for-you card).
 *
 * The badge normally floats above the node (`NODE_BADGE_OFFSET_ABOVE` canvas px above the node's top edge). The canvas
 * has a floating top row (layers button, zoom capsule, view switch) that stays on screen while the canvas scrolls under it.
 * A node near the top of the canvas cannot be scrolled lower than scrollTop 0, so its badge would stay under that row,
 * where it can neither be read nor clicked. Then the badge goes below the node instead.
 *
 * Stored node positions never change; only the badge's side does.
 */

/** Distance (canvas px, before zoom) from the node's top edge to the top of a badge shown above it; matches the CSS `top: -34px`. */
export const NODE_BADGE_OFFSET_ABOVE = 34;

/** Extra free space (screen px) kept between the floating top row and a badge. */
export const NODE_BADGE_TOP_ROW_MARGIN = 4;

/**
 * True when a badge shown above the node would reach into the floating top row, so it must go below the node.
 * @param nodeTop the node's top edge on screen (px, same coordinate system as `topRowBottom`)
 * @param zoom the canvas zoom (1 = 100%)
 * @param topRowBottom the lowest bottom edge of the floating top-row controls on screen (px); undefined when there is none
 */
export function nodeBadgeGoesBelow(nodeTop: number, zoom: number, topRowBottom: number | undefined): boolean {
	if (topRowBottom === undefined || !Number.isFinite(topRowBottom) || !Number.isFinite(nodeTop)) {
		return false;
	}
	const badgeTop = nodeTop - NODE_BADGE_OFFSET_ABOVE * (zoom > 0 ? zoom : 1);
	return badgeTop < topRowBottom + NODE_BADGE_TOP_ROW_MARGIN;
}
