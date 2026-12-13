/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { estimateLinkLabelSize, ILinkLabelPlacementLink, IPlacedLinkLabel, isManualLabelPosition, linkPointAt, personLabelPosition, placeLinkLabels, portCoords, closestPorts } from '../../common/workflowLinkLabels.js';
import { applyWorkflowEdits } from '../../common/workflowAiCanvas.js';
import { normalizeWorkflowFlowchart, workflowForWeb } from '../../../anyagentWeb/common/anyagentWebWorkflow.js';
import { routeLinks } from '../../common/workflowLinkRouting.js';

/*
 * UI-118 (ANYAG-0634): condition labels of the workflow canvas avoid nodes and each other; a place a person dragged a
 * label to is kept; the AI canvas tools and AnyAgent Web use the same places as the Workflow Editor.
 */

type Box = { id: string; x: number; y: number; width: number; height: number };
const box = (id: string, x: number, y: number, width = 240, height = 120): Box => ({ id, x, y, width, height });
const orth = { routing: () => 'orthogonal' as const };

function rectOf(p: IPlacedLinkLabel) {
	return { x: p.x - p.width / 2, y: p.y - p.height / 2, w: p.width, h: p.height };
}
function overlaps(a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }): boolean {
	return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}
function problemsOf(nodes: Box[], places: Map<string, IPlacedLinkLabel>): string[] {
	const out: string[] = [];
	const labels = [...places.entries()];
	for (const [id, p] of labels) {
		for (const n of nodes) {
			if (overlaps(rectOf(p), { x: n.x, y: n.y, w: n.width, h: n.height })) {
				out.push(`${id} on node ${n.id}`);
			}
		}
	}
	for (let i = 0; i < labels.length; i++) {
		for (let j = i + 1; j < labels.length; j++) {
			if (overlaps(rectOf(labels[i][1]), rectOf(labels[j][1]))) {
				out.push(`${labels[i][0]} on ${labels[j][0]}`);
			}
		}
	}
	return out;
}
function defaultPoint(nodes: Box[], l: ILinkLabelPlacementLink, t = 0.5) {
	const a = nodes.find(n => n.id === l.from)!, b = nodes.find(n => n.id === l.to)!;
	const c = closestPorts(a, b);
	const s = portCoords(a, c.fromPort), e = portCoords(b, c.toPort);
	return linkPointAt(s.x, s.y, c.fromPort, e.x, e.y, c.toPort, 'orthogonal', t);
}

/** The ci146_real canvas (synthetic copy of its layout): "@approval == 'Reject'" sat on "Handle rejection" etc. */
const CI146_NODES: Box[] = [
	box('start', 260, 40, 64, 64), box('load', 172, 164, 240, 186), box('read', 172, 390, 240, 143), box('check', 172, 573, 240, 186),
	box('gate', 222, 799, 140, 140), box('approve', 172, 979, 240, 158), box('email', 462, 841, 240, 143), box('stamp', 462, 1024, 240, 173),
	box('finish', 462, 1237, 240, 171), box('empty', 462, 526, 240, 143), box('rejected', 172, 1177, 240, 158), box('error', 462, 328, 240, 158), box('end', 550, 709, 64, 64)
];
const L = (from: string, to: string, label?: string, labelPosition?: number): ILinkLabelPlacementLink => ({ id: `${from}-${to}`, from, to, label, labelPosition });
const CI146_LINKS: ILinkLabelPlacementLink[] = [
	L('start', 'load'), L('load', 'read', 'success', 0.5), L('load', 'error', 'fail', 0.3), L('read', 'check', 'len(new_orders) > 0', 0.5),
	L('read', 'empty', 'len(new_orders) == 0', 0.3), L('read', 'error', 'fail', 0.7), L('check', 'gate', 'success', 0.5), L('check', 'error', 'fail', 0.3),
	L('gate', 'approve', 'len(review[\'flagged\']) > 0', 0.5), L('gate', 'email', 'len(review[\'flagged\']) == 0', 0.3), L('approve', 'email', '@approval == \'Approve\'', 0.5),
	L('approve', 'rejected', '@approval == \'Reject\'', 0.3), L('email', 'stamp', 'success', 0.5), L('email', 'error', 'fail', 0.3), L('stamp', 'finish'), L('finish', 'end')
];

