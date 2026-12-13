/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * UI-118 (ANYAG-0634): the geometry of the workflow canvas's connection lines and the place of their condition labels,
 * shared by the Workflow Editor, the AI canvas tools (anyagent_edit_workflow) and AnyAgent Web's read-only canvas, so
 * all three put a label in the same spot.
 *
 * - The line geometry is the Workflow Editor's own (moved here from anyagentWebWorkflow.ts, UI-116).
 * - `estimateLinkLabelSize`: the box a condition label takes (the canvas CSS: 11px text, 4px / 10px padding, 1px
 *   border, line height 1.4, variable chips), worked out from the text so every caller gets the same size. It errs on
 *   the large side; the editor also uses the size it measured when that is larger.
 * - `placeLinkLabels`: every label is put at the middle of its line when that spot is free; otherwise at the nearest
 *   free spot along the line, then just beside it, then the nearest free spot around it; never on a node or on
 *   another label when a free spot exists.
 *   A place a person chose by dragging the label (`labelPosition` without `labelPositionAuto`) is kept as it is.
 */

export type WfPort = 'top' | 'right' | 'bottom' | 'left';
type Pt = { x: number; y: number };

/** A node box on the canvas. */
export interface IWfBox {
	readonly x: number;
	readonly y: number;
	readonly width: number;
	readonly height: number;
}

// ---------------------------------------------------------------------------------------------------------------------
// Connection lines: the Workflow Editor's geometry (_getClosestPorts, _getPortCoords, _computeOrthogonalWaypoints,
// _pointsToSvgPath, _getLinkPathData, _computePointFromCoords)
// ---------------------------------------------------------------------------------------------------------------------

export function portCoords(node: IWfBox, p: WfPort): Pt {
	const cx = node.x + node.width / 2;
	const cy = node.y + node.height / 2;
	switch (p) {
		case 'top': return { x: cx, y: node.y };
		case 'bottom': return { x: cx, y: node.y + node.height };
		case 'left': return { x: node.x, y: cy };
		case 'right': return { x: node.x + node.width, y: cy };
	}
}

export function closestPorts(a: IWfBox, b: IWfBox): { fromPort: WfPort; toPort: WfPort } {
	const dx = (b.x + b.width / 2) - (a.x + a.width / 2);
	const dy = (b.y + b.height / 2) - (a.y + a.height / 2);
	if (Math.abs(dx) > Math.abs(dy)) {
		return dx > 0 ? { fromPort: 'right', toPort: 'left' } : { fromPort: 'left', toPort: 'right' };
	}
	return dy > 0 ? { fromPort: 'bottom', toPort: 'top' } : { fromPort: 'top', toPort: 'bottom' };
}

