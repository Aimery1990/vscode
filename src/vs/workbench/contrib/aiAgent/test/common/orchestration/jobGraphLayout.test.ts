/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { boxesAcross, GRAPH_ARROW, GRAPH_BOX, GraphDirection, graphShape, IGraphEdge, IGraphOptions, IGraphRect, IJobGraphLayout, layoutJobGraph, linkLook, slowestLinks } from '../../../common/orchestration/jobGraphLayout.js';
import { applyJobEvent, IJob, IJobTask, JobEvent, JobEventInput, NeedKind, NeedState, newJob, taskOf, TaskState } from '../../../common/orchestration/jobModel.js';

type Need = string | { readonly on: string; readonly kind?: NeedKind; readonly when?: string; readonly state?: NeedState };
interface ITask {
	readonly id: string;
	readonly needs?: readonly Need[];
	readonly parent?: string;
	/** Split; the text: what is put together at the end. */
	readonly join?: string;
	readonly state?: TaskState;
}

const AT = '2026-12-25T00:00:00.000Z';

function add(job: IJob, ...events: readonly JobEventInput[]): IJob {
	events.forEach(e => applyJobEvent(job, { ...e, at: AT } as JobEvent));
	return job;
}

function jobOf(...tasks: readonly ITask[]): IJob {
	const job = newJob('J1', AT, 'request');
	for (const t of tasks) {
		add(job, { e: 'task', id: t.id, parent: t.parent, title: `Task ${t.id}`, serves: [], output: 'change', doneWhen: [], size: 'small', by: 'plan' });
	}
	for (const t of tasks) {
		if (t.join !== undefined) {
			add(job, { e: 'split', task: t.id, join: t.join });
		}
		for (const n of t.needs ?? []) {
			const need = typeof n === 'string' ? { on: n } : n;
			add(job, { e: 'need', task: t.id, on: need.on, kind: need.kind ?? 'data', when: need.when, state: need.state ?? 'open' });
		}
		if (t.state) {
			add(job, { e: 'task_state', task: t.id, state: t.state });
		}
	}
	return job;
}

const DOWN: IGraphOptions = { direction: 'down', across: 3 };
const RIGHT: IGraphOptions = { direction: 'right', across: 5 };

const linksOf = (l: { readonly edges: readonly { readonly from: string; readonly to: string }[] }) => l.edges.map(e => `${e.from}>${e.to}`).sort();
const edgeOf = (l: IJobGraphLayout, name: string) => l.edges.find(e => `${e.from}>${e.to}` === name)!;

interface IPoint {
	readonly x: number;
	readonly y: number;
}

/** Points along a line, some pixels from each other. */
function pointsOf(path: string): IPoint[] {
	const out: IPoint[] = [];
	for (const [, how, numbers] of path.matchAll(/([MLC]) ([^MLC]+)/g)) {
		const n = numbers.trim().split(/[ ,]+/).map(Number);
		assert.ok(n.every(Number.isFinite) && n.length === (how === 'C' ? 6 : 2), path);
		if (how === 'M') {
			out.push({ x: n[0], y: n[1] });
			continue;
		}
		const from = out[out.length - 1];
		const [a, b, to] = how === 'C' ? [{ x: n[0], y: n[1] }, { x: n[2], y: n[3] }, { x: n[4], y: n[5] }] : [from, { x: n[0], y: n[1] }, { x: n[0], y: n[1] }];
		const steps = Math.max(1, Math.ceil(Math.hypot(to.x - from.x, to.y - from.y) / 3));
		for (let i = 1; i <= steps; i++) {
			const t = i / steps, u = 1 - t;
			const at = (k: 'x' | 'y') => u ** 3 * from[k] + 3 * u * u * t * a[k] + 3 * u * t * t * b[k] + t ** 3 * to[k];
			out.push({ x: at('x'), y: at('y') });
		}
	}
	return out;
}

/** How far a point is from a rectangle; below 0: inside. */
function away(p: IPoint, r: IGraphRect): number {
	const x = Math.max(r.x - p.x, p.x - r.x - r.width), y = Math.max(r.y - p.y, p.y - r.y - r.height);
	return x > 0 && y > 0 ? Math.hypot(x, y) : Math.max(x, y);
}

