/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { checksThatAdded, endBoxes, endBoxId, endBoxNow, endBoxOf, IEndBox } from './finalCheck.js';
import { IOneAfterTheOther, oneAfterTheOther } from './jobGraph.js';
import { IJob, IJobNeed, IJobTask, isEnded, NeedKind, NeedState, taskOf } from './jobModel.js';
import { stagesInGraph } from './jobStages.js';
import { isNotNeeded } from './jobText.js';
import { isOneAi } from './oneAiStages.js';

/*
 * AI-07: where the boxes and lines of the dependency graph are. Everything here follows from the tasks, their needs and
 * their order, not from a state, so what is there does not move while the job runs.
 *
 * - A box is a task that is worked on itself: one without parts, or a split one whose parts have to be put together.
 * - A line goes from the work that gives something to the work that needs it. A split task without a box is stood for by
 *   its parts: a line to it goes to the parts that begin first, a line from it comes from the parts that end it.
 * - Tasks that change the same files are worked on one after the other: a line shows it where no other one says it (UI-242).
 * - Behind the last tasks stand the tests that run again and the final check, and behind the tasks it added the next ones
 *   (finalCheck.ts).
 * - The work of one AI is one task. Its graph has the same boxes from the first moment to the end (UI-259): what comes
 *   before the work, "Work" with room for the stages of its requirements inside of it, and what comes after it.
 * - Boxes stand in rows ("down"; columns for "right"). A box is behind everything it needs; the boxes of a row do not
 *   need each other. More boxes than `across` become several rows.
 * - A line that has to pass a row does it in a lane between the boxes. Lines from the same box, or to the same box, share
 *   a lane. So no line runs through a box, and no search for a way is needed (as workflowLinkRouting.ts does it on the
 *   canvas, where a person puts the boxes).
 */

/** down: from top to bottom; right: from left to right. */
export type GraphDirection = 'down' | 'right';

export interface IGraphOptions {
	readonly direction: GraphDirection;
	/** The most boxes side by side in one row (boxesAcross). */
	readonly across: number;
}

export interface IGraphRect {
	readonly x: number;
	readonly y: number;
	readonly width: number;
	readonly height: number;
}

export interface IGraphBox extends IGraphRect {
	/** The id of the task, or a name (endBoxId). */
	readonly id: string;
	/** It is no task, but stands at the end of the work. */
	readonly end?: IEndBox;
	/** Other boxes stand in it: it has its words at the top. */
	readonly isFrame?: true;
	/** It has room for one line of its name only. */
	readonly isLow?: boolean;
}

/** What a line stands for: the needs of the later task on the earlier one. */
export interface IGraphLink {
	readonly from: string;
	readonly to: string;
	/** As the job has them: of a split task they name the task, not the box. Empty: `from` is a part of `to`, which puts its parts together. */
	readonly needs: readonly { readonly task: string; readonly on: string }[];
	/** files: `to` comes after `from` because both change the same files; check: one of them stands at the end (IEndBox). */
	readonly by?: 'files' | 'check';
}

export interface IGraphEdge extends IGraphLink {
	/** The line as an SVG path, from the border of one box to the head of its arrow (GRAPH_ARROW long) in front of the other. */
	readonly path: string;
}

/** Room in front of a box for the condition under which its task is done. */
export interface IGraphCondition extends IGraphBox {
	readonly text: string;
}

export interface IJobGraphLayout {
	readonly width: number;
	readonly height: number;
	/** In the order of the work: a box comes after everything it needs. */
	readonly boxes: readonly IGraphBox[];
	readonly edges: readonly IGraphEdge[];
	readonly conditions: readonly IGraphCondition[];
}

export const GRAPH_BOX = { width: 164, height: 78 } as const;
export const GRAPH_ARROW = 7;
/** Free room around the whole graph, for borders, the focus ring and a scroll bar that lies on it. */
const PAD = 12;

/** The sizes in the two directions: `across` a row, and `along` the way of the work. */
const SIZES = {
	down: { across: GRAPH_BOX.width, between: 28, along: GRAPH_BOX.height, gap: 44, condition: 42 },
	right: { across: GRAPH_BOX.height, between: 20, along: GRAPH_BOX.width, gap: 56, condition: 136 }
} as const;
/** The least room between two lanes. */
const LANE = 8;
/** The room between two lines at the border of a box, and the least from its corner. */
const PORT = 12;
const CORNER = 8;

/** How many boxes stand side by side in `room` pixels; at least two, or a wide job would be one long line. */
export function boxesAcross(direction: GraphDirection, room: number): number {
	const { across, between } = SIZES[direction];
	return Math.max(2, Math.floor((room - 2 * PAD + between) / (across + between)));
}