export function orthogonalWaypoints(x1: number, y1: number, fromPort: WfPort, x2: number, y2: number, toPort: WfPort, custom?: readonly Pt[]): Pt[] {
	if (custom && custom.length >= 2) {
		const pts: Pt[] = [{ x: x1, y: y1 }, ...custom.map(p => ({ x: p.x, y: p.y })), { x: x2, y: y2 }];
		if (fromPort === 'left' || fromPort === 'right') { pts[1].y = y1; } else { pts[1].x = x1; }
		const last = pts.length - 2;
		if (toPort === 'left' || toPort === 'right') { pts[last].y = y2; } else { pts[last].x = x2; }
		return pts;
	}
	const o = 20;
	const snap = 12;
	const A = { x: x1, y: y1 };
	const B = { x: x2, y: y2 };
	if (fromPort === 'right' && toPort === 'left') {
		if (Math.abs(y1 - y2) <= snap && x2 >= x1) { return [A, { x: x2, y: y1 }]; }
		if (x2 >= x1 + 2 * o) { const mx = (x1 + x2) / 2; return [A, { x: mx, y: y1 }, { x: mx, y: y2 }, B]; }
		const my = (y1 + y2) / 2;
		return [A, { x: x1 + o, y: y1 }, { x: x1 + o, y: my }, { x: x2 - o, y: my }, { x: x2 - o, y: y2 }, B];
	}
	if (fromPort === 'left' && toPort === 'right') {
		if (Math.abs(y1 - y2) <= snap && x2 <= x1) { return [A, { x: x2, y: y1 }]; }
		if (x2 <= x1 - 2 * o) { const mx = (x1 + x2) / 2; return [A, { x: mx, y: y1 }, { x: mx, y: y2 }, B]; }
		const my = (y1 + y2) / 2;
		return [A, { x: x1 - o, y: y1 }, { x: x1 - o, y: my }, { x: x2 + o, y: my }, { x: x2 + o, y: y2 }, B];
	}
	if (fromPort === 'bottom' && toPort === 'top') {
		if (Math.abs(x1 - x2) <= snap && y2 >= y1) { return [A, { x: x1, y: y2 }]; }
		if (y2 >= y1 + 2 * o) { const my = (y1 + y2) / 2; return [A, { x: x1, y: my }, { x: x2, y: my }, B]; }
		const mx = (x1 + x2) / 2;
		return [A, { x: x1, y: y1 + o }, { x: mx, y: y1 + o }, { x: mx, y: y2 - o }, { x: x2, y: y2 - o }, B];
	}
	if (fromPort === 'top' && toPort === 'bottom') {
		if (Math.abs(x1 - x2) <= snap && y2 <= y1) { return [A, { x: x1, y: y2 }]; }
		if (y2 <= y1 - 2 * o) { const my = (y1 + y2) / 2; return [A, { x: x1, y: my }, { x: x2, y: my }, B]; }
		const mx = (x1 + x2) / 2;
		return [A, { x: x1, y: y1 - o }, { x: mx, y: y1 - o }, { x: mx, y: y2 + o }, { x: x2, y: y2 + o }, B];
	}
	if (fromPort === 'right' && toPort === 'right') { const m = Math.max(x1, x2) + o; return [A, { x: m, y: y1 }, { x: m, y: y2 }, B]; }
	if (fromPort === 'left' && toPort === 'left') { const m = Math.min(x1, x2) - o; return [A, { x: m, y: y1 }, { x: m, y: y2 }, B]; }
	if (fromPort === 'bottom' && toPort === 'bottom') { const m = Math.max(y1, y2) + o; return [A, { x: x1, y: m }, { x: x2, y: m }, B]; }
	if (fromPort === 'top' && toPort === 'top') { const m = Math.min(y1, y2) - o; return [A, { x: x1, y: m }, { x: x2, y: m }, B]; }
	if (fromPort === 'right' && toPort === 'top') {
		return x2 >= x1 && y2 >= y1 ? [A, { x: x2, y: y1 }, B] : [A, { x: x1 + o, y: y1 }, { x: x1 + o, y: y2 - o }, { x: x2, y: y2 - o }, B];
	}
	if (fromPort === 'right' && toPort === 'bottom') {
		return x2 >= x1 && y2 <= y1 ? [A, { x: x2, y: y1 }, B] : [A, { x: x1 + o, y: y1 }, { x: x1 + o, y: y2 + o }, { x: x2, y: y2 + o }, B];
	}
	if (fromPort === 'left' && toPort === 'top') {
		return x2 <= x1 && y2 >= y1 ? [A, { x: x2, y: y1 }, B] : [A, { x: x1 - o, y: y1 }, { x: x1 - o, y: y2 - o }, { x: x2, y: y2 - o }, B];
	}
	if (fromPort === 'left' && toPort === 'bottom') {
		return x2 <= x1 && y2 <= y1 ? [A, { x: x2, y: y1 }, B] : [A, { x: x1 - o, y: y1 }, { x: x1 - o, y: y2 + o }, { x: x2, y: y2 + o }, B];
	}
	if (fromPort === 'bottom' && toPort === 'left') {
		return y2 >= y1 && x2 >= x1 ? [A, { x: x1, y: y2 }, B] : [A, { x: x1, y: y1 + o }, { x: x2 - o, y: y1 + o }, { x: x2 - o, y: y2 }, B];
	}
	if (fromPort === 'bottom' && toPort === 'right') {
		return y2 >= y1 && x2 <= x1 ? [A, { x: x1, y: y2 }, B] : [A, { x: x1, y: y1 + o }, { x: x2 + o, y: y1 + o }, { x: x2 + o, y: y2 }, B];
	}
	if (fromPort === 'top' && toPort === 'left') {
		return y2 <= y1 && x2 >= x1 ? [A, { x: x1, y: y2 }, B] : [A, { x: x1, y: y1 - o }, { x: x2 - o, y: y1 - o }, { x: x2 - o, y: y2 }, B];
	}
	if (fromPort === 'top' && toPort === 'right') {
		return y2 <= y1 && x2 <= x1 ? [A, { x: x1, y: y2 }, B] : [A, { x: x1, y: y1 - o }, { x: x2 + o, y: y1 - o }, { x: x2 + o, y: y2 }, B];
	}
	const mx = (x1 + x2) / 2;
	return [A, { x: mx, y: y1 }, { x: mx, y: y2 }, B];
}

