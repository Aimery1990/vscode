/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * UI-134 (ANYAG-0685): the text a workflow node shows on the canvas, as the node panel's "Node text" section edits it.
 *
 * A node stores its text in two plain-text fields (no rich text: bold / italic / colour from the styling strip apply to
 * the whole node and are kept when the text changes):
 * - `label`: the title, the first line on the node (the AI canvas tools call it `title`);
 * - `description`: the smaller text under the title (CI-144; the AI tools' `description`, "Edit Description..." on the
 *   canvas).
 * Older nodes may keep a second line inside the label itself ("End\nFlow ends") and have no description. Such a node
 * is shown as title = first line, second line = the rest, and an edit writes the second line back into the label, so
 * the node keeps looking the same.
 */

export interface INodeTextFields {
	label?: string;
	description?: string;
}

/** Where the second line of a node is stored. */
export type NodeSecondLineSource = 'description' | 'label';

export interface INodeText {
	/** The first line on the node (the title). */
	readonly title: string;
	/** The text shown under the title ('' when there is none). */
	readonly secondLine: string;
	readonly secondLineIn: NodeSecondLineSource;
}

export interface INodeTextPatch {
	title?: string;
	secondLine?: string;
}

/** The node's text as the panel shows it. */
export function readNodeText(node: INodeTextFields): INodeText {
	const label = typeof node.label === 'string' ? node.label : '';
	const description = typeof node.description === 'string' ? node.description.trim() : '';
	if (!description) {
		const nl = label.indexOf('\n');
		if (nl >= 0) {
			const rest = label.slice(nl + 1).trim();
			if (rest) {
				return { title: label.slice(0, nl).trim(), secondLine: rest, secondLineIn: 'label' };
			}
		}
	}
	return { title: label, secondLine: description, secondLineIn: 'description' };
}

/**
 * Writes `patch` into `node` (only the given parts change). An empty second line removes that line from the node; an
 * empty title leaves the node without a title. Returns whether anything changed.
 */
export function applyNodeText(node: INodeTextFields, patch: INodeTextPatch): boolean {
	const cur = readNodeText(node);
	const title = patch.title !== undefined ? normalizeTitle(patch.title) : cur.title;
	const secondLine = patch.secondLine !== undefined ? patch.secondLine.trim() : cur.secondLine;
	if (title === cur.title && secondLine === cur.secondLine) {
		return false;
	}
	if (cur.secondLineIn === 'label') {
		node.label = secondLine ? `${title}\n${secondLine}` : title;
	} else {
		node.label = title;
		if (secondLine) {
			node.description = secondLine;
		} else {
			delete node.description;
		}
	}
	return true;
}

/** The title as stored: surrounding blanks removed (inner line breaks are kept). */
function normalizeTitle(title: string): string {
	return title.replace(/\r\n?/g, '\n').trim();
}

/** The panel heading / tab name for a node: its title, or a plain fallback when it has none. */
export function nodePanelName(text: INodeText): string {
	const first = text.title.split('\n')[0].trim();
	return first || 'Untitled node';
}

/** The full text of a node for its hover tooltip ('' when the node has no text). */
export function nodeHoverText(node: INodeTextFields): string {
	const t = readNodeText(node);
	return [t.title, t.secondLine].filter(s => s.trim()).join('\n\n');
}