// ----- the boxes and what they need -----

type TreeTask = Pick<IJobTask, 'id' | 'needs'> & Partial<Pick<IJobTask, 'parent' | 'join'>>;

/** The tasks of a job as a tree, with the boxes that stand for each of them. */
class TaskTree {
	private readonly tasks = new Map<string, TreeTask>();
	private readonly parents = new Map<string, string>();
	private readonly parts = new Map<string, TreeTask[]>();
	readonly boxes: readonly string[];

	constructor(tasks: readonly TreeTask[]) {
		for (const t of tasks) {
			// (a parent stands before its parts; one that comes later is a damaged record: so the tree cannot have a circle)
			const parent = t.parent !== undefined ? this.tasks.get(t.parent) : undefined;
			if (parent) {
				this.parents.set(t.id, parent.id);
				this.parts.set(parent.id, [...this.partsOf(parent), t]);
			}
			this.tasks.set(t.id, t);
		}
		this.boxes = [...this.tasks.values()].filter(t => this.isBox(t)).map(t => t.id);
	}

	private partsOf(t: TreeTask): readonly TreeTask[] {
		return this.parts.get(t.id) ?? [];
	}

	private isBox(t: TreeTask): boolean {
		return !this.parts.has(t.id) || !!t.join?.trim();
	}

	/** The task of the plan, or the added one, that it is or is a part of. */
	private root(id: string): string {
		const parent = this.parents.get(id);
		return parent === undefined ? id : this.root(parent);
	}

	/** `id` is `outer`, or a part of it, or a part of a part. */
	private holds(outer: string, id: string): boolean {
		for (let at: string | undefined = id; at !== undefined; at = this.parents.get(at)) {
			if (at === outer) {
				return true;
			}
		}
		return false;
	}

	/** One is a part of the other one, or they are the same: no line, the split says it already. */
	private related(a: string, b: string): boolean {
		return this.holds(a, b) || this.holds(b, a);
	}

	/** The boxes where the work on a task begins: a part that waits for another one inside the same task is none. */
	private first(t: TreeTask): string[] {
		const parts = this.partsOf(t);
		const free = parts.filter(p => !p.needs.some(n => this.holds(t.id, n.on) && !this.related(p.id, n.on)));
		return parts.length ? orAll(free, parts).flatMap(p => this.first(p)) : [t.id];
	}

	/** The boxes that have to end before a task is finished. */
	private last(t: TreeTask): string[] {
		return this.isBox(t) ? [t.id] : this.lastParts(t);
	}

	private lastParts(t: TreeTask): string[] {
		const parts = this.partsOf(t);
		const needed = new Set(parts.flatMap(p => p.needs.filter(n => n.on !== p.id).map(n => n.on)));
		return orAll(parts.filter(p => !needed.has(p.id)), parts).flatMap(p => this.last(p));
	}

	links(): IGraphLink[] {
		const links = new Map<string, { from: string; to: string; needs: { task: string; on: string }[] }>();
		const link = (from: string, to: string) => {
			const key = JSON.stringify([from, to]);
			const l = links.get(key) ?? { from, to, needs: [] };
			links.set(key, l);
			return l;
		};
		for (const t of this.tasks.values()) {
			for (const on of new Set(t.needs.map(n => n.on))) {
				const other = this.tasks.get(on);
				if (other && !this.related(on, t.id)) {
					for (const from of this.last(other)) {
						for (const to of this.first(t)) {
							link(from, to).needs.push({ task: t.id, on });
						}
					}
				}
			}
			if (this.partsOf(t).length && this.isBox(t)) {
				for (const from of this.lastParts(t)) {
					link(from, t.id);
				}
			}
		}
		return [...links.values()];
	}