export function pointsToSvgPath(pts: readonly Pt[], radius = 5): string {
	const clean: Pt[] = [];
	for (const p of pts) {
		if (clean.length >= 1) {
			const last = clean[clean.length - 1];
			if (Math.hypot(p.x - last.x, p.y - last.y) < 0.5) { continue; }
		}
		if (clean.length >= 2) {
			const a = clean[clean.length - 2];
			const b = clean[clean.length - 1];
			if ((Math.abs(a.y - b.y) < 0.5 && Math.abs(b.y - p.y) < 0.5) || (Math.abs(a.x - b.x) < 0.5 && Math.abs(b.x - p.x) < 0.5)) {
				clean[clean.length - 1] = p;
				continue;
			}
		}
		clean.push(p);
	}
	if (clean.length === 0) { return 'M 0 0'; }
	if (clean.length === 1) { return `M ${clean[0].x} ${clean[0].y}`; }
	if (clean.length === 2 || radius <= 0) {
		return clean.map((p, i) => (i === 0 ? `M ${p.x} ${p.y}` : `L ${p.x} ${p.y}`)).join(' ');
	}
	let d = `M ${clean[0].x} ${clean[0].y}`;
	for (let i = 1; i < clean.length - 1; i++) {
		const prev = clean[i - 1];
		const curr = clean[i];
		const next = clean[i + 1];
		const dPrev = Math.hypot(curr.x - prev.x, curr.y - prev.y);
		const dNext = Math.hypot(next.x - curr.x, next.y - curr.y);
		const r = Math.min(radius, dPrev / 2, dNext / 2);
		if (r < 1) {
			d += ` L ${curr.x} ${curr.y}`;
		} else {
			const sx = curr.x - (curr.x - prev.x) / dPrev * r;
			const sy = curr.y - (curr.y - prev.y) / dPrev * r;
			const ex = curr.x + (next.x - curr.x) / dNext * r;
			const ey = curr.y + (next.y - curr.y) / dNext * r;
			d += ` L ${sx} ${sy} Q ${curr.x} ${curr.y} ${ex} ${ey}`;
		}
	}
	d += ` L ${clean[clean.length - 1].x} ${clean[clean.length - 1].y}`;
	return d;
}

export function curveControls(x1: number, y1: number, fromPort: WfPort, x2: number, y2: number, toPort: WfPort): { c1: Pt; c2: Pt } {
	const cd = Math.max(30, Math.min(100, Math.abs(x2 - x1) * 0.5));
	if (fromPort === 'left' || fromPort === 'right') {
		return { c1: { x: x1 + (fromPort === 'right' ? cd : -cd), y: y1 }, c2: { x: x2 + (toPort === 'right' ? cd : -cd), y: y2 } };
	}
	return { c1: { x: x1, y: y1 + (fromPort === 'bottom' ? cd : -cd) }, c2: { x: x2, y: y2 + (toPort === 'bottom' ? cd : -cd) } };
}

