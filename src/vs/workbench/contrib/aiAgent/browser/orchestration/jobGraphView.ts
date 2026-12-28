/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, DisposableResizeObserver, EventType, getWindow, isHTMLElement } from '../../../../../base/browser/dom.js';
import { GlobalPointerMoveMonitor } from '../../../../../base/browser/globalPointerMoveMonitor.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { isMacintosh } from '../../../../../base/common/platform.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { accIconButton, accInfoButton, AccInfoLine } from '../../../customModules/browser/componentCardStyles.js';
import { endBoxNow } from '../../common/orchestration/finalCheck.js';
import { boxesAcross, GRAPH_ARROW, GRAPH_BOX, GraphDirection, graphShape, IGraphBox, IGraphEdge, IGraphRect, IJobGraphLayout, layoutJobGraph, linkLook, slowestLinks } from '../../common/orchestration/jobGraphLayout.js';
import { childrenOf, currentStep, IJob, IJobTask, NeedState, planSteps, taskOf } from '../../common/orchestration/jobModel.js';
import { stagesInGraph, stageWords } from '../../common/orchestration/jobStages.js';
import { fitTasks, TaskGroup, taskNow } from '../../common/orchestration/jobText.js';
import { drawKeyed, IKeyedPart } from '../liveDraw.js';
import { endBoxVisual, IJobVisual, jobIcon, standsVisual, taskVisual, toneClass } from './jobIcons.js';
import './media/jobGraph.css';

/*
 * AI-07: the tasks of a job as a graph: who waits for whom, and what can be worked on at the same time. Where everything
 * is comes from common/orchestration/jobGraphLayout.ts and does not change with the states; this file draws it, and lets
 * the user zoom (buttons, Cmd / Ctrl + wheel, + - 0), move (scroll, drag the background, arrow keys) and pick a task.
 * The view around it shows what was picked. For a screen reader the tree of the job says the same.
 */

export interface IJobGraphOptions {
	/** A box was clicked (a task, or what stands at the end by its name); undefined: the picked one was clicked again. */
	onSelect(taskId: string | undefined): void;
	/** In a card or a chat answer: at most 420px high. Else as high as the room there is (media/jobGraph.css). */
	readonly compact: boolean;
}

export interface IJobGraphDraw {
	/** The task whose details are shown. */
	readonly selected?: string;
	/** Only tasks in this state are of interest: the others step back. */
	readonly filter?: TaskGroup;
	/** The job goes on now (nothing given: it has not ended). */
	readonly running?: boolean;
}

/** From this width on the work goes from left to right, else from top to bottom. */
export const WIDE = 640;
/** It turns back only below this: in a tab the details of a picked task take room beside the graph, and a click must not turn everything round. */
const NARROW = 480;
/** How small a graph may begin: below that its words are hard to read, so it begins with a part of it. */
const READABLE = 0.8;
const MIN_ZOOM = 0.1;
const MAX_ZOOM = 2;
const ZOOM_STEP = 1.2;
/** Characters of a line about the state that a box has room for. */
const LINE = 27;
/** Beside the first and the last box that is seen. */
const EDGE = 8;
/** A scroll bar is not wider than this. */
const SCROLL_BAR = 20;

let lastGraph = 0;

export class JobGraphView extends Disposable {
	private readonly root: HTMLElement;
	/** As wide as the graph and as high as it may get, never seen: what we draw does not change it, so watching it cannot go round in circles. */
	private readonly probe: HTMLElement;
	private readonly scroll: HTMLElement;
	private readonly sizer: HTMLElement;
	private readonly layer: HTMLElement;
	private readonly lineLayer: SVGElement;
	private readonly boxLayer: HTMLElement;
	/** Ids are shared by the whole page. */
	private readonly arrow = `job-arrow-${++lastGraph}`;