	/**
	 * UI-242: the final checks between the boxes, and the order of tasks that change the same files. A task made after the
	 * check number n added its tasks, or one that waits for such a task, stands behind that check and before the next one.
	 */
	withChecks(added: readonly (readonly string[])[], ends: readonly (readonly string[])[], order: readonly IOneAfterTheOther[]): { readonly boxes: readonly string[]; readonly links: readonly IGraphLink[] } {
		const links = this.links();
		const next = groupBy(links, l => l.from);
		const link = (from: string, to: string, by: 'files' | 'check') => {
			const l: IGraphLink = { from, to, needs: [], by };
			links.push(l);
			next.set(from, [...next.get(from) ?? [], l]);
		};

		const stage = new Map<string, number>();
		let now = 0;
		for (const t of this.tasks.values()) {
			if (!this.parents.has(t.id)) {
				now = Math.max(now, added.findIndex(ids => ids.includes(t.id)) + 1);
				stage.set(t.id, now);
			}
		}
		const of = new Map(this.boxes.map(id => [id, stage.get(this.root(id))!]));
		for (let moved = true; moved;) {
			moved = false;
			for (const l of links.filter(x => of.get(x.to)! < of.get(x.from)!)) {
				of.set(l.to, of.get(l.from)!);
				moved = true;
			}
		}

		const leadsTo = (from: string, to: string, seen = new Set<string>()): boolean => from === to || !seen.has(from) && !!seen.add(from) && (next.get(from) ?? []).some(l => leadsTo(l.to, to, seen));
		// (T3 comes after T2, and so after T1: no line for that)
		const inOrder = (pairs: readonly IOneAfterTheOther[]) => pairs.filter(p => of.has(p.from) && of.has(p.to)).forEach(p => {
			if (!leadsTo(p.from, p.to) && !leadsTo(p.to, p.from)) {
				link(p.from, p.to, 'files');
			}
		});
		inOrder(order.filter(p => of.get(p.from) === of.get(p.to)));

		const boxes: string[] = [];
		for (const [n, end] of ends.entries()) {
			const mine = this.boxes.filter(id => of.get(id) === n);
			const inside = links.filter(l => of.get(l.from) === n && of.get(l.to) === n);
			const last = orAll(mine.filter(id => !inside.some(l => l.from === id)), mine);
			boxes.push(...mine, ...end);
			// (of a damaged record all tasks of a check can be missing)
			(mine.length || !n ? last : ends[n - 1].slice(-1)).forEach(id => link(id, end[0], 'check'));
			end.slice(1).forEach((id, i) => link(end[i], id, 'check'));
			for (const id of added[n] ?? []) {
				const t = this.tasks.get(id);
				(t ? this.first(t) : []).forEach(to => link(end[end.length - 1], to, 'check'));
			}
		}
		// (what was made later and not by a check, to correct a result, comes after the task it corrects)
		inOrder(order.filter(p => of.get(p.from)! < of.get(p.to)! && !links.some(l => l.to === p.to)));
		return { boxes, links };
	}
}

/** The parts of a damaged record can wait for each other in a circle: then every one counts. */
const orAll = <T>(some: readonly T[], all: readonly T[]) => some.length ? some : all;

/** The needs behind a line, as the job has them now. */
function needsOf(job: IJob, l: IGraphLink): IJobNeed[] {
	return l.needs.flatMap(n => taskOf(job, n.task)?.needs.filter(x => x.on === n.on) ?? []);
}

/** What a line says now. `parts`: the later task puts together what the earlier one, its part, made. */
export function linkLook(job: IJob, l: IGraphLink): { readonly kind: NeedKind | 'parts'; readonly state: NeedState } {
	const needs = needsOf(job, l);
	const from = taskOf(job, l.from);
	if (l.by === 'files') {
		return { kind: 'logical', state: from && isEnded(from) || taskOf(job, l.to)?.startedAt ? 'met' : 'open' };
	}
	if (l.by === 'check') {
		const end = from ? undefined : endBoxOf(job, l.from);
		if (!from) {
			// a check that did not run, or was stopped, let nothing through
			return { kind: 'completion', state: end && ['waiting', 'checking', 'stopped', 'broke', 'not_run'].includes(endBoxNow(job, end, true).state) ? 'open' : 'met' };
		}
		return { kind: 'completion', state: from.state === 'completed' || isNotNeeded(from) ? 'met' : from.state === 'failed' ? 'not_met' : 'open' };
	}
	if (!needs.length) {
		return { kind: 'parts', state: from?.state === 'completed' ? 'met' : from && isEnded(from) ? 'not_met' : 'open' };
	}
	// the strongest one counts: a line is dashed only when nothing but the order matters
	const kind = (['condition', 'data', 'completion', 'logical'] as const).find(k => needs.some(n => n.kind === k)) ?? 'logical';
	const state = (['not_met', 'open', 'met'] as const).find(s => needs.some(n => n.state === s)) ?? 'open';
	return { kind, state };
}

/** Everything the layout reads: the same text gives the same layout. */
export function graphShape(job: IJob, order = oneAfterTheOther(job)): string {
	return JSON.stringify(isOneAi(job) ? ['one AI', stagesInGraph(job).length] : [job.tasks.map(t => [t.id, t.parent, !!t.join?.trim(), t.needs.map(n => [n.on, n.kind === 'condition' ? n.when ?? '' : 0])]), checksThatAdded(job).map(l => l.added), endBoxes(job).map(e => e.length), order.map(p => [p.from, p.to])]);
}