export function linkPathData(x1: number, y1: number, fromPort: WfPort, x2: number, y2: number, toPort: WfPort, mode: 'orthogonal' | 'curved', custom?: readonly Pt[]): string {
	if (mode === 'orthogonal') {
		return pointsToSvgPath(orthogonalWaypoints(x1, y1, fromPort, x2, y2, toPort, custom), 5);
	}
	const { c1, c2 } = curveControls(x1, y1, fromPort, x2, y2, toPort);
	return `M ${x1} ${y1} C ${c1.x} ${c1.y}, ${c2.x} ${c2.y}, ${x2} ${y2}`;
}

export function orthogonalPointAt(wp: readonly Pt[], t: number): Pt {
	if (wp.length === 0) { return { x: 0, y: 0 }; }
	if (wp.length === 1) { return wp[0]; }
	const lens: number[] = [];
	let total = 0;
	for (let i = 0; i < wp.length - 1; i++) {
		const l = Math.hypot(wp[i + 1].x - wp[i].x, wp[i + 1].y - wp[i].y);
		lens.push(l);
		total += l;
	}
	if (total === 0) { return wp[0]; }
	const target = total * t;
	let acc = 0;
	for (let i = 0; i < lens.length; i++) {
		if (acc + lens[i] >= target || i === lens.length - 1) {
			const s = lens[i] === 0 ? 0 : Math.max(0, Math.min(1, (target - acc) / lens[i]));
			return { x: Math.round(wp[i].x + (wp[i + 1].x - wp[i].x) * s), y: Math.round(wp[i].y + (wp[i + 1].y - wp[i].y) * s) };
		}
		acc += lens[i];
	}
	return wp[wp.length - 1];
}

export function linkPointAt(x1: number, y1: number, fromPort: WfPort, x2: number, y2: number, toPort: WfPort, mode: 'orthogonal' | 'curved', t: number, custom?: readonly Pt[]): Pt {
	t = Math.max(0, Math.min(1, t));
	if (mode === 'orthogonal') {
		return orthogonalPointAt(orthogonalWaypoints(x1, y1, fromPort, x2, y2, toPort, custom), t);
	}
	const { c1, c2 } = curveControls(x1, y1, fromPort, x2, y2, toPort);
	const u = 1 - t;
	return {
		x: Math.round(u * u * u * x1 + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t * t * t * x2),
		y: Math.round(u * u * u * y1 + 3 * u * u * t * c1.y + 3 * u * t * t * c2.y + t * t * t * y2)
	};
}


// ---------------------------------------------------------------------------------------------------------------------
// The size of a condition label
// ---------------------------------------------------------------------------------------------------------------------

/** The CSS max-height of `.workflow-link-label` (a label a person resized has its own height). */
export const LINK_LABEL_MAX_HEIGHT = 120;
const LABEL_PAD_X = 22; // 10px padding + 1px border on each side
const LABEL_PAD_Y = 10; // 4px padding + 1px border on each side
const TEXT_LINE = 11 * 1.4;
const CHIP_LINE = 20;
const MONO_CHAR = 6.1;
const CHIP_EXTRA = 38; // "[V]", gap, padding, border and margin of `.link-var-chip`

/** The widest a label is drawn without a width of its own (the editor's `maxLabelWidth`). */
export function linkLabelMaxWidth(lineDistance: number): number {
	return Math.max(220, Math.min(360, Math.round(lineDistance * 0.9)));
}

/** Width of one character of 11px UI text, a little on the large side for the common UI fonts. */
function charWidth(c: string): number {
	if (c.charCodeAt(0) > 0x2e7f) {
		return 11.5;
	}
	let em: number;
	if (c === ' ' || c === '\t') {
		em = 0.3;
	} else if ('ijl|!.,:;\'`'.includes(c)) {
		em = 0.3;
	} else if ('ft()[]{}r"'.includes(c)) {
		em = 0.42;
	} else if ('mwMW%@'.includes(c)) {
		em = 0.96;
	} else if (c >= 'A' && c <= 'Z') {
		em = 0.74;
	} else if (c >= '0' && c <= '9') {
		em = 0.62;
	} else if (c >= 'a' && c <= 'z') {
		em = 0.6;
	} else {
		em = 0.64;
	}
	return em * 11 * 1.06;
}