	private job: IJob | undefined;
	private shown: IJobGraphDraw = {};
	private layout: IJobGraphLayout = { width: 0, height: 0, boxes: [], edges: [], conditions: [] };
	private direction: GraphDirection = 'down';
	/** What the layout was made of. */
	private made = '';
	/** The stage or the check the work was at when the graph was moved to it. */
	private at: string | undefined;
	private lines: { readonly edge: IGraphEdge; readonly el: SVGElement }[] = [];
	/** How the lines looked when they were drawn the last time. */
	private drawnLines = '';
	private readonly boxes = new Map<string, HTMLElement>();
	/** The box the Tab key goes to. */
	private current: string | undefined;

	/** The room there is: how wide the graph is, and how high it may get. */
	private room = { width: 0, height: 0 };
	private zoom = 1;
	/** The zoom it does not go below by itself. */
	private least = READABLE;
	/** The user chose the zoom, or the place: from then on it changes only by the user. */
	private zoomed = false;
	private moved = false;
	/** So many columns of stages are seen, each of them whole. 0: all of them, or it is a graph of tasks. */
	private whole = 0;
	/** The height it had at the fitted zoom: zooming out does not pull up what is below. */
	private height = 0;

	constructor(parent: HTMLElement, private readonly o: IJobGraphOptions) {
		super();
		this.root = append(parent, $('div.job-graph', { role: 'group', 'aria-label': 'Graph of the work', 'data-compact': String(o.compact) }));
		const button = (icon: ThemeIcon, title: string, run: () => void) => {
			const b = accIconButton(icon, title);
			b.onclick = run;
			return b;
		};
		append(this.root, $('div.job-graph-tools', undefined,
			accInfoButton('How to read this graph', () => this.legend()),
			button(Codicon.zoomOut, 'Zoom out', () => this.zoomBy(1 / ZOOM_STEP)),
			button(Codicon.zoomIn, 'Zoom in', () => this.zoomBy(ZOOM_STEP)),
			button(Codicon.screenFull, 'Show the whole graph', () => this.showAll())
		));
		this.probe = append(append(this.root, $('div.job-graph-room')), $('div'));
		this.scroll = append(this.root, $('div.job-graph-scroll'));
		this.sizer = append(this.scroll, $('div.job-graph-sizer'));
		this.layer = append(this.sizer, $('div.job-graph-layer'));
		// (an SVG element gets its class as an attribute: $ sets it only for HTML)
		this.lineLayer = append(this.layer, $.SVG('svg', { class: 'job-graph-lines', 'aria-hidden': 'true' },
			$.SVG('defs', undefined, $.SVG('marker', { id: this.arrow, refX: '0', refY: '4', markerWidth: String(GRAPH_ARROW), markerHeight: '8', markerUnits: 'userSpaceOnUse', orient: 'auto' },
				$.SVG('path', { class: 'job-graph-arrow', d: `M 0 0 L ${GRAPH_ARROW} 4 L 0 8 z` })))));
		this.boxLayer = append(this.layer, $('div'));

		this._register(addDisposableListener(this.scroll, EventType.WHEEL, (e: WheelEvent) => {
			this.moved = true;
			if (e.ctrlKey || e.metaKey) {
				e.preventDefault();
				e.stopPropagation();
				this.zoomBy(Math.exp(-Math.max(-50, Math.min(50, e.deltaY)) / 200), { x: e.clientX, y: e.clientY });
			}
		}, { passive: false }));
		this._register(addDisposableListener(this.scroll, EventType.KEY_DOWN, (e: KeyboardEvent) => this.onKey(e)));
		this.dragToMove();
		const size = this._register(new DisposableResizeObserver('JobGraphView', () => this.onResize(), getWindow(parent)));
		this._register(size.observe(this.probe));
	}

	override dispose(): void {
		this.root.remove();
		super.dispose();
	}

	/** Cheap to call often: places are worked out again only when a task or a need is new. */
	draw(job: IJob, o: IJobGraphDraw = {}): void {
		const picked = o.selected !== this.shown.selected;
		this.job = job;
		this.shown = o;
		if (!this.room.width) {
			this.measure();
		}
		if (this.arrange(job)) {
			this.place();
		} else if (picked) {
			this.show(o.selected);
		} else if (stagesInGraph(job).length && this.workAt()?.id !== this.at) {
			// (all stages stand in one row, and the one that is worked on now may be out of sight)
			this.place(true);
		}
		this.paint(job);
	}

