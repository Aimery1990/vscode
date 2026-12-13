/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * UI-119 (ANYAG-0636): connection lines of the workflow canvas go around nodes.
 *
 * `routeLinks(nodes, links, options)` works out, for every orthogonal link whose usual line (`orthogonalWaypoints`)
 * would pass through a node, an orthogonal line that keeps a small margin from every node box, with few bends and
 * (when there is a choice) few crossings with other lines. Shared by the Workflow Editor, the AI canvas tools (label
 * places) and AnyAgent Web's read-only canvas, so all three draw the same line.
 *
 * - A line that touches no node keeps its usual shape (nothing changes).
 * - A line a person shaped by dragging its segments (`waypoints`, two points or more) is kept as it is.
 * - Curved links are not routed.
 * - The result is only drawn: the links are never changed (opening a canvas never rewrites it).
 *
 * The route is a shortest path (A*) on a sparse grid made of the lines just outside the nearby node boxes, the
 * line's two ports and a few outer lanes; the cost is length + a penalty per bend + a penalty per crossing with (and
 * per pixel run along) the other lines. Results are kept in an optional `LinkRouteCache`, keyed by everything the
 * route depends on, so while a node is dragged only the lines near it are worked out again.
 */

import { closestPorts, IWfBox, orthogonalWaypoints, portCoords, WfPort } from './workflowLinkLabels.js';

type Pt = { x: number; y: number };

export interface IRouteLink {
	readonly id: string;
	readonly from: string;
	readonly to: string;
	readonly fromPort?: WfPort;
	readonly toPort?: WfPort;
	readonly routing?: 'orthogonal' | 'curved';
	readonly waypoints?: readonly Pt[];
	/** 'arrow-single' (the default) / 'arrow-double': the line stops 8px before the port an arrow points at (as drawn). */
	readonly style?: string;
}

export interface IRouteLinksOptions {
	/** The routing of a link (its own, else the canvas's). Only orthogonal links are routed. */
	readonly routing?: (link: IRouteLink) => 'orthogonal' | 'curved';
	/** Routes kept from the last call (pass the same object on every redraw of a canvas). */
	readonly cache?: LinkRouteCache;
}

/** Space (px) kept between a routed line and a node box. */
export const ROUTE_MARGIN = 12;
/** Length of the straight piece a routed line leaves / enters a port with (the usual line's 20px). */
const STUB = 20;
const BEND = 40;
const CROSS = 30;
const OVERLAP_BASE = 20;
const OVERLAP_PER_PX = 2;
const LANE = 10;
const REGION_PAD = 80;
const TOUCH = 2;
const ARROW_GAP = 8;

/** True when a person shaped this line (dragged its segments): it is drawn through these points and never routed. */
export function hasManualWaypoints(link: { readonly waypoints?: readonly unknown[] }): boolean {
	return Array.isArray(link.waypoints) && link.waypoints.length >= 2;
}

/** The points a link is drawn through: a person's own, else the routed ones (undefined: the usual line). */
export function effectiveWaypoints<T extends Pt>(link: { readonly id: string; readonly waypoints?: readonly T[] }, routes: ReadonlyMap<string, readonly Pt[]> | undefined): readonly Pt[] | undefined {
	if (hasManualWaypoints(link)) {
		return link.waypoints;
	}
	return routes?.get(link.id);
}

/** Routes worked out before, by link id, with the key of everything each depended on. */
export class LinkRouteCache {
	readonly entries = new Map<string, { key: string; route: readonly Pt[] | undefined }>();
}

type Box = { l: number; t: number; r: number; b: number };
type Seg = { a: Pt; b: Pt };

function box(n: IWfBox): Box {
	return { l: n.x, t: n.y, r: n.x + n.width, b: n.y + n.height };
}

