/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * ANYAG-0610 (UI-116): a workflow ticket's canvas for AnyAgent Web (read only). The flowchart file is read the way the
 * Workflow Editor loads it (same defaults for missing sizes / shapes / link fields), and everything the website needs to
 * draw it like the desktop canvas is worked out here: node boxes (shape, place, size, colours), the capsules inside a
 * node (icon, colours, text), the connection lines (the same SVG path, arrow marker and colour the canvas draws), the
 * condition labels and the state of each node in the workflow's current / last run. Free text is masked with `mask`
 * and the web never gets local paths, file links or the canvas's own click handlers.
 */

import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { AI_PROMPT_ICON } from '../../customModules/common/componentRegistry.js';
import { getSubWorkflowTicketVisual } from '../../customModules/common/subWorkflowType.js';
import { generateSmartPythonVarName, normalizeLegacyFieldTypes } from '../../entityPersistence/common/entityPersistence.js';
import { maskCardValueObjectForAi } from '../../workspacesExplorer/common/aiSecretMask.js';

export type WfPort = 'top' | 'right' | 'bottom' | 'left';
export type WfShape = 'rect' | 'round-rect' | 'circle' | 'diamond';
type Pt = { x: number; y: number };
type Json = Record<string, unknown>;

export interface IWebWfStep {
	readonly id?: string;
	readonly type?: string;
	readonly ticketName?: string;
	readonly ticketType?: string;
	readonly parameters?: string;
	readonly expression?: string;
	readonly functionName?: string;
	readonly targetVariable?: string;
	readonly label?: string;
	readonly disabled?: boolean;
	readonly component?: Json & { readonly type?: string; readonly label?: string; readonly id?: string };
}

export interface IWebWfNode {
	readonly id: string;
	readonly type: WfShape;
	readonly x: number;
	readonly y: number;
	readonly width: number;
	readonly height: number;
	readonly label: string;
	/** CI-144: what the step should do, in plain words (the desktop canvas shows it under the title). */
	readonly description?: string;
	readonly groupId?: string;
	readonly color?: string;
	readonly textColor?: string;
	readonly textAlign?: string;
	readonly titleTextAlign?: string;
	readonly verticalAlign?: string;
	readonly isBold?: boolean;
	readonly isItalic?: boolean;
	readonly isUnderline?: boolean;
	readonly isStrikethrough?: boolean;
	readonly imports?: readonly { type?: string; name?: string; parameters?: string }[];
	readonly outputVariables?: readonly { name?: string }[];
	readonly pipeline?: readonly IWebWfStep[];
}

export interface IWebWfLink {
	readonly id: string;
	readonly from: string;
	readonly to: string;
	readonly fromPort?: WfPort;
	readonly toPort?: WfPort;
	readonly style: 'arrow-single' | 'arrow-double' | 'arrow-none' | 'dashed';
	readonly routing?: 'orthogonal' | 'curved';
	readonly color?: string;
	readonly label?: string;
	readonly labelPosition?: number;
	readonly labelWidth?: number;
	readonly labelHeight?: number;
	readonly waypoints?: readonly Pt[];
}

export interface IWebWfData {
	readonly nodes: IWebWfNode[];
	readonly links: IWebWfLink[];
	readonly routingMode: 'orthogonal' | 'curved';
}

const PORTS = new Set(['top', 'right', 'bottom', 'left']);
const port = (v: unknown): WfPort | undefined => (typeof v === 'string' && PORTS.has(v) ? v as WfPort : undefined);
const numOr = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const strOr = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);

/**
 * The flowchart file as the Workflow Editor loads it (`_loadFlowchartData`): node shapes `start`/`decision` map to
 * `circle`/`diamond`, missing places and sizes get the editor's defaults, links may be `links`, `connections` or `edges`.
 */