function textWidth(text: string): number {
	let w = 0;
	for (const c of text) {
		w += charWidth(c);
	}
	return w;
}

/** Words that are never a variable chip (condition keywords and Python words). */
const NOT_A_VARIABLE = new Set(['true', 'false', 'yes', 'no', 'success', 'fail', 'pass', 'continue', 'ok', 'always', 'reject', 'True', 'False', 'None', 'and', 'or', 'not', 'in', 'is', 'if', 'else']);
const IDENTIFIER = /^@?[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * The box a condition label takes on the canvas. A word that may be drawn as a variable chip (`@name`, or a bare name
 * that is a variable of the workflow) is counted as a chip, so the size does not depend on which variables each caller
 * knows. `status` adds the "[!] " / "✓ " mark a run puts in front of the text.
 */
export function estimateLinkLabelSize(text: string, opts: { readonly maxWidth: number; readonly width?: number; readonly height?: number; readonly status?: string }): { width: number; height: number } {
	const boxWidth = typeof opts.width === 'number' ? opts.width : opts.maxWidth;
	const inner = Math.max(8, boxWidth - LABEL_PAD_X);
	const lines: { w: number; chip: boolean }[] = [{ w: 0, chip: false }];
	let wrapped = false;
	const lead = opts.status === 'error' ? textWidth('[!] ') + 6 : opts.status === 'passed' ? textWidth('✓ ') + 6 : 0;
	lines[0].w = lead;
	for (const tok of text.split(/(\s+|==|!=|<=|>=|<|>)/)) {
		if (!tok) {
			continue;
		}
		if (tok.includes('\n')) {
			for (let i = 0; i < (tok.match(/\n/g) ?? []).length; i++) {
				lines.push({ w: 0, chip: false });
			}
			continue;
		}
		const chip = IDENTIFIER.test(tok) && !NOT_A_VARIABLE.has(tok.replace(/^@/, ''));
		const w = chip ? Math.min(inner, Math.max(textWidth(tok), tok.replace(/^@/, '').length * MONO_CHAR + CHIP_EXTRA)) : textWidth(tok);
		let line = lines[lines.length - 1];
		if (/^\s+$/.test(tok)) {
			if (line.w > 0) {
				line.w += w;
			}
			continue;
		}
		if (line.w > 0 && line.w + w > inner) {
			line = { w: 0, chip: false };
			lines.push(line);
			wrapped = true;
		}
		if (w > inner) {
			wrapped = true;
			// a word longer than the line breaks over several lines (word-break: break-word)
			const extra = Math.ceil(w / inner) - 1;
			for (let i = 0; i < extra; i++) {
				lines.push({ w: inner, chip: false });
			}
			line = lines[lines.length - 1];
			line.w = w - extra * inner;
		} else {
			line.w += w;
		}
		line.chip = line.chip || chip;
	}
	const contentWidth = Math.max(...lines.map(l => l.w));
	// a label whose text wraps is as wide as it may be
	const width = typeof opts.width === 'number' ? opts.width : wrapped ? opts.maxWidth : Math.min(opts.maxWidth, Math.ceil(contentWidth + LABEL_PAD_X));
	const natural = Math.ceil(lines.reduce((s, l) => s + (l.chip ? CHIP_LINE : TEXT_LINE), 0) + LABEL_PAD_Y);
	const height = typeof opts.height === 'number' ? opts.height : Math.min(LINK_LABEL_MAX_HEIGHT, natural);
	return { width, height };
}

// ---------------------------------------------------------------------------------------------------------------------
// Where each condition label sits
// ---------------------------------------------------------------------------------------------------------------------

/**
 * CI-146 put the conditions of links leaving one node at these places along their lines (`labelPosition`) without
 * saying it was the AI. A person dragging a label gets any value (the point nearest the mouse), so a label sitting
 * exactly on one of these is treated as placed automatically and may move off a node.
 */
const CI146_AUTO_POSITIONS = new Set([0.5, 0.3, 0.7, 0.4, 0.6, 0.2, 0.8]);

export interface ILinkLabelPlacementLink {
	readonly id: string;
	readonly from: string;
	readonly to: string;
	readonly fromPort?: WfPort;
	readonly toPort?: WfPort;
	readonly routing?: 'orthogonal' | 'curved';
	readonly waypoints?: readonly Pt[];
	/** The line style ('arrow-single' / 'arrow-double' stop the line 8px before an arrow port). */
	readonly style?: string;
	readonly label?: string;
	readonly labelPosition?: number;
	/** Set (with `labelPosition`) when the place was worked out by AnyAgent, not chosen by a person. */
	readonly labelPositionAuto?: boolean;
	readonly labelWidth?: number;
	readonly labelHeight?: number;
}

/** True when a person put this label where it is (dragged it along its line): it is then never moved. */
export function isManualLabelPosition(link: { readonly labelPosition?: unknown; readonly labelPositionAuto?: unknown }): boolean {
	return typeof link.labelPosition === 'number' && link.labelPositionAuto !== true && !CI146_AUTO_POSITIONS.has(link.labelPosition);
}

/**
 * The `labelPosition` saved when a person drags a label to t: never exactly one of the CI-146 places (moved by 0.001,
 * a fraction of a pixel), so the label is always recognized as placed by a person.
 */
export function personLabelPosition(t: number): number {
	return CI146_AUTO_POSITIONS.has(t) ? Math.round((t + 0.001) * 1000) / 1000 : t;
}

export interface IPlacedLinkLabel {
	/** Centre of the label on the canvas. */
	readonly x: number;
	readonly y: number;
	/** Place along the line (0 = start, 1 = end) the label belongs to. */
	readonly t: number;
	readonly width: number;
	readonly height: number;
	readonly manual: boolean;
}

export interface ILinkLabelPlacementOptions {
	/** The routing of a link (its own, else the canvas's). */
	readonly routing: (link: ILinkLabelPlacementLink) => 'orthogonal' | 'curved';
	/** The run state of a link's condition ('error' / 'passed' add a mark in front of the text). */
	readonly status?: (link: ILinkLabelPlacementLink) => string | undefined;
	/** The size to plan with, given the estimated one (the editor passes a larger size it measured). */
	readonly size?: (link: ILinkLabelPlacementLink, estimated: { width: number; height: number }) => { width: number; height: number };
	/**
	 * UI-119: the lines that go around nodes (`routeLinks`), by link id; a label belongs on the line as it is drawn.
	 * A link with waypoints of its own (shaped by a person) keeps them.
	 */
	readonly routes?: ReadonlyMap<string, readonly Pt[]>;
}

type Box = { x: number; y: number; w: number; h: number };
const NODE_GAP = 4;
const LABEL_GAP = 4;
const SIDE_GAP = 6;
/** How far (px) from its line a label may go when no spot on or just beside the line is free. */
const NEAR_RADIUS = 160;
const NEAR_STEP = 8;
const NEAR_TS = [0.5, 0.4, 0.6, 0.3, 0.7, 0.2, 0.8, 0.1, 0.9];
/** Offsets around a point of the line, nearest first. */
const NEAR_OFFSETS: readonly Pt[] = (() => {
	const offs: Pt[] = [];
	for (let dx = -NEAR_RADIUS; dx <= NEAR_RADIUS; dx += NEAR_STEP) {
		for (let dy = -NEAR_RADIUS; dy <= NEAR_RADIUS; dy += NEAR_STEP) {
			const d = Math.hypot(dx, dy);
			if (d > 0 && d <= NEAR_RADIUS) {
				offs.push({ x: dx, y: dy });
			}
		}
	}
	// nearest first; equal distances in a fixed order (below, right, above, left) so every caller gets the same spot
	return offs.sort((a, b) => Math.hypot(a.x, a.y) - Math.hypot(b.x, b.y) || b.y - a.y || b.x - a.x);
})();

function hit(a: Box, b: Box, gap: number): number {
	const w = Math.min(a.x + a.w, b.x + b.w + gap) - Math.max(a.x, b.x - gap);
	const h = Math.min(a.y + a.h, b.y + b.h + gap) - Math.max(a.y, b.y - gap);
	return w > 0 && h > 0 ? w * h : 0;
}

interface ILinePath {
	readonly length: number;
	at(t: number): Pt;
	/** Unit direction of the line at t. */
	dir(t: number): Pt;
	readonly bounds: Box;
}

function linePath(s: Pt, fromPort: WfPort, e: Pt, toPort: WfPort, mode: 'orthogonal' | 'curved', waypoints: readonly Pt[] | undefined): ILinePath {
	if (mode === 'orthogonal') {
		const wp = orthogonalWaypoints(s.x, s.y, fromPort, e.x, e.y, toPort, waypoints);
		const lens = wp.slice(1).map((p, i) => Math.hypot(p.x - wp[i].x, p.y - wp[i].y));
		const total = lens.reduce((a, b) => a + b, 0);
		const xs = wp.map(p => p.x), ys = wp.map(p => p.y);
		return {
			length: total,
			at: t => orthogonalPointAt(wp, Math.max(0, Math.min(1, t))),
			dir: t => {
				let acc = 0;
				for (let i = 0; i < lens.length; i++) {
					if (lens[i] > 0 && (acc + lens[i] >= total * t || i === lens.length - 1)) {
						return { x: (wp[i + 1].x - wp[i].x) / lens[i], y: (wp[i + 1].y - wp[i].y) / lens[i] };
					}
					acc += lens[i];
				}
				return { x: 1, y: 0 };
			},
			bounds: { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) }
		};
	}
	const { c1, c2 } = curveControls(s.x, s.y, fromPort, e.x, e.y, toPort);
	const at = (t: number) => linkPointAt(s.x, s.y, fromPort, e.x, e.y, toPort, 'curved', t);
	const xs = [s.x, e.x, c1.x, c2.x], ys = [s.y, e.y, c1.y, c2.y];
	return {
		length: Math.hypot(e.x - s.x, e.y - s.y) + 1,
		at,
		dir: t => {
			const a = at(Math.max(0, t - 0.02)), b = at(Math.min(1, t + 0.02));
			const l = Math.hypot(b.x - a.x, b.y - a.y);
			return l > 0 ? { x: (b.x - a.x) / l, y: (b.y - a.y) / l } : { x: 1, y: 0 };
		},
		bounds: { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) }
	};
}

