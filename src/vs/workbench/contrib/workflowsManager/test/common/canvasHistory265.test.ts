/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { adoptInPlace, CanvasHistoryStack, hasStep, isUnedited, noteOutsideChange, takeStep } from '../../common/canvasHistory.js';

suite('UI-265: Undo of a canvas that others change too', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	interface INode { id: string; x: number; label: string; pipeline?: { id: string; expression: string }[] }
	interface ICanvas { nodes: INode[]; links: { id: string; from: string; to: string }[]; locked?: boolean }
	const start = (): ICanvas => ({ nodes: [{ id: 'a', x: 0, label: 'A' }, { id: 'b', x: 100, label: 'B', pipeline: [{ id: 's1', expression: '1' }, { id: 's2', expression: '2' }] }], links: [{ id: 'l', from: 'a', to: 'b' }] });
	const json = (c: ICanvas) => JSON.stringify(c);
	const change = (c: ICanvas, edit: (c: ICanvas) => void): ICanvas => { const n: ICanvas = JSON.parse(json(c)); edit(n); return n; };
	const step = (stack: CanvasHistoryStack, now: ICanvas): ICanvas | undefined => { const s = takeStep(stack, json(now)); return s === undefined ? undefined : JSON.parse(s); };

	test('own step, then a change by somebody else: Undo takes back only the own step', () => {
		const c0 = start(), mine = change(c0, c => { c.nodes[0].x = 50; });
		const theirs = change(mine, c => { c.nodes[1].label = 'By the AI'; c.nodes.push({ id: 'c', x: 200, label: 'New' }); c.links.push({ id: 'l2', from: 'b', to: 'c' }); });
		const stack: CanvasHistoryStack = [json(c0)];
		noteOutsideChange(stack, { before: json(mine), after: json(theirs) });
		assert.deepStrictEqual(step(stack, theirs), change(theirs, c => { c.nodes[0].x = 0; }));
		assert.strictEqual(hasStep(stack), false);
	});

	test('own steps before and after changes by others; the same node, another setting', () => {
		const c0 = start(), c1 = change(c0, c => { c.nodes[1].x = 1; });
		const t1 = change(c1, c => { c.nodes[1].label = 'T1'; }), t2 = change(t1, c => { c.nodes[1].pipeline![0].expression = 'T2'; });
		const c2 = change(t2, c => { c.nodes[1].pipeline![1].expression = 'mine'; });
		const stack: CanvasHistoryStack = [json(c0)];
		noteOutsideChange(stack, { before: json(c1), after: json(t1) });
		noteOutsideChange(stack, { before: json(t1), after: json(t2) });
		assert.strictEqual(stack.length, 2, 'two changes in a row are one');
		stack.push(json(t2));
		assert.deepStrictEqual(step(stack, c2), t2);
		assert.deepStrictEqual(step(stack, t2), change(t2, c => { c.nodes[1].x = 100; }));
		assert.strictEqual(step(stack, c0), undefined);
	});

	test('a node the other one has deleted does not come back, nor a line to it', () => {
		const c0 = start(), c1 = change(c0, c => { c.links = []; });
		const theirs = change(c1, c => { c.nodes.splice(1, 1); });
		const stack: CanvasHistoryStack = [json(c0)];
		noteOutsideChange(stack, { before: json(c1), after: json(theirs) });
		assert.strictEqual(step(stack, theirs), undefined, 'taking back the deleted line changes nothing any more');
	});

	test('a node added by the person and changed by somebody else goes with Undo', () => {
		const c0 = start(), c1 = change(c0, c => { c.nodes.push({ id: 'mine', x: 5, label: 'Mine' }); });
		const theirs = change(c1, c => { c.nodes[2].label = 'Changed'; c.nodes[0].label = 'AA'; });
		const stack: CanvasHistoryStack = [json(c0)];
		noteOutsideChange(stack, { before: json(c1), after: json(theirs) });
		assert.deepStrictEqual(step(stack, theirs), change(c0, c => { c.nodes[0].label = 'AA'; }));
	});

	test('taking over in place: what did not change stays the same object', () => {
		const live = start(), [a, b] = live.nodes, list = live.nodes, [s1, s2] = b.pipeline!;
		const next = change(live, c => { c.nodes[1].label = 'New'; c.nodes[1].pipeline![0].expression = 'x'; c.nodes.unshift({ id: 'c', x: 1, label: 'C' }); c.locked = true; });
		adoptInPlace(live as unknown as Record<string, unknown>, next as unknown as Record<string, unknown>);
		assert.deepStrictEqual(live, next);
		assert.ok(live.nodes === list && live.nodes[1] === a && live.nodes[2] === b && b.pipeline![0] === s1 && b.pipeline![1] === s2);
		adoptInPlace(live as unknown as Record<string, unknown>, start() as unknown as Record<string, unknown>);
		assert.deepStrictEqual(live, start());
		assert.ok(live.nodes[0] === a && live.locked === undefined);
	});

	test('what drawing fills in is no edit, everything a person changes is one', () => {
		const step = { id: 's', targetVariable: 'v', expression: 'v = 1' };
		const canvas = (more: object) => JSON.stringify({ nodes: [{ id: 'a', label: 'A', pipeline: [step], ...more }], links: [] });
		const saved = canvas({});
		assert.deepStrictEqual([
			{ isBold: false, imports: [], outputVariables: [{ name: 'v', expression: 'v = 1', initialValue: 'v = 1' }] },
			{ isBold: true }, { label: 'B' }, { pipeline: [] }, { outputVariables: [{ name: 'own', expression: '' }] }
		].map(more => isUnedited(saved, canvas(more))), [true, false, false, false, false]);
	});
});