	// ----- the places -----

	private onResize(): void {
		const before = this.room.width;
		if (this.measure() && this.job) {
			this.arrange(this.job);
			// (a scroll bar of the page came or went, maybe because of our own height: if that changed with it, it would come and go for ever)
			this.place(Math.abs(this.room.width - before) <= SCROLL_BAR);
			this.paint(this.job);
		}
	}

	/** Whether the room is another one now. A hidden view has none: it keeps what it knows until it is seen. */
	private measure(): boolean {
		const { offsetWidth: width, offsetHeight: height } = this.probe;
		if (!width || (width === this.room.width && height === this.room.height)) {
			return false;
		}
		this.room = { width, height };
		return true;
	}

	/** Whether the boxes have new places. */
	private arrange(job: IJob): boolean {
		// (UI-246: stages are a row in every width: it scrolls)
		const direction = stagesInGraph(job).length || this.room.width >= (this.direction === 'right' ? NARROW : WIDE) ? 'right' : 'down';
		// (as many as there is room for at 90%: the lines between them need some of it too)
		const across = boxesAcross(direction, (direction === 'right' ? this.room.height : this.room.width) / 0.9);
		const made = `${direction} ${across} ${graphShape(job)}`;
		if (made === this.made) {
			return false;
		}
		if (direction !== this.direction) {
			// what the user looked at is somewhere else now
			this.moved = false;
		}
		this.made = made;
		this.direction = direction;
		this.root.dataset.direction = direction;
		this.layout = layoutJobGraph(job, { direction, across });
		this.lines.forEach(l => l.el.remove());
		this.lines = this.layout.edges.map(edge => ({ edge, el: $.SVG('path', { class: 'job-edge', d: edge.path, 'data-from': edge.from, 'data-to': edge.to, 'marker-end': `url(#${this.arrow})` }) }));
		this.drawnLines = '';
		return true;
	}

	/** The zoom and the place, as far as the user did not choose them: all of it, or the place where the work is (when it is over: the final check). A picked task stays in sight. */
	private place(keepHeight = false): void {
		if (this.zoomed) {
			this.setZoom(this.zoom);
		} else {
			this.fit(keepHeight);
		}
		if (!this.moved && !this.isBox(this.shown.selected)) {
			const at = this.workAt();
			this.at = at?.id;
			this.scroll.scrollLeft = !at ? 0 : this.whole ? this.leftOf(at) : (at.x + at.width / 2) * this.zoom - this.scroll.clientWidth / 2;
			this.scroll.scrollTop = at ? (at.y + at.height / 2) * this.zoom - this.scroll.clientHeight / 2 : 0;
		}
		this.show(this.shown.selected);
	}

	/** Where the boxes of a row of stages begin, from left to right. */
	private get columns(): readonly number[] {
		return [...new Set(this.layout.boxes.map(b => b.x))].sort((a, b) => a - b);
	}

	/** From the first of `n` columns to the last one, with a little room at both sides. */
	private widthOf(n: number): number {
		const xs = this.columns;
		return Math.max(...xs.slice(n - 1).map((x, i) => x - xs[i])) + GRAPH_BOX.width + 2 * EDGE;
	}

	/** Begins with the box before the one the work is at, so that whole boxes are seen. */
	private leftOf(at: IGraphBox): number {
		const xs = this.columns;
		const first = Math.max(0, Math.min(xs.indexOf(at.x) - (this.whole > 1 ? 1 : 0), xs.length - this.whole));
		return (xs[first] - EDGE) * this.zoom;
	}

	private workAt(): IGraphBox | undefined {
		const job = this.job!;
		const working = stagesInGraph(job).filter(s => s.state === 'working').map(s => s.id);
		return this.layout.boxes.find(b => b.end ? endBoxNow(job, b.end, true).state === 'checking' : ['running', 'analyzing'].includes(taskOf(job, b.id)?.state ?? '') || working.includes(b.id))
			?? (job.end ? this.layout.boxes.findLast(b => b.end) : undefined);
	}