/**
 * The slowest chain: the lines of the longest row of tasks that are not finished and wait for each other, one after the
 * other. Several rows can be equally long; then none of them is faster, and all their lines are in it. A line that is met
 * holds nobody up any more.
 */
export function slowestLinks<T extends IGraphLink>(job: IJob, layout: { readonly boxes: readonly { readonly id: string }[]; readonly edges: readonly T[] }): Set<T> {
	const order = layout.boxes.map(b => b.id).filter(id => {
		const t = taskOf(job, id);
		return t && !isEnded(t);
	});
	const open = new Set(order);
	const waits = layout.edges.filter(e => open.has(e.from) && open.has(e.to) && linkLook(job, e).state === 'open');
	// (the boxes are in the order of the work, so what comes before one has its number already)
	const lengths = (ids: readonly string[], near: 'from' | 'to', far: 'from' | 'to') => {
		const links = groupBy(waits, l => l[near]);
		const out = new Map<string, number>();
		for (const id of ids) {
			out.set(id, 1 + Math.max(0, ...(links.get(id) ?? []).map(l => out.get(l[far]) ?? 0)));
		}
		return out;
	};
	const before = lengths(order, 'to', 'from');
	const after = lengths([...order].reverse(), 'from', 'to');
	const longest = Math.max(0, ...before.values());
	return new Set(waits.filter(l => before.get(l.from)! + after.get(l.to)! === longest));
}

// ----- rows and lanes -----

/** A box in its row, or the place where a lane passes a row. */
interface INode {
	readonly id: string;
	readonly row: number;
	/** Undefined: a lane. */
	readonly box?: string;
	/** The nodes of the row before and the row after it is linked with. */
	readonly up: INode[];
	readonly down: INode[];
	/** Its index in the row, and then the middle of its place across. */
	at: number;
	x: number;
}

/** The boxes in the order of the plan, each behind everything it needs, and the lines that close a circle: only a damaged record has one, it is drawn against the direction. */
function sorted(boxes: readonly string[], links: readonly IGraphLink[]): { readonly order: readonly string[]; readonly back: ReadonlySet<IGraphLink> } {
	const to = groupBy(links, l => l.to);
	const left = new Set(boxes);
	const waits = (id: string) => (to.get(id) ?? []).filter(l => left.has(l.from));
	const order: string[] = [];
	const back = new Set<IGraphLink>();
	while (left.size) {
		let next = [...left].find(id => !waits(id).length);
		if (next === undefined) {
			// every one waits for another one: who waits for whom leads into the circle, and there somebody has to begin
			const seen = new Set<string>();
			for (next = [...left][0]; !seen.has(next); next = waits(next)[0].from) {
				seen.add(next);
			}
			waits(next).forEach(l => back.add(l));
		}
		left.delete(next);
		order.push(next);
	}
	return { order, back };
}

function groupBy<T>(all: readonly T[], key: (t: T) => string): Map<string, T[]> {
	const out = new Map<string, T[]>();
	for (const t of all) {
		const k = key(t);
		const had = out.get(k);
		if (had) {
			had.push(t);
		} else {
			out.set(k, [t]);
		}
	}
	return out;
}

/** The row of every box: as early as its needs allow; more than `across` boxes that could stand in one row get several. */
function rowsOf(boxes: readonly string[], order: readonly string[], links: readonly IGraphLink[], across: number): Map<string, number> {
	const level = new Map(order.map(id => [id, 0]));
	const from = groupBy(links, l => l.from);
	for (const id of order) {
		for (const l of from.get(id) ?? []) {
			level.set(l.to, Math.max(level.get(l.to)!, level.get(id)! + 1));
		}
	}
	const rows = new Map<string, number>();
	let first = 0;
	const levels = groupBy(boxes, id => String(level.get(id)));
	for (let i = 0; levels.has(String(i)); i++) {
		const same = levels.get(String(i))!;
		const count = Math.ceil(same.length / across);
		const each = Math.ceil(same.length / count);
		same.forEach((id, k) => rows.set(id, first + Math.floor(k / each)));
		first += Math.ceil(same.length / each);
	}
	return rows;
}