/** True when the segment a-b passes through the inside of the box (shrunk by `eps`). */
export function segmentHitsBox(a: Pt, b: Pt, bx: { l: number; t: number; r: number; b: number }, eps = 1): boolean {
	const l = bx.l + eps, t = bx.t + eps, r = bx.r - eps, bo = bx.b - eps;
	if (r <= l || bo <= t) {
		return false;
	}
	// Liang-Barsky clipping against the open box
	let t0 = 0, t1 = 1;
	const dx = b.x - a.x, dy = b.y - a.y;
	const clip = (p: number, q: number): boolean => {
		if (p === 0) {
			return q > 0;
		}
		const u = q / p;
		if (p < 0) {
			if (u > t1) { return false; }
			if (u > t0) { t0 = u; }
		} else {
			if (u < t0) { return false; }
			if (u < t1) { t1 = u; }
		}
		return true;
	};
	if (!clip(-dx, a.x - l) || !clip(dx, r - a.x) || !clip(-dy, a.y - t) || !clip(dy, bo - a.y)) {
		return false;
	}
	return t1 - t0 > 1e-9;
}

/**
 * The nodes the line passes through. A line closer than `TOUCH` px to a node counts as passing through it (it would be
 * drawn on its border); the line's own two nodes (`own`) only count when it goes inside them.
 */
function pathHitsAny(pts: readonly Pt[], boxes: readonly Box[], own?: readonly number[]): number[] {
	const hits: number[] = [];
	for (let k = 0; k < boxes.length; k++) {
		const eps = own?.includes(k) ? 1 : -TOUCH;
		for (let i = 0; i < pts.length - 1; i++) {
			if (segmentHitsBox(pts[i], pts[i + 1], boxes[k], eps)) {
				hits.push(k);
				break;
			}
		}
	}
	return hits;
}

const DIRS: readonly Pt[] = [{ x: 1, y: 0 }, { x: 0, y: 1 }, { x: -1, y: 0 }, { x: 0, y: -1 }];
function portDir(p: WfPort): number {
	return p === 'right' ? 0 : p === 'bottom' ? 1 : p === 'left' ? 2 : 3;
}

function uniqSorted(vals: number[]): number[] {
	vals.sort((a, b) => a - b);
	const out: number[] = [];
	for (const v of vals) {
		if (!out.length || v - out[out.length - 1] > 0.5) {
			out.push(v);
		}
	}
	return out;
}

function indexOf(arr: readonly number[], v: number): number {
	let lo = 0, hi = arr.length - 1;
	while (lo <= hi) {
		const mid = (lo + hi) >> 1;
		if (Math.abs(arr[mid] - v) <= 0.5) {
			return mid;
		}
		if (arr[mid] < v) { lo = mid + 1; } else { hi = mid - 1; }
	}
	return -1;
}

/** Index of the last value <= v (with 0.5 tolerance), -1 when v is below all. */
function floorIndex(arr: readonly number[], v: number): number {
	let lo = 0, hi = arr.length - 1, res = -1;
	while (lo <= hi) {
		const mid = (lo + hi) >> 1;
		if (arr[mid] <= v + 0.5) { res = mid; lo = mid + 1; } else { hi = mid - 1; }
	}
	return res;
}

/** Binary min-heap of (f, state). */
class Heap {
	private f: number[] = [];
	private s: number[] = [];
	get size(): number { return this.f.length; }
	topF(): number { return this.f[0]; }
	push(f: number, s: number): void {
		const F = this.f, S = this.s;
		let i = F.length;
		F.push(f); S.push(s);
		while (i > 0) {
			const p = (i - 1) >> 1;
			if (F[p] < f || (F[p] === f && S[p] <= s)) { break; }
			F[i] = F[p]; S[i] = S[p];
			i = p;
		}
		F[i] = f; S[i] = s;
	}
	pop(): number {
		const F = this.f, S = this.s;
		const top = S[0];
		const lf = F.pop()!, ls = S.pop()!;
		const n = F.length;
		if (n > 0) {
			let i = 0;
			while (true) {
				let c = 2 * i + 1;
				if (c >= n) { break; }
				if (c + 1 < n && (F[c + 1] < F[c] || (F[c + 1] === F[c] && S[c + 1] < S[c]))) { c++; }
				if (F[c] > lf || (F[c] === lf && S[c] >= ls)) { break; }
				F[i] = F[c]; S[i] = S[c];
				i = c;
			}
			F[i] = lf; S[i] = ls;
		}
		return top;
	}
}