	/** All of it; when it would be too small to be read, only as wide (or high) as the room, and the rest is a scroll away in the direction of the work. */
	private fit(keepHeight: boolean): void {
		const { width, height } = this.layout;
		// (a scroll bar that comes or goes takes or gives room: the second round knows it)
		for (let round = 0; round < 2; round++) {
			const bar = this.scroll.offsetHeight - this.scroll.clientHeight - 2 * this.scroll.clientTop;
			const wide = Math.min(1, this.scroll.clientWidth / width) || 1;
			const high = Math.min(1, (this.room.height - bar) / height);
			const all = Math.min(wide, high);
			this.whole = 0;
			if (all < this.least && this.job && stagesInGraph(this.job).length) {
				// (UI-246: a row of stages shows as many whole boxes as can be read, not halves of them at both sides)
				const n = this.columns.findLastIndex((_, i) => this.widthOf(i + 1) * this.least <= this.scroll.clientWidth) + 1;
				this.whole = Math.max(1, n);
				this.setZoom(Math.max(this.least, Math.min(1, high, this.scroll.clientWidth / this.widthOf(this.whole))));
			} else {
				this.setZoom(all >= this.least ? all : Math.max(this.least, this.direction === 'down' ? wide : high));
			}
		}
		this.height = Math.max(keepHeight ? this.height : 0, height * this.zoom);
		this.scroll.style.minHeight = `min(${Math.round(this.height)}px, var(--job-graph-max))`;
	}

	private showAll(): void {
		this.least = 0;
		this.zoomed = this.moved = false;
		this.place(true);
	}

