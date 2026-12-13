/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { closestPorts, IPlacedLinkLabel, linkPathData, orthogonalPointAt, orthogonalWaypoints, placeLinkLabels, portCoords } from '../../common/workflowLinkLabels.js';
import { effectiveWaypoints, IRouteLink, LinkRouteCache, routeLinks, ROUTE_MARGIN, segmentHitsBox } from '../../common/workflowLinkRouting.js';
import { normalizeWorkflowFlowchart, workflowForWeb } from '../../../anyagentWeb/common/anyagentWebWorkflow.js';

/*
 * UI-119 (ANYAG-0636): connection lines of the workflow canvas go around nodes; a clear line keeps its usual shape; a
 * line a person shaped keeps its points; labels sit on the routed line; AnyAgent Web draws the same line.
 */

type Box = { id: string; x: number; y: number; width: number; height: number };
type Pt = { x: number; y: number };
const box = (id: string, x: number, y: number, width = 240, height = 120): Box => ({ id, x, y, width, height });
const L = (from: string, to: string, extra: Partial<IRouteLink> & { label?: string } = {}): IRouteLink & { label?: string } => ({ id: `${from}-${to}`, from, to, ...extra });
const orth = { routing: () => 'orthogonal' as const };

/** The points a link is drawn through (as the canvas does: usual line with its alignment snap, else the route). */
function drawn(nodes: Box[], link: IRouteLink, routes: ReadonlyMap<string, readonly Pt[]>, arrow = true): Pt[] {
	const a = nodes.find(n => n.id === link.from)!, b = nodes.find(n => n.id === link.to)!;
	const c = closestPorts(a, b);
	const fp = link.fromPort || c.fromPort, tp = link.toPort || c.toPort;
	const s = portCoords(a, fp), e = portCoords(b, tp);
	const wp = effectiveWaypoints(link, routes);
	let x2 = e.x, y2 = e.y;
	if (!routes.has(link.id) && ((fp === 'right' && tp === 'left') || (fp === 'left' && tp === 'right')) && Math.abs(s.y - y2) <= 12) { y2 = s.y; }
	if (!routes.has(link.id) && ((fp === 'top' && tp === 'bottom') || (fp === 'bottom' && tp === 'top')) && Math.abs(s.x - x2) <= 12) { x2 = s.x; }
	// the line stops 8px before the arrow (default style arrow-single); labels and the condition editor use the line up to the port
	if (arrow) {
		if (tp === 'left') { x2 -= 8; } else if (tp === 'right') { x2 += 8; } else if (tp === 'top') { y2 -= 8; } else { y2 += 8; }
	}
	return orthogonalWaypoints(s.x, s.y, fp, x2, y2, tp, wp);
}
const rect = (n: Box) => ({ l: n.x, t: n.y, r: n.x + n.width, b: n.y + n.height });
/** Every (link, node) pair where a segment of the link passes through a node other than its own two ends. */
function crossings(nodes: Box[], links: readonly IRouteLink[], routes: ReadonlyMap<string, readonly Pt[]>): string[] {
	const out: string[] = [];
	for (const l of links) {
		const pts = drawn(nodes, l, routes);
		for (const n of nodes) {
			if (n.id === l.from || n.id === l.to) { continue; }
			for (let i = 0; i < pts.length - 1; i++) {
				if (segmentHitsBox(pts[i], pts[i + 1], rect(n))) { out.push(`${l.id} x ${n.id}`); break; }
			}
		}
	}
	return out;
}
function orthogonalOnly(pts: Pt[]): boolean {
	return pts.every((p, i) => i === 0 || Math.abs(p.x - pts[i - 1].x) < 0.01 || Math.abs(p.y - pts[i - 1].y) < 0.01);
}