const overlap = (a: IGraphRect, b: IGraphRect) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/** The lines that go against the direction: they close a circle. */
function goingBack(l: IJobGraphLayout): string[] {
	const order = l.boxes.map(b => b.id);
	return linksOf({ edges: l.edges.filter(e => order.indexOf(e.from) > order.indexOf(e.to)) });
}

/** Without what stands at the end (finalCheck242.test.ts looks at them). */
const tasksOnly = (l: IJobGraphLayout): IJobGraphLayout => ({ ...l, boxes: l.boxes.filter(b => !b.end), edges: l.edges.filter(e => e.by !== 'check') });

/** The layout, after every rule of a drawing was checked. */
function drawn(job: IJob, o: IGraphOptions): IJobGraphLayout {
	const l = layoutJobGraph(job, o);
	const back = goingBack(l);
	const say = (what: string) => `${o.direction}, ${o.across} across: ${what}`;
	const boxes = new Map(l.boxes.map(b => [b.id, b]));
	assert.strictEqual(boxes.size, l.boxes.length, say('a box is there twice'));
	const rects = [...l.boxes, ...l.conditions];
	for (const r of rects) {
		assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.width <= l.width && r.y + r.height <= l.height, say(`${r.id} is outside: ${JSON.stringify(r)}`));
		rects.filter(q => q !== r).forEach(q => assert.ok(!overlap(r, q), say(`${r.id} and ${q.id} overlap`)));
	}
	// along the way of the work, whatever the direction
	const begin = (r: IGraphRect) => o.direction === 'down' ? r.y : r.x;
	const end = (r: IGraphRect) => o.direction === 'down' ? r.y + r.height : r.x + r.width;
	const along = (p: IPoint) => o.direction === 'down' ? p.y : p.x;
	const rows = new Map<number, typeof rects>();
	/** What is in the row of a point, or just before or behind it (a point is looked at only together with these). */
	const near = (p: IPoint) => {
		const row = Math.round(along(p) / 20);
		const found = rows.get(row) ?? rects.filter(r => begin(r) - 15 < row * 20 && end(r) + 15 > row * 20);
		rows.set(row, found);
		return found;
	};
	for (const e of l.edges) {
		const name = `${e.from}>${e.to}`;
		const from = boxes.get(e.from)!, to = boxes.get(e.to)!;
		const points = pointsOf(e.path);
		const [first, last] = [points[0], points[points.length - 1]];
		if (back.includes(name)) {
			assert.ok(begin(from) > end(to), say(`${name} closes a circle, but goes forward`));
			assert.deepStrictEqual([along(first), along(last)], [begin(from), end(to) + GRAPH_ARROW], say(name));
		} else {
			assert.ok(end(from) < begin(to), say(`${name} does not go forward`));
			assert.deepStrictEqual([along(first), along(last)], [end(from), begin(to) - GRAPH_ARROW], say(name));
			points.slice(1).forEach((p, i) => assert.ok(along(p) > along(points[i]), say(`${name} turns back`)));
			// the head of the arrow points at the box
			const before = points[points.length - 2];
			assert.ok(Math.abs(along(last) - along(before)) > Math.hypot(last.x - before.x, last.y - before.y) * 0.95, say(`${name} arrives askew`));
		}
		for (const p of points) {
			assert.ok(p.x >= 0 && p.y >= 0 && p.x <= l.width && p.y <= l.height, say(`${name} leaves the drawing`));
			for (const r of near(p)) {
				if (boxes.get(r.id) === r) {
					// (at its own boxes it begins and ends)
					assert.ok(away(p, r) >= (r === from || r === to ? -0.01 : 1.5), say(`${name} runs ${away(p, r).toFixed(1)}px beside ${r.id}`));
				} else if (r.id !== e.to && r.id !== e.from) {
					assert.ok(away(p, r) >= 0, say(`${name} runs through the condition of ${r.id}`));
				}
			}
		}
	}
	return tasksOnly(l);
}

/** Both directions, few and many boxes in a row. */
const EVERY: readonly IGraphOptions[] = (['down', 'right'] satisfies GraphDirection[]).flatMap(direction => [2, 4, 7].map(across => ({ direction, across })));

/** Repeatable: a number from 0 to 1 at every call. */
function random(seed: number): () => number {
	return () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
}