	/** `at`: the point of the window that stays where it is (else the middle of what is seen). */
	private setZoom(zoom: number, at?: { readonly x: number; readonly y: number }): void {
		const seen = this.scroll.getBoundingClientRect();
		const point = at ?? { x: seen.left + seen.width / 2, y: seen.top + seen.height / 2 };
		const before = this.layer.getBoundingClientRect();
		const on = { x: (point.x - before.left) / this.zoom, y: (point.y - before.top) / this.zoom };
		this.zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom));
		const { width, height } = this.layout;
		this.layer.style.width = `${width}px`;
		this.layer.style.height = `${height}px`;
		this.layer.style.transform = `scale(${this.zoom})`;
		this.sizer.style.width = `${width * this.zoom}px`;
		this.sizer.style.height = `${height * this.zoom}px`;
		const after = this.layer.getBoundingClientRect();
		this.scroll.scrollLeft += after.left + on.x * this.zoom - point.x;
		this.scroll.scrollTop += after.top + on.y * this.zoom - point.y;
	}

	private zoomBy(factor: number, at?: { readonly x: number; readonly y: number }): void {
		this.zoomed = this.moved = true;
		this.setZoom(this.zoom * factor, at);
	}

	/** Scrolls as little as needed to have a box in sight. */
	private show(id: string | undefined): void {
		const b = this.layout.boxes.find(x => x.id === id);
		if (b) {
			const near = (at: number, size: number, from: number, room: number) => Math.max((at + size + 8) * this.zoom - room, Math.min((at - 8) * this.zoom, from));
			this.scroll.scrollLeft = near(b.x, b.width, this.scroll.scrollLeft, this.scroll.clientWidth);
			this.scroll.scrollTop = near(b.y, b.height, this.scroll.scrollTop, this.scroll.clientHeight);
		}
	}

	private dragToMove(): void {
		const monitor = this._register(new GlobalPointerMoveMonitor());
		this._register(addDisposableListener(this.scroll, EventType.POINTER_DOWN, (e: PointerEvent) => {
			if (e.button !== 0 || (isHTMLElement(e.target) && e.target.closest('.job-node'))) {
				return;
			}
			this.moved = true;
			const seen = this.scroll.getBoundingClientRect();
			if (e.clientX - seen.left > this.scroll.clientLeft + this.scroll.clientWidth || e.clientY - seen.top > this.scroll.clientTop + this.scroll.clientHeight) {
				// on a scroll bar
				return;
			}
			const from = { x: e.clientX + this.scroll.scrollLeft, y: e.clientY + this.scroll.scrollTop };
			this.scroll.classList.add('job-graph-moving');
			monitor.startMonitoring(this.scroll, e.pointerId, e.buttons, m => {
				this.scroll.scrollLeft = from.x - m.clientX;
				this.scroll.scrollTop = from.y - m.clientY;
			}, () => this.scroll.classList.remove('job-graph-moving'));
		}));
	}

	// ----- the drawing -----

	private paint(job: IJob): void {
		const { filter } = this.shown;
		/** Whether a task steps back. */
		const back = (id: string) => {
			const t = taskOf(job, id);
			return filter !== undefined && (!t || taskNow(job, t).group !== filter);
		};
		this.paintLines(job, back);
		this.paintBoxes(job, back);
	}

	private isBox(id: string | undefined): id is string {
		return this.layout.boxes.some(b => b.id === id);
	}

	private paintLines(job: IJob, back: (id: string) => boolean): void {
		const { selected } = this.shown;
		const slowest = slowestLinks(job, this.layout);
		const looks = this.lines.map(({ edge }) => ({
			...linkLook(job, edge), slow: slowest.has(edge),
			// (lines share their way between the boxes: with a task picked, only its own ones stay strong)
			back: this.isBox(selected) ? edge.from !== selected && edge.to !== selected : back(edge.from) && back(edge.to)
		}));
		const drawn = JSON.stringify(looks);
		if (drawn === this.drawnLines) {
			return;
		}
		this.drawnLines = drawn;
		this.lines.forEach(({ el }, i) => {
			const { kind, state, slow, back } = looks[i];
			el.setAttribute('data-kind', kind);
			el.setAttribute('data-state', state);
			el.classList.toggle('job-edge-slow', slow);
			el.classList.toggle('job-dim', back);
		});
		const height = (i: number) => lineHeight(looks[i]);
		this.lineLayer.append(...this.lines.map((_, i) => i).sort((a, b) => height(a) - height(b)).map(i => this.lines[i].el));
	}

	private paintBoxes(job: IJob, back: (id: string) => boolean): void {
		const { selected } = this.shown;
		const running = this.shown.running ?? !job.end;
		const tabStop = [this.current, selected].find(id => this.isBox(id)) ?? this.layout.boxes[0]?.id;
		this.boxes.clear();
		drawKeyed(this.boxLayer, [
			...this.layout.conditions.map((c): IKeyedPart => ({
				key: `if:${c.id}`, sig: c.text,
				create: () => $('div.job-condition', undefined, $('span.job-condition-text', { title: `if ${c.text}` }, `if ${c.text}`)),
				update: el => {
					put(el, c);
					el.classList.toggle('job-dim', back(c.id));
				}
			})),
			...this.layout.boxes.map((b): IKeyedPart => ({
				key: b.id, sig: '',
				create: () => this.makeBox(b),
				update: el => {
					this.boxes.set(b.id, el);
					put(el, b);
					this.drawBox(el, job, b, running);
					el.classList.toggle('job-dim', back(b.id));
					el.setAttribute('aria-pressed', String(b.id === selected));
					el.tabIndex = b.id === tabStop ? 0 : -1;
				}
			}))
		]);
	}

	private makeBox({ id, end }: IGraphBox): HTMLElement {
		const el = $<HTMLButtonElement>('button.job-node', { type: 'button', [end ? 'data-check' : this.job && stagesInGraph(this.job).length ? 'data-stage' : 'data-task']: id });
		el.onclick = () => this.o.onSelect(this.shown.selected === id ? undefined : id);
		el.onfocus = () => this.current = id;
		return el;
	}

	private drawBox(el: HTMLElement, job: IJob, b: IGraphBox, running: boolean): void {
		const { state, title, visual, words, second, more, lines } = boxWords(job, b, running);
		const name = title ? `${b.id} ${title}` : b.id;
		el.className = `job-node${b.end ? ' job-node-check' : ''} ${toneClass(visual.tone)}`;
		const needs = this.layout.edges.filter(e => e.to === b.id).map(e => e.from);
		const waiting = this.layout.edges.filter(e => e.from === b.id).map(e => e.to);
		el.dataset.state = state;
		el.title = [name, words, second, more].filter(x => x).join('\n');
		el.setAttribute('aria-label', [name, [words, second, more?.replace(/\n- /g, ' ')].filter(x => x).join('. ').replace(/\.\. /g, '. ').replace(/\.$/, ''), needs.length ? `${!b.end && needs.every(id => taskOf(job, id)) ? 'Needs' : 'After'} ${needs.join(', ')}` : '', waiting.length ? `${b.end ? 'Before' : 'Needed by'} ${waiting.join(', ')}` : ''].filter(Boolean).join('. '));
		drawKeyed(el, [
			{ key: 'title', sig: `${name} ${visual.icon.id} ${visual.tone}`, create: () => $('span.job-node-title', undefined, jobIcon(visual), $('span.job-node-id', undefined, b.id), ...(title ? [` ${title}`] : [])) },
			{ key: 'state', sig: `${words}\n${second ?? ''} ${visual.tone}`, create: () => $('span.job-node-state', undefined, $('span.job-node-label', undefined, lines[0]), ...(lines[1] ? [$('span.job-node-second', undefined, lines[1])] : [])) }
		]);
	}

	private legend(): AccInfoLine[] {
		const zoom: AccInfoLine = { heading: 'Zoom and move', lines: [`${isMacintosh ? 'Cmd' : 'Ctrl'} + mouse wheel, or the keys + and -, to zoom; 0 shows the whole graph.`, 'Scroll, or drag the background, to move; the arrow keys go from box to box.'] };
		if (this.job && stagesInGraph(this.job).length) {
			return [
				'A stage is a group of requirements. A line goes from a stage to the one that builds on it. Click a stage to see its requirements below.',
				'One AI does all of the work. Before the check a stage says what the AI said that it works on.',
				'Check: the Verifier tries all requirements once, at the end. Only then a stage can be met.',
				'Corrections: they are only there when the check found something wrong.',
				zoom
			];
		}
		return [
			'A line goes from a task to the task that needs it. Click a task to see its details; then only its own lines stay strong.',
			`Tasks ${this.direction === 'down' ? 'beside' : 'below'} each other without a line between them can be worked on at the same time.`,
			{ heading: 'Kind of line', lines: ['Solid: the task needs a result of the other one, or needs it finished.', 'Dashed: only the order matters, because both change the same files, or it is not known yet which ones.', 'With "if ...": the task is done only when this is true.'] },
			{ heading: 'At the end', lines: ['Run tests again: the tests of all tasks run once more, because a later task may have broken what an earlier one made.', 'Final check: the finished work is compared with your request.', 'Click them to see what came out. When the check added tasks, a line goes to them, and both stand behind them once more.'] },
			{ heading: 'Colour of a line', lines: ['Green: what is needed is there.', 'Grey: not there yet.', 'Red: it does not come. The other task was not finished, or what stands after "if" is not true.'] },
			{ heading: 'Thick line', lines: ['The slowest chain: the longest row of open tasks that wait for each other. It decides how long the work takes.'] },
			zoom
		];
	}

	// ----- the keyboard -----

	private onKey(e: KeyboardEvent): void {
		if (e.ctrlKey || e.metaKey || e.altKey) {
			return;
		}
		const { boxes } = this.layout;
		const act = {
			'+': () => this.zoomBy(ZOOM_STEP), '=': () => this.zoomBy(ZOOM_STEP), '-': () => this.zoomBy(1 / ZOOM_STEP),
			'0': () => this.showAll(),
			ArrowUp: () => this.go(0, -1), ArrowDown: () => this.go(0, 1), ArrowLeft: () => this.go(-1, 0), ArrowRight: () => this.go(1, 0),
			Home: () => this.focusBox(boxes[0]), End: () => this.focusBox(boxes[boxes.length - 1])
		}[e.key];
		if (act) {
			e.preventDefault();
			e.stopPropagation();
			act();
		}
	}

	/** To the nearest box in this direction. */
	private go(dx: number, dy: number): void {
		const { boxes } = this.layout;
		const from = boxes.find(b => b.id === this.current) ?? boxes[0];
		const far = (b: IGraphBox) => {
			const x = b.x - from.x, y = b.y - from.y;
			const ahead = x * dx + y * dy, aside = Math.abs(x * dy) + Math.abs(y * dx);
			return ahead > 0 ? ahead + 2 * aside : Infinity;
		};
		const next = boxes.reduce((a, b) => far(b) < far(a) ? b : a);
		if (far(next) < Infinity) {
			this.focusBox(next);
		}
	}

	private focusBox(b: IGraphBox): void {
		this.moved = true;
		this.current = b.id;
		this.paint(this.job!);
		this.boxes.get(b.id)?.focus();
	}
}