/** The nodes of all rows with their links, and the nodes every line passes from top to bottom. */
function nodesOf(boxes: readonly string[], rowOf: ReadonlyMap<string, number>, links: readonly { readonly top: string; readonly bottom: string }[]) {
	const rows: INode[][] = [];
	const nodes = new Map<string, INode>();
	const node = (id: string, row: number, box?: string): INode => {
		let n = nodes.get(id);
		if (!n) {
			n = { id, row, box, up: [], down: [], at: 0, x: 0 };
			nodes.set(id, n);
			(rows[row] ??= []).push(n);
		}
		return n;
	};
	for (const id of boxes) {
		node(`b:${id}`, rowOf.get(id)!, id);
	}
	const long = links.filter(l => rowOf.get(l.bottom)! - rowOf.get(l.top)! > 1);
	const starting = groupBy(long, l => l.top);
	const ending = groupBy(long, l => l.bottom);
	const ways = links.map(l => {
		const way = [node(`b:${l.top}`, 0)];
		// the lane belongs to the end where more lines come together
		const lane = (starting.get(l.top)?.length ?? 0) >= (ending.get(l.bottom)?.length ?? 0) ? `from:${l.top}` : `to:${l.bottom}`;
		for (let r = rowOf.get(l.top)! + 1; r < rowOf.get(l.bottom)!; r++) {
			way.push(node(`${r}:${lane}`, r));
		}
		way.push(node(`b:${l.bottom}`, 0));
		for (let i = 1; i < way.length; i++) {
			if (!way[i].up.includes(way[i - 1])) {
				way[i].up.push(way[i - 1]);
				way[i - 1].down.push(way[i]);
			}
		}
		return way;
	});
	return { rows, ways };
}

const SWEEPS = 8;

/** Orders every row so that few lines cross: each node to the mean place of its neighbours, row by row, down and up. */
function untangle(rows: INode[][]): void {
	const number = (row: INode[]) => row.forEach((n, i) => n.at = i);
	rows.forEach(number);
	let best = rows.map(row => [...row]);
	let least = Number.MAX_SAFE_INTEGER;
	for (let i = 0; i <= SWEEPS && least > 0; i++) {
		if (i > 0) {
			const down = i % 2 === 1;
			const place = (n: INode) => {
				const near = down ? n.up : n.down;
				const size = near.length ? rows[near[0].row].length : rows[n.row].length;
				return (near.length ? mean(near.map(x => x.at)) + 0.5 : n.at + 0.5) / size;
			};
			for (const row of down ? rows : [...rows].reverse()) {
				const places = new Map(row.map(n => [n, place(n)]));
				row.sort((a, b) => places.get(a)! - places.get(b)!);
				number(row);
			}
			swapNeighbours(rows);
		}
		const now = crossings(rows);
		if (now < least) {
			least = now;
			best = rows.map(row => [...row]);
		}
	}
	best.forEach((row, i) => {
		rows[i] = row;
		number(row);
	});
}

const mean = (all: readonly number[]) => all.reduce((a, b) => a + b, 0) / all.length;

/** How many pairs of lines to `a` and to `b` cross when `a` stands before `b`. */
function crossed(a: readonly INode[], b: readonly INode[]): number {
	let n = 0;
	for (const x of a) {
		for (const y of b) {
			n += x.at > y.at ? 1 : 0;
		}
	}
	return n;
}

function crossings(rows: readonly INode[][]): number {
	let n = 0;
	for (const row of rows) {
		for (let i = 0; i < row.length; i++) {
			for (let k = i + 1; k < row.length; k++) {
				n += crossed(row[i].down, row[k].down);
			}
		}
	}
	return n;
}

/** Two neighbours change places wherever that takes a crossing away. */
function swapNeighbours(rows: INode[][]): void {
	for (let round = 0, changed = true; changed && round < SWEEPS; round++) {
		changed = false;
		for (const row of rows) {
			for (let i = 1; i < row.length; i++) {
				const [a, b] = [row[i - 1], row[i]];
				if (crossed(a.up, b.up) + crossed(a.down, b.down) > crossed(b.up, a.up) + crossed(b.down, a.down)) {
					[row[i - 1], row[i]] = [b, a];
					[a.at, b.at] = [i, i - 1];
					changed = true;
				}
			}
		}
	}
}

/** The least distance between the middles of the nodes of a row: `steps[i]` between i - 1 and i. The lanes between two boxes share the room that is there anyway, so boxes stand below each other. */
function stepsOf(row: readonly INode[], size: { readonly across: number; readonly between: number }): number[] {
	const steps: number[] = [];
	for (let i = 0; i < row.length; i++) {
		let left = i, right = i;
		while (left > 0 && !row[left - 1].box) {
			left--;
		}
		while (right < row.length && !row[right].box) {
			right++;
		}
		// `right` - `left` lanes in a row, between two boxes or at an end of the row
		const lanes = right - left;
		const step = left > 0 && right < row.length ? Math.max(LANE, size.between / (lanes + 1)) : Math.max(LANE, size.between / 2);
		steps.push(step + ((row[i].box ? size.across : 0) + (row[i - 1]?.box ? size.across : 0)) / 2);
	}
	return steps;
}