/**
 * The shortest orthogonal line from `s` (leaving through `sp`) to `e` (entering through `ep`) that keeps out of the
 * obstacles; undefined when there is none. Returns all points of the line, s and e included.
 */
function searchRoute(s: Pt, sp: WfPort, e: Pt, ep: WfPort, obstacles: readonly Box[], others: readonly Seg[], extra: { xs: number[]; ys: number[] }): Pt[] | undefined {
	const sd = portDir(sp), ed = portDir(ep);
	const S: Pt = { x: s.x + DIRS[sd].x * STUB, y: s.y + DIRS[sd].y * STUB };
	const E: Pt = { x: e.x + DIRS[ed].x * STUB, y: e.y + DIRS[ed].y * STUB };
	const xs = uniqSorted([S.x, E.x, ...extra.xs, ...obstacles.flatMap(o => [o.l, o.r])]);
	const ys = uniqSorted([S.y, E.y, ...extra.ys, ...obstacles.flatMap(o => [o.t, o.b])]);
	const n = xs.length, m = ys.length;
	const N = n * m;
	const blockedP = new Uint8Array(N);
	const blockedH = new Uint8Array(N); // edge (i,j)-(i+1,j)
	const blockedV = new Uint8Array(N); // edge (i,j)-(i,j+1)
	for (const o of obstacles) {
		const ia = indexOf(xs, o.l), ib = indexOf(xs, o.r), ja = indexOf(ys, o.t), jb = indexOf(ys, o.b);
		for (let i = ia; i <= ib; i++) {
			for (let j = ja; j <= jb; j++) {
				const inI = i > ia && i < ib, inJ = j > ja && j < jb;
				if (inI && inJ) { blockedP[i * m + j] = 1; }
				if (inJ && i < ib) { blockedH[i * m + j] = 1; }
				if (inI && j < jb) { blockedV[i * m + j] = 1; }
			}
		}
	}
	const si = indexOf(xs, S.x), sj = indexOf(ys, S.y), ei = indexOf(xs, E.x), ej = indexOf(ys, E.y);
	if (blockedP[si * m + sj] || blockedP[ei * m + ej]) {
		return undefined;
	}
	// extra cost of each grid edge: crossing / running along the other lines
	const costH = new Float32Array(N);
	const costV = new Float32Array(N);
	for (const { a, b } of others) {
		if (Math.abs(a.y - b.y) < 0.5) {
			const y0 = a.y, xa = Math.min(a.x, b.x), xb = Math.max(a.x, b.x);
			const j = floorIndex(ys, y0);
			if (j < 0 || j >= m) { continue; }
			const onLine = Math.abs(ys[j] - y0) <= 0.5;
			let i = Math.max(0, floorIndex(xs, xa));
			for (; i < n && xs[i] < xb + 0.5; i++) {
				if (xs[i] > xa + 0.5 && xs[i] < xb - 0.5 && j < m - 1) {
					costV[i * m + j] += CROSS;
				}
				if (onLine && i < n - 1) {
					const ov = Math.min(xb, xs[i + 1]) - Math.max(xa, xs[i]);
					if (ov > 1) { costH[i * m + j] += OVERLAP_BASE + OVERLAP_PER_PX * ov; }
				}
			}
		} else if (Math.abs(a.x - b.x) < 0.5) {
			const x0 = a.x, ya = Math.min(a.y, b.y), yb = Math.max(a.y, b.y);
			const i = floorIndex(xs, x0);
			if (i < 0 || i >= n) { continue; }
			const onLine = Math.abs(xs[i] - x0) <= 0.5;
			let j = Math.max(0, floorIndex(ys, ya));
			for (; j < m && ys[j] < yb + 0.5; j++) {
				if (ys[j] > ya + 0.5 && ys[j] < yb - 0.5 && i < n - 1) {
					costH[i * m + j] += CROSS;
				}
				if (onLine && j < m - 1) {
					const ov = Math.min(yb, ys[j + 1]) - Math.max(ya, ys[j]);
					if (ov > 1) { costV[i * m + j] += OVERLAP_BASE + OVERLAP_PER_PX * ov; }
				}
			}
		}
	}

	const goalIn = (ed + 2) % 4; // direction of the last piece (into the port)
	const g = new Float64Array(N * 4).fill(Infinity);
	const parent = new Int32Array(N * 4).fill(-1);
	const heap = new Heap();
	const h = (i: number, j: number) => Math.abs(xs[i] - E.x) + Math.abs(ys[j] - E.y);
	const start = (si * m + sj) * 4 + sd;
	g[start] = 0;
	heap.push(h(si, sj), start);
	let best = Infinity, bestState = -1;
	while (heap.size) {
		if (heap.topF() >= best) { break; }
		const st = heap.pop();
		const d = st & 3, p = st >> 2;
		const i = Math.floor(p / m), j = p - i * m;
		const gs = g[st];
		if (i === ei && j === ej && d !== ed) {
			const total = gs + (d === goalIn ? 0 : BEND);
			if (total < best) { best = total; bestState = st; }
			continue;
		}
		for (let nd = 0; nd < 4; nd++) {
			if (nd === (d + 2) % 4) { continue; }
			let ni = i, nj = j, len: number, extraCost: number;
			if (nd === 0) {
				if (i + 1 >= n || blockedH[p]) { continue; }
				ni = i + 1; len = xs[ni] - xs[i]; extraCost = costH[p];
			} else if (nd === 2) {
				if (i - 1 < 0 || blockedH[(i - 1) * m + j]) { continue; }
				ni = i - 1; len = xs[i] - xs[ni]; extraCost = costH[ni * m + j];
			} else if (nd === 1) {
				if (j + 1 >= m || blockedV[p]) { continue; }
				nj = j + 1; len = ys[nj] - ys[j]; extraCost = costV[p];
			} else {
				if (j - 1 < 0 || blockedV[i * m + j - 1]) { continue; }
				nj = j - 1; len = ys[j] - ys[nj]; extraCost = costV[i * m + nj];
			}
			const np = ni * m + nj;
			if (blockedP[np]) { continue; }
			const ns = np * 4 + nd;
			const ng = gs + len + extraCost + (nd === d ? 0 : BEND);
			if (ng < g[ns]) {
				g[ns] = ng;
				parent[ns] = st;
				heap.push(ng + h(ni, nj), ns);
			}
		}
	}
	if (bestState < 0) {
		return undefined;
	}
	const rev: Pt[] = [];
	for (let st = bestState; st >= 0; st = parent[st]) {
		const p = st >> 2;
		const i = Math.floor(p / m), j = p - i * m;
		rev.push({ x: xs[i], y: ys[j] });
	}
	const raw = [s, ...rev.reverse(), e];
	return simplify(raw);
}