/** Synthetic copy of the ci146_real layout (the line from "Get approval" ran up through "Email summary"...). */
const CI146_NODES: Box[] = [
	box('start', 260, 40, 64, 64), box('load', 172, 164, 240, 186), box('read', 172, 390, 240, 143), box('check', 172, 573, 240, 186),
	box('gate', 222, 799, 140, 140), box('approve', 172, 979, 240, 158), box('email', 462, 841, 240, 143), box('stamp', 462, 1024, 240, 173),
	box('finish', 462, 1237, 240, 171), box('empty', 462, 526, 240, 143), box('rejected', 172, 1177, 240, 158), box('error', 462, 328, 240, 158), box('end', 550, 709, 64, 64)
];
const CI146_LINKS = [
	L('start', 'load'), L('load', 'read'), L('load', 'error'), L('read', 'check'), L('read', 'empty'), L('read', 'error'), L('check', 'gate'), L('check', 'error'),
	L('gate', 'approve'), L('gate', 'email'), L('approve', 'email'), L('approve', 'rejected', { label: '@approval == \'Reject\'' }), L('email', 'stamp'), L('email', 'error', { label: 'fail' }),
	L('stamp', 'finish'), L('finish', 'end'), L('empty', 'end'), L('rejected', 'end'), L('error', 'end')
];

function bigCanvas(count = 100): { nodes: Box[]; links: IRouteLink[] } {
	const nodes: Box[] = [];
	const links: IRouteLink[] = [];
	const cols = 10;
	for (let i = 0; i < count; i++) {
		nodes.push(box(`n${i}`, 60 + (i % cols) * 260, 60 + Math.floor(i / cols) * 200, 180 + (i % 3) * 20, 80 + (i % 4) * 10));
	}
	for (let i = 0; i < count - 1; i++) {
		links.push(L(`n${i}`, `n${i + 1}`));
		if (i % 3 === 0 && i + 2 * cols < count) { links.push(L(`n${i}`, `n${i + 2 * cols}`)); }
		if (i % 7 === 0 && i > 25) { links.push(L(`n${i}`, `n${i - 23}`)); }
		if (i % 11 === 0 && i + 4 < count) { links.push(L(`n${i}`, `n${i + 4}`)); }
	}
	return { nodes, links };
}