export function normalizeWorkflowFlowchart(raw: unknown): IWebWfData {
	const parsed = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? normalizeLegacyFieldTypes(JSON.parse(JSON.stringify(raw)) as Json) : {};
	const rawNodes = Array.isArray(parsed.nodes) ? parsed.nodes as Json[] : [];
	const nodes: IWebWfNode[] = rawNodes.filter(n => n && typeof n === 'object').map((n, idx) => {
		const t = n.type;
		const isCircle = t === 'circle' || t === 'start';
		const isDiamond = t === 'diamond' || t === 'decision';
		const pos = (n.position && typeof n.position === 'object') ? n.position as Json : {};
		return {
			id: String(n.id || `node-${idx}`),
			groupId: n.groupId ? String(n.groupId) : undefined,
			type: isCircle ? 'circle' : isDiamond ? 'diamond' : t === 'rect' ? 'rect' : 'round-rect',
			x: typeof n.x === 'number' ? n.x : numOr(pos.x, 80 + idx * 150),
			y: typeof n.y === 'number' ? n.y : numOr(pos.y, 150),
			width: numOr(n.width, isCircle ? 64 : isDiamond ? 120 : 180),
			height: numOr(n.height, isCircle ? 64 : isDiamond ? 120 : 80),
			label: String(n.label || n.name || n.id || 'Node'),
			description: typeof n.description === 'string' && n.description.trim() ? n.description.trim() : undefined,
			color: strOr(n.color),
			textColor: strOr(n.textColor),
			textAlign: strOr(n.textAlign),
			titleTextAlign: strOr(n.titleTextAlign),
			verticalAlign: strOr(n.verticalAlign),
			isBold: !!n.isBold,
			isItalic: !!n.isItalic,
			isUnderline: !!n.isUnderline,
			isStrikethrough: !!n.isStrikethrough,
			imports: Array.isArray(n.imports) ? n.imports as IWebWfNode['imports'] : undefined,
			outputVariables: Array.isArray(n.outputVariables) ? n.outputVariables as { name?: string }[] : (n.outputVariable && typeof n.outputVariable === 'object' ? [n.outputVariable as { name?: string }] : undefined),
			pipeline: Array.isArray(n.pipeline) ? (n.pipeline as IWebWfStep[]).filter(s => s && typeof s === 'object') : undefined
		};
	});
	const rawLinks = (Array.isArray(parsed.links) ? parsed.links : Array.isArray(parsed.connections) ? parsed.connections : Array.isArray(parsed.edges) ? parsed.edges : []) as Json[];
	const links: IWebWfLink[] = rawLinks.filter(l => l && typeof l === 'object').map((l, idx) => ({
		id: String(l.id || `link-${idx}`),
		from: String(l.from || l.fromNodeId || l.source || ''),
		to: String(l.to || l.toNodeId || l.target || ''),
		fromPort: port(l.fromPort),
		toPort: port(l.toPort),
		style: (l.style === 'arrow-double' || l.style === 'arrow-none' || l.style === 'dashed') ? l.style : 'arrow-single',
		routing: l.routing === 'curved' || l.routing === 'orthogonal' ? l.routing : undefined,
		color: strOr(l.color),
		label: strOr(l.label) ?? strOr(l.condition),
		labelPosition: typeof l.labelPosition === 'number' ? l.labelPosition : undefined,
		labelWidth: typeof l.labelWidth === 'number' ? l.labelWidth : undefined,
		labelHeight: typeof l.labelHeight === 'number' ? l.labelHeight : undefined,
		waypoints: Array.isArray(l.waypoints) ? (l.waypoints as Json[]).filter(p => p && typeof p.x === 'number' && typeof p.y === 'number').map(p => ({ x: p.x as number, y: p.y as number })) : undefined
	}));
	return { nodes, links, routingMode: parsed.routingMode === 'curved' ? 'curved' : 'orthogonal' };
}

// ---------------------------------------------------------------------------------------------------------------------
// Connection lines: the Workflow Editor's geometry (_getClosestPorts, _getPortCoords, _computeOrthogonalWaypoints,
// _pointsToSvgPath, _getLinkPathData, _computePointFromCoords)
// ---------------------------------------------------------------------------------------------------------------------

export function portCoords(node: IWebWfNode, p: WfPort): Pt {
	const cx = node.x + node.width / 2;
	const cy = node.y + node.height / 2;
	switch (p) {
		case 'top': return { x: cx, y: node.y };
		case 'bottom': return { x: cx, y: node.y + node.height };
		case 'left': return { x: node.x, y: cy };
		case 'right': return { x: node.x + node.width, y: cy };
	}
}