/** A plan as it could be: mostly needs on recent tasks, some splits, some conditions. */
function anyJob(seed: number, count: number, split = 0.12): IJob {
	const r = random(seed);
	const tasks: ITask[] = [];
	const pick = () => tasks[Math.max(0, tasks.length - 1 - Math.floor(r() * r() * 12))].id;
	while (tasks.length < count) {
		const id = `T${tasks.length + 1}`;
		const needs: Need[] = [];
		for (let k = tasks.length ? Math.floor(r() * 3.4) : 0; k > 0; k--) {
			needs.push(r() < 0.1 ? { on: pick(), kind: 'condition', when: `it is ${k}` } : { on: pick(), kind: r() < 0.3 ? 'logical' : 'data' });
		}
		const parts = r() < split ? 1 + Math.floor(r() * 4) : 0;
		tasks.push({ id, needs, ...(parts ? { join: r() < 0.5 ? 'put it together' : '' } : {}) });
		for (let p = 1; p <= parts; p++) {
			tasks.push({ id: `${id}.${p}`, parent: id, needs: p > 1 && r() < 0.5 ? [`${id}.${p - 1}`] : [] });
		}
	}
	return jobOf(...tasks);
}

suite('AI-07 jobGraphLayout', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	suite('boxes and lines', () => {
		test('every task is a box, every need a line; the boxes stand in the order of the work', () => {
			const l = drawn(jobOf({ id: 'T3', needs: ['T1', 'T2'] }, { id: 'T1' }, { id: 'T2', needs: ['T1'] }), DOWN);
			assert.deepStrictEqual([l.boxes.map(b => b.id), linksOf(l)], [['T1', 'T2', 'T3'], ['T1>T2', 'T1>T3', 'T2>T3']]);
			assert.deepStrictEqual(edgeOf(l, 'T1>T3').needs, [{ task: 'T3', on: 'T1' }]);
			l.boxes.forEach(b => assert.deepStrictEqual([b.width, b.height], [GRAPH_BOX.width, GRAPH_BOX.height]));
		});

		const parts: ITask[] = [{ id: 'T2.1', parent: 'T2' }, { id: 'T2.2', parent: 'T2', needs: ['T2.1'] }, { id: 'T2.3', parent: 'T2' }];

		test('a split task is its parts: a line to it goes to the first ones, a line from it comes from the last ones', () => {
			const l = drawn(jobOf({ id: 'T1' }, { id: 'T2', needs: ['T1'], join: '' }, ...parts, { id: 'T3', needs: ['T2'] }), DOWN);
			assert.deepStrictEqual(l.boxes.map(b => b.id).sort(), ['T1', 'T2.1', 'T2.2', 'T2.3', 'T3']);
			assert.deepStrictEqual(linksOf(l), ['T1>T2.1', 'T1>T2.3', 'T2.1>T2.2', 'T2.2>T3', 'T2.3>T3']);
			// the line says whose need it is: the state of the need is the state of the line
			assert.deepStrictEqual(edgeOf(l, 'T1>T2.3').needs, [{ task: 'T2', on: 'T1' }]);
		});

		test('with something to put together it is a box of its own, behind its parts', () => {
			const l = drawn(jobOf({ id: 'T1' }, { id: 'T2', needs: ['T1'], join: 'Start it with everything' }, ...parts, { id: 'T3', needs: ['T2'] }), DOWN);
			assert.deepStrictEqual(linksOf(l), ['T1>T2.1', 'T1>T2.3', 'T2.1>T2.2', 'T2.2>T2', 'T2.3>T2', 'T2>T3']);
			assert.deepStrictEqual(edgeOf(l, 'T2.2>T2').needs, []);
			// only spaces: nothing to put together
			assert.ok(!layoutJobGraph(jobOf({ id: 'T2', join: ' \n' }, ...parts), DOWN).boxes.some(b => b.id === 'T2'));
		});

		test('a part can be split again', () => {
			const l = drawn(jobOf(
				{ id: 'T1' },
				{ id: 'T2', needs: ['T1'], join: '' },
				{ id: 'T2.1', parent: 'T2', join: '' }, { id: 'T2.1.1', parent: 'T2.1' }, { id: 'T2.1.2', parent: 'T2.1', needs: ['T2.1.1'] },
				{ id: 'T2.2', parent: 'T2', needs: ['T2.1'], join: 'both' }, { id: 'T2.2.1', parent: 'T2.2' }, { id: 'T2.2.2', parent: 'T2.2' },
				{ id: 'T3', needs: ['T2'] }
			), RIGHT);
			assert.deepStrictEqual(linksOf(l), ['T1>T2.1.1', 'T2.1.1>T2.1.2', 'T2.1.2>T2.2.1', 'T2.1.2>T2.2.2', 'T2.2.1>T2.2', 'T2.2.2>T2.2', 'T2.2>T3']);
		});

		test('a part that waits for a part of its neighbour does not begin the task', () => {
			const l = drawn(jobOf(
				{ id: 'T1' }, { id: 'T2', needs: ['T1'], join: '' },
				{ id: 'T2.1', parent: 'T2', join: '' }, { id: 'T2.1.1', parent: 'T2.1' }, { id: 'T2.1.2', parent: 'T2.1' },
				{ id: 'T2.2', parent: 'T2', needs: ['T2.1.1'] }
			), DOWN);
			assert.deepStrictEqual(linksOf(l), ['T1>T2.1.1', 'T1>T2.1.2', 'T2.1.1>T2.2']);
		});

		test('several needs between two boxes are one line', () => {
			const l = drawn(jobOf(
				{ id: 'T1', join: '' }, { id: 'T1.1', parent: 'T1' },
				{ id: 'T2', needs: [{ on: 'T1', kind: 'logical' }, { on: 'T1', kind: 'data' }], join: '' }, { id: 'T2.1', parent: 'T2', needs: ['T1.1'] }
			), DOWN);
			assert.deepStrictEqual(l.edges.map(e => e.needs), [[{ task: 'T2', on: 'T1' }, { task: 'T2.1', on: 'T1.1' }]]);
		});

		test('damaged records: unknown tasks, a need on itself, on the own part or parent', () => {
			const l = drawn(jobOf(
				{ id: 'T1', needs: ['T1', 'T9', 'constructor'], parent: 'T8' },
				{ id: 'T2', needs: ['T2.1', 'T1'], join: '' }, { id: 'T2.1', parent: 'T2', needs: ['T2', 'T2.2'] }, { id: 'T2.2', parent: 'T2' }
			), DOWN);
			assert.deepStrictEqual([l.boxes.length, linksOf(l)], [3, ['T1>T2.2', 'T2.2>T2.1']]);
			assert.deepStrictEqual(layoutJobGraph(jobOf(), DOWN), { width: 0, height: 0, boxes: [], edges: [], conditions: [] });
		});

		test('damaged records: a parent behind its part, parents in a circle', () => {
			const job = jobOf({ id: 'A' }, { id: 'B' }, { id: 'C', needs: ['A'] });
			const under = (parents: Record<string, string>): IJob => ({ ...job, tasks: job.tasks.map((t): IJobTask => ({ ...t, parent: parents[t.id] })) });
			assert.deepStrictEqual(linksOf(drawn(under({ A: 'B' }), DOWN)), ['A>C']);
			// (A counts as a task of the plan, B is its part, C a part of B)
			assert.deepStrictEqual(drawn(under({ A: 'C', B: 'A', C: 'B' }), DOWN).boxes.map(b => b.id), ['C']);
			assert.strictEqual(drawn(under({ A: 'A' }), DOWN).boxes.length, 3);
		});

		test('tasks that need each other in a circle: everything is there, the first one of the plan begins, and only the line that closes the circle goes back', () => {
			for (const o of EVERY) {
				const back = (...tasks: readonly ITask[]) => {
					const l = drawn(jobOf(...tasks), o);
					return [l.boxes.map(b => b.id).join(' '), l.edges.length, goingBack(l)];
				};
				assert.deepStrictEqual(back({ id: 'T1', needs: ['T2'] }, { id: 'T2', needs: ['T1'] }), ['T1 T2', 2, ['T2>T1']]);
				assert.deepStrictEqual(back({ id: 'T0' }, { id: 'T1', needs: ['T0', 'T4'] }, { id: 'T2', needs: ['T1'] }, { id: 'T3', needs: ['T2'] }, { id: 'T4', needs: ['T3'] }, { id: 'T5', needs: ['T4'] }), ['T0 T1 T2 T3 T4 T5', 6, ['T4>T1']]);
				// the first task of the plan is not in the circle, it only waits for it
				assert.deepStrictEqual(back({ id: 'T1', needs: ['T2'] }, { id: 'T2', needs: ['T3'] }, { id: 'T3', needs: ['T2'] }), ['T2 T1 T3', 3, ['T3>T2']]);
				// the parts of a task wait for each other: every one is a first and a last one
				const inside = drawn(jobOf({ id: 'T1' }, { id: 'T2', needs: ['T1'], join: '' }, { id: 'T2.1', parent: 'T2', needs: ['T2.2'] }, { id: 'T2.2', parent: 'T2', needs: ['T2.1'] }, { id: 'T3', needs: ['T2'] }), o);
				assert.deepStrictEqual([linksOf(inside), goingBack(inside)], [['T1>T2.1', 'T1>T2.2', 'T2.1>T2.2', 'T2.1>T3', 'T2.2>T2.1', 'T2.2>T3'], ['T2.2>T2.1']]);
			}
		});
	});

	suite('places', () => {
		test('the same places when only states, titles and steps change; another shape when a task or a need is new', () => {
			const job = anyJob(5, 30);
			const shape = graphShape(job), before = layoutJobGraph(job, RIGHT);
			for (const t of job.tasks) {
				add(job, { e: 'task_state', task: t.id, state: 'running' }, { e: 'task', id: t.id, title: 'Another title', serves: ['R1'], output: 'answer', doneWhen: ['x'], size: 'large', by: 'plan' });
				t.needs.forEach(n => add(job, { e: 'need', task: t.id, on: n.on, kind: n.kind, what: n.what, state: 'met' }));
				add(job, { e: 'plan', task: t.id, v: 1, by: 'planner' }, { e: 'step', id: `${t.id}/S1`, title: 'Step', expected: [] }, { e: 'task_state', task: t.id, state: 'completed' });
			}
			assert.strictEqual(graphShape(job), shape);
			assert.deepStrictEqual(layoutJobGraph(job, RIGHT), before);

			const shapes = new Set([shape]);
			const next = (...events: JobEventInput[]) => {
				add(job, ...events);
				shapes.add(graphShape(job));
			};
			next({ e: 'task', id: 'T99', title: 'New', serves: [], output: 'change', doneWhen: [], size: 'small', by: 'acceptance' });
			next({ e: 'need', task: 'T99', on: 'T1', kind: 'data', state: 'open' });
			next({ e: 'need', task: 'T99', on: 'T2', kind: 'condition', when: 'it is so', state: 'open' });
			next({ e: 'need', task: 'T99', on: 'T2', kind: 'condition', when: 'it is not so', state: 'open' });
			next({ e: 'split', task: 'T99', join: 'all of it' });
			assert.strictEqual(shapes.size, 6);
		});

		test('tasks one after the other stand in a straight line', () => {
			for (const direction of ['down', 'right'] satisfies GraphDirection[]) {
				const l = drawn(jobOf(...Array.from({ length: 8 }, (_, i) => ({ id: `T${i}`, needs: i ? [`T${i - 1}`] : [] }))), { direction, across: 4 });
				assert.strictEqual(new Set(l.boxes.map(b => direction === 'down' ? b.x : b.y)).size, 1);
				l.edges.forEach(e => assert.match(e.path, /^M [\d.]+ [\d.]+ L [\d.]+ [\d.]+$/));
			}
		});

		test('tasks that wait for the same ones stand side by side, in the middle under them', () => {
			const l = drawn(jobOf({ id: 'T1' }, { id: 'T2', needs: ['T1'] }, { id: 'T3', needs: ['T1'] }, { id: 'T4', needs: ['T2', 'T3'] }), DOWN);
			const [t1, t2, t3, t4] = l.boxes;
			assert.deepStrictEqual([t2.y === t3.y, t1.x === t4.x, t1.x - t2.x === t3.x - t1.x, t1.x > t2.x], [true, true, true, true]);
		});

		test('more tasks than a row holds become several rows of the same length; their lines share one way', () => {
			const wide = jobOf(...Array.from({ length: 14 }, (_, i) => ({ id: `T${i + 1}` })), { id: 'E', needs: Array.from({ length: 14 }, (_, i) => `T${i + 1}`) });
			const l = drawn(wide, RIGHT);
			const columns = new Map<number, string[]>();
			l.boxes.forEach(b => columns.set(b.x, [...columns.get(b.x) ?? [], b.id]));
			assert.deepStrictEqual([...columns.values()].map(c => c.length), [5, 5, 4, 1]);
			assert.deepStrictEqual([...columns.values()][0].sort(), ['T1', 'T2', 'T3', 'T4', 'T5']);
			// where the ten lines of the first two columns pass the third one
			const third = [...columns.keys()][2] + 80;
			const passing = l.edges.filter(e => pointsOf(e.path)[0].x < third - 100).map(e => pointsOf(e.path).reduce((a, b) => Math.abs(a.x - third) < Math.abs(b.x - third) ? a : b).y);
			assert.deepStrictEqual([passing.length, new Set(passing).size], [10, 1]);
		});

		test('a tree has no lines that cross', () => {
			const tasks: ITask[] = [{ id: 'T' }];
			for (const a of ['c', 'a', 'b']) {
				tasks.push({ id: a, needs: ['T'] });
			}
			// (given in another order than they stand)
			for (const id of ['a2', 'b1', 'c1', 'a1', 'b2', 'c2']) {
				tasks.push({ id, needs: [id[0]] });
			}
			for (const direction of ['down', 'right'] satisfies GraphDirection[]) {
				const l = drawn(jobOf(...tasks), { direction, across: 6 });
				const across = (p: IPoint) => direction === 'down' ? p.x : p.y;
				const ends = l.edges.filter(e => e.from !== 'T').map(e => pointsOf(e.path)).map(p => [across(p[0]), across(p[p.length - 1])]);
				ends.forEach(a => ends.forEach(b => assert.ok((a[0] - b[0]) * (a[1] - b[1]) >= 0, `${a} crosses ${b}`)));
			}
		});

		test('how many boxes stand side by side: what the room allows, at least two', () => {
			assert.deepStrictEqual([boxesAcross('down', 0), boxesAcross('down', 400), boxesAcross('down', 24 + 3 * 164 + 2 * 28), boxesAcross('down', 24 + 3 * 164 + 2 * 28 - 1)], [2, 2, 3, 2]);
			assert.deepStrictEqual([boxesAcross('right', 100), boxesAcross('right', 420)], [2, 4]);
		});
	});

	suite('conditions', () => {
		test('they stand in front of their box; texts of several are joined, equal ones said once', () => {
			const l = drawn(jobOf(
				{ id: 'T1' }, { id: 'T2' }, { id: 'T3', needs: ['T1'] },
				{ id: 'T4', needs: [{ on: 'T1', kind: 'condition', when: ' a is b ' }, { on: 'T2', kind: 'condition', when: 'c' }, { on: 'T3', kind: 'condition', when: 'c' }] },
				{ id: 'T5', needs: [{ on: 'T1', kind: 'condition', when: ' ' }, { on: 'T2', kind: 'condition' }] }
			), DOWN);
			assert.deepStrictEqual(l.conditions.map(c => [c.id, c.text]), [['T4', 'a is b; c']]);
			const box = l.boxes.find(b => b.id === 'T4')!, c = l.conditions[0];
			assert.deepStrictEqual([c.x, c.width, c.y + c.height, c.height > 30], [box.x, box.width, box.y, true]);
		});

		test('left to right, and also in front of the first box', () => {
			const l = drawn(jobOf({ id: 'T1', needs: [{ on: 'T2', kind: 'condition', when: 'x' }] }, { id: 'T2', needs: [{ on: 'T1', kind: 'condition', when: 'y' }] }), RIGHT);
			for (const c of l.conditions) {
				const box = l.boxes.find(b => b.id === c.id)!;
				assert.deepStrictEqual([c.y, c.height, c.x + c.width], [box.y, box.height, box.x]);
			}
			assert.strictEqual(l.conditions.length, 2);
		});

		test('the condition of a split task stands in front of its first parts', () => {
			const l = drawn(jobOf({ id: 'T1' }, { id: 'T2', needs: [{ on: 'T1', kind: 'condition', when: 'x' }], join: 'all' }, { id: 'T2.1', parent: 'T2' }, { id: 'T2.2', parent: 'T2' }), DOWN);
			assert.deepStrictEqual(l.conditions.map(c => c.id).sort(), ['T2.1', 'T2.2']);
		});
	});

	suite('any plan', () => {
		test('60 plans, both directions, few and many side by side: no box on a box, no line through a box or a condition, all lines forward', () => {
			for (let seed = 1; seed <= 60; seed++) {
				const job = anyJob(seed, 2 + seed % 40);
				EVERY.forEach(o => assert.deepStrictEqual(goingBack(drawn(job, o)), [], `plan ${seed}`));
			}
		});

		test('the same with needs that make no sense: only a line of a circle goes back', () => {
			for (let seed = 1; seed <= 30; seed++) {
				const job = anyJob(seed, 2 + seed % 20);
				const r = random(seed);
				for (const t of job.tasks.filter(() => r() < 0.2)) {
					add(job, { e: 'need', task: t.id, on: job.tasks[Math.floor(r() * job.tasks.length)].id, kind: 'data', state: 'open' });
				}
				for (const o of EVERY) {
					const l = drawn(job, o);
					const reaches = (from: string, to: string, seen = new Set<string>()): boolean => from === to || !seen.has(from) && !!seen.add(from) && l.edges.some(e => e.from === from && reaches(e.to, to, seen));
					goingBack(l).forEach(name => assert.ok(reaches(name.split('>')[1], name.split('>')[0]), `plan ${seed}: ${name} is in no circle`));
				}
			}
		});

		test('every task needs every earlier one', () => {
			const job = jobOf(...Array.from({ length: 12 }, (_, i) => ({ id: `T${i}`, needs: Array.from({ length: i }, (_, k) => `T${k}`) })));
			EVERY.forEach(o => assert.strictEqual(drawn(job, o).edges.length, 66));
		});

		test('60 tasks take less than 20 ms', () => {
			const job = anyJob(11, 60, 0);
			assert.strictEqual(job.tasks.length, 60);
			for (const o of EVERY) {
				// (the best of some: the machine does other things too)
				const times = Array.from({ length: 8 }, () => {
					const at = performance.now();
					layoutJobGraph(job, o);
					return performance.now() - at;
				});
				assert.ok(Math.min(...times) < 20, `${o.direction} ${o.across}: ${times.map(t => t.toFixed(1)).join(' ')}`);
			}
		});
	});

	suite('what a line says', () => {
		const look = (job: IJob, name: string) => {
			const { kind, state } = linkLook(job, edgeOf(layoutJobGraph(job, DOWN), name));
			return `${kind} ${state}`;
		};

		test('of several needs the strongest kind and the worst state', () => {
			const job = (...needs: readonly Need[]) => jobOf({ id: 'T1' }, { id: 'T2', needs });
			assert.strictEqual(look(job({ on: 'T1', kind: 'logical', state: 'met' }), 'T1>T2'), 'logical met');
			assert.strictEqual(look(job({ on: 'T1', kind: 'logical', state: 'met' }, { on: 'T1', kind: 'data', state: 'open' }), 'T1>T2'), 'data open');
			assert.strictEqual(look(job({ on: 'T1', kind: 'completion', state: 'not_met' }, { on: 'T1', kind: 'logical', state: 'met' }), 'T1>T2'), 'completion not_met');
			assert.strictEqual(look(job({ on: 'T1', kind: 'data', state: 'met' }, { on: 'T1', kind: 'condition', when: 'x', state: 'met' }), 'T1>T2'), 'condition met');
		});

		test('it follows the job: the same layout, the state of now', () => {
			const job = jobOf({ id: 'T1' }, { id: 'T2', needs: ['T1'] });
			const line = layoutJobGraph(job, DOWN).edges[0];
			assert.strictEqual(linkLook(job, line).state, 'open');
			add(job, { e: 'need', task: 'T2', on: 'T1', kind: 'data', state: 'met' });
			assert.strictEqual(linkLook(job, line).state, 'met');
		});

		test('a part and the box that puts the parts together', () => {
			const job = jobOf({ id: 'T1', join: 'all' }, { id: 'T1.1', parent: 'T1', state: 'completed' }, { id: 'T1.2', parent: 'T1', state: 'running' }, { id: 'T1.3', parent: 'T1', state: 'failed' }, { id: 'T1.4', parent: 'T1', state: 'cancelled' });
			assert.deepStrictEqual([1, 2, 3, 4].map(n => look(job, `T1.${n}>T1`)), ['parts met', 'parts open', 'parts not_met', 'parts not_met']);
		});
	});

	suite('the slowest chain', () => {
		const slowest = (job: IJob) => {
			const l = layoutJobGraph(job, DOWN);
			return linksOf({ edges: [...slowestLinks(job, l)] });
		};

		test('the longest row of tasks that wait for each other', () => {
			assert.deepStrictEqual(slowest(jobOf({ id: 'T1' }, { id: 'T2', needs: ['T1'] }, { id: 'T3', needs: ['T2'] }, { id: 'T4', needs: ['T1'] }, { id: 'T5', needs: ['T3', 'T4'] })), ['T1>T2', 'T2>T3', 'T3>T5']);
		});

		test('several of the same length: all of them', () => {
			assert.deepStrictEqual(slowest(jobOf({ id: 'T1' }, { id: 'T2', needs: ['T1'] }, { id: 'T3', needs: ['T1'] }, { id: 'T4', needs: ['T2', 'T3'] })), ['T1>T2', 'T1>T3', 'T2>T4', 'T3>T4']);
		});

		test('what has ended, and what is there already, holds nobody up', () => {
			const job = jobOf({ id: 'T1', state: 'completed' }, { id: 'T2', needs: [{ on: 'T1', state: 'met' }] }, { id: 'T3', needs: [{ on: 'T2', state: 'met' }] }, { id: 'T4', needs: ['T3'] }, { id: 'T5', needs: [{ on: 'T1', state: 'not_met' }] });
			assert.deepStrictEqual(slowest(job), ['T3>T4']);
			add(job, { e: 'task_state', task: 'T3', state: 'cancelled' });
			assert.deepStrictEqual(slowest(job), []);
			assert.deepStrictEqual(slowest(jobOf()), []);
			assert.deepStrictEqual(slowest(jobOf({ id: 'T1' }, { id: 'T2' })), []);
		});

		test('through the parts of a split task and the box that puts them together', () => {
			const job = jobOf({ id: 'T1', join: 'all' }, { id: 'T1.1', parent: 'T1' }, { id: 'T1.2', parent: 'T1', needs: ['T1.1'] }, { id: 'T1.3', parent: 'T1' }, { id: 'T2', needs: ['T1'] });
			assert.deepStrictEqual(slowest(job), ['T1.1>T1.2', 'T1.2>T1', 'T1>T2']);
		});

		test('a circle does not break it', () => {
			assert.ok(slowest(jobOf({ id: 'T1', needs: ['T3'] }, { id: 'T2', needs: ['T1'] }, { id: 'T3', needs: ['T2'] })).length >= 2);
		});

		test('it is as long as the longest way through the open lines (any plan)', () => {
			for (let seed = 1; seed <= 40; seed++) {
				const job = anyJob(seed, 20);
				const r = random(seed + 1000);
				job.tasks.filter(() => r() < 0.3).forEach(t => add(job, { e: 'task_state', task: t.id, state: 'completed' }));
				const l = tasksOnly(layoutJobGraph(job, DOWN));
				const open = (id: string) => taskOf(job, id)!.state !== 'completed';
				const waits = l.edges.filter(e => open(e.from) && open(e.to) && linkLook(job, e).state === 'open');
				const longest = (from: string): IGraphEdge[] => waits.filter(e => e.from === from).map(e => [e, ...longest(e.to)]).reduce((a, b) => b.length > a.length ? b : a, []);
				const length = Math.max(0, ...l.boxes.map(b => longest(b.id).length));
				const slow = slowestLinks(job, l);
				// every line of it is part of a whole chain of that length
				const before = (e: IGraphEdge): number => 1 + Math.max(0, ...waits.filter(x => x.to === e.from).map(before));
				waits.forEach(e => assert.strictEqual(slow.has(e), before(e) + longest(e.to).length === length, `${seed}: ${e.from}>${e.to}`));
			}
		});
	});
});