const ROUNDS = 6;

/** Puts the nodes across: every one as near to the middle of its neighbours as the others in its row allow. Returns the size across. */
function spread(rows: readonly INode[][], size: { readonly across: number; readonly between: number }): number {
	const half = (n: INode) => n.box ? size.across / 2 : 0;
	const steps = rows.map(row => stepsOf(row, size));
	const widths = rows.map((row, r) => half(row[0]) + steps[r].slice(1).reduce((a, b) => a + b, 0) + half(row[row.length - 1]));
	const span = Math.max(...widths);
	rows.forEach((row, r) => {
		let x = (span - widths[r]) / 2 + half(row[0]);
		row.forEach((n, i) => n.x = x += i ? steps[r][i] : 0);
	});
	for (let i = 0; i < 2 * ROUNDS; i++) {
		const down = i % 2 === 0;
		for (const row of down ? rows : [...rows].reverse()) {
			const wanted = row.map(n => {
				const near = down ? n.up : n.down;
				// a lane goes on straight, the boxes make room for it
				const weight = near.length ? (n.box || near.some(x => x.box) ? near.length : LANE_WEIGHT) : FREE_WEIGHT;
				return { x: near.length ? mean(near.map(x => x.x)) : n.x, weight };
			});
			settle(row, wanted, steps[row[0].row], half(row[0]), span - half(row[row.length - 1]));
		}
	}
	return span;
}

const LANE_WEIGHT = 8;
/** A node nothing pulls on: it keeps its place when nobody needs it. */
const FREE_WEIGHT = 0.1;

/** The places that differ least (least squares) from the wanted ones, with the order and the steps kept and all of them between `min` and `max`. */
function settle(row: readonly INode[], wanted: readonly { readonly x: number; readonly weight: number }[], steps: readonly number[], min: number, max: number): void {
	const blocks: { sum: number; weight: number; count: number }[] = [];
	let offset = 0;
	wanted.forEach((w, i) => {
		offset += i ? steps[i] : 0;
		blocks.push({ sum: (w.x - offset) * w.weight, weight: w.weight, count: 1 });
		// two neighbours that would come too near to each other move as one
		for (let last = blocks.length - 1; last > 0 && blocks[last - 1].sum / blocks[last - 1].weight > blocks[last].sum / blocks[last].weight; last--) {
			const b = blocks.pop()!;
			blocks[last - 1] = { sum: blocks[last - 1].sum + b.sum, weight: blocks[last - 1].weight + b.weight, count: blocks[last - 1].count + b.count };
		}
	});
	let i = 0;
	let at = 0;
	for (const b of blocks) {
		const x = Math.min(Math.max(b.sum / b.weight, min), max - offset);
		for (let k = 0; k < b.count; k++, i++) {
			at += i ? steps[i] : 0;
			row[i].x = Math.round(x + at);
		}
	}
}

// ----- the drawing -----

/** Where the lines to `others` leave or reach the border of a box: a straight one in the middle, the others beside it. In a lane they are one line. */
function portsOf(n: INode, others: readonly INode[], across: number): Map<INode, number> {
	if (!n.box) {
		return new Map(others.map(o => [o, n.x]));
	}
	const all = [...others].sort((a, b) => a.x - b.x || a.at - b.at);
	const straight = all.findIndex(o => Math.abs(o.x - n.x) < 1);
	const middle = straight >= 0 ? straight : (all.length - 1) / 2;
	const room = (across / 2 - CORNER) / Math.max(1, middle, all.length - 1 - middle);
	return new Map(all.map((o, i) => [o, n.x + (i - middle) * Math.min(PORT, room)]));
}

/** For the boxes that are worked on only under a condition: what has to be true. */
function conditionsOf(job: IJob, links: readonly IGraphLink[]): Map<string, Set<string>> {
	const out = new Map<string, Set<string>>();
	for (const l of links) {
		for (const n of needsOf(job, l)) {
			const when = n.kind === 'condition' ? n.when?.trim() : undefined;
			if (when) {
				out.set(l.to, (out.get(l.to) ?? new Set()).add(when));
			}
		}
	}
	return out;
}