/** Lines can lie on each other: what is still open is seen above what is there, the slowest chain above both, and what steps back below all. */
export const lineHeight = (l: { readonly state: NeedState; readonly slow: boolean; readonly back?: boolean }) => ['met', 'open', 'not_met'].indexOf(l.state) + (l.slow ? 3 : 0) - (l.back ? 6 : 0);

/** What a box says about its task, or what stands at the end; `lines`: as much of it as the box has room for. */
export function boxWords(job: IJob, b: Pick<IGraphBox, 'id' | 'end'>, running: boolean): { readonly state: string; readonly title: string; readonly visual: IJobVisual; readonly words: string; readonly second?: string; readonly more?: string; readonly lines: readonly string[] } {
	if (b.end) {
		const { state, label, second, detail } = endBoxNow(job, b.end, running);
		return { state, title: '', visual: endBoxVisual(b.end, state), words: label, second, more: detail, lines: [label, ...(second ? [second] : [])].map(x => fitTasks(x, LINE)) };
	}
	const stage = stagesInGraph(job, running).find(s => s.id === b.id);
	if (stage) {
		const { label, count } = stageWords(stage);
		// (a box has room for two short lines: the longest label is cut in two)
		const lines = !label ? [count] : stage.state === 'worked_on' && !/ of /.test(count) ? label.split(/(?<=,) /).map(x => x.replace(/,$/, '')) : [stage.state === 'worked_on' ? 'Not checked yet' : label, count];
		return { state: stage.state, title: stage.stage!.title, visual: standsVisual(stage.state, running), words: label ?? count, second: label && count, lines };
	}
	const t = taskOf(job, b.id)!;
	const now = taskNow(job, t, running);
	const { label, second, open } = now;
	const at = progressText(job, t);
	const words = at ? `${label}, ${at}` : label;
	return {
		state: t.state, title: t.title, visual: taskVisual(job, t, running), words, second,
		more: open ? [now.detail, ...open.map(x => `- ${x}`)].join('\n') : now.detail ?? now.why,
		lines: [words, ...(second ? [second] : [])].map(x => fitTasks(x, LINE))
	};
}

function put(el: HTMLElement, r: IGraphRect): void {
	el.style.left = `${r.x}px`;
	el.style.top = `${r.y}px`;
	el.style.width = `${r.width}px`;
	el.style.height = `${r.height}px`;
}

/** How far a task is: "step 2 of 4", "1 of 3 parts done"; empty: its state says it all. */
function progressText(job: IJob, t: IJobTask): string {
	if (t.state !== 'running') {
		return '';
	}
	const parts = childrenOf(job, t.id);
	const done = parts.filter(p => p.state === 'completed').length;
	if (done < parts.length) {
		return `${done} of ${parts.length} parts done`;
	}
	const steps = planSteps(t);
	const now = currentStep(t);
	return now && steps.length > 1 ? `step ${steps.indexOf(now) + 1} of ${steps.length}` : '';
}