suite('UI-119 workflow link routing', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('a line that would pass through a node goes around it, with a margin', () => {
		const nodes = [box('a', 0, 0, 200, 80), box('b', 0, 400, 200, 80), box('c', 40, 200, 120, 60)];
		const links = [L('a', 'b')];
		const routes = routeLinks(nodes, links, orth);
		assert.ok(routes.has('a-b'));
		assert.deepStrictEqual(crossings(nodes, links, routes), []);
		const pts = drawn(nodes, links[0], routes);
		assert.ok(orthogonalOnly(pts), JSON.stringify(pts));
		// keeps ROUTE_MARGIN from c
		const c = { l: 40 - ROUTE_MARGIN + 1, t: 200 - ROUTE_MARGIN + 1, r: 160 + ROUTE_MARGIN - 1, b: 260 + ROUTE_MARGIN - 1 };
		assert.ok(pts.every((p, i) => i === 0 || !segmentHitsBox(pts[i - 1], p, c, 0)), JSON.stringify(pts));
		// starts and ends at the ports, leaving / entering straight
		assert.deepStrictEqual(pts[0], { x: 100, y: 80 });
		assert.deepStrictEqual(pts[pts.length - 1], { x: 100, y: 392 }); // 8px before the arrow
		assert.strictEqual(pts[1].x, 100);
		assert.strictEqual(pts[pts.length - 2].x, 100);
	});

	test('a clear line keeps its usual shape (not routed)', () => {
		const nodes = [box('a', 0, 0), box('b', 600, 0), box('c', 0, 400), box('d', 600, 500)];
		const links = [L('a', 'b'), L('a', 'c'), L('c', 'd')];
		assert.strictEqual(routeLinks(nodes, links, orth).size, 0);
	});

	test('a back-link running up a column goes around the nodes in between', () => {
		const nodes = [box('top', 100, 0), box('mid', 100, 250), box('low', 100, 500)];
		// low -> top: the usual line runs straight up through "mid"
		const links = [L('top', 'mid'), L('mid', 'low'), L('low', 'top')];
		const routes = routeLinks(nodes, links, orth);
		assert.deepStrictEqual([...routes.keys()], ['low-top']);
		assert.deepStrictEqual(crossings(nodes, links, routes), []);
		const pts = drawn(nodes, links[2], routes);
		assert.ok(orthogonalOnly(pts));
		assert.ok(pts.length <= 6, `${pts.length - 2} bends: ${JSON.stringify(pts)}`);
	});

	test('a link skipping several levels goes around them (explicit ports)', () => {
		const nodes = [box('s', 0, 0, 200, 80), box('x', 0, 160, 200, 80), box('y', 0, 320, 200, 80), box('z', 0, 480, 200, 80)];
		const links = [L('s', 'z', { fromPort: 'bottom', toPort: 'top' })];
		const routes = routeLinks(nodes, links, orth);
		assert.deepStrictEqual(crossings(nodes, links, routes), []);
	});

	test('a line a person shaped keeps its points; a curved line is not routed', () => {
		const nodes = [box('a', 0, 0, 200, 80), box('b', 0, 400, 200, 80), box('c', 40, 200, 120, 60)];
		const own = [{ x: 100, y: 120 }, { x: 100, y: 360 }];
		const links = [L('a', 'b', { waypoints: own })];
		const routes = routeLinks(nodes, links, orth);
		assert.strictEqual(routes.size, 0);
		assert.strictEqual(effectiveWaypoints(links[0], routes), own);
		assert.strictEqual(routeLinks(nodes, [L('a', 'b', { routing: 'curved' })], { routing: l => l.routing || 'orthogonal' }).size, 0);
	});

	test('routing never changes the links (opening a canvas does not rewrite it)', () => {
		const links = CI146_LINKS.map(l => ({ ...l }));
		const before = JSON.stringify(links);
		routeLinks(CI146_NODES, links, orth);
		assert.strictEqual(JSON.stringify(links), before);
	});

	test('the ci146_real canvas: no line through a node; clear lines unchanged', () => {
		const routes = routeLinks(CI146_NODES, CI146_LINKS, orth);
		assert.deepStrictEqual(crossings(CI146_NODES, CI146_LINKS, routes), []);
		assert.ok(routes.size >= 1);
		for (const l of CI146_LINKS.filter(x => !routes.has(x.id))) {
			assert.deepStrictEqual(drawn(CI146_NODES, l, routes), drawn(CI146_NODES, l, new Map()), l.id);
		}
		// the usual lines did cross nodes
		assert.ok(crossings(CI146_NODES, CI146_LINKS, new Map()).length > 0);
	});

	test('the UI-118 dense canvas: a line 1px inside a node edge (after the arrow gap) counts as blocked and is routed', () => {
		const nodes = [box('route', 492, 130, 120, 120), box('k1', 40, 340, 180, 80), box('k2', 250, 340, 180, 80), box('k3', 460, 340, 180, 80), box('k4', 670, 340, 180, 80), box('k5', 880, 340, 180, 80)];
		const links = ['k1', 'k2', 'k3', 'k4', 'k5'].map(k => L('route', k));
		const routes = routeLinks(nodes, links, orth);
		assert.deepStrictEqual(crossings(nodes, links, routes), []);
		assert.ok(routes.has('route-k2') && routes.has('route-k4'), [...routes.keys()].join(','));
		assert.ok(!routes.has('route-k3'));
	});

	test('when there is a choice, a route avoids crossing other lines', () => {
		// a -> b must go around c, on the left or on the right (equally short)
		const nodes = [box('a', 200, 0, 200, 80), box('b', 200, 500, 200, 80), box('c', 200, 220, 200, 120), box('p', 900, 0, 60, 40), box('q', 900, 560, 60, 40)];
		const plain = routeLinks(nodes, [L('a', 'b')], orth).get('a-b')!;
		const wentLeft = Math.min(...plain.map(p => p.x)) < 200;
		// another line (shaped by a person) runs down the side the plain route took
		const x = wentLeft ? 240 : 360;
		const other = L('p', 'q', { fromPort: 'left', toPort: 'left', waypoints: [{ x, y: 20 }, { x, y: 580 }] });
		const links = [L('a', 'b'), other];
		const routes = routeLinks(nodes, links, orth);
		const leftNow = Math.min(...routes.get('a-b')!.map(p => p.x)) < 200;
		assert.strictEqual(leftNow, !wentLeft, JSON.stringify(routes.get('a-b')));
		assert.deepStrictEqual(crossings(nodes, [links[0]], routes), []);
	});

	test('100 nodes: routed without crossings, fast; while a node is dragged each frame is well under 16ms', () => {
		const { nodes, links } = bigCanvas(100);
		const t0 = performance.now();
		const routes = routeLinks(nodes, links, orth);
		const full = performance.now() - t0;
		assert.deepStrictEqual(crossings(nodes, links, routes), []);
		assert.ok(routes.size > 10);
		assert.ok(full < 60, `full routing took ${full.toFixed(1)} ms`);
		const cache = new LinkRouteCache();
		routeLinks(nodes, links, { ...orth, cache });
		let worst = 0, total = 0;
		const frames = 40;
		for (let f = 0; f < frames; f++) {
			nodes[45].x += 3;
			nodes[45].y += 1;
			const t = performance.now();
			const r = routeLinks(nodes, links, { ...orth, cache });
			const ms = performance.now() - t;
			worst = Math.max(worst, ms);
			total += ms;
			if (f === frames - 1) {
				// the kept routes give exactly what working everything out again gives
				assert.deepStrictEqual(r, routeLinks(nodes, links, orth));
				assert.deepStrictEqual(crossings(nodes, links, r), []);
			}
		}
		assert.ok(total / frames < 8, `average frame ${(total / frames).toFixed(2)} ms`);
		assert.ok(worst < 16, `worst frame ${worst.toFixed(2)} ms`);
	});

	test('labels sit on the routed line, off nodes and off each other', () => {
		const nodes = [box('a', 0, 0, 200, 80), box('b', 0, 400, 200, 80), box('c', 40, 200, 120, 60)];
		const links = [L('a', 'b', { label: '@ready == True' })];
		const routes = routeLinks(nodes, links, orth);
		const places = placeLinkLabels(nodes, links, { ...orth, routes });
		const p = places.get('a-b')!;
		const pts = drawn(nodes, links[0], routes, false);
		const onLine = orthogonalPointAt(pts, p.t);
		// on the routed line (t is kept to 3 decimals: within a pixel)
		assert.ok(Math.abs(p.x - onLine.x) <= 1 && Math.abs(p.y - onLine.y) <= 1, JSON.stringify({ p, onLine }));
		assert.ok(p.x < 40 - ROUTE_MARGIN + 1, `beside c, not on the usual line: ${JSON.stringify(p)}`);
		assert.ok(!segmentHitsBox(pts[0], pts[1], rect(nodes[2])));
		const all = placeLinkLabels(CI146_NODES, CI146_LINKS, { ...orth, routes: routeLinks(CI146_NODES, CI146_LINKS, orth) });
		const boxes = [...all.values()].map((q: IPlacedLinkLabel) => ({ l: q.x - q.width / 2, t: q.y - q.height / 2, r: q.x + q.width / 2, b: q.y + q.height / 2 }));
		const hit = (a: { l: number; t: number; r: number; b: number }, b: { l: number; t: number; r: number; b: number }) => a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b;
		for (const bx of boxes) {
			assert.ok(CI146_NODES.every(n => !hit(bx, rect(n))));
			assert.strictEqual(boxes.filter(o => hit(o, bx)).length, 1);
		}
	});

	test('AnyAgent Web draws the routed lines (same path data as the canvas)', () => {
		const raw = { nodes: CI146_NODES.map(n => ({ ...n, type: 'round-rect', label: n.id })), links: CI146_LINKS.map(l => ({ ...l, style: 'arrow-single' })), routingMode: 'orthogonal' };
		const data = normalizeWorkflowFlowchart(raw);
		const routes = routeLinks(data.nodes, data.links, orth);
		const edges = workflowForWeb(data, undefined, t => t).edges as { id: string; d: string }[];
		for (const id of routes.keys()) {
			const l = data.links.find(x => x.id === id)!;
			const a = data.nodes.find(n => n.id === l.from)!, b = data.nodes.find(n => n.id === l.to)!;
			const c = closestPorts(a, b);
			const s = portCoords(a, c.fromPort), e = portCoords(b, c.toPort);
			let x2 = e.x, y2 = e.y;
			if (c.toPort === 'left') { x2 -= 8; } else if (c.toPort === 'right') { x2 += 8; } else if (c.toPort === 'top') { y2 -= 8; } else { y2 += 8; }
			assert.strictEqual(edges.find(x => x.id === id)!.d, linkPathData(s.x, s.y, c.fromPort, x2, y2, c.toPort, 'orthogonal', routes.get(id)), id);
		}
	});
});