/** UI-259: "Work" and the room for the stages in it, and what is between the boxes of one AI. */
const FRAME = { head: 28, side: 10, bottom: 10, row: 14, room: { right: 180, down: 262 } } as const;
/** When there are more stages than the room is for, all of them are lower, with one line for the name: the room stays as it is. */
const LOW = { height: 56, row: 6 } as const;
/** `height`: a stage of the run has one line for its name. */
const ONE = { between: 40, gap: 30, height: 60 } as const;

/**
 * UI-259: the graph of one AI. Where a box is follows from nothing the run does: only the room inside of "Work" is filled
 * later. All of it can be seen at once, so nobody takes a box for the last one that is not.
 */
function layoutOneAi(job: IJob, direction: GraphDirection): IJobGraphLayout {
	const { width: w, height: h } = GRAPH_BOX;
	const stages = stagesInGraph(job).map(s => s.id);
	const wide = direction === 'right';
	const [columns, between] = wide ? [3, 30] : [2, 20];
	const inside = columns * w + (columns - 1) * between;
	const frame: IGraphRect = { x: wide ? PAD + w + ONE.between : PAD, y: wide ? PAD : PAD + ONE.height + ONE.gap, width: inside + 2 * FRAME.side, height: FRAME.head + FRAME.room[direction] + FRAME.bottom };
	const box = (x: number, y: number, height: number = ONE.height): IGraphRect => ({ x, y, width: w, height });
	const first = wide ? box(PAD, frame.y + (frame.height - ONE.height) / 2) : box(PAD, PAD);
	const top = frame.y + frame.height + ONE.gap;
	const [list, work, ...after] = endBoxes(job)[0];
	const behind = after.map((_, i) => box(PAD + (wide ? i : i % 2) * (w + ONE.between), top + (wide ? 0 : Math.floor(i / 2)) * (ONE.height + ONE.gap)));

	// (the engine gives eight stages at most)
	const isLow = Math.ceil(stages.length / columns) * (h + FRAME.row) - FRAME.row > FRAME.room[direction];
	const [high, row] = isLow ? [LOW.height, LOW.row] : [h, FRAME.row];
	const parts = stages.map((id, i): IGraphBox => ({ id, ...(isLow ? { isLow } : {}), ...box(frame.x + FRAME.side + (i % columns) * (w + between), frame.y + FRAME.head + Math.floor(i / columns) * (high + row), high) }));

	const line = (from: IEndBox, to: IEndBox, path: string): IGraphEdge => ({ from: endBoxId(from), to: endBoxId(to), needs: [], by: 'check', path });
	const across = (a: IGraphRect, b: IGraphRect) => `M ${a.x + a.width} ${b.y + b.height / 2} L ${b.x - GRAPH_ARROW} ${b.y + b.height / 2}`;
	const down = (x: number, y: number, to: IGraphRect) => {
		const [at, end] = [to.x + w / 2, to.y - GRAPH_ARROW];
		return x === at ? `M ${x} ${y} L ${at} ${end}` : `M ${x} ${y} C ${x} ${(y + end) / 2}, ${at} ${(y + end) / 2}, ${at} ${end}`;
	};
	const last = behind[behind.length - 1];
	return {
		width: Math.max(frame.x + frame.width, last.x + w) + PAD, height: last.y + last.height + PAD, conditions: [],
		boxes: [{ id: endBoxId(list), end: list, ...first }, { id: endBoxId(work), end: work, isFrame: true, ...frame }, ...parts, ...after.map((end, i) => ({ id: endBoxId(end), end, ...behind[i] }))],
		edges: [
			line(list, work, wide ? across(first, { ...frame, y: first.y, height: first.height }) : down(first.x + w / 2, first.y + first.height, { ...first, y: frame.y })),
			line(work, after[0], down(wide ? frame.x + w / 2 : PAD + w / 2, frame.y + frame.height, behind[0])),
			...after.slice(1).map((end, i) => line(after[i], end, behind[i].y === behind[i + 1].y ? across(behind[i], behind[i + 1]) : down(behind[i].x + w / 2, behind[i].y + ONE.height, behind[i + 1])))
		]
	};
}