export function closestPorts(a: IWebWfNode, b: IWebWfNode): { fromPort: WfPort; toPort: WfPort } {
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

function curveControls(x1: number, y1: number, fromPort: WfPort, x2: number, y2: number, toPort: WfPort): { c1: Pt; c2: Pt } {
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

function orthogonalPointAt(wp: readonly Pt[], t: number): Pt {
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
// Look of nodes and capsules (the Workflow Editor's capsule themes and entity badge colours)
// ---------------------------------------------------------------------------------------------------------------------

interface ICapsuleTheme { readonly icon: ThemeIcon; readonly color: string; readonly bg: string; readonly border: string; readonly textColor: string }
const CAPSULE_THEMES: Record<string, ICapsuleTheme> = {
	parameters: { icon: Codicon.symbolVariable, color: '#c084fc', bg: 'rgba(168, 85, 247, 0.16)', border: 'rgba(192, 132, 252, 0.5)', textColor: '#f3e8ff' },
	output: { icon: Codicon.output, color: '#34d399', bg: 'rgba(16, 185, 129, 0.16)', border: 'rgba(52, 211, 153, 0.5)', textColor: '#d1fae5' },
	create_tickets: { icon: Codicon.add, color: '#c084fc', bg: 'rgba(168, 85, 247, 0.16)', border: 'rgba(192, 132, 252, 0.5)', textColor: '#f3e8ff' },
	run_tickets: { icon: Codicon.playCircle, color: '#a855f7', bg: 'rgba(168, 85, 247, 0.16)', border: 'rgba(168, 85, 247, 0.5)', textColor: '#f3e8ff' },
	get_outputs: { icon: Codicon.signOut, color: '#818cf8', bg: 'rgba(99, 102, 241, 0.16)', border: 'rgba(129, 140, 248, 0.5)', textColor: '#e0e7ff' },
	get_ticket: { icon: Codicon.tag, color: '#60a5fa', bg: 'rgba(59, 130, 246, 0.16)', border: 'rgba(96, 165, 250, 0.5)', textColor: '#dbeafe' },
	get_tickets: { icon: Codicon.search, color: '#60a5fa', bg: 'rgba(59, 130, 246, 0.16)', border: 'rgba(96, 165, 250, 0.5)', textColor: '#dbeafe' },
	display: { icon: Codicon.eye, color: '#f472b6', bg: 'rgba(236, 72, 153, 0.16)', border: 'rgba(244, 114, 182, 0.5)', textColor: '#fce7f3' },
	prompt: { icon: AI_PROMPT_ICON, color: '#2dd4bf', bg: 'rgba(20, 184, 166, 0.16)', border: 'rgba(45, 212, 191, 0.5)', textColor: '#ccfbf1' },
	table: { icon: Codicon.table, color: '#fb923c', bg: 'rgba(249, 115, 22, 0.16)', border: 'rgba(251, 146, 60, 0.5)', textColor: '#ffedd5' },
	browser: { icon: Codicon.globe, color: '#38bdf8', bg: 'rgba(14, 165, 233, 0.16)', border: 'rgba(56, 189, 248, 0.5)', textColor: '#e0f2fe' },
	tts: { icon: Codicon.unmute, color: '#f87171', bg: 'rgba(239, 68, 68, 0.16)', border: 'rgba(248, 113, 113, 0.5)', textColor: '#fee2e2' },
	media_player: { icon: Codicon.deviceCameraVideo, color: '#fbbf24', bg: 'rgba(245, 158, 11, 0.16)', border: 'rgba(251, 191, 36, 0.5)', textColor: '#fef3c7' },
	voice_note: { icon: Codicon.mic, color: '#94a3b8', bg: 'rgba(148, 163, 184, 0.14)', border: 'rgba(148, 163, 184, 0.38)', textColor: '#e2e8f0' },
	sub_workflow: { icon: Codicon.layers, color: '#22d3ee', bg: 'rgba(6, 182, 212, 0.16)', border: 'rgba(34, 211, 238, 0.5)', textColor: '#cffafe' },
	ssh: { icon: Codicon.terminal, color: '#34d399', bg: 'rgba(16, 185, 129, 0.16)', border: 'rgba(52, 211, 153, 0.5)', textColor: '#d1fae5' },
	git: { icon: Codicon.gitMerge, color: '#a3e635', bg: 'rgba(132, 204, 22, 0.16)', border: 'rgba(163, 230, 53, 0.5)', textColor: '#ecfccb' },
	python: { icon: Codicon.python, color: '#38bdf8', bg: 'rgba(14, 165, 233, 0.14)', border: 'rgba(56, 189, 248, 0.45)', textColor: '#e0f2fe' }
};

export function hexToRgba(hex: string | undefined, alpha = 0.12): string {
	if (!hex || !hex.startsWith('#')) { return `rgba(13, 148, 136, ${alpha})`; }
	const c = hex.slice(1);
	if (c.length === 3) {
		return `rgba(${parseInt(c[0] + c[0], 16)}, ${parseInt(c[1] + c[1], 16)}, ${parseInt(c[2] + c[2], 16)}, ${alpha})`;
	}
	if (c.length >= 6) {
		return `rgba(${parseInt(c.slice(0, 2), 16)}, ${parseInt(c.slice(2, 4), 16)}, ${parseInt(c.slice(4, 6), 16)}, ${alpha})`;
	}
	return `rgba(13, 148, 136, ${alpha})`;
}

const NAME_PALETTE = ['#38bdf8', '#a78bfa', '#f472b6', '#34d399', '#fbbf24', '#fb923c', '#2dd4bf', '#f87171', '#818cf8', '#c084fc', '#22d3ee', '#eab308'];
function colorForName(name: string | undefined): string {
	if (!name) { return '#38bdf8'; }
	let hash = 0;
	const s = String(name).trim();
	for (let i = 0; i < s.length; i++) {
		hash = s.charCodeAt(i) + ((hash << 5) - hash);
	}
	return NAME_PALETTE[Math.abs(hash) % NAME_PALETTE.length];
}

/** The Workflow Editor's getEntityBadgeStyle: colour, background and icon of a "run ticket" capsule. */
export function entityBadgeStyle(type?: string): { color: string; bg: string; icon: string } {
	const t = (type || 'task').toLowerCase();
	const sub = getSubWorkflowTicketVisual(t);
	if (sub) {
		return { color: sub.color, bg: hexToRgba(sub.color, 0.18), icon: sub.icon.id };
	}
	const known: Record<string, [string, string, ThemeIcon]> = {
		job: ['#fbbf24', 'rgba(251, 191, 36, 0.18)', Codicon.rocket],
		task: ['#a78bfa', 'rgba(167, 139, 250, 0.18)', Codicon.checklist],
		project: ['#60a5fa', 'rgba(96, 165, 250, 0.18)', Codicon.project],
		workflow: ['#0d9488', 'rgba(13, 148, 136, 0.18)', Codicon.githubAction],
		agent: ['#38bdf8', 'rgba(56, 189, 248, 0.18)', Codicon.robot],
		case: ['#f472b6', 'rgba(244, 114, 182, 0.18)', Codicon.beaker],
		issue: ['#ef4444', 'rgba(239, 68, 68, 0.18)', Codicon.bug],
		analysis: ['#34d399', 'rgba(52, 211, 153, 0.18)', Codicon.graph],
		note: ['#00b4d8', 'rgba(0, 180, 216, 0.18)', Codicon.package],
		workspace: ['#38bdf8', 'rgba(56, 189, 248, 0.18)', Codicon.rootFolder]
	};
	const k = known[t];
	if (k) {
		return { color: k[0], bg: k[1], icon: k[2].id };
	}
	const c = colorForName(type || 'custom');
	const lower = (type || '').toLowerCase();
	let icon = Codicon.package;
	if (/url|web|link|site|http/.test(lower)) {
		icon = Codicon.globe;
	} else if (/data|table|db|sql/.test(lower)) {
		icon = Codicon.database;
	} else if (/jd|position|career|hire/.test(lower)) {
		icon = Codicon.briefcase;
	}
	return { color: c, bg: hexToRgba(c, 0.18), icon: icon.id };
}

function componentVarName(comp: Json): string {
	return typeof comp.outputVariableName === 'string' && comp.outputVariableName ? comp.outputVariableName : generateSmartPythonVarName(String(comp.label || comp.id || ''), String(comp.type || ''));
}

/** The capsule text of a component step (the Workflow Editor's _formatNodeComponentSummary, short form). */
export function componentSummary(comp: Json): string {
	const type = String(comp.type || '');
	const title = String(comp.label || '').trim() || type;
	const v = type !== 'parameters' && type !== 'output' && type !== 'display' ? componentVarName(comp) : '';
	switch (type) {
		case 'parameters': {
			const params = Array.isArray(comp.parameters) ? comp.parameters as Json[] : [];
			if (!params.length) { return 'Inputs: (click to add parameters)'; }
			return `Inputs (${params.length}): ${params.map(p => (p.defaultValue !== undefined && p.defaultValue !== null && String(p.defaultValue).trim() !== '') ? `${p.name}=${p.defaultValue}` : `${p.name} (required)`).join(', ')}`;
		}
		case 'output': {
			const specs = (Array.isArray(comp.outputSpecs) ? comp.outputSpecs as Json[] : []).filter(s => s && s.enabled !== false);
			if (!specs.length) { return 'Output: (click to configure outputs)'; }
			return `Output (${specs.length}): ${specs.map(s => { const k = String(s.name || s.label || s.varName || s.fieldKey || ''); const val = String(s.sourceExpression || s.value || ''); return val ? `${k}=${val}` : k; }).join(', ')}`;
		}
		case 'prompt': return `${v} = ${title} (AI Prompt)`;
		case 'table': return `${v} = ${String(comp.tableDbTableName || comp.tableName || comp.label || '').trim() || 'Data Table'} (Data Table)`;
		case 'browser': return `${v} = ${title} (Browser)`;
		case 'tts': return `${v} = ${title} (O2 TTS)`;
		case 'media_player': return `${v} = ${comp.mediaFileName || title} (MP3 / MP4 Player)`;
		case 'voice_note': { const n = Array.isArray(comp.voiceClips) ? comp.voiceClips.length : 0; return `${v} = ${title} (${n} Voice Clip${n === 1 ? '' : 's'})`; }
		case 'sub_workflow': return `${v} = ${comp.subWorkflowName || title} (Sub-Workflow)`;
		case 'ssh': return `${v} = ${comp.sshHost ? `${comp.sshUser ? `${comp.sshUser}@` : ''}${comp.sshHost}` : title} (SSH Terminal)`;
		case 'http_request': return `${v} = [${comp.httpMethod || 'GET'}] ${comp.httpUrl || title} (HTTP Request)`;
		case 'git': return `${v} = ${title} (git ${comp.gitCommand || 'status'})`;
		case 'shell': return `${v} = ${title} (${comp.shellType || 'shell'} script)`;
		case 'python': return `${v} = ${title} (Python Script)`;
		case 'display': return `DISPLAY(${title})`;
		case 'create_tickets': return `${v} = CREATE_TICKETS(ticket_type=${JSON.stringify(String(comp.wfTicketType || ''))})`;
		case 'run_tickets': return `${v} = RUN_TICKETS(ticket=${JSON.stringify(String(comp.wfTicketTarget || ''))})`;
		case 'get_outputs': return `${v} = GET_OUTPUTS(ticket=${JSON.stringify(String(comp.wfTicketTarget || ''))})`;
		case 'get_ticket': return `${v} = GET_TICKET(${JSON.stringify(String(comp.wfTicketTarget || ''))})`;
		case 'get_tickets': return `${v} = GET_TICKETS()`;
		default: return v ? `${v} = ${title} (${type})` : `${title} (${type})`;
	}
}

const TICKET_ID = /^[A-Za-z][A-Za-z0-9]*-\d{4,}$/;

/** What the website draws for one capsule of a node. */
export interface IWebWfCapsule {
	readonly kind: 'ticket' | 'component' | 'python' | 'variable';
	readonly icon: string;
	readonly text: string;
	/** a ticket capsule's parameters, drawn after its name */
	readonly param?: string;
	readonly color: string;
	readonly bg?: string;
	readonly border?: string;
	readonly text_color?: string;
	readonly component_type?: string;
	readonly ticket_type?: string;
	readonly failed?: boolean;
	readonly disabled?: boolean;
}

export interface IWebWfRunState {
	readonly status: string;
	readonly started_at?: number;
	readonly completed_at?: number;
	readonly duration_ms?: number;
	readonly output?: string;
	readonly error?: string;
	readonly failed_step?: string;
	readonly from_run?: number;
}

interface INodeStateInput {
	status?: string;
	startedAt?: number;
	completedAt?: number;
	durationMs?: number;
	output?: unknown;
	error?: string;
	failedStepIndex?: number;
	failedStepId?: string;
	failedStepError?: string;
	failedStage?: string;
	carriedOverFromRunId?: string;
	carriedOverFromRunNumber?: number;
}

/** The current / last run of the workflow (the canvas shows its node and link states). */
export interface IWorkflowRunInput {
	readonly runNumber?: number;
	readonly status?: string;
	readonly startedAt?: number;
	readonly completedAt?: number;
	readonly nodeStates?: Record<string, INodeStateInput | undefined>;
	readonly linkStates?: Record<string, { status?: string } | undefined>;
}

const LIVE_RUN = new Set(['running', 'waiting_human', 'paused']);
const VALID_MARKER_COLORS = new Set(['ffffff', '0d9488', '38bdf8', '7c3aed', 'facc15', 'f43f5e']);
const OUTPUT_MAX = 2000;
const SETTING_MAX = 300;
const SETTINGS_MAX = 14;
/** component keys that are bulky, internal or only meaningful on the computer */
const SKIP_SETTING = /^(id|type|required|voiceClips|audio.*|.*Uri|.*Path|.*Base64|.*Blob|capsuleWidth|outputVariableManual)$/;

function cut(text: string, max: number): string {
	return text.length > max ? `${text.slice(0, max)}…` : text;
}

function valueText(v: unknown): string {
	if (v === undefined) { return ''; }
	if (typeof v === 'string') { return v; }
	try {
		return JSON.stringify(v, null, 1) ?? String(v);
	} catch {
		return String(v);
	}
}

function stepSettings(step: IWebWfStep, mask: (t: string) => string): { name: string; value: string }[] {
	const out: { name: string; value: string }[] = [];
	if (step.component) {
		const masked = maskCardValueObjectForAi(step.component as Json) as Json;
		for (const [k, v] of Object.entries(masked)) {
			if (out.length >= SETTINGS_MAX || SKIP_SETTING.test(k) || v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length)) {
				continue;
			}
			if (typeof v === 'object' && !Array.isArray(v) && !Object.keys(v as object).length) {
				continue;
			}
			out.push({ name: k, value: cut(mask(valueText(v)), SETTING_MAX) });
		}
	} else if (step.type === 'run_ticket') {
		out.push({ name: 'ticket', value: mask(String(step.ticketName || '')) });
		if (step.ticketType) { out.push({ name: 'ticketType', value: step.ticketType }); }
		if (step.parameters) { out.push({ name: 'parameters', value: cut(mask(step.parameters), SETTING_MAX) }); }
	} else {
		if (step.expression) { out.push({ name: 'expression', value: cut(mask(step.expression), SETTING_MAX * 3) }); }
		if (step.targetVariable) { out.push({ name: 'targetVariable', value: mask(step.targetVariable) }); }
	}
	return out;
}

const STEP_KIND_LABEL: Record<string, string> = { ticket: 'Run Ticket', python: 'Python Step', variable: 'Variable', component: 'Component' };

/**
 * The canvas for the website: nodes (box, capsules, run state, read-only details) and connection lines (path, marker,
 * colour, condition label), in the same canvas coordinates the desktop uses. `mask` hides secrets in all free text;
 * `run` is the workflow's current or last run (the one the canvas shows).
 */
export function workflowForWeb(data: IWebWfData, run: IWorkflowRunInput | undefined, mask: (text: string) => string): Json {
	const live = !!run && LIVE_RUN.has(String(run.status || ''));
	const byId = new Map(data.nodes.map(n => [n.id, n]));
	const knownVars = new Set<string>();
	for (const n of data.nodes) {
		for (const v of n.outputVariables ?? []) {
			if (v?.name) { knownVars.add(String(v.name).replace(/^@/, '')); }
		}
		for (const s of n.pipeline ?? []) {
			if (s.component && s.component.type !== 'parameters' && s.component.type !== 'output' && s.component.type !== 'display') {
				knownVars.add(componentVarName(s.component));
			}
			if (s.targetVariable) { knownVars.add(s.targetVariable.replace(/^@/, '')); }
		}
		for (const imp of n.imports ?? []) {
			if (imp?.name) { knownVars.add(String(imp.name).replace(/[^a-zA-Z0-9_]/g, '_')); }
		}
	}

	const nodes = data.nodes.map(node => {
		const st = run?.nodeStates?.[node.id];
		let status: string | undefined;
		if (st?.status === 'running') {
			status = live ? 'running' : undefined;
		} else if (st?.status === 'waiting_human') {
			status = live ? 'waiting_human' : undefined;
		} else if (st?.status === 'success' || st?.status === 'failed') {
			status = st.status;
		}
		const visible = (node.pipeline ?? []).map((step, index) => ({ step, index })).filter(({ step }) => !(step.component?.type === 'voice_note' && !step.component.voiceRunInFlow));
		const capsules: IWebWfCapsule[] = [];
		const components: Json[] = [];
		const openTickets: { ticket_id: string; label: string; kind: string }[] = [];
		visible.forEach(({ step }, visibleIdx) => {
			const failed = st?.status === 'failed' && (st.failedStepIndex !== undefined ? st.failedStepIndex === visibleIdx + 1 : !!(st.failedStepId && st.failedStepId === step.id));
			let cap: IWebWfCapsule | undefined;
			if (step.type === 'run_ticket' && step.ticketName) {
				const s = entityBadgeStyle(step.ticketType);
				cap = { kind: 'ticket', icon: s.icon, text: mask(step.ticketName), param: step.parameters?.trim() ? mask(step.parameters.trim()) : undefined, color: s.color, bg: s.bg, border: `1px solid ${s.color}44`, ticket_type: step.ticketType };
				if (TICKET_ID.test(step.ticketName)) {
					openTickets.push({ ticket_id: step.ticketName, label: `Open ticket ${step.ticketName}`, kind: 'ticket' });
				}
			} else if (step.type === 'call_function' || step.type === 'set_variable' || step.type === 'component' || step.component || step.expression) {
				const comp = step.component;
				const theme = comp ? CAPSULE_THEMES[String(comp.type)] : undefined;
				let text: string;
				if (comp) {
					text = componentSummary(comp);
				} else {
					const cleanVar = step.targetVariable?.replace(/^@/, '');
					text = step.expression || (cleanVar && step.functionName && step.functionName !== 'PYTHON' ? `${cleanVar} = ${step.functionName}()` : 'Python Step');
					if (step.type === 'set_variable' && cleanVar && !/^[a-zA-Z_][a-zA-Z0-9_]*\s*(?::\s*[^=]+)?(?:\+|-|\*|\/)?=(?!=)/.test(text.trim())) {
						text = `${cleanVar} = ${text.trim()}`;
					}
				}
				text = text.replace(/(^|[^a-zA-Z0-9_])@([a-zA-Z_][a-zA-Z0-9_]*)/g, '$1$2');
				const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
				let shown = lines[0] || text;
				if (lines.length > 1) { shown = `${shown} (+${lines.length - 1} lines)`; }
				shown = cut(shown, 240);
				const builtin = /\b(RUN_TICKETS|CREATE_TICKETS|GET_TICKET|GET_TICKETS|GET_OUTPUTS|DISPLAY|PRINT|GET_PRIMITIVES_CATALOG)\s*\(/.test(text);
				const control = /^(?:for|while|if|elif|else|def|async\s+def|class|try|with|return|raise|import|from)\b/.test(text.trim());
				const isVar = !comp && !builtin && !control && (step.type === 'set_variable' || /^[a-zA-Z_][a-zA-Z0-9_]*(?:\s*,\s*[a-zA-Z_][a-zA-Z0-9_]*)*\s*(?::\s*[^=]+)?(?:\+|-|\*|\/)?=(?!=)/.test(text.trim()));
				cap = theme
					? { kind: 'component', icon: theme.icon.id, text: mask(shown), color: theme.color, bg: theme.bg, border: theme.border, text_color: theme.textColor, component_type: String(comp!.type) }
					: comp
						? { kind: 'component', icon: Codicon.python.id, text: mask(shown), color: '#c084fc', component_type: String(comp.type) }
						: isVar
							? { kind: 'variable', icon: Codicon.python.id, text: mask(shown), color: '#38bdf8', bg: 'rgba(14, 165, 233, 0.14)', border: 'rgba(56, 189, 248, 0.45)', text_color: '#bae6fd' }
							: { kind: 'python', icon: Codicon.python.id, text: mask(shown), color: '#c084fc' };
				if (comp?.type === 'sub_workflow') {
					const swId = String(comp.subWorkflowId || '');
					if (TICKET_ID.test(swId)) {
						openTickets.push({ ticket_id: swId, label: `Open sub-workflow ${swId}`, kind: 'sub_workflow' });
					}
				}
			}
			if (cap) {
				capsules.push({ ...cap, ...(failed ? { failed: true } : {}), ...(step.disabled ? { disabled: true } : {}) });
				components.push({
					kind: cap.kind,
					kind_label: comp_label(cap, step),
					title: mask(String(step.component?.label || step.label || step.ticketName || cap.text)),
					icon: cap.icon,
					color: cap.color,
					...(step.disabled ? { disabled: true } : {}),
					...(failed ? { failed: true } : {}),
					settings: stepSettings(step, mask)
				});
			}
		});
		if (!visible.length) {
			for (const imp of node.imports ?? []) {
				if (!imp?.name) { continue; }
				const s = entityBadgeStyle(imp.type);
				capsules.push({ kind: 'ticket', icon: s.icon, text: mask(imp.name), param: imp.parameters?.trim() ? mask(imp.parameters.trim()) : undefined, color: s.color, bg: s.bg, border: `1px solid ${s.color}44`, ticket_type: imp.type });
				if (TICKET_ID.test(imp.name)) {
					openTickets.push({ ticket_id: imp.name, label: `Open ticket ${imp.name}`, kind: 'ticket' });
				}
			}
		}
		const runState: IWebWfRunState | undefined = st && st.status && st.status !== 'pending' ? {
			status: status ?? (st.status === 'running' || st.status === 'waiting_human' ? 'interrupted' : st.status),
			started_at: st.startedAt,
			completed_at: st.completedAt,
			duration_ms: st.durationMs,
			output: st.output !== undefined ? cut(mask(valueText(st.output)), OUTPUT_MAX) : undefined,
			error: st.error ? cut(mask(st.error), OUTPUT_MAX) : undefined,
			failed_step: st.failedStepIndex !== undefined ? `Step #${st.failedStepIndex + 1}` : st.failedStage ? mask(st.failedStage) : undefined,
			from_run: st.carriedOverFromRunId ? (st.carriedOverFromRunNumber ?? 0) : undefined
		} : undefined;
		const failedBadge = status === 'failed' ? (st?.error && /condition/i.test(st.error) ? '[!] Condition Error [View Log]' : `[X] Failed${st?.failedStepIndex !== undefined ? ` (Step #${st.failedStepIndex + 1})` : st?.failedStage ? ` (${mask(st.failedStage)})` : ''} [View Log]`) : undefined;
		const label = node.label.length > 80 || node.label.startsWith('#') || node.label.startsWith('+ content') || node.label.includes('URL: https://') ? `${node.label.substring(0, 77)}...` : node.label;
		return clean({
			id: node.id,
			label: mask(label),
			full_label: mask(node.label),
			// CI-144: the step's description under the title (aligned like the desktop: the node's text alignment)
			description: node.description ? mask(node.description) : undefined,
			description_align: node.description ? (node.textAlign || 'center') : undefined,
			type: node.type,
			x: node.x, y: node.y, width: node.width, height: node.height,
			group_id: node.groupId,
			color: node.color,
			fill: node.type === 'diamond' ? (node.color ? hexToRgba(node.color, 0.12) : 'rgba(13, 148, 136, 0.12)') : node.color ? hexToRgba(node.color, 0.12) : undefined,
			stroke: node.type === 'diamond' ? (node.color || '#0d9488') : undefined,
			text_color: node.textColor,
			title_align: node.titleTextAlign || 'center',
			vertical_align: node.verticalAlign || (visible.length ? 'top' : 'center'),
			bold: node.isBold || undefined,
			italic: node.isItalic || undefined,
			text_decoration: [node.isUnderline ? 'underline' : '', node.isStrikethrough ? 'line-through' : ''].filter(Boolean).join(' ') || undefined,
			step_count: visible.length,
			capsules,
			status,
			carried_over_from_run: st?.carriedOverFromRunId && st.status !== 'running' ? (st.carriedOverFromRunNumber ?? 0) : undefined,
			failed_badge: failedBadge,
			failed_title: status === 'failed' ? (st?.error ? mask(st.error) : 'Click to view execution error log') : undefined,
			is_start: node.type === 'circle' && /^start$/i.test(node.label.trim()) || node.id === 'start' || undefined,
			is_end: node.type === 'circle' && /^end$/i.test(node.label.trim()) || node.id === 'end' || undefined,
			details: {
				kind_label: node.type === 'circle' ? 'Start / End (circle)' : node.type === 'diamond' ? 'Decision (diamond)' : node.type === 'rect' ? 'Step (rectangle)' : 'Step (rounded box)',
				components,
				run: runState
			},
			open_tickets: openTickets.length ? openTickets : undefined
		});
	});

	const edges = data.links.map(link => {
		const a = byId.get(link.from);
		const b = byId.get(link.to);
		if (!a || !b) { return undefined; }
		const closest = closestPorts(a, b);
		const fromPort = link.fromPort || closest.fromPort;
		const toPort = link.toPort || closest.toPort;
		const s = portCoords(a, fromPort);
		const e = portCoords(b, toPort);
		let x1 = s.x, y1 = s.y, x2 = e.x, y2 = e.y;
		if (((fromPort === 'right' && toPort === 'left') || (fromPort === 'left' && toPort === 'right')) && Math.abs(y1 - y2) <= 12) { y2 = y1; }
		if (((fromPort === 'top' && toPort === 'bottom') || (fromPort === 'bottom' && toPort === 'top')) && Math.abs(x1 - x2) <= 12) { x2 = x1; }
		const endArrow = link.style === 'arrow-single' || link.style === 'arrow-double';
		if (link.style === 'arrow-double') {
			if (fromPort === 'right') { x1 += 8; } else if (fromPort === 'left') { x1 -= 8; } else if (fromPort === 'bottom') { y1 += 8; } else { y1 -= 8; }
		}
		if (endArrow) {
			if (toPort === 'left') { x2 -= 8; } else if (toPort === 'right') { x2 += 8; } else if (toPort === 'top') { y2 -= 8; } else { y2 += 8; }
		}
		const ls = run?.linkStates?.[link.id] || run?.linkStates?.[`${link.from}->${link.to}`];
		const lstatus = ls?.status === 'passed' || ls?.status === 'error' || ls?.status === 'rejected' ? ls.status : undefined;
		let hex = (link.color || '#0d9488').toLowerCase();
		if (lstatus === 'error') { hex = '#ef4444'; } else if (lstatus === 'passed') { hex = '#10b981'; }
		let marker = VALID_MARKER_COLORS.has(hex.replace('#', '')) ? `arrow-${hex.replace('#', '')}` : 'arrow';
		if (lstatus === 'error') { marker = 'arrow-f43f5e'; } else if (lstatus === 'passed') { marker = 'arrow-0d9488'; }
		const mode = link.routing || data.routingMode || 'orthogonal';
		const d = linkPathData(x1, y1, fromPort, x2, y2, toPort, mode, link.waypoints);
		let label: Json | undefined;
		if (link.label) {
			const pt = linkPointAt(s.x, s.y, fromPort, e.x, e.y, toPort, mode, typeof link.labelPosition === 'number' ? link.labelPosition : 0.5, link.waypoints);
			const dist = Math.hypot(e.x - s.x, e.y - s.y);
			const text = mask(link.label);
			label = clean({
				text,
				x: pt.x, y: pt.y,
				max_width: typeof link.labelWidth === 'number' ? undefined : Math.max(220, Math.min(360, Math.round(dist * 0.9))),
				width: link.labelWidth,
				height: link.labelHeight,
				parts: labelParts(text, knownVars)
			});
		}
		return clean({
			id: link.id,
			from: link.from,
			to: link.to,
			d,
			stroke: hex,
			stroke_width: lstatus === 'error' ? '2.5px' : lstatus === 'passed' ? '2px' : undefined,
			dashed: link.style === 'dashed' || undefined,
			marker_start: link.style === 'arrow-double' ? marker : undefined,
			marker_end: link.style === 'arrow-none' ? undefined : marker,
			status: lstatus,
			label
		});
	}).filter(Boolean);

	let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
	for (const n of data.nodes) {
		minX = Math.min(minX, n.x); minY = Math.min(minY, n.y);
		maxX = Math.max(maxX, n.x + n.width); maxY = Math.max(maxY, n.y + n.height);
	}
	return {
		routing_mode: data.routingMode,
		nodes,
		edges,
		bounds: data.nodes.length ? { min_x: minX, min_y: minY, max_x: maxX, max_y: maxY } : null,
		run: run ? clean({ run_number: run.runNumber, status: run.status, live, started_at: run.startedAt, completed_at: run.completedAt }) : null
	};
}

function comp_label(cap: IWebWfCapsule, step: IWebWfStep): string {
	if (cap.kind === 'component' && step.component?.type) {
		return String(step.component.type) === 'sub_workflow' ? 'Sub-Workflow' : `Component: ${String(step.component.type)}`;
	}
	return STEP_KIND_LABEL[cap.kind] || cap.kind;
}

/** A condition label as the canvas draws it: text with chips for `@var` and known variables. */
export function labelParts(label: string, knownVars: ReadonlySet<string>): ({ text: string } | { var: string; undefined?: true })[] {
	const out: ({ text: string } | { var: string; undefined?: true })[] = [];
	for (const tok of label.split(/(\s+|==|!=|<=|>=|<|>)/)) {
		if (!tok) { continue; }
		const hasAt = tok.startsWith('@');
		const name = hasAt ? tok.slice(1) : knownVars.has(tok) ? tok : undefined;
		if (name && (hasAt || knownVars.has(name))) {
			out.push(knownVars.has(name) ? { var: name } : { var: name, undefined: true });
		} else {
			const lastText = (out[out.length - 1] as { text?: string } | undefined)?.text;
			if (typeof lastText === 'string') {
				out[out.length - 1] = { text: lastText + tok };
			} else {
				out.push({ text: tok });
			}
		}
	}
	return out;
}

function clean<T extends Json>(o: T): T {
	for (const k of Object.keys(o)) {
		if (o[k] === undefined) {
			delete o[k];
		}
	}
	return o;
}

const LOCAL_PATH = /(?:file:\/\/)?(?:\/(?:Users|home|private|var|tmp|Volumes|opt|root)\/|[A-Za-z]:\\(?:Users|Documents and Settings)\\)[^\s"'`,;)\]}]*/g;

/**
 * Text for the website without local paths: the workspace folder (as a path or a file link) becomes `.`, any other
 * absolute path on the computer becomes `<local path>`.
 */
export function stripLocalPaths(text: string, roots: readonly string[]): string {
	if (!text) {
		return text;
	}
	let out = text;
	for (const r of roots.filter(Boolean).sort((a, b) => b.length - a.length)) {
		out = out.split(r).join('.');
	}
	return out.replace(LOCAL_PATH, '<local path>');
}