/** Drops repeated points and the middle point of three on one straight line. */
function simplify(pts: readonly Pt[]): Pt[] {
	const out: Pt[] = [];
	for (const p of pts) {
		if (out.length && Math.abs(out[out.length - 1].x - p.x) < 0.5 && Math.abs(out[out.length - 1].y - p.y) < 0.5) {
			continue;
		}
		if (out.length >= 2) {
			const a = out[out.length - 2], b = out[out.length - 1];
			if ((Math.abs(a.x - b.x) < 0.5 && Math.abs(b.x - p.x) < 0.5) || (Math.abs(a.y - b.y) < 0.5 && Math.abs(b.y - p.y) < 0.5)) {
				out[out.length - 1] = p;
				continue;
			}
		}
		out.push(p);
	}
	return out;
}

function boxesTouch(a: Box, b: Box): boolean {
	return a.l <= b.r && b.l <= a.r && a.t <= b.b && b.t <= a.b;
}

function segTouches(sg: Seg, b: Box): boolean {
	return Math.min(sg.a.x, sg.b.x) <= b.r && Math.max(sg.a.x, sg.b.x) >= b.l && Math.min(sg.a.y, sg.b.y) <= b.b && Math.max(sg.a.y, sg.b.y) >= b.t;
}

function inflate(b: Box, d: number): Box {
	return { l: b.l - d, t: b.t - d, r: b.r + d, b: b.b + d };
}