/** `order`: of the job itself, when `job` is a copy without protected words. */
export function layoutJobGraph(job: IJob, o: IGraphOptions, order = oneAfterTheOther(job)): IJobGraphLayout {
	if (isOneAi(job)) {
		return layoutOneAi(job, o.direction);
	}
	const tree = new TaskTree(job.tasks);
	if (!tree.boxes.length) {
		return { width: 0, height: 0, boxes: [], edges: [], conditions: [] };
	}
	const size = SIZES[o.direction];
	const atEnd = endBoxes(job);
	const { boxes, links } = tree.withChecks(checksThatAdded(job).map(l => l.added), atEnd.map(e => e.map(endBoxId)), order);
	const { order: sequence, back } = sorted(boxes, links);
	const rowOf = rowsOf(boxes, sequence, links.filter(l => !back.has(l)), o.across);
	const { rows, ways } = nodesOf(boxes, rowOf, links.map(l => back.has(l) ? { top: l.to, bottom: l.from } : { top: l.from, bottom: l.to }));
	untangle(rows);
	const across = spread(rows, size) + 2 * PAD;

	const conditions = conditionsOf(job, links);
	// where every row begins, and how much of the gap before it is left for conditions
	const starts: number[] = [];
	const front = rows.map(row => row.some(n => n.box && conditions.has(n.box)) ? size.condition : 0);
	rows.forEach((_, r) => starts.push(r ? starts[r - 1] + size.along + size.gap + front[r] : PAD + front[0]));
	const along = starts[rows.length - 1] + size.along + PAD;

	const point = (x: number, y: number) => o.direction === 'down' ? `${round(x + PAD)} ${round(y)}` : `${round(y)} ${round(x + PAD)}`;
	const rect = (x: number, y: number, width: number, height: number): IGraphRect =>
		o.direction === 'down' ? { x: x + PAD, y, width, height } : { x: y, y: x + PAD, width: height, height: width };

	const ports = new Map(rows.flat().map(n => [n, { up: portsOf(n, n.up, size.across), down: portsOf(n, n.down, size.across) }]));
	const edges = links.map((l, i): IGraphEdge => {
		// the gaps it goes through, from the lower border of a node on its way to the upper border of the next one
		const gaps = ways[i].slice(1).map((n, k) => {
			const before = ways[i][k];
			const top = starts[before.row] + size.along;
			return { from: ports.get(before)!.down.get(n)!, to: ports.get(n)!.up.get(before)!, top, bend: top + size.gap, bottom: starts[n.row] };
		});
		const last = gaps.length - 1;
		return {
			...l, path: pathOf(back.has(l)
				? gaps.reverse().map((g, k) => {
					const end = g.top + (k === last ? GRAPH_ARROW : 0);
					return { from: [g.to, g.bottom], to: [g.from, end], bend: [g.bend, end] };
				})
				: gaps.map((g, k) => {
					const end = g.bottom - (k === last ? GRAPH_ARROW : 0);
					return { from: [g.from, g.top], to: [g.to, end], bend: [g.top, Math.min(g.bend, end)] };
				}), point)
		};
	});
	const ends = new Map(atEnd.flat().map(e => [endBoxId(e), e]));
	const boxOf = new Map(rows.flat().filter(n => n.box).map(n => [n.box!, n]));
	return {
		width: o.direction === 'down' ? across : along,
		height: o.direction === 'down' ? along : across,
		boxes: sequence.map(id => ({ id, ...(ends.has(id) ? { end: ends.get(id) } : {}), ...rect(boxOf.get(id)!.x - size.across / 2, starts[rowOf.get(id)!], size.across, size.along) })),
		edges,
		conditions: [...conditions].map(([id, texts]) => ({ id, text: [...texts].join('; '), ...rect(boxOf.get(id)!.x - size.across / 2, starts[rowOf.get(id)!] - size.condition, size.across, size.condition) }))
	};
}

const round = (n: number) => Math.round(n * 10) / 10;

/** A point of a line: its place across, and along the way. */
type Point = readonly [number, number];

/** The part of a line through one gap. */
interface IPiece {
	readonly from: Point;
	readonly to: Point;
	/** Along the way, from where to where it changes its place across: not in the room for a condition. */
	readonly bend: readonly [number, number];
}

/** A soft curve in every gap, straight before and after it and past every row. */
function pathOf(pieces: readonly IPiece[], point: (x: number, y: number) => string): string {
	return pieces.flatMap(({ from, to, bend: [begin, end] }, i) => {
		const middle = (begin + end) / 2;
		const curved = Math.abs(from[0] - to[0]) >= 0.5;
		return [
			`${i ? 'L' : 'M'} ${point(...from)}`,
			...(curved && begin !== from[1] ? [`L ${point(from[0], begin)}`] : []),
			...(curved ? [`C ${point(from[0], middle)}, ${point(to[0], middle)}, ${point(to[0], end)}`] : []),
			// (never a line of no length: it would turn the head of the arrow)
			...(!curved || end !== to[1] ? [`L ${point(...to)}`] : [])
		];
	}).join(' ');
}