/**
 * Where every condition label of the canvas is drawn. Labels a person placed stay where they are; every other label
 * goes, in the order of the links, to the first free spot of: the middle of its line, then spots further and further
 * along the line both ways (10% to 90%), then the same spots just beside the line, then the nearest spot around the
 * line (up to 160px away, e.g. above a node when the line runs through a narrow gap). Free means its box (plus a few
 * pixels) touches no node and no label placed before it. When no spot is free, the spot with the least overlap wins.
 * Only the result is returned; the links are not changed.
 */
export function placeLinkLabels(nodes: readonly (IWfBox & { readonly id: string })[], links: readonly ILinkLabelPlacementLink[], options: ILinkLabelPlacementOptions): Map<string, IPlacedLinkLabel> {
	const out = new Map<string, IPlacedLinkLabel>();
	const byId = new Map(nodes.map(n => [n.id, n]));
	const nodeBoxes: Box[] = nodes.map(n => ({ x: n.x, y: n.y, w: n.width, h: n.height }));
	const placed: Box[] = [];
	const pending: { link: ILinkLabelPlacementLink; path: ILinePath; width: number; height: number }[] = [];

	for (const link of links) {
		const a = byId.get(link.from);
		const b = byId.get(link.to);
		if (!link.label || !a || !b) {
			continue;
		}
		const closest = closestPorts(a, b);
		const fromPort = link.fromPort || closest.fromPort;
		const toPort = link.toPort || closest.toPort;
		const s = portCoords(a, fromPort);
		const e = portCoords(b, toPort);
		const est = estimateLinkLabelSize(link.label, {
			maxWidth: linkLabelMaxWidth(Math.hypot(e.x - s.x, e.y - s.y)),
			width: link.labelWidth,
			height: link.labelHeight,
			status: options.status?.(link)
		});
		const size = options.size ? options.size(link, est) : est;
		const ownWaypoints = link.waypoints && link.waypoints.length >= 2 ? link.waypoints : undefined;
		const path = linePath(s, fromPort, e, toPort, options.routing(link), ownWaypoints ?? options.routes?.get(link.id));
		if (isManualLabelPosition(link)) {
			const t = Math.max(0, Math.min(1, link.labelPosition as number));
			const p = path.at(t);
			out.set(link.id, { x: p.x, y: p.y, t, width: size.width, height: size.height, manual: true });
			placed.push({ x: p.x - size.width / 2, y: p.y - size.height / 2, w: size.width, h: size.height });
		} else {
			pending.push({ link, path, width: size.width, height: size.height });
		}
	}

	for (const { link, path, width, height } of pending) {
		// only the nodes and labels near this line can be in the way
		const reach = Math.max(width, height) + SIDE_GAP + NODE_GAP + NEAR_RADIUS;
		const area: Box = { x: path.bounds.x - reach, y: path.bounds.y - reach, w: path.bounds.w + 2 * reach, h: path.bounds.h + 2 * reach };
		const nearNodes = nodeBoxes.filter(n => hit(n, area, 0) > 0);
		const nearLabels = placed.filter(l => hit(l, area, 0) > 0);
		const cost = (box: Box): number => {
			let c = 0;
			for (const n of nearNodes) {
				c += hit(box, n, NODE_GAP);
			}
			for (const l of nearLabels) {
				c += hit(box, l, LABEL_GAP);
			}
			return c;
		};
		const steps = Math.max(4, Math.min(20, Math.floor(path.length * 0.4 / 12)));
		const ts: number[] = [0.5];
		for (let k = 1; k <= steps; k++) {
			ts.push(0.5 - 0.4 * k / steps, 0.5 + 0.4 * k / steps);
		}
		let best: { x: number; y: number; t: number; c: number } | undefined;
		const tryAt = (t: number, side: number, off?: Pt): boolean => {
			let p = path.at(t);
			if (off) {
				p = { x: p.x + off.x, y: p.y + off.y };
			} else if (side !== 0) {
				const d = path.dir(t);
				const nx = -d.y, ny = d.x;
				const reachSide = (Math.abs(nx) * width + Math.abs(ny) * height) / 2 + SIDE_GAP;
				p = { x: Math.round(p.x + side * nx * reachSide), y: Math.round(p.y + side * ny * reachSide) };
			}
			const c = cost({ x: p.x - width / 2, y: p.y - height / 2, w: width, h: height });
			if (!best || c < best.c) {
				best = { x: p.x, y: p.y, t, c };
			}
			return c === 0;
		};
		// on the line first, then just beside it (below / right of the line first), then the nearest free spot around it
		if (!ts.some(t => tryAt(t, 0)) && !ts.some(t => tryAt(t, 1) || tryAt(t, -1))) {
			NEAR_OFFSETS.some(off => NEAR_TS.some(t => tryAt(t, 0, off)));
		}
		const b = best!;
		out.set(link.id, { x: b.x, y: b.y, t: Math.round(b.t * 1000) / 1000, width, height, manual: false });
		placed.push({ x: b.x - width / 2, y: b.y - height / 2, w: width, h: height });
	}
	return out;
}