function strictlyInside(p: Pt, b: Box): boolean {
	return p.x > b.l + 0.5 && p.x < b.r - 0.5 && p.y > b.t + 0.5 && p.y < b.b - 0.5;
}

function r1(v: number): number {
	return Math.round(v * 10) / 10;
}

/**
 * The line of every orthogonal link that has to go around a node: link id → the points between its two ports, to be
 * drawn as the link's waypoints (`orthogonalWaypoints(..., route)`). Links missing from the result keep their usual
 * line (it is clear, a person shaped it, it is curved, or no way around was found).
 */
export function routeLinks(nodes: readonly (IWfBox & { readonly id: string })[], links: readonly IRouteLink[], options: IRouteLinksOptions = {}): Map<string, Pt[]> {
	const out = new Map<string, Pt[]>();
	const byId = new Map(nodes.map(n => [n.id, n]));
	const boxes = nodes.map(box);
	const index = new Map(nodes.map((nd, k) => [nd.id, k]));
	const cache = options.cache;
	const seen = new Set<string>();
	const fixed: Seg[] = [];
	const todo: { link: IRouteLink; s: Pt; sp: WfPort; e: Pt; ep: WfPort; own: number[] }[] = [];

	const pushSegs = (pts: readonly Pt[], into: Seg[]) => {
		for (let i = 0; i < pts.length - 1; i++) {
			into.push({ a: pts[i], b: pts[i + 1] });
		}
	};

	for (const link of links) {
		const a = byId.get(link.from);
		const b = byId.get(link.to);
		if (!a || !b) {
			continue;
		}
		const closest = closestPorts(a, b);
		const sp = link.fromPort || closest.fromPort;
		const ep = link.toPort || closest.toPort;
		const s = portCoords(a, sp);
		const e = portCoords(b, ep);
		const mode = options.routing ? options.routing(link) : (link.routing || 'orthogonal');
		if (mode !== 'orthogonal') {
			continue;
		}
		if (hasManualWaypoints(link)) {
			pushSegs(orthogonalWaypoints(s.x, s.y, sp, e.x, e.y, ep, link.waypoints), fixed);
			continue;
		}
		// the usual line, as the canvas draws it (alignment snap, then the gap before an arrow)
		let x1 = s.x, y1 = s.y, x2 = e.x, y2 = e.y;
		if (((sp === 'right' && ep === 'left') || (sp === 'left' && ep === 'right')) && Math.abs(y1 - y2) <= 12) { y2 = y1; }
		if (((sp === 'top' && ep === 'bottom') || (sp === 'bottom' && ep === 'top')) && Math.abs(x1 - x2) <= 12) { x2 = x1; }
		if (link.style === 'arrow-double') {
			x1 += DIRS[portDir(sp)].x * ARROW_GAP;
			y1 += DIRS[portDir(sp)].y * ARROW_GAP;
		}
		if (link.style === undefined || link.style === 'arrow-single' || link.style === 'arrow-double') {
			x2 += DIRS[portDir(ep)].x * ARROW_GAP;
			y2 += DIRS[portDir(ep)].y * ARROW_GAP;
		}
		const usual = orthogonalWaypoints(x1, y1, sp, x2, y2, ep);
		const own = [index.get(link.from)!, index.get(link.to)!];
		if (link.from === link.to || pathHitsAny(usual, boxes, own).length === 0) {
			pushSegs(usual, fixed);
			continue;
		}
		todo.push({ link, s, sp, e, ep, own });
	}

	const routedSegs: Seg[] = [];
	for (const { link, s, sp, e, ep, own } of todo) {
		seen.add(link.id);
		const region: Box = { l: Math.min(s.x, e.x) - REGION_PAD, t: Math.min(s.y, e.y) - REGION_PAD, r: Math.max(s.x, e.x) + REGION_PAD, b: Math.max(s.y, e.y) + REGION_PAD };
		let picked = boxes.map((_, k) => k).filter(k => boxesTouch(boxes[k], region));
		const sStub: Pt = { x: s.x + DIRS[portDir(sp)].x * STUB, y: s.y + DIRS[portDir(sp)].y * STUB };
		const eStub: Pt = { x: e.x + DIRS[portDir(ep)].x * STUB, y: e.y + DIRS[portDir(ep)].y * STUB };
		let route: Pt[] | undefined;
		for (let attempt = 0; attempt < 4; attempt++) {
			const obstacles: Box[] = [];
			for (const k of picked) {
				let ob = inflate(boxes[k], ROUTE_MARGIN);
				if (strictlyInside(sStub, ob) || strictlyInside(eStub, ob)) {
					ob = boxes[k];
				}
				obstacles.push(ob);
			}
			// the area the grid covers, with two outer lanes on each side
			let ext: Box = { l: Math.min(region.l, sStub.x, eStub.x), t: Math.min(region.t, sStub.y, eStub.y), r: Math.max(region.r, sStub.x, eStub.x), b: Math.max(region.b, sStub.y, eStub.y) };
			for (const o of obstacles) {
				ext = { l: Math.min(ext.l, o.l), t: Math.min(ext.t, o.t), r: Math.max(ext.r, o.r), b: Math.max(ext.b, o.b) };
			}
			const extra = {
				xs: [(sStub.x + eStub.x) / 2, ext.l - LANE, ext.l - 2 * LANE, ext.r + LANE, ext.r + 2 * LANE],
				ys: [(sStub.y + eStub.y) / 2, ext.t - LANE, ext.t - 2 * LANE, ext.b + LANE, ext.b + 2 * LANE]
			};
			const outer = inflate(ext, 3 * LANE);
			const others = [...fixed, ...routedSegs].filter(sg => segTouches(sg, outer));
			const key = attempt === 0 && cache ? [
				r1(s.x), r1(s.y), sp, r1(e.x), r1(e.y), ep, '|',
				...obstacles.map(o => `${r1(o.l)},${r1(o.t)},${r1(o.r)},${r1(o.b)}`), '|',
				...others.map(sg => `${r1(sg.a.x)},${r1(sg.a.y)},${r1(sg.b.x)},${r1(sg.b.y)}`)
			].join(' ') : undefined;
			if (key !== undefined) {
				const hitEntry = cache!.entries.get(link.id);
				// a kept route is used only when it is still clear of every node (a node outside the area may have moved in)
				if (hitEntry && hitEntry.key === key && (!hitEntry.route || pathHitsAny(hitEntry.route, boxes, own).length === 0)) {
					route = hitEntry.route ? hitEntry.route.map(p => ({ x: p.x, y: p.y })) : undefined;
					break;
				}
			}
			const found = searchRoute(s, sp, e, ep, obstacles, others, extra);
			const hits = found ? pathHitsAny(found, boxes, own).filter(k => !picked.includes(k)) : [];
			if (found && hits.length === 0) {
				route = found;
				if (key !== undefined) {
					cache!.entries.set(link.id, { key, route: found });
				}
				break;
			}
			if (key !== undefined) {
				cache!.entries.delete(link.id);
			}
			if (!found) {
				break;
			}
			picked = [...picked, ...hits].sort((a, b) => a - b);
		}
		if (!route) {
			continue;
		}
		pushSegs(route, routedSegs);
		// orthogonalWaypoints draws custom points only from two on: an L-shaped route repeats its corner
		const inner = route.slice(1, -1);
		out.set(link.id, inner.length >= 2 ? inner : inner.length === 1 ? [inner[0], { ...inner[0] }] : [sStub, eStub]);
	}
	if (cache) {
		for (const id of [...cache.entries.keys()]) {
			if (!seen.has(id)) {
				cache.entries.delete(id);
			}
		}
	}
	return out;
}