suite('UI-118 workflow link label placement', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('a label that would sit on a node moves along its line to a free spot', () => {
		// the middle of the short line a -> b is inside node c (drawn across it)
		const nodes = [box('a', 0, 0, 200, 80), box('b', 0, 400, 200, 80), box('c', 40, 200, 120, 60)];
		const places = placeLinkLabels(nodes, [L('a', 'b', 'x > 1')], orth);
		const p = places.get('a-b')!;
		assert.deepStrictEqual(problemsOf(nodes, places), []);
		assert.notStrictEqual(p.t, 0.5);
		assert.strictEqual(p.manual, false);
	});

	test('labels of links leaving one node do not sit on each other', () => {
		const nodes = [box('d', 300, 0, 120, 120), box('a', 0, 300), box('b', 300, 300), box('c', 600, 300)];
		const links = [L('d', 'a', '@x == 1'), L('d', 'b', '@x == 2'), L('d', 'c', '@x == 3')];
		const places = placeLinkLabels(nodes, links, orth);
		assert.strictEqual(places.size, 3);
		assert.deepStrictEqual(problemsOf(nodes, places), []);
	});

	test('the label stays in the middle of its line when that spot is free', () => {
		const nodes = [box('a', 0, 0), box('b', 600, 0)];
		const l = L('a', 'b', 'ok');
		const p = placeLinkLabels(nodes, [l], orth).get('a-b')!;
		assert.deepStrictEqual({ x: p.x, y: p.y, t: p.t }, { ...defaultPoint(nodes, l), t: 0.5 });
	});

	test('a place a person dragged the label to is kept, even on a node; other labels avoid it', () => {
		const nodes = [box('a', 0, 0, 200, 80), box('b', 0, 400, 200, 80), box('c', 40, 200, 120, 60), box('e', 400, 0, 200, 80), box('f', 400, 400, 200, 80)];
		const dragged = L('a', 'b', 'x > 1', 0.437);
		assert.ok(isManualLabelPosition(dragged));
		const places = placeLinkLabels(nodes, [dragged, L('e', 'f', 'y')], orth);
		const p = places.get('a-b')!;
		assert.strictEqual(p.manual, true);
		assert.strictEqual(p.t, 0.437);
		assert.deepStrictEqual({ x: p.x, y: p.y }, defaultPoint(nodes, dragged, 0.437));
	});

	test('manual vs automatic places: AI places carry labelPositionAuto, CI-146 places are automatic, drags never land on them', () => {
		assert.strictEqual(isManualLabelPosition({ labelPosition: 0.42 }), true);
		assert.strictEqual(isManualLabelPosition({ labelPosition: 0.42, labelPositionAuto: true }), false);
		assert.strictEqual(isManualLabelPosition({ labelPosition: 0.3 }), false);
		assert.strictEqual(isManualLabelPosition({}), false);
		assert.strictEqual(personLabelPosition(0.3), 0.301);
		assert.strictEqual(isManualLabelPosition({ labelPosition: personLabelPosition(0.5) }), true);
		assert.strictEqual(personLabelPosition(0.437), 0.437);
	});

	test('the ci146_real canvas: no label on a node or on another label', () => {
		const places = placeLinkLabels(CI146_NODES, CI146_LINKS, orth);
		assert.strictEqual(places.size, 13);
		assert.deepStrictEqual(problemsOf(CI146_NODES, places), []);
	});

	test('a dense canvas of 100 nodes and links is placed quickly and without overlaps', () => {
		const nodes: Box[] = [];
		const links: ILinkLabelPlacementLink[] = [];
		for (let r = 0; r < 10; r++) {
			for (let c = 0; c < 10; c++) {
				nodes.push(box(`n${r}_${c}`, c * 480, r * 260, 200, 100));
			}
		}
		for (let r = 0; r < 10; r++) {
			for (let c = 0; c < 10; c++) {
				const to = c < 9 ? `n${r}_${c + 1}` : r < 9 ? `n${r + 1}_0` : undefined;
				if (to) {
					links.push(L(`n${r}_${c}`, to, `@status_${r}${c} == 'ok'`));
				}
			}
		}
		const t0 = Date.now();
		const places = placeLinkLabels(nodes, links, orth);
		const ms = Date.now() - t0;
		assert.strictEqual(places.size, links.length);
		assert.deepStrictEqual(problemsOf(nodes, places), []);
		assert.ok(ms < 100, `took ${ms} ms`);
	});

	test('the label size grows with the text and wraps at the width limit', () => {
		const short = estimateLinkLabelSize('ok', { maxWidth: 220 });
		const long = estimateLinkLabelSize('this is a very long condition that certainly needs to wrap onto more lines than one', { maxWidth: 220 });
		const chip = estimateLinkLabelSize('@approval == \'Reject\'', { maxWidth: 220 });
		assert.ok(short.width < 60 && short.height >= 25, JSON.stringify(short));
		assert.strictEqual(long.width, 220);
		assert.ok(long.height > short.height * 1.5, JSON.stringify(long));
		assert.ok(chip.width > estimateLinkLabelSize('approval == \'Reject\'', { maxWidth: 220 }).width - 1);
		assert.deepStrictEqual(estimateLinkLabelSize('anything', { maxWidth: 220, width: 90, height: 44 }), { width: 90, height: 44 });
	});

	test('AI edits save the place the canvas draws (labelPositionAuto) and keep a place a person chose', () => {
		const raw = {
			nodes: CI146_NODES.map(n => ({ ...n, type: 'round-rect', label: n.id })),
			links: [{ id: 'keep', from: 'approve', to: 'rejected', label: 'x == 3', labelPosition: 0.42 }]
		};
		const r = applyWorkflowEdits(raw, [
			{ op: 'add_link', from: 'approve', to: 'email', condition: '@approval == \'Approve\'' },
			{ op: 'add_link', from: 'gate', to: 'approve', condition: 'len(review[\'flagged\']) > 0' }
		], { newId: (() => { let n = 0; return (p: string) => `${p}_1_${++n}`; })() });
		assert.ok(r.ok, r.error);
		const links = r.data!.links;
		const keep = links.find(l => l.id === 'keep')!;
		assert.strictEqual(keep.labelPosition, 0.42);
		assert.strictEqual(keep.labelPositionAuto, undefined);
		const web = normalizeWorkflowFlowchart(r.data);
		// UI-119: on the lines as drawn (routed around nodes)
		const places = placeLinkLabels(web.nodes, web.links, { ...orth, routes: routeLinks(web.nodes, web.links, orth) });
		for (const l of links.filter(x => x.id !== 'keep')) {
			assert.strictEqual(l.labelPositionAuto, true);
			assert.strictEqual(l.labelPosition, places.get(String(l.id))!.t);
		}
	});

	test('AnyAgent Web gets the same label places as the canvas', () => {
		const raw = { nodes: CI146_NODES.map(n => ({ ...n, type: 'round-rect', label: n.id })), links: CI146_LINKS, routingMode: 'orthogonal' };
		const data = normalizeWorkflowFlowchart(raw);
		// UI-119: on the lines as drawn (routed around nodes)
		const places = placeLinkLabels(data.nodes, data.links, { ...orth, routes: routeLinks(data.nodes, data.links, orth) });
		const edges = (workflowForWeb(data, undefined, t => t).edges as { id: string; label?: { x: number; y: number } }[]).filter(e => e.label);
		assert.strictEqual(edges.length, places.size);
		for (const e of edges) {
			const p = places.get(e.id)!;
			assert.deepStrictEqual({ x: e.label!.x, y: e.label!.y }, { x: p.x, y: p.y }, e.id);
		}
	});
});
